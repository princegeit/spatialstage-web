// Instruments: a synthesiser on an input stem (+ Add stem), played from a MIDI keyboard (made for an
// Arturia MiniLab 3), the panel's own keys, or the song-locked arpeggiator. The stem's motion places the
// sound and, through up to three "motion shapes the sound" links, turns its tone at the same time.
//
// One file for everything that must agree on both rigs, shared the way effects.js is: the web app
// (synthweb.js plays it with Web Audio), the rig page (synthui.js, the panel), and bridge/server.js
// (which works out the motion links, scale, chords, arpeggio and MIDI knobs here and sends Pd only
// numbers; pd/spatial/generate_synth.py builds the voices Pd plays them with).
//
// The voice, the same on both rigs (Pd: spatial/synth-voice.pd, web: synthweb.js):
//   saw(f) + square(f, detuned) + sine(f / 2) + noise, levels from the instrument
//   -> resonant low-pass: cutoff (MIDI note number) = 24 + 111 bright + 48 envAmt filterEnv
//      + keytrack (note - 60), at most 135; Q = 0.7 + 14 reso^2 (Web Audio takes 20 log10 Q)
//   -> amplitude envelope x (0.3 + 0.7 velocity)
//   attack = 1 + 3999 a^3 ms, release = 5 + 5995 r^3 ms (a, r: the 0..1 knobs)
// and per stem after the voices: drive y = tanh(p x) / sqrt(p), p = 1 + 15 drive (drive 0 is a soft
// limiter), tremolo 6 Hz x (1 - trem / 2 (1 + sin)), level. Vibrato up to 0.6 semitone at the
// instrument's rate; pitch strip +-2 semitones; detune link +-40 cents on the square.
(function () {
  'use strict';

  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const num = (v) => (typeof v === 'number' || typeof v === 'string') && Number.isFinite(Number(v)) ? Number(v) : undefined;

  // The voice's own numbers, per instrument, in the order Pd receives them (address 300+i, "1 ...").
  // Levels 0..1; detune in cents; envAmt and keytrack 0..1; times in ms; sustains 0..1.
  const VOICE_FIELDS = ['saw', 'square', 'sub', 'noise', 'detune', 'envAmt', 'keytrack',
    'fA', 'fD', 'fS', 'fR', 'aD', 'aS', 'vibRate', 'glide', 'gain'];
  const DRUMS_ID = 6;
  // knobs: where Brightness / Resonance / Attack / Release start. mods: source, target, amount -1..1.
  const INSTRUMENTS = [
    { id: 0, key: 'off', name: 'Off' },
    { id: 1, key: 'pad', name: 'Pad',
      voice: { saw: 0.5, square: 0.35, sub: 0.3, noise: 0.02, detune: 7, envAmt: 0.25, keytrack: 0.3,
        fA: 600, fD: 900, fS: 0.5, fR: 1200, aD: 800, aS: 0.85, vibRate: 4.5, glide: 0, gain: 0.5 },
      knobs: { bright: 0.45, reso: 0.2, attack: 0.45, release: 0.55 },
      mods: [['frontback', 'bright', 0.5], ['speed', 'vibrato', 0.5], ['side', 'detune', 0.3]] },
    { id: 2, key: 'lead', name: 'Lead',
      voice: { saw: 0.6, square: 0.3, sub: 0, noise: 0, detune: 8, envAmt: 0.3, keytrack: 0.5,
        fA: 5, fD: 300, fS: 0.5, fR: 200, aD: 200, aS: 0.8, vibRate: 5.5, glide: 60, gain: 0.45 },
      knobs: { bright: 0.6, reso: 0.35, attack: 0.1, release: 0.25 },
      mods: [['speed', 'vibrato', 0.8], ['frontback', 'bright', 0.4], ['wide', 'drive', 0.3]] },
    { id: 3, key: 'bass', name: 'Bass',
      voice: { saw: 0.4, square: 0.4, sub: 0.7, noise: 0, detune: 4, envAmt: 0.5, keytrack: 0.2,
        fA: 2, fD: 250, fS: 0.15, fR: 150, aD: 250, aS: 0.7, vibRate: 5, glide: 30, gain: 0.55 },
      knobs: { bright: 0.3, reso: 0.35, attack: 0.05, release: 0.2 },
      mods: [['wide', 'drive', 0.7], ['frontback', 'bright', 0.35], ['none', 'none', 0]] },
    { id: 4, key: 'pluck', name: 'Pluck',
      voice: { saw: 0.5, square: 0.3, sub: 0.2, noise: 0.03, detune: 6, envAmt: 0.8, keytrack: 0.6,
        fA: 1, fD: 250, fS: 0, fR: 200, aD: 450, aS: 0, vibRate: 5, glide: 0, gain: 0.6 },
      knobs: { bright: 0.35, reso: 0.3, attack: 0, release: 0.35 },
      mods: [['frontback', 'bright', 0.5], ['side', 'reso', 0.3], ['speed', 'tremolo', 0.3]] },
    { id: 5, key: 'keys', name: 'Keys',
      voice: { saw: 0.15, square: 0.2, sub: 0.6, noise: 0, detune: 3, envAmt: 0.45, keytrack: 0.7,
        fA: 1, fD: 700, fS: 0.1, fR: 300, aD: 1500, aS: 0.35, vibRate: 5, glide: 0, gain: 0.65 },
      knobs: { bright: 0.4, reso: 0.15, attack: 0.02, release: 0.35 },
      mods: [['speed', 'tremolo', 0.7], ['frontback', 'bright', 0.4], ['side', 'detune', 0.2]] },
    // The eight drums share one low-pass (Brightness / Resonance), then the same drive, tremolo and level.
    { id: DRUMS_ID, key: 'drums', name: 'Drum kit',
      voice: { saw: 0, square: 0, sub: 0, noise: 0, detune: 0, envAmt: 0, keytrack: 0,
        fA: 1, fD: 1, fS: 0, fR: 1, aD: 1, aS: 0, vibRate: 5, glide: 0, gain: 0.8 },
      knobs: { bright: 0.9, reso: 0.1, attack: 0, release: 0 },
      mods: [['frontback', 'bright', -0.5], ['speed', 'drive', 0.5], ['none', 'none', 0]] },
  ];
  const COUNT = INSTRUMENTS.length;
  // Pads 1-8 (bank B repeats bank A), and keys from C upwards, in this order.
  const DRUMS = ['Kick', 'Snare', 'Clap', 'Closed hat', 'Open hat', 'Low tom', 'High tom', 'Cowbell'];

  // What a motion link can listen to. frontback and wide are 0..1, side / tilt / roll -1..1.
  const SOURCES = [
    { key: 'none', name: 'Nothing' },
    { key: 'frontback', name: 'Front to back' },       // 0 in front, 1 behind: the Effects knob
    { key: 'side', name: 'Left to right' },            // -1 hard left, +1 hard right
    { key: 'wide', name: 'Distance from centre line' },// 0 straight ahead or behind, 1 at either side
    { key: 'speed', name: 'How fast it moves' },       // 1 = half a turn a second or more
    { key: 'tilt', name: 'Phone tilt' },               // the phone that moves the stem: 0 flat, +1 top edge up
    { key: 'roll', name: 'Phone roll' },               // -1 tipped left, +1 tipped right
  ];
  const TARGETS = [
    { key: 'none', name: 'Nothing' },
    { key: 'bright', name: 'Brightness' },
    { key: 'reso', name: 'Resonance' },
    { key: 'vibrato', name: 'Vibrato' },
    { key: 'detune', name: 'Detune' },
    { key: 'drive', name: 'Drive' },
    { key: 'tremolo', name: 'Tremolo' },
    { key: 'level', name: 'Level' },
  ];
  // What Pd gets as "2 ...", worked out by Motion below, in this order.
  const TARGET_ORDER = ['bright', 'reso', 'attack', 'release', 'vibrato', 'detune', 'drive', 'tremolo', 'level'];

  const PATTERNS = ['Off', 'Up', 'Down', 'Up-down', 'Random', 'As played'];
  const RATES = [{ name: '1/4', per: 1 }, { name: '1/8', per: 2 }, { name: '1/8T', per: 3 }, { name: '1/16', per: 4 }];
  const LISTEN = ['Keys', 'Pads', 'Both'];
  // The MiniLab 3's factory numbers for knobs 1-4 and fader 1 ("Learn" in the panel changes them).
  const CC_DEFAULTS = { bright: 74, reso: 71, attack: 76, release: 77, level: 82 };
  const CC_TARGETS = ['bright', 'reso', 'attack', 'release', 'level'];
  const PAD_CHANNEL = 10;             // the MiniLab's pads; any other channel is the keys
  const PAD_BASE = 36;                // pad 1 of bank A; bank B starts at 44
  const VOICES = 8;

  /* ---- settings ---- */

  function defaults() {
    return {
      inst: 0, listen: 0, octave: 0, level: 0.8,
      bright: 0.5, reso: 0.2, attack: 0.1, release: 0.3,
      mods: [['none', 'none', 0], ['none', 'none', 0], ['none', 'none', 0]],
      scaleLock: 0, arp: 0, arpRate: 3, arpOct: 1, latch: 0,
    };
  }
  // Picking an instrument takes its knob positions and links; level, octave, arpeggio and scale stay.
  function pick(st, id) {
    const def = INSTRUMENTS[id];
    if (!def) return st;
    st.inst = id;
    if (def.knobs) Object.assign(st, def.knobs);
    if (def.mods) st.mods = def.mods.map((m) => m.slice());
    if (id === DRUMS_ID && st.listen === 0) st.listen = 1;       // the kit is played from the pads
    if (id && id !== DRUMS_ID && st.listen === 1 && !st.arp) st.listen = 0;
    return st;
  }
  const SOURCE_KEYS = new Set(SOURCES.map((s) => s.key)), TARGET_KEYS = new Set(TARGETS.map((t) => t.key));
  // One value, checked; undefined if it is not acceptable.
  function clean(param, value) {
    const v = num(value);
    switch (param) {
      case 'inst': return Number.isInteger(v) && v >= 0 && v < COUNT ? v : undefined;
      case 'listen': return v === 0 || v === 1 || v === 2 ? v : undefined;
      case 'octave': return Number.isInteger(v) && v >= -3 && v <= 3 ? v : undefined;
      case 'level': return v === undefined ? undefined : clamp(v, 0, 1.5);
      case 'bright': case 'reso': case 'attack': case 'release': return v === undefined ? undefined : clamp(v, 0, 1);
      case 'scaleLock': case 'latch': return v === 0 || v === 1 ? v : undefined;
      case 'arp': return Number.isInteger(v) && v >= 0 && v < PATTERNS.length ? v : undefined;
      case 'arpRate': return Number.isInteger(v) && v >= 0 && v < RATES.length ? v : undefined;
      case 'arpOct': return v === 1 || v === 2 || v === 3 ? v : undefined;
      case 'mods': {
        if (!Array.isArray(value) || value.length !== 3) return undefined;
        return value.map((m) => {
          const a = Array.isArray(m) ? m : [];
          return [SOURCE_KEYS.has(a[0]) ? a[0] : 'none', TARGET_KEYS.has(a[1]) ? a[1] : 'none',
            clamp(num(a[2]) || 0, -1, 1)];
        });
      }
      default: return undefined;
    }
  }
  function apply(st, param, value) {
    const v = clean(param, value);
    if (v === undefined) return false;
    if (param === 'inst') pick(st, v); else st[param] = v;
    return true;
  }
  function normalise(saved) {
    const st = defaults();
    if (!saved || typeof saved !== 'object') return st;
    const inst = clean('inst', saved.inst);
    if (inst) pick(st, inst);
    for (const k of Object.keys(st)) {
      if (k === 'inst' || saved[k] === undefined) continue;
      const v = clean(k, saved[k]);
      if (v !== undefined) st[k] = v;
    }
    return st;
  }
  // Settings shared by every instrument: the key and the MIDI numbers of the knobs.
  function globalDefaults() { return { keyAuto: 1, keyRoot: 0, keyMinor: 0, cc: Object.assign({}, CC_DEFAULTS) }; }
  function cleanGlobal(param, value) {
    const v = num(value);
    if (param === 'keyAuto' || param === 'keyMinor') return v === 0 || v === 1 ? v : undefined;
    if (param === 'keyRoot') return Number.isInteger(v) && v >= 0 && v < 12 ? v : undefined;
    if (param === 'cc') {
      if (!value || typeof value !== 'object') return undefined;
      const out = {};
      for (const t of CC_TARGETS) { const c = num(value[t]); out[t] = Number.isInteger(c) && c >= 0 && c < 128 ? c : CC_DEFAULTS[t]; }
      return out;
    }
    return undefined;
  }
  function normaliseGlobal(saved) {
    const g = globalDefaults();
    for (const k of Object.keys(g)) { if (!saved || saved[k] === undefined) continue; const v = cleanGlobal(k, saved[k]); if (v !== undefined) g[k] = v; }
    return g;
  }

  /* ---- the voice's formulas ---- */

  const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const cutoffMidi = (bright) => 24 + 111 * bright;
  const ENV_SEMIS = 48, CUT_MAX = 135;
  const qOf = (reso) => 0.7 + 14 * reso * reso;
  const attackMs = (a) => 1 + 3999 * a * a * a;
  const releaseMs = (r) => 5 + 5995 * r * r * r;
  const velGain = (vel) => 0.3 + 0.7 * clamp(vel, 0, 127) / 127;
  const DETUNE_LINK = 40, VIB_SEMIS = 0.6, BEND_SEMIS = 2, TREM_HZ = 6;
  const drivePre = (d) => 1 + 15 * clamp(d, 0, 1);

  /* ---- notes: the song's key, scale lock, chord pads ---- */

  const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const MAJOR = [0, 2, 4, 5, 7, 9, 11], MINOR = [0, 2, 3, 5, 7, 8, 10];
  const keyName = (k) => (k ? NOTE_NAMES[k.root] + (k.minor ? ' minor' : ' major') : '');
  const scaleOf = (k) => (k.minor ? MINOR : MAJOR).map((d) => (d + k.root) % 12);
  // For each pitch class, how far to move it onto the scale (down first when both neighbours fit).
  function scaleMap(key) {
    if (!key) return new Array(12).fill(0);
    const sc = new Set(scaleOf(key));
    return NOTE_NAMES.map((_, pc) => {
      if (sc.has(pc)) return 0;
      for (const d of [-1, 1, -2, 2]) if (sc.has((pc + d + 12) % 12)) return d;
      return 0;
    });
  }
  // The note a key plays: octave buttons, then the scale if it is locked.
  function mapNote(st, n, key) {
    const m = n + 12 * st.octave;
    return clamp(st.scaleLock && key ? m + scaleMap(key)[((m % 12) + 12) % 12] : m, 0, 127);
  }
  // The eight pads as the key's chords: I ii iii IV V vi vii and the first again an octave up, each as
  // its root an octave below and the triad around middle C.
  const DEGREES_MAJOR = ['I', 'ii', 'iii', 'IV', 'V', 'vi', 'vii°', 'I'];
  const DEGREES_MINOR = ['i', 'ii°', 'III', 'iv', 'v', 'VI', 'VII', 'i'];
  function chord(key, pad, octave) {
    const k = key || { root: 0, minor: 0 }, sc = k.minor ? MINOR : MAJOR;
    const deg = pad % 7, up = pad === 7 ? 12 : 0;
    const at = (d) => 48 + k.root + sc[d % 7] + 12 * Math.floor(d / 7) + up + 12 * (octave || 0);
    return [at(deg) - 12, at(deg), at(deg + 2), at(deg + 4)].map((n) => clamp(n, 0, 127));
  }
  const chordTable = (key, octave) => [0, 1, 2, 3, 4, 5, 6, 7].map((p) => chord(key, p, octave));
  function chordName(key, pad) {
    const k = key || { root: 0, minor: 0 }, c = chord(k, pad, 0), root = NOTE_NAMES[c[1] % 12];
    const third = (c[2] - c[1] + 12) % 12, fifth = (c[3] - c[1] + 12) % 12;
    return { name: root + (fifth === 6 ? 'dim' : third === 3 ? 'm' : ''), degree: (k.minor ? DEGREES_MINOR : DEGREES_MAJOR)[pad] };
  }
  const padOf = (note) => (((note - PAD_BASE) % 8) + 8) % 8;
  const kindOf = (channel) => ((((channel - 1) % 16) + 16) % 16 + 1 === PAD_CHANNEL ? 'pad' : 'key');
  const listensTo = (st, kind) => st.inst > 0 && (st.listen === 2 || (st.listen === 1) === (kind === 'pad'));

  /* ---- motion shapes the sound ---- */

  // One per stem with an instrument. tick() with the stem's heard direction every motion tick (25 ms
  // on both rigs), then targets() gives what its sound is now.
  class Motion {
    constructor() { this.az = null; this.speed = 0; this.tilt = 0; this.roll = 0; this.wheel = 0; this.bend = 0; }
    tick(az, dt) {
      const a = wrap180(az);
      const v = this.az === null || dt <= 0 ? 0 : Math.abs(wrap180(a - this.az)) / dt / 180;
      this.az = a;
      const k = 1 - Math.exp(-Math.max(0, dt) / 0.15);
      this.speed += (Math.min(1, v) - this.speed) * k;
      if (this.speed < 1e-4) this.speed = 0;
    }
    source(key) {
      const rad = (this.az || 0) * Math.PI / 180;
      switch (key) {
        case 'frontback': return Math.abs(wrap180(this.az || 0)) / 180;
        case 'side': return Math.sin(rad);
        case 'wide': return Math.abs(Math.sin(rad));
        case 'speed': return this.speed;
        case 'tilt': return clamp(this.tilt, -1, 1);
        case 'roll': return clamp(this.roll, -1, 1);
        default: return 0;
      }
    }
    targets(st) {
      const t = { bright: st.bright, reso: st.reso, attack: st.attack, release: st.release, vibrato: this.wheel, detune: 0, drive: 0, tremolo: 0, level: 1 };
      for (const [src, dst, amt] of st.mods) {
        if (src === 'none' || dst === 'none' || !amt) continue;
        t[dst] += amt * this.source(src);
      }
      for (const k of ['bright', 'reso', 'vibrato', 'drive', 'tremolo']) t[k] = clamp(t[k], 0, 1);
      t.detune = clamp(t.detune, -1, 1);
      t.level = st.level * clamp(t.level, 0, 2);
      return t;
    }
  }

  /* ---- the arpeggiator, on the song's beat grid ---- */

  class Arp {
    constructor() { this.reset(); }
    reset() { this.down = new Set(); this.held = []; this.step = -1; this.last = null; }
    on(n, vel, latch) {
      if (latch && !this.down.size) { this.held = []; this.step = -1; }
      this.down.add(n);
      const h = this.held.find((x) => x.n === n);
      if (h) h.vel = vel; else this.held.push({ n, vel });
    }
    off(n, latch) {
      this.down.delete(n);
      if (!latch) this.held = this.held.filter((x) => x.n !== n);
      if (!this.held.length) this.step = -1;
    }
    unlatch() { this.held = this.held.filter((x) => this.down.has(x.n)); if (!this.held.length) this.step = -1; }
    next(pattern, octaves) {
      if (!this.held.length) return null;
      const base = pattern === 5 ? this.held.slice() : this.held.slice().sort((a, b) => a.n - b.n);
      const up = [];
      for (let o = 0; o < octaves; o++) for (const h of base) up.push({ n: Math.min(127, h.n + 12 * o), vel: h.vel });
      let seq = up;
      if (pattern === 2) seq = up.reverse();
      else if (pattern === 3 && up.length > 2) seq = up.concat(up.slice(1, -1).reverse());
      else if (pattern === 4) {
        let pickFrom = seq;
        if (this.last !== null && seq.length > 1) pickFrom = seq.filter((x) => x.n !== this.last);
        const h = pickFrom[Math.floor(Math.random() * pickFrom.length)];
        this.last = h.n;
        return h;
      }
      this.step = (this.step + 1) % seq.length;
      return seq[this.step];
    }
  }

  // Steps per beat in [from, to), on the song's own beats (seconds; carried on past either end at the
  // nearest spacing) or, without them, at a steady bpm from time 0.
  function steps(from, to, beats, bpm, per) {
    const out = [];
    const add = (t, dur) => { if (t >= from - 1e-9 && t < to) out.push({ t, dur }); };
    if (beats && beats.length > 1) {
      const n = beats.length, s0 = (beats[1] - beats[0]) / per, s1 = (beats[n - 1] - beats[n - 2]) / per;
      if (from < beats[0]) for (let t = beats[0] - Math.ceil((beats[0] - from) / s0) * s0; t < Math.min(to, beats[0] - 1e-6); t += s0) add(t, s0);
      let k = 0, hi = n - 1;
      while (k < hi) { const m = (k + hi + 1) >> 1; if (beats[m] <= from) k = m; else hi = m - 1; }
      for (; k < n - 1 && beats[k] < to; k++) { const s = (beats[k + 1] - beats[k]) / per; for (let j = 0; j < per; j++) add(beats[k] + j * s, s); }
      if (to > beats[n - 1]) for (let j = Math.max(0, Math.ceil((from - beats[n - 1]) / s1 - 1e-6)); ; j++) { const t = beats[n - 1] + j * s1; if (t >= to) break; add(t, s1); }
    } else {
      const s = 60 / clamp(bpm || 120, 20, 300) / per;
      for (let j = Math.ceil(from / s - 1e-9); j * s < to; j++) add(j * s, s);
    }
    return out;
  }
  // The steps due in the next `ahead` seconds of a timeline (the song's position, or a free clock), each
  // once; a jump (seek, another song, back to the free clock) starts again from now.
  class StepClock {
    constructor() { this.until = null; this.tag = null; }
    due(now, ahead, beats, bpm, per, tag) {
      if (this.until === null || tag !== this.tag || now < this.until - ahead - 0.25 || now > this.until + 0.25) this.until = now;
      this.tag = tag;
      const from = this.until, to = now + ahead;
      if (to <= from) return [];
      this.until = to;
      return steps(from, to, beats, bpm, per);
    }
  }

  /* ---- one stem's player: keys and pads in, notes out ----
   * sink: on(note, vel)  off(note)  play(note, vel, t, dur)  (t on the timeline of tick())
   *       drum(k, vel)   panic() */
  class Player {
    constructor(st, sink) { this.st = st; this.sink = sink; this.keys = new Map(); this.arp = new Arp(); this.clock = new StepClock(); this.sustain = false; this.pending = new Set(); }
    // A key or pad going down (vel > 0) or up. key: the song's key, or null.
    note(kind, n, vel, key) {
      const st = this.st, id = kind + n;
      if (!st.inst) return;
      if (st.inst === DRUMS_ID) { if (vel > 0) this.sink.drum(padOf(n), vel); return; }
      if (vel > 0) {
        this.release(id, true);
        const notes = kind === 'pad' ? chord(key, padOf(n), st.octave) : [mapNote(st, n, key)];
        this.keys.set(id, notes);
        for (const m of notes) { if (st.arp) this.arp.on(m, vel, st.latch); else this.sink.on(m, vel); }
      } else if (this.sustain) this.pending.add(id);
      else this.release(id);
    }
    release(id) {
      const notes = this.keys.get(id);
      if (!notes) return;
      this.keys.delete(id);
      for (const m of notes) { if (this.st.arp) this.arp.off(m, this.st.latch); else this.sink.off(m); }
    }
    pedal(down) {
      this.sustain = !!down;
      if (!down) { for (const id of this.pending) this.release(id); this.pending.clear(); }
    }
    // The arpeggio's steps due in the next `ahead` seconds. tag names the timeline (the song, or 'free').
    tick(now, ahead, beats, bpm, tag) {
      const st = this.st;
      if (!st.inst || !st.arp || st.inst === DRUMS_ID) return;
      for (const { t, dur } of this.clock.due(now, ahead, beats, bpm, RATES[st.arpRate].per, tag)) {
        const h = this.arp.next(st.arp, st.arpOct);
        if (h) this.sink.play(h.n, h.vel, t, Math.max(0.04, dur * 0.6));
      }
    }
    // Settings changed: what was sounding under the old ones stops.
    changed(param) {
      if (param === 'latch' && !this.st.latch) this.arp.unlatch();
      if (param === 'inst' || param === 'arp' || param === 'octave' || param === 'listen') this.silence();
    }
    silence() { this.keys.clear(); this.pending.clear(); this.arp.reset(); this.sink.panic(); }
  }

  // A knob, fader, the mod strip or the pedal moving. Returns what changed: { stems, param } or null.
  // learn: the target waiting to be assigned ('' = none).
  function control(cc, value, kind, g, stems, players, motions, learn) {
    if (learn && CC_TARGETS.includes(learn) && cc !== 1 && cc !== 64) { g.cc = Object.assign({}, g.cc, { [learn]: cc }); return { learned: learn }; }
    let to = Object.keys(stems).filter((s) => listensTo(stems[s], kind));
    if (!to.length) to = Object.keys(stems).filter((s) => stems[s].inst > 0);      // knobs while only the kit plays
    if (!to.length) return null;
    const x = clamp(value, 0, 127) / 127;
    if (cc === 1) { for (const s of to) motions[s].wheel = x; return { stems: to, param: 'wheel' }; }
    if (cc === 64) { for (const s of to) players[s].pedal(value >= 64); return { stems: to, param: 'pedal' }; }
    const target = CC_TARGETS.find((t) => g.cc[t] === cc);
    if (!target) return null;
    for (const s of to) stems[s][target] = target === 'level' ? x * 1.5 : x;
    return { stems: to, param: target };
  }

  // How a phone is held, from its orientation event's beta and gamma (degrees): tilt 1 = its top edge straight up,
  // 0 = flat, -1 = straight down; roll -1..1 = tipped onto its left or right side. Both are how far that edge
  // points up, so neither jumps as the phone passes upright. (The Rig app reads the same from its own sensor.)
  function attitude(beta, gamma) {
    const b = (beta || 0) * Math.PI / 180, g = (gamma || 0) * Math.PI / 180;
    return { tilt: Math.sin(b), roll: Math.cos(b) * Math.sin(g) };
  }

  // A keyboard shows several MIDI ports (the MiniLab 3 also has DIN, MCU/HUI and ALV ones): its first plain one.
  function autoDevice(names) {
    const plain = names.filter((n) => !/^MIDI(IN|OUT)\d/i.test(n) && !/\b(din|mcu|hui|alv|daw|thru|loopback)\b/i.test(n));
    return plain.find((n) => /mini ?lab/i.test(n)) || plain[0] || '';
  }

  /* ---- every stem's instrument together: what both rigs do with a setting, a key, a knob, a beat ----
   * The rig's bridge (bridge/instruments.js) and the web app (synthweb.js) each run one and give it a host:
   *   sink(stem)              { on(n, vel) off(n) play(n, vel, delay, dur) drum(k, vel) panic() }, seconds from now
   *   mode(stem)              the instrument, what it listens to, its octave or arpeggio changed (or the stem came or went)
   *   voice(stem)             another instrument: its voice
   *   tables(stem, scale, chords)   twelve offsets and 8 x 4 notes, for a host that plays MIDI notes by itself
   *   sound(stem, t)          what the sound is now (TARGET_ORDER), whenever it moved
   *   bend(stem, x)  pedal(stem, down)
   *   shown(stem)             is the stem there at all      heard(stem)   where it is heard, degrees
   *   byPhone(stem)           does a phone move it: its tilt and roll count only then
   *   songKey()               { status, key } of the song that is loaded, or null
   *   timeline()              { now, unit, beats, bpm, tag }: where the music is; unit = seconds per unit of now
   *   playsMidi               true: the host has already played a MIDI note by the time it is told here
   *   changed()  save() */
  const ARP_AHEAD = 0.12;              // seconds: each arpeggio step is handed over this early, with its delay
  class Rack {
    constructor(names, host, saved) {
      const was = saved && typeof saved === 'object' ? saved : {};
      this.names = names; this.host = host;
      this.stems = {}; this.players = {}; this.motions = {}; this.sent = {};
      this.global = normaliseGlobal(was.global);
      this.learn = ''; this.held = []; this.last = null;
      this.key = { key: null, from: 'none', status: 'none', confidence: 0 };
      this.line = { now: 0, unit: 1 }; this.sinceKey = 1;
      this.owners = new Map();         // who holds which of the panel's keys down
      for (const s of names) {
        this.stems[s] = normalise((was.stems || {})[s]);
        this.motions[s] = new Motion();
        const out = host.sink(s);
        this.players[s] = new Player(this.stems[s], Object.assign({}, out, {
          play: (n, vel, t, dur) => out.play(n, vel, Math.max(0, (t - this.line.now) * this.line.unit), dur * this.line.unit),
        }));
        this.sent[s] = { sound: '', tables: '', now: null };
      }
    }
    saved() { return { stems: this.stems, global: this.global }; }
    status() { return { stems: this.stems, global: this.global, learn: this.learn, key: this.key }; }
    // What each playing instrument's sound is at this moment, in TARGET_ORDER: the pages draw it.
    now() { const out = {}; for (const s of this.live()) if (this.sent[s].now) out[s] = this.sent[s].now; return out; }
    // A stem that has been removed from the window plays nothing, whatever its settings say.
    on(s) { return !!this.stems[s] && this.stems[s].inst > 0 && !!this.host.shown(s); }
    live() { return this.names.filter((s) => this.on(s)); }
    playing() { const out = {}; for (const s of this.live()) out[s] = this.stems[s]; return out; }

    sendTables(s, force) {
      if (!this.on(s)) return;
      const st = this.stems[s], k = this.key.key;
      const scale = st.scaleLock && k ? scaleMap(k) : new Array(12).fill(0), chords = chordTable(k, st.octave).flat();
      const sig = scale.join() + '/' + chords.join();
      if (!force && this.sent[s].tables === sig) return;
      this.sent[s].tables = sig;
      this.host.tables(s, scale, chords);
    }
    sendSound(s) {
      const t = this.motions[s].targets(this.stems[s]), now = TARGET_ORDER.map((k) => Math.round(t[k] * 1000) / 1000), sig = now.join();
      if (this.sent[s].sound === sig) return;
      this.sent[s] = Object.assign(this.sent[s], { sound: sig, now });
      this.host.sound(s, t, now);
      this.host.changed();
    }
    // All of one stem's instrument, as if for the first time.
    push(s) {
      this.sent[s] = { sound: '', tables: '', now: null };
      if (this.on(s)) { this.host.voice(s); this.sendTables(s, true); this.sendSound(s); this.host.bend(s, this.motions[s].bend); }
      this.host.mode(s);               // last: it starts the instrument (or stops it)
    }
    pushAll() { for (const s of this.names) { this.players[s].silence(); this.push(s); } this.updateKey(); }
    shownChanged(s) { if (this.stems[s]) { this.players[s].silence(); this.push(s); this.updateKey(); this.host.changed(); } }
    silence() { for (const s of this.names) this.players[s].silence(); this.held = []; this.host.changed(); }

    /* settings */
    set(s, param, value) {
      const st = this.stems[s];
      if (!st || !apply(st, param, value)) return;
      this.players[s].changed(param);  // what was sounding under the old setting stops
      if (param === 'inst') this.push(s);
      else if (param === 'listen' || param === 'arp') this.host.mode(s);
      else if (param === 'octave') { this.host.mode(s); this.sendTables(s); }
      else if (param === 'scaleLock') this.sendTables(s);
      this.updateKey();
      this.host.save(); this.host.changed();
    }
    setGlobal(param, value) {
      const v = cleanGlobal(param, value);
      if (v === undefined) return;
      this.global[param] = v;
      this.updateKey();
      this.host.save(); this.host.changed();
    }
    // The key in force: the one set by hand, or the loaded song's. null while there is none to be had.
    updateKey() {
      const g = this.global;
      let k;
      if (!g.keyAuto) k = { key: { root: g.keyRoot, minor: g.keyMinor }, from: 'set', status: 'ready', confidence: 1 };
      else {
        const e = this.live().length ? this.host.songKey() : null;
        k = e && e.key ? { key: { root: e.key.root, minor: e.key.minor }, from: 'song', status: 'ready', confidence: Math.round(e.key.confidence * 100) / 100 }
          : { key: null, from: 'none', status: e ? e.status : 'none', confidence: 0 };
      }
      if (JSON.stringify(k) === JSON.stringify(this.key)) return;
      const moved = keyName(k.key) !== keyName(this.key.key);
      this.key = k;
      if (moved) for (const s of this.names) this.sendTables(s);
      this.host.changed();
    }

    /* the panel's keys and pads: { stem, kind, note, vel }. owner: whoever holds them, let go with release(owner) */
    note(m, owner) {
      const s = m.stem, kind = m.kind === 'pad' ? 'pad' : 'key', n = Math.round(Number(m.note)), vel = clamp(Math.round(Number(m.vel)) || 0, 0, 127);
      if (!this.on(s) || !(n >= 0 && n <= 127)) return;
      this.players[s].note(kind, n, vel, this.key.key);
      if (!owner) return;
      let keys = this.owners.get(owner);
      if (!keys) this.owners.set(owner, keys = new Map());
      if (vel > 0) keys.set(s + kind + n, m); else keys.delete(s + kind + n);
    }
    release(owner) {
      const keys = this.owners.get(owner);
      if (!keys) return;
      this.owners.delete(owner);
      for (const m of keys.values()) this.note(Object.assign({}, m, { vel: 0 }), null);
    }
    // A page's message, the same on both rigs. false: not one of these (which MIDI device is the host's business).
    handle(m, owner) {
      if (typeof m.stem === 'string' && m.param) this.set(m.stem, m.param, m.value);
      else if (m.global) this.setGlobal(m.global, m.value);
      else if (m.note !== undefined) this.note(m, owner);
      else if (typeof m.learn === 'string') { this.learn = CC_TARGETS.includes(m.learn) ? m.learn : ''; this.host.changed(); }
      else if (m.off) this.silence();
      else return false;
      return true;
    }

    /* the MIDI keyboard, channels 1-16 */
    midiNote(channel, n, vel) {
      const kind = kindOf(channel), id = kind + n, live = this.playing();
      this.held = this.held.filter((x) => x !== id);
      if (vel > 0) { this.held.push(id); this.last = { kind, note: n, value: vel }; }
      for (const s of Object.keys(live)) {
        if (!listensTo(live[s], kind) || (this.host.playsMidi && !(live[s].arp && live[s].inst !== DRUMS_ID))) continue;
        this.players[s].note(kind, n, vel, this.key.key);
      }
      this.host.changed();
    }
    midiControl(channel, cc, value) {
      this.last = { kind: 'cc', note: cc, value };
      const r = control(cc, value, kindOf(channel), this.global, this.playing(), this.players, this.motions, this.learn);
      if (r && r.learned) { this.learn = ''; this.host.save(); }
      else if (r && r.param === 'pedal') for (const s of r.stems) this.host.pedal(s, value >= 64);
      else if (r && r.param !== 'wheel') this.host.save();
      this.host.changed();
    }
    midiBend(channel, x) {             // -1..1
      if (kindOf(channel) === 'pad') return;
      for (const s of this.live()) if (this.motions[s].bend !== x) { this.motions[s].bend = x; this.host.bend(s, x); }
    }
    // A phone's tilt and roll (-1..1) for the stem(s) it moves; 'all' for every one.
    tilt(m) {
      const t = clamp(num(m.tilt) || 0, -1, 1), r = clamp(num(m.roll) || 0, -1, 1);
      for (const s of this.names) if (m.stem === 'all' || m.stem === s || (Array.isArray(m.stem) && m.stem.includes(s))) { this.motions[s].tilt = t; this.motions[s].roll = r; }
    }

    // Every motion tick (25 ms), after the stems have moved.
    tick(dt) {
      const live = this.live();
      if (!live.length) return;
      if ((this.sinceKey += dt) >= 0.5) { this.sinceKey = 0; this.updateKey(); }
      for (const s of live) {
        if (!this.host.byPhone(s)) this.motions[s].tilt = this.motions[s].roll = 0;
        this.motions[s].tick(this.host.heard(s), dt);
        this.sendSound(s);
      }
      if (!live.some((s) => this.stems[s].arp && this.stems[s].inst !== DRUMS_ID)) return;
      const l = this.line = this.host.timeline();
      for (const s of live) this.players[s].tick(l.now, ARP_AHEAD / l.unit, l.beats, l.bpm, l.tag);
    }
  }

  const api = {
    INSTRUMENTS, COUNT, DRUMS, DRUMS_ID, VOICE_FIELDS, SOURCES, TARGETS, TARGET_ORDER, PATTERNS, RATES, LISTEN, CC_DEFAULTS, CC_TARGETS,
    PAD_CHANNEL, PAD_BASE, VOICES, NOTE_NAMES, ENV_SEMIS, CUT_MAX, DETUNE_LINK, VIB_SEMIS, BEND_SEMIS, TREM_HZ,
    defaults, pick, clean, apply, normalise, globalDefaults, cleanGlobal, normaliseGlobal,
    mtof, cutoffMidi, qOf, attackMs, releaseMs, velGain, drivePre,
    keyName, scaleMap, mapNote, chord, chordTable, chordName, padOf, kindOf, listensTo,
    Motion, Arp, steps, StepClock, Player, control, attitude, autoDevice, Rack, wrap180,
  };
  if (typeof window !== 'undefined') window.SSSynth = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
