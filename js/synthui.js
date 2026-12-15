// The Instruments panel: a synthesiser on an input stem, played along with the loaded song, its sound turned by
// the stem's motion. One file for both pages (the rig loads it from /shared/synthui.js), so the two cannot
// drift apart. What an instrument is and does is in synth.js; here is only the panel.
//
//   const ui = SSSynthUI.create(page);  sideCol.appendChild(ui.el);
//   ui.open(stem) ui.close()  ui.stem (null when closed)  ui.refresh()  ui.label(stem) ('Lead', '' when off)
//
// `page` is what differs between the two pages:
//   stems()        the input stems there are now: [{ name, title, colour }]      add()  add one and return its name, or ''
//   state()        { stems, global, learn, key }: Rack.status()        now()     Rack.now()
//   midi()         { devices, want, open, loading, error, last, held, state }    state 'ask' = the browser must be asked first
//   send(msg)      { stem, param, value } | { global, value } | { stem, kind, note, vel } | { learn } | { midi } | { refresh } | { off }
//   delay()        null, or { value, options, set(ms) }: how far ahead the rig's Pd works out its sound
//   warning(stem)  '' or why it cannot be heard just now
//   phones         a line on what the phone's tilt needs on this page
//   opened()       the panel opened, moved to another stem or closed: the page arranges its side column
(function () {
  'use strict';
  const S = window.SSSynth;
  const FIRST = 48, LAST = 72;                          // the panel's keys: C3 to C5
  const BLACK = new Set([1, 3, 6, 8, 10]);
  const TYPED = { KeyA: 60, KeyW: 61, KeyS: 62, KeyE: 63, KeyD: 64, KeyF: 65, KeyT: 66, KeyG: 67, KeyY: 68, KeyH: 69, KeyU: 70, KeyJ: 71, KeyK: 72 };
  const KNOBS = [['bright', 'Brightness'], ['reso', 'Resonance'], ['attack', 'Attack'], ['release', 'Release'], ['level', 'Level']];
  const pct = (v) => Math.round(v * 100) + '%';
  const time = (ms) => (ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s');
  const SHOW = { bright: pct, reso: pct, attack: (v) => time(S.attackMs(v)), release: (v) => time(S.releaseMs(v)), level: pct };
  const noteName = (n) => S.NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 1);

  const CSS = `
  .inst-btn { flex: 1; }
  .inst-btn.on { color: #6fe3b2; border-color: rgba(111,227,178,0.6); background: rgba(111,227,178,0.12); }
  .inst-btn.open { background: rgba(255,255,255,0.16); } .inst-btn.open:not(.on) { color: #eee; }
  #synthPanel .sy-keys { position: relative; height: 96px; margin: 4px 0 8px; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  #synthPanel .sy-key { position: absolute; top: 0; box-sizing: border-box; border-radius: 0 0 5px 5px; cursor: pointer; }
  #synthPanel .sy-key.w { height: 100%; background: #d9d9d9; border: 1px solid #181818; color: #555; font-size: 0.56rem; font-weight: 700; display: flex; align-items: flex-end; justify-content: center; padding-bottom: 4px; }
  #synthPanel .sy-key.b { height: 60%; background: #222; border: 1px solid #000; z-index: 1; }
  #synthPanel .sy-key.off { opacity: 0.4; }
  #synthPanel .sy-key.down { background: #0f8; }
  #synthPanel .sy-pads { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; margin: 4px 0 10px; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
  #synthPanel .sy-pad { min-height: 44px; padding: 4px 2px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: #ddd; font-family: inherit; font-size: 0.72rem; font-weight: 800; cursor: pointer; touch-action: none; line-height: 1.2; }
  #synthPanel .sy-pad small { display: block; font-size: 0.56rem; font-weight: 600; color: #9a9a9a; }
  #synthPanel .sy-pad.down { background: #0f8; border-color: #0f8; color: #111; } #synthPanel .sy-pad.down small { color: #133; }
  #synthPanel .sy-knob label { min-width: 68px; }
  #synthPanel .sy-knob .sy-cc { flex: 0 0 auto; min-width: 46px; padding: 4px 6px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.14); background: none; color: #8c8c8c; font: inherit; font-size: 0.56rem; font-weight: 700; cursor: pointer; white-space: nowrap; }
  #synthPanel .sy-knob .sy-cc.on { border-color: #fc3; color: #fc3; }
  #synthPanel .sy-slide { position: relative; flex: 1; min-width: 60px; display: flex; align-items: center; }
  #synthPanel .sy-slide input { width: 100%; margin: 0; }
  #synthPanel .sy-slide i { position: absolute; left: 8px; right: 8px; bottom: -5px; height: 3px; pointer-events: none; }
  #synthPanel .sy-slide i::after { content: ''; position: absolute; top: 0; left: calc(var(--x, 0) * 100% - 4px); width: 8px; height: 3px; border-radius: 2px; background: #0f8; }
  #synthPanel .sy-link { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 4px 6px; margin-bottom: 10px; padding: 8px; border-radius: 9px; background: rgba(255,255,255,0.035); }
  #synthPanel .sy-link select { width: 100%; min-width: 0; margin: 0; }
  #synthPanel .sy-link .weight-row { grid-column: 1 / -1; margin: 2px 0 0; }
  #synthPanel .sy-two { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-bottom: 8px; }
  #synthPanel .sy-two select { margin: 0; width: 100%; min-width: 0; }
  #synthPanel .sy-dim { opacity: 0.45; }
  #synthPanel .hint.warn { color: #fb7; }
  #app #synthPanel { margin: 0 0 12px; padding: 0; border-top: none; }
  #app #sideCol > :not([hidden]):not(#synthPanel) ~ #synthPanel:not([hidden]) { margin-top: 18px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.1); }`;

  const SEG = (id, names) => `<div class="seg-row" data-r="${id}">` + names.map((n, i) => `<button class="seg-btn" data-value="${i}">${n}</button>`).join('') + '</div>';
  const OPT = (list) => list.map((x) => `<option value="${x.key}">${x.name}</option>`).join('');
  const HTML = `
    <div class="spatial-title"><span>INSTRUMENTS &mdash; <span data-r="name"></span></span><button class="close-btn" data-r="close" title="Close" aria-label="Close instruments panel">&times;</button></div>
    <div data-r="none">
      <div class="hint left">Play a synthesiser along with the song: from a MIDI keyboard, or from the keys in this panel. It sits on an added stem, so you can place and move it like any other, and its motion changes its sound.</div>
      <div class="seg-row"><button class="seg-btn" data-r="addFirst">Add a stem for an instrument</button></div>
    </div>
    <div data-r="main">
      <div class="seg-row chip-row" data-r="stems"></div>
      ${SEG('inst', S.INSTRUMENTS.map((x) => x.name))}
      <div data-r="playing">
        <div class="sy-keys" data-r="keys"></div>
        <div class="sy-pads" data-r="pads"></div>
        <div class="hint left warn" data-r="warn" hidden></div>

        <div class="field-label">Played from</div>
        ${SEG('listen', ['Keys', 'Pads', 'Keys + pads'])}
        <div data-r="octaveBlock">
          <div class="field-label">Octave</div>
          <div class="seg-row nums" data-r="octave">${[-2, -1, 0, 1, 2].map((v) => `<button class="seg-btn" data-value="${v}">${v > 0 ? '+' + v : v}</button>`).join('')}</div>
        </div>

        <div class="field-label">Sound <span data-r="learnHint"></span></div>
        ${KNOBS.map(([k, n]) => `<div class="weight-row sy-knob" data-knob="${k}"><label>${n}</label><span class="sy-slide"><input type="range" min="0" max="${k === 'level' ? 1.5 : 1}" step="0.01" aria-label="${n}"><i></i></span><output></output><button class="sy-cc" title="Which knob of the keyboard turns this: press, then move the knob"></button></div>`).join('')}
        <div class="seg-row"><button class="seg-btn" data-r="reset" title="This instrument's own knob positions and motion links again">Reset sound</button></div>

        <div class="field-label">Its motion shapes the sound</div>
        ${[0, 1, 2].map((i) => `<div class="sy-link" data-link="${i}"><select class="ext-select" aria-label="What to listen to">${OPT(S.SOURCES)}</select><select class="ext-select" aria-label="What it changes">${OPT(S.TARGETS)}</select><div class="weight-row"><label>Amount</label><input type="range" min="-1" max="1" step="0.05" aria-label="Amount"><output></output></div></div>`).join('')}
        <div class="hint left" data-r="tiltHint" hidden></div>

        <div data-r="songBlock">
          <div class="field-label">Key of the song</div>
          <div class="sy-two">
            <select class="ext-select" data-r="root" aria-label="Key"><option value="auto">Find it</option>${S.NOTE_NAMES.map((n, i) => `<option value="${i}">${n}</option>`).join('')}</select>
            <select class="ext-select" data-r="minor" aria-label="Major or minor"><option value="0">major</option><option value="1">minor</option></select>
          </div>
          <div class="hint left" data-r="keyHint"></div>
          <div class="seg-row"><button class="seg-btn" data-r="scaleLock" title="Every key plays a note of the song's key: no wrong notes">Only notes in the key</button></div>
          <div class="field-label">Arpeggiator (hold notes, it plays them one by one on the song's beat)</div>
          ${SEG('arp', S.PATTERNS)}
          <div data-r="arpBlock">
            <div class="seg-row nums" data-r="arpRate">${S.RATES.map((x, i) => `<button class="seg-btn" data-value="${i}">${x.name}</button>`).join('')}</div>
            <div class="seg-row nums" data-r="arpOct">${[1, 2, 3].map((v) => `<button class="seg-btn" data-value="${v}">${v} oct</button>`).join('')}<button class="seg-btn" data-r="latch" title="Keeps playing the notes after the keys are let go">Latch</button></div>
            <div class="hint left" data-r="arpHint"></div>
          </div>
        </div>
      </div>

      <div class="field-label">MIDI keyboard</div>
      <select class="ext-select" data-r="midi" aria-label="MIDI keyboard"></select>
      <div class="hint left" data-r="midiHint"></div>
      <div class="seg-row"><button class="seg-btn" data-r="refresh"></button><button class="seg-btn" data-r="off" title="Stops every note of every instrument">All notes off</button></div>
      <div data-r="delayBlock" hidden>
        <div class="field-label">Response (how long after a key you hear it; shorter may crackle when the PC is busy)</div>
        <div class="seg-row nums" data-r="delay"></div>
      </div>
    </div>`;

  function create(page) {
    if (!document.getElementById('synthCss')) { const st = document.createElement('style'); st.id = 'synthCss'; st.textContent = CSS; document.head.appendChild(st); }
    const el = document.createElement('div');
    el.id = 'synthPanel'; el.hidden = true; el.innerHTML = HTML;
    const $ = {};
    for (const n of el.querySelectorAll('[data-r]')) $[n.dataset.r] = n;
    const ui = { el, stem: null, open, close, refresh, label };
    const st = () => page.state().stems[ui.stem];
    const send = (param, value) => { page.send({ stem: ui.stem, param, value }); refresh(); };

    // Only what changed is written: this runs with every motion tick while the panel is open.
    const text = (n, s) => { if (n.textContent !== s) n.textContent = s; };
    const show = (n, on) => { if (n.hidden === !!on) n.hidden = !on; };
    const press = (b, on) => { if (b.classList.contains('active') !== !!on) { b.classList.toggle('active', !!on); b.setAttribute('aria-pressed', !!on); } };
    const lit = (row, v) => { for (const b of row.children) if (b.dataset.value !== undefined) press(b, Number(b.dataset.value) === v); };
    const touched = new Map();                          // a slider being moved is not pulled back by an older state
    const setRange = (r, v) => { if (Date.now() - (touched.get(r) || 0) > 600 && Number(r.value) !== v) r.value = v; };
    const choose = (sel, v) => { if (document.activeElement !== sel && sel.value !== String(v)) sel.value = v; };

    function label(stem) { const s = page.state().stems[stem]; return s && s.inst ? S.INSTRUMENTS[s.inst].name : ''; }

    /* ---- settings ---- */
    const row = (name, fn) => $[name].addEventListener('click', (ev) => { const b = ev.target.closest('.seg-btn'); if (b && b.dataset.value !== undefined) fn(Number(b.dataset.value)); });
    $.close.addEventListener('click', close);
    $.addFirst.addEventListener('click', addStem);
    row('inst', (v) => send('inst', v));
    $.reset.addEventListener('click', () => send('inst', st().inst));      // picking it brings its own settings
    for (const name of ['listen', 'octave', 'arp', 'arpRate', 'arpOct']) row(name, (v) => send(name, v));
    $.latch.addEventListener('click', () => send('latch', st().latch ? 0 : 1));
    $.scaleLock.addEventListener('click', () => send('scaleLock', st().scaleLock ? 0 : 1));
    const knobs = {};
    for (const n of el.querySelectorAll('[data-knob]')) {
      const key = n.dataset.knob, k = knobs[key] = { row: n, range: n.querySelector('input'), out: n.querySelector('output'), cc: n.querySelector('.sy-cc'), now: n.querySelector('i') };
      k.range.addEventListener('input', () => { touched.set(k.range, Date.now()); send(key, Number(k.range.value)); });
      k.cc.addEventListener('click', () => { page.send({ learn: page.state().learn === key ? '' : key }); refresh(); });
    }
    const links = [...el.querySelectorAll('[data-link]')].map((n, i) => {
      const [src, dst] = n.querySelectorAll('select'), amount = n.querySelector('input'), out = n.querySelector('output');
      const put = () => {
        const mods = st().mods.map((m) => m.slice()), was = mods[i];
        mods[i] = [src.value, dst.value, Number(amount.value)];
        // a link just filled in does something straight away
        if (src.value !== 'none' && dst.value !== 'none' && (was[0] === 'none' || was[1] === 'none') && !mods[i][2]) { mods[i][2] = 0.5; amount.value = 0.5; }
        send('mods', mods);
      };
      src.addEventListener('change', () => { src.blur(); put(); }); dst.addEventListener('change', () => { dst.blur(); put(); });
      amount.addEventListener('input', () => { touched.set(amount, Date.now()); put(); });
      return { n, src, dst, amount, out };
    });
    $.root.addEventListener('change', () => {
      const v = $.root.value; $.root.blur();
      if (v === 'auto') page.send({ global: 'keyAuto', value: 1 });
      else {
        const k = page.state().key.key;                 // from found to set by hand: major or minor stays as it was found
        if (page.state().global.keyAuto && k) page.send({ global: 'keyMinor', value: k.minor });
        page.send({ global: 'keyRoot', value: Number(v) }); page.send({ global: 'keyAuto', value: 0 });
      }
      refresh();
    });
    $.minor.addEventListener('change', () => {
      const k = page.state().key.key; $.minor.blur();
      if (page.state().global.keyAuto) { page.send({ global: 'keyRoot', value: k ? k.root : 0 }); page.send({ global: 'keyAuto', value: 0 }); }
      page.send({ global: 'keyMinor', value: Number($.minor.value) });
      refresh();
    });
    $.midi.addEventListener('change', () => { page.send({ midi: $.midi.value }); $.midi.blur(); refresh(); });
    $.refresh.addEventListener('click', () => { page.send({ refresh: 1 }); refresh(); });
    $.off.addEventListener('click', () => { letGo(); page.send({ off: 1 }); });

    /* ---- the keys and pads: every finger its own, sliding from key to key ---- */
    const keyEls = new Map();
    {
      const whites = [];
      for (let n = FIRST; n <= LAST; n++) if (!BLACK.has(n % 12)) whites.push(n);
      const w = 100 / whites.length;
      const add = (n, cls, left, width) => {
        const k = document.createElement('div');
        k.className = 'sy-key ' + cls; k.dataset.note = n; k.style.left = left + '%'; k.style.width = width + '%';
        if (n % 12 === 0) k.textContent = noteName(n);
        $.keys.appendChild(k); keyEls.set(n, k);
      };
      whites.forEach((n, i) => add(n, 'w', i * w, w));
      for (let n = FIRST; n <= LAST; n++) if (BLACK.has(n % 12)) add(n, 'b', (whites.indexOf(n - 1) + 1) * w - w * 0.31, w * 0.62);
    }
    const padEls = S.DRUMS.map((_, i) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'sy-pad'; b.dataset.pad = i; $.pads.appendChild(b); return b; });
    const down = new Map();                             // pointer id or typed key -> { stem, kind, note }; note -1: off the keys, finger still down
    const same = (a, b) => a.kind === b.kind && a.note === b.note && a.stem === b.stem;
    function play(id, what, vel) {
      const was = down.get(id), next = what && Object.assign({ stem: ui.stem }, what);
      if (was && next && same(was, next)) return;
      down.delete(id);
      if (was && was.note >= 0 && ![...down.values()].some((x) => same(x, was))) page.send({ stem: was.stem, kind: was.kind, note: was.note, vel: 0 });
      if (next) { down.set(id, next); if (next.note >= 0) page.send({ stem: next.stem, kind: next.kind, note: next.note, vel }); }
      refresh();
    }
    function letGo() { for (const id of [...down.keys()]) play(id, null); }
    const under = (ev) => {
      const t = document.elementFromPoint(ev.clientX, ev.clientY), k = t && t.closest && t.closest('.sy-key, .sy-pad');
      if (!k || !el.contains(k)) return null;
      return { el: k, what: k.dataset.pad !== undefined ? { kind: 'pad', note: S.PAD_BASE + Number(k.dataset.pad) } : { kind: 'key', note: Number(k.dataset.note) } };
    };
    // Nearer the front edge of a key is louder.
    const velocity = (hit, ev) => { const r = hit.el.getBoundingClientRect(); return hit.what.kind === 'pad' ? 100 : Math.round(60 + 60 * Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height))); };
    for (const area of [$.keys, $.pads]) {
      area.addEventListener('pointerdown', (ev) => {
        const hit = under(ev);
        if (!hit || ev.button > 0) return;
        ev.preventDefault();
        if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();      // so that A to K play
        try { ev.target.releasePointerCapture(ev.pointerId); } catch (e) { /* a mouse has none */ }
        play(ev.pointerId, hit.what, velocity(hit, ev));
      });
    }
    window.addEventListener('pointermove', (ev) => {
      const was = down.get(ev.pointerId);
      if (!was) return;
      const hit = under(ev);
      if (hit && hit.what.kind === was.kind) play(ev.pointerId, hit.what, velocity(hit, ev));
      else play(ev.pointerId, { kind: was.kind, note: -1 }, 0);
    });
    const up = (ev) => { if (down.has(ev.pointerId)) play(ev.pointerId, null); };
    window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', (ev) => { if (ev.target.closest('.sy-keys, .sy-pads')) ev.preventDefault(); });
    // A to K on the computer's keyboard are the keys from C4, while the panel is open.
    window.addEventListener('keydown', (ev) => {
      if (ui.stem === null || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey || !(ev.code in TYPED)) return;
      const s = st(), on = document.activeElement;
      if (!s || !s.inst || (on && on.matches && on.matches('input:not([type="range"]), textarea, select'))) return;
      ev.preventDefault(); ev.stopPropagation();
      play(ev.code, { kind: 'key', note: TYPED[ev.code] }, 100);
    }, true);
    window.addEventListener('keyup', (ev) => { if (down.has(ev.code)) play(ev.code, null); });
    window.addEventListener('blur', letGo);

    /* ---- drawing ---- */
    let stemSig = '', midiSig = '', delaySig = '';
    function refresh() {
      if (ui.stem === null) return;
      const all = page.stems(), here = all.find((x) => x.name === ui.stem);
      show($.none, !all.length); show($.main, !!all.length);
      text($.name, here ? here.title : 'none yet'); $.name.style.color = here ? here.colour : '';
      if (!here) { if (all.length) { letGo(); ui.stem = all[0].name; refresh(); } return; }
      const state = page.state(), s = state.stems[ui.stem], kit = s.inst === S.DRUMS_ID, key = state.key.key, midi = page.midi();

      const sig = all.map((x) => x.name + label(x.name)).join() + '|' + ui.stem;
      if (sig !== stemSig) {
        stemSig = sig; $.stems.textContent = '';
        for (const x of all) {
          const b = document.createElement('button');
          b.className = 'seg-btn' + (x.name === ui.stem ? ' active' : ''); b.textContent = x.title + (label(x.name) ? ' · ' + label(x.name) : '');
          b.addEventListener('click', () => { letGo(); ui.stem = x.name; page.opened(); refresh(); });
          $.stems.appendChild(b);
        }
        if (all.length < Object.keys(state.stems).length) {
          const b = document.createElement('button');
          b.className = 'seg-btn'; b.textContent = '+'; b.title = 'Add another stem'; b.setAttribute('aria-label', 'Add another stem');
          b.addEventListener('click', addStem); $.stems.appendChild(b);
        }
      }
      lit($.inst, s.inst); show($.playing, s.inst > 0);
      if (s.inst > 0) drawInstrument(state, s, kit, key, midi);
      drawMidi(midi);
    }

    function drawInstrument(state, s, kit, key, midi) {
      // Lit: what is held on the panel, and on the MIDI keyboard where this stem listens to it.
      const held = new Set([...down.values()].filter((x) => x.stem === ui.stem).map((x) => x.kind + x.note));
      for (const id of midi.held || []) if (S.listensTo(s, id.slice(0, 3))) held.add(id);
      const scale = s.scaleLock && key ? S.scaleMap(key) : null, padsOn = new Set();
      for (const id of held) if (id.startsWith('pad')) padsOn.add(S.padOf(Number(id.slice(3))));
      show($.keys, !kit);
      if (!kit) for (const [n, k] of keyEls) { k.classList.toggle('down', held.has('key' + n)); k.classList.toggle('off', !!scale && scale[n % 12] !== 0); }
      padEls.forEach((b, i) => {
        const c = kit ? { name: S.DRUMS[i], degree: 'pad ' + (i + 1) } : S.chordName(key, i), t = c.name + '|' + c.degree;
        if (b.dataset.t !== t) { b.dataset.t = t; b.textContent = c.name; const sm = document.createElement('small'); sm.textContent = c.degree; b.append(sm); }
        b.classList.toggle('down', padsOn.has(i));
      });
      const why = page.warning ? page.warning(ui.stem) : '';
      text($.warn, why); show($.warn, !!why);

      lit($.listen, s.listen); lit($.octave, s.octave); show($.octaveBlock, !kit); show($.songBlock, !kit);
      text($.learnHint, state.learn ? '— now move a knob or fader on the keyboard' : '');
      const now = page.now()[ui.stem];
      for (const [k] of KNOBS) {
        const x = knobs[k], at = now ? now[S.TARGET_ORDER.indexOf(k)] : s[k], learning = state.learn === k;
        setRange(x.range, s[k]); text(x.out, SHOW[k](s[k]));
        text(x.cc, learning ? 'Move it' : 'CC ' + state.global.cc[k]); x.cc.classList.toggle('on', learning);
        x.now.style.setProperty('--x', Math.max(0, Math.min(1, at / (k === 'level' ? 1.5 : 1))).toFixed(3));
        if (k === 'attack' || k === 'release') show(x.row, !kit);
      }
      links.forEach((x, i) => {
        const [src, dst, amt] = s.mods[i];
        choose(x.src, src); choose(x.dst, dst); setRange(x.amount, amt); text(x.out, (amt > 0 ? '+' : '') + pct(amt));
        x.n.classList.toggle('sy-dim', src === 'none' || dst === 'none' || !amt);
      });
      const tilts = s.mods.some((m) => m[0] === 'tilt' || m[0] === 'roll');
      show($.tiltHint, tilts); if (tilts) text($.tiltHint, page.phones || '');
      if (kit) return;

      choose($.root, state.global.keyAuto ? 'auto' : state.global.keyRoot);
      choose($.minor, key ? key.minor : state.global.keyMinor);
      text($.keyHint, state.key.from === 'set' ? S.keyName(key) + ', set by hand.'
        : key ? S.keyName(key) + ', found in the song' + (state.key.confidence < 0.35 ? ', but it is not sure: if it sounds wrong, set it here.' : '.')
        : state.key.status === 'analysing' ? 'Listening to the song for its key...'
        : state.key.status === 'error' ? 'The key could not be found. Set it here.'
        : 'No song is loaded to find it in. The chord pads are in C major until then.');
      press($.scaleLock, s.scaleLock); $.scaleLock.classList.toggle('sy-dim', !key);
      lit($.arp, s.arp); show($.arpBlock, s.arp > 0);
      if (s.arp) {
        lit($.arpRate, s.arpRate); lit($.arpOct, s.arpOct); press($.latch, s.latch);
        text($.arpHint, 'On the song\'s beat while it plays; otherwise at the tempo of Perform (its Tap button sets it).');
      }
    }

    const TYPE = 'The keys here and A to K on the computer\'s keyboard play without it.';
    function drawMidi(midi) {
      const sig = JSON.stringify([midi.devices, midi.want]);
      if (sig !== midiSig && document.activeElement !== $.midi) {
        midiSig = sig; $.midi.textContent = '';
        const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; $.midi.appendChild(o); };
        add('auto', 'Automatic'); for (const d of midi.devices) add(d, d); add('none', 'None');
        if (!['auto', 'none', ...midi.devices].includes(midi.want)) add(midi.want, midi.want + ' (not plugged in)');
        $.midi.value = midi.want;
      }
      const l = midi.last;
      text($.midiHint, midi.loading ? 'Looking...' : midi.error ? midi.error
        : midi.state === 'none' ? 'This browser has no MIDI (Chrome and Edge do). ' + TYPE
        : midi.open ? midi.open + ' is connected.' + (!l ? ' Play a key.' : ' Last: ' + (l.kind === 'cc' ? 'knob CC ' + l.note + ' at ' + l.value : l.kind === 'pad' ? 'pad ' + (S.padOf(l.note) + 1) : 'key ' + noteName(l.note)) + '.')
        : midi.state === 'ask' ? 'Press Connect and allow MIDI. ' + TYPE
        : midi.want === 'none' ? 'Not used.' : 'None found. Plug it in and press Look again. ' + TYPE);
      text($.refresh, midi.state === 'ask' ? 'Connect' : 'Look again'); show($.refresh, midi.state !== 'none');

      const d = page.delay && page.delay();
      show($.delayBlock, !!d);
      if (!d) return;
      if (d.options.join() !== delaySig) {
        delaySig = d.options.join(); $.delay.textContent = '';
        for (const v of d.options) { const b = document.createElement('button'); b.className = 'seg-btn'; b.dataset.value = v; b.textContent = v + ' ms'; b.addEventListener('click', () => d.set(v)); $.delay.appendChild(b); }
      }
      lit($.delay, d.value);
    }

    function addStem() { const name = page.add(); if (name) { letGo(); ui.stem = name; page.opened(); refresh(); } }
    function open(stem) {
      const all = page.stems();
      letGo();
      ui.stem = stem || (all.find((x) => label(x.name)) || all[0] || { name: '' }).name;
      el.hidden = false;
      page.opened(); refresh();
    }
    function close() {
      if (ui.stem === null) return;
      letGo();
      if (page.state().learn) page.send({ learn: '' });
      ui.stem = null; el.hidden = true;
      page.opened();
    }
    return ui;
  }

  window.SSSynthUI = { create };
})();
