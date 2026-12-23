import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { augmentedEnv, augmentedPath, commonBinDirs, findExecutable } from '../src/bin-path';

describe('bin-path (GUI restricted PATH support)', () => {
  test('augmentedPath keeps original PATH and appends common CLI dirs', () => {
    const p = augmentedPath('/usr/bin:/bin');
    const dirs = p.split(':');
    expect(dirs.slice(0, 2)).toEqual(['/usr/bin', '/bin']);
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain(join(process.env.HOME ?? '', '.local', 'bin'));
    expect(dirs).toContain(join(process.env.HOME ?? '', '.bun', 'bin'));
    // No duplicates
    expect(new Set(dirs).size).toBe(dirs.length);

    // extraDirs come before augmented common dirs
    const p2 = augmentedPath('/usr/bin', ['/custom/bin']);
    expect(p2.split(':')[1]).toBe('/custom/bin');
  });

  test('augmentedEnv keeps other env vars and sets augmented PATH', () => {
    const env = augmentedEnv({ PATH: '/usr/bin:/bin', HOME: '/Users/demo', LITEBUDDY_TOKEN: 'tok' });
    expect(env.HOME).toBe('/Users/demo');
    expect(env.LITEBUDDY_TOKEN).toBe('tok');
    expect(env.PATH.split(':')).toContain('/usr/local/bin');
    // Does not include undefined values
    const env2 = augmentedEnv({ PATH: '/usr/bin', EMPTY: undefined });
    expect('EMPTY' in env2).toBe(false);
  });

  test('findExecutable finds executables from extraDirs and common dirs under restricted PATH', () => {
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
    // Tries candidate names in order
    const stub = join(dir, 'cbc');
    writeFileSync(stub, '#!/bin/sh\nexit 0\n');
    chmodSync(stub, 0o755);
    expect(findExecutable(['missing-cli', 'cbc'], { path: '/usr/bin', extraDirs: [dir] })).toBe(stub);
    // Absolute paths are checked directly
    expect(findExecutable(exe, { path: '/usr/bin' })).toBe(exe);
  });

  test('commonBinDirs includes common codebuddy install locations', () => {
    const dirs = commonBinDirs('/Users/demo');
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain('/opt/homebrew/bin');
    expect(dirs).toContain('/Users/demo/.local/bin');
    expect(dirs).toContain('/Users/demo/.codebuddy/bin');
  });
});
