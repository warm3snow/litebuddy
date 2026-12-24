# litebuddy Technical Design

> Date: 2026-12-23 · Status: implemented (early prototype removed)
> Platform: macOS (x86_64 / arm64) · single user · local-first

## 1. Goals and non-goals

**Goals**

- Menu-bar-resident floating panel (summoned with `⌥⇧Space`, expandable to a full window) that lets the user operate other local apps without leaving litebuddy.
- One-stop capabilities: filesystem access, screenshot / drag-and-drop attachments, computer use, browser use, web search, and research.
- Lightweight: Tauri shell + single daemon + one Swift helper binary + one stdio MCP server; SQLite via `bun:sqlite`; no always-on browser service (starts on demand).
- **Implicit permissions + high-risk confirmation**: no permission sidebar or switches; routine actions run automatically, hard rules deny silently, and only high-risk actions show a chat card plus top-right confirmation. Long-term memory is only produced from user decisions; manual memory add is disabled.
- **Top-right toasts + system notifications**: task completion, approval needed, and errors show an in-app toast and a macOS system notification; the notification summary is at most 20 characters (`status: task title`); clicking it focuses litebuddy and opens the related session/approval card.
- **Appearance**: System / Light / Dark, default System; persisted in `config.json`; System mode follows OS appearance changes.
- **Task shortcuts**: global `⌥⇧Space` (panel/launcher), `⌥⇧S` (screenshot into input), `⌥⇧F` (file picker into input), `⌥⇧N` (new chat), `⌥⇧L` (session list); in-window `⌘N`, `⌘L`, `⌘W`, `Esc`; all configurable in the shortcut menu with conflict detection and fallbacks. No shortcuts for configuration actions such as model or appearance.
- **Multi-agent switching**: CodeBuddy / Claude Code / Codex / Gemini CLI; auto-detect in parallel on startup, sort ready-first with built-in priority, auto-select the first ready Agent; per-Agent model choice with a default (follow Agent settings).

**Non-goals**

- Multi-user, team collaboration, RBAC, cloud sync.
- Windows/Linux (code stays portable, first release ships macOS only).
- Self-hosted model inference; built-in terminal/PTY emulator (no TUI embedding).
- User-facing permission management UI or approval workflow configuration (intentionally hidden).

## 2. Architecture

```
┌─────────────────── litebuddy.app (Tauri 2 · WKWebView) ───────────────────┐
│ Frontend (framework-free HTML/CSS/JS)                                     │
│   launcher · floating panel · expanded window with session sidebar        │
│   chat timeline · steps · live preview · artifact cards · composer        │
│   Agent/model picker · memory panel · shortcut/appearance popovers        │
│ Rust host                                                                 │
│   global shortcuts · tray · window modes (launcher/panel/expanded)        │
│   native drag-drop · screenshots · TCC permission checks                  │
│   artifact open/save · system notifications + click callback              │
│   spawns and supervises litebuddy-daemon                                  │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ WebSocket ws://127.0.0.1:<random>/ws?token=<startup token>
┌───────────────────────────────▼──────────── litebuddy-daemon (Bun + TS) ──┐
│ ProviderRegistry (one provider file per agent)                           │
│   codebuddy · claude · codex · gemini                                    │
│ SessionManager ── one CLI process per turn; stdout JSONL -> AgentEvent   │
│ PolicyGuard ◀── /hook/:provider (native hook events + allow/deny/confirm) │
│             ◀── /mcp/authorize (MCP tools before execution)               │
│ ApprovalQueue ── high-risk / memory confirmations, 10 min timeout        │
│ Notifier ── done/approval/error -> WS notify                              │
│ DecisionLog ── decisions.jsonl; DreamRunner ── 03:00 consolidation       │
│ Artifact collector ── outputs/<session>/ + mentioned ~/.litebuddy paths   │
│ Storage: ~/.litebuddy (config.json · SOUL.md · MEMORY.md · sessions.db …) │
└──────────┬────────────────────────────────────┬───────────────────────────┘
           │ spawn: codebuddy / claude /        │ HTTP 127.0.0.1 (random port + token)
           │ codex / gemini (stdio JSONL)       │
┌──────────▼───────────────┐        ┌───────────▼───────────────────────────┐
│ Local agent CLIs         │        │ litebuddy-mcp (stdio MCP server)      │
│ reuse existing logins    │        │ computer_* · browser_* · memory tools │
└──────────────────────────┘        └───────────┬───────────────────────────┘
                                                │ stdin/stdout JSON Lines
                                     ┌──────────▼──────────────────────────┐
                                     │ litebuddy-helper (Swift binary)     │
                                     │ AX tree / CGEvent input / capture   │
                                     └─────────────────────────────────────┘
```

