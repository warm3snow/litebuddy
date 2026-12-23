import { describe, expect, test } from 'bun:test';
import { ApprovalQueue } from '../src/approvals';
import { Notifier } from '../src/notify';
import type { ServerMsg } from '../src/protocol';

function setup(opts: { timeoutMs?: number } = {}) {
  const msgs: ServerMsg[] = [];
  const notes: ServerMsg[] = [];
  const notifier = new Notifier((m) => notes.push(m));
  const queue = new ApprovalQueue({ timeoutMs: opts.timeoutMs ?? 500, notifier, broadcast: (m) => msgs.push(m) });
  return { msgs, notes, notifier, queue };
}

describe('ApprovalQueue', () => {
  test('confirm 推送 approval.request 与 notify，respond(allow) 返回 allow', async () => {
    const { msgs, notes, queue } = setup();
    const p = queue.ask({
      sessionId: 's1',
      provider: 'codebuddy',
      tool: 'Bash',
      title: '执行终端命令',
      target: 'rm -rf ~/Downloads/old.dmg',
      detail: '将删除含高风险',
    });
    const req = msgs.find((m) => m.type === 'approval.request');
    expect(req).toMatchObject({ type: 'approval.request', tool: 'Bash', sessionId: 's1' });
    expect(notes[0]).toMatchObject({ type: 'notify', kind: 'approval', approvalId: expect.any(String) });
    if (!req || req.type !== 'approval.request') throw new Error('no request');
    expect(queue.pending()).toHaveLength(1);
    queue.respond(req.id, 'allow');
    expect(await p).toBe('allow');
    expect(queue.pending()).toHaveLength(0);
    expect(msgs.some((m) => m.type === 'approval.resolved' && m.action === 'allow')).toBe(true);
  });

  test('respond(deny) 返回 deny 并广播 resolved', async () => {
    const { msgs, queue } = setup();
    const p = queue.ask({ sessionId: 's1', provider: 'claude', tool: 'Bash', title: 't', target: 'x' });
    const req = msgs.find((m) => m.type === 'approval.request');
    if (!req || req.type !== 'approval.request') throw new Error('no request');
    queue.respond(req.id, 'deny');
    expect(await p).toBe('deny');
    expect(msgs.some((m) => m.type === 'approval.resolved' && m.action === 'deny')).toBe(true);
  });

  test('超时自动拒绝并通知', async () => {
    const { msgs, notes, queue } = setup({ timeoutMs: 20 });
    const action = await queue.ask({ sessionId: 's1', provider: 'codex', tool: 'Bash', title: 't', target: 'x' });
    expect(action).toBe('timeout');
    expect(msgs.some((m) => m.type === 'approval.resolved' && m.action === 'timeout')).toBe(true);
    expect(notes.some((n) => n.type === 'notify' && n.kind === 'error')).toBe(true);
    expect(queue.pending()).toHaveLength(0);
  });

  test('cancel(sessionId) 清理该会话挂起项', async () => {
    const { msgs, queue } = setup();
    const p1 = queue.ask({ sessionId: 's1', provider: 'codebuddy', tool: 'Bash', title: 't', target: 'x' });
    const p2 = queue.ask({ sessionId: 's2', provider: 'codebuddy', tool: 'Bash', title: 't', target: 'y' });
    queue.cancel('s1');
    expect(await p1).toBe('cancelled');
    expect(queue.pending()).toHaveLength(1);
    const req2 = msgs.filter((m) => m.type === 'approval.request')[1];
    if (!req2 || req2.type !== 'approval.request') throw new Error('no request');
    queue.respond(req2.id, 'allow');
    expect(await p2).toBe('allow');
  });

  test('onRequest 监听器收到 approval.request（兼容旧用法）', async () => {
    const { queue } = setup();
    const pushed: ServerMsg[] = [];
    queue.onRequest((m) => pushed.push(m));
    const p = queue.ask({ sessionId: 's1', provider: 'codebuddy', tool: 'Bash', title: 't', target: 'x' });
    expect(pushed[0]).toMatchObject({ type: 'approval.request', tool: 'Bash' });
    if (pushed[0].type === 'approval.request') queue.respond(pushed[0].id, 'allow');
    expect(await p).toBe('allow');
  });

  test('onUserDecision 只在用户 respond 时触发（超时/取消不触发）', async () => {
    const seen: Array<{ tool: string; action: string }> = [];
    const notifier = new Notifier();
    const queue = new ApprovalQueue({
      timeoutMs: 5000,
      notifier,
      onUserDecision: (req, action) => seen.push({ tool: req.tool, action }),
    });
    const p = queue.ask({ sessionId: 's1', provider: 'codebuddy', tool: 'Bash', title: 't', target: 'x' });
    const pushed: ServerMsg[] = [];
    queue.onRequest((m) => pushed.push(m));
    // 重新获取 id：request 已在 ask 内广播；直接用 pending
    const id = queue.pending()[0].id;
    queue.respond(id, 'deny');
    expect(await p).toBe('deny');
    expect(seen).toEqual([{ tool: 'Bash', action: 'deny' }]);

    const p2 = queue.ask({ sessionId: 's1', provider: 'claude', tool: 'Write', title: 't', target: 'x' });
    queue.cancel('s1');
    expect(await p2).toBe('cancelled');
    expect(seen).toHaveLength(1);
    expect(pushed.length).toBeGreaterThanOrEqual(1);
  });
});
