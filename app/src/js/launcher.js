export function initLauncher({ onSend, onShot, onFile, onExpand, onClose }) {
  const input = document.getElementById('launcherInput');
  const shot = document.getElementById('launcherShot');
  const file = document.getElementById('launcherFile');
  const expand = document.getElementById('launcherExpand');
  const close = document.getElementById('launcherClose');

  function submit() {
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    onSend?.(text);
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      submit();
    }
  });
  shot?.addEventListener('click', () => onShot?.());
  file?.addEventListener('click', () => onFile?.());
  expand?.addEventListener('click', () => onExpand?.());
  close?.addEventListener('click', () => onClose?.());

  return {
    focus() {
      input.focus();
      input.select();
    },
    clear() {
      input.value = '';
    },
    get value() {
      return input.value;
    },
  };
}