Why these choices:

- Tauri 2 keeps the package small (~15 MB shell) and uses system WKWebView; Rust host handles native integrations and supervises the daemon.
- Agent access is **CLI-driven + hook callback** (inspired by Orca), with no vendor SDKs: no SDK/API-key management, reuse existing CLI logins/subscriptions, one integration pattern covers many CLIs, and a unified WebSocket protocol/event model hides the underlying provider.
- System automation uses a Swift helper because AXUIElement/CGEvent are only reliable natively; a single binary has no runtime dependency.
- Tools are exposed as a standalone stdio MCP server because MCP is supported by all target CLIs; the same `computer_*` / `browser_*` / memory tools work across providers.
- Policy is implicit: data and artifacts stay under `~/.litebuddy`; decisions are automatic except for high-risk confirmation.

## 3. Multi-agent providers

### 3.1 What was borrowed from Orca

Orca registers commands/hooks per agent (`codebuddy`, `claude`, `codex`, `gemini`, …), writes hook scripts under `~/.orca/agent-hooks/` into each CLI's native hook config, calls a local HTTP endpoint, waits synchronously for approval hooks, and normalizes hook events into one internal model. litebuddy keeps provider descriptors, hook callbacks, and normalized events, replacing terminal parsing with headless structured CLI output streams.

### 3.2 Provider model

```ts
export interface AgentProvider {
  id: string;
  displayName: string;
  capabilities: { streaming: boolean; partialMessages: boolean; images: boolean; resume: boolean; subagents: boolean; hooks: 'native' | 'managed-config' | 'none' };
  detect(): Promise<{ installed: boolean; loggedIn?: boolean; version?: string; path?: string; models?: string[] }>;
  buildTurn(turn: TurnContext): { cmd: string[]; env?: Record<string, string>; stdin?: string };
  parseLine(line: string): AgentEvent[];
  resumeArg(sessionId: string): string[];
  sessionIdOf(events: AgentEvent[]): string | null;
  toolKind(tool: string): ToolKind;
  hookSpec(): { events: string[]; approvalEvents: string[] };
  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown>;
}
```

**Execution model: one process per turn**

- Every user message spawns a CLI headless process; the first turn passes `--session-id <uuid>` (or captures it from init), later turns use provider-specific resume flags. stdout is parsed line by line into `AgentEvent`; exit ends the turn; `run.cancel` sends SIGTERM.
- Benefits: uniform lifecycle, crash isolation, easy cancellation. Cost: ~0.5–1.5 s startup per turn (acceptable).

**CLI invocation**

| Provider | Detect | Headless invocation | Resume | Event stream |
| --- | --- | --- | --- | --- |
| **CodeBuddy** | `codebuddy` 2.x / `cbc` | `codebuddy -p --output-format stream-json --input-format stream-json --verbose --permission-mode default [--model M] --mcp-config F --settings F --append-system-prompt …` | `--resume <id>` / `--session-id <uuid>` | `system(init/status/usage_update)`, `assistant` (thinking/text/tool_use), `user` (tool_result), `result` |
| **Claude Code** | `claude` 2.1.x | `claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-mode default --mcp-config F --settings F --append-system-prompt …` | `--resume <id>` / `--session-id <uuid>` | Same as CodeBuddy plus `stream_event` deltas |
| **Codex** | `codex` 0.177.x | `codex exec --json --skip-git-repo-check -C <cwd> [--model M] -c mcp_servers.litebuddy.* -c approval_policy… -c sandbox_mode…` | `codex exec resume <id>` | `thread.started`, `turn.completed/failed`, `item.started/updated/completed` (`command_execution`, `file_change`, `mcp_tool_call`, `agent_message`, `reasoning`) |
| **Gemini CLI** | `gemini` 0.27.x | `gemini -p <prompt> --output-format stream-json --approval-mode default`; isolated `GEMINI_CLI_HOME` | `-r <id>` | `init`, `message` (delta), `tool_call`, `tool_result`, `result` |

