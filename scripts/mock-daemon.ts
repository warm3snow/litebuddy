import { startServer, type ClientSocket } from '../daemon/src/server';
import { MAX_SESSION_QUEUE, type Artifact, type Attachment, type ClientMsg, type Config, type DreamSummary, type MemoryCategory, type MemoryEntry, type ProviderDetect, type QueueItem, type QueueMode, type RunTrace, type SessionSummary } from '../daemon/src/protocol';

const token = 'mocktoken';
const providers: ProviderDetect[] = [
  { id: 'codebuddy', displayName: 'CodeBuddy', description: 'CodeBuddy Code CLI', installed: true, version: '2.37.0', latestVersion: '2.38.0', updateAvailable: true, canUpdate: true, path: '/usr/local/bin/codebuddy', loggedIn: true, loginRequired: true, loginCommand: 'codebuddy', loginHint: 'Run codebuddy in a terminal and use /login.', models: ['deepseek-v4.1-flash', 'deepseek-v4-pro', 'glm-5.3'] },
  { id: 'claude', displayName: 'Claude Code', description: 'Claude Code CLI', installed: true, version: '2.1.356', path: '/usr/local/bin/claude', loggedIn: true, loginRequired: true, loginCommand: 'claude auth login', loginHint: 'Run claude auth login in a terminal.', models: ['sonnet', 'opus', 'fable', 'haiku'] },
  { id: 'codex', displayName: 'Codex', description: 'OpenAI Codex CLI', installed: true, version: '0.165.0', path: '/usr/local/bin/codex', loggedIn: true, loginRequired: true, loginCommand: 'codex login', models: ['gpt-6.1-sol', 'gpt-5.3-codex'] },
  { id: 'gemini', displayName: 'Gemini CLI', description: 'Google Gemini CLI', installed: true, version: '0.25.1', path: '/usr/local/bin/gemini', loggedIn: true, loginRequired: true, loginCommand: 'gemini', models: ['gemini-2.5-pro', 'gemini-2.5-flash'] },
  { id: 'opencode', displayName: 'OpenCode', description: 'OpenCode runtime', installed: true, version: '1.19.5', path: '/usr/local/bin/opencode', loginRequired: false, loginCommand: 'opencode auth login', models: ['anthropic/claude-sonnet-4', 'openai/gpt-5'] },
  { id: 'copilot', displayName: 'GitHub Copilot CLI', installed: true, version: '1.0.119', path: '/usr/local/bin/copilot', loggedIn: true },
  { id: 'cursor', displayName: 'Cursor CLI', installed: true, version: '2026.01.09', path: '/usr/local/bin/cursor-agent', loggedIn: true, models: ['auto', 'sonnet'] },
  { id: 'grok', displayName: 'Grok', installed: true, version: '1.4.2', path: '/usr/local/bin/grok', loggedIn: true },
  { id: 'kimi', displayName: 'Kimi Code', installed: true, version: '2.5.0', path: '/usr/local/bin/kimi', loggedIn: true },
  { id: 'qwen', displayName: 'Qwen Code', installed: true, version: '0.16.0', path: '/usr/local/bin/qwen', loggedIn: true },
  { id: 'droid', displayName: 'Droid (Factory)', description: 'Droid CLI runtime', installed: true, version: '0.236.0', path: '/usr/local/bin/droid', loggedIn: false, loginRequired: true, loginCommand: 'droid', loginHint: 'Run droid in a terminal to sign in.' },
  { id: 'goose', displayName: 'Goose', installed: true, version: '1.42.0', path: '/usr/local/bin/goose', loginRequired: false },
  { id: 'cline', displayName: 'Cline', description: 'Cline CLI', installed: false, latestVersion: '1.2.3', canDownload: true, loginRequired: false, loginCommand: 'cline' },
  { id: 'hermes', displayName: 'Hermes Agent', installed: false, loginRequired: true, loginCommand: 'hermes', loginHint: 'Run hermes in a terminal.' },
];

