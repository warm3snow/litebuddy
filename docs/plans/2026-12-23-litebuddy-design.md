# litebuddy 技术设计

> 日期：2026-12-23 · 状态：已与用户确认方向（原型 `prototype/index.html`）
> 平台：macOS（x86_64 / arm64 通用构建）· 单用户 · 本地运行

## 1. 目标与非目标

**目标**

- 常驻菜单栏的悬浮面板（`⌥Space` 唤起，可展开为完整窗口），不跳出即可完成其他 App 的打开与操作。
- 一站式能力：文件系统读写、截图/拖拽文件进对话框、computer use、browser use、联网搜索与 research。
- 轻量：Tauri 壳 + 单守护进程 + 单个 Swift 辅助二进制 + 一个 stdio MCP server；无重型数据库（bun:sqlite 单文件）、无常驻浏览器服务（按需启动）。
- **权限隐式 + 高风险确认**：界面里没有权限侧栏或开关；常规操作自动执行，自保持在 `~/.litebuddy` 工作区内（上传文件、生成产物、会话数据都在这里），仅靠硬规则静默拦截真正危险的操作；只有识别到**高风险操作**（删除/覆盖外部文件、安装/卸载、系统级命令、批量修改等）时才在对话内显示确认卡片并在右上角提醒，由用户允许或拒绝。
- **右上角提醒**：任务完成、需要用户确认高风险操作、任务出错时，在屏幕右上角弹出提醒卡片；面板隐藏时同样可见，点击可唤起面板并定位到对应对话/卡片（同时支持 macOS 系统通知）。
- **外观设置**：支持 `system`（跟随系统）/ `light`（浅色）/ `dark`（深色）三种外观，**默认 `system`**；顶栏提供小弹出菜单切换，即时生效并持久化到 `config.json`；`system` 模式下监听系统深浅色变化自动切换。
- **唤起快捷键**：全局快捷键默认 `Alt+Shift+Space`（`⌥⇧Space`，不与 Spotlight / 输入法 / Raycast 默认冲突，也不影响字母输入）；顶栏键盘图标可录制自定义快捷键或恢复默认，持久化到 `config.json` 的 `hotkey`；与系统冲突时恢复旧值并提示，启动时不可用则自动回退到 `Alt+Space` / `Ctrl+Alt+Space`。
- **多 Agent 可切换**：首版支持 CodeBuddy / Claude Code / Codex / Gemini CLI，同一套 UI、工具与工作区；直接驱动本机已登录的 CLI，不依赖各家 Agent SDK。

**非目标**

- 多用户、团队协作、RBAC、云端同步。
- Windows / Linux（代码结构保持可移植，但首版只交付 macOS）。
- 自建模型推理服务；自建终端模拟器/PTY 界面（不做 TUI 嵌入）。
- 面向用户的权限管理界面或审批工作流（已明确隐藏）。

## 2. 总体架构

```
┌─────────────────── litebuddy.app（Tauri 2 · WKWebView）───────────────────┐
│ 前端（无框架 HTML/CSS/JS，源自 prototype/index.html）                       │
│   悬浮面板 / 展开窗口 · 对话 · 步骤时间线 · 实时预览 · 输入区（附件/截图）   │
│   Provider 选择器（CodeBuddy / Claude / Codex / Gemini）· 模型显示          │
│ Rust 宿主                                                                  │
│   ⌥Space 全局快捷键 · 菜单栏托盘 · NSPanel 置顶/非激活显示                  │
│   原生文件拖拽（绝对路径）· 系统权限检测（辅助功能 / 屏幕录制）              │
│   拉起并守护 litebuddy-daemon、litebuddy-helper                             │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ WebSocket  ws://127.0.0.1:<随机端口>/ws?token=<启动令牌>
┌───────────────────────────────▼──────────── litebuddy-daemon（Bun + TypeScript）┐
│ ProviderRegistry（一个 agent 一个描述文件：启动参数 / 流解析 / hook / resume）    │
│   codebuddy · claude · codex · gemini ·（后续：qoder / qwen-code / cursor …）     │
│ SessionManager ── 每轮 spawn 一次 CLI 进程，解析 stdout JSONL → 统一 AgentEvent   │
│ PolicyGuard ◀── /hook/:provider（各家原生 hook 回调：工具事件 + 策略判定 allow/deny/confirm）│
│             ◀── /mcp/authorize（litebuddy-mcp 工具执行前的策略判定）               │
│ ApprovalQueue ── 高风险操作挂起等待用户确认，结果回传 hook / MCP                   │
│ Notifier ── 任务完成 / 需要确认 / 出错 → 右上角提醒（WS notify + 系统通知）         │
│ 存储: ~/.litebuddy/ （config.json · workspace/ · uploads/ · outputs/ · sessions.db · audit.jsonl）│
└──────────┬────────────────────────────────────┬─────────────────────────────┘
           │ spawn: codebuddy / claude /        │ HTTP 127.0.0.1（随机端口 + token）
           │ codex / gemini（stdio JSONL）      │
┌──────────▼───────────────┐        ┌───────────▼───────────────────────────┐
│ 本机已登录的 Agent CLI    │        │ litebuddy-mcp（stdio MCP server）      │
│ 沿用用户现有登录与订阅     │        │ computer_* · browser_*                 │
└──────────────────────────┘        └───────────┬───────────────────────────┘
                                                │ stdin/stdout JSON Lines
                                     ┌──────────▼──────────────────────────┐
                                     │ litebuddy-helper（Swift 单二进制）    │
                                     │ AX 树 / CGEvent 输入 / 截屏            │
                                     └─────────────────────────────────────┘
```

**为什么这样切**

- 壳用 Tauri：原型是 HTML/CSS/JS 可直接复用，产物 ~15 MB，常驻内存远低于 Electron；macOS 上走系统 WKWebView，不需要自带浏览器内核。
- **Agent 接入采用 CLI 驱动 + hook 回调**（参考 Orca 的 provider 思路），不引入 `@tencent-ai/agent-sdk`、`claude-agent-sdk` 等各家 SDK：
  - 零供应商 SDK 依赖：不用跟进每个 SDK 的接口/版本，也不用管理 API key；直接复用用户在各 CLI 里已登录的账号与订阅。
  - 一套接入套路可以覆盖几十种 CLI（Orca 已验证 ~20 种）：每个 agent 只写一个 provider 描述文件 + 一个输出流解析器 + 一段 hook 配置。
  - 统一 WebSocket 协议与统一事件模型（`AgentEvent`），前端完全感知不到底层跑的是哪家。
- 系统操作用 Swift helper 而非 shell 拼命令：macOS 的辅助功能（AXUIElement）与输入事件（CGEvent）只有原生 API 稳定可靠，单二进制无运行时依赖。
- 工具层用独立 **stdio MCP server** 而不是 SDK 的进程内自定义工具：MCP 是各家 CLI 都支持的通用扩展点，这样同一份 `computer_*` / `browser_*` 工具对所有 provider 生效。
- 权限选择隐式化：所有用户数据与产物收敛在 `~/.litebuddy` 内，策略判定在 daemon 内自动完成，前端不暴露权限模型，保持界面极简；只有高风险操作才触发一次确认。

## 3. 多 Agent 接入（参考 Orca，不使用各家 SDK）

