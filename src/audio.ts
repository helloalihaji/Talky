import { isIOS } from './platform';

// Walkie-talkie beeps with Web Audio. The context is created/resumed on the user's "go online" tap.
let ctx: AudioContext | null = null;

// ---- Volume buttons
// Phones send the hardware volume buttons to whatever is playing media; with nothing playing they change the
// ringer volume instead. So while Talky is open and in front it keeps a silent, looping media stream playing:
// the buttons then change Talky's (media) volume. It pauses when Talky goes to the background.
let keepAlive: HTMLAudioElement | null = null;

/** A few seconds of silence as a WAV (8 kHz, 8-bit mono). Longer than 5 s so Android treats it as real media. */
function silentWav(seconds = 6): string {
  const rate = 8000;
  const n = rate * seconds;
  const buf = new Uint8Array(44 + n);
  const v = new DataView(buf.buffer);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + n, true);
  str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  str(36, 'data');
  v.setUint32(40, n, true);
  buf.fill(128, 44); // 8-bit silence
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

/** Only phones and tablets need it: on a computer the volume keys aren't a ringer, and the browser would list the
 *  silent stream in its media controls ("Talky · Push to talk"). */
const needsKeepAlive = isIOS || /Android/i.test(navigator.userAgent);

function startKeepAlive(): void {
  if (!needsKeepAlive) return;
  // Only while Talky is running (not on the join / setup screens).
  if (document.visibilityState !== 'visible' || !(window as unknown as { talky?: unknown }).talky) return;
  if (!keepAlive) {
    keepAlive = new Audio(silentWav());
    keepAlive.loop = true;
    keepAlive.setAttribute('playsinline', '');
    keepAlive.dataset.keepalive = '';
    document.body.appendChild(keepAlive); // (no controls, so nothing shows)
    const ms = navigator.mediaSession;
    if (ms) {
      try {
        ms.metadata = new MediaMetadata({
          title: 'Talky',
          artist: 'Push to talk',
          artwork: [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
        });
        // Pausing from the lock screen / control centre would hand the buttons back to the ringer: ignore it.
        ms.setActionHandler('pause', () => void keepAlive?.play().catch(() => {}));
        ms.setActionHandler('play', () => void keepAlive?.play().catch(() => {}));
      } catch {
        /* older browsers */
      }
    }
    document.addEventListener('visibilitychange', () => {
      if (!keepAlive) return;
      if (document.visibilityState === 'visible' && (window as unknown as { talky?: unknown }).talky)
        void keepAlive.play().then(setPlaying, () => {});
      else keepAlive.pause();
    });
  }
  if (keepAlive.paused) void keepAlive.play().then(setPlaying, () => {}); // needs a tap the first time; retried on every tap
}

function setPlaying(): void {
  try {
    if (navigator.mediaSession) navigator.mediaSession.playbackState = 'playing';
  } catch {
    /* ignore */
  }
}

/** Sign out: stop holding the volume buttons. */
export function stopKeepAlive(): void {
  keepAlive?.pause();
}

export function unlockAudio(): void {
  startKeepAlive();
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    // A silent buffer helps older iOS versions fully unlock the output.
    const b = ctx.createBuffer(1, 1, 22050);
    const src = ctx.createBufferSource();
    src.buffer = b;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    /* audio feedback is optional */
  }
}

type Kind = 'start' | 'end' | 'incoming' | 'incoming-end' | 'deny';

const PATTERNS: Record<Kind, [number, number][]> = {
  // [frequency Hz, duration s]
  start: [[880, 0.06], [1320, 0.07]],
  end: [[1320, 0.06], [740, 0.09]],
  incoming: [[1046, 0.06], [1568, 0.08]],
  'incoming-end': [[1568, 0.05], [988, 0.08]],
  deny: [[330, 0.12], [262, 0.16]],
};

/** The shared audio context (fun sounds and voice effects use it too). Made on first use. */
export function audioCtx(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** Which sounds played (for tests and debugging; capped). */
export function logSound(name: string): void {
  const w = window as unknown as { talkySounds?: string[] };
  (w.talkySounds ??= []).push(name);
  if (w.talkySounds.length > 50) w.talkySounds.shift();
}

export function beep(kind: Kind): void {
  logSound(kind);
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume();
  let t = ctx.currentTime + 0.01;
  for (const [freq, dur] of PATTERNS[kind]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.18, t + 0.008);
    gain.gain.setValueAtTime(0.18, t + dur - 0.015);
    gain.gain.linearRampToValueAtTime(0, t + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + dur + 0.01);
    t += dur + 0.015;
  }
}

// ---- Xylophone doorbell (picked by the team) and the "Come to Talky!" chipmunk voice.

function tone(freq: number, start: number, dur: number, type: OscillatorType, gain: number): void {
  const c = ctx!;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, start);
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(gain, start + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(c.destination);
  o.start(start);
  o.stop(start + dur + 0.02);
}

function bell(freq: number, start: number, dur: number, gain: number): void {
  for (const [m, a] of [[1, 1], [2.01, 0.35], [3.0, 0.18], [4.2, 0.08]] as const) tone(freq * m, start, dur * (m === 1 ? 1 : 0.6), 'sine', gain * a);
}

/** A quick wooden trill, then ding-dong. */
export function doorbell(): void {
  logSound('doorbell');
  if (!ctx) return;
  if (ctx.state === 'suspended') void ctx.resume();
  const t = ctx.currentTime + 0.02;
  [1568, 1760, 1976, 2093].forEach((f, i) => tone(f, t + i * 0.045, 0.12, 'triangle', 0.18));
  bell(1319, t + 0.25, 0.5, 0.15);
  bell(1047, t + 0.5, 0.8, 0.15);
}

function englishVoice(): SpeechSynthesisVoice | null {
  const vs = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
  const pref = ['Samantha', 'Google US English', 'Microsoft Aria', 'Microsoft Jenny', 'Karen', 'Daniel', 'Google UK English Female'];
  return pref.map((p) => vs.find((v) => v.name.includes(p))).find(Boolean) ?? vs[0] ?? null;
}

/** Doorbell, then a tiny squeaky "Come to Talky!" in the device's own voice. */
export function comeToTalky(): void {
  logSound('come-to-talky');
  doorbell();
  if (!('speechSynthesis' in window)) return;
  setTimeout(() => {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance('Come to Talky!');
      const v = englishVoice();
      if (v) u.voice = v;
      u.lang = 'en-US';
      u.rate = 1.3;
      u.pitch = 2;
      speechSynthesis.speak(u);
    } catch {
      /* voice is a nice-to-have */
    }
  }, 1100);
}
