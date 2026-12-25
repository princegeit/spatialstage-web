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
//   { save: name, set: true } { replay: id } { rename: id, name } { remove: id }     set: the DJ's mix instead (host.set)
//
// A deck holds one clip at a time: { name, title, stems, move, cells, gain, duck }; cells: one character a bar of the song,
// '1' = heard. A remix is the song and its clips, in the order each deck had them, so it can be played again exactly.
//
// `host` is what differs:
//   songs()          async: [{ name, title, duration, unsplit }]
//   now()            { song, playing, position; id, offset, mix }: position is within `id` (missing: the song), one of the pieces a long
//                    song or a DJ mix is played in, which starts `offset` seconds into it; mix: made by the DJ, nothing is added by itself
//   facts(name)      djmash.js facts or null                         look(id)   async: { info, wave } (wave: an id for the page)
//   render(k, { base (an id), from, stems, move, avoid, after, soon, strict })   async: { move, cells, shift, change, loose, stems, wave, sound }
//   arm(k, sound, over)    this is what deck k plays from now on, along with the song; null: nothing (over: its song is over, too)
//   level(k, gain, ms)     duck(stems)    these stems of the song are to be silent       show(k)   stem k is in use
//   busy()           true while the processor is needed for something else
//   play(name)       load a song and start it      set() / playSet(x)   what the DJ plays, as something playSet takes, or null
//   lacks()          (may be missing) why nothing can be played on the decks, or ''; again() once it can
//   fresh()          (may be missing) off only because nobody has opened the screen yet
//   read(), write(x) what is kept: { on, auto, remixes }              changed()
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = node ? require('./djscout.js') : window.SSDJScout, M = node ? require('./djmix.js') : window.SSDJMix;
  const TICK_MS = 40, BRING = 16, MAX_REMIXES = 200, MATCHES = 12, LEAD_S = 0.02, IN_MS = 120, OUT_MS = 450, TOOK_S = 12;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const keyName = (k) => (k && k.confidence >= 0.1 ? KEYS[k.root] + (k.minor ? 'm' : '') : null);
  const KINDS = [[['vocals'], ['other', 'guitar']], [['other'], ['drums'], ['vocals']]];       // what each deck looks for, best first
  const empty = () => ({ state: 'empty', name: null, title: '', stems: [], move: 0, cells: '', gain: 1, duck: true, why: '', error: '', wave: null, sound: null, past: [], coming: [] });
  const clip = (d) => ({ name: d.name, title: d.title, stems: d.stems, move: d.move, cells: d.cells, gain: d.gain, duck: d.duck });

  class Decks {
    constructor(host) {
      this.host = host;
      const kept = host.read() || {};
      this.on = kept.on !== false; this.auto = kept.auto !== false; this.remixes = Array.isArray(kept.remixes) ? kept.remixes : [];
      this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = '';
      this.decks = [empty(), empty()]; this.run = 0; this.jobs = Promise.resolve();
      this.used = []; this.lib = 0; this.remix = null; this.replaying = null; this._heard = [null, null]; this._ducked = '';
      this.wish = [null, null]; this.list = []; this.took = TOOK_S;       // asked for before it can be done; what is to be made; how long that takes
      const t = setInterval(() => { try { this._tick(); } catch (e) { console.error('decks', e); } }, TICK_MS); if (t.unref) t.unref();
    }

    view() {
      const n = this.info && this.info.beat, s = this.song;
      return {
        fresh: !!this.host.fresh && this.host.fresh(), on: this.on, auto: this.auto, state: this.state, why: this.why, song: s && { name: s.name, title: s.title }, offset: (s && s.offset) || 0, piece: !!(s && s.piece),
        beat: n ? { P: n.P, edge: n.edge, bars: this.info.n, at: n.at || null } : null, wave: this.wave, length: this.info ? this.info.frames / this.info.rate : 0, key: this.info ? keyName(this.info.key) : null,
        decks: this.decks.map((d, k) => ({ state: d.state, name: d.name, title: d.title, stems: d.stems, cells: d.cells, move: d.move, gain: d.gain, duck: d.duck, why: d.why, busyWith: d.busyWith || null, error: d.error, wave: d.wave, heard: !!this._heard[k], matches: d.matches || [] })),
        remixes: this.remixes.map(({ id, name, kind, at, song, what }) => ({ id, name, kind, at, song: song && song.title, what })), remix: this.remix, replaying: this.replaying && this.replaying.id, canSave: !(s && s.piece) && this._clips().some((c) => c.length), set: !!(this.host.set && this.host.set()), lib: this.lib,
      };
    }
    // For the playlist: every song with its tempo and key, and how well it goes with the one that plays (0..1, or null).
    async library() {
      const a = this.song && this.host.facts(this.song.name) || (this.info && this.info.facts), out = {};
      for (const s of await this.host.songs()) {
        const f = this.host.facts(s.name); if (!f) { out[s.name] = null; continue; }
        const g = f.steady || f.in || f.out, fits = a && a.steady && !s.unsplit && s.name !== this.song.name ? M.STEMS.filter((x) => f.stems[M.STEMS.indexOf(x)] >= 0.2 && SC.over(a, f, [x])) : [];
        const o = fits.length ? Math.max(...fits.map((x) => SC.over(a, f, [x]).score)) : null;
        out[s.name] = { bpm: g ? Math.round(600 / g.P) / 10 : null, key: keyName(f.key), fit: o === null ? null : Math.round(clamp(o, 0, 1) * 100) / 100, stems: fits };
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
      const k = m.deck, d = this.decks[k];
      if (d && m.from && !(this.state === 'ready')) await this._later(k, m);
      else if (d && m.clear && this.wish[k]) { this.wish[k] = null; this.decks[k] = Object.assign(empty(), { off: true }); }
      else if (d && this.info && this.info.beat) {
        const stems = Array.isArray(m.stems) ? M.STEMS.filter((s) => m.stems.includes(s)) : null;
        if (m.from) { const s = (await this.host.songs()).find((x) => x.name === m.from); if (s) this._ask(k, s, stems); }
        else if (stems && stems.length && d.name) this._load(k, { name: d.name, title: d.title, stems, gain: d.gain, duck: d.duck, move: d.move, cells: d.cells, strict: true });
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
    _ask(k, s, stems, more) { this.wish[k] = null; this._load(k, Object.assign({ name: s.name, title: s.title, stems: stems && stems.length ? stems : this._bestStems(s.name, k), soon: true }, more)); }
    // Not possible yet: nothing plays, the song is still being looked at, or the Decks were off.
    async _later(k, m) {
      const s = (await this.host.songs()).find((x) => x.name === m.from); if (!s) return;
      const stems = Array.isArray(m.stems) ? M.STEMS.filter((x) => m.stems.includes(x)) : null;
      if (this.state === 'ready') return this._ask(k, s, stems);
      this.wish[k] = { s, stems }; this.decks[k] = Object.assign(empty(), { state: 'work', name: s.name, title: s.title, stems: stems || [], why: this.host.now().playing ? 'It comes in as soon as the song that plays is looked at.' : 'It comes in as soon as a song plays.' });
      if (!this.on) { this.on = true; this._keep(); this._forget(); }
      if (this.state === 'wait' || (this.state === 'no' && !(this.host.lacks && this.host.lacks()))) this._begin(this.host.now());
    }
    _paint(d, from, bars, on) {
      const a = clamp(from, 0, d.cells.length), b = clamp(from + bars, a, d.cells.length);
      d.cells = d.cells.slice(0, a) + (on ? '1' : '0').repeat(b - a) + d.cells.slice(b); d.mine = true; this.remix = null;
    }

    /* ---- the song that plays ---- */

    _bar(at = this.host.now().position) {
      const b = this.info.beat, a = b.at; if (!a) return (at - b.edge) / (4 * b.P);
      const n = a.length - 1; if (at < a[0]) return (at - a[0]) / (4 * b.P); if (at >= a[n]) return n + (at - a[n]) / (4 * b.P);
      let lo = 0, hi = n; while (hi - lo > 1) { const q = (lo + hi) >> 1; if (a[q] <= at) lo = q; else hi = q; }
      return lo + (at - a[lo]) / (a[lo + 1] - a[lo]);
    }
    _forget() { this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = ''; this.run++; this.lib++; }
    // Nothing of another song is to be heard any more.
    _drop(over) { this.decks.forEach((d, k) => { if (d.sound) this.host.arm(k, null, over); if (!this.wish[k]) this.decks[k] = empty(); this._heard[k] = null; }); this._duck([]); }
    _duck(stems) { const s = stems.join(); if (s !== this._ducked) { this._ducked = s; this.host.duck(stems); } }

    _tick() {
      if (!this.on) return;
      const n = this.host.now(), id = n.id || n.song;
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

    async _begin({ song: name, id, offset, mix }) {
      const run = ++this.run, still = () => run === this.run && this.on;
      this.song = { name, id: id || name, title: name.replace(/\.wav$/i, ''), offset: offset || 0, piece: !!id && id !== name, mix: !!mix }; this.info = null; this.wave = null; this.state = 'look'; this.why = ''; this.lib++;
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
        say('ready', !this._picks() && this.song.mix ? '' : x.info.facts.steady ? '' : 'This song has no steady beat, so nothing is picked for it. Drag any song onto a stem: its beat follows this one as well as possible.');
        if (r) {
          this.replaying = null; this.remix = r.id;
          r.clips.forEach((c, k) => { this.decks[k].off = !c.length; if (c.length) { this.decks[k].coming = c.slice(1); this._put(k, c[0], r.ready[k], true); } });
        } else { this.wish.forEach((w, k) => { if (w) this._ask(k, w.s, w.stems, w.more); }); this._fill(); }
        this._matches(); this.host.changed();
      } catch (e) { if (still()) { this.state = 'no'; this.why = 'Could not look at this song: ' + (e.message || e); this.host.changed(); } }
    }

    /* ---- what goes on the decks ---- */

    _picks() { return this.auto && !this.remix && !this.replaying && !(this.song && this.song.mix); }
    _fill() { if (this.state === 'ready' && this._picks()) this.decks.forEach((d, k) => { if (d.state === 'empty' && !d.off) this._pick(k); }); }
    _bestStems(name, k) { const f = this.host.facts(name), a = this.info.facts; for (const [first, ...rest] of f ? KINDS[k] : []) if (f.stems[M.STEMS.indexOf(first)] >= 0.15 && SC.over(a, f, [first])) return [first, ...rest.filter((s) => f.stems[M.STEMS.indexOf(s)] >= 0.15)];
      for (const [first] of f ? KINDS[k] : []) if (f.stems[M.STEMS.indexOf(first)] >= 0.15) return [first]; return KINDS[k][0].slice(0, 1); }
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
          const o = SC.over(a, f, have); if (!o) continue;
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
      const still = () => run === this.run && this.decks[k].ticket === ticket;
      const make = async () => {
        if (!still()) return;
        try {
          // By the time it is made the song has gone on.
          const bars = this.took / (4 * this.info.beat.P), now = Math.max(0, this._bar()), after = c.soon ? Math.ceil(now + (this.host.now().playing ? bars : 0)) : Math.ceil(now) + 4, other = this.decks[1 - k], t = Date.now();
          const r = await this.host.render(k, { base: this.song.id, from: c.name, stems: c.stems, move: c.move, avoid: other.state === 'ready' ? other.cells : '', after: c.soon || after > 8 ? after : 0, soon: !!c.soon, strict: !!c.strict });
          this.took = clamp(this.took * 0.5 + (Date.now() - t) / 2000, 3, 40);
          if (!still()) return;
          const ready = this.decks[k].state === 'ready', cells = same && ready && !exact && c.move !== undefined ? this.decks[k].cells : c.cells || r.cells || was.cells;
          if (ready && !same) this._retire(k, true);
          this._put(k, Object.assign({}, c, { cells, stems: r.stems || c.stems }), r, exact);
        } catch (err) {
          if (!still()) return;
          const e = this.decks[k]; e.busyWith = null;
          if (e.state !== 'ready') Object.assign(this.decks[k] = Object.assign(empty(), { past: e.past, coming: e.coming, tried: e.tried, matches: e.matches }), { error: `${c.title}: ${err.message || err}` });
          else e.error = `${c.title}: ${err.message || err}`;
          if (this._picks() && !exact && !c.soon && e.state !== 'ready') this._pick(k);
        }
        this.host.changed();
      };
      // What somebody asked for goes before what is picked by itself.
      if (c.soon || c.strict) this.list.unshift(make); else this.list.push(make);
      this.jobs = this.jobs.catch(() => {}).then(() => { const next = this.list.shift(); return next && next(); });
    }

    // Its sound is there: on the deck with it.
    _put(k, c, r, exact) {
      Object.assign(this.decks[k], { state: 'ready', name: c.name, title: c.title, stems: c.stems, move: r.move, cells: c.cells, gain: c.gain === undefined ? 1 : c.gain, duck: c.duck !== false, wave: r.wave, sound: r.sound, error: '', busyWith: null, mine: false, asked: !!c.soon || (this.decks[k].name === c.name && !!this.decks[k].asked),
        why: c.why || [...(r.loose ? ['no steady beat: followed as well as possible'] : []), Math.abs(r.change) < 0.004 ? 'the same tempo' : `tempo changed by ${Math.max(1, Math.round(Math.abs(r.change) * 100))}%`, ...(r.shift ? [`key moved by ${Math.abs(r.shift) === 1 ? 'a semitone' : 'two semitones'}`] : [])].join(', ') });
      this._heard[k] = null; this.host.show(k); this.host.arm(k, r.sound);
      this.used = [...this.used.filter((x) => x !== c.name), c.name].slice(-12);
    }

    // The player lost what it had (Pd started again).
    rearm() { this._ducked = ''; this.decks.forEach((d, k) => { this._heard[k] = null; this.host.arm(k, d.sound); }); }
    // From the beginning, with the song that plays.
    again() { this._drop(); this._forget(); this.host.changed(); }
    // The host knows more songs than before.
    learned() { this.lib++; if (this.on && this.state === 'ready') { this._fill(); this._matches(); } else this.host.changed(); }

    /* ---- remixes ---- */

    _keep() { this.host.write({ on: this.on, auto: this.auto, remixes: this.remixes }); }
    _clips() { return this.decks.map((d) => [...d.past, ...(d.state === 'ready' && d.cells.includes('1') ? [clip(d)] : []), ...d.coming]); }
    _save(name, set) {
      const id = Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), at = Date.now(), cut = (s) => s.trim().slice(0, 80);
      if (set) {
        const x = this.host.set && this.host.set(); if (!x) return;
        this.remixes.unshift({ id, at, kind: 'set', name: cut(name) || `DJ mix, ${x.play.length} songs`, what: x.play.join(' / '), set: x });
      } else {
        const clips = this._clips(); if (!this.song || this.song.piece || !clips.some((c) => c.length)) return;
        const what = clips.flat().map((c) => `${c.stems.join(', ')} of ${c.title}`).join(' + ');
        this.remixes.unshift({ id, at, kind: 'decks', name: cut(name) || `${this.song.title} remix`, what, song: { name: this.song.name, title: this.song.title }, clips });
        this.remix = id;
      }
      this.remixes.length = Math.min(this.remixes.length, MAX_REMIXES); this._keep();
    }
    async _replay(id) {
      const r = this.remixes.find((x) => x.id === id); if (!r) return;
      if (r.kind === 'set') { await this.host.playSet(r.set); return; }
      const have = new Set((await this.host.songs()).map((s) => s.name)), gone = [r.song, ...r.clips.flat()].filter((c) => !have.has(c.name));
      if (gone.length) { this.why = `Not in the library any more: ${gone.map((c) => c.title).join(', ')}`; return; }
      if (!this.on) { this.on = true; this._keep(); }
      // Its first clips are made before it starts, so none comes too late. What plays now goes on until then.
      const mine = this.replaying = { id, song: r.song.name, clips: r.clips.map((c) => c.map((q) => Object.assign({}, q))), ready: null }, still = () => this.replaying === mine;
      this.why = ''; this.host.changed();
      this.jobs = this.jobs.catch(() => {}).then(async () => {
        if (!still()) return;
        try {
          const ready = [null, null];
          for (const k of [0, 1]) { const c = mine.clips[k][0]; if (c) { ready[k] = await this.host.render(k, { base: r.song.name, from: c.name, stems: c.stems, move: c.move, avoid: '', after: 0 }); if (!still()) return; } }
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
