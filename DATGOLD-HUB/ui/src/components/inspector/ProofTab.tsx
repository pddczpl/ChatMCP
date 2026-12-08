import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ClipboardCopy, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { agentErrorText } from '@/lib/agent-errors';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useTranslation, type TranslationKey } from '@/lib/i18n';
import {
  BADGE_OF, EXPORTS, assembleStatement, canonicalJson, expectedExitOf, exportFileName, finalTree, freshnessOf, packChoice, packVerdict, receiptOutcome, receiptPlace,
  receiptTree, sha256Hex, shortId, shownStatus, shownVerdict, statusTone, tamperFlags, verdictTone,
  type AcceptanceAnswer, type CurrentTree, type ExportFormat, type ProofAnswer, type ProofCriterion, type ProofReceipt, type ReportLang,
} from '@/lib/proof-view';
import { useAppStore } from '@/store/useAppStore';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { ACCEPTANCE_KEY, AcceptancePanel } from './AcceptanceTrust';
import { HiddenText } from './HiddenText';
import { EmptyBlock, ErrorLine, LoadingLine, SectionHeading, TabBody } from './parts';

/**
 * The Proof tab (P5 pod-34): the proof pack of the selected conversation's last run as the Hub answers it (GET /api/tasks/:id/proof, docs/PROOF-HUB-API.md), the
 * files on disk compared with the pack's final tree, and the acceptance file of the open project with the owner's trust in it. The tab shows what the Hub
 * answers: a report is a download, never HTML put into this page.
 */
export function ProofTab() {
  const { t } = useTranslation();
  const taskId = useAppStore((state) => state.selectedTaskId);
  const { data: hub } = useQuery({ queryKey: ['hubState'], queryFn: api.getState });
  const workspace = hub?.workspace?.path ?? '';
  return (
    <TabBody label={t('proof_tab_label')} testId="proof-tab" className="space-y-5">
      {taskId ? <TaskProof key={taskId} taskId={taskId} workspace={workspace} /> : <EmptyBlock icon={ShieldCheck} title={t('proof_no_task')} />}
      {workspace ? <AcceptancePanel workspace={workspace} /> : <p className="text-muted">{t('proof_acc_no_workspace')}</p>}
    </TabBody>
  );
}

/** The words of a code the Hub sends (a reason, a result): the translation when there is one, else the code as it came. */
function useWords() {
  const { t } = useTranslation();
  return (prefix: string, code: string | null | undefined) => {
    if (typeof code !== 'string' || !code) return '?';
    const key = `${prefix}${code}`;
    const text = t(key as TranslationKey);
    return text === key ? code : text;
  };
}

function TaskProof({ taskId, workspace }: { taskId: string; workspace: string }) {
  const { t } = useTranslation();
  const words = useWords();
  const { data: task, error, isLoading } = useQuery({ queryKey: ['task', taskId], queryFn: () => api.getTask(taskId), refetchInterval: 2500 });
  const choice = packChoice(task?.proof);
  const digest = task?.proof?.status === 'ready' ? task.proof.digest : task?.proof?.earlier?.digest;
  return (
    <section data-testid="proof-pack" data-state={choice.kind} className="space-y-3">
      <SectionHeading title={t('proof_pack_title')} />
      {isLoading && <LoadingLine text={t('proof_loading')} />}
      {error && <ErrorLine message={agentErrorText(error, t, t('proof_error'))} />}
      {task && choice.kind === 'not_recorded' && <p className="text-muted">{t('proof_not_recorded')}</p>}
      {task && choice.kind === 'building' && <LoadingLine text={t('proof_building')} />}
      {task && choice.kind === 'none' && (
        <div className="space-y-1 text-muted">
          <p>{t('proof_none')}</p>
          {choice.reason && <p data-testid="proof-none-reason">{t('proof_none_reason', { reason: words('proof_reason_', choice.reason) })}</p>}
        </div>
      )}
      {task && choice.kind === 'pack' && (
        <>
          {choice.earlier && <p className="text-[12px] text-warning">{t('proof_head_earlier')}</p>}
          {task.proof?.status === 'building' && <LoadingLine text={t('proof_building')} />}
          <PackView key={`${choice.run}:${digest ?? ''}`} taskId={taskId} run={choice.run} workspace={workspace} />
        </>
      )}
    </section>
  );
}

