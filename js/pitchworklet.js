// Key lock for the web app's tempo knob: the song's sources run faster or slower (playbackRate = tempo, which moves the pitch
// with it) and this puts the pitch back, by reading what comes in at 1/tempo from a short delay. The delay grows or shrinks
// as it goes; before it runs out, the reading jumps to the place that goes on best from here and one crosses over into the
// other. One place for every stem, so they stay in phase with each other (as the rig's pd/externals/sstream~.c does).
// Inputs and outputs: one stereo pair a stem. Parameter `pitch`: how fast it reads, 1 = as it comes in.
(function (root) {
  const RING = 1 << 14, MASK = RING - 1;      // samples held
  const MIN_D = 384, MAX_D = 2400;            // how far behind it reads (about 9..54 ms)
  const JUMP = 1200, SEEK = 480, XF = 768;    // a jump, how far around it the best place is looked for, the crossover

  class Shifter {
    constructor(pairs) {
      this.pairs = pairs;
      this.ring = Array.from({ length: pairs * 2 }, () => new Float32Array(RING));
      this.mono = new Float32Array(RING);
      this.w = 0;                      // written so far
      this.r = -MIN_D * 2;             // read position (fractional), and that of the place being left
      this.old = 0; this.x = XF;       // x: how far into the crossover (XF: none)
    }
    // how well what is at b goes on where a would
    alike(a, b, step, len) {
      const m = this.mono; let s = 0, e = 1e-9;
      for (let i = 0; i < len; i += step) { const v = m[(b + i) & MASK]; s += m[(a + i) & MASK] * v; e += v * v; }
      return s / Math.sqrt(e);
    }
    jump(by) {
      const here = Math.floor(this.r), frac = this.r - here, aim = here + by;
      // (only places whose whole crossover has been written already)
      // (what would come from here is compared as far as it has been written)
      const top = this.w - XF - 1, lo = aim - SEEK, hi = Math.min(aim + SEEK, top), len = Math.min(XF, this.w - here - 1);
      let best = Math.min(aim, hi), most = -Infinity;
      for (let d = lo; d <= hi; d += 4) { const v = this.alike(here, d, 4, len); if (v > most) { most = v; best = d; } }
      const near = best; most = -Infinity;
      for (let d = near - 3; d <= Math.min(near + 3, hi); d++) { const v = this.alike(here, d, 1, len); if (v > most) { most = v; best = d; } }
      this.old = this.r; this.r = best + frac; this.x = 0;
    }
    // ins, outs: [pair][channel] Float32Array of one block; a pair with nothing connected is silence.
    process(ins, outs, pitch) {
      const n = outs[0][0].length;
      for (let p = 0; p < this.pairs; p++) {
        const x = ins[p] || [];
        for (let c = 0; c < 2; c++) {
          const src = x[c] || x[0], ring = this.ring[p * 2 + c];
          for (let i = 0; i < n; i++) ring[(this.w + i) & MASK] = src ? src[i] : 0;
        }
      }
      for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < this.ring.length; k++) s += this.ring[k][(this.w + i) & MASK]; this.mono[(this.w + i) & MASK] = s; }
      this.w += n;
      for (let i = 0; i < n; i++) {
        const left = this.w - n + i - this.r;      // how far behind what has just come in
        if (this.x >= XF) { if (left > MAX_D) this.jump(JUMP); else if (left < MIN_D) this.jump(-JUMP); }
        const g = this.x >= XF ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * this.x / XF);
        const a = Math.floor(this.r), af = this.r - a, b = Math.floor(this.old), bf = this.old - b;
        for (let k = 0; k < this.ring.length; k++) {
          const ring = this.ring[k], out = outs[k >> 1][k & 1];
          let v = ring[a & MASK] + (ring[(a + 1) & MASK] - ring[a & MASK]) * af;
          if (g < 1) { const u = ring[b & MASK] + (ring[(b + 1) & MASK] - ring[b & MASK]) * bf; v = u + (v - u) * g; }
          out[i] = v;
        }
        this.r += pitch;
        if (this.x < XF) { this.x++; this.old += pitch; }
      }
    }
  }

  if (typeof registerProcessor === 'function') {
    registerProcessor('ss-pitch', class extends AudioWorkletProcessor {
      static get parameterDescriptors() { return [{ name: 'pitch', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' }]; }
      constructor(options) { super(); this.shifter = new Shifter(options.numberOfOutputs || 1); this.on = true; this.port.onmessage = (e) => { if (e.data === 'end') this.on = false; }; }
      process(inputs, outputs, params) { this.shifter.process(inputs, outputs, params.pitch[0]); return this.on; }
    });
  } else if (typeof module !== 'undefined') module.exports = { Shifter };
})(this);
