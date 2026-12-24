# Interrupted Run Recovery Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** When the daemon restarts mid-run, mark the in-flight session as `interrupted` and let the user continue it with full provider-native context (`--resume`) via a UI button.

**Architecture:** SQLite `sessions.run_state` column tracks `idle`/`running`/`interrupted` (a row stuck on `running` after a crash means the run was in flight). On startup the daemon marks stale `running` rows as `interrupted` (or falls back to `idle` when there is no native session id). A new `session.continue` client command resumes via the existing `buildTurn` resume path, sharing the extracted run body of `send()`. The UI renders a banner with a 「继续任务」 button.

**Tech Stack:** Bun + TypeScript daemon, `bun:sqlite`, zod protocol schema, vanilla JS UI (app/src).

**Design doc:** `docs/plans/2026-12-24-interrupted-run-recovery-design.md`

**Note:** No old-data migration — per user decision, a sessions DB lacking `run_state` is deleted and recreated.

**Test command:** `cd daemon && bun test`

---

### Task 1: SessionStore — `run_state` column, old-DB discard, state transitions, startup recovery

**Files:**
- Modify: `daemon/src/session-store.ts`
- Test: `daemon/test/store.test.ts` (add a `describe('SessionStore run_state')` block at the end)

**Step 1: Write failing tests**

Append to `daemon/test/store.test.ts` (check existing imports at the top of the file first — it already imports `SessionStore`; add `existsSync`, `mkdtempSync`, `rmSync` from `node:fs`, `tmpdir` from `node:os`, `join` from `node:path`, and `Database` from `bun:sqlite` if missing):

```ts
describe('SessionStore run_state', () => {
  test('new session defaults to idle and setRunState transitions persist', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-'));
    const store = new SessionStore(join(dir, 'sessions.db'));
    const s = store.create('codebuddy', 't');
    expect(s.runState).toBe('idle');
    store.setRunState(s.id, 'running');
    expect(store.get(s.id)?.runState).toBe('running');
    store.setRunState(s.id, 'idle');
    expect(store.get(s.id)?.runState).toBe('idle');
    store.close();
  });

  test('recoverInterrupted marks stale running with native id as interrupted, without native id falls back to idle', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-'));
    const store = new SessionStore(join(dir, 'sessions.db'));
    const a = store.create('codebuddy', 'a');
    const b = store.create('codebuddy', 'b');
    const c = store.create('codebuddy', 'c');
    for (const s of [a, b, c]) store.setRunState(s.id, 'running');
    store.setNativeSessionId(a.id, 'native-a');
    // b has no native id, c neither
    const interrupted = store.recoverInterrupted();
    expect(interrupted).toEqual([a.id]);
    expect(store.get(a.id)?.runState).toBe('interrupted');
    expect(store.get(b.id)?.runState).toBe('idle');
    expect(store.get(c.id)?.runState).toBe('idle');
    // Second call is a no-op
    expect(store.recoverInterrupted()).toEqual([]);
    store.close();
  });

  test('an old database without run_state column is discarded and recreated empty', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lb-store-old-'));
    const file = join(dir, 'sessions.db');
    // Simulate an old DB: create schema WITHOUT run_state and insert a row
    const legacy = new Database(file, { create: true });
    legacy.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL, native_session_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);
    legacy.query("INSERT INTO sessions (id, provider, title, native_session_id, created_at) VALUES ('old', 'codebuddy', 'old', NULL, 1)").run();
    legacy.close();

    const store = new SessionStore(file);
    expect(store.list()).toEqual([]); // old data discarded
    const s = store.create('codebuddy', 'fresh');
    expect(s.runState).toBe('idle');
    store.close();
  });
});
```

**Step 2: Run tests to verify they fail**

Run: `cd daemon && bun test test/store.test.ts`
Expected: FAIL — `runState` does not exist, `recoverInterrupted` is not a function.

**Step 3: Implement**

In `daemon/src/session-store.ts`:

1. Add `'idle' | 'running' | 'interrupted'` as type `RunState` (export it).
2. `SessionRow` gains `runState: RunState`.
3. Constructor: after opening the DB, check whether a `sessions` table already exists without a `run_state` column; if so, close, delete the DB file (plus `-wal`/`-shm`), reopen, and let the fresh `CREATE TABLE` (which includes `run_state`) run. For `:memory:` skip the discard. Concretely, restructure the constructor:

