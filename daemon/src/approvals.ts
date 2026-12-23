import type { ApprovalRequest, ServerMsg } from './protocol';
import type { Notifier } from './notify';

export type ApprovalAction = 'allow' | 'deny' | 'timeout' | 'cancelled';

export interface ApprovalQueueOptions {
  timeoutMs?: number;
  notifier?: Notifier;
  broadcast?: (msg: ServerMsg) => void;
  onResolved?: (req: ApprovalRequest, action: ApprovalAction) => void;
  onUserDecision?: (req: ApprovalRequest, action: 'allow' | 'deny') => void;
}

interface Pending {
  req: ApprovalRequest;
  resolve: (action: ApprovalAction) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_TIMEOUT_MS = 600_000;

export class ApprovalQueue {
  private readonly pendingMap = new Map<string, Pending>();
  private readonly requestListeners: Array<(msg: ServerMsg) => void> = [];
  private readonly timeoutMs: number;

  constructor(private readonly opts: ApprovalQueueOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  onRequest(fn: (msg: ServerMsg) => void): void {
    this.requestListeners.push(fn);
  }

  ask(input: Omit<ApprovalRequest, 'id' | 'createdAt'>): Promise<ApprovalAction> {
    const id = crypto.randomUUID();
    const req: ApprovalRequest = { id, ...input, createdAt: Date.now() };
    return new Promise<ApprovalAction>((resolve) => {
      const entry: Pending = { req, resolve };
      if (this.timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.finish(id, 'timeout');
        }, this.timeoutMs);
      }
      this.pendingMap.set(id, entry);

      const msg: ServerMsg = { type: 'approval.request', ...req };
      this.opts.broadcast?.(msg);
      for (const fn of this.requestListeners) fn(msg);
      const isMemory = req.kind === 'memory';
      this.opts.notifier?.notify({
        kind: 'approval',
        sessionId: req.sessionId,
        approvalId: id,
        approvalKind: req.kind ?? 'risk',
        taskTitle: req.title,
        title: isMemory ? req.title || '需要你确认一条长期记忆' : '需要你确认一项高风险操作',
        body: isMemory ? [req.target, req.detail].filter(Boolean).join('\n') : [req.title, req.target].filter(Boolean).join('\n'),
      });
    });
  }

  respond(id: string, action: 'allow' | 'deny'): boolean {
    const entry = this.pendingMap.get(id);
    if (!entry) return false;
    try {
      this.opts.onUserDecision?.(entry.req, action);
    } catch {
      /* 决策记录失败不影响审批结果 */
    }
    this.finish(id, action);
    return true;
  }

  cancel(sessionId: string): void {
    for (const [id, entry] of [...this.pendingMap.entries()]) {
      if (entry.req.sessionId === sessionId) this.finish(id, 'cancelled');
    }
  }

  pending(): ApprovalRequest[] {
    return [...this.pendingMap.values()].map((p) => p.req);
  }

  private finish(id: string, action: ApprovalAction): void {
    const entry = this.pendingMap.get(id);
    if (!entry) return;
    this.pendingMap.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    this.opts.broadcast?.({ type: 'approval.resolved', id, action });
    if (action === 'timeout') {
      this.opts.notifier?.notify({
        kind: 'error',
        sessionId: entry.req.sessionId,
        approvalId: id,
        taskTitle: entry.req.title,
        title: entry.req.kind === 'memory' ? '记忆确认超时' : '高风险操作确认超时',
        body: entry.req.kind === 'memory' ? '超过 10 分钟未确认，未修改记忆。' : '超过 10 分钟未确认，已自动拒绝。',
      });
    }
    try {
      this.opts.onResolved?.(entry.req, action);
    } catch {
      /* ignore */
    }
    entry.resolve(action);
  }
}
