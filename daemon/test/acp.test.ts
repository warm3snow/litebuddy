import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startHookServer } from '../src/hooks';
import { PolicyGuard } from '../src/policy';
import { ApprovalQueue } from '../src/approvals';
import { Notifier } from '../src/notify';
import { createAcpProvider } from '../src/providers/acp';
import { getAcpSpec } from '../src/providers/acp-specs';
import type { AgentEvent, AuditEntry } from '../src/protocol';

function fakeAgentSource(): string {
  return `#!${process.execPath}
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';

const logs = [];
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
const pending = new Map();
let nextId = 1;
const request = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    send({ id, method, params });
  });
const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && msg.method === undefined) {
    const fn = pending.get(msg.id);
    if (fn) { pending.delete(msg.id); fn(msg); }
    return;
  }
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'FakeACP', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'session/new') {
    logs.push({ method: 'session/new', params: msg.params });
    send({ id: msg.id, result: { sessionId: 'native-acp-1' } });
    return;
  }
  if (msg.method === 'session/load') {
    logs.push({ method: 'session/load', params: msg.params });
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/set_model') {
    logs.push({ method: 'session/set_model', params: msg.params });
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    logs.push({ method: 'session/prompt', params: msg.params });
    const promptText = msg.params?.prompt?.[0]?.text ?? '';
    const command = promptText.includes('deny-me') ? 'sudo ls' : 'printf ok';
    const update = (u) => send({ method: 'session/update', params: { sessionId: 'native-acp-1', update: u } });
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking about it' } });
    update({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      title: 'Run command',
      kind: 'execute',
      status: 'pending',
      rawInput: { command },
      locations: [],
    });
    const answer = await request('session/request_permission', {
      sessionId: 'native-acp-1',
      toolCall: {
        toolCallId: 'call-1',
        title: command,
        kind: 'execute',
        status: 'pending',
        locations: [],
        rawInput: { command },
      },
      options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
      ],
    });
    logs.push({ method: 'permission', answer });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'from ACP' } });
    writeFileSync(process.env.FAKE_ACP_LOG || '/tmp/fake-acp-log.json', JSON.stringify(logs));
    send({ id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'session/cancel') return;
  if (msg.id !== undefined) send({ id: msg.id, error: { code: -32601, message: 'not found' } });
});
`;
}

interface BridgeResult {
  code: number;
  events: AgentEvent[];
  stderr: string;
  rawOut: string;
}

async function runBridge(provider: ReturnType<typeof createAcpProvider>, args: {
  sessionId: string;
  round?: number;
  text: string;
  mcpConfigPath: string;
  logPath: string;
  workdir: string;
  systemPrompt?: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  model?: string;
}) {
  const turn = provider.buildTurn({
    sessionId: args.sessionId,
    round: args.round ?? 0,
    cwd: args.workdir,
    text: args.text,
    attachments: [],
    mcpConfigPath: args.mcpConfigPath,
    systemPrompt: args.systemPrompt ?? 'You are a test agent.',
    history: args.history ?? [],
    model: args.model,
  });
  const proc = Bun.spawn({
    cmd: turn.cmd,
    cwd: args.workdir,
    env: { ...(process.env as Record<string, string>), FAKE_ACP_LOG: args.logPath },
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.stdin) {
    proc.stdin.write(turn.stdin ?? '');
    await proc.stdin.end();
  }
  const [rawOut, stderr, code] = await Promise.all([
    new Response(proc.stdout as ReadableStream).text(),
    new Response(proc.stderr as ReadableStream).text(),
    proc.exited,
  ]);
  const events = rawOut
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => provider.parseLine(l));
  return { code, events, stderr, rawOut } satisfies BridgeResult;
}

function setupServer() {
  const audit: AuditEntry[] = [];
  const approvals = new ApprovalQueue({
    timeoutMs: 2000,
    notifier: new Notifier(() => {}),
    broadcast: () => {},
  });
  const srv = startHookServer({
    token: 'tok',
    guard: new PolicyGuard(),
    approvals,
    audit: (e) => audit.push(e),
  });
  return { srv, audit, approvals };
}

