/**
 * Sanitize daemon/agent-produced HTML before inserting it into the DOM.
 * Only the tags emitted by daemon/src/html.ts (markdown renderer) are allowed;
 * event handlers, inline scripts, external objects and non-http(s) links are stripped.
 */
const ALLOWED_TAGS = new Set([
  'p', 'br', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre', 'a',
  'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'span',
]);

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button',
  'textarea', 'select', 'option', 'svg', 'math', 'link', 'meta', 'base', 'frame', 'frameset',
]);

const ALLOWED_ATTRS = {
  a: new Set(['href', 'target', 'rel']),
  code: new Set(['class']),
  th: new Set(['style']),
  td: new Set(['style']),
};

const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const SAFE_ALIGN = /^(left|right|center)$/i;

function sanitizeAttrs(el, tag) {
  const allowed = ALLOWED_ATTRS[tag];
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    if (!allowed || !allowed.has(name)) {
      el.removeAttribute(attr.name);
      continue;
    }
    if (name === 'href') {
      const value = attr.value.trim();
      if (!SAFE_URL.test(value)) el.removeAttribute('href');
    } else if (name === 'target') {
      if (attr.value !== '_blank') el.removeAttribute('target');
    } else if (name === 'rel') {
      el.setAttribute('rel', 'noopener noreferrer');
    } else if (name === 'class') {
      const cls = attr.value
        .split(/\s+/)
        .filter((c) => /^lang-[a-z0-9_+-]+$/i.test(c))
        .join(' ');
      if (cls) el.setAttribute('class', cls);
      else el.removeAttribute('class');
    } else if (name === 'style') {
      const m = attr.value.match(/^\s*text-align\s*:\s*(left|right|center)\s*;?\s*$/i);
      if (m && SAFE_ALIGN.test(m[1])) el.setAttribute('style', `text-align:${m[1].toLowerCase()}`);
      else el.removeAttribute('style');
    }
  }
}

function cleanChildren(node) {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      child.remove();
      continue;
    }
    const tag = child.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) {
      child.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      cleanChildren(child);
      child.replaceWith(...child.childNodes);
      continue;
    }
    sanitizeAttrs(child, tag);
    cleanChildren(child);
  }
}

export function sanitizeHtml(html) {
  const input = String(html ?? '');
  if (!input) return '';
  const tpl = document.createElement('template');
  tpl.innerHTML = input;
  cleanChildren(tpl.content);
  const out = document.createElement('div');
  out.append(...tpl.content.childNodes);
  return out.innerHTML;
}
