import type { AgentProvider } from './providers/types';
import { describeTool } from './describe';
import type { ApprovalQueue } from './approvals';
import type { PolicyGuard } from './policy';
import type { AuditEntry, ServerMsg } from './protocol';

export interface HookToolEvent {
  provider: string;
  event: string;
  tool?: string;
  input?: Record<string, unknown>;
  sessionId?: string;
  result?: unknown;
}

export interface HookServerOptions {
  token: string;
  guard: PolicyGuard;
  approvals: ApprovalQueue;
  audit: (entry: AuditEntry) => void;
  getProvider?: (id: string) => AgentProvider | undefined;
  onToolEvent?: (event: HookToolEvent) => void;
  broadcast?: (msg: ServerMsg) => void;
  port?: number;
}

export interface HookServerHandle {
  url: string;
  port: number;
  stop: () => void;
}

export interface NormalizedHookPayload {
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

    // 高风险：挂起等待用户确认（对话卡片或右上角提醒）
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
      action === 'timeout' ? '高风险操作确认超时，已自动拒绝' : action === 'cancelled' ? '用户取消了任务' : '用户拒绝了高风险操作';
    return { final: 'deny', reason };
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: opts.port ?? 0,
    async fetch(req) {
      const url = new URL(req.url);
      const token = req.headers.get('x-lb-token') ?? url.searchParams.get('token');
      if (token !== opts.token) return json({ error: 'unauthorized' }, 401);
      if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

      if (url.pathname.startsWith('/hook/')) {
        const providerId = decodeURIComponent(url.pathname.slice('/hook/'.length));
        const raw = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const payload = normalizeHookPayload(raw);
        const provider = opts.getProvider?.(providerId);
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
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const providerId = typeof body.provider === 'string' && body.provider ? body.provider : 'unknown';
        const sessionId = typeof body.sessionId === 'string' ? body.sessionId : undefined;
        const tool = typeof body.tool === 'string' ? body.tool : '';
        const input = body.input && typeof body.input === 'object' ? (body.input as Record<string, unknown>) : {};
        const { final, reason } = await judge(providerId, tool, input, sessionId);
        return json(final === 'allow' ? { allow: true } : { allow: false, reason });
      }

      if (url.pathname === '/live/frame') {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const kind = body.kind === 'screen' ? 'screen' : 'browser';
        const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
        const caption = typeof body.caption === 'string' ? body.caption : '';
        if (dataUrl) opts.broadcast?.({ type: 'live.frame', kind, dataUrl, caption });
        return json({ ok: true });
      }

      return json({ error: 'not_found' }, 404);
    },
  });

  const port = server.port ?? opts.port ?? 0;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    stop: () => server.stop(true),
  };
}
