import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { augmentedEnv, findExecutable, readVersion, resolveShellPath } from '../bin-path';
import { paths } from '../paths';
import { readJson, writeJsonAtomic } from '../store';
import type { ProviderDetect } from '../protocol';
import { getProvider, listProviders } from './registry';
import { runtimeInfoFor, type RuntimeInfo } from './runtime-info';
import type { AgentProvider } from './types';

const PROVIDER_PRIORITY: Record<string, number> = { codebuddy: 0, claude: 1, codex: 2, gemini: 3, pi: 4 };
const latestVersionCache = new Map<string, string>();
let versionPrefetchDone = false;

export function compareVersions(a: string, b: string): number {
  const parse = (value: string): number[] => {
    const match = value.match(/\d+(?:\.\d+)*/);
    return match ? match[0].split('.').map((part) => Number(part) || 0) : [0];
  };
  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

async function fetchLatestNpmVersion(pkg: string, timeoutMs = 2000): Promise<string | null> {
  const registry = (process.env.LITEBUDDY_NPM_REGISTRY?.trim() || 'https://registry.npmjs.org').replace(/\/$/, '');
  try {
    const res = await fetch(`${registry}/${pkg}/latest`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    return typeof data.version === 'string' && data.version.trim() ? data.version.trim() : null;
  } catch {
    return null;
  }
}

/** Check latest npm versions once at daemon startup; results stay cached for the process lifetime. */
export async function prefetchLatestVersions(): Promise<void> {
  if (versionPrefetchDone) return;
  versionPrefetchDone = true;
  if (process.env.LITEBUDDY_VERSION_CHECK === '0') return;
  const packages = [
    ...new Set(
      listProviders()
        .map((p) => runtimeInfoFor(p.id, p.displayName).npmPackage)
        .filter((pkg): pkg is string => Boolean(pkg))
    ),
  ];
  await Promise.all(
    packages.map(async (pkg) => {
      const latest = await fetchLatestNpmVersion(pkg);
      if (latest) latestVersionCache.set(pkg, latest);
    })
  );
}

function hasAuthFile(file: string): boolean {
  try {
    const raw = readFileSync(file, 'utf8').trim();
    if (!raw) return false;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>;
      if (record.accounts && typeof record.accounts === 'object') {
        return Object.keys(record.accounts as Record<string, unknown>).length > 0;
      }
      if (record.tokens && typeof record.tokens === 'object') {
        return Object.keys(record.tokens as Record<string, unknown>).length > 0;
      }
      return Object.keys(record).length > 0;
    }
    return true;
  } catch {
    return false;
  }
}

async function probeLoginCommand(bin: string, args: string[], timeoutMs = 1800): Promise<string | null> {
  try {
    const proc = Bun.spawn({
      cmd: [bin, ...args],
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: augmentedEnv(),
    });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        /* already exited */
      }
    }, timeoutMs);
    const [out, err] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text().catch(() => ''),
      new Response(proc.stderr as ReadableStream<Uint8Array>).text().catch(() => ''),
      proc.exited.catch(() => 0),
    ]);
    clearTimeout(timer);
    return `${out}\n${err}`;
  } catch {
    return null;
  }
}

/** Gemini's google_accounts.json keeps an `active` account plus stale `old` entries after failed logins. */
export function isGeminiLoggedIn(home: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || env.GOOGLE_APPLICATION_CREDENTIALS) return true;
  try {
    const oauth = JSON.parse(readFileSync(join(home, '.gemini', 'oauth_creds.json'), 'utf8')) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expiry_date?: unknown;
    };
    const hasRefresh = typeof oauth.refresh_token === 'string' && oauth.refresh_token.trim().length > 0;
    const hasAccess = typeof oauth.access_token === 'string' && oauth.access_token.trim().length > 0;
    const expiry = typeof oauth.expiry_date === 'number' ? oauth.expiry_date : 0;
    if (hasRefresh) return true;
    if (hasAccess && (!expiry || expiry > Date.now() - 60_000)) return true;
  } catch {
    /* fall through to account file */
  }
  try {
    const accounts = JSON.parse(readFileSync(join(home, '.gemini', 'google_accounts.json'), 'utf8')) as {
      active?: unknown;
    };
    return typeof accounts.active === 'string' && accounts.active.trim().length > 0;
  } catch {
    return false;
  }
}

