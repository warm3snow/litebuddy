import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { augmentedEnv, augmentedPath, commonBinDirs, findExecutable, parseShellPathOutput } from '../src/bin-path';

describe('bin-path (GUI restricted PATH support)', () => {
  test('augmentedPath keeps original PATH and appends common CLI dirs', () => {
    const p = augmentedPath(['/usr/bin', '/bin'].join(delimiter));
    const dirs = p.split(delimiter);
    expect(dirs.slice(0, 2)).toEqual(['/usr/bin', '/bin']);
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain(join(process.env.HOME ?? '', '.local', 'bin'));
    expect(dirs).toContain(join(process.env.HOME ?? '', '.bun', 'bin'));
    // No duplicates
    expect(new Set(dirs).size).toBe(dirs.length);

    // extraDirs come before augmented common dirs
    const p2 = augmentedPath('/usr/bin', ['/custom/bin']);
    expect(p2.split(delimiter)[1]).toBe('/custom/bin');
  });

  test('augmentedEnv keeps other env vars and sets augmented PATH', () => {
    const env = augmentedEnv({ PATH: ['/usr/bin', '/bin'].join(delimiter), HOME: '/Users/demo', LITEBUDDY_TOKEN: 'tok' });
    expect(env.HOME).toBe('/Users/demo');
    expect(env.LITEBUDDY_TOKEN).toBe('tok');
    expect(env.PATH.split(delimiter)).toContain('/usr/local/bin');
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

  test('commonBinDirs covers version managers and agent-specific install dirs', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-home-'));
    mkdirSync(join(home, '.nvm', 'versions', 'node', 'v20.10.0', 'bin'), { recursive: true });
    mkdirSync(join(home, '.nvm', 'versions', 'node', 'v22.3.0', 'bin'), { recursive: true });
    mkdirSync(join(home, '.local', 'share', 'mise', 'shims'), { recursive: true });
    mkdirSync(join(home, 'Library', 'pnpm'), { recursive: true });
    mkdirSync(join(home, '.opencode', 'bin'), { recursive: true });

    const dirs = commonBinDirs(home);
    expect(dirs).toContain(join(home, '.local', 'share', 'mise', 'shims'));
    expect(dirs).toContain(join(home, 'Library', 'pnpm'));
    expect(dirs).toContain(join(home, '.opencode', 'bin'));
    expect(dirs).toContain(join(home, '.nvm', 'versions', 'node', 'v22.3.0', 'bin'));
    expect(dirs).toContain(join(home, '.nvm', 'versions', 'node', 'v20.10.0', 'bin'));
    // Newest node version comes first so it wins when resolving CLIs
    expect(dirs.indexOf(join(home, '.nvm', 'versions', 'node', 'v22.3.0', 'bin'))).toBeLessThan(
      dirs.indexOf(join(home, '.nvm', 'versions', 'node', 'v20.10.0', 'bin'))
    );
  });

  test('parseShellPathOutput extracts PATH between markers despite shell noise', () => {
    const path = ['/opt/homebrew/bin', '/Users/demo/.nvm/versions/node/v22.3.0/bin', '/usr/bin'].join(delimiter);
    const raw = `welcome banner\n__LITEBUDDY_PATH_START__${path}__LITEBUDDY_PATH_END__\n`;
    expect(parseShellPathOutput(raw)).toEqual(path.split(delimiter));
    expect(parseShellPathOutput('no markers here')).toEqual([]);
    expect(parseShellPathOutput('__LITEBUDDY_PATH_START__relative:/usr/bin__LITEBUDDY_PATH_END__')).toEqual(['/usr/bin']);
  });
});
