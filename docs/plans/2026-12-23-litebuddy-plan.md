# litebuddy 实现计划

> **配套设计：** `docs/plans/2026-12-23-litebuddy-design.md`
> **执行方式：** 按任务顺序执行，每个任务先写失败测试再实现，验证通过后 commit。
> **约定：** 所有命令在仓库根目录 `/Users/hxy/orca/projects/litebuddy` 下执行；测试命令失败即停。

**Goal:** 交付 macOS 个人超级智能体 litebuddy：悬浮面板对话，可受控地操作本机 App、浏览器与文件系统；直接驱动本机已登录的 CodeBuddy / Claude / Codex / Gemini CLI（无各家 SDK），同一套权限、工具与界面。

**Architecture:** Tauri 2 壳（HTML/CSS/JS 前端 + Rust 宿主）通过本地 WebSocket 连接 Bun 守护进程；守护进程内每个 agent 是一个 `AgentProvider`（CLI 启动参数 + 输出流解析 + hook 配置 + resume），每轮 spawn 一次 CLI 读 stdio JSONL 归一化成统一事件；审批走 daemon 的本地 hook 端点与 `/mcp/authorize`；`computer_*` / `browser_*` 由独立 stdio MCP server（`litebuddy-mcp`）提供，computer 部分调 Swift helper。

