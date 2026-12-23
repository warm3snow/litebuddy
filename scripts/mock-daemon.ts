import { startServer, type ClientSocket } from '../daemon/src/server';
import type { ClientMsg, Config, ProviderDetect, SessionSummary } from '../daemon/src/protocol';

const token = 'mocktoken';
const providers: ProviderDetect[] = [
  { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.37.0', path: '/usr/local/bin/codebuddy', loggedIn: true },
  { id: 'claude', displayName: 'Claude Code', installed: true, version: '2.1.356', path: '/usr/local/bin/claude', loggedIn: true },
];

let config: Config = { appearance: 'system', defaultProvider: 'codebuddy' };
const sessions: SessionSummary[] = [];
const pending = new Map<string, (action: 'allow' | 'deny') => void>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const srv = startServer({
  token,
  providers: () => providers,
  handle(ws, msg: ClientMsg) {
    switch (msg.type) {
      case 'providers.list':
        srv.send(ws, { type: 'providers.state', providers });
        break;
      case 'session.list':
        srv.send(ws, { type: 'sessions.state', sessions });
        break;
      case 'config.get':
        srv.send(ws, { type: 'config.state', config });
        break;
      case 'config.set':
        config = { ...config, ...msg.patch };
        srv.broadcast({ type: 'config.state', config });
        break;
      case 'approval.respond': {
        const fn = pending.get(msg.id);
        if (fn) {
          pending.delete(msg.id);
          fn(msg.action);
        }
        break;
      }
      case 'chat.send':
        void runChat(ws, msg);
        break;
      default:
        break;
    }
  },
});

function finish(ws: ClientSocket, sid: string, steps: number, ok = true) {
  srv.broadcast({ type: 'run.end', sessionId: sid, ok, durationMs: 1200, steps });
  srv.broadcast({ type: 'notify', kind: 'done', sessionId: sid, title: '任务完成', body: `已完成 ${steps} 个步骤` });
  const s = sessions.find((x) => x.id === sid);
  if (s) s.running = false;
  srv.send(ws, { type: 'sessions.state', sessions });
}

async function runChat(ws: ClientSocket, msg: Extract<ClientMsg, { type: 'chat.send' }>) {
  const sid = msg.sessionId ?? `s-${Date.now()}`;
  if (!msg.sessionId) {
    sessions.unshift({ id: sid, provider: msg.provider ?? 'codebuddy', title: msg.text.slice(0, 24) || '新对话', running: true, createdAt: Date.now() });
  }
  const provider = msg.provider ?? sessions.find((s) => s.id === sid)?.provider ?? 'codebuddy';
  srv.broadcast({ type: 'run.start', sessionId: sid, provider });

  if (/删除/.test(msg.text)) {
    srv.broadcast({ type: 'step.start', id: `s1-${sid}`, code: 'sh', title: '执行终端命令', meta: 'Bash', detail: 'rm -rf ~/Downloads/old.dmg' });
    await sleep(120);
    srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'waiting', meta: '等待确认' });
    const id = `ap-${Date.now()}`;
    const request = {
      type: 'approval.request' as const,
      id,
      sessionId: sid,
      provider,
      tool: 'Bash',
      title: '执行终端命令',
      target: 'rm -rf ~/Downloads/old.dmg',
      detail: '将删除 ~/.litebuddy 之外的旧安装包',
      createdAt: Date.now(),
    };
    srv.broadcast(request);
    srv.broadcast({
      type: 'notify',
      kind: 'approval',
      sessionId: sid,
      approvalId: id,
      title: '需要你确认一项高风险操作',
      body: `${request.title}\n${request.target}`,
    });
    const action = await new Promise<'allow' | 'deny'>((resolve) => pending.set(id, resolve));
    srv.broadcast({ type: 'approval.resolved', id, action });
    if (action === 'allow') {
      srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'done', meta: '已执行 · 释放 412 MB' });
      srv.broadcast({ type: 'text.done', html: '<p>已删除 <strong>~/Downloads</strong> 下的旧安装包，释放 412 MB。</p>' });
    } else {
      srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'denied', meta: '已拒绝 · 未执行' });
      srv.broadcast({ type: 'text.done', html: '<p>好的，删除旧安装包这一步已跳过，没有删除任何文件。</p>' });
    }
    finish(ws, sid, 1);
    return;
  }

  srv.broadcast({ type: 'step.start', id: `s1-${sid}`, code: 'fs', title: '读取文件', meta: 'Read', detail: '/tmp/x' });
  await sleep(120);
  srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'done', meta: 'ok' });
  srv.broadcast({ type: 'step.start', id: `s2-${sid}`, code: 'cpu', title: '打开备忘录并新建待办', meta: 'computer_use' });
  await sleep(120);
  srv.broadcast({
    type: 'live.frame',
    kind: 'browser',
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    caption: 'notes.app/今天待办',
  });
  srv.broadcast({ type: 'step.update', id: `s2-${sid}`, status: 'done', meta: '完成' });
  await sleep(100);
  srv.broadcast({ type: 'text.done', html: '<p>已按你的要求处理完成。</p><ul><li>备忘录已写入 1 条待办</li></ul>' });
  finish(ws, sid, 2);
}

process.stdout.write(`MOCK_WS=${srv.url}?token=${token}\n`);

const shutdown = () => {
  srv.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
