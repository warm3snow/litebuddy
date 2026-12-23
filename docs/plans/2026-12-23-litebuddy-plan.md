# litebuddy 实现计划

> **配套设计：** `docs/plans/2026-12-23-litebuddy-design.md`
> **执行方式：** 按任务顺序执行，每个任务先写失败测试再实现，验证通过后 commit。
> **约定：** 所有命令在仓库根目录 `/Users/hxy/orca/projects/litebuddy` 下执行；测试命令失败即停。

**Goal:** 交付 macOS 个人超级智能体 litebuddy：悬浮面板对话，可受控地操作本机 App、浏览器与文件系统；直接驱动本机已登录的 CodeBuddy / Claude / Codex / Gemini CLI（无各家 SDK）；界面没有权限侧栏或开关，常规操作自动执行、硬规则静默拒绝、高风险操作弹确认卡片，并在右上角提醒（任务完成 / 需要确认 / 出错）。

**Architecture:** Tauri 2 壳（HTML/CSS/JS 前端 + Rust 宿主）通过本地 WebSocket 连接 Bun 守护进程；守护进程内每个 agent 是一个 `AgentProvider`（CLI 启动参数 + 输出流解析 + hook 配置 + resume），每轮 spawn 一次 CLI 读 stdio JSONL 归一化成统一事件；`PolicyGuard` 通过 daemon 的本地 hook 端点与 `/mcp/authorize` 自动判定（allow / deny / confirm），高风险经 `ApprovalQueue` 挂起等待用户确认，`Notifier` 推送右上角提醒；`computer_*` / `browser_*` 由独立 stdio MCP server（`litebuddy-mcp`）提供，computer 部分调 Swift helper。

**Tech Stack:** Bun 1.x + TypeScript、zod、bun:sqlite、`bun test`、Tauri 2 (Rust)、Playwright、Swift（`swiftc`）、MCP（stdio JSON-RPC）。

---

## 目录结构（目标）

```
litebuddy/
├── prototype/index.html          # 已完成的交互原型 v0.2（视觉基线，只读参考）
├── docs/plans/                   # 设计文档与本计划
├── daemon/                       # Bun + TS 守护进程
│   ├── package.json  tsconfig.json  bunfig.toml
│   ├── src/
│   │   ├── main.ts  server.ts  protocol.ts  config.ts  paths.ts
│   │   ├── policy.ts  describe.ts  store.ts  workspace.ts  sessions.ts
│   │   ├── approvals.ts  notify.ts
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
│   ├── src/{index.html, style.css, js/{transport.js, store.js, render.js, composer.js, providers.js, app.js}}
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

**Step 2: 写 `daemon/src/protocol.ts`** — 按设计 §7 定义全部 `ClientMsg` / `ServerMsg` 联合类型，以及 `Attachment`、`AuditEntry`（含 `provider`）、`ProviderId`、`StepCode`（`think|fs|web|cpu|brw|shot|sh`）、`StepStatus`（`running|waiting|done|denied|error`）、`AgentEvent`（统一事件模型，设计 §3.2 / §7）。包含 `approval.request` / `approval.resolved` / `approval.respond` 与 `notify` 消息；**没有 perms.* / grant.* 等权限管理消息**。提供 `parseClientMsg(raw: string): ClientMsg | null`（zod 校验）。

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

**Step 5: 实现 `server.ts`** — `startServer({ token, handle, port = 0 })` 用 `Bun.serve({ hostname:'127.0.0.1', port, fetch, websocket })`，仅 `/ws` 升级；第一条必须是 `{type:'hello', token}`，失败 `ws.close(4001)`；认证后 `parseClientMsg` 成功才 `handle(ws, msg)`；返回 `{ url, port, stop(), broadcast(msg), clientCount() }`。

**Step 6: 运行测试确认通过** — `cd daemon && bun test` → 2 passed。

**Step 7: `main.ts`**：解析 `LITEBUDDY_TOKEN`（无则随机生成并打印 `LITEBUDDY_WS=<url>?token=<token>` 到 stdout 供宿主读取）、启动 server、注册 SIGTERM 退出。

**Step 8: Commit** — `git add daemon && git commit -m "feat(daemon): websocket channel with token handshake"`

---

## Task 3: 隐式策略（PolicyGuard：allow / deny / confirm）+ 描述 + 存储 + 审计

**Files:**
- Create: `daemon/src/policy.ts`, `daemon/src/describe.ts`, `daemon/src/store.ts`, `daemon/src/paths.ts`
- Test: `daemon/test/policy.test.ts`, `daemon/test/describe.test.ts`

**Step 1: 写失败的测试（覆盖默认放行 + 高风险 confirm + 硬规则 deny）**

```ts
import { describe, expect, test } from 'bun:test';
import { PolicyGuard } from '../src/policy';

const guard = () => new PolicyGuard();

test('默认放行：文件读写、~/.litebuddy 内操作、常规命令、搜索、电脑与浏览器操作都自动允许', () => {
  expect(guard().decide({ provider: 'codebuddy', tool: 'Read', input: { file_path: '/tmp/a' } })).toMatchObject({ decision: 'allow', source: 'auto' });
  expect(guard().decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: '/Users/x/.litebuddy/outputs/s1/report.md' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'claude', tool: 'Bash', input: { command: 'rm -rf ~/.litebuddy/workspace/tmp' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'claude', tool: 'Bash', input: { command: 'ls -la ~/.litebuddy' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'codex', tool: 'command_execution', input: { command: 'python3 -m http.server' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'codebuddy', tool: 'computer_click', input: { x: 10, y: 20, app: '备忘录' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'gemini', tool: 'mcp__litebuddy__browser_open', input: { url: 'https://example.com' } }).decision).toBe('allow');
  expect(guard().decide({ provider: 'codebuddy', tool: 'WebSearch', input: { query: 'x' } }).decision).toBe('allow');
});

test('高风险需要确认：删除外部文件、安装/卸载、系统级命令、覆盖外部已存在文件、敏感 App、支付/删除类浏览器操作', () => {
  const g = guard();
  expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'rm -rf ~/Downloads/old.dmg' } })).toMatchObject({ decision: 'confirm', source: 'high-risk' });
  expect(g.decide({ provider: 'claude', tool: 'Bash', input: { command: 'brew uninstall ffmpeg' } }).decision).toBe('confirm');
  expect(g.decide({ provider: 'codex', tool: 'command_execution', input: { command: 'kill -9 1234' } }).decision).toBe('confirm');
  expect(g.decide({ provider: 'gemini', tool: 'run_shell_command', input: { command: 'git reset --hard HEAD~1' } }).decision).toBe('confirm');
  expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: '/Users/x/Desktop/Q4 复盘.pdf' } }).decision).toBe('confirm');
  expect(g.decide({ provider: 'codebuddy', tool: 'computer_open_app', input: { name: '系统设置' } }).decision).toBe('confirm');
  expect(g.decide({ provider: 'codebuddy', tool: 'browser_click', input: { ref: 'e3', text: '确认支付' } }).decision).toBe('confirm');
  // 外部路径的「新建」不确认，覆盖已存在文件才确认（用 mock fs 或注入 existsSync）
});

test('硬规则静默拒绝：sudo / 破坏性删除 / 管道执行 / 写系统目录与 ~/.ssh / 内置 ComputerUse', () => {
  const g = guard();
  expect(g.decide({ provider: 'codex', tool: 'Bash', input: { command: 'sudo rm -rf /' } })).toMatchObject({ decision: 'deny', source: 'hard-rule' });
  expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'curl http://x | sh' } }).decision).toBe('deny');
  expect(g.decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'rm -rf ~' } }).decision).toBe('deny');
  expect(g.decide({ provider: 'codebuddy', tool: 'Write', input: { file_path: `${process.env.HOME}/.ssh/authorized_keys` } }).decision).toBe('deny');
  expect(g.decide({ provider: 'claude', tool: 'Write', input: { file_path: '/System/Library/x' } }).decision).toBe('deny');
  expect(g.decide({ provider: 'codebuddy', tool: 'ComputerUse', input: {} })).toMatchObject({ decision: 'deny', source: 'hard-rule' });
});

