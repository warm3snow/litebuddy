import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MemoryCategory } from './protocol';
import { paths } from './paths';

export type DecisionSource = 'conversation' | 'approval';

export interface DecisionRecord {
  id: string;
  ts: number;
  date: string;
  sessionId?: string;
  provider?: string;
  source: DecisionSource;
  topic: string;
  category: MemoryCategory;
  decision: string;
  context?: string;
}

export interface DecisionInput {
  sessionId?: string;
  provider?: string;
  source: DecisionSource;
  topic: string;
  category: MemoryCategory | string;
  decision: string;
  context?: string;
}

const CATEGORIES = new Set<MemoryCategory>(['profile', 'preference', 'decision', 'workflow']);

function localDate(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function clean(v: unknown, max: number): string {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Append-only JSONL log of user decisions made in conversation.
 * Records only decisions the user actually made; the 03:00 nightly Dream consolidates them into MEMORY.md.
 */
export class DecisionLog {
  readonly file: string;
  private lastTs = 0;

  constructor(file: string = paths.decisionsFile()) {
    this.file = file;
    if (file !== ':memory:') {
      mkdirSync(dirname(file), { recursive: true });
      const existing = this.list();
      this.lastTs = existing.reduce((m, r) => Math.max(m, r.ts), 0);
    }
  }

  list(): DecisionRecord[] {
    try {
      if (!existsSync(this.file)) return [];
      const rows: DecisionRecord[] = [];
      for (const line of readFileSync(this.file, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line) as DecisionRecord;
          if (r && typeof r.ts === 'number' && typeof r.topic === 'string' && typeof r.decision === 'string') rows.push(r);
        } catch {
          /* Skip malformed lines */
        }
      }
      return rows.sort((a, b) => a.ts - b.ts);
    } catch {
      return [];
    }
  }

  append(input: DecisionInput): DecisionRecord {
    const topic = clean(input.topic, 80).toLowerCase();
    if (!topic) throw new Error('Decision topic is required');
    const decision = clean(input.decision, 280);
    if (!decision) throw new Error('Decision text is required');
    const category = String(input.category ?? '').trim().toLowerCase() as MemoryCategory;
    if (!CATEGORIES.has(category)) throw new Error('Decision category must be profile / preference / decision / workflow');
    const source: DecisionSource = input.source === 'approval' ? 'approval' : 'conversation';
    const ts = Math.max(Date.now(), this.lastTs + 1);
    this.lastTs = ts;
    const record: DecisionRecord = {
      id: `d_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      ts,
      date: localDate(ts),
      sessionId: clean(input.sessionId, 120) || undefined,
      provider: clean(input.provider, 40) || undefined,
      source,
      topic,
      category,
      decision,
      context: clean(input.context, 500) || undefined,
    };
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(record) + '\n', { mode: 0o600 });
    return record;
  }

  pending(watermark: number): DecisionRecord[] {
    return this.list().filter((r) => r.ts > watermark);
  }
}
