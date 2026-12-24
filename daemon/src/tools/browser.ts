import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { paths } from '../paths';
import type { ToolDef } from './types';

interface BrowserFrame {
  kind: 'browser';
  dataUrl: string;
  caption: string;
  interactive?: boolean;
}

interface BrowserOptions {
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

interface BrowserLoginResult {
  loginUrl: string;
  resumeUrl?: string;
  interactive: boolean;
  message: string;
}

export interface LoginInput {
  action: 'mouse_down' | 'mouse_move' | 'mouse_up' | 'wheel' | 'type' | 'key';
  /** Normalized (0..1) coordinates relative to the page viewport */
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
  dx?: number;
  dy?: number;
  text?: string;
  key?: string;
}

interface BrowserToolSession {
  open(url: string): Promise<{ url: string; title: string }>;
  snapshot(): Promise<string>;
  click(ref: string): Promise<{ clicked: string; url: string }>;
  type(ref: string, text: string, submit?: boolean): Promise<{ typed: string; submitted: boolean; url: string }>;
  press(key: string): Promise<{ key: string; url: string }>;
  scroll(dy: number, dx?: number): Promise<{ dy: number; dx: number }>;
  extract(selector?: string): Promise<string>;
  screenshot(): Promise<{ path: string }>;
  tabs(action?: 'list' | 'select' | 'close', index?: number): Promise<unknown>;
  login(url: string): Promise<BrowserLoginResult>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BrowserSession implements BrowserToolSession {
  private context: BrowserContext | null = null;
  private lastFrameAt = 0;
  private headless: boolean;
  private loginMode = false;
  private loginPage: Page | null = null;
  private loginUrl = '';
  private loginTimer: ReturnType<typeof setInterval> | null = null;
  private frameBusy = false;
  private lastFrameKey = '';
  private inputQueue: Promise<void> = Promise.resolve();

  constructor(private readonly opts: BrowserOptions = {}) {
    this.headless = opts.headless ?? true;
  }

  private async launchContext(headless: boolean): Promise<BrowserContext> {
    const userDataDir = paths.browserDir();
    const base = {
      headless,
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    } as const;
    // Lazily load playwright: only when browser_* tools are actually called, to keep startup fast
    const { chromium } = await import('playwright');
    try {
      return this.opts.channel
        ? await chromium.launchPersistentContext(userDataDir, { ...base, channel: this.opts.channel })
        : await chromium.launchPersistentContext(userDataDir, base);
    } catch (err) {
      if (this.opts.channel) throw new Error(`Unable to launch browser: ${err instanceof Error ? err.message : String(err)}`);
      try {
        return await chromium.launchPersistentContext(userDataDir, { ...base, channel: 'chrome' });
      } catch (err2) {
        throw new Error(
          `Unable to launch browser (run bunx playwright install chromium or install Chrome): ${err2 instanceof Error ? err2.message : String(err2)}`
        );
      }
    }
  }

  private async ensureContext(): Promise<BrowserContext> {
    if (!this.context) this.context = await this.launchContext(this.headless);
    return this.context;
  }

  private async closeContext(): Promise<void> {
    try {
      await this.context?.close();
    } catch {
      /* ignore */
    }
    this.context = null;
    this.lastFrameKey = '';
  }

  private async ensurePage(): Promise<Page> {
    const ctx = await this.ensureContext();
    const pages = ctx.pages();
    return pages.length ? pages[pages.length - 1] : ctx.newPage();
  }

  private async pushFrame(page: Page, force = false): Promise<void> {
    if (!this.opts.onFrame || this.frameBusy) return;
    const now = Date.now();
    if (!force && now - this.lastFrameAt < (this.opts.throttleMs ?? 500)) return;
    this.lastFrameAt = now;
    this.frameBusy = true;
    try {
      if (page.isClosed()) return;
      const buf = await page.screenshot({ type: 'jpeg', quality: 82, fullPage: false });
      const dataUrl = `data:image/jpeg;base64,${Buffer.from(buf).toString('base64')}`;
      const caption = page.url();
      const key = `${this.loginMode ? 'login' : 'page'}|${caption}|${dataUrl}`;
      if (key === this.lastFrameKey) return;
      this.lastFrameKey = key;
      this.opts.onFrame({ kind: 'browser', dataUrl, caption, ...(this.loginMode ? { interactive: true } : {}) });
    } catch {
      /* screenshot failures are non-fatal */
    } finally {
      this.frameBusy = false;
    }
  }

  private stopLoginHeartbeat(): void {
    if (this.loginTimer) {
      clearInterval(this.loginTimer);
      this.loginTimer = null;
    }
  }

  private startLoginHeartbeat(page: Page): void {
    this.stopLoginHeartbeat();
    if (!this.opts.onFrame) return;
    this.loginTimer = setInterval(() => {
      if (!this.loginMode || page.isClosed()) return;
      void this.pushFrame(page, false);
    }, 1200);
  }

  /** Leave interactive login mode (the next agent browser call ends the login card) */
  private stopLoginMode(): void {
    const wasActive = this.loginMode;
    this.stopLoginHeartbeat();
    this.loginMode = false;
    this.loginPage = null;
    if (wasActive) this.lastFrameAt = 0;
  }

  private async currentLoginPage(): Promise<Page | null> {
    if (!this.loginMode || !this.context) return null;
    if (this.loginPage && !this.loginPage.isClosed()) return this.loginPage;
    const pages = this.context.pages().filter((p) => !p.isClosed());
    if (!pages.length) return null;
    this.loginPage = pages[pages.length - 1];
    return this.loginPage;
  }

  private async loginPoint(page: Page, x: number | undefined, y: number | undefined): Promise<{ x: number; y: number }> {
    const vp = page.viewportSize() ?? { width: 1280, height: 800 };
    const nx = Math.min(1, Math.max(0, Number.isFinite(x) ? Number(x) : 0));
    const ny = Math.min(1, Math.max(0, Number.isFinite(y) ? Number(y) : 0));
    return { x: Math.round(nx * vp.width), y: Math.round(ny * vp.height) };
  }

  private async applyLoginInput(input: LoginInput): Promise<void> {
    const page = await this.currentLoginPage();
    if (!page) return;
    const button = input.button === 'right' ? 'right' : input.button === 'middle' ? 'middle' : 'left';
    switch (input.action) {
      case 'mouse_down': {
        const p = await this.loginPoint(page, input.x, input.y);
        await page.mouse.move(p.x, p.y);
        await page.mouse.down({ button });
        break;
      }
      case 'mouse_move': {
        const p = await this.loginPoint(page, input.x, input.y);
        await page.mouse.move(p.x, p.y);
        await this.pushFrame(page, false);
        return;
      }
      case 'mouse_up': {
        const p = await this.loginPoint(page, input.x, input.y);
        await page.mouse.move(p.x, p.y);
        await page.mouse.up({ button });
        await sleep(150);
        break;
      }
      case 'wheel': {
        const p = await this.loginPoint(page, input.x, input.y);
        await page.mouse.move(p.x, p.y);
        await page.mouse.wheel(Number(input.dx) || 0, Number(input.dy) || 0);
        await sleep(80);
        break;
      }
      case 'type': {
        const text = typeof input.text === 'string' ? input.text : '';
        if (text) await page.keyboard.insertText(text);
        await sleep(80);
        break;
      }
      case 'key': {
        const key = typeof input.key === 'string' ? input.key : '';
        if (key) await page.keyboard.press(key);
        await sleep(80);
        break;
      }
    }
    this.lastFrameAt = 0;
    await this.pushFrame(page, true);
  }

  /** Forward a user interaction from the in-chat login card to the controlled page (serialized). */
  handleLoginInput(input: LoginInput): Promise<void> {
    const run = this.inputQueue.then(() => this.applyLoginInput(input)).catch(() => {});
    this.inputQueue = run;
    return run;
  }

  /** Fallback: open the same login page (same persistent profile) in a visible browser window. */
  async openLoginWindow(): Promise<{ url: string; visible: boolean }> {
    if (!this.headless && this.context) {
      const page = await this.ensurePage();
      await page.bringToFront();
      return { url: page.url(), visible: true };
    }
    let currentUrl = this.loginUrl || 'about:blank';
    if (this.context) {
      const pages = this.context.pages();
      if (pages.length) currentUrl = pages[pages.length - 1].url() || currentUrl;
    }
    await this.closeContext();
    try {
      this.context = await this.launchContext(false);
    } catch (err) {
      this.headless = this.opts.headless ?? true;
      throw new Error(`Unable to open a visible browser window for login: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.headless = false;
    const page = await this.ensurePage();
    if (currentUrl && currentUrl !== 'about:blank') {
      await page.goto(currentUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {});
    }
    await page.bringToFront();
    if (this.loginMode) {
      this.loginPage = page;
      this.startLoginHeartbeat(page);
    }
    this.lastFrameAt = 0;
    await this.pushFrame(page, true);
    return { url: page.url(), visible: true };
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

  async login(url: string): Promise<BrowserLoginResult> {
    if (!/^(https?:\/\/|about:)/i.test(url)) throw new Error('Only http/https URLs are supported');
    let resumeUrl = '';
    if (this.context) {
      const pages = this.context.pages();
      if (pages.length) resumeUrl = pages[pages.length - 1].url();
    }
    this.stopLoginMode();
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    if (!this.headless) await page.bringToFront();
    this.loginMode = true;
    this.loginPage = page;
    this.loginUrl = page.url();
    this.startLoginHeartbeat(page);
    this.lastFrameAt = 0;
    await this.pushFrame(page, true);
    const loginUrl = page.url();
    const result: BrowserLoginResult = {
      loginUrl,
      interactive: true,
      message:
        "An interactive login card is now shown in the chat, using litebuddy's persistent browser profile. Tell the user they can click, type and scroll directly in the card (or open loginUrl in a browser) to sign in, then reply to retry. Do not call other browser tools until the user confirms login. After the user confirms, continue the previous task (open resumeUrl again if returned).",
    };
    if (resumeUrl && resumeUrl !== 'about:blank' && resumeUrl !== loginUrl) result.resumeUrl = resumeUrl;
    return result;
  }

  async open(url: string): Promise<{ url: string; title: string }> {
    if (!/^(https?:\/\/|about:)/i.test(url)) throw new Error('Only http/https URLs are supported');
    this.stopLoginMode();
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await this.pushFrame(page);
    return { url: page.url(), title: await page.title().catch(() => '') };
  }

  async snapshot(): Promise<string> {
    this.stopLoginMode();
    const page = await this.ensurePage();
    const snap = await this.snapshotPage(page);
    await this.pushFrame(page);
    return formatSnapshot(snap);
  }

  async click(ref: string): Promise<{ clicked: string; url: string }> {
    this.stopLoginMode();
    const page = await this.ensurePage();
    const loc = page.locator(refSelector(ref)).first();
    if ((await loc.count()) === 0) throw new Error(`Element ${ref} not found; call browser_snapshot to get fresh refs`);
    await loc.click({ timeout: 10_000 });
    await sleep(300);
    await this.pushFrame(page);
    return { clicked: ref, url: page.url() };
  }

  async type(ref: string, text: string, submit = false): Promise<{ typed: string; submitted: boolean; url: string }> {
    this.stopLoginMode();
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
    this.stopLoginMode();
    const page = await this.ensurePage();
    await page.keyboard.press(key);
    await sleep(200);
    await this.pushFrame(page);
    return { key, url: page.url() };
  }

  async scroll(dy: number, dx = 0): Promise<{ dy: number; dx: number }> {
    this.stopLoginMode();
    const page = await this.ensurePage();
    await page.mouse.wheel(dx, dy);
    await sleep(200);
    await this.pushFrame(page);
    return { dy, dx };
  }

  async extract(selector?: string): Promise<string> {
    this.stopLoginMode();
    const page = await this.ensurePage();
    const loc = selector ? page.locator(selector).first() : page.locator('body');
    const text = await loc.innerText({ timeout: 10_000 });
    return truncateText(text);
  }

  async screenshot(): Promise<{ path: string }> {
    this.stopLoginMode();
    const page = await this.ensurePage();
    const file = join(paths.tmpDir(), `browser-${Date.now()}.png`);
    await page.screenshot({ path: file, fullPage: false });
    return { path: file };
  }

  async tabs(action: 'list' | 'select' | 'close' = 'list', index?: number): Promise<unknown> {
    this.stopLoginMode();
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
    this.stopLoginMode();
    await this.closeContext();
  }
}

export function buildBrowserTools(session: BrowserToolSession): ToolDef[] {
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
      name: 'browser_login',
      description:
        "Open a login or authorization page in an interactive login card embedded in the chat (screenshots with click/type/scroll forwarding), sharing litebuddy's persistent browser profile. Use this when a site requires login and you cannot proceed without it: give the user the returned loginUrl, tell them they can sign in directly in the card, and ask them to retry after login succeeds.",
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: 'Login or authorization page URL, e.g. https://example.com/login' } },
        required: ['url'],
      },
      handler: async (args) => {
        if (typeof args.url !== 'string' || !args.url) throw new Error('url is required');
        return session.login(args.url);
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

/** Browser tools that forward execution to the daemon-hosted browser (keeps login windows alive across turns). */
export function buildRemoteBrowserTools(opts: { daemonUrl: string; token: string; sessionId?: string }): ToolDef[] {
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const res = await fetch(`${opts.daemonUrl}/browser/call`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-lb-token': opts.token },
      body: JSON.stringify({ name, args, sessionId: opts.sessionId }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; reason?: string; error?: string };
    if (!res.ok || !data.ok) throw new Error(data.reason || data.error || `browser call failed (HTTP ${res.status})`);
    return data.result;
  };
  const session: BrowserToolSession = {
    open: (url) => call('browser_open', { url }) as Promise<{ url: string; title: string }>,
    snapshot: () => call('browser_snapshot') as Promise<string>,
    click: (ref) => call('browser_click', { ref }) as Promise<{ clicked: string; url: string }>,
    type: (ref, text, submit) =>
      call('browser_type', { ref, text, submit: submit === true }) as Promise<{ typed: string; submitted: boolean; url: string }>,
    press: (key) => call('browser_press', { key }) as Promise<{ key: string; url: string }>,
    scroll: (dy, dx = 0) => call('browser_scroll', { dy, dx }) as Promise<{ dy: number; dx: number }>,
    extract: (selector) => call('browser_extract', selector === undefined ? {} : { selector }) as Promise<string>,
    screenshot: () => call('browser_screenshot') as Promise<{ path: string }>,
    tabs: (action, index) => call('browser_tabs', index === undefined ? { action } : { action, index }),
    login: (url) => call('browser_login', { url }) as Promise<BrowserLoginResult>,
  };
  return buildBrowserTools(session);
}
