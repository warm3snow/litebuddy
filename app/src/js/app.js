import { createTransport } from './transport.js';
import { createStore } from './store.js';
import {
  appendUser,
  appendSystem,
  createAgentMessage,
  createApprovalCard,
  resolveApprovalCard,
  renderWelcome,
  scrollBottom,
  nowHM,
  esc,
  SPARK,
  renderArtifactList,
} from './render.js';
import { createNotifier } from './notifications.js';
import { initAppearance } from './appearance.js';
import { initHotkey } from './hotkey.js';
import { initProviders } from './providers.js';
import { initComposer } from './composer.js';
import { initMemory } from './memory.js';
import { initLauncher } from './launcher.js';

const $ = (s, r = document) => r.querySelector(s);
const chat = $('#chat');
const panel = $('#panel');
const stage = $('#stage');
const store = createStore();
const transport = createTransport();

let currentAgent = null;
let activeSessionId = null;
let selectedProvider = null;
let selectedModels = {};
let launcher = null;
let mode = 'panel';
const pendingApprovals = new Map();
const pendingApprovalReqs = new Map();
let pendingNavApprovalId = null;

function providerReady(p) {
  return Boolean(p && p.installed && p.loggedIn !== false);
}

function persistProvidersConfig() {
  const next = {};
  for (const [id, v] of Object.entries(store.state.config.providers || {})) next[id] = { ...v };
  const ids = new Set([...Object.keys(next), ...Object.keys(selectedModels)]);
  for (const id of ids) {
    const entry = { ...(next[id] || {}) };
    const model = selectedModels[id] || '';
    if (model) entry.model = model;
    else delete entry.model;
    if (Object.keys(entry).length) next[id] = entry;
    else delete next[id];
  }
  transport.send({ type: 'config.set', patch: { providers: next } });
}

function syncProviders(list) {
  const incoming = Array.isArray(list) ? list : [];
  // 后端已按「已就绪优先 + 内置顺序」排好序；这里只做就绪优先的稳定排序
  const sorted = incoming
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const ra = providerReady(a.p) ? 0 : 1;
      const rb = providerReady(b.p) ? 0 : 1;
      return ra - rb || a.i - b.i;
    })
    .map((x) => x.p);
  store.state.providers = sorted;
  const cur = selectedProvider ? sorted.find((p) => p.id === selectedProvider) : null;
  if (!cur || !providerReady(cur)) {
    const first = sorted.find(providerReady) || sorted[0] || null;
    if (first && first.id !== selectedProvider) {
      const hadSelection = selectedProvider !== null;
      selectedProvider = first.id;
      store.state.selectedProvider = first.id;
      currentAgent = null;
      if (hadSelection) startNewChat();
    }
  }
  providerUI.update(store.state.providers, selectedProvider || undefined);
}

const appearance = initAppearance({
  saveConfig: (patch) => transport.send({ type: 'config.set', patch }),
});

const hotkey = initHotkey({
  saveHotkey: async (action, accelerator) => {
    const act = action || 'toggle';
    const tauri = window.__TAURI__;
    if (tauri?.core?.invoke) {
      try {
        await tauri.core.invoke('set_hotkey', { action: act, shortcut: accelerator });
      } catch (err) {
        const msg = err && typeof err === 'object' && 'message' in err ? err.message : err;
        return { ok: false, error: String(msg || '快捷键不可用') };
      }
    }
    const key =
      act === 'screenshot'
        ? 'screenshotHotkey'
        : act === 'file'
          ? 'fileHotkey'
          : act === 'newChat'
            ? 'newChatHotkey'
            : act === 'sessions'
              ? 'sessionsHotkey'
              : 'hotkey';
    transport.send({ type: 'config.set', patch: { [key]: accelerator } });
    return { ok: true };
  },
});

const providerUI = initProviders({
  getModel: (id) => selectedModels[id] || '',
  onSelect: (id) => {
    selectedProvider = id;
    store.state.selectedProvider = id;
    providerUI.update(store.state.providers, id);
    startNewChat();
  },
  onSelectModel: (id, model) => {
    if (model) selectedModels[id] = model;
    else delete selectedModels[id];
    store.state.selectedModels = { ...selectedModels };
    persistProvidersConfig();
    providerUI.update(store.state.providers, selectedProvider || id);
  },
});

