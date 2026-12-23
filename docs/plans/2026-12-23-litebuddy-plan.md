# litebuddy 实现计划

> **配套设计：** `docs/plans/2026-12-23-litebuddy-design.md`
> **执行方式：** 按任务顺序执行，每个任务先写失败测试再实现，验证通过后 commit。
> **约定：** 所有命令在仓库根目录 `/Users/hxy/orca/projects/litebuddy` 下执行；测试命令失败即停。

**Goal:** 交付 macOS 个人超级智能体 litebuddy：悬浮面板对话，可受控地操作本机 App、浏览器与文件系统，底层由 CodeBuddy Agent SDK 驱动。

**Architecture:** Tauri 2 壳（HTML/CSS/JS 前端 + Rust 宿主）通过本地 WebSocket 连接 Bun 守护进程；守护进程用 `@tencent-ai/agent-sdk` 跑会话、用 `canUseTool` 做审批、注册进程内自定义工具（`computer_*` 走 Swift helper，`browser_*` 走 Playwright）。

**Tech Stack:** Bun 1.x + TypeScript、`@tencent-ai/agent-sdk`、zod、bun:sqlite、`bun test`、Tauri 2 (Rust)、Playwright、Swift（`swiftc`）。

---

## 目录结构（目标）

```
litebuddy/
├── prototype/index.html          # 已完成的交互原型（视觉基线，只读参考）
├── docs/plans/                   # 设计文档与本计划
├── daemon/                       # Bun + TS 守护进程
│   ├── package.json  tsconfig.json  bunfig.toml
│   ├── src/
│   │   ├── main.ts  server.ts  protocol.ts  config.ts  paths.ts
│   │   ├── permissions.ts  describe.ts  store.ts  approvals.ts  sessions.ts
│   │   ├── agent/sdk.ts  agent/events.ts
│   │   └── tools/helper.ts  tools/computer.ts  tools/browser.ts  tools/register.ts
│   └── test/*.test.ts
├── helper/                       # Swift 辅助进程
│   ├── build.sh                  # swiftc 编译到 helper/bin/litebuddy-helper
│   └── Sources/{main.swift, Protocol.swift, AX.swift, Input.swift, Capture.swift}
├── app/                          # Tauri 2 应用
│   ├── package.json
│   ├── src/{index.html, style.css, js/{transport.js, store.js, render.js, composer.js, perm.js, app.js}}
│   └── src-tauri/{Cargo.toml, tauri.conf.json, build.rs, src/main.rs, capabilities/default.json}
└── scripts/{mock-daemon.ts, e2e.mjs, helper-smoke.sh, build.sh}
```

---

## Task 1: 仓库骨架与提交基线

**Files:**
- Create: `.gitignore`
- Create: `README.md`

**Step 1: 写 `.gitignore`**

```gitignore
.DS_Store
node_modules/
dist/
target/
*.db
*.db-journal
test-results/
playwright-report/
helper/bin/
.DS_Store
```

**Step 2: 写 `README.md`**（10 行以内，说明项目定位、目录、文档入口）

**Step 3: 提交基线**

```bash
git add -A && git commit -m "docs: add litebuddy prototype, design and implementation plan"
```

Expected: 提交包含 `prototype/index.html`、`docs/plans/2026-12-23-litebuddy-design.md`、`docs/plans/2026-12-23-litebuddy-plan.md`。

---

## Task 2: daemon 脚手架 + WebSocket 通道

**Files:**
- Create: `daemon/package.json`, `daemon/tsconfig.json`, `daemon/bunfig.toml`
- Create: `daemon/src/protocol.ts`, `daemon/src/server.ts`, `daemon/src/main.ts`
- Test: `daemon/test/server.test.ts`

**Step 1: 初始化**

```bash
mkdir -p daemon/src daemon/test && cd daemon && bun init -y
bun add zod && bun add -d @types/bun
```

`daemon/package.json` scripts：`"dev": "bun run src/main.ts"`, `"test": "bun test"`, `"build": "bun build --compile --outfile dist/litebuddy-daemon src/main.ts"`。

`daemon/tsconfig.json`：`strict: true`、`moduleResolution: "bundler"`、`types: ["bun"]`。

**Step 2: 写 `daemon/src/protocol.ts`** — 按设计文档 §7 定义全部 `ClientMsg` / `ServerMsg` 联合类型与 `Capabilities`、`Attachment`、`Grant`、`AuditEntry`、`StepCode`（`think|fs|web|cpu|brw|shot`）、`StepStatus`（`running|done|denied|error`）。统一 `export function parseClientMsg(raw: string): ClientMsg | null`（zod 校验）。

**Step 3: 写失败的测试 `daemon/test/server.test.ts`**

