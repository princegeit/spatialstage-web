// Perform: whole-stage scenes and effect pads, timed to the beat, on top of every stem's own motion.
// One file for both rigs, the way events.js is: the web app's motion.js runs it, and so does the Pd
// rig's bridge (server.js), which sends the result to the patch's event layer (140+i) and distance
// stage (120+i). Change a scene or a pad here and both rigs change together.
//
//   scene     what the stems do together. "mine" leaves each stem to its own motion and placing. "upmix" puts
//             each stem where the stereo mix has it, opened out around the room: tick()'s mix(stem) says where
//             that is (mixAt, from the stem's Follow curve or Live separate's measuring).
//   amount    1 = the scene as designed; towards 0 everything is drawn to the front.
//   speed     -2..2: a quarter, half, normal, double, four times. Scenes, pads, and Circle / Sine motions.
//   room      0..1: how much of a hall is added (the rig's address 260, the web app's engine.setRoom).
//   pads      "all:..." for everything, "drums:..." and so on for one group; on as long as their name is in `on`.
//   pins      a stem held at a direction (dragged there while a scene runs), until the next scene.
//   glide()   go from where everything is heard now to the new setup in so many seconds.
//   ARM       the stems' own switch decides: Perform moves only armed stems. One unarmed while Perform has it
//             elsewhere glides back to where its own motion has it; one armed again glides into the show.
//
// Everything moves along the shorter way round, and nothing jumps unless jumping is the effect.
(function () {
  'use strict';

  const GROUPS = ['drums', 'bass', 'vocals', 'other'];
  const GROUP_OF = { drums: 'drums', kick: 'drums', snare: 'drums', toms: 'drums', hihat: 'drums', ride: 'drums', crash: 'drums', bass: 'bass', vocals: 'vocals' };
  const groupOf = (stem) => GROUP_OF[stem] || 'other';      // other, guitar, piano and the live inputs
  // Stems of one group stay a little apart: the kit as a kit, the rest side by side.
  const BESIDE = { snare: -12, toms: 20, hihat: -32, ride: 32, crash: 45, guitar: -38, piano: 38, input1: -18, input2: 18, input3: -58, input4: 58 };

  const SCENES = ['mine', 'front', 'waves', 'voice', 'around', 'beat', 'space', 'chase', 'upmix'];
  const ALL_PADS = ['spin', 'scatter', 'wide', 'build'];
  const GROUP_PADS = ['spin', 'sway', 'cross', 'jump'];
  const PADS = [...ALL_PADS.map((p) => 'all:' + p), ...GROUPS.flatMap((g) => GROUP_PADS.map((p) => g + ':' + p))];
  // What each does, for the buttons' tooltips on both pages.
  const ABOUT = {
    mine: 'Every stem does its own motion, as set on its card',
    front: 'The whole mix in front of you, like ordinary stereo',
    waves: 'The stems drift from side to side, each at its own time',
    voice: 'The voice alone in front, the band behind you',
    around: 'The band around you, turning slowly, with the voice in front',
    beat: 'The stems step from corner to corner on the beat',
    space: 'Far away and wide, circling both ways, with a hall around it',
    chase: 'The stems run around you, one after the other',
    upmix: 'Every stem where the stereo mix has it, opened out around you: the left of the mix comes from your left and behind, the right from the right; what sits in the middle spreads across the front, voice, bass and kick centred. Amount = how far round',
    'all:spin': 'Turns everything: once around in 8 beats',
    'all:scatter': 'Throws every stem somewhere else on each beat',
    'all:wide': 'Opens everything out to the sides',
    'all:build': 'A build-up: far and dull, then closer and faster for 16 beats. Let go for the drop',
    spin: 'Once around in 4 beats',
    sway: 'Left and right of its place, over 4 beats',
    cross: 'From one side to the other on each beat',
    jump: 'Somewhere else on each beat',
  };
  const SPEEDS = [-2, -1, 0, 1, 2];
  const SCENE_ROOM = { space: 0.45 };

  const DEG = Math.PI / 180;
  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (x) => { const v = clamp(x, 0, 1); return v * v * (3 - 2 * v); };
  // Drawn to the front: amount 1 leaves the direction alone, 0 is straight ahead.
  function lean(az, amount) {
    if (amount > 0.995) return az;
    const a = Math.abs(amount - 0.5) < 0.02 ? 0.48 : amount;      // exactly half has no answer at the back
    return Math.atan2(a * Math.sin(az * DEG), 1 - a + a * Math.cos(az * DEG)) / DEG;
  }

  /* ---------------- settings ---------------- */

  const defaults = () => ({ scene: 'mine', amount: 1, room: 0, speed: 0, on: [], pins: {}, fade: 1, spring: { amount: false, room: false, speed: false } });
  // Takes the valid parts of `patch` over into `st`; says whether anything changed.
  function apply(st, patch) {
    const was = JSON.stringify(st), num = (v) => (Number.isFinite(Number(v)) ? Number(v) : NaN);
    if (!patch || typeof patch !== 'object') return false;
    if (patch.clear) Object.assign(st, { scene: 'mine', amount: 1, room: 0, speed: 0, on: [], pins: {} });      // everything back to its own motion
    if (SCENES.includes(patch.scene) && patch.scene !== st.scene) { st.scene = patch.scene; st.pins = {}; }
    for (const k of ['amount', 'room']) if (patch[k] !== undefined && !isNaN(num(patch[k]))) st[k] = clamp(num(patch[k]), 0, 1);
    if (SPEEDS.includes(patch.speed)) st.speed = patch.speed;
    if (patch.fade !== undefined && !isNaN(num(patch.fade))) st.fade = clamp(num(patch.fade), 0, 20);
    if (PADS.includes(patch.pad)) {
      st.on = st.on.filter((p) => p !== patch.pad);
      if (patch.down) st.on.push(patch.pad);
    }
    if (Array.isArray(patch.on)) st.on = PADS.filter((p) => patch.on.includes(p));
    if (patch.spring && typeof patch.spring === 'object') for (const k of ['amount', 'room', 'speed']) if (typeof patch.spring[k] === 'boolean') st.spring[k] = patch.spring[k];
    if (typeof patch.pin === 'string') {
      if (patch.az === null) delete st.pins[patch.pin]; else if (!isNaN(num(patch.az))) st.pins[patch.pin] = wrap180(num(patch.az));
    }
    return JSON.stringify(st) !== was;
  }
  // Is it doing anything to the stems?
  const busy = (st) => st.scene !== 'mine' || st.amount < 1 || st.room > 0 || st.speed !== 0 || st.on.length > 0 || Object.keys(st.pins).length > 0;

  /* ---------------- the beat ---------------- */

  // A running beat count that keeps to whatever beat is known: tapped, heard live, or the song's own.
  class BeatClock {
    constructor() { this.T = 0; this.bpm = 120; this.from = 'free'; this.taps = []; this.tapped = null; }
    // source: null, or { bpm, phase, from }: phase 0..1 is where in the beat we are now.
    tick(dt, now, source) {
      const s = this.tapped ? { bpm: this.tapped.bpm, phase: ((now - this.tapped.at) * this.tapped.bpm / 60) % 1, from: 'tap' } : source && source.bpm > 0 ? source : null;
      this.bpm = s ? s.bpm : this.bpm;                    // nothing known: carry on as before (120 at first)
      this.from = s ? s.from : 'free';
      this.T += dt * this.bpm / 60;
      if (s) { let off = s.phase - (this.T - Math.floor(this.T)); off -= Math.round(off); this.T += off * Math.min(1, dt * 6); }
    }
    // Two taps or more set the tempo; the last one is on the beat.
    tap(now) {
      const t = this.taps;
      if (t.length && now - t[t.length - 1] > 2) t.length = 0;
      t.push(now);
      if (t.length > 8) t.shift();
      if (t.length < 2) return;
      const bpm = 60 * (t.length - 1) / (t[t.length - 1] - t[0]);
      if (bpm >= 30 && bpm <= 300) this.tapped = { bpm, at: now };
    }
    auto() { this.tapped = null; this.taps = []; this.from = 'free'; }       // until the next tick finds a beat
  }
  // A song's beat at `pos` seconds, from the beat times its analysis found (js/beats.js), as tick() takes it.
  function songBeat(beats, pos) {
    if (!beats || beats.length < 2) return null;
    let lo = 0, hi = beats.length - 2;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (beats[mid] <= pos) lo = mid; else hi = mid - 1; }
    const gap = Math.max(0.2, beats[lo + 1] - beats[lo]), phase = (pos - beats[lo]) / gap;
    // The tempo of the beats around it that are as far apart: from one to the next it is known to 10 ms only (122.4 and 125 at 124).
    let n = 0, sum = 0;
    for (let i = Math.max(0, lo - 4); i < Math.min(beats.length - 1, lo + 5); i++) { const g = beats[i + 1] - beats[i]; if (Math.abs(g - gap) < 0.08 * gap) { sum += g; n++; } }
    return { bpm: n ? 60 * n / sum : 60 / gap, phase: phase - Math.floor(phase), from: 'song' };
  }

  /* ---------------- the stage ---------------- */

  // Where a scene puts a group. P: beats gone by at the scene's speed; n: which beat it is.
  const CORNERS = [-45, 45, 135, -135];
  const at = (n) => CORNERS[((n % 4) + 4) % 4];
  const wave = (P, beats, shift) => Math.sin(2 * Math.PI * (P / beats + (shift || 0)));
  const SCENE = {
    front: () => [0, 1],
    waves: (g, P) => ({ drums: [40 * wave(P, 16), 1], bass: [15 * wave(P, 32), 1], vocals: [55 * wave(P, 16, 0.25), 1], other: [105 * wave(P, 24, 0.5), 1.1] }[g]),
    voice: (g, P) => ({ vocals: [0, 0.85], drums: [180, 1.3], bass: [180, 1.15], other: [180 + 60 * wave(P, 32), 1.4] }[g]),
    around: (g, P) => { const t = 360 * P / 64; return { vocals: [0, 1], drums: [90 + t, 1], bass: [180 + t, 1], other: [-90 + t, 1] }[g]; },
    beat: (g, P, n) => ({ drums: [at(n), 1], other: [at(2 - Math.floor(n / 2)), 1], vocals: [Math.floor(n / 4) % 2 ? 30 : -30, 1], bass: [0, 1] }[g]),
    space: (g, P) => { const t = 360 * P / 32; return { drums: [t, 1.45], other: [180 - t, 1.8], vocals: [60 * wave(P, 16), 1.25], bass: [0, 1.1] }[g]; },
    chase: (g, P) => { const t = 360 * P / 8; return { drums: [t, 1], vocals: [t - 60, 1], other: [t - 120, 1], bass: [t - 180, 1] }[g]; },
  };
  const WIDE = { drums: -95, bass: 0, vocals: 180, other: 95, kick: 0, snare: -80, toms: 80, hihat: -125, ride: 125, crash: 150, guitar: -130, piano: 130, input1: 60, input2: -60, input3: 110, input4: -110 };
  const TURNS = { drums: 1, bass: -1, vocals: -1, other: 1 };

  const UP_S = 0.12, DOWN_S = 0.35, WIDE_S = 0.6, BACK_S = 0.6, AMOUNT_S = 0.12, ARM_S = 0.5;
  // Upmix: full left / right in the mix goes this far round; a stem's place is followed this smoothly, and when it
  // becomes known (or stops being known) the stem glides there in UPMIX_IN seconds. A song's curve is read
  // UPMIX_LEAD seconds ahead (the callers add it), so the smoothing does not make the stem late.
  // Tuned 2026-12-13 on the 16 analysed songs in show_ready: separated stems are nearly mono, so x120 left nearly
  // everything within 8 degrees of the front. UPMIX_K opens out a small lean (tanh: 0.1 of the way -> 29 deg,
  // 0.3 -> 74), and a stem in the middle of the mix sits at its UPMIX_HOME instead of all on one spot; the further
  // the mix has it to one side, the less its home counts. 1.5 s smoothing (was 0.25) halves the fast wandering.
  const UPMIX_DEG = 120, UPMIX_K = 2.5, UPMIX_S = 1.5, UPMIX_LEAD = 1.5, UPMIX_IN = 1;
  const UPMIX_HOME = { hihat: -35, ride: 35, crash: 50, toms: 25, guitar: -60, piano: 60, input1: -30, input2: 30, input3: -90, input4: 90 };
  const UPMIX_ANCHOR = new Set(['bass', 'kick']);     // low end: only where the mix itself has it, not opened out
  // Where Upmix puts a stem the mix has at m (-1 left .. 1 right).
  function upmixAz(stem, m) {
    m = clamp(m, -1, 1);
    const side = UPMIX_ANCHOR.has(stem) ? UPMIX_DEG * m : UPMIX_DEG * Math.tanh(UPMIX_K * m) / Math.tanh(UPMIX_K);
    return side + (UPMIX_HOME[stem] || 0) * (1 - Math.abs(side) / UPMIX_DEG);
  }

  // Upmix: a stem's place in the stereo mix at `pos` seconds, -1 left .. 1 right, read from its Follow curve
  // (curves.js balance: POINTS values 0..1 spread over the song, full left / right at 0.25 / 0.75). Null: none.
  function mixAt(curve, pos, duration) {
    if (!curve || !curve.length || !(duration > 0)) return null;
    const n = curve.length, x = clamp(pos / duration * n - 0.5, 0, n - 1), i = Math.floor(x);
    const v = curve[i] + (curve[Math.min(n - 1, i + 1)] - curve[i]) * (x - i);
    return Number.isFinite(v) ? clamp((v - 0.5) * 4, -1, 1) : null;
  }

  class Perform {
    constructor(stems) {
      this.stems = stems;
      this.clock = new BeatClock();
      this.P = 0; this.T = null; this.step = null;
      this.w = {};                       // pad -> how much of it is heard, 0..1
      for (const p of PADS) this.w[p] = 0;
      this.turn = {};                    // pad -> { a: degrees turned, back: null | { from, t } }
      for (const p of PADS) if (/:(spin|build)$/.test(p)) this.turn[p] = { a: 0, back: null };
      this.swayAt = { drums: 0, bass: 0, vocals: 0, other: 0 };
      this.build = 0; this.drop = null;
      this.dir = {}; this.last = {}; this.gl = {}; this.mem = {}; this.armed = {};
      stems.forEach((s, i) => { this.dir[s] = (i * 3) % 8; });
      this.scene = null;
      this.mix = null; this.mixAz = {}; this.mixWaiting = 0;    // Upmix: the mix's places, smoothed; armed stems still without one
      this.room = 0; this.rate = 1; this.amount = 1;
      this.out = {};
    }

    // Everything goes from where it is heard now to where it belongs, in this time.
    glide(seconds) {
      if (!(seconds > 0.03)) return;
      for (const s of this.stems) if (this.last[s] !== undefined) { this.gl[s] = { from: this.last[s], t: 0, dur: seconds }; delete this.mem['gl:' + s]; }
    }

    // Part of the way from one direction to another, always along the same side: `key` remembers which.
    _arc(key, from, to, w) {
      if (w <= 0) { delete this.mem[key]; return from; }
      const p = this.mem[key], d = p === undefined ? wrap180(to - from) : p + wrap180(to - from - p);
      this.mem[key] = Math.abs(d) > 540 ? wrap180(d) : d;
      return from + d * w;
    }

    // One tick. st: the settings; own(stem): the direction its own motion has it at now; armed(stem): its
    // ARM button (left out: every stem); mix(stem): for Upmix, where the stereo mix has it now, -1..1, or null
    // while that is not known (asked only for armed stems, only in Upmix). Returns, per stem, { az, dist,
    // offset, target, mix } - the same result as a direction and as what Pd's event layer takes
    // (out = blend(own + offset, target, mix)) - or null for a stem that is left alone.
    tick(dt, st, own, armed, mix) {
      const T = this.clock.T, speed = Math.pow(2, st.speed);
      const dT = this.T === null ? 0 : clamp(T - this.T, 0, 2), dU = dT * speed, U = T * speed;
      this.T = T;
      this.P += dU;
      const step = Math.floor(U + 1e-6), into = U - Math.floor(U);
      if (step !== this.step) {
        this.step = step;
        for (const s of this.stems) this.dir[s] = (this.dir[s] + 2 + Math.floor(Math.random() * 5)) % 8;     // a quarter turn away at least
      }
      if (st.scene !== this.scene) { if (this.scene !== null) this.glide(1); this.scene = st.scene; this.P = 0; this.mixAz = {}; }
      this.mix = st.scene === 'upmix' && typeof mix === 'function' ? mix : null;
      this.mixWaiting = 0;

      for (const p of PADS) {
        const on = st.on.includes(p);
        this.w[p] = clamp(this.w[p] + (p === 'all:wide' ? (on ? dt : -dt) / WIDE_S : on ? dt / UP_S : -dt / DOWN_S), 0, 1);
        const turn = this.turn[p];
        if (!turn) continue;
        if (on) {
          turn.back = null;
          const [g, what] = p.split(':');
          if (what === 'build') { this.build = Math.min(1, this.build + dU / 16); this.drop = null; turn.a += 360 * dU * (0.125 + 0.875 * this.build * this.build); }
          else turn.a += 360 * dU / (g === 'all' ? 8 : 4) * (g === 'all' ? 1 : TURNS[g]);
        } else if (turn.a) {
          // Let go: back along the shorter way. A build-up snaps back: that is the drop.
          if (!turn.back) turn.back = { from: wrap180(turn.a), t: 0 };
          turn.back.t += dt;
          turn.a = turn.back.from * (1 - smooth(turn.back.t / (p === 'all:build' ? 0.12 : BACK_S)));
          if (Math.abs(turn.a) < 0.05) { turn.a = 0; turn.back = null; }
        }
      }
      if (this.build && !st.on.includes('all:build')) { this.drop = { t: 0, big: this.build }; this.build = 0; }
      if (this.drop) { this.drop.t += dt; if (this.drop.t > 1) this.drop = null; }
      for (const g of GROUPS) {
        if (this.w[g + ':sway'] > 0) this.swayAt[g] += dU / 4; else this.swayAt[g] = 0;
      }

      this.amount += (st.amount - this.amount) * (1 - Math.exp(-dt / AMOUNT_S));      // a slider thrown to the other end still glides
      if (Math.abs(st.amount - this.amount) < 0.003) this.amount = st.amount;
      const amount = this.amount;
      this.rate = speed;
      this.room = Math.max(st.room, (SCENE_ROOM[st.scene] || 0) * amount, 0.6 * this.build * this.build);
      for (const s of this.stems) this.out[s] = this._stem(s, st, own(s), amount, step, into, dt, !armed || !!armed(s));
      return this.out;
    }

    // For the window (performui.js): the settings, the beat, and which stems are not at their normal distance.
    status(st) {
      const c = this.clock, dist = {};
      for (const s of this.stems) { const o = this.out[s]; if (o && Math.abs(o.dist - 1) > 0.01) dist[s] = Math.round(o.dist * 100) / 100; }
      return { ...st, on: st.on.slice(), pins: { ...st.pins }, spring: { ...st.spring }, dist, roomNow: Math.round(this.room * 100) / 100,
               upmixWaiting: st.scene === 'upmix' ? this.mixWaiting : 0,
               clock: { bpm: Math.round(c.bpm * 10) / 10, from: c.from, beat: Math.floor(c.T) } };
    }

    _stem(s, st, me, amount, step, into, dt, armed) {
      const g = groupOf(s), beside = BESIDE[s] || 0, w = this.w;
      if (armed !== (this.armed[s] !== false)) {        // ARM switched: from where it was heard to where it goes now
        this.armed[s] = armed;
        if (this.last[s] !== undefined) { this.gl[s] = { from: this.last[s], t: 0, dur: ARM_S }; delete this.mem['gl:' + s]; }
      }
      let az = me, dist = 1, moved = false, offset = 0;
      if (armed) {
        if (st.pins[s] !== undefined) { az = st.pins[s]; moved = true; }
        else {
          if (st.scene === 'upmix') { const a = this._upmix(s, dt); if (a === null) this.mixWaiting++; else if (a !== undefined) { az = a; moved = true; } }
          else if (st.scene !== 'mine') { const [a, d] = SCENE[st.scene](g, this.P, step); az = a + beside; dist = 1 + (d - 1) * amount; moved = true; }
          if (amount <= 0.995) { az = lean(az, amount); moved = true; }
        }
        const towards = (pad, target) => { if (w[pad] > 0) moved = true; az = this._arc(pad + s, az, target, smooth(w[pad])); };
        towards('all:wide', WIDE[s] === undefined ? 95 : WIDE[s]);
        towards('all:scatter', this.dir[s] * 45);
        const side = ((step % 2) + 2) % 2 ? 1 : -1;
        towards(g + ':cross', side * 90 * (2 * smooth(into / 0.4) - 1) + beside * 0.5);
        towards(g + ':jump', this.dir[s] * 45 + beside * 0.5);
        offset = this.turn['all:spin'].a + this.turn[g + ':spin'].a + this.turn['all:build'].a +
                 70 * smooth(w[g + ':sway']) * Math.sin(2 * Math.PI * this.swayAt[g]);
        if (this.build) dist *= 1.6 - 0.7 * this.build;
        if (this.drop) dist *= 1 - 0.2 * this.drop.big * (1 - smooth(this.drop.t));
      }
      dist = Math.min(dist, 2.4);
      az += offset;
      const gl = this.gl[s];
      if (gl) {
        gl.t += dt;
        const left = 1 - smooth(gl.t / gl.dur);
        if (left <= 0) { delete this.gl[s]; delete this.mem['gl:' + s]; } else { az = this._arc('gl:' + s, az, gl.from, left); moved = true; }
      }
      az = wrap180(az);
      this.last[s] = az;
      if (!moved && !offset && Math.abs(dist - 1) < 0.001) return null;
      return moved ? { az, dist, offset: 0, target: az, mix: 1 } : { az, dist, offset: wrap180(offset), target: 0, mix: 0 };
    }

    // Upmix: where the mix has the stem, opened out (upmixAz), followed smoothly; null while it is not known, and
    // the stem stays with its own motion. Finding it (or losing it) glides the stem over rather than jumping.
    // undefined: mix(stem) says the stem is not in this song (a drum part, an unused input) - own motion, not waited for.
    _upmix(s, dt) {
      const m = this.mix ? this.mix(s) : null, had = this.mixAz[s] !== undefined;
      if (m === undefined || m === null || !Number.isFinite(m)) {
        if (had) { delete this.mixAz[s]; this._glideFrom(s, UPMIX_IN); }
        return m === undefined ? undefined : null;
      }
      const to = upmixAz(s, m);
      if (!had) { this.mixAz[s] = to; this._glideFrom(s, UPMIX_IN); }
      else this.mixAz[s] += (to - this.mixAz[s]) * (1 - Math.exp(-dt / UPMIX_S));
      return this.mixAz[s];
    }
    _glideFrom(s, seconds) {
      if (this.last[s] !== undefined) { this.gl[s] = { from: this.last[s], t: 0, dur: seconds }; delete this.mem['gl:' + s]; }
    }
  }

  // Two layers as one, in the form the patch's event layer takes: first Perform (p), then a sound event (e)
  // on top of it. Exact while either mix is 0 or 1.
  function merge(p, e) {
    if (!p) return e;
    if (!e) return p;
    const m = 1 - (1 - e.mix) * (1 - p.mix);
    if (m <= 0) return { offset: wrap180(p.offset + e.offset), target: 0, mix: 0 };
    const a = (1 - e.mix) * p.mix, pt = (p.target + e.offset) * DEG, et = e.target * DEG;
    return { offset: wrap180(p.offset + e.offset), target: Math.atan2(a * Math.sin(pt) + e.mix * Math.sin(et), a * Math.cos(pt) + e.mix * Math.cos(et)) / DEG, mix: m };
  }

  const api = { GROUPS, groupOf, SCENES, ALL_PADS, GROUP_PADS, PADS, ABOUT, SPEEDS, UPMIX_DEG, UPMIX_LEAD, upmixAz, defaults, apply, busy, songBeat, mixAt, BeatClock, Perform, merge, lean };
  if (typeof window !== 'undefined') window.SSPerform = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