const notifier = createNotifier({
  onRespond: (approvalId, action) => transport.send({ type: 'approval.respond', id: approvalId, action }),
  onOpenSession: (sessionId) => {
    stage.classList.remove('hidden');
    if (mode === 'launcher') void setMode('panel');
    if (sessionId && activeSessionId !== sessionId) openSessionById(sessionId);
    else scrollBottom(chat, false);
  },
  onOpenApproval: (approvalId) => {
    stage.classList.remove('hidden');
    if (mode === 'launcher') void setMode('panel');
    const req = pendingApprovalReqs.get(approvalId);
    handleNotificationClick({ approvalId, sessionId: req?.sessionId });
  },
});

const composer = initComposer({
  onSend: (text, atts) => sendMessage(text, atts),
  onShot: () => captureScreen('region'),
  onPick: () => pickFiles(),
});

const memoryUI = initMemory({
  send: (msg) => transport.send(msg),
});

launcher = initLauncher({
  onSend: (text) => sendFromLauncher(text),
  onShot: async () => {
    await setMode('panel');
    await captureScreen('region');
    composer.focus();
  },
  onFile: async () => {
    await setMode('panel');
    await pickFiles();
    composer.focus();
  },
  onExpand: () => {
    void setMode('panel');
    composer.focus();
  },
  onClose: () => hideWindow(),
});

function applyLocalMode(next) {
  mode = next;
  document.body.dataset.mode = mode;
  stage.classList.toggle('launcher', mode === 'launcher');
  stage.classList.remove('hidden');
  panel.classList.toggle('expanded', mode === 'expanded');
  const expandBtn = $('#expandBtn');
  if (expandBtn) {
    expandBtn.classList.toggle('active', mode === 'expanded');
    expandBtn.title = mode === 'expanded' ? '收起为悬浮面板' : '展开为完整窗口';
  }
  hotkey?.refreshTitles?.();
  if (mode === 'launcher') {
    launcher?.clear();
    setTimeout(() => launcher?.focus(), 20);
  } else if (mode === 'panel') {
    setTimeout(() => composer.focus(), 20);
  }
}

async function setMode(next) {
  applyLocalMode(next);
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      await tauri.core.invoke('set_window_mode', { mode: next });
    } catch {
      /* 浏览器调试环境或窗口命令不可用时仅切换 CSS */
    }
  }
}

async function hideWindow() {
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      await tauri.core.invoke('hide_window');
      return;
    } catch {
      /* fallback below */
    }
  }
  stage.classList.add('hidden');
}

function sendFromLauncher(text) {
  if (!text) return;
  startNewChat();
  void setMode('panel').then(() => {
    sendMessage(text, []);
  });
}

function handleNewChatShortcut() {
  if (mode === 'launcher') void setMode('panel');
  startNewChat();
  composer.focus();
}

function toggleSessionsShortcut() {
  void setMode(mode === 'expanded' ? 'panel' : 'expanded');
}

function currentProviderId() {
  if (selectedProvider) return selectedProvider;
  const list = store.state.providers || [];
  const first = list.find(providerReady) || list[0];
  return first?.id || store.state.config.defaultProvider || 'codebuddy';
}

function currentModelId(providerId = currentProviderId()) {
  return selectedModels[providerId] || '';
}

function modelLabel(providerId) {
  const model = currentModelId(providerId);
  return model ? `${providerId} · ${model}` : `${providerId} · 默认`;
}

async function openArtifact(a) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;
  try {
    await tauri.core.invoke('open_artifact', { path: a.path });
  } catch (err) {
    const msg = err && typeof err === 'object' && 'message' in err ? err.message : err;
    appendSystem(chat, `打开失败：${msg || '无法打开文件'}`, true);
  }
}

