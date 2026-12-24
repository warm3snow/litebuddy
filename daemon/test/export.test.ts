import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTraceRun } from '../src/trace';
import { BASE_SYSTEM_PROMPT } from '../src/system-prompt';

const prevHome = process.env.LITEBUDDY_HOME;
const SCRIPT = join(import.meta.dir, '../../scripts/export-trajectories.ts');
const ROOT = join(import.meta.dir, '../..');

afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

const base = {
  cwd: '/tmp/work',
  systemPrompt: 'ORIGINAL CLI SYSTEM PROMPT',
  attachments: [],
  replayed: false,
  priorMessages: [],
  cmd: ['codebuddy', '--append-system-prompt', 'ORIGINAL CLI SYSTEM PROMPT'],
};

function line(obj: unknown): string {
  return JSON.stringify(obj);
}

function seedTraces(home: string): void {
  process.env.LITEBUDDY_HOME = home;
  {
    const r = startTraceRun({ ...base, sessionId: 'sessA', round: 0, cliSessionId: 'cli-A', provider: 'codebuddy', providerVersion: '1.0.0', model: 'sonnet', userText: '帮我点一下按钮' });
    r.appendRaw(line({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先点按钮' } } }));
    r.appendRaw(line({ type: 'assistant', message: { id: 'm1', model: 'sonnet', content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__litebuddy__computer_click', input: { x: 10, y: 20 } }] } }));
    r.appendRaw(line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'clicked' }] } }));
    r.appendRaw(line({ type: 'assistant', message: { id: 'm2', model: 'sonnet', content: [{ type: 'text', text: '点好了' }] } }));
    r.appendRaw(line({ type: 'result', subtype: 'success', is_error: false, result: '点好了', usage: { input_tokens: 100, output_tokens: 20 } }));
    r.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 1000 });
  }
  {
    const r = startTraceRun({ ...base, sessionId: 'sessA', round: 1, cliSessionId: 'cli-A', provider: 'codebuddy', providerVersion: '1.0.0', model: 'sonnet', userText: '再点一下' });
    r.appendRaw(line({ type: 'assistant', message: { id: 'm3', model: 'sonnet', content: [{ type: 'tool_use', id: 'tu2', name: 'mcp__litebuddy__computer_click', input: { x: 11, y: 21 } }] } }));
    r.appendRaw(line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'clicked again' }] } }));
    r.appendRaw(line({ type: 'assistant', message: { id: 'm4', model: 'sonnet', content: [{ type: 'text', text: '好了' }] } }));
    r.appendRaw(line({ type: 'result', subtype: 'success', is_error: false, result: '好了', usage: { input_tokens: 120, output_tokens: 15 } }));
    r.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 900 });
  }
  {
    const r = startTraceRun({ ...base, sessionId: 'sessA', round: 0, cliSessionId: 'cli-A2', provider: 'codebuddy', providerVersion: '1.0.0', model: 'sonnet', userText: '重来', replayed: true, priorMessages: [{ role: 'user', content: '旧消息' }] });
    r.appendRaw(line({ type: 'assistant', message: { id: 'r1', model: 'sonnet', content: [{ type: 'text', text: 'new attempt' }] } }));
    r.appendRaw(line({ type: 'result', subtype: 'success', is_error: false, result: 'new attempt' }));
    r.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 500 });
  }
  {
    const r = startTraceRun({ ...base, sessionId: 'sessB', round: 0, cliSessionId: 'cli-B', provider: 'claude', model: 'claude-x', userText: '做点事' });
    r.appendRaw(line({ type: 'assistant', message: { id: 'b1', model: 'claude-x', content: [{ type: 'text', text: 'failed' }] } }));
    r.finish({ exitCode: 1, ok: false, aborted: false, error: 'failed', durationMs: 300 });
  }
  {
    const r = startTraceRun({ ...base, sessionId: 'sessD', round: 1, cliSessionId: 'cli-D', nativeSessionId: 'native-D', provider: 'codebuddy', model: 'sonnet', userText: 'mid session' });
    r.appendRaw(line({ type: 'assistant', message: { id: 'd1', model: 'sonnet', content: [{ type: 'tool_use', id: 'td1', name: 'mcp__litebuddy__browser_open', input: { url: 'https://example.com' } }] } }));
    r.appendRaw(line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'td1', content: 'opened' }] } }));
    r.appendRaw(line({ type: 'assistant', message: { id: 'd2', model: 'sonnet', content: [{ type: 'text', text: 'ok' }] } }));
    r.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 200 });
  }
}

async function runExport(args: string[]): Promise<void> {
  const proc = Bun.spawn({
    cmd: [process.execPath, 'run', SCRIPT, ...args],
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`export failed (${code}): ${await new Response(proc.stderr).text()}`);
  }
}

describe('export-trajectories', () => {
  test('assembles multi-round episodes with unified system prompt and normalized tool names', async () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-export-'));
    seedTraces(home);
    const out = join(home, 'out');
    await runExport(['--home', home, '--out', out]);
    const file = join(out, 'sft.jsonl');
    expect(existsSync(file)).toBe(true);
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(rows).toHaveLength(1);
    const ep = rows[0];
    expect(ep.id).toBe('ep_sessA_1');
    expect(ep.messages[0]).toEqual({ role: 'system', content: BASE_SYSTEM_PROMPT });
    expect(ep.messages.map((m: any) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool', 'assistant']);
    expect(ep.messages[2].reasoning_content).toBe('先点按钮');
    expect(ep.messages[2].tool_calls[0].function).toEqual({ name: 'computer_click', arguments: JSON.stringify({ x: 10, y: 20 }) });
    expect(ep.messages[3]).toMatchObject({ role: 'tool', tool_call_id: 'tu1', content: 'clicked' });
    expect(ep.messages[5]).toEqual({ role: 'user', content: '再点一下' });
    expect(ep.tools.map((t: any) => t.function.name)).toEqual(['computer_click']);
    expect(ep.tools[0].function.parameters.properties.x).toBeDefined();
    expect(ep.quality).toMatchObject({ ok: true, runs: 2, steps: 2, toolErrors: 0, partial: false });
    expect(ep.metadata).toMatchObject({ sessionId: 'sessA', provider: 'codebuddy', model: 'sonnet', cliVersion: '1.0.0' });
    expect(ep.metadata.usage).toEqual({ input_tokens: 220, output_tokens: 35 });
  });

  test('filters failed, replayed and partial runs by default and includes them on request', async () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-export-'));
    seedTraces(home);
    const out = join(home, 'out-loose');
    await runExport(['--home', home, '--out', out, '--include-failed', '--include-partial', '--include-replayed', '--min-steps', '0']);
    const rows = readFileSync(join(out, 'sft.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    const sessions = rows.map((r) => r.metadata.sessionId).sort();
    expect(sessions).toEqual(['sessA', 'sessA', 'sessB', 'sessD']);
    const replayed = rows.find((r) => r.metadata.sessionId === 'sessA' && r.metadata.runIds.length === 1 && r.messages.length === 3);
    expect(replayed).toBeTruthy();
    const partial = rows.find((r) => r.metadata.sessionId === 'sessD');
    expect(partial.quality.partial).toBe(true);
  });
});
