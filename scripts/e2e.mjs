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
assert((await page.getAttribute('#starLink', 'href')) === 'https://github.com/warm3snow/litebuddy', 'GitHub star link points to repo');
assert(await page.locator('#starLink').isVisible(), 'GitHub star hint visible in composer');
assert((await page.getAttribute('#xLink', 'href')) === 'https://x.com/warm2snow', 'X link points to profile');
assert(await page.locator('#xLink').isVisible(), 'X hint visible in composer');
await page.screenshot({ path: '/tmp/lb-e2e-welcome.png' });
await page.click('.starter');
assert((await page.inputValue('#input')).includes('Open Notes'), 'starter prompt fills input without sending');
assert((await page.locator('.msg.user').count()) === 0, 'starter prompt does not send automatically');
await page.fill('#input', '');

// Normal task: completion toast + live preview + steps
await page.fill('#input', 'Open Notes and create a todo');
await page.click('#sendBtn');
await page.evaluate(() => document.getElementById('stage').classList.add('hidden'));
await page.waitForSelector('.toast.done');
assert(await page.locator('.toast.done').first().isVisible(), 'done toast visible while panel hidden');
await page.evaluate(() => document.getElementById('stage').classList.remove('hidden'));
await page.waitForFunction(() => document.querySelector('.answer')?.textContent?.includes('Done as requested'));
await page.waitForSelector('.live img');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
assert(await page.locator('.run .steps').first().isHidden(), 'trace collapses automatically after completion');
assert((await page.locator('.step.done').count()) >= 2, 'two steps done');
await page.waitForFunction(() =>
  Array.from(document.querySelectorAll('.step.done .step-dur')).every((el) => /·\s*\d/.test(el.textContent || ''))
);
await page.locator('.run-head').first().click();
assert(await page.locator('.run .steps').first().isVisible(), 'trace expands on header click');
const liveDur = await page.locator('.step.done .step-dur').first().innerText();
assert(/·\s*\d/.test(liveDur), 'step shows elapsed time');
await page.locator('.step.done').first().click();
assert(await page.locator('.step.done.open .step-detail').first().isVisible(), 'process expands to details');
await page.locator('.run-head').first().click();
assert(await page.locator('.run .steps').first().isHidden(), 'trace collapses on header click');

// High-risk task: deny (single in-chat confirmation card, no duplicate top-right toast)
await page.fill('#input', 'Delete the old installer in Downloads');
await page.click('#sendBtn');
await page.waitForSelector('.perm');
assert((await page.locator('.toast.approve').count()) === 0, 'no duplicate top-right approval toast');
await page.click('.perm [data-act="deny"]');
await page.waitForSelector('.perm-resolved.deny');
await page.waitForSelector('.step.denied', { state: 'attached' });

// High-risk task: allow (via chat card)
await page.fill('#input', 'Delete the old installer again');
await page.click('#sendBtn');
await page.waitForSelector('.perm');
await page.click('.perm [data-act="allow"]');
await page.waitForSelector('.perm-resolved:not(.deny)');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('Deleted')));

