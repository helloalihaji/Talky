# Talky

Push-to-talk walkie-talkie for a small remote team (about 5 people, works up to ~10).
Open the app, tap a teammate (or **Everyone**), hold the big button and talk. Your voice plays
live on their device. Release to stop. There's no call to set up and no ringing.

![Talky screens](design/talky-real-app.png)

---

## Install it

Open the **invite link** a teammate sent you, pick a name and a colour or photo, and tap **Join**. That's it: there is no
passcode and no waiting. Opening Talky without a link only shows "Join with an invite link". The device remembers you,
and later visits start straight away.

| Device | How to install |
| --- | --- |
| **iPhone / iPad** | Open the link in **Safari** → Share button → **Add to Home Screen**. Open Talky from the Home Screen icon (needed for notifications). |
| **Android** | Open in **Chrome** → menu ⋮ → **Install app** (or the "Install" banner). |
| **Mac / Windows** | Open in **Chrome or Edge** → install icon at the right of the address bar (or menu → *Install Talky*). In Talky you can also use Settings → **Install**. |

**Opened inside Telegram, Zalo, Instagram, Facebook…?** Those apps' built-in browsers can't install Talky or show
notifications, so Talky first shows "Open Talky in Safari/Chrome" (a button that jumps to the real browser, keeping any
invite link, plus Copy link). This happens before joining, so the login ends up in the real browser.

**Both are required.** After joining, Talky walks people through two steps, one screen at a time (on computers and Android:
notifications first, then install; on iPhone: Home Screen first, as Apple requires), and the talk screen stays locked until
both are done. It re-checks every time Talky opens or comes back to the front, so turning
notifications off or opening Talky in a plain browser tab brings the setup screen back. Browsers don't let a site install
itself or switch notifications on, so the screen guides people (an Install button in Chrome/Edge, step-by-step help on
iPhone/Safari, how to unblock notifications). Desktop Firefox can't install apps; it's told to use Chrome, Edge or Safari.
Admins see each person's status in Settings → Team (✅ App / 🔔 Alerts).

After installing:
1. Talky opens straight into the app; there's no "go online" step. If a browser still holds sound back, a
   "Tap here to turn sound on" banner appears.
2. The microphone is asked for once, at the end of setup or on your first **Hold**. Pick **Allow** (on Chrome:
   "Allow on every visit") and the browser remembers it. If you dismiss the prompt, just press Hold again.
3. **Keep screen on** is on by default (switch it off in Settings if you prefer). Settings also has **Notify me when Talky is closed**.

### Using it
- **Hold** the big button (mouse, finger, or **Space** on a keyboard) to talk to the selected person. Releasing anywhere, or switching away from the window, stops it.
- Your teammate's avatar glows green and shows "… is talking to you" when someone talks to you. There's a short beep at the start and end on both sides.
- **DND** switch at the top (on = red): on *Do not disturb* nobody can talk to you (their button is disabled and the server
  refuses to relay). Teammates can tap "Ask <name> to turn off DND". (`DND_ENABLED` in `worker/team.ts` switches DND off for everyone.)
- Grey avatar = offline. If an offline teammate has notifications on, holding the button sends them **"<name> wants to talk"**.

### ⚠️ Known limit: phones only play voice while Talky is open on screen
A web app can't keep listening when the phone is locked, Talky is in the background, or the app is closed.
This is especially true on iPhone. That's a browser/OS rule, not a bug. Live voice only plays while Talky is open
and on screen. The mitigation is **push notifications**: when someone talks to you and your app is closed or
hidden, you get "Alex wants to talk". Tapping it opens Talky, ready to listen.
On iPhone, notifications only work when Talky was **added to the Home Screen** (iOS 16.4+) and opened from there. Older iPhones that can't update to iOS 16.4 still get in once Talky is on the Home Screen; they just
don't get "wants to talk" alerts while Talky is closed (Settings says so).
**Keep screen on** (Settings) helps on a phone that sits on a desk.

