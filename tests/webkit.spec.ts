// Cross-browser: Chromium (Chrome/Edge/Android engine) <-> WebKit (Safari/iPhone engine).
// Voice must arrive and the receiving <audio> element must actually be playing, in both directions.
import { test, expect, chromium, webkit, type Page } from '@playwright/test';
import { leave, newTeam, useTeam, createTeam, cleanupTeam, joinUI } from './helpers';

test('Chrome ⇄ Safari engine: voice arrives and plays both ways', async ({}, info) => {
  const baseURL = info.project.use.baseURL!;
  const run = Math.random().toString(36).slice(2, 6);
  const T = await createTeam(baseURL);
  const TEAM = T.team;
  const cName = `Cro-${run}`;
  const wName = `Saf-${run}`;
  const cb = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const wb = await webkit.launch();
  const pages: Page[] = [];
  try {
    for (const [b, name] of [[cb, cName], [wb, wName]] as const) {
      const ctx = await b.newContext({ baseURL, permissions: ['microphone'] });
      await useTeam(ctx, TEAM);
      const page = await ctx.newPage();
      await joinUI(page, T, name);
      pages.push(page);
    }
    const [c, w] = pages;
    for (const p of pages)
      await expect.poll(() => p.evaluate(() => window.talky!.snapshot().peers.every((x) => x.state === 'connected') && window.talky!.snapshot().peers.length === 1), { timeout: 30_000 }).toBe(true);

    const talk = async (from: Page, fromName: string, to: Page, toName: string) => {
      await from.getByTestId(`mate-${toName}`).click();
      const before = await to.evaluate((n) => window.talky!.inboundBytes().then((x) => x[n] ?? 0), fromName);
      const box = (await from.getByTestId('ptt').boundingBox())!;
      await from.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await from.mouse.down();
      await from.waitForTimeout(2500);
      const after = await to.evaluate((n) => window.talky!.inboundBytes().then((x) => x[n] ?? 0), fromName);
      const playing = await to.evaluate(() => [...document.querySelectorAll('audio[data-peer]')].some((a) => !a.paused && a.readyState >= 2));
      await from.mouse.up();
      console.log(`${fromName} -> ${toName}: +${after - before} bytes, playing=${playing}`);
      expect(after - before).toBeGreaterThan(2000);
      expect(playing).toBe(true);
    };
    await talk(c, cName, w, wName);
    await talk(w, wName, c, cName);
  } finally {
    await cleanupTeam(T);
    for (const p of pages) {
      const token = await p.evaluate(() => JSON.parse(localStorage.getItem('talky.session') || 'null')?.token).catch(() => null);
      if (token) await leave(baseURL, TEAM, token);
    }
    await cb.close();
    await wb.close();
  }
});
