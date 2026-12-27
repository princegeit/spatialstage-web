// The session on the screen, the same on both pages (the rig loads this from /shared/): slots in the stems' cards and scenes beside
// them; the arrangement, which is the same turned on its side, along the song; and at the right the sources to drag there, and
// the saved remixes. What it shows is session.js view(), what it wants goes to session.js handle().
//
//   const ui = SSSessionUI.create(page)     ui.el the window with the sources     ui.state(view)  ui.refresh()  ui.musicChanged()  ui.music()
//     page.send(m), panel (the window with the stems), grid (the cards), card(s), title(s), colour(s), muted(s), setMuted(s, on)
//     page.now() { name, title, playing, position, duration }   seek(t)   load(name)   songs() [{ name, title, duration }]
//     page.library() async          wave(id) async Uint8Array, 150 x 3 a second          stemWaves(id) async: { stem: Uint8Array }, 30 a second
//     page.instruments [{ id, name }]    devices() [{ value, label }]    askDevices() or null    live() [{ title, sub, src }]
//     page.settings(stem, slot)     what else can be set of this source       music   { list, browse, add, remove, pick, again }
//     level(s)   how loud that stem is now, 0..1: what comes in live is drawn from it
//     page.add   the button that adds a stem        page.changed()
(function () {
  'use strict';
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (cls, text, fn, title) => { const b = h('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } if (fn) b.addEventListener('click', fn); return b; };
  const set = (e, t) => { if (e.textContent !== t) e.textContent = t; }, cls = (e, c, on) => { if (e.classList.contains(c) !== !!on) e.classList.toggle(c, !!on); };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), pref = (k, d) => { try { const v = localStorage.getItem('spatialstage.session.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }, keep = (k, v) => { try { localStorage.setItem('spatialstage.session.' + k, JSON.stringify(v)); } catch (e) {} };
  const SIX = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], FOUR = ['vocals', 'drums', 'bass', 'other'], QUANT = [[0, 'now'], [0.25, 'next beat'], [1, 'next bar'], [4, 'every 4 bars'], [8, 'every 8 bars']], CLIP = 16, HEAD = 190, ROWS = 120, ZOOM = [1, 2, 4, 8, 16];
  const CSS = `
  #app > #stemCol { flex-grow: 3.2; } #app > #srcCol { flex: 0 1 300px; min-width: 240px; }
  .ss-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 0 26px 8px 0; font-size: .78rem; } .ss-bar .seg { display: flex; border: 1px solid rgba(255,255,255,.22); border-radius: 8px; overflow: hidden; }
  .ss-bar button, .ss-bar select, .ss-b { height: 32px; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; background: #222226; color: #ddd; font: inherit; font-size: .78rem; padding: 0 11px; cursor: pointer; } .ss-bar button:hover, .ss-b:hover { border-color: rgba(255,255,255,.45); } .ss-bar button:disabled, .ss-b:disabled { opacity: .4; cursor: default; }
  .ss-bar .seg button { border: 0; border-radius: 0; height: 30px; padding: 0 14px; color: #bbb; } .ss-bar .seg button[aria-pressed="true"] { background: #0f8; color: #052; font-weight: 700; } .ss-bar label { display: flex; align-items: center; gap: 6px; color: #a8a8ad; }
  .ss-bar .back:not(:disabled) { border-color: #ffb86b; color: #ffb86b; } .ss-bar .rec[aria-checked="true"] { background: #c0392b; border-color: #c0392b; color: #fff; font-weight: 700; } .ss-bar #addStemBtn { margin-left: auto; }
  .ss-say { margin: 0 0 8px; font-size: .78rem; color: #ffcf8a; } .ss-say[hidden] { display: none; }
  #stemCol .stem-grid { display: flex; gap: 10px; overflow-x: auto; align-items: stretch; padding-bottom: 6px; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; } #stemCol .stem-grid[hidden] { display: none; } .stem-grid > .stem-card { flex: 1 0 148px; max-width: 280px; }
  .stem-card.absent:not(:has(.ss-slot)) { display: none; } .ss-slots { margin: 6px 0 4px; } .ss-slot, .ss-scene { height: 34px; margin-top: 4px; box-sizing: border-box; border-radius: 5px; border: 1px solid transparent; }
  .ss-slot { display: flex; background: none; overflow: hidden; touch-action: pan-y; } .ss-go { width: 30px; flex: none; padding: 0; border: 0; background: #2a2a2f; color: #bbb; font-size: .72rem; cursor: pointer; } .ss-go:disabled { cursor: default; } .ss-go:hover:not(:disabled) { color: #fff; background: #3a3a40; }
  .ss-slot .b { position: relative; flex: 1; min-width: 0; padding: 0 6px; display: flex; flex-direction: column; justify-content: center; line-height: 1.18; font-size: .74rem; color: #eee; } .ss-slot .b > span, .ss-slot small { position: relative; display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-shadow: 0 0 3px #000, 0 0 3px #000; } .ss-slot small { font-size: .62rem; color: #b8b8be; } .ss-slot small.bad { color: #ff9d8a; } .ss-slot small b { color: #0f8; }
  .ss-slot.full .b { background: color-mix(in srgb, currentColor 14%, #111); cursor: grab; } .ss-slot.full { color: inherit; } .ss-slot.on { border-color: currentColor; } .ss-slot.on .ss-go, .ss-h .ss-go.on { background: var(--c); color: #111; }
  .ss-go.next { animation: ssNext .4s steps(2, jump-none) infinite alternate; } @keyframes ssNext { to { background: #fff; color: #111; } } .ss-slot .m, .ss-slot .a { flex: none; width: 24px; padding: 0; border: 0; background: none; color: #aaa; font-size: .95rem; cursor: pointer; } .ss-slot .m:hover, .ss-slot .a:hover { background: rgba(255,255,255,.14); color: #fff; }
  .ss-slot.pick { border: 1px dashed currentColor; background: #111113; } .ss-slot.pick .a { border-left: 1px solid #333; background: #222226; color: #ddd; } .ss-slot.pick .a:hover, .ss-slot.pick .ss-go:hover, .ss-pickrow .ss-h button:hover { background: #0f8; color: #052; }
  .ss-carry .ss-slot:not(.full):not(.pick) { border: 1px dashed #55555c; }
  .ss-hint .ss-slot:not(.full) { border: 1px dashed currentColor; background: color-mix(in srgb, currentColor 12%, #111); } .ss-over { outline: 2px solid #fff !important; outline-offset: -1px; }
  .ss-scenes { order: 2; position: sticky; right: 0; flex: 0 0 116px; z-index: 3; background: #1b1b1e; border-left: 1px solid #333; padding: 0 8px; font-size: .74rem; } .ss-scenes h3 { margin: 10px 0 0; font-size: .74rem; font-weight: 600; color: #a8a8ad; } .ss-scenes .pad { overflow: hidden; } .ss-scene { display: block; width: 100%; background: #2a2a2f; color: #ddd; text-align: left; padding: 0 8px; font: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .ss-scene:hover { background: #3a3a40; }
  @media (prefers-reduced-motion: reduce) { .ss-go.next { animation: none; outline: 1px dashed #fff; outline-offset: -2px; } }

  .ss-arr { position: relative; overflow: auto; max-height: calc(100dvh - var(--bar, 0px) - 150px); min-height: 220px; border: 1px solid #2c2c30; border-radius: 8px; background: #141416; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; } .ss-arr[hidden] { display: none; } .ss-in { position: relative; min-width: 100%; }
  .ss-row { --c: #888; display: flex; border-bottom: 1px solid #2c2c30; } .ss-h { position: sticky; left: 0; z-index: 4; flex: none; width: ${HEAD}px; box-sizing: border-box; display: flex; align-items: center; gap: 5px; padding: 0 6px; background: #1c1c1f; border-left: 4px solid var(--c); font-size: .76rem; min-width: 0; }
  .ss-h .t { flex: 1; color: var(--c); font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ss-h .s { flex: 1; min-width: 0; color: #ccc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: grab; } .ss-h .s b { color: #0f8; } .ss-h .hand { font-size: .64rem; color: #ffb86b; }
  .ss-h button { border: 0; border-radius: 4px; background: #3a3a3e; color: #ccc; font: inherit; font-size: .64rem; font-weight: 700; padding: 5px 6px; cursor: pointer; } .ss-h button.mute[aria-pressed="true"] { background: #c0392b; color: #fff; } .ss-h .tw { background: none; width: 18px; padding: 0; font-size: .85rem; } .ss-h .ss-go { width: 26px; height: 24px; padding: 0; background: #2a2a2f; } .ss-h .x { background: none; font-size: .9rem; color: #999; padding: 2px 4px; }
  .ss-lane { position: relative; flex: 1; height: 58px; background: #101012; overflow: hidden; } .ss-sub .ss-lane { height: 36px; } .ss-lane .grid { position: absolute; top: 0; bottom: 0; width: 1px; background: #2a2a2e; } .ss-lane.off > .ss-clip { filter: grayscale(1); opacity: .4; } .ss-lane.heard > .ss-clip { opacity: .14; } .ss-lane > .ss-live { position: absolute; top: 3px; bottom: 3px; left: 0; height: calc(100% - 6px); pointer-events: none; }
  .ss-clip { position: absolute; top: 2px; bottom: 2px; box-sizing: border-box; border: 1px solid var(--c); border-radius: 4px; overflow: hidden; background: color-mix(in srgb, var(--c) 20%, #111); cursor: grab; touch-action: none; } .ss-clip.song { border-color: transparent; background: color-mix(in srgb, var(--c) 7%, #111); cursor: default; touch-action: auto; pointer-events: none; } .ss-clip canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; } .ss-clip span { position: absolute; left: 5px; top: 1px; right: 4px; font-size: .68rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-shadow: 0 0 3px #000, 0 0 3px #000, 0 0 3px #000; } .ss-clip .e { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; } .ss-clip .e.r { right: 0; } .ss-clip:hover .e { background: rgba(255,255,255,.22); }
  .ss-clip .x { position: absolute; right: 9px; top: 1px; border: 0; border-radius: 3px; background: #000b; color: #fff; padding: 0 6px; cursor: pointer; opacity: 0; } .ss-clip:hover .x, .ss-clip .x:focus-visible { opacity: 1; } @media (hover: none) { .ss-clip .x { opacity: 1; } }
  .ss-pickrow .ss-clip { border-style: dashed; border-width: 2px; background: #101012e6; cursor: grab; } .ss-pickrow canvas { opacity: .3; } .ss-pickrow .ss-clip span b { color: #0f8; } .ss-best { position: absolute; top: 0; bottom: 0; border: 2px dashed #0f8; background: #0f82; color: #0f8; font-size: .66rem; padding: 2px 4px; pointer-events: none; box-sizing: border-box; overflow: hidden; }
  .ss-ruler { position: sticky; top: 0; z-index: 6; background: #18181b; } .ss-ruler .ss-lane { height: 24px; background: #18181b; cursor: pointer; font-size: .66rem; color: #a0a0a6; } .ss-ruler span { position: absolute; top: 5px; padding-left: 3px; } .ss-ruler .ss-h { z-index: 7; } .ss-head { position: absolute; top: 0; bottom: 0; left: 0; width: 2px; background: #fff; pointer-events: none; z-index: 3; will-change: transform; } .ss-empty { padding: 26px 16px; color: #a8a8ad; font-size: .84rem; }

  #srcCol { font-size: .8rem; } .ss-tabs { display: flex; gap: 4px; margin: 0 26px 8px 0; } .ss-tabs button { flex: 1; height: 32px; border: 0; border-bottom: 2px solid transparent; background: none; color: #a8a8ad; font: inherit; cursor: pointer; } .ss-tabs button[aria-selected="true"] { color: #fff; border-color: #0f8; font-weight: 600; }
  .ss-find, .ss-link input { width: 100%; height: 34px; box-sizing: border-box; padding: 0 10px; background: #0d0d0f; color: #eee; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; font: inherit; } .ss-list { }
  .ss-lib { overflow-y: auto; max-height: calc(100dvh - var(--bar, 0px) - 150px); scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; user-select: none; -webkit-user-select: none; } .ss-lib details { border-bottom: 1px solid rgba(255,255,255,.07); } .ss-lib summary { padding: 9px 2px; color: #b8b8be; font-weight: 600; font-size: .76rem; cursor: pointer; } .ss-lib summary i { font-style: normal; color: #7c7c82; font-weight: 400; }
  .ss-src { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 6px; cursor: grab; touch-action: pan-y; content-visibility: auto; contain-intrinsic-size: auto 38px; } .ss-src:hover { background: #2a2a2f; } .ss-src.now .n { color: #0f8; } .ss-src .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: none; border: 0; padding: 0; color: #eee; font: inherit; text-align: left; cursor: inherit; } .ss-src small { display: block; color: #96969c; font-size: .68rem; overflow: hidden; text-overflow: ellipsis; } .ss-src .r { flex: none; text-align: right; font-size: .7rem; color: #bbb; font-variant-numeric: tabular-nums; } .ss-src .r b { display: block; color: #0f8; } .ss-src.rec { background: #12291e; margin-bottom: 3px; }
  .ss-src .tw, .ss-src .pl { flex: none; width: 20px; height: 26px; padding: 0; border: 0; background: none; color: #999; cursor: pointer; } .ss-src .tw:hover, .ss-src .pl:hover { color: #fff; } .ss-src.part { padding-left: 32px; font-size: .74rem; } .ss-lib p { margin: 4px 2px 8px; color: #96969c; font-size: .72rem; line-height: 1.4; } .ss-lib .f { display: flex; gap: 6px; align-items: center; font-size: .72rem; color: #bbb; } .ss-lib .f span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ss-lib .row { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 8px; } .ss-b { height: 30px; padding: 0 10px; } .ss-b.main { background: #0f8; border-color: #0f8; color: #052; font-weight: 700; } .ss-link { display: flex; gap: 6px; margin: 4px 0 8px; }
  .ss-dir { display: block; width: 100%; padding: 8px 6px; border: 0; background: none; color: #ddd; font: inherit; text-align: left; cursor: pointer; } .ss-dir:hover { background: #2a2a2f; } .ss-rx { padding: 9px 4px; border-bottom: 1px solid rgba(255,255,255,.08); } .ss-rx.on b { color: #0f8; } .ss-rx b { font-size: .84rem; } .ss-rx input { width: 100%; box-sizing: border-box; height: 30px; background: #0d0d0f; color: #eee; border: 1px solid #0f8; border-radius: 6px; padding: 0 8px; font: inherit; } .ss-lib[hidden], .ss-find[hidden] { display: none; }
  .ss-ghost { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; max-width: 280px; padding: 6px 11px; border-radius: 7px; background: #0f8; color: #052; font-weight: 700; font-size: .8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 6px 20px #000a; } body.ss-carry { cursor: grabbing; user-select: none; -webkit-user-select: none; }
  .ss-pop { position: fixed; z-index: 55; width: 236px; box-sizing: border-box; padding: 12px; border: 1px solid #444; border-radius: 10px; background: #1f1f23; box-shadow: 0 12px 34px #000c; font-size: .78rem; color: #ddd; } .ss-pop b { display: block; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ss-pop p { margin: 0 0 8px; color: #a8a8ad; line-height: 1.35; } .ss-pop label { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; } .ss-pop input { flex: 1; min-width: 0; } .ss-pop .ss-b { width: 100%; margin-top: 6px; }
  .ss-to { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 56; width: min(560px, calc(100vw - 24px)); box-sizing: border-box; padding: 12px; border: 1px solid #444; border-radius: 12px; background: #1f1f23; box-shadow: 0 12px 34px #000c; font-size: .8rem; } .ss-to div { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; } .ss-to .ss-b { border-color: var(--c, #555); }
  @media (max-width: 899px) { #app > #srcCol { flex: 1 1 100%; } .ss-h { width: 128px; } .ss-h .hand { display: none; } .ss-bar { margin-right: 26px; } .stem-grid > .stem-card { flex-basis: 158px; } .ss-scenes { flex-basis: 84px; } }
  @media (max-width: 599px) { .ss-scenes { position: static; } .ss-bar { gap: 6px; } }
  @media (pointer: coarse) { .ss-slot, .ss-scene { height: 40px; } .ss-go { width: 38px; } .ss-slot .m, .ss-slot .a { width: 32px; } .ss-src { min-height: 40px; } .ss-src .tw, .ss-src .pl { width: 30px; height: 36px; } }
  `;
  const headWide = () => (window.innerWidth <= 899 ? 128 : HEAD);

  const LIVE_RATE = 20, ROLL = 240, isLive = (x) => x.kind !== 'song' && x.kind !== 'clip';      // levels a second; how many of them move by

  class SessionUI {
    constructor(page) {
      this.page = page; this.view = null; this.lib = {}; this.waves = new Map(); this.last = new Map(); this.sig = {}; this.mode = pref('view', 'session') === 'arrangement' ? 'arrangement' : 'session'; this.zoom = clamp(pref('zoom', 0), 0, ZOOM.length - 1); this.closed = new Set(pref('closed', [])); this.open = new Set(); this.tab = 'sources'; this.mus = null; this.carry = null;
      const st = h('style', '', CSS); st.id = 'ssSessionCss'; document.head.append(st); this._bar(); this._scenes(); this._arr(); this._browser(); this._drag(); this._show();
      addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { this._closePop(); this._closeTo(); }
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || (e.target.closest && e.target.closest('input, textarea, select, .ss-pop, .ss-to, #startOverlay')) || !page.panel.offsetParent) return; e.preventDefault(); this._mode(this.mode === 'session' ? 'arrangement' : 'session');
      });
      addEventListener('pointerdown', (e) => { if (this.pop && !this.pop.contains(e.target)) this._closePop(); if (this.to && !this.to.contains(e.target)) this._closeTo(); }, true);
      this.heard = {}; this.heardOf = null; this.was = null; setInterval(() => { if (!document.hidden) this._listen(); }, 1000 / LIVE_RATE);
      new ResizeObserver(() => { if (this.mode === 'arrangement') { this.sig.arr = ''; this._soon(); } else this._align(); }).observe(page.panel);
    }
    send(m) { this.page.send(m); }

    /* ---- the bar above both ---- */

    _bar() {
      const p = this.page, bar = h('div', 'ss-bar'), seg = h('div', 'seg'), q = h('select'), ql = h('label', '', 'Start on'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'View');
      this.modes = {}; for (const [m, t] of [['session', 'Session'], ['arrangement', 'Arrangement']]) seg.append(this.modes[m] = button('', t, () => this._mode(m), t + ' (Tab key)'));
      for (const [v, t] of QUANT) q.append(new Option(t, String(v))); q.setAttribute('aria-label', 'When something started comes in'); q.addEventListener('change', () => this.send({ quant: Number(q.value) })); this.quant = q; ql.append(q);
      this.backB = button('back', 'Back to arrangement', () => this.send({ back: true }), 'Back to arrangement: what was started by hand ends, the timeline plays'); this.undoB = button('', 'Undo', () => this.send({ undo: true }), 'Undo the last change of slots and timeline');
      this.recB = button('rec', 'Write to timeline', () => this.send({ record: this.recB.getAttribute('aria-checked') !== 'true' }), 'Write to timeline: what you start by hand is written there as clips'); this.recB.setAttribute('role', 'switch');
      this.saveB = button('', 'Save remix', () => { this.send({ save: '' }); this._tab('saved'); if (p.showSources) p.showSources(); }, 'Save the slots, the timeline and what you played as a remix');
      this.zoomBox = h('span', 'seg'); this.zoomBox.append(button('', '−', () => this._zoom(-1), 'Show more of the song'), button('', '+', () => this._zoom(1), 'Show it bigger')); bar.append(seg, ql, this.backB, this.undoB, this.recB, this.saveB, this.zoomBox); if (p.add) { p.add.textContent = '+ Add stem'; const r = p.add.closest('.quick-row'); bar.append(p.add); if (r && !r.children.length) r.remove(); }
      this.say = h('p', 'ss-say'); this.say.setAttribute('aria-live', 'polite'); this.say.hidden = true; p.grid.before(bar, this.say);
    }
    _mode(m) { this.mode = m; keep('view', m); this._closePop(); this._show(); this.state(this.view); }
    _show() { const a = this.mode === 'arrangement'; for (const m in this.modes) this.modes[m].setAttribute('aria-pressed', String(m === this.mode)); this.page.grid.hidden = a; this.arr.hidden = !a; this.zoomBox.hidden = !a; this.sig.arr = ''; if (a) this._run(); }
    _zoom(d) { const box = this.arr, mid = (box.scrollLeft + (box.clientWidth - headWide()) / 2) / Math.max(1, this.wide || 1); this.zoom = clamp(this.zoom + d, 0, ZOOM.length - 1); keep('zoom', this.zoom); this.sig.arr = ''; this._paintArr(); box.scrollLeft = mid * this.wide - (box.clientWidth - headWide()) / 2; }

    state(v) {
      if (!v) return; this.view = v; const s = this.modes.session.parentNode; void s;
      if (this.quant.value !== String(v.quant) && document.activeElement !== this.quant) this.quant.value = String(v.quant); this.backB.disabled = !v.over; this.undoB.disabled = !v.canUndo; this.recB.setAttribute('aria-checked', String(!!v.record)); this.saveB.disabled = !v.canSave;
      const t = v.note || (v.replaying ? 'Preparing your remix. It starts by itself in a moment.' : v.why) || ''; set(this.say, t); this.say.hidden = !t;
      const at = v.lib + '|' + (v.song ? v.song.name : ''); if (at !== this.libAt) { this.libAt = at; clearTimeout(this.libSoon); this.libSoon = setTimeout(() => this.page.library().then((l) => { this.lib = l || {}; this.sig.lib = ''; this._paintLib(); }, () => {}), 150); }
      for (const k of v.order) for (const x of v.stems[k].slots) if (x && x.wave) this.last.set(x.id, { wave: x.wave, first: x.first, len: x.len });
      this._soon();
    }
    _soon() { if (this.due) return; this.due = true; requestAnimationFrame(() => { this.due = false; if (!this.view) return; if (this.mode === 'session') this._paintSlots(); else { this._paintArr(); this._run(); } this._paintLib(); }); }
    refresh() { this.sig = {}; this._soon(); }

    /* ---- waveforms: a byte for every moment, how loud it is ---- */

    // id: a clip's; or { stem } of the song itself. null: not there yet, it is asked for.
    _wave(id, stem) {
      const key = stem ? 'song ' + id : id; if (!id) return null; let w = this.waves.get(key);
      if (w === undefined) {
        this.waves.set(key, null); while (this.waves.size > 60) this.waves.delete(this.waves.keys().next().value);
        (stem ? this.page.stemWaves(id) : this.page.wave(id).then((d) => { if (!d.length) throw new Error('not yet'); const n = Math.floor(d.length / 15), o = new Uint8Array(n); for (let i = 0; i < n; i++) { let m = 0; for (let j = 0; j < 15; j++) m = Math.max(m, d[i * 15 + j]); o[i] = m; } return { data: o }; }))
          .then((x) => { const top = (a) => { let m = 1; for (const q of a) if (q > m) m = q; return m; }; const all = {}; for (const k in x) all[k] = { a: x[k], top: top(x[k]) }; this.waves.set(key, all); this.sig = Object.assign({}, { lib: this.sig.lib }); this._soon(); }, () => setTimeout(() => { if (this.waves.get(key) === null) this.waves.delete(key); this._soon(); }, 2500));
        return null;
      }
      return w && (w[stem || 'data'] || null);
    }
    // t0..t1 (s) of it on a canvas; clip waves are read at 30 values a second, too (150 x 3 / 15).  at(x): the second that is shown at x (0..1)
    _draw(cv, w, colour, at) {
      const W = cv.width, H = cv.height, g = cv.getContext('2d'); g.clearRect(0, 0, W, H); if (!w) return; g.fillStyle = colour; const k = H * 0.94 / w.top;
      for (let x = 0; x < W; x++) { const a = at(x / W), b = at((x + 1) / W); if (a === null) continue; let v = 0; for (let i = Math.max(0, Math.floor(a * 30)), e = b === null || b < a ? i + 1 : Math.max(i + 1, Math.ceil(b * 30)); i < e && i < w.a.length; i++) if (w.a[i] > v) v = w.a[i]; v = Math.max(v * k, 0); if (v > 0.4) g.fillRect(x, (H - v) / 2, 1, v); }
    }
    _time(bar) { const b = this.view.beat, a = b.at; if (a) { const n = a.length - 1, i = clamp(Math.floor(bar), 0, n - 1); return bar < 0 ? a[0] + bar * 4 * b.P : bar >= n ? a[n] + (bar - n) * 4 * b.P : a[i] + (bar - i) * (a[i + 1] - a[i]); } return b.edge + bar * 4 * b.P; }
    _barAt(t) { const b = this.view.beat, a = b.at; if (a) { const n = a.length - 1; if (t < a[0]) return (t - a[0]) / (4 * b.P); if (t >= a[n]) return n; let i = 0; while (i < n - 1 && a[i + 1] <= t) i++; return i + (t - a[i]) / (a[i + 1] - a[i]); } return (t - b.edge) / (4 * b.P); }

    /* ---- the slots in the cards ---- */

    _goText(b, on, name) { const t = on ? '■' : '▶', l = (on ? 'Stop ' : 'Start ') + name; if (b.textContent !== t) b.textContent = t; if (b.title !== l) { b.title = l; b.setAttribute('aria-label', l); } }
    _titleOf(s, x) { return x.kind === 'song' ? x.title || 'The song' : x.kind === 'clip' && x.part === 'all' ? x.title + ' (all of it)' : x.kind === 'clip' && x.part !== s ? `${x.title} (${x.part})` : x.title; }
    _srcOf(x) { return Object.assign({ kind: x.kind, title: x.title }, x.part ? { part: x.part } : {}, x.set); }
    _paintSlots() {
      const v = this.view;
      for (const s of v.order) {
        const card = this.page.card(s), box = card && card.querySelector('.ss-slots'), t = v.stems[s]; if (!box) continue; box.style.setProperty('--c', this.page.colour(s));
        const sig = JSON.stringify([t.slots.map((x) => x && [x.id, x.title, x.part, x.busy, x.say, x.error, x.why]), t.pick, v.rows]);
        if (sig !== this.sig['c' + s] && !(this.carry && this.carry.from === 'slot')) {
          this.sig['c' + s] = sig; box.textContent = ''; let pick = t.pick;
          for (let i = 0; i < v.rows; i++) {
            const x = t.slots[i], r = h('div', 'ss-slot'), b = h('div', 'b'); r.dataset.s = s; r.dataset.i = i;
            if (x) {
              r.classList.add('full'); r.dataset.id = x.id; const name = this._titleOf(s, x), go = button('ss-go', '▶', () => this.send({ press: { stem: s, id: x.id } })); go.dataset.name = `${name} on ${this.page.title(s)}`;
              b.append(h('span', '', name)); const say = x.error || x.say || (x.busy ? 'Getting it ready' : ''); if (say) b.append(h('small', x.error ? 'bad' : '', say)); b.title = [name, say, x.why].filter(Boolean).join('\n'); r.append(go, b);
              if (x.kind !== 'song') { const m = button('m', '⋯', () => this._pop(m, s, x.id), `${name}: volume, settings, take it out`); r.append(m); r._src = this._srcOf(x); }
            } else if (pick) {
              const p = pick; pick = null; r.classList.add('pick'); const go = button('ss-go', '▶', () => this.send({ pick: { stem: s, how: 'start' } }), `Take ${p.title} and start it`), sm = h('small'); sm.append(h('b', '', 'DJ ' + Math.round(p.score * 100) + '% '), p.why); b.append(h('span', '', p.title), sm); b.title = `${p.title}: ${p.why}`; r._src = { kind: 'clip', name: p.name, title: p.title, part: s };
              r.append(go, b, button('a', '+', () => this.send({ pick: { stem: s, how: 'add' } }), 'Add it to this slot')); if (p.more) r.append(button('a', '›', () => this.send({ pick: { stem: s, how: 'next' } }), 'Recommend another one'));
            } else r.append(b);      // nothing in it: only seen while something is dragged
            box.append(r);
          }
        }
        for (const r of box.children) { const id = r.dataset.id, on = !!id && t.cur === id, next = !!id && t.next === id, go = r.firstChild; cls(r, 'on', on); if (id) { cls(go, 'next', next); this._goText(go, on, go.dataset.name); } }
      }
      const n = v.rows; if (this.sceneRows !== n) { this.sceneRows = n; this.scenes.querySelectorAll('.ss-scene').forEach((e) => e.remove()); for (let i = 0; i < n; i++) { const b = button('ss-scene', '▶ ' + (i ? 'Scene ' + (i + 1) : 'The song'), () => this.send({ scene: i }), i ? `Start everything in row ${i + 1}` : 'Every stem from the song'); b.dataset.scene = i; this.scenes.append(b); } }
      if (this.scenes.parentNode !== this.page.grid || this.page.grid.lastChild !== this.scenes) this.page.grid.append(this.scenes); this._align();
    }
    _scenes() { const e = this.scenes = h('div', 'ss-scenes'); e.setAttribute('role', 'group'); e.setAttribute('aria-label', 'Scenes: a row on all stems'); e.append(h('h3', '', 'Scenes'), h('div', 'pad')); }
    // The rows of the scenes beside those of the slots.
    _align() { if (!this.view || this.mode !== 'session' || !this.scenes.parentNode) return; const one = this.view.order.map((s) => this.page.card(s)).find((c) => c && c.offsetParent && !c.classList.contains('absent')), box = one && one.querySelector('.ss-slots'); if (!box) return; const pad = this.scenes.children[1], want = box.getBoundingClientRect().top - pad.getBoundingClientRect().top; if (want > 0 && Math.abs(pad.offsetHeight - want) > 0.6) pad.style.height = want + 'px'; }

    /* the three dots of a slot */
    _pop(at, s, id) {
      const was = this.pop && this.pop.dataset.id === id; this._closePop(); if (was) return; const x = this.view.stems[s].slots.find((q) => q && q.id === id); if (!x) return; const p = this.pop = h('div', 'ss-pop'); p.dataset.id = id; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', x.title);
      const l = h('label', '', 'Volume'), r = h('input'), o = h('output', '', Math.round(x.gain * 100) + '%'); r.type = 'range'; r.min = 0; r.max = 1.5; r.step = 0.05; r.value = x.gain; r.addEventListener('input', () => { set(o, Math.round(r.value * 100) + '%'); this.send({ gain: { stem: s, id, gain: Number(r.value) } }); }); l.append(r, o); p.append(h('b', '', this._titleOf(s, x))); const why = x.error || x.why || x.say; if (why) p.append(h('p', '', why)); p.append(l);
      if (x.kind !== 'clip') p.append(button('ss-b', { live: 'Live separate settings…', inst: 'Instrument settings…', dev: 'Channels and level…', link: 'Link settings…' }[x.kind], () => { this._closePop(); this.page.settings(s, x); }));
      p.append(button('ss-b', 'Take it out', () => { this._closePop(); this.send({ out: { stem: s, id } }); })); document.body.append(p); const b = at.getBoundingClientRect(); p.style.left = clamp(b.right - p.offsetWidth, 8, innerWidth - p.offsetWidth - 8) + 'px'; p.style.top = (b.bottom + p.offsetHeight + 8 > innerHeight ? Math.max(8, b.top - p.offsetHeight - 4) : b.bottom + 4) + 'px'; r.focus({ preventScroll: true });
    }
    _closePop() { if (this.pop) { this.pop.remove(); this.pop = null; } }

    /* ---- the arrangement ---- */

    _arr() {
      const a = this.arr = h('div', 'ss-arr'); a.setAttribute('role', 'region'); a.setAttribute('aria-label', 'Arrangement'); a.tabIndex = -1; this.inner = h('div', 'ss-in'); this.head = h('div', 'ss-head'); a.append(this.inner); this.page.grid.after(a); for (const t of ['wheel', 'pointerdown', 'touchstart']) a.addEventListener(t, () => { this.touched = Date.now(); }, { passive: true });
      // Clips are moved, and their ends are drawn.
      let d = null; a.addEventListener('pointerdown', (e) => { const c = !e.button && e.target.closest('.ss-clip[data-clip]'); if (!c || e.target.closest('button') || this.carry) return; const k = this.view.stems[c.dataset.s].clips.find((q) => q.id === c.dataset.clip); if (!k) return; e.stopPropagation(); d = { c, id: e.pointerId, x: e.clientX, how: e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'm', from: k.from, bars: k.bars, k, moved: false }; c.setPointerCapture(e.pointerId); });
      const per = () => this.wide / Math.max(0.001, this.view.length) * 4 * this.view.beat.P;
      a.addEventListener('pointermove', (e) => { if (!d || d.id !== e.pointerId) return; const n = this.view.beat.bars, dx = e.clientX - d.x; if (!d.moved && Math.abs(dx) < 4) return; d.moved = this.moving = true; const q = Math.round(dx / per()); let { from, bars } = d.k; if (d.how === 'm') from = clamp(from + q, 0, Math.max(0, n - 1)); else if (d.how === 'r') bars = clamp(bars + q, 1, n - from); else { const f = clamp(from + q, 0, from + bars - 1); bars += from - f; from = f; } d.from = from; d.bars = Math.min(bars, n - from); this._put(d.c, d.from, d.bars); });
      for (const t of ['pointerup', 'pointercancel']) a.addEventListener(t, (e) => { if (!d || d.id !== e.pointerId) return; const q = d; d = null; if (!q.moved) return; this.moving = false; this.dropped = Date.now(); this.sig.arr = ''; if (t === 'pointerup' && (q.from !== q.k.from || q.bars !== q.k.bars)) this.send({ clip: { stem: q.c.dataset.s, id: q.k.id, from: q.from, bars: q.bars } }); else this._soon(); });
      a.addEventListener('click', (e) => {
        if (Date.now() - (this.dropped || 0) < 80) return; const r = e.target.closest('.ss-ruler .ss-lane'); if (r) { this.page.seek(clamp((e.clientX - r.getBoundingClientRect().left) / this.wide, 0, 1) * this.view.length + (this.view.piece ? this.view.offset : 0)); return; }
        const l = e.target.closest('.ss-lane[data-src]'); if (l && e.target === l) { const x = this.view.stems[l.dataset.s].slots.find((q) => q && q.id === l.dataset.src), bar = this._laneBar(l, e.clientX); if (x && bar !== null) this.send({ drop: { stem: l.dataset.s, bar, src: this._srcOf(x) } }); }
      });
    }
    _laneBar(l, x) { const v = this.view; if (!v.beat) return null; return clamp(Math.floor(this._barAt(clamp((x - l.getBoundingClientRect().left) / this.wide, 0, 1) * v.length) + 0.02), 0, Math.max(0, v.beat.bars - 1)); }
    _put(e, from, bars) { const L = this.view.length, a = clamp(this._time(from) / L, 0, 1), b = clamp(this._time(from + bars) / L, 0, 1); e.style.left = a * this.wide + 'px'; e.style.width = Math.max(3, (b - a) * this.wide) + 'px'; }
    _paintArr() {
      const v = this.view; if (!v || this.moving || (this.carry && this.carry.from === 'slot')) return; const box = this.arr, room = Math.max(320, box.clientWidth - headWide() - 2);
      const sig = JSON.stringify([room, this.zoom, [...this.closed], v.song, v.beat, v.length, v.wave, v.order.map((s) => [v.stems[s].slots.map((x) => x && [x.id, x.title, x.part, x.wave, x.error, x.busy]), v.stems[s].clips, v.stems[s].pick])]);
      if (sig !== this.sig.arr) {
        this.sig.arr = sig; this.wide = room * ZOOM[this.zoom]; const L = this.wide, box2 = document.createDocumentFragment(); this.goes = []; this.lanes = []; this.lives = [];
        if (!v.beat || !v.length) { this.inner.textContent = ''; this.inner.append(h('div', 'ss-empty', !v.song ? 'Play a song from the Sources: its stems lie here along the time, and other sources can be dropped on them.' : v.state === 'ready' ? 'This song has no beat to go by, so nothing can be laid along it.' : v.why || 'Looking at this song: its beat, key and waveforms…')); this.head.remove(); return; }
        const n = v.beat.bars, barPx = L / v.length * 4 * v.beat.P, step = [1, 2, 4, 8, 16, 32, 64].find((x) => x * barPx > 38) || 64, lane = (s) => { const l = h('div', 'ss-lane'); l.style.flex = 'none'; l.style.width = L + 'px'; if (s) l.dataset.s = s; for (let b = 0; b < n; b += step) { const g = h('i', 'grid'); g.style.left = this._time(b) / v.length * L + 'px'; l.append(g); } return l; };
        const r0 = h('div', 'ss-row ss-ruler'), l0 = lane(); l0.title = 'Click: go there'; for (let b = 0; b < n; b += step) { const x = h('span', '', String(b + 1)); x.style.left = this._time(b) / v.length * L + 'px'; l0.append(x); } r0.append(h('div', 'ss-h'), l0); box2.append(r0);
        const draw = (e, w, colour, at) => { const cv = h('canvas'), px = Math.min(5000, Math.max(4, Math.round(parseFloat(e.style.width)))); cv.width = px; cv.height = 52; if (w) this._draw(cv, w, colour, at); e.prepend(cv); };
        for (const s of v.order) {
          const t = v.stems[s], c = this.page.colour(s), song = t.slots[0] && t.slots[0].kind === 'song', open = !this.closed.has(s), row = (sub) => { const r = h('div', 'ss-row' + (sub ? ' ss-sub' : '')), hd = h('div', 'ss-h'), l = lane(s); r.style.setProperty('--c', c); r.append(hd, l); box2.append(r); return [r, hd, l]; };
          const w = song && this._wave(v.wave, s), free = []; let at = this._barAt(0); const end = this._barAt(v.length); for (const q of t.clips) { if (q.from > at) free.push([at, q.from - at]); at = Math.max(at, q.from + q.bars); } if (end > at) free.push([at, end - at]);
          const songs = (l, text) => { if (!song) return; free.forEach(([a, b], i) => { const e = h('div', 'ss-clip song'); this._put(e, a, b); const t0 = this._time(a), t1 = this._time(a + b); draw(e, w, c, (q) => t0 + q * (t1 - t0)); if (text && !i) e.append(h('span', '', t.slots[0].title)); l.append(e); }); };
          const clip = (l, q, text) => {
            const x = t.slots.find((z) => z && z.id === q.src) || { title: '' }, e = h('div', 'ss-clip'); e.dataset.clip = q.id; e.dataset.s = s; this._put(e, q.from, q.bars); const own = q.wave ? q : null, o = own || this.last.get(q.src), d = o && this._wave(o.wave);
            draw(e, d, c, (z) => { const b = z * q.bars, m = own ? own.first + (((q.from + b - own.first) % own.len) + own.len) % own.len : o.first + (b % (o.len || 16)); return this._time(m); });
            if (text) e.append(h('span', '', this._titleOf(s, x) + (q.error ? ' (' + q.error + ')' : q.busy ? ' (getting ready…)' : ''))); e.title = `${this._titleOf(s, x)}, bars ${q.from + 1} to ${q.from + q.bars}${q.error ? '\n' + q.error : ''}`; e.append(h('div', 'e l'), h('div', 'e r'), button('x', '×', () => this.send({ cut: { stem: s, id: q.id } }), 'Take it off the timeline')); l.append(e);
          };
          const [, hd, l] = row(false), tw = button('tw', open ? '▾' : '▸', () => { if (open) this.closed.add(s); else this.closed.delete(s); keep('closed', [...this.closed]); this._paintArr(); }, (open ? 'Close ' : 'Open ') + this.page.title(s)); tw.setAttribute('aria-expanded', String(open)); const hand = h('span', 'hand'), mute = button('mute', 'MUTE', () => this.page.setMuted(s, !this.page.muted(s))); hd.append(tw, h('span', 't', this.page.title(s)), hand, mute); l.dataset.lane = s; songs(l, true); for (const q of t.clips) clip(l, q, true); this.lanes.push({ s, l, hand, mute }); this._liveLane(s, l, '', c);
          if (!open) continue;
          t.slots.forEach((x) => {
            if (!x) return; const [, hd, l] = row(true), go = button('ss-go', '▶', () => this.send({ press: { stem: s, id: x.id } })), nm = h('span', 's', this._titleOf(s, x)); go.dataset.name = `${this._titleOf(s, x)} on ${this.page.title(s)}`; nm.title = [this._titleOf(s, x), x.error || x.why].filter(Boolean).join('\n'); hd.append(go, nm); this.goes.push({ s, id: x.id, go }); if (isLive(x)) this._liveLane(s, l, x.id, c); l.dataset.lane = s; this.lanes.push({ s, l });
            if (x.kind === 'song') { nm.style.cursor = 'default'; songs(l, false); } else { nm._src = this._srcOf(x); l.dataset.src = x.id; l.title = 'Click: 16 bars of it here'; hd.append(button('x', '⋯', (e) => this._pop(e.currentTarget, s, x.id), 'Volume and settings'), button('x', '×', () => this.send({ out: { stem: s, id: x.id } }), `Take ${x.title} off this stem`)); for (const q of t.clips) if (q.src === x.id) clip(l, q, false); }
          });
          const p = t.pick; if (p) {
            const [r, hd, l] = row(true), nm = h('span', 's'); r.classList.add('ss-pickrow'); nm.append(h('b', '', 'DJ pick')); nm.title = `${p.title}: ${p.why}`; nm._src = { kind: 'clip', name: p.name, title: p.title, part: s }; l.dataset.lane = s;
            const add = button('', 'Add', () => this.send({ pick: { stem: s, how: 'add', bar: p.from } }), p.from === null ? 'Add it as a source' : `Put it on the timeline at bar ${p.from + 1}`); hd.append(button('ss-go', '▶', () => this.send({ pick: { stem: s, how: 'start' } }), `Take ${p.title} and start it`), nm, add); if (p.more) hd.append(button('', 'Next', () => this.send({ pick: { stem: s, how: 'next' } }), 'Recommend another one'));
            if (p.from !== null) { const e = h('div', 'ss-clip'), x = h('span'); this._put(e, p.from, p.bars); x.append(h('b', '', Math.round(p.score * 100) + '% '), `${p.title} · ${p.why}`); x.style.maxWidth = 'none'; e.append(x); e.title = `${nm.title}, best at bar ${p.from + 1}`; e._src = nm._src; l.append(e); }
          }
        }
        this.lives.forEach((q) => this._liveAll(q)); const top = box.scrollTop, left = box.scrollLeft; this.inner.textContent = ''; this.inner.style.width = headWide() + L + 'px'; this.inner.append(box2, this.head); box.scrollTop = top; box.scrollLeft = left;
      }
      for (const { s, id, go } of this.goes || []) { const t = v.stems[s]; if (!t) continue; cls(go, 'on', t.cur === id); cls(go, 'next', t.next === id); this._goText(go, t.cur === id, go.dataset.name); }
      for (const { s, l, hand, mute } of this.lanes || []) { const t = v.stems[s]; if (!t) continue; cls(l, 'off', t.hand !== null); if (hand) cls(l, 'heard', !!this._liveOf(s)); if (hand) set(hand, t.hand === null ? '' : t.cur === 'none' ? 'stopped' : 'by hand'); if (mute) mute.setAttribute('aria-pressed', String(!!this.page.muted(s))); }
    }

    /* ---- what comes in live has no waveform beforehand: it is drawn as it is heard ---- */

    // The slot of that stem that is heard, if what it plays comes in live.
    _liveOf(s) { const t = this.view.stems[s], x = t && t.slots.find((q) => q && q.id === t.cur); return x && isLive(x) ? x.id : null; }
    // Along the song: where it plays, it stays as it was heard there. While the song stands still: the last seconds, moving by.
    _listen() {
      const v = this.view, p = this.page; if (!v || !p.level) return; const n = p.now(), runs = n.playing && v.length && v.song && v.song.name === n.name, name = v.song ? v.song.name + '|' + v.offset : '';
      if (name !== this.heardOf) { this.heardOf = name; this.heard = {}; this.was = null; }
      const at = runs ? Math.floor((n.position - (v.piece ? v.offset : 0)) * LIVE_RATE) : null, from = at !== null && this.was !== null && at >= this.was && at - this.was < LIVE_RATE ? this.was + 1 : at; this.was = at; this.moves = !runs;
      for (const s of v.order) {
        const id = this._liveOf(s), h1 = this.heard[s]; if (!id && !h1) continue; const l = id ? clamp(p.level(s), 0, 1) : 0, b = Math.round(l * l * 255), k = h1 || (this.heard[s] = { by: {}, roll: [] });
        k.roll.push(b); if (k.roll.length > ROLL) k.roll.shift(); if (at === null || at < 0) continue; const size = Math.ceil(v.length * LIVE_RATE) + 1; if (at >= size) continue;
        for (const q of ['', id]) if (q !== null) { const a = k.by[q] || (k.by[q] = new Uint8Array(size)); for (let i = Math.max(0, from); i <= at; i++) a[i] = b; }
        if (this.mode === 'arrangement') for (const q of this.lives || []) if (q.s === s && (q.id === '' || q.id === id)) this._livePart(q, Math.max(0, from), at);
      }
      if (this.mode === 'arrangement') for (const q of this.lives || []) this._liveRoll(q);
    }
    _liveLane(s, l, id, colour) { const cv = h('canvas', 'ss-live'), roll = h('canvas', 'ss-live'); cv.width = Math.min(5000, Math.round(this.wide)); cv.height = 52; cv.style.width = this.wide + 'px'; roll.height = 52; roll.hidden = true; l.append(cv, roll); this.lives.push({ s, id, cv, roll, colour }); }
    _liveAll(q) { const k = this.heard && this.heard[q.s], a = k && k.by[q.id]; if (a) this._livePart(q, 0, a.length - 1); }
    _livePart(q, from, to) {
      const a = this.heard[q.s].by[q.id], W = q.cv.width, H = q.cv.height, g = q.cv.getContext('2d'), k = W / (this.view.length * LIVE_RATE), x0 = Math.floor(from * k), x1 = Math.min(W - 1, Math.floor(to * k)); g.clearRect(x0, 0, x1 - x0 + 1, H); g.fillStyle = q.colour;
      for (let x = x0; x <= x1; x++) { let m = 0; for (let i = Math.floor(x / k), e = Math.max(i + 1, Math.ceil((x + 1) / k)); i < e && i < a.length; i++) if (a[i] > m) m = a[i]; if (m) { const y = Math.max(1, m / 255 * H); g.fillRect(x, (H - y) / 2, 1, y); } }
    }
    _liveRoll(q) {
      const k = this.heard[q.s], id = this._liveOf(q.s), on = this.moves && !!k && !!id && (q.id === '' || q.id === id); if (q.roll.hidden === on) { q.roll.hidden = !on; q.cv.hidden = on; } if (!on) return;
      const W = Math.max(200, this.arr.clientWidth - headWide()), H = 52, n = ROLL, w = W / n; if (q.roll.width !== W) { q.roll.width = W; q.roll.style.width = W + 'px'; } const left = this.arr.scrollLeft + 'px'; if (q.roll.style.left !== left) q.roll.style.left = left;
      const g = q.roll.getContext('2d'); g.clearRect(0, 0, W, H); g.fillStyle = q.colour; k.roll.forEach((b, i) => { const y = Math.max(1, b / 255 * H); g.fillRect(W - (k.roll.length - i) * w, (H - y) / 2, Math.max(1, w - 1), y); });
    }

    // The line where the song is, and the view goes along with it, unless somebody has just moved it.
    _run() {
      if (this.running) return; this.running = true; const step = () => {
        if (this.mode !== 'arrangement' || !this.arr.offsetParent) { this.running = false; return; } requestAnimationFrame(step); const v = this.view, n = this.page.now(); if (!v || !v.length || !this.head.parentNode) return;
        const mine = v.song && v.song.name === n.name, t = n.position - (v.piece ? v.offset : 0), x = clamp(t / v.length, 0, 1) * this.wide; this.head.style.display = mine ? '' : 'none'; if (!mine) return; const p = Math.round((headWide() + x) * 2) / 2; if (p !== this.headAt) { this.headAt = p; this.head.style.transform = `translateX(${p}px)`; }
        const box = this.arr, room = box.clientWidth - headWide(); if (n.playing && !this.carry && !this.moving && Date.now() - (this.touched || 0) > 2500 && this.wide > room + 4 && (x < box.scrollLeft || x > box.scrollLeft + room - 30)) box.scrollLeft = x - room * 0.12;
      }; requestAnimationFrame(step);
    }

    /* ---- the sources, at the right ---- */

    _browser() {
      const el = this.el = h('section', 'panel'); el.id = 'srcCol'; el.setAttribute('aria-label', 'Sources'); const tabs = h('div', 'ss-tabs'); tabs.setAttribute('role', 'tablist'); this.tabs = {}; for (const [k, t] of [['sources', 'Sources'], ['saved', 'Remixes']]) { const b = this.tabs[k] = button('', t, () => this._tab(k)); b.setAttribute('role', 'tab'); tabs.append(b); }
      this.find = h('input', 'ss-find'); this.find.type = 'search'; this.find.placeholder = 'Find a song'; this.find.setAttribute('aria-label', 'Find a song'); this.find.addEventListener('input', () => { clearTimeout(this.findSoon); this.findSoon = setTimeout(() => { this.sig.lib = ''; this._paintLib(); if (this.mus) this._ask(); }, 160); });
      this.listEl = h('div', 'ss-lib'); this.savedEl = h('div', 'ss-lib'); el.append(tabs, this.find, this.listEl, this.savedEl); for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => { if (e.target.matches('input')) e.stopPropagation(); });
      this.parts = {}; const shut = new Set(pref('shut', ['music', 'live', 'inst'])); for (const [k, t] of [['rec', 'Recommended now'], ['songs', 'Songs'], ['music', 'Music folder'], ['live', 'Live separated'], ['inst', 'Instruments'], ['in', 'Line in and links']]) { const d = h('details'), s = h('summary', '', t + ' '), i = h('i'), b = h('div'); s.append(i); d.append(s, b); d.open = !shut.has(k); d.addEventListener('toggle', () => { keep('shut', Object.keys(this.parts).filter((q) => !this.parts[q].d.open)); if (d.open) { this.sig.lib = ''; this._soon(); } }); this.parts[k] = { d, b, i }; this.listEl.append(d); }
      const l = h('form', 'ss-link'), i = h('input'); i.type = 'url'; i.placeholder = 'Paste a link (YouTube…)'; i.setAttribute('aria-label', 'A link to play'); l.append(i, h('button', 'ss-b', 'Add')); l.addEventListener('submit', (e) => { e.preventDefault(); const u = i.value.trim(); if (!/^https?:\/\/\S+$/i.test(u)) { i.setCustomValidity('Paste a link that starts with http:// or https://'); i.reportValidity(); i.setCustomValidity(''); return; } this.links = [u, ...(this.links || []).filter((x) => x !== u)].slice(0, 8); i.value = ''; this.sig.lib = ''; this._paintLib(); this._to({ kind: 'link', url: u, title: u.replace(/^https?:\/\/(www\.)?/, '') }); }); this.linkForm = l; this._tab('sources');
    }
    _tab(k) { this.tab = k; for (const t in this.tabs) this.tabs[t].setAttribute('aria-selected', String(t === k)); const s = k === 'saved'; this.listEl.hidden = this.find.hidden = s; this.savedEl.hidden = !s; this.sig.lib = this.sig.saved = ''; this._paintLib(); }
    // One thing that can be dragged, or tapped to choose where it goes.
    _item(src, title, sub, right, c) { const e = h('div', 'ss-src ' + (c || '')), n = button('n', title, () => this._to(src)); n.title = title + (sub ? '\n' + sub : ''); if (sub) n.append(h('small', '', sub)); e.append(n); if (right) { const r = h('div', 'r'); if (right.fit) r.append(h('b', '', right.fit)); r.append(right.text || ''); e.append(r); } e._src = src; return e; }
    _paintLib() {
      const v = this.view; if (!v || !this.el.offsetParent || this.carry || this.renaming) return; if (this.tab === 'saved') return this._paintSaved();
      const songs = this.page.songs(), now = this.page.now().name, q = this.find.value.trim().toLowerCase(), picks = v.order.filter((s) => v.stems[s].pick).map((s) => [s, v.stems[s].pick]), live = this.page.live(), dev = this.page.devices(); if (this.parts.music.d.open && !this.mus && this.page.music) this._ask();
      const sig = JSON.stringify([songs, now, q, this.lib, picks, live, dev, this.links, [...this.open], this.musN, this.at, this.atErr, Object.values(this.parts).map((p) => p.d.open)]); if (sig === this.sig.lib) return; this.sig.lib = sig; const P = this.parts, fill = (k, list, none, n) => { const b = P[k].b; if (P[k].d.open) { b.textContent = ''; if (list.length) b.append(...list); else if (none) b.append(h('p', '', none)); } set(P[k].i, n ? String(n) : ''); }, top = this.listEl.scrollTop;
      picks.sort((a, b) => b[1].score - a[1].score); fill('rec', picks.slice(0, 6).map(([s, p]) => this._item({ kind: 'clip', name: p.name, title: p.title, part: s }, p.title, `${this.page.title(s)}: ${p.why}`, { fit: Math.round(p.score * 100) + '%' }, 'rec')), v.song ? (v.state === 'ready' ? 'Nothing fits this song well.' : 'Listening to this song…') : 'Play a song: what goes well with it is shown here.');
      const list = songs.filter((s) => !q || s.title.toLowerCase().includes(q)), rows = []; if (P.songs.d.open) for (const s of list) {
        const f = this.lib[s.name] || {}, raw = !!s.unsplit, open = this.open.has(s.name), src = { kind: 'clip', name: s.name, title: s.title }, e = this._item(src, s.title, raw ? 'separated live while it plays' : '', { fit: typeof f.fit === 'number' && s.name !== now ? Math.round(f.fit * 100) + '%' : '', text: [f.bpm ? (f.loose ? '~' : '') + Math.round(f.bpm) : '', f.camelot || ''].filter(Boolean).join(' · ') }, s.name === now ? 'now' : ''), tw = button('tw', open ? '▾' : '▸', () => { if (open) this.open.delete(s.name); else this.open.add(s.name); this._paintLib(); }, `${open ? 'Hide' : 'Show'} the stems of ${s.title}`); if (f.how) e.title = f.how; tw.setAttribute('aria-expanded', String(open)); e.prepend(tw); e.append(button('pl', '▶', () => this.page.load(s.name), 'Play ' + s.title)); rows.push(e);
        if (open) for (const p of [...(raw ? FOUR : SIX.filter((x, i) => !f.has || f.has[i] >= 0.04)), 'all']) rows.push(this._item(Object.assign({}, src, { part: p }), p === 'all' ? 'All of it' : this.page.title(p), '', null, 'part'));
      } fill('songs', rows, songs.length ? 'No song by that name.' : 'No songs yet.', list.length);
      fill('live', live.map((x) => this._item(x.src, x.title, x.sub)), 'Not possible here.'); if (P.live.d.open) P.live.b.append(h('p', '', 'It is split into vocals, drums, bass and other as it comes in. A song that is not split yet can be dropped on a stem as it is: it is split while it plays.'));
      fill('inst', this.page.instruments.filter((x) => x.id).map((x) => this._item({ kind: 'inst', inst: x.id, title: x.name }, x.name))); const ask = this.page.askDevices; fill('in', [this.linkForm, ...(this.links || []).map((u) => this._item({ kind: 'link', url: u, title: u.replace(/^https?:\/\/(www\.)?/, '') }, u.replace(/^https?:\/\/(www\.)?/, ''), 'online audio')), ...dev.map((d) => this._item({ kind: 'dev', device: d.value, pair: 1, title: d.label }, d.label, 'sound input')), ...(ask ? [button('ss-b', 'Show the inputs of this PC', ask)] : [])]);
      if (P.music.d.open) this._music(q); P.music.d.hidden = !this.page.music; this.listEl.scrollTop = top;
    }

    /* the music folder: songs that are not split */
    async _ask(more) { const q = this.find.value.trim(), n = this.asks = (this.asks || 0) + 1, had = more && this.mus ? this.mus.songs : []; if (!this.mus) this.mus = { folders: [], songs: [], all: 0, total: 0, first: true }; try { const r = await this.page.music.list({ q, from: had.length, count: ROWS }); if (n !== this.asks) return; this.mus = Object.assign(r, { songs: [...had, ...r.songs], q }); } catch (e) { if (n !== this.asks) return; this.mus = { folders: [], songs: [], all: 0, total: 0, error: 'The music folder cannot be read: ' + e.message }; } this.musN = (this.musN || 0) + 1; this._paintLib(); }
    musicChanged() { if (this.mus) { clearTimeout(this.musSoon); this.musSoon = setTimeout(() => this._ask(), 200); } }
    music() { this._tab('sources'); this.parts.music.d.open = true; this.sig.lib = ''; this._soon(); setTimeout(() => this.parts.music.d.scrollIntoView({ block: 'nearest' }), 60); }
    async _go(path) { try { this.at = await this.page.music.browse(path); this.atErr = ''; } catch (e) { this.at = this.at || { path: '', parent: null, folders: [], songs: 0 }; this.atErr = e.message; } this._paintLib(); }
    async _do(f) { try { await f(); this.at = null; this.atErr = ''; } catch (e) { this.atErr = e.message; } this.mus = null; this.musN = (this.musN || 0) + 1; this._ask(); }
    _music() {
      const b = this.parts.music.b, m = this.mus || { folders: [], songs: [], first: true }, api = this.page.music, may = m.local !== false, row = h('div', 'row'); b.textContent = ''; if (!api) return; set(this.parts.music.i, m.all ? String(m.q ? m.total : m.all) : '');
      if (this.at) { const a = this.at; b.append(h('p', '', a.path || 'Where is your music? Pick a drive.')); if (this.atErr) b.append(h('p', '', this.atErr)); if (a.path) row.append(button('ss-b main', a.songs ? `Open this folder (${a.songs} songs in it)` : 'Open this folder', () => this._do(() => api.add(a.path)))); if (a.parent !== null) row.append(button('ss-b', 'Up', () => this._go(a.parent))); row.append(button('ss-b', 'Cancel', () => { this.at = null; this.atErr = ''; this._paintLib(); })); b.append(row, ...a.folders.map((f) => button('ss-dir', f.name, () => this._go(f.path)))); return; }
      for (const f of m.folders) { const x = h('div', 'f'), t = h('span', '', f); t.title = f; x.append(t); if (may) x.append(button('ss-b', '×', () => this._do(() => api.remove(f)), `Take ${f} off the list. Nothing is deleted.`)); b.append(x); }
      if (m.ask) row.append(button('ss-b main', `Open “${m.ask}” again`, () => this._do(() => api.again()))); if (may) row.append(button('ss-b' + (m.folders.length || m.ask ? '' : ' main'), m.folders.length ? 'Add a folder' : 'Open a folder', () => (api.pick ? this._do(() => api.pick()) : this._go('')))); b.append(row); const say = m.error || this.atErr || (m.scanning ? `Looking through the folder… ${m.all ? m.all + ' songs so far' : ''}` : ''); if (say) b.append(h('p', '', say));
      let folder = null; for (const s of m.songs) { if (s.folder !== folder) { folder = s.folder; b.append(h('p', '', folder)); } const e = this._item({ kind: 'clip', name: s.name, title: s.title }, s.title); e.append(button('pl', '▶', () => this.send({ open: s.name }), 'Play ' + s.title)); e.addEventListener('pointerenter', (ev) => { clearTimeout(this.resting); if (ev.pointerType === 'mouse') this.resting = setTimeout(() => this._hint(s.name), 350); }); e.addEventListener('pointerleave', () => clearTimeout(this.resting)); e.addEventListener('pointerdown', () => this._hint(s.name)); b.append(e); }
      if (m.songs.length < m.total) b.append(button('ss-b', `Show more (${m.total - m.songs.length} left)`, () => this._ask(true))); if (!m.songs.length && !m.first && !m.scanning && !m.error) b.append(h('p', '', m.folders.length ? 'No song by that name.' : may ? 'Open the folder your music is in. Its songs need not be split: drop one on a stem, and only that part of it is heard.' : 'No music folder yet. It is chosen on the PC itself.'));
    }
    _hint(name) { if (this.hinted !== name) { this.hinted = name; this.send({ hint: name }); } }

    /* the saved remixes */
    _paintSaved() {
      const v = this.view, sig = JSON.stringify([v.remixes, v.remix, v.replaying, v.set, v.canSave]); if (sig === this.sig.saved) return; this.sig.saved = sig; const b = this.savedEl, row = h('div', 'row'); b.textContent = ''; const s = button('ss-b main', 'Save remix', () => this.send({ save: '' })); s.disabled = !v.canSave; row.append(s); if (v.set) row.append(button('ss-b', 'Save the DJ mix that plays', () => this.send({ save: '', set: true }))); b.append(row);
      if (!v.remixes.length) b.append(h('p', '', 'Nothing saved yet. A remix keeps the slots, the timeline and what you started by hand.'));
      for (const r of v.remixes) {
        const e = h('div', 'ss-rx' + (r.id === v.remix ? ' on' : '')), name = h('b', '', r.name), act = h('div', 'row'), play = button('ss-b main', r.id === v.replaying ? 'Preparing…' : 'Replay', () => this.send({ replay: r.id })); play.disabled = r.id === v.replaying;
        const del = button('ss-b', 'Delete', () => { if (del.sure) this.send({ remove: r.id }); else { del.sure = true; set(del, 'Really delete?'); setTimeout(() => { del.sure = false; set(del, 'Delete'); }, 3000); } });
        const ren = button('ss-b', 'Rename', () => { const i = h('input'); i.type = 'text'; i.value = r.name; i.maxLength = 80; i.setAttribute('aria-label', 'New name'); this.renaming = r.id; name.replaceWith(i); i.focus(); i.select(); let done = false; const end = (k) => { if (done) return; done = true; this.renaming = null; const t = i.value.trim(); i.replaceWith(name); if (k && t && t !== r.name) { name.textContent = t; this.send({ rename: r.id, name: t }); } }; i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') end(true); if (ev.key === 'Escape') end(false); }); i.addEventListener('blur', () => end(true)); });
        act.append(play, ren, del); e.append(name, h('p', '', (r.kind === 'set' ? 'DJ mix: ' : `On ${r.song}: `) + r.what), act); b.append(e);
      }
    }

    /* ---- where it goes: without dragging ---- */

    _to(src) {
      if (Date.now() - (this.dropped || 0) < 80) return; this._closeTo(); const v = this.view, e = this.to = h('div', 'ss-to'), d = h('div'); if (!v) return; e.setAttribute('role', 'dialog'); e.setAttribute('aria-label', 'Where to'); e.append(h('b', '', `Put “${src.title}” on`), d); const whole = src.kind === 'clip' && !src.part, put = (m) => { this._closeTo(); this.send({ drop: Object.assign({ src }, m) }); };
      for (const s of v.order) { if (src.kind === 'live' && !FOUR.includes(s)) continue; const b = button('ss-b', this.page.title(s), () => put({ stem: s })); b.style.setProperty('--c', this.page.colour(s)); d.append(b); } if (whole) d.append(button('ss-b', 'All stems (a scene)', () => put({ scene: 0 }))); d.append(button('ss-b', 'Cancel', () => this._closeTo())); document.body.append(e); d.firstChild.focus({ preventScroll: true });
    }
    _closeTo() { if (this.to) { this.to.remove(); this.to = null; } }

    /* ---- dragging ---- */

    _drag() {
      let p = null; const forget = () => { if (p) clearTimeout(p.timer); p = null; }, start = (e) => { for (let x = e.target; x && x !== document.body; x = x.parentElement) if (x._src) return x; return null; };
      const lift = () => { const c = this.carry = { src: p.src, id: p.id, from: p.slot ? 'slot' : 'list', ghost: h('div', 'ss-ghost', p.src.title), over: null }; this._closePop(); document.body.append(c.ghost); document.body.classList.add('ss-carry'); this._hints(true); if (p.touch && navigator.vibrate) navigator.vibrate(15); this._over(p.x, p.y); };
      addEventListener('pointerdown', (e) => { if (e.button || this.carry) return; const x = start(e); if (!x || (e.target.closest('button') && !e.target.closest('.n'))) return; p = { id: e.pointerId, x: e.clientX, y: e.clientY, src: x._src, slot: !!x.closest('.ss-slot, .ss-arr'), touch: e.pointerType === 'touch' }; if (p.touch) p.timer = setTimeout(lift, 280); });
      addEventListener('pointermove', (e) => { if (!p || p.id !== e.pointerId) return; if (!this.carry) { if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return; if (p.touch) return forget(); lift(); } this._over(e.clientX, e.clientY); });
      addEventListener('pointerup', (e) => { if (!p || p.id !== e.pointerId) return; const c = this.carry; forget(); if (!c) return; this._over(e.clientX, e.clientY); this._letGo(true); });
      addEventListener('pointercancel', (e) => { if (p && p.id === e.pointerId) { forget(); if (this.carry) { const s = this.carry.src; this._letGo(false); this.dropped = 0; this._to(s); } } }); addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.carry) { forget(); this._letGo(false); } }, true);
      addEventListener('touchmove', (e) => { if (this.carry) e.preventDefault(); }, { passive: false }); addEventListener('contextmenu', (e) => { if (p && p.touch) e.preventDefault(); }); addEventListener('click', (e) => { if (Date.now() - (this.dropped || 0) < 80) { e.stopPropagation(); e.preventDefault(); } }, true);
    }
    // What is under it: a slot, a scene, a lane at a bar, or a card (its first free slot).
    _over(x, y) {
      const c = this.carry, e = document.elementFromPoint(x, y), t = e && (e.closest('.ss-slot, .ss-scene, .ss-lane[data-lane]') || e.closest('.stem-card')), v = this.view; if (c.el !== t) { if (c.el) c.el.classList.remove('ss-over'); if (t) t.classList.add('ss-over'); c.el = t; } c.over = null; let say = c.src.title;
      if (t) {
        if (t.dataset.scene !== undefined) { const i = Number(t.dataset.scene); c.over = { scene: i }; say += i ? ` → Scene ${i + 1}` : ' → a new scene'; } else if (t.classList.contains('ss-slot')) { c.over = { stem: t.dataset.s, slot: Number(t.dataset.i) }; say += ' → ' + this.page.title(t.dataset.s); }
        else if (t.dataset.lane) { const b = this._laneBar(t, x); if (b !== null) { c.over = { stem: t.dataset.lane, bar: b }; say += ` → ${this.page.title(t.dataset.lane)}, bar ${b + 1}`; } } else { const s = v.order.find((q) => this.page.card(q) === t); if (s) { c.over = { stem: s }; say += ' → ' + this.page.title(s); } }
      }
      set(c.ghost, say); c.ghost.style.transform = `translate(${Math.min(x + 14, innerWidth - 60)}px, ${y + 12}px)`;
    }
    _letGo(yes) { const c = this.carry; this.carry = null; if (!c) return; this.dropped = Date.now(); c.ghost.remove(); if (c.el) c.el.classList.remove('ss-over'); document.body.classList.remove('ss-carry'); this._hints(false, c.src); if (yes && c.over) { const o = c.over; if (o.stem && o.slot === 0 && this.view.stems[o.stem].slots[0] && this.view.stems[o.stem].slots[0].kind === 'song') delete o.slot; this.send({ drop: Object.assign({ src: c.src }, o) }); } this._soon(); }
    // Where it fits best is lit while it is dragged.
    _hints(on) {
      document.querySelectorAll('.ss-hint').forEach((e) => e.classList.remove('ss-hint')); document.querySelectorAll('.ss-best').forEach((e) => e.remove()); const c = this.carry, v = this.view; if (!on || !c || !v) return; const x = c.src, f = x.kind === 'clip' && this.lib[x.name];
      const at = (f && f.at) || {}, fits = x.kind === 'live' ? FOUR : x.kind === 'clip' ? [...new Set([...(x.part && x.part !== 'all' ? [x.part] : []), ...((f && f.stems) || []), ...Object.keys(at)])].filter((s) => !x.part || x.part === 'all' || s === x.part) : [];
      for (const s of fits) { const k = this.page.card(s), b = k && k.querySelector('.ss-slots'); if (b) b.classList.add('ss-hint'); const l = v.beat && this.arr.querySelector(`.ss-row:not(.ss-sub) .ss-lane[data-lane="${s}"]`), from = at[s] && at[s][0]; if (l && from !== undefined) { const e = h('div', 'ss-best', 'fits best'); this._put(e, from, Math.min(CLIP, v.beat.bars - from)); l.append(e); } }
    }
  }
  window.SSSessionUI = { create: (page) => new SessionUI(page) };
})();
