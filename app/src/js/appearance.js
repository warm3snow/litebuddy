const LABELS = { system: 'System', light: 'Light', dark: 'Dark' };

export function initAppearance({ saveConfig }) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let mode = 'system';
  const btn = document.getElementById('appearanceBtn');
  const pop = document.getElementById('appearancePop');

  function resolved() {
    return mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
  }

  function apply() {
    const theme = resolved();
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    const label = LABELS[mode] ?? LABELS.system;
    btn.title = `Appearance: ${label}`;
    btn.setAttribute('aria-label', `Appearance: ${label}`);
    pop.querySelectorAll('.ap-item').forEach((b) => {
      const on = b.dataset.mode === mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    try {
      const win = window.__TAURI__?.window?.getCurrentWindow?.();
      const p = win?.setTheme?.(mode === 'system' ? null : mode);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch {
      /* not running under Tauri */
    }
  }

  function setMode(next, persist = true) {
    if (!['system', 'light', 'dark'].includes(next)) return;
    mode = next;
    apply();
    if (persist) saveConfig({ appearance: next });
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    pop.classList.toggle('open');
  });
  pop.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('.ap-item');
    if (!b) return;
    setMode(b.dataset.mode);
    pop.classList.remove('open');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.appearance-pop') && !e.target.closest('#appearanceBtn')) pop.classList.remove('open');
  });
  media.addEventListener('change', () => {
    if (mode === 'system') apply();
  });

  apply();

  return {
    setMode,
    syncFromConfig(cfg) {
      const next = cfg?.appearance;
      if (next && ['system', 'light', 'dark'].includes(next) && next !== mode) {
        mode = next;
        apply();
      }
    },
    get mode() {
      return mode;
    },
    close() {
      pop.classList.remove('open');
    },
  };
}
