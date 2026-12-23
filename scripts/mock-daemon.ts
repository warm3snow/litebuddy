import { startServer, type ClientSocket } from '../daemon/src/server';
import type { Artifact, ClientMsg, Config, DreamSummary, MemoryCategory, MemoryEntry, ProviderDetect, SessionSummary } from '../daemon/src/protocol';

const token = 'mocktoken';
const providers: ProviderDetect[] = [
  { id: 'codebuddy', displayName: 'CodeBuddy', installed: true, version: '2.37.0', path: '/usr/local/bin/codebuddy', loggedIn: true, models: ['deepseek-v4.1-flash', 'deepseek-v4-pro', 'glm-5.3'] },
  { id: 'claude', displayName: 'Claude Code', installed: true, version: '2.1.356', path: '/usr/local/bin/claude', loggedIn: true, models: ['sonnet', 'opus', 'fable', 'haiku'] },
];

let config: Config = {
  appearance: 'system',
  defaultProvider: 'codebuddy',
  hotkey: 'Alt+Shift+Space',
  screenshotHotkey: 'Alt+Shift+S',
  fileHotkey: 'Alt+Shift+F',
  newChatHotkey: 'Alt+Shift+N',
  sessionsHotkey: 'Alt+Shift+L',
};
const sessions: SessionSummary[] = [];
const sessionMessages = new Map<string, Array<{ role: 'user' | 'assistant'; content: string; createdAt: number }>>();
const sessionArtifacts = new Map<string, Artifact[]>();
function messagesFor(sid: string) {
  let list = sessionMessages.get(sid);
  if (!list) {
    list = [];
    sessionMessages.set(sid, list);
  }
  return list;
}
let memorySoul = '# LiteBuddy\n\n我是 LiteBuddy，先理解目标，再直接动手把事情做完。\n';
let memoryEntries: MemoryEntry[] = [];
let pendingDecisions: Array<{ topic: string; category: MemoryCategory; decision: string }> = [];
let lastDream: DreamSummary | null = null;
const pending = new Map<string, (action: 'allow' | 'deny') => void>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function memoryState() {
  return {
    type: 'memory.state' as const,
    soul: memorySoul,
    entries: memoryEntries,
    lastDream,
    pendingDecisions: pendingDecisions.length,
  };
}

function addMemory(category: MemoryCategory, text: string): MemoryEntry | null {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean || memoryEntries.some((e) => e.text === clean)) return null;
  const entry: MemoryEntry = { id: `m-${Date.now()}-${memoryEntries.length}`, category, text: clean, date: '2026-12-23' };
  memoryEntries = [entry, ...memoryEntries];
  return entry;
}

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
      case 'session.delete': {
        const i = sessions.findIndex((s) => s.id === msg.id);
        if (i >= 0) sessions.splice(i, 1);
        sessionMessages.delete(msg.id);
        sessionArtifacts.delete(msg.id);
        srv.broadcast({ type: 'sessions.state', sessions });
        break;
      }
      case 'session.delete_all':
        sessions.length = 0;
        sessionMessages.clear();
        sessionArtifacts.clear();
        srv.broadcast({ type: 'sessions.state', sessions });
        break;
      case 'session.resume': {
        const s = sessions.find((x) => x.id === msg.id);
        if (!s) {
          srv.send(ws, { type: 'error', code: 'session_not_found', message: '会话不存在' });
        } else {
          srv.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: s.running });
          srv.send(ws, {
            type: 'session.messages',
            sessionId: s.id,
            messages: messagesFor(s.id),
            artifacts: sessionArtifacts.get(s.id) || [],
          });
        }
        break;
      }
      case 'memory.get':
        srv.send(ws, memoryState());
        break;
      case 'memory.update': {
        const i = memoryEntries.findIndex((e) => e.id === msg.id);
        if (i >= 0) {
          memoryEntries[i] = {
            ...memoryEntries[i],
            ...(msg.category ? { category: msg.category } : {}),
            ...(msg.text ? { text: msg.text.trim() } : {}),
          };
          srv.broadcast(memoryState());
        } else {
          srv.send(ws, { type: 'error', code: 'memory_failed', message: '记忆不存在' });
        }
        break;
      }
      case 'memory.delete':
        memoryEntries = memoryEntries.filter((e) => e.id !== msg.id);
        srv.broadcast(memoryState());
        break;
      case 'memory.soul.set':
        memorySoul = msg.text.trim();
        srv.broadcast(memoryState());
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

function finish(ws: ClientSocket, sid: string, steps: number, ok = true, assistantContent = '') {
  const artifacts = sessionArtifacts.get(sid) || [];
  if (artifacts.length) srv.broadcast({ type: 'artifacts', sessionId: sid, items: artifacts });
  srv.broadcast({ type: 'run.end', sessionId: sid, ok, durationMs: 1200, steps });
  if (assistantContent) messagesFor(sid).push({ role: 'assistant', content: assistantContent, createdAt: Date.now() });
  const s = sessions.find((x) => x.id === sid);
  srv.broadcast({ type: 'notify', kind: 'done', sessionId: sid, taskTitle: s?.title || '', title: '任务完成', body: `已完成 ${steps} 个步骤` });
  if (s) s.running = false;
  srv.send(ws, { type: 'sessions.state', sessions });
}

