// Voice effects: the microphone runs through a small Web Audio chain and the result is what teammates hear.
// A tiny audio worklet (public/fx-worklet.js) does clean pitch shifting; until it has loaded, or where worklets aren't
// available, an older delay-line shifter stands in. Rooms are synthetic impulse responses (nothing is downloaded).
import { audioCtx } from './audio';

export interface FxChain {
  /** The processed voice, sent instead of the raw microphone. */
  track: MediaStreamTrack;
  stop(): void;
}

let worklet: Promise<void> | null = null;
let workletReady = false;

/** Load the pitch worklet ahead of time (call when a voice effect is chosen). */
export function preloadFx(): void {
  const ac = audioCtx();
  if (!ac || worklet || !ac.audioWorklet) return;
  worklet = ac.audioWorklet
    .addModule('/fx-worklet.js')
    .then(() => {
      workletReady = true;
    })
    .catch(() => {
      worklet = null; // try again next time
    });
}

/** A synthetic room: stereo noise with an exponential tail (`pre` = pre-delay for big spaces, `bright` 0–1). */
function room(ac: AudioContext, secs: number, decay: number, pre = 0, bright = 1): ConvolverNode {
  const rate = ac.sampleRate;
  const len = Math.floor(rate * (secs + pre));
  const ir = ac.createBuffer(2, len, rate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    let lp = 0;
    for (let i = Math.floor(pre * rate); i < len; i++) {
      const t = i / rate - pre;
      lp += ((Math.random() * 2 - 1) * Math.pow(1 - t / secs, decay) - lp) * bright;
      d[i] = lp;
    }
  }
  const cv = ac.createConvolver();
  cv.buffer = ir;
  return cv;
}

/** Wrap `mic` in effect `fx`. Returns null for 'normal' (send the microphone as is) or if Web Audio isn't available. */
export function buildFx(mic: MediaStreamTrack, fx: string): FxChain | null {
  if (fx === 'normal') return null;
  const ac = audioCtx();
  if (!ac) return null;
  preloadFx();
  const src = ac.createMediaStreamSource(new MediaStream([mic]));
  const out = ac.createMediaStreamDestination();
  const stops: (() => void)[] = [];
  const gain = (v: number) => {
    const g = ac.createGain();
    g.gain.value = v;
    return g;
  };
  const filter = (type: BiquadFilterType, freq: number, q = 0.7, db = 0) => {
    const f = ac.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    f.gain.value = db;
    return f;
  };
  const comp = (threshold: number, ratio: number) => {
    const c = ac.createDynamicsCompressor();
    c.threshold.value = threshold;
    c.ratio.value = ratio;
    c.attack.value = 0.003;
    c.release.value = 0.15;
    return c;
  };
  /** Soft overdrive (k = how hard). */
  const drive = (k: number) => {
    const w = ac.createWaveShaper();
    w.curve = new Float32Array(2048).map((_, i) => {
      const x = (i / 2047) * 2 - 1;
      return ((1 + k) * x) / (1 + k * Math.abs(x));
    });
    w.oversample = '4x';
    return w;
  };
  /** `input` shifted to `ratio` × its pitch (the worklet), or the older shifter while that loads. */
  const pitch = (input: AudioNode, ratio: number): AudioNode => {
    if (workletReady) {
      const n = new AudioWorkletNode(ac, 'pitch-shift');
      n.parameters.get('ratio')!.value = ratio;
      input.connect(n);
      return n;
    }
    return pitchShift(ac, input, ratio > 1 ? (ratio - 1) * 0.7 : -(1 - ratio) * 1.4, stops);
  };
  // Every chain ends in a limiter, so no effect ever clips.
  const limiter = comp(-4, 20);
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  limiter.connect(out);

  switch (fx) {
    case 'helium':
      pitch(src, 1.5).connect(filter('highshelf', 3000, 0.7, 4)).connect(limiter);
      break;
    case 'trailer': {
      // "In a world…": lower, fuller, tightly levelled, in a big hall.
      const v = pitch(src, 0.78).connect(filter('lowshelf', 160, 0.7, 7)).connect(comp(-28, 8)).connect(gain(0.6));
      v.connect(limiter);
      v.connect(room(ac, 2.6, 3, 0.02, 0.5)).connect(gain(0.22)).connect(limiter);
      break;
    }
    case 'dj': {
      // On air: warm low end, presence, heavy levelling, a touch of grit and a small studio.
      const v = src
        .connect(filter('highpass', 80))
        .connect(filter('lowshelf', 180, 0.7, 4))
        .connect(filter('peaking', 3200, 1, 5))
        .connect(comp(-30, 10))
        .connect(drive(1.2))
        .connect(gain(0.42));
      v.connect(limiter);
      v.connect(room(ac, 0.5, 4, 0, 0.6)).connect(gain(0.12)).connect(limiter);
      break;
    }
    default:
      return null;
  }
  const track = out.stream.getAudioTracks()[0];
  return {
    track,
    stop() {
      track.stop();
      for (const s of stops) {
        try {
          s();
        } catch {
          /* already stopped */
        }
      }
      try {
        src.disconnect();
      } catch {
        /* fine */
      }
    },
  };
}