- CodeBuddy and Claude streams are nearly isomorphic; Claude reuses CodeBuddy parsing plus `stream_event` deltas.
- Codex injects MCP via `-c mcp_servers.litebuddy.*` and fixes `approval_policy="on-request"` and `sandbox_mode="workspace-write"`; headless unapproved requests are denied; MCP tools remain governed via `/mcp/authorize`; Codex native hooks are planned.
- Gemini has no separate `--settings/--mcp-config` flags, so an isolated `GEMINI_CLI_HOME` directory injects `settings.json` (`mcpServers` + `BeforeTool/AfterTool` hooks).
- Adding an agent costs one provider file + hook config (if supported) + 3–5 recorded fixtures/tests.
- **Version drift defense**: lenient parsing (ignore unknown events, degrade unknown tools to generic steps); fixture regression tests per provider; raw-text fallback on parse failures.

### 3.3 Event routing and policy checks

Hooks remain for policy decisions and timeline enrichment:

- Daemon starts local HTTP `http://127.0.0.1:<port>/hook/:provider` (token-protected) and generates `~/.litebuddy/agent-hooks/<provider>-hook.sh` which POSTs stdin payloads and returns daemon JSON.
- Each provider uses isolated config injection, never modifying the user's global settings:
  - Claude / CodeBuddy: temporary settings file with `PreToolUse` + `PostToolUse` + `PermissionRequest` hooks passed via `--settings`.
  - Codex: isolated `CODEX_HOME` hooks (planned); actions not intercepted are covered by Codex sandbox levels.
  - Gemini: isolated `GEMINI_CONFIG_DIR` hooks (`BeforeTool` / `AfterTool`).
- **MCP self-check**: every `litebuddy-mcp` tool calls daemon `/mcp/authorize` before execution; daemon applies the same `PolicyGuard` and returns allow/deny; `confirm` suspends via `ApprovalQueue`. `mcp__litebuddy__*` tools are auto-allowed at the native layer to avoid duplicate CLI prompts.
- Every decision is appended to `audit.jsonl` with `provider`, `decision`, `source`, and summary.

### 3.4 Sessions, history, attachments

- **Session ids**: internal UUID in SQLite; native CLI session id captured from init events (`system init.session_id`, `thread.started.thread_id`, Gemini init `session_id`) and stored for resume.
- **Messages**: persisted by litebuddy (user/assistant); `session.resume` returns history and artifacts so reopening a session or clicking a notification restores the conversation.
- **Attachments**: dragged files, picked files, and screenshots are copied into `~/.litebuddy/uploads/<sessionId>/`; absolute paths are appended in an `<attachments>` prompt block (with an inspect-image hint for images). CLI cwd is `~/.litebuddy/workspace`.
- **Artifacts**: generated files live in `~/.litebuddy/outputs/<sessionId>/`; the daemon scans that directory and parses `~/.litebuddy/...` paths mentioned in replies, then broadcasts `artifacts` for clickable open/save cards.
- **Models**: config stores `providers.<id>.model`; frontend sends `model` on `chat.send` only when a non-default model is selected.

### 3.5 Tools

- `litebuddy-mcp` is a stdio MCP server compiled to a single binary; daemon writes per-provider MCP config referencing it with daemon URL/token/session id env vars.
- Built-in Read/Write/Edit/Bash/WebSearch/WebFetch/Agent tools come from each CLI; litebuddy does not duplicate them.
- `computer_*` (Swift helper) and `browser_*` (Playwright) are MCP tools.
- `decision_record` and `memory_propose` are MCP memory tools.

## 4. Tool layer

### 4.1 Filesystem and workspace

