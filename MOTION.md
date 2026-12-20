# Motion in Talky

Motion should make Talky feel quick and solid, never slow it down. Rules:

- Animate only `transform`, `opacity` and `filter` for anything new. (A few older rings still fade a `box-shadow`; those are being moved over step by step.)
- No new colours: motion reuses the existing tokens in `src/styles.css`.
- Everyone with **Reduce motion** turned on gets no movement: the duration tokens become `0ms` and all animations and transitions are switched off.
- Endless animations (talking glow, live bars, button pulse) keep their own rhythm and stop when the app is hidden.

## Tokens (`:root` in `src/styles.css`)

| Token | Value | Use it for |
| --- | --- | --- |
| `--dur-fast` | 150ms | Presses, hovers, colour and fade changes, small pills |
| `--dur-base` | 250ms | Switch knobs, toasts, pages sliding in |
| `--dur-slow` | 450ms | Entrances of a whole screen or list |
| `--dur-slower` | 700ms | Rare, larger moments (first open, success) |
| `--ease-out` | `cubic-bezier(0.22, 1, 0.36, 1)` | Default: things arriving or reacting |
| `--ease-in-out` | `cubic-bezier(0.65, 0, 0.35, 1)` | Back-and-forth loops |
| `--ease-spring` | `cubic-bezier(0.34, 1.56, 0.64, 1)` | A small overshoot for things that "pop" |

Every `transition` and one-shot `animation` must use a duration token and an easing token; `tests/motion.spec.ts` fails if a raw time like `0.2s` or a bare `ease-out` slips in.

## Steps

1. **Tokens.** The table above; all existing transitions moved onto it.
2. **Entrances.** The talk screen eases up into place; people and groups arrive one after another (30 ms apart, capped); banners, the pick bar, join/setup screens and page contents rise in. Pages slide in from the right going forward, from the left going back, and the last page slides away on close (the screen behind is usable at once).
3. **Word reveal.** Only on the join and setup screens' headings (`<Words>` in `src/app.tsx`): each word fades up out of a light blur, 45 ms apart. It plays again when the heading changes (e.g. "Turning on notifications" → "Notifications are blocked"). Never on the talk screen, where speed matters more.
4. **Text cross-fades.** `<Swap k=…>` re-mounts its text when `k` changes so it fades in out of a light blur (opacity and filter only, so it works on inline text): the Hold button's label, the pick bar, the "X is talking to Y" line and the tiny window's caption.
5. **Tactile.** Buttons dip to 96% when pressed (150 ms ease-out) and spring back (250 ms spring). The Hold button sinks fast and springs up when let go. The DND and Settings switch knobs land with a small overshoot. The avatars of who will hear you pop onto the button's edge one after another; the pick number, the lock pill and a freshly picked avatar or group land with a spring.
6. **Tilt:** skipped — a talk button that leans under your finger feels unstable.
7. **Frosted page header.** On Settings, Team, Invite and group pages the header stays at the top while you scroll, on a tinted, blurred layer whose blur fades out at its lower edge. It fades in only once the page is scrolled (`data-scrolled`, set by a scroll listener). Entrance animations use fill mode `backwards` so nothing lingers once they've played; a lingering opacity/transform would stop the header blurring what's behind it.
8. **Pause when hidden.** `src/main.tsx` marks `<html data-hidden>` while the app is in the background, and every animation pauses until it's visible again (saves battery on phones).
9. **Smooth scroll (Lenis):** skipped. Talky's lists are short and the browser's own scrolling feels right on phones.
10. **Marketing-page extras (FAQ, tabs, analytics):** don't apply to Talky.

## Extras

- **Haptics (Android):** a 12 ms buzz when you start talking, a double tick when the slide-up lock catches (`haptic()` in `src/platform.ts`; iPhones don't allow web vibration, so it's a no-op there).
- **Incoming ripple:** when someone starts talking to you, two green rings run out from the Hold button once (`.ptt-ripple`, keyed by who's talking).
