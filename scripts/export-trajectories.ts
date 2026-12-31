#!/usr/bin/env bun
/**
 * Export litebuddy run traces (from /trace on) into SFT-ready trajectory JSONL.
 *
 * Usage:
 *   bun run scripts/export-trajectories.ts [options]
 *
 * Options:
 *   --home <dir>           Litebuddy data dir (default: $LITEBUDDY_HOME or ~/.litebuddy)
 *   --out <dir>            Output dir (default: ./dataset)
 *   --provider <list>      Comma separated providers, e.g. codebuddy,claude (default: all)
 *   --min-steps <n>        Minimum tool calls per episode (default: 1)
 *   --include-failed       Keep episodes containing failed/aborted runs
 *   --include-partial      Keep episodes that start mid-session (no earlier turn recorded)
 *   --include-replayed     Keep runs created after a rewind/provider switch (default: skip)
 *   --system-file <file>   Override the unified system prompt (default: litebuddy BASE_SYSTEM_PROMPT)
 *   --no-redact            Disable export-time redaction (emails, keys, local username paths)
 *
 * Output: <out>/sft.jsonl — one episode per line, OpenAI chat format with tool_calls,
 * reasoning_content, tools, quality and metadata. Usable directly with TRL/LLaMA-Factory.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { BASE_SYSTEM_PROMPT } from '../daemon/src/system-prompt';
import { redactSecrets } from '../daemon/src/trace';
import { acpProviderIds } from '../daemon/src/providers/acp';
import { buildComputerTools } from '../daemon/src/tools/computer';
import { buildBrowserTools } from '../daemon/src/tools/browser';
import { buildMemoryTools } from '../daemon/src/tools/memory';

interface Options {
  home: string;
  out: string;
  providers: Set<string> | null;
  minSteps: number;
  includeFailed: boolean;
  includePartial: boolean;
  includeReplayed: boolean;
  systemPrompt: string;
  redact: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    home: process.env.LITEBUDDY_HOME || join(homedir(), '.litebuddy'),
    out: 'dataset',
    providers: null,
    minSteps: 1,
    includeFailed: false,
    includePartial: false,
    includeReplayed: false,
    systemPrompt: BASE_SYSTEM_PROMPT,
    redact: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i] ?? '';
    switch (arg) {
      case '--home':
        opts.home = resolve(next());
        break;
      case '--out':
        opts.out = resolve(next());
        break;
      case '--provider':
        opts.providers = new Set(
          next()
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        );
        break;
      case '--min-steps':
        opts.minSteps = Math.max(0, Number(next()) || 0);
        break;
      case '--include-failed':
        opts.includeFailed = true;
        break;
      case '--include-partial':
        opts.includePartial = true;
        break;
      case '--include-replayed':
        opts.includeReplayed = true;
        break;
      case '--system-file':
        opts.systemPrompt = readFileSync(next(), 'utf8').trim();
        break;
      case '--no-redact':
        opts.redact = false;
        break;
      case '-h':
      case '--help':
        console.log(readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^\/\*\*\s?/, ''));
        process.exit(0);
        break;
      default:
        console.error(`Unknown option: ${arg}`);
        process.exit(1);
    }
  }
  return opts;
}

/* ---------- messages ---------- */

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  reasoning_content?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface Extracted {
  messages: Message[];
  toolErrors: number;
  model?: string;
  usage?: Record<string, number>;
}

interface RunFile {
  path: string;
  header: Record<string, any>;
  lines: Record<string, any>[];
  end: Record<string, any> | null;
}

function normalizeToolName(raw: string): string {
  let tool = String(raw ?? 'tool').trim() || 'tool';
  if (tool.startsWith('mcp__')) {
    const rest = tool.slice(5);
    const idx = rest.indexOf('__');
    if (idx >= 0) tool = rest.slice(idx + 2);
  }
  return tool;
}

