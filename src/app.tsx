import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { FUN_EMOJI, FUN_SOUNDS, VOICE_FX, type Group, type Member } from './protocol';
import { Engine, FUN_SHOW_MS, funPrefs, type FunEvent } from './engine';
import { act, getPending, getSession, inviteInfo, inviteLink, join, joinStatus, leaveTeam, parseTalkyLink, setPending, setSession, shrinkPhoto, signinLink, signinWithCode, takeInviteFromUrl, type JoinResult, type Session } from './api';
import { beep, stopKeepAlive, unlockAudio } from './audio';
import { burst, playFunSound, preloadFunSounds } from './fun';
import { getMic, micErrorText } from './mic';
import { applyUpdate } from './update';
import { checkSetup, enableNotifications, help as helpLines, realBrowserLinks, refreshSubscription, stepOrder, type SetupStatus } from './setup';
import { load, save } from './storage';
import { canInstall, haptic, inAppBrowser, isAndroid, isIOS, isIPad, isPhone, isStandalone, onInstallable, promptInstall, setKeepAwake, wakeLockSupported } from './platform';
import { currentSubscription, pushSupport, subscribe, unsubscribe } from './push';
import { Close, Gear, Logo, Mic, People } from './icons';

const COLORS = ['#ea580c', '#2563eb', '#db2777', '#059669', '#7c3aed', '#0891b2', '#ca8a04', '#475569'];

declare global {
  interface Window {
    talky?: Engine;
  }
}

type Phase =
  | { kind: 'join'; message?: string }
  | { kind: 'waiting'; requestToken: string; name: string }
  | { kind: 'checking' }
  | { kind: 'setup' }
  | { kind: 'ready' } | { kind: 'starting' } | { kind: 'live'; engine: Engine };

export function App() {
  const [session, setSess] = useState<Session | null>(getSession);
  const [phase, setPhase] = useState<Phase>(() => {
    if (session) return { kind: 'checking' };
    const pending = getPending();
    return pending ? { kind: 'waiting', ...pending } : { kind: 'join' };
  });

  /** Start the app. With the microphone if this device already allowed it (or `ask`, from a tap); otherwise the
   *  app still starts and asks for the microphone the first time the talk button is pressed. */
  const goOnline = async (ask = false) => {
    if (!session) return;
    unlockAudio(); // inside a tap this unlocks sound; otherwise the first tap anywhere does it
    setPhase({ kind: 'starting' });
    let track: MediaStreamTrack | null = null;
    let micError: string | null = null;
    // The mic opens when you press Hold (and closes again after 10 s of quiet), so the "microphone in use" indicator
    // only shows around talking. First-time setup opens it once, to ask for permission.
    if (ask) {
      try {
        track = await getMic();
        save('micOk', true);
      } catch (e) {
        save('micOk', false);
        if (ask) micError = micErrorText(e as DOMException);
      }
    }
    void refreshSubscription();
    const engine = new Engine(session.token, track);
    if (micError) engine.setMicError(micError);
    window.talky = engine;
    engine.start();
    unlockAudio(); // now that Talky is running: hold the volume buttons (works when this start came from a tap)
    setPhase({ kind: 'live', engine });
  };

  const signOut = (message?: string) => {
    if (phase.kind === 'live') phase.engine.stop();
    window.talky = undefined;
    stopKeepAlive();
    setSession(null);
    setSess(null);
    setPhase({ kind: 'join', message });
  };

  const joined = (s: Session) => {
    setSess(s);
    setPhase({ kind: 'checking' });
  };

  // Required setup (installed app + notifications), checked at launch and whenever Talky comes back to the front.
  // After that, Talky goes straight into the app: no extra tap.
  useEffect(() => {
    if (phase.kind === 'ready') void goOnline();
  }, [phase.kind]);
  // Sound that the browser kept locked during an automatic start gets unlocked by the first tap or key.
  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, []);

  useEffect(() => {
    if (phase.kind !== 'checking') return;
    void checkSetup().then((st) => setPhase(st.complete ? { kind: 'ready' } : { kind: 'setup' }));
  }, [phase.kind]);
  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      if (phase.kind !== 'ready' && phase.kind !== 'live') return;
      if (phase.kind === 'live' && phase.engine.talking) return;
      void checkSetup().then((st) => {
        if (st.complete) return;
        if (phase.kind === 'live') phase.engine.stop();
        window.talky = undefined;
        setPhase({ kind: 'setup' });
      });
    };
    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [phase]);

  // Inside Telegram / Zalo / Instagram…: get to the real browser first (before joining, so the login lands there).
  const inApp = inAppBrowser();
  if (inApp !== null) return <InAppScreen app={inApp} />;

  if (phase.kind === 'waiting')
    return (
      <WaitingScreen
        name={phase.name}
        requestToken={phase.requestToken}
        onApproved={joined}
        onDeclined={(message) => setPhase({ kind: 'join', message })}
        onCancel={() => {
          setPending(null);
          setPhase({ kind: 'join' });
        }}
      />
    );
  if (phase.kind === 'join' || !session)
    return (
      <JoinScreen
        message={phase.kind === 'join' ? phase.message : undefined}
        onJoined={(r, name) => (r.kind === 'joined' ? joined(r.session) : setPhase({ kind: 'waiting', requestToken: r.requestToken, name }))}
      />
    );
  if (phase.kind === 'checking')
    return (
      <main class="screen center">
        <div class="spinner" />
      </main>
    );
  if (phase.kind === 'setup') return <SetupScreen name={session.member.name} onGo={() => goOnline(true)} onSignOut={() => signOut()} />;
  if (phase.kind === 'starting' || phase.kind === 'ready')
    return (
      <main class="screen center">
        <div class="spinner" />
      </main>
    );
  return <MainScreen engine={phase.engine} onSignOut={signOut} />;
}

// ===================================================================== Join

function JoinScreen({ onJoined, message }: { onJoined: (r: JoinResult, name: string) => void; message?: string }) {
  const [name, setName] = useState(() => load('lastName', ''));
  const [color, setColor] = useState(() => load('lastColor', COLORS[Math.floor(Math.random() * COLORS.length)]));
  const [photo, setPhoto] = useState<string | null>(null);
  const [error, setError] = useState(message ?? '');
  const [busy, setBusy] = useState(false);
  // Joining is by a teammate's invite link. Without one, only an admin (with the admin code) can get in.
  const [invite, setInvite] = useState<string | null>(() => takeInviteFromUrl());
  const [inviteText, setInviteText] = useState<{ group: string; by: string } | null>(null);
  const [adminMode, setAdminMode] = useState(false);
  const [code, setCode] = useState('');
  /** The name belongs to someone already on the team: is it them on a new device? */
  const [taken, setTaken] = useState<string | null>(null);
  const [pasted, setPasted] = useState('');
  /** iPhone Safari with an invite: the Home Screen app has its own storage, so join there instead (unless they insist). */
  const [hereAnyway, setHereAnyway] = useState(false);
  const [copied, setCopied] = useState(false);

  /** A one-time sign-in link (from another of my devices): sign straight in as that person. */
  const redeemSignin = async (code: string) => {
    setBusy(true);
    setError('');
    try {
      const session = await signinWithCode(code);
      onJoined({ kind: 'joined', session }, session.member.name);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const url = new URL(location.href);
    const code = url.searchParams.get('signin');
    if (!code) return;
    url.searchParams.delete('signin');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    void redeemSignin(code);
  }, []);
  /** "Paste link": an invite (→ the join form) or a sign-in link (→ signed in). */
  const handlePasted = (text: string) => {
    const link = parseTalkyLink(text);
    if (!link) return setError("That doesn't look like a Talky link. Copy the whole link and paste it again.");
    setError('');
    if ('signin' in link) return void redeemSignin(link.signin);
    save('invite', link.invite);
    setInvite(link.invite);
  };
  useEffect(() => {
    if (!invite) return;
    void inviteInfo(invite).then((r) => {
      if ('error' in r) {
        setError(r.error);
        setInvite(null);
        save('invite', null);
      } else setInviteText(r);
    });
  }, [invite]);

  const submit = async (e: Event | null, existing = false) => {
    e?.preventDefault();
    if (!name.trim()) return setError('Please enter your name.');
    if (!invite && !code.trim()) return setError('Please enter the admin code.');
    setBusy(true);
    setError('');
    try {
      const r = await join(invite ? { name: name.trim(), color, photo, invite, existing } : { name: name.trim(), color, photo, adminCode: code.trim() });
      save('invite', null);
      save('lastName', name.trim());
      save('lastColor', color);
      onJoined(r, name.trim());
    } catch (err) {
      if ((err as { nameTaken?: boolean }).nameTaken) setTaken(name.trim());
      else setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!invite && !adminMode)
    return (
      <main class="screen center" data-testid="need-invite">
        <div class="brand" style="font-size:28px">
          <div class="brand-mark" style="width:40px;height:40px"><Logo /></div>Talky
        </div>
        <div class="card" style="text-align:center">
          <div style="font-size:44px;line-height:1;margin-bottom:10px" aria-hidden="true">✉️</div>
          <h1 style="font-size:22px;margin-bottom:8px"><Words text={'Join with an invite link'} /></h1>
          <p class="lede">Talky is invite-only. Ask a teammate to send you their group's link, then open it — or paste it here.</p>
          <form
            class="paste-row"
            onSubmit={(e) => {
              e.preventDefault();
              handlePasted(pasted);
            }}
          >
            <input
              class="input"
              name="paste-link"
              placeholder="Paste the link here"
              autoComplete="off"
              value={pasted}
              onInput={(e) => setPasted(e.currentTarget.value)}
            />
            {pasted.trim() ? (
              <button class="btn sm" type="submit" disabled={busy} data-testid="paste-go">Continue</button>
            ) : (
              'clipboard' in navigator && 'readText' in navigator.clipboard && (
                <button
                  class="btn sm"
                  type="button"
                  data-testid="paste-clipboard"
                  onClick={async () => {
                    try {
                      const text = await navigator.clipboard.readText();
                      setPasted(text);
                      handlePasted(text);
                    } catch {
                      setError('Tap the box, choose Paste, then Continue.');
                    }
                  }}
                >
                  Paste
                </button>
              )
            )}
          </form>
          {error && <p class="form-error" role="alert" style="margin-top:12px">{error}</p>}
        </div>
        <button class="btn ghost" onClick={() => { setAdminMode(true); setError(''); }} data-testid="admin-signin">
          I'm an admin
        </button>
      </main>
    );

  // iPhone/iPad Safari: the Home Screen app keeps its own storage, so joining here would leave the app signed out.
  if (invite && isIOS && !isStandalone && !hereAnyway)
    return (
      <main class="screen center" data-testid="ios-first">
        <div class="brand"><div class="brand-mark"><Logo /></div>Talky</div>
        <div class="card">
          <h1 style="font-size:22px;margin-bottom:8px"><Words text={inviteText ? `Join ${inviteText.group}` : 'Join Talky'} /></h1>
          {inviteText && <p class="lede" style="margin-bottom:12px">{`👋 ${inviteText.by} invited you.`}</p>}
          <p class="lede">On iPhone, Talky works from your Home Screen. Three quick steps:</p>
          <div class="ob-howto" style="margin:14px 0">
            <div class="ob-hstep">
              <span class="n">1</span>
              <span>Copy your invite link</span>
              <button
                class="btn sm"
                data-testid="ios-copy"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(inviteLink(invite));
                    setCopied(true);
                  } catch {
                    window.prompt('Copy this invite link:', inviteLink(invite));
                  }
                }}
              >
                {copied ? 'Copied ✓' : 'Copy'}
              </button>
            </div>
            <div class="ob-hstep"><span class="n">2</span><span>Share → "Add to Home Screen"</span><span class="chip2"><ShareIcon /></span></div>
            <div class="ob-hstep"><span class="n">3</span><span>Open Talky from its icon and tap <b>Paste</b></span></div>
          </div>
          {error && <p class="form-error" role="alert">{error}</p>}
        </div>
        <button class="btn ghost" onClick={() => setHereAnyway(true)} data-testid="ios-here">Join here in Safari instead</button>
      </main>
    );

  if (taken)
    return (
      <main class="screen center" data-testid="name-taken">
        <div class="brand"><div class="brand-mark"><Logo /></div>Talky</div>
        <div class="card">
          <h1 style="font-size:22px;margin-bottom:8px"><Words text={'Is this you?'} /></h1>
          <p class="lede">Someone called <b>{taken}</b> is already on the team.</p>
          {error && <p class="form-error" role="alert">{error}</p>}
          <button class="btn" style="margin-top:16px" disabled={busy} onClick={() => void submit(null, true)} data-testid="taken-me">
            Yes, it's me on a new device
          </button>
          <small class="empty" style="display:block;margin:6px 0 14px;text-align:center">An admin confirms it's you, then this device signs in.</small>
          <button class="btn secondary" disabled={busy} onClick={() => { setTaken(null); setName(''); }} data-testid="taken-other">
            No, I'll pick another name
          </button>
        </div>
      </main>
    );

  return (
    <main class="screen center">
      <div class="brand" style="font-size:28px">
        <div class="brand-mark" style="width:40px;height:40px"><Logo /></div>Talky
      </div>
      <form class="card" onSubmit={(e) => void submit(e)} noValidate>
        <h1 style="font-size:24px;margin-bottom:6px"><Words text={inviteText ? `Join ${inviteText.group}` : invite ? 'Join your team' : 'Admin sign-in'} /></h1>
        {inviteText && (
          <div class="banner info" data-testid="invite-banner" style="margin-bottom:12px">
            {`👋 ${inviteText.by} invited you to ${inviteText.group}.`}
          </div>
        )}
        <p class="lede" style="margin-bottom:18px">Pick a name and a colour so teammates know who's talking.</p>
        <div class="preview-row">
          <Avatar member={{ name: name || '?', color, photo }} />
          <div class="swatches" role="radiogroup" aria-label="Avatar colour">
            {COLORS.map((c) => (
              <button
                type="button"
                key={c}
                class={`swatch ${c === color && !photo ? 'on' : ''}`}
                style={{ '--c': c }}
                role="radio"
                aria-checked={c === color && !photo}
                aria-label={`Colour ${c}`}
                onClick={() => {
                  setColor(c);
                  setPhoto(null);
                }}
              />
            ))}
            <label class="upload">
              {photo ? 'Change photo' : '+ Photo'}
              <input
                type="file"
                accept="image/*"
                onChange={async (e) => {
                  const f = (e.currentTarget as HTMLInputElement).files?.[0];
                  if (!f) return;
                  try {
                    setPhoto(await shrinkPhoto(f));
                  } catch (err) {
                    setError((err as Error).message);
                  }
                }}
              />
            </label>
          </div>
        </div>
        <label class="field">
          <span>Your name</span>
          <input class="input" name="name" autoComplete="nickname" maxLength={24} value={name} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        {!invite && (
          <label class="field">
            <span>Admin code</span>
            <input class="input" name="admin-code" type="password" autoComplete="off" value={code} onInput={(e) => setCode(e.currentTarget.value)} />
          </label>
        )}
        <div class="mic-explain">
          <Mic />
          <div>
            Next, Talky asks for your <b>microphone</b>. It is only live while you <b>hold the button</b>, and only the teammate you pick hears you.
          </div>
        </div>
        {error && <p class="form-error" role="alert">{error}</p>}
        <button class="btn" type="submit" disabled={busy}>
          {busy ? 'Joining…' : inviteText ? `Join ${inviteText.group}` : invite ? 'Join' : 'Sign in'}
        </button>
        {!invite && (
          <button type="button" class="btn ghost" style="margin-top:6px" onClick={() => { setAdminMode(false); setError(''); }}>
            Back
          </button>
        )}
      </form>
    </main>
  );
}

