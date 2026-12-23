import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLog } from '../src/decisions';
import { DreamRunner, memoryStateFor, msUntilNextDream, runDream, localDateString } from '../src/dream';
import { MemoryStore } from '../src/memory';
import { startHookServer } from '../src/hooks';
import { PolicyGuard } from '../src/policy';
import { ApprovalQueue } from '../src/approvals';
import { Notifier } from '../src/notify';
import { buildMemoryTools } from '../src/tools/memory';
import { createMcpServer } from '../src/mcp-server';
import type { ServerMsg } from '../src/protocol';

function tempPaths(maxEntries = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'lb-dream-'));
  const memoryFile = join(dir, 'MEMORY.md');
  const soulFile = join(dir, 'SOUL.md');
  const decisionsFile = join(dir, 'decisions.jsonl');
  const stateFile = join(dir, 'dream-state.json');
  const logFile = join(dir, 'DREAM.md');
  const memory = new MemoryStore({ memoryFile, soulFile, maxEntries });
  const decisions = new DecisionLog(decisionsFile);
  return { dir, memoryFile, soulFile, decisionsFile, stateFile, logFile, memory, decisions };
}

describe('DecisionLog', () => {
  test('appends decisions, validates fields, keeps ts monotonic and supports pending', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-dec-'));
    const log = new DecisionLog(join(dir, 'decisions.jsonl'));
    const a = log.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: ' Report-Format ', category: 'preference', decision: ' Uses paragraph-style text for weekly reports ', context: 'Boss reads on phone' });
    const b = log.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: 'Bold key points in weekly reports' });
    expect(a.topic).toBe('report-format');
    expect(a.decision).toBe('Uses paragraph-style text for weekly reports');
    expect(a.category).toBe('preference');
    expect(b.ts).toBeGreaterThan(a.ts);
    expect(log.list()).toHaveLength(2);
    expect(log.pending(0)).toHaveLength(2);
    expect(log.pending(a.ts)).toHaveLength(1);

    expect(() => log.append({ source: 'conversation', topic: '  ', category: 'preference', decision: 'x' })).toThrow(/topic/);
    expect(() => log.append({ source: 'conversation', topic: 't', category: 'bad', decision: 'x' })).toThrow(/category/);
    expect(() => log.append({ source: 'conversation', topic: 't', category: 'preference', decision: '  ' })).toThrow(/required/);
  });

  test('malformed lines are ignored', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-dec-'));
    const file = join(dir, 'decisions.jsonl');
    writeFileSync(file, 'not json\n' + JSON.stringify({ id: 'd1', ts: 10, date: '2026-01-01', source: 'conversation', topic: 'x', category: 'decision', decision: 'ok' }) + '\n');
    const log = new DecisionLog(file);
    expect(log.list()).toHaveLength(1);
    expect(log.list()[0].topic).toBe('x');
  });
});

