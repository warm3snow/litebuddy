import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { paths } from '../paths';
import type { ToolDef } from './types';

export interface BrowserFrame {
  kind: 'browser';
  dataUrl: string;
  caption: string;
}

export interface BrowserOptions {
  headless?: boolean;
  /** E.g. 'chrome' uses system Chrome; unset uses Playwright Chromium (falling back to system Chrome if missing) */
  channel?: string;
  onFrame?: (frame: BrowserFrame) => void;
  throttleMs?: number;
}

export function refSelector(ref: string): string {
  return `[data-lb-ref="${String(ref).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

export function truncateText(text: string, max = 8000): string {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) + '…(truncated)' : s;
}

export function formatSnapshot(input: { url: string; title: string; elements: string[]; bodyText: string }): string {
  return [
    `URL: ${input.url}`,
    `Title: ${input.title}`,
    'Interactive elements (reference by ref in browser_click / browser_type):',
    ...(input.elements.length ? input.elements : ['(none)']),
    '',
    'Page text (truncated):',
    input.bodyText,
  ].join('\n');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BrowserSession {
  private context: BrowserContext | null = null;
  private lastFrameAt = 0;

  constructor(private readonly opts: BrowserOptions = {}) {}

  private async ensureContext(): Promise<BrowserContext> {
    if (this.context) return this.context;
    const userDataDir = paths.browserDir();
    const base = {
      headless: this.opts.headless ?? true,
      viewport: { width: 1280, height: 800 },
    } as const;
    // Lazily load playwright: only when browser_* tools are actually called, to keep mcp-server startup fast
    const { chromium } = await import('playwright');
    let ctx: BrowserContext | null = null;
    try {
      ctx = await chromium.launchPersistentContext(
        userDataDir,
        this.opts.channel ? { ...base, channel: this.opts.channel } : base
      );
    } catch (err) {
      if (this.opts.channel) throw new Error(`Unable to launch browser: ${err instanceof Error ? err.message : String(err)}`);
      try {
        ctx = await chromium.launchPersistentContext(userDataDir, { ...base, channel: 'chrome' });
      } catch (err2) {
        throw new Error(
          `Unable to launch browser (run bunx playwright install chromium or install Chrome): ${err2 instanceof Error ? err2.message : String(err2)}`
        );
      }
    }
    if (!ctx) throw new Error('Unable to launch browser');
    this.context = ctx;
    return ctx;
  }

  private async ensurePage(): Promise<Page> {
    const ctx = await this.ensureContext();
    const pages = ctx.pages();
    return pages.length ? pages[pages.length - 1] : ctx.newPage();
  }

  private async pushFrame(page: Page): Promise<void> {
    if (!this.opts.onFrame) return;
    const now = Date.now();
    if (now - this.lastFrameAt < (this.opts.throttleMs ?? 500)) return;
    this.lastFrameAt = now;
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 60, fullPage: false });
      const dataUrl = `data:image/jpeg;base64,${Buffer.from(buf).toString('base64')}`;
      this.opts.onFrame({ kind: 'browser', dataUrl, caption: page.url() });
    } catch {
      /* screenshot failures are non-fatal */
    }
  }

  private async snapshotPage(page: Page) {
    const elements = await page.evaluate(() => {
      const sel = 'a,button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[contenteditable="true"]';
      document.querySelectorAll('[data-lb-ref]').forEach((el) => el.removeAttribute('data-lb-ref'));
      const out: string[] = [];
      let i = 0;
      for (const node of Array.from(document.querySelectorAll(sel))) {
        const el = node as HTMLElement;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const ref = 'e' + i++;
        el.setAttribute('data-lb-ref', ref);
        const raw =
          el.getAttribute('aria-label') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('title') ||
          (el as HTMLInputElement).value ||
          el.textContent ||
          '';
        const label = String(raw).replace(/\s+/g, ' ').trim().slice(0, 60);
        const tag = el.tagName.toLowerCase();
        const type = el.getAttribute('type');
        out.push(`[${ref}] ${tag}${type ? ':' + type : ''} "${label}" @${Math.round(rect.x)},${Math.round(rect.y)}`);
      }
      return out;
    });
    const title = await page.title().catch(() => '');
    const bodyText = await page
      .evaluate(() => (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 4000))
      .catch(() => '');
    return { url: page.url(), title, elements, bodyText };
  }

  async open(url: string): Promise<{ url: string; title: string }> {
    if (!/^(https?:\/\/|about:)/i.test(url)) throw new Error('Only http/https URLs are supported');
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await this.pushFrame(page);
    return { url: page.url(), title: await page.title().catch(() => '') };
  }

  async snapshot(): Promise<string> {
    const page = await this.ensurePage();
    const snap = await this.snapshotPage(page);
    await this.pushFrame(page);
    return formatSnapshot(snap);
  }

  async click(ref: string): Promise<{ clicked: string; url: string }> {
    const page = await this.ensurePage();
    const loc = page.locator(refSelector(ref)).first();
    if ((await loc.count()) === 0) throw new Error(`Element ${ref} not found; call browser_snapshot to get fresh refs`);
    await loc.click({ timeout: 10_000 });
    await sleep(300);
    await this.pushFrame(page);
    return { clicked: ref, url: page.url() };
  }

  async type(ref: string, text: string, submit = false): Promise<{ typed: string; submitted: boolean; url: string }> {
    const page = await this.ensurePage();
    const loc = page.locator(refSelector(ref)).first();
    if ((await loc.count()) === 0) throw new Error(`Element ${ref} not found; call browser_snapshot to get fresh refs`);
    await loc.fill(text, { timeout: 10_000 });
    if (submit) {
      await loc.press('Enter');
      await sleep(300);
    }
    await this.pushFrame(page);
    return { typed: ref, submitted: submit, url: page.url() };
  }

  async press(key: string): Promise<{ key: string; url: string }> {
    const page = await this.ensurePage();
    await page.keyboard.press(key);
    await sleep(200);
    await this.pushFrame(page);
    return { key, url: page.url() };
  }

  async scroll(dy: number, dx = 0): Promise<{ dy: number; dx: number }> {
    const page = await this.ensurePage();
    await page.mouse.wheel(dx, dy);
    await sleep(200);
    await this.pushFrame(page);
    return { dy, dx };
  }

  async extract(selector?: string): Promise<string> {
    const page = await this.ensurePage();
    const loc = selector ? page.locator(selector).first() : page.locator('body');
    const text = await loc.innerText({ timeout: 10_000 });
    return truncateText(text);
  }

  async screenshot(): Promise<{ path: string }> {
    const page = await this.ensurePage();
    const file = join(paths.tmpDir(), `browser-${Date.now()}.png`);
    await page.screenshot({ path: file, fullPage: false });
    return { path: file };
  }

  async tabs(action: 'list' | 'select' | 'close' = 'list', index?: number): Promise<unknown> {
    const ctx = await this.ensureContext();
    const pages = ctx.pages();
    if (action === 'select' && typeof index === 'number' && pages[index]) {
      await pages[index].bringToFront();
      return { selected: index, url: pages[index].url() };
    }
    if (action === 'close' && typeof index === 'number' && pages[index]) {
      await pages[index].close();
      return { closed: index };
    }
    const out = [];
    for (let i = 0; i < pages.length; i++) {
      out.push({ index: i, url: pages[i].url(), title: await pages[i].title().catch(() => '') });
    }
    return out;
  }

  async close(): Promise<void> {
    try {
      await this.context?.close();
    } catch {
      /* ignore */
    }
    this.context = null;
  }
}

export function buildBrowserTools(session: BrowserSession): ToolDef[] {
  return [
    {
      name: 'browser_open',
      description: 'Open an http/https page in the controlled browser.',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Full URL, e.g. https://example.com' } },
        required: ['url'],
      },
      handler: async (args) => {
        if (typeof args.url !== 'string') throw new Error('url is required');
        return session.open(args.url);
      },
    },
    {
      name: 'browser_snapshot',
      description: 'Read the current page title, interactive elements (with refs), and text summary to locate elements to click/type.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => session.snapshot(),
    },
    {
      name: 'browser_click',
      description: 'Click an element on the page (ref from browser_snapshot). If the button text involves payment, ordering, deletion, or publishing, pass that text in the text parameter.',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string', description: 'Text of the clicked element (used for policy checks)' },
        },
        required: ['ref'],
      },
      handler: async (args) => {
        if (typeof args.ref !== 'string' || !args.ref) throw new Error('ref is required');
        return session.click(args.ref);
      },
    },
    {
      name: 'browser_type',
      description: 'Fill a page input (ref from browser_snapshot) with text; optionally submit.',
      inputSchema: {
        type: 'object',
        properties: { ref: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } },
        required: ['ref', 'text'],
      },
      handler: async (args) => {
        if (typeof args.ref !== 'string' || typeof args.text !== 'string') throw new Error('ref and text are required');
        return session.type(args.ref, args.text, args.submit === true);
      },
    },
    {
      name: 'browser_press',
      description: 'Press a keyboard key on the current page, e.g. Enter, Escape, Tab.',
      inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
      handler: async (args) => {
        if (typeof args.key !== 'string' || !args.key) throw new Error('key is required');
        return session.press(args.key);
      },
    },
    {
      name: 'browser_scroll',
      description: 'Scroll the current page (positive dy scrolls down).',
      inputSchema: { type: 'object', properties: { dy: { type: 'number' }, dx: { type: 'number' } }, required: ['dy'] },
      handler: async (args) => {
        if (typeof args.dy !== 'number') throw new Error('dy is required');
        return session.scroll(args.dy, typeof args.dx === 'number' ? args.dx : 0);
      },
    },
    {
      name: 'browser_extract',
      description: 'Extract body text from the current page (or a CSS selector); output is truncated to 8000 chars.',
      inputSchema: { type: 'object', properties: { selector: { type: 'string' } } },
      handler: async (args) => session.extract(typeof args.selector === 'string' ? args.selector : undefined),
    },
    {
      name: 'browser_screenshot',
      description: 'Capture the current page viewport and return the PNG path.',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => session.screenshot(),
    },
    {
      name: 'browser_tabs',
      description: 'List, switch, or close tabs (action: list | select | close, with index).',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'select', 'close'] },
          index: { type: 'number' },
        },
      },
      handler: async (args) =>
        session.tabs(
          args.action === 'select' || args.action === 'close' ? args.action : 'list',
          typeof args.index === 'number' ? args.index : undefined
        ),
    },
  ];
}