async function runChat(ws: ClientSocket, msg: Extract<ClientMsg, { type: 'chat.send' }>) {
  const sid = msg.sessionId ?? `s-${Date.now()}`;
  if (!msg.sessionId) {
    sessions.unshift({ id: sid, provider: msg.provider ?? 'codebuddy', title: msg.text.slice(0, 24) || '新对话', running: true, createdAt: Date.now() });
  }
  const provider = msg.provider ?? sessions.find((s) => s.id === sid)?.provider ?? 'codebuddy';
  messagesFor(sid).push({ role: 'user', content: msg.text, createdAt: Date.now() });
  if (/生成.*(文件|报告)|artifact/i.test(msg.text)) {
    const home = process.env.HOME || '/Users/demo';
    sessionArtifacts.set(sid, [
      { path: `${home}/.litebuddy/outputs/${sid}/季度报告.md`, name: '季度报告.md', kind: 'doc', size: 2048 },
      { path: `${home}/.litebuddy/outputs/${sid}/chart.png`, name: 'chart.png', kind: 'image', size: 4096 },
    ]);
  }
  srv.broadcast({ type: 'run.start', sessionId: sid, provider });

  if (/dream|沉淀/i.test(msg.text)) {
    srv.broadcast({ type: 'step.start', id: `dream-${sid}`, code: 'think', title: 'Dream 沉淀记忆', meta: 'dream', detail: `处理 ${pendingDecisions.length} 条决策` });
    await sleep(100);
    let added = 0;
    const seenTopics = new Set<string>();
    for (const d of pendingDecisions) {
      if (seenTopics.has(d.topic)) continue;
      seenTopics.add(d.topic);
      const entry = addMemory(d.category, d.decision);
      if (entry) added++;
    }
    const count = pendingDecisions.length;
    pendingDecisions = [];
    lastDream = {
      at: Date.now(),
      date: '2026-12-23',
      decisions: count,
      topics: seenTopics.size,
      added,
      updated: 0,
      unchanged: 0,
      skippedFull: 0,
      skippedOneOff: 0,
    };
    srv.broadcast(memoryState());
    srv.broadcast({ type: 'step.update', id: `dream-${sid}`, status: 'done', meta: `新增 ${added} 条` });
    srv.broadcast({ type: 'text.done', html: `<p>Dream 完成：新增 ${added} 条记忆。</p>` });
    finish(ws, sid, 1, true, `<p>Dream 完成：新增 ${added} 条记忆。</p>`);
    return;
  }

  if (/决定|记住|用分段/.test(msg.text)) {
    const fact = msg.text.replace(/[，,]?\s*(就这样|已经)?决定.*$/, '').trim() || msg.text;
    srv.broadcast({ type: 'step.start', id: `m1-${sid}`, code: 'think', title: '记录用户决策', meta: 'decision_record', detail: fact });
    await sleep(100);
    pendingDecisions.push({ topic: `decision-${pendingDecisions.length + 1}`, category: 'preference', decision: fact });
    srv.broadcast(memoryState());
    srv.broadcast({ type: 'step.update', id: `m1-${sid}`, status: 'done', meta: '已写入决策日志' });
    srv.broadcast({ type: 'text.done', html: `<p>已记录这个决策：<strong>${fact}</strong>。今晚 03:00 的 Dream 会沉淀到长期记忆。</p>` });
    finish(ws, sid, 1, true, `<p>已记录这个决策：<strong>${fact}</strong>。今晚 03:00 的 Dream 会沉淀到长期记忆。</p>`);
    return;
  }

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
      taskTitle: request.title,
      title: '需要你确认一项高风险操作',
      body: `${request.title}\n${request.target}`,
    });
    const action = await new Promise<'allow' | 'deny'>((resolve) => pending.set(id, resolve));
    srv.broadcast({ type: 'approval.resolved', id, action });
    if (action === 'allow') {
      srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'done', meta: '已执行 · 释放 412 MB' });
      srv.broadcast({ type: 'text.done', html: '<p>已删除 <strong>~/Downloads</strong> 下的旧安装包，释放 412 MB。</p>' });
      finish(ws, sid, 1, true, '<p>已删除 <strong>~/Downloads</strong> 下的旧安装包，释放 412 MB。</p>');
    } else {
      srv.broadcast({ type: 'step.update', id: `s1-${sid}`, status: 'denied', meta: '已拒绝 · 未执行' });
      srv.broadcast({ type: 'text.done', html: '<p>好的，删除旧安装包这一步已跳过，没有删除任何文件。</p>' });
      finish(ws, sid, 1, true, '<p>好的，删除旧安装包这一步已跳过，没有删除任何文件。</p>');
    }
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
  finish(ws, sid, 2, true, '<p>已按你的要求处理完成。</p><ul><li>备忘录已写入 1 条待办</li></ul>');
}

process.stdout.write(`MOCK_WS=${srv.url}?token=${token}\n`);

const shutdown = () => {
  srv.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