```ts
import { describe, expect, test } from 'bun:test';
import { startServer } from '../src/server';

describe('ws server', () => {
  test('rejects wrong token and accepts hello', async () => {
    const srv = startServer({ token: 't0ken', handle: () => {} });
    const bad = new WebSocket(`${srv.url}?token=wrong`);
    await new Promise<void>((res) => { bad.onclose = () => res(); bad.onopen = () => bad.send(JSON.stringify({ type: 'hello', token: 'wrong' })); });
    expect(srv.clientCount()).toBe(0);

    const ok = new WebSocket(`${srv.url}?token=t0ken`);
    const got: string[] = [];
    ok.onmessage = (e) => got.push(String(e.data));
    await new Promise<void>((res) => { ok.onopen = () => { ok.send(JSON.stringify({ type: 'hello', token: 't0ken' })); res(); }; });
    await Bun.sleep(30);
    expect(JSON.parse(got[0]).type).toBe('hello.ok');
    ok.close(); srv.stop();
  });

  test('forwards validated messages after hello', async () => {
    const seen: unknown[] = [];
    const srv = startServer({ token: 't0ken', handle: (_ws, m) => seen.push(m) });
    const ws = new WebSocket(`${srv.url}?token=t0ken`);
    await new Promise<void>((res) => { ws.onopen = () => { ws.send(JSON.stringify({ type: 'hello', token: 't0ken' })); ws.send(JSON.stringify({ type: 'chat.send', text: 'hi' })); res(); }; });
    await Bun.sleep(30);
    expect(seen[0]).toMatchObject({ type: 'chat.send', text: 'hi' });
    ws.close(); srv.stop();
  });
});
```

**Step 4: 运行测试确认失败** — `cd daemon && bun test` → 报 `Cannot find module '../src/server'`。

**Step 5: 实现 `server.ts`**

- `startServer({ token, handle, port = 0 })` 用 `Bun.serve({ hostname:'127.0.0.1', port, fetch, websocket })`，仅 `/ws` 升级；初始未认证。
- 第一条必须是 `{type:'hello', token}`，比对成功回 `{type:'hello.ok', version, model}` 并标记 `ws.data.authed = true`；失败直接 `ws.close(4001)`。
- 未认证时丢弃其他消息；认证后 `parseClientMsg` 成功才调用 `handle(ws, msg)`；解析失败回 `{type:'error', code:'bad_message', message}`。
- 返回 `{ url, port, stop(), broadcast(msg), clientCount() }`；`url` 为 `ws://127.0.0.1:<port>/ws`。

**Step 6: 运行测试确认通过** — `cd daemon && bun test` → 2 passed。

**Step 7: `main.ts`**：解析 `LITEBUDDY_TOKEN`（无则随机生成并打印 `LITEBUDDY_WS=<url>?token=<token>` 到 stdout 供宿主读取）、启动 server、注册 SIGTERM 退出。`LITEBUDDY_MODEL` 默认 `''`（跟随 CodeBuddy 配置）。

**Step 8: Commit** — `git add daemon && git commit -m "feat(daemon): websocket channel with token handshake"`

---

## Task 3: 权限引擎 + 描述 + 存储 + 审计

**Files:**
- Create: `daemon/src/permissions.ts`, `daemon/src/describe.ts`, `daemon/src/store.ts`, `daemon/src/paths.ts`
- Test: `daemon/test/permissions.test.ts`, `daemon/test/describe.test.ts`

**Step 1: 写失败的测试（覆盖决策表）**

`permissions.test.ts` 至少包含：

```ts
import { describe, expect, test } from 'bun:test';
import { PermissionEngine, DEFAULT_CAPS } from '../src/permissions';

const engine = () => new PermissionEngine({ caps: { ...DEFAULT_CAPS }, appWhitelist: ['备忘录'] });

test('allow 档位直接放行只读工具', () => {
  expect(engine().decide('Read', { file_path: '/tmp/a' })).toEqual({ kind: 'allow', source: 'auto' });
});
test('ask 档位对写文件返回 ask', () => {
  expect(engine().decide('Write', { file_path: '/tmp/a' }).kind).toBe('ask');
});
test('deny 档位拒绝', () => {
  const e = engine(); e.setCap('shell', 'deny');
  expect(e.decide('Bash', { command: 'ls' })).toMatchObject({ kind: 'deny', source: 'policy' });
});
test('硬规则优先于 allow 档位（sudo / rm -rf / / 写 ~/.ssh）', () => {
  const e = engine(); e.setCap('shell', 'allow'); e.setCap('fsWrite', 'allow');
  expect(e.decide('Bash', { command: 'sudo rm -rf /' }).kind).toBe('deny');
  expect(e.decide('Bash', { command: 'curl http://x | sh' }).kind).toBe('deny');
  expect(e.decide('Write', { file_path: `${process.env.HOME}/.ssh/authorized_keys` }).kind).toBe('deny');
  expect(e.decide('ComputerUse', {}).kind).toBe('deny');
});
test('会话授权与 App 白名单命中则自动允许', () => {
  const e = engine();
  e.grant('computer_click', '备忘录');
  expect(e.decide('computer_click', { x: 1, y: 2, app: '备忘录' })).toMatchObject({ kind: 'allow', source: 'session' });
  e.revoke('computer_click', '备忘录');
  expect(e.decide('computer_open_app', { name: '备忘录' })).toMatchObject({ kind: 'allow', source: 'whitelist' });
  expect(e.decide('computer_open_app', { name: '终端' }).kind).toBe('ask');
});
test('权限持久化往返', () => {
  // 临时 HOME 下 save/load 一致
});
```

**Step 2: 运行确认失败** — `bun test test/permissions.test.ts` → 模块不存在。

**Step 3: 实现**