### 3.1 从 Orca 借鉴了什么

本机安装的 Orca.app（Electron）对约 20 个 agent（`claude`、`codex`、`codebuddy`、`gemini`、`cursor`、`copilot`、`qwen-code`、`qoder`、`opencode`、`amp`、`grok`、`kimi`…）的接入方式，拆解下来是四件事：

1. **agent 描述表**：每个 agent 登记检测命令、启动命令、进程名、提示词注入方式等（`tui-agent-config.js`，如 `codebuddy: { detectCmd: 'codebuddy', detectCmdAliases: ['cbc'], promptInjectionMode: 'argv' }`）。
2. **注入 hook 脚本**：在 `~/.orca/agent-hooks/` 为每个 agent 生成 `claude-hook.sh`、`codebuddy-hook.sh`、`codex-hook.sh`、`gemini-hook.sh`，写进各 agent 的原生 hook 配置；hook 把事件上报本地 HTTP 端点，审批类事件同步等待结果。
3. **读取原生会话文件**：解析各家 transcript 做历史发现、状态与用量。
4. **统一事件归一化**：hook 事件（`PreToolUse` / `PostToolUse` / `Notification` / `SessionStart` / `UserPromptSubmit` / `Stop` / `SubagentStop` / `BeforeTool` / `AfterTool`…）归一化成一套内部模型，UI 只面向这套模型。

litebuddy 的形态是悬浮对话面板，不需要 Orca 的终端/PTY 管理，所以保留 1、2、4 的思路，把「终端输出解析」换成更可靠的 **CLI headless 结构化输出流**；第 3 点只作为可选的「导入历史」。

### 3.2 litebuddy 的 Provider 模型

```ts
export interface AgentProvider {
  id: string;                    // 'codebuddy' | 'claude' | 'codex' | 'gemini' | ...
  displayName: string;
  capabilities: {
    streaming: boolean;          // 逐 token 输出
    partialMessages: boolean;    // 更细的增量事件
    images: boolean;
    resume: boolean;
    subagents: boolean;          // 支持 Task/子代理类 research
    hooks: 'native' | 'managed-config' | 'none';
  };
  detect(): Promise<{ installed: boolean; path?: string; version?: string; loggedIn?: boolean }>;
  buildTurn(turn: TurnContext): { cmd: string[]; env?: Record<string,string>; stdin?: string };
  parseLine(line: string): AgentEvent[];          // 本家 JSONL → 统一事件
  resumeArg(sessionId: string): string[];         // 下一轮恢复会话
  sessionIdOf(events: AgentEvent[]): string | null; // 从 init 事件提取
  installHooks(hookUrl: string, token: string): Promise<{ cleanup(): void; settingsArgs: string[]; env: Record<string,string> }>;
  mcpArgs(mcpConfigPath: string): string[];       // 把 litebuddy-mcp 挂给该 CLI
}
```

**统一执行模型：一轮一进程**

- 每条用户消息 spawn 一次 CLI headless 进程；首轮带 `--session-id <uuid>`（或从 init 事件取 id），后续轮带各自 resume 参数。进程 stdout 按行 JSON 解析，映射为 `AgentEvent`；退出即轮次结束；`run.cancel` 发 SIGTERM。
- 好处：所有 CLI 生命周期一致、崩溃隔离、天然可取消；不用维护各家长驻 stdin 协议差异。
- 代价：每轮多 ~0.5–1.5s 启动开销（可接受）；后续若需要可对 CodeBuddy/Claude 做长驻 stdin 优化，不改接口。

**各家调用方式（已在本机确认 CLI 可用，参数以实测为准）**

| Provider | 检测到 | Headless 调用 | 会话恢复 | 事件流（JSONL） |
| --- | --- | --- | --- | --- |
| **CodeBuddy** | `codebuddy` 2.x / `cbc` | `codebuddy -p --output-format stream-json --input-format stream-json --verbose --permission-mode default [--model M] --mcp-config <f> --settings <f> --append-system-prompt …`；用户消息以 stream-json 写 stdin | `--resume <id>` / `--session-id <uuid>` | `system(init/status/usage_update)`、`assistant`（thinking/text/tool_use）、`user`(tool_result)、`result` |
| **Claude Code** | `claude` 2.1.x | `claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-mode default --mcp-config <f> --settings <f> --append-system-prompt …` | `--resume <id>` / `--session-id <uuid>` / `--fork-session` | 与 CodeBuddy 同构（Claude Code stream-json：init/assistant/user/result，含 `stream_event` 增量） |
| **Codex** | `codex` 0.177.x | `codex exec --json --skip-git-repo-check -C <cwd> [--model M] -c <mcp/hook 配置>`；或 `codex exec resume <id>` | `codex exec resume <id>` | `thread.started`、`turn.started/completed`、`item.started/updated/completed`（`command_execution` / `file_change` / `mcp_tool_call` / `agent_message` / `reasoning`） |
| **Gemini CLI** | `gemini` 0.27.x | `gemini -p --output-format stream-json --approval-mode default …` | `-r <id>` / `--resume` | `init`、`message`（delta）、`tool_call`、`tool_result`、`result` |

说明：

- CodeBuddy 与 Claude 的流事件几乎同构，`claude` provider 复用 CodeBuddy 的 `parseLine`（补充 `stream_event` 增量 → `text.delta`）；hook 决策格式也一致。
- Codex：通过 `-c mcp_servers.litebuddy.*` 注入 litebuddy MCP 工具，并固定 `approval_policy="on-request"`、`sandbox_mode="workspace-write"`；headless 下未获批准的请求会被拒绝，MCP 工具通过 `/mcp/authorize` 完整受控；Codex 原生 hooks 的 config 注入留待后续版本（`capabilities.hooks: 'none'`）。
- Gemini CLI：没有独立的 `--settings/--mcp-config` 参数，通过隔离的 `GEMINI_CLI_HOME` 目录注入 `settings.json`（`mcpServers` + `BeforeTool/AfterTool` hooks）。
- 新增一个 agent 的固定成本：一个 provider 文件（`detect/buildTurn/parseLine/resumeArg`）、一段 hook 配置（如该 CLI 支持）、3–5 条真实输出录制的 fixture 单测。其余（策略、UI、工具、存储）全部复用。
- **版本漂移防御**：`parseLine` 采用宽容解析（未知事件忽略、未知 item 类型降级成通用 tool step）；每个 provider 有 `fixtures/<provider>/*.jsonl` 回归测试；CLI 版本变化导致解析失败时降级显示原始文本而非崩溃。
- 首版不做的 agent：只有 TUI 交互模式、没有 headless JSON 流也不支持 hook/MCP 的 CLI（或需要 PTY 抓屏的），不纳入；接入门槛写进 README。

### 3.3 事件归口与策略判定（隐式放行 + 高风险确认）

litebuddy 只在识别到高风险操作时才请求用户确认，其余一律自动放行。hook 仍然保留：用于策略判定 + 补全时间线事件（步骤开始/结束、工具结果）。各家 CLI 的权限交互方式不同，统一由 daemon 的 **hook 端点**处理：

