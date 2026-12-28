import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactKind, collectArtifacts, deleteArtifact } from '../src/artifacts';

describe('collectArtifacts', () => {
  test('collects session outputs files and parses mentioned ~/.litebuddy paths', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-art-'));
    const prev = process.env.LITEBUDDY_HOME;
    process.env.LITEBUDDY_HOME = home;
    try {
      const out = join(home, 'outputs', 's1');
      mkdirSync(join(out, 'charts'), { recursive: true });
      writeFileSync(join(out, 'quarterly-report.md'), '# report');
      writeFileSync(join(out, 'charts', 'chart.png'), 'png-data');
      writeFileSync(join(home, '.hidden'), 'skip');
      const otherDir = join(home, 'outputs', 'other');
      mkdirSync(otherDir, { recursive: true });
      writeFileSync(join(otherDir, 'note.txt'), 'note');

      const items = collectArtifacts({
        sessionId: 's1',
        texts: [
          'Generated <code>~/.litebuddy/outputs/other/note.txt</code>; see also /etc/passwd.',
          `Mentioned again: ${join(out, 'quarterly-report.md')}`,
        ],
      });
      const names = items.map((a) => a.name).sort();
      expect(names).toEqual(['chart.png', 'note.txt', 'quarterly-report.md'].sort());
      const report = items.find((a) => a.name === 'quarterly-report.md')!;
      expect(report.kind).toBe('doc');
      expect(report.size).toBe(8);
      expect(report.path).toBe(realpathSync(join(out, 'quarterly-report.md')));
      expect(items.find((a) => a.name === 'chart.png')).toMatchObject({ kind: 'image' });
      expect(items.find((a) => a.name === 'note.txt')).toMatchObject({ kind: 'doc' });
      // Only accept files inside the litebuddy data directory
      expect(items.some((a) => a.path.includes('/etc/passwd'))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.LITEBUDDY_HOME;
      else process.env.LITEBUDDY_HOME = prev;
    }
  });

  test('ignores missing/out-of-scope paths; enforces limit; classifies extensions', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-art-'));
    const prev = process.env.LITEBUDDY_HOME;
    process.env.LITEBUDDY_HOME = home;
    try {
      const out = join(home, 'outputs', 's2');
      mkdirSync(out, { recursive: true });
      for (const name of ['a.pdf', 'b.xlsx', 'c.zip', 'd.ts', 'e.mp4', 'f.unknown']) writeFileSync(join(out, name), 'x');
      const items = collectArtifacts({ sessionId: 's2', texts: ['~/.litebuddy/outputs/s2/missing.txt ../escape.txt'], limit: 3 });
      expect(items).toHaveLength(3);
      expect(collectArtifacts({ sessionId: 's2', limit: 10 }).map((a) => a.kind).sort()).toEqual(
        ['archive', 'code', 'other', 'pdf', 'sheet', 'video'] as const as never
      );
      expect(artifactKind('x.PNG')).toBe('image');
      expect(artifactKind('x')).toBe('other');
    } finally {
      if (prev === undefined) delete process.env.LITEBUDDY_HOME;
      else process.env.LITEBUDDY_HOME = prev;
    }
  });
});

describe('deleteArtifact', () => {
  test('deletes one file inside outputs/uploads/workspace and leaves siblings intact', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-art-del-'));
    const prev = process.env.LITEBUDDY_HOME;
    process.env.LITEBUDDY_HOME = home;
    try {
      const out = join(home, 'outputs', 's1');
      const uploads = join(home, 'uploads', 's1');
      const workspace = join(home, 'workspace');
      mkdirSync(out, { recursive: true });
      mkdirSync(uploads, { recursive: true });
      mkdirSync(workspace, { recursive: true });
      const a = join(out, 'a.txt');
      const b = join(out, 'b.txt');
      const up = join(uploads, 'u.txt');
      const ws = join(workspace, 'w.txt');
      for (const p of [a, b, up, ws]) writeFileSync(p, 'x');

      deleteArtifact(a);
      expect(existsSync(a)).toBe(false);
      expect(existsSync(b)).toBe(true);

      deleteArtifact(up);
      expect(existsSync(up)).toBe(false);

      deleteArtifact(ws);
      expect(existsSync(ws)).toBe(false);

      expect(() => deleteArtifact(a)).toThrow('File not found');
    } finally {
      if (prev === undefined) delete process.env.LITEBUDDY_HOME;
      else process.env.LITEBUDDY_HOME = prev;
    }
  });

  test('refuses internal state, directories, outside files and symlink escapes', () => {
    const home = mkdtempSync(join(tmpdir(), 'lb-art-safe-'));
    const outside = mkdtempSync(join(tmpdir(), 'lb-art-out-'));
    const prev = process.env.LITEBUDDY_HOME;
    process.env.LITEBUDDY_HOME = home;
    try {
      const out = join(home, 'outputs', 's1');
      mkdirSync(out, { recursive: true });
      const soul = join(home, 'SOUL.md');
      const config = join(home, 'config.json');
      const secret = join(outside, 'secret.txt');
      writeFileSync(soul, 'rules');
      writeFileSync(config, '{}');
      writeFileSync(secret, 'secret');
      symlinkSync(secret, join(out, 'escape.txt'));

      expect(() => deleteArtifact(soul)).toThrow('Not allowed to delete this file');
      expect(() => deleteArtifact(config)).toThrow('Not allowed to delete this file');
      expect(() => deleteArtifact(join(home, 'outputs'))).toThrow('Not allowed to delete this file');
      expect(() => deleteArtifact(out)).toThrow('Not a file');
      expect(() => deleteArtifact(secret)).toThrow('Not allowed to delete this file');
      expect(() => deleteArtifact(join(out, 'escape.txt'))).toThrow('Not allowed to delete this file');
      expect(existsSync(soul)).toBe(true);
      expect(existsSync(config)).toBe(true);
      expect(existsSync(secret)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.LITEBUDDY_HOME;
      else process.env.LITEBUDDY_HOME = prev;
    }
  });
});
