// The "Connect clients" panel of the MCP tab (P6 ext-20; docs/MCP-SERVER.md "The connection kit"): the snippets lib/mcp-kit.ts builds from
// GET /api/mcp/kit, and what the real component shows for each state the Hub reports: the token masked until shown and never copyable while
// masked, rotate and revoke behind a confirmation, the scope's checkboxes (the last one cannot be unticked), the switch with its restart notice,
// and the Claude Code note that its syntax was not checked. The Hub's side (the routes, the bridge) is tests/verify-mcp-stdio-bridge.mjs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { bundleTsx } from './support/bundle.mjs';

const { loaded, dispose } = await bundleTsx(`
  import React from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
  import { ConnectClientsView, ConnectClientsPanel, MCP_KIT_QUERY } from './src/components/inspector/ConnectClientsPanel';
  import { McpTab } from './src/components/inspector/McpTab';
  import { useAppStore } from './src/store/useAppStore';
  export { kitSnippets, toggledScope, kitErrorKey, psQuote, TOKEN_MASK, URL_PLACEHOLDER } from './src/lib/mcp-kit';
  const wrap = (lang, element, seed) => {
    Object.assign(useAppStore.getInitialState(), { lang });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false, staleTime: Infinity } } });
    for (const [key, value] of seed ?? []) client.setQueryData(key, value);
    const html = renderToStaticMarkup(React.createElement(QueryClientProvider, { client }, element));
    client.clear();
    return html;
  };
  const noop = () => {};
  export const renderView = (data, { token = null, confirming = null, lang = 'en' } = {}) => wrap(lang, React.createElement(ConnectClientsView, {
    data, token, busy: false, confirming, onShow: noop, onHide: noop, onAsk: noop, onCancel: noop, onRotate: noop, onRevoke: noop, onScope: noop, onEnabled: noop,
  }));
  export const renderPanel = (data, lang = 'en') => wrap(lang, React.createElement(ConnectClientsPanel), data ? [[MCP_KIT_QUERY, data]] : []);
  export const renderTab = (kit, lang = 'en') => wrap(lang, React.createElement(McpTab), [[['mcpServers'], { runtime: { state: 'ready' }, configLoaded: true, configError: null, closed: false, maxServers: 64, servers: [] }], [MCP_KIT_QUERY, kit]]);
`, 'chatmcp-mcp-kit-');
after(dispose);
const { renderView, renderPanel, renderTab, kitSnippets, toggledScope, kitErrorKey, psQuote, TOKEN_MASK, URL_PLACEHOLDER } = loaded;

const TOKEN = `dgmcp_${'Q'.repeat(42)}x`;
const KIT = {
  serverName: 'datgold', url: 'http://127.0.0.1:3008/mcp', portChangesAtStart: false,
  node: 'C:\\Program Files\\DatGold\\node\\node.exe', hub: "C:\\Users\\O'Brien\\DatGold\\DATGOLD-HUB\\hub.mjs", stateDir: 'C:\\Users\\O\'Brien\\AppData\\Local\\DatGold',
  tokenVariable: 'CHATMCP_MCP_TOKEN', tokenFileVariable: 'CHATMCP_MCP_TOKEN_FILE',
};
const PROFILES = { verify: ['tasks_run', 'git_diff'], read: ['read_file'], write: ['edit_file', 'run_command'] };
const status = (extra = {}) => ({
  server: { state: 'listening', code: null, url: 'http://127.0.0.1:3008/mcp', port: 3008 },
  setting: { enabled: true, source: 'config', port: 3008, portSource: 'default', variable: 'CHATMCP_MCP_SERVER', portVariable: 'CHATMCP_MCP_SERVER_PORT', restartNeeded: false },
  token: { configured: true, createdAt: '2026-12-08T10:00:00.000Z', scope: ['verify'] },
  profiles: PROFILES, kit: KIT, ...extra,
});
// From an element with this test id to the next part of the panel (the marks inside a part do not end it).
const part = (html, id) => html.match(new RegExp(`<[a-z]+ [^>]*data-testid="${id}"[^>]*>[\\s\\S]*?(?=<[a-z]+ [^>]*data-testid="mcp-kit-(?!token-value|revoked|restart|url|state)|$)`))?.[0] ?? '';
const unescape = (text) => text.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

