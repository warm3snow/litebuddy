import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const ROOT = new URL('..', import.meta.url).pathname;

function startProc(args) {
  const child = spawn('bun', ['run', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'] });
  return child;
}

function waitForLine(child, prefix, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${prefix}`)), timeoutMs);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.startsWith(prefix)) {
          clearTimeout(timer);
          resolve(line.slice(prefix.length));
        }
      }
    });
    child.on('error', reject);
  });
}

function assert(cond, message) {
  if (!cond) throw new Error('ASSERT FAILED: ' + message);
}

const devServer = startProc(['scripts/dev-server.ts']);
const mock = startProc(['scripts/mock-daemon.ts']);
const cleanup = () => {
  try {
    devServer.kill('SIGTERM');
  } catch {}
  try {
    mock.kill('SIGTERM');
  } catch {}
};
process.on('exit', cleanup);

const mockWs = await waitForLine(mock, 'MOCK_WS=');
await waitForLine(devServer, 'dev server');

const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const launchOptions = existsSync(chromePath) ? { executablePath: chromePath } : { channel: 'chrome' };
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, colorScheme: 'light', deviceScaleFactor: 1 });
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));

const url = `http://127.0.0.1:1420/?ws=${encodeURIComponent(mockWs)}`;
await page.goto(url);
await page.waitForSelector('.empty-state');
assert((await page.getAttribute('html', 'data-theme')) === 'light', 'default system theme resolves to light');

// 常规任务：完成提醒 + 实时预览 + 步骤
await page.fill('#input', '帮我打开备忘录新建待办');
await page.click('#sendBtn');
await page.evaluate(() => document.getElementById('stage').classList.add('hidden'));
await page.waitForSelector('.toast.done');
assert(await page.locator('.toast.done').first().isVisible(), 'done toast visible while panel hidden');
await page.evaluate(() => document.getElementById('stage').classList.remove('hidden'));
await page.waitForFunction(() => document.querySelector('.answer')?.textContent?.includes('已按你的要求处理完成'));
await page.waitForSelector('.live img');
assert((await page.locator('.step.done').count()) >= 2, 'two steps done');

// 高风险任务：拒绝（通过右上角提醒）
await page.fill('#input', '删除下载目录里的旧安装包');
await page.click('#sendBtn');
await page.waitForSelector('.perm');
await page.waitForSelector('.toast.approve');
await page.click('.toast.approve [data-a="1"]');
await page.waitForSelector('.perm-resolved.deny');
await page.waitForSelector('.step.denied');
await page.waitForSelector('.toast.approve', { state: 'detached' });

// 高风险任务：允许（通过对话卡片）
await page.fill('#input', '再删除一次旧安装包');
await page.click('#sendBtn');
await page.waitForSelector('.perm');
await page.click('.perm [data-act="allow"]');
await page.waitForSelector('.perm-resolved:not(.deny)');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('已删除')));

// 浏览器回退的文件选择：加入附件队列并在消息里展示
await page.setInputFiles('#fileInput', { name: '示例.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
await page.waitForSelector('#attQueue .att');
assert((await page.locator('#attQueue .att').innerText()).includes('示例.txt'), 'attachment queued');
await page.click('#attQueue .att .x');
assert((await page.locator('#attQueue .att').count()) === 0, 'attachment removed');

// 不存在权限设置入口
assert((await page.locator('.perm-drawer').count()) === 0, 'no permission drawer');
assert((await page.locator('text=权限管理').count()) === 0, 'no permission settings entry');

// 外观设置：选深色 -> 刷新保持 -> 选浅色 -> 选回跟随系统
await page.click('#appearanceBtn');
await page.click('.ap-item[data-mode="dark"]');
assert((await page.getAttribute('html', 'data-theme')) === 'dark', 'appearance dark applied');
await page.reload();
await page.waitForSelector('.empty-state');
await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
assert((await page.getAttribute('html', 'data-theme')) === 'dark', 'appearance dark persists after reload');
await page.click('#appearanceBtn');
await page.click('.ap-item[data-mode="light"]');
assert((await page.getAttribute('html', 'data-theme')) === 'light', 'appearance light applied');
await page.click('#appearanceBtn');
await page.click('.ap-item[data-mode="system"]');
assert((await page.getAttribute('html', 'data-theme')) === 'light', 'system mode follows light OS');

// 快捷键设置：默认 面板 ⌥⇧Space / 截屏 ⌥⇧S / 文件 ⌥⇧F；录制 Shift+L 给出风险提示；录制截屏快捷键；恢复默认；Esc 关闭菜单
await page.click('#hotkeyBtn');
await page.waitForSelector('#hotkeyPop.open');
assert((await page.locator('#hotkeyLabel').innerText()) === '⌥⇧Space', 'default hotkey shown');
assert((await page.locator('#hotkeyScreenshotLabel').innerText()) === '⌥⇧S', 'default screenshot hotkey shown');
assert((await page.locator('#hotkeyFileLabel').innerText()) === '⌥⇧F', 'default file hotkey shown');
assert((await page.locator('#hotkeyNewChatLabel').innerText()) === '⌥⇧N', 'default new chat hotkey shown');
assert((await page.locator('#hotkeySessionsLabel').innerText()) === '⌥⇧L', 'default sessions hotkey shown');
assert((await page.getAttribute('#btnShot', 'title')).includes('⌥⇧S'), 'screenshot button title shows shortcut');
assert((await page.getAttribute('#btnFile', 'title')).includes('⌥⇧F'), 'file button title shows shortcut');
assert((await page.getAttribute('#expandBtn', 'title')).includes('⌥⇧L'), 'session list button title shows shortcut');
await page.click('#hotkeyRecord');
await page.keyboard.press('Shift+L');
await page.waitForFunction(() => document.getElementById('hotkeyLabel')?.textContent === '⇧L');
assert((await page.locator('#hotkeyHint').innerText()).includes('注意'), 'risky shift+letter hint shown');
await page.click('.hk-rec-btn[data-action="screenshot"]');
await page.keyboard.press('Meta+Shift+9');
await page.waitForFunction(() => document.getElementById('hotkeyScreenshotLabel')?.textContent === '⇧⌘9');
await page.click('#hotkeyReset');
await page.waitForFunction(() => document.getElementById('hotkeyLabel')?.textContent === '⌥⇧Space');
await page.waitForFunction(() => document.getElementById('hotkeyScreenshotLabel')?.textContent === '⌥⇧S');
await page.waitForFunction(() => document.getElementById('hotkeyFileLabel')?.textContent === '⌥⇧F');
await page.waitForFunction(() => document.getElementById('hotkeyNewChatLabel')?.textContent === '⌥⇧N');
await page.waitForFunction(() => document.getElementById('hotkeySessionsLabel')?.textContent === '⌥⇧L');
await page.keyboard.press('Escape');
assert((await page.locator('#hotkeyPop.open').count()) === 0, 'Esc closes hotkey popover');

// 窗口内任务快捷键：⌘N 新建会话、⌘L 展示/收起会话列表
await page.keyboard.press('Meta+l');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
assert(await page.locator('.sidebar').isVisible(), 'Cmd+L expands window and shows session list');
await page.keyboard.press('Meta+l');
await page.waitForFunction(() => document.body.dataset.mode === 'panel');
assert(await page.locator('.sidebar').isHidden(), 'Cmd+L collapses session list');
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
assert((await page.locator('.empty-state').count()) === 1, 'Cmd+N starts a new conversation');

// Agent / 模型选择：启动后自动检测并默认选中排序第一个；选 Agent 后可进一步选模型（含默认项）
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent?.includes('codebuddy'));
assert((await page.locator('#providerChipLabel').innerText()) === 'codebuddy · 默认', 'first ready agent auto-selected on startup');
await page.click('#providerChip');
await page.waitForSelector('#providerPop.open .pv-item');
const text = await page.locator('#providerPop').innerText();
assert(text.includes('Claude Code'), 'provider list shows Claude Code');
await page.click('#providerPop .pv-item[data-id="claude"]');
await page.waitForSelector('#providerPop.open .pv-model');
assert((await page.locator('#providerChipLabel').innerText()) === 'claude · 默认', 'provider chip updates after agent selection');
assert((await page.locator('.empty-state').count()) === 1, 'switching provider starts new chat');
assert((await page.locator('#providerPop').innerText()).includes('默认（跟随 Agent 设置）'), 'model list has default option');
await page.click('#providerPop .pv-model[data-model="sonnet"]');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · sonnet');
assert((await page.locator('#providerPop.open').count()) === 0, 'model selection closes popover');
// 再选回默认模型
await page.click('#providerChip');
await page.click('#providerPop .pv-item[data-id="claude"]');
await page.waitForSelector('#providerPop.open .pv-model');
await page.click('#providerPop .pv-model[data-model=""]');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · 默认');

// 长期记忆：面板不提供手动添加；对话决策 → 每晚 03:00 Dream 沉淀 → 面板查看/删除
await page.click('#memoryBtn');
await page.waitForSelector('#memoryPop.open');
assert((await page.locator('#memoryText').count()) === 0, 'memory panel has no manual add input');
assert((await page.locator('.mp-add').count()) === 0, 'memory panel has no manual add form');
assert((await page.locator('#memoryStatus').innerText()).includes('03:00'), 'memory status explains nightly dream');
await page.screenshot({ path: '/tmp/lb-e2e-memory.png' });
await page.click('#memoryClose');
assert((await page.locator('#memoryPop.open').count()) === 0, 'memory popover closes');

await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
await page.click('#newChat');
await page.fill('#input', '周报用分段文字，不用表格，就这样决定');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('Dream 会沉淀')));
await page.click('#memoryBtn');
await page.waitForFunction(() => document.getElementById('memoryStatus')?.textContent?.includes('待沉淀 1 条决策'));
await page.click('#memoryClose');

