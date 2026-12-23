# litebuddy 技术设计

> 日期：2026-12-23 · 状态：已与用户确认方向（原型 `prototype/index.html`）
> 平台：macOS（x86_64 / arm64 通用构建）· 单用户 · 本地运行

## 1. 目标与非目标

**目标**

- 常驻菜单栏的悬浮面板（`⌥Space` 唤起，可展开为完整窗口），不跳出即可完成其他 App 的打开与操作。
- 一站式能力：文件系统读写、截图/拖拽文件进对话框、computer use、browser use、联网搜索与 research。
- 轻量：Tauri 壳 + 单守护进程 + 单个 Swift 辅助二进制；无重型数据库（bun:sqlite 单文件）、无常驻浏览器服务（按需启动）。
- 权限管理简单：7 项能力 ×（允许 / 询问 / 禁止）+ App 白名单 + 本会话授权；每次风险操作都有可理解的确认卡片。
- 底层直接复用 CodeBuddy 完成模型接入、会话与推理；不重复造模型层。

**非目标**

- 多用户、团队协作、RBAC、云端同步。
- Windows / Linux（代码结构保持可移植，但首版只交付 macOS）。
- 自建模型推理服务。

## 2. 总体架构

```
┌─────────────────── litebuddy.app（Tauri 2 · WKWebView）───────────────────┐
│ 前端（无框架 HTML/CSS/JS，源自 prototype/index.html）                       │
│   悬浮面板 / 展开窗口 · 对话 · 步骤时间线 · 审批卡片 · 权限抽屉 · 实时预览   │
│ Rust 宿主                                                                  │
│   ⌥Space 全局快捷键 · 菜单栏托盘 · NSPanel 置顶/非激活显示                  │
│   原生文件拖拽（绝对路径）· 系统权限检测（辅助功能 / 屏幕录制）              │
│   拉起并守护 litebuddy-daemon、litebuddy-helper                             │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ WebSocket  ws://127.0.0.1:<随机端口>?token=<启动令牌>
┌───────────────────────────────▼──────────── litebuddy-daemon（Bun + TypeScript）┐
│ SessionManager ── @tencent-ai/agent-sdk（CodeBuddy Agent SDK）                 │
│   ├─ canUseTool ──▶ PermissionEngine ──▶ 审批队列 ──▶ WS 推送卡片 ──▶ 等待决定   │
│   ├─ Custom Tools（进程内 MCP）: computer_* / browser_*                        │
│   └─ CodeBuddy 内置工具: Read/Write/Edit/Glob/Grep/Bash/WebSearch/WebFetch/Agent │
│ 存储: ~/.litebuddy/ （config.json · permissions.json · sessions.db · audit.jsonl）│
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ stdin/stdout JSON Lines（长驻进程）
┌───────────────────────────────▼──────────── litebuddy-helper（Swift，单二进制）┐
│ lb-ax: 窗口列表 / 辅助功能树 / 点击 / 输入 / 快捷键 / 滚动 / 打开或聚焦 App      │
│ lb-capture: 全屏 / 窗口截图（screencapture，后续可换 ScreenCaptureKit）          │
└───────────────────────────────────────────────────────────────────────────────┘
browser_use：Playwright（Chromium 持久化 profile）由 daemon 进程内驱动，有头窗口可见。
```

**为什么这样切**

- 壳用 Tauri：原型是 HTML/CSS/JS 可直接复用，产物 ~15 MB，常驻内存远低于 Electron；macOS 上走系统 WKWebView，不需要自带浏览器内核。
- 推理走 daemon 而非 Rust：CodeBuddy 生态是 Node/TS，官方 SDK 提供 `canUseTool`、进程内自定义工具、会话恢复，省掉自己解析 `stream-json` 的成本。
- 系统操作用 Swift helper 而非 shell 拼命令：macOS 的辅助功能（AXUIElement）与输入事件（CGEvent）只有原生 API 稳定可靠，且单二进制没有运行时依赖；不引入 `cliclick`、Python 等外部依赖。

## 3. CodeBuddy 接入

已在当前机器确认的事实：

