export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const SPARK =
  '<svg width="14" height="14" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>';

export function nowHM() {
  const d = new Date();
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0s';
  return ms < 60000 ? (ms / 1000).toFixed(1) + 's' : Math.floor(ms / 60000) + 'm ' + Math.round((ms % 60000) / 1000) + 's';
}

export function scrollBottom(chat, smooth = true) {
  try {
    chat.scrollTo({ top: chat.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  } catch {
    chat.scrollTop = chat.scrollHeight;
  }
}

function attIcon(a) {
  if (a.kind === 'shot' || a.kind === 'image') return '<span class="att-thumb"></span>';
  if (a.kind === 'pdf') return '<span class="att-ico">PDF</span>';
  return '<span class="att-ico">FILE</span>';
}

export function attIconHtml(a) {
  return attIcon(a);
}

export function appendUser(chat, text, atts = []) {
  const wrap = document.createElement('div');
  wrap.className = 'msg user';
  const attHtml = atts.length
    ? `<div class="att-row">${atts.map((a) => `<span class="att">${attIcon(a)}<span>${esc(a.name)}</span></span>`).join('')}</div>`
    : '';
  wrap.innerHTML = `<div class="user-col">${attHtml}${text ? `<div class="bubble">${esc(text)}</div>` : ''}</div>`;
  chat.append(wrap);
  return wrap;
}

export function appendSystem(chat, text, isError = false) {
  const node = document.createElement('div');
  node.className = 'sys-msg' + (isError ? ' error' : '');
  node.textContent = text;
  chat.append(node);
  scrollBottom(chat);
  return node;
}

export function renderWelcome(chat) {
  chat.innerHTML = `
    <div class="empty-state">
      <div class="empty-logo">
        <svg width="18" height="18" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>
      </div>
      <h3>What can I help with?</h3>
      <p>Drop files or screenshots here, or just tell me what to do. For example: "Open Notes and create a todo for today".</p>
    </div>`;
}

export function createAgentMessage(chat, { model = '', artifactHandlers = {} } = {}) {
  const root = document.createElement('div');
  root.className = 'msg agent';
  root.innerHTML = `
    <div class="avatar" aria-hidden="true">${SPARK}</div>
    <div class="msg-body">
      <div class="agent-head">
        <span class="agent-name">LiteBuddy</span>
        <span class="agent-time">${nowHM()}</span>
        <span class="agent-badge" style="display:none">Done</span>
      </div>
      <div class="run">
        <div class="run-head">
          <span class="run-ico"><span class="spinner"></span></span>
          <span class="run-status">Running · working</span>
          <span class="run-model">${esc(model)}</span>
        </div>
        <div class="steps"></div>
      </div>
      <div class="approval-slot"></div>
      <div class="answer-slot"></div>
      <div class="artifacts-slot"></div>
    </div>`;
  chat.append(root);

  const stepsBox = root.querySelector('.steps');
  const approvalSlot = root.querySelector('.approval-slot');
  const answerSlot = root.querySelector('.answer-slot');
  const artifactsSlot = root.querySelector('.artifacts-slot');
  const runIco = root.querySelector('.run-ico');
  const runStatus = root.querySelector('.run-status');
  const badge = root.querySelector('.agent-badge');
  const runModel = root.querySelector('.run-model');
  const stepEls = new Map();
  let answerEl = null;
  let streamEl = null;
  let stepCount = 0;
  let lastHtml = '';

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
      const n = document.createElement('div');
      n.className = 'step running';
      n.dataset.id = ev.id;
      n.innerHTML = `
        <span class="step-ico">${esc(ev.code)}</span>
        <div class="step-body">
          <div class="step-title">${esc(ev.title)}</div>
          <div class="step-meta">${esc(ev.meta ?? '')}</div>
          <pre class="step-detail">${esc(ev.detail ?? '')}</pre>
        </div>
        <span class="step-state"></span>`;
      n.addEventListener('click', () => n.classList.toggle('open'));
      stepsBox.append(n);
      stepEls.set(ev.id, n);
    },
    updateStep(ev) {
      const n = stepEls.get(ev.id);
      if (!n) return;
      n.classList.remove('running', 'waiting', 'done', 'denied', 'error');
      const status = ev.status || 'running';
      n.classList.add(status === 'done' ? 'done' : status === 'error' ? 'error' : status);
      if (ev.meta) {
        const meta = n.querySelector('.step-meta');
        if (meta) meta.textContent = ev.meta;
      }
      const st = n.querySelector('.step-state');
      if (st) st.textContent = status === 'done' ? '✓' : status === 'denied' || status === 'error' ? '✕' : status === 'waiting' ? '…' : '';
    },
    appendText(text) {
      const a = ensureAnswer();
      if (!streamEl) {
        a.innerHTML = '<p class="stream"></p>';
        streamEl = a.querySelector('.stream');
      }
      streamEl.textContent += text;
    },
    setHtml(html) {
      lastHtml = html || '';
      const a = ensureAnswer();
      a.innerHTML = lastHtml;
      streamEl = null;
    },
    addApprovalCard(card) {
      approvalSlot.append(card);
      scrollBottom(chat);
    },
    setArtifacts(items) {
      renderArtifactList(artifactsSlot, items, artifactHandlers);
    },
    setLiveFrame(frame) {
      let live = answerSlot.querySelector('.live');
      if (!live) {
        live = document.createElement('div');
        live.className = 'live';
        live.innerHTML = `
          <div class="live-bar">
            <span class="tl r"></span><span class="tl y"></span><span class="tl g"></span>
            <span class="live-url"></span>
            <span class="live-tag"></span>
          </div>
          <div class="live-body" style="padding:0;background:#0f0e0d">
            <img alt="Live preview" style="display:block;width:100%;height:auto;max-height:260px;object-fit:contain">
          </div>`;
        answerSlot.prepend(live);
      }
      live.querySelector('.live-url').textContent = frame.caption || '';
      live.querySelector('.live-tag').textContent = (frame.kind === 'screen' ? 'screen' : 'browser') + ' · live';
      const img = live.querySelector('img');
      if (frame.dataUrl) img.src = frame.dataUrl;
      scrollBottom(chat);
    },
    finish({ ok, durationMs, error, steps }) {
      runIco.innerHTML = ok
        ? '<span class="run-ok">✓</span>'
        : '<span class="run-ok" style="color:var(--danger)">✕</span>';
      runStatus.textContent = ok
        ? `Done · ${steps ?? stepCount} steps · ${fmtDur(durationMs)}`
        : `Failed · ${error || 'Run failed'}`;
      if (ok) badge.style.display = '';
    },
  };
}

