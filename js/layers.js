// Two layers under one stem: the song's own, already separated stem ("song"), and what the live separator makes of
// another sound at the same moment ("live"). Exactly one of them is heard. This file only decides which, and when: the
// host has the sound. One file for both rigs: the Pd rig runs it in bridge/server.js, the web app in the page (app.js).
//
//   by itself   the song while a song plays, the separator while none does (strict: the song always; session.js says what else)
//   chosen      set(stems, to): on the next bar, all of them together, and it stays so. Nothing is ever cut: the old
//               layer plays on until the bar, and for "live" until the separator really gives sound.
//
// The separator knows four stems. Its drums hold every part of the kit and its Other the guitar and the piano, so
// those of the song are silent under them (UNDER).
//
//   host.now()        { playing, position (s) }
//   host.sep()        'off' | 'starting' | 'on' | 'soon' (what it is to hear is not ready) | 'bad' (it stopped; what comes in is not separated)
//   host.hears()      sound comes in to it
//   host.start()      turn it on
//   host.bar(t)       the first bar line after t, in seconds of the song, or null: not known
//   host.lacks()      '' or why the two cannot be told apart here
//   host.gains(song, live, ms)   { stem: 0 | 1 } of either layer, those that change
//   host.changed()
(function () {
'use strict';
const node = typeof module !== 'undefined' && typeof require === 'function';
const STEMS = ['vocals', 'drums', 'bass', 'other'];
const UNDER = { guitar: 'other', piano: 'other', kick: 'drums', snare: 'drums', toms: 'drums', hihat: 'drums', ride: 'drums', crash: 'drums' };
const FADE_MS = 90;          // from one to the other on a bar
const SLOW_MS = 350;         // and when it is nobody's choice: the song starts, pauses, the separator goes
const LEAD_S = 0.05;         // begun this much before the bar line
const LONGEST_S = 6;         // a bar further off than this is not waited for

// The first bar line after t. beat: session.js's { P, edge, at } (at: every bar line of a song that drifts).
function nextBar(beat, t) {
  if (!beat || !beat.P) return null;
  if (beat.at && beat.at.length) { const a = beat.at.find((x) => x > t); return a === undefined ? null : a; }
  const bar = 4 * beat.P; return beat.edge + (Math.floor((t - beat.edge) / bar + 1e-6) + 1) * bar;
}
// The same with nothing but the times of the beats: every fourth of them.
function nextFourth(beats, t) { if (!beats) return null; for (let i = 0; i < beats.length; i += 4) if (beats[i] > t) return beats[i]; return null; }

class Layers {
  constructor(host) {
    this.host = host; this.pick = {}; this.wait = {}; this.on = {}; this.sent = { song: {}, live: {} }; this.was = ''; this.masked = {}; this.vol = {}; this.strict = false;
    for (const s of STEMS) this.on[s] = 'song';
  }
  // Which layer of a stem is heard; of a part of one, that one's.
  of(stem) { return this.on[UNDER[stem] || stem] || 'song'; }
  // The separator is what is heard: of this stem, or ('mix') as the sound whose beat counts.
  live(name) { return name === 'mix' ? STEMS[this.host.now().playing ? 'every' : 'some']((s) => this.on[s] === 'live') : this.on[name] === 'live'; }
  view() { const wait = {}; for (const s in this.wait) wait[s] = this.wait[s].to; return { stems: STEMS, on: Object.assign({}, this.on), wait, why: this.why() }; }
  // Why something chosen is not heard yet.
  why() {
    if (!STEMS.some((s) => this.wait[s] && this.wait[s].to === 'live')) return '';
    const st = this.host.sep(); return st === 'off' || st === 'starting' ? 'starting' : st === 'bad' ? 'stopped' : st === 'soon' ? 'preparing' : this.host.hears() ? 'bar' : 'silent';
  }

  set(stems, to) {
    if (to !== 'song' && to !== 'live') return;
    let start = false;
    for (const s of STEMS) {
      if (!stems.includes(s)) continue;
      if (this.on[s] === to) { delete this.wait[s]; this.pick[s] = to; continue; }      // back to what is heard: what waited is off
      this.wait[s] = { to, at: undefined }; if (to === 'live' && this.host.sep() === 'off') start = true;
    }
    if (start) this.host.start();
    this.tick(); this.host.changed();
  }
  // As the arrangement says (below), not somebody's choice: nothing is turned on for it. now: not on the next bar but at once.
  follow(s, to, now) {
    if (this.on[s] === to) { delete this.wait[s]; if (to === 'song') delete this.pick[s]; else this.pick[s] = to; return; }
    this.wait[s] = { to, at: now ? null : undefined, own: true }; this.tick();
  }
  // Something else plays on this stem (session.js): neither of its layers is heard. 'drums>kick': the kick as a part of the drums.
  mask(key, on, ms) { if (!!this.masked[key] === !!on) return; this.masked[key] = !!on; this._send(ms === undefined ? FADE_MS : ms); }
  // How loud the separator's sound of a stem is.
  volume(s, g) { this.vol[s] = g; this._send(40); }
  // The separator could not be started.
  drop() { let n = 0; for (const s of STEMS) if (this.wait[s] && this.wait[s].to === 'live') { delete this.wait[s]; n++; } if (n) this.host.changed(); }

  // Many times a second, and whenever something happened.
  tick() {
    const n = this.host.now(), st = this.host.sep(), running = st !== 'off'; let ms = SLOW_MS;
    if (!running) for (const s of STEMS) delete this.pick[s];                 // the next time begins as every time
    // It gives nothing of use: the song meanwhile, and back again on a bar.
    if (n.playing && (st === 'bad' || st === 'soon')) for (const s of STEMS) if (this.pick[s] === 'live') { delete this.pick[s]; if (!this.wait[s]) this.wait[s] = { to: 'live', at: undefined }; }
    for (const s of STEMS) {
      const w = this.wait[s]; if (!w) continue;
      if (w.to === 'live' && (!running || (n.playing && (st !== 'on' || !this.host.hears())))) { w.at = undefined; continue; }
      if (n.playing) {
        if (w.at === undefined || (w.at !== null && w.at - n.position > LONGEST_S)) { const b = this.host.bar(n.position + LEAD_S); w.at = b === null || b - n.position > LONGEST_S ? null : b; }      // (again after a seek back)
        if (w.at !== null && n.position < w.at - LEAD_S) continue;
      }
      delete this.wait[s]; if (w.own && w.to === 'song') delete this.pick[s]; else this.pick[s] = w.to; ms = FADE_MS;
    }
    for (const s of STEMS) this.on[s] = !running ? 'song' : this.pick[s] || (n.playing || this.strict ? 'song' : 'live');
    this._send(ms);
    const v = JSON.stringify([this.on, this.wait]); if (v !== this.was) { this.was = v; this.host.changed(); }
  }
  _send(ms) {
    const song = {}, live = {}; let any = false;
    const put = (of, sent, s, v) => { if (sent[s] !== v) { of[s] = sent[s] = v; any = true; } };
    const m = this.masked;
    for (const s of STEMS) { put(song, this.sent.song, s, this.on[s] === 'live' || m[s] ? 0 : 1); put(live, this.sent.live, s, this.on[s] === 'live' && !m[s] ? (this.vol[s] === undefined ? 1 : this.vol[s]) : 0); }
    for (const s in UNDER) put(song, this.sent.song, s, this.on[UNDER[s]] === 'live' || m[s] || m[UNDER[s] + '>' + s] ? 0 : 1);
    if (any) this.host.gains(song, live, ms);
  }
  // The player lost what it had (Pd started again).
  resend() { this.sent = { song: {}, live: {} }; this._send(20); }
}

// A file (a song that is not split) as what the separator hears. While a song plays it goes along with it, in its tempo and
// key and on its bars, locked to its clock: a pause and a seek hold for both, and the same place in the song always is the
// same place in the file. While none plays it runs by itself, over and over.
//
//   host.now()        { id (the song), playing, position }          host.wanted()   the separator is on and is to hear a file
//   host.match(file, id, place, say)   async: { sound, move, shift, there(position): the file has something at that place of the song }, ready to be played. place: { move, tune }, as it was before
//   host.arm(sound | null, over)       what plays with the song; what it had goes on until this is there. over: its song goes too
//   host.alone(file | null)            async: by itself
//   host.changed()
class FileSource {
  constructor(host) { this.host = host; this.file = null; this.place = null; this.turn = 0; this._be('off'); this.key = ''; this.song = null; this.move = null; this.tune = 0; }
  _be(state, say = '', error = '') { this.state = state; this.say = say; this.error = error; }
  // Prepared, and there is something of it where the song is (a file may begin later than the song, or end before it).
  get here() { return !this.song || !this.there || this.there(this.host.now().position + 0.3); }
  get ready() { return this.state === 'ready' && this.here; }
  view() { return { file: this.file && { name: this.file.name, title: this.file.title }, state: this.state, say: this.say, error: this.error, along: !!this.song, here: this.here, move: this.move, tune: this.tune }; }
  // file: { name, title }, or null.
  choose(file, place) { this.file = file; this.place = place || null; this.key = ''; this.tick(); this.host.changed(); }
  again() { if (this.move !== null) this.place = { move: this.move, tune: this.tune }; this.key = ''; this.tick(); }
  tick() {
    const h = this.host, n = h.now(), on = !!this.file && h.wanted(), along = on && !!n.id && (n.playing || this.song === n.id), key = !on ? '' : (along ? 'with ' + n.id : 'alone') + '|' + this.file.name;
    if (key === this.key) return; const was = this.key; this.key = key; const turn = ++this.turn, still = () => turn === this.turn, file = this.file, say = (t) => { if (still() && this.say !== t) { this.say = t; h.changed(); } };
    if (!on) { this.song = null; this.move = null; if (was) { h.arm(null); h.alone(null); } this._be('off'); return h.changed(); }
    const no = (e) => { if (!still()) return; this._be('error', '', e.message || String(e)); h.changed(); };
    if (!along) { this.song = null; this.move = null; this.there = null; h.arm(null); this._be('work', 'Opening it…'); h.changed(); Promise.resolve().then(() => h.alone(file)).then(() => { if (still()) { this._be('ready'); h.changed(); } }, no); return; }
    // The file changes under the same song: the old one plays on until the new one is there.
    const place = this.place; this.place = null; if (this.song !== n.id) { this.move = null; this.there = null; h.arm(null, true); h.alone(null); } this.song = n.id;
    if (!(this.state === 'ready' && this.move !== null)) this._be('work', 'Opening it…'); h.changed();
    Promise.resolve().then(() => h.match(file, n.id, place, say)).then((r) => { if (!still()) return; this.move = r.move; this.tune = r.shift || 0; this.there = r.there; h.arm(r.sound); this._be('ready'); h.changed(); }, no);
  }
}

// The arrangement of a song: for every stem and bar which layer is heard ('0' the song's, '1' the separator's), in lanes along the
// song. By itself every stem follows its lane. One whose layer somebody picked on its card does not until back(), and
// while `record` is on the bars it plays are written into its lane, so that the song does the same the next time.
//
//   host.layers   the Layers      host.begin()   turn the separator on, if it can be without anybody's help      host.changed(lanes)   lanes: they are others now
const AHEAD_S = 15;          // the separator is turned on this long before the first bar that needs it
class Arrangement {
  constructor(host) { this.host = host; this.record = true; this.over = new Set(); this.lanes = null; this.n = 0; this.tried = false; this.ran = false; this.last = null; }
  view() { return this.lanes ? { stems: STEMS, lanes: Object.assign({}, this.lanes), over: STEMS.filter((s) => this.over.has(s)), record: this.record } : null; }
  any() { return !!this.lanes && STEMS.some((s) => this.lanes[s].includes('1')); }
  // The song that plays has n bars. lanes: as they were kept, or nothing.
  load(n, lanes) { this.n = n; this.lanes = {}; for (const s of STEMS) this.lanes[s] = String((lanes && lanes[s]) || '').replace(/[^01]/g, '0').slice(0, n).padEnd(n, '0'); if (lanes) this.over.clear(); this.tried = false; this.last = null; }
  clear() { this.lanes = null; this.last = null; }
  // Somebody picks a layer: from here on it is theirs.
  take(stems, to) { const L = this.host.layers; let n = 0; for (const s of STEMS) if (stems.includes(s) && !this.over.has(s) && (L.on[s] !== to || L.wait[s])) { this.over.add(s); n++; } if (n) this.host.changed(); }
  back() { this.over.clear(); this.tried = false; this.host.changed(); }
  paint(s, from, bars, on) {
    if (!this.lanes || !STEMS.includes(s) || !Number.isFinite(from) || !Number.isFinite(bars)) return; const l = this.lanes[s], a = Math.max(0, Math.min(this.n, Math.round(from))), b = Math.max(a, Math.min(this.n, Math.round(from + bars)));
    this.lanes[s] = l.slice(0, a) + (on ? '1' : '0').repeat(b - a) + l.slice(b); if (on) this.tried = false; if (this.lanes[s] !== l) this.host.changed(true);
  }
  wipe() { if (!this.any()) return; for (const s of STEMS) this.lanes[s] = '0'.repeat(this.n); this.host.changed(true); }
  // bar: where the song is, in bars; secs: how long one lasts; t: the time now (s).
  tick({ bar, secs, playing, position, t }) {
    const L = this.host.layers, st = L.host.sep();
    if (this.ran && st === 'off') { this.tried = true; if (this.over.size) { this.over.clear(); this.host.changed(); } }      // turned off: it stays off, and what was picked is over with it
    this.ran = st !== 'off'; if (!this.lanes) return;
    const was = this.last, jumped = !was || Math.abs(position - was.position - (playing && was.playing ? t - was.t : 0)) > 0.4; this.last = { position, playing, t }; if (!playing) { if (jumped) this.last = null; return; }
    const b = Math.floor(bar), part = bar - b, at = (l, i) => (i >= 0 && i < this.n ? l[i] : '0'); let news = false;
    if (st === 'off' && !this.tried) { const a = Math.max(0, b), e = b + 1 + Math.ceil(AHEAD_S / secs); if (STEMS.some((s) => !this.over.has(s) && this.lanes[s].slice(a, Math.max(a, e)).includes('1'))) { this.tried = true; this.host.begin(); } }
    for (const s of STEMS) {
      const l = this.lanes[s];
      if (this.over.has(s)) { if (this.record && b >= 0 && b < this.n && part > 0.3 && part < 0.9) { const c = L.on[s] === 'live' ? '1' : '0'; if (l[b] !== c) { this.lanes[s] = l.slice(0, b) + c + l.slice(b + 1); news = true; } } continue; }
      const to = st !== 'off' && at(l, jumped ? b : b + 1) === '1' ? 'live' : 'song'; if (to !== (L.wait[s] ? L.wait[s].to : L.on[s])) L.follow(s, to, jumped);
    }
    if (news) this.host.changed(true);
  }
}

const api = { Layers, FileSource, Arrangement, STEMS, UNDER, nextBar, nextFourth };
if (node) module.exports = api; else window.SSLayers = api;
})();
