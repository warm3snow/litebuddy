import { mdToHtml } from './markdown.js';
import { sanitizeHtml } from './sanitize.js';
import { t } from './locale.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const SPARK =
  '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>';

export function nowHM() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  return ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's';
}

const STEP_VERB_KEYS = { running: 'step.executing', done: 'step.executed', waiting: 'step.waiting', denied: 'step.denied', error: 'step.failed' };
function stepVerb(status) {
  return t(STEP_VERB_KEYS[status] || 'step.executing');
}
const STEP_GLYPHS = { done: '✓', denied: '✕', error: '✕', waiting: '…' };

function fmtStepDur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return Math.max(1, Math.round(ms)) + 'ms';
  return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + 's';
}

function durLabel(ms) {
  const s = fmtStepDur(ms);
  return s ? `· ${s}` : '';
}

function stepNode(step) {
  const thinking = step.kind === 'thinking';
  const status = step.status || 'done';
  const n = document.createElement('div');
  n.className = `step${thinking ? ' thinking' : ''} ${status}`;
  if (!thinking && step.id) n.dataset.id = step.id;
  n.innerHTML = `
    <span class="step-ico">${esc(thinking ? 'think' : step.code || 'think')}</span>
    <div class="step-body">
      <div class="step-line">
        <span class="step-verb">${esc(thinking ? t(status === 'running' ? 'step.thinking' : 'step.thought') : stepVerb(status))}</span>
        <span class="step-dur">${esc(durLabel(step.durationMs))}</span>
        <span class="step-title">${esc(step.title ?? '')}</span>
        <span class="step-meta">${esc(step.meta ?? '')}</span>
      </div>
      <pre class="step-detail">${esc(thinking ? step.text ?? '' : step.detail ?? '')}</pre>
    </div>
    <span class="step-state">${esc(STEP_GLYPHS[status] ?? '')}</span>`;
  n.addEventListener('click', () => n.classList.toggle('open'));
  return n;
}

function wireRunToggle(run, head, onToggle) {
  head.setAttribute('role', 'button');
  head.tabIndex = 0;
  const toggle = () => {
    run.classList.toggle('open');
    onToggle?.(run.classList.contains('open'));
  };
  head.addEventListener('click', toggle);
  head.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  });
}

function runHeadHtml(ok, statusText, model) {
  return `<span class="run-caret" aria-hidden="true">▸</span>
    <span class="run-ico">${ok ? '<span class="run-ok">✓</span>' : '<span class="run-ok" style="color:var(--danger)">✕</span>'}</span>
    <span class="run-status">${esc(statusText)}</span>
    ${model !== undefined ? `<span class="run-model">${esc(model)}</span>` : ''}`;
}

export function createTraceBlock(trace) {
  const steps = Array.isArray(trace?.steps)
    ? trace.steps.filter((s) => s && (s.kind === 'thinking' || s.kind === 'tool'))
    : [];
  if (!steps.length) return null;
  const toolCount = steps.filter((s) => s.kind !== 'thinking').length;
  const ok = trace.ok !== false;
  const run = document.createElement('div');
  run.className = 'run done';
  const head = document.createElement('div');
  head.className = 'run-head';
  head.title = t('trace.expandToggle');
  head.innerHTML = runHeadHtml(
    ok,
    `${t(ok ? 'trace.done' : 'trace.failed')} · ${t('trace.steps', { count: toolCount || steps.length })} · ${fmtDur(trace.durationMs ?? 0)}`
  );
  const box = document.createElement('div');
  box.className = 'steps';
  for (const s of steps) box.append(stepNode({ ...s, status: s.status || 'done' }));
  wireRunToggle(run, head);
  run.append(head, box);
  return run;
}

const scrollStates = new WeakMap();
const SCROLL_FOLLOW_THRESHOLD = 48;

export function initChatScroll(chat) {
  if (!chat || scrollStates.has(chat)) return;
  const state = { pinned: true, lastTop: chat.scrollTop };
  scrollStates.set(chat, state);
  chat.addEventListener(
    'scroll',
    () => {
      state.pinned = chat.scrollHeight - chat.scrollTop - chat.clientHeight <= SCROLL_FOLLOW_THRESHOLD;
      state.lastTop = chat.scrollTop;
    },
    { passive: true }
  );
}

