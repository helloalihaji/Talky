// Admins, invite links, groups, removing and muting — driven through the real UI in an isolated channel.
// There is no team passcode: the admin code starts a team, and everyone else joins with a member's group link.
import { test, expect, type Browser, type Page } from '@playwright/test';
import { adminCode, clearPick, newTeam, pickGroup, pickPerson, useTeam } from './helpers';
import { ensureOnline } from './helpers';

const run = Math.random().toString(36).slice(2, 6);
const TEAM = newTeam();
const A = `Ada-${run}`; // admin (started the team)
const B = `Bo-${run}`;
const C = `Cy-${run}`;
const pages: Record<string, Page> = {};
let teamLink = '';

async function open(browser: Browser, baseURL: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
  await useTeam(ctx, TEAM);
  const page = await ctx.newPage();
  page.on('dialog', (d) => d.accept()); // confirm() prompts
  return page;
}

const path = (link: string) => new URL(link).pathname + new URL(link).search;

/** Open an invite link, pick a name, and land online (no passcode, no waiting). */
async function joinLink(page: Page, link: string, name: string) {
  await page.goto(path(link));
  await page.locator('input[name=name]').fill(name);
  await page.getByRole('button', { name: /^Join/ }).click();
  await ensureOnline(page);
}

/** This member's own link for a group (made on first use, the same one afterwards). */
async function myLink(page: Page, group: string): Promise<string> {
  await pickGroup(page, group);
  await page.getByTestId('group-details').click();
  const sheet = page.getByTestId('group-sheet');
  // Picking the group already asks for my link in the background, so the button may vanish as the link arrives.
  await sheet.getByTestId('invite-link').or(sheet.getByTestId('invite-create')).first().waitFor();
  if (await sheet.getByTestId('invite-create').isVisible()) await sheet.getByTestId('invite-create').click({ timeout: 3000 }).catch(() => {});
  const link = (await sheet.getByTestId('invite-link').innerText()).trim();
  await sheet.getByRole('button', { name: 'Back' }).click();
  return link;
}

async function details(page: Page, group: string) {
  await pickGroup(page, group);
  await page.getByTestId('group-details').click();
  return page.getByTestId('group-sheet');
}

async function closeSheet(page: Page) {
  await page.getByTestId('group-sheet').getByRole('button', { name: 'Back' }).first().click();
}

