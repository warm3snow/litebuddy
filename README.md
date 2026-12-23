# litebuddy

个人使用的轻量桌面超级智能体（macOS）：菜单栏常驻的悬浮面板，可对话、截图/拖拽文件、操作本机 App 与浏览器、读写文件系统。

- **多 Agent 接入**：直接驱动本机已登录的 CodeBuddy / Claude Code / Codex / Gemini CLI（不使用各家 SDK，沿用现有登录与订阅）
- **权限模型**：没有权限侧栏或开关；常规操作自动放行，硬规则静默拒绝，高风险操作在对话内弹确认卡片并在右上角提醒
- **长期记忆**：`~/.litebuddy/SOUL.md`（工作原则）+ `~/.litebuddy/MEMORY.md`（用户画像 / 偏好 / 决策 / 工作流）；只有用户确认过的内容才会写入，可在对话里说「记住…」「忘掉…」或打开记忆面板编辑
- **轻量唤起**：快捷键打开时只显示一个 Spotlight 风格的输入框，回车后展开为完整面板；顶栏、`Esc`、`⌘W` 均可关闭窗口
- **会话管理**：完整窗口侧栏支持单个删除（悬停 ×）与一键清空（二次确认）
- **右上角提醒**：任务完成 / 需要确认 / 出错；面板隐藏时仍可见并尝试发 macOS 系统通知
- **外观**：`跟随系统` / `浅色` / `深色`，默认跟随系统
- **数据目录**：`~/.litebuddy`（`workspace/`、`uploads/<会话>/`、`outputs/<会话>/`、`sessions.db`、`SOUL.md`、`MEMORY.md`、`audit.jsonl` 等）

## 目录

```
litebuddy/
├── prototype/index.html          # 可交互界面原型（视觉与交互基线）
├── daemon/                       # Bun + TS 守护进程（Provider、策略、确认队列、会话、MCP 工具）
│   ├── src/                      # 主入口 main.ts / mcp-server.ts / providers / tools / hooks
│   ├── fixtures/<provider>/      # 真实 CLI 输出录制的 stream-json 样本
│   └── test/                     # bun test 单测与集成测试
├── helper/                       # Swift 辅助进程（辅助功能树、输入事件、截屏）
├── app/                          # Tauri 2 应用壳（前端静态页面 + Rust 宿主）
├── scripts/                      # build.sh / mock-daemon.ts / e2e.mjs / 冒烟脚本 / fixture 录制
└── docs/plans/                   # 技术设计与实现计划
```

## 环境要求

