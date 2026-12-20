// Renders design/onboarding-mockups.html to design/talky-onboarding-mockups.png
import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 2100, height: 1000 }, deviceScaleFactor: 1.5 });
page.on('pageerror', (e) => console.log('pageerror', e.message));
for (const [src, out] of [['design/onboarding-mockups.html', 'design/talky-onboarding-mockups.png'], ['design/inapp-mockups.html', 'design/talky-inapp-mockups.png']]) {
  await page.goto(pathToFileURL(path.resolve(src)).href);
  await page.screenshot({ path: out, fullPage: true });
}
await browser.close();
