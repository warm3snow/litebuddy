import { describe, expect, test } from 'bun:test';
import { describeTool } from '../src/describe';

describe('describeTool', () => {
  test('Write description includes readable title and path', () => {
    const d = describeTool('Write', { file_path: '/Users/x/.litebuddy/outputs/s1/report.md' });
    expect(d.title).toContain('Write');
    expect(d.target).toContain('report.md');
    expect(d.label).toBe('report.md');
  });

  test('Write aliases (codex file_change) are described too', () => {
    const d = describeTool('file_change', { path: '/tmp/a.txt' });
    expect(d.target).toContain('/tmp/a.txt');
  });

  test('computer_click description includes action and app', () => {
    const d = describeTool('computer_click', { x: 12, y: 34, app: 'Notes' });
    expect(d.title).toContain('Click');
    expect(d.target).toContain('12');
    expect(d.label).toBe('Notes');
  });

  test('shell description includes command summary', () => {
    const d = describeTool('Bash', { command: 'rm -rf ~/Downloads/old.dmg' });
    expect(d.title).toContain('command');
    expect(d.target).toContain('rm -rf');
  });

  test('unknown tools fall back to the tool name', () => {
    const d = describeTool('SomeFutureTool', { foo: 'bar' });
    expect(d.title).toBe('SomeFutureTool');
    expect(d.target).toContain('bar');
  });
});
