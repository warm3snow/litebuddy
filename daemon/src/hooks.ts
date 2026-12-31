import type { AgentProvider } from './providers/types';
import { safeEqual } from './auth';
import { describeTool } from './describe';
import type { ApprovalQueue } from './approvals';
import type { PolicyGuard } from './policy';
import type { MemoryStore } from './memory';
import { MEMORY_CATEGORY_LABELS } from './memory';
import type { DecisionLog } from './decisions';
import type { AuditEntry, MemoryCategory, ServerMsg } from './protocol';

interface HookToolEvent {
  provider: string;
  event: string;
  tool?: string;
  input?: Record<string, unknown>;
  sessionId?: string;
  result?: unknown;
}

interface HookServerOptions {
  token: string;
  guard: PolicyGuard;
  approvals: ApprovalQueue;
  audit: (entry: AuditEntry) => void;
  getProvider?: (id: string) => AgentProvider | undefined;
  memory?: MemoryStore;
  decisions?: DecisionLog;
  memoryState?: () => Extract<ServerMsg, { type: 'memory.state' }>;
  onToolEvent?: (event: HookToolEvent) => void;
  browserTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  broadcast?: (msg: ServerMsg) => void;
  port?: number;
}

interface HookServerHandle {
  url: string;
  port: number;
  stop: () => void;
}

interface NormalizedHookPayload {
  event?: string;
  tool?: string;
  input: Record<string, unknown>;
  sessionId?: string;
  cwd?: string;
  result?: unknown;
}

const APPROVAL_EVENTS = new Set(['PreToolUse', 'PermissionRequest', 'BeforeTool', 'pre_tool_use', 'permission_request', 'before_tool']);

