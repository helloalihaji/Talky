// The bar at the bottom: Talk (swipe for voices) · Nudge · Emoji · Sound. Each mode changes what the big circle does.
// Emoji and sounds go to whoever is picked, with mute, DND and anti-spam rules; voice effects still carry the voice.
import { test, expect, type Page } from '@playwright/test';
import { cleanupTeam, createTeam, joinUI, pickPerson, useTeam, type TestTeam } from './helpers';
import { FUN_SOUNDS } from '../src/protocol';

const run = Math.random().toString(36).slice(2, 6);
const A = `Ann-${run}`;
const B = `Ben-${run}`;
let T: TestTeam;
const pages: Record<string, Page> = {};

const sounds = (p: Page) => p.evaluate(() => ((window as unknown as { talkySounds?: string[] }).talkySounds ?? []).filter((s) => s.startsWith('fun:')));
const bytes = (p: Page, from: string) => p.evaluate((f) => window.talky!.inboundBytes().then((x) => x[f] ?? 0), from);
/** Wait out the 3-second gap between sounds. */
const soundGap = (p: Page) => expect.poll(() => p.evaluate(() => (window.talky as unknown as { funSoundWait(): number }).funSoundWait())).toBe(0);
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  T = await createTeam(baseURL);
  for (const name of [A, B]) {
    const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
    await useTeam(ctx, T.team);
    const page = await ctx.newPage();
    await joinUI(page, T, name);
    pages[name] = page;
  }
  await pickPerson(pages[A], B);
  await pickPerson(pages[B], A);
});

test.afterAll(async () => {
  await cleanupTeam(T);
});

test('Emoji mode: every emoji at once in three rows; tap one to send it (it gets the ring)', async () => {
  const [a, b] = [pages[A], pages[B]];
  await a.getByTestId('tab-emoji').click();
  await expect(a.getByTestId('tab-emoji')).toHaveAttribute('aria-selected', 'true');
  await expect(a.getByTestId('emojis').locator('.brow')).toHaveCount(3);
  await expect(a.getByTestId('emojis').locator('[data-emoji]')).toHaveCount(18);
  await a.getByTestId('emojis').locator('[data-emoji="😂"]').click();
  await expect(a.getByTestId('fun-sent')).toContainText(`😂 Sent to ${B}`);
  await expect(b.getByTestId(`mate-${A}`).getByTestId('fun-bubble')).toHaveText('😂');
  await expect(b.getByTestId('incoming')).toContainText(`😂 ${A} reacted`);
  await expect(a.getByTestId('emojis').locator('[data-emoji="😂"]')).toHaveClass(/\bon\b/); // the last one sent
  await a.getByTestId('emojis').locator('[data-emoji="💩"]').click();
  await expect(b.getByTestId(`mate-${A}`).getByTestId('fun-bubble')).toHaveText('💩');
  await expect(b.getByTestId(`mate-${A}`).getByTestId('fun-bubble')).toHaveCount(0, { timeout: 8000 }); // fades
});

test('Sound mode: Nudge first, then every sound; tap one to play it; one every 3 seconds', async () => {
  const [a, b] = [pages[A], pages[B]];
  await a.getByTestId('tab-sound').click();
  await expect(a.getByTestId('sounds').locator('.bub').first()).toHaveAttribute('data-testid', 'center-nudge');
  await expect(a.getByTestId('sounds').locator('[data-sound]')).toHaveCount(24);
  await a.getByTestId('sounds').locator('[data-sound="fart-strong"]').click();
  await expect(b.getByTestId('incoming')).toContainText(`${A} played Strong fart`);
  await expect.poll(() => sounds(b)).toContain('fun:fart-strong');
  expect(await sounds(a)).toContain('fun:fart-strong'); // the sender hears it too
  await expect(a.getByTestId('sounds').locator('[data-sound="evil-laugh"]')).toBeDisabled(); // the 3-second gap
  await soundGap(a);
  await a.getByTestId('sounds').locator('[data-sound="evil-laugh"]').click();
  await expect(b.getByTestId('incoming')).toContainText(`${A} played Evil laugh`);
});