function mergeNumeric(acc: Record<string, number> | undefined, src: unknown): Record<string, number> | undefined {
  if (!src || typeof src !== 'object') return acc;
  const out: Record<string, number> = { ...(acc ?? {}) };
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = (out[k] ?? 0) + v;
  }
  return Object.keys(out).length ? out : acc;
}

function renderToolContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const b of content) {
      if (typeof b === 'string') {
        parts.push(b);
        continue;
      }
      if (!b || typeof b !== 'object') continue;
      const block = b as Record<string, any>;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else if (block.type === 'image_ref') parts.push(`[image: ${block.path ?? block.sha256 ?? 'stored'}]`);
      else if (block.type === 'image') parts.push('[image]');
      else if (block.type === 'document') parts.push('[document]');
      else parts.push(JSON.stringify(block));
    }
    return parts.join('\n');
  }
  if (content === null || content === undefined) return '';
  return typeof content === 'object' ? JSON.stringify(content) : String(content);
}

/* ---------- per-provider extractors (raw CLI lines -> canonical messages) ---------- */

/** CodeBuddy / Claude Code stream-json: assistant message lines + user tool_result lines + result line. */
function extractAnthropic(run: RunFile): Extracted {
  const messages: Message[] = [];
  let thinkingBuf = '';
  let toolErrors = 0;
  let model: string | undefined;
  let usageFromMessages: Record<string, number> | undefined;
  let usageFromResult: Record<string, number> | undefined;
  let lastAssistant: Message | null = null;
  let lastAssistantId: string | null = null;

  for (const msg of run.lines) {
    if (!msg || typeof msg !== 'object') continue;
    const type = msg.type;
    if (type === 'stream_event') {
      const ev = msg.event as Record<string, any> | undefined;
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
        thinkingBuf += ev.delta.thinking;
      }
      continue;
    }
    if (type === 'assistant') {
      const message = (msg.message ?? {}) as Record<string, any>;
      const blocks: any[] = Array.isArray(message.content) ? message.content : [];
      const msgId = typeof message.id === 'string' ? message.id : null;
      let reasoning = '';
      let text = '';
      const toolCalls: ToolCall[] = [];
      for (const b of blocks) {
        if (!b || typeof b !== 'object') continue;
        if ((b.type === 'thinking' || b.type === 'redacted_thinking') && typeof b.thinking === 'string' && b.thinking.trim()) {
          reasoning += b.thinking;
        } else if (b.type === 'text' && typeof b.text === 'string') {
          text += b.text;
        } else if (b.type === 'tool_use') {
          const id = String(b.id ?? crypto.randomUUID());
          toolCalls.push({
            id,
            type: 'function',
            function: { name: normalizeToolName(String(b.name ?? 'tool')), arguments: JSON.stringify(b.input ?? {}) },
          });
        }
      }
      if (!reasoning && thinkingBuf.trim()) reasoning = thinkingBuf;
      thinkingBuf = '';
      if (!model && typeof message.model === 'string') model = message.model;
      if (message.usage) usageFromMessages = mergeNumeric(usageFromMessages, message.usage);

      if (msgId && lastAssistant && lastAssistantId === msgId) {
        const a = lastAssistant;
        if (reasoning) a.reasoning_content = (a.reasoning_content ?? '') + reasoning;
        if (text) a.content = (a.content ?? '') + text;
        if (toolCalls.length) {
          const ids = new Set((a.tool_calls ?? []).map((t) => t.id));
          for (const tc of toolCalls) {
            if (ids.has(tc.id)) continue;
            if (!a.tool_calls) a.tool_calls = [];
            a.tool_calls.push(tc);
            ids.add(tc.id);
          }
        }
        continue;
      }
      if (!text.trim() && !reasoning.trim() && !toolCalls.length) continue;
      const m: Message = { role: 'assistant', content: text };
      if (reasoning.trim()) m.reasoning_content = reasoning;
      if (toolCalls.length) m.tool_calls = toolCalls;
      messages.push(m);
      lastAssistant = m;
      lastAssistantId = msgId;
      continue;
    }
    if (type === 'user') {
      const message = (msg.message ?? {}) as Record<string, any>;
      const blocks: any[] = Array.isArray(message.content) ? message.content : [];
      for (const b of blocks) {
        if (b && typeof b === 'object' && b.type === 'tool_result') {
          messages.push({ role: 'tool', tool_call_id: String(b.tool_use_id ?? ''), content: renderToolContent(b.content) });
          if (b.is_error === true) toolErrors++;
        }
      }
      lastAssistant = null;
      lastAssistantId = null;
      continue;
    }
    if (type === 'result') {
      if (msg.usage) usageFromResult = mergeNumeric(usageFromResult, msg.usage);
      continue;
    }
  }
  return { messages, toolErrors, model, usage: usageFromResult ?? usageFromMessages };
}

