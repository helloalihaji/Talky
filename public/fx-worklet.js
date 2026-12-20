// Talky's voice-effect worklet: clean pitch shifting. Two read heads sweep a short delay line and cross-fade with a
// smooth window (the granular "delay-line" shifter, done per sample so it stays smooth).
class PitchShift extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4 }];
  }
  constructor() {
    super();
    this.N = 32768;
    this.buf = new Float32Array(this.N);
    this.w = 0;
    this.W = 2048; // window (~46 ms at 44.1 kHz)
    this.p = 0;
  }
  read(pos) {
    const N = this.N;
    pos = ((pos % N) + N) % N;
    const i = Math.floor(pos);
    const f = pos - i;
    return this.buf[i] * (1 - f) + this.buf[(i + 1) % N] * f;
  }
  process(inputs, outputs, params) {
    const input = inputs[0][0];
    const out = outputs[0];
    if (!input) return true;
    const r = params.ratio[0];
    const W = this.W;
    for (let n = 0; n < input.length; n++) {
      this.buf[this.w] = input[n];
      this.p += 1 - r;
      if (this.p < 0) this.p += W;
      if (this.p >= W) this.p -= W;
      const d1 = this.p;
      const d2 = (this.p + W / 2) % W;
      const g1 = Math.sin((Math.PI * d1) / W) ** 2;
      const g2 = Math.sin((Math.PI * d2) / W) ** 2;
      const v = this.read(this.w - d1 - 1) * g1 + this.read(this.w - d2 - 1) * g2;
      for (const ch of out) ch[n] = v;
      this.w = (this.w + 1) % this.N;
    }
    return true;
  }
}
registerProcessor('pitch-shift', PitchShift);
