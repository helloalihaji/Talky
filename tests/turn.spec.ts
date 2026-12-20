// TURN relay: (1) unit test of credential minting, (2) end-to-end voice forced through TURN
// (runs only when the server has TURN_KEY_ID / TURN_KEY_API_TOKEN set).
import { test, expect, type Page } from '@playwright/test';
import { leave, newTeam, useTeam, createTeam, cleanupTeam, joinUI } from './helpers';
import { iceServers } from '../worker/turn';
import type { Env } from '../worker/env';

test('Worker mints short-lived TURN credentials and drops browser-blocked port 53', async () => {
  const realFetch = globalThis.fetch;
  let call: { url: string; init: RequestInit } | null = null;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    call = { url, init };
    return Response.json(
      {
        iceServers: [
          { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
          {
            urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
            username: 'u',
            credential: 'c',
          },
        ],
      },
      { status: 201 },
    );
  }) as unknown as typeof fetch;
  try {
    const servers = await iceServers({ TURN_KEY_ID: 'key123', TURN_KEY_API_TOKEN: 'tok' } as Env);
    expect(call!.url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/key123/credentials/generate-ice-servers');
    expect(new Headers(call!.init.headers).get('authorization')).toBe('Bearer tok');
    expect(JSON.parse(call!.init.body as string).ttl).toBeLessThanOrEqual(48 * 3600);
    const urls = servers.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
    expect(urls).toContain('stun:stun.l.google.com:19302');
    expect(urls).toContain('turns:turn.cloudflare.com:443?transport=tcp');
    expect(urls.some((u) => /:53(\?|$)/.test(u))).toBe(false);
    expect(servers.find((s) => s.username === 'u')?.credential).toBe('c');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('voice flows when every connection is forced through the TURN relay', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const health = await (await fetch(`${baseURL}/api/health`)).json();
  test.skip(!health.turn, 'TURN is not configured on this server (TURN_KEY_ID / TURN_KEY_API_TOKEN)');

  const run = Math.random().toString(36).slice(2, 6);
  const T = await createTeam(baseURL);
  const TEAM = T.team;
  const pages: Page[] = [];
  const tokens: string[] = [];
  try {
    for (const name of [`Rex-${run}`, `Rio-${run}`]) {
      const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
      await ctx.addInitScript(() => localStorage.setItem('talky.forceRelay', 'true'));
      await useTeam(ctx, TEAM);
      const page = await ctx.newPage();
      await joinUI(page, T, name);
      tokens.push(await page.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token));
      pages.push(page);
    }
    const [a, b] = pages;
    await expect.poll(async () => (await a.evaluate(() => window.talky!.routes()))[`Rio-${run}`], { timeout: 30_000 }).toBe('relay');
    await a.getByTestId(`mate-Rio-${run}`).click();
    const before = await b.evaluate((n) => window.talky!.inboundBytes().then((x) => x[n] ?? 0), `Rex-${run}`);
    const box = (await a.getByTestId('ptt').boundingBox())!;
    await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await a.mouse.down();
    await a.waitForTimeout(2500);
    await a.mouse.up();
    const after = await b.evaluate((n) => window.talky!.inboundBytes().then((x) => x[n] ?? 0), `Rex-${run}`);
    console.log(`via TURN: +${after - before} bytes`);
    expect(after - before).toBeGreaterThan(2000);
  } finally {
    await cleanupTeam(T);
    for (const t of tokens) await leave(baseURL, TEAM, t);
    for (const p of pages) await p.context().close();
  }
});
