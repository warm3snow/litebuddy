# AGENTS.md

Instructions for coding agents working on litebuddy.

## Product constraints

- litebuddy is a free, local-first, single-user desktop AI agent: a menu-bar-resident floating panel (`⌥⇧Space`) that works across apps, browser, and files. It is not an IDE or cloud workbench.
- Keep it domain-agnostic. Do not assume the user only writes code.
- No login, cloud service, subscription, team features, cloud VM, or vendor agent SDK. Reuse the local agent CLI the user already signed in to; never store credentials.
- Desktop form factor is **Tauri 2 + Rust shell + local Bun/TypeScript daemon sidecar + Swift macOS helper**. Do not turn it into a browser web app.
- All state lives in `~/.litebuddy` (`workspace/`, `uploads/`, `outputs/`, `updates/`, `sessions.db`, `SOUL.md`, `MEMORY.md`, `decisions.jsonl`, `audit.jsonl`, `traces/`). Copy user files into uploads/outputs instead of mutating originals.
- Safety model is **implicit policy, no permission UI**: routine actions auto-allow, hard rules silently deny, high-risk actions ask via an in-chat confirmation card (auto-deny after timeout). Never loosen policy, path confinement, or the approval checks; log every decision to `audit.jsonl`.
- UI and landing site support English (default) and Simplified Chinese through the shared generic i18n core (`app/src/js/i18n.js`, `site/i18n.js`) with dictionaries in `locales/en.js` and `locales/zh.js`; new UI strings need both locales, and the `language` config field persists the choice.
- Memory is Orca-style: `SOUL.md` free-text principles, `MEMORY.md` dated one-line facts (newest first). No `DECISIONS.md`, no legacy-format migration; `MEMORY.md` is not shown in the UI.
- Trajectory recording (`/trace`) is off by default; it exists to distill training data and exports with litebuddy's system prompt and normalized tool names.
- Do not hardcode a Demo/mock Agent as a verification substitute for real behavior. Browser-side e2e may use the mock daemon, but runtime/provider checks need a real installed CLI (e.g. `codebuddy`).
- Native app control (Accessibility tree) and screen capture are macOS-only; the panel, files, browser use and agent CLI tools must keep working on Linux and Windows.
- Visual style follows a light-first neutral workspace with a matching dark theme (System / Light / Dark appearance, default System).

## Layout

- `app/` — Tauri 2 shell + framework-free HTML/CSS/JS frontend.
  - `app/src/index.html` — panel markup.
  - `app/src/js/` — UI modules (`app.js`, `transport.js`, `store.js`, `render.js`, `composer.js`, `commands.js`, `providers.js`, `memory.js`, `launcher.js`, `hotkey.js`, `appearance.js`, `notifications.js`, `markdown.js`).
  - `app/src/style.css` — all app styles (no CSS framework).
  - `app/src-tauri/` — Rust shell (`src/main.rs`: window/panel, global shortcuts, permissions, sidecar spawn + token, official CLI sign-in), Tauri configs, icons.
- `daemon/` — local Bun daemon sidecar (WebSocket + JSON), SQLite store, policy, approvals, memory, trace, MCP tools, providers.
  - `src/entry.ts` / `src/main.ts` — daemon entrypoints; `src/server.ts` — WebSocket routes, auth token, broadcasting.
  - `src/protocol.ts` — shared message types and `VERSION`.
  - `src/store.ts` / `src/session-store.ts` / `src/sessions.ts` — SQLite schema/migrations and session state.
  - `src/policy.ts` / `src/approvals.ts` / `src/hooks.ts` — implicit policy, hard denials, confirmation queue, tool hooks.
  - `src/providers/` — native streaming providers (CodeBuddy, Claude Code, Codex, Gemini, Pi), ACP bridge provider, runtime detection/install specs.
  - `src/acp/bridge.ts` — ACP bridge process.
  - `src/tools/` — files, browser (Playwright), computer (Swift helper), memory, MCP server (`src/mcp-server.ts`), authorization.
  - `src/memory.ts` / `src/dream.ts` / `src/system-prompt.ts` — long-term memory, nightly Dream, prompt injection.
  - `src/trace.ts` — `/trace` recording; `src/attachments.ts`, `src/artifacts.ts`, `src/notify.ts`, `src/workspace.ts`, `src/bin-path.ts`, `src/config.ts`, `src/paths.ts`.
  - `test/` — Bun tests (`bun:test`).
- `helper/` — Swift macOS helper (`Sources/AX.swift`, `Capture.swift`, `Input.swift`, `main.swift`); `build.sh` compiles it.
- `scripts/` — `build.sh` (helper + daemon sidecar + Tauri app + DMG), `dev-server.ts`, `e2e.mjs` (Playwright against mock daemon), `mock-daemon.ts`, `export-trajectories.ts`, screenshot/OG capture scripts.
- `site/` — GitHub Pages website, screenshots, `llms.txt`, `llms-full.txt`, `sitemap.xml`, `robots.txt` (deployed by `.github/workflows/pages.yml`).
- `docs/` — `agents.md` (agent guide), `security.md` (threat model, audit, data removal), `protocol.md` (WebSocket + hook routes), `development.md` (architecture, migrations, conventions, terminology), `releasing.md`, `comparison.md`. Root: `SECURITY.md`, `CONTRIBUTING.md`.
- Root docs: `README.md`, `README.zh-CN.md`, `CHANGELOG.md`, `LICENSE`. Keep `site/llms.txt` / `site/llms-full.txt` and both READMEs in sync when behavior or versions change.

## Commands (run from repo root)