export function normalizeHookPayload(raw: Record<string, unknown>): NormalizedHookPayload {
  const event = raw.hook_event_name ?? raw.hookEventName ?? raw.event ?? raw.type;
  const tool = raw.tool_name ?? raw.toolName ?? raw.tool ?? raw.name;
  const input = raw.tool_input ?? raw.toolInput ?? raw.input ?? raw.args;
  const sessionId = raw.session_id ?? raw.sessionId ?? raw.thread_id;
  const cwd = raw.cwd ?? raw.working_directory;
  const result = raw.tool_response ?? raw.toolResponse ?? raw.result;
  return {
    event: typeof event === 'string' ? event : undefined,
    tool: typeof tool === 'string' ? tool : undefined,
    input: input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {},
    sessionId: typeof sessionId === 'string' ? sessionId : undefined,
    cwd: typeof cwd === 'string' ? cwd : undefined,
    result,
  };
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

class PayloadTooLarge extends Error {}

/** Parse a JSON object body with a hard byte limit (rejects oversized chunked uploads too). */
async function readJsonBody(req: Request, maxBytes = 1_000_000): Promise<Record<string, unknown>> {
  const declared = Number(req.headers.get('content-length') || 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new PayloadTooLarge();
  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new PayloadTooLarge();
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function defaultEncode(decision: 'allow' | 'deny', reason: string): Record<string, unknown> {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision,
      permissionDecisionReason: reason,
    },
  };
}

export function startHookServer(opts: HookServerOptions): HookServerHandle {
  async function judge(
    providerId: string,
    tool: string,
    input: Record<string, unknown>,
    sessionId: string | undefined
  ): Promise<{ final: 'allow' | 'deny'; reason: string }> {
    const decision = opts.guard.decide({ provider: providerId, tool, input, sessionId });
    const base = { ts: Date.now(), sessionId, provider: providerId, tool, summary: decision.summary };

    if (decision.decision === 'allow') {
      opts.audit({ ...base, decision: 'allow', source: 'auto' });
      return { final: 'allow', reason: '' };
    }
    if (decision.decision === 'deny') {
      opts.audit({ ...base, decision: 'deny', source: 'hard-rule' });
      return { final: 'deny', reason: decision.reason };
    }

    // High risk: suspend and wait for user confirmation (chat card or top-right notification)
    const desc = describeTool(tool, input);
    const action = await opts.approvals.ask({
      sessionId: sessionId ?? 'unknown',
      provider: providerId,
      tool,
      title: desc.title,
      target: desc.target || desc.label,
      detail: decision.reason,
    });
    if (action === 'allow') {
      opts.audit({ ...base, decision: 'allow', source: 'high-risk-user' });
      return { final: 'allow', reason: '' };
    }
    const source = action === 'timeout' ? 'high-risk-timeout' : action === 'cancelled' ? 'high-risk-cancelled' : 'high-risk-user';
    opts.audit({ ...base, decision: 'deny', source });
    const reason =
      action === 'timeout' ? 'High-risk confirmation timed out; automatically denied' : action === 'cancelled' ? 'User cancelled the task' : 'User denied the high-risk action';
    return { final: 'deny', reason };
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port ?? 0,
    async fetch(req) {
      try {
      const url = new URL(req.url);
      const token = req.headers.get('x-lb-token') ?? '';
      if (!token || !safeEqual(token, opts.token)) return json({ error: 'unauthorized' }, 401);
      if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

      if (url.pathname.startsWith('/hook/')) {
        const providerId = decodeURIComponent(url.pathname.slice('/hook/'.length));
        const raw = await readJsonBody(req);
        const payload = normalizeHookPayload(raw);
        const sessionHeader = req.headers.get('x-lb-session')?.trim();
        if (sessionHeader) payload.sessionId = sessionHeader;
        const provider = opts.getProvider?.(providerId);
        if (opts.getProvider && !provider) return json({ error: 'unknown_provider' }, 404);
        const eventName = payload.event ?? '';

        if (APPROVAL_EVENTS.has(eventName)) {
          const tool = payload.tool ?? 'unknown';
          const { final, reason } = await judge(providerId, tool, payload.input, payload.sessionId);
          const body = provider ? provider.encodeHookDecision(final, reason) : defaultEncode(final, reason);
          return json(body);
        }

        opts.onToolEvent?.({
          provider: providerId,
          event: eventName,
          tool: payload.tool,
          input: payload.input,
          sessionId: payload.sessionId,
          result: payload.result,
        });
        return json({});
      }

      if (url.pathname === '/mcp/authorize') {
        const body = await readJsonBody(req);
        const providerId = typeof body.provider === 'string' && body.provider ? body.provider : 'unknown';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
        const tool = typeof body.tool === 'string' ? body.tool : '';
        const input = body.input && typeof body.input === 'object' ? (body.input as Record<string, unknown>) : {};
        const { final, reason } = await judge(providerId, tool, input, sessionId);
        return json(final === 'allow' ? { allow: true } : { allow: false, reason });
      }

      if (url.pathname === '/memory/propose') {
        if (!opts.memory) return json({ ok: false, reason: 'Memory system is not enabled' }, 503);
        const mem = opts.memory;
        const body = await readJsonBody(req);
        const providerId = typeof body.provider === 'string' && body.provider ? body.provider : 'unknown';
        const sessionId = typeof body.sessionId === 'string' && body.sessionId ? body.sessionId : 'unknown';
        const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
        const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 300) : '';

        type Plan =
          | { kind: 'update'; id: string; category: MemoryCategory; text: string; oldText: string }
          | { kind: 'forget'; id: string; oldText: string }
          | { kind: 'set_soul'; text: string };

        let plan: Plan;
        let title = '';
        let target = '';
        let detail = '';
        try {
          if (action === 'add') {
            return json({ ok: false, reason: 'To add memory, use decision_record to record user decisions in conversation and let the 03:00 Dream distill them' }, 400);
          } else if (action === 'update') {
            const existing = mem.resolve(body.id, body.text);
            if (!existing) throw new Error('Memory to update not found; provide a valid id');
            const category = body.category !== undefined ? mem.normalizeCategory(body.category) : existing.category;
            const text = body.text !== undefined ? mem.normalizeText(body.text) : existing.text;
            mem.checkAdd(text, existing.id);
            plan = { kind: 'update', id: existing.id, category, text, oldText: existing.text };
            title = 'Update long-term memory';
            target = `[${MEMORY_CATEGORY_LABELS[category]}] ${text}`;
            detail = `Previous: ${existing.text}${reason ? `\nReason: ${reason}` : ''}`;
          } else if (action === 'forget' || action === 'delete') {
            const existing = mem.resolve(body.id, body.text);
            if (!existing) throw new Error('Memory to forget not found; provide a valid id or text');
            plan = { kind: 'forget', id: existing.id, oldText: existing.text };
            title = 'Forget a long-term memory';
            target = existing.text;
            detail = reason ? `Reason: ${reason}` : 'Removed from ~/.litebuddy/MEMORY.md after confirmation';
          } else if (action === 'set_soul' || action === 'soul') {
            const text = String(body.text ?? '').trim();
            if (!text) throw new Error('SOUL content is required');
            if (text.length > 12000) throw new Error('SOUL content is too long (max 12000 chars)');
            plan = { kind: 'set_soul', text };
            title = 'Update working principles (SOUL.md)';
            target = text.length > 400 ? text.slice(0, 400) + '…' : text;
            detail = reason ? `Reason: ${reason}` : 'Replaces ~/.litebuddy/SOUL.md after confirmation';
          } else {
            return json({ ok: false, reason: 'action must be add / update / forget / set_soul' }, 400);
          }
        } catch (err) {
          return json({ ok: false, reason: err instanceof Error ? err.message : String(err) }, 400);
        }

        const decision = await opts.approvals.ask({
          kind: 'memory',
          sessionId,
          provider: providerId,
          tool: 'memory_propose',
          title,
          target,
          detail,
        });
        if (decision !== 'allow') {
          const why =
            decision === 'timeout'
              ? 'Confirmation timed out; long-term memory was not modified'
              : decision === 'cancelled'
                ? 'Task cancelled; long-term memory was not modified'
                : 'User did not approve; long-term memory was not modified';
          return json({ ok: false, reason: why });
        }
        try {
          let entry;
          let removed;
          if (plan.kind === 'update') entry = mem.update(plan.id, { category: plan.category, text: plan.text });
          else if (plan.kind === 'forget') removed = mem.remove(plan.id);
          else mem.setSoul(plan.text);
          opts.broadcast?.(opts.memoryState?.() ?? { type: 'memory.state', ...mem.state() });
          return json({ ok: true, ...(entry ? { entry } : {}), ...(removed ? { removed } : {}) });
        } catch (err) {
          return json({ ok: false, reason: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (url.pathname === '/decision/record') {
        if (!opts.decisions) return json({ ok: false, reason: 'Decision log is not enabled' }, 503);
        const body = await readJsonBody(req);
        const providerId = typeof body.provider === 'string' && body.provider ? body.provider : 'unknown';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
        try {
          const record = opts.decisions.append({
            sessionId,
            provider: providerId,
            source: 'conversation',
            topic: String(body.topic ?? ''),
            category: String(body.category ?? ''),
            decision: String(body.decision ?? ''),
            context: typeof body.context === 'string' ? body.context : undefined,
          });
          if (opts.memoryState) opts.broadcast?.(opts.memoryState());
          else if (opts.memory) opts.broadcast?.({ type: 'memory.state', ...opts.memory.state() });
          return json({ ok: true, record: { id: record.id, ts: record.ts, topic: record.topic, category: record.category, decision: record.decision } });
        } catch (err) {
          return json({ ok: false, reason: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      if (url.pathname === '/live/frame') {
        const body = await readJsonBody(req, 8_000_000);
        const kind = body.kind === 'screen' ? 'screen' : 'browser';
        const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
        const caption = typeof body.caption === 'string' ? body.caption : '';
        if (dataUrl) opts.broadcast?.({ type: 'live.frame', kind, dataUrl, caption });
        return json({ ok: true });
      }

      if (url.pathname === '/browser/call') {
        if (!opts.browserTool) return json({ ok: false, reason: 'Browser tools are not enabled' }, 503);
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name : '';
        const args = body.args && typeof body.args === 'object' ? (body.args as Record<string, unknown>) : {};
        try {
          const result = await opts.browserTool(name, args);
          return json({ ok: true, result });
        } catch (err) {
          return json({ ok: false, reason: err instanceof Error ? err.message : String(err) }, 400);
        }
      }

      return json({ error: 'not_found' }, 404);
      } catch (err) {
        if (err instanceof PayloadTooLarge) return json({ error: 'payload_too_large' }, 413);
        return json({ error: 'bad_request', detail: err instanceof Error ? err.message : String(err) }, 400);
      }
    },
  });

  const port = server.port ?? opts.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    stop: () => server.stop(true),
  };
}
