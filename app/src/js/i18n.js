/**
 * Generic i18n core: locale registry, fallback lookup, interpolation,
 * persistence and DOM binding for [data-i18n] / [data-i18n-html] /
 * [data-i18n-title] / [data-i18n-placeholder] / [data-i18n-aria-label].
 *
 * Extend by registering another dictionary with registerLocale(code, messages, { name })
 * and (optionally) adding a switcher button with data-lang="<code>".
 */
let STORAGE_KEY = 'litebuddy.locale';

const dictionaries = new Map();
const names = new Map();
const listeners = new Set();
let current = 'en';
let fallback = 'en';

export function configureI18n(options = {}) {
  if (options.defaultLocale) fallback = options.defaultLocale;
  if (options.storageKey) STORAGE_KEY = options.storageKey;
}

export function registerLocale(code, messages, { name } = {}) {
  dictionaries.set(code, messages || {});
  if (name) names.set(code, name);
}

export function localeName(code) {
  return names.get(code) || code;
}

export function availableLocales() {
  return [...dictionaries.keys()].map((code) => ({ code, name: localeName(code) }));
}

export function normalizeLocale(code) {
  const raw = String(code || '').trim().toLowerCase();
  if (!raw) return fallback;
  if (dictionaries.has(raw)) return raw;
  if (raw.startsWith('zh')) return dictionaries.has('zh') ? 'zh' : fallback;
  if (raw.startsWith('en')) return dictionaries.has('en') ? 'en' : fallback;
  return fallback;
}

export function getLocale() {
  return current;
}

export function getDefaultLocale() {
  return fallback;
}

function interpolate(raw, params) {
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (match, key) => (key in params ? String(params[key]) : match));
}

function lookup(locale, key) {
  const dict = dictionaries.get(locale);
  if (!dict) return undefined;
  const value = dict[key];
  return typeof value === 'string' ? value : undefined;
}

export function t(key, params) {
  const raw = lookup(current, key) ?? lookup(fallback, key) ?? key;
  return interpolate(raw, params);
}

function htmlLang(code) {
  return code === 'zh' ? 'zh-CN' : code;
}

export function applyTranslations(root = typeof document !== 'undefined' ? document : null) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
  root.querySelectorAll('[data-i18n-alt]').forEach((el) => {
    el.setAttribute('alt', t(el.dataset.i18nAlt));
  });
  if (typeof document !== 'undefined') document.documentElement.lang = htmlLang(current);
}

export function setLocale(code, { persist = true, notify = true } = {}) {
  const next = normalizeLocale(code);
  if (!dictionaries.has(next)) return current;
  const changed = next !== current;
  current = next;
  if (persist) {
    try {
      localStorage.setItem(STORAGE_KEY, current);
    } catch {
      /* storage may be unavailable */
    }
  }
  if (typeof document !== 'undefined') document.documentElement.lang = htmlLang(current);
  if (changed && notify) {
    applyTranslations();
    for (const fn of listeners) {
      try {
        fn(current);
      } catch (err) {
        console.error('[litebuddy] locale listener error', err);
      }
    }
  }
  return current;
}

/** Resolve the initial locale from an explicit value, stored preference, or browser language. */
export function initI18n(preferred) {
  let initial = preferred;
  if (!initial) {
    try {
      initial = localStorage.getItem(STORAGE_KEY) || '';
    } catch {
      initial = '';
    }
  }
  current = normalizeLocale(initial);
  if (typeof document !== 'undefined') document.documentElement.lang = htmlLang(current);
  applyTranslations();
  return current;
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