- daemon 启动时起本地 HTTP 端点 `http://127.0.0.1:<port>/hook/:provider`（带启动 token），并生成 `~/.litebuddy/agent-hooks/<provider>-hook.sh`（把 stdin 的 hook payload POST 给 daemon，把 daemon 返回的 JSON 打到 stdout）。
- 每个 provider 用**隔离的配置注入**挂 hook，不污染用户自己的全局设置：
  - **Claude / CodeBuddy**：写临时 settings 文件，`hooks.PreToolUse` + `hooks.PostToolUse` + `hooks.PermissionRequest` 指向 hook 脚本，用 `--settings <file>` 传入。PreToolUse 决策格式（CodeBuddy 文档已确认，Claude 兼容）：`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow|deny","permissionDecisionReason":"…"}}`；daemon 按 `PolicyGuard` 结果即时返回 `allow` / `deny`，仅 `confirm`（高风险）时挂起等待用户确认（hook 脚本 `curl --max-time 600`，卡片允许/拒绝后返回对应决策）。
  - **Codex**：用隔离 `CODEX_HOME` 挂 `[hooks]`；无法被 hook 拦截的动作由 sandbox 档位兜底；备选 `codex app-server` JSON-RPC。
  - **Gemini**：用隔离的 `GEMINI_CONFIG_DIR` 写 hooks（`BeforeTool` / `AfterTool`），`--approval-mode default`，hook 同样按 `PolicyGuard` 结果返回。
- **MCP 工具自判定**：`litebuddy-mcp` 的每个工具在执行前调用 daemon `/mcp/authorize`，daemon 用同一套 `PolicyGuard` 判定并返回 allow / deny；命中 `confirm` 时同样经 `ApprovalQueue` 等待用户在对话卡片或右上角提醒中确认。同时把 `mcp__litebuddy__*` 在 agent 原生层自动放行，避免出现各家 CLI 自己的确认提示。
- 所有判定写 `audit.jsonl`（内部日志，不在 UI 展示），附 `provider`、`decision`（`allow` / `deny`）、`source`（`auto` / `hard-rule` / `user` / `timeout`）。

### 3.4 会话、历史与附件

- **会话 id**：从各 provider 的 init 事件提取（CodeBuddy/Claude：`system init.session_id`；Codex：`thread.started.thread_id`；Gemini：init 的 `session_id`），存 `sessions.db` 的 `sessions` 表（含 `provider` 列）。下一轮用 `resumeArg(id)` 恢复。
- **消息与时间线**：litebuddy 自己持久化（用户/助手消息、步骤），渲染不依赖各家 transcript；transcript 文件只用于可选的「导入历史会话」。
- **附件**：拖拽文件、文件选择、截图统一复制进 `~/.litebuddy/uploads/<sessionId>/`，在用户消息文本的 `<attachments>` 段附绝对路径（图片另附“请先查看图片”提示）；所有 CLI 通用，不依赖各自的多模态消息格式。
- **cwd**：每轮 CLI 进程的工作目录固定为 `~/.litebuddy/workspace`（可通过 `config.json` 修改）；系统提示里约定产物默认写入 `~/.litebuddy/outputs/<sessionId>/`。
- **模型**：provider 顶栏显示“provider · model”（model 从 init/result 事件或配置读取）；`config.json` 可指定每个 provider 的默认 model 与额外参数。

### 3.5 工具层（MCP 通用，不依赖 SDK）

- `litebuddy-mcp`（Bun 脚本，编译为单文件可执行）以 stdio MCP 协议暴露工具，daemon 启动时为每个 provider 生成 MCP 配置文件（`mcpServers.litebuddy` 指向该可执行文件 + 环境变量里的 daemon 地址/token/sessionId）。
- 内置的 Read/Write/Edit/Bash/WebSearch/WebFetch/Agent 等工具由各家 CLI 自带，litebuddy 不重复实现；它们经过 hook 端点做策略判定（§5）。
- `computer_*`（Swift helper）与 `browser_*`（Playwright）作为 `litebuddy-mcp` 的工具实现（§4.2 / §4.3）。
- 搜索与 research 优先用各 CLI 自带能力；不具备的 provider 由 `browser_*` 工具兜底。

## 4. 工具层

### 4.1 文件系统与工作区

- 用户上传的文件/图片、生成的文件/图片都归 litebuddy 管理：
  - `~/.litebuddy/uploads/<sessionId>/`：拖拽、文件选择、截图得到的附件副本（保留原文件名，重名加序号）。
  - `~/.litebuddy/outputs/<sessionId>/`：助手生成的产物（表格、报告、导出图片等）；系统提示要求模型把生成物写到这里。
  - `~/.litebuddy/workspace/`：CLI 进程默认 cwd，临时脚本、中间文件放这里。
- 文件读写/搜索用 CLI 自带的 `Read/Write/Edit/Glob/Grep`；所有绝对路径均可用（例如模型要更新某个 App 文档时），但写入系统目录或 `~/.ssh` 会被硬规则拦截。
- 用户主动截图：面板先隐藏 → `screencapture -i -x <tmp>.png`（区域框选，`-i` 交互）或 `-x` 全屏 → 复制进 `uploads/` → 作为图片附件加入输入队列。

### 4.2 computer use（MCP 工具 `computer_*`）

由 Swift helper 实现，litebuddy-mcp 用长驻子进程 JSON Lines 调用。坐标统一为全局屏幕点（point），helper 内部处理 Retina 缩放。

| 工具 | 说明 |
| --- | --- |
| `computer_screenshot({window?, region?})` | 截全屏或指定窗口，返回 PNG 路径（存 `~/.litebuddy/tmp/`）+ 尺寸 + 窗口列表摘要 |
| `computer_list_windows()` | 窗口列表：app、pid、title、bounds、是否聚焦 |
| `computer_open_app({name})` | 打开或激活 App（`NSWorkspace`） |
| `computer_focus_window({app?, title?})` | 激活窗口 |
| `computer_ui_tree({app?, maxDepth?, maxNodes?})` | 当前 App 的辅助功能树（role/title/value/bounds/actions + 短 id），供模型定位控件 |
| `computer_click({elementId? \| x,y, button?, count?})` | 点击；给 `elementId` 时先解析中心点 |
| `computer_type({text})` | 输入文本（含中文走 CGEvent unicode 串） |
| `computer_key({combo})` | 组合键，如 `cmd+s`、`cmd+shift+4`、`enter` |
| `computer_scroll({x?,y?,dx,dy})` | 滚动 |
| `computer_drag({from, to, duration?})` | 拖拽 |

- 动作后不自动截图，由系统提示引导模型在关键动作后自己调 `computer_screenshot` 确认结果，节省 token。
- 系统权限（与 litebuddy 自身权限无关，仅首次需要）：辅助功能（AX + CGEvent 点击/键盘）、屏幕录制（截图）。Tauri 壳启动时用 `AXIsProcessTrusted` / `CGPreflightScreenCaptureAccess` 检测并引导；helper 作为 App 包内二进制运行时继承主 App 权限。

### 4.3 browser use（MCP 工具 `browser_*`）

Playwright 驱动一个常驻 Chromium（`~/.litebuddy/browser` 持久化 profile，默认无头运行，`LITEBUDDY_BROWSER_HEADED=1` 可显示窗口；未安装 Playwright Chromium 时自动回退系统 Chrome），首版不接管用户已有 Chrome；页面以节流截图（`live.frame`）形式在面板内实时预览。