// Browser fallback file picker: queue attachment and show in message
await page.setInputFiles('#fileInput', { name: 'Example.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
await page.waitForSelector('#attQueue .att');
assert((await page.locator('#attQueue .att').innerText()).includes('Example.txt'), 'attachment queued');
await page.click('#attQueue .att .x');
assert((await page.locator('#attQueue .att').count()) === 0, 'attachment removed');

// No permission settings entry
assert((await page.locator('.perm-drawer').count()) === 0, 'no permission drawer');
assert((await page.locator('text=Permission settings').count()) === 0, 'no permission settings entry');

// Appearance: dark -> persists after reload -> light -> back to system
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

// Topbar popovers are mutually exclusive
await page.click('#appearanceBtn');
await page.waitForSelector('#appearancePop.open');
await page.click('#hotkeyBtn');
assert((await page.locator('#appearancePop.open').count()) === 0, 'opening shortcuts closes appearance popover');
await page.waitForSelector('#hotkeyPop.open');

// Shortcuts: defaults panel ⌥⇧Space / screenshot ⌥⇧S / file ⌥⇧F; record Shift+L shows risk hint; record screenshot; restore defaults; Esc closes
assert((await page.locator('#hotkeyLabel').innerText()) === '⌥⇧Space', 'default hotkey shown');
assert((await page.locator('#hotkeyScreenshotLabel').innerText()) === '⌥⇧S', 'default screenshot hotkey shown');
assert((await page.locator('#hotkeyFileLabel').innerText()) === '⌥⇧F', 'default file hotkey shown');
assert((await page.locator('#hotkeyNewChatLabel').innerText()) === '⌥⇧N', 'default new chat hotkey shown');
assert((await page.locator('#hotkeySessionsLabel').innerText()) === '⌥⇧L', 'default sessions hotkey shown');
assert((await page.locator('#hotkeyArtifactsLabel').innerText()) === '⌥⇧A', 'default artifacts hotkey shown');
assert((await page.getAttribute('#btnShot', 'title')).includes('⌥⇧S'), 'screenshot button title shows shortcut');
assert((await page.getAttribute('#btnFile', 'title')).includes('⌥⇧F'), 'file button title shows shortcut');
assert((await page.getAttribute('#expandBtn', 'title')).includes('⌥⇧L'), 'session list button title shows shortcut');
assert((await page.getAttribute('#artifactsBtn', 'title')).includes('⌥⇧A'), 'artifacts button title shows shortcut');
await page.click('#hotkeyRecord');
await page.keyboard.press('Shift+L');
await page.waitForFunction(() => document.getElementById('hotkeyLabel')?.textContent === '⇧L');
assert((await page.locator('#hotkeyHint').innerText()).includes('Note'), 'risky shift+letter hint shown');
await page.click('.hk-rec-btn[data-action="screenshot"]');
await page.keyboard.press('Meta+Shift+9');
await page.waitForFunction(() => document.getElementById('hotkeyScreenshotLabel')?.textContent === '⇧⌘9');
await page.click('#hotkeyReset');
await page.waitForFunction(() => document.getElementById('hotkeyLabel')?.textContent === '⌥⇧Space');
await page.waitForFunction(() => document.getElementById('hotkeyScreenshotLabel')?.textContent === '⌥⇧S');
await page.waitForFunction(() => document.getElementById('hotkeyFileLabel')?.textContent === '⌥⇧F');
await page.waitForFunction(() => document.getElementById('hotkeyNewChatLabel')?.textContent === '⌥⇧N');
await page.waitForFunction(() => document.getElementById('hotkeySessionsLabel')?.textContent === '⌥⇧L');
await page.waitForFunction(() => document.getElementById('hotkeyArtifactsLabel')?.textContent === '⌥⇧A');
await page.keyboard.press('Escape');
assert((await page.locator('#hotkeyPop.open').count()) === 0, 'Esc closes hotkey popover');

// In-window task shortcuts: Cmd+N new chat, Cmd+L show/hide session list
await page.keyboard.press('Meta+l');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
assert(await page.locator('.sidebar').isVisible(), 'Cmd+L expands window and shows session list');

// Update button: icon-only footer, up-to-date toast, download progress, automatic install call
await page.click('#updateBtn');
await page.waitForFunction(() => document.querySelector('.toast.info')?.textContent?.includes('LiteBuddy is up to date'));
assert(await page.locator('#updateStatus').isHidden(), 'up-to-date prompt does not add footer text');
assert(await page.locator('#updateProgress').isHidden(), 'up-to-date prompt keeps the footer icon-only');
await page.waitForFunction(() => !document.getElementById('updateBtn')?.disabled);
await page.evaluate(() => {
  window.__updateCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        window.__updateCalls.push({ cmd, args });
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { restarting: true };
      },
    },
  };
});
await page.click('#updateBtn');
await page.waitForFunction(() => {
  const status = document.getElementById('updateStatus');
  const progress = document.getElementById('updateProgress');
  const bar = document.getElementById('updateBar');
  return Boolean(status?.textContent?.includes('Downloading') && progress && !progress.hidden && parseFloat(bar?.style.width || '0') > 0);
});
await page.waitForFunction(() => document.getElementById('updateStatus')?.textContent?.includes('Installing'));
await page.waitForFunction(() => document.getElementById('updateStatus')?.textContent?.includes('Restarting'));
const updateCalls = await page.evaluate(() => window.__updateCalls);
assert(updateCalls.length === 1 && updateCalls[0].cmd === 'install_update', 'downloaded update invokes install_update automatically');
assert(updateCalls[0].args.version === '0.1.9' && updateCalls[0].args.path.includes('litebuddy-0.1.9'), 'update install receives version and downloaded package path');
await page.evaluate(() => {
  delete window.__TAURI__;
  document.querySelectorAll('.toast.info').forEach((node) => node.remove());
});

await page.keyboard.press('Meta+l');
await page.waitForFunction(() => document.body.dataset.mode === 'panel');
assert(await page.locator('.sidebar').isHidden(), 'Cmd+L collapses session list');
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
assert((await page.locator('.empty-state').count()) === 1, 'Cmd+N starts a new conversation');

// Agent / model selection: auto-detect on startup and select first sorted; after selecting an Agent, choose a model (default option)
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent?.includes('codebuddy'));
assert((await page.locator('#providerChipLabel').innerText()) === 'codebuddy · default', 'first ready agent auto-selected on startup');
await page.click('#providerChip');
await page.waitForSelector('#providerPop.open .pv-item');
assert((await page.locator('#providerPop .pv-item[data-id="droid"]').count()) === 0, 'signed-out agent is hidden from agent dropdown');
const text = await page.locator('#providerPop').innerText();
assert(text.includes('Claude Code'), 'provider list shows Claude Code');
await page.click('#providerPop .pv-item[data-id="claude"]');
await page.waitForSelector('#providerPop.open .pv-model');
assert((await page.locator('#providerChipLabel').innerText()) === 'claude · default', 'provider chip updates after agent selection');
assert((await page.locator('.empty-state').count()) === 1, 'switching provider starts new chat');
assert((await page.locator('#providerPop').innerText()).includes('Default (follow Agent settings)'), 'model list has default option');
await page.click('#providerPop .pv-model[data-model="sonnet"]');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · sonnet');
assert((await page.locator('#providerPop.open').count()) === 0, 'model selection closes popover');
// Switch back to default model
await page.click('#providerChip');
await page.click('#providerPop .pv-item[data-id="claude"]');
await page.waitForSelector('#providerPop.open .pv-model');
await page.click('#providerPop .pv-model[data-model=""]');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · default');

