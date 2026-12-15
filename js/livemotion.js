// Beat steps, Follow and Sections for sound that is not known in advance (Live separate): the live
// counterpart of beats.js and curves.js, which read a whole song before it plays. One file for both
// rigs: the Pd rig's bridge feeds it what livesep~ measures (pd/livesep, "livesep feat ..." on 9002),
// the web app feeds it from the FrameMeter below.
//
// The separator hands the stems over a moment before they are heard, so everything here works a few
// hundredths of a second ahead: a hit is known before it sounds.
//
//   beats      every half second the tempo of the last ten seconds of the mix is worked out (beats.js) and
//              a steady grid is nudged towards its beats. The grid predicts the next beats, carries on
//              through gaps, and only jumps when several readings in a row disagree with it. Every stem
//              keeps that one beat; one that plays clearly beside it (a bass on the off-beat) gets an offset.
//   peaks      every hit of a stem, decided 30 ms after it peaks; strengths on the scale of beats.js.
//   Follow     curves.js's: the stem's own left/right balance, smoothed over a third of a second.
//   Sections   the last 2 seconds against the 6 before them, in loudness and brightness. A clear change,
//              at least 8 seconds after the last one, moves the stem to the other side: wide when loud,
//              close in when quiet. It is therefore a second or two late - the change has to be heard first.
(function ssLive() {
'use strict';
const node = typeof module !== 'undefined' && typeof require === 'function';
const Beats = node ? require('./beats.js') : (typeof self !== 'undefined' ? self : window).SSBeats;

const FPS = Beats.FPS;                    // frames a second, everywhere in here
const VALUES = 4;                         // per stem and frame: onset strength, left rms, right rms, rms of the sample-to-sample change
const KEEP = 1200;                        // frames kept (12 s)
const WINDOW = 1000, WINDOW_MIN = 500;    // frames a beat analysis looks at
const EVERY = 50;                         // frames between two analyses of one source
const WANTED_S = 3;                       // a source is analysed until this long after it was last asked about
const RELATED = [1 / 3, 1 / 2, 2 / 3, 3 / 4, 4 / 3, 3 / 2, 2, 3];
const PEAK_AHEAD = 3, PEAK_BEFORE = 4, PEAK_GAP = 6;
const SENSE = [2.0, 1.2, 0.7];            // peak strength per beatSense: hits only / normal / everything
const MIN_ONSET = 0.1;                    // beats.js's MIN_ONSET_STD
const FOLLOW_SMOOTH = 33, FOLLOW_FRAME = 5;
const HALF = 50;                          // frames in half a second (Sections)
const SECTION_NOW = 4, SECTION_BEFORE = 12, SECTION_GAP = 16;     // in half seconds
const SECTION_NOVELTY = 1.5;

// Times in frames, rising; only the newest are kept, with a count of all there ever were.
class Times {
  constructor() { this.t = []; this.gone = 0; }
  add(t) { this.t.push(t); if (this.t.length > 400) { this.t.splice(0, 200); this.gone += 200; } }
  get last() { return this.t.length ? this.t[this.t.length - 1] : -Infinity; }
  // How many at or before t.
  upTo(t) {
    let i = this.t.length;
    while (i > 0 && this.t[i - 1] > t) i--;
    return i ? this.gone + i : this.gone;
  }
  since(t) { let n = 0; for (let i = this.t.length - 1; i >= 0 && this.t[i] >= t; i--) n++; return n; }
}

// The beat of the mix: `beat` is the time of one of its beats (any of them), `period` the distance to the next.
class Grid {
  constructor() { this.heardAt = -Infinity; this.stop(); }
  stop() { this.period = 0; this.beat = 0; this.odd = 0; this.confidence = 0; }
  set(period, beat) { this.period = period; this.beat = beat; this.odd = 0; }
  // Confirmed, a little off where it is kept: move towards it.
  nudge(period, beat) {
    let off = (beat - this.beat) / this.period;
    const beats = Math.round(off);
    off -= beats;
    this.beat += (beats + 0.5 * off) * this.period;       // and keep the anchor near, or the period's error adds up
    this.period += 0.3 * (period - this.period);
  }
  // The first beat after t, for a stem `shift` of a beat beside it.
  after(t, shift) { const b = this.beat + shift * this.period; return b + (Math.floor((t - b) / this.period) + 1) * this.period; }
}

// How well beats `period` frames apart fit an envelope when the newest lies at `last` (an index into o,
// not whole): the mean strength under them, the recent ones counting more.
function combAt(o, period, last) {
  let s = 0, w = 0, g = 1;
  for (let x = last; x >= 1 && g > 0.2; x -= period, g *= 0.92) {
    const i = Math.floor(x), f = x - i;
    if (i + 1 >= o.length) continue;
    s += g * (o[i] * (1 - f) + o[i + 1] * f); w += g;
  }
  return w ? s / w : 0;
}
// The best fit near a period; with `at` (a beat's index) only beats within `reach` periods of that one,
// and with `exact` at that very period.
function comb(o, near, at, reach, exact) {
  const n = o.length, best = { score: -1, period: near, last: n - 1 };
  for (let d = exact ? 0 : -0.02; d <= (exact ? 0 : 0.0201); d += 0.0025) {
    const period = near * (1 + d);
    for (let e = 0; e < period; e += 1) {
      const last = n - 2 - e;
      if (at !== undefined) { let off = (last - at) / period; off -= Math.round(off); if (Math.abs(off) > reach) continue; }
      const score = combAt(o, period, last);
      if (score > best.score) { best.score = score; best.period = period; best.last = last; }
    }
  }
  return best;
}

class Source {
  constructor(mix) {
    this.mix = mix;
    this.onset = new Float32Array(KEEP);
    this.beats = new Times();
    this.shift = 0; this.wantShift = 0; this.wantFor = 0;
    this.peaks = SENSE.map(() => new Times());
    this.lastPeak = -Infinity;
    this.std = 0; this.stdAt = -Infinity;
    this.analysedAt = -Infinity; this.askedAt = -Infinity;
    if (mix) return;
    this.l = new Float32Array(KEEP); this.r = new Float32Array(KEEP);
    this.bal = new Float32Array(KEEP);      // raw balance per frame
    this.az = new Float32Array(KEEP);       // smoothed, as an azimuth
    this.sum = 0; this.loudest = 0;
    this.eHalf = 0; this.dHalf = 0; this.halves = [];       // { loud, bright } per second, every half second
    this.prevE = null; this.prevD = 0;
    this.section = { az: 0, side: -1, at: -Infinity, n: 0 };
    this.nov = 0;
  }
}

class LiveMotion {
  constructor(names) { this.names = names; this.reset(); }
  reset() {
    this.frame = -1;
    this.offset = null;                     // timeline second minus wall second
    this.wall = -Infinity;
    this.sources = {};
    for (const n of this.names) this.sources[n] = new Source(false);
    this.sources.mix = new Source(true);
    this.grid = new Grid();
  }

  // One frame. i: its number since the start, 100 a second; lead: seconds until its middle is heard;
  // values: VALUES numbers for each name; wall: seconds on any steady clock.
  push(i, lead, values, wall) {
    if (i <= this.frame || i > this.frame + 2 * FPS) { if (this.frame >= 0 || i > 2 * FPS) this.reset(); this.frame = i - 1; }
    const heard = i / FPS - lead, off = heard - wall;
    if (this.offset === null || Math.abs(off - this.offset) > 0.25) this.offset = off;
    else this.offset += 0.02 * (off - this.offset);
    this.wall = wall;
    while (this.frame < i) { this.frame++; this._frame(this.frame, values); }   // a lost message: the same again
  }
  fresh(wall) { return wall - this.wall < 0.5; }
  // The moment of the timeline that is heard at this wall time, in frames.
  at(wall) { return this.offset === null ? 0 : (wall + this.offset) * FPS; }

  _frame(i, values) {
    const k = i % KEEP;
    let all = 0;
    this.names.forEach((name, s) => {
      const o = values[s * VALUES] || 0;
      all += o;
      const src = this.sources[name];
      src.onset[k] = o;
      this._curves(src, i, values[s * VALUES + 1] || 0, values[s * VALUES + 2] || 0, values[s * VALUES + 3] || 0);
    });
    this.sources.mix.onset[k] = all;
    let busy = false;                       // one heavy analysis a frame at most, the mix first
    for (const name of ['mix', ...this.names]) {
      const src = this.sources[name];
      if (i - src.askedAt > WANTED_S * FPS && !(name === 'mix' && this._anyWanted(i))) continue;
      this._peak(src, i);
      if (!busy && i - src.analysedAt >= EVERY && i >= WINDOW_MIN) { src.analysedAt = i; if (src.mix) this._tempo(src, i); else this._shift(src, i); busy = true; }
    }
  }
  _anyWanted(i) { return this.names.some((n) => i - this.sources[n].askedAt <= WANTED_S * FPS); }

  /* ---- beats ---- */
  _window(src, i, n) {
    const out = new Float32Array(n);
    for (let j = 0; j < n; j++) out[j] = src.onset[(i - n + 1 + j + KEEP) % KEEP];
    return out;
  }
  // The envelope as beats.js prepares it, and a little wider: a beat is rarely a whole number of frames apart.
  _envelope(src, i, n) {
    const o = Beats.prepare(this._window(src, i, n)), wide = new Float32Array(n);
    for (let j = 0; j < n; j++) wide[j] = 0.25 * o[Math.max(0, j - 1)] + 0.5 * o[j] + 0.25 * o[Math.min(n - 1, j + 1)];
    return { o, wide, quiet: !(o.rawStd >= MIN_ONSET) };
  }
  _tempo(src, i) {
    const n = Math.min(WINDOW, i + 1), from = i - n + 1, grid = this.grid;
    const { o, wide, quiet } = this._envelope(src, i, n);
    const { bpm, confidence } = quiet ? { bpm: 0, confidence: 0 } : Beats.estimateTempo(o, FPS, grid.period ? FPS * 60 / grid.period : 0);
    if (!bpm || confidence < 0.2) {                       // no pulse to hear: keep time for a while, then stop
      if (i - grid.heardAt > 8 * FPS) grid.stop();
      return;
    }
    grid.heardAt = i;
    grid.confidence += (grid.confidence ? 0.3 : 1) * (confidence - grid.confidence);
    const period = FPS * 60 / bpm, best = comb(wide, period);
    const ratio = grid.period ? period / grid.period : 0;
    const same = Math.abs(ratio - 1) < 0.05, related = RELATED.some((q) => Math.abs(ratio / q - 1) < 0.04);
    const here = same || related ? comb(wide, grid.period, grid.beat - from, 0.12) : null;
    if (same && here.score >= 0.7 * best.score) { grid.odd = 0; return grid.nudge(here.period, from + here.last); }
    // Somewhere else: believed when it lasts. Half, double or dotted time - what a breakdown often
    // sounds like - fits the beat that is running, so that is kept for longer.
    const patience = same ? 5 : !related ? 8 : confidence >= 0.8 ? 12 : 30;
    if (grid.period && ++grid.odd < patience) {
      if (related && here.score >= 0.5 * best.score) grid.nudge(here.period, from + here.last);
      return;
    }
    grid.set(best.period, from + best.last);
  }
  // Does this stem play beside the beat? Only when its hits are clearly stronger there, for three seconds.
  _shift(src, i) {
    const grid = this.grid;
    if (!grid.period) return;
    const n = Math.min(WINDOW, i + 1), from = i - n + 1, { wide, quiet } = this._envelope(src, i, n);
    if (quiet) return;
    const at = (shift) => comb(wide, grid.period, grid.beat + shift * grid.period - from, 0.08, true);
    const best = comb(wide, grid.period, undefined, 0, true), here = at(src.shift), on = src.shift ? at(0) : here;
    let want = src.shift;
    if (src.shift && on.score >= 0.75 * best.score) want = 0;
    else if (here.score < 0.5 * best.score) { want = (from + best.last - grid.beat) / grid.period; want -= Math.round(want); if (Math.abs(want) <= 0.08) want = 0; }
    if (want === src.shift) { src.wantFor = 0; return; }
    let d = want - src.wantShift; d -= Math.round(d);
    src.wantFor = Math.abs(d) < 0.1 ? src.wantFor + 1 : 1;
    src.wantShift = want;
    if (src.wantFor >= 6) { src.shift = want; src.wantFor = 0; }
  }
  // Beats up to t are settled: later readings only move the ones after it.
  _settle(src, t) {
    const g = this.grid, list = src.beats;
    if (g.period) {
      for (let b = g.after(Math.max(list.last + 0.5 * g.period, t - 1.5 * g.period), src.shift); b <= t; b += g.period) list.add(b);
    }
    return list.upTo(t);
  }

  /* ---- peaks ---- */
  _peak(src, i) {
    const c = i - PEAK_AHEAD;
    if (c < 100) return;
    if (i - src.stdAt >= 25) { src.stdAt = i; src.std = Beats.prepare(this._window(src, i, Math.min(800, i + 1))).rawStd; }
    if (src.std < MIN_ONSET || c - src.lastPeak < PEAK_GAP) return;
    const v = src.onset[c % KEEP];
    for (let j = c - PEAK_BEFORE; j <= i; j++) { const u = src.onset[j % KEEP]; if (j !== c && (u > v || (u === v && j < c))) return; }
    let mean = 0;
    const w = 25 + PEAK_AHEAD + 1;
    for (let j = i - w + 1; j <= i; j++) mean += src.onset[(j + KEEP) % KEEP] / w;
    const strength = (v - mean) / src.std;
    if (strength < SENSE[SENSE.length - 1]) return;
    src.lastPeak = c;
    SENSE.forEach((min, s) => { if (strength >= min) src.peaks[s].add(c); });
  }

  /* ---- Follow and Sections ---- */
  _curves(src, i, l, r, d) {
    const k = i % KEEP;
    src.l[k] = l; src.r[k] = r;
    let eL = 0, eR = 0;
    for (let j = 0; j < FOLLOW_FRAME && j <= i; j++) { const q = (i - j) % KEEP; eL += src.l[q] * src.l[q]; eR += src.r[q] * src.r[q]; }
    const total = eL + eR;
    src.loudest = Math.max(total, src.loudest * 0.9999);        // the loudest lately: halves in about 70 s
    const gate = src.loudest * 1e-4;
    const raw = total > gate && total > 1e-9 ? (Math.sqrt(eR) - Math.sqrt(eL)) / (Math.sqrt(eR) + Math.sqrt(eL)) * Math.min(1, total / (gate * 10)) : 0;
    src.sum += raw - (i >= FOLLOW_SMOOTH ? src.bal[(i - FOLLOW_SMOOTH) % KEEP] : 0);
    src.bal[k] = raw;
    if (i % KEEP === 0) { src.sum = 0; for (let j = 0; j < FOLLOW_SMOOTH && j <= i; j++) src.sum += src.bal[(i - j) % KEEP]; }   // no drift
    src.az[k] = 90 * Math.tanh(2 * src.sum / Math.min(i + 1, FOLLOW_SMOOTH)) / Math.tanh(2);

    src.eHalf += l * l + r * r; src.dHalf += d * d;
    if (i % HALF === HALF - 1) this._section(src, i);
  }
  _section(src, i) {
    const e = src.eHalf / HALF, d = src.dHalf / HALF;
    src.eHalf = src.dHalf = 0;
    if (src.prevE === null) { src.prevE = e; src.prevD = d; return; }
    const E = (e + src.prevE) / 2, D = (d + src.prevD) / 2;
    src.prevE = e; src.prevD = d;
    const h = src.halves, S = src.section;
    h.push({ loud: Math.log10(Math.sqrt(E) + 1e-5), bright: Math.log10(D / (E + 1e-12) + 1e-4) });
    if (h.length > 180) h.shift();          // a minute and a half
    const n = h.length;
    if (n < SECTION_NOW + 8) return;
    const part = (from, to, key) => { let s = 0; for (let j = from; j < to; j++) s += h[j][key]; return s / (to - from); };
    const spread = (key, least) => { const m = part(0, n, key); let s = 0; for (const x of h) s += (x[key] - m) * (x[key] - m); return Math.max(least, Math.sqrt(s / n)); };
    const b0 = Math.max(0, n - SECTION_NOW - SECTION_BEFORE), b1 = n - SECTION_NOW;
    const now = part(b1, n, 'loud');
    const nov = Math.hypot((now - part(b0, b1, 'loud')) / spread('loud', 0.12), (part(b1, n, 'bright') - part(b0, b1, 'bright')) / spread('bright', 0.1));
    const was = src.nov;
    src.nov = nov;
    // At the top of a change, or once it has lasted: not while it is still growing.
    if (nov < SECTION_NOVELTY || (nov > was && i - S.at < 60 * FPS && !(was >= SECTION_NOVELTY * 1.4)) || i - S.at < SECTION_GAP * HALF) return;
    const louds = h.map((x) => x.loud).sort((a, b) => a - b), lo = louds[Math.floor(0.05 * n)], hi = louds[Math.floor(0.95 * (n - 1))];
    const big = hi - lo > 0.1 ? Math.max(0, Math.min(1, (now - lo) / (hi - lo))) : 0.5;
    S.side = -S.side; S.at = i; S.n++;
    S.az = S.side * (20 + 130 * big);
  }

  /* ---- what the motion modes ask ---- */
  // Follow / Sections azimuth of a source at a moment of the timeline (frames), in degrees.
  curve(name, sections, t) {
    const src = this.sources[name];
    if (!src || src.mix || this.frame < 0) return 0;
    if (sections) return src.section.az;
    const i = Math.max(this.frame - KEEP + 1, 0, Math.min(this.frame, Math.floor(t)));
    return src.az[i % KEEP];
  }
  // How many beats (or, with peaks, hits at that sensitivity) of a source there were up to t.
  count(name, peaks, sense, t) {
    const src = this.sources[name];
    if (!src) return 0;
    src.askedAt = this.frame;
    return peaks ? src.peaks[sense].upTo(t) : this._settle(src, t);
  }
  // The beat as it is known now: its tempo, where in it t is (0..1), and how many there were.
  beat(t) {
    const g = this.grid, count = this.count('mix', false, 0, t);
    const into = g.period ? (t - g.beat) / g.period : 0;
    return { bpm: g.period ? FPS * 60 / g.period : 0, confidence: g.period ? g.confidence : 0, phase: into - Math.floor(into), count };
  }
  // Hits in the last ten seconds, per sensitivity.
  hits(name) { const src = this.sources[name]; return src ? src.peaks.map((p) => p.since(this.frame - 10 * FPS)) : [0, 0, 0]; }
}

// The four numbers per stem, from its samples: what livesep~ does in C (feature_frame in livesep~.c).
// One for each stem; push() hands back the frames completed by these samples, each [onset, l, r, d].
class FrameMeter {
  constructor(sampleRate) {
    this.env = new Beats.OnsetEnvelope(sampleRate);
    this.l = this.r = this.d = 0; this.n = 0; this.pl = 0; this.pr = 0;
  }
  push(L, R) {
    const env = this.env, out = [], one = new Float32Array(1);
    for (let i = 0; i < L.length; i++) {
      const l = L[i], r = R[i];
      this.l += l * l; this.r += r * r;
      this.d += ((l - this.pl) * (l - this.pl) + (r - this.pr) * (r - this.pr));
      this.pl = l; this.pr = r; this.n++;
      one[0] = 0.5 * (l + r);
      env.push(one);
      if (env.values.length) {
        out.push([env.values[0], Math.sqrt(this.l / this.n), Math.sqrt(this.r / this.n), Math.sqrt(this.d / this.n)]);
        env.values.length = 0;
        this.l = this.r = this.d = 0; this.n = 0;
      }
    }
    return out;
  }
}

const api = { FPS, VALUES, SENSE, LiveMotion, FrameMeter, Grid, Times, code: () => '(' + ssLive + ')();' };      // code: this file as text, for a worker (live.js)
if (node) module.exports = api;
else (typeof self !== 'undefined' ? self : window).SSLive = api;
})();
