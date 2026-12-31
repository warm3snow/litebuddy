import { createTransport } from './transport.js';
import { createStore } from './store.js';
import {
  appendUser,
  appendSystem,
  appendCommandCard,
  createAgentMessage,
  createApprovalCard,
  resolveApprovalCard,
  renderWelcome,
  scrollBottom,
  followBottom,
  initChatScroll,
  nowHM,
  esc,
  SPARK,
  renderArtifactList,
  createTraceBlock,
} from './render.js';
import { createNotifier } from './notifications.js';
import { initAppearance } from './appearance.js';
import { initHotkey } from './hotkey.js';
import { initProviders } from './providers.js';
import { initComposer } from './composer.js';
import { initMemory } from './memory.js';
import { initUpdate } from './update.js';
import { initLauncher } from './launcher.js';
import { parseSlashCommand, runSlashCommand, showHelp, SLASH_COMMAND_NAMES } from './commands.js';

const $ = (s, r = document) => r.querySelector(s);
const chat = $('#chat');
initChatScroll(chat);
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
let pendingNewSession = false;
let pendingEarlyQueue = [];
let pendingArtifactsOpen = false;
let stopRequested = false;
let rewindPending = false;
let rewindPendingText = null;
let clearPending = false;
const liveAgents = new Map();
const sessionArtifacts = new Map();
const sessionQueues = new Map();
let queueExpanded = true;
const QUEUE_MAX = 5;
const QUEUE_ICON_STEER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>';
const QUEUE_ICON_SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';

function providerReady(p) {
  return Boolean(p && p.installed && (p.loginRequired === false || p.loggedIn === true));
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
  // Backend already sorts ready-first + built-in priority; keep a stable ready-first sort here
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
      selectedProvider = first.id;
      store.state.selectedProvider = first.id;
      currentAgent = null;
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
        return { ok: false, error: String(msg || 'Shortcut unavailable') };
      }
    }
    const key =
      {
        screenshot: 'screenshotHotkey',
        file: 'fileHotkey',
        newChat: 'newChatHotkey',
        sessions: 'sessionsHotkey',
        artifacts: 'artifactsHotkey',
      }[act] || 'hotkey';
    transport.send({ type: 'config.set', patch: { [key]: accelerator } });
    return { ok: true };
  },
});

function applyModelSelection(id, model) {
  if (model) selectedModels[id] = model;
  else delete selectedModels[id];
  store.state.selectedModels = { ...selectedModels };
  persistProvidersConfig();
  providerUI.update(store.state.providers, selectedProvider || id);
}

const pendingProviderActions = new Map();

