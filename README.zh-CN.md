# litebuddy

[English](README.md) · **简体中文**

[![GitHub release](https://img.shields.io/github/v/release/warm3snow/litebuddy?color=ff7a45)](https://github.com/warm3snow/litebuddy/releases/latest)
[![License: MIT](https://img.shields.io/github/license/warm3snow/litebuddy?color=7ddc9a)](LICENSE)
[![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue)](#安装-v019)
[![Agents](https://img.shields.io/badge/agents-25-orange)](#支持的智能体)

**litebuddy 是一个开源、local-first 的桌面 AI 智能体，支持 macOS、Linux 和 Windows。** 按下 `⌥⇧Space`，说出你想做的事，litebuddy 就能在你的 App、浏览器和文件之间把事办完 —— 不用离开当前工作流。

它是一个常驻菜单栏的悬浮面板，而不是 IDE 或云端工作台。**无需注册、无需订阅、没有云端虚拟机、不绑定任何厂商 Agent SDK。** 继续使用你已经登录的智能体 CLI —— CodeBuddy、Claude Code、Codex、Gemini、OpenCode、GitHub Copilot CLI、Cursor、Grok、Kimi、Qwen、Droid、Goose 等（预配置 25 个智能体）—— litebuddy 直接在你本机驱动它。MIT 开源，完全可审计。

[官网](https://warm3snow.github.io/litebuddy/) · [下载](https://github.com/warm3snow/litebuddy/releases/latest) · [版本发布](https://github.com/warm3snow/litebuddy/releases) · [更新日志](CHANGELOG.md) · [智能体指南](docs/agents.md) · [llms.txt](https://warm3snow.github.io/litebuddy/llms.txt) · [X / Twitter](https://x.com/warm2snow)

<p align="center">
  <a href="https://warm3snow.github.io/litebuddy/">
    <img src="site/screenshots/hero.png" alt="litebuddy 桌面面板：展示任务轨迹、高风险确认、生成的文件和启动器" width="680">
  </a>
</p>

## 一览

| | |
| --- | --- |
| **是什么** | 开源、local-first 的桌面 AI 智能体 —— 用 `⌥⇧Space` 唤起的菜单栏悬浮面板 |
| **平台** | macOS（Apple Silicon / Intel）、Linux x64、Windows x64 |
| **价格与协议** | 免费，MIT —— 无账号、无订阅、无积分 |
| **数据在哪** | 全部在本机；状态、文件、记忆和审计日志都保存在 `~/.litebuddy` |
| **智能体引擎** | 预配置 25 个已登录的智能体 CLI（Claude Code、Codex、Gemini CLI、CodeBuddy、Pi、OpenCode、Copilot、Cursor 等） |
| **能力** | 原生 App 控制（macOS）、Playwright 浏览器操作、文件读写、截图、长期记忆 |
| **安全模型** | 常规操作自动放行，硬规则静默拒绝，高风险操作在对话内弹确认卡片 |
| **技术栈** | Tauri 2 + Rust 外壳、Bun + TypeScript 守护进程、Swift macOS 辅助模块 |

## 为什么选 litebuddy

- **轻量安静** —— 一个很小的 Tauri 2 + Rust 外壳加本地 Bun 守护进程。没有 Electron 工作台，没有后台云端电脑，也没有整天开着的吃资源 IDE。
- **不注册、不买额度** —— 不用注册、没有月费、没有 token 钱包。继续用你已经登录的智能体 CLI，用你自己的模型和额度。
- **默认纯本地** —— 所有状态、附件、生成的文件、记忆和审计日志都在 `~/.litebuddy`。你的任务不会被发到厂商托管的 VM；唯一的网络请求来自你选择的智能体 CLI。
- **25 个智能体，一个选择器** —— CodeBuddy、Claude Code、Codex、Gemini CLI、Pi 支持原生流式输出；OpenCode、GitHub Copilot CLI、Cursor CLI、Grok、Kimi Code、Qwen Code、Droid、Goose、Cline、Kilo Code、Auggie、Hermes、Antigravity、Kiro、Devin、DeepSeek Harness、Qoder、OMP、Muse Code、MiMo Code 通过 ACP 桥接。在选择器中打开 **More agents** 可查看版本、安装或更新 CLI，并在「终端」中打开其官方登录命令（litebuddy 不保存凭据）。对话中途切换智能体或模型不会丢会话。
- **一个快捷键，任何任务** —— `⌥⇧Space` 打开 Spotlight 风格输入框；`⏎` 展开完整面板。截图（`⌥⇧S`）、添加文件（`⌥⇧F`）、新建对话（`⌥⇧N`）、会话列表（`⌥⇧L`）、会话文件（`⌥⇧A`）。
- **执行中可插话或排队** —— 任务运行时，`⏎` 发送插话消息（Pi 支持实时送达，其他智能体在当前轮结束后送达），`⌥⏎` 排队一条后续消息（最多 5 条）。切换会话不会中断正在运行的任务。
- **电脑 + 浏览器 + 文件系统** —— 读取 macOS 无障碍树，在原生 App 中点击和输入；驱动带本地配置的真实 Playwright 浏览器；读写文件；把生成的文件收进每个会话的 Files 目录，支持一键打开和单文件删除。
- **隐式安全，无权限面板** —— 常规操作自动执行，硬规则静默拒绝，高风险操作在对话内弹确认卡片。每个决定都写入 `~/.litebuddy/audit.jsonl`。
- **长期记忆** —— `SOUL.md` 保存工作原则，`MEMORY.md` 保存带日期的事实（一行一条，最新在前）；对话中做出的决定由 Dream 每晚 03:00 蒸馏，两个文件都会注入之后的会话。
- **原生体验** —— System / Light / Dark 外观、带点击跳转会话的系统通知、可重新绑定的全局快捷键，以及侧边栏左下角的刷新按钮一键自更新（检查 GitHub Releases，显示下载进度，完成后自动安装并重启）。

## 技术架构

```mermaid
flowchart LR
  subgraph shell["litebuddy.app — Tauri 2 外壳"]
    direction TB
    ui["前端<br/>HTML · CSS · JS"]
    rust["Rust 外壳<br/>窗口 · 快捷键 · 侧车"]
  end

  subgraph daemon["Bun 守护进程 — 本地侧车"]
    direction TB
    ws["WebSocket 服务"]
    core["会话 · 策略<br/>审批 · 记忆 · 审计"]
    tools["工具<br/>文件 · 浏览器<br/>电脑 · MCP"]
    providers["智能体提供方<br/>5 原生 · 20 ACP"]
  end

  subgraph local["本地运行时"]
    direction TB
    cli["智能体 CLI<br/>沿用已有登录"]
    helper["Swift 辅助模块<br/>macOS App · 截屏"]
    browser["Playwright Chromium"]
    state["~/.litebuddy<br/>SQLite · 文件 · 记忆"]
  end

  ui <-->|"WebSocket + JSON"| ws
  rust -.->|"启动 + token"| ws

  ws --> core
  ws --> tools
  ws --> providers
  core --> state
  tools --> helper
  tools --> browser
  tools --> state
  providers --> cli
```

- **桌面外壳** —— Tauri 2 / WKWebView 内是无框架的 HTML / CSS / JS 前端；Rust 外壳负责菜单栏面板、全局快捷键、macOS 权限、启动守护进程侧车，以及在「终端」中打开 CLI 官方登录命令。
- **守护进程侧车** —— 一个编译后的 Bun + TypeScript 二进制；负责 WebSocket 协议、用 `bun:sqlite` 持久化会话、隐式策略与审批队列、MCP 工具，以及驱动 25 个智能体提供方。
- **本地运行时** —— 你已有的智能体 CLI 及其登录状态、负责 macOS 无障碍与截图的 Swift 辅助模块、Playwright Chromium 配置，以及 `~/.litebuddy` 下的全部状态。

## 你可以让它做什么？

- “把我桌面上的 PDF 总结一下，把要点写进一个新笔记。”
- “打开系统设置，把外观切到深色。”
- “截取当前窗口，保存到我的下载文件夹。”
- “调研最好的 local-first 笔记应用，把对比写进 `notes.md`。”
- “用 uploads 里的收据，在浏览器里把这份报销单填好。”
- “把 `~/Desktop/shots` 里的截图按日期重命名，并按月归档。”
- “解释一下终端里这个报错是什么意思，然后修复上一次运行。”
- “帮我起草这封邮件的回复并放到剪贴板 —— 不要发送。”

## 对比

个人桌面智能体正在分化为两种形态：需要账号并由平台托管远程环境的云端工作台，或留在你本机的轻量本地助手。litebuddy 明确选择后者。

| | **litebuddy** | [WorkBuddy](https://www.workbuddy.cn/)（腾讯） | [Muse](https://muse.ai/)（Meta） |
| --- | --- | --- | --- |
| 注册 | **不需要** —— 下载即用 | 需要腾讯账号 | 需要 Meta 账号 |
| 运行位置 | **你的电脑**（`~/.litebuddy`） | 桌面 App + 腾讯云服务 | 每个用户一台专属云端 Linux VM |
| 费用 | **免费、MIT 开源** | 免费额度 + 订阅 / 积分 | 免费额度 + 付费订阅 |
| 形态 | **菜单栏悬浮面板 + 紧凑启动器** | 完整办公工作台（专家、技能、应用商店） | 带信息流和目标的聊天助手 |
| 智能体引擎 | **你本地已登录的 CLI** —— 25 个智能体（CodeBuddy、Claude Code、Codex、Gemini、Pi、OpenCode、Copilot、Cursor 等） | 腾讯托管的模型 + 生态智能体 | Meta 自研 Muse Spark |
| 数据与隐私 | **留在本地**，无云端 VM、无厂商账号；源码可审计 | 云服务 + 腾讯生态集成 | 云端 VM + Meta 账号与连接器 |
| 原生桌面控制 | ✓ macOS 无障碍树、输入、截图 | ✓ Windows / macOS 上的电脑操作 | 仅云端 VM 浏览器 |
| 浏览器操作 | ✓ 内置 Playwright，本地持久化配置 | ✓ 云端 / 浏览器工具 | ✓ 云端 VM 浏览器 |
| 长期记忆 | ✓ 本地决策日志 + 每晚 Dream 写入 `MEMORY.md` | 云端工作区 / 个人资料记忆 | 云端个人资料文件 |
| 权限模型 | **隐式策略 + 对话内确认卡片**，没有复杂设置 | 沙箱、授权与高风险拦截 | 隔离 VM、钱包与审批闸门 |
| 平台 | macOS、Linux、Windows | Windows、macOS、Android、HarmonyOS | iOS、Android、Web、WhatsApp |
| 适合 | 安静、私密、零摩擦的个人助手 | 腾讯生态内的办公流程 | 云端托管的个人事务与购物 |

如果你需要并行运行的编码智能体、git worktrees 和 PR 审查，[Orca](https://github.com/stablyai/orca) 或 [T3 Code](https://t3code.org) 这类智能体 IDE 更适合。litebuddy 不抢 IDE 的活，而是帮你处理代码库之外的一切 —— 以及你想在弹窗里交给智能体的编码任务。

## 支持的智能体

litebuddy 会自动检测本地智能体 CLI，在顶栏选择器中把已安装 / 就绪的排在前面，并通过同一套 litebuddy 策略和确认队列传递所有工具权限。

| 接入方式 | 智能体 |
| --- | --- |
| 原生流式 | CodeBuddy（`codebuddy`/`cbc`）、Claude Code（`claude`）、Codex（`codex`）、Gemini CLI（`gemini`）、Pi（`pi`） |
| ACP 桥接 | OpenCode（`opencode`）、GitHub Copilot CLI（`copilot`）、Cursor CLI（`cursor-agent`）、Grok（`grok`）、Kimi Code（`kimi`）、Qwen Code（`qwen`）、Droid（`droid`）、Goose（`goose`）、Cline（`cline`）、Kilo Code（`kilo`）、Auggie（`auggie`）、Hermes Agent（`hermes`）、Antigravity（`agy`）、Kiro CLI（`kiro-cli`）、Devin（`devin`）、DeepSeek Harness（`dsh`）、Qoder CLI（`qodercli`）、OMP（`omp`）、Muse Code（`muse`）、MiMo Code（`mimo`） |

ACP 智能体通过 MCP 继承 litebuddy 的浏览器 / 电脑 / 文件工具，通过 `session/request_permission` 请求确认，切换智能体或模型时保留同一个会话。配置、权限流程、故障排查和如何接入新 ACP 智能体见[智能体指南](docs/agents.md)。

## 安装 v0.1.10

从 [Releases](https://github.com/warm3snow/litebuddy/releases/latest) 选择对应系统的安装包：

| 平台 | 文件 |
| --- | --- |
| macOS（Apple Silicon / arm64） | `litebuddy-0.1.10-macos-arm64.dmg` |
| macOS（Intel / x86_64） | `litebuddy-0.1.10-macos-x64.dmg` |
| Linux（x86_64） | `litebuddy-0.1.10-linux-x64.deb` 或 `litebuddy-0.1.10-linux-x64.AppImage` |
| Windows（x86_64） | `litebuddy-0.1.10-windows-x64-setup.exe` |

1. 安装对应包（macOS 上把 litebuddy 拖进「应用程序」；采用 ad-hoc 签名，首次打开若 Gatekeeper 拦截请右键 → 打开）。
2. macOS 上在「系统设置 → 隐私与安全性」中授予 **辅助功能（Accessibility）**、**屏幕录制** 和 **通知** 权限。
3. 安装并登录至少一个智能体 CLI —— 例如 `codebuddy`（或 `cbc`）、`claude`、`codex`、`gemini`、`opencode`、`copilot`、`cursor-agent`，以及[其他支持的智能体](docs/agents.md) —— 也可以在选择器中打开 **More agents** 安装、更新并登录。
4. 按 `⌥⇧Space`，输入你的第一个请求。

> 原生 App 控制（Accessibility 树）和屏幕捕获仅支持 macOS；在 Linux 和 Windows 上，面板、文件、浏览器操作和智能体 CLI 工具开箱可用。

## 快捷键

| 操作 | 默认键 |
| --- | --- |
| 唤起 / 收起面板 | `⌥⇧Space` |
| 截屏 | `⌥⇧S` |
| 添加文件 | `⌥⇧F` |
| 新建对话 | `⌥⇧N`（或 `⌘N`） |
| 会话列表 | `⌥⇧L`（或 `⌘L`） |
| 会话文件 | `⌥⇧A` |

所有全局快捷键都可以在顶栏键盘菜单中重新绑定。

## 数据与安全

- **自动允许**：读取文件、`~/.litebuddy` 内的任何操作、常规命令、搜索、打开 / 操作普通 App、常规浏览器操作。
- **静默拒绝**：`sudo`、`rm -rf /`、`curl | sh`、写入系统目录 / `~/.ssh` / 智能体配置、非 http(s) URL。
- **需要确认**：删除 / 覆盖 `~/.litebuddy` 之外的文件、安装 / 卸载软件包、`kill` / `launchctl` / `chmod` / `chown` / `git reset --hard`、系统设置 / 终端 / 钥匙串、浏览器中的支付 / 删除 / 发布操作。10 分钟无响应自动拒绝。
- 所有状态都在 `~/.litebuddy`（`workspace/`、`uploads/`、`outputs/`、`updates/`、`sessions.db`、`SOUL.md`、`MEMORY.md`、`decisions.jsonl`、`audit.jsonl`）。

## 常见问题

### litebuddy 是什么？

litebuddy 是一个开源、local-first 的桌面 AI 智能体，支持 macOS、Linux 和 Windows。它常驻菜单栏，通过全局快捷键（`⌥⇧Space`）打开一个小巧的悬浮面板，让你在不离开当前工作流的情况下，处理文件、原生 App、浏览器和截图。

### litebuddy 免费且开源吗？

是的。litebuddy 采用 MIT 协议，可免费下载、使用、fork 和修改。没有账号、订阅或积分体系；你使用自己已登录的智能体 CLI 的模型额度。

### litebuddy 需要账号或云端 VM 吗？

不需要。litebuddy 无需注册，也不会创建厂商托管的云端电脑。它的状态、附件、生成的文件、记忆和审计日志都留在你本机的 `~/.litebuddy` 中。唯一的网络请求来自你选择的智能体 CLI。

### litebuddy 支持哪些 AI 智能体？

litebuddy 预配置 25 个智能体。其中 5 个使用原生流式接入：CodeBuddy、Claude Code、Codex、Gemini CLI 和 Pi。另外 20 个通过 Agent Client Protocol 桥接，包括 OpenCode、GitHub Copilot CLI、Cursor CLI、Grok、Kimi Code、Qwen Code、Droid、Goose、Cline、Kilo Code、Auggie、Hermes Agent、Antigravity、Kiro CLI、Devin、DeepSeek Harness、Qoder CLI、OMP、Muse Code 和 MiMo Code。

### litebuddy 支持哪些平台？

litebuddy 提供 macOS（Apple Silicon 和 Intel）、Linux x64（DEB 和 AppImage）与 Windows x64 安装包。通过 macOS 无障碍树进行原生 App 控制以及屏幕捕获仅支持 macOS；面板、文件工具、浏览器操作和智能体 CLI 接入在 Linux 和 Windows 上同样可用。

### litebuddy 和 WorkBuddy、Muse 或 Orca 有什么区别？

WorkBuddy 和 Muse 是云端智能体平台，需要账号或托管云环境。litebuddy 是一个小巧的本地面板，没有账号、没有云端 VM、不绑定厂商 Agent SDK。与 Orca、T3 Code 这类编码 IDE 不同，litebuddy 不是并行编码智能体的工作台，而是一个常驻菜单栏的通用桌面助手，与编码工具互补。

## 开发

环境要求：[Bun](https://bun.sh) 1.3.x（发布构建固定 1.3.3 —— Bun 1.4+ 会把大得多的运行时编进守护进程二进制）、Rust stable，以及用于 Swift 辅助模块和 macOS App 的 Xcode Command Line Tools。

```bash
bun install
(cd daemon && bun install && bun test && bunx tsc --noEmit)
(cd app && bun install && bunx tauri dev)   # 开发模式启动完整应用
bun run test:e2e                           # Playwright 端到端测试（mock daemon）
bun run scripts/build.sh                   # 构建当前 macOS 架构的 .app + .dmg
```

`scripts/build.sh` 会把守护进程、stdio MCP 服务和 ACP 桥接编译成单个二进制，并编译两种 macOS 架构的 Swift 辅助模块。可用 `BUN_BIN=/path/to/bun` 指定 Bun 可执行文件。发布构建由 `.github/workflows/release.yml` 在 CI 中生成，覆盖 macOS（x64 / arm64）、Linux（DEB / AppImage）和 Windows（NSIS）；DMG 使用 LZMA（`ULMO`）压缩。

目录结构：`daemon/`（Bun + TS：providers、ACP 桥接、策略、审批、会话、记忆、轨迹、MCP 工具）、`helper/`（Swift：macOS 无障碍、输入、截图）、`app/`（Tauri 2 外壳 + 静态前端）、`site/`（GitHub Pages 官网 + 截图）、`scripts/`（构建、e2e、文档截图采集）、`docs/`（智能体指南）、`.github/workflows/`（发布与站点部署）。

## 许可证

[MIT](LICENSE)

如果 litebuddy 对你有用，欢迎给[仓库点 Star](https://github.com/warm3snow/litebuddy)，并分享给同样把工具放在菜单栏里的朋友。
