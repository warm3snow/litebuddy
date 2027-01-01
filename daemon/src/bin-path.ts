import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

const SHELL_PATH_START = '__LITEBUDDY_PATH_START__';
const SHELL_PATH_END = '__LITEBUDDY_PATH_END__';

let shellPathDirs: string[] | null = null;
let shellPathPending: Promise<string[]> | null = null;

function nvmNodeBinDirs(home: string): string[] {
  const root = join(home, '.nvm', 'versions', 'node');
  try {
    return readdirSync(root)
      .map((version) => ({ version, dir: join(root, version, 'bin') }))
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))
      .map((entry) => entry.dir)
      .filter((dir) => {
        try {
          return statSync(dir).isDirectory();
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

/**
 * macOS GUI apps (launched from Finder / Dock / DMG) only get PATH=/usr/bin:/bin:/usr/sbin:/sbin,
 * which misses common CLI install dirs like /usr/local/bin and ~/.local/bin. Augment PATH here
 * for both agent CLI detection and spawned child processes (script CLIs need #!/usr/bin/env node).
 */
export function commonBinDirs(home: string = homedir()): string[] {
  const dirs = [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/sbin',
    '/home/linuxbrew/.linuxbrew/bin',
    '/snap/bin',
    join(home, '.local', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.codebuddy', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(home, '.npm', 'bin'),
    join(home, '.yarn', 'bin'),
    join(home, '.pnpm'),
    join(home, 'Library', 'pnpm'),
    join(home, '.local', 'share', 'pnpm'),
    join(home, '.volta', 'bin'),
    join(home, '.asdf', 'shims'),
    join(home, '.local', 'share', 'mise', 'shims'),
    join(home, '.fnm', 'aliases', 'default', 'bin'),
    join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    join(home, '.nvm', 'current', 'bin'),
    ...nvmNodeBinDirs(home),
    join(home, '.claude', 'local'),
    join(home, '.opencode', 'bin'),
    join(home, '.qoder', 'entry'),
    join(home, '.grok', 'bin'),
    join(home, '.minimax-code', 'bin'),
  ];
  return [...new Set(dirs)];
}

function shellPathParts(raw: string): string[] {
  const start = raw.lastIndexOf(SHELL_PATH_START);
  if (start < 0) return [];
  const end = raw.indexOf(SHELL_PATH_END, start + SHELL_PATH_START.length);
  if (end < 0) return [];
  return raw
    .slice(start + SHELL_PATH_START.length, end)
    .trim()
    .split(delimiter)
    .map((dir) => dir.trim())
    .filter((dir) => dir && isAbsolute(dir));
}

export function parseShellPathOutput(raw: string): string[] {
  return [...new Set(shellPathParts(raw))];
}

/**
 * Read PATH from the user's login shell so CLIs installed via nvm / fnm / mise / asdf / pnpm or
 * custom rc entries are found even though the GUI process starts with a minimal PATH. Runs once
 * per process with a short timeout; failures fall back to commonBinDirs alone.
 */
export function resolveShellPath(timeoutMs = 2500): Promise<string[]> {
  if (shellPathDirs) return Promise.resolve(shellPathDirs);
  if (shellPathPending) return shellPathPending;
  if (process.platform === 'win32') {
    shellPathDirs = [];
    return Promise.resolve(shellPathDirs);
  }
  const shell = process.env.SHELL?.trim() || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  const pending = (async () => {
    let proc: ReturnType<typeof Bun.spawn> | null = null;
    try {
      proc = Bun.spawn({
        cmd: [shell, '-ilc', `printf '%s%s%s' '${SHELL_PATH_START}' "$PATH" '${SHELL_PATH_END}'`],
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'ignore',
        env: augmentedEnv(),
      });
      const child = proc;
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* already exited */
        }
      }, timeoutMs);
      const [out] = await Promise.all([
        new Response(child.stdout as ReadableStream<Uint8Array>).text().catch(() => ''),
        child.exited.catch(() => 0),
      ]);
      clearTimeout(timer);
      return parseShellPathOutput(out);
    } catch {
      return [];
    }
  })();
  shellPathPending = pending.then((dirs) => {
    shellPathDirs = dirs;
    shellPathPending = null;
    return dirs;
  });
  return shellPathPending;
}

export function augmentedPath(basePath: string | undefined = process.env.PATH, extraDirs: string[] = []): string {
  const parts = (basePath ?? '').split(delimiter).filter(Boolean);
  const seen = new Set(parts);
  const tail: string[] = [];
  for (const dir of [...extraDirs, ...(shellPathDirs ?? []), ...commonBinDirs()]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    tail.push(dir);
  }
  return [...parts, ...tail].join(delimiter);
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
  const dirs = [...(opts.extraDirs ?? []), ...augmentedPath(opts.path, []).split(delimiter), ...commonBinDirs(home)];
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
