/**
 * ACP bridge: spawned per turn by litebuddy's SessionManager as the "provider process".
 *
 * It starts an ACP-capable agent CLI, speaks JSON-RPC over stdio to it, forwards normalized
 * AgentEvents as JSON lines on stdout, and routes permission requests through litebuddy's
 * /mcp/authorize endpoint (same PolicyGuard + approval queue as MCP tools and hooks).
 */
import { existsSync, readFileSync } from 'node:fs';
import { describeTool } from '../describe';
import { textToHtml } from '../html';
import { VERSION, type AgentEvent, type StepCode } from '../protocol';
import { getAcpSpec } from '../providers/acp-specs';

const MAX_HISTORY_CHARS = 12000;

interface BridgeArgs {
  agent: string;
  bin: string;
  session: string;
  round: number;
  mcpConfig: string;
  model?: string;
}

interface McpBridgeConfig {
  servers: Array<{ name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }>;
  daemonUrl?: string;
  token?: string;
  liteSessionId?: string;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

class AcpError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown
  ) {
    super(message);
  }
}

function parseArgs(argv: string[]): BridgeArgs {
  const out: BridgeArgs = { agent: '', bin: '', session: '', round: 0, mcpConfig: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i] ?? '';
    if (a === '--agent') out.agent = next();
    else if (a === '--bin') out.bin = next();
    else if (a === '--session') out.session = next();
    else if (a === '--round') out.round = Number(next()) || 0;
    else if (a === '--mcp-config') out.mcpConfig = next();
    else if (a === '--model') out.model = next();
  }
  return out;
}

function emit(ev: AgentEvent): void {
  process.stdout.write(JSON.stringify(ev) + '\n');
}

function readMcpConfig(file: string): McpBridgeConfig {
  if (!file || !existsSync(file)) return { servers: [] };
  try {
    const doc = JSON.parse(readFileSync(file, 'utf8')) as {
      mcpServers?: Record<string, { command?: string; args?: string[]; env?: Record<string, string> }>;
    };
    const servers: McpBridgeConfig['servers'] = [];
    for (const [name, server] of Object.entries(doc.mcpServers ?? {})) {
      if (!server?.command) continue;
      servers.push({
        name,
        command: String(server.command),
        args: Array.isArray(server.args) ? server.args.map(String) : [],
        env: Object.entries(server.env ?? {}).map(([envName, envValue]) => ({ name: envName, value: String(envValue) })),
      });
    }
    const lb = doc.mcpServers?.litebuddy?.env ?? {};
    return {
      servers,
      daemonUrl: typeof lb.LITEBUDDY_DAEMON_URL === 'string' ? lb.LITEBUDDY_DAEMON_URL : undefined,
      token: typeof lb.LITEBUDDY_TOKEN === 'string' ? lb.LITEBUDDY_TOKEN : undefined,
      liteSessionId: typeof lb.LITEBUDDY_SESSION_ID === 'string' ? lb.LITEBUDDY_SESSION_ID : undefined,
    };
  } catch (err) {
    process.stderr.write(`[acp-bridge] failed to read MCP config: ${err instanceof Error ? err.message : String(err)}\n`);
    return { servers: [] };
  }
}

function firstString(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length) return v.map(String).join(' ');
  }
  return '';
}