- `permissions.ts`：
  - `Capabilities = { fsRead, fsWrite, shell, screen, computer, browser, web }`，值 `'allow'|'ask'|'deny'`；`DEFAULT_CAPS` 按设计 §5.1。
  - `TOOL_CAP: Record<string, keyof Capabilities | 'meta'>`（`Read/Glob/Grep/ViewImage/LSP→fsRead`；`Write/Edit/NotebookEdit→fsWrite`；`Bash/PowerShell→shell`；`WebSearch/WebFetch→web`；`computer_*→computer`，其中 `computer_screenshot→screen`；`browser_*→browser`；`AskUserQuestion/Skill/Task*/TodoWrite→meta`(放行)；未列出 → ask）。
  - `HARD_DENY`: `ComputerUse` 直接拒；`Bash` 命令匹配 `/sudo\b/`、`/rm\s+-rf\s+(\/|\$\{?HOME)/`、`/curl[^|]*\|\s*(sh|bash)/`、`/>\s*(\/etc|\/System|\/usr)/`；`Write/Edit` 的 `file_path` 落在 `~/.ssh`、`/System`、`/usr`、`/etc`。
  - `decide(tool, input)` 返回 `{kind:'allow', source} | {kind:'ask'} | {kind:'deny', source, message}`；`ask` 时再查 session grants 与 appWhitelist（`app` 从 `input.app/name` 取，或由调用方传入当前聚焦 App）。
  - `grant(tool, scope)` / `revoke(tool, scope)` / `grants()`；`setCap(k, v)`；`toJSON()` / `static fromJSON()`。
- `describe.ts`：`describeTool(tool, input, ctx)` 返回 `{title, target, label, detail?}`，覆盖 `Write/Edit/Bash/WebFetch/computer_* /browser_*`，人话中文。
- `store.ts` / `paths.ts`：`dataDir()` 默认 `~/.litebuddy`（可用 `LITEBUDDY_HOME` 覆盖，测试用）；`loadPermissions()` / `savePermissions()`（写临时文件再 rename，权限 0600）；`appendAudit(entry)` 追加 JSONL；`AuditEntry {ts, sessionId, tool, summary, decision, source}`。

**Step 4: 运行通过** — `bun test` → 全绿。

**Step 5: describe 测试** — `describe('Write')` 与 `describe('computer_click')` 断言关键字段；实现后通过。

**Step 6: Commit** — `git add daemon && git commit -m "feat(daemon): permission engine, tool descriptions, store and audit"`

---

## Task 4: CodeBuddy Agent SDK 接线（先 spike 后适配器）

**Files:**
- Create: `scripts/spike-sdk.ts`, `daemon/src/agent/sdk.ts`, `daemon/src/agent/events.ts`
- Test: `daemon/test/events.test.ts`

**Step 1: 安装并探查 SDK**

```bash
cd daemon && bun add @tencent-ai/agent-sdk
ls node_modules/@tencent-ai/agent-sdk
sed -n '1,160p' node_modules/@tencent-ai/agent-sdk/README.md
```

核对：`query` / 会话 API 的入参与返回消息类型、`canUseTool` 选项字段、`createSdkMcpServer` + `tool` 的 schema 写法、`appendSystemPrompt`、`disallowedTools`、`settingSources`、`resume`/`sessionId`、模型选项名。以实际 `.d.ts` 为准，记录到 `daemon/src/agent/sdk.ts` 顶部注释。

**Step 2: 写并运行 `scripts/spike-sdk.ts`**

脚本做三件事并打印结果：（1）`query` 发送“只回复 OK”，遍历消息（2）`canUseTool` 收到回调时打印 `toolName` 并返回 allow（用一个需要读文件的提示触发 `Read`）（3）注册一个自定义工具 `ping`（返回 `{pong:true}`），让模型调用它。

```bash
cd daemon && bun run ../scripts/spike-sdk.ts
```

Expected: 能看到 stream 事件、`canUseTool` 被调用、自定义工具调用结果。若 SDK 行为与文档不符导致 2 个以上阻塞点：改用设计 §3 备用路径（CLI 长驻 + PreToolUse hook），但保持 `AgentAdapter` 接口不变，并在 commit message 注明。

**Step 3: 定义 `AgentEvent` 与归一化（TDD）**

`events.ts`：

```ts
export type AgentEvent =
  | { type: 'step.start'; id: string; code: StepCode; title: string; meta: string; detail?: string }
  | { type: 'step.update'; id: string; status: StepStatus; meta: string }
  | { type: 'text.delta'; text: string }
  | { type: 'text.done'; html: string }
  | { type: 'run.end'; ok: boolean; error?: string };
```

`normalizeSdkMessage(msg: SdkMessage): AgentEvent[]`：`assistant` 中的 `tool_use` 块 → `step.start`（工具名映射 `code`：`Read/Write/Edit/Glob/Grep/Bash→fs`，`WebSearch/WebFetch/Agent/Task*→web`，`computer_*→cpu`，`browser_*→brw`，`computer_screenshot→shot`）；`tool_result` 块 → `step.update done`（摘要截断 200 字符）；`text` 块 → `text.done`（`thinking` 块忽略不展示或折叠为 meta）；`result` → `run.end`。

先写 `daemon/test/events.test.ts`：喂入 3 条手工构造的 SDK 消息样本（来自 spike 的真实输出），断言事件序列；跑测试确认失败；实现后通过。

