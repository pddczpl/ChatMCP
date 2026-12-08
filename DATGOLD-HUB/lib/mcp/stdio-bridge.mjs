// The stdio bridge of the Hub's MCP server (docs/MCP-SERVER.md "The stdio bridge", P6 ext-20): `node hub.mjs --mcp-stdio`.
//
// Claude Desktop, and any client that runs a local MCP server as a process, speaks JSON-RPC lines on stdin and stdout. This bridge relays each
// line to the Streamable HTTP listener of the Hub that is ALREADY running for the data folder, through the SDK's own HTTP client transport (the
// pinned one, which derives the protocol headers of each message: MCP-Protocol-Version, Mcp-Method, Mcp-Name), and writes back every message
// the Hub answers. It is no server: it starts no Hub, opens no port, writes no file and keeps nothing but the protocol version a 2025 client
// negotiated. A refusal reaches the client as a JSON-RPC error in plain words (the Hub or its MCP server is off, the token is missing, wrong or
// lacks a profile) and, once per kind, as one line on stderr. stdout carries nothing but JSON-RPC.
//
// The token comes from CHATMCP_MCP_TOKEN, or from a file that only the owner's account can read (--token-file <file>, else
// CHATMCP_MCP_TOKEN_FILE), never from the command line (other programs can read a process's arguments), and is never printed. It is sent only
// to 127.0.0.1, on the port that <data>/run/mcp-endpoint.json names, and only while the process that file names is the one that listens there
// (lib/mcp/server-endpoint.mjs): a Hub that was killed leaves the file behind, and another program may hold the port by then.
import fs from 'node:fs/promises';
import path from 'node:path';
import { windowsAllowedPrincipals, windowsUserSid } from '../hub-session.mjs';
import { listenerPid as portListenerPid } from '../port-listener.mjs';
import { defaultRuntimeRoots, loadMcpSdk } from './sdk.mjs';
import { mcpEndpointFile, readMcpEndpoint } from './server-endpoint.mjs';

export const MCP_TOKEN_VARIABLE = 'CHATMCP_MCP_TOKEN';
export const MCP_TOKEN_FILE_VARIABLE = 'CHATMCP_MCP_TOKEN_FILE';
/** A token of lib/mcp/server-token.mjs: the prefix and 32 bytes in base64url. Nothing else is sent in the Authorization header. */
export const TOKEN_PATTERN = /^dgmcp_[A-Za-z0-9_-]{43}$/;
export const MAX_TOKEN_FILE_BYTES = 4096;
/** The longest line the bridge buffers; the Hub's own body limit is 1 MiB (lib/mcp/server.mjs), so a longer message could never be served. */
export const MAX_LINE_BYTES = 4 * 1024 * 1024;
/** The JSON-RPC error code of every refusal the bridge writes itself; `data.code` says which one. */
export const BRIDGE_ERROR_CODE = -32000;
const JSONRPC_CODES = Object.freeze({ parse_error: -32700, invalid_request: -32600, message_too_large: -32600 });
const PREFIX = 'DatGold MCP bridge: ';
const WHERE = 'DatGold: MCP tab, Connect clients';

const fault = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/**
 * Refuses a token file that another account can read. Windows: every allowed principal of the file's DACL must be the current user (SDDL from
 * `icacls /save`, as protectDirectory checks the session folder): SYSTEM, Administrators, Users or Everyone make the file "open". POSIX: owned
 * by this user, no permission bit for the group or the others.
 */
export async function assertOwnerOnly(file, info, { platform = process.platform, userSid = windowsUserSid, principals = windowsAllowedPrincipals, uid = process.getuid?.() } = {}) {
  if (platform === 'win32') {
    let others;
    try {
      const sid = userSid();
      const icacls = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
      // SDDL writes the built-in Administrator account (RID 500) as "LA" instead of its SID.
      others = principals(icacls, file).filter((principal) => principal !== sid && !(principal === 'LA' && /-500$/.test(sid)));
    } catch (error) {
      throw fault('mcp_token_file_acl_unknown', `The access list of the token file ${file} cannot be read (${String(error?.message ?? error).split('\n')[0]}), so it is not used.`);
    }
    if (others.length > 0) {
      throw fault('mcp_token_file_open', `The token file ${file} can also be read by ${[...new Set(others)].join(', ')} (Windows SDDL names), so it is not used: keep the token in a file that only you can read (docs/MCP-SERVER.md, "The token file").`);
    }
    return;
  }
  if (uid !== undefined && info.uid !== uid) throw fault('mcp_token_file_open', `The token file ${file} belongs to another account, so it is not used.`);
  if ((info.mode & 0o077) !== 0) throw fault('mcp_token_file_open', `The token file ${file} can be read by other accounts (mode ${(info.mode & 0o777).toString(8)}), so it is not used: chmod 600 it.`);
}

