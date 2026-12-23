import { copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Attachment } from './protocol';
import { paths } from './paths';

function sanitizeFilename(name: string): string {
  const base = basename(name.replace(/\\/g, '/')).trim();
  const cleaned = base.replace(/\.\.+/g, '.').replace(/[\u0000-\u001f]/g, '').replace(/^\.+/, '');
  return cleaned || 'file';
}

function uniqueDest(dir: string, filename: string): string {
  const dot = filename.lastIndexOf('.');
  const stem = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot) : '';
  let candidate = join(dir, filename);
  let i = 2;
  while (existsSync(candidate)) {
    candidate = join(dir, `${stem} (${i})${ext}`);
    i++;
  }
  return candidate;
}

export class Workspace {
  ensure(): void {
    paths.workspaceDir();
    paths.tmpDir();
    paths.logsDir();
    paths.hooksDir();
  }

  workspaceDir(): string {
    return paths.workspaceDir();
  }

  uploadsDir(sessionId: string): string {
    return paths.uploadsDir(sessionId);
  }

  outputsDir(sessionId: string): string {
    return paths.outputsDir(sessionId);
  }

  /** Copy user-provided files into uploads/<sessionId>/ without modifying originals */
  async stageUploads(sessionId: string, attachments: Attachment[]): Promise<Attachment[]> {
    if (!attachments.length) return [];
    const dir = paths.uploadsDir(sessionId);
    const result: Attachment[] = [];
    for (const att of attachments) {
      try {
        if (!att.path || !existsSync(att.path)) {
          result.push(att);
          continue;
        }
        const base = sanitizeFilename(att.name || basename(att.path));
        const dest = uniqueDest(dir, base);
        await copyFile(att.path, dest);
        result.push({ ...att, name: basename(dest), path: dest });
      } catch {
        result.push(att);
      }
    }
    return result;
  }

  /** Remove files in tmp/ older than maxAgeDays (never touches uploads/outputs) */
  async cleanupTmp(maxAgeDays = 7): Promise<number> {
    const { readdir, stat, unlink } = await import('node:fs/promises');
    const dir = paths.tmpDir();
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    let removed = 0;
    try {
      for (const name of await readdir(dir)) {
        const file = join(dir, name);
        try {
          const st = await stat(file);
          if (st.isFile() && st.mtimeMs < cutoff) {
            await unlink(file);
            removed++;
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return removed;
  }
}