async function api(page: Page, action: Record<string, unknown>): Promise<{ status: number; error?: string }> {
  return page.evaluate(async (a) => {
    const s = JSON.parse(localStorage.getItem('talky.session')!);
    const team = JSON.parse(localStorage.getItem('talky.team')!);
    const res = await fetch(`/api/action?team=${team}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
      body: JSON.stringify(a),
    });
    return { status: res.status, error: (await res.json()).error };
  }, action);
}

const idOf = (page: Page, name: string) => page.evaluate((n) => window.talky!.members.find((m) => m.name === n)!.id, name);
const gidOf = (page: Page, name: string) => page.evaluate((n) => window.talky!.groups.find((g) => g.name === n)!.id, name);
const bytes = (p: Page, from: string) => p.evaluate((f) => window.talky!.inboundBytes().then((x) => x[f] ?? 0), from);
const allConnected = async () => {
  for (const p of Object.values(pages))
    await expect.poll(() => p.evaluate(() => window.talky!.snapshot().peers.every((x) => x.state === 'connected')), { timeout: 20_000 }).toBe(true);
};

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  for (const p of Object.values(pages)) {
    await p.evaluate(async () => {
      const s = JSON.parse(localStorage.getItem('talky.session') || 'null');
      const team = JSON.parse(localStorage.getItem('talky.team') || 'null');
      if (s) await fetch(`/api/me?team=${team}`, { method: 'DELETE', headers: { Authorization: `Bearer ${s.token}` } });
    }).catch(() => {});
    await p.context().close();
  }
});

test('the admin code starts a team; anyone with a member\'s link joins the group straight away', async ({ browser }, info) => {
  const code = adminCode();
  test.skip(!code, 'no ADMIN_CODE available');
  const baseURL = info.project.use.baseURL!;
  pages.A = await open(browser, baseURL);
  await pages.A.goto('/');
  await expect(pages.A.getByTestId('need-invite')).toBeVisible();
  await pages.A.getByTestId('admin-signin').click();
  await pages.A.locator('input[name=name]').fill(A);
  await pages.A.locator('input[name=admin-code]').fill(code!);
  await pages.A.getByRole('button', { name: 'Sign in' }).click();
  await ensureOnline(pages.A);
  await pages.A.getByRole('button', { name: 'Settings' }).click();
  await expect(pages.A.getByTestId('open-team')).toContainText("You're an admin");
  await pages.A.getByRole('button', { name: 'Back' }).click();

  teamLink = await myLink(pages.A, 'Team');
  // The same link sits behind "+ Invite" on the "Talk to" line, one tap to copy.
  await expect(pages.A.getByTestId('main-invite')).toHaveAttribute('aria-label', 'Invite friends to Team');
  await expect(pages.A.getByTestId('main-invite')).toHaveAttribute('data-code', new URL(teamLink).searchParams.get('invite')!);
  expect(teamLink).toMatch(/\/\?invite=[\w-]+$/);
  expect(await myLink(pages.A, 'Team')).toBe(teamLink); // the same link every time

  // B: told who invited them, picks a name, and is in. No passcode, no waiting for approval.
  pages.B = await open(browser, baseURL);
  await pages.B.goto(path(teamLink));
  await expect(pages.B.getByTestId('invite-banner')).toContainText(`${A} invited you to Team`);
  await pages.B.locator('input[name=name]').fill(B);
  await pages.B.getByRole('button', { name: 'Join Team' }).click();
  await ensureOnline(pages.B);
  await expect(pages.B.getByTestId('waiting')).toHaveCount(0);

  // The same link works for the next person too.
  pages.C = await open(browser, baseURL);
  await joinLink(pages.C, teamLink, C);
  const sheet = await details(pages.A, 'Team');
  await expect(sheet.getByTestId(`gm-${C}`)).toContainText('Added by you');
  await closeSheet(pages.A);
});

test('a group reaches only its members, and only members see it', async () => {
  const group = `Duo-${run}`;
  // B creates a group with A (any member can create groups).
  await pages.B.getByTestId('new-group').click();
  await pages.B.locator('input[name=group-name]').fill(group);
  await pages.B.getByTestId('group-sheet').getByRole('checkbox', { name: A }).check();
  await pages.B.getByTestId('group-save').click();
  await expect(pages.B.getByTestId(`group-${group}`)).toHaveClass(/\bon\b/);

  await expect(pages.A.getByTestId(`group-${group}`)).toBeVisible();
  await expect(pages.C.getByTestId(`group-${group}`)).toHaveCount(0); // not a member: invisible
  await allConnected();

  const a0 = await bytes(pages.A, B);
  const c0 = await bytes(pages.C, B);
  const box = (await pages.B.getByTestId('ptt').boundingBox())!;
  await pages.B.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await pages.B.mouse.down();
  await expect(pages.A.getByTestId('incoming')).toContainText(`${B} is talking to ${group}`);
  await expect(pages.A.getByTestId(`group-${group}`)).toHaveClass(/talking/);
  // Only the group B is talking in glows, not Team (which A and B also share); B's own tile glows.
  await expect(pages.A.getByTestId('group-Team')).not.toHaveClass(/talking/);
  await expect(pages.A.getByTestId(`mate-${B}`)).toHaveClass(/talking/);
  await pages.B.waitForTimeout(2500);
  await pages.B.mouse.up();
  expect((await bytes(pages.A, B)) - a0).toBeGreaterThan(2000);
  expect((await bytes(pages.C, B)) - c0).toBe(0);
  await expect(pages.C.getByTestId('incoming')).toHaveText('Quiet on the channel');

  // A non-member can't talk to the group even by calling the engine directly: the server refuses to relay.
  const gid = await gidOf(pages.B, group);
  const a1 = await bytes(pages.A, C);
  await pages.C.evaluate((id) => window.talky!.startTalk(`g:${id}`), gid);
  await pages.C.waitForTimeout(2000);
  await pages.C.evaluate(() => window.talky!.stopTalk());
  expect(await bytes(pages.A, C)).toBe(a1);
  await expect(pages.A.getByTestId('incoming')).toHaveText('Quiet on the channel');

});

test('a member adds people they know; a member can leave', async () => {
  const group = `Duo-${run}`;
  const sheet = await details(pages.B, group);
  await sheet.getByRole('checkbox', { name: C }).check();
  await sheet.getByTestId('group-save').click();
  await expect(pages.C.getByTestId(`group-${group}`)).toBeVisible();
  await closeSheet(pages.B);
  // C leaves.
  const cs = await details(pages.C, group);
  await cs.getByRole('button', { name: 'Leave group' }).click();
  await expect(pages.C.getByTestId(`group-${group}`)).toHaveCount(0);
});

test('non-admins cannot use admin actions', async () => {
  const out = await api(pages.B, { type: 'remove-member', member: await idOf(pages.B, C) });
  expect(out.status).toBe(400);
  expect(out.error).toContain('Only an admin');
});

test('picking one person: only they hear you; tapping again un-picks; a group avatar picks the group', async () => {
  const A_ = pages.A;
  await pickPerson(A_, B);
  await expect(A_.getByTestId('caption')).toContainText(`Hold to talk to ${B}`);
  await expect(A_.getByTestId('pick-bar')).toContainText(`Only ${B} will hear you`);
  await A_.getByTestId(`mate-${B}`).click(); // tap again: un-picked
  await expect(A_.getByTestId('ptt')).toContainText('Pick someone');
  await expect(A_.getByTestId('ptt')).toBeDisabled();
  await A_.getByTestId(`mate-${C}`).click();
  await expect(A_.getByTestId('caption')).toContainText(`Hold to talk to ${C}`);
  await expect(A_.getByTestId(`mate-${B}`)).not.toHaveClass(/selected/);
  await allConnected();

  const b0 = await bytes(pages.B, A);
  const c0 = await bytes(pages.C, A);
  const box = (await A_.getByTestId('ptt').boundingBox())!;
  await A_.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await A_.mouse.down();
  await expect(pages.C.getByTestId('incoming')).toContainText(`${A} is talking to you`);
  await A_.waitForTimeout(2500);
  await A_.mouse.up();
  expect((await bytes(pages.B, A)) - b0).toBe(0);
  expect((await bytes(pages.C, A)) - c0).toBeGreaterThan(2000);

  await pickGroup(A_, 'Team');
  await expect(A_.getByTestId('caption')).toContainText('Hold to talk to Team');
  await expect(A_.getByTestId('pick-bar')).toContainText('Team');
});

test('mute: I stop hearing someone; they are told and cannot talk to me', async () => {
  // B mutes A from the talk screen.
  await pickPerson(pages.B, A);
  await pages.B.getByTestId('mute').click();
  await expect(pages.B.getByTestId('mute')).toContainText('Unmute');
  await expect(pages.B.getByTestId(`mate-${A}`)).toHaveAttribute('data-muted', 'true');
  await expect(pages.B.getByTestId(`mate-${A}`)).toContainText('Muted');
  await clearPick(pages.B);

  // A is told, and can't talk to B on their own.
  await expect(pages.A.getByTestId(`mate-${B}`)).toHaveAttribute('data-muted-me', 'true');
  await expect(pages.A.getByTestId(`mate-${B}`)).toContainText('Muted you');
  await pickPerson(pages.A, B); // can't be picked: says why
  await expect(pages.A.getByTestId('explain')).toContainText(`${B} muted you`);
  await expect(pages.A.getByTestId('ptt')).toBeDisabled();
  await expect(pages.A.getByTestId('nudge')).toHaveCount(0);
  expect((await api(pages.A, { type: 'nudge', member: await idOf(pages.A, B) })).error).toContain('muted you');

  // Talking to the whole group: C hears A, B hears nothing.
  await pickGroup(pages.A, 'Team');
  await allConnected();
  const b0 = await bytes(pages.B, A);
  const c0 = await bytes(pages.C, A);
  const box = (await pages.A.getByTestId('ptt').boundingBox())!;
  await pages.A.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await pages.A.mouse.down();
  await expect(pages.C.getByTestId('incoming')).toContainText(`${A} is talking to Team`);
  await pages.A.waitForTimeout(2500);
  await pages.A.mouse.up();
  expect((await bytes(pages.C, A)) - c0).toBeGreaterThan(2000);
  expect((await bytes(pages.B, A)) - b0).toBe(0);
  await expect(pages.B.getByTestId('incoming')).toHaveText('Quiet on the channel');

  // Unmute from the group's details.
  const sheet = await details(pages.B, 'Team');
  await sheet.getByTestId(`gm-mute-${A}`).click();
  await expect(sheet.getByTestId(`gm-mute-${A}`)).toContainText('Mute');
  await expect(sheet.getByTestId(`gm-mute-${A}`)).not.toContainText('Unmute');
  await closeSheet(pages.B);
  await expect(pages.A.getByTestId(`mate-${B}`)).toHaveAttribute('data-muted-me', 'false');
  await pickPerson(pages.A, B);
  await expect(pages.A.getByTestId('caption')).toContainText(`Hold to talk to ${B}`);
  await pickGroup(pages.A, 'Team');
});

test('members only see people they share a group with; admins see everyone', async ({ browser }, info) => {
  const pair = `Pair-${run}`;
  const D = `Dee-${run}`;
  // Admin A makes a group with B; D joins it with A's link for that group.
  await pages.A.getByTestId('new-group').click();
  await pages.A.locator('input[name=group-name]').fill(pair);
  await pages.A.getByTestId('group-sheet').getByRole('checkbox', { name: B }).check();
  await pages.A.getByTestId('group-save').click();
  const link = await myLink(pages.A, pair);
  const d = await open(browser, info.project.use.baseURL!);
  await joinLink(d, link, D);

  const names = (p: Page) => p.evaluate(() => window.talky!.members.map((m) => m.name).sort());
  expect(await names(d)).toEqual([A, B, D].sort()); // D sees only the Pair group's people…
  await expect(d.getByTestId('group-Team')).toHaveCount(0); // …and not the Team group
  await expect(d.getByTestId(`group-${pair}`)).toBeVisible();
  expect(await names(pages.C)).not.toContain(D); // C shares no group with D
  expect(await names(pages.A)).toEqual(expect.arrayContaining([A, B, C, D])); // the admin sees everyone

  // Picking a group shows only its people; tapping one of them talks to just that person.
  await pickGroup(pages.A, pair);
  await expect(pages.A.getByTestId(`mate-${C}`)).toHaveCount(0);
  await expect(pages.A.getByTestId(`mate-${D}`)).toBeVisible();
  await pages.A.getByTestId(`mate-${B}`).click();
  await expect(pages.A.getByTestId('caption')).toContainText(`Hold to talk to ${B}`);
  await expect(pages.A.getByTestId(`mate-${C}`)).toBeVisible();

  // Even calling the engine directly, D can't talk to C (no shared group): the server refuses.
  const cId = await idOf(pages.A, C);
  const c0 = await bytes(pages.C, D);
  await d.evaluate((id) => window.talky!.startTalk(id), cId);
  await d.waitForTimeout(2000);
  await d.evaluate(() => window.talky!.stopTalk());
  expect(await bytes(pages.C, D)).toBe(c0);
  await expect(pages.C.getByTestId('incoming')).toHaveText('Quiet on the channel');
  pages.D = d;
});

test('instant groups: pick several people and talk; they see it as a group and can reply to all; save it as a group', async () => {
  const hold = async (p: Page, ms = 2500) => {
    const b = (await p.getByTestId('ptt').boundingBox())!;
    await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await p.mouse.down();
    await p.waitForTimeout(ms);
    await p.mouse.up();
  };
  await allConnected();
  // A picks B and C (both in Team with A), one tap each.
  await clearPick(pages.A);
  await pages.A.getByTestId(`mate-${B}`).click();
  await pages.A.getByTestId(`mate-${C}`).click();
  await expect(pages.A.getByTestId('pick-bar')).toContainText(`2 · ${B}, ${C}`);
  await expect(pages.A.getByTestId('caption')).toContainText(`Hold to talk to ${B} & ${C}`);
  // Shown on top straight away as a new instant group (made for real when someone talks).
  await expect(pages.A.getByTestId('instant-draft')).toContainText(`${B} & ${C}`);
  await expect(pages.A.getByTestId('instant')).toHaveCount(0);
  await expect(pages.B.getByTestId('instant')).toHaveCount(0); // nobody else sees anything yet

  // A talks: it becomes an instant group for the three of them.
  const c0 = await bytes(pages.C, A);
  const b = (await pages.A.getByTestId('ptt').boundingBox())!;
  await pages.A.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await pages.A.mouse.down();
  await expect(pages.B.getByTestId('incoming')).toContainText(`${A} is talking to you & ${C}`);
  await expect(pages.C.getByTestId('incoming')).toContainText(`${A} is talking to you & ${B}`);
  await pages.A.waitForTimeout(2000);
  await pages.A.mouse.up();
  expect((await bytes(pages.C, A)) - c0).toBeGreaterThan(2000);
  await expect(pages.A.getByTestId('instant-draft')).toHaveCount(0); // now it's the real one
  for (const [p, others] of [[pages.A, [B, C]], [pages.B, [A, C]], [pages.C, [A, B]]] as const) {
    await expect(p.getByTestId('instant')).toHaveAttribute('data-members', [...others].sort().join(','));
  }
  await expect(pages.A.getByTestId('instant')).toHaveClass(/\bon\b/); // A's pick is that group
  // It arrived picked on B's and C's phones: holding replies to all of them.
  await expect(pages.B.getByTestId('instant')).toHaveClass(/\bon\b/);
  await expect(pages.B.getByTestId('caption')).toContainText(`Hold to talk to ${A} & ${C}`);
  // Only the people in it can see it.
  await expect(pages.D.getByTestId('instant')).toHaveCount(0);

  // B replies: A and C both hear it.
  const a1 = await bytes(pages.A, B);
  const c1 = await bytes(pages.C, B);
  await pages.B.mouse.move(0, 0);
  const holding = hold(pages.B, 2500);
  await expect(pages.A.getByTestId('incoming')).toContainText(`${B} is talking to you & ${C}`);
  await holding;
  expect((await bytes(pages.A, B)) - a1).toBeGreaterThan(2000);
  expect((await bytes(pages.C, B)) - c1).toBeGreaterThan(2000);

  // After 10 minutes of quiet it's gone (simulated on C's screen by ageing it).
  await pages.C.evaluate(() => {
    const g = window.talky!.groups.find((x) => x.instant)!;
    g.lastUsed = window.talky!.serverNow() - 11 * 60_000;
  });
  await clearPick(pages.C);
  await expect(pages.C.getByTestId('instant')).toHaveCount(0);

  // B saves it as a group: an ordinary group for all three from now on.
  const saved = `Saved-${run}`;
  await pages.B.getByTestId('instant-save').click();
  await pages.B.locator('input[name=keep-name]').fill(saved);
  await pages.B.getByTestId('keep-save').click();
  for (const p of [pages.A, pages.B, pages.C]) await expect(p.getByTestId(`group-${saved}`)).toBeVisible();
  await expect(pages.A.getByTestId('instant')).toHaveCount(0);
  await expect(pages.B.getByTestId(`group-${saved}`)).toHaveClass(/\bon\b/);
});

test('only an admin or the person who added someone can remove them from a group', async () => {
  const trio = `Trio-${run}`;
  await pages.A.getByTestId('new-group').click();
  await pages.A.locator('input[name=group-name]').fill(trio);
  await pages.A.getByTestId('group-sheet').getByRole('checkbox', { name: C }).check();
  await pages.A.getByTestId('group-save').click();

  // C (a plain member) adds B, whom C knows from the Team group.
  let cs = await details(pages.C, trio);
  await cs.getByRole('checkbox', { name: B }).check();
  await cs.getByTestId('group-save').click();
  await expect(pages.B.getByTestId(`group-${trio}`)).toBeVisible();
  await expect(cs.getByTestId(`gm-${B}`)).toContainText('Added by you');
  await expect(cs.getByTestId(`gm-remove-${B}`)).toBeVisible(); // C added B
  await expect(cs.getByTestId(`gm-remove-${A}`)).toHaveCount(0); // A created the group (and is an admin)
  await closeSheet(pages.C);

  // B didn't add anyone: no Remove buttons, and the server refuses too.
  const bs = await details(pages.B, trio);
  await expect(bs.getByTestId(`gm-${C}`)).toContainText(`Added by ${A}`);
  await expect(bs.getByTestId(`gm-remove-${C}`)).toHaveCount(0);
  await closeSheet(pages.B);
  const gid = await gidOf(pages.B, trio);
  const cId = await idOf(pages.B, C);
  expect((await api(pages.B, { type: 'group-remove', group: gid, member: cId })).error).toContain('Only an admin or the person who added');
  const members = await pages.B.evaluate((g) => window.talky!.groups.find((x) => x.id === g)!.members, gid);
  expect((await api(pages.B, { type: 'group-save', id: gid, name: trio, members: members.filter((m) => m !== cId) })).error).toContain(
    'Only an admin or the person who added',
  );

  // C takes B out again.
  cs = await details(pages.C, trio);
  await cs.getByTestId(`gm-remove-${B}`).click();
  await expect(pages.B.getByTestId(`group-${trio}`)).toHaveCount(0);
  await closeSheet(pages.C);
});

test('links work until reset; an admin can turn off anyone\'s link; a teammate who opens a link joins that group', async ({ browser }, info) => {
  const trio = `Trio-${run}`;
  const N = `Neo-${run}`;
  const baseURL = info.project.use.baseURL!;
  const link = await myLink(pages.C, trio);

  // A new person joins Trio (only Trio) with C's link, and C may remove them.
  const n = await open(browser, baseURL);
  await n.goto(path(link));
  await expect(n.getByTestId('invite-banner')).toContainText(`${C} invited you to ${trio}`);
  await n.locator('input[name=name]').fill(N);
  await n.getByRole('button', { name: `Join ${trio}` }).click();
  await ensureOnline(n);
  await expect(n.getByTestId(`group-${trio}`)).toBeVisible();
  await expect(n.getByTestId('group-Team')).toHaveCount(0);
  pages.N = n;
  let cs = await details(pages.C, trio);
  await expect(cs.getByTestId(`gm-${N}`)).toContainText('Added by you');
  await expect(cs.getByTestId(`gm-remove-${N}`)).toBeVisible();
  await closeSheet(pages.C);

  // B is already on the team: opening the link adds them to Trio.
  await pages.B.goto(path(link));
  await expect(pages.B.getByTestId('nudge-result')).toContainText(`You joined ${trio}`);
  await expect(pages.B.getByTestId(`group-${trio}`)).toHaveClass(/\bon\b/);

  // C resets the link: the old one stops working, a new one replaces it.
  cs = await details(pages.C, trio);
  await cs.getByTestId('invite-reset').click();
  await expect(cs.getByTestId('invite-link')).not.toHaveText(link);
  const link2 = (await cs.getByTestId('invite-link').innerText()).trim();
  await closeSheet(pages.C);
  const late = await open(browser, baseURL);
  await late.goto(path(link));
  await expect(late.getByTestId('need-invite').getByRole('alert')).toContainText('reset or no longer works');
  await late.context().close();

  // The admin sees C's link and can turn it off.
  const as = await details(pages.A, trio);
  const cLink = as.getByTestId('other-link').filter({ hasText: `${C}'s link` });
  await expect(cLink).toHaveCount(1);
  await cLink.getByRole('button', { name: 'Turn off' }).click();
  await expect(cLink).toHaveCount(0);
  await closeSheet(pages.A);
  const info2 = await (await fetch(`${baseURL}/api/invite?code=${new URL(link2).searchParams.get('invite')}&team=${TEAM}`)).json();
  expect(info2.error).toBeTruthy();
});

test('someone removed from the team is signed out and needs a link to come back', async () => {
  await pages.A.getByRole('button', { name: 'Settings' }).click();
  await pages.A.getByTestId('open-team').click();
  await pages.A.getByTestId(`member-${C}`).getByRole('button', { name: 'Remove' }).click();
  await expect(pages.A.getByTestId(`member-${C}`)).toHaveCount(0);
  // Back goes one page at a time: Team → Settings → the talk screen.
  await pages.A.getByTestId('team-sheet').getByRole('button', { name: 'Back' }).click();
  await expect(pages.A.getByTestId('open-team')).toBeVisible();
  await pages.A.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Back' }).click();
  await expect(pages.A.getByRole('dialog')).toHaveCount(0);

  await expect(pages.C.getByRole('alert')).toContainText(/removed/i);
  await expect(pages.C.getByTestId('need-invite')).toBeVisible();
  await joinLink(pages.C, teamLink, C);
});

test('a link with a name that is taken: pick another, or confirm it\'s you and an admin approves the new device', async ({ browser }, info) => {
  const page = await open(browser, info.project.use.baseURL!);
  await page.goto(path(teamLink));
  await page.locator('input[name=name]').fill(B);
  await page.getByRole('button', { name: /^Join/ }).click();
  await expect(page.getByTestId('name-taken')).toContainText(`Someone called ${B} is already on the team`);
  await page.getByTestId('taken-other').click();
  await expect(page.locator('input[name=name]')).toHaveValue('');
  await page.locator('input[name=name]').fill(B);
  await page.getByRole('button', { name: /^Join/ }).click();
  await page.getByTestId('taken-me').click();
  await expect(page.getByTestId('waiting')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('talky.session'))).toBeNull(); // not signed in yet

  await expect(pages.A.getByTestId('requests-banner')).toContainText(B);
  await pages.A.getByTestId('requests-banner').click();
  await expect(pages.A.getByTestId(`request-${B}`)).toContainText(`New device for ${B}`);
  await pages.A.getByTestId(`request-${B}`).getByRole('button', { name: 'Approve' }).click();
  await pages.A.getByTestId('team-sheet').getByRole('button', { name: 'Back' }).click();
  await ensureOnline(page);
  const [id1, id2] = await Promise.all([pages.B, page].map((p) => p.evaluate(() => window.talky!.me!.mid)));
  expect(id2).toBe(id1);
  await page.context().close();
});

test('iPhone Home Screen app: paste an invite link to join, or a one-time sign-in link from Safari', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  // Opened from the Home Screen (no link): paste the group link instead.
  const app = await open(browser, baseURL);
  await app.goto('/');
  await app.locator('input[name=paste-link]').fill(`see you there: ${teamLink}`.split(': ')[1]);
  await app.getByTestId('paste-go').click();
  await expect(app.getByTestId('invite-banner')).toContainText(`${A} invited you to Team`);
  await app.locator('input[name=name]').fill(`Ivy-${run}`);
  await app.getByRole('button', { name: 'Join Team' }).click();
  await ensureOnline(app);
  await app.context().close();

  // A bad paste says so.
  const bad = await open(browser, baseURL);
  await bad.goto('/');
  await bad.locator('input[name=paste-link]').fill('hello there');
  await bad.getByTestId('paste-go').click();
  await expect(bad.getByRole('alert')).toContainText("doesn't look like a Talky link");
  await bad.context().close();

  // iPhone Safari with an invite link: Home Screen first (Safari and the Home Screen app don't share storage).
  const iphone = await browser.newContext({
    baseURL,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  });
  await useTeam(iphone, TEAM);
  const ip = await iphone.newPage();
  await ip.goto(path(teamLink));
  await expect(ip.getByTestId('ios-first')).toContainText('Add to Home Screen');
  await expect(ip.getByTestId('ios-copy')).toBeVisible();
  await ip.getByTestId('ios-here').click(); // or join in Safari anyway
  await expect(ip.locator('input[name=name]')).toBeVisible();
  await iphone.close();

  // Signed in somewhere (B): a one-time sign-in link signs another device in as the same person, no approval.
  const code = await pages.B.evaluate(async () => {
    const s = JSON.parse(localStorage.getItem('talky.session')!);
    const team = JSON.parse(localStorage.getItem('talky.team')!);
    const r = await fetch(`/api/action?team=${team}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.token}` },
      body: JSON.stringify({ type: 'signin-link' }),
    });
    return (await r.json()).code as string;
  });
  const link = `${baseURL}/?signin=${code}`;
  const home = await open(browser, baseURL);
  await home.goto('/');
  await home.locator('input[name=paste-link]').fill(link);
  await home.getByTestId('paste-go').click();
  await ensureOnline(home);
  const [b1, b2] = await Promise.all([pages.B, home].map((p) => p.evaluate(() => window.talky!.me!.mid)));
  expect(b2).toBe(b1);
  await home.context().close();
  // Single use.
  const again = await open(browser, baseURL);
  await again.goto(path(link));
  await expect(again.getByRole('alert')).toContainText('expired or was already used');
  await again.context().close();
});

