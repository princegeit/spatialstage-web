// Audio engine: the Web Audio port of pd/spatialstage_live.pd's signal path
// (pd/generate_live_patch.py). Everything here is per-stem graph plumbing,
// output routing and transport; azimuth *decisions* (phone/fft/preset
// blending) live in motion.js and arrive through setAzimuth().
//
// Panner math is a 1:1 port of pd/stem_spatializer.pd, wrapped the way
// pd/stem_spatializer_stereo.pd wraps it: each stem's own L and R channels
// get their own panner chain, anchored half a width either side of the
// stem's azimuth, so the recorded stereo image rotates as a whole instead
// of collapsing to a point. Per chain, with s = sin(angle):
//   constant-power gains  gL = cos(t), gR = sin(t), t = (pi/2) * (s+1)/2
//   inter-aural delay     dL = 5 + 0.3*s ms, dR = 5 - 0.3*s ms
// The 5 ms base delay is Pd's delread~ minimum-latency offset; only the
// +-0.3 ms difference is audible. An optional 'hrtf' mode swaps that for a
// PannerNode with panningModel 'HRTF' - the browser's own head-related
// response (the Pd rig plays the same one, captured from the browser by
// pd/spatial/capture_browser_hrtf.js, in pd/spatial/hrtf-mix.pd).
//
// Output, as in the live patch:
//   stereo mix -> master volume -> L/R swap ─┐
//                                            ├─ crossfade -> speakers 1-2
//   quad mix   -> master volume ─────────────┘            -> speakers 3-4 (quad only)
//   5.1: quad front -> 1-2, centre (ticked stems) -> 3, sub (120 Hz low-pass) -> 4, quad rear -> 5-6
// The quad mix is pd/quad_pan.pd per chain: four speakers at -45, 45,
// -135, 135 degrees, gain cos(min(distance, 90)) each. Recording taps the
// stereo mix after the swap - what the headphones hear - as writesf~ does.
(function () {
  // (loop: a few bars going round, over in no time; the whole song starting over takes join. LOOP_AHEAD_S: how early the next round is set up.)
  const LOOP_AHEAD_S = 1.5, FADE = { song: 2.5, skip: 1.2, seek: 0.25, pause: 0.35, stop: 0.9, join: 0.4, loop: 0.03 }, CURVE = Float32Array.from({ length: 65 }, (_, i) => Math.sin(Math.PI / 2 * i / 64));
  const BASE_DELAY_S = 0.005;
  const ITD_S = 0.0003;
  const RAMP_TAU = 0.012;   // setTargetAtTime time constant; ~40 ms to settle, no clicks at 40 Hz updates
  const BRANCH_GAIN = 0.5;  // stereo build's per-branch gain, matches level with the mono build
  const REC_GAIN = 0.7;     // a recording: stems of several songs and effects can add up to more than one song has (the patch's REC_GAIN)
  const HALL_DRY = new Set(['bass', 'kick']);   // what stays out of the hall (setRoom) and the ambience (setAmbience)
  // Ambience to rears (setAmbience): the rig's spatial/ambience numbers (pd/spatial/generate_effects.py AMB_*).
  const AMB_HIP = 120, AMB_LOP = 7000, AMB_S = [0.012, 0.017], AMB_GAIN = 0.7071;
  const ENV_FRAME = 2048, ENV_HOP = 512, ENV_POINTS = 1000; // precompute_fft_envelope.py
  const SPEAKERS = [-45, 45, -135, 135];   // quad_pan.pd: FL, FR, RL, RR
  const SYSTEM_AUDIO = '__system__';        // setLive deviceId for "what the screen or a tab is playing"
  const TAB_AUDIO = '__tab__';              // setLive deviceId for one browser tab (a video), its own sound muted
  const isShared = (id) => id === SYSTEM_AUDIO || id === TAB_AUDIO;
  // Live separate (js/live.js) plays four stems. While it does, a drum part used as a motion's source stands for
  // the drums, guitar and piano for Other (the rig: SEP_STANDS_IN in bridge/server.js).
  const SEP_STEMS = ['vocals', 'drums', 'bass', 'other'];
  // A song that is separated while it plays (newOwn): its pieces overlap by so many samples; so many seconds of them are kept; so far ahead they are given to the browser.
  const OWN_XF = 1024, OWN_KEEP_S = (navigator.deviceMemory || 8) > 4 ? 390 : 150, OWN_SOON_S = 12;
  const STANDS_IN = { guitar: 'other', piano: 'other', kick: 'drums', snare: 'drums', toms: 'drums', hihat: 'drums', ride: 'drums', crash: 'drums' };

  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const quadGain = (angle, speaker) => Math.cos(Math.min(Math.abs(wrap180(angle - speaker)), 90) * Math.PI / 180);

  class Engine {
    constructor(stems, geometry) {
      this.stems = stems;
      this.geometry = geometry;            // { stem: { azimuth, width } }
      this.ctx = null;
      this.nodes = {};                     // per-stem graph
      this.panMode = 'pd';                 // 'pd' | 'hrtf'
      this.lrSwap = false;
      this.quad = false;                   // the speaker panners are playing (quad or 5.1)
      this.output = 'stereo';              // 'stereo' | 'quad' | '5.1' (the rig's address 31: 0 / 1 / 2)
      this.centre = {};                    // stem -> on the 5.1 centre speaker alone (the rig's 180+i)
      this.subLevel = 0.5;                 // 5.1 sub: every stem below 120 Hz, this loud (the rig's 39)
      this.volume = {}; this.muted = {}; this.solo = new Set();
      for (const s of stems) { this.volume[s] = 1; this.muted[s] = false; }
      this.fade = null;                    // { at, ms, from: { stem: gain } } while a setup fades in (setLevels)
      this.room = 0; this.hall = null;     // 0..1 and its nodes, built when it is first used (setRoom)
      this.masterVolume = 0.4; this.djGain = 1;
      this.leak = 0;                       // 0..1: how much of every stem also reaches every speaker equally
      this.ambience = 0; this.amb = null;  // 0..1: the mix's side to the rear pair, and its nodes (setAmbience)
      this.song = null;                    // { name, buffers: {stem: AudioBuffer}, duration, envelopes: {stem: Float32Array} }
      this.sources = null;
      this.playing = false;
      this.offset = 0; this.startedAt = 0;
      /* The tempo knob (setRate). Everything that says when a part of a song sounds is in the song's clock, which runs `rate`
         times as fast as the sound card's (at 1, and never changed, it is that clock): clock(), vof(a time of the card's),
         at(a time of the song's clock). Only what is given to the browser is in the card's. */
      this.rate = 1; this._c0 = 0; this._v0 = 0;
      this.going = new Set();              // the sources that run at the tempo
      this.stretch = null; this.stretchable = false;      // the pitch put back (js/pitchworklet.js), while the tempo is not 1
      this.next = null;                    // { song, onSwap, sources, when }: follows without a gap (queueSong)
      this.layerGain = { song: {}, live: {} };
      this.layers = {};                    // a player's name -> a sound along with the song (setLayer)
      this.loop = null; this.jumping = null; this.loopTimer = null;      // setLoop: what goes round, and the round that is set up
      this.routes = {};                    // input stem -> the stem its link and instrument are heard on (routeInput)
      this.onEnded = null;
      this.onStateChange = null;
      this.recorder = null;
      this.live = {};                      // stem -> { deviceId, pair, gain } of a live input in use
      this.inputs = new Map();             // deviceId -> { stream, source, splitter, channels }
      this.sep = null;                     // the running live separation: { unit, deviceId, pair, stem, merger } (separate)
      this.azimuth = {};
      for (const s of stems) this.azimuth[s] = geometry[s].azimuth;
      this.fxWanted = {};                  // stem -> { type, mix } (setEffect before the audio starts)
      this.fxKnob = {};                    // stem -> 0..1, the knob FxKnob turns
      this.band = {};                      // stem -> { on, lo, hi }: the band that moves (setBand)
      this.ownKeep = OWN_KEEP_S;
      this.rest = {};                      // stem -> where the still part of a banded stem sits: front centre
      for (const s of stems) this.rest[s] = 0;
    }

    // The AudioContext must be created/resumed from a user gesture on every
    // mobile browser, so this is called from a tap handler, not at load.
    async ensure() {
      if (this.ctx) { if (this.ctx.state !== 'running') await this.ctx.resume(); return this.ctx; }
      // iOS routes Web Audio through the ringer channel by default, so the
      // silent switch mutes the whole app; 'playback' makes it behave like a
      // music player instead (Safari 16.4+, ignored everywhere else).
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
      const ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
      this.ctx = ctx;
      this._buildOutput();
      for (const s of this.stems) this.nodes[s] = this._buildStem(s);
      try { await ctx.audioWorklet.addModule('js/pitchworklet.js'); this.stretchable = true; } catch (e) { this.stretchable = false; this.rate = 1; }
      this._correct();
      if (ctx.state !== 'running') await ctx.resume();
      return ctx;
    }

    vof(t) { return this._v0 + (t - this._c0) * this.rate; }
    at(v) { return this._c0 + (v - this._v0) / this.rate; }
    clock() { return this.vof(this.ctx.currentTime); }
    _track(src) { src.playbackRate.value = this.rate; this.going.add(src); src.addEventListener('ended', () => this.going.delete(src)); }
    // The song and all that plays along with it faster or slower, in tune as recorded. false: this browser cannot.
    setRate(r) {
      r = Math.round(Math.max(0.8, Math.min(1.25, Number(r) || 1)) * 1000) / 1000;
      if (!this.ctx) { this.rate = r; return true; }
      if (!this.stretchable) return false;
      if (r === this.rate) return true;
      this._disarmLoop(); this._disarmNext();      // (what was set up for later is set up again)
      const c = this.ctx.currentTime, v = this.vof(c); this._c0 = c; this._v0 = v; this.rate = r;
      for (const src of this.going) src.playbackRate.setValueAtTime(r, c);
      this._correct(); this._armNext();
      clearTimeout(this.rateTimer); this.rateTimer = setTimeout(() => this._reschedule(), 250);      // once the knob rests
      this._changed();
      return true;
    }
    // Sounds that are given to the browser piece by piece, or wait to begin, were timed for the tempo before.
    _reschedule() {
      if (!this.playing || !this.song) return;
      for (const s in this.layers) { const y = this.layers[s], b = y.buffer; if (b && (b.parts || (b.shift || 0) > this.position())) { this._stopLayer(y, 0.1); this._startLayer(y, 0.1); } }
      if (this.song.own && this.sources && this.sources.other && !this.held) { this._disarmLoop(); this._ownFrom(this.song); }
    }
    // The pitch corrector between what plays at the tempo (n.music) and the stem; at tempo 1 it is not in the way at all.
    _correct() {
      const ctx = this.ctx, want = this.rate !== 1 && this.stretchable, t = ctx.currentTime;
      const over = (to) => { for (const s of this.stems) { const n = this.nodes[s]; for (const [g, v] of [[n.direct.gain, 1 - to], [n.corr.gain, to]]) { g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(v, t + 0.08); } } };
      if (want) {
        clearTimeout(this.stretchOff); this.stretchOff = null;
        if (!this.stretch) {
          const N = this.stems.length, unit = this.stretch = new AudioWorkletNode(ctx, 'ss-pitch', { numberOfInputs: N, numberOfOutputs: N, outputChannelCount: new Array(N).fill(2) });
          this.stems.forEach((s, i) => { this.nodes[s].music.connect(unit, 0, i); unit.connect(this.nodes[s].corr, i, 0); });
          over(1);
        } else if (this.stretchOff === null) over(1);
        this.stretch.parameters.get('pitch').setValueAtTime(1 / this.rate, t);
      } else if (this.stretch && !this.stretchOff) {
        over(0);
        this.stretchOff = setTimeout(() => { const unit = this.stretch; this.stretch = null; this.stretchOff = null; unit.port.postMessage('end'); this.stems.forEach((s) => this.nodes[s].music.disconnect(unit)); unit.disconnect(); }, 200);
      }
    }

    _buildOutput() {
      const ctx = this.ctx;
      const g = (v, channels) => {
        const n = ctx.createGain(); n.gain.value = v;
        if (channels) { n.channelCount = channels; n.channelCountMode = 'explicit'; n.channelInterpretation = 'discrete'; }
        return n;
      };
      // The mixes, each with the DJ's fades (setDjGain). The master volume comes last, on the way to the
      // speakers (this.vol below, the patch's [*~] before dac~): a recording is made before it.
      this.master = g(this.djGain, 2);
      this.qmaster = g(this.djGain, 4);
      // 5.1 centre and sub, mono: each stem's mono mix at its level feeds both (n.mlev). The sub is
      // two 12 dB/oct low-passes at 120 Hz (the rig: two one-pole lop~ 120) x subLevel.
      this.cmaster = g(this.djGain, 1);
      this.subSum = g(1, 1);
      const lp = () => { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 120; f.Q.value = 0.707; return f; };
      const lp1 = lp(), lp2 = lp();
      this.smaster = g(this.djGain * this.subLevel, 1);
      this.subSum.connect(lp1); lp1.connect(lp2); lp2.connect(this.smaster);

      // L/R swap: L' = L(1-s) + Rs, R' = R(1-s) + Ls.
      const split = ctx.createChannelSplitter(2);
      this.master.connect(split);
      this.post = ctx.createChannelMerger(2);
      this.swap = { LL: g(1), RR: g(1), RL: g(0), LR: g(0) };
      split.connect(this.swap.LL, 0); this.swap.LL.connect(this.post, 0, 0);
      split.connect(this.swap.RL, 1); this.swap.RL.connect(this.post, 0, 0);
      split.connect(this.swap.RR, 1); this.swap.RR.connect(this.post, 0, 1);
      split.connect(this.swap.LR, 0); this.swap.LR.connect(this.post, 0, 1);

      // Stereo vs quad vs 5.1: speakers 1-2 crossfade from the stereo mix to the
      // quad front pair; 3-4 carry the quad rear pair in quad mode, the centre and
      // the sub in 5.1, where the rear pair moves to 5-6 (FL FR C LFE SL SR, the
      // order browsers and Windows use for 5.1).
      this.final = ctx.createChannelMerger(6);
      const postSplit = ctx.createChannelSplitter(2);
      this.post.connect(postSplit);
      this.stereoGate = [g(1), g(1)];
      this.stereoGate.forEach((n, k) => { postSplit.connect(n, k); n.connect(this.final, 0, k); });
      const qSplit = ctx.createChannelSplitter(4);
      this.qmaster.connect(qSplit);
      this.quadGate = [g(0), g(0), g(0), g(0)];
      this.quadGate.forEach((n, k) => { qSplit.connect(n, k); n.connect(this.final, 0, k); });
      this.rearGate = [g(0), g(0)];
      this.rearGate.forEach((n, k) => { qSplit.connect(n, 2 + k); n.connect(this.final, 0, 4 + k); });
      this.centreGate = g(0); this.cmaster.connect(this.centreGate); this.centreGate.connect(this.final, 0, 2);
      this.subGate = g(0); this.smaster.connect(this.subGate); this.subGate.connect(this.final, 0, 3);
      // 'discrete' so a stereo device keeps speakers 1-2 as they are rather
      // than folding 3-4 into them at half level.
      const dest = ctx.destination;
      try { dest.channelInterpretation = 'discrete'; } catch (e) {}
      this.vol = g(this.masterVolume, 6);
      this.final.connect(this.vol); this.vol.connect(dest);
    }

    _buildStem(stem) {
      const ctx = this.ctx;
      const n = { input: ctx.createGain(), split: ctx.createChannelSplitter(2), out: ctx.createGain(), chains: [] };
      // Live input (setLive) joins the stem's file audio here: this gain node is summed into n.input.
      // The two layers of a stem (setLayers, js/layers.js): the song's own, and what Live separate makes.
      n.songIn = ctx.createGain(); n.songIn.gain.value = this.layerGain.song[stem] === 0 ? 0 : 1; n.songIn.connect(n.music = ctx.createGain());
      n.direct = ctx.createGain(); n.music.connect(n.direct); n.direct.connect(n.input);
      n.corr = ctx.createGain(); n.corr.gain.value = 0; n.corr.connect(n.input);
      n.sepIn = ctx.createGain(); n.sepIn.gain.value = this.layerGain.live[stem] === 0 ? 0 : 1; n.sepIn.connect(n.input);
      n.liveGain = ctx.createGain(); n.liveGain.gain.value = 0;
      n.liveGain.channelCount = 2; n.liveGain.channelCountMode = 'explicit';
      n.liveGain.connect(n.input);
      n.input.channelCount = 2; n.input.channelCountMode = 'explicit';
      // Distance stage (sound events, js/events.js): Doppler delay -> low-pass -> gain, before the
      // panners so every output (classic, HRTF, quad) hears it - the Pd rig's spatial/dist-cue. At
      // rest it is no delay, 20 kHz and unity. The analysis taps below stay before it, so a stem
      // that an event pushes away does not then measure itself as quieter.
      n.dop = ctx.createDelay(0.5); n.dop.delayTime.value = 0;
      n.distLp = ctx.createBiquadFilter(); n.distLp.type = 'lowpass'; n.distLp.frequency.value = 20000; n.distLp.Q.value = 0.707;
      n.distGain = ctx.createGain(); n.distGain.gain.value = 1;
      // Effect stage (the Effects menu, js/effects.js): the stem's own audio -> its effect -> the
      // distance stage and panners, so the effect moves with the stem. With no effect it is one
      // unity gain; an effect's nodes are only built while it is chosen (setEffect).
      n.fxDry = ctx.createGain(); n.fxDry.gain.value = 1;
      n.fxOut = ctx.createGain(); n.fxOut.channelCount = 2; n.fxOut.channelCountMode = 'explicit';
      n.input.connect(n.fxDry); n.fxDry.connect(n.fxOut);
      n.fx = { type: 0, mix: 1, knob: this.fxKnob[stem] || 0, unit: null };
      n.fxOut.connect(n.dop); n.dop.connect(n.distLp); n.distLp.connect(n.distGain);
      // Band that moves (setBand, js/effects.js): n.full is the whole stem. Off, it reaches the
      // panners through n.bypass; on, only the band does, and the rest goes to a second, fixed
      // panner at front centre (_buildBand). The leak / centre / sub taps keep
      // reading the whole stem.
      n.full = ctx.createGain(); n.full.channelCount = 2; n.full.channelCountMode = 'explicit';
      n.distGain.connect(n.full);
      n.bypass = ctx.createGain(); n.bypass.gain.value = 1;
      n.full.connect(n.bypass); n.bypass.connect(n.split);
      n.band = null;
      n.dist = { gain: 1, cutoff: 20000, delayMs: 0 };
      // Level: BRANCH_GAIN * volume * (muted ? 0 : 1), ramped like Pd's line~ 20 ms.
      n.out.gain.value = BRANCH_GAIN;
      n.out.connect(this.master);
      // The quad mix of this stem, same level.
      n.qmerge = ctx.createChannelMerger(4);
      n.qout = ctx.createGain();
      n.qout.channelCount = 4; n.qout.channelCountMode = 'explicit'; n.qout.channelInterpretation = 'discrete';
      n.qout.gain.value = BRANCH_GAIN;
      n.qmerge.connect(n.qout); n.qout.connect(this.qmaster);

      // Analysis taps for motion.js's fft-source port: a mono sum of the
      // stem (Pd downmixes each stem before fft-source too), one wideband
      // time-domain analyser for pitch/onset/level, one bandpassed analyser
      // for the band-energy mode (bp~ 1000 4 -> env~).
      n.mono = ctx.createGain(); n.mono.channelCount = 1; n.mono.channelCountMode = 'explicit';
      n.input.connect(n.mono);
      n.analyser = ctx.createAnalyser(); n.analyser.fftSize = 2048; n.analyser.smoothingTimeConstant = 0;
      n.mono.connect(n.analyser);
      n.bp = ctx.createBiquadFilter(); n.bp.type = 'bandpass'; n.bp.frequency.value = 1000; n.bp.Q.value = 4;
      n.bandAnalyser = ctx.createAnalyser(); n.bandAnalyser.fftSize = 1024; n.bandAnalyser.smoothingTimeConstant = 0;
      n.mono.connect(n.bp); n.bp.connect(n.bandAnalyser);
      // Sound events (js/events.js) read three levels per stem: the mono mix and the same through a
      // 3 kHz high-pass and a 200 Hz low-pass - the Pd rig's [hip~ 3000]x2 / [lop~ 200]x2 -> env~.
      n.hiF = ctx.createBiquadFilter(); n.hiF.type = 'highpass'; n.hiF.frequency.value = 3000;
      n.loF = ctx.createBiquadFilter(); n.loF.type = 'lowpass'; n.loF.frequency.value = 200;
      n.hiAnalyser = ctx.createAnalyser(); n.hiAnalyser.fftSize = 2048; n.hiAnalyser.smoothingTimeConstant = 0;
      n.loAnalyser = ctx.createAnalyser(); n.loAnalyser.fftSize = 2048; n.loAnalyser.smoothingTimeConstant = 0;
      n.mono.connect(n.hiF); n.hiF.connect(n.hiAnalyser);
      n.mono.connect(n.loF); n.loF.connect(n.loAnalyser);

      // Leak (setLeak): the panned stem passes through n.dry (1 - leak); the leak path sums the stem's
      // two channels to mono and feeds every output equally (0.707 per ear, like a centred source), the
      // rig's spatial leak bus. Quad: the panner gains are scaled by (1 - leak) in _applyQuad and the
      // mono feed goes into all four speaker inputs of n.qmerge.
      n.dry = ctx.createGain(); n.dry.gain.value = 1 - this.leak;
      n.dry.connect(n.out);
      n.leakIn = ctx.createGain(); n.leakIn.channelCount = 1; n.leakIn.channelCountMode = 'explicit';
      n.fullSplit = ctx.createChannelSplitter(2);
      n.full.connect(n.fullSplit);
      n.fullSplit.connect(n.leakIn, 0); n.fullSplit.connect(n.leakIn, 1);
      n.leakSt = ctx.createGain(); n.leakSt.gain.value = this.leak * Math.SQRT1_2;
      n.leakIn.connect(n.leakSt); n.leakSt.connect(n.out);
      n.leakQ = ctx.createGain(); n.leakQ.gain.value = this.leak * Math.SQRT1_2;
      n.leakIn.connect(n.leakQ);
      for (let k = 0; k < 4; k++) n.leakQ.connect(n.qmerge, 0, k);
      // 5.1: the stem's mono mix at its level (_applyLevel) into the sub, and into the centre through
      // n.cen (_applyCentre: 1 - leak while the stem is on the centre, plus its share of the leak).
      n.mlev = ctx.createGain(); n.mlev.channelCount = 1; n.mlev.channelCountMode = 'explicit';
      n.mlev.gain.value = BRANCH_GAIN;
      n.leakIn.connect(n.mlev); n.mlev.connect(this.subSum);
      // The stem at its level, both channels, for the hall (setRoom).
      n.hallSend = ctx.createGain(); n.hallSend.channelCount = 2; n.hallSend.channelCountMode = 'explicit';
      n.hallSend.gain.value = BRANCH_GAIN;
      if (!HALL_DRY.has(stem)) n.full.connect(n.hallSend);
      n.cen = ctx.createGain(); n.cen.gain.value = 0;
      n.mlev.connect(n.cen); n.cen.connect(this.cmaster);
      const merger = ctx.createChannelMerger(2);
      merger.connect(n.dry);
      for (let c = 0; c < 2; c++) {
        const ch = {};
        // --- Pd-match chain: two delays + two gains ---
        ch.dL = ctx.createDelay(0.05); ch.dR = ctx.createDelay(0.05);
        ch.gL = ctx.createGain(); ch.gR = ctx.createGain();
        ch.dL.delayTime.value = BASE_DELAY_S; ch.dR.delayTime.value = BASE_DELAY_S;
        ch.pdIn = ctx.createGain();
        ch.pdIn.connect(ch.dL); ch.pdIn.connect(ch.dR);
        ch.dL.connect(ch.gL); ch.dR.connect(ch.gR);
        ch.gL.connect(merger, 0, 0); ch.gR.connect(merger, 0, 1);
        // --- HRTF chain ---
        ch.hrtfIn = ctx.createGain();
        ch.panner = ctx.createPanner();
        ch.panner.panningModel = 'HRTF'; ch.panner.distanceModel = 'inverse';
        ch.panner.refDistance = 1; ch.panner.rolloffFactor = 0;
        ch.hrtfIn.connect(ch.panner); ch.panner.connect(n.dry);
        // Mode select is just which input gain is open.
        ch.pdIn.gain.value = this.panMode === 'pd' ? 1 : 0;
        ch.hrtfIn.gain.value = this.panMode === 'hrtf' ? 1 : 0;
        n.split.connect(ch.pdIn, c); n.split.connect(ch.hrtfIn, c);
        // --- quad_pan.pd: one gain per speaker ---
        ch.quad = SPEAKERS.map((_, k) => { const q = ctx.createGain(); n.split.connect(q, c); q.connect(n.qmerge, 0, k); return q; });
        n.chains.push(ch);
      }
      this.nodes[stem] = n;
      this._applyCentre(stem, true);
      this._applyAzimuth(stem, this.azimuth[stem], true);
      this._applyLevel(stem, true);
      const w = this.fxWanted[stem];
      if (w && w.type) this._buildEffect(stem, w.type, w.mix);
      if (this.band[stem] && this.band[stem].on) this._applyBand(stem, true);
      return n;
    }

    /* ---------------- band that moves (js/effects.js BAND_*; the rig's spatial/stem-band) ---------------- */

    // Only lo..hi Hz of the stem follows its motion; the rest stays at front centre.
    // listen: 0 both parts, 1 the moving band alone, 2 the still rest alone.
    setBand(stem, on, lo, hi, listen) {
      this.band[stem] = { on: !!on, lo: Number(lo) || 250, hi: Number(hi) || 4000, listen: Number(listen) || 0 };
      if (this.ctx && this.nodes[stem]) this._applyBand(stem, false);
    }
    // Where the still part sits: the stem's position without its motion (motion.js, every tick).
    setRestAzimuth(stem, deg) {
      const a = wrap180(deg);
      if (Math.abs(a - this.rest[stem]) < 0.01) return;
      this.rest[stem] = a;
      const n = this.nodes[stem];
      if (n && n.band) this._applyRest(stem, false);
    }

    _applyBand(stem, immediate) {
      const n = this.nodes[stem], b = this.band[stem];
      if (!b || (!b.on && !n.band)) return;
      if (!n.band) this._buildBand(stem);
      const t = this.ctx.currentTime, on = b.on ? 1 : 0;
      const set = (param, v, tau) => immediate ? (param.value = v) : param.setTargetAtTime(v, t, tau || 0.02);
      const f = SSEffects.bandStages(b.lo, b.hi), nyq = this.ctx.sampleRate / 2;
      for (const h of n.band.hp) set(h.frequency, Math.min(nyq, f.hp), 0.03);
      for (const l of n.band.lp) set(l.frequency, Math.min(nyq, f.lp), 0.03);
      set(n.bypass.gain, 1 - on);
      set(n.band.move.gain, on * (b.listen === 2 ? 0 : 1));
      set(n.band.still.gain, on * (b.listen === 1 ? 0 : 1));
      this._applyRest(stem, immediate);
    }

    // The band (two Q 0.5 high-passes then two Q 0.5 low-passes, the rig's biquad~ x4), the rest
    // (the stem minus the band) and its panner: the classic gains + ITD and the quad gains, as
    // _applyAzimuth sets for the moving part, held at front centre.
    _buildBand(stem) {
      const ctx = this.ctx, n = this.nodes[stem];
      // Q 0.5 (critically damped); Web Audio reads a low/high-pass Q in dB, so 20 log10(0.5).
      const bq = (type) => { const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = -6.0206; return f; };
      const B = { hp: [bq('highpass'), bq('highpass')], lp: [bq('lowpass'), bq('lowpass')], chains: [] };
      n.full.connect(B.hp[0]); B.hp[0].connect(B.hp[1]); B.hp[1].connect(B.lp[0]); B.lp[0].connect(B.lp[1]);
      B.move = ctx.createGain(); B.move.gain.value = 0;
      B.lp[1].connect(B.move); B.move.connect(n.split);
      B.diff = ctx.createGain(); B.diff.channelCount = 2; B.diff.channelCountMode = 'explicit';
      B.neg = ctx.createGain(); B.neg.gain.value = -1;
      n.full.connect(B.diff); B.lp[1].connect(B.neg); B.neg.connect(B.diff);
      B.still = ctx.createGain(); B.still.gain.value = 0;
      B.diff.connect(B.still);
      const split = ctx.createChannelSplitter(2), merger = ctx.createChannelMerger(2);
      B.still.connect(split); merger.connect(n.dry);
      for (let c = 0; c < 2; c++) {
        const ch = { dL: ctx.createDelay(0.05), dR: ctx.createDelay(0.05), gL: ctx.createGain(), gR: ctx.createGain() };
        split.connect(ch.dL, c); split.connect(ch.dR, c);
        ch.dL.connect(ch.gL); ch.dR.connect(ch.gR);
        ch.gL.connect(merger, 0, 0); ch.gR.connect(merger, 0, 1);
        ch.quad = SPEAKERS.map((_, k) => { const q = ctx.createGain(); q.gain.value = 0; split.connect(q, c); q.connect(n.qmerge, 0, k); return q; });
        B.chains.push(ch);
      }
      n.band = B;
      this._applyRest(stem, true);
    }

    _applyRest(stem, immediate) {
      const n = this.nodes[stem], B = n.band;
      if (!B) return;
      const w = this.geometry[stem].width || 0, t = this.ctx.currentTime, deg = this.rest[stem];
      const set = (param, v) => immediate ? (param.value = v) : param.setTargetAtTime(v, t, RAMP_TAU);
      for (let c = 0; c < 2; c++) {
        const angle = deg + (c === 0 ? -w / 2 : w / 2);
        const s = Math.sin(angle * Math.PI / 180), theta = (s * 0.5 + 0.5) * Math.PI / 2, ch = B.chains[c];
        set(ch.gL.gain, Math.cos(theta));
        set(ch.gR.gain, Math.sin(theta));
        set(ch.dL.delayTime, BASE_DELAY_S + ITD_S * s);
        set(ch.dR.delayTime, BASE_DELAY_S - ITD_S * s);
        ch.quad.forEach((q, k) => set(q.gain, quadGain(angle, SPEAKERS[k]) * (1 - this.leak) * (this._centreOn(stem) ? 0 : 1)));
      }
    }

    /* ---------------- effects (the Effects menu, js/effects.js) ---------------- */

    // Which effect a stem plays (0 = none) and its mix 0..1. A change of effect crossfades over
    // about 60 ms and then takes the old one's nodes down.
    setEffect(stem, type, mix) {
      this.fxWanted[stem] = { type, mix };
      const n = this.nodes[stem];
      if (!n || !this.ctx) return;
      if (n.fx.type === type) { n.fx.mix = mix; this._applyFx(stem, false); return; }
      this._buildEffect(stem, type, mix);
    }

    // The knob, 0..1 (FxKnob, about 40 times a second).
    setFxKnob(stem, k) {
      this.fxKnob[stem] = k;
      const n = this.nodes[stem];
      if (!n || !this.ctx) return;
      n.fx.knob = k;
      this._applyFx(stem, false);
    }

    _buildEffect(stem, type, mix) {
      const ctx = this.ctx, n = this.nodes[stem], t = ctx.currentTime;
      const old = n.fx.unit;
      if (old) {
        old.out.gain.setTargetAtTime(0, t, 0.015);
        setTimeout(() => { try { old.stop(); } catch (e) {} }, 150);
      }
      const def = SSEffects.LIST[type];
      n.fx.type = type; n.fx.mix = mix;
      n.fx.unit = def && type ? this._effectUnit(def.key) : null;
      if (n.fx.unit) {
        n.input.connect(n.fx.unit.in);
        n.fx.unit.out.gain.value = 0;
        n.fx.unit.out.connect(n.fxOut);
        n.fx.unit.out.gain.setTargetAtTime(1, t, 0.015);
      }
      n.fxDry.gain.setTargetAtTime(n.fx.unit ? 0 : 1, t, 0.015);
      this._applyFx(stem, true);
    }

    _applyFx(stem, immediate) {
      const n = this.nodes[stem], u = n.fx.unit;
      if (!u) return;
      const p = SSEffects.params[u.key](n.fx.knob, n.fx.mix);
      u.set(p, this.ctx.currentTime, immediate);
    }

    // One effect: { key, in, out, set(params, t, immediate), stop() }. `in` takes the stem's two
    // channels; `out` (a gain the crossfade uses) carries dry * the stem + wet * the effect.
    _effectUnit(key) {
      const ctx = this.ctx;
      const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
      const ramp = (param, v, t, immediate, tau) => { if (immediate) param.value = v; else param.setTargetAtTime(v, t, tau || 0.02); };
      const u = { key, in: gain(1), out: gain(0), dry: gain(1), wet: gain(0), extra: [] };
      u.in.channelCount = 2; u.in.channelCountMode = 'explicit';
      u.in.connect(u.dry); u.dry.connect(u.out); u.wet.connect(u.out);
      let apply = () => {};
      if (key === 'reverb') {
        const conv = ctx.createConvolver();
        conv.buffer = this._reverbIr();
        u.in.connect(conv); conv.connect(u.wet);
      } else if (key === 'echo') {
        const d = ctx.createDelay(1); d.delayTime.value = SSEffects.ECHO_S;
        const fb = gain(0.2);
        u.in.connect(d); d.connect(fb); fb.connect(d); d.connect(u.wet);
        apply = (p, t, im) => ramp(fb.gain, p.feedback, t, im);
      } else if (key === 'flanger') {
        const d = ctx.createDelay(0.05);
        u.in.connect(d); d.connect(u.wet);
        apply = (p, t, im) => ramp(d.delayTime, p.delayMs / 1000, t, im, 0.03);
      } else if (key === 'phaser') {
        const aps = [0, 1, 2, 3].map(() => { const f = ctx.createBiquadFilter(); f.type = 'allpass'; f.Q.value = 0.5; return f; });
        u.in.connect(aps[0]); aps[0].connect(aps[1]); aps[1].connect(aps[2]); aps[2].connect(aps[3]); aps[3].connect(u.wet);
        apply = (p, t, im) => aps.forEach((f) => ramp(f.frequency, p.freq, t, im, 0.03));
      } else if (key === 'chorus') {
        // Both channels through a delay swung by one slow sine, the right one in the opposite phase.
        const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
        const lfo = ctx.createOscillator(); lfo.frequency.value = SSEffects.CHORUS_HZ;
        const depthL = gain(0), depthR = gain(0);
        u.in.connect(split);
        [0, 1].forEach((c) => {
          const d = ctx.createDelay(0.05); d.delayTime.value = SSEffects.CHORUS_MS / 1000;
          split.connect(d, c); d.connect(merge, 0, c);
          (c ? depthR : depthL).connect(d.delayTime);
        });
        lfo.connect(depthL); lfo.connect(depthR);
        merge.connect(u.wet);
        lfo.start();
        u.extra.push(lfo);
        apply = (p, t, im) => { ramp(depthL.gain, p.depthMs / 1000, t, im); ramp(depthR.gain, -p.depthMs / 1000, t, im); };
      } else if (key === 'lowpass' || key === 'highpass') {
        const f = ctx.createBiquadFilter(); f.type = key; f.Q.value = 0.707;
        u.in.connect(f); f.connect(u.wet);
        apply = (p, t, im) => ramp(f.frequency, p.freq, t, im, 0.02);
      } else if (key === 'drive') {
        // tanh(g * x): the shaper's curve is tanh(30 x) over -1..1, so the stem is scaled by g / 30 first.
        const pre = gain(1 / 30), post = gain(1), shaper = ctx.createWaveShaper();
        const curve = new Float32Array(4096);
        for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(30 * (i / (curve.length - 1) * 2 - 1));
        shaper.curve = curve; shaper.oversample = '2x';
        u.in.connect(pre); pre.connect(shaper); shaper.connect(post); post.connect(u.wet);
        apply = (p, t, im) => { ramp(pre.gain, p.pre / 30, t, im); ramp(post.gain, p.post, t, im); };
      } else if (key === 'crush') {
        // Rounds every sample to 2^(bits-1) steps a side: a staircase curve, redrawn when the bits move.
        let shaper = ctx.createWaveShaper(), bits = 0;
        u.in.connect(shaper); shaper.connect(u.wet);
        apply = (p) => {
          if (Math.abs(p.bits - bits) < 0.2) return;
          bits = p.bits;
          const q = Math.pow(2, bits - 1), curve = new Float32Array(8192);
          for (let i = 0; i < curve.length; i++) { const x = i / (curve.length - 1) * 2 - 1; curve[i] = Math.round(x * q) / q; }
          try { shaper.curve = curve; }
          catch (e) {   // a browser that sets a curve only once: swap in a new shaper
            const s2 = ctx.createWaveShaper(); s2.curve = curve;
            u.in.connect(s2); s2.connect(u.wet);
            u.in.disconnect(shaper); shaper.disconnect(); shaper = s2;
          }
        };
      } else if (key === 'djfilter') {
        const lp = ctx.createBiquadFilter(), hp = ctx.createBiquadFilter(); lp.type = 'lowpass'; hp.type = 'highpass'; lp.Q.value = hp.Q.value = 0.707; lp.frequency.value = 20000; hp.frequency.value = 20;
        u.in.connect(lp); lp.connect(hp); hp.connect(u.wet);
        apply = (p, t, im) => { ramp(lp.frequency, p.lp, t, im); ramp(hp.frequency, p.hp, t, im); };
      } else if (key === 'pingpong') {
        const both = gain(0.5), merge = ctx.createChannelMerger(2), left = ctx.createDelay(1), right = ctx.createDelay(1), over = gain(0.3), back = gain(0.3);
        both.channelCount = 1; both.channelCountMode = 'explicit'; left.delayTime.value = right.delayTime.value = SSEffects.ECHO_S;
        u.in.connect(both); both.connect(left); left.connect(over); over.connect(right); right.connect(back); back.connect(left);
        left.connect(merge, 0, 0); right.connect(merge, 0, 1); merge.connect(u.wet);
        apply = (p, t, im) => { ramp(over.gain, p.feedback, t, im); ramp(back.gain, p.feedback, t, im); };
      } else if (key === 'tremolo') {
        // A sine clipped into a soft square, between silent and full.
        const lfo = ctx.createOscillator(), square = ctx.createWaveShaper(), half = gain(0.5), chop = gain(0.5);
        square.curve = Float32Array.from({ length: 1025 }, (_, i) => Math.max(-1, Math.min(1, 3 * (i / 512 - 1))));
        lfo.connect(square); square.connect(half); half.connect(chop.gain); u.in.connect(chop); chop.connect(u.wet); lfo.start(); u.extra.push(lfo);
        apply = (p, t, im) => ramp(lfo.frequency, p.freq, t, im);
      } else if (key === 'ring') {
        const osc = ctx.createOscillator(), mod = gain(0);
        osc.connect(mod.gain); u.in.connect(mod); mod.connect(u.wet); osc.start(); u.extra.push(osc);
        apply = (p, t, im) => ramp(osc.frequency, p.freq, t, im);
      } else if (key === 'pitch') {
        // Two readers half a turn apart run through the last 50 ms, each faded out where it jumps back.
        const W = SSEffects.PITCH_S, n = Math.round(ctx.sampleRate), loop = (f) => { const b = ctx.createBuffer(1, n, ctx.sampleRate), y = b.getChannelData(0); for (let i = 0; i < n; i++) y[i] = f(i / n); return b; };
        const saw = loop((x) => x), win = loop((x) => Math.sin(Math.PI * x)), t0 = ctx.currentTime + 0.01, turns = [], reads = [];
        for (const at of [0, 0.5]) {
          const d = ctx.createDelay(W + 0.01), amp = gain(0), depth = gain(0);
          for (const [buf, to] of [[saw, depth], [win, amp.gain]]) { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = 0; s.connect(to); s.start(t0, at); turns.push(s); u.extra.push(s); }
          depth.connect(d.delayTime); u.in.connect(d); d.connect(amp); amp.connect(u.wet); reads.push({ d, depth });
        }
        apply = (p, t) => {
          const when = Math.max(t, t0);
          for (const s of turns) s.playbackRate.setValueAtTime(Math.abs(p.hz), when);
          for (const r of reads) { r.depth.gain.setValueAtTime(p.hz < 0 ? -W : W, when); r.d.delayTime.setValueAtTime(p.hz < 0 ? W + 0.001 : 0.001, when); }
        };
      }
      u.set = (p, t, immediate) => {
        ramp(u.dry.gain, p.dry, t, immediate);
        ramp(u.wet.gain, p.wet, t, immediate);
        ramp(u.wet.gain, p.wet, t, immediate);
        apply(p, t, immediate);
      };
      u.stop = () => {
        for (const o of u.extra) { try { o.stop(); } catch (e) {} }
        try { u.in.disconnect(); } catch (e) {}
        try { u.out.disconnect(); } catch (e) {}
      };
      return u;
    }

    // A 2.6 s stereo hall: decaying noise, a different draw per ear. Made once per audio context.
    _reverbIr() {
      if (this._ir) return this._ir;
      const sr = this.ctx.sampleRate, len = Math.round(sr * 2.6), pre = Math.round(sr * 0.012);
      const buf = this.ctx.createBuffer(2, len, sr);
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c);
        for (let i = pre; i < len; i++) {
          const t = (i - pre) / sr;
          d[i] = (Math.random() * 2 - 1) * Math.exp(-6.9 * t / 2.6) * Math.min(1, t / 0.02 + 0.3);
        }
      }
      this._ir = buf;
      return buf;
    }

    /* ---------------- the hall (the Perform screen's Room; the rig's address 260, spatial/room) ---------------- */

    // 0..1: a hall around every stem but bass and kick, at their own levels and under master volume, the same
    // in every output mode: it has no direction of its own. The level is on the way in, so the hall dies away
    // by itself when it is turned down; eight seconds later it is cut off and costs nothing.
    setRoom(v) {
      v = Math.max(0, Math.min(1, Number(v) || 0));
      if (!this.ctx || v === this.room) return;
      this.room = v;
      const h = this.prepareRoom();
      h.in.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03);
      clearTimeout(h.timer); h.timer = 0;
      if (v > 0) this._hallFeed(true); else h.timer = setTimeout(() => this._hallFeed(false), 8000);
    }
    _hallFeed(on) {
      if (this.hall.fed === on) return;
      this.hall.fed = on;
      for (const s of this.stems) { const n = this.nodes[s].hallSend; if (on) n.connect(this.hall.in); else n.disconnect(this.hall.in); }
    }
    // Its nodes (about 40 ms of work the first time: the Perform screen asks for them when it opens).
    prepareRoom() {
      if (this.hall || !this.ctx) return this.hall;
      const ctx = this.ctx, h = { in: ctx.createGain(), fed: false, timer: 0, rears: null };
      h.in.gain.value = 0; h.in.channelCount = 2; h.in.channelCountMode = 'explicit';
      const conv = this._hallConvolver();
      h.in.connect(conv);
      conv.connect(this.master);
      h.quad = ctx.createChannelMerger(4); h.quad.connect(this.qmaster);
      h.pair = (from, k) => {                // a pair of speakers, 3 dB down: the four together are as loud as the two ears
        const g = ctx.createGain(), split = ctx.createChannelSplitter(2); g.gain.value = Math.SQRT1_2;
        from.connect(g); g.connect(split); split.connect(h.quad, 0, k); split.connect(h.quad, 1, k + 1);
      };
      h.pair(conv, 0);
      this.hall = h;
      if (this.quad) this._hallRears();
      return h;
    }
    _hallRears() {                           // only speakers need them
      const h = this.hall;
      if (!h || h.rears) return;
      h.rears = this._hallConvolver();
      h.in.connect(h.rears); h.pair(h.rears, 2);
    }
    // Four different reverbs of 3.2 s (2.6 s at the top): left -> both ears, right -> both ears. Noise dying
    // away, through the rig's filters: two 160 Hz high-passes and a 5.5 kHz low-pass, 6 dB an octave each. Its
    // loudness is the rig's as well: about as loud as the stems themselves at full.
    _hallConvolver() {
      const sr = this.ctx.sampleRate, len = Math.round(sr * 3.3), pre = Math.round(sr * 0.012);
      const buf = this.ctx.createBuffer(4, len, sr);
      const pole = (hz) => 1 - Math.exp(-2 * Math.PI * hz / sr), kSplit = pole(2500), kHi = pole(160), kLo = pole(5500);
      const dLow = Math.exp(-6.91 / (3.2 * sr)), dTop = Math.exp(-6.91 / (2.6 * sr));
      for (let c = 0; c < 4; c++) {
        const d = buf.getChannelData(c);
        let aLow = 1, aTop = 1, split = 0, h1 = 0, h2 = 0, lo = 0, sum = 0;
        for (let i = pre; i < len; i++) {
          const x = Math.random() * 2 - 1, up = Math.min(1, (i - pre) / (0.015 * sr) + 0.25);
          split += kSplit * (x - split);
          let y = up * (split * aLow + (x - split) * aTop);
          aLow *= dLow; aTop *= dTop;
          h1 += kHi * (y - h1); y -= h1;
          h2 += kHi * (y - h2); y -= h2;
          lo += kLo * (y - lo);
          d[i] = lo; sum += lo * lo;
        }
        const g = Math.sqrt(0.457 / sum);      // as loud as the rig's, within 1 dB in every band from 160 Hz to 5 kHz
        for (let i = pre; i < len; i++) d[i] *= g;
      }
      const conv = this.ctx.createConvolver();
      conv.normalize = false;
      conv.buffer = buf;
      return conv;
    }

    /* ---------------- ambience to rears (the Output panel; the rig's address 261, spatial/ambience) ---------------- */

    // 0..1: the side of the mix - (L - R) of every stem but bass and kick, at its level - to the rear pair
    // alone, in quad and 5.1. The room and reverb a stereo recording keeps there end up around the listener,
    // whatever motion does; a sound in the middle never reaches the rears. Two one-pole 120 Hz high-passes
    // and a 7 kHz low-pass with the rig's hip~ / lop~ coefficients, then 12 ms to the rear left and 17 ms,
    // inverted, to the rear right. Built when first used; unfed 200 ms after 0 or headphones.
    setAmbience(v) {
      this.ambience = Math.max(0, Math.min(1, Number(v) || 0));
      if (this.ctx) this._applyAmbience();
    }
    _applyAmbience() {
      const on = this.ambience > 0 && this.quad;
      if (!on && !this.amb) return;
      const a = this.amb || this._buildAmbience();
      a.level.gain.setTargetAtTime(on ? this.ambience * AMB_GAIN : 0, this.ctx.currentTime, 0.007);
      clearTimeout(a.timer); a.timer = 0;
      if (on) this._ambFeed(true); else a.timer = setTimeout(() => this._ambFeed(false), 200);
    }
    _ambFeed(on) {
      const a = this.amb;
      if (a.fed === on) return;
      a.fed = on;
      for (const s of this.stems) {
        if (HALL_DRY.has(s)) continue;
        const n = this.nodes[s].hallSend;
        if (on) n.connect(a.in); else n.disconnect(a.in);
      }
    }
    _buildAmbience() {
      const ctx = this.ctx, sr = ctx.sampleRate, a = { fed: false, timer: 0 };
      a.in = ctx.createGain(); a.in.channelCount = 2; a.in.channelCountMode = 'explicit';
      const split = ctx.createChannelSplitter(2), minus = ctx.createGain();
      minus.gain.value = -1;
      a.level = ctx.createGain(); a.level.gain.value = 0;
      a.level.channelCount = 1; a.level.channelCountMode = 'explicit';
      a.in.connect(split); split.connect(a.level, 0); split.connect(minus, 1); minus.connect(a.level);
      const hc = Math.min(1, Math.max(0, 1 - AMB_HIP * 2 * 3.14159 / sr)), norm = 0.5 * (1 + hc);
      const lc = Math.min(1, Math.max(0, AMB_LOP * 2 * 3.14159 / sr));
      const hip = () => ctx.createIIRFilter([norm, -norm], [1, -hc]);
      const chain = [hip(), hip(), ctx.createIIRFilter([lc], [1, -(1 - lc)])];
      let last = a.level;
      for (const f of chain) { last.connect(f); last = f; }
      const out = ctx.createChannelMerger(4);
      AMB_S.forEach((s, k) => {
        const d = ctx.createDelay(0.05); d.delayTime.value = s;
        const g = ctx.createGain(); g.gain.value = k ? -1 : 1;
        last.connect(d); d.connect(g); g.connect(out, 0, 2 + k);
      });
      out.connect(this.qmaster);
      return (this.amb = a);
    }

    setPanMode(mode) {
      this.panMode = mode;
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      for (const s of this.stems) for (const ch of this.nodes[s].chains) {
        ch.pdIn.gain.setTargetAtTime(mode === 'pd' ? 1 : 0, t, 0.02);
        ch.hrtfIn.gain.setTargetAtTime(mode === 'hrtf' ? 1 : 0, t, 0.02);
      }
    }

    // Leak 0..1 (the rig's address 37): every stem also plays equally from every speaker, v of the
    // way (0 = purely panned, 1 = every speaker hears the same mono mix of the stems).
    setLeak(v) {
      this.leak = Math.max(0, Math.min(1, Number(v) || 0));
      if (!this.ctx) return;
      const t = this.ctx.currentTime;
      for (const s of this.stems) {
        const n = this.nodes[s];
        n.dry.gain.setTargetAtTime(1 - this.leak, t, 0.02);
        n.leakSt.gain.setTargetAtTime(this.leak * Math.SQRT1_2, t, 0.02);
        n.leakQ.gain.setTargetAtTime(this.leak * Math.SQRT1_2, t, 0.02);
        this._applyCentre(s, false);
        this._applyQuad(s, this.azimuth[s], false);
      }
    }

    // L/R swap (the rig's address 30), ramped like its 20 ms line~.
    setLrSwap(on) {
      this.lrSwap = !!on;
      if (!this.ctx) return;
      const t = this.ctx.currentTime, s = this.lrSwap ? 1 : 0;
      this.swap.LL.gain.setTargetAtTime(1 - s, t, 0.007); this.swap.RR.gain.setTargetAtTime(1 - s, t, 0.007);
      this.swap.RL.gain.setTargetAtTime(s, t, 0.007); this.swap.LR.gain.setTargetAtTime(s, t, 0.007);
    }

    // How many speakers the output device offers (after ensure()).
    get maxChannels() { return this.ctx ? this.ctx.destination.maxChannelCount : 2; }
    get quadSupported() { return this.maxChannels >= 4; }
    get surroundSupported() { return this.maxChannels >= 6; }

    // Speaker output (the rig's address 31): 'stereo' (headphones), 'quad' (four
    // speakers) or '5.1' (front pair, centre, sub, rear pair). False if the device the
    // browser is playing to has too few channels - browsers only expose what the OS
    // reports for the default output (Windows: the speaker setup of the device).
    setOutput(mode) {
      if (!['stereo', 'quad', '5.1'].includes(mode)) mode = 'stereo';
      const need = mode === '5.1' ? 6 : mode === 'quad' ? 4 : 2;
      if (need > 2 && this.ctx && this.maxChannels < need) return false;
      const before = this.output;
      this.output = mode;
      this.quad = mode !== 'stereo';
      if (!this.ctx) return true;
      const dest = this.ctx.destination;
      if (need > dest.channelCount) {
        try { dest.channelCount = need; } catch (e) { this.output = before; this.quad = before !== 'stereo'; return false; }
      }
      for (const s of this.stems) { this._applyCentre(s, false); if (this.quad) this._applyQuad(s, this.azimuth[s], false); }
      if (this.quad) this._hallRears();
      this._applyAmbience();
      const t = this.ctx.currentTime, q = this.quad ? 1 : 0, f = mode === '5.1' ? 1 : 0;
      const ramp = (n, v) => n.gain.setTargetAtTime(v, t, 0.007);
      this.stereoGate.forEach((n) => ramp(n, 1 - q));
      this.quadGate.forEach((n, k) => ramp(n, k < 2 ? q : q * (1 - f)));
      this.rearGate.forEach((n) => ramp(n, f));
      ramp(this.centreGate, f); ramp(this.subGate, f);
      // Down to the channels the mode needs once the ramp is over, so a stereo
      // device is not left driving four or six.
      if (need < dest.channelCount) setTimeout(() => { if (this.output === mode) { try { dest.channelCount = need; } catch (e) {} } }, 100);
      return true;
    }
    setQuad(on) { return this.setOutput(on ? 'quad' : 'stereo'); }

    // 5.1: the stem plays from the centre speaker alone instead of the panned speakers.
    setCentre(stem, on) {
      this.centre[stem] = !!on;
      if (!this.ctx || !this.nodes[stem]) return;
      this._applyCentre(stem, false);
      this._applyQuad(stem, this.azimuth[stem], false);
    }
    _centreOn(stem) { return this.output === '5.1' && !!this.centre[stem]; }
    _applyCentre(stem, immediate) {
      const n = this.nodes[stem];
      if (!n) return;
      const v = (this._centreOn(stem) ? 1 - this.leak : 0) + this.leak * Math.SQRT1_2;
      if (immediate) n.cen.gain.value = v; else n.cen.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    }
    setSubLevel(v) {
      this.subLevel = Math.max(0, Math.min(1, Number(v) || 0));
      if (this.ctx) this.smaster.gain.setTargetAtTime(this.djGain * this.subLevel, this.ctx.currentTime, 0.02);
    }

    // Absolute azimuth in degrees, 0 = front, +90 = right, +-180 = behind.
    setAzimuth(stem, deg) {
      const a = wrap180(deg);
      // motion.js calls this every tick for every stem; skip the automation
      // scheduling when nothing moved.
      if (Math.abs(a - this.azimuth[stem]) < 0.01 && this.nodes[stem]) return;
      this.azimuth[stem] = a;
      if (this.ctx) this._applyAzimuth(stem, a, false);
    }

    _applyAzimuth(stem, deg, immediate) {
      const n = this.nodes[stem];
      const w = this.geometry[stem].width || 0;
      const t = this.ctx.currentTime;
      for (let c = 0; c < 2; c++) {
        const angle = deg + (c === 0 ? -w / 2 : w / 2);
        const rad = angle * Math.PI / 180;
        const s = Math.sin(rad);
        const theta = (s * 0.5 + 0.5) * Math.PI / 2;
        const ch = n.chains[c];
        const set = (param, v) => immediate ? (param.value = v) : param.setTargetAtTime(v, t, RAMP_TAU);
        set(ch.gL.gain, Math.cos(theta));
        set(ch.gR.gain, Math.sin(theta));
        set(ch.dL.delayTime, BASE_DELAY_S + ITD_S * s);
        set(ch.dR.delayTime, BASE_DELAY_S - ITD_S * s);
        // Listener faces -Z in Web Audio; our 0 deg is straight ahead.
        const px = Math.sin(rad), pz = -Math.cos(rad);
        if (ch.panner.positionX) { set(ch.panner.positionX, px); set(ch.panner.positionZ, pz); }
        else ch.panner.setPosition(px, 0, pz);
      }
      if (this.quad || immediate) this._applyQuad(stem, deg, immediate);
    }

    _applyQuad(stem, deg, immediate) {
      const n = this.nodes[stem];
      const w = this.geometry[stem].width || 0;
      const t = this.ctx.currentTime;
      for (let c = 0; c < 2; c++) {
        const angle = deg + (c === 0 ? -w / 2 : w / 2);
        n.chains[c].quad.forEach((q, k) => {
          const v = quadGain(angle, SPEAKERS[k]) * (1 - this.leak) * (this._centreOn(stem) ? 0 : 1);
          if (immediate) q.gain.value = v; else q.gain.setTargetAtTime(v, t, RAMP_TAU);
        });
      }
      if (n.band && !immediate) this._applyRest(stem, false);
    }

    // Can this stem be making a sound right now: the song, an external input, its online audio, Live separate.
    // instrument(stem), given by the page: is the synthesiser on it sounding (synthweb.js).
    sounding(stem) { return this.playing || !!this.live[stem] || this.sepFeeds(stem) || (this.onlinePlaying(stem) && !this.sepTakes(stem)) || (!!this.instrument && this.instrument(stem)) || Object.keys(this.routes).some((j) => this.routes[j] === stem && (this.onlinePlaying(j) || (!!this.instrument && this.instrument(j)))); }

    // RMS of the newest 512 samples of the stem's own (pre-fader) mono mix,
    // as env~ reports it: dB with 100 = full scale, 0 for silence. Read once
    // a motion tick however many ask.
    envDb(stem) {
      const n = this.nodes[stem];
      if (!n || !this.sounding(stem)) return 0;
      const now = performance.now();
      if (now - n.envAt < 10) return n.env;
      n.envAt = now;
      return (n.env = this._readEnv(n));
    }
    _readEnv(n) {
      if (!this._meterBuf) this._meterBuf = new Float32Array(n.analyser.fftSize);
      n.analyser.getFloatTimeDomainData(this._meterBuf);
      // The analyser window is oldest-first; the newest 512 samples are the tail.
      const b = this._meterBuf, from = b.length - 512;
      let e = 0;
      for (let i = from; i < b.length; i++) e += b[i] * b[i];
      return Math.max(0, 100 + 20 * Math.log10(Math.sqrt(e / 512) + 1e-9));
    }

    // The three readings the sound-event detector uses, env~ dB over the newest 2048 samples (about
    // the rig's env~ 4096 window with its half-window hop): { level, hi, lo }, or null when silent
    // (stopped, nothing live).
    featuresOf(stem) {
      const n = this.nodes[stem];
      if (!n || !this.sounding(stem)) return null;
      if (!this._featBuf) this._featBuf = new Float32Array(2048);
      const b = this._featBuf;
      const db = (an) => {
        an.getFloatTimeDomainData(b);
        let e = 0;
        for (let i = 0; i < b.length; i++) e += b[i] * b[i];
        return Math.max(0, 100 + 20 * Math.log10(Math.sqrt(e / b.length) + 1e-9));
      };
      return { level: db(n.analyser), hi: db(n.hiAnalyser), lo: db(n.loAnalyser) };
    }

    // Distance cues from js/events.js: { gain, cutoff (Hz), delayMs }. Glided (Doppler a little
    // slower, so a changing distance bends the pitch instead of stepping it).
    setDistance(stem, cue) {
      const n = this.nodes[stem];
      if (!n || !this.ctx) return;
      const d = n.dist, t = this.ctx.currentTime;
      if (Math.abs(cue.gain - d.gain) > 0.002) { n.distGain.gain.setTargetAtTime(cue.gain, t, 0.03); d.gain = cue.gain; }
      if (Math.abs(cue.cutoff - d.cutoff) > 5) { n.distLp.frequency.setTargetAtTime(cue.cutoff, t, 0.03); d.cutoff = cue.cutoff; }
      if (Math.abs(cue.delayMs - d.delayMs) > 0.01) { n.dop.delayTime.setTargetAtTime(Math.min(480, cue.delayMs) / 1000, t, 0.05); d.delayMs = cue.delayMs; }
    }

    // 0..1 meter value for the UI: envDb on a -60..0 dB scale, times the
    // stem's fader and mute.
    levelOf(stem) {
      const v = (this.envDb(stem) - 40) / 60;
      return Math.max(0, Math.min(1, v)) * (this.silent(stem) ? 0 : this.volume[stem]);
    }

    setVolume(stem, v) { this.volume[stem] = v; this._unfade(stem); if (this.ctx) this._applyLevel(stem, false); }
    setMuted(stem, m) { this.muted[stem] = !!m; this._unfade(stem); if (this.ctx) this._applyLevel(stem, false); }
    // Muted, or something else is soloed and this stem is not.
    silent(stem) { return !!this.muted[stem] || (this.solo.size > 0 && !this.solo.has(stem)); }
    setSolo(stems) {
      this.solo = new Set(stems);
      this.fade = null;
      if (this.ctx) for (const s in this.nodes) if (this.nodes[s]) this._applyLevel(s, false);
    }
    // Every stem's fader and mute at once, as a setup has them ({ stem: { volume, muted } }), over this many
    // seconds from what is heard now. A stem whose fader, mute or solo is touched meanwhile is out of the
    // fade. (The rig: fadeGains in bridge/server.js.)
    setLevels(stems, seconds) {
      const from = {};
      for (const s of this.stems) from[s] = this._gainNow(s);
      for (const s in stems) { this.volume[s] = stems[s].volume; this.muted[s] = !!stems[s].muted; }
      this.fade = seconds > 0.03 ? { at: performance.now(), ms: seconds * 1000, from } : null;
      if (this.ctx) for (const s of this.stems) this._applyLevel(s, false);
    }
    _unfade(stem) { if (this.fade) delete this.fade.from[stem]; }
    _gain(stem) { return this.silent(stem) ? 0 : this.volume[stem]; }
    _gainNow(stem) {
      const to = this._gain(stem), from = this.fade ? this.fade.from[stem] : undefined;
      return from === undefined ? to : from + (to - from) * Math.min(1, (performance.now() - this.fade.at) / this.fade.ms);
    }
    fadeTick() {                             // motion.js, every tick
      if (!this.fade || !this.ctx) return;
      const over = performance.now() - this.fade.at >= this.fade.ms, from = this.fade.from;
      if (over) this.fade = null;
      for (const s in from) if (from[s] !== this._gain(s)) this._applyLevel(s, false);
    }
    _applyLevel(stem, immediate, tc = 0.02) {
      const g = BRANCH_GAIN * this._gainNow(stem), n = this.nodes[stem];
      for (const p of [n.out.gain, n.qout.gain, n.mlev.gain, n.hallSend.gain]) {
        if (immediate) p.value = g; else p.setTargetAtTime(g, this.ctx.currentTime, tc);
      }
    }
    // The DJ's fades (js/dj.js), on top of the master volume; they are on a recording, too.
    setDjGain(g) {
      this.djGain = g;
      if (!this.ctx) return;
      for (const n of [this.master, this.qmaster, this.cmaster]) n.gain.setTargetAtTime(g, this.ctx.currentTime, 0.02);
      this.smaster.gain.setTargetAtTime(g * this.subLevel, this.ctx.currentTime, 0.02);
    }
    setMasterVolume(v) {
      this.masterVolume = v;
      if (this.ctx) this.vol.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    }

    /* ---------------- song loading ---------------- */

    // song: { name, sampleRate, stems: { stem: [Float32Array L, Float32Array R] } }
    // What plays goes on until this one is there, and then gives way to it (play, over FADE.song).
    async loadSong(song, still) {
      await this.ensure(); if (still && !still()) return null;
      const buffers = {};
      let duration = 0;
      for (const s of this.stems) {
        const pair = song.stems[s];
        if (!pair) continue; // unmapped slot stays silent
        const frames = pair[0].length;
        const buf = this.ctx.createBuffer(2, frames, song.sampleRate);
        buf.copyToChannel(pair[0], 0); buf.copyToChannel(pair[1], 1);
        buffers[s] = buf;
        duration = Math.max(duration, frames / song.sampleRate);
        // Drop the decoded copy as soon as it is in an AudioBuffer, so a long
        // multichannel song does not sit in memory twice while the rest copy.
        delete song.stems[s];
      }
      // Envelopes are filled in by envelopeOf() the first time precalc mode
      // asks for one - most songs never use it, and computing them all up
      // front cost a noticeable pause on every load.
      this._leave();
      this.song = { name: song.name, buffers, duration, envelopes: {}, curves: {}, beats: null };
      this.offset = 0;
      this._changed();
      return this.song;
    }

    // Forget the current song (and its buffers).
    unload() { this._leave(FADE.join); this.song = null; this._changed(); }
    // Out of the song there is, for another one: it fades away by itself, and the next play() comes up under it.
    _leave(sec = FADE.song) {
      const on = this.playing;
      this._loopOfSong();
      this._disarmNext(); this.next = null;
      for (const s in this.layers) this.setLayer(s, null, on ? sec : 0);
      this._stopSources(on ? sec : 0);
      this.playing = false; this.held = false; this.offset = 0; this._under = on ? sec : 0;
    }
    /* Another song is being read, which takes a while: what plays must neither end meanwhile nor take the memory that one
       needs. Of a big song only the piece that can still be heard is kept (from song.base on), and what is kept goes round. */
    hold(keep = 90) {
      if (!this.playing || !this.song || this.held || this.next) return;
      this._disarmLoop(); this.held = true;
      const song = this.song, sr = this.ctx.sampleRate, bufs = Object.values(song.buffers); let bytes = 0; for (const b of bufs) bytes += b.length * 8;
      if (bytes > 2e8 && song.base === undefined && song.duration > keep + 30) {
        const when = Math.ceil((this.ctx.currentTime + 0.4) * sr) / sr, at = this.offset + this.vof(when) - this.startedAt, from = Math.floor(Math.max(0, Math.min(at, song.duration - 20)) * sr) / sr, cut = {};
        for (const s in song.buffers) {
          const b = song.buffers[s], a = Math.min(b.length, Math.round(from * b.sampleRate)), n = Math.max(1, Math.min(b.length - a, Math.round(keep * b.sampleRate))), q = this.ctx.createBuffer(2, n, b.sampleRate);
          for (let ch = 0; ch < 2; ch++) q.copyToChannel(b.getChannelData(Math.min(ch, b.numberOfChannels - 1)).subarray(a, a + n), ch); cut[s] = q;
        }
        if (when > this.ctx.currentTime + 0.01) {
          song.buffers = cut; song.base = from;
          const old = this.sources; for (const s in old) { old[s].onended = null; try { old[s].stop(when); } catch (e) {} }
          this.sources = this._startSources(song, this.vof(when), at);
        }
      }
      for (const s in this.sources) { this.sources[s].onended = null; this.sources[s].loop = true; }
    }
    // That song could not be read: this one simply plays on.
    unhold() { if (!this.held) return; this.held = false; if (this.sources) { for (const s in this.sources) this.sources[s].loop = false; this._watchEnd(); } }

    // Stems the loaded song has audio for.
    hasStem(stem) { const song = this.song; return !!song && !!(song.buffers[stem] || (song.own && song.own.on && SEP_STEMS.includes(stem))); }

    // Put (or replace) one stem's audio in the loaded song, live: if the song
    // is playing, that stem carries on from the current position with the new
    // audio. Lasts until the song is loaded again.
    setStemAudio(stem, pair, sampleRate) {
      if (!this.song || !this.ctx) return false;
      this._disarmLoop();
      if (this.song.own) { this.ownOn(this.song.own, false); this.song.own = null; }
      const buf = this.ctx.createBuffer(2, pair[0].length, sampleRate);
      buf.copyToChannel(pair[0], 0); buf.copyToChannel(pair[1], 1);
      const song = this.song;
      song.buffers[stem] = buf;
      delete song.envelopes[stem];
      for (const k of Object.keys(song.curves)) if (k.endsWith(':' + stem)) delete song.curves[k];
      song.beats = null;   // re-analysed the next time Beat steps asks
      song.duration = Math.max(song.duration, buf.duration);
      if (this.playing && this.sources) {
        const old = this.sources[stem];
        if (old) this._letGo(old, 0.05);
        this.sources[stem] = this._voice(buf, this.nodes[stem].songIn, this.clock(), Math.min(this.position(), buf.duration), 0.05);
        // the song ends with its longest stem, which may now be another one
        for (const s in this.sources) this.sources[s].onended = null;
        this._watchEnd();
      }
      this._changed();
      return true;
    }

    envelopeOf(stem) {
      const song = this.song;
      if (!this.hasStem(stem)) return null;
      if (!song.envelopes[stem]) { const h = this._heard(song, stem); song.envelopes[stem] = computeEnvelope(h.L, h.R); }
      return song.envelopes[stem];
    }

    // The sound of one of its stems, to be analysed. Of a song that is being separated all of it stands in, until that is done.
    _heard(song, stem) {
      const own = song.own, mine = own && own.on && SEP_STEMS.includes(stem), buf = song.buffers[stem] || (mine && song.buffers.other);
      if (!mine || !own.done) return { L: buf.getChannelData(0), R: buf.getChannelData(buf.numberOfChannels > 1 ? 1 : 0), rate: buf.sampleRate };
      const n = Math.max(...own.parts.map((p) => p.at + p.n)), [L, R] = [0, 1].map((c) => { const y = new Float32Array(n); for (const p of own.parts) { const x = p.x[stem][c], { at } = p; for (let i = 0; i < x.length; i++) y[at + i] += x[i] / 32768; } return y; }); return { L, R, rate: own.rate };
    }

    // Follow / Sections curves (curves.js), same 0..1 table format and the
    // same lazy per-song cache as the envelope above.
    curveOf(stem, kind) {
      const song = this.song;
      if (!this.hasStem(stem)) return null;
      const key = kind + ':' + stem;
      if (!song.curves[key]) {
        const { L, R, rate } = this._heard(song, stem);
        song.curves[key] = kind === 'balance' ? SSCurves.balance(L, R) : SSCurves.sections(L, R, rate).curve;
      }
      return song.curves[key];
    }

    // Beat steps (beats.js): { status: 'analysing' | 'ready' | 'error', progress, data }, started
    // the first time a stem in that mode asks and kept for the song. Done in the page, stem by
    // stem with a pause between slices so playback and the UI stay smooth; a song takes a few
    // seconds. data is the shape the rig's .beats.json has: { stems, song }.
    beatsOf() {
      const song = this.song;
      if (!song) return null;
      if (!song.beats) {
        song.beats = { status: 'analysing', progress: 0, data: null, message: '' };
        this._analyseBeats(song, song.beats);
      }
      return song.beats;
    }

    async _analyseBeats(song, entry) {
      const pause = () => new Promise((r) => setTimeout(r, 0));
      try {
        const own = song.own && song.own.on, apart = own && song.own.done, names = apart ? SEP_STEMS : this.stems.filter((s) => song.buffers[s]);
        if (!names.length) throw new Error('no stems loaded');
        const CH = 1 << 17, mono = new Float32Array(CH), onsets = [];
        for (let si = 0; si < names.length; si++) {
          const { L, R, rate } = this._heard(song, names[si]);
          const o = new SSBeats.OnsetEnvelope(rate);
          for (let off = 0; off < L.length; off += CH) {
            const m = Math.min(CH, L.length - off);
            for (let i = 0; i < m; i++) mono[i] = (L[off + i] + R[off + i]) * 0.5;
            o.push(mono.subarray(0, m));
            if (((off / CH) & 3) === 3) {
              entry.progress = Math.round(100 * (si + off / L.length) / names.length);
              this._changed();
              await pause();
              if (this.song !== song || (song.beats !== entry && song.renew !== entry)) return;   // another song, or a stem was swapped
            }
          }
          onsets.push(o);
          await pause();
        }
        entry.data = SSBeats.describeSong(onsets, names);
        if (own && !apart) for (const s of SEP_STEMS) entry.data.stems[s] = entry.data.stems[s] || entry.data.stems.other;
        entry.status = 'ready'; if (song.renew === entry) { song.beats = entry; song.renew = null; }
      } catch (e) {
        entry.status = 'error'; entry.message = e.message || String(e);
      }
      entry.progress = 100;
      this._changed();
    }

    /* ---------------- live input ---------------- */

    // A sound input (microphone, line-in, a virtual cable, a USB interface) added to a stem, on top of
    // whatever the stem's file plays - the web app's version of the rig's EXT option (address 100+i).
    // deviceId '' is the browser's default input; pair 0 switches it off, 1..4 = the device's channels
    // 1-2 ... 7-8 (a mono device feeds both sides). Echo cancellation, noise suppression and automatic
    // gain are off: they are made for calls and would mangle music. Needs a tap/click (permission).
    // Resolves with { channels } of the device, or throws (permission refused, no such device).
    // fresh: ask the browser again even if that device is already open (pick another tab); the one before goes on
    // until there is a new one.
    async setLive(stem, { deviceId = '', pair = 0, gain = 1, fresh = false } = {}) {
      await this.ensure();
      const n = this.nodes[stem];
      if (!n) throw new Error('no such stem: ' + stem);
      const input = pair ? await this._openInput(deviceId, fresh) : null;      // first: if this fails, nothing has changed
      const old = this.live[stem];
      if (old) old.merger.disconnect();
      if (!input) {
        n.liveGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
        delete this.live[stem];
        this._releaseInput(old && old.deviceId);
        this._changed();
        return { channels: 0 };
      }
      const merger = this._pairOf(input, pair);
      merger.connect(n.liveGain);
      this.live[stem] = { deviceId, pair, gain, merger };
      this._applyLiveGain(stem);
      if (old && old.deviceId !== deviceId) this._releaseInput(old.deviceId);
      this._changed();
      return { channels: input.channels };
    }
    // One channel pair of an open input, as a stereo node.
    _pairOf(input, pair) {
      const merger = this.ctx.createChannelMerger(2), left = 2 * (pair - 1), right = left + 1, have = input.channels;
      const l = left < have ? left : 0;                     // a pair the device does not have: its first channel
      const r = right < have ? right : (left < have ? left : 0);   // a mono device (or odd count) feeds both sides
      input.splitter.connect(merger, l, 0);
      input.splitter.connect(merger, r, 1);
      return merger;
    }
    // A stem that plays the very input the separator is taking would be heard twice: it is quiet meanwhile.
    _applyLiveGain(stem) {
      const l = this.live[stem], taken = this.sep && this.sep.deviceId === l.deviceId && this.sep.pair === l.pair;
      this.nodes[stem].liveGain.gain.setTargetAtTime(taken ? 0 : Math.max(0, Math.min(2, l.gain)), this.ctx.currentTime, 0.01);
    }

    get systemAudioId() { return SYSTEM_AUDIO; }
    get tabAudioId() { return TAB_AUDIO; }

    // Online audio (an input stem's link, downloaded by the helper - the rig's 220+i / 240+i): the
    // file's bytes are decoded here and played into the stem on top of whatever else it has, on its own
    // Play / Stop, not the song's transport. Loop starts it again at the end.
    async setOnlineAudio(stem, bytes) {
      await this.ensure();
      const n = this.nodes[stem];
      if (!n) throw new Error('no such stem: ' + stem);
      const buffer = await this.ctx.decodeAudioData(bytes);
      const o = this._online(stem);
      this.playOnline(stem, false);
      o.buffer = buffer;
      return { duration: buffer.duration };
    }
    _online(stem) {
      if (!this.online) this.online = {};
      let o = this.online[stem];
      if (!o) {
        const g = this.ctx.createGain(); g.gain.value = 1;
        g.connect(this.sepTakes(stem) ? this.sep.unit.input : this.feed(stem));
        o = this.online[stem] = { buffer: null, src: null, gain: g, loop: true, level: 1, onended: null };
      }
      return o;
    }
    hasOnline(stem) { return !!(this.online && this.online[stem] && this.online[stem].buffer); }
    onlinePlaying(stem) { return !!(this.online && this.online[stem] && this.online[stem].src); }
    playOnline(stem, on) {
      const o = this.online && this.online[stem];
      if (!o) return;
      if (o.src) { this._letGo(o.src, FADE.join); o.src = null; }
      if (on && o.buffer) {
        const src = this._voice(o.buffer, o.gain, this.ctx.currentTime, 0, 0.1, false); src.loop = o.loop;
        src.onended = () => { if (o.src === src) { o.src = null; this._changed(); if (o.onended) o.onended(); } };
        o.src = src;
      }
      this._changed();
    }
    setOnlineLoop(stem, loop) {
      const o = this._online(stem);
      o.loop = !!loop;
      if (o.src) o.src.loop = o.loop;
    }
    setOnlineGain(stem, gain) {
      const o = this._online(stem);
      o.level = Math.max(0, Math.min(2, gain));
      o.gain.gain.setTargetAtTime(o.level, this.ctx.currentTime, 0.01);
    }
    clearOnline(stem) {
      const o = this.online && this.online[stem];
      if (!o) return;
      this.playOnline(stem, false);
      o.buffer = null;
    }

    setLiveGain(stem, gain) {
      const l = this.live[stem];
      if (!l) return;
      l.gain = gain;
      this._applyLiveGain(stem);
    }

    /* ---------------- live separation (js/live.js; the rig's livesep~) ---------------- */

    // One source split into vocals, drums, bass and other while it plays, by the helper on this PC. The four join
    // whatever else those stems play, so their motion, effects, levels and LEDs apply as ever. The source is a
    // sound input or a browser tab ({ deviceId, pair }), or an input stem's online audio ({ stem }), which is then
    // heard only separated. Call it again to change the source while it runs. fresh: as setLive. Needs a tap/click;
    // throws when the source cannot be opened.
    async separate({ deviceId = null, pair = 1, stem = null, gain = 1, lite = false, insist = false, fresh = false, url, onStatus }) {
      this.setRate(1);      // what is separated is heard as recorded
      await this.ensure();
      const input = deviceId === null ? null : await this._openInput(deviceId, fresh);
      if (!this.sep) {
        const unit = new SSLiveSeparator(this.ctx, { url, lite, insist, onStatus });
        try { await unit.start(); } catch (e) { unit.stop(); if (input) this._releaseInput(deviceId); throw e; }
        SEP_STEMS.forEach((s, i) => unit.node.connect(this.nodes[s].sepIn, i));
        this.sep = { unit, deviceId: null, pair: 0, stem: null, merger: null };
      }
      const sep = this.sep, before = sep.deviceId, had = sep.stem;
      if (sep.merger) sep.merger.disconnect();
      Object.assign(sep, { deviceId, pair, stem, merger: input ? this._pairOf(input, pair) : null });
      if (sep.merger) sep.merger.connect(sep.unit.input);
      if (had && had !== stem) this._routeOnline(had);
      if (stem) { this._online(stem); this._routeOnline(stem); }
      if (before !== null && before !== deviceId) this._releaseInput(before);
      for (const s in this.live) this._applyLiveGain(s);
      this.setSepGain(gain);
      this._changed();
    }
    // A file into it (js/layers.js FileSource): along with the song it is a layer like a deck's ('@sep', setLayer), as much ahead
    // as the separator takes, so that its stems lie on the song's; without a song `buffer` plays by itself, over and over. null: no more.
    sepAlone(buffer) {
      const was = this.sepLoop; this.sepLoop = null;
      if (was) { const g = was.gain.gain, t = this.ctx.currentTime; g.cancelScheduledValues(t); g.setTargetAtTime(0, t, 0.05); was.src.stop(t + 0.4); was.src.onended = () => was.gain.disconnect(); }
      if (!buffer || !this.sep) return;
      const src = this.ctx.createBufferSource(), gain = this.ctx.createGain(); src.buffer = buffer; src.loop = true; src.connect(gain); gain.connect(this.sep.unit.input); src.start(); this.sepLoop = { src, gain };
    }
    separateOff() {
      const sep = this.sep;
      if (!sep) return;
      this.sepAlone(null); if (this.layers['@sep']) { this.setLayer('@sep', null); delete this.layers['@sep']; }
      this.sep = null;
      sep.unit.stop();
      if (sep.merger) sep.merger.disconnect();
      if (sep.stem) this._routeOnline(sep.stem);
      if (sep.deviceId !== null) this._releaseInput(sep.deviceId);
      for (const s in this.live) this._applyLiveGain(s);
      this._changed();
    }
    // How loud the source goes into it (a link has its own level).
    setSepGain(gain) { if (this.sep) this.sep.unit.input.gain.setTargetAtTime(this.sep.stem ? 1 : Math.max(0, Math.min(2, gain)), this.ctx.currentTime, 0.01); }
    setSepLite(lite) { if (this.sep) this.sep.unit.setLite(lite); }
    sepFeeds(stem) { return !!this.sep && SEP_STEMS.includes(stem); }
    sepTakes(stem) { return !!this.sep && this.sep.stem === stem; }
    _routeOnline(stem) {
      const o = this._online(stem);
      o.gain.disconnect();
      o.gain.connect(this.sepTakes(stem) ? this.sep.unit.input : this.feed(stem));
    }
    // Where an input stem's link and instrument go in: its own, or that of the stem they are lent to (js/sources.js; the rig's 390+j).
    feed(stem) { const n = this.nodes[stem]; if (!n.feed) { n.feed = this.ctx.createGain(); n.feed.connect(this.nodes[this.routes[stem] || stem].input); } return n.feed; }
    routeInput(stem, to) {
      if ((this.routes[stem] || stem) === to) return; if (to === stem) delete this.routes[stem]; else this.routes[stem] = to;
      const n = this.nodes && this.nodes[stem]; if (n && n.feed) { n.feed.disconnect(); n.feed.connect(this.nodes[to].input); }
    }
    // Whatever plays an input goes over to the newly opened one.
    _replaceInput(deviceId, was, input) {
      const over = (x, to) => { x.merger.disconnect(); x.merger = this._pairOf(input, x.pair); x.merger.connect(to); };
      for (const s in this.live) if (this.live[s].deviceId === deviceId) over(this.live[s], this.nodes[s].liveGain);
      if (this.sep && this.sep.deviceId === deviceId) over(this.sep, this.sep.unit.input);
      try { was.source.disconnect(); } catch (err) {}
      was.stream.getTracks().forEach((t) => t.stop());
    }

    // How loud the song's own stems and the separator's are, { stem: 0..1 } each, over ms (the rig: 320+i, 340+k).
    setLayers(song, live, ms) {
      for (const [of, key, node] of [[song, 'song', 'songIn'], [live, 'live', 'sepIn']]) for (const s in of) {
        this.layerGain[key][s] = of[s]; const n = this.nodes && this.nodes[s]; if (!n || !this.ctx) continue;
        const g = n[node].gain, t = this.ctx.currentTime; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(of[s], t + ms / 1000);
      }
    }
    // Is what Live separate makes heard: on this stem, or as 'mix' on its own. What the motion modes listen to while it
    // runs (motion.js); a stem that plays the song's keeps the song's own analysis. stemLayers: js/layers.js, set by the page.
    sepLeads(name = 'mix') { return !!this.sep && (this.stemLayers ? this.stemLayers.live(name) : !this.playing); }
    // The stem a motion really hears when its source is number i.
    heardSource(i) {
      const name = this.stems[i];
      return STANDS_IN[name] && this.sepLeads(STANDS_IN[name]) && !this.live[name] ? STANDS_IN[name] : name;
    }
    // The running analysis (livemotion.js) that knows this stem, or 'mix'; null: the song's own has to do.
    liveMotion(name) {
      if (!(name === 'mix' || SEP_STEMS.includes(name)) || !this.sepLeads(name)) return null;
      const m = this.sep.unit.motion;
      return m.fresh(this.ctx.currentTime) ? m : null;
    }

    async _openInput(deviceId, fresh) {
      const was = this.inputs.get(deviceId);
      if (was && !fresh && was.stream.getAudioTracks().some((t) => t.readyState === 'live')) return was;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('this browser cannot open audio inputs here (it needs https:// or localhost)');

      const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 8 } };
      if (deviceId && !isShared(deviceId)) audio.deviceId = { exact: deviceId };
      let stream;
      if (isShared(deviceId)) {
        // Whatever a screen or a browser tab is playing (Ableton, a media player, another page): the
        // browser's own "share" picker, audio only is kept. Chrome and Edge: tick "Share system audio" (entire
        // screen) or "Share tab audio". TAB_AUDIO opens the picker on the tabs and mutes the tab's own
        // output while it is shared (suppressLocalAudioPlayback), so the video is heard only through the stem.
        if (!navigator.mediaDevices.getDisplayMedia) throw new Error('this browser cannot capture system or tab audio');
        const tab = deviceId === TAB_AUDIO;
        const opts = { video: tab ? { displaySurface: 'browser' } : true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } };
        if (tab) Object.assign(opts, { preferCurrentTab: false, selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'exclude' });
        if (tab) opts.audio.suppressLocalAudioPlayback = true;
        stream = await navigator.mediaDevices.getDisplayMedia(opts);
        stream.getVideoTracks().forEach((t) => t.stop());
        if (!stream.getAudioTracks().length) {
          stream.getTracks().forEach((t) => t.stop());
          throw new Error(tab ? 'no audio was shared - pick the tab with the video and leave "Also share tab audio" ticked'
                              : 'no audio was shared - pick a screen with "Share system audio", or a tab with "Share tab audio"');
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ audio });
      }
      const track = stream.getAudioTracks()[0];
      const channels = Math.max(1, (track && track.getSettings().channelCount) || 2);
      const source = this.ctx.createMediaStreamSource(stream);
      const splitter = this.ctx.createChannelSplitter(Math.max(2, Math.min(32, channels)));
      source.connect(splitter);
      const e = { stream, source, splitter, channels };
      this.inputs.set(deviceId, e);
      if (was) this._replaceInput(deviceId, was, e);
      // Sharing stopped from the browser's own bar, the tab closed, a device unplugged: the stems that
      // used it go quiet and the page is told (onInputEnded).
      if (track) track.addEventListener('ended', () => { if (this.inputs.get(deviceId) === e) this._inputEnded(deviceId); });
      return e;
    }

    _inputEnded(deviceId) {
      const stems = Object.keys(this.live).filter((s) => this.live[s].deviceId === deviceId), sep = !!this.sep && this.sep.deviceId === deviceId;
      if (sep) this.separateOff();
      this._closeInput(deviceId);
      this._changed();
      if (this.onInputEnded) this.onInputEnded(deviceId, stems, sep);
    }

    // Close a device whatever uses it; its stems go quiet.
    _closeInput(deviceId) {
      for (const s of Object.keys(this.live)) {
        const l = this.live[s];
        if (l.deviceId !== deviceId) continue;
        try { l.merger.disconnect(); } catch (err) {}
        this.nodes[s].liveGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
        delete this.live[s];
      }
      const e = this.inputs.get(deviceId);
      if (!e) return;
      this.inputs.delete(deviceId);
      try { e.source.disconnect(); } catch (err) {}
      e.stream.getTracks().forEach((t) => t.stop());
    }

    // Close a device once no stem uses it any more, nor the separator.
    _releaseInput(deviceId) {
      if (deviceId === undefined || deviceId === null || (this.sep && this.sep.deviceId === deviceId)) return;
      if (Object.values(this.live).some((l) => l.deviceId === deviceId)) return;
      const e = this.inputs.get(deviceId);
      if (!e) return;
      try { e.source.disconnect(); } catch (err) {}
      e.stream.getTracks().forEach((t) => t.stop());
      this.inputs.delete(deviceId);
    }

    // The audio inputs the browser can see: [{ deviceId, label }]. Labels are empty until the page
    // has been given permission once (a call to setLive).
    async inputDevices() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
      const all = await navigator.mediaDevices.enumerateDevices();
      return all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ deviceId: d.deviceId, label: d.label || ('Input ' + (i + 1)) }));
    }

    /* ---------------- transport ---------------- */

    /* Nothing starts or stops short: every sound has a fader of its own, and what stops goes on, unseen, while it fades
       out. FADE: seconds. The rig does the same with two players in Pd (generate_live_patch.py, class Twin). */
    // when: in the song's clock; own = false: a sound that is not part of the song, when in the card's.
    _voice(buf, to, when, offset, up, own = true) {
      if (own) when = this.at(when);
      const src = this.ctx.createBufferSource(), g = src.fader = this.ctx.createGain();
      src.buffer = buf; src.connect(g); g.connect(to);
      if (up > 0) { const t = Math.max(when, this.ctx.currentTime); g.gain.value = 0; g.gain.setValueCurveAtTime(CURVE, t, up); }
      src.start(when, offset);
      if (own) this._track(src);
      return src;
    }
    _letGo(src, sec, from = 0) {
      const t = Math.max(this.ctx.currentTime, from ? this.at(from) : 0);
      src.onended = () => { src.disconnect(); src.fader.disconnect(); };
      try { if (sec > 0) for (const { gain: g } of [src.fader, ...(src.more || [])]) { const v = g.value; g.cancelScheduledValues(t); g.setValueCurveAtTime(CURVE.map((_, i) => v * CURVE[CURVE.length - 1 - i]), t, sec); } src.stop(t + sec); } catch (e) { try { src.stop(); } catch (x) {} }
    }
    // A song's stems, all from `offset` at the time `when`.
    _startSources(song, when, offset, up = 0) {
      const sources = {}, base = song.base || 0;
      for (const s of this.stems) {
        const buf = song.buffers[s];
        if (!buf) continue;
        const src = song.own && s === 'other' ? this._ownVoice(song, when, offset, up) : this._voice(buf, this.nodes[s].songIn, when, Math.max(0, Math.min(offset - base, buf.duration)), up);
        if (song.cut) src.stop(this.at(when + Math.max(0, song.cut - offset)));
        sources[s] = src;
      }
      return sources;
    }

    /* A song that is not split, in four stems while it plays (js/decklive.js own; app.js "own"). All of it is in `other`. What is separated of it comes in
       pieces, each going over into the next; where there is one, all of it is taken off the stem Other and the four stems play it instead: together they are the
       same sound to the sample. A song has it as song.own (setOwn). on: the switch; done: the pieces are all of the song. They are kept as 16 bit. */
    newOwn() { return { rate: 44100, parts: [], on: true, done: false }; }
    // A piece, from sample `at` on: x { stem: [L, R] }; start, end: it is the start or the end of the song. What is left of the pieces if these are too many, as [[from, to]], else null.
    addOwn(own, at, x, start, end) {
      const n = x.other[0].length, p = { at, n, start, end, x: {} }, keep = this.ownKeep * 1.03 * own.rate;
      for (const s of SEP_STEMS) p.x[s] = x[s].map((y) => { const o = new Int16Array(n); for (let i = 0; i < n; i++) { const v = y[i] * 32768 * (!start && i < OWN_XF ? i / OWN_XF : !end && i >= n - OWN_XF ? (n - i) / OWN_XF : 1); o[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v); } return o; });
      own.parts.push(p); const v = this._ownNow(own); if (v) v.play(p);
      // The one farthest from where it plays goes, sooner if that is behind.
      let have = own.parts.reduce((m, q) => m + q.n, 0), left = null; const here = (this.song && this.song.own === own ? this.position() : 0) * own.rate, far = (q) => (q.at > here ? q.at - here : 2 * (here - q.at));
      while (have > keep) { const q = own.parts.reduce((a, b) => (far(b) > far(a) ? b : a)); own.parts.splice(own.parts.indexOf(q), 1); have -= q.n; own.done = false; left = own.parts.map((o) => [o.at, o.at + o.n]); }
      return left;
    }
    _ownNow(own) { const v = this.sources && this.sources.other && this.sources.other.own; return v && (!own || v.own === own) ? v : null; }
    // The song that plays has this from now on.
    setOwn(own) {
      const song = this.song; if (!song || song.own === own || !song.buffers.other) return; this._disarmLoop(); song.own = own; this._ownAnew(song);
      this._ownFrom(song);
      this._changed();
    }
    // Its `other` as it is now, taking over in a moment from what plays of it.
    _ownFrom(song) {
      const old = this.playing && !this.held && this.sources && this.sources.other; if (!old) return;
      const grid = this._grid(song), at = Math.ceil((this.offset + this.vof(this.ctx.currentTime + 0.1) - this.startedAt) * grid - 1e-6) / grid, when = this.startedAt + at - this.offset;
      old.onended = null; try { old.stop(this.at(when)); } catch (e) {} this.sources.other = this._ownVoice(song, when, at, 0);
      if (song.cut) this.sources.other.stop(this.at(this.startedAt + song.duration - this.offset)); for (const s in this.sources) this.sources[s].onended = null; this._watchEnd();
    }
    ownOn(own, on) { if (own.on === on) return; own.on = on; const v = this._ownNow(own); if (v) v.turn(); if (this.song && this.song.own === own) { this._ownAnew(this.song); this._changed(); } }
    ownDone(own) { own.done = true; if (this.song && this.song.own === own) this._ownAnew(this.song); }
    // What was found of its stems counts no more; its beats do until they are found anew.
    _ownAnew(song) { song.envelopes = {}; song.curves = {}; if (song.beats) { song.renew = { status: 'analysing', progress: 0, data: null, message: '' }; this._analyseBeats(song, song.renew); } }
    // Its `other` from the second `at` on at the time `when`, with the pieces. mask: all of it, heard where there is none. A cover beside every piece takes it away to the same sample.
    _ownVoice(song, when, at, up) {
      const ctx = this.ctx, own = song.own, buf = song.buffers.other, mask = ctx.createGain(), hide = ctx.createGain(), zero = when - at, going = new Set(), seen = new Set(), bus = [], ends = []; let until = Infinity, left = null, ramp = { t: 0, from: 0, to: own.on ? 1 : 0 };
      const src = this._voice(buf, mask, when, Math.max(0, Math.min(at - (song.base || 0), buf.duration)), up); mask.connect(this.nodes.other.songIn); hide.connect(mask.gain); hide.gain.value = own.on ? 1 : 0;
      SEP_STEMS.forEach((s, k) => { const g = bus[k] = ctx.createGain(), f = ends[k] = ctx.createGain(); g.gain.value = own.on ? 1 : 0; g.connect(f); f.connect(this.nodes[s].songIn); if (up > 0) { f.gain.value = 0; f.gain.setValueCurveAtTime(CURVE, Math.max(this.at(when), ctx.currentTime), up); } });
      const play = (p) => {
        const t = zero + p.at / own.rate, late = Math.ceil(Math.max(0, Math.max(when, this.vof(ctx.currentTime + 0.01)) - t) * own.rate) / own.rate; if (seen.has(p) || t > this.clock() + OWN_SOON_S || late >= p.n / own.rate - 0.005 || t + late >= until) return; seen.add(p);
        const go = (b, to) => { const s = ctx.createBufferSource(); s.buffer = b; s.connect(to); s.onended = () => { going.delete(s); s.disconnect(); }; going.add(s); s.start(this.at(t + late), late); this._track(s); if (until < Infinity) s.stop(this.at(until)); };
        SEP_STEMS.forEach((s, k) => { const b = ctx.createBuffer(2, p.n, own.rate); p.x[s].forEach((x, c) => { const y = b.getChannelData(c); for (let i = 0; i < y.length; i++) y[i] = x[i] / 32768; }); go(b, bus[k]); }); go(this._ownCover(p, own.rate), hide);
      };
      const stop = src.stop.bind(src); src.stop = (t = 0) => { stop(t); until = t ? this.vof(t) : this.clock(); for (const s of going) try { s.stop(t); } catch (e) {} clearTimeout(left); left = setTimeout(() => { for (const n of [mask, hide, ...bus, ...ends]) n.disconnect(); }, Math.max(0, t - ctx.currentTime) * 1000 + 200); };
      const pump = () => { for (const p of own.parts) play(p); }; src.more = ends;
      src.own = { own, play, pump, turn: () => { const t = ctx.currentTime + 0.03, r = ramp, v = r.from + (r.to - r.from) * Math.max(0, Math.min(1, (t - r.t) / 0.09)); ramp = { t, from: v, to: own.on ? 1 : 0 }; for (const { gain: g } of [hide, ...bus]) { g.cancelScheduledValues(t); g.linearRampToValueAtTime(v, t); g.linearRampToValueAtTime(ramp.to, t + 0.09); } } };      // (all of them from the same moment on, a little ahead)
      pump(); if (!this.ownTimer) this.ownTimer = setInterval(() => { const v = this._ownNow(); if (v) v.pump(); }, 1000);
      return src;
    }
    _ownCover({ n, start, end }, rate) {
      const all = this.covers || (this.covers = new Map()), key = [n, start, end].join(); let b = all.get(key); if (b) return b;
      b = this.ctx.createBuffer(1, n, rate); const y = b.getChannelData(0).fill(-1); if (!start) for (let i = 0; i < OWN_XF; i++) y[i] = -i / OWN_XF; if (!end) for (let i = n - OWN_XF; i < n; i++) y[i] = -(n - i) / OWN_XF;
      all.set(key, b); if (all.size > 12) all.delete(all.keys().next().value); return b;
    }

    play() {
      if (!this.song || this.playing) return;
      // On a whole sample, so a queued song meets this one's last sample exactly.
      const sr = this.ctx.sampleRate, when = Math.ceil((this.ctx.currentTime + 0.05) * sr) / sr, up = this._under ? this._under * 0.35 : this.offset > 0 ? 0.08 : 0;
      this._under = 0;
      const grid = this._grid(this.song); this.offset = Math.round(this.offset * grid) / grid;
      this._run(this._startSources(this.song, this.vof(when), this.offset, up), this.vof(when));
      if (this.held) for (const s in this.sources) { this.sources[s].onended = null; this.sources[s].loop = true; }
      this._armNext();
      this._changed();
    }

    // Places in a song that are a whole sample of its own and of the browser's, where the two run at different rates: so many a second. (A sound can only begin at a whole one of its own.)
    _grid(song) { const sr = this.ctx.sampleRate, one = Object.values(song.buffers)[0]; let a = sr, b = one ? Math.round(one.sampleRate) : sr; while (b) [a, b] = [b, a % b]; return a < 100 ? sr : a; }

    /* What a slot plays along with the song (js/session.js; the rig's 360+v / 370+v / 380+v): a sound as long as the song, by a
       player of that name on the stem `to`, wherever the song is. It belongs to the song it was made for. What the player had before
       goes on until the new one is there. '@sep': into the separator.
       buffer: an AudioBuffer, or one that is still being made (js/decklive.js): { rate, length, parts: [{ at, buffer }] }, filled by addPart;
       its parts overlap a little and are added up. Or { buffer, shift }: a sound that begins `shift` seconds into the song (or before it). */
    setLayer(name, buffer, sec = FADE.join, to = null) {
      const was = this.layers[name]; if (!was && !buffer) return;
      this._disarmLoop();
      let l = was;
      if (!l) { l = this.layers[name] = { buffer: null, song: null, src: null, gain: this.ctx.createGain(), early: 0, to: null }; l.gain.gain.value = 0; if (name === '@sep') { l.early = SSLiveSeparator.DELAY_S; l.gain.gain.value = 1; l.gain.connect(this.sep.unit.input); } }
      this._stopLayer(l, sec); l.buffer = buffer; l.song = buffer ? this.song : null;
      if (to && l.to !== to) { l.gain.disconnect(); l.gain.connect(this.nodes[to].music); l.to = to; }
      if (buffer && this.playing) this._startLayer(l, sec * 0.35);
    }
    setLayerGain(name, gain, ms) {
      const l = this.layers[name]; if (!l) return;
      const g = l.gain.gain, t = this.ctx.currentTime; g.cancelScheduledValues(t); g.setTargetAtTime(gain, t, Math.max(0.001, ms / 3000));
    }
    // One part of it more, from sample `at` on.
    addPart(live, at, x) {
      const buffer = this.ctx.createBuffer(2, x[0].length, live.rate); x.forEach((a, c) => buffer.copyToChannel(a, c));
      live.parts.push({ at, buffer });
      for (const s in this.layers) { const l = this.layers[s]; if (l.buffer === live) for (const src of [l.src, l.coming]) if (src && src.play) src.play({ at, buffer }); }
    }
    _startParts(l, t, at, up) {
      const live = l.buffer, bus = this.ctx.createGain(), going = new Set(), zero = t - at; bus.connect(l.gain);
      if (up > 0) { bus.gain.value = 0; bus.gain.setValueCurveAtTime(CURVE, Math.max(this.at(t), this.ctx.currentTime), up); }
      const play = (p) => { const s = this.ctx.createBufferSource(), when = zero + p.at / live.rate, late = Math.max(0, Math.max(t, this.vof(this.ctx.currentTime + 0.01)) - when); if (late >= p.buffer.duration) return; s.buffer = p.buffer; s.connect(bus); s.onended = () => { going.delete(s); s.disconnect(); }; going.add(s); s.start(this.at(when + late), late); this._track(s); };
      for (const p of live.parts) play(p);
      let bye = null;
      l.src = { play, fader: bus, disconnect() {}, stop: (when) => { for (const s of going) try { s.stop(when); } catch (e) {} clearTimeout(bye); bye = setTimeout(() => bus.disconnect(), Math.max(0, (when || 0) - this.ctx.currentTime) * 1000 + 200); } };
    }
    // (from, offset: the second `offset` of the song is at the time `from`; a loop's next round asks ahead of time.)
    _startLayer(l, up = 0, from = this.startedAt, offset = this.offset) {
      if (!l.buffer || l.song !== this.song) return;
      const t = Math.max(from, this.vof(this.ctx.currentTime + 0.03)), at = offset + (t - from) + l.early * this.rate;
      if (l.buffer.parts) return this._startParts(l, t, at, up);
      const buf = l.buffer.buffer || l.buffer, in_ = at - (l.buffer.shift || 0); if (in_ >= buf.duration) return;
      l.src = this._voice(buf, l.gain, t + Math.max(0, -in_), Math.max(0, in_), in_ < 0 ? 0 : up);
    }
    _stopLayer(l, sec = 0) { if (l.src) { this._letGo(l.src, sec); l.src = null; } }

    _run(sources, when) {
      this.sources = sources;
      this.startedAt = when;
      this.playing = true;
      this._watchEnd();
      for (const s in this.layers) { this._stopLayer(this.layers[s], FADE.seek); this._startLayer(this.layers[s], this.offset > 0 ? FADE.seek * 0.35 : 0); }
    }
    // Stems from different files need not be the same length, so the song
    // ends when its longest stem does - ending on whichever came first
    // cut the song short and left the longer stems playing underneath the
    // next one.
    _watchEnd() {
      let longest = null; const sources = this.sources;
      for (const s in sources) if (!longest || sources[s].buffer.duration > longest.buffer.duration) longest = sources[s];
      if (longest) longest.onended = () => { if (this.sources && Object.values(this.sources).includes(longest) && this.playing) this._finished(); };
    }

    /* A song that follows the one in the player without a gap (the DJ's mix, js/djweb.js). Songs here are as
       loadSong leaves them in this.song, all stems equally long. onSwap: called once it is the one that plays. */
    async playBuffers(song) { await this.ensure(); this._leave(); this.song = song; this.play(); }
    // at: it takes over there, seconds into the song that plays, instead of at its end.
    queueSong(song, onSwap, at) {
      this._disarmNext();
      const cur = this.song, cut = song && at ? Math.round(at * this.ctx.sampleRate) / this.ctx.sampleRate : 0;
      if (cur && (cur.cut || 0) !== cut) {
        if (!cur.cut) cur.whole = cur.duration;
        cur.cut = cut; cur.duration = cut || cur.whole;
        if (this.playing) for (const s in this.sources) { try { this.sources[s].stop(this.at(this.startedAt + cur.duration - this.offset)); } catch (e) {} }
      }
      this.next = song ? { song, onSwap, sources: null, when: 0 } : null;
      this._armNext();
    }
    hasNext() { return !!this.next; }
    // Straight to the queued song, `sec` seconds in.
    toNext(sec) {
      if (!this.next) return false;
      const was = this.playing;
      const n = this.next; this.next = null; this._disarmNext(n); this._stopSources(FADE.skip); this.playing = false; this.next = n; if (was) this._under = FADE.skip;
      this._takeNext(); this.offset = sec;
      if (was) this.play(); else this._changed();
      return true;
    }
    /* The transport's loop: { song: true } the whole song again and again, { from, to } a few bars of it (seconds); null: off.
       The round that comes is set up a moment ahead, on the audio clock, so that it begins on the very sample. */
    setLoop(loop) {
      this._disarmLoop(); this.loop = loop || null; clearInterval(this.loopTimer); this.loopTimer = null;
      if (!this.loop) return this._armNext();
      this._disarmNext(); this.loopTimer = setInterval(() => this._armLoop(), 200); this._armLoop();
    }
    // Another song: its bars are not the ones that went round. The whole-song loop stays on.
    _loopOfSong() { if (this.loop && !this.loop.song) this.setLoop(null); else this._disarmLoop(); }
    _armLoop() {
      this._turn();
      const l = this.loop, song = this.song; if (!l || !song || !this.playing || this.held || this.jumping || !this.sources) return;
      const fade = l.song ? FADE.join : FADE.loop, from = l.song ? 0 : l.from, end = l.song ? song.duration - fade : Math.min(l.to, song.duration);
      const when = this.startedAt + end - this.offset;
      if (when - this.clock() > LOOP_AHEAD_S || (song.base !== undefined && from < song.base)) return;
      // Switched on just before the end of the round: as soon as it can, as far into it as it is then late, so the beat goes on.
      const at = Math.max(when, this.vof(this.ctx.currentTime + 0.01)), into = from + (at - when), sources = this._startSources(song, at, into, fade);
      for (const s in this.sources) this._letGo(this.sources[s], fade, at);
      for (const s in this.layers) { const y = this.layers[s], old = y.src; if (old) this._letGo(old, fade, at); y.src = null; this._startLayer(y, fade, at, into); y.coming = y.src; y.src = old; }
      this.jumping = { when: at, offset: into, sources };
    }
    _turn() {      // the round that was set up has begun: it is the one that plays now
      const j = this.jumping; if (!j || this.clock() < j.when) return;
      this.jumping = null; this.sources = j.sources; this.offset = j.offset; this.startedAt = j.when; this._watchEnd();
      for (const s in this.layers) { const y = this.layers[s]; if (y.coming !== undefined) { y.src = y.coming; y.coming = undefined; } }
    }
    _disarmLoop() {      // the round that was coming does not: what plays goes on past the loop's end (until it is set up again)
      this._turn(); const j = this.jumping; if (!j) return; this.jumping = null;
      for (const s in j.sources) this._letGo(j.sources[s], 0);
      const cut = this.song && this.song.cut, t = this.ctx.currentTime, keep = (src, end) => { for (const { gain: g } of [src.fader, ...(src.more || [])]) { g.cancelScheduledValues(t); g.setValueAtTime(1, t); } try { src.stop(end); } catch (e) {} };
      for (const s in this.sources) keep(this.sources[s], cut ? this.at(this.startedAt + cut - this.offset) : t + 1e5);
      for (const s in this.layers) { const y = this.layers[s]; if (y.coming) this._letGo(y.coming, 0); y.coming = undefined; if (y.src) keep(y.src, t + 1e5); }
      this._watchEnd();
    }

    _armNext() {
      const n = this.next;
      if (!n || n.sources || !this.playing || this.loop) return;
      const when = this.startedAt + this.song.duration - this.offset;
      if (when < this.vof(this.ctx.currentTime + 0.02)) return;      // too late to be exact: _finished starts it
      n.when = when; n.sources = this._startSources(n.song, when, 0);
    }
    _disarmNext(n = this.next) {
      if (!n || !n.sources) return;
      for (const s in n.sources) { try { n.sources[s].stop(); } catch (e) {} }
      n.sources = null;
    }
    _takeNext() { const n = this.next; this.next = null; this._loopOfSong(); this.song = n.song; this.offset = 0; if (n.onSwap) n.onSwap(); return n; }

    pause() {
      if (!this.playing) return;
      this.offset = this.position();
      this._stopSources(FADE.pause);
      this.playing = false;
      this._changed();
    }

    stop() {
      this._loopOfSong();
      this._stopSources(FADE.stop);
      this.playing = false;
      this.offset = 0;
      this._changed();
    }

    seek(sec) {
      const was = this.playing, song = this.song;
      if (song && song.base !== undefined && (sec < song.base || sec > song.base + Math.max(...Object.values(song.buffers).map((b) => b.duration)))) { if (this.onNeedWhole) this.onNeedWhole(sec); return; }
      if (this.loop && !this.loop.song && (sec < this.loop.from - 0.05 || sec >= this.loop.to)) this.setLoop(null);      // a jump out of the bars that go round ends it
      if (was) { this._stopSources(FADE.seek); this._under = FADE.seek; }
      this.playing = false;
      this.offset = Math.max(0, Math.min(sec, song ? song.duration : 0));
      if (was) this.play(); else this._changed();
    }

    position() {
      if (!this.song) return 0;
      if (!this.playing) return this.offset;
      this._turn();
      return Math.min(this.offset + Math.max(0, this.clock() - this.startedAt), this.song.duration);
    }

    _stopSources(sec = 0) {
      this._disarmLoop();
      this._disarmNext();
      for (const s in this.layers) this._stopLayer(this.layers[s], sec);
      if (!this.sources) return;
      for (const s in this.sources) this._letGo(this.sources[s], sec);
      this.sources = null;
    }

    _finished() {
      // The end was reached before the next round was set up (a page that was frozen): over again from here.
      if (this.loop) { const from = this.loop.song ? 0 : this.loop.from; this._stopSources(); this.playing = false; this.offset = from; this.play(); this._changed(); return; }
      if (this.next) {
        const n = this._takeNext();
        this.playing = false;
        if (n.sources) this._run(n.sources, n.when); else { this.sources = null; this.play(); }
        this._changed();
        return;
      }
      this._stopSources();
      this.playing = false;
      this.offset = 0;
      this._changed();
      if (this.onEnded) this.onEnded();
    }

    _changed() { if (this.onStateChange) this.onStateChange(); }

    /* ---------------- recording (writesf~ port) ---------------- */

    // Taps the stereo mix after the L/R swap - exactly what the headphones hear, motion and all, but
    // before the master volume: as loud however quiet it is played (REC_GAIN: room above it).
    startRecording() {
      if (this.recorder || !this.ctx) return;
      const ctx = this.ctx;
      // ScriptProcessorNode is deprecated but works everywhere without a
      // separate worklet file, which file:// pages cannot load.
      const sp = ctx.createScriptProcessor(4096, 2, 2);
      const chunksL = [], chunksR = [];
      sp.onaudioprocess = (e) => {
        chunksL.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        chunksR.push(new Float32Array(e.inputBuffer.getChannelData(1)));
      };
      const level = ctx.createGain(); level.gain.value = REC_GAIN;
      this.post.connect(level); level.connect(sp);
      // A ScriptProcessor only runs when connected to the destination; a
      // zero gain keeps it out of the audible mix.
      const sink = ctx.createGain(); sink.gain.value = 0;
      sp.connect(sink); sink.connect(ctx.destination);
      this.recorder = { sp, sink, level, chunksL, chunksR, startedAt: ctx.currentTime };
      this._changed();
    }

    // The take as { channels: [L, R], sampleRate } - the page encodes it
    // (WAV here, MP3 in js/mp3.js).
    stopRecording() {
      const r = this.recorder;
      if (!r) return null;
      this.post.disconnect(r.level); r.level.disconnect(); r.sp.disconnect(); r.sink.disconnect();
      this.recorder = null;
      const total = r.chunksL.reduce((n, c) => n + c.length, 0);
      const L = new Float32Array(total), R = new Float32Array(total);
      let p = 0;
      for (let i = 0; i < r.chunksL.length; i++) { L.set(r.chunksL[i], p); R.set(r.chunksR[i], p); p += r.chunksL[i].length; }
      this._changed();
      return { channels: [L, R], sampleRate: this.ctx.sampleRate };
    }

    get isRecording() { return !!this.recorder; }
    get recordingSeconds() { return this.recorder ? this.ctx.currentTime - this.recorder.startedAt : 0; }
  }

  // Port of precompute_fft_envelope.py: short-time energy per hop over a
  // Hann-windowed frame (Parseval makes the rfft power sum equal the
  // windowed time-domain energy, so no FFT needed), resampled to
  // ENV_POINTS, sqrt-compressed, min/max normalized to [0, 1].
  function computeEnvelope(L, R) {
    const n = L.length;
    const nFrames = Math.max(1, Math.floor((n - ENV_FRAME) / ENV_HOP) + 1);
    const win = new Float32Array(ENV_FRAME);
    for (let i = 0; i < ENV_FRAME; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / ENV_FRAME);
    const energy = new Float32Array(nFrames);
    for (let f = 0; f < nFrames; f++) {
      const o = f * ENV_HOP;
      let e = 0;
      for (let i = 0; i < ENV_FRAME && o + i < n; i++) {
        const v = 0.5 * (L[o + i] + R[o + i]) * win[i];
        e += v * v;
      }
      energy[f] = e;
    }
    const out = new Float32Array(ENV_POINTS);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < ENV_POINTS; i++) {
      const x = (i / (ENV_POINTS - 1)) * (nFrames - 1);
      const a = Math.floor(x), b = Math.min(a + 1, nFrames - 1), t = x - a;
      const v = Math.sqrt(Math.max(0, energy[a] * (1 - t) + energy[b] * t));
      out[i] = v; if (v < lo) lo = v; if (v > hi) hi = v;
    }
    if (hi - lo < 1e-12) { out.fill(0.5); return out; }
    for (let i = 0; i < ENV_POINTS; i++) out[i] = (out[i] - lo) / (hi - lo);
    return out;
  }

  Engine.SEP_STEMS = SEP_STEMS;
  window.SSEngine = Engine;
})();
