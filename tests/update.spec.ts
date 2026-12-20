// After a reconnect, a client running an outdated cached build offers a one-tap update.
import { test, expect } from '@playwright/test';
import { leave, newTeam, useTeam, createTeam, cleanupTeam, joinUI } from './helpers';

test('outdated app shows "new version" banner after reconnect', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  const TEAM = T.team;
  const ctx = await browser.newContext({ baseURL, permissions: ['microphone'], serviceWorkers: 'block' });
  await useTeam(ctx, TEAM);
  const page = await ctx.newPage();
  await joinUI(page, T, `Upd-${Math.random().toString(36).slice(2, 6)}`);
  await expect(page.getByTestId('update')).toHaveCount(0); // same build: no banner

  // Pretend a new build was deployed: the update check now sees a different script name.
  await page.route('**/', async (route) => {
    if (route.request().resourceType() !== 'fetch') return route.continue();
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replace(/\/assets\/index-[\w-]+\.js/, '/assets/index-NEWBUILD.js') });
  });
  await page.evaluate(() => (window.talky as unknown as { ws: WebSocket }).ws.close());
  await expect(page.getByTestId('update')).toBeVisible({ timeout: 20_000 });

  await cleanupTeam(T);
  await ctx.close();
});
