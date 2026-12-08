import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { agentErrorText } from '@/lib/agent-errors';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { hasHidden } from '@/lib/hidden-chars';
import { useTranslation } from '@/lib/i18n';
import { shortId, trustBlock, trustedCommands, type AcceptanceAnswer } from '@/lib/proof-view';
import { useAppStore } from '@/store/useAppStore';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { useConfirm } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { HiddenNote, HiddenText } from './HiddenText';
import { ErrorLine, LoadingLine, SectionHeading } from './parts';

export const ACCEPTANCE_KEY = ['proof-acceptance'] as const;

/**
 * The acceptance file of the open project as it is on disk now (GET /api/proof/acceptance), whether the owner trusts it, and the two acts on it: trusting exactly
 * the bytes shown (after a dialog that shows every command and the sha256) and revoking that trust. Nothing is trusted without the owner's click on the dialog.
 */
export function AcceptancePanel({ workspace }: { workspace: string }) {
  const { t, lang } = useTranslation();
  const ask = useConfirm();
  const showToast = useAppStore((state) => state.showToast);
  const client = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: [...ACCEPTANCE_KEY, workspace], queryFn: api.getAcceptance, refetchInterval: 10_000 });
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const block = trustBlock(data);
  const commands = trustedCommands(data);

  const revoke = async () => {
    if (!data?.sha256 || busy) return;
    const digest = shortId(data.sha256) ?? '';
    if (!(await ask({ title: t('proof_revoke_title'), body: t('proof_revoke_body', { digest }), details: [data.sha256], confirmLabel: t('proof_acc_revoke'), tone: 'danger' }))) return;
    setBusy(true);
    try {
      await api.revokeAcceptance(data.sha256);
      showToast(t('proof_revoke_done'), 'success');
    } catch (e) {
      showToast(agentErrorText(e, t, t('proof_revoke_failed')), 'error');
    } finally {
      setBusy(false);
      void client.invalidateQueries({ queryKey: ACCEPTANCE_KEY });
    }
  };

  return (
    <div data-testid="proof-acceptance" className="space-y-2">
      <SectionHeading title={t('proof_acc_title')} />
      {isLoading && <LoadingLine text={t('proof_acc_loading')} />}
      {error && <ErrorLine message={agentErrorText(error, t, t('proof_acc_error'))} />}
      {data && (
        <div className="space-y-1.5 rounded-xl border border-line bg-surface p-3">
          <p className="break-all font-mono text-[12px] text-muted">{data.file}</p>
          {data.state === 'missing' && <p className="text-muted">{t('proof_acc_missing', { file: data.file })}</p>}
          {data.state === 'outside' && <p className="text-danger">{t('proof_acc_outside', { file: data.file })}</p>}
          {data.state === 'too_large' && <p className="text-danger">{t('proof_acc_too_large', { file: data.file })}</p>}
          {data.state === 'invalid' && <p className="text-danger">{t('proof_acc_invalid', { file: data.file, line: data.problem?.line ?? '?', reason: data.problem?.reason ?? '?' })}</p>}
          {data.sha256 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge data-testid="proof-acceptance-trust" variant={data.trusted ? 'success' : 'warning'}>{data.trusted ? t('proof_acc_trusted') : t('proof_acc_untrusted')}</Badge>
                <span className="font-mono text-[12px] text-muted" title={data.sha256}>{t('proof_acc_digest', { digest: shortId(data.sha256) ?? '' })}</span>
              </div>
              {data.state === 'present' && <p className="text-[12px] text-muted">{t('proof_acc_counts', { criteria: data.criteria.length, commands: commands.length })}</p>}
              {data.trusted && data.at && <p className="text-[12px] text-faint">{t('proof_acc_trusted_at', { at: formatDateTime(data.at, lang === 'en' ? 'en' : 'vi') })}</p>}
            </>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {block === null && <Button size="sm" variant="primary" data-testid="proof-trust-open" onClick={() => setOpen(true)}>{t('proof_acc_review')}</Button>}
            {block === 'trusted' && <Button size="sm" variant="outline" data-testid="proof-revoke" disabled={busy} onClick={() => void revoke()}>{t('proof_acc_revoke')}</Button>}
          </div>
        </div>
      )}
      {open && data && <TrustDialog shown={data} onClose={() => setOpen(false)} />}
    </div>
  );
}

/**
 * The owner's decision about one version of the file: every criterion with its commands, the protected paths and the setup commands exactly as the Hub reads them
 * now, and the sha256 of those bytes, which is what the confirm button sends. A file that changed meanwhile (409 acceptance_changed) is read again and shown again;
 * nothing is trusted then.
 */
