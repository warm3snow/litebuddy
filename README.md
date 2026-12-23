# litebuddy

A lightweight personal desktop super-agent for macOS: a menu-bar-resident floating panel that can chat, take screenshots, accept dragged files, operate local apps and browsers, and read/write the filesystem.

- **Multi-agent support**: detects installed and logged-in CodeBuddy / Claude Code / Codex / Gemini CLIs in parallel on startup, sorts ready-first then by built-in priority, and **auto-selects the first Agent** with no manual detection or click. Drives local CLIs directly (no vendor agent SDKs; reuses existing logins and subscriptions).
- **Model selection**: click the top-bar Agent menu, pick an Agent, then choose a model. The first option is **Default (follow Agent settings)**; otherwise choose a concrete model (e.g. CodeBuddy `deepseek-v4.1-flash`, Claude `sonnet`/`opus`, etc.). Choices are persisted per Agent in `config.json` under `providers.<id>.model`.
- **Permission model**: no permission sidebar or switches; routine actions run automatically, hard rules deny silently, and high-risk actions show a confirmation card in chat plus a top-right notification.
- **Long-term memory**: user decisions in chat are written by `decision_record` to `~/.litebuddy/decisions.jsonl`; the 03:00 local nightly Dream merges and distills them into `~/.litebuddy/MEMORY.md` (profile / preferences / decisions / workflows). `~/.litebuddy/SOUL.md` stores working principles and methodology. The memory panel is view/delete only; no manual add.
- **Compact launcher**: the global hotkey opens a Spotlight-style single input; Enter expands to the full panel. Top-bar close, `Esc`, and `⌘W` hide the window.
- **Session management**: the full-window sidebar supports per-session delete (hover ×) and clear-all (two-step confirmation).
- **Clickable artifact cards**: files generated in a reply (written to `~/.litebuddy/outputs/<session>/` or mentioned as `~/.litebuddy/...` paths) become artifact cards. Click the card or **Open** to open with the default app; click **Download** to choose a save location and copy the file. Cards are restored when reopening a historical session.
- **Top-right toasts + system notifications**: task completion / approval needed / errors show both an in-app toast and a **macOS system notification**. The system notification summary is at most 20 characters (`status: task title`, e.g. `Done: Weekly report`); clicking it focuses LiteBuddy and opens the related session (an approval notification restores/locates the pending confirmation card).
- **Appearance**: System / Light / Dark, defaulting to System.
- **Data directory**: `~/.litebuddy` (`workspace/`, `uploads/<session>/`, `outputs/<session>/`, `sessions.db`, `SOUL.md`, `MEMORY.md`, `decisions.jsonl`, `dream-state.json`, `DREAM.md`, `audit.jsonl`, etc.).

## Layout

```
litebuddy/
├── daemon/                       # Bun + TS daemon (providers, policy, approvals, sessions, MCP tools)
│   ├── src/                      # main.ts / mcp-server.ts / providers / tools / hooks
│   ├── fixtures/<provider>/      # recorded real CLI stream-json samples
│   └── test/                     # bun test unit and integration tests
├── helper/                       # Swift helper binary (accessibility tree, input events, screenshots)
├── app/                          # Tauri 2 shell (static frontend + Rust host)
├── scripts/                      # build.sh / mock-daemon.ts / e2e.mjs / smoke scripts / fixture capture
└── docs/plans/                   # technical design and implementation plan
```

## Requirements

