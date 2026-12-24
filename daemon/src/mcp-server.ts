import { HelperClient } from './tools/helper';
import { buildComputerTools } from './tools/computer';
import { BrowserSession, buildBrowserTools } from './tools/browser';
import { buildMemoryTools } from './tools/memory';
import { authorizeConfigFromEnv, authorizeTool, type AuthorizeResult } from './tools/authorize';
import type { ToolDef } from './tools/types';

export interface McpServerOptions {
  tools: ToolDef[];
  authorize: (tool: string, input: Record<string, unknown>) => Promise<AuthorizeResult>;
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function createMcpServer(opts: McpServerOptions) {
  const byName = new Map(opts.tools.map((t) => [t.name, t]));

  async function handle(req: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    const id = req.id;
    const method = req.method ?? '';
    const params = req.params ?? {};

    if (method.startsWith('notifications/')) return null;

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'litebuddy', version: '0.1.2' },
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          tools: opts.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
        },
      };
    }
    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const args = params.arguments && typeof params.arguments === 'object' ? (params.arguments as Record<string, unknown>) : {};
      const tool = byName.get(name);
      if (!tool) {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: `unknown tool: ${name}` } };
      }
      try {
        const auth = await opts.authorize(name, args);
        if (!auth.allow) {
          return {
            jsonrpc: '2.0',
            id,
            result: { content: [{ type: 'text', text: `Operation denied by litebuddy policy: ${auth.reason ?? 'not allowed'}` }], isError: true },
          };
        }
        const out = await tool.handler(args);
        const text = typeof out === 'string' ? out : JSON.stringify(out);
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } };
      } catch (err) {
        return {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `Tool execution failed: ${err instanceof Error ? err.message : String(err)}` }], isError: true },
        };
      }
    }
    if (id === undefined || id === null) return null;
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } };
  }

  return { handle };
}

export async function runMcpStdio(): Promise<void> {
  const cfg = authorizeConfigFromEnv();
  const helper = new HelperClient();
  const browser = new BrowserSession({
    headless: process.env.LITEBUDDY_BROWSER_HEADED !== '1',
    channel: process.env.LITEBUDDY_BROWSER_CHANNEL || undefined,
    onFrame: (frame) => {
      if (!cfg.daemonUrl) return;
      fetch(`${cfg.daemonUrl}/live/frame`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-lb-token': cfg.token },
        body: JSON.stringify({ ...frame, sessionId: cfg.sessionId }),
      }).catch(() => {});
    },
  });
  const tools = [...buildComputerTools(helper), ...buildBrowserTools(browser), ...buildMemoryTools(cfg)];
  const server = createMcpServer({
    tools,
    authorize: (tool, input) => authorizeTool(tool, input, cfg),
  });

  const decoder = new TextDecoder();
  let buf = '';
  const write = (obj: Record<string, unknown>) => {
    process.stdout.write(JSON.stringify(obj) + '\n');
  };

  for await (const chunk of Bun.stdin.stream()) {
    buf += decoder.decode(chunk, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      let req: JsonRpcRequest;
      try {
        req = JSON.parse(line);
      } catch {
        write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
        continue;
      }
      const res = await server.handle(req);
      if (res) write(res);
    }
  }
  helper.close();
  await browser.close();
}

if (import.meta.main) await runMcpStdio();
