import { registerLocale, configureI18n } from './i18n.js';
import en from './locales/en.js';
import zh from './locales/zh.js';

configureI18n({ defaultLocale: 'en', storageKey: 'litebuddy.site.locale' });
registerLocale('en', en, { name: 'English' });
registerLocale('zh', zh, { name: '中文' });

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