async function downloadArtifact(a) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;
  try {
    const dest = await tauri.core.invoke('download_artifact', { path: a.path, name: a.name });
    if (dest) appendSystem(chat, `已保存到：${dest}`);
  } catch (err) {
    const msg = String(err && typeof err === 'object' && 'message' in err ? err.message : err || '');
    if (!msg.includes('取消')) appendSystem(chat, `下载失败：${msg || '保存失败'}`, true);
  }
}

const artifactHandlers = { open: openArtifact, download: downloadArtifact };

function startNewChat() {
  activeSessionId = null;
  store.state.activeSessionId = null;
  currentAgent = null;
  renderWelcome(chat);
  renderSessions();
  composer.clear();
  composer.focus();
}

function openSessionById(id, force = false) {
  if (!id) return;
  if (activeSessionId === id && !force) {
    renderSessions();
    return;
  }
  activeSessionId = id;
  store.state.activeSessionId = id;
  currentAgent = null;
  renderSessions();
  chat.innerHTML = '<div class="sys-msg">正在加载会话…</div>';
  transport.send({ type: 'session.resume', id });
}

function renderHistory(sessionId, messages, artifacts = []) {
  if (activeSessionId !== sessionId) return;
  chat.innerHTML = '';
  if (!messages.length) appendSystem(chat, '这个会话还没有消息。');
  for (const m of messages) {
    if (m.role === 'user') {
      appendUser(chat, m.content, []);
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'msg agent';
      wrap.innerHTML = `<div class="avatar" aria-hidden="true">${SPARK}</div>
        <div class="msg-body">
          <div class="agent-head"><span class="agent-name">LiteBuddy</span></div>
          <div class="answer"></div>
        </div>`;
      const ans = wrap.querySelector('.answer');
      const content = String(m.content || '');
      ans.innerHTML = /^\s*</.test(content) ? content : `<p>${esc(content)}</p>`;
      chat.append(wrap);
    }
  }
  if (Array.isArray(artifacts) && artifacts.length) {
    const artSlot = document.createElement('div');
    artSlot.className = 'artifacts-slot';
    chat.append(artSlot);
    renderArtifactList(artSlot, artifacts, artifactHandlers);
  }
  // 把该会话仍未处理的确认卡片挂回来（切换会话或点击通知后仍可见）
  let slot = null;
  let targetCard = null;
  for (const [id, req] of pendingApprovalReqs) {
    if (req.sessionId !== sessionId) continue;
    const card = pendingApprovals.get(id);
    if (!card) continue;
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'pending-approvals';
      chat.append(slot);
    }
    if (card.parentElement !== slot) slot.append(card);
    if (pendingNavApprovalId === id) targetCard = card;
  }
  scrollBottom(chat, false);
  if (targetCard) {
    targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    pendingNavApprovalId = null;
  }
}

function handleNotificationClick(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  stage.classList.remove('hidden');
  if (mode === 'launcher') void setMode('panel');
  if (data.approvalId) {
    const req = pendingApprovalReqs.get(data.approvalId);
    const sid = data.sessionId || req?.sessionId;
    const card = pendingApprovals.get(data.approvalId);
    if (sid && activeSessionId === sid && card && card.isConnected) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      pendingNavApprovalId = null;
      return;
    }
    if (sid) {
      pendingNavApprovalId = data.approvalId;
      openSessionById(sid, true);
      return;
    }
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (data.sessionId) {
    if (activeSessionId === data.sessionId) {
      scrollBottom(chat, false);
      return;
    }
    openSessionById(data.sessionId);
  }
}

function renderSessions() {
  const list = $('#sessionList');
  if (!list) return;
  const clearBtn = $('#clearSessions');
  if (clearBtn) {
    clearBtn.disabled = store.state.sessions.length === 0;
    clearBtn.classList.remove('confirm');
    clearBtn.textContent = '清空';
  }
  if (!store.state.sessions.length) {
    list.innerHTML = '<div class="grants-empty" style="padding:6px 8px">暂无会话</div>';
    return;
  }
  list.innerHTML = store.state.sessions
    .map(
      (s) => `<div class="session ${s.id === activeSessionId ? 'active' : ''}" data-id="${esc(s.id)}">
        <span class="s-ico">✦</span>
        <div class="s-main"><div class="s-title">${esc(s.title)}</div><div class="s-meta">${esc(s.provider)}${s.running ? ' · 运行中' : ''}</div></div>
        <button class="s-del" type="button" data-id="${esc(s.id)}" title="删除会话">×</button>
      </div>`
    )
    .join('');
}