describe('Dream', () => {
  test('msUntilNextDream points at the next 03:00 local time', () => {
    const before = new Date(2026, 11, 23, 2, 0, 0);
    const nextBefore = new Date(before.getTime() + msUntilNextDream(before));
    expect([nextBefore.getDate(), nextBefore.getHours(), nextBefore.getMinutes()]).toEqual([23, 3, 0]);
    const after = new Date(2026, 11, 23, 4, 0, 0);
    const nextAfter = new Date(after.getTime() + msUntilNextDream(after));
    expect([nextAfter.getDate(), nextAfter.getHours(), nextAfter.getMinutes()]).toEqual([24, 3, 0]);
    expect(localDateString(new Date(2026, 0, 5, 23, 0, 0))).toBe('2026-01-05');
  });

  test('runDream distills by topic: add, skip one-off approvals, update same topic without stacking, logs and watermark', () => {
    const p = tempPaths();
    p.decisions.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: 'Uses paragraph-style text for weekly reports, not tables', context: 'Boss reads on phone' });
    p.decisions.append({ sessionId: 's2', provider: 'claude', source: 'conversation', topic: 'package-manager', category: 'decision', decision: 'Uses Bun as package manager' });
    p.decisions.append({ sessionId: 's3', provider: 'codebuddy', source: 'approval', topic: 'approval-bash', category: 'decision', decision: 'Allowed terminal command: rm -rf /tmp/x' });

    const now = new Date(2026, 11, 24, 3, 0, 0);
    const first = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now });
    expect(first.summary).toMatchObject({ decisions: 3, topics: 2, added: 2, updated: 0, unchanged: 0, skippedOneOff: 1, skippedFull: 0 });
    expect(first.summary.date).toBe('2026-12-24');
    expect(p.memory.list().map((e) => e.text).sort()).toEqual(['Uses Bun as package manager', 'Uses paragraph-style text for weekly reports, not tables'].sort());
    expect(existsSync(p.logFile)).toBe(true);
    const log = readFileSync(p.logFile, 'utf8');
    expect(log).toContain('## 2026-12-24 03:00');
    expect(log).toContain('skipped one-off 1');
    expect(log).toContain('Uses paragraph-style text');
    expect(log).not.toContain('rm -rf /tmp/x');
    const firstWatermark = first.state.watermark;
    expect(firstWatermark).toBeGreaterThan(0);
    expect(memoryStateFor(p.memory, p.decisions, p.stateFile).pendingDecisions).toBe(0);
    expect(memoryStateFor(p.memory, p.decisions, p.stateFile).lastDream?.added).toBe(2);

    const reportEntry = p.memory.list().find((e) => e.text.includes('weekly reports'))!;

    // New decision on same topic: update original entry (id unchanged)
    p.decisions.append({ sessionId: 's4', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: 'Uses paragraph-style text with subheadings for weekly reports, not tables' });
    const second = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 25, 3, 0, 0) });
    expect(second.summary).toMatchObject({ decisions: 1, topics: 1, added: 0, updated: 1 });
    expect(second.state.watermark).toBeGreaterThan(firstWatermark);
    const after = p.memory.list();
    expect(after).toHaveLength(2);
    const updated = after.find((e) => e.id === reportEntry.id)!;
    expect(updated.text).toBe('Uses paragraph-style text with subheadings for weekly reports, not tables');
    expect(updated.date).toBe('2026-12-25');

    // Watermark unchanged with no new decisions
    const third = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 26, 3, 0, 0) });
    expect(third.summary.decisions).toBe(0);
    expect(third.state.watermark).toBe(second.state.watermark);
  });

  test('merges duplicate text; repeated approvals can be distilled; skips when full without deleting memory', () => {
    const p = tempPaths(1);
    p.decisions.append({ source: 'conversation', topic: 'a', category: 'preference', decision: 'Prefers conclusion first' });
    p.decisions.append({ source: 'conversation', topic: 'b', category: 'preference', decision: 'Prefers conclusion first' });
    const first = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 24, 3, 0, 0) });
    expect(first.summary.added).toBe(1);
    expect(first.summary.unchanged).toBe(1);
    expect(p.memory.list()).toHaveLength(1);

    // Full capacity: new topic skipped, old memory kept
    p.decisions.append({ source: 'conversation', topic: 'c', category: 'decision', decision: 'Another memory' });
    const full = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 25, 3, 0, 0) });
    expect(full.summary.skippedFull).toBe(1);
    expect(p.memory.list()).toHaveLength(1);
    expect(readFileSync(p.logFile, 'utf8')).toContain('skipped full 1');

    // Same approval topic must appear twice to be distilled
    p.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: 'User allowed terminal command: ls' });
    p.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: 'User allowed terminal command: pwd' });
    const p2 = tempPaths();
    p2.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: 'User allowed terminal command: ls' });
    p2.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: 'User allowed terminal command: pwd' });
    const repeated = runDream({ memory: p2.memory, decisions: p2.decisions, stateFile: p2.stateFile, logFile: p2.logFile, now: new Date(2026, 11, 24, 3, 0, 0) });
    expect(repeated.summary.skippedOneOff).toBe(0);
    expect(repeated.summary.added).toBe(1);
    expect(p2.memory.list()[0].text).toContain('pwd');
  });

  test('DreamRunner catches up on decisions before 03:00 on startup', () => {
    const p = tempPaths();
    // Last night's decision (before today's 03:00)
    const oldTs = new Date(2026, 11, 22, 22, 0, 0).getTime();
    writeFileSync(
      p.decisionsFile,
      JSON.stringify({ id: 'd1', ts: oldTs, date: '2026-12-22', source: 'conversation', topic: 'report-format', category: 'preference', decision: 'Weekly reports should not use tables' }) + '\n'
    );
    const runner = new DreamRunner({
      memory: p.memory,
      decisions: p.decisions,
      stateFile: p.stateFile,
      logFile: p.logFile,
      now: () => new Date(2026, 11, 23, 9, 0, 0),
    });
    runner.start();
    runner.stop();
    expect(p.memory.list()).toHaveLength(1);
    expect(p.memory.list()[0].text).toBe('Weekly reports should not use tables');
  });
});

