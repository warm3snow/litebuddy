import { esc } from './render.js';

export function initProviders({ onSelect }) {
  const chip = document.getElementById('providerChip');
  const label = document.getElementById('providerChipLabel');
  const dot = document.getElementById('providerDot');
  const pop = document.getElementById('providerPop');
  let providers = [];
  let selected = null;

  function render() {
    label.textContent = selected || '选择 Agent';
    const cur = providers.find((p) => p.id === selected);
    if (dot) dot.classList.toggle('off', cur ? !(cur.installed && cur.loggedIn !== false) : false);
    if (!providers.length) {
      pop.innerHTML = '<div class="ap-label">Agent</div><div class="sys-msg" style="margin:4px 6px">正在检测可用的 Agent…</div>';
      return;
    }
    pop.innerHTML =
      '<div class="ap-label">Agent</div>' +
      providers
        .map((p) => {
          const ready = p.installed && p.loggedIn !== false;
          const status = !p.installed ? '未安装' : p.loggedIn === false ? '未登录' : '已就绪';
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
    pop.classList.toggle('open');
  });
  pop.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('.pv-item');
    if (!b) return;
    const id = b.dataset.id;
    selected = id;
    render();
    pop.classList.remove('open');
    onSelect?.(id);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.provider-pop') && !e.target.closest('#providerChip')) pop.classList.remove('open');
  });

  render();

  return {
    update(list, selectedId) {
      providers = Array.isArray(list) ? list : [];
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
    },
  };
}