function sendMessage(text, attachments) {
  if (chat.querySelector('.empty-state')) chat.innerHTML = '';
  appendUser(chat, text, attachments);
  const provider = currentProviderId();
  const model = currentModelId(provider);
  currentAgent = createAgentMessage(chat, { model: modelLabel(provider), artifactHandlers });
  scrollBottom(chat);
  store.state.running = true;
  composer.setBusy(true);
  const payload = { type: 'chat.send', text };
  if (attachments && attachments.length) payload.attachments = attachments;
  if (activeSessionId) payload.sessionId = activeSessionId;
  else payload.provider = provider;
  if (model) payload.model = model;
  transport.send(payload);
}

function handleApprovalRequest(msg) {
  if (pendingApprovals.has(msg.id)) return;
  pendingApprovalReqs.set(msg.id, msg);
  const card = createApprovalCard(msg, (id, action) => transport.send({ type: 'approval.respond', id, action }));
  pendingApprovals.set(msg.id, card);
  if (!activeSessionId || !msg.sessionId || msg.sessionId === activeSessionId) {
    if (!currentAgent) currentAgent = createAgentMessage(chat, { model: msg.provider, artifactHandlers });
    currentAgent.addApprovalCard(card);
  }
  notifier.approvalToast({
    approvalId: msg.id,
    approvalKind: msg.kind === 'memory' ? 'memory' : 'risk',
    title: msg.kind === 'memory' ? msg.title || '需要你确认一条长期记忆' : '需要你确认一项高风险操作',
    body: msg.kind === 'memory' ? [msg.target, msg.detail].filter(Boolean).join('\n') : [msg.title, msg.target].filter(Boolean).join('\n'),
  });
  scrollBottom(chat);
}

function handleApprovalResolved(msg) {
  const card = pendingApprovals.get(msg.id);
  if (card) {
    resolveApprovalCard(card, msg.action);
    pendingApprovals.delete(msg.id);
  }
  pendingApprovalReqs.delete(msg.id);
  if (pendingNavApprovalId === msg.id) pendingNavApprovalId = null;
  notifier.resolveApproval(msg.id);
}

function toggleExpand() {
  void setMode(mode === 'expanded' ? 'panel' : 'expanded');
}

function classifyFile(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (/\.(png|jpe?g|webp|gif|bmp)$/.test(lower)) return 'image';
  return 'file';
}

async function captureScreen(captureMode) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) {
    const name = `截图 ${nowHM()}.png`;
    composer.addAttachment({ kind: 'shot', name, path: '' });
    return;
  }
  try {
    const p = await tauri.core.invoke('capture_screen', { mode: captureMode });
    if (p) {
      if (mode === 'launcher') await setMode('panel');
      composer.addAttachment({ kind: 'shot', name: String(p).split('/').pop(), path: p });
      composer.focus();
    }
  } catch {
    /* user cancelled */
  }
}

async function pickFiles() {
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      const paths = await tauri.core.invoke('pick_files');
      if (Array.isArray(paths) && paths.length) {
        if (mode === 'launcher') await setMode('panel');
        composer.addAttachments(
          paths.map((p) => ({ kind: classifyFile(p), name: String(p).split('/').pop(), path: p }))
        );
        composer.focus();
      }
    } catch {
      /* cancelled or not implemented yet */
    }
    return;
  }
  $('#fileInput').click();
}