/** Best-effort read of each CLI's own login state; never stores or reads credential values. */
async function detectLoginStatus(id: string, info: RuntimeInfo, bin?: string): Promise<boolean | undefined> {
  const home = homedir();
  if (id === 'claude' && bin) {
    const output = await probeLoginCommand(bin, ['auth', 'status']);
    if (output) {
      try {
        const parsed = JSON.parse(output.trim()) as { loggedIn?: unknown };
        if (typeof parsed.loggedIn === 'boolean') return parsed.loggedIn;
      } catch {
        /* fall through to text parsing */
      }
      const lower = output.toLowerCase();
      if (/not logged in|logged out|login required/.test(lower)) return false;
      if (/logged in|authenticated/.test(lower)) return true;
    }
    return hasAuthFile(join(home, '.claude', '.credentials.json'));
  }
  if (id === 'codex' && bin) {
    const output = await probeLoginCommand(bin, ['login', 'status'], 1500);
    if (output) {
      const lower = output.toLowerCase();
      if (/not logged in|logged out|login required/.test(lower)) return false;
      if (/logged in|authenticated/.test(lower)) return true;
    }
    return hasAuthFile(join(home, '.codex', 'auth.json'));
  }
  if (id === 'qoder') {
    const authDir = join(home, '.qoder', '.auth');
    try {
      for (const name of readdirSync(authDir)) {
        if (name !== 'user' && !name.startsWith('user.')) continue;
        const stat = statSync(join(authDir, name));
        if (stat.isFile() && stat.size > 0) return true;
      }
    } catch {
      /* fall through to oauth credential file */
    }
    return hasAuthFile(join(home, '.qoder', 'qoder_oauth_creds.json'));
  }
  if (id === 'opencode') {
    return hasAuthFile(join(home, '.local', 'share', 'opencode', 'auth.json'));
  }
  if (id === 'gemini') {
    return isGeminiLoggedIn(home);
  }
  const dirs = info.loginDirs ?? [];
  if (dirs.length === 0) return undefined;
  return dirs.some((dir) => existsSync(join(home, dir)));
}

function resolveInstallCommand(id: string, info: RuntimeInfo, detection: ProviderDetect): string[] | null {
  const bin = detection.path ?? '';
  let resolved = bin;
  try {
    if (bin) resolved = realpathSync(bin);
  } catch {
    /* keep raw path */
  }
  if (
    id === 'codex' &&
    detection.installed &&
    (resolved.includes('/.codex/packages/standalone/') || resolved.includes('codex/packages/standalone'))
  ) {
    return [detection.path || 'codex', 'update'];
  }
  if (id === 'pi' && detection.installed) return [detection.path || 'pi', 'update', 'self'];
  const looksBrew = resolved.includes('/Cellar/') || resolved.includes('/homebrew/') || bin.includes('/Cellar/');
  if (looksBrew && info.brewFormula) {
    const brew = findExecutable('brew');
    if (brew) return [brew, detection.installed ? 'upgrade' : 'install', info.brewFormula];
  }
  if (info.npmPackage) {
    const looksBun = resolved.includes('/.bun/') || bin.includes('/.bun/');
    const bun = findExecutable('bun');
    const npm = findExecutable('npm');
    if (looksBun && bun) return [bun, 'add', '-g', `${info.npmPackage}@latest`];
    if (npm) return [npm, 'install', '-g', `${info.npmPackage}@latest`];
    if (bun) return [bun, 'add', '-g', `${info.npmPackage}@latest`];
  }
  return null;
}

function versionFromPath(bin: string): string | undefined {
  try {
    const resolved = realpathSync(bin);
    const match = resolved.match(/(?:Cellar|node_modules)\/[^/]+\/(\d+\.\d+\.\d+[^/]*)/);
    if (match) return match[1].replace(/-.*$/, '');
  } catch {
    /* ignore */
  }
  return undefined;
}

function normalizeVersion(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/\d+\.\d+(?:\.\d+)*/);
  const version = match ? match[0] : raw.trim();
  return version ? version.slice(0, 40) : undefined;
}