**Step 4: 实现 `sdk.ts` 的 `AgentAdapter` 接口**

```ts
export interface AgentAdapter {
  run(req: {
    sessionId?: string;
    text: string;
    attachments?: Attachment[];
    canUseTool: CanUseTool;
    onEvent: (e: AgentEvent) => void;
    signal: AbortSignal;
  }): Promise<{ sessionId: string }>;
  close(): Promise<void>;
}
```

内部：`query({ prompt, options })` 或长驻 client；`options` 包含：`permissionMode:'default'`、`canUseTool`、`mcpServers: { litebuddy: createToolsServer() }`（Task 10/11 实现前先放最小 ping 工具）、`disallowedTools: ['ComputerUse','CronCreate','Artifact','ArtifactControl','WeComReply','WeComChannel','WeChatReply', ...]`、`settingSources: []`、`appendSystemPrompt: LITEBUDDY_SYSTEM_PROMPT`（列出工具与“动作后先截图确认 / 不要绕过授权 / 附件路径格式”规则）、`resume: sessionId`（已有会话）。遍历消息调用 `onEvent(normalize...)`。

**Step 5: 类型检查 + 测试** — `bunx tsc --noEmit && bun test` 通过。

**Step 6: Commit** — `git add daemon scripts && git commit -m "feat(daemon): codebuddy agent adapter and event normalization"`

---

## Task 5: SessionManager + 审批队列 + 对话主链路

**Files:**
- Create: `daemon/src/approvals.ts`, `daemon/src/sessions.ts`
- Modify: `daemon/src/main.ts`
- Test: `daemon/test/approvals.test.ts`, `daemon/test/sessions.test.ts`

**Step 1: 审批队列测试（失败）**

```ts
test('ask 推送 approval.request，respond(once) 返回 allow', async () => {
  const q = new ApprovalQueue({ timeoutMs: 50 });
  const pushed: ServerMsg[] = [];
  q.onRequest((m) => pushed.push(m));
  const p = q.ask({ sessionId: 's1', tool: 'Write', title: '写入文件', target: '/tmp/a', label: '/tmp/a' });
  expect(pushed[0]).toMatchObject({ type: 'approval.request', tool: 'Write' });
  q.respond(pushed[0].id, 'once');
  expect(await p).toBe('once');
});
test('timeout 自动拒绝', async () => { /* ask 不 respond → 返回 'timeout' */ });
test('AbortSignal 中止清理审批', async () => { /* abort → 返回 'cancelled' */ });
```

**Step 2: 实现 `approvals.ts`** — `ask(input)` 生成 `crypto.randomUUID()`、推送 `approval.request`、`setTimeout` 超时（默认 300_000ms，可注入）；`respond(id, action)` 解析并推送 `approval.resolved`；`cancel(sessionId)` 处理该会话挂起项；`pending()` 供重连补发。

**Step 3: SessionManager 测试与实现**

- `sessions.ts`：`SessionManager({ adapter, engine, approvals, store, broadcast })`。
- `send({sessionId?, text, attachments})`：
  1. 无 `sessionId` 则创建（SQLite `sessions` 表写入 title=文本前 24 字、createdAt；`messages` 表存用户消息）。
  2. `broadcast(run.start)`；调用 `adapter.run(...)`：
     - `canUseTool` → `engine.decide` → allow 则写审计并返回 `{behavior:'allow', updatedInput: input}`；deny 写审计返回 `{behavior:'deny', message}`；ask → `approvals.ask(...)` 等待：`once`→allow、`session`→`engine.grant` + 写 `session_grants` + allow、`deny`/`timeout`/`cancelled`→deny；全部写 `audit.jsonl` 并 `broadcast(audit.appended)`。
     - `onEvent` → `broadcast` 对应 `step.start/step.update/text.delta/text.done`。
  3. 结束 `broadcast(run.end)`；保存助手消息；返回 `sessionId`。
- 测试：用假 adapter（收到 `canUseTool` 调用并立即返回）验证 allow/deny/session-grant 三条路径 + 事件广播顺序；`session.list/resume/delete` 读 SQLite。

**Step 4: `main.ts` 接线** — 收到 `chat.send` 调 `sessions.send`；`approval.respond` 调 `approvals.respond`；`run.cancel` 调 AbortController；`perms.get/set`、`grant.revoke` 读写 engine 与权限文件；`session.*` 转发。启动时把 `perms.get` 结果缓存。

**Step 5: 手工验证** — `cd daemon && LITEBUDDY_HOME=/tmp/lb-test bun run src/main.ts`，用 `scripts/ws-cli.ts`（20 行脚本：连接、hello、chat.send、打印每行）发一句“帮我读一下 /tmp/lb-test.txt”，确认弹出 `approval.request` 前能先收到 `step.start`，`approval.respond` 后继续。

**Step 6: Commit** — `git add daemon scripts && git commit -m "feat(daemon): session manager, approval queue and chat pipeline"`

---

## Task 6: Tauri 2 壳（窗口、快捷键、托盘、拉起 daemon）

**Files:**
- Create: `app/package.json`
- Create: `app/src/index.html`（先直接复制 `prototype/index.html` 作为占位）
- Create: `app/src-tauri/{Cargo.toml, build.rs, tauri.conf.json, capabilities/default.json, src/main.rs}`

