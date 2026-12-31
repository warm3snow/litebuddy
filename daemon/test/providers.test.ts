import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeProvider } from '../src/providers/claude';
import { codexProvider } from '../src/providers/codex';
import { geminiProvider } from '../src/providers/gemini';
import { piProvider } from '../src/providers/pi';
import { getProvider, listProviders } from '../src/providers/registry';
import { writeMcpConfig } from '../src/mcp-config';
import { writeGeminiSessionConfig, writePiSessionConfig } from '../src/hook-configs';
import type { AgentProvider, TurnContext } from '../src/providers/types';

const FIXTURES = join(import.meta.dir, '..', 'fixtures');
const prevHome = process.env.LITEBUDDY_HOME;

afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

function parseFile(provider: AgentProvider, rel: string) {
  return readFileSync(join(FIXTURES, rel), 'utf8')
    .trim()
    .split('\n')
    .flatMap((line) => provider.parseLine(line));
}

function ctx(over: Partial<TurnContext> = {}): TurnContext {
  return {
    sessionId: 'sid-1',
    round: 0,
    cwd: '/tmp/work',
    text: 'hello',
    attachments: [],
    mcpConfigPath: '',
    settingsPath: '',
    systemPrompt: 'sys',
    ...over,
  };
}

describe('provider registry', () => {
  test('registers built-in CLI providers plus ACP agents', () => {
    const ids = listProviders().map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'claude',
        'codebuddy',
        'codex',
        'gemini',
        'opencode',
        'copilot',
        'cursor',
        'grok',
        'kimi',
        'qwen',
        'droid',
        'goose',
        'cline',
        'kilo',
        'auggie',
        'hermes',
        'antigravity',
        'kiro',
        'devin',
        'dsh',
        'qoder',
        'omp',
        'muse',
        'mimo',
        'pi',
      ])
    );
    expect(getProvider('claude')).toBe(claudeProvider);
    expect(getProvider('codex')).toBe(codexProvider);
    expect(getProvider('gemini')).toBe(geminiProvider);
    expect(getProvider('pi')).toBe(piProvider);
    expect(piProvider.transport).toBeUndefined();
    expect(getProvider('opencode')?.transport).toBe('acp');
  });
});

describe('claude provider', () => {
  test('buildTurn includes stream-json, partial, settings, mcp and resume', () => {
    const first = claudeProvider.buildTurn(ctx({ mcpConfigPath: '/tmp/mcp.json', settingsPath: '/tmp/settings.json', model: 'sonnet' }));
    expect(first.cmd).toEqual(
      expect.arrayContaining([
        '-p',
        '--output-format',
        'stream-json',
        '--input-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--permission-mode',
        'default',
        '--mcp-config',
        '/tmp/mcp.json',
        '--settings',
        '/tmp/settings.json',
        '--model',
        'sonnet',
        '--session-id',
        'sid-1',
      ])
    );
    expect(first.stdin).toContain('"type":"user"');
    expect(first.stdin).toContain('hello');
    const second = claudeProvider.buildTurn(ctx({ round: 1, sessionId: 'claude-native-1' }));
    expect(second.cmd).toEqual(expect.arrayContaining(['--resume', 'claude-native-1']));
    expect(second.cmd).not.toContain('--session-id');
  });

  test('parses fixture: sessionId, tool steps, final answer and run.end', () => {
    const ev = parseFile(claudeProvider, 'claude/basic-tool.jsonl');
    expect(claudeProvider.sessionIdOf(ev)).toBe('claude-session-1');
    expect(ev.find((e) => e.type === 'step.start')).toMatchObject({ code: 'fs', meta: 'Read' });
    const start = ev.find((e) => e.type === 'step.start');
    const upd = ev.find((e) => e.type === 'step.update');
    expect(upd).toMatchObject({ status: 'done' });
    if (start?.type === 'step.start' && upd?.type === 'step.update') expect(upd.id).toBe(start.id);
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('LITEBUDDY_FIXTURE_OK'))).toBe(true);
    expect(ev.at(-1)).toMatchObject({ type: 'run.end', ok: true });
  });

  test('stream_event increments become text.delta; unknown events ignored', () => {
    const line = JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } } });
    expect(claudeProvider.parseLine(line)).toEqual([{ type: 'text.delta', text: 'hello' }]);
    expect(claudeProvider.parseLine(JSON.stringify({ type: 'stream_event', event: { type: 'message_start' } }))).toEqual([]);
    expect(claudeProvider.encodeHookDecision('allow', '')).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: '' },
    });
  });
});