function PackView({ taskId, run, workspace }: { taskId: string; run: number; workspace: string }) {
  const { t, lang } = useTranslation();
  const words = useWords();
  // The first page of receipts and the files compared with the pack's final tree; asked again on "compare again", never polled (a full snapshot of the folder).
  const query = useQuery({ queryKey: ['task-proof', taskId, run], queryFn: () => api.getTaskProof(taskId, { run, current: true }), refetchInterval: false });
  const acceptance = useQuery({ queryKey: [...ACCEPTANCE_KEY, workspace], queryFn: api.getAcceptance, enabled: Boolean(workspace) });
  const answer = query.data;
  if (query.isLoading) return <LoadingLine text={t('proof_loading')} />;
  if (query.error) {
    const code = (query.error as { code?: string }).code;
    if (code === 'pack_not_verified') return <ErrorLine message={t('proof_not_verified')} />;
    const reason = (query.error as { reason?: string }).reason;
    if (code === 'no_pack') return <p className="text-muted">{t('proof_none')}{reason ? ` ${t('proof_none_reason', { reason: words('proof_reason_', reason) })}` : ''}</p>;
    return <ErrorLine message={agentErrorText(query.error, t, t('proof_error'))} />;
  }
  if (!answer) return null;
  const current = answer.current;
  const verdict = shownVerdict(packVerdict(answer.statement.predicate.criteria), current);
  const at = formatDateTime(answer.at, lang === 'en' ? 'en' : 'vi');
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Badge data-testid="proof-verdict" data-verdict={verdict} variant={BADGE_OF[verdictTone(verdict)]}>{t(`proof_verdict_${verdict}`)}</Badge>
        <span className="text-[12px] text-muted">{t('proof_head_run', { run: answer.run })}</span>
        <span className="text-[12px] text-muted">{t('proof_head_at', { at })}</span>
        <span className="font-mono text-[12px] text-faint" title={answer.digest}>{t('proof_head_digest', { digest: shortId(answer.digest) ?? '?' })}</span>
      </div>
      {answer.proof?.coverage === 'task' && <p className="text-[12px] text-faint">{t('proof_head_coverage_task')}</p>}
      {answer.proof?.coverage === 'baseline' && <p className="text-[12px] text-warning">{t('proof_head_coverage_baseline')}</p>}
      {answer.masked && <p className="text-[12px] text-warning">{t('proof_masked')}</p>}
      <Freshness answer={answer} checking={query.isFetching} onAgain={() => void query.refetch()} />
      <Flags answer={answer} />
      <Criteria answer={answer} current={current} acceptance={acceptance.data} />
      <Receipts taskId={taskId} answer={answer} />
      <ExportMenu taskId={taskId} answer={answer} />
    </div>
  );
}

/** Whether the files on disk are the tree the pack ended on: evidence about another tree is stale. */
function Freshness({ answer, checking, onAgain }: { answer: ProofAnswer; checking: boolean; onAgain: () => void }) {
  const { t, lang } = useTranslation();
  const words = useWords();
  const fresh = freshnessOf(answer.current);
  const final = shortId(finalTree(answer.statement)?.tree) ?? '?';
  const at = answer.current?.at ? formatDateTime(answer.current.at, lang === 'en' ? 'en' : 'vi') : '';
  const tone = fresh.kind === 'changed' ? 'border-warning/40 bg-warning/10 text-warning' : fresh.kind === 'same' ? 'border-success/30 bg-success/5 text-success' : 'border-line bg-surface text-muted';
  return (
    <div data-testid="proof-freshness" data-state={fresh.kind} role={fresh.kind === 'changed' ? 'alert' : undefined} className={`space-y-1.5 rounded-xl border px-3 py-2 text-[13px] ${tone}`}>
      {fresh.kind === 'same' && <p>{t('proof_fresh_same', { tree: final, at })}</p>}
      {fresh.kind === 'changed' && <p>{t('proof_fresh_changed', { final, now: shortId(answer.current?.tree?.tree) ?? '?' })}</p>}
      {fresh.kind === 'unknown' && <p>{t('proof_fresh_unknown', { reason: words('proof_fresh_reason_', fresh.reason) })}</p>}
      {fresh.kind === 'not_checked' && <p>{t('proof_fresh_checking')}</p>}
      <Button size="sm" variant="outline" data-testid="proof-compare" disabled={checking} onClick={onAgain}>
        <RefreshCw className="h-3.5 w-3.5" />{checking ? t('proof_fresh_checking') : t('proof_fresh_again')}
      </Button>
    </div>
  );
}

