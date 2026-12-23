import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Workspace } from '../src/workspace';
import { paths, safeSessionId } from '../src/paths';

const prevHome = process.env.LITEBUDDY_HOME;

function useTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lb-ws-'));
  process.env.LITEBUDDY_HOME = dir;
  return dir;
}

afterEach(() => {
  if (prevHome === undefined) delete process.env.LITEBUDDY_HOME;
  else process.env.LITEBUDDY_HOME = prevHome;
});

describe('Workspace', () => {
  test('ensure 创建 workspace / uploads / outputs / tmp / logs / agent-hooks', () => {
    const home = useTempHome();
    const ws = new Workspace();
    ws.ensure();
    for (const name of ['workspace', 'tmp', 'logs', 'agent-hooks']) {
      expect(existsSync(join(home, name))).toBe(true);
    }
    const sid = 's1';
    expect(ws.uploadsDir(sid)).toBe(join(home, 'uploads', 's1'));
    expect(ws.outputsDir(sid)).toBe(join(home, 'outputs', 's1'));
    expect(existsSync(ws.uploadsDir(sid))).toBe(true);
    expect(existsSync(ws.outputsDir(sid))).toBe(true);
    // outputs 可写
    const out = join(ws.outputsDir(sid), 'report.md');
    writeFileSync(out, '# report');
    expect(readFileSync(out, 'utf8')).toBe('# report');
  });

  test('stageUploads 复制到 uploads/<sessionId>/，保留中文与空格，重名递增，原文件不动', async () => {
    const home = useTempHome();
    const ws = new Workspace();
    ws.ensure();
    const srcDir = join(home, 'source');
    mkdirSync(srcDir, { recursive: true });
    const src = join(srcDir, '测试 文件.pdf');
    writeFileSync(src, 'PDF-CONTENT');

    const first = await ws.stageUploads('sess-1', [{ kind: 'pdf', path: src, name: '测试 文件.pdf' }]);
    const dest1 = join(home, 'uploads', 'sess-1', '测试 文件.pdf');
    expect(first[0]).toMatchObject({ kind: 'pdf', name: '测试 文件.pdf', path: dest1 });
    expect(readFileSync(dest1, 'utf8')).toBe('PDF-CONTENT');
    expect(existsSync(src)).toBe(true);

    const second = await ws.stageUploads('sess-1', [{ kind: 'pdf', path: src, name: '测试 文件.pdf' }]);
    expect(second[0].name).toBe('测试 文件 (2).pdf');
    expect(readFileSync(second[0].path, 'utf8')).toBe('PDF-CONTENT');

    const third = await ws.stageUploads('sess-1', [{ kind: 'pdf', path: src, name: '测试 文件.pdf' }]);
    expect(third[0].name).toBe('测试 文件 (3).pdf');
  });

  test('stageUploads 清洗文件名，防止路径穿越；源文件不存在时原样返回', async () => {
    const home = useTempHome();
    const ws = new Workspace();
    ws.ensure();
    const src = join(home, 'evil.txt');
    writeFileSync(src, 'x');
    const res = await ws.stageUploads('sess-2', [{ kind: 'file', path: src, name: '../../evil.txt' }]);
    expect(res[0].name).toBe('evil.txt');
    expect(res[0].path.startsWith(join(home, 'uploads', 'sess-2'))).toBe(true);
    expect(res[0].path).not.toContain('..');

    const missing = await ws.stageUploads('sess-2', [{ kind: 'file', path: join(home, 'nope.txt'), name: 'nope.txt' }]);
    expect(missing[0].path).toBe(join(home, 'nope.txt'));

    // session id 中的 ../ 被 safeSessionId 清理，目录不会跳出 uploads/
    const weird = ws.uploadsDir('../../escape');
    expect(weird.startsWith(join(home, 'uploads'))).toBe(true);
    expect(safeSessionId('../etc/passwd')).not.toContain('/');
  });

  test('cleanupTmp 只删 7 天前的 tmp 文件，不动新文件与 uploads/outputs', async () => {
    const home = useTempHome();
    const ws = new Workspace();
    ws.ensure();
    const oldFile = join(paths.tmpDir(), 'old.png');
    const newFile = join(paths.tmpDir(), 'new.png');
    writeFileSync(oldFile, 'old');
    writeFileSync(newFile, 'new');
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    utimesSync(oldFile, tenDaysAgo, tenDaysAgo);
    const up = join(ws.uploadsDir('s1'), 'keep.txt');
    writeFileSync(up, 'keep');
    utimesSync(up, tenDaysAgo, tenDaysAgo);

    const removed = await ws.cleanupTmp(7);
    expect(removed).toBe(1);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(newFile)).toBe(true);
    expect(existsSync(up)).toBe(true);
    expect(readdirSync(paths.tmpDir())).toEqual(['new.png']);
  });
});
