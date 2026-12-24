import { describe, expect, test } from 'bun:test';
import {
  buildBrowserTools,
  buildRemoteBrowserTools,
  formatSnapshot,
  refSelector,
  truncateText,
  BrowserSession,
} from '../src/tools/browser';
import { parseClientMsg } from '../src/protocol';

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

  test('buildBrowserTools exposes 10 tools with correct schemas', () => {
    const tools = buildBrowserTools(new BrowserSession());
    expect(tools.map((t) => t.name)).toEqual([
      'browser_open',
      'browser_login',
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
    const login = tools.find((t) => t.name === 'browser_login')!;
    expect(login.inputSchema).toMatchObject({ required: ['url'] });
    expect(login.description).toContain('login');
  });

  test('validation: browser_open accepts only http/https; browser_click requires ref', async () => {
    const session = new BrowserSession();
    const tools = buildBrowserTools(session);
    const open = tools.find((t) => t.name === 'browser_open')!;
    await expect(open.handler({ url: 'file:///etc/passwd' })).rejects.toThrow('http');
    const login = tools.find((t) => t.name === 'browser_login')!;
    await expect(login.handler({})).rejects.toThrow('url');
    await expect(login.handler({ url: 'file:///etc/passwd' })).rejects.toThrow('http');
    const click = tools.find((t) => t.name === 'browser_click')!;
    await expect(click.handler({})).rejects.toThrow('ref');
    const type = tools.find((t) => t.name === 'browser_type')!;
    await expect(type.handler({ ref: 'e1' })).rejects.toThrow('text');
    const scroll = tools.find((t) => t.name === 'browser_scroll')!;
    await expect(scroll.handler({})).rejects.toThrow('dy');
  });

  test('login input protocol validates actions and normalized coordinates', () => {
    expect(parseClientMsg(JSON.stringify({ type: 'login.input', action: 'mouse_down', x: 0.25, y: 0.5, button: 'left' }))).toMatchObject({
      type: 'login.input',
      action: 'mouse_down',
      x: 0.25,
      button: 'left',
    });
    expect(parseClientMsg(JSON.stringify({ type: 'login.input', action: 'type', text: 'hello' }))).toMatchObject({ action: 'type', text: 'hello' });
    expect(parseClientMsg(JSON.stringify({ type: 'login.open_window' }))).toEqual({ type: 'login.open_window' });
    expect(parseClientMsg(JSON.stringify({ type: 'login.input', action: 'mouse_move', x: 2, y: 0.5 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ type: 'login.input', action: 'nope' }))).toBeNull();
  });

  test('login input is ignored when no interactive login is active', async () => {
    const session = new BrowserSession();
    await expect(session.handleLoginInput({ action: 'mouse_down', x: 0.5, y: 0.5 })).resolves.toBeUndefined();
  });

  test('remote browser tools forward calls to daemon /browser/call', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown>; token: string | null; sessionId?: string }> = [];
    const srv = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const body = (await req.json()) as { name: string; args: Record<string, unknown>; sessionId?: string };
        calls.push({ name: body.name, args: body.args, token: req.headers.get('x-lb-token'), sessionId: body.sessionId });
        if (body.name === 'browser_snapshot') return Response.json({ ok: true, result: 'URL: https://example.com' });
        if (body.name === 'browser_login') {
          return Response.json({ ok: true, result: { loginUrl: 'https://example.com/login', message: 'retry after login' } });
        }
        return Response.json({ ok: false, reason: 'Element e9 not found' }, { status: 400 });
      },
    });
    try {
      const tools = buildRemoteBrowserTools({ daemonUrl: `http://127.0.0.1:${srv.port}`, token: 'tok', sessionId: 's1' });
      const snap = tools.find((t) => t.name === 'browser_snapshot')!;
      expect(await snap.handler({})).toBe('URL: https://example.com');
      const login = tools.find((t) => t.name === 'browser_login')!;
      expect(await login.handler({ url: 'https://example.com/login' })).toMatchObject({ loginUrl: 'https://example.com/login' });
      const click = tools.find((t) => t.name === 'browser_click')!;
      await expect(click.handler({ ref: 'e9' })).rejects.toThrow('Element e9 not found');
      expect(calls[0]).toEqual({ name: 'browser_snapshot', args: {}, token: 'tok', sessionId: 's1' });
      expect(calls[1]).toEqual({ name: 'browser_login', args: { url: 'https://example.com/login' }, token: 'tok', sessionId: 's1' });
    } finally {
      srv.stop(true);
    }
  });
});
