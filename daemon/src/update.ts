import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { paths } from './paths';
import { readJson, writeJsonAtomic } from './store';
import { VERSION, type ServerMsg, type UpdateState } from './protocol';

export const DEFAULT_UPDATE_API = 'https://api.github.com/repos/warm3snow/litebuddy/releases/latest';
export const DEFAULT_RELEASES_PAGE = 'https://github.com/warm3snow/litebuddy/releases/latest';
const CHECK_TIMEOUT_MS = 20_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  digest?: string;
}

export interface ReleaseInfo {
  tag_name?: string;
  html_url?: string;
  assets?: ReleaseAsset[];
  /** Set when the API was rate-limited and only the version tag could be resolved. */
  rateLimited?: boolean;
  resetAt?: number;
}

export interface AssetTarget {
  suffix: string;
  label: string;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'Request timed out';
    return err.message || 'Unknown error';
  }
  return String(err || 'Unknown error');
}

export function normalizeVersion(tag: string): string {
  return String(tag || '')
    .trim()
    .replace(/^v/i, '');
}

export function compareVersions(a: string, b: string): number {
  const parts = (value: string): number[] => {
    const match = normalizeVersion(value).match(/\d+(?:\.\d+)*/);
    return match ? match[0].split('.').map((part) => Number(part) || 0) : [0];
  };
  const left = parts(a);
  const right = parts(b);
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

export function assetTargetFor(platform: NodeJS.Platform, arch: string, appImage?: string): AssetTarget | null {
  if (platform === 'darwin') {
    if (arch === 'arm64') return { suffix: '-macos-arm64.dmg', label: 'macOS (Apple Silicon)' };
    if (arch === 'x64') return { suffix: '-macos-x64.dmg', label: 'macOS (Intel)' };
    return null;
  }
  if (platform === 'win32') {
    if (arch === 'x64' || arch === 'arm64') return { suffix: '-windows-x64-setup.exe', label: 'Windows' };
    return null;
  }
  if (platform === 'linux') {
    const a = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'x64' : '';
    if (!a) return null;
    if (appImage) return { suffix: `-linux-${a}.AppImage`, label: 'Linux AppImage' };
    return { suffix: `-linux-${a}.deb`, label: 'Linux DEB' };
  }
  return null;
}

export function selectReleaseAsset(
  assets: ReleaseAsset[] | undefined,
  platform: NodeJS.Platform,
  arch: string,
  appImage?: string
): { target: AssetTarget | null; asset: ReleaseAsset | null } {
  const target = assetTargetFor(platform, arch, appImage);
  if (!target) return { target: null, asset: null };
  const list = Array.isArray(assets) ? assets : [];
  const asset =
    list.find(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        a.name.startsWith('litebuddy-') &&
        a.name.endsWith(target.suffix) &&
        typeof a.browser_download_url === 'string'
    ) ?? null;
  return { target, asset };
}

function updateApiUrl(apiUrl?: string): string {
  return apiUrl?.trim() || process.env.LITEBUDDY_UPDATE_API?.trim() || DEFAULT_UPDATE_API;
}

interface ReleaseCache {
  apiUrl: string;
  etag?: string;
  release: ReleaseInfo;
}

function formatResetTime(resetAt: number): string {
  if (!Number.isFinite(resetAt) || resetAt <= 0) return '';
  const d = new Date(resetAt * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function rateLimitResetAt(res: Response): number {
  const reset = Number(res.headers.get('x-ratelimit-reset') || 0);
  if (Number.isFinite(reset) && reset > 0) return reset;
  const retryAfter = Number(res.headers.get('retry-after') || 0);
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.floor(Date.now() / 1000) + retryAfter;
  return 0;
}

function rateLimitMessage(resetAt: number): string {
  const at = formatResetTime(resetAt);
  return at
    ? `GitHub API rate limit exceeded (HTTP 403). Try again after ${at}.`
    : 'GitHub API rate limit exceeded (HTTP 403). Try again later.';
}

/** Resolve the latest release tag from the public releases page redirect (no API quota). */
async function fetchLatestTagFromPage(
  fetchImpl: typeof fetch,
  pageUrl: string
): Promise<{ tag: string; htmlUrl: string } | null> {
  try {
    const res = await fetchImpl(pageUrl, {
      headers: { Accept: 'text/html', 'User-Agent': `litebuddy/${VERSION}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (res.status < 300 || res.status >= 400) return null;
    const location = res.headers.get('location');
    if (!location) return null;
    const match = /\/releases\/tag\/([^/?#]+)/.exec(location);
    if (!match) return null;
    return { tag: decodeURIComponent(match[1]), htmlUrl: new URL(location, pageUrl).toString() };
  } catch {
    return null;
  }
}

function readReleaseCache(file: string): ReleaseCache | null {
  try {
    const data = readJson<ReleaseCache>(file);
    if (!data || typeof data !== 'object' || !data.release || typeof data.release !== 'object') return null;
    return data;
  } catch {
    return null;
  }
}

function writeReleaseCache(file: string, cache: ReleaseCache): void {
  try {
    writeJsonAtomic(file, cache);
  } catch {
    /* cache is best-effort */
  }
}

export async function fetchLatestRelease(
  fetchImpl: typeof fetch = fetch,
  apiUrl?: string,
  opts: { cacheFile?: string; releasesPageUrl?: string } = {}
): Promise<ReleaseInfo> {
  const url = updateApiUrl(apiUrl);
  const cacheFile = opts.cacheFile;
  const cached = cacheFile ? readReleaseCache(cacheFile) : null;
  const matchingCache = cached && cached.apiUrl === url ? cached : null;
  const pageUrl = opts.releasesPageUrl;

  let res: Response;
  try {
    const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': `litebuddy/${VERSION}` };
    if (matchingCache?.etag) headers['If-None-Match'] = matchingCache.etag;
    res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Update check failed: ${errorMessage(err)}`);
  }
  if (res.status === 304 && matchingCache) return matchingCache.release;
  if (res.status === 404) throw new Error('No published releases found');
  if (!res.ok) {
    const limited = res.status === 403 || res.status === 429;
    if (limited && pageUrl) {
      const latest = await fetchLatestTagFromPage(fetchImpl, pageUrl);
      const resetAt = rateLimitResetAt(res);
      if (latest) {
        const tag = normalizeVersion(latest.tag);
        if (matchingCache && normalizeVersion(String(matchingCache.release.tag_name || '')) === tag) {
          return matchingCache.release;
        }
        return { tag_name: latest.tag, html_url: latest.htmlUrl, assets: [], rateLimited: true, resetAt };
      }
    }
    if (limited && matchingCache) return matchingCache.release;
    if (limited) throw new Error(rateLimitMessage(rateLimitResetAt(res)));
    throw new Error(`Update check failed (HTTP ${res.status})`);
  }
  let release: ReleaseInfo;
  try {
    release = (await res.json()) as ReleaseInfo;
  } catch {
    throw new Error('Update check returned an invalid response');
  }
  if (cacheFile) {
    const etag = res.headers.get('etag') || undefined;
    writeReleaseCache(cacheFile, { apiUrl: url, ...(etag ? { etag } : {}), release });
  }
  return release;
}

export interface DownloadOptions {
  asset: ReleaseAsset;
  destDir: string;
  version: string;
  fetchImpl?: typeof fetch;
  allowInsecure?: boolean;
  onProgress?: (info: { downloaded: number; total: number; percent: number }) => void;
}

const REDIRECT_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'codeload.github.com',
]);

/** Follow redirects manually and validate every hop (HTTPS + allow-listed host). */
async function fetchUpdatePackage(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  allowInsecure?: boolean
): Promise<Response> {
  const initialHost = new URL(url).hostname.toLowerCase();
  let current = url;
  for (let hop = 0; hop <= 5; hop++) {
    const res = await fetchImpl(current, { ...init, redirect: 'manual' });
    if (res.status < 300 || res.status >= 400) return res;
    const location = res.headers.get('location');
    if (!location) throw new Error('Update download redirect is missing a location');
    const next = new URL(location, current);
    if (next.protocol !== 'https:' && !allowInsecure) throw new Error('Update download redirect must use HTTPS');
    const host = next.hostname.toLowerCase();
    if (!allowInsecure && host !== initialHost && !REDIRECT_HOSTS.has(host)) {
      throw new Error(`Update download redirected to an unexpected host: ${host}`);
    }
    current = next.toString();
  }
  throw new Error('Too many update download redirects');
}

export async function downloadReleaseAsset(opts: DownloadOptions): Promise<{ path: string; bytes: number; sha256: string }> {
  const { asset, destDir, version } = opts;
  const url = String(asset.browser_download_url || '');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Update download URL is invalid');
  }
  if (parsed.protocol !== 'https:' && !opts.allowInsecure) {
    throw new Error('Update download must use HTTPS');
  }
  const safeName = basename(String(asset.name || '')).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..' || !safeName.startsWith('litebuddy-')) {
    throw new Error('Update package has an invalid name');
  }
  mkdirSync(destDir, { recursive: true, mode: 0o700 });
  const dest = join(destDir, safeName);
  const part = `${dest}.part`;
  rmSync(part, { force: true });

  const fetchImpl = opts.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await fetchUpdatePackage(
      url,
      {
        headers: { 'User-Agent': `litebuddy/${version}`, Accept: 'application/octet-stream' },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      },
      fetchImpl,
      opts.allowInsecure
    );
  } catch (err) {
    throw new Error(`Download failed: ${errorMessage(err)}`);
  }
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  if (!res.body) throw new Error('Download response was empty');

  const headerTotal = Number(res.headers.get('content-length') || 0);
  const assetSize = Number(asset.size);
  const total =
    Number.isFinite(headerTotal) && headerTotal > 0
      ? headerTotal
      : Number.isFinite(assetSize) && assetSize > 0
        ? assetSize
        : 0;
  const expectedDigest = String(asset.digest || '')
    .trim()
    .toLowerCase();
  const hasher = new Bun.CryptoHasher('sha256');
  const fd = await open(part, 'w', 0o644);
  let downloaded = 0;
  let lastPercent = -1;
  let lastEmit = 0;
  const report = (force = false) => {
    const percent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
    const now = Date.now();
    if (!force && percent === lastPercent && now - lastEmit < 200) return;
    lastPercent = percent;
    lastEmit = now;
    opts.onProgress?.({ downloaded, total, percent });
  };

  try {
    report(true);
    for await (const raw of res.body as unknown as AsyncIterable<Uint8Array>) {
      const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
      if (!chunk.length) continue;
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await fd.write(chunk, offset, chunk.length - offset, null);
        offset += bytesWritten;
      }
      hasher.update(chunk);
      downloaded += chunk.length;
      report();
    }
    report(true);
  } catch (err) {
    await fd.close().catch(() => {});
    rmSync(part, { force: true });
    throw new Error(`Download failed: ${errorMessage(err)}`);
  }
  await fd.close();

  try {
    if (Number.isFinite(assetSize) && assetSize > 0 && downloaded !== assetSize) {
      throw new Error(`Update size mismatch (${downloaded} of ${assetSize} bytes)`);
    }
    if (total > 0 && downloaded !== total) {
      throw new Error(`Download incomplete (${downloaded} of ${total} bytes)`);
    }
    const sha256 = hasher.digest('hex');
    if (!expectedDigest.startsWith('sha256:') && !opts.allowInsecure) {
      throw new Error('Update package has no checksum digest');
    }
    if (expectedDigest.startsWith('sha256:')) {
      const expected = expectedDigest.slice('sha256:'.length);
      if (expected && expected !== sha256) throw new Error('Update checksum mismatch');
    }
    renameSync(part, dest);
    return { path: dest, bytes: downloaded, sha256 };
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

export interface UpdateServiceOptions {
  broadcast: (msg: ServerMsg) => void;
  currentVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  appImage?: string;
  dataDir?: string;
  apiUrl?: string;
  releasesPageUrl?: string;
  fetchImpl?: typeof fetch;
  allowInsecure?: boolean;
}

export class UpdateService {
  private state: UpdateState;
  private task: Promise<void> | null = null;

  constructor(private readonly opts: UpdateServiceOptions) {
    this.state = { status: 'idle', currentVersion: this.opts.currentVersion ?? VERSION };
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  private setState(state: UpdateState): void {
    this.state = state;
    this.opts.broadcast({ type: 'update.state', ...state });
  }

  checkAndInstall(): Promise<void> {
    if (this.task) return this.task;
    const task = this.run().finally(() => {
      if (this.task === task) this.task = null;
    });
    this.task = task;
    return task;
  }

  private async run(): Promise<void> {
    const currentVersion = this.opts.currentVersion ?? VERSION;
    const platform = this.opts.platform ?? process.platform;
    const arch = this.opts.arch ?? process.arch;
    this.setState({ status: 'checking', currentVersion });

    let latestVersion: string | undefined;
    let releaseUrl: string | undefined;
    try {
      const dataDir = this.opts.dataDir ?? paths.dataDir();
      const pageUrl =
        this.opts.releasesPageUrl ?? (this.opts.apiUrl ? undefined : DEFAULT_RELEASES_PAGE);
      const release = await fetchLatestRelease(this.opts.fetchImpl ?? fetch, this.opts.apiUrl, {
        cacheFile: join(dataDir, 'update-cache.json'),
        releasesPageUrl: pageUrl,
      });
      latestVersion = normalizeVersion(release.tag_name || '');
      releaseUrl = typeof release.html_url === 'string' && release.html_url ? release.html_url : undefined;
      if (!latestVersion) throw new Error('Latest release has no version tag');
      if (release.rateLimited && compareVersions(latestVersion, currentVersion) > 0) {
        const at = formatResetTime(release.resetAt ?? 0);
        throw new Error(
          at
            ? `v${latestVersion} is available, but GitHub API rate limit was reached. Try again after ${at}.`
            : `v${latestVersion} is available, but GitHub API rate limit was reached. Try again later.`
        );
      }
      if (compareVersions(latestVersion, currentVersion) <= 0) {
        this.setState({
          status: 'up_to_date',
          currentVersion,
          latestVersion,
          ...(releaseUrl ? { releaseUrl } : {}),
        });
        return;
      }

      const { target, asset } = selectReleaseAsset(release.assets, platform, arch, this.opts.appImage ?? process.env.APPIMAGE);
      if (!target) {
        throw new Error(`v${latestVersion} is available, but there is no update package for ${platform}/${arch}.`);
      }
      if (!asset) {
        throw new Error(`v${latestVersion} is available, but the release has no ${target.label} package.`);
      }

      const assetSize = Number(asset.size);
      const total = Number.isFinite(assetSize) && assetSize > 0 ? assetSize : 0;
      const downloading: UpdateState = {
        status: 'downloading',
        currentVersion,
        latestVersion,
        assetName: asset.name,
        progress: 0,
        downloaded: 0,
        ...(total ? { total } : {}),
        ...(releaseUrl ? { releaseUrl } : {}),
      };
      this.setState(downloading);

      let lastPercent = -1;
      let lastBroadcast = 0;
      const destDir = this.opts.dataDir ? join(this.opts.dataDir, 'updates') : paths.updatesDir();
      const result = await downloadReleaseAsset({
        asset,
        destDir,
        version: currentVersion,
        fetchImpl: this.opts.fetchImpl,
        allowInsecure: this.opts.allowInsecure,
        onProgress: ({ downloaded, total: nextTotal, percent }) => {
          const now = Date.now();
          if (percent === lastPercent && now - lastBroadcast < 250 && downloaded !== nextTotal) return;
          lastPercent = percent;
          lastBroadcast = now;
          this.setState({
            ...downloading,
            progress: percent,
            downloaded,
            ...(nextTotal > 0 ? { total: nextTotal } : {}),
          });
        },
      });

      this.setState({
        status: 'ready',
        currentVersion,
        latestVersion,
        assetName: asset.name,
        assetPath: result.path,
        progress: 100,
        downloaded: result.bytes,
        total: result.bytes,
        ...(releaseUrl ? { releaseUrl } : {}),
      });
    } catch (err) {
      this.setState({
        status: 'error',
        currentVersion,
        ...(latestVersion ? { latestVersion } : {}),
        ...(releaseUrl ? { releaseUrl } : {}),
        error: errorMessage(err),
      });
    }
  }
}