- `bun install` — root dev dependency (Playwright for e2e).
- `(cd daemon && bun install)` — daemon deps.
- `bun run test:daemon` — daemon tests (`cd daemon && bun test`).
- `bun run test:app` — frontend unit tests (`app/test`).
- `bun run check:versions` — version consistency across code/docs/site/CI.
- `cd daemon && bunx tsc --noEmit` — daemon typecheck (the frontend is plain JS with no typecheck step).
- `bun run dev:daemon` — run daemon from TypeScript source (`daemon/src/main.ts`).
- `bun run dev:web` — static frontend against `scripts/mock-daemon.ts` via `scripts/dev-server.ts`.
- `bun run dev:app` — `tauri dev`; requires helper + sidecar staged (see `scripts/build.sh`).
- `bun run test:e2e` — Playwright e2e with the mock daemon.
- `bun run scripts/build.sh` — full macOS release build: compiles helper (both arches), daemon sidecar, builds app, signs with stable requirement, creates DMG. Set `BUN_BIN=/path/to/bun` (releases pin Bun 1.3.3).

## Implementation rules

- Engine changes belong in `daemon/`; keep `app/src/js/` and `daemon/src/protocol.ts` message shapes aligned. Update both sides together for any protocol message.
- When changing SQLite schema in `daemon/src/store.ts`, include idempotent `ALTER TABLE` migrations for existing databases.
- Provider/session behavior: native providers (CodeBuddy, Claude Code, Codex, Gemini, Pi) stream natively and resume sessions; ACP agents (20 more, specs in `daemon/src/providers/acp-specs.ts`) run through the bridge, inherit litebuddy tools through MCP, and ask for permission via `session/request_permission`. Adding an agent means updating `acp-specs.ts` (or a native provider), `docs/agents.md`, and READMEs.
- Policy/approvals: hard rules silently deny (`sudo`, `rm -rf /`, `curl | sh`, system dirs, `~/.ssh`, agent config, non-http(s)); high-risk actions (delete/overwrite external files, install/uninstall, system commands, sensitive apps, payment/delete/publish browser actions) require an in-chat confirmation. Auto-deny after 10 minutes. Never loosen auth or path confinement.
- Keep `scripts/build.sh`, sidecar staging, Tauri resource mappings, and `.github/workflows/release.yml` in sync if resource paths change. The daemon is compiled from `daemon/src/entry.ts` and staged under `app/src-tauri/resources/bin/` (not `Contents/MacOS`); the Swift helper goes to `app/src-tauri/binaries/`.
- Do not commit generated/ignored output: `node_modules/`, `dist/`, `target/`, `app/src-tauri/gen/`, `app/src-tauri/binaries/`, `app/src-tauri/resources/bin/`, `helper/bin/`, `*.db`, `test-results/`, `playwright-report/`.
- Keep code comments sparse and useful; prefer existing patterns over new abstractions. No unused helpers/imports.
- Do not add permission settings UI, a login/account flow, cloud sync, or vendor agent SDKs.

## Verification before claiming done

1. Run relevant `bun test` in `daemon/` (or `bun run test:daemon`) and daemon typecheck (`cd daemon && bunx tsc --noEmit`).
2. For UI/daemon behavior changes, run `bun run test:e2e` and build the app (`bun run scripts/build.sh` on macOS); check the real app window. End-to-end agent flows must use a real installed CLI, not mocks.
3. Verify the packaged sidecar still starts (release build launches the extracted daemon; check app cache/logs on macOS).
4. Check `git status` and `git diff --check` before committing.

## Release checklist (SemVer, e.g. `0.1.9`)

- Bump all version strings with `bun run scripts/release.ts bump <x.y.z> --date YYYY-MM-DD` (covers root/daemon/app `package.json`, `tauri.conf.json`, `Cargo.toml`/`Cargo.lock`, `protocol.ts` `VERSION`, `mcp-server.ts`, `build.sh`, `release.yml`, `app/src/index.html`, both READMEs, `site/*` and inserts the CHANGELOG section); then `bun run check:versions`. See `docs/releasing.md`.
- Add a dated `## [x.y.z]` section to `CHANGELOG.md` (including release artifact names); CI builds release notes from it.
- Review download links/version text in `README.md`, `README.zh-CN.md`, `site/index.html`, `site/llms.txt`, `site/llms-full.txt`, `site/sitemap.xml`, and structured data in `site/index.html` (the bump script updates version strings; `check:versions` verifies them).
- Tag and push `vX.Y.Z`; the Release workflow builds macOS x64/arm64 DMG, Linux deb/AppImage, Windows NSIS and publishes the GitHub Release. Pushing site changes also deploys Pages.
- Never edit build artifacts into git (`dist/`, `target/`, `helper/bin/`, `app/src-tauri/binaries/`, `app/src-tauri/resources/bin/`); they are local build output only.

## Known CI gotchas

- Releases pin Bun 1.3.3: Bun 1.4+ embeds a much larger runtime in the compiled daemon. `scripts/build.sh` warns when a newer Bun is used; use `BUN_BIN` to select a specific binary.
- macOS DMG uses `hdiutil create -volname litebuddy -fs HFS+ -format ULMO`; CI retries transient `Resource busy` failures with backoff. Keep the retry loop when touching DMG packaging.
- Release builds sign the app ad-hoc with a stable designated requirement (`=designated => identifier "com.litebuddy.app"`) so Accessibility/Screen Recording TCC grants survive rebuilds. Do not replace with a plain ad-hoc signature.
- `scripts/build.sh` prepends `/usr/bin` to `PATH` because a non-Apple `/usr/local/bin/xattr` can break Tauri bundling.
- macOS matrix jobs may queue; Linux/Windows jobs finish faster. Publish runs only after all platforms succeed.