| 工具 | 说明 |
| --- | --- |
| `browser_open({url})` | 打开/切换到页面 |
| `browser_snapshot()` | 返回精简可访问性树 + 可交互元素的 `ref`（如 `e12`），同时推实时缩略图 |
| `browser_click({ref})` / `browser_type({ref, text, submit?})` / `browser_press({key})` / `browser_scroll({dy})` | 操作 |
| `browser_extract({selector?})` | 提取正文文本（限制长度） |
| `browser_screenshot()` | 视口截图，保存到 `~/.litebuddy/tmp/`，返回路径 |
| `browser_tabs({action})` | 列出/切换/关闭标签页 |

- 每次操作后节流截取视口缩略图，经 daemon 推给 UI 的实时预览卡片。
- 页面元素 `ref` 由 litebuddy-mcp 在 snapshot 时建立并缓存，动作之间失效会提示重新 snapshot。

### 4.4 搜索与 research

优先复用各 CLI 自带检索与子代理能力（WebSearch/WebFetch/Agent/Task/Skill）；不具备的 provider 由 `browser_*` 工具兜底。litebuddy 不重复实现搜索。

## 5. 隐式策略 + 高风险确认 + 右上角提醒

**原则**：不打扰用户。没有权限侧栏、没有开关、没有会话授权；用户和智能体的数据都在 `~/.litebuddy` 内闭环（区内读写/删除全部自动放行）。只有三类结果：`allow`（自动放行）、`deny`（硬规则静默拒绝）、`confirm`（高风险，必须用户确认）。

### 5.1 PolicyGuard 判定

`PolicyGuard.decide({provider, tool, input, sessionId, cwd})`（hook 端点与 `/mcp/authorize` 共用）：

1. **硬规则拒绝**（静默，不打扰用户，把原因返回给模型）：
   - `ComputerUse` 内置工具（应走 `computer_*`）。
   - shell 类（`Bash/PowerShell/command_execution/run_shell_command/exec_command`）命令匹配：`sudo`、`rm -rf /`、`rm -rf ~`、`curl … | sh/bash`、`wget … | sh/bash`、写 `/etc`、`/System`、`/usr`、`~/.ssh`、`~/.codebuddy` 凭据文件等不可逆或凭据相关操作。
   - 写/改类（`Write/Edit/file_change/apply_patch`）路径落在 `~/.ssh`、`/System`、`/usr`、`/etc`、`~/.litebuddy` 以外的其他 App 配置目录。
   - `browser_*` 的 URL 非 `https?://`（`about:` 除外）。
2. **高风险 → 需要用户确认**（`{decision:'confirm', source:'high-risk', reason, summary}`）：
   - shell 类：删除/移动/覆盖类操作（`rm`、`mv`、`dd`、`truncate`、`> 文件`）目标路径不在 `~/.litebuddy` 内；`rm -rf` 目标不在 `~/.litebuddy` 内；`rm -rf ~` / `rm -rf /` 属硬规则。
   - shell 类：安装/卸载/系统级操作（`brew install|uninstall`、`npm/pnpm/bun install -g`、`pip install`、`kill/pkill`、`launchctl`、`chmod/chown`、`defaults write`、`git reset --hard`、`git clean -fd`）。
   - 写类：修改/覆盖 `~/.litebuddy` 之外的已存在文件（如用户桌面原文件、其他 App 文档）；在 `~/.litebuddy` 内的新建/修改/删除自动放行。
   - `computer_*`：打开或操作系统设置/终端/钥匙串等敏感 App；其他 App 的打开/聚焦/点击/输入/截图自动放行。
   - `browser_*`：点击/提交的页面元素文案或 URL 命中支付、下单、删除、发布类关键词（`支付|付款|下单|删除|发布|submit order|pay|delete|publish`）。
3. **其余全部自动放行**（`{decision:'allow', source:'auto'}`）：文件读取、`~/.litebuddy` 内读写删、常规 shell 命令、Web 搜索、App 打开/点击/输入、浏览器常规操作等。
4. 所有判定写 `audit.jsonl`：`{ts, sessionId, provider, tool, summary, decision:'allow'|'deny', source:'auto'|'high-risk-user'|'high-risk-timeout'|'hard-rule'}`（内部日志，仅用于排查，不做 UI）。
5. 若未来需要更强的约束，只放在 `config.json` 的 `policy.extraDeny`（按工具名/命令正则追加拒绝规则），不暴露到界面。

### 5.2 高风险确认流程

- `PolicyGuard` 返回 `confirm` 时，daemon 生成审批项 `{id, sessionId, provider, tool, title, target, detail, createdAt}`，入队 `ApprovalQueue`：
  - WS 推送 `approval.request` → 前端在对话流中插入确认卡片（`允许执行 / 拒绝`）**并**在右上角弹出常驻提醒卡片（同样带 `允许执行 / 拒绝`），两处任一操作都等价。
  - 等待期间对应 hook 请求 / MCP 调用挂起（Claude/CodeBuddy hook 脚本 `curl --max-time 600`；MCP 的 HTTP 请求同样长超时）。
  - `approval.respond {id, action:'allow'|'deny'}` → 推送 `approval.resolved`；若选 `deny`，hook 返回 `deny` + 原因、MCP 返回工具错误文本，模型可继续其余步骤。
  - 用户取消运行 / 会话结束 → 自动拒绝并清理；挂起超过 10 分钟 → 自动拒绝（`high-risk-timeout`）并推送提醒结果。
  - 面板隐藏时提醒卡片仍在右上角常驻；重连后 `pending()` 补发未处理的 `approval.request`。
- 确认只需要一次：允许后该次调用放行；不提供“永久允许”开关，保持权限模型极简。

### 5.3 右上角提醒（通知）

- 触发场景：**任务完成**（`run.end ok`）、**需要用户确认高风险操作**（`approval.request`）、**任务出错**（`run.end error`）。
- 传输：WS `notify {kind:'done'|'approval'|'error', sessionId, approvalId?, title, body}`；前端右上角 toast 栈渲染：
  - `done`：绿色完成标识，展示结果摘要，6 秒自动消失；点击卡片唤起面板并滚动到该会话末尾。
  - `approval`：橙色强调边框，展示高风险说明与命令/目标，带 `允许执行 / 拒绝` 按钮，常驻直到处理；点击正文唤起面板并定位到对话内确认卡片；右上角 `×` 仅收起提醒（不拒绝，卡片仍在对话里）。
  - `error`：红色标识，展示错误摘要，10 秒自动消失；点击定位到错误消息。
- 面板隐藏或应用不在前台时，同时通过 `tauri-plugin-notification` 发 macOS 系统通知；点击系统通知唤起面板并定位。前台时只显示应用内 toast，避免重复打扰（`config.json` 可配置）。
- toast 层位于屏幕右上角（Menu Bar 下方），z-index 高于面板；多条提醒垂直堆叠，新提醒排在下方或上方按时间排序，最多保留 5 条。

## 6. 存储布局

