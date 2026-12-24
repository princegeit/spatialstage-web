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

  // seg: { n (frames out), s (source seconds at its start), r0, r1 (source seconds per second, start and end) }
  function measure(src, meta) {
    const bIn = grid(src, meta.bpm, false), bOut = grid(src, bIn ? 60 / bIn.P : meta.bpm, true), dur = src.frames / src.rate;
    return { dur, rate: src.rate, bIn, bOut, drumsOut: bOut ? Math.min(bOut.edge, dur - 0.05) : clamp(meta.drumsOut || dur, 1, dur - 0.05) };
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

  const api = { STEMS, LOOK_S, MAX_SHIFT, measure, plan, exit, render, gains, grid, attacks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (typeof window !== 'undefined') window.SSDJMix = api;
  else self.SSDJMix = api;                                     // in the worker djmash.js
})();