function Flags({ answer }: { answer: ProofAnswer }) {
  const { t } = useTranslation();
  const flags = tamperFlags(answer.statement);
  if (!flags.length) return null;
  return (
    <div className="space-y-1.5">
      <SectionHeading title={t('proof_flags_title')} count={flags.length} />
      <ul className="space-y-1">
        {flags.map((flag, index) => (
          <li key={index} data-testid="proof-flag" data-code={flag.code} className="flex flex-wrap items-center gap-2">
            <Badge variant={BADGE_OF[flag.tone]}>{t(`proof_flag_${flag.code}`, { count: flag.count ?? 0 })}</Badge>
            {flag.detail && <span className="break-all text-[12px] text-muted"><HiddenText text={flag.detail} /></span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The text of each criterion, from the acceptance file on disk, only when that file is the exact version the pack was judged by. */
function criterionTexts(answer: ProofAnswer, acceptance: AcceptanceAnswer | undefined): Map<string, string> | null {
  if (!acceptance?.sha256 || acceptance.sha256 !== answer.statement.predicate.acceptance?.baselineSha256) return null;
  return new Map(acceptance.criteria.map((criterion) => [criterion.id, criterion.text]));
}

function Criteria({ answer, current, acceptance }: { answer: ProofAnswer; current: CurrentTree | null; acceptance: AcceptanceAnswer | undefined }) {
  const { t } = useTranslation();
  const criteria = answer.statement.predicate.criteria ?? [];
  const texts = criterionTexts(answer, acceptance);
  return (
    <div className="space-y-2">
      <SectionHeading title={t('proof_criteria_title')} count={criteria.length} />
      {!texts && criteria.length > 0 && <p className="text-[12px] text-faint">{t('proof_criterion_text_unknown')}</p>}
      {criteria.map((criterion) => <Criterion key={criterion.id} criterion={criterion} current={current} text={texts?.get(criterion.id) ?? null} />)}
    </div>
  );
}

function Criterion({ criterion, current, text }: { criterion: ProofCriterion; current: CurrentTree | null; text: string | null }) {
  const { t } = useTranslation();
  const words = useWords();
  const status = shownStatus(criterion.status, current);
  const inPack = shownStatus(criterion.status, null);
  return (
    <div data-testid="proof-criterion" data-id={criterion.id} data-status={status} className="space-y-1.5 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={BADGE_OF[statusTone(status)]}>{t(`proof_status_${status}`)}</Badge>
        <span className="break-all font-mono text-[12px] text-fg"><HiddenText text={criterion.id} /></span>
        {status !== inPack && <span className="text-[12px] text-faint">{t('proof_status_in_pack', { status: t(`proof_status_${inPack}`) })}</span>}
      </div>
      {text && <p className="whitespace-pre-wrap break-words text-[13px] text-muted"><HiddenText text={text} /></p>}
      {(criterion.checks ?? []).map((check) => (
        <div key={check.index} className="space-y-0.5">
          <pre className="whitespace-pre-wrap break-all rounded-lg border border-line bg-bg px-2 py-1 font-mono text-[12px] text-fg"><HiddenText text={check.run} /></pre>
          <p data-testid="proof-check" data-result={check.result} className="text-[12px] text-muted">
            {t('proof_check_line', { result: words('proof_check_result_', check.result), passes: check.passes, repeat: check.repeat })}
          </p>
        </div>
      ))}
      {(criterion.reasons ?? []).length > 0 && (
        <div className="text-[12px] text-muted">
          <p className="font-medium">{t('proof_reasons')}</p>
          <ul className="list-inside list-disc">
            {criterion.reasons.map((reason, index) => <li key={index} className="break-all"><span className="font-mono">{reason.code}</span>{reason.detail ? <>: <HiddenText text={reason.detail} /></> : null}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The runs of checks in the order of the ledger: what each did, whether it is the pass its check asks for, and the tree it ran on (short id). */
function Receipts({ taskId, answer }: { taskId: string; answer: ProofAnswer }) {
  const { t, lang } = useTranslation();
  const [more, setMore] = useState<{ items: ProofReceipt[]; next: number | null; error: string | null; busy: boolean }>({ items: [], next: answer.receipts.next, error: null, busy: false });
  const final = finalTree(answer.statement);
  const criteria = answer.statement.predicate.criteria ?? [];
  const items = [...answer.receipts.items, ...more.items];
  const loadMore = async () => {
    if (more.next === null || more.busy) return;
    setMore((state) => ({ ...state, busy: true, error: null }));
    try {
      const page = await api.getTaskProof(taskId, { run: answer.run, from: more.next as number });
      if (page.digest !== answer.digest) throw new Error(t('proof_export_mismatch'));
      setMore((state) => ({ items: [...state.items, ...page.receipts.items], next: page.receipts.next, error: null, busy: false }));
    } catch (e) {
      setMore((state) => ({ ...state, busy: false, error: agentErrorText(e, t, t('proof_error')) }));
    }
  };
  return (
    <div className="space-y-2">
      <SectionHeading title={t('proof_receipts_title')} count={answer.receipts.total} />
      {answer.receipts.omitted > 0 && <p className="text-[12px] text-warning">{t('proof_receipts_omitted', { count: answer.receipts.omitted })}</p>}
      {answer.receipts.total === 0 && <p className="text-muted">{t('proof_receipts_none')}</p>}
      <ol className="space-y-1.5 border-l border-line pl-3">
        {items.map((receipt) => {
          const outcome = receiptOutcome(receipt, expectedExitOf(receipt.seq, criteria));
          const place = receiptPlace(receipt, final);
          const tree = receiptTree(receipt);
          return (
            <li key={receipt.seq} data-testid="proof-receipt" data-seq={receipt.seq} data-outcome={outcome.kind} data-place={place} className="space-y-0.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-faint">#{receipt.seq}</span>
                <span className="text-faint">{formatDateTime(receipt.ts, lang === 'en' ? 'en' : 'vi')}</span>
                <Badge variant={BADGE_OF[outcome.tone]}>{t(`proof_outcome_${outcome.kind}`, { exit: receipt.exit ?? '?', signal: receipt.signal ?? '?' })}</Badge>
                <span className="text-muted">{t(`proof_place_${place}`)}</span>
                {tree && <span data-testid="proof-receipt-tree" className="font-mono text-faint" title={receipt.treeAfter?.tree ?? receipt.treeBefore?.tree ?? ''}>{t('proof_receipt_tree', { tree })}</span>}
              </div>
              <pre className="whitespace-pre-wrap break-all font-mono text-fg"><HiddenText text={receipt.command} />{receipt.commandTruncated ? '…' : ''}</pre>
              <p className="break-all text-faint">{t('proof_receipt_meta', { cwd: receipt.cwd, shell: receipt.shell, duration: receipt.durationMs })}</p>
            </li>
          );
        })}
      </ol>
      {more.error && <ErrorLine message={more.error} />}
      {more.next !== null && (
        <Button size="sm" variant="outline" data-testid="proof-receipts-more" disabled={more.busy} onClick={() => void loadMore()}>
          {t('proof_receipts_more', { shown: items.length, total: answer.receipts.total })}
        </Button>
      )}
    </div>
  );
}

/** Saves a text as a file of the browser's downloads: the page never shows it. */
function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const PAGE = 200;

/**
 * The whole statement of the pack, put back from the pages of the json answer, written as canonical JSON. Without a registered secret masked in it, its sha256 is
 * the pack's digest; when it is not, nothing is saved.
 */
async function wholeStatement(taskId: string, answer: ProofAnswer): Promise<{ text: string; masked: boolean; matches: boolean }> {
  const items: ProofReceipt[] = [];
  let masked = answer.masked;
  let from: number | null = 0;
  let total = answer.receipts.total;
  let statement = answer.statement;
  for (let pages = 0; from !== null && pages <= Math.ceil(total / PAGE) + 1; pages++) {
    const page = await api.getTaskProof(taskId, { run: answer.run, from, limit: PAGE });
    if (page.digest !== answer.digest) return { text: '', masked, matches: false };
    if (from === 0) statement = page.statement;
    masked ||= page.masked;
    total = page.receipts.total;
    items.push(...page.receipts.items);
    from = page.receipts.next;
  }
  let text: string;
  try { text = canonicalJson(assembleStatement(statement, items, total)); } catch { return { text: '', masked, matches: false }; }
  return { text, masked, matches: (await sha256Hex(text)) === answer.digest };
}

function ExportMenu({ taskId, answer }: { taskId: string; answer: ProofAnswer }) {
  const { t, lang } = useTranslation();
  const showToast = useAppStore((state) => state.showToast);
  const [busy, setBusy] = useState(false);
  const label: Record<string, TranslationKey> = { json: 'proof_export_json', 'md:vi': 'proof_export_md_vi', 'md:en': 'proof_export_md_en', 'html:vi': 'proof_export_html_vi', 'html:en': 'proof_export_html_en' };

  const run = async (format: ExportFormat, reportLang: ReportLang | null) => {
    if (busy) return;
    setBusy(true);
    const name = exportFileName({ taskId, run: answer.run, format, lang: reportLang });
    try {
      if (format === 'json') {
        const whole = await wholeStatement(taskId, answer);
        if (!whole.text || (!whole.matches && !whole.masked)) {
          showToast(t('proof_export_mismatch'), 'error');
          return;
        }
        saveFile(name, whole.text, 'application/json');
        showToast(whole.masked ? t('proof_export_masked', { name }) : t('proof_export_saved', { name }), whole.masked ? 'info' : 'success');
      } else {
        const text = await api.getProofReport(taskId, format, reportLang === 'en' ? 'en' : 'vi', answer.run);
        saveFile(name, text, format === 'html' ? 'text/html' : 'text/markdown');
        showToast(t('proof_export_saved', { name }), 'success');
      }
    } catch (e) {
      showToast(agentErrorText(e, t, t('proof_export_failed')), 'error');
    } finally { setBusy(false); }
  };

  const copy = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const text = await api.getProofReport(taskId, 'md', lang === 'en' ? 'en' : 'vi', answer.run);
      await navigator.clipboard.writeText(text);
      showToast(t('proof_export_copied'), 'success');
    } catch (e) {
      showToast(agentErrorText(e, t, t('proof_export_failed')), 'error');
    } finally { setBusy(false); }
  };

  return (
    <details data-testid="proof-export" className="rounded-xl border border-line bg-surface">
      <summary className="cursor-pointer select-none px-3 py-2 text-[13px] font-medium text-fg">{t('proof_export_title')}</summary>
      <div className="space-y-2 px-3 pb-3">
        <p className="text-[12px] text-faint">{t('proof_export_note')}</p>
        <div className="flex flex-wrap gap-2">
          {EXPORTS.map(({ format, lang: reportLang }) => {
            const key = reportLang ? `${format}:${reportLang}` : format;
            return (
              <Button key={key} size="sm" variant="outline" data-testid={`proof-export-${key.replace(':', '-')}`} disabled={busy} onClick={() => void run(format, reportLang)}>
                <Download className="h-3.5 w-3.5" />{t(label[key])}
              </Button>
            );
          })}
          <Button size="sm" variant="secondary" data-testid="proof-export-copy" disabled={busy} onClick={() => void copy()}>
            <ClipboardCopy className="h-3.5 w-3.5" />{t('proof_export_copy')}
          </Button>
        </div>
      </div>
    </details>
  );
}