function TrustDialog({ shown, onClose }: { shown: AcceptanceAnswer; onClose: () => void }) {
  const { t } = useTranslation();
  const showToast = useAppStore((state) => state.showToast);
  const client = useQueryClient();
  const [answer, setAnswer] = useState(shown);
  const [changed, setChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const block = trustBlock(answer);
  const digest = shortId(answer.sha256) ?? '';
  const hidden = [
    ...answer.criteria.flatMap((criterion) => [criterion.id, criterion.text, ...criterion.checks.flatMap((check) => [check.run, check.cwd]), criterion.manual?.note ?? '', ...(criterion.manual?.inspect ?? [])]),
    ...answer.protected.map((item) => item.path), ...answer.setup.map((item) => item.run),
  ].some((text) => hasHidden(text));

  const trust = async () => {
    if (block !== null || !answer.sha256 || saving) return;
    setSaving(true);
    setProblem(null);
    try {
      await api.trustAcceptance(answer.sha256);
      showToast(t('proof_trust_done', { file: answer.file, digest }), 'success');
      void client.invalidateQueries({ queryKey: ACCEPTANCE_KEY });
      onClose();
    } catch (e) {
      if ((e as { code?: string })?.code === 'acceptance_changed') {
        // What was shown is not what is on disk: show what is, and let the owner decide again.
        setChanged(true);
        try { setAnswer(await api.getAcceptance()); } catch (again) { setProblem(agentErrorText(again, t, t('proof_acc_error'))); }
        void client.invalidateQueries({ queryKey: ACCEPTANCE_KEY });
      } else setProblem(agentErrorText(e, t, t('proof_trust_failed')));
    } finally { setSaving(false); }
  };

  return (
    <Modal open onOpenChange={(next) => { if (!next) onClose(); }} title={t('proof_trust_title')} description={t('proof_trust_intro')} role="alertdialog" className="max-w-2xl">
      <div data-testid="proof-trust-dialog" className="mt-4 space-y-3 text-[13px]">
        {changed && <p role="alert" data-testid="proof-trust-changed" className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-warning">{t('proof_trust_changed')}</p>}
        <p className="text-muted">{t('proof_trust_file', { file: answer.file, bytes: answer.bytes ?? 0 })}</p>
        <div>
          <p className="text-[12px] font-medium text-muted">{t('proof_trust_sha')}</p>
          <p data-testid="proof-trust-sha256" className="break-all rounded-lg border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg">{answer.sha256}</p>
        </div>
        {answer.masked && <p className="text-warning">{t('proof_trust_masked_file', { file: answer.file })}</p>}
        <HiddenNote show={hidden} />
        <section className="space-y-2">
          <h4 className="font-semibold text-fg">{t('proof_trust_commands')}</h4>
          {answer.criteria.map((criterion) => (
            <div key={criterion.id} data-testid="proof-trust-criterion" className="space-y-1 rounded-xl border border-line bg-surface p-2.5">
              <p className="font-medium text-fg">{t('proof_trust_criterion', { id: criterion.id })}</p>
              <p className="whitespace-pre-wrap break-words text-muted"><HiddenText text={criterion.text} /></p>
              {criterion.masked && <p className="text-warning">{t('proof_trust_masked')}</p>}
              {criterion.checks.map((check, index) => (
                <div key={index} className="space-y-0.5">
                  <pre data-testid="proof-trust-command" className="whitespace-pre-wrap break-all rounded-lg border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg"><HiddenText text={check.run} /></pre>
                  <p className="text-[12px] text-faint">{t('proof_trust_check_meta', { cwd: check.cwd, timeout: check.timeout, exit: check.expectExit, repeat: check.repeat })}</p>
                  {check.masked && <p className="text-[12px] text-warning">{t('proof_trust_masked')}</p>}
                </div>
              ))}
              {criterion.manual && (
                <div className="space-y-0.5 text-[12px] text-muted">
                  <p className="font-medium">{t('proof_trust_manual')}</p>
                  {criterion.manual.note && <p className="whitespace-pre-wrap break-words"><HiddenText text={criterion.manual.note} /></p>}
                  {criterion.manual.inspect.length > 0 && <p className="break-all font-mono">{t('proof_trust_inspect', { paths: criterion.manual.inspect.join(', ') })}</p>}
                  {criterion.manual.masked && <p className="text-warning">{t('proof_trust_masked')}</p>}
                </div>
              )}
            </div>
          ))}
        </section>
        {answer.protected.length > 0 && (
          <section className="space-y-1">
            <h4 className="font-semibold text-fg">{t('proof_trust_protected')}</h4>
            <ul className="space-y-0.5 font-mono text-[12px] text-muted">
              {answer.protected.map((item, index) => <li key={index} className="break-all"><HiddenText text={item.path} />{item.masked && <span className="ml-2 text-warning">{t('proof_trust_masked')}</span>}</li>)}
            </ul>
          </section>
        )}
        {answer.setup.length > 0 && (
          <section className="space-y-1">
            <h4 className="font-semibold text-fg">{t('proof_trust_setup')}</h4>
            {answer.setup.map((item, index) => (
              <div key={index}>
                <pre data-testid="proof-trust-command" className="whitespace-pre-wrap break-all rounded-lg border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg"><HiddenText text={item.run} /></pre>
                {item.masked && <p className="text-[12px] text-warning">{t('proof_trust_masked')}</p>}
              </div>
            ))}
          </section>
        )}
        {block !== null && block !== 'trusted' && <ErrorLine message={t('proof_acc_error')} />}
        {problem && <ErrorLine message={problem} />}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" data-testid="proof-trust-cancel" onClick={onClose}>{t('proof_trust_cancel')}</Button>
          <Button variant="primary" data-testid="proof-trust-confirm" disabled={block !== null || saving} onClick={() => void trust()}>{t('proof_trust_confirm', { digest })}</Button>
        </div>
      </div>
    </Modal>
  );
}