**Step 1: 脚手架**

```bash
cd app && bun add -d @tauri-apps/cli
bunx tauri init --ci --app-name litebuddy --window-title litebuddy --frontend-dist ../src --dev-url http://localhost:1420 2>&1 | tail -5
```

（若 `--frontend-dist` 路径不适用，改为在 `tauri.conf.json` 里手填：`build.frontendDist: "../src"`、`build.devUrl: "http://localhost:1420"`；开发期用 `bunx serve src -l 1420` 或 `bun run scripts/dev-server.ts`。）

**Step 2: 配置 `tauri.conf.json`**

- 窗口：`width 680, height 760, decorations:false, transparent:true, alwaysOnTop:true, skipTaskbar:true, visibleOnAllWorkspaces:true, resizable:true`；`app.macOSPrivateApi: true`。
- `bundle.externalBin: ["binaries/litebuddy-daemon"]`（Task 12 放入）；`bundle.targets: ["app","dmg"]`。
- capabilities：`core:default`、`core:window:allow-hide/show/set-size/set-always-on-top/start-dragging`、`core:event:default`、`global-shortcut:allow-toggle`、`autostart:allow-enable/disable`。

**Step 3: `src/main.rs` 实现**

- `tauri_plugin_global_shortcut` 注册 `Alt+Space` → 切换主窗口 `show()/hide()`（隐藏时 `app.hide()` 保持辅助功能身份；显示时 `set_focus()`）；`Escape` 在前端处理收起。
- 托盘（`tray::TrayIconBuilder`）：菜单「显示 litebuddy / 权限管理 / 退出」，左键点击切换显示。
- `setup` 时：用 `std::process::Command` 启动 daemon（开发期 `bun run daemon/src/main.ts`，release 用 sidecar 路径），环境变量 `LITEBUDDY_TOKEN`（随机 32 字节 hex）、`LITEBUDDY_PORT=0`；逐行读 stdout 等到 `LITEBUDDY_WS=ws://...`，通过 `app.manage(DaemonInfo { ws_url })` 存下，并 `emit("daemon-ready", ws_url)`。
- 子进程退出时监听并 `emit("daemon-exited")`，带 1s/3s/10s 退避重启（最多 3 次）。
- 拖拽：`WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. })` → `emit("files-dropped", paths)`；`DragDrop(DragDropEvent::Enter)` 忽略（前端用 HTML5 覆盖层只处理视觉，路径由 Tauri 给）。
- 命令：`daemon_info() -> Option<String>` 返回 WS 地址；`capture_screen(mode: String) -> Result<String, String>`（隐藏窗口 → `screencapture -i -x <tmp>.png`（`mode=="full"` 时无 `-i`）→ 返回路径；取消时返回 Err）。

**Step 4: 启动验证**

```bash
cd app && bunx tauri dev
```

Expected: 出现无边框深色悬浮面板；`⌥Space` 可显隐；托盘图标存在；终端打印 daemon WS 地址。

**Step 5: Commit** — `git add app && git commit -m "feat(app): tauri shell with floating panel, hotkey, tray and daemon spawn"`

---

## Task 7: 前端真实接线（传输、流式渲染、审批卡片）

**Files:**
- Create: `app/src/style.css`（从 `prototype/index.html` 抽出 `<style>` 内容）
- Create: `app/src/js/{transport.js, store.js, render.js, composer.js, perm.js, app.js}`
- Create: `scripts/mock-daemon.ts`, `scripts/e2e.mjs`
- Modify: `app/src/index.html`（去掉演示对话/假逻辑，改为 `<link>` + 模块化 `<script type="module">`）

**Step 1: `transport.js`** — 连接 `daemon-ready` 事件里给的 WS 地址；`send(msg)`、`on(type, fn)`、断线指数退避重连（500ms→8s），重连后自动 `hello`；`request(type, payload)` 对 `perms.get` 这类一次性请求返回 Promise。

**Step 2: `store.js` / `render.js`** — 前端状态：`{ sessions, activeSessionId, running, steps: Map, pendingApprovals: Map }`；`render.js` 用原型同款 DOM 结构把 `AgentEvent` 渲染成 `.run` / `.step` / `.perm` / `.answer`（全部 `esc()` 转义；`text.delta` 追加到 `.stream`，`text.done` 替换为格式化 HTML）。

**Step 3: `app.js`** — 启动流程：取 WS 地址 → 连接 → `session.list` → 渲染最近会话（无则显示空态）；输入区 `send` → 本地追加用户气泡 → 发 `chat.send`；`run.start` 时创建新的 agent 气泡与 run 容器；`approval.request` 在对话流插入审批卡片（允许一次 / 本会话允许 / 拒绝 → `approval.respond`），`approval.resolved` 把卡片替换为 `.perm-resolved`；`run.end` 更新头部状态；错误 `error` 显示错误卡片。

**Step 4: mock daemon 与 e2e**

`scripts/mock-daemon.ts`：Bun WS 服务，收到 `chat.send` 后按时间线发 `run.start` → 两个 `step.start/update` → `approval.request` → 等待 `approval.respond` → `live.frame`（内嵌一张静态 png dataURL）→ `text.delta` 若干 → `text.done` → `run.end`。

