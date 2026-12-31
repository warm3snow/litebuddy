import { describe, expect, test } from 'bun:test';
import { mdToHtml, escapeHtml } from '../src/js/markdown.js';

describe('markdown rendering safety', () => {
  test('escapes raw HTML and script tags from model output', () => {
    const html = mdToHtml('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  test('only links http(s) and mailto URLs', () => {
    const html = mdToHtml('[click](javascript:alert(1)) [ok](https://example.com)');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<a href="javascript');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  test('escapes attributes and code fences', () => {
    const html = mdToHtml('```html\n<img src=x onerror=alert(1)>\n```');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  test('escapeHtml covers the five HTML special characters', () => {
    expect(escapeHtml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&#39;');
  });
});
