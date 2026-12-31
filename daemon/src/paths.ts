import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function homeDir(): string {
  return process.env.HOME || process.env.USERPROFILE || homedir();
}

export function dataDir(): string {
  return process.env.LITEBUDDY_HOME || join(homeDir(), '.litebuddy');
}

export function safeSessionId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return clean || 'default';
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

export const paths = {
  dataDir,
  configFile: () => join(dataDir(), 'config.json'),
  soulFile: () => join(dataDir(), 'SOUL.md'),
  memoryFile: () => join(dataDir(), 'MEMORY.md'),
  decisionsFile: () => join(dataDir(), 'decisions.jsonl'),
  dreamStateFile: () => join(dataDir(), 'dream-state.json'),
  dreamLogFile: () => join(dataDir(), 'DREAM.md'),
  sessionsDb: () => join(dataDir(), 'sessions.db'),
  providerCacheFile: () => join(dataDir(), 'provider-cache.json'),
  auditFile: () => join(dataDir(), 'audit.jsonl'),
  workspaceDir: () => ensureDir(join(dataDir(), 'workspace')),
  uploadsDir: (sid: string) => ensureDir(join(dataDir(), 'uploads', safeSessionId(sid))),
  outputsDir: (sid: string) => ensureDir(join(dataDir(), 'outputs', safeSessionId(sid))),
  tmpDir: () => ensureDir(join(dataDir(), 'tmp')),
  logsDir: () => ensureDir(join(dataDir(), 'logs')),
  hooksDir: () => ensureDir(join(dataDir(), 'agent-hooks')),
  browserDir: () => ensureDir(join(dataDir(), 'browser')),
  tracesDir: () => ensureDir(join(dataDir(), 'traces')),
  updatesDir: () => ensureDir(join(dataDir(), 'updates')),
  traceRunsDir: () => ensureDir(join(dataDir(), 'traces', 'runs')),
  traceAssetsDir: () => ensureDir(join(dataDir(), 'traces', 'assets')),
  traceSignalsFile: () => join(dataDir(), 'traces', 'signals.jsonl'),
};
