import { registerLocale } from './i18n.js';
import en from './locales/en.js';
import zh from './locales/zh.js';

registerLocale('en', en, { name: 'English' });
registerLocale('zh', zh, { name: '简体中文' });

export {
  t,
  initI18n,
  setLocale,
  getLocale,
  getDefaultLocale,
  availableLocales,
  onLocaleChange,
  applyTranslations,
  normalizeLocale,
} from './i18n.js';