- `~/.litebuddy/uploads/<sessionId>/`: attachment copies (original filenames; numeric suffixes on duplicates).
- `~/.litebuddy/outputs/<sessionId>/`: generated artifacts; system prompt tells the model the exact output/uploads paths for the current session.
- `~/.litebuddy/workspace/`: default CLI cwd for temp scripts/intermediate files.
- File read/write/search uses CLI-native tools; absolute paths are allowed, but system dirs, `~/.ssh`, `~/.codebuddy`, and direct memory writes are blocked by policy.

### 4.2 Computer use (`computer_*` MCP tools)

Implemented by the Swift helper via long-lived JSON Lines; coordinates are global screen points (Retina scale handled in helper).

| Tool | Description |
| --- | --- |
| `computer_screenshot({window?, region?})` | Capture full screen or window/region; returns PNG path, dimensions, window list summary |
| `computer_list_windows()` | List windows: app, pid, title, bounds, focused |
| `computer_open_app({name})` | Open or activate an app (`NSWorkspace`) |
| `computer_focus_window({app?, title?})` | Focus an app/window |
| `computer_ui_tree({app?, maxDepth?, maxNodes?})` | Accessibility tree with short ids for controls |
| `computer_click({elementId? | x,y, button?, count?})` | Click by element id or coordinates |
| `computer_type({text})` | Type text (Unicode via CGEvent string) |
| `computer_key({combo})` | Send key combo (`cmd+s`, `cmd+shift+4`, `enter`, …) |
| `computer_scroll({x?, y?, dx, dy})` | Scroll |
| `computer_drag({from, to, duration?})` | Drag |

- The model is guided to call `computer_screenshot` after key actions to verify.
- macOS permissions: Accessibility (AX + CGEvent) and Screen Recording (capture); the Tauri shell detects them via `AXIsProcessTrusted`/`CGPreflightScreenCaptureAccess` and shows an onboarding banner.

### 4.3 Browser use (`browser_*` MCP tools)

Playwright drives a persistent Chromium in the daemon (`~/.litebuddy/browser` profile, headless by default, `LITEBUDDY_BROWSER_HEADED=1` to show, system Chrome fallback); page frames are throttled into `live.frame` previews in the panel. The daemon-hosted browser survives across turns; `browser_login` streams interactive frames (`interactive: true`) and forwards pointer/wheel/keyboard input from the in-chat login card to the page, keeping the login session alive for retry.

| Tool | Description |
| --- | --- |
| `browser_open({url})` | Open/switch page |
| `browser_login({url})` | Open the login/authorization page as an interactive card in the chat (click/drag/type/scroll forwarded to the page); returns `loginUrl` (and `resumeUrl`) so the user can log in and retry |
| `browser_snapshot()` | Return compact accessibility tree with interactive `ref`s plus live thumbnail |
| `browser_click({ref})` / `browser_type({ref, text, submit?})` / `browser_press({key})` / `browser_scroll({dy})` | Operate page |
| `browser_extract({selector?})` | Extract body text (truncated) |
| `browser_screenshot()` | Viewport PNG saved under `~/.litebuddy/tmp/` |
| `browser_tabs({action})` | List/select/close tabs |

### 4.4 Search and research

Uses each CLI's built-in search/fetch/subagent capabilities first; providers without them fall back to `browser_*`.

## 5. Implicit policy + high-risk confirmation + notifications

**Principle**: do not interrupt the user. No permission sidebar, switches, or session grants; user/agent data is confined to `~/.litebuddy` (all file operations inside are auto-allowed). Three outcomes: `allow`, `deny` (silent hard rule), `confirm` (high-risk, must be user-approved).

### 5.1 PolicyGuard

`PolicyGuard.decide({provider, tool, input, sessionId, cwd})` (shared by hook and `/mcp/authorize`):

1. **Hard-rule silent deny**:
   - Built-in `ComputerUse` (must use `computer_*`).
   - Shell tools (`Bash/PowerShell/command_execution/run_shell_command/exec_command`): `sudo`, `rm -rf /`, `rm -rf ~`, `curl|sh`, writing `/etc`, `/System`, `/usr`, `~/.ssh`, `~/.codebuddy` credentials, direct rewrites of `SOUL.md` / `MEMORY.md`.
   - Write/edit paths under `~/.ssh`, `/System`, `/usr`, `/etc`, `~/.litebuddy/agent-hooks`, or other apps' config outside `~/.litebuddy`.
   - `browser_*` URLs other than `http(s)://` or `about:`.
