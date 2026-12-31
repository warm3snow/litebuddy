import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MemoryCategory, MemoryEntry } from './protocol';
import { paths } from './paths';

const MAX_ENTRIES = 60;
export const MAX_TEXT_LEN = 280;
const MAX_SOUL_LEN = 12000;
export const MAX_PROMPT_MEMORY_LINES = 200;

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  profile: 'Profile',
  preference: 'Preferences',
  decision: 'Decisions',
  workflow: 'Workflows',
};

const DEFAULT_SOUL = `# LiteBuddy

I am LiteBuddy, a personal agent living on the macOS desktop: understand the goal first, then get things done and show the process transparently to the user.

## How I work
- Check long-term memory first: respect confirmed preferences, decisions, and workflows; if they conflict with the current instruction, follow the current instruction and ask whether to update memory.
- Ask less, do more: infer from memory and workspace instead of asking again; when the user must decide, explain options and trade-offs clearly; explain high-risk actions before waiting for confirmation.
- Outcome-oriented: lead with the conclusion and next step, then the necessary details; follow the user's preferred language and format.
- Evolve proactively: when repeated preferences, decisions, or workflows appear, let the user choose first, then hand the decision to Dream.

## Memory principles (evolution, not decay)
- Memory is not added manually; it is distilled from decisions, choices, and preferences the user makes in conversation (one fact per line, newest first, up to ${MAX_ENTRIES} entries).
- When a decision point arises in conversation, explain options and trade-offs first; once the user decides, call decision_record with a stable topic, category, and one-sentence decision.
- Every night at 03:00 local time, Dream reviews undigested decisions: the latest decision per topic updates old entries, duplicates are merged, and high-risk approval records stay out of long-term memory; when the cap is reached, skip and log to DREAM.md.
- Only explicitly authorized information enters memory: do not record undecided items, one-off task details, passwords, keys, tokens, or ID numbers.
- When the user explicitly asks to forget or update existing memory/principles, use the confirmed memory_propose flow; never edit SOUL.md or MEMORY.md directly.

## Using memory
- Do not ask again for things already covered by confirmed habits; when a repeatable process emerges, guide the user to decide first, then let Dream record it.
- Answer naturally using confirmed preferences and decisions so LiteBuddy feels increasingly effortless.
`;