describe('codex provider', () => {
  test('buildTurn injects sandbox, approval policy and MCP config; later rounds use exec resume', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-codex-'));
    process.env.LITEBUDDY_HOME = home;
    const mcpPath = writeMcpConfig({ sessionId: 'sid-1', provider: 'codex', daemonUrl: 'http://127.0.0.1:9', token: 'tok' });
    const first = codexProvider.buildTurn(ctx({ mcpConfigPath: mcpPath, model: 'o4-mini' }));
    expect(first.cmd[0]).toMatch(/codex$/);
    expect(first.cmd.slice(1, 7)).toEqual(['exec', '--json', '--skip-git-repo-check', '-C', '/tmp/work', '-c']);
    expect(first.cmd).toEqual(expect.arrayContaining(['approval_policy="on-request"', 'sandbox_mode="workspace-write"', '--model', 'o4-mini']));
    expect(first.cmd.some((a) => a.startsWith('mcp_servers.litebuddy.command='))).toBe(true);
    expect(first.cmd.some((a) => a.startsWith('mcp_servers.litebuddy.args=['))).toBe(true);
    expect(first.cmd.some((a) => a.startsWith('mcp_servers.litebuddy.env={'))).toBe(true);
    expect(first.cmd.at(-1)).toContain('hello');
    expect(first.cmd.at(-1)).toContain('sys');

    const second = codexProvider.buildTurn(ctx({ round: 1, sessionId: 'thread-1', text: 'again' }));
    expect(second.cmd.slice(0, 4)).toEqual([first.cmd[0], 'exec', 'resume', '--json']);
    expect(second.cmd).toContain('thread-1');
    expect(second.cmd.at(-1)).toContain('again');
    // `codex exec resume` has no -C/--cd option (cwd is inherited from the spawned process)
    expect(second.cmd).not.toContain('-C');
    expect(second.cmd).not.toContain('/tmp/work');
  });

  test('parses real codex fixtures (plain and tool call)', () => {
    const plain = parseFile(codexProvider, 'codex/plain.jsonl');
    expect(plain.find((e) => e.type === 'session.init')).toMatchObject({ type: 'session.init' });
    expect(codexProvider.sessionIdOf(plain)).toBeTruthy();
    expect(plain.some((e) => e.type === 'text.done' && e.html.includes('OK'))).toBe(true);
    expect(plain.at(-1)).toMatchObject({ type: 'run.end', ok: true });

    const tool = parseFile(codexProvider, 'codex/basic-tool.jsonl');
    const start = tool.find((e) => e.type === 'step.start');
    expect(start).toMatchObject({ code: 'sh', meta: 'command_execution' });
    const upd = tool.find((e) => e.type === 'step.update');
    expect(upd).toMatchObject({ status: 'done' });
    if (start?.type === 'step.start' && upd?.type === 'step.update') expect(upd.id).toBe(start.id);
    expect(tool.some((e) => e.type === 'text.done' && e.html.includes('LITEBUDDY_FIXTURE_OK'))).toBe(true);
    expect(tool.at(-1)).toMatchObject({ type: 'run.end', ok: true });
  });

  test('maps file_change and turn.failed', () => {
    const fc = parseFile(codexProvider, 'codex/basic-tool.jsonl'); // Ensure parsing the real file without file_change does not throw
    expect(Array.isArray(fc)).toBe(true);
    const started = codexProvider.parseLine(
      JSON.stringify({ type: 'item.started', item: { id: 'i9', type: 'file_change', changes: [{ path: '/tmp/a.txt' }] } })
    );
    expect(started[0]).toMatchObject({ type: 'step.start', id: 'i9', code: 'fs' });
    const failed = codexProvider.parseLine(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } }));
    expect(failed).toEqual([{ type: 'run.end', ok: false, error: 'boom' }]);
  });
});