2. **High-risk -> confirmation**:
   - Shell delete/move/overwrite targets outside `~/.litebuddy`; `rm -rf` outside `~/.litebuddy`.
   - Installs/uninstalls and system actions (`brew`, global `npm/pnpm/bun install`, `pip install`, `kill`, `launchctl`, `chmod/chown`, `defaults write`, `git reset --hard`, `git clean -fd`).
   - Editing/overwriting existing files outside `~/.litebuddy`; creating new outside files is allowed.
   - `computer_*` targeting System Settings/Terminal/Keychain; other apps are auto-allowed.
   - `browser_*` click/type/press whose text/URL matches payment/order/delete/publish keywords (English and localized).
3. **Allow everything else** (`allow`, source `auto`).
4. All decisions go to `audit.jsonl`.
5. Optional tighter rules: `config.json` `policy.extraDeny` regexes (not exposed in UI).

### 5.2 High-risk confirmation flow

- On `confirm`, daemon creates an approval request `{id, sessionId, provider, kind, tool, title, target, detail, createdAt}`:
  - WS `approval.request` inserts a chat confirmation card and a persistent top-right toast (both allow/deny).
  - Hook/MCP calls suspend (hook curl max-time 600s; MCP HTTP long timeout).
  - `approval.respond` broadcasts `approval.resolved`; denial returns deny + reason to hook/MCP.
  - Cancel/timeout (10 minutes) auto-denies and cleans up.
  - Pending cards are re-sent on reconnect and restored when reopening the session from a notification.
- One-off approvals only; no permanent-allow switch.

### 5.3 Top-right toasts and system notifications

- Triggers: **task complete**, **approval needed**, **task error**.
- WS `notify {kind, sessionId, approvalId?, approvalKind?, taskTitle?, title, body}` drives the top-right toast stack:
  - `done`: green, 6s auto-dismiss, click opens the related session.
  - `approval`: orange accent, persistent until handled, allow/deny actions; `×` only dismisses the toast.
  - `error`: red, 10s auto-dismiss.
- **macOS system notifications** are always sent through Rust `notify_system` (native plugin) for done/approval/error. Summary text is capped at 20 characters as `status: task title` (e.g. `Done: Weekly report`, `Confirm: Run command`), attached via `.extra` metadata `kind/sessionId/approvalId`. Rust registers `NotificationExt::on_action`; clicking brings the main window forward (panel/expanded as appropriate) and emits `notification-clicked`, so the frontend opens the related session and restores a pending approval card if needed.

## 6. Storage layout

```
~/.litebuddy/
├── config.json          # appearance, hotkeys, defaultProvider, providers.<id>.model, policy.extraDeny
├── SOUL.md              # working principles + memory methodology
├── MEMORY.md            # confirmed long-term memory entries
├── decisions.jsonl      # user decision log (Dream input)
├── dream-state.json     # last Dream run, watermark, summary
├── DREAM.md             # Dream consolidation log
├── sessions.db          # SQLite: sessions, messages
├── audit.jsonl          # policy decisions (internal)
├── workspace/           # CLI default cwd
├── uploads/<sessionId>/ # attachment copies
├── outputs/<sessionId>/ # generated artifacts
├── agent-hooks/         # generated hook scripts, settings, MCP configs, isolated GEMINI_CLI_HOME
├── browser/             # Playwright persistent profile
├── tmp/                 # screenshots/temp files (7-day cleanup)
└── logs/                # logs
```

## 7. WebSocket protocol

**client -> daemon**

- `hello {token}` -> `hello.ok {version, providers[]}`
- `chat.send {sessionId?, provider?, model?, text, attachments[]}`
- `run.cancel {sessionId}`
- `approval.respond {id, action: 'allow' | 'deny'}`
- `session.list` / `session.create {provider}` / `session.resume {id}` / `session.delete {id}` / `session.delete_all`
- `memory.get` / `memory.update` / `memory.delete` / `memory.soul.set`
- `providers.list` -> `providers.state {id, installed, version, loggedIn, models[]}`
- `config.get` / `config.set {patch: {appearance?, defaultProvider?, providers?, hotkey?, screenshotHotkey?, fileHotkey?, newChatHotkey?, sessionsHotkey?}}` -> `config.state`

