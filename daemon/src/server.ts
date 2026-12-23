import type { ServerWebSocket } from 'bun';
import { VERSION, encodeServerMsg, parseClientMsg, type ClientMsg, type ProviderDetect, type ServerMsg } from './protocol';

export interface ClientData {
  authed: boolean;
}

export type ClientSocket = ServerWebSocket<ClientData>;

export interface ServerOptions {
  token: string;
  handle: (ws: ClientSocket, msg: ClientMsg) => void;
  port?: number;
  version?: string;
  providers?: () => ProviderDetect[];
  onConnect?: (ws: ClientSocket) => void;
}

export interface ServerHandle {
  url: string;
  port: number;
  stop: () => void;
  broadcast: (msg: ServerMsg) => void;
  send: (ws: ClientSocket, msg: ServerMsg) => void;
  clientCount: () => number;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function startServer(opts: ServerOptions): ServerHandle {
  const sockets = new Set<ClientSocket>();

  const send = (ws: ClientSocket, msg: ServerMsg) => {
    try {
      ws.send(encodeServerMsg(msg));
    } catch {
      /* socket already closed */
    }
  };

  const server = Bun.serve<ClientData, never>({
    hostname: '127.0.0.1',
    port: opts.port ?? 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname !== '/ws') return new Response('not found', { status: 404 });
      if (srv.upgrade(req, { data: { authed: false } })) return;
      return new Response('upgrade failed', { status: 400 });
    },
    websocket: {
      open() {},
      message(ws, raw) {
        const text = typeof raw === 'string' ? raw : raw.toString();
        if (!ws.data.authed) {
          let msg: unknown;
          try {
            msg = JSON.parse(text);
          } catch {
            ws.close(4000, 'bad json');
            return;
          }
          const hello = msg as { type?: unknown; token?: unknown };
          if (hello?.type !== 'hello' || typeof hello.token !== 'string' || !safeEqual(hello.token, opts.token)) {
            ws.close(4001, 'unauthorized');
            return;
          }
          ws.data.authed = true;
          sockets.add(ws);
          send(ws, { type: 'hello.ok', version: opts.version ?? VERSION, providers: opts.providers?.() ?? [] });
          opts.onConnect?.(ws);
          return;
        }

        const parsed = parseClientMsg(text);
        if (!parsed) {
          send(ws, { type: 'error', code: 'bad_message', message: 'Unable to parse message' });
          return;
        }
        if (parsed.type === 'hello') return;
        opts.handle(ws, parsed);
      },
      close(ws) {
        sockets.delete(ws);
      },
    },
  });

  const port = server.port ?? opts.port ?? 0;

  return {
    url: `ws://127.0.0.1:${port}/ws`,
    port,
    stop() {
      for (const ws of sockets) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      }
      sockets.clear();
      server.stop(true);
    },
    broadcast(msg) {
      const data = encodeServerMsg(msg);
      for (const ws of sockets) {
        try {
          ws.send(data);
        } catch {
          /* ignore */
        }
      }
    },
    send,
    clientCount: () => sockets.size,
  };
}
