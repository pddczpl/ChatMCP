// The connection kit of the Hub's MCP server (docs/MCP-SERVER.md "The connection kit", P6 ext-20): what the "Connect clients" panel of the MCP
// tab reads (GET /api/mcp/kit) and the owner's actions on it (POST /api/mcp/kit/reveal, rotate, revoke, scope, setting).
//
// Every route is behind the dashboard's bearer, and every POST behind its Origin, page marker and CSRF token (hub.mjs), like the other settings.
// The status never carries the token; reveal() is the one answer that does, on the owner's click, and the Hub logs only that it was shown.
// The facts the panel builds its snippets from are the Hub's own: the address the listener has, the node that runs the Hub, this hub.mjs and
// the data folder. The switch and the port take effect at the next start of the Hub (McpServerSettingStore); the token and its scope at once.
import path from 'node:path';
import { McpServerSettingStore } from './server-setting.mjs';
import { PROFILE_NAMES } from './server-scope.mjs';
import { MCP_TOKEN_FILE_VARIABLE, MCP_TOKEN_VARIABLE } from './stdio-bridge.mjs';
import { PROFILE_TABLE } from './tool-profiles.mjs';

/** The name the snippets give the server in a client: what a person reads there, so the product's name (docs/NAMING.md). */
export const KIT_SERVER_NAME = 'datgold';

const off = () => Object.assign(new Error('The MCP server is not running: turn it on and restart DatGold first.'), { code: 'mcp_server_off', statusCode: 409 });

export class McpKitApi {
  #ownSetting = null;

  /**
   * @param {{server: () => object | null | undefined, directory: string, bundleRoot: string, nodePath?: string, env?: object, log?: (line: string) => void}} options
   * `server` gives the handle of startHubMcpServer (lib/mcp/server.mjs), or nothing when the Hub has none (a test server, a start that threw).
   */
  constructor({ server, directory, bundleRoot, nodePath = process.execPath, env = process.env, log = () => {} } = {}) {
    if (typeof server !== 'function') throw new TypeError('McpKitApi needs the MCP server handle.');
    if (typeof directory !== 'string' || !directory || typeof bundleRoot !== 'string' || !bundleRoot) throw new TypeError('McpKitApi needs the data folder and the bundle root.');
    this.server = server;
    this.directory = directory;
    this.bundleRoot = bundleRoot;
    this.nodePath = nodePath;
    this.env = env;
    this.log = log;
  }

  /** The switch of the running server's handle, else one read here (the same file and environment). */
  async #setting() {
    const handle = this.server();
    if (handle?.setting) return handle.setting;
    if (!this.#ownSetting) {
      const store = new McpServerSettingStore({ directory: this.directory, env: this.env, log: this.log });
      await store.load();
      this.#ownSetting = store;
    }
    return this.#ownSetting;
  }

  #tokens() {
    const tokens = this.server()?.tokens;
    if (!tokens) throw off();
    return tokens;
  }

  async status() {
    const handle = this.server();
    const running = handle?.status?.() ?? { state: 'unknown' };
    const setting = (await this.#setting()).current();
    const listening = running.state === 'listening';
    // What a restart would change: the switch, or a fixed port that is not the one the listener has.
    const restartNeeded = setting.enabled !== listening || (listening && setting.port !== null && setting.port !== 0 && setting.port !== running.port);
    const tokens = handle?.tokens ?? null;
    const token = tokens ? tokens.status() : null;
    const port = listening ? running.port : setting.port;
    return {
      server: { state: running.state, code: running.code ?? null, url: listening ? running.url : null, port: listening ? running.port : null },
      setting: { enabled: setting.enabled, source: setting.source, port: setting.port, portSource: setting.portSource, variable: setting.variable, portVariable: setting.portVariable, restartNeeded },
      token: token ? { configured: token.configured, createdAt: token.createdAt, scope: [...token.scope] } : null,
      profiles: Object.fromEntries(PROFILE_NAMES.map((name) => [name, PROFILE_TABLE[name].map((entry) => entry.name)])),
      kit: {
        serverName: KIT_SERVER_NAME,
        // The address a client is given: the one the listener has, else the one the setting names (0 means a port chosen at each start).
        url: port ? `http://127.0.0.1:${port}/mcp` : null,
        portChangesAtStart: setting.port === 0,
        node: this.nodePath, hub: path.join(this.bundleRoot, 'hub.mjs'), stateDir: this.directory,
        tokenVariable: MCP_TOKEN_VARIABLE, tokenFileVariable: MCP_TOKEN_FILE_VARIABLE,
      },
    };
  }

  /** The token, on the owner's click. Only that it was shown is logged. */
  async reveal() {
    const handle = this.server();
    if (!handle?.tokens) throw off();
    const token = await handle.reveal();
    this.log('MCP server: the access token was shown on the owner\'s page (Connect clients).');
    return { token };
  }

  /** A new token; the old one is refused from the next request on. The answer does not carry it: the page asks reveal() when the owner wants it. */
  async rotate() {
    const handle = this.server();
    if (!handle?.tokens) throw off();
    await handle.rotate();
    return { rotated: true, token: { ...this.#tokens().status() } };
  }

  async revoke() {
    const handle = this.server();
    if (!handle?.tokens) throw off();
    await handle.revoke();
    return { revoked: true, token: { ...this.#tokens().status() } };
  }

  /** {scope: string[]}: the profiles of the token (lib/mcp/server-scope.mjs refuses an unknown or empty one with 400). */
  async setScope(payload) {
    const handle = this.server();
    if (!handle?.tokens) throw off();
    const scope = await handle.setScope(payload?.scope);
    return { scope: [...scope] };
  }

  /** {enabled, port?}: saved for the next start of the Hub; 409 while CHATMCP_MCP_SERVER decides (McpServerSettingStore.set). */
  async setSetting(payload) {
    const store = await this.#setting();
    const next = await store.set({ enabled: payload?.enabled, ...(payload?.port !== undefined ? { port: payload.port } : {}) });
    this.log(`MCP server: the owner turned it ${next.enabled ? 'on' : 'off'} (port ${next.port ?? 'invalid'}); this applies at the next start of DatGold.`);
    return { setting: { enabled: next.enabled, source: next.source, port: next.port, portSource: next.portSource } };
  }
}