/** Derive fields that need no subprocess probing (description, install plan, update flags). */
function withDerived(detection: ProviderDetect, info: RuntimeInfo): ProviderDetect {
  const latestVersion = info.npmPackage ? latestVersionCache.get(info.npmPackage) : undefined;
  const version = normalizeVersion(detection.version ?? (detection.path ? versionFromPath(detection.path) : undefined));
  const updateAvailable = Boolean(
    detection.installed && latestVersion && version && compareVersions(latestVersion, version) > 0
  );
  const plan = resolveInstallCommand(detection.id, info, detection);
  const loginRequired = info.loginRequired !== false;
  const { loggedIn: previousLoggedIn, ...base } = detection;
  return {
    ...base,
    description: info.description,
    ...(version ? { version } : {}),
    ...(latestVersion ? { latestVersion } : {}),
    updateAvailable,
    canUpdate: Boolean(updateAvailable && plan),
    canDownload: Boolean(!detection.installed && plan),
    loginRequired,
    ...(info.loginCommand ? { loginCommand: info.loginCommand } : {}),
    ...(info.loginHint ? { loginHint: info.loginHint } : {}),
    ...(detection.installed && loginRequired && previousLoggedIn !== undefined ? { loggedIn: previousLoggedIn } : {}),
  };
}

