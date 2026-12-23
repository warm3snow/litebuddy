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
  const errBox = document.getElementById('memoryError');
  const catSelect = document.getElementById('memoryCategory');
  const textInput = document.getElementById('memoryText');
  const addBtn = document.getElementById('memoryAddBtn');
  const soulBox = document.getElementById('memorySoulBox');
  const soulArea = document.getElementById('memorySoul');
  const soulSave = document.getElementById('memorySoulSave');
  const closeBtn = document.getElementById('memoryClose');
  let state = { soul: '', entries: [] };
  let soulDirty = false;
  let lastSoul = '';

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
    const entries = Array.isArray(state.entries) ? state.entries : [];
    if (count) {
      count.textContent = String(entries.length);
      count.hidden = entries.length === 0;
    }
    if (list) {
      if (!entries.length) {
        list.innerHTML = '<div class="mp-empty">还没有长期记忆。对 LiteBuddy 说「记住…」，或在这里手动添加。</div>';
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

  function add() {
    const text = textInput.value.trim();
    if (!text) return;
    setError('');
    send({ type: 'memory.add', category: catSelect.value, text });
    textInput.value = '';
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
      setTimeout(() => textInput.focus(), 20);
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
  addBtn.addEventListener('click', add);
  textInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      add();
    }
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
