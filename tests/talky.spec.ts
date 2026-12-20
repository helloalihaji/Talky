// End-to-end test: three teammates in three isolated browser contexts, real WebRTC between them.
// Chromium's fake microphone produces a test tone, so "audio arrived" is measured with
// RTCPeerConnection.getStats() inbound-rtp bytesReceived (we cannot listen to it).
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { cleanupTeam, createTeam, joinUI, leave, pickGroup, pickPerson, useTeam, type TestTeam } from './helpers';
import { ensureOnline } from './helpers';

const run = Math.random().toString(36).slice(2, 6);
let T: TestTeam;
let TEAM = '';
const A = `Ann-${run}`;
const B = `Ben-${run}`;
const C = `Cat-${run}`;

interface Mate {
  name: string;
  ctx: BrowserContext;
  page: Page;
}
const mates: Record<string, Mate> = {};

async function goOnline(page: Page) {
  await ensureOnline(page);
}

async function joinAs(browser: Browser, name: string, baseURL: string): Promise<Mate> {
  const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
  await useTeam(ctx, TEAM);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${name}] pageerror`, e.message));
  await joinUI(page, T, name);
  return { name, ctx, page };
}

/** Inbound audio bytes on `listener` coming from teammate `from`. */
async function bytesFrom(listener: Mate, from: string): Promise<number> {
  return listener.page.evaluate(async (n) => (await window.talky!.inboundBytes())[n] ?? 0, from);
}

async function growth(listener: Mate, from: string, ms: number): Promise<number> {
  const before = await bytesFrom(listener, from);
  await listener.page.waitForTimeout(ms);
  return (await bytesFrom(listener, from)) - before;
}

async function allConnected(m: Mate, expectedPeers: number) {
  await expect
    .poll(
      async () => {
        const s = await m.page.evaluate(() => window.talky!.snapshot());
        return s.peers.filter((p) => p.state === 'connected').length;
      },
      { timeout: 30_000, message: `${m.name} peer connections` },
    )
    .toBe(expectedPeers);
}

/** Talk to exactly one person. */
const pick = pickPerson;

async function hold(page: Page) {
  const box = (await page.getByTestId('ptt').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  T = await createTeam(baseURL);
  TEAM = T.team;
  mates.A = await joinAs(browser, A, baseURL);
  mates.B = await joinAs(browser, B, baseURL);
  mates.C = await joinAs(browser, C, baseURL);
});

test.afterAll(async ({}, info) => {
  // Remove the temporary teammates (the throwaway channel is then empty).
  for (const m of Object.values(mates)) {
    const token = await m.page.evaluate(() => JSON.parse(localStorage.getItem('talky.session') || 'null')?.token).catch(() => null);
    if (token) await leave(info.project.use.baseURL!, TEAM, token);
    await m.ctx.close();
  }
  await cleanupTeam(T);
});

test('all three see each other online', async () => {
  for (const [me, others] of [
    ['A', [B, C]],
    ['B', [A, C]],
    ['C', [A, B]],
  ] as const) {
    for (const other of others) {
      await expect(mates[me].page.getByTestId(`mate-${other}`)).toHaveAttribute('data-online', 'true');
    }
    await expect(mates[me].page.getByTestId('group-Team')).toContainText(/2\/\d+ online/);
  }
});

test('peer connections reach "connected"', async () => {
  await allConnected(mates.A, 2);
  await allConnected(mates.B, 2);
  await allConnected(mates.C, 2);
});

test('nothing is sent while nobody holds the button', async () => {
  expect(await growth(mates.B, A, 1500)).toBe(0);
  expect(await growth(mates.C, A, 0)).toBe(0);
});

test('A holds the button targeting B: B receives audio, C does not; release stops it', async () => {
  const { page } = mates.A;
  await pick(page, B);
  await expect(page.getByTestId('caption')).toContainText(`Hold to talk to ${B}`);

  const b0 = await bytesFrom(mates.B, A);
  const c0 = await bytesFrom(mates.C, A);
  await hold(page);
  await expect(page.getByTestId('ptt')).toHaveClass(/active/);
  // Receiver UI shows who is talking.
  await expect(mates.B.page.getByTestId('incoming')).toContainText(`${A} is talking to you`);
  await expect(mates.B.page.getByTestId(`mate-${A}`)).toHaveClass(/talking/);
  await page.waitForTimeout(3000);
  const b1 = await bytesFrom(mates.B, A);
  const c1 = await bytesFrom(mates.C, A);
  console.log(`while holding: B +${b1 - b0} bytes, C +${c1 - c0} bytes`);
  expect(b1 - b0).toBeGreaterThan(3000);
  expect(c1 - c0).toBe(0);
  await expect(mates.C.page.getByTestId('incoming')).toHaveText('Quiet on the channel');

  await page.mouse.up();
  await expect(page.getByTestId('ptt')).not.toHaveClass(/active/);
  await expect(mates.B.page.getByTestId('incoming')).toHaveText('Quiet on the channel');
  await page.waitForTimeout(800); // let in-flight packets land
  const after = await growth(mates.B, A, 2000);
  console.log(`after release: B +${after} bytes in 2s`);
  expect(after).toBe(0);
});

test('spacebar talks to the whole group; window losing focus stops talking', async () => {
  const { page } = mates.A;
  await pickGroup(page, 'Team');
  const b0 = await bytesFrom(mates.B, A);
  const c0 = await bytesFrom(mates.C, A);
  await page.keyboard.down('Space');
  await expect(page.getByTestId('ptt')).toHaveClass(/active/);
  await expect(mates.C.page.getByTestId('incoming')).toContainText(`${A} is talking to Team`);
  await page.waitForTimeout(2500);
  const b1 = await bytesFrom(mates.B, A);
  const c1 = await bytesFrom(mates.C, A);
  console.log(`everyone: B +${b1 - b0}, C +${c1 - c0}`);
  expect(b1 - b0).toBeGreaterThan(2000);
  expect(c1 - c0).toBeGreaterThan(2000);
  await page.keyboard.up('Space');
  await expect(page.getByTestId('ptt')).not.toHaveClass(/active/);

  // Hold with the mouse, then the window loses focus: talking must stop.
  await hold(page);
  await expect(page.getByTestId('ptt')).toHaveClass(/active/);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(page.getByTestId('ptt')).not.toHaveClass(/active/);
  await page.mouse.up();
});

test('Settings → Connection check shows voice arriving while someone talks', async () => {
  const b = mates.B.page;
  await b.getByRole('button', { name: 'Settings' }).click();
  const check = b.getByTestId('connection-check');
  await expect(check).toContainText(A);
  await expect(check).toContainText('connected');
  await pick(mates.A.page, B);
  await hold(mates.A.page);
  await expect(check.locator('div > div', { hasText: A })).toContainText(/hearing [1-9]\d*\.\d KB\/s/, { timeout: 10_000 });
  await expect(check.locator('div > div', { hasText: A })).toContainText('playing');
  await mates.A.page.mouse.up();
  await b.getByRole('button', { name: 'Back' }).click();
});

test('slide up to lock: keeps talking after letting go, tap to stop; Space + ↑ locks too', async () => {
  const a = mates.A.page;
  const talking = () => a.evaluate(() => Boolean(window.talky!.talking));
  await pick(a, B);
  await expect(a.getByTestId('caption')).toContainText(`Hold to talk to ${B}`);
  const box = (await a.getByTestId('ptt').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await a.mouse.move(cx, cy);
  await a.mouse.down();
  await expect(a.getByTestId('lock-hint')).toBeVisible();
  await a.mouse.move(cx, cy - 35, { steps: 4 }); // not far enough yet
  await expect(a.getByTestId('ptt')).toHaveAttribute('data-locked', 'false');
  await a.mouse.move(cx, cy - 90, { steps: 4 });
  await expect(a.getByTestId('ptt')).toHaveAttribute('data-locked', 'true');
  await a.mouse.up(); // let go: still talking
  await expect(a.getByTestId('lock-hint')).toHaveCount(0);
  await expect(a.getByTestId('caption')).toContainText('locked');
  await expect(a.getByTestId('ptt')).toContainText('Tap to stop');
  await expect(mates.B.page.getByTestId('incoming')).toContainText(`${A} is talking to you`);
  const b0 = await bytesFrom(mates.B, A);
  await a.waitForTimeout(2500);
  expect(await talking()).toBe(true);
  expect((await bytesFrom(mates.B, A)) - b0).toBeGreaterThan(2000);
  // Tap to stop.
  await a.getByTestId('ptt').click();
  await expect.poll(talking).toBe(false);
  await expect(a.getByTestId('ptt')).toHaveAttribute('data-locked', 'false');
  await expect(mates.B.page.getByTestId('incoming')).not.toHaveClass(/live/);

  // Keyboard: hold Space, press ↑ to lock, let go of Space (still talking), Space again to stop.
  await a.keyboard.down('Space');
  await a.keyboard.press('ArrowUp');
  await a.keyboard.up('Space');
  await a.waitForTimeout(600);
  expect(await talking()).toBe(true);
  await expect(a.getByTestId('ptt')).toHaveAttribute('data-locked', 'true');
  await a.keyboard.press('Space');
  await expect.poll(talking).toBe(false);
  await pickGroup(a, 'Team');
});

test('volume buttons: on a phone Talky keeps (silent) media playing so they change Talky\'s volume; never on a computer', async ({ browser }, info) => {
  const state = (p: Page) =>
    p.evaluate(() => {
      const el = document.querySelector<HTMLAudioElement>('audio[data-keepalive]');
      return { exists: Boolean(el), playing: Boolean(el && !el.paused), loop: el?.loop, session: navigator.mediaSession?.playbackState };
    });
  // A computer: nothing (Chrome would otherwise list "Talky · Push to talk" in its media controls).
  await mates.A.page.locator('.brand').click();
  await mates.A.page.waitForTimeout(500);
  expect(await state(mates.A.page)).toMatchObject({ exists: false });

  // A phone: after a tap, the silent stream plays.
  const ctx = await browser.newContext({
    baseURL: info.project.use.baseURL!,
    permissions: ['microphone'],
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36',
  });
  await useTeam(ctx, TEAM);
  const a = await ctx.newPage();
  await joinUI(a, T, `Pho-${run}`);
  await a.locator('.brand').click(); // any tap
  await expect.poll(() => state(a)).toMatchObject({ exists: true, playing: true, loop: true, session: 'playing' });
  // In the background it lets go (no media notification, no battery use)…
  await a.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => (await state(a)).playing).toBe(false);
  // …and takes the buttons back when Talky is in front again.
  await a.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => (await state(a)).playing).toBe(true);
  await leave(info.project.use.baseURL!, TEAM, (await a.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token)) as string);
  await ctx.close();
});

test('Do not disturb blocks talking to that person', async () => {
  await mates.B.page.getByTestId('dnd').click();
  const { page } = mates.A;
  await expect(page.getByTestId(`mate-${B}`)).toHaveAttribute('data-status', 'dnd');
  await pick(page, B); // can't be picked while on DND: says why instead
  await expect(page.getByTestId('explain')).toContainText(`${B} is on Do not disturb`);
  await expect(page.getByTestId('ptt')).toBeDisabled();

  // Even a client that ignores the disabled button cannot reach B: the sender skips DND peers
  // and the server refuses to relay talk-start.
  const b0 = await bytesFrom(mates.B, A);
  await page.evaluate((id) => window.talky!.startTalk(id), await memberId(page, B));
  await page.waitForTimeout(2000);
  expect(await bytesFrom(mates.B, A)).toBe(b0);
  await expect(mates.B.page.getByTestId('incoming')).toHaveText('Quiet on the channel');
  await page.waitForTimeout(500);
  await expect(page.locator('.banner.warn')).toHaveCount(0); // no "is on Do not disturb" banner while talking
  await page.evaluate(() => window.talky!.stopTalk());

  // "Everyone" still reaches C but not B.
  await pickGroup(page, 'Team');
  const b1 = await bytesFrom(mates.B, A);
  const c1 = await bytesFrom(mates.C, A);
  await hold(page);
  await page.waitForTimeout(2500);
  await page.mouse.up();
  expect(await bytesFrom(mates.B, A)).toBe(b1);
  expect((await bytesFrom(mates.C, A)) - c1).toBeGreaterThan(2000);

  await expect(mates.B.page.getByTestId('dnd')).toHaveAttribute('aria-checked', 'true');
  await mates.B.page.getByTestId('dnd').click(); // switch off
  await expect(page.getByTestId(`mate-${B}`)).toHaveAttribute('data-status', 'available');
});

test('opens straight into the app without asking for the mic; the first press asks once, then talks', async ({ browser }, info) => {
  // No microphone permission yet: Talky still starts (no "Tap to go online"), without the mic.
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL! });
  await useTeam(ctx, TEAM);
  await ctx.addInitScript(() => localStorage.setItem('talky.micIdleMs', '4000')); // mic closes after 4 s of quiet here
  const page = await ctx.newPage();
  const D = `Dan-${run}`;
  await joinUI(page, T, D);
  await expect(page.getByTestId('go-online')).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.talky!.mic))).toBe(false);
  await allConnected({ name: D, ctx, page }, 3);
  // First press: the browser grants the mic (Chromium's fake prompt says yes), and the press talks.
  await pick(page, A);
  await expect(page.getByTestId('ptt')).toBeEnabled();
  const a0 = await bytesFrom(mates.A, D);
  await hold(page);
  await expect(mates.A.page.getByTestId('incoming')).toContainText(`${D} is talking to you`);
  await page.waitForTimeout(2500);
  await page.mouse.up();
  expect(await page.evaluate(() => Boolean(window.talky!.mic))).toBe(true);
  expect((await bytesFrom(mates.A, D)) - a0).toBeGreaterThan(2000);

  // Quiet for a while: the microphone closes (no "mic in use" indicator between talks)…
  const micState = () => page.evaluate(() => window.talky!.mic?.readyState ?? 'closed');
  await expect.poll(micState, { timeout: 10_000 }).toBe('closed');
  // …and the next press opens it again and talks straight away.
  const a2 = await bytesFrom(mates.A, D);
  await hold(page);
  await page.waitForTimeout(2500);
  expect(await micState()).toBe('live');
  await page.mouse.up();
  expect((await bytesFrom(mates.A, D)) - a2).toBeGreaterThan(2000);

  // The microphone disconnects: the banner offers Reconnect, which brings it back without reloading.
  await page.evaluate(() => window.talky!.mic!.dispatchEvent(new Event('ended')));
  await expect(page.getByTestId('mic-error')).toContainText('microphone was disconnected');
  const pageId = await page.evaluate(() => (window as unknown as { __id: number }).__id = 42);
  await page.getByTestId('mic-reconnect').click();
  await expect(page.getByTestId('mic-error')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __id: number }).__id)).toBe(pageId); // same page, no reload
  const a1 = await bytesFrom(mates.A, D);
  await hold(page);
  await page.waitForTimeout(2500);
  await page.mouse.up();
  expect((await bytesFrom(mates.A, D)) - a1).toBeGreaterThan(2000);
  await leave(info.project.use.baseURL!, TEAM, (await page.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token)) as string);
  await ctx.close();
});

test('while still connecting, the group area stays empty (no "not in a group" flash)', async ({ browser }, info) => {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, permissions: ['microphone'] });
  await useTeam(ctx, TEAM);
  const token = await mates.A.page.evaluate(() => localStorage.getItem('talky.session'));
  await ctx.addInitScript((t) => localStorage.setItem('talky.session', t!), token);
  const page = await ctx.newPage();
  await page.routeWebSocket(/\/api\/ws/, () => {}); // the server never answers
  await page.goto('/');
  await expect(page.getByTestId('conn')).toHaveText('Connecting');
  await expect(page.getByTestId('team')).toHaveText('');
  await ctx.close();
});

test('keep screen on is on by default (and can be switched off in Settings)', async ({ browser }, info) => {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, permissions: ['microphone'] });
  await useTeam(ctx, TEAM);
  // Record wake-lock requests (headless browsers may refuse the real thing).
  await ctx.addInitScript(() => {
    const w = window as unknown as { wakeCalls: string[] };
    w.wakeCalls = [];
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: (type: string) => (w.wakeCalls.push(type), Promise.resolve({ released: false, release: () => Promise.resolve(), addEventListener() {} })) },
    });
  });
  const page = await ctx.newPage();
  await joinUI(page, T, `Kay-${run}`);
  await expect.poll(() => page.evaluate(() => (window as unknown as { wakeCalls: string[] }).wakeCalls)).toContain('screen');
  await page.getByRole('button', { name: 'Settings' }).click();
  const sw = page.locator('label.toggle-row', { hasText: 'Keep screen on' }).locator('input');
  await expect(sw).toBeChecked();
  await sw.uncheck({ force: true });
  expect(await page.evaluate(() => localStorage.getItem('talky.keepAwake'))).toBe('false');
  await leave(info.project.use.baseURL!, TEAM, (await page.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token)) as string);
  await ctx.close();
});

test('a reload reconnects and talking works again', async () => {
  const c = mates.C;
  await c.page.reload();
  // Remembered on the device and the mic is already allowed: Talky goes online by itself, no tap needed.
  await expect(c.page.getByTestId('conn')).toHaveText('Online', { timeout: 20_000 });
  await expect(c.page.getByTestId('go-online')).toHaveCount(0);
  await expect(mates.A.page.getByTestId(`mate-${C}`)).toHaveAttribute('data-online', 'true');
  await allConnected(c, 2);
  await allConnected(mates.A, 2);
  await allConnected(mates.B, 2);

  await pick(mates.A.page, C);
  const c0 = await bytesFrom(c, A);
  await hold(mates.A.page);
  await mates.A.page.waitForTimeout(2500);
  await mates.A.page.mouse.up();
  const delta = (await bytesFrom(c, A)) - c0;
  console.log(`after reload: C +${delta}`);
  expect(delta).toBeGreaterThan(2000);
});

test('signalling WebSocket drop: reconnects automatically, voice keeps working', async () => {
  const b = mates.B;
  await b.page.evaluate(() => (window.talky as unknown as { ws: WebSocket }).ws.close());
  await expect(b.page.getByTestId('conn')).not.toHaveText('Online');
  await expect(b.page.getByTestId('conn')).toHaveText('Online', { timeout: 20_000 });
  await allConnected(b, 2);
  await allConnected(mates.A, 2);
  await pick(mates.A.page, B);
  const b0 = await bytesFrom(b, A);
  await hold(mates.A.page);
  await mates.A.page.waitForTimeout(2000);
  await mates.A.page.mouse.up();
  expect((await bytesFrom(b, A)) - b0).toBeGreaterThan(1500);
});

test('going offline shows a clear message and recovers when the network returns', async () => {
  const c = mates.C;
  await c.ctx.setOffline(true);
  await expect(c.page.locator('.banner.error')).toContainText('You are offline');
  await expect(c.page.getByTestId('caption')).toContainText('You are offline');
  await c.ctx.setOffline(false);
  await expect(c.page.locator('.banner.error')).toHaveCount(0);
  await expect(c.page.getByTestId('conn')).toHaveText('Online', { timeout: 30_000 });
  await allConnected(c, 2);
});

test('no way in without a link: invite-only screen, bad links and admin codes are refused', async ({ browser }, info) => {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL! });
  await useTeam(ctx, TEAM);
  const page = await ctx.newPage();
  await page.goto('/');
  await expect(page.getByTestId('need-invite')).toContainText('Join with an invite link');
  await expect(page.locator('input[name=name]')).toHaveCount(0);
  // The API refuses a join with no link, and the old passcode field is ignored.
  const noLink = await page.evaluate(async () => {
    const team = JSON.parse(localStorage.getItem('talky.team')!);
    const res = await fetch(`/api/join?team=${team}`, { method: 'POST', body: JSON.stringify({ name: 'Mallory', passcode: 'anything' }) });
    return { status: res.status, body: await res.json() };
  });
  expect(noLink.status).toBe(401);
  expect(noLink.body.error).toContain('invite link');
  // A made-up link.
  await page.goto('/?invite=madeUpLink123');
  await expect(page.getByTestId('need-invite').getByRole('alert')).toContainText('no longer works');
  // A wrong admin code.
  await page.getByTestId('admin-signin').click();
  await page.locator('input[name=name]').fill(`Eve-${run}`);
  await page.locator('input[name=admin-code]').fill('definitely-wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('admin code is not right');
  // And a WebSocket without a valid token is refused.
  const code = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/ws?pid=abcdefghij`, ['talky', 'forged.token']);
        ws.onclose = (e) => resolve(e.code);
      }),
  );
  expect(code).toBe(4401);
  await ctx.close();
});

