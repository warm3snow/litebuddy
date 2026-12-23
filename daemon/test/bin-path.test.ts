import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { augmentedEnv, augmentedPath, commonBinDirs, findExecutable } from '../src/bin-path';

describe('bin-path (GUI restricted PATH support)', () => {
  test('augmentedPath 保留原 PATH 并补齐常见 CLI 目录', () => {
    const p = augmentedPath('/usr/bin:/bin');
    const dirs = p.split(':');
    expect(dirs.slice(0, 2)).toEqual(['/usr/bin', '/bin']);
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain(join(process.env.HOME ?? '', '.local', 'bin'));
    expect(dirs).toContain(join(process.env.HOME ?? '', '.bun', 'bin'));
    // 不重复
    expect(new Set(dirs).size).toBe(dirs.length);

    // extraDirs 排在补齐目录之前
    const p2 = augmentedPath('/usr/bin', ['/custom/bin']);
    expect(p2.split(':')[1]).toBe('/custom/bin');
  });

  test('augmentedEnv 保留其他环境变量并设置补齐后的 PATH', () => {
    const env = augmentedEnv({ PATH: '/usr/bin:/bin', HOME: '/Users/demo', LITEBUDDY_TOKEN: 'tok' });
    expect(env.HOME).toBe('/Users/demo');
    expect(env.LITEBUDDY_TOKEN).toBe('tok');
    expect(env.PATH.split(':')).toContain('/usr/local/bin');
    // 不含 undefined 值
    const env2 = augmentedEnv({ PATH: '/usr/bin', EMPTY: undefined });
    expect('EMPTY' in env2).toBe(false);
  });

  test('findExecutable 在受限 PATH 下也能从 extraDirs 与常见目录找到可执行文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-bin-'));
    const exe = join(dir, 'fake-cli');
    writeFileSync(exe, '#!/bin/sh\nexit 0\n');
    chmodSync(exe, 0o755);
    const notExe = join(dir, 'not-exe');
    writeFileSync(notExe, 'x');

    expect(findExecutable('fake-cli', { path: '/usr/bin:/bin', extraDirs: [dir] })).toBe(exe);
    expect(findExecutable('fake-cli', { path: '/usr/bin:/bin' })).toBeNull();
    expect(findExecutable('not-exe', { path: '/usr/bin:/bin', extraDirs: [dir] })).toBeNull();
    expect(findExecutable('whatever', { path: '', extraDirs: [dir] })).toBeNull();
    // 多个候选名依次尝试
    const stub = join(dir, 'cbc');
    writeFileSync(stub, '#!/bin/sh\nexit 0\n');
    chmodSync(stub, 0o755);
    expect(findExecutable(['missing-cli', 'cbc'], { path: '/usr/bin', extraDirs: [dir] })).toBe(stub);
    // 绝对路径直接判断
    expect(findExecutable(exe, { path: '/usr/bin' })).toBe(exe);
  });

  test('commonBinDirs 包含 codebuddy 常见安装位置', () => {
    const dirs = commonBinDirs('/Users/demo');
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain('/opt/homebrew/bin');
    expect(dirs).toContain('/Users/demo/.local/bin');
    expect(dirs).toContain('/Users/demo/.codebuddy/bin');
  });
});