function wireTransport() {
  transport.on('connection', (msg) => {
    const hint = $('#providerHint');
    if (hint) hint.textContent = msg.state === 'disconnected' ? '连接中断，正在重连…' : '已连接';
  });

  transport.on('hello.ok', (msg) => {
    if (hintEl()) hintEl().textContent = `已连接 · v${msg.version ?? ''}`;
    if (msg.providers?.length) syncProviders(msg.providers);
    transport.send({ type: 'providers.list' });
    transport.send({ type: 'session.list' });
    transport.send({ type: 'config.get' });
    transport.send({ type: 'memory.get' });
  });

  transport.on('providers.state', (msg) => {
    syncProviders(msg.providers ?? []);
  });

  transport.on('config.state', (msg) => {
    if (!msg.config) return;
    store.state.config = msg.config;
    appearance.syncFromConfig(msg.config);
    hotkey.syncFromConfig(msg.config);
    selectedModels = {};
    for (const [id, v] of Object.entries(msg.config.providers || {})) {
      if (v && typeof v.model === 'string' && v.model.trim()) selectedModels[id] = v.model.trim();
    }
    store.state.selectedModels = { ...selectedModels };
    if (store.state.providers.length) syncProviders(store.state.providers);
    else providerUI.update(store.state.providers, selectedProvider || undefined);
  });

  transport.on('sessions.state', (msg) => {
    store.state.sessions = msg.sessions ?? [];
    if (activeSessionId && !store.state.sessions.some((s) => s.id === activeSessionId)) {
      activeSessionId = null;
      store.state.activeSessionId = null;
      currentAgent = null;
      renderWelcome(chat);
    }
    renderSessions();
  });

  transport.on('session.messages', (msg) => {
    if (msg.sessionId !== activeSessionId) return;
    renderHistory(msg.sessionId, msg.messages ?? [], msg.artifacts ?? []);
  });

  transport.on('artifacts', (msg) => {
    if (msg.sessionId !== activeSessionId) return;
    if (!currentAgent) currentAgent = createAgentMessage(chat, { model: modelLabel(currentProviderId()), artifactHandlers });
    currentAgent.setArtifacts(msg.items ?? []);
    scrollBottom(chat);
  });

  transport.on('memory.state', (msg) => {
    store.state.memory = {
      soul: msg.soul ?? '',
      entries: msg.entries ?? [],
      lastDream: msg.lastDream ?? null,
      pendingDecisions: msg.pendingDecisions ?? 0,
    };
    memoryUI.update(store.state.memory);
  });

  transport.on('session.state', (msg) => {
    const list = store.state.sessions;
    const i = list.findIndex((s) => s.id === msg.sessionId);
    const prev = i >= 0 ? list[i] : null;
    const item = { id: msg.sessionId, provider: msg.provider, title: msg.title, running: msg.running, createdAt: prev ? prev.createdAt : Date.now() };
    if (i >= 0) list[i] = { ...prev, ...item };
    else list.unshift(item);
    if (msg.running) activeSessionId = msg.sessionId;
    renderSessions();
  });

  transport.on('run.start', (msg) => {
    activeSessionId = msg.sessionId;
    store.state.running = true;
    composer.setBusy(true);
    if (!currentAgent) currentAgent = createAgentMessage(chat, { model: modelLabel(msg.provider), artifactHandlers });
    else currentAgent.setModel(modelLabel(msg.provider));
    scrollBottom(chat);
  });

  transport.on('step.start', (msg) => {
    currentAgent?.startStep(msg);
    scrollBottom(chat);
  });
  transport.on('step.update', (msg) => {
    currentAgent?.updateStep(msg);
    scrollBottom(chat);
  });
  transport.on('step.end', (msg) => {
    currentAgent?.updateStep({ ...msg, meta: msg.meta });
    scrollBottom(chat);
  });
  transport.on('text.delta', (msg) => {
    currentAgent?.appendText(msg.text ?? '');
    scrollBottom(chat);
  });
  transport.on('text.done', (msg) => {
    currentAgent?.setHtml(msg.html ?? '');
    scrollBottom(chat);
  });
  transport.on('live.frame', (msg) => {
    currentAgent?.setLiveFrame(msg);
  });
  transport.on('approval.request', handleApprovalRequest);
  transport.on('approval.resolved', handleApprovalResolved);
  transport.on('notify', (msg) => notifier.handleNotify(msg));
  transport.on('error', (msg) => {
    appendSystem(chat, `出错：${msg.message || msg.code || '未知错误'}`, true);
    if (msg.code === 'memory_failed') memoryUI.showError(msg.message || '记忆操作失败');
    if (msg.code === 'busy') {
      store.state.running = false;
      composer.setBusy(false);
    }
  });
  transport.on('run.end', (msg) => {
    currentAgent?.finish({ ok: msg.ok, durationMs: msg.durationMs, error: msg.error, steps: msg.steps });
    store.state.running = false;
    composer.setBusy(false);
    scrollBottom(chat);
  });
}

