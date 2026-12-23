import { esc } from './render.js';

const SPARK_SMALL =
  '<svg width="10" height="10" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>';

export function clipSummary(text, max = 20) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
}

/** 系统通知简介（≤20 字）：任务标题 + 任务状态 */
export function notificationSummary(msg) {
  const status = msg.kind === 'done' ? '已完成' : msg.kind === 'error' ? '出错' : '需确认';
  const raw = String(msg.taskTitle || msg.sessionTitle || '').replace(/\s+/g, ' ').trim();
  const task =
    raw && !['任务完成', '任务出错', '需要你确认一项高风险操作'].includes(raw)
      ? raw
      : msg.kind === 'approval'
        ? '操作审批'
        : '任务';
  return clipSummary(`${task} · ${status}`, 20);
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

export function createNotifier({ onRespond, onOpenSession, onOpenApproval }) {
  const stack = document.getElementById('toastStack');
  const approvalToasts = new Map();

  function trim() {
    const toasts = [...stack.querySelectorAll('.toast')];
    while (toasts.length > 5) {
      const idx = toasts.findIndex((t) => !t.classList.contains('approve'));
      const victim = toasts.splice(idx >= 0 ? idx : 0, 1)[0];
      victim?.remove();
    }
  }

  function pushToast({ kind = 'done', title, body = '', actions = [], autoDismiss = 0, mainClick = null, key = null, kindText = null }) {
    if (key && approvalToasts.has(key)) return approvalToasts.get(key);
    const node = document.createElement('div');
    node.className = 'toast ' + kind;
    const label = kindText || (kind === 'approve' ? '需要确认' : kind === 'error' ? '出错' : '已完成');
    node.innerHTML = `
      <div class="toast-head">
        <span class="toast-logo">${SPARK_SMALL}</span>
        <span class="toast-app">LiteBuddy</span>
        <span class="toast-kind">${label}</span>
      </div>
      ${kind === 'approve' ? '<button class="toast-x" type="button" title="收起">×</button>' : ''}
      <div class="toast-main">
        <div class="toast-title">${esc(title)}</div>
        ${body ? `<div class="toast-body">${esc(body)}</div>` : ''}
      </div>
      ${
        actions.length
          ? `<div class="toast-actions">${actions
              .map((a, i) => `<button class="pbtn ${a.primary ? 'primary' : ''} ${a.ghost ? 'ghost' : ''}" type="button" data-a="${i}">${esc(a.label)}</button>`)
              .join('')}</div>`
          : ''
      }`;
    stack.append(node);
    trim();

    let closed = false;
    const handle = {
      node,
      key,
      close() {
        if (closed) return;
        closed = true;
        node.classList.add('out');
        setTimeout(() => node.remove(), 260);
        if (key) approvalToasts.delete(key);
      },
    };
    if (key) approvalToasts.set(key, handle);

    if (mainClick) {
      node.querySelector('.toast-main').addEventListener('click', () => {
        mainClick();
        handle.close();
      });
    }
    const xBtn = node.querySelector('.toast-x');
    if (xBtn) xBtn.addEventListener('click', () => handle.close());
    node.querySelectorAll('[data-a]').forEach((b) =>
      b.addEventListener('click', () => {
        const a = actions[Number(b.dataset.a)];
        if (a && a.onClick) a.onClick();
        if (!a || a.close !== false) handle.close();
      })
    );
    if (autoDismiss > 0) {
      setTimeout(() => {
        if (stack.contains(node)) handle.close();
      }, autoDismiss);
    }
    return handle;
  }

  function approvalToast({ approvalId, title, body, sessionId, approvalKind = 'risk' }) {
    if (!approvalId) {
      return pushToast({ kind: 'error', title: title || '需要确认', body, autoDismiss: 10000 });
    }
    const isMemory = approvalKind === 'memory';
    return pushToast({
      kind: 'approve',
      key: approvalId,
      kindText: isMemory ? '长期记忆' : '需要确认',
      title: title || (isMemory ? '需要你确认一条长期记忆' : '需要你确认一项高风险操作'),
      body,
      actions: [
        { label: isMemory ? '同意写入' : '允许执行', primary: true, onClick: () => onRespond(approvalId, 'allow') },
        { label: isMemory ? '忽略' : '拒绝', ghost: true, onClick: () => onRespond(approvalId, 'deny') },
      ],
      mainClick: () => onOpenApproval(approvalId),
    });
  }

  function handleNotify(msg) {
    if (!msg) return;
    // 任务完成、需要审批、出错都发系统通知（简介 ≤20 字），应用内 toast 保留
    systemNotify(msg, notificationSummary(msg));
    if (msg.kind === 'done') {
      pushToast({
        kind: 'done',
        title: msg.title || '任务完成',
        body: msg.body || '',
        autoDismiss: 6000,
        mainClick: () => onOpenSession(msg.sessionId),
      });
    } else if (msg.kind === 'approval') {
      approvalToast({ approvalId: msg.approvalId, title: msg.title, body: msg.body, sessionId: msg.sessionId, approvalKind: msg.approvalKind });
    } else if (msg.kind === 'error') {
      pushToast({
        kind: 'error',
        title: msg.title || '任务出错',
        body: msg.body || '',
        autoDismiss: 10000,
        mainClick: () => onOpenSession(msg.sessionId),
      });
    }
  }

  function resolveApproval(approvalId) {
    const h = approvalToasts.get(approvalId);
    if (h) h.close();
  }

  return { handleNotify, approvalToast, resolveApproval, notificationSummary };
}
