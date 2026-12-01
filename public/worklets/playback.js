// Gapless 24 kHz playback queue. 'clear' flushes instantly (barge-in / interruption).
class PlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.cur = null;
    this.pos = 0;
    this.playing = false;
    this.port.onmessage = (e) => {
      if (e.data === 'clear') { this.queue = []; this.cur = null; this.pos = 0; return; }
      this.queue.push(new Float32Array(e.data));
    };
  }
  process(_in, outputs) {
    const out = outputs[0][0];
    let level = 0;
    for (let i = 0; i < out.length; i++) {
      if (!this.cur || this.pos >= this.cur.length) {
        this.cur = this.queue.shift() || null; this.pos = 0;
      }
      const v = this.cur ? this.cur[this.pos++] : 0;
      out[i] = v; level += v * v;
    }
    const nowPlaying = !!this.cur || this.queue.length > 0;
    if (nowPlaying !== this.playing) {
      this.playing = nowPlaying;
      this.port.postMessage({ playing: nowPlaying });
    }
    if (nowPlaying && currentFrame % 2048 < 128) this.port.postMessage({ level: Math.sqrt(level / out.length) });
    return true;
  }
}
registerProcessor('playback-processor', PlaybackProcessor);
