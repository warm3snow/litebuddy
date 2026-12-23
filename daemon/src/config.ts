import type { Appearance, Config } from './protocol';
import { paths } from './paths';
import { readJson, writeJsonAtomic } from './store';

export const DEFAULT_HOTKEY = 'Alt+Shift+Space';

export const DEFAULT_CONFIG: Config = {
  appearance: 'system',
  defaultProvider: 'codebuddy',
  hotkey: DEFAULT_HOTKEY,
};

const APPEARANCES: Appearance[] = ['system', 'light', 'dark'];

function normalizeAppearance(value: unknown): Appearance {
  return APPEARANCES.includes(value as Appearance) ? (value as Appearance) : 'system';
}

export function loadConfig(file: string = paths.configFile()): Config {
  const raw = readJson<Partial<Config>>(file) ?? {};
  const hotkey = typeof raw.hotkey === 'string' && raw.hotkey.trim() ? raw.hotkey.trim() : DEFAULT_HOTKEY;
  const cfg: Config = {
    ...DEFAULT_CONFIG,
    ...raw,
    appearance: normalizeAppearance(raw.appearance),
    defaultProvider: raw.defaultProvider || DEFAULT_CONFIG.defaultProvider,
    hotkey,
  };
  return cfg;
}

export function saveConfig(patch: Partial<Config>, file: string = paths.configFile()): Config {
  const cur = loadConfig(file);
  const next: Config = { ...cur };
  if (patch.appearance !== undefined) next.appearance = normalizeAppearance(patch.appearance);
  if (patch.defaultProvider) next.defaultProvider = patch.defaultProvider;
  if (patch.providers) next.providers = patch.providers;
  if (patch.hotkey && patch.hotkey.trim()) next.hotkey = patch.hotkey.trim();
  writeJsonAtomic(file, next);
  return next;
}
