import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { MemoryCategory, MemoryEntry } from './protocol';
import { paths } from './paths';

export const MAX_ENTRIES = 60;
export const MAX_TEXT_LEN = 280;
export const MAX_SOUL_LEN = 12000;

export const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  profile: '用户画像',
  preference: '偏好',
  decision: '决策',
  workflow: '工作流',
};

const HEADINGS: Record<string, MemoryCategory> = {
  用户画像: 'profile',
  画像: 'profile',
  profile: 'profile',
  偏好: 'preference',
  preference: 'preference',
  决策: 'decision',
  decision: 'decision',
  工作流: 'workflow',
  workflow: 'workflow',
};

export const DEFAULT_SOUL = `# LiteBuddy

我是 LiteBuddy，一个住在 macOS 桌面的个人智能体：先理解目标，再直接动手把事情做完，并把过程透明地展示给用户。

## 工作方式
- 先看长期记忆再行动：尊重用户已确认的偏好、决策和工作流；与当前指令冲突时以当前指令为准，并主动询问是否更新记忆。
- 少问多做：能从记忆和工作区推断的就不要重复询问；需要用户决策时把选项与影响讲清楚，高风险操作先说明再等待确认。
- 结果导向：回答先给结论和下一步，再给必要细节；遵循用户偏好的语言和格式。
- 主动进化：发现重复出现的偏好、决策或工作流时，先让用户做出选择，再把这次选择交给 Dream 沉淀。

## 记忆原则（进化不是腐化）
- 记忆不是手动添加的，而是从用户在对话中做出的决策、选择和偏好里沉淀出来的（${MAX_ENTRIES} 条上限）。
- 对话中出现需要用户决策的地方时，先把选项与取舍讲清楚；用户做出决定后，调用 decision_record 记录稳定的 topic、类别和一句话决策。
- 每天晚上 03:00 的 Dream 会回顾尚未沉淀的决策：同一 topic 用最新决定更新旧条目，重复内容合并，一次性的高风险操作审批不进入长期记忆；超过上限时跳过并记入 DREAM.md。
- 只有用户明确授权的内容才能进入记忆：不记录未决定的事项、一次性任务细节、密码、密钥、token 或证件号码等敏感信息。
- 用户明确要求忘记或修改已有记忆/工作原则时，使用需要确认的 memory_propose；绝不直接改写 SOUL.md 或 MEMORY.md。

## 使用记忆
- 能直接按用户习惯完成的事不重复问；能沉淀为流程的事先引导用户做决定，再由 Dream 记录。
- 回答时自然沿用已沉淀的偏好和决策，让用户感到越用越省心。
`;

const HEADER = `# Memory

> LiteBuddy 的长期记忆（只记录用户确认过的内容）。每条一行，可在对话里说「记住…」「忘掉…」，或打开记忆面板修改。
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
 * 长期记忆：SOUL.md（工作原则）+ MEMORY.md（用户确认过的画像/偏好/决策/工作流）。
 * 文件是唯一事实来源，模型只能通过经用户确认的 memory_propose 流程修改。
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
        const legacyDefault =
          !cur.includes('decision_record') &&
          cur.includes('记忆变更必须得到用户明确授权') &&
          cur.includes('我是 LiteBuddy，一个住在 macOS 桌面的个人智能体');
        if (legacyDefault) writeAtomic(this.soulFile, DEFAULT_SOUL);
      } catch {
        /* 读取失败则保留原文件 */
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
      if (label === c) return id as MemoryCategory;
    }
    throw new Error('记忆类别必须是 profile / preference / decision / workflow');
  }

  normalizeText(raw: unknown): string {
    const text = normalizeText(raw);
    if (!text) throw new Error('记忆内容不能为空');
    if (text.length > MAX_TEXT_LEN) throw new Error(`记忆过长（最多 ${MAX_TEXT_LEN} 字）`);
    return text;
  }

  private sameText(a: string, b: string): boolean {
    return a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();
  }

  checkAdd(category: MemoryCategory, text: string, ignoreId?: string): void {
    const entries = this.list();
    if (entries.some((e) => e.id !== ignoreId && this.sameText(e.text, text))) {
      throw new Error('这条记忆已经存在，无需重复添加');
    }
    if (entries.length >= this.maxEntries) {
      throw new Error(`记忆已达上限（${this.maxEntries} 条），请先删除或合并旧记忆`);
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
    if (!topic) throw new Error('记忆主题（topic）不能为空');
    if (topic.length > 80) throw new Error('记忆主题（topic）过长（最多 80 字）');
    return topic;
  }

  /**
   * Dream 专用：按稳定 topic 写入/更新记忆。
   * 同一 topic 生成固定 id，因此同一主题的新决策会更新旧条目而不是堆叠；重复文本会被合并。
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
        // 旧 topic 条目与已有条目重复：合并掉旧条目，保留已有内容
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
    this.checkAdd(cat, text);
    const entry: MemoryEntry = { id: `m_${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`, category: cat, text, date: today() };
    const entries = [entry, ...this.list()];
    writeAtomic(this.memoryFile, serialize(entries));
    return entry;
  }

  update(id: string, patch: { category?: MemoryCategory; text?: string }): MemoryEntry {
    const entries = this.list();
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) throw new Error('记忆不存在');
    const prev = entries[idx];
    const category = patch.category !== undefined ? this.normalizeCategory(patch.category) : prev.category;
    const text = patch.text !== undefined ? this.normalizeText(patch.text) : prev.text;
    if (text !== prev.text || category !== prev.category) {
      const entriesAfter = entries.filter((e) => e.id !== id);
      if (entriesAfter.some((e) => this.sameText(e.text, text))) throw new Error('已有相同内容的记忆');
    }
    const next: MemoryEntry = { ...prev, category, text };
    entries[idx] = next;
    writeAtomic(this.memoryFile, serialize(entries));
    return next;
  }

  remove(id: string): MemoryEntry {
    const entries = this.list();
    const target = entries.find((e) => e.id === id);
    if (!target) throw new Error('记忆不存在');
    writeAtomic(this.memoryFile, serialize(entries.filter((e) => e.id !== id)));
    return target;
  }

  setSoul(raw: string): string {
    const text = String(raw ?? '').trim();
    if (!text) throw new Error('SOUL 内容不能为空');
    if (text.length > MAX_SOUL_LEN) throw new Error(`SOUL 内容过长（最多 ${MAX_SOUL_LEN} 字）`);
    writeAtomic(this.soulFile, text.endsWith('\n') ? text : text + '\n');
    return text;
  }

  /** 注入到每次会话系统提示里的记忆块 */
  contextForPrompt(): string {
    const soul = this.soul().trim();
    const entries = this.list();
    const lines: string[] = ['<long-term-memory>', '## 工作原则（SOUL.md）', soul, ''];
    lines.push('## 已确认的长期记忆（MEMORY.md）');
    if (!entries.length) {
      lines.push('（暂无已确认的长期记忆）');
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
