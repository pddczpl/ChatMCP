// "Connect clients": the connection kit of the Hub's own MCP server, in the MCP tab (P6 ext-20; docs/MCP-SERVER.md "The connection kit").
// It reads GET /api/mcp/kit (never the token) and sends the owner's actions to the routes of lib/mcp/kit-api.mjs. The token is fetched only
// when the owner clicks Show, kept in this component's state (never in the query cache) and dropped on Hide, Rotate and Revoke. The snippets
// come from lib/mcp-kit.ts; one that holds the token cannot be copied while the token is hidden.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, KeyRound, RotateCw } from 'lucide-react';
import { request } from '@/lib/api';
import { useTranslation, type Translate } from '@/lib/i18n';
import { MCP_PROFILES, TOKEN_MASK, kitErrorKey, kitSnippets, toggledScope, type McpKitStatus, type McpProfile } from '@/lib/mcp-kit';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { CopyButton } from '@/components/ui/CopyButton';
import { ErrorLine, LoadingLine, SectionHeading } from './parts';

export const MCP_KIT_QUERY = ['mcpKit'] as const;

const post = <T,>(route: string, body: object = {}) => request<T>(route, { method: 'POST', body: JSON.stringify(body) });
export const kitApi = {
  status: () => request<McpKitStatus>('/api/mcp/kit'),
  reveal: () => post<{ token: string }>('/api/mcp/kit/reveal'),
  rotate: () => post<{ rotated: true }>('/api/mcp/kit/rotate'),
  revoke: () => post<{ revoked: true }>('/api/mcp/kit/revoke'),
  setScope: (scope: McpProfile[]) => post<{ scope: McpProfile[] }>('/api/mcp/kit/scope', { scope }),
  setEnabled: (enabled: boolean) => post<{ setting: McpKitStatus['setting'] }>('/api/mcp/kit/setting', { enabled }),
};

function errorText(t: Translate, error: unknown): string {
  const key = kitErrorKey((error as { code?: string } | null)?.code);
  return key ? t(key) : String((error as Error | null)?.message ?? error);
}

function stateTone(state: McpKitStatus['server']['state']): 'success' | 'warning' | 'danger' | 'neutral' {
  if (state === 'listening') return 'success';
  if (state === 'failed' || state === 'unavailable') return 'danger';
  if (state === 'off') return 'neutral';
  return 'warning';
}

/** One snippet: a heading, the text as code, and Copy (not offered for a snippet that holds the token while it is hidden). */
function Snippet({ testId, title, note, text, holdsToken, revealed }: { testId: string; title: string; note?: string; text: string; holdsToken: boolean; revealed: boolean }) {
  const { t } = useTranslation();
  const copyable = !holdsToken || revealed;
  return (
    <div data-testid={testId} className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-fg">{title}</span>
        {copyable ? <CopyButton text={text} label={t('mcp_kit_copy', { what: title })} /> : <span className="text-[12px] text-faint">{t('mcp_kit_copy_after_show')}</span>}
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-line bg-panel px-2.5 py-2 font-mono text-[12px] leading-4 text-fg">{text}</pre>
      {note && <p className="text-[12px] leading-4 text-muted">{note}</p>}
    </div>
  );
}