```
~/.litebuddy/
├── config.json          # appearance(system|light|dark, 默认 system), hotkey(默认 Alt+Shift+Space), defaultProvider, providers{model,args}, browser, policy.extraDeny
├── sessions.db          # SQLite(bun:sqlite): sessions(含 provider) / messages / steps
├── audit.jsonl          # 策略判定日志（内部）
├── workspace/           # CLI 默认 cwd（临时脚本、中间文件）
├── uploads/<sessionId>/ # 用户拖拽/选择/截图的附件副本
├── outputs/<sessionId>/ # 助手生成的产物
├── agent-hooks/         # 为各 CLI 生成的 hook 脚本与临时 settings/mcp 配置
├── browser/             # Playwright 持久化 profile
├── tmp/                 # 截图与临时文件（启动时清理 7 天前）
└── logs/                # daemon / helper / 各 CLI stderr 日志
```

## 7. 进程间协议（WebSocket JSON）

**client → daemon**

- `hello {token}` → `hello.ok {version, providers[]}`
- `chat.send {sessionId?, provider?, model?, text, attachments[]}`
- `run.cancel {sessionId}`
- `approval.respond {id, action: 'allow' | 'deny'}`（仅高风险确认）
- `session.list` / `session.create {provider}` / `session.resume {id}` / `session.delete {id}`
- `providers.list` → `providers.state {id, installed, version, loggedIn, models?}`
- `config.get` / `config.set {patch: {appearance?, defaultProvider?, ...}}` → `config.state`
- （截图经 Tauri invoke `capture_screen`，不走 WS）

**daemon → client**

- `session.state {sessionId, provider, title, running}`
- `run.start {sessionId, provider}` / `run.end {sessionId, ok, durationMs, steps}`
- `step.start {id, code, title, meta, detail?}` / `step.update {id, status, meta}` / `step.end {id, status:'done'|'denied'|'error', meta}`
- `text.delta {text}` / `text.done {html}`
- `approval.request {id, sessionId, provider, tool, title, target, detail?, createdAt}` / `approval.resolved {id, action:'allow'|'deny'|'timeout'|'cancelled'}`
- `notify {kind:'done'|'approval'|'error', sessionId, approvalId?, title, body}`
- `config.state {appearance: 'system'|'light'|'dark', defaultProvider, ...}`
- `live.frame {kind:'browser'|'screen', dataUrl, caption}`
- `error {code, message}`

所有来自模型/工具的字符串在渲染前转义，不直接 `innerHTML` 不可信内容。

## 8. 界面

- 以 `prototype/index.html`（v0.2，已移除权限 chip/抽屉/确认卡片）为视觉与交互基线，去掉演示数据与假逻辑，改为由 WS 事件驱动；保持无框架（原生 HTML/CSS/JS）。
- 窗口：Tauri 无边框透明窗口 + `tauri-plugin-global-shortcut`（`Alt+Space`）+ 托盘；面板模式居中悬浮，展开模式可调整大小；`⌥Space` / `Esc` 收起。
- 前端模块：`ui/transport.js`、`ui/store.js`、`ui/render.js`、`ui/composer.js`、`ui/providers.js`、`ui/app.js`。
- 顶栏：品牌 + provider 选择器（显示 `codebuddy · deepseek-v4.1`，点击切换 provider/模型）+ 快捷键按钮 + 外观按钮 + 展开按钮。没有权限入口。
- 快捷键设置：顶栏键盘图标按钮 → 小弹出菜单（当前快捷键、`重新录制`、`恢复默认（⌥⇧Space）`）；录制时捕获下一次按键（至少一个修饰键 + 主键），通过 Rust 命令 `set_hotkey` 重新注册并写回 `config.json`，失败（被占用/无效）时恢复原快捷键并提示；仅 `Shift/⌥ + 字母` 会提示占用正常输入的风险。Rust 启动时读取 `config.json.hotkey`，不可用则按 `Alt+Space` → `Ctrl+Alt+Space` 回退。
- 外观设置：顶栏太阳图标按钮 → 小弹出菜单（`跟随系统` / `浅色` / `深色`，默认跟随系统，当前项高亮）。切换即时生效：设置 `documentElement.dataset.theme = 'light'|'dark'`；`system` 模式监听 `prefers-color-scheme`（Tauri 下同时用 `getCurrentWindow().setTheme(null|'light'|'dark')` 让原生窗口/菜单跟随）；偏好经 `config.set` 持久化到 `config.json`。浅色主题为暖白纸感配色，深色主题为默认暖黑配色，两套共享同一组 CSS 变量。没有独立的设置窗口。
- 输入区：附件队列、文本框、截图/文件按钮、发送；底部提示“文件默认读写 `~/.litebuddy`”。
- 步骤时间线：常规步骤直接执行，无审批卡；仅高风险步骤显示等待状态，并在时间线下方插入确认卡片（`允许执行 / 拒绝`）。每个步骤可展开详情。
- **右上角提醒栈**（`toast-stack`，屏幕右上角、Menu Bar 下方）：`任务完成`（绿色、6s 自动消失、点击唤起面板）、`需要确认`（橙色、常驻、带允许/拒绝、点击定位到对话卡片）、`出错`（红色、10s）；面板隐藏时同样可见，并同步发 macOS 系统通知。
- 新增状态：空对话、连接中/重连中、provider 未安装/未登录引导、辅助功能/屏幕录制未授权横幅（系统级权限，非 litebuddy 权限模型）、运行中可取消、错误卡片带重试。
- 原型中的「实时预览」卡片改为真实 `live.frame` 图片流（节流）。

## 9. 错误处理

| 场景 | 处理 |
| --- | --- |
| provider CLI 未安装 / 未登录 | 引导卡片显示检测结果与安装/登录命令，可切换其他 provider |
| CLI 输出解析失败 / 非零退出 | 当前 run 标 `error`，对话内错误卡显示 stderr 尾部 + 「重试」；未知事件忽略不崩 |
| hook 端点不可达 | hook 脚本回退输出保守 `deny` 并 stderr 记日志 |
| daemon 崩溃 | Tauri 宿主自动重启（退避 1s/3s/10s），WS 重连后从 SQLite 恢复会话 |
| helper 无系统权限 | 工具返回可读错误，顶部横幅引导授权 |
| Playwright 浏览器未安装 | 首次调用提示安装命令并后台自动安装；或改用系统 Chrome |
| 工具输出过大 | 截图限制尺寸、文本截断，避免撑爆上下文 |
| CLI 版本升级导致事件格式变化 | 宽容解析 + 原始文本降级展示；fixture 回归测试报警 |
| 高风险确认无人处理 | 挂起保留在对话与右上角提醒中；10 分钟超时自动拒绝并通知；面板重开补发 |
| 系统通知未授权 / 被勿扰模式拦截 | 应用内右上角 toast 始终兜底，不依赖系统通知 |

## 10. 测试策略