function hintEl() {
  return $('#providerHint');
}

function wireInteractions() {
  $('#newChat').addEventListener('click', startNewChat);
  $('#expandBtn').addEventListener('click', toggleExpand);
  $('#closeBtn').addEventListener('click', () => hideWindow());
  let clearConfirmTimer = null;
  $('#clearSessions').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = '确认清空？';
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = setTimeout(() => {
        btn.classList.remove('confirm');
        btn.textContent = '清空';
      }, 3000);
      return;
    }
    clearTimeout(clearConfirmTimer);
    btn.classList.remove('confirm');
    btn.textContent = '清空';
    transport.send({ type: 'session.delete_all' });
  });
  $('#sessionList').addEventListener('click', (e) => {
    const del = e.target.closest('.s-del');
    if (del) {
      e.stopPropagation();
      transport.send({ type: 'session.delete', id: del.dataset.id });
      return;
    }
    const el = e.target.closest('.session');
    if (!el) return;
    const s = store.state.sessions.find((x) => x.id === el.dataset.id);
    if (!s) return;
    openSessionById(s.id);
  });

  // 浏览器文件选择回退（Tauri 下走 pick_files）
  $('#fileInput').addEventListener('change', (e) => {
    for (const f of e.target.files ?? []) {
      composer.addAttachment({ kind: classifyFile(f.name), name: f.name, path: f.name });
    }
    e.target.value = '';
  });

  // HTML5 拖拽覆盖层（浏览器调试与降级）；Tauri 原生拖拽见 files-dropped
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  panel.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    panel.classList.add('drag-over');
  });
  panel.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  panel.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) panel.classList.remove('drag-over');
  });
  panel.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    panel.classList.remove('drag-over');
    const files = [...e.dataTransfer.files];
    if (mode === 'launcher') void setMode('panel');
    composer.addAttachments(files.map((f) => ({ kind: classifyFile(f.name), name: f.name, path: f.name })));
    composer.focus();
  });

  document.addEventListener('keydown', (e) => {
    if (hotkey.recording) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      handleNewChatShortcut();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'l') {
      e.preventDefault();
      toggleSessionsShortcut();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      void hideWindow();
      return;
    }
    if (e.key === 'Escape') {
      if (memoryUI.isOpen()) {
        memoryUI.close();
        return;
      }
      if ($('#appearancePop')?.classList.contains('open') || $('#hotkeyPop')?.classList.contains('open') || $('#providerPop')?.classList.contains('open')) {
        appearance.close();
        hotkey.close();
        providerUI.close();
        return;
      }
      appearance.close();
      hotkey.close();
      providerUI.close();
      memoryUI.close();
      if (mode === 'launcher') launcher?.clear();
      void hideWindow();
    }
  });

  const tauri = window.__TAURI__;
  if (tauri?.event?.listen) {
    tauri.event
      .listen('files-dropped', (event) => {
        const paths = Array.isArray(event.payload) ? event.payload : [];
        if (mode === 'launcher') void setMode('panel');
        composer.addAttachments(paths.map((p) => ({ kind: classifyFile(p), name: String(p).split('/').pop(), path: p })));
        composer.focus();
      })
      .catch(() => {});
    tauri.event
      .listen('notification-clicked', (event) => {
        handleNotificationClick(event.payload);
      })
      .catch(() => {});
    tauri.event
      .listen('window-mode', (event) => {
        const next = typeof event.payload === 'string' ? event.payload : 'panel';
        applyLocalMode(next);
      })
      .catch(() => {});
    tauri.event
      .listen('shortcut:screenshot', () => {
        void captureScreen('region');
      })
      .catch(() => {});
    tauri.event
      .listen('shortcut:file', () => {
        void pickFiles();
      })
      .catch(() => {});
    tauri.event
      .listen('shortcut:new-chat', () => {
        handleNewChatShortcut();
      })
      .catch(() => {});
  }
}