// 模拟每晚 03:00 的 Dream 沉淀
await page.fill('#input', 'dream 沉淀记忆');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('Dream 完成')));
await page.waitForFunction(() => document.getElementById('memoryCount')?.textContent === '1');
await page.click('#memoryBtn');
await page.waitForSelector('.mp-item:has-text("周报用分段文字")');
assert((await page.locator('#memoryStatus').innerText()).includes('新增 1'), 'dream summary shown in memory panel');
await page.screenshot({ path: '/tmp/lb-e2e-memory.png' });
await page.click('.mp-item:has-text("周报用分段文字") .mp-del');
await page.waitForFunction(() => document.getElementById('memoryCount')?.textContent === '0');
await page.click('#memoryClose');

// 会话删除：单个删除与全量删除
await page.click('#newChat');
await page.fill('#input', '会话一');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).length >= 1);
await page.click('#newChat');
await page.fill('#input', '会话二');
await page.click('#sendBtn');
await page.waitForFunction(() => document.getElementById('sessionList')?.textContent?.includes('会话二'));
await page.waitForFunction(() => document.querySelectorAll('#sessionList .session').length >= 2);
const beforeSessions = await page.locator('#sessionList .session').count();
await page.locator('#sessionList .session .s-del').first().click();
await page.waitForFunction((n) => document.querySelectorAll('#sessionList .session').length === n - 1, beforeSessions);
assert((await page.locator('#sessionList .session').count()) === beforeSessions - 1, 'single session deleted');

