import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseClientMsg, type ServerMsg } from '../src/protocol';
import { UpdateService, assetTargetFor, compareVersions, normalizeVersion, selectReleaseAsset, type ReleaseAsset } from '../src/update';

type UpdateMsg = Extract<ServerMsg, { type: 'update.state' }>;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lb-update-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

function streamResponse(chunks: Uint8Array[], headers: Record<string, string> = {}, status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(body, { status, headers });
}

function fakeFetch(routes: Record<string, () => Response | Promise<Response>>, calls: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const handler = routes[url];
    return handler ? handler() : new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function updateStates(msgs: ServerMsg[]): UpdateMsg[] {
  return msgs.filter((msg): msg is UpdateMsg => msg.type === 'update.state');
}

const ALL_ASSETS: ReleaseAsset[] = [
  { name: 'litebuddy-0.1.9-macos-arm64.dmg', browser_download_url: 'https://example.test/arm64.dmg', size: 10 },
  { name: 'litebuddy-0.1.9-macos-x64.dmg', browser_download_url: 'https://example.test/x64.dmg', size: 10 },
  { name: 'litebuddy-0.1.9-linux-x64.deb', browser_download_url: 'https://example.test/linux.deb', size: 10 },
  { name: 'litebuddy-0.1.9-linux-x64.AppImage', browser_download_url: 'https://example.test/linux.AppImage', size: 10 },
  { name: 'litebuddy-0.1.9-windows-x64-setup.exe', browser_download_url: 'https://example.test/windows.exe', size: 10 },
];

describe('update version and asset selection', () => {
  test('compares dotted versions and normalizes tags', () => {
    expect(normalizeVersion('v0.1.9')).toBe('0.1.9');
    expect(compareVersions('0.1.10', '0.1.9')).toBe(1);
    expect(compareVersions('v0.1.8', '0.1.8')).toBe(0);
    expect(compareVersions('0.1.8', '0.1.9')).toBe(-1);
  });

  test('selects the matching package for each platform', () => {
    expect(assetTargetFor('darwin', 'arm64')?.suffix).toBe('-macos-arm64.dmg');
    expect(assetTargetFor('darwin', 'x64')?.suffix).toBe('-macos-x64.dmg');
    expect(assetTargetFor('win32', 'x64')?.suffix).toBe('-windows-x64-setup.exe');
    expect(assetTargetFor('linux', 'x64', '/tmp/litebuddy.AppImage')?.suffix).toBe('-linux-x64.AppImage');
    expect(assetTargetFor('linux', 'x64')?.suffix).toBe('-linux-x64.deb');
    expect(assetTargetFor('linux', 'arm64')?.suffix).toBe('-linux-arm64.deb');
    expect(assetTargetFor('freebsd', 'x64')).toBeNull();

    expect(selectReleaseAsset(ALL_ASSETS, 'darwin', 'arm64').asset?.name).toBe('litebuddy-0.1.9-macos-arm64.dmg');
    expect(selectReleaseAsset(ALL_ASSETS, 'darwin', 'x64').asset?.name).toBe('litebuddy-0.1.9-macos-x64.dmg');
    expect(selectReleaseAsset(ALL_ASSETS, 'win32', 'x64').asset?.name).toBe('litebuddy-0.1.9-windows-x64-setup.exe');
    expect(selectReleaseAsset(ALL_ASSETS, 'linux', 'x64', '/tmp/x.AppImage').asset?.name).toBe(
      'litebuddy-0.1.9-linux-x64.AppImage'
    );
    expect(selectReleaseAsset(ALL_ASSETS, 'linux', 'x64').asset?.name).toBe('litebuddy-0.1.9-linux-x64.deb');
    expect(selectReleaseAsset(ALL_ASSETS, 'linux', 'arm64').asset).toBeNull();
  });

  test('accepts update.check protocol messages', () => {
    expect(parseClientMsg(JSON.stringify({ type: 'update.check' }))).toEqual({ type: 'update.check' });
  });
});

describe('UpdateService', () => {
  const apiUrl = 'https://api.test/latest';

  test('reports up to date without downloading', async () => {
    const msgs: ServerMsg[] = [];
    const calls: string[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: tempDir(),
      apiUrl,
      fetchImpl: fakeFetch(
        {
          [apiUrl]: () =>
            jsonResponse({
              tag_name: 'v0.1.8',
              html_url: 'https://github.com/warm3snow/litebuddy/releases/tag/v0.1.8',
              assets: ALL_ASSETS,
            }),
        },
        calls
      ),
    });

    await svc.checkAndInstall();
    const states = updateStates(msgs);
    expect(states[0]).toMatchObject({ status: 'checking', currentVersion: '0.1.8' });
    expect(states.at(-1)).toMatchObject({
      status: 'up_to_date',
      currentVersion: '0.1.8',
      latestVersion: '0.1.8',
      releaseUrl: 'https://github.com/warm3snow/litebuddy/releases/tag/v0.1.8',
    });
    expect(states.some((s) => s.status === 'downloading')).toBe(false);
    expect(calls).toEqual([apiUrl]);
    expect(svc.getState().status).toBe('up_to_date');
  });

  test('downloads a newer release, reports progress, verifies the digest and exposes the package path', async () => {
    const payload = new TextEncoder().encode('litebuddy-update-payload-'.repeat(64));
    const digest = `sha256:${new Bun.CryptoHasher('sha256').update(payload).digest('hex')}`;
    const chunks = [payload.slice(0, 300), payload.slice(300, 900), payload.slice(900)];
    const downloadUrl = 'https://example.test/litebuddy-0.1.9-macos-x64.dmg';
    const msgs: ServerMsg[] = [];
    const calls: string[] = [];
    const dir = tempDir();
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: dir,
      apiUrl,
      fetchImpl: fakeFetch(
        {
          [apiUrl]: () =>
            jsonResponse({
              tag_name: 'v0.1.9',
              html_url: 'https://github.com/warm3snow/litebuddy/releases/tag/v0.1.9',
              assets: [
                {
                  name: 'litebuddy-0.1.9-macos-x64.dmg',
                  browser_download_url: downloadUrl,
                  size: payload.length,
                  digest,
                },
              ],
            }),
          [downloadUrl]: () => streamResponse(chunks, { 'content-length': String(payload.length) }),
        },
        calls
      ),
    });

    await svc.checkAndInstall();
    const states = updateStates(msgs);
    const downloading = states.filter((s) => s.status === 'downloading');
    expect(downloading.length).toBeGreaterThan(0);
    expect(downloading.some((s) => (s.progress ?? 0) > 0 && (s.progress ?? 0) < 100)).toBe(true);
    const ready = states.at(-1);
    expect(ready).toMatchObject({
      status: 'ready',
      currentVersion: '0.1.8',
      latestVersion: '0.1.9',
      assetName: 'litebuddy-0.1.9-macos-x64.dmg',
      progress: 100,
      downloaded: payload.length,
      total: payload.length,
    });
    expect(ready?.assetPath).toBe(join(dir, 'updates', 'litebuddy-0.1.9-macos-x64.dmg'));
    expect(existsSync(ready!.assetPath!)).toBe(true);
    expect(new Uint8Array(readFileSync(ready!.assetPath!))).toEqual(payload);
    expect(calls).toEqual([apiUrl, downloadUrl]);
    expect(readdirSync(join(dir, 'updates'))).toEqual(['litebuddy-0.1.9-macos-x64.dmg']);
  });

  test('rejects a package whose checksum does not match', async () => {
    const payload = new TextEncoder().encode('tampered');
    const downloadUrl = 'https://example.test/litebuddy-0.1.9-macos-arm64.dmg';
    const msgs: ServerMsg[] = [];
    const dir = tempDir();
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'arm64',
      dataDir: dir,
      apiUrl,
      fetchImpl: fakeFetch({
        [apiUrl]: () =>
          jsonResponse({
            tag_name: 'v0.1.9',
            assets: [
              {
                name: 'litebuddy-0.1.9-macos-arm64.dmg',
                browser_download_url: downloadUrl,
                size: payload.length,
                digest: `sha256:${'0'.repeat(64)}`,
              },
            ],
          }),
        [downloadUrl]: () => streamResponse([payload], { 'content-length': String(payload.length) }),
      }),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last).toMatchObject({ status: 'error', latestVersion: '0.1.9' });
    expect(last?.error).toContain('checksum');
    expect(readdirSync(join(dir, 'updates'))).toEqual([]);
  });

  test('reports a clear error when the release lacks a package for this platform', async () => {
    const msgs: ServerMsg[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'arm64',
      dataDir: tempDir(),
      apiUrl,
      fetchImpl: fakeFetch({
        [apiUrl]: () =>
          jsonResponse({
            tag_name: 'v0.1.9',
            html_url: 'https://github.com/warm3snow/litebuddy/releases/tag/v0.1.9',
            assets: [{ name: 'litebuddy-0.1.9-macos-x64.dmg', browser_download_url: 'https://example.test/x64.dmg', size: 10 }],
          }),
      }),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last).toMatchObject({ status: 'error', latestVersion: '0.1.9' });
    expect(last?.error).toContain('macOS (Apple Silicon)');
  });

  test('surfaces GitHub API failures', async () => {
    const msgs: ServerMsg[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: tempDir(),
      apiUrl,
      fetchImpl: fakeFetch({ [apiUrl]: () => new Response('boom', { status: 503 }) }),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last?.status).toBe('error');
    expect(last?.error).toContain('HTTP 503');
  });

  test('refuses non-HTTPS download URLs', async () => {
    const msgs: ServerMsg[] = [];
    const calls: string[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: tempDir(),
      apiUrl,
      fetchImpl: fakeFetch(
        {
          [apiUrl]: () =>
            jsonResponse({
              tag_name: 'v0.1.9',
              assets: [{ name: 'litebuddy-0.1.9-macos-x64.dmg', browser_download_url: 'http://example.test/insecure.dmg', size: 1 }],
            }),
        },
        calls
      ),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last?.status).toBe('error');
    expect(last?.error).toContain('HTTPS');
    expect(calls).toEqual([apiUrl]);
  });
});