/** `input` pitch-shifted with two modulated delay lines and a crossfade (Chris Wilson's "Jungle" technique).
 *  `amount` > 0 shifts up, < 0 down (about ±1 = an octave). Returns the output node. */
function pitchShift(ac: AudioContext, input: AudioNode, amount: number, stops: (() => void)[]): AudioNode {
  const bufferTime = 0.1;
  const fadeTime = 0.05;
  const delayTime = 0.1;
  const rate = ac.sampleRate;
  const len1 = Math.floor(bufferTime * rate);
  const len = len1 + Math.floor((bufferTime - 2 * fadeTime) * rate);

  const ramp = (up: boolean) => {
    const b = ac.createBuffer(1, len, rate);
    const p = b.getChannelData(0);
    for (let i = 0; i < len1; i++) p[i] = up ? (len1 - i) / len : i / len1;
    return b;
  };
  const fade = () => {
    const b = ac.createBuffer(1, len, rate);
    const p = b.getChannelData(0);
    const f = fadeTime * rate;
    for (let i = 0; i < len1; i++) p[i] = i < f ? Math.sqrt(i / f) : i >= len1 - f ? Math.sqrt(1 - (i - (len1 - f)) / f) : 1;
    return b;
  };
  const loop = (buffer: AudioBuffer) => {
    const s = ac.createBufferSource();
    s.buffer = buffer;
    s.loop = true;
    stops.push(() => s.stop());
    return s;
  };

  const output = ac.createGain();
  const shape = ramp(amount > 0);
  const mod1 = loop(shape);
  const mod2 = loop(shape);
  const modGain1 = ac.createGain();
  const modGain2 = ac.createGain();
  modGain1.gain.value = modGain2.gain.value = 0.5 * delayTime * Math.abs(amount);
  const delay1 = ac.createDelay(1);
  const delay2 = ac.createDelay(1);
  mod1.connect(modGain1).connect(delay1.delayTime);
  mod2.connect(modGain2).connect(delay2.delayTime);
  const fadeBuf = fade();
  const fade1 = loop(fadeBuf);
  const fade2 = loop(fadeBuf);
  const mix1 = ac.createGain();
  const mix2 = ac.createGain();
  mix1.gain.value = mix2.gain.value = 0;
  fade1.connect(mix1.gain);
  fade2.connect(mix2.gain);
  input.connect(delay1).connect(mix1).connect(output);
  input.connect(delay2).connect(mix2).connect(output);
  const t = ac.currentTime + 0.05;
  const t2 = t + bufferTime - fadeTime;
  mod1.start(t);
  mod2.start(t2);
  fade1.start(t);
  fade2.start(t2);
  return output;
}
