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
  test('追加决策、校验字段、ts 单调递增并支持 pending', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-dec-'));
    const log = new DecisionLog(join(dir, 'decisions.jsonl'));
    const a = log.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: ' Report-Format ', category: 'preference', decision: ' 周报用分段文字 ', context: '领导手机看' });
    const b = log.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: '周报加粗重点' });
    expect(a.topic).toBe('report-format');
    expect(a.decision).toBe('周报用分段文字');
    expect(a.category).toBe('preference');
    expect(b.ts).toBeGreaterThan(a.ts);
    expect(log.list()).toHaveLength(2);
    expect(log.pending(0)).toHaveLength(2);
    expect(log.pending(a.ts)).toHaveLength(1);

    expect(() => log.append({ source: 'conversation', topic: '  ', category: 'preference', decision: 'x' })).toThrow(/topic/);
    expect(() => log.append({ source: 'conversation', topic: 't', category: 'bad', decision: 'x' })).toThrow(/类别/);
    expect(() => log.append({ source: 'conversation', topic: 't', category: 'preference', decision: '  ' })).toThrow(/不能为空/);
  });

  test('损坏行被忽略', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-dec-'));
    const file = join(dir, 'decisions.jsonl');
    writeFileSync(file, 'not json\n' + JSON.stringify({ id: 'd1', ts: 10, date: '2026-01-01', source: 'conversation', topic: 'x', category: 'decision', decision: 'ok' }) + '\n');
    const log = new DecisionLog(file);
    expect(log.list()).toHaveLength(1);
    expect(log.list()[0].topic).toBe('x');
  });
});

