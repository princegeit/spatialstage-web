// Live separate: splits what is playing into vocals, drums, bass and other while it plays. The web app's
// counterpart of the Pd rig's livesep~ (pd/livesep/livesep~.c) and alike in everything it does with the sound;
// the networks themselves run in the SpatialStage Helper on this PC (helper/live_separate.py), because each
// needs a processor core of its own.
//
//   sound -> worklet, in blocks of 10 ms -> worker -> helper -> worker -> worklet -> four stems
//
//   worklet   Runs with the audio. Plays every block DELAY blocks after it came in and waits for nobody: one
//             that is not back in time is played unseparated, all of it from Other. The stems fade out over the
//             block before that, and back in once the helper is well ahead again. Other is never sent: it is
//             what came in minus the other three, so the four together always are exactly the sound.
//   worker    Talks to the helper (a WebSocket), away from the page, whose drawing would hold the sound up. Makes
//             the bass of Light: the lowest notes of what vocals and drums leave (two 150 Hz low-passes that
//             always run, as on the rig). And measures the stems for the motion modes - livemotion.js - a moment
//             before they are heard.
//
// Both are started from text (blob: addresses): a page opened from a file can load them no other way.
(function () {
  'use strict';
  const STEMS = ['vocals', 'drums', 'bass', 'other'];
  // Blocks of 10 ms. The rig's buffer is 90 ms; here the way to the helper and back comes on top, and the helper's soft masks
  // (live_separate.py, as livesep~'s) answer 20 ms later than the networks.
  const DELAY = 17;
  const HELPER_MS = 100;            // how far behind a network may fall before it jumps ahead: later than this is too late
  // Full falls back to Light by itself after this many seconds with a dip out of the last 15; the first ten
  // seconds do not count (bridge/server.js has the same).
  const SETTLE_MS = 10000, LITE_WINDOW_MS = 15000, LITE_AFTER = 4;

  /* ---------------- with the audio ---------------- */

  function workletCode() {
    registerProcessor('ss-live-separate', class extends AudioWorkletProcessor {
      constructor(options) {
        super();
        const { n, delay } = options.processorOptions, ring = 64;
        Object.assign(this, { n, delay, ring, pos: 0, k: 0, start: -1, newest: -1, audible: false, late: 0, out: 0, spare: delay, link: null, over: false });
        this.sound = Array.from({ length: ring }, () => new Float32Array(2 * n));    // block -> left, right as they came in
        this.stems = new Array(ring).fill(null);                                     // block -> vocals L R, drums L R, bass L R
        this.tag = new Int32Array(ring).fill(-1);                                    // which block stems[] holds
        this.cur = new Float32Array(8 * n);                                          // the block being played: four stems, L R each
        this.port.onmessage = (e) => {
          if (e.data === 'stop') { this.over = true; return; }
          this.link = e.data;                                                        // the way to the worker
          this.link.onmessage = ({ data: { k, s } }) => {
            if (k < this.k - 40) return;
            this.stems[k % ring] = s; this.tag[k % ring] = k;
            if (k > this.newest) this.newest = k;
          };
        };
      }
      process(inputs, outputs) {
        if (this.over) return false;
        const { n, cur } = this, L = inputs[0][0], R = inputs[0][1] || L, len = outputs[0][0].length;
        if (this.start < 0) { this.start = currentFrame; this.port.postMessage({ start: currentFrame }); }
        for (let i = 0; i < len;) {
          const m = Math.min(len - i, n - this.pos), at = this.pos, now = this.sound[this.k % this.ring];
          for (let j = 0; j < m; j++) {
            const l = L ? L[i + j] : 0, r = R ? R[i + j] : 0;
            now[at + j] = l > -100 && l < 100 ? l : 0;                               // not NaN, which would never leave again
            now[n + at + j] = r > -100 && r < 100 ? r : 0;
          }
          for (let c = 0; c < 8; c++) {
            const out = outputs[c >> 1][c & 1], from = c * n + at;
            for (let j = 0; j < m; j++) out[i + j] = cur[from + j];
          }
          i += m; this.pos += m;
          if (this.pos < n) continue;
          this.pos = 0;
          if (this.link) { const x = now.slice(); this.link.postMessage({ k: this.k, x }, [x.buffer]); }
          this.k++;
          this.render(this.k - this.delay);
          if (this.k % 100 === 0) { this.port.postMessage({ late: this.late, spare: this.out > 50 ? 0 : this.spare, out: this.out }); this.spare = this.delay; this.out = 0; }
        }
        return true;
      }
      // Works out the block to play next: render() in livesep~.c.
      render(p) {
        const { n, cur, ring } = this;
        if (p < 0) { cur.fill(0); return; }
        const has = (k) => this.tag[k % ring] === k, now = has(p), next = now && has(p + 1);
        let g0 = this.audible ? 1 : 0, g1;
        if (this.audible) {
          g1 = next ? 1 : 0;
          if (!now) g0 = 0;
          if (!g1) { this.audible = false; this.late++; }
          this.spare = Math.min(this.spare, this.newest - p);
        } else {
          g1 = next && has(p + (this.delay >> 1)) ? 1 : 0;
          this.audible = g1 > 0;
          if (!g1) this.out++;
        }
        const x = this.sound[p % ring], s = now && (g0 || g1) ? this.stems[p % ring] : null;
        for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) {
          const g = s ? g0 + (g1 - g0) * (i + 1) / n : 0, a = c * n + i;
          const v = s ? g * s[a] : 0, d = s ? g * s[2 * n + a] : 0, b = s ? g * s[4 * n + a] : 0;
          cur[a] = v; cur[2 * n + a] = d; cur[4 * n + a] = b; cur[6 * n + a] = x[a] - v - d - b;
        }
      }
    });
  }

  /* ---------------- beside the page ---------------- */

  function workerCode() {
    const RING = 64;
    const sound = new Array(RING).fill(null), tag = new Int32Array(RING).fill(-1);
    const QUEUE = 40;                                                                 // blocks the helper may owe us
    const sent = new Int32Array(1024);                                                // its number of a block -> ours
    let cfg = null, link = null, ws = null, ready = false, count = 0, answered = 0, held = 0, next = 0, over = false, retry = 0;
    let meters = null, parts = null, z = null, f = null, frame = 0;

    onmessage = ({ data }) => {
      if (data.url) {
        cfg = data; link = data.link;
        const n = cfg.n, w = Math.tan(Math.PI * 150 / cfg.rate), q = Math.SQRT2, k = 1 / (1 + q * w + w * w);
        f = { b0: w * w * k, b1: 2 * w * w * k, a1: 2 * (w * w - 1) * k, a2: (1 - q * w + w * w) * k };     // 150 Hz Butterworth
        z = [0, 1].map(() => new Float64Array(4));
        meters = [0, 1, 2, 3].map(() => new self.SSLive.FrameMeter(cfg.rate));
        parts = [0, 1, 2, 3].map(() => [new Float32Array(n), new Float32Array(n)]);
        link.onmessage = ({ data: { k: no, x } }) => {
          sound[no % RING] = x; tag[no % RING] = no;
          if (ready) {
            if (ws.bufferedAmount > 400000) { lost(); return; }                       // the helper takes nothing any more
            // Everything it still owes us is too late already: let it catch up first. The gap does not matter,
            // none of this is heard separated. (It skips what it has no time for, so after half a second it has.)
            if (count - answered > QUEUE && ++held > 50) answered = count;
            if (count - answered <= QUEUE) { held = 0; sent[count++ % 1024] = no; ws.send(x); }
          }
          while (next <= no - cfg.delay + 1) done(next, null);                        // its time is up: it plays unseparated
        };
        connect();
      }
      if (data.lite !== undefined) { cfg.lite = data.lite; if (ready) ws.send(JSON.stringify({ lite: data.lite })); }
      if (data.stop) { over = true; clearTimeout(retry); if (ws) ws.close(); close(); }
    };

    function connect() {
      const mine = new WebSocket(cfg.url + (cfg.lite ? 1 : 0));
      ws = mine; mine.binaryType = 'arraybuffer';
      mine.onmessage = (e) => {
        if (mine !== ws) return;
        if (typeof e.data !== 'string') { answer(e.data); return; }
        const m = JSON.parse(e.data);
        if (m.ready) { ready = true; count = answered = held = 0; postMessage({ state: 'running', slow: m.full === false }); }
        else if (m.error || m.taken) { over = true; ready = false; postMessage({ state: 'error', error: m.error || 'taken' }); }
        else postMessage({ helper: m });
      };
      mine.onclose = () => { if (mine === ws) lost(); };
    }
    // The helper went away or cannot be reached: the sound goes on, from Other; keep trying.
    function lost() {
      const old = ws;
      ws = null; ready = false;
      if (old) old.close();
      if (over) return;
      postMessage({ state: 'lost' });
      retry = setTimeout(connect, 1500);
    }

    // A block from the helper: its number since the connection began, whether it has a bass, then vocals L R,
    // drums L R (and bass L R).
    function answer(data) {
      const head = new Uint32Array(data, 0, 2), k = sent[head[0] % 1024];
      if (head[0] >= count) return;
      answered = head[0] + 1;
      if (k < next || tag[k % RING] !== k) return;
      while (next < k) done(next, null);
      done(k, new Float32Array(data, 8));
    }
    const low = (m, v) => {
      for (let i = 0; i < 4; i += 2) { const y = f.b0 * v + m[i]; m[i] = f.b1 * v - f.a1 * y + m[i + 1]; m[i + 1] = f.b0 * v - f.a2 * y; v = y; }
      return v;
    };
    // Everything about block k is known: on to the worklet with it, and measure it.
    function done(k, s) {
      next = k + 1;
      const n = cfg.n, x = tag[k % RING] === k ? sound[k % RING] : null, full = s && s.length === 6 * n, out = new Float32Array(6 * n);
      for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) {
        const a = c * n + i, v = s ? s[a] : 0, d = s ? s[2 * n + a] : 0, rest = (x ? x[a] : 0) - v - d, deep = low(z[c], rest), b = !s ? 0 : full ? s[4 * n + a] : deep;
        out[a] = v; out[2 * n + a] = d; out[4 * n + a] = b;
        parts[0][c][i] = v; parts[1][c][i] = d; parts[2][c][i] = b; parts[3][c][i] = rest - b;
      }
      if (s) link.postMessage({ k, s: out }, [out.buffer]);
      const got = meters.map((m, i) => m.push(parts[i][0], parts[i][1]));
      for (let i = 0; i < got[0].length; i++) postMessage({ feat: frame++, v: [].concat(...got.map((g) => g[i])) });
    }
  }

  /* ---------------- on the page ---------------- */

  const loaded = new WeakMap();      // audio context -> its worklet is loaded
  const asUrl = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
  function loadWorklet(ctx) {
    if (!loaded.has(ctx)) {
      const url = asUrl('(' + workletCode + ')();');
      const p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      p.catch(() => loaded.delete(ctx));
      loaded.set(ctx, p);
    }
    return loaded.get(ctx);
  }

  // One running separation. Sound goes into .input, the stems come out of .node's outputs 0..3 in the order of
  // STEMS. .motion answers what Beat steps, Follow and Sections ask (livemotion.js), on the clock of ctx.currentTime.
  // .status: { state: 'starting' | 'running' | 'lost' | 'error', error, late, recentLate, spare (blocks), busy (ms a
  // hop), lite, autoLite }; onStatus is called when it changes.
  class LiveSeparator {
    static get supported() { return typeof AudioWorkletNode !== 'undefined' && typeof Worker !== 'undefined'; }
    // url: what the rate, buffer and lite are added to (SSHelper.liveUrl)
    // insist: Full was asked for by hand, so it is tried even where the helper says that the PC has no room for it
    constructor(ctx, { url, lite = false, insist = false, onStatus = null }) {
      this.ctx = ctx; this.url = url; this.onStatus = onStatus; this.insist = insist;
      this.n = Math.round(ctx.sampleRate / 100);
      this.input = ctx.createGain(); this.input.channelCount = 2; this.input.channelCountMode = 'explicit';
      this.motion = new SSLive.LiveMotion(STEMS);
      this.status = { state: 'starting', error: '', late: 0, recentLate: 0, spare: DELAY, busy: [], lite, autoLite: false };
      this.start0 = 0; this.dips = []; this.since = performance.now();
      this.over = false; this.soundAt = -1e9;          // when sound last came in
    }
    async start() {
      const { ctx, n } = this;
      if (!LiveSeparator.supported) throw new Error('this browser cannot separate live');
      if (ctx.sampleRate % 100) throw new Error('the sound card runs at ' + ctx.sampleRate + ' Hz, which the separator cannot work at');
      await loadWorklet(ctx);
      this.node = new AudioWorkletNode(ctx, 'ss-live-separate', {
        numberOfInputs: 1, numberOfOutputs: 4, outputChannelCount: [2, 2, 2, 2], channelCount: 2, channelCountMode: 'explicit',
        processorOptions: { n, delay: DELAY },
      });
      this.node.port.onmessage = ({ data }) => { if (data.start !== undefined) this.start0 = data.start; else this._report(data); };
      const url = asUrl(SSBeats.code() + SSLive.code() + '(' + workerCode + ')();');
      this.worker = new Worker(url);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      this.worker.onmessage = ({ data }) => this._heard(data);
      this.worker.onerror = (e) => this._set({ state: 'error', error: e.message || 'it could not be started' });
      const link = new MessageChannel();
      this.node.port.postMessage(link.port1, [link.port1]);
      this.worker.postMessage({ url: this.url + '?rate=' + ctx.sampleRate + '&buffer=' + HELPER_MS + '&lite=', n, rate: ctx.sampleRate, delay: DELAY, lite: this.status.lite, link: link.port2 }, [link.port2]);
      this.input.connect(this.node);
    }
    // The user's own choice: Full gets a fresh try.
    setLite(lite) { this.since = performance.now(); this.insist = !lite; this._lite(lite, false); }
    stop() {
      if (this.over) return;
      this.over = true;
      this.input.disconnect();
      if (this.node) { this.node.disconnect(); this.node.port.postMessage('stop'); }
      if (this.worker) this.worker.postMessage({ stop: true });
    }

    _lite(lite, auto) {
      this.dips = [];
      if (this.worker) this.worker.postMessage({ lite });
      this._set({ lite, autoLite: auto, recentLate: 0 });
    }
    _set(patch) {
      if (this.over || !Object.keys(patch).some((k) => this.status[k] !== patch[k])) return;
      Object.assign(this.status, patch);
      if (this.onStatus) this.onStatus(this.status);
    }
    _heard(m) {
      if (this.over) return;
      if (m.feat !== undefined) {
        // Frame i is samples i * n and the next 1024; they are played DELAY blocks after they came in.
        const now = this.ctx.currentTime, heard = (this.start0 + (m.feat + DELAY) * this.n + 512) / this.ctx.sampleRate;
        this.motion.push(m.feat, heard - now, m.v, now);
        for (let k = 0; k < m.v.length; k += SSLive.VALUES) if (m.v[k + 1] > 0.002 || m.v[k + 2] > 0.002) this.soundAt = performance.now();
      } else if (m.helper) this._set({ busy: m.helper.busy });
      else if (m.state) {
        if (m.state === 'running') this.since = performance.now();
        if (m.slow && !this.status.lite && !this.insist) this._lite(true, true);
        this._set({ state: m.state, error: m.error || '' });
      }
    }
    // Once a second, from the worklet. A second that was mostly not separated counts as well: a PC far too slow
    // has no dips, because the stems never come back.
    _report({ late, spare, out }) {
      const now = performance.now(), st = this.status;
      if ((late > st.late || (out > 50 && now > this.since + 2000)) && st.state === 'running') this.dips.push(now);
      this.dips = this.dips.filter((t) => now - t < 60000);
      this._set({ late, spare, recentLate: this.dips.length });
      if (!st.lite && this.dips.filter((t) => t > this.since + SETTLE_MS && now - t < LITE_WINDOW_MS).length >= LITE_AFTER) this._lite(true, true);
    }
  }
  LiveSeparator.STEMS = STEMS;
  LiveSeparator.DELAY_S = DELAY / 100;

  window.SSLiveSeparator = LiveSeparator;
})();