// Agent runtimes: download/update, sign-in command and recheck
await page.click('#providerChip');
await page.click('#providerPop .pv-manage[data-view="runtimes"]');
await page.waitForSelector('#providerPop.runtime');
assert((await page.locator('#providerPop .pv-runtime[data-id="codebuddy"]').innerText()).includes('→ v2.38.0'), 'outdated runtime shows update action');
assert((await page.locator('#providerPop .pv-runtime[data-id="droid"]').innerText()).includes('Sign in required'), 'signed-out runtime shows sign-in status');
assert((await page.locator('#providerPop .pv-runtime[data-id="droid"]').innerText()).includes('droid'), 'signed-out runtime shows official login command');
const opencodeRow = await page.locator('#providerPop .pv-runtime[data-id="opencode"]').innerText();
assert(opencodeRow.includes('Installed') && !opencodeRow.includes('Signed in') && !opencodeRow.includes('Sign in required'), 'config-only runtime has no login tag');
assert((await page.locator('#providerPop .pv-runtime[data-id="cline"]').innerText()).includes('Download v1.2.3'), 'missing runtime with package shows download action');
assert((await page.locator('#providerPop .pv-runtime[data-id="hermes"] [data-act="install"]').count()) === 0, 'missing runtime without package has no download action');
await page.click('#providerPop .pv-runtime[data-id="codebuddy"] [data-act="install"]');
await page.waitForFunction(() => {
  const row = document.querySelector('#providerPop .pv-runtime[data-id="codebuddy"]');
  return row && !row.querySelector('[data-act="install"]') && row.textContent?.includes('v2.38.0');
});
assert((await page.locator('#providerPop .pv-runtime[data-id="codebuddy"]').innerText()).includes('Signed in'), 'updated runtime keeps login status');
await page.click('#providerPop .pv-runtime[data-id="cline"] [data-act="install"]');
await page.waitForFunction(() => {
  const row = document.querySelector('#providerPop .pv-runtime[data-id="cline"]');
  return row && row.textContent?.includes('Installed') && row.textContent?.includes('v1.2.3');
});
await page.click('#providerPop .pv-runtime[data-id="droid"] [data-act="login"]');
await page.waitForSelector('#providerPop .pv-runtime[data-id="droid"] [data-act="recheck"]');
assert((await page.locator('#providerPop').innerText()).includes('droid'), 'sign-in opens official CLI command or copies it');
await page.click('#providerPop .pv-runtime[data-id="droid"] [data-act="recheck"]');
await page.waitForFunction(() => {
  const row = document.querySelector('#providerPop .pv-runtime[data-id="droid"]');
  return row && row.textContent?.includes('Signed in') && !row.querySelector('[data-act="recheck"]');
});
await page.click('#providerPop .pv-back[data-view="agents"]');
await page.waitForSelector('#providerPop.open .pv-item');
await page.click('#providerChip');
assert((await page.locator('#providerPop.open').count()) === 0, 'agent popover closes');

// Slash commands: /help, /model, /clear
await page.fill('#input', '/help');
await page.click('#sendBtn');
await page.waitForFunction(() =>
  Array.from(document.querySelectorAll('.cmd-card')).some((el) => el.textContent?.includes('/model') && el.textContent?.includes('/clear'))
);
assert((await page.locator('.msg.user').count()) === 0, 'slash command is not sent as a user message');
await page.fill('#input', '/model');
await page.click('#sendBtn');
await page.waitForFunction(() =>
  Array.from(document.querySelectorAll('.cmd-card')).some((el) => el.textContent?.includes('claude · default') && el.textContent?.includes('sonnet'))
);
assert((await page.locator('.cmd-card .cmd-chip.on').innerText()).includes('Default'), 'current default model is highlighted');
await page.fill('#input', '/model sonnet');
await page.click('#sendBtn');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · sonnet');
await page.waitForFunction(() =>
  Array.from(document.querySelectorAll('.cmd-card')).some((el) => el.textContent?.includes('claude · sonnet') && el.textContent?.includes('Model switched'))
);
await page.fill('#input', '/model nope');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.sys-msg.error')).some((el) => el.textContent?.includes('Unknown model')));
await page.fill('#input', '/model default');
await page.click('#sendBtn');
await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent === 'claude · default');
await page.fill('#input', '/clear');
await page.click('#sendBtn');
await page.waitForSelector('.empty-state');
await page.waitForFunction(() => document.querySelector('.sys-msg')?.textContent?.includes('Context cleared'));
assert((await page.locator('.msg.user').count()) === 0, 'clear resets conversation');

// Slash command autocomplete: typing / opens suggestions, arrows navigate, Tab completes
await page.fill('#input', '/');
await page.waitForSelector('#cmdMenu:not([hidden]) .cmd-menu-item');
assert((await page.locator('#cmdMenu .cmd-menu-item').count()) >= 5, 'slash opens command menu');
await page.keyboard.press('ArrowDown');
await page.keyboard.press('Tab');
assert((await page.locator('#input').inputValue()) === '/model ', 'Tab completes selected command');
assert(await page.locator('#cmdMenu').isHidden(), 'command menu closes after completion');
await page.fill('#input', '');
assert(await page.locator('#cmdMenu').isHidden(), 'command menu hidden for empty input');

// Stop a running task: send button becomes a stop control and cancels the run
await page.fill('#input', 'Slow task');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));
assert(!(await page.locator('#sendBtn').evaluate((el) => el.classList.contains('stop'))), 'stop resets send button after cancel');
assert(await page.locator('#input').isEnabled(), 'composer is usable after cancel');

