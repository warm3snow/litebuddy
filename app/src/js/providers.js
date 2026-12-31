import { esc } from './render.js';

function isReady(p) {
  return Boolean(p && p.installed && (p.loginRequired === false || p.loggedIn === true));
}

function shortModel(m) {
  if (!m) return '';
  const base = m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m;
  return base.length > 22 ? base.slice(0, 20) + '…' : base;
}

function sortProviders(list) {
  return list
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const ra = isReady(a.p) ? 0 : 1;
      const rb = isReady(b.p) ? 0 : 1;
      return ra - rb || a.i - b.i;
    })
    .map((x) => x.p);
}

export function initProviders({ onSelect, onSelectModel, getModel, onInstall, onRefreshLogin, onLogin }) {
  const chip = document.getElementById('providerChip');
  const label = document.getElementById('providerChipLabel');
  const dot = document.getElementById('providerDot');
  const pop = document.getElementById('providerPop');
  let providers = [];
  let selected = null;
  let view = 'agents';
  let modelProvider = null;
  let busyId = null;
  let loginBusyId = null;
  let error = '';
  let notice = '';
  const loginOpened = new Set();

  function modelOf(id) {
    return id ? getModel?.(id) || '' : '';
  }

  function renderHeader() {
    const cur = providers.find((p) => p.id === selected);
    const model = modelOf(selected);
    if (label) label.textContent = selected ? `${selected} · ${model ? shortModel(model) : 'default'}` : 'Detecting Agent…';
    if (chip) chip.title = selected ? `Agent: ${cur?.displayName || selected} · Model: ${model || 'Agent default'}` : 'Detecting available Agents';
    if (dot) dot.classList.toggle('off', cur ? !isReady(cur) : false);
  }

  function renderModels() {
    const p = providers.find((x) => x.id === modelProvider);
    const curModel = modelOf(modelProvider);
    const models = Array.isArray(p?.models) ? p.models : [];
    pop.innerHTML = `
      <div class="pv-head">
        <button class="pv-back" type="button" title="Back to Agent list" data-view="agents">‹</button>
        <div>
          <div class="pv-head-title">Select model</div>
          <div class="pv-head-sub">${esc(p?.displayName || p?.id || '')} · defaults to Agent setting</div>
        </div>
      </div>
      <div class="ap-label">Model</div>
      <button class="pv-item pv-model ${!curModel ? 'on' : ''}" type="button" data-model="" role="menuitemradio">
        <span class="pv-dot ${isReady(p) ? '' : 'off'}"></span>
        <span><span class="pv-name">Default (follow Agent settings)</span><br><span class="pv-meta">No model flag; let ${esc(p?.id || 'Agent')} choose its default</span></span>
        <span class="pv-right">${!curModel ? '✓' : ''}</span>
      </button>
      ${models
        .map(
          (m) => `<button class="pv-item pv-model ${curModel === m ? 'on' : ''}" type="button" data-model="${esc(m)}" role="menuitemradio">
            <span class="pv-model-name" title="${esc(m)}">${esc(m)}</span>
            <span class="pv-right">${curModel === m ? '✓' : ''}</span>
          </button>`
        )
        .join('')}
      ${models.length ? '' : '<div class="pv-empty">This Agent provides no model list; use the default.</div>'}`;
  }

  function renderAgents() {
    if (!providers.length) {
      pop.innerHTML = '<div class="ap-label">Agent</div><div class="pv-empty">Detecting Agents…</div>';
      return;
    }
    const installed = providers.filter((p) => p.installed);
    const readyList = providers.filter(isReady);
    const footer = `<button class="pv-manage" type="button" data-view="runtimes">
      <span>More agents</span>
      <span class="pv-manage-meta">${installed.length}/${providers.length} installed</span>
    </button>`;
    if (!readyList.length) {
      pop.innerHTML = `<div class="ap-label">Agent</div><div class="pv-empty">No ready Agents. Open More agents to install or sign in.</div>${footer}`;
      return;
    }
    pop.innerHTML =
      '<div class="ap-label">Agent · ready</div>' +
      sortProviders(readyList)
        .map((p) => {
          const meta = p.version ? `v${p.version}` : 'Ready';
          return `<button class="pv-item ${p.id === selected ? 'on' : ''}" type="button" data-id="${esc(p.id)}" role="menuitemradio">
            <span class="pv-dot"></span>
            <span><span class="pv-name">${esc(p.displayName || p.id)}</span><br><span class="pv-meta">${esc(meta)}</span></span>
            <span class="pv-right">${p.id === selected ? '✓' : ''}</span>
          </button>`;
        })
        .join('') +
      footer;
  }

  function renderRuntimeRow(p) {
    const busy = busyId === p.id;
    const loginBusy = loginBusyId === p.id;
    const loginRequired = p.loginRequired !== false;
    const showSignIn = p.installed && loginRequired && p.loggedIn === false && p.loginCommand;
    const tags = [];
    tags.push(
      `<span class="pv-tag ${p.installed ? 'ok' : 'muted'}"><i class="pv-dot ${p.installed ? '' : 'off'}"></i>${
        p.installed ? 'Installed' : 'Not installed'
      }</span>`
    );
    if (p.installed && p.version) tags.push(`<span class="pv-tag mono">v${esc(p.version)}</span>`);
    if (p.installed && loginRequired && p.loggedIn === true) tags.push('<span class="pv-tag ok">Signed in</span>');
    if (p.installed && loginRequired && p.loggedIn === false) tags.push('<span class="pv-tag warn">Sign in required</span>');

    let actions = '';
    if (showSignIn) {
      if (loginOpened.has(p.id)) {
        actions += `<button class="pv-btn" type="button" data-act="recheck" data-id="${esc(p.id)}" title="${esc(
          p.loginHint || p.loginCommand
        )}"${loginBusy ? ' disabled' : ''}>${loginBusy ? 'Checking…' : 'Recheck'}</button>`;
      } else {
        actions += `<button class="pv-btn primary" type="button" data-act="login" data-id="${esc(p.id)}" title="${esc(
          p.loginHint || p.loginCommand
        )}">Sign in</button>`;
      }
    }
    if (busy) {
      actions += `<span class="pv-btn busy">${p.installed ? 'Updating…' : 'Installing…'}</span>`;
    } else if (p.installed && p.updateAvailable && p.canUpdate) {
      actions += `<button class="pv-btn update" type="button" data-act="install" data-id="${esc(p.id)}" title="Update ${esc(
        p.displayName
      )} to v${esc(p.latestVersion || '')}">→ v${esc(p.latestVersion || '')}</button>`;
    } else if (!p.installed && p.canDownload) {
      actions += `<button class="pv-btn download" type="button" data-act="install" data-id="${esc(p.id)}" title="Download and install ${esc(
        p.displayName
      )}">${p.latestVersion ? `Download v${esc(p.latestVersion)}` : 'Download'}</button>`;
    }

    const desc = p.description ? `<div class="pv-runtime-desc">${esc(p.description)}</div>` : '';
    const loginLine = showSignIn ? `<div class="pv-runtime-login">Official sign-in: <code>${esc(p.loginCommand)}</code></div>` : '';
    return `<div class="pv-runtime" data-id="${esc(p.id)}">
      <div class="pv-runtime-main">
        <div class="pv-runtime-title"><span class="pv-name">${esc(p.displayName)}</span>${tags.join('')}</div>
        ${desc}${loginLine}
      </div>
      ${actions ? `<div class="pv-runtime-actions">${actions}</div>` : ''}
    </div>`;
  }

  function renderRuntimes() {
    const ordered = [...providers].sort((a, b) => Number(Boolean(b.installed)) - Number(Boolean(a.installed)));
    const installedCount = providers.filter((p) => p.installed).length;
    pop.innerHTML = `
      <div class="pv-head">
        <button class="pv-back" type="button" title="Back to Agents" data-view="agents">‹</button>
        <div>
          <div class="pv-head-title">More agents</div>
          <div class="pv-head-sub">${installedCount} of ${providers.length} installed · sign in with each CLI's official command</div>
        </div>
      </div>
      ${error ? `<div class="pv-note err">${esc(error)}</div>` : ''}
      ${notice ? `<div class="pv-note">${esc(notice)}</div>` : ''}
      ${ordered.map(renderRuntimeRow).join('')}`;
  }

  function render() {
    renderHeader();
    pop.classList.toggle('runtime', view === 'runtimes');
    if (view === 'models' && modelProvider) {
      renderModels();
      return;
    }
    if (view === 'runtimes') {
      renderRuntimes();
      return;
    }
    renderAgents();
  }

  async function installRuntime(id) {
    const p = providers.find((x) => x.id === id);
    if (!p) return;
    const wasInstalled = Boolean(p.installed);
    error = '';
    notice = '';
    busyId = id;
    render();
    try {
      await onInstall?.(id);
      const updated = providers.find((x) => x.id === id);
      if (updated) {
        notice = `${updated.displayName} ${wasInstalled ? 'updated' : 'installed'}${
          updated.version ? ` · v${updated.version}` : ''
        }.`;
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      busyId = null;
      render();
    }
  }

  async function startLogin(id) {
    const p = providers.find((x) => x.id === id);
    if (!p) return;
    error = '';
    notice = '';
    try {
      const message = await onLogin?.(p);
      loginOpened.add(id);
      notice =
        typeof message === 'string' && message
          ? message
          : `Opened Terminal for ${p.displayName} sign-in. Complete it there, then click Recheck.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    render();
  }

  async function recheckLogin(id) {
    const p = providers.find((x) => x.id === id);
    if (!p) return;
    error = '';
    notice = '';
    loginBusyId = id;
    render();
    try {
      await onRefreshLogin?.(id);
      const updated = providers.find((x) => x.id === id);
      notice = updated?.loggedIn ? `${p.displayName} signed in.` : `${p.displayName} is not signed in yet.`;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      loginBusyId = null;
      render();
    }
  }

  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    if (pop.classList.contains('open')) {
      pop.classList.remove('open');
      return;
    }
    view = 'agents';
    error = '';
    notice = '';
    render();
    pop.classList.add('open');
  });
  pop.addEventListener('click', (e) => {
    e.stopPropagation();
    const viewBtn = e.target.closest('[data-view]');
    if (viewBtn) {
      view = viewBtn.dataset.view === 'runtimes' ? 'runtimes' : 'agents';
      error = '';
      notice = '';
      render();
      return;
    }
    const actBtn = e.target.closest('[data-act]');
    if (actBtn) {
      const id = actBtn.dataset.id;
      const act = actBtn.dataset.act;
      if (act === 'install') void installRuntime(id);
      else if (act === 'login') void startLogin(id);
      else if (act === 'recheck') void recheckLogin(id);
      return;
    }
    const modelBtn = e.target.closest('.pv-model');
    if (modelBtn) {
      const id = modelProvider;
      if (!id) return;
      onSelectModel?.(id, modelBtn.dataset.model || '');
      pop.classList.remove('open');
      view = 'agents';
      render();
      return;
    }
    const agentBtn = e.target.closest('.pv-item[data-id]');
    if (!agentBtn) return;
    const id = agentBtn.dataset.id;
    const changed = id !== selected;
    selected = id;
    modelProvider = id;
    view = 'models';
    if (changed) onSelect?.(id);
    render();
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.provider-pop') && !e.target.closest('#providerChip')) {
      pop.classList.remove('open');
      view = 'agents';
      error = '';
      notice = '';
    }
  });

  render();

  return {
    update(list, selectedId) {
      providers = Array.isArray(list) ? [...list] : [];
      if (selectedId !== undefined) selected = selectedId;
      render();
    },
    setSelected(id) {
      selected = id;
      render();
    },
    get selected() {
      return selected;
    },
    close() {
      pop.classList.remove('open');
      view = 'agents';
      error = '';
      notice = '';
    },
  };
}
