# litebuddy Implementation Plan (Completed Record)

> Companion design: `docs/plans/2026-12-23-litebuddy-design.md`
> All core tasks and incremental updates below are implemented and covered by tests.

## Core tasks

1. **Repo skeleton** — `.gitignore`, `README.md`.
2. **Daemon + WebSocket channel** — `daemon/src/protocol.ts`, `server.ts`, `main.ts`; loopback binding, token handshake (`hello`), zod validation, broadcast, reconnect-friendly protocol.
3. **Policy + storage** — `policy.ts` (`PolicyGuard`: allow / deny / confirm), `describe.ts`, `paths.ts`, `store.ts`, `config.ts`.
4. **CodeBuddy provider** — `providers/codebuddy.ts` with stream-json input/output, hook settings, MCP config, session id init and resume; fixtures under `fixtures/codebuddy/`; parser tests.
5. **SessionManager + approvals + notifications** — `approvals.ts`, `notify.ts`, `hooks.ts` (`/hook/:provider`, `/mcp/authorize`, `/live/frame`), `sessions.ts`, `hook-configs.ts`, `mcp-config.ts`, SQLite `session-store.ts`, workspace setup.
6. **Tauri 2 shell** — frameless transparent floating window, `⌥⇧Space` global shortcut, tray menu, drag-drop paths, area/full screenshot, permission check/links, daemon spawn/supervision.
7. **Frontend wiring + e2e** — framework-free `app/src` modules (`transport`, `store`, `render`, `notifications`, `appearance`, `providers`, `composer`, `app`), mock daemon (`scripts/mock-daemon.ts`), Playwright e2e (`scripts/e2e.mjs`).
8. **Workspace tests** — attachment staging into `uploads/<sessionId>/` with sanitization/dedup, tmp 7-day cleanup.
9. **Attachments/drag/screenshot wiring** — attachments prompt block, picker and notification commands, browser fallback file input.
10. **Swift helper + MCP tools** — `helper/Sources/*` (AX tree, CGEvent input, capture), `litebuddy-mcp` stdio server with `computer_*` and `browser_*`, MCP authorization endpoint.
11. **Browser use + live preview** — persistent Playwright Chromium, trickled viewport frames via `/live/frame`, snapshot refs and actions.
12. **Multi-provider (Claude/Codex/Gemini)** — `providers/claude.ts`, `codex.ts`, `gemini.ts`; fixtures and format tests; isolated configs/hooks; provider picker UI.
13. **Packaging + onboarding** — `scripts/build.sh` (Swift helper, compiled daemon/mcp, Tauri build, stable ad-hoc signing, DMG), system permission banner, autostart tray toggle, README.

## Incremental updates

- **Memory redesign**: decision capture (`decision_record`, `decisions.jsonl`), nightly 03:00 Dream (`dream.ts`), `SOUL.md`/`MEMORY.md` prompt injection, read-only memory panel + SOUL editor, `memory_propose` limited to update/forget/set_soul, policy protection for memory files.
- **Session management**: single delete + clear-all with two-step confirmation; history loading via `session.resume` -> `session.messages`.
- **Compact launcher & window close**: launcher `720×76` on hotkey; panel `680×760`; expanded `1040×720`; top-bar/Esc/`⌘W` close hides to tray.
- **Agent auto-detection + model selection**: parallel detection in background, ready-first sorting, auto-select first ready Agent; two-step Agent -> model picker with default option; per-Agent model persisted in `config.json`.
- **TCC permission + signing fixes**: direct FFI permission checks, polling banner auto-hide, prompt APIs, ad-hoc signing with stable bundle-id designated requirement, daemon/mcp in Resources, build PATH fix.
- **Task shortcuts**: `⌥⇧S` screenshot, `⌥⇧F` file picker, `⌥⇧N` new chat, `⌥⇧L` session list, in-window `⌘N`/`⌘L`; multi-action hotkey state, recorder UI, reset, conflicts/fallbacks.
- **System notifications + click navigation**: native notifications with <=20-char summary, `on_action` callback focuses window, frontend opens related session and restores approval cards.
- **Artifact cards**: outputs scan + mentioned path parsing, `open_artifact` / `download_artifact` commands, live and history cards.
- **Cleanup**: removed prototype, unused assets/deps/fixtures, dead CSS/code.
- **Full English pass**: all source, comments, UI strings, tests, scripts, fixtures and docs are English; localized macOS app names/browser risk keywords remain protected via escaped literals.

## Verification

- `cd daemon && bun test` — 105 tests pass; `bunx tsc --noEmit` clean.
- `bun run scripts/e2e.mjs` — E2E PASSED.
- `cd app/src-tauri && cargo check` — clean.
- `bun run scripts/build.sh` — `.app` and `.dmg` build; `codesign --verify --deep --strict` passes with `designated => identifier "com.litebuddy.app"`.