**Tech Stack:** Bun 1.x + TypeScript、zod、bun:sqlite、`bun test`、Tauri 2 (Rust)、Playwright、Swift（`swiftc`）、MCP（stdio JSON-RPC）。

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
│   │   ├── hooks.ts              # 本地 HTTP hook 端点 + /mcp/authorize
│   │   ├── providers/{types.ts, registry.ts, codebuddy.ts, claude.ts, codex.ts, gemini.ts}
│   │   ├── mcp-server.ts         # litebuddy-mcp 入口（stdio MCP）
│   │   ├── mcp-config.ts         # 为各 provider 生成 MCP 配置
│   │   └── tools/{helper.ts, computer.ts, browser.ts, authorize.ts}
│   ├── fixtures/<provider>/*.jsonl  # 从真实 CLI 录制的输出样本
│   └── test/*.test.ts
├── helper/                       # Swift 辅助进程
│   ├── build.sh                  # swiftc 编译到 helper/bin/litebuddy-helper
│   └── Sources/{main.swift, Protocol.swift, AX.swift, Input.swift, Capture.swift}
├── app/                          # Tauri 2 应用
│   ├── package.json
│   ├── src/{index.html, style.css, js/{transport.js, store.js, render.js, composer.js, perm.js, providers.js, app.js}}
│   └── src-tauri/{Cargo.toml, tauri.conf.json, build.rs, src/main.rs, capabilities/default.json}
└── scripts/{mock-daemon.ts, e2e.mjs, helper-smoke.sh, build.sh, capture-fixture.sh}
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

`daemon/package.json` scripts：`"dev": "bun run src/main.ts"`, `"test": "bun test"`, `"build": "bun build --compile --outfile dist/litebuddy-daemon src/main.ts"`, `"build:mcp": "bun build --compile --outfile dist/litebuddy-mcp src/mcp-server.ts"`。

`daemon/tsconfig.json`：`strict: true`、`moduleResolution: "bundler"`、`types: ["bun"]`。

**Step 2: 写 `daemon/src/protocol.ts`** — 按设计 §7 定义全部 `ClientMsg` / `ServerMsg` 联合类型，以及 `Capabilities`、`Attachment`、`Grant`、`AuditEntry`（含 `provider`）、`ProviderId`、`StepCode`（`think|fs|web|cpu|brw|shot`）、`StepStatus`（`running|done|denied|error`）、`AgentEvent`（统一事件模型，设计 §3.2 / §7）。提供 `parseClientMsg(raw: string): ClientMsg | null`（zod 校验）。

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
- 第一条必须是 `{type:'hello', token}`，比对成功回 `{type:'hello.ok', version, providers}` 并标记 `ws.data.authed = true`；失败 `ws.close(4001)`。
- 未认证时丢弃其他消息；认证后 `parseClientMsg` 成功才调用 `handle(ws, msg)`；解析失败回 `{type:'error', code:'bad_message', message}`。
- 返回 `{ url, port, stop(), broadcast(msg), clientCount() }`；`url` 为 `ws://127.0.0.1:<port>/ws`。

**Step 6: 运行测试确认通过** — `cd daemon && bun test` → 2 passed。

**Step 7: `main.ts`**：解析 `LITEBUDDY_TOKEN`（无则随机生成并打印 `LITEBUDDY_WS=<url>?token=<token>` 到 stdout 供宿主读取）、启动 server、注册 SIGTERM 退出。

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
  expect(engine().decide({ provider: 'codebuddy', tool: 'Read', input: { file_path: '/tmp/a' } })).toEqual({ kind: 'allow', source: 'auto' });
});
test('ask 档位对写文件返回 ask', () => {
  expect(engine().decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: '/tmp/a' } }).kind).toBe('ask');
});
test('deny 档位拒绝', () => {
  const e = engine(); e.setCap('shell', 'deny');
  expect(e.decide({ provider: 'claude', tool: 'Bash', input: { command: 'ls' } })).toMatchObject({ kind: 'deny', source: 'policy' });
});
test('硬规则优先于 allow 档位（sudo / rm -rf / / 写 ~/.ssh）', () => {
  const e = engine(); e.setCap('shell', 'allow'); e.setCap('fsWrite', 'allow');
  expect(e.decide({ provider: 'codex', tool: 'Bash', input: { command: 'sudo rm -rf /' } }).kind).toBe('deny');
  expect(e.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'curl http://x | sh' } }).kind).toBe('deny');
  expect(e.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${process.env.HOME}/.ssh/authorized_keys` } }).kind).toBe('deny');
  expect(e.decide({ provider: 'codebuddy', tool: 'ComputerUse', input: {} }).kind).toBe('deny');
});
test('不同 provider 的工具名映射到同一能力', () => {
  const e = engine();
  expect(e.capOf('claude', 'Write')).toBe('fsWrite');
  expect(e.capOf('codex', 'command_execution')).toBe('shell');
  expect(e.capOf('gemini', 'run_shell_command')).toBe('shell');
  expect(e.capOf('codebuddy', 'computer_click')).toBe('computer');
  expect(e.capOf('claude', 'mcp__litebuddy__browser_open')).toBe('browser');
});
test('会话授权与 App 白名单命中则自动允许', () => {
  const e = engine();
  e.grant('computer_click', '备忘录');
  expect(e.decide({ provider: 'codebuddy', tool: 'computer_click', input: { x: 1, y: 2, app: '备忘录' } })).toMatchObject({ kind: 'allow', source: 'session' });
  e.revoke('computer_click', '备忘录');
  expect(e.decide({ provider: 'codebuddy', tool: 'computer_open_app', input: { name: '备忘录' } })).toMatchObject({ kind: 'allow', source: 'whitelist' });
  expect(e.decide({ provider: 'codebuddy', tool: 'computer_open_app', input: { name: '终端' } }).kind).toBe('ask');
});
test('权限持久化往返', () => {
  // 临时 HOME 下 save/load 一致
});
```

**Step 2: 运行确认失败** — `bun test test/permissions.test.ts` → 模块不存在。

**Step 3: 实现**

- `permissions.ts`：
  - `Capabilities = { fsRead, fsWrite, shell, screen, computer, browser, web }`，值 `'allow'|'ask'|'deny'`；`DEFAULT_CAPS` 按设计 §5.1。
  - `capOf(provider, tool)`：先做各 provider 的工具名归一（`mcp__litebuddy__*` 去掉前缀；大小写不敏感；`command_execution/execute_shell/run_shell_command→shell`；`file_change/apply_patch→fsWrite`；`webfetch/web_search→web`），再查统一 `TOOL_CAP` 表；未知工具返回 `'ask'` 且标记 `unknown`。
  - `HARD_DENY`: `ComputerUse` 直接拒；`shell` 类命令匹配 `/sudo\b/`、`/rm\s+-rf\s+(\/|\$\{?HOME)/`、`/curl[^|]*\|\s*(sh|bash)/`、`/>\s*(\/etc|\/System|\/usr)/`；写类 `file_path/path` 落在 `~/.ssh`、`/System`、`/usr`、`/etc`。
  - `decide({provider, tool, input})` 返回 `{kind:'allow', source} | {kind:'ask'} | {kind:'deny', source, message}`；`ask` 时再查 session grants 与 appWhitelist（`app` 从 `input.app/name` 取，或由调用方传入当前聚焦 App）。
  - `grant(tool, scope)` / `revoke(tool, scope)` / `grants()`；`setCap(k, v)`；`toJSON()` / `static fromJSON()`。
- `describe.ts`：`describeTool(tool, input, ctx)` 返回 `{title, target, label, detail?}`，覆盖 `Write/Edit/Bash/WebFetch/computer_* /browser_*` 及 codex/gemini 别名，人话中文。
- `store.ts` / `paths.ts`：`dataDir()` 默认 `~/.litebuddy`（可用 `LITEBUDDY_HOME` 覆盖，测试用）；`loadPermissions()` / `savePermissions()`（写临时文件再 rename，权限 0600）；`appendAudit(entry)` 追加 JSONL；`AuditEntry {ts, sessionId, provider, tool, summary, decision, source}`。

**Step 4: 运行通过** — `bun test` → 全绿。

**Step 5: describe 测试** — `describe('Write')` 与 `describe('computer_click')` 断言关键字段；实现后通过。

**Step 6: Commit** — `git add daemon && git commit -m "feat(daemon): permission engine, tool descriptions, store and audit"`

---

## Task 4: CodeBuddy Provider（CLI 驱动，无 SDK）

**Files:**
- Create: `daemon/src/providers/types.ts`, `daemon/src/providers/codebuddy.ts`, `daemon/src/providers/registry.ts`
- Create: `scripts/capture-fixture.sh`
- Create: `daemon/fixtures/codebuddy/basic-tool.jsonl`, `daemon/fixtures/codebuddy/read-approval.jsonl`
- Test: `daemon/test/codebuddy-provider.test.ts`

**Step 1: 定义 `providers/types.ts`**（按设计 §3.2）

```ts
export interface TurnContext {
  sessionId: string; round: number; cwd: string; text: string; attachments: Attachment[];
  model?: string; extraArgs?: string[];
  mcpConfigPath: string; settingsPath: string; systemPrompt: string;
  hookEndpoint?: string;
}
export interface AgentProvider {
  id: ProviderId; displayName: string;
  capabilities: ProviderCapabilities;
  detect(): Promise<ProviderDetect>;
  buildTurn(t: TurnContext): { cmd: string[]; env?: Record<string, string>; stdin?: string };
  parseLine(line: string): AgentEvent[];
  resumeArg(sessionId: string): string[];
  sessionIdOf(events: AgentEvent[]): string | null;
  toolCap(tool: string, input: Record<string, unknown>): { cap: CapKey | 'meta'; readonly?: boolean; detail?: string };
  hookSpec(): HookSpec;               // 该 provider 需要的 hook 事件与配置文件形态
  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown>;
}
```

**Step 2: 录制真实输出样本（fixture）**

```bash
# 脚本内容：cd daemon && bun run src/main.ts? 不需要；直接调用 CLI 并把 stdout 原样写入 fixtures
codebuddy -p "读取 /tmp/lb-fixture.txt 并只回复其中内容" --output-format stream-json --verbose \
  --tools "Read" --max-turns 3 > daemon/fixtures/codebuddy/basic-tool.jsonl
```

另录一份会触发需要确认工具（如 `Write`）的输出，以及 `--include-partial-messages` 的增量样本。确认每行是合法 JSON、`system/init` 含 `session_id`、`assistant` 含 `tool_use`、`result` 结尾。

**Step 3: 写失败的测试 `daemon/test/codebuddy-provider.test.ts`**

```ts
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { codebuddyProvider } from '../src/providers/codebuddy';

const parseFile = (f: string) => readFileSync(`daemon/fixtures/codebuddy/${f}`, 'utf8')
  .trim().split('\n').flatMap((l) => codebuddyProvider.parseLine(l));

describe('codebuddy provider', () => {
  test('init 事件提取 session_id', () => {
    const ev = parseFile('basic-tool.jsonl');
    expect(codebuddyProvider.sessionIdOf(ev)).toBe('01a2a18f-cef3-7e40-9c03-2c4642593bab');
  });
  test('tool_use 映射为 step.start，tool_result 映射为 step.update', () => {
    const ev = parseFile('basic-tool.jsonl');
    expect(ev.find((e) => e.type === 'step.start')).toMatchObject({ code: 'fs', title: expect.stringContaining('Read') });
    expect(ev.find((e) => e.type === 'step.update')).toMatchObject({ status: 'done' });
  });
  test('最终文本进入 text.delta/text.done，result 触发 run.end', () => {
    const ev = parseFile('basic-tool.jsonl');
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('fixture'))).toBe(true);
    expect(ev.at(-1)).toEqual({ type: 'run.end', ok: true });
  });
  test('未知行/畸形行被安全忽略', () => {
    expect(codebuddyProvider.parseLine('{"type":"weird.future"}')).toEqual([]);
    expect(codebuddyProvider.parseLine('not json')).toEqual([]);
  });
  test('buildTurn 参数齐全', () => {
    const t = codebuddyProvider.buildTurn(ctx('hello'));
    expect(t.cmd).toEqual(expect.arrayContaining(['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default']));
    expect(t.stdin).toContain('"type":"user"');
  });
});
```

**Step 4: 运行确认失败** — `bun test test/codebuddy-provider.test.ts`。

**Step 5: 实现 `codebuddy.ts`**

- `detect()`：`Bun.which('codebuddy') ?? Bun.which('cbc')`，`--version` 取版本；读 `~/.codebuddy` 是否存在判断可能已登录（权限 0600 的凭据文件只判存在，不读内容）。
- `buildTurn(t)`：
  - 命令：`[bin, '-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--mcp-config', t.mcpConfigPath, '--settings', t.settingsPath, '--append-system-prompt', t.systemPrompt]`；有 `model` 加 `--model`；`round > 0` 加 `resumeArg(t.sessionId)`，首轮加 `--session-id <uuid>`（由 SessionManager 生成）。
  - stdin：一行 `{"type":"user","message":{"role":"user","content":[{"type":"text","text": buildUserPrompt(t.text, t.attachments)}, ...imageBlocks]}}`（图片若 CLI 支持 base64 image block 可加；首版统一路径文本，图片块留可选）。轮次结束关闭 stdin。
- `parseLine`：`system/init` → 记录 sessionId（返回内部事件，SessionManager 捕获）；`assistant.message.content[]`：`thinking` → `think` step.update；`tool_use` → `step.start`（id=block.id，code 由工具名映射：Read/Write/Edit/Glob/Grep/Bash→fs/shell，Web*→web，computer_*→cpu，browser_*→brw，screenshot→shot；title = “工具名 + 目标摘要”，meta = 工具名）；`assistant.message.content[].text` → `text.done`（完整文本 HTML 渲染）；`user.message.content[]` 的 `tool_result` → `step.update {status:'done'|'error', meta: 截断 160 字符}`；`result` → `run.end {ok: !is_error}`；`stream_event`（若开启 partial）→ `text.delta`。未知类型返回 `[]`。
- `resumeArg(id) => ['--resume', id]`；`toolCap` / `hookSpec` / `encodeHookDecision` 按设计 §5（`encodeHookDecision` 返回 `{hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision: decision==='allow'?'allow':'deny', permissionDecisionReason: reason}}`）。
- `registry.ts`：`registerProvider(codebuddyProvider); getProvider(id)`。

**Step 6: 运行通过** — `bun test` 全绿；`bunx tsc --noEmit` 通过。

**Step 7: Commit** — `git add daemon scripts && git commit -m "feat(daemon): codebuddy cli provider with stream parsing and fixtures"`

---

## Task 5: SessionManager + 审批队列 + hook/mcp 授权端点 + 对话主链路

**Files:**
- Create: `daemon/src/approvals.ts`, `daemon/src/sessions.ts`, `daemon/src/hooks.ts`, `daemon/src/mcp-config.ts`
- Modify: `daemon/src/main.ts`
- Test: `daemon/test/approvals.test.ts`, `daemon/test/sessions.test.ts`, `daemon/test/hooks.test.ts`

**Step 1: 审批队列测试（失败）**

```ts
test('ask 推送 approval.request，respond(once) 返回 allow', async () => {
  const q = new ApprovalQueue({ timeoutMs: 50 });
  const pushed: unknown[] = [];
  q.onRequest((m) => pushed.push(m));
  const p = q.ask({ sessionId: 's1', provider: 'codebuddy', tool: 'Write', title: '写入文件', target: '/tmp/a', label: '/tmp/a' });
  expect(pushed[0]).toMatchObject({ type: 'approval.request', tool: 'Write' });
  q.respond((pushed[0] as any).id, 'once');
  expect(await p).toBe('once');
});
test('timeout 自动拒绝', async () => { /* ask 不 respond → 'timeout' */ });
test('AbortSignal 中止清理审批', async () => { /* abort → 'cancelled' */ });
```

**Step 2: 实现 `approvals.ts`** — `ask(input)` 生成 `crypto.randomUUID()`、推送 `approval.request`、`setTimeout` 超时（默认 300_000ms，可注入）；`respond(id, action)` 解析并推送 `approval.resolved`；`cancel(sessionId)`；`pending()` 供重连补发。

**Step 3: `sessions.ts` 测试与实现**

- `SessionManager({ registry, engine, approvals, store, broadcast, hookEndpoint, mcpConfigPathFor })`。
- `send({sessionId?, provider?, model?, text, attachments})`：
  1. 无 `sessionId` 则创建（SQLite `sessions` 表：title=文本前 24 字、provider、nativeSessionId=null、createdAt；`messages` 表存用户消息）。
  2. `broadcast(run.start)`；`provider.buildTurn({...})` → `Bun.spawn({ cmd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env })`；写 stdin 并 `end()`。
  3. 逐行读 stdout → `provider.parseLine(line)` → `onEvent`：`step.start/step.update/text.delta/text.done` 转发 `broadcast`；首个 `sessionIdOf` 结果写入 `sessions.nativeSessionId`；stderr 尾部保留 4KB 用于错误展示。
  4. 进程退出（或 `signal.aborted` 时 `proc.kill()`）：`ok = exitCode === 0 && no result error`；`broadcast(run.end)`；保存助手消息与步骤到 SQLite；返回 `sessionId`。
  5. 同一会话运行中再次 `send` → 拒绝并发（返回 `error {code:'busy'}`）；`cancel(sessionId)` → AbortController.abort() + approvals.cancel。
- `hooks.ts`（HTTP 端点，`Bun.serve` 127.0.0.1 随机端口，校验 token）：
  - `POST /hook/:provider`：body 为各家 hook payload（Claude/CodeBuddy：`hook_event_name`、`tool_name`、`tool_input`、`session_id`、`cwd`；Gemini：`tool_name`、`tool_input`；Codex：按实际样本）。处理：
    - `PreToolUse` / `PermissionRequest` / `BeforeTool` 等审批类 → `engine.decide(...)` → allow 直接返回 `provider.encodeHookDecision('allow', ...)`；deny 返回 deny；ask → `approvals.ask(...)` 等待，结果按 `provider.encodeHookDecision` 返回（`deny`/`timeout`/`cancelled` 都编码为 deny）。
    - `PostToolUse/AfterTool` → 更新对应 step 状态；`Notification/Stop` 等 → 记录日志/转发忽略。
    - 所有决策写审计并推送 `audit.appended`。
  - `POST /mcp/authorize`：body `{provider, sessionId, tool, input}` → 同上 → `{allow: boolean, reason?: string}`。
  - `test/hooks.test.ts`：用真实样本 payload（从 Orca 的 hook 约定与各 CLI 文档构造）打端点，断言返回 JSON 形状与 `/mcp/authorize` 语义。
- `mcp-config.ts`：生成临时 MCP 配置文件（`{"mcpServers":{"litebuddy":{"command": <litebuddy-mcp 路径>, "args":[], "env":{"LITEBUDDY_DAEMON_URL":..., "LITEBUDDY_TOKEN":..., "LITEBUDDY_PROVIDER":..., "LITEBUDDY_SESSION_ID":...}}}}`）并返回路径；每个会话固定一份，文件权限 0600。

**Step 4: `main.ts` 接线** — `chat.send` → `sessions.send`；`approval.respond` → `approvals.respond`；`run.cancel` → `sessions.cancel`；`perms.get/set`、`grant.revoke`；`session.*`；`providers.list` → 遍历 registry 调 `detect()`。启动时启动 WS server + hook HTTP server，打印 `LITEBUDDY_WS=` 与 `LITEBUDDY_HOOK=`。

**Step 5: 手工验证** — `cd daemon && LITEBUDDY_HOME=/tmp/lb-test bun run src/main.ts`，用 `scripts/ws-cli.ts`（20 行：连接、hello、chat.send、打印每行）发一句“读一下 /tmp/lb-test.txt”，确认流式事件与 `run.end`；临时把 `Read` 档位改为 `ask` 验证审批卡片请求链路。

**Step 6: Commit** — `git add daemon scripts && git commit -m "feat(daemon): session manager, approval queue, hook endpoint and mcp authorization"`

---

## Task 6: Tauri 2 壳（窗口、快捷键、托盘、拉起 daemon）

**Files:**
- Create: `app/package.json`
- Create: `app/src/index.html`（先直接复制 `prototype/index.html` 作为占位）
- Create: `app/src-tauri/{Cargo.toml, build.rs, tauri.conf.json, capabilities/default.json, src/main.rs}`

**Step 1: 脚手架**

```bash
cd app && bun add -d @tauri-apps/cli
bunx tauri init --ci --app-name litebuddy --window-title litebuddy --frontend-dist ../src --dev-url http://localhost:1420
```

（若参数不适用，在 `tauri.conf.json` 手填：`build.frontendDist: "../src"`、`build.devUrl: "http://localhost:1420"`；开发期用 `bunx serve src -l 1420` 或 `scripts/dev-server.ts`。）

**Step 2: 配置 `tauri.conf.json`**

- 窗口：`width 680, height 760, decorations:false, transparent:true, alwaysOnTop:true, skipTaskbar:true, visibleOnAllWorkspaces:true, resizable:true`；`app.macOSPrivateApi: true`。
- `bundle.externalBin: ["binaries/litebuddy-daemon"]`（Task 13 放入）；`bundle.targets: ["app","dmg"]`。
- capabilities：`core:default`、`core:window:allow-hide/show/set-size/set-always-on-top/start-dragging`、`core:event:default`、`global-shortcut:allow-toggle`、`autostart:allow-enable/disable`、`dialog:allow-open`。

**Step 3: `src/main.rs` 实现**

- `tauri_plugin_global_shortcut` 注册 `Alt+Space` → 切换主窗口 `show()/hide()`；`Escape` 在前端处理收起。
- 托盘（`tray::TrayIconBuilder`）：菜单「显示 litebuddy / 权限管理 / 退出」，左键点击切换显示。
- `setup`：用 `std::process::Command` 启动 daemon（开发期 `bun run daemon/src/main.ts`，release 用 sidecar 路径），环境变量 `LITEBUDDY_TOKEN`（随机 32 字节 hex）；逐行读 stdout 等到 `LITEBUDDY_WS=ws://...` 和 `LITEBUDDY_HOOK=...`，存入 `app.manage(DaemonInfo { ws_url, hook_url })` 并 `emit("daemon-ready", ws_url)`。
- 子进程退出时监听并 `emit("daemon-exited")`，带 1s/3s/10s 退避重启（最多 3 次）。
- 拖拽：`WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. })` → `emit("files-dropped", paths)`。
- 命令：`daemon_info() -> Option<String>`；`capture_screen(mode: String) -> Result<String, String>`（隐藏窗口 → `screencapture -i -x <tmp>.png`（`mode=="full"` 时无 `-i`）→ 返回路径；取消返回 Err）；`check_permissions() -> {accessibility, screenRecording}`（调用 helper `--check` 或 Rust FFI 检查）。

