import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../src/config';

describe('config language', () => {
  test('defaults to English and persists Chinese', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-config-'));
    const file = join(dir, 'config.json');
    try {
      expect(loadConfig(file).language).toBe('en');
      saveConfig({ language: 'zh' }, file);
      expect(loadConfig(file).language).toBe('zh');
      saveConfig({ language: 'fr' as never }, file);
      expect(loadConfig(file).language).toBe('en');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
