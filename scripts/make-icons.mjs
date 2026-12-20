// Generates the PWA icons in public/icons from one SVG design (run: npm run icons).
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';

const bars = (stroke, w) =>
  `<g fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round">
     <path d="M256 150v212M200 196v120M312 196v120M144 236v40M368 236v40"/></g>`;

// "any" icon: rounded orange tile with a soft highlight.
const tile = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff7a45"/><stop offset="1" stop-color="#f04a0e"/></linearGradient></defs>
  <rect x="16" y="16" width="480" height="480" rx="112" fill="url(#g)"/>
  <circle cx="256" cy="256" r="150" fill="none" stroke="#fff" stroke-opacity=".22" stroke-width="10"/>
  ${bars('#fff', 34)}</svg>`;
// Maskable: full bleed, glyph inside the 80% safe zone.
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="#ff5a1f"/>
  <g transform="translate(256 256) scale(.72) translate(-256 -256)">${bars('#fff', 36)}</g></svg>`;
// Notification badge: white glyph on transparent (Android tints it).
const badge = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${bars('#fff', 44)}</svg>`;

mkdirSync('public/icons', { recursive: true });
writeFileSync('public/icons/favicon.svg', tile);

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(svg, size, file, bg = 'transparent') {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:${bg}">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: `public/icons/${file}`, omitBackground: bg === 'transparent' });
}
await render(tile, 32, 'icon-32.png');
await render(tile, 192, 'icon-192.png');
await render(tile, 512, 'icon-512.png');
await render(maskable, 512, 'maskable-512.png');
await render(maskable, 180, 'apple-touch-icon.png'); // iOS rounds the corners itself
await render(badge, 96, 'badge-96.png');
await browser.close();
console.log('icons written to public/icons');
