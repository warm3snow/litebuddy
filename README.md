# litebuddy

**A lightweight personal desktop super-agent for macOS.** Press `⌥⇧Space`, type what you want, and litebuddy gets it done across your apps, browser, and files — without leaving your workflow.

It is a menu-bar-resident floating panel, not an IDE. Bring your existing agent CLI login (CodeBuddy, Claude Code, Codex, or Gemini) and litebuddy drives it directly — no vendor agent SDKs, no extra API keys.

[Website](https://warm3snow.github.io/litebuddy/) · [Download](https://github.com/warm3snow/litebuddy/releases/latest) · [Releases](https://github.com/warm3snow/litebuddy/releases)

## Why litebuddy

- **One hotkey, any task** — `⌥⇧Space` opens a Spotlight-style input; `⏎` expands the full panel. Screenshot (`⌥⇧S`), attach files (`⌥⇧F`), new chat (`⌥⇧N`), session list (`⌥⇧L`).
- **Computer + browser + filesystem** — reads the accessibility tree, clicks and types in native apps, drives a real browser, reads/writes files, and turns generated files into clickable artifact cards.
- **Bring your own agent CLI** — detects installed and logged-in CodeBuddy / Claude Code / Codex / Gemini CLIs, auto-selects the first ready one, and lets you switch agent and model from the top bar.
- **Screenshots, drag & drop** — capture a region or drop files straight into the composer. Originals are untouched; copies go to `~/.litebuddy`.
- **Implicit safety, no permission UI** — routine actions run automatically, hard rules are silently denied, and high-risk actions ask for confirmation in chat + a top-right notification. Every decision is logged to `~/.litebuddy/audit.jsonl`.
- **Long-term memory** — decisions you make in chat are logged, then distilled nightly at 03:00 into `~/.litebuddy/MEMORY.md` and injected into future sessions.
- **Feels native** — Tauri 2 + Rust shell, System / Light / Dark appearance, system notifications with click-to-session.

## How it compares

litebuddy is intentionally smaller in scope than an agent IDE: it aims to be the everyday desktop assistant you summon anywhere, not a coding workspace.

| | **litebuddy** | [Orca](https://www.onorca.dev) | [T3 Code](https://t3code.org) |
| --- | --- | --- | --- |
| Primary focus | Everyday desktop tasks + personal assistant | Agent IDE for parallel coding | Control plane for coding agents |
| Form factor | Menu-bar floating panel + compact launcher | Full IDE with worktrees, terminal, editor | Desktop / web / phone cockpit |
| Parallel agents & git worktrees | — | ✓ | ✓ |
| Terminal, diff review, PR flow | — | ✓ | ✓ |
| Computer use (native apps) | ✓ Accessibility tree + input + screenshots | Partial | — |
| Browser use | ✓ Built-in Playwright | ✓ Embedded Chromium per worktree | — |
| Screenshots & drag-and-drop files | ✓ | Partial | Partial |
| Long-term memory | ✓ Nightly Dream distillation | — | — |
| Permission model | Implicit policy + high-risk confirm card | Per-agent / worktree controls | Per-thread permission modes |
| Agent integration | Local CLIs + native hooks + MCP (no vendor SDK) | CLI agents (27+) | Official SDK / ACP harnesses |
| Platforms | macOS | macOS, Windows, Linux | macOS, Windows, Linux, iOS, Android |
| License | MIT | MIT | MIT |
| Best for | Personal daily OS automation | Shipping code with many agents | Remote coding-agent workflows |

All three are MIT-licensed and reuse your existing agent subscriptions. Orca and T3 Code are excellent if you live in a codebase; litebuddy is for everything else — plus whatever coding you want to hand to an agent in a popup.

## Install (v0.1.0)

1. Download `litebuddy_0.1.0_x64.dmg` from [Releases](https://github.com/warm3snow/litebuddy/releases/latest) and drag litebuddy into Applications.
2. Open it (ad-hoc signed, so right-click → Open the first time if Gatekeeper asks).
3. When prompted, grant **Accessibility**, **Screen Recording**, and **Notifications** in System Settings → Privacy & Security.
4. Install and sign in to at least one agent CLI: `codebuddy` (or `cbc`), `claude`, `codex`, or `gemini`.
5. Press `⌥⇧Space` and type your first request.

## Shortcuts

| Action | Default |
| --- | --- |
| Summon / collapse panel | `⌥⇧Space` |
| Capture screen | `⌥⇧S` |
| Add file | `⌥⇧F` |
| New chat | `⌥⇧N` (or `⌘N`) |
| Session list | `⌥⇧L` (or `⌘L`) |

All global shortcuts are rebindable from the top-bar keyboard menu.

## Data & safety

- **Auto-allow**: file reads, anything inside `~/.litebuddy`, normal commands, searching, opening/operating ordinary apps, routine browser actions.
- **Silent deny**: `sudo`, `rm -rf /`, `curl | sh`, writes to system dirs / `~/.ssh` / agent config, non-http(s) URLs.
- **Confirm**: deleting/overwriting files outside `~/.litebuddy`, package installs/uninstalls, `kill` / `launchctl` / `chmod` / `chown` / `git reset --hard`, System Settings / Terminal / Keychain, payment/delete/publish browser actions. Auto-denies after 10 minutes.
- All state lives in `~/.litebuddy` (`workspace/`, `uploads/`, `outputs/`, `sessions.db`, `SOUL.md`, `MEMORY.md`, `decisions.jsonl`, `audit.jsonl`).

## Development

Requirements: macOS (x86_64 / arm64), [Bun](https://bun.sh) 1.1+, Rust stable, Xcode Command Line Tools.

```bash
bun install
(cd daemon && bun install && bun test && bunx tsc --noEmit)
(cd app && bun install && bunx tauri dev)   # full app in dev mode
bun run test:e2e                           # Playwright e2e (mock daemon)
bun run scripts/build.sh                   # build .app + .dmg
```

Layout: `daemon/` (Bun + TS: providers, policy, approvals, sessions, MCP tools), `helper/` (Swift: accessibility, input, screenshots), `app/` (Tauri 2 shell + static frontend), `site/` (GitHub Pages website), `scripts/`, `docs/plans/`.

## License

[MIT](LICENSE)
