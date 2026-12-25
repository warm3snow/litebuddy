// Captures the README hero image from the landing page's hero visual.
// Usage: bun run scripts/capture-hero.mjs
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const ROOT = new URL('..', import.meta.url).pathname;
const SITE = `${ROOT}site`;
const OUT = `${SITE}/screenshots/hero.png`;

const chromePath = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const launchOptions = existsSync(chromePath) ? { executablePath: chromePath } : { channel: 'chrome' };
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 2, colorScheme: 'dark' });
const page = await context.newPage();
await page.goto(`file://${SITE}/index.html`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.locator('.hero-visual').screenshot({ path: OUT });
await browser.close();
console.log(`saved ${OUT}`);
