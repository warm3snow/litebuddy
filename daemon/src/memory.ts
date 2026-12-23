import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MemoryCategory, MemoryEntry } from './protocol';
import { paths } from './paths';

export const MAX_ENTRIES = 60;
export const MAX_TEXT_LEN = 280;
export const MAX_SOUL_LEN = 12000;

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  profile: 'Profile',
  preference: 'Preferences',
  decision: 'Decisions',
  workflow: 'Workflows',
};

// Keep legacy Chinese section headers readable for existing MEMORY.md files (escaped to keep source ASCII).
const HEADINGS: Record<string, MemoryCategory> = {
  profile: 'profile',
  profiles: 'profile',
  preference: 'preference',
  preferences: 'preference',
  decision: 'decision',
  decisions: 'decision',
  workflow: 'workflow',
  workflows: 'workflow',
  ['\u7528\u6237\u753b\u50cf']: 'profile',
  ['\u753b\u50cf']: 'profile',
  ['\u504f\u597d']: 'preference',
  ['\u51b3\u7b56']: 'decision',
  ['\u5de5\u4f5c\u6d41']: 'workflow',
};

export const DEFAULT_SOUL = `# LiteBuddy

I am LiteBuddy, a personal agent living on the macOS desktop: understand the goal first, then get things done and show the process transparently to the user.

## How I work
- Check long-term memory first: respect confirmed preferences, decisions, and workflows; if they conflict with the current instruction, follow the current instruction and ask whether to update memory.
- Ask less, do more: infer from memory and workspace instead of asking again; when the user must decide, explain options and trade-offs clearly; explain high-risk actions before waiting for confirmation.
- Outcome-oriented: lead with the conclusion and next step, then the necessary details; follow the user's preferred language and format.
- Evolve proactively: when repeated preferences, decisions, or workflows appear, let the user choose first, then hand the decision to Dream.

## Memory principles (evolution, not decay)
- Memory is not added manually; it is distilled from decisions, choices, and preferences the user makes in conversation (up to ${MAX_ENTRIES} entries).
- When a decision point arises in conversation, explain options and trade-offs first; once the user decides, call decision_record with a stable topic, category, and one-sentence decision.
- Every night at 03:00 local time, Dream reviews undigested decisions: the latest decision per topic updates old entries, duplicates are merged, and one-off high-risk approvals stay out of long-term memory; when the cap is reached, skip and log to DREAM.md.
- Only explicitly authorized information enters memory: do not record undecided items, one-off task details, passwords, keys, tokens, or ID numbers.
- When the user explicitly asks to forget or update existing memory/principles, use the confirmed memory_propose flow; never edit SOUL.md or MEMORY.md directly.

## Using memory
- Do not ask again for things already covered by confirmed habits; when a repeatable process emerges, guide the user to decide first, then let Dream record it.
- Answer naturally using confirmed preferences and decisions so LiteBuddy feels increasingly effortless.
`;

const HEADER = `# Memory

> LiteBuddy long-term memory (only user-confirmed facts). One entry per line; say "remember..." or "forget..." in chat, or open the memory panel to edit.
`;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function normalizeText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

function hashId(text: string, salt = 0): string {
  let h = 5381 + salt;
  for (let i = 0; i < text.length; i++) h = (h * 33) ^ text.charCodeAt(i);
  return `m_${(h >>> 0).toString(36)}`;
}

function parseMarkdown(md: string): MemoryEntry[] {
  let category: MemoryCategory | null = null;
  const out: MemoryEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of md.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('## ')) {
      const title = line.slice(3).trim();
      category = HEADINGS[title] ?? HEADINGS[title.toLowerCase()] ?? null;
      continue;
    }
    if (line.startsWith('# ')) {
      category = null;
      continue;
    }
    if (!category || !line.startsWith('- ')) continue;
    let body = line.slice(2).trim();
    let id = '';
    const idMatch = body.match(/<!--\s*id=([A-Za-z0-9_-]+)\s*-->\s*$/);
    if (idMatch) {
      id = idMatch[1];
      body = body.slice(0, idMatch.index).trim();
    }
    let date = today();
    const dateMatch = body.match(/^\[(\d{4}-\d{2}-\d{2})\]\s*(.*)$/);
    if (dateMatch) {
      date = dateMatch[1];
      body = dateMatch[2].trim();
    }
    if (!body) continue;
    if (!id || seen.has(id)) {
      let candidate = hashId(`${category}:${body}`);
      let salt = 1;
      while (seen.has(candidate)) candidate = hashId(`${category}:${body}`, salt++);
      id = candidate;
    }
    seen.add(id);
    out.push({ id, category, text: body, date });
  }
  return out;
}

