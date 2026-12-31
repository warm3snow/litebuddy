import { esc } from './render.js';
import { t } from './locale.js';

const SPARK_SMALL =
  '<svg width="10" height="10" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>';

function clipSummary(text, max = 20) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

/** Short system notification summary (<=20 chars): status + task title */
function notificationSummary(msg) {
  const status = t(msg.kind === 'done' ? 'notifications.done' : msg.kind === 'error' ? 'notifications.error' : 'notifications.confirm');
  const raw = String(msg.taskTitle || msg.sessionTitle || '').replace(/\s+/g, ' ').trim();
  const generic = [
    'Task complete',
    'Task failed',
    'High-risk action needs your confirmation',
    t('notifications.taskComplete'),
    t('notifications.taskFailed'),
    t('notifications.defaultApproval'),
  ];
  const task = raw && !generic.includes(raw) ? raw : msg.kind === 'approval' ? t('notifications.approval') : t('notifications.task');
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

function localizeTitle(title) {
  if (title === 'Task complete') return t('notifications.taskComplete');
  if (title === 'Task failed') return t('notifications.taskFailed');
  if (title === 'High-risk action needs your confirmation') return t('notifications.defaultApproval');
  return title || '';
}

function localizeBody(body) {
  const text = String(body || '');
  const steps = /^Completed (\d+) steps$/.exec(text);
  if (steps) return t('notifications.completedSteps', { count: steps[1] });
  if (text === 'Run failed') return t('trace.runFailed');
  return text;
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
    const label = t(kind === 'error' ? 'notifications.error' : kind === 'info' ? 'notifications.update' : 'notifications.done');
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
        title: localizeTitle(msg.title) || t('notifications.taskComplete'),
        body: localizeBody(msg.body) || '',
        autoDismiss: 6000,
        mainClick: () => onOpenSession(msg.sessionId),
        action:
          artifactCount > 0 && msg.sessionId
            ? { label: t('notifications.viewArtifacts', { count: artifactCount }), onClick: () => onOpenArtifacts?.(msg.sessionId) }
            : null,
      });
    } else if (msg.kind === 'error') {
      pushToast({
        kind: 'error',
        title: localizeTitle(msg.title) || t('notifications.taskFailed'),
        body: localizeBody(msg.body) || '',
        autoDismiss: 10000,
        mainClick: () => onOpenSession(msg.sessionId),
      });
    }
  }

  return { handleNotify, pushToast };
}
