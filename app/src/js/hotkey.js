const DEFAULT_HOTKEY = 'Alt+Shift+Space';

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
  const label = document.getElementById('hotkeyLabel');
  const currentBox = pop.querySelector('.hk-current');
  const recordBtn = document.getElementById('hotkeyRecord');
  const recordLabel = document.getElementById('hotkeyRecordLabel');
  const resetBtn = document.getElementById('hotkeyReset');
  const hint = document.getElementById('hotkeyHint');
  const DEFAULT_HINT = '默认 ⌥⇧Space；录制时按下「⌥ / ⌘ / ⌃ / ⇧ + 其他键」。Esc 取消。';
  let current = DEFAULT_HOTKEY;
  let recording = false;

  function setHint(text, kind = '') {
    hint.textContent = text;
    hint.className = 'hk-hint' + (kind ? ' ' + kind : '');
  }

  function render() {
    label.textContent = formatHotkey(current);
    recordLabel.textContent = recording ? '请按下快捷键…' : '重新录制';
    currentBox.classList.toggle('recording', recording);
  }

  function stopRecording(resetHint = true) {
    recording = false;
    render();
    if (resetHint) setHint(DEFAULT_HINT);
  }

  async function apply(accel) {
    const res = await saveHotkey(accel);
    if (res && res.ok === false) {
      setHint(res.error || '快捷键不可用', 'error');
      render();
      return false;
    }
    current = accel;
    render();
    setHint(`已保存：${formatHotkey(accel)}（在桌面应用中全局生效）`);
    return true;
  }

  function onKeyDown(e) {
    if (!recording) return;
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
    apply(parsed.accelerator).then((ok) => {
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
  recordBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    recording = true;
    render();
    setHint('请按下新的快捷键组合…按 Esc 取消');
  });
  resetBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    stopRecording();
    await apply(DEFAULT_HOTKEY);
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.hotkey-pop') && !e.target.closest('#hotkeyBtn')) {
      if (recording) stopRecording();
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
      return recording;
    },
    close() {
      if (recording) stopRecording();
      pop.classList.remove('open');
    },
    setCurrent(accel) {
      if (accel) {
        current = accel;
        render();
      }
    },
    async syncFromConfig(cfg) {
      const tauri = window.__TAURI__;
      if (tauri?.core?.invoke) {
        try {
          const actual = await tauri.core.invoke('get_hotkey');
          if (actual) {
            current = actual;
            render();
            return;
          }
        } catch {
          /* 非 Tauri 或命令不可用 */
        }
      }
      if (cfg && typeof cfg.hotkey === 'string' && cfg.hotkey.trim()) {
        current = cfg.hotkey.trim();
        render();
      }
    },
  };
}
