const CHECK_TITLE = 'Check for updates';

function errorMessage(err) {
  if (err && typeof err === 'object' && 'message' in err) return String(err.message || '');
  return String(err || '');
}

export function initUpdate({ send, toast }) {
  const btn = document.getElementById('updateBtn');
  const statusEl = document.getElementById('updateStatus');
  const progressEl = document.getElementById('updateProgress');
  const barEl = document.getElementById('updateBar');

  let state = { status: 'idle', currentVersion: '' };
  let installing = false;
  let restarting = false;
  let installToast = null;

  function versionLabel(version) {
    return version ? `v${version}` : '';
  }

  function progressValue() {
    const value = Number(state.progress);
    return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  }

  function showToast(options) {
    try {
      return toast?.(options) || null;
    } catch {
      return null;
    }
  }

  function render() {
    if (!btn || !statusEl || !progressEl || !barEl) return;
    const phase = installing ? 'installing' : state.status || 'idle';
    const percent = progressValue();
    const latest = versionLabel(state.latestVersion);

    let text = '';
    let showProgress = false;
    let busy = false;
    let title = CHECK_TITLE;

    if (phase === 'checking') {
      busy = true;
      title = 'Checking for updates…';
    } else if (phase === 'downloading') {
      showProgress = true;
      busy = true;
      text = state.total ? `Downloading ${latest} · ${percent}%` : `Downloading ${latest}…`;
      title = `Downloading LiteBuddy ${latest}`;
    } else if (phase === 'installing') {
      showProgress = true;
      busy = true;
      text = restarting ? `Restarting ${latest}…` : `Installing ${latest}…`;
      title = `Installing LiteBuddy ${latest}`;
    }

    statusEl.hidden = !text;
    statusEl.textContent = text;
    statusEl.title = text;
    progressEl.hidden = !showProgress;
    progressEl.setAttribute('aria-valuenow', String(percent));
    barEl.style.width = `${showProgress ? percent : 0}%`;
    btn.disabled = busy || phase === 'ready';
    btn.classList.toggle('busy', busy);
    btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function failInstall(message) {
    installing = false;
    restarting = false;
    installToast?.close?.();
    installToast = null;
    state = { ...state, status: 'error', error: message };
    render();
    showToast({ kind: 'error', title: 'Update failed', body: message, autoDismiss: 12000 });
  }

  async function startInstall() {
    if (installing) return;
    if (!state.assetPath || !state.latestVersion) {
      failInstall('Downloaded update package is missing');
      return;
    }
    const tauri = window.__TAURI__;
    if (!tauri?.core?.invoke) {
      failInstall('Automatic install is only available in the LiteBuddy desktop app');
      return;
    }
    const label = versionLabel(state.latestVersion);
    installing = true;
    restarting = false;
    render();
    installToast = showToast({
      kind: 'info',
      title: `Installing LiteBuddy ${label}`,
      body: 'LiteBuddy will restart automatically when installation finishes.',
      autoDismiss: 0,
    });
    try {
      await tauri.core.invoke('install_update', { path: state.assetPath, version: state.latestVersion });
      restarting = true;
      render();
    } catch (err) {
      failInstall(errorMessage(err) || 'Installation failed');
    }
  }

  function handleState(msg) {
    if (!msg) return;
    const { type: _type, ...next } = msg;
    const prevStatus = state.status;
    const prevError = state.error;
    state = next;

    if (next.status === 'ready') {
      render();
      void startInstall();
      return;
    }
    if (next.status === 'up_to_date' && prevStatus !== 'up_to_date') {
      const label = next.currentVersion ? `v${next.currentVersion}` : 'the latest version';
      showToast({
        kind: 'info',
        title: 'LiteBuddy is up to date',
        body: `You are already on ${label}.`,
        autoDismiss: 5000,
      });
    } else if (next.status === 'downloading' && prevStatus !== 'downloading') {
      showToast({
        kind: 'info',
        title: 'Update available',
        body: `Downloading LiteBuddy ${versionLabel(next.latestVersion)}…`,
        autoDismiss: 4000,
      });
    } else if (next.status === 'error' && (prevStatus !== 'error' || prevError !== next.error)) {
      showToast({
        kind: 'error',
        title: 'Update failed',
        body: next.error || 'Could not check for updates.',
        autoDismiss: 12000,
      });
    }
    render();
  }

  btn?.addEventListener('click', () => {
    if (btn.disabled) return;
    state = { status: 'checking', currentVersion: state.currentVersion || '' };
    render();
    send?.({ type: 'update.check' });
  });

  render();
  return { handleState };
}
