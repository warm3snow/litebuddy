import { describe, expect, test } from 'bun:test';
import { describeTool } from '../src/describe';

describe('describeTool', () => {
  test('Write 描述包含可读标题与路径', () => {
    const d = describeTool('Write', { file_path: '/Users/x/.litebuddy/outputs/s1/report.md' });
    expect(d.title).toContain('写入');
    expect(d.target).toContain('report.md');
    expect(d.label).toBe('report.md');
  });

  test('Write 的别名（codex file_change）也能描述', () => {
    const d = describeTool('file_change', { path: '/tmp/a.txt' });
    expect(d.target).toContain('/tmp/a.txt');
  });

  test('computer_click 描述包含动作与 App', () => {
    const d = describeTool('computer_click', { x: 12, y: 34, app: '备忘录' });
    expect(d.title).toContain('点击');
    expect(d.target).toContain('12');
    expect(d.label).toBe('备忘录');
  });

  test('shell 描述包含命令摘要', () => {
    const d = describeTool('Bash', { command: 'rm -rf ~/Downloads/old.dmg' });
    expect(d.title).toContain('终端');
    expect(d.target).toContain('rm -rf');
  });

  test('未知工具降级为工具名', () => {
    const d = describeTool('SomeFutureTool', { foo: 'bar' });
    expect(d.title).toBe('SomeFutureTool');
    expect(d.target).toContain('bar');
  });
});