async function enrichDetection(detection: ProviderDetect, info: RuntimeInfo, provider: AgentProvider): Promise<ProviderDetect> {
  let next: ProviderDetect = { ...detection };
  if (next.installed && next.path) {
    const version = await readVersion(next.path, 2500);
    if (version) next.version = version;
  }
  const loginRequired = info.loginRequired !== false;
  if (next.installed && loginRequired) {
    const status = await detectLoginStatus(next.id, info, next.path);
    if (status !== undefined) next.loggedIn = status;
  }
  if (next.installed && next.path && provider.probe) {
    try {
      next = { ...next, ...(await provider.probe(next.path)) };
    } catch {
      /* optional metadata failure must not hide the provider */
    }
  }
  return withDerived(next, info);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function sortProviders(list: ProviderDetect[]): ProviderDetect[] {
  return [...list].sort((a, b) => {
    const readyA = a.installed && a.loggedIn !== false ? 0 : 1;
    const readyB = b.installed && b.loggedIn !== false ? 0 : 1;
    if (readyA !== readyB) return readyA - readyB;
    const pa = PROVIDER_PRIORITY[a.id] ?? 99;
    const pb = PROVIDER_PRIORITY[b.id] ?? 99;
    if (pa !== pb) return pa - pb;
    return (a.displayName || a.id).localeCompare(b.displayName || b.id, 'en');
  });
}

interface CachedProviders {
  ts: number;
  providers: ProviderDetect[];
}

let detectionCache: ProviderDetect[] | null = null;
let detectionPending: Promise<ProviderDetect[]> | null = null;
let fastPending: Promise<ProviderDetect[]> | null = null;

function saveDetectionCache(list: ProviderDetect[]): void {
  try {
    writeJsonAtomic(paths.providerCacheFile(), { ts: Date.now(), providers: list } satisfies CachedProviders);
  } catch {
    /* cache write failure is non-fatal */
  }
}

/** Load the last detection result from disk so the UI has Agents immediately at startup. */
export function loadCachedProviders(): ProviderDetect[] {
  if (detectionCache) return [...detectionCache];
  const cached = readJson<CachedProviders>(paths.providerCacheFile());
  if (cached && Array.isArray(cached.providers)) {
    detectionCache = sortProviders(cached.providers.filter((p) => p && typeof p.id === 'string'));
    return [...detectionCache];
  }
  return [];
}

/** Fast filesystem-only detection, merged with cached version/login details; never spawns a CLI. */
export async function detectProvidersFast(): Promise<ProviderDetect[]> {
  if (fastPending) return fastPending;
  const previous = new Map((detectionCache ?? []).map((p) => [p.id, p]));
  const run = (async () => {
    await resolveShellPath();
    const detected = await Promise.all(
      listProviders().map(async (provider) => {
        const base = await provider.detect();
        const info = runtimeInfoFor(provider.id, provider.displayName);
        const prev = previous.get(provider.id);
        const merged: ProviderDetect = { ...base };
        if (prev && prev.installed === base.installed && prev.path === base.path) {
          if (!merged.version && prev.version) merged.version = prev.version;
          if (merged.loggedIn === undefined && prev.loggedIn !== undefined) merged.loggedIn = prev.loggedIn;
          if (!merged.models && prev.models) merged.models = prev.models;
        }
        return withDerived(merged, info);
      })
    );
    detectionCache = sortProviders(detected);
    return [...detectionCache];
  })();
  fastPending = run;
  try {
    return await run;
  } finally {
    if (fastPending === run) fastPending = null;
  }
}

/** Full detection (CLI version/login probes) with bounded concurrency; results are cached in memory and on disk. */
export async function detectProviders(fresh = false): Promise<ProviderDetect[]> {
  if (!fresh && detectionCache) return [...detectionCache];
  if (detectionPending) {
    if (!fresh) return detectionPending;
    await detectionPending;
    return detectProviders(true);
  }
  const run = (async () => {
    await resolveShellPath();
    const bases = await Promise.all(
      listProviders().map(async (provider) => ({ provider, detection: await provider.detect() }))
    );
    const detected = await mapLimit(bases, 4, async ({ provider, detection }) => {
      const info = runtimeInfoFor(provider.id, provider.displayName);
      if (!detection.installed) return withDerived(detection, info);
      return enrichDetection(detection, info, provider);
    });
    detectionCache = sortProviders(detected);
    saveDetectionCache(detectionCache);
    return [...detectionCache];
  })();
  detectionPending = run;
  try {
    return await run;
  } finally {
    if (detectionPending === run) detectionPending = null;
  }
}

export function getDetectedProviders(): ProviderDetect[] {
  return detectionCache ? [...detectionCache] : [];
}

/** Recompute latest-version / install flags from cached detection after npm prefetch (no extra CLI probing). */
export function applyLatestVersions(): ProviderDetect[] {
  if (!detectionCache) return [];
  detectionCache = sortProviders(
    detectionCache.map((detection) => withDerived(detection, runtimeInfoFor(detection.id, detection.displayName)))
  );
  saveDetectionCache(detectionCache);
  return [...detectionCache];
}

export async function refreshProviderLogin(id: string): Promise<ProviderDetect | null> {
  const provider = getProvider(id);
  if (!provider) return null;
  const list = detectionCache ?? (await detectProviders());
  const current = list.find((p) => p.id === id);
  if (!current) return null;
  const info = runtimeInfoFor(id, provider.displayName);
  const loginRequired = info.loginRequired !== false;
  const status = current.installed && loginRequired ? await detectLoginStatus(id, info, current.path) : undefined;
  const nextLoggedIn = status !== undefined ? status : current.loggedIn;
  const { loggedIn: _previousLoggedIn, ...base } = current;
  const updated: ProviderDetect = {
    ...base,
    loginRequired,
    ...(current.installed && loginRequired && nextLoggedIn !== undefined ? { loggedIn: nextLoggedIn } : {}),
  };
  if (detectionCache) {
    detectionCache = detectionCache.map((p) => (p.id === id ? updated : p));
    saveDetectionCache(detectionCache);
  }
  return updated;
}

const installInFlight = new Map<string, Promise<ProviderDetect>>();

export async function installProvider(id: string): Promise<ProviderDetect> {
  const existing = installInFlight.get(id);
  if (existing) return existing;
  const run = runInstall(id).finally(() => installInFlight.delete(id));
  installInFlight.set(id, run);
  return run;
}

async function runInstall(id: string): Promise<ProviderDetect> {
  const provider = getProvider(id);
  if (!provider) throw new Error(`Unknown Agent: ${id}`);
  const info = runtimeInfoFor(id, provider.displayName);
  const current = (await detectProviders(true)).find((p) => p.id === id);
  if (!current) throw new Error(`Unknown Agent: ${id}`);
  const cmd = resolveInstallCommand(id, info, current);
  if (!cmd) throw new Error('No automatic install or update method is available for this agent');
  const proc = Bun.spawn({
    cmd,
    env: augmentedEnv(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      /* already exited */
    }
  }, 180_000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout as ReadableStream<Uint8Array>).text().catch(() => ''),
    new Response(proc.stderr as ReadableStream<Uint8Array>).text().catch(() => ''),
    proc.exited,
  ]);
  clearTimeout(timer);
  if (exitCode !== 0) {
    const tail = `${stderr}\n${stdout}`.trim().split('\n').slice(-3).join(' ').slice(0, 400);
    throw new Error(`Install command failed (exit ${exitCode})${tail ? `: ${tail}` : ''}`);
  }
  if (info.npmPackage) {
    latestVersionCache.delete(info.npmPackage);
    const latest = await fetchLatestNpmVersion(info.npmPackage);
    if (latest) latestVersionCache.set(info.npmPackage, latest);
  }
  const fresh = await detectProviders(true);
  return fresh.find((p) => p.id === id) ?? current;
}