/** Gemini CLI stream-json: init / message / tool_call / tool_result / result. */
function extractGemini(run: RunFile): Extracted {
  const messages: Message[] = [];
  let pending: Message | null = null;
  let toolErrors = 0;
  let model: string | undefined;
  let usage: Record<string, number> | undefined;
  const flush = () => {
    if (pending) {
      messages.push(pending);
      pending = null;
    }
  };
  for (const msg of run.lines) {
    if (!msg || typeof msg !== 'object') continue;
    const type = msg.type;
    if (type === 'init') {
      if (!model && typeof msg.model === 'string') model = msg.model;
      continue;
    }
    if (type === 'message') {
      const role = msg.role;
      if (typeof role === 'string' && role !== 'assistant' && role !== 'model') continue;
      if (msg.delta === true) continue;
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (!content.trim()) continue;
      if (pending && pending.tool_calls?.length) flush();
      if (pending) pending.content = (pending.content ?? '') + content;
      else pending = { role: 'assistant', content };
      continue;
    }
    if (type === 'tool_call') {
      const name = normalizeToolName(String(msg.tool_name ?? msg.name ?? 'tool'));
      const input = msg.parameters ?? msg.args ?? msg.input ?? {};
      const id = String(msg.tool_id ?? msg.call_id ?? crypto.randomUUID());
      if (!pending) pending = { role: 'assistant', content: '' };
      pending.tool_calls = pending.tool_calls ?? [];
      pending.tool_calls.push({ id, type: 'function', function: { name, arguments: JSON.stringify(input ?? {}) } });
      continue;
    }
    if (type === 'tool_result') {
      flush();
      const id = String(msg.tool_id ?? msg.call_id ?? '');
      const out = typeof msg.output === 'string' ? msg.output : typeof msg.error === 'string' ? msg.error : '';
      const failed = msg.status === 'error' || msg.status === 'failed' || Boolean(msg.error);
      if (failed) toolErrors++;
      messages.push({ role: 'tool', tool_call_id: id, content: out });
      continue;
    }
    if (type === 'result') {
      usage = mergeNumeric(usage, msg.stats ?? msg.usage);
      continue;
    }
  }
  flush();
  return { messages, toolErrors, model, usage };
}

