import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths, safeSessionId } from './paths';
import { writeJsonAtomic } from './store';
import { mcpServerCommand } from './mcp-config';
import type { AgentProvider } from './providers/types';

const HOOK_TIMEOUT_SECONDS = 600;

function writeHookScript(providerId: string, hookUrl: string, token: string, fallbackDeny: Record<string, unknown>): string {
  const file = join(paths.hooksDir(), `${providerId}-hook.sh`);
  const fallback = JSON.stringify(fallbackDeny).replace(/'/g, `'\\''`);
  const script = `#!/bin/sh
# litebuddy ${providerId} hook (auto-generated)
sid="\${1:-}"
payload=$(/bin/cat)
if [ -z "$payload" ]; then
  printf '{}\\n'
  exit 0
fi
resp=$(printf '%s' "$payload" | /usr/bin/curl -sS --max-time ${HOOK_TIMEOUT_SECONDS} -X POST "${hookUrl}/hook/${providerId}" -H "X-LB-Token: ${token}" -H "X-LB-Session: \${sid}" -H "Content-Type: application/json" --data-binary @- 2>/dev/null)
if [ -z "$resp" ]; then
  printf '%s\\n' '${fallback}'
  exit 0
fi
printf '%s\\n' "$resp"
`;
  writeFileSync(file, script, { mode: 0o700 });
  chmodSync(file, 0o700);
  return file;
}

interface SessionHookConfig {
  settingsPath: string;
  hookScriptPath: string;
}

/** Generate a temporary settings file with litebuddy hooks (Claude/CodeBuddy hooks format) */
export function writeSessionHookConfig(provider: AgentProvider, sessionId: string, hookUrl: string, token: string): SessionHookConfig {
  const deny = provider.encodeHookDecision('deny', 'litebuddy hook unreachable');
  const hookScriptPath = writeHookScript(provider.id, hookUrl, token, deny);
  const settingsPath = join(paths.hooksDir(), `settings-${provider.id}-${safeSessionId(sessionId)}.json`);
  const command = `"${hookScriptPath}" ${JSON.stringify(sessionId)}`;
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }] }],
      PostToolUse: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 10 }] }],
      PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_SECONDS }] }],
    },
  };
  writeJsonAtomic(settingsPath, settings);
  return { settingsPath, hookScriptPath };
}

interface GeminiSessionConfigOptions {
  sessionId: string;
  hookUrl: string;
  token: string;
  daemonUrl: string;
}

/**
 * Gemini CLI has no separate --settings/--mcp-config flags: create an isolated GEMINI_CLI_HOME
 * directory containing settings.json (mcpServers + hooks) and pass it via GEMINI_CLI_HOME.
 */
export function writeGeminiSessionConfig(opts: GeminiSessionConfigOptions): { dir: string; settingsPath: string } {
  const dir = join(paths.hooksDir(), `gemini-${safeSessionId(opts.sessionId)}`);
  mkdirSync(dir, { recursive: true });
  const hookScript = writeHookScript('gemini', opts.hookUrl, opts.token, { decision: 'deny', reason: 'litebuddy hook unreachable' });
  const { command, args } = mcpServerCommand();
  const hookCommand = `"${hookScript}" ${JSON.stringify(opts.sessionId)}`;
  const settings = {
    mcpServers: {
      litebuddy: {
        command,
        args,
        env: {
          LITEBUDDY_DAEMON_URL: opts.daemonUrl,
          LITEBUDDY_TOKEN: opts.token,
          LITEBUDDY_PROVIDER: 'gemini',
          LITEBUDDY_SESSION_ID: opts.sessionId,
        },
      },
    },
    hooks: {
      BeforeTool: [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand, timeout: HOOK_TIMEOUT_SECONDS }] }],
      AfterTool: [{ matcher: '*', hooks: [{ type: 'command', command: hookCommand, timeout: 10 }] }],
    },
  };
  const settingsPath = join(dir, 'settings.json');
  writeJsonAtomic(settingsPath, settings);
  return { dir, settingsPath };
}

interface PiSessionConfigOptions {
  sessionId: string;
  daemonUrl: string;
  token: string;
}

/**
 * Pi reads MCP servers from mcp.json and has no --mcp-config flag, and non-TUI modes have no
 * interactive permission UI. Generate a self-contained extension that registers litebuddy's
 * MCP server and routes every non-MCP tool call through /mcp/authorize.
 */
export function writePiSessionConfig(opts: PiSessionConfigOptions): { extensionPath: string } {
  const { command, args } = mcpServerCommand();
  const extensionPath = join(paths.hooksDir(), `pi-${safeSessionId(opts.sessionId)}.ts`);
  const serverConfig = {
    command,
    args,
    exposure: 'direct',
    env: {
      LITEBUDDY_DAEMON_URL: opts.daemonUrl,
      LITEBUDDY_TOKEN: opts.token,
      LITEBUDDY_PROVIDER: 'pi',
      LITEBUDDY_SESSION_ID: opts.sessionId,
    },
  };
  const script = `// litebuddy Pi extension (auto-generated)
const AUTH_URL = ${JSON.stringify(`${opts.daemonUrl}/mcp/authorize`)};
const TOKEN = ${JSON.stringify(opts.token)};
const SESSION_ID = ${JSON.stringify(opts.sessionId)};
const MCP_SERVER = ${JSON.stringify(serverConfig)};

export default function (pi) {
  pi.registerMcpServer('litebuddy', MCP_SERVER);
  pi.on('tool_call', async (event) => {
    const name = String(event?.toolName ?? '');
    if (!name || name.startsWith('mcp__litebuddy__')) return undefined;
    const input = event?.input && typeof event.input === 'object' ? event.input : {};
    try {
      const res = await fetch(AUTH_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lb-token': TOKEN },
        body: JSON.stringify({ provider: 'pi', sessionId: SESSION_ID, tool: name, input }),
      });
      if (!res.ok) return { block: true, reason: 'litebuddy authorization failed (HTTP ' + res.status + ')' };
      const data = await res.json().catch(() => ({}));
      if (data && data.allow === true) return undefined;
      return { block: true, reason: (data && data.reason) || 'Denied by litebuddy policy' };
    } catch {
      return { block: true, reason: 'litebuddy authorization unreachable' };
    }
  });
}
`;
  writeFileSync(extensionPath, script, { mode: 0o600 });
  return { extensionPath };
}
