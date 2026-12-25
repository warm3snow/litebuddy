import { Database } from 'bun:sqlite';
import { dirname } from 'node:path';
import { rmSync } from 'node:fs';
import { ensureDir, paths } from './paths';
import type { Artifact, RunTrace } from './protocol';

export type RunState = 'idle' | 'running' | 'interrupted';

export interface SessionRow {
  id: string;
  provider: string;
  title: string;
  nativeSessionId: string | null;
  language: string | null;
  fresh: boolean;
  createdAt: number;
  runState: RunState;
}

interface MessageRow {
  id: number;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  trace?: RunTrace;
  artifacts?: Artifact[];
}

export class SessionStore {
  private db: Database;

  constructor(file: string = paths.sessionsDb()) {
    if (file !== ':memory:') ensureDir(dirname(file));
    this.db = new Database(file, { create: true });
    this.discardLegacyDb(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        title TEXT NOT NULL,
        native_session_id TEXT,
        language TEXT,
        fresh INTEGER NOT NULL DEFAULT 0,
        run_state TEXT NOT NULL DEFAULT 'idle',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        trace TEXT,
        artifacts TEXT,
        created_at INTEGER NOT NULL
      );
    `);
    try {
      this.db.exec('ALTER TABLE messages ADD COLUMN trace TEXT');
    } catch {
      /* column already exists on new databases */
    }
    try {
      this.db.exec('ALTER TABLE messages ADD COLUMN artifacts TEXT');
    } catch {
      /* column already exists on new databases */
    }
    try {
      this.db.exec('ALTER TABLE sessions ADD COLUMN language TEXT');
    } catch {
      /* column already exists on new databases */
    }
    try {
      this.db.exec('ALTER TABLE sessions ADD COLUMN fresh INTEGER NOT NULL DEFAULT 0');
    } catch {
      /* column already exists on new databases */
    }
  }

  /**
   * Old databases predate run_state and have no migration: discard the file
   * entirely so the schema is recreated empty.
   */
  private discardLegacyDb(file: string): void {
    if (file === ':memory:') return;
    const columns = this.db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    const hasSessions = columns.length > 0;
    if (!hasSessions || columns.some((c) => c.name === 'run_state')) return;
    this.db.close();
    rmSync(file, { force: true });
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    this.db = new Database(file, { create: true });
  }

  create(provider: string, title: string): SessionRow {
    const row: SessionRow = {
      id: crypto.randomUUID(),
      provider,
      title,
      nativeSessionId: null,
      language: null,
      fresh: false,
      createdAt: Date.now(),
      runState: 'idle',
    };
    this.db
      .query('INSERT INTO sessions (id, provider, title, native_session_id, language, fresh, run_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.provider, row.title, row.nativeSessionId, row.language, 0, row.runState, row.createdAt);
    return row;
  }

  get(id: string): SessionRow | null {
    const row = this.db
      .query('SELECT id, provider, title, native_session_id AS nativeSessionId, language, fresh, run_state AS runState, created_at AS createdAt FROM sessions WHERE id = ?')
      .get(id) as (Omit<SessionRow, 'fresh'> & { fresh: number }) | null;
    return row ? { ...row, fresh: Boolean(row.fresh) } : null;
  }

  list(): SessionRow[] {
    const rows = this.db
      .query('SELECT id, provider, title, native_session_id AS nativeSessionId, language, fresh, run_state AS runState, created_at AS createdAt FROM sessions ORDER BY created_at DESC')
      .all() as Array<Omit<SessionRow, 'fresh'> & { fresh: number }>;
    return rows.map((row) => ({ ...row, fresh: Boolean(row.fresh) }));
  }

  setLanguage(id: string, language: string | null): void {
    this.db.query('UPDATE sessions SET language = ? WHERE id = ?').run(language, id);
  }

  setNativeSessionId(id: string, nativeId: string): void {
    this.db.query('UPDATE sessions SET native_session_id = ?, fresh = 0 WHERE id = ?').run(nativeId, id);
  }

  /** Switch the session's agent; the provider-native session id no longer applies. */
  setProvider(id: string, provider: string): void {
    this.db.query('UPDATE sessions SET provider = ?, native_session_id = NULL WHERE id = ?').run(provider, id);
  }

  setRunState(id: string, state: RunState): void {
    this.db.query('UPDATE sessions SET run_state = ? WHERE id = ?').run(state, id);
  }

  /** Mark stale 'running' rows after a restart: with a native id -> 'interrupted', otherwise 'idle'. Returns interrupted ids. */
  recoverInterrupted(): string[] {
    const stale = this.db
      .query("SELECT id, native_session_id AS nativeSessionId FROM sessions WHERE run_state = 'running'")
      .all() as Array<{ id: string; nativeSessionId: string | null }>;
    const interrupted: string[] = [];
    for (const row of stale) {
      if (row.nativeSessionId) {
        this.setRunState(row.id, 'interrupted');
        interrupted.push(row.id);
      } else {
        this.setRunState(row.id, 'idle');
      }
    }
    return interrupted;
  }

  addMessage(sessionId: string, role: 'user' | 'assistant', content: string, trace?: RunTrace, artifacts?: Artifact[]): void {
    if (!this.get(sessionId)) return;
    this.db
      .query('INSERT INTO messages (session_id, role, content, trace, artifacts, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        sessionId,
        role,
        content,
        trace ? JSON.stringify(trace) : null,
        artifacts && artifacts.length ? JSON.stringify(artifacts) : null,
        Date.now()
      );
  }

  messages(sessionId: string): MessageRow[] {
    const rows = this.db
      .query('SELECT id, session_id AS sessionId, role, content, trace, artifacts, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY id ASC')
      .all(sessionId) as Array<Omit<MessageRow, 'trace' | 'artifacts'> & { trace: string | null; artifacts: string | null }>;
    return rows.map(({ trace, artifacts, ...row }) => {
      const out: MessageRow = { ...row };
      if (trace) {
        try {
          out.trace = JSON.parse(trace) as RunTrace;
        } catch {
          /* ignore malformed trace */
        }
      }
      if (artifacts) {
        try {
          const parsed = JSON.parse(artifacts) as Artifact[];
          if (Array.isArray(parsed) && parsed.length) out.artifacts = parsed;
        } catch {
          /* ignore malformed artifacts */
        }
      }
      return out;
    });
  }

  /** Backfill artifacts on the last assistant message (legacy sessions stored before per-message artifacts). */
  setLastAssistantArtifacts(sessionId: string, artifacts: Artifact[]): void {
    if (!artifacts.length) return;
    const row = this.db
      .query("SELECT id FROM messages WHERE session_id = ? AND role = 'assistant' ORDER BY id DESC LIMIT 1")
      .get(sessionId) as { id: number } | null;
    if (!row) return;
    this.db.query('UPDATE messages SET artifacts = ? WHERE id = ?').run(JSON.stringify(artifacts), row.id);
  }

  /**
   * Clear the conversation context: drop all messages and detach the provider-native session.
   * `fresh` forces the next send to start a new provider-native session even with no retried history.
   */
  clear(sessionId: string): boolean {
    if (!this.get(sessionId)) return false;
    this.db.transaction(() => {
      this.db.query('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      this.db
        .query("UPDATE sessions SET native_session_id = NULL, language = NULL, fresh = 1, run_state = 'idle' WHERE id = ?")
        .run(sessionId);
    })();
    return true;
  }

  /** Remove the given user message and everything after it, and detach the provider-native session. */
  rewindToUser(sessionId: string, beforeUserIndex: number): boolean {
    if (!this.get(sessionId)) return false;
    const users = this.db
      .query("SELECT id FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id ASC")
      .all(sessionId) as Array<{ id: number }>;
    if (!Number.isInteger(beforeUserIndex) || beforeUserIndex < 0 || beforeUserIndex >= users.length) return false;
    const targetId = users[beforeUserIndex].id;
    this.db.transaction(() => {
      this.db.query('DELETE FROM messages WHERE session_id = ? AND id >= ?').run(sessionId, targetId);
      this.db.query('UPDATE sessions SET native_session_id = NULL WHERE id = ?').run(sessionId);
      if (beforeUserIndex === 0) {
        this.db.query('UPDATE sessions SET language = NULL, fresh = 1 WHERE id = ?').run(sessionId);
      }
    })();
    return true;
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