export function scrollBottom(chat, smooth = true) {
  const state = scrollStates.get(chat);
  if (state) state.pinned = true;
  try {
    chat.scrollTo({ top: chat.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  } catch {
    chat.scrollTop = chat.scrollHeight;
  }
  if (state) state.lastTop = chat.scrollTop;
}

/** Keep the view pinned to the latest output only while the user is already at the bottom. */
export function followBottom(chat) {
  const state = scrollStates.get(chat);
  if (!state || !state.pinned) return;
  // Detect a user scroll (including the frame before its async scroll event) by comparing
  // the current position with the last position we left the viewport at.
  if (Math.abs(chat.scrollTop - state.lastTop) > 1) {
    const gap = chat.scrollHeight - chat.scrollTop - chat.clientHeight;
    if (gap > SCROLL_FOLLOW_THRESHOLD) {
      state.pinned = false;
      state.lastTop = chat.scrollTop;
      return;
    }
  }
  chat.scrollTop = chat.scrollHeight;
  state.lastTop = chat.scrollTop;
}

function attIcon(a) {
  if (a.kind === 'shot' || a.kind === 'image') return '<span class="att-thumb"></span>';
  if (a.kind === 'pdf') return '<span class="att-ico">PDF</span>';
  return '<span class="att-ico">FILE</span>';
}

export function attIconHtml(a) {
  return attIcon(a);
}

export function appendUser(chat, text, atts = [], opts = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'msg user';
  const attHtml = atts.length
    ? `<div class="att-row">${atts.map((a) => `<span class="att">${attIcon(a)}<span>${esc(a.name)}</span></span>`).join('')}</div>`
    : '';
  const rewindHtml = opts.onRewind
    ? `<button class="rewind-btn" type="button" title="${esc(t('chat.rewindTitle'))}">${esc(t('chat.rewind'))}</button>`
    : '';
  wrap.innerHTML = `<div class="user-col">${attHtml}${text ? `<div class="bubble">${esc(text)}</div>` : ''}${rewindHtml}</div>`;
  if (opts.onRewind) {
    const btn = wrap.querySelector('.rewind-btn');
    let armed = false;
    let timer = null;
    btn.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        btn.classList.add('confirm');
        btn.textContent = t('chat.confirmRewind');
        timer = setTimeout(() => {
          armed = false;
          btn.classList.remove('confirm');
          btn.textContent = t('chat.rewind');
        }, 3000);
        return;
      }
      clearTimeout(timer);
      armed = false;
      btn.classList.remove('confirm');
      btn.textContent = t('chat.rewind');
      opts.onRewind();
    });
  }
  chat.append(wrap);
  return wrap;
}

export function appendCommandCard(chat, spec = {}) {
  const card = document.createElement('div');
  card.className = 'cmd-card';
  const rows = Array.isArray(spec.rows) && spec.rows.length
    ? `<div class="cmd-rows">${spec.rows
        .map((r) => `<div class="cmd-row"><code class="cmd-code">${esc(r.code)}</code><span class="cmd-desc">${esc(r.desc)}</span></div>`)
        .join('')}</div>`
    : '';
  const chips = Array.isArray(spec.chips) && spec.chips.length
    ? `<div class="cmd-chips">${spec.chips
        .map(
          (c) =>
            `<button class="cmd-chip${String(c.value ?? '') === String(spec.activeValue ?? '') ? ' on' : ''}" type="button" data-value="${esc(c.value ?? '')}">${esc(c.name ?? c.value ?? '')}</button>`
        )
        .join('')}</div>`
    : '';
  card.innerHTML = `
    <div class="cmd-head">${spec.label ? `<span class="cmd-label">${esc(spec.label)}</span>` : ''}<span class="cmd-title">${esc(spec.title ?? '')}</span></div>
    ${spec.subtitle ? `<div class="cmd-sub">${esc(spec.subtitle)}</div>` : ''}
    ${rows}
    ${chips}
    ${spec.footer ? `<div class="cmd-foot">${esc(spec.footer)}</div>` : ''}`;
  const chipList = card.querySelector('.cmd-chips');
  if (chipList && typeof spec.onPick === 'function') {
    chipList.addEventListener('click', (e) => {
      const btn = e.target.closest('.cmd-chip');
      if (!btn) return;
      const nextTitle = spec.onPick(btn.dataset.value ?? '');
      for (const c of chipList.querySelectorAll('.cmd-chip')) c.classList.toggle('on', c === btn);
      const titleEl = card.querySelector('.cmd-title');
      if (titleEl && typeof nextTitle === 'string') titleEl.textContent = nextTitle;
    });
  }
  chat.append(card);
  scrollBottom(chat, false);
  return card;
}