/** The panel as the status `data` and the revealed `token` make it (rendered by the tests without a Hub). */
export function ConnectClientsView({ data, token, busy, confirming, onShow, onHide, onAsk, onCancel, onRotate, onRevoke, onScope, onEnabled }: {
  data: McpKitStatus; token: string | null; busy: boolean; confirming: 'rotate' | 'revoke' | null;
  onShow: () => void; onHide: () => void; onAsk: (what: 'rotate' | 'revoke') => void; onCancel: () => void; onRotate: () => void; onRevoke: () => void;
  onScope: (scope: McpProfile[]) => void; onEnabled: (enabled: boolean) => void;
}) {
  const { t } = useTranslation();
  const { server, setting, kit } = data;
  const snippets = kitSnippets(kit, token);
  const running = data.token !== null;
  const configured = data.token?.configured === true;
  const scope = data.token?.scope ?? [];
  const revealed = token !== null;
  return (
    <section data-testid="mcp-kit" className="space-y-3 rounded-xl border border-line bg-surface px-3 py-3">
      <div className="space-y-1">
        <SectionHeading title={t('mcp_kit_title')} action={<Badge variant={stateTone(server.state)} data-testid="mcp-kit-state">{t(`mcp_kit_state_${server.state}`)}</Badge>} />
        <p className="text-[12px] leading-4 text-muted">{t('mcp_kit_intro')}</p>
        {server.url && <p className="break-all font-mono text-[12px] text-fg" data-testid="mcp-kit-url">{server.url}</p>}
        {server.code && <p className="text-[12px] text-danger">{t('mcp_kit_server_code', { code: server.code })}</p>}
      </div>

      <div className="space-y-1.5" data-testid="mcp-kit-switch">
        <label className="flex items-start gap-2 text-[12px] text-fg">
          <input type="checkbox" className="mt-0.5" checked={setting.enabled} disabled={busy || setting.source === 'env'} onChange={(event) => onEnabled(event.target.checked)} />
          <span>{t('mcp_kit_enabled', { port: setting.port === 0 ? t('mcp_kit_port_any') : String(setting.port ?? '-') })}</span>
        </label>
        {setting.source === 'env' && <p className="text-[12px] leading-4 text-muted">{t('mcp_kit_enabled_env', { variable: setting.variable })}</p>}
        {setting.restartNeeded && <p role="status" className="text-[12px] leading-4 text-warning" data-testid="mcp-kit-restart">{t('mcp_kit_restart_needed')}</p>}
      </div>

      {!running ? <p className="text-[12px] leading-4 text-muted">{t('mcp_kit_not_running')}</p> : (
        <>
          <div className="space-y-2" data-testid="mcp-kit-token">
            <p className="text-[12px] font-medium text-fg">{t('mcp_kit_token_heading')}</p>
            {configured ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="break-all rounded-md border border-line bg-panel px-2 py-1 font-mono text-[12px] text-fg" data-testid="mcp-kit-token-value">{token ?? TOKEN_MASK}</code>
                  {revealed
                    ? <><CopyButton text={token ?? ''} label={t('mcp_kit_copy_token')} /><Button size="sm" variant="quiet" onClick={onHide}><EyeOff className="h-3.5 w-3.5" />{t('mcp_kit_hide')}</Button></>
                    : <Button size="sm" variant="quiet" disabled={busy} onClick={onShow}><Eye className="h-3.5 w-3.5" />{t('mcp_kit_show')}</Button>}
                </div>
                {data.token?.createdAt && <p className="text-[12px] text-muted">{t('mcp_kit_created', { time: new Date(data.token.createdAt).toLocaleString() })}</p>}
              </>
            ) : <p className="text-[12px] leading-4 text-warning" data-testid="mcp-kit-revoked">{t('mcp_kit_revoked')}</p>}
            <div className="flex flex-wrap gap-1.5">
              {confirming === 'rotate' ? (
                <>
                  <Button size="sm" variant="danger" disabled={busy} onClick={onRotate}>{t('mcp_kit_rotate_confirm')}</Button>
                  <Button size="sm" variant="quiet" onClick={onCancel}>{t('mcp_cancel')}</Button>
                </>
              ) : confirming === 'revoke' ? (
                <>
                  <Button size="sm" variant="danger" disabled={busy} onClick={onRevoke}>{t('mcp_kit_revoke_confirm')}</Button>
                  <Button size="sm" variant="quiet" onClick={onCancel}>{t('mcp_cancel')}</Button>
                </>
              ) : configured ? (
                <>
                  <Button size="sm" variant="quiet" disabled={busy} onClick={() => onAsk('rotate')}><RotateCw className="h-3.5 w-3.5" />{t('mcp_kit_rotate')}</Button>
                  <Button size="sm" variant="quiet" disabled={busy} onClick={() => onAsk('revoke')}>{t('mcp_kit_revoke')}</Button>
                </>
              ) : <Button size="sm" variant="primary" disabled={busy} onClick={onRotate}><KeyRound className="h-3.5 w-3.5" />{t('mcp_kit_new_token')}</Button>}
            </div>
            <p className="text-[12px] leading-4 text-faint">{t('mcp_kit_token_note')}</p>
          </div>

          <fieldset className="space-y-1.5" data-testid="mcp-kit-scope">
            <legend className="text-[12px] font-medium text-fg">{t('mcp_kit_scope_heading')}</legend>
            {MCP_PROFILES.map((profile) => {
              const on = scope.includes(profile);
              const next = toggledScope(scope, profile, !on);
              return (
                <label key={profile} className="flex items-start gap-2 text-[12px] text-fg">
                  <input type="checkbox" className="mt-0.5" checked={on} disabled={busy || !configured || next === null} onChange={() => { if (next) onScope(next); }} />
                  <span className="space-y-0.5">
                    <span className="block">{t(`mcp_kit_profile_${profile}`, { tools: data.profiles[profile]?.length ?? 0 })}</span>
                    <span className="block break-words font-mono text-[12px] text-faint">{(data.profiles[profile] ?? []).join(', ')}</span>
                  </span>
                </label>
              );
            })}
            <p className="text-[12px] leading-4 text-muted">{t('mcp_kit_scope_note')}</p>
          </fieldset>
        </>
      )}

      <div className="space-y-3" data-testid="mcp-kit-snippets">
        <p className="text-[12px] font-medium text-fg">{t('mcp_kit_snippets_heading')}</p>
        {!kit.url && <p className="text-[12px] leading-4 text-warning">{t('mcp_kit_no_url')}</p>}
        {kit.portChangesAtStart && <p className="text-[12px] leading-4 text-warning">{t('mcp_kit_port_changes')}</p>}
        <Snippet testId="mcp-kit-snippet-variable" title={t('mcp_kit_snippet_variable')} note={t('mcp_kit_snippet_variable_note', { variable: kit.tokenVariable })}
          text={snippets.tokenVariable} holdsToken revealed={revealed} />
        <Snippet testId="mcp-kit-snippet-codex" title={t('mcp_kit_snippet_codex')} note={t('mcp_kit_snippet_codex_note')} text={snippets.codex} holdsToken={false} revealed={revealed} />
        <Snippet testId="mcp-kit-snippet-claude-code" title={t('mcp_kit_snippet_claude_code')} note={t('mcp_kit_snippet_claude_code_note')} text={snippets.claudeCode} holdsToken={false} revealed={revealed} />
        <Snippet testId="mcp-kit-snippet-claude-desktop" title={t('mcp_kit_snippet_claude_desktop')} note={t('mcp_kit_snippet_claude_desktop_note', { variable: kit.tokenFileVariable })}
          text={snippets.claudeDesktop} holdsToken revealed={revealed} />
      </div>
    </section>
  );
}