// ===================================================================== Required setup (one step at a time)

/** The people who will hear you: a curved, slightly overlapping row of avatars on the top edge of the button. */
/** Text that cross-fades (out of a light blur) whenever `k` changes (MOTION.md step 4). Shows `k` unless given children. */
function Swap({ k, children, class: cls = '' }: { k: string; children?: preact.ComponentChildren; class?: string }) {
  return <>{[<span class={`swap ${cls}`} key={k}>{children ?? k}</span>]}</>;
}

/** A heading whose words fade up one after another (MOTION.md step 3); it plays again when the text changes. */
function Words({ text }: { text: string }) {
  const words = text.split(' ');
  return (
    <>
      {[
        <span class="words" key={text}>
          {words.map((w, i) => (
            <Fragment key={i}>
              <span class="w" style={{ '--w': i }}>{w}</span>
              {i < words.length - 1 ? ' ' : ''}
            </Fragment>
          ))}
        </span>,
      ]}
    </>
  );
}

function HearRing({
  people,
  size,
  state,
  tiny = false,
}: {
  people: Member[];
  size: number;
  state: (m: Member) => '' | 'off' | 'dnd' | 'hear';
  /** The 96-px window: smaller avatars, at most 4. */
  tiny?: boolean;
}) {
  if (!people.length) return null;
  const max = tiny ? 4 : 8;
  const shown: (Member | { more: number })[] = people.length > max ? [...people.slice(0, max - 1), { more: people.length - max + 1 }] : people;
  const r = size / 2 + (tiny ? 5 : 10); // the outer edge of the button's ring
  const step = 2 * Math.asin(Math.min(1, (tiny ? 6.5 : 12) / r)); // a light overlap
  const start = -Math.PI / 2 - (step * (shown.length - 1)) / 2;
  return (
    <div class={`hear-ring ${tiny ? 'tiny' : ''}`} data-testid="hear-ring" aria-hidden="true">
      {shown.map((p, i) => {
        const a = start + step * i;
        const pos = { left: `${size / 2 + r * Math.cos(a)}px`, top: `${size / 2 + r * Math.sin(a)}px`, zIndex: 20 - i, '--i': i };
        if ('more' in p) return <span key="more" class="ring-av more" style={pos}>+{p.more}</span>;
        const st = state(p);
        return (
          <span
            key={p.id}
            class={`ring-av ${st}`}
            style={{ ...pos, '--c': p.color, backgroundImage: p.photo ? `url(${p.photo})` : undefined }}
            data-name={p.name}
            data-state={st}
          >
            {p.photo ? '' : initials(p.name).slice(0, 1)}
          </span>
        );
      })}
    </div>
  );
}

/** How far (px) to slide up while holding to lock talking on. */
const LOCK_DISTANCE = 70;
const LockOpenIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2.5" />
    <path d="M8 11V7.5a4 4 0 0 1 7.6-1.7" />
  </svg>
);
const LockClosedIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2.5" />
    <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
  </svg>
);
const ChevronUpIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 15l6-6 6 6" />
  </svg>
);
const StopIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2.5" />
  </svg>
);
const BackIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M15 5l-7 7 7 7" />
  </svg>
);
const LinkIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
    <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
  </svg>
);
const CheckIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
const BellIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
);
const ShareIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3v12M8 7l4-4 4 4" />
    <path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" />
  </svg>
);
const AddSquareIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <path d="M12 8v8M8 12h8" />
  </svg>
);
const InstallIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="13" rx="2" />
    <path d="M12 8v6M9 11l3 3 3-3M8 21h8" />
  </svg>
);

function ObFrame({
  step,
  done,
  children,
  footer,
  pointer,
}: {
  step: number;
  done?: boolean;
  children: preact.ComponentChildren;
  footer?: preact.ComponentChildren;
  pointer?: preact.ComponentChildren;
}) {
  return (
    <main class="screen ob" data-testid="setup" data-step={done ? 'done' : step}>
      {pointer}
      <div class="ob-top">
        <div class="brand"><div class="brand-mark"><Logo /></div>Talky</div>
        <div class="progress" aria-label={done ? 'All set' : `Step ${step} of 2`}>
          {done ? 'All set' : `Step ${step} of 2`}
          <i class={done || step > 1 ? 'done' : 'on'} />
          <i class={done ? 'done' : step === 2 ? 'on' : ''} />
        </div>
      </div>
      <div class="ob-body">{children}</div>
      {footer && <div class="ob-foot">{footer}</div>}
    </main>
  );
}

function NotifPreview() {
  return (
    <div class="ob-stack" aria-hidden="true">
      <div class="ob-notif n2">
        <div class="ic"><Logo /></div>
        <div><b>Maya asks you to come online</b><small>Open Talky so they can talk to you.</small></div>
      </div>
      <div class="ob-notif">
        <div class="ic"><Logo /></div>
        <div><b>Alex wants to talk</b><small>Open Talky to hear them.</small></div>
        <span class="when">now</span>
      </div>
    </div>
  );
}

function SetupScreen({ name, onGo, onSignOut }: { name: string; onGo: () => void; onSignOut: () => void }) {
  const [st, setSt] = useState<SetupStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);
  const [howto, setHowto] = useState(false);
  const [justInstalled, setJustInstalled] = useState(false);
  const refresh = useForceUpdate();

  useEffect(() => {
    let alive = true;
    const check = () => void checkSetup().then((s) => alive && setSt(s));
    check();
    // Permission changes and installs happen outside the page: keep checking while this screen is open.
    const id = setInterval(check, 2000);
    const installedNow = () => {
      setJustInstalled(true);
      check();
    };
    window.addEventListener('appinstalled', installedNow);
    document.addEventListener('visibilitychange', check);
    const off = onInstallable(() => {
      refresh();
      check();
    });
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener('appinstalled', installedNow);
      document.removeEventListener('visibilitychange', check);
      off();
    };
  }, []);

  if (!st) return <main class="screen center"><div class="spinner" /></main>;
  const footer = (
    <>
      {error && <p class="form-error" role="alert">{error}</p>}
      <button class="btn ghost ob-signout" onClick={onSignOut}>Not {name}? Sign out</button>
    </>
  );
  const notifyDone = st.notify === 'done' || st.notify === 'off' || st.notify === 'unsupported';
  const installDone = st.install === 'done';

  if (st.complete)
    return (
      <ObFrame step={2} done footer={footer}>
        <div class="ob-done">✓</div>
        <h1><Words text={`You're all set, ${name}`} /></h1>
        <p class="lede">Talky is installed{st.notify === 'done' ? ' and notifications are on' : ''}. Teammates can reach you anytime.</p>
        <button class="btn" onClick={onGo} data-testid="setup-go-online">Go online</button>
      </ObFrame>
    );

  // Browsers that can't install apps (desktop Firefox): one clear screen, no steps. (A device that only lacks
  // notifications, like an older iPhone, just installs Talky and goes in.)
  if (st.install === 'unsupported')
    return (
      <ObFrame step={1} footer={footer}>
        <div class="ob-art"><InstallIcon /></div>
        <h1><Words text={'Open Talky in Chrome, Edge or Safari'} /></h1>
        <p class="lede">This browser can't install apps, and Talky needs that to reach you.</p>
        <button
          class="btn"
          onClick={() => void navigator.clipboard?.writeText(location.origin).then(() => setError('Link copied. Paste it into Chrome, Edge or Safari.'))}
        >
          Copy Talky's link
        </button>
        <div class="tiny">Then paste it into Chrome, Edge or Safari.</div>
      </ObFrame>
    );

  const order = stepOrder();
  const current = order.find((k) => (k === 'install' ? !installDone : !notifyDone))!;
  const stepNo = order.indexOf(current) + 1;

  if (current === 'notify') {
    if (st.notify === 'denied' || help)
      return (
        <ObFrame step={stepNo} footer={footer}>
          <div class="ob-art danger"><BellIcon /></div>
          <h1><Words text={st.notify === 'denied' ? 'Notifications are blocked' : 'Turning on notifications'} /></h1>
          <p class="lede">{st.notify === 'denied' ? "Your browser won't ask again. Allow them like this:" : 'If nothing happened when you tapped the button:'}</p>
          <div class="ob-howto">
            {helpLines.unblock().map((line, i) => (
              <div class="ob-hstep" key={line}><span class="n">{i + 1}</span><span>{line}</span></div>
            ))}
          </div>
          <div class="tiny">This screen continues by itself once they're allowed.</div>
          {st.notify !== 'denied' && <button class="btn ghost" onClick={() => setHelp(false)}>Back</button>}
        </ObFrame>
      );
    return (
      <ObFrame
        step={stepNo}
        footer={
          <>
            <div class="tiny">Not working? <button class="link-btn inline" onClick={() => setHelp(true)}>Get help</button></div>
            {footer}
          </>
        }
      >
        <span hidden data-testid="step-notify" />
        <NotifPreview />
        <h1><Words text={'Never miss a teammate'} /></h1>
        <p class="lede">Get a notification when someone wants to talk and Talky is closed.</p>
        <button
          class="btn"
          data-testid="notify"
          disabled={busy || st.notify === 'needs-install'}
          onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await enableNotifications();
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setSt(await checkSetup());
              setBusy(false);
            }
          }}
        >
          {busy ? 'Waiting for your answer…' : '🔔 Turn on notifications'}
        </button>
        <div class="tiny">{isIOS ? 'iPhone will ask. Tap ' : 'Your browser will ask. Choose '}<b>Allow</b>.</div>
      </ObFrame>
    );
  }

  // Install step
  if (isIOS)
    return (
      <ObFrame step={stepNo} footer={<div class="ob-foot-ios">{footer}</div>}>
        <span hidden data-testid="step-install" />
        <div class="ob-appicon"><Logo /></div>
        <h1><Words text={'Put Talky on your Home Screen'} /></h1>
        <p class="lede">iPhone only lets Talky reach you when it's on your Home Screen.</p>
        <div class="ob-howto">
          <div class="ob-hstep"><span class="n">1</span><span>Tap Share in Safari</span><span class="chip2"><ShareIcon /> Share</span></div>
          <div class="ob-hstep"><span class="n">2</span><span>Tap "Add to Home Screen"</span><span class="chip2"><AddSquareIcon /></span></div>
          <div class="ob-hstep"><span class="n">3</span><span>Open Talky from its new icon</span></div>
        </div>
        <div class="tiny">No "Add to Home Screen"? Open this page in Safari first.</div>
        <SigninLinkButton />
        {!isIPad && (
          <div class="ob-bounce" aria-hidden="true">
            <span>Share is down here</span>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v15M6 13l6 6 6-6" /></svg>
          </div>
        )}
      </ObFrame>
    );

  return (
    <ObFrame
      step={stepNo}
      footer={footer}
      pointer={
        !isPhone && !isStandalone ? (
          <div class="ob-pointer" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V5M6 11l6-6 6 6" /></svg>
            <span>Install icon is up here</span>
          </div>
        ) : undefined
      }
    >
      <span hidden data-testid="step-install" />
      <div class="ob-appicon"><Logo /></div>
      <h1><Words text={isPhone ? 'Add Talky to your phone' : 'Add Talky to your computer'} /></h1>
      {justInstalled ? (
        <p class="lede"><b>Installed!</b> Talky opened in its own window. Continue there; you can close this tab.</p>
      ) : (
        <p class="lede">Talky gets its own {isPhone ? 'home-screen icon' : 'window and dock icon'} and opens in one {isPhone ? 'tap' : 'click'}.</p>
      )}
      {!justInstalled && (
        <button
          class="btn"
          data-testid="install"
          onClick={() => {
            if (canInstall()) void promptInstall().then(refresh);
            else setHowto(true);
          }}
        >
          Install Talky
        </button>
      )}
      {howto && !justInstalled ? (
        <div class="ob-howto">
          {helpLines.install().map((line, i) => (
            <div class="ob-hstep" key={line}><span class="n">{i + 1}</span><span>{line}</span></div>
          ))}
        </div>
      ) : null}
      <div class="tiny">Already installed? Open Talky from your {isPhone ? 'home screen' : 'apps or dock'} instead of this tab.</div>
    </ObFrame>
  );
}

// ===================================================================== Opened inside Telegram, Zalo, Instagram…

function InAppScreen({ app }: { app: string }) {
  const [copied, setCopied] = useState(false);
  const { href, url } = realBrowserLinks();
  const target = isIOS ? 'Safari' : isAndroid ? 'Chrome' : 'your browser';
  const where = app || 'this app';
  return (
    <main class="screen ob" data-testid="in-app">
      {(isIOS || isAndroid) && (
        <div class="ob-pointer right" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V5M6 11l6-6 6 6" /></svg>
          <span>Or tap ⋯ → Open in {isIOS ? 'Safari' : 'browser'}</span>
        </div>
      )}
      <div class="ob-top">
        <div class="brand"><div class="brand-mark"><Logo /></div>Talky</div>
        <div class="progress">Before you start<i class="on" /><i /></div>
      </div>
      <div class="ob-body">
        <div class="ob-appicon"><Logo /></div>
        <h1><Words text={`Open Talky in ${target}`} /></h1>
        <p class="lede">
          You're inside {where}. {app ? `Apps like ${app}` : 'Built-in browsers'} can't install Talky or show its notifications.
        </p>
        {href && (
          <a class="btn" href={href} data-testid="open-real-browser">
            Open in {target}
          </a>
        )}
        <button
          class={`btn ${href ? 'secondary' : ''}`}
          data-testid="copy-link"
          onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true)).catch(() => setCopied(false))}
        >
          {copied ? 'Copied ✓' : 'Copy link'}
        </button>
        <div class="tiny">{copied ? `Now open ${target} and paste it into the address bar.` : `Then paste it into ${target}.`}</div>
      </div>
    </main>
  );
}

/** iPhone: the Home Screen app has its own storage. A one-time link carries this sign-in over (paste it in the app). */
function SigninLinkButton() {
  const [state, setState] = useState<'idle' | 'busy' | 'copied' | 'error'>('idle');
  return (
    <div class="ob-signin" data-testid="signin-link-box">
      <div class="tiny">Already added it, and Talky there asks for a link?</div>
      <button
        class="btn sm secondary"
        data-testid="copy-signin"
        disabled={state === 'busy'}
        onClick={async () => {
          setState('busy');
          try {
            const { code } = await act({ type: 'signin-link' });
            if (!code) throw new Error('no code');
            const link = signinLink(code);
            try {
              await navigator.clipboard.writeText(link);
            } catch {
              window.prompt('Copy this sign-in link:', link);
            }
            setState('copied');
          } catch {
            setState('error');
          }
        }}
      >
        {state === 'copied' ? 'Copied ✓ — paste it in the Home Screen app' : state === 'error' ? 'Try again' : 'Copy my sign-in link'}
      </button>
      <div class="tiny">It works once, for 30 minutes, and signs that app in as you.</div>
    </div>
  );
}

// ===================================================================== Waiting for approval

