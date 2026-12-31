import { t } from './locale.js';

export function initMemory({ send }) {
  const btn = document.getElementById('memoryBtn');
  const pop = document.getElementById('memoryPop');
  const status = document.getElementById('memoryStatus');
  const errBox = document.getElementById('memoryError');
  const soulBox = document.getElementById('memorySoulBox');
  const soulArea = document.getElementById('memorySoul');
  const soulSave = document.getElementById('memorySoulSave');
  const closeBtn = document.getElementById('memoryClose');
  let state = { soul: '', lastDream: null, pendingDecisions: 0 };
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
    const parts = [t('memory.autoDream')];
    const pending = Number(state.pendingDecisions || 0);
    if (pending > 0) parts.push(t('memory.pending', { count: pending }));
    const d = state.lastDream;
    if (d) {
      const changes = [t('memory.added', { count: d.added }), t('memory.updated', { count: d.updated })];
      if (d.unchanged) changes.push(t('memory.unchanged', { count: d.unchanged }));
      if (d.skippedOneOff) changes.push(t('memory.skippedOneOff', { count: d.skippedOneOff }));
      if (d.skippedFull) changes.push(t('memory.skippedFull', { count: d.skippedFull }));
      parts.push(t('memory.lastDream', { time: fmtDreamTime(d.at), changes: changes.join(' · ') }));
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
    soulSave.textContent = t('memory.saved');
    setTimeout(() => {
      soulSave.textContent = t('memory.save');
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
    refresh() {
      if (!soulSave || soulSave.textContent !== t('memory.saved')) {
        if (soulSave) soulSave.textContent = t('memory.save');
      }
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
