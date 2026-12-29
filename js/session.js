// The session and its arrangement: every stem has slots with sources in them, of which one plays; and a timeline along
// the song that says which source plays in which bars. What nobody chose is the song's own stem. One file for both rigs, as
// dj.js is; the screen is sessionui.js, the sound of a song's stem comes from djmash.js and decklive.js.
//
//   const session = new SSSession.Session(host);   session.view()   session.handle(message)
//
// A source: { id, kind, title, gain, ... }
//   song                         the song's own stem: the first slot of every stem the song has (id 'song')
//   clip   name, part            a stem of another song (part 'all': all of it), in tempo and key, over and over. Never refused. Which one it is says the stem it
//                                lies on. whole: the song is not split and "Live sep" is off, so all of it is heard
//   live   source, file          out of the live separator, which hears one thing at a time (vocals, drums, bass, other)
//   inst   inst                  an instrument          dev  device, label    a sound input          link  url    online audio
//
// Messages:
//   { drop: { stem | scene, slot, bar, src, like: { stem, id, clip } } }     into a slot (the first free one if that is none); bar: onto the timeline, too. like: it was
//                                                  dragged there from another stem: this one plays its own part of that song, lying as that one does
//   { press: { stem, id } }  { start: { stem, id } }     start it, or stop it if it plays: then the song's own is back, and of
//                                                  that nothing. From the next `quant` on (0: at once, or 0.25, 1, 4, 8 bars)
//   { scene: i }  { quant }  { out: { stem, id } }  { gain: { stem, id, gain } }  { back: true | stem }  { record: on }
//   { clip: { stem, id, from, bars } }  { cut: { stem, id } }  { undo: true }
//   { pick: { stem, how: 'start' | 'add' | 'next', bar, to } }     the recommendation. add: into a slot; and onto the timeline, bar 'all': wherever it
//                                                  goes best; a number: only the part of that which lies there (to: moved to that bar)
//   { fix: { stem, id, beats | ms | tune | speed | ai } }     a stem of another song lined up by hand, in its slot and all its clips: so many beats
//                                                  later than now, so many ms beside the beat, so many semitones up, 0.5 or 2 times as fast (1: as it goes best); ai: true: as the AI has it
//   { ai: { stem, on } }                          whether anything is searched for that stem, and recommended (kept)
//   { sep: on }                                   "Live sep": songs that are not split are separated while they play (kept)
//   { live: { on, source, file, device } }        the separator on all four stems, or off
//   { save: name, set }  { replay: id }  { rename: id, name }  { remove: id }  { open: name }  { hint: name }
//
// Where a stem of another song lies is the `place` of its slot (as it was started by hand last) and of every clip: { move, tune, f, a, z, P, edge }, see
// djmatch.js rank (no P, v 2: the beat of that song was followed): the bar of this song its first one lies on, and what is needed to know which of its bars is heard where (saved before 2027: { move,
// tune, first, len }). It comes from the analysis: the bars it goes best with, or, started or put anywhere else, the best for there. What somebody
// changed is the source's `fix`: { beats, ms, tune, speed }, by: how many beats in all.
// `before`: whose slots and remixes were kept before one tempo was looked for through a whole song (djmash.js stale); they are counted anew when they are opened (recount).
// Bars are counted from the first one of the song's beat, which is 0. Where that only begins later those before it are negative, down to the first whole one there is (_low).
//
// Somebody's own choice holds until back(); the other stems go on with the timeline. What was played by hand is remembered and
// goes into a saved remix; with `record` on it is written on the timeline. Slots and timeline are kept for every song.
//
// `host`: songs() now() facts(name) tempo(name) look(id) raw(name) find(name) compare(id, names) hint(name) open(name) play(name)
//         busy() lacks() set() playSet(x) read() write(x) changed()     as they always were (server.js, app.js). hint(name, stems): these may be started soon
//   stems()                 [{ stem, input, part }] that are on the stage          layers     layers.js Layers
//   voices                  how many clips can sound or stand ready at once        settle     ms from arm() until it can be heard
//   render({ base, from, stems, move, beats, tune, speed, ms, after, old }, say)     async: { move, shift, change, loose, stems, parts, first, last, on, a, z, f, P, edge, at, was, sound, wave, quick }
//                           of a split song. move, tune missing: what goes best from bar `after` on, and `beats` later. quick: only put at another place. at: when each of its bars
//                           begins, if its beat was followed. old: `move` may be from before its beat was known better; was: so it was, and is another now
//   live(the same, say, begun)     async: of a song that is not split, made while it plays; faint: hardly anything of that was found in it. begun(stop) is called with a way to end it
//   own()                   optional: { busy, say, error, news } of the song that plays itself, if that is not split: whether its stems are still to come, and why; news:
//                           another number: more is known of how loud its stems are. null: there is no "Live sep" here
//   stemsOf(name)           by what name its page knows how loud the stems of that song are along it (sessionui.js stemWaves), or null      fresh()   optional: { that name: another
//                           number when more is known of them }: of a song that is not split, as far as it was separated
//   arm(v, sound, stem, over)   voice v plays that along with the song on that stem, silently at first; null: nothing
//   armedAt(v)              when it was given that, null: not yet (missing: at once)
//   level(v, gain, ms)      drop(take)   its sound is not needed any more
//   switched()              optional: the AI was turned on or off for a stem; off() says for which of the song's it is
//   ext                     sources.js Sources: what is not a clip (live, inst, dev, link)
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, SC = node ? require('./djscout.js') : window.SSDJScout, M = node ? require('./djmix.js') : window.SSDJMix, T = node ? require('./djmatch.js') : window.SSDJMatch, { peaks, PEAK_RATE, barOf, barTime } = node ? require('./djmash.js') : window.SSDJMash;
  const MOST_MS = 200, MOST_TUNE = 6, SPEEDS = [0.5, 1, 2], TICK_MS = 20, LEAD_S = 0.02, IN_MS = 90, OUT_MS = 90, SOON_S = 12, ROWS = 4, MAX_SLOTS = 24, CLIP = 16, MAX_REMIXES = 200, MAX_SETS = 300, MOST = 40, ALL = M.STEMS.length;
  const KIT = ['kick', 'snare', 'toms', 'hihat', 'ride', 'crash'], SPLIT = ['vocals', 'drums', 'bass', 'other'], QUANTS = [0, 0.25, 1, 4, 8], FIXED = new Set(['song', 'none']);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v)), KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'], cut = (s, n) => String(s || '').trim().slice(0, n);
  const NEAR = 0.12, tempoWord = (c) => (Math.abs(c) < 0.004 ? 'same tempo' : `tempo changed by ${Math.max(1, Math.round(Math.abs(c) * 100))}%`), tuneWord = (t) => (t ? [`key moved ${t > 0 ? 'up' : 'down'} by ${Math.abs(t) === 1 ? 'a semitone' : Math.abs(t) + ' semitones'}`] : []);
  const partWords = (p) => (p ? [...(p.notes === null || p.notes === undefined ? [] : [p.notes >= 0.6 ? 'the notes go together well' : p.notes >= 0.35 ? 'the notes go together' : 'the notes may rub']), ...(p.chords !== null && p.chords >= 0.5 ? ['the chords change alike'] : []), ...(p.form >= 0.5 ? ['new parts start together'] : [])] : []);
  const keyName = (k) => (k && k.confidence >= 0.1 ? KEYS[k.root] + (k.minor ? 'm' : '') : null);
  let count = 0; const newId = () => Date.now().toString(36) + (++count).toString(36) + Math.floor(Math.random() * 1296).toString(36);
  // What went wrong, in words: where a file is gone there is only a code for it.
  const wrong = (e) => { const m = String((e && e.message) || e); return /\bENOENT\b/.test(m) ? 'its file is not there any more' : m; };
  const plain = (x) => JSON.parse(JSON.stringify(x, (k, v) => (k[0] === '_' ? undefined : v)));
  const track = () => ({ slots: [], clips: [], hand: null, next: null, cur: { id: 'song' }, turn: 0, log: [] });

  // Clips never lie over each other: these bars are made free, and what is left of the others stays where it was.
  function carve(clips, from, bars, but) {
    const end = from + bars, out = [];
    for (const c of clips) {
      if (c === but) continue; const e = c.from + c.bars; if (e <= from || c.from >= end) { out.push(c); continue; }
      if (c.from < from) out.push(Object.assign({}, c, { bars: from - c.from })); if (e > end) out.push(Object.assign({}, c, { id: c.from < from ? newId() : c.id, from: end, bars: e - end }));
    }
    return out;
  }

  // Where that is, with what somebody changed, as it comes round at a bar (null: the first time): from bar `first` on, again and again after `len` bars.
  function lies(place, fix, bar) {
    if (!place || !Number.isFinite(place.move)) return null;
    const x = fix || {}, speed = x.speed || 1, by = (x.beats || 0) / 4, f = (place.f || 1) * speed, o = { move: place.move + by, f, speed, tune: x.tune === undefined ? place.tune : x.tune, ms: x.ms || 0, first: null, len: 0 };
    if (place.z) { o.first = Math.floor(o.move + place.a / f + 1e-6); o.len = Math.max(4, Math.ceil((o.move + place.z / f - o.first) / 4 - 1e-6) * 4); } else if (place.len) { o.first = Math.floor(place.first + by); o.len = place.len; }
    if (o.len && bar !== null) { const n = Math.floor((bar - o.first) / o.len) * o.len; o.move += n; o.first += n; }
    o.key = [o.move, o.tune, speed, o.ms].join('|'); return o;
  }
  // The same, but for the times it comes round.
  const alike = (a, b) => !!a && a.tune === b.tune && a.speed === b.speed && a.ms === b.ms && (b.len ? (a.move - b.move) % b.len === 0 : a.move === b.move);
  const shifted = (p, bars) => Object.assign({}, p, { move: p.move + bars }, p.first === undefined ? {} : { first: p.first + bars });
  const placeOf = ({ move, tune, f, a, z, P, edge, v }) => (Number.isFinite(move) ? plain({ move, tune, f, a, z, P, edge, v }) : null);
  // Slots and timeline of a song whose beat was found anew since then (was: as it had been). Everything stays at its moment, to the beat; only the bars are called otherwise.
  function recount(tracks, was, { beat: B, n }) {
    const to = (b) => barOf(B, barTime(was, b)), like = Math.abs(Math.log(B.P / was.P)) < Math.log(1.1), low = Math.min(0, Math.ceil(barOf(B, 0) - 0.02)), put = (o, b) => { if (!o.place) return; if (like) o.place = shifted(o.place, Math.round(4 * (to(b) - b)) / 4); else delete o.place; };
    for (const t of Object.values(tracks)) {
      for (const x of t.slots) if (x) put(x, barOf(was, barTime(B, n >> 1)));
      let l = []; for (const c of t.clips) { put(c, c.from); const a = clamp(Math.round(to(c.from)), low, n - 1), z = clamp(Math.round(to(c.from + c.bars)), a + 1, n); l = [...carve(l, a, z - a), Object.assign(c, { from: a, bars: z - a })]; } t.clips = l.sort((p, q) => p.from - q.from);
    }
  }
  const partOf = (x) => (x.whole ? 'all' : x.part);
  const same = (a, b) => ['kind', 'name', 'part', 'source', 'inst', 'device', 'pair', 'url'].every((k) => a[k] === b[k]) && JSON.stringify(a.file) === JSON.stringify(b.file);
  const sameLive = (a, b) => a.source === b.source && (a.source !== 'file' || (a.file && b.file && a.file.name === b.file.name)) && (a.source !== 'device' || a.device === b.device);
  const liveTitle = (d) => (d.source === 'file' ? (d.file && d.file.title) || 'A song' : d.source === 'device' ? d.device || 'Sound input' : d.source === 'online' ? 'Online audio' : 'Browser tab');

  class Session {
    constructor(host) {
      this.host = host; const kept = host.read() || {};
      this.quant = QUANTS.includes(kept.quant) ? kept.quant : 1; this.record = false; this.remixes = Array.isArray(kept.remixes) ? kept.remixes : []; this.sets = kept.sets && typeof kept.sets === 'object' ? kept.sets : {}; this.ai = kept.ai && typeof kept.ai === 'object' ? kept.ai : {}; this.split = kept.split !== false;
      this.before = new Set(Array.isArray(kept.before) ? kept.before : Object.keys(this.sets)); if (!kept.before) for (const r of this.remixes) if (r.kind !== 'set') r.before = true; this.anew = false; this.beats = new Map();
      this.tracks = {}; this.ids = new Map(); this.takes = []; this.voices = new Array(host.voices || 8).fill(null); this.jobs = []; this.working = false; this.took = 6;
      this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = ''; this.note = ''; this.run = 0; this.lib = 0; this.deep = {}; this.known = new Set(); this.compared = 0; this.ranks = {}; this.seek = false; this.old = []; this.remix = null; this.replaying = null; this.asked = false;
      if (this.sets['']) this._put(plain(this.sets['']));
      const t = setInterval(() => { try { this._tick(); } catch (e) { console.error('session', e); } }, TICK_MS); if (t.unref) t.unref();
    }
    _t(s) { return this.tracks[s] || (this.tracks[s] = Object.assign(track(), { cur: { id: this._rest(s) } })); }
    _stem(s) { return this.host.stems().find((x) => x.stem === s) || null; }
    _src(s, id) { return FIXED.has(id) ? { id, kind: id, title: this.song ? this.song.title : '', gain: 1 } : this._t(s).slots.find((x) => x && x.id === id) || (this._t(s).left && this._t(s).left.id === id ? this._t(s).left : null); }
    _rest(s) { const x = this._stem(s); return (x ? x.input : /^input/.test(s)) ? 'none' : 'song'; }       // what a stem plays when nothing was chosen

    view() {
      const n = this.info && this.info.beat, s = this.song, stems = {};
      for (const { stem, input } of this.host.stems()) {
        const t = this._t(stem), shown = (x) => { if (!x) return null; const clip = x.kind === 'clip', k = clip ? this._shown(stem, x, x) : null, e = clip ? {} : this.host.ext.state(stem, x); return { id: x.id, kind: x.kind, title: e.title || x.title, part: partOf(x), gain: x.gain, ...(clip ? { ...this._waveOf(k), place: this._lie(x, x), fix: x.fix ? { ...x.fix } : null, stems: this._stemsOf(x.name) } : {}), busy: clip ? this.takes.some((q) => q.stem === stem && q.src.id === x.id && q.state !== 'ready') : !!(t.next && t.next.id === x.id && !e.ready), say: x._say || e.say || '', error: x._error || e.error || '', why: x._why || '', via: e.via || '', set: x.kind === 'dev' ? { device: x.device, pair: x.pair } : x.kind === 'live' ? { source: x.source, file: x.file, device: x.device } : x.kind === 'inst' ? { inst: x.inst } : x.kind === 'link' ? { url: x.url } : { name: x.name } }; };
        stems[stem] = {
          slots: [...(input ? [] : [{ id: 'song', kind: 'song', title: s ? s.title : '', gain: 1, say: '', error: '', why: '' }]), ...t.slots.map(shown)], hand: t.hand, next: t.next && t.next.id, cur: t.cur.id, left: t.left && t.cur.id === t.left.id ? shown(t.left) : null,
          clips: t.clips.map((c) => { const x = this._src(stem, c.src), clip = !!x && x.kind === 'clip'; return { id: c.id, src: c.src, from: c.from, bars: c.bars, ...(clip ? { ...this._waveOf(this._shown(stem, c, x)), place: this._lie(c, x), busy: this._making(stem, c, x) } : { busy: false }), error: c._error || '' }; }), ai: this._ai(stem), pick: this._pick(stem), seeks: this._ai(stem) && this._seeks(),
        };
      }
      return {
        state: this.state, why: this.why, note: this.note, song: s && { name: s.name, title: s.title }, offset: (s && s.offset) || 0, piece: !!(s && s.piece),
        beat: n ? { P: n.P, edge: n.edge, bars: this.info.n, at: n.at || null } : null, wave: this.wave, length: this.info ? this.info.frames / this.info.rate : 0, key: this.info ? keyName(this.info.key) : null, camelot: this.info ? T.camelot(this.info.key) : null,
        stems, order: this.host.stems().map((x) => x.stem), rows: this._rows(), quant: this.quant, record: this.record, over: Object.values(this.tracks).some((t) => t.hand !== null), canUndo: this.old.length > 0,
        remixes: this.remixes.map(({ id, name, kind, at, song, what }) => ({ id, name, kind, at, song: song && song.title, what })), remix: this.remix, replaying: this.replaying && this.replaying.id, canSave: !!s && !s.piece && Object.values(this.tracks).some((t) => t.clips.length || t.log.length || t.slots.some(Boolean)), set: !!(this.host.set && this.host.set()), lib: this.lib,
        sep: this._sep(), fresh: this.host.fresh ? this.host.fresh() : {}, beats: Object.fromEntries(Object.values(this.tracks).flatMap((t) => t.slots).filter((x) => x && this.beats.has(x.name)).map((x) => [x.name, this.beats.get(x.name)])),
      };
    }
    // The n bars that play now (or that begin at bar `from`), in seconds of the song: what the transport's loop goes round.
    // Null while the song's beat is not known.
    span(n, from) {
      if (this.state !== 'ready' || !this.info || !this.info.beat) return null;
      const b = from === undefined ? Math.floor(this._bar() + 0.03) : from, B = this.info.beat;
      return { bar: b, from: Math.max(0, barTime(B, b)), to: barTime(B, b + n) };
    }
    say(text) { this._say(text); this.host.changed(); }
    _waveOf(k) { return { wave: (k && k.wave) || null, first: k ? k.first : 0, len: k ? k.len : 0 }; }
    // Where it lies, for the screen: which moment of its own song is heard at which bar.
    _lie(of, src) { const o = lies(of.place, src.fix, null); return o && { move: o.move, f: o.f, tune: o.tune, ms: o.ms, first: o.first, len: o.len, P: of.place.P, edge: of.place.edge, mine: !!of.place.mine }; }
    _stemsOf(name) { if (!this.host.stemsOf) return null; let id = this.ids.get(name); if (!id && (id = this.host.stemsOf(name))) this.ids.set(name, id); return id || null; }
    _rows() { let n = ROWS; for (const { stem, input } of this.host.stems()) n = Math.max(n, this._t(stem).slots.length + (input ? 1 : 2)); return Math.min(n, MAX_SLOTS); }
    // For the playlist: every song with its tempo and key, and how well it goes with the one that plays (0..1, or null).
    async library() {
      const a = (this.song && this.host.facts(this.song.name)) || (this.info && this.info.facts), kinds = this._kinds(), out = {};
      for (const s of await this.host.songs()) {
        const f = this.host.facts(s.name), rough = !(f && (f.steady || f.in || f.out)) && this.host.tempo ? await this.host.tempo(s.name) : null, loose = rough && rough.bpm && rough.confidence >= 0.4 ? { bpm: Math.round(rough.bpm), loose: true } : null; if (!f) { out[s.name] = loose; continue; }
        const g = f.steady || f.in || f.out, fits = a && a.steady && !s.unsplit && s.name !== this.song.name ? kinds.filter((x) => f.stems[M.STEMS.indexOf(x)] >= 0.2 && SC.over(a, f, [x])) : [];
        const e = this.song && s.name !== this.song.name && this.deep[s.name], d = e && Object.fromEntries(Object.entries(e).filter(([k]) => kinds.includes(k))), best = d && Object.values(d).sort((p, q) => q.score - p.score)[0], o = best ? best.score : fits.length ? Math.max(...fits.map((x) => SC.over(a, f, [x]).score)) : null;
        out[s.name] = { bpm: g ? Math.round(600 / g.P) / 10 : loose ? loose.bpm : null, loose: !g && !!loose, key: keyName(f.key), camelot: T.camelot(f.key), how: best ? [`${best.stems.join(', ')}: ${tempoWord(best.change)}`, ...tuneWord(best.tune), ...partWords(best.parts)].join(', ') : '', at: d ? Object.fromEntries(Object.entries(d).map(([k, x]) => [k, (x.at || []).slice(0, 3)])) : undefined, near: !!(a && f.key && SC.keys(a.key, f.key) !== null && SC.keys(a.key, f.key) < 2), fit: o === null ? null : Math.round(clamp(o, 0, 1) * 100) / 100, stems: fits, has: f.stems };
      }
      return out;
    }

    /* ---- what somebody wants ---- */

    async handle(m) {
      const h = this.host; let did = true;
      if (m.hint) { if (h.hint && this._raw(String(m.hint))) h.hint(String(m.hint)); return; }
      if (m.drop) await this._drop(m.drop); else if (m.press) this._press(m.press.stem, m.press.id, true); else if (m.start) this._press(m.start.stem, m.start.id, false);
      else if (m.scene !== undefined) this._scene(Number(m.scene));
      else if (m.quant !== undefined) { if (QUANTS.includes(Number(m.quant))) { this.quant = Number(m.quant); this._keep(); } }
      else if (m.out) this._out(m.out.stem, m.out.id); else if (m.gain) this._gain(m.gain); else if (m.back) this.back(m.back); else if (m.ai) this._switchAi(m.ai.stem, !!m.ai.on); else if (typeof m.sep === 'boolean') this._separate(m.sep);
      else if (typeof m.record === 'boolean') { if (m.record && !this.record) this._mark(); this.record = m.record; } else if (m.clip) this._clip(m.clip); else if (m.cut) this._cut(m.cut);
      else if (m.pick) this._take(m.pick); else if (m.fix) this._fix(m.fix); else if (m.undo) this._undo(); else if (m.live && typeof m.live === 'object') await this._live(m.live);
      else if (m.replay) await this._replay(String(m.replay)); else if (m.save !== undefined) this._save(String(m.save || ''), !!m.set);
      else if (m.remove) { this.remixes = this.remixes.filter((r) => r.id !== m.remove); if (this.remix === m.remove) this.remix = null; this._keep(); }
      else if (m.rename && m.name) { const r = this.remixes.find((x) => x.id === m.rename); if (r) { r.name = cut(m.name, 80); this._keep(); } }
      else if (m.open) await this._open(String(m.open)); else did = false;
      if (did) h.changed();
    }
    _shot(log) { const o = {}; for (const s in this.tracks) { const t = this.tracks[s]; if (t.slots.some(Boolean) || t.clips.length) o[s] = plain({ slots: t.slots, clips: t.clips, log: log ? t.log.map(({ id, place }) => ({ id, place })) : undefined }); } return o; }
    // Before something is changed: so that it can be taken back.
    _mark() { this.old.push(JSON.stringify(this._shot(true))); if (this.old.length > MOST) this.old.shift(); this.remix = null; clearTimeout(this._later); this._later = setTimeout(() => this._store(), 600); if (this._later.unref) this._later.unref(); }
    _put(shot) {
      for (const s of new Set([...Object.keys(this.tracks), ...Object.keys(shot || {})])) {
        const t = this._t(s), x = (shot || {})[s] || { slots: [], clips: [] }, was = [...t.slots, ...t.clips].filter(Boolean), old = (o) => { const w = was.find((q) => q.id === o.id); if (!w) return o; if (JSON.stringify([w.place, w.fix]) !== JSON.stringify([o.place, o.fix])) { delete w.place; delete w.fix; w._error = ''; this._forget(w.src || w.id); } return Object.assign(w, o); };
        t.slots = (x.slots || []).map((o) => o && old(o)); t.clips = (x.clips || []).map(old); for (const o of x.log || []) { const w = t.log.find((q) => q.id === o.id); if (w) this._at(w, o.place); } if (t.hand && !this._src(s, t.hand)) t.hand = null; if (t.next && !this._src(s, t.next.id)) t.next = null;
      }
    }
    _undo() { const x = this.old.pop(); if (!x) return; this._put(JSON.parse(x)); this.remix = null; this._store(); }
    _raw(name) { return !!this.host.raw && this.host.raw(name); }
    // "Live sep": songs that are not split are separated while they play: the one that plays itself (the host does that), and those on the stems, each of which then plays
    // only its own part. Off, all of such a song is heard. What lies in the slots goes with it; but a song on several stems stays as it is: they would all play the whole of it.
    _sep() { const o = this.host.own ? this.host.own() : {}; return o && Object.assign({ on: this.split }, o); }
    _separate(on) { if (this.split === on) return; this.split = on; this._wholes(true); this._keep(); }
    _wholes(now) {
      const l = []; for (const s in this.tracks) for (const x of this.tracks[s].slots) if (x && x.kind === 'clip' && x.part !== 'all' && (x.whole || this._raw(x.name))) l.push([s, x]);
      for (const [s, x] of l) { const whole = !this.split && (!!x.whole || (now && l.every(([q, y]) => q === s || y.name !== x.name))); if (!!x.whole === whole) continue; if (whole) x.whole = true; else delete x.whole; x._error = ''; for (const c of this.tracks[s].clips) if (c.src === x.id) c._error = ''; this._forget(x.id); }
    }
    async _find(name) { return (this._raw(name) ? await this.host.find(name) : (await this.host.songs()).find((x) => x.name === name)) || null; }

    // A source as somebody describes it, for this stem; or why it cannot go there.
    async _made(stem, x) {
      const o = this._stem(stem); if (!o || !x) return null; const base = { id: newId(), kind: x.kind, title: cut(x.title, 200), gain: 1 };
      if (x.kind === 'clip') {
        const s = await this._find(String(x.name)); if (!s) return null; const raw = this._raw(s.name);
        // The stem says which part of the song it is: on the drums its drums. An added one has none of its own: there it is what was dragged. And all of it wherever that was asked for.
        let part = x.part === 'all' ? 'all' : o.input ? (M.STEMS.includes(x.part) ? x.part : 'all') : o.part ? 'drums' : stem;
        if (raw && (part === 'guitar' || part === 'piano')) part = 'other';          // the live separator does not know these two: they are in its melody
        return Object.assign(base, { name: s.name, title: s.title, part }, raw && !this.split && part !== 'all' ? { whole: true } : {});
      }
      if (x.kind === 'live') return ['tab', 'device', 'file', 'online'].includes(x.source) ? Object.assign(base, { source: x.source, file: x.file && x.file.name ? { name: cut(x.file.name, 400), title: cut(x.file.title, 200) } : undefined, device: x.device === undefined ? undefined : cut(x.device, 200) }) : null;
      if (x.kind === 'inst') return Object.assign(base, { inst: Math.round(Number(x.inst)) || 1 });
      if (x.kind === 'dev') return Object.assign(base, { device: cut(x.device, 200), pair: x.pair });
      if (x.kind === 'link') return Object.assign(base, { url: cut(x.url, 2000) });
      return null;
    }
    // Why a slot is not heard: in it, and for a while where there is room for all of it.
    _failed(x, why) { if (x._error !== why) this._say(`${x.title}: ${why}`, 15000); x._error = why; }
    _say(text, ms = 9000) { this.note = text; clearTimeout(this._quiet); this._quiet = setTimeout(() => { if (this.note === text) { this.note = ''; this.host.changed(); } }, ms); if (this._quiet.unref) this._quiet.unref(); }
    // Puts a source into a slot: that one, or where it is already, or the first free one.
    _into(stem, src, slot) {
      const b = src.kind === 'clip' && !src.place && this._best(src); if (b) this._at(src, b.place);
      const t = this._t(stem), o = this._stem(stem), at = Number.isInteger(slot) ? slot - (o.input ? 0 : 1) : -1, had = t.slots.find((x) => x && same(x, src));
      if (had && (at < 0 || t.slots[at] === had)) return had;
      let i = at >= 0 && at < MAX_SLOTS ? at : t.slots.findIndex((x) => !x); if (i < 0) i = t.slots.length; while (t.slots.length < i) t.slots.push(null);
      const was = t.slots[i]; t.slots[i] = src; if (was) this._gone(stem, was, src.id); return src;
    }
    // A source is off its slot. What it plays goes on until something else is there; its clips go with it, or are the new one's.
    _gone(stem, was, now) { const t = this._t(stem); t.clips = now ? t.clips.map((c) => (c.src === was.id ? this._at({ id: c.id, src: now, from: c.from, bars: c.bars }, this._placeAt(this._src(stem, now), c.from)) : c)) : t.clips.filter((c) => c.src !== was.id); if (t.next && t.next.id === was.id) t.next = null; if (t.hand === was.id) { if (now) { t.next = { id: now }; t.left = was; } else t.hand = null; } }
    async _drop(d) {
      const x = d.src || {}, stems = this.host.stems(); this.asked = true;
      if (Number.isInteger(d.scene)) {
        if (d.scene < 1) d.scene = undefined; if (x.kind !== 'clip' || x.part) { const s = stems.find((q) => q.stem === (x.part === 'all' ? '' : x.part)) || stems[0]; return s && this._drop({ stem: s.stem, slot: d.scene, src: x }); }
        const s = await this._find(String(x.name)); if (!s) return; const f = this.host.facts(s.name), raw = this._raw(s.name), made = [];
        for (const { stem, input, part } of stems) { if (input || part || (raw && !(this.split ? SPLIT.includes(stem) : stem === 'other')) || (f && !raw && !(f.stems[M.STEMS.indexOf(stem)] >= 0.04))) continue; made.push([stem, await this._made(stem, { kind: 'clip', name: s.name })]); }
        let row = d.scene; if (!row) { row = 1; while (made.some(([stem]) => this._t(stem).slots[row - 1])) row++; }
        this._mark(); for (const [stem, src] of made) if (src) this._into(stem, src, row); return;
      }
      let stem = d.stem, slot = d.slot; const o = this._stem(stem); if (!o) return;
      // The separator makes four stems: what else there is belongs to one of them.
      if (x.kind === 'live' && !SPLIT.includes(stem)) { const to = o.part ? 'drums' : o.input ? null : 'other'; if (!to || !this._stem(to)) return this._say('The live separator makes vocals, drums, bass and other: drop it on one of these.'); this._say(`The live separator has no ${stem} of its own: it is part of its ${to}, so it went there.`); stem = to; slot = undefined; }
      const src = await this._made(stem, x); if (!src) return this._say('This cannot be used as a source any more.');
      // Dragged there from another stem: it lies as that one does, so that both go on together. Drums have no key.
      const like = d.like && src.kind === 'clip' ? this._src(d.like.stem, d.like.id) : null, as = like && like.kind === 'clip' && like.name === src.name ? like : null, clip = as && this._t(d.like.stem).clips.find((c) => c.id === d.like.clip && c.src === as.id), keyless = !!as && partOf(src) !== partOf(as) && [partOf(src), partOf(as)].includes('drums');
      const so = (p) => { if (!p) return null; const o = Object.assign({}, p, { mine: true }); if (keyless) delete o.tune; return o; }; if (as) { src.gain = as.gain; this._at(src, so(as.place)); if (as.fix) { const f = plain(as.fix); if (keyless) delete f.tune; if (Object.keys(f).length) src.fix = f; } }
      this._mark(); const on = this._into(stem, src, slot);
      if (Number.isFinite(d.bar)) { const bar = Math.round(d.bar); this._lay(stem, on, bar, clip ? clip.bars : CLIP, clip && clip.place ? so(shifted(clip.place, bar - clip.from)) : as && as.place ? on.place : this._placeAt(on, bar)); } else if (on.kind === 'clip') this._warm(stem, on);
      if (on.kind === 'link' || on.kind === 'dev') this.host.ext.prepare(stem, on);
    }
    _bars() { return this.info && this.info.beat ? this.info.n : 0; }
    // The first whole bar there is: 0, or one before that where the beat only begins later. Those are counted backwards from there.
    _low() { return Math.min(0, Math.ceil(this._bar(0) - 0.02)); }
    _at(o, place) { if (place) o.place = Object.assign({}, place); else delete o.place; return o; }
    // Where the analysis has it, and in which bars; or null if it was not compared bar by bar.
    _best(src) { const d = src && this.deep[src.name], x = d && d[src.part], place = x && x.runs && x.runs.length ? placeOf(x) : null; return place && { place, runs: x.runs }; }
    // That, if the bar is one of those (and so many after it).
    _placeAt(src, bar, more = 1) { const b = this._best(src); return b && b.runs.some(([from, n]) => bar >= from && bar + more <= from + n) ? b.place : null; }
    _lay(stem, src, from, bars, place) { const t = this._t(stem), n = this._bars(); if (!n) return null; from = clamp(from, this._low(), Math.max(0, n - 1)); bars = clamp(bars, 1, n - from); const c = this._at({ id: newId(), src: src.id, from, bars }, place); t.clips = [...carve(t.clips, from, bars), c].sort((a, b) => a.from - b.from); return c; }
    _clip(d) {
      const t = this._t(d.stem), c = t.clips.find((x) => x.id === d.id), n = this._bars(); if (!c || !n || !Number.isFinite(d.from) || !Number.isFinite(d.bars)) return; const from = clamp(Math.round(d.from), this._low(), n - 1), bars = clamp(Math.round(d.bars), 1, n - from); if (from === c.from && bars === c.bars) return;
      this._mark(); const moved = from - c.from, whole = bars === c.bars, next = Object.assign({}, c, { from, bars }); if (whole && moved && c.place) next.place = shifted(c.place, moved);      // moved: the same music at the new place
      t.clips = [...carve(t.clips, from, bars, c), next].sort((a, b) => a.from - b.from);
    }
    _cut(d) { const t = this._t(d.stem); if (!t.clips.some((c) => c.id === d.id)) return; this._mark(); t.clips = t.clips.filter((c) => c.id !== d.id); }
    _out(stem, id) { const t = this._t(stem), i = t.slots.findIndex((x) => x && x.id === id); if (i < 0) return; this._mark(); const was = t.slots[i]; t.slots[i] = null; while (t.slots.length && !t.slots[t.slots.length - 1]) t.slots.pop(); this._gone(stem, was, null); }
    _gain({ stem, id, gain }) { const x = this._src(stem, id), g = clamp(Number(gain), 0, 1.5); if (!x || FIXED.has(id) || !Number.isFinite(g)) return; x.gain = g; const c = this._t(stem).cur; if (c.id === id) { if (c.take) this._level(c.take, g, 60); else this.host.ext.gain(stem, x); } clearTimeout(this._later); this._later = setTimeout(() => this._store(), 600); }

    // Lined up by hand, in its slot and wherever it lies on the timeline. What is heard of it goes on until it is there anew. Several of these in a row are taken back as one.
    _fix(d) {
      const t = this._t(d.stem), x = t.slots.find((o) => o && o.id === d.id), v = (k, most) => (typeof d[k] === 'number' && Number.isFinite(d[k]) ? clamp(Math.round(d[k]), -most, most) : null); if (!x || x.kind !== 'clip') return;
      const all = [x, ...t.clips.filter((c) => c.src === x.id), ...t.log.filter((c) => c.src === x.id)], f = Object.assign({}, x.fix), beats = v('beats', 4096), ms = v('ms', MOST_MS), tune = v('tune', MOST_TUNE), places = new Map(), bar = this.info ? this._bar() : 0; let bars = 0;
      if (beats) { const n = (f.beats || 0) + beats; bars = Math.floor((n + 1) / 4); f.beats = n - 4 * bars; f.by = (f.by || 0) + beats; if (!all.some((o) => o.place)) return; }      // whole bars are its place, what is left of one is how its beat is counted
      else if (ms !== null) f.ms = ms; else if (tune !== null) f.tune = tune;
      else if (SPEEDS.includes(d.speed)) {
        // What is heard now, or where a clip begins, stays there.
        const k = (f.speed || 1) / d.speed, by = (f.beats || 0) / 4; if (k === 1) return; f.speed = d.speed;
        for (const o of all) if (o.place) { const at = o === x ? (t.cur.id === x.id ? Math.floor(bar) : lies(x.place, x.fix, null).first || 0) : o.from, p = lies(o.place, x.fix, at); places.set(o, Object.assign(placeOf(o.place), { move: at - (at - p.move) * k - by, mine: true })); }
      } else if (d.ai !== true) return;
      if (!(this._fixed && this._fixed.id === x.id && Date.now() - this._fixed.at < 1500 && !d.ai)) this._mark(); this._fixed = { id: x.id, at: Date.now() };
      if (d.ai) { delete x.fix; for (const k of this.takes) if (k.src.id === x.id && k.state === 'work' && (k.at || Object.keys(k.fix).length)) k.late = true;      // still being made as somebody had set it: it no longer says where this lies
        for (const o of all) this._at(o, this._placeAt(x, o === x ? Math.floor(bar) : o.from) || (o === x && t.cur.id !== x.id && (this._best(x) || {}).place)); }
      else { for (const k of ['beats', 'ms', 'by']) if (!f[k]) delete f[k]; if (f.speed === 1) delete f.speed; if (f.tune !== undefined && x.place && all.every((o) => !o.place || o.place.tune === f.tune)) delete f.tune; if (Object.keys(f).length) x.fix = f; else delete x.fix; for (const o of all) if (o.place && bars) o.place = Object.assign(shifted(o.place, bars), { mine: true }); for (const [o, p] of places) o.place = p; }
      for (const o of all) o._error = ''; this._forget(x.id); clearTimeout(this._later); this._later = setTimeout(() => this._store(), 600); if (this._later.unref) this._later.unref();
    }

    // The separator as a whole, from its own panel: on, it is a source of all four stems and starts there; off, they are the song's again.
    // soft: turned on at its panel, not started on a stem. Over a song that plays it is only put into the slots; alone it is heard, until a
    // song starts (_tick).
    async _live(d) {
      const four = this.host.stems().filter((x) => SPLIT.includes(x.stem) && (!Array.isArray(d.stems) || d.stems.includes(x.stem))).map((x) => x.stem), is = (s) => { const t = this._t(s), x = this._src(s, t.next ? t.next.id : t.hand || t.cur.id); return x && x.kind === 'live'; };
      if (d.on === false) { for (const s of four) if (is(s)) this._press(s, 'song', false); return; } if (d.source === 'file' && !(d.file && d.file.name)) return;      // no song was chosen yet
      const made = []; for (const s of four) { const x = await this._made(s, Object.assign({ kind: 'live', title: liveTitle(d) }, d)); if (x) made.push([s, x]); } if (!made.length) return;
      const quiet = d.soft && this.host.now().playing;
      // What is chosen there now takes the place of what was chosen there before. Where that plays it goes on: it is the same separator, and goes over to the other sound itself.
      this._mark(); const ons = made.map(([s, x]) => { const l = this._t(s).slots, had = !l.some((q) => q && same(q, x)) && l.find((q) => q && q.panel); x.panel = true; if (!had) return [s, this._into(s, x)]; for (const k of ['source', 'file', 'device', 'title']) had[k] = x[k]; had._error = ''; return [s, had]; });
      if (!quiet) for (const [s, on] of ons) { this._alone(s, on); this._press(s, on.id, false); if (d.soft) this._t(s).alone = on.id; }
    }
    // Something that is on this stem already, from before there were slots, or set up on its own panel: into a slot, and as it is.
    async adopt(stem, x, on) {
      const src = await this._made(stem, x); if (!src) return; if (x.gain !== undefined) src.gain = clamp(Number(x.gain) || 0, 0, 1.5); const o = this._into(stem, src), t = this._t(stem); if (on && t.cur.id !== o.id) { t.hand = o.id; t.next = null; this._switch(stem, t, { id: o.id }); } this._later = this._later || setTimeout(() => this._store(), 600); this.host.changed(); return o.id;
    }
    // It is another one now, or set otherwise: true if this stem plays something of that kind.
    edit(stem, kind, x) { const t = this._t(stem), s = this._src(stem, t.cur.id); if (!s || s.kind !== kind) return false; for (const k in x) if (x[k] !== undefined) s[k] = x[k]; this._later = this._later || setTimeout(() => this._store(), 600); this.host.changed(); return true; }
    // What this stem plays of that kind was stopped somewhere else.
    ended(stem, kind) { const t = this._t(stem), x = this._src(stem, t.cur.id); if (!x || x.kind !== kind) return; t.hand = t.next = null; this._switch(stem, t, { id: this._rest(stem) }); this.host.changed(); }
    // The separator hears one thing at a time: a stem that has another one is the song's again before that changes.
    _alone(stem, x) { for (const s in this.tracks) { const t = this.tracks[s], y = s !== stem && !FIXED.has(t.cur.id) && this._src(s, t.cur.id); if (t.next && s !== stem) { const z = this._src(s, t.next.id); if (z && z.kind === 'live' && !sameLive(x, z)) t.next = null; } if (y && y.kind === 'live' && !sameLive(x, y)) { if (t.hand !== null) t.hand = 'song'; this._switch(s, t, { id: 'song' }); } } }
    _others(x) { return Object.keys(this.tracks).some((s) => { const c = this.tracks[s].cur, y = !FIXED.has(c.id) && this._src(s, c.id); return y && y.kind === 'live' && !sameLive(x, y); }); }

    // toggle: once more on what plays stops it.
    _press(stem, id, toggle) {
      const o = this._stem(stem), t = this._t(stem); if (!o || !this._src(stem, id)) return; this.asked = true; t.alone = null; const at = t.next ? t.next.id : t.hand || t.cur.id;
      if (toggle && at === id) id = id === 'song' || o.input ? 'none' : 'song'; if (id === 'song' && o.input) id = 'none'; const x = this._src(stem, id); x._error = '';
      if (t.hand === id || (t.hand === null && t.cur.id === id && FIXED.has(id))) { t.hand = id; t.next = null; return; }
      t.next = { id }; if (x.kind === 'live') this._alone(stem, x); if (!FIXED.has(id) && x.kind !== 'clip') { t.next.told = true; this.host.ext.prepare(stem, x); } this._tick();
    }
    _scene(i) { if (!(i >= 0)) return; for (const { stem, input } of this.host.stems()) { if (!i) { if (!input) this._press(stem, 'song', false); continue; } const x = this._t(stem).slots[i - (input ? 0 : 1)]; if (x) this._press(stem, x.id, false); } }
    back(stem) { for (const s in this.tracks) if (typeof stem !== 'string' || s === stem) { this.tracks[s].hand = null; this.tracks[s].next = null; } }

    /* ---- the DJ's recommendation for every stem ---- */

    // Whether the AI looks for something for that stem. Of itself: for the song's own, not for the parts of the kit and what was added.
    _ai(stem) { const x = this._stem(stem), a = this.ai[stem]; return !!x && (typeof a === 'boolean' ? a : !x.input && !x.part); }
    // What fits a stem: the same one of another song. On an added one any of them can go, on a part of the kit the drums.
    _kindsOf({ stem, input, part }) { return input ? M.STEMS : part ? ['drums'] : [stem]; }
    _kinds() { const all = new Set(this.host.stems().filter((x) => this._ai(x.stem)).flatMap((x) => this._kindsOf(x))); return M.STEMS.filter((k) => all.has(k)); }
    _missing() { return !!this.info && !!this.info.beat && this._kinds().some((k) => !this.known.has(k)); }
    _seeks() { return !!this.song && (this.state === 'look' || (this.state === 'ready' && !!this.info.facts.steady && (this.seek || this._missing()))); }
    _switchAi(stem, on) { if (!this._stem(stem) || this._ai(stem) === on) return; this.ai[stem] = on; this.lib++; this._t(stem).turn = 0; this._keep(); if (this.state === 'ready') this._rankAll(); if (this.host.switched) this.host.switched(); }
    off() { return M.STEMS.filter((s) => this.ai[s] === false); }
    _picks(stem) {
      if (!this._ai(stem)) return []; const x = this._stem(stem), has = new Set(this._t(stem).slots.filter(Boolean).map((o) => o.name)), l = (this.ranks[stem] || []).filter((o) => !has.has(o.name));
      if (!x.input) return l; const taken = new Set(M.STEMS.map((s) => this._pick(s)).filter(Boolean).map((p) => p.name)); return l.filter((o) => !taken.has(o.name));      // not what another stem is recommended already
    }
    _pick(stem) {
      const l = this._picks(stem), n = this._bars(); if (!l.length) return null; const t = this._t(stem), x = l[t.turn % l.length], now = this.song && n && this.host.now().playing ? this._bar() : 0; let runs = [];
      // Wherever the analysis has it, as far as nothing lies there. Compared roughly only: the next free place.
      if (x.runs) runs = this._free(t, x.runs);
      else if (n) { const free = (b) => b + 8 <= n && !t.clips.some((c) => b < c.from + c.bars && b + CLIP > c.from), all = (x.at || []).filter(free); let from = all.find((b) => b > now + 2) ?? all[0] ?? null; if (from === null) for (let b = 0; b < n; b += 8) if (free(b) && (from === null || (from <= now + 2 && b > now + 2))) from = b; if (from !== null) runs = [[from, Math.min(CLIP, n - from)]]; }
      const next = runs.find(([from]) => from > now + 2) || runs[0] || [null, 0];
      return { name: x.name, title: x.title, part: x.part, score: x.score, why: x.why, from: next[0], bars: next[1], runs, place: x.place ? this._lie({ place: x.place }, {}) : null, stems: this._stemsOf(x.name), more: l.length > 1 };
    }
    // What of these bars has no clip on it, unless hardly any is left.
    _free(t, runs) { return runs.flatMap(([from, bars]) => t.clips.reduce((l, c) => carve(l, c.from, c.bars), [{ from, bars }]).filter((q) => q.bars >= Math.min(4, bars)).map((q) => [q.from, q.bars])); }
    _take({ stem, how, bar, to }) {
      const t = this._t(stem), p = this._pick(stem); if (!this._stem(stem) || !p) return; if (how === 'next') { t.turn++; return; } if (how !== 'add' && how !== 'start') return;
      this._mark(); const src = this._into(stem, { id: newId(), kind: 'clip', title: p.title, name: p.name, part: p.part, gain: 1 }), best = this._best(src); src._why = p.why; t.turn = 0;
      if (how === 'start') return this._press(stem, src.id, false);
      if (bar === 'all') { for (const [from, bars] of p.runs) this._lay(stem, src, from, bars, best && best.place); return; } if (!Number.isFinite(bar)) return this._warm(stem, src);
      const at = Math.round(bar), r = p.runs.find(([from, bars]) => at >= from && at < from + bars) || [at, CLIP], from = Number.isFinite(to) ? Math.round(to) : r[0]; this._lay(stem, src, from, r[1], best && shifted(best.place, from - r[0]));
    }
    // Recommended, but only compared roughly: looked at bar by bar (host.look) it would be known where they go.
    wants() { const out = []; if (this.state === 'ready') for (const { stem } of this.host.stems()) for (const x of this._picks(stem).slice(0, 3)) if (!x.runs && !out.includes(x.name)) out.push(x.name); return out; }
    async _rankAll() {
      const run = this.run, all = await this.host.songs(); if (run !== this.run || !this.info) return; const a = this.info.facts, who = (t) => String(t || '').split(' - ')[0].toLowerCase(), by = {}, out = {}, first = (l) => l.sort((p, q) => q.by - p.by).slice(0, 24);
      for (const stem of this._kinds()) {
        const l = by[stem] = [], i = M.STEMS.indexOf(stem);
        for (const s of all) {
          const f = this.host.facts(s.name); if (!f || s.unsplit || s.name === this.song.name || !(f.stems[i] >= (stem === 'guitar' || stem === 'piano' ? 0.12 : 0.25))) continue; const d = this.deep[s.name], x = d && d[stem]; let o; if (d && !x && this.known.has(stem)) continue;      // compared, and nothing of it goes there
          if (x) { if (x.loose || Math.abs(Math.log(1 + x.change)) > Math.log(1 + NEAR) || (x.parts.notes !== null && x.parts.notes < 0.2)) continue; o = { why: [tempoWord(x.change), ...tuneWord(x.tune), ...partWords(x.parts)], score: x.score, at: x.at, place: placeOf(x), runs: x.runs }; } else o = SC.over(a, f, [stem]);
          if (o) l.push({ name: s.name, title: s.title, part: stem, why: o.why.join(', '), at: o.at || [], place: o.place, runs: o.place ? o.runs : undefined, score: Math.round(clamp(o.score, 0, 1) * 100) / 100, by: o.score + 0.15 * Math.min(1, f.stems[i]) - (who(s.title) === who(this.song.title) ? 0.1 : 0) });
        }
      }
      for (const x of this.host.stems()) if (this._ai(x.stem)) {
        const all = this._kindsOf(x).flatMap((k) => by[k]), sure = x.input ? all.filter((o) => o.at.length) : all, best = new Map();      // of any part: those that were compared bar by bar, if there are some
        for (const o of sure.length ? sure : all) if (!best.has(o.name) || best.get(o.name).by < o.by) best.set(o.name, o); out[x.stem] = first([...best.values()]);
      }
      this.ranks = out; this.host.changed();
    }
    // Every song beside this one, bar by bar: for the stems somebody wants something for. again: also what is known, as there are more songs.
    async _compare(again) {
      const id = this.song.id, kinds = this._kinds().filter((k) => again || !this.known.has(k)); if (!kinds.length) return; this.compared = Date.now(); this.stale = false; for (const k of kinds) this.known.add(k); if (!this.host.compare) return;
      try {
        const names = (await this.host.songs()).filter((s) => !s.unsplit && s.name !== this.song.name).map((s) => s.name), r = await this.host.compare(id, names, kinds) || {}; if (!this.song || this.song.id !== id) return;
        const deep = {}; for (const n of new Set([...Object.keys(this.deep), ...Object.keys(r)])) deep[n] = Object.assign(Object.fromEntries(Object.entries(this.deep[n] || {}).filter(([k]) => !kinds.includes(k))), r[n]); this.deep = deep; this.lib++;
      } catch (e) { console.error('session compare', e.message || e); }
    }
    // One search at a time; what it found is shown at once.
    async _search(again) { if (this.seek) return; const run = this.run; this.seek = true; try { await this._compare(again); } finally { this.seek = false; } if (run === this.run) await this._rankAll(); }
    // The host knows more songs than before. deep: one more was listened to bar by bar (all are compared anew in a while).
    learned(deep) { if (deep) { this.stale = true; return; } this.lib++; if (this.state === 'ready') this._rankAll(); else this.host.changed(); }

    /* ---- the song that plays ---- */

    _bar(at = this.host.now().position) {
      const b = this.info.beat, a = b.at; if (!a) return (at - b.edge) / (4 * b.P);
      const n = a.length - 1; if (at < a[0]) return (at - a[0]) / (4 * b.P); if (at >= a[n]) return n + (at - a[n]) / (4 * b.P);
      let lo = 0, hi = n; while (hi - lo > 1) { const q = (lo + hi) >> 1; if (a[q] <= at) lo = q; else hi = q; }
      return lo + (at - a[lo]) / (a[lo + 1] - a[lo]);
    }
    _secs() { return 4 * this.info.beat.P; }
    // Another song: what belongs to the one before ends with it. What does not need a song and was started by hand goes on.
    _leave(n) {
      this._store(); const same = !!this.song && n.song === this.song.name; this.run++; this.jobs = [];
      this.voices.forEach((t, v) => { if (t) this.host.arm(v, null, t.stem, true); }); this.voices.fill(null); for (const t of this.takes) { if (t.stop && t.state !== 'ready') t.stop(); this.host.drop(t); } this.takes = []; this.ids.clear();
      for (const s in this.tracks) {
        const t = this.tracks[s], id = t.next ? t.next.id : t.hand, x = id && !FIXED.has(id) && this._src(s, id), on = x && (x.kind !== 'clip' || same) ? x : null, cur = !t.cur.take && !FIXED.has(t.cur.id) ? t.cur : { id: this._rest(s) };
        if (cur !== t.cur) this._mask(s, cur.id); const slots = t.slots.map((o) => (o && (o.kind !== 'clip' || o === on) ? o : null)); while (slots.length && !slots[slots.length - 1]) slots.pop(); if (on && !(on.place && on.place.mine)) on.place = undefined; this.tracks[s] = Object.assign(track(), { slots, cur, hand: on && on.kind !== 'clip' ? on.id : null, next: on && on.kind === 'clip' ? { id: on.id } : null });
      }
      this.song = null; this.info = null; this.wave = null; this.state = 'idle'; this.why = ''; this.deep = {}; this.known = new Set(); this.ranks = {}; this.old = []; this.lib++; this.remix = null; this.asked = false;
    }
    _enter(n) {
      this.song = { name: n.song, id: n.id || n.song, title: n.song.replace(/\.wav$/i, ''), offset: n.offset || 0, piece: !!n.id && n.id !== n.song, mix: !!n.mix };
      const r = this.replaying && this.replaying.ready && this.replaying.song === n.song ? this.replaying : null, set = r ? r.tracks : !this.song.piece && !this.song.mix ? this.sets[n.song] : null; this.replaying = null;
      if (set) for (const s in set) { const t = this._t(s), on = t.slots.filter(Boolean), x = plain(set[s]); t.slots = (x.slots || []).slice(0, MAX_SLOTS); t.clips = x.clips || []; for (const o of on) { const i = t.slots.findIndex((q) => q && same(q, o)); if (i >= 0) { for (const c of t.clips) if (c.src === t.slots[i].id) c.src = o.id; if (x.hand === t.slots[i].id) x.hand = o.id; t.slots[i] = o; continue; } const e = t.slots.findIndex((q) => !q); if (e < 0) t.slots.push(o); else t.slots[e] = o; } if (r && x.hand && this._src(s, x.hand)) t.next = { id: x.hand }; }
      this._wholes(false); this.anew = !r && this.before.has(n.song); if (r) { this.remix = r.id; this.takes = r.takes; for (const k of this.takes) { const t = this._t(k.stem); k.of = [...t.clips, ...t.slots].find((c) => c && c.id === k.of.id) || k.of; k.src = t.slots.find((o) => o && o.id === k.src.id) || k.src; } }
    }
    // Kept for the next time this song is opened.
    _store() {
      clearTimeout(this._later); this._later = null; const s = this.song || { name: '' }; if (s.piece || s.mix) return; if (!this.anew) this.before.delete(s.name); const x = this._shot(), had = this.sets[s.name]; if (JSON.stringify(had || {}) === JSON.stringify(x)) return;
      delete this.sets[s.name]; if (Object.keys(x).length) this.sets[s.name] = x; const all = Object.keys(this.sets); for (const k of all.slice(0, Math.max(0, all.length - MAX_SETS))) delete this.sets[k]; this._keep();
    }
    async _begin() {
      const run = ++this.run, still = () => run === this.run, name = this.song.name; this.info = null; this.known = new Set(); this.state = 'look'; this.why = ''; this.host.changed();
      try {
        const lack = this.host.lacks && this.host.lacks(), say = (state, why) => { this.state = state; this.why = why; this.host.changed(); }; if (lack) return say('no', lack);
        const all = await this.host.songs(), s = all.find((x) => x.name === name); if (!still()) return; if (s) this.song.title = s.title;
        if (this.host.busy() && !this._wanted()) return say('wait', `The PC is busy with splitting or preparing a mix. ${this._kinds().length ? 'Recommendations come' : 'The timeline comes'} when that is done.`);
        const x = await this.host.look(this.song.id); if (!still()) return; this.info = x.info; this.wave = x.wave; this.lib++;
        if (this.anew) { this.anew = false; if (x.info.was && x.info.beat) { recount(this.tracks, x.info.was, x.info); this.old = []; } this.before.delete(name); this._store(); this._keep(); }
        say('ready', x.info.facts.steady ? '' : 'This song has no steady beat, so nothing is recommended. Any source can be dropped: its beat follows this song as well as possible.');
        await this._rankAll();      // roughly at once; bar by bar follows (_tick)
      } catch (e) { if (still()) { this.state = 'no'; this.why = 'Could not look at this song: ' + wrong(e); this.host.changed(); } }
    }
    _wanted() { return this.asked || Object.values(this.tracks).some((t) => t.next || t.clips.length); }

    /* ---- clips: their sound, made before it is needed ---- */

    // `of` is what a sound is made for: a slot (started by hand), or a clip on the timeline. All of a source's that lie alike have one sound.
    // take: { stem, of, src, part, at: where it lies (lies; null: it is to be found), ask: under which key it was asked for, fix: as the source's was then, state, first, len }
    _take4(stem, of, src, bar) { const at = lies(of.place, src.fix, bar), k = this.takes.find((t) => t.stem === stem && t.src.id === src.id && t.part === partOf(src) && (at ? (t.at && t.at.key === at.key) || t.ask === at.key : !t.at && t.of.id === of.id)); return { at, k }; }
    // One that is there, whichever time round it is; and whether one is being made.
    _shown(stem, of, src) { const at = lies(of.place, src.fix, null); return (at && this.takes.find((t) => t.state === 'ready' && t.stem === stem && t.src.id === src.id && alike(t.at, at))) || null; }
    _making(stem, of, src) { const at = lies(of.place, src.fix, null); return this.takes.some((t) => t.state !== 'ready' && t.stem === stem && t.src.id === src.id && (at ? alike(t.at, at) : t.of.id === of.id)); }
    _covers(k, bar) { return k.state === 'ready' && bar >= k.first && bar < k.first + k.len; }
    // A sound that is made while it plays begins at a certain second, and after a jump there is none for a moment (decklive.js).
    _there(k, t) { const f = k.sound && k.sound.since; return f === undefined || t >= f - 0.02; }
    // The sound for this bar, if it is there; if not, it is asked for.
    _need(stem, of, src, bar, first) {
      const { at, k } = this._take4(stem, of, src, Math.floor(bar)); if (k) { if (first && k.state === 'wait') this._first(k); return k.state === 'ready' ? k : null; }
      if (of._error || (this._raw(src.name) && this._fixed && this._fixed.id === src.id && Date.now() - this._fixed.at < 500)) return null;      // what is separated live is only begun anew once nobody goes on lining it up
      const t = this._new(stem, of, src, at, this._raw(src.name) ? Math.floor(bar + 0.02) : Math.ceil(bar - 0.02));      // that is heard as soon as there is enough of it
      this.takes.push(t); if (t.raw) this._make(t); else { this.jobs.push(t); if (first) this._first(t); this._work(); } this.host.changed(); return null;
    }
    _new(stem, of, src, at, after) { return { id: newId(), stem, of, src, part: partOf(src), at, ask: at ? at.key : null, fix: Object.assign({}, src.fix), state: 'wait', voice: null, raw: this._raw(src.name), after }; }
    // What was asked for of a source and is not there yet is not wanted any more; what is being made now may be of use again.
    _forget(id) { for (const k of this.takes.filter((t) => t.src.id === id && (t.state === 'wait' || (t.state === 'work' && t.raw)))) { this.takes.splice(this.takes.indexOf(k), 1); const i = this.jobs.indexOf(k); if (i >= 0) this.jobs.splice(i, 1); if (k.stop) k.stop(); } }
    _first(t) { const i = this.jobs.indexOf(t); if (i > 0) { this.jobs.splice(i, 1); this.jobs.unshift(t); } }
    async _work() { if (this.working) return; this.working = true; try { for (let t; (t = this.jobs.shift());) if (this.takes.includes(t)) await this._make(t); } finally { this.working = false; } }
    async _make(t, base = this.song.id) {
      const { of, src, fix } = t, at = Date.now(), old = !!t.at && !!of.place && of.place.P === undefined && !of.place.v, there = () => this.takes.includes(t) || (this.replaying && this.replaying.takes.includes(t)); t.state = 'work';
      // While the source is heard there is nothing to say about what is made for later.
      const say = (text) => { const k = this.tracks[t.stem]; if (text && k && k.cur.id === src.id && k.cur.take && k.cur.take !== t) return; if (src._say !== text && there()) { src._say = text; this.host.changed(); } }, by = (fix.beats || 0) / 4;
      try {
        const o = { base, from: src.name, stems: t.part === 'all' ? M.STEMS.slice() : [t.part], move: t.at ? t.at.move : undefined, beats: t.at ? 0 : fix.beats || 0, tune: t.at ? t.at.tune : fix.tune, speed: fix.speed || 1, ms: fix.ms || 0, after: t.after, old };
        const r = await (t.raw ? this.host.live(o, say, (stop) => { t.stop = stop; }) : this.host.render(o, say));
        if (!t.raw && !r.quick) this.took = clamp(this.took * 0.5 + (Date.now() - at) / 2000, 1.5, 30); Object.assign(t, { sound: r.sound, wave: r.wave });
        if (!there()) return this.host.drop(t); if (r.at) this.beats.set(src.name, r.at.map((x) => Math.round(x * 1000) / 1000));
        // Where this one lies; and its slot or clip, as far as that was not known.
        const own = Object.assign({ move: r.move - by, tune: t.at && t.at.tune !== undefined ? t.at.tune : r.shift || 0 }, r.z ? placeOf({ move: r.move - by, f: r.f, a: r.a, z: r.z, P: r.P, edge: r.edge, v: r.at ? 2 : undefined }) : { first: Math.floor(r.first) - by, len: Math.max(4, Math.ceil((r.last - Math.floor(r.first)) / 4) * 4) }), p = of.place;
        if (old && !t.late) {      // and what lay as it did before
          const so = JSON.stringify(p), k = this.tracks[t.stem], now = Object.assign(shifted(own, p.move - (t.at.move - by)), p.mine ? { mine: true } : {}); for (const q of new Set([of, src, ...(k ? [...k.clips, ...k.log].filter((c) => c.src === src.id) : [])])) if (JSON.stringify(q.place) === so) q.place = Object.assign({}, now); clearTimeout(this._later); this._later = setTimeout(() => this._store(), 600);
        } else if (!t.late) { if (!p || !(p.z || p.len)) of.place = Object.assign({}, own, p ? plain(p) : null); else if (p.tune === undefined) p.tune = own.tune; if (!src.place) this._at(src, of.place); }
        t.at = lies(own, fix, null); t.first = t.at.first; t.len = t.at.len; t.on = r.on || null; t.state = 'ready'; t.used = Date.now();
        if (!t.late) src._why = [...(r.faint ? [r.faint] : []), ...(r.loose ? ['no steady beat: followed as well as possible'] : []), ...(r.stems && t.part !== 'all' && !r.stems.includes(t.part) ? [`it has no ${t.part}: its ${r.stems.join(', ')}`] : []), tempoWord(r.change), ...tuneWord(r.shift), ...partWords(r.parts)].join(', '); src._error = of._error = '';
      } catch (e) { this.takes = this.takes.filter((x) => x !== t); if (e.message !== 'given up') { this._failed(src, cut(wrong(e), 200)); of._error = src._error; for (const x of Object.values(this.tracks)) if (x.next && x.next.id === src.id) x.next = null; } }
      src._say = ''; this.host.changed();
    }
    // So that it is there when it is started. A song that is not split is only looked at: it is made as it plays.
    _warm(stem, src) { if (src.kind !== 'clip') return; if (this._raw(src.name)) { if (this.host.hint) this.host.hint(src.name, src.whole ? undefined : [src.part]); return; } if (this.state !== 'ready' || !this.info.beat) return; const b = !src.place && this._best(src); if (b) this._at(src, b.place); this._need(stem, src, src, this._reach()); }
    _reach() { const n = this.host.now(); return this._bar(n.position) + (n.playing ? this.took / this._secs() + 0.5 : 0); }
    _level(k, gain, ms) { if (k.voice !== null) this.host.level(k.voice, gain, ms); k.level = gain; k.quietAt = gain ? 0 : Date.now() + ms; }
    // On a voice, silently; true once it can be heard.
    _arm(k) {
      if (k.voice === null) {
        const used = new Set(Object.values(this.tracks).map((t) => t.cur.take).filter(Boolean)); let v = this.voices.indexOf(null);
        if (v < 0) v = this.voices.findIndex((o) => !used.has(o) && !o.keep && !o.level && Date.now() > (o.quietAt || 0) + 100); if (v < 0) return false; const was = this.voices[v]; if (was) was.voice = null;
        this.voices[v] = k; k.voice = v; k.level = 0; k.armed = Date.now(); this.host.level(v, 0, 1); this.host.arm(v, k.sound, k.stem);
      }
      const at = this.host.armedAt ? this.host.armedAt(k.voice) : k.armed; return at !== null && Date.now() - at >= (this.host.now().playing ? this.host.settle || 0 : 0);
    }
    _prune() {
      const keep = new Set(Object.values(this.tracks).flatMap((t) => [t.cur.take, t.was]).filter(Boolean)), left = [], all = this.takes.filter((k) => k.state === 'ready' && !keep.has(k) && !k.keep);
      const known = (k) => { const t = this.tracks[k.stem]; return !!t && t.slots.some((o) => o && o.id === k.src.id); }, spare = this.host.spare || 6, old = all.filter(known).filter((k) => !k.raw).sort((a, b) => b.used - a.used);
      for (const k of this.takes) if (k.state !== 'ready' ? !known(k) && k.state === 'wait' : !keep.has(k) && !k.keep && (Date.now() > (k.quietAt || 0) + 500) && (!known(k) || k.raw && Date.now() - (k.used || 0) > 4000 || old.indexOf(k) >= spare)) left.push(k);
      for (const k of this.takes) if (k.raw && k.state === 'work' && !known(k)) left.push(k);
      for (const k of left) { if (k.stop && k.state !== 'ready') k.stop(); if (k.voice !== null) { this.voices[k.voice] = null; this.host.arm(k.voice, null, k.stem); } this.takes.splice(this.takes.indexOf(k), 1); if (k.state === 'ready') this.host.drop(k); }
    }

    /* ---- what plays ---- */

    _tick() {
      const n = this.host.now(), id = n.song ? n.id || n.song : null;
      if (n.playing) for (const t of Object.values(this.tracks)) if (t.alone) { if (t.hand === t.alone) t.hand = null; if (t.next && t.next.id === t.alone) t.next = null; t.alone = null; }
      if (this.replaying && this.replaying.ready && !(this.song && this.replaying.gone)) { if (Date.now() > this._hold) this.replaying = null; else if (n.song !== this.replaying.song || !n.playing || n.position > 3) return; else if (this.song) { this._leave({ song: null }); this.replaying && (this.replaying.gone = true); } }
      if (id !== (this.song ? this.song.id : null)) { if (this.song || !id) { const had = !!this.song; this._leave(n); if (had) this.host.changed(); } if (id) { this._enter(n); this.host.changed(); } }
      if (this.song && this.state === 'idle' && (n.playing || this._wanted())) this._begin();
      if (this.state === 'wait' && (!this.host.busy() || this._wanted())) this._begin();
      if (this.state === 'ready' && !this.seek && Date.now() - (this._sought || 0) > 150) { this._sought = Date.now(); const again = this.stale && Date.now() - this.compared > (Object.keys(this.deep).length < 20 ? 15000 : 120000); if (again || this._missing()) this._search(again); }
      const ready = this.state === 'ready' && !!this.info.beat, bar = ready ? this._bar(n.position + LEAD_S) : null; let news = false;
      for (const { stem, input } of this.host.stems()) news = this._one(stem, input, n, bar) || news;
      const there = new Set(this.host.stems().map((x) => x.stem)); for (const s in this.tracks) { const t = this.tracks[s]; if (!there.has(s) && (t.cur.id !== this._rest(s) || t.next || t.hand)) { t.next = t.hand = null; this._switch(s, t, { id: this._rest(s) }); news = true; } }
      if (Date.now() - (this._swept || 0) > 500) { this._swept = Date.now(); this._prune(); const e = JSON.stringify(this.host.stems().map(({ stem }) => this._t(stem).slots.map((x) => x && x.kind !== 'clip' && this.host.ext.state(stem, x)))); if (e !== this._ext) { this._ext = e; news = true; } }
      if (news) this.host.changed();
    }
    // Started by hand: it lies where the analysis has it, if the bars that come are some of those, or where somebody put it, or as it did before. If nothing of it
    // is heard there for a while, another place is looked for, where it begins at once.
    _aim(stem, x, from) {
      const b = Math.floor(from + 1e-6), { k } = x.place ? this._take4(stem, x, x, b) : {}, heard = !k || k.state !== 'ready' || !this._covers(k, from) ? null : !k.on || k.on.slice(b - k.first, b - k.first + 4).includes('1'), best = this._placeAt(x, b, 4);
      if (x.place && x.place.mine && heard !== false) return; if (best) this._at(x, best); else if (!heard) this._at(x, null);
    }
    // The bar at which something started now comes in.
    _line(bar) { const q = this.quant; return q ? (Math.floor(bar / q + 1e-6) + 1) * q : bar; }
    _one(stem, input, n, bar) {
      const t = this._t(stem), rest = input ? 'none' : 'song', spb = bar === null ? 2 : this._secs(); let news = false; for (const k of this.takes) if (k.stem === stem) k.keep = false;
      // Something was started by hand: once it is ready, on the next line.
      if (t.next) {
        const w = t.next, x = this._src(stem, w.id); if (!x) t.next = null; else {
          let ok = true;
          if (x.kind === 'clip') {
            ok = false; if (bar !== null) {
              const from = !n.playing ? bar : w.from === undefined ? this._line(bar) : Math.max(this._line(bar), w.from);
              if (!w.fresh) { w.fresh = true; const c = t.cur.id === w.id && t.hand === null && t.clips.find((o) => o.src === w.id && bar >= o.from && bar < o.from + o.bars); if (c) this._at(x, c.place); else if (t.cur.id !== w.id) this._aim(stem, x, from); }
              const k = this._need(stem, x, x, x.place || this._raw(x.name) ? from : this._reach(), true); if (k) { k.keep = true; k.used = Date.now(); if (n.playing && k.first > from) w.from = k.first; ok = this._arm(k) && (!n.playing || (from >= k.first && this._there(k, n.position + LEAD_S + (from - bar) * spb))); }
            }
            if (!n.playing && bar === null && !this.song) ok = false;
          } else if (!FIXED.has(x.id)) { const e = this.host.ext.state(stem, x); if (!w.told) { w.told = true; this.host.ext.prepare(stem, x); } if (e.error) { this._failed(x, e.error); t.next = null; return true; } ok = !!e.ready; }
          if (t.next && ok) {
            if (w.at === undefined) { w.at = n.playing && bar !== null ? this._line(bar) : null; if (w.from !== undefined) w.at = w.at === null ? w.from : Math.max(w.at, w.from); }
            if (w.at !== null && bar !== null && n.playing && (bar < w.at - 1e-6 && w.at - bar < Math.max(9, 2 * this.quant))) { /* not yet */ } else { t.hand = w.id; t.next = null; news = true; }
          } else if (t.next) w.at = undefined;
        }
      }
      // What comes on the timeline is made ready in time, whatever plays now.
      let plan = null; if (bar !== null && t.clips.length) for (const c of t.clips) {
        const x = this._src(stem, c.src); if (!x) continue; const inside = bar >= c.from && bar < c.from + c.bars; if (inside) plan = c; if (t.hand !== null) continue;
        const away = (c.from - bar) * spb; if (away > SOON_S + this.took * 1.5 || bar >= c.from + c.bars) continue;
        if (x.kind !== 'clip') { if (!FIXED.has(x.id) && away < SOON_S && !c._told && !(x.kind === 'live' && this._others(x))) { c._told = true; this.host.ext.prepare(stem, x); } continue; } const k = this._need(stem, c, x, Math.max(c.from, c.place ? bar : inside ? this._reach() : c.from)); if (k) { k.used = Date.now(); if (away < 8) { k.keep = true; this._arm(k); } }
      }
      const want = t.hand !== null ? t.hand : plan ? plan.src : rest, x = this._src(stem, want) || { id: rest, kind: rest }, of = t.hand !== null ? x : plan; let to = { id: x.id };
      if (x.kind === 'clip') {
        let k = null; if (bar !== null) {      // before the first bar of the song they are counted backwards from there
          const end = plan && t.hand === null ? plan.from + plan.bars : this.info.n, left = (q) => (q.first + q.len - bar) * spb, here = (q) => !!q && this._covers(q, bar) && this._there(q, n.position + LEAD_S), round = (q) => this.takes.find((o) => o.state === 'ready' && o.stem === stem && o.src.id === x.id && o.first === q.first + q.len && alike(o.at, q.at));
          k = this._need(stem, of, x, bar, t.hand !== null); if (k && this._covers(k, bar)) { k.used = Date.now(); if (!this._arm(k) || !this._there(k, n.position + LEAD_S)) k = null; } else k = null;      // (it may begin in a moment only)
          // Lined up anew, or the next clip of it lies otherwise: what is heard of it goes on until that is there, if need be once round again; and a little longer if
          // that one would be over before what follows it is there.
          const due = k, old = t.cur.id === x.id && t.cur.take, set = (q) => { if (q) { q.used = Date.now(); q.keep = true; } return !!q && this._arm(q); }; if (old && old !== k) {
            const more = round(old), short = !!k && k.first + k.len < end && left(k) < 2 + this.took && !set(round(k));
            if (!k || (short && (more || left(old) > left(k) + 0.5))) { if (more) more.keep = true; if (left(old) < 3) set(more); if (here(old)) k = old; else if (!k && here(more) && set(more)) k = more; if (k) k.used = Date.now(); }
          }
          // It begins anew: that has to be there before this one is over.
          const s = due || k; if (s && of.place && left(s) < SOON_S + this.took * 1.5 && s.first + s.len < end) { const q = this._need(stem, of, x, s.first + s.len); if (q) { q.used = Date.now(); if (left(s) < 8) set(q); } }
        }
        to = k ? { id: x.id, take: k } : { id: rest, wait: x.id };
      } else if (!FIXED.has(x.id)) { const e = this.host.ext.state(stem, x); if (t.cur.id === x.id && e.dead) { if (t.hand === x.id) t.hand = null; to = { id: rest }; } else if (t.cur.id !== x.id && !e.ready) to = { id: rest, wait: x.id }; }
      if (to.id !== t.cur.id || to.take !== t.cur.take) { this._switch(stem, t, to); news = true; }
      if (n.playing && bar !== null) news = this._remember(stem, t, bar) || news;
      return news;
    }
    // The song's own stem is heard, or not: of the drums also the parts of the kit.
    _mask(stem, id, ms) {
      const L = this.host.layers, o = this._stem(stem); if (o && o.input) return; const x = this._src(stem, id), live = x && x.kind === 'live'; if (SPLIT.includes(stem)) L.follow(stem, live ? 'live' : 'song', true); L.mask(stem, !(id === 'song' || live), ms);
      if (stem === 'drums') for (const p of KIT) L.mask('drums>' + p, !(id === 'song' || live), ms);
    }
    _switch(stem, t, to) {
      const was = t.cur, a = this._src(stem, was.id), b = this._src(stem, to.id); t.cur = to; t.was = was.take || null; if (t.left && t.left.id !== to.id) t.left = null;
      if (to.take) this._level(to.take, b.gain, IN_MS); else if (to.id !== was.id && !FIXED.has(to.id)) { if (b.kind === 'live') for (const s in this.tracks) { const q = this.tracks[s], y = s !== stem && !FIXED.has(q.cur.id) && this._src(s, q.cur.id); if (y && y.kind === 'live' && !this.host.ext.state(s, y).ready) { q.hand = 'song'; } } this.host.ext.play(stem, b, true); }
      if (was.take) this._level(was.take, 0, OUT_MS); if (to.id !== was.id) { if (a && !was.take && !FIXED.has(was.id)) this.host.ext.play(stem, a, false); if (was.src && !a) this.host.ext.play(stem, was.src, false); this._mask(stem, to.id); } to.src = FIXED.has(to.id) || to.take ? undefined : b;
    }
    // What was started by hand, bar by bar: for a saved remix; while recording also onto the timeline.
    _remember(stem, t, bar) {
      const b = Math.floor(bar), part = bar - b; if (b < this._low() || b >= this.info.n || part < 0.3 || part > 0.9 || t.logged === b) return false; t.logged = b; if (t.hand === null) { if (t.log.length) t.log = carve(t.log, b, 1); return false; }      // played through once more as the timeline has it: that counts
      const id = t.cur.wait ? this._rest(stem) : t.cur.id, x = this._src(stem, id), place = t.cur.take && x && x.place ? plain(x.place) : undefined, write = (l) => { l = carve(l, b, 1); const p = l.find((c) => c.src === id && c.from + c.bars === b && JSON.stringify(c.place) === JSON.stringify(place)); if (p) p.bars++; else l.push(Object.assign({ id: newId(), src: id, from: b, bars: 1 }, place ? { place } : {})); return l.sort((p, q) => p.from - q.from); };
      t.log = write(t.log); if (!this.record) return false; if (id === this._rest(stem)) t.clips = carve(t.clips, b, 1); else t.clips = write(t.clips); this.remix = null; clearTimeout(this._later); this._later = setTimeout(() => this._store(), 600); return true;
    }
    // The player lost what it had (Pd started again).
    rearm() { this.voices.forEach((k, v) => { if (k) { k.armed = Date.now(); this.host.arm(v, k.sound, k.stem); this.host.level(v, k.level || 0, 20); } }); for (const s in this.tracks) { const c = this.tracks[s].cur, x = !c.take && !FIXED.has(c.id) && this._src(s, c.id); if (x) this.host.ext.play(s, x, true); } }
    again() { this.state = this.song ? 'idle' : this.state; this.host.changed(); }

    /* ---- remixes ---- */

    _keep() { this.host.write({ quant: this.quant, ai: this.ai, split: this.split, before: [...this.before], remixes: this.remixes, sets: this.sets }); }
    async _open(name) {
      const s = await this._find(name); if (!s) return; const note = `Opening ${s.title}. What plays goes on until it is there.`; this._say(note, 60000); this.host.changed();
      try { await this.host.open(name); if (this.note === note) this.note = ''; } catch (e) { this._say(`${s.title}: ${wrong(e)}`, 12000); }
    }
    _save(name, set) {
      const id = newId(), at = Date.now();
      if (set) { const x = this.host.set && this.host.set(); if (!x) return; this.remixes.unshift({ id, at, kind: 'set', name: cut(name, 80) || `DJ mix, ${x.play.length} songs`, what: x.play.join(' / '), set: x }); }
      else {
        if (!this.song || this.song.piece) return; const tracks = this._shot(), what = [];
        for (const s in this.tracks) {
          const t = this.tracks[s]; let clips = t.clips; for (const c of t.log) { clips = carve(clips, c.from, c.bars); if (c.src !== this._rest(s) && this._src(s, c.src)) clips = [...clips, Object.assign({}, c, { id: newId() })]; }
          if (!clips.length && !tracks[s] && !(t.hand && t.hand !== this._rest(s))) continue; tracks[s] = plain({ slots: t.slots, clips: clips.sort((p, q) => p.from - q.from), hand: !t.log.length && t.hand !== null ? t.hand : undefined });
          for (const c of clips) { const x = this._src(s, c.src), w = x && !FIXED.has(x.id) ? `${s}: ${x.title}` : ''; if (w && !what.includes(w)) what.push(w); }
        }
        if (!Object.keys(tracks).length) return; this.remixes.unshift({ id, at, kind: 'session', name: cut(name, 80) || `${this.song.title} remix`, what: what.join(' + '), song: { name: this.song.name, title: this.song.title }, tracks }); this.remix = id;
      }
      this.remixes.length = Math.min(this.remixes.length, MAX_REMIXES); this._keep();
    }
    // One of the Decks, from before there was a session.
    _decks(r) {
      const out = {}, of = (s) => out[s] || (out[s] = { slots: [], clips: [] }), runs = (cells) => { const l = []; for (const m of String(cells || '').matchAll(/1+/g)) l.push([m.index, m[0].length]); return l; };
      const put = (s, src, cells, place) => { const t = of(s), same = t.slots.find((x) => x.name === src.name && x.part === src.part && x.kind === src.kind); const x = same || Object.assign({ id: newId(), gain: 1 }, src); if (!same) t.slots.push(x); for (const [from, bars] of runs(cells)) t.clips = [...carve(t.clips, from, bars), Object.assign({ id: newId(), src: x.id, from, bars }, place ? { place } : {})].sort((a, b) => a.from - b.from); };
      (r.clips || []).forEach((l, k) => l.forEach((c) => { for (const s of c.stems.length >= ALL ? ['input' + (k + 1)] : c.stems) put(s, { kind: 'clip', name: c.name, title: c.title, part: c.stems.length >= ALL ? 'all' : s, gain: c.gain === undefined ? 1 : c.gain }, c.cells, Number.isInteger(c.move) ? { move: c.move, tune: c.tune } : null); }));
      if (r.live && r.live.lanes) for (const s of SPLIT) if (String(r.live.lanes[s] || '').includes('1')) { const h = r.live.hears || {}; put(s, { kind: 'live', title: h.file ? h.file.title : 'Live separate', source: h.source || 'tab', file: h.file }, r.live.lanes[s]); }
      return out;
    }
    async _replay(id) {
      const r = this.remixes.find((x) => x.id === id); if (!r) return; if (r.kind === 'set') { await this.host.playSet(r.set); return; }
      const tracks = r.kind === 'decks' ? this._decks(r) : plain(r.tracks), songs = await this.host.songs(), gone = []; if (!songs.some((s) => s.name === r.song.name)) gone.push(r.song.title);
      for (const s in tracks) for (const x of tracks[s].slots) if (x && x.kind === 'clip' && !(await this._find(x.name)) && !gone.includes(x.title)) gone.push(x.title); if (gone.length) return this._say(`Not in the library any more: ${gone.join(', ')}`, 15000);
      // Its first clips are made before it starts, so that none comes too late. What plays now goes on until then.
      const mine = this.replaying = { id, song: r.song.name, tracks, takes: [], ready: false }, still = () => this.replaying === mine; this.host.changed();
      if (r.before) try { const { info } = await this.host.look(r.song.name); if (info.was && info.beat) recount(tracks, info.was, info); } catch (e) { /* it lies as it did */ } if (!still()) return;
      for (const s in tracks) if (/^input/.test(s) && this.host.show) this.host.show(s);
      for (const s in tracks) { const l = tracks[s]; for (const of of [...l.clips.filter((c) => c.from < 12), ...l.slots.filter((x) => x && x.id === l.hand)]) { const src = l.slots.find((x) => x && x.id === (of.src || of.id)); if (!src || src.kind !== 'clip' || this._raw(src.name)) continue; const at = lies(of.place, src.fix, of.from || 0); if (at && mine.takes.some((t) => t.src === src && t.at && t.at.key === at.key)) continue; const t = this._new(s, of, src, at, of.from || 0); mine.takes.push(t); await this._make(t, r.song.name); if (!still()) return; } }
      mine.takes = mine.takes.filter((t) => t.state === 'ready'); mine.ready = true; this._hold = Date.now() + 10000; this.host.play(r.song.name);
    }
  }

  const api = { Session, peaks, PEAK_RATE, keyName, carve, recount, sameLive, KIT, SPLIT };
  if (node) module.exports = api; else window.SSSession = api;
})();
