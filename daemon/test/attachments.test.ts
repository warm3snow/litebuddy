import { describe, expect, test } from 'bun:test';
import { buildUserPrompt } from '../src/attachments';

describe('buildUserPrompt', () => {
  test('空附件时原样返回文本', () => {
    expect(buildUserPrompt('  你好  ', [])).toBe('  你好  ');
    expect(buildUserPrompt('hello')).toBe('hello');
  });

  test('带附件时生成 attachments 段，包含路径与产物约定提示', () => {
    const out = buildUserPrompt('总结这份 PDF', [
      { kind: 'pdf', path: '/Users/x/.litebuddy/uploads/s1/Q4 复盘.pdf', name: 'Q4 复盘.pdf' },
    ]);
    expect(out).toContain('总结这份 PDF');
    expect(out).toContain('<attachments>');
    expect(out).toContain('- [pdf] Q4 复盘.pdf → /Users/x/.litebuddy/uploads/s1/Q4 复盘.pdf');
    expect(out).toContain('</attachments>');
    expect(out).toContain('Read 或 ViewImage');
    expect(out).toContain('~/.litebuddy/outputs/');
    expect(out).not.toContain('图片附件请先查看');
  });

  test('图片/截图附件附加查看提示，文本与中文路径保留', () => {
    const out = buildUserPrompt('看看这两张图', [
      { kind: 'shot', path: '/Users/x/.litebuddy/uploads/s1/截图 11.24.png', name: '截图 11.24.png' },
      { kind: 'image', path: '/tmp/a b.png', name: 'a b.png' },
    ]);
    expect(out).toContain('- [shot] 截图 11.24.png → /Users/x/.litebuddy/uploads/s1/截图 11.24.png');
    expect(out).toContain('- [image] a b.png → /tmp/a b.png');
    expect(out).toContain('图片附件请先查看后再回答');
    expect(out).toContain('生成的产物请写入 ~/.litebuddy/outputs/');
  });
});
