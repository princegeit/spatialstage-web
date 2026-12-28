// Overlapping songs in the web app: renders the DJ's set with djmix.js into audio buffers and has the engine play
// them one after another without a gap (engine.queueSong). On the rig the bridge does the same with files
// (bridge/dj_worker.js). The songs are decoded as they are needed: at most the part that plays, the next one and
// one more song are in memory.
//
//   mix({ engine, songs, seconds, decode(song), loaded(name), rate, note })  ->  what dj.js expects of host.mix
//     songs    as the page has them, with guests: [{ song, stems }] for a mashup (djmash.js)
//     decode   async -> { sampleRate, stems: { stem: [L, R] } }
//     loaded   the first part is about to replace what plays; the page lets go of its own song
//     after, join   see dj.js: the first song goes on from the middle, taking over from what plays on a sample
//   facts(song, decode)  -> djmash.js facts, for the suggestions
(function () {
  'use strict';
  const M = window.SSDJMix, PARTS = window.SSStems.DRUM_PARTS, BLOCK = 1 << 16;
  const H = window.SSDJMash, WORKER = document.currentScript.src.replace(/djweb\.js.*$/, 'djmash.js');
  const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); });

  // The heavy computing is done in a worker (djmash.js).
  function work(job, transfer) {
    return new Promise((resolve, reject) => {
      const w = new Worker(WORKER), done = (f, v) => { w.terminate(); f(v); };
      w.onmessage = (e) => (e.data.no ? done(reject, new Error(e.data.no)) : done(resolve, e.data.ok));
      w.onerror = (e) => done(reject, new Error(e.message || 'the mixer failed'));
      w.postMessage(job, transfer);
    });
  }
  // Finds the kick, from the drums' two ends; where these do not say it, from all of them.
  async function measure(src) {
      const n = Math.min(src.frames, Math.ceil(src.rate * (M.LOOK_S + 1))), end = src.frames - n;
      const cut = (from) => [2, 3].map((ch) => { const a = new Float32Array(n); src.read(ch, from, n, a); return a; });
      const head = cut(0), tail = cut(end);
      const m = await work({ op: 'measure', rate: src.rate, frames: src.frames, n, end, head, tail }, [...head, ...tail].map((a) => a.buffer)); if (end <= 0 || M.steady(m)) return m;
      const all = [2, 3].map((ch) => { const a = new Float32Array(src.frames); src.read(ch, 0, src.frames, a); return a; }); return work({ op: 'measure', rate: src.rate, frames: src.frames, n: src.frames, end: 0, head: all, tail: [] }, all.map((a) => a.buffer));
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

  async function facts(song, decode) {
    const d = await decode(song); if (d.fallback) return null;
    const src = source(d), m = await measure(src), e = new H.Ear(src.rate);
    for (let at = 0; at < src.frames; at += 5 * BLOCK) { e.push(src, at, Math.min(BLOCK, src.frames - at)); await breathe(); }
    return H.facts(m, e.done());
  }

  function mix({ engine, songs, seconds, decode, loaded, rate, note = () => {}, after, join }) {
    // Where the first song takes over: { song: the engine's, at: seconds in it, resume (djmix.js) }
    const from = after ? after.exit() : join ? { song: engine.song, at: 0, resume: null } : null, SOON = 3;
    const S = songs.map(() => ({})), NAME = 'DJ mix', parts = [];
    let off = false, plan = null, cur = -1, song = null;
    const alive = () => { if (off) throw new Error('called off'); };
    async function need(k) {                           // song k decoded and measured
      if (k >= S.length || S[k].src) return;
      const load = async (song) => { const d = await decode(song); alive(); if (d.fallback) throw new Error(d.fallback); const src = source(d), m = await measure(src); alive(); return { src, m }; };
      const hear = async (s) => { const e = new H.Ear(s.src.rate); for (let at = 0; at < s.src.frames; at += 3 * BLOCK) { e.push(s.src, at, Math.min(BLOCK, s.src.frames - at)); await breathe(); alive(); } return Object.assign(s, e.done()); };
      const base = await load(songs[k]), guests = songs[k].guests || [];
      if (guests.length) await hear(base);
      for (const g of guests) {
        try {
          const { src, m, rms, key } = await hear(await load(g.song)), st = src.st.map((s, i) => (s && g.stems.includes(M.STEMS[i]) ? [s.L, s.R] : null));
          const plain = st.map((s) => s && s.map((a) => (a.byteLength === a.buffer.byteLength ? a : a.slice())));     // only whole buffers can be handed over
          const seen = new Set(); plain.forEach((s) => { if (s && s[0].buffer === s[1].buffer) s[1] = s[1].slice(); if (s) s.forEach((a) => seen.add(a.buffer)); });
          const r = await work({ op: 'mash', base: { m: base.m, rms: base.rms, key: base.key, rate: base.src.rate, frames: base.src.frames }, guest: { st: plain, rate: src.rate, frames: src.frames, m, rms, key }, stems: g.stems, preview: seconds > 0 }, [...seen]);
          for (const s of Object.keys(r.audio)) base.src.st[M.STEMS.indexOf(s)] = { off: 0, L: r.audio[s][0], R: r.audio[s][1] };
          base.m = H.shorten(base.m, r.end);
        } catch (e) { alive(); note(k, e.message); }
      }
      if (!k && from) {
        if (join) {
          const b = base.m.bIn; let t = engine.position() + 12;                             // on a bar line, once this part is rendered
          if (b) t = b.edge + Math.ceil((t - b.edge) / (4 * b.P)) * 4 * b.P;
          from.at = Math.round(t * rate) / rate; from.resume = { start: 0, inLen: 0, from: from.at };
        }
        base.m = Object.assign({}, base.m, { resume: from.resume });
        if (join && !M.exit(base.m, M.plan([base.m], { rate })[0], { rate })) throw new Error('that song is nearly over');
      }
      Object.assign(S[k], base);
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
      return parts[k] = { at: p.at / rate, over: p.into ? p.into.len : 0, beat: !!(p.into && p.into.beat), bars: (p.into && p.into.bars) || 0, next: p.tail ? { over: p.tail.len, beat: p.tail.beat, bars: p.tail.bars || 0 } : null, exit: M.exit(S[k].m, p, { seconds, rate }), end: (p.at + p.frames) / rate, song: { name: NAME, buffers, duration: p.frames / rate, envelopes: {}, curves: {}, beats: null } };
    }
    const follow = (k) => { cur = k; song = parts[k].song; if (k) parts[k - 1].song = null; };
    async function rest() {
      try {
        for (let k = 1; k < S.length; k++) {
          while (cur < k - 1) { alive(); if (cur >= 0 ? engine.song !== song : engine.song !== from.song && engine.song !== parts[0].song) return; await new Promise((r) => setTimeout(r, 200)); }
          const p = await build(k);
          if (engine.song !== song) return;
          engine.queueSong(p.song, () => follow(k));
        }
      } catch (e) { if (!off) { failed = true; console.error('DJ mix', e); } }
    }
    let failed = false;
    const known = () => parts.filter(Boolean);
    const waiting = () => !!from && cur < 0;           // the song before is still on, until from.at
    const pos = () => (waiting() ? engine.position() - from.at : parts[cur].at + engine.position());
    const now = () => {
      const t = pos(); let i = 0; known().forEach((p, k) => { if (t >= p.at + p.over / 2) i = k; });
      if (waiting()) i = 0;
      const mine = engine.song === (waiting() ? from.song : song), last = !waiting() && (cur === S.length - 1 || failed), p = parts[i], q = parts[i + 1];
      const n = p.next && { at: p.end, over: p.next.over, beat: p.next.beat, bars: p.next.bars }, x = i && t < p.at + p.over ? { k: i, x: (t - p.at) / p.over, beat: p.beat, bars: p.bars } : q && t >= q.at ? { k: i + 1, x: (t - q.at) / q.over, beat: q.beat, bars: q.bars } : null;
      const e = exitOf(i);
      return { i, mine, over: mine && last && t >= parts[cur].end - 0.4 && !engine.hasNext(), into: x, next: n && { in: n.at - t, over: n.over, beat: n.beat, bars: n.bars }, left: i === S.length - 1 ? p.end - t : null, room: e ? e.at - engine.position() - SOON - 12 : null };
    };
    // The place in the engine's song from where on the rest can be made anew.
    const exitOf = (i) => {
      if (waiting()) return from.at > engine.position() ? from : null;
      const p = parts[i]; if (i !== cur || !p.exit) return null;
      const at = p.exit.frames / rate; return at > engine.position() ? { song, at, resume: p.exit.resume } : null;
    };
    const late = () => Object.assign(new Error('it was too late for this song'), { late: true });
    return {
      now, parts, exit: () => exitOf(now().i),
      async start() {
        if (from) {
          if (!from.song) throw late();
          if (join && (!engine.ctx || engine.ctx.sampleRate !== rate)) throw new Error('the sound card changed');
          const p = await build(0);
          if (engine.song !== from.song) throw new Error('another song was picked');
          if (from.at - engine.position() < 0.5) throw late();
          if (after) after.cancel();
          engine.queueSong(p.song, () => { if (join) loaded(NAME); follow(0); }, from.at);
          rest(); return;
        }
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
      cancel() { off = true; if (engine.song && (engine.song === song || (waiting() && parts[0] && engine.next && engine.next.song === parts[0].song))) engine.queueSong(null); },
    };
  }
  window.SSDJWeb = { mix, facts, work, source };
})();