export function appendSystem(chat, text, isError = false) {
  const node = document.createElement('div');
  node.className = 'sys-msg' + (isError ? ' error' : '');
  node.textContent = text;
  chat.append(node);
  followBottom(chat);
  return node;
}

export function renderWelcome(chat) {
  chat.innerHTML = `
    <div class="empty-state">
      <div class="empty-logo">
        <svg width="18" height="18" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>
      </div>
      <h3>${esc(t('chat.welcomeTitle'))}</h3>
      <p>${esc(t('chat.welcomeSubtitle'))}</p>
      <div class="starter-row">
        <button class="starter" type="button" data-prompt="${esc(t('chat.starter1Prompt'))}">${esc(t('chat.starter1Label'))}</button>
        <button class="starter" type="button" data-prompt="${esc(t('chat.starter2Prompt'))}">${esc(t('chat.starter2Label'))}</button>
        <button class="starter" type="button" data-prompt="${esc(t('chat.starter3Prompt'))}">${esc(t('chat.starter3Label'))}</button>
      </div>
    </div>`;
}

function applyLiveFrame(live, dataUrl) {
  if (!dataUrl) return;
  const frames = live.querySelectorAll('.live-frame');
  if (!frames.length) return;
  const active = live.querySelector('.live-frame.on');
  const next = active === frames[0] ? frames[1] : frames[0];
  const token = String((Number(live.dataset.frameToken) || 0) + 1);
  live.dataset.frameToken = token;
  const reveal = () => {
    if (live.dataset.frameToken !== token) return;
    if (active && active !== next) active.classList.remove('on');
    next.classList.add('on');
  };
  if (next.dataset.src === dataUrl) {
    reveal();
    return;
  }
  next.dataset.src = dataUrl;
  next.onload = reveal;
  next.onerror = reveal;
  next.src = dataUrl;
}

function wireLiveCard(live, liveControl) {
  const stage = live.querySelector('.live-stage');
  const controls = live.querySelector('.live-controls');
  const input = live.querySelector('.live-input');
  const send = (payload) => {
    try {
      liveControl?.sendInput?.(payload);
    } catch {
      /* ignore send failures */
    }
  };
  const buttonName = (b) => (b === 1 ? 'middle' : b === 2 ? 'right' : 'left');
  const norm = (e) => {
    const r = stage.getBoundingClientRect();
    if (!r.width || !r.height) return { x: 0.5, y: 0.5 };
    return {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
  };

  let pointerId = null;
  let last = { x: 0.5, y: 0.5 };
  stage.addEventListener('pointerdown', (e) => {
    if (!live.classList.contains('interactive')) return;
    e.preventDefault();
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    stage.focus({ preventScroll: true });
    pointerId = e.pointerId;
    last = norm(e);
    send({ action: 'mouse_down', ...last, button: buttonName(e.button) });
  });
  stage.addEventListener('pointermove', (e) => {
    if (pointerId === null || pointerId !== e.pointerId) return;
    e.preventDefault();
    last = norm(e);
    send({ action: 'mouse_move', ...last });
  });
  const endPointer = (e) => {
    if (pointerId === null || pointerId !== e.pointerId) return;
    pointerId = null;
    const p = e.clientX || e.clientY ? norm(e) : last;
    last = p;
    send({ action: 'mouse_up', ...p, button: buttonName(e.button) });
  };
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);
  stage.addEventListener('contextmenu', (e) => {
    if (live.classList.contains('interactive')) e.preventDefault();
  });

  let wheelTimer = 0;
  const wheel = { x: 0.5, y: 0.5, dx: 0, dy: 0 };
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!live.classList.contains('interactive')) return;
      e.preventDefault();
      const p = norm(e);
      wheel.x = p.x;
      wheel.y = p.y;
      wheel.dx += e.deltaX;
      wheel.dy += e.deltaY;
      if (!wheelTimer) {
        wheelTimer = setTimeout(() => {
          wheelTimer = 0;
          const { x, y } = wheel;
          const dx = Math.max(-5000, Math.min(5000, wheel.dx));
          const dy = Math.max(-5000, Math.min(5000, wheel.dy));
          wheel.dx = 0;
          wheel.dy = 0;
          if (dx || dy) send({ action: 'wheel', x, y, dx, dy });
        }, 40);
      }
    },
    { passive: false }
  );

  const sendText = () => {
    const text = input.value;
    if (!text) return;
    input.value = '';
    send({ action: 'type', text });
    stage.focus({ preventScroll: true });
  };

  controls.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.dataset.act === 'window') {
      try {
        liveControl?.openWindow?.();
      } catch {
        /* ignore */
      }
      return;
    }
    if (btn.dataset.act === 'send-text') {
      sendText();
      return;
    }
    if (btn.dataset.key) {
      send({ action: 'key', key: btn.dataset.key });
      stage.focus({ preventScroll: true });
    }
  });

  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (input.value) sendText();
    else send({ action: 'key', key: 'Enter' });
  });

  live.addEventListener('keydown', (e) => {
    if (!live.classList.contains('interactive')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.length === 1) {
      e.preventDefault();
      send({ action: 'type', text: e.key });
      return;
    }
    const keys = ['Backspace', 'Enter', 'Tab', 'Escape', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (keys.includes(e.key)) {
      e.preventDefault();
      send({ action: 'key', key: e.key });
    }
  });
}