**daemon -> client**

- `session.state {sessionId, provider, title, running}`
- `session.messages {sessionId, messages[], artifacts[]}`
- `artifacts {sessionId, items[]}`
- `run.start {sessionId, provider}` / `run.end {sessionId, ok, durationMs, steps, error?}`
- `step.start {id, code, title, meta, detail?}` / `step.update {id, status, meta?}` / `step.end`
- `text.delta {text}` / `text.done {html}`
- `approval.request` / `approval.resolved {id, action}`
- `notify {kind, sessionId, approvalId?, approvalKind?, taskTitle?, title, body}`
- `providers.state {providers[]}` / `sessions.state {sessions[]}` / `memory.state {soul, entries[], lastDream?, pendingDecisions?}`
- `config.state {config}` / `live.frame {kind, dataUrl, caption}` / `error {code, message}`

All model/tool strings are escaped before rendering; untrusted content is never injected directly into `innerHTML`.

## 8. UI

- Framework-free HTML/CSS/JS driven by WebSocket events.
- Window modes: **launcher** (`720×76`, compact Spotlight-style single input with capture/file/expand/close buttons), **panel** (`680×760`), **expanded** (`1040×720` with session sidebar). Rust owns mode state and emits `window-mode`; global hotkey opens launcher unless a hidden dialog needs the full panel.
- Top bar: brand, Agent chip (`provider · default/model`) opening a two-step Agent -> model picker, memory button with count badge, shortcut button, appearance button, session list toggle, close button. No permission entry.
- Shortcut popover: five rows (Toggle panel / Capture screen / Add file / New chat / Session list) with per-row recording and Restore defaults (all); conflict detection and risky `Shift+letter` warning; Rust fallbacks and `get_hotkeys`/`set_hotkey`/`reset_hotkeys`.
- Memory popover: read-only list grouped by category with delete buttons, pending decision count, last Dream summary, and editable `SOUL.md`; no manual add.
- Composer: attachment queue, auto-growing textarea, capture/file/send buttons; `⌘N` new chat, `⌘L` session list toggle, `⌘W`/`Esc` hide; button titles and hint line reflect current shortcuts.
- Timeline: run header with model label, expandable steps, live preview frames, answer HTML, pending approval cards (reattachable), and clickable artifact cards with badge, name, type/size, Open and Download actions.
- Empty/connecting/reconnecting/provider-unavailable/error states; system permission banner polls every 1.5s and on focus, auto-hides after grants, and links to System Settings with prompt APIs.

## 9. Error handling

| Scenario | Handling |
| --- | --- |
| provider CLI missing / not logged in | Agent picker shows detected status; switching to another installed Agent still works |
| CLI parse failure / nonzero exit | current run marked error; stderr tail in error toast/message; unknown events ignored |
| hook endpoint unreachable | hook script fails closed with deny and logs to stderr |
| daemon crash | host supervises and restarts; WS reconnects; sessions recovered from SQLite |
| helper lacks system permission | tool returns readable error; top banner guides authorization |
| Playwright browser missing | readable error with install hint; falls back to system Chrome |
| huge tool output | screenshots resized, text truncated |
| CLI version drift | lenient parsing + raw-text fallback; fixture regression tests warn |
| approval unanswered | suspended in chat and top-right toast; 10 min timeout auto-denies and notifies; re-sent on reconnect |
| notification permission denied | in-app toast is always the fallback; System Settings hint documented |
| stale macOS TCC grant | stable bundle-id requirement avoids cdhash drift; banner hints to remove old entries |

## 10. Testing strategy

