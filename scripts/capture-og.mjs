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
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body {
    background: #0e0d0c;
    color: #ece6dc;
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Segoe UI", sans-serif;
    position: relative;
  }
  .glow {
    position: absolute; inset: 0;
    background:
      radial-gradient(560px 420px at 82% 34%, rgba(255, 122, 69, 0.26), transparent 70%),
      radial-gradient(420px 360px at 10% 100%, rgba(255, 179, 122, 0.12), transparent 70%);
  }
  .grid {
    position: absolute; inset: 0; opacity: 0.22;
    background-image: linear-gradient(rgba(255,255,255,0.06) 1px, transparent 1px),
      linear-gradient(90deg, rgba(255,255,255,0.06) 1px, transparent 1px);
    background-size: 48px 48px;
    mask-image: linear-gradient(180deg, #000, transparent 85%);
  }
  .wrap {
    position: absolute; inset: 0; padding: 56px 60px;
    display: grid; grid-template-columns: 540px 1fr; gap: 36px; align-items: center;
  }
  .brand { display: flex; align-items: center; gap: 12px; margin-bottom: 28px; }
  .mark {
    width: 44px; height: 44px; border-radius: 13px; background: #ff7a45; color: #1a0f08;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 8px 30px rgba(255, 122, 69, 0.4);
  }
  .brand-name { font-size: 25px; font-weight: 700; letter-spacing: -0.02em; }
  .brand-sub { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; color: #958d80; margin-left: 2px; }
  h1 { margin: 0; font-size: 57px; line-height: 1.06; letter-spacing: -0.035em; font-weight: 700; }
  h1 .accent { color: #ff7a45; }
  .lede { margin: 22px 0 0; font-size: 19px; line-height: 1.5; color: #c9c2b6; max-width: 500px; }
  .chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 26px; }
  .chip {
    font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace;
    border: 1px solid rgba(255,255,255,0.15); background: rgba(255,255,255,0.045);
    color: #c9c2b6; border-radius: 8px; padding: 7px 11px;
  }
  .chip.hot { border-color: rgba(255,122,69,0.45); color: #ffb37a; background: rgba(255,122,69,0.1); }
  .url { margin-top: 26px; font: 14px ui-monospace, SFMono-Regular, Menlo, monospace; color: #7d766b; }
  .shot-wrap { position: relative; }
  .shot-wrap::before {
    content: ""; position: absolute; inset: 20px -10px -24px 20px;
    background: rgba(255, 122, 69, 0.16); filter: blur(44px); border-radius: 28px;
  }
  .shot {
    position: relative; border-radius: 18px; overflow: hidden;
    border: 1px solid rgba(255,255,255,0.16);
    box-shadow: 0 30px 80px rgba(0,0,0,0.55);
    background: #f7f4ef;
    transform: rotate(1.2deg);
  }
  .shot img { display: block; width: 100%; height: auto; }
</style>
</head>
<body>
  <div class="glow"></div>
  <div class="grid"></div>
  <div class="wrap">
    <div>
      <div class="brand">
        <div class="mark">
          <svg width="24" height="24" viewBox="0 0 24 24"><path d="M12 2l2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2z" fill="currentColor"/></svg>
        </div>
        <span class="brand-name">litebuddy</span>
        <span class="brand-sub">v0.1.4</span>
      </div>
      <h1>Your desktop<br>super-agent,<br><span class="accent">one hotkey away.</span></h1>
      <p class="lede">Open-source, local-first desktop AI agent. No sign-up, no cloud VM — bring the agent CLI you already use.</p>
      <div class="chips">
        <span class="chip hot">⌥⇧Space</span>
        <span class="chip">macOS</span>
        <span class="chip">Linux</span>
        <span class="chip">Windows</span>
        <span class="chip">24 agents</span>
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
await page.screenshot({ path: OUT });
await browser.close();
unlinkSync(TMP);
console.log(`saved ${OUT}`);