`scripts/e2e.mjs`（Playwright）：加载 `http://localhost:1420/?ws=<mock url>` → 断言初始空态 → 输入发送 → 等待审批卡片 → 点「本会话允许」→ 断言出现实时预览与最终回答、时间线两步为 done → 打开权限抽屉切换一项为禁止，断言顶栏标签变为「自定义」→ 截图存档。运行：

```bash
bun run scripts/mock-daemon.ts &   # 或由 e2e 脚本内部 spawn
bun run scripts/e2e.mjs
```

Expected: e2e 全部断言通过。开发期 `index.html` 支持 `?ws=` 覆盖 WS 地址（生产模式走 Tauri 命令）。

**Step 5: Commit** — `git add app scripts && git commit -m "feat(app): wire frontend to daemon with streaming timeline and approvals"`

---

## Task 8: 权限抽屉与审计接入真实数据

**Files:**
- Modify: `app/src/js/perm.js`, `daemon/src/main.ts`
- Test: `scripts/e2e.mjs` 追加用例

**Step 1:** `perm.js`：打开抽屉时 `perms.get` → 渲染 `capabilities` 当前档位、`appWhitelist`、会话 grants、最近 20 条 `audit.appended`（内存环形缓冲）；点击档位 → `perms.set {capabilities}` → 以 `perm.state` 广播为准更新顶栏标签（全默认显示“标准权限”，否则“自定义 · N 询问”）；撤销 grant → `grant.revoke`；新增白名单项（输入 App 名）→ `perms.set {appWhitelist}`。

**Step 2:** `main.ts`：`perms.set` 校验后写 `permissions.json`、更新 engine、广播 `perm.state`；`grant.revoke` 调 `engine.revoke` 并从 `session_grants` 删除；审批通过后 `broadcast` 对应 `audit.appended`。

**Step 3:** e2e 追加：切换档位 → 断言 `permissions.json` 落盘与标签变化；撤销 grant → 列表更新。运行 `bun run scripts/e2e.mjs` 通过。

**Step 4: Commit** — `git add app daemon scripts && git commit -m "feat: wire permission drawer to persisted policy and audit log"`

---

## Task 9: 附件、拖拽与截图

**Files:**
- Modify: `app/src/js/composer.js`, `app/src-tauri/src/main.rs`
- Create: `daemon/src/attachments.ts`
- Test: `daemon/test/attachments.test.ts`

**Step 1: `attachments.ts` 测试与实现** — `buildUserPrompt(text, attachments)`：生成给模型的文本，格式：

```
<attachments>
- [pdf] Q4 复盘.pdf → /Users/x/Desktop/Q4 复盘.pdf
- [image] 截图 11.24.png → /Users/x/.litebuddy/tmp/shot-<ts>.png
</attachments>
（以上为本地文件绝对路径；需要时用 Read 或 ViewImage 读取）
```

测试断言路径转义、空附件时原样返回、图片附件附加“请先用 ViewImage 查看图片”。`normalizeIncoming`：把毛玻璃/临时路径复制进 `~/.litebuddy/tmp/` 并返回稳定路径。

**Step 2:** 前端：`btnFile` 打开原生文件选择（`<input type=file>` 在 Tauri 中不返回路径 → 改用 `@tauri-apps/plugin-dialog` 的 `open({ multiple:true })`，capabilities 加 `dialog:allow-open`）；监听 `files-dropped` 事件把路径加入 `attachments` 队列；`btnShot` 调 `invoke('capture_screen', { mode:'region' })`，面板先 `invoke` 隐藏/获取路径后恢复，加入图片附件；发送时把 `attachments` 一并 `chat.send`。

**Step 3:** 真实链路验证：拖一个 PDF 进面板 → 发送“总结这份 PDF” → 模型读取并回答（触发 `fs.read` 自动允许）。截图按钮：点选区域后文件进入队列。运行 `bun test` + 手动验证。

**Step 4: Commit** — `git add app daemon && git commit -m "feat: file drop, dialog attachments and region screenshot capture"`

---

## Task 10: Swift helper + `computer_*` 工具

**Files:**
- Create: `helper/Sources/{main.swift, Protocol.swift, AX.swift, Input.swift, Capture.swift}`, `helper/build.sh`
- Create: `daemon/src/tools/helper.ts`, `daemon/src/tools/computer.ts`, `daemon/src/tools/register.ts`
- Create: `scripts/helper-smoke.sh`
- Test: `daemon/test/computer-tools.test.ts`

**Step 1: helper 协议与骨架**

`helper/Sources/Protocol.swift`：定义 `Request {id:Int, method:String, params:[String:Any]}` 与响应 `{id, ok, result?|error?}`；`main.swift` 主循环 `while let line = readLine()`，解码、dispatch、写回一行 JSON（stdout 只输出协议 JSON，日志走 stderr）。