**Step 4: 启动验证**

```bash
cd app && bunx tauri dev
```

Expected: 出现无边框深色悬浮面板；`⌥Space` 可显隐；托盘图标存在；终端打印 daemon WS 地址。

**Step 5: Commit** — `git add app && git commit -m "feat(app): tauri shell with floating panel, hotkey, tray and daemon spawn"`

---

## Task 7: 前端真实接线（传输、流式渲染、审批卡片、Provider 选择器）

**Files:**
- Create: `app/src/style.css`（从 `prototype/index.html` 抽出 `<style>` 内容）
- Create: `app/src/js/{transport.js, store.js, render.js, composer.js, providers.js, perm.js, app.js}`
- Create: `scripts/mock-daemon.ts`, `scripts/e2e.mjs`
- Modify: `app/src/index.html`（去掉演示对话/假逻辑，改为 `<link>` + 模块化 `<script type="module">`）

**Step 1: `transport.js`** — 连接 `daemon-ready` 事件给的 WS 地址；`send(msg)`、`on(type, fn)`、断线指数退避重连（500ms→8s），重连后自动 `hello`；`request(type, payload)` 返回 Promise。开发期支持 `?ws=` 覆盖。

**Step 2: `store.js` / `render.js`** — 前端状态：`{ sessions, activeSessionId, running, steps: Map, pendingApprovals: Map, providers }`；`render.js` 用原型同款 DOM 结构把事件渲染成 `.run` / `.step` / `.perm` / `.answer`（全部 `esc()` 转义；`text.delta` 追加到 `.stream`，`text.done` 替换为格式化 HTML）。

