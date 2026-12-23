import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths, safeSessionId } from './paths';
import { writeJsonAtomic } from './store';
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

/** 生成挂载了 litebuddy hook 的临时 settings 文件（按 Claude/CodeBuddy 的 hooks 格式） */
export function writeSessionHookConfig(provider: AgentProvider, sessionId: string, hookUrl: string, token: string): SessionHookConfig {
  const deny = provider.encodeHookDecision('deny', 'litebuddy hook 不可达');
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