test('every sound clip is served and decodes', async () => {
  const a = pages[A];
  const bad = await a.evaluate(async (ids) => {
    const ac = new AudioContext();
    const out: string[] = [];
    for (const id of ids) {
      const r = await fetch(`/sounds/${id}.mp3`);
      try {
        if (!r.ok || !(r.headers.get('content-type') ?? '').includes('audio')) throw new Error(String(r.status));
        const buf = await ac.decodeAudioData(await r.arrayBuffer());
        if (buf.duration < 0.3 || buf.duration > 2.8) throw new Error(`length ${buf.duration}`);
      } catch (e) {
        out.push(`${id}: ${(e as Error).message}`);
      }
    }
    return out;
  }, FUN_SOUNDS.map((x) => x.id));
  expect(bad).toEqual([]);
});

test('too many emoji at once: told to wait', async () => {
  const a = pages[A];
  await a.getByTestId('tab-emoji').click();
  // Five go through; the next one is held back.
  for (let i = 0; i < 10 && !((await a.getByTestId('fun-sent').textContent().catch(() => '')) ?? '').includes('Easy there'); i++)
    await a.getByTestId('emojis').locator('[data-emoji="👍"]').click();
  await expect(a.getByTestId('fun-sent')).toContainText('Easy there');
});

test('on Do not disturb, sounds stay silent and the line says so', async () => {
  const [a, b] = [pages[A], pages[B]];
  await b.getByTestId('dnd').click();
  await expect(b.getByTestId('dnd')).toHaveAttribute('aria-checked', 'true');
  const before = (await sounds(b)).length;
  await soundGap(a);
  await a.getByTestId('tab-sound').click();
  await a.getByTestId('sounds').locator('[data-sound="evil-laugh"]').click();
  await expect(b.getByTestId('incoming')).toContainText(`${A} played Evil laugh · not played on DND`);
  expect((await sounds(b)).length).toBe(before);
  await b.getByTestId('dnd').click();
  await expect(b.getByTestId('dnd')).toHaveAttribute('aria-checked', 'false');
});

test("teammates' sounds can be turned off in Settings", async () => {
  const [a, b] = [pages[A], pages[B]];
  await b.getByRole('button', { name: 'Settings' }).click();
  await b.getByTestId('pref-funSounds').uncheck({ force: true });
  await b.getByRole('button', { name: 'Back' }).click();
  const before = (await sounds(b)).length;
  await soundGap(a);
  await a.getByTestId('sounds').locator('[data-sound="evil-laugh"]').click();
  await expect(b.getByTestId('incoming')).toContainText(`${A} played Evil laugh · sounds are off`);
  expect((await sounds(b)).length).toBe(before);
  await b.getByRole('button', { name: 'Settings' }).click();
  await b.getByTestId('pref-funSounds').check({ force: true });
  await b.getByRole('button', { name: 'Back' }).click();
});

test('Talk mode: voices wait beside the Hold circle; pick one and hold — the voice still flows', async () => {
  const [a, b] = [pages[A], pages[B]];
  await a.getByTestId('tab-talk').click();
  await expect(a.getByTestId('faces').locator('.face')).toHaveCount(1); // who hears you, above the circle
  // Swipe beside the circle: the finger drags the voices; letting go settles on the next one.
  const car = (await a.getByTestId('voices').boundingBox())!;
  await a.mouse.move(car.x + 20, car.y + car.height / 2);
  await a.mouse.down();
  for (let k = 1; k <= 8; k++) await a.mouse.move(car.x + 20 + k * 15, car.y + car.height / 2);
  await a.waitForTimeout(150); // the finger stops, then lifts: no flick
  await a.mouse.up();
  await expect(a.getByTestId('ptt-voice')).toContainText('as Helium'); // nearest on the left
  await a.getByTestId('voices').locator('[data-key="normal"]').click();
  await expect(a.getByTestId('ptt-voice')).toHaveCount(0);
  await a.getByTestId('voices').locator('[data-key="trailer"]').click(); // or just tap one
  await expect(a.getByTestId('ptt-voice')).toContainText('as Movie trailer');
  await expect(a.getByTestId('tab-talk')).toContainText('🎬'); // the bar shows the voice

  const b0 = await bytes(b, A);
  const box = (await a.getByTestId('ptt').boundingBox())!;
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await expect(a.getByTestId('ptt-fx')).toContainText('Movie trailer');
  await expect(b.getByTestId('incoming')).toContainText(`${A} 🎬 is talking to you`);
  await expect(b.getByTestId(`mate-${A}`)).toContainText('Talking… 🎬');
  await a.waitForTimeout(2500);
  await a.mouse.up();
  expect((await bytes(b, A)) - b0).toBeGreaterThan(2000);

  // Radio DJ is on the right too (also in Settings).
  await a.getByTestId('voices').locator('[data-key="normal"]').click();
  await expect(a.getByTestId('ptt-voice')).toHaveCount(0);
  await a.getByRole('button', { name: 'Settings' }).click();
  await a.getByTestId('voice-fx').selectOption('dj');
  await a.getByRole('button', { name: 'Back' }).click();
  await expect(a.getByTestId('ptt-voice')).toContainText('as Radio DJ');
  await a.getByRole('button', { name: 'Settings' }).click();
  await a.getByTestId('voice-fx').selectOption('normal');
  await a.getByRole('button', { name: 'Back' }).click();
});