function WaitingScreen({
  name,
  requestToken,
  onApproved,
  onDeclined,
  onCancel,
}: {
  name: string;
  requestToken: string;
  onApproved: (s: Session) => void;
  onDeclined: (message: string) => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await joinStatus(requestToken);
        if (!alive) return;
        setError('');
        if (r.status === 'approved') return onApproved(r.session);
        if (r.status === 'declined') return onDeclined('An admin declined your request to join. Ask your team if you think that was a mistake.');
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
      if (alive) timer = setTimeout(poll, document.visibilityState === 'visible' ? 3000 : 15000);
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [requestToken]);

  return (
    <main class="screen center" data-testid="waiting">
      <div class="brand"><div class="brand-mark"><Logo /></div>Talky</div>
      <div class="card" style="text-align:center">
        <div class="spinner" style="margin:4px auto 16px" />
        <h1 style="font-size:22px;margin-bottom:8px"><Words text={'Waiting for an admin'} /></h1>
        <p class="lede">
          Hi {name}. An admin has been asked to confirm this new device is yours. This page continues by itself once they do, so you can leave it open.
        </p>
        {error && <p class="form-error" style="margin:12px 0 0">{error}</p>}
      </div>
      <button class="btn ghost" onClick={onCancel}>Start over</button>
    </main>
  );
}

// ===================================================================== Main

function useForceUpdate(): () => void {
  const [, set] = useState(0);
  return () => set((n) => n + 1);
}

function useEngine(engine: Engine) {
  const force = useForceUpdate();
  useEffect(() => {
    const unsubscribe = engine.subscribe(force);
    force(); // catch anything that changed between the first render and this subscription
    return unsubscribe;
  }, [engine]);
}

