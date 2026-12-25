// Captures documentation screenshots from the real frontend + mock daemon.
// Usage: bun run scripts/capture-screenshots.mjs
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const ROOT = new URL('..', import.meta.url).pathname;
const OUT = `${ROOT}site/screenshots`;
mkdirSync(OUT, { recursive: true });

function startProc(args, env = {}) {
  return spawn('bun', ['run', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...env } });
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

const devServer = startProc(['scripts/dev-server.ts'], { PORT: '1430' });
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
process.on('SIGINT', () => {
  cleanup();
  process.exit(1);
});

const mockWs = await waitForLine(mock, 'MOCK_WS=');
await waitForLine(devServer, 'dev server');

const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const launchOptions = existsSync(chromePath) ? { executablePath: chromePath } : { channel: 'chrome' };
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext({ viewport: { width: 1180, height: 820 }, colorScheme: 'light', deviceScaleFactor: 2 });
const page = await context.newPage();

const waitReady = async () => {
  await page.waitForSelector('.empty-state');
  await page.waitForFunction(() => document.getElementById('providerChipLabel')?.textContent?.includes('codebuddy'));
  await page.evaluate(() => document.fonts.ready);
};
const clearDoneToasts = () => page.evaluate(() => document.querySelectorAll('.toast.done, .toast.error').forEach((el) => el.remove()));
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(`saved ${name}.png`);
};
const waitIdle = () => page.waitForFunction(() => !document.getElementById('sendBtn')?.classList.contains('stop'));
const sendAndWait = async (text, expected, waitDone = true) => {
  await waitIdle();
  await page.fill('#input', text);
  await page.click('#sendBtn');
  if (expected) await page.waitForFunction((t) => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes(t)), expected);
  if (waitDone) await waitIdle();
};

await page.goto(`http://127.0.0.1:1430/?ws=${encodeURIComponent(mockWs)}`);
await waitReady();

// 1) Main conversation with trace + new-file prompt
await sendAndWait('Generate a quarterly report with charts from the sales folder', 'Done as requested');
await page.waitForSelector('#artNudge:not([hidden])');
await page.waitForFunction(() => document.querySelector('.run-head .run-status')?.textContent?.startsWith('Done'));
await page.evaluate(() => document.querySelector('.live')?.remove());
await clearDoneToasts();
await page.locator('.run-head').first().click();
await page.waitForFunction(() => document.querySelectorAll('.run .steps').length > 0);
await shot('main');

// 2) Agent picker with many auto-detected agents
await page.locator('.run-head').first().click();
await page.click('#providerChip');
await page.waitForSelector('#providerPop.open .pv-item');
await clearDoneToasts();
await shot('agents');
await page.keyboard.press('Escape');

// 3) High-risk confirmation card
await page.keyboard.press('Meta+n');
await page.waitForSelector('.empty-state');
await sendAndWait('Delete the old installer in Downloads', undefined, false);
await page.waitForSelector('.perm');
await clearDoneToasts();
await shot('approval');
await page.click('.perm [data-act="deny"]');
await page.waitForSelector('.perm-resolved.deny');
await page.waitForFunction(() => Array.from(document.querySelectorAll('.answer')).some((el) => el.textContent?.includes('skipped deleting')));
await waitIdle();
await clearDoneToasts();

// 4) Long-term memory with distilled entries
await sendAndWait('Weekly reports use paragraph text, not tables, final decision.', 'Recorded this decision');
await sendAndWait('Receipts are saved under ~/Documents/Finance, final decision.', 'Recorded this decision');
await sendAndWait('Run dream and distill memory now', 'Dream complete');
await clearDoneToasts();
await page.evaluate(() => document.querySelector('.live')?.remove());
await page.click('#memoryBtn');
await page.waitForSelector('#memoryPop.open');
await page.waitForFunction(() => document.getElementById('memoryStatus')?.textContent?.includes('Added'));
await page.click('#memorySoulBox summary');
await shot('memory');

await browser.close();
cleanup();
process.exit(0);
