// The stdio bridge of the Hub's MCP server and its connection kit (docs/MCP-SERVER.md "The stdio bridge" and "The connection kit", roadmap P6
// ext-20).
//
//   1. The command line: --mcp-stdio takes --state-dir and --token-file only; --token-file needs it; a token on the command line is refused
//      without being repeated, also by a real `node hub.mjs`.
//   2. The token: --token-file, then CHATMCP_MCP_TOKEN, then CHATMCP_MCP_TOKEN_FILE; a malformed one is refused without being printed; a token
//      file another account can read is refused (Windows: its DACL; POSIX: its mode and owner).
//   3. The endpoint file (lib/mcp/server-endpoint.mjs) and what the bridge makes of it: not running, off, failed, a file left by a Hub that
//      stopped, a port another program holds, a listener that cannot be found out.
//   4. The relay on pipes, with a transport that stands in for the SDK's: answers, notifications, the protocol version of a 2025 client, parse
//      errors, batches, long lines, CRLF and split lines, cancellation (also before the request went out), duplicate ids, the refusals and
//      what they reset, the end of the input; the port's owner asked once per transport and again when the Hub's process is gone.
//   5. A real hub.mjs with its MCP server on, and `node hub.mjs --mcp-stdio` spawned by the SDK's v2 stdio client (2026-07-28 and 2025): the
//      tools, a call, the scope's refusal, a check the owner denies in the dashboard and one the owner allows (whose test proves that the Hub
//      kept CHATMCP_MCP_TOKEN from its children); no process below the bridge and no socket it listens on; the token in no argument and no
//      output; a wrong token; a token file; the kit routes (a status without the token, reveal, the scope at once, rotate, revoke); the Hub
//      stopped, a file left by a killed Hub, a port that another program holds (it receives nothing).
//   6. A Hub with the server off: the bridge says so; the owner turns it on through the kit and, after a restart, the bridge relays.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { parseArguments } from '../hub.mjs';
import { protectDirectory } from '../lib/hub-session.mjs';
import { locateMcpRuntime, loadMcpSdk } from '../lib/mcp/sdk.mjs';
import { mcpEndpointFile, publishMcpEndpoint, readMcpEndpoint } from '../lib/mcp/server-endpoint.mjs';
import { McpServerTokenStore } from '../lib/mcp/server-token.mjs';
import { MCP_SERVER_PORT_VARIABLE, MCP_SERVER_VARIABLE } from '../lib/mcp/server-setting.mjs';
import {
  BRIDGE_ERROR_CODE, MAX_LINE_BYTES, MCP_TOKEN_FILE_VARIABLE, MCP_TOKEN_VARIABLE, assertOwnerOnly, createStdioBridge, describeSendFailure, processAlive, readTokenFile, resolveEndpoint, resolveToken,
} from '../lib/mcp/stdio-bridge.mjs';
import { createProtector } from '../lib/secret-box.mjs';
import { HUB_ROOT, cleanEnvironment, freePort, startHub, waitFor } from './e2e/hub-process.mjs';
import { RUNTIME_INSTALL, processTable, runtimeRoot } from './support/mcp-tools.mjs';
import { powerShellChildEnvironment, windowsPowerShellPath } from './support/powershell-environment.mjs';

const runtime = runtimeRoot();
if (!runtime) {
  console.log(`CHATMCP_TEST_SKIP: the MCP SDK runtime is not installed (run: ${RUNTIME_INSTALL})`);
  process.exit(0);
}
const sdk = await loadMcpSdk({ roots: [runtime] });
const { StdioClientTransport } = await import(pathToFileURL(locateMcpRuntime([runtime]).entries.stdio).href);

