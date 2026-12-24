import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { appendTraceSignal, startTraceRun } from '../src/trace';

const prevHome = process.env.LITEBUDDY_HOME;
function useHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'lb-trace-'));
  process.env.LITEBUDDY_HOME = home;
  return home;
}

afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

function gzRows(file: string): any[] {
  return gunzipSync(readFileSync(file))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

const TINY_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(300, 7)]).toString('base64');

describe('TraceRun', () => {
  test('writes header/raw/end, keeps full tool data, externalizes images and redacts secrets', () => {
    const home = useHome();
    const run = startTraceRun({
      sessionId: 's-1',
      round: 0,
      cliSessionId: 'cli-1',
      nativeSessionId: 'native-1',
      provider: 'codebuddy',
      providerVersion: '1.2.3',
      model: 'sonnet',
      cwd: '/tmp/work',
      systemPrompt: 'You are litebuddy.',
      userText: 'hello token=abcdefghijklmno',
      attachments: [{ kind: 'file', name: 'a.txt', path: '/u/a.txt' }],
      replayed: false,
      priorMessages: [],
      cmd: ['codebuddy', '--append-system-prompt', 'You are litebuddy.', '--mcp-config', '/x/mcp.json'],
      stdin: '{"type":"user"}',
    });

    const assistantLine = {
      type: 'assistant',
      message: {
        id: 'm1',
        model: 'sonnet',
        content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__litebuddy__computer_click', input: { x: 12, y: 34 } }],
      },
    };
    const resultLine = {
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'tu1',
            content: [
              { type: 'text', text: 'clicked ok' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: TINY_PNG } },
            ],
          },
        ],
      },
    };
    run.appendRaw(JSON.stringify(assistantLine));
    run.appendRaw(JSON.stringify(resultLine));
    run.appendRaw('non-json stderr-ish line Bearer abcdefghijklmnop');
    run.appendRaw('{"broken');
    run.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 12, stderrTail: 'leak sk-abcdefghijklmnop' });

    const files = filesUnder(join(home, 'traces', 'runs'));
    expect(files).toHaveLength(1);
    const rows = gzRows(files[0]);
    const header = rows[0];
    expect(header).toMatchObject({
      t: 'header',
      schema: 'lb.trace/v1',
      runId: run.runId,
      sessionId: 's-1',
      cliSessionId: 'cli-1',
      nativeSessionId: 'native-1',
      provider: 'codebuddy',
      providerVersion: '1.2.3',
      model: 'sonnet',
      replayed: false,
    });
    expect(header.systemPrompt).toBe('You are litebuddy.');
    expect(header.userText).toBe('hello token=[REDACTED]');
    expect(header.cmd).toEqual(['codebuddy', '--append-system-prompt', '<systemPrompt>', '--mcp-config', '/x/mcp.json']);

    const raw = rows.filter((r) => r.t === 'raw');
    expect(raw).toHaveLength(4);
    expect(raw[0].line).toEqual(assistantLine);
    const toolBlocks = raw[1].line.message.content[0].content;
    expect(toolBlocks[0]).toEqual({ type: 'text', text: 'clicked ok' });
    expect(toolBlocks[1].type).toBe('image_ref');
    expect(toolBlocks[1].path).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
    expect(typeof toolBlocks[1].sha256).toBe('string');
    // image bytes stored once under traces/assets
    const assets = filesUnder(join(home, 'traces', 'assets'));
    expect(assets).toHaveLength(1);
    expect(readFileSync(assets[0]).toString('base64')).toBe(TINY_PNG);
    // non-JSON and broken JSON lines are kept as redacted text
    expect(raw[2].line).toBe('non-json stderr-ish line Bearer [REDACTED]');
    expect(raw[3].line).toBe('{"broken');

    const end = rows[rows.length - 1];
    expect(end).toMatchObject({ t: 'end', exitCode: 0, ok: true, aborted: false, durationMs: 12 });
    expect(end.stderrTail).toBe('leak [REDACTED_KEY]');
    expect(rows.filter((r) => r.t === 'end')).toHaveLength(1);
  });

  test('ignores appended lines after finish and never throws on bad input', () => {
    const home = useHome();
    const run = startTraceRun({
      sessionId: 's-2',
      round: 0,
      cliSessionId: 'n',
      provider: 'claude',
      cwd: '/tmp',
      systemPrompt: 'sys',
      userText: 'hi',
      attachments: [],
      replayed: false,
      priorMessages: [],
      cmd: ['claude'],
    });
    run.finish({ exitCode: 0, ok: true, aborted: false, durationMs: 1 });
    run.finish({ exitCode: 1, ok: false, aborted: true, durationMs: 2 });
    run.appendRaw('after-finish');
    const file = filesUnder(join(home, 'traces', 'runs'))[0];
    const rows = gzRows(file);
    expect(rows.filter((r) => r.t === 'end')).toHaveLength(1);
    expect(rows[rows.length - 1].ok).toBe(true);
  });
});

describe('trace signals', () => {
  test('appends rewind and provider switch signals as JSONL', () => {
    const home = useHome();
    appendTraceSignal({ kind: 'rewind', sessionId: 's-1', beforeUserIndex: 1 });
    appendTraceSignal({ kind: 'provider_switch', sessionId: 's-1', from: 'claude', to: 'codebuddy' });
    const file = join(home, 'traces', 'signals.jsonl');
    expect(existsSync(file)).toBe(true);
    const rows = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ t: 'signal', kind: 'rewind', sessionId: 's-1', beforeUserIndex: 1 });
    expect(rows[1]).toMatchObject({ kind: 'provider_switch', from: 'claude', to: 'codebuddy' });
  });
});
