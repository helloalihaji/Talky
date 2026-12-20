# Talky

**Push-to-talk walkie-talkie for a small remote team, as an installable web app.**

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Platform: Web PWA on Cloudflare Workers](https://img.shields.io/badge/platform-PWA%20%7C%20Cloudflare%20Workers-f38020.svg)
![Language: TypeScript](https://img.shields.io/badge/language-TypeScript-3178c6.svg)

Open Talky, tap a teammate (or a group), hold the big button and talk. Your voice plays live on their device; release to stop. There is no call to set up and no ringing. Built for about 5 people, comfortable up to ~10.

![Talky screens](design/talky-real-app.png)

**Design notes:** motion runs on a small token set (durations and easings in `src/styles.css`), animates only `transform`, `opacity` and `filter`, and switches off completely under *Reduce motion*; the rules are in [MOTION.md](MOTION.md) and checked by [`tests/motion.spec.ts`](tests/motion.spec.ts). The layout adapts from phone to a 96 × 96 desktop window, and Space works as the push-to-talk key.

Audio goes peer-to-peer over WebRTC. A single Cloudflare Worker serves the app and runs one SQLite-backed Durable Object per team for sign-in, presence, signalling and Web Push. There is no separate database or server.

---

## Contents

- [Features](#features)
- [Known limitations](#known-limitations)
- [Install and join (for teammates)](#install-and-join-for-teammates)
- [Using Talky](#using-talky)
- [Team admin](#team-admin)
- [Troubleshooting: "I can't hear someone"](#troubleshooting-i-cant-hear-someone)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Self-hosting](#self-hosting)
- [Development](#development)
- [Testing](#testing)
- [Free-tier limits](#free-tier-limits)
- [Project structure](#project-structure)
- [Credits](#credits)
- [License](#license)

---

## Features

- **Instant push-to-talk:** peer connections stay open, so pressing Hold only switches the mic track on. Hold with mouse, finger or **Space**; **slide up to lock** for hands-free talking.
- **Talk to anyone:** one person, several people, or a group. Talking to several people creates an **⚡ instant group** that they can reply to.
- **Groups with invite links:** each member has their own link per group. Joining needs no passcode and no approval.
- **Presence:** online, away (in the background), offline, **Do not disturb**, muted.
- **"Wants to talk" push notifications** for teammates whose app is closed, plus **nudges** and "turn off DND" requests.
- **Voice effects:** Normal, Helium, Movie trailer and Radio DJ, run in an audio worklet.
- **Emoji reactions** (18) and **24 sound effects**, sent to whoever is picked, with anti-spam limits.
- **Connection check** with live per-peer send and receive rates.
- **Multi-device:** voices play only on the device you last talked on.
- **Adaptive layout** from phone to desktop, down to a 96 × 96 desktop window that is just the Hold button.
- **Installable PWA** with an onboarding flow that makes sure notifications and install are both done.
- **Light and dark** themes, reduced-motion support, haptics on Android.
- **Self-hostable on the Cloudflare Workers Free plan.**

---

## Known limitations

**Phones only play voice while Talky is open on screen.** A web app can't keep listening when the phone is locked, Talky is in the background, or the app is closed. This is a browser and OS rule, especially on iPhone. The workaround is **push notifications**: when someone talks to you while Talky is closed or hidden, you get "Alex wants to talk", and tapping it opens Talky ready to listen. On iPhone this needs Talky **added to the Home Screen** (iOS 16.4+) and opened from there. Older iPhones can still use Talky from the Home Screen but get no alerts while it is closed (Settings says so). **Keep screen on** in Settings helps for a phone on a desk.

**iPhone: voice may come out of the earpiece.** While a web page uses the microphone, iOS Safari routes all audio to the earpiece, not the loudspeaker. This is a long-standing WebKit bug ([230902](https://bugs.webkit.org/show_bug.cgi?id=230902), [295889](https://bugs.webkit.org/show_bug.cgi?id=295889)), and web pages can't pick the output on iOS. Hold the phone to your ear like a walkie-talkie, or use AirPods or headphones.

**No TURN relay by default.** Talky connects peer-to-peer, which works on normal home and office Wi-Fi. About 10–20% of networks (some mobile carriers, strict firewalls) need a relay; see [TURN relay](#turn-relay-optional).

---

## Install and join (for teammates)

Open the **invite link** a teammate sent you, pick a name and a colour or photo, and tap **Join**. Opening Talky without a link only shows "Join with an invite link". The device remembers you, so later visits start straight away.

| Device | How to install |
| --- | --- |
| **iPhone / iPad** | Open the link in **Safari** → Share → **Add to Home Screen**. Always open Talky from the Home Screen icon (needed for notifications). |
| **Android** | Open in **Chrome** → menu ⋮ → **Install app** (or the Install banner). |
| **Mac / Windows** | Open in **Chrome or Edge** → install icon in the address bar (or menu → *Install Talky*), or Settings → **Install** inside Talky. |

- **In-app browsers** (Telegram, Zalo, Instagram, Facebook…) can't install Talky or show notifications. Talky first shows "Open Talky in Safari/Chrome", with a button that opens the real browser (keeping the invite link) and a Copy link button. This happens before joining, so you sign in in the real browser.
- **Desktop Firefox** can't install web apps; use Chrome, Edge or Safari.
- **iPhone and invite links:** Safari and the Home Screen app have separate storage, so a link (or a sign-in) can't carry over by itself. Opening an invite link in Safari therefore says: copy the link → Add to Home Screen → open Talky from its icon → **Paste**. If you are already signed in inside Safari, tap **Copy my sign-in link** on the Home Screen step and paste it in the app: it signs the app in as you, once, within 30 minutes.

**Setup is required.** After joining, Talky walks you through **notifications** and **install**, one screen at a time (on iPhone the Home Screen step comes first, as Apple requires). The talk screen stays locked until both are done. Talky re-checks every time it opens or comes to the front, so turning notifications off or using a plain browser tab brings the setup screen back. Browsers don't let a site install itself or turn on notifications, so the screens guide you (an Install button in Chrome/Edge, step-by-step help on iPhone, how to unblock notifications).

After setup:

1. Talky opens straight into the app. If the browser holds sound back, a "Tap here to turn sound on" banner appears.
2. The microphone is requested once, at the end of setup or on your first **Hold**. Choose **Allow** (Chrome: "Allow on every visit"). If you dismiss the prompt, press Hold again. Without a microphone you can still listen.
3. **Keep screen on** is on by default; Settings also has **Notify me when Talky is closed**.

---

## Using Talky

### Talking

- **Pick who hears you:** tap one or more people, or **one group** (which shows only that group's people; tap one of them to talk to just that person). The bar under the people says exactly who will hear you; **Clear** empties it. Tapping someone who can't be picked shows why.
- **Hold** the round button at the bottom (mouse, finger, or **Space**). Releasing anywhere, or switching away from the window, stops it. A short beep plays at the start and end on both sides.
- **Who hears you** is shown as small avatars on the button's top edge (up to 8; with more, 7 and "+N"). Grey = offline, dark with a red dot = Do not disturb, green ring = hearing you right now. While talking, the timer is inside the button.
- **Slide up to lock** (like Telegram voice notes): while holding, slide up to the 🔒 and let go. You keep talking until you tap the button (now a ■ stop button). On a keyboard: hold Space, press ↑, let go; Space again stops. A locked talk stops when Talky goes to the background, and after 10 minutes.
- When someone talks to you, their avatar glows green, "… is talking to you" appears, and a short xylophone doorbell plays.
- **Microphone only open around talking:** Hold opens the mic and it closes 10 seconds after your last talk, so the "microphone in use" indicator only shows then. The first press after a quiet spell takes a fraction of a second; the start beep covers it.

### Groups

- Your groups sit in a box at the top; below them is **everyone you share a group with**. You only see people who share a group with you; only **admins** see the whole team.
- **⚡ Instant groups:** talking to several people (or a group plus people) makes an instant group for exactly those people. It appears first in their groups row, only for them, already picked when you talk, so holding the button replies to everyone. It disappears after **10 minutes of quiet**; tap **Save** to keep it as a normal group.
- **Create:** anyone can create a group from people they can already see; admins can use anyone. The creator and admins can rename or delete it; any member can **Leave group**.
- **Add people:** any member can add teammates they already know (*Add people you know*) or bring in someone new with their invite link.
- **Remove from a group:** only an admin or **the person who added or invited them** (*Group details* shows "Added by …").
- **Group details** (Edit/Details on the bar when a group is picked): members, mute, remove, invite link, rename.
- When groups were introduced, everyone already on the team was put in a starting group called **Team**; reorganise or delete it as you like.

### Do not disturb and mute

- **DND** switch at the top (red = on): nobody can talk to you. Their button is disabled and the server refuses to relay. Teammates can tap **Ask <name> to turn off DND**; if your app is open you see a prompt with a **Turn off DND** button, otherwise a notification. (`DND_ENABLED` in [`worker/team.ts`](worker/team.ts) turns DND off for everyone.)
- **🔇 Mute <name>** (pick the person, or *Group details*): you stop hearing them everywhere (voice, doorbell, notifications). They see "Muted you" on your tile and can't talk to you directly or nudge you; in a group talk you just don't hear them. **🔊 Unmute** anytime.

### Reaching people who are offline or away

- **Away** = Talky is open but in the background on all of that person's devices. You can still talk to them or nudge them.
- **Offline with notifications on:** pick that one person and hold the button to send "<you> wants to talk" (talking to a whole group never notifies offline members), or tap **🔔 Nudge <name>** to send "<you> is asking you to come online". Nudges are limited to one per minute per person.
- **Offline without notifications** can't be picked; Talky can't reach them while their app is closed.
- Push is sent only when every one of the target's devices is closed or hidden, at most once every 45 s per talker → listener.

### The bottom bar: Talk · Emoji · Sound

The people list fills the screen and scrolls underneath the floating controls. On a short, wide window (phone in landscape) the list is on the left and the controls on the right. Emoji, sounds and nudges go to **whoever is picked**, like your voice. Space, or someone starting to talk to you, switches back to **Talk**. **+ Invite** sits at the end of the "Talk to" line.

- **Talk:** the Hold circle, with voice effects on its left and right: **Helium** ← **Normal** → **Movie trailer**, **Radio DJ**. Swipe beside the circle, tap a voice, or use ← →. Listeners see e.g. "Alex 🎬 is talking to you". Effects live in [`src/voicefx.ts`](src/voicefx.ts); pitch shifting runs in an audio worklet ([`public/fx-worklet.js`](public/fx-worklet.js)). Movie trailer adds levelling and a synthetic hall, Radio DJ an on-air EQ, compression and a small studio; every chain ends in a limiter.
- **Emoji:** 18 bubbles, reactions (🔥 😂 👍 ❤️ 👏 😮 😢 🎉) and quick work replies (🙏 🤔 👀 💯 ✅ 🚀 ☕ 👋 🙌 😅). Tap to send, hold for a big burst. They pop on the sender's avatar, float up the screen, and show as a line under the list.
- **Sound:** **🔔 Nudge** (nudges everyone picked who is on DND, away, or offline with notifications on) plus 24 playful sound effects: Ta-da, Applause, Drum roll, Ba-dum-tss, Sad trombone, Air horn, Ding, Chime, Correct, Wrong buzzer, Coin, Power-up, Game over, Laser, Boing, Pop, Bubbles, Whoosh, Slide whistle up and down, Knock knock, Heartbeat, Cowbell, Siren. Tap to play for everyone picked (you hear it too); hold to preview just for yourself. Only the sound's name is sent; each device plays its own copy from [`public/sounds/`](public/sounds), fetched a few seconds after Talky opens.
- **Rules:** people who muted you get nothing. On DND, emoji still show but sounds stay silent unless the listener turns on **Sounds on Do not disturb**. Offline people get nothing. Anti-spam: one sound every 3 s and 5 emoji per 10 s per person, checked in the app and again on the server.
- Settings → **Emoji & sounds**: teammates' sounds on/off, emoji bursts on/off, sounds on DND, sound volume, voice effect.

### Sounds and notifications

- Sounds play **once per conversation**: the first press (and the first time you hear someone) chimes; quick back-and-forth after that is silent until there has been **a minute of quiet**.
- A nudge while Talky is open (including a background tab) plays the doorbell, then a squeaky **"Come to Talky!"** in the device's own voice.
- While Talky is closed, notifications use the system sound (browsers don't allow custom sounds for web-app notifications); the nudge reads **"Come to Talky! 🔔"**.

### Several devices, small windows, volume buttons

- **Several devices at once** (e.g. phone + laptop): same name = same person, and your own devices aren't in your mesh. Teammates' voices play only on the device you **last talked on**; the others stay silent and show "Voices play on your other device · **Play here**". If that device goes offline, all your devices play again.
- **Tiny desktop window:** under ~180 px tall (e.g. 96 × 96) Talky is just the Hold button, with who hears you as tiny faces on its edge, the talker's face when someone talks, and a dot for DND. Under ~180 px wide but taller, it becomes one column. Space works as always.
- **Volume buttons (phones and tablets)** change Talky's volume while it is open and in front: after your first tap it keeps a silent media stream playing. Side effect: opening Talky pauses music from other apps, like any media app. Not used on computers.
- **Updates:** after a reconnect, Talky checks for a newer build and shows "A new version of Talky is ready — tap to update".

---

## Team admin

### Invite links

- **Each member has their own link for each of their groups.** Share it with **+ Invite** (phones open the share sheet, computers copy it) or from *Group details*. The link never changes.
- **Anyone who opens the link** picks a name and is straight in, in that group only. The link works for any number of people **until you tap Reset link** (the old link stops; people who joined stay). Admins see everyone's links in *Group details* and can **Turn off** any of them.
- A link stops working if the person who shared it leaves the group.
- **Already on Talky?** Opening a group's link adds you to that group ("You joined Fam").

### New devices and admins

- **Name already taken** → "Is this you?". *No* → pick another name. *Yes, it's me on a new device* → an admin sees "New device for <name>" in Settings → **Team** and approves it. A link alone can never sign someone in as an existing teammate. The waiting screen continues by itself once approved.
- **Admins** sign in on a new device with **I'm an admin** (name + admin code: the `ADMIN_CODE=` line in `.secrets.local`). The admin code also **starts a brand-new, empty team**.
- Any member can become admin in Settings → Team → "Admin code"; admins promote others with **Make admin**.
- Settings → Team shows each person's status (✅ App / 🔔 Alerts), pending device requests, and members.
- **Remove someone from the team:** Settings → Team → Members → **Remove**. They are signed out on every device and need a new invite link to come back. The last admin can't be removed or demoted.
- **New admin code:** `node scripts/gen-secrets.mjs --rotate-admin-code && node scripts/push-secrets.mjs`.

### Sessions

There is no team passcode any more; joining is by invite link. `TEAM_PASSCODE` is still a **required** secret because session signing uses it as a fallback, but it no longer lets anyone in. Sessions are signed with `SESSION_SECRET` + `SESSION_SEED`. To sign everyone out (e.g. after a lost phone), change `SESSION_SEED`; admins then sign in again with **I'm an admin**.

---

## Troubleshooting: "I can't hear someone"

Open **Settings → Connection check**. It shows each teammate's connection (connected, direct or via relay) and live **hearing** / **sending** rates. While someone holds the button for you, *hearing* should be about 2–5 KB/s and the row should say *playing*.

| What you see | Meaning |
| --- | --- |
| *hearing* ≈ 0 while they talk | Their voice isn't reaching you. Check that they picked you and you are not on DND. If it says *failed*, the network needs a [TURN relay](#turn-relay-optional). |
| *hearing* > 0 and *playing*, but silent | Your device output: volume, output device, or the iPhone earpiece ([above](#known-limitations)). |
| *playback blocked* | Tap the orange "Tap here to turn sound on" banner. |
| "Can't reach <name>" | Peer-to-peer failed on that network; see [TURN relay](#turn-relay-optional). |
| Microphone blocked | A banner explains how to allow it in the browser. |

---

## How it works

```
 Browser (Preact PWA)                   Cloudflare Worker                Durable Object "Team" (SQLite)
 ├─ getUserMedia (EC / NS / AGC)        ├─ static assets (dist/)    ──►  ├─ members, groups, invite links
 ├─ 1 RTCPeerConnection per teammate    ├─ /api/health                   ├─ push subscriptions
 │  device, kept open                   └─ /api/* → Team DO              ├─ presence (WebSocket Hibernation)
 ├─ per-peer clone of the mic track                                      ├─ relays offers / answers / ICE
 ├─ voice-effect AudioWorklet                                            ├─ relays talk-start/stop, enforces DND
 └─ service worker (app shell + push)                                    └─ sends Web Push (VAPID) to closed apps
                 ▲                                                                       │
                 └──── audio: peer-to-peer WebRTC mesh (Opus) · STUN: Google · TURN: Cloudflare (optional)
```

### API routes

| Route | Purpose |
| --- | --- |
| `GET /api/health` | `{ ok, configured, turn, push, vapid }` (public VAPID key only). |
| `POST /api/join`, `GET /api/join/status` | Join with an invite link or admin code; poll a pending new-device request. |
| `GET /api/invite` | Look up an invite link. |
| `POST /api/signin` | One-time sign-in link (Safari → Home Screen app). |
| `/api/ws` | Signalling and presence WebSocket. |
| `GET /api/state`, `POST /api/action` | Team state and actions (groups, mute, admin, etc.). |
| `GET /api/me`, `DELETE /api/me` | The signed-in member; `DELETE` leaves the team. |

One team per deployment: every request goes to the Durable Object named `team`. Automated tests pass `?team=e2e-xxxx` to get an isolated, throwaway Durable Object.

### Design details

- **Instant talk.** All peer connections open when you come online and stay open. Pressing the button enables the mic clone for the chosen peers and attaches it with `replaceTrack`; releasing disables and detaches it, so **no packets flow to anyone you are not talking to** (the tests check this with `getStats`).
- **Perfect negotiation.** Polite/impolite roles come from comparing device ids. Each connection carries a server-clock-based session number; when one side rebuilds a connection the other adopts the newer session and drops stale messages, so simultaneous joins or reconnects can't deadlock.
- **Reconnects rebuild the mesh.** After any signalling reconnect (network change, or everyone at once after a deploy) the reconnecting device rebuilds its peer connections with a newer session. An old connection that only *looks* connected can be half-dead and caused one-way audio before this rule. [`tests/reconnect-stress.spec.ts`](tests/reconnect-stress.spec.ts) drops everyone's socket 8× and checks all 6 directions each time.
- **Recovery.** WebSocket reconnects with exponential backoff (0.5 s → 15 s, with jitter) and immediately when the network returns. ICE restarts after 3 s *disconnected* or on *failed*; the connection is rebuilt if that doesn't recover within 15 s. A heartbeat (ping every 10 s, answered by the runtime without waking the object) and a 30 s sweep drop dead clients after ~45 s. A brief signalling blip doesn't tear down working audio.
- **Auth.** Joining needs a member's invite link (a random 96-bit code); the admin code is compared in constant time. Bad links and wrong codes are limited to 8 per 15 minutes per IP. The Durable Object issues an HMAC-signed session token, sent in the WebSocket subprotocol header so it never appears in a URL. Sockets without a valid token are closed with code 4401.
- **DND is enforced twice:** the sender's app never enables a track to a DND peer, and the server refuses to relay talk-start (and push) to them.
- **Web Push** is implemented with Web Crypto only (RFC 8291 / RFC 8292), no Node libraries, in [`worker/push.ts`](worker/push.ts).
- **TURN credentials** are short-lived (48 h, refreshed on every reconnect), minted through Cloudflare's `generate-ice-servers` API in [`worker/turn.ts`](worker/turn.ts). The long-lived TURN key never reaches the browser.
- **Photos** are resized in the browser to a 128×128 JPEG (~6 KB) and stored in the Durable Object.
- **No database service:** all state lives in the SQLite-backed Durable Object. Hard limits in `worker/team.ts` include 100 members, 50 groups and 20 pending join requests.
- **Motion:** animation rules and tokens are documented in [MOTION.md](MOTION.md) and enforced by [`tests/motion.spec.ts`](tests/motion.spec.ts).

---

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | [Preact](https://preactjs.com) + TypeScript, built with [Vite](https://vite.dev) |
| Audio | WebRTC (Opus) mesh, Web Audio, AudioWorklet voice effects |
| PWA | Web App Manifest, Service Worker, Push API, Notifications API |
| Backend | Cloudflare Workers + one SQLite-backed Durable Object (`Team`), WebSocket Hibernation |
| Push | Web Push with VAPID, implemented on Web Crypto |
| NAT traversal | Google STUN; optional Cloudflare Realtime TURN |
| Tests | [Playwright](https://playwright.dev) (Chromium and WebKit) |
| Tooling | [Wrangler](https://developers.cloudflare.com/workers/wrangler/) |

---

## Self-hosting

### Requirements

- A Cloudflare account (the Workers Free plan is enough; SQLite-backed Durable Objects are included).
- Node.js and npm.
- Wrangler logged in: `npx wrangler login`.

### First deploy

```bash
git clone https://github.com/helloalihaji/Talky.git
cd Talky
npm install

# 1. Create .secrets.local (git-ignored) with fresh secrets; nothing is printed.
node scripts/gen-secrets.mjs --subject https://<your-worker-url>

# 2. Build the front-end and deploy the Worker (config: wrangler.jsonc).
npm run deploy

# 3. Upload every KEY=VALUE in .secrets.local as Worker secrets.
node scripts/push-secrets.mjs
```

Check `https://<your-worker-url>/api/health`: it should show `"configured": true` and `"push": true`. Then open the site, choose **I'm an admin**, enter a name and the `ADMIN_CODE` from `.secrets.local` to start your team, and share your invite link.

Redeploy later with `npm run deploy` (runs `vite build && wrangler deploy`).

### Secrets

All secrets are set with `wrangler secret put` / `scripts/push-secrets.mjs` in production, or in `.dev.vars` locally. Never commit them.

| Secret | Required | Created by `gen-secrets.mjs` | Purpose |
| --- | --- | --- | --- |
| `TEAM_PASSCODE` | Yes | Yes | Legacy; still a fallback for session signing. Without it (or `SESSION_SECRET`) the API returns `503`. |
| `SESSION_SECRET` | Yes | Yes | HMAC key for session tokens. |
| `SESSION_SEED` | No | No | Extra part of the signing key; change it to sign everyone out. |
| `ADMIN_CODE` | For admins | Yes (`--rotate-admin-code` to renew) | Start a new team, sign in as admin, become admin. |
| `VAPID_PUBLIC_KEY` | For push | Yes | base64url raw P-256 public key. |
| `VAPID_PRIVATE_KEY` | For push | Yes | base64url private scalar `d`. |
| `VAPID_SUBJECT` | For push | With `--subject` | Contact URL or `mailto:` for push services. |
| `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` | No | No | Cloudflare Realtime TURN; see below. |

`gen-secrets.mjs` keeps existing values and only fills in what is missing (or what you ask it to rotate with `--rotate-passcode` / `--rotate-admin-code`).

### TURN relay (optional)

**Off by default.** Cloudflare TURN is free up to 1,000 GB/month, but turning it on requires a payment method on the Cloudflare account. A card-free alternative would be Metered.ca's free plan (500 MB/month, short-lived credentials via its API); that needs a small adapter next to `worker/turn.ts`, which is not written yet.

The Cloudflare TURN code is already deployed and turns on as soon as both secrets exist:

1. Cloudflare dashboard → **Realtime** → **TURN Server** → **Create** (name it `talky`).
2. Copy the **Turn Token ID** and **API Token**.
3. In the repo folder, run each command and paste the value when prompted:
   ```bash
   npx wrangler secret put TURN_KEY_ID
   npx wrangler secret put TURN_KEY_API_TOKEN
   ```
4. Check that `https://<your-worker-url>/api/health` shows `"turn": true`, then run `npm run test:deployed`. The TURN test forces all media through the relay and checks that audio still flows.

---

## Development

```bash
npm install
npx playwright install chromium   # add "webkit" to run the Safari-engine test
```

Create `.dev.vars` (git-ignored) with local-only secrets:

```
TEAM_PASSCODE=local-test-passcode
SESSION_SECRET=<any long random string>
ADMIN_CODE=<any local admin code>
```

`ADMIN_CODE` is needed locally to start a team, and the tests read it from `.dev.vars` (or from the `TALKY_ADMIN_CODE` environment variable).

| Command | What it does |
| --- | --- |
| `npm run dev` | `vite build && wrangler dev --port 8787` → http://localhost:8787 |
| `npm run build` | Build the front-end into `dist/` |
| `npm run typecheck` | Type-check the app and the Worker |
| `npm test` | Playwright suite against a fresh local `wrangler dev` on port 8788 |
| `npm run test:deployed` | Same suite against `TALKY_URL` (see below) |
| `npm run deploy` | Build and `wrangler deploy` |
| `npm run icons` | Regenerate the PWA icons in `public/icons/` |

Other scripts in [`scripts/`](scripts): `gen-secrets.mjs` and `push-secrets.mjs` (above), plus `render-mockups.mjs`, `render-onboarding-mockups.mjs`, `screenshots.mjs` and `responsive-shots.mjs` for design images. The render scripts expect HTML mockups under `design/` that are not in this repository, and the two screenshot scripts still use the old passcode join flow, so they need updating before use.

---

## Testing

```bash
npm test
TALKY_URL=https://<your-worker-url> npm run test:deployed
```

**Wait about 5 minutes after a deploy** before running against production: while Cloudflare rolls out a new version the server restarts, everyone briefly reconnects, and the strict reconnect stress test can fail in that window. The deployed run reads the admin code from `.secrets.local` to start throwaway test teams and removes its test teammates afterwards. Each test file uses its own channel (`?team=e2e-…`, a separate Durable Object), so the real team is never touched.

**Automated** (Playwright, Chromium with a fake mic, 3 browser contexts):

- presence; all peer connections reach `connected`;
- **A → B: B's inbound audio bytes rise and C's stay at exactly 0**; release → B's bytes stop;
- Space and multi-person talk; window blur stops talking;
- DND disables the button, and a client that bypasses the UI still can't reach the DND person;
- reload, dropped signalling socket and offline/online recovery; reconnect stress;
- joining without a link, made-up links, wrong admin codes and forged tokens are refused;
- invite links, reset, mute and remove rules; closing a tab marks you offline;
- Connection check shows live audio; emoji and sounds (arrival, DND, sounds off, mute, anti-spam); a voice effect still carries voice;
- **Chrome ⇄ Safari engine (WebKit)**: voice arrives and plays both ways;
- Web Push encryption and VAPID verified by independent decryption, and a real push delivered to a closed app via Chrome + FCM;
- TURN credential minting (a forced-relay audio test runs once TURN is configured);
- responsive layouts, setup flow, update banner, multi-device, motion tokens.

**Check by ear:** audio quality and latency, beeps, sound effects and voice effects, echo cancellation with speakers, and real-iPhone behaviour (speaker vs earpiece, Home Screen notifications, notification tap opening the app).

---

## Free-tier limits

Cloudflare Workers Free plan, for a team of about 5:

| Thing | Free limit | Talky's use |
| --- | --- | --- |
| Worker requests | 100,000 / day | Joins and WebSocket opens: tiny. Static files are free. |
| Durable Object requests | 100,000 / day | ~2,900/day for the 30 s sweep while anyone is online, plus WebSocket messages (20 messages = 1 request). Heartbeat pings don't wake the object. |
| Durable Object duration | 13,000 GB-s / day | Hibernation: idle connections cost nothing. |
| SQLite storage | 5 GB; 5 M rows read / 100 k rows written per day | A few KB in total. |
| Cloudflare TURN (if enabled) | 1,000 GB / month, then $0.05/GB | Voice ≈ 20–40 MB per hour of *relayed* talking; most traffic is direct. |
| Google STUN, Web Push (FCM / Apple / Mozilla) | Free | — |

If a daily limit were ever hit, those operations fail until 00:00 UTC.

---

## Project structure

```
Talky/
├── src/                 # Preact front-end
│   ├── app.tsx          # UI: join, setup, talk screen, groups, settings
│   ├── engine.ts        # WebRTC mesh, signalling, presence, reconnects
│   ├── audio.ts         # Web Audio beeps and chimes
│   ├── voicefx.ts       # Voice-effect chains
│   ├── fun.ts           # Emoji and sound effects
│   ├── setup.ts         # Notifications / install onboarding checks
│   ├── push.ts          # Push subscription
│   ├── protocol.ts      # Shared message types (app ⇄ Worker)
│   └── …                # api, mic, platform, storage, update, icons
├── worker/              # Cloudflare Worker
│   ├── index.ts         # Entry: assets, /api/health, routing to the Team DO
│   ├── team.ts          # Durable Object: members, groups, invites, WebSocket, DND, push
│   ├── auth.ts          # Session tokens
│   ├── push.ts          # Web Push (VAPID + aes128gcm)
│   └── turn.ts          # STUN / TURN ICE servers
├── public/              # Service worker, manifest, icons, sounds, fx-worklet.js, _headers
├── tests/               # Playwright specs
├── scripts/             # Secrets, icons, sound generation, screenshots, mockups
├── design/              # talky-real-app.png
├── MOTION.md            # Motion guidelines
├── wrangler.jsonc       # Worker, assets and Durable Object config
├── vite.config.ts
└── playwright.config.ts
```

---

## Credits

The sound effects in `public/sounds/` are synthesised from code by [`scripts/make-sounds.mjs`](scripts/make-sounds.mjs) (no recordings or third-party samples) and dedicated to the public domain under [CC0 1.0](public/sounds/LICENSE.md). Regenerate them with `node scripts/make-sounds.mjs` (needs `ffmpeg`); each is 2.5 s or less, about 3–20 KB, ~270 KB in total.

---

## License

MIT — see [LICENSE](LICENSE).
