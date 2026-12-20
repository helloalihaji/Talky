// Screenshots of the main screen at many viewport sizes (needs wrangler dev on :8789 with .dev.vars).
// Usage: node scripts/responsive-shots.mjs <outdir>
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const out = process.argv[2] || 'design/responsive';
mkdirSync(out, { recursive: true });
const base = process.env.BASE || 'http://localhost:8789';
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
async function join(name, color, vp = { width: 500, height: 375 }) {
  const ctx = await browser.newContext({ viewport: vp, colorScheme: 'dark', deviceScaleFactor: 2, permissions: ['microphone'] });
  const p = await ctx.newPage();
  await p.goto(base);
  await p.fill('input[name=name]', name);
  await p.locator('.swatch').nth(color).click();
  await p.fill('input[name=passcode]', 'local-test-passcode');
  await p.click('text=Join team');
  await p.click('[data-testid=go-online]');
  await p.waitForSelector('[data-testid=conn]:has-text("Online")');
  return p;
}
const others = [];
for (const [n, c] of [['Maya', 0], ['Alex', 3], ['Sara', 5], ['Leo', 4], ['Mina', 2]]) others.push(await join(n, c));
await others[4].click('[data-testid=dnd]');
const me = await join('Sam', 1);
await me.waitForTimeout(2500);
await me.click('[data-testid="mate-Alex"]');
// Alex talks to me so the "talking" state is visible too.
await others[1].click('[data-testid="mate-Sam"]');
const sizes = [
  ['compact-window-500x375', 500, 375],
  ['phone-landscape-844x390', 844, 390],
  ['desktop-short-1280x520', 1280, 520],
  ['small-phone-375x667', 375, 667],
  ['tiny-phone-320x568', 320, 568],
  ['phone-390x844', 390, 844],
  ['tablet-768x1024', 768, 1024],
  ['desktop-1280x800', 1280, 800],
];
const b = await others[1].locator('[data-testid=ptt]').boundingBox();
await others[1].mouse.move(b.x + b.width / 2, b.y + b.height / 2);
await others[1].mouse.down();
for (const [name, w, h] of sizes) {
  await me.setViewportSize({ width: w, height: h });
  await me.waitForTimeout(400);
  const overflow = await me.evaluate(() => {
    const ptt = document.querySelector('[data-testid=ptt]').getBoundingClientRect();
    const cap = document.querySelector('[data-testid=caption]').getBoundingClientRect();
    return { pttVisible: ptt.bottom <= innerHeight && ptt.top >= 0, captionVisible: cap.bottom <= innerHeight, hScroll: document.documentElement.scrollWidth > innerWidth, vScroll: document.documentElement.scrollHeight > innerHeight, ptt: Math.round(ptt.width) };
  });
  console.log(name.padEnd(28), JSON.stringify(overflow));
  await me.screenshot({ path: `${out}/${name}.png` });
}
await others[1].mouse.up();
for (const p of [...others, me]) await p.evaluate(async () => { const s = JSON.parse(localStorage.getItem('talky.session')); await fetch('/api/me', { method: 'DELETE', headers: { Authorization: `Bearer ${s.token}` } }); });
await browser.close();