test('someone talking to you brings the circle back to Talk', async () => {
  const [a, b] = [pages[A], pages[B]];
  await b.getByTestId('tab-sound').click();
  const box = (await a.getByTestId('ptt').boundingBox())!;
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await expect(b.getByTestId('tab-talk')).toHaveAttribute('aria-selected', 'true');
  await a.mouse.up();
});

test('every voice effect builds without errors', async () => {
  const a = pages[A];
  const errors: string[] = [];
  a.on('pageerror', (e) => errors.push(e.message));
  a.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const ids = await a.evaluate(async () => {
    const t = window.talky as unknown as { openMic(): Promise<boolean>; setVoiceFx(id: string): void };
    await t.openMic();
    const all = ['helium', 'trailer', 'dj', 'normal'];
    for (const id of all) t.setVoiceFx(id);
    return all.length;
  });
  expect(ids).toBe(4);
  // The clean pitch shifter is served and loads as an audio worklet.
  const loaded = await a.evaluate(async () => {
    const ac = new AudioContext();
    await ac.audioWorklet.addModule('/fx-worklet.js');
    new AudioWorkletNode(ac, 'pitch-shift');
    return true;
  });
  expect(loaded).toBe(true);
  expect(errors).toEqual([]);
});

test('a sound still plays when Talky is in the background (a hidden tab or minimised window)', async () => {
  const [a, b] = [pages[A], pages[B]];
  const setHidden = (hidden: boolean) =>
    b.evaluate((h) => {
      Object.defineProperty(document, 'visibilityState', { get: () => (h ? 'hidden' : 'visible'), configurable: true });
      Object.defineProperty(document, 'hidden', { get: () => h, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await setHidden(true);
  await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-away', 'true');
  await soundGap(a);
  await a.getByTestId('tab-sound').click();
  await a.getByTestId('sounds').locator('[data-sound="clown-horn"]').click();
  await expect.poll(() => sounds(b)).toContain('fun:clown-horn');
  await setHidden(false);
  await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-away', 'false');
});

test('someone who muted you gets no emoji or sounds from you', async () => {
  const [a, b] = [pages[A], pages[B]];
  await b.getByTestId('mute').click();
  await expect(b.getByTestId('mute')).toContainText('Unmute');
  await expect(a.getByTestId(`mate-${B}`)).toHaveAttribute('data-muted-me', 'true');
  // A can't pick B any more (muted): send to the whole group instead.
  await a.getByTestId('pick-clear').click().catch(() => {});
  await a.getByTestId('group-Team').click();
  await a.getByTestId('tab-sound').click();
  await soundGap(a);
  await a.getByTestId('sounds').locator('[data-sound="siren"]').click();
  await expect(a.getByTestId('fun-sent')).toContainText('Siren');
  await b.waitForTimeout(1500);
  await expect(b.getByTestId(`mate-${A}`).getByTestId('fun-bubble')).toHaveCount(0);
  expect(await sounds(b)).not.toContain('fun:siren');
  await b.getByTestId('mute').click();
});
