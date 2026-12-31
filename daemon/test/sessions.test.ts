import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '../src/sessions';
import { SessionStore } from '../src/session-store';
import { Workspace } from '../src/workspace';
import { Notifier } from '../src/notify';
import { ApprovalQueue } from '../src/approvals';
import { codebuddyProvider } from '../src/providers/codebuddy';
import type { AgentProvider, TurnContext } from '../src/providers/types';
import type { ServerMsg } from '../src/protocol';

const OK_SCRIPT = `
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: 'native-1' });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/tmp/x' } }] } });
out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok', is_error: false }] } });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE' });
`;

function makeFakeProvider(turns: TurnContext[], script: string, id = 'fake'): AgentProvider {
  return {
    id,
    displayName: id,
    capabilities: { streaming: true, partialMessages: false, images: false, resume: true, subagents: false, hooks: 'none' },
    async detect() {
      return { id: 'fake', displayName: 'Fake', installed: true };
    },
    buildTurn(t) {
      turns.push(t);
      return { cmd: [process.execPath, '-e', script], stdin: 'ignored' };
    },
    parseLine: (line) => codebuddyProvider.parseLine(line),
    resumeArg: (id) => ['--resume', id],
    sessionIdOf: (evs) => codebuddyProvider.sessionIdOf(evs),
    toolKind: (tool) => codebuddyProvider.toolKind(tool),
    hookSpec: () => codebuddyProvider.hookSpec(),
    encodeHookDecision: (d, r) => codebuddyProvider.encodeHookDecision(d, r),
  };
}

const prevHome = process.env.LITEBUDDY_HOME;
afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

function setup(
  script = OK_SCRIPT,
  opts: {
    timeoutMs?: number;
    memoryContext?: () => string;
    traceEnabled?: boolean;
    providerVersion?: (id: string) => string | undefined;
    liveSteer?: boolean;
  } = {}
) {
  const home = mkdtempSync(join(tmpdir(), 'lb-sess-'));
  process.env.LITEBUDDY_HOME = home;
  const msgs: ServerMsg[] = [];
  const notifier = new Notifier((m) => msgs.push(m));
  const approvals = new ApprovalQueue({ timeoutMs: opts.timeoutMs ?? 5000, notifier, broadcast: (m) => msgs.push(m) });
  const store = new SessionStore(':memory:');
  const workspace = new Workspace();
  workspace.ensure();
  const turns: TurnContext[] = [];
  const otherTurns: TurnContext[] = [];
  const liveScript = `
const readline = require('node:readline');
const out = (o) => console.log(JSON.stringify(o));
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'prompt') {
    out({ type: 'session', id: 'native-live' });
    out({ type: 'user', text: msg.message });
    out({ type: 'assistant', text: 'PART1' });
  } else if (msg.type === 'steer') {
    out({ type: 'user', text: msg.message });
    out({ type: 'assistant', text: 'PART2' });
    out({ type: 'result', ok: true });
    setTimeout(() => process.exit(0), 20);
  }
});
setTimeout(() => { out({ type: 'result', ok: true }); process.exit(0); }, 5000);
`;
  const baseProvider = makeFakeProvider(turns, script, 'fake');
  const provider: AgentProvider = opts.liveSteer
    ? {
        ...baseProvider,
        supportsLiveSteer: true,
        encodeLiveSteer: (text: string) => JSON.stringify({ type: 'steer', message: text }) + '\n',
        buildTurn(t) {
          turns.push(t);
          return {
            cmd: [process.execPath, '-e', liveScript],
            stdin: JSON.stringify({ type: 'prompt', message: t.text }) + '\n',
            keepStdinOpen: true,
            sessionId: 'native-live',
          };
        },
        parseLine(line: string) {
          const msg = JSON.parse(line) as { type?: string; id?: string; text?: string; ok?: boolean };
          if (msg.type === 'session') return [{ type: 'session.init' as const, sessionId: String(msg.id ?? '') }];
          if (msg.type === 'user') return [{ type: 'user.message' as const, text: String(msg.text ?? '') }];
          if (msg.type === 'assistant') return [{ type: 'text.done' as const, html: `<p>${String(msg.text ?? '')}</p>` }];
          if (msg.type === 'result') return [{ type: 'run.end' as const, ok: Boolean(msg.ok) }];
          return [];
        },
      }
    : baseProvider;
  const otherProviderScript = OK_SCRIPT.replace("session_id: 'native-1'", "session_id: 'native-2'");
  const otherProvider = makeFakeProvider(otherTurns, otherProviderScript, 'fake2');
  const manager = new SessionManager({
    providers: { get: (id) => (id === 'fake' ? provider : id === 'fake2' ? otherProvider : undefined) },
    approvals,
    notifier,
    store,
    workspace,
    broadcast: (m) => msgs.push(m),
    defaultProvider: () => 'fake',
    mcpConfigFor: () => join(home, 'mcp.json'),
    settingsFor: () => join(home, 'settings.json'),
    memoryContext: opts.memoryContext,
    traceEnabled: () => Boolean(opts.traceEnabled),
    providerVersion: opts.providerVersion,
  });
  return { home, msgs, store, workspace, turns, otherTurns, manager, notifier, approvals };
}

