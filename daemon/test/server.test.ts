import { describe, expect, test } from 'bun:test';
import { startServer } from '../src/server';
import type { ClientMsg, ServerMsg } from '../src/protocol';

function wait(ms: number) {
  return new Promise((res) => setTimeout(res, ms));
}

describe('ws server', () => {
  test('rejects wrong token and accepts hello', async () => {
    const srv = startServer({ token: 't0ken', handle: () => {} });
    const bad = new WebSocket(`${srv.url}?token=wrong`);
    await new Promise<void>((res) => {
      bad.onclose = () => res();
      bad.onopen = () => bad.send(JSON.stringify({ type: 'hello', token: 'wrong' }));
    });
    expect(srv.clientCount()).toBe(0);

    const ok = new WebSocket(`${srv.url}?token=t0ken`);
    const got: ServerMsg[] = [];
    ok.onmessage = (e) => got.push(JSON.parse(String(e.data)));
    await new Promise<void>((res) => {
      ok.onopen = () => {
        ok.send(JSON.stringify({ type: 'hello', token: 't0ken' }));
        res();
      };
    });
    await wait(40);
    expect(got[0]).toMatchObject({ type: 'hello.ok' });
    expect(srv.clientCount()).toBe(1);
    ok.close();
    srv.stop();
  });

  test('forwards validated messages after hello and rejects invalid ones', async () => {
    const seen: ClientMsg[] = [];
    const srv = startServer({ token: 't0ken', handle: (_ws, m) => seen.push(m) });
    const ws = new WebSocket(`${srv.url}?token=t0ken`);
    const replies: ServerMsg[] = [];
    ws.onmessage = (e) => replies.push(JSON.parse(String(e.data)));
    await new Promise<void>((res) => {
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'hello', token: 't0ken' }));
        ws.send(JSON.stringify({ type: 'chat.send', text: 'hi' }));
        ws.send(JSON.stringify({ type: 'config.set', patch: { appearance: 'dark' } }));
        ws.send(JSON.stringify({ type: 'session.continue', sessionId: 'abc' }));
        ws.send(JSON.stringify({ type: 'nope' }));
        res();
      };
    });
    await wait(50);
    expect(seen).toHaveLength(3);
    expect(seen[0]).toMatchObject({ type: 'chat.send', text: 'hi' });
    expect(seen[1]).toMatchObject({ type: 'config.set', patch: { appearance: 'dark' } });
    expect(seen[2]).toMatchObject({ type: 'session.continue', sessionId: 'abc' });
    expect(replies.some((r) => r.type === 'error' && r.code === 'bad_message')).toBe(true);
    ws.close();
    srv.stop();
  });

  test('broadcast reaches authenticated clients only', async () => {
    const srv = startServer({ token: 't0ken', handle: () => {} });
    const got: ServerMsg[] = [];
    const ws = new WebSocket(`${srv.url}?token=t0ken`);
    ws.onmessage = (e) => got.push(JSON.parse(String(e.data)));
    await new Promise<void>((res) => {
      ws.onopen = () => {
        ws.send(JSON.stringify({ type: 'hello', token: 't0ken' }));
        res();
      };
    });
    await wait(30);
    srv.broadcast({ type: 'notify', kind: 'done', title: 'Task complete', body: 'ok' });
    await wait(40);
    expect(got.some((m) => m.type === 'notify')).toBe(true);
    ws.close();
    srv.stop();
  });
});