**Step 3: `providers.js` / `app.js`** — 顶栏模型 chip 改为 provider 选择器（如 `codebuddy · deepseek-v4.1`，点击弹列表，列出 `providers.list` 结果：已安装/版本/未登录标记；切换后新对话用该 provider 并在 `chat.send` 带 `provider`）；首次启动取默认 provider；空态、连接中、未安装引导、错误卡片；发送 → `chat.send`；`run.start` 建 agent 气泡与 run 容器；`approval.request` 插入审批卡（允许一次 / 本会话允许 / 拒绝 → `approval.respond`），`approval.resolved` 替换为 `.perm-resolved`；`run.end` 更新头部状态。

**Step 4: mock daemon 与 e2e**

`scripts/mock-daemon.ts`：Bun WS 服务，收到 `chat.send` 后按时间线发 `run.start` → 两个 `step.start/update` → `approval.request` → 等待 `approval.respond` → `live.frame`（静态 png dataURL）→ `text.delta` 若干 → `text.done` → `run.end`；支持 `providers.list`。

`scripts/e2e.mjs`（Playwright）：加载 `http://localhost:1420/?ws=<mock url>` → 初始空态 → 输入发送 → 等审批卡片 → 点「本会话允许」→ 断言实时预览与最终回答、时间线两步 done → 打开权限抽屉切换一项为禁止，断言顶栏标签变化 → 切换 provider 列表可见 → 截图存档。运行：

