import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendAudit, readAudit, writeJsonAtomic, readJson } from '../src/store';
import { DEFAULT_CONFIG, loadConfig, saveConfig } from '../src/config';
import { paths, safeSessionId } from '../src/paths';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'lb-test-'));
}

describe('audit store', () => {
  test('appendAudit 追加 JSONL，readAudit 按顺序读回', () => {
    const file = join(tempDir(), 'audit.jsonl');
    appendAudit({ ts: 1, provider: 'codebuddy', tool: 'Read', summary: 'a', decision: 'allow', source: 'auto' }, file);
    appendAudit({ ts: 2, provider: 'claude', tool: 'Bash', summary: 'b', decision: 'deny', source: 'hard-rule' }, file);
    const rows = readAudit(file);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ tool: 'Read', decision: 'allow' });
    expect(rows[1]).toMatchObject({ tool: 'Bash', decision: 'deny', source: 'hard-rule' });
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);
  });

  test('readAudit 对不存在的文件返回空数组', () => {
    expect(readAudit(join(tempDir(), 'missing.jsonl'))).toEqual([]);
  });
});

describe('json atomic store', () => {
  test('writeJsonAtomic / readJson 往返', () => {
    const file = join(tempDir(), 'x.json');
    writeJsonAtomic(file, { a: 1 });
    expect(readJson<{ a: number }>(file)).toEqual({ a: 1 });
  });
});

describe('config', () => {
  test('默认 appearance = system，hotkey = Alt+Shift+Space', () => {
    const file = join(tempDir(), 'config.json');
    const cfg = loadConfig(file);
    expect(cfg).toEqual(DEFAULT_CONFIG);
    expect(cfg.appearance).toBe('system');
    expect(cfg.hotkey).toBe('Alt+Shift+Space');
  });
  test('saveConfig 合并 patch 并落盘；非法 appearance 被忽略；hotkey 支持保存与修剪', () => {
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
    // 空 hotkey 不清空已有值
    expect(saveConfig({ hotkey: '   ' }, file).hotkey).toBe('Alt+Shift+L');
    writeFileSync(file, JSON.stringify({ appearance: 'rainbow' }));
    expect(loadConfig(file).appearance).toBe('system');
    expect(loadConfig(file).hotkey).toBe('Alt+Shift+Space');
  });
  test('saveConfig 支持按 Agent 保存模型并清理空条目', () => {
    const file = join(tempDir(), 'config.json');
    const saved = saveConfig({ providers: { claude: { model: 'sonnet' }, codex: { model: '  ' }, codebuddy: { model: 'glm-5.3', args: ['--fast'] } } }, file);
    expect(saved.providers).toEqual({ claude: { model: 'sonnet' }, codebuddy: { model: 'glm-5.3', args: ['--fast'] } });
    expect(loadConfig(file).providers).toEqual(saved.providers);
    // 清空模型后条目被移除
    const cleared = saveConfig({ providers: { claude: {} } }, file);
    expect(cleared.providers).toEqual({});
  });
});

describe('paths', () => {
  test('safeSessionId 清理路径分隔符', () => {
    expect(safeSessionId('../etc/passwd')).not.toContain('/');
    expect(safeSessionId('')).toBe('default');
  });
  test('上传/输出目录被创建且可用临时 LITEBUDDY_HOME 覆盖', () => {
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