// /stop command and Cmd+. shortcut cancel the running task
await page.fill('#input', 'Slow task');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.fill('#input', '/stop');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));

await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Slow task');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.keyboard.press('Meta+.');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));
await page.fill('#input', '/stop');
await page.keyboard.press('Enter');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.sys-msg')).some((el) => el.textContent?.includes('No task is running')));
await page.fill('#input', '');

// Parallel tasks: a running session does not block a new conversation
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Parallel slow task');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
assert(!(await page.locator('#sendBtn').evaluate((el) => el.classList.contains('stop'))), 'new chat composer is idle while another session runs');
await page.fill('#input', 'Parallel hello');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.includes('Done'), null, { timeout: 5000 });
await page.waitForFunction(() => Array.from(document.querySelectorAll('.session .s-meta')).some((el) => el.textContent?.includes('running')));
await page.locator('.session').filter({ hasText: 'Parallel slow task' }).first().click();
await page.waitForSelector('.send-btn.stop');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));
await page.locator('.session').filter({ hasText: 'Parallel hello' }).first().click();
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.includes('Done'));
assert(!(await page.locator('#sendBtn').evaluate((el) => el.classList.contains('stop'))), 'idle session composer is not busy after parallel runs');
await page.locator('.session').filter({ hasText: 'Parallel slow task' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.dataset.sessionId === document.querySelector('.session.active')?.dataset.id);
assert((await page.locator('.chat').innerText()).includes('Parallel slow task'), 'chat matches the selected session');
await page.locator('.session').filter({ hasText: 'Parallel hello' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.dataset.sessionId === document.querySelector('.session.active')?.dataset.id);
assert((await page.locator('.chat').innerText()).includes('Parallel hello'), 'chat matches the session after switching back');
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'panel');

// /undo command rewinds the most recent turn
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Undo keep');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.answer').length === 1 && document.querySelector('.answer')?.textContent?.includes('Done as requested'));
await page.waitForFunction(() => document.querySelectorAll('.run-head .run-status').length === 1 && document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
await page.fill('#input', 'Undo drop');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.answer').length === 2 && Array.from(document.querySelectorAll('.run-head .run-status')).every((el) => el.textContent?.startsWith('Done')));
await page.fill('#input', '/undo');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 1);
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Session rewound'));
const undoText = await page.locator('.chat').innerText();
assert(undoText.includes('Undo keep') && !undoText.includes('Undo drop'), '/undo removes the last turn');
assert((await page.inputValue('#input')) === 'Undo drop', '/undo restores the last user message into the composer');

// Switching away from a running session and back keeps its live steps and streaming reply
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Streaming task');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Live'));
await page.locator('.session').filter({ hasText: 'Undo keep' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Undo keep'));
await page.locator('.session').filter({ hasText: 'Streaming task' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Live'));
assert((await page.locator('.msg.agent .step').count()) >= 1, 'running session keeps its live steps after switching back');
assert((await page.locator('.msg.agent .answer').innerText()).includes('Live'), 'running reply stays visible after switching back');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.msg.agent .run-status')?.textContent?.startsWith('Stopped'));
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'panel');

// Session queue: running task accepts steer/queue messages, max 5, stop clears pending queue
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Slow task');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.fill('#input', 'Steer this');
await page.keyboard.press('Enter');
await page.waitForSelector('#pendingQueue .pq-item');
assert((await page.locator('#pendingQueue .pq-item').count()) === 1, 'steer message queued while running');
assert((await page.locator('#pendingQueue .pq-item.steer').innerText()).includes('Steer this'), 'steer queue item labeled');
assert((await page.locator('#pendingQueue .pq-item.steer .pq-del').count()) === 1, 'queued row has a remove button');
assert((await page.locator('#pendingQueue .pq-mode').count()) === 0, 'queue rows no longer show mode labels');
assert((await page.locator('#pendingQueue .pq-toggle .pq-title').innerText()) === 'Queued', 'queue header shows expanded title');
await page.click('#pendingQueue .pq-toggle');
assert(await page.locator('#pendingQueue .pq-list').isHidden(), 'queue collapses when header is clicked');
assert((await page.locator('#pendingQueue .pq-toggle .pq-title').innerText()) === '1 queued', 'collapsed header shows count');
await page.click('#pendingQueue .pq-toggle');
assert(await page.locator('#pendingQueue .pq-list').isVisible(), 'queue expands again');
assert((await page.locator('.msg.user').count()) === 1, 'queued steer is not shown in transcript yet');
await page.fill('#input', 'Queue next');
await page.keyboard.press('Alt+Enter');
await page.waitForFunction(() => document.querySelectorAll('#pendingQueue .pq-item').length === 2);
assert((await page.locator('#pendingQueue .pq-item.queue').innerText()).includes('Queue next'), 'follow-up queue item labeled');
assert((await page.locator('#pendingQueue .pq-item.queue .pq-del').count()) === 1, 'queue row has a remove button');
for (const t of ['Queue 3', 'Queue 4', 'Queue 5']) {
  await page.fill('#input', t);
  await page.keyboard.press('Alt+Enter');
}
await page.waitForFunction(() => document.querySelectorAll('#pendingQueue .pq-item').length === 5);
await page.fill('#input', 'Overflow');
await page.keyboard.press('Alt+Enter');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.sys-msg.error')).some((el) => el.textContent?.includes('Queue is full')));
assert((await page.inputValue('#input')) === 'Overflow', 'rejected over-limit message restored to composer');
await page.fill('#input', '');
// Remove a queued message with its X button
await page.locator('#pendingQueue .pq-item.queue').first().locator('.pq-del').click();
await page.waitForFunction(() => document.querySelectorAll('#pendingQueue .pq-item').length === 4);
assert(!(await page.locator('#pendingQueue').innerText()).includes('Queue next'), 'removed queue item disappears immediately');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));
await page.waitForFunction(() => document.getElementById('pendingQueue')?.hidden === true);
assert((await page.locator('#pendingQueue .pq-item').count()) === 0, 'stop clears pending queue');

// Queue follow-up automatically starts after the current run completes
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Queue task base');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.fill('#input', 'Queue follow');
await page.keyboard.press('Alt+Enter');
await page.waitForFunction(() => document.querySelectorAll('#pendingQueue .pq-item').length === 1);
await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 2 && Array.from(document.querySelectorAll('.msg.user')).some((el) => el.textContent?.includes('Queue follow')));
await page.waitForFunction(() => document.querySelectorAll('.run-head .run-status').length === 2 && Array.from(document.querySelectorAll('.run-head .run-status')).every((el) => el.textContent?.startsWith('Done')));
assert((await page.locator('#pendingQueue .pq-item').count()) === 0, 'queued follow-up leaves queue when delivered');
assert((await page.locator('.chat').innerText()).includes('Queue task base') && (await page.locator('.chat').innerText()).includes('Queue follow'), 'both turns visible in order');