let config: Config = {
  appearance: 'system',
  defaultProvider: 'codebuddy',
  hotkey: 'Alt+Shift+Space',
  screenshotHotkey: 'Alt+Shift+S',
  fileHotkey: 'Alt+Shift+F',
  newChatHotkey: 'Alt+Shift+N',
  sessionsHotkey: 'Alt+Shift+L',
  artifactsHotkey: 'Alt+Shift+A',
};
const sessions: SessionSummary[] = [];
interface MockMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  trace?: RunTrace;
}
const sessionMessages = new Map<string, MockMessage[]>();
let nextMockMessageId = 1;
const sessionArtifacts = new Map<string, Artifact[]>();
function mergeSessionArtifacts(sid: string, items: Artifact[]) {
  if (!items.length) return;
  const seen = new Set<string>();
  const incoming: Artifact[] = [];
  for (const a of items) {
    if (!a || !a.path || seen.has(a.path)) continue;
    seen.add(a.path);
    incoming.push(a);
  }
  const existing = sessionArtifacts.get(sid) || [];
  sessionArtifacts.set(sid, [...incoming, ...existing.filter((a) => !seen.has(a.path))]);
}
function messagesFor(sid: string) {
  let list = sessionMessages.get(sid);
  if (!list) {
    list = [];
    sessionMessages.set(sid, list);
  }
  return list;
}