function writeMcpConfig(dir: string, daemonUrl: string): string {
  const file = join(dir, 'mcp.json');
  writeFileSync(
    file,
    JSON.stringify({
      mcpServers: {
        litebuddy: {
          command: process.execPath,
          args: [],
          env: {
            LITEBUDDY_DAEMON_URL: daemonUrl,
            LITEBUDDY_TOKEN: 'tok',
            LITEBUDDY_PROVIDER: 'fakeacp',
            LITEBUDDY_SESSION_ID: 'sid-1',
          },
        },
      },
    })
  );
  return file;
}

const prevHome = process.env.LITEBUDDY_HOME;
afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

describe('ACP agent specs', () => {
  test('cover popular agents from Orca with their ACP launch commands', () => {
    expect(getAcpSpec('opencode')).toMatchObject({ commands: ['opencode'], args: ['acp'] });
    expect(getAcpSpec('copilot')).toMatchObject({ commands: ['copilot'], args: ['--acp'] });
    expect(getAcpSpec('cursor')).toMatchObject({ commands: ['cursor-agent', 'cursor'], args: ['--disable-auto-update', 'acp'] });
    expect(getAcpSpec('grok')).toMatchObject({ commands: ['grok'], args: ['agent', 'stdio'] });
    expect(getAcpSpec('kimi')).toMatchObject({ commands: ['kimi'], args: ['acp'] });
    expect(getAcpSpec('qwen')).toMatchObject({ commands: ['qwen'], args: ['--acp'] });
    expect(getAcpSpec('droid')).toMatchObject({ commands: ['droid'], args: ['exec', '--output-format', 'acp'] });
    expect(getAcpSpec('goose')).toMatchObject({ commands: ['goose'], args: ['acp'] });
    expect(getAcpSpec('cline')).toMatchObject({ commands: ['cline'], args: ['--acp'] });
    expect(getAcpSpec('hermes')).toMatchObject({ commands: ['hermes'], args: ['acp'] });
    expect(getAcpSpec('antigravity')).toMatchObject({ commands: ['agy'], args: ['acp'] });
    expect(getAcpSpec('kiro')).toMatchObject({ commands: ['kiro-cli', 'kiro'], args: ['acp', '--agent-engine', 'v3', '--auth-method', 'cli'] });
    expect(getAcpSpec('devin')).toMatchObject({ commands: ['devin'], args: ['acp', '--process-model', 'in-process'] });
    expect(getAcpSpec('dsh')).toMatchObject({ commands: ['dsh'], args: ['--profile', 'acp'] });
  });
});

