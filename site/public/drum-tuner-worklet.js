// Audio worklet for the drum tuner page. It waits for a strike, skips the
// first few milliseconds, then keeps one short window of samples (about a
// third of a second) and posts that window to the page, which finds the
// pitch and then lets the window go. Nothing is stored, recorded, or sent.
// The level formula and onset rule match createOnsetDetector in
// src/lib/drumPractice.js. Timing options arrive from drumTuner.js.
class DrumTunerCapture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.skip = Math.round((o.skipSeconds || 0.03) * sampleRate);
    this.window = Math.round((o.windowSeconds || 0.34) * sampleRate);
    this.refractory = Math.round((o.refractorySeconds || 0.6) * sampleRate);
    this.minLevel = o.minLevel || 0.006;
    this.ratio = o.ratio || 4;
    this.floor = this.minLevel / 2;
    this.prevLevel = 0;
    this.prev = 0;
    this.quietUntil = 0;
    this.capture = null;
    this.levelCount = 0;
    this.levelMax = 0;
    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (Number.isFinite(data.ratio) && data.ratio > 1) this.ratio = data.ratio;
    };
  }

  process(inputs) {
    const block = inputs[0] && inputs[0][0];
    if (!block || !block.length) return true;

    let sum = 0;
    let last = this.prev;
    let peak = 0;
    for (let i = 0; i < block.length; i += 1) {
      const d = block[i] - last;
      sum += d * d;
      last = block[i];
      const a = Math.abs(block[i]);
      if (a > peak) peak = a;
    }
    this.prev = last;
    const level = Math.sqrt(sum / block.length);

    if (this.capture) {
      const c = this.capture;
      for (let i = 0; i < block.length && c.filled < this.window; i += 1) {
        if (c.skip > 0) {
          c.skip -= 1;
        } else {
          c.buf[c.filled] = block[i];
          c.filled += 1;
        }
      }
      if (c.filled >= this.window) {
        this.port.postMessage({ type: 'tap', samples: c.buf, sampleRate }, [c.buf.buffer]);
        this.capture = null;
        this.quietUntil = currentFrame + this.refractory;
      }
    } else {
      const trigger = Math.max(this.minLevel, this.floor * this.ratio);
      if (currentFrame >= this.quietUntil && level > trigger && level > this.prevLevel * 1.4 + 1e-9) {
        // The strike began somewhere in this block. Count its samples toward the skip.
        this.capture = { skip: this.skip, filled: 0, buf: new Float32Array(this.window) };
      } else if (level <= trigger) {
        this.floor += (level - this.floor) * 0.02;
      }
    }
    this.prevLevel = level;

    this.levelMax = Math.max(this.levelMax, peak);
    this.levelCount += block.length;
    if (this.levelCount >= 2048) {
      this.port.postMessage({ type: 'level', value: this.levelMax });
      this.levelCount = 0;
      this.levelMax = 0;
    }
    return true;
  }
}

registerProcessor('drum-tuner-capture', DrumTunerCapture);