function serialize(entries: MemoryEntry[]): string {
  const parts: string[] = [HEADER];
  for (const category of Object.keys(MEMORY_CATEGORY_LABELS) as MemoryCategory[]) {
    const list = entries.filter((e) => e.category === category);
    if (!list.length) continue;
    parts.push(`## ${MEMORY_CATEGORY_LABELS[category]}`);
    for (const e of list) parts.push(`- [${e.date}] ${e.text} <!-- id=${e.id} -->`);
    parts.push('');
  }
  return parts.join('\n').replace(/\n+$/, '\n');
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
}

export interface MemoryStoreOptions {
  memoryFile?: string;
  soulFile?: string;
  maxEntries?: number;
}

/**
 * Long-term memory: SOUL.md (working principles) + MEMORY.md (confirmed profile/preferences/decisions/workflows).
 * Files are the single source of truth; the model can only modify them through the user-confirmed memory_propose flow.
 */
export class MemoryStore {
  readonly memoryFile: string;
  readonly soulFile: string;
  readonly maxEntries: number;

  constructor(opts: MemoryStoreOptions = {}) {
    this.memoryFile = opts.memoryFile ?? paths.memoryFile();
    this.soulFile = opts.soulFile ?? paths.soulFile();
    this.maxEntries = opts.maxEntries ?? MAX_ENTRIES;
    this.ensure();
  }

  ensure(): void {
    if (!existsSync(this.soulFile)) {
      writeAtomic(this.soulFile, DEFAULT_SOUL);
    } else {
      try {
        const cur = readFileSync(this.soulFile, 'utf8');
        const cjkLegacyMarker = '\u8bb0\u5fc6\u539f\u5219\uff08\u8fdb\u5316\u4e0d\u662f\u8150\u5316\uff09';
        if (cur.includes(cjkLegacyMarker)) writeAtomic(this.soulFile, DEFAULT_SOUL);
      } catch {
        /* Keep the existing file if reading fails */
      }
    }
    if (!existsSync(this.memoryFile)) writeAtomic(this.memoryFile, serialize([]));
  }

  soul(): string {
    try {
      return readFileSync(this.soulFile, 'utf8');
    } catch {
      return DEFAULT_SOUL;
    }
  }

  list(): MemoryEntry[] {
    try {
      return parseMarkdown(readFileSync(this.memoryFile, 'utf8'));
    } catch {
      return [];
    }
  }

  state(): { soul: string; entries: MemoryEntry[] } {
    return { soul: this.soul(), entries: this.list() };
  }

  normalizeCategory(raw: unknown): MemoryCategory {
    const c = String(raw ?? '').trim().toLowerCase();
    if (c in MEMORY_CATEGORY_LABELS) return c as MemoryCategory;
    for (const [label, id] of Object.entries(MEMORY_CATEGORY_LABELS)) {
      if (label.toLowerCase() === c) return id as MemoryCategory;
    }
    throw new Error('Memory category must be profile / preference / decision / workflow');
  }

  normalizeText(raw: unknown): string {
    const text = normalizeText(raw);
    if (!text) throw new Error('Memory text cannot be empty');
    if (text.length > MAX_TEXT_LEN) throw new Error(`Memory text is too long (max ${MAX_TEXT_LEN} chars)`);
    return text;
  }