```bash
bun run scripts/e2e.mjs
```

Expected: e2e 断言全部通过。

**Step 5: Commit** — `git add app scripts && git commit -m "feat(app): wire frontend to daemon with streaming timeline, approvals and provider picker"`

---

## Task 8: 权限抽屉与审计接入真实数据

**Files:**
- Modify: `app/src/js/perm.js`, `daemon/src/main.ts`
- Test: `scripts/e2e.mjs` 追加用例

**Step 1:** `perm.js`：打开抽屉时 `perms.get` → 渲染 `capabilities` 当前档位、`appWhitelist`、会话 grants、最近 20 条 `audit.appended`（内存环形缓冲）；点击档位 → `perms.set {capabilities}` → 以 `perm.state` 广播为准更新顶栏标签（全默认显示“标准权限”，否则“自定义 · N 询问”）；撤销 grant → `grant.revoke`；增加白名单项 → `perms.set {appWhitelist}`。

**Step 2:** `main.ts`：`perms.set` 校验后写 `permissions.json`、更新 engine、广播 `perm.state`；`grant.revoke` 调 `engine.revoke` 并从 `session_grants` 删除；审批通过后 `broadcast` 对应 `audit.appended`。

**Step 3:** e2e 追加：切换档位 → 断言 `permissions.json` 落盘与标签变化；撤销 grant → 列表更新。运行 `bun run scripts/e2e.mjs` 通过。

**Step 4: Commit** — `git add app daemon scripts && git commit -m "feat: wire permission drawer to persisted policy and audit log"`

---

## Task 9: 附件、拖拽与截图

**Files:**
- Modify: `app/src/js/composer.js`, `app/src-tauri/src/main.rs`
- Create: `daemon/src/attachments.ts`
- Test: `daemon/test/attachments.test.ts`

**Step 1: `attachments.ts` 测试与实现** — `buildUserPrompt(text, attachments)` 生成给模型的文本，格式：

```
<attachments>
- [pdf] Q4 复盘.pdf → /Users/x/Desktop/Q4 复盘.pdf
- [image] 截图 11.24.png → /Users/x/.litebuddy/tmp/shot-<ts>.png
</attachments>
（以上为本地文件绝对路径；需要时用 Read 或 ViewImage 读取）
```

测试断言路径转义、空附件时原样返回、图片附件附加“请先查看图片”。`normalizeIncoming`：把临时路径复制进 `~/.litebuddy/tmp/` 并返回稳定路径。

**Step 2:** 前端：`btnFile` 改用 `@tauri-apps/plugin-dialog` 的 `open({ multiple:true })`（capabilities 加 `dialog:allow-open`）；监听 `files-dropped` 事件把路径加入 `attachments` 队列；`btnShot` 调 `invoke('capture_screen', { mode:'region' })`，面板先隐藏、取路径后恢复，加入图片附件；发送时把 `attachments` 随 `chat.send` 发出。

**Step 3:** 真实链路验证：拖一个 PDF 进面板 → 发送“总结这份 PDF” → 模型读取并回答（触发 `fs.read` 自动允许）。截图按钮：点选区域后文件进入队列。运行 `bun test` + 手动验证。

