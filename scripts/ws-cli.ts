/**
 * Simple WS debug client:
 *   bun run scripts/ws-cli.ts "<ws url with token>" "<prompt>" [allow|deny]
 * Auto-replies to approval.request with the third argument (does not reply by default).
 */
const [, , wsUrl, prompt, approvalAction] = process.argv;
if (!wsUrl || !prompt) {
  console.error('usage: bun run scripts/ws-cli.ts "<ws url with token>" "<prompt>" [allow|deny]');
  process.exit(1);
}

const token = new URL(wsUrl).searchParams.get('token') ?? '';
const ws = new WebSocket(wsUrl);

ws.onopen = () => {
  ws.send(JSON.stringify({ type: 'hello', token }));
  ws.send(JSON.stringify({ type: 'chat.send', text: prompt }));
};

const timer = setTimeout(() => {
  console.error('timeout');
  ws.close();
  process.exit(1);
}, 180_000);

ws.onmessage = (e) => {
  const msg = JSON.parse(String(e.data));
  if (msg.type === 'notify' || msg.type === 'approval.request' || msg.type === 'error') {
    console.log(JSON.stringify(msg));
  }
  if (msg.type === 'step.start') console.log(`[step] ${msg.code} ${msg.title} (${msg.meta})`);
  if (msg.type === 'step.update') console.log(`[step] ${msg.id} ${msg.status} ${msg.meta ?? ''}`);
  if (msg.type === 'text.done') console.log(`[text] ${String(msg.html).replace(/\n/g, ' ')}`);
  if (msg.type === 'approval.request' && (approvalAction === 'allow' || approvalAction === 'deny')) {
    console.log('[auto-respond]', approvalAction);
    ws.send(JSON.stringify({ type: 'approval.respond', id: msg.id, action: approvalAction }));
  }
  if (msg.type === 'run.end') {
    console.log(`[end] ok=${msg.ok} steps=${msg.steps} error=${msg.error ?? ''}`);
    setTimeout(() => {
      clearTimeout(timer);
      ws.close();
      process.exit(msg.ok ? 0 : 2);
    }, 200);
  }
};
ws.onerror = (e) => {
  console.error('ws error', e);
  process.exit(1);
};
