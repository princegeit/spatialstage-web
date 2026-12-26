// The Decks screen: the song that plays and the stems of other songs on it, as three running waveforms; the playlist
// with tempo, key and how well each song fits; and the saved remixes. One file for both pages (the rig loads it from
// /shared/deckui.js). What the decks do is in decks.js; here is only the window.
//
//   const win = SSDeckUI.create(page);   app.appendChild(win.el);   win.open(); win.close();   win.state(view)   win.refresh()
//
// `page` is what differs between the two pages:
//   send(msg)        a message for decks.js            wave(id)     async: Uint8Array, 3 bytes (low, mid, high) x 150 a second
//   library()        async: decks.js library()         songs()      [{ name, title, duration }] in the list's order
//   now()            { name, title, playing, position, duration }
//   play() prev() next() seek(sec) load(name)          colours      [stem 1's, stem 2's]
//   mutes            { of: stem, is(stem), set(stem, on), deck: [stem, stem] }: the page's own mutes; of(): the stems the song has
//   music            songs of this PC's folders that are not split: list({ q, from, count }) async: { folders, scanning, all, total, songs: [{ name, title, folder }], local,
//                    ask (a folder that may be opened again) }; add(path), remove(folder); browse(path) async: { path, parent, folders: [{ name, path }], songs }, or
//                    instead of it pick() and again(): the browser asks. win.musicChanged(): there is something new
//   changed()        win.busy may have changed: a deck is heard, or no longer
(function () {
  'use strict';
  const RATE = 150, TILE = 1500, TALL = 120, PHRASE = 8, STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const NAME = { vocals: 'Vocals', drums: 'Drums', bass: 'Bass', guitar: 'Guitar', piano: 'Piano', other: 'Melody' };
  const ALL = STEMS.length, RAW = /^music:/, ROWS = 200, SPLITS = ['vocals', 'drums', 'bass', 'other'];
  const ZOOMS = [25, 40, 65, 100, 160, 250];           // pixels a second
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // Bars of the song: evenly spaced, or (beat.at) where its beat was followed.
  const barTime = (B, b) => { const a = B.at, w = 4 * B.P; if (!a) return B.edge + b * w; const n = a.length - 1, i = clamp(Math.floor(b), 0, n - 1); return b < 0 ? a[0] + b * w : b > n ? a[n] + (b - n) * w : a[i] + (b - i) * (a[i + 1] - a[i]); };
  const barOf = (B, t) => { const a = B.at, w = 4 * B.P; if (!a) return (t - B.edge) / w; const n = a.length - 1; if (t < a[0]) return (t - a[0]) / w; if (t >= a[n]) return n + (t - a[n]) / w; let lo = 0, hi = n; while (hi - lo > 1) { const q = (lo + hi) >> 1; if (a[q] <= t) lo = q; else hi = q; } return lo + (t - a[lo]) / (a[lo + 1] - a[lo]); };
  const clock = (s) => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  const pref = (k, d) => { try { const v = localStorage.getItem('spatialstage.decks.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem('spatialstage.decks.' + k, JSON.stringify(v)); } catch (e) {} };
  const ICON = {
    prev: '<path d="M18 6v12l-9-6zM6.5 6v12" fill="currentColor"/>', next: '<path d="M6 6v12l9-6zM17.5 6v12" fill="currentColor"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>', pause: '<path d="M7 5.5h3.6v13H7zM13.4 5.5H17v13h-3.6z" fill="currentColor" stroke="none"/>',
  };
  const svg = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

  const CSS = `
  #app > #deckCol { flex: 1 1 0; padding: 12px; height: calc(100vh - 20px); height: calc(100dvh - 20px); overflow: hidden; }
  #app.decking > .panel:not(#deckCol):not(#sideCol) { display: none; }
  #app > #deckCol > .dk { flex: 1 1 auto; }
  .dk { --line: rgba(255,255,255,0.12); color-scheme: dark; display: grid; gap: 10px 14px; min-height: 0; text-align: left; font-size: 0.8rem; color: #ddd;
        grid-template: "head head head" auto "wave wave wave" minmax(210px, 1fr) "map map map" auto "arr arr arr" auto "mute mute mute" auto "d0 d1 lib" minmax(250px, 1.25fr) / minmax(230px, 1fr) minmax(230px, 1fr) minmax(330px, 1.35fr); }
  .dk [hidden] { display: none !important; }
  .dk button, .dk input { font-family: inherit; } .dk button { cursor: pointer; touch-action: manipulation; }
  .dk svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.9; display: block; }
  .dk :focus-visible { outline: 2px solid #0f8; outline-offset: 1px; }
  .dk p { margin: 0; line-height: 1.4; color: #aaa; }
  .dk-b { height: 32px; padding: 0 11px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: #ddd; font-size: 0.75rem; white-space: nowrap; }
  .dk-b:hover { background: rgba(255,255,255,0.12); } .dk-b:disabled { opacity: 0.4; cursor: default; }
  .dk-b.main { background: #0f8; border-color: #0f8; color: #111; font-weight: 700; }
  .dk-head { grid-area: head; display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; min-width: 0; }
  .dk-tr { display: flex; gap: 4px; } .dk-tr button { width: 40px; height: 36px; display: grid; place-items: center; padding: 0; }
  .dk-song { flex: 1 1 200px; min-width: 0; } .dk-song b { display: block; font-size: 1.05rem; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dk-song span { color: #aaa; font-variant-numeric: tabular-nums; }
  .dk-num { text-align: right; font-variant-numeric: tabular-nums; } .dk-num b { display: block; font-size: 1.05rem; color: #fff; } .dk-num span { font-size: 0.7rem; color: #999; }
  .dk-sw { display: flex; align-items: center; gap: 7px; height: 32px; padding: 0; border: 0; background: none; color: #aaa; font-size: 0.75rem; }
  .dk-sw i { width: 34px; height: 18px; border-radius: 9px; background: rgba(255,255,255,0.16); position: relative; } .dk-sw i::after { content: ''; position: absolute; left: 2px; top: 2px; width: 14px; height: 14px; border-radius: 50%; background: #ddd; transition: transform 0.15s; }
  .dk-sw[aria-checked=true] { color: #eee; } .dk-sw[aria-checked=true] i { background: #0f8; } .dk-sw[aria-checked=true] i::after { transform: translateX(16px); background: #111; }
  .dk-wave { grid-area: wave; position: relative; min-height: 0; background: #0a0a0c; border-radius: 10px; overflow: hidden; }
  .dk canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .dk-wave canvas { cursor: grab; touch-action: pan-y; } .dk-wave.drag canvas { cursor: grabbing; }
  .dk-zoom { position: absolute; right: 8px; top: 8px; display: flex; gap: 4px; } .dk-zoom button { width: 32px; padding: 0; background: #1c1c20; font-size: 1rem; }
  .dk-say { position: absolute; left: 0; right: 0; bottom: 0; padding: 9px 14px; background: rgba(10,10,12,0.88); color: #fc9 !important; }
  .dk-map { grid-area: map; position: relative; height: 104px; background: #0a0a0c; border-radius: 10px; overflow: hidden; } .dk-map canvas { cursor: pointer; touch-action: pan-y; }
  .dk-arr { grid-area: arr; min-width: 0; } .dk-arr .dk-row { margin-bottom: 4px; } .dk-arr .dk-row > span { flex: 1; min-width: 160px; } .dk-arr .box { position: relative; height: 76px; background: #0a0a0c; border-radius: 10px; overflow: hidden; } .dk-arr canvas { cursor: pointer; touch-action: pan-y; }
  .dk-deck { min-width: 0; min-height: 0; overflow-y: auto; border: 1px solid var(--line); border-top: 3px solid var(--c); border-radius: 10px; padding: 10px 12px; display: flex; flex-direction: column; gap: 9px; }
  .dk-deck.on { background: color-mix(in srgb, var(--c) 9%, transparent); }
  .dk-deck h3 { margin: 0; display: flex; align-items: center; gap: 8px; font-size: 0.8rem; color: var(--c); } .dk-deck h3 span { margin-left: auto; padding: 3px 9px; border-radius: 6px; font-weight: 700; font-size: 0.74rem; color: #bbb; background: rgba(255,255,255,0.08); font-variant-numeric: tabular-nums; } .dk-deck h3 span:empty { display: none; } .dk-deck h3 span.play { background: var(--c); color: #111; } .dk-deck h3 span.wait { background: none; box-shadow: inset 0 0 0 1px var(--c); color: var(--c); }
  .dk-deck .t { color: #fff; font-size: 1.05rem; font-weight: 700; overflow-wrap: anywhere; line-height: 1.3; } .dk-deck .err { color: #fb7; }
  .dk-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; } .dk-row label { color: #aaa; font-size: 0.75rem; display: flex; align-items: center; gap: 7px; min-height: 28px; } .dk-row > span { color: #aaa; font-size: 0.75rem; }
  .dk-row input[type=range] { flex: 1; min-width: 80px; accent-color: var(--c); } .dk-row output { min-width: 3em; text-align: right; font-variant-numeric: tabular-nums; }
  .dk-chip { height: 30px; padding: 0 10px; border-radius: 15px; border: 1px solid rgba(255,255,255,0.2); background: none; color: #aaa; font-size: 0.74rem; } .dk-chip[aria-pressed=true] { background: var(--c); border-color: var(--c); color: #111; font-weight: 700; }
  .dk-go { flex: 1; min-width: 100px; height: 38px; border: 0; border-radius: 9px; background: var(--c); color: #111; font-weight: 800; font-size: 0.82rem; } .dk-go.out { background: none; border: 2px solid var(--c); color: var(--c); } .dk-go:disabled { opacity: 0.35; cursor: default; }
  .dk-fits { display: flex; flex-direction: column; gap: 3px; } .dk-fits button { border: 0; border-radius: 7px; background: rgba(255,255,255,0.05); color: #ddd; text-align: left; padding: 7px 9px; font-size: 0.76rem; line-height: 1.3; } .dk-fits button:hover { background: rgba(255,255,255,0.12); } .dk-fits small { display: block; color: #999; font-size: 0.7rem; }
  .dk-lib { grid-area: lib; min-width: 0; min-height: 0; border: 1px solid var(--line); border-radius: 10px; display: flex; flex-direction: column; overflow: hidden; }
  .dk-tabs { display: flex; border-bottom: 1px solid var(--line); flex: none; } .dk-tabs button { flex: 1; height: 38px; border: 0; border-bottom: 2px solid transparent; background: none; color: #aaa; font-size: 0.8rem; } .dk-tabs button[aria-selected=true] { color: #fff; border-color: #0f8; font-weight: 700; }
  .dk-find { display: flex; gap: 6px; padding: 8px; flex: none; }
  .dk input[type=text], .dk input[type=search] { flex: 1; min-width: 0; height: 34px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); background: #101010; color: #eee; font-size: 0.82rem; }
  .dk-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 6px 6px; }
  .dk-s { display: grid; grid-template-columns: minmax(0, 1fr) 46px 36px 44px 40px auto; align-items: center; gap: 6px; border-radius: 7px; padding: 2px 4px 2px 0; font-variant-numeric: tabular-nums; color: #aaa; }
  .dk-s:hover { background: rgba(255,255,255,0.07); } .dk-s.on { background: rgba(0,255,136,0.13); } .dk-s.on .n { color: #0f8; font-weight: 700; }
  .dk-s .n { border: 0; background: none; color: #eee; text-align: left; padding: 0 0 0 8px; min-height: 34px; font-size: 0.82rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dk-s > span { text-align: right; font-size: 0.74rem; } .dk-s .fit, .dk-s .near { color: #0f8; } .dk-s .fit.mid { color: #cc6; }
  .dk-s div { display: flex; gap: 4px; } .dk-s div button { width: 32px; height: 28px; border-radius: 6px; border: 1px solid var(--c); background: none; color: var(--c); font-weight: 700; font-size: 0.75rem; } .dk-s div button.in { background: var(--c); color: #111; } .dk-s div button:disabled { opacity: 0.25; cursor: default; }
  .dk-s.top { font-size: 0.7rem; color: #888; padding: 0 4px 4px 0; flex: none; margin: 0 6px; } .dk-s.top:hover { background: none; } .dk-s.top b { font-weight: 500; padding-left: 8px; } .dk-s.top div { width: 68px; font-size: 0.7rem; }
  .dk-r { border: 1px solid var(--line); border-radius: 9px; padding: 9px 10px; margin-top: 6px; display: flex; flex-direction: column; gap: 6px; } .dk-r.on { border-color: #0f8; } .dk-r b { color: #fff; overflow-wrap: anywhere; } .dk-r p { font-size: 0.74rem; overflow-wrap: anywhere; }
  .dk-s, .dk-fits button { cursor: grab; } .dk-s .n { cursor: inherit; -webkit-user-select: none; user-select: none; }
  .dk-deck.drop, .dk-drops div.drop { outline: 3px solid var(--c); outline-offset: -3px; background: color-mix(in srgb, var(--c) 24%, transparent); } .dk.carry { cursor: grabbing; } .dk.carry .dk-deck { border-style: dashed; }
  .dk-ghost { position: fixed; z-index: 9999; left: 0; top: 0; max-width: 300px; padding: 8px 12px; border-radius: 8px; background: #0f8; color: #111; font-weight: 700; font-size: 0.82rem; pointer-events: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; box-shadow: 0 6px 20px rgba(0,0,0,0.5); }
  .dk-drops { position: fixed; z-index: 9998; left: 8px; right: 8px; top: 8px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px; pointer-events: none; } .dk-drops div { height: 84px; display: grid; place-items: center; border: 2px dashed var(--c); border-radius: 10px; background: #17171b; color: var(--c); font-weight: 800; } .dk-drops.tap { pointer-events: auto; } .dk-drops.tap div { padding: 0 8px; text-align: center; font-size: 0.82rem; cursor: pointer; }
  .dk-empty { padding: 14px 8px; }
  .dk-chip:disabled { opacity: 0.3; cursor: default; } .dk-chip.all { border-style: dashed; } .dk-chip.all[aria-pressed=true] { border-style: solid; }
  .dk-mutes { grid-area: mute; display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; } .dk-mutes > span { color: #aaa; font-size: 0.75rem; margin-right: 2px; }
  .dk-mute { height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.2); background: none; color: #ddd; font-size: 0.75rem; } .dk-mute[aria-pressed=true] { background: rgba(255,60,60,0.22); border-color: #f55; color: #f99; font-weight: 700; } .dk-row .dk-mute { height: 38px; }
  .dk-deck .say { color: #fc9; } .dk p.dk-err { color: #fb7; } .dk-deck .lbl { font-size: 0.72rem; color: #999; margin: 0 0 -4px; }
  .dk-s.raw { grid-template-columns: minmax(0, 1fr) auto; } .dk-f { position: sticky; top: 0; background: #17171b; padding: 7px 8px 5px; font-size: 0.72rem; font-weight: 700; color: #aaa !important; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dk-folders { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 0 8px 8px; flex: none; } .dk-folders .f { display: flex; align-items: center; gap: 2px; max-width: 100%; padding-left: 10px; border-radius: 8px; background: rgba(255,255,255,0.08); font-size: 0.74rem; color: #ddd; } .dk-folders .f b { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .dk-folders .f button { width: 28px; height: 28px; border: 0; background: none; color: #aaa; } .dk-folders p { flex: 1 0 100%; font-size: 0.72rem; }
  .dk-dir { display: block; width: 100%; min-height: 36px; border: 0; border-radius: 7px; background: none; color: #eee; text-align: left; padding: 6px 10px; font-size: 0.82rem; overflow-wrap: anywhere; } .dk-dir:hover { background: rgba(255,255,255,0.08); } .dk-more { width: 100%; margin-top: 6px; }
  @media (max-width: 1100px) { #app > #deckCol { height: auto; overflow: visible; }
    .dk { grid-template: "head head" auto "wave wave" 250px "map map" auto "arr arr" auto "mute mute" auto "d0 d1" auto "lib lib" auto / minmax(0, 1fr) minmax(0, 1fr); } .dk-deck { overflow: visible; } .dk-lib { height: 480px; } }
  @media (max-width: 620px) { #app > #deckCol { padding: 8px; } .dk { grid-template: "head" auto "wave" 220px "map" auto "arr" auto "mute" auto "d0" auto "d1" auto "lib" auto / minmax(0, 1fr); }
    .dk-s { grid-template-columns: minmax(0, 1fr) 38px 32px 38px auto; } .dk-s > .len { display: none; } .dk-b, .dk-chip, .dk-mute { height: 36px; } .dk input[type=text], .dk input[type=search] { font-size: 16px; height: 40px; } }`;

  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(cls, text, fn, title) { const b = h('button', cls, text); b.type = 'button'; if (title) b.title = title; b.addEventListener('click', fn); return b; }
  const set = (e, text) => { if (e.textContent !== text) e.textContent = text; };

  // The waveform as pictures of ten seconds each: low, mid and high laid over each other.
  class Wave {
    constructor(data, colours) { this.data = data; this.colours = colours; this.n = Math.floor(data.length / 3); this.tiles = []; let top = 1; for (let i = 0; i < data.length; i++) if (data[i] > top) top = data[i]; this.scale = TALL / 2 / Math.min(255, top); }
    tile(i) {
      if (this.tiles[i]) return this.tiles[i];
      const c = document.createElement('canvas'), from = i * TILE, w = Math.min(TILE, this.n - from); c.width = Math.max(1, w); c.height = TALL; const g = c.getContext('2d');
      this.colours.forEach((colour, band) => { g.fillStyle = colour; for (let x = 0; x < w; x++) { const v = this.data[(from + x) * 3 + band] * this.scale * [1, 0.9, 1.1][band]; if (v > 0.4) g.fillRect(x, TALL / 2 - v, 1, 2 * v); } });
      return this.tiles[i] = c;
    }
    draw(g, t0, t1, x0, pxs, y, tall) {
      for (let i = Math.max(0, Math.floor(t0 * RATE / TILE)); i * TILE < Math.min(this.n, t1 * RATE); i++) { const c = this.tile(i); g.drawImage(c, x0 + (i * TILE / RATE - t0) * pxs, y, c.width / RATE * pxs, tall); }
    }
    // The whole of it, w pixels wide.
    all(g, w, y, tall, length) {
      const step = length * RATE / w;
      this.colours.forEach((colour, band) => { g.fillStyle = colour; for (let x = 0; x < w; x++) { let v = 0; for (let i = Math.floor(x * step), e = Math.min(this.n, Math.floor((x + 1) * step) + 1); i < e; i++) v = Math.max(v, this.data[i * 3 + band]); v *= this.scale * tall / TALL; if (v > 0.3) g.fillRect(x, y + tall / 2 - v, 1, 2 * v); } });
    }
  }

  class DeckWindow {
    constructor(page) {
      this.page = page; this.view = null; this.waves = new Map(); this.libOf = null; this.lib = {}; this.zoom = clamp(pref('zoom', 3), 0, ZOOMS.length - 1); this.tab = 'songs'; this.best = pref('best', false); this.drag = null;
      const [a, b] = page.colours; this.tint = [['#2458d6', '#35c7e8', '#f4fbff'], ['#9a5a10', a, '#fff6e6'], ['#8d2a75', b, '#ffeefa']];
      const style = h('style'); style.textContent = CSS; document.head.appendChild(style);
      this._build();
      const frame = () => { if (this.isOpen) { requestAnimationFrame(frame); try { this._draw(); } catch (e) { console.error('decks', e); } } else this.running = false; };
      this._run = () => { if (!this.running) { this.running = true; requestAnimationFrame(frame); } };
    }
    get isOpen() { return !this.el.hidden; }
    // What the player does; of a song played in pieces (a DJ mix), within the piece the waveforms are of.
    _now() { const n = this.page.now(), v = this.view; return v && v.piece && v.song && v.song.name === n.name ? Object.assign({}, n, { position: n.position - v.offset, duration: v.length || n.duration }) : n; }
    _seek(t) { const v = this.view; this.page.seek(t + (v && v.piece && v.song && v.song.name === this.page.now().name ? v.offset : 0)); }
    get busy() { return !!this.view && this.view.decks.some((d) => d.heard); }
    open() { this.el.hidden = false; if (this.view && this.view.fresh) this.page.send({ on: true }); this._paint(); this._run(); }
    close() { this.el.hidden = true; this.drag = null; if (this.carry) this._drop(); }
    state(v) { const was = this.busy; this.view = v; if (this.isOpen) this._paint(); if (was !== this.busy && this.page.changed) this.page.changed(); }
    refresh() { if (this.isOpen) this._paint(); }

    _build() {
      const page = this.page, send = (m) => page.send(m);
      const root = this.root = h('div', 'dk'); this.el = h('section', 'panel'); this.el.id = 'deckCol'; this.el.hidden = true; this.el.setAttribute('aria-label', 'Decks'); this.el.append(root);
      // Typing here is not for the page's shortcuts.
      for (const t of ['keydown', 'keyup', 'keypress']) this.el.addEventListener(t, (e) => { if (e.target.matches('input')) e.stopPropagation(); });
      const sw = (text, title, key) => { const s = button('dk-sw', '', () => send({ [key]: s.getAttribute('aria-checked') !== 'true' }), title); s.setAttribute('role', 'switch'); s.append(h('i'), text); return s; };

      const head = h('div', 'dk-head'), tr = h('div', 'dk-tr'), song = h('div', 'dk-song'), num = h('div', 'dk-num');
      const icon = (n, label, fn) => { const x = button('dk-b', '', fn, label); x.setAttribute('aria-label', label); x.innerHTML = svg(n); return x; };
      this.playBtn = icon('play', 'Play', () => page.play()); this.playBtn.classList.add('main'); tr.append(icon('prev', 'Previous song', () => page.prev()), this.playBtn, icon('next', 'Next song', () => page.next()));
      song.append(this.titleEl = h('b'), this.timeEl = h('span')); num.append(this.bpmEl = h('b'), this.keyEl = h('span'));
      this.onSw = sw('Decks', 'Play stems of other songs along with the song', 'on'); this.autoSw = sw('Pick for me', 'Find fitting stems for every song by itself, and new ones when they are over', 'auto');
      this.saveBtn = button('dk-b main', 'Save remix', () => this._save(false), 'Keep this song with the stems on it, to play again');
      head.append(tr, song, num, this.onSw, this.autoSw, this.saveBtn);

      this.waveBox = h('div', 'dk-wave'); this.waveBox.style.gridArea = 'wave'; this.cv = h('canvas'); this.cv.setAttribute('role', 'img'); this.cv.setAttribute('aria-label', 'Waveforms of the song, Stem 1 and Stem 2 around the present moment');
      const zoom = h('div', 'dk-zoom'), z = (d) => { this.zoom = clamp(this.zoom + d, 0, ZOOMS.length - 1); setPref('zoom', this.zoom); };
      const minus = button('dk-b', '−', () => z(-1), 'Show more of the song'), plus = button('dk-b', '+', () => z(1), 'Look closer'); minus.setAttribute('aria-label', 'Zoom out'); plus.setAttribute('aria-label', 'Zoom in'); zoom.append(minus, plus);
      this.sayEl = h('p', 'dk-say'); this.sayEl.setAttribute('aria-live', 'polite'); this.waveBox.append(this.cv, zoom, this.sayEl);
      this.waveBox.title = 'Drag to move through the song. Tap a bar of Stem 1 or Stem 2 to switch it on or off.';
      this.cv.addEventListener('wheel', (e) => { e.preventDefault(); if (Date.now() - (this.wheeled || 0) > 120) { this.wheeled = Date.now(); z(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
      this._scrub();
      this.mapBox = h('div', 'dk-map'); this.map = h('canvas'); this.map.setAttribute('role', 'img'); this.map.setAttribute('aria-label', 'The whole song, and where Stem 1 and Stem 2 are heard'); this.mapBox.append(this.map); this.mapBox.title = 'The whole song: tap the waveform to go there; tap or drag the blocks to choose where Stem 1 and Stem 2 are heard.';
      this._blocks();

      // The arrangement: which layer of each stem is heard where (layers.js).
      this.arrBox = h('div', 'dk-arr'); const arrRow = h('div', 'dk-row'), arrIn = h('div', 'box'); this.arr = h('canvas'); this.arr.setAttribute('role', 'img'); this.arr.setAttribute('aria-label', 'Where each stem is the song’s own and where it is the live separator’s'); this.arrSay = h('span');
      this.backBtn = button('dk-b main', 'Back to arrangement', () => send({ back: true }), 'The stems you switched by hand follow their lanes again'); this.recSw = sw('Record switches', 'Song / Live switches you make on the cards are written into the lanes as the song plays', 'record');
      this.wipeBtn = button('dk-b', 'Clear', () => send({ wipe: true }), 'The song’s own stems everywhere'); arrIn.append(this.arr); arrIn.title = 'Tap or drag: lit = the live separator is heard there, dark = the song’s own stem.'; arrRow.append(this.arrSay, this.backBtn, this.recSw, this.wipeBtn); this.arrBox.append(arrRow, arrIn); this._arranging();

      this.muteRow = h('div', 'dk-mutes'); this.muteBtns = []; this.muteRow.append(h('span', '', 'Mute in the song')); if (page.mutes) root.append(this.muteRow);
      const mute = (stem, text, what) => { const b = button('dk-mute', text, () => { page.mutes.set(stem, !page.mutes.is(stem)); this._mutes(); }, 'Mute ' + what); b.setAttribute('aria-label', 'Mute ' + what); this.muteBtns.push([b, stem, text]); return b; };
      for (const s of STEMS) this.muteRow.append(mute(s, NAME[s], `the song’s ${NAME[s].toLowerCase()}`)); this._muter = mute;
      this.dk = [0, 1].map((k) => this._deck(k, send));

      const lib = h('div', 'dk-lib'), tabs = h('div', 'dk-tabs'); tabs.setAttribute('role', 'tablist'); this.tabs = {};
      for (const [id, text] of [['songs', 'Playlist'], ...(page.music ? [['music', 'Music folder']] : []), ['saved', 'Saved remixes']]) { const t = this.tabs[id] = button('', text, () => { this.tab = id; this._library(true); }); t.setAttribute('role', 'tab'); tabs.append(t); }
      this.findRow = h('div', 'dk-find'); this.find = h('input'); this.find.type = 'search'; this.find.placeholder = 'Find a song'; this.find.setAttribute('aria-label', 'Find a song'); this.find.addEventListener('input', () => { if (this.tab !== 'music') return this._library(true); clearTimeout(this.findSoon); this.findSoon = setTimeout(() => this._ask(), 160); });
      this.bestBtn = button('dk-chip', 'Best fit first', () => { this.best = !this.best; setPref('best', this.best); this._library(true); }, 'Sort by how well a song goes with the one that plays'); this.bestBtn.style.setProperty('--c', '#0f8'); this.findRow.append(this.find, this.bestBtn);
      this.topRow = h('div', 'dk-s top'); this.topRow.append(h('b', '', 'Song'), h('span', '', 'BPM'), h('span', '', 'Key'), h('span', '', 'Fit'), h('span', 'len', 'Length'), h('div', '', 'To stem'));
      this.listEl = h('div', 'dk-list'); this.folderRow = h('div', 'dk-folders'); this.folderRow.hidden = true; lib.append(tabs, this.findRow, this.folderRow, this.topRow, this.listEl); this._carrying();
      root.append(head, this.waveBox, this.mapBox, this.arrBox, this.muteRow, this.dk[0].el, this.dk[1].el, lib);
    }

    _deck(k, send) {
      const el = h('section', 'dk-deck'), d = { el }; el.style.gridArea = 'd' + k; el.style.setProperty('--c', this.page.colours[k]); el.setAttribute('aria-label', 'Stem ' + (k + 1));
      const top = h('h3', '', 'Stem ' + (k + 1)); d.state = h('span'); top.append(d.state); d.title = h('div', 't'); d.why = h('p'); d.err = h('p', 'err'); d.say = h('p', 'say'); d.say.setAttribute('aria-live', 'polite');
      const chips = h('div', 'dk-row'); d.chips = {};
      for (const s of STEMS) chips.append(d.chips[s] = button('dk-chip', NAME[s], () => { const now = this._lit(k), next = now.length === ALL ? [s] : now.includes(s) ? now.filter((x) => x !== s) : [...now, s]; this._choose(k, next); }));
      chips.append(d.all = button('dk-chip all', 'Whole song', () => this._choose(k, this._lit(k).length === ALL ? [] : STEMS.slice()), 'The song as it is, not single stems of it')); d.lbl = h('p', 'lbl');
      const go = h('div', 'dk-row'); d.go = button('dk-go', 'Bring in', () => send({ deck: k, bring: !this.view.decks[k].heard })); go.append(d.go, ...(this.page.mutes ? [this._muter(this.page.mutes.deck[k], 'Mute', 'Stem ' + (k + 1))] : []), d.next = button('dk-b', 'Another', () => send({ deck: k, next: true }), 'Take stems of another fitting song'), d.clear = button('dk-b', 'Clear', () => send({ deck: k, clear: true }), 'Take these stems off'));
      const shift = h('div', 'dk-row'); d.shift = [[-8, '← 8'], [-1, '← 1'], [1, '1 →'], [8, '8 →']].map(([n, t]) => button('dk-b', t, () => send({ deck: k, shift: n }), `Move them ${Math.abs(n)} ${Math.abs(n) === 1 ? 'bar' : 'bars'} ${n < 0 ? 'earlier' : 'later'}`)); shift.append(h('span', '', 'Move by bars'), ...d.shift);
      const gain = h('div', 'dk-row'); d.gain = h('input'); d.gain.type = 'range'; d.gain.min = 0; d.gain.max = 1.5; d.gain.step = 0.05; d.gain.setAttribute('aria-label', 'Volume of Stem ' + (k + 1)); d.gain.addEventListener('input', () => { set(d.vol, Math.round(d.gain.value * 100) + '%'); send({ deck: k, gain: Number(d.gain.value) }); }); d.vol = h('output'); gain.append(h('span', '', 'Volume'), d.gain, d.vol);
      const duck = h('div', 'dk-row'), l = h('label'); d.duck = h('input'); d.duck.type = 'checkbox'; d.duck.addEventListener('change', () => send({ deck: k, duck: d.duck.checked })); l.append(d.duck, d.duckText = h('span')); duck.append(l);
      d.work = h('div'); d.work.style.display = 'contents'; d.work.append(go, shift, gain, duck);
      d.fitsHead = h('p', '', 'Also fits'); d.fits = h('div', 'dk-fits'); el.append(top, d.title, d.why, d.say, d.err, d.lbl, chips, d.work, d.fitsHead, d.fits); d.k = k; return d;
    }

    // The stems that are lit on a deck: those it has, or, empty, those the next song is to bring.
    _lit(k) { const x = this.view.decks[k]; return x.name ? x.stems : x.want; }
    _choose(k, stems) { const x = this.view.decks[k]; if (!x.name) this.page.send({ deck: k, want: stems }); else if (stems.length) this.page.send({ deck: k, stems }); }
    // As the page's own mute buttons say, which may change by themselves.
    _mutes() { const m = this.page.mutes; if (!m) return; const has = m.of(); for (const [b, stem, text] of this.muteBtns) { const on = String(!!m.is(stem)), gone = STEMS.includes(stem) && !has.includes(stem); if (b.getAttribute('aria-pressed') !== on) { b.setAttribute('aria-pressed', on); set(b, on === 'true' ? (text === 'Mute' ? 'Muted' : text + ' muted') : text); } if (b.hidden !== gone) b.hidden = gone; } }

    /* ---- what is written ---- */

    _paint() {
      const v = this.view, now = this._now(); if (!v) return;
      this.onSw.setAttribute('aria-checked', String(v.on)); this.autoSw.setAttribute('aria-checked', String(v.auto)); this.autoSw.disabled = !v.on; this.saveBtn.disabled = !v.canSave;
      set(this.titleEl, now.title || 'No song'); const f = (this.lib && this.lib[now.name]) || {}, bpm = v.beat ? 60 / v.beat.P : f.bpm, key0 = v.key || f.key; set(this.bpmEl, !bpm ? '' : (!v.beat && f.loose ? '~' + Math.round(bpm) : bpm.toFixed(1)) + ' BPM'); set(this.keyEl, key0 ? `Key ${v.camelot || f.camelot || ''} (${key0})` : '');
      const say = v.note ? v.note : !v.on ? 'The Decks are off: songs play as they are. Switch them on to mix other songs’ stems in.' : v.replaying ? 'Preparing your remix. It starts by itself in a moment.' : v.why || (v.state === 'look' ? 'Looking at this song: its beat, key and waveform…' : !v.song ? 'Pick a song from the playlist and press play.' : '');
      set(this.sayEl, say); this.sayEl.hidden = !say;
      this.dk.forEach((d, k) => {
        const x = v.decks[k], there = !!x.name, ready = x.state === 'ready';
        d.el.classList.toggle('on', x.heard); d.st = x.state === 'work' ? 'work' : x.heard ? 'play' : ready ? 'wait' : ''; d.state.className = d.st; this._when(d, x);
        set(d.title, there ? x.title : 'Nothing here'); set(d.why, there ? x.why : !x.error ? 'Drag any song here, or press 1 / 2 beside it.' : ''); d.why.hidden = !d.why.textContent; set(d.err, x.error || ''); d.err.hidden = !x.error; set(d.say, x.say || ''); d.say.hidden = !x.say;
        const lit = this._lit(k), whole = lit.length === ALL; set(d.lbl, there ? 'What plays of it' : lit.length ? 'A song put here brings' : 'Choose what a song brings here, or leave it: what fits best, or all of an unsplit song'); d.all.setAttribute('aria-pressed', String(whole));
        d.work.hidden = !there || (x.state === 'work' && !x.stems.length); for (const s of STEMS) { const c = d.chips[s], no = x.raw && !SPLITS.includes(s); c.setAttribute('aria-pressed', String(!whole && lit.includes(s))); c.disabled = no; c.title = no ? 'Only from a song that was split' : x.raw && s === 'other' ? 'Everything but the voice, drums and bass' : ''; }
        set(d.go, x.heard ? 'Take out' : 'Bring in'); d.go.classList.toggle('out', x.heard); d.go.disabled = !ready; d.shift.forEach((b) => { b.disabled = !ready; });
        if (!window.SSUI || !SSUI.beingTouched(d.gain)) { d.gain.value = x.gain; set(d.vol, Math.round(x.gain * 100) + '%'); } d.duck.checked = x.duck; set(d.duckText, whole ? 'Mute the song meanwhile' : `Mute the song’s own ${x.stems.map((s) => NAME[s].toLowerCase()).join(' and ')} meanwhile`);
        const fits = x.matches.filter((m) => m.name !== x.name).slice(0, 6), sig = JSON.stringify(fits); d.fitsHead.hidden = !fits.length;
        if (sig !== d.sig) { d.sig = sig; d.fits.textContent = ''; for (const m of fits) { const b = button('', m.title, () => this.page.send({ deck: k, from: m.name, stems: m.stems })); b.carried = { name: m.name, title: m.title, stems: m.stems }; b.append(h('small', '', m.stems.map((s) => NAME[s]).join(' + ') + (m.why ? ' · ' + m.why : ''))); d.fits.append(b); } }
      });
      const a = v.arr; this.arrBox.hidden = !a;
      if (a) {
        const names = a.over.map((s) => NAME[s]).join(', '); set(this.arrSay, a.over.length ? `Arrangement: ${names} switched by hand${a.record ? ', being recorded' : ''}` : 'Arrangement: lit = Live, dark = Song');
        this.backBtn.hidden = !a.over.length; this.recSw.setAttribute('aria-checked', String(a.record)); this.wipeBtn.disabled = !a.stems.some((s) => a.lanes[s].includes('1'));
      }
      const key = v.lib + '|' + (v.song && v.song.name);
      if (key !== this.libOf) { this.libOf = key; clearTimeout(this.libSoon); this.libSoon = setTimeout(() => this.page.library().then((l) => { this.lib = l || {}; this._paint(); }, () => {}), 150); }
      this._library();
    }

    // What a deck does now, with the bars until it comes in or goes out.
    _when(d, x, b) {
      let t = d.st === 'work' ? 'Preparing…' : d.st === 'play' ? 'Playing' : d.st === 'wait' ? 'Waiting' : '';
      if (b !== undefined) d.bar = b; if (d.bar >= 0 && (d.st === 'play' || d.st === 'wait')) { const i = x.cells.indexOf(d.st === 'play' ? '0' : '1', Math.floor(d.bar) + (d.st === 'play' ? 1 : 0)), n = i < 0 ? 0 : Math.ceil(i - d.bar), w = n === 1 ? '1 bar' : n + ' bars'; if (n > 0) t += d.st === 'play' ? `, ${w} more` : `, in ${w}`; }
      set(d.state, t + (x.busyWith ? ' · next one is being prepared' : ''));
    }

    _library(force) {
      const v = this.view, songs = this.page.songs(), now = this._now(), saved = this.tab === 'saved', raw = this.tab === 'music'; if (!v) return;
      for (const id in this.tabs) this.tabs[id].setAttribute('aria-selected', String(id === this.tab));
      set(this.tabs.songs, `Playlist (${songs.length})`); set(this.tabs.saved, `Saved remixes (${v.remixes.length})`); this.findRow.hidden = saved || !!(raw && this.at); this.topRow.hidden = saved || raw; this.folderRow.hidden = !raw; this.bestBtn.hidden = raw; if (raw && !this.mus) this._ask(); this.bestBtn.setAttribute('aria-pressed', String(this.best));
      const sig = raw ? JSON.stringify(['music', this.musN, this.at, now.title, v.decks.map((d) => d.name)]) : saved ? JSON.stringify([v.remixes, v.remix, v.replaying, v.canSave, v.set]) : JSON.stringify([songs, now.name, this.lib, v.decks.map((d) => d.name), v.state]);
      if (this.renaming && !force) return; if ((sig === this.listSig || this.carry) && !force) return; this.listSig = sig; this.renaming = null;
      const at = this.listEl.scrollTop, had = this.listWas; this.listEl.textContent = ''; this.listWas = this.tab;
      if (raw) this._music(v, now); else if (saved) this._saved(v); else this._songs(v, songs, now);
      if (had === this.tab) this.listEl.scrollTop = at;
      if (!saved && !raw && this.shownSong !== now.name) { this.shownSong = now.name; const on = this.listEl.querySelector('.on'); if (on && !this.find.value) this.listEl.scrollTop = on.offsetTop - this.listEl.offsetTop - 60; }
    }
    _songs(v, songs, now) {
      const q = this.find.value.trim().toLowerCase(), f = (s) => this.lib[s.name] || {}; let list = songs.filter((s) => !q || s.title.toLowerCase().includes(q));
      if (this.best) list = list.map((s, i) => [s, i]).sort(([a, i], [b, j]) => (f(b).fit === undefined || f(b).fit === null ? -1 : f(b).fit) - (f(a).fit === undefined || f(a).fit === null ? -1 : f(a).fit) || i - j).map(([s]) => s);
      const box = document.createDocumentFragment();
      for (const s of list) {
        const i = f(s), on = s.name === now.name, row = h('div', 'dk-s' + (on ? ' on' : '')), n = button('n', s.title, () => this.page.load(s.name), 'Play ' + s.title), send = h('div'); if (on) n.setAttribute('aria-current', 'true');
        const fit = typeof i.fit === 'number' ? h('span', 'fit' + (i.fit < 0.6 ? ' mid' : ''), Math.round(i.fit * 100) + '%') : h('span', '', '');
        if (i.how) fit.title = i.how; const key = h('span', i.near && !on ? 'near' : '', i.camelot || ''); if (i.key) key.title = i.key + (i.near && !on ? ': goes with the key of the song that plays' : '');
        for (const k of [0, 1]) { const b = button(v.decks[k].name === s.name ? 'in' : '', String(k + 1), () => this.page.send({ deck: k, from: s.name }), `Put stems of this song on Stem ${k + 1}`); b.setAttribute('aria-label', `${s.title} to Stem ${k + 1}`); b.style.setProperty('--c', this.page.colours[k]); send.append(b); }
        row.carried = { name: s.name, title: s.title };
        row.append(n, h('span', '', i.bpm ? (i.loose ? '~' : '') + Math.round(i.bpm) : ''), key, fit, h('span', 'len', s.duration ? clock(s.duration) : ''), send); box.append(row);
      }
      if (!list.length) box.append(h('p', 'dk-empty', songs.length ? 'No song by that name.' : 'No songs yet.'));
      this.listEl.append(box);
    }
    /* ---- songs that are not split, out of folders of this PC ---- */

    async _ask(more) {
      const q = this.find.value.trim(), n = this.musAsk = (this.musAsk || 0) + 1, had = more && this.mus ? this.mus.songs : []; if (!this.mus) this.mus = { folders: [], songs: [], all: 0, total: 0, first: true };
      try { const r = await this.page.music.list({ q, from: had.length, count: ROWS }); if (n !== this.musAsk) return; this.mus = Object.assign(r, { songs: [...had, ...r.songs], q }); } catch (e) { if (n !== this.musAsk) return; this.mus = { folders: [], songs: [], all: 0, total: 0, error: 'The music folder cannot be read: ' + e.message }; }
      this.musN = (this.musN || 0) + 1; if (this.tab === 'music') this._library();
    }
    musicTab() { this.tab = 'music'; this._library(true); }
    musicChanged() { if (this.tab === 'music' && this.isOpen) { clearTimeout(this.musSoon); this.musSoon = setTimeout(() => this._ask(), 200); } else this.mus = null; }
    async _go(path) { try { this.at = await this.page.music.browse(path); this.atErr = ''; } catch (e) { this.at = this.at || { path: '', parent: null, folders: [], songs: 0 }; this.atErr = e.message; } this._library(true); }
    async _do(f) { try { await f(); this.at = null; this.atErr = ''; } catch (e) { this.atErr = e.message; } this.mus = null; this._library(true); }
    _music(v, now) {
      const m = this.mus || { folders: [], songs: [] }, api = this.page.music, may = m.local !== false, box = document.createDocumentFragment(), r = this.folderRow; r.textContent = '';
      if (this.at) {                                 // choosing a folder
        const a = this.at; r.append(h('p', '', a.path || 'Where is your music? Pick a drive.')); if (this.atErr) r.append(h('p', 'dk-err', this.atErr));
        if (a.path) r.append(button('dk-b main', a.songs ? `Open this folder (${a.songs} songs in it)` : 'Open this folder', () => this._do(() => api.add(a.path)), 'All songs in it and in the folders inside it'));
        if (a.parent !== null) r.append(button('dk-b', 'Up', () => this._go(a.parent))); r.append(button('dk-b', 'Cancel', () => { this.at = null; this.atErr = ''; this._library(true); }));
        for (const f of a.folders) box.append(button('dk-dir', f.name, () => this._go(f.path))); if (!a.folders.length) box.append(h('p', 'dk-empty', 'No folders in here.')); this.listEl.append(box); return;
      }
      for (const f of m.folders) { const x = h('div', 'f'), t = h('b', '', f); t.title = f; x.append(t); if (may) { const del = button('', '×', () => this._do(() => api.remove(f)), 'Take this folder off the list. Nothing is deleted.'); del.setAttribute('aria-label', 'Take ' + f + ' off the list'); x.append(del); } else x.style.paddingRight = '10px'; r.append(x); }
      if (m.ask) r.append(button('dk-b main', `Open “${m.ask}” again`, () => this._do(() => api.again()), 'The browser asks once more'));
      if (may) r.append(button('dk-b' + (m.folders.length || m.ask ? '' : ' main'), m.folders.length ? 'Add a folder' : 'Open a folder', () => (api.pick ? this._do(() => api.pick()) : this._go(''))));
      if (m.scanning || m.error || this.atErr || m.folders.length) r.append(h('p', '', m.error || this.atErr || (m.scanning ? `Looking through the folder… ${m.all ? m.all + ' songs so far' : ''}` : m.q ? `${m.total} of ${m.all} songs` : `${m.all} songs`)));
      let folder = null;
      for (const s of m.songs) {
        if (s.folder !== folder) { folder = s.folder; box.append(h('p', 'dk-f', folder)); }
        const on = s.title === now.title, row = h('div', 'dk-s raw' + (on ? ' on' : '')), n = button('n', s.title, () => this._put(s, 0), 'Play ' + s.title), send = h('div');
        for (const k of [0, 1]) { const b = button(v.decks[k].name === s.name ? 'in' : '', String(k + 1), () => this._put(s, k + 1), `Put this song on Stem ${k + 1}`); b.setAttribute('aria-label', `${s.title} to Stem ${k + 1}`); b.style.setProperty('--c', this.page.colours[k]); send.append(b); }
        row.carried = { name: s.name, title: s.title }; row.append(n, send); box.append(row);
        // Rested on: it may be wanted next, so its beat is looked for already.
        row.addEventListener('pointerenter', (e) => { clearTimeout(this.resting); if (e.pointerType === 'mouse') this.resting = setTimeout(() => this._hint(s.name), 350); }); row.addEventListener('pointerleave', () => clearTimeout(this.resting)); row.addEventListener('pointerdown', () => this._hint(s.name));
      }
      if (m.songs.length < m.total) box.append(button('dk-b dk-more', `Show more (${m.total - m.songs.length} left)`, () => this._ask(true)));
      if (!m.songs.length && !m.first && !m.scanning && !m.error) box.append(h('p', 'dk-empty', m.folders.length ? 'No song by that name.' : m.ask ? 'Its songs are here again as soon as you open it.' : may ? 'Open the folder your music is in. Songs in it need not be split: click one to play it, or drag it onto a stem, and only the part you chose there is heard: it is separated while it plays.' : 'No music folder yet. It is chosen on the PC itself: Decks, Music folder.'));
      this.listEl.append(box);
    }
    _saved(v) {
      if (v.set) { const b = button('dk-b', 'Save the DJ mix that plays', () => this._save(true)); b.style.margin = '8px 0 2px'; this.listEl.append(b); }
      if (!v.remixes.length) this.listEl.append(h('p', 'dk-empty', 'Nothing saved yet. Press “Save remix” while stems of other songs are on the song.'));
      for (const r of v.remixes) {
        const row = h('div', 'dk-r' + (r.id === v.remix ? ' on' : '')), name = h('b', '', r.name), act = h('div', 'dk-row');
        const del = button('dk-b', 'Delete', () => { if (del.sure) this.page.send({ remove: r.id }); else { del.sure = true; set(del, 'Really delete?'); setTimeout(() => { del.sure = false; set(del, 'Delete'); }, 3000); } });
        const ren = button('dk-b', 'Rename', () => { const i = h('input'); i.type = 'text'; i.value = r.name; i.maxLength = 80; i.setAttribute('aria-label', 'New name'); this.renaming = r.id; name.replaceWith(i); i.focus(); i.select(); let done = false; const end = (keep) => { if (done) return; done = true; this.renaming = null; const t = i.value.trim(); i.replaceWith(name); if (keep && t && t !== r.name) { name.textContent = t; this.page.send({ rename: r.id, name: t }); } }; i.addEventListener('keydown', (e) => { if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); }); i.addEventListener('blur', () => end(true)); });
        const play = button('dk-b main', r.id === v.replaying ? 'Preparing…' : 'Replay', () => this.page.send({ replay: r.id })); play.disabled = r.id === v.replaying;
        act.append(play, ren, del); row.append(name, h('p', '', (r.kind === 'set' ? 'DJ mix: ' : `On ${r.song}: `) + r.what), act); this.listEl.append(row);
      }
    }
    _save(whole) { this.page.send({ save: '', set: whole }); this.tab = 'saved'; this.listSig = ''; this._library(true); }

    /* ---- what is drawn ---- */

    _wave(id, lane) {
      if (!id) return null;
      const w = this.waves.get(id); if (w !== undefined) return w;
      this.waves.set(id, null); for (const old of [...this.waves.keys()].slice(0, -8)) this.waves.delete(old);
      this.page.wave(id).then((data) => { if (!data.length) throw new Error('not yet'); return data; }).then((data) => { this.waves.set(id, new Wave(data, this.tint[lane])); this.mapSig = ''; }, () => { setTimeout(() => this.waves.delete(id), 2000); });
      return null;
    }
    _size(cv) { const r = Math.min(2, window.devicePixelRatio || 1), w = cv.clientWidth, t = cv.clientHeight; if (cv.width !== Math.round(w * r) || cv.height !== Math.round(t * r)) { cv.width = Math.round(w * r); cv.height = Math.round(t * r); this.mapSig = ''; } const g = cv.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); return [g, w, t]; }
    _lanes(tall) { const a = tall * 0.4, b = tall * 0.3; return [[0, a], [a, b], [a + b, b]]; }
    _length(now) { return (this.view && this.view.length) || now.duration || 0; }

    _draw() {
      this._mutes();
      const now = this._now(), v = this.view; if (!v) return;
      const mine = v.song && v.song.name === now.name, at = this.drag && this.drag.at !== undefined ? this.drag.at : now.position || 0, len = this._length(now);
      if (this.playing !== !!now.playing) { this.playing = !!now.playing; this.playBtn.innerHTML = svg(now.playing ? 'pause' : 'play'); this.playBtn.title = now.playing ? 'Pause' : 'Play'; this.playBtn.setAttribute('aria-label', this.playBtn.title); }
      const beat = mine && v.beat, bar = beat ? 4 * beat.P : 0, b = beat ? barOf(beat, at) : 0;
      set(this.timeEl, `${clock(at)} / ${clock(len)}${beat && b >= 0 ? `   bar ${Math.floor(b) + 1}.${Math.floor((b % 1) * 4) + 1}` : ''}`);
      if (this.view) this.dk.forEach((d, k) => this._when(d, this.view.decks[k], beat ? b : -1));
      const [g, W, H] = this._size(this.cv), px = ZOOMS[this.zoom], head = Math.round(W * 0.35), t0 = at - head / px, t1 = t0 + W / px, x = (t) => (t - t0) * px;
      g.fillStyle = '#0a0a0c'; g.fillRect(0, 0, W, H);
      const lanes = this._lanes(H), ids = [mine ? v.wave : null, ...v.decks.map((d) => (mine ? d.wave : null))];
      lanes.forEach(([y, tall], lane) => {
        const w = this._wave(ids[lane], lane), d = lane ? v.decks[lane - 1] : null;
        g.save(); g.beginPath(); g.rect(0, y, W, tall); g.clip();
        if (lane) { g.fillStyle = 'rgba(255,255,255,0.09)'; g.fillRect(0, y, W, 1); }
        if (w && d) {
          g.globalAlpha = 0.2; w.draw(g, t0, t1, 0, px, y + 4, tall - 8); g.globalAlpha = 1;
          if (beat) { // the bars that are heard, in full colour
            g.save(); g.beginPath(); const e = Math.min(d.cells.length, Math.ceil(barOf(beat, t1))); let i = Math.max(0, Math.floor(barOf(beat, t0)));
            while (i < e) { if (d.cells[i] !== '1') { i++; continue; } let j = i; while (j < e && d.cells[j] === '1') j++; g.rect(x(barTime(beat, i)), y, (barTime(beat, j) - barTime(beat, i)) * px, tall); i = j; }
            g.clip(); g.globalAlpha = 0.13; g.fillStyle = this.page.colours[lane - 1]; g.fillRect(0, y, W, tall); g.globalAlpha = 1; w.draw(g, t0, t1, 0, px, y + 4, tall - 8); g.restore();
          }
        } else if (w) w.draw(g, t0, t1, 0, px, y + 4, tall - 8);
        if (this.carry && this.carry.over === lane) { g.globalAlpha = 0.35; g.fillStyle = lane ? this.page.colours[lane - 1] : '#0f8'; g.fillRect(0, y, W, tall); g.globalAlpha = 1; }
        g.restore();
        const text = lane ? `Stem ${lane}${d.name ? '  ' + d.title + ' (' + d.stems.map((s) => NAME[s].toLowerCase()).join(', ') + ')' : ''}` : 'Song  ' + (now.title || '');
        g.font = '600 12px system-ui, sans-serif'; const tw = Math.min(W - 100, g.measureText(text).width); g.fillStyle = 'rgba(10,10,12,0.75)'; g.fillRect(6, y + 5, tw + 12, 20); g.fillStyle = lane ? this.page.colours[lane - 1] : '#9fe4f5'; g.fillText(text, 12, y + 19, W - 100);
      });
      if (beat) for (let i = Math.max(0, Math.floor(barOf(beat, t0) * 4)), e = barOf(beat, Math.min(t1, len)) * 4; i <= e; i++) {
        const whole = i % 4 === 0, phrase = i % (4 * PHRASE) === 0, X = Math.round(x(barTime(beat, i / 4))); if (!whole && px * beat.P < 14) continue;
        g.fillStyle = phrase ? 'rgba(255,90,90,0.75)' : whole ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.1)'; g.fillRect(X, 0, 1, H);
        if (whole && (phrase || px * bar > 60)) { g.fillStyle = '#aaa'; g.font = '10px system-ui, sans-serif'; g.fillText(String(i / 4 + 1), X + 4, lanes[1][0] - 5); }
      }
      g.fillStyle = '#fff'; g.fillRect(head - 1, 0, 2, H);
      this._drawMap(now, mine, at, len); if (v.arr) this._drawArr(mine, at, len);
    }
    _drawArr(mine, at, len) {
      const [g, W, H] = this._size(this.arr), v = this.view, a = v.arr, beat = mine && v.beat, lanes = this.arranging ? this.arranging.lanes : a.lanes, tall = H / a.stems.length; g.fillStyle = '#0a0a0c'; g.fillRect(0, 0, W, H); if (!beat || !len) return;
      const X = (b) => barTime(beat, b) / len * W;
      a.stems.forEach((s, i) => {
        const y = i * tall + 1, l = lanes[s], colour = this.page.stemColour(s), hand = a.over.includes(s);
        for (let p = 0; p < beat.bars; p += PHRASE) { const x = X(p); g.fillStyle = 'rgba(255,255,255,0.07)'; g.fillRect(x + 0.5, y, Math.max(1, X(Math.min(p + PHRASE, beat.bars)) - x - 1), tall - 2); }
        g.fillStyle = colour; g.globalAlpha = hand ? 0.45 : 0.9; for (let b = 0; b < l.length; b++) if (l[b] === '1') { let e = b; while (l[e + 1] === '1') e++; g.fillRect(X(b), y, X(e + 1) - X(b) - 0.5, tall - 2); b = e; } g.globalAlpha = 1;
        const t = NAME[s] + (hand ? ' · by hand' : ''); g.font = '600 11px system-ui, sans-serif'; g.fillStyle = 'rgba(10,10,12,0.78)'; g.fillRect(4, y + 1, g.measureText(t).width + 10, tall - 4); g.fillStyle = colour; g.fillText(t, 9, y + tall / 2 + 3);
      });
      g.fillStyle = '#fff'; g.fillRect(at / len * W - 1, 0, 2, H);
    }
    _drawMap(now, mine, at, len) {
      const [g, W, H] = this._size(this.map), v = this.view, ww = mine ? this._wave(v.wave, 0) : null, beat = mine && v.beat, cells = this.painting ? this.painting.cells : v.decks.map((d) => d.cells);
      const sig = [W, H, v.song && v.song.name, !!ww, len, ...cells].join('|');
      if (sig !== this.mapSig) {
        this.mapSig = sig; const c = this.mapPic = this.mapPic || document.createElement('canvas'), r = Math.min(2, window.devicePixelRatio || 1); c.width = this.map.width; c.height = this.map.height; const q = c.getContext('2d'); q.setTransform(r, 0, 0, r, 0, 0);
        q.fillStyle = '#0a0a0c'; q.fillRect(0, 0, W, H); if (ww && len) ww.all(q, W, 2, 52, len);
        if (beat) cells.forEach((row, k) => { const y = 58 + k * 23, X0 = (b) => barTime(beat, b) / len * W; for (let p = 0; p < beat.bars; p += PHRASE) { const X = X0(p), w = X0(Math.min(p + PHRASE, beat.bars)) - X; q.fillStyle = 'rgba(255,255,255,0.07)'; q.fillRect(X + 0.5, y, Math.max(1, w - 1), 20); } q.fillStyle = this.page.colours[k]; for (let b = 0; b < row.length; b++) if (row[b] === '1') q.fillRect(X0(b) + (b % PHRASE ? 0 : 0.5), y, X0(b + 1) - X0(b) + (b % PHRASE === PHRASE - 1 ? -0.5 : 0.3), 20); });
      }
      g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(this.mapPic, 0, 0); const r = Math.min(2, window.devicePixelRatio || 1); g.setTransform(r, 0, 0, r, 0, 0);
      if (len) { const X = at / len * W; g.fillStyle = 'rgba(0,0,0,0.45)'; g.fillRect(0, 0, X, 56); g.fillStyle = '#fff'; g.fillRect(X - 1, 0, 2, H); }
    }

    _hint(name) { clearTimeout(this.resting); if (this.hinted !== name && this.view && this.view.on) { this.hinted = name; this.page.send({ hint: name }); } }
    /* A song dragged out of the playlist (or out of what also fits) onto a stem: its panel, its waveform or its row of blocks.
       On the waveform of the song itself it plays instead. With a finger: hold it for a moment first, so the list can still be scrolled. */
    _carrying() {
      const root = this.root; let p = null;                       // pressed: { id, x, y, song, timer }
      const song = (e) => { for (let x = e.target; x && x !== root; x = x.parentElement) if (x.carried) return x.carried; return null; };
      const forget = () => { if (p) clearTimeout(p.timer); p = null; };
      const lift = () => {
        const c = this.carry = { song: p.song, id: p.id, over: null, ghost: h('div', 'dk-ghost', p.song.title) }; document.body.append(c.ghost); root.classList.add('carry');
        // Where the stems are not beside the list they come to it.
        if (window.innerWidth <= 1100) { c.drops = h('div', 'dk-drops'); for (const k of [0, 1]) { const d = h('div', '', 'Stem ' + (k + 1)); d.style.setProperty('--c', this.page.colours[k]); d.addEventListener('click', () => { if (!c.tap || this.carry !== c) return; this._drop(); this._put(c.song, k + 1); }); c.drops.append(d); } document.body.append(c.drops); }
        if (p.touch && navigator.vibrate) navigator.vibrate(15); this._over(p.x, p.y);
      };
      // A finger let go early, or taken by the browser for scrolling (a slow phone): the two fields stay, to be tapped.
      const linger = () => { const c = this.carry; if (!c.drops) return this._drop(); c.tap = true; c.drops.classList.add('tap'); c.ghost.remove(); [...c.drops.children].forEach((d, k) => { d.classList.remove('drop'); d.textContent = `Tap: ${c.song.title} → Stem ${k + 1}`; }); setTimeout(() => { if (this.carry === c) this._drop(); }, 6000); };
      window.addEventListener('pointerdown', (e) => { const c = this.carry; if (c && c.tap && !c.drops.contains(e.target)) this._drop(); }, true);
      root.addEventListener('pointerdown', (e) => { const s = !e.button && song(e); if (!s || this.carry) return; p = { id: e.pointerId, x: e.clientX, y: e.clientY, song: s, touch: e.pointerType === 'touch' }; if (p.touch) p.timer = setTimeout(lift, 280); });
      window.addEventListener('pointermove', (e) => {
        if (!p || p.id !== e.pointerId) return;
        if (!this.carry) { if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 7) return; if (p.touch) return forget(); lift(); }
        this._over(e.clientX, e.clientY);
      });
      window.addEventListener('pointerup', (e) => { if (!p || p.id !== e.pointerId) return; const c = this.carry; forget(); if (!c) return; this._over(e.clientX, e.clientY); const over = c.over; this.dropped = Date.now(); if (over === null && e.pointerType === 'touch') return linger(); this._drop(); this._put(c.song, over); });
      window.addEventListener('pointercancel', (e) => { if (p && p.id === e.pointerId) { forget(); if (this.carry) linger(); } });
      window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.carry) { forget(); this._drop(); this.dropped = Date.now(); } }, true);
      root.addEventListener('touchmove', (e) => { if (this.carry) e.preventDefault(); }, { passive: false });
      root.addEventListener('contextmenu', (e) => { if (p && p.touch) e.preventDefault(); }); root.addEventListener('dragstart', (e) => e.preventDefault());
      root.addEventListener('click', (e) => { if (Date.now() - (this.dropped || 0) < 80) { e.stopPropagation(); e.preventDefault(); } }, true);      // the end of a drag is no click
    }
    _put(song, over) { if (over === 0) { if (RAW.test(song.name)) this.page.send({ open: song.name }); else this.page.load(song.name); } else if (over) this.page.send({ deck: over - 1, from: song.name, stems: song.stems }); }
    // What is under it: 1, 2 a stem, 0 the song, null nothing.
    _over(x, y) {
      const c = this.carry, inside = (e) => { const b = e.getBoundingClientRect(); return x >= b.left && x < b.right && y >= b.top && y < b.bottom ? b : null; }; let over = null, b;
      if (c.drops) [...c.drops.children].forEach((d, k) => { if (inside(d)) over = k + 1; });
      if (over === null) this.dk.forEach((d, k) => { if (inside(d.el)) over = k + 1; });
      if (over === null && (b = inside(this.waveBox))) { const i = this._lanes(b.height).findIndex(([a, t]) => y - b.top >= a && y - b.top < a + t); if (i >= 0) over = i; }
      if (over === null && (b = inside(this.mapBox))) over = y - b.top < 56 ? 0 : y - b.top < 80 ? 1 : 2;
      c.over = over; c.ghost.style.transform = `translate(${Math.min(x + 14, window.innerWidth - 40)}px, ${y + 10}px)`; set(c.ghost, over === 0 ? `Play ${c.song.title}` : over ? `${c.song.title} → Stem ${over}` : c.song.title);
      this.dk.forEach((d, k) => d.el.classList.toggle('drop', over === k + 1)); if (c.drops) [...c.drops.children].forEach((d, k) => d.classList.toggle('drop', over === k + 1));
    }
    _drop() { const c = this.carry; this.carry = null; if (!c) return; c.ghost.remove(); if (c.drops) c.drops.remove(); this.root.classList.remove('carry'); this.dk.forEach((d) => d.el.classList.remove('drop')); }

    // Dragging the waveforms moves through the song; a tap on a bar of a deck switches it.
    _scrub() {
      const cv = this.cv;
      cv.addEventListener('pointerdown', (e) => { if (e.button) return; const n = this._now(); this.drag = { id: e.pointerId, x: e.clientX, from: n.position || 0, name: n.name, moved: false }; cv.setPointerCapture(e.pointerId); });
      cv.addEventListener('pointermove', (e) => { const d = this.drag; if (!d || d.id !== e.pointerId) return; const dx = e.clientX - d.x; if (!d.moved && Math.abs(dx) < 6) return; if (!d.moved) { d.moved = true; this.waveBox.classList.add('drag'); } d.at = clamp(d.from - dx / ZOOMS[this.zoom], 0, Math.max(0, this._length(this._now()) - 1)); });
      const end = (e) => {
        const d = this.drag; if (!d || d.id !== e.pointerId) return; this.waveBox.classList.remove('drag');
        const go = e.type === 'pointerup' && this._now().name === d.name;
        if (go && d.moved) { this._seek(d.at); setTimeout(() => { if (this.drag === d) this.drag = null; }, 250); return; }      // until the player is there
        this.drag = null; const v = this.view, n = this._now(); if (!go || !v || !v.beat || v.song.name !== n.name) return;
        const box = cv.getBoundingClientRect(), y = e.clientY - box.top, lane = this._lanes(box.height).findIndex(([a, t]) => y >= a && y < a + t); if (lane < 1) return;
        const t = (n.position || 0) + (e.clientX - box.left - Math.round(box.width * 0.35)) / ZOOMS[this.zoom], b = Math.floor(barOf(v.beat, t)), deck = v.decks[lane - 1];
        if (deck.state === 'ready' && b >= 0 && b < deck.cells.length) this.page.send({ deck: lane - 1, paint: [b, 1, deck.cells[b] !== '1'] });
      };
      for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, end);
    }
    // Its lanes are painted eight bars at a time, as the blocks above are.
    _arranging() {
      const cv = this.arr, where = (e) => { const b = cv.getBoundingClientRect(), v = this.view, p = Math.floor(barOf(v.beat, clamp((e.clientX - b.left) / b.width, 0, 1) * this._length(this._now())) / PHRASE) * PHRASE; return { p: p >= 0 && p < v.beat.bars ? p : null, i: Math.floor((e.clientY - b.top) / b.height * v.arr.stems.length) }; };
      const paint = (p) => { const q = this.arranging; if (p === null || q.done.has(p)) return; q.done.add(p); const l = q.lanes[q.s], n = Math.min(PHRASE, l.length - p); if (n <= 0) return; q.lanes[q.s] = l.slice(0, p) + (q.on ? '1' : '0').repeat(n) + l.slice(p + n); this.page.send({ lane: q.s, paint: [p, n, q.on] }); };
      cv.addEventListener('pointerdown', (e) => {
        const v = this.view; if (e.button || !v || !v.arr || !v.beat || !v.song || v.song.name !== this._now().name) return; const { p, i } = where(e), s = v.arr.stems[i]; if (p === null || !s) return;
        const l = v.arr.lanes[s].slice(p, p + PHRASE); this.arranging = { s, on: l.split('1').length - 1 <= l.length / 2, id: e.pointerId, done: new Set(), lanes: Object.assign({}, v.arr.lanes) }; cv.setPointerCapture(e.pointerId); paint(p);
      });
      cv.addEventListener('pointermove', (e) => { if (this.arranging && this.arranging.id === e.pointerId && this.view.arr) paint(where(e).p); });
      for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, (e) => { const q = this.arranging; if (q && q.id === e.pointerId) setTimeout(() => { if (this.arranging === q) this.arranging = null; }, 200); });
    }
    // The overview: the waveform seeks, the blocks are painted eight bars at a time.
    _blocks() {
      const cv = this.map, spot = (e) => { const b = cv.getBoundingClientRect(), n = this._now(), len = this._length(n), t = clamp((e.clientX - b.left) / b.width, 0, 1) * len, y = e.clientY - b.top; return { t, y, len }; };
      const phrase = (t) => { const b = this.view.beat, p = Math.floor(barOf(b, t) / PHRASE) * PHRASE; return p >= 0 && p < b.bars ? p : null; };
      const paint = (t) => { const q = this.painting, p = phrase(t); if (p === null || q.done.has(p)) return; q.done.add(p); const c = q.cells[q.k], n = Math.min(PHRASE, c.length - p); q.cells[q.k] = c.slice(0, p) + (q.on ? '1' : '0').repeat(n) + c.slice(p + n); this.page.send({ deck: q.k, paint: [p, n, q.on] }); };
      cv.addEventListener('pointerdown', (e) => {
        if (e.button || !this.view) return; const { t, y, len } = spot(e), v = this.view; if (!len) return;
        if (y < 56) { this._seek(Math.min(t, len - 1)); return; }
        const k = y < 80 ? 0 : 1, d = v.decks[k]; if (!v.beat || d.state !== 'ready' || !v.song || v.song.name !== this._now().name) return;
        const p = phrase(t); if (p === null) return; const now = d.cells.slice(p, p + PHRASE), on = now.split('1').length - 1 <= now.length / 2;
        this.painting = { k, on, id: e.pointerId, done: new Set(), cells: v.decks.map((x) => x.cells) }; cv.setPointerCapture(e.pointerId); paint(t);
      });
      cv.addEventListener('pointermove', (e) => { if (this.painting && this.painting.id === e.pointerId) paint(spot(e).t); });
      for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, (e) => { const q = this.painting; if (q && q.id === e.pointerId) setTimeout(() => { if (this.painting === q) this.painting = null; }, 200); });
    }
  }

  window.SSDeckUI = { create: (page) => new DeckWindow(page) };
})();
