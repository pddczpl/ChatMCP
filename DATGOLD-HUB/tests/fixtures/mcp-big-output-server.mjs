#!/usr/bin/env node
// A stdio MCP server with one read-only tool whose answer is one large text: tests/verify-session-resume-hub.mjs uses it to put a tool output of
// several megabytes into a conversation, kill the Hub and see the same bytes come back when the conversation is resumed. Plain JSON-RPC 2.0, one
// message per line, written without the MCP SDK (like tests/fixtures/mcp-seam-server.mjs). Not a suite.
//
//   node tests/fixtures/mcp-big-output-server.mjs --bytes N [--count-file PATH]
//
// Tool: big_report {} (readOnlyHint true) answers one text block of exactly N bytes: numbered ASCII lines ("big report line 000001 ...\n"), cut
// at N bytes, the same on every call, so a copy that lost, moved or doubled a piece of it is told apart by its lines. Every tools/call appends
// "<tool name>\n" to --count-file, synchronously, before it answers (how a test counts what reached the server). The process ends when stdin ends.
import { appendFileSync } from 'node:fs';

const flags = { bytes: 0, countFile: '' };
const argv = process.argv.slice(2);
for (let index = 0; index < argv.length; index += 1) {
  if (argv[index] === '--bytes') flags.bytes = Number(argv[++index]);
  else if (argv[index] === '--count-file') flags.countFile = argv[++index];
  else throw new Error(`unknown flag ${argv[index]}`);
}
if (!Number.isSafeInteger(flags.bytes) || flags.bytes < 1 || flags.bytes > 32 * 1024 * 1024) throw new Error('--bytes needs a whole number from 1 to 33554432');

/** The report: numbered lines of 64 bytes each, cut at `size` bytes. */
function bigReport(size) {
  const lines = [];
  let length = 0;
  for (let number = 1; length < size; number += 1) {
    const line = `big report line ${String(number).padStart(6, '0')} ${'.'.repeat(40)}\n`;
    lines.push(line);
    length += line.length;
  }
  return lines.join('').slice(0, size);
}
const REPORT = bigReport(flags.bytes);

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const answer = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

function call(id, params) {
  const name = typeof params?.name === 'string' ? params.name : '';
  if (flags.countFile) appendFileSync(flags.countFile, `${name}\n`);
  if (name === 'big_report') return answer(id, { content: [{ type: 'text', text: REPORT }] });
  return answer(id, { content: [{ type: 'text', text: 'unknown tool' }], isError: true });
}

function handle(line) {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { fail(null, -32700, 'Parse error'); return; }
  const { id, method, params } = message ?? {};
  if (id === undefined || id === null) return;
  switch (method) {
    case 'initialize':
      return answer(id, {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mcp-big-output-fixture', version: '1.0.0' },
      });
    case 'ping': return answer(id, {});
    case 'tools/list':
      return answer(id, { tools: [{ name: 'big_report', description: 'Returns the big report: one large text.', inputSchema: { type: 'object', properties: {}, required: [] }, annotations: { readOnlyHint: true } }] });
    case 'tools/call': return call(id, params);
    default: return fail(id, -32601, 'Method not found');
  }
}

let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  pending += chunk;
  for (let index = pending.indexOf('\n'); index !== -1; index = pending.indexOf('\n')) {
    const line = pending.slice(0, index).replace(/\r$/, '');
    pending = pending.slice(index + 1);
    handle(line);
  }
});
process.stdin.on('end', () => { if (pending) handle(pending); });
