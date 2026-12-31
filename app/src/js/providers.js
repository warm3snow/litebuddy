import { esc } from './render.js';
import { t } from './locale.js';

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
    if (label) {
      label.textContent = selected
        ? `${selected} · ${model ? shortModel(model) : t('providers.default')}`
        : t('providers.detecting');
    }
    if (chip) {
      chip.title = selected
        ? t('providers.agentTitle', {
            name: cur?.displayName || selected,
            model: model || t('providers.agentDefault'),
          })
        : t('providers.detectingAvailable');
    }
    if (dot) dot.classList.toggle('off', cur ? !isReady(cur) : false);
  }

  function renderModels() {
    const p = providers.find((x) => x.id === modelProvider);
    const curModel = modelOf(modelProvider);
    const models = Array.isArray(p?.models) ? p.models : [];
    pop.innerHTML = `
      <div class="pv-head">
        <button class="pv-back" type="button" title="${esc(t('providers.backToAgents'))}" data-view="agents">‹</button>
        <div>
          <div class="pv-head-title">${esc(t('providers.selectModel'))}</div>
          <div class="pv-head-sub">${esc(t('providers.defaultsToAgent', { name: p?.displayName || p?.id || '' }))}</div>
        </div>
      </div>
      <div class="ap-label">${esc(t('providers.model'))}</div>
      <button class="pv-item pv-model ${!curModel ? 'on' : ''}" type="button" data-model="" role="menuitemradio">
        <span class="pv-dot ${isReady(p) ? '' : 'off'}"></span>
        <span><span class="pv-name">${esc(t('providers.defaultFollow'))}</span><br><span class="pv-meta">${esc(
          t('providers.noModelFlag', { id: p?.id || t('providers.agent') })
        )}</span></span>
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
      ${models.length ? '' : `<div class="pv-empty">${esc(t('providers.noModelList'))}</div>`}`;
  }

  function renderAgents() {
    if (!providers.length) {
      pop.innerHTML = `<div class="ap-label">${esc(t('providers.agent'))}</div><div class="pv-empty">${esc(t('providers.detectingAgents'))}</div>`;
      return;
    }
    const installed = providers.filter((p) => p.installed);
    const readyList = providers.filter(isReady);
    const footer = `<button class="pv-manage" type="button" data-view="runtimes">
      <span>${esc(t('providers.moreAgents'))}</span>
      <span class="pv-manage-meta">${esc(t('providers.installedOf', { installed: installed.length, total: providers.length }))}</span>
    </button>`;
    if (!readyList.length) {
      pop.innerHTML = `<div class="ap-label">${esc(t('providers.agent'))}</div><div class="pv-empty">${esc(t('providers.noReady'))}</div>${footer}`;
      return;
    }
    pop.innerHTML =
      `<div class="ap-label">${esc(t('providers.agentReady'))}</div>` +
      sortProviders(readyList)
        .map((p) => {
          const meta = p.version ? `v${p.version}` : t('providers.ready');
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
        p.installed ? t('providers.installed') : t('providers.notInstalled')
      }</span>`
    );
    if (p.installed && p.version) tags.push(`<span class="pv-tag mono">v${esc(p.version)}</span>`);
    if (p.installed && loginRequired && p.loggedIn === true) tags.push(`<span class="pv-tag ok">${esc(t('providers.signedIn'))}</span>`);
    if (p.installed && loginRequired && p.loggedIn === false) tags.push(`<span class="pv-tag warn">${esc(t('providers.signInRequired'))}</span>`);

    let actions = '';
    if (showSignIn) {
      if (loginOpened.has(p.id)) {
        actions += `<button class="pv-btn" type="button" data-act="recheck" data-id="${esc(p.id)}" title="${esc(
          p.loginHint || p.loginCommand
        )}"${loginBusy ? ' disabled' : ''}>${esc(loginBusy ? t('providers.checking') : t('providers.recheck'))}</button>`;
      } else {
        actions += `<button class="pv-btn primary" type="button" data-act="login" data-id="${esc(p.id)}" title="${esc(
          p.loginHint || p.loginCommand
        )}">${esc(t('providers.signIn'))}</button>`;
      }
    }
    if (busy) {
      actions += `<span class="pv-btn busy">${esc(p.installed ? t('providers.updating') : t('providers.installing'))}</span>`;
    } else if (p.installed && p.updateAvailable && p.canUpdate) {
      actions += `<button class="pv-btn update" type="button" data-act="install" data-id="${esc(p.id)}" title="${esc(
        t('providers.updateTitle', { name: p.displayName, version: p.latestVersion || '' })
      )}">→ v${esc(p.latestVersion || '')}</button>`;
    } else if (!p.installed && p.canDownload) {
      actions += `<button class="pv-btn download" type="button" data-act="install" data-id="${esc(p.id)}" title="${esc(
        t('providers.downloadInstall', { name: p.displayName })
      )}">${p.latestVersion ? esc(t('providers.downloadVersion', { version: p.latestVersion })) : esc(t('providers.download'))}</button>`;
    }

    const desc = p.description ? `<div class="pv-runtime-desc">${esc(p.description)}</div>` : '';
    const loginLine = showSignIn
      ? `<div class="pv-runtime-login">${t('providers.officialSignIn', { command: `<code>${esc(p.loginCommand)}</code>` })}</div>`
      : '';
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
        <button class="pv-back" type="button" title="${esc(t('providers.backToAgentsTitle'))}" data-view="agents">‹</button>
        <div>
          <div class="pv-head-title">${esc(t('providers.moreAgentsTitle'))}</div>
          <div class="pv-head-sub">${esc(t('providers.moreAgentsSub', { installed: installedCount, total: providers.length }))}</div>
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
        const state = t(wasInstalled ? 'providers.updatedWord' : 'providers.installedWord');
        const version = updated.version ? ` · v${updated.version}` : '';
        notice = t('providers.installNotice', { name: updated.displayName, state, version });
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
          : t('chat.providerLoginOpened', { name: p.displayName });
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
      notice = updated?.loggedIn
        ? t('providers.signedInNotice', { name: p.displayName })
        : t('providers.notSignedIn', { name: p.displayName });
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
    refresh() {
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