function MainScreen({ engine, onSignOut }: { engine: Engine; onSignOut: (message?: string) => void }) {
  useEngine(engine);
  // What the button talks to: any mix of groups (tap a group avatar) and people (tap a person). Several people, or a
  // group plus people, become an instant group as soon as you talk.
  type Pick = { groups: string[]; people: string[] };
  const [pick, setPickState] = useState<Pick>(() => {
    const saved = load<Pick | null>('pick', null);
    if (saved) return saved;
    const old = load<string | null>('group', null); // from before: the selected group tab
    return { groups: old ? [old] : [], people: [] };
  });
  const setPick = (p: Pick) => {
    setPickState(p);
    save('pick', p);
  };
  /** Someone who can't be picked was tapped: say why (and offer what can be done). */
  const [explain, setExplain] = useState<string | null>(null);
  useEffect(() => {
    if (!explain) return;
    const t = setTimeout(() => setExplain(null), 6000);
    return () => clearTimeout(t);
  }, [explain]);
  // Settings, Team and a group's details open as pages on top of the talk screen. The back arrow, Escape and the
  // phone's / browser's back button all go back one page.
  type Page = 'settings' | 'team' | 'invite' | { group: Group | null } | { keep: string };
  const [pages, setPages] = useState<Page[]>([]);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const sheet = pages.length ? pages[pages.length - 1] : null;
  // Pages slide in from the right going forward, from the left going back, and the last one slides away on close.
  const [pageDir, setPageDir] = useState<'fwd' | 'back'>('fwd');
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef<number | undefined>(undefined);
  const openPage = (p: Page) => {
    const wasLeaving = leaveTimer.current !== undefined; // the last page is still sliding away: it's already gone
    clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
    setLeaving(false);
    const next = [...(wasLeaving ? [] : pagesRef.current), p];
    history.pushState({ talkyPage: next.length }, '');
    setPageDir('fwd');
    setPages(next);
  };
  const back = () => {
    if (pagesRef.current.length && leaveTimer.current === undefined) history.back();
  };
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      const depth = (e.state as { talkyPage?: number } | null)?.talkyPage ?? 0;
      setPageDir('back');
      if (depth === 0 && pagesRef.current.length && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        setLeaving(true);
        leaveTimer.current = window.setTimeout(() => {
          leaveTimer.current = undefined;
          setLeaving(false);
          setPages([]);
        }, 220);
        return;
      }
      setPages((st) => st.slice(0, depth));
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && back();
    // A scrolled page gets a frosted header (MOTION.md step 7). A data attribute, so re-renders leave it alone.
    const onScroll = (e: Event) => {
      const el = e.target as HTMLElement;
      if (el.classList?.contains('sheet')) el.toggleAttribute('data-scrolled', el.scrollTop > 4);
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('keydown', onKey);
    document.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', onScroll, true);
    };
  }, []);
  const [netOnline, setNetOnline] = useState(navigator.onLine);
  const [noteHidden, setNoteHidden] = useState(() => load('phoneNoteHidden', false));
  const tick = useForceUpdate();
  const compact = useCompact();
  const pressing = useRef(false);
  // Slide-up-to-lock (like Telegram voice notes): how far the finger/mouse has moved up, and whether it locked.
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  const startY = useRef<number | null>(null);
  const [lockPull, setLockPull] = useState(0);
  const [nudge, setNudge] = useState<{ text: string; error?: boolean; busy?: boolean } | null>(null);
  useEffect(() => {
    if (!nudge || nudge.busy) return;
    const t = setTimeout(() => setNudge(null), 4000);
    return () => clearTimeout(t);
  }, [nudge]);

  useEffect(() => {
    if (load('keepAwake', true)) void setKeepAwake(true); // on by default; can be switched off in Settings
  }, []);

  // Opened a group's invite link while already on the team: join that group.
  useEffect(() => {
    const code = takeInviteFromUrl();
    if (!code) return;
    save('invite', null);
    void act({ type: 'invite-accept', code })
      .then((r) => {
        if (r.id) pickGroup(r.id);
        setNudge({ text: `👋 You joined ${r.name ?? 'the group'}` });
      })
      .catch((e) => setNudge({ text: (e as Error).message, error: true }));
  }, []);

  useEffect(() => {
    if (engine.authFailed) onSignOut('You were signed out: an admin removed you from the team. To come back, ask a teammate for an invite link.');
  }, [engine.authFailed]);

  useEffect(() => {
    const on = () => setNetOnline(true);
    const off = () => setNetOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  // Timer + notice expiry refresh while something time-based is on screen.
  useEffect(() => {
    if (!engine.talking && !engine.notice) return;
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [engine.talking, engine.notice]);

  const me = engine.self();
  const others = [...engine.otherMembers()].sort(
    (a, b) => Number(engine.isOnline(b.id)) - Number(engine.isOnline(a.id)) || a.name.localeCompare(b.name),
  );
  const myGroups = engine.myGroups();
  const savedGroups = myGroups.filter((g) => !g.instant);
  const instants = myGroups.filter((g) => g.instant).sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
  const canManage = (g: Group) => Boolean(me?.admin) || (g.owner === me?.id && g.members.includes(me?.id ?? ''));
  const nameOf = (id: string) => engine.members.find((m) => m.id === id)?.name ?? 'Someone';
  /** An instant group is named after the people in it (other than me). */
  const groupName = (g: Group) =>
    g.instant ? listNames(g.members.filter((id) => id !== me?.id).map(nameOf).sort((a, b) => a.localeCompare(b))) : g.name;
  const pickedGroups = pick.groups
    .slice(0, 1) // one group at a time
    .map((id) => myGroups.find((g) => g.id === id))
    .filter((g): g is Group => Boolean(g));
  // With a group picked, its people come first.
  if (pickedGroups.length) {
    const inGroup = new Set(pickedGroups[0].members);
    others.sort((a, b) => Number(inGroup.has(b.id)) - Number(inGroup.has(a.id)));
  }
  const pickedPeople = pick.people.map((id) => others.find((m) => m.id === id)).filter((m): m is Member => Boolean(m));
  const targetIds = new Set([...pickedGroups.flatMap((g) => g.members), ...pickedPeople.map((m) => m.id)]);
  if (me) targetIds.delete(me.id);
  const targets = others.filter((m) => targetIds.has(m.id));
  /** The one group picked on its own (saved or instant), if that's the pick. */
  const group = pickedGroups.length === 1 && pickedPeople.length === 0 ? pickedGroups[0] : null;
  /** Several people (or groups + people): the instant group they already make, if any. */
  const instant = !group && targetIds.size >= 2 ? engine.instantWith(targetIds) : undefined;
  const one = pickedGroups.length === 0 && pickedPeople.length === 1 ? pickedPeople[0] : null;
  const effectiveTarget = group
    ? `g:${group.id}`
    : one
      ? one.id
      : instant
        ? `g:${instant.id}`
        : targetIds.size
          ? `p:${[...targetIds].sort().join(',')}`
          : null;
  const targetName = group
    ? groupName(group)
    : one
      ? one.name
      : instant
        ? groupName(instant)
        : pickedGroups.length
          ? [...pickedGroups.map(groupName), ...pickedPeople.map((m) => m.name)].join(' + ')
          : listNames(pickedPeople.map((m) => m.name));
  /** The group whose invite link the button shares: the saved group picked on its own. */
  const inviteGroup = group && !group.instant ? group : null;
  // My own invite link for the picked group, shown under the button (made once, the same link afterwards).
  const myLink = inviteGroup ? engine.invites.find((i) => i.group === inviteGroup.id && i.by === me?.id) : undefined;
  const askedLink = useRef(new Set<string>());
  useEffect(() => {
    if (!inviteGroup || myLink || engine.conn !== 'online' || askedLink.current.has(inviteGroup.id)) return;
    askedLink.current.add(inviteGroup.id);
    void act({ type: 'invite-create', group: inviteGroup.id }).catch(() => askedLink.current.delete(inviteGroup.id));
  }, [inviteGroup?.id, Boolean(myLink), engine.conn]);
  const [linkCopied, setLinkCopied] = useState(false);
  /** Phones: the share sheet (WhatsApp, Telegram, Copy…). Computers: copy the link. */
  const shareLink = async () => {
    if (!myLink || !inviteGroup) return;
    const link = inviteLink(myLink.code);
    if (isPhone && navigator.share) {
      try {
        await navigator.share({ title: 'Talky invite', text: `Join ${inviteGroup.name} on Talky: ${link}`, url: link });
      } catch {
        /* cancelled */
      }
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      window.prompt('Copy this invite link:', link); // clipboard refused (rare)
    }
  };
  const reachable = (list: Member[]) => list.filter((m) => m.status !== 'dnd' && !engine.mutedBy.has(m.id) && (engine.isOnline(m.id) || m.push));

  // What the button would do right now, and why not.
  let canTalk = engine.conn === 'online' && netOnline && Boolean(effectiveTarget);
  let caption: preact.ComponentChildren;
  /** "Hold to talk to …" / "Talking to …": the avatars around the button say it, so it's only for screen readers. */
  let captionQuiet = false;
  if (one && engine.mutedBy.has(one.id)) {
    canTalk = false;
    caption = <span class="muted" data-testid="muted-you">🔇 {one.name} muted you</span>;
  } else if (engine.talking) {
    const secs = Math.floor((Date.now() - engine.talking.since) / 1000);
    captionQuiet = true;
    caption = (
      <>
        Talking to {targetName} · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}
        {locked && <span class="lock-tag"> · 🔒 locked</span>}
      </>
    );
  } else if (!netOnline) {
    canTalk = false;
    caption = <span class="muted">You are offline</span>;
  } else if (engine.conn !== 'online') {
    caption = <span class="muted">{engine.everOnline ? 'Reconnecting…' : 'Connecting…'}</span>;
  } else if (!myGroups.length) {
    canTalk = false;
    caption = <span class="muted">You're not in a group yet</span>;
  } else if (!effectiveTarget) {
    canTalk = false;
    captionQuiet = true; // the button itself says "Pick someone"
    caption = <span class="muted">Pick who to talk to</span>;
  } else if (one) {
    if (one.status === 'dnd') {
      canTalk = false;
      caption = <span class="muted">{one.name} is on Do not disturb</span>;
    } else if (!engine.isOnline(one.id)) {
      canTalk = one.push;
      captionQuiet = true; // shown in the bar under "Only … will hear you" instead
      caption = <span class="muted">{one.push ? `${one.name} is offline · hold to send a notification` : `${one.name} is offline`}</span>;
    } else {
      const link = engine.linkState(one.id);
      if (link === 'failed') caption = <span class="muted">Can't reach {one.name} right now. Retrying…</span>;
      else if (link !== 'connected') caption = <span class="muted">Connecting to {one.name}…</span>;
      else {
        captionQuiet = true;
        caption = <>Hold to talk to <span style="color:var(--accent)">{one.name}</span></>;
      }
    }
  } else if (reachable(targets).length === 0) {
    canTalk = false;
    caption = (
      <span class="muted">
        {targets.length ? `Nobody ${group ? `in ${targetName}` : 'you picked'} is available right now` : `Nobody else is in ${targetName} yet`}
      </span>
    );
  } else {
    captionQuiet = true;
    caption = <>Hold to talk to <span style="color:var(--accent)">{targetName}</span></>;
  }

  // The bar at the bottom: Talk (any voice), Nudge, Emoji, Sound. Each one changes what the big circle does.
  const [tab, setTabRaw] = useState<Mode>('talk');
  const [tabDir, setTabDir] = useState(1);
  const tabRef = useRef<Mode>('talk');
  tabRef.current = tab;
  const setTab = (t: Mode) => {
    if (t === tabRef.current) return;
    setTabDir(MODES.indexOf(t) > MODES.indexOf(tabRef.current) ? 1 : -1);
    setTabRaw(t);
  };
  // Who hears you, as small avatars on the edge of the button: picked people in the order picked, otherwise the group.
  const ringPeople = one ? [one] : !group && pickedPeople.length ? pickedPeople : targets;
  const pttRef = useRef<HTMLButtonElement>(null);
  const [pttSize, setPttSize] = useState(200);
  useEffect(() => {
    const el = pttRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.offsetWidth && setPttSize(el.offsetWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, tab]); // the button is a different element in the tiny layouts and after switching modes
  const talkSecs = engine.talking ? Math.floor((Date.now() - engine.talking.since) / 1000) : 0;

  // Read the latest values at event time (listeners are registered once).
  const live = useRef({ canTalk, effectiveTarget, sheet });
  live.current = { canTalk, effectiveTarget, sheet: leaving ? null : sheet }; // a page sliding away is already closed

  const press = () => {
    if (!live.current.canTalk || !live.current.effectiveTarget || pressing.current) return;
    pressing.current = true;
    haptic(12);
    // The engine opens the mic if it's closed (the browser remembers the permission, so no prompt after the first time).
    engine.startTalk(live.current.effectiveTarget);
  };
  /** Let go → stop talking. Not while locked (slide-up lock), unless `force` (the app went to the background). */
  const release = (force = false) => {
    if (!pressing.current) return;
    if (lockedRef.current && !force) return;
    pressing.current = false;
    lockedRef.current = false;
    startY.current = null;
    setLocked(false);
    setLockPull(0);
    engine.stopTalk();
  };
  /** Slide up while holding → keep talking hands-free until the button is tapped again. */
  const lock = () => {
    if (!pressing.current || lockedRef.current) return;
    lockedRef.current = true;
    setLocked(true);
    setLockPull(0);
    haptic([8, 50, 8]);
  };
  const stopLocked = () => {
    lockedRef.current = false;
    release(true);
  };

  // Spacebar, and releasing anywhere / losing focus stops talking.
  useEffect(() => {
    const isTyping = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (isTyping(e) || live.current.sheet) return;
      // Holding Space: ↑ locks, like sliding up.
      if (e.code === 'ArrowUp' && pressing.current && !lockedRef.current) {
        e.preventDefault();
        lock();
        return;
      }
      if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && !pressing.current) {
        stepRef.current(e.code === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.code !== 'Space') return;
      e.preventDefault();
      if (e.repeat) return;
      setTab('talk');
      if (lockedRef.current) stopLocked(); // Space again stops a locked talk
      else press();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      e.preventDefault();
      release();
    };
    // Going to the background always stops, even when locked (the phone may have been locked in a pocket).
    const hidden = () => document.visibilityState === 'hidden' && release(true);
    const anyTap = () => {
      if (engine.audioBlocked) {
        unlockAudio();
        engine.resumeAudio();
      }
    };
    const letGo = () => release(); // a locked talk keeps going
    window.addEventListener('pointerdown', anyTap, true);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    window.addEventListener('blur', letGo);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('pointerup', letGo);
      window.removeEventListener('pointercancel', letGo);
      window.removeEventListener('blur', letGo);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pointerdown', anyTap, true);
    };
  }, [engine]);

  // A talk that ended another way (connection lost…) also ends the lock. Locked talks stop by themselves after 10 minutes.
  useEffect(() => {
    if (engine.talking || !lockedRef.current) return;
    lockedRef.current = false;
    pressing.current = false;
    setLocked(false);
  }, [engine.talking]);
  useEffect(() => {
    if (!locked) return;
    const t = setTimeout(stopLocked, 10 * 60_000);
    return () => clearTimeout(t);
  }, [locked]);

  // In the one-row (scrolling) layouts, keep the selected group / people visible.
  useEffect(() => {
    const show = () => {
      document.querySelector<HTMLElement>('.gav.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      document.querySelector<HTMLElement>('.team .mate.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    show();
    window.addEventListener('resize', show);
    return () => window.removeEventListener('resize', show);
  }, [pick.groups.join(), pick.people.join()]);
  // Instant groups fade after 10 minutes of quiet: re-check every 20 s.
  useEffect(() => {
    if (!instants.length) return;
    const id = setInterval(tick, 20_000);
    return () => clearInterval(id);
  }, [instants.length]);

  /** Pick just this group (after joining or creating one). */
  const pickGroup = (id: string) => setPick({ groups: [id], people: [] });
  /** Tap a group avatar: pick that group (one group at a time); tap it again to un-pick. People can be added after. */
  const toggleGroup = (g: Group) => {
    if (engine.talking) return;
    setExplain(null);
    if (pick.groups.includes(g.id)) return setPick({ groups: [], people: [] });
    setPick({ groups: [g.id], people: [] });
  };
  /** Why someone can't be picked (or null if they can). */
  const unpickable = (m: Member): string | null => {
    if (engine.mutedBy.has(m.id)) return `🔇 ${m.name} muted you, so they can't hear you.`;
    if (m.status === 'dnd') return 'dnd';
    if (!engine.isOnline(m.id) && !(m.push && engine.vapid)) return `${m.name} is offline and has notifications off, so they can't be reached until they open Talky.`;
    return null;
  };
  /** Tap a person: add/remove them (several people = an instant group when you talk). */
  const togglePerson = (m: Member) => {
    if (engine.talking) return;
    if (pick.people.includes(m.id) && !pickedGroups.length) return setPick({ ...pick, people: pick.people.filter((id) => id !== m.id) });
    const why = unpickable(m);
    if (why) return setExplain(m.id);
    setExplain(null);
    // With a group picked (only its people are shown), tapping one of them talks to just that person.
    if (pickedGroups.length) return setPick({ groups: [], people: [m.id] });
    setPick({ ...pick, people: [...pick.people, m.id] });
  };
  const clearPick = () => {
    if (engine.talking) return;
    setExplain(null);
    setPick({ groups: [], people: [] });
  };

  // Incoming voice
  const incoming = [...engine.incoming.values()];
  const fxIcon = (fx?: string) => (fx ? VOICE_FX.find((v) => v.id === fx)?.icon ?? '' : '');
  const incomingNames = incoming.map((i) => `${engine.members.find((m) => m.id === i.from)?.name ?? 'Someone'}${i.fx ? ` ${fxIcon(i.fx)}` : ''}`);
  // Emoji and fun sounds that just arrived: a bubble on the sender, a line under the list, and emoji floating up.
  const funNow = engine.funEvents.filter((e) => Date.now() - e.at < FUN_SHOW_MS);
  const funFrom = new Map(funNow.map((e) => [e.from, e]));
  const funLast = funNow[funNow.length - 1];
  const funSeen = useRef(0);
  useEffect(() => {
    const fresh = funNow.filter((e) => e.id > funSeen.current);
    if (!fresh.length) return;
    funSeen.current = fresh[fresh.length - 1].id;
    if (!funPrefs().bursts) return;
    for (const e of fresh) {
      if (e.kind !== 'emoji') continue;
      const name = engine.members.find((m) => m.id === e.from)?.name;
      const el = document.querySelector(`[data-testid="mate-${CSS.escape(name ?? '')}"] .avatar`) ?? pttRef.current;
      if (el) burst(e.v, el.getBoundingClientRect(), e.big);
    }
  });
  const [quickEmoji, setQuickEmoji] = useState<string>(() => FUN_EMOJI.find((e) => e === load('funEmoji', '🔥')) ?? '🔥'); // the last one sent (ringed)

  const [soundPlaying, setSoundPlaying] = useState<string | null>(null);
  const [funSent, setFunSent] = useState<{ text: string; at: number } | null>(null);
  useEffect(() => {
    if (!funSent) return;
    const t = setTimeout(() => setFunSent(null), 1800);
    return () => clearTimeout(t);
  }, [funSent]);
  const talkingToMe = new Set(incoming.map((i) => i.from));
  // Someone talks to me in an instant group: pick it, so holding the button replies to all of them.
  const autoPicked = useRef('');
  useEffect(() => {
    const i = incoming.find((x) => engine.groups.find((g) => g.id === x.group)?.instant);
    if (!i || pressing.current || engine.talking) return;
    const key = `${i.from}:${i.since}`;
    if (autoPicked.current === key) return;
    autoPicked.current = key;
    setExplain(null);
    setPick({ groups: [i.group!], people: [] });
  });
  /** "Sam is talking to you, Maya & Alex" / "… to Design" / "… to you" */
  const talkingTo = (i: (typeof incoming)[number]) => {
    const g = i.group ? engine.groups.find((x) => x.id === i.group) : undefined;
    if (!g || i.to !== 'group') return 'you';
    if (!g.instant) return g.name;
    return listNames(['you', ...g.members.filter((id) => id !== me?.id && id !== i.from).map(nameOf)]);
  };

  // Transient notice after pressing (DND / notified)
  let notice: string | null = null;
  if (engine.notice && Date.now() - engine.notice.at < 5000) {
    const names = (ids: string[]) => ids.map((id) => engine.members.find((m) => m.id === id)?.name ?? '?').join(', ');
    const parts = [];
    // People on Do not disturb just don't hear you; their tile already says so, no banner while talking.
    if (engine.notice.notified.length) parts.push(`Sent a notification to ${names(engine.notice.notified)}.`);
    notice = parts.join(' ');
  }

  const dnd = me?.status === 'dnd';

  /** Why someone can't be picked: a toast at the top. */
  const toastEl = explain && !engine.talking && (() => {
        const m = engine.members.find((x) => x.id === explain);
        if (!m) return null;
        const why = unpickable(m);
        return (
          <div class="toast" role="status" data-testid="explain">
            <button class="toast-x" aria-label="Dismiss" onClick={() => setExplain(null)}>×</button>
            {why === 'dnd' ? `${m.name} is on Do not disturb, so they can't be picked.` : why}
            {why === 'dnd' && (
              <button
                class="btn sm secondary nudge-btn"
                data-testid="nudge"
                disabled={nudge?.busy}
                onClick={async () => {
                  setNudge({ text: '', busy: true });
                  try {
                    await act({ type: 'nudge', member: m.id });
                    setExplain(null);
                    setNudge({ text: `🔔 Asked ${m.name} to turn off DND` });
                  } catch (e) {
                    setNudge({ text: (e as Error).message, error: true });
                  }
                }}
              >
                🔔 Ask {m.name} to turn off DND
              </button>
            )}
          </div>
        );
      })();

  const pttBlock = (
          <div class={`ptt-wrap ${compact === 'button' && ringPeople.length ? 'has-ring' : ''} ${effectiveTarget ? '' : 'empty'}`}>
            <HearRing
              people={compact === 'button' ? ringPeople : []}
              size={pttSize}
              tiny={compact === 'button'}
              state={(m) =>
                !engine.isOnline(m.id)
                  ? 'off'
                  : m.status === 'dnd' || engine.mutedBy.has(m.id)
                    ? 'dnd'
                    : engine.talking
                      ? 'hear'
                      : ''
              }
            />
            {/* Someone starts talking to me: a green ripple runs out from the button once. */}
            {!engine.talking && incoming.length > 0 && <span class="ptt-ripple" key={incoming[0].from} aria-hidden="true" />}
            {engine.talking && !locked && compact === 'normal' && (
              <div class="ptt-lock" style={{ '--pull': lockPull }} data-testid="lock-hint" aria-hidden="true">
                {lockPull >= 1 ? <LockClosedIcon /> : <LockOpenIcon />}
                <ChevronUpIcon />
              </div>
            )}
            <button
              ref={pttRef}
              class={`ptt ${engine.talking ? 'active' : ''} ${locked ? 'locked' : ''} ${!engine.talking && incoming.length ? 'ptt-in' : ''}`}
              disabled={!canTalk && !engine.talking}
              aria-label={locked ? 'Talking (locked). Tap to stop.' : engine.talking ? 'Talking. Release to stop, or slide up to lock.' : 'Hold to talk'}
              data-testid="ptt"
              data-locked={locked}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                if (lockedRef.current) return stopLocked(); // locked: a tap stops
                (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                startY.current = e.clientY;
                press();
              }}
              onPointerMove={(e) => {
                if (!pressing.current || lockedRef.current || startY.current === null || compact !== 'normal') return;
                const up = startY.current - e.clientY;
                setLockPull(Math.max(0, Math.min(1, up / LOCK_DISTANCE)));
                if (up >= LOCK_DISTANCE) lock();
              }}
              onPointerUp={() => release()}
              onPointerCancel={() => release()}
              onLostPointerCapture={() => release()}
              onContextMenu={(e) => e.preventDefault()}
              onTouchStart={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.repeat) return;
                if (lockedRef.current) stopLocked();
                else press();
              }}
              onKeyUp={(e) => e.key === 'Enter' && release()}
            >
              <div class="ptt-inner">
                {compact !== 'normal' && !engine.talking && incoming.length ? (
                  // Someone is talking to me: their face fills the tiny button.
                  <span class="ptt-face" style={{ '--c': engine.members.find((m) => m.id === incoming[0].from)?.color }}>
                    {initials(nameOf(incoming[0].from)).slice(0, 1)}
                  </span>
                ) : locked ? <StopIcon /> : !engine.talking && engine.voiceFx !== 'normal' && compact === 'normal' ? (
                  <span class="ptt-emoji" aria-hidden="true"><Swap k={fxIcon(engine.fxInUse())} /></span>
                ) : <Mic />}
                {engine.talking && engine.fxInUse() !== 'normal' && compact === 'normal' && (
                  <span class="ptt-fx" data-testid="ptt-fx">{fxIcon(engine.fxInUse())} {VOICE_FX.find((v) => v.id === engine.fxInUse())?.name}</span>
                )}
                <div class="ptt-label"><Swap k={locked ? 'Tap to stop' : engine.talking ? 'Talking' : effectiveTarget ? (engine.voiceFx !== 'normal' && compact === 'normal' ? 'Hold to talk' : 'Hold') : 'Pick someone'} /></div>
                {!engine.talking && engine.voiceFx !== 'normal' && compact === 'normal' && effectiveTarget && (
                  <div class="ptt-sub" data-testid="ptt-voice">as {VOICE_FX.find((v) => v.id === engine.voiceFx)?.name}</div>
                )}
                {engine.talking && (
                  <div class="ptt-timer" data-testid="timer">
                    {Math.floor(talkSecs / 60)}:{String(talkSecs % 60).padStart(2, '0')}
                  </div>
                )}
              </div>
            </button>
          </div>
  );

  /** The line under the list for an emoji or sound that just arrived. */
  const funLine = (e: FunEvent) => {
    const who = nameOf(e.from);
    if (e.kind === 'emoji') {
      const g = e.group ? engine.groups.find((x) => x.id === e.group) : undefined;
      return <>{e.v} {who} reacted{g ? ` in ${groupName(g)}` : ''}</>;
    }
    const snd = FUN_SOUNDS.find((x) => x.id === e.v);
    if (e.quiet) return <>🔇 {who} played {snd?.name ?? 'a sound'} · {e.quiet === 'dnd' ? 'not played on DND' : 'sounds are off'}</>;
    return <><span class="bars"><i /><i /><i /><i /></span>{who} played {snd?.name ?? 'a sound'}</>;
  };
  const funLabel = group ? group.name : targetName;
  const say = (text: string) => setFunSent({ text, at: Date.now() });
  const soundWait = engine.funSoundWait();
  useEffect(() => {
    if (!soundWait) return;
    const t = setTimeout(tick, soundWait + 20); // the sound circle comes back after the 3-second gap
    return () => clearTimeout(t);
  }, [soundWait]);
  // Fetch the sound clips quietly once the app has settled, so the first one plays at once.
  useEffect(() => {
    const t = setTimeout(preloadFunSounds, 3000);
    return () => clearTimeout(t);
  }, []);
  // Someone starts talking to me: back to Talk, so holding the circle answers.
  useEffect(() => {
    if (incoming.length) setTab('talk');
  }, [incoming.length > 0]);

  const sendEmoji = (emoji: string, el: Element | null, big = false) => {
    if (!effectiveTarget) return say('Pick someone first, then send');
    if (!engine.sendFun(effectiveTarget, 'emoji', emoji, big)) return say('Easy there! Wait a few seconds before sending more.');
    if (el) burst(emoji, el.getBoundingClientRect(), big);
    say(`${emoji} Sent to ${funLabel}`);
  };
  const sendSound = (id: string) => {
    const snd = FUN_SOUNDS.find((x) => x.id === id);
    if (!snd) return;
    if (!effectiveTarget) return say('Pick someone first, then send');
    if (!engine.sendFun(effectiveTarget, 'sound', id)) return say('One sound every 3 seconds');
    setSoundPlaying(id);
    setTimeout(() => setSoundPlaying((p) => (p === id ? null : p)), snd.secs * 1000);
    say(`${snd.icon} ${snd.name} sent to ${funLabel}`);
  };
  const pickEmoji = (e: string) => {
    setQuickEmoji(e);
    save('funEmoji', e);
  };

  /** Teammates picked who can be nudged: on DND, away, or offline with notifications on (and not muting me). */
  const nudgeable = targets.filter(
    (m) => !engine.mutedBy.has(m.id) && (m.status === 'dnd' || (engine.isOnline(m.id) ? engine.isAway(m.id) : Boolean(m.push && engine.vapid))),
  );
  const nudgeAll = async () => {
    setNudge({ text: '', busy: true });
    const done: Member[] = [];
    let err = '';
    for (const m of nudgeable.slice(0, 8)) {
      try {
        await act({ type: 'nudge', member: m.id });
        done.push(m);
      } catch (e) {
        err ||= (e as Error).message;
      }
    }
    if (!done.length) return setNudge({ text: err || 'Nobody to nudge right now', error: true });
    const d = done[0];
    setNudge({
      text: done.length > 1 ? `🔔 Nudged ${done.map((m) => m.name).join(', ')}` : d.status === 'dnd' ? `🔔 Asked ${d.name} to turn off DND` : `🔔 Nudged ${d.name} to come online`,
    });
  };

  // ---- What each mode shows: Talk = the Hold circle with the voices beside it; Emoji / Sound = rows of round bubbles.
  const ringState = (m: Member): '' | 'off' | 'dnd' | 'hear' =>
    !engine.isOnline(m.id) ? 'off' : m.status === 'dnd' || engine.mutedBy.has(m.id) ? 'dnd' : engine.talking ? 'hear' : '';
  const voiceIdx = Math.max(0, VOICE_ORDER.indexOf(engine.voiceFx));
  const step = (d: number) => {
    if (tabRef.current === 'talk') engine.setVoiceFx(VOICE_ORDER[Math.max(0, Math.min(VOICE_ORDER.length - 1, voiceIdx + d))]);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  // The dock (talking line, pick bar, circle, tabs) floats over the list; the list gets that much room at its end.
  const dockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => el.parentElement?.style.setProperty('--dock-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact]);
  const modeEl =
    tab === 'talk' ? (
      <>
        <Faces people={ringPeople} state={ringState} />
        <Carousel
          items={VOICE_ORDER.map((id) => {
            const v = VOICE_FX.find((x) => x.id === id)!;
            return { key: id, icon: id === 'normal' ? <Mic /> : v.icon, label: v.name };
          })}
          index={voiceIdx}
          size={pttSize}
          onPick={(i) => engine.setVoiceFx(VOICE_ORDER[i])}
          testid="voices"
        >
          {pttBlock}
        </Carousel>
      </>
    ) : tab === 'emoji' ? (
      <BubbleRows rows={[6, 6, 6]} testid="emojis">
        {FUN_EMOJI.map((e) => (
          <FunBubble
            key={e}
            icon={e}
            label={`Send ${e}`}
            data={{ 'data-emoji': e }}
            on={e === quickEmoji}
            onTap={(el) => {
              sendEmoji(e, el);
              pickEmoji(e);
            }}
            onHold={(el) => {
              sendEmoji(e, el, true);
              pickEmoji(e);
            }}
          />
        ))}
      </BubbleRows>
    ) : (
      <BubbleRows rows={[5, 5, 5, 5, 5]} testid="sounds">
        {[
          <FunBubble
            key="nudge"
            icon="🔔"
            badge={nudgeable.length ? String(nudgeable.length) : undefined}
            label={nudgeable.length ? `Nudge ${nudgeable.map((m) => m.name).join(', ')}` : 'Nudge: everyone picked is here'}
            cls="nudge"
            testid="center-nudge"
            disabled={!nudgeable.length || Boolean(nudge?.busy)}
            onTap={() => void nudgeAll()}
          />,
          ...FUN_SOUNDS.map((x) => (
            <FunBubble
              key={x.id}
              icon={x.icon}
              label={`Play ${x.name}. Hold to hear it first.`}
              title={x.name}
              data={{ 'data-sound': x.id }}
              cls={soundPlaying === x.id ? 'playing' : ''}
              disabled={soundWait > 0 && soundPlaying !== x.id}
              onTap={() => sendSound(x.id)}
              onHold={() => {
                setSoundPlaying(x.id); // hear it first, just you
                setTimeout(() => setSoundPlaying((p) => (p === x.id ? null : p)), playFunSound(x.id, funPrefs().volume) * 1000);
              }}
            />
          )),
        ]}
      </BubbleRows>
    );
  const tabInd = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    tabInd.current?.animate([{ scale: '1 1' }, { scale: '1.35 0.86', offset: 0.35 }, { scale: '1 1' }], { duration: 480, easing: 'ease-out' });
  }, [tab]);
  const voiceNow = VOICE_FX.find((v) => v.id === engine.voiceFx);
  const tabBar = (
    <nav class="tabbar" role="tablist" aria-label="What the circle does" data-testid="tabbar">
      <span class="tab-ind" ref={tabInd} style={{ transform: `translateX(${MODES.indexOf(tab) * 48}px)` }} aria-hidden="true" />
      {MODES.map((m) => (
        <button key={m} role="tab" aria-selected={tab === m} class={`tab ${tab === m ? 'on' : ''}`} aria-label={MODE_NAMES[m]} title={MODE_NAMES[m]} data-testid={`tab-${m}`} onClick={() => setTab(m)}>
          <i aria-hidden="true">{m === 'talk' ? (engine.voiceFx === 'normal' ? <Mic /> : voiceNow?.icon) : m === 'emoji' ? '😄' : '🔊'}</i>
        </button>
      ))}
    </nav>
  );
  const funEl = (
    <>
      {funSent && <div class="fun-sent" role="status" data-testid="fun-sent">{funSent.text}</div>}
      {nudge && !nudge.busy && (
        <div class={`fun-sent nudge-result ${nudge.error ? 'error' : ''}`} role="status" data-testid="nudge-result">
          {nudge.text}
        </div>
      )}
    </>
  );

  const pagesEl = (
    <div class={`pages ${pageDir} ${leaving ? 'leaving' : ''}`}>
      {sheet === 'settings' && <SettingsSheet engine={engine} onClose={back} onSignOut={() => onSignOut()} onOpenTeam={() => openPage('team')} />}
      {sheet === 'team' && <TeamSheet engine={engine} onClose={back} onOpenGroup={(group) => openPage({ group })} />}
      {sheet === 'invite' && <InviteSheet engine={engine} onClose={back} />}
      {sheet !== null && typeof sheet === 'object' && 'keep' in sheet && (
        <KeepSheet
          engine={engine}
          id={sheet.keep}
          name={(() => {
            const g = engine.groups.find((x) => x.id === sheet.keep);
            return g ? groupName(g) : '';
          })()}
          onClose={back}
          onSaved={(id) => {
            pickGroup(id);
            back();
          }}
        />
      )}
      {sheet !== null && typeof sheet === 'object' && 'group' in sheet && (
        <GroupSheet
          key={sheet.group?.id ?? 'new'}
          engine={engine}
          group={sheet.group}
          onClose={back}
          onSaved={(id) => {
            if (id) pickGroup(id);
            back();
          }}
        />
      )}
    </div>
  );

  if (compact !== 'normal') {
    // The tiny window: the Hold button (and, when tall enough, one column of groups and people).
    const who = engine.talking
      ? `Talking to ${targetName}`
      : incoming.length
        ? `${nameOf(incoming[0].from)} → ${talkingTo(incoming[0])}`
        : effectiveTarget
          ? group
            ? `${targetName} · ${reachable(targets).length} of ${targets.length}`
            : targetName
          : 'Pick someone';
    const shownPeople = pickedGroups.length ? others.filter((m) => targetIds.has(m.id) || talkingToMe.has(m.id)) : others;
    return (
      <main class={`mini mini-${compact} ${engine.conn === 'online' && netOnline ? '' : 'is-offline'}`} data-testid="mini">
        {toastEl}
        <div class="mini-top">
          <button
            class={`mini-dnd ${dnd ? 'on' : ''}`}
            role="switch"
            aria-checked={dnd}
            aria-label="Do not disturb"
            title={dnd ? 'Do not disturb is on' : 'Do not disturb'}
            onClick={() => engine.setStatus(dnd ? 'available' : 'dnd')}
            data-testid="dnd"
          />
          {(engine.conn !== 'online' || !netOnline) && <span class="mini-conn" title="Connecting…" />}
          <span class={`conn ${engine.conn} sr-only`} data-testid="conn">
            {engine.conn === 'online' ? 'Online' : engine.conn === 'connecting' ? 'Connecting' : 'Offline'}
          </span>
          {pttBlock}
          <div class={`ptt-caption sr-only`} data-testid="caption">{caption}</div>
          {compact === 'column' && (
            <div class={`mini-who ${engine.talking || incoming.length ? 'live' : effectiveTarget ? '' : 'none'}`} data-testid="mini-who"><Swap k={who} /></div>
          )}
          {compact === 'button' && !effectiveTarget && <div class="mini-tag">Pick someone</div>}
        </div>
        {compact === 'column' && (
          <>
            <div class="mini-list" data-testid="team">
              <div class="mini-sec">Groups</div>
              {[...(!group && !instant && targetIds.size >= 2 ? [null] : []), ...instants, ...savedGroups].map((g) => {
                if (!g)
                  return (
                    <button key="draft" class="mini-it on" onClick={clearPick} data-testid="instant-draft">
                      <span class="mini-sq instant">⚡</span>
                      <span class="mini-nm">{targetName}</span>
                    </button>
                  );
                const sel = pick.groups.includes(g.id) || instant?.id === g.id;
                const talking = incoming.some((i) => i.group === g.id);
                return (
                  <button
                    key={g.id}
                    class={`mini-it ${sel ? 'on' : ''} ${talking ? 'talking' : ''} ${pick.groups.length && !sel && !talking ? 'faded' : ''}`}
                    onClick={() => toggleGroup(g)}
                    aria-pressed={sel}
                    data-testid={g.instant ? 'instant' : `group-${g.name}`}
                  >
                    <span class={`mini-sq ${g.instant ? 'instant' : ''}`} style={{ '--c': colorFor(g.id) }}>{g.instant ? '⚡' : initials(g.name)}</span>
                    <span class="mini-nm">{groupName(g)}</span>
                  </button>
                );
              })}
              <div class="mini-hr" />
              <div class="mini-sec">People</div>
              {shownPeople.map((m) => {
                const online = engine.isOnline(m.id);
                const talking = talkingToMe.has(m.id);
                const sel = targetIds.has(m.id);
                const order = pick.people.indexOf(m.id);
                return (
                  <button
                    key={m.id}
                    class={`mini-it ${online ? '' : 'offline'} ${sel ? 'on' : ''} ${talking ? 'talking' : ''}`}
                    onClick={() => togglePerson(m)}
                    aria-pressed={sel}
                    aria-label={m.name}
                    data-testid={`mate-${m.name}`}
                    data-online={online}
                    data-status={m.status}
                  >
                    <Avatar member={m} badge={m.status === 'dnd' ? 'dnd' : online ? 'online' : 'offline'} />
                    {order >= 0 && pick.people.length > 1 && <span class="pick-n">{order + 1}</span>}
                    <span class="mini-nm">{m.name}</span>
                    <span class={`mini-st ${talking ? 'live' : m.status === 'dnd' ? 'dnd' : ''}`}>
                      {talking ? 'Talking…' : m.status === 'dnd' ? 'DND' : engine.talking && sel && online ? 'Hearing' : online ? 'Online' : 'Offline'}
                    </span>
                  </button>
                );
              })}
            </div>
            <button class="mini-gear" aria-label="Settings" onClick={() => openPage('settings')}><Gear /></button>
          </>
        )}
        {pagesEl}
      </main>
    );
  }

  return (
    <main class="screen main-screen">
      {/* Why someone can't be picked: a toast at the top. */}
      {toastEl}
      {funEl}
      <header class="topbar">
        <div class="brand"><div class="brand-mark"><Logo /></div><span class="brand-name">Talky</span></div>
        <div class="topbar-right">
          <button
            role="switch"
            aria-checked={dnd}
            aria-label="Do not disturb"
            title="Do not disturb"
            class={`dnd-switch ${dnd ? 'on' : ''}`}
            onClick={() => engine.setStatus(dnd ? 'available' : 'dnd')}
            data-testid="dnd"
          >
            DND
            <span class="dnd-track" aria-hidden="true"><span class="dnd-knob" /></span>
          </button>
          <button class="icon-btn" aria-label="Settings" onClick={() => openPage('settings')}><Gear /></button>
        </div>
      </header>

      {!netOnline && <div class="banner error" role="status">You are offline. Talky will reconnect when your connection is back.</div>}
      {netOnline && engine.conn === 'connecting' && (
        <div class={`banner ${engine.everOnline ? 'warn' : 'info'}`} role="status">
          {engine.everOnline ? 'Connection lost. Reconnecting to your team…' : 'Connecting to your team…'}
        </div>
      )}
      {engine.updateAvailable && !engine.talking && (
        <button class="banner info" style="width:100%;border:0;text-align:left;color:var(--ink)" onClick={() => void applyUpdate()} data-testid="update">
          ✨ A new version of Talky is ready. <u>Tap to update</u>
        </button>
      )}
      {engine.nudgedBy && Date.now() - engine.nudgedBy.at < 60_000 && (
        <div class="banner warn" role="alert" data-testid="nudged-banner">
          👋 {engine.members.find((m) => m.id === engine.nudgedBy!.from)?.name ?? 'A teammate'}{' '}
          {dnd ? 'wants to talk to you.' : 'asked you to come online.'}
          {dnd ? (
            <button
              onClick={() => {
                engine.setStatus('available');
                engine.nudgedBy = null;
              }}
              data-testid="nudged-available"
            >
              Turn off DND
            </button>
          ) : (
            <button onClick={() => { engine.nudgedBy = null; tick(); }}>OK</button>
          )}
        </div>
      )}
      {engine.micError && (
        <div class="banner error" role="alert" data-testid="mic-error">
          {engine.micError}
          {engine.micLost && (
            <button
              data-testid="mic-reconnect"
              onClick={() =>
                void getMic()
                  .then((track) => engine.setMic(track))
                  .catch((e) => engine.setMicError(micErrorText(e as DOMException)))
              }
            >
              Reconnect
            </button>
          )}
        </div>
      )}
      {engine.audioBlocked && (
        <button class="banner warn" style="width:100%;border:0;text-align:left" onClick={() => { unlockAudio(); engine.resumeAudio(); }} data-testid="audio-blocked">
          🔇 Your browser blocked teammates' voices. Tap here to turn sound on.
        </button>
      )}
      {engine.playingElsewhere() && !engine.talking && (
        <div class="banner info" data-testid="playing-elsewhere">
          🔈 Voices play on your other device, where you last talked.
          <button onClick={() => engine.playHere()} data-testid="play-here">Play here</button>
        </div>
      )}
      {dnd && <div class="banner info">You're on Do not disturb. Nobody can talk to you until you turn DND off.</div>}
      {notice && <div class="banner warn" role="status">{notice}</div>}
      {me?.admin && engine.requests.length > 0 && (
        <button class="banner warn" style="width:100%;border:0;text-align:left" onClick={() => openPage('team')} data-testid="requests-banner">
          👋 {engine.requests.map((r) => r.name).join(', ')} {engine.requests.length > 1 ? 'want' : 'wants'} to join. <u>Review</u>
        </button>
      )}

      <div class="main-body">
        <div class="main-left">
          <div class="section-label">
            Talk to
            {inviteGroup && myLink ? (
              <button class="inv-link" onClick={() => void shareLink()} data-testid="main-invite" data-code={myLink.code} aria-label={`Invite friends to ${inviteGroup.name}`}>
                {linkCopied ? 'Link copied' : '+ Invite'}
              </button>
            ) : (
              savedGroups.length > 0 && (
                <button class="inv-link" onClick={() => openPage('invite')} data-testid="main-invite" aria-label="Invite friends">
                  + Invite
                </button>
              )
            )}
            {/* Only shown when something is wrong (connecting / offline); "Online" stays for screen readers. */}
            <span class={`conn ${engine.conn} ${engine.conn === 'online' ? 'sr-only' : ''}`} style="float:right;text-transform:none;letter-spacing:0" data-testid="conn">
              {engine.conn === 'online' ? 'Online' : engine.conn === 'connecting' ? 'Connecting' : 'Offline'}
            </span>
          </div>
          <div class="group-tabs" role="group" aria-label="Groups" data-testid="groups">
            {!group && !instant && targetIds.size >= 2 && (
              // Several people picked: their instant group, shown right away (it's created when someone talks).
              <button class="gav on instant draft" onClick={clearPick} aria-label={`New instant group: ${targetName}`} data-testid="instant-draft">
                <div class="gav-sq">
                  <span class="gav-stack">
                    {targets.slice(0, 3).map((m) => (
                      <i key={m.id} style={{ '--c': m.color }}>{initials(m.name).slice(0, 1)}</i>
                    ))}
                  </span>
                  <span class="gav-bolt" aria-hidden="true">⚡</span>
                </div>
                <div class="gav-name">{targetName}</div>
                <div class="gav-sub">new</div>
              </button>
            )}
            {[...instants, ...savedGroups].map((g, gi) => {
              const sel = pick.groups.includes(g.id) || instant?.id === g.id;
              const talking = incoming.some((i) => i.group === g.id);
              const gm = others.filter((m) => g.members.includes(m.id));
              const faded = pick.groups.length > 0 && !sel && !talking;
              return (
                <button
                  key={g.id}
                  class={`gav ${sel ? 'on' : ''} ${talking ? 'talking' : ''} ${faded ? 'faded' : ''} ${g.instant ? 'instant' : ''}`}
                  style={{ '--i': gi }}
                  onClick={() => toggleGroup(g)}
                  aria-pressed={sel}
                  aria-label={g.instant ? `Instant group: ${groupName(g)}` : `Group ${g.name}`}
                  data-testid={g.instant ? 'instant' : `group-${g.name}`}
                  data-members={g.instant ? gm.map((m) => m.name).sort().join(',') : undefined}
                >
                  {g.instant ? (
                    <div class="gav-sq">
                      <span class="gav-stack">
                        {gm.slice(0, 3).map((m) => (
                          <i key={m.id} style={{ '--c': m.color }}>{initials(m.name).slice(0, 1)}</i>
                        ))}
                      </span>
                      <span class="gav-bolt" aria-hidden="true">⚡</span>
                    </div>
                  ) : (
                    <div class="gav-sq" style={{ '--c': colorFor(g.id) }}>{initials(g.name)}</div>
                  )}
                  <div class="gav-name">{groupName(g)}</div>
                  <div class="gav-sub">{g.instant ? 'instant' : `${gm.filter((m) => engine.isOnline(m.id)).length}/${gm.length} online`}</div>
                </button>
              );
            })}
            {others.length > 0 && (
              <button class="gav add" onClick={() => openPage({ group: null })} data-testid="new-group" aria-label="Create a new group">
                <div class="gav-sq">+</div>
                <div class="gav-name">New group</div>
              </button>
            )}
          </div>

          {others.length ? (
            <div class="team" data-testid="team">
              {(pickedGroups.length ? others.filter((m) => targetIds.has(m.id) || talkingToMe.has(m.id)) : others).map((m, mi) => {
                const online = engine.isOnline(m.id);
                const talking = talkingToMe.has(m.id);
                const sel = targetIds.has(m.id);
                const away = online && engine.isAway(m.id);
                const iMuted = engine.muted.has(m.id);
                const mutedMe = engine.mutedBy.has(m.id);
                const order = pick.people.indexOf(m.id);
                const fe = funFrom.get(m.id);
                const sub = talking
                  ? `Talking…${fxIcon(engine.incoming.get(m.id)?.fx) ? ` ${fxIcon(engine.incoming.get(m.id)?.fx)}` : ''}`
                  : iMuted
                    ? 'Muted'
                    : mutedMe
                      ? 'Muted you'
                      : m.status === 'dnd'
                        ? 'Do not disturb'
                        : away
                          ? 'Away'
                          : online
                            ? 'Online'
                            : 'Offline';
                return (
                  <button
                    key={m.id}
                    class={`mate ${online ? '' : 'offline'} ${sel ? 'selected' : ''} ${talking ? 'talking' : ''}`}
                    style={{ '--i': mi }}
                    onClick={() => togglePerson(m)}
                    aria-pressed={sel}
                    aria-label={`${m.name}, ${sub}${m.push ? ', notifications on' : ''}`}
                    data-testid={`mate-${m.name}`}
                    data-push={m.push}
                    data-online={online}
                    data-away={away}
                    data-status={m.status}
                    data-muted={iMuted}
                    data-muted-me={mutedMe}
                  >
                    <Avatar member={m} badge={m.status === 'dnd' ? 'dnd' : online ? 'online' : 'offline'} />
                    {order >= 0 && pick.people.length > 1 && <span class="pick-n" aria-hidden="true">{order + 1}</span>}
                    {(iMuted || mutedMe) && <span class="mute-mark" aria-hidden="true">🔇</span>}
                    {fe && (
                      <span class={`fun-bubble ${fe.kind} ${fe.quiet ? 'quiet' : ''}`} key={fe.id} data-testid="fun-bubble" aria-hidden="true">
                        {fe.kind === 'emoji' ? fe.v : FUN_SOUNDS.find((x) => x.id === fe.v)?.icon}
                        {fe.kind === 'sound' && !fe.quiet && <span class="bars"><i /><i /><i /><i /></span>}
                      </span>
                    )}
                    <div class="mate-name">{m.name}</div>
                    <div class={`mate-sub ${talking ? 'talking' : m.status === 'dnd' || iMuted || mutedMe ? 'dnd' : ''}`}>{sub}</div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div class="team empty-team" data-testid="team">
              {/* Before the first connection the groups aren't known yet: show nothing rather than "not in a group". */}
              {engine.everOnline && <p>You're not in a group yet. An admin will add you to one, then the people in it appear here.</p>}
            </div>
          )}

          {/* The phone note scrolls with the list. */}
          {isPhone && !noteHidden && (
            <div class="footer">
              <div class="note">
                📱 Voice only plays while Talky is open on screen. If your phone locks or you switch apps, you won't hear live voice
                {engine.vapid ? ' — turn on notifications in settings to get a "wants to talk" alert instead.' : '.'}{' '}
                <button
                  class="btn ghost"
                  style="display:inline;width:auto;padding:0;font-size:12.5px"
                  onClick={() => {
                    setNoteHidden(true);
                    save('phoneNoteHidden', true);
                  }}
                >
                  Got it
                </button>
              </div>
            </div>
          )}
        </div>

        <div class="ptt-area" ref={dockRef}>
          <div class="dock-top">
            {effectiveTarget ? (
              <div class="pick-bar" data-testid="pick-bar">
                <span class="pick-text">
                  <Swap k={effectiveTarget}>
                  {group?.instant || (instant && !group)
                    ? <>⚡ <b>{targetName}</b> · fades after 10 min of quiet</>
                    : group
                      ? <>👥 <b>{group.name}</b> · {reachable(targets).length} of {targets.length} can hear you</>
                      : one
                        ? engine.mutedBy.has(one.id) ? `${one.name} can't hear you` : (
                          <>
                            Only <b>{one.name}</b> will hear you
                            {!engine.isOnline(one.id) && (
                              <small class="pick-sub" data-testid="pick-offline">
                                {one.push ? `${one.name} is offline · hold to send a notification` : `${one.name} is offline`}
                              </small>
                            )}
                          </>
                        )
                        : pickedGroups.length
                          ? <>👥 <b>{targetName}</b> · {reachable(targets).length} can hear you</>
                          : <>🎯 <b>{targets.length}</b> · {targets.map((m) => m.name).join(', ')}</>}
                  </Swap>
                </span>
                <span class="pick-actions">
                  {one && (
                    <button
                      class="link-btn"
                      data-testid="mute"
                      onClick={() => {
                        const on = !engine.muted.has(one.id);
                        void act({ type: 'mute', member: one.id, on }).catch((e) => setNudge({ text: (e as Error).message, error: true }));
                      }}
                    >
                      {engine.muted.has(one.id) ? `🔊 Unmute` : `🔇 Mute`}
                    </button>
                  )}
                  {(group?.instant || (instant && !group)) && (
                    <button class="link-btn" onClick={() => openPage({ keep: (group ?? instant)!.id })} data-testid="instant-save">
                      Save
                    </button>
                  )}
                  {group && !group.instant && (
                    <button class="link-btn" onClick={() => openPage({ group })} data-testid="group-details">
                      {canManage(group) ? 'Edit' : 'Details'}
                    </button>
                  )}
                  <button class="link-btn" onClick={clearPick} data-testid="pick-clear">Clear</button>
                </span>
              </div>
            ) : (
              others.length > 0 && <div class="pick-hint">Tap people or a group to choose who hears you</div>
            )}

            <div class={`incoming ${incoming.length ? 'live' : funLast ? 'fun' : ''}`} aria-live="polite" data-testid="incoming">
              {incoming.length ? (
                <Swap k={incoming.map((i) => i.from + i.group).join()} class="incoming-line">
                  <span class="bars"><i /><i /><i /><i /></span>
                  {incomingNames.join(' & ')} {incoming.length > 1 ? 'are' : 'is'} talking to{' '}
                  {incoming.every((i) => i.group === incoming[0].group) ? talkingTo(incoming[0]) : 'you'}
                </Swap>
              ) : funLast ? (
                <Swap k={String(funLast.id)} class="incoming-line">{funLine(funLast)}</Swap>
              ) : (
                'Quiet on the channel'
              )}
            </div>
          </div>
          <div class={`mode-stage ${tabDir > 0 ? 'from-right' : 'from-left'}`} key={tab} data-mode={tab}>
            {modeEl}
          </div>
          <div class={`ptt-caption ${captionQuiet ? 'sr-only' : ''}`} data-testid="caption">{caption}</div>
          {tabBar}
        </div>
      </div>

      {pagesEl}
    </main>
  );
}

/** "Invite friends" (nothing or several things picked): your link for each of your groups. */
function InviteSheet({ engine, onClose }: { engine: Engine; onClose: () => void }) {
  useEngineState(engine);
  const me = engine.self();
  const groups = engine.myGroups().filter((g) => !g.instant);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const share = async (g: Group) => {
    setError('');
    try {
      const have = engine.invites.find((i) => i.group === g.id && i.by === me?.id);
      const code = have?.code ?? (await act({ type: 'invite-create', group: g.id })).code;
      if (!code) return;
      const link = inviteLink(code);
      if (isPhone && navigator.share) {
        await navigator.share({ title: 'Talky invite', text: `Join ${g.name} on Talky: ${link}`, url: link }).catch(() => {});
        return;
      }
      try {
        await navigator.clipboard.writeText(link);
        setCopied(g.id);
        setTimeout(() => setCopied(''), 2000);
      } catch {
        window.prompt('Copy this invite link:', link);
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <div class="sheet-backdrop">
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Invite friends" data-testid="invite-sheet">
        <div class="sheet-head">
          <button class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
          <h2>Invite friends</h2>
        </div>
        {error && <div class="banner error" role="alert">{error}</div>}
        <section class="list-card">
          <h3>Which group?</h3>
          <small class="empty">Anyone who opens the link picks a name and joins that group straight away.</small>
          {groups.map((g) => (
            <div class="list-row" key={g.id}>
              <div class="avatar group-avatar" style={{ '--c': colorFor(g.id), '--av': '40px' }}>{initials(g.name)}</div>
              <div class="list-main">
                <b>{g.name}</b>
                <small>{g.members.length} people</small>
              </div>
              <button class={`btn sm ${copied === g.id ? 'secondary' : ''}`} onClick={() => void share(g)} data-testid={`invite-to-${g.name}`}>
                {copied === g.id ? 'Copied ✓' : isPhone && 'share' in navigator ? 'Share link' : 'Copy link'}
              </button>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}

/** "Save as group": keep an instant group (which would fade after 10 minutes of quiet) under a name. */
function KeepSheet({ engine, id, name, onClose, onSaved }: { engine: Engine; id: string; name: string; onClose: () => void; onSaved: (id: string) => void }) {
  useEngineState(engine);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div class="sheet-backdrop">
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Save as group" data-testid="keep-sheet">
      <form
        style="display:contents"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            await act({ type: 'group-keep', id, name: value });
            onSaved(id);
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div class="sheet-head">
          <button type="button" class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
          <h2>Save as group</h2>
        </div>
        {error && <div class="banner error" role="alert">{error}</div>}
        <p class="lede" style="margin:0">
          ⚡ <b>{name}</b> is an instant group: it disappears after 10 minutes of quiet. Save it to keep it, with everyone in it.
        </p>
        <label class="field" style="margin:0">
          <span>Group name</span>
          <input class="input" name="keep-name" maxLength={30} placeholder="e.g. Weekend crew" value={value} onInput={(e) => setValue(e.currentTarget.value)} />
        </label>
        <button class="btn" type="submit" disabled={busy || !value.trim()} data-testid="keep-save">Save group</button>
      </form>
      </div>
    </div>
  );
}

const GROUP_COLORS = ['#0f766e', '#7c2d12', '#1d4ed8', '#9d174d', '#4d7c0f', '#6d28d9', '#b45309', '#0e7490'];

/** "Maya", "Maya & Leo", "Maya, Leo & Alex" */
function listNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
}

function colorFor(id: string): string {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return GROUP_COLORS[h % GROUP_COLORS.length];
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? '?') + (words[1]?.[0] ?? '')).toUpperCase();
}

function Avatar({ member, badge }: { member: Pick<Member, 'name' | 'color' | 'photo'>; badge?: 'online' | 'offline' | 'dnd' }) {
  const initial = (member.name.trim()[0] || '?').toUpperCase();
  return (
    <div class="avatar" style={{ '--c': member.color }}>
      {member.photo ? <img src={member.photo} alt="" /> : initial}
      {badge && <span class={`badge ${badge}`} />}
    </div>
  );
}

// ===================================================================== Settings

function SettingsSheet({ engine, onClose, onSignOut, onOpenTeam }: { engine: Engine; onClose: () => void; onSignOut: () => void; onOpenTeam: () => void }) {
  const me = engine.self();
  const [awake, setAwake] = useState(() => load('keepAwake', true));
  const [pushOn, setPushOn] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState('');
  const refresh = useForceUpdate();
  const support = pushSupport();

  useEffect(() => onInstallable(refresh), []);
  useEffect(() => {
    void currentSubscription().then((s) => setPushOn(Boolean(s)));
  }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, []);

  const togglePush = async (on: boolean) => {
    setPushBusy(true);
    setPushError('');
    try {
      if (on) {
        const sub = await subscribe(engine.vapid!);
        engine.sendPushSub(sub.toJSON());
        setPushOn(true);
      } else {
        const endpoint = await unsubscribe();
        engine.sendPushSub(null, endpoint ?? undefined);
        setPushOn(false);
      }
    } catch (e) {
      setPushError((e as Error).message);
    } finally {
      setPushBusy(false);
    }
  };

  return (
    <div class="sheet-backdrop">
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Settings">
        <div class="sheet-head">
          <button class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
          <h2>Settings</h2>
        </div>
        {me && (
          <div class="me-row">
            <Avatar member={me} />
            <div>
              <b>{me.name}</b>
              <small>{me.status === 'dnd' ? 'Do not disturb' : 'Available'}</small>
            </div>
          </div>
        )}

        <button class="toggle-row" style="width:100%;text-align:left;cursor:pointer" onClick={onOpenTeam} data-testid="open-team">
          <div>
            Team
            <small>
              {me?.admin
                ? `You're an admin${engine.requests.length ? ` · ${engine.requests.length} waiting` : ''}. Members, new devices and admins.`
                : 'Have an admin code? Enter it here.'}
            </small>
          </div>
          <span aria-hidden="true" style="color:var(--ink-3);font-size:20px">›</span>
        </button>

        {wakeLockSupported && (
          <label class="toggle-row">
            <div>
              Keep screen on
              <small>Stops the screen from sleeping while Talky is open.</small>
            </div>
            <span class="switch">
              <input
                type="checkbox"
                checked={awake}
                onChange={async (e) => {
                  const want = e.currentTarget.checked;
                  // Remember the choice even if the browser refuses for now (it retries on the next tap).
                  await setKeepAwake(want);
                  setAwake(want);
                  save('keepAwake', want);
                }}
              />
              <span />
            </span>
          </label>
        )}

        <div class="set-h">Emoji & sounds</div>
        <PrefToggle k="funSounds" def={true} title="Play sounds from teammates" sub="Fun sounds play out loud while Talky is open." />
        <PrefToggle k="funBursts" def={true} title="Show emoji bursts" sub="Emoji float up the screen when they arrive." />
        <PrefToggle k="funOnDnd" def={false} title="Sounds on Do not disturb" sub="Off: on DND, emoji show quietly and sounds stay silent." />
        <label class="toggle-row">
          <div>
            Sound volume
            <small>Fun sounds only. Keep it lower than voices so a horn never drowns a talk.</small>
          </div>
          <input
            type="range"
            class="fun-volume"
            min="0"
            max="100"
            step="10"
            value={Math.round(funPrefs().volume * 100)}
            aria-label="Fun sound volume"
            data-testid="fun-volume"
            onChange={(e) => {
              const v = Number(e.currentTarget.value) / 100;
              save('funVolume', v);
              playFunSound('ding', v);
              refresh();
            }}
          />
        </label>
        <label class="toggle-row">
          <div>
            Voice effect
            <small>Used on every talk until you change it. You can also switch voices on either side of the Hold button.</small>
          </div>
          <select class="fun-select" value={engine.voiceFx} onChange={(e) => engine.setVoiceFx(e.currentTarget.value)} data-testid="voice-fx">
            {VOICE_FX.map((v) => (
              <option key={v.id} value={v.id}>{`${v.icon} ${v.name}`}</option>
            ))}
          </select>
        </label>

        <div class="set-h">Other</div>
        <label class="toggle-row">
          <div>
            Notify me when Talky is closed
            <small>
              {!engine.vapid
                ? 'Notifications are not set up on this server yet.'
                : support === 'needs-install'
                  ? 'On iPhone, first add Talky to your Home Screen (Share → Add to Home Screen) and open it from there.'
                  : support === 'unsupported'
                    ? isIOS
                      ? "This iPhone can't show notifications from web apps (they need iOS 16.4 or newer). Talky still works while it's open."
                      : "This browser does not support notifications. Talky still works while it's open."
                    : 'Get a "wants to talk" alert when a teammate presses talk and your app is closed.'}
            </small>
            {pushError && <small style="color:var(--dnd)">{pushError}</small>}
          </div>
          <span class="switch">
            <input type="checkbox" checked={pushOn} disabled={!engine.vapid || support !== 'ok' || pushBusy} onChange={(e) => togglePush(e.currentTarget.checked)} />
            <span />
          </span>
        </label>

        {!isStandalone && (
          <div class="toggle-row">
            <div>
              Install Talky
              <small>
                {canInstall()
                  ? 'Adds Talky to your home screen or dock so it opens like an app.'
                  : isIOS
                    ? 'In Safari, tap Share → Add to Home Screen.'
                    : 'Use your browser menu → "Install app" or "Add to Home screen".'}
              </small>
            </div>
            {canInstall() && (
              <button class="btn" style="width:auto;padding:10px 14px" onClick={() => void promptInstall().then(refresh)}>
                Install
              </button>
            )}
          </div>
        )}

        <ConnectionCheck engine={engine} />

        <div class="note">
          Voice only plays while Talky is open on screen. Phones (especially iPhone) stop web apps when locked or in the background — that is a
          browser limit, not a bug. Connection relay (TURN): {engine.turn ? 'on' : 'off'}.
        </div>

        <button class="btn secondary" onClick={onSignOut}>Sign out on this device</button>
        <button
          class="btn ghost"
          style="color:var(--dnd)"
          onClick={async () => {
            const s = getSession();
            if (!s || !confirm('Remove yourself from the team on all your devices? To come back later you will need an invite link from a teammate.')) return;
            try {
              await leaveTeam(s.token);
              onSignOut();
            } catch (e) {
              alert((e as Error).message);
            }
          }}
        >
          Leave team
        </button>
      </div>
    </div>
  );
}

/** An on/off setting kept on this device. */
function PrefToggle({ k, def, title, sub }: { k: string; def: boolean; title: string; sub: string }) {
  const [on, setOn] = useState(() => load(k, def));
  return (
    <label class="toggle-row">
      <div>
        {title}
        <small>{sub}</small>
      </div>
      <span class="switch">
        <input
          type="checkbox"
          checked={on}
          data-testid={`pref-${k}`}
          onChange={(e) => {
            setOn(e.currentTarget.checked);
            save(k, e.currentTarget.checked);
          }}
        />
        <span />
      </span>
    </label>
  );
}

// ===================================================================== Fun: emoji, sounds and voice effects

/** Tap = send; hold ~½ s = the long-press action instead (a big emoji, or hearing a sound first). */
function useHold(onHold: () => void) {
  const timer = useRef<number>(0);
  const held = useRef(false);
  return {
    onPointerDown: () => {
      held.current = false;
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        held.current = true;
        onHold();
      }, 450);
    },
    onPointerUp: () => clearTimeout(timer.current),
    onPointerLeave: () => clearTimeout(timer.current),
    onContextMenu: (e: Event) => e.preventDefault(),
    /** True if this click ended a hold (so it shouldn't also send). */
    wasHeld: () => held.current,
  };
}

type Mode = 'talk' | 'emoji' | 'sound';
const MODES: Mode[] = ['talk', 'emoji', 'sound'];
const MODE_NAMES: Record<Mode, string> = { talk: 'Talk', emoji: 'Emoji', sound: 'Sound' };
/** Voices around the Talk circle: Normal in the middle, Helium to the left, Movie trailer and Radio DJ to the right. */
const VOICE_ORDER = ['helium', 'normal', 'trailer', 'dj'];

/** Who hears you: a straight row of overlapping faces above the circle (it stays put while the voices swipe). */
function Faces({ people, state }: { people: Member[]; state: (m: Member) => '' | 'off' | 'dnd' | 'hear' }) {
  const shown = people.length > 8 ? people.slice(0, 7) : people;
  const more = people.length - shown.length;
  return (
    <div class="faces" data-testid="faces" aria-hidden="true">
      {shown.map((m) => {
        const st = state(m);
        return (
          <span key={m.id} class={`face ${st}`} style={{ '--c': m.color, backgroundImage: m.photo ? `url(${m.photo})` : undefined }} data-name={m.name} data-state={st}>
            {m.photo ? '' : initials(m.name).slice(0, 1)}
          </span>
        );
      })}
      {more > 0 && <span class="face more">+{more}</span>}
    </div>
  );
}

/** Interpolate a curve given at whole steps 0, 1, 2… (so half-way through a swipe looks half-way). */
const along = (curve: number[], a: number) => {
  const k = Math.min(Math.floor(a), curve.length - 2);
  return curve[k] + (curve[k + 1] - curve[k]) * Math.min(1, a - k);
};

/** The big circle with the other choices waiting on its left and right. Swiping beside it follows the finger 1:1,
 *  stretches a little past the ends, and a flick carries on before settling with a soft spring. Tap one, or use ← →. */
function Carousel({
  items,
  index,
  size,
  onPick,
  testid,
  children,
}: {
  items: { key: string; icon: preact.ComponentChildren; label: string }[];
  index: number;
  size: number;
  onPick: (i: number) => void;
  testid: string;
  children: preact.ComponentChildren;
}) {
  const [pos, setPos] = useState<number | null>(null); // where the middle is during and just after a swipe
  const [active, setActive] = useState(false);
  const g = useRef<{ id: number; x0: number; start: number; samples: [number, number][]; moved: boolean } | null>(null);
  const n1 = Math.max(44, Math.min(64, size * 0.36));
  const step = size / 2 + 22 + n1 / 2; // one choice to the side
  const X = [0, step, step + n1 * 0.84 + 8, step + n1 * 1.7 + 16];
  const p = pos ?? index;
  const last = items.length - 1;
  const place = (d: number, center: boolean) => {
    const a = Math.abs(d);
    const x = Math.sign(d) * along(X, a);
    const sc = center ? along([1, n1 / size, (n1 * 0.68) / size, (n1 * 0.5) / size], a) : along([size / n1, 1, 0.68, 0.5], a);
    return { transform: `translate(-50%, -50%) translateX(${x.toFixed(1)}px) scale(${sc.toFixed(3)})`, opacity: String(along([1, 1, 0.45, 0], a)) };
  };
  const settle = (target: number) => {
    setActive(false);
    if (target !== index) onPick(target);
    requestAnimationFrame(() => setPos(null)); // from where the finger left it to rest, with the spring
  };
  return (
    <div
      class={`car ${active ? 'dragging' : ''}`}
      data-testid={testid}
      data-index={index}
      onPointerDown={(e) => {
        // The circle itself is for holding/tapping; swipes start beside it.
        if ((e.target as Element).closest('.ptt') || e.button) return;
        g.current = { id: e.pointerId, x0: e.clientX, start: index, samples: [[e.timeStamp, e.clientX]], moved: false };
      }}
      onPointerMove={(e) => {
        const s = g.current;
        if (!s || e.pointerId !== s.id) return;
        const dx = e.clientX - s.x0;
        if (!s.moved && Math.abs(dx) < 6) return;
        if (!s.moved) {
          s.moved = true;
          setActive(true);
          (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        }
        let q = s.start - dx / step;
        if (q < 0) q = -Math.sqrt(-q) * 0.35; // rubber band past the ends
        if (q > last) q = last + Math.sqrt(q - last) * 0.35;
        s.samples.push([e.timeStamp, e.clientX]);
        if (s.samples.length > 6) s.samples.shift();
        setPos(q);
      }}
      onPointerUp={(e) => {
        const s = g.current;
        g.current = null;
        if (!s || !s.moved || e.pointerId !== s.id) return;
        // A flick carries on a little; a finger that stopped before lifting doesn't (only the last 80 ms count).
        const recent = s.samples.filter(([t]) => e.timeStamp - t < 80);
        const [t0, x0] = recent[0] ?? [0, 0];
        const [t1, x1] = recent[recent.length - 1] ?? [0, 0];
        const v = recent.length > 1 && t1 > t0 ? (x1 - x0) / (t1 - t0) : 0; // px per ms
        const target = Math.max(0, Math.min(last, Math.max(s.start - 2, Math.min(s.start + 2, Math.round((pos ?? s.start) - (v * 160) / step)))));
        settle(target);
      }}
      onPointerCancel={() => {
        g.current = null;
        settle(index);
      }}
    >
      {items.map((it, i) => {
        if (i === index) return null;
        const d = i - p;
        if (Math.abs(d) > 3.2) return null;
        return (
          <button
            key={it.key}
            class="car-side"
            style={{ width: `${n1}px`, height: `${n1}px`, ...place(d, false) }}
            tabIndex={Math.abs(i - index) === 1 ? 0 : -1}
            aria-label={it.label}
            title={it.label}
            data-key={it.key}
            onClick={() => !active && onPick(i)}
          >
            {it.icon}
          </button>
        );
      })}
      <div class="car-center" style={place(index - p, true)}>
        {children}
      </div>
    </div>
  );
}

/** Round bubbles in a few neat, centred rows (e.g. 6 · 6 · 6). */
function BubbleRows({ rows, testid, children }: { rows: number[]; testid: string; children: preact.ComponentChildren[] }) {
  let k = 0;
  return (
    <div class="bubbles" data-testid={testid}>
      {rows.map((n, r) => {
        const part = children.slice(k, k + n);
        k += n;
        return (
          <div class="brow" key={r}>
            {part}
          </div>
        );
      })}
    </div>
  );
}

/** One bubble: tap = send/play; hold (or right-click) = the long-press action (a big emoji, or hear a sound first). */
function FunBubble({
  icon,
  label,
  title,
  badge,
  cls = '',
  on = false,
  disabled = false,
  testid,
  data,
  onTap,
  onHold,
}: {
  icon: string;
  label: string;
  title?: string;
  badge?: string;
  cls?: string;
  on?: boolean;
  disabled?: boolean;
  testid?: string;
  data?: Record<string, string>;
  onTap: (el: HTMLElement) => void;
  onHold?: (el: HTMLElement) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const hold = useHold(() => ref.current && onHold?.(ref.current));
  return (
    <button
      ref={ref}
      class={`bub ${cls} ${on ? 'on' : ''}`}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      data-testid={testid}
      {...data}
      onPointerDown={onHold ? hold.onPointerDown : undefined}
      onPointerUp={hold.onPointerUp}
      onPointerLeave={hold.onPointerLeave}
      onContextMenu={(e) => {
        e.preventDefault();
        if (onHold && ref.current) onHold(ref.current);
      }}
      onClick={(e) => !hold.wasHeld() && onTap(e.currentTarget)}
    >
      {icon}
      {badge && <em>{badge}</em>}
    </button>
  );
}

// ===================================================================== Connection check

type Diag = Awaited<ReturnType<Engine['diagnostics']>>[number];

/** Live per-teammate report: is the link up, direct or relayed, and is voice actually flowing each way? */
function ConnectionCheck({ engine }: { engine: Engine }) {
  const [rows, setRows] = useState<(Diag & { inRate: number; outRate: number })[]>([]);
  useEffect(() => {
    let prev = new Map<string, Diag>();
    let alive = true;
    const poll = async () => {
      const now = await engine.diagnostics();
      if (!alive) return;
      setRows(
        now.map((d) => {
          const p = prev.get(d.name);
          return { ...d, inRate: p ? Math.max(0, d.inBytes - p.inBytes) : 0, outRate: p ? Math.max(0, d.outBytes - p.outBytes) : 0 };
        }),
      );
      prev = new Map(now.map((d) => [d.name, d]));
    };
    void poll();
    const id = setInterval(poll, 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [engine]);

  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB/s`;
  return (
    <div class="toggle-row" style="display:block" data-testid="connection-check">
      Connection check
      <small>While someone talks to you, "hearing" should show about 2–5 KB/s and the level bar should move. If it does and you hear nothing, the sound is reaching this device: check its volume and output.</small>
      <button
        class="btn secondary"
        style="width:auto;padding:8px 12px;margin-top:8px;font-size:13px"
        onClick={() => {
          unlockAudio();
          engine.resumeAudio();
          beep('incoming');
          setTimeout(() => beep('incoming-end'), 400);
        }}
      >
        🔊 Play test sound
      </button>
      {rows.length === 0 ? (
        <small style="margin-top:8px">No teammates online.</small>
      ) : (
        <div style="display:grid;gap:6px;margin-top:10px;font-size:12.5px;font-weight:600">
          {rows.map((r) => (
            <div key={r.name} style="display:flex;flex-wrap:wrap;gap:4px 12px;padding:8px 10px;border-radius:10px;background:var(--surface-2)">
              <b style="min-width:80px">{r.name}</b>
              <span style={{ color: r.state === 'connected' ? 'var(--live)' : 'var(--warn)' }}>{r.state}</span>
              <span>{r.route === 'relay' ? 'via relay' : r.route === 'direct' ? 'direct' : '—'}</span>
              <span>hearing {kb(r.inRate)}</span>
              <span title="Incoming voice level" style="display:inline-flex;align-items:center;gap:4px">
                level
                <span style="width:50px;height:6px;border-radius:3px;background:var(--line);overflow:hidden;display:inline-block">
                  <span style={{ display: 'block', height: '100%', width: `${Math.min(100, Math.round(Math.sqrt(r.level) * 100))}%`, background: 'var(--live)' }} />
                </span>
              </span>
              <span>sending {kb(r.outRate)}</span>
              <span style={{ color: r.tracks && !r.playing ? 'var(--dnd)' : 'inherit' }}>{r.tracks ? (r.playing ? 'playing' : 'playback blocked') : 'no audio yet'}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===================================================================== Team & groups

/** A very small window: 'button' (short, e.g. 96 × 96: just the Hold button) or 'column' (narrow and tall: one column). */
type Compact = 'normal' | 'column' | 'button';
function useCompact(): Compact {
  const get = (): Compact =>
    matchMedia('(max-height: 179px)').matches ? 'button' : matchMedia('(max-width: 179px)').matches ? 'column' : 'normal';
  const [mode, setMode] = useState<Compact>(get);
  useEffect(() => {
    const on = () => setMode(get());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return mode;
}

function useEngineState(engine: Engine) {
  const force = useForceUpdate();
  useEffect(() => engine.subscribe(force), [engine]);
}

function TeamSheet({ engine, onClose, onOpenGroup }: { engine: Engine; onClose: () => void; onOpenGroup: (g: Group | null) => void }) {
  useEngineState(engine);
  const me = engine.self();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [code, setCode] = useState('');
  /** Which group each waiting person goes into when approved. */
  const [into, setInto] = useState<Record<string, string>>({});
  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const nameOf = (id: string) => engine.members.find((m) => m.id === id)?.name ?? '?';
  const members = [...engine.members].sort((a, b) => Number(b.id === me?.id) - Number(a.id === me?.id) || a.name.localeCompare(b.name));

  return (
    <div class="sheet-backdrop">
      <div class="sheet" role="dialog" aria-modal="true" aria-label="Team" data-testid="team-sheet">
        <div class="sheet-head">
          <button class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
          <h2>Team</h2>
        </div>
        {error && <div class="banner error" role="alert">{error}</div>}

        {me?.admin && engine.requests.length > 0 && (
          <section class="list-card">
            <h3>Waiting to join</h3>
            {engine.requests.map((r) => (
              <div class="list-row request" key={r.id} data-testid={`request-${r.name}`}>
                <Avatar member={r} />
                <div class="list-main">
                  <b>{r.name}</b>
                  <small>
                    {r.existingMember
                      ? `New device for ${nameOf(r.existingMember)} — approve only if it's really them`
                      : r.invitedBy
                        ? `Invited by ${nameOf(r.invitedBy)}${r.inviteGroup ? ` to ${engine.groups.find((g) => g.id === r.inviteGroup)?.name ?? 'a group'}` : ''}`
                        : 'New teammate'}
                  </small>
                </div>
                <div class="row-actions">
                  {!r.existingMember && engine.groups.length > 0 && (
                    <select
                      class="select"
                      aria-label={`Group for ${r.name}`}
                      value={into[r.id] ?? r.inviteGroup ?? engine.groups[0].id}
                      onChange={(e) => setInto({ ...into, [r.id]: e.currentTarget.value })}
                    >
                      {engine.groups.map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                  )}
                  <button
                    class="btn sm"
                    disabled={!!busy}
                    onClick={() =>
                      run(r.id, () =>
                        act({
                          type: 'approve',
                          request: r.id,
                          groups: r.existingMember || !engine.groups.length ? undefined : [into[r.id] ?? r.inviteGroup ?? engine.groups[0].id],
                        }),
                      )
                    }
                  >
                    Approve
                  </button>
                  <button class="btn sm secondary" disabled={!!busy} onClick={() => run(r.id, () => act({ type: 'decline', request: r.id }))}>Decline</button>
                </div>
              </div>
            ))}
          </section>
        )}


        {me?.admin && (
        <section class="list-card">
          <h3>Members · {engine.members.length}</h3>
          {members.map((m) => (
            <div class="list-row" key={m.id} data-testid={`member-${m.name}`}>
              <Avatar member={m} />
              <div class="list-main">
                <b>
                  {m.name}
                  {m.id === me?.id && <span class="chip">You</span>}
                  {m.admin && <span class="chip accent">Admin</span>}
                </b>
                <small data-testid={`readiness-${m.name}`}>
                  {engine.isOnline(m.id) || m.id === me?.id ? 'Online' : 'Offline'} · {m.installed ? '✅ App' : '⚠️ No app'} ·{' '}
                  {m.push ? '🔔 Alerts' : '🔕 No alerts'}
                </small>
              </div>
              {me?.admin && m.id !== me.id && (
                <div class="row-actions">
                  <button class="btn sm secondary" disabled={!!busy} onClick={() => run(m.id, () => act({ type: 'set-admin', member: m.id, admin: !m.admin }))}>
                    {m.admin ? 'Revoke admin' : 'Make admin'}
                  </button>
                  <button
                    class="btn sm danger"
                    disabled={!!busy}
                    onClick={() => {
                      if (confirm(`Remove ${m.name} from the team? They are signed out on all devices and need an admin's approval to join again.`))
                        void run(m.id, () => act({ type: 'remove-member', member: m.id }));
                    }}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          ))}
        </section>
        )}

        {!me?.admin && (
          <form
            class="list-card"
            onSubmit={(e) => {
              e.preventDefault();
              void run('claim', async () => {
                await act({ type: 'claim-admin', code });
                setCode('');
              });
            }}
          >
            <h3>Admin</h3>
            <small class="empty">Admins see the whole team and every group, confirm new devices, and can remove anyone. If you were given an admin code, enter it here.</small>
            <div style="display:flex;gap:8px;margin-top:8px">
              <input class="input" style="padding:10px 12px;font-size:15px" type="password" placeholder="Admin code" value={code} onInput={(e) => setCode(e.currentTarget.value)} autoComplete="off" />
              <button class="btn sm" type="submit" disabled={!code.trim() || !!busy}>Become admin</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function GroupSheet({ engine, group: opened, onClose, onSaved }: { engine: Engine; group: Group | null; onClose: () => void; onSaved: (id?: string) => void }) {
  useEngineState(engine);
  const me = engine.self();
  // Always show the group as it is now (people get added, removed, renamed while the sheet is open).
  const group = opened ? (engine.groups.find((g) => g.id === opened.id) ?? opened) : null;
  // Creator/admin may rename or delete it. Anyone in it may add people and share their own invite link.
  // Only an admin, or whoever added a person, may take that person out.
  const manage = !group || Boolean(me?.admin) || (group.owner === me?.id && group.members.includes(me?.id ?? ''));
  const [name, setName] = useState(group?.name ?? '');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(group ? [] : me ? [me.id] : []));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const isMember = Boolean(group && me && group.members.includes(me.id));
  const byName = (a: Member, b: Member) => Number(b.id === me?.id) - Number(a.id === me?.id) || a.name.localeCompare(b.name);
  const nameOf = (id: string) => engine.members.find((m) => m.id === id)?.name ?? 'someone';
  const inGroup = group ? engine.members.filter((m) => group.members.includes(m.id)).sort(byName) : [];
  const addable = engine.members.filter((m) => (group ? !group.members.includes(m.id) : true)).sort(byName);
  const canRemove = (mid: string) => Boolean(group && me && mid !== me.id && (me.admin || (group.added?.[mid] === me.id && isMember)));
  const myLink = group ? engine.invites.find((i) => i.group === group.id && i.by === me?.id) : undefined;
  const otherLinks = group && me?.admin ? engine.invites.filter((i) => i.group === group.id && i.by !== me.id) : [];

  const run = async (fn: () => Promise<unknown>, close = true) => {
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      if (close) onSaved(typeof r === 'string' ? r : undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const share = async (code: string) => {
    const link = inviteLink(code);
    const text = `Join ${group!.name} on Talky: ${link}`;
    try {
      if (navigator.share && isPhone) await navigator.share({ title: 'Talky invite', text, url: link });
      else {
        await navigator.clipboard.writeText(link);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      }
    } catch {
      /* user cancelled the share sheet */
    }
  };
  const shareLabel = copied ? 'Copied ✓' : isPhone && 'share' in navigator ? 'Share link' : 'Copy link';

  if (!group)
    return (
      <div class="sheet-backdrop">
        <div class="sheet" role="dialog" aria-modal="true" aria-label="New group" data-testid="group-sheet">
          <form
            style="display:contents"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => (await act({ type: 'group-save', name, members: [...picked] })).id);
            }}
          >
            <div class="sheet-head">
              <button type="button" class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
              <h2>New group</h2>
            </div>
            {error && <div class="banner error" role="alert">{error}</div>}
            <label class="field" style="margin:0">
              <span>Group name</span>
              <input class="input" name="group-name" maxLength={30} placeholder="e.g. Design team" value={name} onInput={(e) => setName(e.currentTarget.value)} />
            </label>
            <section class="list-card">
              <h3>Members · {picked.size}</h3>
              {addable.map((m) => (
                <label class="list-row as-button" key={m.id}>
                  <Avatar member={m} />
                  <div class="list-main">
                    <b>
                      {m.name}
                      {m.id === me?.id && <span class="chip">You</span>}
                    </b>
                  </div>
                  <input
                    type="checkbox"
                    class="check"
                    aria-label={m.name}
                    checked={picked.has(m.id)}
                    disabled={m.id === me?.id}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.currentTarget.checked) next.add(m.id);
                      else next.delete(m.id);
                      setPicked(next);
                    }}
                  />
                </label>
              ))}
              <small class="empty">After creating it you get an invite link to bring in anyone new.</small>
            </section>
            <button class="btn" type="submit" disabled={busy || !name.trim() || picked.size < 2} data-testid="group-save">
              Create group
            </button>
          </form>
        </div>
      </div>
    );

  return (
    <div class="sheet-backdrop">
      <div class="sheet" role="dialog" aria-modal="true" aria-label={`Group ${group.name}`} data-testid="group-sheet">
        <div class="sheet-head">
          <button type="button" class="icon-btn back-btn" aria-label="Back" onClick={onClose}><BackIcon /></button>
          <h2>{group.name}</h2>
        </div>
        {error && <div class="banner error" role="alert">{error}</div>}

        {(isMember || me?.admin) && (
          <section class="list-card" data-testid="invite-section">
            <h3>Invite friends</h3>
            <small class="empty">
              Anyone who opens your link picks a name and joins {group.name} straight away. No passcode, no waiting. You can remove the people you
              invite. The link keeps working until you reset it.
            </small>
            {myLink ? (
              <>
                <div class="link-box" style="margin-top:8px" data-testid="invite-link">{inviteLink(myLink.code)}</div>
                <div style="display:flex;gap:8px;margin-top:8px">
                  <button type="button" class="btn sm" style="flex:1" onClick={() => void share(myLink.code)} data-testid="invite-share">{shareLabel}</button>
                  <button
                    type="button"
                    class="btn sm secondary"
                    disabled={busy}
                    data-testid="invite-reset"
                    onClick={() =>
                      confirm('Reset your link? The old one stops working; people who already joined stay.') &&
                      void run(() => act({ type: 'invite-reset', group: group.id }), false)
                    }
                  >
                    Reset link
                  </button>
                </div>
              </>
            ) : (
              <button
                type="button"
                class="btn sm"
                style="margin-top:8px"
                disabled={busy}
                data-testid="invite-create"
                onClick={() =>
                  void run(async () => {
                    const r = await act({ type: 'invite-create', group: group.id });
                    if (r.code) await share(r.code);
                  }, false)
                }
              >
                Get invite link
              </button>
            )}
            {otherLinks.map((i) => (
              <div class="list-row" key={i.code} data-testid="other-link">
                <div class="list-main">
                  <b>{nameOf(i.by)}'s link</b>
                  <small style="word-break:break-all">{inviteLink(i.code)}</small>
                </div>
                <button type="button" class="btn sm danger" disabled={busy} onClick={() => void run(() => act({ type: 'invite-reset', group: group.id, by: i.by }), false)}>
                  Turn off
                </button>
              </div>
            ))}
          </section>
        )}

        <section class="list-card">
          <h3>Members · {group.members.length}</h3>
          {inGroup.map((m) => {
            const adder = group.added?.[m.id];
            const muted = engine.muted.has(m.id);
            return (
              <div class="list-row" key={m.id} data-testid={`gm-${m.name}`}>
                <Avatar member={m} />
                <div class="list-main">
                  <b>
                    {m.name}
                    {m.id === me?.id && <span class="chip">You</span>}
                    {engine.mutedBy.has(m.id) && <span class="chip">Muted you</span>}
                  </b>
                  <small>{group.owner === m.id ? 'Created the group' : adder ? `Added by ${adder === me?.id ? 'you' : nameOf(adder)}` : ''}</small>
                </div>
                {m.id !== me?.id && (
                  <div class="row-actions">
                    <button
                      type="button"
                      class="btn sm secondary"
                      disabled={busy}
                      data-testid={`gm-mute-${m.name}`}
                      onClick={() => void run(() => act({ type: 'mute', member: m.id, on: !muted }), false)}
                    >
                      {muted ? '🔊 Unmute' : '🔇 Mute'}
                    </button>
                    {canRemove(m.id) && (
                      <button
                        type="button"
                        class="btn sm danger"
                        disabled={busy}
                        data-testid={`gm-remove-${m.name}`}
                        onClick={() =>
                          confirm(`Remove ${m.name} from ${group.name}?`) && void run(() => act({ type: 'group-remove', group: group.id, member: m.id }), false)
                        }
                      >
                        Remove
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          <small class="empty">
            🔇 Mute: you stop hearing them, and they see that you muted them. Remove: {me?.admin ? 'as an admin you can remove anyone.' : 'only an admin or the person who added someone can.'}
          </small>
        </section>

        {addable.length > 0 && (isMember || me?.admin) && (
          <form
            class="list-card"
            onSubmit={(e) => {
              e.preventDefault();
              void run(async () => {
                await act({ type: 'group-save', id: group.id, name: group.name, members: [...group.members, ...picked] });
                setPicked(new Set());
              }, false);
            }}
          >
            <h3>Add people you know</h3>
            {addable.map((m) => (
              <label class="list-row as-button" key={m.id}>
                <Avatar member={m} />
                <div class="list-main"><b>{m.name}</b></div>
                <input
                  type="checkbox"
                  class="check"
                  aria-label={m.name}
                  checked={picked.has(m.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.currentTarget.checked) next.add(m.id);
                    else next.delete(m.id);
                    setPicked(next);
                  }}
                />
              </label>
            ))}
            {picked.size > 0 && (
              <button class="btn sm" type="submit" style="margin-top:6px" disabled={busy} data-testid="group-save">
                Add {picked.size} {picked.size === 1 ? 'person' : 'people'} to {group.name}
              </button>
            )}
          </form>
        )}

        {manage && (
          <form
            class="list-card"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => act({ type: 'group-save', id: group.id, name, members: group.members }), false);
            }}
          >
            <h3>Group name</h3>
            <div style="display:flex;gap:8px">
              <input class="input" style="padding:10px 12px;font-size:15px" name="group-name" maxLength={30} value={name} onInput={(e) => setName(e.currentTarget.value)} />
              <button class="btn sm" type="submit" disabled={busy || !name.trim() || name.trim() === group.name} data-testid="group-rename">Rename</button>
            </div>
          </form>
        )}

        {isMember && (
          <button type="button" class="btn secondary" disabled={busy} onClick={() => confirm(`Leave ${group.name}?`) && void run(() => act({ type: 'group-leave', id: group.id }))}>
            Leave group
          </button>
        )}
        {manage && (
          <button
            type="button"
            class="btn ghost"
            style="color:var(--dnd)"
            disabled={busy}
            onClick={() => confirm(`Delete ${group.name} for everyone?`) && void run(() => act({ type: 'group-delete', id: group.id }))}
          >
            Delete group
          </button>
        )}
      </div>
    </div>
  );
}
