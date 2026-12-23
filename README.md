# litebuddy

个人使用的轻量桌面超级智能体（macOS）：菜单栏常驻的悬浮面板，可对话、截图/拖拽文件、操作本机 App 与浏览器、读写文件系统。

- **多 Agent 接入**：启动时自动并行检测本机已安装并登录的 CodeBuddy / Claude Code / Codex / Gemini CLI，按「已就绪优先 + 内置顺序」排序并**默认选中第一个**，无需手动检测或点击；直接驱动本机 CLI（不使用各家 SDK，沿用现有登录与订阅）
- **模型选择**：点击顶栏 Agent 菜单选择 Agent 后进入模型列表；首项为「默认（跟随 Agent 设置）」，也可选择该 Agent 的具体模型（如 CodeBuddy 的 deepseek-v4.1-flash、Claude 的 sonnet/opus 等），选择按 Agent 持久化到 `config.json` 的 `providers.<id>.model`
- **权限模型**：没有权限侧栏或开关；常规操作自动放行，硬规则静默拒绝，高风险操作在对话内弹确认卡片并在右上角提醒
- **长期记忆**：对话中的用户决策由 `decision_record` 记入 `~/.litebuddy/decisions.jsonl`，每晚本地 03:00 由 Dream 合并沉淀到 `~/.litebuddy/MEMORY.md`（用户画像 / 偏好 / 决策 / 工作流）；`~/.litebuddy/SOUL.md` 保存工作原则与方法论；记忆面板只用于查看/删除，不提供手动新增
- **轻量唤起**：快捷键打开时只显示一个 Spotlight 风格的输入框，回车后展开为完整面板；顶栏、`Esc`、`⌘W` 均可关闭窗口
- **会话管理**：完整窗口侧栏支持单个删除（悬停 ×）与一键清空（二次确认）
- **对话产物卡片**：回复中生成的文件（写入 `~/.litebuddy/outputs/<会话>/` 或在回答中提到的 `~/.litebuddy/...` 路径）会自动显示为产物卡片，点击卡片或「打开」直接用系统默认应用打开，点「下载」选择保存位置复制文件；历史会话重新打开时同样展示产物卡片
- **右上角提醒与系统通知**：任务完成 / 需要审批 / 出错时同时显示右上角提醒与 **macOS 系统通知**；系统通知简介不超过 20 字（任务标题 + 状态，如「周报整理 · 已完成」「执行终端命令 · 需确认」），点击通知会唤起 LiteBuddy 并回到对应会话（审批通知会定位/恢复对应确认卡片）；面板隐藏时同样可见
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

依次完成：编译 Swift helper → 编译单文件 `litebuddy-daemon` / `litebuddy-mcp`（放入 `Contents/Resources/bin`）→ 复制 `litebuddy-helper` 为 Tauri sidecar → `tauri build`（ad-hoc 签名 app 与 helper）。产物位于 `app/src-tauri/target/release/bundle/`（`.app` 与 `.dmg`）。`build.sh` 在 tauri build 阶段把 `/usr/bin` 放到 `PATH` 前面，避免本机 `/usr/local/bin/xattr`（缺少 `-r`）导致打包失败。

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

## 长期记忆（决策记录 + 每晚 03:00 Dream）

- **记忆不是手动添加的**：记忆面板不再提供新增输入，对话中也不会直接新增记忆。
- **对话中的决策点**：当方案、格式、命名、流程或规则需要你决定时，LiteBuddy 先给出选项与取舍；你做出明确决定后，模型调用 `decision_record` 把这次决策写入 `~/.litebuddy/decisions.jsonl`（稳定的 `topic`、类别 `profile/preference/decision/workflow`、一句第三人称可执行描述、可选 context）。不会记录你未决定的事项、模型猜测、闲聊、一次性任务细节或密码/密钥/证件号等敏感信息。
- 高风险操作确认卡片中的允许/拒绝也会写入决策日志（`source: approval`）。
- **每晚本地 03:00 Dream 自动沉淀**：读取尚未处理的决策并按 `topic` 合并——
  - 同一 `topic` 用最新决定更新旧条目（固定 id，不堆叠）；重复文本合并；
  - 单次高风险操作审批不进入长期记忆（同一审批主题重复出现才沉淀）；
  - 超过 60 条上限时跳过并记录，不删除已有记忆；
  - 结果写入 `~/.litebuddy/MEMORY.md` 与 `~/.litebuddy/DREAM.md`，并更新 `~/.litebuddy/dream-state.json` 水位；若 03:00 时应用未运行，下次启动会补跑错过的决策。
