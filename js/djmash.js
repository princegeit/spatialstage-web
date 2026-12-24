// Mashups for the DJ: some stems of one song (the guest) in place of the same stems of another (the base), on its
// beat and in its key. The result is read like any other song by djmix.js. One file for both rigs: the bridge's
// dj_worker.js requires it, the web app runs it as a worker (djweb.js), which also finds the kicks there.
//
//   const e = new Ear(rate);  e.push(src, from, n) ...;  e.done()   -> { rms, key }   of a whole song
//   mash({ base: { m, rms, key, rate, frames }, guest: { src, m, rms, key }, stems: ['vocals'], preview })
//      -> { audio: { vocals: [L, R] }, end, shift, bpm }     throws, in words for the user, if they do not fit
//   (src and m: a song as djmix reads it and what its measure() found; end: when the guest's groove is over, or null)
//
// Drums are played faster or slower like a record. Everything else is stretched without touching its pitch, by
// overlapping short pieces where the wave fits best (WSOLA), and moved by at most two semitones, to the same key,
// its relative or a neighbour on the circle of fifths.
(function () {
  'use strict';
  const worker = typeof window === 'undefined' && typeof importScripts === 'function';
  if (worker) importScripts('djmix.js');
  const node = typeof module !== 'undefined' && module.exports, root = typeof self !== 'undefined' ? self : globalThis;
  const M = node ? require('./djmix.js') : root.SSDJMix, K = node ? require('./keys.js') : root.SSKeys;
  const MAX_STRETCH = 0.12, STEADY_S = 0.03;

  // Listens to a song: how loud it is, and its key (drums left out, they only blur it).
  class Ear {
    constructor(rate) { this.chroma = K && new K.Chroma(rate); this.sum = 0; this.n = 0; this.stem = new Float64Array(6); }
    push(src, from, n) {
      const all = new Float32Array(n), x = new Float32Array(n), mono = new Float32Array(n);
      for (let ch = 0; ch < 12; ch++) {
        src.read(ch, from, n, x);
        let e = 0; for (let i = 0; i < n; i++) { all[i] += x[i]; e += x[i] * x[i]; }
        this.stem[ch >> 1] += e / 2;
        if (ch >> 1 !== 1) for (let i = 0; i < n; i++) mono[i] += x[i] / 2;
      }
      for (let i = 0; i < n; i++) this.sum += all[i] * all[i] / 4;
      this.n += n; this.chroma.push(mono);
    }
    done() { const n = Math.max(1, this.n); return { rms: Math.sqrt(this.sum / n), key: K.keyOf(this.chroma.sum), stems: [...this.stem].map((e) => Math.sqrt(e / n)) }; }
  }

  // One tempo through the whole song: { P, t0, edge, end } or null. The two ends were measured apart; if the beat
  // counted from one arrives at the other, the length between them gives the tempo far more exactly.
  function steady(m) {
    const a = m.bIn, b = m.bOut;
    if (!a) return null;
    const whole = Math.abs(60 / a.P - Math.round(60 / a.P)) < 1e-6;
    if (!b) return whole ? { P: a.P, edge: a.edge, end: m.dur } : null;
    const beats = (b.edge - a.edge) / a.P, n = Math.round(beats), off = Math.abs(beats - n) * a.P;
    if (n < 32 || Math.abs(a.P / b.P - 1) > 5e-4) return null;
    if (off > (whole ? STEADY_S : 0.2 * a.P)) return null;
    return { P: (b.edge - a.edge) / n, edge: a.edge, end: b.edge };
  }

  // What djscout.js wants to know of a song, small enough to keep: its beat at both ends, key, and the stems it has.
  function facts(m, ear) {
    const r = (v, k) => Math.round(v * k) / k, g = (b) => b && { P: r(b.P, 1e7), edge: r(b.edge, 1e3) }, s = steady(m);
    return { dur: r(m.dur, 100), in: g(m.bIn), out: g(m.bOut), steady: s && { P: r(s.P, 1e7) }, key: ear.key && { root: ear.key.root, minor: ear.key.minor, confidence: r(ear.key.confidence, 100) }, rms: r(ear.rms, 1e4), stems: ear.stems.map((x) => r(x / (ear.rms || 1), 100)) };
  }

  // Semitones to move key b by, to go with key a: the least that makes them the same, relative or a fifth apart.
  function shiftFor(a, b) {
    if (!a || !b || a.confidence < 0.1 || b.confidence < 0.1) return 0;
    const home = (k) => (k.root + (k.minor ? 3 : 0)) % 12, d = (home(a) - home(b) + 12) % 12;     // as major keys
    let best = { cost: 99, by: 0 };
    for (let by = -2; by <= 2; by++) {
      const left = ((d - by) % 12 + 12) % 12, cost = Math.abs(by) + (left === 0 ? 0 : left === 5 || left === 7 ? 0.8 : 9);
      if (cost < best.cost) best = { cost, by };
    }
    return best.by;
  }

  // Every k-th sample of x, k near 1 (cubic).
  function resample(x, k) {
    if (Math.abs(k - 1) < 1e-9) return x;
    const n = Math.max(0, Math.floor((x.length - 3) / k)), y = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * k, q = Math.floor(p), f = p - q, y0 = q ? x[q - 1] : 0, y1 = x[q], y2 = x[q + 1], y3 = x[q + 2];
      const c1 = 0.5 * (y2 - y0), c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2), c2 = y0 - y1 + c1 - c3;
      y[i] = ((c3 * f + c2) * f + c1) * f + y1;
    }
    return y;
  }

  // y(i) sounds like x around p0 + i * r, at x's own pitch.
  function stretch(X, p0, r, frames) {
    const out = X.map(() => new Float32Array(frames));
    if (Math.abs(r - 1) < 1e-7) {
      const s = Math.round(p0);
      X.forEach((x, c) => { const a = Math.max(0, -s), b = Math.min(frames, x.length - s); if (b > a) out[c].set(x.subarray(a + s, b + s), a); });
      return out;
    }
    const HOP = 1024, SEEK = 512, D = 8, len = X[0].length, mono = new Float32Array(len), low = new Float32Array(Math.ceil(len / D));
    for (let i = 0; i < len; i++) { mono[i] = X[0][i] + X[1][i]; low[(i / D) | 0] += mono[i]; }
    const win = new Float32Array(2 * HOP); for (let i = 0; i < 2 * HOP; i++) win[i] = 0.5 - 0.5 * Math.cos(Math.PI * i / HOP);
    // How well the wave from b on continues like the one from a on.
    const like = (x, a, b, n) => { if (a < 0 || b < 0 || a + n > x.length || b + n > x.length) return -1; let s = 0, e = 1e-9; for (let i = 0; i < n; i++) { s += x[a + i] * x[b + i]; e += x[b + i] * x[b + i]; } return s / Math.sqrt(e); };
    let last = null;
    for (let at = -HOP; at < frames; at += HOP) {
      const want = Math.round(p0 + at * r); let s = want;
      if (last !== null && want > -2 * HOP && want < len) {
        const on = last + HOP; let best = -1, near = 0;
        for (let d = -SEEK / D; d <= SEEK / D; d++) { const v = like(low, Math.round(on / D), Math.round(want / D) + d, HOP / D); if (v > best) { best = v; near = d * D; } }
        if (best > 1e-6) { let fine = -1; for (let d = near - D; d <= near + D; d++) { const v = like(mono, on, want + d, HOP); if (v > fine) { fine = v; s = want + d; } } }
      }
      for (let c = 0; c < X.length; c++) { const x = X[c], y = out[c]; for (let i = Math.max(0, -at, -s), e = Math.min(2 * HOP, frames - at, len - s); i < e; i++) y[at + i] += x[s + i] * win[i]; }
      last = s;
    }
    return out;
  }

  // { r, f }: source seconds of the guest for a second of the base; a bar of one may be half or two of the other's.
  function fit(B, G) {
    if (!B || !G) throw new Error((B ? 'the song the stems come from' : 'the song under it') + ' has no steady beat to line up');
    const turn = [1, 2, 0.5].map((f) => ({ f, r: G.P * f / B.P })).sort((a, b) => Math.abs(Math.log(a.r)) - Math.abs(Math.log(b.r)))[0];
    if (Math.abs(Math.log(turn.r)) > Math.log(1 + MAX_STRETCH)) throw new Error(`their tempi are too far apart (${Math.round(60 / B.P)} and ${Math.round(60 / G.P)} BPM)`);
    return turn;
  }

  function mash({ base, guest, stems, preview }) {
    const B = steady(base.m), G = steady(guest.m), { r } = fit(B, G), bar = 4 * B.P;
    const src = guest.src, audio = {}, idx = stems.map((s) => M.STEMS.indexOf(s)).filter((i) => i >= 0);
    // How loud the wanted stems are, bar by bar of the base, from the bar the guest's kick comes in on.
    const barG = bar * r * src.rate, first = -Math.floor(G.edge * src.rate / barG), bars = Math.floor((src.frames - G.edge * src.rate) / barG) - first, loud = new Float32Array(Math.max(0, bars)), x = new Float32Array(Math.ceil(barG));
    const each = idx.map(() => 0);
    for (let b = 0; b < bars; b++) idx.forEach((s, j) => { for (const c of [0, 1]) { src.read(2 * s + c, Math.round(G.edge * src.rate + (b + first) * barG), x.length, x); let e = 0; for (let i = 0; i < x.length; i += 2) e += x[i] * x[i]; e /= x.length; loud[b] += e; each[j] += e / bars; } });
    const top = [...loud].sort((p, q) => q - p)[Math.floor(bars * 0.05)] || 0;
    idx.forEach((s, j) => { if (Math.sqrt(each[j]) < 0.03 * guest.rms) throw new Error('there is no ' + M.STEMS[s] + ' to take from that song'); });
    // A groove starts with the base's kick, bar one on bar one. Voices and melodies: the 8 bars they first come in
    // on start 8 bars after it, so the beat is heard first (at once in a preview).
    const groove = idx.includes(1) || idx.includes(2);
    let move = 0;
    if (!groove) { let f = 0; while (f < bars - 1 && !(loud[f] > top * 0.05 && loud[f + 1] > top * 0.05)) f++; move = (preview ? 0 : 8) - Math.floor((f + first + 2) / 8) * 8; }    // up to two bars early is a pick-up
    const zero = B.edge + move * bar;              // base time at which the guest is at its edge
    const shift = idx.some((s) => s !== 1) ? shiftFor(base.key, guest.key) : 0;
    const loudness = Math.max(0.5, Math.min(2, base.rms / (guest.rms || 1)));
    idx.forEach((s) => {
      const q = s === 1 ? r : Math.pow(2, shift / 12), k = q * src.rate / base.rate;
      const X = [0, 1].map((c) => { const a = new Float32Array(src.frames); src.read(2 * s + c, 0, src.frames, a); return resample(a, k); });
      const p0 = (G.edge - zero * r) * src.rate / k, y = stretch(X, p0, r / q, base.frames);
      let peak = 0; for (const a of y) for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > peak) peak = v; }
      const g = Math.min(loudness, 0.98 / (peak || 1)); for (const a of y) for (let i = 0; i < a.length; i++) a[i] *= g;
      audio[M.STEMS[s]] = y;
    });
    return { audio, end: groove ? zero + (G.end - G.edge) / r : null, shift, bpm: 60 / B.P };
  }

  // The base as it is measured once its groove may be the guest's: over on the last whole bar the guest has.
  function shorten(m, end) {
    if (end === null || !m.bOut || end >= m.bOut.edge) return m;
    const bar = 4 * m.bOut.P, edge = m.bOut.edge - Math.ceil((m.bOut.edge - end) / bar - 0.01) * bar;
    return Object.assign({}, m, { bOut: Object.assign({}, m.bOut, { edge }), drumsOut: edge, dur: Math.min(m.dur, edge + 1) });
  }

  const api = { MAX_STRETCH, facts, Ear, mash, fit, shorten, steady, shiftFor, stretch, resample };
  if (node) module.exports = api;
  else if (!worker) root.SSDJMash = api;
  else root.onmessage = ({ data: d }) => {
    if (d.op === 'measure') {                      // from the drums' two ends
      const read = (ch, from, n, out) => { const late = from >= d.end && d.end > 0, x = (late ? d.tail : d.head)[ch - 2], a = from - (late ? d.end : 0); for (let i = 0; i < n; i++) out[i] = x[a + i] || 0; };
      root.postMessage({ ok: M.measure({ rate: d.rate, frames: d.frames, read }, {}) });
    } else if (d.op === 'mash') {
      try {
        const { st, rate, frames, m, rms, key } = d.guest;
        const src = { rate, frames, read(ch, from, n, out) { out.fill(0, 0, n); const s = st[ch >> 1]; if (!s) return; const x = s[ch & 1], a = Math.max(0, from), b = Math.min(x.length, from + n); if (b > a) out.set(x.subarray(a, b), a - from); } };
        const r = mash({ base: d.base, guest: { src, m, rms, key }, stems: d.stems, preview: d.preview });
        root.postMessage({ ok: r }, Object.values(r.audio).flat().map((a) => a.buffer));
      } catch (e) { root.postMessage({ no: e.message }); }
    }
  };
})();
