// Generates the 1200x630 Open Graph / social sharing image for the website.
// Usage: bun run scripts/capture-og.mjs
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const ROOT = new URL('..', import.meta.url).pathname;
const SITE = `${ROOT}site`;
const TMP = `${SITE}/.og-card.html`;
const OUT = `${SITE}/og-image.png`;

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400;14..32,500;14..32,600&family=Geist+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body {
    --canvas: oklch(0.988 0 0);
    --surface: oklch(1 0 0);
    --sunken: oklch(0.964 0.0013 286.4);
    --ink: oklch(0.141 0.005 285.823);
    --ink-secondary: oklch(0.37 0.013 285.805);
    --muted: oklch(0.505 0.016 285.938);
    --faint: oklch(0.606 0.016 285.938);
    --line: oklch(0.925 0.004 286.32);
    --line-strong: oklch(0.871 0.006 286.286);
    --brand: oklch(0.5608 0.1945 256.41);
    --mono: 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    --sans: 'Inter', -apple-system, BlinkMacSystemFont, 'Helvetica Neue', 'Segoe UI', sans-serif;
    background: var(--canvas);
    color: var(--ink);
    font-family: var(--sans);
    position: relative;
  }
  .rules {
    position: absolute; inset: 0; pointer-events: none;
  }
  .rules::before, .rules::after {
    content: ""; position: absolute; top: 0; bottom: 0; width: 1px;
    background: oklch(0.953 0.003 286.32);
  }
  .rules::before { left: 36px; }
  .rules::after { right: 36px; }
  .wrap {
    position: absolute; inset: 0; padding: 52px 64px;
    display: grid; grid-template-columns: 500px 1fr; gap: 48px; align-items: center;
  }
  .brand { display: flex; align-items: center; gap: 11px; margin-bottom: 26px; }
  .mark {
    width: 40px; height: 40px; border-radius: 11px; background: var(--ink); color: var(--surface);
    display: flex; align-items: center; justify-content: center;
  }
  .brand-name { font-size: 23px; font-weight: 600; letter-spacing: -0.02em; }
  .brand-sub { font: 12px var(--mono); color: var(--faint); margin-left: 2px; }
  h1 { margin: 0; font-size: 55px; line-height: 1.02; letter-spacing: -0.03em; font-weight: 400; }
  h1 .accent {
    display: inline-block; padding: 0 0.16em; border-radius: 999px;
    background: color-mix(in oklab, var(--brand) 5%, transparent);
    box-shadow: inset 0 0 0 1.5px color-mix(in oklab, var(--brand) 22%, transparent);
  }
  .lede { margin: 20px 0 0; font-size: 17px; line-height: 1.55; color: var(--muted); max-width: 460px; }
  .chips { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 24px; }
  .chip {
    font: 500 12px var(--mono);
    border: 1px solid var(--line); background: var(--surface);
    color: var(--ink-secondary); border-radius: 999px; padding: 6px 11px;
  }
  .chip.hot { border-color: color-mix(in oklab, var(--brand) 28%, var(--line)); color: var(--brand); background: color-mix(in oklab, var(--brand) 7%, var(--surface)); }
  .url { margin-top: 24px; font: 12px var(--mono); color: var(--faint); letter-spacing: 0.02em; }
  .shot-wrap {
    position: relative; padding: 22px; border-radius: 16px;
    background: var(--sunken); border: 1px solid var(--line);
  }
  .shot {
    border-radius: 12px; overflow: hidden;
    border: 1px solid var(--line);
    box-shadow: 0 1px 2px rgb(15 23 42 / 0.04), 0 16px 40px -14px rgb(15 23 42 / 0.16);
    background: var(--surface);
  }
  .shot img { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
  <div class="rules"></div>
  <div class="wrap">
    <div>
      <div class="brand">
        <div class="mark">
          <svg width="21" height="21" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>
        </div>
        <span class="brand-name">litebuddy</span>
        <span class="brand-sub">v0.1.10</span>
      </div>
      <h1>Your desktop<br>super-agent,<br><span class="accent">one hotkey away.</span></h1>
      <p class="lede">Open-source, local-first desktop AI agent. No sign-up, no cloud VM — bring the agent CLI you already use.</p>
      <div class="chips">
        <span class="chip hot">⌥⇧Space</span>
        <span class="chip">macOS</span>
        <span class="chip">Linux</span>
        <span class="chip">Windows</span>
        <span class="chip">25 agents</span>
        <span class="chip">MIT</span>
      </div>
      <div class="url">warm3snow.github.io/litebuddy</div>
    </div>
    <div class="shot-wrap">
      <div class="shot"><img src="file://${SITE}/screenshots/main.png" alt=""></div>
    </div>
  </div>
</body>
</html>`;

writeFileSync(TMP, html);
const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const launchOptions = existsSync(chromePath) ? { executablePath: chromePath } : { channel: 'chrome' };
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(`file://${TMP}`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(200);
await page.screenshot({ path: OUT });
await browser.close();
unlinkSync(TMP);
console.log(`saved ${OUT}`);
