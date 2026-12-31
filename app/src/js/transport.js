const SUPPORTED_PROTOCOL_VERSION = 1;
const HEARTBEAT_MS = 20_000;
const HEARTBEAT_TIMEOUT_MS = 45_000;

export function createTransport() {
  const listeners = new Map();
  let ws = null;
  let currentUrl = null;
  let token = '';
  let attempts = 0;
  let manualClose = false;
  let connected = false;
  const queue = [];
  let heartbeatTimer = null;
  let lastPong = 0;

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

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    lastPong = Date.now();
    heartbeatTimer = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN || !connected) return;
      if (Date.now() - lastPong > HEARTBEAT_TIMEOUT_MS) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        return;
      }
      rawSend({ type: 'ping' });
    }, HEARTBEAT_MS);
  }

  function scheduleReconnect() {
    if (manualClose) return;
    attempts = Math.min(attempts + 1, 5);
    const base = Math.min(500 * 2 ** (attempts - 1), 8000);
    const delay = Math.round(base * (0.5 + Math.random() * 0.5));
    setTimeout(() => {
      if (!manualClose) open();
    }, delay);
  }

  function open() {
    ws = new WebSocket(currentUrl);
    ws.onopen = () => {
      rawSend({ type: 'hello', token });
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.type === 'pong') {
        lastPong = Date.now();
        return;
      }
      if (msg.type === 'hello.ok') {
        if (typeof msg.protocolVersion === 'number' && msg.protocolVersion !== SUPPORTED_PROTOCOL_VERSION) {
          manualClose = true;
          connected = false;
          emit({
            type: 'error',
            code: 'protocol_mismatch',
            message: `Daemon protocol v${msg.protocolVersion} is not supported by this app (expected v${SUPPORTED_PROTOCOL_VERSION}). Update the app.`,
          });
          try {
            ws.close();
          } catch {
            /* ignore */
          }
          return;
        }
        attempts = 0;
        connected = true;
        startHeartbeat();
        emit(msg);
        while (queue.length) rawSend(queue.shift());
        return;
      }
      emit(msg);
    };
    ws.onclose = (ev) => {
      connected = false;
      stopHeartbeat();
      if (!manualClose) emit({ type: 'connection', state: 'disconnected' });
      if (ev?.code === 4001) {
        manualClose = true;
        emit({ type: 'error', code: 'unauthorized', message: 'Daemon rejected the session token. Restart the app to reconnect.' });
        return;
      }
      scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  function connect(url) {
    currentUrl = url;
    manualClose = false;
    attempts = 0;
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
    stopHeartbeat();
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