function pushMessage(sid: string, role: 'user' | 'assistant', content: string, trace?: RunTrace): number {
  const id = nextMockMessageId++;
  messagesFor(sid).push({ id, role, content, createdAt: Date.now(), ...(trace ? { trace } : {}) });
  if (role === 'user') srv.broadcast({ type: 'user.message', sessionId: sid, id, content });
  return id;
}
let memorySoul = '# LiteBuddy\n\nI am LiteBuddy: understand the goal first, then get things done.\n';
let memoryEntries: MemoryEntry[] = [];
let pendingDecisions: Array<{ topic: string; category: MemoryCategory; decision: string }> = [];
let lastDream: DreamSummary | null = null;
const pending = new Map<string, (action: 'allow' | 'deny') => void>();
const runningChats = new Map<string, { cancelled: boolean; acceptSteer?: (item: MockQueued) => void }>();
interface MockQueued {
  id: string;
  mode: QueueMode;
  text: string;
  createdAt: number;
  attachments?: Attachment[];
}
const sessionQueues = new Map<string, MockQueued[]>();
let mockUpdateChecks = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function queueItems(sid: string): QueueItem[] {
  return (sessionQueues.get(sid) ?? []).map((item) => ({
    id: item.id,
    mode: item.mode,
    text: item.text,
    createdAt: item.createdAt,
    ...(item.attachments?.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
  }));
}

function queueState(sid: string) {
  return { type: 'session.queue' as const, sessionId: sid, items: queueItems(sid), max: MAX_SESSION_QUEUE };
}

function broadcastQueue(sid: string) {
  srv.broadcast(queueState(sid));
}

function clearQueue(sid: string) {
  if (sessionQueues.delete(sid)) broadcastQueue(sid);
}

function removeQueued(sid: string, id: string): MockQueued | null {
  const list = sessionQueues.get(sid);
  if (!list) return null;
  const idx = list.findIndex((x) => x.id === id);
  if (idx < 0) return null;
  const [item] = list.splice(idx, 1);
  if (!list.length) sessionQueues.delete(sid);
  else sessionQueues.set(sid, list);
  broadcastQueue(sid);
  return item;
}

function deliverQueueHead(ws: ClientSocket, sid: string): boolean {
  const s = sessions.find((x) => x.id === sid);
  if (!s || s.running) return false;
  const list = sessionQueues.get(sid);
  if (!list?.length) return false;
  let idx = list.findIndex((item) => item.mode === 'steer');
  if (idx < 0) idx = 0;
  const [item] = list.splice(idx, 1);
  if (!list.length) sessionQueues.delete(sid);
  else sessionQueues.set(sid, list);
  broadcastQueue(sid);
  srv.broadcast({
    type: 'queue.delivered',
    sessionId: sid,
    id: item.id,
    mode: item.mode,
    text: item.text,
    ...(item.attachments?.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
    live: false,
  });
  void runChat(ws, { type: 'chat.send', sessionId: sid, text: item.text, attachments: item.attachments });
  return true;
}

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
      case 'update.check': {
        mockUpdateChecks++;
        const attempt = mockUpdateChecks;
        srv.broadcast({ type: 'update.state', status: 'checking', currentVersion: '0.1.8' });
        void (async () => {
          await sleep(80);
          if (attempt === 1) {
            srv.broadcast({ type: 'update.state', status: 'up_to_date', currentVersion: '0.1.8', latestVersion: '0.1.8' });
            return;
          }
          const base = { currentVersion: '0.1.8', latestVersion: '0.1.9', assetName: 'litebuddy-0.1.9-macos-x64.dmg', total: 100 };
          srv.broadcast({ type: 'update.state', status: 'downloading', ...base, progress: 0, downloaded: 0 });
          for (const [progress, downloaded] of [[35, 35], [72, 72], [100, 100]] as const) {
            await sleep(120);
            srv.broadcast({ type: 'update.state', status: 'downloading', ...base, progress, downloaded });
          }
          await sleep(120);
          srv.broadcast({
            type: 'update.state',
            status: 'ready',
            ...base,
            progress: 100,
            downloaded: 100,
            assetPath: '/tmp/litebuddy-0.1.9-macos-x64.dmg',
          });
        })();
        break;
      }
      case 'providers.list':
        srv.send(ws, { type: 'providers.state', providers });
        break;
      case 'providers.install': {
        const provider = providers.find((x) => x.id === msg.id);
        if (provider) {
          if (provider.installed) {
            provider.version = provider.latestVersion || provider.version;
            provider.updateAvailable = false;
            provider.canUpdate = false;
          } else if (provider.canDownload) {
            provider.installed = true;
            provider.version = provider.latestVersion || '1.0.0';
            provider.canDownload = false;
            if (provider.loginRequired !== false) provider.loggedIn = true;
          }
        }
        srv.send(ws, { type: 'providers.state', providers });
        srv.send(ws, { type: 'providers.action', action: 'install', id: msg.id, ok: Boolean(provider) });
        break;
      }
      case 'providers.refresh_login': {
        const provider = providers.find((x) => x.id === msg.id);
        if (provider) provider.loggedIn = true;
        srv.send(ws, { type: 'providers.state', providers });
        srv.send(ws, { type: 'providers.action', action: 'refresh_login', id: msg.id, ok: Boolean(provider) });
        break;
      }
      case 'session.list':
        srv.send(ws, { type: 'sessions.state', sessions });
        break;
      case 'session.delete': {
        const i = sessions.findIndex((s) => s.id === msg.id);
        if (i >= 0) sessions.splice(i, 1);
        sessionMessages.delete(msg.id);
        sessionArtifacts.delete(msg.id);
        sessionQueues.delete(msg.id);
        srv.broadcast(queueState(msg.id));
        srv.broadcast({ type: 'sessions.state', sessions });
        break;
      }
      case 'session.delete_all':
        sessions.length = 0;
        sessionMessages.clear();
        sessionArtifacts.clear();
        for (const id of [...sessionQueues.keys()]) srv.broadcast(queueState(id));
        sessionQueues.clear();
        srv.broadcast({ type: 'sessions.state', sessions });
        break;
      case 'session.queue.remove':
        removeQueued(msg.sessionId, msg.id);
        break;
      case 'session.clear': {
        const s = sessions.find((x) => x.id === msg.sessionId);
        if (!s) {
          srv.send(ws, { type: 'error', code: 'session_not_found', message: 'Session not found' });
          break;
        }
        if (s.running) {
          srv.send(ws, { type: 'error', code: 'clear_busy', message: 'Stop the running task before clearing.' });
          break;
        }
        sessionMessages.set(s.id, []);
        clearQueue(s.id);
        srv.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: false, runState: 'idle' });
        srv.send(ws, { type: 'session.messages', sessionId: s.id, messages: [], artifacts: sessionArtifacts.get(s.id) ?? [] });
        srv.broadcast({ type: 'sessions.state', sessions });
        break;
      }
      case 'session.resume': {
        const s = sessions.find((x) => x.id === msg.id);
        if (!s) {
          srv.send(ws, { type: 'error', code: 'session_not_found', message: 'Session not found' });
        } else {
          srv.send(ws, { type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: s.running, runState: s.running ? 'running' : 'idle' });
          srv.send(ws, {
            type: 'session.messages',
            sessionId: s.id,
            messages: messagesFor(s.id),
            artifacts: sessionArtifacts.get(s.id) ?? [],
          });
          srv.send(ws, queueState(s.id));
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
          srv.send(ws, { type: 'error', code: 'memory_failed', message: 'Memory not found' });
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
      case 'session.rewind': {
        const list = messagesFor(msg.sessionId);
        let seen = -1;
        let cut = -1;
        for (let i = 0; i < list.length; i++) {
          if (list[i].role !== 'user') continue;
          seen++;
          if (msg.messageId !== undefined ? list[i].id === msg.messageId : seen === msg.beforeUserIndex) {
            cut = i;
            break;
          }
        }
        if (cut < 0) {
          srv.send(ws, { type: 'error', code: 'rewind_failed', message: 'Message not found' });
          break;
        }
        list.splice(cut);
        srv.send(ws, { type: 'session.messages', sessionId: msg.sessionId, messages: list, artifacts: sessionArtifacts.get(msg.sessionId) ?? [] });
        break;
      }
      case 'run.cancel': {
        const control = runningChats.get(msg.sessionId);
        clearQueue(msg.sessionId);
        if (!control) break;
        control.cancelled = true;
        const s = sessions.find((x) => x.id === msg.sessionId);
        if (s) {
          s.running = false;
          pushMessage(s.id, 'assistant', 'Cancelled');
        }
        srv.broadcast({ type: 'step.update', sessionId: msg.sessionId, id: `slow-${msg.sessionId}`, status: 'error', meta: 'Cancelled' });
        srv.broadcast({ type: 'run.end', sessionId: msg.sessionId, ok: false, durationMs: 300, steps: 1, error: 'Cancelled' });
        if (s) {
          srv.broadcast({ type: 'session.state', sessionId: s.id, provider: s.provider, title: s.title, running: false, runState: 'idle' });
          srv.broadcast({ type: 'sessions.state', sessions });
        }
        break;
      }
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
      case 'chat.send': {
        const target = msg.sessionId ? sessions.find((x) => x.id === msg.sessionId) : null;
        if (target?.running) {
          if (!msg.mode) {
            srv.send(ws, { type: 'error', code: 'busy', message: 'This session is already running' });
            break;
          }
          const list = sessionQueues.get(target.id) ?? [];
          if (list.length >= MAX_SESSION_QUEUE) {
            srv.send(ws, { type: 'error', code: 'queue_full', message: `Queue is full (max ${MAX_SESSION_QUEUE} pending messages)` });
            break;
          }
          const item: MockQueued = {
            id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            mode: msg.mode,
            text: msg.text,
            createdAt: Date.now(),
            attachments: msg.attachments,
          };
          list.push(item);
          sessionQueues.set(target.id, list);
          broadcastQueue(target.id);
          if (msg.mode === 'steer') {
            const control = runningChats.get(target.id);
            if (control?.acceptSteer) {
              const removed = removeQueued(target.id, item.id);
              if (removed) control.acceptSteer(removed);
            }
          }
          break;
        }
        void runChat(ws, msg);
        break;
      }
      default:
        break;
    }
  },
});

