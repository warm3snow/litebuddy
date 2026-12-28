import { existsSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Artifact, ArtifactKind } from './protocol';
import { dataDir } from './paths';

const KIND_BY_EXT: Record<string, ArtifactKind> = {
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.svg': 'image',
  '.heic': 'image',
  '.pdf': 'pdf',
  '.doc': 'doc',
  '.docx': 'doc',
  '.txt': 'doc',
  '.md': 'doc',
  '.rtf': 'doc',
  '.xls': 'sheet',
  '.xlsx': 'sheet',
  '.csv': 'sheet',
  '.tsv': 'sheet',
  '.ppt': 'slide',
  '.pptx': 'slide',
  '.key': 'slide',
  '.js': 'code',
  '.ts': 'code',
  '.tsx': 'code',
  '.jsx': 'code',
  '.py': 'code',
  '.go': 'code',
  '.rs': 'code',
  '.java': 'code',
  '.json': 'code',
  '.html': 'code',
  '.css': 'code',
  '.sh': 'code',
  '.zip': 'archive',
  '.tar': 'archive',
  '.gz': 'archive',
  '.tgz': 'archive',
  '.rar': 'archive',
  '.7z': 'archive',
  '.mp3': 'audio',
  '.wav': 'audio',
  '.m4a': 'audio',
  '.flac': 'audio',
  '.mp4': 'video',
  '.mov': 'video',
  '.mkv': 'video',
  '.webm': 'video',
};

export function artifactKind(name: string): ArtifactKind {
  return KIND_BY_EXT[extname(name).toLowerCase()] ?? 'other';
}

function isInside(p: string, root: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function htmlToText(input: string): string {
  return input
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function collectFiles(dir: string, out: Array<{ path: string; mtime: number }>, depth = 0): void {
  if (depth > 3) return;
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) collectFiles(full, out, depth + 1);
    else if (st.isFile()) out.push({ path: full, mtime: st.mtimeMs });
  }
}

function extractPathCandidates(text: string): string[] {
  const home = homedir();
  const base = dataDir();
  const cleaned = htmlToText(text);
  const re = /(?:~|\$HOME|\/Users\/[^/\s"'<>`]+)\/\.litebuddy\/[^\s"'<>`]+/g;
  const candidates: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned))) {
    let raw = m[0].replace(/[.,;:!?)\]"'`]+$/g, '');
    if (!raw) continue;
    if (raw.startsWith('~/.litebuddy/')) raw = join(base, raw.slice('~/.litebuddy/'.length));
    else if (raw.startsWith('$HOME/.litebuddy/')) raw = join(base, raw.slice('$HOME/.litebuddy/'.length));
    else if (raw.startsWith('~/')) raw = join(home, raw.slice(2));
    else if (raw.startsWith('$HOME/')) raw = join(home, raw.slice(6));
    candidates.push(raw);
  }
  return candidates;
}

interface CollectArtifactsOptions {
  sessionId: string;
  outputsDir?: string;
  texts?: string[];
  limit?: number;
}

/** Snapshot existing files under the session outputs directory (real path -> mtime:size) before a run. */
export function snapshotOutputFiles(dir?: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!dir || !existsSync(dir)) return out;
  const files: Array<{ path: string; mtime: number }> = [];
  collectFiles(dir, files);
  for (const f of files) {
    try {
      const real = realpathSync(f.path);
      const st = statSync(real);
      out.set(real, `${st.mtimeMs}:${st.size}`);
    } catch {
      /* ignore inaccessible files */
    }
  }
  return out;
}

interface CollectTurnArtifactsOptions extends CollectArtifactsOptions {
  before: Map<string, string>;
}

/** Artifacts created or modified during the current run (not left over from earlier turns). */
export function collectTurnArtifacts(opts: CollectTurnArtifactsOptions): Artifact[] {
  const all = collectArtifacts(opts);
  const items: Artifact[] = [];
  for (const a of all) {
    try {
      const st = statSync(a.path);
      if (opts.before.get(a.path) === `${st.mtimeMs}:${st.size}`) continue;
      items.push(a);
    } catch {
      /* file vanished; skip */
    }
  }
  return items;
}

/**
 * Collect artifacts for this conversation:
 * 1) files under the session outputs directory (recursive, newest first);
 * 2) local ~/.litebuddy/... paths mentioned in answer text.
 * Only accept real files inside the litebuddy data directory so arbitrary system paths never become clickable artifacts.
 */
export function collectArtifacts(opts: CollectArtifactsOptions): Artifact[] {
  const root = resolve(dataDir());
  let rootReal = root;
  try {
    rootReal = realpathSync(root);
  } catch {
    /* Data directory may not exist yet; validate against the resolved path */
  }
  const limit = opts.limit ?? 20;
  const found = new Map<string, Artifact>();
  const add = (absPath: string): void => {
    if (found.size >= limit) return;
    try {
      const real = realpathSync(absPath);
      if (!isInside(real, rootReal) && !isInside(real, root)) return;
      const st = statSync(real);
      if (!st.isFile()) return;
      if (found.has(real)) return;
      const name = basename(real);
      found.set(real, { path: real, name, kind: artifactKind(name), size: st.size, mtimeMs: st.mtimeMs });
    } catch {
      /* Ignore missing or inaccessible files */
    }
  };

  const outputsDir = opts.outputsDir ?? join(root, 'outputs', opts.sessionId);
  if (existsSync(outputsDir)) {
    const files: Array<{ path: string; mtime: number }> = [];
    collectFiles(outputsDir, files);
    files.sort((a, b) => b.mtime - a.mtime);
    for (const f of files) add(f.path);
  }

  for (const text of opts.texts ?? []) {
    if (!text) continue;
    for (const candidate of extractPathCandidates(text)) add(candidate);
  }
  return [...found.values()].sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
}

/**
 * Delete one artifact file. Only regular files inside the user-content roots
 * (outputs/, uploads/, workspace/) under the litebuddy data directory may be
 * removed, so internal state (sessions.db, SOUL.md, config.json, ...) is safe.
 */
export function deleteArtifact(absPath: string): void {
  const root = resolve(dataDir());
  let rootReal = root;
  try {
    rootReal = realpathSync(root);
  } catch {
    throw new Error('Data directory not found');
  }
  let real: string;
  try {
    real = realpathSync(absPath);
  } catch {
    throw new Error('File not found');
  }
  const allowedRoots = ['outputs', 'uploads', 'workspace'].map((name) => join(rootReal, name));
  const allowed = allowedRoots.some((dir) => {
    if (!isInside(real, dir) || real === dir) return false;
    try {
      return isInside(real, realpathSync(dir));
    } catch {
      return false;
    }
  });
  if (!allowed) throw new Error('Not allowed to delete this file');
  let st;
  try {
    st = statSync(real);
  } catch {
    throw new Error('File not found');
  }
  if (!st.isFile()) throw new Error('Not a file');
  try {
    unlinkSync(real);
  } catch (err) {
    throw new Error(err instanceof Error ? err.message : 'Unable to delete file');
  }
}