test('the snippets: Codex and Claude Code read the token from the variable and never hold it; the variable and Claude Desktop hold the token shown, else the mask', () => {
  const masked = kitSnippets(KIT, null);
  assert.equal(masked.codex, 'codex mcp add datgold --url http://127.0.0.1:3008/mcp --bearer-token-env-var CHATMCP_MCP_TOKEN');
  assert.equal(masked.claudeCode, 'claude mcp add --transport http datgold http://127.0.0.1:3008/mcp --header "Authorization: Bearer $env:CHATMCP_MCP_TOKEN"');
  assert.equal(masked.tokenVariable, `$env:CHATMCP_MCP_TOKEN = '${TOKEN_MASK}'\n[Environment]::SetEnvironmentVariable('CHATMCP_MCP_TOKEN', $env:CHATMCP_MCP_TOKEN, 'User')`);
  const desktop = JSON.parse(masked.claudeDesktop);
  assert.deepEqual(desktop, { mcpServers: { datgold: { command: KIT.node, args: [KIT.hub, '--mcp-stdio', '--state-dir', KIT.stateDir], env: { CHATMCP_MCP_TOKEN: TOKEN_MASK } } } });
  assert.doesNotMatch(TOKEN_MASK, /^dgmcp_[A-Za-z0-9_-]{43}$/, 'the mask is no token: the bridge refuses it as malformed');
  const shown = kitSnippets(KIT, TOKEN);
  assert.equal(JSON.parse(shown.claudeDesktop).mcpServers.datgold.env.CHATMCP_MCP_TOKEN, TOKEN);
  assert.match(shown.tokenVariable, new RegExp(`^\\$env:CHATMCP_MCP_TOKEN = '${TOKEN}'\\n`));
  assert.ok(!shown.codex.includes(TOKEN) && !shown.claudeCode.includes(TOKEN));
  assert.equal(kitSnippets({ ...KIT, url: null }, null).codex, `codex mcp add datgold --url ${URL_PLACEHOLDER} --bearer-token-env-var CHATMCP_MCP_TOKEN`);
  assert.equal(psQuote("it's"), "'it''s'");
});

test('the scope: ticking keeps the Hub\'s order, unticking the last profile is refused; the codes the owner can act on have words', () => {
  assert.deepEqual(toggledScope(['verify'], 'write', true), ['verify', 'write']);
  assert.deepEqual(toggledScope(['write', 'verify'], 'read', true), ['verify', 'read', 'write']);
  assert.deepEqual(toggledScope(['verify', 'read'], 'verify', false), ['read']);
  assert.equal(toggledScope(['read'], 'read', false), null);
  assert.deepEqual([kitErrorKey('mcp_server_off'), kitErrorKey('mcp_server_env'), kitErrorKey('mcp_scope_empty'), kitErrorKey('nope'), kitErrorKey(undefined)],
    ['mcp_kit_error_off', 'mcp_kit_error_env', 'mcp_kit_error_scope', null, null]);
});

