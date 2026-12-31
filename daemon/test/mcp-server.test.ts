import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { createMcpServer, type JsonRpcRequest } from '../src/mcp-server';
import type { ToolDef } from '../src/tools/types';

const echoTool: ToolDef = {
  name: 'echo',
  description: 'echo input',
  inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  handler: async (args) => ({ echoed: args.text }),
};

describe('mcp server (unit)', () => {
  test('initialize / tools/list / ping', async () => {
    const srv = createMcpServer({ tools: [echoTool], authorize: async () => ({ allow: true }) });
    const init = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
    expect(init).toMatchObject({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'litebuddy' }, capabilities: { tools: {} } } });
    expect(await srv.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    const list = await srv.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect((list?.result as { tools: unknown[] }).tools).toHaveLength(1);
    expect((list?.result as { tools: Array<{ name: string }> }).tools[0].name).toBe('echo');
    expect((await srv.handle({ jsonrpc: '2.0', id: 3, method: 'ping' }))?.result).toEqual({});
    const unknown = await srv.handle({ jsonrpc: '2.0', id: 4, method: 'nope' });
    expect(unknown?.error).toMatchObject({ code: -32601 });
  });

  test('tools/call executes after authorization; deny and errors return isError', async () => {
    const srv = createMcpServer({
      tools: [
        echoTool,
        { name: 'boom', description: 'x', inputSchema: { type: 'object' }, handler: async () => { throw new Error('boom'); } },
      ],
      authorize: async (tool) => (tool === 'echo' ? { allow: true } : { allow: false, reason: 'User denied' }),
    });
    const ok = await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'echo', arguments: { text: 'hi' } } });
    expect(JSON.parse((ok?.result as { content: Array<{ text: string }> }).content[0].text)).toEqual({ echoed: 'hi' });

    const denied = await srv.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'boom', arguments: {} } });
    expect(denied?.result).toMatchObject({ isError: true });
    expect((denied?.result as { content: Array<{ text: string }> }).content[0].text).toContain('User denied');

    const srv2 = createMcpServer({ tools: [echoTool], authorize: async () => ({ allow: true }), });
    const missing = await srv2.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } });
    expect(missing?.error).toMatchObject({ code: -32602 });
  });
});

describe('litebuddy-mcp stdio (integration)', () => {
  test('initialize -> tools/list -> tools/call (allow and deny)', async () => {
    const seen: Array<{ tool: string; token: string | null }> = [];
    const authServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        const token = req.headers.get('x-lb-token');
        const body = (await req.json()) as { tool: string };
        seen.push({ tool: body.tool, token });
        if (body.tool === 'computer_open_app') return Response.json({ allow: false, reason: 'Test denied' });
        return Response.json({ allow: true });
      },
    });

    const script = join(import.meta.dir, '..', 'src', 'mcp-server.ts');
    const proc = Bun.spawn({
      cmd: [process.execPath, script],
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...(process.env as Record<string, string>),
        LITEBUDDY_DAEMON_URL: `http://127.0.0.1:${authServer.port}`,
        LITEBUDDY_TOKEN: 'tok-1',
        LITEBUDDY_PROVIDER: 'codebuddy',
        LITEBUDDY_SESSION_ID: 'sess-1',
      },
    });

    const lines: string[] = [];
    void (async () => {
      const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx: number;
          while ((idx = buf.indexOf('\n')) >= 0) {
            lines.push(buf.slice(0, idx));
            buf = buf.slice(idx + 1);
          }
        }
      } catch {
        /* process closed */
      }
    })();
    const next = async (): Promise<Record<string, unknown>> => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (lines.length) return JSON.parse(lines.shift() as string);
        await Bun.sleep(10);
      }
      throw new Error('timeout waiting for mcp response');
    };

    const send = (msg: JsonRpcRequest) => proc.stdin.write(JSON.stringify(msg) + '\n');

    try {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
      const init = await next();
      expect(init).toMatchObject({ id: 1, result: { serverInfo: { name: 'litebuddy' } } });

      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const list = await next();
      const names = ((list.result as { tools: Array<{ name: string }> }).tools ?? []).map((t) => t.name);
      expect(names).toContain('computer_click');
      expect(names).toContain('computer_screenshot');
      expect(names).toContain('browser_login');
      expect(names).toContain('memory_propose');
      expect(names).toContain('decision_record');

      send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'computer_open_app', arguments: { name: 'Notes' } } });
      const denied = await next();
      expect((denied.result as { isError?: boolean }).isError).toBe(true);
      expect((denied.result as { content: Array<{ text: string }> }).content[0].text).toContain('Test denied');

      if (process.platform === 'darwin') {
        send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'computer_list_windows', arguments: {} } });
        const ok = await next();
        expect((ok.result as { isError?: boolean }).isError).toBeUndefined();
        const text = (ok.result as { content: Array<{ text: string }> }).content[0].text;
        expect(Array.isArray(JSON.parse(text))).toBe(true);
      }

      expect(seen.every((s) => s.token === 'tok-1')).toBe(true);
      expect(seen.map((s) => s.tool)).toContain('computer_open_app');
    } finally {
      proc.kill();
      authServer.stop(true);
    }
  }, 20000);
});
