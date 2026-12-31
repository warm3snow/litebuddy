import { initI18n, setLocale, getLocale, onLocaleChange, t, applyTranslations } from './locale.js';

const qs = new URLSearchParams(location.search);
const preferred = qs.get('lang') || '';
initI18n(preferred || undefined);

function updateMeta() {
  document.title = t('meta.title');
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute('content', t('meta.description'));
  document.documentElement.lang = getLocale() === 'zh' ? 'zh-CN' : 'en';
}

function syncSwitcher() {
  const lang = getLocale();
  document.querySelectorAll('[data-lang]').forEach((btn) => {
    const on = btn.dataset.lang === lang;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function refresh() {
  applyTranslations();
  updateMeta();
  syncSwitcher();
}

document.querySelectorAll('[data-lang]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const lang = btn.dataset.lang;
    if (!lang) return;
    setLocale(lang);
    if (qs.get('lang')) {
      qs.set('lang', lang);
      const next = `${location.pathname}${qs.toString() ? `?${qs}` : ''}${location.hash}`;
      history.replaceState(null, '', next);
    }
  });
});

onLocaleChange(refresh);
refresh();
