import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_TEXT_LEN, MemoryStore } from '../src/memory';
import { SessionStore } from '../src/session-store';
import { startHookServer } from '../src/hooks';
import { PolicyGuard } from '../src/policy';
import { ApprovalQueue } from '../src/approvals';
import { Notifier } from '../src/notify';
import type { ServerMsg } from '../src/protocol';

function makeStore(maxEntries = 60) {
  const dir = mkdtempSync(join(tmpdir(), 'lb-mem-'));
  return new MemoryStore({ memoryFile: join(dir, 'MEMORY.md'), soulFile: join(dir, 'SOUL.md'), maxEntries });
}

async function waitFor(cond: () => boolean, ms = 1500): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('waitFor timeout');
    await Bun.sleep(10);
  }
}

describe('MemoryStore', () => {
  test('初始化 SOUL.md 与 MEMORY.md；增删改查、去重与上限', () => {
    const store = makeStore(3);
    expect(readFileSync(store.soulFile, 'utf8')).toContain('进化不是腐化');
    expect(store.list()).toEqual([]);

    const e1 = store.add('preference', '  用户偏好  简洁的中文回答 ');
    expect(e1.text).toBe('用户偏好 简洁的中文回答');
    expect(e1.category).toBe('preference');
    expect(e1.id).toMatch(/^m_/);
    expect(e1.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(readFileSync(store.memoryFile, 'utf8')).toContain(`<!-- id=${e1.id} -->`);

    // 去重（忽略空白与大小写）
    expect(() => store.add('preference', '用户偏好 简洁的中文回答')).toThrow(/已经存在/);

    const e2 = store.add('workflow', '周报先跑单测再整理结论');
    const e3 = store.add('decision', '所有新项目默认使用 Bun');
    expect(store.list()).toHaveLength(3);
    // 超过上限
    expect(() => store.add('profile', '第四条记忆')).toThrow(/上限/);

    // 更新
    const updated = store.update(e2.id, { text: '周报先跑单测，再按结论优先整理', category: 'decision' });
    expect(updated.category).toBe('decision');
    expect(store.get(e2.id)?.text).toContain('结论优先');
    // 更新不能造成重复
    expect(() => store.update(e2.id, { text: e3.text })).toThrow(/相同内容/);

    // resolve 支持 id 或文本片段
    expect(store.resolve(e1.id)?.text).toBe(e1.text);
    expect(store.resolve('', '新项目默认使用 Bun')?.id).toBe(e3.id);
    expect(store.resolve('m_missing', '不存在的记忆')).toBeNull();

    // 删除
    store.remove(e1.id);
    expect(store.get(e1.id)).toBeNull();
    expect(() => store.remove('nope')).toThrow(/不存在/);
    expect(() => store.add('preference', 'x'.repeat(MAX_TEXT_LEN + 1))).toThrow(/过长/);
    expect(() => store.add('unknown' as never, 'x')).toThrow(/类别/);
  });

  test('TOML 之外的手工编辑也能解析；contextForPrompt 包含 SOUL、分类与 id', () => {
    const store = makeStore();
    writeFileSync(
      store.memoryFile,
      '# Memory\n\n## 工作流\n- 手动写下的流程\n- [2026-01-02] 带日期的流程\n\n## 偏好\n- [2026-02-03] 喜欢表格 <!-- id=keepme -->\n'
    );
    const entries = store.list();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ category: 'workflow', text: '手动写下的流程' });
    expect(entries[1]).toMatchObject({ category: 'workflow', date: '2026-01-02', text: '带日期的流程' });
    expect(entries[2]).toMatchObject({ category: 'preference', date: '2026-02-03', text: '喜欢表格', id: 'keepme' });

    const ctx = store.contextForPrompt();
    expect(ctx).toContain('<long-term-memory>');
    expect(ctx).toContain('工作原则（SOUL.md）');
    expect(ctx).toContain('手动写下的流程');
    expect(ctx).toContain('(id: keepme)');
    expect(ctx).toContain('### 偏好');
  });

  test('setSoul 更新并校验长度', () => {
    const store = makeStore();
    store.setSoul('# 新原则\n- 先给结论');
    expect(store.soul()).toContain('先给结论');
    expect(readFileSync(store.soulFile, 'utf8')).toContain('先给结论');
    expect(() => store.setSoul('   ')).toThrow(/不能为空/);
  });

  test('旧版默认 SOUL 自动迁移到 decision_record + Dream 版本；自定义 SOUL 保留', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-mem-mig-'));
    const soulFile = join(dir, 'SOUL.md');
    const memoryFile = join(dir, 'MEMORY.md');
    const legacy = '# LiteBuddy\n\n我是 LiteBuddy，一个住在 macOS 桌面的个人智能体。\n\n- 记忆变更必须得到用户明确授权：用户说「记住…」「忘掉…」「以后都…」，或在确认卡片中同意；绝不偷偷写入。\n';
    writeFileSync(soulFile, legacy);
    const migrated = new MemoryStore({ memoryFile, soulFile });
    expect(migrated.soul()).toContain('decision_record');
    expect(migrated.soul()).toContain('03:00');

    writeFileSync(soulFile, '# 我的自定义原则\n- 永远用英文回答\n');
    const custom = new MemoryStore({ memoryFile, soulFile });
    expect(custom.soul()).toContain('永远用英文回答');
  });
});

