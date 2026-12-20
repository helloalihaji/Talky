// Shared test helpers. Every test file runs in its own throwaway channel ("e2e-xxxx" team),
// so tests never see, call or disturb the real team on the deployed app.
import { readFileSync } from 'node:fs';
import type { BrowserContext } from '@playwright/test';

export function newTeam(): string {
  return `e2e-${Math.random().toString(36).slice(2, 10)}`;
}

/** Make every page in this context use the given test channel. */
export async function useTeam(ctx: BrowserContext, team: string): Promise<void> {
  await ctx.addInitScript((t) => localStorage.setItem('talky.team', JSON.stringify(t)), team);
}

/** Remove a member (by token) from a test channel. */
export async function leave(baseURL: string, team: string, token: string): Promise<void> {
  await fetch(`${baseURL}/api/me?team=${team}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
}

export function sessionToken(): string | null {
  const s = JSON.parse(localStorage.getItem('talky.session') || 'null');
  return s ? s.token : null;
}

export interface TestTeam {
  baseURL: string;
  team: string;
  /** Session token of the channel's first member ("admin bot"). */
  adminToken: string;
  /** The admin bot's invite link code for the channel's "Team" group: anyone who opens it joins straight away. */
  invite: string;
}

async function api(t: TestTeam, path: string, init: RequestInit = {}, token = t.adminToken): Promise<any> {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`${t.baseURL}${path}${sep}team=${t.team}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init.headers || {}) },
  });
  return res.json();
}

/** A fresh, isolated channel started with the admin code; its first member (an offline bot) is its admin. */
export async function createTeam(baseURL: string): Promise<TestTeam> {
  const team = newTeam();
  const code = adminCode();
  if (!code) throw new Error('no ADMIN_CODE available to start a test team');
  const res = await fetch(`${baseURL}/api/join?team=${team}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `Admin-${team.slice(4, 8)}`, color: '#475569', adminCode: code }),
  });
  const data = await res.json();
  if (!data.token) throw new Error(`could not create test team: ${JSON.stringify(data)}`);
  const t = { baseURL, team, adminToken: data.token, invite: '' };
  const state = await api(t, '/api/state');
  const inv = await api(t, '/api/action', { method: 'POST', body: JSON.stringify({ type: 'invite-create', group: state.groups[0].id }) });
  if (!inv.code) throw new Error(`could not make an invite link: ${JSON.stringify(inv)}`);
  t.invite = inv.code;
  return t;
}

/** Approve the pending join request for `name` (waits for it to appear). */
export async function approve(t: TestTeam, name: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const state = await api(t, '/api/state');
    const r = (state.requests || []).find((x: { name: string }) => x.name === name);
    if (r) {
      const out = await api(t, '/api/action', { method: 'POST', body: JSON.stringify({ type: 'approve', request: r.id }) });
      if (out.error) throw new Error(out.error);
      return;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error(`no join request from ${name}`);
}

/** Add an (offline) member through the API with the Team group's invite link. Returns their session token. */
export async function addMember(t: TestTeam, name: string, color = '#2563eb'): Promise<string> {
  const res = await fetch(`${t.baseURL}/api/join?team=${t.team}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, color, invite: t.invite }),
  });
  const data = await res.json();
  if (!data.token) throw new Error(`could not add ${name}: ${JSON.stringify(data)}`);
  return data.token;
}

/** Join through the real UI: open the invite link, pick a name, and go online. */
export async function joinUI(page: import('@playwright/test').Page, t: TestTeam, name: string): Promise<void> {
  await page.goto(`/?invite=${t.invite}`);
  await page.locator('input[name=name]').fill(name);
  await page.getByRole('button', { name: /^Join/ }).click();
  await ensureOnline(page);
}

/** Empty "who hears you" (the Clear button on the pick bar). */
export async function clearPick(page: import('@playwright/test').Page): Promise<void> {
  const c = page.getByTestId('pick-clear');
  if (await c.isVisible()) await c.click();
}

/** Talk to just this person. */
export async function pickPerson(page: import('@playwright/test').Page, name: string): Promise<void> {
  await clearPick(page);
  await page.getByTestId(`mate-${name}`).click();
}

/** Talk to just this group. */
export async function pickGroup(page: import('@playwright/test').Page, group: string): Promise<void> {
  await clearPick(page);
  await page.getByTestId(`group-${group}`).click();
}

/** Talky goes straight into the app after joining; wait until it's connected. */
export async function ensureOnline(page: import('@playwright/test').Page): Promise<void> {
  await page.getByTestId('conn').getByText('Online').waitFor({ state: 'attached', timeout: 20_000 });
}

/** Remove everyone (including the admin bot) so the channel is left empty. */
export async function cleanupTeam(t: TestTeam): Promise<void> {
  const state = await api(t, '/api/state').catch(() => null);
  for (const m of state?.members ?? []) {
    if (m.admin) continue;
    await api(t, '/api/action', { method: 'POST', body: JSON.stringify({ type: 'remove-member', member: m.id }) }).catch(() => {});
  }
  await fetch(`${t.baseURL}/api/me?team=${t.team}`, { method: 'DELETE', headers: { Authorization: `Bearer ${t.adminToken}` } }).catch(() => {});
}

export function adminCode(): string | null {
  if (process.env.TALKY_ADMIN_CODE) return process.env.TALKY_ADMIN_CODE;
  const file = process.env.BASE_URL ? '.secrets.local' : '.dev.vars';
  return readFileSync(file, 'utf8').match(/^ADMIN_CODE=(.*)$/m)?.[1].trim() ?? null;
}