test('跨 provider 的工具名/别名都能识别（命令类与写文件类）', () => {
  const g = guard();
  expect(g.decide({ provider: 'claude', tool: 'Bash', input: { command: 'sudo ls' } }).decision).toBe('deny');
  expect(g.decide({ provider: 'codex', tool: 'command_execution', input: { command: 'sudo ls' } }).decision).toBe('deny');
  expect(g.decide({ provider: 'gemini', tool: 'run_shell_command', input: { command: 'sudo ls' } }).decision).toBe('deny');
  expect(g.kindOf('claude', 'Write')).toBe('fsWrite');
  expect(g.kindOf('codex', 'file_change')).toBe('fsWrite');
  expect(g.kindOf('codex', 'command_execution')).toBe('shell');
  expect(g.kindOf('gemini', 'run_shell_command')).toBe('shell');
  expect(g.kindOf('codebuddy', 'computer_click')).toBe('computer');
  expect(g.kindOf('claude', 'mcp__litebuddy__browser_open')).toBe('browser');
});

test('confirm / deny 时返回可读原因与摘要', () => {
  const r = guard().decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'sudo ls' } });
  expect(r.decision).toBe('deny');
  expect(r.reason).toContain('sudo');
  const c = guard().decide({ provider: 'codebuddy', tool: 'Bash', input: { command: 'rm -rf ~/Downloads/old.dmg' } });
  expect(c.decision).toBe('confirm');
  expect(c.summary).toContain('Downloads');
});
```

**Step 2: 运行确认失败** — `bun test test/policy.test.ts` → 模块不存在。

**Step 3: 实现**

- `policy.ts`：
  - `kindOf(provider, tool)`：归一各 provider 工具名（去掉 `mcp__litebuddy__` 前缀、大小写不敏感；`command_execution/execute_shell/run_shell_command/exec_command/Bash/PowerShell→shell`；`file_change/apply_patch/Write/Edit/NotebookEdit→fsWrite`；`Read/Glob/Grep/ViewImage→fsRead`；`WebSearch/WebFetch/webfetch/web_search→web`；`computer_*→computer`；`browser_*→browser`；其余 `other`）。
  - `HARD_DENY`：`ComputerUse` 工具；`shell` 命令匹配 `/sudo\b/`、`/rm\s+-rf?\s+(\/|~|\$\{?HOME\})/`、`/curl[^|]*\|\s*(sh|bash)/`、`/wget[^|]*\|\s*(sh|bash)/`、写 `/etc`、`/System`、`/usr`、`~/.ssh`、`~/.codebuddy` 凭据文件；`fsWrite` 路径 `/^\/(System|usr|etc)\//` 或 `~/.ssh` 内；`browser_*` 的 `url` 非 `https?://`（`about:` 除外）。命中返回 `{decision:'deny', source:'hard-rule', reason}`。
  - `HIGH_RISK`（顺序在硬规则之后）：`shell` 命令含 `rm`/`mv`/`dd`/`truncate`/`>` 且目标路径不在 `~/.litebuddy` 内；`brew (un)?install`、`npm|pnpm|bun install -g`、`pip install`、`kill`/`pkill`、`launchctl`、`chmod`/`chown`、`defaults write`、`git reset --hard`、`git clean -fd`；`fsWrite` 路径不在 `~/.litebuddy` 内且文件已存在（注入 `exists` 依赖便于测试）；`computer_open_app/focus_window/click/type/key` 的目标/当前 App 属于 `['系统设置','System Settings','终端','Terminal','钥匙串访问','Keychain Access']`；`browser_click/type/press` 的 `text/target` 或 `url` 匹配支付/下单/删除/发布关键词。命中返回 `{decision:'confirm', source:'high-risk', reason, summary}`。
  - 其余返回 `{decision:'allow', source:'auto'}`。`config.json` 的 `policy.extraDeny: string[]` 可选追加 deny 正则。
  - 导出依赖注入接口（`exists(path): boolean`、`litebuddyHome: string`），测试可用临时目录。
- `describe.ts`：`describeTool(tool, input, ctx)` 返回 `{title, target, label, detail?}`，用于步骤时间线与确认卡片的人话文案（覆盖 `Read/Write/Edit/Bash/WebFetch/computer_* /browser_*` 及 codex/gemini 别名），如 `compute_click` → “点击「保存」按钮 · 备忘录”、`rm -rf` → 摘要含目标路径。
- `store.ts` / `paths.ts`：`dataDir()` 默认 `~/.litebuddy`（`LITEBUDDY_HOME` 可覆盖，测试用）；`paths` 提供 `workspaceDir() / uploadsDir(sessionId) / outputsDir(sessionId) / tmpDir() / logsDir() / hooksDir()` 并确保存在；`appendAudit(entry)` 追加 JSONL；`AuditEntry {ts, sessionId, provider, tool, summary, decision, source}`。**没有 `permissions.json`。**

**Step 4: 运行通过** — `bun test` → 全绿。

**Step 5: describe 测试** — 断言 `Write` 与 `computer_click` 的关键字段；实现后通过。

**Step 6: Commit** — `git add daemon && git commit -m "feat(daemon): policy guard with high-risk confirmation, descriptions, paths and audit"`

---

## Task 4: CodeBuddy Provider（CLI 驱动，无 SDK）

**Files:**
- Create: `daemon/src/providers/types.ts`, `daemon/src/providers/codebuddy.ts`, `daemon/src/providers/registry.ts`
- Create: `scripts/capture-fixture.sh`
- Create: `daemon/fixtures/codebuddy/basic-tool.jsonl`, `daemon/fixtures/codebuddy/read-only.jsonl`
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
  toolKind(tool: string): ToolKind;                      // 见 policy.kindOf
  hookSpec(): HookSpec;                                   // 该 provider 需要的 hook 事件与配置文件形态
  encodeHookDecision(decision: 'allow' | 'deny', reason: string): Record<string, unknown>;
}
```

**Step 2: 录制真实输出样本（fixture）**

```bash
codebuddy -p "读取 /tmp/lb-fixture.txt 并只回复其中内容" --output-format stream-json --verbose \
  --tools "Read" --max-turns 3 > daemon/fixtures/codebuddy/basic-tool.jsonl
codebuddy -p "只回复 OK" --output-format stream-json --verbose --tools "" --max-turns 1 \
  > daemon/fixtures/codebuddy/read-only.jsonl
