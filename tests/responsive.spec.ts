// Layout: at every common viewport (incl. a compact 500x375 desktop window and phones in landscape),
// the talk button and its caption are fully visible and the page never scrolls.
import { test, expect } from '@playwright/test';
import { addMember, cleanupTeam, createTeam, joinUI, pickGroup, useTeam } from './helpers';

const SIZES: [string, number, number][] = [
  ['compact window', 500, 375],
  ['phone landscape', 844, 390],
  ['short desktop', 1280, 520],
  ['tiny phone', 320, 568],
  ['small phone', 375, 667],
  ['phone', 390, 844],
  ['desktop', 1280, 800],
];

test('talk button fits and nothing scrolls at common viewport sizes', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  // A few (offline) teammates so the grid has realistic content.
  for (const name of ['Maya', 'Alex', 'Leo', 'Mina', 'Sara']) await addMember(T, name);
  const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
  await useTeam(ctx, T.team);
  const page = await ctx.newPage();
  await joinUI(page, T, 'Sam');

  // The group picked (pick bar showing) and an offline person tapped (the explanation line): the tallest state.
  await pickGroup(page, 'Team');
  await page.getByTestId('mate-Maya').click();
  await expect(page.getByTestId('explain')).toBeVisible();

  for (const [label, width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const ptt = r('[data-testid=ptt]');
      const cap = r('[data-testid=caption]');
      const conn = r('[data-testid=conn]');
      const tabs = r('.group-tabs');
      const top = r('.topbar');
      const team = r('[data-testid=team]');
      const inv = r('[data-testid=main-invite]');
      return {
        ptt: ptt.top >= 0 && ptt.bottom <= innerHeight && ptt.left >= 0 && ptt.right <= innerWidth,
        caption: cap.bottom <= innerHeight,
        status: conn.width > 0 && conn.bottom <= innerHeight,
        tabsClear: tabs.height >= 30 && tabs.bottom <= team.top + 1,
        belowHeader: ptt.top >= top.bottom - 1,
        invite: inv.height > 0 && inv.bottom <= innerHeight && inv.right <= innerWidth,
        hScroll: document.documentElement.scrollWidth > innerWidth,
        vScroll: document.documentElement.scrollHeight > innerHeight,
        size: Math.round(ptt.width),
      };
    });
    expect(m, `${label} ${width}x${height}`).toMatchObject({ ptt: true, caption: true, status: true, tabsClear: true, belowHeader: true, invite: true, hScroll: false, vScroll: false });
    expect(m.size, `${label}: button big enough to hold`).toBeGreaterThanOrEqual(110);
  }

  // The round button sits at the bottom of the screen at every size.
  for (const [w, h] of [[320, 568], [375, 667], [390, 844], [1280, 800]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(150);
    const c = await page.evaluate(() => {
      const r = document.querySelector('[data-testid=ptt]')!.getBoundingClientRect();
      return { round: r.width / r.height, gapBelow: innerHeight - r.bottom };
    });
    expect(c.round, `${w}x${h}: round`).toBeLessThan(1.1);
    expect(c.gapBelow, `${w}x${h}: near the bottom`).toBeLessThan(140);
  }

  await cleanupTeam(T);
  await ctx.close();
});
