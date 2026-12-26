// Two layers under one stem: the song's own, already separated stem ("song"), and what the live separator makes of
// another sound at the same moment ("live"). Exactly one of them is heard. This file only decides which, and when: the
// host has the sound. One file for both rigs: the Pd rig runs it in bridge/server.js, the web app in the page (app.js).
//
//   by itself   the song while a song plays, the separator while none does
//   chosen      set(stems, to): on the next bar, all of them together, and it stays so. Nothing is ever cut: the old
//               layer plays on until the bar, and for "live" until the separator really gives sound.
//
// The separator knows four stems. Its drums hold every part of the kit and its Other the guitar and the piano, so
// those of the song are silent under them (UNDER).
//
//   host.now()        { playing, position (s) }
//   host.sep()        'off' | 'starting' | 'on' | 'bad' (it stopped; what comes in is not separated)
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

// The first bar line after t. beat: decks.js's { P, edge, at } (at: every bar line of a song that drifts).
function nextBar(beat, t) {
  if (!beat || !beat.P) return null;
  if (beat.at && beat.at.length) { const a = beat.at.find((x) => x > t); return a === undefined ? null : a; }
  const bar = 4 * beat.P; return beat.edge + (Math.floor((t - beat.edge) / bar + 1e-6) + 1) * bar;
}
// The same with nothing but the times of the beats: every fourth of them.
function nextFourth(beats, t) { if (!beats) return null; for (let i = 0; i < beats.length; i += 4) if (beats[i] > t) return beats[i]; return null; }

class Layers {
  constructor(host) {
    this.host = host; this.pick = {}; this.wait = {}; this.on = {}; this.sent = { song: {}, live: {} }; this.was = '';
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
    const st = this.host.sep(); return st === 'off' || st === 'starting' ? 'starting' : st === 'bad' ? 'stopped' : this.host.hears() ? 'bar' : 'silent';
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
  // The separator could not be started.
  drop() { let n = 0; for (const s of STEMS) if (this.wait[s] && this.wait[s].to === 'live') { delete this.wait[s]; n++; } if (n) this.host.changed(); }

  // Many times a second, and whenever something happened.
  tick() {
    const n = this.host.now(), st = this.host.sep(), running = st !== 'off'; let ms = SLOW_MS;
    if (!running) for (const s of STEMS) delete this.pick[s];                 // the next time begins as every time
    for (const s of STEMS) {
      const w = this.wait[s]; if (!w) continue;
      if (w.to === 'live' && (!running || (n.playing && (st !== 'on' || !this.host.hears())))) { w.at = undefined; continue; }
      if (n.playing) {
        if (w.at === undefined || (w.at !== null && w.at - n.position > LONGEST_S)) { const b = this.host.bar(n.position + LEAD_S); w.at = b === null || b - n.position > LONGEST_S ? null : b; }      // (again after a seek back)
        if (w.at !== null && n.position < w.at - LEAD_S) continue;
      }
      delete this.wait[s]; this.pick[s] = w.to; ms = FADE_MS;
    }
    for (const s of STEMS) this.on[s] = !running || (st === 'bad' && n.playing) ? 'song' : this.pick[s] || (n.playing ? 'song' : 'live');
    this._send(ms);
    const v = JSON.stringify([this.on, this.wait]); if (v !== this.was) { this.was = v; this.host.changed(); }
  }
  _send(ms) {
    const song = {}, live = {}; let any = false;
    const put = (of, sent, s, v) => { if (sent[s] !== v) { of[s] = sent[s] = v; any = true; } };
    for (const s of STEMS) { put(song, this.sent.song, s, this.on[s] === 'live' ? 0 : 1); put(live, this.sent.live, s, this.on[s] === 'live' ? 1 : 0); }
    for (const s in UNDER) put(song, this.sent.song, s, this.on[UNDER[s]] === 'live' ? 0 : 1);
    if (any) this.host.gains(song, live, ms);
  }
  // The player lost what it had (Pd started again).
  resend() { this.sent = { song: {}, live: {} }; this._send(20); }
}

const api = { Layers, STEMS, UNDER, nextBar, nextFourth };
if (node) module.exports = api; else window.SSLayers = api;
})();