/** Codex CLI `exec --json`: item.completed items. */
function extractCodex(run: RunFile): Extracted {
  const messages: Message[] = [];
  let toolErrors = 0;
  let model: string | undefined;
  let usage: Record<string, number> | undefined;

  const pushAssistantText = (text: string) => {
    if (!text.trim()) return;
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && !last.tool_calls?.length) {
      last.content = (last.content ?? '') + (last.content ? '\n' : '') + text;
      return;
    }
    messages.push({ role: 'assistant', content: text });
  };
  const pushReasoning = (text: string) => {
    if (!text.trim()) return;
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && !last.tool_calls?.length) {
      last.reasoning_content = (last.reasoning_content ?? '') + (last.reasoning_content ? '\n' : '') + text;
      return;
    }
    messages.push({ role: 'assistant', content: '', reasoning_content: text });
  };
  const pushTool = (id: string, name: string, input: unknown, output: string, isError: boolean) => {
    const last = messages[messages.length - 1];
    const call: ToolCall = { id, type: 'function', function: { name: normalizeToolName(name), arguments: JSON.stringify(input ?? {}) } };
    if (last && last.role === 'assistant' && !last.tool_calls?.length) {
      last.tool_calls = [call];
    } else {
      messages.push({ role: 'assistant', content: '', tool_calls: [call] });
    }
    messages.push({ role: 'tool', tool_call_id: id, content: output });
    if (isError) toolErrors++;
  };

  for (const msg of run.lines) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.type === 'turn.completed') {
      usage = mergeNumeric(usage, msg.usage);
      continue;
    }
    if (msg.type !== 'item.completed') continue;
    const item = (msg.item ?? {}) as Record<string, any>;
    const itemType = String(item.type ?? '');
    const id = String(item.id ?? crypto.randomUUID());
    if (itemType === 'agent_message') {
      pushAssistantText(String(item.text ?? ''));
    } else if (itemType === 'reasoning') {
      const summary = Array.isArray(item.summary)
        ? (item.summary as any[]).map((s) => (typeof s === 'string' ? s : typeof s?.text === 'string' ? s.text : '')).join('\n')
        : '';
      pushReasoning(typeof item.text === 'string' && item.text ? item.text : summary);
    } else if (itemType === 'command_execution') {
      const out = String(item.aggregated_output ?? '');
      const failed = item.exit_code !== undefined && item.exit_code !== 0;
      pushTool(id, 'command_execution', { command: String(item.command ?? '') }, out, failed);
    } else if (itemType === 'file_change') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const failed = item.status === 'failed' || item.status === 'declined';
      pushTool(id, 'file_change', { changes }, failed ? 'failed' : 'ok', failed);
    } else if (itemType === 'mcp_tool_call') {
      const failed = item.status === 'failed' || Boolean(item.error);
      const out =
        typeof item.result === 'string'
          ? item.result
          : item.result !== undefined
            ? JSON.stringify(item.result)
            : typeof item.error === 'string'
              ? item.error
              : '';
      pushTool(id, String(item.tool ?? item.name ?? 'mcp_tool'), item.arguments ?? {}, out, failed);
    }
    if (!model && typeof item.model === 'string') model = item.model;
  }
  return { messages, toolErrors, model, usage };
}

/** ACP bridge events: normalized AgentEvents emitted by daemon/src/providers/acp.ts. */
function extractAcp(run: RunFile): Extracted {
  const messages: Message[] = [];
  let text = '';
  let thinking = '';
  let toolErrors = 0;
  const flushText = () => {
    if (!text.trim() && !thinking.trim()) {
      text = '';
      thinking = '';
      return;
    }
    const m: Message = { role: 'assistant', content: text };
    if (thinking.trim()) m.reasoning_content = thinking;
    messages.push(m);
    text = '';
    thinking = '';
  };
  for (const msg of run.lines) {
    if (!msg || typeof msg !== 'object') continue;
    const type = msg.type;
    if (type === 'thinking.delta' && typeof msg.text === 'string') thinking += msg.text;
    else if (type === 'text.delta' && typeof msg.text === 'string') text += msg.text;
    else if (type === 'step.start') {
      flushText();
      const call: ToolCall = {
        id: String(msg.id ?? crypto.randomUUID()),
        type: 'function',
        function: {
          name: normalizeToolName(String(msg.meta ?? 'tool')),
          arguments: JSON.stringify(msg.detail ? { detail: msg.detail } : {}),
        },
      };
      const last = messages[messages.length - 1];
      if (last && last.role === 'assistant' && !last.tool_calls?.length) last.tool_calls = [call];
      else messages.push({ role: 'assistant', content: '', tool_calls: [call] });
    } else if (type === 'step.update') {
      const isError = msg.status === 'error' || msg.status === 'denied';
      if (isError) toolErrors++;
      messages.push({ role: 'tool', tool_call_id: String(msg.id ?? ''), content: String(msg.meta ?? msg.status ?? '') });
    }
  }
  flushText();
  return { messages, toolErrors };
}