test('listening, token hidden: the mask, Show, no copy of a snippet that holds the token, Codex and Claude Code copyable; the Claude Code syntax is called unchecked', () => {
  const html = renderView(status());
  assert.match(part(html, 'mcp-kit-state'), />Listening</);
  assert.ok(html.includes(TOKEN_MASK) && !html.includes(TOKEN));
  assert.match(part(html, 'mcp-kit-token'), />Show</);
  assert.doesNotMatch(part(html, 'mcp-kit-token'), /Copy the token/);
  for (const id of ['mcp-kit-snippet-variable', 'mcp-kit-snippet-claude-desktop']) {
    assert.match(part(html, id), /Show the token to copy/, id);
    assert.doesNotMatch(part(html, id), /aria-label="Copy /, id);
  }
  for (const id of ['mcp-kit-snippet-codex', 'mcp-kit-snippet-claude-code']) assert.match(part(html, id), /aria-label="Copy /, id);
  assert.match(part(html, 'mcp-kit-snippet-claude-code'), /was not checked against the claude CLI/);
  assert.match(unescape(part(html, 'mcp-kit-snippet-codex')), /codex mcp add datgold --url http:\/\/127\.0\.0\.1:3008\/mcp --bearer-token-env-var CHATMCP_MCP_TOKEN/);
  assert.match(part(html, 'mcp-kit-scope'), /Verify \(2 tools\)/);
  assert.match(part(html, 'mcp-kit-scope'), /Write \(2 tools\).*Review mode/);
  // The one profile ticked cannot be unticked; the others can be ticked.
  const boxes = [...part(html, 'mcp-kit-scope').matchAll(/<input type="checkbox"[^>]*>/g)].map((match) => match[0]);
  assert.equal(boxes.length, 3);
  assert.match(boxes[0], /checked=""/);
  assert.match(boxes[0], /disabled=""/);
  assert.doesNotMatch(boxes[1], /disabled=""/);
  assert.doesNotMatch(part(html, 'mcp-kit-restart'), /./, 'no restart notice when nothing waits for one');
});

test('the token shown: in the field and the two snippets that hold it, copyable; Hide; rotate and revoke ask to confirm', () => {
  const html = renderView(status({ token: { configured: true, createdAt: null, scope: ['verify', 'read'] } }), { token: TOKEN });
  assert.match(part(html, 'mcp-kit-token-value'), new RegExp(TOKEN));
  assert.match(part(html, 'mcp-kit-token'), /Copy the token/);
  assert.match(part(html, 'mcp-kit-token'), />Hide</);
  assert.ok(unescape(part(html, 'mcp-kit-snippet-claude-desktop')).includes(`"CHATMCP_MCP_TOKEN": "${TOKEN}"`));
  assert.match(part(html, 'mcp-kit-snippet-variable'), /aria-label="Copy /);
  assert.match(part(html, 'mcp-kit-token'), />Rotate</);
  const boxes = [...part(html, 'mcp-kit-scope').matchAll(/<input type="checkbox"[^>]*>/g)].map((match) => match[0]);
  assert.ok(boxes.slice(0, 2).every((box) => /checked=""/.test(box) && !/disabled=""/.test(box)), 'two ticked: either can be unticked');
  assert.match(renderView(status(), { confirming: 'rotate' }), /Rotate: clients with the old token are refused/);
  assert.match(renderView(status(), { confirming: 'revoke' }), /Revoke: every client is refused/);
});

test('revoked: no token to show, a button that makes a new one, the scope kept but not editable', () => {
  const html = renderView(status({ token: { configured: false, createdAt: null, scope: ['verify', 'write'] } }));
  assert.match(part(html, 'mcp-kit-revoked'), /no client is served until you make a new one/);
  assert.match(part(html, 'mcp-kit-token'), /Make a new token/);
  assert.doesNotMatch(part(html, 'mcp-kit-token'), />Show<|>Rotate</);
  assert.ok([...part(html, 'mcp-kit-scope').matchAll(/<input type="checkbox"[^>]*>/g)].every((match) => /disabled=""/.test(match[0])));
});

test('off: no token section, the switch with the restart notice once turned on, the address the setting names; the variable that decides it locks the switch', () => {
  const off = status({ server: { state: 'off', code: null, url: null, port: null }, token: null,
    setting: { enabled: true, source: 'config', port: 3008, portSource: 'default', variable: 'CHATMCP_MCP_SERVER', portVariable: 'CHATMCP_MCP_SERVER_PORT', restartNeeded: true } });
  const html = renderView(off, { lang: 'vi' });
  assert.match(part(html, 'mcp-kit-state'), />Tắt</);
  assert.match(html, /Máy chủ MCP không chạy nên chưa có token/);
  assert.equal(part(html, 'mcp-kit-token'), '');
  assert.match(part(html, 'mcp-kit-restart'), /khởi động lại/);
  assert.match(part(html, 'mcp-kit-switch'), /cổng 3008/);
  assert.ok(!part(html, 'mcp-kit-switch').match(/<input[^>]*disabled=""/), 'the switch can be used');
  const env = renderView(status({ setting: { ...off.setting, source: 'env', restartNeeded: false } }));
  assert.match(part(env, 'mcp-kit-switch'), /<input[^>]*disabled=""/);
  assert.match(part(env, 'mcp-kit-switch'), /CHATMCP_MCP_SERVER decides this/);
  const anyPort = renderView(status({ server: { state: 'off', code: null, url: null, port: null }, token: null, kit: { ...KIT, url: null, portChangesAtStart: true },
    setting: { ...off.setting, port: 0, restartNeeded: false } }));
  assert.match(part(anyPort, 'mcp-kit-switch'), /port chosen at each start/);
  assert.match(part(anyPort, 'mcp-kit-snippets'), /The address is not known/);
  assert.match(part(anyPort, 'mcp-kit-snippets'), /chosen again at each start/);
  const failed = renderView(status({ server: { state: 'failed', code: 'mcp_server_port_in_use', url: null, port: null }, token: null }));
  assert.match(failed, /Error: mcp_server_port_in_use/);
});

test('the panel in the MCP tab: loading without data, the kit with it; never the token in what the status renders', () => {
  assert.match(renderPanel(null), /Reading DatGold&#x27;s MCP server/);
  const tab = renderTab(status());
  assert.match(tab, /data-testid="mcp-tab"/);
  assert.match(tab, /data-testid="mcp-kit"/);
  assert.match(tab, /Connect clients/);
  assert.ok(!tab.includes('dgmcp_Q'));
});

test('the revealed token is kept in the component only: the reveal mutation is reset on Hide, rotate and revoke, and its cache entry has gcTime 0', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = (await readFile(new URL('../src/components/inspector/ConnectClientsPanel.tsx', import.meta.url), 'utf8')).replaceAll('\r', '');
  assert.match(source, /const show = useMutation\(\{ mutationFn: kitApi\.reveal, gcTime: 0,/);
  assert.match(source, /const forget = \(\) => \{ setToken\(null\); show\.reset\(\); \};/);
  assert.match(source, /onHide=\{forget\}/);
  assert.equal([...source.matchAll(/onSuccess: \(\) => \{ forget\(\); setConfirming\(null\); done\(\); \}/g)].length, 2, 'rotate and revoke both forget the token shown');
  assert.doesNotMatch(source, /setToken\(null\)(?!; show\.reset)/, 'no path hides the token without resetting the mutation');
});