- 本机 `codebuddy` CLI 可用，`-p --output-format stream-json` 输出结构为 `system(init/status/usage_update)`、`assistant`（`content` 含 `thinking` / `text` / `tool_use`）、`result`。
- 官方文档随 CLI 分发于 `dist/web-ui/docs/cn%2Fcli/`：`sdk.md`、`sdk-permissions.md`、`sdk-custom-tools.md`、`sdk-sessions.md`、`hooks.md` 等。
- npm 上 `@tencent-ai/agent-sdk` 最新 0.3.317，TypeScript API 包含：
  - `query({ prompt, options })` 与 session/client API；
  - `canUseTool(toolName, input, { signal, toolUseID, suggestions, blockedPath, decisionReason }) => Promise<{behavior:'allow', updatedInput} | {behavior:'deny', message, interrupt?}>`；
  - `createSdkMcpServer(name, { tools: [tool({ name, description, schema: z.object(...), handler })] })`；
  - `mcpServers`、`permissionMode`、`allowedTools` / `disallowedTools`、`settingSources`。

**使用策略**

1. daemon 用 `@tencent-ai/agent-sdk` 驱动对话；模型沿用本机 CodeBuddy 配置（默认模型，或 `config.json` 指定 `model`）。
2. 不加载用户级 settings（SDK 默认环境隔离，显式传 `settingSources: []`），避免 `~/.codebuddy/settings.json` 里已有的宽松权限或 hooks 绕过 litebuddy 的权限模型；鉴权与模型配置仍由 CodeBuddy 自身提供。
3. `permissionMode: 'default'`，所有需要确认的工具都统一落到 `canUseTool` 回调。
4. 禁用会绕过权限模型或不适合首版的工具：`ComputerUse`（改用自研的、受控的 `computer_*`）、`CronCreate`、`Artifact*`、`WeCom*`、`WeChatReply`、`Channel*` 等；其余内置工具（`Read/Write/Edit/Glob/Grep/Bash/WebSearch/WebFetch/Agent/Task*/Skill/ViewImage/AskUserQuestion` 等）按权限表映射。
5. `appendSystemPrompt` 注入 litebuddy 的系统说明：能力清单、何时用 `computer_*` / `browser_*`、动作后先截图确认、不要绕过授权、附件路径格式。
6. 会话：一个对话一个 session，`sessionId` 持久化在 `sessions.db`；重启后 `resume`。
7. 事件归一化：SDK 消息 → 统一 `AgentEvent`（`run.start / step.start / step.update / step.end / text.delta / approval.request / run.end / error`），WS 推给前端。

**备用路径（若 SDK 与文档不一致或不可用）**

`codebuddy -p --input-format stream-json --output-format stream-json --verbose` 长驻进程 + `PreToolUse` hook 指向 daemon 本地 HTTP 端点做审批（hook 输出 `hookSpecificOutput.permissionDecision`，文档已确认支持 `allow | deny | ask`），自定义工具改为独立 stdio MCP server。接口层不变，只替换适配器。

## 4. 工具层

### 4.1 文件系统与附件

- 文件读写/搜索直接用 CodeBuddy 内置 `Read/Write/Edit/Glob/Grep`，权限映射到 `fs.read` / `fs.write`。
- 前端拖拽（Tauri 原生事件拿到绝对路径）与文件选择器 → `chat.send` 携带 `attachments: [{kind:'file'|'image'|'pdf', path, name}]`；daemon 以文件路径 + 说明拼进用户消息，图片同时传路径（模型用 `ViewImage`/`Read` 读取）。
- 用户主动截图：面板先隐藏 → `screencapture -i -x <tmp>.png`（区域框选，`-i` 交互）或 `-x` 全屏 → 得到临时文件路径 → 作为图片附件加入输入队列。

### 4.2 computer use（自定义工具 `computer_*`）

由 Swift helper 实现，daemon 用长驻子进程 JSON Lines 调用。坐标统一为全局屏幕点（point），helper 内部处理 Retina 缩放。