// Live steer appears inline in the running agent while streaming continues
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Streaming task');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Live'));
await page.fill('#input', 'Steer live');
await page.keyboard.press('Enter');
await page.waitForSelector('.inline-steer');
assert((await page.locator('.inline-steer').innerText()).includes('Steer live'), 'live steer shown inline while task keeps running');
assert(await page.locator('.send-btn.stop').isVisible(), 'task stays running after live steer');
await page.waitForFunction(() => document.getElementById('pendingQueue')?.hidden === true);
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));

// Streaming auto-scroll respects history reading: follow only while pinned to the bottom
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Scroll stream');
await page.click('#sendBtn');
await page.waitForFunction(() => {
  const c = document.querySelector('.chat');
  return c && c.scrollHeight > c.clientHeight + 300;
});
const pinnedGap = await page.evaluate(() => {
  const c = document.querySelector('.chat');
  return c.scrollHeight - c.scrollTop - c.clientHeight;
});
assert(pinnedGap < 48, 'streaming stays pinned to latest output while at the bottom');
await page.evaluate(() => {
  document.querySelector('.chat').scrollTop = 0;
});
await page.waitForTimeout(700);
const scrolledTop = await page.evaluate(() => document.querySelector('.chat').scrollTop);
assert(scrolledTop <= 2, `streaming does not yank the reader back to the bottom while viewing history (scrollTop=${scrolledTop})`);
await page.evaluate(() => {
  const c = document.querySelector('.chat');
  c.scrollTop = c.scrollHeight;
});
await page.waitForTimeout(500);
const resumedGap = await page.evaluate(() => {
  const c = document.querySelector('.chat');
  return c.scrollHeight - c.scrollTop - c.clientHeight;
});
assert(resumedGap < 48, 'streaming resumes following after scrolling back to the bottom');
if (await page.locator('.send-btn.stop').isVisible()) {
  await page.click('#sendBtn');
  await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Stopped'));
}

// /clear clears the active conversation context and stays cleared after switching dialogs
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Clear context keep');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.answer').length === 1 && document.querySelector('.answer')?.textContent?.includes('Done as requested'));
await page.waitForFunction(() => document.querySelectorAll('.run-head .run-status').length === 1 && document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
await page.fill('#input', '/clear');
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Context cleared'));
assert((await page.locator('.msg.user').count()) === 0, '/clear empties the active conversation');
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
await page.locator('.session').filter({ hasText: 'Undo keep' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Undo keep'));
await page.locator('.session').filter({ hasText: 'Clear context keep' }).first().click();
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('This session has no messages yet'));
assert(!(await page.locator('.chat').innerText()).includes('Clear context keep'), 'cleared messages stay gone after switching dialogs');
await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'panel');

// Cmd+/ shows commands and shortcut reference
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.keyboard.press('Meta+/');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.cmd-card')).some((el) => el.textContent?.includes('Slash commands') && el.textContent?.includes('/undo')));
await page.waitForFunction(() => Array.from(document.querySelectorAll('.cmd-card')).some((el) => el.textContent?.includes('Keyboard shortcuts') && el.textContent?.includes('⌘.')));

// Session rewind: remove a user message and everything after it
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Rewind keep');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.answer').length === 1 && document.querySelector('.answer')?.textContent?.includes('Done as requested'));
await page.waitForFunction(() => document.querySelectorAll('.run-head .run-status').length === 1 && document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
await page.fill('#input', 'Rewind drop');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.answer').length === 2 && Array.from(document.querySelectorAll('.run-head .run-status')).every((el) => el.textContent?.startsWith('Done')));
assert((await page.locator('.msg.user .rewind-btn').count()) === 2, 'user messages expose rewind controls');
await page.locator('.msg.user .rewind-btn').last().click();
assert((await page.locator('.msg.user .rewind-btn').last().innerText()).includes('Confirm'), 'rewind requires inline confirmation');
await page.locator('.msg.user .rewind-btn').last().click();
await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 1);
await page.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Session rewound'));
const rewoundText = await page.locator('.chat').innerText();
assert(rewoundText.includes('Rewind keep'), 'earlier messages remain after rewind');
assert(!rewoundText.includes('Rewind drop'), 'later messages removed after rewind');
assert((await page.inputValue('#input')) === 'Rewind drop', 'rewind restores the removed message into the composer');