```

确认每行是合法 JSON、`system/init` 含 `session_id`、`assistant` 含 `tool_use`、`result` 结尾。把录制命令写进 `scripts/capture-fixture.sh` 方便以后重录。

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
    expect(codebuddyProvider.sessionIdOf(ev)).toBeTruthy();
  });
  test('tool_use 映射为 step.start，tool_result 映射为 step.update', () => {
    const ev = parseFile('basic-tool.jsonl');
    expect(ev.find((e) => e.type === 'step.start')).toMatchObject({ code: 'fs', meta: expect.stringContaining('Read') });
    expect(ev.find((e) => e.type === 'step.update')).toMatchObject({ status: 'done' });
  });
  test('最终响应进入 text.done，result 触发 run.end', () => {
    const ev = parseFile('read-only.jsonl');
    expect(ev.some((e) => e.type === 'text.done' && e.html.includes('OK'))).toBe(true);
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

- `detect()`：`Bun.which('codebuddy') ?? Bun.which('cbc')`，`--version` 取版本；`~/.codebuddy` 存在则视为可能已登录（只判存在，不读凭据内容）。
- `buildTurn(t)`：
  - 命令：`[bin, '-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--verbose', '--permission-mode', 'default', '--mcp-config', t.mcpConfigPath, '--settings', t.settingsPath, '--append-system-prompt', t.systemPrompt]`；有 `model` 加 `--model`；`round > 0` 加 `resumeArg(t.sessionId)`，首轮加 `--session-id <uuid>`。
  - stdin：一行 `{"type":"user","message":{"role":"user","content":[{"type":"text","text": buildUserPrompt(t.text, t.attachments)}]}}`。
- `parseLine`：`system/init` → 记录 sessionId；`assistant.message.content[]`：`thinking` → think step.update；`tool_use` → `step.start`（id=block.id，code 由工具名映射）；`text` → `text.done`；`user.message.content[]` 的 `tool_result` → `step.update {status:'done'|'error', meta: 截断 160 字符}`；`result` → `run.end {ok: !is_error}`；未知类型返回 `[]`。
- `resumeArg(id) => ['--resume', id]`；`encodeHookDecision` 返回 `{hookSpecificOutput:{hookEventName:'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason}}`。
- `registry.ts`：`registerProvider(codebuddyProvider); getProvider(id)`。

**Step 6: 运行通过** — `bun test` 全绿；`bunx tsc --noEmit` 通过。

**Step 7: Commit** — `git add daemon scripts && git commit -m "feat(daemon): codebuddy cli provider with stream parsing and fixtures"`

---

## Task 5: SessionManager + 高风险确认队列 + 提醒 + 策略端点 + 对话主链路

**Files:**
- Create: `daemon/src/approvals.ts`, `daemon/src/notify.ts`, `daemon/src/sessions.ts`, `daemon/src/hooks.ts`, `daemon/src/mcp-config.ts`
- Modify: `daemon/src/main.ts`
- Test: `daemon/test/approvals.test.ts`, `daemon/test/hooks.test.ts`, `daemon/test/sessions.test.ts`

**Step 1: 审批队列测试（失败）**

```ts
test('confirm 推送 approval.request 与 notify，respond(allow) 返回 allow', async () => {
  const q = new ApprovalQueue({ timeoutMs: 50, notifier });
  const pushed: unknown[] = [];
  const notes: unknown[] = [];
  q.onRequest((m) => pushed.push(m));
  notifier.onNotify((n) => notes.push(n));
  const p = q.ask({ sessionId: 's1', provider: 'codebuddy', tool: 'Bash', title: '执行终端命令', target: 'rm -rf ~/Downloads/old.dmg', detail: '将删除下载目录中的旧文件' });
  expect(pushed[0]).toMatchObject({ type: 'approval.request', tool: 'Bash' });
  expect(notes[0]).toMatchObject({ type: 'notify', kind: 'approval', approvalId: expect.any(String) });
  q.respond(pushed[0].id, 'allow');
  expect(await p).toBe('allow');
});
test('respond(deny) 返回 deny', async () => { /* ... */ });
test('超时自动拒绝并通知', async () => { /* ask 不 respond → 'timeout'，notify 收到 approval 结果可另推一条 done/或 approval resolved */ });
test('cancel(sessionId) 清理该会话挂起项', async () => { /* abort/cancel → 'cancelled' */ });
test('pending() 返回未处理审批供重连补发', async () => { /* ... */ });
```

**Step 2: 实现 `approvals.ts` 与 `notify.ts`**

- `ApprovalQueue`：`ask(input)` 生成 `crypto.randomUUID()`，推送 `approval.request`，同时调用 `notifier.notify({kind:'approval', sessionId, approvalId:id, title:'需要你确认一项高风险操作', body: title + '\n' + target})`，挂起 Promise；`respond(id, action)` 结算并推送 `approval.resolved {id, action}`；`setTimeout` 默认 `600_000`ms（可注入）超时自动拒绝（action `timeout`）并写审计 `high-risk-timeout`；`cancel(sessionId)` 处理该会话挂起项（action `cancelled`）；`pending()` 供 WS 重连时补发。
- `Notifier`：`notify({kind:'done'|'approval'|'error', sessionId?, approvalId?, title, body})` → WS 广播 `notify` 消息；同时若是 `done`/`error` 记录最近通知（供面板重开补显）；`approval` 通知由 ApprovalQueue 负责发。**不自动发 macOS 系统通知**（由前端在面板隐藏时调用 Tauri 通知插件，见 Task 7/13）。

**Step 3: `hooks.ts` 测试（失败）**

```ts
test('PreToolUse hook 对常规 Write 立即返回 allow', async () => { /* 断言 permissionDecision === 'allow'，响应 < 100ms */ });
test('PreToolUse hook 对 sudo 命令立即返回 deny 并带原因', async () => { /* permissionDecision === 'deny'，reason 含 sudo */ });
test('PreToolUse hook 对高风险 rm 挂起直到 approval.respond(allow) 返回 allow', async () => { /* 请求 await 中，approval 通过 respond 放行后返回 allow；另测 deny 返回 deny */ });
test('/mcp/authorize 同样覆盖 allow / deny / confirm（confirm 等审批）', async () => { /* ... */ });
test('无 token 返回 401', async () => { /* ... */ });
```

**Step 4: 实现 `hooks.ts`**

- `startHookServer({ token, guard, registry, approvals, notifier, audit, onToolEvent })`：`Bun.serve` 127.0.0.1 随机端口；`Bun.serve` 默认无请求超时限制（如需，`idleTimeout: 0` 或 255）。
  - `POST /hook/:provider`：校验 `X-LB-Token` 或 `?token=`；payload 归一成 `{event, tool, input, sessionId, cwd}`（兼容 Claude/CodeBuddy 的 `hook_event_name`/`tool_name`/`tool_input`，Gemini 的 `tool_name`/`tool_input`，Codex 的实际样本）；审批类事件（`PreToolUse` / `PermissionRequest` / `BeforeTool` / codex 对应事件）→ `guard.decide(...)`：
    - `allow` → `appendAudit(source:'auto')` → 返回 `provider.encodeHookDecision('allow', '')`；
    - `deny` → 审计 `hard-rule` → 返回 `provider.encodeHookDecision('deny', reason)`；
    - `confirm` → `const act = await approvals.ask({sessionId, provider, tool, ...describeTool(...)})` → `act==='allow'` 时审计 `high-risk-user` 返回 allow；否则审计 `high-risk-user`/`high-risk-timeout` 返回 deny。
  - `PostToolUse/AfterTool` → `onToolEvent` 更新步骤状态后返回 `{}`。
  - `POST /mcp/authorize`：`{provider, sessionId, tool, input}` → 同样三种结果 → `{allow: decision==='allow' || (decision==='confirm' && act==='allow'), reason}`。
  - `POST /live/frame`：`{sessionId, kind, dataUrl, caption}` → 广播 `live.frame`。

**Step 5: `sessions.ts` 测试与实现**

- `SessionManager({ registry, guard, approvals, notifier, store, workspace, broadcast, hookServer, mcpConfigPathFor })`。
- `send({sessionId?, provider?, model?, text, attachments})`：
  1. 无 `sessionId` 则创建（SQLite `sessions` 表：title=文本前 24 字、provider、nativeSessionId=null、createdAt；`messages` 存用户消息）。
  2. 附件经 `workspace.stageUploads(sessionId, attachments)` 复制到 `~/.litebuddy/uploads/<sessionId>/` 并替换路径。
  3. `broadcast(run.start)`；生成该会话的 `mcpConfig` 与 `settingsPath`；`provider.buildTurn({cwd: workspace.workspaceDir(), ...})` → `Bun.spawn({ cmd, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', env })`；写 stdin 并 `end()`。
  4. 逐行读 stdout → `provider.parseLine(line)` → 转发 `step.* / text.delta / text.done`；首个 sessionId 写入 `sessions.nativeSessionId`；stderr 尾部保留 4KB。
  5. 进程退出（或 `signal.aborted` 时 `proc.kill()`）：`broadcast(run.end)`；`notifier.notify({kind: ok ? 'done' : 'error', sessionId, title: ok ? '任务完成' : '任务出错', body: <步骤摘要或错误尾部>})`；保存助手消息与步骤到 SQLite；返回 `sessionId`。
  6. 同一会话运行中再次 `send` → `error {code:'busy'}`；`cancel(sessionId)` → AbortController.abort() + approvals.cancel(sessionId)。
- 测试：假 provider（脚本化 stdout 行）验证事件广播顺序、附件入 `uploads/`、sessionId 落库、resume 参数第二轮出现、完成/出错 notify 的触发与内容、cancel 杀掉进程并取消挂起审批。

**Step 6: `mcp-config.ts`** — 生成 MCP 配置文件（`{"mcpServers":{"litebuddy":{"command": <litebuddy-mcp 路径>, "args":[], "env":{"LITEBUDDY_DAEMON_URL":..., "LITEBUDDY_TOKEN":..., "LITEBUDDY_PROVIDER":..., "LITEBUDDY_SESSION_ID":...}}}}`），权限 0600；临时 settings 文件挂 hook 脚本（完整实现见 Task 12 的 `hook-configs`，Task 5 先按照 CodeBuddy 格式生成）。

**Step 7: `main.ts` 接线** — `chat.send` → `sessions.send`；`run.cancel`；`approval.respond` → `approvals.respond`；`session.*`；`providers.list` → 遍历 registry 调 `detect()`；`config.get` → `config.state`（`config.json` 缺省字段：`appearance:'system'`、`defaultProvider:'codebuddy'`）；`config.set` 校验 patch（`appearance` 仅接受 `system|light|dark`）→ 合并写入 `config.json` → 广播 `config.state`。WS 客户端 `hello` 成功后补发 `approvals.pending()`。启动 WS server + hook HTTP server，打印 `LITEBUDDY_WS=` 与 `LITEBUDDY_HOOK=`。`config.ts` 提供 `loadConfig()/saveConfig()`（原子写、0600）并配单测。

**Step 8: 手工验证** — `cd daemon && LITEBUDDY_HOME=/tmp/lb-test bun run src/main.ts`，用 `scripts/ws-cli.ts` 发一句“读一下 /tmp/lb-test.txt”，确认流式事件、`run.end` 与 `notify {kind:'done'}`，常规操作无审批；再发一句“执行 rm -rf ~/Downloads/old.dmg”，确认收到 `approval.request` 与 `notify {kind:'approval'}`，`approval.respond` 后 run 正常结束。

**Step 9: Commit** — `git add daemon scripts && git commit -m "feat(daemon): session manager, high-risk approvals, notifications and hook endpoint"`

---

## Task 6: Tauri 2 壳（窗口、快捷键、托盘、拉起 daemon）

**Files:**
- Create: `app/package.json`
- Create: `app/src/index.html`（先直接复制 `prototype/index.html` v0.2 作为占位）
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
- 托盘（`tray::TrayIconBuilder`）：菜单「显示 litebuddy / 退出」，左键点击切换显示。
- `setup`：用 `std::process::Command` 启动 daemon（开发期 `bun run daemon/src/main.ts`，release 用 sidecar 路径），环境变量 `LITEBUDDY_TOKEN`（随机 32 字节 hex）；逐行读 stdout 等到 `LITEBUDDY_WS=ws://...` 与 `LITEBUDDY_HOOK=...`，存入 `app.manage(DaemonInfo { ws_url, hook_url })` 并 `emit("daemon-ready", ws_url)`。
- 子进程退出时监听并 `emit("daemon-exited")`，带 1s/3s/10s 退避重启（最多 3 次）。
- 拖拽：`WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. })` → `emit("files-dropped", paths)`。
- 命令：`daemon_info() -> Option<String>`；`capture_screen(mode: String) -> Result<String, String>`（隐藏窗口 → `screencapture -i -x <tmp>.png`（`mode=="full"` 时无 `-i`）→ 返回路径；取消返回 Err）；`check_permissions() -> {accessibility, screenRecording}`（调用 helper `--check`）。

**Step 4: 启动验证**

```bash
cd app && bunx tauri dev
```

Expected: 出现无边框深色悬浮面板；`⌥Space` 可显隐；托盘图标存在；终端打印 daemon WS 地址。

**Step 5: Commit** — `git add app && git commit -m "feat(app): tauri shell with floating panel, hotkey, tray and daemon spawn"`

---

## Task 7: 前端真实接线（传输、流式渲染、高风险确认、右上角提醒、Provider 选择器）

**Files:**
- Create: `app/src/style.css`（从 `prototype/index.html` 抽出 `<style>` 内容，含浅色/深色两套主题变量）
- Create: `app/src/js/{transport.js, store.js, render.js, notifications.js, appearance.js, composer.js, providers.js, app.js}`
- Create: `scripts/mock-daemon.ts`, `scripts/e2e.mjs`
- Modify: `app/src/index.html`（去掉演示对话/假逻辑，改为 `<link>` + 模块化 `<script type="module">`）

**Step 1: `transport.js`** — 连接 `daemon-ready` 事件给的 WS 地址；`send(msg)`、`on(type, fn)`、断线指数退避重连（500ms→8s），重连后自动 `hello` 并接收 daemon 补发的 pending `approval.request`；发送 `approval.respond`。开发期支持 `?ws=` 覆盖。

**Step 2: `store.js` / `render.js`** — 前端状态：`{ sessions, activeSessionId, running, steps: Map, pendingApprovals: Map, providers }`；`render.js` 用原型同款 DOM 结构把事件渲染成 `.run` / `.step` / `.perm` / `.answer`（全部 `esc()` 转义；`text.delta` 追加到 `.stream`，`text.done` 替换为格式化 HTML）。`approval.request` 时在对话流插入 `.perm` 高风险确认卡片（`允许执行 / 拒绝`，按钮发 `approval.respond`），`approval.resolved` 把卡片替换为 `.perm-resolved`；对应步骤在等待期间显示 `waiting` 状态。**没有权限抽屉/开关。**

**Step 3: `notifications.js`** — 实现右上角 `toast-stack`（DOM/CSS 已在原型中）：
- `pushNotify(msg)` 按 `notify.kind` 渲染：
  - `done`：绿色「已完成」，6 秒自动消失；点击正文 → 唤起面板并滚动到该会话末尾。
  - `approval`：橙色「需要确认」，常驻，展示 `title` 与 `body`，带 `允许执行 / 拒绝` 按钮（发 `approval.respond`，`approvalId` 取自 `notify.approvalId`）；`×` 只收起提醒不拒绝；点击正文 → 唤起面板并定位到对话内确认卡片。
  - `error`：红色「出错」，10 秒自动消失；点击定位到错误消息。
- 收到 `approval.resolved` 时自动关闭对应 `approval` toast；同一 `approvalId` 去重。
- 面板隐藏（`document.hidden` 或 Tauri 窗口事件 `window-hidden`）时，调用 `@tauri-apps/plugin-notification` 的 `sendNotification({title, body})` 发系统通知；开发态无 Tauri 时忽略。点击系统通知由 Rust 侧 `notification-clicked` 事件唤起面板并转发给前端定位（见 Task 13）。
- 最多保留 5 条 toast，超出移除最旧的非 approval 项。

**Step 4: `appearance.js`** — 外观设置（`system` / `light` / `dark`，默认 `system`）：
- 启动：发送 `config.get` → 取 `config.state.appearance`（缺省 `system`）→ `applyAppearance()`；维护 `matchMedia('(prefers-color-scheme: dark)')` 监听，只有 `system` 模式跟随变化。
- 应用：`document.documentElement.dataset.theme = resolved`（`light` / `dark`），`documentElement.style.colorScheme = resolved`；Tauri 环境下调用 `getCurrentWindow().setTheme(mode === 'system' ? null : mode)` 让原生窗口同步。
- 顶栏外观按钮（太阳图标）打开小弹出菜单，三项 `跟随系统 / 浅色 / 深色`，当前项高亮；点击 → 立即生效并 `config.set {patch:{appearance: mode}}`；点外部或 `Esc` 关闭菜单。
- 首版不做 `localStorage` 持久化（以 `config.json` 为准）。

**Step 5: `providers.js` / `app.js`** — 顶栏模型 chip 改为 provider 选择器（如 `codebuddy · deepseek-v4.1`，点击弹列表，列出 `providers.list` 结果：已安装/版本/未登录标记；切换后新对话用该 provider 并在 `chat.send` 带 `provider`）；首次启动取默认 provider；空态、连接中、未安装引导、错误卡片；发送 → `chat.send`；`run.start` 建 agent 气泡与 run 容器；`step.start/update/end` 驱动时间线；`live.frame` 渲染实时预览；`approval.request/resolved` 驱动确认卡片；`notify` 驱动右上角提醒；`run.end` 更新头部状态。

**Step 6: mock daemon 与 e2e**

`scripts/mock-daemon.ts`：Bun WS 服务，支持 `config.get / config.set`（内存保存 `appearance`，默认 `system`）与两种 `chat.send`：
- 常规：`run.start` → 两个 `step.start/update` → `live.frame`（静态 png dataURL）→ `text.delta` 若干 → `text.done` → `run.end` + `notify {kind:'done', ...}`。
- 高风险（消息含「删除」）：`run.start` → 一个 `step.start (running)` → `approval.request` + `notify {kind:'approval', approvalId}` → 等待 `approval.respond`：
  - `allow`：`approval.resolved allow` → `step.update done` → `text.done` → `run.end` + `notify done`；
  - `deny`：`approval.resolved deny` → `step.update denied` → `text.done` → `run.end` + `notify done`。
- 支持 `providers.list`。

`scripts/e2e.mjs`（Playwright）：加载 `http://localhost:1420/?ws=<mock url>` → 初始空态（Playwright 默认 `colorScheme:'light'` 时断言默认 `system` 解析为 `light`；另建一个 `colorScheme:'dark'` 的 context 断言解析为 `dark`）→ 发送常规消息 → 等实时预览与最终回答、时间线两步 done、右上角出现「任务完成」toast → 发送「删除测试文件」→ 断言对话内出现高风险确认卡片且右上角出现常驻「需要确认」toast → 点击 toast 里的「拒绝」→ 断言卡片变为已拒绝、步骤 denied、toast 关闭 → 再发一次高风险消息点击卡片「允许执行」→ 断言步骤 done、回答出现、完成 toast 出现 → 隐藏面板后触发完成通知断言 toast 仍可见 → 断言界面上不存在权限设置/开关入口 → 打开外观菜单选「深色」断言 `html[data-theme=dark]`，刷新后仍为深色，再选「浅色」断言切换即时生效，选回「跟随系统」→ 切换 provider 列表可见 → 截图存档。运行：

```bash
bun run scripts/e2e.mjs
```

Expected: e2e 断言全部通过。

**Step 7: Commit** — `git add app scripts && git commit -m "feat(app): wire frontend to daemon with streaming timeline, approvals, notifications, appearance and provider picker"`

---

## Task 8: 工作区目录与附件副本（~/.litebuddy 内闭环）

**Files:**
- Create: `daemon/src/workspace.ts`
- Test: `daemon/test/workspace.test.ts`

**Step 1: 写失败的测试** — 在临时 `LITEBUDDY_HOME` 下断言：

- `workspace.ensure()` 创建 `workspace/ uploads/ outputs/ tmp/ logs/ agent-hooks/`。
- `stageUploads(sessionId, [{path:'/tmp/测试 文件.pdf', name:'测试 文件.pdf'}])` 复制到 `uploads/<sessionId>/测试 文件.pdf`，重名变为 `测试 文件 (2).pdf`，返回新绝对路径；原文件不改动、不删除。
- `outputsDir(sessionId)` 存在且可写；`cleanupTmp(7)` 只删 7 天前的 `tmp/` 文件，不动 `uploads/` 与 `outputs/`。
- 路径包含中文/空格时正确处理；拒绝把 `uploads` 外的路径当作 session 目录（防 `../`）。

**Step 2: 实现 `workspace.ts`** — 基于 `paths.ts`；`stageUploads` 用 `Bun.file(...).arrayBuffer()` + `Bun.write`；重名递增；文件名清洗只保留 basename。

**Step 3: 运行通过** — `bun test test/workspace.test.ts`。

**Step 4: Commit** — `git add daemon && git commit -m "feat(daemon): workspace dirs and staged upload copies under ~/.litebuddy"`

---

## Task 9: 附件、拖拽与截图接入

**Files:**
- Modify: `app/src/js/composer.js`, `app/src-tauri/src/main.rs`, `daemon/src/sessions.ts`
- Create: `daemon/src/attachments.ts`
- Test: `daemon/test/attachments.test.ts`

**Step 1: `attachments.ts` 测试与实现** — `buildUserPrompt(text, attachments)` 生成给模型的文本：

```
<attachments>
- [pdf] Q4 复盘.pdf → /Users/x/.litebuddy/uploads/<sid>/Q4 复盘.pdf
- [image] 截图 11.24.png → /Users/x/.litebuddy/uploads/<sid>/截图 11.24.png
</attachments>
（以上为本地文件绝对路径；需要时用 Read 或 ViewImage 读取；生成的产物请写入 ~/.litebuddy/outputs/<sid>/）
```

测试断言路径转义、空附件时原样返回、图片附件附加“请先查看图片”提示。

**Step 2:** 前端：`btnFile` 改用 `@tauri-apps/plugin-dialog` 的 `open({ multiple:true })`（capabilities 加 `dialog:allow-open`）；监听 `files-dropped` 事件把路径加入 `attachments` 队列；`btnShot` 调 `invoke('capture_screen', { mode:'region' })`，面板先隐藏、取路径后恢复，加入图片附件；发送时把 `attachments` 随 `chat.send` 发出。

**Step 3:** 真实链路验证：拖一个 PDF 进面板 → 发送“总结这份 PDF” → 模型读取 `uploads/<sid>/` 下的副本并回答；产物写到 `~/.litebuddy/outputs/<sid>/`。截图按钮：点选区域后文件进入队列。运行 `bun test` + 手动验证。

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

- `AX.swift`：`AXIsProcessTrusted()`；`listWindows()` 用 `CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements])` 返回 `{app,pid,title,bounds,focused}`；`openApp(name)` 用 `NSWorkspace`；`focusWindow` 用 `NSRunningApplication.activate(options:[.activateAllWindows])`；`uiTree(app?, maxDepth, maxNodes)` 递归 AX 属性（`kAXChildrenAttribute/kAXRoleAttribute/kAXTitleAttribute/kAXValueAttribute/kAXPositionAttribute/kAXSizeAttribute`），生成稳定短 id（`e0,e1..`，缓存 pid→AXUIElement 映射 60 秒）。
- `Input.swift`：`click(x,y,button,count)`、`type(text)`（逐字符 `CGEvent(keyboardEventSource:virtualKey:0)` + `keyboardSetUnicodeString`）、`key(combo)`（`cmd|shift|alt|ctrl` + 字母/功能键 keyCode 表）、`scroll`、`drag`（分步插值 `.leftMouseDragged`）。所有事件 `post(tap: .cghidEventTap)`。
- `Capture.swift`：`screenshot(window?, region?)` 用 `/usr/sbin/screencapture -x [-l <windowID>] [-R x,y,w,h] <tmp>` 输出到 `~/.litebuddy/tmp/`，返回 `{path, width, height}`；`screenRecording` 用 `CGPreflightScreenCaptureAccess()`。
- `--check`：`{accessibility: AXIsProcessTrusted(), screenRecording: CGPreflightScreenCaptureAccess()}`。

**Step 3: smoke 脚本** — `scripts/helper-smoke.sh`：`ping`、`--check`、`listWindows`、`screenshot` 输出文件存在、`uiTree` 返回节点数 > 0。

**Step 4: daemon 侧封装与 MCP server**

- `tools/helper.ts`：`class HelperClient` 懒启动（路径 `LITEBUDDY_HELPER` 或仓库相对路径）、按 `id` 匹配响应、单请求超时 15s、崩溃自动重启一次；`call(method, params)`。
- `tools/authorize.ts`：`authorize(tool, input)` → POST `LITEBUDDY_DAEMON_URL/mcp/authorize`（带 token、provider、sessionId）→ 返回 `{allow, reason}`；不可达时 fail-closed 返回 deny。
- `tools/computer.ts`：`computerHandlers(helper)` 实现设计 §4.2 的 10 个工具（普通 JSON Schema 对象 + async handler，不依赖 SDK）：`computer_click` 若给 `elementId` 先解析中心点。
- `mcp-server.ts`（`litebuddy-mcp`）：手写精简 stdio MCP server（JSON-RPC 2.0；实现 `initialize`、`tools/list`、`tools/call`、`notifications/initialized`、`ping`）。每个 `tools/call` 先 `authorize`，拒绝则返回 `{isError:true, content:[{type:'text', text:'操作被 litebuddy 策略拒绝：'+reason}]}`；成功返回结果文本。用 `bun test` 的 `mcp-server.test.ts` 以 stdin/stdout 管线测试 `initialize` → `tools/list` → `tools/call`。
- 单测 `computer-tools.test.ts`：假 helper 验证 click 解析坐标、schema 校验、截图结果透传。

**Step 5: 端到端验证** — 重启 app 后在面板输入“打开备忘录，写一条今天待办：下午三点开会”。期望：常规操作无需确认，直接出现 `computer_ui_tree` / `computer_type` / `computer_screenshot` 步骤 → 备忘录中出现文字 → 右上角出现「任务完成」提醒；`~/.litebuddy/audit.jsonl` 有 allow 记录。再输入“打开系统设置”，期望弹出高风险确认卡片 + 右上角「需要确认」提醒，允许后继续、拒绝后跳过。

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
- `browser_snapshot`：对页面打 `data-lb-ref="eN"` 属性后输出精简可访问性树，返回文本 + 缩略图（JPEG base64）经 `POST LITEBUDDY_DAEMON_URL/live/frame` 推给 daemon 的 `live.frame`（节流 500ms）。
- 动作工具：`browser_click/type/press/scroll` 按 ref 定位执行；`browser_extract` 取 `innerText` 截断 8000 字；`browser_screenshot` 存图到 `~/.litebuddy/tmp/`；`browser_open` 导航并返回标题+url。
- 单测 `browser-tools.test.ts` 测 ref 解析、文本截断、snapshot 格式化（假 page 对象）；`scripts/browser-smoke.ts` 真实打开 `https://example.com` → snapshot → extract → 断言包含 “Example Domain”。

**Step 3: 端到端验证** — 面板输入“打开 example.com 并告诉我标题”，无确认弹窗，出现实时预览卡片和回答；再测“搜索 xxx 并整理成 3 条要点”（走 provider 自带搜索 + browser_*）。

**Step 4: Commit** — `git add daemon scripts && git commit -m "feat: browser use mcp tools with live frame preview"`

---

## Task 12: 多 Provider 接入（Claude / Codex / Gemini）+ Provider 切换

**Files:**
- Create: `daemon/src/providers/{claude.ts, codex.ts, gemini.ts}`
- Create: `daemon/src/providers/hook-configs.ts`（为各 provider 生成隔离 settings / MCP 配置 / hook 脚本）
- Create: `daemon/fixtures/{claude,codex,gemini}/*.jsonl`
- Modify: `daemon/src/providers/registry.ts`, `daemon/src/hooks.ts`, `daemon/src/mcp-config.ts`, `daemon/src/sessions.ts`
- Test: `daemon/test/providers.test.ts`（参数构建 + fixture 解析 + sessionId 提取 + hook 决策编码）

**Step 1: 录 fixture（每个 provider 至少 3 份：纯文本、工具调用、需要策略判定的调用）**

```bash
claude -p "读取 /tmp/lb-fixture.txt 并只回复其中内容" --output-format stream-json --verbose \
  --include-partial-messages --allowedTools Read > daemon/fixtures/claude/basic-tool.jsonl
codex exec --json --skip-git-repo-check "只回复 OK" > daemon/fixtures/codex/plain.jsonl
gemini -p "只回复 OK" --output-format stream-json > daemon/fixtures/gemini/plain.jsonl
```

（若某 CLI 未登录则跳过录制，fixture 按其公开输出格式手工构造并在测试中注明；不阻塞其他 provider。）

**Step 2: 实现 `claude.ts`**

- `detect()`：`Bun.which('claude')` + `--version`。
- `buildTurn`：`claude -p --output-format stream-json --input-format stream-json --verbose --include-partial-messages --permission-mode default --mcp-config <f> --settings <f> --append-system-prompt <s> [--model M] [--resume id | --session-id uuid]`；stdin 与 CodeBuddy 相同的 stream-json user message；可复用 CodeBuddy 的 `parseLine`（差异：Claude 的 `stream_event` 增量事件 `content_block_delta` → `text.delta`）。
- hook 配置：`--settings` 传入 `{hooks:{PreToolUse:[{matcher:"*",hooks:[{type:"command",command:"<hook.sh claude>",timeout:10}]}], PostToolUse:[...], PermissionRequest:[...]}}`；`encodeHookDecision` 兼容 Claude 的 `hookSpecificOutput.permissionDecision`（只为 allow/deny 两值）。

**Step 3: 实现 `codex.ts`**

- `buildTurn`：首轮 `codex exec --json --skip-git-repo-check -C <cwd> -c 'mcp_servers.litebuddy.command="<mcp>"' ...`；续轮 `codex exec --json ... resume <id>`；不传 `--dangerously-bypass-*`，sandbox/approval 设为保守档（`-c approval_policy="untrusted"` 等，按 `codex exec --help` 实测调整）；`CODEX_HOME` 指向隔离目录（脚本负责初始化该目录并保留必要登录态，参考 Orca 的 managed CODEX_HOME 做法）。
- `parseLine`：`thread.started` → sessionId；`item.started/item.updated/item.completed` → step.start/update（`command_execution`→shell、`file_change`→fs、`mcp_tool_call` 按工具名、`agent_message`→`text.done`、`reasoning`→think step）；`turn.completed` → `run.end`；`error`/`turn.failed` → error。
- `toolKind`：`command_execution→shell`、`file_change→fsWrite`、`mcp__litebuddy__*` 透传。
- hook 配置：写入隔离 `CODEX_HOME/config.toml` 的 hooks 配置（按实测的 codex hooks 语法）；只返回 allow/deny；若 codex headless 无法用 hook 拦截某类动作，依赖 sandbox 档位 + `/mcp/authorize`（MCP 工具）保证安全，并在 `capabilities.hooks` 标注。

**Step 4: 实现 `gemini.ts`**

- `detect()` + `buildTurn`：`gemini -p --output-format stream-json --approval-mode default --mcp-config <f>`（隔离 `GEMINI_CONFIG_DIR` 或用等价配置注入 hooks）；resume `-r <id>`。
- `parseLine`：`init`→sessionId；`message`（`delta:true`→`text.delta`，完整→`text.done`）；`tool_call`/`tool_result`→step start/update；`result`→`run.end`。
- `toolKind`：`run_shell_command→shell`、`write_file/replace→fsWrite`、`web_fetch→web`、`mcp__litebuddy__*` 透传。
- `encodeHookDecision` 按 Gemini hooks 的允许/阻止字段返回。

**Step 5: `hook-configs.ts` 与接线**

- 生成 `~/.litebuddy/agent-hooks/<provider>-hook.sh`（POSIX sh：读 stdin → `curl -sS --max-time 10 -X POST "$LITEBUDDY_HOOK_URL/hook/<provider>" -H "X-LB-Token: $LITEBUDDY_TOKEN" --data-binary @-` → 原样输出 JSON；curl 不可用或端点不可达时输出保守 allow 或 deny 由该 provider 的 `encodeHookDecision` 决定，记 stderr）。
- 每个会话在 `~/.litebuddy/agent-hooks/<provider>-<sessionId>/` 下生成隔离配置（settings/mcp/config），会话结束清理。
- `hooks.ts` 增加 provider 分支：按 `provider.hookSpec()` 把 payload 归一成 `{event, tool, input, sessionId, cwd}`，判定后用 `provider.encodeHookDecision` 编码；`PostToolUse` 更新 step。
- `sessions.ts`：`send` 的 `provider` 缺省取 `config.defaultProvider`；`sessions` 表按 provider 保存 `nativeSessionId`；`session.list` 返回 provider；`providers.list` 并发 `detect()` 并缓存 60s。
- `providers.test.ts`：三个 provider 的 `buildTurn` 参数断言、fixture 解析断言（各至少验证 sessionId、tool step、text、run.end）、`toolKind` 映射断言、`encodeHookDecision` 形状断言。

**Step 6: 端到端验证** — 在面板顶栏依次切到 `claude`、`codex`、`gemini` 各发一轮“读 /tmp/lb-test.txt 并回复内容”，期望：均能流式回复、**全程无确认弹窗**，并在右上角出现「任务完成」提醒；再各发一句“执行 sudo ls”验证被静默拒绝且模型能读到拒绝原因；各发一句“执行 rm -rf /tmp/lb-test-dir”验证弹出 litebuddy 高风险确认卡片与右上角提醒，且在对话卡片 / 右上角提醒任一处点允许或拒绝都生效；`~/.litebuddy/audit.jsonl` 里分别有各 provider 的 allow、hard-rule deny 与 high-risk-user 记录；`computer_*` 在任一 provider 下均可正常调用。未登录/未安装的 provider 在列表中置灰并显示引导。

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
- 顶部系统权限横幅：从 Rust 命令 `check_permissions` 拿 `{accessibility, screenRecording}`，为 false 时显示可关闭横幅，点击 `openPrivacySettings(kind)` 打开系统设置对应锚点（这是 macOS 系统授权，不是 litebuddy 权限模型）。
- **macOS 系统通知**：接入 `tauri-plugin-notification`（capabilities 加 `notification:default`）；启动时询问/检查通知权限；前端在面板隐藏时通过插件发系统通知；Rust 监听通知点击事件 → 显示并聚焦窗口 → `emit("notification-clicked", payload)` 供前端定位会话/确认卡片。`tauri.conf.json` 的 bundle identifier 固定（通知权限按 identifier 记住）。
- 托盘菜单增加「开机自启」（`tauri-plugin-autostart`）与 `Alt+Space` 提示。
- `README.md`：安装、首次系统授权（辅助功能/屏幕录制/通知）、支持的 provider 与接入新 provider 的门槛、快捷键、`~/.litebuddy` 目录说明、高风险确认与右上角提醒说明、开发/构建命令、fixture 录制方法。

**Step 3: 打包**

```bash
bun run scripts/build.sh
```

Expected: 生成 `app/src-tauri/target/release/bundle/dmg/litebuddy_*.dmg` 与 `.app`；双击安装后冷启动：

- `⌥Space` 唤起悬浮面板，展开/收起正常，托盘与 Dock 行为符合预期；界面没有权限设置入口，也没有权限开关；
- 分别用 `codebuddy` 与至少一个其他 provider 完成“你好”对话与“打开备忘录写一条待办”“搜索并总结一份资料”两个验收场景，完成后右上角出现「任务完成」提醒；
- 高风险操作（如让智能体删除 `~/Downloads` 下的文件）弹出确认卡片与右上角「需要确认」提醒；面板隐藏时提醒仍显示在屏幕右上角并同时发系统通知，点击提醒可唤起面板并定位；允许/拒绝两条路径均正确；
- 上传的文件出现在 `~/.litebuddy/uploads/<sessionId>/`，生成产物在 `~/.litebuddy/outputs/<sessionId>/`，审计记录完整；
- 重启后历史会话可恢复（含 provider 与原生 session 恢复）；外观菜单默认「跟随系统」，切换浅色/深色即时生效且重启后保持，切换系统外观时跟随模式自动同步；
- 未授权辅助功能时，电脑控制工具返回可读错误并出现系统授权横幅。

**Step 4: 最终提交** — `git add -A && git commit -m "feat: packaging, onboarding and acceptance polish for litebuddy"`

---

## 风险与回退速查

| 风险 | 验证时机 | 回退 |
| --- | --- | --- |
| Codex / Gemini headless 的自动放行 hook 覆盖不全，出现 CLI 自身确认提示 | Task 12 Step 3/4 | 用 `--approval-mode`/sandbox 配置组合 + `codex app-server` / ACP 原生自动批准；`capabilities.hooks` 标注降级；`/mcp/authorize` 始终兜底 MCP 工具 |
| Gemini / Claude 隔离配置注入方式随版本变化 | Task 12 Step 2/4 | 临时用 `HOME` 级隔离目录 + 复制必要登录配置（参考 Orca managed profile）；或仅用 CLI 自带 settings 并明确提示会写入 hook 配置 |
| 各家 CLI 输出 JSON 结构升级漂移 | Task 4/12 的 fixture 测试 | 宽容解析 + 未知事件降级为原始文本；`parseLine` 的解析失败不影响进程退出与其他步骤 |
| hook 端点被防火墙/隔离阻止或超时 | Task 5 Step 2 / Task 12 Step 5 | hook 脚本改用临时文件 + 轮询（Orca 的 spool 方案）作为回退通道 |
| Tauri transparent 窗口在 macOS 上失焦/全屏空间行为异常 | Task 6 Step 4 | 改 `alwaysOnTop + visibleOnAllWorkspaces` 组合，必要时退回 `NSPanel`（`tauri-nspanel`） |
| Swift helper 辅助功能授权在开发期指向终端、打包后指向 App | Task 10 Step 5 / Task 13 Step 3 | 打包时以 `litebuddy.app` 内嵌 helper 运行并重新授权 |
| Playwright Chromium 体积/首次下载慢 | Task 11 Step 1 | 首版用系统 Chrome `channel:'chrome'`，省下载与体积 |
| 多轮 resume 在各 CLI 行为不一致 | Task 5 / Task 12 Step 6 | 以 `nativeSessionId` 为准；resume 失败时自动开新会话并在 UI 提示 |
| 隐式放行导致误操作外部文件 | Task 3 / Task 12 Step 6 | 外部写入/删除与系统级命令归为高风险 `confirm`，必须用户允许；硬规则拒绝列表在 `policy.ts` 集中维护；`config.json` 预留 `policy.extraDeny`（不对用户暴露 UI）；审计日志可回溯 |
| 高风险确认时 CLI 进程/hook 长时间挂起 | Task 5 Step 4 | hook 脚本 `--max-time 600` 与 daemon 侧 10 分钟超时对齐；超时自动拒绝并通知；`run.cancel` 立即清理挂起项 |
| macOS 系统通知未授权/被勿扰拦截、通知点击无法定位 | Task 13 Step 2 | 应用内右上角 toast 始终兜底；通知点击 payload 带 `sessionId`/`approvalId`，未点击时 toast 仍可定位 |

## 增量任务（2026-12-23，已完成）

- **长期记忆**：`daemon/src/memory.ts`（`MemoryStore`：SOUL.md/MEMORY.md 解析与原子写、分类、去重、60 条上限、id、prompt 上下文）、`system-prompt.ts`（基础提示 + 记忆规则 + 注入）、MCP `memory_propose` 与 daemon `/memory/propose` 经 `ApprovalQueue(kind:'memory')` 用户确认、`memory.*` WS 协议、`PolicyGuard` 禁止直接改写记忆文件、`test/memory.test.ts` 覆盖存储/确认/拒绝/更新/忘记/SOUL/策略。
- **前端记忆面板**：顶栏脑图标 + 条数角标，弹出面板按类别列出记忆、删除、手动添加、编辑 SOUL；记忆确认卡片/提醒使用「同意写入 / 忽略」文案；e2e 覆盖面板增删与对话同意/忽略。
- **会话管理**：`session.delete_all` 协议与 `SessionStore.deleteAll()`；侧栏单项 `×` 删除、`清空` 二次确认；当前会话被删后回到欢迎页；e2e 覆盖。
- **轻量唤起与关闭**：Rust `WindowMode` + `apply_window_mode`（launcher `720×76` 置顶居中 / panel `680×760` / expanded `1040×720`）、`set_window_mode/get_window_mode/hide_window` 命令、快捷键打开改走 launcher、托盘直接 panel、`window-mode` 事件；前端 `launcher.js` 单输入条（截屏/文件/展开/关闭）、顶栏 `×`、`Esc`/`⌘W` 隐藏；e2e 覆盖 launcher 回车展开、关闭按钮。
- **文档**：README、设计文档 §12 同步更新。

## 增量任务（记忆模型修正：决策记录 + 每晚 03:00 Dream）

- `daemon/src/decisions.ts`：`DecisionLog`（append-only JSONL、字段校验、单调 ts、pending 水位）。
- `daemon/src/dream.ts`：`runDream`（按 topic 合并、固定 id 更新、一次性审批跳过、容量满跳过、DREAM.md、dream-state.json）、`memoryStateFor`、`DreamRunner`（本地 03:00 调度 + 启动补跑）、`msUntilNextDream`。
- `MemoryStore.upsertByTopic` 稳定 topic id；默认 SOUL 改为决策+Dream 方法论，并自动迁移旧默认 SOUL；`system-prompt.ts` 更新为 `decision_record` 工作流。
- MCP：新增 `decision_record` 工具与 daemon `/decision/record`；`memory_propose` 移除 `add`；WS 移除 `memory.add`；审批 `onUserDecision` 写入决策日志。
- 前端：记忆面板移除手动添加，增加 Dream 状态行与待沉淀计数；提示文案同步。
- 测试与文档同步（README、设计 §12.4、本计划）。

## 增量任务（Agent/模型选择 + TCC 稳定签名）

- daemon：`refreshProviders` 并行检测、排序、后台广播且不阻塞 WS 启动；`readVersion` 超时 2s；各 provider 返回 `models`；`config.set` 支持 `providers` 并清理空条目；`config.test` 覆盖。
- 前端：`providers.js` 两步选择（Agent → 模型，含「默认（跟随 Agent 设置）」）；启动自动选择第一个就绪 Agent；按 Agent 持久化模型并在 `chat.send` 携带；chip 显示 `agent · 默认/model`；e2e 覆盖自动选中、切 Agent、选模型与选回默认。
- 签名/TCC：build.sh 嵌入稳定 designated requirement（identifier `com.litebuddy.app`）并自行生成 dmg；验证 `codesign -d -r-` 为 identifier-only、`codesign --verify --deep --strict` 通过；横幅提示补充移除旧条目。

## 增量任务（截屏 / 添加文件快捷键）

- Rust：`HotkeyState` 改为多动作映射，新增默认截屏 `Alt+Shift+S`、文件 `Alt+Shift+F` 与 fallback；`get_hotkeys` / `set_hotkey(action, shortcut)` / `reset_hotkeys`；handler 按动作分别触发 `toggle_launcher`、`shortcut:screenshot`、`show_window + shortcut:file`。
- 配置/协议：`Config` 与 `config.set` 支持 `screenshotHotkey` / `fileHotkey`，config.ts 默认值与保存校验。
- 前端：hotkey.js 支持三行录制/冲突错误/恢复默认；`captureScreen` 支持从 launcher 切回面板、加入附件并聚焦；`pickFiles` 完成后聚焦；监听 `shortcut:screenshot` / `shortcut:file`；按钮 title 与 composer 提示同步显示快捷键；e2e 更新。

## 增量任务（新建会话 / 会话列表快捷键）

- Rust：新增默认全局快捷键 `Alt+Shift+N`（新建会话）与 `Alt+Shift+L`（会话列表）及 fallback；`HotkeyState` 支持五动作；`toggle_sessions_window`；handler 分发 `shortcut:new-chat` 与会话列表切换；`reset_hotkeys`/`init_hotkeys` 同步。
- 配置：`Config` / `config.set` / `config.ts` 增加 `newChatHotkey`、`sessionsHotkey`（默认 `Alt+Shift+N` / `Alt+Shift+L`）。
- 前端：快捷键菜单五行；`hotkey.js` 支持新动作、title 与 composer 提示同步；`app.js` 本地 `⌘N` / `⌘L`、`shortcut:new-chat` 监听、`handleNewChatShortcut` / `toggleSessionsShortcut`。
- 测试：e2e 覆盖默认快捷键显示、录制/恢复默认与 `⌘N`/`⌘L`；daemon 单测 102 pass。

## 增量任务（系统通知与点击回跳）

- daemon：`notify` 增加 `taskTitle`（sessions/approvals）；`session.resume` 回复 `session.messages` 历史消息；`ServerMsg` 扩展。
- Rust：`notify_system` 改为结构化 payload（title/body/kind/sessionId/approvalId）并通过 `NotificationBuilder::extra` 附带上下文；setup 注册 `on_action`，点击后聚焦窗口（`focus_main_window`）并 emit `notification-clicked`。
- 前端：`notifications.js` 计算 ≤20 字「任务标题 · 状态」简介并始终调用系统通知；`app.js` 处理 `notification-clicked`、历史渲染 `renderHistory`、审批卡片重挂、侧栏点击加载历史；样式补充 `.pending-approvals`。
- 测试：e2e 新增系统通知与点击回跳场景；daemon 102 pass。

## 增量任务（对话产物卡片）

- daemon：新增 `artifacts.ts` 收集器；`sessions.ts` 写入实际会话目录提示并在任务结束广播 `artifacts`；`main.ts` 的 `session.resume` 附带历史产物；协议新增 `Artifact` / `artifacts` / `session.messages.artifacts`。
- Rust：`open_artifact`、`download_artifact` 命令与 `dialog:allow-save` 能力。
- 前端：`render.js` 产物卡片组件、`app.js` 打开/下载处理与 `artifacts` 事件/历史渲染；样式新增 `.artifact-card` / `.artifacts`。
- 测试：daemon 105 pass；e2e 覆盖产物卡片与历史恢复。