await page.click('#clearSessions');
assert((await page.locator('#clearSessions').innerText()) === '确认清空？', 'clear requires inline second click');
await page.click('#clearSessions');
await page.waitForFunction(() => document.querySelectorAll('#sessionList .session').length === 0);
assert((await page.locator('#sessionList').innerText()).includes('暂无会话'), 'all sessions cleared');

// 快捷键打开的紧凑单输入框（launcher）：回车后展开为完整面板并发送；支持关闭
const launcherPage = await context.newPage();
launcherPage.on('pageerror', (e) => pageErrors.push(e.message));
await launcherPage.goto(`${url}&mode=launcher`);
await launcherPage.waitForSelector('#launcher');
assert(await launcherPage.locator('#launcher').isVisible(), 'launcher visible in launcher mode');
assert((await launcherPage.locator('#launcherInput').count()) === 1, 'launcher has a single input');
assert(await launcherPage.locator('#panel').isHidden(), 'full panel hidden in launcher mode');
await launcherPage.screenshot({ path: '/tmp/lb-e2e-launcher.png' });
await launcherPage.fill('#launcherInput', '快捷输入测试任务');
await launcherPage.press('#launcherInput', 'Enter');
await launcherPage.waitForFunction(() => document.body.dataset.mode === 'panel');
await launcherPage.waitForSelector('.msg.user');
assert((await launcherPage.locator('.msg.user').innerText()).includes('快捷输入测试任务'), 'launcher send switches to panel and sends');
await launcherPage.waitForSelector('.run-ok');
await launcherPage.waitForSelector('#closeBtn');
await launcherPage.click('#closeBtn');
assert(await launcherPage.evaluate(() => document.getElementById('stage').classList.contains('hidden')), 'close button hides window');
await launcherPage.close();

