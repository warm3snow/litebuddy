export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function renderInline(raw: string): string {
  const codes: string[] = [];
  let s = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_, code: string) => {
    codes.push(code);
    return `\uE000${codes.length - 1}\uE001`;
  });
  s = s.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
    (_, label: string, url: string) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
  );
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  s = s.replace(/\uE000(\d+)\uE001/g, (_, i: string) => `<code>${codes[Number(i)]}</code>`);
  return s;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableDelimiter(line: string): boolean {
  if (!line.includes('|')) return false;
  const cells = splitTableRow(line);
  return cells.length >= 2 && cells.every((c) => /^:?-{1,}:?$/.test(c));
}

function tableAlign(cell: string): string {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return '';
}

function isTableStart(lines: string[], i: number): boolean {
  if (i + 1 >= lines.length) return false;
  if (!lines[i].includes('|')) return false;
  if (splitTableRow(lines[i]).length < 2) return false;
  return isTableDelimiter(lines[i + 1]);
}

function isFence(line: string): RegExpMatchArray | null {
  return line.match(/^\s*(```+|~~~+)\s*([\w+-]*)\s*$/);
}

function isHeading(line: string): RegExpMatchArray | null {
  return line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
}

function isHr(line: string): boolean {
  return /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
}

const LIST_RE = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;

function indentWidth(s: string): number {
  return s.replace(/\t/g, '    ').length;
}

function isBlockStart(lines: string[], i: number): boolean {
  const line = lines[i];
  if (!line.trim()) return true;
  if (isFence(line)) return true;
  if (isHeading(line)) return true;
  if (isHr(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (LIST_RE.test(line)) return true;
  if (isTableStart(lines, i)) return true;
  return false;
}

type ListItem = { indent: number; ordered: boolean; lines: string[] };

function renderList(items: ListItem[]): string {
  let idx = 0;
  const build = (indent: number): string => {
    const ordered = items[idx].ordered;
    const tag = ordered ? 'ol' : 'ul';
    const parts: string[] = [];
    while (idx < items.length) {
      const it = items[idx];
      if (it.indent < indent) break;
      if (it.indent === indent && it.ordered !== ordered) break;
      if (it.indent > indent) break;
      idx++;
      let li = it.lines.map(renderInline).join('<br>');
      while (idx < items.length && items[idx].indent > indent) {
        li += build(items[idx].indent);
      }
      parts.push(`<li>${li}</li>`);
    }
    return `<${tag}>${parts.join('')}</${tag}>`;
  };
  let html = '';
  while (idx < items.length) {
    html += build(items[idx].indent);
  }
  return html;
}

function renderBlocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const fence = isFence(line);
    if (fence) {
      const marker = fence[1][0].repeat(3);
      const lang = fence[2];
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const cls = lang ? ` class="lang-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = splitTableRow(lines[i]);
      const aligns = splitTableRow(lines[i + 1]).map(tableAlign);
      i += 2;
      const cellHtml = (tag: 'th' | 'td', text: string, col: number) => {
        const align = aligns[col];
        const attr = align ? ` style="text-align:${align}"` : '';
        return `<${tag}${attr}>${renderInline(text)}</${tag}>`;
      };
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        const tds: string[] = [];
        for (let c = 0; c < head.length; c++) tds.push(cellHtml('td', cells[c] ?? '', c));
        rows.push(`<tr>${tds.join('')}</tr>`);
        i++;
      }
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((h, c) => cellHtml('th', h, c)).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
      );
      continue;
    }

    const heading = isHeading(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    if (isHr(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderBlocks(quote)}</blockquote>`);
      continue;
    }

    if (LIST_RE.test(line)) {
      const items: ListItem[] = [];
      let last: ListItem | null = null;
      while (i < lines.length) {
        const cur = lines[i];
        if (!cur.trim()) {
          let k = i + 1;
          while (k < lines.length && !lines[k].trim()) k++;
          if (k < lines.length && LIST_RE.test(lines[k])) {
            i = k;
            continue;
          }
          break;
        }
        const m = cur.match(LIST_RE);
        if (m) {
          last = { indent: indentWidth(m[1]), ordered: /\d/.test(m[2]), lines: [m[3]] };
          items.push(last);
          i++;
          continue;
        }
        if (isBlockStart(lines, i)) break;
        if (last) {
          last.lines.push(cur.trim());
          i++;
          continue;
        }
        break;
      }
      out.push(renderList(items));
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      para.push(lines[i].trim());
      i++;
    }
    if (para.length) out.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
  }

  return out.join('\n');
}

/**
 * Convert Markdown answers into safe HTML (headings, paragraphs, lists, tables, code blocks,
 * quotes, links, inline code/bold/italic). Everything is escaped first; model output is untrusted.
 */
export function textToHtml(text: string): string {
  const raw = text.replace(/\r\n?/g, '\n').trim();
  if (!raw) return '';
  return renderBlocks(raw.split('\n'));
}