describe('UpdateService rate-limit resilience', () => {
  const apiUrl = 'https://api.test/latest';
  const pageUrl = 'https://github.test/releases/latest';

  test('falls back to the releases page redirect when the API is rate-limited', async () => {
    const msgs: ServerMsg[] = [];
    const calls: string[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: tempDir(),
      apiUrl,
      releasesPageUrl: pageUrl,
      fetchImpl: fakeFetch(
        {
          [apiUrl]: () => new Response('rate limited', { status: 403, headers: { 'x-ratelimit-reset': '1798697631' } }),
          [pageUrl]: () =>
            new Response(null, {
              status: 302,
              headers: { location: 'https://github.test/releases/tag/v0.1.8' },
            }),
        },
        calls
      ),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last).toMatchObject({ status: 'up_to_date', latestVersion: '0.1.8' });
    expect(calls).toEqual([apiUrl, pageUrl]);
  });

  test('reports a friendly rate-limit message when a newer release cannot be inspected', async () => {
    const msgs: ServerMsg[] = [];
    const svc = new UpdateService({
      broadcast: (msg) => msgs.push(msg),
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: tempDir(),
      apiUrl,
      releasesPageUrl: pageUrl,
      fetchImpl: fakeFetch({
        [apiUrl]: () => new Response('rate limited', { status: 403, headers: { 'x-ratelimit-reset': '1798697631' } }),
        [pageUrl]: () =>
          new Response(null, {
            status: 302,
            headers: { location: 'https://github.test/releases/tag/v0.1.9' },
          }),
      }),
    });

    await svc.checkAndInstall();
    const last = updateStates(msgs).at(-1);
    expect(last?.status).toBe('error');
    expect(last?.latestVersion).toBe('0.1.9');
    expect(last?.error).toContain('rate limit');
  });

  test('reuses cached metadata with ETag revalidation (304 does not consume quota)', async () => {
    const dir = tempDir();
    const release = { tag_name: 'v0.1.8', html_url: 'https://github.test/releases/tag/v0.1.8', assets: ALL_ASSETS };
    const first = new UpdateService({
      broadcast: () => {},
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: dir,
      apiUrl,
      fetchImpl: (async () =>
        new Response(JSON.stringify(release), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: 'W/"abc"' },
        })) as unknown as typeof fetch,
    });
    await first.checkAndInstall();
    expect(first.getState().status).toBe('up_to_date');

    const headersSeen: Array<Record<string, string>> = [];
    const second = new UpdateService({
      broadcast: () => {},
      currentVersion: '0.1.8',
      platform: 'darwin',
      arch: 'x64',
      dataDir: dir,
      apiUrl,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        headersSeen.push((init?.headers ?? {}) as Record<string, string>);
        return new Response(null, { status: 304 });
      }) as unknown as typeof fetch,
    });
    await second.checkAndInstall();
    expect(second.getState().status).toBe('up_to_date');
    expect(headersSeen).toHaveLength(1);
    expect(headersSeen[0]['If-None-Match']).toBe('W/"abc"');
  });
});