test('a teammate who closes the app shows as offline for the others', async ({ browser }, info) => {
  const dan = `Dan-${run}`;
  const extra = await joinAs(browser, dan, info.project.use.baseURL!);
  await expect(mates.A.page.getByTestId(`mate-${dan}`)).toHaveAttribute('data-online', 'true');
  const token = await extra.page.evaluate(() => JSON.parse(localStorage.getItem('talky.session')!).token as string);
  await extra.ctx.close(); // like closing the tab
  await expect(mates.A.page.getByTestId(`mate-${dan}`)).toHaveAttribute('data-online', 'false');
  await expect(mates.A.page.getByTestId('group-Team')).toContainText(/2\/\d+ online/);
  await leave(info.project.use.baseURL!, TEAM, token);
  await expect(mates.A.page.getByTestId(`mate-${dan}`)).toHaveCount(0);
});

async function memberId(page: Page, name: string): Promise<string> {
  return page.evaluate((n) => window.talky!.members.find((m) => m.name === n)!.id, name);
}

test('beeps play once per conversation, not on every press (again after a quiet gap)', async () => {
  const a = mates.A.page;
  const b = mates.B.page;
  for (const p of [a, b]) await p.evaluate(() => ((window as unknown as { talkySounds: string[] }).talkySounds = []));
  const sounds = (p: Page) => p.evaluate(() => (window as unknown as { talkySounds: string[] }).talkySounds.join(','));
  await pick(a, B);
  // The earlier tests just talked, so first make the conversation "quiet" with a short gap for this test.
  for (const p of [a, b]) await p.evaluate(() => localStorage.setItem('talky.soundGapMs', '3000'));
  await a.waitForTimeout(3200);
  for (let i = 0; i < 3; i++) {
    await hold(a);
    await expect(b.getByTestId('incoming')).toContainText(`${A} is talking to you`);
    await a.waitForTimeout(400);
    await a.mouse.up();
    await expect(b.getByTestId('incoming')).toHaveText('Quiet on the channel');
  }
  expect(await sounds(a)).toBe('start,end'); // three presses, one start/end
  expect(await sounds(b)).toBe('doorbell,incoming-end'); // three talks heard, one doorbell
  // After a quiet gap the next press chimes again.
  await a.waitForTimeout(3200);
  await hold(a);
  await expect(b.getByTestId('incoming')).toContainText(`${A} is talking to you`);
  await a.mouse.up();
  await expect.poll(() => sounds(b)).toBe('doorbell,incoming-end,doorbell,incoming-end');
  expect(await sounds(a)).toBe('start,end,start,end');
  for (const p of [a, b]) await p.evaluate(() => localStorage.removeItem('talky.soundGapMs'));
});
