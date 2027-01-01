# Changelog

All notable changes to litebuddy are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.3] - 2027-01-01

### Fixed

- **Local agent runtime detection on fresh installs** — the daemon now reads the login shell `PATH` (`$SHELL -ilc`, with timeout and fallback) before scanning for agents and inherits it for spawned CLIs, so runtimes installed via nvm/fnm/mise/asdf/pnpm or custom shell entries are found even when the app launches with a minimal GUI `PATH`. Expanded the fallback common directories with version-manager shims and agent-specific install locations (`~/.claude/local`, `~/.opencode/bin`, `~/.qoder/entry`, `~/.grok/bin`, `~/.minimax-code/bin`, `~/Library/pnpm`, Linuxbrew, `/snap/bin`), and made `PATH` splitting platform-aware.

### Release artifacts

- `litebuddy-1.0.3-macos-arm64.dmg`
- `litebuddy-1.0.3-macos-x64.dmg`
- `litebuddy-1.0.3-linux-x64.deb`
- `litebuddy-1.0.3-linux-x64.AppImage`
- `litebuddy-1.0.3-windows-x64-setup.exe`

## [1.0.2] - 2026-12-31

### Fixed

- **Hook approvals bind to the litebuddy session** — generated hook scripts now receive the litebuddy session id as an argument and send it as `X-LB-Session`; the hook server lets that header override the provider-native `session_id`, so approval cards and responses target the correct litebuddy session instead of a CLI-internal id.

### Release artifacts

- `litebuddy-1.0.2-macos-arm64.dmg`
- `litebuddy-1.0.2-macos-x64.dmg`
- `litebuddy-1.0.2-linux-x64.deb`
- `litebuddy-1.0.2-linux-x64.AppImage`
- `litebuddy-1.0.2-windows-x64-setup.exe`

## [1.0.1] - 2026-12-31

### Fixed

- **Rewind targets persisted messages** — `session.rewind` now accepts an optional `messageId` and targets the exact stored user message instead of a DOM-derived index; persisted user messages broadcast their id (`user.message`), history includes message ids, and the client re-fetches history after send errors or `rewind_failed` so optimistic bubbles never drift from the database.
- **Chat stays bound to the active session** — the frontend tracks `renderedSessionId` / `pendingResumeId`, drops stale `session.messages` responses, clears the binding on new chat, deletion and reconnect, and re-resumes the active session whenever history is out of sync.
- **Session switching no longer aborts on artifact timestamps** — `fmtWhen` shadowed the i18n `t()` helper with a numeric local, so rendering artifacts with `mtimeMs` threw and interrupted `openSessionById` before `session.resume` was sent; the local was renamed and the resume is now dispatched before UI rendering.

### Release artifacts

- `litebuddy-1.0.1-macos-arm64.dmg`
- `litebuddy-1.0.1-macos-x64.dmg`
- `litebuddy-1.0.1-linux-x64.deb`
- `litebuddy-1.0.1-linux-x64.AppImage`
- `litebuddy-1.0.1-windows-x64-setup.exe`

## [Unreleased]

## [1.0.0] - 2026-12-31

### Added

- **Bilingual UI and website** — the panel and landing site now support English (default) and Simplified Chinese via a shared, extensible i18n core (`app/src/js/i18n.js`, `site/i18n.js`) with dictionary files per locale, `data-i18n` DOM binding and a persisted `language` config field. The appearance menu in the app and the nav switch on the site toggle languages instantly; READMEs remain bilingual with English as the default entry point.
- **Security documentation and contribution guides** — added `SECURITY.md`, `docs/security.md` (threat model, policy boundaries, audit format, data removal, update chain), `docs/protocol.md` (WebSocket messages and hook HTTP routes), `docs/development.md`, `docs/releasing.md`, `CONTRIBUTING.md`, `docs/comparison.md`, and GitHub issue/PR templates. READMEs gained a table of contents, feature support matrix, troubleshooting, privacy/data-flow details and documentation links.
- **CI quality gate** — new `.github/workflows/ci.yml` runs daemon typecheck and tests, frontend unit tests, browser e2e (mock daemon), `cargo check` and shellcheck on pushes and pull requests.
- **Release helper** — `scripts/release.ts` (`bun run release bump <x.y.z>` / `bun run check:versions`) keeps versions in sync across code, docs, site and CI; frontend unit tests live in `app/test/`.

