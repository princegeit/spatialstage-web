// Overlapping songs in the web app: renders the DJ's set with djmix.js into audio buffers and has the engine play
// them one after another without a gap (engine.queueSong). On the rig the bridge does the same with files
// (bridge/dj_worker.js). The songs are decoded as they are needed: at most the part that plays, the next one and
// one more song are in memory.
//
//   mix({ engine, songs, seconds, decode(song), loaded(name), rate })  ->  what dj.js expects of host.mix
//     decode   async -> { sampleRate, stems: { stem: [L, R] } }
//     loaded   the first part is about to replace what plays; the page lets go of its own song
(function () {
  'use strict';
  const M = window.SSDJMix, PARTS = window.SSStems.DRUM_PARTS, BLOCK = 1 << 16;
  const SELF = document.currentScript.src.replace(/djweb\.js.*$/, 'djmix.js');
  const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

  // Finding the kick takes seconds of computing, so it is done in a worker, from the drums' two ends.
  function measure(src) {
    return new Promise((resolve, reject) => {
      const w = new Worker(SELF), n = Math.min(src.frames, Math.ceil(src.rate * (M.LOOK_S + 1))), end = src.frames - n;
      const cut = (from) => [2, 3].map((ch) => { const a = new Float32Array(n); src.read(ch, from, n, a); return a; });
      const done = (f, v) => { w.terminate(); f(v); };
      w.onmessage = (e) => done(resolve, e.data);
      w.onerror = (e) => done(reject, new Error(e.message || 'the beat finder failed'));
      const head = cut(0), tail = cut(end);
      w.postMessage({ rate: src.rate, frames: src.frames, n, end, head, tail }, [...head, ...tail].map((a) => a.buffer));
    });
  }

  // A decoded song as djmix reads it. Each stem is { off, L, R }: once a part is rendered only its tail is kept.
  function source(d) {
    const st = M.STEMS.map((s) => (d.stems[s] ? { off: 0, L: d.stems[s][0], R: d.stems[s][1] } : null));
    const kit = PARTS.map((p) => d.stems[p]).filter(Boolean);
    let frames = 0; for (const s of Object.keys(d.stems)) frames = Math.max(frames, d.stems[s][0].length);
    if (kit.length) {                                  // the drum kit back into one stem
      const L = new Float32Array(frames), R = new Float32Array(frames);
      for (const [l, r] of kit.concat(st[1] ? [[st[1].L, st[1].R]] : [])) { for (let i = 0; i < l.length; i++) L[i] += l[i]; for (let i = 0; i < r.length; i++) R[i] += r[i]; }
      st[1] = { off: 0, L, R };
    }
    return {
      rate: d.sampleRate, frames, st,
      read(ch, from, n, out) {
        const s = st[ch >> 1];
        out.fill(0, 0, n);
        if (!s) return;
        const x = ch & 1 ? s.R : s.L, a = Math.max(0, from - s.off), b = Math.min(x.length, from - s.off + n);
        if (b > a) out.set(x.subarray(a, b), a - (from - s.off));
      },
      keep(stem, from, to) {
        const s = st[stem]; if (!s) return;
        const a = Math.max(0, Math.floor(from) - 8), b = Math.ceil(to) + 8;
        st[stem] = { off: a, L: s.L.slice(a, b), R: s.R.slice(a, b) };
      },
      drop(stem) { st[stem] = null; },
    };
  }

  function mix({ engine, songs, seconds, decode, loaded, rate }) {
    const S = songs.map(() => ({})), NAME = 'DJ mix', parts = [];
    let off = false, plan = null, cur = -1, song = null;
    const alive = () => { if (off) throw new Error('called off'); };
    async function need(k) {                           // song k decoded and measured
      if (k >= S.length || S[k].src) return;
      const d = await decode(songs[k]); alive();
      if (d.fallback) throw new Error(d.fallback);
      S[k].src = source(d); S[k].m = await measure(S[k].src); alive();
    }
    // Where part k goes only depends on the songs up to k + 1, so the set is planned as far as it is known.
    async function build(k) {
      await need(k); if (k + 1 < S.length) await need(k + 1);
      plan = M.plan(S.slice(0, k + 2).map((s) => s.m), { seconds, rate });
      const p = plan[k], buffers = {}, before = k ? S[k - 1].src : null, src = S[k].src, tail = p.tail && p.segs[p.segs.length - 1];
      for (let i = 0; i < 6; i++) {
        if (src.st[i] || (before && before.st[i])) {
          const b = engine.ctx.createBuffer(2, p.frames, rate), L = b.getChannelData(0), R = b.getChannelData(1), out = [];
          for (let at = 0; at < p.frames; at += BLOCK) {
            const n = Math.min(BLOCK, p.frames - at);
            out[2 * i] = L.subarray(at, at + n); out[2 * i + 1] = R.subarray(at, at + n);
            M.render(S, plan, k, at, n, out, rate);
            await breathe(); alive();
          }
          buffers[M.STEMS[i]] = b;
        }
        if (before) before.drop(i);
        if (tail) src.keep(i, tail.s * src.rate, (tail.s + tail.n / rate * tail.r0) * src.rate); else src.drop(i);
      }
      if (k) S[k - 1].src = null;
      return parts[k] = { at: p.at / rate, over: p.into ? p.into.len : 0, beat: !!(p.into && p.into.beat), end: (p.at + p.frames) / rate, song: { name: NAME, buffers, duration: p.frames / rate, envelopes: {}, curves: {}, beats: null } };
    }
    const follow = (k) => { cur = k; song = parts[k].song; if (k) parts[k - 1].song = null; };
    async function rest() {
      try {
        for (let k = 1; k < S.length; k++) {
          while (cur < k - 1) { alive(); if (engine.song !== song) return; await new Promise((r) => setTimeout(r, 200)); }
          const p = await build(k);
          if (engine.song !== song) return;
          engine.queueSong(p.song, () => follow(k));
        }
      } catch (e) { if (!off) { failed = true; console.error('DJ mix', e); } }
    }
    let failed = false;
    const known = () => parts.filter(Boolean);
    const pos = () => parts[cur].at + engine.position();
    const now = () => {
      const t = pos(); let i = 0; known().forEach((p, k) => { if (t >= p.at + p.over / 2) i = k; });
      const mine = engine.song === song, last = cur === S.length - 1 || failed;
      return { i, mine, over: mine && last && t >= parts[cur].end - 0.4 && !engine.hasNext() };
    };
    return {
      now, parts,
      async start() {
        const p = await build(0);
        loaded(NAME); await engine.playBuffers(p.song); follow(0);
        rest();
      },
      skip() {
        const k = now().i + 1, p = parts[k];
        if (!p || !p.song) return false;
        if (k === cur) engine.seek(p.over / 2); else if (!engine.toNext(p.over / 2)) return false;
        return true;
      },
      cancel() { off = true; if (engine.song === song) engine.queueSong(null); },
    };
  }
  window.SSDJWeb = { mix };
})();