function sendProviderAction(action, id) {
  const type = action === 'install' ? 'providers.install' : 'providers.refresh_login';
  const key = `${action}:${id}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pendingProviderActions.delete(key)) {
        reject(new Error(action === 'install' ? 'Install or update timed out' : 'Sign-in recheck timed out'));
      }
    }, 200_000);
    pendingProviderActions.set(key, { resolve, reject, timer });
    transport.send({ type, id });
  });
}

async function runProviderLogin(provider) {
  const command = String(provider?.loginCommand || '').trim();
  if (!command) {
    throw new Error(`No official sign-in command is configured for ${provider?.displayName || provider?.id || 'this Agent'}`);
  }
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    await tauri.core.invoke('run_in_terminal', { command });
    return `Opened Terminal for ${provider.displayName} sign-in. Complete it there, then click Recheck.`;
  }
  await navigator.clipboard?.writeText(command).catch(() => {});
  return `Sign-in command copied: ${command}`;
}

const providerUI = initProviders({
  getModel: (id) => selectedModels[id] || '',
  onSelect: (id) => {
    selectedProvider = id;
    store.state.selectedProvider = id;
    providerUI.update(store.state.providers, id);
  },
  onSelectModel: (id, model) => applyModelSelection(id, model),
  onInstall: (id) => sendProviderAction('install', id),
  onRefreshLogin: (id) => sendProviderAction('refresh_login', id),
  onLogin: (provider) => runProviderLogin(provider),
});

const notifier = createNotifier({
  onOpenSession: (sessionId) => {
    stage.classList.remove('hidden');
    if (mode === 'launcher') void setMode('panel');
    if (sessionId && activeSessionId !== sessionId) openSessionById(sessionId);
    else scrollBottom(chat, false);
  },
  onOpenArtifacts: (sessionId) => openArtifactsFor(sessionId),
});

const updateUI = initUpdate({
  send: (msg) => transport.send(msg),
  toast: (options) => notifier.pushToast(options),
});

const composer = initComposer({
  onSend: (text, atts, mode) => sendMessage(text, atts, mode),
  onShot: () => captureScreen('region'),
  onPick: () => pickFiles(),
  onStop: () => stopActiveRun(),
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
    expandBtn.title = mode === 'expanded' ? 'Hide sessions' : 'Show sessions';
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
      /* Browser dev or window command unavailable: CSS-only mode switch */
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

async function minimizeWindow() {
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      await tauri.core.invoke('minimize_window');
    } catch {
      /* ignore */
    }
  }
}

function applyMaximized(maximized) {
  document.body.classList.toggle('maximized', !!maximized);
}

async function toggleMaximizeWindow() {
  const tauri = window.__TAURI__;
  if (tauri?.core?.invoke) {
    try {
      const maximized = await tauri.core.invoke('toggle_maximize_window');
      applyMaximized(maximized);
    } catch {
      /* ignore */
    }
  }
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
  return model ? `${providerId} · ${model}` : `${providerId} · default`;
}

function findSession(id) {
  return (store.state.sessions || []).find((s) => s.id === id) || null;
}

function activeSessionRunning() {
  if (!activeSessionId) return pendingNewSession;
  return Boolean(findSession(activeSessionId)?.running);
}

function syncComposerBusy() {
  composer.setBusy(activeSessionRunning());
}

function markSessionRunning(id, running, info = {}) {
  let s = findSession(id);
  if (!s) {
    s = {
      id,
      provider: info.provider || currentProviderId(),
      title: info.title || '',
      running: Boolean(running),
      runState: running ? 'running' : 'idle',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    store.state.sessions.unshift(s);
  } else {
    s.running = Boolean(running);
    if (running) {
      s.runState = 'running';
      s.updatedAt = Date.now();
    }
  }
  if (id === activeSessionId) syncComposerBusy();
}

function activeProviderLabel() {
  const s = findSession(activeSessionId);
  return modelLabel(s?.provider || currentProviderId());
}

function getLiveAgent(sessionId, model = '') {
  let agent = liveAgents.get(sessionId);
  if (!agent && sessionId === activeSessionId && currentAgent) {
    agent = currentAgent;
    liveAgents.set(sessionId, agent);
  }
  if (!agent) {
    const host = sessionId === activeSessionId ? chat : document.createElement('div');
    agent = createAgentMessage(host, { model: model || modelLabel(findSession(sessionId)?.provider || currentProviderId()), liveControl });
    liveAgents.set(sessionId, agent);
  } else if (model) {
    agent.setModel(model);
  }
  if (sessionId === activeSessionId) currentAgent = agent;
  return agent;
}

function ensureActiveAgent(model = '') {
  if (!activeSessionId) {
    if (!currentAgent) {
      currentAgent = createAgentMessage(chat, { model: model || activeProviderLabel(), liveControl });
    } else if (model) {
      currentAgent.setModel(model);
    }
    return currentAgent;
  }
  if (currentAgent) {
    liveAgents.set(activeSessionId, currentAgent);
    if (model) currentAgent.setModel(model);
    return currentAgent;
  }
  return getLiveAgent(activeSessionId, model || activeProviderLabel());
}

function detachActiveAgent() {
  if (activeSessionId && currentAgent && activeSessionRunning()) {
    liveAgents.set(activeSessionId, currentAgent);
  }
  currentAgent = null;
}

function adoptPendingSession(id) {
  if (activeSessionId || !pendingNewSession) return false;
  pendingNewSession = false;
  activeSessionId = id;
  store.state.activeSessionId = id;
  if (currentAgent) liveAgents.set(id, currentAgent);
  rewindPending = false;
  rewindPendingText = null;
  const early = pendingEarlyQueue;
  pendingEarlyQueue = [];
  for (const item of early) {
    const payload = { type: 'chat.send', sessionId: id, text: item.text, provider: item.provider, mode: item.mode };
    if (item.attachments?.length) payload.attachments = item.attachments;
    if (item.model) payload.model = item.model;
    transport.send(payload);
  }
  renderSessions();
  syncComposerBusy();
  return true;
}

async function openArtifact(a) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;
  try {
    await tauri.core.invoke('open_artifact', { path: a.path });
  } catch (err) {
    const msg = err && typeof err === 'object' && 'message' in err ? err.message : err;
    appendSystem(chat, `Failed to open: ${msg || 'Unable to open file'}`, true);
  }
}

async function downloadArtifact(a) {
  const tauri = window.__TAURI__;
  if (!tauri?.core?.invoke) return;
  try {
    const dest = await tauri.core.invoke('download_artifact', { path: a.path, name: a.name });
    if (dest) appendSystem(chat, `Saved to: ${dest}`);
  } catch (err) {
    const msg = String(err && typeof err === 'object' && 'message' in err ? err.message : err || '');
    if (!msg.toLowerCase().includes('cancel')) appendSystem(chat, `Download failed: ${msg || 'Save failed'}`, true);
  }
}

function deleteArtifact(a) {
  if (!activeSessionId || !a?.path) return;
  transport.send({ type: 'artifact.delete', sessionId: activeSessionId, path: a.path });
}

const artifactHandlers = { open: openArtifact, download: downloadArtifact, delete: deleteArtifact };

function sessionArtifactsFor(sessionId) {
  return sessionId ? sessionArtifacts.get(sessionId) || [] : [];
}

function queueFor(sessionId) {
  return sessionId ? sessionQueues.get(sessionId) || [] : [];
}

function renderPendingQueue() {
  const el = $('#pendingQueue');
  if (!el) return;
  const items = queueFor(activeSessionId);
  el.hidden = items.length === 0;
  if (!items.length) {
    el.innerHTML = '';
    return;
  }
  const collapsed = !queueExpanded;
  const title = collapsed ? `${items.length} queued` : 'Queued';
  const rows = items
    .map((q) => {
      const steer = q.mode === 'steer';
      const text = q.text || (q.attachments?.length ? q.attachments.map((a) => a.name).join(', ') : '');
      return `<li class="pq-item ${steer ? 'steer' : 'queue'}" title="${esc(text)}"><span class="pq-ico" aria-hidden="true">${steer ? QUEUE_ICON_STEER : QUEUE_ICON_SEND}</span><p class="pq-text">${esc(text)}</p><button class="pq-del" type="button" data-id="${esc(q.id)}" title="Remove queued message" aria-label="Remove queued message">×</button></li>`;
    })
    .join('');
  el.innerHTML = `<div class="pq-head"><button class="pq-toggle" type="button" aria-expanded="${!collapsed}" aria-controls="pendingQueueList" title="${collapsed ? 'Show queued messages' : 'Hide queued messages'}"><span class="pq-title">${title}</span><svg class="pq-chevron${collapsed ? '' : ' up'}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button></div><ul class="pq-list" id="pendingQueueList"${collapsed ? ' hidden' : ''}>${rows}</ul>`;
}

