# Development guide

This guide is for contributors working on litebuddy itself. For agent setup and troubleshooting an installed agent CLI, see [agents.md](agents.md); for the security model see [security.md](security.md); for the wire contract see [protocol.md](protocol.md).

## Requirements

- [Bun](https://bun.sh) 1.3.x — release builds pin **1.3.3** (Bun 1.4+ embeds a much larger runtime in the compiled daemon). The root `package.json` declares `packageManager: bun@1.3.3`.
- Rust stable (Tauri 2 shell).
- Xcode Command Line Tools on macOS (Swift helper + app bundle).
- Linux: `libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libxdo-dev libssl-dev build-essential`.
- Windows: WebView2 runtime (installed by the NSIS installer).

## Repository layout

| Path | What lives there |
| --- | --- |
| `app/src/` | Framework-free HTML/CSS/JS frontend (`index.html`, `style.css`, `js/*.js`) |
| `app/src-tauri/` | Tauri 2 Rust shell: panel window, global shortcuts, permissions, daemon sidecar supervision, update install, login terminal |
| `daemon/src/` | Bun/TypeScript daemon: WebSocket server, SQLite stores, policy/approvals, memory/Dream, trace, MCP tools, providers |
| `daemon/src/providers/` | Native streaming providers (CodeBuddy, Claude, Codex, Gemini, Pi), ACP bridge, runtime detection/install |
| `daemon/src/tools/` | File tools, Playwright browser, macOS computer helper, memory tools, authorization |
| `helper/` | Swift macOS helper (accessibility tree, input, screenshots) |
| `scripts/` | Build, dev servers, mock daemon, Playwright e2e, trajectory export, release helper, screenshot/OG capture |
| `site/` | GitHub Pages site, screenshots, `llms.txt`, `llms-full.txt`, sitemap |
| `docs/` | Agent, security, protocol and development docs |

## Architecture

- **Frontend** (`app/src/js/`) is plain ES modules with no build step. `app.js` owns boot and message routing; `transport.js` owns the WebSocket lifecycle (heartbeat, backoff, protocol check); `render.js`/`markdown.js`/`sanitize.js` own rendering; `store.js`, `composer.js`, `commands.js`, `providers.js`, `memory.js`, `launcher.js`, `hotkey.js`, `appearance.js`, `notifications.js`, `update.js` cover the rest.
- **Rust shell** (`app/src-tauri/src/main.rs`) starts the daemon sidecar with a random token, watches its stdout for `LITEBUDDY_WS=`, restarts it with backoff if it exits unexpectedly, and exposes Tauri commands (window, hotkeys, permissions, file pickers, update install, login terminal).
- **Daemon** (`daemon/src/`) is compiled from `entry.ts` into a single binary that also serves `--mcp` (stdio MCP server) and the ACP bridge. `main.ts` wires the WebSocket server, hook HTTP server, policy guard, approval queue, session manager, memory/Dream, updater and providers. `server.ts` handles auth and message validation; `sessions.ts` runs agent processes and streams events.
- **Providers**: native providers stream their CLI's JSON/stream format and install hooks/MCP config per session; ACP agents run through `acp/bridge.ts` and request permissions via `session/request_permission`, which is routed through the same policy and approval queue.
- **State**: everything lives under `~/.litebuddy` (override with `LITEBUDDY_HOME`). See [security.md](security.md#data-directory-and-removal).

## Running locally

```bash
bun install
(cd daemon && bun install)

bun run dev:daemon          # daemon from TypeScript source
bun run dev:web             # frontend against scripts/mock-daemon.ts
bun run dev:app             # tauri dev (requires helper + sidecar staged; see scripts/build.sh)
```

The mock daemon is for browser-side e2e and UI work only. Runtime/provider verification must use a real installed CLI (for example `codebuddy`); do not substitute the mock agent for real behaviour.

## Testing and checks

```bash
bun run test:daemon         # daemon bun tests (daemon/test/*.test.ts)
bun run typecheck           # daemon tsc --noEmit
bun run test:app            # frontend unit tests (app/test)
bun run test:e2e            # Playwright e2e against the mock daemon
bun run check:versions      # version consistency across code/docs/site/CI
bun run scripts/build.sh    # full macOS release build
```

CI (`.github/workflows/ci.yml`) runs the daemon typecheck/tests, frontend tests, version check, browser e2e, `cargo check` for the Rust shell and shellcheck on `scripts/build.sh`.

## SQLite schema and migrations

`daemon/src/session-store.ts` owns `sessions.db`. When changing the schema:

- include an idempotent `ALTER TABLE ... ADD COLUMN ...` wrapped in `try/catch` (or `CREATE INDEX IF NOT EXISTS`) so existing databases keep working;
- keep `messages(session_id, id)` indexed (queries list messages per session in order);
- the store opens SQLite with `journal_mode=WAL`, `synchronous=NORMAL` and `busy_timeout=5000`.

## Adding an agent

- **Native provider**: implement `AgentProvider` in `daemon/src/providers/<id>.ts` and register it in `registry.ts`/`runtime.ts` metadata.
- **ACP agent**: add a spec in `daemon/src/providers/acp-specs.ts` (command, args, install specs, login info), then update `docs/agents.md`, both READMEs and the agent counts if the total changes.

Detection is split into a fast filesystem-only pass and a background full pass (version/login probes run asynchronously with bounded concurrency, cached in `~/.litebuddy/provider-cache.json`). Keep `detect()` free of subprocess calls.

## Debugging

- Daemon log: `~/.litebuddy/logs/daemon.log` (JSON lines, rotated at 5 MB).
- Daemon stdout prints `LITEBUDDY_WS=<url>` and `LITEBUDDY_HOOK=<url>` at startup; the frontend waits for `daemon-ready` from the Rust shell.
- Audit decisions: `~/.litebuddy/audit.jsonl`.
- Trace recordings: enable `/trace on`; runs are written to `~/.litebuddy/traces/runs/<yyyy-mm>/<runId>.jsonl.gz`, signals to `traces/signals.jsonl`. Export SFT episodes with `bun run scripts/export-trajectories.ts`.
- Browser dev: `bun run dev:web` then open the page with `?ws=ws://127.0.0.1:<port>/ws?token=<token>` if needed.

## Frontend conventions

- No framework and no bundler. Keep modules small and pure where possible (`markdown.js`, `sanitize.js`, `transport.js`).
- Never insert untrusted strings into `innerHTML` without `esc()`, `mdToHtml()` or `sanitizeHtml()`.
- Protocol message shapes live in `daemon/src/protocol.ts`; change daemon and frontend together.
- `app/src/style.css` holds all styles; visual style is a light-first neutral workspace with a matching dark theme (`system` / `light` / `dark`, default `system`).

## Documentation and screenshots

- Source of truth: this `docs/` directory, both READMEs and `site/`. Keep `site/llms.txt`, `site/llms-full.txt`, `README.md`, `README.zh-CN.md` and `site/index.html` in sync when behaviour, versions or agent lists change.
- Version strings are updated with `bun run release bump <x.y.z>` and validated by `bun run check:versions`.
- Screenshots: `bun run scripts/capture-screenshots.mjs` (app states) and `bun run scripts/capture-og.mjs` / `capture-hero.mjs` (Open Graph/hero images). They use the fixture daemon and write into `site/screenshots/`.
- Language policy: the app UI and landing site support **English (default)** and **Simplified Chinese** with a persisted toggle; README is bilingual (English + Simplified Chinese, English default); detailed docs under `docs/` are English-only.

## Internationalization

The app and the landing site share the same dependency-free i18n core (`app/src/js/i18n.js`, copied verbatim to `site/i18n.js`):

- **Dictionary registry** — `registerLocale(code, messages, { name })`; each locale is a flat key → string map under `app/src/js/locales/` or `site/locales/`. Add a new language by creating one dictionary file and registering it in `locale.js`; no code changes elsewhere.
- **Runtime helpers** — `t(key, params)` with `{name}` interpolation, English fallback for missing keys, `setLocale(code)`, `initI18n(preferred)`, `onLocaleChange(fn)` and `applyTranslations(root)`.
- **Static DOM binding** — add `data-i18n` for text, `data-i18n-html` for trusted dictionary strings with markup, and `data-i18n-title` / `data-i18n-placeholder` / `data-i18n-aria-label` / `data-i18n-alt` for attributes. Language switcher buttons use `data-lang="<code>"`.
- **Dynamic UI** — modules call `t(...)` and expose `refresh()` so the app can re-render on locale change (`onLocaleChange` in `app.js`).
- **Persistence** — the app stores `language` (`en` | `zh`) in `~/.litebuddy/config.json` via `config.set` and mirrors it in `localStorage` for instant first paint; the site stores the choice in `localStorage` and supports `?lang=zh` for shareable links. Default is always English.
- **Validation** — `app/test/i18n.test.mjs` covers the core; when adding UI strings, add both English and Chinese entries (the site check script can verify key coverage).

## Terminology

- **Agent** / **agent CLI**: the external command-line agent you already signed in to (CodeBuddy, Claude Code, …).
- **Provider**: litebuddy's integration adapter for an agent (native streaming provider or ACP provider).
- **Runtime**: the installed CLI binary and its version/login state (used in the "More agents" picker).
- **Run**: one agent execution inside a session, from `chat.send` to `run.end`.
- **Session**: a conversation persisted in `sessions.db`, with a provider, title and message history.
- **Artifact**: a file produced or mentioned in a session, listed in Session Files.
- **Policy guard / approval queue**: the implicit safety engine (`policy.ts`, `approvals.ts`).
- **Dream**: the nightly 03:00 consolidation of conversation decisions into `MEMORY.md`.
- **Trace**: optional recording of runs for training data export (`/trace`).

Use "Agent" capitalized in UI copy, lowercase "agent" in prose, and keep "CLI"/"provider" distinct from "Agent".
