// The web app's side of songs that are not split (on the rig: bridge/music.js): a folder of music on this PC, opened with
// the browser's own folder picker, and what is needed to separate one while it plays: decklive.js in a worker, with SpatialStage
// Helper ("quick", from 1.7 on). Nothing is written in the folder, and the songs stay on this PC.
//
//   const music = SSMusic.create({ fileOf(name), changed(), sound(k, run, at, [L, R]), heard(name, peaks) })    fileOf: the file of an unsplit song in the playlist, or null. heard: more of
//        a song was separated for a slot: how loud its stems are along it, as decklive.js Shelf has it
//   music.list({ q, from, count })   music.pick()   music.again()   music.remove(folder)     see sessionui.js page.music
//   music.has(name)  music.find(name)  music.file(name) async
//   music.start(k, o, { say, there, run })   async: decklive.js start, with a worker of its own      music.live(op, ...)   the rest of it
//   run = music.own(file, o, { part(at, { stem: [L, R] }, start, end), told(m) })    the song that plays itself, into its stems: decklive.js own     music.unown(run)
//   music.lack   why nothing can be separated here, as far as that is known, or ''
(function () {
  'use strict';
  const AUDIO = /\.(mp3|flac|wav|m4a|aac|ogg|opus|webm|aif|aiff)$/i, RATE = 44100, MOST_S = 15 * 60, WORKER = document.currentScript.src.replace(/music\.js.*$/, 'decklive.js');
  const order = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  // The folder's handle outlives the page, in the browser's own database; it asks before it is opened again.
  const store = (write) => new Promise((ok) => {
    try {
      const r = indexedDB.open('spatialstage-music', 1); r.onupgradeneeded = () => r.result.createObjectStore('folders'); r.onerror = () => ok(null);
      r.onsuccess = () => { const t = r.result.transaction('folders', write ? 'readwrite' : 'readonly'), s = t.objectStore('folders'), q = write ? s.put(write, 'all') : s.get('all'); t.oncomplete = () => { r.result.close(); ok(q.result || null); }; t.onerror = t.onabort = () => { r.result.close(); ok(null); }; };
    } catch (e) { ok(null); }
  });

  function create({ fileOf, changed, sound, heard = () => {} }) {
    let folders = [], songs = [], byName = new Map(), scanning = 0, shut = [];       // folders: { name, handle }; shut: known from last time
    const sort = () => { songs.sort((a, b) => order(a.folder, b.folder) || order(a.title, b.title)); byName = new Map(songs.map((s) => [s.name, s])); changed(); };
    const add = (root, path, get) => { const parts = path.split('/'), title = parts.pop().replace(/\.[^.]+$/, ''), folder = parts.pop() || root; songs.push({ name: `music:${root}/${path}`, title, folder, root, get, find: (title + ' ' + folder).toLowerCase() }); };
    async function walk(f) {
      scanning++; changed(); songs = songs.filter((s) => s.root !== f.name); let last = Date.now();
      const into = async (dir, path) => { for await (const e of dir.values()) { if (/^[.$]/.test(e.name)) continue; if (e.kind === 'directory') { try { await into(e, path + e.name + '/'); } catch (x) { /* not to be read */ } } else if (AUDIO.test(e.name)) add(f.name, path + e.name, () => e.getFile()); if (Date.now() - last > 1500) { last = Date.now(); sort(); } } };
      try { await into(f.handle, ''); } finally { scanning--; sort(); }
    }
    const keep = () => store([...folders, ...shut].filter((f) => f.handle).map((f) => f.handle));
    // Two folders of the same name are both there: the second one is told apart by a number.
    let opening = Promise.resolve();
    const open = (handle) => (opening = opening.then(async () => {
      const same = async (x) => !!(x.handle && x.handle.isSameEntry && await x.handle.isSameEntry(handle));
      let name = null; for (const x of [...folders, ...shut]) if (await same(x)) name = x.name;
      if (name === null) { name = handle.name; for (let i = 2; [...folders, ...shut].some((x) => x.name === name); i++) name = `${handle.name} (${i})`; }
      const f = { name, handle }; folders = [...folders.filter((x) => x.name !== name), f]; shut = shut.filter((x) => x.name !== name); keep(); walk(f).catch(() => {});
    }).catch(() => {}));
    store().then((l) => { shut = (l || []).filter((h) => !folders.some((f) => f.name === h.name)).map((handle, i, all) => { const n = all.slice(0, i).filter((h) => h.name === handle.name).length; return { name: n ? `${handle.name} (${n + 1})` : handle.name, handle }; }); if (shut.length) changed(); });
    // Where the browser has no such picker: the older way, for this visit only.
    const choose = () => new Promise((ok) => { const i = document.createElement('input'); i.type = 'file'; i.multiple = true; i.webkitdirectory = true; i.addEventListener('change', () => { const l = [...i.files]; if (l.length) { const root = l[0].webkitRelativePath.split('/')[0]; songs = songs.filter((s) => s.root !== root); folders = [...folders.filter((f) => f.name !== root), { name: root }]; for (const f of l) if (AUDIO.test(f.name)) add(root, f.webkitRelativePath.split('/').slice(1).join('/'), async () => f); sort(); } ok(); }); i.addEventListener('cancel', () => ok()); i.click(); });
    async function pick() { if (!window.showDirectoryPicker) return choose(); let h; try { h = await showDirectoryPicker({ id: 'music', startIn: 'music' }); } catch (e) { if (e.name === 'AbortError') return; throw e; } open(h); }
    async function again() { for (const f of [...shut]) if ((await f.handle.requestPermission({ mode: 'read' })) === 'granted') open(f.handle); }
    function list({ q = '', from = 0, count = 200 }) {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), found = words.length ? songs.filter((s) => words.every((w) => s.find.includes(w))) : songs;
      return { folders: folders.map((f) => f.name), ask: shut.length ? shut.map((f) => f.name).join('” and “') : '', scanning: scanning > 0, all: songs.length, total: found.length, songs: found.slice(from, from + count).map(({ name, title, folder }) => ({ name, title, folder })) };
    }
    const remove = (name) => { folders = folders.filter((f) => f.name !== name); songs = songs.filter((s) => s.root !== name); keep(); sort(); };
    const given = new Map(), names = new WeakMap(); let count = 0;      // files that play themselves go by a name of their own: two songs may be called the same
    const nameOf = (f) => { if (!names.has(f)) { names.set(f, 'own|' + ++count); given.set(names.get(f), f); if (given.size > 40) given.delete(given.keys().next().value); } return names.get(f); };
    const file = async (name) => { const s = byName.get(name), f = given.get(name) || (s ? await s.get().catch(() => null) : fileOf(name)); if (!f) throw new Error('the file is not there any more'); return f; };

    /* ---- what a deck needs of a song ---- */

    async function read(name) {
      const f = await file(name), C = window.OfflineAudioContext || window.webkitOfflineAudioContext; let a;
      try { a = await new C(2, RATE, RATE).decodeAudioData(await f.arrayBuffer()); } catch (e) { throw new Error('this file cannot be read'); }
      const n = Math.min(a.length, MOST_S * RATE), L = a.getChannelData(0).slice(0, n); return [L, a.numberOfChannels > 1 ? a.getChannelData(1).slice(0, n) : L.slice()];
    }
    // Why no stems can be taken out here, or ''.
    let lack = '';
    async function lacks() {
      const none = 'To separate songs while they play, SpatialStage Helper has to run on this PC (Split window).'; if (!SSHelper.info && SSHelper.seen) await SSHelper.probe();
      if (!SSHelper.info) return none; if (!SSHelper.supports('quick')) return 'To separate songs while they play, the new SpatialStage Helper (1.7) is needed. Download it again and run its installer.';
      const l = await SSHelper.live().catch(() => null); if (!l) { SSHelper.info = null; return none; } return l.installed ? '' : 'The separator is not installed yet. Open Live separate once, it is set up there.';
    }
    const cannot = async () => { lack = await lacks(); return lack && lack + ' With Live sep off the whole song plays.'; };
    // It is separated and put in time beside the page (decklive.js); known: what was found of the songs so far.
    let worker = null; const known = new Map(), runs = new Map(), owns = new Map();
    const io = { load: (name) => read(name), pieces: (x, lead, stems, light) => SSHelper.piece(x, lead, stems, light), cannot, kept: async (name, v) => { if (v === undefined) return known.get(name) || null; known.delete(name); known.set(name, v); if (known.size > 300) known.delete(known.keys().next().value); } };
    function up() {
      if (worker) return worker;
      const w = worker = new Worker(WORKER);
      w.onmessage = async ({ data: d }) => {
        if (d.call) { try { const ok = await io[d.what](...d.x); w.postMessage({ answer: d.call, ok }, d.what === 'load' ? ok.map((a) => a.buffer) : []); } catch (e) { w.postMessage({ answer: d.call, no: e.message || String(e) }); } return; }
        if (d.sound) return void sound(...d.sound); if (d.heard) return void heard(...d.heard);
        if (d.own) { const [n, ...x] = d.own, o = owns.get(n); if (o) o.part(...x); return; }
        if (d.told) { const [n, m] = d.told, o = owns.get(n); if (o) { if (m.no !== undefined) owns.delete(n); o.told(m); } return; }
        const [, run, m] = d.tell, r = runs.get(run); if (!r) return;
        if (m.say !== undefined) r.say(m.say); else if (m.ready) { r.ready = true; if (r.there) r.there(m.ready.from); r.ok(Object.assign(m.ready, { run })); } else if (m.join || m.from === null) { if (r.there) r.there(m.from); } else if (m.error) { runs.delete(run); if (r.ready) r.say('It stopped: ' + m.error); else r.no(new Error(m.error)); }
      };
      w.onerror = (e) => { if (worker !== w) return; worker = null; w.terminate(); for (const r of runs.values()) if (r.ready) r.say('It stopped. Drag it here again.'); else r.no(new Error(e.message || 'the separator stopped')); runs.clear(); for (const [n, o] of [...owns]) { owns.delete(n); o.told({ no: 'the separator stopped' }); } };
      return w;
    }
    const live = (op, ...x) => { if (op === 'hint') up(); if (worker) worker.postMessage({ op, x }); if (op === 'keep') for (const [n, r] of runs) if (r.k === x[0] && (x[1] === null || (n !== x[1] && r.ready))) { runs.delete(n); if (!r.ready) r.no(new Error('given up')); } };
    // A second of it is enough to begin with: what comes later is put behind it on the sample.
    const start = (k, o, on) => { const run = ++count; for (const [n, r] of runs) if (r.k === k && !r.ready) { runs.delete(n); r.no(new Error('given up')); } return new Promise((ok, no) => { runs.set(run, Object.assign({ k, ok, no }, on)); on.run(run); up().postMessage({ op: 'start', x: [Object.assign({ k, run, lead: 1.2 }, o)] }); }); };
    const own = (f, o, on) => { const run = ++count; owns.set(run, on); up().postMessage({ op: 'own', x: [Object.assign({ run, name: nameOf(f), lead: 0.5 }, o)] }); return run; };
    const unown = (run) => { if (owns.delete(run) && worker) worker.postMessage({ op: 'unown', x: [run] }); };
    return { list, pick, again, remove, read, start, live, own, unown, get lack() { return lack; }, active: () => runs.size + owns.size > 0, waits: (run) => runs.has(run), file, has: (name) => String(name).startsWith('music:'), find: (name) => { const s = byName.get(name); return s ? { name: s.name, title: s.title, folder: s.folder } : null; }, open };
  }
  window.SSMusic = { create };
})();