function setSessionArtifacts(sessionId, items) {
  if (!sessionId) return;
  const seen = new Set();
  const list = [];
  for (const a of Array.isArray(items) ? items : []) {
    if (!a || !a.path || seen.has(a.path)) continue;
    seen.add(a.path);
    list.push(a);
  }
  sessionArtifacts.set(sessionId, list);
}

function mergeSessionArtifacts(sessionId, items) {
  if (!sessionId) return;
  const incoming = (Array.isArray(items) ? items : []).filter((a) => a && a.path);
  if (!incoming.length) return;
  const seen = new Set();
  const merged = [];
  for (const a of incoming) {
    if (seen.has(a.path)) continue;
    seen.add(a.path);
    merged.push(a);
  }
  const existing = sessionArtifacts.get(sessionId) || [];
  sessionArtifacts.set(sessionId, [...merged, ...existing.filter((a) => !seen.has(a.path))]);
}

function renderArtifactsUI() {
  const list = sessionArtifactsFor(activeSessionId);
  const btn = $('#artifactsBtn');
  const countEl = $('#artifactsCount');
  if (btn) btn.classList.toggle('has-art', list.length > 0);
  if (countEl) {
    countEl.hidden = list.length === 0;
    countEl.textContent = list.length ? (list.length > 99 ? '99+' : String(list.length)) : '';
  }
  const listEl = $('#artifactsList');
  if (listEl) renderArtifactList(listEl, list, artifactHandlers);
  const popCount = $('#artifactsPopCount');
  if (popCount) {
    popCount.hidden = list.length === 0;
    popCount.textContent = list.length ? `${list.length} file${list.length === 1 ? '' : 's'}` : '';
  }
  const emptyEl = $('#artifactsEmpty');
  if (emptyEl) emptyEl.hidden = list.length > 0;
}

function pulseArtifactsBtn() {
  const btn = $('#artifactsBtn');
  if (!btn) return;
  btn.classList.remove('pulse');
  void btn.offsetWidth;
  btn.classList.add('pulse');
  setTimeout(() => btn.classList.remove('pulse'), 1000);
}

function hideArtNudge() {
  const el = $('#artNudge');
  if (!el) return;
  el.hidden = true;
  el.innerHTML = '';
}

function showArtNudge(items) {
  const el = $('#artNudge');
  if (!el) return;
  const fresh = (Array.isArray(items) ? items : []).filter((a) => a && a.path);
  if (!fresh.length) {
    hideArtNudge();
    return;
  }
  const latest = fresh[0];
  const name = latest.name || String(latest.path).split('/').pop();
  const total = sessionArtifactsFor(activeSessionId).length;
  const label = `Generated ${fresh.length} file${fresh.length === 1 ? '' : 's'}`;
  el.innerHTML = `<span class="an-dot" aria-hidden="true"></span>
    <span class="an-text"><b>${esc(label)}</b> · ${esc(name)}</span>
    <button class="an-all" type="button">View all (${total})</button>
    <button class="an-close" type="button" title="Dismiss" aria-label="Dismiss">×</button>`;
  el.hidden = false;
  el.querySelector('.an-all')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setArtifactsOpen(true);
  });
  el.querySelector('.an-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    hideArtNudge();
  });
}

function openArtifactsFor(sessionId) {
  stage.classList.remove('hidden');
  if (mode === 'launcher') void setMode('panel');
  if (sessionId && activeSessionId !== sessionId) {
    openSessionById(sessionId);
    pendingArtifactsOpen = true;
  } else {
    setArtifactsOpen(true);
  }
}

function setArtifactsOpen(open) {
  $('#artifactsPop')?.classList.toggle('open', open);
  $('#artifactsBtn')?.classList.toggle('active', open);
  if (open) {
    memoryUI.close();
    appearance.close();
    hotkey.close();
    providerUI.close();
    renderArtifactsUI();
  }
}

const liveControl = {
  sendInput(input) {
    transport.send({ type: 'login.input', ...input });
  },
  openWindow() {
    transport.send({ type: 'login.open_window' });
  },
};