- **daemon 单测**（`bun test`）：PolicyGuard 判定表（默认放行 + 高风险 confirm + 各硬规则拒绝 + 工具名别名）、describe 文案、ApprovalQueue（allow/deny/timeout/cancel/重连补发）、Notifier 触发时机、存储与审计、每个 provider 的 `parseLine` fixture 测试（录制真实 CLI 输出 `fixtures/<provider>/*.jsonl`）。
- **hook 协议测试**：起本地端点，用各 provider 的真实 hook payload 样本打过去，断言 allow / deny / confirm 挂起后的返回 JSON 形状；`/mcp/authorize` 同样覆盖三种结果。
- **集成冒烟**（手动/可选，消耗额度）：切到 codebuddy / claude / codex / gemini 各跑一次“读一个临时文件并回答”，验证流解析、hook 自动放行、MCP 工具调用；再各跑一次高风险命令（如删除 `/tmp` 下临时文件）验证确认卡片与拒绝路径；环境未登录的 provider 自动跳过。
- **helper 冒烟脚本**：`--ping`、窗口列表、当前 App 辅助功能树、截屏输出文件、点击/输入回放。
- **前端 e2e**（Playwright + mock daemon）：悬浮/展开、发送→流式步骤→实时预览→回答、高风险确认卡片（允许 / 拒绝）与右上角提醒（完成、需要确认、出错）、面板隐藏时提醒可见、外观切换（默认跟随系统、选浅色/深色即时生效、刷新后保持、系统配色变化时跟随）、provider 切换、拖拽与截图队列、重连状态。
- **打包验收**：构建 `.app` + `.dmg`，冷启动验证快捷键、托盘、系统权限引导与通知授权、端到端“打开备忘录写一条待办”和“搜索并整理一份资料”，高风险操作在面板隐藏时通过右上角提醒完成确认；分别用两个不同 provider 各跑一遍。

## 11. 里程碑

| 里程碑 | 内容 | 验收标准 |
| --- | --- | --- |
| **M0 骨架** | git 仓库、目录结构、daemon 脚手架、WS 通道、Tauri 壳空窗口 | 应用启动出现悬浮面板，快捷键可显隐，WS 握手成功 |
| **M1 对话打通（CodeBuddy）** | CodeBuddy CLI provider、流解析、SessionManager、前端接入流式回答、resume | 面板里发消息，真实模型流式回复；历史会话可恢复 |
| **M2 策略与确认** | hook 端点 + PolicyGuard + ApprovalQueue + 审计 + 工作区目录约定 | 常规操作无确认直接通过；危险命令被静默拒绝；高风险操作弹确认卡片与右上角提醒；完成时右上角提醒 |
| **M3 附件与截图** | 上传文件入 `~/.litebuddy/uploads`、拖拽真实文件、文件选择、截图进输入队列 | 拖 PDF/图片到面板并让模型总结成功 |
| **M3.5 多 Provider** | Claude / Codex / Gemini provider、provider 切换 UI、fixture 测试 | 同一界面下切换三个以上 provider 均可完成一轮对话与高风险确认 |
| **M4 电脑控制** | Swift helper + `litebuddy-mcp` + `computer_*` 工具 | “打开备忘录写一条待办”在任意已装 provider 下端到端成功（敏感 App 触发确认） |
| **M5 浏览器与调研** | Playwright MCP 工具 + live 预览 | “打开某页面提取要点并总结”成功，实时预览可见（支付/删除类操作触发确认） |
| **M6 打磨交付** | 托盘、自启动、系统通知、外观设置（system/light/dark）、偏好设置、错误引导、打包 `.app`/`.dmg` | 验收场景在一台干净机器上通过；浅色/深色/跟随系统三种外观均正常 |

## 12. 增量更新（2026-12-23）：长期记忆 / 会话管理 / 轻量唤起

### 12.1 长期记忆（参考 Orca bot 的 SOUL.md + MEMORY.md）

- 存储（人类可读、可直接检查）：
  - `~/.litebuddy/SOUL.md`：LiteBuddy 身份、工作方式、记忆原则（进化不是腐化）与使用记忆的方法论。首次启动写入默认内容。
  - `~/.litebuddy/MEMORY.md`：用户确认过的长期事实，按 `用户画像 profile / 偏好 preference / 决策 decision / 工作流 workflow` 分组，每条一行：`- [YYYY-MM-DD] 文本 <!-- id=xxx -->`；上限 60 条，重复（忽略空白/大小写）拒绝，支持更新/删除。
- 注入：`SessionManager` 每轮调用 `buildSystemPrompt(memory.contextForPrompt())`，把 SOUL + MEMORY（含 id）与记忆使用规则拼入系统提示；CodeBuddy / Claude 走 `--append-system-prompt`，Codex / Gemini 拼到本轮 prompt 前。
- **只有用户主动授权才能写入**：
  - 模型使用 MCP 工具 `memory_propose(action: add|update|forget|set_soul, category, text, id?, reason?)` → daemon `POST /memory/propose` → 参数预校验（重复/上限/不存在等直接拒绝，不打扰用户）→ `ApprovalQueue.ask({kind:'memory'})` 挂起 → WS 推送 `approval.request(kind:'memory')` + `notify(approvalKind:'memory')` → 前端对话卡片与右上角提醒显示「长期记忆 · 需要你的确认」，按钮为「同意写入 / 忽略」→ 同意后才写文件并广播 `memory.state`；拒绝/超时/取消不写入。
  - 策略硬规则拒绝任何直接写 `SOUL.md`/`MEMORY.md` 的文件工具或 shell 改写（`>`、`tee`、`sed -i`、`cp/mv/rm` 等），防止绕过确认。
- 对话修改：用户说「记住…／忘掉…／以后都…／更新原则…」→ 模型调用 `memory_propose` → 用户确认；用户也可在顶栏记忆面板查看、手动添加、逐条删除、编辑保存 SOUL（UI 操作为用户主动授权，直接生效）。
- 学习到的内容聚焦用户决策、偏好、可复用工作流与画像；系统提示要求模型先参考记忆减少重复询问、优先 update 而非堆叠、定期建议合并/删除过时条目、主动建议沉淀重复流程，让用户越来越省心（同时避免腐化）。
- 新 WS 消息：`memory.get` / `memory.add` / `memory.update` / `memory.delete` / `memory.soul.set`；服务端 `memory.state {soul, entries[]}`；`memory_failed` 错误。

### 12.2 会话删除

- 单会话删除：完整窗口侧栏会话条目悬停/激活显示 `×`，点击即删除（运行中的会话会先取消）；删除当前会话后回到欢迎页。
- 全量删除：侧栏「清空」按钮，第一次点击变为「确认清空？」（3 秒内再次点击生效），发送 `session.delete_all`；daemon 取消所有运行中会话并清空 `sessions`/`messages` 表后广播 `sessions.state`。
- 不删除 `~/.litebuddy/uploads`/`outputs` 下的文件，避免误删用户产物。

### 12.3 轻量唤起（launcher）与窗口关闭

- 快捷键（含全局唤起）打开时窗口切为紧凑模式：`720×76`、不可缩放、贴屏幕上中部居中；界面只显示一个 Spotlight 风格的圆角输入条（图标 + 输入框 + 截屏/文件/展开/关闭圆按钮），隐藏完整面板。
- 输入框回车：切换到完整面板（`680×760` 居中）并作为新对话发送；点展开/文件/截屏同样切回完整面板继续使用。拖拽文件到 launcher 自动切到完整面板并加入附件队列。
- 托盘点击/「显示 litebuddy」直接打开完整面板（`680×760`）；展开按钮切到 `1040×720`（`window-mode: launcher|panel|expanded` 由 Rust 维护并 emit `window-mode` 事件同步前端，前端 `set_window_mode` 命令触发变更）。
- 窗口关闭：顶栏 `×`、launcher 关闭按钮、`Esc`（无弹层时）、`⌘W` 以及原生关闭请求都隐藏窗口（托盘与 daemon 常驻，不退出应用）；再次用快捷键唤起时回到 launcher 单输入框。