- **daemon unit/integration** (`bun test`): PolicyGuard decision table, describe text, ApprovalQueue lifecycle, Notifier, storage/audit, config, memory store + Dream + decision log, artifact collector, provider parsing fixtures, hook protocol (`/hook`, `/mcp/authorize`, `/decision/record`, `/memory/propose`), MCP stdio integration, computer/browser tool wrappers.
- **helper smoke script**: ping, window list, UI tree, screenshot output, click/type playback.
- **frontend e2e** (Playwright + mock daemon): launcher, steps/live preview/answer, approvals allow/deny, top-right toasts, memory panel + decision/Dream/delete, session single/delete-all, provider auto-selection and model switching, shortcuts defaults/recording/reset plus `⌘N`/`⌘L`, appearance modes/persistence, system permission banner auto-hide, system notification payloads + click-to-session with history restoration and approval-card recovery, artifact cards live/history with open/download commands.
- **packaging acceptance**: build `.app` + `.dmg`, verify hotkey/tray/permission onboarding/notifications, end-to-end local app and browser research tasks, high-risk approval from hidden panel, and two providers.

## 11. Milestones

| Milestone | Content | Acceptance |
| --- | --- | --- |
| M0 Skeleton | repo, daemon scaffold, WS channel, Tauri shell | app starts, hotkey toggles window, WS handshake succeeds |
| M1 Chat (CodeBuddy) | CodeBuddy provider, stream parsing, SessionManager, streaming UI, resume | real model replies in panel; history restores |
| M2 Policy & confirmation | hook endpoint, PolicyGuard, ApprovalQueue, audit, workspace dirs | routine actions auto-run; dangerous commands silently denied; high-risk shows card + toast; completion notifies |
| M3 Attachments & screenshots | uploads copy, drag-drop, file picker, screenshot queue | drag PDF/image and summarize successfully |
| M3.5 Multi-provider | Claude / Codex / Gemini providers, switching UI, fixtures | switch 3+ providers for chat and high-risk confirm |
| M4 Computer use | Swift helper + litebuddy-mcp + `computer_*` | "Open Notes and add a todo" succeeds under any provider |
| M5 Browser & research | Playwright MCP tools + live preview | open page, extract and summarize; live preview visible; payment/delete/publish confirm |
| M6 Polish & delivery | tray, autostart, system notifications, appearance, packaging | acceptance scenarios pass; System/Light/Dark all work |
| M7 Memory & sessions | decision log, 03:00 Dream, memory panel, session delete/clear | decisions distill into MEMORY.md; delete works |
| M8 Task UX | auto-detected agents + model picker, compact launcher, task shortcuts, artifact cards, system notifications with click-to-session | e2e and packaging checks pass |

## 12. Incremental updates (summarized)

- **Memory model**: replaced manual adds with `decision_record` -> `decisions.jsonl` -> nightly 03:00 Dream consolidation (`MEMORY.md`, `DREAM.md`, `dream-state.json`); `memory_propose` limited to `update/forget/set_soul` with confirmation; direct memory writes are hard-denied; default SOUL migrated to English methodology.
- **Sessions**: per-session delete and clear-all; current session resets to welcome; running sessions cancelled; files kept.
- **Launcher & close**: compact `720×76` launcher on hotkey; Enter expands to panel; tray opens panel; close via top-bar ×, `Esc`, `⌘W`, native close hides to tray.
- **Agent/model selection**: parallel background provider detection (WS starts immediately); ready-first priority sorting; first ready Agent auto-selected; two-step Agent -> model picker with default (follow Agent) option; per-Agent model persisted in config.
- **TCC/signing**: main process checks TCC directly; permission banner polls and auto-hides; clickable prompt APIs; ad-hoc signing with stable bundle-id designated requirement; daemon/mcp packaged as Resources so deep signature validation passes; build uses `/usr/bin` first for xattr.
- **Task shortcuts**: global `⌥⇧S` screenshot -> composer attachment + focus; `⌥⇧F` file picker -> attachments; `⌥⇧N` new chat; `⌥⇧L` session list; in-window `⌘N`/`⌘L`; five-row recorder with reset/conflicts/fallbacks.
- **System notifications**: always sent via native plugin with <=20-char `status: task title` summary; click callback focuses window and opens related session; history loading (`session.messages`) and approval-card reattachment.
- **Artifacts**: outputs dir scan + mentioned-path parsing; artifact cards with Open (`open_artifact`) / Download (`download_artifact` save dialog); restored in history.
