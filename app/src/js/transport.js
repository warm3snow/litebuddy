export function createTransport() {
  const listeners = new Map();
  let ws = null;
  let currentUrl = null;
  let token = '';
  let attempts = 0;
  let manualClose = false;
  let connected = false;
  const queue = [];

  function safe(fn, arg) {
    try {
      fn(arg);
    } catch (err) {
      console.error('[litebuddy] handler error', err);
    }
  }

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    return () => listeners.get(type)?.delete(fn);
  }

  function emit(msg) {
    const type = msg && msg.type;
    for (const fn of listeners.get(type) ?? []) safe(fn, msg);
    for (const fn of listeners.get('*') ?? []) safe(fn, msg);
  }

  function rawSend(msg) {
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  function send(msg) {
    if (ws && ws.readyState === WebSocket.OPEN && connected) {
      rawSend(msg);
      return;
    }
    queue.push(msg);
  }

  function open() {
    ws = new WebSocket(currentUrl);
    ws.onopen = () => {
      attempts = 0;
      rawSend({ type: 'hello', token });
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.type === 'hello.ok') {
        connected = true;
        emit(msg);
        while (queue.length) rawSend(queue.shift());
        return;
      }
      emit(msg);
    };
    ws.onclose = () => {
      connected = false;
      emit({ type: 'connection', state: 'disconnected' });
      if (!manualClose) {
        attempts = Math.min(attempts + 1, 5);
        const delay = Math.min(500 * 2 ** (attempts - 1), 8000);
        setTimeout(() => {
          if (!manualClose) open();
        }, delay);
      }
    };
    ws.onerror = () => {};
  }

  function connect(url) {
    currentUrl = url;
    manualClose = false;
    try {
      token = new URL(url).searchParams.get('token') ?? '';
    } catch {
      token = '';
    }
    open();
  }

  function close() {
    manualClose = true;
    connected = false;
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  }

  return {
    on,
    send,
    connect,
    close,
    get connected() {
      return connected;
    },
  };
}
