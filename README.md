# litebuddy

**A lightweight personal desktop super-agent.** Press `⌥⇧Space`, type what you want, and litebuddy gets it done across your apps, browser, and files — without leaving your workflow.

It is a menu-bar-resident floating panel, not an IDE or a cloud workbench. **No registration, no subscription, no cloud VM, no vendor agent SDK.** Bring your existing agent CLI login (CodeBuddy, Claude Code, Codex, or Gemini) and litebuddy drives it directly on your own machine. MIT licensed, fully auditable.

[Website](https://warm3snow.github.io/litebuddy/) · [Download](https://github.com/warm3snow/litebuddy/releases/latest) · [Releases](https://github.com/warm3snow/litebuddy/releases) · [X / Twitter](https://x.com/warm2snow)

## Why litebuddy

- **Light & quiet** — one small Tauri 2 + Rust shell with a local Bun daemon. No Electron workspace, no background cloud computer, no resource-hungry IDE sitting open all day.
- **No sign-up, no credits** — nothing to register, no monthly plan, no token wallet. Reuse the agent CLI you already signed in to, with your own model and your own quota.
- **Purely local by default** — all state, attachments, generated files, memory, and audit logs live in `~/.litebuddy`. Your tasks are not shipped to a vendor-hosted VM; the only network calls are the ones your chosen agent CLI makes.
- **One hotkey, any task** — `⌥⇧Space` opens a Spotlight-style input; `⏎` expands the full panel. Screenshot (`⌥⇧S`), attach files (`⌥⇧F`), new chat (`⌥⇧N`), session list (`⌥⇧L`).
- **Computer + browser + filesystem** — reads the macOS accessibility tree, clicks and types in native apps, drives a real Playwright browser with a local profile, reads/writes files, and turns generated files into clickable artifact cards.
- **Implicit safety, no permission UI** — routine actions run automatically, hard rules are silently denied, and high-risk actions ask for confirmation in chat + a top-right notification. Every decision is logged to `~/.litebuddy/audit.jsonl`.
- **Long-term memory** — decisions you make in chat are logged, then distilled nightly at 03:00 into `~/.litebuddy/MEMORY.md` and injected into future sessions.
- **Feels native** — System / Light / Dark appearance, system notifications with click-to-session, rebindable global shortcuts.

## How it compares

Personal desktop agents are taking two very different shapes: full cloud workbenches that ask for an account and manage a remote environment for you, or a small local assistant that stays on your machine. litebuddy is deliberately the latter.

| | **litebuddy** | [WorkBuddy](https://www.workbuddy.cn/) (Tencent) | [Muse](https://muse.ai/) (Meta) |
| --- | --- | --- | --- |
| Sign-up | **None** — download and go | Tencent account required | Meta account required |
| Where it runs | **On your machine** (`~/.litebuddy`) | Desktop app + Tencent cloud services | Dedicated cloud Linux VM per user |
| Cost | **Free, MIT open source** | Free tier + subscription / credits | Free tier + paid subscription |
| Shape | **Menu-bar floating panel + compact launcher** | Full office workbench (experts, skills, app store) | Chat companion with feeds & goals |
| Agent engine | **Your local CLI logins** (CodeBuddy, Claude Code, Codex, Gemini) | Tencent-hosted models + ecosystem agents | Meta's proprietary Muse Spark |
| Data & privacy | **Stays local**, no cloud VM or vendor account; auditable source | Cloud services + Tencent ecosystem integrations | Cloud VM + Meta account & connectors |
| Native desktop control | ✓ macOS Accessibility tree, input, screenshots | ✓ Computer use on Windows / macOS | Cloud VM browser only |
| Browser use | ✓ Built-in Playwright, local persistent profile | ✓ Cloud / browser tools | ✓ Cloud VM browser |
| Long-term memory | ✓ Local decision log + nightly Dream into `MEMORY.md` | Cloud-side workspace & profile memory | Cloud-side profile files |
| Permission model | **Implicit policy + in-chat confirm card**, no settings maze | Sandbox, authorization & high-risk interception | Isolated VM, wallet & approval gates |
| Platforms | macOS, Linux, Windows | Windows, macOS, Android, HarmonyOS | iOS, Android, Web, WhatsApp |
| Best for | A quiet, private, zero-friction personal assistant | Office workflows inside Tencent's ecosystem | Cloud-managed personal errands & shopping |

If you want parallel coding agents, git worktrees, and PR review, dedicated agent IDEs like [Orca](https://www.onorca.dev) or [T3 Code](https://t3code.org) are built for that. litebuddy stays out of the way and helps with everything around the codebase — and whatever coding you want to hand to an agent in a popup.

## Install (v0.1.2)

Pick the package for your system from [Releases](https://github.com/warm3snow/litebuddy/releases/latest):

| Platform | File |
| --- | --- |
| macOS (Apple Silicon / arm64) | `litebuddy-0.1.2-macos-arm64.dmg` |
| macOS (Intel / x86_64) | `litebuddy-0.1.2-macos-x64.dmg` |
| Linux (x86_64) | `litebuddy-0.1.2-linux-x64.deb` or `litebuddy-0.1.2-linux-x64.AppImage` |
| Windows (x86_64) | `litebuddy-0.1.2-windows-x64-setup.exe` |

1. Install the package (on macOS, drag litebuddy into Applications; ad-hoc signed, so right-click → Open the first time if Gatekeeper asks).
2. On macOS, grant **Accessibility**, **Screen Recording**, and **Notifications** in System Settings → Privacy & Security.
3. Install and sign in to at least one agent CLI: `codebuddy` (or `cbc`), `claude`, `codex`, or `gemini`.
4. Press `⌥⇧Space` and type your first request.

> Native app control (Accessibility tree) and screen capture are macOS-only; on Linux and Windows the panel, files, browser use, and agent CLI tools work out of the box.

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
bun run scripts/build.sh                   # build .app + .dmg (both macOS architectures)
```

Layout: `daemon/` (Bun + TS: providers, policy, approvals, sessions, MCP tools), `helper/` (Swift: macOS accessibility, input, screenshots), `app/` (Tauri 2 shell + static frontend), `site/` (GitHub Pages website), `scripts/`, `.github/workflows/release.yml` (cross-platform release builds), `docs/plans/`.

## License

[MIT](LICENSE)