`helper/build.sh`：

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p bin
swiftc -O Sources/*.swift -o bin/litebuddy-helper \
  -framework ApplicationServices -framework AppKit -framework CoreGraphics
echo "built helper/bin/litebuddy-helper"
```

**Step 2: 各文件实现要点**

- `AX.swift`：`AXIsProcessTrusted()` 检查；`listWindows()` 用 `CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements])` 返回 `{app,pid,title,bounds,focused}`；`openApp(name)` 用 `NSWorkspace.shared.openApplication`/`launchApplication`（或 `open -a` via Process）；`focusWindow` 用 `NSRunningApplication.activate(options:[.activateAllWindows])`；`uiTree(app?, maxDepth, maxNodes)` 对目标 pid 递归 `AXUIElementCopyAttributeValue(kAXChildrenAttribute/kAXRoleAttribute/kAXTitleAttribute/kAXValueAttribute/kAXPositionAttribute/kAXSizeAttribute)`，生成稳定短 id（`e0,e1..`，缓存 pid→AXUIElement 映射 60 秒）。
- `Input.swift`：`click(x,y,button,count)`、`type(text)`（逐字符用 `CGEvent(keyboardEventSource:virtualKey:0)` + `keyboardSetUnicodeString` 输入）、`key(combo)`（解析 `cmd|shift|alt|ctrl + 字母/功能键` 映射到 keyCode 表）、`scroll`、`drag`（`CGEvent(mouseEventSource:mouseType:.leftMouseDragged...)` 分步插值）。所有事件 `post(tap: .cghidEventTap)`。
- `Capture.swift`：`screenshot(window?, region?)` 用 `/usr/sbin/screencapture -x [-l <windowID>] [-R x,y,w,h] <tmp>` 生成到 `~/.litebuddy/tmp/`，返回 `{path, width, height}`（用 `sips -g pixelWidth -g pixelHeight` 或 CGImageSource 取尺寸）；窗口截图先由 `CGWindowListCopyWindowInfo` 找 kCGWindowNumber。
- `--check` 模式输出 JSON：`{accessibility: bool, screenRecording: bool}`（`CGPreflightScreenCaptureAccess()`），Tauri 壳与 daemon 启动时调用，供 UI 顶部横幅使用。

**Step 3: smoke 脚本** — `scripts/helper-smoke.sh`：`echo '{"id":1,"method":"ping"}' | helper/bin/litebuddy-helper` 期望 `{"id":1,"ok":true,...}`；`--check`、`listWindows`、`screenshot` 输出文件存在、`uiTree` 返回节点数 > 0。

**Step 4: daemon 侧封装**

- `tools/helper.ts`：`class HelperClient` 懒启动（`helper/bin/litebuddy-helper` 路径由 `LITEBUDDY_HELPER` 或仓库相对路径决定）、按 `id` 匹配请求响应、单请求超时 15s、进程崩溃自动重启一次；`call(method, params)`。
- `tools/computer.ts`：`buildComputerTools(helper)` 用 `tool({ name, description, schema: z.object({...}), handler })` 定义设计 §4.2 的 10 个工具；handler 内部：`computer_click` 若给 `elementId` 先调 `uiTree`/缓存解析中心点；`computer_open_app` 等把当前 App 名透传到 `input.app` 以便权限引擎做白名单判断（`canUseTool` 拿到的原始 `input` 无此字段时，由 `describeTool` 尽力从 `name` 字段推断）。
- `tools/register.ts`：`createToolsServer()` 用 `createSdkMcpServer('litebuddy', { tools: [...computerTools, ...browserTools] })`；Task 11 前 `browserTools` 为空数组。
- 单测 `computer-tools.test.ts`：用假 helper（固定返回）验证 click 解析坐标、工具 schema 校验、截图结果透传。

**Step 5: 端到端验证** — 重启 app 后在面板输入“打开备忘录，写一条今天待办：下午三点开会”。期望：弹出 `computer_open_app` 审批卡片 → 本会话允许 → 出现 `computer_ui_tree` / `computer_type` / `computer_screenshot` 步骤 → 备忘录中出现文字；`~/.litebuddy/audit.jsonl` 有对应记录。

**Step 6: Commit** — `git add helper daemon scripts && git commit -m "feat: swift computer-use helper and computer_* tools"`

---

## Task 11: 浏览器操作 `browser_*` 与实时预览

**Files:**
- Create: `daemon/src/tools/browser.ts`, `scripts/browser-smoke.ts`
- Modify: `daemon/src/tools/register.ts`, `daemon/src/agent/sdk.ts`（把 `broadcast` 传给工具以推送 `live.frame`）
- Test: `daemon/test/browser-tools.test.ts`

**Step 1: 安装** — `cd daemon && bun add playwright && bunx playwright install chromium`。

**Step 2: `browser.ts` 实现**

- `BrowserSession`：懒启动 `chromium.launchPersistentContext(paths.browserDir(), { headless: cfg.browserHeadless, viewport:{width:1280,height:800} })`；持有 `pages` 列表与 `refMap: Map<string, {pageId, frameSelectorOrLocatorBuilder}>`；`ensurePage()` 复用最后一个 page 或新建。
- `browser_snapshot`：`page.locator('body').ariaSnapshot()`（Playwright 1.49+ 的 aria snapshot）或自写遍历 `getByRole` 简化，给可交互节点标 `[ref=eN]`（基于 `data-lb-ref` 注入属性避免选择器脆弱性：snapshot 时对可交互元素 `evaluate` 打标），返回文本 + 缩略图推 `live.frame {kind:'browser', dataUrl, caption: url}`。
- 动作工具：`browser_click/type/press/scroll` 按 `ref` 查 `[data-lb-ref="eN"]` 执行；`browser_extract` 取 `innerText` 截断 8000 字；`browser_screenshot` 存图；`browser_open` 导航并返回标题+url。
- `close()` 在 daemon 退出时调用。
- 预览节流：每 500ms 最多推一次 `live.frame`（`jpeg quality 60` base64）。

**Step 3: 单测** — `browser-tools.test.ts` 测 ref 解析、文本截断、snapshot 格式化（用假 page 对象）；`scripts/browser-smoke.ts` 真实打开 `https://example.com` → snapshot → extract → 断言包含 “Example Domain”。

**Step 4: 端到端验证** — 面板输入“打开 example.com 并告诉我标题”，审批通过后能看到实时预览卡片和回答；再测“搜索 xxx 并整理成 3 条要点”（走内置 WebSearch + browser_*）。

**Step 5: Commit** — `git add daemon scripts && git commit -m "feat: browser use tools with live frame preview"`

---

## Task 12: 打包、自启动与交付验收

**Files:**
- Create: `scripts/build.sh`
- Modify: `app/src-tauri/tauri.conf.json`, `app/src/js/app.js`, `app/src/index.html`, `README.md`
- Update: `docs/plans/2026-12-23-litebuddy-design.md` if anything diverged

**Step 1: 构建脚本 `scripts/build.sh`**

```bash
#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
swiftc -O "$ROOT"/helper/Sources/*.swift -o "$ROOT/helper/bin/litebuddy-helper" \
  -framework ApplicationServices -framework AppKit -framework CoreGraphics
(cd "$ROOT/daemon" && bun build --compile --outfile dist/litebuddy-daemon src/main.ts)
mkdir -p "$ROOT/app/src-tauri/binaries"
cp "$ROOT/daemon/dist/litebuddy-daemon" "$ROOT/app/src-tauri/binaries/litebuddy-daemon-$(rustc -vV | awk '/host/{print $2}')"
cp "$ROOT/helper/bin/litebuddy-helper" "$ROOT/app/src-tauri/binaries/"
(cd "$ROOT/app" && bunx tauri build)
```

说明：release 模式下 Rust 用 `tauri::process::current_binary` 同目录找 sidecar（Tauri 会把 `externalBin` 放到 `litebuddy.app/Contents/MacOS/`），helper 作为 `bundle.resources` 放入 `Contents/Resources/`，daemon 启动时用 `LITEBUDDY_HELPER` 指向它。

**Step 2: 引导与错误态**

- `app.js` 增加：后端连接中骨架；`daemon-exited` 且重启失败时的恢复卡片；`hello.ok` 前显示“连接中”；SDK 初始化失败（daemon 推送 `error {code:'codebuddy_unavailable'}`）显示登录引导。
- 顶部权限横幅：从 Rust 命令 `check_permissions`（调用 helper `--check`）拿 `{accessibility, screenRecording}`，为 false 时显示可关闭横幅，点击 `openPrivacySettings(kind)` 打开系统设置对应锚点。
- 托盘菜单增加「开机自启」（`tauri-plugin-autostart`）与 `Alt+Space` 提示。
- `README.md`：安装、首次授权（辅助功能/屏幕录制）、快捷键、权限说明、开发命令、构建命令。

**Step 3: 打包**

```bash
bun run scripts/build.sh
```

Expected: 生成 `app/src-tauri/target/release/bundle/dmg/litebuddy_*.dmg` 与 `.app`；双击安装后冷启动：

- `⌥Space` 唤起悬浮面板，展开/收起正常，托盘与 Dock 行为符合预期；
- 发送“你好”得到真实回复，`~/.litebuddy/sessions.db` 落盘，重启后可恢复会话；
- “打开备忘录写一条待办”“搜索并总结一份资料”两个验收场景通过，审批卡片与审计记录完整；
- 未授权辅助功能时，电脑控制工具返回可读错误并出现授权横幅。

**Step 4: 最终提交** — `git add -A && git commit -m "feat: packaging, onboarding and acceptance polish for litebuddy"`

---

## 风险与回退速查

| 风险 | 验证时机 | 回退 |
| --- | --- | --- |
| `@tencent-ai/agent-sdk` 实际 API 与文档不一致 | Task 4 Step 2 | 改用 `codebuddy` CLI 长驻 `stream-json` + `PreToolUse` hook 审批，保持 `AgentAdapter` 接口 |
| Tauri transparent 窗口在 macOS 上失焦/全屏空间行为异常 | Task 6 Step 4 | 改 `alwaysOnTop + visibleOnAllWorkspaces` 组合，必要时退回 `NSPanel`（`tauri-nspanel`） |
| Swift helper 的辅助功能授权在开发期指向终端、打包后指向 App | Task 10 Step 5 / Task 12 Step 3 | 打包时以 `litebuddy.app` 内嵌 helper 运行并重新授权 |
| Playwright Chromium 体积/首次下载慢 | Task 11 Step 2 | 首版用系统 Chrome `channel:'chrome'`，省下载与体积 |
| SDK 子进程/会话并发导致卡死 | Task 5 | 每个会话一个 run 互斥锁，运行中仅允许 `run.cancel` |