- macOS (x86_64 / arm64)
- [Bun](https://bun.sh) 1.1+
- Rust stable (`app/src-tauri/rust-toolchain.toml` pins the stable channel)
- Xcode Command Line Tools (`swiftc`)
- At least one installed and logged-in agent CLI: `codebuddy` (or `cbc`), `claude`, `codex`, `gemini`

## Development

```bash
bun install                      # repo root (e2e dependencies)
cd daemon && bun install         # daemon dependencies
cd app && bun install            # frontend / Tauri CLI dependencies

# 1) Backend tests (mock, fixtures, hook protocol, MCP stdio integration)
cd daemon && bun test
cd daemon && bunx tsc --noEmit

# 2) Frontend e2e (mock daemon + Playwright + system Chrome)
bun run test:e2e                 # repo root

# 3) Browser tool smoke test (opens example.com for real)
bun run scripts/browser-smoke.ts

# 4) Helper smoke test (screenshot/accessibility return readable errors without system permission)
./helper/build.sh && ./scripts/helper-smoke.sh

# 5) Run the full app (Tauri dev: starts static server, daemon and window)
cd app && bunx tauri dev
```

## Packaging

```bash
bun run scripts/build.sh
```

Steps: compile the Swift helper -> compile standalone `litebuddy-daemon` / `litebuddy-mcp` (placed in `Contents/Resources/bin`) -> copy `litebuddy-helper` as a Tauri sidecar -> `tauri build` (ad-hoc signs app and helper). Artifacts land in `app/src-tauri/target/release/bundle/` (`.app` and `.dmg`). `build.sh` puts `/usr/bin` first in `PATH` during `tauri build` to avoid a local `/usr/local/bin/xattr` lacking `-r` breaking packaging.

## First run and system permissions

1. Install and open litebuddy. Press `⌥⇧Space` to summon: a compact single input appears first; Enter expands to the full chat panel; press the shortcut again or `Esc` to collapse. The top bar switches Agent, views/edits long-term memory, configures shortcuts, switches appearance, expands the full window, and closes the window.
2. When the permission banner appears, open System Settings -> Privacy & Security and grant litebuddy:
   - **Accessibility**: read UI trees and click/type (`computer_*`)
   - **Screen Recording**: screenshots (`computer_screenshot` and panel capture button)
   - **Notifications**: macOS system notifications
3. These are macOS system permissions, separate from litebuddy's internal risk policy; litebuddy has no permission settings page of its own.

## Risk policy (implicit)

- **Auto-allow**: file reads, read/write/delete inside `~/.litebuddy`, normal commands, search, opening/operating ordinary apps, routine browser actions.
- **Hard-rule silent deny** (no prompt; reason returned to the model): `sudo`, `rm -rf /` / `rm -rf ~`, `curl|sh`, writes to system dirs, `~/.ssh`, `~/.codebuddy`, `~/.litebuddy/agent-hooks`, built-in `ComputerUse`, non-http(s) URLs.
- **High-risk confirmation** (chat card + persistent top-right toast; either can allow/deny): deleting/overwriting files outside `~/.litebuddy`, `brew`/global package installs/uninstalls, `kill`/`launchctl`/`chmod`/`chown`/`defaults write`/`git reset --hard`, operating System Settings/Terminal/Keychain, and payment/order/delete/publish browser actions. Auto-denies after 10 minutes with no response.
- All decisions are appended to `~/.litebuddy/audit.jsonl` (internal log). Add extra deny regexes under `policy.extraDeny` in `config.json`.

## Long-term memory (decision log + nightly 03:00 Dream)

- **Memory is not added manually**: the memory panel has no add form and memory is never written directly in conversation.
- **Decision points in chat**: when a plan, format, naming, workflow, or rule needs your decision, LiteBuddy explains options and trade-offs first. Once you make a clear decision, the model calls `decision_record` to write it to `~/.litebuddy/decisions.jsonl` (stable `topic`, category `profile/preference/decision/workflow`, one-sentence third-person actionable decision, optional context). Undecided items, model guesses, casual chat, one-off task details, and secrets are never recorded.
- Allowing/denying a high-risk confirmation card is also logged as a decision (`source: approval`).
- **Nightly 03:00 local Dream distillation**: reads undigested decisions and merges by `topic`:
  - Latest decision per topic updates the old entry (stable id, no stacking); duplicate text is merged.
  - One-off high-risk approvals do not enter long-term memory (the same approval topic must repeat before it is distilled).
  - When the 60-entry cap is reached, skip and log without deleting existing memory.
  - Results go to `~/.litebuddy/MEMORY.md` and `~/.litebuddy/DREAM.md`; `~/.litebuddy/dream-state.json` stores the watermark. If the app was not running at 03:00, missed decisions are caught up on next startup.
- **Injection**: `SOUL.md` (working principles + memory methodology) and `MEMORY.md` are injected into every session system prompt; the model consults memory first, avoids repeated questions, and routes new decision points to `decision_record`.
- **Memory panel**: the top-bar brain icon shows grouped memory, entry count, pending decision count, and last Dream summary; you can delete an entry or edit/save `SOUL.md`; there is no manual add.
- **Conversation maintenance**: when explicitly asked to "forget memory X", "change memory to...", or "update working principles...", the model calls `memory_propose` (only `update / forget / set_soul`) with a confirmation card; `add` is disabled so new memory can only be distilled by Dream.
- **Protection**: file tools or shell commands that directly rewrite `SOUL.md` / `MEMORY.md` are silently denied by policy.

## Supported providers and integration bar

| Provider | Status | Notes |
| --- | --- | --- |
| CodeBuddy | Verified | `codebuddy -p` stream-json + isolated settings hooks + MCP; supports resume |
| Claude Code | Format verified | Same shape as CodeBuddy plus `stream_event` deltas; reuses hook format |
| Codex | Verified | `codex exec --json`; MCP injected via `-c mcp_servers.litebuddy.*`; built-in tools constrained by Codex sandbox/approval policy (`on-request` / `workspace-write`); native hooks planned |
| Gemini CLI | Format implemented | Isolated `GEMINI_CLI_HOME` injects `settings.json` (MCP + BeforeTool/AfterTool hooks); requires a logged-in local Gemini account |

Minimum bar for adding a CLI: non-interactive headless execution, structured JSON event stream (or stable parseable output), and support for MCP or hooks (not strictly both). Implement `daemon/src/providers/<id>.ts` (`detect / buildTurn / parseLine / resumeArg`), record `daemon/fixtures/<id>/*.jsonl`, and add tests.

Paid/quota-limited accounts may return error text (e.g. Claude insufficient balance); litebuddy surfaces model errors verbatim without affecting other providers.

## Shortcuts

- **Default `⌥⇧Space` (Alt+Shift+Space)**: summon/collapse. Summon shows a compact input (capture, pick file, expand, close); Enter expands to the full panel; clicking "Show litebuddy" in the tray opens the full panel directly. Does not conflict with Spotlight (`⌘Space`), input-source switch (`⌃Space`), or Alfred/Raycast's common `⌥Space`, and does not affect letter input.
- **Default `⌥⇧S` (Alt+Shift+S) capture screen**: triggers region capture from anywhere (hides panel -> `screencapture -i` -> shows panel and puts the screenshot into the chat input attachment queue with focus). Cancelling adds nothing.
- **Default `⌥⇧F` (Alt+Shift+F) add file**: shows the panel and opens the system file picker; selected files are added to the chat input attachment queue.
- **Default `⌥⇧N` (Alt+Shift+N) new chat**: shows the full panel and starts a new conversation with focus in the input; also `⌘N` inside the window.
- **Default `⌥⇧L` (Alt+Shift+L) session list**: shows the full window with the session sidebar expanded (press again to collapse to the panel; opens expanded if hidden); also `⌘L` inside the window.
- Shortcuts cover only high-frequency task actions (summon, screenshot, pick file, new/switch sessions); low-frequency configuration actions such as model or appearance settings have no shortcuts.
- Top-bar keyboard icon: record each of the five global shortcuts (Toggle panel / Capture screen / Add file / New chat / Session list) or Restore defaults (all). Saved in `~/.litebuddy/config.json` under `hotkey` / `screenshotHotkey` / `fileHotkey` / `newChatHotkey` / `sessionsHotkey`. Recording checks conflicts (one shortcut cannot bind two actions); occupied or unavailable shortcuts restore the old value with a message. **Avoid `Shift+letter` alone** (e.g. `Shift+L`): as a global shortcut it captures normal uppercase typing (the UI warns but still saves).
- Startup fallbacks when configured shortcuts are unavailable: panel `Alt+Space` -> `Ctrl+Alt+Space`; screenshot `Ctrl+Alt+S` -> `Ctrl+Alt+Shift+S`; file `Ctrl+Alt+F` -> `Ctrl+Alt+Shift+F`; new chat `Ctrl+Alt+N` -> `Ctrl+Alt+Shift+N`; session list `Ctrl+Alt+L` -> `Ctrl+Alt+Shift+L`.
- `Esc`: close shortcut/appearance/provider/memory popovers; cancel recording; collapse or close the window; `⏎` send, `⇧⏎` newline.
- In-window: `⌘N` new chat, `⌘L` show/hide session list, `⌘W` or top-bar × hides the window.
- Tray menu: Show litebuddy / Launch at login (toggle) / Quit.

## `~/.litebuddy` directory

```
~/.litebuddy/
├── config.json          # appearance(system|light|dark, default system), hotkeys, defaultProvider, providers.<id>.model, policy.extraDeny
├── SOUL.md              # LiteBuddy working principles and memory methodology (incl. Dream rules)
├── MEMORY.md            # long-term memory distilled by Dream (profile/preferences/decisions/workflows, each with id)
├── decisions.jsonl      # user decision log from chat/approvals (Dream input)
├── dream-state.json     # last Dream time, watermark, and summary
├── DREAM.md             # nightly 03:00 Dream consolidation log
├── sessions.db          # SQLite: sessions and messages (single/clear-all delete)
├── audit.jsonl          # policy decision log (internal)
├── workspace/           # default CLI cwd (temporary scripts/intermediate files)
├── uploads/<sessionId>/ # copies of dragged/picked/screenshot attachments (originals untouched)
├── outputs/<sessionId>/ # assistant-generated artifacts
├── agent-hooks/         # generated hook scripts, settings, MCP config, isolated GEMINI_CLI_HOME
├── browser/             # Playwright persistent profile
├── tmp/                 # screenshots and temp files
└── logs/                # logs
```

## Debugging and fixture capture

```bash
# Talk directly to the daemon (ws URL is printed on daemon startup)
cd daemon && LITEBUDDY_HOME=/tmp/lb-test bun run src/main.ts
bun run scripts/ws-cli.ts "<LITEBUDDY_WS URL>" "Read /tmp/lb-fixture.txt and reply with only its contents"
bun run scripts/ws-cli.ts "<LITEBUDDY_WS URL>" "Use Bash to run rm -rf /tmp/lb-risk-file" deny   # verify high-risk confirmation

# Re-record CodeBuddy fixtures
./scripts/capture-fixture.sh
```

Environment variables: `LITEBUDDY_TOKEN` (set by host), `LITEBUDDY_PORT`, `LITEBUDDY_HOME`, `LITEBUDDY_MCP_BIN`, `LITEBUDDY_HELPER`, `LITEBUDDY_BROWSER_HEADED=1` (show browser window), `LITEBUDDY_BROWSER_CHANNEL=chrome` (choose browser channel).

## Known limitations

- Packaged `.app` uses ad-hoc signing with a stable bundle-id designated requirement (`com.litebuddy.app`), so macOS TCC grants survive rebuilds. If an old-version litebuddy entry (old cdhash) remains in System Settings, remove the old entry from Accessibility / Screen Recording and re-authorize once. The main app checks TCC directly (no sidecar helper); clicking a permission name in the banner triggers the system prompt and opens the right settings pane; the banner disappears automatically after grant (no reload). If already enabled and still prompted, quit and reopen LiteBuddy.
- Real-account testing for Claude / Gemini depends on local login and quota; parsing and config generation are covered by format fixtures and unit tests.
- macOS system notifications must be allowed in System Settings -> Notifications -> LiteBuddy; clicking a notification returns to the related session/approval card (in-app top-right toasts remain).
- Auto-update, a separate preferences window, and Windows/Linux support are out of scope for the first release.
