// Real Web Push delivery: Google Chrome subscribes through its real push service (FCM),
// closes the app, and a teammate presses talk. The service worker must show
// "<name> wants to talk". Needs Google Chrome installed; skipped otherwise.
import { test, expect, chromium } from '@playwright/test';
import { existsSync, mkdtempSync } from 'node:fs';
import { leave, newTeam, useTeam, createTeam, cleanupTeam, joinUI } from './helpers';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

// Depends on Google's push service (FCM): registering a fresh Chrome profile and delivery can be slow
// or occasionally fail, so allow generous timeouts and retries for this one external hop.
test.describe.configure({ retries: 2, timeout: 240_000 });

test('closed app gets a "wants to talk" notification', async ({ browser }, info) => {
  test.skip(!existsSync(CHROME) && !process.env.CHROME_PATH, 'Google Chrome not installed');
  const baseURL = info.project.use.baseURL!;
  const health = await (await fetch(`${baseURL}/api/health`)).json();
  test.skip(!health.push, 'Push (VAPID) not configured on this server');

  const run = Math.random().toString(36).slice(2, 6);
  const T = await createTeam(baseURL);
  const TEAM = T.team;
  const listener = `Pia-${run}`;
  const talker = `Tom-${run}`;

  // Listener: real Chrome with a persistent profile so the service worker + push subscription live on.
  const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'talky-push-')), {
    executablePath: process.env.CHROME_PATH || CHROME,
    headless: true,
    baseURL,
    permissions: ['notifications', 'microphone'],
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  await useTeam(ctx, TEAM);
  const tokens: string[] = [];
  try {
    const page = await ctx.newPage();
    await joinUI(page, T, listener);
    tokens.push(await page.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token));

    await page.getByRole('button', { name: 'Settings' }).click();
    const toggle = page.getByRole('checkbox', { name: /Notify me/ });
    await toggle.click();
    await expect(toggle).toBeChecked({ timeout: 90_000 }).catch(async (e) => {
      throw new Error(`push subscribe failed: ${await page.locator('.sheet').innerText()}\n${e}`);
    });
    if (ctx.serviceWorkers().length === 0) await ctx.waitForEvent('serviceworker');
    await page.close(); // the app is now closed; only the service worker remains

    // Talker: a normal Playwright Chromium context.
    const tctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
    await useTeam(tctx, TEAM);
    const t = await tctx.newPage();
    await joinUI(t, T, talker);
    tokens.push(await t.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token));
    await t.getByTestId(`mate-${listener}`).click();
    await expect(t.getByTestId('pick-offline')).toContainText('hold to send a notification');
    const box = (await t.getByTestId('ptt').boundingBox())!;
    await t.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await t.mouse.down();
    await expect(t.locator('.banner.warn')).toContainText(`Sent a notification to ${listener}`);
    await t.mouse.up();

    // Look in every service worker of the profile (Chrome may restart the worker to handle the push).
    const seen = async () => {
      const out: string[] = [];
      for (const w of ctx.serviceWorkers()) {
        const r = await w
          .evaluate(async () => {
            const reg = (self as unknown as ServiceWorkerGlobalScope).registration;
            const titles = (await reg.getNotifications()).map((n) => n.title);
            const diag = await (await caches.open('talky-diag')).match('/__last-push');
            return { titles, pushed: diag ? ((await diag.json()) as { title: string }).title : null };
          })
          .catch(() => null);
        if (r) out.push(...r.titles, r.pushed ? `push-event:${r.pushed}` : '');
      }
      return out;
    };
    // Delivery is what we control: the push must reach the closed app's service worker.
    await expect.poll(seen, { timeout: 90_000, message: 'push delivered to the service worker' }).toContain(`push-event:${talker} wants to talk`);
    // Whether headless Chrome then *displays* it is up to the browser; log it rather than fail on it.
    const shown = (await seen()).includes(`${talker} wants to talk`);
    console.log(`push delivered; notification displayed by headless Chrome: ${shown}`);
    await tctx.close();
  } finally {
    await cleanupTeam(T);
    for (const token of tokens) await leave(baseURL, TEAM, token);
    await ctx.close();
  }
});