export function createAgentMessage(chat, { model = '', liveControl = {} } = {}) {
  const root = document.createElement('div');
  root.className = 'msg agent';
  root.innerHTML = `
    <div class="avatar" aria-hidden="true">${SPARK}</div>
    <div class="msg-body">
      <div class="agent-head">
        <span class="agent-name">LiteBuddy</span>
        <span class="agent-time">${nowHM()}</span>
        <span class="agent-badge" style="display:none">${esc(t('trace.answerBadge'))}</span>
      </div>
      <div class="run open">
        <div class="run-head" role="button" tabindex="0" title="${esc(t('trace.expandToggle'))}">
          <span class="run-caret" aria-hidden="true">▸</span>
          <span class="run-ico"><span class="spinner"></span></span>
          <span class="run-status">${esc(t('trace.runRunning'))}</span>
          <span class="run-model">${esc(model)}</span>
        </div>
        <div class="steps"></div>
      </div>
      <div class="approval-slot"></div>
      <div class="answer-slot"></div>
    </div>`;
  chat.append(root);

  const stepsBox = root.querySelector('.steps');
  const runEl = root.querySelector('.run');
  const runHead = root.querySelector('.run-head');
  const approvalSlot = root.querySelector('.approval-slot');
  const answerSlot = root.querySelector('.answer-slot');
  const runIco = root.querySelector('.run-ico');
  const runStatus = root.querySelector('.run-status');
  const badge = root.querySelector('.agent-badge');
  const runModel = root.querySelector('.run-model');
  const stepEls = new Map();
  const stepStart = new Map();
  let answerEl = null;
  let streamEl = null;
  let streamRaw = '';
  let streamTimer = null;
  let stepCount = 0;
  let lastHtml = '';
  let thinkingEl = null;
  let thinkingBuf = '';
  let thinkingStart = 0;
  let userToggledRun = false;
  wireRunToggle(runEl, runHead, () => {
    userToggledRun = true;
  });

  function endThinking() {
    if (!thinkingEl) return;
    const el = thinkingEl;
    thinkingEl = null;
    el.classList.remove('running');
    el.classList.add('done');
    const verb = el.querySelector('.step-verb');
    if (verb) verb.textContent = t('step.thought');
    const st = el.querySelector('.step-state');
    if (st) st.textContent = '✓';
    const detail = el.querySelector('.step-detail');
    if (detail) detail.textContent = thinkingBuf;
    const dur = el.querySelector('.step-dur');
    if (dur && thinkingStart) dur.textContent = durLabel(Date.now() - thinkingStart);
    thinkingStart = 0;
  }

  function startThinking() {
    endThinking();
    thinkingBuf = '';
    thinkingStart = Date.now();
    const n = stepNode({ kind: 'thinking', status: 'running', text: '' });
    stepsBox.append(n);
    thinkingEl = n;
  }

  function pushThinking(text) {
    if (!thinkingEl) startThinking();
    thinkingBuf += text;
    const detail = thinkingEl?.querySelector('.step-detail');
    if (detail) detail.textContent = thinkingBuf;
  }

  function renderStream() {
    streamTimer = null;
    if (!streamEl) return;
    streamEl.innerHTML = mdToHtml(streamRaw);
    followBottom(chat);
  }

  function ensureAnswer() {
    if (!answerEl) {
      answerEl = document.createElement('div');
      answerEl.className = 'answer';
      answerSlot.append(answerEl);
    }
    return answerEl;
  }

  return {
    root,
    get stepCount() {
      return stepCount;
    },
    get lastHtml() {
      return lastHtml;
    },
    setModel(m) {
      if (m) runModel.textContent = m;
    },
    startStep(ev) {
      stepCount++;
      endThinking();
      const n = stepNode({ kind: 'tool', ...ev, status: 'running' });
      stepsBox.append(n);
      stepEls.set(ev.id, n);
      stepStart.set(ev.id, Date.now());
    },
    updateStep(ev) {
      const n = stepEls.get(ev.id);
      if (!n) return;
      n.classList.remove('running', 'waiting', 'done', 'denied', 'error');
      const status = ev.status || 'running';
      n.classList.add(status);
      if (ev.meta) {
        const meta = n.querySelector('.step-meta');
        if (meta) meta.textContent = ev.meta;
      }
      const verb = n.querySelector('.step-verb');
      if (verb) verb.textContent = stepVerb(status);
      const st = n.querySelector('.step-state');
      if (st) st.textContent = STEP_GLYPHS[status] ?? '';
      const dur = n.querySelector('.step-dur');
      if (dur && !dur.textContent && status !== 'running' && status !== 'waiting') {
        const started = stepStart.get(ev.id);
        if (started) dur.textContent = durLabel(Date.now() - started);
      }
    },
    startThinking,
    appendThinking(text) {
      pushThinking(text ?? '');
    },
    endThinking,
    appendText(text) {
      endThinking();
      const a = ensureAnswer();
      if (!streamEl) {
        a.innerHTML = '<div class="stream"></div>';
        streamEl = a.querySelector('.stream');
        streamRaw = '';
      }
      streamRaw += text;
      if (!streamTimer) {
        // Keep streaming cheap for long answers by rendering less often as the text grows.
        const delay = streamRaw.length > 24_000 ? 200 : streamRaw.length > 8_000 ? 90 : 40;
        streamTimer = setTimeout(renderStream, delay);
      }
    },
    setHtml(html) {
      endThinking();
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }
      streamEl = null;
      streamRaw = '';
      lastHtml = html || '';
      const a = ensureAnswer();
      a.innerHTML = sanitizeHtml(lastHtml);
      followBottom(chat);
    },
    addSteerMessage(text, atts = []) {
      endThinking();
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }
      if (streamEl) {
        streamEl.innerHTML = mdToHtml(streamRaw);
        streamEl = null;
      }
      streamRaw = '';
      answerEl = null;
      const wrap = document.createElement('div');
      wrap.className = 'inline-steer';
      const list = Array.isArray(atts) ? atts : [];
      const attHtml = list.length
        ? `<div class="att-row">${list.map((a) => `<span class="att">${attIcon(a)}<span>${esc(a.name)}</span></span>`).join('')}</div>`
        : '';
      wrap.innerHTML = `<div class="user-col">${attHtml}${text ? `<div class="bubble">${esc(text)}</div>` : ''}</div>`;
      answerSlot.append(wrap);
    },
    addApprovalCard(card) {
      approvalSlot.append(card);
      followBottom(chat);
    },
    setLiveFrame(frame) {
      let live = answerSlot.querySelector('.live');
      const created = !live;
      if (!live) {
        live = document.createElement('div');
        live.className = 'live';
        live.innerHTML = `
          <div class="live-bar">
            <span class="tl r"></span><span class="tl y"></span><span class="tl g"></span>
            <span class="live-url"></span>
            <span class="live-tag"></span>
          </div>
          <div class="live-body">
            <div class="live-stage" tabindex="0">
              <img class="live-frame" alt="${esc(t('live.previewAlt'))}" draggable="false">
              <img class="live-frame" alt="" draggable="false" aria-hidden="true">
            </div>
            <div class="live-controls" hidden>
              <div class="live-keys">
                <input class="live-input" type="text" placeholder="${esc(t('live.inputPlaceholder'))}" autocomplete="off" spellcheck="false">
                <button type="button" class="lbtn primary" data-act="send-text">${esc(t('common.send'))}</button>
              </div>
              <div class="live-keys">
                <button type="button" class="lbtn" data-key="Backspace">⌫</button>
                <button type="button" class="lbtn" data-key="Enter">Enter</button>
                <button type="button" class="lbtn" data-key="Tab">Tab</button>
                <span class="live-hint">${esc(t('live.hint'))}</span>
                <button type="button" class="lbtn" data-act="window">${esc(t('live.openWindow'))}</button>
              </div>
            </div>
          </div>`;
        answerSlot.prepend(live);
        wireLiveCard(live, liveControl);
      }
      const interactive = frame.interactive === true;
      const toggled = live.classList.contains('interactive') !== interactive;
      live.classList.toggle('interactive', interactive);
      const controls = live.querySelector('.live-controls');
      if (controls) controls.hidden = !interactive;
      live.querySelector('.live-url').textContent = frame.caption || '';
      live.querySelector('.live-tag').textContent = t(
        frame.kind === 'screen' ? 'live.tagScreen' : interactive ? 'live.tagLogin' : 'live.tagBrowser'
      );
      applyLiveFrame(live, frame.dataUrl);
      if (!interactive || created || toggled) followBottom(chat);
    },
    finish({ ok, durationMs, error, steps }) {
      endThinking();
      if (streamTimer) {
        clearTimeout(streamTimer);
        streamTimer = null;
      }
      if (streamEl) {
        renderStream();
        streamEl = null;
      }
      const cancelled = !ok && error === 'Cancelled';
      runIco.innerHTML = ok
        ? '<span class="run-ok">✓</span>'
        : cancelled
          ? '<span class="run-ok" style="color:var(--warn)">■</span>'
          : '<span class="run-ok" style="color:var(--danger)">✕</span>';
      runStatus.textContent = ok
        ? t('trace.finishedDone', { steps: steps ?? stepCount, duration: fmtDur(durationMs) })
        : cancelled
          ? t('trace.finishedStopped', { steps: steps ?? stepCount, duration: fmtDur(durationMs) })
          : t('trace.finishedFailed', { error: error || t('trace.runFailed') });
      if (!userToggledRun) runEl.classList.remove('open');
      if (ok) badge.style.display = '';
    },
  };
}

