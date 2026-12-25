// The Decks: while a song plays, stems of other songs play along on stems 1 and 2 (input1, input2), in its tempo, on its
// beat and in its key. The song itself goes on untouched. One file for both rigs, as dj.js is; the screen is deckui.js,
// the sound comes from djmash.js (look, place, layer).
//
//   const decks = new SSDecks.Decks(host);   decks.view()   decks.handle(message)
//   { on } { auto }                                    the whole thing; whether it picks and arranges by itself
//   { deck: k, from: name, stems }                     these stems of that song on deck k (0, 1)
//   { deck: k, stems } { deck: k, next: true } { deck: k, clear: true }      other stems, another song, nothing
//   { deck: k, bring: true | false }                   in for 16 bars from the next bar on, or out there
//   { deck: k, paint: [bar, bars, on] } { deck: k, shift: bars } { deck: k, gain: 0..1.5 } { deck: k, duck: on }
//   { save: name, set: true } { replay: id } { rename: id, name } { remove: id }     set: the DJ's mix instead (host.set)
//
// A deck holds one clip at a time: { name, title, stems, move, cells, gain, duck }; cells: one character a bar of the song,
// '1' = heard. A remix is the song and its clips, in the order each deck had them, so it can be played again exactly.
//
// `host` is what differs:
//   songs()          async: [{ name, title, duration, unsplit, parts }]     now()   { song, playing, position }
//   facts(name)      djmash.js facts or null                         look(name)   async: { info, wave } (wave: an id for the page)
//   render(k, { base, from, stems, move, avoid, after })   async: { move, cells, shift, change, wave, sound }
//   arm(k, sound)    this is what deck k plays from now on, along with the song; null: nothing
//   level(k, gain, ms)     duck(stems)    these stems of the song are to be silent       show(k)   stem k is in use
//   busy()           true while the processor is needed for something else
//   play(name)       load a song and start it      set() / playSet(x)   what the DJ plays, as something playSet takes, or null
//   lacks()          (may be missing) why nothing can be played on the decks, or ''; again() once it can
//   fresh()          (may be missing) off only because nobody has opened the screen yet
//   read(), write(x) what is kept: { on, auto, remixes }              changed()
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = node ? require('./djscout.js') : window.SSDJScout, M = node ? require('./djmix.js') : window.SSDJMix;
  const TICK_MS = 40, BRING = 16, MAX_REMIXES = 200, MATCHES = 12, LEAD_S = 0.02;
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
      this._names = [];
      const t = setInterval(() => { try { this._tick(); } catch (e) { console.error('decks', e); } }, TICK_MS); if (t.unref) t.unref();
    }

    view() {
      const n = this.info && this.info.beat;
      return {
        fresh: !!this.host.fresh && this.host.fresh(), on: this.on, auto: this.auto, state: this.state, why: this.why, song: this.song && { name: this.song.name, title: this.song.title },
        beat: n ? { P: n.P, edge: n.edge, bars: this.info.n } : null, wave: this.wave, length: this.info ? this.info.frames / this.info.rate : 0, key: this.info ? keyName(this.info.key) : null,
        decks: this.decks.map((d, k) => ({ state: d.state, name: d.name, title: d.title, stems: d.stems, cells: d.cells, move: d.move, gain: d.gain, duck: d.duck, why: d.why, busyWith: d.busyWith || null, error: d.error, wave: d.wave, heard: !!this._heard[k], matches: d.matches || [] })),
        remixes: this.remixes.map(({ id, name, kind, at, song, what }) => ({ id, name, kind, at, song: song && song.title, what })), remix: this.remix, replaying: this.replaying && this.replaying.id, canSave: this._clips().some((c) => c.length), set: !!(this.host.set && this.host.set()), lib: this.lib,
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
      if (d && this.info && this.info.beat) {
        const stems = Array.isArray(m.stems) ? M.STEMS.filter((s) => m.stems.includes(s)) : null;
        if (m.from) { const s = (await this.host.songs()).find((x) => x.name === m.from); if (s) this._load(k, { name: s.name, title: s.title, stems: stems && stems.length ? stems : this._bestStems(s.name, k) }); }
        else if (stems && stems.length && d.name) this._load(k, { name: d.name, title: d.title, stems, gain: d.gain, duck: d.duck, move: d.move, cells: d.cells });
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
    _paint(d, from, bars, on) {
      const a = clamp(from, 0, d.cells.length), b = clamp(from + bars, a, d.cells.length);
      d.cells = d.cells.slice(0, a) + (on ? '1' : '0').repeat(b - a) + d.cells.slice(b); d.mine = true; this.remix = null;
    }

    /* ---- the song that plays ---- */

    _bar(at = this.host.now().position) { const b = this.info.beat; return (at - b.edge) / (4 * b.P); }
    _forget() { this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = ''; this.run++; this.lib++; }
    // Nothing of another song is to be heard any more.
    _drop() { this.decks.forEach((d, k) => { if (d.sound) this.host.arm(k, null); this.decks[k] = empty(); this._heard[k] = null; }); this._duck([]); }
    _duck(stems) { const s = stems.join(); if (s !== this._ducked) { this._ducked = s; this.host.duck(stems); } }

    _tick() {
      if (!this.on) return;
      const n = this.host.now();
      // A remix is being loaded: its song has to come first, from the top.
      if (this.replaying && this.replaying.ready && !this.song) { if (Date.now() > this._hold) this.replaying = null; else if (n.song !== this.replaying.song || !n.playing || n.position > 3) return; }
      if (n.song !== (this.song ? this.song.name : null)) {
        // Which is only looked at once it plays: stepping through the list costs nothing.
        if (this.song || !n.song) { this._drop(); this._forget(); this.remix = null; this.host.changed(); }
        if (n.song && n.playing) this._begin(n.song);
        return;
      }
      if (this.state === 'wait' && !this.host.busy()) this._begin(n.song);
      if (this.state !== 'ready') return;
      const bar = this._bar(n.position + LEAD_S), ducked = new Set();
      let news = false;
      this.decks.forEach((d, k) => {
        const on = d.state === 'ready' && d.cells[Math.floor(bar)] === '1' && bar >= 0;
        if (on !== this._heard[k]) { const was = this._heard[k]; this._heard[k] = on; if (d.sound) this.host.level(k, on ? d.gain : 0, on ? 25 : 90); if (!!was !== on) news = true; }
        if (on && d.duck && n.playing) d.stems.forEach((s) => ducked.add(s));
        // Nothing left to come of this one: on to the next clip, or another song's.
        if (d.state === 'ready' && !on && n.playing && bar > 1 && !d.cells.includes('1', Math.floor(bar)) && this.info.n - bar > 40) {
          if (d.coming.length) this._load(k, d.coming.shift(), true); else if (this.auto && !this.remix && !this.replaying && !d.mine && d.cells.includes('1')) this._pick(k);
        }
      });
      this._duck([...ducked]);
      if (news) this.host.changed();
    }

    async _begin(name) {
      const run = ++this.run, still = () => run === this.run && this.on;
      this.song = { name, title: name.replace(/\.wav$/i, '') }; this.info = null; this.wave = null; this.state = 'look'; this.why = ''; this.lib++;
      this.host.changed();
      try {
        const all = await this.host.songs(), s = all.find((x) => x.name === name); if (!still()) return;
        const say = (state, why) => { this.state = state; this.why = why; this.host.changed(); };
        const lack = this.host.lacks && this.host.lacks(); if (lack) return say('no', lack);
        if (!s) return say('no', 'This is a finished mix. Pick a song from the playlist to mix other stems into it.');
        if (s.unsplit) return say('no', 'This song is not split into stems yet. Split it first, then other songs can be mixed in.');
        if (s.parts) return say('no', 'This song is stored in several parts, so stems cannot be lined up with it.');
        this.song.title = s.title;
        const r = this.replaying && this.replaying.ready && this.replaying.song === name ? this.replaying : null;
        if (this.host.busy() && !r) return say('wait', 'Waiting: the PC is busy with splitting or preparing a mix. The matching starts when that is done.');
        const x = await this.host.look(name); if (!still()) return;
        this.info = x.info; this.wave = x.wave; this.lib++;
        if (!x.info.beat) return say('no', 'No steady beat in this song to line other stems up with.');
        say('ready', '');
        if (r) {
          this.replaying = null; this.remix = r.id;
          r.clips.forEach((c, k) => { this.decks[k].off = !c.length; if (c.length) { this.decks[k].coming = c.slice(1); this._put(k, c[0], r.ready[k], true); } });
        } else this._fill();
        this._matches(); this.host.changed();
      } catch (e) { if (still()) { this.state = 'no'; this.why = 'Could not look at this song: ' + (e.message || e); this.host.changed(); } }
    }

    /* ---- what goes on the decks ---- */

    _fill() { if (this.state === 'ready' && this.auto && !this.remix && !this.replaying) this.decks.forEach((d, k) => { if (d.state === 'empty' && !d.off) this._pick(k); }); }
    _bestStems(name, k) { const f = this.host.facts(name), a = this.info.facts; for (const [first, ...rest] of f ? KINDS[k] : []) if (f.stems[M.STEMS.indexOf(first)] >= 0.15 && SC.over(a, f, [first])) return [first, ...rest.filter((s) => f.stems[M.STEMS.indexOf(s)] >= 0.15)]; return KINDS[k][0].slice(0, 1); }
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
          const f = this.host.facts(s.name); if (!f || s.unsplit || s.parts || s.name === this.song.name || s.name === other || out.some((o) => o.s === s)) continue;
          const have = stems.filter((x) => f.stems[M.STEMS.indexOf(x)] >= 0.15), loud = f.stems[M.STEMS.indexOf(stems[0])]; if (!have.length || have[0] !== stems[0] || loud < 0.3) continue;
          const o = SC.over(a, f, have); if (!o) continue;
          out.push({ s, stems: have, why: o.why.join(', '), score: o.score + 0.2 * Math.min(1, loud) - 0.35 * rank - (this.used.includes(s.name) ? 0.4 : 0) - (who(s.title) === who(this.song.title) ? 0.1 : 0) });
        }
      });
      return out.sort((p, q) => q.score - p.score);
    }
    async _pick(k, other) {
      const d = this.decks[k], run = this.run; if (d.picking) return; d.picking = true;
      const all = await this.host.songs(); d.picking = false; if (run !== this.run || !this.info) return;
      const skip = new Set([d.name, ...(d.tried || [])]), best = this._rank(k, all).find((x) => !skip.has(x.s.name));
      if (!best) { if (d.state === 'empty' || other) { d.error = other ? 'No other song fits this one.' : 'No song in the library fits this one yet.'; if (other) { d.tried = []; d.off = true; } this.host.changed(); } return; }
      d.tried = [...(d.tried || []), best.s.name].slice(-30);
      this._load(k, { name: best.s.name, title: best.s.title, stems: best.stems, why: best.why });
    }
    // The clip that was on deck k is over, or gives way: what was heard of it belongs to the remix.
    _retire(k) {
      const d = this.decks[k], bar = this.state === 'ready' ? Math.max(0, Math.floor(this._bar()) + 1) : 0;
      if (d.state === 'ready') { const c = clip(d), cells = d.cells.slice(0, bar).padEnd(d.cells.length, '0'); if (cells.includes('1')) d.past.push(Object.assign(c, { cells })); }
      if (d.sound) this.host.arm(k, null);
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
      this.jobs = this.jobs.catch(() => {}).then(async () => {
        if (!still()) return;
        try {
          const after = Math.max(0, Math.ceil(this._bar()) + 4), other = this.decks[1 - k];
          const r = await this.host.render(k, { base: this.song.name, from: c.name, stems: c.stems, move: c.move, avoid: other.state === 'ready' ? other.cells : '', after: after > 8 ? after : 0 });
          if (!still()) return;
          const ready = this.decks[k].state === 'ready', cells = same && ready && !exact ? this.decks[k].cells : c.cells || r.cells || was.cells;
          if (ready && !same) this._retire(k);
          this._put(k, Object.assign({}, c, { cells }), r, exact);
        } catch (err) {
          if (!still()) return;
          const e = this.decks[k]; e.busyWith = null;
          if (e.state !== 'ready') Object.assign(this.decks[k] = Object.assign(empty(), { past: e.past, coming: e.coming, tried: e.tried, matches: e.matches }), { error: `${c.title}: ${err.message || err}` });
          else e.error = `${c.title}: ${err.message || err}`;
          if (this.auto && !exact && e.state !== 'ready') this._pick(k);
        }
        this.host.changed();
      });
    }

    // Its sound is there: on the deck with it.
    _put(k, c, r, exact) {
      Object.assign(this.decks[k], { state: 'ready', name: c.name, title: c.title, stems: c.stems, move: r.move, cells: c.cells, gain: c.gain === undefined ? 1 : c.gain, duck: c.duck !== false, wave: r.wave, sound: r.sound, error: '', busyWith: null, mine: false,
        why: c.why || [Math.abs(r.change) < 0.004 ? 'the same tempo' : `tempo changed by ${Math.max(1, Math.round(Math.abs(r.change) * 100))}%`, ...(r.shift ? [`key moved by ${Math.abs(r.shift) === 1 ? 'a semitone' : 'two semitones'}`] : [])].join(', ') });
      this._heard[k] = null; this.host.show(k); this.host.level(k, 0, 5); this.host.arm(k, r.sound);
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
        const clips = this._clips(); if (!this.song || !clips.some((c) => c.length)) return;
        const what = clips.flat().map((c) => `${c.stems.join(', ')} of ${c.title}`).join(' + ');
        this.remixes.unshift({ id, at, kind: 'decks', name: cut(name) || `${this.song.title} remix`, what, song: this.song, clips });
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