**Step 4: Commit** — `git add app daemon && git commit -m "feat: file drop, dialog attachments and region screenshot capture"`

---

## Task 10: Swift helper + `litebuddy-mcp` + `computer_*` 工具

**Files:**
- Create: `helper/Sources/{main.swift, Protocol.swift, AX.swift, Input.swift, Capture.swift}`, `helper/build.sh`
- Create: `daemon/src/tools/helper.ts`, `daemon/src/tools/computer.ts`, `daemon/src/tools/authorize.ts`, `daemon/src/mcp-server.ts`
- Create: `scripts/helper-smoke.sh`
- Test: `daemon/test/computer-tools.test.ts`, `daemon/test/mcp-server.test.ts`

**Step 1: helper 协议与骨架**

`helper/Sources/Protocol.swift`：`Request {id:Int, method:String, params:[String:Any]}` 与响应 `{id, ok, result?|error?}`；`main.swift` 主循环 `while let line = readLine()`，解码、dispatch、写回一行 JSON（stdout 只输出协议 JSON，日志走 stderr）；支持 `--check` 输出 `{accessibility, screenRecording}` JSON。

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

- `AX.swift`：`AXIsProcessTrusted()`；`listWindows()` 用 `CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements])` 返回 `{app,pid,title,bounds,focused}`；`openApp(name)` 用 `NSWorkspace`（或 `open -a` via Process）；`focusWindow` 用 `NSRunningApplication.activate(options:[.activateAllWindows])`；`uiTree(app?, maxDepth, maxNodes)` 递归 AX 属性（`kAXChildrenAttribute/kAXRoleAttribute/kAXTitleAttribute/kAXValueAttribute/kAXPositionAttribute/kAXSizeAttribute`），生成稳定短 id（`e0,e1..`，缓存 pid→AXUIElement 映射 60 秒）。
- `Input.swift`：`click(x,y,button,count)`、`type(text)`（逐字符 `CGEvent(keyboardEventSource:virtualKey:0)` + `keyboardSetUnicodeString`）、`key(combo)`（`cmd|shift|alt|ctrl` + 字母/功能键 keyCode 表）、`scroll`、`drag`（分步插值 `.leftMouseDragged`）。所有事件 `post(tap: .cghidEventTap)`。
- `Capture.swift`：`screenshot(window?, region?)` 用 `/usr/sbin/screencapture -x [-l <windowID>] [-R x,y,w,h] <tmp>` 输出到 `~/.litebuddy/tmp/`，返回 `{path, width, height}`；`screenRecording` 用 `CGPreflightScreenCaptureAccess()`。
- `--check`：`{accessibility: AXIsProcessTrusted(), screenRecording: CGPreflightScreenCaptureAccess()}`，供 Tauri 壳与 daemon 启动时调用。

**Step 3: smoke 脚本** — `scripts/helper-smoke.sh`：`ping`、`--check`、`listWindows`、`screenshot` 输出文件存在、`uiTree` 返回节点数 > 0。

**Step 4: daemon 侧封装与 MCP server**

- `tools/helper.ts`：`class HelperClient` 懒启动（路径 `LITEBUDDY_HELPER` 或仓库相对路径）、按 `id` 匹配响应、单请求超时 15s、崩溃自动重启一次；`call(method, params)`。
- `tools/authorize.ts`：`authorize(tool, input)` → POST `LITEBUDDY_DAEMON_URL/mcp/authorize`（带 token、provider、sessionId）→ 返回 `{allow, reason}`；不可达时 fail-closed 返回 deny。
- `tools/computer.ts`：`computerHandlers(helper)` 实现设计 §4.2 的 10 个工具（普通 JSON Schema 对象 + async handler，不依赖 SDK）：`computer_click` 若给 `elementId` 先解析中心点；`computer_open_app` 等透传 `app` 供权限引擎做白名单。
- `mcp-server.ts`（`litebuddy-mcp`）：手写精简 stdio MCP server（JSON-RPC 2.0，行分隔或 Content-Length framing 以实测为准；实现 `initialize`、`tools/list`、`tools/call`、`notifications/initialized`、`ping`）。每个 `tools/call` 先 `authorize`，拒绝则返回 `{isError:true, content:[{type:'text', text:'已在 litebuddy 中拒绝：'+reason}]}`；成功返回结果文本。工具清单按设计 §4.2，Task 11 再加入 browser 工具。用 `bun test` 的 `mcp-server.test.ts` 以 stdin/stdout 管线测试 `initialize` → `tools/list` → `tools/call`。
- 单测 `computer-tools.test.ts`：假 helper 验证 click 解析坐标、schema 校验、截图结果透传。

**Step 5: 端到端验证** — 重启 app 后在面板输入“打开备忘录，写一条今天待办：下午三点开会”。期望：弹出审批卡片（`computer_open_app`/`computer_click`）→ 本会话允许 → 出现 `computer_ui_tree` / `computer_type` / `computer_screenshot` 步骤 → 备忘录中出现文字；`~/.litebuddy/audit.jsonl` 有对应记录。同时确认 agent 原生层没有对 `mcp__litebuddy__*` 二次弹窗（MCP 配置/白名单已放行）。

**Step 6: Commit** — `git add helper daemon scripts && git commit -m "feat: swift computer-use helper, litebuddy-mcp server and computer_* tools"`

---

## Task 11: 浏览器操作 `browser_*` 与实时预览

**Files:**
- Create: `daemon/src/tools/browser.ts`, `scripts/browser-smoke.ts`
- Modify: `daemon/src/mcp-server.ts`, `daemon/src/tools/computer.ts`（合并注册）
- Test: `daemon/test/browser-tools.test.ts`

**Step 1: 安装** — `cd daemon && bun add playwright && bunx playwright install chromium`（或首版用系统 Chrome `channel:'chrome'` 省下载，二者配置切换）。

**Step 2: `browser.ts` 实现**

