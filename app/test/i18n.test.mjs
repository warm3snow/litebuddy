import { describe, expect, test } from 'bun:test';
import { t, setLocale, getLocale, availableLocales, initI18n } from '../src/js/locale.js';

describe('i18n core', () => {
  test('registers English and Chinese with English as default', () => {
    initI18n('en');
    expect(getLocale()).toBe('en');
    expect(availableLocales().map((l) => l.code)).toEqual(['en', 'zh']);
    expect(t('sidebar.newChat')).toBe('New chat');
  });

  test('switches locale and interpolates parameters', () => {
    setLocale('zh');
    expect(getLocale()).toBe('zh');
    expect(t('chat.queueFull', { max: 5 })).toContain('5');
    expect(t('sidebar.newChat')).toBe('新建对话');
  });

  test('falls back to English for missing keys and returns the key when unknown', () => {
    setLocale('en');
    expect(t('does.not.exist')).toBe('does.not.exist');
    setLocale('zh');
    expect(t('meta.unknown.key')).toBe('meta.unknown.key');
    setLocale('en');
  });
});
