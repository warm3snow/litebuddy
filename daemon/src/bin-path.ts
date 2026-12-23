import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * macOS GUI 应用（Finder / Dock / DMG 启动）默认 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，
 * 不包含 /usr/local/bin、~/.local/bin 等常见 CLI 安装目录。这里统一补齐，
 * 既用于检测 Agent CLI，也用于 spawn 时传给子进程（脚本型 CLI 的 shebang #!/usr/bin/env node 需要）。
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
    // 注意：Bun 在 macOS 上 accessSync(file, X_OK) 对 0644 文件也会通过，这里直接检查执行位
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

/** 用补齐后的 PATH 运行 `--version`，避免脚本型 CLI 的 `#!/usr/bin/env node` 找不到 node */
export function readVersion(bin: string, timeoutMs = 5000): string | undefined {
  try {
    const proc = Bun.spawnSync({
      cmd: [bin, '--version'],
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: timeoutMs,
      env: augmentedEnv(),
    });
    const out = proc.stdout.toString().trim();
    return out.split('\n')[0] || undefined;
  } catch {
    return undefined;
  }
}