function startNewChat() {
  setArtifactsOpen(false);
  hideArtNudge();
  detachActiveAgent();
  activeSessionId = null;
  store.state.activeSessionId = null;
  pendingNewSession = false;
  pendingEarlyQueue = [];
  pendingArtifactsOpen = false;
  rewindPending = false;
  rewindPendingText = null;
  clearPending = false;
  removeInterruptedBanner();
  renderWelcome(chat);
  scrollBottom(chat, false);
  renderSessions();
  renderArtifactsUI();
  renderPendingQueue();
  syncComposerBusy();
  composer.clear();
  composer.focus();
}

function openSessionById(id, force = false) {
  if (!id) return;
  if (activeSessionId === id && !force) {
    renderSessions();
    return;
  }
  setArtifactsOpen(false);
  hideArtNudge();
  detachActiveAgent();
  activeSessionId = id;
  store.state.activeSessionId = id;
  pendingNewSession = false;
  pendingEarlyQueue = [];
  pendingArtifactsOpen = false;
  rewindPending = false;
  rewindPendingText = null;
  clearPending = false;
  renderSessions();
  renderArtifactsUI();
  renderPendingQueue();
  syncComposerBusy();
  chat.innerHTML = '<div class="sys-msg">Loading session…</div>';
  transport.send({ type: 'session.resume', id });
}

function stopActiveRun() {
  if (!activeSessionId) {
    if (pendingNewSession) stopRequested = true;
    return;
  }
  if (!activeSessionRunning()) return;
  transport.send({ type: 'run.cancel', sessionId: activeSessionId });
}

function requestRewind(userIndex, text = '') {
  if (!activeSessionId) return;
  if (activeSessionRunning()) {
    appendSystem(chat, 'Stop the running task before rewinding.', true);
    return;
  }
  rewindPending = true;
  rewindPendingText = typeof text === 'string' ? text : '';
  transport.send({ type: 'session.rewind', sessionId: activeSessionId, beforeUserIndex: userIndex });
}

function activeSessionRunState() {
  const s = store.state.sessions.find((x) => x.id === activeSessionId);
  return s?.runState || 'idle';
}

function removeInterruptedBanner() {
  document.querySelector('.interrupted-banner')?.remove();
}

function continueInterruptedRun() {
  if (!activeSessionId || activeSessionRunning()) return;
  markSessionRunning(activeSessionId, true);
  composer.setBusy(true);
  transport.send({ type: 'session.continue', sessionId: activeSessionId });
}

function renderHistory(sessionId, messages, notice = '') {
  if (activeSessionId !== sessionId) return;
  currentAgent = null;
  const live = liveAgents.get(sessionId) || null;
  chat.innerHTML = '';
  if (!messages.length && !live) appendSystem(chat, notice || 'This session has no messages yet.');
  let userIndex = 0;
  for (const m of messages) {
    if (m.role === 'user') {
      const idx = userIndex++;
      appendUser(chat, m.content, [], { onRewind: () => requestRewind(idx, m.content) });
    } else {
      const wrap = document.createElement('div');
      wrap.className = 'msg agent';
      wrap.innerHTML = `<div class="avatar" aria-hidden="true">${SPARK}</div>
        <div class="msg-body">
          <div class="agent-head"><span class="agent-name">LiteBuddy</span></div>
          <div class="answer"></div>
        </div>`;
      const body = wrap.querySelector('.msg-body');
      const ans = wrap.querySelector('.answer');
      const traceEl = createTraceBlock(m.trace);
      if (traceEl) body.insertBefore(traceEl, ans);
      const content = String(m.content || '');
      ans.innerHTML = /^\s*</.test(content) ? content : `<p>${esc(content)}</p>`;
      chat.append(wrap);
    }
  }
  if (live) {
    chat.append(live.root);
    currentAgent = live;
  }
  // Reattach still-pending approval cards for this session (visible after switching or notification click)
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
  if (activeSessionRunState() === 'interrupted') {
    const banner = document.createElement('div');
    banner.className = 'interrupted-banner';
    banner.innerHTML = `<span>上次运行被应用重启中断</span><button type="button" class="interrupted-continue">继续任务</button>`;
    banner.querySelector('button')?.addEventListener('click', continueInterruptedRun);
    chat.append(banner);
    followBottom(chat);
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
    clearBtn.textContent = 'Clear';
  }
  if (!store.state.sessions.length) {
    list.innerHTML = '<div class="grants-empty" style="padding:6px 8px">No sessions yet</div>';
    return;
  }
  const sessions = [...store.state.sessions].sort(
    (a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0)
  );
  list.innerHTML = sessions
    .map(
      (s) => `<div class="session ${s.id === activeSessionId ? 'active' : ''}" data-id="${esc(s.id)}">
        <span class="s-ico">✦</span>
        <div class="s-main"><div class="s-title">${esc(s.title)}</div><div class="s-meta">${esc(s.provider)}${s.running ? ' · running' : s.runState === 'interrupted' ? ' · interrupted' : ''}</div></div>
        <button class="s-del" type="button" data-id="${esc(s.id)}" title="Delete session">×</button>
      </div>`
    )
    .join('');
}

