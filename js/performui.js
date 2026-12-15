// The Perform window: the whole stage on one screen, played like an instrument. One file for both
// pages (the rig loads it from /shared/performui.js), so the two cannot drift apart. What the buttons
// do is in perform.js; here is only the window: a round stage with every stem where it is heard, three
// sliders under it, the pads beside it and the master at the far side.
//
//   const win = SSPerformUI.create(page);   app.appendChild(win.el);   win.open(); win.close();
//   win.note             a line for the page's main window: what Perform is doing while this screen is closed
//   win.state(perf)      the settings as they are: perform.js's plus { clock: { bpm, from, beat }, dist }
//   win.refresh()        stems, presets, song or Live separate changed
//
// `page` is what differs between the two pages:
//   stems()              the stems there are now: [{ name, title, short, colour, az, width, level, muted, solo, armed }]
//                        (Perform leaves an unarmed stem alone: it is drawn as a ring, not a dot)
//   send(patch)          a change for perform.js: the rig's bridge applies it, or this page's motion.js
//   place(stem, az)      put a stem somewhere, as dragging it on the radar does
//   mute(stems, on)      solo(stems, on)
//   presets()            [{ n, name, on }]      preset(n) loads one      unsaved() whether that loses changes
//   master()             0..1                   setMaster(v)
//   song()               { title, playing }     play()  prev()  next()
//   live()               null where there is none, else { on, text, problem }      openLive()
//   output()             'stereo' | 'quad' | '5.1'
//   colours              { drums, bass, vocals, other }
//   show()               open this screen        busy()    win.busy has changed: Perform does something to the stems, or no longer
//   toast(text)
(function () {
  'use strict';
  const P = window.SSPerform;
  const HOLD_MS = 350;          // a pad held this long is on only while it is held
  const TOUCH_MS = 70;          // a finger gets this long to turn out to be scrolling
  const RAD = Math.PI / 180;
  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const pref = (k, d) => { try { const v = localStorage.getItem('spatialstage.perform.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem('spatialstage.perform.' + k, JSON.stringify(v)); } catch (e) {} };

  const ICON = {
    mine: '<circle cx="12" cy="8" r="3.4"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>',
    front: '<path d="M3 5h18l-3.5 6.5h-11z"/><circle cx="12" cy="18" r="1.7"/>',
    waves: '<path d="M3 9c3-4.5 6 4.5 9 0s6 4.5 9 0M3 16c3-4.5 6 4.5 9 0s6 4.5 9 0"/>',
    voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
    around: '<circle cx="12" cy="12" r="8" stroke-dasharray="2.8 3.5"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="4" r="2" fill="currentColor"/>',
    beat: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5" fill="currentColor"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    space: '<circle cx="12" cy="12" r="4.3"/><ellipse cx="12" cy="12" rx="10" ry="3.5" transform="rotate(-24 12 12)"/>',
    upmix: '<rect x="7" y="3.5" width="3.5" height="5" rx="1"/><rect x="13.5" y="3.5" width="3.5" height="5" rx="1"/><circle cx="12" cy="15" r="1.6"/><path d="M6.5 11.5c-2.6 1.6-3.4 4.6-2 7.5M17.5 11.5c2.6 1.6 3.4 4.6 2 7.5M8 20.5h8"/>',
    chase: '<circle cx="4.8" cy="14.5" r="1.3"/><circle cx="6.2" cy="8" r="1.8"/><circle cx="12" cy="4.8" r="2.3"/><path d="M17.2 6.8a8 8 0 0 1 1 10.7M18.2 17.5l.5-4M18.2 17.5l-3.9-1"/>',
    spin: '<path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20.5 3.5v4.7h-4.7"/>',
    scatter: '<circle cx="12" cy="12" r="1.7"/><path d="M12 7V3.5M12 20.5V17M7 12H3.5M20.5 12H17M8.5 8.5 6 6M18 18l-2.5-2.5M15.5 8.5 18 6M6 18l2.5-2.5"/>',
    wide: '<path d="M12 6v12M9 12H3l3-3M3 12l3 3M15 12h6l-3-3M21 12l-3 3"/>',
    build: '<path d="M4 20v-3M9.3 20v-6M14.6 20V10M20 20V4.5"/>',
    sway: '<path d="M4 9c4 7.5 12 7.5 16 0M4 9l.3 4.3M4 9l4.1 1.2M20 9l-.3 4.3M20 9l-4.1 1.2"/>',
    cross: '<path d="M3.5 8.5h16.5l-3.5-3.5M20.5 15.5H4l3.5 3.5"/>',
    jump: '<circle cx="4.5" cy="18" r="1.5"/><path d="M5 14.5c1.5-7.5 8.5-9.5 13.7-3.7M19 6v5h-5"/>',
    prev: '<path d="M18 6v12l-9-6zM6.5 6v12" fill="currentColor"/>',
    next: '<path d="M6 6v12l9-6zM17.5 6v12" fill="currentColor"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M7 5.5h3.6v13H7zM13.4 5.5H17v13h-3.6z" fill="currentColor" stroke="none"/>',
    spring: '<path d="M8 4 4 8l4 4M4 8h9a5.5 5.5 0 0 1 0 11H8"/>',
  };
  const SCENE_NAME = { mine: 'My motion', front: 'Front', waves: 'Waves', voice: 'Voice', around: 'Around', beat: 'Beat', space: 'Space', chase: 'Chase', upmix: 'Upmix' };
  const PAD_NAME = { spin: 'Spin', scatter: 'Scatter', wide: 'Wide', build: 'Build', sway: 'Sway', cross: 'Cross', jump: 'Jump' };
  const GROUP_NAME = { drums: 'Drums', bass: 'Bass', vocals: 'Vocals', other: 'Other' };
  const ALL_KEYS = ['Q', 'W', 'E', 'R'];
  const FADES = [0, 1, 3, 8];
  const SPEED_NAME = ['÷4', '÷2', '×1', '×2', '×4'];      // speed -2..2
  const FROM = { live: 'live', song: 'song', tap: 'tapped', free: 'free' };

  const CSS = `
  #app > #performCol { flex: 1 1 0; padding: 12px; min-height: calc(100vh - 20px); min-height: calc(100dvh - 20px); overflow: hidden; }
  #app.performing > .panel:not(#performCol):not(#sideCol) { display: none; }
  #app > #performCol > .pf { flex: 1 1 auto; }
  .pf { --line: rgba(255,255,255,0.1); display: grid; gap: 12px 16px; min-height: 0; -webkit-touch-callout: none;
        grid-template: "head head head" auto "left pads master" minmax(0, 1fr) / minmax(260px, 1fr) minmax(340px, 1.08fr) 58px; }
  .pf.swap { grid-template: "head head head" auto "master pads left" minmax(0, 1fr) / 58px minmax(340px, 1.08fr) minmax(260px, 1fr); }
  .pf button { font-family: inherit; }
  .pf svg { width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; flex: none; }
  .pf :focus-visible { outline: 2px solid #0f8; outline-offset: 2px; }

  /* top bar */
  .pf-head { grid-area: head; display: flex; align-items: center; gap: 10px 16px; flex-wrap: wrap; padding-bottom: 10px; border-bottom: 1px solid var(--line); min-width: 0; }
  .pf-name { font-size: 0.95rem; font-weight: 800; letter-spacing: 0.14em; color: #eee; }
  .pf-song { display: flex; align-items: center; gap: 4px; min-width: 0; }
  .pf-song button { width: 34px; height: 32px; display: grid; place-items: center; border-radius: 8px; border: 1px solid rgba(255,255,255,0.14); background: rgba(255,255,255,0.06); color: #ddd; cursor: pointer; padding: 0; }
  .pf-song button svg { width: 20px; height: 20px; }
  .pf-song .pf-play { background: #0f8; border-color: #0f8; color: #111; width: 40px; }
  .pf-song span { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.74rem; color: #aaa; margin-left: 6px; }
  .pf-live { display: flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.04);
             color: #aaa; font-size: 0.66rem; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; cursor: pointer; white-space: nowrap; }
  .pf-live i { width: 8px; height: 8px; border-radius: 50%; background: #555; }
  .pf-live.on { border-color: #0f8; color: #0f8; background: rgba(0,255,136,0.1); } .pf-live.on i { background: #0f8; box-shadow: 0 0 8px #0f8; }
  .pf-live.problem { border-color: #f93; color: #fb7; background: rgba(255,153,51,0.12); } .pf-live.problem i { background: #f93; }
  .pf-tempo { display: flex; align-items: center; gap: 8px; }
  .pf-light { width: 14px; height: 14px; border-radius: 50%; background: #333; }
  .pf-light.hit { animation: pf-hit 0.35s ease-out; }
  @keyframes pf-hit { 0% { background: #fff; box-shadow: 0 0 14px #fff; } 100% { background: #333; box-shadow: none; } }
  .pf-bpm { font-size: 1.15rem; font-weight: 800; font-variant-numeric: tabular-nums; color: #eee; min-width: 3.4em; text-align: right; }
  .pf-from { font-size: 0.6rem; color: #8c8c8c; text-transform: uppercase; letter-spacing: 0.05em; min-width: 4.6em; line-height: 1.2; }
  .pf-small { height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: #ccc; cursor: pointer;
              font-size: 0.66rem; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; touch-action: manipulation; }
  .pf-small:active { background: rgba(255,255,255,0.22); }
  .pf-gap { flex: 1; }
  .pf-switch { display: flex; align-items: center; gap: 7px; background: none; border: 0; padding: 4px 0; color: #999; cursor: pointer; font-size: 0.6rem; font-weight: 800; letter-spacing: 0.05em;
               text-transform: uppercase; text-align: right; line-height: 1.15; max-width: 110px; }
  .pf-switch i { flex: none; width: 38px; height: 20px; border-radius: 999px; background: rgba(255,255,255,0.16); position: relative; transition: background 0.15s; }
  .pf-switch i::after { content: ''; position: absolute; left: 2px; top: 2px; width: 16px; height: 16px; border-radius: 50%; background: #ddd; transition: transform 0.15s; }
  .pf-switch.on { color: #eee; } .pf-switch.on i { background: #0f8; } .pf-switch.on i::after { transform: translateX(18px); background: #111; }

  /* stage and sliders */
  .pf-left { grid-area: left; display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 0; }
  .pf-stage { flex: 1 1 auto; min-height: 200px; position: relative; background: #0c0c0c; border-radius: 14px; overflow: hidden; }
  .pf-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: pan-y; }
  .pf-stage.over canvas { cursor: grab; } .pf-stage.drag canvas { cursor: grabbing; }
  .pf-row { display: flex; gap: 8px; align-items: stretch; height: 42px; flex: none; }
  .pf-fader { position: relative; flex: 1; min-width: 0; border-radius: 9px; overflow: hidden; background: rgba(255,255,255,0.07); border: 1px solid rgba(255,255,255,0.12); cursor: pointer; touch-action: pan-y; --v: 0; }
  .pf-fader .fill { position: absolute; left: 0; top: 0; bottom: 0; width: calc(var(--v) * (100% - 14px) + 7px); background: var(--c, #4a90e2); opacity: 0.55; }
  .pf-fader .cap { position: absolute; top: 0; bottom: 0; width: 14px; left: calc(var(--v) * (100% - 14px)); background: #f2f2f2; border-radius: 4px; }
  .pf-fader span { position: absolute; top: 50%; transform: translateY(-50%); font-size: 0.66rem; font-weight: 800; letter-spacing: 0.07em; text-transform: uppercase; color: #fff; text-shadow: 0 1px 3px #000, 0 0 6px #000; pointer-events: none; font-variant-numeric: tabular-nums; }
  .pf-fader .nm { left: 22px; } .pf-fader .vl { right: 22px; }
  .pf-spring { flex: none; width: 54px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.16); background: rgba(255,255,255,0.05);
               color: #a0a0a0; cursor: pointer; font-size: 0.5rem; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; padding: 0; }
  .pf-spring svg { width: 17px; height: 17px; }
  .pf-spring.on { color: #ff8ad4; border-color: rgba(255,138,212,0.7); background: rgba(255,138,212,0.13); }
  .pf-speed { flex: 1; min-width: 0; display: flex; align-items: stretch; border-radius: 9px; overflow: hidden; border: 1px solid rgba(255,255,255,0.12); background: rgba(255,255,255,0.07); }
  .pf-speed b { flex: none; align-self: center; padding: 0 10px 0 22px; font-size: 0.66rem; letter-spacing: 0.07em; text-transform: uppercase; color: #fff; }
  .pf-speed button { flex: 1; border: 0; border-left: 1px solid rgba(255,255,255,0.1); background: none; color: #aaa; font-size: 0.78rem; font-weight: 800; cursor: pointer; touch-action: manipulation; padding: 0; }
  .pf-speed button.on { background: #2f6fbf; color: #fff; }

  /* pads */
  .pf-right { grid-area: pads; display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 0; }
  .pf-title { display: flex; align-items: center; gap: 10px; flex: none; font-size: 0.64rem; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; color: #bbb; white-space: nowrap; }
  .pf-title::before, .pf-title::after { content: ''; height: 1px; background: rgba(255,255,255,0.18); flex: 1; }
  .pf-title small { font-size: 0.56rem; font-weight: 600; letter-spacing: 0.02em; color: #888; text-transform: none; }
  .pf-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: minmax(46px, 1fr); gap: 8px; min-height: 0; }
  .pf-pad { --c: #e8e8e8; position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; min-width: 0; padding: 4px; border-radius: 11px; cursor: pointer;
            border: 1.5px solid rgba(255,255,255,0.25); background: rgba(255,255,255,0.05); color: var(--c); touch-action: manipulation;
            font-size: 0.64rem; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; transition: background 0.08s, color 0.08s; }
  @supports (color: color-mix(in srgb, red, blue)) {
    .pf-pad { border-color: color-mix(in srgb, var(--c) 45%, transparent); background: color-mix(in srgb, var(--c) 10%, #131313); }
    .pf-pad:hover { background: color-mix(in srgb, var(--c) 20%, #131313); }
  }
  .pf-pad svg { width: 28px; height: 28px; }
  .pf-pad.on, .pf-pad.on:hover { background: var(--c); border-color: var(--c); color: #111; box-shadow: 0 0 20px -4px var(--c); }
  .pf-pad.dim { opacity: 0.35; }
  .pf-pad kbd { position: absolute; top: 4px; right: 6px; font-family: inherit; font-size: 0.56rem; font-weight: 700; line-height: 1; opacity: 0.75; }
  .pf-cols { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
  .pf-group { display: flex; flex-direction: column; gap: 4px; min-width: 0; color: var(--c); }
  .pf-group.dim { opacity: 0.4; }
  .pf-group b { font-size: 0.66rem; letter-spacing: 0.1em; text-transform: uppercase; text-align: center; }
  .pf-level { height: 4px; border-radius: 2px; background: rgba(255,255,255,0.09); overflow: hidden; }
  .pf-level i { display: block; height: 100%; width: 100%; transform-origin: left; transform: scaleX(0); background: currentColor; }
  .pf-ms { display: flex; gap: 5px; }
  .pf-ms button { flex: 1; min-width: 0; height: 28px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.05); color: #a8a8a8; font-size: 0.58rem; font-weight: 800; letter-spacing: 0.03em; text-transform: uppercase; cursor: pointer; padding: 0; touch-action: manipulation; }
  .pf-ms .m.on { background: rgba(255,60,60,0.25); border-color: #f55; color: #f99; }
  .pf-ms .s.on { background: rgba(255,208,0,0.22); border-color: #fc0; color: #fc0; }
  .pf-presets { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; flex: none; }
  .pf-presets button { flex: none; max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; height: 34px; padding: 0 13px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.05); color: #ccc;
                       font-size: 0.7rem; font-weight: 700; cursor: pointer; touch-action: manipulation; }
  .pf-presets button.on { border-color: #0f8; color: #0f8; background: rgba(0,255,136,0.12); }
  .pf-presets button.sure { border-color: #fb7; color: #fb7; background: rgba(255,170,90,0.15); }
  .pf-fade { display: inline-flex; align-items: center; gap: 3px; letter-spacing: 0; }
  .pf-fade button { min-width: 28px; height: 22px; border-radius: 6px; border: 1px solid transparent; background: none; color: #999; font-size: 0.64rem; font-weight: 800; cursor: pointer; padding: 0 5px; }
  .pf-fade button.on { border-color: rgba(255,255,255,0.35); color: #fff; background: rgba(255,255,255,0.1); }
  /* the blocks share the height there is: scenes 2 rows, everything 1, the groups 4 */
  .pf-scenes { flex: 2.6 1 0; } .pf-all { flex: 1 1 0; } .pf-groups { flex: 4 1 0; }
  /* Upmix: the whole width under the eight scenes, a lower row */
  .pf-scenes { grid-template-rows: repeat(2, minmax(46px, 1fr)) minmax(34px, 0.6fr); }
  .pf-scenes .pf-wide { grid-column: 1 / -1; flex-direction: row; gap: 8px; }
  .pf-scenes .pf-wide svg { width: 22px; height: 22px; }

  .pf-title .pf-stop { order: 2; height: 24px; padding: 0 10px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.22); background: rgba(255,255,255,0.06); color: #ddd; font-size: 0.6rem; font-weight: 800; letter-spacing: 0.05em; text-transform: uppercase; cursor: pointer; touch-action: manipulation; }
  .pf-title .pf-stop:disabled { color: #777; border-color: rgba(255,255,255,0.1); background: none; cursor: default; }
  .pf-title .pf-stop:not(:disabled) { border-color: #f77; color: #faa; background: rgba(255,90,90,0.12); }

  /* the line in the main window */
  .pf-note { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; padding: 5px 6px 5px 12px; border-radius: 9px; border: 1px solid rgba(0,255,136,0.4); background: rgba(0,255,136,0.08); color: #dfe; font-size: 0.72rem; }
  .pf-note[hidden] { display: none; }
  .pf-note b { display: block; color: #0f8; letter-spacing: 0.06em; text-transform: uppercase; font-size: 0.6rem; line-height: 1.3; }
  .pf-note div { flex: 1; min-width: 0; line-height: 1.25; }
  .pf-note span { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pf-note button { flex: none; height: 28px; padding: 0 11px; border-radius: 7px; border: 1px solid rgba(255,255,255,0.2); background: rgba(255,255,255,0.07); color: #ddd; font-family: inherit; font-size: 0.62rem; font-weight: 800; line-height: 1; letter-spacing: 0.04em; text-transform: uppercase; cursor: pointer; }
  .pf-note button:hover { background: rgba(255,255,255,0.14); }

  /* master */
  .pf-master { grid-area: master; display: flex; flex-direction: column; gap: 6px; align-items: stretch; min-height: 0; border-left: 1px solid var(--line); padding-left: 12px; }
  .pf.swap .pf-master { border-left: 0; padding-left: 0; border-right: 1px solid var(--line); padding-right: 12px; }
  .pf-master b { font-size: 0.58rem; letter-spacing: 0.08em; text-transform: uppercase; color: #bbb; text-align: center; }
  .pf-master output { font-size: 0.7rem; font-weight: 800; color: #ddd; text-align: center; font-variant-numeric: tabular-nums; }
  .pf-master .pf-fader { touch-action: none; cursor: ns-resize; --c: #4a90e2; }
  .pf-master .pf-fader .fill { top: auto; right: 0; width: auto; height: calc(var(--v) * (100% - 16px) + 8px); }
  .pf-master .pf-fader .cap { top: auto; left: 0; right: 0; width: auto; height: 16px; bottom: calc(var(--v) * (100% - 16px)); }
  .pf-master .pf-fader span { display: none; }

  body.pf-focus #rail { display: none; }
  body.pf-focus { padding-left: 10px; }

  @media (max-height: 800px) {
    .pf-pad { flex-direction: row; gap: 8px; font-size: 0.6rem; } .pf-pad svg { width: 21px; height: 21px; }
    .pf-pad kbd { display: none; }
    .pf-right, .pf-grid, .pf-cols, .pf-left { gap: 6px; } .pf { gap: 8px 14px; } .pf-row { height: 36px; } .pf-grid { grid-auto-rows: minmax(32px, 1fr); }
    .pf-scenes { grid-template-rows: repeat(2, minmax(32px, 1fr)) minmax(28px, 0.6fr); }
    .pf-ms button { height: 24px; } .pf-presets button { height: 30px; }
  }
  @media (max-width: 899px) {
    /* A phone: one below the other. The stage stays short, so that the pads are within reach. */
    #app > #performCol { padding: 10px; overflow: visible; min-height: 0; }
    .pf, .pf.swap { display: flex; flex-direction: column; gap: 12px; }
    .pf-head { gap: 8px 10px; } .pf-name, .pf-gap, .pf-song span, .pf-switch.sides, .pf-live em { display: none; } .pf-tempo { flex: 1; gap: 6px; } .pf-bpm { min-width: 2.9em; } .pf-from { min-width: 0; flex: 1; }
    .pf-switch { flex-direction: column; gap: 3px; font-size: 0.48rem; padding: 0; } .pf-switch i { width: 34px; height: 18px; } .pf-switch i::after { width: 14px; height: 14px; } .pf-switch.on i::after { transform: translateX(16px); }
    .pf-stage { flex: none; height: min(78vw, 42vh); } .pf-right { flex: none; } .pf-scenes, .pf-all, .pf-groups { flex: none; }
    .pf-pad { flex-direction: column; gap: 3px; font-size: 0.54rem; letter-spacing: 0.02em; } .pf-pad svg { width: 24px; height: 24px; } .pf-pad kbd { display: none; } .pf-grid { grid-auto-rows: 58px; }
    .pf-scenes { grid-template-rows: 58px 58px 42px; } .pf-scenes .pf-wide { flex-direction: row; }
    .pf-ms button { height: 32px; font-size: 0.52rem; } .pf-title small { display: none; } .pf-title .pf-stop { height: 32px; } .pf-note button { height: 34px; } .pf-fade button { min-width: 34px; height: 32px; }
    .pf-master, .pf.swap .pf-master { order: -1; border: 0; padding: 0; flex-direction: row; align-items: center; height: 38px; }
    .pf-head { order: -2; } .pf-left { order: -2; }
    .pf-master .pf-fader { align-self: stretch; touch-action: pan-y; cursor: pointer; }
    .pf-master .pf-fader .fill { top: 0; right: auto; height: auto; width: calc(var(--v) * (100% - 14px) + 7px); }
    .pf-master .pf-fader .cap { top: 0; bottom: 0; right: auto; height: auto; width: 14px; left: calc(var(--v) * (100% - 14px)); }
  }
  @media (max-width: 899px) and (min-width: 560px) and (max-height: 560px) {
    /* A phone held sideways: the stage stays put on the left while the pads scroll. */
    .pf, .pf.swap { display: grid; gap: 8px 12px; grid-template: "head head" auto "left pads" auto / minmax(220px, 40%) minmax(0, 1fr); align-items: start; }
    .pf-left { position: sticky; top: 8px; gap: 6px; } .pf-stage { height: calc(100vh - 200px); min-height: 150px; } .pf-row { height: 32px; } .pf-spring span { display: none; } .pf-spring { width: 40px; }
    .pf-master, .pf.swap .pf-master { grid-area: auto; grid-column: 1 / -1; order: 0; } .pf-grid { grid-auto-rows: 50px; }
  }`;

  const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[name]}</svg>`;
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      if (k === 'html') el.innerHTML = attrs[k];
      else if (k === 'on') for (const ev in attrs.on) el.addEventListener(ev, attrs.on[ev]);
      else if (attrs[k] !== undefined) el.setAttribute(k, attrs[k]);
    }
    for (const kid of kids) if (kid !== null && kid !== undefined) el.append(kid);
    return el;
  }

  class PerformWindow {
    constructor(page) {
      this.page = page;
      this.st = P.defaults();
      this.clock = { bpm: 120, from: 'free', beat: 0 };
      this.dist = {};
      this.mineUntil = 0; this.lateTimer = null;
      this.sure = null;                 // the preset that was tapped once while there are unsaved changes
      this.dj = pref('djView', false); this.swapped = pref('swap', false); this.focused = false;
      this.shown = {}; this.spots = {}; this.trail = {}; this.drag = null; this.flash = 0; this.drawnAt = 0; this.frame = 0;
      if (!document.getElementById('pfStyle')) document.head.append(h('style', { id: 'pfStyle', html: CSS }));
      this._build();
      this._bindStage();
      this._bindKeys();
      this.busy = false; this.noteWas = ''; this.ui.stop.disabled = true;
      this.paint(true);
    }

    get isOpen() { return !this.el.hidden; }
    open() {
      if (this.isOpen) return;
      this.el.hidden = false;
      this.page.send({ watch: true });
      this.paint(true); this.refresh();
      this.drawnAt = performance.now();
      const loop = (now) => { if (!this.isOpen) { this.frame = 0; return; } this.frame = requestAnimationFrame(loop); if (this.el.offsetParent) this._draw(now); };
      if (!this.frame) this.frame = requestAnimationFrame(loop);
    }
    close() {
      if (!this.isOpen) return;
      this._releaseAll();
      this.el.hidden = true;
      this._focus(false);
    }

    /* ---------------- settings in and out ---------------- */

    // A change made here shows at once; what the rig says is taken over again a moment later, so that an
    // older answer still on its way cannot undo it.
    send(patch) {
      P.apply(this.st, patch);
      this.mineUntil = performance.now() + 300;
      this.page.send(patch);
      this.paint(); this._paintNote();
    }
    state(s) {
      if (!s) return;
      if (s.clock) { if (s.clock.beat !== this.clock.beat) this._beat(); this.clock = s.clock; }
      this.dist = s.dist || {};
      this.upmixWaiting = s.upmixWaiting || 0;     // Upmix: armed stems whose place in the mix is not known yet
      const left = this.mineUntil - performance.now();
      if (left > 0) {
        clearTimeout(this.lateTimer);
        this.lateTimer = setTimeout(() => this.state(s), left + 10);
      } else for (const k of Object.keys(this.st)) if (s[k] !== undefined) this.st[k] = s[k];
      if (this.isOpen) this.paint();
      this._paintNote();
    }

    /* ---------------- building ---------------- */

    _build() {
      const ui = this.ui = { pads: {}, groups: {}, speed: {}, spring: {}, fade: {} };
      const c = this.page.colours;

      // --- top bar
      ui.playBtn = h('button', { class: 'pf-play', type: 'button', title: 'Play / pause (Space)', on: { click: () => this.page.play() } });
      ui.songTitle = h('span');
      const song = h('div', { class: 'pf-song' },
        h('button', { type: 'button', title: 'Previous song', html: svg('prev'), on: { click: () => this.page.prev() } }), ui.playBtn,
        h('button', { type: 'button', title: 'Next song', html: svg('next'), on: { click: () => this.page.next() } }), ui.songTitle);
      ui.live = h('button', { class: 'pf-live', type: 'button', title: 'Live separate: split whatever is playing into Vocals, Drums, Bass and Other while it plays. Opens its settings', on: { click: () => this.page.openLive() } });
      ui.light = h('i', { class: 'pf-light' }); ui.bpm = h('span', { class: 'pf-bpm' }); ui.from = h('span', { class: 'pf-from' });
      ui.auto = h('button', { class: 'pf-small', type: 'button', title: 'Back to the tempo heard in the sound', on: { click: () => this.send({ auto: true }) } }, 'Auto');
      const tapBtn = h('button', { class: 'pf-small', type: 'button', title: 'Tap along to set the tempo (T)', on: { pointerdown: (e) => { if (e.button > 0) return; this.tap(); }, click: (e) => { if (e.detail === 0) this.tap(); } } }, 'Tap');
      const sw = (cls, text, title, get, set) => {
        const b = h('button', { class: 'pf-switch ' + cls, type: 'button', role: 'switch', title }, h('span', {}, text), h('i'));
        b.paint = () => { b.classList.toggle('on', get()); b.setAttribute('aria-checked', get()); };
        b.addEventListener('click', () => { set(!get()); b.paint(); });
        b.paint();
        return b;
      };
      ui.focus = sw('focus', 'Focus', 'Hides everything but this screen, full screen where the device allows it', () => this.focused, (v) => this._focus(v));
      const head = h('div', { class: 'pf-head' }, h('div', { class: 'pf-name' }, 'PERFORM'), song, ui.live,
        h('div', { class: 'pf-tempo' }, ui.light, ui.bpm, ui.from, tapBtn, ui.auto),
        h('div', { class: 'pf-gap' }),
        sw('dj', 'DJ view', 'The room as seen from the stage: the front is at the bottom, and what the audience hears on the left is on your right', () => this.dj, (v) => { this.dj = v; setPref('djView', v); }),
        sw('sides', 'Swap sides', 'Puts the pads on the left and the stage on the right, for the other hand', () => this.swapped, (v) => { this.swapped = v; setPref('swap', v); this.root.classList.toggle('swap', v); }),
        ui.focus);

      // --- stage, sliders
      ui.stage = h('div', { class: 'pf-stage' });
      this.canvas = h('canvas', { role: 'img', 'aria-label': 'Where every stem is heard. Drag a stem to move it' });
      ui.stage.append(this.canvas);
      ui.amount = this._fader('Amount', 'How far the stems go: 100% = the scene as it is meant, 0% = everything in front. Double-click = 100%', '#4a90e2',
        { get: () => this.st.amount, set: (v) => this.send({ amount: v }), rest: 1, spring: () => this.st.spring.amount });
      ui.room = this._fader('Room', 'Adds a hall around the whole mix (bass and kick stay dry). Double-click = none', '#9a7bea',
        { get: () => this.st.room, set: (v) => this.send({ room: v }), rest: 0, spring: () => this.st.spring.room });
      const speed = h('div', { class: 'pf-speed', role: 'group', 'aria-label': 'Speed' }, h('b', {}, 'Speed'));
      P.SPEEDS.forEach((v) => {
        const b = h('button', { type: 'button', title: ['A quarter of the speed', 'Half speed', 'Normal speed', 'Double speed', 'Four times the speed'][v + 2] + ' for scenes, pads and Circle / Sine motion. Hold = only while you press' }, SPEED_NAME[v + 2]);
        let before = 0;
        this._press(b, { down: () => { before = this.st.speed; this.send({ speed: v }); }, tap: () => { if (this.st.spring.speed) this.send({ speed: 0 }); }, held: () => this.send({ speed: this.st.spring.speed ? 0 : before === v ? 0 : before }) });
        ui.speed[v] = b; speed.append(b);
      });
      const left = h('div', { class: 'pf-left' }, ui.stage,
        h('div', { class: 'pf-row' }, ui.amount.el, this._spring('amount', 'Amount goes back to 100%')),
        h('div', { class: 'pf-row' }, ui.room.el, this._spring('room', 'Room goes back to none')),
        h('div', { class: 'pf-row' }, speed, this._spring('speed', 'Speed goes back to ×1')));

      // --- pads
      const scenes = h('div', { class: 'pf-grid pf-scenes' });
      P.SCENES.forEach((s, i) => {
        const b = h('button', { class: 'pf-pad' + (s === 'upmix' ? ' pf-wide' : ''), type: 'button', title: P.ABOUT[s] + ' (key ' + (i + 1) + ')', html: svg(s) + '<span>' + SCENE_NAME[s] + '</span><kbd>' + (i + 1) + '</kbd>' });
        this._press(b, { down: () => this.send({ scene: s }) });
        ui.pads['scene:' + s] = b; scenes.append(b);
      });
      const all = h('div', { class: 'pf-grid pf-all' });
      P.ALL_PADS.forEach((p, i) => all.append(this._pad('all:' + p, p, '#ffa14d', ALL_KEYS[i])));
      const heads = h('div', { class: 'pf-cols' }), grid = h('div', { class: 'pf-grid pf-groups' });
      for (const g of P.GROUPS) {
        const level = h('i'), m = h('button', { class: 'm', type: 'button', title: 'Mute ' + GROUP_NAME[g] }, 'Mute'), s = h('button', { class: 's', type: 'button', title: 'Hear only ' + GROUP_NAME[g] + ' (and any other that is soloed)' }, 'Solo');
        this._press(m, { down: () => { const n = this._names(g); this.page.mute(n, !this._every(g, 'muted')); this.refresh(); } });
        this._press(s, { down: () => { const n = this._names(g); this.page.solo(n, !this._every(g, 'solo')); this.refresh(); } });
        const el = h('div', { class: 'pf-group', style: '--c:' + c[g] }, h('b', {}, GROUP_NAME[g]), h('div', { class: 'pf-level' }, level), h('div', { class: 'pf-ms' }, m, s));
        ui.groups[g] = { el, level, m, s }; heads.append(el);
      }
      for (const p of P.GROUP_PADS) for (const g of P.GROUPS) grid.append(this._pad(g + ':' + p, p, c[g]));
      const stop = () => { this._releaseAll(); this.send({ clear: true }); };
      ui.stop = h('button', { class: 'pf-stop', type: 'button', title: 'Every stem back to its own motion: no scene, no pads, no room, amount 100%, speed ×1 (key 0)', on: { click: stop } }, 'Stop all');
      this.stopAll = stop;
      ui.presets = h('div', { class: 'pf-presets' });
      const fade = h('span', { class: 'pf-fade', title: 'How long the stems take to get from one setup to the next' }, 'fade');
      FADES.forEach((s) => { const b = h('button', { type: 'button', title: s ? 'Over ' + s + (s > 1 ? ' seconds' : ' second') : 'At once', on: { click: () => this.send({ fade: s }) } }, s + (s === FADES[FADES.length - 1] ? ' s' : '')); ui.fade[s] = b; fade.append(b); });
      const right = h('div', { class: 'pf-right' },
        h('div', { class: 'pf-title' }, 'Scenes', ui.stop), scenes,
        h('div', { class: 'pf-title' }, h('span', {}, 'Everything ', h('small', {}, 'tap = on / off, hold = only while you press'))), all,
        heads, grid,
        h('div', { class: 'pf-title' }, 'Setups', fade), ui.presets);

      // --- master
      ui.master = this._fader('Master', 'Master volume', '#4a90e2', { get: () => this.page.master(), set: (v) => { this.page.setMaster(v); this.paint(); }, relative: true });
      ui.masterOut = h('output');
      const master = h('div', { class: 'pf-master' }, h('b', {}, 'Master'), ui.master.el, ui.masterOut);

      this.root = h('div', { class: 'pf' + (this.swapped ? ' swap' : '') }, head, left, right, master);
      this.el = h('section', { class: 'panel', id: 'performCol', hidden: '' }, this.root);
      ui.noteText = h('span');
      this.note = h('div', { class: 'pf-note', hidden: '' }, h('div', {}, h('b', {}, 'Perform'), ui.noteText),
        h('button', { type: 'button', title: 'Open the Perform screen', on: { click: () => this.page.show() } }, 'Open'),
        h('button', { type: 'button', title: 'Every stem back to its own motion', on: { click: stop } }, 'Stop'));
      this.el.addEventListener('contextmenu', (e) => e.preventDefault());        // a long press is a held pad
      document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && this.focused) this._focus(false); });
      window.addEventListener('blur', () => this._releaseAll());
    }

    _pad(name, kind, colour, key) {
      const about = P.ABOUT[name] || P.ABOUT[kind];
      const b = h('button', { class: 'pf-pad', type: 'button', style: '--c:' + colour, title: about + (key ? ' (key ' + key + ')' : ''), 'aria-label': (name.startsWith('all:') ? '' : GROUP_NAME[name.split(':')[0]] + ' ') + PAD_NAME[kind],
        html: svg(kind) + '<span>' + PAD_NAME[kind] + '</span>' + (key ? '<kbd>' + key + '</kbd>' : '') });
      b.hold = this._press(b, {
        down: () => { if (this.st.on.includes(name)) { this.send({ pad: name, down: false }); return false; } this.send({ pad: name, down: true, hold: true }); },
        tap: () => this.send({ pad: name, down: true }),        // it stays on
        held: () => this.send({ pad: name, down: false }),
      });
      this.ui.pads[name] = b;
      return b;
    }

    // A button that acts when it goes down. down() may return false: then nothing follows when it comes up.
    // tap(): it came up soon. held(): it came up later, or the press was taken away.
    _press(el, { down, tap, held }) {
      let id = null, timer = null, at = 0, live = false;
      const go = () => { timer = null; at = performance.now(); live = down() !== false; if (navigator.vibrate) navigator.vibrate(12); };
      const up = (cancelled) => {
        id = null;
        if (timer) { clearTimeout(timer); timer = null; if (cancelled) return; go(); }
        if (!live) return;
        live = false;
        if (cancelled || performance.now() - at >= HOLD_MS) { if (held) held(); } else if (tap) tap();
      };
      el.addEventListener('mousedown', (e) => e.preventDefault());       // keeps the keyboard shortcuts with the screen
      el.addEventListener('pointerdown', (e) => {
        if (e.button > 0 || id !== null) return;
        id = e.pointerId;
        try { el.setPointerCapture(id); } catch (err) {}
        if (e.pointerType === 'touch') timer = setTimeout(go, TOUCH_MS); else go();
      });
      el.addEventListener('pointerup', (e) => { if (e.pointerId === id) up(false); });
      el.addEventListener('pointercancel', (e) => { if (e.pointerId === id) up(true); });
      el.addEventListener('click', (e) => { if (e.detail === 0 && id === null) { go(); if (live) { live = false; if (tap) tap(); } } });     // Enter or Space on a focused button
      const ctl = { down: () => { if (id === null) { id = 'key'; go(); } }, up: () => { if (id === 'key') up(false); }, drop: () => { if (id !== null) up(true); } };
      (this.presses = this.presses || []).push(ctl);
      return ctl;
    }
    _releaseAll() { for (const c of this.presses) c.drop(); }

    _spring(key, what) {
      const b = h('button', { class: 'pf-spring', type: 'button', title: 'Spring back: when you let go, ' + what, 'aria-pressed': 'false', html: svg('spring') + '<span>Spring</span>' });
      b.addEventListener('click', () => {
        const on = !this.st.spring[key];
        this.send({ spring: { [key]: on } });
        if (on) this.send({ [key]: { amount: 1, room: 0, speed: 0 }[key] });
      });
      this.ui.spring[key] = b;
      return b;
    }

    // A slider in the app's own look, lying or standing as its box is. relative: a press does not make it
    // jump (the master volume); otherwise it goes where it is pressed.
    _fader(name, title, colour, { get, set, rest, spring, relative }) {
      const val = h('span', { class: 'vl' });
      const el = h('div', { class: 'pf-fader', role: 'slider', tabindex: '0', title, 'aria-label': name, 'aria-valuemin': '0', 'aria-valuemax': '100', style: '--c:' + colour }, h('div', { class: 'fill' }), h('div', { class: 'cap' }), h('span', { class: 'nm' }, name), val);
      let id = null, from = null;
      const along = (e) => { const r = el.getBoundingClientRect(); return r.height > r.width ? 1 - (e.clientY - r.top - 8) / (r.height - 16) : (e.clientX - r.left - 7) / (r.width - 14); };
      const move = (e) => set(clamp(relative ? from.v + along(e) - from.at : along(e), 0, 1));
      el.addEventListener('pointerdown', (e) => {
        if (e.button > 0) return;
        id = e.pointerId; from = { v: get(), at: along(e), x: e.clientX, y: e.clientY, live: e.pointerType !== 'touch' };
        try { el.setPointerCapture(id); } catch (err) {}
        if (from.live) move(e);
      });
      el.addEventListener('pointermove', (e) => {
        if (e.pointerId !== id) return;
        if (!from.live && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 5) return;       // a finger: first see that it is not scrolling
        from.live = true; move(e);
      });
      const end = (e) => {
        if (e.pointerId !== id) return;
        id = null;
        if (e.type === 'pointercancel') { if (from.live) set(from.v); return; }
        if (!from.live) move(e);
        if (spring && spring()) set(rest);
      };
      el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
      if (rest !== undefined) el.addEventListener('dblclick', () => set(rest));
      el.addEventListener('keydown', (e) => {
        const d = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[e.key];
        if (d) set(clamp(Math.round((get() + d) * 100) / 100, 0, 1)); else if (e.key === 'Home') set(0); else if (e.key === 'End') set(1); else return;
        e.preventDefault(); e.stopPropagation();
      });
      return { el, paint: () => { const v = get(); el.style.setProperty('--v', v); el.setAttribute('aria-valuenow', Math.round(v * 100)); val.textContent = Math.round(v * 100) + '%'; } };
    }

    _focus(on) {
      if (on === this.focused) return;
      this.focused = on;
      document.body.classList.toggle('pf-focus', on);
      const root = document.documentElement;
      try {
        if (on && root.requestFullscreen) { const p = root.requestFullscreen(); if (p && p.catch) p.catch(() => {}); }
        else if (!on && document.fullscreenElement) document.exitFullscreen();
      } catch (e) {}
      this.ui.focus.paint();
    }

    tap() { this.send({ tap: true }); this._beat(); }

    _bindKeys() {
      const typing = (t) => t && t.closest && t.closest('input:not([type=range]), textarea, select');
      const free = (e) => this.isOpen && !e.defaultPrevented && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target);
      document.addEventListener('keydown', (e) => {
        if (!free(e)) return;
        const k = e.key.toUpperCase(), i = ALL_KEYS.indexOf(k);
        if (/^[1-9]$/.test(k) && P.SCENES[Number(k) - 1]) { if (!e.repeat) this.send({ scene: P.SCENES[Number(k) - 1] }); }
        else if (k === '0') { if (!e.repeat) this.stopAll(); }
        else if (k === 'T') { if (!e.repeat) this.tap(); }
        else if (i >= 0) { if (!e.repeat) this.ui.pads['all:' + P.ALL_PADS[i]].hold.down(); }
        else return;
        e.preventDefault();
      });
      document.addEventListener('keyup', (e) => {
        const i = ALL_KEYS.indexOf(e.key.toUpperCase());
        if (i >= 0) this.ui.pads['all:' + P.ALL_PADS[i]].hold.up();
      });
    }

    /* ---------------- painting ---------------- */

    _stems() { return this.page.stems(); }
    _group(g, stems) { return (stems || this._stems()).filter((s) => P.groupOf(s.name) === g); }
    _names(g) { return this._group(g).map((s) => s.name); }
    _every(g, what, stems) { const l = this._group(g, stems); return l.length > 0 && l.every((s) => s[what]); }

    _beat() {
      this.flash = 1;
      const l = this.ui.light;
      if (!this.isOpen) return;
      l.classList.remove('hit'); void l.offsetWidth; l.classList.add('hit');
    }

    // What it is doing, for whoever is not looking at this screen: a scene goes on after it is closed.
    _paintNote() {
      const st = this.st, what = [], held = Object.keys(st.pins).length, pct = (v) => Math.round(v * 100) + '%';
      const pad = (p) => { const [g, k] = p.split(':'); return (g === 'all' ? '' : GROUP_NAME[g] + ' ') + PAD_NAME[k].toLowerCase(); };
      if (st.scene !== 'mine') what.push(SCENE_NAME[st.scene]);
      const wait = st.scene === 'upmix' ? this.upmixWaiting || 0 : 0;
      if (wait) what.push('finding where the mix has ' + wait + (wait > 1 ? ' stems' : ' stem') + ' (they keep their own motion meanwhile)');
      if (held) what.push(held + (held > 1 ? ' stems' : ' stem') + ' held in place');
      if (st.on.length) what.push(st.on.length > 2 ? st.on.length + ' pads' : st.on.map(pad).join(' + '));
      if (st.amount < 1) what.push('amount ' + pct(st.amount));
      if (st.room > 0) what.push('room ' + pct(st.room));
      if (st.speed) what.push('speed ' + SPEED_NAME[st.speed + 2]);
      const off = what.length ? this._stems().filter((s) => s.armed === false).length : 0;
      if (off) what.push(off + ' not armed, left alone');
      const text = what.join(' · ');
      if (text === this.noteWas) return;
      this.noteWas = text;
      this.ui.noteText.textContent = text; this.ui.noteText.title = text;
      this.note.hidden = !text; this.ui.stop.disabled = !text;
      this.busy = !!text;
      this.page.busy();
    }

    paint(force) {
      const ui = this.ui, st = this.st, c = this.clock;
      const sig = JSON.stringify([st.scene, st.amount, st.room, st.speed, st.on, st.fade, st.spring, c.bpm, c.from, this.page.master()]);
      if (!force && sig === this.sig) return;
      this.sig = sig;
      const press = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); };
      for (const s of P.SCENES) press(ui.pads['scene:' + s], st.scene === s);
      for (const p of P.PADS) press(ui.pads[p], st.on.includes(p));
      for (const v of P.SPEEDS) press(ui.speed[v], st.speed === v);
      for (const k in ui.spring) press(ui.spring[k], !!st.spring[k]);
      for (const s of FADES) press(ui.fade[s], st.fade === s);
      ui.amount.paint(); ui.room.paint(); ui.master.paint();
      ui.masterOut.textContent = Math.round(this.page.master() * 100) + '%';
      ui.bpm.textContent = (Math.round(c.bpm * 10) / 10).toFixed(1);
      ui.from.textContent = 'BPM ' + (FROM[c.from] || '');
      ui.from.title = { live: 'Heard in the separated sound', song: 'From the analysis of the playing song', tap: 'The tempo you tapped', free: 'No beat known yet: running on at this tempo' }[c.from] || '';
      ui.auto.hidden = c.from !== 'tap';
    }

    // What the page owns: the song, presets, mutes, Live separate.
    refresh() {
      if (!this.isOpen) return;
      const ui = this.ui, song = this.page.song(), live = this.page.live(), presets = this.page.presets(), stems = this._stems();
      for (const g of P.GROUPS) {
        const none = this._group(g, stems).length === 0, G = ui.groups[g];
        for (const [b, on] of [[G.m, this._every(g, 'muted', stems)], [G.s, this._every(g, 'solo', stems)]]) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
        G.el.classList.toggle('dim', none);
        for (const p of P.GROUP_PADS) ui.pads[g + ':' + p].classList.toggle('dim', none);
      }
      const sig = JSON.stringify([song, live, presets, this.sure]);
      if (sig === this.pageSig) return;
      this.pageSig = sig;
      ui.playBtn.innerHTML = svg(song.playing ? 'pause' : 'play');
      ui.playBtn.setAttribute('aria-label', song.playing ? 'Pause' : 'Play');
      ui.songTitle.textContent = song.title || 'no song';
      ui.songTitle.title = song.title || '';
      ui.live.hidden = !live;
      if (live) {
        ui.live.className = 'pf-live' + (live.problem ? ' problem' : live.on ? ' on' : '');
        ui.live.textContent = '';
        ui.live.append(h('i'), h('span', {}, 'Live', h('em', { style: 'font-style:normal' }, ' separate')), h('span', {}, live.text || (live.on ? 'on' : 'off')));
      }
      ui.presets.textContent = '';
      for (const p of presets) {
        const b = h('button', { type: 'button', class: (p.on ? 'on' : '') + (this.sure === p.n ? ' sure' : ''), title: 'Load this setup: positions, motion, volumes' }, this.sure === p.n ? 'Lose changes?' : p.name || 'P' + p.n);
        b.addEventListener('click', () => this._preset(p.n));
        ui.presets.append(b);
      }
    }

    // Changes that were not saved would be lost: such a preset needs a second tap (a question box would
    // stop the motion).
    _preset(n) {
      if (this.page.unsaved() && this.sure !== n) {
        this.sure = n;
        clearTimeout(this.sureTimer);
        this.sureTimer = setTimeout(() => { this.sure = null; this.refresh(); }, 3500);
        this.page.toast('The stems have changes that are not saved. Tap again to load this setup anyway.');
        this.refresh();
        return;
      }
      this.sure = null;
      this.page.preset(n);
      this.refresh();
    }

    /* ---------------- the stage ---------------- */

    _geo() {
      const W = this.canvas.clientWidth, H = this.canvas.clientHeight, far = Math.max(40, Math.min(W, H) / 2 - 12);
      return { W, H, cx: W / 2, cy: H / 2, far, ring: far / 1.5 };
    }
    // Distance 1 is on the ring; further away is drawn a little closer than it is, so that 1.8 still fits.
    _radius(geo, d) { return geo.ring * (d <= 1 ? Math.max(0.3, d) : Math.min(1.5, 1 + (d - 1) * 0.62)); }
    _xy(geo, az, r) { const a = (az + (this.dj ? 180 : 0)) * RAD; return [geo.cx + r * Math.sin(a), geo.cy - r * Math.cos(a)]; }

    _bindStage() {
      const cv = this.canvas, stage = this.ui.stage;
      const point = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
      const at = (p, reach) => {
        let best = null, d0 = reach;
        for (const name in this.spots) for (const q of this.spots[name]) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < d0) { d0 = d; best = name; } }
        return best;
      };
      const azOf = (p) => { const g = this._geo(); return wrap180(Math.atan2(p[0] - g.cx, g.cy - p[1]) / RAD - (this.dj ? 180 : 0)); };
      cv.addEventListener('pointerdown', (e) => {
        if (e.button > 0 || this.drag) return;
        const p = point(e), name = at(p, e.pointerType === 'touch' ? 34 : 24);
        if (!name) return;
        this.drag = { id: e.pointerId, name, from: p, moved: false, az: null };
        try { cv.setPointerCapture(e.pointerId); } catch (err) {}
        stage.classList.add('drag');
      });
      cv.addEventListener('pointermove', (e) => {
        const p = point(e), d = this.drag;
        if (!d) { if (e.pointerType === 'mouse') stage.classList.toggle('over', !!at(p, 24)); return; }
        if (e.pointerId !== d.id) return;
        if (!d.moved && Math.hypot(p[0] - d.from[0], p[1] - d.from[1]) < 5) return;
        d.moved = true;
        const az = Math.round(azOf(p));
        if (az === d.az) return;
        d.az = az;
        // In "My motion" a drag places the stem for good; in a scene it is held there until the next scene.
        if (this.st.scene === 'mine') this.page.place(d.name, az); else this.send({ pin: d.name, az });
      });
      const end = (e) => {
        const d = this.drag;
        if (!d || e.pointerId !== d.id) return;
        this.drag = null;
        stage.classList.remove('drag');
        if (!d.moved && e.type === 'pointerup' && this.st.pins[d.name] !== undefined) this.send({ pin: d.name, az: null });     // a tap lets it go again
      };
      cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
      // A finger that starts on a stem moves the stem; anywhere else it scrolls the page.
      cv.addEventListener('touchstart', (e) => { const t = e.touches[0]; if (e.touches.length === 1 && at(point(t), 34)) e.preventDefault(); }, { passive: false });
    }

    _draw(now) {
      const dt = clamp((now - this.drawnAt) / 1000, 0, 0.1); this.drawnAt = now;
      const cv = this.canvas, geo = this._geo(), { W, H, cx, cy, far, ring } = geo, dpr = window.devicePixelRatio || 1;
      if (!W || !H) return;
      if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
      const g = cv.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      this.flash = Math.max(0, this.flash - dt * 3.2);
      const line = (col, w) => { g.strokeStyle = col; g.lineWidth = w; };
      const circle = (x, y, r) => { g.beginPath(); g.arc(x, y, r, 0, 7); };
      const arc = (r, a0, a1) => { const o = (this.dj ? 180 : 0) - 90; g.beginPath(); g.arc(cx, cy, r, (a0 + o) * RAD, (a1 + o) * RAD); };

      // the floor: the ring is where a stem is at its normal distance
      g.fillStyle = '#1b1b1a'; circle(cx, cy, far); g.fill();
      line('rgba(255,255,255,' + (0.13 + 0.25 * this.flash) + ')', 1.5); circle(cx, cy, ring); g.stroke();
      line('rgba(255,255,255,0.06)', 1); circle(cx, cy, ring * 0.5); g.stroke();
      g.beginPath(); g.moveTo(cx - far, cy); g.lineTo(cx + far, cy); g.moveTo(cx, cy - far); g.lineTo(cx, cy + far); g.stroke();
      // the stage, at the front
      line('#e8c15a', 4); g.lineCap = 'round'; arc(far - 3, -24, 24); g.stroke();
      const boxes = [];        // what a stem's name must not cover
      const word = (text, az, r, col) => { const [x, y] = this._xy(geo, az, r), w = g.measureText(text).width / 2 + 2; g.fillStyle = col; g.fillText(text, x, y); boxes.push([x - w, y - 6, x + w, y + 6]); };
      g.font = '700 ' + (W < 420 ? 9 : 10) + 'px -apple-system, "Segoe UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      word('FRONT', 0, far - 15, '#b59a4c'); word('BEHIND', 180, far - 13, '#666'); word('L', -90, far - 10, '#777'); word('R', 90, far - 10, '#777');
      // speakers, where the sound does come from speakers
      const out = this.page.output();
      if (out !== 'stereo') for (const az of out === '5.1' ? [-45, 45, 135, -135, 0] : [-45, 45, 135, -135]) {
        const [x, y] = this._xy(geo, az, far - 9);
        g.save(); g.translate(x, y); g.rotate((az + (this.dj ? 180 : 0)) * RAD); g.fillStyle = '#5c5c5c'; g.fillRect(-9, -5, 18, 10); g.fillStyle = '#1b1b1a'; circle(0, 0, 2.6); g.fill(); g.restore();
      }
      // the listener, facing the front
      g.fillStyle = 'rgba(255,255,255,0.2)'; circle(cx, cy, 9); g.fill();
      const nose = [this._xy(geo, 0, 16), this._xy(geo, -38, 8.5), this._xy(geo, 38, 8.5)];
      g.beginPath(); g.moveTo(...nose[0]); g.lineTo(...nose[1]); g.lineTo(...nose[2]); g.closePath(); g.fill();

      const stems = this._stems(), levels = {}, names = [];
      this.spots = {};
      const k = 1 - Math.exp(-dt / 0.035);
      for (const s of stems) {
        const group = P.groupOf(s.name);
        const quiet = s.silent === undefined ? s.muted : s.silent;
        levels[group] = Math.max(levels[group] || 0, quiet ? 0 : s.level);
        // between two reports of the rig the dots glide
        const was = this.shown[s.name] || (this.shown[s.name] = { az: s.az, d: 1, l: 0 });
        const want = this.drag && this.drag.name === s.name && this.drag.az !== null ? this.drag.az : s.az;
        was.az = wrap180(was.az + wrap180(want - was.az) * k);
        was.d += ((this.dist[s.name] || 1) - was.d) * k;
        was.l += (s.level - was.l) * (s.level > was.l ? 0.6 : 0.2);
        const r = this._radius(geo, was.d), col = quiet ? '#777' : s.colour, size = (W < 420 ? 5 : 6.5) + 5 * was.l;
        const off = s.armed === false;          // not armed: Perform leaves it where it is - a ring, not a dot

        const tr = this.trail[s.name] || (this.trail[s.name] = []);
        tr.push([was.az, r, now]);
        while (tr.length && now - tr[0][2] > 450) tr.shift();
        if (!quiet && tr.length > 2 && Math.abs(wrap180(tr[0][0] - was.az)) > 2) {
          line(col, 3);
          for (let i = 1; i < tr.length; i++) {
            if (Math.abs(wrap180(tr[i][0] - tr[i - 1][0])) > 60) continue;
            g.globalAlpha = 0.35 * i / tr.length;
            g.beginPath(); g.moveTo(...this._xy(geo, tr[i - 1][0], tr[i - 1][1])); g.lineTo(...this._xy(geo, tr[i][0], tr[i][1])); g.stroke();
          }
        }
        // a stereo stem is two points, half its width either side
        const w = s.width >= 6 ? s.width / 2 : 0, pts = (w ? [-w, w] : [0]).map((d) => this._xy(geo, was.az + d, r));
        this.spots[s.name] = pts.concat([this._xy(geo, was.az, r)]);
        g.globalAlpha = quiet ? 0.35 : 1;
        if (w) { line(col, 2); g.globalAlpha *= 0.5; arc(r, was.az - w, was.az + w); g.stroke(); g.globalAlpha = quiet ? 0.35 : 1; }
        for (const [x, y] of pts) {
          if (off) { line(col, 2); circle(x, y, size - 1); g.stroke(); continue; }
          if (was.l > 0.05 && !quiet) { g.globalAlpha = 0.22 * was.l; g.fillStyle = col; circle(x, y, size * 2.1); g.fill(); g.globalAlpha = 1; }
          g.fillStyle = col; circle(x, y, size); g.fill();
          if (this.st.pins[s.name] !== undefined) { line('#fff', 1.5); circle(x, y, size + 4); g.stroke(); }
        }
        g.globalAlpha = 1;

        names.push({ s, was, r, size, col, quiet: quiet || off });
      }
      // Their names, each on a side where there is room: clear of the other names, and of other stems'
      // points if that can be had. One stays where it is until something gets in its way.
      const hits = (b, o) => b[0] < o[2] && o[0] < b[2] && b[1] < o[3] && o[1] < b[3];
      for (const { s, was, r, size, col, quiet } of names) {
        const text = W < 420 || stems.length > 8 ? s.short : s.title, tw = g.measureText(text).width / 2 + 3;
        const [x, y] = this._xy(geo, was.az, r), [ox, oy] = this._xy(geo, was.az, r + size + 15);
        const spots = [[ox + (Math.abs(ox - cx) > 20 ? Math.sign(ox - cx) * (tw - 6) : 0), oy], [x, y + size + 12], [x, y - size - 12], [x + size + tw + 5, y], [x - size - tw - 5, y]];
        const box = ([px, py]) => [px - tw, py - 7, px + tw, py + 7];
        const fits = (b) => b[0] > 1 && b[2] < W - 1 && b[1] > 1 && b[3] < H - 1 && !boxes.some((o) => hits(b, o));
        const clear = (b) => !names.some((n) => n.s !== s && this.spots[n.s.name].some(([px, py]) => hits(b, [px - n.size, py - n.size, px + n.size, py + n.size])));
        if (was.spot === undefined || !fits(box(spots[was.spot])) || !clear(box(spots[was.spot]))) {
          let i = spots.findIndex((q) => fits(box(q)) && clear(box(q)));
          if (i < 0) i = was.spot !== undefined && fits(box(spots[was.spot])) ? was.spot : spots.findIndex((q) => fits(box(q)));
          was.spot = i < 0 ? undefined : i;
        }
        if (was.spot === undefined) continue;
        const q = spots[was.spot];
        boxes.push(box(q));
        g.globalAlpha = quiet ? 0.4 : 0.95; g.fillStyle = col; g.fillText(text, q[0], q[1]); g.globalAlpha = 1;
      }
      for (const name in this.shown) if (!stems.some((s) => s.name === name)) { delete this.shown[name]; delete this.trail[name]; }
      if (!stems.length) word('No stems yet: play a song', 180, ring * 0.55, '#999');
      for (const grp of P.GROUPS) this.ui.groups[grp].level.style.transform = 'scaleX(' + (levels[grp] || 0).toFixed(3) + ')';
    }
  }

  window.SSPerformUI = { create: (page) => new PerformWindow(page) };
})();