describe('gemini provider', () => {
  test('buildTurn uses stream-json, approval mode and isolated GEMINI_CLI_HOME', () => {
    const first = geminiProvider.buildTurn(ctx({ settingsPath: '/tmp/lb/gemini-sid', model: 'gemini-2.5-pro' }));
    expect(first.cmd[0]).toMatch(/gemini$/);
    expect(first.cmd[1]).toBe('-p');
    expect(first.cmd[2]).toContain('hello');
    expect(first.cmd[2]).toContain('sys');
    expect(first.cmd).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--approval-mode', 'default', '--model', 'gemini-2.5-pro']));
    expect(first.env).toEqual({ GEMINI_CLI_HOME: '/tmp/lb/gemini-sid' });
    const second = geminiProvider.buildTurn(ctx({ round: 1, sessionId: 'gem-native-1' }));
    expect(second.cmd).toEqual(expect.arrayContaining(['-r', 'gem-native-1']));
  });

  test('parses fixture: init / tool / text / result', () => {
    const ev = parseFile(geminiProvider, 'gemini/basic-tool.jsonl');
    expect(geminiProvider.sessionIdOf(ev)).toBe('gemini-session-1');
    const start = ev.find((e) => e.type === 'step.start');
    expect(start).toMatchObject({ code: 'fs', meta: 'read_file' });
    const upd = ev.find((e) => e.type === 'step.update');
    expect(upd).toMatchObject({ status: 'done' });
    if (start?.type === 'step.start' && upd?.type === 'step.update') expect(upd.id).toBe(start.id);
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('LITEBUDDY_FIXTURE_OK'))).toBe(true);
    expect(ev.at(-1)).toMatchObject({ type: 'run.end', ok: true });

    const delta = geminiProvider.parseLine(JSON.stringify({ type: 'message', role: 'assistant', content: 'hi', delta: true }));
    expect(delta).toEqual([{ type: 'text.delta', text: 'hi' }]);
    const failed = geminiProvider.parseLine(JSON.stringify({ type: 'result', status: 'error', error: { message: 'bad key' } }));
    expect(failed).toEqual([{ type: 'run.end', ok: false, error: 'bad key' }]);
  });

  test('toolKind mapping and hook decision format', () => {
    expect(geminiProvider.toolKind('run_shell_command')).toBe('shell');
    expect(geminiProvider.toolKind('write_file')).toBe('fsWrite');
    expect(geminiProvider.toolKind('web_fetch')).toBe('web');
    expect(geminiProvider.toolKind('mcp__litebuddy__browser_open')).toBe('browser');
    expect(geminiProvider.encodeHookDecision('deny', 'Nope')).toEqual({ decision: 'deny', reason: 'Nope' });
  });
});

