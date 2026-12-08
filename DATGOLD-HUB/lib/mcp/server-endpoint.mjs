// Where the running Hub's MCP server listens, for the stdio bridge (docs/MCP-SERVER.md "The stdio bridge", P6 ext-20).
//
// The Hub writes <data>/run/mcp-endpoint.json once its MCP server has started, or has decided not to, and removes it when it stops. The run
// folder is the one of the session file (lib/hub-session.mjs protectDirectory: readable by the owner's account only, made before this file
// is written). The file holds no secret: the state of the server, its port and the pid of the Hub. A Hub that was killed leaves it behind, so
// the bridge sends its token only while the process the file names is the one that listens on the port (lib/port-listener.mjs), as the
// launcher does with the session file.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sessionDirectory } from '../hub-session.mjs';

export const MCP_ENDPOINT_FILE = 'mcp-endpoint.json';
export const MCP_ENDPOINT_VERSION = 1;
const APP = 'chatmcp-local-hub';
/** The states of startHubMcpServer().status() (lib/mcp/server.mjs). */
export const ENDPOINT_STATES = Object.freeze(['off', 'listening', 'unavailable', 'failed', 'closed']);
const CODE = /^[a-z0-9_]{1,64}$/;

export const mcpEndpointFile = (hubDirectory) => path.join(sessionDirectory(hubDirectory), MCP_ENDPOINT_FILE);

const validPort = (port) => Number.isInteger(port) && port >= 1 && port <= 65535;

/**
 * Writes the record of `status` ({state, code?, port?}) for this process and returns {file, nonce, remove()}. remove() deletes the file only
 * while it is still this process's (same pid and nonce). The file is written beside itself and moved into place, so a reader never sees half.
 */
export async function publishMcpEndpoint(hubDirectory, status, { pid = process.pid, now = () => new Date() } = {}) {
  const file = mcpEndpointFile(hubDirectory);
  const nonce = randomUUID();
  const state = ENDPOINT_STATES.includes(status?.state) ? status.state : 'failed';
  const listening = state === 'listening' && validPort(status?.port);
  const record = {
    version: MCP_ENDPOINT_VERSION, app: APP, pid, state: state === 'listening' && !listening ? 'failed' : state,
    ...(listening ? { port: status.port } : {}),
    ...(typeof status?.code === 'string' && CODE.test(status.code) ? { code: status.code } : {}),
    nonce, writtenAt: now().toISOString(),
  };
  const temporary = `${file}.${pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(record), { mode: 0o600 });
  // Windows refuses to rename over a file that a reader holds open without delete sharing (the bridge reading it at that moment): retry briefly.
  for (let attempt = 0; ; attempt += 1) {
    try { await fs.rename(temporary, file); break; }
    catch (error) {
      if (attempt >= 20 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) { await fs.unlink(temporary).catch(() => {}); throw error; }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
  return {
    file, nonce,
    async remove() {
      try {
        const saved = JSON.parse(await fs.readFile(file, 'utf8'));
        if (saved?.nonce === nonce && saved?.pid === pid) await fs.unlink(file);
      } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    },
  };
}

/** The record the Hub of `hubDirectory` published, or null when there is none or it is not one this build wrote. */
export async function readMcpEndpoint(hubDirectory) {
  let saved;
  try { saved = JSON.parse(await fs.readFile(mcpEndpointFile(hubDirectory), 'utf8')); }
  catch { return null; }
  if (!saved || typeof saved !== 'object' || saved.version !== MCP_ENDPOINT_VERSION || saved.app !== APP || !Number.isInteger(saved.pid) || saved.pid < 1
    || !ENDPOINT_STATES.includes(saved.state) || typeof saved.nonce !== 'string' || !saved.nonce) return null;
  if (saved.state === 'listening' && !validPort(saved.port)) return null;
  return Object.freeze({
    pid: saved.pid, state: saved.state, nonce: saved.nonce,
    port: saved.state === 'listening' ? saved.port : null,
    code: typeof saved.code === 'string' && CODE.test(saved.code) ? saved.code : null,
  });
}
