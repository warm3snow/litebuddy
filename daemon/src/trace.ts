import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { paths } from './paths';

/**
 * Append-only trajectory recording for post-training data.
 *
 * Each run is a gzip-compressed JSONL file (one gzip member per line so the file stays
 * crash-safe and appendable). Layers:
 *  - header: run/session context, system prompt, actual user prompt, CLI argv, history
 *  - raw:    every stdout line exactly as emitted by the agent CLI (images externalized)
 *  - end:    exit code, abort flag, error, stderr tail, duration
 * Episodes are assembled later by scripts/export-trajectories.ts, never from the UI tables.
 */

const TRACE_SCHEMA = 'lb.trace/v1';

interface TraceAttachment {
  kind: string;
  name: string;
  path: string;
}

interface TraceHeaderMeta {
  sessionId: string;
  round: number;
  /** Session id passed to the CLI for this run (`--session-id` / `--resume` target). */
  cliSessionId: string;
  /** Provider-native session id known before the run started (null on the first round). */
  nativeSessionId?: string | null;
  provider: string;
  providerVersion?: string;
  model?: string;
  cwd: string;
  systemPrompt: string;
  userText: string;
  attachments: TraceAttachment[];
  replayed: boolean;
  priorMessages: Array<{ role: 'user' | 'assistant'; content: string }>;
  cmd: string[];
  stdin?: string;
}

interface TraceFinishMeta {
  exitCode: number | null;
  ok: boolean;
  aborted: boolean;
  error?: string;
  durationMs: number;
  stderrTail?: string;
}

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [REDACTED]'],
  [/\b(?:sk|pk|rk)-(?:proj-)?[A-Za-z0-9_-]{12,}/g, '[REDACTED_KEY]'],
  [/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{10,}/g, '[REDACTED_KEY]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED_KEY]'],
  [/((?:LITEBUDDY_TOKEN|api[_-]?key|access[_-]?token|password|passwd|secret|token)\s*[=:]\s*["']?)[A-Za-z0-9._~+/=-]{12,}(["']?)/gi, '$1[REDACTED]$2'],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, replacement] of SECRET_PATTERNS) out = out.replace(re, replacement);
  return out;
}

function redactDeep<T>(value: T): T {
  if (typeof value === 'string') return redactSecrets(value) as unknown as T;
  if (Array.isArray(value)) return value.map(redactDeep) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactDeep(v);
    return out as T;
  }
  return value;
}

function extensionFor(mediaType: string): string {
  const t = mediaType.toLowerCase();
  if (t.includes('png')) return 'png';
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
  if (t.includes('webp')) return 'webp';
  if (t.includes('gif')) return 'gif';
  if (t.includes('bmp')) return 'bmp';
  if (t.includes('pdf')) return 'pdf';
  return 'bin';
}

function saveImageAsset(base64: string, mediaType: string): Record<string, unknown> | null {
  try {
    const data = base64.includes(',') && base64.startsWith('data:') ? base64.slice(base64.indexOf(',') + 1) : base64;
    if (!data || data.length < 200) return null;
    const buf = Buffer.from(data, 'base64');
    if (!buf.length) return null;
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const ext = extensionFor(mediaType);
    const dir = paths.traceAssetsDir();
    const file = join(dir, `${sha256}.${ext}`);
    if (!existsSync(file)) writeFileSync(file, buf, { mode: 0o600 });
    return { type: 'image_ref', sha256, path: `assets/${sha256}.${ext}`, mediaType: mediaType || 'application/octet-stream', bytes: buf.length };
  } catch {
    return null;
  }
}

const DATA_URL_RE = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/is;

function imageFromBlock(obj: Record<string, unknown>): { data: string; mediaType: string } | null {
  if (obj.type === 'image_ref') return null;
  const source = obj.source as Record<string, unknown> | undefined;
  if (obj.type === 'image' && source && source.type === 'base64' && typeof source.data === 'string') {
    return { data: source.data, mediaType: typeof source.media_type === 'string' ? source.media_type : 'image/png' };
  }
  if (obj.type === 'image' && typeof obj.data === 'string') {
    return {
      data: obj.data,
      mediaType: typeof obj.mimeType === 'string' ? obj.mimeType : typeof obj.media_type === 'string' ? obj.media_type : 'image/png',
    };
  }
  return null;
}

/** Pull inline base64 images out to traces/assets and redact secret-looking substrings. */
function sanitizeLineValue(value: unknown): unknown {
  if (typeof value === 'string') {
    const m = DATA_URL_RE.exec(value);
    if (m) {
      const ref = saveImageAsset(m[2], m[1]);
      if (ref) return ref;
    }
    return redactSecrets(value);
  }
  if (Array.isArray(value)) return value.map(sanitizeLineValue);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const img = imageFromBlock(obj);
    if (img) {
      const ref = saveImageAsset(img.data, img.mediaType);
      if (ref) return ref;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = sanitizeLineValue(v);
    return out;
  }
  return value;
}

function sanitizeCmd(cmd: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < cmd.length; i++) {
    const arg = cmd[i];
    out.push(redactSecrets(arg));
    if (arg === '--append-system-prompt' && i + 1 < cmd.length) {
      out.push('<systemPrompt>');
      i++;
    }
  }
  return out;
}

