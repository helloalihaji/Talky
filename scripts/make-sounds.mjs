// Generates every clip in public/sounds/ from code: no recordings, no third-party samples.
// The output is dedicated to the public domain (CC0 1.0), see public/sounds/LICENSE.md.
//
//   node scripts/make-sounds.mjs        (needs ffmpeg on PATH for the MP3 encode)
//
// Each clip is synthesised as 44.1 kHz mono float samples, written to a temporary WAV,
// then loudness-matched and encoded to MP3 with ffmpeg.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SR = 44100;
const OUT = new URL('../public/sounds/', import.meta.url).pathname;
const TAU = Math.PI * 2;

// Deterministic noise so re-running the script gives the same files.
let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;

const buf = (secs) => new Float32Array(Math.round(secs * SR));
const lerp = (a, b, x) => a + (b - a) * x;

/** Attack/decay envelope: rises over `a` s, then decays exponentially with time constant `d` s. */
const ad = (t, a, d) => (t < a ? t / a : Math.exp(-(t - a) / d));

const WAVES = {
  sine: (p) => Math.sin(p * TAU),
  tri: (p) => 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5),
  square: (p) => (p % 1 < 0.5 ? 1 : -1) * 0.6,
  saw: (p) => ((p % 1) * 2 - 1) * 0.6,
};

/** Adds a tone into `out` starting at `start` s. `freq` and `amp` may be functions of local time. */
function tone(out, { start = 0, dur, freq, amp = 1, wave = 'sine', vibrato = 0, vibRate = 6 }) {
  const f = typeof freq === 'function' ? freq : () => freq;
  const g = typeof amp === 'function' ? amp : () => amp;
  const w = WAVES[wave];
  let phase = 0;
  const s0 = Math.round(start * SR);
  const n = Math.round(dur * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR;
    const fr = f(t) * (1 + vibrato * Math.sin(TAU * vibRate * t));
    phase += fr / SR;
    out[s0 + i] += w(phase) * g(t);
  }
}

/** Adds filtered noise. `lp`/`hp` are one-pole cutoffs in Hz (or functions of time). */
function noise(out, { start = 0, dur, amp = 1, lp = 20000, hp = 20 }) {
  const g = typeof amp === 'function' ? amp : () => amp;
  const lpf = typeof lp === 'function' ? lp : () => lp;
  const hpf = typeof hp === 'function' ? hp : () => hp;
  let l = 0;
  let h = 0;
  let prev = 0;
  const s0 = Math.round(start * SR);
  const n = Math.round(dur * SR);
  for (let i = 0; i < n && s0 + i < out.length; i++) {
    const t = i / SR;
    const x = rand();
    const al = 1 - Math.exp((-TAU * lpf(t)) / SR);
    l += al * (x - l);
    const ah = Math.exp((-TAU * hpf(t)) / SR);
    h = ah * (h + l - prev);
    prev = l;
    out[s0 + i] += h * g(t);
  }
}

/** A bell-like strike: a few inharmonic partials with their own decays. */
function bell(out, start, f0, len = 1.2, gain = 1) {
  const partials = [
    [1, 1, 1],
    [2.76, 0.45, 0.5],
    [5.4, 0.25, 0.3],
    [8.93, 0.12, 0.2],
  ];
  for (const [ratio, a, d] of partials) {
    tone(out, { start, dur: len, freq: f0 * ratio, amp: (t) => gain * a * ad(t, 0.002, len * d * 0.5) });
  }
}

/** A drum hit: pitched body sweeping down plus a noise click. */
function drum(out, start, { f0 = 160, f1 = 50, len = 0.35, gain = 1, snap = 0.3, snapLp = 4000 }) {
  tone(out, { start, dur: len, freq: (t) => lerp(f1, f0, Math.exp(-t * 30)), amp: (t) => gain * ad(t, 0.001, len / 4) });
  noise(out, { start, dur: len, amp: (t) => gain * snap * ad(t, 0.001, 0.03), lp: snapLp, hp: 200 });
}

/** A cymbal/hi-hat: bright noise with a decay. */
function cymbal(out, start, len = 1, gain = 0.6) {
  noise(out, { start, dur: len, amp: (t) => gain * ad(t, 0.002, len / 3.5), lp: 12000, hp: 5000 });
}

