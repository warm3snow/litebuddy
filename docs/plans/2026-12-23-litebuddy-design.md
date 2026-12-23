# litebuddy 技术设计

> 日期：2026-12-23 · 状态：已与用户确认方向（原型 `prototype/index.html`）
> 平台：macOS（x86_64 / arm64 通用构建）· 单用户 · 本地运行

## 1. 目标与非目标

**目标**

- 常驻菜单栏的悬浮面板（`⌥Space` 唤起，可展开为完整窗口），不跳出即可完成其他 App 的打开与操作。
- 一站式能力：文件系统读写、截图/拖拽文件进对话框、computer use、browser use、联网搜索与 research。
- 轻量：Tauri 壳 + 单守护进程 + 单个 Swift 辅助二进制 + 一个 stdio MCP server；无重型数据库（bun:sqlite 单文件）、无常驻浏览器服务（按需启动）。
- 权限管理简单：7 项能力 ×（允许 / 询问 / 禁止）+ App 白名单 + 本会话授权；每次风险操作都有可理解的确认卡片。
- **多 Agent 可切换**：首版支持 CodeBuddy / Claude Code / Codex / Gemini CLI，同一套 UI、权限与工具；直接驱动本机已登录的 CLI，不依赖各家 Agent SDK。

**非目标**

- 多用户、团队协作、RBAC、云端同步。
- Windows / Linux（代码结构保持可移植，但首版只交付 macOS）。
- 自建模型推理服务；自建终端模拟器/PTY 界面（不做 TUI 嵌入）。

## 2. 总体架构

