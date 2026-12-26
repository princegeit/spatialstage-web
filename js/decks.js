// The Decks: while a song plays, stems of other songs play along on stems 1 and 2 (input1, input2), in its tempo, on its
// beat and in its key. The song itself goes on untouched. One file for both rigs, as dj.js is; the screen is deckui.js,
// the sound comes from djmash.js (look, place, layer).
//
//   const decks = new SSDecks.Decks(host);   decks.view()   decks.handle(message)
//   { on } { auto }                                    the whole thing; whether it picks and arranges by itself
//   { deck: k, from: name, stems }                     that song on deck k (0, 1), heard as soon as it is ready. Never refused:
//                                                      any tempo, a beat that has to be followed, before a song plays, while off
//   { deck: k, stems } { deck: k, next: true } { deck: k, clear: true }      other stems, another song, nothing
//   { deck: k, bring: true | false }                   in for 16 bars from the next bar on, or out there
//   { deck: k, paint: [bar, bars, on] } { deck: k, shift: bars } { deck: k, gain: 0..1.5 } { deck: k, duck: on }
//   { lane: stem, paint: [bar, bars, on] } { record: on } { back: true } { wipe: true }      the arrangement (layers.js): which layer of a
//                                                      stem is heard in which bar, the song's or the separator's
//   { save: name, set: true } { replay: id } { rename: id, name } { remove: id }     set: the DJ's mix instead (host.set)
//
// A deck holds one clip at a time: { name, title, stems, move, cells, gain, duck }; cells: one character a bar of the song,
// '1' = heard. A remix is the song and its clips, in the order each deck had them, so it can be played again exactly.
//
// A song that was never split (host.raw(name)) can be put on a deck too: `stems` of it are separated while they
// play (decklive.js), or all six stems: the whole song as it is. { deck: k, want: stems }: what the
// next song on deck k brings; nothing: what suits it, of an unsplit song all.   { open: name }: play an unsplit song itself.
//
// `host` is what differs:
//   songs()          async: [{ name, title, duration, unsplit }]
//   now()            { song, playing, position; id, offset, mix }: position is within `id` (missing: the song), one of the pieces a long
//                    song or a DJ mix is played in, which starts `offset` seconds into it; mix: made by the DJ, nothing is added by itself
//   facts(name)      djmash.js facts or null                         look(id)   async: { info, wave } (wave: an id for the page)
//   raw(name)        is this a song that was not split?            find(name)   async: such a song, as in songs(), or null
//   live(k, { base (an id), from, stems, move, tune, cells }, say)   async: such a song on deck k, made while it plays: as render(), once
//                    enough of it is there to begin with; whole: why all of it plays instead of those stems. say(text): how it goes, also later on
//   cells(k, cells)  when deck k is heard has changed             hint(name)     such a song may be wanted soon
//   open(name)       async: plays an unsplit song as the song itself
//   compare(id, names)   async: djmatch.js rank() of the songs that were listened to
//   render(k, { base (an id), from, stems, move, tune, avoid, after, soon, strict })   async: { move, cells, shift, change, loose, stems, parts, wave, sound }, of a song that was split
//   arm(k, sound, over)    this is what deck k plays from now on, along with the song; null: nothing (over: its song is over, too)
//   level(k, gain, ms)     duck(stems)    these stems of the song are to be silent       show(k)   stem k is in use
//   busy()           true while the processor is needed for something else
//   play(name)       load a song and start it      set() / playSet(x)   what the DJ plays, as something playSet takes, or null
//   lacks()          (may be missing) why nothing can be played on the decks, or ''; again() once it can
//   fresh()          (may be missing) off only because nobody has opened the screen yet
//   layers           (may be missing) layers.js Layers; with it separator: { begin(), now(), set(x) }: turn the separator on, what it hears (JSON), hear that
//   read(), write(x) what is kept: { on, auto, record, remixes }              changed()
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = node ? require('./djscout.js') : window.SSDJScout, M = node ? require('./djmix.js') : window.SSDJMix, T = node ? require('./djmatch.js') : window.SSDJMatch, L = node ? require('./layers.js') : window.SSLayers;
  const TICK_MS = 40, BRING = 16, MAX_REMIXES = 200, MATCHES = 12, LEAD_S = 0.02, IN_MS = 120, OUT_MS = 450, TOOK_S = 12, ALL = M.STEMS.length;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  // Why it goes, in words.
  const NEAR = 0.12, tempoWord = (c) => (Math.abs(c) < 0.004 ? 'the same tempo' : `tempo changed by ${Math.max(1, Math.round(Math.abs(c) * 100))}%`), tuneWord = (t) => (t ? [`key moved by ${Math.abs(t) === 1 ? 'a semitone' : 'two semitones'}`] : []);
  const partWords = (p) => (p ? [...(p.notes === null ? [] : [p.notes >= 0.6 ? 'the notes go together well' : p.notes >= 0.35 ? 'the notes go together' : 'the notes may rub']), ...(p.chords !== null && p.chords >= 0.5 ? ['the chords change alike'] : []), ...(p.form >= 0.5 ? ['new parts start together'] : [])] : []);
  const keyName = (k) => (k && k.confidence >= 0.1 ? KEYS[k.root] + (k.minor ? 'm' : '') : null);
  const KINDS = [[['vocals'], ['other', 'guitar']], [['other'], ['drums'], ['vocals']]];       // what each deck looks for, best first
  const empty = () => ({ state: 'empty', name: null, title: '', stems: [], move: 0, cells: '', gain: 1, duck: true, why: '', error: '', say: '', live: null, wave: null, sound: null, past: [], coming: [] });
  const clip = (d) => ({ name: d.name, title: d.title, stems: d.stems, move: d.move, tune: d.tune, cells: d.cells, gain: d.gain, duck: d.duck });

  class Decks {
    constructor(host) {
      this.host = host;
      const kept = host.read() || {};
      this.on = kept.on !== false; this.auto = kept.auto !== false; this.remixes = Array.isArray(kept.remixes) ? kept.remixes : [];
      this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = '';
      this.decks = [empty(), empty()]; this.run = 0; this.jobs = Promise.resolve();
      this.used = []; this.lib = 0; this.remix = null; this.replaying = null; this._heard = [null, null]; this._ducked = '';
      this.deep = {}; this.compared = 0; this.want = [[], []]; this.note = ''; this.wish = [null, null]; this.list = []; this.took = TOOK_S;       // asked for before it can be done; what is to be made; how long that takes
      this.arr = host.layers ? new L.Arrangement({ layers: host.layers, begin: () => host.separator.begin(), changed: (lanes) => { if (lanes) this.remix = null; host.changed(); } }) : null; if (this.arr) this.arr.record = kept.record !== false;
      const t = setInterval(() => { try { this._tick(); } catch (e) { console.error('decks', e); } }, TICK_MS); if (t.unref) t.unref();
    }

    view() {
      const n = this.info && this.info.beat, s = this.song;
      return {
        fresh: !!this.host.fresh && this.host.fresh(), on: this.on, auto: this.auto, state: this.state, why: this.why, note: this.note, song: s && { name: s.name, title: s.title }, offset: (s && s.offset) || 0, piece: !!(s && s.piece),
        beat: n ? { P: n.P, edge: n.edge, bars: this.info.n, at: n.at || null } : null, wave: this.wave, length: this.info ? this.info.frames / this.info.rate : 0, key: this.info ? keyName(this.info.key) : null, camelot: this.info ? T.camelot(this.info.key) : null,
        decks: this.decks.map((d, k) => ({ state: d.state, name: d.name, title: d.title, stems: d.stems, cells: d.cells, move: d.move, gain: d.gain, duck: d.duck, why: d.why, busyWith: d.busyWith || null, want: this.want[k], raw: !!d.name && this._raw(d.name), say: d.say, error: d.error, wave: d.wave, heard: !!this._heard[k], matches: d.matches || [] })),
        remixes: this.remixes.map(({ id, name, kind, at, song, what }) => ({ id, name, kind, at, song: song && song.title, what })), remix: this.remix, replaying: this.replaying && this.replaying.id, arr: this.arr && this.state === 'ready' ? this.arr.view() : null, canSave: !(s && s.piece) && (this._clips().some((c) => c.length) || (!!this.arr && this.arr.any())), set: !!(this.host.set && this.host.set()), lib: this.lib,
      };
    }
    // For the playlist: every song with its tempo and key, and how well it goes with the one that plays (0..1, or null).
    async library() {
      const a = this.song && this.host.facts(this.song.name) || (this.info && this.info.facts), out = {};
      for (const s of await this.host.songs()) {
        const f = this.host.facts(s.name), rough = !(f && (f.steady || f.in || f.out)) && this.host.tempo ? await this.host.tempo(s.name) : null, loose = rough && rough.bpm && rough.confidence >= 0.4 ? { bpm: Math.round(rough.bpm), loose: true } : null; if (!f) { out[s.name] = loose; continue; }
        const g = f.steady || f.in || f.out, fits = a && a.steady && !s.unsplit && s.name !== this.song.name ? M.STEMS.filter((x) => f.stems[M.STEMS.indexOf(x)] >= 0.2 && SC.over(a, f, [x])) : [];
        const d = this.song && s.name !== this.song.name && this.deep[s.name], best = d && Object.values(d).sort((p, q) => q.score - p.score)[0];
        const o = best ? best.score : fits.length ? Math.max(...fits.map((x) => SC.over(a, f, [x]).score)) : null;
        out[s.name] = { bpm: g ? Math.round(600 / g.P) / 10 : loose ? loose.bpm : null, loose: !g && !!loose, key: keyName(f.key), camelot: T.camelot(f.key), how: best ? [`${best.stems.join(', ')}: ${tempoWord(best.change)}`, ...tuneWord(best.tune), ...partWords(best.parts)].join(', ') : '', near: !!(a && f.key && SC.keys(a.key, f.key) !== null && SC.keys(a.key, f.key) < 2), fit: o === null ? null : Math.round(clamp(o, 0, 1) * 100) / 100, stems: fits };
      }
      return out;
    }

    async handle(m) {
      if (typeof m.on === 'boolean') { this.on = m.on; this._keep(); if (!m.on) this._drop(); this._forget(); }
      if (typeof m.auto === 'boolean') { this.auto = m.auto; this._keep(); if (m.auto) this._fill(); }
      if (m.replay) await this._replay(String(m.replay));
      if (m.save !== undefined) this._save(String(m.save || ''), !!m.set);
      if (m.remove) { this.remixes = this.remixes.filter((r) => r.id !== m.remove); if (this.remix === m.remove) this.remix = null; this._keep(); }
      if (m.rename && m.name) { const r = this.remixes.find((x) => x.id === m.rename); if (r) { r.name = String(m.name).slice(0, 80); this._keep(); } }
      if (m.hint && this.host.hint && this._raw(String(m.hint))) { this.host.hint(String(m.hint)); return; }
      if (m.open) await this._open(String(m.open));
      if (this.arr) { if (m.lane && Array.isArray(m.paint)) this.arr.paint(m.lane, m.paint[0], m.paint[1], !!m.paint[2]); if (typeof m.record === 'boolean') { this.arr.record = m.record; this._keep(); } if (m.back) this.arr.back(); if (m.wipe) this.arr.wipe(); }
      const k = m.deck, d = this.decks[k], list = (x) => (Array.isArray(x) ? M.STEMS.filter((s) => x.includes(s)) : null);
      if (d && m.want) this.want[k] = list(m.want) || [];
      if (d && d.name && !m.from && m.stems && m.stems.length) this.want[k] = list(m.stems);
      if (d && m.from && !(this.state === 'ready')) await this._later(k, m);
      else if (d && m.clear && this.wish[k]) { this.wish[k] = null; this.decks[k] = Object.assign(empty(), { off: true }); }
      else if (d && this.info && this.info.beat) {
        const stems = list(m.stems);
        if (m.from) { const s = await this._find(m.from); if (s) this._ask(k, s, stems); }
        else if (stems && stems.length && d.name) this._load(k, { name: d.name, title: d.title, stems: this._can(d.name, stems), gain: d.gain, duck: (stems.length === ALL) === (d.stems.length === ALL) ? d.duck : undefined, move: d.move, cells: d.cells, strict: true });
        else if (m.next) this._pick(k, true);
        else if (m.clear) { this._retire(k); d.off = true; }
        else if (m.shift && d.state === 'ready') this._load(k, Object.assign(clip(d), { move: d.move + Math.round(clamp(m.shift, -64, 64)) }));
        if (m.gain !== undefined && Number.isFinite(Number(m.gain))) { d.gain = clamp(Number(m.gain), 0, 1.5); this._heard[k] = null; this.remix = null; }
        if (typeof m.duck === 'boolean') { d.duck = m.duck; this._ducked = null; this.remix = null; }
        if (d.state === 'ready' && Array.isArray(m.paint)) this._paint(d, Math.round(m.paint[0]), Math.round(m.paint[1]), !!m.paint[2]);
        if (d.state === 'ready' && typeof m.bring === 'boolean') {
          const b = Math.max(0, Math.floor(this._bar() + 0.05) + 1);
          if (m.bring) this._paint(d, b, BRING, true); else { let e = b; while (d.cells[e] === '1') e++; this._paint(d, b, e - b, false); }
        }
      }
      this.host.changed();
    }
    // Somebody wants this song on that deck: it comes, whatever it is, on the first bar that can be reached.
    _ask(k, s, stems, more) { this.wish[k] = null; this._load(k, Object.assign({ name: s.name, title: s.title, stems: this._chosen(k, s.name, stems), soon: true }, more)); }
    _raw(name) { return !!this.host.raw && this.host.raw(name); }
    async _find(name) { return (this._raw(name) ? await this.host.find(name) : (await this.host.songs()).find((x) => x.name === name)) || null; }
    // Which stems a song brings that somebody puts on deck k: those that were named, or chosen there; of an unsplit song those that
    // are lit there, or else all of it.
    _chosen(k, name, stems) {
      const some = (x) => (x && x.length ? x : null), raw = this._raw(name);
      return this._can(name, some(stems) || some(this.want[k]) || (raw ? some(this.decks[k].name && !this.wish[k] ? this.decks[k].stems : null) || M.STEMS.slice() : this._bestStems(name, k)));
    }
    // The separator for unsplit songs knows no guitar and no piano: they are in the melody.
    _can(name, stems) { if (!this._raw(name) || stems.length === ALL) return stems; const s = stems.map((x) => (x === 'guitar' || x === 'piano' ? 'other' : x)); return M.STEMS.filter((x) => s.includes(x)); }
    async _open(name) {
      const s = await this._find(name); if (!s) return;
      const note = this.note = `Opening ${s.title}. What plays goes on until it is there.`; this.host.changed();
      try { await this.host.open(name); if (this.note === note) this.note = ''; } catch (e) { this.note = `${s.title}: ${e.message || e}`; const n = this.note; const t = setTimeout(() => { if (this.note === n) { this.note = ''; this.host.changed(); } }, 12000); if (t.unref) t.unref(); }
    }
    // Not possible yet: nothing plays, the song is still being looked at, or the Decks were off.
    async _later(k, m) {
      const s = await this._find(m.from); if (!s) return;
      const stems = Array.isArray(m.stems) ? M.STEMS.filter((x) => m.stems.includes(x)) : null;
      if (this.state === 'ready') return this._ask(k, s, stems);
      this.wish[k] = { s, stems }; this.decks[k] = Object.assign(empty(), { state: 'work', name: s.name, title: s.title, stems: stems || this.want[k], why: this.host.now().playing ? 'It comes in as soon as the song that plays is looked at.' : 'It comes in as soon as a song plays.' });
      if (!this.on) { this.on = true; this._keep(); this._forget(); }
      if (this.state === 'wait' || (this.state === 'no' && !(this.host.lacks && this.host.lacks()))) this._begin(this.host.now());
    }
    _paint(d, from, bars, on) {
      const a = clamp(from, 0, d.cells.length), b = clamp(from + bars, a, d.cells.length);
      d.cells = d.cells.slice(0, a) + (on ? '1' : '0').repeat(b - a) + d.cells.slice(b); d.mine = true; this.remix = null; if (this._raw(d.name)) this.host.cells(this.decks.indexOf(d), d.cells);
    }

    /* ---- the song that plays ---- */

    _bar(at = this.host.now().position) {
      const b = this.info.beat, a = b.at; if (!a) return (at - b.edge) / (4 * b.P);
      const n = a.length - 1; if (at < a[0]) return (at - a[0]) / (4 * b.P); if (at >= a[n]) return n + (at - a[n]) / (4 * b.P);
      let lo = 0, hi = n; while (hi - lo > 1) { const q = (lo + hi) >> 1; if (a[q] <= at) lo = q; else hi = q; }
      return lo + (at - a[lo]) / (a[lo + 1] - a[lo]);
    }
    _forget() { if (this.arr) this.arr.clear(); this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = ''; this.run++; this.lib++; }
    // Nothing of another song is to be heard any more.
    _drop(over) { this.decks.forEach((d, k) => { if (d.sound) this.host.arm(k, null, over); if (!this.wish[k]) this.decks[k] = empty(); this._heard[k] = null; }); this._duck([]); }
    _duck(stems) { const s = stems.join(); if (s !== this._ducked) { this._ducked = s; this.host.duck(stems); } }

    _tick() {
      if (this.arr) this._lanes();
      if (!this.on) return;
      const n = this.host.now(), id = n.id || n.song;
      if (this.stale && this.state === 'ready' && !this.replaying && Date.now() - this.compared > (Object.keys(this.deep).length < 20 ? 15000 : 120000)) this._again();
      // A remix is being loaded: its song has to come first, from the top.
      if (this.replaying && this.replaying.ready && !this.song) { if (Date.now() > this._hold) this.replaying = null; else if (n.song !== this.replaying.song || !n.playing || n.position > 3) return; }
      if (id !== (this.song ? this.song.id : null)) {
        // The next piece of the same song: what somebody put on it and is heard goes on there.
        if (this.song && n.song === this.song.name) this.decks.forEach((d, k) => { if (d.asked && d.state === 'ready' && this._heard[k] && !this.wish[k]) this.wish[k] = { s: { name: d.name, title: d.title }, stems: d.stems, more: { gain: d.gain, duck: d.duck } }; });
        // Which is only looked at once it plays: stepping through the list costs nothing.
        if (this.song || !n.song) { this._drop(true); this._forget(); this.remix = null; this.host.changed(); }
        if (n.song && n.playing) this._begin(n);
        return;
      }
      if (this.state === 'wait' && !this.host.busy()) this._begin(n);
      if (this.state !== 'ready') return;
      const bar = this._bar(n.position + LEAD_S), ducked = new Set();
      let news = false;
      this.decks.forEach((d, k) => {
        const on = d.state === 'ready' && d.cells[Math.floor(bar)] === '1' && bar >= 0;
        if (on !== this._heard[k]) { const was = this._heard[k]; this._heard[k] = on; if (d.sound) this.host.level(k, on ? d.gain : 0, on ? IN_MS : OUT_MS); if (!!was !== on) news = true; }
        if (on && d.duck && n.playing) d.stems.forEach((s) => ducked.add(s));
        // Nothing left to come of this one: on to the next clip, or another song's.
        if (d.state === 'ready' && !on && n.playing && bar > 1 && !d.cells.includes('1', Math.floor(bar)) && this.info.n - bar > 40) {
          if (d.coming.length) this._load(k, d.coming.shift(), true); else if (this._picks() && !d.mine && d.cells.includes('1')) this._pick(k);
        }
      });
      this._duck([...ducked]);
      if (news) this.host.changed();
    }

    // The stems of the song itself, or the separator's.
    _lanes() {
      const n = this.host.now(), here = this.on && this.state === 'ready' && this.info.beat && (n.id || n.song) === this.song.id, bar = here ? this._bar(n.position) : 0;
      if (here || this.arr.ran || this.arr.over.size) this.arr.tick({ bar, secs: here ? 4 * this.info.beat.P : 2, playing: !!here && n.playing, position: n.position, t: Date.now() / 1000 });
    }
    async _begin({ song: name, id, offset, mix }) {
      const run = ++this.run, still = () => run === this.run && this.on;
      this.song = { name, id: id || name, title: name.replace(/\.wav$/i, ''), offset: offset || 0, piece: !!id && id !== name, mix: !!mix }; this.info = null; this.deep = {}; this.wave = null; this.state = 'look'; this.why = ''; this.lib++;
      this.host.changed();
      try {
        const all = await this.host.songs(), s = all.find((x) => x.name === name); if (!still()) return;
        const say = (state, why) => { this.state = state; this.why = why; this.host.changed(); };
        const lack = this.host.lacks && this.host.lacks(); if (lack) return say('no', lack);
        if (s) this.song.title = s.title;
        const r = this.replaying && this.replaying.ready && this.replaying.song === name ? this.replaying : null, asked = this.wish.some(Boolean);
        if (this.host.busy() && !r && !asked) return say('wait', 'The PC is busy with splitting or preparing a mix. Stems are picked when that is done; drag a song onto a stem to have it right away.');
        const x = await this.host.look(this.song.id); if (!still()) return;
        this.info = x.info; this.wave = x.wave; this.lib++;
        if (this.arr && x.info.beat) { const l = r && r.live; this.arr.load(x.info.n, l && l.lanes); if (l && l.hears) this.host.separator.set(l.hears); }
        say('ready', !this._picks() && this.song.mix ? '' : x.info.facts.steady ? '' : 'This song has no steady beat, so nothing is picked for it. Drag any song onto a stem: its beat follows this one as well as possible.');
        if (r) {
          this.replaying = null; this.remix = r.id;
          r.clips.forEach((c, k) => { this.decks[k].off = !c.length; if (c.length) { this.decks[k].coming = c.slice(1); this._put(k, c[0], r.ready[k], true); } }); this._compare().then(() => { if (still()) { this._matches(); this.host.changed(); } });
        } else { this.wish.forEach((w, k) => { if (w) this._ask(k, w.s, w.stems, w.more); }); await this._compare(); if (!still()) return; this._fill(); }
        this._matches(); this.host.changed();
      } catch (e) { if (still()) { this.state = 'no'; this.why = 'Could not look at this song: ' + (e.message || e); this.host.changed(); } }
    }

    /* ---- what goes on the decks ---- */

    _picks() { return this.auto && !this.remix && !this.replaying && !(this.song && this.song.mix); }
    _fill() { if (this.state === 'ready' && this._picks()) this.decks.forEach((d, k) => { if (d.state === 'empty' && !d.off) this._pick(k); }); }
    _bestStems(name, k) { const f = this.host.facts(name), a = this.info.facts; for (const [first, ...rest] of f ? KINDS[k] : []) if (f.stems[M.STEMS.indexOf(first)] >= 0.15 && SC.over(a, f, [first])) return [first, ...rest.filter((s) => f.stems[M.STEMS.indexOf(s)] >= 0.15)];
      for (const [first] of f ? KINDS[k] : []) if (f.stems[M.STEMS.indexOf(first)] >= 0.15) return [first]; return KINDS[k][0].slice(0, 1); }
    // Every song beside this one, bar by bar.
    async _compare() {
      const id = this.song.id; this.compared = Date.now(); if (!this.host.compare) return;
      try { const names = (await this.host.songs()).filter((s) => !s.unsplit && s.name !== this.song.name).map((s) => s.name), r = await this.host.compare(id, names); if (this.song && this.song.id === id) { this.deep = r || {}; this.lib++; } } catch (e) { console.error('decks compare', e.message || e); }
    }
    async _matches() {
      const run = this.run, all = await this.host.songs(); if (run !== this.run || !this.info) return;
      this.decks.forEach((d, k) => { d.matches = this._rank(k, all).slice(0, MATCHES).map(({ s, stems, why }) => ({ name: s.name, title: s.title, stems, why })); });
      this.host.changed();
    }
    // Every song that could go on deck k over the one that plays, best first.
    _rank(k, all) {
      const a = this.info.facts, out = [], other = this.decks[1 - k].name, who = (t) => String(t || '').split(' - ')[0].toLowerCase();
      KINDS[k].forEach((stems, rank) => {
        for (const s of all) {
          const f = this.host.facts(s.name); if (!f || s.unsplit || s.name === this.song.name || s.name === other || out.some((o) => o.s === s)) continue;
          const have = stems.filter((x) => f.stems[M.STEMS.indexOf(x)] >= 0.15), loud = f.stems[M.STEMS.indexOf(stems[0])]; if (!have.length || have[0] !== stems[0] || loud < 0.3) continue;
          const d = this.deep[s.name]; let o;
          if (d) { const x = d[stems[0]]; if (!x || x.loose || Math.abs(Math.log(1 + x.change)) > Math.log(1 + NEAR) || x.parts.notes < 0.2 && x.parts.notes !== null) continue; o = { why: [tempoWord(x.change), ...tuneWord(x.tune), ...partWords(x.parts)], score: x.score }; }
          else o = SC.over(a, f, have);
          if (!o) continue;
          out.push({ s, stems: have, why: o.why.join(', '), score: o.score + 0.2 * Math.min(1, loud) - 0.35 * rank - (this.used.includes(s.name) ? 0.4 : 0) - (who(s.title) === who(this.song.title) ? 0.1 : 0) });
        }
      });
      return out.sort((p, q) => q.score - p.score);
    }
    async _pick(k, other) {
      const d = this.decks[k], run = this.run; if (d.picking) return; d.picking = true; const ticket = d.ticket;
      const all = await this.host.songs(); d.picking = false; if (run !== this.run || !this.info || this.decks[k] !== d || d.ticket !== ticket) return;      // somebody has put a song there meanwhile
      const skip = new Set([d.name, ...(d.tried || [])]), best = this._rank(k, all).find((x) => !skip.has(x.s.name));
      if (!best) { if (d.state === 'empty' || other) { d.error = other ? 'No other song fits this one.' : 'No song in the library fits this one yet.'; if (other) { d.tried = []; d.off = true; } this.host.changed(); } return; }
      d.tried = [...(d.tried || []), best.s.name].slice(-30);
      this._load(k, { name: best.s.name, title: best.s.title, stems: best.stems, why: best.why });
    }
    // The clip that was on deck k is over, or gives way: what was heard of it belongs to the remix.
    // on: what it plays goes on until the next is there.
    _retire(k, on) {
      const d = this.decks[k], bar = this.state === 'ready' ? Math.max(0, Math.floor(this._bar()) + 1) : 0;
      if (d.state === 'ready') { const c = clip(d), cells = d.cells.slice(0, bar).padEnd(d.cells.length, '0'); if (cells.includes('1')) d.past.push(Object.assign(c, { cells })); }
      if (d.sound && !on) this.host.arm(k, null);
      this._heard[k] = null;
      this.decks[k] = Object.assign(empty(), { past: d.past, coming: d.coming, tried: d.tried, matches: d.matches, off: d.off });
      return this.decks[k];
    }
    // One at a time, as they are heavy. What a deck plays goes on until the new sound is there.
    _load(k, c, exact) {
      const run = this.run, d = this.decks[k], ticket = d.ticket = (d.ticket || 0) + 1 + Math.random(), was = clip(d), same = d.name === c.name;
      if (!exact) this.remix = null;
      d.loading = c.title; if (d.state !== 'ready') Object.assign(d, { state: 'work', name: c.name, title: c.title, stems: c.stems, why: c.why || '', error: '' }); else d.busyWith = c.title;
      d.off = false; this.host.changed();
      const still = () => run === this.run && this.decks[k].ticket === ticket, raw = this._raw(c.name);
      const failed = (err) => {
        const e = this.decks[k]; e.busyWith = null; e.say = '';
        if (e.state !== 'ready') Object.assign(this.decks[k] = Object.assign(empty(), { past: e.past, coming: e.coming, tried: e.tried, matches: e.matches }), { error: `${c.title}: ${err.message || err}` });
        else e.error = `${c.title}: ${err.message || err}`;
        if (this._picks() && !exact && !c.soon && e.state !== 'ready') this._pick(k);
      };
      const make = async () => {
        if (!still()) return;
        try {
          // By the time it is made the song has gone on.
          const bars = this.took / (4 * this.info.beat.P), now = Math.max(0, this._bar()), after = c.soon ? Math.ceil(now + (this.host.now().playing ? bars : 0)) : Math.ceil(now) + 4, other = this.decks[1 - k], t = Date.now();
          const r = await this.host.render(k, { base: this.song.id, from: c.name, stems: c.stems, move: c.move, tune: c.tune, avoid: other.state === 'ready' ? other.cells : '', after: c.soon || after > 8 ? after : 0, soon: !!c.soon, strict: !!c.strict });
          if (!this.deep[c.name]) this.stale = true;                  // it had to be listened to for this
          this.took = clamp(this.took * 0.5 + (Date.now() - t) / 2000, 3, 40);
          if (!still()) return;
          const ready = this.decks[k].state === 'ready', cells = same && ready && !exact && c.move !== undefined ? this.decks[k].cells : c.cells || r.cells || was.cells;
          if (ready && !same) this._retire(k, true);
          this._put(k, Object.assign({}, c, { cells, stems: r.stems || c.stems }), r, exact);
        } catch (err) {
          if (!still()) return;
          failed(err);
        }
        this.host.changed();
      };
      // What somebody asked for goes before what is picked by itself.
      const go = () => { if (c.soon || c.strict) this.list.unshift(make); else this.list.push(make); this.jobs = this.jobs.catch(() => {}).then(() => { const next = this.list.shift(); return next && next(); }); };
      if (raw) this._live(k, c, still, exact).catch((e) => { if (still()) failed(e); }).then(() => this.host.changed()); else go();
    }
    // A song that was not split: it waits for nothing, as only what is about to be heard is made.
    async _live(k, c, still, exact) {
      const d = this.decks[k], same = d.name === c.name && d.state === 'ready', cells = same && !exact && c.move !== undefined ? d.cells : c.cells;
      const r = await this.host.live(k, { base: this.song.id, from: c.name, stems: c.stems, move: c.move, tune: c.tune, cells }, (text) => { const e = this.decks[k]; if ((still() || e.live === c) && e.say !== text) { e.say = text; this.host.changed(); } });
      if (!still()) return;
      const now = this.decks[k], late = same && now.cells !== cells ? now.cells : r.cells; if (now.state === 'ready' && !same) this._retire(k, true);
      if (r.whole) { c.why = r.whole; c.duck = undefined; }
      this._put(k, Object.assign(c, { cells: late, stems: r.stems }), r, exact); this.decks[k].live = c; if (late !== r.cells) this.host.cells(k, late);
    }

    // Its sound is there: on the deck with it.
    _put(k, c, r, exact) {
      Object.assign(this.decks[k], { state: 'ready', name: c.name, title: c.title, stems: c.stems, move: r.move, tune: r.shift, cells: c.cells, gain: c.gain === undefined ? 1 : c.gain, duck: c.duck === undefined ? c.stems.length < ALL : c.duck !== false, say: '', live: null, wave: r.wave, sound: r.sound, error: '', busyWith: null, mine: !!c.mine, asked: !!c.soon || (this.decks[k].name === c.name && !!this.decks[k].asked),
        why: c.why || [...(r.loose ? ['no steady beat: followed as well as possible'] : []), tempoWord(r.change), ...tuneWord(r.shift), ...partWords(r.parts)].join(', ') });
      this._heard[k] = null; this.host.show(k); this.host.arm(k, r.sound);
      this.used = [...this.used.filter((x) => x !== c.name), c.name].slice(-12);
    }

    // Somebody picked a layer of these stems on a card.
    take(stems, to) { if (this.arr) this.arr.take(stems, to); }
    // The player lost what it had (Pd started again).
    rearm() { this._ducked = ''; this.decks.forEach((d, k) => { this._heard[k] = null; this.host.arm(k, d.sound); }); }
    // From the beginning, with the song that plays.
    again() { this._drop(); this._forget(); this.host.changed(); }
    // The host knows more songs than before.
    // deep: one more was listened to bar by bar (all are compared anew in a while: _again).
    learned(deep) { if (deep) { this.stale = true; return; } this.lib++; if (this.on && this.state === 'ready') { this._fill(); this._matches(); } else this.host.changed(); }
    async _again() { this.stale = false; const run = this.run; await this._compare(); if (run === this.run && this.state === 'ready') { this._fill(); this._matches(); } }

    /* ---- remixes ---- */

    _keep() { this.host.write({ on: this.on, auto: this.auto, record: this.arr ? this.arr.record : undefined, remixes: this.remixes }); }
    _clips() { return this.decks.map((d) => [...d.past, ...(d.state === 'ready' && d.cells.includes('1') ? [clip(d)] : []), ...d.coming]); }
    _save(name, set) {
      const id = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), at = Date.now(), cut = (s) => s.trim().slice(0, 80);
      if (set) {
        const x = this.host.set && this.host.set(); if (!x) return;
        this.remixes.unshift({ id, at, kind: 'set', name: cut(name) || `DJ mix, ${x.play.length} songs`, what: x.play.join(' / '), set: x });
      } else {
        const clips = this._clips(), lanes = this.arr && this.arr.any() ? this.arr.view().lanes : null; if (!this.song || this.song.piece || (!lanes && !clips.some((c) => c.length))) return;
        const live = lanes ? { lanes, hears: this.host.separator.now() } : undefined;
        const what = [...clips.flat().map((c) => `${c.stems.join(', ')} of ${c.title}`), ...(live ? [`live ${L.STEMS.filter((s) => lanes[s].includes('1')).join(', ')}${live.hears.file ? ' of ' + live.hears.file.title : ''}`] : [])].join(' + ');
        this.remixes.unshift({ id, at, kind: 'decks', name: cut(name) || `${this.song.title} remix`, what, song: { name: this.song.name, title: this.song.title }, clips, live });
        this.remix = id;
      }
      this.remixes.length = Math.min(this.remixes.length, MAX_REMIXES); this._keep();
    }
    async _replay(id) {
      const r = this.remixes.find((x) => x.id === id); if (!r) return;
      if (r.kind === 'set') { await this.host.playSet(r.set); return; }
      const have = new Set((await this.host.songs()).map((s) => s.name)), gone = []; for (const c of [r.song, ...r.clips.flat()]) if (!have.has(c.name) && !(c !== r.song && await this._find(c.name))) gone.push(c);
      if (gone.length) { this.why = `Not in the library any more: ${gone.map((c) => c.title).join(', ')}`; return; }
      if (!this.on) { this.on = true; this._keep(); }
      // Its first clips are made before it starts, so none comes too late. What plays now goes on until then.
      const mine = this.replaying = { id, song: r.song.name, clips: r.clips.map((c) => c.map((q) => Object.assign({}, q))), live: r.live, ready: null }, still = () => this.replaying === mine;
      this.why = ''; this.host.changed();
      this.jobs = this.jobs.catch(() => {}).then(async () => {
        if (!still()) return;
        try {
          const ready = [null, null];
          for (const k of [0, 1]) { const c = mine.clips[k][0]; if (c) { ready[k] = this._raw(c.name) ? await this.host.live(k, { base: r.song.name, from: c.name, stems: c.stems, move: c.move, tune: c.tune, cells: c.cells }, () => {}) : await this.host.render(k, { base: r.song.name, from: c.name, stems: c.stems, move: c.move, tune: c.tune === undefined ? 'key' : c.tune, avoid: '', after: 0 }); if (!still()) return; } }
          mine.ready = ready; this._drop(); this._forget();                                 // begun anew even if that song plays already
          this._hold = Date.now() + 10000; this.host.play(r.song.name);
        } catch (e) { if (still()) { this.replaying = null; this.why = 'Could not play it again: ' + (e.message || e); } }
        this.host.changed();
      });
    }
  }

  const api = { Decks, keyName };
  if (node) module.exports = api; else window.SSDecks = api;
})();
