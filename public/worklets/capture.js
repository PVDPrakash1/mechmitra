// Mic capture: downsample to 16 kHz mono PCM16, optionally mix in synthetic
// workshop noise (for the acoustic-resilience demo), and report mic level.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.acc = 0;
    this.sum = 0;
    this.count = 0;
    this.out = new Int16Array(640); // 40 ms @ 16 kHz
    this.outIdx = 0;
    this.noiseGain = 0;
    this.brown = 0;
    this.t = 0;
    this.clank = { amp: 0, freq: 0, phase: 0 };
    this.nextClank = sampleRate * 1.5;
    this.levelAcc = 0; this.levelN = 0;
    this.port.onmessage = (e) => { if (e.data.noiseGain !== undefined) this.noiseGain = e.data.noiseGain; };
  }

  noise() {
    // Brown noise (compressor/road rumble) + 100 Hz hum + random metallic clanks.
    const white = Math.random() * 2 - 1;
    this.brown = (this.brown + 0.02 * white) / 1.02;
    this.t += 1;
    const hum = Math.sin((2 * Math.PI * 100 * this.t) / sampleRate) * 0.25;
    if (--this.nextClank <= 0) {
      this.clank = { amp: 0.9, freq: 1800 + Math.random() * 2600, phase: 0 };
      this.nextClank = sampleRate * (0.6 + Math.random() * 2.2);
    }
    let c = 0;
    if (this.clank.amp > 0.001) {
      this.clank.phase += (2 * Math.PI * this.clank.freq) / sampleRate;
      c = Math.sin(this.clank.phase) * this.clank.amp * (0.6 + 0.4 * Math.random());
      this.clank.amp *= 0.9993;
    }
    return this.brown * 3.5 + hum + c + white * 0.08;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const clean = ch[i];
      this.levelAcc += clean * clean; this.levelN++;
      let s = clean + (this.noiseGain > 0 ? this.noise() * this.noiseGain : 0);
      // box-filter downsample
      this.sum += s; this.count++; this.acc += 1;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        let v = this.sum / this.count;
        this.sum = 0; this.count = 0;
        v = Math.max(-1, Math.min(1, v));
        this.out[this.outIdx++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.outIdx === this.out.length) {
          const rms = Math.sqrt(this.levelAcc / this.levelN);
          this.levelAcc = 0; this.levelN = 0;
          this.port.postMessage({ pcm: this.out.buffer.slice(0), rms });
          this.outIdx = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('capture-processor', CaptureProcessor);
