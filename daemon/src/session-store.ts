import { Database } from 'bun:sqlite';
import { dirname } from 'node:path';
import { ensureDir, paths } from './paths';
import type { RunTrace } from './protocol';

export interface SessionRow {
  id: string;
  provider: string;
  title: string;
  nativeSessionId: string | null;
  createdAt: number;
}

export interface MessageRow {
  id: number;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  trace?: RunTrace;
}

export class SessionStore {
  private db: Database;

  constructor(file: string = paths.sessionsDb()) {
    if (file !== ':memory:') ensureDir(dirname(file));
    this.db = new Database(file, { create: true });
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        title TEXT NOT NULL,
        native_session_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        trace TEXT,
        created_at INTEGER NOT NULL
      );
    `);
    try {
      this.db.exec('ALTER TABLE messages ADD COLUMN trace TEXT');
    } catch {
      /* column already exists on new databases */
    }
  }

  create(provider: string, title: string): SessionRow {
    const row: SessionRow = { id: crypto.randomUUID(), provider, title, nativeSessionId: null, createdAt: Date.now() };
    this.db
      .query('INSERT INTO sessions (id, provider, title, native_session_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.provider, row.title, row.nativeSessionId, row.createdAt);
    return row;
  }

  get(id: string): SessionRow | null {
    const row = this.db
      .query('SELECT id, provider, title, native_session_id AS nativeSessionId, created_at AS createdAt FROM sessions WHERE id = ?')
      .get(id) as SessionRow | null;
    return row ?? null;
  }

  list(): SessionRow[] {
    return this.db
      .query('SELECT id, provider, title, native_session_id AS nativeSessionId, created_at AS createdAt FROM sessions ORDER BY created_at DESC')
      .all() as SessionRow[];
  }

  setNativeSessionId(id: string, nativeId: string): void {
    this.db.query('UPDATE sessions SET native_session_id = ? WHERE id = ?').run(nativeId, id);
  }

  addMessage(sessionId: string, role: 'user' | 'assistant', content: string, trace?: RunTrace): void {
    if (!this.get(sessionId)) return;
    this.db
      .query('INSERT INTO messages (session_id, role, content, trace, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, role, content, trace ? JSON.stringify(trace) : null, Date.now());
  }

  messages(sessionId: string): MessageRow[] {
    const rows = this.db
      .query('SELECT id, session_id AS sessionId, role, content, trace, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY id ASC')
      .all(sessionId) as Array<Omit<MessageRow, 'trace'> & { trace: string | null }>;
    return rows.map(({ trace, ...row }) => {
      if (!trace) return row;
      try {
        return { ...row, trace: JSON.parse(trace) as RunTrace };
      } catch {
        return row;
      }
    });
  }

  delete(id: string): void {
    this.db.query('DELETE FROM messages WHERE session_id = ?').run(id);
    this.db.query('DELETE FROM sessions WHERE id = ?').run(id);
  }

  deleteAll(): void {
    this.db.exec('DELETE FROM messages; DELETE FROM sessions;');
  }

  close(): void {
    this.db.close();
  }
}