function extractorFor(provider: string): ((run: RunFile) => Extracted) | null {
  if (provider === 'codebuddy' || provider === 'claude') return extractAnthropic;
  if (provider === 'gemini') return extractGemini;
  if (provider === 'codex') return extractCodex;
  if (acpProviderIds.has(provider)) return extractAcp;
  return null;
}

/* ---------- trace files ---------- */

function listRunFiles(home: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (name.endsWith('.jsonl.gz')) out.push(p);
    }
  };
  walk(join(home, 'traces', 'runs'));
  return out.sort();
}

function readRunFile(path: string): RunFile | null {
  let text: string;
  try {
    text = gunzipSync(readFileSync(path)).toString('utf8');
  } catch {
    return null;
  }
  let header: Record<string, any> | null = null;
  let end: Record<string, any> | null = null;
  const lines: Record<string, any>[] = [];
  for (const row of text.split('\n')) {
    if (!row.trim()) continue;
    let obj: Record<string, any>;
    try {
      obj = JSON.parse(row);
    } catch {
      continue;
    }
    if (obj.t === 'header') header = obj;
    else if (obj.t === 'end') end = obj;
    else if (obj.t === 'raw') {
      const payload = obj.line;
      if (typeof payload === 'string') {
        try {
          lines.push(JSON.parse(payload));
        } catch {
          /* skip non-JSON stdout */
        }
      } else if (payload && typeof payload === 'object') {
        lines.push(payload);
      }
    }
  }
  if (!header) return null;
  return { path, header, lines, end };
}

/* ---------- redaction ---------- */

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

function makeRedactor(enabled: boolean) {
  const user = process.env.USER || homedir().split('/').pop() || '';
  const clean = (s: string): string => {
    if (!enabled) return s;
    let out = redactSecrets(s).replace(EMAIL_RE, '[EMAIL]');
    if (user) {
      out = out.replaceAll(`/Users/${user}/`, '/Users/[USER]/').replaceAll(`/home/${user}/`, '/home/[USER]/');
    }
    return out;
  };
  const deep = (value: unknown): unknown => {
    if (!enabled) return value;
    if (typeof value === 'string') return clean(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = deep(v);
      return out;
    }
    return value;
  };
  return { clean, deep };
}

/* ---------- episode assembly ---------- */

interface EpisodeBuild {
  sessionId: string;
  provider: string;
  providerVersion?: string;
  seq: number;
  messages: Message[];
  runIds: string[];
  models: Set<string>;
  startedAt: number;
  endedAt: number;
  failedRuns: number;
  allOk: boolean;
  toolErrors: number;
  partial: boolean;
  usage?: Record<string, number>;
}

function pushUser(messages: Message[], text: string): void {
  const last = messages[messages.length - 1];
  if (last && last.role === 'user') {
    last.content = `${last.content ?? ''}\n${text}`;
    return;
  }
  messages.push({ role: 'user', content: text });
}

function countToolCalls(messages: Message[]): number {
  let n = 0;
  for (const m of messages) n += m.tool_calls?.length ?? 0;
  return n;
}

let toolSchemaCache: Map<string, Record<string, unknown>> | null = null;
function litebuddyToolSchemas(): Map<string, Record<string, unknown>> {
  if (toolSchemaCache) return toolSchemaCache;
  const helper = { call: async () => ({}) };
  const browser = {};
  const cfg = { daemonUrl: '', token: '', provider: '', sessionId: '' };
  const defs = [...buildComputerTools(helper as never), ...buildBrowserTools(browser as never), ...buildMemoryTools(cfg)];
  const map = new Map<string, Record<string, unknown>>();
  for (const d of defs) {
    map.set(d.name, {
      type: 'function',
      function: { name: d.name, description: d.description, parameters: d.inputSchema },
    });
  }
  toolSchemaCache = map;
  return map;
}