/** The token in `file`: a file of at most 4 KiB that only the owner can read, holding the token and nothing else (a BOM and the line end are dropped). */
export async function readTokenFile(file, options = {}) {
  let info;
  try { info = await fs.stat(file); }
  catch (error) { throw fault('mcp_token_file_unreadable', `The token file ${file} cannot be read (${error?.code ?? 'error'}).`); }
  if (!info.isFile()) throw fault('mcp_token_file_unreadable', `The token file ${file} is not a file.`);
  if (info.size > MAX_TOKEN_FILE_BYTES) throw fault('mcp_token_invalid', `The token file ${file} holds more than a DatGold MCP token.`);
  await assertOwnerOnly(file, info, options);
  let text;
  try { text = await fs.readFile(file, 'utf8'); }
  catch (error) { throw fault('mcp_token_file_unreadable', `The token file ${file} cannot be read (${error?.code ?? 'error'}).`); }
  const token = text.trim(); // trim() drops a BOM too: U+FEFF is white space to it
  if (!TOKEN_PATTERN.test(token)) throw fault('mcp_token_invalid', `The token file ${file} does not hold a DatGold MCP token (dgmcp_ and 43 more characters). Copy it again from ${WHERE}.`);
  return token;
}

/**
 * The token the bridge presents and where it came from: --token-file first (the client's own configuration names it), then CHATMCP_MCP_TOKEN,
 * then CHATMCP_MCP_TOKEN_FILE. Throws a fault with a code for a missing, malformed or open one.
 */
export async function resolveToken({ tokenFile = null, env = process.env, ...options } = {}) {
  if (tokenFile) return { token: await readTokenFile(path.resolve(tokenFile), options), source: 'file' };
  const value = env?.[MCP_TOKEN_VARIABLE];
  if (typeof value === 'string' && value.trim() !== '') {
    const token = value.trim();
    if (!TOKEN_PATTERN.test(token)) throw fault('mcp_token_invalid', `${MCP_TOKEN_VARIABLE} does not hold a DatGold MCP token (dgmcp_ and 43 more characters). Copy it again from ${WHERE}.`);
    return { token, source: 'env' };
  }
  const file = env?.[MCP_TOKEN_FILE_VARIABLE];
  if (typeof file === 'string' && file.trim() !== '') return { token: await readTokenFile(path.resolve(file.trim()), options), source: 'file' };
  throw fault('mcp_token_missing', `No access token for the DatGold MCP server: set ${MCP_TOKEN_VARIABLE} in the environment of this client, or pass --token-file <file> (a file only you can read). The token is in ${WHERE}.`);
}

/**
 * Where to send, after checking the endpoint the Hub published: {pid, port, nonce, url}. Throws a fault for a Hub that is not running, a server
 * that is off or failed, and a port that another process holds (the token is then never sent).
 */
export async function resolveEndpoint(hubDirectory, { readEndpoint = readMcpEndpoint, listenerPid = portListenerPid } = {}) {
  const record = await readEndpoint(hubDirectory);
  if (!record) throw fault('hub_not_running', `The DatGold Hub is not running for the data folder ${hubDirectory}. Start DatGold, then try again.`);
  if (record.state === 'off') throw fault('mcp_server_off', `The DatGold Hub runs, but its MCP server is off. Turn it on in ${WHERE}, then restart DatGold.`);
  if (record.state !== 'listening') throw fault('mcp_server_failed', `The DatGold Hub runs, but its MCP server is not serving (${record.state}${record.code ? `, ${record.code}` : ''}). See ${WHERE}.`);
  let listener;
  try { listener = await listenerPid(record.port); }
  catch (error) { throw fault('mcp_listener_unknown', `Which program listens on port ${record.port} cannot be found out (${String(error?.message ?? error).split('\n')[0]}), so the token is not sent.`); }
  if (listener === null || listener === undefined) throw fault('hub_not_running', `The DatGold Hub is not running for the data folder ${hubDirectory} (nothing listens on port ${record.port}; ${mcpEndpointFile(hubDirectory)} was left by a Hub that stopped). Start DatGold, then try again.`);
  if (listener !== record.pid) throw fault('mcp_endpoint_mismatch', `Port ${record.port} is held by another program (pid ${listener}), not by the DatGold Hub (pid ${record.pid}) that wrote ${mcpEndpointFile(hubDirectory)}, so the token is not sent to it.`);
  return { pid: record.pid, port: record.port, nonce: record.nonce, url: `http://127.0.0.1:${record.port}/mcp` };
}