describe('/decision/record and MCP decision_record', () => {
  test('hook endpoint records conversation decisions and broadcasts memory.state pending count', async () => {
    const p = tempPaths();
    const msgs: ServerMsg[] = [];
    const approvals = new ApprovalQueue({ timeoutMs: 3000, notifier: new Notifier(), broadcast: (m) => msgs.push(m) });
    const memoryState = () => memoryStateFor(p.memory, p.decisions, p.stateFile);
    const srv = startHookServer({
      token: 'tok',
      guard: new PolicyGuard(),
      approvals,
      memory: p.memory,
      decisions: p.decisions,
      memoryState,
      audit: () => {},
      broadcast: (m) => msgs.push(m),
    });
    try {
      const post = (body: unknown, token = 'tok') =>
        fetch(`${srv.url}/decision/record`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-lb-token': token },
          body: JSON.stringify(body),
        });
      const res = await post({ provider: 'codebuddy', sessionId: 's1', topic: 'report-format', category: 'preference', decision: 'Uses paragraph-style text for weekly reports' });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { ok: boolean; record: { id: string; topic: string } };
      expect(data.ok).toBe(true);
      expect(data.record.topic).toBe('report-format');
      expect(p.decisions.list()).toHaveLength(1);
      expect(msgs.some((m) => m.type === 'memory.state' && m.pendingDecisions === 1 && m.entries.length === 0)).toBe(true);

      expect((await post({ topic: '', category: 'preference', decision: 'x' })).status).toBe(400);
      expect((await post({ topic: 'x', category: 'preference', decision: 'x' }, 'bad')).status).toBe(401);
      expect(p.memory.list()).toHaveLength(0);
    } finally {
      srv.stop();
    }
  });

  test('MCP tools include decision_record and forward to daemon', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const fake = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as Record<string, unknown>;
        seen.push(body);
        return Response.json({ ok: true, record: { id: 'd_x', ts: 1, topic: body.topic, category: body.category, decision: body.decision } });
      },
    });
    try {
      const tools = buildMemoryTools({ daemonUrl: `http://127.0.0.1:${fake.port}`, token: 'tok', provider: 'codebuddy', sessionId: 's1' });
      expect(tools.map((t) => t.name)).toEqual(['decision_record', 'memory_propose']);
      const proposeSchema = tools[1].inputSchema as { properties: { action: { enum: string[] } } };
      expect(proposeSchema.properties.action.enum).not.toContain('add');
      const mcp = createMcpServer({ tools, authorize: async () => ({ allow: true }) });
      const res = await mcp.handle({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'decision_record', arguments: { topic: 'report-format', category: 'preference', decision: 'Uses paragraph-style text for weekly reports', context: 'Read on phone' } },
      });
      expect((res?.result as { isError?: boolean }).isError).toBeUndefined();
      expect(seen[0]).toMatchObject({ provider: 'codebuddy', sessionId: 's1', topic: 'report-format', category: 'preference', decision: 'Uses paragraph-style text for weekly reports', context: 'Read on phone' });
    } finally {
      fake.stop(true);
    }
  });
});
