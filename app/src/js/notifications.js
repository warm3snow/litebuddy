import { esc } from './render.js';

const SPARK_SMALL =
  '<svg width="10" height="10" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>';

function clipSummary(text, max = 20) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

/** Short system notification summary (<=20 chars): status + task title */
function notificationSummary(msg) {
  const status = msg.kind === 'done' ? 'Done' : msg.kind === 'error' ? 'Error' : 'Confirm';
  const raw = String(msg.taskTitle || msg.sessionTitle || '').replace(/\s+/g, ' ').trim();
  const task =
    raw && !['Task complete', 'Task failed', 'High-risk action needs your confirmation'].includes(raw)
      ? raw
      : msg.kind === 'approval'
        ? 'approval'
        : 'task';
  return clipSummary(`${status}: ${task}`, 20);
}

function systemNotify(msg, summary) {
  try {
    const tauri = window.__TAURI__;
    if (tauri?.core?.invoke) {
      tauri.core
        .invoke('notify_system', {
          payload: {
            title: summary,
            body: '',
            kind: msg.kind || '',
            sessionId: msg.sessionId || '',
            approvalId: msg.approvalId || '',
          },
        })
        .catch(() => {});
      return;
    }
    if (typeof tauri?.notification?.sendNotification === 'function') {
      tauri.notification.sendNotification({ title: summary, body: '' });
    }
  } catch {
    /* system notification is best-effort */
  }
}

export function createNotifier({ onOpenSession, onOpenArtifacts }) {
  const stack = document.getElementById('toastStack');

  function trim() {
    const toasts = [...stack.querySelectorAll('.toast')];
    while (toasts.length > 5) {
      const victim = toasts.shift();
      victim?.remove();
    }
  }

  function pushToast({ kind = 'done', title, body = '', autoDismiss = 0, mainClick = null, action = null }) {
    const node = document.createElement('div');
    node.className = 'toast ' + kind;
    const label = kind === 'error' ? 'Error' : kind === 'info' ? 'Update' : 'Done';
    node.innerHTML = `
      <div class="toast-head">
        <span class="toast-logo">${SPARK_SMALL}</span>
        <span class="toast-app">LiteBuddy</span>
        <span class="toast-kind">${label}</span>
      </div>
      <div class="toast-main">
        <div class="toast-title">${esc(title)}</div>
        ${body ? `<div class="toast-body">${esc(body)}</div>` : ''}
      </div>
      ${action ? `<button class="toast-action" type="button">${esc(action.label)}</button>` : ''}`;
    stack.append(node);
    trim();

    let closed = false;
    const handle = {
      node,
      close() {
        if (closed) return;
        closed = true;
        node.classList.add('out');
        setTimeout(() => node.remove(), 260);
      },
    };
    if (mainClick) {
      node.querySelector('.toast-main').addEventListener('click', () => {
        mainClick();
        handle.close();
      });
    }
    if (action) {
      node.querySelector('.toast-action')?.addEventListener('click', (e) => {
        e.stopPropagation();
        action.onClick?.();
        handle.close();
      });
    }
    if (autoDismiss > 0) {
      setTimeout(() => {
        if (stack.contains(node)) handle.close();
      }, autoDismiss);
    }
    return handle;
  }

  function handleNotify(msg) {
    if (!msg) return;
    // Task complete, approval needed, and errors all send a system notification (<=20 chars).
    // Approvals use the in-chat confirmation card as the single confirmation UI, so no duplicate top-right toast.
    systemNotify(msg, notificationSummary(msg));
    if (msg.kind === 'done') {
      const artifactCount = Number(msg.artifactCount) || 0;
      pushToast({
        kind: 'done',
        title: msg.title || 'Task complete',
        body: msg.body || '',
        autoDismiss: 6000,
        mainClick: () => onOpenSession(msg.sessionId),
        action:
          artifactCount > 0 && msg.sessionId
            ? { label: `View artifacts (${artifactCount})`, onClick: () => onOpenArtifacts?.(msg.sessionId) }
            : null,
      });
    } else if (msg.kind === 'error') {
      pushToast({
        kind: 'error',
        title: msg.title || 'Task failed',
        body: msg.body || '',
        autoDismiss: 10000,
        mainClick: () => onOpenSession(msg.sessionId),
      });
    }
  }

  return { handleNotify, pushToast };
}
