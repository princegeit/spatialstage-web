// Motion: the control-rate port of pd/spatial/stem-control.pd and the four
// abstractions it composes (fft-source, preset-source, tempo-source,
// blend-mixer, plus smooth-azimuth). One StemMotion per stem, all ticked at
// 40 Hz (Pd's metro 25) by the Motion scheduler, each producing the final
// azimuth offset that the engine adds on top of the stem's fixed base.
//
// Signal flow per stem, exactly as generate_stem_control.py documents it:
//   phone ─┐
//   fft   ─┼─ blend-mixer ─ smooth(k) ─ arm gate ─ (+ base) ─ wrap ─> engine
//   preset─┘
// Every numeric mapping (pitch range, onset scale, band dB window, circle/
// sine shapes, vector-space blending) is copied from the generators rather
// than re-derived, so a saved preset means the same thing on both rigs.
//
// On top of every stem's own motion come Perform (js/perform.js: scenes, pads, room, speed) and then the
// sound events (js/events.js), in this order on both rigs.
(function () {
  const TICK_MS = 25;
  const PERFORM_CUES = { evCues: 3, evRoom: 8 };   // Perform's distance: further = quieter and duller, no Doppler (bridge/server.js)
  const SMOOTH_MIN = 0.02, LEVEL_LO = 50, LEVEL_HI = 90;   // bridge/server.js
  const DEG = Math.PI / 180;
  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;

  // smooth-azimuth.pd: first-order lerp on the unit vector, so a target
  // crossing +-180 glides the short way. k=1 is instant.
  class SmoothAzimuth {
    constructor(k) { this.k = k; this.x = 1; this.y = 0; }
    tick(targetDeg) {
      const tx = Math.cos(targetDeg * DEG), ty = Math.sin(targetDeg * DEG);
      this.x += this.k * (tx - this.x);
      this.y += this.k * (ty - this.y);
      return Math.atan2(this.y, this.x) / DEG;
    }
    snap(deg) { this.x = Math.cos(deg * DEG); this.y = Math.sin(deg * DEG); }
  }

  // blend-mixer.pd
  function blend2(a, b, m) {
    const x = (1 - m) * Math.cos(a * DEG) + m * Math.cos(b * DEG);
    const y = (1 - m) * Math.sin(a * DEG) + m * Math.sin(b * DEG);
    return Math.atan2(y, x) / DEG;
  }
  function blend3(a, b, c, w1, w2, w3) {
    const x = w1 * Math.cos(a * DEG) + w2 * Math.cos(b * DEG) + w3 * Math.cos(c * DEG);
    const y = w1 * Math.sin(a * DEG) + w2 * Math.sin(b * DEG) + w3 * Math.sin(c * DEG);
    return Math.atan2(y, x) / DEG;
  }

  // ---- Beat steps (fftMode 6): ports of bridge/server.js's beatAzTick helpers ----
  const BEAT_GATE_LEVEL = 45;          // source quieter than this (env~ dB): hold the last position
  const BEAT_LEAD_MS = 25;             // one motion tick (the rig's is 10 ms + OSC hop): the Nudge fine-tunes it
  const BEAT_SENSE = [2.0, 1.2, 0.7];  // peak strength needed per beatSense: hits only / normal / everything
  const BEAT_PARAMS = {
    beatSrc: (v, n) => Number.isInteger(v) && v >= 0 && v <= n,
    beatEvery: (v) => [1, 2, 4, 8].includes(v),
    beatSteps: (v) => [2, 3, 4, 6, 8].includes(v),
    beatPattern: (v) => [0, 1, 2, 3].includes(v),
    beatNudge: (v) => Number.isFinite(v) && v >= -200 && v <= 200,
    beatFollow: (v) => v === 0 || v === 1,
    beatSense: (v) => [0, 1, 2].includes(v),
  };
  function peakTimes(src, sense) {
    if (!src._peaks) src._peaks = [];
    if (!src._peaks[sense]) {
      const { t, s } = src.peaks || { t: [], s: [] };
      src._peaks[sense] = t.filter((_, i) => s[i] >= BEAT_SENSE[sense]);
    }
    return src._peaks[sense];
  }
  function mulberry32(a) {
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Shuffled order: random, never the same position twice running; built forwards and kept.
  const shuffleCache = new Map();
  function shuffleIndex(step, steps, seed) {
    const key = steps + ':' + seed;
    let e = shuffleCache.get(key);
    if (!e) { e = { seq: [], rnd: mulberry32(seed * 7919 + steps) }; shuffleCache.set(key, e); }
    while (e.seq.length <= step) {
      const prev = e.seq.length ? e.seq[e.seq.length - 1] : -1;
      let v = Math.floor(e.rnd() * steps);
      if (v === prev) v = (v + 1 + Math.floor(e.rnd() * (steps - 1))) % steps;
      e.seq.push(v);
    }
    return e.seq[step];
  }
  function patternIndex(pattern, step, steps, seed) {
    if (pattern === 1) return ((-step % steps) + steps) % steps;
    if (pattern === 2) { const period = 2 * steps - 2, m = step % period; return m < steps ? m : period - m; }
    if (pattern === 3) return shuffleIndex(step, steps, seed);
    return step % steps;
  }
  // Evenly spaced; two and four are offset half a step (left/right, the four speakers).
  function stepAzimuth(index, steps) {
    const offset = (steps === 2 || steps === 4) ? 180 / steps : 0;
    return wrap180(offset + index * 360 / steps);
  }
  function lastBeatAtOrBefore(beats, t) {   // index of the last beat at or before t, -1 before the first
    let lo = 0, hi = beats.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (beats[mid] <= t) lo = mid + 1; else hi = mid; }
    return lo - 1;
  }

  class StemMotion {
    constructor(stem, index, stemCount) {
      this.stem = stem; this.index = index;
      // Same fields, same defaults, as bridge/server.js's spatialState and
      // the UI's spatial{} mirror - a preset file round-trips unchanged.
      this.params = {
        fftMode: 0, presetMode: 0, presetRate: 0.05, blendMode: 0,
        blendWeights2: [0, 0], blendWeights3: [0.333, 0.333, 0.334],
        tempoSource: 0, tempoBpm: 120, base: 0, fftSrc: index, smoothing: 1,
        // 0 fixed; 1 louder = snappier, 2 louder = smoother - the bridge's
        // updateLevelSmoothing, done here per tick from the stem's own level.
        smoothingMode: 0,
        // Beat steps; beatSrc = stemCount is the whole mix. Same fields as the rig.
        beatSrc: stemCount, beatEvery: 1, beatSteps: 4, beatPattern: 0, beatNudge: 0, beatFollow: 0, beatSense: 1,
      };
      // Sound events (js/events.js): evOn, evTypes, evMode, evAim, evCurve, evSpeed, evSense, evCues, evRoom.
      Object.assign(this.params, SSEvents.DEFAULTS);
      this.events = new SSEvents.EventLayer(index);
      this.ev = null;          // the layer's last output while it is doing anything, for the UI
      this.evRate = 1;         // Modulate: how much faster the preset motion runs right now
      this.speed = 1;          // Perform's Speed, for the preset motion
      this.stemCount = stemCount;
      this.smoothingNow = 1;   // the k actually in use, for the panel's hint
      this.phone = 0;          // degrees, relative to the stem's base (the UI's "rotate")
      this.armed = true;
      this.presetPhase = 0;    // phasor~ 0..1
      this.sineCenter = 0; this.sineWidth = 180;
      this.finalSmooth = new SmoothAzimuth(1);
      this.pitchSmooth = new SmoothAzimuth(0.15);
      this.bandSmooth = new SmoothAzimuth(0.15);
      this.pitchHist = [60, 60, 60];
      this.fftAz = 0; this.onsetAz = 0;
      this.onsetAvg = 0; this.lastOnsetAt = 0;
      this.tickCount = 0;
      this.out = 0;            // last output offset (degrees, pre-base)
      this.motionOut = 0;      // the blended, smoothed motion before base is added - placing a stem works back from it
      this.own = 0;            // absolute azimuth of the stem's own motion
      this.effective = 0;      // absolute azimuth sent to the engine: own, then Perform, then a sound event
    }

    set(param, value) {
      if (BEAT_PARAMS[param] && !BEAT_PARAMS[param](value, this.stemCount)) return;
      if (SSEvents.PARAMS[param]) {
        const v = SSEvents.clean(param, value);
        if (v === undefined) return;
        this.params[param] = v;
        if (param === 'evOn' && v === 0) this.events.det.reset();
        return;
      }
      if (param === 'presetMode') value = value >= 0.5 ? 1 : 0;   // circle or sine (Tempo-Sync and Off were removed)
      if (Array.isArray(value)) this.params[param] = value.slice();
      else this.params[param] = value;
      if (param === 'smoothing' || param === 'smoothingMode') {
        this.smoothingNow = Math.max(0.01, Math.min(1, this.params.smoothing));
        this.finalSmooth.k = this.smoothingNow;
      }
    }

    // bridge/server.js's updateLevelSmoothing: the smoothing amount follows
    // the stem's own level between SMOOTH_MIN and the Amount slider.
    // mode 1: louder = snappier; mode 2: louder = smoother. Levels in env~
    // dB (100 = full scale); LEVEL_LO..LEVEL_HI is quiet..loud.
    _levelSmoothing(engine) {
      const p = this.params;
      let t = Math.max(0, Math.min(1, (engine.envDb(this.stem) - LEVEL_LO) / (LEVEL_HI - LEVEL_LO)));
      if (p.smoothingMode === 2) t = 1 - t;
      const max = Math.max(SMOOTH_MIN, p.smoothing);
      this.smoothingNow = Math.round((SMOOTH_MIN + t * (max - SMOOTH_MIN)) * 1000) / 1000;
      this.finalSmooth.k = this.smoothingNow;
    }

    // Does anything downstream of the FFT branch actually reach the
    // output? If not, skip the analysis - pitch tracking in particular is
    // the one expensive thing here.
    fftContributes() {
      const p = this.params;
      return p.blendMode >= 0.5 ? p.blendWeights3[1] > 0 : p.blendWeights2[0] > 0;
    }

    tick(dt, engine, geometryBase, motion) {
      const p = this.params;
      this.tickCount++;
      const blended = this._blend(this._sources(dt, engine, motion));

      // --- final smoothing, then the arm gate ---
      if (p.smoothingMode === 1 || p.smoothingMode === 2) { if (this.tickCount % 2 === 0) this._levelSmoothing(engine); }
      // An unarmed stem parks at true centre (0 deg, straight ahead) rather
      // than at its base azimuth as the Pd rig does: on this rig "not armed"
      // reads as "out of the picture", and the smoother is reset so re-arming
      // glides from centre rather than jumping.
      const smoothed = this.finalSmooth.tick(blended);
      if (this.armed) {
        this.motionOut = smoothed;
        this.out = wrap180(smoothed + p.base);
        this.own = wrap180(geometryBase + this.out);
      } else {
        // Snap to the offset that puts the stem at 0 deg once base and
        // geometry are added back on, so a re-armed stem glides out from
        // centre instead of jumping to its base first.
        this.finalSmooth.snap(wrap180(-geometryBase - p.base));
        this.out = wrap180(-geometryBase);
        this.own = 0;
      }
    }

    // The second half of the tick: what Perform makes of it (over: { az, dist }, or null where it leaves
    // the stem alone), and a sound event on top.
    finish(dt, engine, geometryBase, over) {
      this.effective = over ? over.az : this.own;
      const cues = this._events(dt, engine, geometryBase);
      const far = over && over.dist !== 1 ? SSEvents.cues(over.dist, PERFORM_CUES) : null;
      engine.setDistance(this.stem, far ? { gain: cues.gain * far.gain, cutoff: Math.min(cues.cutoff, far.cutoff), delayMs: cues.delayMs } : cues);
      engine.setAzimuth(this.stem, this.effective);
    }

    // The preset and FFT sources for this tick: returns the preset's azimuth and leaves the FFT's
    // in this.fftAz. Shared with FxMotion, which turns an effect's knob with the same sources.
    _sources(dt, engine, motion) {
      const p = this.params;
      // --- preset-source: 0 circle, 1 sine ---
      const rate = p.presetRate * this.evRate * this.speed;
      this.presetPhase = (this.presetPhase + rate * dt) % 1;
      let presetAz;
      if (p.presetMode >= 0.5) {
        presetAz = this.sineCenter + (this.sineWidth / 2) * Math.sin(2 * Math.PI * this.presetPhase);
      } else {
        presetAz = (this.presetPhase - 0.5) * 360;
      }

      // --- fft-source (analysing whichever stem fftSrc points at) ---
      if (this.fftContributes() && engine.ctx) {
        const srcStem = engine.heardSource(p.fftSrc) || this.stem;
        const nodes = engine.nodes[srcStem];
        if (p.fftMode < 0.5) {
          if (this.tickCount % 2 === 0) this._pitchTick(nodes.analyser, engine.ctx.sampleRate);
          // pitchSmooth ticks at 40 Hz on the held median value
          this.fftAz = this.pitchSmooth.tick(this.pitchTarget || 0);
        } else if (p.fftMode < 1.5) {
          this._onsetTick(nodes.analyser);
          this.fftAz = this.onsetAz;
        } else if (p.fftMode < 2.5) {
          this.fftAz = this.bandSmooth.tick(this._bandLevel(nodes.bandAnalyser));
        } else if (p.fftMode >= 5.5) {
          // 6 Beat steps: hop to the next position on each beat of the chosen source.
          const v = this._beatStep(engine, motion);
          if (v !== null) this.fftAz = v;
        } else if (p.fftMode >= 3.5) {
          // 4 Follow = the stem's own stereo position, 5 Sections = a spot
          // per section of the song (both from js/curves.js).
          // Live separate has no song to read: its stems are measured as they play (js/livemotion.js).
          const live = engine.liveMotion(srcStem);
          const cur = live ? null : engine.curveOf(srcStem, p.fftMode < 4.5 ? 'balance' : 'sections');
          if (live) this.fftAz = live.curve(srcStem, p.fftMode >= 4.5, live.at(engine.ctx.currentTime) + BEAT_LEAD_MS / 1000 * SSLive.FPS);
          else if (cur && engine.song.duration > 0) {
            const idx = Math.min(cur.length - 1, Math.max(0, Math.floor(engine.position() / engine.song.duration * cur.length)));
            this.fftAz = cur[idx] * 360 - 180;
          }
        } else {
          const env = engine.envelopeOf(srcStem);
          if (env && engine.song.duration > 0) {
            const idx = Math.min(env.length - 1, Math.max(0, Math.floor(engine.position() / engine.song.duration * env.length)));
            this.fftAz = Math.min(1, Math.max(0, env[idx])) * 360 - 180;
          }
        }
      }
      return presetAz;
    }

    // --- blend-mixer ---
    _blend(presetAz) {
      const p = this.params;
      let blended;
      if (p.blendMode >= 0.5) {
        const [w1, w2, w3] = p.blendWeights3;
        blended = blend3(this.phone, this.fftAz, presetAz, w1, w2, w3);
      } else {
        const [ts1, ts2] = p.blendWeights2;
        blended = blend2(blend2(this.phone, this.fftAz, ts1), presetAz, ts2);
      }
      if (!isFinite(blended)) blended = this.phone;
      return blended;
    }

    // Sound events on top of everything above: the layer reads the stem's
    // own audio, and while it is doing something it moves the stem
    // (Override / Offset), speeds up its preset motion (Modulate) and has
    // distance cues, which it returns. bridge/server.js's eventsTick does the same for Pd.
    _events(dt, engine, geometryBase) {
      const p = this.params, L = this.events;
      const active = this.armed && p.evOn === 1;
      if (!active && !L.beh && L.w === 0) {
        this.ev = null; this.evRate = 1;
        return { gain: 1, cutoff: 20000, delayMs: 0 };
      }
      const f = active ? engine.featuresOf(this.stem) : null;
      const o = L.tick(dt, {
        p, stemAz: this.effective, phoneAz: this.phoneAz(geometryBase), active,
        frame: f && { t: performance.now() / 1000, level: f.level, hi: f.hi, lo: f.lo },
      });
      this.ev = o;
      this.evRate = p.evMode === 2 ? o.rate : 1;
      this.effective = o.az;
      return o.cues;
    }

    // Where this stem's phone is pointing, as an absolute direction.
    phoneAz(geometryBase) { return wrap180(geometryBase + this.params.base + this.phone); }

    // A test event from the panel, whether or not anything was heard.
    fireEvent(type, geometryBase) {
      this.events.fire(type, 0.8, { p: this.params, stemAz: this.effective, phoneAz: this.phoneAz(geometryBase) }, true);
    }

    // The azimuth for the beat the song is on now, or null to hold the last one
    // (still analysing, or the source is silent right now).
    _beatStep(engine, motion) {
      const p = this.params;
      const mix = p.beatSrc >= this.stemCount;
      const srcStem = mix ? 'mix' : engine.heardSource(p.beatSrc);
      const lead = (BEAT_LEAD_MS + p.beatNudge) / 1000, live = engine.liveMotion(srcStem);
      const entry = live ? null : engine.beatsOf();
      if (!live && (!entry || entry.status !== 'ready')) return null;
      const level = mix ? motion.songLevel() : engine.envDb(srcStem);
      if (level < BEAT_GATE_LEVEL) return null;
      let i;                         // which beat or peak of the source this is
      if (live) i = live.count(srcStem, p.beatFollow === 1, p.beatSense, live.at(engine.ctx.currentTime) + lead * SSLive.FPS) - 1;
      else {
        const src = mix ? entry.data.song : entry.data.stems[srcStem];
        const times = !src ? [] : p.beatFollow === 1 ? peakTimes(src, p.beatSense) : src.beats;
        if (!times.length) return 0;   // no steady beat (or no audio): sit still
        i = lastBeatAtOrBefore(times, engine.position() + lead);
      }
      const step = Math.floor(Math.max(i, 0) / p.beatEvery);
      return stepAzimuth(patternIndex(p.beatPattern, step, p.beatSteps, this.index), p.beatSteps);
    }

    // sigmund~ pitch stand-in: normalized autocorrelation over 1024 samples,
    // lags limited to MIDI 36..84 (65 Hz - 1 kHz), which is the only range
    // the mapping uses anyway. Median-of-3 then clamp, as in the patch.
    _pitchTick(analyser, sr) {
      if (!this._buf) this._buf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(this._buf);
      const b = this._buf, N = 1024;
      let energy = 0;
      for (let i = 0; i < N; i++) energy += b[i] * b[i];
      if (energy / N < 1e-5) return; // silence: sigmund~ reports no pitch; moses drops it
      const minLag = Math.floor(sr / 1046.5), maxLag = Math.min(Math.ceil(sr / 65.4), analyser.fftSize - N);
      let best = -1, bestLag = 0;
      for (let lag = minLag; lag <= maxLag; lag++) {
        let c = 0;
        for (let i = 0; i < N; i++) c += b[i] * b[i + lag];
        if (c > best) { best = c; bestLag = lag; }
      }
      if (best / energy < 0.3) return; // no clear periodicity
      const midi = 69 + 12 * Math.log2((sr / bestLag) / 440);
      const clamped = Math.min(84, Math.max(36, midi));
      this.pitchHist.push(clamped); this.pitchHist.shift();
      const [a, c, d] = this.pitchHist;
      const med = Math.max(Math.min(a, c), Math.min(Math.max(a, c), d));
      this.pitchTarget = (med - 36) / (84 - 36) * 360 - 180;
    }

    // bonk~ stand-in: an RMS jump against a slow running average counts as
    // a hit; its "velocity" (0-100, dB-ish) becomes an azimuth that holds
    // until the next hit. Formula from generate_fft_source.py.
    _onsetTick(analyser) {
      if (!this._buf) this._buf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(this._buf);
      // Newest 512 samples (the window is oldest-first); the head is ~35 ms
      // stale at 44.1 kHz, which is most of a 25 ms tick late on every hit.
      const b = this._buf, from = b.length - 512;
      let e = 0;
      for (let i = from; i < b.length; i++) e += b[i] * b[i];
      const rms = Math.sqrt(e / 512);
      const now = performance.now();
      const avg = this.onsetAvg;
      this.onsetAvg = avg + 0.08 * (rms - avg);
      if (rms > 0.02 && rms > avg * 1.8 && now - this.lastOnsetAt > 100) {
        this.lastOnsetAt = now;
        const vel = Math.max(0, Math.min(100, 100 + 20 * Math.log10(rms + 1e-9)));
        this.onsetAz = ((vel * 3.7) % 360) - 180;
      }
    }

    // bp~ 1000 4 -> env~ : env~ reports dB with 100 = full-scale RMS.
    _bandLevel(analyser) {
      if (!this._bbuf) this._bbuf = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(this._bbuf);
      const b = this._bbuf;
      let e = 0;
      for (let i = 0; i < b.length; i++) e += b[i] * b[i];
      const db = 100 + 20 * Math.log10(Math.sqrt(e / b.length) + 1e-9);
      return (Math.min(100, Math.max(40, db)) - 40) / 60 * 360 - 180;
    }
  }

  // The Effects menu's motion (js/effects.js): the same sources, blend and smoothing as a stem's
  // motion, but the angle it ends at turns the stem's effect knob (front = 0, behind = 1) instead
  // of moving the stem. ctl 'spatial' = FFT / presets; 'phone' / 'cam' = the turn those send
  // (this.phone, fed by the page); null = the knob rests at `base`. Nothing runs with no effect.
  class FxMotion extends StemMotion {
    constructor(stem, index, stemCount) {
      super(stem, index, stemCount);
      this.params = SSEffects.defaults(index, stemCount);
      this.knob = -1;          // last value given to the engine (-1: none yet)
      this.az = 0;             // the knob's angle, for the menu's dial
    }
    set(param, value) {
      const v = SSEffects.clean(param, value, this.stemCount);
      if (v === undefined) return;
      this.params[param] = Array.isArray(v) ? v.slice() : v;
      if (param === 'smoothing' || param === 'smoothingMode') {
        this.smoothingNow = this.params.smoothing;
        this.finalSmooth.k = this.smoothingNow;
      }
    }
    fftContributes() { return this.params.ctl === 'spatial' && super.fftContributes(); }
    tick(dt, engine, motion) {
      const p = this.params;
      if (!p.fx) return;
      this.tickCount++;
      let az;
      if (!p.ctl) {
        this.finalSmooth.snap(0);
        az = p.base;
      } else {
        const target = p.ctl === 'spatial' ? this._blend(this._sources(dt, engine, motion)) : this.phone;
        if (p.smoothingMode === 1 || p.smoothingMode === 2) { if (this.tickCount % 2 === 0) this._levelSmoothing(engine); }
        az = wrap180(this.finalSmooth.tick(target) + p.base);
      }
      this.az = az;
      const k = SSEffects.knobOf(az);
      if (Math.abs(k - this.knob) > 0.0005) { this.knob = k; engine.setFxKnob(this.stem, k); }
    }
  }

  class Motion {
    constructor(engine) {
      this.engine = engine;
      this.stems = {};
      this.fx = {};
      engine.stems.forEach((s, i) => {
        this.stems[s] = new StemMotion(s, i, engine.stems.length);
        // Until the first tick, show each stem at its home position rather
        // than piled up at 0 deg.
        this.stems[s].own = this.stems[s].effective = engine.geometry[s].azimuth;
        this.fx[s] = new FxMotion(s, i, engine.stems.length);
      });
      this.perf = SSPerform.defaults();                         // Perform's settings: not saved, a reload starts without it
      this.performer = new SSPerform.Perform(engine.stems);
      this.performOpened = false;                               // the Perform screen was opened: have the songs' beats ready
      this.timer = null; this.lastAt = 0;
      this.onTick = null;
    }
    start() {
      if (this.timer) return;
      this.lastAt = performance.now();
      this.timer = setInterval(() => this._tick(), TICK_MS);
    }
    _tick() {
      const now = performance.now();
      const dt = Math.min(0.25, (now - this.lastAt) / 1000);
      this.lastAt = now;
      this._songLevel = null;
      const engine = this.engine, P = this.performer;
      for (const s of engine.stems) {
        this.stems[s].speed = P.rate;
        this.stems[s].tick(dt, engine, engine.geometry[s].azimuth, this);
      }
      P.clock.tick(dt, now / 1000, this._beat());
      const over = P.tick(dt, this.perf, (s) => this.stems[s].own, (s) => this.stems[s].armed, this._upmixSource());
      for (const s of engine.stems) this.stems[s].finish(dt, engine, engine.geometry[s].azimuth, over[s]);
      engine.setRoom(P.room);
      engine.fadeTick();
      for (const s of engine.stems) this.fx[s].tick(dt, engine, this);
      if (this.instruments) this.instruments.tick(dt);           // their sound follows where their stem is now (synthweb.js)
      if (this.onTick) this.onTick();
    }

    /* ---- Perform (js/perform.js; on the rig: handlePerform and eventsTick in bridge/server.js) ---- */

    // { scene | amount | speed | room | fade | pad + down | pin + az | tap | auto | clear | watch }
    perform(msg) {
      this.performOpened = true;
      if (msg.tap) this.performer.clock.tap(performance.now() / 1000);
      if (msg.auto) this.performer.clock.auto();
      if (typeof msg.pin === 'string' && !this.stems[msg.pin]) return;
      SSPerform.apply(this.perf, msg);
    }
    performStatus() { return this.performer.status(this.perf); }
    // Upmix: where the stereo mix has a stem now (-1 left .. 1 right, null not known yet), for this tick. Live separate
    // measures it as it plays (livemotion.js); a song has each stem's Follow curve, worked out here at most one stem a
    // tick, so choosing Upmix never holds the page up. The rig's bridge does the same (upmixSource in server.js).
    _upmixSource() {
      if (this.perf.scene !== 'upmix') return null;
      const engine = this.engine;
      let budget = 1;
      return (s) => {
        const name = engine.heardSource(engine.stems.indexOf(s)), live = engine.liveMotion(name);
        if (live) return Math.max(-1, Math.min(1, live.curve(name, false, live.at(engine.ctx.currentTime) + BEAT_LEAD_MS / 1000 * SSLive.FPS) / 90));
        const song = engine.song;
        if (!song || !(song.duration > 0)) return null;
        if (!song.buffers[s]) return undefined;                // not in this song: not waited for (the rig: upmixSource)
        if (!song.curves['balance:' + s] && budget-- <= 0) return null;
        return SSPerform.mixAt(engine.curveOf(s, 'balance'), engine.position() + SSPerform.UPMIX_LEAD, song.duration);
      };
    }
    // Every stem goes from where it is heard now to where it belongs, in this many seconds (a setup fading in).
    glide(seconds) { this.performer.glide(seconds); }
    // The beat it keeps to: the separated sound's, or the playing song's once that has been analysed.
    _beat() {
      const engine = this.engine, live = engine.liveMotion('mix');
      if (live) {
        const b = live.beat(live.at(engine.ctx.currentTime) + BEAT_LEAD_MS / 1000 * SSLive.FPS);
        return b.bpm ? { bpm: b.bpm, phase: b.phase, from: 'live' } : null;
      }
      if (!engine.playing || !this.performOpened) return null;
      const entry = engine.beatsOf();
      return entry && entry.status === 'ready' && entry.data.song ? SSPerform.songBeat(entry.data.song.beats, engine.position() + BEAT_LEAD_MS / 1000) : null;
    }
    // Loudest stem right now, read once per tick however many stems use the whole mix as their beat.
    songLevel() {
      if (this._songLevel === null || this._songLevel === undefined) {
        let m = 0;
        for (const s of this.engine.stems) m = Math.max(m, this.engine.envDb(s));
        this._songLevel = m;
      }
      return this._songLevel;
    }
    setPhone(stem, rotateDeg) { this.stems[stem].phone = rotateDeg; }
    fireEvent(stem, type) { this.stems[stem].fireEvent(type, this.engine.geometry[stem].azimuth); }
    setArmed(stem, on) { this.stems[stem].armed = !!on; }
    setParam(stem, param, value) {
      this.stems[stem].set(param, value);
    }
    snapshot() {
      const o = {};
      for (const s in this.stems) o[s] = JSON.parse(JSON.stringify(this.stems[s].params));
      return o;
    }
    restore(snap) {
      for (const s in snap) if (this.stems[s]) for (const k in snap[s]) this.setParam(s, k, snap[s][k]);
    }
    // Effects (FxMotion): the turn a phone or the camera gives the knob, and its settings.
    setFxPhone(stem, deg) { this.fx[stem].phone = deg; }
    setFxParam(stem, param, value) { this.fx[stem].set(param, value); }
    fxSnapshot() {
      const o = {};
      for (const s in this.fx) o[s] = JSON.parse(JSON.stringify(this.fx[s].params));
      return o;
    }
  }

  Motion.peakTimes = peakTimes;   // for the panel's hint
  window.SSMotion = Motion;
})();