// Rewind after a cancelled run uses the persisted message id instead of a DOM-derived index
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await page.fill('#input', 'Rewind before cancel');
await page.click('#sendBtn');
await page.waitForFunction(() => document.querySelectorAll('.run-head .run-status').length === 1 && document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
await page.fill('#input', 'streaming task to cancel');
await page.click('#sendBtn');
await page.waitForSelector('.send-btn.stop');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.run-head .run-status')).at(-1)?.textContent?.startsWith('Stopped'));
assert((await page.locator('.msg.user').count()) === 2, 'both user messages are shown after cancellation');
assert((await page.locator('.msg.user[data-message-id]').count()) === 2, 'user messages carry persisted ids');
await page.locator('.msg.user .rewind-btn').last().click();
await page.locator('.msg.user .rewind-btn').last().click();
await page.waitForFunction(() => document.querySelectorAll('.msg.user').length === 1 && document.querySelector('.chat')?.textContent?.includes('Session rewound'));
assert((await page.locator('.chat').innerText()).includes('Rewind before cancel'), 'earlier message survives rewinding a cancelled run');
assert(!(await page.locator('.chat').innerText()).includes('streaming task to cancel'), 'cancelled user message is removed');

// Long-term memory stays in the background: panel only edits SOUL.md and shows Dream status
await page.click('#memoryBtn');
await page.waitForSelector('#memoryPop.open');
assert((await page.locator('#memoryText').count()) === 0, 'memory panel has no manual add input');
assert((await page.locator('.mp-add').count()) === 0, 'memory panel has no manual add form');
assert((await page.locator('#memoryList').count()) === 0, 'MEMORY.md is not displayed in the panel');
assert((await page.locator('#memoryDecisions, #memoryDecisionsBox').count()) === 0, 'no DECISIONS.md editor in the panel');
assert((await page.locator('#memoryStatus').innerText()).includes('03:00'), 'memory status explains nightly dream');
await page.screenshot({ path: '/tmp/lb-e2e-memory.png' });
await page.click('#memoryClose');
assert((await page.locator('#memoryPop.open').count()) === 0, 'memory popover closes');

await page.click('#expandBtn');
await page.waitForFunction(() => document.body.dataset.mode === 'expanded');
await page.click('#newChat');
await page.fill('#input', 'Use paragraph-style text for weekly reports, not tables, final decision.');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('Dream will distill')));
await page.click('#memoryBtn');
await page.waitForFunction(() => document.getElementById('memoryStatus')?.textContent?.includes('Pending decisions: 1'));
await page.click('#memoryClose');

// Simulate the nightly 03:00 Dream distillation
await page.fill('#input', 'dream distill memory');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('Dream complete')));
await page.waitForFunction(() => document.getElementById('memoryStatus')?.textContent?.includes('Added 1'));
await page.click('#memoryBtn');
assert((await page.locator('#memoryStatus').innerText()).includes('Added 1'), 'dream summary shown in memory panel');
assert((await page.locator('.mp-item').count()) === 0, 'MEMORY.md entries are not listed in the panel');
await page.screenshot({ path: '/tmp/lb-e2e-memory.png' });
await page.click('#memoryClose');

// Session deletion: single delete and clear all
await page.click('#newChat');
await page.fill('#input', 'Session one');
await page.click('#sendBtn');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).length >= 1);
await page.click('#newChat');
await page.fill('#input', 'Session two');
await page.click('#sendBtn');
await page.waitForFunction(() => document.getElementById('sessionList')?.textContent?.includes('Session two'));
await page.waitForFunction(() => document.querySelectorAll('#sessionList .session').length >= 2);
const beforeSessions = await page.locator('#sessionList .session').count();
await page.locator('#sessionList .session .s-del').first().click();
await page.waitForFunction((n) => document.querySelectorAll('#sessionList .session').length === n - 1, beforeSessions);
assert((await page.locator('#sessionList .session').count()) === beforeSessions - 1, 'single session deleted');

await page.click('#clearSessions');
assert((await page.locator('#clearSessions').innerText()) === 'Confirm clear?', 'clear requires inline second click');
await page.click('#clearSessions');
await page.waitForFunction(() => document.querySelectorAll('#sessionList .session').length === 0);
assert((await page.locator('#sessionList').innerText()).includes('No sessions yet'), 'all sessions cleared');

