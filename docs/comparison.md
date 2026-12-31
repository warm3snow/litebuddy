# How litebuddy compares

> Snapshot as of 2026-12. Competitor products change frequently; check their official sites for current pricing and capabilities. litebuddy is described from this repository's source.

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
