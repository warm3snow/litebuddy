const DEFAULT_HOTKEY = 'Alt+Shift+Space';
const DEFAULT_HOTKEYS = {
  toggle: DEFAULT_HOTKEY,
  screenshot: 'Alt+Shift+S',
  file: 'Alt+Shift+F',
  newChat: 'Alt+Shift+N',
  sessions: 'Alt+Shift+L',
  artifacts: 'Alt+Shift+A',
};
import { t, applyTranslations } from './locale.js';

const ACTION_KEYS = { toggle: 'hotkey.toggle', screenshot: 'hotkey.screenshot', file: 'hotkey.file', newChat: 'hotkey.newChat', sessions: 'hotkey.sessions', artifacts: 'hotkey.artifacts' };
function actionLabel(action) {
  return t(ACTION_KEYS[action] || 'hotkey.toggle');
}
const CONFIG_KEYS = {
  toggle: 'hotkey',
  screenshot: 'screenshotHotkey',
  file: 'fileHotkey',
  newChat: 'newChatHotkey',
  sessions: 'sessionsHotkey',
  artifacts: 'artifactsHotkey',
};

const SYMBOL = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘' };
const KEY_TOKENS = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: 'Minus',
  Equal: 'Equal',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Backquote: 'Backquote',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
};
const KEY_DISPLAY = {
  Space: 'Space',
  Enter: '↩',
  Tab: '⇥',
  Backspace: '⌫',
  Delete: '⌦',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→',
  Minus: '-',
  Equal: '=',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
};

function formatHotkey(accel) {
  return String(accel || DEFAULT_HOTKEY)
    .split('+')
    .map((tok) => {
      const t = tok.trim();
      if (SYMBOL[t]) return SYMBOL[t];
      if (KEY_DISPLAY[t]) return KEY_DISPLAY[t];
      return t;
    })
    .join('');
}

function keyTokenFromCode(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  return KEY_TOKENS[code] ?? null;
}

function isModifierKey(key) {
  return ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(key);
}

function acceleratorFromEvent(e) {
  const keyToken = keyTokenFromCode(e.code);
  if (!keyToken) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Cmd');
  return { mods, keyToken, accelerator: [...mods, keyToken].join('+') };
}

