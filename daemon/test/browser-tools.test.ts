import { describe, expect, test } from 'bun:test';
import { buildBrowserTools, formatSnapshot, refSelector, truncateText, BrowserSession } from '../src/tools/browser';

describe('browser helpers', () => {
  test('refSelector builds a safe selector', () => {
    expect(refSelector('e12')).toBe('[data-lb-ref="e12"]');
    expect(refSelector('e"1')).toBe('[data-lb-ref="e\\"1"]');
  });

  test('truncateText truncates by length and appends marker', () => {
    expect(truncateText('hello', 10)).toBe('hello');
    const out = truncateText('abcdefghijklmnopqrstuvwxyz', 10);
    expect(out.startsWith('abcdefghij')).toBe(true);
    expect(out).toContain('truncated');
  });

  test('formatSnapshot includes URL, title, elements and body', () => {
    const s = formatSnapshot({
      url: 'https://example.com',
      title: 'Example Domain',
      elements: ['[e0] a "Learn more" @10,20'],
      bodyText: 'This domain is for use in examples.',
    });
    expect(s).toContain('URL: https://example.com');
    expect(s).toContain('Title: Example Domain');
    expect(s).toContain('[e0] a "Learn more"');
    expect(s).toContain('This domain is for use in examples.');
    expect(formatSnapshot({ url: 'x', title: 'y', elements: [], bodyText: '' })).toContain('(none)');
  });

  test('buildBrowserTools exposes 9 tools with correct schemas', () => {
    const tools = buildBrowserTools(new BrowserSession());
    expect(tools.map((t) => t.name)).toEqual([
      'browser_open',
      'browser_snapshot',
      'browser_click',
      'browser_type',
      'browser_press',
      'browser_scroll',
      'browser_extract',
      'browser_screenshot',
      'browser_tabs',
    ]);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(4);
      expect(t.inputSchema).toMatchObject({ type: 'object' });
    }
    const open = tools.find((t) => t.name === 'browser_open')!;
    expect(open.inputSchema).toMatchObject({ required: ['url'] });
  });

  test('validation: browser_open accepts only http/https; browser_click requires ref', async () => {
    const session = new BrowserSession();
    const tools = buildBrowserTools(session);
    const open = tools.find((t) => t.name === 'browser_open')!;
    await expect(open.handler({ url: 'file:///etc/passwd' })).rejects.toThrow('http');
    const click = tools.find((t) => t.name === 'browser_click')!;
    await expect(click.handler({})).rejects.toThrow('ref');
    const type = tools.find((t) => t.name === 'browser_type')!;
    await expect(type.handler({ ref: 'e1' })).rejects.toThrow('text');
    const scroll = tools.find((t) => t.name === 'browser_scroll')!;
    await expect(scroll.handler({})).rejects.toThrow('dy');
  });
});
