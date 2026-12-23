const DEFAULT_HOTKEY = 'Alt+Shift+Space';
const DEFAULT_HOTKEYS = {
  toggle: DEFAULT_HOTKEY,
  screenshot: 'Alt+Shift+S',
  file: 'Alt+Shift+F',
  newChat: 'Alt+Shift+N',
  sessions: 'Alt+Shift+L',
};
const ACTION_LABELS = { toggle: 'Toggle panel', screenshot: 'Capture screen', file: 'Add file', newChat: 'New chat', sessions: 'Session list' };
const CONFIG_KEYS = {
  toggle: 'hotkey',
  screenshot: 'screenshotHotkey',
  file: 'fileHotkey',
  newChat: 'newChatHotkey',
  sessions: 'sessionsHotkey',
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

export function formatHotkey(accel) {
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
  };
  const recordBtns = [...pop.querySelectorAll('.hk-rec-btn')];
  const recordLabel = document.getElementById('hotkeyRecordLabel');
  const resetBtn = document.getElementById('hotkeyReset');
  const hint = document.getElementById('hotkeyHint');
  const DEFAULT_HINT =
    'Defaults: panel ⌥⇧Space · screenshot ⌥⇧S · file ⌥⇧F · new chat ⌥⇧N · sessions ⌥⇧L. In window: ⌘N new chat · ⌘L session list. Esc cancels recording.';
  let current = { ...DEFAULT_HOTKEYS };
  let recordingAction = null;

  function setHint(text, kind = '') {
    hint.textContent = text;
    hint.className = 'hk-hint' + (kind ? ' ' + kind : '');
  }

  function updateTitles() {
    const shot = document.getElementById('btnShot');
    if (shot) shot.title = `Capture screen (${formatHotkey(current.screenshot)})`;
    const file = document.getElementById('btnFile');
    if (file) file.title = `Add file (${formatHotkey(current.file)})`;
    const expand = document.getElementById('expandBtn');
    if (expand) {
      const expanded = document.body.dataset.mode === 'expanded';
      expand.title = expanded ? `Collapse session list (${formatHotkey(current.sessions)})` : `Session list (${formatHotkey(current.sessions)})`;
    }
    const newChat = document.getElementById('newChat');
    if (newChat) newChat.title = `New chat (⌘N / ${formatHotkey(current.newChat)})`;
    const shortcutHint = document.getElementById('shortcutHint');
    if (shortcutHint) {
      shortcutHint.textContent = `${formatHotkey(current.screenshot)} screenshot · ${formatHotkey(current.file)} file · ⌘N new chat · ⌘L list`;
    }
  }

  function render() {
    for (const action of Object.keys(labels)) {
      if (labels[action]) labels[action].textContent = formatHotkey(current[action]);
    }
    for (const b of recordBtns) {
      const action = b.dataset.action || 'toggle';
      const active = recordingAction === action;
      b.classList.toggle('recording', active);
      if (action === 'toggle') {
        if (recordLabel) recordLabel.textContent = active ? 'Press shortcut…' : 'Record again';
      } else {
        b.textContent = active ? 'Press shortcut…' : 'Record';
      }
    }
    updateTitles();
  }

  function stopRecording(resetHint = true) {
    recordingAction = null;
    render();
    if (resetHint) setHint(DEFAULT_HINT);
  }

  async function apply(action, accel) {
    const res = await saveHotkey(action, accel);
    if (res && res.ok === false) {
      setHint(res.error || 'Shortcut unavailable', 'error');
      render();
      return false;
    }
    current[action] = accel;
    render();
    setHint(`Saved: ${ACTION_LABELS[action]} ${formatHotkey(accel)}`);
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
      setHint('Unsupported key; please try another', 'warn');
      return;
    }
    if (parsed.mods.length === 0) {
      setHint('At least one modifier key is required (⌥ / ⌘ / ⌃ / ⇧)', 'warn');
      return;
    }
    const hasStrongMod = parsed.mods.includes('Cmd') || parsed.mods.includes('Ctrl');
    const riskyLetter = /^[A-Z]$/.test(parsed.keyToken) && !hasStrongMod;
    stopRecording(false);
    apply(action, parsed.accelerator).then((ok) => {
      if (ok && riskyLetter) {
        setHint('Saved. Note: ⇧ / ⌥ + letter captures normal typing of that letter; combine with ⌘ or ⌃ instead.', 'warn');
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
      setHint(`Press the new shortcut for "${ACTION_LABELS[action]}"… Esc to cancel`);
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
        setHint(String(msg || 'Failed to restore default shortcuts'), 'error');
        return;
      }
    } else {
      current = { ...DEFAULT_HOTKEYS };
    }
    for (const action of Object.keys(CONFIG_KEYS)) {
      await saveHotkey(action, current[action]);
    }
    render();
    setHint('Restored default shortcuts');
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