| 工具 | 说明 |
| --- | --- |
| `computer_screenshot({window?, region?})` | 截全屏或指定窗口，返回 PNG 路径 + 尺寸 + 窗口列表摘要 |
| `computer_list_windows()` | 窗口列表：app、pid、title、bounds、是否聚焦 |
| `computer_open_app({name})` | 打开或激活 App（`NSWorkspace`） |
| `computer_focus_window({app?, title?})` | 激活窗口 |
| `computer_ui_tree({app?, maxDepth?, maxNodes?})` | 当前 App 的辅助功能树（role/title/value/bounds/actions + 短 id），供模型定位控件 |
| `computer_click({elementId? \\| x,y, button?, count?})` | 点击；给 `elementId` 时先解析中心点 |
| `computer_type({text})` | 输入文本（含中文走 CGEvent unicode 串） |
| `computer_key({combo})` | 组合键，如 `cmd+s`、`cmd+shift+4`、`enter` |
| `computer_scroll({x?,y?,dx,dy})` | 滚动 |
| `computer_drag({from, to, duration?})` | 拖拽 |

- 权限：`computer_list_windows / screenshot / ui_tree` 属于观察，映射 `computer`（只读）；其余操作映射 `computer`；`computer_screenshot` 同时受 `screen` 约束（两者取更严）。
- 动作后不自动截图，由系统提示引导模型在关键动作后自己调 `computer_screenshot` 确认结果，节省 token。
- 需要的系统权限：辅助功能（AX + CGEvent 点击/键盘）、屏幕录制（截图）。Tauri 壳启动时用 `AXIsProcessTrusted` / `CGPreflightScreenCaptureAccess` 检测并引导到「系统设置 → 隐私与安全性」；helper 进程继承主 App 权限（作为 App 包内二进制运行），开发期以终端进程运行则对终端授权。

### 4.3 browser use（自定义工具 `browser_*`）

Playwright 驱动一个常驻 Chromium（`~/.litebuddy/browser` 持久化 profile，有头窗口，可配置 headless），首版不接管用户已有 Chrome。

| 工具 | 说明 |
| --- | --- |
| `browser_open({url})` | 打开/切换到页面 |
| `browser_snapshot()` | 返回精简可访问性树 + 可交互元素的 `ref`（如 `e12`），同时推实时缩略图 |
| `browser_click({ref})` / `browser_type({ref, text, submit?})` / `browser_press({key})` / `browser_scroll({dy})` | 操作 |
| `browser_extract({selector?})` | 提取正文文本（限制长度） |
| `browser_screenshot()` | 整页/视口截图，返回路径 |
| `browser_tabs({action})` | 列出/切换/关闭标签页 |

- 每次操作后节流截取视口缩略图，通过 `live.frame` 推给 UI 的实时预览卡片。
- 页面元素 `ref` 由 daemon 在 snapshot 时建立并缓存，动作之间失效会提示重新 snapshot。
- 权限映射 `browser`。

### 4.4 搜索与 research

直接复用 CodeBuddy 内置 `WebSearch` / `WebFetch`、`Agent`（子代理并发调研）、`Skill`（如 `deep-research`）与 `Task*` 工具，映射到 `web` 权限；litebuddy 不重复实现。

## 5. 权限模型

### 5.1 能力与默认档位（与原型一致）

| 能力 key | 覆盖的工具 | 默认 |
| --- | --- | --- |
| `fs.read` | `Read/Glob/Grep/ListMcpResources/ReadMcpResource/ViewImage/LSP` | 允许 |
| `fs.write` | `Write/Edit/NotebookEdit` | 询问 |
| `shell` | `Bash/PowerShell` | 询问 |
| `screen` | `computer_screenshot` | 允许 |
| `computer` | `computer_*`（除 screenshot） | 询问 |
| `browser` | `browser_*` | 询问 |
| `web` | `WebSearch/WebFetch` | 允许 |
| 其他 | 未列出的工具（`Skill`、`AskUserQuestion` 等无害工具默认允许；未知工具一律询问） | 询问 |

### 5.2 决策流程

`canUseTool(toolName, input, opts)` → `PermissionEngine.decide(toolName, input)`：