### 12.4 记忆改为「对话决策记录 + 每晚 03:00 Dream」（取代 §12.1 中的面板手动新增与即时确认新增）

- 新增 `DecisionLog`（`~/.litebuddy/decisions.jsonl`）：记录用户在对话中做出的明确决策（`topic / category / decision / context / sessionId / provider / source=conversation`），由 MCP 工具 `decision_record` 调用 daemon `POST /decision/record` 写入（无需弹窗；仅记录用户已做出的决定）；高风险确认卡片的用户允许/拒绝也自动追加（`source=approval`）。`memory_propose` 移除 `add`，仅保留 `update / forget / set_soul`（用户明确要求立即维护记忆/工作原则时仍需确认卡片）；WS `memory.add` 移除。
- 新增 `Dream`（`daemon/src/dream.ts`）：`DreamRunner` 在本地每晚 `03:00` 运行 `runDream`，启动时若错过 03:00 且存在更早的未沉淀决策则补跑；`msUntilNextDream` 计算下一次触发。
  - 读取水位（`dream-state.json.watermark`）之后的决策，按 `topic` 分组，同一 topic 以最新决定为准，通过 `MemoryStore.upsertByTopic` 用固定 id 更新旧条目（不堆叠、重复文本合并）；`source=approval` 且同主题仅一次时跳过不进长期记忆；上限 60 条满时跳过不删除已有记忆。
  - 每次运行写 `DREAM.md`（时间、读取决策数、主题数、新增/更新/无变化/跳过一次性/容量满、变更明细）与 `dream-state.json`（lastDreamAt / lastDreamDate / watermark / lastDream 摘要）。
  - `memory.state` 扩展 `lastDream` 与 `pendingDecisions`；`/decision/record`、Dream 结束、审批决策、记忆维护后均广播。
- 提示词：`SOUL.md` 默认内容更新为「记忆来自用户在对话中的决策，由 03:00 Dream 沉淀」；旧版默认 SOUL 自动迁移，自定义 SOUL 保留。`system-prompt.ts` 引导模型在需要决策的地方给出选项，用户决定后调用 `decision_record`（稳定 topic/类别/第三人称事实），禁止直接新增记忆与直接改文件；`decision_record` 工具加入 `litebuddy-mcp`。
- 前端记忆面板：移除分类下拉 / 文本输入 / 添加按钮；新增状态行显示「每晚 03:00 自动 Dream 沉淀 · 待沉淀 N 条决策 · 上次时间：新增/更新/无变化/跳过」；条目仅保留查看与删除，SOUL 编辑保留；空状态提示等待 Dream 沉淀。
- 测试：`daemon/test/dream.test.ts` 覆盖决策日志校验/单调 ts、`msUntilNextDream`、按 topic 新增/更新/合并/容量满/一次性审批跳过、`DREAM.md` 与水位、启动补跑、`/decision/record` 与 MCP 工具转发；`memory.test.ts` 覆盖 add 禁用与旧 SOUL 迁移；e2e 改为验证无手动新增、对话决策 → 待沉淀计数 → 模拟 Dream 沉淀 → 面板查看/删除。

### 12.5 系统权限横幅修复（2026-12-23）

- 根因：`check_permissions` 之前执行 `Contents/MacOS/litebuddy-helper --check`，而应用未签名（`codesign` 报 not signed），TCC 权限难以绑定到主应用/可能被授予另一份副本；且前端只在启动时检查一次，授权后横幅不会消失。
- 修复：Rust 主进程直接通过 ApplicationServices / CoreGraphics FFI 调用 `AXIsProcessTrusted()` 与 `CGPreflightScreenCaptureAccess()` 检查权限（与用户在系统设置里授权的 LiteBuddy.app 身份一致）；点击横幅链接时用 `AXIsProcessTrustedWithOptions(AXTrustedCheckOptionPrompt)` / `CGRequestScreenCaptureAccess()` 触发系统提示；前端每 1.5s 轮询并在 focus/visibilitychange 时重查，全部授权后自动移除横幅（关闭按钮可手动忽略本次会话）。
- 签名与打包：`tauri.conf.json` 配置 `bundle.macOS.signingIdentity: "-"` 做 ad-hoc 签名；Bun 1.1.42 编译产物自带陈旧签名且尾部附加 payload 无法重签，故将 `litebuddy-daemon` / `litebuddy-mcp` 改为 `bundle.resources` 放入 `Contents/Resources/bin`，`litebuddy-helper` 保留 externalBin 在 `Contents/MacOS`；`codesign --verify --deep --strict` 通过。Rust `spawn_daemon` 从 resource_dir 解析 daemon/mcp 路径并注入 `LITEBUDDY_MCP_BIN`。`build.sh` 将 `/usr/bin` 前置以避开 `/usr/local/bin/xattr` 缺少 `-r` 的问题。
- e2e 增加权限横幅测试：模拟 `check_permissions` 先返回未授权 → 点击链接触发 `open_privacy_settings` 后状态变为已授权 → 轮询自动移除横幅。

### 12.6 Agent 自动检测与模型选择；TCC 稳定签名（2026-12-23）

- **Agent 自动检测与默认选择**：daemon 启动后不再同步等待 CLI 检测：先启动 WS 并输出连接地址，`refreshProviders()` 并行检测各 provider（版本读取超时 2s，避免慢 CLI 拖住启动），按「已安装且已登录优先 → 内置优先级 codebuddy/claude/codex/gemini → 名称」排序，完成后广播 `providers.state`。前端 `syncProviders` 无需用户点击，自动选中排序第一个已就绪 Agent；若当前 Agent 不可用则自动切换到新的第一个就绪 Agent。不再用 `config.defaultProvider` 覆盖自动选择。
- **模型选择**：`ProviderDetect` 增加 `models?: string[]`（CodeBuddy 内置常用模型列表，Claude sonnet/opus/fable/haiku，Codex gpt-6.1-sol/…，Gemini gemini-2.5-*；默认项始终可用且不传 `--model`）。顶栏 Agent 菜单改为两步：选 Agent → 进入「选择模型」（首项「默认（跟随 Agent 设置）」+ 具体模型列表）；选择 Agent 后才调用 `onSelect` 开始新对话，选项显示 `agent · 默认` / `agent · model`。选择结果按 Agent 存入 `config.json.providers.<id>.model`（`config.set` patch 支持 `providers`，自动清理空条目），发送 `chat.send` 时携带 `model`（未选择则不传，沿用 CLI 默认）。
- **TCC 权限失配根因（tccd 日志确认）**：ad-hoc 签名的默认 designated requirement 是 `cdhash`，每次重新打包都会变化；系统设置里残留的旧 cdhash 授权无法匹配新构建（日志：`Failed to match existing code requirement ... old cdhash vs current`），导致已授权仍显示横幅。修复：`build.sh` 在 tauri 生成 app 后用 `codesign --force --sign - --requirements '=designated => identifier "com.litebuddy.app"'` 重新签名，嵌入仅基于 bundle id 的稳定 requirement；随后用 `hdiutil` 打包 dmg。旧版本残留的 litebuddy 条目需在系统设置中移除后重新授权一次，此后重新打包无需重复授权。横幅提示同步补充“移除旧的 litebuddy 条目后重新授权”。

