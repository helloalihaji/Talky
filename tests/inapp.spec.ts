// Opened inside a chat/social app's built-in browser (Telegram, Zalo, Instagram…): Talky first sends people to
// their real browser, keeping an invite code, before they join.
import { test, expect } from '@playwright/test';

const UA = {
  telegramIPhone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS/11.2',
  zaloAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 Zalo android/12100519',
  plainWebViewAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
  safariIPhone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
};

test('Telegram on iPhone: "Open in Safari" (keeps the invite code) and Copy link', async ({ browser }, info) => {
  const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, userAgent: UA.telegramIPhone, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/?invite=abc123XYZ');
  await expect(page.getByTestId('in-app')).toBeVisible();
  await expect(page.getByRole('heading')).toHaveText('Open Talky in Safari');
  await expect(page.getByTestId('in-app')).toContainText("You're inside Telegram");
  const href = await page.getByTestId('open-real-browser').getAttribute('href');
  expect(href).toMatch(/^x-safari-https?:\/\/[^/]+\/\?invite=abc123XYZ$/);
  await expect(page.locator('input[name=name]')).toHaveCount(0); // can't join from inside Telegram
  await ctx.close();
});

test('Zalo / Android WebView: "Open in Chrome" via an intent link', async ({ browser }, info) => {
  for (const [ua, who] of [
    [UA.zaloAndroid, "You're inside Zalo"],
    [UA.plainWebViewAndroid, "You're inside this app"],
  ]) {
    const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, userAgent: ua, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page.getByTestId('in-app')).toContainText(who);
    await expect(page.getByRole('heading')).toHaveText('Open Talky in Chrome');
    const href = await page.getByTestId('open-real-browser').getAttribute('href');
    expect(href).toMatch(/^intent:\/\/.+#Intent;scheme=https;package=com\.android\.chrome;S\.browser_fallback_url=.+;end$/);
    await ctx.close();
  }
});

test('real browsers are not affected', async ({ browser }, info) => {
  for (const ua of [UA.safariIPhone, undefined]) {
    const ctx = await browser.newContext({ baseURL: info.project.use.baseURL!, userAgent: ua });
    const page = await ctx.newPage();
    await page.goto('/');
    await expect(page.getByTestId('need-invite')).toBeVisible();
    await expect(page.getByTestId('in-app')).toHaveCount(0);
    await ctx.close();
  }
});