describe('ACP bridge', () => {
  test('streams thinking, tool permission, text and completion through a real ACP child', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-acp-'));
    const fakeBin = join(dir, 'fake-acp-agent');
    writeFileSync(fakeBin, fakeAgentSource(), { mode: 0o755 });
    const logPath = join(dir, 'log.json');
    const provider = createAcpProvider({ ...getAcpSpec('opencode')!, commands: [fakeBin] });
    const { srv, audit } = setupServer();
    try {
      const mcpPath = writeMcpConfig(dir, srv.url);
      const res = await runBridge(provider, {
        sessionId: 'sid-1',
        text: 'say hi',
        mcpConfigPath: mcpPath,
        logPath,
        workdir: dir,
        systemPrompt: 'be nice',
        model: 'test-model',
      });
      expect(res.code).toBe(0);
      expect(res.events.find((e) => e.type === 'session.init')).toEqual({ type: 'session.init', sessionId: 'native-acp-1' });
      expect(res.events.some((e) => e.type === 'thinking.delta' && e.text.includes('thinking'))).toBe(true);
      expect(res.events.find((e) => e.type === 'step.start')).toMatchObject({ id: 'call-1', code: 'sh' });
      expect(res.events.find((e) => e.type === 'step.update')).toMatchObject({ id: 'call-1', status: 'done', meta: 'ok' });
      expect(res.events.some((e) => e.type === 'text.delta' && e.text === 'Hello ')).toBe(true);
      expect(res.events.find((e) => e.type === 'text.done')).toMatchObject({ html: expect.stringContaining('Hello from ACP') });
      expect(res.events.at(-1)).toMatchObject({ type: 'run.end', ok: true });
      // Command execution 'printf ok' is auto-allowed and logged
      expect(audit.some((a) => a.tool === 'Bash' && a.decision === 'allow')).toBe(true);
      const log = JSON.parse(readFileSync(logPath, 'utf8')) as Array<{ method: string; answer?: { result?: { outcome?: Record<string, unknown> } }; params?: Record<string, unknown> }>;
      const newParams = log.find((l) => l.method === 'session/new')?.params as { cwd?: string; mcpServers?: unknown[] } | undefined;
      expect(typeof newParams?.cwd).toBe('string');
      expect(newParams?.mcpServers).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'litebuddy' })]));
      expect(log.find((l) => l.method === 'permission')?.answer?.result?.outcome).toEqual({ outcome: 'selected', optionId: 'once' });
      expect(log.find((l) => l.method === 'session/set_model')?.params).toEqual({ sessionId: 'native-acp-1', modelId: 'test-model' });
      const prompt = log.find((l) => l.method === 'session/prompt')?.params as { prompt?: Array<{ text?: string }> } | undefined;
      expect(prompt?.prompt?.[0]?.text).toContain('be nice');
      expect(prompt?.prompt?.[0]?.text).toContain('say hi');
    } finally {
      srv.stop();
    }
  });

  test('denies hard-rule actions through /mcp/authorize and rejects the ACP permission', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-acp-deny-'));
    const fakeBin = join(dir, 'fake-acp-agent');
    writeFileSync(fakeBin, fakeAgentSource(), { mode: 0o755 });
    const logPath = join(dir, 'log.json');
    const provider = createAcpProvider({ ...getAcpSpec('opencode')!, commands: [fakeBin] });
    const { srv, audit } = setupServer();
    try {
      const mcpPath = writeMcpConfig(dir, srv.url);
      const res = await runBridge(provider, {
        sessionId: 'sid-1',
        text: 'deny-me',
        mcpConfigPath: mcpPath,
        logPath,
        workdir: dir,
      });
      expect(res.code).toBe(0);
      expect(res.events.at(-1)).toMatchObject({ type: 'run.end', ok: true });
      expect(audit.some((a) => a.tool === 'Bash' && a.decision === 'deny' && a.source === 'hard-rule')).toBe(true);
      const log = JSON.parse(readFileSync(logPath, 'utf8')) as Array<{ method: string; answer?: { result?: { outcome?: Record<string, unknown> } } }>;
      expect(log.find((l) => l.method === 'permission')?.answer?.result?.outcome).toEqual({ outcome: 'selected', optionId: 'reject' });
    } finally {
      srv.stop();
    }
  });

  test('second round loads the native ACP session instead of creating a new one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-acp-resume-'));
    const fakeBin = join(dir, 'fake-acp-agent');
    writeFileSync(fakeBin, fakeAgentSource(), { mode: 0o755 });
    const logPath = join(dir, 'log.json');
    const provider = createAcpProvider({ ...getAcpSpec('opencode')!, commands: [fakeBin] });
    const { srv } = setupServer();
    try {
      const mcpPath = writeMcpConfig(dir, srv.url);
      const res = await runBridge(provider, {
        sessionId: 'native-acp-1',
        round: 1,
        text: 'second question',
        mcpConfigPath: mcpPath,
        logPath,
        workdir: dir,
      });
      expect(res.code).toBe(0);
      expect(res.events.at(-1)).toMatchObject({ type: 'run.end', ok: true });
      const log = JSON.parse(readFileSync(logPath, 'utf8')) as Array<{ method: string; params?: Record<string, unknown> }>;
      expect(log.some((l) => l.method === 'session/load')).toBe(true);
      expect(log.some((l) => l.method === 'session/new')).toBe(false);
      const prompt = log.find((l) => l.method === 'session/prompt')?.params as { sessionId?: string; prompt?: Array<{ text?: string }> } | undefined;
      expect(prompt?.sessionId).toBe('native-acp-1');
      expect(prompt?.prompt?.[0]?.text).toContain('second question');
    } finally {
      srv.stop();
    }
  });
});
