// The session on the screen, the same on both pages (the rig loads this from /shared/): slots in the stems' cards and scenes beside
// them; under them the beat view: the song and every stem that plays another one, each in time with it, to see and to drag; the arrangement,
// which is the same turned on its side, along the song; and at the right the sources to drag there, and the saved remixes. What it shows is session.js view(), what it wants goes to session.js handle().
//
//   const ui = SSSessionUI.create(page)     ui.el the window with the sources     ui.state(view)  ui.refresh()  ui.musicChanged()  ui.music()
//     page.send(m), panel (the window with the stems), grid (the cards), card(s), title(s), colour(s), muted(s), setMuted(s, on)
//     page.now() { name, title, playing, position, duration }   seek(t)   load(name)   songs() [{ name, title, duration }]
//     page.library() async          wave(id) async Uint8Array, 150 x 3 a second          stemWaves(id) async: { stem: Uint8Array }, 30 a second (of a song that is not split: the
//       stems as far as they were separated, 0: not known, and `all`)
//     page.instruments [{ id, name }]    devices() [{ value, label }]    askDevices() or null    live() [{ title, sub, src }]
//     page.settings(stem, slot)     what else can be set of this source       music   { list, browse, add, remove, pick, again }
//     level(s)   how loud that stem is now, 0..1: what comes in live is drawn from it
//     icon(s)   the inside of that stem's 24 x 24 svg      page.add   the button that adds a stem        page.changed()
(function () {
  'use strict';
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (cls, text, fn, title) => { const b = h('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } if (fn) b.addEventListener('click', fn); return b; };
  const set = (e, t) => { if (e.textContent !== t) e.textContent = t; }, cls = (e, c, on) => { if (e.classList.contains(c) !== !!on) e.classList.toggle(c, !!on); };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), pref = (k, d) => { try { const v = localStorage.getItem('spatialstage.session.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }, keep = (k, v) => { try { localStorage.setItem('spatialstage.session.' + k, JSON.stringify(v)); } catch (e) {} };
  // On a stem there is little room: a song goes by its title there (files are called "Artist - Title - Original Mix"), the lists and the hints have all of it.
  const short = (t) => { const m = /^.+? - (.+)$/.exec(t || ''); return m ? m[1].replace(/(?: - | \()original mix\)?$/i, '') : t || ''; }, brief = (x) => (x.kind === 'clip' || x.kind === 'song' || (x.set && x.set.source === 'file') ? short(x.title) : x.title || '');
  const SIX = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'], FOUR = ['vocals', 'drums', 'bass', 'other'], QUANT = [[0, 'now'], [0.25, 'next beat'], [1, 'next bar'], [4, 'every 4 bars'], [8, 'every 8 bars']], CLIP = 16, HEAD = 252, NARROW = 158, SMALL = 136, ROWS = 120, ZOOM = [1, 2, 4, 8, 16], WIDE = 4;      // the last: how many bars are seen while a stem is lined up
  const CSS = `
  #app > #stemCol { flex-grow: 3.2; } #app > #srcCol { flex: 0 1 300px; min-width: 240px; }
  .ss-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 26px 8px 0; font-size: .78rem; } .ss-bar .seg { display: flex; border: 1px solid rgba(255,255,255,.22); border-radius: 8px; overflow: hidden; }
  .ss-bar button, .ss-bar select, .ss-b { height: 32px; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; background: #222226; color: #ddd; font: inherit; font-size: .78rem; padding: 0 9px; cursor: pointer; } .ss-bar button:hover, .ss-b:hover { border-color: rgba(255,255,255,.45); } .ss-bar button:disabled, .ss-b:disabled { opacity: .4; cursor: default; }
  .ss-bar .seg button { border: 0; border-radius: 0; height: 30px; padding: 0 12px; color: #bbb; } .ss-bar .seg button[aria-pressed="true"] { background: #0f8; color: #052; font-weight: 700; } .ss-bar .z { padding: 0 2px; background: #222226; color: #a8a8ad; line-height: 30px; } .ss-bar label { display: flex; align-items: center; gap: 6px; color: #a8a8ad; }
  .ss-bar .sep[aria-checked="true"] { background: #12291e; border-color: #0f8; color: #0f8; font-weight: 700; } .ss-bar .sep::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-right: 7px; border-radius: 50%; background: #55555c; } .ss-bar .sep[aria-checked="true"]::before { background: #0f8; } .ss-bar .sep.busy::before { animation: ssBusy .7s ease-in-out infinite alternate; } @keyframes ssBusy { to { background: #0a4; transform: scale(.45); } }
  .ss-bar .back:not(:disabled) { border-color: #ffb86b; color: #ffb86b; } .ss-bar .rec[aria-checked="true"] { background: #c0392b; border-color: #c0392b; color: #fff; font-weight: 700; } .ss-bar #addStemBtn { margin-left: auto; }
  .ss-say { margin: 0 0 8px; font-size: .78rem; color: #ffcf8a; } .ss-say[hidden] { display: none; }
  @media (min-width: 900px) { #stemCol { position: relative; } .ss-say { position: absolute; top: 11px; left: 92px; right: 48px; margin: 0; line-height: 20px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } }      /* beside the heading: nothing moves when it comes or goes */
  #stemCol .stem-grid { display: flex; gap: 10px; overflow-x: auto; align-items: stretch; padding-bottom: 6px; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; } #stemCol .stem-grid[hidden] { display: none; } .stem-grid > .stem-card { flex: 1 0 148px; max-width: 280px; }
  .stem-card.absent:not(:has(.ss-slot)) { display: none; } .ss-slots { margin: 6px 0 4px; } .ss-slot, .ss-scene { height: 34px; margin-top: 4px; box-sizing: border-box; border-radius: 5px; border: 1px solid transparent; }
  .ss-slot { display: flex; background: none; overflow: hidden; touch-action: pan-y; } .ss-go { width: 30px; flex: none; padding: 0; border: 0; background: #2a2a2f; color: #bbb; font-size: .72rem; cursor: pointer; } .ss-go:disabled { cursor: default; } .ss-go:hover:not(:disabled) { color: #fff; background: #3a3a40; }
  .ss-slot .b { position: relative; flex: 1; min-width: 0; padding: 0 6px; display: flex; flex-direction: column; justify-content: center; line-height: 1.18; font-size: .74rem; color: #eee; } .ss-slot .b > span, .ss-slot small { position: relative; display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; text-shadow: 0 0 3px #000, 0 0 3px #000; } .ss-slot small { font-size: .62rem; color: #b8b8be; } .ss-slot small.bad { color: #ff9d8a; } .ss-slot small b { color: #0f8; }
  .ss-slot.full .b { background: color-mix(in srgb, currentColor 14%, #111); cursor: grab; } .ss-slot.full { color: inherit; } .ss-slot.on { border-color: currentColor; } .ss-slot.on .ss-go { background: var(--k, var(--c)); color: #111; } .ss-sub .ss-slot.full { border-left: 5px solid var(--k, var(--c)); } .ss-sub .ss-slot.on { border-color: var(--k, var(--c)); } .ss-sub .ss-slot.on .b { background: color-mix(in srgb, var(--k, var(--c)) 26%, #111); }
  .ss-go.next { animation: ssNext .4s steps(2, jump-none) infinite alternate; } @keyframes ssNext { to { background: #fff; color: #111; } } .ss-slot .m, .ss-slot .a { flex: none; width: 24px; padding: 0; border: 0; background: none; color: #aaa; font-size: .95rem; cursor: pointer; } .ss-slot .m:hover, .ss-slot .a:hover { background: rgba(255,255,255,.14); color: #fff; }
  .ss-slot.pick { border: 1px dashed currentColor; background: #111113; } .ss-slot.pick .a { border-left: 1px solid #333; background: #222226; color: #ddd; } .ss-slot.pick .a:hover, .ss-slot.pick .ss-go:hover { background: #0f8; color: #052; } .ss-slots .ss-slot.pick .why, .ss-sub .ss-slot.pick .at { display: none; } .ss-slot.none { border: 1px dashed #4a4a50; } .ss-slot.none .b { color: #96969c; font-size: .68rem; }
  .ss-ai { flex: none; height: 22px; padding: 0 8px; border: 1px solid rgba(255,255,255,.2); border-radius: 6px; background: rgba(255,255,255,.07); color: #9a9a9a; font: 800 .6rem/1 inherit; font-family: inherit; letter-spacing: .05em; cursor: pointer; } .ss-ai:hover { border-color: rgba(255,255,255,.5); } .ss-ai[aria-checked="true"] { background: rgba(0,255,136,.18); border-color: #0f8; color: #0f8; } .card-head { position: relative; } .stem-card.absent .stem-note { position: absolute; left: 2px; top: calc(100% + 6px); margin: 0; } .card-head .ss-ai:nth-last-child(1) { margin-left: 0; }
  .ss-carry .ss-slot:not(.full):not(.pick) { border: 1px dashed #55555c; }
  .ss-hint .ss-slot:not(.full) { border: 1px dashed currentColor; background: color-mix(in srgb, currentColor 12%, #111); } .ss-over { outline: 2px solid #fff !important; outline-offset: -1px; }
  .ss-scenes { order: 2; position: sticky; right: 0; flex: 0 0 116px; z-index: 3; background: #1b1b1e; border-left: 1px solid #333; padding: 0 8px; font-size: .74rem; } .ss-scenes h3 { margin: 10px 0 0; font-size: .74rem; font-weight: 600; color: #a8a8ad; } .ss-scenes .pad { overflow: hidden; } .ss-scene { display: block; width: 100%; background: #2a2a2f; color: #ddd; text-align: left; padding: 0 8px; font: inherit; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .ss-scene:hover { background: #3a3a40; }
  @media (prefers-reduced-motion: reduce) { .ss-go.next, .ss-bar .sep.busy::before { animation: none; } .ss-go.next { outline: 1px dashed #fff; outline-offset: -2px; } }

  .quick-row.ss-quick { flex-wrap: wrap; } .quick-row.ss-quick button { flex: 1 0 84px; }
  .ss-beat { margin-top: 10px; border: 1px solid #2c2c30; border-radius: 8px; background: #0b0b0d; overflow: hidden; } .ss-beat[hidden] { display: none; } .ss-beat > p { margin: 0; padding: 11px 12px; color: #96969c; font-size: .76rem; line-height: 1.4; }
  .ss-br { --c: #c8c8ce; display: flex; height: 74px; border-top: 1px solid #222; } .ss-br:first-child { border-top: 0; height: 44px; }
  .ss-bl { flex: none; width: 236px; box-sizing: border-box; min-width: 0; padding: 3px 7px; display: flex; flex-direction: column; justify-content: center; gap: 2px; border-right: 1px solid #222; border-left: 4px solid var(--c); font-size: .72rem; }
  .ss-bl .n { display: flex; gap: 6px; min-width: 0; white-space: nowrap; line-height: 16px; } .ss-bl .n b { flex: none; color: var(--c); text-transform: uppercase; letter-spacing: .04em; } .ss-bl .n span { overflow: hidden; text-overflow: ellipsis; color: #eee; }
  .ss-bl small { color: #a8a8ad; font-size: .66rem; line-height: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; } .ss-bl small.bad { color: #ff9d8a; }
  .ss-bl .bt { display: flex; gap: 4px; } .ss-bl .bt .ss-b { flex: 1; min-width: 0; height: 26px; margin: 0; padding: 0; font-size: .86rem; } .ss-bl .bt .ss-b.on { background: var(--c); border-color: var(--c); color: #111; } .ss-bl .bt .ss-b.next { animation: ssNext .4s steps(2, jump-none) infinite alternate; }
  .ss-bw { position: relative; flex: 1; min-width: 0; overflow: hidden; touch-action: pan-y; } .ss-bw canvas { position: absolute; left: 0; top: 0; height: 100%; will-change: transform; } .ss-br.moves .ss-bw canvas { cursor: ew-resize; } .ss-bw i { position: absolute; top: 0; bottom: 0; left: 25%; width: 2px; margin-left: -1px; background: #fff; pointer-events: none; } .ss-bw i[hidden] { display: none; }
  .ss-wide > .quick-row { display: none; } .ss-arr { position: relative; overflow: auto; max-height: calc(100dvh - var(--bar, 0px) - 126px); min-height: 220px; border: 1px solid #2c2c30; border-radius: 8px; background: #08080a; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; } .ss-arr[hidden] { display: none; } .ss-in { position: relative; min-width: 100%; padding-bottom: 8px; }
  .ss-row { display: flex; } .ss-h { position: sticky; left: 0; z-index: 4; flex: none; width: ${HEAD}px; box-sizing: border-box; display: flex; align-items: center; gap: 6px; padding: 0 8px 0 6px; font-size: .76rem; min-width: 0; }
  /* A stem: a band in its colour, with what is heard. Under it, further in and darker: what can play there. */
  .ss-group { --c: #888; margin-top: 10px; } .ss-group .ss-h { color: var(--c); border-left: 4px solid var(--c); } .ss-track .ss-h { background: color-mix(in srgb, var(--c) 17%, #1b1b1e); border-top-left-radius: 8px; } .ss-group .ss-row:last-child .ss-h { border-bottom-left-radius: 8px; }
  .ss-track .ss-lane { background: color-mix(in srgb, var(--c) 5%, #17171a); border-top: 1px solid color-mix(in srgb, var(--c) 45%, #17171a); box-sizing: border-box; } .ss-sub .ss-h { background: #121214; } .ss-sub .ss-lane { background: #0d0d0f; border-top: 1px solid #1d1d20; box-sizing: border-box; }
  .ss-sub .ss-h::before, .ss-sub .ss-h::after { content: ''; position: absolute; left: 14px; background: color-mix(in srgb, var(--c) 60%, #121214); } .ss-sub .ss-h::before { top: 0; bottom: 0; width: 2px; } .ss-sub:last-child .ss-h::before { bottom: 50%; } .ss-sub .ss-h::after { top: 50%; width: 11px; height: 2px; margin-top: -1px; } .ss-sub .ss-slot { flex: 1; min-width: 0; margin: 0 0 0 23px; }
  .ss-h .tw, .ss-h .mute, .ss-h .hand { border: 0; background: none; color: #ccc; font: inherit; cursor: pointer; } .ss-h .tw { flex: none; width: 20px; height: 34px; padding: 0; font-size: 1.15rem; } .ss-h .tw:hover { color: #fff; } .ss-h svg { flex: none; width: 21px; height: 21px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; } .ss-h .t { flex: 1; min-width: 0; font-size: .82rem; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ss-h .mute { flex: none; height: 22px; padding: 0 7px; border: 1px solid rgba(255,255,255,.2); border-radius: 6px; background: rgba(255,255,255,.07); color: #9a9a9a; font-size: .6rem; font-weight: 800; letter-spacing: .04em; } .ss-h .mute[aria-pressed="true"] { background: rgba(255,60,60,.28); border-color: #f55; color: #f88; } .ss-h .hand { position: absolute; left: 32px; bottom: 2px; padding: 0; color: #ffb86b; font-size: .66rem; line-height: 14px; } .ss-h .hand:hover { text-decoration: underline; } .ss-h .hand[hidden] { display: none; }
  .ss-lane { position: relative; flex: 1; height: 62px; overflow: clip; } .ss-by { position: sticky; left: ${HEAD + 10}px; z-index: 2; width: max-content; max-width: 420px; margin-top: 21px; padding: 2px 9px; border-radius: 9px; background: #000c; color: #ffb86b; font-size: .7rem; line-height: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; } .ss-by[hidden] { display: none; } .ss-sub .ss-lane { height: 40px; } .ss-lane .grid { position: absolute; top: 0; bottom: 0; width: 1px; background: rgba(255,255,255,.07); pointer-events: none; } .ss-sub .grid { background: rgba(255,255,255,.04); } .ss-lane.off > .ss-clip { filter: grayscale(1); opacity: .35; } .ss-lane.heard > .ss-clip { opacity: .14; } .ss-lane > .ss-live { position: absolute; top: 3px; bottom: 3px; left: 0; height: calc(100% - 6px); pointer-events: none; } .ss-lane[data-src] { cursor: copy; }
  .ss-clip { position: absolute; top: 3px; bottom: 3px; box-sizing: border-box; border: 1px solid var(--k, var(--c)); border-radius: 4px; overflow: hidden; background: color-mix(in srgb, var(--k, var(--c)) 20%, #111); cursor: grab; touch-action: none; } .ss-clip canvas { position: absolute; left: 0; top: 0; width: 100%; height: 100%; } .ss-clip.song { border-color: transparent; background: none; cursor: default; touch-action: auto; pointer-events: none; } .ss-clip.hand { border-style: dashed; cursor: default; pointer-events: none; } .ss-lane.off > .ss-clip.hand { filter: none; opacity: 1; }
  .ss-clip .cap { position: absolute; left: 0; right: 0; top: 0; height: 15px; padding: 0 5px; background: var(--k, var(--c)); color: #0b0b0d; font-size: .66rem; font-weight: 700; line-height: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .ss-clip.named canvas { top: 15px; height: calc(100% - 15px); }
  .ss-clip .e { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; } .ss-clip .e.r { right: 0; } .ss-clip:hover .e { background: rgba(255,255,255,.22); } .ss-clip .x { position: absolute; right: 9px; top: 0; height: 15px; line-height: 15px; border: 0; border-radius: 3px; background: #000c; color: #fff; padding: 0 6px; cursor: pointer; opacity: 0; } .ss-clip:hover .x, .ss-clip .x:focus-visible { opacity: 1; } @media (hover: none) { .ss-sub .ss-clip .x { opacity: 1; } } .ss-clip.thin .x { display: none; }
  .ss-clip.fit { border: 1px dashed #0f8; background: color-mix(in srgb, var(--c) 9%, #0d0d0f); cursor: pointer; touch-action: pan-x pan-y; } .ss-clip.fit canvas { opacity: .62; } .ss-clip.fit i { position: absolute; left: 4px; top: 50%; width: 18px; height: 18px; margin-top: -9px; border-radius: 9px; background: #0c2a1c; border: 1px solid #0f8; box-sizing: border-box; color: #0f8; font: 700 .8rem/16px system-ui, sans-serif; text-align: center; } .ss-clip.fit:hover, .ss-clip.fit:focus-visible { border-style: solid; } .ss-clip.fit:hover canvas, .ss-clip.fit:focus-visible canvas { opacity: 1; } .ss-clip.fit:hover i, .ss-clip.fit:focus-visible i { background: #0f8; color: #052; } .ss-clip.fit.thin i { left: 50%; margin-left: -9px; }
  .ss-clip.here, .ss-spot { border: 1px dashed #0f8; background: rgba(0,255,136,.1); color: #0f8; font-size: .68rem; font-weight: 700; display: flex; align-items: center; justify-content: center; white-space: nowrap; } .ss-clip.here { cursor: pointer; } .ss-clip.here:hover, .ss-clip.here:focus-visible { background: #0f8; color: #052; } .ss-spot { position: absolute; top: 3px; bottom: 3px; box-sizing: border-box; border-radius: 4px; overflow: hidden; border-color: var(--k, var(--c)); color: #ddd; background: color-mix(in srgb, var(--k, var(--c)) 14%, transparent); pointer-events: none; }
  .ss-best { position: absolute; top: 0; bottom: 0; border: 2px dashed #0f8; background: #0f82; color: #0f8; font-size: .66rem; padding: 2px 4px; pointer-events: none; box-sizing: border-box; overflow: hidden; }
  .ss-ruler { position: sticky; top: 0; z-index: 6; background: #18181b; } .ss-ruler .ss-lane { height: 24px; background: #18181b; cursor: pointer; font-size: .66rem; color: #a0a0a6; } .ss-ruler span { position: absolute; top: 5px; padding-left: 3px; } .ss-ruler .ss-h { z-index: 7; background: #18181b; color: #a0a0a6; font-size: .66rem; justify-content: flex-end; } .ss-head { position: absolute; top: 0; bottom: 0; left: 0; width: 2px; background: #fff; pointer-events: none; z-index: 3; will-change: transform; } .ss-empty { padding: 26px 16px; color: #a8a8ad; font-size: .84rem; }

  #srcCol { font-size: .8rem; } .ss-tabs { display: flex; gap: 4px; margin: 0 26px 8px 0; } .ss-tabs button { flex: 1; height: 32px; border: 0; border-bottom: 2px solid transparent; background: none; color: #a8a8ad; font: inherit; cursor: pointer; } .ss-tabs button[aria-selected="true"] { color: #fff; border-color: #0f8; font-weight: 600; }
  .ss-browse { width: 100%; margin-top: 6px; } .ss-find, .ss-link input { width: 100%; height: 34px; box-sizing: border-box; padding: 0 10px; background: #0d0d0f; color: #eee; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; font: inherit; } .ss-list { }
  .ss-lib { overflow-y: auto; max-height: calc(100dvh - var(--bar, 0px) - 150px); scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; user-select: none; -webkit-user-select: none; } .ss-lib details { border-bottom: 1px solid rgba(255,255,255,.07); } .ss-lib summary { padding: 9px 2px; color: #b8b8be; font-weight: 600; font-size: .76rem; cursor: pointer; } .ss-lib summary i { font-style: normal; color: #7c7c82; font-weight: 400; }
  .ss-src { display: flex; align-items: center; gap: 6px; padding: 5px 6px; border-radius: 6px; cursor: grab; touch-action: pan-y; content-visibility: auto; contain-intrinsic-size: auto 38px; } .ss-src:hover { background: #2a2a2f; } .ss-src.now .n { color: #0f8; } .ss-src .n { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; background: none; border: 0; padding: 0; color: #eee; font: inherit; text-align: left; cursor: inherit; } .ss-src small { display: block; color: #96969c; font-size: .68rem; overflow: hidden; text-overflow: ellipsis; } .ss-src .r { flex: none; text-align: right; font-size: .7rem; color: #bbb; font-variant-numeric: tabular-nums; } .ss-src .r b { display: block; color: #0f8; } .ss-src.rec { background: #12291e; margin-bottom: 3px; }
  .ss-src .tw, .ss-src .pl { flex: none; width: 20px; height: 26px; padding: 0; border: 0; background: none; color: #999; cursor: pointer; } .ss-src .tw:hover, .ss-src .pl:hover { color: #fff; } .ss-src.part { padding-left: 32px; font-size: .74rem; } .ss-lib p { margin: 4px 2px 8px; color: #96969c; font-size: .72rem; line-height: 1.4; } .ss-lib .f { display: flex; gap: 6px; align-items: center; font-size: .72rem; color: #bbb; } .ss-lib .f span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ss-lib .row { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 8px; } .ss-b { height: 30px; padding: 0 10px; } .ss-b.main { background: #0f8; border-color: #0f8; color: #052; font-weight: 700; } .ss-link { display: flex; gap: 6px; margin: 4px 0 8px; }
  .ss-dir { display: block; width: 100%; padding: 8px 6px; border: 0; background: none; color: #ddd; font: inherit; text-align: left; cursor: pointer; } .ss-dir:hover { background: #2a2a2f; } .ss-rx { padding: 9px 4px; border-bottom: 1px solid rgba(255,255,255,.08); } .ss-rx.on b { color: #0f8; } .ss-rx b { font-size: .84rem; } .ss-rx input { width: 100%; box-sizing: border-box; height: 30px; background: #0d0d0f; color: #eee; border: 1px solid #0f8; border-radius: 6px; padding: 0 8px; font: inherit; } .ss-lib[hidden], .ss-find[hidden] { display: none; }
  [data-queue].ss-over { outline: 2px dashed #0f8; outline-offset: -2px; }
  .ss-ghost { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; max-width: 280px; padding: 6px 11px; border-radius: 7px; background: #0f8; color: #052; font-weight: 700; font-size: .8rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; box-shadow: 0 6px 20px #000a; } body.ss-carry { cursor: grabbing; user-select: none; -webkit-user-select: none; }
  .ss-pop { position: fixed; z-index: 55; width: 236px; box-sizing: border-box; padding: 12px; border: 1px solid #444; border-radius: 10px; background: #1f1f23; box-shadow: 0 12px 34px #000c; font-size: .78rem; color: #ddd; } .ss-pop b { display: block; margin-bottom: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .ss-pop p { margin: 0 0 8px; color: #a8a8ad; line-height: 1.35; } .ss-pop label { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; } .ss-pop input { flex: 1; min-width: 0; } .ss-pop .ss-b { width: 100%; margin-top: 6px; }
  .ss-line { width: min(388px, calc(100vw - 16px)); } .ss-line .hd { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; } .ss-line .hd b { flex: 1; min-width: 0; margin: 0; } .ss-line .hd .ss-go { width: 34px; height: 30px; border-radius: 6px; } .ss-line .hd .ss-go.on { background: var(--c); color: #111; } .ss-line canvas { display: block; width: 100%; height: 108px; border-radius: 6px; background: #0b0b0d; cursor: ew-resize; touch-action: none; } .ss-line p.tip { margin: 5px 0 2px; font-size: .7rem; } .ss-line p.bad { color: #ff9d8a; }
  .ss-line .r { display: flex; align-items: center; gap: 6px; margin: 8px 0 0; } .ss-line .r > span { flex: none; width: 58px; color: #a8a8ad; } .ss-line .r output { flex: 1; text-align: center; font-variant-numeric: tabular-nums; } .ss-line .r output.on { color: #0f8; } .ss-line .r .ss-b { flex: none; width: 40px; margin: 0; padding: 0; font-size: 1rem; } .ss-line .r .vol { flex: none; width: 42px; text-align: right; } .ss-line .r .seg { flex: 1; display: flex; border: 1px solid rgba(255,255,255,.22); border-radius: 8px; overflow: hidden; } .ss-line .r .seg button { flex: 1; height: 30px; border: 0; background: #222226; color: #bbb; font: inherit; cursor: pointer; } .ss-line .r .seg button[aria-pressed="true"] { background: #0f8; color: #052; font-weight: 700; } .ss-line .r .seg button:disabled { opacity: .4; cursor: default; } .ss-line .end { display: flex; gap: 6px; margin-top: 10px; } .ss-line .end .ss-b { margin: 0; } .ss-line .end .ss-b[hidden] { display: none; }
  .ss-to { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 56; width: min(560px, calc(100vw - 24px)); box-sizing: border-box; padding: 12px; border: 1px solid #444; border-radius: 12px; background: #1f1f23; box-shadow: 0 12px 34px #000c; font-size: .8rem; } .ss-to div { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; } .ss-to .ss-b { border-color: var(--c, #555); }
  @media (max-width: 899px) { #app > #srcCol { flex: 1 1 100%; } .ss-by { left: ${NARROW + 8}px; max-width: 180px; } .ss-h { width: ${NARROW}px; gap: 4px; padding-right: 5px; } .ss-track .ss-h { flex-wrap: wrap; align-content: center; } .ss-track .ss-h .t { flex: 1 0 60px; } .ss-h .tw { height: 24px; } .ss-h .hand { position: static; order: 3; flex: 1; text-align: left; white-space: nowrap; overflow: hidden; } .ss-sub .ss-slot { margin-left: 14px; } .ss-sub .ss-h::before, .ss-sub .ss-h::after { left: 8px; } .ss-sub .ss-h::after { width: 8px; } .ss-sub .ss-slot .next1, .ss-h .hand .lg { display: none; } .ss-bar { margin-right: 26px; } .stem-grid > .stem-card { flex-basis: 158px; } .ss-scenes { flex-basis: 84px; } }
  @media (pointer: coarse) { .ss-br { height: 84px; } .ss-bl .bt .ss-b { height: 34px; } .ss-slot, .ss-scene { height: 40px; } .ss-sub .ss-lane { height: 46px; } .ss-ai, .ss-h .mute { height: 28px; padding: 0 10px; } .ss-go { width: 38px; } .ss-slot .m, .ss-slot .a { width: 32px; } .ss-src { min-height: 40px; } .ss-src .tw, .ss-src .pl { width: 30px; height: 36px; } }
  @media (max-width: 599px) { .quick-row.ss-quick button { flex-basis: 40%; } .ss-br, .ss-br:first-child { flex-direction: column; height: auto; } .ss-bl { width: auto; border-right: 0; padding: 5px 7px; } .ss-bw { flex: none; height: 52px; } .ss-scenes { position: static; } .ss-bar { gap: 6px; flex-wrap: nowrap; overflow-x: auto; margin-right: 0; padding-bottom: 4px; scrollbar-width: none; } .ss-bar::-webkit-scrollbar { display: none; } .ss-bar > * { flex: none; } .ss-h { width: ${SMALL}px; } .ss-by { left: ${SMALL + 6}px; } .ss-sub .ss-lane { height: 46px; } .ss-sub .ss-slot { height: 42px; } .ss-sub .ss-go { width: 28px; } .ss-sub .ss-slot .m, .ss-sub .ss-slot .dup, .ss-sub .ss-slot small:not(.bad) { display: none; } .ss-sub .ss-slot .b > span { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; font-size: .68rem; overflow-wrap: anywhere; } }
  `;
  const barName = (b) => (b < 0 ? '−' + -b : String(b + 1));      // before the first bar they are counted backwards: … −2, −1, 1, 2 …
  const barsOf = (runs) => { const l = runs.map(([a, n]) => `${barName(a)} to ${barName(a + n - 1)}`); return 'bars ' + (l.length > 3 ? l.slice(0, 3).join(', ') + ` and ${l.length - 3} more` : l.join(', ').replace(/, ([^,]*)$/, ' and $1')); };
  // Towards white: the shades of a stem's sources, each other than the one before it.
  const lighter = (hex, k) => { const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex); if (!m) return hex; const t = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1]; return '#' + [0, 2, 4].map((i) => { const v = parseInt(t.slice(i, i + 2), 16); return Math.round(v + (255 - v) * k).toString(16).padStart(2, '0'); }).join(''); }, SHADES = [0.5, 0.25, 0.72];
  const headWide = () => (window.innerWidth <= 599 ? SMALL : window.innerWidth <= 899 ? NARROW : HEAD);

  const LIVE_RATE = 20, ROLL = 240, isLive = (x) => x.kind !== 'song' && x.kind !== 'clip';      // levels a second; how many of them move by

  class SessionUI {
    constructor(page) {
      this.page = page; this.view = null; this.lib = {}; this.waves = new Map(); this.last = new Map(); this.sig = {}; this.mode = pref('view', 'session') === 'arrangement' ? 'arrangement' : 'session'; this.zoom = clamp(pref('zoom', 0), 0, ZOOM.length - 1); this.closed = new Set(pref('closed', [])); this.open = new Set(); this.tab = 'sources'; this.mus = null; this.carry = null;
      this.rows = new Map(); this.focus = {}; this.news = new Map(); this.fetching = new Set();
      const st = h('style', '', CSS); st.id = 'ssSessionCss'; document.head.append(st); this._bar(); this._scenes(); this._beatView(); this._arr(); this._browser(); this._drag(); this._show();
      addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { this._closePop(); this._closeTo(); }
        if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || (e.target.closest && e.target.closest('input, textarea, select, .ss-pop, .ss-to, #startOverlay')) || !page.panel.offsetParent) return; e.preventDefault(); this._mode(this.mode === 'session' ? 'arrangement' : 'session');
      });
      addEventListener('pointerdown', (e) => { if (this.pop && !this.pop.contains(e.target)) this._closePop(); if (this.to && !this.to.contains(e.target)) this._closeTo(); }, true);
      this.heard = {}; this.heardOf = null; this.was = null; setInterval(() => { if (!document.hidden) this._listen(); }, 1000 / LIVE_RATE);
      new ResizeObserver(() => { if (this.mode === 'arrangement') { this.sig.arr = ''; this._soon(); } else { this._align(); this._beatRun(); } }).observe(page.panel);
    }
    send(m) { this.page.send(m); }

    /* ---- the bar above both ---- */

    _bar() {
      const p = this.page, bar = h('div', 'ss-bar'), seg = h('div', 'seg'), q = h('select'), ql = h('label', '', 'Start on'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'View');
      this.modes = {}; for (const [m, t] of [['session', 'Session'], ['arrangement', 'Arrangement']]) seg.append(this.modes[m] = button('', t, () => this._mode(m), t + ' (Tab key)'));
      this.sepB = button('sep', 'Live sep', () => this.send({ sep: this.sepB.getAttribute('aria-checked') !== 'true' })); this.sepB.setAttribute('role', 'switch');
      for (const [v, t] of QUANT) q.append(new Option(t, String(v))); q.setAttribute('aria-label', 'When something started comes in'); q.addEventListener('change', () => this.send({ quant: Number(q.value) })); this.quant = q; ql.append(q);
      this.backB = button('back', 'Back to arrangement', () => this.send({ back: true }), 'Back to arrangement: what was started by hand ends, and every stem plays what lies in the arrangement'); this.undoB = button('', 'Undo', () => this.send({ undo: true }), 'Undo the last change of slots and arrangement');
      this.recB = button('rec', 'Write to arrangement', () => this.send({ record: this.recB.getAttribute('aria-checked') !== 'true' }), 'Write to arrangement: what you start by hand is written there as clips'); this.recB.setAttribute('role', 'switch');
      this.saveB = button('', 'Save remix', () => { this.send({ save: '' }); this._tab('saved'); if (p.showSources) p.showSources(); }, 'Save the slots, the arrangement and what you played as a remix');
      this.zoomBox = h('span', 'seg'); this.zoomBox.append(button('', '−', () => this._zoom(-1), 'Zoom out: more of the song'), h('span', 'z', 'Zoom'), button('', '+', () => this._zoom(1), 'Zoom in: bigger')); bar.append(seg, this.sepB, ql, this.backB, this.undoB, this.recB, this.saveB, this.zoomBox); if (p.add) { p.add.textContent = '+ Add stem'; const r = p.add.closest('.quick-row'); bar.append(p.add); if (r && !r.children.length) r.remove(); }
      const quick = [...p.panel.querySelectorAll(':scope > .quick-row')]; for (const r of quick.slice(1)) { quick[0].append(...r.children); r.remove(); } if (quick.length) quick[0].classList.add('ss-quick');      // in one line: the beat view wants the room
      this.say = h('p', 'ss-say'); this.say.setAttribute('aria-live', 'polite'); this.say.hidden = true; p.grid.before(bar, this.say);
    }
    _mode(m) { this.mode = m; keep('view', m); this._closePop(); this._show(); this.state(this.view); }
    _show() { const a = this.mode === 'arrangement'; for (const m in this.modes) this.modes[m].setAttribute('aria-pressed', String(m === this.mode)); this.page.grid.hidden = a; this.arr.hidden = !a; cls(this.page.panel, 'ss-wide', a); this.zoomBox.hidden = !a; this.beatEl.hidden = a; this.sig.arr = ''; this.sig.beat = ''; if (a) this._run(); }
    _zoom(d) { const box = this.arr, mid = (box.scrollLeft + (box.clientWidth - headWide()) / 2) / Math.max(1, this.wide || 1); this.zoom = clamp(this.zoom + d, 0, ZOOM.length - 1); keep('zoom', this.zoom); this.sig.arr = ''; this._paintArr(); box.scrollLeft = mid * this.wide - (box.clientWidth - headWide()) / 2; }

    state(v) {
      if (!v) return; this.view = v; if (this.lw) this.lw.playing(this.page.now().name); const s = this.modes.session.parentNode; void s;
      if (this.quant.value !== String(v.quant) && document.activeElement !== this.quant) this.quant.value = String(v.quant); this.backB.disabled = !v.over; this.undoB.disabled = !v.canUndo; this.recB.setAttribute('aria-checked', String(!!v.record)); this.saveB.disabled = !v.canSave;
      const sep = v.sep || {}, on = String(!!sep.on), tip = sep.busy ? 'Live sep is on: this song is being separated. ' : sep.on ? 'Live sep is on: a song that is not split is separated while it plays, and dropped on a stem only that stem of it is heard. ' : 'Live sep is off: of a song that is not split all of it is heard. '; this.sepB.hidden = !v.sep; if (this.sepB.getAttribute('aria-checked') !== on) this.sepB.setAttribute('aria-checked', on); cls(this.sepB, 'busy', !!sep.on && !!sep.busy); if (this.sepB.title !== tip) this.sepB.title = tip;
      const t = v.note || (v.replaying ? 'Preparing your remix. It starts by itself in a moment.' : sep.error || sep.say || v.why) || ''; set(this.say, t); this.say.hidden = !t; if (this.say.title !== t) this.say.title = t;
      const at = v.lib + '|' + (v.song ? v.song.name : ''); if (at !== this.libAt) { this.libAt = at; clearTimeout(this.libSoon); this.libSoon = setTimeout(() => this.page.library().then((l) => { this.lib = l || {}; this.sig.lib = ''; this._paintLib(); }, () => {}), 150); }
      for (const k of v.order) for (const x of v.stems[k].slots) if (x && x.wave) this.last.set(x.id, { wave: x.wave, first: x.first, len: x.len });
      // Something was dropped on a stem: that is what its row of the beat view is about, until that stem plays something else.
      const name = (v.song && v.song.name) || '', clips = new Set();
      for (const k of v.order) for (const x of v.stems[k].slots) if (x && x.kind === 'clip') { clips.add(x.id); if (this.clips && this.clipsOf === name && !this.clips.has(x.id)) this.focus[k] = x.id; }
      if (this.curs) for (const k of v.order) if (this.curs[k] !== v.stems[k].cur) delete this.focus[k];
      this.clips = clips; this.clipsOf = name; this.curs = Object.fromEntries(v.order.map((k) => [k, v.stems[k].cur]));
      this._lineState(); this._soon();
    }
    _soon() { if (this.due) return; this.due = true; requestAnimationFrame(() => { this.due = false; if (!this.view) return; if (this.mode === 'session') { this._paintSlots(); this._paintBeat(); } else { this._paintArr(); this._run(); } this._paintLib(); }); }
    refresh() { this.sig = {}; this._soon(); }

    /* ---- waveforms: a byte for every moment, how loud it is ---- */

    // id: a clip's; or { stem } of the song itself. null: not there yet, it is asked for.
    _wave(id, stem) {
      const key = stem ? 'song ' + id : id; if (!id) return null; let w = this.waves.get(key);
      const put = (x) => { const top = (a) => { let m = 20; for (const q of a) if (q > m) m = q; return m; }, all = {}; for (const k in x) all[k] = { a: x[k], top: top(x[k]) }; this.waves.set(key, all); this.sig.arr = ''; this.beatDirty = true; this._soon(); };      // top: of a silent one the little there is stays little
      // Of a song that is being separated more and more is known: what is there is shown until that has come.
      const v = this.view, news = !stem || !v ? undefined : id === v.wave ? v.sep && v.sep.news : v.fresh && v.fresh[id];
      if (w && news !== undefined && this.news.get(key) !== news && !this.fetching.has(key)) { this.news.set(key, news); this.fetching.add(key); this.page.stemWaves(id).then(put, () => {}).then(() => { this.fetching.delete(key); }); }
      if (w === undefined) {
        this.waves.set(key, null); this.news.set(key, news); while (this.waves.size > 90) this.waves.delete(this.waves.keys().next().value);
        (stem ? this.page.stemWaves(id) : this.page.wave(id).then((d) => { if (!d.length) throw new Error('not yet'); const n = Math.floor(d.length / 15), o = new Uint8Array(n); for (let i = 0; i < n; i++) { let m = 0; for (let j = 0; j < 15; j++) m = Math.max(m, d[i * 15 + j]); o[i] = m; } return { data: o }; }))
          .then(put, () => setTimeout(() => { if (this.waves.get(key) === null) this.waves.delete(key); this._soon(); }, 2500));
        return null;
      }
      if (w && stem === 'all' && !w.all) { const l = Object.values(w), a = new Uint8Array(Math.max(0, ...l.map((q) => q.a.length))); let top = 1; for (const q of l) for (let i = 0; i < q.a.length; i++) if (q.a[i] > a[i]) top = Math.max(top, a[i] = q.a[i]); w.all = { a, top }; }
      return w && (w[stem || 'data'] || null);
    }
    // What is seen of a stem of another song at a place of this one: { w, all, at(bar) -> the second of its song that is heard there }. It is drawn from how loud that stem is along
    // its own song, so it is right at once wherever it is put; where that is not known yet (w), how loud all of it is (all). q: a slot, a clip or a recommendation. null: not known.
    _seen(x, q) {
      const p = q.place; if (!p || !x.stems) return null;
      const bars = !p.P && this.view.beats && this.view.beats[x.set ? x.set.name : x.name]; if (!p.P && !(bars && bars.length > 1)) return null;      // followed: when each of its bars begins
      const w = this._wave(x.stems, x.part), all = this._wave(x.stems, 'all'); if (!w && !all) return null;
      const time = p.P ? (g) => p.edge + g * 4 * p.P : (g) => { const n = bars.length - 1, i = clamp(Math.floor(g), 0, n - 1); return bars[i] + (g - i) * (bars[i + 1] - bars[i]); };
      return { w, all, at: (b) => { const m = p.len ? p.first + (((b - p.first) % p.len) + p.len) % p.len : b; return time((m - p.move) * p.f) - p.ms / 1000; } };
    }
    // t0..t1 (s) of it on a canvas; clip waves are read at 30 values a second, too (150 x 3 / 15).  at(x): the second that is shown at x (0..1)
    _draw(cv, w, colour, at, under) {
      const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height); if (w || under) this._strip(g, cv.width, 0, cv.height, w, colour, at, under);
    }
    // under: drawn faintly where nothing is known of w.
    _strip(g, W, y, H, w, colour, at, under) {
      const top = (l, a, b) => { let v = 0; for (let i = a; i < b && i < l.a.length; i++) if (l.a[i] > v) v = l.a[i]; return v; }, bar = (x, v, l) => { const s = v * H * 0.94 / l.top; if (s > 0.4) g.fillRect(x, y + (H - s) / 2, 1, s); };
      for (let x = 0; x < W; x++) {
        const a = at(x / W), b = at((x + 1) / W); if (a === null) continue; const i = Math.max(0, Math.floor(a * 30)), e = b === null || b < a ? i + 1 : Math.max(i + 1, Math.ceil(b * 30)), v = w ? top(w, i, e) : 0;
        if (v) { g.fillStyle = colour; bar(x, v, w); } else if (under) { g.fillStyle = 'rgba(255,255,255,.2)'; bar(x, top(under, i, e), under); }
      }
    }
    _time(bar) { const b = this.view.beat, a = b.at; if (a) { const n = a.length - 1, i = clamp(Math.floor(bar), 0, n - 1); return bar < 0 ? a[0] + bar * 4 * b.P : bar >= n ? a[n] + (bar - n) * 4 * b.P : a[i] + (bar - i) * (a[i + 1] - a[i]); } return b.edge + bar * 4 * b.P; }
    _low() { return Math.min(0, Math.ceil(this._barAt(0) - 0.02)); }      // the first whole bar of the song's file
    _barAt(t) { const b = this.view.beat, a = b.at; if (a) { const n = a.length - 1; if (t < a[0]) return (t - a[0]) / (4 * b.P); if (t >= a[n]) return n; let i = 0; while (i < n - 1 && a[i + 1] <= t) i++; return i + (t - a[i]) / (a[i + 1] - a[i]); } return (t - b.edge) / (4 * b.P); }

    /* ---- the slots in the cards ---- */

    _goText(b, on, name) { const t = on ? '■' : '▶', l = (on ? 'Stop ' : 'Start ') + name; if (b.textContent !== t) b.textContent = t; if (b.title !== l) { b.title = l; b.setAttribute('aria-label', l); } }
    _titleOf(s, x, few) { const t = few ? brief(x) : x.title; return x.kind === 'song' ? t || 'The song' : x.kind === 'clip' && x.part === 'all' ? t + ' (all of it)' : x.kind === 'clip' && x.part !== s ? `${t} (${x.part})` : t; }
    _srcOf(x) { return Object.assign({ kind: x.kind, title: x.title }, x.part ? { part: x.part } : {}, x.set); }
    // The AI of a stem: whether something is looked for that goes with it. The same button on its card and in the arrangement.
    _ai(s) { const b = button('ss-ai', 'AI', () => this.send({ ai: { stem: s, on: b.getAttribute('aria-checked') !== 'true' } })); b.setAttribute('role', 'switch'); return b; }
    _aiSet(b, s, t) {
      const v = String(!!t.ai), n = this.page.title(s), say = !t.ai ? `AI is off: nothing is looked for on ${n}. Click: on` : t.pick || t.seeks || !this.view.song ? `AI is on: it looks for what goes with ${n} and recommends it. Click: off` : `AI is on, but found nothing that goes with ${n} here. Click: off`;
      if (b.getAttribute('aria-checked') !== v) b.setAttribute('aria-checked', v); if (b.title !== say) { b.title = say; b.setAttribute('aria-label', 'AI recommendations for ' + n); }
    }
    // What stands where a recommendation would be: that it is looked for, or that there is none and why. With the AI on it is never just empty.
    _none(t) {
      const v = this.view; if (!t.ai || t.pick || !v.song) return ''; if (t.seeks) return 'AI is looking for something that fits…';
      return `${v.state === 'wait' ? 'AI is waiting' : 'Nothing to recommend'}\n${v.why || 'No song fits well here.'}`;
    }
    _noneIn(r, b, say) { const [a, why] = say.split('\n'); b.append(h('span', '', a)); if (why) { b.append(h('small', '', why.split(/, so |[.:](?: |$)/)[0].replace(/^This song/, 'Song'))); b.title = why; } r.append(b); }
    // A recommendation, as a slot: started, added, or another one instead.
    _pickSlot(s, p, bar) {
      const r = h('div', 'ss-slot pick'), b = h('div', 'b'), sm = h('small'), of = p.part === s ? '' : ` (${this.page.title(p.part)})`, name = p.title + of; const bars = p.place && p.runs.length ? barsOf(p.runs) : ''; sm.append(h('b', '', 'AI ' + Math.round(p.score * 100) + '% '), h('span', 'why', p.why)); if (bars) sm.append(h('span', 'at', `from bar ${p.from + 1}`)); b.append(h('span', '', short(p.title) + of), sm); b.title = `${name}: ${p.why}${bars ? '\nGoes best at ' + bars : ''}`; r._src = { kind: 'clip', name: p.name, title: p.title, part: p.part };
      r.append(button('ss-go', '▶', () => this.send({ pick: { stem: s, how: 'start' } }), `Take ${p.title} and start it`), b, button(bar === undefined ? 'a' : 'a dup', '+', () => this.send({ pick: Object.assign({ stem: s, how: 'add' }, bar === undefined || bar === null ? {} : { bar: bars ? 'all' : bar }) }), bar === undefined ? 'Add it to this slot' : bar === null ? 'Add it as a source' : bars ? `Put it into the arrangement where it goes best: ${bars}` : `Put it into the arrangement at bar ${bar + 1}`)); if (p.more) r.append(button('a next1', '›', () => this.send({ pick: { stem: s, how: 'next' } }), 'Recommend another one')); return r;
    }
    _paintSlots() {
      const v = this.view;
      for (const s of v.order) {
        const card = this.page.card(s), box = card && card.querySelector('.ss-slots'), t = v.stems[s]; if (!box) continue; box.style.setProperty('--c', this.page.colour(s));
        const none = this._none(t), sig = JSON.stringify([t.slots.map((x) => x && [x.id, x.title, x.part, x.busy, x.say, x.error, x.why]), t.pick, none, v.rows]); let ai = card.querySelector('.ss-ai'); if (!ai) { const hd = card.querySelector('.card-head'); if (hd) hd.append(ai = this._ai(s)); } if (ai) this._aiSet(ai, s, t);
        if (sig !== this.sig['c' + s] && !(this.carry && this.carry.from === 'slot')) {
          this.sig['c' + s] = sig; box.textContent = ''; let pick = t.pick || none;
          for (let i = 0; i < v.rows; i++) {
            const x = t.slots[i], r = h('div', 'ss-slot'), b = h('div', 'b'); r.dataset.s = s; r.dataset.i = i;
            if (x) {
              r.classList.add('full'); r.dataset.id = x.id; const name = this._titleOf(s, x), go = button('ss-go', '▶', () => this.send({ press: { stem: s, id: x.id } })); go.dataset.name = `${name} on ${this.page.title(s)}`;
              b.append(h('span', '', this._titleOf(s, x, true))); const say = x.error || x.say || (x.busy ? 'Getting it ready' : ''); if (say) b.append(h('small', x.error ? 'bad' : '', say)); b.title = [name, say, x.why].filter(Boolean).join('\n'); r.append(go, b);
              if (x.kind !== 'song') { const m = button('m', '⋯', () => this._pop(m, s, x.id), `${name}: ${x.kind === 'clip' ? 'line it up' : 'settings'}, volume, take it out`); r.append(m); r._src = this._srcOf(x); r._from = { stem: s, id: x.id }; }
              if (x.kind === 'clip') b.addEventListener('click', () => { this.focus[s] = x.id; this._soon(); });      // shown in the beat view
            } else if (pick) {
              if (t.pick) { const q = this._pickSlot(s, pick); q.dataset.s = s; q.dataset.i = i; box.append(q); pick = null; continue; }
              r.classList.add('none'); this._noneIn(r, b, pick); pick = null;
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
      const was = this.pop && this.pop.dataset.id === id; this._closePop(); if (was) return; const x = this.view.stems[s].slots.find((q) => q && q.id === id); if (!x) return; if (x.kind === 'clip') return this._lineUp(at, s, x); const p = this.pop = h('div', 'ss-pop'); p.dataset.id = id; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', x.title);
      const l = h('label', '', 'Volume'), r = h('input'), o = h('output', '', Math.round(x.gain * 100) + '%'); r.type = 'range'; r.min = 0; r.max = 1.5; r.step = 0.05; r.value = x.gain; r.addEventListener('input', () => { set(o, Math.round(r.value * 100) + '%'); this.send({ gain: { stem: s, id, gain: Number(r.value) } }); }); l.append(r, o); p.append(h('b', '', this._titleOf(s, x))); const why = x.error || x.why || x.say; if (why) p.append(h('p', '', why)); p.append(l);
      p.append(button('ss-b', { live: 'Live separate settings…', inst: 'Instrument settings…', dev: 'Channels and level…', link: 'Link settings…' }[x.kind], () => { this._closePop(); this.page.settings(s, x); }));
      p.append(button('ss-b', 'Take it out', () => { this._closePop(); this.send({ out: { stem: s, id } }); })); this._popAt(p, at); r.focus({ preventScroll: true });
    }
    _popAt(p, at) { document.body.append(p); const b = at.getBoundingClientRect(); p.style.left = clamp(b.right - p.offsetWidth, 8, Math.max(8, innerWidth - p.offsetWidth - 8)) + 'px'; p.style.top = (b.bottom + p.offsetHeight + 8 > innerHeight ? Math.max(8, Math.min(b.top - p.offsetHeight - 4, innerHeight - p.offsetHeight - 8)) : b.bottom + 4) + 'px'; }
    _closePop() { if (this.pop) { this.pop.remove(); this.pop = null; this.line = null; } }

    /* A stem of another song: how it lies along this one, bar by bar, and what can be changed there. The AI has placed it; whatever is changed is seen at once, and
       heard once it is made. */
    _lineUp(at, s, x) {
      const id = x.id, p = this.pop = h('div', 'ss-pop ss-line'), L = this.line = { s, id, p, x, drag: 0, own: {}, off: [] }, title = this._titleOf(s, x), fix = (o) => this.send({ fix: Object.assign({ stem: s, id }, o) }); p.dataset.id = id; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Line up ' + title); p.style.setProperty('--c', this.page.colour(s));
      const row = (name, ...e) => { const r = h('div', 'r'); r.append(h('span', '', name), ...e); p.append(r); }, b = (t, say, f) => { const q = button('ss-b', t, f, say); L.off.push(q); return q; }, by = (k, d, most) => () => { const v = L.own[k] = clamp((L.own[k] ?? this._lineNow(k)) + d, -most, most); L.pressed = Date.now(); fix({ [k]: v }); this._lineState(); };
      const hd = h('div', 'hd'); L.go = button('ss-go', '▶', () => this.send({ press: { stem: s, id } })); L.go.dataset.name = title; hd.append(L.go, h('b', '', title)); L.why = h('p'); L.cv = h('canvas'); L.tip = h('p', 'tip'); p.append(hd, L.why, L.cv, L.tip);
      L.pos = h('output'); row('Position', b('«', 'A bar earlier', () => fix({ beats: -4 })), b('‹', 'A beat earlier', () => fix({ beats: -1 })), L.pos, b('›', 'A beat later', () => fix({ beats: 1 })), b('»', 'A bar later', () => fix({ beats: 4 })));
      L.fine = h('output'); row('Fine', b('−', 'A little earlier: 10 ms', by('ms', -10, 200)), L.fine, b('+', 'A little later: 10 ms', by('ms', 10, 200)));
      if (x.part !== 'drums') { L.key = h('output'); row('Key', b('−', 'A semitone lower', by('tune', -1, 6)), L.key, b('+', 'A semitone higher', by('tune', 1, 6))); }
      const seg = h('div', 'seg'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Tempo'); L.speed = [[0.5, 'Half', 'Half as fast'], [1, 'Like the song', 'At the tempo of the song'], [2, 'Double', 'Twice as fast']].map(([v, t, say]) => { const q = button('', t, () => fix({ speed: v }), say); q._v = v; L.off.push(q); seg.append(q); return q; }); row('Tempo', seg);
      const r = h('input'), o = h('output', 'vol', Math.round(x.gain * 100) + '%'); r.type = 'range'; r.min = 0; r.max = 1.5; r.step = 0.05; r.value = x.gain; r.setAttribute('aria-label', 'Volume'); r.addEventListener('input', () => { set(o, Math.round(r.value * 100) + '%'); this.send({ gain: { stem: s, id, gain: Number(r.value) } }); }); row('Volume', r, o);
      const end = h('div', 'end'); L.ai = button('ss-b', 'Let the AI place it again', () => { L.own = {}; fix({ ai: true }); }); end.append(L.ai, button('ss-b', 'Take it out', () => { this._closePop(); this.send({ out: { stem: s, id } }); })); p.append(end);
      // The lower one is taken along: by beats, with Shift by a few milliseconds.
      const cv = L.cv; let d = null; cv.tabIndex = 0; cv.setAttribute('role', 'slider'); cv.setAttribute('aria-label', 'Where it lies: arrow keys move it by a beat, with Shift by 10 milliseconds');
      cv.addEventListener('pointerdown', (e) => { if (e.button || !L.place) return; cv.setPointerCapture(e.pointerId); d = { id: e.pointerId, x: e.clientX, fine: e.shiftKey }; L.held = true; });
      cv.addEventListener('pointermove', (e) => { if (d && d.id === e.pointerId) L.drag = (e.clientX - d.x) / cv.clientWidth * WIDE * (d.fine ? 0.1 : 1); });
      for (const t of ['pointerup', 'pointercancel']) cv.addEventListener(t, (e) => {
        if (!d || d.id !== e.pointerId) return; const f = d.fine; d = null; L.held = false; const n = Math.round(L.drag * 4), ms = Math.round(L.drag * 4 * this.view.beat.P * 200) * 5; L.drag = 0; if (t !== 'pointerup') return;
        if (f) { if (ms) { L.own.ms = clamp((L.own.ms ?? this._lineNow('ms')) + ms, -200, 200); L.pressed = Date.now(); fix({ ms: L.own.ms }); } } else if (n) { L.drag = n / 4; L.from = L.place.move; clearTimeout(L.wait); L.wait = setTimeout(() => { L.drag = 0; L.from = undefined; }, 1500); fix({ beats: n }); }
      });
      cv.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!k || !L.place) return; e.preventDefault(); e.stopPropagation(); if (e.shiftKey) by('ms', 10 * k, 200)(); else fix({ beats: k }); });
      this._lineState(); this._popAt(p, at); cv.focus({ preventScroll: true }); const step = () => { if (this.line !== L) return; if (!document.hidden) this._lineDraw(L); requestAnimationFrame(step); }; step();
    }
    _lineNow(k) { const L = this.line, p = L && L.place; return (p && p[k]) || 0; }
    // Of which place this is about: the one that is heard, or that comes next: of a clip in the arrangement, or as it was started by hand.
    _lineAt(L) {
      const v = this.view, t = v.stems[L.s], n = this.page.now(), on = !!v.song && v.song.name === n.name, bar = on && v.beat ? this._barAt(n.position - (v.piece ? v.offset : 0)) : 0, l = t.hand === L.id ? [] : t.clips.filter((c) => c.src === L.id), c = l.find((q) => bar < q.from + q.bars) || l[0] || null;
      return { bar, heard: on && t.cur === L.id, clip: c, q: c && c.place ? c : L.x };
    }
    _lineState() {
      const L = this.line, v = this.view; if (!L) return; const x = v.stems[L.s] && v.stems[L.s].slots.find((q) => q && q.id === L.id); if (!x) return this._closePop(); L.x = x; const t = v.stems[L.s], p = L.place = v.beat ? this._lineAt(L).q.place : null, f = x.fix || {}, on = t.cur === L.id;
      if (Date.now() - (L.pressed || 0) > 900) L.own = {}; if (p && L.from !== undefined && p.move !== L.from) { L.drag = 0; L.from = undefined; clearTimeout(L.wait); }
      cls(L.go, 'on', on); cls(L.go, 'next', t.next === L.id); this._goText(L.go, on, L.go.dataset.name); const say = x.error || x.say || (x.busy ? (on ? 'Getting it ready. What plays goes on until then.' : 'Getting it ready') : x.why) || ''; set(L.why, say); L.why.hidden = !say; cls(L.why, 'bad', !!x.error);
      for (const b of L.off) if (b.disabled !== !p) b.disabled = !p; const ms = L.own.ms ?? (p ? p.ms : 0), tune = L.own.tune ?? (p ? p.tune || 0 : 0), n = f.by || 0, sign = (q) => (q > 0 ? '+' : q < 0 ? '−' : '') + Math.abs(q);
      set(L.pos, !p ? '' : n ? `${sign(n)} beat${Math.abs(n) === 1 ? '' : 's'}` : 'as the AI placed it'); cls(L.pos, 'on', !!n); set(L.fine, p ? sign(ms) + ' ms' : ''); cls(L.fine, 'on', !!ms); if (L.key) { set(L.key, !p ? '' : tune ? `${sign(tune)} semitone${Math.abs(tune) === 1 ? '' : 's'}` : 'its own key'); cls(L.key, 'on', f.tune !== undefined); }
      for (const b of L.speed) b.setAttribute('aria-pressed', String(!!p && b._v === (f.speed || 1))); L.ai.hidden = !x.fix && !(p && p.mine); L.cv.setAttribute('aria-valuenow', String(n)); L.cv.setAttribute('aria-valuetext', L.pos.textContent);
      set(L.tip, p ? 'Above: the song. Below: this stem. Drag the lower one to move it by beats.' : v.song ? 'Where it goes is looked for once it is started or lies in the arrangement.' : 'Play a song first.');
    }
    // Four bars: the song above, its drums brighter, and this stem below, with a line for every beat and one where the song is.
    _lineDraw(L) {
      const v = this.view, cv = L.cv, k = Math.min(2, window.devicePixelRatio || 1), W = Math.round(cv.clientWidth * k), H = Math.round(cv.clientHeight * k); if (!W || !H) return; if (cv.width !== W) cv.width = W; if (cv.height !== H) cv.height = H; const g = cv.getContext('2d'); g.clearRect(0, 0, W, H); if (!v.beat) return;
      const { bar, heard, clip, q } = this._lineAt(L), p = q.place; if (!L.held || L.view === undefined) L.view = heard ? bar - WIDE / 2 : clip ? clip.from - 0.25 : p && p.first !== null ? p.first - 0.25 : bar - WIDE / 2; const from = L.view, X = (b) => (b - from) / WIDE * W, mid = Math.round(H / 2), top = Math.round(13 * k), drums = this._wave(v.wave, 'drums'), song = drums && drums.top > 12 ? drums : this._wave(v.wave, L.s), at = (z) => from + z * WIDE;
      g.font = `${Math.round(10 * k)}px system-ui, sans-serif`; g.textBaseline = 'top'; for (let b = Math.ceil(from * 4) / 4; b < from + WIDE; b += 0.25) { const one = Number.isInteger(b); g.fillStyle = one ? 'rgba(255,255,255,.4)' : 'rgba(255,255,255,.13)'; g.fillRect(Math.round(X(b)), one ? 0 : top, Math.max(1, Math.round(k)), H); if (one && b >= this._low() && b < v.beat.bars) { g.fillStyle = '#a0a0a6'; g.fillText(barName(b), Math.round(X(b)) + 4 * k, 1); } }
      for (const [x, c] of [[this._wave(v.wave, 'all'), '#4a4a53'], [song, '#c8c8ce']]) if (x) this._strip(g, W, top, mid - top - 2, x, c, (z) => { const t = this._time(at(z)); return t < 0 ? null : t; });
      const d = this._seen(L.x, q), o = d ? null : q.wave ? q : this.last.get(L.id), w = d ? d.w : o && this._wave(o.wave), c = this.page.colour(L.s); g.fillStyle = 'rgba(255,255,255,.16)'; g.fillRect(0, mid, W, 1);
      if (w || (d && d.all)) this._strip(g, W, mid + 2, H - mid - 3, w, c, (z) => { const b = at(z) - L.drag; return d ? d.at(b) : this._time(o.first + (((b - o.first) % (o.len || 16)) + (o.len || 16)) % (o.len || 16)); }, d && d.all);
      if (bar >= from && bar <= from + WIDE) { g.fillStyle = '#fff'; g.fillRect(Math.round(X(bar)) - 1, 0, Math.max(2, Math.round(1.5 * k)), H); }
    }

    /* ---- the beat view: the song and every stem that plays another one, in time with it, a line at the moment that is heard ---- */

    _beatView() { const e = this.beatEl = h('div', 'ss-beat'); e.setAttribute('role', 'group'); e.setAttribute('aria-label', 'Waveforms in time with the song'); this.page.panel.append(e); }
    // Which: what a stem plays or gets next, or what was just dropped on it or clicked.
    _beatList(v) {
      const out = [];
      for (const s of v.order) { const t = v.stems[s], by = (id) => id && t.slots.find((x) => x && x.id === id && x.kind === 'clip'), x = by(this.focus[s]) || by(t.cur) || by(t.next); if (x) out.push([s, x.id]); }
      return out;
    }
    _paintBeat() {
      const v = this.view; if (!v || this.mode !== 'session') return;
      const list = v.song && v.beat && v.length ? this._beatList(v) : [], say = !v.song ? 'Play a song: what you drop on a stem is shown here in time with it.' : !v.beat ? v.why || 'Looking at this song…' : 'Drop a song on a stem: its waveform shows here, in time with the song. Drag it to move it. Click a slot to see it here.';
      const sig = JSON.stringify([list, list.length ? '' : say]);
      if (sig !== this.sig.beat) {
        this.sig.beat = sig; const had = this.rows; this.rows = new Map(); this.beatEl.textContent = '';
        if (!list.length) this.beatEl.append(h('p', '', say)); else for (const [s, id] of [['', ''], ...list]) { const key = s + ' ' + id, r = had.get(key) || this._beatRow(s, id); this.rows.set(key, r); this.beatEl.append(r.el); }
      }
      for (const r of this.rows.values()) this._beatText(r);
      this.beatDirty = true; this._beatRun();
    }
    _beatRow(s, id) {
      const el = h('div', 'ss-br'), bl = h('div', 'ss-bl'), n = h('div', 'n'), bw = h('div', 'ss-bw'), r = { s, id, el, bw, cv: h('canvas'), now: h('i'), drag: 0, from: null, w: 0, dx: null };
      el.dataset.s = s || 'song';
      r.name = h('b', '', s ? this.page.title(s) : 'Song'); r.title = h('span'); n.append(r.name, r.title); bl.append(n); bw.append(r.cv, r.now); el.append(bl, bw);
      if (!s) return r;
      el.style.setProperty('--c', this.page.colour(s)); r.info = h('small'); const bt = h('div', 'bt'), fix = (o) => this.send({ fix: Object.assign({ stem: s, id }, o) }), b = (t, say, f) => { const q = button('ss-b', t, f, say); bt.append(q); return q; };
      r.go = b('▶', 'Start it', () => this.send({ press: { stem: s, id } }));
      r.move = [b('«', 'A bar earlier', () => fix({ beats: -4 })), b('‹', 'A beat earlier', () => fix({ beats: -1 })), b('›', 'A beat later', () => fix({ beats: 1 })), b('»', 'A bar later', () => fix({ beats: 4 }))];
      const more = b('⋯', 'More: fine, key, tempo, volume, take it out', () => this._pop(more, s, id)); bl.append(r.info, bt);
      // Taken along by beats, with Shift by a few milliseconds.
      let d = null; r.cv.tabIndex = 0; r.cv.setAttribute('role', 'slider'); r.cv.setAttribute('aria-label', `Where ${this.page.title(s)} lies: arrow keys move it by a beat, with Shift by 10 milliseconds`);
      const ms = (k) => { r.ownMs = clamp((Date.now() - (r.pressed || 0) < 900 ? r.ownMs : (r.place && r.place.ms) || 0) + k, -200, 200); r.pressed = Date.now(); fix({ ms: r.ownMs }); };
      r.cv.addEventListener('pointerdown', (e) => { if (e.button || !r.place) return; r.cv.setPointerCapture(e.pointerId); d = { id: e.pointerId, x: e.clientX, fine: e.shiftKey }; });
      r.cv.addEventListener('pointermove', (e) => { if (!d || d.id !== e.pointerId) return; r.drag = (e.clientX - d.x) / r.bw.clientWidth * 8 * (d.fine ? 0.1 : 1); r.held = true; r.dirty = true; });
      for (const t of ['pointerup', 'pointercancel']) r.cv.addEventListener(t, (e) => {
        if (!d || d.id !== e.pointerId) return; const fine = d.fine; d = null; r.held = false; const beats = Math.round(r.drag * 4), by = this.view.beat ? Math.round(r.drag * 4 * this.view.beat.P * 200) * 5 : 0; r.drag = 0; r.dirty = true; if (t !== 'pointerup' || !r.place) return;
        if (fine) { if (by) ms(by); } else if (beats) { r.drag = beats / 4; r.was = r.place.move; clearTimeout(r.wait); r.wait = setTimeout(() => { r.drag = 0; r.was = undefined; r.dirty = true; }, 1500); fix({ beats }); }      // drawn there until the view says so
      });
      r.cv.addEventListener('keydown', (e) => { const k = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!k || !r.place) return; e.preventDefault(); e.stopPropagation(); if (e.shiftKey) ms(10 * k); else fix({ beats: k }); });
      return r;
    }
    _beatText(r) {
      const v = this.view; if (!r.s) { set(r.title, v.song ? short(v.song.title) : ''); return; }
      const t = v.stems[r.s], x = t && t.slots.find((q) => q && q.id === r.id); if (!x) return; r.x = x;
      const p = v.beat ? this._lineAt({ s: r.s, id: r.id, x }).q.place : null; r.place = p; if (r.was !== undefined && p && p.move !== r.was) { r.drag = 0; r.was = undefined; clearTimeout(r.wait); }
      const on = t.cur === r.id, f = x.fix || {}, n = f.by || 0, sign = (q) => (q > 0 ? '+' : '−') + Math.abs(q), title = this._titleOf(r.s, x, true); set(r.title, title); r.title.title = x.title;
      const tempo = !p ? '' : p.P ? `${Math.round(60 / p.P)} → ${Math.round(60 * p.f / v.beat.P)} BPM` : 'matched bar by bar';
      const say = x.error || (x.busy ? (on ? 'getting it ready, what plays goes on' : 'getting it ready') : '') || x.say || (!p ? 'press ▶ and it is lined up' : [tempo, n ? `${sign(n)} beat${Math.abs(n) === 1 ? '' : 's'}` : '', p.ms ? `${sign(p.ms)} ms` : '', f.tune !== undefined && p.tune ? `key ${sign(p.tune)}` : '', on ? '' : t.next === r.id ? 'next' : 'not playing'].filter(Boolean).join(' · '));
      set(r.info, say); r.info.title = [say, x.why].filter(Boolean).join('\n'); cls(r.info, 'bad', !!x.error);
      cls(r.go, 'on', on); cls(r.go, 'next', t.next === r.id); this._goText(r.go, on, `${title} on ${this.page.title(r.s)}`); for (const b of r.move) if (b.disabled !== !p) b.disabled = !p; cls(r.el, 'moves', !!p);
      r.cv.setAttribute('aria-valuetext', say);
    }
    _beatRun() {
      if (this.beating) return; this.beating = true; const step = () => { if (this.mode !== 'session' || !this.beatEl.offsetParent) { this.beating = false; return; } requestAnimationFrame(step); if (!document.hidden) this._beatStep(); }; requestAnimationFrame(step);
    }
    // Eight bars, the moment that is heard a quarter of the way in: drawn twice as wide and slid along, until it has to be drawn anew.
    _beatStep() {
      const v = this.view; if (!v || !v.beat || !this.rows.size) return; const n = this.page.now(), mine = v.song && v.song.name === n.name, bar = mine ? this._barAt(n.position - (v.piece ? v.offset : 0)) : 0, left = bar - 2, dirty = this.beatDirty; this.beatDirty = false;
      for (const r of this.rows.values()) {
        const W = r.bw.clientWidth, H = r.bw.clientHeight; if (!W || !H) continue; const flat = !!r.s && !r.place;
        if (dirty || r.dirty || r.w !== W || r.flat !== flat || (!flat && !(left - r.from >= 0 && left - r.from <= 8))) { r.w = W; r.flat = flat; r.dirty = false; r.from = Math.floor(left) - 1; this._beatDraw(r, W, H); r.dx = null; }
        const dx = flat ? 0 : -Math.round((left - r.from) * W / 8 * 2) / 2; if (dx !== r.dx) { r.dx = dx; r.cv.style.transform = `translateX(${dx}px)`; } if (r.now.hidden !== flat) r.now.hidden = flat;
      }
    }
    _beatDraw(r, W, H) {
      const v = this.view, k = Math.min(2, window.devicePixelRatio || 1), wide = r.flat ? W : 2 * W, cw = Math.round(wide * k), ch = Math.round(H * k), cv = r.cv; if (cv.width !== cw) cv.width = cw; if (cv.height !== ch) cv.height = ch; cv.style.width = wide + 'px'; const g = cv.getContext('2d'); g.clearRect(0, 0, cw, ch);
      const x = r.x, c = r.s ? this.page.colour(r.s) : '#c8c8ce';
      if (r.flat) {      // not lined up yet: all of the stem, along its own song
        const w = x && x.stems ? this._wave(x.stems, x.part) : null, all = x && x.stems ? this._wave(x.stems, 'all') : null, secs = Math.max(w ? w.a.length : 0, all ? all.a.length : 0) / 30; if (secs) this._strip(g, cw, 2, ch - 4, w, c, (z) => z * secs, all); return;
      }
      const from = r.from, X = (b) => (b - from) / 16 * cw, at = (z) => from + z * 16, bars = v.beat.bars, low = this._low();
      g.font = `${Math.round(10 * k)}px system-ui, sans-serif`; g.textBaseline = 'top';
      for (let b = from; b < from + 16; b += 0.25) { const one = Number.isInteger(b); g.fillStyle = one ? 'rgba(255,255,255,.34)' : 'rgba(255,255,255,.1)'; g.fillRect(Math.round(X(b)), 0, Math.max(1, Math.round(k)), ch); if (one && !r.s && b >= low && b < bars) { g.fillStyle = '#a0a0a6'; g.fillText(barName(b), Math.round(X(b)) + 4 * k, 2 * k); } }
      const song = (z) => { const t = this._time(at(z)); return t < 0 ? null : t; };
      if (!r.s) { const drums = this._wave(v.wave, 'drums'); for (const [w, col] of [[this._wave(v.wave, 'all'), '#4a4a53'], [drums && drums.top > 20 ? drums : null, '#c8c8ce']]) if (w) this._strip(g, cw, 2, ch - 4, w, col, song); return; }
      const q = x && r.place ? { place: r.place } : null, d = q ? this._seen(x, q) : null, o = d ? null : x && x.wave ? x : this.last.get(r.id), w = d ? d.w : o && this._wave(o.wave);
      if (w || (d && d.all)) this._strip(g, cw, 3, ch - 6, w, c, (z) => { const b = at(z) - r.drag; return d ? d.at(b) : this._time(o.first + (((b - o.first) % (o.len || 16)) + (o.len || 16)) % (o.len || 16)); }, d && d.all);
    }

    /* ---- the arrangement ---- */

    _arr() {
      const a = this.arr = h('div', 'ss-arr'); a.setAttribute('role', 'region'); a.setAttribute('aria-label', 'Arrangement'); a.tabIndex = -1; this.inner = h('div', 'ss-in'); this.head = h('div', 'ss-head'); this.spot = h('div', 'ss-spot', '+ 16 bars'); a.addEventListener('pointermove', (e) => { this.mouse = e.pointerType === 'mouse' ? { x: e.clientX, y: e.clientY } : null; this._spotAt(e); }); a.addEventListener('pointerleave', () => { this.mouse = null; this.spot.remove(); }); a.append(this.inner); this.page.grid.after(a); for (const t of ['wheel', 'pointerdown', 'touchstart']) a.addEventListener(t, () => { this.touched = Date.now(); }, { passive: true });
      // Clips are moved, and their ends are drawn.
      let d = null; a.addEventListener('pointerdown', (e) => { const c = !e.button && e.target.closest('.ss-clip[data-clip]'); if (!c || e.target.closest('button') || this.carry) return; const k = this.view.stems[c.dataset.s].clips.find((q) => q.id === c.dataset.clip); if (!k) return; e.stopPropagation(); d = { c, id: e.pointerId, x: e.clientX, y: e.clientY, over: null, how: e.target.classList.contains('l') ? 'l' : e.target.classList.contains('r') ? 'r' : 'm', from: k.from, bars: k.bars, k, moved: false }; c.setPointerCapture(e.pointerId); });
      const per = () => this.wide / Math.max(0.001, this.view.length) * 4 * this.view.beat.P;
      const away = (e) => { const x = this.view.stems[d.c.dataset.s].slots.find((q) => q && q.id === d.k.src), l = d.how === 'm' && x && x.kind === 'clip' && document.elementsFromPoint(e.clientX, e.clientY).map((q) => q.closest('.ss-lane[data-lane], .ss-h[data-head]')).find(Boolean), s = l && (l.dataset.lane || l.dataset.head); return s && s !== d.c.dataset.s ? { l, s, x } : null; };
      const over = (o) => { if (d.over && (!o || d.over.l !== o.l)) d.over.l.classList.remove('ss-over'); if (o) o.l.classList.add('ss-over'); d.over = o; if (!o) { if (d.ghost) { d.ghost.remove(); d.ghost = null; } } else if (!d.ghost) document.body.append(d.ghost = h('div', 'ss-ghost')); };
      a.addEventListener('pointermove', (e) => { if (!d || d.id !== e.pointerId) return; const n = this.view.beat.bars, dx = e.clientX - d.x; if (!d.moved && Math.hypot(dx, d.how === 'm' ? e.clientY - d.y : 0) < 4) return; d.moved = this.moving = true; const q = Math.round(dx / per()); let { from, bars } = d.k; if (d.how === 'm') from = clamp(from + q, this._low(), Math.max(0, n - 1)); else if (d.how === 'r') bars = clamp(bars + q, 1, n - from); else { const f = clamp(from + q, this._low(), from + bars - 1); bars += from - f; from = f; } d.from = from; d.bars = Math.min(bars, n - from); this._put(d.c, d.from, d.bars); const o = away(e); over(o); if (o) { set(d.ghost, `${brief(o.x)} → ${this.page.title(o.s)}, bar ${barName(d.from)}`); d.ghost.style.transform = `translate(${Math.min(e.clientX + 14, innerWidth - 60)}px, ${e.clientY + 12}px)`; } });
      for (const t of ['pointerup', 'pointercancel']) a.addEventListener(t, (e) => { if (!d || d.id !== e.pointerId) return; const q = d, o = d.over; over(null); d = null; if (!q.moved) return; this.moving = false; this.dropped = Date.now(); this.sig.arr = ''; if (t === 'pointerup' && o) { this.send({ drop: this._dropOf(this._srcOf(o.x), { stem: q.c.dataset.s, id: q.k.src, clip: q.k.id }, { stem: o.s, bar: q.from }) }); this._soon(); } else if (t === 'pointerup' && (q.from !== q.k.from || q.bars !== q.k.bars)) this.send({ clip: { stem: q.c.dataset.s, id: q.k.id, from: q.from, bars: q.bars } }); else this._soon(); });
      a.addEventListener('click', (e) => {
        if (Date.now() - (this.dropped || 0) < 80) return; const r = e.target.closest('.ss-ruler .ss-lane'); if (r) { this.page.seek(clamp((e.clientX - r.getBoundingClientRect().left) / this.wide, 0, 1) * this.view.length + (this.view.piece ? this.view.offset : 0)); return; }
        this.spot.remove(); const l = e.target.closest('.ss-lane[data-src]'); if (l && e.target === l) { const x = this.view.stems[l.dataset.s].slots.find((q) => q && q.id === l.dataset.src), bar = this._laneBar(l, e.clientX); if (x && bar !== null) this.send({ drop: { stem: l.dataset.s, bar, src: this._srcOf(x) } }); }
      });
      a.addEventListener('dblclick', (e) => { const c = e.target.closest('.ss-clip[data-clip]'), k = c && !e.target.closest('button') && this.view.stems[c.dataset.s].clips.find((q) => q.id === c.dataset.clip); if (k) this._pop({ getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX + 194, top: e.clientY - 12, bottom: e.clientY + 12 }) }, c.dataset.s, k.src); });
    }
    // Over the lane of a source: where a click would lay it.
    _spotAt(e) {
      const l = e.pointerType === 'mouse' && !e.buttons && !this.carry && e.target.classList && e.target.classList.contains('ss-lane') && e.target.dataset.src ? e.target : null, bar = l ? this._laneBar(l, e.clientX) : null; if (bar === null) { this.spot.remove(); return; }
      this._put(this.spot, bar, Math.min(CLIP, this.view.beat.bars - bar)); if (this.spot.parentNode !== l) l.append(this.spot);
    }
    _laneBar(l, x) { const v = this.view; if (!v.beat) return null; return clamp(Math.floor(this._barAt(clamp((x - l.getBoundingClientRect().left) / this.wide, 0, 1) * v.length) + 0.02), this._low(), Math.max(0, v.beat.bars - 1)); }
    _put(e, from, bars) { const L = this.view.length, a = clamp(this._time(from) / L, 0, 1), b = clamp(this._time(from + bars) / L, 0, 1); e.style.left = a * this.wide + 'px'; e.style.width = Math.max(3, (b - a) * this.wide) + 'px'; }
    // What a source is, in a word or two; and whether that is an error.
    _what(s, x) { const say = x.error || x.say || (x.busy ? 'Getting it ready' : ''); return say || (x.kind === 'clip' ? (x.part === 'all' ? 'all of another song' : `${this.page.title(x.part).toLowerCase()} of another song`) : { song: 'the song itself', live: 'live separated', inst: 'instrument', dev: 'sound input', link: 'online audio' }[x.kind] || ''); }
    _paintArr() {
      const v = this.view; if (!v || this.moving || (this.carry && this.carry.from === 'slot')) return; const box = this.arr, room = Math.max(320, box.clientWidth - headWide() - 2);
      const sig = JSON.stringify([room, this.zoom, [...this.closed], v.song, v.beat, v.length, v.wave, v.fresh, v.order.map((s) => { const t = v.stems[s]; return [t.slots.map((x) => x && [x.id, x.title, x.part, x.wave, x.place]), t.clips, t.pick, this._none(t), t.hand]; })]);
      if (sig !== this.sig.arr) {
        this.sig.arr = sig; this.wide = room * ZOOM[this.zoom]; this.goes = []; this.lanes = []; this.lives = []; this.spot.remove(); const all = document.createDocumentFragment();
        if (!v.beat || !v.length) { this.inner.textContent = ''; this.inner.append(h('div', 'ss-empty', !v.song ? 'Play a song from the Sources: its stems lie here along the time, and other sources can be dropped on them.' : v.state === 'ready' ? 'This song has no beat to go by, so nothing can be laid along it.' : v.why || 'Looking at this song: its beat, key and waveforms…')); this.head.remove(); return; }
        const L = this.wide, n = v.beat.bars, barPx = L / v.length * 4 * v.beat.P, step = [1, 2, 4, 8, 16, 32, 64].find((x) => x * barPx > 38) || 64; this.beatPx = !v.beat.at && barPx > 56 ? barPx / 4 : 0; this.lines = []; for (let b = Math.ceil(this._low() / step) * step; b < n; b += step) this.lines.push([b, this._time(b) / v.length * L]);
        const ruler = h('div', 'ss-row ss-ruler'), l0 = this._lane(); l0.title = 'Click: go there'; for (const [b, x] of this.lines) { const e = h('span', '', barName(b)); e.style.left = x + 'px'; l0.append(e); } ruler.append(h('div', 'ss-h', 'Bar'), l0); all.append(ruler);
        for (const s of v.order) all.append(this._group(s));
        this.lives.forEach((q) => this._liveAll(q)); const top = box.scrollTop, left = box.scrollLeft; this.inner.textContent = ''; this.inner.style.width = headWide() + L + 'px'; this.inner.append(all, this.head); box.scrollTop = top; box.scrollLeft = left;
        const m = this.mouse, under = m && document.elementFromPoint(m.x, m.y); if (under) this._spotAt({ pointerType: 'mouse', buttons: 0, clientX: m.x, target: under });      // drawn anew under a mouse that rests
      }
      // What changes while it plays: which one is heard, and by whose hand.
      for (const { s, id, r, go, small } of this.goes || []) { const t = v.stems[s], x = t && t.slots.find((q) => q && q.id === id); if (!x) continue; const on = t.cur === id; cls(r, 'on', on); cls(go, 'next', t.next === id); this._goText(go, on, go.dataset.name); set(small, this._what(s, x)); cls(small, 'bad', !!x.error); }
      for (const { s, l, hand, mute, ai, by } of this.lanes || []) { const t = v.stems[s]; if (!t) continue; cls(l, 'off', t.hand !== null); if (!mute) continue; cls(l, 'heard', !!this._liveOf(s)); hand.hidden = by.hidden = t.hand === null; if (t.hand !== null) { const x = t.slots.find((q) => q && q.id === t.hand); set(by, t.hand === 'none' ? 'Stopped by hand' : 'Started by hand: ' + (x ? (x.kind === 'song' ? 'the song itself' : brief(x)) : '')); } mute.setAttribute('aria-pressed', String(!!this.page.muted(s))); this._aiSet(ai, s, t); }
    }
    _lane(s) { const l = h('div', 'ss-lane'); l.style.flex = 'none'; l.style.width = this.wide + 'px'; if (this.beatPx) { l.style.backgroundImage = `repeating-linear-gradient(90deg, rgba(255,255,255,.07) 0 1px, transparent 1px ${this.beatPx}px)`; l.style.backgroundPosition = this._time(0) / this.view.length * this.wide + 'px 0'; } if (s) l.dataset.s = l.dataset.lane = s; for (const [, x] of this.lines) { const g = h('i', 'grid'); g.style.left = x + 'px'; l.append(g); } return l; }
    // A stem: what is heard of it along the song. Under it, further in, everything that can play there, as in its slots; and what the AI recommends.
    _group(s) {
      const v = this.view, t = v.stems[s], c = this.page.colour(s), title = this.page.title(s), own = !!t.slots[0] && t.slots[0].kind === 'song', put = t.slots.filter((x) => x && x.kind !== 'song'), none = t.seeks ? this._none(t) : '', more = put.length > 0 || !!t.pick || !!none, open = more && !this.closed.has(s);
      const g = h('div', 'ss-group'), shade = {}; put.forEach((x, i) => { shade[x.id] = lighter(c, SHADES[i % SHADES.length]); }); const row = (kind) => { const r = h('div', 'ss-row ' + kind), hd = h('div', 'ss-h'), l = this._lane(s); hd.dataset.head = s; r.append(hd, l); g.append(r); return [hd, l]; }; g.style.setProperty('--c', c);
      const draw = (e, w, colour, at, under) => { const cv = h('canvas'); cv.width = Math.min(5000, Math.max(4, Math.round(parseFloat(e.style.width)))); cv.height = 52; if (w || under) this._draw(cv, w, colour, at, under); e.prepend(cv); };
      // The song's own stem is heard wherever no clip lies: there in colour, else grey.
      const w = own && this._wave(v.wave, s), parts = []; { let at = this._barAt(0); const end = this._barAt(v.length); for (const q of t.clips) { if (q.from > at) parts.push([at, q.from - at, true]); parts.push([Math.max(at, q.from), q.from + q.bars - Math.max(at, q.from), false]); at = Math.max(at, q.from + q.bars); } if (end > at) parts.push([at, end - at, true]); }
      const song = (l, rest) => { if (own) for (const [a, b, on] of parts) if ((on || rest) && b > 0) { const e = h('div', 'ss-clip song'), t0 = this._time(a), t1 = this._time(a + b); this._put(e, a, b); draw(e, w, on ? c : '#4c4c54', (q) => t0 + q * (t1 - t0)); l.append(e); } };
      const clip = (l, q, named) => {
        const x = t.slots.find((z) => z && z.id === q.src) || { title: '' }, name = this._titleOf(s, x), e = h('div', 'ss-clip' + (named ? ' named' : '')), seen = x.kind === 'clip' ? this._seen(x, q) : null, mine = q.wave ? q : null, o = mine || this.last.get(q.src), d = seen ? seen.w : o && this._wave(o.wave); const k = shade[q.src] || c; e.dataset.clip = q.id; e.dataset.s = s; e.style.setProperty('--k', k); this._put(e, q.from, q.bars);
        draw(e, d, k, seen ? (z) => seen.at(q.from + z * q.bars) : (z) => { const b = z * q.bars, m = mine ? mine.first + (((q.from + b - mine.first) % mine.len) + mine.len) % mine.len : o.first + (b % (o.len || 16)); return this._time(m); }, seen && seen.all);
        if (named) e.append(h('div', 'cap', this._titleOf(s, x, true) + (q.error ? ' (' + q.error + ')' : q.busy ? ' (getting ready…)' : ''))); e.title = `${name}, bars ${barName(q.from)} to ${barName(q.from + q.bars - 1)}${q.error ? '\n' + q.error : ''}${x.kind === 'clip' ? '\nDouble-click: line it up' : ''}`; cls(e, 'thin', parseFloat(e.style.width) < 40); e.append(h('div', 'e l'), h('div', 'e r'), button('x', '×', () => this.send({ cut: { stem: s, id: q.id } }), 'Take it out of the arrangement')); l.append(e);
      };
      { const [hd, l] = row('ss-track'), tw = button('tw', open ? '▾' : '▸', () => { if (open) this.closed.add(s); else this.closed.delete(s); keep('closed', [...this.closed]); this._paintArr(); }, `${open ? 'Close' : 'Open'} ${title}: what can play there`), svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), ai = this._ai(s);
        tw.setAttribute('aria-expanded', String(open)); if (!more) tw.style.visibility = 'hidden'; svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); if (this.page.icon) svg.innerHTML = this.page.icon(s) || '';
        const hand = button('hand', '↩ Back', () => this.send({ back: s }), `${title} was started by hand. Back to arrangement: it plays what lies here again`), mute = button('mute', 'MUTE', () => this.page.setMuted(s, !this.page.muted(s)), 'Mute ' + title); hand.append(h('span', 'lg', ' to arrangement')); hd.append(tw, svg, h('span', 't', title), ai, mute, hand);
        const by = h('div', 'ss-by'); song(l); for (const q of t.clips) clip(l, q, true); l.append(by);
        const own2 = t.hand && t.slots.find((x) => x && x.id === t.hand && x.kind === 'clip'), seen = own2 && this._seen(own2, own2); if (seen) { const a = Math.ceil(this._barAt(0)), z = Math.floor(this._barAt(v.length)), e = h('div', 'ss-clip hand'); e.style.setProperty('--k', shade[own2.id] || c); this._put(e, a, z - a); draw(e, seen.w, shade[own2.id] || c, (q) => seen.at(a + q * (z - a)), seen.all); l.append(e); } this.lanes.push({ s, l, hand, mute, ai, by }); this._liveLane(s, l, '', c); }
      if (!open) return g;
      for (const x of put.length ? t.slots : []) {          // the song itself only beside something else: alone, it is what is above
        if (!x) continue; const [hd, l] = row('ss-sub'), r = h('div', 'ss-slot full'), b = h('div', 'b'), small = h('small'), go = button('ss-go', '▶', () => this.send({ press: { stem: s, id: x.id } })); go.dataset.name = `${x.title} on ${title}`; b.append(h('span', '', brief(x) || 'The song'), small); b.title = [x.title, x.error || x.why].filter(Boolean).join('\n'); const k = shade[x.id] || c; hd.style.setProperty('--k', k); l.style.setProperty('--k', k); r.append(go, b); hd.append(r); this.goes.push({ s, id: x.id, r, go, small }); this.lanes.push({ s, l });
        if (isLive(x)) this._liveLane(s, l, x.id, k); if (x.kind === 'song') { song(l, true); continue; }
        r._src = this._srcOf(x); r._from = { stem: s, id: x.id }; const m = button('m', '⋯', () => this._pop(m, s, x.id), `${x.title}: ${x.kind === 'clip' ? 'line it up' : 'settings'}, volume, take it out`); r.append(m); l.dataset.src = x.id; l.title = 'Click: 16 bars of it here'; for (const q of t.clips) if (q.src === x.id) clip(l, q, false);
      }
      const p = t.pick; if (p) {
        const [hd, l] = row('ss-sub ss-pickrow'), r = this._pickSlot(s, p, p.from); hd.append(r);
        // Each part of the song in which it goes well, with what would be heard there. One of them is clicked, dragged somewhere else, or all are taken with the + of the row.
        if (p.place) for (const [from, bars] of p.runs) {
          const e = h('div', 'ss-clip fit'), seen = this._seen(p, p), add = () => this.send({ pick: { stem: s, how: 'add', bar: from } }); this._put(e, from, bars); draw(e, seen && seen.w, c, seen && ((z) => seen.at(from + z * bars)), seen && seen.all); e.append(h('i', '', '+')); cls(e, 'thin', parseFloat(e.style.width) < 40); e.tabIndex = 0; e.setAttribute('role', 'button'); e.setAttribute('aria-label', `Add ${p.title} at bars ${from + 1} to ${from + bars}`);
          e.title = `${p.title}, bars ${from + 1} to ${from + bars}: ${p.why}\nClick: put it there. Drag: put it somewhere else`; e._src = Object.assign({}, r._src, { _pick: { stem: s, bar: from } }); e.addEventListener('click', add); e.addEventListener('keydown', (k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); add(); } }); l.append(e);
        } else if (p.from !== null) { const add = () => this.send({ pick: { stem: s, how: 'add', bar: p.from } }), e = h('div', 'ss-clip here'); this._put(e, p.from, p.bars); e.textContent = parseFloat(e.style.width) < 76 ? '+' : '+ Add here'; e.setAttribute('aria-label', `Add ${p.title} at bar ${p.from + 1}`); e.title = `${p.title} goes best at bar ${p.from + 1}: ${p.why}\nClick: put it there`; e.tabIndex = 0; e.setAttribute('role', 'button'); e._src = r._src; e.addEventListener('click', add); e.addEventListener('keydown', (k) => { if (k.key === 'Enter' || k.key === ' ') { k.preventDefault(); add(); } }); l.append(e); }
      } else if (none) { const [hd] = row('ss-sub ss-pickrow'), r = h('div', 'ss-slot none'), b = h('div', 'b'); b.append(h('span', '', none)); r.append(b); hd.append(r); }
      return g;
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
      this.listEl = h('div', 'ss-lib'); this.savedEl = h('div', 'ss-lib'); const browse = button('ss-b ss-browse', 'Browse the library', () => this.openLibrary(), 'Every song in one window: sorted by tempo, key, genre and more, and what goes with what plays'); el.append(tabs, this.find, browse, this.listEl, this.savedEl); for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => { if (e.target.matches('input')) e.stopPropagation(); });
      this.parts = {}; const shut = new Set(pref('shut', ['music', 'live', 'inst'])); for (const [k, t] of [['rec', 'Recommended now'], ['songs', 'Songs'], ['music', 'Music folder'], ['live', 'Live separated'], ['inst', 'Instruments'], ['in', 'Line in and links']]) { const d = h('details'), s = h('summary', '', t + ' '), i = h('i'), b = h('div'); s.append(i); d.append(s, b); d.open = !shut.has(k); d.addEventListener('toggle', () => { keep('shut', Object.keys(this.parts).filter((q) => !this.parts[q].d.open)); if (d.open) { this.sig.lib = ''; this._soon(); } }); this.parts[k] = { d, b, i }; this.listEl.append(d); }
      const l = h('form', 'ss-link'), i = h('input'); i.type = 'url'; i.placeholder = 'Paste a link (YouTube…)'; i.setAttribute('aria-label', 'A link to play'); l.append(i, h('button', 'ss-b', 'Add')); l.addEventListener('submit', (e) => { e.preventDefault(); const u = i.value.trim(); if (!/^https?:\/\/\S+$/i.test(u)) { i.setCustomValidity('Paste a link that starts with http:// or https://'); i.reportValidity(); i.setCustomValidity(''); return; } this.links = [u, ...(this.links || []).filter((x) => x !== u)].slice(0, 8); i.value = ''; this.sig.lib = ''; this._paintLib(); this._to({ kind: 'link', url: u, title: u.replace(/^https?:\/\/(www\.)?/, '') }); }); this.linkForm = l; this._tab('sources');
    }
    _tab(k) { this.tab = k; for (const t in this.tabs) this.tabs[t].setAttribute('aria-selected', String(t === k)); const s = k === 'saved'; this.listEl.hidden = this.find.hidden = s; this.savedEl.hidden = !s; this.sig.lib = this.sig.saved = ''; this._paintLib(); }
    // One thing that can be dragged, or tapped to choose where it goes.
    _item(src, title, sub, right, c) { const e = h('div', 'ss-src ' + (c || '')), n = button('n', title, () => this._to(src)); n.title = title + (sub ? '\n' + sub : ''); if (sub) n.append(h('small', '', sub)); e.append(n); if (right) { const r = h('div', 'r'); if (right.fit) r.append(h('b', '', right.fit)); r.append(right.text || ''); e.append(r); } e._src = src; return e; }
    _paintLib() {
      const v = this.view; if (!v || !this.el.offsetParent || this.carry || this.renaming) return; if (this.tab === 'saved') return this._paintSaved();
      const songs = this.page.songs(), now = this.page.now().name, q = this.find.value.trim().toLowerCase(), picks = v.order.filter((s) => v.stems[s].pick).map((s) => [s, v.stems[s].pick]), live = this.page.live(), dev = this.page.devices(); if (this.parts.music.d.open && !this.mus && this.page.music) this._ask();
      const far = this.parts.rec.d.open && v.order.some((s) => v.stems[s].ai) ? this._far(now) : [];
      const sig = JSON.stringify([songs, now, q, this.lib, picks, v.state, v.why, v.sep && v.sep.on, v.order.map((s) => [v.stems[s].ai, v.stems[s].seeks]), live, dev, this.links, [...this.open], this.musN, this.farN, this.at, this.atErr, Object.values(this.parts).map((p) => p.d.open)]); if (sig === this.sig.lib) return; this.sig.lib = sig; const P = this.parts, fill = (k, list, none, n) => { const b = P[k].b; if (P[k].d.open) { b.textContent = ''; if (list.length) b.append(...list); else if (none) b.append(h('p', '', none)); } set(P[k].i, n ? String(n) : ''); }, top = this.listEl.scrollTop;
      picks.sort((a, b) => b[1].score - a[1].score); const recs = picks.slice(0, 6).map(([s, p]) => this._item({ kind: 'clip', name: p.name, title: p.title, part: p.part }, p.title, `${this.page.title(s)}: ${p.why}`, { fit: Math.round(p.score * 100) + '%' }, 'rec')), none = !v.order.some((s) => v.stems[s].ai) ? 'AI is off for every stem. Turn it on with the AI button of a stem.' : v.song ? v.why || (v.state === 'ready' && !v.order.some((s) => v.stems[s].seeks) ? 'Nothing fits this song well.' : 'Listening to this song…') : 'Play a song: what goes well with it is shown here.'; if (far.length && !recs.length && none) recs.push(h('p', '', none)); fill('rec', [...recs, ...far], none);
      const list = songs.filter((s) => !q || s.title.toLowerCase().includes(q)), rows = []; if (P.songs.d.open) for (const s of list) {
        const f = this.lib[s.name] || {}, raw = !!s.unsplit, open = this.open.has(s.name), src = { kind: 'clip', name: s.name, title: s.title }, e = this._item(src, s.title, raw ? (v.sep && v.sep.on === false ? 'not split: all of it is heard' : 'separated live while it plays') : '', { fit: typeof f.fit === 'number' && s.name !== now ? Math.round(f.fit * 100) + '%' : '', text: [f.bpm ? (f.loose ? '~' : '') + Math.round(f.bpm) : '', f.camelot || ''].filter(Boolean).join(' · ') }, s.name === now ? 'now' : ''), tw = button('tw', open ? '▾' : '▸', () => { if (open) this.open.delete(s.name); else this.open.add(s.name); this._paintLib(); }, `${open ? 'Hide' : 'Show'} the stems of ${s.title}`); if (f.how) e.title = f.how; tw.setAttribute('aria-expanded', String(open)); e.prepend(tw); e.append(button('pl', '▶', () => this.page.load(s.name), 'Play ' + s.title)); rows.push(e);
        if (open) for (const p of [...(raw ? FOUR : SIX.filter((x, i) => !f.has || f.has[i] >= 0.04)), 'all']) rows.push(this._item(Object.assign({}, src, { part: p }), p === 'all' ? 'All of it' : this.page.title(p), '', null, 'part'));
      } fill('songs', rows, songs.length ? 'No song by that name.' : 'No songs yet.', list.length);
      fill('live', live.map((x) => this._item(x.src, x.title, x.sub)), 'Not possible here.'); if (P.live.d.open) P.live.b.append(h('p', '', 'It is split into vocals, drums, bass and other as it comes in. A song that is not split yet can be dropped on a stem as it is: with Live sep on it is separated while it plays, and only that stem of it is heard.'));
      fill('inst', this.page.instruments.filter((x) => x.id).map((x) => this._item({ kind: 'inst', inst: x.id, title: x.name }, x.name))); const ask = this.page.askDevices; fill('in', [this.linkForm, ...(this.links || []).map((u) => this._item({ kind: 'link', url: u, title: u.replace(/^https?:\/\/(www\.)?/, '') }, u.replace(/^https?:\/\/(www\.)?/, ''), 'online audio')), ...dev.map((d) => this._item({ kind: 'dev', device: d.value, pair: 1, title: d.label }, d.label, 'sound input')), ...(ask ? [button('ss-b', 'Show the inputs of this PC', ask)] : [])]);
      if (P.music.d.open) this._music(q); P.music.d.hidden = !this.page.music; this.listEl.scrollTop = top;
    }

    /* the music folder: songs that are not split */
    async _ask() { const q = this.find.value.trim(), n = this.asks = (this.asks || 0) + 1; if (!this.mus) this.mus = { folders: [], songs: [], all: 0, total: 0, first: true }; try { const r = await this.page.music.list({ q, from: 0, count: ROWS }); if (n !== this.asks) return; this.mus = Object.assign(r, { q }); } catch (e) { if (n !== this.asks) return; this.mus = { folders: [], songs: [], all: 0, total: 0, error: 'The music folder cannot be read: ' + e.message }; } this.musN = (this.musN || 0) + 1; this._paintLib(); }
    musicChanged() { if (this.mus) { clearTimeout(this.musSoon); this.musSoon = setTimeout(() => this._ask(), 200); } if (this.lw) { clearTimeout(this.lwSoon); this.lwSoon = setTimeout(() => this.lw.changed(), 1500); } }
    music() { this._tab('sources'); this.parts.music.d.open = true; this.sig.lib = ''; this._soon(); setTimeout(() => this.parts.music.d.scrollIntoView({ block: 'nearest' }), 60); }
    async _go(path) { try { this.at = await this.page.music.browse(path); this.atErr = ''; } catch (e) { this.at = this.at || { path: '', parent: null, folders: [], songs: 0 }; this.atErr = e.message; } this._paintLib(); }
    async _do(f) { try { await f(); this.at = null; this.atErr = ''; } catch (e) { this.atErr = e.message; } this.mus = null; this.musN = (this.musN || 0) + 1; this._ask(); }
    _music() {
      const b = this.parts.music.b, m = this.mus || { folders: [], songs: [], first: true }, api = this.page.music, may = m.local !== false, row = h('div', 'row'); b.textContent = ''; if (!api) return; set(this.parts.music.i, m.all ? String(m.q ? m.total : m.all) : '');
      if (this.at) { const a = this.at; b.append(h('p', '', a.path || 'Where is your music? Pick a drive.')); if (this.atErr) b.append(h('p', '', this.atErr)); if (a.path) row.append(button('ss-b main', 'Open this folder and all inside it', () => this._do(() => api.add(a.path)))); if (a.parent !== null) row.append(button('ss-b', 'Up', () => this._go(a.parent))); row.append(button('ss-b', 'Cancel', () => { this.at = null; this.atErr = ''; this._paintLib(); })); b.append(row, ...a.folders.map((f) => button('ss-dir', f.name, () => this._go(f.path)))); return; }
      for (const f of m.folders) { const x = h('div', 'f'), t = h('span', '', f); t.title = f; x.append(t); if (may) x.append(button('ss-b', '×', () => this._do(() => api.remove(f)), `Take ${f} off the list. Nothing is deleted.`)); b.append(x); }
      if (m.ask) row.append(button('ss-b main', `Open “${m.ask}” again`, () => this._do(() => api.again()))); if (may) row.append(button('ss-b' + (m.folders.length || m.ask ? '' : ' main'), m.folders.length ? 'Add a folder' : 'Open a folder', () => (api.pick ? this._do(() => api.pick()) : this._go('')))); b.append(row); const say = m.error || this.atErr || (m.scanning ? `Looking through the folder… ${m.all ? m.all + ' songs so far' : ''}` : ''); if (say) b.append(h('p', '', say));
      let folder = null; for (const s of m.songs) { if (s.folder !== folder) { folder = s.folder; b.append(h('p', '', folder)); } const e = this._item({ kind: 'clip', name: s.name, title: s.title }, s.title); e.append(button('pl', '▶', () => this.send({ open: s.name }), 'Play ' + s.title)); e.addEventListener('pointerenter', (ev) => { clearTimeout(this.resting); if (ev.pointerType === 'mouse') this.resting = setTimeout(() => this._hint(s.name), 350); }); e.addEventListener('pointerleave', () => clearTimeout(this.resting)); e.addEventListener('pointerdown', () => this._hint(s.name)); b.append(e); }
      if (m.songs.length < m.total) b.append(button('ss-b main', `See all ${m.total} songs in the library`, () => this.openLibrary('unsplit', m.q || ''))); if (!m.songs.length && !m.first && !m.scanning && !m.error) b.append(h('p', '', m.folders.length ? 'No song by that name.' : may ? 'Open the folder your music is in. Its songs need not be split: drop one on a stem, and only that part of it is heard.' : 'No music folder yet. It is chosen on the PC itself.'));
    }
    _hint(name) { if (this.hinted !== name) { this.hinted = name; this.send({ hint: name }); } }

    /* ---- the library window (libwin.js): every song, sorted and narrowed, and what goes with what plays ---- */

    openLibrary(view, q) { if (!window.SSLibWin) return; if (!this.lw) this.lw = SSLibWin.create(this._libHost()); this.lw.open(view, q); }
    libraryProgress(p) { if (this.lw) this.lw.changed(p); }
    _libHost() {
      const p = this.page;
      return {
        data: () => (p.libraryData ? p.libraryData() : this._libRows()), fit: (name) => (p.libraryFit ? p.libraryFit(name) : this._libFit(name)),
        play: (src, r) => (r.k.startsWith('show:') ? p.load(src.name) : this.send({ open: src.name })), to: (src) => this._to(src), rest: (name) => this._hint(name), now: () => p.now(),
        addFolder: p.music ? () => { if (p.music.pick) return this._do(() => p.music.pick()); this.lw.close(); this.music(); this._go(''); } : null,
      };
    }
    // Where no bridge has listened to the songs (the web app): the split ones and those of the music folder, with what is known of them.
    async _libRows() {
      const p = this.page, row = (k, split, name, title, folder, dur) => { const f = this.lib[name] || {}, i = title.indexOf(' - '); return { k, split, as: title, title: i > 0 ? title.slice(i + 3) : title, artist: i > 0 ? title.slice(0, i) : '', album: '', folder, genre: '', style: '', year: '', bpm: f.bpm || null, key: '', camelot: f.camelot || '', dur: dur || null, energy: null, voice: null, dance: null, mood: '', themes: [], failed: '' }; };
      const songs = p.songs().map((s) => row('show:' + s.name, !s.unsplit, s.name, s.title.replace(/\.(wav|flac|mp3|m4a|ogg)$/i, ''), '', s.duration));
      if (p.music) { try { for (const s of (await p.music.list({ q: '', from: 0, count: 1e9 })).songs) songs.push(row(s.name, false, s.name, s.title, s.folder, null)); } catch (e) { /* no folder yet */ } }
      return { songs, ai: false, note: 'The AI listens on the rig’s PC: here tempo and key show for the songs that were looked at.' };
    }
    async _libFit(name) {
      const rows = (await this._libRows()).songs, named = (r) => (r.k.startsWith('show:') ? r.k.slice(5) : r.k), ref = rows.find((r) => named(r) === name);
      if (!ref || (!ref.bpm && !ref.camelot)) return { title: ref ? ref.title : name, waiting: !!ref, list: [], top: [] };
      const list = []; for (const r of rows) if (r !== ref && (r.bpm || r.camelot)) { const f = SSLibFit.score(ref, r, null); list.push([r.k, f.score, f.why, f.use, r]); }
      list.sort((a, b) => b[1] - a[1]);
      return { title: ref.title, waiting: false, list: list.slice(0, 500).map((x) => x.slice(0, 4)), top: list.slice(0, 8).map(([, score, why, use, r]) => ({ name: named(r), title: r.as, score, why, use })) };
    }
    // The best of the whole library for what plays, a few under what is recommended for the stems: asked when the song changes.
    _far(now) {
      if (!now || (!this.page.libraryFit && !window.SSLibFit)) return [];
      const f = this.far || (this.far = { of: '', at: 0, top: [] });
      if (!f.asking && (f.of !== now || Date.now() - f.at > (f.waiting ? 10000 : 180000))) {
        f.asking = true; if (f.of !== now) f.top = [];
        this._libHost().fit(now).then((d) => Object.assign(f, { of: now, at: Date.now(), waiting: !!d.waiting, top: d.top || [] }), () => Object.assign(f, { of: now, at: Date.now(), waiting: false, top: [] })).then(() => { f.asking = false; this.farN = (this.farN || 0) + 1; this.sig.lib = ''; this._soon(); });
      }
      const seen = new Set(Object.values(this.view.stems).map((t) => t.pick && t.pick.name)), top = (f.of === now ? f.top : []).filter((t) => !seen.has(t.name)).slice(0, 3);
      if (!top.length) return [];
      return [h('p', '', 'From the whole library'), ...top.map((t) => this._item({ kind: 'clip', name: t.name, title: t.title }, t.title, (t.use ? `try its ${t.use} · ` : '') + t.why, { fit: Math.round(t.score * 100) + '%' }, 'rec')), button('ss-b', 'More that go with it', () => this.openLibrary('fit'))];
    }

    /* the saved remixes */
    _paintSaved() {
      const v = this.view, sig = JSON.stringify([v.remixes, v.remix, v.replaying, v.set, v.canSave]); if (sig === this.sig.saved) return; this.sig.saved = sig; const b = this.savedEl, row = h('div', 'row'); b.textContent = ''; const s = button('ss-b main', 'Save remix', () => this.send({ save: '' })); s.disabled = !v.canSave; row.append(s); if (v.set) row.append(button('ss-b', 'Save the DJ mix that plays', () => this.send({ save: '', set: true }))); b.append(row);
      if (!v.remixes.length) b.append(h('p', '', 'Nothing saved yet. A remix keeps the slots, the arrangement and what you started by hand.'));
      for (const r of v.remixes) {
        const e = h('div', 'ss-rx' + (r.id === v.remix ? ' on' : '')), name = h('b', '', r.name), act = h('div', 'row'), play = button('ss-b main', r.id === v.replaying ? 'Preparing…' : 'Replay', () => this.send({ replay: r.id })); play.disabled = r.id === v.replaying;
        const del = button('ss-b', 'Delete', () => { if (del.sure) this.send({ remove: r.id }); else { del.sure = true; set(del, 'Really delete?'); setTimeout(() => { del.sure = false; set(del, 'Delete'); }, 3000); } });
        const ren = button('ss-b', 'Rename', () => { const i = h('input'); i.type = 'text'; i.value = r.name; i.maxLength = 80; i.setAttribute('aria-label', 'New name'); this.renaming = r.id; name.replaceWith(i); i.focus(); i.select(); let done = false; const end = (k) => { if (done) return; done = true; this.renaming = null; const t = i.value.trim(); i.replaceWith(name); if (k && t && t !== r.name) { name.textContent = t; this.send({ rename: r.id, name: t }); } }; i.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') end(true); if (ev.key === 'Escape') end(false); }); i.addEventListener('blur', () => end(true)); });
        act.append(play, ren, del); e.append(name, h('p', '', (r.kind === 'set' ? 'DJ mix: ' : `On ${r.song}: `) + r.what), act); b.append(e);
      }
    }

    /* ---- where it goes: without dragging ---- */

    _to(src, of) {
      if (Date.now() - (this.dropped || 0) < 80) return; this._closeTo(); const v = this.view, e = this.to = h('div', 'ss-to'), d = h('div'); if (!v) return; e.setAttribute('role', 'dialog'); e.setAttribute('aria-label', 'Where to'); e.append(h('b', '', `Put “${src.title}” on`), d); const whole = src.kind === 'clip' && !src.part, put = (m) => { this._closeTo(); this.send({ drop: this._dropOf(src, of, m) }); };
      for (const s of v.order) { if (src.kind === 'live' && !FOUR.includes(s)) continue; const b = button('ss-b', this.page.title(s), () => put({ stem: s })); b.style.setProperty('--c', this.page.colour(s)); d.append(b); } if (whole) d.append(button('ss-b', 'All stems (a scene)', () => put({ scene: 0 }))); if (whole && this.page.queue) d.append(button('ss-b main', 'Now playing', () => { this._closeTo(); this.page.queue(src.name); })); d.append(button('ss-b', 'Cancel', () => this._closeTo())); document.body.append(e); d.firstChild.focus({ preventScroll: true });
    }
    _closeTo() { if (this.to) { this.to.remove(); this.to = null; } }

    /* ---- dragging ---- */

    _drag() {
      let p = null; const forget = () => { if (p) clearTimeout(p.timer); p = null; }, start = (e) => { for (let x = e.target; x && x !== document.body; x = x.parentElement) if (x._src) return x; return null; };
      const lift = () => { const c = this.carry = { src: p.src, id: p.id, of: p.of, from: p.slot ? 'slot' : 'list', ghost: h('div', 'ss-ghost', p.src.title), over: null, off: 0 }; if (p.src._pick && p.lane) c.off = Math.max(0, (this._laneBar(p.lane, p.x) ?? p.src._pick.bar) - p.src._pick.bar); this._closePop(); document.body.append(c.ghost); document.body.classList.add('ss-carry'); this._hints(true); if (p.touch && navigator.vibrate) navigator.vibrate(15); this._over(p.x, p.y); };
      addEventListener('pointerdown', (e) => { if (e.button || this.carry) return; const x = start(e); if (!x || (e.target.closest('button') && !e.target.closest('.n'))) return; p = { id: e.pointerId, x: e.clientX, y: e.clientY, src: x._src, of: x._from, slot: !!x.closest('.ss-slot, .ss-arr'), lane: x.closest('.ss-lane'), touch: e.pointerType === 'touch' }; if (p.touch) p.timer = setTimeout(lift, 280); });
      addEventListener('pointermove', (e) => { if (!p || p.id !== e.pointerId) return; if (!this.carry) { if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return; if (p.touch) return forget(); lift(); } this._over(e.clientX, e.clientY); });
      addEventListener('pointerup', (e) => { if (!p || p.id !== e.pointerId) return; const c = this.carry; forget(); if (!c) return; this._over(e.clientX, e.clientY); this._letGo(true); });
      addEventListener('pointercancel', (e) => { if (p && p.id === e.pointerId) { forget(); if (this.carry) { const { src: s, of } = this.carry; this._letGo(false); this.dropped = 0; this._to(s, of); } } }); addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.carry) { forget(); this._letGo(false); } }, true);
      addEventListener('touchmove', (e) => { if (this.carry) e.preventDefault(); }, { passive: false }); addEventListener('contextmenu', (e) => { if (p && p.touch) e.preventDefault(); }); addEventListener('click', (e) => { if (Date.now() - (this.dropped || 0) < 80) { e.stopPropagation(); e.preventDefault(); } }, true);
    }
    // What is under it: a slot, a scene, a lane at a bar, or a card (its first free slot).
    _over(x, y) {
      const c = this.carry, e = document.elementFromPoint(x, y), q = e && this.page.queue && c.src.kind === 'clip' && !c.src.part && e.closest('[data-queue]'), t = q || e && (e.closest('.stem-card .ss-slot, .ss-scene, .ss-lane[data-lane], .ss-h[data-head]') || e.closest('.stem-card')), v = this.view; if (c.el !== t) { if (c.el) c.el.classList.remove('ss-over'); if (t) t.classList.add('ss-over'); c.el = t; } c.over = null; let say = c.src.title;
      if (t) {
        if (q) { c.over = { queue: true }; say += ' → Now playing'; } else if (t.dataset.scene !== undefined) { const i = Number(t.dataset.scene); c.over = { scene: i }; say += i ? ` → Scene ${i + 1}` : ' → a new scene'; } else if (t.classList.contains('ss-slot')) { c.over = { stem: t.dataset.s, slot: Number(t.dataset.i) }; say += ' → ' + this.page.title(t.dataset.s); }
        else if (t.dataset.head) { c.over = { stem: t.dataset.head }; say += ' → ' + this.page.title(t.dataset.head); }
        else if (t.dataset.lane) { let b = this._laneBar(t, x); if (b !== null) { b = Math.max(this._low(), b - c.off); c.over = { stem: t.dataset.lane, bar: b }; say += ` → ${this.page.title(t.dataset.lane)}, bar ${barName(b)}`; } } else { const s = v.order.find((q) => this.page.card(q) === t); if (s) { c.over = { stem: s }; say += ' → ' + this.page.title(s); } }
      }
      set(c.ghost, say); c.ghost.style.transform = `translate(${Math.min(x + 14, innerWidth - 60)}px, ${y + 12}px)`;
    }
    // A song on its way to a stem: that says which part of it is heard there (session.js _made). From another stem: lying as it does there. An added stem and a scene take what was dragged.
    _dropOf(src, of, o) { const m = Object.assign({ src }, o), titled = !!o.stem && !/^input/.test(o.stem); if (src.kind !== 'clip' || !of) return m; if (o.scene !== undefined && src.part === 'all') { m.src = Object.assign({}, src); delete m.src.part; } if (o.stem && o.stem !== of.stem) { m.like = of; if (titled) { m.src = Object.assign({}, src); delete m.src.part; } } return m; }
    _letGo(yes) { const c = this.carry; this.carry = null; if (!c) return; this.dropped = Date.now(); c.ghost.remove(); if (c.el) c.el.classList.remove('ss-over'); document.body.classList.remove('ss-carry'); this._hints(false, c.src); if (yes && c.over && c.over.queue) this.page.queue(c.src.name); else if (yes && c.over) { const o = c.over; if (o.stem && o.slot === 0 && this.view.stems[o.stem].slots[0] && this.view.stems[o.stem].slots[0].kind === 'song') delete o.slot; const { _pick: q, ...src } = c.src; if (q && q.stem === o.stem && Number.isFinite(o.bar)) this.send({ pick: { stem: q.stem, how: 'add', bar: q.bar, to: o.bar } }); else this.send({ drop: this._dropOf(src, c.of, o) }); } this._soon(); }
    // Where it fits best is lit while it is dragged.
    _hints(on) {
      document.querySelectorAll('.ss-hint').forEach((e) => e.classList.remove('ss-hint')); document.querySelectorAll('.ss-best').forEach((e) => e.remove()); const c = this.carry, v = this.view; if (!on || !c || !v) return; const x = c.src, f = x.kind === 'clip' && this.lib[x.name];
      const at = (f && f.at) || {}, fits = x.kind === 'live' ? FOUR : x.kind === 'clip' ? [...new Set([...(x.part && x.part !== 'all' ? [x.part] : []), ...((f && f.stems) || []), ...Object.keys(at)])] : [];
      for (const s of fits) { const k = this.page.card(s), b = k && k.querySelector('.ss-slots'); if (b) b.classList.add('ss-hint'); const l = v.beat && this.arr.querySelector(`.ss-row:not(.ss-sub) .ss-lane[data-lane="${s}"]`), from = at[s] && at[s][0]; if (l && from !== undefined) { const e = h('div', 'ss-best', 'fits best'); this._put(e, from, Math.min(CLIP, v.beat.bars - from)); l.append(e); } }
    }
  }
  window.SSSessionUI = { create: (page) => new SessionUI(page), short, brief };
})();
