import { appendFileSync, existsSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths';

const MAX_LOG_BYTES = 5 * 1024 * 1024;
let logFilePath: string | null = null;

function logFile(): string {
  if (!logFilePath) logFilePath = join(paths.logsDir(), 'daemon.log');
  return logFilePath;
}

function rotateIfNeeded(file: string): void {
  try {
    if (existsSync(file) && statSync(file).size > MAX_LOG_BYTES) renameSync(file, `${file}.1`);
  } catch {
    /* rotation is best-effort */
  }
}

export function log(level: 'info' | 'warn' | 'error', msg: string, meta?: unknown): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(meta !== undefined ? { meta } : {}) });
  try {
    const file = logFile();
    rotateIfNeeded(file);
    appendFileSync(file, `${line}\n`, { mode: 0o600 });
  } catch {
    /* logging must never break the daemon */
  }
  if (level === 'error') console.error(`[litebuddy] ${msg}`, meta ?? '');
  else if (level === 'warn') console.warn(`[litebuddy] ${msg}`, meta ?? '');
}
