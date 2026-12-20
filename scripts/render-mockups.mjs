// Renders design/mockups.html to PNG images (whole sheet + each phone frame).
import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const file = pathToFileURL(path.resolve('design/mockups.html')).href;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1390, height: 900 }, deviceScaleFactor: 2 });
await page.goto(file);
await page.screenshot({ path: 'design/talky-mockups.png', fullPage: true });
const frames = await page.$$('.frame');
for (let i = 0; i < frames.length; i++) await frames[i].screenshot({ path: `design/screen-${i + 1}.png` });
await browser.close();
console.log('rendered', frames.length, 'frames');
