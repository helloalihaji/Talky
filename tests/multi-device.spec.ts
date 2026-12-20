// One person signed in on two devices: talking on one must never play (or ring) on the other.
// Their own devices are never connected to each other, so there is no path for the voice at all.
import { test, expect, type Page } from '@playwright/test';
import { addMember, cleanupTeam, createTeam, ensureOnline, joinUI, pickGroup, pickPerson, useTeam } from './helpers';

const run = Math.random().toString(36).slice(2, 6);

test('talking on one of your devices is not heard on your other devices; teammates hear it once', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const T = await createTeam(baseURL);
  const X = `Xan-${run}`;
  const Y = `Yas-${run}`;
  const tokenX = await addMember(T, X);
  const member = await (await fetch(`${baseURL}/api/me?team=${T.team}`, { headers: { Authorization: `Bearer ${tokenX}` } })).json();

  // X on two devices (same person, two app instances).
  const device = async (): Promise<Page> => {
    const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
    await useTeam(ctx, T.team);
    await ctx.addInitScript((s) => localStorage.setItem('talky.session', s), JSON.stringify({ token: tokenX, member: member.member }));
    const page = await ctx.newPage();
    await page.goto('/');
    await ensureOnline(page);
    return page;
  };
  const x1 = await device();
  const x2 = await device();
  // Y, a teammate.
  const yCtx = await browser.newContext({ baseURL, permissions: ['microphone'] });
  await useTeam(yCtx, T.team);
  const y = await yCtx.newPage();
  await joinUI(y, T, Y);

  const peers = (p: Page) => p.evaluate(() => window.talky!.snapshot().peers);
  const connected = async (p: Page, n: number) =>
    expect.poll(async () => (await peers(p)).filter((x) => x.state === 'connected').length, { timeout: 20_000 }).toBe(n);
  await connected(x1, 1); // only Y — not X's other device
  await connected(x2, 1);
  await connected(y, 2); // both of X's devices
  expect((await peers(x1)).map((p) => p.name)).toEqual([Y]);
  expect((await peers(x2)).map((p) => p.name)).toEqual([Y]);

  const sounds = (p: Page) => p.evaluate(() => (window as unknown as { talkySounds?: { kind: string }[] }).talkySounds?.length ?? 0);
  const x2Sounds = await sounds(x2);
  const yFromX0 = await y.evaluate(() => window.talky!.inboundBytes());

  // X talks to the whole group from device 1.
  await pickGroup(x1, 'Team');
  const box = (await x1.getByTestId('ptt').boundingBox())!;
  await x1.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await x1.mouse.down();
  await expect(y.getByTestId('incoming')).toContainText(`${X} is talking to Team`);
  await x1.waitForTimeout(2500);
  // Device 2: nothing incoming, no doorbell, no audio element for X's device 1, no peer to it at all.
  expect(await x2.evaluate(() => window.talky!.incoming.size)).toBe(0);
  await expect(x2.getByTestId('incoming')).not.toHaveClass(/live/);
  expect(await x2.evaluate(() => document.querySelectorAll('audio[data-peer]').length)).toBe(1); // just Y's
  expect(await sounds(x2)).toBe(x2Sounds);
  await x1.mouse.up();

  // Y heard X — from device 1 only (device 2 sent nothing).
  const yFromX1 = await y.evaluate(() => window.talky!.inboundBytes());
  expect(yFromX1[X] - (yFromX0[X] ?? 0)).toBeGreaterThan(2000);
  const perPeer = await y.evaluate(async () => {
    const out: number[] = [];
    for (const p of window.talky!.peers.values()) {
      let b = 0;
      (await p.pc.getStats()).forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') b += r.bytesReceived ?? 0;
      });
      out.push(b);
    }
    return out.sort((a, b) => a - b);
  });
  expect(perPeer[0]).toBeLessThan(500); // device 2's connection carried (almost) no audio
  expect(perPeer[1]).toBeGreaterThan(2000);

  // The server also refuses to pass connection messages between X's own devices, even if a client tries.
  const x1pid = await x1.evaluate(() => window.talky!.me!.pid);
  await x2.evaluate((to) => (window.talky as unknown as { send: (m: unknown) => void }).send({ t: 'signal', to, d: { s: 1 } }), x1pid);
  await x1.waitForTimeout(500);
  expect((await peers(x1)).map((p) => p.name)).toEqual([Y]);

  // ---- Voices for X play only on the device X last talked on.
  const hold = async (p: Page, ms = 2500) => {
    const b = (await p.getByTestId('ptt').boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.waitForTimeout(ms);
    await p.mouse.up();
  };
  const fromY = (p: Page) => (p.isClosed() ? Promise.resolve(0) : p.evaluate((n) => window.talky!.inboundBytes().then((x) => x[n] ?? 0), Y));
  const incomingOn = (p: Page) => (p.isClosed() ? Promise.resolve(0) : p.evaluate(() => window.talky!.incoming.size));
  /** Y talks to X alone; returns how much of Y's voice each of X's devices received, and which one showed it. */
  const yTalksToX = async () => {
    const [b1, b2] = [await fromY(x1), await fromY(x2)];
    const box2 = (await y.getByTestId('ptt').boundingBox())!;
    await y.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
    await y.mouse.down();
    await y.waitForTimeout(1500);
    const shown = [await incomingOn(x1), await incomingOn(x2)];
    await y.waitForTimeout(1000);
    await y.mouse.up();
    return { x1: (await fromY(x1)) - b1, x2: (await fromY(x2)) - b2, shown };
  };
  await pickPerson(y, X);
  await expect(y.getByTestId('caption')).toContainText(`Hold to talk to ${X}`);

  // X last talked on device 1 → Y's voice reaches device 1 only; device 2 says where it plays.
  await expect(x2.getByTestId('playing-elsewhere')).toBeVisible();
  await expect(x1.getByTestId('playing-elsewhere')).toHaveCount(0);
  let r = await yTalksToX();
  expect(r.x1).toBeGreaterThan(2000);
  expect(r.x2).toBeLessThan(500);
  expect(r.shown).toEqual([1, 0]);

  // X switches: talks on device 2 → now device 2 plays, device 1 doesn't.
  await pickGroup(x2, 'Team');
  await hold(x2, 800);
  await expect(x1.getByTestId('playing-elsewhere')).toBeVisible();
  await expect(x2.getByTestId('playing-elsewhere')).toHaveCount(0);
  r = await yTalksToX();
  expect(r.x2).toBeGreaterThan(2000);
  expect(r.x1).toBeLessThan(500);
  expect(r.shown).toEqual([0, 1]);

  // "Play here" on device 1 switches back without talking.
  await x1.getByTestId('play-here').click();
  await expect(x2.getByTestId('playing-elsewhere')).toBeVisible();
  r = await yTalksToX();
  expect(r.x1).toBeGreaterThan(2000);
  expect(r.x2).toBeLessThan(500);

  // The active device goes offline → the other one plays again by itself.
  await x1.context().close();
  await expect(x2.getByTestId('playing-elsewhere')).toHaveCount(0, { timeout: 20_000 });
  r = await yTalksToX();
  expect(r.x2).toBeGreaterThan(2000);
  expect(r.shown[1]).toBe(1);

  for (const p of [x2, y]) await p.context().close();
  await cleanupTeam(T);
});
