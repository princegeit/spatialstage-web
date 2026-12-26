// What both pages (the web app and the rig, which loads this from /shared/) show of the stage itself: the bar with what
// plays, the lower half of a stem's card, the playlist's columns, and lists in place of long rows of buttons.
//
// Which control for what, everywhere on both pages:
//   on or off                      a switch that lights up             MUTE, SOLO, ARM
//   one of up to four or five      all of them side by side            headphones / quad / 5.1
//   one of more, or of long names  a list that drops down              what a stem plays, what moves it, its effect
//   something done once            a plain button, never lit           centre, save, add
//   more settings                  the three dots beside what they belong to
//
//   const stage = SSStage.create(host)
//     host.stems, title(s), colour(s), isInput(s)
//     host.absent(s)        '' or why it has no sound              host.muted(s)  host.silent(s): by mute or another's solo
//     host.level(s)         0..1
//     host.now()            { name, title, playing, duration, loading (0..1 or null), sep: Live separate runs }
//     host.sepStems()       the stems Live separate makes
//     host.layers()         layers.js view() with { source: what the separator hears, in words, off: it does not run }
//     host.setLayer(stems, 'song' | 'live')
//     host.dj()             dj.js view().now, or null              host.decks()   decks.js view(), or null
//     host.sources(s)       [{ kind: 'device'|'link'|'synth', name }]   what else is on it now
//     host.inputs(s)        [{ value, label, group }]              host.input(s)  the value that is on        host.setInput(s, value)
//     host.motion(s)        a value of MOTIONS or 'mixed'          host.setMotion(s, value)
//     host.effect(s)        host.setEffect(s, id)                  host.effects   [{ id, name }]
//     host.open(s, what)    'input' | 'motion' | 'effect'          host.opened(s, what)
//     host.library()        async: decks.js library()              host.songs()   [{ name, title, duration }] in the list's order
//   stage.foot(s)           the html of the lower half of a card   stage.bind(s, card)
//   stage.cards()  stage.bar()  stage.levels()                     something may have changed
//   stage.columns(row, name)   puts tempo and key into a row of the playlist     stage.listed()  the rows are there
//   stage.facts()           the library may know more
//   SSStage.asList(row, label)   a row of buttons as a list: the buttons stay, unseen, and do the work
//   SSStage.tidy(root)      long labels: the first words, the rest behind a question mark
(function () {
  'use strict';
  const MOTIONS = [
    ['', [['none', 'Nothing (the slider only)'], ['phone', 'Phone'], ['cam', 'Camera (hand)']]],
    ['By itself (presets)', [['circle', 'Circle'], ['sine', 'Side to side (sine)']]],
    ['With the sound (FFT)', [['fft0', 'Pitch'], ['fft1', 'Hits (onset)'], ['fft2', 'Loudest band'], ['fft4', 'Its own stereo place'], ['fft5', 'Parts of the song'], ['fft6', 'Steps on the beat']]],
  ];
  const DOTS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg>';
  const CSS = `
  :root { --bar: 0px; }
  #nowBar { position: sticky; top: 0; z-index: 16; margin: -10px -10px 10px; padding: 10px 14px 8px; background: #141416; border-bottom: 1px solid rgba(255,255,255,0.1);
            display: grid; grid-template-columns: auto minmax(180px, 1.1fr) minmax(200px, 1.6fr) minmax(130px, 210px); align-items: center; gap: 6px 18px; }
  body.nb-off #nowBar { display: none; }
  #nowBar #transportBar { margin: 0; gap: 6px; } #nowBar #progressRow, #nowBar #volumeRow { margin: 0; }
  #nowBar #progressRow .time-label { font-size: 0.8rem; color: #ccc; }
  #nowBar #volumeRow .field-label { margin: 0; white-space: nowrap; }
  .nb-song { min-width: 0; } .nb-title { font-size: 1.12rem; font-weight: 700; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25; }
  .nb-facts { display: flex; gap: 10px; align-items: baseline; font-size: 0.78rem; color: #a8a8ad; white-space: nowrap; overflow: hidden; } .nb-facts b { color: #0f8; font-weight: 700; font-variant-numeric: tabular-nums; } .nb-facts span:last-child { overflow: hidden; text-overflow: ellipsis; }
  .nb-stems { grid-column: 1 / -1; display: flex; gap: 6px; min-width: 0; overflow-x: auto; scrollbar-width: none; } .nb-stems::-webkit-scrollbar { display: none; } .nb-stems[hidden] { display: none; }
  .nb-stem { --c: #888; position: relative; flex: 1 1 0; min-width: 104px; max-width: 260px; padding: 4px 8px 6px; border: 0; border-radius: 7px; background: rgba(255,255,255,0.05); color: #ddd; text-align: left; cursor: pointer; overflow: hidden; }
  .nb-stem:hover { background: rgba(255,255,255,0.1); } .nb-stem b { display: block; font-size: 0.72rem; font-weight: 700; color: var(--c); } .nb-stem span { display: block; font-size: 0.72rem; color: #c4c4c8; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .nb-stem i { position: absolute; left: 0; bottom: 0; height: 3px; width: 100%; background: var(--c); transform-origin: 0 50%; transform: scaleX(0); }
  .nb-stem.quiet { opacity: 0.55; } .nb-stem.quiet i { display: none; } .nb-stem.other span { color: #fff; font-weight: 600; }
  #app { min-height: calc(100dvh - 20px - var(--bar)); }

  /* a stem's card */
  .stem-grid { grid-template-columns: repeat(auto-fill, minmax(172px, 1fr)); }
  .stem-card.flash { outline: 2px solid currentColor; outline-offset: 2px; }
  .sc-now { margin: -2px 2px 8px; min-height: 2.35em; line-height: 1.2; } .sc-now b { display: block; font-size: 0.8rem; font-weight: 600; color: #f0f0f2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .sc-now span { display: block; font-size: 0.7rem; color: #a0a0a6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sc-now.off b { color: #8a8a90; font-weight: 500; } .sc-now.warn span { color: #ffb86b; }
  /* the two layers of a stem: the one that is heard is lit, the one that comes next blinks */
  .sc-lay { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; margin: 0 0 8px; } .sc-lay button, .nb-lay button { min-width: 0; padding: 4px 7px 5px; border: 1px solid rgba(255,255,255,0.16); border-radius: 7px; background: #222226; color: #a0a0a6; text-align: left; cursor: pointer; font: inherit; line-height: 1.2; overflow: hidden; }
  .sc-lay b, .sc-lay span, .nb-lay b { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .sc-lay b { font-size: 0.72rem; font-weight: 600; } .sc-lay span { font-size: 0.64rem; color: #8a8a90; } .sc-lay button:hover, .nb-lay button:hover { border-color: rgba(255,255,255,0.4); }
  .sc-lay button.on { border-color: currentColor; color: inherit; background: rgba(255,255,255,0.09); } .sc-lay button.on span { color: #d0d0d4; }
  .sc-lay button.next, .nb-lay button.next { animation: scNext 0.5s steps(2, jump-none) infinite alternate; } @keyframes scNext { from { border-color: rgba(255,255,255,0.16); } to { border-color: #fff; color: #fff; } }
  @media (prefers-reduced-motion: reduce) { .sc-lay button.next, .nb-lay button.next { animation: none; border: 1px dashed #fff; color: #fff; } }
  .fp input { width: 100%; box-sizing: border-box; height: 34px; padding: 0 10px; background: #0d0d0f; color: #eee; border: 1px solid rgba(255,255,255,0.18); border-radius: 8px; font-size: 0.82rem; } .fp-list { max-height: 220px; overflow-y: auto; margin: 6px 0; border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; } .fp-list[hidden] { display: none; }
  .fp-list button { display: block; width: 100%; padding: 6px 10px; border: 0; border-bottom: 1px solid rgba(255,255,255,0.06); background: none; color: #ddd; text-align: left; font: inherit; font-size: 0.78rem; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .fp-list button span { display: block; font-size: 0.66rem; color: #8a8a90; } .fp-list button:hover { background: rgba(255,255,255,0.07); } .fp-list button.on { color: #0f8; font-weight: 600; } .fp > .seg-btn { width: 100%; margin-top: 6px; }
  .nb-lay { order: -1; flex: none; display: grid; grid-template-columns: auto auto; gap: 2px 4px; align-content: center; } .nb-lay i { grid-column: 1 / -1; font-style: normal; font-size: 0.66rem; color: #a0a0a6; } .nb-lay button { padding: 3px 8px; font-size: 0.72rem; } .nb-lay button.on { border-color: #0f8; color: #0f8; }
  .stem-card .card-row { align-items: center; gap: 8px; justify-content: space-between; } .stem-card .knob { flex: 0 1 92px; } .stem-card .fader { width: 24px; flex: none; }
  .sc-sw { display: flex; flex-direction: column; gap: 5px; flex: 0 1 62px; min-width: 46px; } .sc-sw .tog-btn { width: 100%; padding: 6px 2px; font-size: 0.66rem; }
  .sc-pick { display: grid; grid-template-columns: 46px minmax(0, 1fr) 26px; align-items: center; gap: 4px; margin-top: 6px; } .sc-pick label { font-size: 0.7rem; color: #a0a0a6; }
  .sc-pick select, .ss-list { width: 100%; min-width: 0; height: 30px; padding: 0 22px 0 8px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.16); color: #ddd; font-size: 0.76rem; cursor: pointer; text-overflow: ellipsis;
    -webkit-appearance: none; appearance: none; background: #222226 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23aaa' stroke-width='1.6'/%3E%3C/svg%3E") no-repeat right 8px center; }
  .sc-pick select:hover, .ss-list:hover { border-color: rgba(255,255,255,0.35); } .sc-pick select.on { border-color: currentColor; color: inherit; } .sc-pick option, .sc-pick optgroup, .ss-list option { color: #eee; background: #222226; }
  .sc-more { width: 26px; height: 30px; padding: 0; border: 0; border-radius: 7px; background: none; color: #999; cursor: pointer; display: grid; place-items: center; } .sc-more svg { width: 16px; height: 16px; fill: currentColor; stroke: none; } .sc-more:hover, .sc-more.open { background: rgba(255,255,255,0.12); color: #fff; }
  .stem-card .card-meta { margin-top: 5px; } .card-meta .center-btn { flex: none; background: none; border-color: transparent; color: #a0a0a6; text-decoration: underline; text-underline-offset: 3px; font-weight: 500; font-size: 0.7rem; letter-spacing: 0; padding: 3px 4px; } .card-meta .center-btn:hover { color: #fff; }
  .card-meta .led-btn { flex: none; padding: 4px 8px; }
  .ss-list { height: 34px; margin-bottom: 10px; font-size: 0.82rem; } .ss-under { display: none !important; }

  /* long labels */
  .field-label { text-transform: none; letter-spacing: 0; font-size: 0.76rem; color: #b0b0b6; } .hint { font-size: 0.72rem; color: #96969c; }
  .ss-q { display: inline-grid; place-items: center; width: 16px; height: 16px; margin-left: 5px; padding: 0; border-radius: 50%; border: 1px solid rgba(255,255,255,0.28); background: none; color: #b0b0b6; font-size: 0.66rem; line-height: 1; cursor: pointer; vertical-align: 1px; } .ss-q:hover, .ss-q[aria-expanded="true"] { color: #111; background: #ccc; }
  .ss-tip { display: block; text-transform: none; letter-spacing: 0; font-weight: 400; margin: 4px 0 2px; font-size: 0.74rem; line-height: 1.4; color: #cfcfd4; } .ss-tip[hidden] { display: none; }

  /* the playlist */
  #app > #songCol { flex-grow: 1.45; } #songCol > #songList { display: flex; flex-direction: column; max-height: 62vh; }
  .sl-find { display: flex; gap: 8px; margin-bottom: 6px; } .sl-find input { flex: 1; min-width: 0; height: 34px; box-sizing: border-box; padding: 0 10px; background: #0d0d0f; color: #eee; border: 1px solid rgba(255,255,255,0.18); border-radius: 8px; font-size: 0.84rem; }
  .sl-head { display: flex; align-items: center; gap: 8px; padding: 0 10px 4px; border-bottom: 1px solid rgba(255,255,255,0.1); } .sl-head button { background: none; border: 0; padding: 4px 0; color: #96969c; font-size: 0.72rem; cursor: pointer; text-align: right; white-space: nowrap; } .sl-head button:hover { color: #fff; } .sl-head button[aria-pressed="true"] { color: #0f8; }
  .sl-head .n { flex: 1; text-align: left; } .sl-head .b, .song-item .sl-b { width: 38px; } .sl-head .k, .song-item .sl-k { width: 34px; } .sl-head .t { width: 40px; } .sl-head .end { width: var(--sl-end, 0px); flex: none; }
  #songList .song-item { flex: none; min-height: 40px; padding: 5px 10px; box-sizing: border-box; border-radius: 6px; } #songList .song-item[hidden] { display: none; } #songList .song-name { flex: 1; font-size: 0.86rem; color: #e8e8ea; } #songList .song-item.playing { font-weight: inherit; } #songList .song-item.playing .song-name { font-weight: 700; color: #0f8; }
  .song-item .sl-b, .song-item .sl-k { flex: none; text-align: right; font-size: 0.78rem; font-variant-numeric: tabular-nums; color: #c4c4c8; } .song-item .sl-k.near { color: #0f8; } #songList .song-duration { width: 40px; min-width: 40px; margin: 0; text-align: right; font-size: 0.78rem; color: #a0a0a6; }
  #songList { scrollbar-width: thin; scrollbar-color: rgba(255,255,255,0.25) transparent; }
  @media (hover: hover) { #songList .song-split { opacity: 0; margin-left: -30px; } #songList .song-item:hover .song-split, #songList .song-split:focus-visible { opacity: 1; margin-left: 0; } }
  #songList.sorted .song-handle { visibility: hidden; pointer-events: none; } .sl-none { padding: 14px 10px; color: #96969c; font-size: 0.8rem; } .sl-none[hidden] { display: none; }
  #songCol { container-type: inline-size; } @container (max-width: 400px) { #songList .stem-slots { display: none; } .song-item .sl-b, .sl-head .b { width: 32px; } #songList .song-item { gap: 6px; padding: 5px 6px; } .sl-head { gap: 6px; padding: 0 6px 4px; } }
  details.ss-more { margin-top: 6px; } details.ss-more > summary { cursor: pointer; font-size: 0.76rem; color: #b0b0b6; padding: 6px 0; } details.ss-more > summary:hover { color: #fff; }

  @media (max-width: 1100px) { #nowBar { grid-template-columns: auto minmax(0, 1fr) minmax(120px, 190px); } #nowBar #progressRow { grid-column: 1 / -1; } #nowBar #volumeRow { grid-column: 3; grid-row: 1; } }
  @media (max-width: 899px) {
    #nowBar { grid-template-columns: minmax(0, 1fr) auto; padding: 8px 10px 6px; gap: 6px 10px; } .nb-song { grid-column: 1; grid-row: 1; } #nowBar #transportBar { grid-column: 2; grid-row: 1; } #nowBar #volumeRow { grid-column: 1 / -1; grid-row: auto; }
    .nb-title { font-size: 0.95rem; } .nb-stem { min-width: 92px; } .stem-grid { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
    #nowBar #transportBar .tport-btn { padding: 6px; } #nowBar #stopBtn, #nowBar #recordBtn { display: none; }
    body.nb-stems-off .nb-stems { display: none; }
  }
  @media (pointer: coarse) { .sc-pick select, .sc-more { height: 36px; } .ss-list { height: 40px; } .ss-q { width: 22px; height: 22px; } #songList .song-item { min-height: 46px; } }
  `;
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const set = (e, t) => { if (e.textContent !== t) e.textContent = t; };
  const cls = (e, c, on) => { if (e.classList.contains(c) !== !!on) e.classList.toggle(c, !!on); };
  const tip = (e, t) => { if (e.title !== t) e.title = t; };
  const isOpen = (e) => { if (document.activeElement !== e) return false; try { return e.matches(':open'); } catch (x) { return false; } };
  const word = { vocals: 'vocals', drums: 'drums', bass: 'bass', guitar: 'guitar', piano: 'piano', other: 'melody' };
  const UNDER = { guitar: 'other', piano: 'other', kick: 'drums', snare: 'drums', toms: 'drums', hihat: 'drums', ride: 'drums', crash: 'drums' };
  const PARTS = new Set(['kick', 'snare', 'toms', 'hihat', 'ride', 'crash']);
  const style = () => { if (document.getElementById('ssStageCss')) return; const s = h('style', '', CSS); s.id = 'ssStageCss'; document.head.append(s); };

  /* ---- a row of buttons as a list ---- */

  const lists = new WeakMap();
  function asList(row, label) {
    if (!row || lists.has(row)) return lists.get(row) || null;
    style(); const sel = h('select', 'ss-list'); if (label) sel.setAttribute('aria-label', label); let sig = '', due = false;
    const sync = () => {
      due = false; const all = [...row.querySelectorAll('button')].filter((b) => !b.hidden), on = all.findIndex((b) => b.classList.contains('active')), s = all.map((b) => b.dataset.value + '\t' + b.textContent + '\t' + b.disabled + '\t' + b.title).join('\n');
      if (s !== sig) { sig = s; sel.textContent = ''; const none = new Option('Choose…', '-'); none.hidden = true; sel.append(none); for (const [i, b] of all.entries()) { const o = new Option(b.textContent.trim(), String(i)); o.disabled = b.disabled; o.title = b.title; sel.append(o); } }
      const v = on < 0 ? '-' : String(on); if (sel.value !== v) sel.value = v; const b = all[on]; tip(sel, b ? b.title : '');
    };
    const soon = () => { if (!due) { due = true; queueMicrotask(sync); } };
    sel.addEventListener('change', () => { const b = [...row.querySelectorAll('button')].filter((x) => !x.hidden)[Number(sel.value)]; if (b) b.click(); soon(); });
    new MutationObserver(soon).observe(row, { childList: true, subtree: true, attributes: true, characterData: true, attributeFilter: ['class', 'hidden', 'disabled', 'title'] });
    row.classList.add('ss-under'); row.before(sel); sync(); lists.set(row, sel); return sel;
  }

  /* ---- labels that explain too much at once ---- */

  function tidy(root) {
    style();
    for (const l of root.querySelectorAll('.field-label, .panel-title')) {
      if (l.id || l.children.length || l.dataset.tidy) continue; const m = /^(.{2,60}?)(?:\s+—\s+(.+)|\s+\((.{12,})\))$/s.exec(l.textContent.trim().replace(/\s+/g, ' ')); if (!m) continue;
      const more = (m[2] || m[3]).trim(); l.dataset.tidy = '1'; l.textContent = m[1];
      const q = h('button', 'ss-q', '?'), t = h('span', 'ss-tip', more[0].toUpperCase() + more.slice(1)); q.type = 'button'; q.title = more; q.setAttribute('aria-label', 'What is this?'); q.setAttribute('aria-expanded', 'false'); t.hidden = true;
      q.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); t.hidden = !t.hidden; q.setAttribute('aria-expanded', String(!t.hidden)); }); l.append(q, t);
    }
  }

  /* ---- what moves a stem, as one choice ---- */
  // p: ctl, spatial (by stem), put(stem, param, value), control(stem, 'phone'|'cam'|'spatial'|null), arm(stem), fft(st), preset(st): the
  // shares they have in it, beats(stem): Beat steps were chosen, settings(stem, mode): its menu
  function motionKit(p) {
    const ON = 0.005;
    return {
      of(s) {
        const c = p.ctl[s]; if (c !== 'spatial') return c || 'none'; const st = p.spatial[s], f = p.fft(st) > ON, q = p.preset(st) > ON;
        return f && q ? 'mixed' : q ? (st.presetMode >= 0.5 ? 'sine' : 'circle') : f ? 'fft' + st.fftMode : 'none';
      },
      set(s, v) {
        if (v === 'mixed') return;
        if (v === 'none' || v === 'phone' || v === 'cam') p.control(s, v === 'none' ? null : v);
        else {
          p.control(s, 'spatial'); p.put(s, 'blendMode', 0);
          if (v.startsWith('fft')) { const m = Number(v.slice(3)); p.put(s, 'fftMode', m); p.put(s, 'blendWeights2', [1, 0]); if (m === 6) p.beats(s); } else { p.put(s, 'presetMode', v === 'sine' ? 1 : 0); p.put(s, 'blendWeights2', [0, 1]); }
        }
        if (v !== 'none') p.arm(s);                      // choosing what moves it is asking to hear it move
        p.settings(s, v === 'phone' || v === 'cam' ? v : 'spatial', v === 'phone' || v === 'cam');
      },
    };
  }

  /* ---- what a stem plays, as one choice ---- */
  // p: isInput(s), device(s): the value of the sound input it is on, or '', devices(s) [{ value, label }], setDevice(s, value or ''),
  // link(s) { title, ready, playing } or null, playLink(s, on), instrument(s): its number, setInstrument(s, id), instruments [{ id, name }],
  // fed(s): what a song's stem gets in place of the song, or '', deck(s): a deck plays there, settings(s): the menu with channels and link, find() or null: ask for the sound inputs
  function inputKit(p) {
    return {
      list(s) {
        const dev = p.devices(s).map((d) => ({ value: 'dev:' + d.value, label: d.label, group: p.isInput(s) ? 'Sound inputs' : 'Mix in a sound input' })), more = p.find && p.find.wanted() ? [{ value: 'find', label: p.find.label(), group: p.isInput(s) ? 'Sound inputs' : 'Mix in a sound input' }] : [];
        if (!p.isInput(s)) return [{ value: 'none', label: (p.fed && p.fed(s)) || 'The song' }, ...dev, ...more];
        const l = p.link(s) || {};
        return [{ value: 'none', label: 'Nothing' }, { value: 'deck', label: 'The Decks', hidden: true }, { value: 'link', label: l.ready ? 'Link: ' + (l.title || 'online audio') : 'A link (YouTube…)' }, ...p.instruments.filter((x) => x.id).map((x) => ({ value: 'inst:' + x.id, label: x.name, group: 'Play an instrument' })), ...dev, ...more];
      },
      of(s) { const l = p.isInput(s) && p.link(s), i = p.isInput(s) && p.instrument(s); return l && l.playing ? 'link' : i ? 'inst:' + i : p.device(s) !== null ? 'dev:' + p.device(s) : p.isInput(s) && p.deck(s) ? 'deck' : 'none'; },
      set(s, v) {
        if (v === 'find') return p.find.ask(); if (v === 'deck') return;
        const l = p.isInput(s) && p.link(s); if (v === 'link' && !(l && l.ready)) return p.settings(s);       // nothing loaded yet: there it is pasted
        // One thing at a time: what was on goes when the new one is on.
        const want = v.startsWith('dev:') ? v.slice(4) : null; if (v === 'link') p.playLink(s, true); if (p.isInput(s)) { const i = v.startsWith('inst:') ? Number(v.slice(5)) : 0; if (i !== p.instrument(s)) p.setInstrument(s, i); }
        if (want !== null || p.device(s) !== null) p.setDevice(s, want); if (l && l.playing && v !== 'link') p.playLink(s, false);
      },
    };
  }

  // What to say of the file that the separator hears (layers.js FileSource view), or null: nothing special. [text, problem]
  function fileText(file, v, taken) {
    if (!file) return ['Pick a song below: it is separated while it plays.', false];
    if (!taken) return null;
    if (v.state === 'error') return ['“' + file.title + '” cannot be played: ' + v.error, true];
    if (v.state !== 'ready') return [v.say || 'Preparing “' + file.title + '”…', false];
    if (v.along && v.here === false) return ['“' + file.title + '” has nothing at this place of the song, so the song’s own stems play.', false];
    return null;
  }

  /* ---- a song that is not split, picked out of the music folder ---- */
  // p: list(q) async: music.js list(), choose({ name, title }), folder: { label(m), open() }. picker.refresh(name): the one that is chosen
  function filePicker(p) {
    style(); const el = h('div', 'fp'), q = h('input'), box = h('div', 'fp-list'), more = h('div', 'hint'), f = h('button', 'seg-btn'); let at = '', ask = 0, soon = 0, seen = false;
    q.type = 'search'; q.placeholder = 'Find a song in your music folder'; q.setAttribute('aria-label', 'Find a file to separate'); box.setAttribute('role', 'listbox'); box.setAttribute('aria-label', 'Files'); f.type = 'button'; el.append(q, box, more, f);
    const mark = () => { for (const b of box.children) { const on = b.dataset.name === at; cls(b, 'on', on); b.setAttribute('aria-selected', String(on)); } };
    async function load() {
      const n = ++ask; let m; try { m = await p.list(q.value.trim()); } catch (e) { m = { songs: [], total: 0, all: 0, folders: [] }; } if (n !== ask) return; seen = true; box.textContent = '';
      for (const s of m.songs.slice(0, 60)) { const b = h('button', '', s.title); b.type = 'button'; b.dataset.name = s.name; b.setAttribute('role', 'option'); if (s.folder) b.append(h('span', '', s.folder)); tip(b, s.title); b.addEventListener('click', () => { at = s.name; mark(); p.choose({ name: s.name, title: s.title }); }); box.append(b); }
      box.hidden = !m.songs.length; const t = !m.all ? (m.scanning ? 'Looking through the folder…' : 'No music folder is open yet.') : !m.total ? 'No song by that name.' : m.total > 60 ? `60 of ${m.total}: type a few letters of the name.` : ''; set(more, t); more.hidden = !t; set(f, p.folder.label(m)); mark();
    }
    q.addEventListener('input', () => { clearTimeout(soon); soon = setTimeout(load, 200); }); f.addEventListener('click', () => p.folder.open());
    return { el, load, refresh: (name) => { if (name !== at) { at = name; mark(); } if (!seen && el.offsetParent) load(); } };
  }

  /* ---- the stage ---- */


  function create(host) {
    style();
    const cards = {}, chips = {}, el = h('div'), title = h('div', 'nb-title'), facts = h('div', 'nb-facts'), bpm = h('b'), key = h('span'), more = h('span'), stems = h('div', 'nb-stems'), song = h('div', 'nb-song');
    let lib = {}, asked = 0, sort = { by: 'mine', down: false };
    el.id = 'nowBar'; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Now playing'); facts.append(bpm, key, more); song.append(title, facts);
    // Every stem at once onto one layer.
    const LAYERS = [['song', 'Song'], ['live', 'Live']], lay = h('div', 'nb-lay'), layAll = {}; lay.append(h('i', '', 'All stems'));
    for (const [to, name] of LAYERS) { const b = layAll[to] = h('button', '', name); b.type = 'button'; b.title = to === 'song' ? 'Every stem from the song, on the next bar' : 'Vocals, drums, bass and other from the live separator, on the next bar'; b.addEventListener('click', () => { host.setLayer(host.layers().stems, to); soon(); }); lay.append(b); } stems.append(lay);
    const got = (id) => document.getElementById(id); el.append(got('transportBar'), song, got('progressRow'), got('volumeRow'), stems); document.body.insertBefore(el, got('app'));
    new ResizeObserver(() => document.documentElement.style.setProperty('--bar', (el.offsetHeight ? el.offsetHeight : 0) + 'px')).observe(el);

    // What a stem plays, in words: { what, how, kind: 'song' | 'other' | 'none', quiet, warn }
    function heard(s) {
      const n = host.now(), v = host.decks(), d = v && v.on && v.decks, isIn = host.isInput(s), why = host.absent(s), extra = host.sources(s), base = PARTS.has(s) ? 'drums' : s, L = host.layers(); let what = '', how = '', kind = 'none', quiet = false, warn = false;
      const at = isIn && d ? { input1: d[0], input2: d[1] }[s] : null;
      if (at && at.name) { what = at.title; kind = 'other'; const of = at.stems.length >= 6 ? 'the whole song' : at.stems.map((x) => word[x] || x).join(' + '); how = at.state !== 'ready' ? at.say || 'being prepared…' : at.heard ? of + ', from the Decks' : of + ', comes in later'; quiet = !at.heard; }
      else if (!isIn && L.on[s] === 'live') { what = L.source || 'Live separator'; how = L.quiet ? 'live: no sound comes in' : 'taken apart live'; kind = 'other'; quiet = !!L.quiet; }
      else if (!isIn && !why && L.on[UNDER[s]] === 'live') { what = host.title(UNDER[s]) + ' has it'; how = 'the live separator does not part it'; quiet = true; }
      else if (!isIn && !why && n.title) {
        const w = host.dj(), j = w && w.stems && w.stems.find((x) => x.stem === base); what = j && j.from ? j.from : n.title; kind = j && j.from && j.from !== n.title ? 'other' : 'song'; how = j && j.to && j.to !== j.from ? '→ ' + j.to : n.playing ? '' : 'paused'; quiet = !n.playing;
        const by = d && n.playing && d.find((x) => x.heard && x.duck && x.stems.includes(base)); if (by) { how = 'silent: ' + by.title + ' plays its ' + word[base]; quiet = warn = true; }
      }
      if (extra.length) { const t = extra.map((x) => x.name).join(' + '); if (what) how = (how ? how + ' · ' : '') + '+ ' + t; else { what = t; kind = 'other'; how = { device: 'live input', link: 'online audio', synth: 'instrument' }[extra[0].kind] || ''; } quiet = false; }
      if (!what) { what = isIn ? 'Nothing yet' : why || 'No song loaded'; how = isIn ? 'choose an input below' : ''; quiet = true; }
      else if (host.muted(s)) { how = 'muted'; quiet = warn = true; } else if (host.silent(s)) { how = 'silent: another stem is on solo'; quiet = warn = true; }
      return { what, how, kind, quiet, warn };
    }

    /* the lower half of a card */
    const pick = (what, name) => `<div class="sc-pick"><label>${name}</label><select class="${what}-pick" aria-label="${name}"></select><button type="button" class="sc-more ${what}-more" title="${{ input: 'Volume, channels, a link…', motion: 'Speed, smoothing, sound events…', effect: 'Amount, and what turns its knob…' }[what]}" aria-label="${name} settings">${DOTS}</button></div>`;
    const foot = () => pick('input', 'Input') + pick('motion', 'Motion') + pick('effect', 'Effect');
    function bind(s, card) {
      const q = (c) => card.querySelector(c), k = cards[s] = { card, now: q('.sc-now'), what: q('.sc-now b'), how: q('.sc-now span') };
      if (host.layers().stems.includes(s)) {
        const box = h('div', 'sc-lay'); box.setAttribute('role', 'group'); box.setAttribute('aria-label', host.title(s) + ': what it plays'); k.lay = {};
        for (const [to, name] of [['song', 'Song'], ['live', 'Live']]) { const b = h('button'), t = h('span'); b.type = 'button'; b.dataset.layer = to; b.append(h('b', '', name), t); b.addEventListener('click', (e) => { e.stopPropagation(); host.setLayer([s], to); soon(); }); box.append(b); k.lay[to] = { b, t }; }
        k.now.after(box);
      }
      for (const w of ['input', 'motion', 'effect']) {
        k[w] = q(`.${w}-pick`); k[w + 'More'] = q(`.${w}-more`); k[w + 'More'].addEventListener('click', () => host.open(s, w)); k[w].setAttribute('aria-label', host.title(s) + ': ' + w);
      }
      for (const [g, list] of MOTIONS) { const box = g ? h('optgroup') : k.motion; if (g) { box.label = g; k.motion.append(box); } for (const [v, t] of list) box.append(new Option(t, v)); }
      const mixed = new Option('Sound + by itself', 'mixed'); mixed.hidden = true; k.motion.append(mixed);
      for (const x of host.effects) k.effect.append(new Option(x.id ? x.name : 'None', String(x.id)));
      k.motion.addEventListener('change', () => { host.setMotion(s, k.motion.value); soon(); }); k.effect.addEventListener('change', () => { host.setEffect(s, Number(k.effect.value)); soon(); });
      k.input.addEventListener('change', () => { host.setInput(s, k.input.value); soon(); });
    }
    function inputsOf(s, k) {
      if (document.activeElement === k.input && isOpen(k.input)) return;
      const list = host.inputs(s), cur = host.input(s), sig = JSON.stringify(list); if (sig !== k.sig) { k.sig = sig; k.input.textContent = ''; const groups = {}; for (const o of list) { let box = k.input; if (o.group) { box = groups[o.group]; if (!box) { box = groups[o.group] = h('optgroup'); box.label = o.group; k.input.append(box); } } const x = new Option(o.label, o.value); x.hidden = !!o.hidden; box.append(x); } }
      if (k.input.value !== cur) k.input.value = cur; cls(k.input, 'on', cur !== list[0].value); const o = k.input.selectedOptions[0]; tip(k.input, o ? o.textContent : '');
    }
    // At once after a quiet moment; while stems move, the pages say so with every step (20 a second): then seven times a second.
    let due = false, drawn = 0; const soon = () => { if (due) return; due = true; const go = () => requestAnimationFrame(() => { due = false; drawn = performance.now(); draw(); bar(); }), wait = drawn + 140 - performance.now(); if (wait > 0) setTimeout(go, wait); else go(); };
    const WHY = { starting: 'the separator starts…', preparing: 'the file is prepared…', silent: 'waits for sound…', stopped: 'the separator stopped', bar: 'on the next bar' };
    function layer(s, at) {
      const L = host.layers(), n = host.now();
      for (const to in at) {
        const { b, t } = at[to], on = L.on[s] === to, next = L.wait[s] === to; cls(b, 'on', on); cls(b, 'next', next); if (b.getAttribute('aria-pressed') !== String(on)) b.setAttribute('aria-pressed', String(on));
        const own = to === 'song' ? n.title || 'no song' : L.source || 'choose a source'; set(t, next ? (to === 'live' && WHY[L.why]) || 'on the next bar' : own);
        tip(b, (to === 'song' ? 'The song\u2019s own ' + (word[s] || s) + ': ' : 'The ' + (word[s] || s) + ' out of the live separator: ') + own + (on ? ' (heard now)' : next ? ' (comes next)' : ''));
      }
    }
    function draw() {
      for (const s of host.stems) {
        const k = cards[s]; if (!k || k.card.hidden) continue; const x = heard(s);
        set(k.what, x.what); set(k.how, x.how || (x.kind === 'song' ? 'its own ' + (word[s] || s) : '')); tip(k.now, x.what + (x.how ? ' — ' + x.how : '')); cls(k.now, 'off', x.quiet); cls(k.now, 'warn', x.warn);
        if (k.lay) layer(s, k.lay);
        const m = host.motion(s); if (k.motion.value !== m && !isOpen(k.motion)) k.motion.value = m; cls(k.motion, 'on', m !== 'none');
        for (const w of ['input', 'motion', 'effect']) cls(k[w + 'More'], 'open', host.opened(s, w));
        const e = String(host.effect(s)); if (k.effect.value !== e && !isOpen(k.effect)) k.effect.value = e; cls(k.effect, 'on', e !== '0'); inputsOf(s, k);
      }
    }

    /* the bar */
    const round = (v) => (Math.round(v * 10) / 10).toString();
    function bar() {
      const n = host.now(), v = host.decks(), f = lib[n.name] || {}, live = v && v.song && v.song.name === n.name && v.beat && !v.beat.at ? 60 / v.beat.P : null, t = live || f.bpm, w = host.dj();
      set(title, n.title || (n.sep ? 'Live separate' : 'No song loaded')); tip(title, n.title || ''); set(bpm, n.title && t ? (!live && f.loose ? '~' : '') + round(t) + ' BPM' : ''); bpm.hidden = !bpm.textContent;
      const c = f.camelot || (live && v.camelot) || '', kn = f.key || (live && v.key) || ''; set(key, n.title && c ? 'Key ' + c + (kn ? ' (' + kn + ')' : '') : ''); key.hidden = !key.textContent;
      const next = w && w.next ? 'next: ' + w.next.title : ''; set(more, n.loading !== null && n.loading !== undefined ? 'loading ' + Math.round(n.loading * 100) + '%' : !n.title ? (n.sep ? 'takes the sound that comes in apart' : 'pick one from Songs') : [n.playing ? '' : 'paused', w && w.mixing ? 'mixing' : '', next].filter(Boolean).join(' · '));
      const L = host.layers(); for (const to in layAll) { const b = layAll[to], on = L.stems.every((s) => L.on[s] === to); cls(b, 'on', on); cls(b, 'next', L.stems.some((s) => L.wait[s] === to)); b.setAttribute('aria-pressed', String(on)); }
      let shown = 0;
      for (const s of host.stems) {
        const x = host.absent(s) && !(host.isInput(s)) ? null : heard(s), on = x && x.kind !== 'none'; let k = chips[s]; if (!on) { if (k) k.b.hidden = true; continue; } shown++;
        if (!k) { const b = h('button', 'nb-stem'); b.type = 'button'; b.style.setProperty('--c', host.colour(s)); k = chips[s] = { b, n: h('b', '', host.title(s)), t: h('span'), i: h('i') }; b.append(k.n, k.t, k.i); b.addEventListener('click', () => go(s)); const after = host.stems.slice(0, host.stems.indexOf(s)).reverse().map((q) => chips[q] && chips[q].b).find(Boolean); if (after) after.after(b); else stems.prepend(b); }
        k.b.hidden = false; const same = x.kind === 'song' && x.what === n.title; set(k.t, same ? x.how || 'this song' : x.quiet && x.warn ? x.how : x.what); tip(k.b, `${host.title(s)}: ${x.what}${x.how ? ' — ' + x.how : ''}`); cls(k.b, 'quiet', x.quiet); cls(k.b, 'other', x.kind === 'other' && !x.quiet);
      }
      stems.hidden = !shown;
    }
    function go(s) { if (host.show) host.show(s); const c = cards[s] && cards[s].card; if (!c) return; c.scrollIntoView({ block: 'center', behavior: 'smooth' }); c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1200); }
    function levels() { for (const s in chips) { const k = chips[s]; if (k.b.hidden) continue; const l = Math.round(host.level(s) * 50) / 50; if (k.l !== l) { k.l = l; k.i.style.transform = `scaleX(${l})`; } } }

    /* the playlist */
    const listEl = got('songList'), find = h('div', 'sl-find'), input = h('input'), head = h('div', 'sl-head'), none = h('div', 'sl-none', 'No song by that name.'), cols = {}; input.type = 'search'; input.placeholder = 'Find a song'; input.setAttribute('aria-label', 'Find a song'); find.append(input); none.hidden = true;
    for (const [c, by, t, why] of [['n', 'title', 'Title', 'Sort by name'], ['b', 'bpm', 'BPM', 'Sort by tempo'], ['k', 'key', 'Key', 'Sort by key (Camelot: neighbours go together)'], ['t', 'duration', 'Time', 'Sort by length']]) {
      const b = cols[by] = h('button', c, t); b.type = 'button'; b.title = why + '. Again: the other way round, then your own order'; b.dataset.t = t; b.addEventListener('click', () => { sort = sort.by !== by ? { by, down: false } : !sort.down ? { by, down: true } : { by: 'mine', down: false }; order(); }); head.append(b);
    }
    head.append(h('span', 'end')); listEl.before(find, head); listEl.after(none); input.addEventListener('input', () => order());
    function columns(row, name) { const b = h('span', 'sl-b'), k = h('span', 'sl-k'); row.dataset.song = name; row.append(b, k); fill(row); }
    function fill(row) { const f = lib[row.dataset.song] || {}, b = row.querySelector('.sl-b'), k = row.querySelector('.sl-k'); if (!b) return; set(b, f.bpm ? (f.loose ? '~' : '') + Math.round(f.bpm) : '–'); tip(b, f.loose ? 'About ' + f.bpm + ' BPM: it has no steady tempo' : f.bpm ? f.bpm + ' BPM' : 'Tempo not known yet: songs are listened to one after the other'); set(k, f.camelot || '–'); tip(k, f.key ? f.key + (f.near ? ': goes with the key of the song that plays' : '') : ''); cls(k, 'near', f.near); }
    const camel = (c) => (c ? parseInt(c, 10) * 2 + (/B$/.test(c) ? 1 : 0) : null);
    // The rows stay where they are in the page (others count on that): only the order they are shown in changes.
    function order() {
      const q = input.value.trim().toLowerCase(), info = new Map(host.songs().map((s) => [s.name, s])), rows = [...listEl.querySelectorAll('.song-item')]; let shown = 0;
      const val = (r) => { const s = info.get(r.dataset.song) || {}, f = lib[r.dataset.song] || {}; return sort.by === 'title' ? (s.title || '').toLowerCase() : sort.by === 'duration' ? s.duration || null : sort.by === 'bpm' ? f.bpm || null : camel(f.camelot); };
      for (const r of rows) { const s = info.get(r.dataset.song), hit = !q || (s && s.title.toLowerCase().includes(q)); r.hidden = !hit; if (hit) shown++; r.style.order = ''; }
      if (sort.by !== 'mine') rows.map((r, i) => [r, val(r), i]).sort((a, b) => (a[1] === null) - (b[1] === null) || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) * (sort.down ? -1 : 1) || a[2] - b[2]).forEach(([r], i) => { r.style.order = String(i); });
      cls(listEl, 'sorted', sort.by !== 'mine' || !!q); none.hidden = !rows.length || !!shown;
      for (const by in cols) { cols[by].setAttribute('aria-pressed', String(sort.by === by)); set(cols[by], cols[by].dataset.t + (sort.by === by ? (sort.down ? ' ↓' : ' ↑') : '')); }
    }
    function listed() { const on = host.songs().length > 0; head.style.display = find.style.display = on ? '' : 'none'; const r = listEl.querySelector('.song-item'), d = r && r.querySelector('.song-duration'); if (d && r.offsetWidth) { const e = head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight) - d.getBoundingClientRect().right - parseFloat(getComputedStyle(head).columnGap); head.style.setProperty('--sl-end', Math.max(0, e) + 'px'); head.lastChild.style.marginLeft = Math.min(0, e) + 'px'; } order(); factsSoon(); }
    let factsDue = 0; const factsSoon = () => { clearTimeout(factsDue); factsDue = setTimeout(facts_, 250); };
    async function facts_() { const n = ++asked; try { const x = await host.library(); if (n !== asked) return; lib = x || {}; } catch (e) { return; } for (const r of listEl.querySelectorAll('.song-item')) fill(r); if (sort.by === 'bpm' || sort.by === 'key') order(); bar(); }
    return { foot, bind, cards: soon, bar: soon, levels, columns, listed, facts: factsSoon, heard, el, get lib() { return lib; } };
  }
  window.SSStage = { create, filePicker, fileText, motionKit, inputKit, asList, tidy, MOTIONS, now: '<div class="sc-now"><b></b><span></span></div>' };
})();
