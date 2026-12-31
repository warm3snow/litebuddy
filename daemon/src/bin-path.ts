import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * macOS GUI apps (launched from Finder / Dock / DMG) only get PATH=/usr/bin:/bin:/usr/sbin:/sbin,
 * which misses common CLI install dirs like /usr/local/bin and ~/.local/bin. Augment PATH here
 * for both agent CLI detection and spawned child processes (script CLIs need #!/usr/bin/env node).
 */
export function commonBinDirs(home: string = homedir()): string[] {
  return [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/sbin',
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.codebuddy', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.yarn', 'bin'),
    join(home, '.pnpm'),
    join(home, '.volta', 'bin'),
  ];
}

export function augmentedPath(basePath: string | undefined = process.env.PATH, extraDirs: string[] = []): string {
  const parts = (basePath ?? '').split(':').filter(Boolean);
  const seen = new Set(parts);
  const tail: string[] = [];
  for (const dir of [...extraDirs, ...commonBinDirs()]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    tail.push(dir);
  }
  return [...parts, ...tail].join(':');
}

export function augmentedEnv(
  env: Record<string, string | undefined> = process.env as Record<string, string | undefined>,
  extraDirs: string[] = []
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') out[k] = v;
  }
  out.PATH = augmentedPath(env.PATH, extraDirs);
  return out;
}

function isExecutable(file: string): boolean {
  try {
    // Note: Bun on macOS passes accessSync(file, X_OK) even for 0644 files, so check execute bits directly
    const st = statSync(file);
    return st.isFile() && (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

export function findExecutable(
  names: string | string[],
  opts: { path?: string; extraDirs?: string[]; home?: string } = {}
): string | null {
  const list = Array.isArray(names) ? names : [names];
  const home = opts.home ?? homedir();
  const dirs = [...(opts.extraDirs ?? []), ...augmentedPath(opts.path, []).split(':'), ...commonBinDirs(home)];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    for (const name of list) {
      if (name.includes('/')) {
        if (isExecutable(name)) return name;
        continue;
      }
      const candidate = join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/** Run `--version` asynchronously with the augmented PATH so `#!/usr/bin/env node` scripts can find node */
export async function readVersion(bin: string, timeoutMs = 5000): Promise<string | undefined> {
  try {
    const proc = Bun.spawn({
      cmd: [bin, '--version'],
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
    const [out] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text().catch(() => ''),
      proc.exited.catch(() => 0),
    ]);
    clearTimeout(timer);
    return out.trim().split('\n')[0] || undefined;
  } catch {
    return undefined;
  }
}

