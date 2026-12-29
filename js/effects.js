// Effects: one per stem, driven by a stem's position knob.
// The web app (motion.js FxKnob + engine.js setEffect / setFxKnob), the rig page and the bridge
// (bridge/server.js -> pd/spatial/fx-control.pd + stem-fx.pd) all read this one file, the same
// way events.js is shared.
//
// Per stem the Effects menu holds which effect (fx), how much of it at most (fxMix) and whose
// position knob drives it (knobSrc, an index into the stems; its own to begin with; -1 = none: the
// effect stands still, halfway, and only its Mix is set). That stem's
// angle is the effect's knob: straight ahead (0 deg) = minimum, behind (+-180) = maximum, linear in
// between, so a full circle sweeps it up and down with no jump. Anything that turns the stem (the
// dial, a motion, a phone, the camera, Perform) therefore turns the effect; there are no separate
// motion settings for effects (there were until 2026-12-26: `ctl` and a set of Motion control's).
(function () {
  'use strict';

  // id is what Pd and the bridge see (address 160+i, first float). Order = the menu's order.
  const LIST = [
    { id: 0, key: 'off', name: 'Off', knob: '' },
    { id: 1, key: 'reverb', name: 'Reverb', knob: 'how much reverb' },
    { id: 2, key: 'echo', name: 'Echo', knob: 'echo level and how long it repeats' },
    { id: 3, key: 'flanger', name: 'Flanger', knob: 'the sweep (comb delay 1 to 10 ms)' },
    { id: 4, key: 'phaser', name: 'Phaser', knob: 'the sweep (notches 200 Hz to 5 kHz)' },
    { id: 5, key: 'chorus', name: 'Chorus', knob: 'how deep the chorus is' },
    { id: 6, key: 'lowpass', name: 'Low-pass', knob: 'closes the filter, 20 kHz down to 150 Hz' },
    { id: 7, key: 'highpass', name: 'High-pass', knob: 'opens the filter, 20 Hz up to 5 kHz' },
    { id: 8, key: 'drive', name: 'Drive', knob: 'how hard the stem is overdriven' },
    { id: 9, key: 'crush', name: 'Bit crush', knob: 'bits, 16 down to 3' },
    { id: 10, key: 'djfilter', name: 'DJ filter', knob: 'halfway is open; towards the front only the lows, towards the back only the highs' },
    { id: 11, key: 'pingpong', name: 'Ping-pong', knob: 'echoes from left to right: how loud and how long' },
    { id: 12, key: 'tremolo', name: 'Tremolo', knob: 'how fast it is chopped, 1 to 16 times a second' },
    { id: 13, key: 'ring', name: 'Ring mod', knob: 'the metallic tone, 40 to 1200 Hz' },
    { id: 14, key: 'pitch', name: 'Pitch', knob: 'halfway is unchanged; down to an octave lower at the front, up to one higher at the back' },
  ];
  const COUNT = LIST.length;

  // Band that moves (the frequency filter on each stem): with it on, only bandLo..bandHi Hz of the
  // stem follows its motion; everything below and above stays at front centre (at the stem's
  // own stereo width). Both rigs split the stem the same way: band = two high-pass
  // then two low-pass biquads, Q 0.5, RBJ cookbook (Web Audio's BiquadFilterNode; Pd biquad~ with the
  // same formulas, pd/spatial/generate_effects.py), the rest = the stem minus the band, so the two add
  // up to the stem exactly. Each pair sits at BAND_STAGE x bandLo / bandHi / BAND_STAGE so the edges
  // are -3 dB. The rest plays from front centre. Pd address 200+i: on lo hi listen.
  // bandListen: what is heard while the band is on - 0 both parts, 1 the moving band alone, 2 the still rest
  // alone (to find the split by ear). Back to 0 whenever the band is switched off.
  const BAND_DEFAULTS = { bandOn: 0, bandLo: 250, bandHi: 4000, bandListen: 0 };
  const BAND_STAGE = Math.sqrt(Math.pow(2, 1 / 4) - 1);   // 0.435: four first-order slopes, -3 dB at the edge
  const BAND_PRESETS = [
    { key: 'bass', name: 'Bass', lo: 20, hi: 250 },
    { key: 'lowmid', name: 'Low mids', lo: 250, hi: 1000 },
    { key: 'mid', name: 'Mids', lo: 1000, hi: 4000 },
    { key: 'high', name: 'Highs', lo: 4000, hi: 20000 },
  ];
  const BAND_MIN = 20, BAND_MAX = 20000;
  // The two filter frequencies from a band (lo and hi in either order).
  function bandStages(lo, hi) {
    const a = Math.min(lo, hi), b = Math.max(lo, hi);
    return { hp: a * BAND_STAGE, lp: b / BAND_STAGE };
  }

  // The knob from an angle in degrees: 0 at front, 1 behind.
  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const knobOf = (deg) => Math.min(1, Math.abs(wrap180(deg)) / 180);

  function defaults(index) {
    return Object.assign({ fx: 0, fxMix: 1, knobSrc: index }, BAND_DEFAULTS);
  }

  // One value, checked; undefined if it is not acceptable. Shared by the bridge and both pages.
  function clean(param, value, stemCount) {
    const v = Number(value);
    switch (param) {
      case 'fx': return Number.isInteger(v) && v >= 0 && v < COUNT ? v : undefined;
      case 'fxMix': return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : undefined;
      case 'bandOn': return v === 0 || v === 1 ? v : undefined;
      case 'bandListen': return v === 0 || v === 1 || v === 2 ? v : undefined;
      case 'bandLo': case 'bandHi': return Number.isFinite(v) ? Math.round(Math.max(BAND_MIN, Math.min(BAND_MAX, v))) : undefined;
      case 'knobSrc': return value !== null && Number.isInteger(v) && v >= -1 && v < stemCount ? v : undefined;
      default: return undefined;
    }
  }
  // A whole stem's settings from anywhere (a saved file, an older version): valid values kept,
  // the rest default.
  function normalise(st, index, stemCount) {
    const out = defaults(index);
    if (!st || typeof st !== 'object') return out;
    for (const k of Object.keys(out)) {
      if (st[k] === undefined) continue;
      const v = clean(k, st[k], stemCount);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  // The angle an effect's knob is at: that of the stem driving it (angleOf(index)), or halfway with none.
  const angleFor = (st, angleOf) => (st.knobSrc < 0 ? 90 : angleOf(st.knobSrc));
  // Only with an effect does anything run (Pd switches the stem's effect knob off, the web app skips it).
  const isOn = (st) => !!st && st.fx > 0;

  // What the knob (0..1) and the mix do to each effect: the numbers both rigs use. Every effect
  // plays dry * the stem + wet * the effect's output. pd/spatial/generate_effects.py has the same
  // formulas, written as Pd objects.
  const ECHO_S = 0.33, CHORUS_MS = 18, CHORUS_HZ = 0.9, PITCH_S = 0.05;      // PITCH_S: the piece the pitch shifter reads round in
  const params = {
    reverb: (k, mix) => ({ wet: k * mix, dry: 1 - 0.5 * k * mix }),
    echo: (k, mix) => ({ wet: k * mix, dry: 1, feedback: 0.2 + 0.55 * k }),
    flanger: (k, mix) => ({ delayMs: 1 + 9 * k * k, wet: 0.5 * mix, dry: 1 - 0.5 * mix }),
    phaser: (k, mix) => ({ freq: 200 * Math.pow(25, k), wet: 0.5 * mix, dry: 1 - 0.5 * mix }),
    chorus: (k, mix) => { const w = 0.5 * mix * Math.min(1, 3 * k); return { depthMs: 7 * k, wet: w, dry: 1 - w }; },
    lowpass: (k, mix) => ({ freq: 20000 * Math.pow(150 / 20000, k), wet: mix, dry: 1 - mix }),
    highpass: (k, mix) => ({ freq: 20 * Math.pow(5000 / 20, k), wet: mix, dry: 1 - mix }),
    drive: (k, mix) => { const g = 1 + 29 * k; return { pre: g, post: 1 / Math.sqrt(g), wet: mix, dry: 1 - mix }; },
    crush: (k, mix) => ({ bits: 16 - 13 * k, wet: mix, dry: 1 - mix }),
    djfilter: (k, mix) => ({ lp: k < 0.5 ? 20000 * Math.pow(150 / 20000, (0.5 - k) * 2) : 20000, hp: k > 0.5 ? 20 * Math.pow(200, (k - 0.5) * 2) : 20, wet: mix, dry: 1 - mix }),
    pingpong: (k, mix) => ({ wet: k * mix, dry: 1, feedback: 0.3 + 0.5 * k }),
    tremolo: (k, mix) => ({ freq: Math.pow(16, k), wet: mix, dry: 1 - mix }),
    ring: (k, mix) => ({ freq: 40 * Math.pow(30, k), wet: mix, dry: 1 - mix }),
    // hz: how often the piece is read round; negative: upwards. Unchanged, the stem itself plays.
    pitch: (k, mix) => { const semis = Math.round((k - 0.5) * 24), wet = semis ? mix : 0; return { semis, hz: (1 - Math.pow(2, semis / 12)) / PITCH_S, wet, dry: 1 - wet }; },
  };

  const api = { LIST, COUNT, BAND_DEFAULTS, BAND_STAGE, BAND_PRESETS, BAND_MIN, BAND_MAX, bandStages, knobOf, angleFor, defaults, clean, normalise, isOn, params, ECHO_S, CHORUS_MS, CHORUS_HZ, PITCH_S };
  if (typeof window !== 'undefined') window.SSEffects = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
