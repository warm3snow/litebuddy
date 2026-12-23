import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { DreamSummary, MemoryCategory, ServerMsg } from './protocol';
import type { DecisionLog, DecisionRecord } from './decisions';
import { MEMORY_CATEGORY_LABELS, MemoryStore } from './memory';
import { paths } from './paths';
import { readJson, writeJsonAtomic } from './store';

export interface DreamState {
  lastDreamAt?: number;
  lastDreamDate?: string;
  watermark: number;
  lastDream?: DreamSummary | null;
}

export const DREAM_HOUR = 3;

export function localDateString(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function readDreamState(file: string = paths.dreamStateFile()): DreamState {
  const raw = readJson<Partial<DreamState>>(file);
  if (!raw || typeof raw !== 'object') return { watermark: 0, lastDream: null };
  return {
    lastDreamAt: typeof raw.lastDreamAt === 'number' ? raw.lastDreamAt : undefined,
    lastDreamDate: typeof raw.lastDreamDate === 'string' ? raw.lastDreamDate : undefined,
    watermark: typeof raw.watermark === 'number' ? raw.watermark : 0,
    lastDream: raw.lastDream ?? null,
  };
}

/** Milliseconds until the next 03:00 local time */
export function msUntilNextDream(now: Date = new Date()): number {
  const next = new Date(now);
  next.setHours(DREAM_HOUR, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

export interface DreamOptions {
  memory: MemoryStore;
  decisions: DecisionLog;
  stateFile?: string;
  logFile?: string;
  now?: Date;
}

export interface DreamChange {
  action: 'added' | 'updated' | 'unchanged' | 'skipped-full' | 'skipped-one-off';
  topic: string;
  category: MemoryCategory;
  text: string;
}

export interface DreamResult {
  summary: DreamSummary;
  state: DreamState;
  changes: DreamChange[];
}

function logLine(ch: DreamChange): string {
  const label = MEMORY_CATEGORY_LABELS[ch.category] ?? ch.category;
  return `- ${ch.action} [${label}] ${ch.text} (topic: ${ch.topic})\n`;
}

/**
 * Dream: merge undigested user decisions into MEMORY.md.
 * - Latest decision per topic wins and updates the old entry (stable id, no stacking);
 * - Duplicate text is merged; one-off high-risk approvals stay out of long-term memory;
 * - When capacity is full, skip and log; never delete existing user memory.
 */
export function runDream(opts: DreamOptions): DreamResult {
  const now = opts.now ?? new Date();
  const stateFile = opts.stateFile ?? paths.dreamStateFile();
  const logFile = opts.logFile ?? paths.dreamLogFile();
  const prev = readDreamState(stateFile);
  const records = opts.decisions.pending(prev.watermark);
  const summary: DreamSummary = {
    at: now.getTime(),
    date: localDateString(now),
    decisions: records.length,
    topics: 0,
    added: 0,
    updated: 0,
    unchanged: 0,
    skippedFull: 0,
    skippedOneOff: 0,
  };
  const changes: DreamChange[] = [];

  const groups = new Map<string, DecisionRecord[]>();
  for (const r of records) {
    const key = r.topic.trim().toLowerCase();
    if (!key || !r.decision.trim()) continue;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }

  for (const [topic, list] of groups) {
    const sorted = [...list].sort((a, b) => a.ts - b.ts);
    const latest = sorted[sorted.length - 1];
    if (sorted.every((r) => r.source === 'approval') && sorted.length < 2) {
      summary.skippedOneOff++;
      changes.push({ action: 'skipped-one-off', topic, category: latest.category, text: latest.decision });
      continue;
    }
    summary.topics++;
    const res = opts.memory.upsertByTopic(topic, latest.category, latest.decision, summary.date);
    if (res.action === 'added') summary.added++;
    else if (res.action === 'updated') summary.updated++;
    else if (res.action === 'full') summary.skippedFull++;
    else summary.unchanged++;
    changes.push({ action: res.action === 'full' ? 'skipped-full' : res.action, topic, category: latest.category, text: latest.decision });
  }

  const maxTs = records.reduce((m, r) => Math.max(m, r.ts), prev.watermark);
  const state: DreamState = {
    lastDreamAt: now.getTime(),
    lastDreamDate: summary.date,
    watermark: maxTs,
    lastDream: summary,
  };
  writeJsonAtomic(stateFile, state);

  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const lines: string[] = [];
  if (!existsSync(logFile)) lines.push('# Dream Log\n\n');
  else lines.push('\n');
  lines.push(`## ${summary.date} ${time}\n`);
  lines.push(
    `- Processed ${summary.decisions} undigested decisions across ${summary.topics} topics: added ${summary.added} · updated ${summary.updated} · unchanged ${summary.unchanged} · skipped one-off ${summary.skippedOneOff} · skipped full ${summary.skippedFull}\n`
  );
  for (const ch of changes) {
    if (ch.action === 'added' || ch.action === 'updated' || ch.action === 'skipped-full') lines.push(logLine(ch));
  }
  mkdirSync(dirname(logFile), { recursive: true });
  appendFileSync(logFile, lines.join(''), { mode: 0o600 });

  return { summary, state, changes };
}

export function memoryStateFor(
  memory: MemoryStore,
  decisions: DecisionLog,
  stateFile: string = paths.dreamStateFile()
): Extract<ServerMsg, { type: 'memory.state' }> {
  const st = memory.state();
  const ds = readDreamState(stateFile);
  const pending = decisions.list().filter((r) => r.ts > ds.watermark).length;
  return { type: 'memory.state', ...st, lastDream: ds.lastDream ?? null, pendingDecisions: pending };
}

export interface DreamRunnerOptions {
  memory: MemoryStore;
  decisions: DecisionLog;
  stateFile?: string;
  logFile?: string;
  now?: () => Date;
  onState?: (msg: Extract<ServerMsg, { type: 'memory.state' }>) => void;
}

/**
 * Runs Dream at 03:00 local time every night; on startup, catches up once if decisions before 03:00 were missed.
 */
export class DreamRunner {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private readonly opts: DreamRunnerOptions) {}

  start(): void {
    this.stopped = false;
    this.catchUp();
    this.scheduleNext();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private now(): Date {
    return this.opts.now?.() ?? new Date();
  }

  private state(): Extract<ServerMsg, { type: 'memory.state' }> {
    return memoryStateFor(this.opts.memory, this.opts.decisions, this.opts.stateFile);
  }

  private runOnce(): void {
    try {
      runDream({ memory: this.opts.memory, decisions: this.opts.decisions, stateFile: this.opts.stateFile, logFile: this.opts.logFile, now: this.now() });
    } catch (err) {
      console.error('[dream] run failed:', err instanceof Error ? err.message : err);
    }
    this.opts.onState?.(this.state());
  }

  private catchUp(): void {
    const now = this.now();
    const three = new Date(now);
    three.setHours(DREAM_HOUR, 0, 0, 0);
    if (now.getTime() < three.getTime()) return;
    const state = readDreamState(this.opts.stateFile);
    if ((state.lastDreamAt ?? 0) >= three.getTime()) return;
    const missed = this.opts.decisions.list().some((r) => r.ts > state.watermark && r.ts < three.getTime());
    if (missed) this.runOnce();
  }

  private scheduleNext(): void {
    if (this.stopped) return;
    const delay = Math.max(1000, msUntilNextDream(this.now()) + 250);
    this.timer = setTimeout(() => {
      if (this.stopped) return;
      this.runOnce();
      this.scheduleNext();
    }, delay);
  }
}