function undoLastTurn() {
  if (activeSessionRunning()) {
    appendSystem(chat, 'Stop the running task before rewinding.', true);
    return;
  }
  if (!activeSessionId) {
    appendSystem(chat, 'Nothing to undo.');
    return;
  }
  const userMsgs = chat.querySelectorAll('.msg.user');
  if (!userMsgs.length) {
    appendSystem(chat, 'Nothing to undo.');
    return;
  }
  const last = userMsgs[userMsgs.length - 1];
  const text = last.querySelector('.bubble')?.textContent ?? '';
  requestRewind(userMsgs.length - 1, text);
}

function clearConversationContext() {
  if (!activeSessionId) {
    startNewChat();
    appendSystem(chat, 'Context cleared.');
    return;
  }
  if (activeSessionRunning()) {
    appendSystem(chat, 'Stop the running task before clearing.', true);
    return;
  }
  clearPending = true;
  rewindPending = false;
  rewindPendingText = null;
  composer.clear();
  transport.send({ type: 'session.clear', sessionId: activeSessionId });
}

function commandCtx() {
  return {
    appendSystem: (text, isError = false) => appendSystem(chat, text, isError),
    appendCard: (spec) => appendCommandCard(chat, spec),
    providers: () => store.state.providers || [],
    currentProviderId,
    currentModelId,
    selectModel: applyModelSelection,
    startNewChat,
    clearConversation: clearConversationContext,
    stopTask: stopActiveRun,
    isRunning: activeSessionRunning,
    undoLastTurn,
    traceEnabled: () => Boolean(store.state.config?.trace),
    setTraceEnabled: (on) => transport.send({ type: 'config.set', patch: { trace: Boolean(on) } }),
  };
}

function handleSlashCommand(text) {
  const cmd = parseSlashCommand(text);
  if (!cmd || !SLASH_COMMAND_NAMES.has(cmd.name)) return false;
  if (chat.querySelector('.empty-state')) chat.innerHTML = '';
  return runSlashCommand(cmd, commandCtx());
}

function showCommandHelp() {
  if (chat.querySelector('.empty-state')) chat.innerHTML = '';
  showHelp(commandCtx());
}

function sendMessage(text, attachments, mode) {
  if (!attachments?.length && handleSlashCommand(text)) return true;
  const running = Boolean(activeSessionRunning());
  if (running) {
    const queueMode = mode || 'steer';
    if (!activeSessionId) {
      const provider = currentProviderId();
      pendingEarlyQueue.push({ text, attachments, mode: queueMode, provider, model: currentModelId(provider) });
      return true;
    }
    if (queueFor(activeSessionId).length >= QUEUE_MAX) {
      appendSystem(chat, `Queue is full (max ${QUEUE_MAX} pending messages). Wait for the current task or stop it first.`, true);
      return false;
    }
    const provider = currentProviderId();
    const model = currentModelId(provider);
    const payload = { type: 'chat.send', sessionId: activeSessionId, text, provider, mode: queueMode };
    if (attachments && attachments.length) payload.attachments = attachments;
    if (model) payload.model = model;
    transport.send(payload);
    return true;
  }
  if (chat.querySelector('.empty-state')) chat.innerHTML = '';
  const userIndex = chat.querySelectorAll('.msg.user').length;
  appendUser(chat, text, attachments, { onRewind: () => requestRewind(userIndex, text) });
  const provider = currentProviderId();
  const model = currentModelId(provider);
  currentAgent = createAgentMessage(chat, { model: modelLabel(provider), liveControl });
  scrollBottom(chat, false);
  if (activeSessionId) {
    liveAgents.set(activeSessionId, currentAgent);
    markSessionRunning(activeSessionId, true);
  } else pendingNewSession = true;
  composer.setBusy(true);
  const payload = { type: 'chat.send', text, provider };
  if (attachments && attachments.length) payload.attachments = attachments;
  if (activeSessionId) payload.sessionId = activeSessionId;
  if (model) payload.model = model;
  transport.send(payload);
  return true;
}

function handleApprovalRequest(msg) {
  if (pendingApprovals.has(msg.id)) return;
  pendingApprovalReqs.set(msg.id, msg);
  const card = createApprovalCard(msg, (id, action) => transport.send({ type: 'approval.respond', id, action }));
  pendingApprovals.set(msg.id, card);
  const belongsToActive = msg.sessionId ? msg.sessionId === activeSessionId || (!activeSessionId && pendingNewSession) : Boolean(activeSessionId);
  if (belongsToActive) {
    if (!currentAgent) ensureActiveAgent(msg.provider);
    currentAgent?.addApprovalCard(card);
  }
  followBottom(chat);
}

