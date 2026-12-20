// Motion tokens (MOTION.md): every transition and one-shot animation in the stylesheet uses the shared
// durations and easings, and reduced motion turns them off.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const decls = (prop: string) => [...css.matchAll(new RegExp(`(?<![-\\w])${prop}:\\s*([^;}]+)`, 'g'))].map((m) => m[1].trim());

test('transitions and one-shot animations use the motion tokens', () => {
  const raw = /(^|[\s,])\d*\.?\d+m?s\b/; // a literal time like 0.15s or 200ms
  const bareEase = /(^|[\s,])(ease|ease-in|ease-out|ease-in-out)(?=[\s,]|$)/;
  for (const v of decls('transition')) {
    if (v === 'none' || v.includes('none !important')) continue;
    expect(v, `transition: ${v}`).not.toMatch(raw);
    expect(v, `transition: ${v}`).not.toMatch(bareEase);
    expect(v, `transition: ${v}`).toContain('var(--ease-');
  }
  for (const v of decls('animation')) {
    if (v.startsWith('none')) continue;
    expect(v, `animation: ${v}`).not.toMatch(bareEase);
    // Endless loops keep their own rhythm; anything that plays once uses a duration token.
    if (!v.includes('infinite')) expect(v, `animation: ${v}`).toContain('var(--dur-');
  }
});

test('tokens are live, and reduced motion zeroes them', async ({ page }) => {
  await page.goto('/');
  // Read the tokens through a real element (the build minifies how they are written, e.g. 150ms -> .15s).
  const tok = () => page.evaluate(() => {
    const d = document.body.appendChild(document.createElement('div'));
    const out = ['fast', 'base', 'slow', 'slower'].map((k) => {
      d.style.transitionDuration = `var(--dur-${k})`;
      return getComputedStyle(d).transitionDuration;
    });
    d.style.transitionTimingFunction = 'var(--ease-spring)';
    out.push(getComputedStyle(d).transitionTimingFunction);
    d.remove();
    return out;
  });
  expect(await tok()).toEqual(['0.15s', '0.25s', '0.45s', '0.7s', 'cubic-bezier(0.34, 1.56, 0.64, 1)']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect((await tok()).slice(0, 4)).toEqual(['0s', '0s', '0s', '0s']);
});

test('endless animations pause while the app is hidden', async ({ page }) => {
  await page.goto('/');
  const state = () => page.evaluate(() => {
    const d = document.body.appendChild(document.createElement('div'));
    d.className = 'spinner';
    const s = getComputedStyle(d).animationPlayState;
    d.remove();
    return s;
  });
  expect(await state()).toBe('running');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await state()).toBe('paused');
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await state()).toBe('running');
});
