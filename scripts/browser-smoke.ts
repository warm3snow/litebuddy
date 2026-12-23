import { existsSync } from 'node:fs';
import { BrowserSession, buildBrowserTools } from '../daemon/src/tools/browser';

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const frames: string[] = [];
const session = new BrowserSession({
  headless: true,
  channel: existsSync(chrome) ? 'chrome' : undefined,
  onFrame: (f) => frames.push(f.caption),
});

try {
  const open = await session.open('https://example.com');
  console.log('opened:', open);
  const snap = await session.snapshot();
  if (!snap.includes('Example Domain')) throw new Error('snapshot missing Example Domain');
  console.log('snapshot len:', snap.length);
  const text = await session.extract();
  if (text.length < 20 || !/domain/i.test(text)) throw new Error('unexpected extract content');
  console.log('extract len:', text.length);
  const shot = await session.screenshot();
  if (!existsSync(shot.path)) throw new Error('screenshot file missing');
  console.log('screenshot:', shot.path);
  const tabs = await session.tabs('list');
  console.log('tabs:', tabs);
  console.log('frames:', frames.length, frames[0]);
  console.log('tools:', buildBrowserTools(session).map((t) => t.name).join(','));
  console.log('BROWSER SMOKE PASSED');
} finally {
  await session.close();
}
