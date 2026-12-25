import { esc } from './render.js';

function isReady(p) {
  return Boolean(p && p.installed && p.loggedIn !== false);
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

export function initProviders({ onSelect, onSelectModel, getModel }) {
  const chip = document.getElementById('providerChip');
  const label = document.getElementById('providerChipLabel');
  const dot = document.getElementById('providerDot');
  const pop = document.getElementById('providerPop');
  let providers = [];
  let selected = null;
  let view = 'agents';
  let modelProvider = null;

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
        <button class="pv-back" type="button" title="Back to Agent list">‹</button>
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

  function render() {
    renderHeader();
    if (view === 'models' && modelProvider) {
      renderModels();
      return;
    }
    const installed = providers.filter((p) => p.installed);
    if (!installed.length) {
      pop.innerHTML = '<div class="ap-label">Agent</div><div class="sys-msg" style="margin:4px 6px">No installed Agents detected.</div>';
      return;
    }
    pop.innerHTML =
      '<div class="ap-label">Agent · auto-detected</div>' +
      sortProviders(installed)
        .map((p) => {
          const ready = isReady(p);
          const status = p.loggedIn === false ? 'Not logged in' : 'Ready';
          const meta = [p.version, status].filter(Boolean).join(' · ');
          return `<button class="pv-item ${p.id === selected ? 'on' : ''}" type="button" data-id="${esc(p.id)}" role="menuitemradio">
            <span class="pv-dot ${ready ? '' : 'off'}"></span>
            <span><span class="pv-name">${esc(p.displayName || p.id)}</span><br><span class="pv-meta">${esc(meta)}</span></span>
            <span class="pv-right">${p.id === selected ? '✓' : ''}</span>
          </button>`;
        })
        .join('');
  }

  chip.addEventListener('click', (e) => {
    e.stopPropagation();
    if (pop.classList.contains('open')) {
      pop.classList.remove('open');
      return;
    }
    view = 'agents';
    render();
    pop.classList.add('open');
  });
  pop.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('.pv-back')) {
      view = 'agents';
      render();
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
    },
  };
}