/** A failure of the HTTP side as a code and plain words; never the server's own text, a header or the token. */
export function describeSendFailure(error) {
  const status = Number.isInteger(error?.status) ? error.status : Number.isInteger(error?.data?.status) ? error.data.status : null;
  // The SDK's errors carry a brand on their class (mcp.InsufficientScopeError ...), which survives bundling where a class name may not.
  const brand = error?.constructor?.mcpBrand;
  if (brand === 'mcp.InsufficientScopeError') {
    const scope = typeof error?.requiredScope === 'string' && /^[a-z ]{1,64}$/.test(error.requiredScope) ? error.requiredScope : null;
    return { code: 'mcp_scope_refused', message: `DatGold refused the call: the token's scope does not include ${scope ? `the ${scope} profile` : 'this tool'}. The owner can allow it in ${WHERE}.` };
  }
  if (status === 401 || brand === 'mcp.UnauthorizedError') return { code: 'mcp_token_refused', message: `DatGold refused the access token: it is wrong, or the owner rotated or revoked it. Copy the current token from ${WHERE}.` };
  if (status === 403) return { code: 'mcp_forbidden', message: 'DatGold refused the request (403).' };
  if (status === 413) return { code: 'mcp_request_too_large', message: 'The request is larger than DatGold accepts (1 MiB).' };
  if (status === 429) return { code: 'mcp_rate_limited', message: 'Too many requests to DatGold in the last minute; try again shortly.' };
  if (status !== null) return { code: 'mcp_http_error', message: `DatGold answered HTTP ${status}.` };
  const cause = error?.cause?.code ?? error?.code;
  if (['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(cause) || /fetch failed/i.test(String(error?.message ?? ''))) {
    return { code: 'hub_not_running', message: 'The DatGold Hub stopped answering. Start DatGold, then try again.', reconnect: true };
  }
  return { code: 'bridge_error', message: `The bridge could not reach DatGold (${typeof cause === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(cause) ? cause : error?.name ?? 'error'}).` };
}

/** Whether the process runs: signal 0 delivers nothing; EPERM means it runs under another account. */
export function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

const isRequest = (message) => typeof message?.method === 'string' && Object.hasOwn(message, 'id') && message.id !== null;
const isResponse = (message) => typeof message?.method !== 'string' && Object.hasOwn(message ?? {}, 'id') && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'));
const keyOf = (id) => `${typeof id}:${String(id)}`;

/**
 * The bridge on any pair of streams (the tests use pipes; runStdioBridge gives it the process's). Resolves `closed` when the input ends.
 * @param {{hubDirectory: string, tokenFile?: string | null, env?: object, input: import('node:stream').Readable, output: import('node:stream').Writable,
 *   errors?: import('node:stream').Writable, sdk?: object, roots?: string[], bundleRoot?: string, readEndpoint?: Function, listenerPid?: Function, alive?: (pid: number) => boolean,
 *   tokenOptions?: object}} options
 */
export function createStdioBridge({ hubDirectory, tokenFile = null, env = process.env, input, output, errors = null, sdk = null, roots, bundleRoot,
  readEndpoint = readMcpEndpoint, listenerPid = portListenerPid, alive = processAlive, tokenOptions = {} } = {}) {
  if (typeof hubDirectory !== 'string' || !hubDirectory) throw new TypeError('The stdio bridge needs the data folder of the Hub.');
  const told = new Set();
  const tell = (code, message) => { if (told.has(code)) return; told.add(code); try { errors?.write(`${PREFIX}${message}\n`); } catch { /* stderr is best effort */ } };
  const inflight = new Map(); // key -> {id, method, controller, cancelled}
  const explained = new WeakSet(); // errors a failed send threw, which relay() answers itself
  let connection = null; // {nonce, transport}
  let connecting = null;
  let sdkLoad = sdk ? Promise.resolve(sdk) : null;
  let closed = false;
  let resolveClosed;
  const done = new Promise((resolve) => { resolveClosed = resolve; });

  const write = (message) => {
    if (closed && !output.writable) return;
    try { output.write(`${JSON.stringify(message)}\n`); } catch { /* the client went away: the input ends too */ }
  };
  // JSON-RPC's own codes for a line that is not JSON (-32700) or not a message (-32600); every refusal of the bridge or the Hub is -32000.
  const answerError = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code: JSONRPC_CODES[code] ?? BRIDGE_ERROR_CODE, message, data: { code } } });
  const settle = (key, failure) => {
    const entry = inflight.get(key);
    if (!entry) return;
    inflight.delete(key);
    if (!entry.cancelled && failure) answerError(entry.id, failure.code, failure.message);
  };

  const fromHub = (message) => {
    if (isResponse(message)) {
      const key = keyOf(message.id);
      const entry = inflight.get(key);
      // A 2025 client negotiates its protocol version once; every later request must carry it (the 2026-07-28 ones carry their own).
      if (entry?.method === 'initialize' && typeof message.result?.protocolVersion === 'string') connection?.transport.setProtocolVersion?.(message.result.protocolVersion);
      inflight.delete(key);
      if (entry?.cancelled) return;
    }
    write(message);
  };

  const drop = async (stale) => {
    if (!stale) return;
    if (connection === stale) connection = null;
    await stale.transport.close().catch(() => {});
  };

  /**
   * The transport to the Hub that the endpoint names now; built again when the Hub restarted (another nonce) or after a refused token. The
   * endpoint file is read for every message; who listens on the port (netstat on Windows) is asked once per transport, and again when the
   * file changes or its pid no longer runs. A Hub that stops removes the file before it closes its listener; a killed Hub leaves the file,
   * its pid is gone, and the next message checks the port again. The pid test cannot tell a reused pid: a killed Hub whose pid another
   * process got, with another program on the port, is not seen until a send fails (docs/MCP-SERVER.md, "Before the token is sent").
   */
  const connect = async () => {
    const loaded = await (sdkLoad ??= loadMcpSdk({ roots: roots ?? defaultRuntimeRoots(bundleRoot, env) }));
    const record = await readEndpoint(hubDirectory);
    if (connection && record?.state === 'listening' && record.nonce === connection.nonce && alive(record.pid)) return connection;
    const endpoint = await resolveEndpoint(hubDirectory, { readEndpoint: async () => record, listenerPid });
    if (connection?.nonce === endpoint.nonce) return connection;
    await drop(connection);
    const { token } = await resolveToken({ tokenFile, env, ...tokenOptions });
    const transport = new loaded.StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
    transport.onmessage = fromHub;
    // The transport reports a failed send here too, just before send() throws it: those are explained by relay(), which marks them. Only what no
    // send throws (a stream that broke after its answer began) is told here, once.
    transport.onerror = (error) => setImmediate(() => {
      if (error !== null && typeof error === 'object' && explained.has(error)) return;
      tell('transport_error', `the connection to DatGold reported ${error?.name ?? 'an error'}${Number.isInteger(error?.status) ? ` (HTTP ${error.status})` : ''}.`);
    });
    await transport.start();
    connection = { nonce: endpoint.nonce, transport };
    tell(`connected_${endpoint.nonce}`, `relaying to the DatGold Hub (pid ${endpoint.pid}) at ${endpoint.url}.`);
    return connection;
  };
  const ensure = () => (connecting ??= connect().finally(() => { connecting = null; }));

  const relay = async (message) => {
    const request = isRequest(message);
    const key = request ? keyOf(message.id) : null;
    // A cancelled request in stateless HTTP is the end of its own POST: abort it here; a fresh server instance would not know the id.
    if (message?.method === 'notifications/cancelled') {
      const entry = inflight.get(keyOf(message.params?.requestId));
      if (entry) { entry.cancelled = true; entry.controller.abort(); }
      return;
    }
    const controller = new AbortController();
    if (request) {
      if (inflight.has(key)) { answerError(message.id, 'duplicate_request_id', 'A request with this id is still in progress.'); return; }
      inflight.set(key, { id: message.id, method: message.method, controller, cancelled: false });
    }
    let current;
    try { current = await ensure(); }
    catch (error) {
      const code = typeof error?.code === 'string' ? error.code : 'bridge_error';
      const text = code.startsWith('mcp_runtime') ? `${String(error.message).split('\n')[0]}` : String(error?.message ?? error).split('\n')[0];
      tell(code, text);
      if (request) settle(key, { code, message: text });
      return;
    }
    // Cancelled (or the input ended) while the bridge connected: it is not sent at all.
    if (controller.signal.aborted) { if (request) inflight.delete(key); return; }
    try {
      await current.transport.send(message, { requestSignal: controller.signal });
    } catch (error) {
      if (error !== null && typeof error === 'object') explained.add(error);
      // Aborted only by the client's cancellation or by the end of the input: nothing is answered then.
      if (controller.signal.aborted) { if (request) inflight.delete(key); return; }
      const failure = describeSendFailure(error);
      tell(failure.code, failure.message);
      if (failure.code === 'mcp_token_refused' || failure.reconnect) await drop(current);
      if (request) settle(key, failure);
    }
  };

  // The input: one JSON-RPC message per line (LF or CRLF). A line that is not JSON is answered as the JSON-RPC parse error, a batch or a
  // value that is no message as an invalid request; a line longer than MAX_LINE_BYTES is dropped up to its end and answered the same way.
  let pending = [];
  let pendingBytes = 0;
  let overflow = false;
  // The CR of a CRLF line needs no stripping: it is white space to JSON.parse and to trim().
  const handleLine = (line) => {
    if (line.trim() === '') return;
    let message;
    try { message = JSON.parse(line); }
    catch { answerError(null, 'parse_error', 'The line is not JSON.'); return; }
    // A batch is an array, and an array has no `jsonrpc`: the last test refuses it too.
    if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') {
      answerError(null, 'invalid_request', Array.isArray(message) ? 'JSON-RPC batches are not supported.' : 'The line is not a JSON-RPC 2.0 message.');
      return;
    }
    void relay(message);
  };
  const onData = (chunk) => {
    let buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    for (;;) {
      const end = buffer.indexOf(0x0a);
      if (end === -1) {
        if (!overflow) { pending.push(buffer); pendingBytes += buffer.length; }
        if (pendingBytes > MAX_LINE_BYTES) { overflow = true; pending = []; pendingBytes = 0; }
        return;
      }
      const head = buffer.subarray(0, end);
      buffer = buffer.subarray(end + 1);
      if (overflow || pendingBytes + head.length > MAX_LINE_BYTES) {
        overflow = false; pending = []; pendingBytes = 0;
        answerError(null, 'message_too_large', `A message longer than ${MAX_LINE_BYTES} bytes was dropped.`);
        continue;
      }
      const line = Buffer.concat([...pending, head]).toString('utf8');
      pending = []; pendingBytes = 0;
      handleLine(line);
    }
  };
  const close = async () => {
    if (closed) return;
    closed = true;
    input.off('data', onData);
    for (const entry of inflight.values()) { entry.cancelled = true; entry.controller.abort(); }
    inflight.clear();
    await drop(connection);
    resolveClosed();
  };
  input.on('data', onData);
  input.once('end', () => void close());
  input.once('close', () => void close());
  input.once('error', () => void close());
  output.on?.('error', () => void close());
  return { closed: done, close, inflight: () => inflight.size, buffered: () => pendingBytes };
}

/** `node hub.mjs --mcp-stdio`: the bridge on the process's own stdin, stdout and stderr; resolves when stdin ends. */
export async function runStdioBridge({ hubDirectory, tokenFile = null, env = process.env, bundleRoot } = {}) {
  const bridge = createStdioBridge({ hubDirectory, tokenFile, env, bundleRoot, input: process.stdin, output: process.stdout, errors: process.stderr });
  await bridge.closed;
}