```
┌─────────────────── litebuddy.app（Tauri 2 · WKWebView）───────────────────┐
│ 前端（无框架 HTML/CSS/JS，源自 prototype/index.html）                       │
│   悬浮面板 / 展开窗口 · 对话 · 步骤时间线 · 审批卡片 · 权限抽屉 · 实时预览   │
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
│ PermissionEngine ◀── /hook/:provider（各家原生 hook 回调：工具事件 + 审批）       │
│                  ◀── /mcp/authorize（litebuddy-mcp 工具执行前授权）               │
│ 存储: ~/.litebuddy/ （config.json · permissions.json · sessions.db · audit.jsonl） │
└──────────┬────────────────────────────────────┬─────────────────────────────┘
           │ spawn: codebuddy / claude /        │ HTTP 127.0.0.1（随机端口 + token）
           │ codex / gemini（stdio JSONL）      │
┌──────────▼───────────────┐        ┌───────────▼───────────────────────────┐
│ 本机已登录的 Agent CLI    │        │ litebuddy-mcp（stdio MCP server）      │
│ 沿用用户现有登录与订阅     │        │ computer_* · browser_* · capture_*     │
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
- 工具层用独立 **stdio MCP server** 而不是 SDK 的进程内自定义工具：MCP 是各家 CLI 都支持的通用扩展点，这样同一份 `computer_*` / `browser_*` 工具对所有 provider 生效；审批放在 MCP server 执行前，天然不依赖各家 hook 的差异。

## 3. 多 Agent 接入（参考 Orca，不使用各家 SDK）

### 3.1 从 Orca 借鉴了什么

本机安装的 Orca.app（Electron）对约 20 个 agent（`claude`、`codex`、`codebuddy`、`gemini`、`cursor`、`copilot`、`qwen-code`、`qoder`、`opencode`、`amp`、`grok`、`kimi`…）的接入方式，拆解下来是四件事：

1. **agent 描述表**：每个 agent 登记检测命令、启动命令、进程名、提示词注入方式等（`tui-agent-config.js`，如 `codebuddy: { detectCmd: 'codebuddy', detectCmdAliases: ['cbc'], promptInjectionMode: 'argv' }`）。
2. **注入 hook 脚本**：在 `~/.orca/agent-hooks/` 为每个 agent 生成 `claude-hook.sh`、`codebuddy-hook.sh`、`codex-hook.sh`、`gemini-hook.sh`，写进各 agent 的原生 hook 配置（Claude/CodeBuddy 走 settings 的 `PreToolUse` / `PermissionRequest`，Codex 走 config.toml hooks，Gemini 走 settings hooks）；hook 把事件上报本地 HTTP 端点，审批类事件同步等待结果（Orca 的 Claude hook：PreToolUse 超时 8s，PermissionRequest 超时 126s）。
3. **读取原生会话文件**：解析各家 transcript（`~/.claude/projects/*.jsonl`、`~/.codex/sessions/*.jsonl`、`~/.codebuddy/projects/*.jsonl`、`~/.gemini/...`）做历史发现、状态与用量；`out/cli/agents/session-scanner` 等。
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

- CodeBuddy 与 Claude 的流事件几乎同构，`claude` provider 可直接复用 CodeBuddy 的 `parseLine`（用 fixture 校验差异）。
- 新增一个 agent 的固定成本：一个 provider 文件（`detect/buildTurn/parseLine/resumeArg`）、一段 hook 配置（如该 CLI 支持）、3–5 条真实输出录制的 fixture 单测。其余（权限、UI、工具、存储）全部复用。
- **版本漂移防御**：`parseLine` 采用宽容解析（未知事件忽略、未知 item 类型降级成通用 tool step）；每个 provider 有 `fixtures/<provider>/*.jsonl` 回归测试；CLI 版本变化导致解析失败时降级显示原始文本而非崩溃。
- 首版不做的 agent：只有 TUI 交互模式、没有 headless JSON 流也不支持 hook/MCP 的 CLI（或需要 PTY 抓屏的），不纳入；接入门槛写进 README。

### 3.3 审批与事件归口

各家 CLI 的权限提示交互方式不同，litebuddy 统一收口到自己的 **hook 端点**：

- daemon 启动时起一个本地 HTTP 端点 `http://127.0.0.1:<port>/hook/:provider`（带启动 token），并生成 `~/.litebuddy/agent-hooks/<provider>-hook.sh`（脚本只做两件事：把 stdin 的 hook payload POST 给 daemon，把 daemon 返回的 JSON 打到 stdout）。
- 每个 provider 用**隔离的配置注入**挂 hook，不污染用户自己的全局设置（优先用临时文件 / 命令行覆盖）：
  - **Claude / CodeBuddy**：写临时 settings 文件，`hooks.PreToolUse` + `hooks.PermissionRequest` 指向 hook 脚本，用 `--settings <file>` 传入。PreToolUse 决策格式（CodeBuddy 文档已确认，Claude 兼容）：`{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow|deny|ask","permissionDecisionReason":"…"}}`；同时监听 `PostToolUse` / `Notification` / `Stop` 补全时间线。审批挂起时 hook 脚本长轮询等待（curl `--max-time 300`），daemon 在用户点卡片或超时后返回 `allow` / `deny`。
  - **Codex**：用隔离 `CODEX_HOME`（复制登录态所需最小配置 / 指针，参考 Orca 的 managed `CODEX_HOME`）挂 `[hooks]`；Codex 自身审批策略设为最保守档位（不 bypass sandbox），无法被 hook 拦截的动作由 sandbox + `--sandbox` 配置兜底。若 headless hook 覆盖不全，备选 `codex app-server` JSON-RPC（支持原生审批请求）。
  - **Gemini**：用隔离的 `GEMINI_CONFIG_DIR`（或等价配置覆盖）写 hooks（`BeforeTool` / `AfterTool`），并设 `--approval-mode default`；审批挂起时 hook 返回阻止/放行结果。
- **MCP 工具自审批**：`litebuddy-mcp` 的每个工具在执行前调用 daemon `/mcp/authorize`（带会话 id 与调用参数），daemon 走同一套 `PermissionEngine` + 审批卡片；这样无论哪个 agent、无论该 agent 自身 hook 是否完善，`computer_*` / `browser_*` 永远受 litebuddy 权限约束且只弹一次卡片。同时把 `mcp__litebuddy__*` 在 agent 原生权限层自动放行，避免二次确认。
- 所有决策写 `audit.jsonl`，附 `provider` 字段。

### 3.4 会话、历史与附件

- **会话 id**：从各 provider 的 init 事件提取（CodeBuddy/Claude：`system init.session_id`；Codex：`thread.started.thread_id`；Gemini：init 的 `session_id`），存 `sessions.db` 的 `sessions` 表（含 `provider` 列）。下一轮用 `resumeArg(id)` 恢复。
- **消息与时间线**：litebuddy 自己持久化（用户/助手消息、步骤、审批记录），渲染不依赖各家 transcript；transcript 文件只用于可选的「导入历史会话」。
- **附件**：拖拽文件、文件选择、截图统一转成绝对路径，追加到用户消息文本的 `<attachments>` 段（图片另附“先用 ViewImage/Read 查看”提示）；所有 CLI 通用，不依赖各自的多模态消息格式。图片如超过 CLI 限制则以路径方式交给模型读取。
- **模型**：provider 顶栏显示“provider · model”（model 从 init/result 事件或配置读取）；`config.json` 可指定每个 provider 的默认 model 与额外参数。
- **cwd**：每轮在用户主目录下以 sandbox 友好的临时工作目录？首版固定 `~`（可在设置修改），文件操作用绝对路径。

### 3.5 工具层（MCP 通用，不依赖 SDK）

- `litebuddy-mcp`（Bun 脚本，编译为单文件可执行）以 stdio MCP 协议暴露工具，daemon 启动时为每个 provider 生成 MCP 配置文件（`mcpServers.litebuddy` 指向该可执行文件 + 环境变量里的 daemon 地址/token/sessionId）。
- 内置的 Read/Write/Edit/Bash/WebSearch/WebFetch/Agent 等工具由各家 CLI 自带，litebuddy 不重复实现；`fs.read` / `fs.write` / `shell` / `web` 四个能力通过 hook 端点对内置工具做审批（见 §5）。
- `computer_*`（Swift helper）与 `browser_*`（Playwright）作为 `litebuddy-mcp` 的工具实现（设计 §4.2 / §4.3 不变，只是从“SDK 进程内工具”换成“MCP 工具”）。
- 搜索与 research 优先用各 CLI 自带能力（CodeBuddy/Claude 有 WebSearch/Agent 子代理；Codex/Gemini 有自己的检索工具）；不支持的 provider 由 `browser_*` 兜底。

## 4. 工具层

### 4.1 文件系统与附件

- 文件读写/搜索用 CLI 自带的 `Read/Write/Edit/Glob/Grep`（映射 `fs.read` / `fs.write`）。
- 前端拖拽（Tauri 原生事件拿到绝对路径）与文件选择器 → `chat.send` 携带 `attachments: [{kind:'file'|'image'|'pdf', path, name}]` → daemon 拼进用户消息（`<attachments>` 段）。
- 用户主动截图：面板先隐藏 → `screencapture -i -x <tmp>.png`（区域框选，`-i` 交互）或 `-x` 全屏 → 得到临时文件路径 → 作为图片附件加入输入队列。

### 4.2 computer use（MCP 工具 `computer_*`）

由 Swift helper 实现，litebuddy-mcp 用长驻子进程 JSON Lines 调用。坐标统一为全局屏幕点（point），helper 内部处理 Retina 缩放。

| 工具 | 说明 |
| --- | --- |
| `computer_screenshot({window?, region?})` | 截全屏或指定窗口，返回 PNG 路径 + 尺寸 + 窗口列表摘要 |
| `computer_list_windows()` | 窗口列表：app、pid、title、bounds、是否聚焦 |
| `computer_open_app({name})` | 打开或激活 App（`NSWorkspace`） |
| `computer_focus_window({app?, title?})` | 激活窗口 |
| `computer_ui_tree({app?, maxDepth?, maxNodes?})` | 当前 App 的辅助功能树（role/title/value/bounds/actions + 短 id），供模型定位控件 |
| `computer_click({elementId? \| x,y, button?, count?})` | 点击；给 `elementId` 时先解析中心点 |
| `computer_type({text})` | 输入文本（含中文走 CGEvent unicode 串） |
| `computer_key({combo})` | 组合键，如 `cmd+s`、`cmd+shift+4`、`enter` |
| `computer_scroll({x?,y?,dx,dy})` | 滚动 |
| `computer_drag({from, to, duration?})` | 拖拽 |

- 权限：`computer_list_windows` 只读映射 `computer`；`computer_screenshot` 同时受 `screen` 约束（取更严）；其余操作映射 `computer`。
- 动作后不自动截图，由系统提示引导模型在关键动作后自己调 `computer_screenshot` 确认结果，节省 token。
- 系统权限：辅助功能（AX + CGEvent 点击/键盘）、屏幕录制（截图）。Tauri 壳启动时用 `AXIsProcessTrusted` / `CGPreflightScreenCaptureAccess` 检测并引导；helper 作为 App 包内二进制运行时继承主 App 权限。

### 4.3 browser use（MCP 工具 `browser_*`）

Playwright 驱动一个常驻 Chromium（`~/.litebuddy/browser` 持久化 profile，有头窗口，可配置 headless），首版不接管用户已有 Chrome；若本机装有系统 Chrome 可用 `channel:'chrome'` 省下载。

| 工具 | 说明 |
| --- | --- |
| `browser_open({url})` | 打开/切换到页面 |
| `browser_snapshot()` | 返回精简可访问性树 + 可交互元素的 `ref`（如 `e12`），同时推实时缩略图 |
| `browser_click({ref})` / `browser_type({ref, text, submit?})` / `browser_press({key})` / `browser_scroll({dy})` | 操作 |
| `browser_extract({selector?})` | 提取正文文本（限制长度） |
| `browser_screenshot()` | 视口截图，返回路径 |
| `browser_tabs({action})` | 列出/切换/关闭标签页 |

- 每次操作后节流截取视口缩略图，经 daemon 推给 UI 的实时预览卡片。
- 页面元素 `ref` 由 litebuddy-mcp 在 snapshot 时建立并缓存，动作之间失效会提示重新 snapshot。
- 权限映射 `browser`。

### 4.4 搜索与 research

优先复用各 CLI 自带检索与子代理能力（WebSearch/WebFetch/Agent/Task/Skill）；不具备的 provider 由 `browser_*` 工具兜底。litebuddy 不重复实现搜索。

## 5. 权限模型

### 5.1 能力与默认档位（与原型一致）

| 能力 key | 覆盖的工具 | 默认 |
| --- | --- | --- |
| `fs.read` | `Read/Glob/Grep/ViewImage/LSP/ListMcpResources/ReadMcpResource` | 允许 |
| `fs.write` | `Write/Edit/NotebookEdit/apply_patch`（codex 的 `file_change`） | 询问 |
| `shell` | `Bash/PowerShell/exec_command/shell`（codex 的 `command_execution`） | 询问 |
| `screen` | `computer_screenshot` | 允许 |
| `computer` | `computer_*`（除 screenshot） | 询问 |
| `browser` | `browser_*` | 询问 |
| `web` | `WebSearch/WebFetch/WebFetch/webfetch/web_search` | 允许 |
| 其他 | agent 自带的只读/元工具（`TodoWrite/AskUserQuestion/Skill/Task*` 等）默认放行；未知工具一律询问 | 询问 |

工具名在不同 provider 下大小写/命名不同：每个 provider 提供 `toolCap(toolName, input)` 映射，统一映射到上面的能力 key；未映射的按“其他”处理。

### 5.2 决策流程

统一入口 `PermissionEngine.decide({provider, tool, input, sessionId, cwd})`（hook 端点和 `/mcp/authorize` 共用）：

1. **硬规则**（不可被任何档位或授权覆盖，直接拒绝）：`Bash/shell` 中 `sudo`、`rm -rf /`、`curl … | sh`、写 `~/.ssh`、`/System`、`/usr`；工具 `ComputerUse` 直接拒绝（应走 `computer_*`）。
2. **能力档位**：
   - `allow` → 放行，审计 `auto`。
   - `deny` → 拒绝并给出可读原因，审计 `policy`。
   - `ask` → 检查**会话授权**（`{tool, scope}`）与 **App 白名单**（`computer_open_app/focus_window/click/type/key` 的目标/当前聚焦 App 在名单内）→ 命中则放行，审计 `session` / `whitelist`。
3. 否则创建审批项 `{id, sessionId, provider, tool, title, target, label, detail}`，WS 推 `approval.request`，挂起 Promise：
   - `once` → 放行（审计 `user`）；
   - `session` → 写入会话 grant（`sessions.db.session_grants`）后放行；
   - `deny` → 拒绝；模型可继续其余步骤；
   - 会话取消 / `run.cancel` → 清理该会话挂起项；超时 5 分钟自动拒绝；面板隐藏时审批保留，重开补发。
4. hook 侧返回：Claude/CodeBuddy 把结果编码成 `permissionDecision: allow|deny`；MCP 侧返回工具错误文本“用户拒绝”；Codex/Gemini 按其 hook 协议的 allow/deny 字段返回（各 provider 的 `encodeHookDecision` 负责）。
5. 文案生成：每个工具有 `describe(toolName, input)` 生成人话标题/目标/标签（如 `computer_click` → “点击「保存」按钮 · 备忘录”）。

### 5.3 存储与审计

- `~/.litebuddy/permissions.json`：`{ capabilities, appWhitelist, updatedAt }`。
- `~/.litebuddy/audit.jsonl`：每次决策一行 `{ts, sessionId, provider, tool, summary, decision:'allow'|'deny', source:'auto'|'whitelist'|'session'|'user'|'policy'|'hard-rule'}`，只追加。
- 会话 grant 随会话结束或撤销即失效。

## 6. 存储布局

```
~/.litebuddy/
├── config.json          # defaultProvider, providers{model,args}, hotkey, panel, browser, cwd
├── permissions.json     # 能力档位 + App 白名单
├── audit.jsonl          # 决策审计
├── sessions.db          # SQLite(bun:sqlite): sessions(含 provider) / messages / steps / session_grants
├── agent-hooks/         # 为各 CLI 生成的 hook 脚本与临时 settings/mcp 配置
├── browser/             # Playwright 持久化 profile
├── tmp/                 # 截图与附件临时文件（启动时清理 7 天前）
└── logs/                # daemon / helper / 各 CLI stderr 日志
```

## 7. 进程间协议（WebSocket JSON）

**client → daemon**

- `hello {token}` → `hello.ok {version, providers[]}`
- `chat.send {sessionId?, provider?, model?, text, attachments[]}`
- `run.cancel {sessionId}`
- `approval.respond {id, action}`
- `session.list` / `session.create {provider}` / `session.resume {id}` / `session.delete {id}`
- `perms.get` / `perms.set {capabilities?, appWhitelist?}` / `grant.revoke {sessionId, id}`
- `providers.list` → `providers.state {id, installed, version, loggedIn, models?}`
- `capture.request {mode}`（前端经 Tauri invoke 调用，不走 WS）

**daemon → client**

- `session.state {sessionId, provider, title, running}`
- `run.start {sessionId, provider}` / `run.end {sessionId, ok, durationMs, steps}`
- `step.start {id, code, title, meta, detail?}` / `step.update {id, status, meta}` / `step.end {id, status:'done'|'denied'|'error', meta}`
- `text.delta {text}` / `text.done {html}`
- `approval.request {...}` / `approval.resolved {id, action}`
- `live.frame {kind:'browser'|'screen', dataUrl, caption}`
- `perm.state {...}` / `audit.appended {...}` / `error {code, message}`

所有来自模型/工具的字符串在渲染前转义，不直接 `innerHTML` 不可信内容。

## 8. 界面

- 以 `prototype/index.html` 为视觉与交互基线，去掉演示数据与假逻辑，改为由 WS 事件驱动；保持无框架（原生 HTML/CSS/JS）。
- 窗口：Tauri 无边框透明窗口 + `tauri-plugin-global-shortcut`（`Alt+Space`）+ 托盘；面板模式居中悬浮，展开模式可调整大小；`⌥Space` / `Esc` 收起。
- 前端模块：`ui/transport.js`、`ui/store.js`、`ui/render.js`、`ui/perm.js`、`ui/composer.js`、`ui/providers.js`、`ui/app.js`。
- 顶栏：provider 选择器（显示 `codebuddy · deepseek-v4.1`，点击切换 provider/模型）；权限 chip；展开按钮。新对话默认用 `config.defaultProvider`。
- 新增状态：空对话、连接中/重连中、provider 未安装/未登录引导、辅助功能/屏幕录制未授权横幅、运行中可取消、审批等待计时、错误卡片带重试、provider 不支持某能力时的降级提示。
- 原型中的「实时预览」卡片改为真实 `live.frame` 图片流（节流）。

## 9. 错误处理

| 场景 | 处理 |
| --- | --- |
| provider CLI 未安装 / 未登录 | 引导卡片显示检测结果与安装/登录命令，可切换其他 provider |
| CLI 输出解析失败 / 非零退出 | 当前 run 标 `error`，对话内错误卡显示 stderr 尾部 + 「重试」；未知事件忽略不崩 |
| hook 端点不可达 | hook 脚本回退输出保守 `deny` 并 stderr 记日志；UI 提示 |
| daemon 崩溃 | Tauri 宿主自动重启（退避 1s/3s/10s），WS 重连后从 SQLite 恢复会话 |
| helper 无系统权限 | 工具返回可读错误，顶部横幅引导授权 |
| Playwright 浏览器未安装 | 首次调用提示安装命令并后台自动安装；或改用系统 Chrome |
| 审批时前端断开 | 审批项保留，重连后补发；5 分钟超时拒绝 |
| 工具输出过大 | 截图限制尺寸、文本截断，避免撑爆上下文 |
| CLI 版本升级导致事件格式变化 | 宽容解析 + 原始文本降级展示；fixture 回归测试报警 |

## 10. 测试策略

- **daemon 单测**（`bun test`）：PermissionEngine 决策表、toolCap 映射、describe 文案、审批超时/中断、存储与审计、每个 provider 的 `parseLine` fixture 测试（录制真实 CLI 输出 `fixtures/<provider>/*.jsonl`）。
- **hook 协议测试**：起本地端点，用各 provider 的真实 hook payload 样本（PreToolUse/PermissionRequest/BeforeTool）打过去，断言返回的 allow/deny JSON 形状。
- **集成冒烟**（手动/可选，消耗额度）：切到 codebuddy / claude / codex / gemini 各跑一次“读一个临时文件并回答”，验证流解析、hook 审批、MCP 工具调用；环境未登录的 provider 自动跳过。
- **helper 冒烟脚本**：`--ping`、窗口列表、当前 App 辅助功能树、截屏输出文件、点击/输入回放。
- **前端 e2e**（Playwright + mock daemon）：悬浮/展开、发送→流式步骤→审批卡片→允许/拒绝→回答、provider 切换、权限抽屉、拖拽与截图队列、重连状态。
- **打包验收**：构建 `.app` + `.dmg`，冷启动验证快捷键、托盘、权限引导、端到端“打开备忘录写一条待办”和“搜索并整理一份资料”，并分别用两个不同 provider 各跑一遍。

## 11. 里程碑

| 里程碑 | 内容 | 验收标准 |
| --- | --- | --- |
| **M0 骨架** | git 仓库、目录结构、daemon 脚手架、WS 通道、Tauri 壳空窗口 | 应用启动出现悬浮面板，快捷键可显隐，WS 握手成功 |
| **M1 对话打通（CodeBuddy）** | CodeBuddy CLI provider、流解析、SessionManager、前端接入流式回答、resume | 面板里发消息，真实模型流式回复；历史会话可恢复 |
| **M2 权限闭环** | hook 端点 + PermissionEngine + 审批卡片 + 权限抽屉 + 审计 | 请求写文件/执行命令时弹出卡片，允许/拒绝/本会话授权均生效 |
| **M3 附件与截图** | 拖拽真实文件、文件选择、截图进输入队列 | 拖 PDF/图片到面板并让模型总结成功 |
| **M3.5 多 Provider** | Claude / Codex / Gemini provider、provider 切换 UI、fixture 测试 | 同一界面下切换三个以上 provider 均可完成一轮对话与审批 |
| **M4 电脑控制** | Swift helper + `litebuddy-mcp` + `computer_*` 工具 | “打开备忘录写一条待办”在任意已装 provider 下端到端成功并可审计 |
| **M5 浏览器与调研** | Playwright MCP 工具 + live 预览 | “打开某页面提取要点并总结”成功，实时预览可见 |
| **M6 打磨交付** | 托盘、自启动、偏好设置、错误引导、打包 `.app`/`.dmg` | 验收场景在一台干净机器上通过 |
