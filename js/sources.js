// What a slot of the session (session.js) can hold that is not a stem of a song: the live separator, an instrument, a sound
// input, online audio. One file for both rigs; the host has the sound.
//
// An instrument and a link are played by an input stem, whichever stem they are heard on: one that is not needed is lent to it
// (its own first), and gives its sound there. Four can be ready at once. An input belongs to the stem itself. The
// separator hears one thing at a time, for all stems.
//
//   const ext = new SSSources.Sources(io)      ext.prepare(stem, src)  ext.state(stem, src)  ext.play(stem, src, on)  ext.gain(stem, src)
//   ext.lent(j) -> null, or { stem, on }: input stem j plays for that one       ext.tick() several times a second
//
//   io.inputs                        names of the input stems        io.shown(j)      it has a card of its own
//   io.route(j, stem)                its link and instrument are heard on that stem
//   io.link(j) -> { url, ready, state, progress, error, playing, title }     io.fetch(j, url)   io.playLink(j, on)   io.linkGain(j, gain)
//   io.inst(j) -> number, 0: none    io.setInst(j, number)     io.instOn(j, on)      io.instGain(j, gain)
//   io.dev(stem) -> { device, chan, error }      io.setDev(stem, { device, chan, gain, off })      off: open, but not heard
//   io.sep() -> { on, source, file, device, state: off|starting|soon|on|bad, hears, error, say, failed: why it could not be turned on }      io.setSep(message)
//   io.sepGain(stem, gain)           io.playing()      io.changed()
//   io.needs()  optional: something else needs the processor now      io.rested()  optional: the separator was turned off, as nothing played it, though somebody had turned it on
(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports, sameLive = (node ? require('./session.js') : window.SSSession).sameLive;
  const REST_MS = 30000, LONG_MS = 5 * 60000, FADED_MS = 400, INST_LEVEL = 0.8;

  class Sources {
    constructor(io) { this.io = io; this.held = {}; this.live = new Map(); this.idle = 0; this.mine = false; this.devs = {}; }
    lent(j) { const h = this.held[j]; return h ? { stem: h.stem, kind: h.kind, on: h.on } : null; }
    _of(stem, x) { return this.io.inputs.find((j) => this.held[j] && this.held[j].id === x.id) || null; }
    // An input stem for this source: the one it has; one that has just this link already; its own; one nobody sees; the one used longest ago.
    _lend(stem, x) {
      const io = this.io, had = this._of(stem, x); if (had) { this.held[had].stem = stem; return had; }
      const free = io.inputs.filter((j) => !(this.held[j] && this.held[j].on) && !(this._direct(j) && j !== stem));
      const rank = (j) => (x.kind === 'link' && io.link(j).url === x.url && io.link(j).ready ? 0 : j === stem && !this.held[j] ? 1 : !this.held[j] ? (io.shown(j) ? 3 : 2) : 4 + (this.held[j].at || 0) / 1e14);
      const j = free.sort((a, b) => rank(a) - rank(b))[0]; if (!j) return null;
      this.held[j] = { stem, id: x.id, kind: x.kind, on: false, at: Date.now() }; return j;
    }
    // It plays something for itself, that nobody put into a slot.
    _direct(j) { return !this.held[j] && this.io.shown(j) && (this.io.link(j).playing || this.io.inst(j) > 0); }

    prepare(stem, x) {
      const io = this.io;
      if (x.kind === 'live') { this.idle = Date.now(); const s = io.sep(); if (!s.on) this.mine = true; if (!s.on || !sameLive(s, x)) io.setSep(Object.assign({ on: true, source: x.source }, x.source === 'file' && x.file ? { file: x.file } : {}, x.device ? { device: x.device } : {})); return; }
      if (x.kind === 'dev') { const d = io.dev(stem); if (!d.device || (d.off && d.device !== x.device)) io.setDev(stem, { device: x.device, chan: x.pair, gain: x.gain, off: true }); return; }
      const j = this._lend(stem, x); if (j && x.kind === 'link') { const l = io.link(j); if (l.url !== x.url || (!l.ready && l.state !== 'fetching' && l.state !== 'converting')) io.fetch(j, x.url); }
    }
    state(stem, x) {
      const io = this.io;
      if (x.kind === 'live') {
        const s = io.sep(), is = s.on && sameLive(s, x), on = this.live.has(stem + x.id); if (!is) return { ready: false, error: (!s.on && sameLive(s, x) && s.failed) || '', dead: on && !s.on };
        if (s.state === 'bad') return { ready: false, error: s.error || 'The separator stopped.' };
        const ready = s.state === 'on' && (!io.playing() || s.hears); return { ready, say: ready ? '' : s.state === 'on' ? 'Nothing comes in yet' : s.say || (s.state === 'soon' ? 'Preparing it' : 'Starting the separator') };
      }
      if (x.kind === 'dev') { const d = io.dev(stem); return { ready: true, via: stem, error: d.device === x.device ? d.error || '' : '' }; }
      const j = this._of(stem, x); if (!j) return x.kind === 'inst' || !this._full() ? { ready: x.kind === 'inst' && !this._full() } : { ready: false, error: 'Four links and instruments can play at once: stop one first.' };
      if (x.kind === 'inst') return { ready: true, via: j };
      const l = io.link(j), h = this.held[j]; if (l.url !== x.url) return { ready: false, via: j };
      if (l.state === 'error') return { ready: false, error: l.error || 'This link cannot be played.', via: j };
      return { ready: !!l.ready, via: j, dead: h.on && !l.playing && Date.now() - h.at > 1500, title: l.title, say: l.ready ? '' : l.state === 'fetching' ? `Getting it, ${Math.round((l.progress || 0) * 100)}%` : 'Getting it ready' };
    }
    _full() { return this.io.inputs.every((j) => (this.held[j] && this.held[j].on) || this._direct(j)); }
    play(stem, x, on) {
      const io = this.io;
      if (x.kind === 'live') { const k = stem + x.id; if (on) { this.live.set(k, true); io.sepGain(stem, x.gain); } else this.live.delete(k); return; }
      if (x.kind === 'dev') { const d = io.dev(stem); if (on) { delete this.devs[stem]; io.setDev(stem, { device: x.device, chan: x.pair, gain: x.gain, off: false }); } else if (d.device === x.device && (x.pair === undefined || d.chan === x.pair)) { io.setDev(stem, { off: true }); this.devs[stem] = x.device; } return; }
      const j = on ? this._lend(stem, x) : this._of(stem, x), h = j && this.held[j]; if (!h) return; h.on = !!on; h.at = Date.now();
      if (on) io.route(j, stem);
      if (x.kind === 'link') { io.linkGain(j, x.gain); io.playLink(j, !!on); } else { if (on) { if (io.inst(j) !== x.inst) io.setInst(j, x.inst); io.instGain(j, x.gain * INST_LEVEL); } io.instOn(j, !!on); }
      io.changed();
    }
    gain(stem, x) {
      const io = this.io; if (x.kind === 'live') return io.sepGain(stem, x.gain); if (x.kind === 'dev') return io.setDev(stem, { gain: x.gain });
      const j = this._of(stem, x); if (j) { if (x.kind === 'link') io.linkGain(j, x.gain); else io.instGain(j, x.gain * INST_LEVEL); }
    }
    // What is not used any more: an input stem is its own again once the sound has faded; the separator, which is hard work, after a while, which is
    // longer if somebody turned it on; an input only when no song plays, as closing it makes a gap in the sound.
    tick() {
      const io = this.io, now = Date.now();
      for (const j of io.inputs) { const h = this.held[j]; if (h && !h.on && !h.home && now - h.at > FADED_MS) { h.home = true; io.route(j, j); } else if (h && h.on) h.home = false; }
      if (!io.sep().on || this.live.size) this.idle = 0; else if (!this.idle) this.idle = now; else if (now - this.idle > (this.mine || (io.needs && io.needs()) ? REST_MS : LONG_MS)) { this.idle = 0; io.setSep({ on: false }); if (!this.mine && io.rested) io.rested(); this.mine = false; }
      if (!io.playing()) for (const s in this.devs) { const d = io.dev(s); if (d.off && d.device === this.devs[s]) io.setDev(s, { device: '', off: false }); delete this.devs[s]; }
    }
    // The player lost what it had.
    again() { for (const j of this.io.inputs) { const h = this.held[j]; this.io.route(j, h && h.on ? h.stem : j); } }
  }

  const api = { Sources };
  if (node) module.exports = api; else window.SSSources = api;
})();