async function waitFor(cond: () => boolean, ms = 2000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
    await Bun.sleep(10);
  }
}

describe('SessionManager', () => {
  test('send forwards stream events, saves nativeSessionId, persists messages and notifies completion', async () => {
    const { msgs, store, manager } = setup();
    const sid = await manager.send({ text: 'hello', provider: 'fake' });
    expect(sid).toBeTruthy();
    const types = msgs.map((m) => m.type);
    expect(types).toContain('run.start');
    expect(types).toContain('step.start');
    expect(types).toContain('step.update');
    expect(types).toContain('text.done');
    expect(types).toContain('run.end');
    const end = msgs.find((m) => m.type === 'run.end');
    expect(end).toMatchObject({ ok: true, steps: 1 });
    expect(store.get(sid)?.nativeSessionId).toBe('native-1');
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant']);
    const assistant = store.messages(sid).find((m) => m.role === 'assistant');
    expect(assistant?.trace?.ok).toBe(true);
    expect(assistant?.trace?.durationMs).toBeGreaterThanOrEqual(0);
    expect(assistant?.trace?.steps).toHaveLength(1);
    expect(assistant?.trace?.steps[0]).toMatchObject({ kind: 'tool', id: 'tu1', status: 'done', code: 'fs' });
    expect(msgs.some((m) => m.type === 'notify' && m.kind === 'done' && m.title === 'Task complete')).toBe(true);
    expect(manager.isRunning(sid)).toBe(false);
  });

  test('persists thinking trace with duration alongside tool steps', async () => {
    const script = `
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: 'native-think' });
out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Let me check Notes first.' } } });
out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text' } } });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-note', name: 'Read', input: { file_path: '/tmp/notes' } }] } });
out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-note', content: 'ok', is_error: false }] } });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ALL DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'ALL DONE' });
`;
    const { manager, store } = setup(script);
    const sid = await manager.send({ text: 'think and read', provider: 'fake' });
    const assistant = store.messages(sid).find((m) => m.role === 'assistant');
    const steps = assistant?.trace?.steps ?? [];
    expect(steps.map((s) => s.kind)).toEqual(['thinking', 'tool']);
    expect(steps[0]).toMatchObject({ kind: 'thinking', text: 'Let me check Notes first.', status: 'done' });
    expect(steps[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(steps[1]).toMatchObject({ kind: 'tool', id: 'tu-note', status: 'done' });
    expect(steps[1].durationMs).toBeGreaterThanOrEqual(0);
    expect(assistant?.trace?.ok).toBe(true);
  });

  test('second round uses nativeSessionId as resume session id', async () => {
    const { manager, turns } = setup();
    const sid = await manager.send({ text: 'one', provider: 'fake' });
    await manager.send({ text: 'two', sessionId: sid, provider: 'fake' });
    expect(turns[0].round).toBe(0);
    expect(turns[0].sessionId).toBe(sid);
    expect(turns[1].round).toBe(1);
    expect(turns[1].sessionId).toBe('native-1');
  });

  test('switching provider mid-session keeps the same session, replays history and continues with the new agent', async () => {
    const { manager, store, turns, otherTurns } = setup();
    const sid = await manager.send({ text: 'first question', provider: 'fake', model: 'm1' });
    expect(store.get(sid)?.nativeSessionId).toBe('native-1');

    const same = await manager.send({ text: 'second question', sessionId: sid, provider: 'fake2', model: 'm2' });
    expect(same).toBe(sid);
    expect(store.list()).toHaveLength(1);
    expect(store.get(sid)?.provider).toBe('fake2');
    expect(store.get(sid)?.nativeSessionId).toBe('native-2');
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(turns).toHaveLength(1);
    expect(otherTurns).toHaveLength(1);
    expect(otherTurns[0].round).toBe(0);
    expect(otherTurns[0].sessionId).not.toBe('native-1');
    expect(otherTurns[0].model).toBe('m2');
    expect(otherTurns[0].text).toContain('first question');
    expect(otherTurns[0].text).toContain('second question');

    // Next round resumes the new agent's native session
    await manager.send({ text: 'third question', sessionId: sid, provider: 'fake2', model: 'm2' });
    expect(otherTurns).toHaveLength(2);
    expect(otherTurns[1].round).toBe(1);
    expect(otherTurns[1].sessionId).toBe('native-2');
    expect(otherTurns[1].model).toBe('m2');
  });

  test('attachments are copied to ~/.litebuddy/uploads/<sessionId>/ without touching originals', async () => {
    const { manager, turns, home } = setup();
    const src = join(home, 'source.txt');
    writeFileSync(src, 'hello');
    const sid = await manager.send({ text: 'look', provider: 'fake', attachments: [{ kind: 'file', path: src, name: 'source.txt' }] });
    const dest = join(home, 'uploads', sid, 'source.txt');
    expect(existsSync(dest)).toBe(true);
    expect(existsSync(src)).toBe(true);
    expect(turns[0].attachments[0].path).toBe(dest);
  });

  test('cancel kills the process and broadcasts run.end ok=false without completion notify', async () => {
    const { manager, msgs, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    manager.cancel(sid);
    const result = await pending;
    expect(result).toBe(sid);
    const end = msgs.find((m) => m.type === 'run.end');
    expect(end).toMatchObject({ ok: false });
    if (end && end.type === 'run.end') expect(end.error).toContain('Cancelled');
    expect(msgs.some((m) => m.type === 'notify' && m.kind === 'done')).toBe(false);
  });

  test('rewind drops later messages, resets native session and replays retained history on next send', async () => {
    const { manager, store, turns } = setup();
    const sid = await manager.send({ text: 'first question', provider: 'fake' });
    await manager.send({ text: 'second question', sessionId: sid });
    expect(store.rewindToUser(sid, 1)).toBe(true);
    expect(store.rewindToUser(sid, 9)).toBe(false);
    expect(store.get(sid)?.nativeSessionId).toBeNull();
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(store.messages(sid)[0].content).toBe('first question');
    await manager.send({ text: 'third question', sessionId: sid });
    expect(turns[2].round).toBe(0);
    expect(turns[2].sessionId).not.toBe(sid);
    expect(turns[2].text).toContain('first question');
    expect(turns[2].text).toContain('DONE');
    expect(turns[2].text).toContain('third question');
  });

  test('user.message broadcasts persisted ids and rewind resolves by messageId even with a stale index', async () => {
    const { manager, store, msgs } = setup();
    const sid = await manager.send({ text: 'first question', provider: 'fake' });
    await manager.send({ text: 'second question', sessionId: sid });
    const userEvents = msgs.filter((m): m is Extract<ServerMsg, { type: 'user.message' }> => m.type === 'user.message' && m.sessionId === sid);
    expect(userEvents.map((m) => m.content)).toEqual(['first question', 'second question']);
    expect(userEvents.map((m) => m.id)).toEqual([store.messages(sid)[0].id, store.messages(sid)[2].id]);

    expect(store.rewindToUser(sid, 9, userEvents[1].id)).toBe(true);
    expect(store.messages(sid).map((m) => m.content)).toEqual(['first question', '<p>DONE</p>']);
    expect(store.rewindToUser(sid, 0, 99999)).toBe(false);
  });

  test('clear drops history, detaches the native session and starts a fresh provider session on next send', async () => {
    const { manager, store, turns } = setup();
    const sid = await manager.send({ text: 'old question', provider: 'fake' });
    await manager.send({ text: 'old follow-up', sessionId: sid });
    expect(store.get(sid)?.nativeSessionId).toBe('native-1');
    expect(store.messages(sid)).toHaveLength(4);

    expect(store.clear('missing')).toBe(false);
    expect(store.clear(sid)).toBe(true);
    expect(store.messages(sid)).toEqual([]);
    expect(store.get(sid)).toMatchObject({ nativeSessionId: null, language: null, fresh: true, runState: 'idle' });

    await manager.send({ text: 'fresh question', sessionId: sid });
    expect(turns).toHaveLength(3);
    expect(turns[2].round).toBe(0);
    expect(turns[2].sessionId).not.toBe(sid);
    expect(turns[2].text).toBe('fresh question');
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(store.get(sid)?.fresh).toBe(false);
  });

  test('rewind to the first user message clears the whole conversation', async () => {
    const { manager, store } = setup();
    const sid = await manager.send({ text: 'only question', provider: 'fake' });
    expect(store.rewindToUser(sid, 0)).toBe(true);
    expect(store.messages(sid)).toHaveLength(0);
    expect(store.get(sid)?.nativeSessionId).toBeNull();
    expect(store.rewindToUser('missing', 0)).toBe(false);
  });

  test('run_state goes running during a run and back to idle afterwards', async () => {
    const { manager, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    expect(store.get(sid)?.runState).toBe('running');
    manager.cancel(sid);
    await pending;
    expect(store.get(sid)?.runState).toBe('idle');
  });

  test('sending again while running returns busy error', async () => {
    const { manager, msgs, store } = setup('setTimeout(() => {}, 10000);');
    const p1 = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    const same = await manager.send({ sessionId: sid, text: 'again' });
    expect(same).toBe(sid);
    expect(msgs.some((m) => m.type === 'error' && m.code === 'busy')).toBe(true);
    manager.cancel(sid);
    await p1;
  });

  test('queues steer/queue messages while running, caps at 5, and delivers steer before queued follow-ups after the run', async () => {
    const script = `
const out = (o) => console.log(JSON.stringify(o));
setTimeout(() => {
  out({ type: 'system', subtype: 'init', session_id: 'native-q1' });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE' });
}, 200);
`;
    const { manager, msgs, store } = setup(script);
    const first = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;

    await manager.send({ sessionId: sid, text: 'follow one', mode: 'queue' });
    await manager.send({ sessionId: sid, text: 'steer now', mode: 'steer' });
    await manager.send({ sessionId: sid, text: 'follow two', mode: 'queue' });
    await manager.send({ sessionId: sid, text: 'follow three', mode: 'queue' });
    await manager.send({ sessionId: sid, text: 'follow four', mode: 'queue' });
    expect(manager.queueMsg(sid)).toMatchObject({
      type: 'session.queue',
      max: 5,
      items: [
        { mode: 'queue', text: 'follow one' },
        { mode: 'steer', text: 'steer now' },
        { mode: 'queue', text: 'follow two' },
        { mode: 'queue', text: 'follow three' },
        { mode: 'queue', text: 'follow four' },
      ],
    });
    expect(msgs.filter((m) => m.type === 'session.queue').length).toBeGreaterThanOrEqual(5);

    await manager.send({ sessionId: sid, text: 'too many', mode: 'queue' });
    expect(msgs.some((m) => m.type === 'error' && m.code === 'queue_full')).toBe(true);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toHaveLength(5);

    await first;
    await waitFor(() => !manager.isRunning(sid) && store.messages(sid).length === 12, 8000);
    expect(store.messages(sid).map((m) => m.content)).toEqual([
      'slow',
      '<p>DONE</p>',
      'steer now',
      '<p>DONE</p>',
      'follow one',
      '<p>DONE</p>',
      'follow two',
      '<p>DONE</p>',
      'follow three',
      '<p>DONE</p>',
      'follow four',
      '<p>DONE</p>',
    ]);
    const delivered = msgs.filter((m) => m.type === 'queue.delivered');
    expect(delivered.map((m) => (m as Extract<ServerMsg, { type: 'queue.delivered' }>).text)).toEqual([
      'steer now',
      'follow one',
      'follow two',
      'follow three',
      'follow four',
    ]);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toEqual([]);
  });

  test('removes a queued message without delivering it', async () => {
    const script = `
const out = (o) => console.log(JSON.stringify(o));
setTimeout(() => {
  out({ type: 'system', subtype: 'init', session_id: 'native-q2' });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE' });
}, 200);
`;
    const { manager, msgs, store } = setup(script);
    const first = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    await manager.send({ sessionId: sid, text: 'keep me', mode: 'queue' });
    await manager.send({ sessionId: sid, text: 'remove me', mode: 'queue' });
    const queued = (manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items;
    const removeId = queued.find((item) => item.text === 'remove me')?.id ?? '';
    expect(removeId).toBeTruthy();
    expect(manager.removeQueued(sid, removeId)).toBe(true);
    expect(manager.removeQueued(sid, removeId)).toBe(false);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items.map((item) => item.text)).toEqual(['keep me']);

    await first;
    await waitFor(() => !manager.isRunning(sid) && store.messages(sid).length === 4, 8000);
    expect(store.messages(sid).filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['slow', 'keep me']);
    expect(msgs.some((m) => m.type === 'queue.delivered' && m.text === 'remove me')).toBe(false);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toEqual([]);
  });

  test('cancel clears pending queued messages and does not auto-run them', async () => {
    const { manager, msgs, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    await manager.send({ sessionId: sid, text: 'queued later', mode: 'queue' });
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toHaveLength(1);
    manager.cancel(sid);
    await pending;
    await Bun.sleep(20);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toEqual([]);
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(store.messages(sid).some((m) => m.content === 'queued later')).toBe(false);
    expect(msgs.filter((m) => m.type === 'run.start')).toHaveLength(1);
  });

  test('live-capable providers can steer mid-run and persist the steered segments in order', async () => {
    const { manager, msgs, store, turns } = setup(OK_SCRIPT, { liveSteer: true });
    const first = manager.send({ text: 'start', provider: 'fake' });
    const sid = store.list()[0].id;
    await waitFor(() => msgs.some((m) => m.type === 'text.done'));
    await manager.send({ sessionId: sid, text: 'turn left', mode: 'steer' });
    await first;
    await waitFor(() => !manager.isRunning(sid));
    expect(turns).toHaveLength(1);
    expect(store.get(sid)?.nativeSessionId).toBe('native-live');
    expect(store.messages(sid).map((m) => [m.role, m.content])).toEqual([
      ['user', 'start'],
      ['assistant', '<p>PART1</p>'],
      ['user', 'turn left'],
      ['assistant', '<p>PART2</p>'],
    ]);
    expect(msgs.some((m) => m.type === 'queue.delivered' && m.live === true && m.text === 'turn left')).toBe(true);
    expect((manager.queueMsg(sid) as Extract<ServerMsg, { type: 'session.queue' }>).items).toEqual([]);
  });

  test('unknown provider broadcasts provider_unavailable', async () => {
    const { manager, msgs } = setup();
    await manager.send({ text: 'x', provider: 'missing' });
    expect(msgs.some((m) => m.type === 'error' && m.code === 'provider_unavailable')).toBe(true);
  });

  test('reports only artifacts created or modified during each run (not earlier outputs)', async () => {
    const script = `
const fs = require('node:fs');
const path = require('node:path');
const base = path.join(process.env.LITEBUDDY_HOME, 'outputs');
const dir = path.join(base, fs.readdirSync(base)[0]);
const existing = fs.readdirSync(dir);
fs.writeFileSync(path.join(dir, existing.length ? 'new.md' : 'old.md'), 'hello');
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: 'native-art' });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE' });
`;
    const { manager, store, msgs } = setup(script);
    const sid = await manager.send({ text: 'one', provider: 'fake' });
    const first = msgs.filter((m) => m.type === 'artifacts').at(-1);
    expect(first).toMatchObject({ type: 'artifacts', sessionId: sid, items: [{ name: 'old.md', kind: 'doc', size: 5 }] });

    await manager.send({ text: 'two', sessionId: sid });
    const second = msgs.filter((m) => m.type === 'artifacts').at(-1);
    // old.md existed before the second run, so only new.md belongs to the new turn
    expect(second).toMatchObject({ type: 'artifacts', sessionId: sid, items: [{ name: 'new.md', kind: 'doc', size: 5 }] });

    const assistantMsgs = store.messages(sid).filter((m) => m.role === 'assistant');
    expect(assistantMsgs).toHaveLength(2);
    expect(assistantMsgs.every((m) => !('artifacts' in m))).toBe(true);
  });

  test('runs multiple sessions in parallel and tags every run event with its sessionId', async () => {
    const script = `
const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.LITEBUDDY_HOME;
fs.writeFileSync(path.join(dir, 'started-' + process.pid), '');
const until = Date.now() + 3000;
while (Date.now() < until && fs.readdirSync(dir).filter((f) => f.startsWith('started-')).length < 2) {}
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: 'native-' + process.pid });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/tmp/x' } }] } });
out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok', is_error: false }] } });
out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE' });
`;
    const { manager, store, msgs } = setup(script);
    const [s1, s2] = await Promise.all([manager.send({ text: 'one', provider: 'fake' }), manager.send({ text: 'two', provider: 'fake' })]);
    expect(s1).not.toBe(s2);
    expect(store.messages(s1).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(store.messages(s2).map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(manager.isRunning(s1)).toBe(false);
    expect(manager.isRunning(s2)).toBe(false);
    const sids = new Set([s1, s2]);
    for (const type of ['run.start', 'step.start', 'step.update', 'text.done', 'run.end'] as const) {
      const events = msgs.filter((m) => m.type === type);
      expect(events.length).toBeGreaterThan(0);
      for (const ev of events) expect(sids.has((ev as { sessionId: string }).sessionId)).toBe(true);
    }
    for (const sid of sids) {
      const starts = msgs.filter((m) => m.type === 'run.start' && m.sessionId === sid);
      const ends = msgs.filter((m) => m.type === 'run.end' && m.sessionId === sid);
      expect(starts).toHaveLength(1);
      expect(ends).toMatchObject([{ ok: true }]);
    }
  });

  test('continue resumes the native session without appending a user message', async () => {
    const { manager, store, turns, msgs } = setup();
    const sid = await manager.send({ text: 'interrupted task', provider: 'fake' });
    store.setRunState(sid, 'interrupted');
    await manager.continue(sid);
    expect(turns[1].round).toBe(1);
    expect(turns[1].sessionId).toBe('native-1');
    expect(turns[1].text).toContain('interrupted');
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(store.get(sid)?.runState).toBe('idle');
    expect(msgs.some((m) => m.type === 'run.end' && m.ok === true)).toBe(true);
  });

  test('continue on a non-interrupted session is rejected with invalid_state', async () => {
    const { manager, msgs } = setup();
    const sid = await manager.send({ text: 'done', provider: 'fake' });
    await manager.continue(sid);
    expect(msgs.some((m) => m.type === 'error' && m.code === 'invalid_state')).toBe(true);
  });

  test('continue on unknown session errors with session_not_found', async () => {
    const { manager, msgs } = setup();
    await manager.continue('missing');
    expect(msgs.some((m) => m.type === 'error' && m.code === 'session_not_found')).toBe(true);
  });

  test('continue while running errors with busy', async () => {
    const { manager, msgs, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    store.setRunState(sid, 'interrupted'); // simulate; running map still has it
    await manager.continue(sid);
    expect(msgs.some((m) => m.type === 'error' && m.code === 'busy')).toBe(true);
    manager.cancel(sid);
    await pending;
  });

  test('system prompt includes long-term memory and decision recording rules (SOUL + MEMORY)', async () => {
    const memDir = mkdtempSync(join(tmpdir(), 'lb-sess-mem-'));
    const { MemoryStore } = await import('../src/memory');
    const mem = new MemoryStore({ memoryFile: join(memDir, 'MEMORY.md'), soulFile: join(memDir, 'SOUL.md') });
    mem.add('workflow', 'Run e2e before every release');
    const { turns, manager } = setup(OK_SCRIPT, { memoryContext: () => mem.contextForPrompt() });
    await manager.send({ text: 'hello', provider: 'fake' });
    expect(turns[0].systemPrompt).toContain('decision_record');
    expect(turns[0].systemPrompt).toContain('03:00');
    expect(turns[0].systemPrompt).toContain('You are litebuddy');
    expect(turns[0].systemPrompt).toContain('Run e2e before every release');
    expect(turns[0].systemPrompt).toContain('## SOUL.md');
    expect(turns[0].systemPrompt).toContain('## MEMORY.md');
  });

  test('locks the response language from the first user message and keeps it on later rounds', async () => {
    const { manager, turns, store } = setup();
    const sid = await manager.send({ text: '帮我把今天的笔记整理成清单', provider: 'fake' });
    expect(store.get(sid)?.language).toBe('Chinese');
    expect(turns[0].systemPrompt).toContain('Session language: Chinese');
    expect(turns[0].systemPrompt).toContain('always reply in Chinese');
    expect(turns[0].systemPrompt).toContain('unless the user explicitly requests a different language');

    await manager.send({ text: 'now translate the list to English', sessionId: sid });
    expect(turns[1].systemPrompt).toContain('Session language: Chinese');
    expect(store.get(sid)?.language).toBe('Chinese');
  });

  test('defaults to English when the first user message is English and resets language when rewinding to the first message', async () => {
    const { manager, turns, store } = setup();
    const sid = await manager.send({ text: 'hello, how are you?', provider: 'fake' });
    expect(store.get(sid)?.language).toBe('English');
    expect(turns[0].systemPrompt).toContain('Session language: English');
    expect(turns[0].systemPrompt).toContain('always reply in English');

    expect(store.rewindToUser(sid, 0)).toBe(true);
    expect(store.get(sid)?.language).toBeNull();
    await manager.send({ text: '请用中文重新开始', sessionId: sid });
    expect(store.get(sid)?.language).toBe('Chinese');
    expect(turns[1].systemPrompt).toContain('Session language: Chinese');
  });

  test('records the full raw run when trace is enabled and writes nothing when off', async () => {
    const longResult = 'R'.repeat(400);
    const traceScript = `
const out = (o) => console.log(JSON.stringify(o));
out({ type: 'system', subtype: 'init', session_id: 'native-trace' });
out({ type: 'assistant', message: { id: 'm1', model: 'm-x', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__litebuddy__computer_click', input: { x: 7, y: 9, note: 'full input kept' } }] } });
out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: '${longResult}', is_error: false }] } });
out({ type: 'assistant', message: { id: 'm2', model: 'm-x', content: [{ type: 'text', text: 'DONE' }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', usage: { input_tokens: 10, output_tokens: 5 } });
`;
    const off = setup(traceScript);
    await off.manager.send({ text: 'hello', provider: 'fake' });
    expect(existsSync(join(off.home, 'traces'))).toBe(false);

    const { home, manager } = setup(traceScript, { traceEnabled: true, providerVersion: () => '9.9.9' });
    const sid = await manager.send({ text: 'hello trace', provider: 'fake' });
    const runDir = join(home, 'traces', 'runs');
    const months = readdirSync(runDir);
    expect(months).toHaveLength(1);
    const files = readdirSync(join(runDir, months[0])).filter((f) => f.endsWith('.jsonl.gz'));
    expect(files).toHaveLength(1);
    const rows = gunzipSync(readFileSync(join(runDir, months[0], files[0])))
      .toString('utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const header = rows.find((r) => r.t === 'header');
    expect(header).toMatchObject({
      schema: 'lb.trace/v1',
      sessionId: sid,
      round: 0,
      cliSessionId: sid,
      nativeSessionId: null,
      provider: 'fake',
      providerVersion: '9.9.9',
      userText: 'hello trace',
      replayed: false,
    });
    expect(header.systemPrompt).toContain('litebuddy');
    expect(header.cmd[0]).toBe(process.execPath);
    const raw = rows.filter((r) => r.t === 'raw');
    const toolUse = raw.find((r) => r.line?.type === 'assistant' && r.line.message?.content?.[0]?.type === 'tool_use');
    expect(toolUse.line.message.content[0].input).toEqual({ x: 7, y: 9, note: 'full input kept' });
    const toolResult = raw.find((r) => r.line?.type === 'user' && r.line.message?.content?.[0]?.type === 'tool_result');
    expect(toolResult.line.message.content[0].content).toBe(longResult);
    expect(raw.some((r) => r.line?.type === 'result' && r.line.usage?.input_tokens === 10)).toBe(true);
    expect(rows[rows.length - 1]).toMatchObject({ t: 'end', exitCode: 0, ok: true, aborted: false });
  });

  test('writes a provider_switch signal and marks the next run as replayed', async () => {
    const { home, manager } = setup(OK_SCRIPT, { traceEnabled: true });
    const sid = await manager.send({ text: 'first', provider: 'fake' });
    await manager.send({ text: 'switch', provider: 'fake2', sessionId: sid });
    const signals = readFileSync(join(home, 'traces', 'signals.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(signals[0]).toMatchObject({ kind: 'provider_switch', sessionId: sid, from: 'fake', to: 'fake2' });
    const runDir = join(home, 'traces', 'runs');
    const fileList: string[] = [];
    for (const month of readdirSync(runDir)) for (const f of readdirSync(join(runDir, month))) fileList.push(join(runDir, month, f));
    const headers = fileList
      .map((f) =>
        gunzipSync(readFileSync(f))
          .toString('utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l))
          .find((r) => r.t === 'header')
      )
      .sort((a, b) => a.startedAt - b.startedAt);
    expect(headers).toHaveLength(2);
    expect(headers[1]).toMatchObject({ provider: 'fake2', replayed: true });
    expect(headers[1].userText).toBe('switch');
  });
});

describe('detectResponseLanguage', () => {
  test('detects common scripts and defaults to English', async () => {
    const { detectResponseLanguage } = await import('../src/system-prompt');
    expect(detectResponseLanguage('how to earn more money if you have 10000$')).toBe('English');
    expect(detectResponseLanguage('帮我写一个脚本')).toBe('Chinese');
    expect(detectResponseLanguage('このファイルを確認してください')).toBe('Japanese');
    expect(detectResponseLanguage('이 파일을 확인해 주세요')).toBe('Korean');
    expect(detectResponseLanguage('')).toBe('English');
  });
});