function handleApprovalResolved(msg) {
  const card = pendingApprovals.get(msg.id);
  if (card) {
    resolveApprovalCard(card, msg.action);
    pendingApprovals.delete(msg.id);
  }
  pendingApprovalReqs.delete(msg.id);
  if (pendingNavApprovalId === msg.id) pendingNavApprovalId = null;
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
    const name = `Screenshot ${nowHM()}.png`;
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
    if (hint) hint.textContent = msg.state === 'disconnected' ? 'Disconnected, reconnecting…' : 'Connected';
  });

  transport.on('hello.ok', (msg) => {
    if (hintEl()) hintEl().textContent = `Connected · v${msg.version ?? ''}`;
    if (msg.providers?.length) syncProviders(msg.providers);
    transport.send({ type: 'providers.list' });
    transport.send({ type: 'session.list' });
    transport.send({ type: 'config.get' });
    transport.send({ type: 'memory.get' });
  });

  transport.on('providers.state', (msg) => {
    syncProviders(msg.providers ?? []);
  });

  transport.on('providers.action', (msg) => {
    const key = `${msg.action}:${msg.id}`;
    const pending = pendingProviderActions.get(key);
    if (!pending) return;
    pendingProviderActions.delete(key);
    clearTimeout(pending.timer);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error || 'Agent action failed'));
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
    for (const id of [...liveAgents.keys()]) {
      if (!store.state.sessions.some((s) => s.id === id)) liveAgents.delete(id);
    }
    for (const id of [...sessionArtifacts.keys()]) {
      if (!store.state.sessions.some((s) => s.id === id)) sessionArtifacts.delete(id);
    }
    for (const id of [...sessionQueues.keys()]) {
      if (!store.state.sessions.some((s) => s.id === id)) sessionQueues.delete(id);
    }
    if (activeSessionId && !store.state.sessions.some((s) => s.id === activeSessionId)) {
      activeSessionId = null;
      store.state.activeSessionId = null;
      pendingNewSession = false;
      currentAgent = null;
      clearPending = false;
      renderWelcome(chat);
    }
    renderSessions();
    renderArtifactsUI();
    renderPendingQueue();
    syncComposerBusy();
  });

  transport.on('session.messages', (msg) => {
    if (msg.sessionId !== activeSessionId) return;
    const cleared = clearPending;
    clearPending = false;
    if (cleared) liveAgents.delete(msg.sessionId);
    if (cleared) sessionQueues.set(msg.sessionId, []);
    if (Array.isArray(msg.artifacts)) setSessionArtifacts(msg.sessionId, msg.artifacts);
    renderHistory(msg.sessionId, msg.messages ?? [], cleared ? 'Context cleared.' : '');
    renderArtifactsUI();
    if (pendingArtifactsOpen) {
      pendingArtifactsOpen = false;
      setArtifactsOpen(true);
    }
    renderPendingQueue();
    syncComposerBusy();
    if (cleared) composer.focus();
    if (rewindPending) {
      rewindPending = false;
      const restored = rewindPendingText;
      rewindPendingText = null;
      liveAgents.delete(msg.sessionId);
      appendSystem(chat, 'Session rewound. Messages from that point on were removed.');
      if (restored) composer.setInput(restored);
    }
  });

  transport.on('artifacts', (msg) => {
    const incoming = (msg.items ?? []).filter((a) => a && a.path);
    mergeSessionArtifacts(msg.sessionId, incoming);
    if (msg.sessionId === activeSessionId && incoming.length) {
      pulseArtifactsBtn();
      showArtNudge(incoming);
    }
    renderArtifactsUI();
  });

  transport.on('artifact.deleted', (msg) => {
    if (!msg.sessionId || !msg.path) return;
    const existing = sessionArtifacts.get(msg.sessionId) || [];
    const next = existing.filter((a) => a && a.path !== msg.path);
    if (next.length === existing.length) return;
    sessionArtifacts.set(msg.sessionId, next);
    if (msg.sessionId === activeSessionId) renderArtifactsUI();
  });

  transport.on('session.queue', (msg) => {
    sessionQueues.set(msg.sessionId, Array.isArray(msg.items) ? msg.items : []);
    if (msg.sessionId === activeSessionId) renderPendingQueue();
  });

  transport.on('queue.delivered', (msg) => {
    if (msg.sessionId !== activeSessionId) return;
    if (msg.live) {
      const agent = currentAgent || liveAgents.get(msg.sessionId);
      if (agent) {
        currentAgent = agent;
        liveAgents.set(msg.sessionId, agent);
        agent.addSteerMessage(msg.text, msg.attachments || []);
      }
      followBottom(chat);
      return;
    }
    if (chat.querySelector('.empty-state')) chat.innerHTML = '';
    const userIndex = chat.querySelectorAll('.msg.user').length;
    appendUser(chat, msg.text, msg.attachments || [], { onRewind: () => requestRewind(userIndex, msg.text) });
    currentAgent = null;
    liveAgents.delete(msg.sessionId);
    followBottom(chat);
  });

  transport.on('memory.state', (msg) => {
    store.state.memory = {
      soul: msg.soul ?? '',
      lastDream: msg.lastDream ?? null,
      pendingDecisions: msg.pendingDecisions ?? 0,
    };
    memoryUI.update(store.state.memory);
  });

  transport.on('session.state', (msg) => {
    const list = store.state.sessions;
    const i = list.findIndex((s) => s.id === msg.sessionId);
    const prev = i >= 0 ? list[i] : null;
    const item = { id: msg.sessionId, provider: msg.provider, title: msg.title, running: msg.running, runState: msg.runState || 'idle', createdAt: prev ? prev.createdAt : Date.now(), updatedAt: msg.running ? Date.now() : (prev?.updatedAt ?? prev?.createdAt ?? Date.now()) };
    if (i >= 0) list[i] = { ...prev, ...item };
    else list.unshift(item);
    if (!activeSessionId && pendingNewSession && msg.running) adoptPendingSession(msg.sessionId);
    if (msg.sessionId === activeSessionId) syncComposerBusy();
    renderSessions();
  });

  transport.on('run.start', (msg) => {
    if (!activeSessionId && pendingNewSession) adoptPendingSession(msg.sessionId);
    markSessionRunning(msg.sessionId, true, { provider: msg.provider });
    renderSessions();
    const active = msg.sessionId === activeSessionId;
    const model = modelLabel(msg.provider);
    if (!active) {
      getLiveAgent(msg.sessionId, model);
      return;
    }
    removeInterruptedBanner();
    ensureActiveAgent(model);
    syncComposerBusy();
    followBottom(chat);
    if (stopRequested) {
      stopRequested = false;
      transport.send({ type: 'run.cancel', sessionId: msg.sessionId });
    }
  });

  const withAgent = (handler) => (msg) => {
    const active = msg.sessionId === activeSessionId;
    handler(getLiveAgent(msg.sessionId), msg);
    if (active) followBottom(chat);
  };
  transport.on('step.start', withAgent((agent, msg) => agent.startStep(msg)));
  transport.on('step.update', withAgent((agent, msg) => agent.updateStep(msg)));
  transport.on('step.end', withAgent((agent, msg) => agent.updateStep({ ...msg, meta: msg.meta })));
  transport.on('thinking.start', withAgent((agent) => agent.startThinking()));
  transport.on('thinking.delta', withAgent((agent, msg) => agent.appendThinking(msg.text ?? '')));
  transport.on('thinking.end', withAgent((agent) => agent.endThinking()));
  transport.on('text.delta', withAgent((agent, msg) => agent.appendText(msg.text ?? '')));
  transport.on('text.done', withAgent((agent, msg) => agent.setHtml(msg.html ?? '')));
  transport.on('live.frame', (msg) => {
    currentAgent?.setLiveFrame(msg);
  });
  transport.on('approval.request', handleApprovalRequest);
  transport.on('approval.resolved', handleApprovalResolved);
  transport.on('notify', (msg) => notifier.handleNotify(msg));
  transport.on('update.state', (msg) => updateUI.handleState(msg));
  transport.on('error', (msg) => {
    appendSystem(chat, `Error: ${msg.message || msg.code || 'Unknown error'}`, true);
    if (msg.code === 'memory_failed') memoryUI.showError(msg.message || 'Memory operation failed');
    if (msg.code === 'busy' || msg.code === 'invalid_state') {
      stopRequested = false;
      if (pendingNewSession) {
        pendingNewSession = false;
        syncComposerBusy();
      }
      if (activeSessionId) markSessionRunning(activeSessionId, false);
    }
    if (msg.code === 'rewind_failed' || msg.code === 'rewind_busy' || msg.code === 'session_not_found') {
      rewindPending = false;
      rewindPendingText = null;
      clearPending = false;
    }
    if (msg.code === 'clear_busy' || msg.code === 'clear_failed') {
      clearPending = false;
    }
    if (msg.code === 'artifact_delete_failed') {
      renderArtifactsUI();
    }
  });
  transport.on('run.end', (msg) => {
    markSessionRunning(msg.sessionId, false);
    renderSessions();
    const active = msg.sessionId === activeSessionId;
    const agent = liveAgents.get(msg.sessionId) || (active ? currentAgent : null);
    liveAgents.delete(msg.sessionId);
    if (!active) return;
    if (agent) {
      currentAgent = agent;
      agent.finish({ ok: msg.ok, durationMs: msg.durationMs, error: msg.error, steps: msg.steps });
    }
    stopRequested = false;
    syncComposerBusy();
    followBottom(chat);
  });
}