function toolsForNames(names: string[]): Record<string, unknown>[] {
  const schemas = litebuddyToolSchemas();
  return names.map(
    (name) =>
      schemas.get(name) ?? {
        type: 'function',
        function: { name, description: 'Tool used in the recorded trajectory', parameters: { type: 'object', properties: {} } },
      }
  );
}

function collectToolNames(messages: Message[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of messages) {
    for (const tc of m.tool_calls ?? []) {
      const name = tc.function?.name;
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
  }
  return out;
}

function buildEpisodes(runs: RunFile[], opts: Options, stats: { skippedReplayed: number; unsupported: Set<string> }) {
  const bySession = new Map<string, RunFile[]>();
  for (const run of runs) {
    const sid = String(run.header.sessionId ?? '');
    if (!sid) continue;
    const list = bySession.get(sid) ?? [];
    list.push(run);
    bySession.set(sid, list);
  }
  const episodes: EpisodeBuild[] = [];
  for (const [sessionId, list] of bySession) {
    list.sort((a, b) => {
      const byTime = Number(a.header.startedAt ?? 0) - Number(b.header.startedAt ?? 0);
      if (byTime) return byTime;
      const byReplay = Number(Boolean(a.header.replayed)) - Number(Boolean(b.header.replayed));
      if (byReplay) return byReplay;
      const byRound = Number(a.header.round ?? 0) - Number(b.header.round ?? 0);
      if (byRound) return byRound;
      return String(a.header.runId).localeCompare(String(b.header.runId));
    });
    let ep: EpisodeBuild | null = null;
    let prevNative: string | null = null;
    let prevProvider: string | null = null;
    let seq = 0;
    const finalize = () => {
      if (ep) episodes.push(ep);
      ep = null;
    };
    for (const run of list) {
      const h = run.header;
      const provider = String(h.provider ?? 'unknown');
      if (opts.providers && !opts.providers.has(provider)) continue;
      const extractor = extractorFor(provider);
      if (!extractor) {
        stats.unsupported.add(provider);
        continue;
      }
      const isReplayed = h.replayed === true;
      if (isReplayed && !opts.includeReplayed) {
        stats.skippedReplayed++;
        continue;
      }
      const native = String(h.cliSessionId ?? h.nativeSessionId ?? '');
      const startsNew = !ep || isReplayed || native !== prevNative || provider !== prevProvider;
      if (startsNew) {
        finalize();
        seq++;
        const round = Number(h.round ?? 0);
        ep = {
          sessionId,
          provider,
          providerVersion: typeof h.providerVersion === 'string' ? h.providerVersion : undefined,
          seq,
          messages: [{ role: 'system', content: opts.systemPrompt }],
          runIds: [],
          models: new Set<string>(),
          startedAt: Number(h.startedAt ?? 0),
          endedAt: Number(h.startedAt ?? 0),
          failedRuns: 0,
          allOk: true,
          toolErrors: 0,
          partial: round > 0,
          usage: undefined,
        };
      }
      const e = ep!;
      e.runIds.push(String(h.runId ?? ''));
      e.startedAt = Math.min(e.startedAt, Number(h.startedAt ?? e.startedAt));
      const end = run.end;
      e.endedAt = Math.max(e.endedAt, Number(end?.ts ?? h.startedAt ?? e.endedAt));
      if (!end || end.ok !== true) {
        e.failedRuns++;
        e.allOk = false;
      }
      pushUser(e.messages, String(h.userText ?? ''));
      const extracted = extractor(run);
      for (const m of extracted.messages) e.messages.push(m);
      e.toolErrors += extracted.toolErrors;
      if (extracted.model) e.models.add(extracted.model);
      if (extracted.usage) e.usage = mergeNumeric(e.usage, extracted.usage);
      prevNative = native;
      prevProvider = provider;
    }
    finalize();
  }
  return episodes;
}

/* ---------- main ---------- */

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const stats = {
    files: 0,
    unreadable: 0,
    skippedReplayed: 0,
    unsupported: new Set<string>(),
    skippedFailed: 0,
    skippedPartial: 0,
    skippedFewSteps: 0,
    skippedEmpty: 0,
    kept: 0,
    toolCalls: 0,
    messages: 0,
  };
  const runFiles = listRunFiles(opts.home);
  const runs: RunFile[] = [];
  for (const file of runFiles) {
    stats.files++;
    const run = readRunFile(file);
    if (!run) {
      stats.unreadable++;
      continue;
    }
    runs.push(run);
  }
  if (opts.providers) {
    for (const p of opts.providers) {
      if (!extractorFor(p)) stats.unsupported.add(p);
    }
  }

  const episodes = buildEpisodes(runs, opts, stats);
  const redactor = makeRedactor(opts.redact);
  mkdirSync(opts.out, { recursive: true });
  const outPath = join(opts.out, 'sft.jsonl');
  const lines: string[] = [];

  for (const e of episodes) {
    if (!opts.includeFailed && (e.failedRuns > 0 || !e.allOk)) {
      stats.skippedFailed++;
      continue;
    }
    if (!opts.includePartial && e.partial) {
      stats.skippedPartial++;
      continue;
    }
    const rawMessages = e.messages;
    const steps = countToolCalls(rawMessages);
    if (opts.minSteps > 0 && steps < opts.minSteps) {
      stats.skippedFewSteps++;
      continue;
    }
    const hasAssistant = rawMessages.some(
      (m) =>
        m.role === 'assistant' &&
        ((m.content && m.content.trim()) || (m.tool_calls?.length ?? 0) > 0 || (m.reasoning_content && m.reasoning_content.trim()))
    );
    if (!hasAssistant) {
      stats.skippedEmpty++;
      continue;
    }
    const messages = redactor.deep(rawMessages) as Message[];
    const toolNames = collectToolNames(messages);
    const tools = toolsForNames(toolNames);
    const out = {
      id: `ep_${e.sessionId}_${e.seq}`,
      messages,
      ...(tools.length ? { tools } : {}),
      quality: {
        ok: e.failedRuns === 0 && e.allOk,
        runs: e.runIds.length,
        steps,
        toolErrors: e.toolErrors,
        durationMs: Math.max(0, e.endedAt - e.startedAt),
        partial: e.partial,
      },
      metadata: {
        sessionId: e.sessionId,
        provider: e.provider,
        ...(e.models.size ? { model: [...e.models][0] } : {}),
        ...(e.providerVersion ? { cliVersion: e.providerVersion } : {}),
        runIds: e.runIds,
        startedAt: e.startedAt,
        endedAt: e.endedAt,
        ...(e.usage ? { usage: e.usage } : {}),
      },
    };
    lines.push(JSON.stringify(out));
    stats.kept++;
    stats.toolCalls += steps;
    stats.messages += messages.length;
  }

  writeFileSync(outPath, lines.length ? lines.join('\n') + '\n' : '');
  console.log(`Scanned ${stats.files} run files under ${join(opts.home, 'traces', 'runs')}`);
  if (stats.unreadable) console.log(`  unreadable files skipped: ${stats.unreadable}`);
  if (stats.unsupported.size) console.log(`  unsupported providers skipped: ${[...stats.unsupported].join(', ')}`);
  if (stats.skippedReplayed) console.log(`  replayed runs skipped (use --include-replayed): ${stats.skippedReplayed}`);
  if (stats.skippedFailed) console.log(`  episodes skipped for failed/aborted runs (use --include-failed): ${stats.skippedFailed}`);
  if (stats.skippedPartial) console.log(`  episodes skipped for missing earlier context (use --include-partial): ${stats.skippedPartial}`);
  if (stats.skippedFewSteps) console.log(`  episodes skipped for too few tool calls (min-steps=${opts.minSteps}): ${stats.skippedFewSteps}`);
  if (stats.skippedEmpty) console.log(`  empty episodes skipped: ${stats.skippedEmpty}`);
  console.log(`Wrote ${stats.kept} episodes (${stats.messages} messages, ${stats.toolCalls} tool calls) to ${outPath}`);
}

main();
