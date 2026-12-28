// Mashups for the DJ: some stems of one song (the guest) in place of the same stems of another (the base), on its
// beat and in its key. The result is read like any other song by djmix.js. One file for both rigs: the bridge's
// dj_worker.js requires it, the web app runs it as a worker (djweb.js), which also finds the kicks there.
//
//   const e = new Ear(rate);  e.push(src, from, n) ...;  e.done()   -> { rms, key }   of a whole song
//   mash({ base: { m, rms, key, rate, frames }, guest: { src, m, rms, key }, stems: ['vocals'], preview })
//      -> { audio: { vocals: [L, R] }, end, shift, bpm }     throws, in words for the user, if they do not fit
//   (src and m: a song as djmix reads it and what its measure() found; end: when the guest's groove is over, or null)
//
// For the slots (session.js), where stems of other songs play along with a song that stays as it is:
//   look(src, m)   -> { info, wave }: all there is to know of a song in one pass. info (JSON): facts, m, rms, key, frames,
//                     rate, beat { P, edge } (a beat that is not steady is followed: then also at: [when each bar starts]),
//                     n bars, loud [stem][bar]. wave: WAVE_RATE x 3 bytes a second (low, mid, high)
//   audible(facts, stems, strict)   -> those of these stems it has, or else its loudest; strict: throws instead
//   place(base, guest, stems, { avoid, from, soon, at, by, speed })   -> { move, cells, tune, score, parts } (djmatch.js match): infos in; soon: from bar `from` on, as somebody
//                     asked for it, rather than where it goes best; the bar of the base the guest's first bar goes
//                     on, and the bars it is heard in ('0110..', one character a bar)
//   span(bars, sounds, f, move)   -> { first, last, on }: from which bar of the base to which there is something of it, and in which, from `first` on. bars: of the base;
//                     sounds: djmatch.js; f: how many of the guest's bars one of the base's takes
//   layer({ base, guest: { src, info }, stems, move, tune, speed, ms, whole })   -> { audio: [L, R], shift, change, loose, zero }: as long as the base.
//                     Any two songs go together here, however far apart their tempi are (loose: a beat had to be followed). move: any fourth of a bar, ms later;
//                     speed: 0.5 or 2: half or twice as fast as it would go best. whole: for any place, if the base's beat is steady: all of the guest from its
//                     first sample on, as long as that is, with its first bar at the second `zero`. At a place of the base it lies then later() seconds later
//   place, layer and what a worker makes ('layer') take a place as it is, or find one: placed()
//
// Drums are played faster or slower like a record. Everything else is stretched without touching its pitch, by
// overlapping short pieces where the wave fits best (WSOLA), and moved by at most two semitones, to the same key,
// its relative or a neighbour on the circle of fifths.
(function () {
  'use strict';
  const worker = typeof window === 'undefined' && typeof importScripts === 'function';
  if (worker) importScripts('djmix.js', 'keys.js', 'djmatch.js');
  const node = typeof module !== 'undefined' && module.exports, root = typeof self !== 'undefined' ? self : globalThis;
  const M = node ? require('./djmix.js') : root.SSDJMix, K = node ? require('./keys.js') : root.SSKeys, T = node ? require('./djmatch.js') : root.SSDJMatch;
  const MAX_STRETCH = 0.12, { steady } = M;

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

  // What was found of a song before one tempo was looked for through all of it (djmix.js whole), if its beat was only followed then: it is to be found anew.
  const TRIED = 2, stale = (f) => !!f && !f.steady && f.tried !== TRIED;

  // What djscout.js wants to know of a song, small enough to keep: its beat at both ends, key, and the stems it has.
  function facts(m, ear) {
    const r = (v, k) => Math.round(v * k) / k, g = (b) => b && { P: r(b.P, 1e7), edge: r(b.edge, 1e3) }, s = steady(m);
    return { dur: r(m.dur, 100), in: g(m.bIn), out: g(m.bOut), steady: s && { P: r(s.P, 1e7) }, key: ear.key && { root: ear.key.root, minor: ear.key.minor, confidence: r(ear.key.confidence, 100) }, rms: r(ear.rms, 1e4), stems: ear.stems.map((x) => r(x / (ear.rms || 1), 100)), ...(s ? {} : { tried: TRIED }) };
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
  // map: where in x is y(i), instead, for a tempo that changes.
  function stretch(X, p0, r, frames, map) {
    const out = X.map(() => new Float32Array(frames));
    if (!map && Math.abs(r - 1) < 1e-7) {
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
      const want = Math.round(map ? map(at) : p0 + at * r); let s = want;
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

  /* ---- for the Decks ---- */

  const WAVE_RATE = 150, PHRASE = 8;

  // Bars of a song, steady ({ P, edge }) or followed (at: when each starts): when bar b (any number) is, and back.
  function barTime(B, b) {
    if (!B.at) return B.edge + b * 4 * B.P;
    const a = B.at, n = a.length - 1, i = Math.max(0, Math.min(n - 1, Math.floor(b)));
    return b < 0 ? a[0] + b * 4 * B.P : b > n ? a[n] + (b - n) * 4 * B.P : a[i] + (b - i) * (a[i + 1] - a[i]);
  }
  function barOf(B, t) {
    if (!B.at) return (t - B.edge) / (4 * B.P);
    const a = B.at, n = a.length - 1; if (t < a[0]) return (t - a[0]) / (4 * B.P); if (t >= a[n]) return n + (t - a[n]) / (4 * B.P);
    let lo = 0, hi = n; while (hi - lo > 1) { const q = (lo + hi) >> 1; if (a[q] <= t) lo = q; else hi = q; }
    return lo + (t - a[lo]) / (a[lo + 1] - a[lo]);
  }

  // A beat for a song that has no steady one: where its sounds start (all stems, the drums most), the tempo they
  // repeat at, and then the row of beats through the whole song that meets most of them while hardly changing pace.
  // Something always comes out, if need be 120 to the minute.
  // tempo: only { P } is wanted. src.one: all of the song is in channel 2.
  const FPS = 200;
  function follow(src, m, tempo) {
    const T = Math.floor(src.frames / (src.rate / FPS)); if (T < 8 * FPS) return { P: 0.5, edge: 0, at: Array.from({ length: Math.max(2, Math.ceil(T / FPS / 2) + 1) }, (_, i) => i * 2) };
    return beatsOf(bands(src, T), (m && m.kicks) || M.attacks(src, 0, src.frames / src.rate), src.frames / src.rate, m, tempo);
  }
  // How loud three bands of it are, FPS times a second.
  function bands(src, T) {
    const N = 1 << 15, { rate, frames } = src, hop = rate / FPS, E = [0, 1, 2].map(() => new Float32Array(T + 1)), mix = new Float32Array(N), x = new Float32Array(N), k1 = 1 - Math.exp(-2 * Math.PI * 150 / rate), k2 = 1 - Math.exp(-2 * Math.PI * 2500 / rate); let a = 0, b = 0;
    for (let at = 0; at < frames; at += N) {
      const n = Math.min(N, frames - at); mix.fill(0);
      for (let ch = src.one ? 2 : 0; ch < (src.one ? 3 : 12); ch++) { src.read(ch, at, n, x); const g = ch >> 1 === 1 ? 1 : 0.5; for (let i = 0; i < n; i++) mix[i] += g * x[i]; }
      const [E0, E1, E2] = E; for (let i = 0; i < n; i++) { a += k1 * (mix[i] - a); b += k2 * (mix[i] - b); const j = Math.floor((at + i) / hop), lo = a, mi = b - a, hi = mix[i] - b; E0[j] += lo * lo; E1[j] += mi * mi; E2[j] += hi * hi; }
    }
    return E;
  }
  function beatsOf(E, kicks, dur, m, tempo) {
    const T = E[0].length - 1, none = { P: 0.5, edge: 0, at: null };
    // How much louder each band gets within 15 ms, on a scale of loudness; beside what is usual around there.
    const on = new Float32Array(T), low = new Float32Array(T);
    E.forEach((e, q) => { let mean = 0; for (const v of e) mean += v; const eps = mean / T * 0.01 + 1e-12; for (let i = 3; i < T; i++) { const d = Math.log((e[i] + e[i - 1] + eps) / (e[i - 2] + e[i - 3] + eps)); if (d > 0) { on[i] += q ? d : 2 * d; if (!q) low[i] = Math.min(d, 4) * Math.sqrt(e[i] + e[i - 1]); } } });
    let sum = 0; for (const v of on) sum += v; if (!(sum > 0)) return { P: 0.5, edge: 0, at: Array.from({ length: Math.ceil(T / FPS / 2) + 1 }, (_, i) => i * 2) };
    { const w = FPS * 2, pre = new Float64Array(T + 1); for (let i = 0; i < T; i++) pre[i + 1] = pre[i] + on[i]; for (let i = 0; i < T; i++) { const lo = Math.max(0, i - w), hi = Math.min(T, i + w); on[i] = Math.min(6, on[i] / ((pre[hi] - pre[lo]) / (hi - lo) + 0.1 * sum / T)); } }
    if (kicks.at.length) { const usual = [...kicks.by].sort((p, q) => p - q)[kicks.by.length >> 1]; let last = -99; kicks.at.forEach((ms, j) => { const i = Math.round(ms * FPS / 1000); if (i < T && ms - last > 60) { on[i] += 4 * Math.min(1, kicks.by[j] / usual); last = ms; } }); }
    // The tempo: 70 to 185, rather in the middle.
    const known = m && (m.bIn || m.bOut), ac = (l) => { let v = 0; for (let i = l; i < T; i++) v += on[i] * on[i - l]; return v / (T - l); }, flat = (sum = 0, on.forEach((v) => { sum += v; }), (sum / T) ** 2), got = new Map(), AC = (l) => { if (!got.has(l)) got.set(l, ac(l) - flat); return got.get(l); };
    let P = 0, top = -Infinity;
    if (known) P = known.P * FPS; else for (let l = Math.round(60 / 185 * FPS); l <= 60 / 70 * FPS; l++) { const v = (AC(l) + 0.6 * AC(2 * l) + 0.4 * AC(4 * l)) * Math.exp(-0.5 * (Math.log2(l / FPS / 0.5) / 0.7) ** 2); if (v > top) { top = v; P = l; } }
    // Finer, from many beats on.
    if (!known) { let best = -Infinity, f = P; for (let q = P - 1; q <= P + 1; q += 0.05) { const v = AC(Math.round(8 * q)) + AC(Math.round(16 * q)); if (v > best) { best = v; f = q; } } P = f; }
    if (tempo) return { P: P / FPS };
    // The best row of beats that ends at each moment.
    const S = new Float32Array(T), from = new Int32Array(T).fill(-1), l0 = Math.round(P * 0.7), l1 = Math.round(P * 1.4), cost = new Float32Array(l1 + 1); for (let l = l0; l <= l1; l++) cost[l] = 300 * Math.log(l / P) ** 2;
    const sm = new Float32Array(T); for (let i = 2; i < T - 2; i++) sm[i] = (on[i - 2] + 2 * on[i - 1] + 3 * on[i] + 2 * on[i + 1] + on[i + 2]) / 9;
    for (let i = 0; i < T; i++) { let best = 0, w = -1; for (let l = l0; l <= l1 && l <= i; l++) { const v = S[i - l] - cost[l]; if (v > best) { best = v; w = i - l; } } S[i] = sm[i] + best; from[i] = w; }
    let end = T - 1; for (let i = Math.max(0, T - l1); i < T; i++) if (S[i] > S[end]) end = i;
    let beats = []; for (let i = end; i >= 0; i = from[i]) beats.push(i); beats.reverse(); if (beats.length < 9) return Object.assign(none, { at: Array.from({ length: Math.ceil(T / FPS / 2) + 1 }, (_, i) => i * 2) });
    // Each beat as its neighbours say: a player is not 5 ms early here and late there.
    const W = 5; beats = beats.map((_, i) => { let w = 0, sx = 0, sy = 0, xx = 0, xy = 0; for (let j = Math.max(0, i - W); j <= Math.min(beats.length - 1, i + W); j++) { const g = W + 1 - Math.abs(j - i), X = j - i, Y = beats[j]; w += g; sx += g * X; sy += g * Y; xx += g * X * X; xy += g * X * Y; } return (sy * xx - sx * xy) / (w * xx - sx * sx) / FPS; });
    const steps = beats.slice(1).map((t, i) => t - beats[i]).sort((p, q) => p - q), pace = steps[steps.length >> 1];
    while (beats[0] - pace > 0) beats.unshift(beats[0] - pace);
    while (beats[beats.length - 1] + pace < dur) beats.push(beats[beats.length - 1] + pace);
    // The row may have settled between the kicks, on the hats: it belongs where most of the low end starts within a beat.
    // Kicks out of the drums if there are any, else whatever is low.
    const K1 = (m && m.kicks) || kicks.at.length > beats.length / 8 ? kicks : { at: [], by: [] }; if (!K1.at.length) for (let i = 0; i < T; i++) if (low[i]) { K1.at.push(i * 1000 / FPS); K1.by.push(low[i]); }
    { const Q = 48, h = new Float64Array(Q), u = []; let j = 0; K1.at.forEach((ms, i) => { const t = ms / 1000; while (j < beats.length - 2 && beats[j + 1] <= t) j++; const q = (t - beats[j]) / (beats[j + 1] - beats[j]); if (q >= 0 && q < 1) { h[Math.floor(q * Q)] += K1.by[i]; u.push([q, K1.by[i]]); } });
      const v = Array.from(h, (_, i) => h[(i + Q - 1) % Q] + h[i] + h[(i + 1) % Q]), w = v.indexOf(Math.max(...v)), here = Math.max(v[Q - 1], v[0], v[1]); if (v[w] > 1.2 * here || w <= 3 || w >= Q - 4) { let a = 0, b = 0; for (const [q, g] of u) { let d = q - (w + 0.5) / Q; d -= Math.round(d); if (Math.abs(d) < 1.5 / Q) { a += g * d; b += g; } } let by = (w + 0.5) / Q + (b ? a / b : 0); by -= Math.round(by); beats = beats.map((t, i) => t + by * ((beats[i + 1] || t + pace) - t)); } }
    beats = tighten(beats, M.kicksOf(K1));
    // Bar one: where the kick is known to come in, or else the beats the low end is strongest on.
    let phase = 0; const edge = m && ((m.bIn && m.bIn.edge) || (m.bOut && m.bOut.edge));
    if (edge) { let i = 0; beats.forEach((t, j) => { if (Math.abs(t - edge) < Math.abs(beats[i] - edge)) i = j; }); phase = i % 4; }
    else { const by = [0, 0, 0, 0]; beats.forEach((t, j) => { const i = Math.round(t * FPS); let v = 0; for (let q = Math.max(0, i - 4); q <= Math.min(T - 1, i + 4); q++) v = Math.max(v, low[q]); by[j % 4] += Math.min(v, 3); }); phase = by.indexOf(Math.max(...by)); }
    const at = []; for (let i = phase; i < beats.length; i += 4) at.push(Math.round(beats[i] * 1e4) / 1e4); if (at.length < 2) at.push(at[0] + 4 * pace);
    return { P: pace, edge: at[0], at };
  }

  // Beats that were followed go a few hundredths of a second to and fro. Where the kicks keep a tempo for some bars they say it exactly: through those of 32 beats at a time,
  // as far as most of them lie at one place near the beats, goes a line; and every beat goes to where the lines around it are.
  function tighten(beats, K) {
    const n = beats.length, W = 16, to = new Float64Array(n), w = new Float64Array(n), { t } = K; let i = 0;
    for (let c = W; c - W < n - 9; c += W / 2) {
      const a = c - W, b = Math.min(n - 1, c + W), mid = (a + b) >> 1, pace = (beats[b] - beats[a]) / (b - a); while (i < t.length && t[i] < beats[a] - 0.06) i++; let e = i; while (e < t.length && t[e] < beats[b] + 0.06) e++; if (e - i < 10) continue;
      let best = { v: 0 }; for (let P = pace * 0.985; P <= pace * 1.015; P *= 1.0004) { const q = M.spot(K, i, e, P, 0.01, beats[mid], 0.07); if (q.v > best.v) best = Object.assign(q, { P }); } if (best.v < 0.5) continue;
      let l = best; for (const near of [0.014, 0.01]) l = (l && M.line(K, i, e, l.P, l.at, near)) || null; if (!l || Math.abs(l.P / pace - 1) > 0.02) continue;
      const k = Math.round((beats[mid] - l.at) / l.P); for (let j = a; j <= b; j++) { const g = best.v * (W + 1 - Math.min(W, Math.abs(j - c))); to[j] += g * (l.at + (k + j - mid) * l.P); w[j] += g; }
    }
    // Where there is no such line, it stays as it was, beside its neighbours.
    const by = new Float64Array(n); let last = -1; for (let j = 0; j < n; j++) if (w[j]) { by[j] = to[j] / w[j] - beats[j]; for (let q = last + 1; q < j; q++) by[q] = last < 0 ? by[j] : by[last] + (by[j] - by[last]) * (q - last) / (j - last); last = j; } if (last >= 0) for (let j = last + 1; j < n; j++) by[j] = by[last];
    const out = beats.map((x, j) => x + by[j]); return out.every((x, j) => !j || x - out[j - 1] > 0.1) ? out : beats;
  }

  function waveOf(read, frames, rate) {
    const out = new Uint8Array(Math.ceil(frames / rate * WAVE_RATE) * 3), step = rate / WAVE_RATE, N = 1 << 16, k1 = 1 - Math.exp(-2 * Math.PI * 180 / rate), k2 = 1 - Math.exp(-2 * Math.PI * 2200 / rate);
    let low = 0, mid = 0;
    const push = (x, from, n) => {
      let a = low, b = mid;                                    // (in the loop: much quicker than those outside)
      for (let i = 0; i < n;) {
        const k = Math.floor((from + i) / step), j = 3 * k, end = Math.min(n, Math.max(i + 1, Math.ceil((k + 1) * step) - from)); let l = 0, m = 0, h = 0;
        for (; i < end; i++) { const v = x[i]; a += k1 * (v - a); b += k2 * (v - b); const lo = a < 0 ? -a : a, d = b - a, mi = d < 0 ? -d : d, e = v - b, hi = e < 0 ? -e : e; if (lo > l) l = lo; if (mi > m) m = mi; if (hi > h) h = hi; }
        out[j] = Math.max(out[j], Math.min(255, l * 255)); out[j + 1] = Math.max(out[j + 1], Math.min(255, m * 255)); out[j + 2] = Math.max(out[j + 2], Math.min(255, h * 255));
      }
      low = a; mid = b;
    };
    if (read) { const x = new Float32Array(N); for (let at = 0; at < frames; at += N) { const n = Math.min(N, frames - at); read(at, n, x); push(x, at, n); } }
    return { out, push };
  }

  // How loud a sound is, a byte for every `step` samples: added to `out`, whose first value is that of sample 0.
  const PEAK_RATE = 30;
  function peaks(out, at, L, R, n, step) { for (let i = 0; i < n; i += 5) { const v = Math.min(255, (Math.abs(L[i]) + Math.abs(R[i])) * 127), k = Math.floor((at + i) / step); if (v > out[k]) out[k] = v; } }

  // A song that was not split, to find its beat in: all of it as if it were the drums.
  function asDrums(src) {
    let x = new Float32Array(0);
    return { rate: src.rate, frames: src.frames, read(ch, from, n, out) { out.fill(0, 0, n); if (ch >> 1 !== 1) return; if (x.length < n) x = new Float32Array(n); for (let c = ch & 1; c < 12; c += 2) { src.read(c, from, n, x); for (let i = 0; i < n; i++) out[i] += x[i]; } } };
  }
  // measure() of any song. An off-beat bass is easily taken for the kick there; kick: the drums alone, of some seconds of the
  // song: { rate, frames, read, from (seconds) } (helper/quick_separate.py), say where the beats are.
  function measured(src, meta, kick) {
    let e = 0; const x = new Float32Array(1 << 14); for (let k = 0; k < 24 && !e; k++) { src.read(2, Math.floor(src.frames * (k + 0.5) / 24), x.length, x); for (const v of x) if (Math.abs(v) > 1e-3) { e = 1; break; } }
    return e ? M.measure(src, meta) : kicked(asDrums(src), M.measure(asDrums(src), meta), kick);
  }
  function kicked(all, m, kick) {
    if (!kick) return m;
    const x = M.attacks(kick, 0, kick.frames / kick.rate), t = x.at.map((ms) => ms / 1000 + kick.from); if (t.length < 12) return m;
    m = Object.assign({}, m, { kicks: { at: t.map((v) => v * 1000), by: x.by } });          // for follow()
    // How well they sit at one place of a beat of P seconds, and which.
    const fold = (P) => { let best = { v: 0 }, sum = 0; for (const g of x.by) sum += g; for (const c of t) { let w = 0, y = 0; t.forEach((u, i) => { const q = (u - c) / P, d = (q - Math.round(q)) * P; if (Math.abs(d) < 0.012) { w += x.by[i]; y += x.by[i] * d; } }); if (w / sum > best.v) best = { v: w / sum, at: c + y / w, P }; } return best; };
    const paces = [m.bIn, m.bOut].filter(Boolean).map((g) => g.P); if (!paces.length) { const f = 60 / follow(all, m, true).P; for (const k of [1, 2, 0.5]) { const w = Math.round(f * k); if (w >= 90 && w <= 180 && Math.abs(w / f / k - 1) < 0.004) paces.push(60 / w); } }
    const d = paces.map(fold).sort((p, q) => q.v - p.v)[0]; if (!d || d.v < 0.4) return m;
    // Bar one is where the sound as a whole says, on the nearest beat; else the first of these kicks.
    const { P, at } = d, near = (b) => b && Math.abs(b.P / P - 1) < 5e-4, edge = near(m.bIn) ? at + Math.round((m.bIn.edge - at) / P) * P : at + Math.round((t[0] - at) / P) * P, z = m.bOut;
    // Where the two ends agreed, the other one was off as this one was; else half a beat off, or not at all.
    let bOut = null; if (near(z)) { const h = (z.edge - edge) / P, off = h - Math.round(h); if (steady(m)) bOut = Object.assign({}, z, { edge: edge + Math.round(h) * P }); else bOut = Object.assign({}, z, { edge: z.edge - (Math.abs(off) > 0.3 ? Math.sign(off) * P / 2 : 0) }); }
    return Object.assign(m, { bIn: { P, t0: edge, edge, v: d.v }, bOut, drumsOut: bOut ? Math.min(bOut.edge, m.dur - 0.05) : m.drumsOut });
  }

  // beat: already known, of the same song in fewer stems.
  function look(src, m, beat) {
    const N = 1 << 15, { rate, frames } = src, sure = !beat && steady(m), B = beat || (sure ? { P: sure.P, edge: sure.edge } : follow(src, m)), n = B.at ? B.at.length - 1 : Math.max(0, Math.floor(barOf(B, frames / rate)));
    const loud = M.STEMS.map(() => new Float64Array(n)), ear = new Ear(rate), w = waveOf(null, frames, rate), mix = new Float32Array(N), x = new Float32Array(N), start = Array.from({ length: n + 1 }, (_, b) => Math.ceil(barTime(B, b) * rate)), notes = new T.Notes(rate, start), mono = M.STEMS.map(() => new Float32Array(N));
    for (let at = 0, c = 0, b0 = 0; at < frames; at += N, c++) {
      const len = Math.min(N, frames - at); mix.fill(0); while (b0 < n && start[b0 + 1] <= at) b0++;
      for (let ch = 0; ch < 12; ch++) {
        src.read(ch, at, len, x);
        const own = mono[ch >> 1]; for (let i = 0; i < len; i++) { const v = x[i] / 2; mix[i] += v; own[i] = ch & 1 ? own[i] + v : v; }
        for (let b = b0; b < n && start[b] < at + len; b++) { let e = 0; for (let i = Math.max(0, start[b] - at), to = Math.min(len, start[b + 1] - at); i < to; i += 4) e += x[i] * x[i]; loud[ch >> 1][b] += e; }
      }
      w.push(mix, at, len); notes.push(mono, at, len);
      if (c % 5 === 0) ear.push(src, at, len);
    }
    const e = ear.done(), f = facts(m, e);
    return { wave: w.out, info: { facts: f, m, rms: e.rms, key: e.key, frames, rate, beat: B, n, notes: notes.done(), loud: loud.map((l) => [...l].map((v, b) => Math.round(Math.sqrt(v * 2 / Math.max(1, start[b + 1] - start[b])) * 1e4) / 1e4)) } };
  }

  // was: the beat it had before that was found anew. If its bars are counted otherwise now, whoever has kept some of them has to know (session.js _recount; again).
  function renewed(info, was, n = info.n) { if (was && was.at && (!info.beat.at || [0.25, 0.5, 0.75].some((q) => { const b = Math.round(q * n); return Math.abs(barOf(was, barTime(info.beat, b)) - b) > 0.1; }))) info.was = was; return info; }
  // Where a guest lies that was put there (move) while its bars were counted as in `was`: at bar `at` of the base the same of it is heard as then, to the beat.
  const again = (B, was, G, move, at, speed) => Math.round(4 * (at - barOf(G, barTime(was, (at - move) * nearest(B, was, speed).f)) / nearest(B, G, speed).f)) / 4;

  function audible(f, stems, strict) {
    if (stems.length === M.STEMS.length) return stems;       // the whole song
    const all = Math.max(...f.stems) || 1, has = stems.filter((s) => f.stems[M.STEMS.indexOf(s)] >= 0.04 * all); if (has.length) return has;
    if (strict) throw new Error('there is no ' + stems.join(' or ') + ' to take from that song');
    return [M.STEMS[f.stems.indexOf(Math.max(...f.stems))]];
  }
  // As fit, but for any two tempi: { r, f }. speed: half or twice that.
  const nearest = (B, G, speed = 1) => { const n = [1, 2, 0.5, 4, 0.25].map((f) => ({ f, r: G.P * f / B.P })).sort((a, b) => Math.abs(Math.log(a.r)) - Math.abs(Math.log(b.r)))[0]; return { f: n.f * speed, r: n.r * speed }; };

  // What goes where, and in which key: djmatch.js.
  const place = (base, guest, stems, o) => T.match(base, guest, stems, Object.assign({}, o, nearest(base.beat, guest.beat, o && o.speed)));

  // The guest's first bar lies at `move`, which may be between two bars. on: whether something of it is there, bar by bar from `first` on.
  function span(bars, { a, z, on }, f, move) {
    const has = (b) => { const x = (b - move) * f; for (let i = Math.max(0, Math.floor(x + 1e-6)); i < x + f - 1e-6 && i < on.length; i++) if (on[i] === '1') return '1'; return '0'; };
    const first = Math.floor(move + a / f + 1e-6), last = Math.ceil(move + z / f - 1e-6); return { first, last, on: Array.from({ length: Math.max(0, Math.min(bars, last) - first) }, (_, b) => has(first + b)).join('') };
  }
  // By how many seconds what was made for any place (layer, whole) is later where its first bar lies at `move`.
  const later = (B, zero, move, ms = 0) => barTime(B, move) + ms / 1000 - zero;
  // Its waveform there, `secs` long.
  function waveAt(wave, by, secs) { const o = new Uint8Array(3 * Math.ceil(secs * WAVE_RATE)), n = 3 * Math.round(by * WAVE_RATE), x = wave.subarray(Math.max(0, -n), Math.max(0, Math.min(wave.length, o.length - n))); if (x.length) o.set(x, Math.max(0, n)); return o; }

  function layer({ base, guest, stems, move, tune, speed = 1, ms = 0, whole }) {
    const B = base.beat, G = guest.info.beat, { r, f } = nearest(B, G, speed), src = guest.src, idx = stems.map((s) => M.STEMS.indexOf(s)).filter((i) => i >= 0), loose = !!(B.at || G.at), near = Math.abs(Math.log(r)) <= Math.log(1 + MAX_STRETCH), bar = 4 * B.P, any = !!whole && !B.at;
    // The second at which the guest's first bar begins, and where in the guest the second t is.
    const zero = any ? -barOf(G, 0) / f * bar : barTime(B, move) + ms / 1000, when = any ? (t) => barTime(G, (t - zero) / bar * f) : (t) => barTime(G, (barOf(B, t - ms / 1000) - move) * f);
    const frames = any ? Math.ceil((zero + barOf(G, src.frames / src.rate) / f * bar) * base.rate) : base.frames, L = new Float32Array(frames), R = new Float32Array(frames), shift = idx.some((s) => s !== 1) ? (Number.isInteger(tune) ? tune : shiftFor(base.key, guest.info.key)) : 0;
    // Drums like a record if their tempo is near enough, the rest without touching its pitch; those of one kind in one go.
    for (const kind of [idx.filter((s) => s === 1), idx.filter((s) => s !== 1)]) {
      if (!kind.length) continue;
      const q = kind[0] === 1 ? (loose || !near ? 1 : r) : Math.pow(2, shift / 12), k = q * src.rate / base.rate, x = new Float32Array(src.frames);
      const X = [0, 1].map((c) => { const a = new Float32Array(src.frames); for (const s of kind) { src.read(2 * s + c, 0, src.frames, x); for (let i = 0; i < a.length; i++) a[i] += x[i]; } return resample(a, k); });
      const y = stretch(X, (G.edge - zero * r) * src.rate / k, r / q, frames, loose ? (i) => when(i / base.rate) * src.rate / k : null);
      for (let i = 0; i < frames; i++) { L[i] += y[0][i]; R[i] += y[1][i]; }
    }
    let peak = 0; for (const a of [L, R]) for (let i = 0; i < frames; i++) { const v = Math.abs(a[i]); if (v > peak) peak = v; }
    const g = Math.min(Math.max(0.5, Math.min(2, base.rms / (guest.info.rms || 1))), 0.98 / (peak || 1)); for (const a of [L, R]) for (let i = 0; i < frames; i++) a[i] *= g;
    return { audio: [L, R], shift, change: r - 1, loose, zero, whole: any };
  }
  const waveOfPair = ([L, R], rate) => waveOf((at, n, x) => { for (let i = 0; i < n; i++) x[i] = (L[at + i] + R[at + i]) / 2; }, L.length, rate).out;

  // What a slot asks for: a place to be found, or one that is known (tune missing: what suits it there), and how well it goes there.
  // beats: so much later than where it is found.
  function placed(base, info, stems, o) {
    const by = Number.isInteger(o.tune) ? o.tune : null, { speed } = o; if (Number.isFinite(o.move)) return Object.assign(place(base, info, stems, { at: Math.round(o.move), by, speed }), { move: o.move, cells: null });
    const early = o.soon && o.from < 0 ? Math.ceil(o.from / 4) * 4 : 0;      // before the first bar of the song: as from that one on, only so much sooner
    const p = place(base, info, stems, { avoid: o.avoid, from: o.from < 0 ? 0 : o.from, soon: o.soon, by, speed }); p.move += early + (o.beats || 0) / 4; if (early) p.cells = null; return p;
  }
  // What session.js wants to know of a guest: where it has something in these stems, and its beat (at: when each of its bars begins, if it was followed).
  const known = (base, info, stems) => ({ sounds: T.sounds(info, stems), f: nearest(base.beat, info.beat).f, ...(info.beat.at ? { at: info.beat.at } : { P: info.beat.P, edge: info.beat.edge }) });

  const api = { TRIED, stale, renewed, again, tighten, placed, span, later, waveAt, known, peaks, PEAK_RATE, measured, asDrums, kicked, waveOf, WAVE_RATE, PHRASE, look, follow, beatsOf, barTime, barOf, audible, nearest, place, layer, waveOfPair, MAX_STRETCH, facts, Ear, mash, fit, shorten, steady, shiftFor, stretch, resample };
  if (node) module.exports = api; else root.SSDJMash = api;
  if (worker) root.onmessage = ({ data: d }) => {
    if (d.op === 'measure') {                      // from the drums' two ends, or (end: 0) all of them
      const read = (ch, from, n, out) => { const late = from >= d.end && d.end > 0, x = (late ? d.tail : d.head)[ch - 2], a = from - (late ? d.end : 0); for (let i = 0; i < n; i++) out[i] = (x && x[a + i]) || 0; };
      root.postMessage({ ok: M.measure({ rate: d.rate, frames: d.frames, read, ends: d.end > 0 }, {}) });
    } else if (d.op === 'rank') { root.postMessage({ ok: T.rank(d.base, d.guests, nearest, d.stems) });
    } else if (d.op === 'look' || d.op === 'layer') {        // a whole song's stems: st[i] = [L, R] or null
      try {
        const { st, rate, frames } = d.src, src = { rate, frames, read(ch, from, n, out) { out.fill(0, 0, n); const s = st[ch >> 1]; if (!s) return; const x = s[ch & 1], a = Math.max(0, from), b = Math.min(x.length, from + n); if (b > a) out.set(x.subarray(a, b), a - from); } };
        if (d.op === 'look') { const r = look(src, d.m || measured(src, {}), d.beat), back = d.keep ? st : null, step = rate / PEAK_RATE, by = {}; st.forEach((x, i) => { if (x) peaks(by[M.STEMS[i]] = new Uint8Array(Math.ceil(frames / step) + 1), 0, x[0], x[1], x[0].length, step); }); root.postMessage({ ok: Object.assign(r, { st: back, stems: by }) }, [...new Set([r.wave.buffer, ...(back || []).filter(Boolean).flat().map((a) => a.buffer)])]); return; }
        const p = placed(d.base, d.info, d.stems, d), r = layer({ base: d.base, guest: { src, info: d.info }, stems: d.stems, move: p.move, tune: p.tune, speed: d.speed, ms: d.ms, whole: true }), wave = waveOfPair(r.audio, d.base.rate);
        root.postMessage({ ok: Object.assign(p, r, known(d.base, d.info, d.stems), { wave }) }, [r.audio[0].buffer, r.audio[1].buffer, wave.buffer]);
      } catch (e) { root.postMessage({ no: e.message }); }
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
