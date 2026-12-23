const DEFAULT_HOTKEY = 'Alt+Shift+Space';
const DEFAULT_HOTKEYS = {
  toggle: DEFAULT_HOTKEY,
  screenshot: 'Alt+Shift+S',
  file: 'Alt+Shift+F',
  newChat: 'Alt+Shift+N',
  sessions: 'Alt+Shift+L',
};
const ACTION_LABELS = { toggle: '唤起面板', screenshot: '截取屏幕', file: '添加文件', newChat: '新建会话', sessions: '会话列表' };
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
    '默认：面板 ⌥⇧Space · 截屏 ⌥⇧S · 文件 ⌥⇧F · 新会话 ⌥⇧N · 列表 ⌥⇧L。窗口内：⌘N 新会话 · ⌘L 会话列表。Esc 取消录制。';
  let current = { ...DEFAULT_HOTKEYS };
  let recordingAction = null;

  function setHint(text, kind = '') {
    hint.textContent = text;
    hint.className = 'hk-hint' + (kind ? ' ' + kind : '');
  }

  function updateTitles() {
    const shot = document.getElementById('btnShot');
    if (shot) shot.title = `截取屏幕（${formatHotkey(current.screenshot)}）`;
    const file = document.getElementById('btnFile');
    if (file) file.title = `添加文件（${formatHotkey(current.file)}）`;
    const expand = document.getElementById('expandBtn');
    if (expand) {
      const expanded = document.body.dataset.mode === 'expanded';
      expand.title = expanded ? `收起会话列表（${formatHotkey(current.sessions)}）` : `会话列表（${formatHotkey(current.sessions)}）`;
    }
    const newChat = document.getElementById('newChat');
    if (newChat) newChat.title = `新建会话（⌘N / ${formatHotkey(current.newChat)}）`;
    const shortcutHint = document.getElementById('shortcutHint');
    if (shortcutHint) {
      shortcutHint.textContent = `${formatHotkey(current.screenshot)} 截屏 · ${formatHotkey(current.file)} 文件 · ⌘N 新会话 · ⌘L 列表`;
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
        if (recordLabel) recordLabel.textContent = active ? '请按下快捷键…' : '重新录制';
      } else {
        b.textContent = active ? '请按下快捷键…' : '录制';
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
      setHint(res.error || '快捷键不可用', 'error');
      render();
      return false;
    }
    current[action] = accel;
    render();
    setHint(`已保存：${ACTION_LABELS[action]} ${formatHotkey(accel)}`);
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
      setHint('不支持的按键，请换一个', 'warn');
      return;
    }
    if (parsed.mods.length === 0) {
      setHint('至少需要一个修饰键（⌥ / ⌘ / ⌃ / ⇧）', 'warn');
      return;
    }
    const hasStrongMod = parsed.mods.includes('Cmd') || parsed.mods.includes('Ctrl');
    const riskyLetter = /^[A-Z]$/.test(parsed.keyToken) && !hasStrongMod;
    stopRecording(false);
    apply(action, parsed.accelerator).then((ok) => {
      if (ok && riskyLetter) {
        setHint('已保存。注意：仅 ⇧ / ⌥ + 字母 会占用该字母的正常输入，建议搭配 ⌘ 或 ⌃。', 'warn');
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
      setHint(`请按下「${ACTION_LABELS[action]}」的新快捷键组合…按 Esc 取消`);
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
        setHint(String(msg || '恢复默认快捷键失败'), 'error');
        return;
      }
    } else {
      current = { ...DEFAULT_HOTKEYS };
    }
    for (const action of Object.keys(CONFIG_KEYS)) {
      await saveHotkey(action, current[action]);
    }
    render();
    setHint('已恢复默认快捷键');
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
          /* 非 Tauri 或命令不可用 */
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