// 系统权限横幅：授权完成后自动消失（无需刷新页面）
const permCtx = await browser.newContext({ viewport: { width: 900, height: 700 }, colorScheme: 'light' });
await permCtx.addInitScript(() => {
  window.__permState = { accessibility: false, screenRecording: false };
  window.__permCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        window.__permCalls.push({ cmd, args });
        if (cmd === 'check_permissions') return { ...window.__permState };
        if (cmd === 'open_privacy_settings') {
          window.__permState.accessibility = true;
          window.__permState.screenRecording = true;
          return null;
        }
        return null;
      },
    },
  };
});
const permPage = await permCtx.newPage();
permPage.on('pageerror', (e) => pageErrors.push(e.message));
await permPage.goto(url);
await permPage.waitForSelector('#sysBanner');
assert((await permPage.locator('#sysBanner').innerText()).includes('辅助功能'), 'permission banner lists accessibility');
await permPage.click('#sysBanner .sb-link[data-kind="accessibility"]');
await permPage.waitForSelector('#sysBanner', { state: 'detached', timeout: 6000 });
assert(
  await permPage.evaluate(() => window.__permCalls.some((c) => c.cmd === 'open_privacy_settings' && c.args?.kind === 'accessibility')),
  'clicking permission link opens settings'
);
await permCtx.close();

// 系统通知：任务完成 / 需要审批发送系统通知（≤20 字标题+状态），点击通知回到相关会话
const notifyCtx = await browser.newContext({ viewport: { width: 900, height: 700 }, colorScheme: 'light' });
await notifyCtx.addInitScript(() => {
  const listeners = new Map();
  window.__notifyPayloads = [];
  window.__tauriCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        window.__tauriCalls.push({ cmd, args });
        if (cmd === 'download_artifact') return '/tmp/季度报告.md';
        if (cmd === 'check_permissions') return { accessibility: true, screenRecording: true };
        if (cmd === 'get_hotkeys') {
          return {
            toggle: 'Alt+Shift+Space',
            screenshot: 'Alt+Shift+S',
            file: 'Alt+Shift+F',
            newChat: 'Alt+Shift+N',
            sessions: 'Alt+Shift+L',
          };
        }
        if (cmd === 'notify_system') {
          window.__notifyPayloads.push(args?.payload);
          return null;
        }
        return null;
      },
    },
    event: {
      listen: async (name, cb) => {
        const arr = listeners.get(name) || [];
        arr.push(cb);
        listeners.set(name, arr);
        return () => {};
      },
    },
  };
  window.__fireEvent = (name, payload) => {
    for (const cb of listeners.get(name) || []) cb({ payload });
  };
});
const notifyPage = await notifyCtx.newPage();
notifyPage.on('pageerror', (e) => pageErrors.push(e.message));
await notifyPage.goto(url);
await notifyPage.waitForSelector('.empty-state');

// 完成通知：任务标题 + 状态，≤20 字
await notifyPage.fill('#input', '通知测试会话');
await notifyPage.click('#sendBtn');
await notifyPage.waitForSelector('.answer');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'done'));
const donePayload = await notifyPage.evaluate(() => window.__notifyPayloads.find((p) => p.kind === 'done'));
assert(donePayload.title === '通知测试会话 · 已完成', 'done system notification summary');
assert([...donePayload.title].length <= 20, 'done summary within 20 chars');
const firstSid = donePayload.sessionId;
assert(Boolean(firstSid), 'done notification carries sessionId');

