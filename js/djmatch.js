// What fits together, and where: two songs compared bar by bar. No sound is made here; djmash.js look() has it listen to a
// song once (Notes), and after that any two songs are compared in milliseconds. One file for both rigs.
//
//   const n = new Notes(rate, start);  n.push(stem 0..5, mono, from, len) ...;  n.done()   -> what info.notes holds:
//        c   for the voice, the bass and the rest: twelve characters a bar, how much of each note (C, C#, ...) is in it
//        g   for each stem: sixteen numbers, where in the bar its sounds start
//   match(base, guest, stems, { avoid, from, soon, at, by, r, f })   infos in; soon: from bar `from` on, as somebody asked for it;
//        at: this move and no other; by: this tune and no other; r, f: djmash.js nearest()
//        -> { move, cells, runs, tune, score, parts: { notes, chords, form, rhythm, tempo }, entry }
//        move   the bar of the base the guest's first bar goes on       tune    semitones to move the guest by (-2..2)
//        cells  the bars it is heard in, one character a bar            entry   the guest's bar it comes in with
//        runs   the same as [[from, bars], ...], without bars at either end in which it is silent
//        score, parts   0..1: how well it goes; a part that cannot be told is null
//   rank(base, guests, near, stems)   stems: only for these. guests: [{ name, info }] -> { name: { vocals: {score, tune, stems, parts, loose, change, at, move, runs, f, a, z, P, edge}, other, drums, bass, guitar, piano } }
//        each of them alone, as a slot plays it. at: the bars at which it would come in; move, runs: where exactly; f: how many of
//        its bars one of the base's takes; a, z: sounds(); P, edge: its beat, if that is steady
//   sounds(info, stems)   -> { a, z, on }: which of the song's own bars have something of these stems, one character each, the first and the one after the last
//   camelot(key)   -> '8A': the DJ's number for a key. The same, a neighbour or the other letter go together.
//
// Notes: in each bar the guest's notes beside what is still heard of the base (its own such stems are silent meanwhile):
// alike is good. Chords: they change alike. Form: new sections start together. Rhythm: sounds start on the same sixteenths.
// (Loud with loud was tried as well: it says nothing about where a voice belongs.)
// The idea is that of "mashability" (Davies, Hamel, Yoshii, Goto: AutoMashUpper, 2014). The weights W are measured
// (tests/integration/match_eval.js): a voice taken out of its song has to find its song and its place again.
(function () {
  'use strict';
  const worker = typeof window === 'undefined' && typeof importScripts === 'function', node = typeof module !== 'undefined' && module.exports;
  const root = typeof self !== 'undefined' ? self : globalThis, K = () => (node ? require('./keys.js') : root.SSKeys);
  const GROUP = [0, null, 1, 2, 2, 2], SIZE = 4096, HOP = 3072, DOWN = 4, PHRASE = 8, DIGITS = '0123456789abcdefghijklmnopqrstuvwxyz';
  const W = { notes: 1, chords: 1, form: 1, rhythm: 0.1, full: 64, there: 0.3, more: 0.002, faint: 0.1, what: 0.5 }, NAMES = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];

  class Notes {
    // start: the sample each bar starts at, one more than there are bars
    constructor(rate, start) {
      this.rate = rate; this.start = start; this.n = start.length - 1; this.sr = rate / DOWN;
      this.buf = [0, 1, 2].map(() => new Float32Array(SIZE + HOP + (1 << 14))); this.fill = [0, 0, 0]; this.seen = [0, 0, 0]; this.add = [0, 1, 2].map(() => new Float32Array(0)); this.got = [0, 0, 0];
      this.c = [0, 1, 2].map(() => new Float64Array(12 * this.n)); this.e = Array.from({ length: 6 }, () => new Float32Array(16 * this.n + 1));
      this.win = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
      this.pc = new Int8Array(SIZE / 2).fill(-1); for (let b = 1; b < SIZE / 2; b++) { const f = b * this.sr / SIZE; if (f >= 50 && f <= 2000) this.pc[b] = ((Math.round(69 + 12 * Math.log2(f / 440)) % 12) + 12) % 12; }
      this.re = new Float64Array(SIZE); this.im = new Float64Array(SIZE); this.mag = new Float64Array(SIZE / 2); this.bar = [0, 0, 0]; this.sb = 0;
    }
    // A whole piece of the song: x[stem] mono, all of the same length, one after another without a gap.
    push(x, from, len) {
      const S = this.start, n = this.n;
      while (this.sb < n && S[this.sb + 1] <= from) this.sb++;
      for (let b = this.sb; b < n && S[b] < from + len; b++) {
        const w = (S[b + 1] - S[b]) / 16;
        for (let q = 0; q < 16; q++) { const a = Math.max(0, Math.ceil(S[b] + q * w) - from), z = Math.min(len, Math.ceil(S[b] + (q + 1) * w) - from); if (a < z) for (let s = 0; s < 6; s++) { let e = 0; const y = x[s]; for (let i = a; i < z; i += 3) e += y[i] * y[i]; this.e[s][16 * b + q] += e; } }
      }
      for (let g = 0; g < 3; g++) {
        const of = [0, 1, 2, 3, 4, 5].filter((s) => GROUP[s] === g), B = this.buf[g];
        for (let i = 0; i + DOWN <= len; i += DOWN) {
          let v = 0; for (const s of of) { const y = x[s]; v += y[i] + y[i + 1] + y[i + 2] + y[i + 3]; }
          B[this.fill[g]++] = v / DOWN;
          if (this.fill[g] === SIZE) { this._frame(g, (this.seen[g] + SIZE / 2) * DOWN); B.copyWithin(0, HOP, SIZE); this.fill[g] = SIZE - HOP; this.seen[g] += HOP; }
        }
      }
    }
    _frame(g, at) {
      const S = this.start; while (this.bar[g] < this.n && S[this.bar[g] + 1] <= at) this.bar[g]++;
      const b = this.bar[g]; if (b >= this.n || at < S[0]) return;
      const { re, im, mag, win, pc } = this, B = this.buf[g]; let e = 0; for (let i = 0; i < SIZE; i++) { const v = B[i]; e += v * v; re[i] = v * win[i]; im[i] = 0; } if (e / SIZE < 1e-8) return;
      K().fft(re, im); const top = Math.ceil(2100 * SIZE / this.sr); for (let i = 1; i < top; i++) mag[i] = Math.sqrt(Math.hypot(re[i], im[i]));
      const c = this.c[g]; for (let i = 2; i < top - 1; i++) if (pc[i] >= 0 && mag[i] >= mag[i - 1] && mag[i] > mag[i + 1]) c[12 * b + pc[i]] += mag[i];       // only the tops: a note, not its foot
    }
    done() {
      const c = this.c.map((a) => { let out = ''; for (let b = 0; b < this.n; b++) { const r = a.subarray(12 * b, 12 * b + 12), m = Math.max(...r); for (const v of r) out += m > 0 ? DIGITS[Math.round(35 * v / m)] : '0'; } return out; });
      const g = this.e.map((e) => { const h = new Float64Array(16); let mean = 0; for (const v of e) mean += v; mean = mean / e.length * 0.02 + 1e-9; for (let i = 1; i < 16 * this.n; i++) h[i % 16] += Math.min(4, Math.max(0, Math.log((e[i] + mean) / (e[i - 1] + mean)))); return Array.from(h, (v) => Math.round(100 * v / Math.max(1, this.n)) / 100); });
      return { c, g };
    }
  }

  // The notes of some stems, bar by bar, each stem as loud as it is there; every bar about 0 and of length 1 (or all 0).
  const table = new WeakMap();
  function read(info) { let t = table.get(info); if (!t) { t = info.notes.c.map((s) => Float32Array.from(s, (ch) => DIGITS.indexOf(ch) / 35)); table.set(info, t); } return t; }
  function bed(info, has) {
    const t = read(info), n = info.n, out = new Float32Array(12 * n), loud = new Float32Array(n);
    for (let g = 0; g < 3; g++) { const of = [0, 1, 2, 3, 4, 5].filter((s) => GROUP[s] === g && has(s)); if (!of.length) continue;
      for (let b = 0; b < n; b++) { let e = 0; for (const s of of) e += info.loud[s][b] ** 2; const w = Math.sqrt(e); loud[b] += e; for (let p = 0; p < 12; p++) out[12 * b + p] += w * t[g][12 * b + p]; } }
    return { v: out, loud: loud.map(Math.sqrt), n };
  }
  function level(v) { for (let b = 0; b < v.length; b += 12) { let m = 0, e = 0; for (let p = 0; p < 12; p++) m += v[b + p] / 12; for (let p = 0; p < 12; p++) { v[b + p] -= m; e += v[b + p] ** 2; } e = Math.sqrt(e); if (e > 1e-6) for (let p = 0; p < 12; p++) v[b + p] /= e; else v.fill(0, b, b + 12); } return v; }
  // How new each bar is beside the eight before it, 0..1 (all stems, loudness and notes).
  function turns(info) {
    const n = info.n, top = info.loud.map((l) => Math.max(1e-6, ...l)), all = level(bed(info, (s) => s !== 1).v), out = new Float32Array(n), D = 12 + 6, f = new Float32Array(D * n);
    for (let b = 0; b < n; b++) { for (let p = 0; p < 12; p++) f[D * b + p] = 0.5 * all[12 * b + p]; for (let s = 0; s < 6; s++) f[D * b + 12 + s] = info.loud[s][b] / top[s]; }
    for (let b = 1; b < n; b++) { const k = Math.min(PHRASE, b, n - b); let d = 0; for (let i = 0; i < D; i++) { let x = 0, y = 0; for (let j = 0; j < k; j++) { x += f[D * (b - 1 - j) + i]; y += f[D * (b + j) + i]; } d += ((y - x) / k) ** 2; } out[b] = Math.sqrt(d); }
    const m = Math.max(1e-6, ...out); return out.map((v) => v / m);
  }
  // As the base counts bars: one of its bars takes f of the guest's.
  function rebar(v, n, f, w) { const m = Math.floor(n / f), out = new Float32Array(m * w); for (let b = 0; b < m; b++) { const a = Math.floor(b * f), z = Math.max(a + 1, Math.floor((b + 1) * f)); for (let i = a; i < z; i++) for (let p = 0; p < w; p++) out[w * b + p] += v[w * i + p] / (z - a); } return out; }
  function alike(x, y) { let mx = 0, my = 0; const n = x.length; for (let i = 0; i < n; i++) { mx += x[i] / n; my += y[i] / n; } let xy = 0, xx = 0, yy = 0; for (let i = 0; i < n; i++) { const a = x[i] - mx, b = y[i] - my; xy += a * b; xx += a * a; yy += b * b; } return xx > 1e-12 && yy > 1e-12 ? xy / Math.sqrt(xx * yy) : null; }

  // Without what every bar has: what is left is how the chords change.
  function moving(v) { const o = Float32Array.from(v), m = new Float64Array(12); let c = 0; const on = (b) => { for (let p = 0; p < 12; p++) if (v[b + p]) return true; return false; }; for (let b = 0; b < v.length; b += 12) if (on(b)) { c++; for (let p = 0; p < 12; p++) m[p] += v[b + p]; } if (c) for (let b = 0; b < v.length; b += 12) if (on(b)) for (let p = 0; p < 12; p++) o[b + p] -= m[p] / c; return o; }
  // Which bars have something to hear, of what these stems do at their loudest.
  function heard(loud) { const top = [...loud].sort((a, b) => b - a)[Math.floor(loud.length * 0.05)] || 0; return Float32Array.from(loud, (v) => (top > 3e-4 && v > top * W.faint ? 1 : 0)); }
  const some = (info, stems) => { const l = new Float32Array(info.n); for (let b = 0; b < info.n; b++) { let e = 0; for (const s of stems) e += info.loud[s][b] ** 2; l[b] = Math.sqrt(e); } return l; };
  function sounds(info, stems) { const on = heard(some(info, stems.map((s) => NAMES.indexOf(s)).filter((i) => i >= 0))); return { a: Math.max(0, on.indexOf(1)), z: on.lastIndexOf(1) + 1 || info.n, on: Array.from(on).join('') }; }
  // A song with only these stems.
  const only = (info, has) => ({ n: info.n, loud: info.loud.map((l, s) => (has(s) ? l : l.map(() => 0))), notes: info.notes });
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

  function match(base, guest, stems, { avoid = '', from = 0, soon = false, at = null, by: tune = null, r = 1, f = 1 } = {}) {
    const idx = stems.map((s) => NAMES.indexOf(s)).filter((i) => i >= 0), mine = (s) => idx.includes(s), tonal = idx.some((s) => s !== 1), n = base.n;
    const drums = heard(some(base, [1])), voice = heard(some(base, [0])), own = base.facts.stems[0] >= 0.12, sings = mine(0);
    const G = rebar(level(bed(guest, (s) => mine(s) && s !== 1).v), guest.n, f, 12), B = level(bed(base, (s) => !mine(s) && s !== 1).v), GC = moving(G), BC = moving(B), m = G.length / 12;
    const on = rebar(heard(some(guest, idx)), guest.n, f, 1).map((v) => (v >= 0.5 ? 1 : 0)), gt = rebar(turns(only(guest, mine)), guest.n, f, 1), bt = turns(only(base, (s) => !mine(s)));
    const worth = (b) => (drums[b] ? 1 : 0.2) * (sings && own && voice[b] ? 0.25 : 1) * (avoid[b] === '1' ? 0.3 : 1);
    // How the notes go together at this place, each of the five pitches at once: sums over the heard bars from a to z.
    const TUNES = !tonal ? [0] : tune === null ? [0, -1, 1, -2, 2] : [tune], notes = (move, by, b, C = false) => { let d = 0; const g = 12 * (b - move), h = 12 * b, X = C ? GC : G, Y = C ? BC : B; for (let p = 0; p < 12; p++) d += X[g + p] * Y[h + (p + by + 12) % 12]; return d; };
    const look = (move, a, z, w) => {
      a = Math.max(0, move, a); z = Math.min(n, move + m, z); let c = 0, all = 0, F = 0, FW = 0; const bars = [];
      for (let b = a; b < z; b++) { const j = b - move; if (on[j]) { const x = w(b); all++; if (x) { c += x; bars.push([b, x]); } } if (gt[j] > 0.3 && b > 0 && b < n - 1) { FW += gt[j]; F += gt[j] * Math.max(bt[b - 1], bt[b], bt[b + 1]); } }
      const form = FW ? F / FW : 0; let best = null;
      for (const by of TUNES) { let h = 0, k = 0; if (tonal && c) { for (const [b, x] of bars) { h += x * notes(move, by, b); k += x * notes(move, by, b, true); } h /= c; k /= c; } const v = W.notes * h + W.chords * k - 0.05 * Math.abs(by); if (!best || v > best.v) best = { v, by, h, k }; }
      return { move, c, all, form, tune: best.by, h: best.h, k: best.k, q: best.v + W.form * form };
    };
    let best = null; const try1 = (x, bonus = 0) => { x.s = Math.min(1, x.c / W.full) * (W.there + x.q) + W.more * Math.min(60, x.c) + bonus; if (!best || x.s > best.s + 1e-6) best = x; };
    const fair = (b) => (b < Math.max(PHRASE, from) || b >= n - PHRASE ? 0 : worth(b));
    let first = 0;
    if (at !== null) best = look(at, 0, n, worth);
    else if (soon) {
      // Where in the song that is wanted: at its beginning, unless another part of it goes clearly better there.
      const now = Math.min(Math.max(0, n - 1), Math.ceil(from / 4) * 4), four = (b) => (on[b] || 0) + (on[b + 1] || 0) + (on[b + 2] || 0) + (on[b + 3] || 0), can = []; for (let b = 0; b < m; b += 4) if (four(b) >= 3 && (!b || four(b - 4) < 3 || gt[b] > 0.3)) can.push(b);
      if (!can.length) can.push(Math.max(0, Math.floor(on.indexOf(1) / 4) * 4));
      can.forEach((b, i) => { const x = look(now - b, now, now + 32, () => 1); x.first = b; try1(x, i ? 0 : 0.25); }); first = best.first; best.now = now;
    } else for (let move = -Math.floor(m / PHRASE) * PHRASE; move < n; move += PHRASE) try1(look(move, 0, n, fair), -0.0005 * Math.abs(move));
    const move = best.move, cells = new Array(n).fill('0');
    if (soon && at === null) { for (let p = 0; best.now + p < n && first + p < m; p += 4) { let c = 0; for (let i = 0; i < 4; i++) c += on[first + p + i] || 0; if (c >= 3 || !p) cells.fill('1', best.now + p, Math.min(n, best.now + p + 4)); } }
    else {
      // Eight bars at a time, never on without a rest for more than 32, and not where the notes rub.
      const parts = []; let run = 0;
      for (let p = 0; p < n; p += PHRASE) {
        let there = 0, good = 0, rub = 0; const end = Math.min(n, p + PHRASE); for (let b = p; b < end; b++) { const x = on[b - move] || 0; if (!x) continue; there += x; good += fair(b); if (tonal) rub += notes(move, best.tune, b); }
        parts.push({ p, end, good: good * (1 + (there ? rub / there : 0)) });
        if (there >= 3 && good >= 0.45 * there && !(tonal && rub / there < -0.1) && run < 4) { run++; cells.fill('1', p, end); } else run = 0;
      }
      if (!cells.includes('1')) for (const x of parts.filter((q) => q.good > 0).sort((a, b) => b.good - a.good).slice(0, 2)) cells.fill('1', x.p, x.end);
    }
    const runs = []; for (const q of cells.join('').matchAll(/1+/g)) { let a = q.index, z = a + q[0].length; while (a < z && !on[a - move]) a++; while (z > a && !on[z - 1 - move]) z--; if (z > a) runs.push([a, z - a]); }
    const beat = (info, has) => { const o = new Float32Array(16); for (let s = 0; s < 6; s++) if (has(s)) for (let q = 0; q < 16; q++) o[q] += info.notes.g[s][q] * info.facts.stems[s]; return o; };
    const rhythm = f === 1 ? alike(beat(base, (s) => !mine(s)), beat(guest, mine)) : null, change = Math.abs(Math.log(r)), sung = tonal && best.c > 0;
    const tempo = clamp(1 - 3.3 * change) * (f === 1 ? 1 : 0.85), raw = (tonal ? best.h + best.k : 0.3) + W.what * best.form + W.rhythm * (rhythm || 0);
    const pct = (v) => Math.round(100 * clamp(v)) / 100;
    return { move, cells: cells.join(''), runs, tune: best.tune, raw, score: pct((0.1 + 0.9 * clamp((raw - LOW) / (HIGH - LOW))) * tempo * Math.min(1, 0.4 + best.c / 40)), entry: first,
      parts: { notes: sung ? pct((best.h + 0.1) / 0.8) : null, chords: sung ? pct((best.k + 0.1) / 0.6) : null, form: pct(best.form), rhythm: rhythm === null ? null : pct(rhythm), tempo: pct(tempo) } };
  }
  // Measured: two songs picked at random are half way, parts of one and the same song at the top.
  const LOW = 0.35, HIGH = 0.95;

  // What each song of a library could bring to this one. near(beat, beat) -> { r, f }
  const ends = (info, kind) => { const { a, z } = sounds(info, [kind]); return { a, z }; };
  function rank(base, guests, near, stems) {
    const out = {};
    for (const { name, info } of guests) {
      const to = near(base.beat, info.beat), got = out[name] = {};
      for (const kind of NAMES) {
        if ((stems && !stems.includes(kind)) || info.facts.stems[NAMES.indexOf(kind)] < (kind === 'guitar' || kind === 'piano' ? 0.12 : 0.2)) continue;
        const { score, tune, parts, move, runs } = match(base, info, [kind], to), b = info.beat; if (!runs.length) continue;
        got[kind] = { score, tune, stems: [kind], parts, loose: !!(base.beat.at || b.at), change: Math.round(1e4 * (to.r - 1)) / 1e4, at: runs.slice(0, 8).map((q) => q[0]), move, runs, f: to.f, ...ends(info, kind), ...(b.at ? {} : { P: b.P, edge: b.edge }) };
      }
    }
    return out;
  }
  // 8A = A minor, 8B = C major; one further is a fifth up.
  const camelot = (k) => (k && k.confidence >= 0.1 ? ((7 * (k.root + (k.minor ? 3 : 0)) + 7) % 12 + 1) + (k.minor ? 'A' : 'B') : null);

  const api = { Notes, match, rank, sounds, camelot, bed, level, turns, W, GROUP, PHRASE };
  if (node) module.exports = api; else root.SSDJMatch = api;
})();