function hintEl() {
  return $('#providerHint');
}

function wireInteractions() {
  // Keep topbar popovers mutually exclusive so they never stack on top of each other
  const popovers = {
    appearanceBtn: '#appearancePop',
    hotkeyBtn: '#hotkeyPop',
    providerChip: '#providerPop',
    artifactsBtn: '#artifactsPop',
    memoryBtn: '#memoryPop',
  };
  document.addEventListener(
    'click',
    (e) => {
      const opener = e.target.closest(Object.keys(popovers).map((id) => `#${id}`).join(','));
      if (!opener) return;
      for (const [id, sel] of Object.entries(popovers)) {
        if (id !== opener.id) $(sel)?.classList.remove('open');
      }
      if (opener.id !== 'artifactsBtn') {
        $('#artifactsPop')?.classList.remove('open');
        $('#artifactsBtn')?.classList.remove('active');
      }
    },
    true
  );

  const artifactsPop = $('#artifactsPop');
  const artifactsBtn = $('#artifactsBtn');
  artifactsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    setArtifactsOpen(!artifactsPop?.classList.contains('open'));
  });
  $('#artifactsClose')?.addEventListener('click', (e) => {
    e.stopPropagation();
    setArtifactsOpen(false);
  });
  artifactsPop?.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.artifacts-pop') && !e.target.closest('#artifactsBtn')) setArtifactsOpen(false);
  });

  chat.addEventListener('click', (e) => {
    const starter = e.target.closest('.starter');
    if (starter) {
      composer.setInput(starter.dataset.prompt || '');
      return;
    }
    const link = e.target.closest('a[href]');
    if (!link) return;
    if (!/^https?:\/\//i.test(link.href)) return;
    if (!window.__TAURI__?.core?.invoke) return;
    e.preventDefault();
    void window.__TAURI__.core.invoke('open_external', { url: link.href }).catch(() => {});
  });

  for (const id of ['starLink', 'xLink']) {
    $(`#${id}`)?.addEventListener('click', (e) => {
      if (!window.__TAURI__?.core?.invoke) return;
      e.preventDefault();
      void window.__TAURI__.core.invoke('open_external', { url: e.currentTarget.href }).catch(() => {});
    });
  }

  $('#pendingQueue')?.addEventListener('click', (e) => {
    const del = e.target.closest('.pq-del');
    if (del) {
      if (!activeSessionId) return;
      const id = del.dataset.id;
      sessionQueues.set(
        activeSessionId,
        queueFor(activeSessionId).filter((q) => q.id !== id)
      );
      renderPendingQueue();
      transport.send({ type: 'session.queue.remove', sessionId: activeSessionId, id });
      return;
    }
    if (!e.target.closest('.pq-toggle')) return;
    queueExpanded = !queueExpanded;
    renderPendingQueue();
  });
  $('#newChat').addEventListener('click', startNewChat);
  $('#expandBtn').addEventListener('click', toggleExpand);
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-win]');
    if (!btn) return;
    const action = btn.dataset.win;
    if (action === 'close') void hideWindow();
    else if (action === 'minimize') void minimizeWindow();
    else if (action === 'maximize') void toggleMaximizeWindow();
  });
  let clearConfirmTimer = null;
  $('#clearSessions').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn.disabled) return;
    if (!btn.classList.contains('confirm')) {
      btn.classList.add('confirm');
      btn.textContent = 'Confirm clear?';
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = setTimeout(() => {
        btn.classList.remove('confirm');
        btn.textContent = 'Clear';
      }, 3000);
      return;
    }
    clearTimeout(clearConfirmTimer);
    btn.classList.remove('confirm');
    btn.textContent = 'Clear';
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

  // Browser file picker fallback (Tauri uses pick_files)
  $('#fileInput').addEventListener('change', (e) => {
    for (const f of e.target.files ?? []) {
      composer.addAttachment({ kind: classifyFile(f.name), name: f.name, path: f.name });
    }
    e.target.value = '';
  });

  // HTML5 drag overlay (browser dev/fallback); Tauri native drag uses files-dropped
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
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === '.') {
      e.preventDefault();
      stopActiveRun();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === '/' || e.code === 'Slash')) {
      e.preventDefault();
      showCommandHelp();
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
      if ($('#artifactsPop')?.classList.contains('open')) {
        setArtifactsOpen(false);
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
      setArtifactsOpen(false);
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
      .listen('window-maximized', (event) => {
        applyMaximized(event.payload);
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
    tauri.event
      .listen('shortcut:artifacts', () => {
        if (mode === 'launcher') void setMode('panel');
        const isOpen = Boolean($('#artifactsPop')?.classList.contains('open'));
        setArtifactsOpen(!isOpen);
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
  if (!perms.accessibility) needs.push({ kind: 'accessibility', label: 'Accessibility' });
  if (!perms.screenRecording) needs.push({ kind: 'screenRecording', label: 'Screen Recording' });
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
  bar.innerHTML = `<div class="sb-text">LiteBuddy needs macOS system permissions to control local apps and capture the screen: ${needs
    .map((n) => `<button class="sb-link" type="button" data-kind="${n.kind}">${n.label}</button>`)
    .join(' · ')}<span class="sb-hint">This banner disappears automatically after granting; if already enabled, remove the old litebuddy entry in System Settings and re-authorize, or quit and reopen LiteBuddy.</span></div><button class="sb-close" type="button" title="Close">×</button>`;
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
      // Auto-hide banner after user grants permission in System Settings (no page reload needed)
      permTimer = setInterval(() => {
        void checkSystemPermissions();
      }, 1500);
    }
  } catch {
    /* Ignore outside Tauri */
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
  renderArtifactsUI();
  wireTransport();
  wireInteractions();
  const initialMode = new URLSearchParams(location.search).get('mode') === 'launcher' ? 'launcher' : 'panel';
  applyLocalMode(initialMode);
  watchSystemPermissions();
  void checkSystemPermissions();
  const wsUrl = await resolveWsUrl();
  if (!wsUrl) {
    if (hintEl()) hintEl().textContent = 'Disconnected';
    appendSystem(chat, 'Daemon connection URL not found. In dev mode open the page with ?ws=ws://127.0.0.1:<port>/ws?token=<token>.', true);
    return;
  }
  transport.connect(wsUrl);
}

boot();