export function createApprovalCard(req, onRespond) {
  const isMemory = req.kind === 'memory';
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="perm ${isMemory ? 'memory' : 'risk'}">
    <div class="perm-top">
      <span class="perm-ico">${isMemory ? 'M' : '!'}</span>
      <span class="perm-heading">${esc(t(isMemory ? 'approval.memoryTitle' : 'approval.riskTitle'))}</span>
      <span class="perm-sub">${esc(t('approval.needsConfirm'))}</span>
      <span class="perm-tool">${esc(isMemory ? 'memory' : req.tool)}</span>
    </div>
    <div class="perm-title">${esc(req.title)}</div>
    ${req.target ? `<div class="perm-target">${esc(req.target)}</div>` : ''}
    ${req.detail ? `<div class="perm-detail">${esc(req.detail)}</div>` : ''}
    <div class="perm-actions">
      <button class="pbtn ghost" type="button" data-act="deny">${esc(t(isMemory ? 'approval.ignore' : 'approval.deny'))}</button>
      <button class="pbtn primary" type="button" data-act="allow">${esc(t(isMemory ? 'approval.approveWrite' : 'approval.allow'))}</button>
    </div>
  </div>`;
  const card = wrap.firstElementChild;
  card.__req = req;
  card.querySelectorAll('[data-act]').forEach((b) =>
    b.addEventListener('click', () => {
      onRespond(req.id, b.dataset.act);
    })
  );
  return card;
}

export function resolveApprovalCard(card, action) {
  const allow = action === 'allow';
  const isMemory = card.__req?.kind === 'memory';
  const resolved = document.createElement('div');
  resolved.className = 'perm-resolved' + (allow ? '' : ' deny');
  const label = allow
    ? t(isMemory ? 'approval.memoryApproved' : 'approval.allowed')
    : action === 'timeout'
      ? t(isMemory ? 'approval.timeoutMemory' : 'approval.timeoutDenied')
      : action === 'cancelled'
        ? t('approval.cancelled')
        : t(isMemory ? 'approval.ignoredMemory' : 'approval.denied');
  resolved.innerHTML = `<span>${allow ? '✓' : '✕'}</span>${label}: ${esc(card.__req?.title ?? '')}`;
  card.replaceWith(resolved);
}


const ART_LABELS = {
  image: 'Image',
  pdf: 'PDF',
  doc: 'Document',
  sheet: 'Spreadsheet',
  slide: 'Slides',
  code: 'Code',
  archive: 'Archive',
  audio: 'Audio',
  video: 'Video',
  other: 'File',
};

function fmtSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function fmtWhen(ms) {
  const ts = Number(ms);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return t('artifacts.justNow');
  if (diff < 3_600_000) return t('artifacts.minutesAgo', { n: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return t('artifacts.hoursAgo', { n: Math.floor(diff / 3_600_000) });
  if (diff < 7 * 86_400_000) return t('artifacts.daysAgo', { n: Math.floor(diff / 86_400_000) });
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const DOWNLOAD_ICON =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 11l5 5 5-5M5 20h14"/></svg>';

export function renderArtifactList(container, items, handlers = {}) {
  const list = Array.isArray(items) ? items.filter((a) => a && a.path) : [];
  container.innerHTML = '';
  container.style.display = list.length ? '' : 'none';
  if (!list.length) return;
  const box = document.createElement('div');
  box.className = 'artifacts';
  for (const a of list) {
    const kind = a.kind || 'other';
    const size = fmtSize(a.size);
    const when = fmtWhen(a.mtimeMs);
    const name = a.name || String(a.path).split('/').pop();
    const ext = String(name).includes('.') ? String(name).split('.').pop().toUpperCase() : '';
    const badge = /^[A-Z0-9]{1,4}$/.test(ext)
      ? ext
      : kind === 'other'
        ? 'FILE'
        : kind === 'slide'
          ? 'PPT'
          : kind === 'sheet'
            ? 'XLS'
            : kind === 'archive'
              ? 'ZIP'
              : kind.toUpperCase().slice(0, 4);
    const card = document.createElement('div');
    card.className = 'artifact-card';
    card.dataset.path = a.path;
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.title = t('artifacts.openTitle', { name });
    card.innerHTML = `<span class="art-badge kind-${esc(kind)}">${esc(badge)}</span>
      <div class="art-main">
        <div class="art-name">${esc(name)}</div>
        <div class="art-meta">${esc([size, when].filter(Boolean).join(' · '))}</div>
      </div>
      <button class="art-download" type="button" title="${esc(t('artifacts.downloadTitle', { name }))}" aria-label="${esc(t('artifacts.downloadTitle', { name }))}">${DOWNLOAD_ICON}</button>
      <button class="art-del" type="button" title="${esc(t('artifacts.deleteTitle', { name }))}" aria-label="${esc(t('artifacts.deleteTitle', { name }))}">×</button>`;
    const open = () => handlers.open?.(a);
    card.addEventListener('click', (e) => {
      if (e.target.closest('.art-download')) {
        e.stopPropagation();
        handlers.download?.(a);
        return;
      }
      if (e.target.closest('.art-del')) {
        e.stopPropagation();
        handlers.delete?.(a);
        return;
      }
      open();
    });
    card.addEventListener('keydown', (e) => {
      if (e.target.closest('.art-download') || e.target.closest('.art-del')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    box.append(card);
  }
  container.append(box);
}
