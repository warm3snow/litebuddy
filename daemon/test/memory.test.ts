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
  test('initializes SOUL.md and MEMORY.md; add/update/delete, dedupe and limit', () => {
    const store = makeStore(3);
    expect(readFileSync(store.soulFile, 'utf8')).toContain('evolution, not decay');
    expect(store.list()).toEqual([]);

    const e1 = store.add('preference', '  User prefers  concise answers ');
    expect(e1.text).toBe('User prefers concise answers');
    expect(e1.category).toBe('preference');
    expect(e1.id).toMatch(/^m_/);
    expect(e1.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(readFileSync(store.memoryFile, 'utf8')).toContain(`<!-- id=${e1.id} -->`);

    // Dedupe (ignores whitespace and case)
    expect(() => store.add('preference', 'User prefers concise answers')).toThrow(/already exists/);

    const e2 = store.add('workflow', 'Run tests before writing the weekly report');
    const e3 = store.add('decision', 'Use Bun by default for new projects');
    expect(store.list()).toHaveLength(3);
    // Exceeds limit
    expect(() => store.add('profile', 'Fourth memory entry')).toThrow(/limit/);

    // Update
    const updated = store.update(e2.id, { text: 'Run tests first, then lead the weekly report with conclusions', category: 'decision' });
    expect(updated.category).toBe('decision');
    expect(store.get(e2.id)?.text).toContain('lead the weekly report');
    // Update cannot create duplicates
    expect(() => store.update(e2.id, { text: e3.text })).toThrow(/same content/);

    // resolve supports id or text fragment
    expect(store.resolve(e1.id)?.text).toBe(e1.text);
    expect(store.resolve('', 'Use Bun by default')?.id).toBe(e3.id);
    expect(store.resolve('m_missing', 'nonexistent memory')).toBeNull();

    // Delete
    store.remove(e1.id);
    expect(store.get(e1.id)).toBeNull();
    expect(() => store.remove('nope')).toThrow(/not found/);
    expect(() => store.add('preference', 'x'.repeat(MAX_TEXT_LEN + 1))).toThrow(/too long/);
    expect(() => store.add('unknown' as never, 'x')).toThrow(/category/);
  });

  test('parses manual edits outside toml; contextForPrompt includes SOUL, categories and ids', () => {
    const store = makeStore();
    writeFileSync(
      store.memoryFile,
      '# Memory\n\n## Workflows\n- Handwritten workflow\n- [2026-01-02] Dated workflow\n\n## Preferences\n- [2026-02-03] Likes tables <!-- id=keepme -->\n'
    );
    const entries = store.list();
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({ category: 'workflow', text: 'Handwritten workflow' });
    expect(entries[1]).toMatchObject({ category: 'workflow', date: '2026-01-02', text: 'Dated workflow' });
    expect(entries[2]).toMatchObject({ category: 'preference', date: '2026-02-03', text: 'Likes tables', id: 'keepme' });

    const ctx = store.contextForPrompt();
    expect(ctx).toContain('<long-term-memory>');
    expect(ctx).toContain('Working principles (SOUL.md)');
    expect(ctx).toContain('Handwritten workflow');
    expect(ctx).toContain('(id: keepme)');
    expect(ctx).toContain('### Preferences');
  });

  test('setSoul updates and validates length', () => {
    const store = makeStore();
    store.setSoul('# New principles\n- Lead with the conclusion');
    expect(store.soul()).toContain('Lead with the conclusion');
    expect(readFileSync(store.soulFile, 'utf8')).toContain('Lead with the conclusion');
    expect(() => store.setSoul('   ')).toThrow(/cannot be empty/);
  });

  test('legacy default SOUL auto-migrates to decision_record + Dream version; custom SOUL kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-mem-mig-'));
    const soulFile = join(dir, 'SOUL.md');
    const memoryFile = join(dir, 'MEMORY.md');
    const legacy = '# LiteBuddy\n\n\u6211\u662f LiteBuddy\uff0c\u4e00\u4e2a\u4f4f\u5728 macOS \u684c\u9762\u4e0a\u7684\u4e2a\u4eba\u667a\u80fd\u4f53\u3002\n\n## \u8bb0\u5fc6\u539f\u5219\uff08\u8fdb\u5316\u4e0d\u662f\u8150\u5316\uff09\n';
    writeFileSync(soulFile, legacy);
    const migrated = new MemoryStore({ memoryFile, soulFile });
    expect(migrated.soul()).toContain('decision_record');
    expect(migrated.soul()).toContain('03:00');

    writeFileSync(soulFile, '# My custom principles\n- Always answer in English\n');
    const custom = new MemoryStore({ memoryFile, soulFile });
    expect(custom.soul()).toContain('Always answer in English');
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

  test('add is disabled: new memory only via decision_record + Dream; update / forget / set_soul still require confirmation', async () => {
    const { store, msgs, approvals, srv } = setup();
    try {
      const addRes = await post(srv.url, { action: 'add', category: 'preference', text: 'Manual add' });
      expect(addRes.status).toBe(400);
      expect(((await addRes.json()) as { reason: string }).reason).toContain('decision_record');
      expect(store.list()).toHaveLength(0);
      expect(approvals.pending()).toHaveLength(0);

      const badAction = await post(srv.url, { action: 'nope' });
      expect(badAction.status).toBe(400);

      const e = store.add('preference', 'Likes long answers');
      const updateP = post(srv.url, { action: 'update', id: e.id, text: 'Likes short, conclusion-first answers' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('Update long-term memory');
      expect(msgs.some((m) => m.type === 'memory.state')).toBe(false);
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await updateP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.get(e.id)?.text).toBe('Likes short, conclusion-first answers');
      expect(msgs.some((m) => m.type === 'memory.state' && m.entries.length === 1)).toBe(true);

      const pending = post(srv.url, { action: 'forget', id: e.id });
      await waitFor(() => approvals.pending().length === 1);
      approvals.respond(approvals.pending()[0].id, 'deny');
      const denied = (await (await pending).json()) as { ok: boolean; reason: string };
      expect(denied.ok).toBe(false);
      expect(denied.reason).toContain('did not approve');
      expect(store.list()).toHaveLength(1);
    } finally {
      srv.stop();
    }
  });

  test('update / forget / set_soul take effect after confirmation', async () => {
    const { store, approvals, srv } = setup();
    try {
      const e = store.add('preference', 'Likes long answers');
      const updateP = post(srv.url, { action: 'update', id: e.id, text: 'Likes short, conclusion-first answers' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('Update long-term memory');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await updateP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.get(e.id)?.text).toBe('Likes short, conclusion-first answers');

      const forgetP = post(srv.url, { action: 'forget', id: e.id });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('Forget a long-term memory');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await forgetP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.list()).toHaveLength(0);

      const soulP = post(srv.url, { action: 'set_soul', text: '# LiteBuddy\n\nNew working principles.' });
      await waitFor(() => approvals.pending().length === 1);
      expect(approvals.pending()[0].title).toBe('Update working principles (SOUL.md)');
      approvals.respond(approvals.pending()[0].id, 'allow');
      expect(((await (await soulP).json()) as { ok: boolean }).ok).toBe(true);
      expect(store.soul()).toContain('New working principles');
    } finally {
      srv.stop();
    }
  });
});

describe('PolicyGuard protects long-term memory files', () => {
  test('direct writes to SOUL.md / MEMORY.md or shell rewrites are silently denied', () => {
    const home = process.env.HOME ?? '';
    const g = new PolicyGuard({ litebuddyHome: join(home, '.litebuddy') });
    expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${home}/.litebuddy/MEMORY.md` } })).toMatchObject({ decision: 'deny', source: 'hard-rule' });
    expect(g.decide({ provider: 'claude', tool: 'Edit', input: { file_path: `${home}/.litebuddy/SOUL.md` } }).decision).toBe('deny');
    expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'echo hi >> ~/.litebuddy/MEMORY.md' } }).decision).toBe('deny');
    expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'sed -i "s/a/b/" ~/.litebuddy/SOUL.md' } }).decision).toBe('deny');
    // Reading memory and writing artifacts are still allowed
    expect(g.decide({ provider: 'codebuddy', tool: 'Read', input: { file_path: `${home}/.litebuddy/MEMORY.md` } }).decision).toBe('allow');
    expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${home}/.litebuddy/outputs/s1/MEMORY.md` } }).decision).toBe('allow');
  });
});

describe('SessionStore.deleteAll', () => {
  test('deletes all sessions and messages', () => {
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
