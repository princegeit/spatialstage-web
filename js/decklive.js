// Songs that were never split, taken apart while they play. A stem of one on a slot: only what is about to be heard is made, a few
// seconds ahead of where the song under it is - separated, put into its tempo and key, handed over piece by piece. And the song that
// plays itself: into its four stems, just as it is. Nothing waits for a whole song.
// What was separated of a song for a slot stays (Shelf): put somewhere else it is heard from there at once, and it says how loud that stem is along its own
// song, for the screen. While nothing else is wanted the rest of it follows.
// One file for both rigs. It runs beside the page or the bridge (a worker here, a process there: bridge/deck_live.js),
// because it computes for a tenth of a second at a time.
//
//   const live = new Live(io)
//   live.now({ id, position, playing, t })    where the song that plays is; several times a second. t: when that was (s, as Date.now()), if it may come late
//   live.start({ k, run, name, stems, base, baseId, move, beats, tune, speed, ms, cells, lead })     name on deck k, stems (all six: the whole
//        song as it is) of it, over `base` (djmash.js look: info). beats, tune, speed, ms: as djmash.js placed() and layer() have them. move: where its first bar lies (missing: so that something
//        is heard from the next bar on that can be reached; everywhere: also before that, as far as the song goes). run: a number of its own. What deck k played goes on until
//        this is there. old: `move` may be from before the beat of `name` was known better (djmash.js again). after: not before that bar of the base; what comes before it is made only once the song has been there. lead: seconds that have to be there before the player starts to read
//   live.cells(k, cells)    live.keep(k, run)  only this run is still played (null: none)      live.free(k)  nothing else is wanted there      live.hint(name, stems)  may be asked for soon: what would be heard first
//        of these stems is separated already, so that it can begin at once
//   live.own({ run, id, name, have, from, lead, over, ahead })     all of the song `name` in its four stems, as it lies there itself: from where it plays (id: as now() calls it) on, then the rest.
//        have: [[from, to]] in samples: what is there already. from: where it will begin (s), as long as another song plays. lead: as above. over: by how many samples neighbours have
//        to overlap. ahead: only so many seconds ahead (0: all of it)
//   live.unown(run)         live.owned(run, have)  that much of it is still there
//
//   io.load(name)            async: { rate, frames, read(channel 0|1, from, n, out) }, all of the song
//   io.pieces([L, R], lead, stems, light)   async: { stem: [L, R] }, without the first `lead` samples (44.1 kHz); throws if it cannot. light: quicker, but less well
//   io.cannot()              async: why no stems can be had here, or ''
//   io.kept(name, value)     async: what is known of a song (JSON); value: keep it
//   io.heard(name, shelf)    more of it was separated: shelf.peaks { stem: Uint8Array, all }, PEAK_RATE a second, 0: not known yet. Without this nothing is kept
//   io.shelf(name, frames)   optional, async: { good, all, peaks, read(stem, at, n) -> [L, R], write(stem, at, [L, R]), close() } of what was kept some other time; null: only in memory
//   io.sound(k, run, at, [L, R])   of what the deck plays, from sample `at` of the song under it on. Neighbours overlap by
//                            HOP samples, in which one goes down as the other comes up: they are to be added.
//   io.own(run, at, { stem: [L, R] }, start, end)    the same of the song itself: its first and last XF samples go over from and into what is there, unless
//                            it is the start or the end of the song   io.told(run, { have, say, no })     no: why it cannot be done
//   io.tell(k, run, m)       { ready: { move, cells, shift, change, loose, stems, faint, from, a, z, f, P, edge } }: there is enough to start with, from the
//                            second `from` of the song under it on; a, z: of its own bars the first and the one after the last; f, P, edge, at: djmash.js known(); was: the place was from before, and is this one now; faint: hardly anything of
//                            that was found in it   { from: null }: after a jump, or with too little time, there is none   { join: true, from }: there is again   { say }   { error }
(function () {
  'use strict';
  const worker = typeof window === 'undefined' && typeof importScripts === 'function', node = !worker && typeof module !== 'undefined' && module.exports;
  if (worker) importScripts('djmash.js');
  const H = node ? require('./djmash.js') : self.SSDJMash, M = node ? require('./djmix.js') : self.SSDJMix;
  const RATE = 44100, HOP = 1024, SEEK = 512, XF = 1024, WARM = RATE >> 1;
  const FIRST_S = 1.6, PIECE_S = 3, AHEAD_S = 12, FLIGHT = 3, SOON_S = 3, SHORT_S = 1.5, TIGHT_S = 2.5, SAFE_S = 5, EASY_S = 6, TICK_MS = 100, NEWS_MS = 2000, PROBE_S = 1.2, KICK_S = 2, MOST_MS = 250, BEGIN_S = 24;
  const NAMES = { vocals: 'voice', drums: 'drums', bass: 'bass', other: 'melody' }, SPLITS = Object.keys(NAMES);
  const clock = () => Date.now() / 1000, breathe = () => new Promise((r) => setTimeout(r, 0));

  /* ---- what is to be known of a song first: its beat, its key, where there is something to hear ---- */

  const asShow = (mix) => ({ rate: mix.rate, frames: mix.frames, read(ch, from, n, out) { if (ch >> 1 === 5) mix.read(ch & 1, from, n, out); else out.fill(0, 0, n); } });
  const part = (mix, from, n) => [0, 1].map((c) => { const x = new Float32Array(n); mix.read(c, from, n, x); return x; });
  // All of it in one channel, at half the rate, as if it were the drums: enough to find a beat in, and much quicker.
  function plain(mix) {
    const frames = mix.frames >> 1, y = new Float32Array(frames), N = 1 << 15, L = new Float32Array(N), R = new Float32Array(N);
    for (let at = 0; at + 1 < mix.frames; at += N) { const n = Math.min(N, mix.frames - at); mix.read(0, at, n, L); mix.read(1, at, n, R); for (let i = 0; i + 1 < n; i += 2) y[(at + i) >> 1] = (L[i] + L[i + 1] + R[i] + R[i + 1]) / 2; }
    return { one: true, rate: mix.rate / 2, frames, read(ch, from, n, out) { out.fill(0, 0, n); if (ch !== 2) return; const a = Math.max(0, from), b = Math.min(frames, from + n); if (b > a) out.set(y.subarray(a, b), a - from); } };
  }
  // Where the low end comes in for good (s): louder than half of what it usually is, for eight seconds.
  function lowEnd(mix) {
    const RATE = mix.rate, step = RATE / 10, n = Math.floor(mix.frames / step), e = new Float32Array(n), x = new Float32Array(step), k = 1 - Math.exp(-2 * Math.PI * 130 / RATE); if (n < 160) return 0;
    let a = 0, b = 0; for (let i = 0; i < n; i++) { mix.read(2, i * step, step, x); let s = 0; for (let j = 0; j < step; j++) { a += k * (x[j] - a); b += k * (a - b); s += b * b; } e[i] = Math.sqrt(s); }
    const usual = [...e].sort((p, q) => p - q)[Math.floor(n * 0.75)] / 2; let on = 0;
    for (let i = 0; i < n; i++) { on = 0; for (let j = i; j < Math.min(n, i + 80); j++) if (e[j] > usual) on++; if (on >= 66 && e[i] > usual) return i / 10; i += on < 40 ? 4 : 0; }
    return n / 30;
  }
  function loudness(mix) {
    const N = 1 << 15, ear = new H.Ear(mix.rate), src = asShow(mix), x = new Float32Array(N); let peak = 0;
    for (let c = 0, step = Math.max(N * 4, Math.floor(mix.frames / 60)); c * step + N <= mix.frames; c++) { ear.push(src, c * step, N); mix.read(c & 1, c * step, N, x); for (let i = 0; i < N; i += 3) { const v = Math.abs(x[i]); if (v > peak) peak = v; } }
    const e = ear.done(); return { rms: e.rms, key: e.key, peak };
  }
  const rmsOf = (x) => { let s = 0; for (let i = 0; i < x.length; i += 3) s += x[i] * x[i]; return Math.sqrt(s * 3 / x.length); };

  /* ---- what was separated already ---- */

  const joined = (l) => { const o = []; for (const [a, b] of l.map((x) => x.slice()).sort((p, q) => p[0] - q[0])) { const e = o[o.length - 1]; if (e && a <= e[1]) e[1] = Math.max(e[1], b); else o.push([a, b]); } return o; };
  const without = (l, cut) => cut.reduce((o, [x, y]) => o.flatMap(([a, b]) => (y <= a || x >= b ? [[a, b]] : [[a, x], [y, b]].filter(([p, q]) => q > p))), l);
  // In whole numbers: half of what the calculation has.
  function memory(frames) {
    const by = {}; return {
      read(s, at, n) { const x = by[s], o = [new Float32Array(n), new Float32Array(n)]; if (x) for (let i = Math.max(0, -at), e = Math.min(n, frames - at); i < e; i++) { o[0][i] = x[2 * (at + i)] / 32768; o[1][i] = x[2 * (at + i) + 1] / 32768; } return o; },
      write(s, at, [L, R]) { const x = by[s] || (by[s] = new Int16Array(2 * frames)); for (let i = 0; i < L.length; i++) { x[2 * (at + i)] = Math.max(-32768, Math.min(32767, Math.round(L[i] * 32768))); x[2 * (at + i) + 1] = Math.max(-32768, Math.min(32767, Math.round(R[i] * 32768))); } }, close() {},
    };
  }
  // The stems of a song as far as they are there, along itself. good: made well; all: also what was made in a hurry, less well: that is done again when there is time.
  class Shelf {
    constructor(frames, store) { this.frames = frames; this.store = store || memory(frames); this.good = (store && store.good) || {}; this.all = (store && store.all) || {}; this.peaks = (store && store.peaks) || {}; }
    has(s, from, n, light) { const a = Math.max(0, from), b = Math.min(this.frames, from + n); return b <= a || ((light ? this.all : this.good)[s] || []).some(([x, y]) => x <= a && y >= b); }
    // What is missing of these stems: [from, to] of the first of them, from `at` on: up to `end`, or else (none) also what comes before.
    hole(stems, at, end) { for (const s of stems) { const l = without([[0, this.frames]], this.all[s] || []), h = l.find(([a, b]) => b > at + RATE / 10 && !(a >= end - RATE / 10)) || (end === undefined && l[0]); if (h) return h[0] < at && h[1] > at + RATE / 10 ? [at, h[1]] : h; } return null; }
    put(s, at, y, light) {
      const all = this.all[s] || [], good = this.good[s] || [], k = RATE / H.PEAK_RATE, w = this.peaks[s] || (this.peaks[s] = new Uint8Array(Math.ceil(this.frames / k) + 1)), on = (a, b) => all.some(([x, z]) => x <= a && z >= b), end = Math.min(this.frames, at + y[0].length), from = Math.max(0, at);
      if (end - from < 2 * XF) return;
      // What is good already stays; into it, and into whatever is there, it goes over within XF samples.
      for (const [a, b] of light ? without([[from, end]], good).map(([p, q]) => [Math.max(from, p - XF), Math.min(end, q + XF)]) : [[from, end]]) {
        const x = y.map((c) => c.slice(a - at, b - at)), n = b - a, m = Math.min(XF, n >> 1);
        if (a > 0 && on(a, a + m)) this.store.read(s, a, m).forEach((o, c) => { for (let i = 0; i < m; i++) x[c][i] = o[i] + (x[c][i] - o[i]) * (i + 0.5) / m; });
        if (b < this.frames && on(b - m, b + 1)) this.store.read(s, b - m, m).forEach((o, c) => { for (let i = 0; i < m; i++) x[c][n - m + i] += (o[i] - x[c][n - m + i]) * (i + 0.5) / m; });
        this.store.write(s, a, x); for (let i = Math.floor(a / k); i <= Math.floor((b - 1) / k); i++) if (!w[i]) w[i] = 1; H.peaks(w, a, x[0], x[1], n, k);
      }
      this.all[s] = joined([...all, [from, end]]); if (!light) this.good[s] = joined([...good, [from, end]]);
    }
  }

  class Song {
    constructor(live, name) { this.live = live; this.io = live.io; this.name = name; this.mix = null; this.facts = null; this.shelf = null; }
    open() { return this.opening || (this.opening = this.io.load(this.name).then((m) => { this.mix = m; return this; })); }
    plain() { return this.all || (this.all = plain(this.mix)); }
    // These stems of it, from there on. kept (of the promise): nothing had to be separated for that.
    pieces(from, n, stems, light) {
      const k = this.shelf, lack = k ? stems.filter((s) => !k.has(s, from, n, light)) : stems, out = {}; for (const s of stems) if (!lack.includes(s)) out[s] = k.store.read(s, from, n); if (!lack.length) return Object.assign(Promise.resolve(out), { kept: true });
      return this.io.pieces(part(this.mix, from - WARM, n + WARM), WARM, lack, light).then((y) => { if (k && this.shelf === k) { try { for (const s of lack) k.put(s, from, y[s], light); this.news(); } catch (e) { this.shelf = null; } } return Object.assign(out, y); });
    }
    // For a slot: what was separated of it before, and how loud all of it is.
    shelve() { return this.shelving || (this.shelving = this._shelve().catch(() => {})); }
    async _shelve() {
      if (!this.io.heard) return; await this.open(); const { mix } = this, k = new Shelf(mix.frames, this.io.shelf ? await this.io.shelf(this.name, mix.frames) : null); this.shelf = k; if (k.peaks.all) return this.news();
      const step = RATE / H.PEAK_RATE, w = new Uint8Array(Math.ceil(mix.frames / step) + 1), N = 1 << 16, x = [0, 1].map(() => new Float32Array(N));
      setTimeout(async () => { try { for (let at = 0, c = 0; at < mix.frames; at += N) { const n = Math.min(N, mix.frames - at); x.forEach((y, q) => mix.read(q, at, n, y)); H.peaks(w, at, x[0], x[1], n, step); if (++c % 8 === 0) await breathe(); } k.peaks.all = w; this.news(); } catch (e) { /* closed meanwhile */ } }, 0);
    }
    news() { if (this.telling || !this.shelf) return; this.telling = setTimeout(() => { this.telling = null; this.told = clock(); if (this.shelf) this.io.heard(this.name, this.shelf); }, Math.max(150, NEWS_MS - 1000 * (clock() - (this.told || 0)))); }
    close() { const { mix, shelf } = this; if (this.telling) { clearTimeout(this.telling); this.telling = null; if (shelf) this.io.heard(this.name, shelf); } this.shelf = null; if (shelf && shelf.store.close) shelf.store.close(); if (mix && mix.close) mix.close(); }
    // A moment of it, to know it better: before what has enough in hand, if somebody waits for this song.
    listen(from, n, stems) { return new Promise((ok, no) => { this.live.queue.push({ left: () => (this.live.all().some((r) => r.name === this.name && !r.ready) ? SOON_S : EASY_S), send: () => this.pieces(from, n, stems).then(ok, no) }); this.live.feed(); }); }
    // The beat of all of it; the drums alone, of a few seconds, say what is a kick: a bass between the kicks sounds just like one.
    know(can) { if (this.knowing && (this.able || !can)) return this.knowing; this.able = can; const k = this.knowing = this._know(can).catch((e) => { if (this.knowing === k) this.knowing = null; throw e; }); return k; }
    async _know(can) {
      await this.open(); const had = await this.io.kept(this.name), old = !!had && had.tried !== H.TRIED && (!!had.beat.at || had.beat.edge - had.low > 20); if (had && !old && (had.sure || !can)) return (this.facts = had);
      const mix = this.mix, all = this.plain(), low = lowEnd(all), n = KICK_S * RATE; let kick = null;
      // The drums alone of 6 s from there on (null: they cannot be had).
      const drumsAt = (t) => {
        const from = Math.max(0, Math.min(Math.floor(t * RATE), mix.frames - 3 * n));
        return Promise.all([0, 1, 2].map((i) => this.listen(from + i * n, n, ['drums']))).then((p) => ({ from: from / RATE, rate: RATE, frames: 3 * n, read(ch, a, m, out) { out.fill(0, 0, m); for (let i = 0; i < 3; i++) { const x = p[i].drums[ch & 1], o = i * n, s = Math.max(a, o), e = Math.min(a + m, o + n); if (e > s) out.set(x.subarray(s - o, e - o), s - a); } } }), () => null);
      };
      if (can) { kick = drumsAt(low); await breathe(); }
      const m0 = M.measure(all, {}); await breathe(); const loud = loudness(mix); await breathe();
      let m = H.kicked(all, m0, kick && await kick);
      // No drums there yet, under a bass that begins long before them: once more where all of it has its beat, else well inside.
      if (can && m.bIn === m0.bIn) { const t = m0.bIn && m0.bIn.edge > low + 6 ? m0.bIn.edge : mix.frames / RATE * 0.4; if (Math.abs(t - low) > 6) m = H.kicked(all, m0, await drumsAt(t)); }
      const s = H.steady(m), b = s ? { P: s.P, edge: s.edge } : H.follow(all, m); this.all = null;
      const f = this.facts = H.renewed(Object.assign({ beat: b, low, sure: !!can, heard: (had && had.heard) || {}, tried: H.TRIED }, loud), old ? had.beat : had && had.was, Math.floor(H.barOf(b, mix.frames / RATE))); this.io.kept(this.name, f); return f;
    }
    // Where it begins if it may begin where it wants: at the bar in which `spot` lies, a moment sooner (in samples).
    first(G, spot) { return Math.max(0, Math.floor(H.barTime(G, Math.ceil(H.barOf(G, spot) - 0.1)) * RATE) - (RATE >> 3)); }
    // A place (s) where one of these stems is heard, or null: a second here and there, until there is one.
    find(stems) { const key = stems.join(), f = this.finding || (this.finding = {}); return f[key] || (f[key] = this._find(stems, key).catch((e) => { delete f[key]; throw e; })); }
    async _find(stems, key) {
      await this.open(); const mix = this.mix, len = Math.min(mix.frames / RATE, 600), had = this.facts || await this.io.kept(this.name); if (had && had.heard && key in had.heard) return had.heard[key];
      const voice = stems[0] === 'vocals', n = Math.floor(PROBE_S * RATE), low = voice ? 0 : (had ? had.low : lowEnd(this.plain())) + 1; let at = null; if (this.facts) this.all = null;
      const rounds = voice ? [[0.25, 0.4, 0.55], [0.33, 0.7, 0.48], [0.15, 0.62, 0.8], [0.2, 0.36, 0.9]] : [[low / len], [0.35, 0.6, 0.8]];
      for (const r of rounds) {
        const got = await Promise.all(r.map(async (q) => { const t = Math.max(0, Math.min(q * len, len - PROBE_S - 1)), from = Math.floor(t * RATE), p = await this.listen(from, n, stems), all = rmsOf(part(mix, from, n)[0]); return { t, v: Math.max(...stems.map((s) => rmsOf(p[s][0]))), all }; }));
        const best = got.filter((g) => g.v > 0.006 && g.v > 0.12 * g.all).sort((a, b) => b.v / b.all - a.v / a.all)[0]; if (best) { at = best.t; break; }
      }
      const keep = () => { if (this.facts) { this.facts.heard[key] = at; this.io.kept(this.name, this.facts); } }; if (this.facts) keep(); else if (this.knowing) this.knowing.then(keep, () => {});
      return at;
    }
  }

  /* ---- what a deck plays of it ---- */

  // One kind of stems on their way into the tempo: short pieces, laid where the wave goes on best (as djmash.js stretch), one
  // after the other. S: the sound separated so far, in the song's own samples from `from` on.
  class Lane {
    constructor(stems, k, plain) { this.stems = stems; this.k = k; this.plain = plain; this.last = null; }     // every k-th sample; plain: no search, it fits as it is
    begin(from) { this.from = from; this.S = [new Float32Array(0), new Float32Array(0)]; this.n = 0; this.last = null; }
    add(p, old) {                                             // XF samples more than it goes on by: they are blended into the next; old: nothing before this is needed any more
      const n = p[0].length, at = Math.max(0, this.n - XF), drop = Math.max(0, Math.min(at, old - this.from));
      this.S = this.S.map((s, c) => { const o = new Float32Array(at - drop + n); o.set(s.subarray(drop, this.n)); const x = p[c]; for (let i = 0; i < n; i++) { const j = at - drop + i; o[j] = this.n && i < XF ? o[j] * (1 - i / XF) + x[i] * (i / XF) : x[i]; } return o; });
      this.from += drop; this.n = at - drop + n;
    }
    end() { return this.from + this.n - XF; }
    // [L, R] of n samples from p on, counted in every k-th sample.
    cut(p, n) {
      const { k, from } = this; return this.S.map((x) => { const y = new Float32Array(n), N = this.n;
        for (let i = 0; i < n; i++) { const q = (p + i) * k - from, j = Math.floor(q), f = q - j; if (j < 1 || j + 2 >= N) { y[i] = j >= 0 && j < N ? x[j] : 0; continue; } if (f < 1e-9) { y[i] = x[j]; continue; } const y0 = x[j - 1], y1 = x[j], y2 = x[j + 1], y3 = x[j + 2], c1 = 0.5 * (y2 - y0), c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2), c2 = y0 - y1 + c1 - c3; y[i] = ((c3 * f + c2) * f + c1) * f + y1; }
        return y; });
    }
  }
  const WIN = new Float32Array(2 * HOP); for (let i = 0; i < 2 * HOP; i++) WIN[i] = 0.5 - 0.5 * Math.cos(Math.PI * i / HOP);
  function like(x, a, y, b, n, step) { let s = 0, e = 1e-9; for (let i = 0; i < n; i += step) { s += x[a + i] * y[b + i]; e += y[b + i] * y[b + i]; } return s / Math.sqrt(e); }
  const mono = ([L, R]) => { const m = new Float32Array(L.length); for (let i = 0; i < m.length; i++) m[i] = L[i] + R[i]; return m; };
  // Lays the next piece of `lane` at out[at..at + 2 HOP); want: where in the song that is by the beat.
  function lay(lane, want, out, at) {
    let s = Math.round(want), y;
    if (lane.plain) { if (lane.last !== null && Math.abs(lane.last + HOP - s) <= 2) s = lane.last + HOP; y = lane.cut(s, 2 * HOP); } else {
      const wide = lane.cut(s - SEEK - 8, 2 * HOP + 2 * SEEK + 16); let d = 0;
      if (lane.last !== null) {
        const on = mono(lane.cut(lane.last + HOP, HOP)), w = mono(wide), low = (x, n) => { const o = new Float32Array(n); for (let i = 0; i < 8 * n; i++) o[i >> 3] += x[i]; return o; }, a = low(on, HOP >> 3), b = low(w, w.length >> 3); let best = 1e-6, near = null;
        for (let j = 0; j <= SEEK >> 2; j++) { const v = like(a, 0, b, j, HOP >> 3, 1); if (v > best) { best = v; near = 8 * j; } }
        if (near !== null) { let fine = -Infinity; for (let j = Math.max(0, near - 8); j <= Math.min(2 * SEEK + 16, near + 8); j++) { const v = like(on, 0, w, j, HOP, 2); if (v > fine) { fine = v; d = j - SEEK - 8; } } }
      }
      y = wide.map((x) => x.subarray(d + SEEK + 8, d + SEEK + 8 + 2 * HOP)); s += d;
    }
    for (let c = 0; c < 2; c++) { const o = out[c], x = y[c]; for (let i = 0; i < 2 * HOP; i++) o[at + i] += x[i] * WIN[i]; }
    lane.last = s;
  }

  class Run {
    constructor(live, o) { Object.assign(this, o); this.live = live; this.have = []; this.lanes = []; this.flight = 0; this.ready = false; this.off = false; this.turn = 0; }
    tell(m) { if (!this.off) this.live.io.tell(this.k, this.run, m); }
    say(text) { if (text !== this.said) { this.said = text; this.tell({ say: text }); } }
    // Sound of deck k from this moment (s) on: before the bar `after`, only once the song was there.
    held(p) { if (!this.afterAt || this.reached) return p; if (p >= this.afterAt - 0.05) { this.reached = true; return p; } return this.afterAt; }
    here() { const n = this.live.at; return n.id === this.baseId ? { p: n.position + (n.playing ? Math.min(3, clock() - n.t) * (n.rate || 1) : 0), playing: n.playing } : { p: 0, playing: false }; }
    async begin() {
      const io = this.live.io, song = this.song = this.live.song(this.name); this.say('Opening it…'); await song.open(); if (this.off) return; await song.shelve(); if (this.off) return;
      let faint = '', stems = this.stems.filter((s) => SPLITS.includes(s)); const all = stems.length === SPLITS.length || this.stems.length > SPLITS.length, no = await io.cannot(); if (this.off) return;
      if (all) stems = []; else if (no) throw new Error(no);
      this.say('Finding its beat…');
      const finding = stems.length ? song.find(stems) : null; if (finding) finding.catch(() => {}); const f = await song.know(!no); if (this.off) return;
      let spot = f.low;
      if (finding) { this.say(`Listening for the ${stems.map((s) => NAMES[s]).join(' and ')}…`); const t = await finding; if (this.off) return; if (t === null) faint = `hardly any ${stems.map((s) => NAMES[s]).join(' or ')} was found in it`; else spot = t; }
      this.arrange(stems, faint, f, spot); this.step(); this.live.feed();
    }
    // Whether what is heard next was separated before: from second p of the song under it on, as long as the player wants to have.
    there(p) { const { shelf } = this.song, R = this.base.rate, a = Math.floor(this.when(p * R) * RATE) - (RATE >> 3), n = Math.ceil(this.when((p + this.lead + 2) * R) * RATE) - a; return !!shelf && this.split.every((s) => shelf.has(s, a, n, true)); }
    // So far ahead of the song it begins: as long as it takes until there is enough of it, and at once where nothing has to be separated.
    hop(p) { return !this.split.length || this.there(p + 0.5) ? 0.5 : this.jump; }
    // stems: to be separated; none: all of it as it is.
    arrange(stems, faint, f, spot) {
      const song = this.song; this.lanes = []; this.split = stems; this.jump = stems.length ? this.live.jump + this.live.all().filter((r) => r !== this && !r.ready).length / 2 : 0.5; const B = this.base.beat, G = this.G = f.beat, speed = this.speed || 1, { r, f: fold } = H.nearest(B, G, speed); this.fold = fold; this.late = (this.ms || 0) / 1000; const loose = !!(B.at || G.at), near = Math.abs(Math.log(r)) <= Math.log(1 + H.MAX_STRETCH);
      const { p } = this.here(), was = this.old && Number.isFinite(this.move) ? f.was : null; if (was) this.move = H.again(B, was, G, this.move, Number.isInteger(this.after) ? this.after : Math.ceil(H.barOf(B, p)), speed);
      if (stems.length && song.shelf && stems.every((s) => song.shelf.has(s, song.first(G, spot), (this.lead + 2) * RATE, true))) this.jump = 0.5;
      if (!Number.isFinite(this.move)) { this.from = Math.max(Math.ceil(H.barOf(B, p + (this.here().playing ? this.jump : 0)) - 0.02), Number.isInteger(this.after) ? this.after : -Infinity); this.move = this.from - Math.round(Math.ceil(H.barOf(G, spot) - 0.1) / fold) + (this.beats || 0) / 4; }
      const only = stems.length === 1 && stems[0] === 'drums', shift = only ? 0 : Number.isInteger(this.tune) ? this.tune : H.shiftFor(this.base.key, f.key);
      const bars = B.at ? B.at.length - 1 : Math.max(0, Math.floor(H.barOf(B, this.base.frames / this.base.rate))), a = Math.ceil(H.barOf(G, 0) - 0.05), z = Math.floor(H.barOf(G, song.mix.frames / RATE)), end = Math.floor(z / fold + this.move), first = Math.ceil(a / fold + this.move - 0.05);
      if (Number.isInteger(this.after) && this.everywhere) this.afterAt = Math.max(0, H.barTime(B, Math.max(first, this.after)));
      // Before the first bar of the song (counted backwards from there) it is heard from bar early[0] to early[1]; from there on it is written bar by bar.
      this.early = (this.bars ? (this.bars[0] === '1' ? [first, end] : [0, 0]) : [Math.max(first, this.everywhere ? -Infinity : this.from || 0), end]).map((b) => Math.min(0, b));
      if (!this.bars) this.bars = Array.from({ length: bars }, (_, b) => (b >= Math.max(first, this.everywhere ? 0 : this.from || 0) && b < end ? '1' : '0')).join('');
      // Drums go faster or slower like a record if they need not go far, the rest keeps its pitch.
      const scale = RATE / this.base.rate, add = (st, q, plain) => { if (st.length || !stems.length) this.lanes.push(new Lane(st, q * scale, plain)); };
      if (stems.length) { const d = stems.filter((s) => s === 'drums'), o = stems.filter((s) => s !== 'drums'); if (d.length) add(d, loose || !near ? 1 : r, !loose && near); if (o.length) add(o, Math.pow(2, shift / 12), !loose && !shift && Math.abs(r - 1) < 1e-7); } else add([], Math.pow(2, shift / 12), !loose && !shift && Math.abs(r - 1) < 1e-7);
      this.gain = Math.min(Math.max(0.5, Math.min(2, this.base.rms / (f.rms || 1))), 0.98 / (f.peak || 1));
      this.result = { move: this.move, cells: this.bars, shift, change: r - 1, loose, stems: stems.length ? stems : M.STEMS.slice(), faint, first, last: end, a, z, f: fold / speed, P: G.at ? undefined : G.P, edge: G.at ? undefined : G.edge, at: G.at, was: !!was };
      this.say(stems.length ? `Taking out the ${stems.map((s) => NAMES[s]).join(' and ')}…` : 'Bringing it in…');
    }
    // Seconds into its song at a sample of the song under it.
    when(i) { return H.barTime(this.G, (H.barOf(this.base.beat, i / this.base.rate - this.late) - this.move) * this.fold); }
    // The next moment from p on at which this deck is heard, or null.
    next(p) { const B = this.base.beat, b = H.barOf(B, p), [x, y] = this.early; if (x < y && b < y) return Math.max(p, H.barTime(B, x)); const n = this.bars.indexOf('1', Math.max(0, Math.floor(b))); return n < 0 ? null : Math.max(p, H.barTime(B, n)); }
    // Starts making it from here on, or, where something is there already, from the end of that.
    restart(t) {
      const R = this.base.rate; const s = Math.max(0, Math.floor(t * R / HOP) * HOP), on = this.have.find(([a, b]) => s >= a && s <= b); this.at = on ? on[1] : s; this.start = on ? on[0] : s; this.begun = clock(); this.room = Math.max(0, this.start / R - this.here().p); this.turn++; this.made = false; this.flight = 0; this.sent = this.gets = 0; this.waiting = new Map();
      this.asks = Math.floor(this.when(this.at) * RATE) - (RATE >> 3); for (const l of this.lanes) l.begin(this.asks);
    }
    step() {
      this.wants = false; if (this.off || !this.result) return; const R = this.base.rate, { p, playing } = this.here(), now = clock();
      const jumped = this.p !== undefined && Math.abs(p - this.p - (playing && this.playing ? now - this.t : 0)) > 0.4; this.p = p; this.t = now; this.playing = playing;
      const need = this.next(this.held(p)); if (need === null || (this.ready && need > p + AHEAD_S)) return;
      const limit = this.limit(), over = (t) => { const s = this.have.find(([a, b]) => t * R >= a - HOP && t * R < b - HOP); return s ? { end: s[1] / R, whole: s[1] >= limit } : null; };
      let c = over(need); const near = this.at !== undefined && this.at / R >= need - (this.flight && this.at / R + this.on() > need + 1 ? 5 : 1) && this.start / R <= need + this.room + 1, met = near && this.have.some(([a, b]) => this.at >= a && this.at < b), going = c ? this.at !== undefined && Math.abs(this.at / R - c.end) < 0.1 : near && !met;
      if (!going && !(c && c.whole)) { const hop = playing && !c && !met ? this.hop(p) : 0; this.restart(c ? c.end : met ? this.at / R : Math.max(need, p + hop)); }
      if (!(c && c.whole)) this.make();
      if (this.off) return;
      // From where on there is something, or will be.
      const from = c || this.at === undefined ? need : Math.max(need, this.start / R); c = over(from); const ahead = c ? c.end - Math.max(from, p) : 0;
      // The player reads that much ahead. What was not there by then it plays as silence, until it is told to look again.
      if (this.ready && !this.thin && from < p + this.lead * 0.85 && (!c || (!c.whole && c.end < p + this.lead * 0.85))) { this.thin = now; this.tell({ from: null }); if (!jumped) this.jump = Math.min(10, this.jump * 1.3); }
      if (c && (c.whole || ahead >= this.lead + (this.made ? Math.min(2, this.live.took) : 0))) {
        // So long it took until there was enough: so far ahead of the song it begins the next time.
        if (this.begun && this.made) { this.jump = Math.max(0.5, Math.min(10, 0.2 + clock() - this.begun)); this.live.jump = Math.max(1, this.jump); } this.begun = 0;
        if (!this.ready) { this.ready = true; this.said = ''; this.tell({ ready: Object.assign(this.result, { from }) }); } else if (this.thin) { this.thin = 0; this.say(''); this.tell({ join: true, from }); }
      } else if (this.thin && now - this.thin > 5) this.say('The PC is busy with something else: a moment…');
    }
    limit() { return Math.min(this.base.frames, H.barTime(this.base.beat, this.bars.lastIndexOf('1') + 1 || this.early[1]) * this.base.rate); }
    // Seconds that are asked for, but not laid out yet.
    on() { return (this.asks - Math.floor(this.when(this.at) * RATE)) / RATE; }
    // In how many seconds the next piece has to be there; null: none is wanted now. Whoever is waited for comes before those who have some in hand.
    get open() { return !this.off && this.wants && this.asks < this.stop; }
    left() {
      if (!this.open) return null; const on = this.on(); this.hand = this.at / this.base.rate - this.here().p + on - this.lead;
      return this.hand + this.lead >= AHEAD_S ? null : this.ready ? this.hand : SOON_S + on / 2;
    }
    // Asks for the next piece: short ones first. Who plays the same place of the same song gets its stems out of the same piece. With little time left it is made less well, but in time.
    send() {
      const song = this.song, from = this.asks, early = this.sent < FLIGHT || this.hand < SHORT_S, n = Math.floor((early ? FIRST_S : PIECE_S) * RATE); this.light = early || this.hand < (this.light ? SAFE_S : TIGHT_S);
      if (!this.split.length) { const got = this.take(from, n); return Promise.resolve().then(() => got([part(song.mix, from, n + XF)])); }
      const all = [this, ...this.live.all().filter((r) => r !== this && r.song === song && r.open && r.split.length && r.asks >= from && r.asks < from + n - RATE / 2)], gets = all.map((r) => r.take(from, n));
      const q = song.pieces(from, n + XF, SPLITS.filter((s) => all.some((r) => r.split.includes(s))), this.light); if (!q.kept) for (const r of all) r.made = true;
      return Object.assign(q.then((y) => () => gets.forEach((g) => g(y)), (e) => { for (const r of all) if (!r.off) r.fail(e); }), { kept: q.kept });
    }
    // The piece from `from` on is also this one's next: what to do with it once it is there.
    take(from, n) {
      const turn = this.turn, i = this.sent++, cut = this.asks - from; this.asks = from + n; this.flight++;
      return (y) => {
        if (turn !== this.turn || this.off) return; this.flight--;
        this.waiting.set(i, Array.isArray(y) ? y : this.lanes.map((l) => l.stems.slice(1).reduce((o, s) => { o.forEach((a, c) => { const b = y[s][c]; for (let q = 0; q < a.length; q++) a[q] += b[q + cut]; }); return o; }, y[l.stems[0]].map((x) => x.slice(cut)))));
        while (this.waiting.has(this.gets)) { const z = this.waiting.get(this.gets); this.waiting.delete(this.gets++); const old = this.when(this.at) * RATE - RATE / 4; this.lanes.forEach((l, j) => l.add(z[j], Math.floor(l.last === null ? old : Math.min(old, l.last * l.k - RATE / 4)))); } this.step();
      };
    }
    make() {
      const R = this.base.rate, song = this.song, t0 = Date.now(), met = Math.min(this.limit(), ...this.have.filter(([a]) => a >= this.at && a > this.start).map(([a]) => a)); if (this.at >= met) return;
      // All of it as it is only has to be read; the rest is asked for in turn (Live.feed).
      const stop = this.stop = Math.min(song.mix.frames, Math.ceil(this.when(met) * RATE) + RATE / 4); this.wants = true; if (!this.split.length) while (this.flight < FLIGHT && this.left() !== null) this.send();
      // What is there goes into the tempo.
      while (this.at < met) {
        const lane = this.lanes[0], enough = (i) => this.lanes.every((l) => (Math.round(this.when(i) * RATE / l.k) + 2 * HOP + SEEK + 16) * l.k + 4 < l.end()); let n = 0;
        while (n < 32 && this.at + n * HOP < met && (enough(this.at + n * HOP) || lane.end() >= stop - 1)) n++;
        if (!n || (n < 8 && this.at + n * HOP < met && this.flight)) break;
        const out = [0, 1].map(() => new Float32Array((n + 1) * HOP));
        for (let i = 0; i < n; i++) { const w = this.when(this.at + i * HOP) * RATE; for (const l of this.lanes) lay(l, w / l.k, out, i * HOP); }
        for (const x of out) for (let i = 0; i < x.length; i++) x[i] = Math.max(-0.98, Math.min(0.98, x[i] * this.gain));
        this.live.io.sound(this.k, this.run, this.at, out); const a = this.at; this.at += n * HOP; this.mark(a, this.at);
        if (Date.now() - t0 > MOST_MS) { setTimeout(() => this.step(), 0); break; }
      }
    }
    mark(a, b) { const l = this.have.filter(([x, y]) => { if (y < a || x > b) return true; a = Math.min(a, x); b = Math.max(b, y); return false; }); l.push([a, b]); this.have = l; }
    fail(e) { if (this.off) return; this.tell({ error: e.message || String(e) }); this.off = true; }
  }

  /* ---- the song that plays, in its own stems ---- */

  class Own {
    constructor(live, o) { Object.assign(this, { have: [], lead: 0.5, over: XF, ahead: 0 }, o); this.live = live; this.out = []; this.took = 1; this.asked = 0; this.off = false; }
    tell(m) { if (!this.off) this.live.io.told(this.run, m); }
    async begin() { const io = this.live.io, no = await io.cannot(); if (this.off) return; if (no) { this.tell({ no }); this.live.unown(this.run); return; } const song = this.song = this.live.song(this.name); await song.open(); this.step(); this.live.feed(); }
    here() { const n = this.live.at, on = n.id === this.id; return { p: on ? n.position + (n.playing ? Math.min(3, clock() - n.t) * (n.rate || 1) : 0) : this.from || 0, playing: on && n.playing }; }
    // The first stretch from `from` on that is not there: [from, to, does it go on from something], or null.
    gap(l, from, end) { let on = false; for (const [a, b] of l) { if (b <= from) continue; if (a > from) return [from, a, on]; from = b; on = true; } return from < end - 2 * this.over ? [from, end, on] : null; }
    step() {
      if (this.off || !this.song || !this.song.mix) return; const { p, playing } = this.here(), now = clock(); if (playing) this.heard = true;
      const jumped = this.p !== undefined && Math.abs(p - this.p - (playing && this.playing ? now - this.t : 0)) > 0.4; this.p = p; this.t = now; this.playing = playing; if (jumped) this.asked = 0;
      if (!this.next() && !this.out.length && !this.ahead && this.heard && !this.done) { this.done = true; this.tell({ done: true }); }
    }
    // What goes on from what is there, else what is heard next that can still be reached; once that is there, so far on as is wanted; and in the end what comes before it.
    next() {
      const { p, playing } = this.here(), end = this.song.mix.frames, at = (s) => Math.min(end, Math.max(0, Math.floor((p + (playing ? s : 0)) * RATE))), soon = at(this.lead), first = at(this.lead + this.took), most = this.ahead || (this.heard ? 0 : AHEAD_S), till = most ? Math.min(end, Math.floor((p + most) * RATE)) : end;
      const l = joined([...this.have, ...this.out.map((x) => [x.a, x.b])]), on = this.gap(l, soon, till), g = on && on[2] ? on : this.gap(l, first, till) || (most ? null : this.gap(l, 0, first)); return g && { g, end, near: g[0] >= soon && g[0] < (p + AHEAD_S) * RATE, ahead: g[0] / RATE - p };
    }
    // As Run.left. What is not needed yet waits until nothing else is wanted.
    left() { if (this.off || !this.song || !this.song.mix) return null; const x = this.next(); return !x || (!x.near && this.live.under) ? null : !x.near ? 1e3 : this.heard ? x.ahead - this.lead : SOON_S + x.ahead / 2; }
    send() {
      const { g, end, near, ahead } = this.next(), hand = ahead - this.lead, a = g[2] ? g[0] - this.over : g[0], stop = g[1] < end ? Math.min(end, g[1] + this.over) : end, quick = near && (this.asked < FLIGHT || hand < SHORT_S); let b = Math.min(stop, a + Math.floor((quick ? FIRST_S : PIECE_S) * RATE)); if (stop - b < RATE) b = stop;
      const x = { a, b, t: clock() }; this.out.push(x); this.asked++; this.light = quick || (near && hand < (this.light ? SAFE_S : TIGHT_S));
      return this.song.pieces(a, b - a, SPLITS, this.light).then((y) => () => this.got(x, y, near), (e) => { if (!this.off) { this.tell({ no: e.message || String(e) }); this.live.unown(this.run); } });
    }
    got(x, y, near) {
      if (this.off) return; this.out.splice(this.out.indexOf(x), 1); const { p, playing } = this.here(), took = clock() - x.t; if (near) { this.took = Math.max(0.2, Math.min(8, Math.max(took, this.took * 0.7 + took * 0.3))); }
      // The player has read past its start meanwhile: only what comes after that.
      const late = Math.floor((p + this.lead * 0.87) * RATE); let { a } = x; const { b } = x; if (playing && a < late && b > p * RATE) { const cut = late - a; if (b - late < 4 * this.over) return this.step(); for (const s in y) y[s] = y[s].map((c) => c.subarray(cut)); a = late; }
      this.have = joined([...this.have, [a, b]]); this.live.io.own(this.run, a, y, a === 0, b === this.song.mix.frames); this.tell({ have: this.have }); this.step();
    }
    fail(e) { if (this.off) return; this.tell({ no: e.message || String(e) }); this.live.unown(this.run); }
  }

  class Live {
    constructor(io) { this.io = io; this.at = { id: null, position: 0, playing: false, t: 0 }; this.songs = new Map(); this.runs = {}; this.kept = {}; this.owns = new Map(); this.queue = []; this.soon = new Map(); this.under = 0; this.jump = 2.5; this.took = 0.5;      // runs, kept: by deck: any number or name
      const t = setInterval(() => { for (const r of [...this.all(), ...this.owns.values()]) try { r.step(); } catch (e) { r.fail(e); } this.feed(); }, TICK_MS); if (t.unref) t.unref(); }
    // What is to be separated, always the piece that is needed soonest, and only as many as are worked on at once: so nothing waits behind what was asked for far ahead. While there is time enough, one place stays free for what comes.
    feed() {
      while (this.under < FLIGHT) {
        let who = null, least = Infinity; for (const w of [...this.queue, ...this.all().filter((r) => r.split && r.split.length), ...this.owns.values()]) { let left = null; try { left = w.left(); } catch (e) { w.fail(e); } if (left !== null && left < least) { who = w; least = left; } }
        if (!who && !this.under) who = this.further(); if (!who || (least > EASY_S && this.under >= FLIGHT - 1 && !who.rest)) return; const i = this.queue.indexOf(who), no = (e) => { if (who.fail) who.fail(e); }; if (i >= 0) this.queue.splice(i, 1); this.under++; const t = clock(); let p; try { p = who.send(); } catch (e) { p = Promise.reject(e); }
        const { kept } = p; p.then((then) => { this.under--; if (!kept) this.took += (clock() - t - this.took) / 3; this.feed(); if (then) then(); }, (e) => { this.under--; no(e); }).catch(no);
      }
    }
    // Nothing is wanted just now: what may be started soon is separated as far as it would be heard first. Then what plays on a slot, first what comes, so that all of that stem can be
    // seen and is there wherever it is put; at that it rests as long as it works.
    further() {
      const some = (song, stems, h, then) => { const from = Math.max(0, Math.min(h[0] - XF, song.shelf.frames - 4 * XF)), all = Math.max(4 * XF, h[1] + XF - from), n = all > 1.3 * PIECE_S * RATE ? Math.floor(PIECE_S * RATE) : all, t = clock(); return { rest: true, fail: () => { this.soon.clear(); this.rested = clock() + 60; }, send: () => song.pieces(from, n, stems).then(() => then(clock() - t)) }; };
      for (const [k, { song, stems, from }] of [...this.soon]) { const h = this.songs.get(song.name) === song && song.shelf && song.shelf.hole(stems, from, from + BEGIN_S * RATE); if (h) return some(song, stems, h, () => {}); this.soon.delete(k); }
      if (clock() < (this.rested || 0)) return null; const all = this.all().filter((r) => r.ready && r.split && r.split.length && r.song.shelf);
      for (const r of all) {
        const { song } = r, { shelf } = song, stems = SPLITS.filter((s) => all.some((q) => q.song === song && q.split.includes(s))), at = Math.max(0, Math.min(shelf.frames - 1, Math.floor(r.when(Math.max(0, r.here().p) * r.base.rate) * RATE))), h = shelf.hole(stems, at); if (h) return some(song, stems, h, (took) => { this.rested = clock() + took; });
      }
      return null;
    }
    all() { return Object.values(this.runs).flat(); }
    of(k) { return this.runs[k] || []; }
    put(k, l) { l = l.filter((r) => !r.off); if (l.length) this.runs[k] = l; else delete this.runs[k]; }
    now(n) { this.at = Object.assign({ t: clock() }, n); }
    song(name) {
      let s = this.songs.get(name); if (s) this.songs.delete(name); else { s = new Song(this, name); s.open().catch(() => { if (this.songs.get(name) === s) this.songs.delete(name); }); }
      this.songs.set(name, s); const used = new Set([...this.all(), ...this.owns.values()].map((r) => r.name)); for (const n of [...this.songs.keys()].slice(0, -3)) if (!used.has(n)) { const m = this.songs.get(n); this.songs.delete(n); m.close(); } return s;
    }
    // Only what plays goes on there, not what is being prepared.
    free(k) { const l = this.of(k); for (const r of l) if (r.run !== this.kept[k]) r.off = true; this.put(k, l); }
    start(o) { this.free(o.k); const l = this.of(o.k); const r = new Run(this, Object.assign({}, o, { bars: o.cells || '' })); this.put(o.k, [...l, r]); r.begin().catch((e) => r.fail(e)); }
    hurry(run) { return this.all().some((r) => r !== run && !r.ready && !r.off); }
    cells(k, cells) { for (const r of this.of(k)) if (r.ready) r.bars = cells; }
    keep(k, run) { if (run === null) delete this.kept[k]; else this.kept[k] = run; const l = this.of(k); for (const r of l) if (run === null || (r.run !== run && r.ready)) r.off = true; this.put(k, l); }
    busy() { return this.all().length > 0 || this.owns.size > 0; }
    own(o) { const w = new Own(this, o); this.owns.set(o.run, w); w.begin().catch((e) => w.fail(e)); }
    unown(run) { const w = this.owns.get(run); if (w) { w.off = true; this.owns.delete(run); } }
    owned(run, have) { const w = this.owns.get(run); if (w) { w.have = joined(have); w.done = false; } }
    async hint(name, stems) {
      if (this.hurry(null)) return;
      try {
        const song = this.song(name), no = await this.io.cannot(); if (stems) await song.shelve(); const f = await song.know(!no); if (no || !stems || !song.shelf || !stems.length || !stems.every((s) => SPLITS.includes(s))) return;
        const t = await song.find(stems); this.soon.set(name + '|' + stems, { song, stems, from: song.first(f.beat, t === null ? f.low : t) }); this.feed();
      } catch (e) { /* it will be said when it is asked for */ }
    }
  }

  const api = { Live, Song, Shelf, memory, HOP, XF, SPLITS, joined, lowEnd, plain };
  if (node) { module.exports = api; return; }
  if (!worker) return;
  // In the page's worker: io is the page's (music.js), by messages.
  const calls = new Map(); let count = 0; const ask = (what, ...x) => new Promise((ok, no) => { calls.set(++count, { ok, no }); self.postMessage({ call: count, what, x }, what === 'pieces' ? x[0].map((a) => a.buffer) : []); });
  const live = new Live({
    load: async (name) => { const x = await ask('load', name); return { rate: RATE, frames: x[0].length, read(c, from, n, out) { out.fill(0, 0, n); const s = x[c], a = Math.max(0, from), b = Math.min(s.length, from + n); if (b > a) out.set(s.subarray(a, b), a - from); } }; },
    pieces: (x, lead, stems, light) => ask('pieces', x, lead, stems, light), cannot: () => ask('cannot'), kept: (name, v) => ask('kept', name, v), heard: (name, k) => self.postMessage({ heard: [name, k.peaks] }),
    sound: (k, run, at, x) => self.postMessage({ sound: [k, run, at, x] }, x.map((a) => a.buffer)), own: (run, at, x, start, end) => self.postMessage({ own: [run, at, x, start, end] }, Object.values(x).flat().map((a) => a.buffer).filter((b, i, l) => l.indexOf(b) === i)), told: (run, m) => self.postMessage({ told: [run, m] }), tell: (k, run, m) => self.postMessage({ tell: [k, run, m] }),
  });
  self.onmessage = ({ data: d }) => { if (d.answer) { const c = calls.get(d.answer); calls.delete(d.answer); if (d.no !== undefined) c.no(new Error(d.no)); else c.ok(d.ok); } else live[d.op](...d.x); };
})();
