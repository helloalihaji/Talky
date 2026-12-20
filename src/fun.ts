// Emoji bursts and short sound effects. Only a sound's name is sent; each device plays its own copy of the clip.
import { audioCtx, logSound } from './audio';
import { FUN_SOUNDS } from './protocol';

// Sounds are short recorded clips (Mixkit, free licence) served from /sounds/<id>.mp3, decoded once and kept in memory.
const buffers = new Map<string, Promise<AudioBuffer | null>>();

function load(id: string): Promise<AudioBuffer | null> {
  let p = buffers.get(id);
  if (!p) {
    const ac = audioCtx();
    p = ac
      ? fetch(`/sounds/${id}.mp3`)
          .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
          .then((b) => ac.decodeAudioData(b))
          .catch(() => {
            buffers.delete(id); // try again next time
            return null;
          })
      : Promise.resolve(null);
    buffers.set(id, p);
  }
  return p;
}

/** Fetch and decode every sound in the background, so the first play is instant. */
export function preloadFunSounds(): void {
  for (const x of FUN_SOUNDS) void load(x.id);
}

/** Play one of FUN_SOUNDS at `volume` (0–1). Returns its length in seconds. */
export function playFunSound(id: string, volume = 0.7): number {
  logSound(`fun:${id}`);
  const secs = FUN_SOUNDS.find((x) => x.id === id)?.secs ?? 1;
  const ac = audioCtx();
  if (!ac || volume <= 0) return secs;
  void load(id).then((buf) => {
    if (!buf) return;
    const src = ac.createBufferSource();
    const g = ac.createGain();
    src.buffer = buf;
    g.gain.value = volume;
    src.connect(g).connect(ac.destination);
    src.start();
  });
  return secs;
}

/** A handful of `emoji` floating up from `from` (a screen rectangle). `big` for a held-down send. */
export function burst(emoji: string, from: DOMRect, big = false): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const n = big ? 7 : 4;
  for (let i = 0; i < n; i++) {
    const s = document.createElement('span');
    s.className = 'fun-fly';
    s.textContent = emoji;
    s.setAttribute('aria-hidden', 'true');
    const spread = i - (n - 1) / 2;
    s.style.left = `${from.left + from.width / 2 + spread * 12}px`;
    s.style.top = `${from.top + from.height / 3}px`;
    s.style.setProperty('--s', `${(big ? 46 : 32) - Math.abs(spread) * 4}px`);
    s.style.setProperty('--dx', `${spread * (big ? 30 : 24)}px`);
    s.style.setProperty('--r', `${spread * 12}deg`);
    s.style.animationDelay = `${i * 80}ms`;
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1900 + i * 80);
  }
}
