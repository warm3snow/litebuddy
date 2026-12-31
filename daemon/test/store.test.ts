import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { appendAudit, readAudit, writeJsonAtomic, readJson } from '../src/store';
import { DEFAULT_CONFIG, loadConfig, saveConfig } from '../src/config';
import { paths, safeSessionId } from '../src/paths';
import { SessionStore } from '../src/session-store';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'lb-test-'));
}

describe('audit store', () => {
  test('appendAudit appends JSONL and readAudit reads it back in order', () => {
    const file = join(tempDir(), 'audit.jsonl');
    appendAudit({ ts: 1, provider: 'codebuddy', tool: 'Read', summary: 'a', decision: 'allow', source: 'auto' }, file);
    appendAudit({ ts: 2, provider: 'claude', tool: 'Bash', summary: 'b', decision: 'deny', source: 'hard-rule' }, file);
    const rows = readAudit(file);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ tool: 'Read', decision: 'allow' });
    expect(rows[1]).toMatchObject({ tool: 'Bash', decision: 'deny', source: 'hard-rule' });
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  test('readAudit returns empty array for missing file', () => {
    expect(readAudit(join(tempDir(), 'missing.jsonl'))).toEqual([]);
  });
});

describe('json atomic store', () => {
  test('writeJsonAtomic / readJson round-trip', () => {
    const file = join(tempDir(), 'x.json');
    writeJsonAtomic(file, { a: 1 });
    expect(readJson<{ a: number }>(file)).toEqual({ a: 1 });
  });
});

describe('config', () => {
  test('default appearance = system, hotkey = Alt+Shift+Space', () => {
    const file = join(tempDir(), 'config.json');
    const cfg = loadConfig(file);
    expect(cfg).toEqual(DEFAULT_CONFIG);
    expect(cfg.appearance).toBe('system');
    expect(cfg.hotkey).toBe('Alt+Shift+Space');
  });
  test('saveConfig merges patch and persists; invalid appearance ignored; hotkey saved and trimmed', () => {
    const file = join(tempDir(), 'config.json');
    const next = saveConfig({ appearance: 'dark' }, file);
    expect(next.appearance).toBe('dark');
    expect(next.hotkey).toBe('Alt+Shift+Space');
    expect(loadConfig(file).appearance).toBe('dark');
    const again = loadConfig(file);
    expect(again.defaultProvider).toBe('codebuddy');
    const withHotkey = saveConfig({ hotkey: '  Alt+Shift+L  ' }, file);
    expect(withHotkey.hotkey).toBe('Alt+Shift+L');
    expect(loadConfig(file).hotkey).toBe('Alt+Shift+L');
    // Empty hotkey keeps existing value
    expect(saveConfig({ hotkey: '   ' }, file).hotkey).toBe('Alt+Shift+L');
    writeFileSync(file, JSON.stringify({ appearance: 'rainbow' }));
    expect(loadConfig(file).appearance).toBe('system');
    expect(loadConfig(file).hotkey).toBe('Alt+Shift+Space');
  });
  test('saveConfig saves per-agent models and drops empty entries', () => {
    const file = join(tempDir(), 'config.json');
    const saved = saveConfig({ providers: { claude: { model: 'sonnet' }, codex: { model: '  ' }, codebuddy: { model: 'glm-5.3', args: ['--fast'] } } }, file);
    expect(saved.providers).toEqual({ claude: { model: 'sonnet' }, codebuddy: { model: 'glm-5.3', args: ['--fast'] } });
    expect(loadConfig(file).providers).toEqual(saved.providers);
    // Clearing model removes the entry
    const cleared = saveConfig({ providers: { claude: {} } }, file);
    expect(cleared.providers).toEqual({});
  });
});

describe('paths', () => {
  test('safeSessionId sanitizes path separators', () => {
    expect(safeSessionId('../etc/passwd')).not.toContain('/');
    expect(safeSessionId('')).toBe('default');
  });
  test('upload/output dirs are created and honor temporary LITEBUDDY_HOME', () => {
    const prev = process.env.LITEBUDDY_HOME;
    const dir = tempDir();
    process.env.LITEBUDDY_HOME = dir;
    try {
      expect(paths.workspaceDir()).toBe(join(dir, 'workspace'));
      expect(paths.uploadsDir('s1')).toBe(join(dir, 'uploads', 's1'));
      expect(paths.outputsDir('s1')).toBe(join(dir, 'outputs', 's1'));
      expect(paths.configFile()).toBe(join(dir, 'config.json'));
    } finally {
      if (prev === undefined) delete process.env.LITEBUDDY_HOME;
      else process.env.LITEBUDDY_HOME = prev;
    }
  });
});

describe('SessionStore run_state', () => {
  test('new session defaults to idle and setRunState transitions persist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-'));
    const store = new SessionStore(join(dir, 'sessions.db'));
    const s = store.create('codebuddy', 't');
    expect(s.runState).toBe('idle');
    store.setRunState(s.id, 'running');
    expect(store.get(s.id)?.runState).toBe('running');
    store.setRunState(s.id, 'idle');
    expect(store.get(s.id)?.runState).toBe('idle');
    store.close();
  });

  test('recoverInterrupted marks stale running with native id as interrupted, without native id falls back to idle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-'));
    const store = new SessionStore(join(dir, 'sessions.db'));
    const a = store.create('codebuddy', 'a');
    const b = store.create('codebuddy', 'b');
    const c = store.create('codebuddy', 'c');
    for (const s of [a, b, c]) store.setRunState(s.id, 'running');
    store.setNativeSessionId(a.id, 'native-a');
    const interrupted = store.recoverInterrupted();
    expect(interrupted).toEqual([a.id]);
    expect(store.get(a.id)?.runState).toBe('interrupted');
    expect(store.get(b.id)?.runState).toBe('idle');
    expect(store.get(c.id)?.runState).toBe('idle');
    expect(store.recoverInterrupted()).toEqual([]);
    store.close();
  });

  test('list orders sessions by most recent activity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-order-'));
    const store = new SessionStore(join(dir, 'sessions.db'));
    const a = store.create('codebuddy', 'a');
    await new Promise((r) => setTimeout(r, 5));
    const b = store.create('codebuddy', 'b');
    expect(store.list().map((s) => s.id)).toEqual([b.id, a.id]);
    await new Promise((r) => setTimeout(r, 5));
    store.addMessage(a.id, 'user', 'hi');
    expect(store.list().map((s) => s.id)).toEqual([a.id, b.id]);
    store.close();
  });

  test('an old database without run_state column is discarded and recreated empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-old-'));
    const file = join(dir, 'sessions.db');
    const legacy = new Database(file, { create: true });
    legacy.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL, native_session_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);
    legacy.query("INSERT INTO sessions (id, provider, title, native_session_id, created_at) VALUES ('old', 'codebuddy', 'old', NULL, 1)").run();
    legacy.close();

    const store = new SessionStore(file);
    expect(store.list()).toEqual([]);
    const s = store.create('codebuddy', 'fresh');
    expect(s.runState).toBe('idle');
    store.close();
  });
});
