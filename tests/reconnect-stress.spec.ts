// Regression test for one-way / dead audio after everyone reconnects at once (what a deploy does).
// 3 teammates; their signalling sockets drop together (staggered up to 1.5 s), 8 times.
// After each round every pair must be connected again and voice must flow in all 6 directions.
import { test, expect, type Page } from '@playwright/test';
import { leave, newTeam, useTeam, createTeam, cleanupTeam, joinUI } from './helpers';

test('mass reconnect never leaves a pair with one-way or dead audio', async ({ browser }, info) => {
  test.setTimeout(300_000);
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  const TEAM = T.team;
  const run = Math.random().toString(36).slice(2, 6);
  const names = [`Ali-${run}`, `Sam-${run}`, `Dor-${run}`];
  const pages: Record<string, Page> = {};
  try {
    for (const n of names) {
      const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
      await useTeam(ctx, TEAM);
      const p = await ctx.newPage();
      await joinUI(p, T, n);
      pages[n] = p;
    }
    const allUp = async () => {
      for (const n of names) {
        const ok = await pages[n].evaluate(() => {
          const s = window.talky!.snapshot();
          return s.conn === 'online' && s.peers.length === 2 && s.peers.every((p) => p.state === 'connected');
        });
        if (!ok) return false;
      }
      return true;
    };
    const bytes = (p: Page, from: string) => p.evaluate((f) => window.talky!.inboundBytes().then((x) => x[f] ?? 0), from);
    const broken = async () => {
      const bad: string[] = [];
      for (const from of names) {
        const before: Record<string, number> = {};
        for (const to of names) if (to !== from) before[to] = await bytes(pages[to], from);
        await pages[from].evaluate(() => window.talky!.startTalk(`g:${window.talky!.groups[0].id}`));
        await pages[from].waitForTimeout(1500);
        for (const to of names) if (to !== from && (await bytes(pages[to], from)) - before[to] < 1000) bad.push(`${from}->${to}`);
        await pages[from].evaluate(() => window.talky!.stopTalk());
      }
      return bad;
    };

    await expect.poll(allUp, { timeout: 30_000 }).toBe(true);
    expect(await broken()).toEqual([]);
    for (let round = 1; round <= 8; round++) {
      await Promise.all(
        names.map((n) =>
          new Promise((r) => setTimeout(r, round % 2 ? Math.random() * 1500 : 0)).then(() =>
            pages[n].evaluate(() => (window.talky as unknown as { ws: WebSocket | null }).ws?.close()),
          ),
        ),
      );
      await pages[names[0]].waitForTimeout(300);
      await expect.poll(allUp, { timeout: 15_000, message: `round ${round}: all pairs connected` }).toBe(true);
      await pages[names[0]].waitForTimeout(1500); // must *stay* connected (no late rebuilds)
      expect(await allUp(), `round ${round}: still connected`).toBe(true);
      expect(await broken(), `round ${round}: directions without audio`).toEqual([]);
    }
  } finally {
    await cleanupTeam(T);
    for (const p of Object.values(pages)) {
      const token = await p.evaluate(() => JSON.parse(localStorage.getItem('talky.session') || 'null')?.token).catch(() => null);
      if (token) await leave(baseURL, TEAM, token);
      await p.context().close();
    }
  }
});