export function createApprovalCard(req, onRespond) {
  const isMemory = req.kind === 'memory';
  const wrap = document.createElement('div');
  wrap.innerHTML = `<div class="perm ${isMemory ? 'memory' : ''}">
    <div class="perm-top">
      <span class="perm-ico">${isMemory ? 'M' : '!'}</span>
      <span class="perm-heading">${isMemory ? 'Long-term memory · needs your confirmation' : 'High-risk action · needs your confirmation'}</span>
      <span class="perm-tool">${esc(isMemory ? 'memory' : req.tool)}</span>
    </div>
    <div class="perm-title">${esc(req.title)}</div>
    <div class="perm-target">${esc(req.target)}</div>
    ${req.detail ? `<div class="toast-body" style="margin-top:7px">${esc(req.detail)}</div>` : ''}
    <div class="perm-actions">
      <button class="pbtn primary" type="button" data-act="allow">${isMemory ? 'Approve write' : 'Allow'}</button>
      <button class="pbtn ghost" type="button" data-act="deny">${isMemory ? 'Ignore' : 'Deny'}</button>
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
    ? isMemory
      ? 'Memory write approved'
      : 'Allowed'
    : action === 'timeout'
      ? isMemory
        ? 'Timed out; memory unchanged'
        : 'Timed out; denied'
      : action === 'cancelled'
        ? 'Cancelled'
        : isMemory
          ? 'Ignored; memory unchanged'
          : 'Denied';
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

export function renderArtifactList(container, items, handlers = {}) {
  const list = Array.isArray(items) ? items.filter((a) => a && a.path) : [];
  container.innerHTML = '';
  container.style.display = list.length ? '' : 'none';
  if (!list.length) return;
  const box = document.createElement('div');
  box.className = 'artifacts';
  for (const a of list) {
    const kind = a.kind || 'other';
    const label = ART_LABELS[kind] || ART_LABELS.other;
    const size = fmtSize(a.size);
    const card = document.createElement('div');
    card.className = 'artifact-card';
    card.dataset.path = a.path;
    card.innerHTML = `<span class="art-badge kind-${esc(kind)}">${esc(kind === 'other' ? 'FILE' : kind === 'slide' ? 'PPT' : kind === 'sheet' ? 'XLS' : kind === 'archive' ? 'ZIP' : kind.toUpperCase().slice(0, 4))}</span>
      <div class="art-main">
        <div class="art-name" title="${esc(a.path)}">${esc(a.name || String(a.path).split('/').pop())}</div>
        <div class="art-meta">${esc([label, size].filter(Boolean).join(' · '))}</div>
      </div>
      <div class="art-actions">
        <button class="pbtn primary art-open" type="button">Open</button>
        <button class="pbtn art-download" type="button">Download</button>
      </div>`;
    card.addEventListener('click', (e) => {
      if (e.target.closest('.art-download')) {
        handlers.download?.(a);
        return;
      }
      if (!e.target.closest('.art-open') && e.target.closest('.art-actions')) return;
      handlers.open?.(a);
    });
    box.append(card);
  }
  container.append(box);
}
