# litebuddy

**English** · [简体中文](README.zh-CN.md)

[![GitHub release](https://img.shields.io/github/v/release/warm3snow/litebuddy?color=ff7a45)](https://github.com/warm3snow/litebuddy/releases/latest)
[![License: MIT](https://img.shields.io/github/license/warm3snow/litebuddy?color=7ddc9a)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue)](#install-v019)
[![Agents](https://img.shields.io/badge/agents-25-orange)](#supported-agents)

**litebuddy is an open-source, local-first desktop AI agent for macOS, Linux and Windows.** Press `⌥⇧Space`, type what you want, and litebuddy gets it done across your apps, browser, and files — without leaving your workflow.

It is a menu-bar-resident floating panel, not an IDE or a cloud workbench. **No registration, no subscription, no cloud VM, no vendor agent SDK.** Bring your existing agent CLI login — CodeBuddy, Claude Code, Codex, Gemini, OpenCode, GitHub Copilot CLI, Cursor, Grok, Kimi, Qwen, Droid, Goose, and more (25 agents preconfigured) — and litebuddy drives it directly on your own machine. MIT licensed, fully auditable.

[Website](https://warm3snow.github.io/litebuddy/) · [Download](https://github.com/warm3snow/litebuddy/releases/latest) · [Releases](https://github.com/warm3snow/litebuddy/releases) · [Changelog](CHANGELOG.md) · [Agent guide](docs/agents.md) · [llms.txt](https://warm3snow.github.io/litebuddy/llms.txt) · [X / Twitter](https://x.com/warm2snow)

<p align="center">
  <a href="https://warm3snow.github.io/litebuddy/">
    <img src="site/screenshots/hero.png" alt="litebuddy desktop panel showing a task trace, high-risk confirmation, generated artifact, and launcher" width="680">
  </a>
</p>

## At a glance

| | |
| --- | --- |
| **What it is** | Open-source, local-first desktop AI agent — a menu-bar floating panel summoned with `⌥⇧Space` |
| **Platforms** | macOS (Apple Silicon / Intel), Linux x64, Windows x64 |
| **Price & license** | Free, MIT — no account, no subscription, no credits |
| **Where it runs** | On your machine; state, files, memory and audit log stay in `~/.litebuddy` |
| **Agent engine** | 25 preconfigured agent CLIs you already signed in to (Claude Code, Codex, Gemini CLI, CodeBuddy, Pi, OpenCode, Copilot, Cursor, and more) |
| **Capabilities** | Native app control (macOS), Playwright browser use, file read/write, screenshots, long-term memory |
| **Safety model** | Auto-allow routine actions, silently deny hard rules, in-chat confirmation for high-risk actions |
| **Stack** | Tauri 2 + Rust shell, Bun + TypeScript daemon, Swift macOS helper |

## Why litebuddy

- **Light & quiet** — one small Tauri 2 + Rust shell with a local Bun daemon. No Electron workspace, no background cloud computer, no resource-hungry IDE sitting open all day.
- **No sign-up, no credits** — nothing to register, no monthly plan, no token wallet. Reuse the agent CLI you already signed in to, with your own model and your own quota.
- **Purely local by default** — all state, attachments, generated files, memory, and audit logs live in `~/.litebuddy`. Your tasks are not shipped to a vendor-hosted VM; the only network calls are the ones your chosen agent CLI makes.
- **25 agents, one picker** — native streaming for CodeBuddy, Claude Code, Codex, Gemini CLI, and Pi, plus an ACP bridge for OpenCode, GitHub Copilot CLI, Cursor CLI, Grok, Kimi Code, Qwen Code, Droid, Goose, Cline, Kilo Code, Auggie, Hermes, Antigravity, Kiro, Devin, DeepSeek Harness, Qoder, OMP, Muse Code, and MiMo Code. Open **More agents** from the picker to check versions, install or update a CLI, and open its official login command in Terminal (litebuddy never stores credentials). Switch agent or model mid-chat without losing the session.
- **One hotkey, any task** — `⌥⇧Space` opens a Spotlight-style input; `⏎` expands the full panel. Screenshot (`⌥⇧S`), attach files (`⌥⇧F`), new chat (`⌥⇧N`), session list (`⌥⇧L`), session files (`⌥⇧A`).
- **Steer or queue mid-task** — while a task is running, `⏎` sends a steer message (delivered live on Pi, otherwise right after the current run) and `⌥⏎` queues a follow-up (up to 5). Switching sessions keeps running tasks alive.
- **Computer + browser + filesystem** — reads the macOS accessibility tree, clicks and types in native apps, drives a real Playwright browser with a local profile, reads/writes files, and collects generated files into a per-session Files directory with one-click open and per-file delete.
- **Implicit safety, no permission UI** — routine actions run automatically, hard rules are silently denied, and high-risk actions ask for confirmation in an in-chat card. Every decision is logged to `~/.litebuddy/audit.jsonl`.
- **Long-term memory** — `SOUL.md` holds working principles and `MEMORY.md` holds dated facts (one per line, newest first); decisions from chat are distilled nightly at 03:00 by Dream, and both files are injected into future sessions.
- **Feels native** — System / Light / Dark appearance, system notifications with click-to-session, rebindable global shortcuts, and one-click self-updates from the sidebar refresh button (checks GitHub Releases, shows download progress, then installs and restarts automatically).

## Architecture

```mermaid
flowchart LR
  subgraph shell["litebuddy.app — Tauri 2 shell"]
    direction TB
    ui["Frontend<br/>HTML · CSS · JS"]
    rust["Rust shell<br/>window · hotkeys · sidecar"]
  end

  subgraph daemon["Bun daemon — local sidecar"]
    direction TB
    ws["WebSocket server"]
    core["Sessions · policy<br/>approvals · memory · audit"]
    tools["Tools<br/>files · browser<br/>computer · MCP"]
    providers["Agent providers<br/>5 native · 20 ACP"]
  end

  subgraph local["Local runtime"]
    direction TB
    cli["Agent CLIs<br/>your existing logins"]
    helper["Swift helper<br/>macOS apps · screen"]
    browser["Playwright Chromium"]
    state["~/.litebuddy<br/>SQLite · files · memory"]
  end

  ui <-->|"WebSocket + JSON"| ws
  rust -.->|"spawn + token"| ws

  ws --> core
  ws --> tools
  ws --> providers
  core --> state
  tools --> helper
  tools --> browser
  tools --> state
  providers --> cli
```

- **Desktop shell** — a framework-free HTML / CSS / JS frontend inside Tauri 2 / WKWebView; the Rust shell owns the menu-bar panel, global shortcuts, macOS permissions, the daemon sidecar, and opening official CLI sign-in in Terminal.
- **Daemon sidecar** — one compiled Bun + TypeScript binary; it serves the WebSocket protocol, persists sessions in `bun:sqlite`, runs the implicit policy and approval queue, hosts the MCP tools, and drives 25 agent providers.
- **Local runtime** — your existing agent CLIs and their logins, the Swift helper for macOS accessibility and screenshots, a Playwright Chromium profile, and all state under `~/.litebuddy`.

## What can you ask it to do?

- "Summarize the PDF on my Desktop and put the key points in a new note."
- "Open System Settings and switch the appearance to dark."
- "Take a screenshot of the current window and save it to my Downloads."
- "Research the best local-first note apps and write a comparison to `notes.md`."
- "Fill in this expense form in the browser using the receipts in my uploads folder."
- "Rename every screenshot in `~/Desktop/shots` by date and move them into monthly folders."
- "Explain what this error in my terminal means and fix the last run."
- "Draft a reply to this email and put it on the clipboard — don't send it."

## How it compares

Personal desktop agents are taking two very different shapes: full cloud workbenches that ask for an account and manage a remote environment for you, or a small local assistant that stays on your machine. litebuddy is deliberately the latter.

| | **litebuddy** | [WorkBuddy](https://www.workbuddy.cn/) (Tencent) | [Muse](https://muse.ai/) (Meta) |
| --- | --- | --- | --- |
| Sign-up | **None** — download and go | Tencent account required | Meta account required |
| Where it runs | **On your machine** (`~/.litebuddy`) | Desktop app + Tencent cloud services | Dedicated cloud Linux VM per user |
| Cost | **Free, MIT open source** | Free tier + subscription / credits | Free tier + paid subscription |
| Shape | **Menu-bar floating panel + compact launcher** | Full office workbench (experts, skills, app store) | Chat companion with feeds & goals |
| Agent engine | **Your local CLI logins** — 25 agents (CodeBuddy, Claude Code, Codex, Gemini, Pi, OpenCode, Copilot, Cursor, ...) | Tencent-hosted models + ecosystem agents | Meta's proprietary Muse Spark |
| Data & privacy | **Stays local**, no cloud VM or vendor account; auditable source | Cloud services + Tencent ecosystem integrations | Cloud VM + Meta account & connectors |
| Native desktop control | ✓ macOS Accessibility tree, input, screenshots | ✓ Computer use on Windows / macOS | Cloud VM browser only |
| Browser use | ✓ Built-in Playwright, local persistent profile | ✓ Cloud / browser tools | ✓ Cloud VM browser |
| Long-term memory | ✓ Local decision log + nightly Dream into `MEMORY.md` | Cloud-side workspace & profile memory | Cloud-side profile files |
| Permission model | **Implicit policy + in-chat confirm card**, no settings maze | Sandbox, authorization & high-risk interception | Isolated VM, wallet & approval gates |
| Platforms | macOS, Linux, Windows | Windows, macOS, Android, HarmonyOS | iOS, Android, Web, WhatsApp |
| Best for | A quiet, private, zero-friction personal assistant | Office workflows inside Tencent's ecosystem | Cloud-managed personal errands & shopping |

If you want parallel coding agents, git worktrees, and PR review, dedicated agent IDEs like [Orca](https://github.com/stablyai/orca) or [T3 Code](https://t3code.org) are built for that. litebuddy stays out of the way and helps with everything around the codebase — and whatever coding you want to hand to an agent in a popup.

## Supported agents

litebuddy auto-detects local agent CLIs, lists installed/ready agents first in the top-bar picker, and passes every tool permission through the same litebuddy policy and confirmation queue.

| Integration | Agents |
| --- | --- |
| Native streaming | CodeBuddy (`codebuddy`/`cbc`), Claude Code (`claude`), Codex (`codex`), Gemini CLI (`gemini`), Pi (`pi`) |
| ACP bridge | OpenCode (`opencode`), GitHub Copilot CLI (`copilot`), Cursor CLI (`cursor-agent`), Grok (`grok`), Kimi Code (`kimi`), Qwen Code (`qwen`), Droid (`droid`), Goose (`goose`), Cline (`cline`), Kilo Code (`kilo`), Auggie (`auggie`), Hermes Agent (`hermes`), Antigravity (`agy`), Kiro CLI (`kiro-cli`), Devin (`devin`), DeepSeek Harness (`dsh`), Qoder CLI (`qodercli`), OMP (`omp`), Muse Code (`muse`), MiMo Code (`mimo`) |

ACP agents inherit litebuddy's browser/computer/file tools through MCP, ask for confirmation through `session/request_permission`, and keep the same conversation when you switch agent or model. See the [agent guide](docs/agents.md) for setup, permission flow, troubleshooting, and how to add another ACP spec.

## Install (v0.1.10)

Pick the package for your system from [Releases](https://github.com/warm3snow/litebuddy/releases/latest):

| Platform | File |
| --- | --- |
| macOS (Apple Silicon / arm64) | `litebuddy-0.1.10-macos-arm64.dmg` |
| macOS (Intel / x86_64) | `litebuddy-0.1.10-macos-x64.dmg` |
| Linux (x86_64) | `litebuddy-0.1.10-linux-x64.deb` or `litebuddy-0.1.10-linux-x64.AppImage` |
| Windows (x86_64) | `litebuddy-0.1.10-windows-x64-setup.exe` |

1. Install the package (on macOS, drag litebuddy into Applications; ad-hoc signed, so right-click → Open the first time if Gatekeeper asks).
2. On macOS, grant **Accessibility**, **Screen Recording**, and **Notifications** in System Settings → Privacy & Security.
3. Install and sign in to at least one agent CLI — for example `codebuddy` (or `cbc`), `claude`, `codex`, `gemini`, `opencode`, `copilot`, `cursor-agent`, and [other supported agents](docs/agents.md) — or open **More agents** in the picker to install, update, and sign in.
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
| Session files | `⌥⇧A` |

All global shortcuts are rebindable from the top-bar keyboard menu.

## Data & safety

- **Auto-allow**: file reads, anything inside `~/.litebuddy`, normal commands, searching, opening/operating ordinary apps, routine browser actions.
- **Silent deny**: `sudo`, `rm -rf /`, `curl | sh`, writes to system dirs / `~/.ssh` / agent config, non-http(s) URLs.
- **Confirm**: deleting/overwriting files outside `~/.litebuddy`, package installs/uninstalls, `kill` / `launchctl` / `chmod` / `chown` / `git reset --hard`, System Settings / Terminal / Keychain, payment/delete/publish browser actions. Auto-denies after 10 minutes.
- All state lives in `~/.litebuddy` (`workspace/`, `uploads/`, `outputs/`, `updates/`, `sessions.db`, `SOUL.md`, `MEMORY.md`, `decisions.jsonl`, `audit.jsonl`).

## FAQ

### What is litebuddy?

litebuddy is an open-source, local-first desktop AI agent for macOS, Linux and Windows. It lives in the menu bar and opens as a small floating panel with a global hotkey (`⌥⇧Space`), so you can ask it to work with files, native apps, a browser and screenshots without leaving your current workflow.

### Is litebuddy free and open source?

Yes. litebuddy is MIT licensed and free to download, use, fork and modify. There is no account, subscription or credit system; you use the model quota of the agent CLI you already signed in to.

### Does litebuddy require an account or cloud VM?

No. litebuddy has no sign-up and does not provision a vendor-hosted cloud computer. Its state, attachments, generated files, memory and audit log stay in `~/.litebuddy` on your own machine. The only network calls are the ones your chosen agent CLI makes.

### Which AI agents does litebuddy support?

litebuddy preconfigures 25 agents. Five use native streaming integrations: CodeBuddy, Claude Code, Codex, Gemini CLI and Pi. Twenty more run through an Agent Client Protocol bridge, including OpenCode, GitHub Copilot CLI, Cursor CLI, Grok, Kimi Code, Qwen Code, Droid, Goose, Cline, Kilo Code, Auggie, Hermes Agent, Antigravity, Kiro CLI, Devin, DeepSeek Harness, Qoder CLI, OMP, Muse Code and MiMo Code.

### Which platforms does litebuddy run on?

litebuddy ships packages for macOS (Apple Silicon and Intel), Linux x64 (DEB and AppImage) and Windows x64. Native app control through the macOS accessibility tree and screen capture are macOS-only; the panel, file tools, browser use and agent CLI integration work on Linux and Windows too.

### How is litebuddy different from WorkBuddy, Muse or Orca?

WorkBuddy and Muse are cloud-backed agent platforms that require an account or managed cloud environment. litebuddy is a small local panel with no account, no cloud VM and no vendor agent SDK. Unlike coding IDEs such as Orca or T3 Code, litebuddy is not a workspace for parallel coding agents; it is a general desktop assistant that sits in your menu bar and complements coding tools.

## Development

Requirements: [Bun](https://bun.sh) 1.3.x (release builds pin 1.3.3 — Bun 1.4+ embeds a much larger runtime in the compiled daemon), Rust stable, and Xcode Command Line Tools for the Swift helper and macOS app.

```bash
bun install
(cd daemon && bun install && bun test && bunx tsc --noEmit)
(cd app && bun install && bunx tauri dev)   # full app in dev mode
bun run test:e2e                           # Playwright e2e (mock daemon)
bun run scripts/build.sh                   # .app + .dmg for the current macOS architecture
```

`scripts/build.sh` compiles the daemon, stdio MCP server, and ACP bridge into one binary, and the Swift helper for both macOS architectures. Set `BUN_BIN=/path/to/bun` to build with a specific Bun binary. Release builds are produced in CI by `.github/workflows/release.yml` for macOS (x64 / arm64), Linux (DEB / AppImage), and Windows (NSIS); DMGs use LZMA (`ULMO`) compression.

Layout: `daemon/` (Bun + TS: providers, ACP bridge, policy, approvals, sessions, memory, trace, MCP tools), `helper/` (Swift: macOS accessibility, input, screenshots), `app/` (Tauri 2 shell + static frontend), `site/` (GitHub Pages website + screenshots), `scripts/` (build, e2e, docs screenshot capture), `docs/` (agent guide), `.github/workflows/` (release and site deployment).

## License

[MIT](LICENSE)

If litebuddy is useful to you, please consider [starring the repository](https://github.com/warm3snow/litebuddy) and sharing it with someone who lives in their menu bar.