describe('Dream', () => {
  test('msUntilNextDream 指向下一个本地 03:00', () => {
    const before = new Date(2026, 11, 23, 2, 0, 0);
    const nextBefore = new Date(before.getTime() + msUntilNextDream(before));
    expect([nextBefore.getDate(), nextBefore.getHours(), nextBefore.getMinutes()]).toEqual([23, 3, 0]);
    const after = new Date(2026, 11, 23, 4, 0, 0);
    const nextAfter = new Date(after.getTime() + msUntilNextDream(after));
    expect([nextAfter.getDate(), nextAfter.getHours(), nextAfter.getMinutes()]).toEqual([24, 3, 0]);
    expect(localDateString(new Date(2026, 0, 5, 23, 0, 0))).toBe('2026-01-05');
  });

  test('runDream 按 topic 沉淀：新增、跳过一次性审批、同一 topic 更新而不堆叠、写日志与水位', () => {
    const p = tempPaths();
    p.decisions.append({ sessionId: 's1', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: '周报用分段文字，不用表格', context: '领导在手机上看' });
    p.decisions.append({ sessionId: 's2', provider: 'claude', source: 'conversation', topic: 'package-manager', category: 'decision', decision: '使用 Bun 作为包管理器' });
    p.decisions.append({ sessionId: 's3', provider: 'codebuddy', source: 'approval', topic: 'approval-bash', category: 'decision', decision: '允许执行终端命令：rm -rf /tmp/x' });

    const now = new Date(2026, 11, 24, 3, 0, 0);
    const first = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now });
    expect(first.summary).toMatchObject({ decisions: 3, topics: 2, added: 2, updated: 0, unchanged: 0, skippedOneOff: 1, skippedFull: 0 });
    expect(first.summary.date).toBe('2026-12-24');
    expect(p.memory.list().map((e) => e.text).sort()).toEqual(['使用 Bun 作为包管理器', '周报用分段文字，不用表格'].sort());
    expect(existsSync(p.logFile)).toBe(true);
    const log = readFileSync(p.logFile, 'utf8');
    expect(log).toContain('## 2026-12-24 03:00');
    expect(log).toContain('跳过一次性 1');
    expect(log).toContain('周报用分段文字');
    expect(log).not.toContain('rm -rf /tmp/x');
    const firstWatermark = first.state.watermark;
    expect(firstWatermark).toBeGreaterThan(0);
    expect(memoryStateFor(p.memory, p.decisions, p.stateFile).pendingDecisions).toBe(0);
    expect(memoryStateFor(p.memory, p.decisions, p.stateFile).lastDream?.added).toBe(2);

    const reportEntry = p.memory.list().find((e) => e.text.includes('周报'))!;

    // 同一 topic 新决策：更新原条目（id 不变）
    p.decisions.append({ sessionId: 's4', provider: 'codebuddy', source: 'conversation', topic: 'report-format', category: 'preference', decision: '周报用分段文字加小标题，不用表格' });
    const second = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 25, 3, 0, 0) });
    expect(second.summary).toMatchObject({ decisions: 1, topics: 1, added: 0, updated: 1 });
    expect(second.state.watermark).toBeGreaterThan(firstWatermark);
    const after = p.memory.list();
    expect(after).toHaveLength(2);
    const updated = after.find((e) => e.id === reportEntry.id)!;
    expect(updated.text).toBe('周报用分段文字加小标题，不用表格');
    expect(updated.date).toBe('2026-12-25');

    // 没有新决策时水位不变
    const third = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 26, 3, 0, 0) });
    expect(third.summary.decisions).toBe(0);
    expect(third.state.watermark).toBe(second.state.watermark);
  });

  test('重复文本合并；重复审批可沉淀；容量满时跳过而不删除已有记忆', () => {
    const p = tempPaths(1);
    p.decisions.append({ source: 'conversation', topic: 'a', category: 'preference', decision: '偏好先给结论' });
    p.decisions.append({ source: 'conversation', topic: 'b', category: 'preference', decision: '偏好先给结论' });
    const first = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 24, 3, 0, 0) });
    expect(first.summary.added).toBe(1);
    expect(first.summary.unchanged).toBe(1);
    expect(p.memory.list()).toHaveLength(1);

    // 容量已满：新主题被跳过，旧记忆保留
    p.decisions.append({ source: 'conversation', topic: 'c', category: 'decision', decision: '另一条记忆' });
    const full = runDream({ memory: p.memory, decisions: p.decisions, stateFile: p.stateFile, logFile: p.logFile, now: new Date(2026, 11, 25, 3, 0, 0) });
    expect(full.summary.skippedFull).toBe(1);
    expect(p.memory.list()).toHaveLength(1);
    expect(readFileSync(p.logFile, 'utf8')).toContain('容量已满跳过 1');

    // 同一审批主题出现两次才沉淀
    p.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: '用户允许执行终端命令：ls' });
    p.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: '用户允许执行终端命令：pwd' });
    const p2 = tempPaths();
    p2.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: '用户允许执行终端命令：ls' });
    p2.decisions.append({ source: 'approval', topic: 'approval-bash', category: 'decision', decision: '用户允许执行终端命令：pwd' });
    const repeated = runDream({ memory: p2.memory, decisions: p2.decisions, stateFile: p2.stateFile, logFile: p2.logFile, now: new Date(2026, 11, 24, 3, 0, 0) });
    expect(repeated.summary.skippedOneOff).toBe(0);
    expect(repeated.summary.added).toBe(1);
    expect(p2.memory.list()[0].text).toContain('pwd');
  });

  test('DreamRunner 启动时补跑错过的 03:00 决策', () => {
    const p = tempPaths();
    // 昨晚的决策（早于今天 03:00）
    const oldTs = new Date(2026, 11, 22, 22, 0, 0).getTime();
    writeFileSync(
      p.decisionsFile,
      JSON.stringify({ id: 'd1', ts: oldTs, date: '2026-12-22', source: 'conversation', topic: 'report-format', category: 'preference', decision: '周报不用表格' }) + '\n'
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
    expect(p.memory.list()[0].text).toBe('周报不用表格');
  });
});

describe('/decision/record 与 MCP decision_record', () => {
  test('hook 端点记录对话决策并广播 memory.state 待沉淀数', async () => {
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
      const res = await post({ provider: 'codebuddy', sessionId: 's1', topic: 'report-format', category: 'preference', decision: '周报用分段文字' });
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

  test('MCP 工具包含 decision_record 并转发到 daemon', async () => {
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
        params: { name: 'decision_record', arguments: { topic: 'report-format', category: 'preference', decision: '周报用分段文字', context: '手机阅读' } },
      });
      expect((res?.result as { isError?: boolean }).isError).toBeUndefined();
      expect(seen[0]).toMatchObject({ provider: 'codebuddy', sessionId: 's1', topic: 'report-format', category: 'preference', decision: '周报用分段文字', context: '手机阅读' });
    } finally {
      fake.stop(true);
    }
  });
});
