import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { codebuddyProvider } from '../src/providers/codebuddy';
import type { TurnContext } from '../src/providers/types';

const FIXTURES = join(import.meta.dir, '..', 'fixtures', 'codebuddy');
const parseFile = (f: string) =>
  readFileSync(join(FIXTURES, f), 'utf8')
    .trim()
    .split('\n')
    .flatMap((l) => codebuddyProvider.parseLine(l));

const ctx = (text: string): TurnContext => ({
  sessionId: '11111111-1111-4111-8111-111111111111',
  round: 0,
  cwd: '/tmp',
  text,
  attachments: [],
  mcpConfigPath: '/tmp/mcp.json',
  settingsPath: '/tmp/settings.json',
  systemPrompt: 'sys',
});

describe('codebuddy provider', () => {
  test('init 事件提取 session_id', () => {
    const ev = parseFile('basic-tool.jsonl');
    expect(codebuddyProvider.sessionIdOf(ev)).toBeTruthy();
  });

  test('tool_use 映射为 step.start，tool_result 映射为 step.update', () => {
    const ev = parseFile('basic-tool.jsonl');
    const start = ev.find((e) => e.type === 'step.start');
    expect(start).toMatchObject({ code: 'fs', meta: 'Read' });
    if (start && start.type === 'step.start') {
      expect(start.title).toContain('读取');
    }
    const update = ev.find((e) => e.type === 'step.update');
    expect(update).toMatchObject({ status: 'done' });
    if (update && update.type === 'step.update' && start && start.type === 'step.start') {
      expect(update.id).toBe(start.id);
    }
  });

  test('最终响应进入 text.done，result 触发 run.end', () => {
    const ev = parseFile('read-only.jsonl');
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('OK'))).toBe(true);
    expect(ev.at(-1)).toEqual({ type: 'run.end', ok: true, error: undefined });
  });

  test('未知行/畸形行被安全忽略', () => {
    expect(codebuddyProvider.parseLine('{"type":"weird.future"}')).toEqual([]);
    expect(codebuddyProvider.parseLine('not json')).toEqual([]);
    expect(codebuddyProvider.parseLine('')).toEqual([]);
  });

  test('buildTurn 参数齐全，首轮带 --session-id，续轮带 --resume', () => {
    const first = codebuddyProvider.buildTurn(ctx('hello'));
    expect(first.cmd).toEqual(expect.arrayContaining(['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--permission-mode', 'default']));
    expect(first.cmd).toEqual(expect.arrayContaining(['--session-id', ctx('x').sessionId]));
    expect(first.cmd).toEqual(expect.arrayContaining(['--mcp-config', '/tmp/mcp.json', '--settings', '/tmp/settings.json']));
    expect(first.cmd).toContain('--append-system-prompt');
    expect(first.stdin).toContain('"type":"user"');
    expect(first.stdin).toContain('hello');

    const second = codebuddyProvider.buildTurn({ ...ctx('again'), round: 1 });
    expect(second.cmd).toEqual(expect.arrayContaining(['--resume', ctx('x').sessionId]));
    expect(second.cmd).not.toContain('--session-id');
  });

  test('encodeHookDecision 输出 CodeBuddy/Claude 兼容格式', () => {
    expect(codebuddyProvider.encodeHookDecision('allow', '')).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: '' },
    });
    expect(codebuddyProvider.encodeHookDecision('deny', '不行')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: '不行' },
    });
  });
});