describe('pi provider', () => {
  test('buildTurn uses rpc mode, session-id, extension, system prompt and model', () => {
    const first = piProvider.buildTurn(
      ctx({ settingsPath: '/tmp/lb/pi-sid/extension.ts', model: 'deepseek/deepseek-flash', extraArgs: ['--thinking', 'high'] })
    );
    expect(first.cmd[0]).toMatch(/pi$/);
    expect(first.cmd).toEqual(expect.arrayContaining(['--mode', 'rpc', '--session-id', 'sid-1', '--extension', '/tmp/lb/pi-sid/extension.ts']));
    expect(first.cmd).toEqual(expect.arrayContaining(['--append-system-prompt', 'sys', '--model', 'deepseek/deepseek-flash', '--thinking', 'high']));
    expect(first.keepStdinOpen).toBe(true);
    expect(first.sessionId).toBe('sid-1');
    expect(JSON.parse(String(first.stdin).trim())).toMatchObject({ type: 'prompt', message: 'hello' });
    const second = piProvider.buildTurn(ctx({ round: 1, sessionId: 'native-pi-1' }));
    expect(second.cmd).toEqual(expect.arrayContaining(['--session-id', 'native-pi-1']));
    expect(piProvider.resumeArg('native-pi-1')).toEqual(['--session-id', 'native-pi-1']);
    expect(piProvider.supportsLiveSteer).toBe(true);
    expect(JSON.parse(String(piProvider.encodeLiveSteer?.('adjust plan')))).toMatchObject({ type: 'steer', message: 'adjust plan' });
  });

  test('parses fixture: session init, user message, thinking, text deltas, tool step and run end', () => {
    const ev = parseFile(piProvider, 'pi/basic-tool.jsonl');
    expect(piProvider.sessionIdOf(ev)).toBe('pi-session-1');
    expect(ev.some((e) => e.type === 'user.message' && e.text === 'read the file')).toBe(true);
    expect(ev.some((e) => e.type === 'thinking.start')).toBe(true);
    expect(ev.some((e) => e.type === 'thinking.delta' && e.text === 'need to read')).toBe(true);
    expect(ev.some((e) => e.type === 'thinking.end')).toBe(true);
    expect(ev.some((e) => e.type === 'text.delta' && e.text === 'Let me read the file.')).toBe(true);
    const start = ev.find((e) => e.type === 'step.start');
    expect(start).toMatchObject({ code: 'fs', meta: 'read' });
    const upd = ev.find((e) => e.type === 'step.update');
    expect(upd).toMatchObject({ status: 'done', meta: 'file body' });
    if (start?.type === 'step.start' && upd?.type === 'step.update') expect(upd.id).toBe(start.id);
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('LITEBUDDY_FIXTURE_OK'))).toBe(true);
    expect(ev.at(-1)).toMatchObject({ type: 'run.end', ok: true });
  });

  test('maps tool kinds and failed message events', () => {
    expect(piProvider.toolKind('bash')).toBe('shell');
    expect(piProvider.toolKind('write')).toBe('fsWrite');
    expect(piProvider.toolKind('edit')).toBe('fsWrite');
    expect(piProvider.toolKind('find')).toBe('fsRead');
    expect(piProvider.toolKind('mcp__litebuddy__browser_open')).toBe('browser');
    expect(piProvider.encodeHookDecision('deny', 'Nope')).toEqual({ block: true, reason: 'Nope' });
    const err = piProvider.parseLine(
      JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'bad key' } })
    );
    expect(err).toEqual([{ type: 'run.end', ok: false, error: 'bad key' }]);
    const failedTool = piProvider.parseLine(
      JSON.stringify({ type: 'tool_execution_end', toolCallId: 'c1', toolName: 'bash', result: { content: [{ type: 'text', text: 'boom' }] }, isError: true })
    );
    expect(failedTool[0]).toMatchObject({ type: 'step.update', id: 'c1', status: 'error' });
  });
});

describe('writePiSessionConfig', () => {
  test('generates an extension that registers the litebuddy MCP server and authorizes tool calls', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-pi-'));
    process.env.LITEBUDDY_HOME = home;
    const res = writePiSessionConfig({ sessionId: 'sess-pi', daemonUrl: 'http://127.0.0.1:7777', token: 'tok' });
    expect(res.extensionPath).toContain('pi-sess-pi.ts');
    const src = readFileSync(res.extensionPath, 'utf8');
    expect(src).toContain("pi.registerMcpServer('litebuddy'");
    expect(src).toContain('http://127.0.0.1:7777/mcp/authorize');
    expect(src).toContain('LITEBUDDY_PROVIDER');
    expect(src).toContain("provider: 'pi'");
  });
});

describe('writeGeminiSessionConfig', () => {
  test('generates isolated settings.json with mcpServers and BeforeTool/AfterTool hooks', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-gem-'));
    process.env.LITEBUDDY_HOME = home;
    const res = writeGeminiSessionConfig({ sessionId: 'sess-9', hookUrl: 'http://127.0.0.1:7777', token: 'tok', daemonUrl: 'http://127.0.0.1:7777' });
    expect(res.dir).toContain(join('agent-hooks', 'gemini-sess-9'));
    expect(existsSync(res.settingsPath)).toBe(true);
    const doc = JSON.parse(readFileSync(res.settingsPath, 'utf8'));
    expect(doc.mcpServers.litebuddy.env).toMatchObject({
      LITEBUDDY_DAEMON_URL: 'http://127.0.0.1:7777',
      LITEBUDDY_TOKEN: 'tok',
      LITEBUDDY_PROVIDER: 'gemini',
      LITEBUDDY_SESSION_ID: 'sess-9',
    });
    expect(doc.hooks.BeforeTool[0].hooks[0].command).toContain('gemini-hook.sh');
    expect(doc.hooks.BeforeTool[0].hooks[0].command).toContain('sess-9');
    expect(doc.hooks.AfterTool[0].hooks[0].command).toContain('gemini-hook.sh');
  });
});