const SOUNDS = {
  ding(o) {
    bell(o, 0, 1318.5, 1.4);
  },
  chime(o) {
    [1046.5, 1318.5, 1568, 2093].forEach((f, i) => bell(o, i * 0.09, f, 1.1, 0.7));
  },
  tada(o) {
    // Short pickup then a sustained major chord on brass-like saws.
    [392, 523.25].forEach((f) => tone(o, { start: 0, dur: 0.12, freq: f, wave: 'saw', amp: (t) => 0.5 * ad(t, 0.01, 0.06) }));
    [523.25, 659.25, 783.99, 1046.5].forEach((f) =>
      tone(o, { start: 0.16, dur: 1.2, freq: f, wave: 'saw', vibrato: 0.006, amp: (t) => 0.35 * (t < 0.03 ? t / 0.03 : t < 0.8 ? 1 : Math.max(0, 1 - (t - 0.8) / 0.4)) }),
    );
    cymbal(o, 0.16, 1.1, 0.25);
  },
  applause(o) {
    // Many short, randomly timed claps that swell and fade.
    for (let i = 0; i < 140; i++) {
      const at = Math.abs(rand()) * 1.7;
      const level = Math.sin((at / 1.8) * Math.PI) * 0.35 + 0.05;
      noise(o, { start: at, dur: 0.05, amp: (t) => level * ad(t, 0.001, 0.01), lp: 3500 + Math.abs(rand()) * 3000, hp: 600 });
    }
  },
  drumroll(o) {
    for (let t = 0; t < 1.3; t += 0.045) {
      noise(o, { start: t, dur: 0.06, amp: (x) => (0.25 + (t / 1.3) * 0.45) * ad(x, 0.001, 0.02), lp: 5000, hp: 300 });
    }
    drum(o, 1.32, { f0: 120, f1: 45, len: 0.5, gain: 1 });
    cymbal(o, 1.32, 1.1, 0.7);
  },
  rimshot(o) {
    drum(o, 0, { f0: 220, f1: 90, len: 0.2, gain: 0.8, snap: 0.6 });
    drum(o, 0.22, { f0: 120, f1: 50, len: 0.3, gain: 1 });
    cymbal(o, 0.5, 1.2, 0.7);
  },
  'sad-trombone'(o) {
    const notes = [
      [0, 0.32, 293.66],
      [0.36, 0.32, 277.18],
      [0.72, 0.32, 261.63],
      [1.08, 1.0, 246.94],
    ];
    for (const [start, dur, f] of notes) {
      const last = dur > 0.5;
      tone(o, {
        start,
        dur,
        freq: f,
        wave: 'saw',
        vibrato: last ? 0.025 : 0.004,
        vibRate: last ? 7 : 5,
        amp: (t) => 0.5 * (t < 0.04 ? t / 0.04 : 1) * (t > dur - 0.08 ? Math.max(0, (dur - t) / 0.08) : 1),
      });
    }
  },
  boing(o) {
    tone(o, {
      dur: 0.9,
      freq: (t) => 120 + 260 * Math.exp(-t * 4) * (1 + 0.35 * Math.sin(TAU * 14 * t)),
      wave: 'tri',
      amp: (t) => ad(t, 0.005, 0.3),
    });
  },
  pop(o) {
    tone(o, { dur: 0.35, freq: (t) => 900 * Math.exp(-t * 18) + 200, amp: (t) => ad(t, 0.001, 0.05) });
    noise(o, { dur: 0.35, amp: (t) => 0.4 * ad(t, 0.001, 0.01), lp: 3000 });
  },
  bubbles(o) {
    for (let i = 0; i < 9; i++) {
      const at = i * 0.12 + Math.abs(rand()) * 0.05;
      const f = 500 + Math.abs(rand()) * 700;
      tone(o, { start: at, dur: 0.12, freq: (t) => f * (1 + t * 9), amp: (t) => 0.6 * ad(t, 0.004, 0.035) });
    }
  },
  whoosh(o) {
    noise(o, { dur: 0.9, amp: (t) => Math.sin((t / 0.9) * Math.PI) ** 2, lp: (t) => 400 + 5000 * Math.sin((t / 0.9) * Math.PI), hp: 150 });
  },
  'slide-up'(o) {
    tone(o, { dur: 0.9, freq: (t) => 500 * 2 ** (t * 2.2), vibrato: 0.01, amp: (t) => (t < 0.05 ? t / 0.05 : 1) * (t > 0.8 ? (0.9 - t) / 0.1 : 1) * 0.8 });
  },
  'slide-down'(o) {
    tone(o, { dur: 0.9, freq: (t) => 2000 * 2 ** (-t * 2.2), vibrato: 0.01, amp: (t) => (t < 0.05 ? t / 0.05 : 1) * (t > 0.8 ? (0.9 - t) / 0.1 : 1) * 0.8 });
  },
  laser(o) {
    for (let i = 0; i < 3; i++) {
      tone(o, { start: i * 0.18, dur: 0.18, freq: (t) => 1800 * Math.exp(-t * 14) + 150, wave: 'square', amp: (t) => 0.6 * ad(t, 0.002, 0.08) });
    }
  },
  coin(o) {
    tone(o, { dur: 0.08, freq: 987.77, wave: 'square', amp: 0.5 });
    tone(o, { start: 0.08, dur: 0.5, freq: 1318.5, wave: 'square', amp: (t) => 0.5 * ad(t, 0.001, 0.15) });
  },
  'power-up'(o) {
    [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568].forEach((f, i) =>
      tone(o, { start: i * 0.07, dur: i === 5 ? 0.4 : 0.07, freq: f, wave: 'square', amp: (t) => 0.45 * (i === 5 ? ad(t, 0.002, 0.15) : 1) }),
    );
  },
  'game-over'(o) {
    [392, 329.63, 261.63, 196].forEach((f, i) =>
      tone(o, { start: i * 0.22, dur: i === 3 ? 0.7 : 0.2, freq: f, wave: 'square', amp: (t) => 0.45 * (i === 3 ? ad(t, 0.002, 0.3) : 1) }),
    );
  },
  airhorn(o) {
    for (const [start, dur] of [
      [0, 0.25],
      [0.32, 0.25],
      [0.64, 0.9],
    ]) {
      [466.16, 554.37, 698.46].forEach((f) =>
        tone(o, { start, dur, freq: f, wave: 'saw', vibrato: 0.004, amp: (t) => 0.32 * (t < 0.02 ? t / 0.02 : 1) * (t > dur - 0.05 ? Math.max(0, (dur - t) / 0.05) : 1) }),
      );
    }
  },
  siren(o) {
    tone(o, { dur: 1.8, freq: (t) => 750 + 350 * Math.sin(TAU * 1.1 * t - Math.PI / 2), wave: 'tri', amp: (t) => (t < 0.05 ? t / 0.05 : 1) * (t > 1.6 ? (1.8 - t) / 0.2 : 1) * 0.8 });
  },
  buzzer(o) {
    [110, 116].forEach((f) => tone(o, { dur: 0.9, freq: f, wave: 'saw', amp: (t) => 0.5 * (t < 0.01 ? t / 0.01 : 1) * (t > 0.82 ? (0.9 - t) / 0.08 : 1) }));
  },
  correct(o) {
    bell(o, 0, 1046.5, 0.6, 0.7);
    bell(o, 0.13, 1568, 1.0, 0.8);
  },
  knock(o) {
    for (const at of [0, 0.18, 0.55, 0.73]) {
      drum(o, at, { f0: 260, f1: 140, len: 0.15, gain: 0.9, snap: 0.5, snapLp: 2500 });
    }
  },
  heartbeat(o) {
    for (const beat of [0, 0.75]) {
      drum(o, beat, { f0: 70, f1: 45, len: 0.25, gain: 1, snap: 0.05, snapLp: 300 });
      drum(o, beat + 0.2, { f0: 60, f1: 40, len: 0.25, gain: 0.7, snap: 0.05, snapLp: 300 });
    }
  },
  cowbell(o) {
    for (const at of [0, 0.3]) {
      [587, 845].forEach((f) => tone(o, { start: at, dur: 0.5, freq: f, wave: 'square', amp: (t) => 0.4 * ad(t, 0.001, 0.09) }));
    }
  },
};

/** Writes a mono 16-bit WAV. */
function wav(path, samples) {
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  const scale = peak > 0 ? 0.9 / peak : 1;
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, s * scale)) * 32767), i * 2));
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([h, data]));
}

/** Trims trailing near-silence, keeping a short tail. */
function trim(samples) {
  let end = samples.length;
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  while (end > 0 && Math.abs(samples[end - 1]) < peak * 0.002) end--;
  return samples.subarray(0, Math.min(samples.length, end + Math.round(0.03 * SR)));
}

mkdirSync(OUT, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), 'talky-sounds-'));
try {
  for (const [id, make] of Object.entries(SOUNDS)) {
    const out = buf(2.6);
    make(out);
    const w = join(tmp, `${id}.wav`);
    wav(w, trim(out));
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', w, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '44100', '-ac', '1', '-b:a', '64k', join(OUT, `${id}.mp3`)]);
    console.log(`public/sounds/${id}.mp3`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
