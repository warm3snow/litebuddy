import { startServer } from './server';
import type { ClientMsg } from './protocol';

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const token = process.env.LITEBUDDY_TOKEN || randomToken();
const port = Number(process.env.LITEBUDDY_PORT || 0) || undefined;

const server = startServer({
  token,
  port,
  handle(_ws, msg: ClientMsg) {
    // 业务消息在后续任务中接线；此处先做最小应答
    if (msg.type === 'providers.list') server.broadcast({ type: 'error', code: 'not_ready', message: 'providers 尚未接入' });
  },
});

// 宿主进程读取这一行获得连接地址（含 token）
process.stdout.write(`LITEBUDDY_WS=${server.url}?token=${token}\n`);

const shutdown = () => {
  server.stop();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