- macOS（x86_64 / arm64）
- [Bun](https://bun.sh) 1.1+
- Rust stable（`app/src-tauri/rust-toolchain.toml` 已固定 stable 通道）
- Xcode Command Line Tools（`swiftc`）
- 至少一个已安装并登录的 Agent CLI：`codebuddy`（或 `cbc`）、`claude`、`codex`、`gemini`

## 开发

```bash
bun install                      # 根目录（e2e 依赖）
cd daemon && bun install         # daemon 依赖
cd app && bun install            # 前端/Tauri CLI 依赖

# 1) 后端单测（含 mock、fixture、hook 协议、MCP stdio 集成）
cd daemon && bun test
cd daemon && bunx tsc --noEmit

# 2) 前端 e2e（mock daemon + Playwright + 系统 Chrome）
bun run test:e2e                 # 根目录

# 3) 浏览器工具冒烟（真实打开 example.com）
bun run scripts/browser-smoke.ts

# 4) helper 冒烟（无系统授权时截屏/辅助功能会返回可读错误）
./helper/build.sh && ./scripts/helper-smoke.sh

# 5) 启动完整应用（Tauri dev：自动起静态服务器、daemon 与窗口）
cd app && bunx tauri dev
```

## 打包

```bash
bun run scripts/build.sh
```

依次完成：编译 Swift helper → 编译单文件 `litebuddy-daemon` / `litebuddy-mcp` → 复制为 Tauri sidecar → `tauri build`。产物位于 `app/src-tauri/target/release/bundle/`（`.app` 与 `.dmg`）。

## 首次使用与系统授权

1. 安装并打开 litebuddy，按默认快捷键 `⌥⇧Space` 唤起：先用紧凑的单输入框快速提问，回车后展开完整对话面板；再次按快捷键或 `Esc` 收起。顶部栏可切换 Agent、查看/编辑长期记忆、设置唤起快捷键、切换外观、展开为完整窗口、关闭窗口。
2. 面板顶部出现授权横幅时，按提示到「系统设置 → 隐私与安全性」为 litebuddy 开启：
   - **辅助功能**：读取界面结构与点击/输入（`computer_*`）
   - **屏幕录制**：截屏（`computer_screenshot` 与面板截图按钮）
   - **通知**（可选）：面板隐藏时弹出 macOS 系统通知
3. 这些是 macOS 系统级授权，与 litebuddy 内部的风险判定无关；litebuddy 自身没有权限设置页。

## 风险判定（隐式策略）

- **自动放行**：文件读取、`~/.litebuddy` 内的读写删、常规命令、搜索、打开/操作普通 App、常规网页操作。
- **硬规则静默拒绝**（不打扰用户，原因返回给模型）：`sudo`、`rm -rf /` / `rm -rf ~`、`curl|sh`、写系统目录、`~/.ssh`、`~/.codebuddy`、`~/.litebuddy/agent-hooks`、内置 `ComputerUse`、非 http(s) URL。
- **高风险需要确认**（对话内卡片 + 右上角常驻提醒，任一处选择允许/拒绝）：删除/覆盖 `~/.litebuddy` 之外的文件、`brew`/全局安装卸载、`kill`/`launchctl`/`chmod`/`chown`/`defaults write`/`git reset --hard`、操作系统设置/终端/钥匙串、支付/下单/删除/发布类浏览器操作。10 分钟未处理自动拒绝。
- 所有判定写入 `~/.litebuddy/audit.jsonl`（内部日志）；可在 `config.json` 的 `policy.extraDeny` 追加拒绝正则。

## 长期记忆

- 存储：`~/.litebuddy/SOUL.md`（LiteBuddy 的身份与工作原则/记忆方法论）与 `~/.litebuddy/MEMORY.md`（用户画像 `profile` / 偏好 `preference` / 决策 `decision` / 工作流 `workflow`，每条一行、带日期与 id）。两文件会注入每次会话的系统提示。
- 授权原则（进化不是腐化）：**只有用户明确授权的内容才能进入记忆**。模型通过 `memory_propose` 工具提出新增/更新/忘记/修改 SOUL，daemon 会挂起并在对话卡片与右上角提醒中请用户确认（“同意写入 / 忽略”）；拒绝或超时不会写入。直接改写这两个文件（Write/Edit/Bash 重定向）会被策略静默拒绝。
- 对话修改：直接说「记住：周报用分段文字」「忘掉关于表格的记忆」「把偏好改成…」，确认卡片点同意即可；也可以说「更新你的工作原则…」修改 SOUL。
- 记忆面板：顶栏脑图标可查看全部记忆（按类别分组，显示条数）、手动添加、逐条删除，以及编辑保存 SOUL.md；上限 60 条，重复内容会被拒绝。
- 自动学习：对话中发现值得跨会话保留的偏好/决策/工作流时，模型会主动提出建议并等待确认；完成后可能建议把重复流程记下来，用户确认后才会调用工具。

## 支持的 Provider 与接入门槛

| Provider | 状态 | 说明 |
| --- | --- | --- |
| CodeBuddy | 已验证 | `codebuddy -p` stream-json + 隔离 settings hooks + MCP；支持 resume |
| Claude Code | 格式已验证 | 与 CodeBuddy 同构，补充 `stream_event` 增量；复用 hook 格式 |
| Codex | 已验证 | `codex exec --json`；`-c mcp_servers.litebuddy.*` 注入 MCP；内置工具受 Codex 自身沙箱与审批策略约束（`on-request` / `workspace-write`），原生 hooks 后续接入 |
| Gemini CLI | 格式已实现 | 隔离 `GEMINI_CLI_HOME` 注入 `settings.json`（MCP + BeforeTool/AfterTool hooks）；需本机已登录 Gemini |

新增一个 CLI 的最低门槛：能非交互运行（headless）、能输出结构化 JSON 事件流（或可解析的稳定输出）、支持 MCP 或 hook（不强制两者都有）。实现一个 `daemon/src/providers/<id>.ts`（`detect / buildTurn / parseLine / resumeArg`），录制 `daemon/fixtures/<id>/*.jsonl` 并补测即可。

付费/额度受限的账号可能返回错误文本（例如 Claude 余额不足），litebuddy 会原样展示模型错误，不影响其他 provider。

## 快捷键

- **默认 `⌥⇧Space`（Alt+Shift+Space）**：唤起 / 收起。唤起时只显示一个紧凑的输入框（可截屏、选文件、展开或关闭），回车后展开为完整面板；托盘点击「显示 litebuddy」直接打开完整面板。不占用 Spotlight（`⌘Space`）、输入法切换（`⌃Space`）和 Alfred / Raycast 常用的 `⌥Space`，也不影响字母输入。
- 顶栏键盘图标 → 可「重新录制」或「恢复默认」；自定义快捷键保存在 `~/.litebuddy/config.json` 的 `hotkey`（例如 `Alt+Shift+L`、`Cmd+Shift+Space`）。
- 录制规则：至少一个修饰键 + 一个主键；与系统或其他应用冲突时应用会恢复原快捷键并提示。**不建议只用 `Shift+字母`**（如 `Shift+L`）：全局生效后会占用正常输入大写字母（界面会给出警告，但仍可保存）。
- 应用启动时若配置的快捷键不可用，会自动回退：`Alt+Space` → `Ctrl+Alt+Space`。
- `Esc`：关闭快捷键/外观/Provider/记忆菜单；取消录制；收起或关闭窗口
- `⌘W` 或顶栏 ×：关闭（隐藏）窗口，托盘常驻；`⏎` 发送 · `⇧⏎` 换行
- 托盘菜单：显示 litebuddy / 开机自启（切换）/ 退出

## `~/.litebuddy` 目录

```
~/.litebuddy/
├── config.json          # appearance(system|light|dark, 默认 system), hotkey(默认 Alt+Shift+Space), defaultProvider, policy.extraDeny
├── SOUL.md              # LiteBuddy 的工作原则与记忆方法论（经确认后修改）
├── MEMORY.md            # 用户确认过的长期记忆（画像/偏好/决策/工作流，每条带 id）
├── sessions.db          # SQLite：会话与消息（支持单个/全量删除）
├── audit.jsonl          # 策略判定日志（内部）
├── workspace/           # Agent CLI 默认 cwd（临时脚本、中间文件）
├── uploads/<sessionId>/ # 用户拖拽/选择/截图的附件副本（不改动原文件）
├── outputs/<sessionId>/ # 助手生成的产物
├── agent-hooks/         # 生成的 hook 脚本、settings、MCP 配置、隔离 GEMINI_CLI_HOME
├── browser/             # Playwright 持久化 profile
├── tmp/                 # 截图与临时文件
└── logs/                # 日志目录
```

## 调试与重录样本

```bash
# 直接与 daemon 对话（ws 地址由 daemon 启动时打印）
cd daemon && LITEBUDDY_HOME=/tmp/lb-test bun run src/main.ts
bun run scripts/ws-cli.ts "<LITEBUDDY_WS 地址>" "读取 /tmp/lb-fixture.txt 并只回复其中内容"
bun run scripts/ws-cli.ts "<LITEBUDDY_WS 地址>" "用 Bash 执行 rm -rf /tmp/lb-risk-file" deny   # 验证高风险确认

# 重录 CodeBuddy 样本
./scripts/capture-fixture.sh
```

环境变量：`LITEBUDDY_TOKEN`（宿主下发）、`LITEBUDDY_PORT`、`LITEBUDDY_HOME`、`LITEBUDDY_MCP_BIN`、`LITEBUDDY_HELPER`、`LITEBUDDY_BROWSER_HEADED=1`（显示浏览器窗口）、`LITEBUDDY_BROWSER_CHANNEL=chrome`（指定浏览器通道）。

## 已知限制

- 打包后的 `.app` 首次使用需要在系统设置中为 litebuddy 重新授权辅助功能/屏幕录制/通知（开发期授权指向终端/调试进程）。
- Claude / Gemini 的真实账号联调取决于本机登录与额度；当前仓库已通过格式 fixture 与单测覆盖其解析与配置生成。
- macOS 系统通知的点击定位依赖通知插件能力，当前由应用内右上角提醒兜底。
- 自动更新、独立偏好设置窗口、Windows/Linux 支持不在首版范围内。
