import { esc, attIconHtml } from './render.js';
import { getSlashCommands } from './commands.js';
import { t } from './locale.js';

export function initComposer({ onSend, onShot, onPick, onStop }) {
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const attQueue = document.getElementById('attQueue');
  const btnShot = document.getElementById('btnShot');
  const btnFile = document.getElementById('btnFile');
  const menu = document.getElementById('cmdMenu');
  let attachments = [];
  let busy = false;
  let menuItems = [];
  let menuIndex = 0;
  let menuOpen = false;
  let blurTimer = null;

  function renderQueue() {
    attQueue.innerHTML = attachments
      .map(
        (a, i) =>
          `<span class="att">${attIconHtml(a)}<span>${esc(a.name)}</span><button class="x" type="button" data-i="${i}" title="${esc(t('common.remove'))}">×</button></span>`
      )
      .join('');
    updateSend();
  }

  function updateSend() {
    sendBtn.classList.toggle('stop', busy);
    input.placeholder = busy ? t('composer.placeholderBusy') : t('composer.placeholder');
    if (busy) {
      sendBtn.disabled = false;
      sendBtn.title = t('composer.stop');
    } else {
      sendBtn.disabled = !input.value.trim() && attachments.length === 0;
      sendBtn.title = t('composer.send');
    }
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  function hideMenu() {
    menuOpen = false;
    menuItems = [];
    menuIndex = 0;
    if (!menu) return;
    menu.hidden = true;
    menu.innerHTML = '';
  }

  function renderMenu() {
    if (!menu || !menuItems.length) {
      hideMenu();
      return;
    }
    menuOpen = true;
    menu.hidden = false;
    menu.innerHTML = menuItems
      .map(
        (c, i) =>
          `<button class="cmd-menu-item${i === menuIndex ? ' on' : ''}" type="button" role="option" data-name="${esc(c.name)}"><code>${esc(c.usage)}</code><span class="cmd-menu-desc">${esc(c.desc)}</span></button>`
      )
      .join('');
  }

  function updateMenu(resetIndex = true) {
    clearTimeout(blurTimer);
    const raw = input.value;
    if (!raw.startsWith('/')) {
      hideMenu();
      return;
    }
    const query = raw.slice(1);
    if (/\s/.test(query)) {
      hideMenu();
      return;
    }
    const items = getSlashCommands().filter((c) => c.name.startsWith(query.toLowerCase()));
    if (!items.length) {
      hideMenu();
      return;
    }
    menuItems = items;
    if (resetIndex) menuIndex = 0;
    if (menuIndex >= menuItems.length) menuIndex = menuItems.length - 1;
    renderMenu();
  }

  function applyCompletion(name) {
    const cmd = getSlashCommands().find((c) => c.name === name);
    if (!cmd) return;
    input.value = '/' + cmd.name + (cmd.usage.includes('[') ? ' ' : '');
    hideMenu();
    autoGrow();
    updateSend();
    input.focus();
  }

  function submit(mode) {
    const text = input.value.trim();
    if (!text && attachments.length === 0) return;
    const isSlash = /^\/[a-z][a-z-]*(?:\s|$)/i.test(text);
    const sendMode = busy && !isSlash ? mode || 'steer' : undefined;
    hideMenu();
    const atts = attachments.slice();
    attachments = [];
    renderQueue();
    input.value = '';
    autoGrow();
    updateSend();
    const result = onSend(text, atts, sendMode);
    if (result === false) {
      input.value = text;
      attachments = atts;
      renderQueue();
      autoGrow();
      updateSend();
    }
  }

  input.addEventListener('input', () => {
    autoGrow();
    updateSend();
    updateMenu();
  });
  input.addEventListener('keydown', (e) => {
    if (menuOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        menuIndex = (menuIndex + 1) % menuItems.length;
        renderMenu();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        menuIndex = (menuIndex - 1 + menuItems.length) % menuItems.length;
        renderMenu();
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        if (menuItems[menuIndex]) applyCompletion(menuItems[menuIndex].name);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        const item = menuItems[menuIndex];
        if (item && input.value.trim().toLowerCase() === '/' + item.name) {
          e.preventDefault();
          hideMenu();
          submit();
        } else if (item) {
          e.preventDefault();
          applyCompletion(item.name);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        hideMenu();
        return;
      }
    }
    if (e.key === 'Enter' && e.altKey && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit('queue');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  input.addEventListener('blur', () => {
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (document.activeElement !== input) hideMenu();
    }, 120);
  });
  input.addEventListener('focus', () => clearTimeout(blurTimer));
  menu?.addEventListener('mousedown', (e) => e.preventDefault());
  menu?.addEventListener('click', (e) => {
    const btn = e.target.closest('.cmd-menu-item');
    if (btn) applyCompletion(btn.dataset.name);
  });
  sendBtn.addEventListener('click', () => {
    if (busy) {
      onStop?.();
      return;
    }
    submit();
  });
  attQueue.addEventListener('click', (e) => {
    const b = e.target.closest('.x');
    if (!b) return;
    attachments.splice(Number(b.dataset.i), 1);
    renderQueue();
  });
  btnShot.addEventListener('click', () => onShot?.());
  btnFile.addEventListener('click', () => onPick?.());

  return {
    setBusy(v) {
      busy = Boolean(v);
      updateSend();
    },
    addAttachment(a) {
      attachments.push(a);
      renderQueue();
    },
    addAttachments(list) {
      for (const a of list ?? []) attachments.push(a);
      renderQueue();
    },
    setInput(text) {
      input.value = String(text ?? '');
      autoGrow();
      updateSend();
      input.focus();
    },
    focus() {
      input.focus();
    },
    clear() {
      input.value = '';
      attachments = [];
      hideMenu();
      renderQueue();
      autoGrow();
      updateSend();
    },
    refresh() {
      updateSend();
      if (menuOpen) renderMenu();
    },
    get attachments() {
      return attachments;
    },
  };
}
