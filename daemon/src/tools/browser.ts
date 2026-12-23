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
  /** 例如 'chrome' 使用系统 Chrome；不传则用 Playwright 自带 Chromium（缺失时自动回退系统 Chrome） */
  channel?: string;
  onFrame?: (frame: BrowserFrame) => void;
  throttleMs?: number;
}

export function refSelector(ref: string): string {
  return `[data-lb-ref="${String(ref).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
}

export function truncateText(text: string, max = 8000): string {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max) + '…（已截断）' : s;
}

export function formatSnapshot(input: { url: string; title: string; elements: string[]; bodyText: string }): string {
  return [
    `URL: ${input.url}`,
    `标题: ${input.title}`,
    '可交互元素（用 browser_click / browser_type 的 ref 参数引用）：',
    ...(input.elements.length ? input.elements : ['(无)']),
    '',
    '页面文本（截断）：',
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
    // 懒加载 playwright：只有真正调用 browser_* 工具时才加载，避免拖慢 mcp-server 启动
    const { chromium } = await import('playwright');
    let ctx: BrowserContext | null = null;
    try {
      ctx = await chromium.launchPersistentContext(
        userDataDir,
        this.opts.channel ? { ...base, channel: this.opts.channel } : base
      );
    } catch (err) {
      if (this.opts.channel) throw new Error(`无法启动浏览器：${err instanceof Error ? err.message : String(err)}`);
      try {
        ctx = await chromium.launchPersistentContext(userDataDir, { ...base, channel: 'chrome' });
      } catch (err2) {
        throw new Error(
          `无法启动浏览器（可运行 bunx playwright install chromium 或安装 Chrome）：${err2 instanceof Error ? err2.message : String(err2)}`
        );
      }
    }
    if (!ctx) throw new Error('无法启动浏览器');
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
    if (!/^(https?:\/\/|about:)/i.test(url)) throw new Error('仅支持 http/https 地址');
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
    if ((await loc.count()) === 0) throw new Error(`找不到元素 ${ref}，请先调用 browser_snapshot 获取最新 ref`);
    await loc.click({ timeout: 10_000 });
    await sleep(300);
    await this.pushFrame(page);
    return { clicked: ref, url: page.url() };
  }

  async type(ref: string, text: string, submit = false): Promise<{ typed: string; submitted: boolean; url: string }> {
    const page = await this.ensurePage();
    const loc = page.locator(refSelector(ref)).first();
    if ((await loc.count()) === 0) throw new Error(`找不到元素 ${ref}，请先调用 browser_snapshot 获取最新 ref`);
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
      description: '在受控浏览器中打开一个 http/https 网页。',
      inputSchema: {
        type: 'object',
        properties: { url: { type: 'string', description: '完整网址，如 https://example.com' } },
        required: ['url'],
      },
      handler: async (args) => {
        if (typeof args.url !== 'string') throw new Error('url 必填');
        return session.open(args.url);
      },
    },
    {
      name: 'browser_snapshot',
      description: '读取当前页面的标题、可交互元素（带 ref）与正文摘要，用于定位要点击/输入的元素。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => session.snapshot(),
    },
    {
      name: 'browser_click',
      description: '点击页面上的元素（ref 来自 browser_snapshot）。如果按钮文案涉及支付、下单、删除、发布，请把文案填到 text 参数。',
      inputSchema: {
        type: 'object',
        properties: {
          ref: { type: 'string' },
          text: { type: 'string', description: '被点击元素的文案（用于策略判断）' },
        },
        required: ['ref'],
      },
      handler: async (args) => {
        if (typeof args.ref !== 'string' || !args.ref) throw new Error('ref 必填');
        return session.click(args.ref);
      },
    },
    {
      name: 'browser_type',
      description: '在页面输入框（ref 来自 browser_snapshot）中填写文本，可选用 submit 提交。',
      inputSchema: {
        type: 'object',
        properties: { ref: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } },
        required: ['ref', 'text'],
      },
      handler: async (args) => {
        if (typeof args.ref !== 'string' || typeof args.text !== 'string') throw new Error('ref 与 text 必填');
        return session.type(args.ref, args.text, args.submit === true);
      },
    },
    {
      name: 'browser_press',
      description: '在当前页面按下键盘按键，如 Enter、Escape、Tab。',
      inputSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] },
      handler: async (args) => {
        if (typeof args.key !== 'string' || !args.key) throw new Error('key 必填');
        return session.press(args.key);
      },
    },
    {
      name: 'browser_scroll',
      description: '滚动当前页面（dy 为正向下）。',
      inputSchema: { type: 'object', properties: { dy: { type: 'number' }, dx: { type: 'number' } }, required: ['dy'] },
      handler: async (args) => {
        if (typeof args.dy !== 'number') throw new Error('dy 必填');
        return session.scroll(args.dy, typeof args.dx === 'number' ? args.dx : 0);
      },
    },
    {
      name: 'browser_extract',
      description: '提取当前页面（或指定 CSS 选择器区域）的正文文本，返回内容会截断到 8000 字。',
      inputSchema: { type: 'object', properties: { selector: { type: 'string' } } },
      handler: async (args) => session.extract(typeof args.selector === 'string' ? args.selector : undefined),
    },
    {
      name: 'browser_screenshot',
      description: '截取当前页面视口并返回 PNG 文件路径。',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => session.screenshot(),
    },
    {
      name: 'browser_tabs',
      description: '列出、切换或关闭标签页（action: list | select | close，配合 index）。',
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