### 12.7 截屏 / 添加文件快捷键（2026-12-23）

- 默认全局快捷键新增：截屏 `Alt+Shift+S`（`⌥⇧S`）与添加文件 `Alt+Shift+F`（`⌥⇧F`），与唤起面板 `Alt+Shift+Space` 一起在 Rust `HotkeyState: HashMap<action, (accel, Shortcut)>` 中管理；同一 Shortcut 不能绑定两个功能，注册失败按各自 fallback（截屏 `Ctrl+Alt+S`→`Ctrl+Alt+Shift+S`，文件 `Ctrl+Alt+F`→`Ctrl+Alt+Shift+F`）回退；`config.json` 增加 `screenshotHotkey` / `fileHotkey`。
- 全局快捷键触发：截屏 → 向主 WebView emit `shortcut:screenshot` → 前端 `captureScreen('region')`（Rust `capture_screen` 隐藏窗口 → `screencapture -i` → 显示窗口）→ 成功后切回完整面板（若原为 launcher）、把截图加入 composer 附件队列并聚焦输入框；文件 → Rust 先 `show_window`（面板）再 emit `shortcut:file` → 前端 `pickFiles()` 打开原生文件对话框，选中文件后加入 composer 附件队列并聚焦输入框。
- 顶栏快捷键菜单扩展为三行（唤起面板 / 截取屏幕 / 添加文件）分别录制 + 「恢复默认（全部）」（Rust `reset_hotkeys` 清空后重新注册默认值）；`get_hotkeys` 返回三项当前实际绑定；截屏/文件按钮 title 与 composer 提示行同步显示当前快捷键；e2e 覆盖默认快捷键显示、录制截屏快捷键与恢复默认。

### 12.8 任务型快捷键：新建会话 / 会话列表（2026-12-23）

- 原则：快捷键只承载高频任务动作（唤起、截屏、选文件、新建会话、会话列表、关闭），不为模型/外观/Provider 等低频配置增加快捷键，避免快捷键体系复杂化。
- 新增全局快捷键（延续 `Alt+Shift+*` 两修饰键 + 字母，易记且不占用常见应用快捷键，均可在顶栏快捷键菜单录制/恢复）：
  - `Alt+Shift+N` 新建会话：Rust `show_window` 打开完整面板并 emit `shortcut:new-chat` → 前端 `startNewChat()` + 输入框聚焦。
  - `Alt+Shift+L` 会话列表：Rust `toggle_sessions_window` 将窗口切为 `expanded`（`1040×720` 居中）并显示会话侧栏；已处于 expanded 且可见时再按收起为 `panel`；窗口隐藏时直接以完整窗口打开。
- 窗口内本地快捷键：`⌘N` 新建会话、`⌘L` 展示/收起会话列表（与按钮 title、`⌘N` 提示一致）。
- 配置/菜单：Config 增加 `newChatHotkey` / `sessionsHotkey`；Rust `HotkeyState` 动作扩展为 toggle/screenshot/file/newChat/sessions（各自 fallback）；快捷键菜单五行录制 + 恢复默认；按钮 title 与 composer 提示行同步显示当前快捷键；e2e 覆盖默认显示、恢复默认与 `⌘N`/`⌘L` 行为。

### 12.9 系统通知（≤20 字简介 + 点击回到相关会话）

- 触发：任务完成（`done`）、需要审批（`approval`）、任务出错（`error`）在 WS `notify` 到达时**始终**通过 Rust 命令 `notify_system` 发送 macOS 系统通知（不再依赖 `document.hidden`）；应用内 toast 保留。
- 简介：`notificationSummary(msg)` 生成「任务标题 · 状态」并限制 ≤20 字（超出省略号），状态为 已完成 / 需确认 / 出错；daemon `notify` 扩展 `taskTitle`（任务完成/出错取会话标题，审批取操作标题 `req.title`）。
- 点击回跳：Rust 在 setup 阶段注册 `NotificationExt::on_action`，通知通过 `.extra("kind"/"sessionId"/"approvalId")` 携带上下文；点击后 `focus_main_window`（隐藏/launcher 时切回 panel，已展开则保持 expanded，show + focus + emit `window-mode`），再 emit `notification-clicked {kind, sessionId, approvalId, actionId}` 给前端。
- 前端：`handleNotificationClick` 根据 `sessionId`/`approvalId` 切换会话并加载历史（新增协议 `session.resume` 回复 `session.messages {sessionId, messages[]}`、侧栏点击也加载历史消息）；审批通知切回相关会话后把仍在 pending 的确认卡片重新挂回 DOM 并滚动定位；同一会话时直接滚动到卡片/底部。
- e2e：新增 fake Tauri 记录 `notify_system` payload，验证完成/审批系统通知标题精确为「〈任务标题〉· 状态」且 ≤20 字；切到新会话后触发 `notification-clicked` 回到原会话展示历史消息，并恢复待处理的审批卡片。

### 12.10 对话产物卡片（点击打开 / 下载）

- 采集：`daemon/src/artifacts.ts` 的 `collectArtifacts` 递归扫描当前会话 `~/.litebuddy/outputs/<sessionId>/`（按 mtime 倒序，深度≤3 跳过隐藏文件），并解析回答 HTML/文本中提到的 `~/.litebuddy/...` 路径；仅保留 litebuddy 数据目录内真实存在的文件（`realpath` 校验防符号链接逃逸），按扩展名分类（image/pdf/doc/sheet/slide/code/archive/audio/video/other），最多 20 个。系统提示补充实际工作目录/输出目录/上传目录，引导模型把产物写入会话 outputs。
- 协议：`Artifact {path,name,kind,size?}`；任务结束时 daemon 先广播 `artifacts {sessionId, items}` 再广播 `run.end`；`session.resume` 回复的 `session.messages` 附带该会话历史产物（来自文件扫描 + 历史回答路径解析）。
- Rust 命令：`open_artifact(path)` 校验路径位于 `~/.litebuddy` 且为真实文件后用 `/usr/bin/open` 打开；`download_artifact(path, name?)` 通过保存对话框（新增 `dialog:allow-save` 能力）复制文件到用户选择位置并返回目标路径。
- 前端：回复底部渲染 `.artifact-card`（类型徽标、文件名、大小/类型、「打开」「下载」按钮），点击卡片主体/打开调用 `open_artifact`，下载调用 `download_artifact`；实时 `artifacts` 事件更新当前回复，历史渲染 `renderHistory` 在消息末尾还原产物卡片；失败时在对话中提示原因（取消保存不提示）。
- 测试：`daemon/test/artifacts.test.ts` 覆盖 outputs 扫描、路径解析、越界/不存在忽略、limit 与类型；`sessions.test.ts` 验证任务结束广播 `artifacts`；e2e 在 fake Tauri 页面验证产物卡片渲染、打开/下载命令参数，以及点击通知重新打开会话后产物卡片恢复。