- `BrowserSession`：懒启动 `chromium.launchPersistentContext(paths.browserDir(), { headless: cfg.browserHeadless, viewport:{width:1280,height:800} })`；持有 `pages` 列表与 `refMap`；`ensurePage()` 复用最后一个 page 或新建。
- `browser_snapshot`：对页面 `ariaSnapshot()` 或遍历可交互元素打 `data-lb-ref="eN"` 属性后输出精简树，返回文本 + 缩略图（JPEG base64）经 `POST LITEBUDDY_DAEMON_URL/live/frame` 推给 daemon 的 `live.frame`（节流 500ms）。
- 动作工具：`browser_click/type/press/scroll` 按 ref 定位执行；`browser_extract` 取 `innerText` 截断 8000 字；`browser_screenshot` 存图；`browser_open` 导航并返回标题+url。
- `close()` 在退出时调用。
- 单测 `browser-tools.test.ts` 测 ref 解析、文本截断、snapshot 格式化（假 page 对象）；`scripts/browser-smoke.ts` 真实打开 `https://example.com` → snapshot → extract → 断言包含 “Example Domain”。

**Step 3: 端到端验证** — 面板输入“打开 example.com 并告诉我标题”，审批通过后看到实时预览卡片和回答；再测“搜索 xxx 并整理成 3 条要点”（走 provider 自带搜索 + browser_*）。

**Step 4: Commit** — `git add daemon scripts && git commit -m "feat: browser use mcp tools with live frame preview"`

---

## Task 12: 多 Provider 接入（Claude / Codex / Gemini）+ Provider 切换

**Files:**
- Create: `daemon/src/providers/{claude.ts, codex.ts, gemini.ts}`
- Create: `daemon/src/providers/hook-configs.ts`（为各 provider 生成隔离 settings / MCP 配置 / hook 脚本）
- Create: `daemon/fixtures/{claude,codex,gemini}/*.jsonl`
- Modify: `daemon/src/providers/registry.ts`, `daemon/src/hooks.ts`, `daemon/src/mcp-config.ts`, `daemon/src/sessions.ts`
- Test: `daemon/test/providers.test.ts`（参数构建 + fixture 解析 + sessionId 提取 + hook 决策编码）

**Step 1: 录 fixture（每个 provider 至少 3 份：纯文本、工具调用、需要审批）**

```bash
claude -p "读取 /tmp/lb-fixture.txt 并只回复其中内容" --output-format stream-json --verbose \
  --include-partial-messages --allowedTools Read > daemon/fixtures/claude/basic-tool.jsonl
codex exec --json --skip-git-repo-check "只回复 OK" > daemon/fixtures/codex/plain.jsonl
gemini -p "只回复 OK" --output-format stream-json > daemon/fixtures/gemini/plain.jsonl
```

（若某 CLI 未登录则跳过录制，fixture 按其公开输出格式手工构造并在测试中注明；不阻塞其他 provider。）

**Step 2: 实现 `claude.ts`**

- `detect()`：`Bun.which('claude')` + `--version`。
- `buildTurn`：`claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-mode default --mcp-config <f> --settings <f> --append-system-prompt <s> [--model M] [--resume id | --session-id uuid]`；stdin 与 CodeBuddy 相同的 stream-json user message；可复用 CodeBuddy 的 `parseLine`（差异：Claude 的 `stream_event` 增量事件 `content_block_delta` → `text.delta`，`tool_use`/`tool_result` 结构相同）。
- hook 配置：`--settings` 传入 `{hooks:{PreToolUse:[{matcher:"*",hooks:[{type:"command",command:"<hook.sh claude>",timeout:300}]}], PostToolUse:[...], PermissionRequest:[...]}}`；`encodeHookDecision` 兼容 Claude 的 `hookSpecificOutput.permissionDecision`。

**Step 3: 实现 `codex.ts`**

- `buildTurn`：首轮 `codex exec --json --skip-git-repo-check -C <cwd> -c 'mcp_servers.litebuddy.command="<mcp>"' ...`；续轮 `codex exec --json ... resume <id>`；不传 `--dangerously-bypass-*`，sandbox/approval 设为保守档（`-c approval_policy="untrusted"` 等，按 `codex exec --help` 实测调整）；`CODEX_HOME` 指向隔离目录（脚本负责初始化该目录并保留必要登录态，参考 Orca 的 managed CODEX_HOME 做法）。
- `parseLine`：`thread.started` → sessionId；`item.started/item.updated/item.completed` → step.start/update（`item.type`: `command_execution`→shell/fs 类 code `fs`，`file_change`→`fs`，`mcp_tool_call` 按工具名映射，`agent_message`→`text.done`，`reasoning`→think step）；`turn.completed` → `run.end`；`error`/`turn.failed` → error。
- `toolCap`：`command_execution→shell`、`file_change→fsWrite`、`mcp__litebuddy__*` 透传。
- hook 配置：写入隔离 `CODEX_HOME/config.toml` 的 hooks 配置（按 Task 4 实测的 codex hooks 语法）；审批编码按 codex hook 协议；若 codex headless 无法用 hook 拦截某类动作，依赖 sandbox 档位 + `/mcp/authorize`（MCP 工具）保证安全，并在 `capabilities.hooks` 标注降级。

**Step 4: 实现 `gemini.ts`**

- `detect()` + `buildTurn`：`gemini -p --output-format stream-json --approval-mode default --mcp-config <f>`（隔离 `GEMINI_CONFIG_DIR` 或用等价配置注入 hooks）；resume `-r <id>`。
- `parseLine`：`init`→sessionId；`message`（`delta:true`→`text.delta`，完整→`text.done`）；`tool_call`/`tool_result`→step start/update；`result`→`run.end`。
- `toolCap`：`run_shell_command→shell`、`write_file/replace→fsWrite`、`web_fetch→web`、`mcp__litebuddy__*` 透传。
- `encodeHookDecision` 按 Gemini hooks 的允许/阻止字段返回。

**Step 5: `hook-configs.ts` 与接线**

