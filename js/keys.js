// The song's key (A minor, Eb major, ...), for the instruments' scale lock and chord pads (synth.js).
// Used by the web app on the song it has decoded and by bridge/key_worker.js on the rig's show file.
//
// How: 16384-sample frames (2.7 Hz apart at 44.1 kHz, enough to tell low notes apart), their spectrum
// between 55 Hz and 2 kHz folded onto the twelve pitch classes, each frame weighed by how loud it is and
// added up over the song. That profile is compared with the Krumhansl-Kessler key profiles turned to all
// 24 keys; the best match wins, and its lead over the runner-up is the confidence.
// Drums only blur it, so the callers leave the drum stems out.
(function () {
  'use strict';
  const SIZE = 16384, LO = 55, HI = 2000;
  const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function fft(re, im) {                           // in place, radix 2
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
        }
      }
    }
  }

  class Chroma {
    constructor(rate) {
      this.rate = rate;
      this.buf = new Float32Array(SIZE); this.fill = 0;
      this.re = new Float64Array(SIZE); this.im = new Float64Array(SIZE);
      this.win = new Float64Array(SIZE);
      for (let i = 0; i < SIZE; i++) this.win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE);
      this.pc = new Int8Array(SIZE / 2).fill(-1);
      for (let b = 1; b < SIZE / 2; b++) {
        const f = b * rate / SIZE;
        if (f >= LO && f <= HI) this.pc[b] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12;
      }
      this.sum = new Float64Array(12); this.frames = 0;
    }
    push(samples) {
      for (let i = 0; i < samples.length;) {
        const take = Math.min(samples.length - i, SIZE - this.fill);
        this.buf.set(samples.subarray(i, i + take), this.fill);
        this.fill += take; i += take;
        if (this.fill === SIZE) { this._frame(); this.fill = 0; }
      }
    }
    _frame() {
      let energy = 0;
      for (let i = 0; i < SIZE; i++) { const v = this.buf[i]; energy += v * v; this.re[i] = v * this.win[i]; this.im[i] = 0; }
      const rms = Math.sqrt(energy / SIZE);
      if (rms < 1e-4) return;                      // silence (-80 dB) has no key
      fft(this.re, this.im);
      const c = new Float64Array(12);
      // Square root: a held bass note should not outweigh everything above it.
      for (let b = 1; b < SIZE / 2; b++) if (this.pc[b] >= 0) c[this.pc[b]] += Math.sqrt(Math.hypot(this.re[b], this.im[b]));
      const total = c.reduce((a, b) => a + b, 0) || 1;
      const w = Math.min(1, rms / 0.05);
      for (let p = 0; p < 12; p++) this.sum[p] += w * c[p] / total;
      this.frames++;
    }
  }

  function correlate(chroma, profile, shift) {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += chroma[i] / 12; my += profile[i] / 12; }
    let sxy = 0, sxx = 0, syy = 0;
    for (let i = 0; i < 12; i++) {
      const x = chroma[(i + shift) % 12] - mx, y = profile[i] - my;
      sxy += x * y; sxx += x * x; syy += y * y;
    }
    return sxx > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  }
  // { root 0..11, minor 0/1, confidence 0..1 } or null when there was nothing to hear.
  function keyOf(chroma) {
    if (!chroma || !chroma.some((v) => v > 0)) return null;
    const all = [];
    for (let r = 0; r < 12; r++) {
      all.push({ root: r, minor: 0, score: correlate(chroma, MAJOR, r) });
      all.push({ root: r, minor: 1, score: correlate(chroma, MINOR, r) });
    }
    all.sort((a, b) => b.score - a.score);
    // A key and its relative (C major / A minor) share every note, so they are always close: the lead
    // over the next unrelated key says more.
    const best = all[0], rel = (k) => k.minor !== best.minor && (best.minor ? (best.root + 3) % 12 === k.root : (k.root + 3) % 12 === best.root);
    const next = all.slice(1).find((k) => !rel(k)) || all[1];
    return { root: best.root, minor: best.minor, confidence: Math.max(0, Math.min(1, (best.score - next.score) / 0.15)) };
  }

  const api = { Chroma, keyOf, fft, SIZE };
  if (typeof self !== 'undefined') self.SSKeys = api;      // the page, or the worker djmash.js
  if (typeof module !== 'undefined') module.exports = api;
})();