// Compact launcher opened by hotkey: Enter expands full panel and sends; supports close
const launcherPage = await context.newPage();
launcherPage.on('pageerror', (e) => pageErrors.push(e.message));
await launcherPage.goto(`${url}&mode=launcher`);
await launcherPage.waitForSelector('#launcher');
assert(await launcherPage.locator('#launcher').isVisible(), 'launcher visible in launcher mode');
assert((await launcherPage.locator('#launcherInput').count()) === 1, 'launcher has a single input');
assert(await launcherPage.locator('#panel').isHidden(), 'full panel hidden in launcher mode');
await launcherPage.screenshot({ path: '/tmp/lb-e2e-launcher.png' });
await launcherPage.fill('#launcherInput', 'Quick launcher task');
await launcherPage.press('#launcherInput', 'Enter');
await launcherPage.waitForFunction(() => document.body.dataset.mode === 'panel');
await launcherPage.waitForSelector('.msg.user');
assert((await launcherPage.locator('.msg.user').innerText()).includes('Quick launcher task'), 'launcher send switches to panel and sends');
await launcherPage.waitForSelector('.run-ok');
await launcherPage.waitForSelector('#panel [data-win="close"]');
await launcherPage.click('#panel [data-win="close"]');
assert(await launcherPage.evaluate(() => document.getElementById('stage').classList.contains('hidden')), 'close button hides window');
await launcherPage.close();

// System permission banner: disappears automatically after grant (no reload)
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
assert((await permPage.locator('#sysBanner').innerText()).includes('Accessibility'), 'permission banner lists accessibility');
await permPage.click('#sysBanner .sb-link[data-kind="accessibility"]');
await permPage.waitForSelector('#sysBanner', { state: 'detached', timeout: 6000 });
assert(
  await permPage.evaluate(() => window.__permCalls.some((c) => c.cmd === 'open_privacy_settings' && c.args?.kind === 'accessibility')),
  'clicking permission link opens settings'
);
await permCtx.close();

// System notifications: task complete / approval send system notifications (<=20 chars status + task title); clicking returns to related session
const notifyCtx = await browser.newContext({ viewport: { width: 900, height: 700 }, colorScheme: 'light' });
await notifyCtx.addInitScript(() => {
  const listeners = new Map();
  window.__notifyPayloads = [];
  window.__tauriCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args) => {
        window.__tauriCalls.push({ cmd, args });
        if (cmd === 'download_artifact') return '/tmp/quarterly-report.md';
        if (cmd === 'check_permissions') return { accessibility: true, screenRecording: true };
        if (cmd === 'get_hotkeys') {
          return {
            toggle: 'Alt+Shift+Space',
            screenshot: 'Alt+Shift+S',
            file: 'Alt+Shift+F',
            newChat: 'Alt+Shift+N',
            sessions: 'Alt+Shift+L',
            artifacts: 'Alt+Shift+A',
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
await notifyPage.click('#starLink');
await notifyPage.click('#xLink');
assert(
  await notifyPage.evaluate(() =>
    window.__tauriCalls.some((c) => c.cmd === 'open_external' && c.args?.url === 'https://github.com/warm3snow/litebuddy') &&
    window.__tauriCalls.some((c) => c.cmd === 'open_external' && c.args?.url === 'https://x.com/warm2snow')
  ),
  'social links open GitHub and X via Tauri'
);

// Completion notification: status + task title, <=20 chars
await notifyPage.fill('#input', 'Notify test');
await notifyPage.click('#sendBtn');
await notifyPage.waitForSelector('.answer');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'done'));
const donePayload = await notifyPage.evaluate(() => window.__notifyPayloads.find((p) => p.kind === 'done'));
assert(donePayload.title === 'Done: Notify test', 'done system notification summary');
assert([...donePayload.title].length <= 20, 'done summary within 20 chars');
const firstSid = donePayload.sessionId;
assert(Boolean(firstSid), 'done notification carries sessionId');

// After starting a new chat, clicking completion notification returns to the original session with history
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.evaluate((sid) => window.__fireEvent('notification-clicked', { kind: 'done', sessionId: sid }), firstSid);
await notifyPage.waitForFunction(() => document.querySelector('.chat')?.textContent?.includes('Notify test'));
await notifyPage.waitForFunction((sid) => document.querySelector('#sessionList .session.active')?.dataset.id === sid, firstSid);
await notifyPage.waitForSelector('.run.done .step.done', { state: 'attached' });
assert(await notifyPage.locator('.run.done .steps').first().isHidden(), 'history trace starts collapsed');
await notifyPage.locator('.run.done .run-head').first().click();
assert(await notifyPage.locator('.run.done .steps').first().isVisible(), 'history trace expands on header click');
const histDur = await notifyPage.locator('.run.done .step.done .step-dur').first().innerText();
assert(/·\s*\d/.test(histDur), 'history trace shows duration');
await notifyPage.locator('.run.done .step').first().click();
assert(await notifyPage.locator('.run.done .step.open .step-detail').first().isVisible(), 'history trace expands');

// Approval notification: send system notification; switch away then click to return and restore approval card
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.fill('#input', 'Delete the old installer in Downloads');
await notifyPage.click('#sendBtn');
await notifyPage.waitForSelector('.perm');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'approval'));
const approvalPayload = await notifyPage.evaluate(() => window.__notifyPayloads.find((p) => p.kind === 'approval'));
assert(approvalPayload.title === 'Confirm: Run command', 'approval system notification summary');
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

