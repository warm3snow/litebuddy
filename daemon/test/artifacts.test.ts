import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactKind, collectArtifacts } from '../src/artifacts';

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
