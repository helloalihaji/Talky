// Required onboarding: the talk screen stays locked until Talky is installed and notifications are on.
// Uses real Google Chrome (push needs Google's push service). "Installed" can't happen in a headless
// browser, so the test channel pretends with localStorage['talky.testStandalone'] (only honoured in e2e channels).
import { test, expect, chromium } from '@playwright/test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanupTeam, createTeam, useTeam } from './helpers';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
test.describe.configure({ retries: 1, timeout: 240_000 });

test('setup gate: notifications + install are required before talking, and re-checked on return', async ({}, info) => {
  test.skip(!existsSync(CHROME), 'Google Chrome not installed');
  const baseURL = info.project.use.baseURL!;
  const health = await (await fetch(`${baseURL}/api/health`)).json();
  test.skip(!health.push, 'Push (VAPID) not configured on this server');
  const T = await createTeam(baseURL);
  const name = `Set-${Math.random().toString(36).slice(2, 6)}`;
  const ctx = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'talky-setup-')), {
    executablePath: CHROME,
    headless: true,
    baseURL,
    permissions: ['notifications', 'microphone'],
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  try {
    await useTeam(ctx, T.team);
    await ctx.addInitScript(() => localStorage.setItem('talky.testSetup', 'true'));
    const page = await ctx.newPage();
    await page.goto(`/?invite=${T.invite}`);
    await page.locator('input[name=name]').fill(name);
    await page.getByRole('button', { name: /^Join/ }).click();

    // Locked: the setup screen instead of "Tap to go online". On a computer the one-tap step comes first.
    await expect(page.getByTestId('setup')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('go-online')).toHaveCount(0);
    await expect(page.getByTestId('setup')).toHaveAttribute('data-step', '1');
    await expect(page.getByTestId('step-notify')).toHaveCount(1);
    await expect(page.getByText('Never miss a teammate')).toBeVisible();

    // Step 1: one tap → browser permission (pre-granted here) → real push subscription → registered with the team.
    await page.getByTestId('notify').click();
    // Step 2 appears: install (still locked).
    await expect(page.getByTestId('step-install')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId('setup')).toHaveAttribute('data-step', '2');
    await expect(page.getByTestId('install')).toBeVisible();

    // Install done (simulated) → "You're all set" → Go online.
    await page.evaluate(() => localStorage.setItem('talky.testStandalone', 'true'));
    await expect(page.getByTestId('setup')).toHaveAttribute('data-step', 'done', { timeout: 10_000 });
    await expect(page.getByText(`You're all set, ${name}`)).toBeVisible();

    // The team now knows this person can be notified.
    const state = await (await fetch(`${baseURL}/api/state?team=${T.team}`, { headers: { Authorization: `Bearer ${T.adminToken}` } })).json();
    expect(state.members.find((m: { name: string }) => m.name === name).push).toBe(true);

    await page.getByTestId('setup-go-online').click();
    await expect(page.getByTestId('conn')).toHaveText('Online');

    // Later, if notifications get turned off, coming back to Talky locks it again.
    await ctx.clearPermissions();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('setup')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('step-notify')).toHaveCount(1);
  } finally {
    await cleanupTeam(T);
    await ctx.close();
  }
});

test('a device that can never show web notifications (e.g. an older iPhone) is let in once installed', async ({ browser }, info) => {
  const baseURL = info.project.use.baseURL!;
  const health = await (await fetch(`${baseURL}/api/health`)).json();
  test.skip(!health.push, 'Push (VAPID) not configured on this server');
  const T = await createTeam(baseURL);
  const ctx = await browser.newContext({ baseURL, permissions: ['microphone'] });
  try {
    await useTeam(ctx, T.team);
    await ctx.addInitScript(() => {
      localStorage.setItem('talky.testSetup', 'true');
      localStorage.setItem('talky.testStandalone', 'true'); // opened from the Home Screen
      delete (window as unknown as { PushManager?: unknown }).PushManager; // like iOS before 16.4
    });
    const page = await ctx.newPage();
    await page.goto(`/?invite=${T.invite}`);
    await page.locator('input[name=name]').fill(`Old-${Math.random().toString(36).slice(2, 6)}`);
    await page.getByRole('button', { name: /^Join/ }).click();
    // Never the dead-end "Open Talky in Chrome, Edge or Safari" screen.
    await expect(page.getByText('Open Talky in Chrome, Edge or Safari')).toHaveCount(0);
    await expect(page.getByTestId('conn')).toHaveText('Online', { timeout: 20_000 }); // straight into the app
    await expect(page.getByTestId('setup')).toHaveCount(0);
  } finally {
    await cleanupTeam(T);
    await ctx.close();
  }
});