  private sameText(a: string, b: string): boolean {
    return a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  checkAdd(text: string, ignoreId?: string): void {
    const entries = this.list();
    if (entries.some((e) => e.id !== ignoreId && this.sameText(e.text, text))) {
      throw new Error('This memory already exists; no need to add a duplicate');
    }
    if (entries.length >= this.maxEntries) {
      throw new Error(`Memory limit reached (${this.maxEntries} entries); delete or merge old memory first`);
    }
  }

  get(id: string): MemoryEntry | null {
    return this.list().find((e) => e.id === id) ?? null;
  }

  resolve(idOrText?: unknown, text?: unknown): MemoryEntry | null {
    const entries = this.list();
    const id = normalizeText(idOrText);
    if (id) {
      const byId = entries.find((e) => e.id === id);
      if (byId) return byId;
    }
    const query = normalizeText(text);
    if (!query) return null;
    const exact = entries.find((e) => this.sameText(e.text, query));
    if (exact) return exact;
    const hits = entries.filter((e) => this.sameText(e.text, query) || e.text.toLowerCase().includes(query.toLowerCase()));
    return hits.length === 1 ? hits[0] : null;
  }

  normalizeTopic(raw: unknown): string {
    const topic = normalizeText(raw).toLowerCase();
    if (!topic) throw new Error('Memory topic cannot be empty');
    if (topic.length > 80) throw new Error('Memory topic is too long (max 80 chars)');
    return topic;
  }

  /**
   * Dream-only: write or update memory by stable topic.
   * A stable id is derived from the topic, so new decisions on the same topic update the old entry
   * instead of stacking; duplicate text is merged.
   */
  upsertByTopic(topic: string, category: MemoryCategory, rawText: string, date: string = today()): { action: 'added' | 'updated' | 'unchanged' | 'full'; entry?: MemoryEntry } {
    const key = this.normalizeTopic(topic);
    const cat = this.normalizeCategory(category);
    const text = this.normalizeText(rawText);
    const id = hashId(`topic:${key}`);
    const entries = this.list();
    const byId = entries.find((e) => e.id === id);
    if (byId) {
      if (this.sameText(byId.text, text) && byId.category === cat) return { action: 'unchanged', entry: byId };
      const dupOther = entries.find((e) => e.id !== id && this.sameText(e.text, text));
      if (dupOther) {
        // Old topic entry duplicates an existing entry: merge by dropping the old topic entry.
        writeAtomic(this.memoryFile, serialize(entries.filter((e) => e.id !== id)));
        return { action: 'unchanged', entry: dupOther };
      }
      const updated: MemoryEntry = { ...byId, category: cat, text, date };
      const idx = entries.findIndex((e) => e.id === id);
      entries[idx] = updated;
      writeAtomic(this.memoryFile, serialize(entries));
      return { action: 'updated', entry: updated };
    }
    const dup = entries.find((e) => this.sameText(e.text, text));
    if (dup) return { action: 'unchanged', entry: dup };
    if (entries.length >= this.maxEntries) return { action: 'full' };
    const entry: MemoryEntry = { id, category: cat, text, date };
    writeAtomic(this.memoryFile, serialize([entry, ...entries]));
    return { action: 'added', entry };
  }

  add(category: MemoryCategory, rawText: string): MemoryEntry {
    const cat = this.normalizeCategory(category);
    const text = this.normalizeText(rawText);
    this.checkAdd(text);
    const entry: MemoryEntry = { id: `m_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, category: cat, text, date: today() };
    const entries = [entry, ...this.list()];
    writeAtomic(this.memoryFile, serialize(entries));
    return entry;
  }

  update(id: string, patch: { category?: MemoryCategory; text?: string }): MemoryEntry {
    const entries = this.list();
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw new Error('Memory not found');
    const prev = entries[idx];
    const category = patch.category !== undefined ? this.normalizeCategory(patch.category) : prev.category;
    const text = patch.text !== undefined ? this.normalizeText(patch.text) : prev.text;
    if (text !== prev.text || category !== prev.category) {
      const entriesAfter = entries.filter((e) => e.id !== id);
      if (entriesAfter.some((e) => this.sameText(e.text, text))) throw new Error('Memory with the same content already exists');
    }
    const next: MemoryEntry = { ...prev, category, text };
    entries[idx] = next;
    writeAtomic(this.memoryFile, serialize(entries));
    return next;
  }

  remove(id: string): MemoryEntry {
    const entries = this.list();
    const target = entries.find((e) => e.id === id);
    if (!target) throw new Error('Memory not found');
    writeAtomic(this.memoryFile, serialize(entries.filter((e) => e.id !== id)));
    return target;
  }

  setSoul(raw: string): string {
    const text = String(raw ?? '').trim();
    if (!text) throw new Error('SOUL content cannot be empty');
    if (text.length > MAX_SOUL_LEN) throw new Error(`SOUL content is too long (max ${MAX_SOUL_LEN} chars)`);
    writeAtomic(this.soulFile, text.endsWith('\n') ? text : text + '\n');
    return text;
  }

  /** Memory block injected into every session system prompt */
  contextForPrompt(): string {
    const soul = this.soul().trim();
    const entries = this.list();
    const lines: string[] = ['<long-term-memory>', '## Working principles (SOUL.md)', soul, ''];
    lines.push('## Confirmed long-term memory (MEMORY.md)');
    if (!entries.length) {
      lines.push('(No confirmed long-term memory yet)');
    } else {
      for (const category of Object.keys(MEMORY_CATEGORY_LABELS) as MemoryCategory[]) {
        const list = entries.filter((e) => e.category === category);
        if (!list.length) continue;
        lines.push(`### ${MEMORY_CATEGORY_LABELS[category]}`);
        for (const e of list) lines.push(`- ${e.text} (id: ${e.id})`);
      }
    }
    lines.push('</long-term-memory>');
    return lines.join('\n');
  }
}