test('an admin code makes someone admin; admins can promote and demote', async () => {
  const code = adminCode();
  test.skip(!code, 'no ADMIN_CODE available');
  await pages.B.getByRole('button', { name: 'Settings' }).click();
  await pages.B.getByTestId('open-team').click();
  await pages.B.getByPlaceholder('Admin code').fill('wrong-code');
  await pages.B.getByRole('button', { name: 'Become admin' }).click();
  await expect(pages.B.getByTestId('team-sheet').getByRole('alert')).toContainText('not right');
  await pages.B.getByPlaceholder('Admin code').fill(code!);
  await pages.B.getByRole('button', { name: 'Become admin' }).click();
  await expect(pages.B.getByTestId(`member-${B}`)).toContainText('Admin');
  // B (now admin) promotes C, then demotes them again.
  await pages.B.getByTestId(`member-${C}`).getByRole('button', { name: 'Make admin' }).click();
  await expect(pages.B.getByTestId(`member-${C}`)).toContainText('Admin');
  await pages.B.getByTestId(`member-${C}`).getByRole('button', { name: 'Revoke admin' }).click();
  await expect(pages.B.getByTestId(`member-${C}`).getByRole('button', { name: 'Make admin' })).toBeVisible();
  await pages.B.keyboard.press('Escape');
  await pages.B.goBack(); // the browser's back button closes pages too
  await expect(pages.B.getByRole('dialog')).toHaveCount(0);
});
