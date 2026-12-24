# Interrupted Run Recovery Design

Date: 2026-12-24
Status: Validated with user (approach B chosen)

## Problem

If the daemon restarts while a run is in flight, the in-memory run state is lost.
The session ends up with its last message being the user's prompt (the assistant
reply was never written), the UI shows no hint, and there is no way to continue.
Completed runs are unaffected.

## Key Facts That Make Recovery Feasible

- User messages are persisted to SQLite *before* the run spawns
  (`sessions.ts` `send()` → `store.addMessage(sid, 'user', ...)`).
- `native_session_id` is persisted as soon as the provider CLI reports
  `session.init`, and all providers (claude, codebuddy, gemini, codex) support
  resuming a native session (`resumeArg`: `--resume <id>` / `-r <id>` /
  `exec resume <id>`). The native transcripts live on disk and survive daemon
  restarts.
- Therefore "resume with full context" reduces to: detect the interrupted run
  and let the user trigger a `--resume` continuation.

## Chosen Approach (B: prompt + manual continue)

After a daemon restart, runs that were in flight are marked **interrupted**.
The UI shows a banner with a "continue" button; clicking it resumes the
provider-native session via `--resume`. The user decides whether to continue,
which also aligns with the high-risk-confirmation principle (a restart may be
the user's way of stopping a task).

## Design

### 1. Daemon: interruption detection and marking

- `sessions` table gains a `run_state TEXT` column (`idle` / `running` /
  `interrupted`).
- `send()` sets `run_state = 'running'` before spawn (user message is already
  persisted at that point) and sets it back to `idle` in `finally`, on any
  outcome. So "crashed mid-run" is equivalent to "row still says `running`".
- On daemon startup (`main.ts`, after init): scan for
  `run_state = 'running'` rows:
  - If the session has `native_session_id` → mark `interrupted` and broadcast
    `session.state` with `interrupted` so the UI renders the banner.
  - If not (interrupted too early, no `session.init` yet) → fall back to
    `idle`. The existing replay mechanism
    (`withConversationHistory`, used when a session has prior messages but no
    native session) already restores context on the next `send()`, and the
    user message is not lost.

### 2. Daemon: continue execution

- New client → daemon command `session.continue { sessionId }`.
- `SessionManager.continue()`:
  - Does NOT add a new user message.
  - `round = nativeSessionId ? 1 : 0`; builds a turn via the existing
    `buildTurn` path, resulting in `--resume <nativeSessionId>`.
  - Sends a fixed continuation instruction, e.g.
    `"The previous run was interrupted by an app restart. Continue the task from where it stopped."`
  - On completion: writes assistant message + trace + notification, sets
    `run_state = 'idle'`, exactly like a normal run.
  - Implementation: extract the shared execution body of `send()` into a
    reusable internal function, or have `continue()` construct an internal
    `SendRequest` for the same path.
- `send()` while `run_state = 'interrupted'` is allowed (user may change
  intent): it proceeds normally, setting `run_state = 'running'`, which clears
  the interrupted mark naturally.

### 3. Protocol and UI

- `protocol.ts`:
  - `SessionRow` / `session.state` gains
    `runState: 'idle' | 'running' | 'interrupted'`.
  - New client command `session.continue`.
- UI (app/src):
  - Interrupted session: a banner at the end of the message stream —
    "上次运行被应用重启中断" with a 「继续任务」 button.
  - Click → send `session.continue` → existing running-state rendering takes
    over (step stream, `run.end`, etc.).
  - Button hidden while running. If the user sends a new message while the
    banner exists, it disappears (`runState` resumes normal flow).

### 4. Data migration — none (old data discarded)

Per user decision: no backward compatibility for old databases. `run_state` is
part of the `CREATE TABLE` statement. On startup, if the sessions DB lacks the
`run_state` column (i.e. it is an old DB), delete the DB file and recreate it
fresh. All existing sessions/messages are discarded — acceptable.

## Error Handling

- `session.continue` on a session that is not `interrupted` → `error` broadcast
  (`invalid_state`).
- `session.continue` on a running session → existing `busy` error.
- Resume failure (e.g. native transcript deleted) surfaces via the normal run
  error path (assistant message with error, notification).
- Multiple interrupted sessions at startup: each is marked independently; the
  user continues them one by one.

## Testing

- daemon tests (fixtures + `bun test`):
  - `run_state` transitions: idle → running → idle on success/error.
  - Startup scan marks stale `running` (with native id) as `interrupted`;
    stale `running` without native id falls back to `idle`.
  - `continue()` does not append a user message; issues `--resume`.
  - Old DB (no `run_state` column) is dropped and recreated on startup.
- Manual: start a long task, kill the daemon, restart → banner shows;
  continue → task resumes with context.