async function resolveWsUrl() {
  const qs = new URLSearchParams(location.search);
  if (qs.get('ws')) return qs.get('ws');
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      const existing = await tauri.core.invoke('daemon_info');
      if (existing) return existing;
    } catch {
      /* fall through to event */
    }
    return await new Promise((resolve) => {
      let unlisten = null;
      const timer = setTimeout(() => resolve(null), 15000);
      tauri.event.listen('daemon-ready', (e) => {
        clearTimeout(timer);
        unlisten?.();
        resolve(e.payload);
      }).then((un) => {
        unlisten = un;
      });
    });
  }
  return null;
}

let permTimer = null;
let permBannerDismissed = false;

function renderPermissionBanner(perms) {
  const needs = [];
  if (!perms.accessibility) needs.push({ kind: 'accessibility', label: '辅助功能' });
  if (!perms.screenRecording) needs.push({ kind: 'screenRecording', label: '屏幕录制' });
  const existing = $('#sysBanner');
  if (needs.length === 0) {
    existing?.remove();
    return true;
  }
  if (permBannerDismissed) return false;
  let bar = existing;
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'sysBanner';
    bar.className = 'sys-banner';
    bar.addEventListener('click', (e) => {
      const link = e.target.closest('.sb-link');
      if (link) {
        try {
          window.__TAURI__?.core?.invoke?.('open_privacy_settings', { kind: link.dataset.kind });
        } catch {
          /* ignore */
        }
        return;
      }
      if (e.target.closest('.sb-close')) {
        permBannerDismissed = true;
        if (permTimer) {
          clearInterval(permTimer);
          permTimer = null;
        }
        bar.remove();
      }
    });
    const mainCol = document.querySelector('.main-col');
    mainCol?.insertBefore(bar, mainCol.firstChild);
  }
  bar.innerHTML = `<div class="sb-text">LiteBuddy 需要 macOS 系统授权才能操作本机 App 与截屏：${needs
    .map((n) => `<button class="sb-link" type="button" data-kind="${n.kind}">${n.label}</button>`)
    .join(' · ')}<span class="sb-hint">授权后会自动消失；若已开启仍提示，请在系统设置中移除旧的 litebuddy 条目后重新授权，或退出并重新打开 LiteBuddy。</span></div><button class="sb-close" type="button" title="关闭">×</button>`;
  return false;
}

async function checkSystemPermissions() {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;
  try {
    const perms = await tauri.core.invoke('check_permissions');
    if (!perms) return;
    const allGranted = renderPermissionBanner(perms);
    if (allGranted) {
      if (permTimer) {
        clearInterval(permTimer);
        permTimer = null;
      }
    } else if (!permTimer && !permBannerDismissed) {
      // 用户在系统设置里授权后自动收起横幅（macOS 权限变更无需刷新页面）
      permTimer = setInterval(() => {
        void checkSystemPermissions();
      }, 1500);
    }
  } catch {
    /* 非 Tauri 环境忽略 */
  }
}

function watchSystemPermissions() {
  window.addEventListener('focus', () => {
    if (!permBannerDismissed) void checkSystemPermissions();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !permBannerDismissed) void checkSystemPermissions();
  });
}

async function boot() {
  renderWelcome(chat);
  renderSessions();
  wireTransport();
  wireInteractions();
  const initialMode = new URLSearchParams(location.search).get('mode') === 'launcher' ? 'launcher' : 'panel';
  applyLocalMode(initialMode);
  watchSystemPermissions();
  void checkSystemPermissions();
  const wsUrl = await resolveWsUrl();
  if (!wsUrl) {
    if (hintEl()) hintEl().textContent = '未连接';
    appendSystem(chat, '未找到 daemon 连接地址。开发模式请使用 ?ws=ws://127.0.0.1:<port>/ws?token=<token> 打开页面。', true);
    return;
  }
  transport.connect(wsUrl);
}

boot();