export function initHotkey({ saveHotkey }) {
  const btn = document.getElementById('hotkeyBtn');
  const pop = document.getElementById('hotkeyPop');
  const labels = {
    toggle: document.getElementById('hotkeyLabel'),
    screenshot: document.getElementById('hotkeyScreenshotLabel'),
    file: document.getElementById('hotkeyFileLabel'),
    newChat: document.getElementById('hotkeyNewChatLabel'),
    sessions: document.getElementById('hotkeySessionsLabel'),
    artifacts: document.getElementById('hotkeyArtifactsLabel'),
  };
  const recordBtns = [...pop.querySelectorAll('.hk-rec-btn')];
  const resetBtn = document.getElementById('hotkeyReset');
  const hint = document.getElementById('hotkeyHint');
  const DEFAULT_HINT_HTML = hint.innerHTML;
  let current = { ...DEFAULT_HOTKEYS };
  let recordingAction = null;

  function setHint(text, kind = '') {
    hint.textContent = text;
    hint.className = 'hk-hint' + (kind ? ' ' + kind : '');
  }

  function restoreHint() {
    hint.innerHTML = DEFAULT_HINT_HTML;
    applyTranslations(hint);
    hint.className = 'hk-hint';
  }

  function updateTitles() {
    const shot = document.getElementById('btnShot');
    if (shot) shot.title = t('hotkey.captureTitle', { key: formatHotkey(current.screenshot) });
    const file = document.getElementById('btnFile');
    if (file) file.title = t('hotkey.addFileTitle', { key: formatHotkey(current.file) });
    const expand = document.getElementById('expandBtn');
    if (expand) {
      const expanded = document.body.dataset.mode === 'expanded';
      expand.title = t(expanded ? 'hotkey.hideSessionsTitle' : 'hotkey.showSessionsTitle', { key: formatHotkey(current.sessions) });
    }
    const newChat = document.getElementById('newChat');
    if (newChat) newChat.title = t('hotkey.newChatTitle', { key: formatHotkey(current.newChat) });
    const artifacts = document.getElementById('artifactsBtn');
    if (artifacts) artifacts.title = t('hotkey.artifactsTitle', { key: formatHotkey(current.artifacts) });
  }

  function render() {
    for (const action of Object.keys(labels)) {
      if (labels[action]) labels[action].textContent = formatHotkey(current[action]);
    }
    for (const b of recordBtns) {
      const action = b.dataset.action || 'toggle';
      const active = recordingAction === action;
      b.classList.toggle('recording', active);
      b.textContent = active ? t('hotkey.recording') : t('hotkey.record');
    }
    updateTitles();
  }

  function stopRecording(resetHint = true) {
    recordingAction = null;
    render();
    if (resetHint) restoreHint();
  }

  async function apply(action, accel) {
    const res = await saveHotkey(action, accel);
    if (res && res.ok === false) {
      setHint(res.error || t('hotkey.unavailable'), 'error');
      render();
      return false;
    }
    current[action] = accel;
    render();
    setHint(t('hotkey.saved', { action: actionLabel(action), key: formatHotkey(accel) }));
    return true;
  }

  function onKeyDown(e) {
    if (!recordingAction) return;
    const action = recordingAction;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      stopRecording();
      return;
    }
    if (isModifierKey(e.key)) return;
    const parsed = acceleratorFromEvent(e);
    if (!parsed) {
      setHint(t('hotkey.unsupportedKey'), 'warn');
      return;
    }
    if (parsed.mods.length === 0) {
      setHint(t('hotkey.needModifier'), 'warn');
      return;
    }
    const hasStrongMod = parsed.mods.includes('Cmd') || parsed.mods.includes('Ctrl');
    const riskyLetter = /^[A-Z]$/.test(parsed.keyToken) && !hasStrongMod;
    stopRecording(false);
    apply(action, parsed.accelerator).then((ok) => {
      if (ok && riskyLetter) {
        setHint(t('hotkey.riskyLetter'), 'warn');
      }
    });
  }

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    stopRecording();
    pop.classList.toggle('open');
  });
  for (const b of recordBtns) {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const action = b.dataset.action || 'toggle';
      recordingAction = action;
      render();
      setHint(t('hotkey.pressFor', { action: actionLabel(action) }));
    });
  }
  resetBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    stopRecording(false);
    const tauri = window.__TAURI__;
    if (tauri?.core?.invoke) {
      try {
        const res = await tauri.core.invoke('reset_hotkeys');
        if (res && typeof res === 'object') {
          for (const action of Object.keys(current)) {
            if (typeof res[action] === 'string' && res[action]) current[action] = res[action];
          }
        } else {
          current = { ...DEFAULT_HOTKEYS };
        }
      } catch (err) {
        const msg = err && typeof err === 'object' && 'message' in err ? err.message : err;
        setHint(String(msg || t('hotkey.restoreFailed')), 'error');
        return;
      }
    } else {
      current = { ...DEFAULT_HOTKEYS };
    }
    for (const action of Object.keys(CONFIG_KEYS)) {
      await saveHotkey(action, current[action]);
    }
    render();
    setHint(t('hotkey.restored'));
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.hotkey-pop') && !e.target.closest('#hotkeyBtn')) {
      if (recordingAction) stopRecording();
      pop.classList.remove('open');
    }
  });
  window.addEventListener('keydown', onKeyDown, true);
  render();

  return {
    get current() {
      return current;
    },
    get recording() {
      return Boolean(recordingAction);
    },
    close() {
      if (recordingAction) stopRecording();
      pop.classList.remove('open');
    },
    refreshTitles() {
      updateTitles();
    },
    refresh() {
      render();
      if (!recordingAction) restoreHint();
    },
    async syncFromConfig(cfg) {
      const tauri = window.__TAURI__;
      if (tauri?.core?.invoke) {
        try {
          const map = await tauri.core.invoke('get_hotkeys');
          if (map && typeof map === 'object') {
            let any = false;
            for (const action of Object.keys(current)) {
              if (typeof map[action] === 'string' && map[action]) {
                current[action] = map[action];
                any = true;
              }
            }
            if (any) {
              render();
              return;
            }
          }
        } catch {
          /* Not running under Tauri or command unavailable */
        }
      }
      if (cfg) {
        for (const action of Object.keys(CONFIG_KEYS)) {
          const value = cfg[CONFIG_KEYS[action]];
          if (typeof value === 'string' && value.trim()) current[action] = value.trim();
        }
        render();
      }
    },
  };
}
