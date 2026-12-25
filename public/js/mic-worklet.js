// Mic -> 16 kHz mono 16-bit PCM in 40 ms chunks. Resamples when the browser will not run the mic at 16 kHz.
class MicWorklet extends AudioWorkletProcessor {
  constructor() { super(); this.step = sampleRate / 16000; this.pos = 0; this.prev = 0; this.out = new Int16Array(640); this.n = 0; }
  process(inputs) {
    const x = inputs[0]?.[0]; if (!x) return true;
    let p = this.pos;
    while (p < x.length) {
      const i = Math.floor(p), f = p - i, a = i === 0 ? this.prev : x[i - 1], s = Math.max(-1, Math.min(1, a + (x[i] - a) * f));
      this.out[this.n++] = s < 0 ? s * 32768 : s * 32767;
      if (this.n === 640) { this.port.postMessage(this.out.buffer, [this.out.buffer]); this.out = new Int16Array(640); this.n = 0; }
      p += this.step;
    }
    this.pos = p - x.length; this.prev = x[x.length - 1];
    return true;
  }
}
registerProcessor('mic-worklet', MicWorklet);
