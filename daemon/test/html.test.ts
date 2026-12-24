import { describe, expect, test } from 'bun:test';
import { textToHtml } from '../src/html';

describe('textToHtml', () => {
  test('renders paragraphs, bold, inline code and links', () => {
    const html = textToHtml('Hello **world** with `code` and [site](https://example.com).');
    expect(html).toBe('<p>Hello <strong>world</strong> with <code>code</code> and <a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>.</p>');
  });

  test('renders headings and horizontal rules', () => {
    const html = textToHtml('## Core framework\n\nText\n\n---\n\n### Details');
    expect(html).toContain('<h2>Core framework</h2>');
    expect(html).toContain('<h3>Details</h3>');
    expect(html).toContain('<hr>');
  });

  test('renders markdown tables with alignment', () => {
    const md = [
      '| Phase | Weeks | Focus |',
      '| --- | :---: | ---: |',
      '| Phase 0 | 1–2 | Python |',
      '| Phase 1 | 3–6 | **Transformer** |',
    ].join('\n');
    const html = textToHtml(md);
    expect(html).toContain('<div class="table-wrap"><table>');
    expect(html).toContain('<th>Phase</th>');
    expect(html).toContain('<th style="text-align:center">Weeks</th>');
    expect(html).toContain('<th style="text-align:right">Focus</th>');
    expect(html).toContain('<td>Phase 1</td><td style="text-align:center">3–6</td><td style="text-align:right"><strong>Transformer</strong></td>');
    expect(html).not.toContain('| ---');
  });

  test('renders table without outer pipes and escaped pipe', () => {
    const html = textToHtml('a | b\n--- | ---\n1 | x \\| y');
    expect(html).toContain('<th>a</th><th>b</th>');
    expect(html).toContain('<td>1</td><td>x | y</td>');
  });

  test('renders unordered and ordered lists including nesting', () => {
    const md = ['- alpha', '  - nested', '- beta', '', '1. one', '2. two'].join('\n');
    const html = textToHtml(md);
    expect(html).toContain('<ul><li>alpha<ul><li>nested</li></ul></li><li>beta</li></ul>');
    expect(html).toContain('<ol><li>one</li><li>two</li></ol>');
  });

  test('renders fenced code blocks without inline formatting', () => {
    const md = '```ts\nconst a = 1 ** 2;\nif (a < b) {}\n```';
    const html = textToHtml(md);
    expect(html).toBe('<pre><code class="lang-ts">const a = 1 ** 2;\nif (a &lt; b) {}</code></pre>');
  });

  test('renders blockquotes recursively', () => {
    const html = textToHtml('> note **important**\n> second line');
    expect(html).toBe('<blockquote><p>note <strong>important</strong><br>second line</p></blockquote>');
  });

  test('escapes raw HTML and unsafe links', () => {
    const html = textToHtml('<script>alert(1)</script> [x](javascript:alert(1))');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toContain('href="javascript');
  });
});
