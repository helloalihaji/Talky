// Nudge: ask an offline teammate (with notifications on) to come online; 🔔 shows who can be reached.
import { test, expect } from '@playwright/test';
import { cleanupTeam, createTeam, joinUI, useTeam, pickGroup, pickPerson } from './helpers';

test('🔔 marks reachable people; Nudge sends a "come online" notification, rate-limited', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const health = await (await fetch(`${baseURL}/api/health`)).json();
  test.skip(!health.push, 'Push (VAPID) not configured on this server');
  const T = await createTeam(baseURL);
  const run = Math.random().toString(36).slice(2, 6);
  const [A, B, C] = [`Ari-${run}`, `Bea-${run}`, `Cal-${run}`];
  const pages = [];
  try {
    for (const n of [A, B, C]) {
      const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
      await useTeam(ctx, T.team);
      const p = await ctx.newPage();
      await joinUI(p, T, n);
      pages.push(p);
    }
    const [a, b, c] = pages;
    // B has notifications on (a stand-in subscription: delivery itself is covered by push-e2e).
    await b.evaluate(() =>
      window.talky!.sendPushSub({
        endpoint: 'https://push.invalid/talky-test',
        keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' },
      } as PushSubscriptionJSON),
    );
    await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-push', 'true');
    await expect(a.getByTestId(`mate-${B}`).locator('.bell')).toHaveCount(0); // no bell icon on avatars

    // Do not disturb: C (online, no notifications) can still be asked to switch it off, in the app.
    await c.getByTestId('dnd').click();
    await expect(a.getByTestId(`mate-${C}`)).toHaveAttribute('data-status', 'dnd');
    await pickPerson(a, C); // can't be picked: says why, and offers to ask
    await expect(a.getByTestId(`mate-${C}`)).toHaveAttribute('aria-pressed', 'false');
    await expect(a.getByTestId('explain')).toContainText(`${C} is on Do not disturb`);
    await expect(a.getByTestId('ptt')).toBeDisabled();
    await expect(a.getByTestId('nudge')).toContainText(`Ask ${C} to turn off DND`);
    await a.getByTestId('nudge').click();
    await expect(a.getByTestId('nudge-result')).toContainText(`Asked ${C} to turn off DND`);
    await expect(c.getByTestId('nudged-banner')).toContainText(`${A} wants to talk to you`);
    await c.getByTestId('nudged-available').click();
    await expect(c.getByTestId('nudged-banner')).toHaveCount(0);
    await expect(a.getByTestId(`mate-${C}`)).toHaveAttribute('data-status', 'available');
    await pickPerson(a, C); // C is Available again: A can pick C and talk
    await expect(a.getByTestId('ptt')).toBeEnabled();
    await expect(a.getByTestId('caption')).toContainText(`Hold to talk to ${C}`);

    await b.context().close();
    await c.context().close();
    await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-online', 'false');

    // Talking to the whole group doesn't notify offline members…
    await pickGroup(a, 'Team');
    const box = (await a.getByTestId('ptt').boundingBox())!;
    await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await a.mouse.down();
    await a.waitForTimeout(1200);
    await a.mouse.up();
    await expect(a.locator('.banner.warn', { hasText: 'Sent a notification' })).toHaveCount(0);
    // …talking to that one person does.
    await pickPerson(a, B);
    await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await a.mouse.down();
    await expect(a.locator('.banner.warn')).toContainText(`Sent a notification to ${B}`);
    await a.mouse.up();

    await a.getByTestId('tab-sound').click(); // 🔔 Nudge is the first choice in the Sound row
    await expect(a.getByTestId('center-nudge')).toBeVisible();
    await a.getByTestId('center-nudge').click();
    await expect(a.getByTestId('nudge-result')).toContainText(`Nudged ${B}`);
    await expect(a.getByTestId('nudge-result')).toHaveCount(0, { timeout: 6000 }); // message fades
    await a.getByTestId('center-nudge').click(); // again within a minute: rate-limited
    await expect(a.getByTestId('nudge-result')).toContainText('a moment ago');

    // C (offline) has no notifications: can't be picked, and an explanation instead of a Nudge button.
    await pickPerson(a, C);
    await expect(a.getByTestId('nudge')).toHaveCount(0);
    await expect(a.getByTestId('explain')).toContainText('notifications off');
    await expect(a.getByTestId('center-nudge')).toBeDisabled(); // nobody picked who could be nudged
    await a.getByTestId('tab-talk').click();
  } finally {
    await cleanupTeam(T);
    for (const p of pages) await p.context().close().catch(() => {});
  }
});

test('Away (Talky in the background): nudge rings the doorbell and says "Come to Talky!" there', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  const run = Math.random().toString(36).slice(2, 6);
  const [A, B] = [`Amy-${run}`, `Bob-${run}`];
  const pages = [];
  try {
    for (const n of [A, B]) {
      const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
      await useTeam(ctx, T.team);
      const p = await ctx.newPage();
      await joinUI(p, T, n);
      pages.push(p);
    }
    const [a, b] = pages;
    // Record what B's device would say out loud.
    await b.evaluate(() => {
      (window as unknown as { said: string[] }).said = [];
      speechSynthesis.speak = (u: SpeechSynthesisUtterance) => void (window as unknown as { said: string[] }).said.push(u.text);
    });
    // B switches to another tab / minimises Talky.
    await b.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-away', 'true');
    await expect(a.getByTestId(`mate-${B}`)).toContainText('Away');

    await pickPerson(a, B);
    await expect(a.getByTestId('ptt')).toBeEnabled(); // still reachable live
    await a.getByTestId('tab-sound').click();
    await a.getByTestId('center-nudge').click();
    await expect(a.getByTestId('nudge-result')).toContainText(`Nudged ${B}`);
    await expect(b.getByTestId('nudged-banner')).toContainText(`${A} asked you to come online`);
    await expect.poll(() => b.evaluate(() => (window as unknown as { said: string[] }).said), { timeout: 5000 }).toContain('Come to Talky!');

    // Back in front: no longer Away.
    await b.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-away', 'false');
  } finally {
    await cleanupTeam(T);
    for (const p of pages) await p.context().close().catch(() => {});
  }
});
