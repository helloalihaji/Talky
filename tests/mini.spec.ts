// Tiny desktop windows: 96 × 96 is just the Hold button; 96 px wide and tall is one column of groups and people.
import { test, expect, type Page } from '@playwright/test';
import { cleanupTeam, createTeam, joinUI, useTeam } from './helpers';

const run = Math.random().toString(36).slice(2, 6);

test('tiny windows: 96 × 96 is just the button and talks; a 96-px column lists groups and people to pick', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  const A = `Ann-${run}`;
  const B = `Ben-${run}`;
  const mk = async (name: string, width: number, height: number) => {
    const ctx = await browser.newContext({ baseURL, permissions: ['microphone'], viewport: { width, height } });
    await useTeam(ctx, T.team);
    const p = await ctx.newPage();
    await joinUI(p, T, name);
    return p;
  };
  const b = await mk(B, 390, 844);
  const a = await mk(A, 96, 600);
  const bytes = (p: Page, from: string) => p.evaluate((f) => window.talky!.inboundBytes().then((x) => x[f] ?? 0), from);
  await expect.poll(() => a.evaluate(() => window.talky!.snapshot().peers.every((x) => x.state === 'connected') && window.talky!.snapshot().peers.length === 1), { timeout: 20_000 }).toBe(true);

  // Column: the button on top, then groups, then people; nothing scrolls sideways.
  await expect(a.getByTestId('mini')).toHaveClass(/mini-column/);
  await expect(a.getByTestId('mini-who')).toHaveText('Pick someone');
  await expect(a.getByTestId('group-Team')).toBeVisible();
  await a.getByTestId(`mate-${B}`).click();
  await expect(a.getByTestId('mini-who')).toHaveText(B);
  expect(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const box = (await a.getByTestId('ptt').boundingBox())!;
  expect(box.width).toBeGreaterThan(40);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(96);
  const b0 = await bytes(b, A);
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await expect(a.getByTestId('mini-who')).toContainText(`Talking to ${B}`);
  await expect(b.getByTestId('incoming')).toContainText(`${A} is talking to you`);
  await a.waitForTimeout(2000);
  await a.mouse.up();
  expect((await bytes(b, A)) - b0).toBeGreaterThan(2000);

  // B answers: A's tiny window shows it.
  await b.getByTestId(`mate-${A}`).click();
  const bb = (await b.getByTestId('ptt').boundingBox())!;
  await b.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await b.mouse.down();
  await expect(a.getByTestId('mini-who')).toContainText(`${B} → you`);
  await expect(a.getByTestId('ptt')).toHaveClass(/ptt-in/);
  await expect(a.getByTestId('ptt')).toBeVisible();
  await b.mouse.up();

  // 96 × 96: just the button (with who hears you on its edge), and it still talks.
  await a.setViewportSize({ width: 96, height: 96 });
  await expect(a.getByTestId('mini')).toHaveClass(/mini-button/);
  await expect(a.getByTestId('team')).toHaveCount(0);
  await expect(a.locator('.hear-ring .ring-av')).toHaveCount(1);
  const small = (await a.getByTestId('ptt').boundingBox())!;
  expect(small.y).toBeGreaterThanOrEqual(0);
  expect(small.y + small.height).toBeLessThanOrEqual(96);
  expect(await a.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const b1 = await bytes(b, A);
  await a.keyboard.down('Space');
  await a.waitForTimeout(2000);
  await a.keyboard.up('Space');
  expect((await bytes(b, A)) - b1).toBeGreaterThan(2000);
  // Do not disturb from the tiny dot.
  await a.getByTestId('dnd').click();
  await expect(b.getByTestId(`mate-${A}`)).toHaveAttribute('data-status', 'dnd');
  await a.getByTestId('dnd').click();

  // Bigger again: the normal screen.
  await a.setViewportSize({ width: 390, height: 844 });
  await expect(a.getByTestId('mini')).toHaveCount(0);
  await expect(a.getByTestId('groups')).toBeVisible();

  for (const p of [a, b]) await p.context().close();
  await cleanupTeam(T);
});
