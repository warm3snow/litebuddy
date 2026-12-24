import { esc, attIconHtml } from './render.js';

export function initComposer({ onSend, onShot, onPick }) {
  const input = document.getElementById('input');
  const sendBtn = document.getElementById('sendBtn');
  const attQueue = document.getElementById('attQueue');
  const btnShot = document.getElementById('btnShot');
  const btnFile = document.getElementById('btnFile');
  let attachments = [];
  let busy = false;

  function renderQueue() {
    attQueue.innerHTML = attachments
      .map(
        (a, i) =>
          `<span class="att">${attIconHtml(a)}<span>${esc(a.name)}</span><button class="x" type="button" data-i="${i}" title="Remove">×</button></span>`
      )
      .join('');
    updateSend();
  }

  function updateSend() {
    sendBtn.disabled = busy || (!input.value.trim() && attachments.length === 0);
  }

  function autoGrow() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
  }

  function submit() {
    if (busy) return;
    const text = input.value.trim();
    if (!text && attachments.length === 0) return;
    const atts = attachments.slice();
    attachments = [];
    renderQueue();
    input.value = '';
    autoGrow();
    onSend(text, atts);
  }

  input.addEventListener('input', () => {
    autoGrow();
    updateSend();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  sendBtn.addEventListener('click', submit);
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
      renderQueue();
      autoGrow();
    },
    get attachments() {
      return attachments;
    },
  };
}