/** The panel with its data: the status every 5 s, the token only on Show. */
export function ConnectClientsPanel() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: MCP_KIT_QUERY, queryFn: kitApi.status, refetchInterval: 5000 });
  const [token, setToken] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'rotate' | 'revoke' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: MCP_KIT_QUERY });
  const done = () => { setFailure(null); void refresh(); };
  const fail = (problem: unknown) => { setFailure(errorText(t, problem)); void refresh(); };
  // The answer of reveal holds the token: the mutation is reset when the token is hidden or goes stale, and with gcTime 0 the mutation
  // cache drops it at once, so the token stays only in this component's state while it is shown.
  const show = useMutation({ mutationFn: kitApi.reveal, gcTime: 0, onSuccess: (answer) => { setToken(answer.token); setFailure(null); }, onError: fail });
  const forget = () => { setToken(null); show.reset(); };
  // A new or revoked token makes the one shown stale: it is dropped, and Show asks for the new one.
  const rotate = useMutation({ mutationFn: kitApi.rotate, onSuccess: () => { forget(); setConfirming(null); done(); }, onError: (problem) => { setConfirming(null); fail(problem); } });
  const revoke = useMutation({ mutationFn: kitApi.revoke, onSuccess: () => { forget(); setConfirming(null); done(); }, onError: (problem) => { setConfirming(null); fail(problem); } });
  const scope = useMutation({ mutationFn: kitApi.setScope, onSuccess: done, onError: fail });
  const enabled = useMutation({ mutationFn: kitApi.setEnabled, onSuccess: done, onError: fail });
  const busy = show.isPending || rotate.isPending || revoke.isPending || scope.isPending || enabled.isPending;

  if (isLoading) return <LoadingLine text={t('mcp_kit_loading')} />;
  if (error || !data) return <ErrorLine message={t('mcp_kit_load_failed', { message: errorText(t, error) })} />;
  return (
    <div className="space-y-2">
      {failure && <ErrorLine message={failure} />}
      <ConnectClientsView data={data} token={token} busy={busy} confirming={confirming}
        onShow={() => show.mutate()} onHide={forget} onAsk={setConfirming} onCancel={() => setConfirming(null)}
        onRotate={() => rotate.mutate()} onRevoke={() => revoke.mutate()} onScope={(next) => scope.mutate(next)} onEnabled={(next) => enabled.mutate(next)} />
    </div>
  );
}