let passed = 0;
let failures = 0;
async function test(name, body) {
  try { await body(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failures += 1; console.error(`FAIL ${name}\n${error?.stack ?? error}`); }
}

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chatmcp-mcp-bridge-')));
const folder = (name) => { const dir = path.join(scratch, name); fs.mkdirSync(dir, { recursive: true }); return dir; };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HUB_JS = path.join(HUB_ROOT, 'hub.mjs');
const TOKEN_A = `dgmcp_${'A'.repeat(43)}`;
const TOKEN_B = `dgmcp_${'b'.repeat(42)}-`;
const textOf = (result) => (result?.content ?? []).map((part) => part.text ?? '').join('\n');
const codeOf = (result) => result?.structuredContent?.error?.code ?? null;
const sorted = (list) => [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const VERIFY = ['git_diff', 'git_status', 'studio_checks', 'studio_diff_check', 'studio_review', 'tasks_cancel', 'tasks_run', 'tasks_status', 'test_discover', 'test_results', 'test_run'];
const READ = ['code_symbols', 'find_definition', 'find_files', 'find_references', 'git_log', 'list_directory', 'read_file', 'repo_map', 'search_files'];

/** A rejection's own error: a fault of the bridge carries `code`. */
async function refusal(promise) {
  try { await promise; } catch (error) { return error; }
  throw new Error('expected a refusal');
}

/** An owner-only folder (the session folder's ACL on Windows, mode 0700 elsewhere): a file made in it can be read by the owner alone. */
function ownerOnlyFolder(name) {
  const dir = path.join(scratch, name);
  protectDirectory(dir);
  return dir;
}

/** A file another account can read: on Windows the ACL a temp folder hands down (SYSTEM, Administrators, the user), elsewhere mode 0644. */
function openFile(name, text) {
  const file = path.join(folder('open'), name);
  fs.writeFileSync(file, text);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o644);
  return file;
}

function ownerFile(name, text) {
  const file = path.join(ownerOnlyFolder(`owner-${name}`), name);
  fs.writeFileSync(file, text, { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(file, 0o600);
  return file;
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The relay on pipes
// ---------------------------------------------------------------------------------------------------------------------------------------
/** A stand-in for the SDK's StreamableHTTPClientTransport: what each method does is scripted; every instance and call is recorded. */
function fakeSdk(script = {}) {
  const made = [];
  class FakeTransport {
    constructor(url, options) {
      this.url = String(url); this.options = options; this.sent = []; this.versions = []; this.closed = false; this.started = false;
      made.push(this);
    }
    async start() { this.started = true; }
    setProtocolVersion(version) { this.versions.push(version); }
    async close() { this.closed = true; }
    // As the SDK's does: a failed send is reported to onerror, then thrown.
    async send(message, options = {}) {
      try { return await this.#send(message, options); } catch (error) { this.onerror?.(error); throw error; }
    }
    async #send(message, { requestSignal } = {}) {
      this.sent.push(message);
      const behaviour = script[message.method] ?? 'echo';
      if (typeof behaviour === 'function') return behaviour(message, this, requestSignal);
      if (behaviour === 'echo') { if (message.id !== undefined) setImmediate(() => this.onmessage?.({ jsonrpc: '2.0', id: message.id, result: { echo: message.params ?? null } })); return; }
      if (behaviour === 'slow') {
        return new Promise((resolve, reject) => requestSignal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }));
      }
      throw new Error(`unknown behaviour ${behaviour}`);
    }
  }
  return { sdk: { StreamableHTTPClientTransport: FakeTransport }, made };
}
const brandedError = (brand, fields = {}) => { class Branded extends Error {} Object.defineProperty(Branded, 'mcpBrand', { value: brand }); return Object.assign(new Branded('x'), fields); };
const httpError = (status) => { const error = brandedError('mcp.SdkHttpError', { name: 'SdkHttpError' }); Object.defineProperty(error, 'status', { get: () => status }); error.data = { status }; return error; };

function pipeBridge({ script, env = { [MCP_TOKEN_VARIABLE]: TOKEN_A }, endpoint = { pid: 4242, state: 'listening', port: 50123, nonce: 'n1', code: null }, listener = 4242, ...rest } = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const errors = new PassThrough();
  const out = [];
  const err = [];
  let buffered = '';
  output.on('data', (chunk) => { buffered += chunk; let index; while ((index = buffered.indexOf('\n')) >= 0) { out.push(buffered.slice(0, index)); buffered = buffered.slice(index + 1); } });
  errors.on('data', (chunk) => err.push(String(chunk)));
  const fake = fakeSdk(script);
  const state = { endpoint, listener, alive: true, listenerAsked: 0 };
  const bridge = createStdioBridge({
    hubDirectory: path.join(scratch, 'pipe-data'), env, input, output, errors, sdk: fake.sdk,
    readEndpoint: async () => (typeof state.endpoint === 'function' ? state.endpoint() : state.endpoint),
    listenerPid: async () => { state.listenerAsked += 1; return typeof state.listener === 'function' ? state.listener() : state.listener; },
    alive: () => state.alive, ...rest,
  });
  return {
    bridge, fake, state, input, out, err: () => err.join(''),
    send: (value) => input.write(typeof value === 'string' ? value : `${JSON.stringify(value)}\n`),
    parsed: () => out.map((line) => JSON.parse(line)),
    until: (count, label = `${count} answers`) => waitFor(() => out.length >= count, { timeoutMs: 5000, intervalMs: 5, label }),
  };
}

try {
  // -------------------------------------------------------------------------------------------------------------------------------------
  // 1. The command line
  // -------------------------------------------------------------------------------------------------------------------------------------
  await test('the command line: --mcp-stdio takes the data folder and a token file and nothing that starts a Hub; a token on it is refused unrepeated', () => {
    const options = parseArguments(['--mcp-stdio', '--state-dir', 'data', '--token-file', 'token.txt'], {});
    assert.equal(options.mcpStdio, true);
    assert.equal(options.stateDir, path.resolve('data'));
    assert.equal(options.tokenFile, path.resolve('token.txt'));
    assert.equal(parseArguments(['--port', '3101'], {}).mcpStdio, false);
    assert.equal(parseArguments(['--port', '3101'], {}).tokenFile, null);
    assert.equal(parseArguments(['--mcp-stdio', '--no-open'], {}).mcpStdio, true);
    for (const extra of [['--port', '3101'], ['--project', 'p'], ['--log-file', 'l'], ['--backend', 'local']]) {
      assert.throws(() => parseArguments(['--mcp-stdio', ...extra], {}), /--mcp-stdio takes only --state-dir and --token-file/, extra.join(' '));
    }
    assert.throws(() => parseArguments(['--token-file', 'token.txt'], {}), /--token-file goes with --mcp-stdio only/);
    for (const args of [['--mcp-stdio', '--state-dir', TOKEN_A], ['--mcp-stdio', TOKEN_A], ['--mcp-stdio', `--token=${TOKEN_A}`], ['--mcp-stdio', '--state-dir', 'x', '--token-file', `DGMCP_${'z'.repeat(43)}`]]) {
      let message = '';
      try { parseArguments(args, {}); } catch (error) { message = error.message; }
      assert.match(message, /Never put the MCP access token on the command line/, args.join(' '));
      assert.ok(!message.includes(args.at(-1).slice(6)), 'the refusal does not repeat the argument');
    }
  });

  // -------------------------------------------------------------------------------------------------------------------------------------
  // 2. The token
  // -------------------------------------------------------------------------------------------------------------------------------------
  await test('the token: --token-file before CHATMCP_MCP_TOKEN before CHATMCP_MCP_TOKEN_FILE; malformed or missing ones are refused and never repeated', async () => {
    const fileA = ownerFile('a.txt', `\uFEFF${TOKEN_A}\r\n`);
    const fileB = ownerFile('b.txt', TOKEN_B);
    assert.deepEqual(await resolveToken({ env: { [MCP_TOKEN_VARIABLE]: `  ${TOKEN_A}\n` } }), { token: TOKEN_A, source: 'env' });
    assert.deepEqual(await resolveToken({ tokenFile: fileB, env: { [MCP_TOKEN_VARIABLE]: TOKEN_A } }), { token: TOKEN_B, source: 'file' });
    assert.deepEqual(await resolveToken({ env: { [MCP_TOKEN_VARIABLE]: TOKEN_A, [MCP_TOKEN_FILE_VARIABLE]: fileB } }), { token: TOKEN_A, source: 'env' });
    assert.deepEqual(await resolveToken({ env: { [MCP_TOKEN_VARIABLE]: '   ', [MCP_TOKEN_FILE_VARIABLE]: ` ${fileA} ` } }), { token: TOKEN_A, source: 'file' }, 'a BOM and CRLF are dropped');
    const missing = await refusal(resolveToken({ env: {} }));
    assert.equal(missing.code, 'mcp_token_missing');
    assert.match(missing.message, /CHATMCP_MCP_TOKEN/);
    for (const bad of [`${TOKEN_A}x`, TOKEN_A.slice(0, -1), `dgmcp_${'A'.repeat(20)} ${'A'.repeat(22)}`, `Bearer ${TOKEN_A}`, `sk-${'q'.repeat(43)}`, `dgmcp_${'é'.repeat(43)}`]) {
      const error = await refusal(resolveToken({ env: { [MCP_TOKEN_VARIABLE]: bad } }));
      assert.equal(error.code, 'mcp_token_invalid', bad);
      assert.ok(!error.message.includes(bad.trim()) && !error.message.includes('AAAAAAAAAA'), 'the refusal never repeats the value');
    }
    const wrongFile = ownerFile('wrong.txt', `${TOKEN_A}\n${TOKEN_B}\n`);
    const twoTokens = await refusal(resolveToken({ tokenFile: wrongFile, env: {} }));
    assert.equal(twoTokens.code, 'mcp_token_invalid');
    assert.ok(!twoTokens.message.includes(TOKEN_A) && !twoTokens.message.includes(TOKEN_B));
    const big = ownerFile('big.txt', `${TOKEN_A}${' '.repeat(5000)}`);
    assert.equal((await refusal(readTokenFile(big))).code, 'mcp_token_invalid', 'a file over 4 KiB holds more than a token');
    assert.equal((await refusal(readTokenFile(path.join(scratch, 'nothing.txt')))).code, 'mcp_token_file_unreadable');
    const folderRefusal = await refusal(readTokenFile(ownerOnlyFolder('a-folder')));
    assert.deepEqual([folderRefusal.code, /is not a file/.test(folderRefusal.message)], ['mcp_token_file_unreadable', true], 'a folder is not a token file');
  });

  await test('a token file that another account can read is refused: the real file system of this platform', async () => {
    const open = openFile('open.txt', TOKEN_A);
    const error = await refusal(resolveToken({ tokenFile: open, env: { [MCP_TOKEN_VARIABLE]: TOKEN_B } }));
    assert.equal(error.code, 'mcp_token_file_open', error.message);
    assert.ok(!error.message.includes(TOKEN_A));
    if (process.platform === 'win32') assert.match(error.message, /SY|BA|BU|AU|WD|S-1-/, 'it names who else can read it');
    else assert.match(error.message, /mode 644/);
    assert.equal((await resolveToken({ tokenFile: ownerFile('mine.txt', TOKEN_A), env: {} })).token, TOKEN_A, 'a file only the owner can read is used');
  });

  await test('owner-only, rule by rule: Windows principals (the user alone, LA for the RID-500 account, an unreadable list) and POSIX owner and mode bits', async () => {
    const sid = 'S-1-5-21-1-2-3-1001';
    const win = (principals, userSid = sid) => assertOwnerOnly('f', {}, { platform: 'win32', userSid: () => userSid, principals: () => principals });
    await win([sid, sid]);
    await win(['LA'], 'S-1-5-21-1-2-3-500');
    for (const others of [[sid, 'SY'], [sid, 'BA'], ['BU'], [sid, 'S-1-5-21-9-9-9-1002'], ['LA']]) {
      const error = await refusal(win(others));
      assert.equal(error.code, 'mcp_token_file_open', others.join());
      assert.ok(others.filter((name) => name !== sid).every((name) => error.message.includes(name)), error.message);
    }
    const unknown = await refusal(assertOwnerOnly('f', {}, { platform: 'win32', userSid: () => { throw new Error('whoami failed'); }, principals: () => [] }));
    assert.equal(unknown.code, 'mcp_token_file_acl_unknown');
    const posix = (mode, uid = 1000) => assertOwnerOnly('f', { mode: 0o100000 | mode, uid }, { platform: 'linux', uid: 1000 });
    await posix(0o600);
    await posix(0o400);
    await posix(0o700);
    for (const mode of [0o640, 0o604, 0o610, 0o601, 0o660, 0o644]) assert.equal((await refusal(posix(mode))).code, 'mcp_token_file_open', mode.toString(8));
    assert.match((await refusal(posix(0o600, 0))).message, /belongs to another account/);
  });

  await test('revoke in the token store: the file keeps the scope and no digest; the next start has no token, then makes one nobody has seen', async () => {
    const dir = ownerOnlyFolder('revoke-store');
    const protector = createProtector({ bundleRoot: HUB_ROOT, directory: dir });
    const lines = [];
    const store = new McpServerTokenStore({ directory: dir, protector, log: (line) => lines.push(line) });
    await store.load();
    await store.ensure();
    const old = await store.reveal();
    await store.setScope(['read', 'verify']);
    await store.revoke();
    assert.deepEqual([store.status().configured, store.status().createdAt, store.verify(old)], [false, null, false]);
    assert.equal((await refusal(store.reveal())).code, 'mcp_server_no_token');
    assert.equal((await refusal(store.setScope(['verify']))).code, 'mcp_server_no_token');
    const saved = JSON.parse(fs.readFileSync(store.file, 'utf8'));
    assert.deepEqual([Object.keys(saved).sort(), saved.scope], [['revokedAt', 'scope', 'version'], ['verify', 'read']]);
    const next = new McpServerTokenStore({ directory: dir, protector, log: (line) => lines.push(line) });
    await next.load();
    assert.deepEqual([next.status().configured, [...next.scope()]], [false, ['verify', 'read']], 'the scope survives, the token does not');
    assert.equal(lines.filter((line) => /the access token was revoked; a new one will be made/.test(line)).length, 1);
    assert.ok(!lines.some((line) => /holds no usable token/.test(line)), 'a revoked file is not a damaged one');
    assert.equal((await next.ensure()).created, true);
    const fresh = await next.reveal();
    assert.deepEqual([fresh !== old, next.verify(old), next.verify(fresh), [...next.scope()]], [true, false, true, ['verify', 'read']]);
  });

  // -------------------------------------------------------------------------------------------------------------------------------------
  // 3. The endpoint
  // -------------------------------------------------------------------------------------------------------------------------------------
  await test('the endpoint file: written beside the session file, read back exactly, removed only by the Hub that wrote it; damaged ones are no record', async () => {
    const data = folder('endpoint');
    fs.mkdirSync(path.join(data, 'run'), { recursive: true });
    assert.equal(await readMcpEndpoint(data), null, 'no file: no record');
    const first = await publishMcpEndpoint(data, { state: 'listening', port: 50123, url: 'http://127.0.0.1:50123/mcp' }, { pid: 4242 });
    assert.equal(first.file, mcpEndpointFile(data));
    assert.equal(first.file, path.join(data, 'run', 'mcp-endpoint.json'));
    const record = await readMcpEndpoint(data);
    assert.deepEqual({ ...record }, { pid: 4242, state: 'listening', nonce: first.nonce, port: 50123, code: null });
    const saved = JSON.parse(fs.readFileSync(first.file, 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['app', 'nonce', 'pid', 'port', 'state', 'version', 'writtenAt'], 'no secret and nothing else in the file');
    // A newer Hub's record is not removed by the older one's stop.
    const second = await publishMcpEndpoint(data, { state: 'off' }, { pid: 4343 });
    await first.remove();
    assert.equal((await readMcpEndpoint(data)).pid, 4343);
    assert.deepEqual({ ...(await readMcpEndpoint(data)) }, { pid: 4343, state: 'off', nonce: second.nonce, port: null, code: null });
    await second.remove();
    assert.equal(fs.existsSync(second.file), false);
    await second.remove();
    // States and codes.
    await publishMcpEndpoint(data, { state: 'failed', code: 'mcp_server_port_in_use' }, { pid: 7 });
    assert.equal((await readMcpEndpoint(data)).code, 'mcp_server_port_in_use');
    await publishMcpEndpoint(data, { state: 'listening' }, { pid: 7 });
    assert.equal((await readMcpEndpoint(data)).state, 'failed', 'listening without a port is a failure');
    await publishMcpEndpoint(data, { state: 'nonsense', code: 'Bad Code!' }, { pid: 7 });
    assert.deepEqual([(await readMcpEndpoint(data)).state, (await readMcpEndpoint(data)).code], ['failed', null]);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(mcpEndpointFile(data), 'utf8'))).sort(), ['app', 'nonce', 'pid', 'state', 'version', 'writtenAt'], 'a code that is not one is not written');
    fs.writeFileSync(mcpEndpointFile(data), JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 3, state: 'failed', code: '<b>x</b>', nonce: 'x' }));
    assert.deepEqual([(await readMcpEndpoint(data)).state, (await readMcpEndpoint(data)).code], ['failed', null], 'nor read');
    await publishMcpEndpoint(data, null, { pid: 7 });
    assert.equal((await readMcpEndpoint(data)).state, 'failed');
    for (const damaged of ['{', '[]', 'null', JSON.stringify({ version: 2, app: 'chatmcp-local-hub', pid: 1, state: 'off', nonce: 'x' }),
      JSON.stringify({ version: 1, app: 'other', pid: 1, state: 'off', nonce: 'x' }), JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 0, state: 'off', nonce: 'x' }),
      JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 1, state: 'sleeping', nonce: 'x' }), JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 1, state: 'off', nonce: '' }),
      JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 1, state: 'listening', port: 70000, nonce: 'x' }), JSON.stringify({ version: 1, app: 'chatmcp-local-hub', pid: 1.5, state: 'off', nonce: 'x' })]) {
      fs.writeFileSync(mcpEndpointFile(data), damaged);
      assert.equal(await readMcpEndpoint(data), null, damaged);
    }
  });

  await test('what the bridge makes of the endpoint: not running, off, failed, a file a stopped Hub left, another program on the port, an unknown listener', async () => {
    const at = (record, listener) => resolveEndpoint('D:\\data', { readEndpoint: async () => record, listenerPid: async () => { if (listener instanceof Error) throw listener; return listener; } });
    const codeOfFault = async (record, listener) => (await refusal(at(record, listener))).code;
    assert.equal(await codeOfFault(null, 1), 'hub_not_running');
    assert.match((await refusal(at(null, 1))).message, /not running for the data folder D:\\data/);
    assert.equal(await codeOfFault({ pid: 9, state: 'off', nonce: 'n', port: null, code: null }, 9), 'mcp_server_off');
    assert.equal(await codeOfFault({ pid: 9, state: 'unavailable', nonce: 'n', port: null, code: 'mcp_runtime_missing' }, 9), 'mcp_server_failed');
    assert.match((await refusal(at({ pid: 9, state: 'failed', nonce: 'n', port: null, code: 'mcp_server_port_in_use' }, 9))).message, /failed, mcp_server_port_in_use/);
    assert.equal(await codeOfFault({ pid: 9, state: 'closed', nonce: 'n', port: null, code: null }, 9), 'mcp_server_failed');
    const listening = { pid: 9, state: 'listening', nonce: 'n', port: 50123, code: null };
    assert.equal(await codeOfFault(listening, null), 'hub_not_running', 'nothing listens: a file a stopped Hub left');
    assert.equal(await codeOfFault(listening, 10), 'mcp_endpoint_mismatch');
    assert.match((await refusal(at(listening, 10))).message, /pid 10.*pid 9/);
    assert.equal(await codeOfFault(listening, new Error('netstat failed')), 'mcp_listener_unknown');
    assert.deepEqual(await at(listening, 9), { pid: 9, port: 50123, nonce: 'n', url: 'http://127.0.0.1:50123/mcp' });
  });

  await test('whether the Hub\'s process runs: this one does, one of another account does (EPERM), a pid no system gives out does not', () => {
    assert.equal(processAlive(process.pid), true);
    // Windows' System process (pid 4) and Linux's init (pid 1) answer EPERM to an account that is not an administrator or root.
    assert.equal(processAlive(process.platform === 'win32' ? 4 : 1), true);
    // Windows gives out multiples of 4 only; Linux's highest pid is 2^22.
    assert.equal(processAlive(4_194_305), false);
  });

  await test('a failed send in plain words: the token, the scope, the other statuses, a Hub that stopped; never the server\'s text', () => {
    assert.equal(describeSendFailure(httpError(401)).code, 'mcp_token_refused');
    assert.equal(describeSendFailure(brandedError('mcp.UnauthorizedError')).code, 'mcp_token_refused');
    const scope = describeSendFailure(brandedError('mcp.InsufficientScopeError', { requiredScope: 'write' }));
    assert.deepEqual([scope.code, /the write profile/.test(scope.message)], ['mcp_scope_refused', true]);
    assert.match(describeSendFailure(brandedError('mcp.InsufficientScopeError', { requiredScope: '"><script>' })).message, /this tool/);
    assert.equal(describeSendFailure(httpError(403)).code, 'mcp_forbidden');
    assert.equal(describeSendFailure(httpError(413)).code, 'mcp_request_too_large');
    assert.equal(describeSendFailure(httpError(429)).code, 'mcp_rate_limited');
    assert.deepEqual([describeSendFailure(httpError(500)).code, describeSendFailure(httpError(500)).message], ['mcp_http_error', 'DatGold answered HTTP 500.']);
    const refused = describeSendFailure(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }));
    assert.deepEqual([refused.code, refused.reconnect], ['hub_not_running', true]);
    assert.equal(describeSendFailure(Object.assign(new Error('x'), { code: 'ECONNRESET' })).code, 'hub_not_running');
    const other = describeSendFailure(Object.assign(new Error(`server said ${TOKEN_A}`), { code: 'EWEIRD' }));
    assert.deepEqual([other.code, other.message], ['bridge_error', 'The bridge could not reach DatGold (EWEIRD).']);
    assert.ok(!JSON.stringify(describeSendFailure(Object.assign(httpError(400), { message: `Error POSTing to endpoint: ${TOKEN_A}` }))).includes(TOKEN_A));
  });

  // -------------------------------------------------------------------------------------------------------------------------------------
  // 4. The relay on pipes
  // -------------------------------------------------------------------------------------------------------------------------------------
  await test('the relay: a request is answered, a notification is sent and answers nothing, the transport gets the token, 127.0.0.1 and the endpoint\'s port', async () => {
    const pipe = pipeBridge();
    pipe.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    pipe.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    pipe.send({ jsonrpc: '2.0', id: 'two', method: 'ping' });
    await pipe.until(2);
    await sleep(20);
    assert.deepEqual(pipe.parsed(), [{ jsonrpc: '2.0', id: 1, result: { echo: {} } }, { jsonrpc: '2.0', id: 'two', result: { echo: null } }]);
    assert.equal(pipe.fake.made.length, 1, 'one transport for the whole conversation');
    const [transport] = pipe.fake.made;
    assert.equal(transport.url, 'http://127.0.0.1:50123/mcp');
    assert.equal(transport.started, true);
    assert.deepEqual(transport.options, { requestInit: { headers: { authorization: `Bearer ${TOKEN_A}` } } });
    assert.deepEqual(transport.sent.map((message) => message.method), ['tools/list', 'notifications/initialized', 'ping']);
    assert.equal(pipe.bridge.inflight(), 0);
    assert.match(pipe.err(), /relaying to the DatGold Hub \(pid 4242\) at http:\/\/127\.0\.0\.1:50123\/mcp/);
    assert.ok(!pipe.err().includes(TOKEN_A));
    pipe.input.end();
    await pipe.bridge.closed;
    assert.equal(transport.closed, true, 'the end of the input closes the transport');
  });

  await test('a 2025 client: the version its initialize negotiated is set on the transport; a modern answer or another method sets nothing', async () => {
    const pipe = pipeBridge({ script: {
      initialize: (message, transport) => { setImmediate(() => transport.onmessage({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: {} } })); },
      'server/discover': (message, transport) => { setImmediate(() => transport.onmessage({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2026-07-28', supportedVersions: ['2026-07-28'] } })); },
    } });
    pipe.send({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} });
    await pipe.until(1);
    pipe.send({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    await pipe.until(2);
    assert.deepEqual(pipe.fake.made[0].versions, ['2025-06-18']);
    pipe.input.end();
    await pipe.bridge.closed;
  });

  await test('lines: CRLF, a line split across chunks, blank lines; not JSON is -32700, a batch or no JSON-RPC 2.0 is -32600; a line over 4 MiB is dropped and the next works', async () => {
    const pipe = pipeBridge();
    pipe.send('{"jsonrpc":"2.0","id":1,"method":"a"}\r\n');
    pipe.send('{"jsonrpc":"2.0",');
    pipe.send('"id":2,"method":"b"}\n\n  \r\n');
    await pipe.until(2);
    pipe.send('not json\n');
    pipe.send('[{"jsonrpc":"2.0","id":3,"method":"c"}]\n');
    pipe.send('{"jsonrpc":"1.0","id":4,"method":"d"}\n');
    pipe.send('"text"\n');
    await pipe.until(6);
    const answers = pipe.parsed();
    assert.deepEqual(answers.slice(0, 2).map((answer) => answer.id), [1, 2]);
    assert.deepEqual(answers.slice(2).map((answer) => [answer.id, answer.error.code, answer.error.data.code]),
      [[null, -32700, 'parse_error'], [null, -32600, 'invalid_request'], [null, -32600, 'invalid_request'], [null, -32600, 'invalid_request']]);
    assert.match(answers[3].error.message, /batches are not supported/);
    // An over-long line, in pieces, then a normal one.
    const piece = 'x'.repeat(1024 * 1024);
    pipe.send(`{"jsonrpc":"2.0","id":5,"method":"big","params":{"p":"`);
    for (let i = 0; i < 4; i += 1) pipe.send(piece);
    await sleep(30);
    assert.equal(pipe.bridge.buffered(), 0, 'past the limit, the rest of the line is not kept');
    pipe.send(piece);
    pipe.send('"}}\n');
    pipe.send('{"jsonrpc":"2.0","id":6,"method":"after"}\n');
    await pipe.until(8);
    const tail = pipe.parsed().slice(6);
    assert.deepEqual([tail[0].id, tail[0].error.data.code, tail[0].error.code], [null, 'message_too_large', -32600]);
    assert.equal(tail[1].id, 6);
    assert.ok(!pipe.fake.made[0].sent.some((message) => message.method === 'big'), 'the long message never went out');
    // Exactly at the limit is accepted (the line without its newline).
    const frame = '{"jsonrpc":"2.0","id":7,"method":"exact","params":{"p":""}}';
    const exact = `${frame.slice(0, -3)}${'y'.repeat(MAX_LINE_BYTES - frame.length)}${frame.slice(-3)}`;
    assert.equal(Buffer.byteLength(exact), MAX_LINE_BYTES);
    pipe.send(`${exact}\n`);
    await pipe.until(9);
    assert.equal(pipe.parsed()[8].id, 7);
    pipe.input.end();
    await pipe.bridge.closed;
  });

  await test('a cancelled request is aborted and never answered; the cancellation is not sent on; a duplicate id in flight is refused; the end of the input aborts the rest', async () => {
    let aborted = 0;
    let answerLate = null;
    const pipe = pipeBridge({ script: {
      slow: (message, transport, signal) => new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted += 1; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true })),
      // Sent at once; the answer comes later, as on a stream.
      late: (message, transport) => { answerLate = () => transport.onmessage({ jsonrpc: '2.0', id: message.id, result: { late: true } }); },
    } });
    pipe.send({ jsonrpc: '2.0', id: 'L', method: 'late' });
    await waitFor(() => answerLate !== null, { timeoutMs: 2000, intervalMs: 5, label: 'the late request sent' });
    pipe.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'L' } });
    await sleep(20);
    answerLate();
    assert.equal(pipe.bridge.inflight(), 0);
    pipe.send({ jsonrpc: '2.0', id: 5, method: 'slow' });
    await waitFor(() => pipe.fake.made[0]?.sent.length === 2, { timeoutMs: 2000, intervalMs: 5, label: 'the request sent' });
    assert.equal(pipe.bridge.inflight(), 1);
    pipe.send({ jsonrpc: '2.0', id: 5, method: 'slow' });
    await pipe.until(1);
    assert.deepEqual([pipe.parsed()[0].id, pipe.parsed()[0].error.data.code], [5, 'duplicate_request_id']);
    pipe.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 5, reason: 'user' } });
    await waitFor(() => aborted === 1 && pipe.bridge.inflight() === 0, { timeoutMs: 2000, intervalMs: 5, label: 'the abort' });
    pipe.send({ jsonrpc: '2.0', id: 6, method: 'ping' });
    await pipe.until(2);
    assert.deepEqual(pipe.parsed().map((answer) => answer.id), [5, 6], 'nothing for the cancelled requests, even an answer that came');
    assert.ok(!pipe.fake.made[0].sent.some((message) => message.method === 'notifications/cancelled'));
    pipe.send({ jsonrpc: '2.0', id: 7, method: 'slow' });
    pipe.send({ jsonrpc: '2.0', id: 8, method: 'slow' });
    await waitFor(() => pipe.fake.made[0].sent.filter((message) => message.method === 'slow').length === 3, { timeoutMs: 2000, intervalMs: 5, label: 'two more sent' });
    assert.equal(pipe.bridge.inflight(), 2);
    pipe.input.end();
    await pipe.bridge.closed;
    await sleep(20);
    assert.equal(aborted, 3);
    assert.equal(pipe.out.length, 2, 'nothing answered after the input ended');
    assert.deepEqual(pipe.err().split('\n').filter(Boolean).map((line) => line.replace(/\(pid \d+\).*/, '')), ['DatGold MCP bridge: relaying to the DatGold Hub '],
      'a cancellation is no fault: stderr has nothing but the connection');
  });

  await test('a request cancelled while the bridge still connects is never sent, nor answered; the next one is', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const pipe = pipeBridge();
    const ready = pipe.state.endpoint;
    pipe.state.endpoint = () => gate.then(() => ready);
    pipe.send({ jsonrpc: '2.0', id: 'early', method: 'tools/call', params: { name: 'x' } });
    await waitFor(() => pipe.bridge.inflight() === 1, { timeoutMs: 2000, intervalMs: 5, label: 'the request waiting' });
    pipe.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'early' } });
    await sleep(20);
    release();
    await waitFor(() => pipe.bridge.inflight() === 0, { timeoutMs: 2000, intervalMs: 5, label: 'the cancelled request dropped' });
    pipe.state.endpoint = ready;
    pipe.send({ jsonrpc: '2.0', id: 'late', method: 'ping' });
    await pipe.until(1);
    assert.deepEqual(pipe.parsed().map((answer) => answer.id), ['late']);
    assert.deepEqual(pipe.fake.made.flatMap((transport) => transport.sent.map((message) => message.id)), ['late'], 'the cancelled request never went out');
    pipe.input.end();
    await pipe.bridge.closed;
  });

  await test('who listens on the port is asked once per transport: again when the Hub\'s process is gone, and a port taken over meanwhile is refused', async () => {
    const pipe = pipeBridge();
    for (let id = 1; id <= 4; id += 1) pipe.send({ jsonrpc: '2.0', id, method: 'ping' });
    await pipe.until(4);
    assert.equal(pipe.state.listenerAsked, 1, 'four messages, one check of the port');
    // The four above shared one connection attempt; a message sent after they were answered finds the transport and is not checked again.
    pipe.send({ jsonrpc: '2.0', id: 'next', method: 'ping' });
    await pipe.until(5);
    assert.deepEqual([pipe.state.listenerAsked, pipe.fake.made.length], [1, 1], 'a later message, no new check of the port');
    // The process seems gone, yet it still holds the port: checked again, and the same transport is kept.
    pipe.state.alive = false;
    pipe.send({ jsonrpc: '2.0', id: 'same', method: 'ping' });
    await pipe.until(6);
    assert.deepEqual([pipe.state.listenerAsked, pipe.fake.made.length], [2, 1]);
    // The Hub's process is gone (killed: the file stays): the port is checked again before the next message, and another program holds it.
    pipe.state.listener = 999;
    pipe.send({ jsonrpc: '2.0', id: 5, method: 'ping' });
    await pipe.until(7);
    assert.equal(pipe.state.listenerAsked, 3);
    assert.equal(pipe.parsed()[6].error.data.code, 'mcp_endpoint_mismatch');
    assert.equal(pipe.fake.made[0].sent.length, 6, 'the message went nowhere');
    // Another file (another nonce) is checked even while the old pid runs.
    pipe.state.alive = true;
    pipe.state.endpoint = { pid: 4242, state: 'listening', port: 50123, nonce: 'n9', code: null };
    pipe.state.listener = 4242;
    pipe.send({ jsonrpc: '2.0', id: 6, method: 'ping' });
    await pipe.until(8);
    assert.equal(pipe.state.listenerAsked, 4);
    assert.equal(pipe.fake.made.length, 2);
    // The server turned off in the file: refused at once, whatever the process.
    pipe.state.endpoint = { pid: 4242, state: 'off', port: null, nonce: 'n9', code: null };
    pipe.send({ jsonrpc: '2.0', id: 7, method: 'ping' });
    await pipe.until(9);
    assert.equal(pipe.parsed()[8].error.data.code, 'mcp_server_off');
    pipe.input.end();
    await pipe.bridge.closed;
  });

  await test('refusals: a refused token is answered, closes the transport and is read again; the scope; a stopped Hub reconnects; the bridge\'s own faults once on stderr', async () => {
    let mode = 'token';
    const pipe = pipeBridge({ script: { call: () => { throw mode === 'token' ? httpError(401) : mode === 'scope' ? brandedError('mcp.InsufficientScopeError', { requiredScope: 'write' }) : Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); } } });
    pipe.send({ jsonrpc: '2.0', id: 1, method: 'call' });
    await pipe.until(1);
    assert.deepEqual([pipe.parsed()[0].error.code, pipe.parsed()[0].error.data.code], [BRIDGE_ERROR_CODE, 'mcp_token_refused']);
    assert.equal(pipe.fake.made[0].closed, true, 'the transport with the refused token is dropped');
    mode = 'scope';
    pipe.send({ jsonrpc: '2.0', id: 2, method: 'call' });
    await pipe.until(2);
    assert.equal(pipe.fake.made.length, 2, 'a new transport, with the token read again');
    assert.deepEqual([pipe.parsed()[1].error.data.code, pipe.fake.made[1].closed], ['mcp_scope_refused', false]);
    mode = 'gone';
    pipe.send({ jsonrpc: '2.0', id: 3, method: 'call' });
    await pipe.until(3);
    assert.deepEqual([pipe.parsed()[2].error.data.code, pipe.fake.made[1].closed], ['hub_not_running', true]);
    // The Hub restarted: another nonce is another transport.
    pipe.state.endpoint = { pid: 5151, state: 'listening', port: 50124, nonce: 'n2', code: null };
    pipe.state.listener = 5151;
    pipe.send({ jsonrpc: '2.0', id: 4, method: 'ping' });
    await pipe.until(4);
    assert.equal(pipe.fake.made.at(-1).url, 'http://127.0.0.1:50124/mcp');
    // Off: every request is answered with the reason; stderr says it once.
    pipe.state.endpoint = { pid: 5151, state: 'off', nonce: 'n3', port: null, code: null };
    pipe.send({ jsonrpc: '2.0', id: 5, method: 'ping' });
    pipe.send({ jsonrpc: '2.0', id: 6, method: 'ping' });
    pipe.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await pipe.until(6);
    assert.deepEqual(pipe.parsed().slice(4).map((answer) => answer.error.data.code), ['mcp_server_off', 'mcp_server_off']);
    assert.equal(pipe.err().split('\n').filter((line) => line.includes('MCP server is off')).length, 1);
    assert.ok(!pipe.err().includes(TOKEN_A));
    assert.ok(pipe.err().split('\n').filter(Boolean).every((line) => line.startsWith('DatGold MCP bridge: ')));
    await sleep(20);
    assert.doesNotMatch(pipe.err(), /reported/, 'a failed send is told once, by the relay, not again by the transport\'s onerror');
    pipe.input.end();
    await pipe.bridge.closed;
  });

  await test('no token: every request is answered with how to give one, and nothing is sent; a port that another program holds gets nothing', async () => {
    const pipe = pipeBridge({ env: {} });
    pipe.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    await pipe.until(1);
    assert.equal(pipe.parsed()[0].error.data.code, 'mcp_token_missing');
    assert.equal(pipe.fake.made.length, 0);
    pipe.input.end();
    await pipe.bridge.closed;
    const other = pipeBridge({ listener: 777 });
    other.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    await other.until(1);
    assert.equal(other.parsed()[0].error.data.code, 'mcp_endpoint_mismatch');
    assert.equal(other.fake.made.length, 0, 'no transport, so no request carried the token');
    other.input.end();
    await other.bridge.closed;
  });

  // -------------------------------------------------------------------------------------------------------------------------------------
  // 5. A real hub.mjs and the real bridge
  // -------------------------------------------------------------------------------------------------------------------------------------
  const outputs = []; // every text the bridge processes and the clients showed: none may hold a token
  /** `node hub.mjs --mcp-stdio` spawned by the SDK's v2 stdio client; `stderr()` is what the bridge wrote there. */
  async function bridgeClient({ stateDir, env = {}, args = [], name = 'bridge-test', negotiation = 'auto', home }) {
    const stderr = [];
    const argv = [HUB_JS, '--mcp-stdio', '--state-dir', stateDir, ...args];
    const transport = new StdioClientTransport({ command: process.execPath, args: argv, env: cleanEnvironment(home, { CHATMCP_MCP_RUNTIME_DIR: runtime, ...env }), stderr: 'pipe', cwd: HUB_ROOT });
    transport.stderr?.on('data', (chunk) => { stderr.push(String(chunk)); });
    const client = new sdk.Client({ name, version: '1.0.0' }, negotiation === 'auto' ? { versionNegotiation: { mode: 'auto' } } : {});
    const read = () => stderr.join('');
    outputs.push(read);
    return { client, transport, argv, stderr: read, connect: () => client.connect(transport), close: () => client.close().catch(() => {}) };
  }
  const tokenStore = (stateDir) => new McpServerTokenStore({ directory: stateDir, protector: createProtector({ bundleRoot: HUB_ROOT, directory: stateDir }) });

  /** The processes whose parent is `pid`, with their program names (a fixed query of every process; nothing of the test goes into the command). */
  async function childrenOf(pid) {
    if (process.platform === 'win32') {
      const text = await new Promise((resolve, reject) => execFile(windowsPowerShellPath(), ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'],
        { env: powerShellChildEnvironment(), windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, out) => (error ? reject(error) : resolve(out))));
      const rows = text.split(/\r?\n/).map((line) => /^(\d+) (\d+) (.*)$/.exec(line.trim())).filter(Boolean).map((match) => ({ pid: Number(match[1]), parent: Number(match[2]), name: match[3] }));
      return { running: rows.some((row) => row.pid === pid), children: rows.filter((row) => row.parent === pid).map(({ pid: child, name }) => ({ pid: child, name })) };
    }
    const table = await processTable();
    const name = (child) => { try { return fs.readFileSync(`/proc/${child}/comm`, 'utf8').trim(); } catch { return '(gone)'; } };
    return { running: table.has(pid), children: [...table].filter(([, parent]) => parent === pid).map(([child]) => ({ pid: child, name: name(child) })) };
  }

  /** The TCP ports that `pid` listens on: netstat -ano on Windows (a fixed system program), the process's socket inodes against /proc/net/tcp(6) on Linux. */
  async function listeningPortsOf(pid) {
    if (process.platform === 'win32') {
      const text = await new Promise((resolve, reject) => execFile(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'netstat.exe'), ['-ano'],
        { encoding: 'latin1', windowsHide: true, timeout: 15_000, maxBuffer: 32 * 1024 * 1024 }, (error, out) => (error ? reject(error) : resolve(out))));
      return text.split(/\r?\n/).map((line) => /^\s*TCP\s+(\S+):(\d+)\s+(\S+):(\d+)\s+.+?\s+(\d+)\s*$/i.exec(line)).filter(Boolean)
        .filter((row) => Number(row[5]) === pid && row[4] === '0' && (row[3] === '0.0.0.0' || row[3] === '[::]')).map((row) => Number(row[2]));
    }
    if (process.platform !== 'linux') return null;
    const inodes = new Set();
    for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) { try { const link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); const match = /^socket:\[(\d+)\]$/.exec(link); if (match) inodes.add(match[1]); } catch { /* closed meanwhile */ } }
    const ports = [];
    for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
      for (const line of fs.readFileSync(table, 'utf8').split('\n').slice(1)) {
        const fields = line.trim().split(/\s+/);
        if (fields.length >= 10 && fields[3] === '0A' && inodes.has(fields[9])) ports.push(parseInt(fields[1].split(':')[1], 16));
      }
    }
    return ports;
  }

  const scratchA = folder('hub-a');
  const projectA = path.join(scratchA, 'project');
  fs.mkdirSync(path.join(projectA, 'test'), { recursive: true });
  fs.writeFileSync(path.join(projectA, 'notes.txt'), 'alpha\n');
  fs.writeFileSync(path.join(projectA, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }));
  // The check the owner allows below: it passes only if the Hub kept the token variable of its environment from the check's process.
  fs.writeFileSync(path.join(projectA, 'test', 'env.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the token variable is not in a check\\'s environment', () => { assert.equal(process.env.CHATMCP_MCP_TOKEN, undefined); });\n");
  const portA = await freePort();
  const stateA = path.join(scratchA, 'state');
  // The Hub is given CHATMCP_MCP_TOKEN as an owner who set it for the whole account would: it must keep it from its children.
  const hubA = await startHub({ scratch: scratchA, stateDir: stateA, project: projectA,
    env: { [MCP_SERVER_VARIABLE]: 'on', [MCP_SERVER_PORT_VARIABLE]: String(portA), CHATMCP_MCP_RUNTIME_DIR: runtime, [MCP_TOKEN_VARIABLE]: TOKEN_B } });
  let token = null;
  const tokens = [];
  try {
    await waitFor(() => hubA.logText().includes(`MCP server: listening on http://127.0.0.1:${portA}/mcp`), { timeoutMs: 20_000, label: 'the MCP listener' });
    const store = tokenStore(stateA);
    await store.load();
    token = await store.reveal();
    tokens.push(token);

    await test('the Hub publishes its endpoint: listening, its port and its own pid, in the owner-only run folder beside the session file', async () => {
      // Published once the server's start is settled, which may be a moment after the listener's log line.
      const record = await waitFor(() => readMcpEndpoint(stateA), { timeoutMs: 10_000, intervalMs: 50, label: 'the endpoint file' });
      assert.deepEqual([record.state, record.port, record.pid], ['listening', portA, hubA.pid]);
      assert.deepEqual(sorted(fs.readdirSync(path.join(stateA, 'run'))), ['hub-session.json', 'mcp-endpoint.json']);
    });

    await test('a 2026-07-28 client through the bridge: the verify tools, hub_status, the scope\'s refusal of a write, a check the owner denies; no process below the bridge, no port of its own', async () => {
      const bridge = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, name: 'desktop-like', home: scratchA });
      const before = fs.readFileSync(path.join(projectA, 'notes.txt'), 'utf8');
      await bridge.connect();
      try {
        assert.equal(bridge.client.getNegotiatedProtocolVersion?.() ?? '2026-07-28', '2026-07-28');
        assert.deepEqual((await bridge.client.listTools()).tools.map((tool) => tool.name), sorted(['hub_status', ...VERIFY]));
        const status = JSON.parse(textOf(await bridge.client.callTool({ name: 'hub_status', arguments: {} })));
        assert.deepEqual([status.product, status.scope], ['DatGold', ['verify']]);
        const write = await refusal(bridge.client.callTool({ name: 'write_file', arguments: { path: 'notes.txt', content: 'changed' } }));
        assert.equal(write.code, BRIDGE_ERROR_CODE);
        assert.equal(write.data?.code, 'mcp_scope_refused');
        assert.match(write.message, /does not include the write profile/);
        assert.equal(fs.readFileSync(path.join(projectA, 'notes.txt'), 'utf8'), before, 'the workspace is unchanged');
        // A refusal behind the Hub's own gate: the owner denies the check in the dashboard; the client gets the gate's answer, as a result.
        const check = bridge.client.callTool({ name: 'tasks_run', arguments: { command: 'node --test' } });
        check.catch(() => {});
        const asked = await waitFor(async () => (await hubA.get('/api/state')).json?.studio?.permissions?.pending?.find((item) => item.tag === 'mcp:desktop-like') ?? null,
          { timeoutMs: 15_000, intervalMs: 50, label: 'the check\'s question in the dashboard' });
        await hubA.post('/api/studio/permissions/decide', { id: asked.id, approved: false });
        const denied = await check;
        assert.equal(codeOf(denied), 'permission_denied', textOf(denied));
        // The bridge is a relay: nothing runs below it and it listens on no port; the Hub's run folder holds the same two files.
        const pid = bridge.transport.pid;
        assert.ok(Number.isInteger(pid));
        const below = await childrenOf(pid);
        assert.ok(below.running, 'the bridge runs');
        // Windows gives a console program started without a console a conhost.exe of its own; anything else below the bridge would be its doing.
        assert.deepEqual(below.children.filter((child) => !(process.platform === 'win32' && child.name.toLowerCase() === 'conhost.exe')), [], 'no process below the bridge: no second Hub');
        const ports = await listeningPortsOf(pid);
        if (ports !== null) assert.deepEqual(ports, [], 'the bridge listens on no port');
        assert.deepEqual(sorted(fs.readdirSync(path.join(stateA, 'run'))), ['hub-session.json', 'mcp-endpoint.json']);
        assert.equal((await hubA.session()).pid, hubA.pid);
        assert.ok(!bridge.argv.some((arg) => arg.includes(token)), 'the token is in no argument');
        console.log(`  bridge pid ${pid}: ${ports === null ? 'ports not checked on this platform' : `${ports.length} listening ports`}; below it: ${below.children.map((child) => child.name).join(', ') || 'nothing'}`);
      } finally { await bridge.close(); }
    });

    await test('a check the owner allows runs; the check and a terminal show that the Hub kept CHATMCP_MCP_TOKEN from its children', async () => {
      const bridge = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, name: 'checker', home: scratchA });
      await bridge.connect();
      try {
        const started = bridge.client.callTool({ name: 'tasks_run', arguments: { command: 'node --test' } });
        const asked = await waitFor(async () => (await hubA.get('/api/state')).json?.studio?.permissions?.pending?.find((item) => item.tag === 'mcp:checker') ?? null,
          { timeoutMs: 15_000, intervalMs: 50, label: 'the check\'s question' });
        await hubA.post('/api/studio/permissions/decide', { id: asked.id, approved: true });
        const handle = await started;
        assert.notEqual(handle.isError, true, textOf(handle));
        let done = null;
        await waitFor(async () => {
          done = await bridge.client.callTool({ name: 'tasks_status', arguments: { taskId: handle.structuredContent.taskId } });
          return done.structuredContent?.status && done.structuredContent.status !== 'running';
        }, { timeoutMs: 60_000, intervalMs: 150, label: 'the check to end' });
        assert.equal(done.structuredContent.status, 'completed', textOf(done));
        assert.equal(done.structuredContent.exitCode, 0, `the check's test failed: the token variable reached it\n${textOf(done)}`);
        assert.equal(done.structuredContent.receipt.commandSucceeded, true);
      } finally { await bridge.close(); }
      // A check goes through the shell runner, which drops every variable named like a token anyway. The terminal gets the Hub's own environment
      // as it is: only the Hub's removal keeps the variable from it. The fixed command says whether the variable is there, never its value.
      const command = process.platform === 'win32'
        ? "if (Test-Path Env:CHATMCP_MCP_TOKEN) { 'token-variable=[set]' } else { 'token-variable=[unset]' }"
        : 'if [ -n "${CHATMCP_MCP_TOKEN+x}" ]; then echo "token-variable=[set]"; else echo "token-variable=[unset]"; fi';
      const session = await hubA.post('/api/studio/terminal/start', { command });
      const printed = await waitFor(async () => {
        const logs = (await hubA.get('/api/state')).json?.studio?.terminals?.find((entry) => entry.id === session.id)?.logs ?? [];
        return /token-variable=\[(set|unset)\]/.exec(logs.map((entry) => entry.message).join('\n'))?.[1];
      }, { timeoutMs: 30_000, intervalMs: 100, label: 'the terminal to answer' });
      assert.equal(printed, 'unset', 'the terminal does not get CHATMCP_MCP_TOKEN');
    });

    await test('a 2025 client through the bridge: initialize, the negotiated version on every later request, the tools and a call', async () => {
      const bridge = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, negotiation: 'legacy', home: scratchA });
      await bridge.connect();
      try {
        assert.match(String(bridge.client.getNegotiatedProtocolVersion?.() ?? ''), /^2025-/);
        assert.deepEqual((await bridge.client.listTools()).tools.map((tool) => tool.name), sorted(['hub_status', ...VERIFY]));
        assert.equal(JSON.parse(textOf(await bridge.client.callTool({ name: 'hub_status', arguments: {} }))).product, 'DatGold');
        assert.equal((await refusal(bridge.client.callTool({ name: 'edit_file', arguments: { path: 'notes.txt', old_string: 'alpha', new_string: 'x' } }))).data?.code, 'mcp_scope_refused');
      } finally { await bridge.close(); }
    });

    await test('a wrong token and no token: the client\'s connect fails with the bridge\'s words; the wrong token is printed nowhere', async () => {
      const wrong = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: TOKEN_A }, home: scratchA });
      const refused = await refusal(wrong.connect());
      await wrong.close();
      assert.equal(refused.data?.code, 'mcp_token_refused', refused.message);
      assert.match(refused.message, /refused the access token/);
      assert.match(wrong.stderr(), /refused the access token/);
      assert.ok(!wrong.stderr().includes(TOKEN_A) && !refused.message.includes(TOKEN_A));
      const none = await bridgeClient({ stateDir: stateA, home: scratchA, negotiation: 'legacy' });
      const missing = await refusal(none.connect());
      await none.close();
      assert.equal(missing.data?.code, 'mcp_token_missing', missing.message);
    });

    await test('a token file only the owner can read works; one that others can read is refused before anything is sent', async () => {
      const file = ownerFile('token.txt', `${token}\n`);
      const good = await bridgeClient({ stateDir: stateA, args: ['--token-file', file], home: scratchA });
      await good.connect();
      try { assert.ok((await good.client.listTools()).tools.length === 12); } finally { await good.close(); }
      const open = openFile('token.txt', token);
      const bad = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_FILE_VARIABLE]: open }, home: scratchA, negotiation: 'legacy' });
      const refused = await refusal(bad.connect());
      await bad.close();
      assert.equal(refused.data?.code, 'mcp_token_file_open', refused.message);
    });

    await test('the kit routes: a status without the token, reveal on request, the scope applies at once, rotate and revoke refuse the old token', async () => {
      const kit = await hubA.get('/api/mcp/kit');
      assert.equal(kit.status, 200);
      assert.ok(!kit.text.includes(token), 'the status never carries the token');
      assert.deepEqual(kit.json.server, { state: 'listening', code: null, url: `http://127.0.0.1:${portA}/mcp`, port: portA });
      assert.deepEqual([kit.json.setting.enabled, kit.json.setting.source, kit.json.setting.restartNeeded], [true, 'env', false]);
      assert.deepEqual([kit.json.token.configured, kit.json.token.scope], [true, ['verify']]);
      assert.deepEqual(kit.json.profiles.verify.length + kit.json.profiles.read.length + kit.json.profiles.write.length, 38);
      assert.deepEqual(kit.json.kit, { serverName: 'datgold', url: `http://127.0.0.1:${portA}/mcp`, portChangesAtStart: false, node: process.execPath, hub: HUB_JS, stateDir: stateA,
        tokenVariable: 'CHATMCP_MCP_TOKEN', tokenFileVariable: 'CHATMCP_MCP_TOKEN_FILE' });
      assert.equal((await hubA.post('/api/mcp/kit/reveal')).token, token);
      // The switch is decided by CHATMCP_MCP_SERVER here: the saved setting cannot change it.
      const env = await hubA.request('POST', '/api/mcp/kit/setting', { enabled: false });
      assert.deepEqual([env.status, env.json.code], [409, 'mcp_server_env']);
      assert.deepEqual([(await hubA.request('POST', '/api/mcp/kit/scope', { scope: ['admin'] })).json.code, (await hubA.request('POST', '/api/mcp/kit/scope', { scope: [] })).json.code], ['mcp_scope_unknown', 'mcp_scope_empty']);
      // The scope changes for a client that is already connected, without a restart.
      const bridge = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, home: scratchA });
      await bridge.connect();
      try {
        assert.deepEqual((await hubA.post('/api/mcp/kit/scope', { scope: ['Read', 'verify'] })).scope, ['verify', 'read']);
        assert.deepEqual((await bridge.client.listTools()).tools.map((tool) => tool.name), sorted(['hub_status', ...VERIFY, ...READ]));
        assert.match(textOf(await bridge.client.callTool({ name: 'read_file', arguments: { path: 'notes.txt' } })), /alpha/);
        // Rotate: the connected bridge's next request is refused; the new token works.
        const rotated = await hubA.post('/api/mcp/kit/rotate');
        assert.equal(rotated.rotated, true);
        assert.ok(!JSON.stringify(rotated).includes('dgmcp_'), 'rotate does not answer the token');
        assert.equal((await refusal(bridge.client.listTools())).data?.code, 'mcp_token_refused');
      } finally { await bridge.close(); }
      const second = (await hubA.post('/api/mcp/kit/reveal')).token;
      assert.notEqual(second, token);
      tokens.push(second);
      const fresh = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: second }, home: scratchA });
      await fresh.connect();
      try {
        assert.equal((await fresh.client.listTools()).tools.length, 21, 'the scope survived the rotation');
        // Revoke: refused at once, nothing to reveal, and the status says no token until a new one is made.
        assert.equal((await hubA.post('/api/mcp/kit/revoke')).revoked, true);
        assert.equal((await refusal(fresh.client.listTools())).data?.code, 'mcp_token_refused');
      } finally { await fresh.close(); }
      const hidden = await hubA.request('POST', '/api/mcp/kit/reveal', {});
      assert.deepEqual([hidden.status, hidden.json.code], [404, 'mcp_server_no_token']);
      assert.equal((await hubA.get('/api/mcp/kit')).json.token.configured, false);
      await hubA.post('/api/mcp/kit/rotate');
      const third = (await hubA.post('/api/mcp/kit/reveal')).token;
      tokens.push(third);
      const after = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: third }, home: scratchA, negotiation: 'legacy' });
      await after.connect();
      try { assert.equal((await after.client.listTools()).tools.length, 21); } finally { await after.close(); }
      token = third;
      const log = hubA.logText();
      assert.match(log, /the access token was shown on the owner's page/);
      assert.match(log, /the access token was revoked; no client is served until a new one is made/);
      assert.equal(log.split('\n').filter((line) => line.includes('a new access token replaced the old one')).length, 2, 'each rotation is logged');
    });

    await test('a port another program holds while the endpoint file names a Hub that stopped: refused, and that program receives nothing', async () => {
      const seen = [];
      const impostor = http.createServer((req, res) => { seen.push(req.headers.authorization ?? '(none)'); res.writeHead(401).end(); });
      await new Promise((resolve) => impostor.listen(0, '127.0.0.1', resolve));
      const data = folder('impostor-data');
      fs.mkdirSync(path.join(data, 'run'), { recursive: true });
      // What a killed Hub leaves: its record, with a pid that is not the one on the port now.
      await publishMcpEndpoint(data, { state: 'listening', port: impostor.address().port }, { pid: hubA.pid });
      try {
        const bridge = await bridgeClient({ stateDir: data, env: { [MCP_TOKEN_VARIABLE]: token }, home: scratchA, negotiation: 'legacy' });
        const refused = await refusal(bridge.connect());
        await bridge.close();
        assert.equal(refused.data?.code, 'mcp_endpoint_mismatch', refused.message);
        assert.deepEqual(seen, [], 'not one request reached the other program');
      } finally { await new Promise((resolve) => impostor.close(resolve)); }
    });
  } finally {
    await hubA.stop();
  }

  await test('the Hub stopped: its endpoint file is gone and the bridge says it is not running; a file a killed Hub left is answered the same', async () => {
    assert.equal(await readMcpEndpoint(stateA), null, 'the stop removed the endpoint file');
    const bridge = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, home: scratchA });
    const refused = await refusal(bridge.connect());
    await bridge.close();
    assert.equal(refused.data?.code, 'hub_not_running', refused.message);
    assert.match(refused.message, /is not running for the data folder/);
    await publishMcpEndpoint(stateA, { state: 'listening', port: portA }, { pid: hubA.pid });
    const left = await bridgeClient({ stateDir: stateA, env: { [MCP_TOKEN_VARIABLE]: token }, home: scratchA, negotiation: 'legacy' });
    const leftover = await refusal(left.connect());
    await left.close();
    assert.equal(leftover.data?.code, 'hub_not_running', leftover.message);
    assert.match(leftover.message, /nothing listens on port/);
    fs.rmSync(mcpEndpointFile(stateA));
  });

  // -------------------------------------------------------------------------------------------------------------------------------------
  // 6. A Hub with the server off, turned on through the kit
  // -------------------------------------------------------------------------------------------------------------------------------------
  await test('the server off: the bridge says so; the owner turns it on through the kit, and after a restart the bridge relays', async () => {
    const scratchB = folder('hub-b');
    const stateB = path.join(scratchB, 'state');
    const portB = await freePort();
    let hub = await startHub({ scratch: scratchB, stateDir: stateB, env: { CHATMCP_MCP_RUNTIME_DIR: runtime } });
    try {
      // The Hub answers before it has published the endpoint: a bridge started in that moment says the Hub is not running.
      assert.equal((await waitFor(() => readMcpEndpoint(stateB), { timeoutMs: 10_000, intervalMs: 50, label: 'the endpoint file' })).state, 'off');
      const bridge = await bridgeClient({ stateDir: stateB, env: { [MCP_TOKEN_VARIABLE]: token }, home: scratchB });
      const refused = await refusal(bridge.connect());
      await bridge.close();
      assert.equal(refused.data?.code, 'mcp_server_off', refused.message);
      assert.match(refused.message, /its MCP server is off/);
      const kit = (await hub.get('/api/mcp/kit')).json;
      assert.deepEqual([kit.server.state, kit.setting.enabled, kit.setting.source, kit.token, kit.kit.url], ['off', false, 'default', null, 'http://127.0.0.1:3008/mcp']);
      assert.deepEqual([(await hub.request('POST', '/api/mcp/kit/reveal', {})).status, (await hub.request('POST', '/api/mcp/kit/rotate', {})).json.code], [409, 'mcp_server_off']);
      assert.deepEqual([(await hub.request('POST', '/api/mcp/kit/setting', { enabled: 'yes' })).json.code, (await hub.request('POST', '/api/mcp/kit/setting', { enabled: true, port: 3006 })).json.code],
        ['mcp_server_setting_invalid', 'mcp_server_port_invalid']);
      const saved = await hub.post('/api/mcp/kit/setting', { enabled: true, port: portB });
      assert.deepEqual(saved.setting, { enabled: true, source: 'config', port: portB, portSource: 'config' });
      assert.equal((await hub.get('/api/mcp/kit')).json.setting.restartNeeded, true);
      assert.match(hub.logText(), new RegExp(`MCP server: the owner turned it on \\(port ${portB}\\); this applies at the next start of DatGold\\.`));
    } finally { await hub.stop(); }
    hub = await startHub({ scratch: scratchB, stateDir: stateB, env: { CHATMCP_MCP_RUNTIME_DIR: runtime }, logName: 'hub-2.log' });
    try {
      await waitFor(() => hub.logText().includes(`MCP server: listening on http://127.0.0.1:${portB}/mcp`), { timeoutMs: 20_000, label: 'the MCP listener after the restart' });
      await waitFor(async () => (await readMcpEndpoint(stateB))?.state === 'listening', { timeoutMs: 10_000, intervalMs: 50, label: 'the endpoint after the restart' });
      const kit = (await hub.get('/api/mcp/kit')).json;
      assert.deepEqual([kit.server.state, kit.setting.restartNeeded, kit.kit.url], ['listening', false, `http://127.0.0.1:${portB}/mcp`]);
      // Another port saved while it listens: a restart is needed again, and the snippets keep the address it has now.
      const portC = await freePort();
      await hub.post('/api/mcp/kit/setting', { enabled: true, port: portC });
      const moved = (await hub.get('/api/mcp/kit')).json;
      assert.deepEqual([moved.setting.restartNeeded, moved.setting.port, moved.kit.url], [true, portC, `http://127.0.0.1:${portB}/mcp`]);
      await hub.post('/api/mcp/kit/setting', { enabled: true, port: portB });
      assert.equal((await hub.get('/api/mcp/kit')).json.setting.restartNeeded, false);
      const tokenB = (await hub.post('/api/mcp/kit/reveal')).token;
      tokens.push(tokenB);
      const bridge = await bridgeClient({ stateDir: stateB, env: { [MCP_TOKEN_VARIABLE]: tokenB }, home: scratchB });
      await bridge.connect();
      try { assert.equal((await bridge.client.listTools()).tools.length, 12); } finally { await bridge.close(); }
      outputs.push(() => hub.logText());
    } finally { await hub.stop(); }
  });

  await test('a real `node hub.mjs` refuses a token on its command line without printing it, and starts nothing', async () => {
    const child = spawn(process.execPath, [HUB_JS, '--mcp-stdio', '--state-dir', path.join(scratch, 'never'), `--token=${TOKEN_A}`], { env: cleanEnvironment(scratch), windowsHide: true });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 1);
    assert.match(out, /Never put the MCP access token on the command line/);
    assert.ok(!out.includes(TOKEN_A.slice(6)), 'the value is not repeated');
    assert.equal(fs.existsSync(path.join(scratch, 'never')), false, 'no data folder was made');
  });

  await test('no output of the bridge, of a client and of the Hubs holds a token', () => {
    outputs.push(() => hubA.logText());
    const texts = outputs.map((read) => read());
    assert.ok(texts.length >= 10, `${texts.length} outputs read`);
    for (const secret of [...tokens, TOKEN_A, TOKEN_B]) for (const text of texts) assert.ok(!text.includes(secret), `a token is in an output: ${text.slice(0, 200)}`);
  });
} finally {
  await sleep(50);
  fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n${passed} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