### Security

- **Frontend rendering hardening** — daemon/agent HTML is sanitized through `app/src/js/sanitize.js` (tag/attribute allow-list, strips scripts, event handlers and unsafe URLs) before insertion; Tauri webview now enforces a strict CSP (`script-src 'self'`, no remote content).
- **Hook server hardening** — constant-time token comparison shared with the WebSocket server, query-string tokens rejected, 1 MB JSON body limit (8 MB for `/live/frame`), unknown provider ids return 404.
- **Policy bypass resistance** — shell rules now catch long-form/spaced flags (`rm --recursive --force /`), `find -delete` on root/home and `xargs rm`; symlink-aware path resolution was already enforced for writes; memory approval decisions are now written to `audit.jsonl`.
- **Update verification** — redirects are followed manually with HTTPS + host allow-list checks on every hop, SHA-256 digest is required (missing digest aborts), and package writes are asynchronous.

### Changed

- **Daemon supervision and logs** — the Rust shell monitors the daemon and restarts it with exponential backoff on unexpected exit; the daemon writes structured JSON logs to `~/.litebuddy/logs/daemon.log` (5 MB rotation) and records uncaught errors.
- **Storage and caching** — SQLite sessions run in WAL mode with `idx_messages_session`; audit artifact collection is cached; config and long-term memory reads are cached by file signature; trace writes are buffered; stale temp/update files are swept on startup.
- **Frontend responsiveness** — session list updates in place instead of rebuilding DOM; long histories load the latest 60 messages with a "show earlier" control; streaming re-render interval adapts to answer length; transport adds heartbeat ping/pong, jittered reconnect backoff, stops reconnecting on auth/protocol failure, and validates `protocolVersion`.
- **Run limits** — concurrent runs are capped (default 6, `LITEBUDDY_MAX_RUNS`) and an optional per-run timeout is available (`LITEBUDDY_RUN_TIMEOUT_MS`); approval timeout text reflects the configured duration.

## [0.1.10] - 2026-12-31

### Added

- **Session list sorted by latest activity** — conversations are now ordered by most recent message/activity (newest on top) instead of creation time. Adds an idempotent `updated_at` column migration (backfilled from `created_at`) and an `updatedAt` field on `SessionSummary`.

### Changed

- **Faster daemon startup and Agent detection** — the daemon now prints its WebSocket/hook URLs before any CLI probing so the app connects immediately. Agent detection is split into a fast filesystem-only pass (no subprocesses) followed by an asynchronous full pass (version/login probes use async `Bun.spawn` with bounded concurrency instead of blocking `spawnSync`), and the last result is cached in `~/.litebuddy/provider-cache.json` so Agents appear instantly at startup. The npm latest-version prefetch is delayed 2.5 seconds to avoid competing with first paint.
- **Agent picker loading state** — shows “Detecting Agents…” while the initial detection is in flight instead of briefly reporting “No ready Agents”.

### Release artifacts

- `litebuddy-0.1.10-macos-arm64.dmg`
- `litebuddy-0.1.10-macos-x64.dmg`
- `litebuddy-0.1.10-linux-x64.deb`
- `litebuddy-0.1.10-linux-x64.AppImage`
- `litebuddy-0.1.10-windows-x64-setup.exe`

## [0.1.9] - 2026-12-30

### Added

- **One-click app updates** — click the refresh icon next to the connection status in the bottom-left sidebar to check GitHub Releases on demand; no automatic check runs on startup. If LiteBuddy is up to date, a toast confirms it and the footer stays compact. When a newer release exists, it shows a notice, downloads the matching package with a temporary progress bar, verifies its size and SHA-256 digest, then installs and restarts automatically. Adds the `update.check` / `update.state` protocol messages and the Tauri `install_update` command.

### Release artifacts

- `litebuddy-0.1.9-macos-arm64.dmg`
- `litebuddy-0.1.9-macos-x64.dmg`
- `litebuddy-0.1.9-linux-x64.deb`
- `litebuddy-0.1.9-linux-x64.AppImage`
- `litebuddy-0.1.9-windows-x64-setup.exe`

## [0.1.8] - 2026-12-30

### Added

