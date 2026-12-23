import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths, safeSessionId } from './paths';
import { writeJsonAtomic } from './store';
import { mcpServerCommand } from './mcp-config';
import type { AgentProvider } from './providers/types';

const HOOK_TIMEOUT_SECONDS = 600;

export function writeHookScript(providerId: string, hookUrl: string, token: string, fallbackDeny: Record<string, unknown>): string {
  const file = join(paths.hooksDir(), `${providerId}-hook.sh`);
  const fallback = JSON.stringify(fallbackDeny).replace(/'/g, `'\\''`);
  const script = `#!/bin/sh
# litebuddy ${providerId} hook (auto-generated)
payload=$(/bin/cat)
if [ -z "$payload" ]; then
  printf '{}\\n'
  exit 0
fi
resp=$(printf '%s' "$payload" | /usr/bin/curl -sS --max-time ${HOOK_TIMEOUT_SECONDS} -X POST "${hookUrl}/hook/${providerId}" -H "X-LB-Token: ${token}" -H "Content-Type: application/json" --data-binary @- 2>/dev/null)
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

export interface SessionHookConfig {
  settingsPath: string;
  hookScriptPath: string;
}

/** Generate a temporary settings file with litebuddy hooks (Claude/CodeBuddy hooks format) */
export function writeSessionHookConfig(provider: AgentProvider, sessionId: string, hookUrl: string, token: string): SessionHookConfig {
  const deny = provider.encodeHookDecision('deny', 'litebuddy hook unreachable');
  const hookScriptPath = writeHookScript(provider.id, hookUrl, token, deny);
  const settingsPath = join(paths.hooksDir(), `settings-${provider.id}-${safeSessionId(sessionId)}.json`);
  const command = `"${hookScriptPath}"`;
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

export interface GeminiSessionConfigOptions {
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
      BeforeTool: [{ matcher: '*', hooks: [{ type: 'command', command: `"${hookScript}"`, timeout: HOOK_TIMEOUT_SECONDS }] }],
      AfterTool: [{ matcher: '*', hooks: [{ type: 'command', command: `"${hookScript}"`, timeout: 10 }] }],
    },
  };
  const settingsPath = join(dir, 'settings.json');
  writeJsonAtomic(settingsPath, settings);
  return { dir, settingsPath };
}
