import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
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
    let raw = m[0].replace(/[.,;:!?，。；：！？)）\]】"'`]+$/g, '');
    if (!raw) continue;
    if (raw.startsWith('~/.litebuddy/')) raw = join(base, raw.slice('~/.litebuddy/'.length));
    else if (raw.startsWith('$HOME/.litebuddy/')) raw = join(base, raw.slice('$HOME/.litebuddy/'.length));
    else if (raw.startsWith('~/')) raw = join(home, raw.slice(2));
    else if (raw.startsWith('$HOME/')) raw = join(home, raw.slice(6));
    candidates.push(raw);
  }
  return candidates;
}

export interface CollectArtifactsOptions {
  sessionId: string;
  outputsDir?: string;
  texts?: string[];
  limit?: number;
}

/**
 * 收集本次对话的产物：
 * 1) 会话 outputs 目录下的文件（递归、按修改时间倒序）；
 * 2) 回答文本中提到的 ~/.litebuddy/... 本地文件路径。
 * 仅接受 litebuddy 数据目录内真实存在的文件，避免把任意系统路径变成可点击产物。
 */
export function collectArtifacts(opts: CollectArtifactsOptions): Artifact[] {
  const root = resolve(dataDir());
  let rootReal = root;
  try {
    rootReal = realpathSync(root);
  } catch {
    /* 数据目录尚未创建时仍按 resolve 路径校验 */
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
      found.set(real, { path: real, name, kind: artifactKind(name), size: st.size });
    } catch {
      /* 文件不存在或不可访问时忽略 */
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
  return [...found.values()];
}
