#!/usr/bin/env bun
/**
 * Release helper: keep the version string in sync across code, docs, site and CI.
 *
 *   bun run scripts/release.ts check
 *   bun run scripts/release.ts bump 0.1.11 [--date 2027-01-01]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const VERSION_RE = /^\d+\.\d+\.\d+$/;

function read(rel: string): string {
  return readFileSync(join(root, rel), 'utf8');
}

function write(rel: string, text: string): void {
  writeFileSync(join(root, rel), text);
}

function currentVersion(): string {
  const pkg = JSON.parse(read('package.json')) as { version?: string };
  return String(pkg.version || '');
}

/** Files whose version string is replaced verbatim on bump and checked on check. */
const VERSION_FILES = [
  'package.json',
  'daemon/package.json',
  'app/package.json',
  'app/src-tauri/tauri.conf.json',
  'app/src-tauri/Cargo.toml',
  'app/src-tauri/Cargo.lock',
  'daemon/src/protocol.ts',
  'daemon/src/mcp-server.ts',
  'scripts/build.sh',
  '.github/workflows/release.yml',
  'app/src/index.html',
  'README.md',
  'README.zh-CN.md',
  'site/index.html',
  'site/llms.txt',
  'site/llms-full.txt',
];

/** Cargo.lock contains third-party crates whose versions can match ours; only rewrite the app package entry. */
const CARGO_LOCK_PKG = /(name = "litebuddy"\nversion = ")([^"]+)(")/;

function bumpFile(rel: string, text: string, prev: string, next: string): string | null {
  if (rel === 'app/src-tauri/Cargo.lock') {
    const m = CARGO_LOCK_PKG.exec(text);
    if (!m || m[2] !== prev) return null;
    return text.replace(CARGO_LOCK_PKG, `$1${next}$3`);
  }
  if (!text.includes(prev)) return null;
  return text.split(prev).join(next);
}

function hasVersion(rel: string, text: string, version: string): boolean {
  if (rel === 'app/src-tauri/Cargo.lock') {
    const m = CARGO_LOCK_PKG.exec(text);
    return Boolean(m && m[2] === version);
  }
  return text.includes(version);
}

function check(): number {
  const version = currentVersion();
  const problems: string[] = [];
  if (!VERSION_RE.test(version)) problems.push(`package.json has an invalid version: ${version}`);
  for (const rel of VERSION_FILES) {
    if (!existsSync(join(root, rel))) {
      problems.push(`${rel}: file is missing`);
      continue;
    }
    const text = read(rel);
    if (!hasVersion(rel, text, version)) problems.push(`${rel}: version ${version} not found`);
  }
  const changelog = read('CHANGELOG.md');
  if (!new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(changelog)) {
    problems.push(`CHANGELOG.md: missing a "## [${version}]" section`);
  }
  if (problems.length) {
    console.error(`Version check failed for ${version}:`);
    for (const p of problems) console.error(`  - ${p}`);
    return 1;
  }
  console.log(`Version check passed for ${version} (${VERSION_FILES.length} files + CHANGELOG.md)`);
  return 0;
}

function bump(next: string, date: string): number {
  if (!VERSION_RE.test(next)) {
    console.error(`Invalid version "${next}" (expected x.y.z)`);
    return 1;
  }
  const prev = currentVersion();
  if (prev === next) {
    console.error(`Already at ${next}`);
    return 1;
  }
  for (const rel of VERSION_FILES) {
    if (!existsSync(join(root, rel))) continue;
    const text = read(rel);
    const updated = bumpFile(rel, text, prev, next);
    if (updated === null) {
      console.warn(`skipped ${rel}: ${prev} not found`);
      continue;
    }
    write(rel, updated);
  }
  const changelog = read('CHANGELOG.md');
  if (!new RegExp(`^## \\[${next.replace(/\./g, '\\.')}\\]`, 'm').test(changelog)) {
    const entry = `## [${next}] - ${date}\n\n### Added\n\n### Changed\n\n### Fixed\n\n### Release artifacts\n\n- \`litebuddy-${next}-macos-arm64.dmg\`\n- \`litebuddy-${next}-macos-x64.dmg\`\n- \`litebuddy-${next}-linux-x64.deb\`\n- \`litebuddy-${next}-linux-x64.AppImage\`\n- \`litebuddy-${next}-windows-x64-setup.exe\`\n\n`;
    const marker = /^## \[/m.exec(changelog);
    const at = marker ? marker.index : changelog.length;
    write('CHANGELOG.md', changelog.slice(0, at) + entry + changelog.slice(at));
  }
  const sitemap = read('site/sitemap.xml');
  if (sitemap.includes('<lastmod>')) {
    write('site/sitemap.xml', sitemap.replace(/<lastmod>[^<]+<\/lastmod>/, `<lastmod>${date}</lastmod>`));
  }
  console.log(`Bumped ${prev} -> ${next}. Fill in CHANGELOG.md, then run the version check and commit/tag.`);
  return 0;
}

const [cmd, arg, ...rest] = process.argv.slice(2);
if (cmd === 'check') {
  process.exit(check());
} else if (cmd === 'bump' && arg) {
  const dateIdx = rest.indexOf('--date');
  const date = dateIdx >= 0 ? rest[dateIdx + 1] : new Date().toISOString().slice(0, 10);
  process.exit(bump(arg, date));
} else {
  console.error('Usage: bun run scripts/release.ts check | bump <x.y.z> [--date YYYY-MM-DD]');
  process.exit(1);
}