- **注入**：`SOUL.md`（工作原则 + 记忆方法论）与 `MEMORY.md` 注入每次会话的系统提示，模型先参考记忆、减少重复询问，并把新的决策点交给 `decision_record`。
- **记忆面板**：顶栏脑图标查看按类别分组的记忆、条数、待沉淀决策数与上次 Dream 摘要；可删除单条记忆、编辑保存 `SOUL.md`；不能手动新增。
- **对话维护**：明确要求「忘掉关于 X 的记忆」「把记忆改成…」「更新工作原则…」时，模型使用 `memory_propose`（仅 `update / forget / set_soul`）并弹确认卡片，经你同意后生效；`add` 已禁用，新增记忆只能由 Dream 沉淀。
- **防护**：直接改写 `SOUL.md` / `MEMORY.md` 的文件工具或 shell 命令会被策略静默拒绝。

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
- **默认 `⌥⇧S`（Alt+Shift+S）截取屏幕**：任何地方按下即发起区域截屏（隐藏面板 → `screencapture -i` → 完成后自动显示面板并把截图放入对话输入框附件队列，光标定位到输入框）；取消则不添加附件。
- **默认 `⌥⇧F`（Alt+Shift+F）添加文件**：任何地方按下即显示面板并打开系统文件选择对话框，选中的文件自动加入对话输入框附件队列。
- **默认 `⌥⇧N`（Alt+Shift+N）新建会话**：任何地方按下即显示完整面板并开始一个新对话，光标定位到输入框；窗口内也可用 `⌘N`。
- **默认 `⌥⇧L`（Alt+Shift+L）会话列表**：显示完整窗口并展开会话列表侧栏（再次按下收起为普通面板；窗口隐藏时自动打开）；窗口内也可用 `⌘L` 切换会话列表。
- 快捷键只面向高频任务动作（唤起、截屏、选文件、新建/切换会话），不为选择模型、外观设置等低频配置动作设置快捷键。
- 顶栏键盘图标 → 可分别重新录制「唤起面板 / 截取屏幕 / 添加文件 / 新建会话 / 会话列表」五项全局快捷键，或「恢复默认（全部）」；自定义快捷键保存在 `~/.litebuddy/config.json` 的 `hotkey` / `screenshotHotkey` / `fileHotkey` / `newChatHotkey` / `sessionsHotkey`。录制时检查冲突（同一快捷键不能绑定两个功能），被占用或不可用会恢复原值并提示。**不建议只用 `Shift+字母`**（如 `Shift+L`）：全局生效后会占用正常输入大写字母（界面会给出警告，但仍可保存）。
- 应用启动时若配置的快捷键不可用，会自动回退：面板 `Alt+Space` → `Ctrl+Alt+Space`；截屏 `Ctrl+Alt+S` → `Ctrl+Alt+Shift+S`；文件 `Ctrl+Alt+F` → `Ctrl+Alt+Shift+F`；新会话 `Ctrl+Alt+N` → `Ctrl+Alt+Shift+N`；会话列表 `Ctrl+Alt+L` → `Ctrl+Alt+Shift+L`。
- 录制规则：至少一个修饰键 + 一个主键；与系统或其他应用冲突时应用会恢复原快捷键并提示。**不建议只用 `Shift+字母`**（如 `Shift+L`）：全局生效后会占用正常输入大写字母（界面会给出警告，但仍可保存）。
- 应用启动时若配置的快捷键不可用，会自动回退：`Alt+Space` → `Ctrl+Alt+Space`。
- `Esc`：关闭快捷键/外观/Provider/记忆菜单；取消录制；收起或关闭窗口
- 窗口内：`⌘N` 新建会话 · `⌘L` 展示/收起会话列表 · `⌘W` 或顶栏 × 关闭（隐藏）窗口
- `Esc`：关闭快捷键/外观/Provider/记忆菜单；取消录制；收起或关闭窗口；`⏎` 发送 · `⇧⏎` 换行
- 托盘菜单：显示 litebuddy / 开机自启（切换）/ 退出

## `~/.litebuddy` 目录

```
~/.litebuddy/
├── config.json          # appearance(system|light|dark, 默认 system), hotkey(默认 Alt+Shift+Space), defaultProvider, policy.extraDeny
├── SOUL.md              # LiteBuddy 的工作原则与记忆方法论（含 Dream 规则）
├── MEMORY.md            # Dream 沉淀出的长期记忆（画像/偏好/决策/工作流，每条带 id）
├── decisions.jsonl      # 对话/审批中的用户决策日志（Dream 原料）
├── dream-state.json     # Dream 上次运行时间、处理水位与摘要
├── DREAM.md             # 每晚 03:00 Dream 的沉淀记录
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

- 打包后的 `.app` 使用 ad-hoc 签名，并嵌入仅基于 bundle id（`com.litebuddy.app`）的 designated requirement，使 macOS TCC 授权在重新打包后仍可沿用；若系统设置里残留旧版本（旧 cdhash）的 litebuddy 条目，请在辅助功能/屏幕录制列表中移除旧条目后重新授权一次。应用主进程直接检查 TCC 状态（不依赖 sidecar helper），点击横幅中的权限名称会触发系统授权提示并打开对应设置页，授权后横幅会自动消失（无需刷新页面）；若已开启仍提示，请退出并重新打开 LiteBuddy。
- Claude / Gemini 的真实账号联调取决于本机登录与额度；当前仓库已通过格式 fixture 与单测覆盖其解析与配置生成。
- macOS 系统通知需要在「系统设置 → 通知 → LiteBuddy」中允许；通知点击会回到相关会话/确认卡片（应用内右上角提醒同时保留）。
- 自动更新、独立偏好设置窗口、Windows/Linux 支持不在首版范围内。
