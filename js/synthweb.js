// The Instruments' sound in the web app: the same voices and drum kit Pd plays on the rig
// (pd/spatial/generate_synth.py), built with Web Audio, plus the browser's MIDI keyboard (Web MIDI) and the
// loaded song's key. What is played, and what the stem's motion makes of it, is synth.js (Rack), the same on
// both rigs; motion.js ticks it after the stems have moved.
//
//   const inst = SSSynthWeb.create({ engine, motion, shown(stem), byPhone(stem), saved, save(saved), changed() });
//   inst.handle(msg, owner)      the panel's messages (synthui.js), as the rig's bridge takes them
//   inst.tick(dt)  inst.status()  inst.now()  inst.midiStatus()  inst.tilt({ stem, tilt, roll })
//   inst.shownChanged(stem)      an input stem was added or removed
//   inst.sounding(stem)          is its instrument making a sound (the meters and the FFT motions ask)
(function () {
  'use strict';
  const S = window.SSSynth;
  const SPAN = 8;                      // the drive curve covers +-8, where tanh is 1 to seven digits
  const GLIDE_TAU = 0.012;             // knobs and motion links settle like Pd's 30 ms ramps
  const FULL = 1.179;                  // the browser's saw and square are scaled down so that their overshoot fits in +-1; Pd's are not
  const dB = (q) => 20 * Math.log10(q);

  // tanh over +-SPAN, one for the page.
  let curve = null;
  function driveCurve() {
    if (!curve) { curve = new Float32Array(8193); for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(SPAN * (i / 4096 - 1)); }
    return curve;
  }

  /* ---- the drum kit: each drum worked out once, with Pd's own filters, and played at its velocity ---- */
  // Pd's hip~ and bp~, so the noises have the same colour on both rigs.
  function hip(x, sr, f) {
    const c = Math.max(0, Math.min(1, 1 - f * 2 * Math.PI / sr)), norm = 0.5 * (1 + c), y = new Float32Array(x.length);
    let last = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i] + c * last; y[i] = norm * (v - last); last = v; }
    return y;
  }
  function bp(x, sr, f, q) {
    const w = f * 2 * Math.PI / sr, oneMinusR = Math.min(1, w / Math.max(q, 0.001)), r = 1 - oneMinusR;
    const c1 = 2 * Math.cos(w) * r, c2 = -r * r, gain = 2 * oneMinusR * (oneMinusR + r * w), y = new Float32Array(x.length);
    let a = 0, b = 0;
    for (let i = 0; i < x.length; i++) { const v = x[i] + c1 * a + c2 * b; y[i] = gain * v; b = a; a = v; }
    return y;
  }
  // A line through [seconds, value] points, squared (a drum dies away fast, then slowly).
  function envelope(points) {
    return (t) => {
      let v = 0;
      for (let i = 1; i < points.length; i++) {
        const [t0, v0] = points[i - 1], [t1, v1] = points[i];
        if (t < t1) { v = t <= t0 ? v0 : v0 + (v1 - v0) * (t - t0) / (t1 - t0); return v * v; }
      }
      return 0;
    };
  }
  function renderDrums(sr) {
    const noise = (n) => { const x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = Math.random() * 2 - 1; return x; };
    const shaped = (x, env, level) => { for (let i = 0; i < x.length; i++) x[i] *= env(i / sr) * level; return x; };
    const len = (ms) => Math.ceil(sr * ms / 1000);
    const pitched = (hi, lo, fall, ring, level) => {
      const x = new Float32Array(len(ring + 2)), env = envelope([[0, 0], [0.001, 1], [0.001 + ring / 1000, 0]]);
      let ph = 0;
      for (let i = 0; i < x.length; i++) { const t = i / sr * 1000; x[i] = Math.cos(ph) * env(i / sr) * level; ph += 2 * Math.PI * S.mtof(hi + (lo - hi) * Math.min(1, t / fall)) / sr; }
      return x;
    };
    const ring = (ms) => envelope([[0, 0], [0.0005, 1], [0.0005 + ms / 1000, 0]]);
    const snare = shaped(hip(noise(len(182)), sr, 1000), ring(180), 0.9);
    const body = ring(90);
    for (let i = 0; i < snare.length; i++) snare[i] += 0.45 * Math.cos(2 * Math.PI * 190 * i / sr) * body(i / sr);
    const clap = shaped(bp(noise(len(165)), sr, 1500, 2),
      envelope([[0, 0], [0.0005, 1], [0.0085, 0], [0.011, 0], [0.0115, 1], [0.0195, 0], [0.022, 0], [0.0225, 1], [0.1625, 0]]), 1.6);
    const tones = new Float32Array(len(145));
    for (let i = 0; i < tones.length; i++) tones[i] = Math.max(-0.3, Math.min(0.3, Math.cos(2 * Math.PI * 540 * i / sr) + Math.cos(2 * Math.PI * 800 * i / sr)));
    return [
      pitched(50, 28, 60, 350, 1.0), snare, clap,
      shaped(hip(noise(len(48)), sr, 7000), ring(45), 0.55), shaped(hip(noise(len(355)), sr, 7000), ring(350), 0.5),
      pitched(55, 45, 120, 300, 0.8), pitched(62, 52, 100, 250, 0.8), shaped(bp(tones, sr, 800, 1), ring(140), 0.9),
    ];
  }

  /* ---- one stem's instrument ---- */
  class Unit {
    constructor(ctx, dest) {
      this.ctx = ctx;
      const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
      const constant = (v) => { const n = ctx.createConstantSource(); n.offset.value = v; n.start(); return n; };
      // What every voice follows: the low-pass (cents above MIDI note 0; its Q in dB), the pitch strip and
      // vibrato, and the square's detune. The same things Pd sends its voices as signals.
      this.cut = constant(0); this.q = constant(0);
      this.pm = g(1); this.bendCents = constant(0); this.bendCents.connect(this.pm);
      this.vib = ctx.createOscillator(); this.vibDepth = g(0); this.vib.connect(this.vibDepth); this.vibDepth.connect(this.pm); this.vib.start();
      this.det = constant(0);
      const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate), d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = ctx.createBufferSource(); this.noise.buffer = noise; this.noise.loop = true; this.noise.start();
      // voices -> the instrument's gain -> drive -> tremolo -> level -> the stem
      this.bus = g(0.5); this.pre = g(1 / SPAN); this.shape = ctx.createWaveShaper(); this.shape.curve = driveCurve(); this.post = g(1);
      this.trem = g(1); this.tremLfo = ctx.createOscillator(); this.tremLfo.frequency.value = S.TREM_HZ; this.tremDepth = g(0);
      this.tremLfo.connect(this.tremDepth); this.tremDepth.connect(this.trem.gain); this.tremLfo.start();
      this.level = g(0);
      this.bus.connect(this.pre); this.pre.connect(this.shape); this.shape.connect(this.post); this.post.connect(this.trem); this.trem.connect(this.level); this.level.connect(dest);
      // the kit has one low-pass for all its drums
      this.kit = ctx.createBiquadFilter(); this.kit.type = 'lowpass'; this.kit.frequency.value = S.mtof(0); this.kit.Q.value = 0;
      this.cut.connect(this.kit.detune); this.q.connect(this.kit.Q); this.kit.connect(this.bus);
      this.drums = null; this.hits = {};
      this.voice = null; this.voices = []; this.pitch = 60;
      this.attack = 0.001; this.release = 0.1;
    }
    setVoice(v) {
      this.voice = v;
      const t = this.ctx.currentTime;
      this.bus.gain.setTargetAtTime(v.gain, t, GLIDE_TAU);
      this.vib.frequency.setValueAtTime(v.vibRate, t);
    }
    set(t) {
      const now = this.ctx.currentTime, to = (p, v) => p.setTargetAtTime(v, now, GLIDE_TAU);
      to(this.cut.offset, 100 * S.cutoffMidi(t.bright));
      to(this.q.offset, dB(S.qOf(t.reso)));
      this.attack = S.attackMs(t.attack) / 1000; this.release = S.releaseMs(t.release) / 1000;
      to(this.vibDepth.gain, 100 * S.VIB_SEMIS * t.vibrato);
      to(this.det.offset, (this.voice ? this.voice.detune : 0) + S.DETUNE_LINK * t.detune);
      const p = S.drivePre(t.drive);
      to(this.pre.gain, p / SPAN); to(this.post.gain, 1 / Math.sqrt(p));
      to(this.trem.gain, 1 - t.tremolo / 2); to(this.tremDepth.gain, -t.tremolo / 2);
      to(this.level.gain, t.level);
    }
    setBend(x) { this.bendCents.offset.setTargetAtTime(100 * S.BEND_SEMIS * x, this.ctx.currentTime, 0.004); }

    on(n, vel, when) {
      const ctx = this.ctx, v = this.voice, t = Math.max(when === undefined ? 0 : when, ctx.currentTime);
      if (!v) return null;
      // Eight at once, as on the rig: the next one takes the voice of the one let go longest ago, or the oldest.
      const ringing = this.voices.filter((x) => !x.cut);
      if (ringing.length >= S.VOICES) this._cut(ringing.filter((x) => x.off !== null).sort((a, b) => a.off - b.off)[0] || ringing[0], t);
      const x = { n, start: t, off: null, cut: false, nodes: [], links: [], peak: S.velGain(vel), sus: v.aS };
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = S.mtof(0); filter.Q.value = 0;
      const amp = ctx.createGain(); amp.gain.value = 0;
      const link = (from, to) => { from.connect(to); x.links.push([from, to]); };
      link(this.cut, filter.detune); link(this.q, filter.Q);
      const env = ctx.createConstantSource();
      env.connect(filter.detune);
      const from = v.glide > 0 ? this.pitch : n;
      const osc = (type, level, octave, detuned) => {
        if (!level) return;
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = type; g.gain.value = level;
        o.frequency.setValueAtTime(S.mtof(from + octave), t);
        if (from !== n) o.frequency.exponentialRampToValueAtTime(S.mtof(n + octave), t + v.glide / 1000);
        link(this.pm, o.detune);
        if (detuned) link(this.det, o.detune);
        o.connect(g); g.connect(filter); o.start(t); x.nodes.push(o);
      };
      osc('sawtooth', v.saw * FULL, 0, false); osc('square', v.square * FULL, 0, true); osc('sine', v.sub, -12, false);
      if (v.noise) { const g = ctx.createGain(); g.gain.value = v.noise; link(this.noise, g); g.connect(filter); }
      this.pitch = n;
      // Straight lines, as Pd's vline~ draws them: up to the velocity, down to the sustain. The low-pass
      // follows its own, in semitones, on top of the note it is tracking.
      const a = x.a = this.attack, d = x.d = v.aD / 1000;
      amp.gain.setValueAtTime(0, t); amp.gain.linearRampToValueAtTime(x.peak, t + a); amp.gain.linearRampToValueAtTime(x.peak * v.aS, t + a + d);
      const track = 100 * v.keytrack * (n - 60), depth = 100 * S.ENV_SEMIS * v.envAmt;
      Object.assign(x, { amp, env, filter, track, depth, fA: v.fA / 1000, fD: v.fD / 1000, fS: v.fS, fR: v.fR / 1000 });
      env.offset.setValueAtTime(track, t); env.offset.linearRampToValueAtTime(track + depth, t + x.fA); env.offset.linearRampToValueAtTime(track + depth * x.fS, t + x.fA + x.fD);
      env.start(t); x.nodes.push(env);
      filter.connect(amp); amp.connect(this.bus);
      this.voices.push(x);
      env.onended = () => this._drop(x);
      return x;
    }
    // Where a rise, fall and hold is at time t after it started.
    static at(t, a, d, top, hold) { return t <= 0 ? 0 : t < a ? top * t / a : t < a + d ? top + (hold - top) * (t - a) / d : hold; }
    // From wherever a rise or fall has got to at t, down to `rest`. The line it is on is drawn only as far as t
    // (an arpeggio's note is ended before it has begun, so the line must still be there to be played).
    static turn(param, e, a, d, value, t, rest, seconds) {
      param.cancelScheduledValues(t);
      if (e > 0 && e < a + d) param.linearRampToValueAtTime(value, t); else param.setValueAtTime(value, t);
      param.linearRampToValueAtTime(rest, t + seconds);
    }
    _end(x, t, seconds) {
      const e = t - x.start;
      Unit.turn(x.amp.gain, e, x.a, x.d, x.peak * Unit.at(e, x.a, x.d, 1, x.sus), t, 0, seconds);
      Unit.turn(x.env.offset, e, x.fA, x.fD, x.track + x.depth * Unit.at(e, x.fA, x.fD, 1, x.fS), t, x.track, Math.max(0.001, x.fR));
      for (const n of x.nodes) { try { n.stop(t + seconds + 0.02); } catch (e2) { /* already over */ } }
    }
    off(x, when) {
      if (!x || x.off !== null) return;
      const t = Math.max(when === undefined ? 0 : when, this.ctx.currentTime, x.start);
      x.off = t;
      this._end(x, t, this.release);
    }
    _cut(x, t) { x.cut = true; if (x.off === null) x.off = t; x.start = Math.min(x.start, t); this._end(x, t, 0.005); }
    _drop(x) {
      const i = this.voices.indexOf(x);
      if (i >= 0) this.voices.splice(i, 1);
      for (const [from, to] of x.links) { try { from.disconnect(to); } catch (e) { /* gone */ } }
      x.filter.disconnect(); x.amp.disconnect(); x.env.disconnect();
    }
    drum(k, vel) {
      const ctx = this.ctx, t = ctx.currentTime;
      if (!this.drums) this.drums = renderDrums(ctx.sampleRate).map((x) => { const b = ctx.createBuffer(1, x.length, ctx.sampleRate); b.copyToChannel(x, 0); return b; });
      if (!this.drums[k]) return;
      const was = this.hits[k];          // a drum hit again stops ringing from before, as its envelope does in Pd
      if (was) { was.g.gain.setTargetAtTime(0, t, 0.001); try { was.src.stop(t + 0.01); } catch (e) { /* over */ } }
      const src = ctx.createBufferSource(), g = ctx.createGain(), v = S.velGain(vel);
      src.buffer = this.drums[k]; g.gain.value = v * v;
      src.connect(g); g.connect(this.kit); src.start(t);
      const hit = this.hits[k] = { src, g, until: t + this.drums[k].duration };
      src.onended = () => { g.disconnect(); if (this.hits[k] === hit) delete this.hits[k]; };
    }
    // Everything off: what is playing is let go, what was still to come is not played.
    silence() {
      const t = this.ctx.currentTime;
      for (const x of this.voices.slice()) {
        if (x.start > t) { x.off = t; for (const n of x.nodes) { try { n.stop(); } catch (e) { /* not started */ } } this._drop(x); }
        else if (x.off === null || x.off > t) { x.off = t; this._end(x, t, Math.min(this.release, 0.2)); }
      }
    }
    sounding() { const t = this.ctx.currentTime; return this.voices.some((x) => x.start <= t) || Object.keys(this.hits).length > 0; }
  }

  function create(o) {
    const engine = o.engine, inputs = engine.stems.filter((s) => /^input\d/.test(s));
    const units = {}, held = {};
    // The stem's instrument, built the first time it is wanted and there is sound to play it with.
    const unit = (s) => {
      if (!units[s] && engine.ctx && engine.nodes[s]) {
        const u = units[s] = new Unit(engine.ctx, engine.nodes[s].input);
        held[s] = new Map();
        if (rack.on(s)) { u.setVoice(S.INSTRUMENTS[rack.stems[s].inst].voice); u.set(rack.motions[s].targets(rack.stems[s])); u.setBend(rack.motions[s].bend); }
      }
      return units[s];
    };
    const rack = new S.Rack(inputs, {
      sink: (s) => ({
        on: (n, vel) => { const u = unit(s); if (!u) return; u.off(held[s].get(n)); held[s].set(n, u.on(n, vel)); },
        off: (n) => { const u = units[s]; if (!u) return; u.off(held[s].get(n)); held[s].delete(n); },
        play: (n, vel, delay, dur) => { const u = unit(s); if (!u) return; const t = lineAt + delay; u.off(u.on(n, vel, t), t + dur); },
        drum: (k, vel) => { const u = unit(s); if (u) u.drum(k, vel); },
        panic: () => { const u = units[s]; if (u) { u.silence(); held[s].clear(); } },
      }),
      mode: () => {},
      voice: (s) => { const u = unit(s); if (u) u.setVoice(S.INSTRUMENTS[rack.stems[s].inst].voice); },
      tables: () => {},                // the notes are worked out here as they are played
      sound: (s, t) => { const u = unit(s); if (u) u.set(t); },
      bend: (s, x) => { const u = unit(s); if (u) u.setBend(x); },
      pedal: () => {},
      shown: o.shown, byPhone: o.byPhone, changed: o.changed,
      heard: (s) => engine.azimuth[s],
      save: () => o.save(Object.assign(rack.saved(), { midi: want })),
      songKey, timeline,
      playsMidi: false,
    }, o.saved);

    // The audio clock at a moment of performance.now(). ctx.currentTime goes up in jumps, a sound-card buffer at
    // a time (10 to 20 ms), and a note timed from it would be that much early or late. The jumps keep to a
    // straight line; its leading edge is followed here, a hair slower so that the two clocks may drift apart.
    let lead = null, lineAt = 0;       // lineAt: the audio clock at timeline()'s `now`
    function audioAt(ms) {
      const off = engine.ctx.currentTime - performance.now() / 1000;
      lead = lead === null || Math.abs(off - lead) > 0.1 ? off : Math.max(off, lead - 1e-5);
      return ms / 1000 + lead;
    }

    // The arpeggio keeps to the playing song's beats, else to Perform's beat clock (live separation, the
    // tapped tempo, or the last one there was) - as the rig's bridge does.
    function timeline() {
      const song = engine.song;
      if (engine.playing && song) {
        const e = engine.beatsOf(), b = e && e.status === 'ready' && e.data.song;
        if (b && b.beats && b.beats.length > 1) { lineAt = engine.ctx.currentTime; return { now: engine.offset + engine.ctx.currentTime - engine.startedAt, unit: 1, beats: b.beats, bpm: b.bpm, tag: song.name }; }
      }
      const c = o.motion.performer.clock;                             // moved on by this tick, which began at lastAt
      if (engine.ctx) lineAt = audioAt(o.motion.lastAt);
      return { now: c.T, unit: 60 / c.bpm, beats: null, bpm: 60, tag: 'clock' };
    }

    /* the loaded song's key, worked out a slice at a time so that the page stays smooth */
    const DRUMS = new Set(['drums', 'kick', 'snare', 'toms', 'hihat', 'ride', 'crash']);
    function songKey() {
      const song = engine.song;
      if (!song || (engine.sep && !engine.playing)) return null;      // the separated sound is what is heard, not this song
      if (!song.key) { song.key = { status: 'analysing', key: null }; findKey(song, song.key); }
      return song.key;
    }
    async function findKey(song, entry) {
      try {
        const bufs = engine.stems.filter((s) => song.buffers[s] && !DRUMS.has(s)).map((s) => song.buffers[s]);
        if (!bufs.length) throw new Error('no stems with notes');
        const rate = bufs[0].sampleRate, n = Math.max(...bufs.map((b) => b.length)), CH = 1 << 16;
        const chroma = new window.SSKeys.Chroma(rate), mono = new Float32Array(CH);
        for (let off = 0; off < n; off += CH) {
          const m = Math.min(CH, n - off);
          mono.fill(0);
          for (const b of bufs) for (let c = 0; c < Math.min(2, b.numberOfChannels); c++) {
            const d = b.getChannelData(c), k = b.numberOfChannels > 1 ? 0.5 : 1;
            for (let i = 0, top = Math.min(m, d.length - off); i < top; i++) mono[i] += d[off + i] * k;
          }
          chroma.push(mono.subarray(0, m));
          await new Promise((r) => setTimeout(r, 0));
          if (engine.song !== song) { song.key = null; return; }
        }
        entry.key = window.SSKeys.keyOf(chroma.sum); entry.status = 'ready';
      } catch (err) { entry.status = 'error'; entry.message = err.message; }
      rack.updateKey(); o.changed();
    }

    // The page's sound starts with the first thing played on it. (The browser allows none until the page has been
    // clicked once; ensure() makes the stems' inputs at once, so the key that woke it is heard too.)
    function wake() {
      if (engine.ctx && engine.ctx.state === 'running') return;
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      engine.ensure().catch(() => {});
    }

    /* ---- the browser's MIDI ---- */
    let want = o.saved && typeof o.saved.midi === 'string' && o.saved.midi ? o.saved.midi : 'auto';
    const midi = { access: null, names: [], open: '', error: '', loading: false, input: null, state: navigator.requestMIDIAccess ? 'ask' : 'none' };
    function openMidi() {
      const inputs_ = midi.access ? [...midi.access.inputs.values()].filter((i) => i.state !== 'disconnected') : [];
      midi.names = inputs_.map((i) => i.name || 'MIDI input');
      const name = want === 'auto' ? S.autoDevice(midi.names) : want === 'none' ? '' : want;
      const input = inputs_[midi.names.indexOf(name)] || null;
      if (midi.input && midi.input !== input) { midi.input.onmidimessage = null; rack.silence(); }
      midi.input = input; midi.open = input ? name : '';
      midi.error = !input && want !== 'auto' && want !== 'none' && midi.access ? want + ' is not plugged in' : '';
      if (input) input.onmidimessage = (ev) => message(ev.data);
      o.changed();
    }
    function message(d) {
      const kind = d[0] & 0xF0, channel = (d[0] & 0x0F) + 1;
      if (kind === 0x90 && d[2] > 0) wake();
      if (kind === 0x90 || kind === 0x80) rack.midiNote(channel, d[1], kind === 0x90 ? d[2] : 0);
      else if (kind === 0xB0) rack.midiControl(channel, d[1], d[2]);
      else if (kind === 0xE0) rack.midiBend(channel, Math.max(-1, Math.min(1, ((d[2] << 7 | d[1]) - 8192) / 8191)));
    }
    // Asking makes the browser ask: only when somebody pressed the button, or it has been allowed before.
    async function connectMidi() {
      if (!navigator.requestMIDIAccess) return;
      if (midi.access) { openMidi(); return; }
      midi.loading = true; midi.error = ''; o.changed();
      try {
        midi.access = await navigator.requestMIDIAccess({ sysex: false });
        midi.access.onstatechange = openMidi;                       // plugged in or out
        midi.state = 'on';
      } catch (err) { midi.state = 'ask'; midi.error = 'The browser was not allowed to use MIDI devices. Allow them for this page in the address bar, then press Connect again.'; }
      midi.loading = false;
      if (midi.access) openMidi(); else o.changed();
    }
    if (navigator.requestMIDIAccess && navigator.permissions) {
      navigator.permissions.query({ name: 'midi' }).then((p) => { if (p.state === 'granted') connectMidi(); }).catch(() => {});
    }

    return {
      handle(m, owner) {
        if (m.note !== undefined && m.vel > 0) wake();
        if (rack.handle(m, owner)) return;
        if (typeof m.midi === 'string') { want = m.midi || 'auto'; openMidi(); o.save(Object.assign(rack.saved(), { midi: want })); }
        else if (m.refresh) connectMidi();
      },
      tick: (dt) => rack.tick(dt), tilt: (m) => rack.tilt(m), release: (owner) => rack.release(owner),
      shownChanged: (s) => rack.shownChanged(s), status: () => rack.status(), now: () => rack.now(),
      on: (s) => rack.on(s), stems: rack.stems,
      sounding: (s) => !!units[s] && units[s].sounding(),
      usesTilt: (s) => rack.on(s) && rack.stems[s].mods.some((m) => (m[0] === 'tilt' || m[0] === 'roll') && m[1] !== 'none' && m[2] !== 0),
      midiStatus: () => ({ devices: midi.names, want, open: midi.open, loading: midi.loading, error: midi.error, last: rack.last, held: rack.held, state: midi.state }),
      message, units,
    };
  }

  window.SSSynthWeb = { create, Unit, renderDrums };
})();