function snippet(text: string, n = 120): string {
  const one = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

function acpPermissionTool(tc: Record<string, unknown>): { tool: string; input: Record<string, unknown> } {
  const raw = tc.rawInput && typeof tc.rawInput === 'object' && !Array.isArray(tc.rawInput) ? (tc.rawInput as Record<string, unknown>) : {};
  const locations = Array.isArray(tc.locations) ? (tc.locations as Array<Record<string, unknown>>) : [];
  const locationPath = firstString(locations[0]?.path);
  const kind = String(tc.kind ?? '').toLowerCase();
  const title = firstString(tc.title);
  const path = firstString(raw.file_path, raw.filePath, raw.filepath, raw.path, raw.target_file, raw.absolute_path, locationPath);
  const command = firstString(raw.command, raw.cmd, raw.script) || (kind === 'execute' ? title : '');
  const url = firstString(raw.url, raw.href) || (kind === 'fetch' ? title : '');
  const query = firstString(raw.query, raw.pattern, raw.q);

  if (kind === 'execute') {
    return { tool: 'Bash', input: { ...raw, command } };
  }
  if (kind === 'edit') {
    return { tool: 'Edit', input: { ...raw, file_path: path || title } };
  }
  if (kind === 'delete') {
    return { tool: 'Delete', input: { ...raw, file_path: path || title } };
  }
  if (kind === 'move') {
    return { tool: 'Move', input: { ...raw, file_path: path || title } };
  }
  if (kind === 'read' || kind === 'search') {
    return { tool: 'Read', input: { ...raw, file_path: path, ...(query ? { query } : {}) } };
  }
  if (kind === 'fetch') {
    return { tool: 'WebFetch', input: { ...raw, url } };
  }
  return { tool: firstString(raw.tool, raw.name, title) || 'acp_tool', input: raw };
}

function codeForAcpKind(kind: string): StepCode {
  switch (kind) {
    case 'execute':
      return 'sh';
    case 'edit':
    case 'delete':
    case 'move':
    case 'read':
    case 'search':
      return 'fs';
    case 'fetch':
      return 'web';
    default:
      return 'think';
  }
}

function stepFromToolCall(tc: Record<string, unknown>): Extract<AgentEvent, { type: 'step.start' }> {
  const { tool, input } = acpPermissionTool(tc);
  const kind = String(tc.kind ?? '').toLowerCase();
  const desc = describeTool(tool, input);
  const title = !kind || kind === 'other' ? firstString(tc.title) || desc.title : desc.title;
  const detail = desc.detail || desc.target || firstString(tc.title) || undefined;
  const id = firstString(tc.toolCallId, tc.id, tc.callId) || crypto.randomUUID();
  return {
    type: 'step.start',
    id,
    code: codeForAcpKind(kind),
    title,
    meta: kind || firstString(tc.title) || 'tool',
    detail: detail || undefined,
  };
}

function toolOutputText(update: Record<string, unknown>): string {
  const direct = firstString(update.rawOutput, update.output, update.error);
  if (direct) return direct;
  const content = Array.isArray(update.content) ? (update.content as Array<Record<string, unknown>>) : [];
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'content') {
      const inner = item.content as Record<string, unknown> | undefined;
      if (inner && inner.type === 'text') parts.push(String(inner.text ?? ''));
    } else if (item.type === 'text') {
      parts.push(String(item.text ?? ''));
    }
  }
  return parts.join('\n');
}

function terminalStatus(status: string): 'done' | 'error' | 'denied' | null {
  if (status === 'completed' || status === 'done' || status === 'success') return 'done';
  if (status === 'failed' || status === 'error') return 'error';
  if (status === 'rejected' || status === 'denied' || status === 'cancelled') return 'denied';
  return null;
}

class AcpClient {
  readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly pending = new Map<number, PendingCall>();
  private nextId = 1;
  private stderr = '';
  private closed = false;
  onNotification: (method: string, params: Record<string, unknown>) => void = () => {};
  onRequest: (method: string, params: Record<string, unknown>) => Promise<unknown> = async () => ({});

  constructor(cmd: string[], cwd: string, env: Record<string, string>) {
    this.proc = Bun.spawn({
      cmd,
      cwd,
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    void this.readStdout();
    void this.readStderr();
  }

  private write(obj: Record<string, unknown>): void {
    if (this.closed) return;
    try {
      const stdin = this.proc.stdin as unknown as { write(chunk: string): unknown; flush?: () => Promise<number> };
      stdin.write(JSON.stringify(obj) + '\n');
      void stdin.flush?.();
    } catch {
      /* child may have exited */
    }
  }

  private async readStdout(): Promise<void> {
    const reader = (this.proc.stdout as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) this.handleLine(line);
        }
      }
      buf += decoder.decode();
      if (buf.trim()) this.handleLine(buf.trim());
    } catch {
      /* stream closed */
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
    this.closed = true;
    const err = new AcpError(this.stderrTail() || 'ACP agent exited unexpectedly');
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private async readStderr(): Promise<void> {
    const reader = (this.proc.stderr as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        this.stderr = (this.stderr + decoder.decode(value, { stream: true })).slice(-8000);
      }
    } catch {
      /* ignore */
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
    }
  }