function finish(ws: ClientSocket, sid: string, steps: number, ok = true, assistantContent = '', trace?: RunTrace, turnArtifacts: Artifact[] = []) {
  if (turnArtifacts.length) {
    mergeSessionArtifacts(sid, turnArtifacts);
    srv.broadcast({ type: 'artifacts', sessionId: sid, items: turnArtifacts });
  }
  srv.broadcast({ type: 'run.end', sessionId: sid, ok, durationMs: trace?.durationMs ?? 1200, steps });
  if (assistantContent) {
    pushMessage(sid, 'assistant', assistantContent, trace);
  }
  const s = sessions.find((x) => x.id === sid);
  srv.broadcast({ type: 'notify', kind: 'done', sessionId: sid, taskTitle: s?.title || '', title: 'Task complete', body: `Completed ${steps} steps`, ...(turnArtifacts.length ? { artifactCount: turnArtifacts.length } : {}) });
  if (s) s.running = false;
  srv.send(ws, { type: 'sessions.state', sessions });
  if (s) setTimeout(() => deliverQueueHead(ws, sid), 10);
}

async function runChat(ws: ClientSocket, msg: Extract<ClientMsg, { type: 'chat.send' }>) {
  const sid = msg.sessionId ?? `s-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  if (!msg.sessionId) {
    sessions.unshift({ id: sid, provider: msg.provider ?? 'codebuddy', title: msg.text.slice(0, 24) || 'New chat', running: true, createdAt: Date.now() });
  }
  const provider = msg.provider ?? sessions.find((s) => s.id === sid)?.provider ?? 'codebuddy';
  pushMessage(sid, 'user', msg.text);
  let turnArtifacts: Artifact[] = [];
  if (/generate.*(file|report)|artifact/i.test(msg.text)) {
    const home = process.env.HOME || '/Users/demo';
    turnArtifacts = [
      { path: `${home}/.litebuddy/outputs/${sid}/quarterly-report.md`, name: 'quarterly-report.md', kind: 'doc', size: 2048, mtimeMs: Date.now() - 120000 },
      { path: `${home}/.litebuddy/outputs/${sid}/chart.png`, name: 'chart.png', kind: 'image', size: 4096, mtimeMs: Date.now() - 120000 },
    ];
  }
  const sessionRow = sessions.find((x) => x.id === sid);
  if (sessionRow) {
    sessionRow.running = true;
    srv.broadcast({ type: 'session.state', sessionId: sid, provider: sessionRow.provider, title: sessionRow.title, running: true, runState: 'running' });
  }
  srv.broadcast({ type: 'run.start', sessionId: sid, provider });

  if (/slow task/i.test(msg.text)) {
    const control = { cancelled: false };
    runningChats.set(sid, control);
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `slow-${sid}`, code: 'think', title: 'Working on slow task', meta: 'slow', detail: 'Long running step' });
    const until = Date.now() + 15000;
    while (!control.cancelled && Date.now() < until) await sleep(20);
    runningChats.delete(sid);
    if (control.cancelled) return;
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `slow-${sid}`, status: 'done', meta: 'Done' });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Slow task finished.</p>' });
    finish(ws, sid, 1, true, '<p>Slow task finished.</p>');
    return;
  }

  if (/queue task/i.test(msg.text)) {
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `qt-${sid}`, code: 'think', title: 'Queue task running', meta: 'queue' });
    await sleep(800);
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `qt-${sid}`, status: 'done', meta: 'Done' });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Queued task finished.</p>' });
    finish(ws, sid, 1, true, '<p>Queued task finished.</p>');
    return;
  }

  if (/scroll stream/i.test(msg.text)) {
    const control = { cancelled: false };
    runningChats.set(sid, control);
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `scroll-${sid}`, code: 'think', title: 'Long streaming reply', meta: 'scroll' });
    srv.broadcast({ type: 'thinking.start', sessionId: sid });
    srv.broadcast({ type: 'thinking.delta', sessionId: sid, text: 'Streaming a long response for scroll behavior.' });
    await sleep(40);
    srv.broadcast({ type: 'thinking.end', sessionId: sid });
    for (let i = 1; i <= 40; i++) {
      if (control.cancelled) {
        runningChats.delete(sid);
        return;
      }
      srv.broadcast({ type: 'text.delta', sessionId: sid, text: `Line ${String(i).padStart(2, '0')} of the streaming response for scroll testing.\n\n` });
      await sleep(80);
    }
    runningChats.delete(sid);
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `scroll-${sid}`, status: 'done', meta: 'Done' });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Long stream finished.</p>' });
    finish(ws, sid, 1, true, '<p>Long stream finished.</p>');
    return;
  }

  if (/streaming task/i.test(msg.text)) {
    const control: { cancelled: boolean; acceptSteer?: (item: MockQueued) => void } = {
      cancelled: false,
      acceptSteer(item) {
        srv.broadcast({
          type: 'queue.delivered',
          sessionId: sid,
          id: item.id,
          mode: item.mode,
          text: item.text,
          ...(item.attachments?.length ? { attachments: item.attachments.map((a) => ({ kind: a.kind, name: a.name })) } : {}),
          live: true,
        });
      },
    };
    runningChats.set(sid, control);
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `stream-${sid}`, code: 'think', title: 'Streaming reply', meta: 'stream' });
    srv.broadcast({ type: 'thinking.start', sessionId: sid });
    srv.broadcast({ type: 'thinking.delta', sessionId: sid, text: 'Streaming across session switches.' });
    await sleep(60);
    if (control.cancelled) {
      runningChats.delete(sid);
      return;
    }
    srv.broadcast({ type: 'thinking.end', sessionId: sid });
    for (const piece of ['Live ', 'stream ', 'keeps ', 'going ', 'across ', 'switches ', 'while ', 'hidden ', 'and ', 'visible']) {
      srv.broadcast({ type: 'text.delta', sessionId: sid, text: piece });
      await sleep(400);
      if (control.cancelled) {
        runningChats.delete(sid);
        return;
      }
    }
    runningChats.delete(sid);
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `stream-${sid}`, status: 'done', meta: 'Done' });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Live stream keeps going across switches while hidden and visible</p>' });
    finish(ws, sid, 1, true, '<p>Live stream keeps going across switches while hidden and visible</p>');
    return;
  }

  if (/dream|distill/i.test(msg.text)) {
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `dream-${sid}`, code: 'think', title: 'Dream memory consolidation', meta: 'dream', detail: `Processing ${pendingDecisions.length} decisions` });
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
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `dream-${sid}`, status: 'done', meta: `Added ${added}` });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: `<p>Dream complete: added ${added} memories.</p>` });
    finish(ws, sid, 1, true, `<p>Dream complete: added ${added} memories.</p>`);
    return;
  }

  if (/decide|decision|remember|paragraph/i.test(msg.text)) {
    const fact = msg.text.replace(/[,.]?\s*(final decision|decided)\.?.*$/i, '').trim() || msg.text;
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `m1-${sid}`, code: 'think', title: 'Record user decision', meta: 'decision_record', detail: fact });
    await sleep(100);
    pendingDecisions.push({ topic: `decision-${pendingDecisions.length + 1}`, category: 'preference', decision: fact });
    srv.broadcast(memoryState());
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `m1-${sid}`, status: 'done', meta: 'Written to decision log' });
    srv.broadcast({ type: 'text.done', sessionId: sid, html: `<p>Recorded this decision: <strong>${fact}</strong>. Tonight's 03:00 Dream will distill it into long-term memory.</p>` });
    finish(ws, sid, 1, true, `<p>Recorded this decision: <strong>${fact}</strong>. Tonight's 03:00 Dream will distill it into long-term memory.</p>`);
    return;
  }

  if (/delete/i.test(msg.text)) {
    srv.broadcast({ type: 'step.start', sessionId: sid, id: `s1-${sid}`, code: 'sh', title: 'Run command', meta: 'Bash', detail: 'rm -rf ~/Downloads/old.dmg' });
    await sleep(120);
    srv.broadcast({ type: 'step.update', sessionId: sid, id: `s1-${sid}`, status: 'waiting', meta: 'Waiting for confirmation' });
    const id = `ap-${Date.now()}`;
    const request = {
      type: 'approval.request' as const,
      id,
      sessionId: sid,
      provider,
      tool: 'Bash',
      title: 'Run command',
      target: 'rm -rf ~/Downloads/old.dmg',
      detail: 'Will delete an old installer outside ~/.litebuddy',
      createdAt: Date.now(),
    };
    srv.broadcast(request);
    srv.broadcast({
      type: 'notify',
      kind: 'approval',
      sessionId: sid,
      approvalId: id,
      taskTitle: request.title,
      title: 'High-risk action needs your confirmation',
      body: `${request.title}\n${request.target}`,
    });
    const action = await new Promise<'allow' | 'deny'>((resolve) => pending.set(id, resolve));
    srv.broadcast({ type: 'approval.resolved', id, action });
    if (action === 'allow') {
      srv.broadcast({ type: 'step.update', sessionId: sid, id: `s1-${sid}`, status: 'done', meta: 'Executed · freed 412 MB' });
      srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Deleted the old installer in <strong>~/Downloads</strong>, freeing 412 MB.</p>' });
      finish(ws, sid, 1, true, '<p>Deleted the old installer in <strong>~/Downloads</strong>, freeing 412 MB.</p>');
    } else {
      srv.broadcast({ type: 'step.update', sessionId: sid, id: `s1-${sid}`, status: 'denied', meta: 'Denied · not executed' });
      srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Okay, skipped deleting the old installer; no files were removed.</p>' });
      finish(ws, sid, 1, true, '<p>Okay, skipped deleting the old installer; no files were removed.</p>');
    }
    return;
  }

  srv.broadcast({ type: 'thinking.start', sessionId: sid });
  srv.broadcast({ type: 'thinking.delta', sessionId: sid, text: 'Open Notes, then create a todo for today.' });
  await sleep(80);
  srv.broadcast({ type: 'thinking.end', sessionId: sid });
  srv.broadcast({ type: 'step.start', sessionId: sid, id: `s1-${sid}`, code: 'fs', title: 'Read file', meta: 'Read', detail: '/tmp/x' });
  await sleep(120);
  srv.broadcast({ type: 'step.update', sessionId: sid, id: `s1-${sid}`, status: 'done', meta: 'ok' });
  srv.broadcast({ type: 'step.start', sessionId: sid, id: `s2-${sid}`, code: 'cpu', title: 'Open Notes and create a todo', meta: 'computer_use' });
  await sleep(120);
  srv.broadcast({
    type: 'live.frame',
    kind: 'browser',
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    caption: 'notes.app/today-todo',
  });
  srv.broadcast({ type: 'step.update', sessionId: sid, id: `s2-${sid}`, status: 'done', meta: 'Done' });
  await sleep(100);
  srv.broadcast({ type: 'text.done', sessionId: sid, html: '<p>Done as requested.</p><ul><li>1 todo added to Notes</li></ul>' });
  const trace: RunTrace = {
    durationMs: 1200,
    ok: true,
    steps: [
      { kind: 'thinking', text: 'Open Notes, then create a todo for today.', status: 'done', durationMs: 80 },
      { kind: 'tool', id: `s1-${sid}`, code: 'fs', title: 'Read file', meta: 'ok', detail: '/tmp/x', status: 'done', durationMs: 120 },
      { kind: 'tool', id: `s2-${sid}`, code: 'cpu', title: 'Open Notes and create a todo', meta: 'Done', detail: '', status: 'done', durationMs: 120 },
    ],
  };
  finish(ws, sid, 2, true, '<p>Done as requested.</p><ul><li>1 todo added to Notes</li></ul>', trace, turnArtifacts);
}

process.stdout.write(`MOCK_WS=${srv.url}?token=${token}\n`);

const shutdown = () => {
  srv.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
