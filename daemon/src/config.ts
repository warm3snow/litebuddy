import { statSync } from 'node:fs';
import type { Appearance, Config, Language } from './protocol';
import { paths } from './paths';
import { readJson, writeJsonAtomic } from './store';

const DEFAULT_HOTKEY = 'Alt+Shift+Space';
const DEFAULT_SCREENSHOT_HOTKEY = 'Alt+Shift+S';
const DEFAULT_FILE_HOTKEY = 'Alt+Shift+F';
const DEFAULT_NEW_CHAT_HOTKEY = 'Alt+Shift+N';
const DEFAULT_SESSIONS_HOTKEY = 'Alt+Shift+L';
const DEFAULT_ARTIFACTS_HOTKEY = 'Alt+Shift+A';

export const DEFAULT_CONFIG: Config = {
  appearance: 'system',
  language: 'en',
  defaultProvider: 'codebuddy',
  trace: false,
  hotkey: DEFAULT_HOTKEY,
  screenshotHotkey: DEFAULT_SCREENSHOT_HOTKEY,
  fileHotkey: DEFAULT_FILE_HOTKEY,
  newChatHotkey: DEFAULT_NEW_CHAT_HOTKEY,
  sessionsHotkey: DEFAULT_SESSIONS_HOTKEY,
  artifactsHotkey: DEFAULT_ARTIFACTS_HOTKEY,
};

const APPEARANCES: Appearance[] = ['system', 'light', 'dark'];
const LANGUAGES: Language[] = ['en', 'zh'];

function normalizeAppearance(value: unknown): Appearance {
  return APPEARANCES.includes(value as Appearance) ? (value as Appearance) : 'system';
}

function normalizeLanguage(value: unknown): Language {
  return LANGUAGES.includes(value as Language) ? (value as Language) : 'en';
}

const configCache = new Map<string, { sig: string; value: Config }>();

function fileSignature(file: string): string {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return 'missing';
  }
}

export function loadConfig(file: string = paths.configFile()): Config {
  const sig = fileSignature(file);
  const cached = configCache.get(file);
  if (cached && cached.sig === sig) return { ...cached.value };
  const raw = readJson<Partial<Config>>(file) ?? {};
  const hotkey = typeof raw.hotkey === 'string' && raw.hotkey.trim() ? raw.hotkey.trim() : DEFAULT_HOTKEY;
  const screenshotHotkey =
    typeof raw.screenshotHotkey === 'string' && raw.screenshotHotkey.trim() ? raw.screenshotHotkey.trim() : DEFAULT_SCREENSHOT_HOTKEY;
  const fileHotkey = typeof raw.fileHotkey === 'string' && raw.fileHotkey.trim() ? raw.fileHotkey.trim() : DEFAULT_FILE_HOTKEY;
  const newChatHotkey =
    typeof raw.newChatHotkey === 'string' && raw.newChatHotkey.trim() ? raw.newChatHotkey.trim() : DEFAULT_NEW_CHAT_HOTKEY;
  const sessionsHotkey =
    typeof raw.sessionsHotkey === 'string' && raw.sessionsHotkey.trim() ? raw.sessionsHotkey.trim() : DEFAULT_SESSIONS_HOTKEY;
  const artifactsHotkey =
    typeof raw.artifactsHotkey === 'string' && raw.artifactsHotkey.trim() ? raw.artifactsHotkey.trim() : DEFAULT_ARTIFACTS_HOTKEY;
  const cfg: Config = {
    ...DEFAULT_CONFIG,
    ...raw,
    appearance: normalizeAppearance(raw.appearance),
    language: normalizeLanguage(raw.language),
    defaultProvider: raw.defaultProvider || DEFAULT_CONFIG.defaultProvider,
    trace: raw.trace === true,
    hotkey,
    screenshotHotkey,
    fileHotkey,
    newChatHotkey,
    sessionsHotkey,
    artifactsHotkey,
  };
  configCache.set(file, { sig, value: cfg });
  return { ...cfg };
}

export function saveConfig(patch: Partial<Config>, file: string = paths.configFile()): Config {
  const cur = loadConfig(file);
  const next: Config = { ...cur };
  if (patch.appearance !== undefined) next.appearance = normalizeAppearance(patch.appearance);
  if (patch.language !== undefined) next.language = normalizeLanguage(patch.language);
  if (patch.defaultProvider) next.defaultProvider = patch.defaultProvider;
  if (typeof patch.trace === 'boolean') next.trace = patch.trace;
  if (patch.providers) {
    // Drop empty entries (neither model nor args) so config stays clean
    const clean: Record<string, { model?: string; args?: string[] }> = {};
    for (const [id, v] of Object.entries(patch.providers)) {
      const entry: { model?: string; args?: string[] } = {};
      if (typeof v?.model === 'string' && v.model.trim()) entry.model = v.model.trim();
      if (Array.isArray(v?.args) && v.args.length) entry.args = v.args;
      if (Object.keys(entry).length) clean[id] = entry;
    }
    next.providers = clean;
  }
  if (patch.hotkey && patch.hotkey.trim()) next.hotkey = patch.hotkey.trim();
  if (patch.screenshotHotkey && patch.screenshotHotkey.trim()) next.screenshotHotkey = patch.screenshotHotkey.trim();
  if (patch.fileHotkey && patch.fileHotkey.trim()) next.fileHotkey = patch.fileHotkey.trim();
  if (patch.newChatHotkey && patch.newChatHotkey.trim()) next.newChatHotkey = patch.newChatHotkey.trim();
  if (patch.sessionsHotkey && patch.sessionsHotkey.trim()) next.sessionsHotkey = patch.sessionsHotkey.trim();
  if (patch.artifactsHotkey && patch.artifactsHotkey.trim()) next.artifactsHotkey = patch.artifactsHotkey.trim();
  writeJsonAtomic(file, next);
  configCache.set(file, { sig: fileSignature(file), value: next });
  return { ...next };
}