### ⚠️ iPhone: voice may come out of the earpiece (quiet)
When a web page is using the microphone, iOS Safari plays all audio through the **earpiece** (the call speaker at the top),
not the loudspeaker. It's a long-standing WebKit bug ([230902](https://bugs.webkit.org/show_bug.cgi?id=230902),
[295889](https://bugs.webkit.org/show_bug.cgi?id=295889)), and web pages can't choose the output on iOS. On iPhone, either hold
the phone to your ear like a walkie-talkie, or use AirPods/headphones, which work normally.

### "I can't hear someone": Settings → Connection check
It shows each teammate's connection (connected / direct or via relay) and live **hearing** / **sending** rates.
While someone holds the button for you, *hearing* should be ~2–5 KB/s and the row should say *playing*.
- *hearing* ≈ 0 while they talk → their voice isn't reaching you. Check that they picked you, that you're not on DND, and if it says *failed*, turn on TURN (below).
- *hearing* > 0 and *playing*, but silent → it's your device output: volume, output device, or the iPhone earpiece (above).
- *playback blocked* → tap the orange "Tap here to turn sound on" banner.

---

## Team admin

### Joining (invite links, no passcode)
- **Everyone has their own link for each of their groups.** Tap **🔗 Invite friends to Fam** under the talk button: phones
  open the share sheet (WhatsApp, Telegram, Copy…), computers copy the link. It's also in *Group details*. Always the same link.
- **Anyone who opens the link** picks a name and is straight in, in that group only. No passcode, no admin approval. The link
  keeps working for as many people as you like **until you tap Reset link** (the old link stops; people who joined stay).
  Admins see everyone's links in *Group details* and can **Turn off** any of them.
- A link stops working by itself if the person who shared it leaves the group.
- **iPhone / iPad:** Safari and the Home Screen app keep separate storage, so Talky can't carry a link (or a sign-in)
  from one to the other by itself. Opening an invite link in Safari therefore says: copy the link → Add to Home Screen →
  open Talky from its icon → **Paste**. The "Join with an invite link" screen has a paste box for exactly this.
  Someone already signed in inside Safari can tap **Copy my sign-in link** (on the Home Screen step) and paste it in the
  app: it signs the app in as the same person, works once, for 30 minutes.
- **Already on Talky?** Opening a group's link adds you to that group ("You joined Fam").
- **Name already taken** → "Is this you?". *No* → pick another name. *Yes, it's me on a new device* → an admin sees
  "New device for <name>" in Settings → **Team** and approves it (a link alone can never sign someone in as an
  existing teammate). The waiting screen continues by itself once approved.
- **Admins** sign in on a new device with **I'm an admin** (name + admin code from `.secrets.local`, `ADMIN_CODE=` line).
  The admin code also starts a brand-new, empty team. Any member can become admin in Settings → Team → "Admin code";
  admins promote others with **Make admin** (no code needed).
- **Remove someone from the team:** Settings → Team → Members → **Remove** (admins). They're signed out on every device and
  need a new invite link to come back. The last admin can't be removed or demoted (so the team never locks itself out).
- New admin code: `node scripts/gen-secrets.mjs --rotate-admin-code && node scripts/push-secrets.mjs`.

### Groups (how talking works)
- **One page:** your groups sit together in a box at the top; below them is **everyone** you share a group with, wrapped
  in rows (no sideways scrolling).
- **Pick who hears you:** tap people (several, if you like) — their ⚡ instant group shows on top right away — or
  **one group**, which shows only that group's people (tap one of them to talk to just that person). The bar under
  the people says exactly who will hear you; **Clear** empties it. Tap again to un-pick.
- Tapping someone who can't be picked shows why in a short message at the top.
- **The round Hold button is at the bottom** of the screen on every size, with Invite friends under it.
- **Who hears you is shown on the button itself:** small avatars sit in a curved, slightly overlapping row on its top
  edge (grey = offline, dark with a red dot = Do not disturb, green ring = hearing you right now while you talk; more
  than 8 → "+N"). There's no "Hold to talk to …" line and no help text; while talking, the timer is inside the button.
- **Instant groups ⚡:** talking to several people (or a group plus people) makes an *instant group* for exactly those
  people. It appears at the front of the groups row for each of them — only they can see it — already picked on their
  phones when you talk, so holding the button replies to all of them. It disappears after **10 minutes of quiet**;
  tap **Save** on the bar to keep it as a normal group (you give it a name).
- **Who can't be picked:** someone on Do not disturb (tap them → "Ask to turn off DND"), someone who muted you, and
  someone offline without notifications. Offline people *with* notifications get a "wants to talk" alert.
- **Slide up to lock** (like Telegram voice notes): while holding, slide your finger or mouse up to the 🔒 above the
  button and let go — you keep talking hands-free until you tap the button (now a ■ stop button). On a keyboard: hold
  Space, press ↑, let go; Space again stops. A locked talk stops if Talky goes to the background, and after 10 minutes.
- **Group picked + Edit/Details** on the bar opens the group's page (members, mute, remove, invite link, rename).
- **Privacy:** you only see people who share a group with you. Only **admins** see the whole team (Settings → Team).
- **New people** land in the group whose link they opened, and see only that group's people.
- **Creating groups:** anyone can create a group from people they can already see; admins can use anyone.
  The creator and admins can rename or delete it; any member can **Leave group**.
- When this model was introduced, everyone already on the team was put into a starting group called **Team** so nobody lost
  contact. Reorganise or delete it as you like.
- **Adding people:** any member can add teammates they already know (from another shared group) under *Add people you
  know*, or bring in anyone new with their invite link.
- **Removing people from a group:** only an **admin**, or **the person who added / invited them** (*Group details* shows
  "Added by …" under each name and a **Remove** button where you're allowed).
- **Mute (don't hear someone):** pick the person → **🔇 Mute <name>** under the people, or *Group details* → **🔇 Mute**.
  You stop hearing them everywhere (voice, doorbell, notifications). They are told: they see "Muted you" on your tile, and
  can't talk to you directly or nudge you; when they talk to the whole group, you just don't hear it. **🔊 Unmute** anytime.
- Do not disturb and "wants to talk" notifications still work per person.

### Sounds
- Sounds play **once per conversation**: the first press (and the first time you hear someone) chimes; quick back-and-forth
  presses after that are silent until there has been **a minute of quiet**.
- Someone starts talking to you: a short **xylophone doorbell**.
- Someone nudges you while Talky is open (also in a background tab): the doorbell, then a tiny squeaky
  **"Come to Talky!"** in the device's own voice.
- While Talky is closed, notifications use the phone's/computer's own notification sound (browsers don't allow custom
  sounds for web-app notifications); the nudge notification reads **"Come to Talky! 🔔"**.
- Sound previews: `design/sounds.html`, `design/sounds-2.html`, `design/sounds-3.html` (open in Chrome).

### The bar at the bottom: Talk · Emoji · Sound
- The people list fills the screen and scrolls; the controls float on top of it at the bottom (the talking line, the pick
  bar, the circle and a floating bar of three icons) over a fade to the background, so the list slides underneath. On a short,
  wide window (phone in landscape) the list stays on the left and the controls on the right instead.
- An orange pill slides to the chosen icon and the content springs in from that side. Emoji, sounds and nudges go to
  **whoever is picked**, like your voice. Space, or someone starting to talk to you, brings it back to **Talk**.
  **Invite** is a quiet "+ Invite" link at the end of the "Talk to" line.
- **Talk:** the Hold circle, with **who hears you** as a row of faces above it (up to 7, then "+N"). The voices wait on its
  left and right: Helium to the left of Normal, Movie trailer and Radio DJ to the right. Swiping beside the
  circle follows the finger 1:1, stretches a little past the ends, and a flick carries on before it settles with a soft spring;
  tapping a voice or ← → work too. The circle then reads "Hold to talk as Movie trailer", the Talk icon in the bar shows the
  voice, and listeners see "Alex 🎬 is talking to you". Voice effects: `src/voicefx.ts`. Pitch shifting runs in a small
  audio worklet (`public/fx-worklet.js`); Movie trailer adds levelling and a synthetic hall, Radio DJ an on-air EQ,
  compression and a small studio; every chain ends in a limiter.
- **Emoji:** all 18 at once as round bubbles in three rows of six, no names: everyday reactions (🔥 😂 👍 ❤️ 👏 😮 😢 🎉) and
  rude ones (🖕 💩 🤬 🙄 🤮 🤡 💀 😒 🥱 🤦). Tap one to send it (the last one sent has an orange ring); hold it for a big burst.
  They pop on the sender's avatar, float up the screen ("Show emoji bursts" in Settings) and show as a line under the list.
- **Sound:** bubbles in five rows of five: **🔔 Nudge** first (it nudges everyone picked who is on DND, away, or offline
  with notifications on; a badge shows how many), then 24 recorded crazy, rude and funny sound effects: Strong / Wet /
  Triple / Balloon fart, Fart + laugh, Toilet flush, Sneeze, Snore, Sloppy kiss, Goat, Rooster, Donkey, Monkey laugh, Rubber
  duck, Squeaky toy, Clown horn, Bonk, Cartoon laugh, Evil laugh, Monster voice, Monster roar, Siren, Explosion, Wrong
  buzzer. Tap one to play it for everyone picked (you hear it too); hold it to hear it first, just you. They play once, only
  on the device where your voices play, also when Talky is in a background tab or minimised on a computer (phones pause
  web apps in the background, so there they only play while Talky is on screen).
- The clips live in `public/sounds/` (each ≤ 2.5 s, about 5–21 KB, ~420 KB in all). They come from **Mixkit** under the
  [Mixkit Sound Effects Free License](https://mixkit.co/license/#sfxFree) (free in apps, no credit needed; not to be
  redistributed as loose files), trimmed and loudness-matched with ffmpeg. Only a sound's name is sent; every device plays its
  own copy, fetched quietly a few seconds after Talky opens.
- **Rules:** people who muted you get nothing; on Do not disturb, emoji still show but sounds stay silent ("not played on
  DND"), unless they turn on **Sounds on Do not disturb**; offline people get nothing (no notification); anti-spam is
  one sound every 3 s and 5 emoji per 10 s per person (checked in the app and again on the server).
- Settings → **Emoji & sounds**: teammates' sounds on/off, emoji bursts on/off, sounds on DND, sound volume, voice effect.

### Reaching people who are offline or away
- **Away** = Talky is open but in the background on all of that person's devices. You can still talk to them, or nudge them.
- Admins see who has notifications on in Settings → Team (🔔 Alerts); those people can be reached while Talky is closed.
- Pick one offline person: holding the button sends them "<you> wants to talk" (talking to a whole group never notifies
  offline members), or tap **🔔 Nudge <name>** to send
  "<you> is asking you to come online". Nudges are limited to one per minute per person.
- Someone on **Do not disturb** can be asked to switch it off: pick them → **🔔 Ask <name> to turn off DND**. If their
  app is open they see "<you> wants to talk to you" with a **Turn off DND** button; if it's closed they get it as a
  notification.
- Without notifications on (Settings → *Notify me when Talky is closed*; on iPhone, Talky must be
  added to the Home Screen first). Talky then can't reach them while their app is closed.

### Session secrets
There is no team passcode any more (joining is by invite link). The old `TEAM_PASSCODE` secret is kept only because session
signing still uses it as a fallback; it no longer lets anyone in. Sessions are signed with `SESSION_SECRET` + `SESSION_SEED`.
To deliberately sign everyone out (e.g. after a lost phone), change `SESSION_SEED`. Be aware that this also signs out the
admins; they sign in again with **I'm an admin**.

---

## TURN relay: currently OFF (decision 2026-10-13)

Cloudflare's TURN is free up to 1,000 GB/month, **but its dashboard requires a payment method on file**. We chose not to add a card,
so TURN is skipped for now. Talky works directly (peer-to-peer) on normal home/office Wi-Fi. If someone on mobile data or a strict
network sees **"Can't reach <name>"**, the planned card-free option is **Metered.ca's free plan** (500 MB/month, no card, short-lived
credentials via its API). The Worker would need a small Metered adapter next to `worker/turn.ts`.

## Turn on the Cloudflare TURN relay (only if you add a payment method)

Without TURN, about 10–20% of networks (some mobile carriers, strict office firewalls) can't connect peer-to-peer.
Talky then shows "Can't reach <name>". The code for Cloudflare Realtime TURN is deployed. It turns on as soon as the two
secrets exist:

1. Cloudflare dashboard → **Realtime** → **TURN Server** → **Create** (name it `talky`).
2. Copy the **Turn Token ID** and **API Token** it shows.
3. In this folder, run each command and paste the matching value when prompted:
```bash
npx wrangler secret put TURN_KEY_ID
```
```bash
npx wrangler secret put TURN_KEY_API_TOKEN
```
4. Check: `https://<your-worker-url>/api/health` shows `"turn":true`. Then run `npm run test:deployed`. The TURN test forces all
   media through the relay and checks that audio still flows.

The Worker mints **short-lived** credentials (48 h, refreshed on every reconnect) through Cloudflare's
`generate-ice-servers` API. The long-lived TURN key never reaches the browser.

---

## Develop, test, redeploy

```bash
npm install
npx playwright install chromium
```

**Local:** `.dev.vars` (git-ignored) holds local-only secrets:
```
TEAM_PASSCODE=local-test-passcode
SESSION_SECRET=<any long random string>
```
```bash
npm run dev
```
That builds and serves at http://localhost:8787.

**Tests** (Playwright, Chromium with a fake mic):
```bash
npm test
```
That runs against a fresh local `wrangler dev`.
```bash
TALKY_URL=https://<your-worker-url> npm run test:deployed
```
That runs the same suite against production. **Wait ~5 minutes after a deploy first**: while Cloudflare rolls out a new
version the server restarts, everyone briefly reconnects (users may see "Reconnecting…" for a second), and the strict
reconnect stress test can fail during that window. It reads the admin code from `.secrets.local` (to start its throwaway test teams) and removes its test teammates afterwards.

**Redeploy:**
```bash
npm run deploy
```
That builds the front-end, then runs `wrangler deploy`.

**New secrets / first deploy on another account:** `node scripts/gen-secrets.mjs --subject https://<your-url>`,
then `npm run deploy`, then `node scripts/push-secrets.mjs`.

Other scripts: `npm run icons` (regenerate PWA icons), `node scripts/render-mockups.mjs` (design mockups),
`npm run typecheck`.

---

## How it works

```
 Browser (Preact PWA)                    Cloudflare Worker  ─────────►  Durable Object "Team" (SQLite)
 ├─ getUserMedia (EC/NS/AGC on)          ├─ static assets (dist/)        ├─ members, push subscriptions
 ├─ 1 RTCPeerConnection per teammate     ├─ /api/join  (invite → token) ├─ presence via WebSocket Hibernation
 │   device, opened when you go online   ├─ /api/ws    (WebSocket)       ├─ relays offers/answers/ICE
 ├─ per-peer clone of the mic track      └─ /api/me    (leave team)      ├─ relays talk-start/stop, enforces DND
 └─ service worker (app shell + push)                                    └─ sends Web Push (VAPID) to closed apps
                  ▲                                                              │
                  └──────── audio: peer-to-peer WebRTC mesh (Opus), STUN: Google; TURN: Cloudflare ─┘
```

- **Instant talk.** All peer connections open when you go online and stay open. Pressing the button doesn't
  negotiate anything. It enables the mic clone for the chosen peer(s) and attaches it with `replaceTrack`. Releasing
  disables and detaches it, so no packets at all flow to anyone you're not talking to (the tests check that with `getStats`).
- **Perfect negotiation.** Polite/impolite roles come from comparing the two device ids. Each connection also carries a
  session number (server-clock based). When one side rebuilds a connection, the other side adopts the newer session
  and drops stale messages, so simultaneous joins or reconnects can't deadlock.
- **Reconnects rebuild the mesh.** After any signalling reconnect (network change, or every client at once after a deploy),
  the reconnecting device rebuilds its peer connections with a newer session; the others adopt it. An old connection that
  merely *looks* connected can be half-dead (its partner replaced it while our messages were lost), which caused one-way
  audio before this rule. `tests/reconnect-stress.spec.ts` drops everyone's socket 8× and checks all 6 directions each time.
- **Updates.** After a reconnect the app checks whether a newer build is deployed and shows "A new version of Talky is
  ready — tap to update".
- **Recovery.** WebSocket reconnects with exponential backoff (0.5 s → 15 s, with jitter) and immediately when the
  network comes back. ICE restarts after 3 s "disconnected" or on "failed", and the connection is rebuilt if that
  doesn't recover it within 15 s. A heartbeat (ping every 10 s, answered by the runtime without waking the object)
  plus a 30 s sweep drop dead clients after ~45 s. A brief signalling blip doesn't tear down working audio.
- **Auth.** Joining needs a member's invite link (a random 96-bit code); the admin code is checked in constant time. Bad links and wrong codes are limited to 8 per 15 minutes per IP. The Durable Object issues an
  HMAC-signed session token. The browser sends it in the WebSocket subprotocol header, so it never appears in a URL.
  Sockets without a valid token are closed with code 4401.
- **Do not disturb** is enforced twice: the sender's app never enables a track to a DND peer, and the server refuses to
  relay talk-start (and push) to them.

### Decisions made along the way
- **App name "Talky"** and workers.dev, as requested. One team per deployment.
- **Same name = same person** across devices. Your own other devices aren't in your mesh, so your voice never plays on them.
- **Microphone only open around talking:** pressing Hold opens the mic (no prompt after the first time) and it closes
  10 seconds after your last talk, so the "microphone in use" indicator (orange dot on Mac/iPhone) only shows then.
  The first press after a quiet spell takes a fraction of a second to start; the start beep covers it.
- **Tiny desktop window:** make the Talky window very small and it adapts. Under ~180 px tall (e.g. 96 × 96) it's just the
  Hold button, with who hears you as tiny faces on its edge, the talker's face when someone talks to you, and a dot
  top-right for Do not disturb. Under ~180 px wide but taller, it's one column: the button on top (with who hears you
  under it), then your groups, then your people, and ⚙ at the bottom. Space works as always (Space + ↑ locks).
- **Volume buttons (phones and tablets)** change Talky's volume (not the ringer) while Talky is open and in front: after
  your first tap it keeps a silent media stream playing. It stops in the background. Not on computers, where it isn't
  needed and browsers would list it in their media controls.
  Side effect: opening Talky pauses music from other apps, like any media app.
- **Several devices on at once (e.g. phone + laptop):** teammates' voices play only on the device you **last talked on**.
  Your other devices stay silent (no voice, no doorbell) and show "Voices play on your other device · **Play here**".
  Talk on the other device, or tap **Play here**, to switch. If that device goes offline, all your devices play again.
- **No microphone yet?** Talky still starts and you can hear the team; the mic is requested on the first press. If it's
  blocked, a banner explains how to allow it.
- **Push is sent** when every one of the target's devices is closed or hidden. It's throttled to one per talker→listener every 45 s.
- **Photos** are resized in the browser to 128×128 JPEG (~6 KB) and stored in the Durable Object.
- **No database service.** All state lives in the SQLite-backed Durable Object, as required.
- **Web Push** is implemented with WebCrypto only (RFC 8291/8292), no Node libraries. It's verified by an independent decryption test
  and by a real delivery test through Google's push service.

---

## Free-tier limits that apply (Cloudflare Workers Free plan)

| Thing | Free limit | Talky's use for ~5 people |
| --- | --- | --- |
| Worker requests | 100,000 / day | joins + WebSocket opens: tiny. Static files are free. |
| Durable Object requests | 100,000 / day | ~2,900/day for the 30 s heartbeat sweep while anyone is online, + WebSocket messages (billed 20 messages = 1 request). Heartbeat pings are answered without waking the object. |
| Durable Object duration | 13,000 GB-s / day | Hibernation means idle connections cost nothing. |
| SQLite storage | 5 GB, 5 M rows read / 100 k rows written per day | a few KB in total. |
| Cloudflare TURN (if enabled) | 1,000 GB / month free (shared with Realtime SFU), then $0.05/GB | voice ≈ 20–40 MB per hour of *relayed* talking. Most traffic goes direct. |
| Google STUN | free | — |
| Web Push (FCM / Apple / Mozilla) | free | — |

If a daily limit were ever hit, those operations fail until 00:00 UTC. At this team size that's very unlikely.

---

## What's tested automatically vs. by ear

Automated (Playwright, Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`; 3 browser contexts):
presence; all peer connections reach `connected`; **A→B: B's inbound audio bytes rise and C's stay at exactly 0**;
release → B's bytes stop; Space + "Everyone" reaches both; window blur stops talking; DND disables the button,
and a client that bypasses the UI still can't reach the DND person; reload reconnects and talking works again;
the signalling socket dropping reconnects on its own; offline banner and recovery; joining without a link, made-up links, wrong admin codes and forged tokens are refused; invite links, reset, mute and remove rules;
closing a tab marks you offline; Connection check shows live audio; emoji and fun sounds (arrival, DND, sounds off,
mute, anti-spam) and a voice effect still carrying voice; **Chrome ⇄ Safari engine (WebKit)** voice arrives
and plays both ways. Each test file runs in its own throwaway channel (`?team=e2e-…`, a separate Durable Object), so running
the suite against production never touches the real team. Plus: Web Push encryption/VAPID verified by independent decryption, a real push delivered
to a closed app via Google Chrome + FCM, and TURN credential minting (a forced-relay audio test runs once TURN is configured).

**Not automatable, please check by ear:** audio quality and latency, the beeps, how the fun sounds and voice effects sound, echo cancellation with speakers,
behaviour on a real iPhone (speaker vs earpiece routing, Home Screen notifications, notification tap opening the app).
