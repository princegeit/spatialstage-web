// Overlapping songs for the DJ (dj.js): works out where each song of a set goes and renders the mix, stem by
// stem, so every stem of the mix can still be placed and moved. One file for both rigs: the bridge's
// dj_worker.js renders show files with it, the web app audio buffers.
//
//   const songs = [{ src, meta }]          meta: { bpm, drumsOut }   (both may be missing)
//   src: { rate, frames, read(channel 0..11, from, n, Float32Array out) }   channels: L and R of STEMS in turn;
//        a read may reach outside the song (silence there)
//   measure(src, meta)                           -> what plan needs to know of a song, once src is gone
//   const p = plan([measure...], { seconds, rate }) -> [{ from, at, frames, tail, segs, into }]: see below
//   render(songs, p, k, from, n, out)            -> frames from..from+n of part k, out = 12 Float32Arrays
//   exit(m, p[k], { seconds, rate })             -> { frames, resume } or null: the last place in part k that sounds the
//        same whatever song comes next. A set can be planned anew from there, with that song first:
//        plan([Object.assign({}, m, { resume }), ...]) starts with the very next sample.
//
// Part k runs from where song k comes in to where song k+1 does, so the parts follow each other without a gap,
// and only two songs are ever needed at once. While two songs overlap both run at the tempo half way between
// them (like a turntable's pitch fader, at most MAX_SHIFT each); a song glides to and from its own tempo over 16
// bars, and in between it is copied sample for sample. The beats are lined up on the kick drum itself, found here in
// the drums: the beat analysis for Beat steps is only good to some 10 ms. No steady kick: a plain crossfade.
(function () {
  'use strict';
  const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const MAX_SHIFT = 0.04, BARS = 16, FADE_S = 6, GLIDE_BARS = 16;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // The kick's attacks in the drums between two times: [milliseconds], [strength].
  function attacks(src, a, b) {
    const N = 1 << 16, step = src.rate / 1000, k = 1 - Math.exp(-2 * Math.PI * 130 / src.rate);
    const from = Math.floor(a * src.rate), total = Math.max(0, Math.floor((b - a) * src.rate)), env = new Float32Array(Math.floor(total / step) + 1);
    const L = new Float32Array(N), R = new Float32Array(N); let y1 = 0, y2 = 0;
    for (let o = 0; o < total; o += N) {
      const n = Math.min(N, total - o);
      src.read(2, from + o, n, L); src.read(3, from + o, n, R);
      for (let i = 0; i < n; i++) { y1 += k * (L[i] + R[i] - y1); y2 += k * (y1 - y2); const j = Math.floor((o + i) / step), v = Math.abs(y2); if (v > env[j]) env[j] = v; }
    }
    // Louder than anything in the 30 ms before it: a bass note swings a few times in that, and is no attack.
    const at = [], by = [];
    for (let i = 30; i < env.length; i++) {
      let m = 0; for (let j = i - 30; j < i - 3; j++) if (env[j] > m) m = env[j];
      if (env[i] > m * 1.5 && env[i] - m > 0.004) { at.push(i); by.push(env[i] - m); }
    }
    return { at, by };
  }

  // How the attacks between two times gather at one place of a beat of P seconds: { v 0..1, t } (t: that place, s).
  function fold(x, from, to, P) {
    const n = Math.round(P * 1000), bins = new Float32Array(n); let sum = 0;
    for (let i = x.lo(from); i < x.at.length && x.at[i] < to; i++) { const f = x.at[i] / 1000 / P; bins[Math.min(n - 1, Math.floor((f - Math.floor(f)) * n))] += x.by[i]; sum += x.by[i]; }
    if (!sum) return { v: 0, t: 0 };
    let best = 0, at = 0, v = 0;
    for (let j = -5; j <= 5; j++) v += bins[(j + n) % n];
    for (let i = 0; i < n; i++) { if (v > best) { best = v; at = i; } v += bins[(i + 6) % n] - bins[(i - 5 + n) % n]; }
    // The middle of that place, by weight.
    let w = 0, m = 0; for (let j = -5; j <= 5; j++) { const b = bins[(at + j + n) % n]; w += b; m += b * j; }
    return { v: best / sum, t: (at + 0.5 + (w ? m / w : 0)) / n * P };
  }

  // The steady kick at one end of a song: { P, t0, edge, v }: a beat is P seconds, there is one at t0, and at `edge`
  // the kick comes in (or, at the end, has just gone): a bar line. null: no steady kick, or not a beat to mix on.
  const LOOK_S = 150, WINDOW_MS = 30000, SURE = 0.4;
  function grid(src, bpm, atEnd) {
    const dur = src.frames / src.rate, a = atEnd ? Math.max(0, dur - LOOK_S) : 0, x = attacks(src, a, Math.min(dur, a + LOOK_S)), len = Math.min(dur, LOOK_S) * 1000;
    x.lo = (t) => { let l = 0, h = x.at.length; while (l < h) { const m = (l + h) >> 1; if (x.at[m] < t) l = m + 1; else h = m; } return l; };
    let lo = 60 / 180, hi = 60 / 90;
    if (bpm) { let P = 60 / bpm; while (P > hi) P /= 2; while (P < lo) P *= 2; lo = P * 0.985; hi = P * 1.015; }
    let found = null;
    for (let w = 0; w === 0 || w * 15000 + WINDOW_MS <= len; w++) {
      const from = atEnd ? Math.max(0, len - WINDOW_MS - w * 15000) : w * 15000, to = from + WINDOW_MS;
      if (x.lo(to) - x.lo(from) < 40) continue;
      let best = { v: 0 };
      const tried = [];
      for (let P = lo; P <= hi; P *= 1.00015) { const v = fold(x, from, to, P).v; tried.push([P, v]); if (v > best.v) best = { v, P }; }
      if (best.v <= SURE) continue;
      // The middle of the tempi that do as well, or the whole BPM among them: that is what it was made at.
      const same = tried.filter(([P, v]) => v > best.v * 0.97 && Math.abs(P / best.P - 1) < 0.0006), whole = 60 / Math.round(60 / best.P);
      let P = (same[0][0] + same[same.length - 1][0]) / 2;
      if (Math.abs(whole / best.P - 1) < 0.0006 && fold(x, from, to, whole).v > best.v * 0.95) P = whole;
      const f = fold(x, from, to, P);
      found = { v: f.v, P, t: f.t, from, to }; break;
    }
    if (!found) return null;
    // Which beats have a kick; its edge is where at least 12 of 16 beats in a row start (or end).
    const { P } = found, beats = Math.floor((len / 1000 - found.t) / P), hit = new Float32Array(beats + 1);
    for (let i = 0; i < x.at.length; i++) { const f = (x.at[i] / 1000 - found.t) / P, b = Math.round(f); if (b >= 0 && b <= beats && Math.abs(f - b) * P < 0.015) hit[b] = Math.max(hit[b], x.by[i]); }
    const inWin = [...hit.subarray(Math.floor(found.from / 1000 / P), Math.ceil(found.to / 1000 / P))].sort((p, q) => p - q), need = inWin[Math.floor(inWin.length * 0.6)] * 0.4;
    const on = (i) => i >= 0 && i <= beats && hit[i] > need && hit[i] > 0;
    let edge = -1;
    for (let i = 0; i <= beats && edge < 0; i++) { const s = atEnd ? beats - i : i; if (!on(s)) continue; let n = 0; for (let j = 0; j < 16; j++) n += on(atEnd ? s - j : s + j) ? 1 : 0; if (n >= 12) edge = atEnd ? s + 1 : s; }
    if (edge < 0) return null;
    return { P, t0: a + found.t, edge: a + found.t + edge * P, v: found.v };
  }

  // One tempo through the whole song: { P, t0, edge, end } or null. The two ends were measured apart; if the beat
  // counted from one arrives at the other, the length between them gives the tempo far more exactly.
  const STEADY_S = 0.03;
  function steady(m) {
    const a = m.bIn, b = m.bOut;
    if (!a) return null; if (m.fixed) return { P: a.P, edge: a.edge, end: b.edge };
    const whole = Math.abs(60 / a.P - Math.round(60 / a.P)) < 1e-6;
    if (!b) return whole ? { P: a.P, edge: a.edge, end: m.dur } : null;
    const beats = (b.edge - a.edge) / a.P, n = Math.round(beats), off = Math.abs(beats - n) * a.P;
    if (n < 32 || Math.abs(a.P / b.P - 1) > 5e-4) return null;
    if (off > (whole ? STEADY_S : 0.2 * a.P)) return null;
    return { P: (b.edge - a.edge) / n, edge: a.edge, end: b.edge };
  }

  /* ---- where the ends do not say it: one tempo for all of the song ---- */

  // Every kick once, at its middle (attacks() has every millisecond in which one rises): [seconds], [strength, none more than a usual one].
  function kicksOf(x) {
    const T = [], G = [];
    for (let i = 0; i < x.at.length;) {
      const a = i; let w = 0, s = 0, m = 0; do { w += x.by[i]; s += x.by[i] * x.at[i]; m = Math.max(m, x.by[i]); i++; } while (i < x.at.length && x.at[i] - x.at[i - 1] <= 3 && x.at[i] - x.at[a] < 25);
      const z = s / w / 1000, k = T.length - 1; if (k < 0 || z - T[k] >= 0.06) { T.push(z); G.push(m); } else if (m > 2 * G[k]) { T[k] = z; G[k] = m; }
    }
    const usual = Float64Array.from(G).sort()[G.length >> 1]; return { t: Float64Array.from(T), g: Float64Array.from(G, (v) => Math.min(1, v / usual)) };
  }
  // How much of the kicks a..b lies within `near` s of one place in every P s, and which place that is. mid, reach: only places as near to that one.
  const bins = new Float64Array(600);
  function spot({ t, g }, a, b, P, near, mid, reach) {
    const N = Math.round(P * 500), k = Math.max(1, Math.round(near * 500)); bins.fill(0, 0, N); let sum = 0; for (let i = a; i < b; i++) { const f = t[i] / P; bins[Math.min(N - 1, Math.floor((f - Math.floor(f)) * N))] += g[i]; sum += g[i]; }
    let v = 0, top = 0, at = 0; for (let j = -k; j <= k; j++) v += bins[(j + N) % N]; for (let i = 0; i < N; i++) { if (v > top && (reach === undefined || Math.abs(((i + 0.5) / N * P - mid) / P - Math.round(((i + 0.5) / N * P - mid) / P)) * P <= reach)) { top = v; at = i; } v += bins[(i + k + 1) % N] - bins[(i - k + N) % N]; } return { v: sum ? top / sum : 0, at: (at + 0.5) / N * P };
  }
  // A line through those of the kicks a..b that lie within `near` of one of the places at + n * P: { P, at }, or null.
  function line({ t, g }, a, b, P, at, near) {
    let w = 0, sx = 0, sy = 0, xx = 0, xy = 0; for (let i = a; i < b; i++) { const k = Math.round((t[i] - at) / P); if (Math.abs(t[i] - at - k * P) < near) { w += g[i]; sx += g[i] * k; sy += g[i] * t[i]; xx += g[i] * k * k; xy += g[i] * k * t[i]; } }
    const D = w * xx - sx * sx; return D > 1e-9 ? { P: (w * xy - sx * sy) / D, at: (sy * xx - sx * xy) / D } : null;
  }
  // What is made on a computer keeps its tempo from the first bar to the last, whatever is left out in between; so it shows over all of its kicks at once, wherever they
  // begin and end, and to a thousandth of a beat a minute. { P, t0 }: a beat is P seconds, there is one at t0. null: it has no such tempo.
  function whole(x, dur) {
    const K = kicksOf(x), { t, g } = K, n = t.length; if (n < 48) return null;
    const first = (s) => { let a = 0, b = n; while (a < b) { const m = (a + b) >> 1; if (t[m] < s) a = m + 1; else b = m; } return a; }, fold = (a, b, P, near) => spot(K, a, b, P, near);
    // How clear a tempo is: its kicks lie on the beats, and what else there is on the sixteenths, or on triplets.
    const clear = (a, b, P) => fold(a, b, P, 0.012).v + 0.4 * Math.max(fold(a, b, P / 4, 0.008).v, 0.9 * fold(a, b, P / 3, 0.008).v), tempi = (l) => { const c = []; for (let P = 60 / 180; P <= 60 / 90; P *= 1.0004) { let s = 0; for (const [a, b] of l) s += clear(a, b, P); c.push([s, P]); } return c.sort((p, q) => q[0] - p[0]); };
    // The tempo most parts of 24 s agree on, wherever the beat lies in each of them.
    let parts = []; for (let s = 0; s < dur; s += 12) { const a = first(s), b = first(s + 24); if (b - a >= 16) parts.push([a, b]); } if (parts.length < 2) return null; if (parts.length > 16) { const k = parts.length / 16; parts = Array.from({ length: 16 }, (_, i) => parts[Math.floor(i * k)]); }
    const tops = []; for (const c of tempi(parts)) { if (!tops.some((q) => Math.abs(q[1] / c[1] - 1) < 0.003)) tops.push(c); if (tops.length === 3) break; }
    // Exactly: over all of it at once, and then a line through all that lie on its sixteenths (or triplets), as a part may begin on any of them.
    let P = 0, best = 0; const fine = 1 + 0.004 / dur; for (const [, p] of tops) for (let q = p * 0.9986; q <= p * 1.0014; q *= fine) { const v = clear(0, n, q); if (v > best) { best = v; P = q; } }
    let at = fold(0, n, P, 0.01).at; const by = 0.9 * fold(0, n, P / 3, 0.008).v > fold(0, n, P / 4, 0.008).v ? 3 : 4;
    for (let r = 0; r < 4; r++) { const l = line(K, 0, n, P / by, at, r < 2 ? 0.014 : 0.008); if (!l) return null; P = by * l.P; at = l.at; }
    // Part by part: how much of it lies there. By chance that is a quarter. Another tempo in some of them, just as clear: then it is not one for all.
    let all = 0, on = 0, good = 0, other = 0; const bpm = 60 / P, round = Math.abs(bpm * 2 - Math.round(bpm * 2)) / 2 < 2.5e-5 * bpm;
    for (let s = 0; s < dur; s += 16) {
      const a = first(s), b = first(s + 16); if (b - a < 8) continue; let sum = 0, hit = 0; for (let i = a; i < b; i++) { const f = (t[i] - at) / P * by; sum += g[i]; if (Math.abs(f - Math.round(f)) * P / by < 0.012) hit += g[i]; }
      all += sum; on += hit; if (hit > 0.45 * sum) good += sum; else if (b - a >= 16) { const [v, q] = tempi([[a, b]])[0]; if (v > clear(a, b, P) + 0.4 && Math.abs(q / P - 1) > 1e-3) other += sum; }
    }
    if (!all || other > 0.1 * all || !(good > (round ? 0.4 : 0.7) * all && on > (round ? 0.4 : 0.5) * all)) return null; return { P, t0: at - Math.floor(at / P) * P };
  }
  // Which of its beats begin a bar, and between which of these the kick is there. Where a stretch of kicks begins a bar does, most often: most of them say which beat
  // that is, beside where the sound changes, and where the kick is strongest.
  function bars(src, x, { P, t0 }, dur) {
    const n = Math.floor((dur - t0) / P) + 1, hit = new Float32Array(n); for (let i = 0; i < x.at.length; i++) { const f = (x.at[i] / 1000 - t0) / P, k = Math.round(f); if (k >= 0 && k < n && Math.abs(f - k) * P < 0.015) hit[k] = Math.max(hit[k], x.by[i]); }
    const has = hit.filter((v) => v > 0).sort(), need = (has[Math.floor(has.length * 0.6)] || 0) * 0.4, on = (k) => k >= 0 && k < n && hit[k] > need, runs = [], says = [0, 0, 0, 0];
    for (let k = 0; k < n; k++) { if (!on(k)) continue; let c = 0; for (let j = 0; j < 16; j++) c += on(k + j) ? 1 : 0; if (c < 12) continue; let e = k; for (let j = k, miss = 0; j < n && miss < 4; j++) if (on(j)) { e = j; miss = 0; } else miss++; runs.push([k, e + 1]); k = e + 1; }
    const add = (v, k) => { const s = v.reduce((a, b) => a + b, 0); if (s) v.forEach((q, i) => { says[i] += k * q / s; }); }, a = [0, 0, 0, 0], b = [0, 0, 0, 0], c = [0, 0, 0, 0];
    for (const [s, e] of runs) { const w = Math.min(64, e - s); a[s % 4] += 2 * w; a[e % 4] += w; } hit.forEach((v, k) => { b[k % 4] += v; }); changes(src, P, t0, n).forEach((v, k) => { c[k % 4] += v; }); add(a, 1); add(b, 0.5); add(c, 0.7);
    // The bar line next to a beat.
    const one = says.indexOf(Math.max(...says)), line = (k) => k + ((((one - k) % 4) + 5) % 4) - 1; let s = 0, e = n - 1; if (runs.length) { s = line(runs[0][0]); e = line(runs[runs.length - 1][1]); } else { while (s < n - 16 && hit.subarray(s, s + 16).filter((v) => v > need).length < 4) s++; while (e > s + 16 && hit.subarray(e - 16, e).filter((v) => v > need).length < 4) e--; s = line(s); e = line(e); }
    if (t0 + s * P < 0) s += 4; while (t0 + e * P > dur) e -= 4; return [t0 + s * P, t0 + Math.max(s + 4, e) * P];
  }
  // How much all of the sound changes at every beat, where it changes most among its neighbours: the loudness of three bands, four beats before beside four after.
  function changes(src, P, t0, n) {
    const { rate, frames } = src, N = 1 << 15, E = [0, 1, 2].map(() => new Float64Array(n + 1)), x = new Float32Array(N), mix = new Float32Array(N), k1 = 1 - Math.exp(-2 * Math.PI * 150 / rate), k2 = 1 - Math.exp(-2 * Math.PI * 2500 / rate), from = (t0 - 0.02) * rate, per = P * rate; let a = 0, b = 0;
    for (let at = 0; at < frames; at += N) {
      const m = Math.min(N, frames - at); mix.fill(0); for (let ch = src.one ? 2 : 0; ch < (src.one ? 3 : 12); ch++) { src.read(ch, at, m, x); for (let i = 0; i < m; i++) mix[i] += x[i]; }
      for (let i = 0; i < m;) { const k = Math.floor((at + i - from) / per), end = Math.min(m, Math.max(i + 1, Math.ceil(from + (k + 1) * per) - at)); let lo = 0, mi = 0, hi = 0; for (; i < end; i++) { a += k1 * (mix[i] - a); b += k2 * (mix[i] - b); const d = b - a, h = mix[i] - b; lo += a * a; mi += d * d; hi += h * h; } if (k >= 0 && k <= n) { E[0][k] += lo; E[1][k] += mi; E[2][k] += hi; } }
    }
    const v = new Float32Array(n), W = 4; for (const e of E) { let m = 0; for (const q of e) m += q; const eps = m / n * 1e-3 + 1e-12; for (let k = W; k + W <= n; k++) { let d = 0; for (let j = 0; j < W; j++) d += Math.log((e[k + j] + eps) / (e[k - 1 - j] + eps)); v[k] += Math.abs(d) / W; } }
    return v.map((q, k) => { for (let j = Math.max(0, k - 3); j <= Math.min(n - 1, k + 3); j++) if (v[j] > q) return 0; return q * q; });
  }

  // seg: { n (frames out), s (source seconds at its start), r0, r1 (source seconds per second, start and end) }
  // fixed: the beat goes through the whole song from bIn to bOut, exactly. src.ends: only its two ends are there to be read.
  function measure(src, meta) {
    const bIn = grid(src, meta.bpm, false), bOut = grid(src, bIn ? 60 / bIn.P : meta.bpm, true), dur = src.frames / src.rate;
    const m = { dur, rate: src.rate, bIn, bOut, drumsOut: bOut ? Math.min(bOut.edge, dur - 0.05) : clamp(meta.drumsOut || dur, 1, dur - 0.05) }; if (src.ends || steady(m) || dur < 40) return m;
    const x = attacks(src, 0, dur), w = whole(x, dur); if (!w) return m; const [a, b] = bars(src, x, w, dur), end = (edge) => ({ P: w.P, t0: w.t0, edge, v: 1 }); return Object.assign(m, { bIn: end(a), bOut: end(b), drumsOut: Math.min(b, dur - 0.05), fixed: true });
  }

  function exit(m, part, { seconds = 0, rate = 44100 } = {}) {
    const was = m.resume || { start: part.from, inLen: part.into ? part.into.len * part.segs[0].r0 : 0 }, bars = seconds > 0 ? 8 : BARS, g = m.bOut;
    // The earliest the next song could come in, and before that the longest glide to its tempo.
    let next = m.drumsOut - FADE_S; if (g) next = Math.min(next, g.edge - bars * 4 * g.P);
    if (seconds > 0) next = Math.min(next, was.start + Math.max(20, seconds) - (g ? 4 * g.P : 0));
    const left = next - was.start - was.inLen, bar = 4 * ((m.bIn && m.bIn.P) || 0.5), at = next - Math.min(GLIDE_BARS * bar, left * 0.42) - 0.3;
    let n = 0;
    for (const s of part.segs) {
      const len = s.n / rate;
      if (s.r0 === 1 && s.r1 === 1 && at > s.s + 0.5 && at < s.s + len) { const i = Math.floor((at - s.s) * rate); return { frames: n + i, resume: { start: was.start, inLen: was.inLen, from: s.s + i / rate } }; }
      n += s.n;
    }
    return null;
  }

  function plan(songs, { seconds = 0, rate = 44100 } = {}) {
    const bars = seconds > 0 ? 8 : BARS;
    const S = songs.map((m) => Object.assign({}, m, { start: 0, inLen: 0, rIn: 1, rOut: 1 }));
    const trans = [];
    // A preview starts 8 bars before the kick, not in a long intro.
    const early = (g) => (seconds > 0 && g ? Math.max(0, g.edge - 32 * g.P) : 0);
    if (S.length) { const r = S[0].resume; if (r) { S[0].start = r.start; S[0].inLen = r.inLen; } else S[0].start = early(S[0].bIn); }
    for (let k = 0; k + 1 < S.length; k++) {
      const A = S[k], B = S[k + 1], after = Math.max(A.start + A.inLen, A.resume ? A.resume.from : 0) + 1;
      let t = null;
      const ga = A.bOut, gb = B.bIn;
      if (ga && gb && Math.abs(Math.log(ga.P / gb.P)) <= 2 * MAX_SHIFT) {
        // Whole bars back from where A's kick ends; B's kick comes in half way, or its first bars play without it.
        const Pov = Math.sqrt(ga.P * gb.P), len = bars * 4, barA = 4 * ga.P, barB = 4 * gb.P;
        let a = ga.edge - len * ga.P;
        if (seconds > 0) a -= Math.max(0, Math.ceil((a - (A.start + Math.max(20, seconds))) / barA)) * barA;
        const b = gb.edge - Math.min(bars / 2, Math.floor((gb.edge + 0.001) / barB)) * barB;
        if (a > after && b + len * gb.P < B.drumsOut - barB) t = { beat: true, a, b, len: len * Pov, rA: ga.P / Pov, rB: gb.P / Pov, bars, bar: 4 * Pov };
      }
      if (!t) {
        const len = Math.min(FADE_S, (A.dur - after) / 2, B.dur / 3);
        let a = A.drumsOut - len; if (seconds > 0) a = Math.min(a, A.start + Math.max(20, seconds));
        t = { beat: false, a: clamp(a, after, A.dur - len), b: early(B.bIn), len, rA: 1, rB: 1 };
      }
      A.out = t.a; A.rOut = t.rA; B.start = t.b; B.rIn = t.rB; B.inLen = t.len * t.rB; B.inBar = t.bar ? t.bar * t.rB : 0;
      t.frames = Math.round(t.len * rate);
      trans.push(t);
    }
    let at = 0;
    return S.map((s, k) => {
      const tin = trans[k - 1], tout = trans[k], segs = [];
      let pos = s.resume ? s.resume.from : s.start;
      const add = (src, r0, r1) => { if (src <= 0) return; const n = Math.max(1, Math.round(2 * src / (r0 + r1) * rate)); segs.push({ n, s: pos, r0, r1 }); pos += (r0 + r1) / 2 * n / rate; };
      if (tin) { segs.push({ n: tin.frames, s: pos, r0: s.rIn, r1: s.rIn }); pos += s.rIn * tin.frames / rate; }
      let end = tout ? tout.a : s.dur;
      if (!tout && seconds > 0) end = Math.min(end, s.start + s.inLen + Math.max(20, seconds));
      const left = end - (s.resume ? s.start + s.inLen : pos), bar = 4 * ((s.bIn && s.bIn.P) || 0.5);      // picked up in the middle: as if from its start
      const gi = s.rIn === 1 ? 0 : Math.min(GLIDE_BARS * bar, left * 0.4), go = s.rOut === 1 ? 0 : Math.min(GLIDE_BARS * bar, left * 0.4, end - pos);
      add(gi, s.rIn, 1);
      const mid = end - go - pos;
      if (mid > 0) {
        // Whole samples, so the middle of the song is a plain copy; the half sample goes unnoticed.
        const sr = s.rate; if (sr === rate) pos = Math.round(pos * sr) / sr;
        segs.push({ n: Math.max(1, Math.round((end - go - pos) * rate)), s: pos, r0: 1, r1: 1 }); pos = end - go;
      }
      add(end - pos, 1, s.rOut);
      const frames = segs.reduce((a, x) => a + x.n, 0);
      if (tout) segs.push({ n: tout.frames, s: tout.a, r0: s.rOut, r1: s.rOut });      // its tail, in the next part
      const p = { at, frames, segs, into: tin || null, tail: tout || null, from: s.start };
      at += frames;
      return p;
    });
  }

  // How loud a stem of the outgoing (a) and incoming (b) song is, `x` 0..1 through the overlap. With the beats
  // lined up: melody in over the first half and out over the second, voices never both, drums and bass change
  // over within a beat, half way.
  function gains(t, stem, x) {
    if (!t.beat) return [Math.cos(x * Math.PI / 2), Math.sin(x * Math.PI / 2)];
    const bar = 1 / t.bars, ramp = (a, b) => { const v = clamp((x - a) / (b - a), 0, 1); return v * v * (3 - 2 * v); };
    if (stem === 1 || stem === 2) { const v = ramp(0.5 - bar / 8, 0.5); return [1 - v, v]; }
    if (stem === 0) return [1 - ramp(0.25, 0.5 - bar / 8), ramp(0.5, 0.5 + bar)];
    return [1 - ramp(0.45, 1), ramp(0, 0.55)];
  }

  const tmp = new Map();
  const scratch = (key, n) => { let a = tmp.get(key); if (!a || a.length < n) tmp.set(key, a = new Float32Array(n)); return a; };

  // Song audio for frames from..from+n of its own timeline (its segs), one channel.
  function voice(src, segs, rate, ch, from, n, out) {
    let start = 0, done = 0;
    for (const g of segs) {
      if (done < n && from + done < start + g.n) {
        const i0 = from + done - start, m = Math.min(n - done, g.n - i0), c = (g.r1 - g.r0) / (2 * g.n);
        const pos = (i) => (g.s + (g.r0 * i + c * i * i) / rate) * src.rate;
        if (g.r0 === 1 && g.r1 === 1 && src.rate === rate) src.read(ch, Math.round(pos(i0)), m, out.subarray(done, done + m));
        else {
          const p0 = Math.floor(pos(i0)) - 1, len = Math.ceil(pos(i0 + m - 1)) + 3 - p0, buf = scratch('v', len);
          src.read(ch, p0, len, buf.subarray(0, len));
          const k = src.rate / rate;
          for (let i = 0; i < m; i++) {
            const j = i0 + i, x = g.s * src.rate + (g.r0 * j + c * j * j) * k - p0, q = Math.floor(x), f = x - q;
            const y0 = buf[q - 1], y1 = buf[q], y2 = buf[q + 1], y3 = buf[q + 2];                 // cubic (Hermite)
            const c1 = 0.5 * (y2 - y0), c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2), c2 = y0 - y1 + c1 - c3;
            out[done + i] = ((c3 * f + c2) * f + c1) * f + y1;
          }
        }
        done += m;
      }
      start += g.n;
    }
    if (done < n) out.fill(0, done, n);
  }

  function render(songs, p, k, from, n, out, rate = 44100) {
    const me = p[k], t = me.into, before = p[k - 1];
    for (let ch = 0; ch < 12; ch++) {
      if (!out[ch]) continue;                                  // a channel nobody asked for
      voice(songs[k].src, me.segs, rate, ch, from, n, out[ch]);
      if (!t || from >= t.frames) continue;
      const m = Math.min(n, t.frames - from), old = scratch('o', m), o = out[ch], stem = ch >> 1;
      voice(songs[k - 1].src, before.segs, rate, ch, before.frames + from, m, old);
      let g = gains(t, stem, from / t.frames);
      for (let i = 0; i < m; i += 32) {                        // the gains in straight pieces of 32 samples
        const h = gains(t, stem, Math.min(1, (from + i + 32) / t.frames));
        for (let j = 0; j < 32 && i + j < m; j++) { const w = j / 32; o[i + j] = o[i + j] * (g[1] + (h[1] - g[1]) * w) + old[i + j] * (g[0] + (h[0] - g[0]) * w); }
        g = h;
      }
    }
  }

  const api = { STEMS, LOOK_S, MAX_SHIFT, measure, steady, whole, kicksOf, spot, line, plan, exit, render, gains, grid, attacks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof window !== 'undefined') window.SSDJMix = api;
  else self.SSDJMix = api;                                     // in the worker djmash.js
})();