function monthDir(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export class TraceRun {
  readonly runId: string;
  private readonly file: string;
  private finished = false;
  private failed = false;
  private pending: Buffer[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(file: string, runId: string, header: Record<string, unknown>) {
    this.file = file;
    this.runId = runId;
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      this.append(header);
    } catch {
      this.failed = true;
    }
  }

  private append(obj: Record<string, unknown>): void {
    if (this.failed) return;
    try {
      this.pending.push(gzipSync(Buffer.from(JSON.stringify(obj) + '\n')));
      if (this.pending.length >= 16) this.flush();
      else if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => this.flush(), 1000);
        this.flushTimer.unref?.();
      }
    } catch {
      this.failed = true;
    }
  }

  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.failed || !this.pending.length) return;
    const batch = Buffer.concat(this.pending);
    this.pending = [];
    try {
      appendFileSync(this.file, batch, { mode: 0o600 });
    } catch {
      this.failed = true;
    }
  }

  appendRaw(line: string): void {
    if (this.finished) return;
    try {
      let payload: unknown = redactSecrets(line);
      try {
        payload = sanitizeLineValue(JSON.parse(line));
      } catch {
        /* non-JSON stdout line: keep redacted raw text */
      }
      this.append({ t: 'raw', ts: Date.now(), line: payload });
    } catch {
      /* recording must never break the run */
    }
  }

  finish(meta: TraceFinishMeta): void {
    if (this.finished) return;
    this.finished = true;
    this.append({ t: 'end', ts: Date.now(), ...redactDeep(meta) });
    this.flush();
  }
}

export function startTraceRun(meta: TraceHeaderMeta): TraceRun {
  const now = Date.now();
  const runId = `${now}-${crypto.randomUUID().slice(0, 8)}`;
  const dir = join(paths.traceRunsDir(), monthDir(now));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${runId}.jsonl.gz`);
  const header = {
    t: 'header',
    schema: TRACE_SCHEMA,
    runId,
    startedAt: now,
    ...redactDeep({
      ...meta,
      cmd: sanitizeCmd(meta.cmd),
    }),
  };
  return new TraceRun(file, runId, header);
}

export interface TraceSignal {
  kind: 'rewind' | 'provider_switch' | 'session_continue' | 'session_delete';
  sessionId: string;
  [key: string]: unknown;
}

export function appendTraceSignal(signal: TraceSignal): void {
  try {
    const file = paths.traceSignalsFile();
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, JSON.stringify({ t: 'signal', ts: Date.now(), ...redactDeep(signal) }) + '\n', { mode: 0o600 });
  } catch {
    /* signals are best-effort */
  }
}
