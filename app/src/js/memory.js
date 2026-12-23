import { esc } from './render.js';

const CATEGORIES = [
  { id: 'profile', label: '用户画像' },
  { id: 'preference', label: '偏好' },
  { id: 'decision', label: '决策' },
  { id: 'workflow', label: '工作流' },
];

export function initMemory({ send }) {
  const btn = document.getElementById('memoryBtn');
  const pop = document.getElementById('memoryPop');
  const list = document.getElementById('memoryList');
  const count = document.getElementById('memoryCount');
  const status = document.getElementById('memoryStatus');
  const errBox = document.getElementById('memoryError');
  const soulBox = document.getElementById('memorySoulBox');
  const soulArea = document.getElementById('memorySoul');
  const soulSave = document.getElementById('memorySoulSave');
  const closeBtn = document.getElementById('memoryClose');
  let state = { soul: '', entries: [], lastDream: null, pendingDecisions: 0 };
  let soulDirty = false;
  let lastSoul = '';

  function fmtDreamTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
  }

  function renderStatus() {
    if (!status) return;
    const parts = ['每晚 03:00 自动 Dream 沉淀'];
    const pending = Number(state.pendingDecisions || 0);
    if (pending > 0) parts.push(`待沉淀 ${pending} 条决策`);
    const d = state.lastDream;
    if (d) {
      const changes = [`新增 ${d.added}`, `更新 ${d.updated}`];
      if (d.unchanged) changes.push(`无变化 ${d.unchanged}`);
      if (d.skippedOneOff) changes.push(`跳过一次性 ${d.skippedOneOff}`);
      if (d.skippedFull) changes.push(`容量已满 ${d.skippedFull}`);
      parts.push(`上次 ${fmtDreamTime(d.at)}：${changes.join(' · ')}`);
    }
    status.textContent = parts.join(' · ');
  }

  function setError(msg) {
    if (!errBox) return;
    if (!msg) {
      errBox.hidden = true;
      errBox.textContent = '';
      return;
    }
    errBox.hidden = false;
    errBox.textContent = msg;
  }

  function render() {
    renderStatus();
    const entries = Array.isArray(state.entries) ? state.entries : [];
    if (count) {
      count.textContent = String(entries.length);
      count.hidden = entries.length === 0;
    }
    if (list) {
      if (!entries.length) {
        const pending = Number(state.pendingDecisions || 0);
        list.innerHTML = `<div class="mp-empty">${
          pending > 0
            ? `已记录 ${pending} 条决策，等待今晚 03:00 的 Dream 沉淀为长期记忆。`
            : '还没有长期记忆。在对话中做出决定后，每晚 03:00 的 Dream 会自动整理成记忆。'
        }</div>`;
      } else {
        list.innerHTML = CATEGORIES.map((cat) => {
          const items = entries.filter((e) => e.category === cat.id);
          if (!items.length) return '';
          return `<div class="mp-group">
            <div class="mp-cat">${esc(cat.label)}</div>
            ${items
              .map(
                (e) => `<div class="mp-item" data-id="${esc(e.id)}">
                  <div class="mp-item-main">
                    <div class="mp-item-text">${esc(e.text)}</div>
                    <div class="mp-item-date">${esc(e.date || '')}</div>
                  </div>
                  <button class="mp-del" type="button" data-id="${esc(e.id)}" title="忘记这条记忆">×</button>
                </div>`
              )
              .join('')}
          </div>`;
        }).join('');
      }
    }
    if (soulArea && !soulDirty) {
      const soul = state.soul || '';
      if (soul !== lastSoul || document.activeElement !== soulArea) {
        soulArea.value = soul;
        lastSoul = soul;
      }
    }
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = !pop.classList.contains('open');
    pop.classList.toggle('open');
    if (willOpen) {
      setError('');
      soulDirty = false;
      render();
      if (soulArea && soulArea.value !== (state.soul || '')) soulArea.value = state.soul || '';
    }
  });
  closeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    pop.classList.remove('open');
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.memory-pop') && !e.target.closest('#memoryBtn')) pop.classList.remove('open');
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('.mp-del');
    if (!b) return;
    e.stopPropagation();
    setError('');
    send({ type: 'memory.delete', id: b.dataset.id });
  });
  soulArea?.addEventListener('input', () => {
    soulDirty = true;
  });
  soulSave?.addEventListener('click', () => {
    const text = soulArea.value.trim();
    if (!text) return;
    setError('');
    send({ type: 'memory.soul.set', text });
    soulDirty = false;
    lastSoul = text;
    soulSave.textContent = '已保存';
    setTimeout(() => {
      soulSave.textContent = '保存原则';
    }, 1200);
  });
  soulBox?.addEventListener('toggle', () => {
    if (soulBox.open && soulArea && !soulDirty) {
      soulArea.value = state.soul || '';
      lastSoul = state.soul || '';
    }
  });

  render();

  return {
    update(next) {
      state = {
        soul: typeof next?.soul === 'string' ? next.soul : state.soul,
        entries: Array.isArray(next?.entries) ? next.entries : [],
        lastDream: next?.lastDream ?? null,
        pendingDecisions: Number(next?.pendingDecisions || 0),
      };
      render();
    },
    showError(msg) {
      setError(msg);
      pop.classList.add('open');
    },
    open() {
      soulDirty = false;
      pop.classList.add('open');
      render();
    },
    close() {
      pop.classList.remove('open');
    },
    isOpen() {
      return pop.classList.contains('open');
    },
  };
}
