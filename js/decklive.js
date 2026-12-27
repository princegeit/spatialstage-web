// A song that was never split, on a deck of the Decks: only what is about to be heard is made, a few seconds ahead of where
// the song under it is - separated, put into its tempo and key, handed over piece by piece. Nothing waits for a whole song.
// One file for both rigs. It runs beside the page or the bridge (a worker here, a process there: bridge/deck_live.js),
// because it computes for a tenth of a second at a time.
//
//   const live = new Live(io)
//   live.now({ id, position, playing })       where the song that plays is; several times a second
//   live.start({ k, run, name, stems, base, baseId, move, tune, cells, lead })     name on deck k, stems (all six: the whole
//        song as it is) of it, over `base` (djmash.js look: info). move: where its first bar lies (missing: so that something
//        is heard from the next bar on that can be reached; everywhere: also before that, as far as the song goes). run: a number of its own. What deck k played goes on until
//        this is there. after: not before that bar of the base; what comes before it is made only once the song has been there. lead: seconds that have to be there before the player starts to read
//   live.cells(k, cells)    live.keep(k, run)  only this run is still played (null: none)      live.free(k)  nothing else is wanted there      live.hint(name)  may be asked for soon
//
//   io.load(name)            async: { rate, frames, read(channel 0|1, from, n, out) }, all of the song
//   io.pieces([L, R], lead, stems)   async: { stem: [L, R] }, without the first `lead` samples (44.1 kHz); throws if it cannot
//   io.cannot()              async: why no stems can be had here, or ''
//   io.kept(name, value)     async: what is known of a song (JSON); value: keep it
//   io.sound(k, run, at, [L, R])   of what the deck plays, from sample `at` of the song under it on. Neighbours overlap by
//                            HOP samples, in which one goes down as the other comes up: they are to be added.   io.clear(k, run)   begin anew: nothing of it counts
//   io.tell(k, run, m)       { ready: { move, cells, shift, change, loose, stems, whole, from } }: there is enough to start with, from the
//                            second `from` of the song under it on   { from: null }: after a jump, or with too little time, there is none
//                            { join: true, from }: there is again   { say }   { wave }   { error }
(function () {
  'use strict';
  const worker = typeof window === 'undefined' && typeof importScripts === 'function', node = !worker && typeof module !== 'undefined' && module.exports;
  if (worker) importScripts('djmash.js');
  const H = node ? require('./djmash.js') : self.SSDJMash, M = node ? require('./djmix.js') : self.SSDJMix;
  const RATE = 44100, HOP = 1024, SEEK = 512, XF = 1024, WARM = RATE >> 1;
  const FIRST_S = 1.6, PIECE_S = 3, LONG_S = 5, SLOW_S = 10, AHEAD_S = 12, FLIGHT = 3, TICK_MS = 100, PROBE_S = 1.2, KICK_S = 2, MOST_MS = 250;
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

  class Song {
    constructor(io, name) { this.io = io; this.name = name; this.mix = null; this.facts = null; }
    open() { return this.opening || (this.opening = this.io.load(this.name).then((m) => { this.mix = m; return this; })); }
    plain() { return this.all || (this.all = plain(this.mix)); }
    async pieces(from, n, stems) { return this.io.pieces(part(this.mix, from - WARM, n + WARM), WARM, stems); }
    // The beat of all of it; the drums alone, of a few seconds, say what is a kick: a bass between the kicks sounds just like one.
    know(can) { if (this.knowing && (this.able || !can)) return this.knowing; this.able = can; const k = this.knowing = this._know(can).catch((e) => { if (this.knowing === k) this.knowing = null; throw e; }); return k; }
    async _know(can) {
      await this.open(); const had = await this.io.kept(this.name); if (had && (had.sure || !can)) return (this.facts = had);
      const mix = this.mix, all = this.plain(), low = lowEnd(all); let kick = null;
      if (can) {
        const n = KICK_S * RATE, from = Math.max(0, Math.min(Math.floor(low * RATE), mix.frames - 3 * n));
        kick = Promise.all([0, 1, 2].map((i) => this.pieces(from + i * n, n, ['drums']))).then((p) => ({ from: from / RATE, rate: RATE, frames: 3 * n, read(ch, a, m, out) { out.fill(0, 0, m); for (let i = 0; i < 3; i++) { const x = p[i].drums[ch & 1], o = i * n, s = Math.max(a, o), e = Math.min(a + m, o + n); if (e > s) out.set(x.subarray(s - o, e - o), s - a); } } }), () => null); await breathe();
      }
      const m0 = M.measure(all, {}); await breathe(); const loud = loudness(mix); await breathe();
      const m = H.kicked(all, m0, kick && await kick), s = H.steady(m), b = s ? { P: s.P, edge: s.edge } : H.follow(all, m); this.all = null;
      const f = this.facts = Object.assign({ beat: b, low, sure: !!can, heard: {} }, loud); this.io.kept(this.name, f); return f;
    }
    // A place (s) where one of these stems is heard, or null: a second here and there, until there is one.
    find(stems) { const key = stems.join(), f = this.finding || (this.finding = {}); return f[key] || (f[key] = this._find(stems, key).catch((e) => { delete f[key]; throw e; })); }
    async _find(stems, key) {
      await this.open(); const mix = this.mix, len = Math.min(mix.frames / RATE, 600), had = this.facts || await this.io.kept(this.name); if (had && had.heard && key in had.heard) return had.heard[key];
      const voice = stems[0] === 'vocals', n = Math.floor(PROBE_S * RATE), low = voice ? 0 : lowEnd(this.plain()) + 1; let at = null;
      const rounds = voice ? [[0.25, 0.4, 0.55], [0.33, 0.7, 0.48], [0.15, 0.62, 0.8], [0.2, 0.36, 0.9]] : [[low / len], [0.35, 0.6, 0.8]];
      for (const r of rounds) {
        const got = await Promise.all(r.map(async (q) => { const t = Math.max(0, Math.min(q * len, len - PROBE_S - 1)), from = Math.floor(t * RATE), p = await this.pieces(from, n, stems), all = rmsOf(part(mix, from, n)[0]); return { t, v: Math.max(...stems.map((s) => rmsOf(p[s][0]))), all }; }));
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
    constructor(live, o) { Object.assign(this, o); this.live = live; this.have = []; this.lanes = []; this.flight = 0; this.ready = false; this.off = false; this.turn = 0; this.given = { move: o.move, bars: o.bars }; this.jump = 2.5; }
    tell(m) { if (!this.off) this.live.io.tell(this.k, this.run, m); }
    say(text) { if (text !== this.said) { this.said = text; this.tell({ say: text }); } }
    // Sound of deck k from this moment (s) on: before the bar `after`, only once the song was there.
    held(p) { if (!this.afterAt || this.reached) return p; if (p >= this.afterAt - 0.05) { this.reached = true; return p; } return this.afterAt; }
    here() { const n = this.live.at; return n.id === this.baseId ? { p: n.position + (n.playing ? Math.min(1, clock() - n.t) : 0), playing: n.playing } : { p: 0, playing: false }; }
    async begin() {
      const io = this.live.io, song = this.song = this.live.song(this.name); this.say('Opening it…'); await song.open(); if (this.off) return;
      let whole = '', stems = this.stems.filter((s) => SPLITS.includes(s)); const all = stems.length === SPLITS.length || this.stems.length > SPLITS.length, no = await io.cannot(); if (this.off) return;
      if (all) stems = []; else if (no) { whole = no; stems = []; }
      this.say('Finding its beat…');
      const finding = stems.length ? song.find(stems) : null; if (finding) finding.catch(() => {}); const f = await song.know(!no); if (this.off) return;
      let spot = f.low;
      if (finding) { this.say(`Listening for the ${stems.map((s) => NAMES[s]).join(' and ')}…`); const t = await finding; if (this.off) return; if (t === null) { whole = `There is no ${stems.map((s) => NAMES[s]).join(' or ')} in it to take out: the whole song plays.`; stems = []; } else spot = t; }
      this.spot = f.low; this.arrange(stems, whole, f, spot); this.step();
    }
    // stems: to be separated; none: all of it as it is, and `whole` says why.
    arrange(stems, whole, f, spot) {
      const song = this.song; this.lanes = []; this.split = stems; this.slow = clock() + SLOW_S; if (!stems.length) this.jump = 0.5; const B = this.base.beat, G = this.G = f.beat, { r, f: fold } = H.nearest(B, G); this.fold = fold; const loose = !!(B.at || G.at), near = Math.abs(Math.log(r)) <= Math.log(1 + H.MAX_STRETCH);
      const { p } = this.here();
      if (!Number.isInteger(this.move)) { this.from = Math.max(0, Math.ceil(H.barOf(B, p + (this.here().playing ? this.jump : 0)) - 0.02), Number.isInteger(this.after) ? this.after : 0); this.move = this.from - Math.round(Math.ceil(H.barOf(G, spot) - 0.1) / fold); }
      const only = stems.length === 1 && stems[0] === 'drums', shift = only ? 0 : Number.isInteger(this.tune) ? this.tune : H.shiftFor(this.base.key, f.key);
      const bars = B.at ? B.at.length - 1 : Math.max(0, Math.floor(H.barOf(B, this.base.frames / this.base.rate))), end = Math.floor(H.barOf(G, song.mix.frames / RATE) / fold) + this.move, first = Math.ceil(H.barOf(G, 0) / fold - 0.05) + this.move;
      if (Number.isInteger(this.after) && this.everywhere) this.afterAt = Math.max(0, H.barTime(B, Math.max(first, this.after)));
      if (!this.bars) this.bars = Array.from({ length: bars }, (_, b) => (b >= Math.max(first, this.everywhere ? 0 : this.from || 0) && b < end ? '1' : '0')).join('');
      // Drums go faster or slower like a record if they need not go far, the rest keeps its pitch.
      const scale = RATE / this.base.rate, add = (st, q, plain) => { if (st.length || !stems.length) this.lanes.push(new Lane(st, q * scale, plain)); };
      if (stems.length) { const d = stems.filter((s) => s === 'drums'), o = stems.filter((s) => s !== 'drums'); if (d.length) add(d, loose || !near ? 1 : r, !loose && near); if (o.length) add(o, Math.pow(2, shift / 12), !loose && !shift && Math.abs(r - 1) < 1e-7); } else add([], Math.pow(2, shift / 12), !loose && !shift && Math.abs(r - 1) < 1e-7);
      this.gain = Math.min(Math.max(0.5, Math.min(2, this.base.rms / (f.rms || 1))), 0.98 / (f.peak || 1));
      this.result = { move: this.move, cells: this.bars, shift, change: r - 1, loose, stems: stems.length ? stems : M.STEMS.slice(), whole, first, last: end };
      this.say(stems.length ? `Taking out the ${stems.map((s) => NAMES[s]).join(' and ')}…` : 'Bringing it in…');
    }
    // Seconds into its song at a sample of the song under it.
    when(i) { return H.barTime(this.G, (H.barOf(this.base.beat, i / this.base.rate) - this.move) * this.fold); }
    // The next moment from p on at which this deck is heard, or null.
    next(p) { const B = this.base.beat, b = Math.max(0, H.barOf(B, p)); if (this.bars[Math.floor(b)] === '1') return p; const n = this.bars.indexOf('1', Math.floor(b)); return n < 0 ? null : Math.max(0, H.barTime(B, n)); }
    // Starts making it from here on.
    restart(t) {
      const R = this.base.rate; const s = Math.max(0, Math.floor(t * R / HOP) * HOP), on = this.have.find(([a, b]) => s >= a && s < b); this.at = this.start = on ? on[1] : s; this.begun = clock(); this.turn++; this.flight = 0; this.sent = this.gets = 0; this.waiting = new Map();
      this.asks = Math.floor(this.when(this.at) * RATE) - (RATE >> 3); for (const l of this.lanes) l.begin(this.asks);
    }
    step() {
      if (this.off || !this.result) return; const R = this.base.rate, { p, playing } = this.here(), now = clock();
      const jumped = this.p !== undefined && Math.abs(p - this.p - (playing && this.playing ? now - this.t : 0)) > 0.4; this.p = p; this.t = now; this.playing = playing;
      const need = this.next(this.held(p)); if (need === null || (this.ready && need > p + AHEAD_S)) return;
      if (!this.ready && this.split.length && now > this.slow && this.start / R < need + 1) this.giveUp();
      const limit = this.limit(), over = (t) => { const s = this.have.find(([a, b]) => t * R >= a - HOP && t * R < b - HOP); return s ? { end: s[1] / R, whole: s[1] >= limit } : null; };
      let c = over(need); const going = this.at !== undefined && this.at / R >= need - 1 && this.start / R <= need + this.jump + 1 && (!c || Math.abs(this.at / R - c.end) < 0.1);
      if (!going && !(c && c.whole)) this.restart(c ? c.end : playing && need < p + this.jump ? p + this.jump : need);
      if (!(c && c.whole)) this.make();
      if (this.off) return;
      // From where on there is something, or will be.
      const from = c || this.at === undefined ? need : Math.max(need, this.start / R); c = over(from); const ahead = c ? c.end - Math.max(from, p) : 0;
      // The player reads that much ahead. What was not there by then it plays as silence, until it is told to look again.
      if (this.ready && !this.thin && from < p + this.lead * 0.85 && (!c || (!c.whole && c.end < p + this.lead * 0.85))) { this.thin = now; this.tell({ from: null }); if (!jumped) this.jump = Math.min(10, this.jump * 1.3); }
      if (c && (c.whole || ahead >= this.lead)) {
        if (!this.ready) { this.ready = true; this.said = ''; this.tell({ ready: Object.assign(this.result, { from }) }); this.live.wave(this); } else if (this.thin) { this.thin = 0; this.say(''); this.tell({ join: true, from }); }
      } else if (this.thin && now - this.thin > 5) this.say('The PC is busy with something else: a moment…');
    }
    // It is not ready by now, as the PC has no time for it: better all of it than nothing.
    giveUp() {
      const names = this.split.map((s) => NAMES[s]).join(' and '); this.turn++; this.at = undefined; this.have = []; this.move = this.given.move; this.bars = this.given.bars; this.live.io.clear(this.k, this.run);
      this.arrange([], `The PC is too busy to separate the ${names} while it plays${this.split.includes('other') ? ' (the melody takes the most)' : ''}: the whole song plays.`, this.song.facts, this.spot);
    }
    limit() { return Math.min(this.base.frames, H.barTime(this.base.beat, this.bars.lastIndexOf('1') + 1) * this.base.rate); }
    make() {
      const R = this.base.rate, { p } = this.here(), song = this.song, limit = this.limit(), t0 = Date.now();
      // Asks for more sound: short pieces first. An older run that still plays leaves the processor to the one that is waited for.
      const met = Math.min(limit, ...this.have.filter(([a]) => a >= this.at && a > this.start).map(([a]) => a)); if (this.at >= met) return;
      const rich = this.at / R - p, want = this.live.hurry(this) ? 5 : AHEAD_S, stop = Math.min(song.mix.frames, Math.ceil(this.when(limit) * RATE) + RATE / 4);
      const have = () => (this.asks - Math.floor(this.when(this.at) * RATE)) / RATE;
      while (this.flight < FLIGHT && this.asks < stop && have() + rich < want) {
        const turn = this.turn, i = this.sent++, n = Math.floor((i < FLIGHT ? FIRST_S : this.split.includes('other') ? LONG_S : PIECE_S) * RATE), from = this.asks; this.asks += n; this.flight++;
        const got = (y) => { if (turn !== this.turn || this.off) return; this.flight--; this.waiting.set(i, y); while (this.waiting.has(this.gets)) { const z = this.waiting.get(this.gets); this.waiting.delete(this.gets++); const old = this.when(this.at) * RATE - RATE / 4; this.lanes.forEach((l, j) => l.add(z[j], Math.floor(l.last === null ? old : Math.min(old, l.last * l.k - RATE / 4)))); } this.step(); };
        const sum = (y) => this.lanes.map((l) => l.stems.slice(1).reduce((o, s) => { o.forEach((a, c) => { const b = y[s][c]; for (let q = 0; q < a.length; q++) a[q] += b[q]; }); return o; }, y[l.stems[0]]));
        if (!this.split.length) { Promise.resolve().then(() => got([part(song.mix, from, n + XF)])); continue; }
        song.pieces(from, n + XF, this.split).then((y) => got(sum(y)), (e) => { if (turn !== this.turn || this.off) return; this.fail(e); });
      }
      // What is there goes into the tempo.
      while (this.at < met) {
        const lane = this.lanes[0], enough = (i) => this.lanes.every((l) => (Math.round(this.when(i) * RATE / l.k) + 2 * HOP + SEEK + 16) * l.k + 4 < l.end()); let n = 0;
        while (n < 32 && this.at + n * HOP < met && (enough(this.at + n * HOP) || lane.end() >= stop - 1)) n++;
        if (!n || (n < 8 && this.at + n * HOP < met && this.flight)) break;
        const out = [0, 1].map(() => new Float32Array((n + 1) * HOP));
        for (let i = 0; i < n; i++) { const w = this.when(this.at + i * HOP) * RATE; for (const l of this.lanes) lay(l, w / l.k, out, i * HOP); }
        for (const x of out) for (let i = 0; i < x.length; i++) x[i] = Math.max(-0.98, Math.min(0.98, x[i] * this.gain));
        // How long it takes until there is something: so far ahead of the song it begins the next time.
        if (this.begun) { this.jump = Math.max(0.4, Math.min(10, 0.3 + 1.3 * (clock() - this.begun))); this.begun = 0; }
        this.live.io.sound(this.k, this.run, this.at, out); const a = this.at; this.at += n * HOP; this.mark(a, this.at);
        if (Date.now() - t0 > MOST_MS) { setTimeout(() => this.step(), 0); break; }
      }
    }
    mark(a, b) { const l = this.have.filter(([x, y]) => { if (y < a || x > b) return true; a = Math.min(a, x); b = Math.max(b, y); return false; }); l.push([a, b]); this.have = l; }
    fail(e) { if (this.off) return; this.tell({ error: e.message || String(e) }); this.off = true; }
  }

  class Live {
    constructor(io) { this.io = io; this.at = { id: null, position: 0, playing: false, t: 0 }; this.songs = new Map(); this.runs = {}; this.kept = {};      // by deck: any number or name
     
      const t = setInterval(() => { for (const r of this.all()) try { r.step(); } catch (e) { r.fail(e); } }, TICK_MS); if (t.unref) t.unref(); }
    all() { return Object.values(this.runs).flat(); }
    of(k) { return this.runs[k] || []; }
    put(k, l) { l = l.filter((r) => !r.off); if (l.length) this.runs[k] = l; else delete this.runs[k]; }
    now(n) { this.at = Object.assign({ t: clock() }, n); }
    song(name) {
      let s = this.songs.get(name); if (s) this.songs.delete(name); else { s = new Song(this.io, name); s.open().catch(() => { if (this.songs.get(name) === s) this.songs.delete(name); }); }
      this.songs.set(name, s); const used = new Set(this.all().map((r) => r.name)); for (const n of [...this.songs.keys()].slice(0, -3)) if (!used.has(n)) { const m = this.songs.get(n).mix; this.songs.delete(n); if (m && m.close) m.close(); } return s;
    }
    // Only what plays goes on there, not what is being prepared.
    free(k) { const l = this.of(k); for (const r of l) if (r.run !== this.kept[k]) r.off = true; this.put(k, l); }
    start(o) { this.free(o.k); const l = this.of(o.k); const r = new Run(this, Object.assign({}, o, { bars: o.cells || '' })); this.put(o.k, [...l, r]); r.begin().catch((e) => r.fail(e)); }
    hurry(run) { return this.all().some((r) => r !== run && !r.ready && !r.off); }
    cells(k, cells) { for (const r of this.of(k)) if (r.ready) r.bars = cells; }
    keep(k, run) { if (run === null) delete this.kept[k]; else this.kept[k] = run; const l = this.of(k); for (const r of l) if (run === null || (r.run !== run && r.ready)) r.off = true; this.put(k, l); }
    busy() { return this.all().length > 0; }
    async hint(name) { if (this.hurry(null)) return; try { const s = this.song(name); await s.know(!(await this.io.cannot())); } catch (e) { /* it will be said when it is asked for */ } }
    // What its waveform looks like along the song under it: that of all of it.
    async wave(run) {
      const { song, base } = run, N = 1 << 16; await new Promise((r) => setTimeout(r, 1500)); if (run.off) return;
      if (!song.wave) { const w = H.waveOf(null, song.mix.frames, RATE), x = [new Float32Array(N), new Float32Array(N)]; for (let at = 0, c = 0; at < song.mix.frames; at += N) { const n = Math.min(N, song.mix.frames - at); x.forEach((y, q) => song.mix.read(q, at, n, y)); for (let i = 0; i < n; i++) x[0][i] = (x[0][i] + x[1][i]) / 2; w.push(x[0], at, n); if (++c % 20 === 0) await breathe(); } song.wave = w.out; }
      const W = H.WAVE_RATE, n = Math.ceil(base.frames / base.rate * W), out = new Uint8Array(3 * n), m = song.wave.length / 3; for (let j = 0; j < n; j++) { const i = Math.round(run.when(j / W * base.rate) * W); if (i >= 0 && i < m) for (let c = 0; c < 3; c++) out[3 * j + c] = Math.min(255, song.wave[3 * i + c] * run.gain); if (j % 100000 === 99999) await breathe(); }
      run.tell({ wave: out });
    }
  }

  const api = { Live, Song, HOP, lowEnd, plain };
  if (node) { module.exports = api; return; }
  if (!worker) return;
  // In the page's worker: io is the page's (music.js), by messages.
  const calls = new Map(); let count = 0; const ask = (what, ...x) => new Promise((ok, no) => { calls.set(++count, { ok, no }); self.postMessage({ call: count, what, x }, what === 'pieces' ? x[0].map((a) => a.buffer) : []); });
  const live = new Live({
    load: async (name) => { const x = await ask('load', name); return { rate: RATE, frames: x[0].length, read(c, from, n, out) { out.fill(0, 0, n); const s = x[c], a = Math.max(0, from), b = Math.min(s.length, from + n); if (b > a) out.set(s.subarray(a, b), a - from); } }; },
    pieces: (x, lead, stems) => ask('pieces', x, lead, stems), cannot: () => ask('cannot'), kept: (name, v) => ask('kept', name, v),
    sound: (k, run, at, x) => self.postMessage({ sound: [k, run, at, x] }, x.map((a) => a.buffer)), clear: (k, run) => self.postMessage({ clear: run }), tell: (k, run, m) => self.postMessage({ tell: [k, run, m] }),
  });
  self.onmessage = ({ data: d }) => { if (d.answer) { const c = calls.get(d.answer); calls.delete(d.answer); if (d.no !== undefined) c.no(new Error(d.no)); else c.ok(d.ok); } else live[d.op](...d.x); };
})();