  private handleLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    const method = typeof msg.method === 'string' ? msg.method : '';
    if (hasId && method) {
      // Incoming JSON-RPC request from the agent
      Promise.resolve(this.onRequest(method, (msg.params as Record<string, unknown>) ?? {}))
        .then((result) => this.write({ jsonrpc: '2.0', id: msg.id, result }))
        .catch((err) =>
          this.write({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          })
        );
      return;
    }
    if (hasId && (msg.result !== undefined || msg.error !== undefined)) {
      const pending = this.pending.get(Number(msg.id));
      if (!pending) return;
      this.pending.delete(Number(msg.id));
      if (pending.timer) clearTimeout(pending.timer);
      if (msg.error) {
        const e = msg.error as { message?: string; code?: number; data?: unknown };
        pending.reject(new AcpError(e.message || 'ACP method failed', e.code, e.data));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    if (method) {
      this.onNotification(method, (msg.params as Record<string, unknown>) ?? {});
    }
  }

  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(new AcpError(this.stderrTail() || 'ACP agent is not running'));
        return;
      }
      const id = this.nextId++;
      const call: PendingCall = { resolve, reject };
      if (timeoutMs && timeoutMs > 0) {
        call.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new AcpError(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }
      this.pending.set(id, call);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  stderrTail(): string {
    return this.stderr.trim().slice(-2000);
  }

  async close(): Promise<void> {
    this.closed = true;
    try {
      this.proc.kill();
    } catch {
      /* already exited */
    }
    try {
      await Promise.race([this.proc.exited, new Promise((r) => setTimeout(r, 500))]);
    } catch {
      /* ignore */
    }
  }
}

function stripHtml(content: string): string {
  return String(content ?? '')
    .replace(/<\/(p|div|li|h[1-6]|tr|pre|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function withHistory(history: Array<{ role: string; content: string }>, text: string): string {
  const lines: string[] = [];
  for (const m of history) {
    const body = stripHtml(m.content);
    if (!body) continue;
    lines.push(`${m.role === 'user' ? 'User' : 'Assistant'}: ${body}`);
  }
  if (!lines.length) return text;
  let transcript = lines.join('\n\n');
  if (transcript.length > MAX_HISTORY_CHARS) {
    transcript = '...(earlier messages truncated)\n' + transcript.slice(-MAX_HISTORY_CHARS);
  }
  return [
    '<conversation_history>',
    'Continue this conversation using the earlier context:',
    transcript,
    '</conversation_history>',
    '',
    text,
  ].join('\n');
}

async function readStdinPayload(): Promise<{ text: string; systemPrompt?: string; history?: Array<{ role: string; content: string }> }> {
  const decoder = new TextDecoder();
  let raw = '';
  for await (const chunk of Bun.stdin.stream()) raw += decoder.decode(chunk as Uint8Array, { stream: true });
  raw += decoder.decode();
  if (!raw.trim()) return { text: '' };
  try {
    const parsed = JSON.parse(raw) as { text?: string; systemPrompt?: string; history?: Array<{ role: string; content: string }> };
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      systemPrompt: typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : undefined,
      history: Array.isArray(parsed.history) ? parsed.history : undefined,
    };
  } catch {
    return { text: raw };
  }
}

function chooseOption(options: unknown, allow: boolean): string | null {
  const list = Array.isArray(options) ? (options as Array<Record<string, unknown>>) : [];
  const pick = (kinds: string[]) => list.find((o) => kinds.includes(String(o.kind ?? '')));
  const chosen = allow
    ? pick(['allow_once']) ?? pick(['allow_always']) ?? list.find((o) => String(o.kind ?? '').startsWith('allow'))
    : pick(['reject_once']) ?? pick(['reject_always']) ?? list.find((o) => String(o.kind ?? '').startsWith('reject'));
  return chosen && chosen.optionId !== undefined ? String(chosen.optionId) : null;
}

async function authorizeTool(
  cfg: McpBridgeConfig,
  provider: string,
  toolCall: Record<string, unknown>
): Promise<{ allow: boolean; reason?: string }> {
  if (!cfg.daemonUrl || !cfg.token) {
    return { allow: false, reason: 'litebuddy daemon authorization endpoint is not configured' };
  }
  const { tool, input } = acpPermissionTool(toolCall);
  try {
    const res = await fetch(`${cfg.daemonUrl}/mcp/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
      body: JSON.stringify({
        provider,
        sessionId: cfg.liteSessionId ?? '',
        tool,
        input,
      }),
    });
    if (!res.ok) return { allow: false, reason: `litebuddy authorization failed (${res.status})` };
    const data = (await res.json().catch(() => ({}))) as { allow?: boolean; reason?: string };
    return { allow: data.allow === true, reason: typeof data.reason === 'string' ? data.reason : undefined };
  } catch (err) {
    return { allow: false, reason: `litebuddy authorization unreachable: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export async function runAcpBridge(argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const spec = getAcpSpec(args.agent);
  const mcpConfig = readMcpConfig(args.mcpConfig);
  const payload = await readStdinPayload();

  let client: AcpClient | null = null;
  let sessionId = args.session;
  let thinkingOpen = false;
  let accumulated = '';
  let ended = false;
  let childSessionId = '';
  let activeAbort: (() => void) | null = null;
  // Ignore session/update frames sent while opening/loading a session (agents replay history there)
  let acceptingUpdates = false;

  const closeThinking = () => {
    if (!thinkingOpen) return;
    thinkingOpen = false;
    emit({ type: 'thinking.end' });
  };

  const finish = (ok: boolean, error?: string) => {
    if (ended) return;
    ended = true;
    closeThinking();
    if (ok && accumulated) emit({ type: 'text.done', html: textToHtml(accumulated) });
    emit({ type: 'run.end', ok, error });
  };

  const onSignal = () => {
    try {
      if (client && childSessionId) client.notify('session/cancel', { sessionId: childSessionId });
      void client?.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGTERM', onSignal);
  process.on('SIGINT', onSignal);

  try {
    if (!spec) throw new Error(`Unknown ACP agent: ${args.agent}`);
    if (!args.bin) throw new Error(`ACP agent binary not found for ${spec.displayName}`);
    if (spec.unsetEnv?.length) {
      for (const key of spec.unsetEnv) delete process.env[key];
    }
    activeAbort = () => {
      try {
        if (client && childSessionId) client.notify('session/cancel', { sessionId: childSessionId });
        void client?.close();
      } catch {
        /* ignore */
      }
    };

    const env = { ...(process.env as Record<string, string>), ...(spec.env ?? {}) };
    client = new AcpClient([args.bin, ...spec.args], process.cwd(), env);
    const acp = client;

    const seenTools = new Set<string>();

    acp.onRequest = async (method, params) => {
      if (method !== 'session/request_permission') {
        throw new Error(`Method not implemented by litebuddy ACP bridge: ${method}`);
      }
      const toolCall = (params.toolCall && typeof params.toolCall === 'object' ? params.toolCall : {}) as Record<string, unknown>;
      const decision = await authorizeTool(mcpConfig, spec.id, toolCall);
      const optionId = chooseOption(params.options, decision.allow);
      if (!optionId) return { outcome: { outcome: 'cancelled' } };
      return { outcome: { outcome: 'selected', optionId } };
    };

    acp.onNotification = (method, params) => {
      if (method !== 'session/update' || !acceptingUpdates) return;
      const update = (params.update && typeof params.update === 'object' ? params.update : {}) as Record<string, unknown>;
      const kind = String(update.sessionUpdate ?? '');

      if (kind === 'agent_thought_chunk') {
        const content = (update.content && typeof update.content === 'object' ? update.content : {}) as Record<string, unknown>;
        const text = content.type === 'text' ? String(content.text ?? '') : '';
        if (!text) return;
        if (!thinkingOpen) {
          thinkingOpen = true;
          emit({ type: 'thinking.start' });
        }
        emit({ type: 'thinking.delta', text });
        return;
      }

      if (kind === 'agent_message_chunk') {
        const content = (update.content && typeof update.content === 'object' ? update.content : {}) as Record<string, unknown>;
        const text = content.type === 'text' ? String(content.text ?? '') : '';
        if (!text) return;
        closeThinking();
        accumulated += text;
        emit({ type: 'text.delta', text });
        return;
      }

      if (kind === 'tool_call') {
        closeThinking();
        const step = stepFromToolCall(update);
        seenTools.add(step.id);
        emit(step);
        const status = terminalStatus(String(update.status ?? ''));
        if (status) emit({ type: 'step.update', id: step.id, status, meta: snippet(toolOutputText(update) || String(update.status ?? '')) || 'Done' });
        return;
      }

      if (kind === 'tool_call_update') {
        closeThinking();
        const id = firstString(update.toolCallId, update.id, update.callId);
        if (!id) return;
        if (!seenTools.has(id) && (update.kind || update.title || update.rawInput)) {
          const step = stepFromToolCall({ ...update, toolCallId: id });
          seenTools.add(id);
          emit(step);
        }
        const status = terminalStatus(String(update.status ?? ''));
        if (!status) return;
        const out = toolOutputText(update);
        const meta = status === 'error' ? `Failed${out ? ` · ${snippet(out)}` : ''}` : out ? snippet(out) : status === 'done' ? 'Done' : 'Denied';
        emit({ type: 'step.update', id, status, meta });
      }
    };

    const init = (await acp.request(
      'initialize',
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'litebuddy', version: VERSION },
      },
      60000
    )) as {
      agentCapabilities?: { loadSession?: boolean };
    };

    const cwd = process.cwd();
    const loadSession = init?.agentCapabilities?.loadSession === true;
    let loaded = false;
    if (args.round > 0 && sessionId && loadSession) {
      try {
        await acp.request('session/load', { sessionId, cwd, mcpServers: mcpConfig.servers }, 120000);
        loaded = true;
        childSessionId = sessionId;
        emit({ type: 'session.init', sessionId });
      } catch (err) {
        process.stderr.write(`[acp-bridge] session/load failed, starting a fresh session: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }
    if (!loaded) {
      const created = (await acp.request('session/new', { cwd, mcpServers: mcpConfig.servers }, 120000)) as { sessionId?: unknown };
      const nativeId = typeof created?.sessionId === 'string' ? created.sessionId : '';
      if (!nativeId) throw new Error('ACP agent did not return a sessionId from session/new');
      sessionId = nativeId;
      childSessionId = nativeId;
      emit({ type: 'session.init', sessionId: nativeId });
    }

    if (args.model) {
      try {
        await acp.request('session/set_model', { sessionId, modelId: args.model }, 10000);
      } catch (err) {
        process.stderr.write(`[acp-bridge] could not select model ${args.model}: ${err instanceof Error ? err.message : String(err)}\n`);
      }
    }

    const basePrompt = payload.systemPrompt ? `${payload.systemPrompt}\n\n---\n\n${payload.text}` : payload.text;
    const prompt =
      !loaded && args.round > 0 && payload.history?.length ? withHistory(payload.history, basePrompt) : basePrompt;

    acceptingUpdates = true;
    const res = (await acp.request(
      'session/prompt',
      {
        sessionId,
        prompt: [{ type: 'text', text: prompt }],
      },
      // Prompt can legitimately run for a long time; no timeout
      undefined
    )) as { stopReason?: string };
    const stopReason = String(res?.stopReason ?? 'end_turn');
    const ok = stopReason === 'end_turn' || stopReason === 'max_tokens' || stopReason === 'max_turn_requests';
    if (ok) {
      finish(true);
    } else {
      finish(false, stopReason === 'cancelled' ? 'Cancelled' : `Agent stopped: ${stopReason}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const detail = client?.stderrTail();
    finish(false, detail && !message.includes(detail) ? `${message}${detail ? `\n${detail}` : ''}` : message);
    activeAbort?.();
  } finally {
    if (client) await client.close();
  }
}