1. **硬规则**（不可被任何档位或授权覆盖，直接拒绝）：`Bash` 中 `sudo`、`rm -rf /`、`curl … | sh`、写 `~/.ssh`、`/System`、`/usr`；tool 为 `ComputerUse` 直接拒绝（应走 `computer_*`）。
2. **能力档位**：
   - `allow` → 立即 `{behavior:'allow', updatedInput: input}`，审计记 `auto`。
   - `deny` → `{behavior:'deny', message:'该能力已在 litebuddy 权限设置中禁用'}`, 审计记 `policy`。
   - `ask` → 检查**会话授权**（`{tool, scope}`）与**App 白名单**（`computer_open_app` / `computer_focus_window` 的目标 App 在名单内；`computer_click/type/key` 当前聚焦 App 在名单内）→ 命中则允许并审计 `session` / `whitelist`。
3. 否则创建审批项 `{id, sessionId, tool, title, target, label, detail}`，WS 推 `approval.request`，挂起 Promise 等待 `approval.respond {id, action: 'once'|'session'|'deny'}`：
   - `once` → allow（审计 `user`）；
   - `session` → 写入会话 grant（内存 + `sessions.db.session_grants`）后 allow；
   - `deny` → `{behavior:'deny', message:'用户拒绝', interrupt:false}`，模型可继续其余步骤；
   - `AbortSignal` 触发（用户停止/会话结束）→ 清理审批项；
   - 超时 5 分钟 → 自动拒绝并推送 `approval.resolved`；面板隐藏但进程仍在时审批保留，重开面板继续显示。
4. 文案生成：每个工具有一个 `describe(toolName, input)` 生成人话标题/目标/标签（如 `computer_click` → “点击「保存」按钮 · 备忘录”）。

### 5.3 存储与审计

- `~/.litebuddy/permissions.json`：`{ capabilities: {...}, appWhitelist: [...], updatedAt }`。
- `~/.litebuddy/audit.jsonl`：每次决策一行 `{ts, sessionId, tool, summary, decision:'allow'|'deny', source:'auto'|'whitelist'|'session'|'user'|'policy'|'hard-rule'}`，只追加。
- 会话 grant 随会话结束或撤销即失效。

## 6. 存储布局

```
~/.litebuddy/
├── config.json          # model, hotkey, panel(mode), browser(headless), theme
├── permissions.json     # 能力档位 + App 白名单
├── audit.jsonl          # 决策审计
├── sessions.db          # SQLite(bun:sqlite): sessions / messages / session_grants
├── browser/             # Playwright 持久化 profile
├── tmp/                 # 截图与附件临时文件（启动时清理 7 天前）
└── logs/                # daemon / helper 日志（滚动保留）
```

## 7. 进程间协议（WebSocket JSON）

**client → daemon**

- `hello {token}` → `hello.ok {version, model}`
- `chat.send {sessionId?, text, attachments[]}`
- `run.cancel {sessionId}`
- `approval.respond {id, action}`
- `session.list` / `session.create` / `session.resume {id}` / `session.delete {id}`
- `perms.get` / `perms.set {capabilities?, appWhitelist?}` / `grant.revoke {sessionId, id}`
- `capture.request {mode}` （前端触发，返回临时截图路径）

**daemon → client**

- `session.state {sessionId, title, running}`
- `run.start {sessionId}` / `run.end {sessionId, ok, durationMs, steps}`
- `step.start {id, code, title, meta, detail?}` / `step.update {id, status, meta}` / `step.end {id, status:'done'|'denied'|'error', meta}`
- `text.delta {text}` / `text.done {html}`
- `approval.request {...}` / `approval.resolved {id, action}`
- `live.frame {kind:'browser'|'screen', png(base64 或路径), caption}`
- `perm.state {...}` / `audit.appended {...}` / `error {code, message}`

所有来自模型/工具的字符串在渲染前转义（前端用 `esc()`），不直接 `innerHTML` 不可信内容。

## 8. 界面