// 新建会话后点击完成通知 → 回到原会话并展示历史消息
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.evaluate((sid) => window.__fireEvent('notification-clicked', { kind: 'done', sessionId: sid }), firstSid);
await notifyPage.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('通知测试会话'));
await notifyPage.waitForFunction((sid) => document.querySelector('#sessionList .session.active')?.dataset.id === sid, firstSid);

// 审批通知：发送系统通知，切走后点击通知回到会话并恢复确认卡片
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.fill('#input', '删除下载目录里的旧安装包');
await notifyPage.click('#sendBtn');
await notifyPage.waitForSelector('.perm');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'approval'));
const approvalPayload = await notifyPage.evaluate(() => window.__notifyPayloads.find((p) => p.kind === 'approval'));
assert(approvalPayload.title === '执行终端命令 · 需确认', 'approval system notification summary');
assert([...approvalPayload.title].length <= 20, 'approval summary within 20 chars');
const approvalSession = approvalPayload.sessionId;
const approvalId = approvalPayload.approvalId;
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.evaluate(
  ({ sid, aid }) => window.__fireEvent('notification-clicked', { kind: 'approval', sessionId: sid, approvalId: aid }),
  { sid: approvalSession, aid: approvalId }
);
await notifyPage.waitForFunction((sid) => document.querySelector('#sessionList .session.active')?.dataset.id === sid, approvalSession);
await notifyPage.waitForSelector('.perm');
assert(await notifyPage.locator('.perm').isVisible(), 'approval card restored after notification click');
await notifyPage.click('.perm [data-act="deny"]');
await notifyPage.waitForSelector('.perm-resolved.deny');

// 对话产物：直接显示可打开/下载的卡片（实时 + 历史）
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.fill('#input', '生成报告文件');
await notifyPage.click('#sendBtn');
await notifyPage.waitForSelector('.artifact-card');
assert((await notifyPage.locator('.artifact-card').count()) === 2, 'artifact cards rendered');
assert((await notifyPage.locator('.artifact-card').first().innerText()).includes('季度报告.md'), 'artifact card shows file name');
await notifyPage.click('.artifact-card .art-open');
await notifyPage.waitForFunction(() => window.__tauriCalls.some((c) => c.cmd === 'open_artifact'));
const openCall = await notifyPage.evaluate(() => window.__tauriCalls.find((c) => c.cmd === 'open_artifact'));
assert(openCall.args.path.includes('季度报告.md'), 'open artifact passes file path');
await notifyPage.click('.artifact-card .art-download');
await notifyPage.waitForFunction(() => window.__tauriCalls.some((c) => c.cmd === 'download_artifact'));
const dlCall = await notifyPage.evaluate(() => window.__tauriCalls.find((c) => c.cmd === 'download_artifact'));
assert(dlCall.args.path.includes('季度报告.md') && dlCall.args.name === '季度报告.md', 'download artifact passes path and name');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'done' && p.title.includes('生成报告文件')));
const reportSid = await notifyPage.evaluate(() => {
  const list = window.__notifyPayloads.filter((p) => p.kind === 'done' && p.title.includes('生成报告文件'));
  return list[list.length - 1]?.sessionId;
});
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.evaluate((sid) => window.__fireEvent('notification-clicked', { kind: 'done', sessionId: sid }), reportSid);
await notifyPage.waitForSelector('.artifact-card');
assert((await notifyPage.locator('.artifact-card').count()) === 2, 'artifacts restored when reopening session');
await notifyCtx.close();

// 深色系统 context 下默认解析为 dark
const darkCtx = await browser.newContext({ viewport: { width: 900, height: 700 }, colorScheme: 'dark' });
const darkPage = await darkCtx.newPage();
await darkPage.goto(url);
await darkPage.waitForSelector('.empty-state');
// mock 配置已被改回 system
await darkPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
assert((await darkPage.getAttribute('html', 'data-theme')) === 'dark', 'system mode follows dark OS');
await darkCtx.close();

await page.screenshot({ path: '/tmp/lb-e2e-final.png' });
assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join('; '));

console.log('E2E PASSED');
await browser.close();
cleanup();
process.exit(0);