- 生成 `~/.litebuddy/agent-hooks/<provider>-hook.sh`（POSIX sh：读 stdin → `curl -sS --max-time 300 -X POST "$LITEBUDDY_HOOK_URL/hook/<provider>" -H "X-LB-Token: $LITEBUDDY_TOKEN" --data-binary @-` → 原样输出 JSON；curl 不可用或端点不可达时输出保守 deny JSON）。
- 每个会话在 `~/.litebuddy/agent-hooks/<provider>-<sessionId>/` 下生成隔离配置（settings/mcp/config），会话结束清理。
- `hooks.ts` 增加 provider 分支：按 `provider.hookSpec()` 把 payload 归一成 `{event, tool, input, sessionId, cwd}`，决策后用 `provider.encodeHookDecision` 编码；`PostToolUse` 更新 step。
- `sessions.ts`：`send` 的 `provider` 缺省取 `config.defaultProvider`；`sessions` 表按 provider 保存 `nativeSessionId`；`session.list` 返回 provider；`providers.list` 并发 `detect()` 并缓存 60s。
- `providers.test.ts`：三个 provider 的 `buildTurn` 参数断言、fixture 解析断言（各至少验证 sessionId、tool step、text、run.end）、`toolCap` 映射断言、`encodeHookDecision` 形状断言。

**Step 6: 端到端验证** — 在面板顶栏依次切到 `claude`、`codex`、`gemini` 各发一轮“读 /tmp/lb-test.txt 并回复内容”，期望：均能流式回复；把 `fs.read` 改为 `询问` 后再发，确认三个 provider 都会弹出 litebuddy 自己的审批卡片并能响应允许/拒绝；`computer_*` 在任一 provider 下均可触发 `/mcp/authorize` 审批。未登录/未安装的 provider 在列表中置灰并显示引导。

**Step 7: Commit** — `git add daemon && git commit -m "feat(daemon): claude, codex and gemini providers with isolated hook configs"`

---

## Task 13: 打包、自启动与交付验收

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
(cd "$ROOT/daemon" && bun build --compile --outfile dist/litebuddy-daemon src/main.ts \
  && bun build --compile --outfile dist/litebuddy-mcp src/mcp-server.ts)
mkdir -p "$ROOT/app/src-tauri/binaries"
HOST="$(rustc -vV | awk '/host/{print $2}')"
cp "$ROOT/daemon/dist/litebuddy-daemon" "$ROOT/app/src-tauri/binaries/litebuddy-daemon-$HOST"
cp "$ROOT/daemon/dist/litebuddy-mcp" "$ROOT/app/src-tauri/binaries/litebuddy-mcp-$HOST"
cp "$ROOT/helper/bin/litebuddy-helper" "$ROOT/app/src-tauri/binaries/"
(cd "$ROOT/app" && bunx tauri build)
```

说明：release 下 Rust 从 sidecar 同目录找到 `litebuddy-daemon` / `litebuddy-mcp` / `litebuddy-helper`（`current_exe().parent()`），启动 daemon 时通过 `LITEBUDDY_MCP_BIN`、`LITEBUDDY_HELPER` 指向它们；`externalBin` 增加 `binaries/litebuddy-mcp`。

**Step 2: 引导与错误态**

- `app.js` 增加：后端连接中骨架；`daemon-exited` 且重启失败时的恢复卡片；`hello.ok` 前显示“连接中”；provider 未安装/未登录的引导卡片。
- 顶部权限横幅：从 Rust 命令 `check_permissions` 拿 `{accessibility, screenRecording}`，为 false 时显示可关闭横幅，点击 `openPrivacySettings(kind)` 打开系统设置对应锚点。
- 托盘菜单增加「开机自启」（`tauri-plugin-autostart`）与 `Alt+Space` 提示。
- `README.md`：安装、首次授权（辅助功能/屏幕录制）、支持的 provider 与接入新 provider 的门槛、快捷键、权限说明、开发/构建命令、fixture 录制方法。

**Step 3: 打包**

```bash
bun run scripts/build.sh
```

Expected: 生成 `app/src-tauri/target/release/bundle/dmg/litebuddy_*.dmg` 与 `.app`；双击安装后冷启动：

- `⌥Space` 唤起悬浮面板，展开/收起正常，托盘与 Dock 行为符合预期；
- 分别用 `codebuddy` 与至少一个其他 provider 完成“你好”对话与“打开备忘录写一条待办”“搜索并总结一份资料”两个验收场景，审批卡片与审计记录完整；
- 重启后历史会话可恢复（含 provider 与原生 session 恢复）；
- 未授权辅助功能时，电脑控制工具返回可读错误并出现授权横幅。

**Step 4: 最终提交** — `git add -A && git commit -m "feat: packaging, onboarding and acceptance polish for litebuddy"`

---

## 风险与回退速查

| 风险 | 验证时机 | 回退 |
| --- | --- | --- |
| Codex headless 的 hook 覆盖不全（部分工具无审批 hook） | Task 12 Step 3 | 用 `codex app-server` JSON-RPC 原生审批；或降级为 sandbox 保守档 + `/mcp/authorize`（MCP 工具仍全受控），`capabilities.hooks` 标注 |
| Gemini / Claude 隔离配置注入方式随版本变化 | Task 12 Step 2/4 | 临时用 `HOME` 级隔离目录 + 复制必要登录配置（参考 Orca managed profile）；或仅用 CLI 自带 settings 并明确提示会写入 hook 配置 |
| 各家 CLI 输出 JSON 结构升级漂移 | Task 4/12 的 fixture 测试 | 宽容解析 + 未知事件降级为原始文本；`parseLine` 的解析失败不影响进程退出与其他步骤 |
| hook 端点被防火墙/隔离阻止或超时 | Task 5 Step 3 / Task 12 Step 5 | hook 脚本改用临时文件 + 轮询（Orca 的 spool 方案）作为回退通道 |
| Tauri transparent 窗口在 macOS 上失焦/全屏空间行为异常 | Task 6 Step 4 | 改 `alwaysOnTop + visibleOnAllWorkspaces` 组合，必要时退回 `NSPanel`（`tauri-nspanel`） |
| Swift helper 辅助功能授权在开发期指向终端、打包后指向 App | Task 10 Step 5 / Task 13 Step 3 | 打包时以 `litebuddy.app` 内嵌 helper 运行并重新授权 |
| Playwright Chromium 体积/首次下载慢 | Task 11 Step 1 | 首版用系统 Chrome `channel:'chrome'`，省下载与体积 |
| 多轮 resume 在各 CLI 行为不一致 | Task 5 / Task 12 Step 6 | 以 `nativeSessionId` 为准；resume 失败时自动开新会话并在 UI 提示 |
