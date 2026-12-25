// The web app's side of songs that are not split (on the rig: bridge/music.js): a folder of music on this PC, opened with
// the browser's own folder picker, and stems taken out of a song on the spot by SpatialStage Helper ("quick", from 1.5
// on) when it is put on a deck. Nothing is written in the folder, and the songs stay on this PC.
//
//   const music = SSMusic.create({ fileOf(name), changed(), beat(name) })    beat: async, looks for its beat (ears), as early as that can be; fileOf: the file of an unsplit song in the playlist, or null
//   music.list({ q, from, count })   music.pick()   music.again()   music.remove(folder)     see deckui.js page.music
//   music.has(name)  music.find(name)  music.file(name) async
//   music.prepare(name, stems, sec, still, say)    see decks.js host.prepare
//   music.sure(name)             there is a kick to find its beat by      music.ears(name)   what the beat is found from
//   music.take(name, stems)      { rate, frames, st: [[L, R] or null x 6], done, kick, key }: copies, for the worker (djmash.js)
(function () {
  'use strict';
  const AUDIO = /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|aif|aiff)$/i, STEMS = ['vocals', 'drums', 'bass', 'other'], ALL = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], RATE = 44100, KEEP = 2, MOST_S = 15 * 60, HEARD_S = 5;
  const NAMES = { vocals: 'the voice', drums: 'the drums', bass: 'the bass', other: 'the melody' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const order = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  // The folder's handle outlives the page, in the browser's own database; it asks before it is opened again.
  const store = (write) => new Promise((ok) => {
    try {
      const r = indexedDB.open('spatialstage-music', 1); r.onupgradeneeded = () => r.result.createObjectStore('folders'); r.onerror = () => ok(null);
      r.onsuccess = () => { const t = r.result.transaction('folders', write ? 'readwrite' : 'readonly'), s = t.objectStore('folders'), q = write ? s.put(write, 'all') : s.get('all'); t.oncomplete = () => { r.result.close(); ok(q.result || null); }; t.onerror = t.onabort = () => { r.result.close(); ok(null); }; };
    } catch (e) { ok(null); }
  });

  function create({ fileOf, changed, beat }) {
    let folders = [], songs = [], byName = new Map(), scanning = 0, shut = [];       // folders: { name, handle }; shut: known from last time
    const sort = () => { songs.sort((a, b) => order(a.folder, b.folder) || order(a.title, b.title)); byName = new Map(songs.map((s) => [s.name, s])); changed(); };
    const add = (root, path, get) => { const parts = path.split('/'), title = parts.pop().replace(/\.[^.]+$/, ''), folder = parts.pop() || root; songs.push({ name: `music:${root}/${path}`, title, folder, root, get, find: (title + ' ' + folder).toLowerCase() }); };
    async function walk(f) {
      scanning++; changed(); songs = songs.filter((s) => s.root !== f.name); let last = Date.now();
      const into = async (dir, path) => { for await (const e of dir.values()) { if (/^[.$]/.test(e.name)) continue; if (e.kind === 'directory') { try { await into(e, path + e.name + '/'); } catch (x) { /* not to be read */ } } else if (AUDIO.test(e.name)) add(f.name, path + e.name, () => e.getFile()); if (Date.now() - last > 1500) { last = Date.now(); sort(); } } };
      try { await into(f.handle, ''); } finally { scanning--; sort(); }
    }
    const keep = () => store([...folders, ...shut].filter((f) => f.handle).map((f) => f.handle));
    const open = (handle) => { const f = { name: handle.name, handle }; folders = [...folders.filter((x) => x.name !== f.name), f]; shut = shut.filter((x) => x.name !== f.name); keep(); walk(f).catch(() => {}); };
    store().then((l) => { shut = (l || []).filter((h) => !folders.some((f) => f.name === h.name)).map((handle) => ({ name: handle.name, handle })); if (shut.length) changed(); });
    // Where the browser has no such picker: the older way, for this visit only.
    const choose = () => new Promise((ok) => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.webkitdirectory = true; i.addEventListener('change', () => { const l = [...i.files]; if (l.length) { const root = l[0].webkitRelativePath.split('/')[0]; songs = songs.filter((s) => s.root !== root); folders = [...folders.filter((f) => f.name !== root), { name: root }]; for (const f of l) if (AUDIO.test(f.name)) add(root, f.webkitRelativePath.split('/').slice(1).join('/'), async () => f); sort(); } ok(); }); i.addEventListener('cancel', () => ok()); i.click(); });
    async function pick() { if (!window.showDirectoryPicker) return choose(); let h; try { h = await showDirectoryPicker({ id: 'music', startIn: 'music' }); } catch (e) { if (e.name === 'AbortError') return; throw e; } open(h); }
    async function again() { for (const f of [...shut]) if ((await f.handle.requestPermission({ mode: 'read' })) === 'granted') open(f.handle); }
    function list({ q = '', from = 0, count = 200 }) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), found = words.length ? songs.filter((s) => words.every((w) => s.find.includes(w))) : songs;
      return { folders: folders.map((f) => f.name), ask: shut.length ? shut.map((f) => f.name).join('” and “') : '', scanning: scanning > 0, all: songs.length, total: found.length, songs: found.slice(from, from + count).map(({ name, title, folder }) => ({ name, title, folder })) };
    }
    const remove = (name) => { folders = folders.filter((f) => f.name !== name); songs = songs.filter((s) => s.root !== name); keep(); sort(); };
    const file = async (name) => { const s = byName.get(name), f = s ? await s.get().catch(() => null) : fileOf(name); if (!f) throw new Error('the file is not there any more'); return f; };

    /* ---- what a deck needs of a song ---- */

    const work = new Map();            // name -> { mix: a promise of [L, R], from, kick, sep: Map(stem -> { L, R, done, complete, heard }), run }
    async function read(name) {
      const f = await file(name), C = window.OfflineAudioContext || window.webkitOfflineAudioContext; let a;
      try { a = await new C(2, RATE, RATE).decodeAudioData(await f.arrayBuffer()); } catch (e) { throw new Error('this file cannot be read'); }
      const n = Math.min(a.length, MOST_S * RATE), L = a.getChannelData(0).slice(0, n); return [L, a.numberOfChannels > 1 ? a.getChannelData(1).slice(0, n) : L.slice()];
    }
    function opened(name) {
      let w = work.get(name); if (w && !w.failed) { work.delete(name); work.set(name, w); return w; }
      w = { name, from: null, kick: null, sep: new Map(), run: null, users: 0 }; work.set(name, w); w.mix = read(name); w.mix.catch(() => { w.failed = true; });
      for (const [n, x] of [...work].slice(0, -KEEP)) if (!x.users && !x.run) work.delete(n);
      return w;
    }
    // Why no stems can be taken out here, or ''.
    async function cannot() {
      if (!SSHelper.info && SSHelper.seen) await SSHelper.probe();
      if (!SSHelper.info) return 'The whole song plays: taking single stems out of it needs SpatialStage Helper running on this PC (Split window).';
      if (!SSHelper.supports('quick')) return 'The whole song plays: taking single stems out of it needs the new SpatialStage Helper (1.5). Download it again and run its installer.';
      const l = await SSHelper.live().catch(() => null); return l && l.installed ? '' : 'The whole song plays: the separator is not installed yet. Open Live separate once, it is set up there.';
    }
    function heard(mix, s, a, b) { const n = RATE / 2; let c = 0; for (let i = Math.round(a * RATE); i + n <= b * RATE; i += n) { let e = 0, m = 0; for (let j = i; j < i + n; j += 4) { e += s[j] * s[j]; m += mix[j] * mix[j]; } e = Math.sqrt(e * 4 / n); if (e > 0.006 && e > 0.15 * Math.sqrt(m * 4 / n)) c += 0.5; } return c; }
    function separate(w, stems) {
      const run = w.run = { stems, wanted: [], error: null };
      const st = new Map(); (async () => {
        const [L, R] = await w.mix, job = await SSHelper.startQuick(new Blob([SSWav.encodeWav([L, R], RATE)], { type: 'audio/wav' }), stems);
        for (const s of stems) { const x = { L: new Float32Array(L.length), R: new Float32Array(L.length), done: 0, total: L.length / RATE, complete: false, heard: 0 }; st.set(s, x); w.sep.set(s, x); }
        try {
          for (;;) {
            if (!run.wanted.some((f) => f())) throw new Error('given up');
            const v = await SSHelper.quick(job.id); if (v.error) throw new Error(v.error);
            if (v.beat !== null && w.from === null) { w.kick = await SSHelper.quickSound(job.id, 'beat', 0, 1e9); w.from = v.beat; }
            for (const [s, x] of st) if (v.done > x.done) {
              const a = Math.round(x.done * RATE), b = Math.min(L.length, Math.round(v.done * RATE)), [l, r] = await SSHelper.quickSound(job.id, s, a, b); x.L.set(l.subarray(0, L.length - a), a); x.R.set(r.subarray(0, L.length - a), a); x.heard += heard(L, x.L, x.done, v.done); x.done = v.done;
            }
            if (v.state === 'done') break; await sleep(300);
          }
          for (const x of st.values()) x.complete = true;
        } finally { SSHelper.dropQuick(job.id).catch(() => {}); }
      })().catch((e) => { run.error = e; for (const s of st.keys()) w.sep.delete(s); }).then(() => { if (w.run === run) w.run = null; });
      return run;
    }
    async function prepare(name, stems, sec, still, say) {
      const w = opened(name), need = stems.length > STEMS.length ? [] : stems.filter((x) => STEMS.includes(x)); w.users++;
      try {
        say('Opening the file…'); await w.mix;
        const no = need.every((x) => (w.sep.get(x) || {}).complete) && w.from !== null ? '' : await cannot(); if (no) return { complete: true, whole: need.length ? no : '' };
        let mine = null; const join = (run) => { if (run !== mine) { mine = run; run.wanted.push(still); } }, what = need.map((x) => NAMES[x]).join(' and ');
        for (;;) {
          if (!still()) throw new Error('given up');
          if (mine && mine.error && mine.error.message !== 'given up') throw mine.error;
          const missing = need.filter((x) => !w.sep.has(x));
          if (w.run) { join(w.run); if (missing.some((x) => !w.run.stems.includes(x))) { say('Waiting for another stem of it…'); await sleep(200); continue; } } else if (missing.length || w.from === null) join(separate(w, missing));
          const all = need.map((x) => w.sep.get(x)).filter(Boolean), complete = all.length === need.length && all.every((x) => x.complete), done = all.length ? Math.min(...all.map((x) => (x.complete ? Infinity : x.done))) : 0;
          if (w.from !== null && !w.beat) w.beat = beat(name).catch(() => {});
          if (w.from !== null && (complete || (all.length === need.length && done >= sec && all.some((x) => x.heard >= HEARD_S)))) await w.beat;
          if (w.from !== null) { if (complete) return { complete: true, silent: need.length > 0 && !all.some((x) => x.heard >= 2) }; if (all.length === need.length && done >= sec && all.some((x) => x.heard >= HEARD_S)) return { complete: false }; }
          const x = all.find((y) => !y.complete); say(w.from === null || !x ? 'Finding its beat…' : `Taking out ${what}: ${Math.round(100 * x.done / x.total)}%`); await sleep(200);
        }
      } finally { w.users--; }
    }
    // Copies of what there is by now: the wanted stems, and all that is left as the melody.
    async function take(name, stems) {
      const w = opened(name), [L, R] = await w.mix, have = stems.length > STEMS.length ? [] : stems.filter((x) => w.sep.has(x)), part = have.map((x) => w.sep.get(x)).filter((x) => !x.complete), done = part.length ? Math.min(...part.map((x) => x.done)) : null, n = done === null ? L.length : Math.min(L.length, Math.floor(done * RATE));
      const st = ALL.map((s) => { if (have.includes(s)) { const x = w.sep.get(s); return [x.L.slice(0, n), x.R.slice(0, n)]; } if (s !== 'other') return null; const l = L.slice(0, n), r = R.slice(0, n); for (const h of have) { const x = w.sep.get(h); for (let i = 0; i < n; i++) { l[i] -= x.L[i]; r[i] -= x.R[i]; } } return [l, r]; });
      return { rate: RATE, frames: n, st, done, key: name + '|' + (have.join('+') || 'whole') };
    }
    // What the beat is found from: all of it, and the drums of a part of it.
    async function ears(name) { const w = opened(name), [L, R] = await w.mix; return { src: { rate: RATE, frames: L.length, st: ALL.map((s) => (s === 'other' ? [L.slice(), R.slice()] : null)) }, kick: w.kick && { from: w.from, rate: RATE, frames: w.kick[0].length, L: w.kick[0], R: w.kick[1] } }; }
    const sure = (name) => !!(work.get(name) || {}).kick;
    return { sure, list, pick, again, remove, prepare, take, ears, file, has: (name) => String(name).startsWith('music:'), find: (name) => { const s = byName.get(name); return s ? { name: s.name, title: s.title, folder: s.folder } : null; }, open };
  }
  window.SSMusic = { create };
})();