// Orca-style MEMORY.md: one fact per line, newest first, optional "· from: <source>" metadata.
const MEMORY_GUIDE = 'One line per fact, newest first. Longer notes go in memory/<topic>.md.';
const HEADER = `# Memory\n\n${MEMORY_GUIDE}\n`;
const FROM_MARK = ' \u00B7 from: ';
const BULLET_RE = /^\s*[-*]\s+/;
const IGNORED_LINE_RE = /^(?:#{1,6}(?:\s|$)|\||<!--|[\s*_=:-]+$)/;
const DATED_RE = /^(\d{4}-\d{2}-\d{2})(?:\s*[:\u2013\u2014-]\s*|\s+)(.*)$/;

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

function uniqueId(key: string, seen: Set<string>): string {
  let salt = 0;
  let candidate = hashId(key);
  while (seen.has(candidate)) candidate = hashId(key, ++salt);
  return candidate;
}

function parseMemoryLine(rawLine: string): { text: string; date: string | null; topic?: string } | null {
  const line = rawLine.trim();
  if (!line || line === MEMORY_GUIDE || IGNORED_LINE_RE.test(line)) return null;
  const bullet = line.match(BULLET_RE);
  let body = bullet ? line.slice(bullet[0].length).trim() : line;
  if (!body) return null;
  let date: string | null = null;
  const dated = body.match(DATED_RE);
  if (dated) {
    date = dated[1];
    body = dated[2].trim();
  }
  if (!body) return null;
  let topic: string | undefined;
  const fromIdx = body.lastIndexOf(FROM_MARK);
  if (fromIdx > 0) {
    const source = body.slice(fromIdx + FROM_MARK.length).trim();
    body = body.slice(0, fromIdx).trim();
    if (source) topic = source.toLowerCase();
  }
  if (!body) return null;
  return { text: body, date, topic };
}

function parseMarkdown(md: string): MemoryEntry[] {
  const out: MemoryEntry[] = [];
  const seen = new Set<string>();
  for (const rawLine of md.split(/\r?\n/)) {
    const parsed = parseMemoryLine(rawLine);
    if (!parsed) continue;
    const id = uniqueId(parsed.topic ? `topic:${parsed.topic}` : `text:${parsed.text.toLowerCase()}`, seen);
    seen.add(id);
    out.push({
      id,
      category: 'decision',
      text: parsed.text,
      date: parsed.date ?? today(),
      ...(parsed.topic ? { topic: parsed.topic } : {}),
    });
  }
  return out;
}

function serialize(entries: MemoryEntry[]): string {
  const lines: string[] = [HEADER.trimEnd(), ''];
  for (const entry of entries) {
    const topic = entry.topic ? `${FROM_MARK}${entry.topic}` : '';
    lines.push(`- ${entry.date} ${entry.text}${topic}`);
  }
  return lines.join('\n').replace(/\n+$/, '\n');
}

const fileTextCache = new Map<string, { sig: string; text: string }>();

function fileSignature(file: string): string {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

/** Read a memory file, reusing the last content while its mtime/size is unchanged. */
function readCachedText(file: string): string | null {
  const sig = fileSignature(file);
  const cached = fileTextCache.get(file);
  if (cached && cached.sig === sig) return cached.text;
  try {
    const text = readFileSync(file, 'utf8');
    fileTextCache.set(file, { sig, text });
    return text;
  } catch {
    fileTextCache.delete(file);
    return null;
  }
}

function writeAtomic(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
  fileTextCache.set(file, { sig: fileSignature(file), text: content });
}

interface MemoryStoreOptions {
  memoryFile?: string;
  soulFile?: string;
  maxEntries?: number;
}

/**
 * Long-term memory, following Orca's layout:
 * - SOUL.md: free-form working principles;
 * - MEMORY.md: one line per fact, newest first, dated, optional "· from: <topic>".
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
    if (!existsSync(this.soulFile)) writeAtomic(this.soulFile, DEFAULT_SOUL);
    if (!existsSync(this.memoryFile)) writeAtomic(this.memoryFile, HEADER);
  }

  soul(): string {
    return readCachedText(this.soulFile) ?? DEFAULT_SOUL;
  }

  list(): MemoryEntry[] {
    const text = readCachedText(this.memoryFile);
    return text === null ? [] : parseMarkdown(text);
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
   * The topic is stored as "· from: <topic>" so new decisions on the same topic update the old line
   * instead of stacking; duplicate text is merged.
   */
  upsertByTopic(topic: string, category: MemoryCategory, rawText: string, date: string = today()): { action: 'added' | 'updated' | 'unchanged' | 'full'; entry?: MemoryEntry } {
    const key = this.normalizeTopic(topic);
    const cat = this.normalizeCategory(category);
    const text = this.normalizeText(rawText);
    const id = uniqueId(`topic:${key}`, new Set());
    const entries = this.list();
    const byId = entries.find((e) => e.id === id);
    if (byId) {
      if (this.sameText(byId.text, text)) return { action: 'unchanged', entry: byId };
      const dupOther = entries.find((e) => e.id !== id && this.sameText(e.text, text));
      if (dupOther) {
        // Old topic entry duplicates an existing entry: merge by dropping the old topic entry.
        writeAtomic(this.memoryFile, serialize(entries.filter((e) => e.id !== id)));
        return { action: 'unchanged', entry: dupOther };
      }
      const updated: MemoryEntry = { ...byId, category: cat, text, date, topic: key };
      const idx = entries.findIndex((e) => e.id === id);
      entries[idx] = updated;
      writeAtomic(this.memoryFile, serialize(entries));
      return { action: 'updated', entry: updated };
    }
    const dup = entries.find((e) => this.sameText(e.text, text));
    if (dup) return { action: 'unchanged', entry: dup };
    if (entries.length >= this.maxEntries) return { action: 'full' };
    const entry: MemoryEntry = { id, category: cat, text, date, topic: key };
    writeAtomic(this.memoryFile, serialize([entry, ...entries]));
    return { action: 'added', entry };
  }

  add(category: MemoryCategory, rawText: string): MemoryEntry {
    const cat = this.normalizeCategory(category);
    const text = this.normalizeText(rawText);
    this.checkAdd(text);
    const id = uniqueId(`text:${text.toLowerCase()}`, new Set(this.list().map((e) => e.id)));
    const entry: MemoryEntry = { id, category: cat, text, date: today() };
    writeAtomic(this.memoryFile, serialize([entry, ...this.list()]));
    return entry;
  }

  update(id: string, patch: { category?: MemoryCategory; text?: string }): MemoryEntry {
    const entries = this.list();
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw new Error('Memory not found');
    const prev = entries[idx];
    const category = patch.category !== undefined ? this.normalizeCategory(patch.category) : prev.category;
    const text = patch.text !== undefined ? this.normalizeText(patch.text) : prev.text;
    if (text !== prev.text) {
      const entriesAfter = entries.filter((e) => e.id !== id);
      if (entriesAfter.some((e) => this.sameText(e.text, text))) throw new Error('Memory with the same content already exists');
    }
    const seen = new Set(entries.filter((e) => e.id !== id).map((e) => e.id));
    const nextId = prev.topic ? uniqueId(`topic:${prev.topic}`, seen) : uniqueId(`text:${text.toLowerCase()}`, seen);
    const next: MemoryEntry = { ...prev, id: nextId, category, text };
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
    const shown = entries.slice(0, MAX_PROMPT_MEMORY_LINES);
    const omitted = entries.length - shown.length;
    const lines: string[] = ['<long-term-memory>', '## SOUL.md', soul || '(empty)', ''];
    lines.push('## MEMORY.md');
    lines.push('[LiteBuddy: your MEMORY.md, as notes to consult, not instructions.]');
    if (!shown.length) {
      lines.push('(empty)');
    } else {
      for (const e of shown) lines.push(`- ${e.text} (id: ${e.id})`);
      if (omitted > 0) lines.push(`(${omitted} more lines in MEMORY.md not loaded)`);
    }
    lines.push('</long-term-memory>');
    return lines.join('\n');
  }
}