- 以 `prototype/index.html` 为视觉与交互基线，去掉演示数据与假逻辑，改为由 WS 事件驱动；保持无框架（原生 HTML/CSS/JS）以控制体积与启动速度。
- 窗口：Tauri 无边框透明窗口 + `tauri-plugin-global-shortcut`（`Alt+Space`）+ 托盘；面板模式居中悬浮于屏幕上方，展开模式为可调整大小的普通窗口；`⌥Space` / `Esc` 收起。
- 前端模块拆分：`ui/transport.js`（WS 重连与请求）、`ui/store.js`（会话/运行状态）、`ui/render.js`（消息、时间线、审批卡）、`ui/perm.js`（权限抽屉）、`ui/composer.js`（附件/拖拽/截图）、`ui/app.js`。
- 新增状态：空对话、连接中/重连中、CodeBuddy 未登录引导、辅助功能/屏幕录制未授权横幅（点击跳系统设置）、运行中可取消（`run.cancel`）、审批等待计时、错误卡片带重试。
- 原型中的「实时预览」卡片改为真实 `live.frame` 图片流（节流）。

## 9. 错误处理

| 场景 | 处理 |
| --- | --- |
| CodeBuddy 未登录 / SDK 初始化失败 | 全屏引导卡片，展示 CLI 登录命令与重试按钮 |
| SDK 流中断 / 超时 | 当前 run 标 `error`，对话内错误卡 + 「重试」 |
| daemon 崩溃 | Tauri 宿主自动重启（退避 1s/3s/10s），WS 重连后从 SQLite 恢复会话 |
| helper 无系统权限 | 工具返回可读错误（提示缺失的权限），顶部横幅引导授权 |
| Playwright 浏览器未安装 | 首次调用提示运行安装命令并在后台自动安装 |
| 审批时前端断开 | 审批项保留，重连后补发；5 分钟超时拒绝 |
| 工具输出过大 | 截图限制尺寸、文本截断，避免撑爆上下文 |

## 10. 测试策略

- **daemon 单测**（`bun test`）：PermissionEngine 决策表（每能力 × 每档位 × 会话授权 × 白名单 × 硬规则）、describe 文案、审批超时/中断、存储读写、审计追加、事件归一化（给定 SDK 消息样本 → 期望 AgentEvent）。
- **集成冒烟**（手动/可选，消耗模型额度）：真实 SDK 跑“读一个临时文件并回答”，验证 `canUseTool` 被调用、自定义工具可被模型调用；验证失败时自动回退 CLI 适配器。
- **helper 冒烟脚本**：`--ping`、窗口列表、当前 App 辅助功能树、截屏输出文件、点击/输入回放（用一个测试窗口）。
- **前端 e2e**（Playwright + mock daemon）：悬浮/展开切换、发送→流式步骤→审批卡片→允许/拒绝→回答、权限抽屉变更→标签更新、拖拽与截图队列、重连状态。
- **打包验收**：构建 `.app` + `.dmg`，在新用户目录下冷启动，验证快捷键、托盘、权限引导、端到端“打开备忘录写一条待办”和“搜索并整理一份资料”。

## 11. 里程碑

| 里程碑 | 内容 | 验收标准 |
| --- | --- | --- |
| **M0 骨架** | git 仓库、目录结构、daemon 脚手架、WS 通道、Tauri 壳空窗口 | 应用启动出现悬浮面板，快捷键可显隐，WS 握手成功 |
| **M1 对话打通** | SDK 适配器（含回退）、SessionManager、事件归一化、前端接入流式回答 | 面板里发消息，真实模型流式回复；历史会话可恢复 |
| **M2 权限闭环** | PermissionEngine + `canUseTool` + 审批卡片 + 权限抽屉 + 审计 | 请求写文件/执行命令时弹出卡片，允许/拒绝/本会话授权均生效 |
| **M3 附件与截图** | 拖拽真实文件、文件选择、截图进输入队列 | 拖 PDF/图片到面板并让模型总结成功 |
| **M4 电脑控制** | Swift helper（AX/CGEvent/截屏）+ `computer_*` 工具 + 权限文案 | “打开备忘录写一条待办”端到端成功并可审计 |
| **M5 浏览器与调研** | Playwright 驱动 + `browser_*` 工具 + live 预览 | “打开某页面提取要点并总结”成功，实时预览可见 |
| **M6 打磨交付** | 托盘、自启动、偏好设置、错误引导、打包 `.app`/`.dmg` | 上述验收场景在一台干净机器上通过 |