- **Agent runtime management in the agent picker** — open **More agents** to see installed agents, versions, login state and update badges, install or update a runtime (Homebrew, npm/bun global install, or the CLI's own self-update), open each CLI's official sign-in command in Terminal, and **Recheck**. Adds the `providers.install` and `providers.refresh_login` protocol messages and the `providers.action` response; litebuddy never stores credentials. The picker lists only installed, signed-in agents (or agents that need no login).
- **Mermaid architecture diagram** in the English and Chinese READMEs, describing the Tauri shell, Bun daemon sidecar, and local runtime.
- **Chinese README** (`README.zh-CN.md`) and expanded site `llms.txt` / `llms-full.txt` metadata.

### Changed

- **Smaller release packages** — CI now pins Bun 1.3.3 when compiling the daemon (Bun 1.4+ embeds a much larger runtime; the macOS x64 daemon drops from 148 MB to 67 MB), and macOS DMGs use LZMA (`ULMO`) on an HFS+ volume (the macOS x64 DMG drops from about 83 MB to about 20 MB). `scripts/build.sh` accepts `BUN_BIN` and notes when a newer Bun is used. DMG creation retries the transient `hdiutil` `Resource busy` failure seen on CI runners.
- `scripts/build.sh` builds the DMG for the current macOS architecture (CI builds both macOS architectures and all Linux / Windows packages).

### Removed

- Historical planning documents under `docs/plans/` and the standalone debug scripts `scripts/browser-smoke.ts`, `scripts/helper-smoke.sh`, and `scripts/ws-cli.ts`.

## [0.1.7] - 2026-12-28

### Added

- **Per-file delete in Session Files** — every row in the Files popover now has a `×` button that removes that file from disk; the list, count badge and empty state update immediately. Added the `artifact.delete` protocol message, restricted to regular files under `~/.litebuddy/outputs`, `uploads` and `workspace` so internal state files cannot be deleted.

### Changed

- **Refreshed app UI** — light-first neutral zinc surfaces with a matching dark theme, Inter and Geist Mono typography, compact 8px radii, semantic status colours, and consistent borders, shadows and states across the top bar, sidebar, chat bubbles, run trace, composer, popovers, confirmation cards, toasts and Files list.
- **Refreshed landing site and docs** — light editorial landing page with hairline rails, pill controls and sunken product frames; regenerated app screenshots, README hero visual and Open Graph card; updated README, site copy, `llms.txt` and version metadata to 0.1.7.

## [0.1.6] - 2026-12-25

### Added

- **Queue message removal** — each queued message now has a `×` button; removing a message deletes it from the session queue and it is never delivered. Added the `session.queue.remove` protocol message.

### Changed

- Queue tray is now a rounded Orca-style panel with a collapsible `Queued` header and compact rows; removed the `Steer` / `Queue` text labels from rows.
- The top-bar Files shortcut is now icon-only with a count badge.
- The Files popover is a lightweight single-line list (file-type badge, name, size/time, click-to-open, hover download) and no longer shows the long hint text.
- The new-file nudge above the composer is now a quiet line (`Generated N files · name` + `View all`) without the orange card or prominent `Open` button.
- Streaming replies auto-follow the latest output only while the reader is near the bottom; scrolling up pauses follow and scrolling back to the bottom resumes it.

### Fixed

- Viewing history during a streaming response no longer jitters or gets pulled back to the bottom by per-token smooth scrolling.

## [0.1.5] - 2026-12-25

### Added

- **Session Files directory** — a `Files` chip in the top bar shows how many artifacts belong to the current session. Opening it lists every file once, newest first (by modification time), with a type badge, size, relative time, click-to-open, and a hover download button. The directory refreshes or closes when you switch sessions or start a new chat.
- **Inline new-file prompt** — when a run produces files, a compact prompt slides in above the composer: `Generated N files · <latest>` with `Open`, `View all (N)`, and dismiss. It is scoped to the current run and never replays on session switch or history load.
- **Completion toast action** — when a finished task produced files, the done toast includes `View artifacts (N)`, which jumps to the matching session and opens its Files directory.
- **`⌥⇧A` shortcut** — toggles the session Files directory from anywhere; rebindable in the top-bar shortcuts menu and stored as `artifactsHotkey`.
- **Live steering and follow-up queue** — while a task is running, `⏎` sends a steer message and `⌥⏎` queues a follow-up (up to 5, shown above the composer with `Steer` / `Queue` labels). Pi delivers steers live over RPC stdin; other agents deliver steers right after the current run.
- **Concurrent sessions** — switching sessions keeps a running agent alive; live output is retained per session and restored when you return.
- **Native Pi agent** — `pi` is now a built-in streaming provider (`--mode rpc`) with live steer, a generated extension for MCP tools and policy approvals, and resume support.
- **Orca-style long-term memory** — `SOUL.md` holds free-form working principles and `MEMORY.md` stores one fact per line (newest first, dated, optional `· from: <topic>`), with nightly Dream updates applied in place.
- **Agent picker refresh** — ready agents are listed first, switching agent or model keeps the session, and the memory panel reflects the new `SOUL.md` / `MEMORY.md` layout.
- **True fullscreen maximize** — the window maximize control now toggles fullscreen on macOS and preserves panel/expanded layout state.

### Changed

- Artifact rows are now a single click target: clicking anywhere on a row opens the file, and Download is a secondary hover/focus action instead of two always-visible buttons.
- `session.messages` returns one deduplicated, newest-first artifact list for the whole session (collected by `collectArtifacts`); live `artifacts` events merge into it and move modified files to the top.
- Artifact collection records `mtimeMs` and sorts by modification time.
- The composer placeholder and hints explain `⏎` steer / `⌥⏎` queue while a task runs.
- README, agent guide, landing site and `llms.txt` updated for the Files directory, Pi RPC live steer, and the 5 native / 20 ACP agent split.

### Fixed

- Removed per-message artifact cards and the legacy backfill that could attach new files to old messages and show duplicate cards above messages.
- File changes made in a later run now update the existing directory entry and surface it at the top instead of duplicating it.
- Starting a new chat or switching sessions closes the directory and dismisses the new-file prompt.
- Corrected the landing page listing Pi under ACP instead of native streaming.

### Removed

- Unused per-message artifact storage (`messages.artifacts`), message-level artifact slots, and the old card action markup/styles.

## [0.1.4] - 2026-12-24

- Record run trajectories behind `/trace on|off` for model post-training.
- macOS-style window controls and true zoom behavior.
- Interactive in-chat browser login card.
- Rewinding a message restores its text into the composer.
- Browser preview polish, unified confirmation card, and sessions toggle moved to the left of the top bar.
- SEO/GEO metadata, FAQ, `llms.txt`, social card, and search-console verification files for the site.

## [0.1.3] - 2026-12-24

- ACP structured bridge (20 agents) alongside native streaming providers.
- Task stop, rewind, slash commands, and collapsible trace.
- Interrupted-run recovery: run-state tracking, startup recovery, and an in-chat continue banner.
- Response language policy and documentation refresh.
- Restricted the macOS Reopen event to macOS builds.

## [0.1.2] - 2026-12-24

- Single daemon binary including stdio MCP (`--mcp`).
- Icon-only external links and general UI cleanup.

## [0.1.1] - 2026-12-24

- X / GitHub composer links, streaming thinking/trace rendering, and slash commands (`/help`, `/model`, `/clear`).
- Mutual-exclusive top-bar popovers, starter prompt chips, and welcome screen polish.
- Cross-platform packages: macOS (arm64/x64), Linux (DEB/AppImage), Windows (x64 installer).
- README and landing site refresh with WorkBuddy / Muse comparisons.

## [0.1.0] - 2026-12-23

- First public release: menu-bar floating panel and Spotlight-style launcher (`⌥⇧Space`), screenshot / file / new-chat / session-list shortcuts.
- Native streaming for CodeBuddy, Claude Code, Codex, and Gemini CLI with hooks, MCP tools, and resume.
- Computer use (macOS accessibility tree, input, screenshots), built-in Playwright browser, filesystem tools, and artifact cards.
- Implicit policy guard with in-chat confirmation cards and `~/.litebuddy/audit.jsonl`.
- Long-term memory with a decision log and nightly 03:00 Dream distillation into `MEMORY.md`.

[Unreleased]: https://github.com/warm3snow/litebuddy/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/warm3snow/litebuddy/compare/v0.1.10...v1.0.0
[0.1.10]: https://github.com/warm3snow/litebuddy/compare/v0.1.9...v0.1.10