// Session artifacts: one directory per session, with clickable open/download cards (live + history)
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
await notifyPage.fill('#input', 'Generate file');
await notifyPage.click('#sendBtn');
await notifyPage.waitForFunction(() => document.getElementById('artifactsCount')?.textContent === '2');
// Inline nudge above the composer surfaces the files generated by this run
await notifyPage.waitForSelector('#artNudge:not([hidden])');
const nudgeText = await notifyPage.locator('#artNudge .an-text').innerText();
assert(nudgeText.includes('Generated 2 files') && nudgeText.includes('quarterly-report.md'), 'artifact nudge summarizes the new files');
assert((await notifyPage.locator('#artNudge .an-open').count()) === 0, 'artifact nudge has no prominent Open button');
// Completion toast carries a View artifacts action that opens the session directory
await notifyPage.waitForSelector('.toast.done .toast-action');
assert((await notifyPage.locator('.toast-action').last().innerText()).includes('View artifacts (2)'), 'done toast shows artifact action');
await notifyPage.locator('.toast-action').last().click();
await notifyPage.waitForSelector('#artifactsPop.open .artifact-card');
await notifyPage.click('#artifactsClose');
await notifyPage.click('#artNudge .an-all');
await notifyPage.waitForSelector('#artifactsPop.open .artifact-card');
assert((await notifyPage.locator('#artifactsPop .artifact-card').count()) === 2, 'session artifact directory rendered');
assert((await notifyPage.locator('#artifactsPop .artifact-card').first().innerText()).includes('quarterly-report.md'), 'artifact card shows file name');
assert((await notifyPage.locator('.msg.agent .artifact-card').count()) === 0, 'artifact cards are not duplicated inside messages');
// Whole card is the primary Open action; Download is a hover-revealed secondary control
await notifyPage.evaluate(() => { window.__tauriCalls = []; });
await notifyPage.click('#artifactsPop .artifact-card');
await notifyPage.waitForFunction(() => window.__tauriCalls.some((c) => c.cmd === 'open_artifact'));
const openCall = await notifyPage.evaluate(() => window.__tauriCalls.find((c) => c.cmd === 'open_artifact'));
assert(openCall.args.path.includes('quarterly-report.md'), 'open artifact passes file path');
await notifyPage.evaluate(() => { window.__tauriCalls = []; });
await notifyPage.click('#artifactsPop .artifact-card .art-download');
await notifyPage.waitForFunction(() => window.__tauriCalls.some((c) => c.cmd === 'download_artifact'));
const dlCall = await notifyPage.evaluate(() => window.__tauriCalls.find((c) => c.cmd === 'download_artifact'));
assert(dlCall.args.path.includes('quarterly-report.md') && dlCall.args.name === 'quarterly-report.md', 'download artifact passes path and name');
await notifyPage.waitForFunction(() => window.__notifyPayloads.some((p) => p.kind === 'done' && p.title.includes('Generate file')));
const reportSid = await notifyPage.evaluate(() => {
  const list = window.__notifyPayloads.filter((p) => p.kind === 'done' && p.title.includes('Generate file'));
  return list[list.length - 1]?.sessionId;
});
await notifyPage.keyboard.press('Meta+n');
await notifyPage.waitForSelector('.empty-state');
assert((await notifyPage.locator('#artifactsCount').isHidden()), 'new chat has no artifacts');
assert(await notifyPage.locator('#artNudge').isHidden(), 'new chat hides the artifact nudge');
await notifyPage.evaluate((sid) => window.__fireEvent('notification-clicked', { kind: 'done', sessionId: sid }), reportSid);
await notifyPage.waitForFunction(() => document.getElementById('artifactsCount')?.textContent === '2');
assert(await notifyPage.locator('#artNudge').isHidden(), 'switching sessions does not replay the artifact nudge');
assert((await notifyPage.locator('.msg.agent .artifact-card').count()) === 0, 'history messages stay free of artifact cards');
await notifyPage.click('#artifactsBtn');
await notifyPage.waitForSelector('#artifactsPop.open .artifact-card');
await notifyPage.click('#artifactsClose');
assert((await notifyPage.locator('#artifactsPop.open').count()) === 0, 'artifact directory closes');
// Global shortcut toggles the artifact directory
await notifyPage.evaluate(() => window.__fireEvent('shortcut:artifacts', null));
await notifyPage.waitForSelector('#artifactsPop.open');
await notifyPage.evaluate(() => window.__fireEvent('shortcut:artifacts', null));
assert((await notifyPage.locator('#artifactsPop.open').count()) === 0, 'artifacts shortcut toggles the directory');
// A follow-up turn keeps the same session-level artifact directory without duplicates
await notifyPage.fill('#input', 'Follow up');
await notifyPage.click('#sendBtn');
assert((await notifyPage.locator('#artifactsCount').textContent()) === '2', 'follow-up keeps session artifacts');
await notifyPage.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.includes('Done'));
assert((await notifyPage.locator('#artifactsCount').textContent()) === '2', 'follow-up turn does not duplicate earlier artifacts');
await notifyCtx.close();

// Dark OS context resolves to dark by default
const darkCtx = await browser.newContext({ viewport: { width: 900, height: 700 }, colorScheme: 'dark' });
const darkPage = await darkCtx.newPage();
await darkPage.goto(url);
await darkPage.waitForSelector('.empty-state');
// mock config was reset back to system
await darkPage.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
assert((await darkPage.getAttribute('html', 'data-theme')) === 'dark', 'system mode follows dark OS');
await darkCtx.close();

await page.screenshot({ path: '/tmp/lb-e2e-final.png' });
assert(pageErrors.length === 0, 'no page errors: ' + pageErrors.join('; '));

console.log('E2E PASSED');
await browser.close();
cleanup();
process.exit(0);