```ts
import { Database } from 'bun:sqlite';
import { dirname } from 'node:path';
import { rmSync } from 'node:fs';
import { ensureDir, paths } from './paths';
import type { RunTrace } from './protocol';

export type RunState = 'idle' | 'running' | 'interrupted';

export interface SessionRow {
  id: string;
  provider: string;
  title: string;
  nativeSessionId: string | null;
  createdAt: number;
  runState: RunState;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    title TEXT NOT NULL,
    native_session_id TEXT,
    created_at INTEGER NOT NULL,
    run_state TEXT NOT NULL DEFAULT 'idle'
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    trace TEXT,
    created_at INTEGER NOT NULL
  );
`;

export class SessionStore {
  private db: Database;

  constructor(file: string = paths.sessionsDb()) {
    if (file !== ':memory:') ensureDir(dirname(file));
    this.db = new Database(file, { create: true });
    this.discardLegacyDb(file);
    this.db.exec(SCHEMA);
    try {
      this.db.exec('ALTER TABLE messages ADD COLUMN trace TEXT');
    } catch {
      /* column already exists on new databases */
    }
  }

  /** Old DBs without run_state are discarded per design (no migration). */
  private discardLegacyDb(file: string): void {
    if (file === ':memory:') return;
    const cols = this.db.query("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
    if (!cols.length || cols.some((c) => c.name === 'run_state')) return;
    this.db.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
    this.db = new Database(file, { create: true });
  }
```

4. Update `create()` to include `runState: 'idle'` in the row and the INSERT (`run_state` column), and all SELECTs (`get`, `list`) to select `run_state AS runState`.
5. Add:

```ts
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
```

**Step 4: Run tests to verify they pass**

Run: `cd daemon && bun test test/store.test.ts`
Expected: PASS (including pre-existing tests — `sessions.test.ts` uses `SessionStore(':memory:')`, whose rows now carry `runState`).

**Step 5: Commit**

```bash
git add daemon/src/session-store.ts daemon/test/store.test.ts
git commit -m "feat(daemon): track session run_state and discard legacy DBs without it"
```

---

### Task 2: SessionManager — extract run body, set `run_state` around runs

**Files:**
- Modify: `daemon/src/sessions.ts`
- Test: `daemon/test/sessions.test.ts`

**Step 1: Write failing test**

Add to `daemon/test/sessions.test.ts` inside `describe('SessionManager')`:

```ts
  test('run_state goes running during a run and back to idle afterwards', async () => {
    const { manager, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    expect(store.get(sid)?.runState).toBe('running');
    manager.cancel(sid);
    await pending;
    expect(store.get(sid)?.runState).toBe('idle');
  });
```

**Step 2: Run to verify failure**

Run: `cd daemon && bun test test/sessions.test.ts`
Expected: FAIL — `runState` is undefined (store has the column but `send()` never sets it; it stays `'idle'`).

**Step 3: Implement**

In `daemon/src/sessions.ts`:

1. Import `RunState` type from `./session-store` if needed (only `setRunState` calls are needed actually — no new import beyond `SessionRow` already imported).
2. Extract the body of `send()` into a private `execute()` method. New `send()` keeps only: session lookup/creation, provider resolution, busy check, attachment staging, `priorMessages` capture, `addMessage('user')`, then delegates:

```ts
  private async execute(
    sid: string,
    session: SessionRow,
    provider: AgentProvider,
    providerId: string,
    text: string,
    attachments: Attachment[],
    priorMessages: Array<{ role: 'user' | 'assistant'; content: string }>,
  ): Promise<void> {
    const { broadcast } = this.opts;
    const round = session.nativeSessionId ? 1 : 0;
    // A rewound session keeps its retained messages in our DB but needs a fresh provider-native session,
    // so start a new CLI session and replay the retained transcript as context.
    const replayed = round === 0 && priorMessages.length > 0;
    const cliSessionId = session.nativeSessionId || (replayed ? crypto.randomUUID() : sid);

    this.opts.store.setRunState(sid, 'running');
    try {
      // ... everything from `broadcast({ type: 'session.state', ... running: true })`
      // through the existing try/catch block, unchanged ...
    } finally {
      this.running.delete(sid);
      this.opts.store.setRunState(sid, 'idle');
    }
  }
```

   Notes for the moved code:
   - The `finally` in the moved code currently contains `this.running.delete(sid)` — add `setRunState(sid, 'idle')` there (both the normal path and the catch path flow through this single `finally`; the existing inner try/catch stays as-is).
   - The two `broadcast({ type: 'session.state', ... })` calls inside the moved code: add `runState: 'running'` to the first and `runState: 'idle'` to the one with `running: false`. (The `session.state` broadcast in the catch branch also gets `runState: 'idle'`.)
   - `const { broadcast } = this.opts;` stays inside `execute`; `send()` no longer needs it except for its own error broadcasts.
   - Import `Attachment` type — already imported in `sessions.ts` via protocol import; verify.
   - `AgentProvider` type is already imported (`providers/types`).

   New `send()` tail:

```ts
    let attachments = req.attachments ?? [];
    if (attachments.length) {
      attachments = await this.opts.workspace.stageUploads(sid, attachments);
    }
    const priorMessages = this.opts.store.messages(sid);
    this.opts.store.addMessage(sid, 'user', req.text);

    await this.execute(sid, session, provider, providerId, req.text, attachments, priorMessages);
    return sid;
```

   (Drop the now-duplicated `const round = ...` / `replayed` / `cliSessionId` / `text = replayed ? ...` lines from `send()` — the replay text computation `withConversationHistory(priorMessages, req.text)` moves into `execute`: `const runText = replayed ? withConversationHistory(priorMessages, text) : text;` and use `runText` in `buildTurn`.)

3. `send()` keeps returning `sid` (string) — `execute` returns void.

**Step 4: Run tests to verify pass**

Run: `cd daemon && bun test test/sessions.test.ts`
Expected: PASS — all existing tests plus the new one.

**Step 5: Commit**

```bash
git add daemon/src/sessions.ts daemon/test/sessions.test.ts
git commit -m "feat(daemon): mark session running/idle around run execution (extract execute())"
```

---

### Task 3: SessionManager — `continue()`

**Files:**
- Modify: `daemon/src/sessions.ts`
- Test: `daemon/test/sessions.test.ts`

**Step 1: Write failing tests**

```ts
  test('continue resumes the native session without appending a user message', async () => {
    const { manager, store, turns, msgs } = setup();
    const sid = await manager.send({ text: 'interrupted task', provider: 'fake' });
    store.setRunState(sid, 'interrupted');
    await manager.continue(sid);
    expect(turns[1].round).toBe(1);
    expect(turns[1].sessionId).toBe('native-1');
    expect(turns[1].text).toContain('interrupted');
    expect(store.messages(sid).map((m) => m.role)).toEqual(['user', 'assistant', 'assistant']);
    expect(store.get(sid)?.runState).toBe('idle');
    expect(msgs.some((m) => m.type === 'run.end' && m.ok === true)).toBe(true);
  });

  test('continue on a non-interrupted session is rejected with invalid_state', async () => {
    const { manager, msgs } = setup();
    const sid = await manager.send({ text: 'done', provider: 'fake' });
    await manager.continue(sid);
    expect(msgs.some((m) => m.type === 'error' && m.code === 'invalid_state')).toBe(true);
  });

  test('continue on unknown session errors with session_not_found', async () => {
    const { manager, msgs } = setup();
    await manager.continue('missing');
    expect(msgs.some((m) => m.type === 'error' && m.code === 'session_not_found')).toBe(true);
  });

  test('continue while running errors with busy', async () => {
    const { manager, msgs, store } = setup('setTimeout(() => {}, 10000);');
    const pending = manager.send({ text: 'slow', provider: 'fake' });
    await waitFor(() => store.list().length === 1 && manager.isRunning(store.list()[0].id));
    const sid = store.list()[0].id;
    store.setRunState(sid, 'interrupted'); // simulate; running map still has it
    await manager.continue(sid);
    expect(msgs.some((m) => m.type === 'error' && m.code === 'busy')).toBe(true);
    manager.cancel(sid);
    await pending;
  });
```

**Step 2: Run to verify failure**

Run: `cd daemon && bun test test/sessions.test.ts`
Expected: FAIL — `manager.continue` is not a function.

**Step 3: Implement**

In `daemon/src/sessions.ts`, add a module-level constant and the method:

```ts
const CONTINUE_PROMPT =
  'The previous run was interrupted by an app restart. Continue the task from where it stopped.';
```

```ts
  async continue(sessionId: string): Promise<string> {
    const session = this.opts.store.get(sessionId);
    if (!session) {
      this.opts.broadcast({ type: 'error', code: 'session_not_found', message: 'Session not found' });
      return sessionId;
    }
    if (this.running.has(sessionId)) {
      this.opts.broadcast({ type: 'error', code: 'busy', message: 'This session is already running' });
      return sessionId;
    }
    if (session.runState !== 'interrupted') {
      this.opts.broadcast({ type: 'error', code: 'invalid_state', message: 'Session is not interrupted' });
      return sessionId;
    }
    const provider = this.opts.providers.get(session.provider);
    if (!provider) {
      this.opts.broadcast({ type: 'error', code: 'provider_unavailable', message: `Provider not found: ${session.provider}` });
      return sessionId;
    }
    const priorMessages = this.opts.store.messages(sessionId);
    await this.execute(sessionId, session, provider, session.provider, CONTINUE_PROMPT, [], priorMessages);
    return sessionId;
  }
```

Note: no `addMessage('user')` — the interrupted run's user message is already the last message, so `priorMessages` is passed for the (unused, since round=1) replay path and `execute` needs nothing else. The `run.start` broadcast in `execute` will make the UI show a running state for the continued run.

Also: `execute` broadcasts `run.start`; the existing notification/assistant-message/trace handling applies unchanged.

**Step 4: Run tests to verify pass**

Run: `cd daemon && bun test test/sessions.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add daemon/src/sessions.ts daemon/test/sessions.test.ts
git commit -m "feat(daemon): continue an interrupted session via native resume"
```

---

### Task 4: Protocol + main.ts wiring (`session.continue`, `runState` in state messages, startup recovery)

**Files:**
- Modify: `daemon/src/protocol.ts`
- Modify: `daemon/src/main.ts`
- Test: run the whole daemon suite (server tests exercise the schema)

**Step 1: Protocol changes** (`daemon/src/protocol.ts`)

1. `SessionSummary` gains `runState: 'idle' | 'running' | 'interrupted'` (use the literal union inline or import `RunState` type from `./session-store` — protocol.ts must stay dependency-light; inline the union).
2. `session.state` ServerMsg gains `runState: 'idle' | 'running' | 'interrupted'`.
3. `ClientMsgSchema` gains:

```ts
  z.object({ type: z.literal('session.continue'), sessionId: z.string().min(1) }),
```

**Step 2: main.ts wiring** (`daemon/src/main.ts`)

1. Startup recovery — right after `const store = new SessionStore();` (before the server starts; no client is connected yet, so clients learn the state via `session.list` / `session.resume`):

```ts
store.recoverInterrupted();
```

2. `sessionSummaries()` gains `runState`:

```ts
return sessions.list().map((s) => ({ id: s.id, provider: s.provider, title: s.title, running: sessions.isRunning(s.id), runState: s.runState, createdAt: s.createdAt }));
```

   But `sessions.list()` returns `SessionRow` — `runState` comes along automatically once Task 1 is done.

3. `session.state` broadcasts in `main.ts` (`session.create` at ~line 175 and `session.resume` at ~line 184) gain `runState: s.runState`.
4. New handler case:

```ts
      case 'session.continue':
        sessions
          .continue(msg.sessionId)
          .catch((err) => broadcast({ type: 'error', code: 'internal', message: err instanceof Error ? err.message : String(err) }));
        break;
```

**Step 3: Run the whole daemon suite**

Run: `cd daemon && bun test`
Expected: PASS. If `test/server.test.ts` asserts on `session.state` shapes, update the expectation to include `runState`.

**Step 4: Commit**

```bash
git add daemon/src/protocol.ts daemon/src/main.ts
git commit -m "feat(daemon): wire session.continue command and startup interruption recovery"
```

---

### Task 5: UI — interrupted banner with 「继续任务」 button

**Files:**
- Modify: `app/src/js/app.js`
- Modify: `app/src/style.css`

**Step 1: app.js changes**

1. In the `session.state` handler (~line 626): carry `runState` into the session item:

```ts
const item = { id: msg.sessionId, provider: msg.provider, title: msg.title, running: msg.running, runState: msg.runState || 'idle', createdAt: prev ? prev.createdAt : Date.now() };
```

2. In the `run.start` handler (~line 637): remove any existing banner and mark the active session running:

```ts
transport.on('run.start', (msg) => {
  activeSessionId = msg.sessionId;
  store.state.running = true;
  composer.setBusy(true);
  removeInterruptedBanner();
  // ... existing body
});
```

3. Add helpers near `requestRewind` (~line 326):

```ts
function activeSessionRunState() {
  const s = store.state.sessions.find((x) => x.id === activeSessionId);
  return s?.runState || 'idle';
}

function removeInterruptedBanner() {
  document.querySelector('.interrupted-banner')?.remove();
}

function continueInterruptedRun() {
  if (!activeSessionId || store.state.running) return;
  transport.send({ type: 'session.continue', sessionId: activeSessionId });
}
```

4. In `renderHistory(sessionId, messages, artifacts)` (~line 336): after rendering all messages (after the artifacts slot block), if this session is interrupted, append the banner:

```ts
  if (activeSessionRunState() === 'interrupted') {
    const banner = document.createElement('div');
    banner.className = 'interrupted-banner';
    banner.innerHTML = `<span>上次运行被应用重启中断</span><button type="button" class="interrupted-continue">继续任务</button>`;
    banner.querySelector('button')?.addEventListener('click', continueInterruptedRun);
    chat.append(banner);
    scrollBottom(chat);
  }
```

   Note: `renderHistory` early-returns when `activeSessionId !== sessionId`, so the lookup is safe. The banner is also re-created correctly when the user switches sessions back and forth.

5. In the `error` handler (~line 688): reset busy on `invalid_state` like `busy` does (continue rejected because another client started first):

```ts
    if (msg.code === 'busy' || msg.code === 'invalid_state') {
      stopRequested = false;
      store.state.running = false;
      composer.setBusy(false);
    }
```

6. Session list meta (optional, one line, ~line 436): show `interrupted` marker instead of nothing:

```ts
<div class="s-meta">${esc(s.provider)}${s.running ? ' · running' : s.runState === 'interrupted' ? ' · interrupted' : ''}</div>
```

**Step 2: style.css** — append:

```css
.interrupted-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 12px 0;
  padding: 10px 14px;
  border: 1px solid var(--border, rgba(128, 128, 128, 0.35));
  border-radius: 10px;
  font-size: 13px;
  opacity: 0.9;
}
.interrupted-continue {
  border: none;
  border-radius: 8px;
  padding: 6px 14px;
  cursor: pointer;
  font-size: 13px;
}
```

(Check existing CSS variable names in `style.css` — reuse the real border/color variables instead of fallbacks if present.)

**Step 3: Verify the app builds**

Run: `cd app && bun run build` (or the script defined in `app/package.json` — check it first; if there is no build script, run `bunx tsc --noEmit` only if configured, otherwise skip; the app is plain JS)
Expected: build succeeds / no errors.

**Step 4: Commit**

```bash
git add app/src/js/app.js app/src/style.css
git commit -m "feat(app): interrupted-run banner with continue button"
```

---

### Task 6: Full verification (daemon + app)

**Step 1: Full daemon test suite**

Run: `cd daemon && bun test`
Expected: all PASS.

**Step 2: Manual smoke (requires local CLIs)**

1. Start the app (`scripts` folder has run scripts — check `package.json` scripts at repo root).
2. Send a long-running task (e.g. "write a long report to outputs").
3. Kill the daemon process mid-run (relaunch the app or kill the binary).
4. Relaunch: open the session — banner 「上次运行被应用重启中断」 shows; click 「继续任务」 — the run resumes with prior context and completes; messages end with the new assistant reply; `run_state` back to idle.

**Step 3: Commit anything outstanding and report**

```bash
git status
```

Expected: clean tree (all tasks committed). Report the completed feature summary.