describe('memory approval / propose endpoint', () => {
  function setup() {
    const store = makeStore();
    const msgs: ServerMsg[] = [];
    const notes: ServerMsg[] = [];
    const notifier = new Notifier((m) => notes.push(m));
    const approvals = new ApprovalQueue({ timeoutMs: 5000, notifier, broadcast: (m) => msgs.push(m) });
    const srv = startHookServer({
      token: 'tok',
      guard: new PolicyGuard(),
      approvals,
      memory: store,
      audit: () => {},
      broadcast: (m) => msgs.push(m),
    });
    return { store, msgs, notes, approvals, srv };
  }

  const post = (url: string, body: unknown) =>
    fetch(`${url}/memory/propose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lb-token': 'tok' },
      body: JSON.stringify(body),
    });

  test('add 已禁用：新增记忆只能经 decision_record + Dream；update / forget / set_soul 仍需确认', async () => {
    const { store, msgs, approvals, srv } = setup();
    try {
      const addRes = await post(srv.url, { action: 'add', category: 'preference', text: '手动新增' });
      expect(addRes.status).toBe(400);
      expect(((await addRes.json()) as { reason: string }).reason).toContain('decision_record');
      expect(store.list()).toHaveLength(0);
      expect(approvals.pending()).toHaveLength(0);

      const badAction = await post(srv.url, { action: 'nope' });
      expect(badAction.status).toBe(400);

      const e = store.add('preference', '喜欢长回答');
      const updateP = post(srv.url, { action: 'update', id: e.id, text: '喜欢结论先行的短回答' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('更新长期记忆');
      expect(msgs.some((m) => m.type === 'memory.state')).toBe(false);
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await updateP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.get(e.id)?.text).toBe('喜欢结论先行的短回答');
      expect(msgs.some((m) => m.type === 'memory.state' && m.entries.length === 1)).toBe(true);

      const pending = post(srv.url, { action: 'forget', id: e.id });
      await waitFor(() => approvals.pending().length === 1);
      approvals.respond(approvals.pending()[0].id, 'deny');
      const denied = (await (await pending).json()) as { ok: boolean; reason: string };
      expect(denied.ok).toBe(false);
      expect(denied.reason).toContain('未同意');
      expect(store.list()).toHaveLength(1);
    } finally {
      srv.stop();
    }
  });

  test('update / forget / set_soul 经确认后生效', async () => {
    const { store, approvals, srv } = setup();
    try {
      const e = store.add('preference', '喜欢长回答');
      const updateP = post(srv.url, { action: 'update', id: e.id, text: '喜欢结论先行的短回答' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('更新长期记忆');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await updateP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.get(e.id)?.text).toBe('喜欢结论先行的短回答');

      const forgetP = post(srv.url, { action: 'forget', id: e.id });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('忘记一条长期记忆');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await forgetP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.list()).toHaveLength(0);

      const soulP = post(srv.url, { action: 'set_soul', text: '# LiteBuddy\n\n新的工作原则。' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('更新工作原则（SOUL.md）');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await soulP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.soul()).toContain('新的工作原则');
    } finally {
      srv.stop();
    }
  });
});

describe('PolicyGuard 保护长期记忆文件', () => {
  test('直接写 SOUL.md / MEMORY.md 或 shell 改写会被静默拒绝', () => {
    const home = process.env.HOME ?? '';
    const g = new PolicyGuard({ litebuddyHome: join(home, '.litebuddy') });
    expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${home}/.litebuddy/MEMORY.md` } })).toMatchObject({ decision: 'deny', source: 'hard-rule' });
    expect(g.decide({ provider: 'claude', tool: 'Edit', input: { file_path: `${home}/.litebuddy/SOUL.md` } }).decision).toBe('deny');
    expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'echo hi >> ~/.litebuddy/MEMORY.md' } }).decision).toBe('deny');
    expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'sed -i "s/a/b/" ~/.litebuddy/SOUL.md' } }).decision).toBe('deny');
    // 读取记忆与写产出仍然允许
    expect(g.decide({ provider: 'codebuddy', tool: 'Read', input: { file_path: `${home}/.litebuddy/MEMORY.md` } }).decision).toBe('allow');
    expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${home}/.litebuddy/outputs/s1/MEMORY.md` } }).decision).toBe('allow');
  });
});

describe('SessionStore.deleteAll', () => {
  test('删除全部会话与消息', () => {
    const store = new SessionStore(':memory:');
    const a = store.create('codebuddy', 'a');
    const b = store.create('claude', 'b');
    store.addMessage(a.id, 'user', 'hi');
    store.addMessage(b.id, 'user', 'yo');
    store.deleteAll();
    expect(store.list()).toEqual([]);
    expect(store.messages(a.id)).toEqual([]);
    expect(store.messages(b.id)).toEqual([]);
    store.close();
  });
});
