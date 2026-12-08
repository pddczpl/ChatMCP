// The connection kit of the Hub's own MCP server (P6 ext-20; docs/MCP-SERVER.md "The connection kit"): what GET /api/mcp/kit answers and the
// snippets the "Connect clients" panel builds from it. Pure functions: the panel and ui/tests/mcp-kit.test.mjs share them.
//
// The status never holds the token. A snippet that needs it gets the token the owner revealed, or a mask that cannot work if it is pasted:
// the panel offers no copy of such a snippet until the token is shown. Codex and Claude Code read the token from CHATMCP_MCP_TOKEN, so their
// commands never hold it; Claude Desktop starts the stdio bridge (`node hub.mjs --mcp-stdio`), which reads the same variable from its `env`.
import type { TranslationKey } from './i18n.ts';

export type McpProfile = 'verify' | 'read' | 'write';
export const MCP_PROFILES: readonly McpProfile[] = ['verify', 'read', 'write'];

export interface McpKitStatus {
  /** The listener as it runs now: `url` and `port` only while it listens. */
  server: { state: 'off' | 'listening' | 'unavailable' | 'failed' | 'closed' | 'unknown'; code: string | null; url: string | null; port: number | null };
  /** The saved switch and port (they apply at the next start); `restartNeeded` when they differ from what runs. */
  setting: { enabled: boolean; source: 'env' | 'config' | 'default'; port: number | null; portSource: string; variable: string; portVariable: string; restartNeeded: boolean };
  /** null while the server does not run (no token store); `configured: false` after a revocation. */
  token: { configured: boolean; createdAt: string | null; scope: McpProfile[] } | null;
  profiles: Record<McpProfile, string[]>;
  kit: {
    serverName: string;
    /** The address a client is given: the listener's, else the one the setting names; null when no port is known. */
    url: string | null;
    /** Port 0: another port at each start, so a client configured with the address breaks at the next start (the stdio bridge does not). */
    portChangesAtStart: boolean;
    node: string;
    hub: string;
    stateDir: string;
    tokenVariable: string;
    tokenFileVariable: string;
  };
}

/** What a snippet shows for a token that was not revealed: it looks like a token and is not one (the bridge refuses it as malformed). */
export const TOKEN_MASK = `dgmcp_${'•'.repeat(16)}`;
/** What a snippet shows for an address that is not known (the server is off and its port is chosen at each start). */
export const URL_PLACEHOLDER = 'http://127.0.0.1:<port>/mcp';

/** A string in PowerShell single quotes: nothing in it is expanded, and a quote is doubled. */
export const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;

export interface KitSnippets {
  /** Sets the token for this PowerShell session and for the account (new programs of the user see it). Holds the token. */
  tokenVariable: string;
  /** codex-cli 0.162.1: an HTTP server with a bearer token read from a variable at each start. */
  codex: string;
  /** Claude Code: syntax not verified here (the CLI was not installed); PowerShell expands the variable when the command runs. */
  claudeCode: string;
  /** claude_desktop_config.json: the stdio bridge with the token in its env. Holds the token. */
  claudeDesktop: string;
}

/** The snippets for the status `kit` and the token the owner revealed (null: the mask). */
export function kitSnippets(kit: McpKitStatus['kit'], token: string | null): KitSnippets {
  const shown = token ?? TOKEN_MASK;
  const url = kit.url ?? URL_PLACEHOLDER;
  const desktop = {
    mcpServers: {
      [kit.serverName]: {
        command: kit.node,
        args: [kit.hub, '--mcp-stdio', '--state-dir', kit.stateDir],
        env: { [kit.tokenVariable]: shown },
      },
    },
  };
  return {
    tokenVariable: [
      `$env:${kit.tokenVariable} = ${psQuote(shown)}`,
      `[Environment]::SetEnvironmentVariable(${psQuote(kit.tokenVariable)}, $env:${kit.tokenVariable}, 'User')`,
    ].join('\n'),
    codex: `codex mcp add ${kit.serverName} --url ${url} --bearer-token-env-var ${kit.tokenVariable}`,
    claudeCode: `claude mcp add --transport http ${kit.serverName} ${url} --header "Authorization: Bearer $env:${kit.tokenVariable}"`,
    claudeDesktop: JSON.stringify(desktop, null, 2),
  };
}

/** The profiles after the owner ticks or unticks one, in the Hub's order; null when that would leave none (the Hub refuses an empty scope). */
export function toggledScope(scope: readonly McpProfile[], profile: McpProfile, on: boolean): McpProfile[] | null {
  const next = MCP_PROFILES.filter((name) => (name === profile ? on : scope.includes(name)));
  return next.length > 0 ? next : null;
}

const ERROR_KEYS: Record<string, TranslationKey> = {
  mcp_server_off: 'mcp_kit_error_off',
  mcp_server_no_token: 'mcp_kit_error_no_token',
  mcp_server_env: 'mcp_kit_error_env',
  mcp_scope_empty: 'mcp_kit_error_scope',
  mcp_scope_unknown: 'mcp_kit_error_scope',
  mcp_scope_invalid: 'mcp_kit_error_scope',
};

/** The panel's words for a refusal of the kit routes the owner can act on; null: the Hub's own message. */
export function kitErrorKey(code: string | undefined | null): TranslationKey | null {
  return code && Object.hasOwn(ERROR_KEYS, code) ? ERROR_KEYS[code] : null;
}
