// UI: bridge/public/index.html's control surface, with every send({...})
// to the bridge replaced by a direct call into engine.js / motion.js. The
// page IS the player now - no WebSocket, no OSC, no Pd. Layout, dials,
// radar and panels follow the rig's page so it feels the same on a phone,
// and the state model is the rig's too:
//   - A dial, the radar, CENTER, the Position slider or a grabbing hand
//     PLACE a stem: the spot becomes its reference point (stem-control's
//     base) and its phone offset restarts from 0, so phone, fft and preset
//     motion carry on around where it was put (the bridge's handlePlace).
//   - The rotate slider, the phone and group gestures ROTATE: they add to
//     each armed stem's phone offset (the bridge's phoneRotate).
//   - Stem setups: numbered presets plus setups attached to songs; a song
//     loads its own setup, or preset 0 (js/setups.js, the bridge's model).
const { STEMS: ALL_STEMS, DRUM_PARTS, INPUT_STEMS, GEOMETRY, COLOR: STEM_COLOR, SHORT: SHORT_NAME, ICONS, LEFTOVER } = SSStems;
const beingTouched = SSUI.beingTouched;
const IS_PART = new Set(DRUM_PARTS);
// The input stems have no file: they play a sound input (the EXT option, engine.setLive) and stay out
// of the window until added with "+ Add stem". Every stem can take a sound input too.
const IS_INPUT = new Set(INPUT_STEMS);
const stemTitle = (s) => (IS_INPUT.has(s) ? 'INPUT ' + s.slice(5) : s.toUpperCase());

const $ = (id) => document.getElementById(id);
const status = $('status'), val = $('val'), stemLabel = $('stemLabel');
const stemGrid = $('stemGrid'), stemLayer = $('stemLayer');
const songList = $('songList'), songHint = $('songHint');
const prevBtn = $('prevBtn'), playPauseBtn = $('playPauseBtn'), stopBtn = $('stopBtn'), nextBtn = $('nextBtn');
const seekBar = $('seekBar'), posTimeEl = $('posTime'), durTimeEl = $('durTime');
const masterVolSlider = $('masterVolSlider'), masterVolLabel = $('masterVolLabel');
const recordBtn = $('recordBtn'), recordStatus = $('recordStatus');
const slider = $('slider'), sensorBtn = $('sensorBtn'), calibrateBtn = $('calibrateBtn');
const startOverlay = $('startOverlay'), startBtn = $('startBtn');
const dropZone = $('dropZone'), fileInput = $('fileInput'), folderInput = $('folderInput'), folderBtn = $('folderBtn');
const radar = $('radar'), toastEl = $('toast');

const engine = new SSEngine(ALL_STEMS, GEOMETRY);
const motion = new SSMotion(engine);

// base: each stem's layout azimuth (the patch's). azim: what a dial shows
// while a finger is on it. phone: the rotation offset per stem.
const base = {}, widthDeg = {}, azim = {}, volume = {}, phone = {};
for (const s of ALL_STEMS) { base[s] = GEOMETRY[s].azimuth; widthDeg[s] = GEOMETRY[s].width; azim[s] = base[s]; volume[s] = 1; phone[s] = 0; }
let mutedStems = new Set();
let selectedStems = new Set(ALL_STEMS);
// Who moves a stem: its phone, the camera, its spatial motion, or nobody -
// one at a time. Phone and camera leave the spatial motion sources off (the
// phone-only blend); spatial turns them on (the stem's last spatial setup, or
// presets the first time). The spatial menu shows the same choice.
const ctlName = [null, 'phone', 'cam', 'spatial'];
const ctl = {};
for (const s of ALL_STEMS) ctl[s] = 'phone';
// The paired phones (filled in by the pairing block further down): the spatial menu's phone
// picker reads the list and assigns a stem to one phone, or to none ("any phone").
const phoneHub = { phones: [], assignStem() {} };
let panelMode = 'spatial';   // which mode's settings the Motion control menu is showing: 'phone' | 'cam' | 'spatial'
let phonePickSig = '';
function renderPhonePick() {
  const stem = activeSpatialStem, block = $('phonePickBlock'), row = $('phonePickRow');
  block.hidden = !stem || panelMode !== 'phone';
  if (block.hidden) { phonePickSig = ''; return; }
  const owner = phoneHub.phones.find((p) => p.stems && p.stems.includes(stem)) || null;
  // Rebuilt only when something changed: this runs on every panel refresh, and replacing the
  // buttons under a finger would swallow the tap.
  const sig = stem + '|' + phoneHub.phones.map((p) => p.name + (p === owner ? '*' : '')).join(',');
  if (sig === phonePickSig) return;
  phonePickSig = sig;
  row.textContent = '';
  for (const p of phoneHub.phones) {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (owner === p ? ' active' : '');
    b.textContent = p.name;
    b.addEventListener('click', () => phoneHub.assignStem(stem, owner === p ? null : p));
    row.appendChild(b);
  }
  $('phonePickHint').textContent = !phoneHub.phones.length ? 'No phone connected yet. Use "Pair a phone" in the Control window.'
    : owner ? '' : 'Not assigned: every connected phone moves this stem.';
}
const savedBlend = {};
let songs = [], songIndex = -1;
let loadedSong = null;   // the songs[] entry whose audio is in the engine
let loading = null;      // { song, pct, autoplay } while one is decoding
let seeking = false, seekDirty = false;
const spatial = {};
for (const s of ALL_STEMS) spatial[s] = motion.stems[s].params;
let activeSpatialStem = null, activeLedStem = null, activeExtStem = null;
// The Effects menu (js/effects.js): each stem's effect and the motion that turns its knob.
const fxSt = {};
for (const s of ALL_STEMS) fxSt[s] = motion.fx[s].params;
let activeFxStem = null;
let synthUi = null;          // the Instruments panel (js/synthui.js), made once the stems are there
let instruments = null;      // and what it plays (js/synthweb.js)
// Live separate: its choices and whether it runs (filled in further down), and whether its panel is open.
const sep = { on: false }, SEP_STEMS = SSEngine.SEP_STEMS;
let sepOpen = false;
let lastSliderValue = 0;
let dragging = null;
const cards = {};

const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
const buzz = (p) => { if (navigator.vibrate) navigator.vibrate(p); };
const pref = (k, dflt) => { try { const v = localStorage.getItem('spatialstage.' + k); return v === null ? dflt : JSON.parse(v); } catch (e) { return dflt; } };
const setPref = (k, v) => { try { localStorage.setItem('spatialstage.' + k, JSON.stringify(v)); } catch (e) {} };

let toastTimer = null;
function toast(msg, ms) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms || 2800);
}

/* ---------------- start gate ---------------- */

startBtn.addEventListener('click', async () => {
  try {
    await engine.ensure();
  } catch (e) { alert('Could not start audio: ' + e.message); return; }
  motion.start();
  applyOutputPrefs();
  restoreLiveInputs();
  startOverlay.hidden = true;
  status.classList.add('connected');
  refreshStatus();
  buzz(20);
});

// The top line of the radar column: what is loaded and whether it plays.
function refreshStatus() {
  if (!engine.ctx) { status.textContent = 'tap Start to enable audio'; return; }
  if (loading) status.textContent = 'loading ' + loading.song.name + ' ' + Math.round(loading.pct * 100) + '%';
  else if (engine.song && loadedSong) status.textContent = (engine.playing ? '▶ ' : '❚❚ ') + loadedSong.name;
  else status.textContent = songs.length ? 'audio ready · pick a song' : 'audio ready · add a song';
}

/* ---------------- stem cards ---------------- */

// The bar with what plays, the lower half of the cards and the playlist's columns (js/stageui.js, the rig page's same file).
let deviceList = [];         // the sound inputs the browser named last
async function listDevices() { const l = await engine.inputDevices().catch(() => null); if (l) { deviceList = l.filter((d) => d.deviceId && d.deviceId !== 'default'); if (sesWin) sesWin.refresh(); } return l || []; }
let session = null, sources = null, sesWin = null, sesView = null;      // the slots and the timeline (js/session.js), made further down
// The two layers of a stem, the song's own and the live separator's (js/layers.js, which the rig's bridge runs too).
let sepLeaving = false;
const layers = new SSLayers.Layers({
  now: () => ({ playing: engine.playing, position: engine.song ? engine.position() : 0, rate: engine.rate }),
  sep: () => { const st = engine.sep && engine.sep.unit.status.state; return !sep.on || sepLeaving ? 'off' : st === 'running' ? (!sepRunning || sepRunning.source !== 'file' || sepFile.ready ? 'on' : sepFile.state === 'error' ? 'bad' : 'soon') : st === 'error' || st === 'lost' ? 'bad' : 'starting'; },
  hears: () => !!engine.sep && performance.now() - engine.sep.unit.soundAt < 4000,
  start: () => {},
  bar: (t) => {
    if (session && session.state === 'ready' && loadedSong && session.song && session.song.name === loadedSong.name && session.info.beat) return SSLayers.nextBar(session.info.beat, t);
    const b = engine.beatsOf(); return b && b.status === 'ready' && b.data.song ? SSLayers.nextFourth(b.data.song.beats, t) : null;
  },
  gains: (song, live, ms) => engine.setLayers(song, live, ms),
  changed: () => { refreshCards(); stage.bar(); requestRadar(); },
});
engine.stemLayers = layers; layers.strict = true; let layerTimer = 0;
const layerRun = () => { if (!layerTimer) layerTimer = setInterval(() => { layers.tick(); if (!sep.on && !sepBusy && !Object.keys(layers.wait).length) { clearInterval(layerTimer); layerTimer = 0; } }, 25); };
const layerOf = (s) => (IS_INPUT.has(s) ? 'song' : layers.of(s));
const stage = SSStage.create({
  stems: ALL_STEMS, title: stemTitle, colour: (s) => STEM_COLOR[s], isInput: (s) => IS_INPUT.has(s), level: (s) => engine.levelOf(s), muted: (s) => mutedStems.has(s), silent: (s) => engine.silent(s),
  absent: (s) => (IS_INPUT.has(s) || !stemAbsent(s) ? '' : inSeparation(s) ? 'Part of ' + inSeparation(s).slice(3) : engine.song ? 'Not in this song' : ''),
  now: () => ({ name: loadedSong ? loadedSong.name : null, title: loadedSong ? loadedSong.name : loading ? loading.song.name : '', playing: engine.playing, duration: engine.song ? engine.song.duration : 0, loading: loading ? loading.pct : null, sep: sep.on && !engine.playing }),
  session: () => sesView, dj: () => (session ? dj.view().now : null) || null,
  motion: (s) => motionPick.of(s), setMotion: (s, v) => motionPick.set(s, v),
  effects: SSEffects.LIST, effect: (s) => fxSt[s].fx, setEffect: pickEffect,
  open: (s, what) => { if (what === 'input') openExtPanel(s); else if (what === 'effect') openFxPanel(s); else { panelMode = ctl[s] === 'phone' || ctl[s] === 'cam' ? ctl[s] : 'spatial'; openSpatialPanel(s); } },
  opened: (s, what) => (what === 'input' ? activeExtStem === s : what === 'effect' ? activeFxStem === s : activeSpatialStem === s),
  show: () => { if (window.railShow) railShow('stemCol'); },
  library: () => session.library(), songs: () => songs.map((s) => ({ name: s.name, title: s.name, duration: s.duration || null })),
  loop: () => loopState(), setLoop: (m) => setLoop(m),
  // The tempo knob. Not with Live separate (what it separates is as recorded), nor in a browser that cannot keep the pitch.
  tempo: () => (sep.on || (engine.ctx && !engine.stretchable) ? null : { rate: engine.rate }), setTempo: (r) => engine.setRate(r),
});
function pickEffect(s, id) {
  sendFx(s, 'fx', id);
  refreshFxPanel(); refreshCards();
}

function buildCards() {
  stemGrid.textContent = '';
  for (const stem of ALL_STEMS) {
    const c = STEM_COLOR[stem];
    const card = document.createElement('div');
    card.className = 'stem-card' + (IS_PART.has(stem) ? ' part' : '');
    card.style.color = c;
    card.innerHTML =
      '<div class="card-head">' +
        '<svg viewBox="0 0 24 24" stroke="' + c + '">' + ICONS[stem] + '</svg>' +
        '<span class="stem-name">' + stemTitle(stem) + '</span>' +
        '<span class="stem-note"></span>' +
      '</div>' +
      '<div class="level"><div class="level-fill"></div></div>' + SSStage.now +
      '<div class="card-row">' +
        '<div class="knob" data-stem="' + stem + '" tabindex="0" role="slider" aria-label="' + stem + ' position, degrees"' +
          ' aria-valuemin="-180" aria-valuemax="180" title="Drag or tap to place · arrow keys nudge · Home centres">' +
          '<svg viewBox="0 0 64 64">' +
            '<circle class="knob-track" cx="32" cy="32" r="29"></circle>' +
            '<circle class="knob-sel" cx="32" cy="32" r="29" stroke="' + c + '"></circle>' +
            '<line class="knob-ptr" x1="32" y1="32" x2="32" y2="7" stroke="' + c + '"></line>' +
            '<circle class="knob-hub" cx="32" cy="32" r="4" stroke="' + c + '"></circle>' +
          '</svg>' +
        '</div>' +
        '<div class="fader" data-stem="' + stem + '" tabindex="0" role="slider" aria-label="' + stem + ' level, percent"' +
          ' aria-valuemin="0" aria-valuemax="100" title="Level · double-click resets to 100%">' +
          '<div class="fader-fill"></div><div class="fader-cap"></div>' +
        '</div>' +
        '<div class="sc-sw">' +
          '<button class="tog-btn mute-btn" title="Mute">MUTE</button>' +
          '<button class="tog-btn solo-btn" title="Solo: hear only the soloed stems (several can be soloed). Mute and fader are left as they are.">SOLO</button>' +
          '<button class="tog-btn arm-btn" title="Armed: it moves (the slider, and whatever is chosen under Motion). Unarmed: it stays where it was placed.">ARM</button>' +
        '</div>' +
      '</div>' +
      '<div class="card-meta">' +
        '<span class="stem-az">0&deg;</span>' +
        '<button class="tog-btn center-btn" title="Put it in front">Centre</button>' +
        '<button class="tog-btn led-btn" hidden><span class="swatch"></span>LED</button>' +
      '</div>' + stage.foot(stem);
    stemGrid.appendChild(card);
    cards[stem] = {
      card,
      knob: card.querySelector('.knob'),
      fader: card.querySelector('.fader'),
      ptr: card.querySelector('.knob-ptr'),
      sel: card.querySelector('.knob-sel'),
      az: card.querySelector('.stem-az'),
      fill: card.querySelector('.fader-fill'),
      cap: card.querySelector('.fader-cap'),
      arm: card.querySelector('.arm-btn'),
      mute: card.querySelector('.mute-btn'),
      solo: card.querySelector('.solo-btn'),
      led: card.querySelector('.led-btn'),
      level: card.querySelector('.level-fill'),
      note: card.querySelector('.stem-note'),
    };
    stage.bind(stem, card);
    cards[stem].mute.addEventListener('click', () => setMuted(stem, !mutedStems.has(stem)));
    cards[stem].solo.addEventListener('click', () => setSolo(stem, !soloStems.has(stem)));
    cards[stem].arm.addEventListener('click', () => setArmed(stem, !selectedStems.has(stem)));
    card.querySelector('.center-btn').addEventListener('click', () => centerStem(stem));
    // An audio file dropped on a card becomes that stem (adds it, or replaces what it had).
    card.addEventListener('dragover', (ev) => {
      if (!draggingFiles(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      ev.dataTransfer.dropEffect = 'copy';
      card.classList.add('drop-over');
    });
    card.addEventListener('dragleave', (ev) => { if (!card.contains(ev.relatedTarget)) card.classList.remove('drop-over'); });
    card.addEventListener('drop', (ev) => {
      card.classList.remove('drop-over');
      if (!draggingFiles(ev)) return;
      ev.preventDefault(); ev.stopPropagation();
      dragDepth = 0; dropZone.classList.remove('over');
      if (IS_INPUT.has(stem)) { toast(stemTitle(stem) + ' plays a sound input, not a file.'); return; }
      dropOnStem(stem, [...ev.dataTransfer.files].find((f) => /\.(wav|wave|flac|mp3|m4a|aac|mp4|ogg|oga|opus|webm|aif|aiff|caf)$/i.test(f.name) || (f.type || '').startsWith('audio/')));
    });
    card.addEventListener('click', (ev) => {   // anywhere on the card but its controls
      if (ev.target.closest('button, .knob, .fader, .sc-pick')) return;
      if (activeSpatialStem !== stem) { panelMode = ctl[stem] === 'phone' || ctl[stem] === 'cam' ? ctl[stem] : 'spatial'; openSpatialPanel(stem); }
    });
    cards[stem].led.addEventListener('click', () => openLedPanel(stem));
    bindKnob(card.querySelector('.knob'), stem);
    bindFader(card.querySelector('.fader'), stem);
  }
}

// Does the loaded song have drum-kit parts? Their cards (and radar dots)
// are only shown when it does - twelve cards for a song with six stems is
// a screen of dead controls on a phone.
const songHasParts = () => DRUM_PARTS.some((p) => engine.hasStem(p));
// A stem the loaded song has no audio for (with no song loaded: the drum parts) is
// collapsed to its heading and left off the radar and the hands.
// Something out of one of its slots is on it, and not the song.
const playsOwn = (stem) => { const t = sesView && sesView.stems[stem]; return !!t && t.cur !== 'song' && t.cur !== 'none'; };
const stemAbsent = (stem) => IS_INPUT.has(stem) ? !inputAdded[stem] : playsOwn(stem) ? false : inSeparation(stem) ? true : sep.on && SEP_STEMS.includes(stem) ? false
  : engine.song ? stemNote(stem) === 'silent' : IS_PART.has(stem);
const stemShown = (stem) => !stemAbsent(stem);
// While Live separate runs alone, what this stem would play is part of one of its four: 'in drums' or 'in other'.
const inSeparation = (stem) => (sep.on && !engine.playing && layerOf(stem) === 'live' && !SEP_STEMS.includes(stem) && !IS_INPUT.has(stem) && !engine.live[stem] ? (IS_PART.has(stem) ? 'in drums' : 'in other') : '');

// Why a stem has no sound right now, or '' if it has.
function stemNote(stem) {
  if (playsOwn(stem) || IS_INPUT.has(stem) || (sep.on && SEP_STEMS.includes(stem))) return '';   // plays a sound input or Live separate, not the song
  if (!engine.song) return '';
  if (stem === 'drums' && songHasParts()) return 'rest';
  if (!engine.hasStem(stem)) return 'silent';
  return '';
}

// Dial pointer + degree readout show where the stem really is (fft/preset
// motion and smoothing included), except while a finger is on that dial,
// when they follow the finger. Called from the motion tick too, so the
// cards animate along with the radar.
// Writes that would change nothing are skipped. The radar, dials and meters redraw 20 times a second, and
// writing the same text or attribute again still makes the browser restyle, lay out and repaint the page.
function setText(el, s) { s = String(s); if (el.textContent !== s) el.textContent = s; }
function setAttr(el, k, v) { v = String(v); if (el.getAttribute(k) !== v) el.setAttribute(k, v); }
function setStyle(el, k, v) { v = String(v); if (el.style[k] !== v) el.style[k] = v; }
function showEl(el, on) { setStyle(el, 'display', on ? '' : 'none'); }

function refreshPointers() {
  for (const stem of ALL_STEMS) {
    const k = cards[stem];
    if (!k) continue;
    const a = dragging === stem ? (azim[stem] || 0) : motion.stems[stem].effective;
    const rad = a * Math.PI / 180;
    setAttr(k.ptr, 'x2', 32 + 24 * Math.sin(rad));
    setAttr(k.ptr, 'y2', 32 - 24 * Math.cos(rad));
    const deg = Math.round(a);
    if (k.shown !== deg) { k.shown = deg; k.az.textContent = deg + '°'; k.knob.setAttribute('aria-valuenow', deg); }
  }
}

function refreshMeters() {
  stage.levels();
  for (const stem of ALL_STEMS) {
    const k = cards[stem];
    if (k) setStyle(k.level, 'transform', 'scaleX(' + engine.levelOf(stem).toFixed(3) + ')');
  }
}

function refreshCards() {
  stage.cards();
  refreshPointers();
  stemGrid.classList.toggle('no-parts', !songHasParts());
  const ledOn = led.configured;
  for (const stem of ALL_STEMS) {
    const k = cards[stem];
    if (!k) continue;
    k.card.hidden = IS_INPUT.has(stem) && !inputAdded[stem];
    const armed = selectedStems.has(stem);
    k.sel.setAttribute('opacity', armed ? 1 : 0.12);
    k.arm.classList.toggle('armed', armed);
    k.arm.setAttribute('aria-pressed', armed);
    syncControl(stem);
    k.card.classList.toggle('sel', stem === activeSpatialStem);
    const v = volume[stem] === undefined ? 1 : volume[stem];
    k.fill.style.height = (v * 100) + '%';
    k.cap.style.bottom = 'calc(' + (v * 100) + '% - 1.5px)';
    k.fader.setAttribute('aria-valuenow', Math.round(v * 100));
    const m = mutedStems.has(stem);
    k.mute.classList.toggle('muted', m);
    k.solo.classList.toggle('on', soloStems.has(stem));
    k.solo.setAttribute('aria-pressed', soloStems.has(stem));
    k.mute.setAttribute('aria-pressed', m);
    k.card.classList.toggle('muted', m);
    const gone = stemAbsent(stem);
    k.card.style.order = gone ? 1 : 0;   // stems the song has come first
    const part = inSeparation(stem), note = part || (gone ? 'empty' : stemNote(stem));
    k.note.textContent = note;
    k.note.title = note === 'rest' ? 'Whatever the drum parts did not catch' : part ? 'Live separate makes four stems: this one is part of ' + part.slice(3) : gone ? 'Not in this song - drop an audio file on this card to add it' : '';
    k.card.classList.toggle('absent', gone);
    const look = led.cfg.stems[stem];
    k.led.hidden = !ledOn;
    k.led.classList.toggle('open', stem === activeLedStem);
    k.led.style.color = look.on ? look.color : '';
    k.led.querySelector('.swatch').style.background = look.on ? look.color : '#333';
  }
}

// One place for "put this stem at this angle", shared by dial, radar,
// keyboard, CENTER, the Position slider and hand tracking. An armed stem keeps
// its motion (phone, fft, preset) and the reference point moves by whatever
// makes it sound at the angle right now, so motion carries on around where it
// was dropped. An unarmed stem has no motion: the angle is its reference point.
function placeStem(stem, deg) {
  azim[stem] = wrap180(deg);
  const st = motion.stems[stem];
  if (st.armed) {
    motion.setParam(stem, 'base', Math.round(wrap180(azim[stem] - base[stem] - st.motionOut)));
  } else {
    motion.setParam(stem, 'base', Math.round(wrap180(azim[stem] - base[stem])));
    phone[stem] = 0;
    motion.setPhone(stem, 0);
  }
  markModified();
  refreshCards(); requestRadar();
  if (stem === activeSpatialStem) refreshSpatialPanel();
}

// What a finger, a mouse or a hand does to one stem. While a Perform scene runs, the scene decides where the
// stems are: the stem is then held where it was dragged until the next scene, as on the Perform screen, and
// its own place is left alone.
const inScene = () => motion.perf.scene !== 'mine';
function dragStem(stem, deg) {
  if (inScene()) motion.perform({ pin: stem, az: wrap180(deg) }); else placeStem(stem, deg);
}

// Rotation (slider, phone, group drags): adds to each armed stem's phone
// offset. Not a setup change - the rig does not count it as one either.
// `via` ('phone' or 'cam') limits it to stems with that input switched on;
// the slider and the radar ring (no `via`) turn every armed stem.
function rotateArmedBy(d, via, only) {
  if (!d) return;
  for (const stem of selectedStems) {
    if (via && ctl[stem] !== via) continue;
    if (only && !only.includes(stem)) continue;   // a paired phone with its own stems
    phone[stem] = wrap180(phone[stem] + d);
    motion.setPhone(stem, Math.round(phone[stem]));
  }
}

// Placing an unarmed stem does nothing audible (it stays parked at centre),
// which read as a broken dial - say why once per drag.
function hintIfParked(stem) {
  if (!inScene() && !selectedStems.has(stem)) toast(stem.toUpperCase() + ' is unarmed, so it stays at centre - tap ARM to hear it where you put it.', 3600);
}

function bindKnob(el, stem) {
  let id = null, startX = 0, startY = 0, active = false;
  const angleAt = (ev) => {
    const r = el.getBoundingClientRect();
    const dx = ev.clientX - (r.left + r.width / 2);
    const dy = ev.clientY - (r.top + r.height / 2);
    return Math.round(Math.atan2(dx, -dy) * 180 / Math.PI / 5) * 5;
  };
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button > 0) return;
    id = ev.pointerId; startX = ev.clientX; startY = ev.clientY; active = false;
    el.setPointerCapture(id);
  });
  el.addEventListener('pointermove', (ev) => {
    if (id === null) return;
    if (!active) {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      active = true; dragging = stem;
      hintIfParked(stem);
    }
    dragStem(stem, angleAt(ev));
  });
  const end = () => { if (id !== null) { try { el.releasePointerCapture(id); } catch (e) {} } id = null; active = false; dragging = null; };
  // A tap without a drag places the stem where the tap landed.
  el.addEventListener('pointerup', (ev) => {
    if (id !== null && !active) { dragStem(stem, angleAt(ev)); hintIfParked(stem); buzz(10); }
    end();
  });
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 15 : 5;
    let d = 0;
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') d = step;
    else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') d = -step;
    else if (ev.key === 'Home') { ev.preventDefault(); centerStem(stem); return; }
    else return;
    ev.preventDefault();
    dragStem(stem, motion.stems[stem].effective + d);
  });
}

function setArmed(stem, on, quiet) {
  if (on) selectedStems.add(stem); else selectedStems.delete(stem);
  motion.setArmed(stem, on);
  markModified();
  updateStemLabel(); refreshCards(); requestRadar();
  if (!quiet) buzz(15);
}

// A stem with a spatial source in its blend is under spatial control, whatever
// set it (this page, a loaded setup, the sliders).
function syncControl(stem) {
  const st = spatial[stem];
  if (!st) return;
  if (fftWeight(st) > W_ON || presetWeight(st) > W_ON) ctl[stem] = 'spatial';
  else if (ctl[stem] === 'spatial') ctl[stem] = 'phone';
}

function phoneOnlyBlend(stem) {
  const st = spatial[stem];
  st.blendWeights2 = [0, 0]; sendSpatial(stem, 'blendWeights2', [0, 0]);
  st.blendWeights3 = [1, 0, 0]; sendSpatial(stem, 'blendWeights3', [1, 0, 0]);
}

function setControl(stem, to) {   // 'phone' | 'cam' | 'spatial' | null
  const st = spatial[stem];
  const wasSpatial = ctl[stem] === 'spatial';
  if (to === 'spatial') {
    if (!wasSpatial) {
      const b = savedBlend[stem];
      if (b) {
        st.blendMode = b.mode; sendSpatial(stem, 'blendMode', b.mode);
        st.blendWeights2 = b.w2.slice(); sendSpatial(stem, 'blendWeights2', b.w2.slice());
        st.blendWeights3 = b.w3.slice(); sendSpatial(stem, 'blendWeights3', b.w3.slice());
      }
      // Nothing from FFT or presets yet (never spatial, or saved as phone-only): start on Presets.
      if (fftWeight(st) <= W_ON && presetWeight(st) <= W_ON) {
        st.blendMode = 0; sendSpatial(stem, 'blendMode', 0);
        st.blendWeights2 = [0, 1]; sendSpatial(stem, 'blendWeights2', [0, 1]);
      }
    }
  } else if (wasSpatial) {
    savedBlend[stem] = { mode: st.blendMode, w2: st.blendWeights2.slice(), w3: st.blendWeights3.slice() };
    phoneOnlyBlend(stem);
  }
  ctl[stem] = to;
  refreshCards(); refreshSpatialPanel();
}

// CENTER: wherever the stem is heard from right now becomes front. Its reference point (base) moves
// by that much, so phone, FFT and preset motion carry on around the new front instead of being
// dropped; the phone offset is left alone. An unarmed stem sits at its reference point.
function centerStem(stem) {
  if (inScene()) { dragStem(stem, 0); buzz(15); return; }
  const m = motion.stems[stem];
  const here = selectedStems.has(stem) ? m.effective : wrap180(base[stem] + m.params.base);
  motion.setParam(stem, 'base', Math.round(wrap180(m.params.base - here)));
  azim[stem] = 0;
  markModified();
  refreshCards(); requestRadar();
  if (stem === activeSpatialStem) refreshSpatialPanel();
  buzz(15);
}

function setVolume(stem, v) {
  volume[stem] = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
  engine.setVolume(stem, volume[stem]);
  markModified();
  refreshCards();
}

// The fader leaves `dragging` alone: that flag makes the dial pointer follow
// the raw dial value instead of the stem's real position, so setting it
// here made the pointer jump whenever a level was touched on a stem that
// was moving (or parked because it was unarmed).
function bindFader(el, stem) {
  let id = null;
  const levelAt = (ev) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(1, 1 - (ev.clientY - r.top) / r.height));
  };
  el.addEventListener('pointerdown', (ev) => { if (ev.button > 0) return; id = ev.pointerId; el.setPointerCapture(id); setVolume(stem, levelAt(ev)); });
  el.addEventListener('pointermove', (ev) => { if (id !== null) setVolume(stem, levelAt(ev)); });
  el.addEventListener('pointerup', () => { if (id !== null) { try { el.releasePointerCapture(id); } catch (e) {} id = null; } });
  el.addEventListener('pointercancel', () => { id = null; });
  el.addEventListener('dblclick', () => setVolume(stem, 1));
  el.addEventListener('keydown', (ev) => {
    const step = ev.shiftKey ? 0.1 : 0.05;
    const v = volume[stem];
    if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') setVolume(stem, v + step);
    else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') setVolume(stem, v - step);
    else if (ev.key === 'Home') setVolume(stem, 1);
    else if (ev.key === 'End') setVolume(stem, 0);
    else return;
    ev.preventDefault();
  });
}

// Solo: only the soloed stems are heard (the engine silences the rest without touching their mute
// or fader). Not part of a setup.
const soloStems = new Set();
function setSolo(stem, on) {
  if (on) soloStems.add(stem); else soloStems.delete(stem);
  engine.setSolo(soloStems);
  refreshCards();
  buzz(15);
}

function setMuted(stem, m, quiet) {
  if (m) mutedStems.add(stem); else mutedStems.delete(stem);
  engine.setMuted(stem, m);
  markModified();
  refreshCards(); requestRadar();
  if (!quiet) buzz(15);
}

/* ---------------- spatial (motion) advanced panel ---------------- */

const spatialPanel = $('spatialPanel'), spatialStemName = $('spatialStemName');
const sourceRow = $('sourceRow'), mixRow = $('mixRow'), fftSection = $('fftSection'), presetSection = $('presetSection');
const fftModeRow = $('fftModeRow'), fftSrcRow = $('fftSrcRow'), presetModeRow = $('presetModeRow');
const smoothingModeRow = $('smoothingModeRow'), smoothingLabel = $('smoothingLabel'), smoothingHint = $('smoothingHint');
const fftSrcBlock = $('fftSrcBlock'), presetRateBlock = $('presetRateBlock');
const ts2El = $('ts2');
const presetRateEl = $('presetRate'), smoothingSliderEl = $('smoothingSlider');
const spatialBaseEl = $('spatialBase');
const beatBlock = $('beatBlock'), beatEveryRow = $('beatEveryRow'), beatFollowRow = $('beatFollowRow');
const beatSenseRow = $('beatSenseRow'), beatSenseBlock = $('beatSenseBlock'), beatStepsRow = $('beatStepsRow'), beatPatternRow = $('beatPatternRow');
const beatNudgeEl = $('beatNudge'), beatNudgeOutEl = $('beatNudgeOut'), beatsHintEl = $('beatsHint');
ALL_STEMS.forEach((s, i) => {
  const btn = document.createElement('button');
  btn.className = 'seg-btn';
  btn.dataset.value = i;
  btn.textContent = s.charAt(0).toUpperCase() + s.slice(1);
  fftSrcRow.appendChild(btn);
});
const fftMixBtn = document.createElement('button');   // Beat steps can also follow the whole mix
fftMixBtn.className = 'seg-btn'; fftMixBtn.dataset.value = ALL_STEMS.length; fftMixBtn.textContent = 'Whole mix'; fftMixBtn.hidden = true;
fftSrcRow.appendChild(fftMixBtn);

function sendSpatial(stem, param, value) { motion.setParam(stem, param, value); markModified(); }

function setSegActive(row, value) {
  row.querySelectorAll('.seg-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.value == value);
  });
}
function bindSegRow(row, onPick) {
  row.querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => onPick(isNaN(Number(btn.dataset.value)) ? btn.dataset.value : Number(btn.dataset.value)));
  });
}

// How much the FFT and preset sources actually reach the output (the
// rig's fftWeight/presetWeight): two-stage is
// final = blend(blend(phone, fft, ts1), preset, ts2); three-way is plain
// weights. A mode button is only lit while its source is really in the mix.
const fftWeight = (st) => st.blendMode === 1 ? st.blendWeights3[1] : st.blendWeights2[0] * (1 - st.blendWeights2[1]);
const presetWeight = (st) => st.blendMode === 1 ? st.blendWeights3[2] : st.blendWeights2[1];
const W_ON = 0.005;

// Off -> that source's weight to 0. A mode while the source is off -> pick
// it AND give the source a half share, since choosing a motion is asking
// to hear it.
function setSourceOn(stem, which, on) {
  const st = spatial[stem];
  if (st.blendMode === 1) {
    const w = st.blendWeights3.slice();
    const i = which === 'fft' ? 1 : 2;
    w[i] = on ? 0.5 : 0;
    if (!on && w[0] + w[1] + w[2] <= 0) w[0] = 1;   // never leave nothing at all
    sendSpatial(stem, 'blendWeights3', w);
  } else {
    const w = st.blendWeights2.slice();
    if (which === 'fft') {
      w[0] = on ? 0.5 : 0;
      if (on && w[1] > 0.5) w[1] = 0.5;   // a full preset share would still drown it out
    } else {
      w[1] = on ? 0.5 : 0;
    }
    sendSpatial(stem, 'blendWeights2', w);
  }
}

bindSegRow($('ctlRow'), (v) => { if (activeSpatialStem) setControl(activeSpatialStem, ctlName[v]); });
// Motion from: FFT, Presets or both. Always the two-stage blend with the phone share at 0
// (blendWeights2 = [phone<->FFT, (phone+FFT)<->preset]): FFT [1,0], Presets [0,1], Mixed [1,0.5].
bindSegRow(sourceRow, (v) => {
  const stem = activeSpatialStem;
  if (!stem) return;
  sendSpatial(stem, 'blendMode', 0);
  sendSpatial(stem, 'blendWeights2', v === 0 ? [1, 0] : v === 1 ? [0, 1] : [1, 0.5]);
  refreshSpatialPanel();
});
bindSegRow(fftModeRow, (v) => {
  const stem = activeSpatialStem;
  if (!stem) return;
  if (v < 0) setSourceOn(stem, 'fft', false);
  else {
    sendSpatial(stem, 'fftMode', v);
    if (fftWeight(spatial[stem]) <= W_ON) setSourceOn(stem, 'fft', true);
    if (v === 6) {
      // Beat steps are positions: blended with the phone or a preset they would land halfway
      // between speakers, so give the FFT source all of it (the blend rows can still be changed).
      sendSpatial(stem, 'blendMode', 0);
      sendSpatial(stem, 'blendWeights2', [1, 0]);
      const src = spatial[stem].fftSrc;
      if (!IS_INPUT.has(ALL_STEMS[src])) sendSpatial(stem, 'beatSrc', src);   // the stem row above is the beat source too
      engine.beatsOf();   // start analysing the song now rather than at the first tick
    }
  }
  refreshSpatialPanel();
});
for (const [row, param] of [[beatEveryRow, 'beatEvery'], [beatStepsRow, 'beatSteps'], [beatPatternRow, 'beatPattern'], [beatFollowRow, 'beatFollow'], [beatSenseRow, 'beatSense']]) {
  bindSegRow(row, (v) => { if (activeSpatialStem) { sendSpatial(activeSpatialStem, param, v); refreshSpatialPanel(); } });
}
beatNudgeEl.addEventListener('input', () => {
  if (!activeSpatialStem) return;
  const v = Number(beatNudgeEl.value);
  sendSpatial(activeSpatialStem, 'beatNudge', v);
  beatNudgeOutEl.textContent = v + ' ms';
});

// What the Beat steps block says about the song's analysis and the chosen source.
function beatsHintText(st) {
  const live = engine.liveMotion('mix');
  if (live) {
    const name = st.beatSrc >= ALL_STEMS.length ? 'mix' : ALL_STEMS[st.beatSrc], src = name === 'mix' ? name : engine.heardSource(st.beatSrc);
    const heard = name === 'mix' ? 'the mix' : src, note = src !== name ? ' (live, ' + name + ' is part of ' + src + ')' : '';
    if (st.beatFollow === 1) { const n = live.hits(src)[st.beatSense]; return (n ? n + ' peaks in ' + heard + ' in the last 10 seconds, heard live' : 'No peaks heard in ' + heard + ' yet') + note; }
    const b = live.beat(live.at(engine.ctx.currentTime));
    return (b.bpm ? b.bpm.toFixed(1) + ' BPM, heard live · ' + Math.round(b.confidence * 100) + '% sure' : 'Listening for the beat: it needs a few seconds of music') + note;
  }
  const entry = engine.song ? engine.beatsOf() : null;
  if (!entry) return 'Load a song to find its beats.';
  if (entry.status === 'analysing') return 'Analysing this song for beats (' + entry.progress + '%)...';
  if (entry.status === 'error') return 'Could not analyse this song: ' + (entry.message || 'unknown error');
  const name = st.beatSrc >= ALL_STEMS.length ? 'song' : ALL_STEMS[st.beatSrc];
  const src = name === 'song' ? entry.data.song : entry.data.stems[name];
  const what = name === 'song' ? 'the mix' : 'the ' + name + ' stem';
  if (st.beatFollow === 1) {
    const n = src ? SSMotion.peakTimes(src, st.beatSense).length : 0;
    return n ? n + ' peaks in ' + what + ' at this sensitivity' : 'No peaks found in ' + what + ' — this stem will sit still. Try a higher sensitivity or the whole mix.';
  }
  if (!src || !src.beats.length) return 'No steady beat found in ' + what + ' — this stem will sit still. Try Every peak, or the whole mix.';
  return src.bpm.toFixed(1) + ' BPM · ' + src.beats.length + ' beats · ' + Math.round(src.confidence * 100) + '% sure' +
    (src.forced ? ' · following the song tempo' : '');
}
// One stem row for every algorithm. Beat steps takes its beats from the same choice (a stem, or the
// whole mix) so it never asks again; the other algorithms analyse the stem, and the whole mix is
// only offered for beats.
bindSegRow(fftSrcRow, (v) => {
  const stem = activeSpatialStem;
  if (!stem) return;
  if (v < ALL_STEMS.length) sendSpatial(stem, 'fftSrc', v);
  if (v >= ALL_STEMS.length || !IS_INPUT.has(ALL_STEMS[v])) sendSpatial(stem, 'beatSrc', v);   // a live input has no beats to analyse
  refreshSpatialPanel();
});
bindSegRow(presetModeRow, (v) => {
  const stem = activeSpatialStem;
  if (!stem) return;
  sendSpatial(stem, 'presetMode', v);
  refreshSpatialPanel();
});
bindSegRow(smoothingModeRow, (v) => { if (activeSpatialStem) { sendSpatial(activeSpatialStem, 'smoothingMode', v); refreshSpatialPanel(); } });

function wireWeightSlider(el, out, apply) {
  el.addEventListener('input', () => {
    if (!activeSpatialStem) return;
    apply(activeSpatialStem, Number(el.value));
    out.textContent = Number(el.value).toFixed(2);
    refreshSpatialRows();   // a weight dragged to or from 0 turns a source off or on
  });
}
const weightAt = (param, i) => (stem, v) => {
  const arr = spatial[stem][param].slice(); arr[i] = v; sendSpatial(stem, param, arr);
};
wireWeightSlider(ts2El, $('ts2Out'), (stem, v) => { sendSpatial(stem, 'blendMode', 0); sendSpatial(stem, 'blendWeights2', [1, v]); });
wireWeightSlider(presetRateEl, $('presetRateOut'), (stem, v) => sendSpatial(stem, 'presetRate', v));
wireWeightSlider(smoothingSliderEl, $('smoothingOut'), (stem, v) => sendSpatial(stem, 'smoothing', v));
// Shown as the stem's actual direction (layout azimuth + reference offset),
// the same number the dial and radar show, rather than the raw offset.
spatialBaseEl.addEventListener('input', () => {
  const stem = activeSpatialStem;
  if (!stem) return;
  $('spatialBaseOut').textContent = Math.round(Number(spatialBaseEl.value)) + '°';
  dragStem(stem, Number(spatialBaseEl.value));
});

// The PHONE / CAM / SPATIAL buttons on a stem card: every press turns that mode on or off for the
// stem (on -> off, off -> on) and shows that mode's settings in the stem's menu, opening it if it
// was closed. The menu stays open; its x closes it.
const MODE_LABEL = { phone: 'PHONE', cam: 'CAMERA', spatial: 'SPATIAL' };
const motionPick = SSStage.motionKit({
  ctl, spatial, put: (s, p, v) => { sendSpatial(s, p, v); }, control: setControl, arm: (s) => { if (!selectedStems.has(s)) setArmed(s, true); }, fft: fftWeight, preset: presetWeight,
  beats: (s) => { const src = spatial[s].fftSrc; if (!IS_INPUT.has(ALL_STEMS[src])) { sendSpatial(s, 'beatSrc', src); } engine.beatsOf(); },
  settings: (s, mode, open) => { panelMode = mode; if (open && activeSpatialStem !== s) openSpatialPanel(s); else if (activeSpatialStem === s) refreshSpatialPanel(); refreshCards(); },
});
function openSpatialPanel(stem) {
  activeSpatialStem = (activeSpatialStem === stem) ? null : stem;
  spatialPanel.hidden = activeSpatialStem === null;
  if (activeSpatialStem) {
    spatialStemName.textContent = stemTitle(stem);
    spatialStemName.style.color = STEM_COLOR[stem];
    refreshSpatialPanel();
  }
  syncSideCol();
  refreshCards();
}
$('spatialCloseBtn').addEventListener('click', () => { if (activeSpatialStem) openSpatialPanel(activeSpatialStem); });

// The menus share one place, over the right edge of the page (a whole screen on a phone), one at a time: the
// one just opened closes the one that was there.
let sideMenu = '', sideBusy = false;
function syncSideCol() {
  if (sideBusy) return;                 // closing an instrument's panel calls this again
  const menus = {
    spatial: [activeSpatialStem !== null, () => { activeSpatialStem = null; spatialPanel.hidden = true; }],
    effect: [activeFxStem !== null, () => { activeFxStem = null; fxPanel.hidden = true; }],
    input: [activeExtStem !== null, () => { activeExtStem = null; extPanel.hidden = true; }],
    led: [activeLedStem !== null, () => { activeLedStem = null; ledPanel.hidden = true; }],
    synth: [synthOpen(), () => synthUi.close()],
    sep: [sepOpen, () => { sepOpen = false; $('sepPanel').hidden = true; }],
  };
  const open = Object.keys(menus).filter((m) => menus[m][0]), now = open.find((m) => m !== sideMenu) || open[0] || '';
  sideBusy = true;
  for (const m of open) if (m !== now) menus[m][1]();
  sideBusy = false;
  const el = $('sideCol');
  el.hidden = !now;
  if (now !== sideMenu) el.scrollTop = 0;
  sideMenu = now;
  if (typeof railSync === 'function') railSync();
}

// Which choices are lit and which sub-rows are shown. Only what is actually
// shaping the stem's motion is highlighted: an FFT or preset source with no
// weight in the blend shows "Off", and the rows that only matter for it
// (audio source, rate) are hidden until it is on.
function hideUnusedInputs(row) {   // an input stem that is not in the window is offered as a source only while it is the one in use
  for (const b of row.children) { const s = ALL_STEMS[b.dataset.value]; if (s) b.hidden = IS_INPUT.has(s) && !inputAdded[s] && !b.classList.contains('active'); }
}
function refreshSpatialRows() {
  if (!activeSpatialStem) return;
  const st = spatial[activeSpatialStem];
  syncControl(activeSpatialStem);
  setSegActive($('ctlRow'), Math.max(0, ctlName.indexOf(ctl[activeSpatialStem])));
  spatialStemName.textContent = stemTitle(activeSpatialStem) + ' · ' + MODE_LABEL[panelMode] + (ctl[activeSpatialStem] === panelMode ? '' : ' (off)');
  renderPhonePick();
  for (const [id, mode] of [['secPhone', 'phone'], ['secCam', 'cam'], ['secSpatial', 'spatial']]) document.getElementById(id).hidden = panelMode !== mode;
  const fftOn = fftWeight(st) > W_ON, presetOn = presetWeight(st) > W_ON;
  setSegActive(sourceRow, fftOn && presetOn ? 2 : presetOn ? 1 : fftOn ? 0 : -1);
  mixRow.hidden = !(fftOn && presetOn);
  fftSection.hidden = presetOn && !fftOn;     // Presets only: no FFT settings
  presetSection.hidden = fftOn && !presetOn;  // FFT only: no preset motion settings
  setSegActive(fftModeRow, fftOn ? st.fftMode : -1);
  setSegActive(fftSrcRow, fftOn && st.fftMode === 6 ? st.beatSrc : st.fftSrc);
  hideUnusedInputs(fftSrcRow);
  fftMixBtn.hidden = !(fftOn && st.fftMode === 6);
  setSegActive(presetModeRow, st.presetMode >= 0.5 ? 1 : 0);
  const levelMode = st.smoothingMode === 1 || st.smoothingMode === 2;
  setSegActive(smoothingModeRow, st.smoothingMode || 0);
  smoothingLabel.textContent = levelMode ? 'Max' : 'Amount';
  smoothingHint.hidden = !levelMode;
  if (levelMode) {
    smoothingHint.textContent = (st.smoothingMode === 1 ? 'Quiet = smooth glide, loud = up to Max.' : 'Loud = smooth glide, quiet = up to Max.') +
      ' Now ' + motion.stems[activeSpatialStem].smoothingNow.toFixed(2) + '.';
  }
  const beatsOn = fftOn && st.fftMode === 6;
  beatBlock.hidden = !beatsOn;
  if (beatsOn) {
    setSegActive(beatEveryRow, st.beatEvery);
    setSegActive(beatStepsRow, st.beatSteps);
    setSegActive(beatPatternRow, st.beatPattern);
    setSegActive(beatFollowRow, st.beatFollow);
    setSegActive(beatSenseRow, st.beatSense);
    beatSenseBlock.hidden = st.beatFollow !== 1;
    if (!beingTouched(beatNudgeEl)) beatNudgeEl.value = st.beatNudge;
    beatNudgeOutEl.textContent = st.beatNudge + ' ms';
    beatsHintEl.textContent = beatsHintText(st);
  }
  presetRateBlock.hidden = !presetOn;
}

// Sound events fold away: the section is long and most stems never use it.
document.getElementById('evToggle').addEventListener('click', () => {
  const body = document.getElementById('evBody'), btn = document.getElementById('evToggle');
  body.hidden = !body.hidden;
  btn.setAttribute('aria-expanded', String(!body.hidden));
  btn.innerHTML = (body.hidden ? '&#9656; ' : '&#9662; ') + btn.innerHTML.slice(2);
});

function refreshSpatialPanel() {
  if (!activeSpatialStem) return;
  const st = spatial[activeSpatialStem];
  refreshSpatialRows();
  const fw = fftWeight(st), pw = presetWeight(st), mix = fw + pw > 0 ? pw / (fw + pw) : 0.5;   // share of the preset in the FFT/preset mix
  if (!beingTouched(ts2El)) ts2El.value = mix;
  $('ts2Out').textContent = mix.toFixed(2);
  presetRateEl.value = st.presetRate; $('presetRateOut').textContent = st.presetRate.toFixed(2);
  const pos = Math.round(wrap180(base[activeSpatialStem] + st.base));
  if (!beingTouched(spatialBaseEl)) spatialBaseEl.value = pos;
  $('spatialBaseOut').textContent = pos + '°';
  smoothingSliderEl.value = st.smoothing; $('smoothingOut').textContent = st.smoothing.toFixed(2);
  refreshBand();
  refreshEventRows();
}

// Band that moves (js/effects.js BAND_*): Off or a preset; From / To set any band, 20 Hz - 20 kHz on a
// log scale. Only that band of the stem follows its motion; the rest stays at front centre.
const mvBandListenRow = $('mvBandListenRow');
const mvBandRow = $('mvBandRow'), mvBandLoEl = $('mvBandLo'), mvBandHiEl = $('mvBandHi');
const bandPos = (hz) => Math.round(1000 * Math.log(hz / 20) / Math.log(1000));
const bandHz = (v) => Math.round(20 * Math.pow(1000, v / 1000));
const fmtHz = (hz) => hz >= 1000 ? (hz / 1000).toFixed(hz >= 10000 ? 0 : 1) + ' kHz' : hz + ' Hz';
[{ name: 'Off' }, ...SSEffects.BAND_PRESETS].forEach((b, k) => {
  const el = document.createElement('button');
  el.className = 'seg-btn'; el.dataset.value = k - 1; el.textContent = b.name;
  el.title = b.lo ? fmtHz(b.lo) + ' to ' + fmtHz(b.hi) + ' moves' : 'the whole stem moves';
  mvBandRow.appendChild(el);
});
bindSegRow(mvBandRow, (v) => {
  const stem = activeSpatialStem;
  if (!stem) return;
  if (v < 0) { sendFx(stem, 'bandOn', 0); sendFx(stem, 'bandListen', 0); }
  else { const b = SSEffects.BAND_PRESETS[v]; sendFx(stem, 'bandLo', b.lo); sendFx(stem, 'bandHi', b.hi); sendFx(stem, 'bandOn', 1); }
  refreshBand();
});
for (const [el, param] of [[mvBandLoEl, 'bandLo'], [mvBandHiEl, 'bandHi']]) {
  el.addEventListener('input', () => {
    const stem = activeSpatialStem;
    if (!stem) return;
    const st = fxSt[stem];
    let hz = bandHz(Number(el.value));
    // From stays at least a third of an octave below To.
    hz = param === 'bandLo' ? Math.min(hz, Math.round(st.bandHi / 1.26)) : Math.max(hz, Math.round(st.bandLo * 1.26));
    sendFx(stem, param, hz);
    if (!st.bandOn) sendFx(stem, 'bandOn', 1);
    refreshBand();
  });
}
bindSegRow(mvBandListenRow, (v) => { if (activeSpatialStem) { sendFx(activeSpatialStem, 'bandListen', v); refreshBand(); } });
// What the band holds, in words, and a warning when it is too low or too narrow to carry much.
function bandHint(st) {
  const lo = Math.min(st.bandLo, st.bandHi), hi = Math.max(st.bandLo, st.bandHi);
  let t = fmtHz(lo) + ' to ' + fmtHz(hi) + ' follows the motion; the rest stays in front, centred. You hear the split only while the stem is away from the front. Moving only / Still only play one part alone.';
  if (hi <= 60) t = 'Almost nothing in most stems lives below 60 Hz: with this band nearly all of the stem stays still. ' + t;
  else if (hi / lo < 2) t = 'This band is under an octave wide, so very little of the stem moves. ' + t;
  return t;
}
function refreshBand() {
  if (!activeSpatialStem) return;
  const st = fxSt[activeSpatialStem];
  setSegActive(mvBandListenRow, st.bandListen);
  $('mvBandHint').textContent = bandHint(st);
  const k = SSEffects.BAND_PRESETS.findIndex((b) => b.lo === st.bandLo && b.hi === st.bandHi);
  mvBandRow.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.value) === (!st.bandOn ? -1 : k >= 0 ? k : -2)));   // -2: a custom band, no button lit
  $('mvBandBlock').hidden = !st.bandOn;
  if (!beingTouched(mvBandLoEl)) mvBandLoEl.value = bandPos(st.bandLo);
  if (!beingTouched(mvBandHiEl)) mvBandHiEl.value = bandPos(st.bandHi);
  $('mvBandLoOut').textContent = fmtHz(st.bandLo);
  $('mvBandHiOut').textContent = fmtHz(st.bandHi);
}

/* ---------------- sound events (js/events.js) ---------------- */

// The Sound events section of the spatial menu. Same controls, same values as the rig page's;
// the layer itself runs in motion.js (StemMotion._events).
const evOnRow = $('evOnRow'), evTypesRow = $('evTypesRow'), evModeRow = $('evModeRow'), evAimRow = $('evAimRow');
const evCurveRow = $('evCurveRow'), evCuesRow = $('evCuesRow'), evTestRow = $('evTestRow');
const evSenseEl = $('evSense'), evSpeedEl = $('evSpeed'), evRoomEl = $('evRoom');
const EV_MODE_HINT = [
  'Override: the event takes the stem over for its path, then glides it back to where it was.',
  'Offset: the path is drawn around wherever the stem already is, on top of its phone, camera or preset motion.',
  'Modulate: the stem keeps its direction; the event speeds up its preset motion (turn Preset motion on to hear it) and moves it nearer or further.',
];
function setBitsActive(row, mask) {
  row.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', (mask & Number(b.dataset.value)) !== 0));
}
const evSet = (param) => (v) => { if (activeSpatialStem) { sendSpatial(activeSpatialStem, param, v); refreshEventRows(); } };
const evToggleBit = (param) => (bit) => { if (activeSpatialStem) { sendSpatial(activeSpatialStem, param, spatial[activeSpatialStem][param] ^ bit); refreshEventRows(); } };
bindSegRow(evOnRow, evSet('evOn'));
bindSegRow(evModeRow, evSet('evMode'));
bindSegRow(evAimRow, evSet('evAim'));
bindSegRow(evCurveRow, evSet('evCurve'));
bindSegRow(evTypesRow, evToggleBit('evTypes'));
bindSegRow(evCuesRow, evToggleBit('evCues'));
bindSegRow(evTestRow, (type) => { if (activeSpatialStem) { motion.fireEvent(activeSpatialStem, type); buzz(15); } });
for (const [el, param, fmt] of [[evSenseEl, 'evSense', (v) => Math.round(v * 100) + '%'], [evSpeedEl, 'evSpeed', (v) => v.toFixed(2) + '×'], [evRoomEl, 'evRoom', (v) => v + ' m']]) {
  el.addEventListener('input', () => {
    if (!activeSpatialStem) return;
    const v = Number(el.value);
    sendSpatial(activeSpatialStem, param, v);
    $(param + 'Out').textContent = fmt(v);
    if (param === 'evRoom') refreshEventRows();
  });
}
function evCuesHintText(st) {
  if (!(st.evCues & SSEvents.CUE_BIT.doppler)) return '';
  const rest = SSEvents.cues(1, st).delayMs;
  return 'Doppler plays this stem about ' + rest.toFixed(0) + ' ms late even at rest (the room size sets how much a fly-by bends).';
}
function refreshEventRows() {
  if (!activeSpatialStem) return;
  const st = spatial[activeSpatialStem];
  setSegActive(evOnRow, st.evOn);
  setBitsActive(evTypesRow, st.evTypes);
  setSegActive(evModeRow, st.evMode);
  setSegActive(evAimRow, st.evAim);
  setSegActive(evCurveRow, st.evCurve);
  setBitsActive(evCuesRow, st.evCues);
  $('evModeHint').textContent = EV_MODE_HINT[st.evMode];
  $('evRoomRow').hidden = !(st.evCues & SSEvents.CUE_BIT.doppler);
  $('evCuesHint').textContent = evCuesHintText(st);
  $('evCuesHint').hidden = !$('evCuesHint').textContent;
  if (!beingTouched(evSenseEl)) evSenseEl.value = st.evSense;
  if (!beingTouched(evSpeedEl)) evSpeedEl.value = st.evSpeed;
  if (!beingTouched(evRoomEl)) evRoomEl.value = st.evRoom;
  $('evSenseOut').textContent = Math.round(st.evSense * 100) + '%';
  $('evSpeedOut').textContent = st.evSpeed.toFixed(2) + '×';
  $('evRoomOut').textContent = st.evRoom + ' m';
  refreshEventNow();
}
// The live line under Listen: what the detector hears (level, air) and what it is doing.
function refreshEventNow() {
  if (!activeSpatialStem) return;
  const st = spatial[activeSpatialStem], m = motion.stems[activeSpatialStem], L = m.events, ev = m.ev;
  const listening = st.evOn === 1;
  const level = listening ? Math.max(0, Math.min(1, (L.level - 40) / 60)) : 0;
  const air = listening && L.level > SSEvents.GATE ? Math.max(0, Math.min(1, (L.bright + 40) / 40)) : 0;
  $('evLevelBar').style.width = Math.round(level * 100) + '%';
  $('evAirBar').style.width = Math.round(air * 100) + '%';
  const tag = $('evTag');
  const label = ev && ev.label;
  tag.textContent = label || (listening ? (m.armed ? 'listening' : 'not armed') : 'off');
  tag.classList.toggle('live', !!label);
  tag.classList.toggle('flash', !!(ev && ev.flash));
}

/* ---------------- effects (js/effects.js; motion.js FxKnob; engine.setEffect) ---------------- */

// The Effects menu: which effect a stem plays, and which stem's position knob drives it (its own, or any
// other stem of the session). There is no second set of motion controls: what turns that knob turns the effect.
// Kept in this browser. The rig page has the same menu, run by the bridge and Pd (bridge/public/index.html).
const fxPanel = $('fxPanel'), fxTypeRow = $('fxTypeRow'), fxStemRow = $('fxStemRow'), fxKnobSel = $('fxKnobSel'), fxMixEl = $('fxMix');
for (const e of SSEffects.LIST) {
  const b = document.createElement('button');
  b.className = 'seg-btn'; b.dataset.value = e.id; b.textContent = e.name;
  fxTypeRow.appendChild(b);
}
let fxSaveTimer = null;
function saveFx() { clearTimeout(fxSaveTimer); fxSaveTimer = setTimeout(() => setPref('effects', motion.fxSnapshot()), 300); }
function sendFx(stem, param, value) {
  motion.setFxParam(stem, param, value);
  if (param === 'fx' || param === 'fxMix') engine.setEffect(stem, fxSt[stem].fx, fxSt[stem].fxMix);
  if (param.startsWith('band')) engine.setBand(stem, fxSt[stem].bandOn, fxSt[stem].bandLo, fxSt[stem].bandHi, fxSt[stem].bandListen);
  saveFx();
}
// Restore what this browser had.
(function () {
  const saved = pref('effects', null);
  ALL_STEMS.forEach((s, i) => {
    const v = SSEffects.normalise(saved && saved[s], i, ALL_STEMS.length);
    for (const k in v) motion.setFxParam(s, k, v[k]);
    engine.setEffect(s, v.fx, v.fxMix);
    engine.setBand(s, v.bandOn, v.bandLo, v.bandHi, v.bandListen);
  });
})();

function openFxPanel(stem) {
  activeFxStem = activeFxStem === stem ? null : stem;
  fxPanel.hidden = activeFxStem === null;
  if (activeFxStem) refreshFxPanel();
  syncSideCol(); refreshCards();
}
$('fxCloseBtn').addEventListener('click', () => { if (activeFxStem) openFxPanel(activeFxStem); });

// The stem chips at the top: every stem the song has (and added inputs).
let fxStemSig = '';
function renderFxStemRow() {
  const shown = ALL_STEMS.filter(stemShown);
  const sig = shown.join(',') + '|' + shown.map((s) => fxSt[s].fx).join(',');
  if (sig !== fxStemSig) {
    fxStemSig = sig;
    fxStemRow.textContent = '';
    for (const s of shown) {
      const b = document.createElement('button');
      b.className = 'seg-btn'; b.dataset.value = s;
      b.textContent = stemTitle(s) + (fxSt[s].fx ? ' ·' : '');
      b.title = fxSt[s].fx ? SSEffects.LIST[fxSt[s].fx].name : 'no effect';
      b.addEventListener('click', () => { activeFxStem = s; refreshFxPanel(); refreshCards(); });
      fxStemRow.appendChild(b);
    }
  }
  setSegActive(fxStemRow, activeFxStem);
}

// Whose knob: none, the stem's own, then the others the song has (and the chosen one, should it be gone from it).
let fxKnobSig = '';
function renderFxKnobSel(stem, st) {
  const own = ALL_STEMS.indexOf(stem), at = ALL_STEMS.filter(stemShown).map((s) => ALL_STEMS.indexOf(s));
  const list = [own, ...ALL_STEMS.map((s, i) => i).filter((i) => i !== own && (at.includes(i) || i === st.knobSrc))], sig = list.join();
  if (sig !== fxKnobSig) {
    fxKnobSig = sig;
    fxKnobSel.replaceChildren(new Option('None (stands still)', '-1'), ...list.map((i) => new Option(stemTitle(ALL_STEMS[i]) + (i === own ? ' (its own knob)' : ''), String(i))));
  }
  if (fxKnobSel.value !== String(st.knobSrc)) fxKnobSel.value = String(st.knobSrc);
}
fxKnobSel.addEventListener('change', () => { if (activeFxStem) { sendFx(activeFxStem, 'knobSrc', Number(fxKnobSel.value)); refreshFxPanel(); } });
bindSegRow(fxTypeRow, (v) => { if (activeFxStem) { sendFx(activeFxStem, 'fx', v); refreshFxPanel(); refreshCards(); } });
fxMixEl.addEventListener('input', () => { if (activeFxStem) { sendFx(activeFxStem, 'fxMix', Number(fxMixEl.value)); $('fxMixOut').textContent = Math.round(fxMixEl.value * 100) + '%'; } });

function refreshFxPanel() {
  const stem = activeFxStem;
  if (!stem) return;
  const st = fxSt[stem], def = SSEffects.LIST[st.fx];
  $('fxStemName').textContent = stemTitle(stem) + ' · ' + (st.fx ? def.name.toUpperCase() : 'NO EFFECT');
  $('fxStemName').style.color = STEM_COLOR[stem];
  renderFxStemRow();
  setSegActive(fxTypeRow, st.fx);
  renderFxKnobSel(stem, st);
  if (!beingTouched(fxMixEl)) fxMixEl.value = st.fxMix;
  $('fxMixOut').textContent = Math.round(st.fxMix * 100) + '%';
  refreshFxNow();
}
// The dial only shows: where the effect is now (with no effect: where that knob would put it).
function refreshFxNow() {
  const stem = activeFxStem;
  if (!stem) return;
  const st = fxSt[stem], def = SSEffects.LIST[st.fx], k = st.fx ? Math.max(0, motion.fx[stem].knob) : SSEffects.knobOf(SSEffects.angleFor(st, (i) => motion.stems[ALL_STEMS[i]].effective));
  drawFxDial($('fxArc'), $('fxPtr'), k);
  $('fxVal').textContent = Math.round(k * 100) + '%';
  $('fxWhat').textContent = !st.fx ? 'Pick an effect above.' : st.knobSrc < 0 ? 'No knob drives it: ' + def.name + ' stands still, halfway. Mix = how much of it you hear.' : 'Turning ' + stemTitle(ALL_STEMS[st.knobSrc]) + ' sets ' + def.knob + '. Mix = how much of the effect at most.';
}
// A 270-degree knob, as on a mixing desk: 7 o'clock = 0, 5 o'clock = 1.
function drawFxDial(arc, ptr, k) {
  const a0 = -135, a = a0 + 270 * k, r = 27, rad = (d) => d * Math.PI / 180;
  const pt = (d, rr) => [32 + rr * Math.sin(rad(d)), 32 - rr * Math.cos(rad(d))];
  const [x0, y0] = pt(a0, r), [x1, y1] = pt(a, r);
  arc.setAttribute('d', k > 0.001 ? 'M' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' A' + r + ' ' + r + ' 0 ' + (270 * k > 180 ? 1 : 0) + ' 1 ' + x1.toFixed(1) + ' ' + y1.toFixed(1) : '');
  const [px, py] = pt(a, 22);
  ptr.setAttribute('x2', px.toFixed(1)); ptr.setAttribute('y2', py.toFixed(1));
}

/* ---------------- stem setups: presets + song-attached (js/setups.js) ---------------- */

const presetSel = $('presetSel'), presetNameEl = $('presetName'), presetUpdateBtn = $('presetUpdateBtn');
const attachBtn = $('attachBtn'), detachBtn = $('detachBtn'), presetHint = $('presetHint');
const PRESET_HINT = 'Songs with nothing attached load preset 0. Saved: positions, spatial settings, smoothing, volume, mute, arm. Export opens on the Pd rig too.';
let setupStore = SSSetups.load();
// What the stems are set from: { source: 'preset', n } or { source: 'song',
// song }, plus modified once anything was touched since (the bridge's `loaded`).
let loaded = { source: 'preset', n: 0, modified: false };

const presetLabel = (p) => 'P' + p.n + (p.name ? ' · ' + p.name : '');
const currentSongName = () => (songs[songIndex] ? songs[songIndex].name : loadedSong ? loadedSong.name : null);
const hasAttached = (name) => !!(name && setupStore.songs[name]);

function storeSetups() {
  const err = SSSetups.save(setupStore);
  if (err) alert('Could not save in this browser: ' + err);
  return !err;
}

function markModified() {
  if (loaded.modified) return;
  loaded.modified = true;
  renderPresetPanel();
}

// The current state as a setup. The phone offset is folded into the
// reference point, so the setup brings each stem back to where it sits now.
function captureSetup(name) {
  const setup = { name: name || '', spatial: motion.snapshot(), stems: {} };
  for (const s of ALL_STEMS) {
    setup.spatial[s].base = Math.round(wrap180(spatial[s].base + phone[s]));
    setup.stems[s] = { volume: volume[s], muted: mutedStems.has(s), armed: selectedStems.has(s) };
  }
  return setup;
}

// fade: seconds to get there from what is heard now (0 = at once).
function applySetup(setup, fade = 0) {
  setup = SSSetups.normalise(setup);
  motion.glide(fade);
  engine.setLevels(setup.stems, fade);
  motion.restore(setup.spatial);
  for (const s of ALL_STEMS) {
    phone[s] = 0; motion.setPhone(s, 0);
    azim[s] = wrap180(base[s] + setup.spatial[s].base);
    const st = setup.stems[s];
    volume[s] = st.volume;
    if (st.muted) mutedStems.add(s); else mutedStems.delete(s);
    if (st.armed) selectedStems.add(s); else selectedStems.delete(s);
    motion.setArmed(s, st.armed);
  }
  updateStemLabel(); refreshCards(); refreshSpatialPanel(); requestRadar();
}

function applyPreset(n, fade = 0) {
  let setup = SSSetups.readPreset(setupStore, n);
  if (!setup) { n = 0; setup = SSSetups.readPreset(setupStore, 0); }
  applySetup(setup, fade);
  loaded = { source: 'preset', n, modified: false };
  renderPresetPanel();
}

// A song's own attached setup if it has one, otherwise preset 0.
function applySongSetup(name) {
  if (hasAttached(name)) {
    applySetup(setupStore.songs[name]);
    loaded = { source: 'song', song: name, modified: false };
    renderPresetPanel();
  } else applyPreset(0);
}

// The selector always shows what the stems are set from: a library preset,
// "Custom (attached)" for a song's own setup, or "Custom (unsaved)" once
// anything has been changed since loading.
function renderPresetPanel() {
  const cur = currentSongName();
  const custom = loaded.modified || loaded.source === 'song';
  if (document.activeElement !== presetSel) {
    presetSel.textContent = '';
    if (custom) {
      const opt = document.createElement('option');
      opt.value = 'custom'; opt.disabled = true;
      opt.textContent = loaded.modified ? 'Custom (unsaved changes)' : 'Custom (attached to this song)';
      presetSel.appendChild(opt);
    }
    for (const p of SSSetups.listPresets(setupStore)) {
      const opt = document.createElement('option');
      opt.value = p.n; opt.textContent = presetLabel(p);
      presetSel.appendChild(opt);
    }
    presetSel.value = custom ? 'custom' : String(loaded.n);
  }
  presetSel.classList.toggle('custom', custom);
  const fromPreset = loaded.source === 'preset';
  presetUpdateBtn.disabled = !fromPreset;
  presetUpdateBtn.textContent = fromPreset ? 'Update P' + loaded.n : 'Update';
  attachBtn.disabled = !cur;
  attachBtn.textContent = hasAttached(cur) ? 'Re-attach' : 'Attach to song';
  detachBtn.hidden = !hasAttached(cur);
  if (!flashPresetHint.t) presetHint.textContent = cur ? PRESET_HINT : 'Load a song to attach a setup to it. ' + PRESET_HINT;
}

function flashPresetHint(text) {
  presetHint.textContent = text;
  clearTimeout(flashPresetHint.t);
  flashPresetHint.t = setTimeout(() => { flashPresetHint.t = null; renderPresetPanel(); }, 3000);
}

const unsavedOk = () => !loaded.modified || confirm('Discard the unsaved changes to the stems?');

presetSel.addEventListener('change', () => {
  const n = Number(presetSel.value);
  presetSel.blur();
  if (!unsavedOk()) { renderPresetPanel(); return; }
  applyPreset(n, motion.perf.fade);          // the Perform screen's "fade"
  flashPresetHint('Loaded preset ' + n + '.');
});
$('presetNewBtn').addEventListener('click', () => {
  const name = presetNameEl.value.trim();
  if (!name) { presetNameEl.focus(); flashPresetHint('Type a name for the new preset first.'); return; }
  const n = SSSetups.nextPresetNumber(setupStore);
  setupStore.presets[n] = captureSetup(name);
  if (!storeSetups()) return;
  presetNameEl.value = '';
  loaded = { source: 'preset', n, modified: false };
  renderPresetPanel();
  flashPresetHint('Saved as new preset P' + n + ' "' + name + '".');
  buzz(25);
});
presetUpdateBtn.addEventListener('click', () => {
  if (loaded.source !== 'preset') return;
  const n = loaded.n;
  if (n === 0 && !confirm('Overwrite preset 0? Every song without an attached setup loads preset 0.')) return;
  const old = SSSetups.listPresets(setupStore).find((p) => p.n === n);
  const name = presetNameEl.value.trim() || (old ? old.name : '');
  setupStore.presets[n] = captureSetup(name);
  if (!storeSetups()) return;
  presetNameEl.value = '';
  loaded = { source: 'preset', n, modified: false };
  renderPresetPanel();
  flashPresetHint('Updated preset ' + n + '.');
  buzz(25);
});
attachBtn.addEventListener('click', () => {
  const cur = currentSongName();
  if (!cur) return;
  if (hasAttached(cur) && !confirm('Replace the setup already attached to this song?')) return;
  setupStore.songs[cur] = captureSetup('');
  if (!storeSetups()) return;
  loaded = { source: 'song', song: cur, modified: false };
  renderPresetPanel(); renderSongs();
  flashPresetHint('Attached to "' + cur + '".');
  buzz(25);
});
detachBtn.addEventListener('click', () => {
  const cur = currentSongName();
  if (!cur || !confirm('Detach the setup from this song? It will load preset 0 next time.')) return;
  delete setupStore.songs[cur];
  storeSetups();
  if (loaded.source === 'song') loaded.modified = true;
  renderPresetPanel(); renderSongs();
  flashPresetHint('Detached - this song loads preset 0 from now on.');
});
$('presetRevertBtn').addEventListener('click', () => {
  if (!unsavedOk()) return;
  if (loaded.source === 'song' && hasAttached(loaded.song)) applySongSetup(loaded.song);
  else applyPreset(loaded.n || 0);
  flashPresetHint('Reverted.');
  buzz([20, 20, 20]);
});
$('presetExportBtn').addEventListener('click', () => {
  const file = SSSetups.exportFile(setupStore);
  if (!file.presets.length && !Object.keys(file.songs).length) { flashPresetHint('Nothing saved yet - save a preset or attach a setup first.'); return; }
  download(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }), 'spatialstage-setups.json');
});
// Merges a file from Export - this page's, another browser's, or the Pd
// rig's - into this browser's setups; same number / same song replaces.
const presetFileInput = $('presetFileInput');
$('presetImportBtn').addEventListener('click', () => presetFileInput.click());
presetFileInput.addEventListener('change', async () => {
  const f = presetFileInput.files[0];
  presetFileInput.value = '';
  if (!f) return;
  let parsed;
  try { parsed = SSSetups.parseFile(JSON.parse(await f.text())); }
  catch (e) { alert(e instanceof SyntaxError ? 'That file is not valid JSON: ' + e.message : e.message); return; }
  const n = SSSetups.merge(setupStore, parsed);
  if (!storeSetups()) return;
  renderPresetPanel(); renderSongs();
  toast('Imported ' + n.presets + (n.presets === 1 ? ' preset' : ' presets') + ' and ' + n.songs + (n.songs === 1 ? ' song setup' : ' song setups'));
});

/* ---------------- radar ---------------- */

const CX = 150, CY = 150, RING = 86;
const polar = (deg, r) => {
  const a = deg * Math.PI / 180;
  return [CX + r * Math.sin(a), CY - r * Math.cos(a)];
};
function svgEl(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attrs) el.setAttribute(k, attrs[k]);
  return el;
}

let radarPending = false;
function requestRadar() {
  if (radarPending) return;
  radarPending = true;
  requestAnimationFrame(() => { radarPending = false; drawRadar(); refreshPointers(); refreshMeters(); if (sepOpen && sep.on) refreshSepStems(); });
}

// The radar's shapes are made once, a group per stem in stem order and the labels above them all, and then
// only changed (setAttr / showEl): it used to be emptied and rebuilt 20 times a second. The rig page does the same.
const radarEls = {};
let radarLabelLayer = null;
const radarLabels = [];
function buildRadar() {
  stemLayer.textContent = '';
  for (const stem of ALL_STEMS) {
    const R = { g: svgEl('g', {}) };
    R.arc = svgEl('path', { class: 'width-arc' });
    R.dot = svgEl('circle', { class: 'stem-dot' });
    R.ring = svgEl('circle', { class: 'sel-ring', r: 11 });
    R.ghostLine = svgEl('line', { class: 'ev-ghost-line' });
    R.ghost = svgEl('circle', { class: 'ev-ghost' });
    R.ghostTag = svgEl('text', { class: 'ev-ghost-tag', 'text-anchor': 'middle' });
    for (const k of ['arc', 'dot', 'ring', 'ghostLine', 'ghost', 'ghostTag']) { showEl(R[k], false); R.g.appendChild(R[k]); }
    showEl(R.g, false);
    stemLayer.appendChild(R.g);
    radarEls[stem] = R;
  }
  radarLabelLayer = svgEl('g', {});
  stemLayer.appendChild(radarLabelLayer);
}

// Names that would print on top of each other share a line or a list (js/radar.js).
function drawLabels(items) {
  const lines = SSRadar.labels(items, { cx: CX, cy: CY, ring: RING, width: 396 });
  lines.forEach((line, i) => {
    let t = radarLabels[i];
    if (!t) { t = svgEl('text', { class: 'stem-label' }); radarLabelLayer.appendChild(t); radarLabels.push(t); }
    showEl(t, true);
    setAttr(t, 'x', line.x); setAttr(t, 'y', line.y); setAttr(t, 'text-anchor', line.anchor);
    line.spans.forEach((s, j) => {
      const ts = t.children[j] || t.appendChild(svgEl('tspan', {}));
      const muted = mutedStems.has(s.stem);
      setAttr(ts, 'fill', muted ? '#777' : STEM_COLOR[s.stem]);
      setAttr(ts, 'opacity', muted ? 0.3 : 1);
      setText(ts, s.text);
    });
    while (t.children.length > line.spans.length) t.lastChild.remove();
  });
  for (let i = lines.length; i < radarLabels.length; i++) showEl(radarLabels[i], false);
}

function drawRadar() {
  if (!radarLabelLayer) buildRadar();
  const labelItems = [];
  for (const stem of ALL_STEMS) {
    const R = radarEls[stem];
    const on = stemShown(stem);
    showEl(R.g, on);
    if (!on) continue;
    // Where the stem actually is, motion and smoothing included.
    const a = motion.stems[stem].effective;
    const w = widthDeg[stem] || 0;
    const muted = mutedStems.has(stem);
    const colour = muted ? '#777' : STEM_COLOR[stem];
    const alpha = muted ? 0.3 : 1;
    showEl(R.arc, w >= 2);
    if (w >= 2) {
      const [x1, y1] = polar(a - w / 2, RING);
      const [x2, y2] = polar(a + w / 2, RING);
      setAttr(R.arc, 'stroke', colour);
      setAttr(R.arc, 'opacity', muted ? 0.15 : 0.45);
      setAttr(R.arc, 'd', 'M ' + x1 + ' ' + y1 + ' A ' + RING + ' ' + RING + ' 0 ' + (w > 180 ? 1 : 0) + ' 1 ' + x2 + ' ' + y2);
    }
    const [dx, dy] = polar(a, RING);
    for (const [k, v] of [['cx', dx], ['cy', dy], ['r', muted ? 4 : 6], ['fill', colour], ['opacity', alpha]]) setAttr(R.dot, k, v);
    showEl(R.ring, selectedStems.has(stem) && !muted);
    if (selectedStems.has(stem) && !muted) for (const [k, v] of [['cx', dx], ['cy', dy], ['stroke', colour]]) setAttr(R.ring, k, v);
    labelItems.push({ stem, a, name: stem.toUpperCase(), short: SHORT_NAME[stem] });
    drawEventGhost(stem, a, colour, R);
  }
  drawLabels(labelItems);
}

// A sound event in progress: a dashed ring where the stem is heard from (its distance as the
// radius - 1 = the ring), tied to the dot, with what the event is. The rig page draws the same.
function drawEventGhost(stem, a, colour, R) {
  const ev = motion.stems[stem].ev;
  const on = !!ev && ev.w >= 0.03;
  const r = on ? RING * Math.max(0.3, Math.min(1.55, ev.dist)) : RING;
  showEl(R.ghostLine, on && Math.abs(r - RING) > 3);
  showEl(R.ghost, on);
  showEl(R.ghostTag, on && !!ev.label);
  if (!on) return;
  const [gx, gy] = polar(a, r), [dx, dy] = polar(a, RING);
  if (Math.abs(r - RING) > 3) for (const [k, v] of [['x1', dx], ['y1', dy], ['x2', gx], ['y2', gy], ['stroke', colour]]) setAttr(R.ghostLine, k, v);
  for (const [k, v] of [['cx', gx], ['cy', gy], ['r', ev.flash ? 13 : 9], ['stroke', colour], ['opacity', 0.4 + 0.6 * ev.w]]) setAttr(R.ghost, k, v);
  if (ev.label) {
    for (const [k, v] of [['x', gx], ['y', gy - 14], ['fill', colour]]) setAttr(R.ghostTag, k, v);
    setText(R.ghostTag, ev.label.toUpperCase());
  }
}

SSRadar.drag(radar, {
  cx: CX, cy: CY, ring: RING,
  dots: () => ALL_STEMS.filter((s) => stemShown(s) && !mutedStems.has(s)).map((s) => ({ stem: s, a: motion.stems[s].effective })),
  canTurn: () => selectedStems.size > 0,
  start: (stem) => { dragging = stem; if (stem) hintIfParked(stem); },
  place: (stem, az) => { azim[stem] = wrap180(az); dragStem(stem, az); },
  turn: (deg) => { rotateArmedBy(deg); refreshCards(); requestRadar(); },
  end: () => { dragging = null; },
});

// Redraw the radar, dial pointers and level meters at 20 Hz; the measured
// level-driven smoothing value twice a second
// while the panel shows them.
let tickN = 0;
motion.onTick = () => {
  if (tickN % (perform.isOpen ? 2 : 10) === 0) { perform.state(motion.performStatus()); perform.refresh(); }
  if ((++tickN & 1) === 0) { requestRadar(); if (activeSpatialStem) refreshEventNow(); if (activeFxStem) refreshFxNow(); }
  if (tickN % 20 === 0 && activeSpatialStem) {
    const st = spatial[activeSpatialStem];
    if (st.smoothingMode) refreshSpatialRows();
  }
  if ((tickN & 1) === 0 && synthOpen()) synthUi.refresh();
};

/* ---------------- songs + playlist order ---------------- */

// The playlist's order, by song name, kept in this browser: songs have to
// be added again each visit (a page cannot keep file handles), but they
// come back in the order they were left in. New songs go to the end.
const ORDER_KEY = 'playlistOrder';
let savedOrder = pref(ORDER_KEY, []);
function saveOrder() {
  const names = songs.map((s) => s.name);
  const rest = savedOrder.filter((n) => !names.includes(n));
  savedOrder = names.concat(rest).slice(0, 2000);
  setPref(ORDER_KEY, savedOrder);
}
function sortByOrder(list) {
  const rank = new Map(savedOrder.map((n, i) => [n, i]));
  return list.map((s, i) => [s, i]).sort((a, b) => {
    const ra = rank.has(a[0].name) ? rank.get(a[0].name) : Infinity, rb = rank.has(b[0].name) ? rank.get(b[0].name) : Infinity;
    return ra !== rb ? ra - rb : a[1] - b[1];
  }).map((x) => x[0]);
}
// songs[] was reordered: find the current song again.
function reindex(current) { songIndex = current ? songs.indexOf(current) : -1; }

$('playlistResetBtn').addEventListener('click', () => {
  if (!songs.length || !confirm('Put the playlist back in A-Z order?')) return;
  const current = songs[songIndex];
  songs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  reindex(current);
  saveOrder(); renderSongs();
});

function renderSongs() {
  songList.textContent = '';
  if (songs.length === 0) {
    songList.innerHTML = '<div class="empty-songs">No songs yet. Drop a show WAV, a folder of stems, or any song on the box above.</div>';
    stage.listed();
    renderPresetPanel();
    return;
  }
  songs.forEach((song, i) => {
    const row = document.createElement('div');
    const isLoading = loading && loading.song === song;
    row.className = 'song-item' + (i === songIndex ? ' playing' : '') + (isLoading ? ' loading' : '');
    if (isLoading) row.style.setProperty('--p', Math.round(loading.pct * 100) + '%');
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-current', i === songIndex ? 'true' : 'false');
    const handle = document.createElement('span');
    handle.className = 'song-handle';
    handle.textContent = '⋮⋮';
    handle.title = 'Drag to reorder';
    const mark = document.createElement('span');
    mark.className = 'song-mark';
    if (isLoading) mark.innerHTML = '<span class="spin"></span>';
    else paintMark(mark, song);
    const label = document.createElement('span');
    label.className = 'song-name';
    label.textContent = song.name;
    label.title = song.name + ' - double-click to rename';
    label.addEventListener('dblclick', (e) => { e.stopPropagation(); renameSong(i); });
    row.append(handle, mark, label);
    if (hasAttached(song.name)) {
      const tag = document.createElement('span');
      tag.className = 'song-preset'; tag.textContent = 'CUSTOM'; tag.title = 'Has its own stem setup attached';
      row.appendChild(tag);
    }
    if (song.slots.some((on, k) => on && IS_PART.has(ALL_STEMS[k]))) {
      const kit = document.createElement('span');
      kit.className = 'song-kit'; kit.textContent = 'KIT'; kit.title = 'Drum parts: kick, snare, toms, hi-hat, ride, crash';
      row.appendChild(kit);
    }
    const slots = document.createElement('span');
    slots.className = 'stem-slots';
    ALL_STEMS.forEach((s, k) => {
      if (IS_PART.has(s) || IS_INPUT.has(s)) return;   // the KIT tag stands for all six; inputs are not in a song
      const dot = document.createElement('i');
      dot.style.background = STEM_COLOR[s];
      if (song.slots[k]) dot.classList.add('on');
      dot.title = s + (song.slots[k] ? '' : ' (silent)');
      slots.appendChild(dot);
    });
    const dur = document.createElement('span');
    dur.className = 'song-duration';
    dur.textContent = isLoading ? Math.round(loading.pct * 100) + '%' : song.duration == null ? '—' : formatTime(song.duration);
    const remove = document.createElement('button');
    remove.className = 'song-remove';
    remove.innerHTML = '&times;';
    remove.title = 'Remove from the list';
    remove.setAttribute('aria-label', 'Remove ' + song.name);
    remove.addEventListener('click', (e) => { e.stopPropagation(); removeSong(i); });
    row.append(slots);
    stage.columns(row, song.name);
    row.append(dur);
    // Plain songs get a split button, helper songs a drum-parts one, each
    // showing its progress while it runs (stem splitter below).
    if (canSplit(song) || canSplitParts(song) || song.split) {
      const split = document.createElement('button');
      split.className = 'song-split';
      split.addEventListener('click', (e) => { e.stopPropagation(); onSplitClick(song); });
      row.appendChild(split);
      paintSplit(row, split, song);
    }
    row.appendChild(remove);
    row.addEventListener('click', (ev) => { if (ev.target === handle) return; loadSongIndex(i, true); buzz(25); });
    row.addEventListener('keydown', (e) => {
      if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); loadSongIndex(i, true); }
    });
    bindSongDrag(handle, row, song);
    songList.appendChild(row);
  });
  stage.listed();
  renderPresetPanel();
}

// Reorder by dragging a row's handle - pointer events, as on the rig's
// page, since HTML5 drag-and-drop does nothing on a touch screen. Near the
// top or bottom of the screen the page scrolls so a song can be carried
// the length of a long list.
let songDrag = null;
function bindSongDrag(handle, row, song) {
  handle.addEventListener('pointerdown', (ev) => {
    ev.preventDefault(); ev.stopPropagation();
    handle.setPointerCapture(ev.pointerId);
    songDrag = { song, row, target: null, after: false, y: ev.clientY };
    row.classList.add('drag-src');
    songDrag.scroller = setInterval(() => {
      if (!songDrag) return;
      if (songDrag.y < 60) window.scrollBy(0, -12);
      else if (songDrag.y > window.innerHeight - 60) window.scrollBy(0, 12);
    }, 30);
  });
  handle.addEventListener('pointermove', (ev) => {
    if (!songDrag || songDrag.song !== song) return;
    songDrag.y = ev.clientY;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const over = under && under.closest('.song-item');
    songList.querySelectorAll('.drop-before, .drop-after').forEach(r => r.classList.remove('drop-before', 'drop-after'));
    if (!over || over === row) { songDrag.target = null; return; }
    const r = over.getBoundingClientRect();
    songDrag.target = songs[[...songList.children].indexOf(over)];
    songDrag.after = ev.clientY > r.top + r.height / 2;
    over.classList.add(songDrag.after ? 'drop-after' : 'drop-before');
  });
  const end = () => {
    if (!songDrag || songDrag.song !== song) return;
    clearInterval(songDrag.scroller);
    const { target, after } = songDrag;
    songDrag = null;
    row.classList.remove('drag-src');
    if (!target) { renderSongs(); return; }
    const current = songs[songIndex];
    const from = songs.indexOf(song);
    songs.splice(from, 1);
    songs.splice(songs.indexOf(target) + (after ? 1 : 0), 0, song);
    reindex(current);
    saveOrder(); renderSongs();
    buzz(20);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// ▶ / ❚❚ only on the song actually in the engine; ⚠ on one that failed to
// load (the reason is on hover and in the hint line).
function paintMark(mark, song) {
  mark.textContent = song === loadedSong && engine.song ? (engine.playing ? '▶' : '❚❚') : song.loadError ? '⚠' : '';
  mark.title = song.loadError || '';
  mark.classList.toggle('err', !!song.loadError && song !== loadedSong);
}

// Progress ticks arrive every slice of the decode; only touch the DOM when
// the whole-percent value changes.
function showLoadProgress(x) {
  const pct = Math.round(x * 100);
  if (!loading || Math.round(loading.pct * 100) === pct) { if (loading) loading.pct = x; return; }
  loading.pct = x;
  const row = songList.children[songs.indexOf(loading.song)];
  if (row) {
    row.style.setProperty('--p', pct + '%');
    const d = row.querySelector('.song-duration');
    if (d) d.textContent = pct + '%';
  }
  refreshStatus();
}

let loadSeq = 0;
// startAt (seconds) resumes a song part-way - used when a song's stems
// arrive while it is playing as one sound; keepSetup leaves the stems as
// they are then, rather than loading the song's setup over them.
async function loadSongIndex(i, autoplay, startAt, keepSetup) {
  if (i < 0 || i >= songs.length) return;
  const song = songs[i];
  // Already in memory (clicking the current song, or a one-song list
  // looping at its end): restart it instead of decoding it all again.
  if (song === loadedSong && engine.song && !loading && engine.song.base === undefined) {
    songIndex = i;
    engine.seek(startAt || 0);
    if (autoplay && !engine.playing) engine.play();
    renderSongs(); refreshTransportButtons();
    return;
  }
  const seq = ++loadSeq, was = loading ? loading.was : { song: loadedSong, index: songIndex };
  songIndex = i;
  song.loadError = null;
  loading = { song, pct: 0, autoplay: !!autoplay, was };
  // The song that plays goes on until this one is there; what is not needed of it is let go of (engine.hold): two long
  // multichannel songs in memory at once is what gets a phone tab killed.
  loadedSong = null;
  if (engine.playing) engine.hold(isPhone ? 45 : 90); else engine.unload();
  songHint.textContent = '';
  renderSongs(); refreshTransportButtons();
  try {
    const early = nextUp && nextUp.song === song ? nextUp.decoded : null; nextUp = null;
    const apart = ownFirst(song, typeof startAt === 'number' ? startAt : 0);      // a song that is not split: its first seconds are separated meanwhile
    const decoded = (early && await early) || await SSSongs.decodeSong(song, engine, (x) => { if (seq === loadSeq) showLoadProgress(x); });
    if (seq !== loadSeq) return; // a newer selection superseded this one
    await apart; if (seq !== loadSeq) return;
    const here = engine.position() + (engine.playing ? 0.05 : 0);      // the same song once more: from where it has got to
    const loaded_ = await engine.loadSong(decoded, () => seq === loadSeq);
    if (!loaded_) return;
    song.duration = loaded_.duration;
    loadedSong = song; ownGive(song);
    const play = loading.autoplay;
    loading = null;
    // A song change loads that song's setup, as on the rig.
    if (!keepSetup) applySongSetup(song.name);
    if (decoded.fallback) { toast(song.name + ': ' + decoded.fallback + ' - playing the original as one sound. Start SpatialStage Helper for the stems.', 5200); checkHelper(); }
    if (startAt) engine.seek(startAt === 'here' ? here : startAt);
    renderSongs(); refreshTransportButtons(); refreshCards(); requestRadar();
    if (play) engine.play();
  } catch (e) {
    if (seq !== loadSeq) return;
    loading = null;
    // What played before simply plays on.
    if (engine.playing && was && was.song) { engine.unhold(); loadedSong = was.song; songIndex = songs.indexOf(was.song) >= 0 ? songs.indexOf(was.song) : was.index; }
    song.loadError = 'Could not load: ' + e.message;
    renderSongs(); refreshTransportButtons();
    songHint.textContent = 'Could not load ' + song.name + ': ' + e.message;
    if (song.kind === 'helper') checkHelper();
  }
}

// The next song is read while this one still plays, so that at its end one goes over into the other. A phone has no memory
// for both: there the rest of this one is all that is kept of it.
let nextUp = null;                 // { song, decoded: a promise }
const READ_AHEAD_S = 30, OVER_S = 2.6;
setInterval(() => {
  if (!engine.playing || !engine.song || engine.loop || loading || engine.next || (dj.set && dj.set.phase !== 'prepare') || dj.adding || !songs.includes(loadedSong)) { if (nextUp && !engine.playing) nextUp = null; return; }
  const left = engine.song.duration - engine.position(), next = songs[(songs.indexOf(loadedSong) + 1) % songs.length];
  if (left > READ_AHEAD_S || engine.song.duration < 8) { nextUp = null; return; }
  if (next === loadedSong) return;                                                       // goes round, in onEnded
  if (!nextUp || nextUp.song !== next) {
    if (left < OVER_S) return;
    if (isPhone) engine.hold(READ_AHEAD_S + 5);
    const up = nextUp = { song: next, ready: false, decoded: SSSongs.decodeSong(next, engine, () => {}).then((d) => { up.ready = true; return d; }, () => null) }; ownFirst(next, 0, true);
  }
  if (left <= OVER_S && nextUp.ready) loadSongIndex(songs.indexOf(next), true);
}, 200);
engine.onNeedWhole = (sec) => { if (!loading && songs.includes(loadedSong)) loadSongIndex(songs.indexOf(loadedSong), engine.playing, sec, true); };

function removeSong(i) {
  const song = songs[i];
  songs.splice(i, 1);
  cancelSplit(song);
  if (song === loadedSong || (loading && loading.song === song)) {
    loadSeq++; // abandons a decode in flight
    loading = null; loadedSong = null;
    engine.unload();
    songIndex = -1;
  } else if (i < songIndex) songIndex--;
  else if (i === songIndex) songIndex = -1;
  renderSongs(); refreshTransportButtons(); refreshCards();
}

// Setups attach by song name, so a rename carries the attached one along.
function renameSong(i) {
  const song = songs[i];
  const name = (prompt('Song name (its attached setup is kept under it):', song.name) || '').trim();
  if (!name || name === song.name) return;
  if (setupStore.songs[song.name] && !setupStore.songs[name]) {
    setupStore.songs[name] = setupStore.songs[song.name];
    delete setupStore.songs[song.name];
    storeSetups();
  }
  if (loaded.source === 'song' && loaded.song === song.name) loaded.song = name;
  savedOrder = savedOrder.map((n) => (n === song.name ? name : n));
  song.name = name;
  saveOrder();
  renderSongs(); refreshStatus();
}

let busyAdding = false;
async function addFiles(files) {
  files = files.filter(f => f.size > 0);
  if (!files.length) return;
  busyAdding = true;
  dropZone.classList.add('busy');
  try {
    const found = await SSSongs.scanFiles(files);
    if (!found.length) toast('No audio files in that selection');
    const current = songs[songIndex];
    songs = sortByOrder(songs.concat(found));
    reindex(current);
    saveOrder();
    renderSongs(); refreshTransportButtons();
    const added = found.length === 1 ? found[0].name : found.length + ' songs';
    const plain = found.filter(canSplit);
    if (plain.length && helperReadyNow() && helperPrefs.auto) {
      plain.forEach(s => queueSplit(s, true));
      toast('Added ' + added + ' - splitting into stems in the background; it plays as one sound until then.', 4200);
    } else if (found.length) {
      toast('Added ' + added);
      if (plain.length) offerSplitting();
    }
    if (!engine.song && !loading && found.length) loadSongIndex(songs.indexOf(found[0]), false);
  } catch (e) {
    alert('Could not add: ' + e.message);
  }
  busyAdding = false;
  dropZone.classList.remove('busy');
}

// Dropped folders are walked (Demucs writes one folder per song, with bare
// vocals.wav / drums.wav ... inside), and each file remembers its folder
// path so songs.js can name the song after it. The entries have to be
// taken synchronously inside the drop event - the list is emptied as soon
// as the handler returns - so this collects them before its first await.
function filesFromDataTransfer(dt) {
  const items = [...(dt.items || [])].filter(it => it.kind === 'file');
  const entries = items.map(it => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null));
  const plain = [...dt.files];
  if (!entries.length || entries.some(e => !e)) return Promise.resolve(plain);
  const readAll = (reader) => new Promise((res, rej) => {
    const all = [];
    const next = () => reader.readEntries((batch) => { if (!batch.length) res(all); else { all.push(...batch); next(); } }, rej);
    next();
  });
  const out = [];
  const walk = async (entry, dir) => {
    if (entry.isFile) {
      const f = await new Promise((res, rej) => entry.file(res, rej));
      if (dir) f.ssPath = dir + '/' + f.name;
      out.push(f);
    } else if (entry.isDirectory) {
      const sub = (dir ? dir + '/' : '') + entry.name;
      for (const e of await readAll(entry.createReader())) await walk(e, sub);
    }
  };
  return (async () => {
    try { for (const e of entries) await walk(e, ''); return out; }
    catch (err) { return plain; }
  })();
}

dropZone.addEventListener('click', () => { if (!busyAdding) fileInput.click(); });
dropZone.addEventListener('keydown', (e) => { if (e.target === dropZone && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); fileInput.click(); } });
fileInput.addEventListener('change', () => { addFiles([...fileInput.files]); fileInput.value = ''; });
// A folder picker where the browser has one (desktop, mostly).
if ('webkitdirectory' in folderInput) {
  folderBtn.hidden = false;
  folderBtn.addEventListener('click', (e) => { e.stopPropagation(); folderInput.click(); });
  folderInput.addEventListener('change', () => { addFiles([...folderInput.files]); folderInput.value = ''; });
}
// The whole page takes drops; the box lights up while files are over it.
let dragDepth = 0;
const draggingFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
document.addEventListener('dragenter', (e) => { if (!draggingFiles(e)) return; dragDepth++; dropZone.classList.add('over'); });
document.addEventListener('dragleave', (e) => { if (!draggingFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; dropZone.classList.remove('over'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0; dropZone.classList.remove('over');
  if (e.dataTransfer) filesFromDataTransfer(e.dataTransfer).then(addFiles);
});

// Drop an audio file on a stem card: it becomes that stem of the loaded song,
// live (placing a stem the song lacked, or replacing the one it had). It is
// not saved with the song - loading the song again brings back the original.
async function dropOnStem(stem, file) {
  if (!file) { toast('Drop an audio file (wav, mp3, flac, ...) on a stem to put it there.', 3600); return; }
  if (!engine.song) { toast('Load a song first, then drop a file on one of its stems.', 3600); return; }
  toast('Loading ' + file.name + ' into ' + stem.toUpperCase() + '...', 60000);
  try {
    const d = await SSSongs.decodeStemFile(file, engine);
    if (!engine.setStemAudio(stem, d.pair, d.sampleRate)) throw new Error('no song loaded');
    if (loadedSong) loadedSong.slots[ALL_STEMS.indexOf(stem)] = true;
    renderSongs(); updateStemLabel(); refreshCards(); requestRadar();
    toast(file.name + ' is now ' + stem.toUpperCase() + ' (until the song is loaded again)', 4200);
    buzz(20);
  } catch (e) {
    toast('Could not use ' + file.name + ': ' + (e.message || e.name), 4600);
  }
}

/* ---------------- stem splitter (SpatialStage Helper) ---------------- */

// A plain song (kind 'single': one stereo mix) can be split into stems by
// SpatialStage Helper - a small program the user installs once (helper/),
// which runs Demucs on their own PC (js/helper.js talks to it). A split
// song's drums can then be split into kit parts the same way (helper 1.1+).
// Jobs run one at a time; a song keeps playing until its new stems are
// back, then swaps over at the same position.
const helperBar = $('helperBar'), helperDot = $('helperDot'), helperText = $('helperText'), helperOpenBtn = $('helperOpenBtn');
const helperDialog = $('helperDialog'), helperStatusLine = $('helperStatusLine');
const helperSetup = $('helperSetup'), helperReady = $('helperReady');
const helperAutoEl = $('helperAuto'), helperModelRow = $('helperModelRow'), helperModelHint = $('helperModelHint');
const helperPartsEl = $('helperParts'), helperPartsRow = $('helperPartsRow');
const libraryList = $('libraryList'), libraryCount = $('libraryCount');
const HELPER_PREFS_KEY = 'spatialstage.helper.prefs';
const helperPrefs = { auto: true, model: 'htdemucs_6s', parts: false };
try { Object.assign(helperPrefs, JSON.parse(localStorage.getItem(HELPER_PREFS_KEY) || '{}')); } catch (e) {}
const saveHelperPrefs = () => { try { localStorage.setItem(HELPER_PREFS_KEY, JSON.stringify(helperPrefs)); } catch (e) {} };
// The helper runs on a PC; on a phone 127.0.0.1 is the phone itself.
const isPhone = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const canSplit = (song) => song.kind === 'single' && !!song.file;
const helperReadyNow = () => !!SSHelper.info && !SSHelper.outdated;
const hasParts = (stems) => DRUM_PARTS.some((p) => stems.includes(p));
// A helper song with a drums stem and no parts yet, on a helper that can
// split drums.
const canSplitParts = (song) => song.kind === 'helper' && song.stems.includes('drums') && !hasParts(song.stems) && SSHelper.supports('parts');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let helperChecked = false, helperChecking = false, splitHintShown = false;
const splitQueue = [];
let splitting = null; // the song being worked on right now
let helperPoll = null;

async function checkHelper() {
  if (helperChecking) return helperReadyNow();
  helperChecking = true;
  const was = helperReadyNow();
  if (!helperChecked) { helperChecked = true; refreshHelperUi(); }
  await SSHelper.probe();
  helperChecking = false;
  refreshHelperUi();
  if (helperReadyNow() && !was) {
    // Plain songs added while it was away get their turn now.
    if (helperPrefs.auto) songs.filter(s => canSplit(s) && !s.split).forEach(s => queueSplit(s, true));
    pumpSplits();
    if (helperDialog.open) refreshLibrary();
    renderSongs();
    refreshLed();
  }
  return helperReadyNow();
}

// Keep an eye on the helper: quickly while the dialog is open or songs are
// waiting for it, lazily otherwise. A split in progress polls its own job.
function scheduleHelperPoll() {
  clearTimeout(helperPoll);
  if (!helperChecked) return;
  const quick = helperDialog.open || (!helperReadyNow() && splitQueue.length > 0);
  helperPoll = setTimeout(async () => {
    if (!document.hidden && !splitting) await checkHelper();
    scheduleHelperPoll();
  }, quick ? 3000 : 15000);
}

function helperSummary() {
  const info = SSHelper.info;
  const waiting = splitQueue.length;
  if (splitting && splitting.split) {
    const s = splitting.split;
    const what = s.parts ? 'Splitting the drums of ' : 'Splitting ';
    const pct = s.state === 'running' ? ' ' + Math.round(s.pct * 100) + '%' : '...';
    return { dot: 'busy', text: what + splitting.name + pct + (waiting ? ' · ' + waiting + ' waiting' : ''), btn: 'Open' };
  }
  if (info && SSHelper.outdated) return { dot: 'missing', text: 'Your SpatialStage Helper is out of date', btn: 'Update' };
  if (info) return { dot: 'ready', text: 'Stem splitter ready (' + (info.device === 'cuda' ? 'GPU' : 'CPU') + ')' + (helperPrefs.auto ? ' · splits new songs' : ''), btn: 'Library' };
  if (helperChecking && !SSHelper.seen) return { dot: '', text: 'Looking for the helper...', btn: 'Open' };
  if (helperChecked && SSHelper.seen) return { dot: 'missing', text: 'Stem splitter not running' + (waiting ? ' · ' + waiting + ' waiting' : ''), btn: 'Start' };
  return { dot: '', text: 'Split plain songs into stems - free helper for your PC', btn: 'Set up' };
}

function refreshHelperUi() {
  helperBar.hidden = isPhone;
  const sum = helperSummary();
  helperDot.className = 'helper-dot' + (sum.dot ? ' ' + sum.dot : '');
  helperText.textContent = sum.text;
  helperText.title = sum.text;
  helperOpenBtn.textContent = sum.btn;
  if (!helperDialog.open) return;
  const info = SSHelper.info, ready = helperReadyNow();
  helperSetup.hidden = ready;
  helperReady.hidden = !ready;
  helperStatusLine.className = 'helper-status' + (ready ? ' ready' : helperChecked && !helperChecking ? ' missing' : '');
  if (ready) {
    helperStatusLine.textContent = 'Connected: SpatialStage Helper ' + info.version + ' on this PC, splitting on the ' +
      (info.device === 'cuda' ? 'GPU (' + (info.deviceName || 'NVIDIA') + ')' : 'CPU') + '.' + (splitting ? ' Busy: ' + helperText.textContent + '.' : '');
  } else if (info && SSHelper.outdated) {
    helperStatusLine.textContent = 'Your helper (' + info.version + ') is older than this page needs. Download it again and run the installer - it updates in place and keeps your split songs.';
  } else if (helperChecking || !helperChecked) {
    helperStatusLine.textContent = 'Looking for the helper on this PC...';
  } else {
    helperStatusLine.textContent = 'Not found on this PC: it is not installed, not running, or the browser was not allowed to reach it.';
  }
  helperAutoEl.checked = !!helperPrefs.auto;
  helperPartsEl.checked = !!helperPrefs.parts;
  // Drum parts need helper 1.1: say so rather than offer a box that does nothing.
  helperPartsEl.disabled = !SSHelper.supports('parts');
  helperPartsRow.title = SSHelper.supports('parts') ? '' : 'Needs SpatialStage Helper 1.1 - download it again and run the installer';
  setSegActive(helperModelRow, helperPrefs.model);
  const m = info && (info.models || []).find(x => x.id === helperPrefs.model);
  helperModelHint.textContent = m ? m.label + (m.downloaded ? '' : ' - its model downloads the first time it is used') : '';
}

function openHelperDialog() {
  if (!helperDialog.open) helperDialog.showModal();
  refreshHelperUi();
  checkHelper().then(() => { if (helperReadyNow()) refreshLibrary(); scheduleHelperPoll(); });
}
helperDialog.addEventListener('close', () => scheduleHelperPoll());
$('helperCloseBtn').addEventListener('click', () => helperDialog.close());
// Clicking the dimmed area outside closes it too.
helperDialog.addEventListener('click', (e) => { if (e.target === helperDialog) helperDialog.close(); });
helperOpenBtn.addEventListener('click', () => { if (helperOpenBtn.textContent === 'Start') launchHelper(); openHelperDialog(); });
$('helperRetryBtn').addEventListener('click', () => { helperStatusLine.textContent = 'Looking for the helper on this PC...'; checkHelper().then(() => { if (helperReadyNow()) refreshLibrary(); }); });
$('helperStartBtn').addEventListener('click', launchHelper);
helperAutoEl.addEventListener('change', () => {
  helperPrefs.auto = helperAutoEl.checked; saveHelperPrefs();
  if (helperPrefs.auto && helperReadyNow()) songs.filter(s => canSplit(s) && !s.split).forEach(s => queueSplit(s, true));
  refreshHelperUi();
});
helperPartsEl.addEventListener('change', () => { helperPrefs.parts = helperPartsEl.checked; saveHelperPrefs(); });
bindSegRow(helperModelRow, (v) => { helperPrefs.model = v; saveHelperPrefs(); refreshHelperUi(); });

// The installer registers spatialstage-helper:// to start the helper; the
// browser asks before opening it. Not installed, nothing happens - and the
// setup steps are right there in the dialog.
function launchHelper() {
  window.location.href = 'spatialstage-helper://start';
  helperStatusLine.className = 'helper-status';
  helperStatusLine.textContent = 'Starting the helper... If nothing happens, start "SpatialStage Helper" from the Start menu.';
  let tries = 0;
  const again = async () => {
    if (await checkHelper()) { refreshLibrary(); return; }
    if (++tries < 12) setTimeout(again, 2000);
  };
  setTimeout(again, 2000);
}

// The first plain song added without the helper gets one pointer to it.
function offerSplitting() {
  if (isPhone) return;
  if (SSHelper.seen && !helperReadyNow()) { checkHelper(); return; } // set up before - look for it now
  if (splitHintShown) return;
  splitHintShown = true;
  setTimeout(() => {
    if (helperDialog.open || helperReadyNow()) return; // already on it
    toast('Plain songs play as one sound. To move vocals, drums and bass separately, split them with the free Stem splitter (below the song list).', 5600);
  }, 1500);
}

async function refreshLibrary() {
  if (!helperReadyNow()) return;
  let list;
  try { list = await SSHelper.songs(); }
  catch (e) { libraryList.innerHTML = '<div class="lib-empty"></div>'; libraryList.firstChild.textContent = 'Could not read the library: ' + e.message; return; }
  libraryCount.textContent = list.length ? '(' + list.length + ')' : '';
  libraryList.textContent = '';
  if (!list.length) { libraryList.innerHTML = '<div class="lib-empty">Nothing split yet - drop a song on the page.</div>'; return; }
  for (const meta of list) {
    const row = document.createElement('div');
    row.className = 'lib-item';
    const name = document.createElement('span');
    name.className = 'lib-name'; name.textContent = meta.name; name.title = meta.name;
    const info = document.createElement('span');
    info.className = 'lib-meta';
    const own = meta.stems.filter((s) => !IS_PART.has(s) && s !== LEFTOVER).length;
    info.textContent = formatTime(meta.duration) + ' · ' + own + ' stems' + (hasParts(meta.stems) ? ' + kit' : '');
    const inList = songs.some(s => s.helperId === meta.id);
    const add = document.createElement('button');
    add.className = 'dlg-btn'; add.textContent = inList ? 'In list' : 'Add'; add.disabled = inList;
    add.addEventListener('click', () => { addFromLibrary(meta); refreshLibrary(); });
    const del = document.createElement('button');
    del.className = 'song-remove'; del.innerHTML = '&times;'; del.title = 'Delete these stems from this PC';
    del.addEventListener('click', async () => {
      if (!confirm('Delete the stems of "' + meta.name + '" from this PC? The original song file is not touched.')) return;
      try { await SSHelper.removeSong(meta.id); } catch (e) { toast('Could not delete: ' + e.message); }
      refreshLibrary();
    });
    row.append(name, info, add, del);
    libraryList.appendChild(row);
  }
}

// A song the helper holds the stems of. stems is the helper's own list
// (drums_rest included); songs.js picks the files per card from it.
function helperDescriptor(meta, file) {
  const stems = meta.stems.slice();
  const parts = hasParts(stems);
  const slots = ALL_STEMS.map((s) => (s === 'drums' && parts ? stems.includes(LEFTOVER) : stems.includes(s)));
  return { name: meta.name, kind: 'helper', helperId: meta.id, stems, file: file || null, duration: meta.duration, slots };
}

function addFromLibrary(meta) {
  if (songs.some(s => s.helperId === meta.id)) return;
  const song = helperDescriptor(meta, null);
  songs = sortByOrder(songs.concat([song]));
  reindex(loadedSong || (loading && loading.song) || null);
  saveOrder();
  renderSongs(); refreshTransportButtons();
  toast('Added ' + meta.name);
  if (!engine.song && !loading) loadSongIndex(songs.indexOf(song), false);
}

// What a song's split button says and does, by state.
function paintSplit(row, btn, song) {
  const s = song.split;
  const kit = canSplitParts(song) || (s && s.parts);
  let text = kit ? '✂ kit' : '✂';
  let title = kit ? 'Split the drums into kick, snare, toms, hi-hat, ride and crash (slow - several times the song\'s length)' : 'Split into stems with SpatialStage Helper';
  let cls = '';
  if (s && s.state === 'queued') { text = '✂ ' + (helperReadyNow() ? 'queued' : 'waiting'); title = helperReadyNow() ? 'Waiting for the song before it - click to take it out of the queue' : 'Waiting for SpatialStage Helper - click to cancel'; cls = 'active'; }
  else if (s && s.state === 'running') { text = '✂ ' + Math.round(s.pct * 100) + '%'; title = (s.message || 'splitting') + ' - click to stop'; cls = 'active'; }
  else if (s && s.state === 'preparing') { text = '✂ ...'; title = (s.message || 'preparing') + ' - click to stop'; cls = 'active'; }
  else if (s && s.state === 'error') { text = '✂ failed'; title = 'Could not split: ' + s.message + ' - click to try again'; cls = 'failed'; }
  btn.textContent = text;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.className = 'song-split' + (cls ? ' ' + cls : '');
  const busy = s && (s.state === 'running' || s.state === 'preparing');
  row.classList.toggle('splitting', !!busy);
  row.style.setProperty('--s', busy ? Math.round((s.pct || 0) * 100) + '%' : '0%');
}

function refreshSongSplit(song) {
  const row = songList.children[songs.indexOf(song)];
  const btn = row && row.querySelector('.song-split');
  if (btn) paintSplit(row, btn, song); else renderSongs();
  refreshHelperUi();
}

function onSplitClick(song) {
  const s = song.split;
  if (!s || s.state === 'error') {
    const parts = canSplitParts(song) || (s && s.parts);
    song.split = null;
    queueSplit(song, !helperReadyNow(), parts);
    if (!helperReadyNow()) openHelperDialog();
    return;
  }
  if (s.state === 'queued') { cancelSplit(song); refreshSongSplit(song); return; }
  if (confirm('Stop splitting "' + song.name + '"?')) { cancelSplit(song); refreshSongSplit(song); }
}

// parts: split this (helper) song's drums rather than the song.
function queueSplit(song, quiet, parts) {
  if (!(parts ? canSplitParts(song) : canSplit(song)) || splitQueue.includes(song) || splitting === song) return;
  song.split = { state: 'queued', pct: 0, message: 'waiting', parts: !!parts };
  splitQueue.push(song);
  refreshSongSplit(song);
  if (!quiet) toast(parts ? 'Splitting the drums of ' + song.name + ' in the background' : 'Splitting ' + song.name + ' into stems in the background');
  pumpSplits();
  scheduleHelperPoll();
}

function cancelSplit(song) {
  const i = splitQueue.indexOf(song);
  if (i >= 0) splitQueue.splice(i, 1);
  if (song.split && splitting === song) {
    song.split.cancelled = true;
    if (song.split.jobId) SSHelper.cancel(song.split.jobId).catch(() => {});
  } else if (song.split) song.split = null;
}

async function followJob(song, job, set) {
  song.split.jobId = job.id;
  if (song.split.cancelled) SSHelper.cancel(job.id).catch(() => {});
  while (job.state === 'queued' || job.state === 'running') {
    set({ state: 'running', pct: job.progress || 0, message: job.message });
    await sleep(1000);
    job = await SSHelper.job(job.id);
  }
  if (job.state === 'cancelled' || song.split.cancelled) throw new Error('cancelled');
  if (job.state !== 'done') throw new Error(job.error || 'the split failed');
}

async function pumpSplits() {
  if (splitting || !splitQueue.length || !helperReadyNow()) return;
  const song = splitQueue.shift();
  splitting = song;
  const parts = !!(song.split && song.split.parts);
  const model = helperPrefs.model;
  const set = (patch) => { if (song.split) Object.assign(song.split, patch); refreshSongSplit(song); };
  try {
    let meta;
    if (parts) {
      set({ state: 'preparing', pct: 0, message: 'asking the helper' });
      await followJob(song, await SSHelper.startParts(song.helperId), set);
      meta = await SSHelper.song(song.helperId);
    } else {
      set({ state: 'preparing', pct: 0, message: 'reading the song' });
      const key = await SSHelper.fileKey(song.file);
      const id = key + '-' + model;
      meta = await SSHelper.song(id);  // split before (maybe under another name)
      if (!meta && !song.split.cancelled) {
        set({ message: 'decoding the song' });
        const wav = await SSHelper.toWav(song.file);
        if (song.split.cancelled) throw new Error('cancelled');
        set({ message: 'sending it to the helper' });
        await followJob(song, await SSHelper.startJob(wav, key, song.name, model), set);
        meta = await SSHelper.song(id);
      }
    }
    if (!meta) throw new Error('the helper lost the stems');
    if (song.split.cancelled) throw new Error('cancelled');
    applySplit(song, meta);
  } catch (e) {
    const cancelled = song.split && song.split.cancelled;
    song.split = cancelled ? null : { state: 'error', pct: 0, message: e.message, parts };
    if (!cancelled && songs.includes(song)) toast('Could not split ' + song.name + ': ' + e.message, 5000);
    if (!cancelled) checkHelper(); // it may have been closed mid-split
  } finally {
    splitting = null;
    if (songs.includes(song)) refreshSongSplit(song);
    refreshHelperUi();
    if (helperDialog.open) refreshLibrary();
    pumpSplits();
  }
}

// The song becomes a stem song (or gains its drum parts). If it is the one
// loaded, reload it from its stems at the same spot, playing if it was,
// with the stems left exactly as they are set.
function applySplit(song, meta) {
  const hadParts = song.kind === 'helper' && hasParts(song.stems);
  const next = helperDescriptor(meta, song.file);
  next.name = song.name; // keep a rename made while it was splitting
  Object.assign(song, next);
  song.split = null;
  if (!songs.includes(song)) return;
  renderSongs();
  const gotParts = hasParts(song.stems) && !hadParts;
  toast(song.name + (gotParts ? ': drums split into kit parts' : ': split into ' + meta.stems.length + ' stems'));
  if (song === loadedSong || (loading && loading.song === song)) {
    const pos = engine.position(), was = engine.playing || !!(loading && loading.autoplay);
    loadedSong = null;
    loadSongIndex(songs.indexOf(song), was, engine.playing ? 'here' : pos, true);
  }
  // Kit parts next, if asked for and this was a plain split.
  if (!gotParts && helperPrefs.parts && canSplitParts(song)) queueSplit(song, true, true);
}

/* ---------------- transport ---------------- */

function formatTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return m + ':' + String(s).padStart(2, '0');
}

// About eight times a second, and only what changed: it used to write the bar and both times on every
// animation frame for as long as the page was open, playing or not, which kept the browser laying the
// whole page out 60 times a second. The rig page does the same.
let positionShownAt = 0;
function tickPosition(now) {
  if (!seeking && now - positionShownAt >= 120) {
    positionShownAt = now;
    const dur = engine.song ? engine.song.duration : 0;
    const shown = engine.position();
    const max = dur > 0 ? dur : 1;
    if (Number(seekBar.max) !== max) seekBar.max = max;
    if (Math.abs(Number(seekBar.value) - shown) >= 0.05) seekBar.value = shown;
    setText(posTimeEl, formatTime(shown));
    setText(durTimeEl, formatTime(dur));
  }
  requestAnimationFrame(tickPosition);
}
requestAnimationFrame(tickPosition);

const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24"><path d="M7 5.5h3.6v13H7zM13.4 5.5H17v13h-3.6z"/></svg>';
function refreshTransportButtons() {
  stage.bar();
  const icon = engine.playing ? ICON_PAUSE : ICON_PLAY;
  if (playPauseBtn.dataset.icon !== icon) { playPauseBtn.innerHTML = icon; playPauseBtn.dataset.icon = icon; }
  playPauseBtn.setAttribute('aria-label', engine.playing ? 'Pause' : 'Play');
  playPauseBtn.classList.toggle('playing', engine.playing);
  recordBtn.classList.toggle('recording', engine.isRecording);
  recordBtn.setAttribute('aria-label', engine.isRecording ? 'Stop recording' : 'Record');
  prevBtn.disabled = nextBtn.disabled = songs.length === 0;
  stopBtn.disabled = !engine.song;
  seekBar.disabled = !engine.song;
  // The ▶ / ❚❚ mark on the current song row follows play/pause.
  const current = songs[songIndex];
  const row = current && !(loading && loading.song === current) ? songList.children[songIndex] : null;
  const mark = row && row.querySelector('.song-mark');
  if (mark) paintMark(mark, current);
  refreshStatus();
}
engine.onStateChange = () => {
  refreshTransportButtons(); if (music.active()) music.live('now', liveNow());
  // the beat analysis reports progress through here
  if (activeSpatialStem && spatial[activeSpatialStem].fftMode === 6 && !beatBlock.hidden) beatsHintEl.textContent = beatsHintText(spatial[activeSpatialStem]);
};
engine.onEnded = () => { if (loading) loading.autoplay = true; else if (songs.length) loadSongIndex((songIndex + 1) % songs.length, true); };

// Keep playing across a skip if we were playing, or were about to be.
const wantsPlay = () => engine.playing || !!(loading && loading.autoplay);
prevBtn.addEventListener('click', () => {
  if (!songs.length) return;
  // Like any player: back to the top of this song first, previous song on
  // a second press.
  if (engine.song && !loading && engine.position() > 3) engine.seek(0);
  else loadSongIndex(songIndex < 0 ? 0 : (songIndex - 1 + songs.length) % songs.length, wantsPlay());
  buzz(15);
});
nextBtn.addEventListener('click', () => { if (songs.length) loadSongIndex(songIndex < 0 ? 0 : (songIndex + 1) % songs.length, wantsPlay()); buzz(15); });
stopBtn.addEventListener('click', () => { engine.stop(); buzz(15); });
/* The transport's loop (engine.setLoop; the button is stageui.js): the whole song again and again, or the bars that play now. */
let loopLen = 'song';
function loopState() { const l = engine.loop; return { on: !!l, len: loopLen, bar: l && !l.song ? l.bar : null }; }
function setLoop(m) {
  const len = m.len !== undefined ? m.len : loopLen, on = m.on === undefined ? !!engine.loop : !!m.on; loopLen = len;
  if (!on) engine.setLoop(null);
  else if (len === 'song') engine.setLoop({ song: true });
  else {
    // Where it begins stays while the bars still hold what plays; else the bars that play now.
    const cur = engine.loop && !engine.loop.song ? engine.loop : null; let span = session.span(len, cur ? cur.bar : undefined);
    if (span && cur && engine.position() >= span.to - 0.05) span = session.span(len);
    if (span) engine.setLoop(span); else { engine.setLoop(null); session.say('The beat of this song is not found yet, so its bars cannot be looped. The whole song can.'); }
  }
  stage.bar(); buzz(15);
}
playPauseBtn.addEventListener('click', async () => {
  await engine.ensure();
  if (engine.playing) { engine.pause(); if (loading) loading.autoplay = false; }
  else if (engine.song && !loading) engine.play();
  else if (loading) { loading.autoplay = true; toast('Will play as soon as ' + loading.song.name + ' has loaded'); }
  else if (songs.length) loadSongIndex(songIndex < 0 ? 0 : songIndex, true);
  else nudgeAddSongs();
  buzz(15);
});
// Play with an empty list used to do nothing at all; point at the box.
function nudgeAddSongs() {
  toast('Add a song first - drop files on the box, or tap it to choose');
  dropZone.classList.remove('nudge'); void dropZone.offsetWidth; dropZone.classList.add('nudge');
  dropZone.addEventListener('animationend', () => dropZone.classList.remove('nudge'), { once: true });
  const r = dropZone.getBoundingClientRect();
  if (r.top < 0 || r.bottom > window.innerHeight) dropZone.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// WAV or MP3 (the rig's bridge makes an MP3 of every take with ffmpeg; here
// LAME runs in the page - js/mp3.js).
let recordFormat = pref('recordFormat', 'wav') === 'mp3' ? 'mp3' : 'wav';
setSegActive($('recordFormatRow'), recordFormat);
bindSegRow($('recordFormatRow'), (v) => { recordFormat = v; setPref('recordFormat', v); setSegActive($('recordFormatRow'), v); });

function offerTake(blob, name, secs) {
  recordStatus.hidden = false;
  recordStatus.classList.remove('live');
  recordStatus.innerHTML = 'Take ready (' + formatTime(secs) + ', ' + (blob.size / 1048576).toFixed(1) + ' MB): <a href="#" id="takeLink"></a>';
  const link = $('takeLink');
  link.textContent = 'download ' + name;
  link.addEventListener('click', (e) => { e.preventDefault(); download(blob, name); });
}

let recTimer = null;
recordBtn.addEventListener('click', async () => {
  await engine.ensure();
  if (engine.isRecording) {
    clearInterval(recTimer); recTimer = null;
    const secs = engine.recordingSeconds;
    const take = engine.stopRecording();
    const stamp = 'spatialstage-take-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    buzz(15);
    refreshTransportButtons();
    const wav = () => new Blob([SSWav.encodeWav(take.channels, take.sampleRate)], { type: 'audio/wav' });
    if (recordFormat === 'mp3') {
      recordStatus.hidden = false; recordStatus.classList.remove('live');
      recordStatus.textContent = 'Encoding MP3...';
      try {
        const blob = await SSMp3.encode(take, (x) => { recordStatus.textContent = 'Encoding MP3... ' + Math.round(x * 100) + '%'; });
        offerTake(blob, stamp + '.mp3', secs);
      } catch (e) {
        toast('MP3 failed (' + e.message + ') - here is the WAV instead.', 4500);
        offerTake(wav(), stamp + '.wav', secs);
      }
    } else offerTake(wav(), stamp + '.wav', secs);
    return;
  }
  engine.startRecording();
  recordStatus.hidden = false;
  recordStatus.classList.add('live');
  // A running clock, so a take left recording is noticed.
  const tick = () => { recordStatus.textContent = '● REC ' + formatTime(engine.recordingSeconds) + (engine.playing ? '' : ' (paused - recording silence)') + ' · tap ● to stop'; };
  tick();
  recTimer = setInterval(tick, 500);
  buzz([15, 60, 15]);
  if (recordFormat === 'mp3') SSMp3.load().catch(() => {});   // fetch the encoder now, not at the end
  refreshTransportButtons();
});

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 2000);
}

// `seeking` holds the bar still under the finger. It is cleared by any
// release, and a seek happens only if the value was actually dragged.
const commitSeek = () => {
  if (seekDirty) engine.seek(Number(seekBar.value));
  seeking = false; seekDirty = false;
};
seekBar.addEventListener('pointerdown', () => { seeking = true; seekDirty = false; });
seekBar.addEventListener('input', () => { seeking = true; seekDirty = true; posTimeEl.textContent = formatTime(Number(seekBar.value)); });
seekBar.addEventListener('change', commitSeek);
seekBar.addEventListener('pointerup', commitSeek);
seekBar.addEventListener('pointercancel', commitSeek);

masterVolSlider.addEventListener('input', () => {
  const v = Number(masterVolSlider.value);
  masterVolLabel.textContent = 'Master ' + Math.round(v * 100) + '%';
  engine.setMasterVolume(v);
  try { localStorage.setItem('spatialstage.master', String(v)); } catch (e) {}
});
{ const v = pref('master', null); if (typeof v === 'number' && v >= 0 && v <= 1) { masterVolSlider.value = v; masterVolSlider.dispatchEvent(new Event('input')); } }      // as loud as it was

// Leak: every stem also plays equally from every speaker, this much of the way. Kept in the browser.
const leakSlider = $('leakSlider'), leakLabel = $('leakLabel');
function setLeakUi(v) {
  leakSlider.value = v;
  leakLabel.textContent = 'Leak to all speakers ' + Math.round(v * 100) + '%';
}
leakSlider.addEventListener('input', () => {
  const v = Number(leakSlider.value);
  setLeakUi(v);
  engine.setLeak(v);
  try { localStorage.setItem('ss-leak', String(v)); } catch (e) {}
});
try { const v = Number(localStorage.getItem('ss-leak')); if (v > 0 && v <= 1) { setLeakUi(v); engine.setLeak(v); } } catch (e) {}

bindSegRow($('panModeRow'), (v) => { engine.setPanMode(v); setSegActive($('panModeRow'), v); });

/* ---------------- output: quad / 5.1 speakers, L/R swap ---------------- */

// Output mode (the rig's Output row): 'stereo' | 'quad' | '5.1'. In 5.1 the centre speaker plays
// the ticked stems (alone, off the panned speakers) and the sub every stem below 120 Hz.
const OUTPUT_MODES = ['stereo', 'quad', '5.1'];
const quadOutputRow = $('quadOutputRow'), lrSwapRow = $('lrSwapRow');
const centreRow = $('centreRow'), subSlider = $('subSlider'), ambienceSlider = $('ambienceSlider');
const outputPrefs = Object.assign({ quad: false, lrSwap: false, mode: '', centre: [], subLevel: 0.5, ambience: 0 }, pref('output', {}));
if (!OUTPUT_MODES.includes(outputPrefs.mode)) outputPrefs.mode = outputPrefs.quad ? 'quad' : 'stereo';
for (const s of outputPrefs.centre) engine.setCentre(s, true);
engine.setSubLevel(outputPrefs.subLevel);
engine.setAmbience(outputPrefs.ambience);
function showOutput() {
  setSegActive(quadOutputRow, OUTPUT_MODES.indexOf(engine.output));
  setSegActive(lrSwapRow, engine.lrSwap ? 1 : 0);
  $('surroundPanel').hidden = engine.output !== '5.1';
  // Ambience to rears: speakers only (the rig's 261, which the bridge holds at 0 for headphones).
  $('ambienceRow').hidden = engine.output === 'stereo';
  if (!beingTouched(ambienceSlider)) ambienceSlider.value = String(engine.ambience);
  $('ambienceLabel').textContent = 'Ambience to rears ' + Math.round(engine.ambience * 100) + '%';
  const stems = ALL_STEMS.filter((s) => !IS_INPUT.has(s) || inputAdded[s]);
  const key = stems.join(',') + '|' + stems.filter((s) => engine.centre[s]).join(',');
  if (centreRow.dataset.key !== key) {
    centreRow.dataset.key = key;
    centreRow.innerHTML = '';
    for (const s of stems) {
      const b = document.createElement('button');
      b.className = 'seg-btn' + (engine.centre[s] ? ' active' : '');
      b.dataset.stem = s;
      b.textContent = stemTitle(s);
      b.setAttribute('aria-pressed', String(!!engine.centre[s]));
      centreRow.appendChild(b);
    }
  }
  if (!beingTouched(subSlider)) subSlider.value = String(engine.subLevel);
  $('subLabel').textContent = 'Sub ' + Math.round(engine.subLevel * 100) + '% \u2014 every stem below 120 Hz';
}
function setOutput(mode, quiet) {
  if (!engine.setOutput(mode)) {
    if (!quiet) toast('This output has ' + engine.maxChannels + ' channels. ' + (mode === '5.1'
      ? '5.1 needs the sound card set to 5.1 speakers (Windows Sound settings > Configure) as the default playback device.'
      : 'Quad needs a 4-channel (or 5.1/7.1) sound card set as the default playback device.'), 6000);
    if (mode === '5.1' && engine.quadSupported) engine.setOutput('quad'); else engine.setOutput('stereo');
  }
  if (!quiet) { outputPrefs.mode = engine.output; outputPrefs.quad = engine.quad; setPref('output', outputPrefs); }
  showOutput();
}
// Called once audio has started (the device's channel count is only known then).
function applyOutputPrefs() {
  engine.setLrSwap(outputPrefs.lrSwap);
  if (outputPrefs.mode !== 'stereo') setOutput(outputPrefs.mode, true);
  showOutput();
}
bindSegRow(quadOutputRow, async (v) => { await engine.ensure(); setOutput(OUTPUT_MODES[v] || 'stereo'); buzz(15); });
centreRow.addEventListener('click', (ev) => {
  const b = ev.target.closest('.seg-btn');
  if (!b) return;
  engine.setCentre(b.dataset.stem, !engine.centre[b.dataset.stem]);
  outputPrefs.centre = ALL_STEMS.filter((s) => engine.centre[s]); setPref('output', outputPrefs);
  showOutput(); buzz(15);
});
subSlider.addEventListener('input', () => {
  engine.setSubLevel(Number(subSlider.value));
  outputPrefs.subLevel = engine.subLevel; setPref('output', outputPrefs);
  showOutput();
});
ambienceSlider.addEventListener('input', () => {
  engine.setAmbience(Number(ambienceSlider.value));
  outputPrefs.ambience = engine.ambience; setPref('output', outputPrefs);
  showOutput();
});
bindSegRow(lrSwapRow, (v) => {
  engine.setLrSwap(v === 1);
  outputPrefs.lrSwap = v === 1; setPref('output', outputPrefs);
  showOutput(); buzz(15);
});

/* ---------------- LED strip (through the helper) ---------------- */

const led = new SSLedStrip(ALL_STEMS, STEM_COLOR);
led.getState = () => {
  const azimuth = {}, gain = {};
  for (const s of ALL_STEMS) {
    azimuth[s] = motion.stems[s].effective;
    gain[s] = ((engine.song && engine.hasStem(s)) || engine.live[s]) && !mutedStems.has(s) ? volume[s] : 0;
  }
  return { azimuth, gain, mirror: engine.lrSwap };
};
const ledStatus = $('ledStatus'), ledSetup = $('ledSetup');
let ledWanted = pref('ledOn', false);
led.onError = (msg) => { ledStatus.textContent = 'Not reaching the strip: ' + msg; };

let stripEditorKey = '';
function refreshLed() {
  ledSetup.hidden = isPhone;
  renderStripEditor();
  const can = led.configured && helperReadyNow() && SSHelper.supports('led');
  if (ledWanted && can) led.start(); else led.stop();
  setSegActive($('ledRunRow'), led.running ? 1 : 0);
  const live = led.strips.filter((x) => x.host);
  ledStatus.textContent = !led.configured ? 'Add a strip and enter its WLED address and LED count.'
    : !helperReadyNow() ? 'Start SpatialStage Helper to drive the strips.'
    : !SSHelper.supports('led') ? 'Your helper is too old for the LED strip - download it again and run the installer (1.1).'
    : led.running ? 'Sending to ' + live.map((x) => x.name + ' (' + x.host + ', ' + x.count + ' LEDs)').join(', ') + '.' : 'Off.';
  refreshCards();
}

// The strip list's editor: one card per strip. Rebuilt only when the list changes, and never
// under a field that is being edited.
function renderStripEditor() {
  const box = $('ledStripEditor');
  const key = JSON.stringify(led.strips);
  if (key === stripEditorKey) return;
  if (box.contains(document.activeElement) && document.activeElement !== document.body) return;
  stripEditorKey = key;
  box.textContent = '';
  const commit = () => { led.setStrips(led.strips); stripEditorKey = JSON.stringify(led.strips); if (!SSHelper.info) checkHelper(); refreshLed(); refreshLedPanel(); };
  led.strips.forEach((strip, idx) => {
    const card = document.createElement('div');
    card.className = 'strip-card';
    const head = document.createElement('div');
    head.className = 'strip-head';
    const name = document.createElement('input');
    name.type = 'text'; name.value = strip.name; name.maxLength = 40; name.setAttribute('aria-label', 'Strip name');
    name.addEventListener('change', () => { strip.name = name.value.trim() || 'Strip ' + (idx + 1); commit(); });
    const del = document.createElement('button');
    del.className = 'close-btn'; del.textContent = '\u00d7'; del.title = 'Remove this strip';
    del.addEventListener('click', () => { led.strips.splice(idx, 1); commit(); stripEditorKey = ''; renderStripEditor(); });
    head.append(name, del);
    card.appendChild(head);
    const grid = document.createElement('div');
    grid.className = 'strip-grid';
    const field = (label, el) => { const l = document.createElement('label'); l.textContent = label; (el.matches('input, select') ? el : el.querySelector('input')).setAttribute('aria-label', label); grid.append(l, el); };
    const input = (key, type, ph) => {
      const i = document.createElement('input');
      i.type = type; i.value = strip[key]; if (ph) i.placeholder = ph;
      i.addEventListener('change', () => { strip[key] = type === 'number' ? Number(i.value) || 0 : i.value.trim(); commit(); });
      return i;
    };
    const hostInput = input('host', 'text', '192.168.1.50');
    const findBox = document.createElement('div');
    findBox.className = 'find-results';
    const findBtn = document.createElement('button');
    findBtn.className = 'action'; findBtn.textContent = 'Find'; findBtn.title = 'Look for WLED controllers on this network';
    findBtn.addEventListener('click', () => findWleds(findBox, findBtn, hostInput, strip, commit));
    const hostRow = document.createElement('div');
    hostRow.className = 'host-row';
    hostRow.append(hostInput, findBtn);
    field('WLED address', hostRow);
    grid.appendChild(findBox);
    field('LEDs in the ring', input('count', 'number'));
    field('First ring LED', input('startIndex', 'number'));
    field('LED straight ahead', input('frontIndex', 'number'));
    const dir = document.createElement('select');
    for (const [v, t] of [[true, 'Clockwise (to the listener\u2019s right)'], [false, 'Anticlockwise']]) {
      const o = document.createElement('option'); o.value = String(v); o.textContent = t; if (strip.clockwise === v) o.selected = true; dir.appendChild(o);
    }
    dir.addEventListener('change', () => { strip.clockwise = dir.value === 'true'; commit(); });
    field('LED numbers go', dir);
    const br = document.createElement('input');
    br.type = 'range'; br.min = 0; br.max = 1; br.step = 0.05; br.value = strip.brightness;
    br.addEventListener('input', () => { strip.brightness = Number(br.value); led.save(); });
    field('Brightness', br);
    card.appendChild(grid);
    box.appendChild(card);
  });
}
// "Find": the helper asks this PC's local network for WLEDs (browsers cannot), and the page lists them.
async function findWleds(box, btn, hostInput, strip, commit) {
  if (btn.disabled) return;
  box.textContent = '';
  if (!helperReadyNow()) { await checkHelper(); }
  if (!helperReadyNow()) { box.textContent = 'Needs SpatialStage Helper running on this PC.'; return; }
  if (!SSHelper.supports('wled-scan')) { box.textContent = 'Your helper is too old to search - download it again and run the installer (1.2).'; return; }
  btn.disabled = true; btn.textContent = 'Scanning…';
  box.textContent = 'Looking for WLEDs on your network (a few seconds)…';
  let found = [], error = '';
  try { found = await SSHelper.scanWled(); } catch (e) { error = 'Search failed: ' + (e.message || e); }
  btn.disabled = false; btn.textContent = 'Find';
  box.textContent = '';
  if (error || !found.length) { box.textContent = error || 'No WLED found on this network. Is it powered and on the same Wi-Fi?'; return; }
  for (const f of found) {
    const b = document.createElement('button');
    b.className = 'action';
    b.textContent = f.name + ' — ' + f.ip + (f.leds ? ' (' + f.leds + ' LEDs)' : '');
    b.addEventListener('click', () => {
      strip.host = f.ip;
      if (f.leds) strip.count = Math.max(1, Math.min(f.leds, 490 - (Number(strip.startIndex) || 0)));   // the strip's own LED count
      box.textContent = '';
      commit();
      stripEditorKey = ''; renderStripEditor();
    });
    box.appendChild(b);
  }
}
$('ledStripAddBtn').addEventListener('click', () => {
  if (led.strips.length >= 8) { toast('Up to 8 strips'); return; }
  led.strips.push({ id: 's' + Date.now().toString(36), name: 'Strip ' + (led.strips.length + 1) });
  led.setStrips(led.strips);
  stripEditorKey = ''; refreshLed(); refreshLedPanel();
});
bindSegRow($('ledRunRow'), (v) => {
  ledWanted = v === 1; setPref('ledOn', ledWanted);
  if (ledWanted && !helperReadyNow()) checkHelper().then(refreshLed);
  refreshLed();
});
ledSetup.addEventListener('toggle', () => { if (ledSetup.open && !SSHelper.info && SSHelper.seen) checkHelper(); });

/* ---------------- external input (EXT) and added stems ---------------- */

// Per stem: which sound input, which of its channel pairs, how loud. Saved in this browser (not in a
// setup: it belongs to this computer's hardware). The input stems are shown once added.
const liveSettings = {};
for (const s of ALL_STEMS) liveSettings[s] = { deviceId: '', label: '', pair: 0, gain: 1 };
const inputAdded = {};
{
  const saved = pref('live', {}), added = pref('inputsAdded', {});
  for (const s of ALL_STEMS) if (saved[s]) Object.assign(liveSettings[s], saved[s]);
  for (const s of INPUT_STEMS) inputAdded[s] = !!added[s];
}
const saveLive = () => { setPref('live', liveSettings); setPref('inputsAdded', inputAdded); };

const extPanel = $('extPanel'), extPairRow = $('extPairRow'), extGainEl = $('extGain'), extDeviceEl = $('extDevice'), extHint = $('extHint');
const addStemBtn = $('addStemBtn');
let extGainTouched = 0;

// Turn a saved choice into a running input (needs the tap that started audio, or any other tap). One that
// cannot be opened leaves what was playing as it was.
const liveApplied = {};
async function applyLive(stem, quiet, fresh) {
  const l = liveSettings[stem];
  try {
    const r = await engine.setLive(stem, { deviceId: l.deviceId, pair: l.pair, gain: l.off ? 0 : l.gain, fresh: !!fresh });
    liveApplied[stem] = { deviceId: l.deviceId, label: l.label, pair: l.pair };
    if (l.pair && r.channels && 2 * (l.pair - 1) >= r.channels) toast(stemTitle(stem) + ': that device has only ' + r.channels + ' channel' + (r.channels > 1 ? 's' : '') + ' - using the first.', 4200);
    return true;
  } catch (e) {
    if (engine.live[stem]) Object.assign(l, liveApplied[stem]); else l.pair = 0;
    saveLive();
    if (!quiet) toast('Could not open the input: ' + (e.message || e.name), 5000);
    return false;
  } finally { refreshCards(); refreshExtPanel(); }
}
async function restoreLiveInputs() {
  for (const s of ALL_STEMS) {
    if (!liveSettings[s].pair) continue;
    // One that a slot only had ready, or of a stem nobody sees, is not opened. A shared tab or screen has to be picked again by hand: the browser asks every time.
    if (liveSettings[s].off || (IS_INPUT.has(s) && !inputAdded[s]) || liveSettings[s].deviceId === engine.systemAudioId || liveSettings[s].deviceId === engine.tabAudioId) { liveSettings[s].pair = 0; liveSettings[s].off = false; saveLive(); continue; }
    if (await applyLive(s, true)) adoptDev(s);
  }
}
engine.onInputEnded = (deviceId, stems, separated) => {
  for (const s of stems) if (liveSettings[s]) { liveSettings[s].pair = 0; session.ended(s, 'dev'); }
  saveLive(); refreshCards(); refreshExtPanel();
  if (separated) { sepEnded(); toast((deviceId === engine.tabAudioId ? 'Tab sharing stopped' : 'The input went away') + ' - Live separate is off.', 4000); }
  else if (stems.length) toast((deviceId === engine.tabAudioId ? 'Tab sharing stopped' : deviceId === engine.systemAudioId ? 'Screen sharing stopped' : 'The input went away')
    + ' - ' + stems.map(stemTitle).join(', ') + ' off.', 4000);
};

// What is chosen in the panel is a source on a slot of that stem, too, and is heard (js/session.js).
const devId = (id) => id || 'default', devLabel = (id) => (id === engine.tabAudioId ? 'A browser tab' : id === engine.systemAudioId ? 'Sound of this computer' : (deviceList.find((d) => d.deviceId === id) || {}).label || 'Default input');
function adoptDev(s) { const l = liveSettings[s]; if (l.pair) session.adopt(s, { kind: 'dev', device: devId(l.deviceId), pair: l.pair, gain: l.gain, title: l.label && l.deviceId !== engine.tabAudioId ? l.label : devLabel(l.deviceId) }, true); else session.ended(s, 'dev'); }
async function panelLive(stem, fresh) { liveSettings[stem].off = false; await applyLive(stem, false, fresh); adoptDev(stem); }

async function fillDevices() {
  const list = await listDevices();
  const cur = activeExtStem ? liveSettings[activeExtStem].deviceId : '';
  extDeviceEl.textContent = '';
  const def = document.createElement('option');
  def.value = ''; def.textContent = 'Default input';
  extDeviceEl.appendChild(def);
  const tab = document.createElement('option');
  tab.value = engine.tabAudioId; tab.textContent = 'A browser tab (a video: heard only from this stem)';
  extDeviceEl.appendChild(tab);
  const sys = document.createElement('option');
  sys.value = engine.systemAudioId; sys.textContent = 'System audio (share a screen or tab)';
  extDeviceEl.appendChild(sys);
  for (const d of list) {
    if (!d.deviceId || d.deviceId === 'default') continue;
    const o = document.createElement('option');
    o.value = d.deviceId; o.textContent = d.label;
    extDeviceEl.appendChild(o);
  }
  extDeviceEl.value = [...extDeviceEl.options].some((o) => o.value === cur) ? cur : '';
}

function openExtPanel(stem) {
  activeExtStem = (activeExtStem === stem) ? null : stem;
  if (activeExtStem) {
    $('extStemName').textContent = stemTitle(stem);
    $('extStemName').style.color = STEM_COLOR[stem];
    fillDevices();
  }
  extPanel.hidden = activeExtStem === null;
  refreshExtPanel();
  syncSideCol();
  refreshCards();
}
function refreshExtPanel() {
  if (!activeExtStem) return;
  const l = liveSettings[activeExtStem];
  setSegActive(extPairRow, l.pair);
  if (Date.now() - extGainTouched > 1000) extGainEl.value = l.gain;
  $('extGainOut').textContent = Math.round(l.gain * 100) + '%';
  if ([...extDeviceEl.options].some((o) => o.value === l.deviceId)) extDeviceEl.value = l.deviceId;
  $('extRemoveBlock').hidden = !IS_INPUT.has(activeExtStem);
  refreshOnline();
  const e = engine.live[activeExtStem];
  const isTab = l.deviceId === engine.tabAudioId;
  $('extTabBtn').textContent = e && isTab ? 'Pick another tab' : 'Video in a browser tab';
  $('extTabBtn').classList.toggle('active', !!(e && isTab));
  extHint.textContent = !navigator.mediaDevices ? 'This browser cannot open audio inputs here: it needs an https:// page (or localhost).'
    : e && isTab ? 'On: the tab plays only through this stem (its own sound is muted while shared). Expect the sound about a tenth of a second behind the picture. Stop with None, or "Stop sharing" in the browser bar.'
    : e ? 'On. If it sounds doubled or echoes, use headphones.' : l.pair ? 'Starting...'
    : isTab ? 'Off - press "Video in a browser tab", pick the tab and keep "Also share tab audio" ticked.'
    : 'Off - pick the channels of the input to use.';
}
bindSegRow(extPairRow, async (v) => {
  if (!activeExtStem) return;
  const l = liveSettings[activeExtStem];
  l.pair = v;
  l.label = extDeviceEl.selectedOptions[0] ? extDeviceEl.selectedOptions[0].textContent : '';
  saveLive(); refreshExtPanel();
  await panelLive(activeExtStem);
  if (v) fillDevices();   // device names appear once permission is given
  buzz(15);
});
extDeviceEl.addEventListener('change', async () => {
  if (!activeExtStem) return;
  const l = liveSettings[activeExtStem];
  l.deviceId = extDeviceEl.value;
  l.label = extDeviceEl.selectedOptions[0].textContent;
  if (l.deviceId === engine.tabAudioId && !l.pair) l.pair = 1;   // a tab is stereo: start it straight away
  saveLive(); refreshExtPanel();
  if (l.pair) await panelLive(activeExtStem);
});
// One press for a video playing in another tab: the tab picker, channels 1-2, the tab's own sound muted.
$('extTabBtn').addEventListener('click', async () => {
  if (!activeExtStem) return;
  const l = liveSettings[activeExtStem];
  Object.assign(l, { deviceId: engine.tabAudioId, pair: 1, label: 'A browser tab' });
  saveLive(); refreshExtPanel();
  await panelLive(activeExtStem, true);
  buzz(15);
});
extGainEl.addEventListener('input', () => {
  extGainTouched = Date.now();
  if (!activeExtStem) return;
  liveSettings[activeExtStem].gain = Number(extGainEl.value);
  if (!liveSettings[activeExtStem].off) engine.setLiveGain(activeExtStem, liveSettings[activeExtStem].gain);
  session.edit(activeExtStem, 'dev', { gain: liveSettings[activeExtStem].gain });
  saveLive(); refreshExtPanel();
});
$('extCloseBtn').addEventListener('click', () => { if (activeExtStem) openExtPanel(activeExtStem); });
$('extInstBtn').addEventListener('click', () => { const stem = activeExtStem; if (stem) { openExtPanel(stem); openSynthPanel(stem); } });
$('extRemoveBtn').addEventListener('click', async () => {
  const stem = activeExtStem;
  if (!stem) return;
  openExtPanel(stem);
  for (const k of ['dev', 'link', 'inst']) session.ended(stem, k);
  liveSettings[stem].pair = 0;
  engine.playOnline(stem, false);
  inputAdded[stem] = false; showOutput();
  instruments.shownChanged(stem);
  saveLive();
  await engine.setLive(stem, { pair: 0 }).catch(() => {});
  session.host.changed(); refreshAddStem(); refreshCards(); requestRadar(); updateStemLabel();
});
function refreshAddStem() { addStemBtn.hidden = !INPUT_STEMS.some((s) => !inputAdded[s]); }
// The next input stem, put in the window; '' when all are.
function addInputStem(stem = INPUT_STEMS.find((s) => !inputAdded[s])) {
  if (!stem || inputAdded[stem]) return '';
  inputAdded[stem] = true; showOutput();
  if (!liveSettings[stem].pair) liveSettings[stem].pair = 0;
  saveLive();
  instruments.shownChanged(stem); session.host.changed();
  refreshAddStem(); refreshCards(); requestRadar(); updateStemLabel();
  buzz(15);
  return stem;
}
addStemBtn.addEventListener('click', () => { addInputStem(); listDevices(); });
refreshAddStem();

/* ---------------- Instruments (js/synth.js + js/synthweb.js, panel js/synthui.js - the rig page's same file) ---------------- */

// The stem that an input stem's instrument and link are heard on (js/sources.js), and the one whose slots they are in.
const playsOn = (j) => { const h = sources && sources.lent(j); return h && h.on ? h.stem : j; };
const slotOf = (j) => { const h = sources.held[j]; return h && (h.on || !inputAdded[j]) ? h.stem : j; };
instruments = SSSynthWeb.create({
  engine, motion,
  shown: (stem) => { const h = sources && sources.lent(stem); return h ? h.on && h.kind === 'inst' : !!inputAdded[stem]; },      // one that is lent plays only what its slot says
  byPhone: (stem) => ctl[playsOn(stem)] === 'phone',
  saved: pref('instruments', null),
  save: (v) => setPref('instruments', v),
  changed: () => { if (synthOpen()) synthSoon(); },
});
engine.instrument = (stem) => instruments.sounding(stem);
motion.instruments = instruments;
synthUi = SSSynthUI.create({
  stems: () => INPUT_STEMS.filter((s) => inputAdded[s] || (sources && sources.held[s] && sources.held[s].kind === 'inst')).map((s) => { const to = sources ? slotOf(s) : s; return { name: s, title: stemTitle(to), colour: STEM_COLOR[to] }; }),
  add: addInputStem,
  state: () => instruments.status(), now: () => instruments.now(), midi: () => instruments.midiStatus(),
  send: (m) => {
    const j = m.stem, to = m.param && slotOf(j); instruments.handle(m, 'panel'); if (!m.param) return; const st = instruments.status().stems[j];
    if (m.param === 'level') session.edit(to, 'inst', { gain: st.level / 0.8 }); if (m.param !== 'inst') return;
    if (!(st.inst > 0)) session.ended(to, 'inst'); else { const title = SSSynth.INSTRUMENTS[st.inst].name; if (!session.edit(to, 'inst', { inst: st.inst, title })) session.adopt(to, { kind: 'inst', inst: st.inst, title, gain: st.level / 0.8 }, true); } refreshCards();
  },
  delay: () => null,
  warning: (j) => { const stem = playsOn(j); return engine.silent(stem) ? stemTitle(stem) + ' is muted.' : volume[stem] === 0 ? 'The fader of ' + stemTitle(stem) + ' is all the way down.' : ''; },
  phones: 'Set this stem to PHONE and arm it: the phone that turns it also sends how it is tilted.',
  opened: () => { syncSideCol(); refreshCards(); },
});
$('sideCol').appendChild(synthUi.el);
function synthOpen() { return !!synthUi && synthUi.stem !== null; }
let synthDue = false;
function synthSoon() { if (!synthDue) { synthDue = true; requestAnimationFrame(() => { synthDue = false; synthUi.refresh(); }); } }
// Every press on the same stem's button opens or closes it, like the other panels.
function openSynthPanel(stem) {
  if (synthOpen() && (!stem || synthUi.stem === stem)) { synthUi.close(); return; }
  synthUi.open(stem);
}
// A phone's tilt and roll, for the stems it moves: set to Phone, armed, and (a paired phone) among its own.
function tiltStems(only) { return INPUT_STEMS.filter((s) => instruments.usesTilt(s) && ctl[playsOn(s)] === 'phone' && selectedStems.has(playsOn(s)) && (!only || only.includes(playsOn(s)))); }
function applyTilt(a, only) { const stem = tiltStems(only); if (stem.length) instruments.tilt({ stem, tilt: a.tilt, roll: a.roll }); }

// Online audio (input stems only, like the rig): the SpatialStage Helper downloads the link with yt-dlp
// on this PC, the page decodes it and plays it into the stem on its own Play / Stop. The link, title,
// loop and level are kept in the browser; the audio is not, so after a reload Load fetches it again.
const onlineSettings = {};   // input stem -> { url, title, duration, loop, gain }
const onlineRun = {};        // input stem -> { state: idle | fetching | decoding | ready | error, progress, error, job }
{
  const saved = pref('online', {});
  for (const s of INPUT_STEMS) {
    onlineSettings[s] = Object.assign({ url: '', title: '', duration: 0, loop: true, gain: 1 }, saved[s] || {});
    onlineRun[s] = { state: 'idle', progress: 0, error: '', job: null };
  }
}
const saveOnline = () => setPref('online', onlineSettings);
const extUrlEl = $('extUrl'), extOnlineGainEl = $('extOnlineGain');
let extOnlineGainTouched = 0;
const fmtDur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + x : m + ':' + x; };
function refreshOnline() {
  refreshSepPanel();
  const stem = activeExtStem, o = stem && onlineSettings[stem];
  $('extOnlineBlock').hidden = !o;
  if (!o) return;
  const r = onlineRun[stem], ready = engine.hasOnline(stem), playing = engine.onlinePlaying(stem);
  if (!extUrlEl.matches(':focus') && extUrlEl.dataset.stem !== stem) { extUrlEl.value = o.url || ''; extUrlEl.dataset.stem = stem; }
  const busy = r.state === 'fetching' || r.state === 'decoding';
  $('extFetchBtn').textContent = busy ? 'Cancel' : 'Load';
  $('extOnlineBar').hidden = !busy;
  $('extOnlineBar').firstElementChild.style.width = Math.round((r.state === 'decoding' ? 1 : r.progress || 0) * 100) + '%';
  $('extOnlineStatus').textContent =
      r.state === 'fetching' ? (r.message ? r.message[0].toUpperCase() + r.message.slice(1) + '...' : 'Downloading' + (o.title ? ' "' + o.title + '"' : '') + '... ' + Math.round((r.progress || 0) * 100) + '%')
    : r.state === 'decoding' ? 'Decoding "' + (o.title || 'the audio') + '"...'
    : r.state === 'error' ? 'Could not load it: ' + r.error
    : ready ? (playing ? 'Playing: ' : 'Ready: ') + (o.title || o.url) + (o.duration ? ' (' + fmtDur(o.duration) + ')' : '')
    : o.url ? 'Press Load to fetch "' + (o.title || o.url) + '" again (it is not kept after a reload).'
    : 'Paste a link and press Load. The SpatialStage Helper downloads it on this PC (yt-dlp, up to 30 minutes), then it plays from this stem and moves with it.';
  const play = $('extOnlinePlayBtn');
  play.textContent = playing ? 'Stop' : 'Play';
  play.classList.toggle('active', playing);
  play.disabled = !ready;
  $('extOnlineLoopBtn').classList.toggle('active', !!o.loop);
  $('extOnlineClearBtn').disabled = !o.url && !busy;
  if (Date.now() - extOnlineGainTouched > 1000) extOnlineGainEl.value = o.gain;
  $('extOnlineGainOut').textContent = Math.round(o.gain * 100) + '%';
}
const onlineRefresh = () => { refreshOnline(); refreshCards(); };
async function cancelOnline(stem) {
  const r = onlineRun[stem];
  r.cancelled = true;
  if (r.job) SSHelper.dropOnline(r.job).catch(() => {});
  Object.assign(r, { state: 'idle', progress: 0, error: '', job: null, message: '' });
}
async function fetchOnline(stem, link) {
  if (!stem || !onlineSettings[stem]) return;
  const o = onlineSettings[stem], r = onlineRun[stem];
  if (r.state === 'fetching' || r.state === 'decoding') { cancelOnline(stem); onlineRefresh(); return; }
  const url = link.trim();
  if (!/^https?:\/\//i.test(url)) { toast('Paste a link that starts with https://', 3000); return; }
  const fail = (text) => { if (run !== r.run) return; Object.assign(r, { state: 'error', error: text, job: null }); onlineRefresh(); };
  const run = r.run = (r.run || 0) + 1;
  Object.assign(r, { state: 'fetching', progress: 0, error: '', cancelled: false, message: '' });
  Object.assign(o, { url, title: '', duration: 0 });
  saveOnline(); onlineRefresh();
  if (!SSHelper.info) await SSHelper.probe();
  if (!SSHelper.info) return fail('this needs the SpatialStage Helper running on this PC - set it up from the Songs window (Split songs).');
  if (!SSHelper.supports('online')) return fail('your helper is too old for links - download it again and run the installer (1.3).');
  let job;
  try {
    job = await SSHelper.startOnline(url);
    r.job = job.id;
    while (job.state === 'queued' || job.state === 'downloading') {
      await new Promise((ok) => setTimeout(ok, 700));
      if (run !== r.run || r.cancelled) return;
      job = await SSHelper.online(job.id);
      r.progress = job.progress || 0; r.message = job.message || '';
      if (job.title && job.title !== o.title) { o.title = job.title; o.duration = job.duration || 0; saveOnline(); }
      refreshOnline();
    }
    if (job.state !== 'done') return fail(job.error || 'the download stopped');
    const bytes = await SSHelper.onlineAudio(job.id);
    if (run !== r.run || r.cancelled) return;
    r.state = 'decoding'; refreshOnline();
    const res = await engine.setOnlineAudio(stem, bytes);
    if (run !== r.run || r.cancelled) { engine.clearOnline(stem); return; }
    SSHelper.dropOnline(job.id).catch(() => {});
    o.duration = res.duration;
    Object.assign(r, { state: 'ready', progress: 1, job: null });
    engine.setOnlineLoop(stem, o.loop);
    engine.setOnlineGain(stem, o.gain);
    engine._online(stem).onended = () => { session.ended(slotOf(stem), 'link'); onlineRefresh(); };   // at its end its slot is off, so that it can be started again
    if (sep.on && sep.source === 'online' && sep.stem === stem) await sepRun(false);   // through the separator, which was waiting for it
    // A new link starts playing as soon as it is in, unless nobody would see what plays: loaded for Live separate, which is off.
    if ((inputAdded[stem] && !sources.lent(stem)) || (sep.on && sep.source === 'online' && sep.stem === stem)) engine.playOnline(stem, true);
    saveOnline(); onlineRefresh();
  } catch (e) {
    fail(e.name === 'EncodingError' ? 'the browser could not decode that audio' : (e.message || String(e)));
  }
}
// Loaded in the panel: a source on a slot, and it starts there as soon as it is in.
function panelLoad(j, link) {
  const r = onlineRun[j], url = link.trim(); if (!j || !r) return; if (r.state === 'fetching' || r.state === 'decoding' || !/^https?:\/\/\S+$/i.test(url)) return void fetchOnline(j, link);
  const to = slotOf(j); if (onlineSettings[j].url === url) engine.clearOnline(j);
  session.adopt(to, { kind: 'link', url, title: url, gain: onlineSettings[j].gain }, false).then((id) => session.handle({ start: { stem: to, id } }));
}
$('extFetchBtn').addEventListener('click', () => panelLoad(activeExtStem, extUrlEl.value));
extUrlEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') panelLoad(activeExtStem, extUrlEl.value); });
extUrlEl.addEventListener('input', () => { extUrlEl.dataset.stem = activeExtStem || ''; });
$('extOnlinePlayBtn').addEventListener('click', () => {
  const stem = activeExtStem;
  if (!stem || !engine.hasOnline(stem)) return;
  const o = onlineSettings[stem], to = slotOf(stem);
  if (engine.sepTakes(stem)) engine.playOnline(stem, !engine.onlinePlaying(stem));
  else if (engine.onlinePlaying(stem)) { session.ended(to, 'link'); engine.playOnline(stem, false); } else session.adopt(to, { kind: 'link', url: o.url, title: o.title || o.url, gain: o.gain }, true);
  onlineRefresh(); buzz(15);
});
$('extOnlineLoopBtn').addEventListener('click', () => {
  const stem = activeExtStem;
  if (!stem || !onlineSettings[stem]) return;
  onlineSettings[stem].loop = !onlineSettings[stem].loop;
  if (engine.ctx) engine.setOnlineLoop(stem, onlineSettings[stem].loop);
  saveOnline(); refreshOnline();
});
$('extOnlineClearBtn').addEventListener('click', () => {
  const stem = activeExtStem;
  if (!stem || !onlineSettings[stem]) return;
  cancelOnline(stem); session.ended(slotOf(stem), 'link');
  engine.clearOnline(stem);
  Object.assign(onlineSettings[stem], { url: '', title: '', duration: 0 });
  extUrlEl.value = '';
  saveOnline(); onlineRefresh();
});
extOnlineGainEl.addEventListener('input', () => {
  extOnlineGainTouched = Date.now();
  const stem = activeExtStem;
  if (!stem || !onlineSettings[stem]) return;
  onlineSettings[stem].gain = Number(extOnlineGainEl.value);
  if (engine.ctx) engine.setOnlineGain(stem, onlineSettings[stem].gain);
  session.edit(slotOf(stem), 'link', { gain: onlineSettings[stem].gain }); saveOnline(); refreshOnline();
});

/* ---------------- Live separate (js/live.js; the rig's panel of the same name) ---------------- */

// One source split into vocals, drums, bass and other by the helper while it plays. The choices are kept in this
// browser; being on is not, so a reloaded page never opens an input by itself. (sep and SEP_STEMS: at the top.)
const SEP_SOURCES = ['tab', 'device', 'online', 'file'];
Object.assign(sep, { source: 'tab', deviceId: '', label: '', pair: 1, gain: 1, stem: INPUT_STEMS[0], lite: false, insist: false, file: null }, pref('sep', {}), { on: false });
const saveSep = () => { const { on, ...rest } = sep; setPref('sep', rest); };
let sepBusy = false, sepGainTouched = 0, sepHelperTimer = null;
let sepRunning = null;      // the source that is playing: what a choice that fails goes back to
// What stands between this PC and separating: 'unknown' (not looked yet) | 'looking' | 'missing' | 'old' | 'bare'
// (the separator is not installed in the helper) | 'installing' | 'ready'.
const sepHelper = { state: 'unknown', message: '', error: '' };

async function checkSepHelper() {
  if (sepHelper.state === 'unknown') { sepHelper.state = 'looking'; refreshSepPanel(); }
  if (!SSHelper.info || !SSHelper.supports('live')) await SSHelper.probe();
  let state = !SSHelper.info ? 'missing' : !SSHelper.supports('live') ? 'old' : '', message = '', error = '';
  if (!state) {
    try { const v = await SSHelper.live(); state = v.installing ? 'installing' : v.installed ? 'ready' : 'bare'; message = v.message; error = v.error; }
    catch (e) { SSHelper.info = null; state = 'missing'; }
  }
  Object.assign(sepHelper, { state, message, error });
  refreshSepPanel(); refreshHelperUi();
  // While the panel waits for something to change on the PC, keep looking.
  clearTimeout(sepHelperTimer);
  if (sepOpen && state !== 'ready') sepHelperTimer = setTimeout(checkSepHelper, state === 'installing' ? 1000 : 3000);
  return state === 'ready';
}
const SEP_HELPER = {
  unknown: ['The separating is done by the SpatialStage Helper, a small free program on this PC. Your browser may ask whether this page may talk to it.', 'Connect to the helper'],
  looking: ['Looking for the helper on this PC...', 'Connect to the helper'],
  missing: ['The SpatialStage Helper does the separating, and it is not running on this PC.', 'Start it or set it up'],
  old: ['Your SpatialStage Helper is too old for this. Download it again and run the installer: it updates in place and keeps your split songs.', 'Download the new helper'],
  bare: ['One more download, about 70 MB, once: the separator for your helper. It uses the model StemgenRT by sweetspotsoundsystem, which is free for <b>non-commercial use only</b> (CC BY-NC-SA 4.0): not for paid shows.', 'Get the separator'],
  installing: ['Getting the separator ready...', 'Please wait'],
};
$('sepHelperBtn').addEventListener('click', async () => {
  const st = sepHelper.state;
  if (st === 'missing') openHelperDialog();
  else if (st === 'old') { $('helperDownload').click(); toast('Extract the zip, then run "Install SpatialStage Helper.bat".', 6000); }
  else if (st === 'bare') {
    Object.assign(sepHelper, { state: 'installing', message: '', error: '' }); refreshSepPanel();
    await SSHelper.installLive().catch(() => {});
    checkSepHelper();
  } else checkSepHelper();
});

function toggleSepPanel() {
  sepOpen = !sepOpen;
  $('sepPanel').hidden = !sepOpen;
  if (sepOpen) {
    fillSepDevices();
    if (SSHelper.seen && sepHelper.state !== 'ready') checkSepHelper();      // a first visit looks only when asked: the browser asks the user about it
  }
  refreshSepPanel();
  syncSideCol();
}
async function fillSepDevices() {
  const list = (await engine.inputDevices().catch(() => [])).filter((d) => d.deviceId && d.deviceId !== 'default');
  if (sep.deviceId && !list.some((d) => d.deviceId === sep.deviceId)) list.unshift({ deviceId: sep.deviceId, label: sep.label || 'The device used before' });
  $('sepDevice').replaceChildren(new Option('Default input', ''), ...list.map((d) => new Option(d.label, d.deviceId)));
  $('sepDevice').value = sep.deviceId;
}

const sepConfig = (fresh) => ({
  deviceId: sep.source === 'tab' ? engine.tabAudioId : sep.source === 'device' ? sep.deviceId : null,
  pair: sep.source === 'device' ? sep.pair : 1, stem: sep.source === 'online' ? sep.stem : null,
  gain: sep.gain, lite: sep.lite, insist: sep.insist, fresh: !!fresh, url: SSHelper.liveUrl, onStatus: sepTold,
});
// The separator said something new about itself.
function sepTold(st) {
  if (st.lite !== sep.lite) { sep.lite = st.lite; sep.insist = false; saveSep(); }      // it went over to Light by itself
  refreshSepPanel();
}
async function sepRun(fresh) {
  if (sepBusy) return false;
  sepBusy = true; refreshSepPanel();
  try {
    if (!sep.on) layers.tick();      // a song that plays is what is heard until somebody says otherwise
    await engine.separate(sepConfig(fresh));
    const was = sepRunning;
    sep.on = true; layerRun();
    sepRunning = { source: sep.source, file: sep.file, deviceId: sep.deviceId, label: sep.label, pair: sep.pair, stem: sep.stem };
    // A link that only the separator was playing stops with it; a new one starts.
    if (was && was.source === 'online' && (sep.source !== 'online' || was.stem !== sep.stem) && !inputAdded[was.stem]) engine.playOnline(was.stem, false);
    if (sep.source === 'online' && !engine.onlinePlaying(sep.stem)) engine.playOnline(sep.stem, true);
    if (sep.source === 'file' && (!sepFile.file || sepFile.file.name !== sep.file.name)) sepFile.choose(sep.file); else sepFile.tick();
    if (sep.source === 'device') fillSepDevices();      // their names appear once permission is given
    return true;
  } catch (e) {
    if (sep.on && sepRunning) Object.assign(sep, sepRunning);
    sepFail = e.name === 'NotAllowedError' ? (sep.source === 'tab' ? 'No tab was picked.' : 'The browser may not use that input.') : 'Could not start: ' + (e.message || e.name); toast(sepFail, 4500);
    return false;
  } finally { sepBusy = false; saveSep(); sepShown(); }
}
// The cards, the radar and the panels follow separation going on or off.
function sepShown() { refreshSepPanel(); refreshCards(); refreshExtPanel(); updateStemLabel(); requestRadar(); refreshTransportButtons(); }
let sepFail = '';      // why it could not be turned on
async function sepTurn(on) {
  sepFail = '';
  if (!on) {
    if (sepLeaving) return;
    if (engine.playing && SEP_STEMS.some((s) => layers.live(s))) { sepLeaving = true; layers.tick(); await new Promise((r) => setTimeout(r, 450)); sepLeaving = false; if (!sep.on) return; }      // the song comes back under it first
    engine.separateOff(); sepEnded(); return;
  }
  if (sepHelper.state !== 'ready' && !(await checkSepHelper())) { sepFail = 'The separator is not set up on this PC yet: see Live separate.'; if (!sepOpen) toggleSepPanel(); return; }
  if (sep.source === 'online' && !engine.hasOnline(sep.stem)) { toast(sepFail = 'Load a link first.', 3000); return; }
  if (sep.source === 'file' && !sep.file) { toast(sepFail = 'Pick a song first.', 3000); if (!sepOpen) toggleSepPanel(); return; }
  await sepRun(false);
}
function sepEnded() {
  const was = sepRunning;
  sep.on = false; sepRunning = null; sepFile.tick(); layers.tick();
  if (was && was.source === 'online' && !inputAdded[was.stem]) engine.playOnline(was.stem, false);
  sepShown();
}
// A choice in the panel. While it runs it is heard at once; a link only once it is loaded.
// The same as somebody does it in the panel: what it hears goes onto the slots of its four stems (js/session.js).
const sepChoice = () => ({ source: sep.source, file: sep.file || undefined, device: sep.source === 'device' ? devId(sep.deviceId) : undefined });
async function sepPress() { if (sep.on) return sepTurn(false); sources.mine = false; sources.idle = 0; await sepTurn(true); if (sep.on) session.handle({ live: Object.assign({ on: true, soft: true }, sepChoice()) }); }
async function sepPick(patch) {
  const had = JSON.stringify(sepChoice()), at = SEP_STEMS.filter((s) => layers.live(s)); await sepChange(patch);
  if (sep.on && JSON.stringify(sepChoice()) !== had) session.handle({ live: Object.assign({ on: true, soft: !at.length, stems: at.length ? at : SEP_STEMS }, sepChoice()) });
}
async function sepChange(patch) {
  Object.assign(sep, patch);
  saveSep(); refreshSepPanel();
  if (sep.on && !(sep.source === 'online' && !engine.hasOnline(sep.stem)) && !(sep.source === 'file' && !sep.file)) await sepRun(false);
}

function sepStatusText() {
  const st = engine.sep && engine.sep.unit.status;
  if (sepBusy && !sep.on) return [sep.source === 'tab' ? 'Pick the tab in the browser\'s list...' : 'Starting...', false];
  if (!sep.on || !st) return ['Off.', false];
  if (st.state === 'error') return [(st.error === 'taken' ? 'Another SpatialStage page is using the separator now. Turn it off and on again to have it back.' : 'The separator stopped: ' + st.error + '.') + ' The sound plays unseparated from Other.', true];
  if (st.state === 'lost') return ['The helper does not answer: is its window still open? Until it is back the sound plays unseparated from Other.', true];
  if (st.state !== 'running') return ['Starting...', false];
  if (sep.source === 'online' && sepRunning && sepRunning.source !== 'online') return ['Still separating what it was. A link takes over as soon as it is loaded.', false];
  if (sep.source === 'file') { const f = SSStage.fileText(sep.file, sepFile.view(), sepRunning && sepRunning.source === 'file'); if (f) return f; }
  if (st.recentLate >= 3) return ['The PC is not keeping up (' + st.recentLate + ' dips in the last minute): the sound falls back into Other for a moment.' + (st.lite ? ' Close other programs.' : ' If it goes on, it switches to Light.'), true];
  const quiet = !layers.host.hears();
  if (engine.playing && !SEP_STEMS.some((x) => layers.live(x))) return [(quiet ? 'On, but no sound is coming in yet.' : 'Ready.') + ' The song goes on: press the start button of the Live separated slot on a stem.', false];
  if (quiet) return [sep.source === 'online' && !engine.onlinePlaying(sep.stem) ? 'On. Press Play to hear the link.' : 'On, but no sound is coming in yet.', false];
  if (st.autoLite && st.lite) return ['Separating in Light: this PC has no room to spare for Full. Press Full to try it anyway.', false];
  return ['Separating. The PC is keeping up.', false];
}
// What turns a stem, in words: the answer to "why does this needle (not) move?".
const FFT_NAME = ['Pitch', 'Onset', 'Band', '', 'Follow', 'Sections', 'Beat steps'];
function motionText(stem) {
  if (inScene()) return 'Perform: ' + motion.perf.scene;
  if (!selectedStems.has(stem)) return 'Stands still: not armed';
  if (ctl[stem] !== 'spatial') return ctl[stem] === 'phone' ? 'Phone' : ctl[stem] === 'cam' ? 'Camera' : 'Nothing moves it';
  const st = spatial[stem], parts = [];
  if (fftWeight(st) > W_ON) {
    const src = st.fftMode === 6 ? (st.beatSrc >= ALL_STEMS.length ? 'the mix' : engine.heardSource(st.beatSrc)) : engine.heardSource(st.fftSrc) || stem;
    parts.push((st.fftMode === 6 && st.beatFollow === 1 ? 'Every peak' : FFT_NAME[st.fftMode] || 'FFT') + (src === stem ? '' : ' of ' + src));
  }
  if (presetWeight(st) > W_ON) parts.push(st.presetMode >= 0.5 ? 'Sine' : 'Circle');
  return parts.join(' + ') || 'Nothing moves it';
}
// One tap for "the needles do not move": arms the four and gives those that nothing moves a motion of their own. One
// that has a motion, or had one before it was given to the phone, keeps it.
const sepStill = (stem) => !selectedStems.has(stem) || ctl[stem] !== 'spatial' || (fftWeight(spatial[stem]) <= W_ON && presetWeight(spatial[stem]) <= W_ON);
function sepMove() {
  for (const stem of SEP_STEMS) {
    if (ctl[stem] !== 'spatial') {
      const had = !!savedBlend[stem];
      setControl(stem, 'spatial');
      if (!had) for (const [k, v] of Object.entries({ ...SSUI.LIVE_MOVES[stem], beatSrc: ALL_STEMS.length, blendMode: 0 })) { spatial[stem][k] = Array.isArray(v) ? v.slice() : v; sendSpatial(stem, k, v); }
    }
    if (!selectedStems.has(stem)) setArmed(stem, true);
  }
  toast('Every stem moves now. To change how, open Spatial on its card.', 4000);
  refreshSepPanel();
}
// One line per separated stem: how loud it is, where it is heard, what turns it, and ARM when that is missing.
function refreshSepStems() {
  const box = $('sepStems');
  box.hidden = !sep.on;
  $('sepMoveBtn').hidden = !sep.on || inScene() || !SEP_STEMS.some(sepStill);
  if (!sep.on) { $('sepMotionHint').hidden = true; return; }
  if (!box.children.length) for (const stem of SEP_STEMS) {
    const row = document.createElement('div');
    row.className = 'sep-stem'; row.dataset.stem = stem; row.style.color = STEM_COLOR[stem];
    row.innerHTML = '<b>' + stemTitle(stem) + '</b><div class="how"><span></span><i><u></u></i></div><span class="deg"></span><button class="tog-btn arm-btn" title="Armed: its motion moves it">ARM</button>';
    row.querySelector('button').addEventListener('click', () => { setArmed(stem, !selectedStems.has(stem)); refreshSepStems(); });
    box.appendChild(row);
  }
  for (const row of box.children) {
    const stem = row.dataset.stem, armed = selectedStems.has(stem), how = row.querySelector('.how'), text = motionText(stem);
    const label = how.querySelector('span');
    if (label.textContent !== text) { label.textContent = text; label.title = text; }
    how.classList.toggle('still', !armed && text.startsWith('Stands'));
    how.querySelector('u').style.width = Math.round(engine.levelOf(stem) * 100) + '%';
    row.querySelector('.deg').textContent = Math.round(motion.stems[stem].effective) + '°';
    const btn = row.querySelector('button');
    btn.classList.toggle('armed', armed); btn.setAttribute('aria-pressed', armed);
  }
  // Follow is honest but dull where a mix keeps a stem in the middle.
  const dull = ['drums', 'bass'].filter((x) => selectedStems.has(x) && ctl[x] === 'spatial' && fftWeight(spatial[x]) > W_ON && spatial[x].fftMode === 4 && engine.heardSource(spatial[x].fftSrc) === x);
  const live = engine.liveMotion('mix'), beat = live ? live.beat(live.at(engine.ctx.currentTime)) : { bpm: 0 }, hint = $('sepMotionHint');
  const t = (beat.bpm ? 'Beat heard: ' + beat.bpm.toFixed(1) + ' BPM, ' + Math.round(beat.confidence * 100) + '% sure. ' : '')
    + (dull.length ? 'Follow hardly moves ' + dull.map(stemTitle).join(' and ') + ': most mixes keep ' + (dull.length > 1 ? 'them' : 'it') + ' in the middle. Beat steps shows more.' : '');
  hint.hidden = !t;
  if (hint.textContent !== t) hint.textContent = t;
}
function refreshSepPanel() {
  const [text, problem] = sepStatusText(), btn = $('sepBtn');      // in the left bar, so it shows on every screen that this is running
  if (btn) {
    btn.classList.toggle('live', sep.on && !problem);
    btn.classList.toggle('problem', sep.on && problem);
    btn.setAttribute('aria-label', 'Live separate: ' + (sep.on ? text : 'off'));
  }
  if (!sepOpen) return;
  const [why, what] = SEP_HELPER[sepHelper.state] || [], waiting = !!why && !sep.on;
  $('sepHelperBlock').hidden = !waiting;
  if (waiting) {
    const full = (sepHelper.error && sepHelper.state === 'bare' ? 'It did not work: ' + sepHelper.error.replace(/[<>&]/g, '') + '<br>' : '')
      + (sepHelper.state === 'installing' && sepHelper.message ? sepHelper.message[0].toUpperCase() + sepHelper.message.slice(1) + '...' : why);
    const hint = $('sepHelperHint');
    if (hint.dataset.text !== full) { hint.dataset.text = full; hint.innerHTML = full; }
    $('sepHelperBtn').textContent = what;
    $('sepHelperBtn').disabled = sepHelper.state === 'installing' || sepHelper.state === 'looking';
  }
  const onBtn = $('sepOnBtn');
  onBtn.hidden = $('sepStatus').hidden = waiting;
  onBtn.disabled = sepBusy;
  onBtn.textContent = sep.on ? 'Turn off' : 'Turn on';
  onBtn.classList.toggle('on', sep.on);
  onBtn.setAttribute('aria-pressed', sep.on);
  if ($('sepStatus').textContent !== text) $('sepStatus').textContent = text;
  $('sepStatus').classList.toggle('problem', problem);
  refreshSepStems();
  setSegActive($('sepSourceRow'), SEP_SOURCES.indexOf(sep.source));
  setSegActive($('sepPairRow'), sep.pair);
  setSegActive($('sepLiteRow'), sep.lite ? 1 : 0);
  $('sepTabBlock').hidden = sep.source !== 'tab';
  $('sepAgainBtn').hidden = !(sep.on && sepRunning && sepRunning.source === 'tab');
  $('sepDeviceBlock').hidden = sep.source !== 'device';
  $('sepOnlineBlock').hidden = sep.source !== 'online';
  $('sepFileBlock').hidden = sep.source !== 'file'; if (sep.source === 'file') sepPicker.refresh(sep.file ? sep.file.name : '');
  $('sepGainBlock').hidden = sep.source === 'online';
  if (Date.now() - sepGainTouched > 1000) $('sepGain').value = sep.gain;
  $('sepGainOut').textContent = Math.round(sep.gain * 100) + '%';
  if (!$('sepDevice').matches(':focus')) $('sepDevice').value = sep.deviceId;
  const pick = $('sepStem');
  if (!pick.options.length) pick.replaceChildren(...INPUT_STEMS.map((x) => new Option(stemTitle(x), x)));
  if (pick.value !== sep.stem && !pick.matches(':focus')) pick.value = sep.stem;
  const o = onlineSettings[sep.stem], r = onlineRun[sep.stem], ready = engine.hasOnline(sep.stem), playing = engine.onlinePlaying(sep.stem), url = $('sepUrl');
  if (!url.matches(':focus') && url.dataset.stem !== sep.stem) { url.value = o.url || ''; url.dataset.stem = sep.stem; }
  $('sepFetchBtn').textContent = r.state === 'fetching' || r.state === 'decoding' ? 'Cancel' : 'Load';
  $('sepOnlineStatus').textContent =
      r.state === 'fetching' ? (r.message ? r.message[0].toUpperCase() + r.message.slice(1) + '...' : 'Downloading' + (o.title ? ' "' + o.title + '"' : '') + '... ' + Math.round((r.progress || 0) * 100) + '%')
    : r.state === 'decoding' ? 'Decoding "' + (o.title || 'the audio') + '"...'
    : r.state === 'error' ? 'Could not load it: ' + r.error
    : ready ? (playing ? 'Playing: ' : 'Ready: ') + (o.title || o.url) + (o.duration ? ' (' + fmtDur(o.duration) + ')' : '')
    : o.url ? 'Press Load to fetch "' + (o.title || o.url) + '" again (it is not kept after a reload).'
    : 'Paste a link and press Load. The helper downloads it on this PC first.';
  $('sepPlayBtn').textContent = playing ? 'Stop' : 'Play';
  $('sepPlayBtn').classList.toggle('active', playing);
  $('sepPlayBtn').disabled = !ready || !sep.on;
  $('sepPlayBtn').title = sep.on ? '' : 'Turn Live separate on first';
  $('sepLoopBtn').classList.toggle('active', !!o.loop);
}
const sepPicker = SSStage.filePicker({
  list: async (q) => music.list({ q, count: 60 }), choose: (file) => sepPick({ file }),
  folder: { label: (m) => (m.ask ? 'Open “' + m.ask + '” again' : m.folders.length ? 'Add a folder' : 'Open a music folder'), open: () => (music.list({ count: 0 }).ask ? music.again() : music.pick()).catch((e) => toast('It could not be opened: ' + e.message, 4000)) },
});
$('sepFileBlock').append(sepPicker.el);
$('sepCloseBtn').addEventListener('click', () => { if (sepOpen) toggleSepPanel(); });
$('sepMoveBtn').addEventListener('click', sepMove);
$('sepOnBtn').addEventListener('click', () => { sepPress(); buzz(15); });
$('sepAgainBtn').addEventListener('click', () => { sep.source = 'tab'; sepRun(true); });
bindSegRow($('sepSourceRow'), (v) => sepPick({ source: SEP_SOURCES[v] }));
bindSegRow($('sepPairRow'), (v) => sepChange({ pair: v }));
bindSegRow($('sepLiteRow'), (v) => { sep.lite = v === 1; sep.insist = !sep.lite; engine.setSepLite(sep.lite); saveSep(); refreshSepPanel(); });
$('sepDevice').addEventListener('change', () => sepPick({ deviceId: $('sepDevice').value, label: $('sepDevice').selectedOptions[0].textContent }));
$('sepStem').addEventListener('change', () => sepChange({ stem: $('sepStem').value }));
$('sepGain').addEventListener('input', () => { sepGainTouched = Date.now(); sep.gain = Number($('sepGain').value); engine.setSepGain(sep.gain); saveSep(); refreshSepPanel(); });
$('sepFetchBtn').addEventListener('click', () => fetchOnline(sep.stem, $('sepUrl').value));
$('sepUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') fetchOnline(sep.stem, $('sepUrl').value); });
$('sepUrl').addEventListener('input', () => { $('sepUrl').dataset.stem = sep.stem; });
$('sepPlayBtn').addEventListener('click', () => { engine.playOnline(sep.stem, !engine.onlinePlaying(sep.stem)); onlineRefresh(); });
$('sepLoopBtn').addEventListener('click', () => {
  const o = onlineSettings[sep.stem];
  o.loop = !o.loop;
  if (engine.ctx) engine.setOnlineLoop(sep.stem, o.loop);
  saveOnline(); refreshOnline();
});
setInterval(() => { if (sep.on || sepOpen) refreshSepPanel(); }, 500);

// Per-stem LED look: one shared panel, like the rig's.
const ledPanel = $('ledPanel'), ledColorEl = $('ledColor'), ledSpreadEl = $('ledSpread'), ledTailEl = $('ledTail');
function openLedPanel(stem) {
  activeLedStem = (activeLedStem === stem) ? null : stem;
  ledPanel.hidden = activeLedStem === null;
  if (activeLedStem) {
    $('ledStemName').textContent = stemTitle(stem);
    refreshLedPanel();
  }
  syncSideCol();
  refreshCards();
}
function refreshLedPanel() {
  if (!activeLedStem) return;
  const look = led.cfg.stems[activeLedStem];
  setSegActive($('ledOnRow'), look.on ? 1 : 0);
  ledColorEl.value = look.color; $('ledColorHex').textContent = look.color;
  ledSpreadEl.value = look.spread; $('ledSpreadOut').textContent = Math.round(look.spread) + '°';
  ledTailEl.value = look.tail; $('ledTailOut').textContent = look.tail > 0 ? look.tail.toFixed(1) + 's' : 'off';
  refreshStripChips();
}

// Which strips this stem lights: one toggle per strip. Rebuilt only when something changed.
let stripChipsKey = '';
function refreshStripChips() {
  const row = $('ledStripsRow'), look = led.cfg.stems[activeLedStem];
  const key = activeLedStem + '|' + JSON.stringify(led.strips.map((x) => [x.id, x.name, !!x.host])) + '|' + JSON.stringify(look.strips);
  if (key === stripChipsKey) return;
  stripChipsKey = key;
  const on = new Set(Array.isArray(look.strips) ? look.strips : led.strips.map((x) => x.id));
  row.textContent = '';
  if (!led.strips.length) {
    const hint = document.createElement('div');
    hint.className = 'hint left'; hint.textContent = 'No strips yet - add one under "LED strips" in the Songs window.';
    row.appendChild(hint);
  }
  for (const strip of led.strips) {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (on.has(strip.id) ? ' active' : ' off');
    b.textContent = strip.name + (strip.host ? '' : ' (no address)');
    b.addEventListener('click', () => {
      const next = new Set(on);
      if (next.has(strip.id)) next.delete(strip.id); else next.add(strip.id);
      const all = led.strips.every((x) => next.has(x.id));
      setLed({ strips: all ? null : led.strips.filter((x) => next.has(x.id)).map((x) => x.id) });
      buzz(15);
    });
    row.appendChild(b);
  }
}
const setLed = (patch) => { if (activeLedStem) { led.setStem(activeLedStem, patch); refreshLedPanel(); refreshCards(); } };
bindSegRow($('ledOnRow'), (v) => setLed({ on: v === 1 }));
ledColorEl.addEventListener('input', () => setLed({ color: ledColorEl.value }));
ledSpreadEl.addEventListener('input', () => setLed({ spread: Number(ledSpreadEl.value) }));
ledTailEl.addEventListener('input', () => setLed({ tail: Number(ledTailEl.value) }));
$('ledCloseBtn').addEventListener('click', () => { if (activeLedStem) openLedPanel(activeLedStem); });

/* ---------------- rotation ---------------- */

// Only stems with something to play count, and the shorter list is the one shown.
function updateStemLabel() {
  const shown = ALL_STEMS.filter(stemShown), armed = shown.filter((s) => selectedStems.has(s)), off = shown.filter((s) => !selectedStems.has(s));
  const names = (list) => list.map(stemTitle).join(', ');
  const text = !off.length ? 'ALL ARMED' : !armed.length ? 'NONE ARMED' : off.length < armed.length ? 'NOT ARMED: ' + names(off) : 'ARMED: ' + names(armed);
  if (stemLabel.textContent !== text) stemLabel.textContent = text;
}

// Applies the CHANGE in the control, not its absolute value, so a placed
// stem rotates from where it was put rather than snapping to the slider.
function applyRotation(value, via) {
  const d = value - lastSliderValue;
  lastSliderValue = value;
  if (!d) return;
  rotateArmedBy(d, via);
  val.textContent = Math.round(value) + '°';
  refreshCards(); requestRadar();
}

// One buzz per button press, not one per stem.
$('selectAllBtn').addEventListener('click', () => { ALL_STEMS.forEach(s => setArmed(s, true, true)); buzz(15); });
$('selectNoneBtn').addEventListener('click', () => { ALL_STEMS.forEach(s => setArmed(s, false, true)); buzz(15); });
// Unmute All also ends any solo, so nothing is left silent.
$('muteNoneBtn').addEventListener('click', () => {
  ALL_STEMS.forEach(s => setMuted(s, false, true));
  soloStems.clear(); engine.setSolo(soloStems); refreshCards();
  buzz(15);
});
$('muteAllBtn').addEventListener('click', () => { ALL_STEMS.forEach(s => setMuted(s, true, true)); buzz(15); });
slider.addEventListener('input', () => applyRotation(Number(slider.value)));

/* ---------------- phone motion (js/sensor.js) ---------------- */

let wakeLock = null, wantWakeLock = false;
async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); }
  catch (e) { console.warn('wakeLock request failed:', e.message); }
}
document.addEventListener('visibilitychange', () => {
  if (wantWakeLock && document.visibilityState === 'visible') requestWakeLock();
});

function releaseWakeLockIfUnused() {
  wantWakeLock = phoneTurn.bound || hand.running;
  if (!wantWakeLock && wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
}

const phoneTurn = new SSPhoneTurn();
const sensorOptions = $('sensorOptions'), sensorModeRow = $('sensorModeRow'), phoneInvertRow = $('phoneInvertRow');
const turnCalBtn = $('turnCalBtn'), turnCalOut = $('turnCalOut'), sensorDbg = $('sensorDbg');
let motionProbe = null;
phoneTurn.onTurn = (turn) => { slider.value = turn; applyRotation(turn, 'phone'); };
phoneTurn.onReading = (text) => { sensorDbg.textContent = text; };
phoneTurn.onAttitude = (a) => applyTilt(a, null);
// The first real reading: a desktop browser happily accepts the listener
// and then never fires it, so the button only claims "active" after one.
phoneTurn.onFirst = () => {
  lastSliderValue = Number(slider.value);   // carry on from the slider's rotation
  sensorBtn.textContent = 'Phone motion: on';
  wantWakeLock = true; requestWakeLock();
  sensorOptions.hidden = false;
  buzz([40, 40, 40]);
};

function showSensorOptions() {
  setSegActive(sensorModeRow, phoneTurn.useAbsolute ? 1 : 0);
  sensorModeRow.querySelector('[data-value="1"]').disabled = !phoneTurn.absoluteAvailable;
  setSegActive(phoneInvertRow, phoneTurn.invert ? 1 : 0);
  turnCalOut.textContent = phoneTurn.scaleText();
}
bindSegRow(sensorModeRow, (v) => { phoneTurn.setAbsolute(v === 1); showSensorOptions(); buzz(15); });
bindSegRow(phoneInvertRow, (v) => { phoneTurn.setInvert(v === 1); showSensorOptions(); buzz(15); });
turnCalBtn.addEventListener('click', () => {
  if (!phoneTurn.bound) { toast('Turn motion on first'); return; }
  const text = phoneTurn.calibrate();
  turnCalBtn.textContent = phoneTurn.calStart === null ? 'Calibrate 360°' : 'Finish (after 1 full turn)';
  turnCalOut.textContent = text;
  if (phoneTurn.calStart === null) { lastSliderValue = 0; slider.value = 0; val.textContent = '0°'; }
  buzz(30);
});
$('turnCalResetBtn').addEventListener('click', () => { turnCalOut.textContent = phoneTurn.resetCalibration(); turnCalBtn.textContent = 'Calibrate 360°'; });

// Motion follows the stems' control setting: it turns itself on while any
// stem is set to Phone and off when none is (syncSources, below).
let motionBlocked = false;
let noSensor = false;   // a PC that gave no reading: nothing to allow and nothing to try again
let pairLive = false;   // a phone is paired (js/pair.js) and sending its turn
async function startMotion() {
  if (phoneTurn.bound) return;
  if (!window.isSecureContext) { motionBlocked = true; sensorBtn.textContent = 'Phone motion needs an https:// page (or localhost)'; return; }
  if (typeof DeviceOrientationEvent === 'undefined') { motionBlocked = true; sensorBtn.textContent = 'No motion sensor in this browser'; return; }
  if (typeof DeviceOrientationEvent.requestPermission === 'function') {
    try {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res === 'granted') bindOrientation(); else { motionBlocked = true; sensorBtn.textContent = 'Motion permission denied - tap the page to ask again'; }
    } catch (e) { motionBlocked = true; sensorBtn.textContent = 'Phone motion: tap anywhere to allow'; }
  } else {
    bindOrientation();
  }
}

function bindOrientation() {
  phoneTurn.bind();
  sensorBtn.classList.add('active');
  sensorBtn.textContent = 'Phone motion: waiting for sensor...';
  showSensorOptions();
  clearTimeout(motionProbe);
  motionProbe = setTimeout(probeMotion, 3000);
}

// No reading yet. Many phones have the plain orientation sensor but not the
// compass-fused "absolute" one, so that stream never fires: try the gyro
// (relative) stream once before deciding there is no sensor at all.
function probeMotion() {
  if (!phoneTurn.bound || phoneTurn.seen) return;
  if (pairLive) queueMicrotask(() => phoneHub.showPaired());      // a phone was paired meanwhile: the line below stays about it
  if (phoneTurn.useAbsolute) {
    phoneTurn.useAbsolute = false;   // not saved: it is a fallback, not a choice
    phoneTurn.bind();
    showSensorOptions();
    sensorBtn.textContent = 'Phone motion: no compass data, trying the gyro...';
    motionProbe = setTimeout(probeMotion, 3000);
    return;
  }
  motionBlocked = true;
  unbindOrientation();
  if (!isPhone) { noSensor = true; sensorBtn.textContent = 'No motion sensor in this device - pair a phone to steer by turning it'; return; }
  sensorBtn.textContent = 'No motion data received - allow Motion sensors for this site in the browser settings, then tap the page';
  toast('No motion data from this device - allow "Motion sensors" in the browser site settings, or use the rotate slider / dials.', 5200);
}

function unbindOrientation() {
  phoneTurn.unbind();
  clearTimeout(motionProbe);
  sensorBtn.classList.remove('active');
  sensorBtn.textContent = 'Phone motion: off (set a stem to Phone)';
  sensorDbg.textContent = '';
  turnCalBtn.textContent = 'Calibrate 360°';
  releaseWakeLockIfUnused();
}

// Zero / Centre all: every stem goes to the centre and becomes its own anchor
// point, and the sensor's current heading becomes 0, so every movement -
// phone, camera, FFT, preset - restarts from the centre.
calibrateBtn.addEventListener('click', () => {
  phoneTurn.zero();
  lastSliderValue = 0;
  slider.value = 0;
  val.textContent = '0\u00b0';
  for (const stem of ALL_STEMS) placeStem(stem, 0);
  buzz(50);
});

/* ---------------- hand tracking (camera) ---------------- */

// A hand is a cursor on the radar: the camera frame is the room seen from
// above, with you at the centre - left/right in the frame is left/right
// around your head, up in the frame is in front, down is behind. Reach
// scales how far a hand has to travel. Two gesture modes:
//   0 pinch-to-grab: a pinch that starts near a stem's dot picks that stem
//     up; it follows the hand until release (placing it, like a dial). A
//     pinch in empty space rotates the whole armed group by the hand's
//     movement, like the slider. Each hand grabs independently.
//   1 open-hand steers: the first hand's movement rotates the armed group
//     while it is open; a fist freezes it (and re-anchors on reopen).
const handBtn = $('handBtn'), handPanel = $('handPanel'), handStatus = $('handStatus');
const handVideo = $('handVideo'), handCanvas = $('handCanvas'), camBox = $('camBox');
const handModeRow = $('handModeRow'), handModeHint = $('handModeHint');
const handReachEl = $('handReach'), handReachOut = $('handReachOut');
const handLayer = $('handLayer');
const HAND_COLOUR = ['#00ff88', '#ffcc33'];
const GRAB_RADIUS_DEG = 30;
const hand = new SSHandTracker();
let handMode = 0, handReach = 1.4;
const handState = [{ grab: null, lastAz: 0 }, { grab: null, lastAz: 0 }];
let handHint = null;

function handToRadar(h) {
  const rx = (h.x - 0.5) * 2 * handReach;
  const ry = (0.5 - h.y) * 2 * handReach;
  return { az: wrap180(Math.atan2(rx, ry) * 180 / Math.PI), r: Math.min(1, Math.hypot(rx, ry)) };
}

function nearestStemTo(az) {
  let best = null, bestD = GRAB_RADIUS_DEG;
  for (const s of ALL_STEMS) {
    if (mutedStems.has(s) || !stemShown(s) || ctl[s] !== 'cam') continue;
    if (handState.some(st => st.grab === s)) continue; // the other hand has it
    const d = Math.abs(wrap180(motion.stems[s].effective - az));
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

function handleHands(hands) {
  const seen = new Set(hands.map(h => h.index));
  for (let i = 0; i < 2; i++) if (!seen.has(i)) handState[i].grab = null;
  if (handMode === 0) {
    for (const h of hands) {
      const st = handState[h.index];
      const { az } = handToRadar(h);
      if (h.pinch && !st.grab) {
        st.grab = nearestStemTo(az) || 'group';
        st.lastAz = az;
        if (st.grab !== 'group') hintIfParked(st.grab);
        buzz(10);
      } else if (h.pinch && st.grab) {
        if (st.grab === 'group') rotateArmedBy(wrap180(az - st.lastAz), 'cam');
        else dragStem(st.grab, Math.round(az));
        st.lastAz = az;
      } else if (!h.pinch && st.grab) {
        st.grab = null;
      }
    }
  } else {
    // The first hand steers, whichever tracker slot it is in.
    const h = hands[0];
    if (h) {
      const st = handState[h.index];
      const { az } = handToRadar(h);
      if (h.fist) { st.grab = null; }
      else if (!st.grab) { st.grab = 'group'; st.lastAz = az; }
      else { rotateArmedBy(wrap180(az - st.lastAz), 'cam'); st.lastAz = az; }
    }
  }
  refreshCards(); requestRadar();
}

function drawHandCursors(hands) {
  handLayer.textContent = '';
  for (const h of hands) {
    const st = handState[h.index];
    const { az, r } = handToRadar(h);
    const [x, y] = polar(az, r * RING);
    const colour = HAND_COLOUR[h.index];
    const active = handMode === 0 ? h.pinch : !h.fist;
    handLayer.appendChild(svgEl('circle', { class: 'hand-cursor' + (active ? ' pinch' : ''), cx: x, cy: y, r: active ? 9 : 12, fill: colour, stroke: colour }));
    const t = svgEl('text', { class: 'hand-cursor-label', x, y: y + 3.5 });
    t.textContent = h.handedness ? h.handedness[0] : String(h.index + 1);
    handLayer.appendChild(t);
    if (st.grab && st.grab !== 'group') {
      const [sx, sy] = polar(motion.stems[st.grab].effective, RING);
      handLayer.appendChild(svgEl('line', { x1: x, y1: y, x2: sx, y2: sy, stroke: colour, 'stroke-width': 1.5, 'stroke-dasharray': '3 3', opacity: 0.8 }));
    }
  }
}

hand.onHands = (hands) => { handleHands(hands); drawHandCursors(hands); refreshHandStatus(hands); };
hand.onStatus = (t) => { handHint = t; refreshHandStatus(hand.hands); };

function refreshHandStatus(hands) {
  if (!hand.running) { handStatus.textContent = handHint || 'off'; handStatus.classList.remove('on'); return; }
  const grabs = handState.filter(st => st.grab).map(st => st.grab === 'group' ? 'armed group' : st.grab);
  handStatus.textContent = 'tracking · ' + Math.round(hand.fps) + ' fps · ' + hands.length + (hands.length === 1 ? ' hand' : ' hands') + (grabs.length ? ' · holding ' + grabs.join(', ') : '');
  handStatus.classList.add('on');
}

// Camera tracking follows the stems' control setting like motion does: it
// starts when a stem is set to CAM and stops when none is (syncSources).
let handBlocked = false, handStarting = false;
function stopHands() {
  hand.stop();
  handBtn.classList.remove('active'); handBtn.textContent = 'Camera tracking: off (set a stem to Camera)';
  handLayer.textContent = '';
  for (const st of handState) st.grab = null;
  handPanel.hidden = true; // a black camera box with nothing in it is just clutter
  releaseWakeLockIfUnused();
}
async function startHands() {
  if (handStarting || hand.running) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    handBlocked = true; handBtn.textContent = 'Camera needs https:// (or localhost)';
    return;
  }
  handStarting = true;
  handPanel.hidden = false;
  handBtn.textContent = 'Starting camera...';
  try {
    await hand.start(handVideo, handCanvas);
    camBox.classList.toggle('mirror', hand.mirror);
    $('handMirrorBtn').textContent = 'Mirror: ' + (hand.mirror ? 'on' : 'off');
    handBtn.classList.add('active'); handBtn.textContent = 'Camera tracking: on';
    wantWakeLock = true; requestWakeLock();
    buzz([30, 30, 30]);
  } catch (e) {
    handBlocked = true;
    handStatus.textContent = 'could not start: ' + e.message;
    handBtn.textContent = 'Camera could not start - tap the page to retry';
  }
  handStarting = false;
}

// Keep the sensors matched to what the stems are set to. Blocked sources
// (no permission, no https) retry on the next tap, which iOS needs anyway.
function syncSources() {
  const anyPhone = ALL_STEMS.some((s) => ctl[s] === 'phone');
  const anyCam = ALL_STEMS.some((s) => ctl[s] === 'cam');
  if (anyPhone && !phoneTurn.bound && !motionBlocked && !noSensor && !pairLive) startMotion();
  else if (!anyPhone && phoneTurn.bound) { const was = phoneTurn.seen; unbindOrientation(); if (was) toast('Motion off - the stems stay where they are'); }
  if (anyCam && !hand.running && !handStarting && !handBlocked) startHands();
  else if (!anyCam && hand.running) stopHands();
  else if (!anyCam && !handStarting && !handPanel.hidden && !hand.running) handPanel.hidden = true;
}
document.addEventListener('pointerdown', () => { motionBlocked = false; handBlocked = false; syncSources(); });
setInterval(syncSources, 1000);

/* ---------------- pair a phone (WebRTC, no server) ---------------- */

// The phone (remote.html in its browser, or the Rig app) sends its turn straight to this page;
// it steers the stems exactly like this device's own sensor would: armed stems set to Phone.
// Zero / Centre on the phone presses this page's Zero / Centre all.
(function () {
  // Any number of phones, each its own Host. `host` is the one being paired right now; once it
  // connects it joins `phones` and the next press of the button starts another. Each phone has
  // its own stems (`stems`, null = every stem set to Phone) and its own turn baseline (`last`),
  // so two phones never feed each other's deltas into the same stem.
  let host = new SSPair.Host();
  const phones = phoneHub.phones;
  let phoneSeq = 0;
  // A stem belongs to one phone at most. A phone moves the stems assigned to it, plus every stem no
  // phone has claimed (so a stem set to Phone and given to nobody follows all connected phones).
  const claimed = (stem) => phones.some((q) => q.stems && q.stems.includes(stem));
  const stemsOf = (p) => ALL_STEMS.filter((s) => (p.stems && p.stems.includes(s)) || !claimed(s));
  function assignStem(stem, target) {
    for (const q of phones) {
      const has = !!(q.stems && q.stems.includes(stem));
      if (q === target) { if (!has) assignTo(q, [...(q.stems || []), stem]); }
      else if (has) assignTo(q, q.stems.filter((s) => s !== stem));
    }
    renderPhones();
  }
  phoneHub.assignStem = assignStem;
  phoneHub.showPaired = live;
  // A phone sends its tilt only while an instrument on one of its stems listens to it.
  setInterval(() => {
    for (const p of phones) {
      const on = tiltStems(stemsOf(p)).length > 0;
      if (p.tilting !== on) { p.tilting = on; p.host.send({ t: 'wantTilt', on }); }
    }
  }, 500);
  const btn = $('pairBtn'), box = $('pairBox'), offerEl = $('pairOffer'), answerEl = $('pairAnswer'), st = $('pairStatus');
  const say = (t) => { st.textContent = t; };
  function live() {
    pairLive = phones.length > 0;
    if (pairLive) { sensorBtn.classList.add('active'); sensorBtn.textContent = 'Phone motion: ' + phones.length + ' remote phone' + (phones.length > 1 ? 's' : '') + ' connected'; }
    else if (!phoneTurn.bound) { sensorBtn.classList.remove('active'); sensorBtn.textContent = 'Phone motion: off (set a stem to Phone)'; }
    renderPhones();
  }
  function assignTo(p, stems) {
    p.stems = stems && stems.length ? stems : null;
    p.host.send({ t: 'assign', stems: p.stems });
    renderPhones();
  }
  function renderPhones() { renderPhonePick(); }
  function forget(p) { const i = phones.indexOf(p); if (i >= 0) phones.splice(i, 1); live(); }
  function wire(h) {
    let p = null;
    h.onState = (state, connected) => {
      if (connected) {
        if (!p) { p = { host: h, name: 'Phone ' + (++phoneSeq), stems: null, last: 0 }; phones.push(p); }
        say('Phone connected. Tick its stems below, or leave none ticked to move every stem set to Phone.'); live(); if (room) { room.close(); room = null; }
        h.send({ t: 'assign', stems: p.stems });
      }
      else if (state === 'failed' || state === 'closed' || state === 'disconnected') { say('Phone disconnected (' + state + ').'); if (p) forget(p); }
      else say('Connecting (' + state + ')...');
    };
    h.onMessage = (m) => {
      if (!p) return;
      if (m.t === 'turn' && Number.isFinite(m.v)) {
        const d = m.v - p.last; p.last = m.v;
        if (!d) return;
        rotateArmedBy(d, 'phone', stemsOf(p));
        val.textContent = Math.round(m.v) + '°';
        refreshCards(); requestRadar();
      }
      else if (m.t === 'tilt') applyTilt(m, stemsOf(p));
      else if (m.t === 'zero') {
        p.last = 0;
        if (p.stems || phones.length > 1) { for (const s of stemsOf(p)) placeStem(s, 0); buzz(50); }
        else calibrateBtn.click();
      }
      else if (m.t === 'hello') {
        if (typeof m.name === 'string' && m.name) { p.name = m.name.slice(0, 40); renderPhones(); }
        h.send({ t: 'hello' }); h.send({ t: 'assign', stems: p.stems });
      }
    };
  }
  wire(host);
  btn.addEventListener('click', async () => {
    box.hidden = false; answerEl.value = ''; offerEl.value = '';
    say('Making a code (a few seconds)...');
    btn.disabled = true;
    try {
      if (room) { room.close(); room = null; }
      if (phones.some((p) => p.host === host)) { host = new SSPair.Host(); wire(host); }   // that one is taken: pair another
      offerEl.value = await host.offer();
      // Listen on a one-time relay room first: the phone drops its reply there after one scan.
      const name = SSPair.newRoom();
      room = await SSPair.relayListen(name, (reply) => { host.accept(reply).then(() => say('Reply received - connecting...')).catch(() => {}); });
      try { SSQR.render($('pairQr'), SSQR.remoteUrl(offerEl.value, name)); } catch (e) { $('pairQr').hidden = true; }
      say('Scan the QR with the phone - that is all. (If it does not connect, use the reply from the phone below.)');
    }
    catch (e) { say('Could not make a code: ' + (e.message || e)); }
    btn.disabled = false;
  });
  $('pairCopyBtn').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(offerEl.value); say('Code copied.'); }
    catch (e) { offerEl.select(); say('Select the code and copy it.'); }
  });
  let stopScan = null, room = null;
  $('pairScanBtn').addEventListener('click', async () => {
    const video = $('pairVideo');
    if (stopScan) { stopScan(); stopScan = null; video.hidden = true; return; }
    video.hidden = false;
    say('Hold the reply QR from the phone up to the camera...');
    stopScan = await SSQR.scan(video, (text) => {
      stopScan = null; video.hidden = true;
      answerEl.value = SSQR.codeFrom(text);
      $('pairConnectBtn').click();
    }, (e) => { stopScan = null; video.hidden = true; say('Could not open the camera: ' + (e.message || e.name)); });
  });
  $('pairConnectBtn').addEventListener('click', async () => {
    try { await host.accept(SSQR.codeFrom(answerEl.value)); say('Connecting...'); }
    catch (e) { say(e.message || String(e)); }
  });
})();

/* ---------------- phone as remote (through the bridge) ---------------- */

// Open this page from the bridge (https://<PC>:8443/app/) and the phone - its browser, or the
// SpatialStage Rig app with the screen off - can steer the stems from the bridge's own rig
// page: the bridge keeps each stem's phone offset (phoneRotate) and this page follows it.
// Which stems move (armed, set to Phone) is decided on the phone. Zero / Centre there puts the
// offsets back to 0. Served from anywhere else (GitHub Pages, file) there is no bridge: nothing
// happens here.
(function () {
  if (!/^\/app(\/|$)/.test(location.pathname)) return;
  const status = $('remoteStatus');
  let ws = null, last = null, retry = null;
  function show(text) { status.hidden = false; status.textContent = text; }
  function connect() {
    clearTimeout(retry);
    try { ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host); }
    catch (e) { retry = setTimeout(connect, 3000); return; }
    show('Phone remote: connecting to the bridge...');
    ws.onopen = () => show('Phone remote: connected. Open the bridge address on your phone (or the Rig app) and turn a stem to Phone.');
    ws.onclose = () => { show('Phone remote: bridge not reachable, retrying...'); last = null; retry = setTimeout(connect, 3000); };
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type !== 'state' || !msg.phoneRotate) return;
      const now = msg.phoneRotate;
      if (last) {
        let moved = false;
        for (const stem of ALL_STEMS) {
          const v = now[stem];
          if (typeof v !== 'number' || v === last[stem]) continue;
          phone[stem] = wrap180(v);
          motion.setPhone(stem, Math.round(phone[stem]));
          moved = true;
        }
        if (moved) { refreshCards(); requestRadar(); }
      }
      last = Object.assign({}, now);   // the first snapshot only records where the phone offsets are
    };
  }
  connect();
})();

// Dim: a black cover that keeps the page running and the screen awake, so
// phone control carries on while it looks switched off.
const dimOverlay = $('dimOverlay');
$('dimBtn').addEventListener('click', () => {
  dimOverlay.hidden = false;
  wantWakeLock = true; requestWakeLock();
});
dimOverlay.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  dimOverlay.hidden = true;
  releaseWakeLockIfUnused();
});

bindSegRow(handModeRow, (v) => {
  handMode = v;
  setSegActive(handModeRow, v);
  for (const st of handState) st.grab = null;
  handModeHint.textContent = v === 0
    ? 'Pinch thumb + index near a stem on the radar to pick it up and drag it round your head; pinch in empty space to rotate every armed stem together. Two hands, two stems.'
    : 'Hold an open hand up and move it: every armed stem turns with it. Make a fist to freeze; open again to continue from there.';
});
handReachEl.addEventListener('input', () => { handReach = Number(handReachEl.value); handReachOut.textContent = handReach.toFixed(2); });
$('handFlipBtn').addEventListener('click', async () => {
  const flip = $('handFlipBtn');
  if (!hand.running) { toast('Start hand tracking first'); return; }
  flip.disabled = true;
  try { await hand.switchCamera(); }
  catch (e) { toast('Could not switch camera: ' + (e.message || e.name) + (hand.running ? ' - staying on this one' : ''), 4000); }
  flip.disabled = false;
  camBox.classList.toggle('mirror', hand.mirror);
  $('handMirrorBtn').textContent = 'Mirror: ' + (hand.mirror ? 'on' : 'off');
  if (!hand.running) {
    handBtn.classList.remove('active'); handBtn.textContent = 'Camera tracking: off (set a stem to Camera)';
    handLayer.textContent = '';
    releaseWakeLockIfUnused();
  }
});
$('handMirrorBtn').addEventListener('click', () => {
  hand.mirror = !hand.mirror;
  camBox.classList.toggle('mirror', hand.mirror);
  $('handMirrorBtn').textContent = 'Mirror: ' + (hand.mirror ? 'on' : 'off');
});

/* ---------------- Perform (js/performui.js, the rig page's same file) ---------------- */

const perform = SSPerformUI.create({
  stems: () => ALL_STEMS.filter(stemShown).map((x) => ({
    name: x, title: stemTitle(x), short: SHORT_NAME[x], colour: STEM_COLOR[x], az: motion.stems[x].effective, width: widthDeg[x] || 0,
    level: engine.levelOf(x), muted: mutedStems.has(x), solo: soloStems.has(x), silent: engine.silent(x), armed: selectedStems.has(x),
  })),
  send: (patch) => { motion.perform(patch); if (patch.watch) setTimeout(() => engine.prepareRoom(), 400); },
  place: placeStem,
  mute: (stems, on) => stems.forEach((x) => setMuted(x, on, true)),
  solo: (stems, on) => stems.forEach((x) => setSolo(x, on)),
  presets: () => SSSetups.listPresets(setupStore).map((p) => ({ n: p.n, name: p.name || 'P' + p.n, on: loaded.source === 'preset' && loaded.n === p.n && !loaded.modified })),
  preset: (n) => applyPreset(n, motion.perf.fade),
  unsaved: () => loaded.modified,
  master: () => Number(masterVolSlider.value),
  setMaster: (v) => { masterVolSlider.value = v; masterVolSlider.dispatchEvent(new Event('input')); },
  song: () => ({ title: currentSongName() || '', playing: engine.playing }),
  play: () => playPauseBtn.click(), prev: () => prevBtn.click(), next: () => nextBtn.click(),
  live: () => { if (isPhone) return null; const [, problem] = sepStatusText(); return { on: sep.on, problem: sep.on && problem, text: !sep.on ? 'off' : problem ? 'check' : 'on' }; },
  openLive: () => toggleSepPanel(),
  output: () => engine.output,
  colours: { drums: STEM_COLOR.drums, bass: STEM_COLOR.bass, vocals: STEM_COLOR.vocals, other: STEM_COLOR.other },
  toast: (text) => toast(text, 3600),
  show: () => $('performBtn').click(),
  busy: () => { if (window.railSync) railSync(); },
});
$('app').appendChild(perform.el);
radar.before(perform.note);

/* ---------------- DJ (js/dj.js and js/djui.js; on the rig the bridge runs dj.js) ---------------- */

// The beats of a song are only known once it has been loaded here, so what was found is kept by title and length.
let djKnown = pref('djBeats', {});
const djId = (s) => s.name + '|' + Math.round(s.duration || 0);
function djLearn() {
  const b = engine.song && songs.includes(loadedSong) && engine.beatsOf();   // not of a mix
  if (!b || b.status !== 'ready' || djKnown[djId(loadedSong)]) return;
  const d = b.data.stems.drums, beats = (d && d.beats) || [], song = b.data.song || {}, r = (x) => (typeof x === 'number' ? Math.round(x * 100) / 100 : null);
  djKnown[djId(loadedSong)] = { bpm: r(song.bpm), confidence: r(song.confidence), level: r(song.level), drumsIn: beats.length ? r(beats[0]) : null, drumsOut: beats.length ? r(beats[beats.length - 1]) : null };
  const names = Object.keys(djKnown); if (names.length > 500) delete djKnown[names[0]];
  setPref('djBeats', djKnown);
}
// The songs of a set overlapped (js/djweb.js). While they play, the player holds no song of the list. A phone
// has no memory for it: there the songs follow each other.
const inList = (s) => songs.find((x) => x.name === s.name);
const djDecode = async (song) => { await engine.ensure(); return SSSongs.decodeSong(song, engine, () => {}); };
const djMix = isPhone ? undefined : (set, { seconds, note, after, join }) => SSDJWeb.mix({
  engine, seconds, note, after, join, rate: (engine.ctx && engine.ctx.sampleRate) || 44100,
  songs: set.map((s) => Object.assign({}, inList(s), { guests: (s.guests || []).map((g) => ({ song: inList(g.song), stems: g.stems })) })),
  decode: djDecode,
  loaded: (name) => {
    loadSeq++; loading = null; songIndex = -1;
    loadedSong = { name, slots: [] };
    songHint.textContent = ''; applySongSetup(name);
    renderSongs(); refreshTransportButtons(); refreshCards(); requestRadar();
  },
});
// What its suggestions and the playlist's tempo and key come from (djmash.js facts), found one song at a time, and kept.
let djFacts = pref('djFacts', {}), djLooking = false;
const djFactsOf = (name) => { const s = songs.find((x) => x.name === name); return (s && djFacts[djId(s)]) || null; };
async function djLook() {
  if (isPhone || djLooking || !engine.ctx || document.hidden && !engine.playing || deckWork || dj.adding || (dj.set && dj.set.phase === 'prepare') || loading || sep.on) return;
  const s = songs.find((x) => !(djId(x) in djFacts) || SSDJMash.stale(djFacts[djId(x)]));
  if (!s) return;
  djLooking = true;
  let f = null; try { f = await SSDJWeb.facts(s, djDecode); } catch (e) { /* cannot be read: not suggested */ }
  djFacts[djId(s)] = f;
  const ids = Object.keys(djFacts); if (ids.length > 500) delete djFacts[ids[0]];
  setPref('djFacts', djFacts); djLooking = false; if (djWin.isOpen || dj.set) dj.think(true); session.learned(); stage.facts();
}
const dj = new SSDJ.DJ({
  mix: djMix,
  songs: async () => { djLearn(); return songs.map((s) => Object.assign({ name: s.name, title: s.name, duration: s.duration || null, unsplit: canSplit(s) }, djKnown[djId(s)])); },
  now: () => ({ song: loadedSong ? loadedSong.name : null, playing: engine.playing, position: engine.song ? engine.position() : 0, rate: engine.rate }),
  play: (name, at) => { const i = songs.findIndex((s) => s.name === name); if (i >= 0) loadSongIndex(i, true, at); },
  smooth: () => true,
  seek: (s) => engine.seek(s),
  pause: () => engine.pause(),
  gain: (g) => engine.setDjGain(g),
  key: async () => pref('geminiKey', ''),
  facts: () => ({ of: djFactsOf, done: songs.filter((s) => djId(s) in djFacts).length, total: songs.length }), off: () => (session ? session.off() : []),
  changed: () => { djWin.state(dj.view()); stage.bar(); },
});
const djWin = SSDjUI.create({ send: (m) => dj.handle(m), level: (s) => engine.levelOf(s), colours: STEM_COLOR, needKey: () => !pref('geminiKey', ''), setKey: (k) => setPref('geminiKey', k), changed: () => { if (window.railSync) railSync(); } });
document.body.appendChild(djWin.el);
setInterval(() => { if (djWin.isOpen || dj.set) djLearn(); djLook(); }, 5000);

/* ---------------- the slots, the timeline and the sources (js/session.js, sources.js, sessionui.js; on the rig the bridge runs the first two) ---------------- */

// What was found of a song (djmash.js look), and the waveforms the screen asks for. A phone has no memory for a second
// song: there the slots take inputs, links and instruments only.
const deckInfo = new Map(), deckWaves = new Map(), deckStems = new Map(), deckLooks = new Map();      // the third: how loud each of its stems is along it; the last: being looked at
let deckWork = 0, deckIds = 0;
const deckKeep = (map, k, v, most) => { map.delete(k); map.set(k, v); if (map.size > most) map.delete(map.keys().next().value); return v; };
// It takes seconds to find, so it is kept for the next time: { info, wave, stems } by djId.
const looks = (() => {
  const MOST = 300, key = (id) => '1|' + id, db = isPhone ? null : new Promise((ok) => { try { const r = indexedDB.open('spatialstage-looks', 1); r.onupgradeneeded = () => r.result.createObjectStore('songs'); r.onsuccess = () => ok(r.result); r.onerror = r.onblocked = () => ok(null); } catch (e) { ok(null); } });
  const on = async (mode, f) => { const d = await db; return d && new Promise((ok) => { try { const t = d.transaction('songs', mode), q = f(t.objectStore('songs')); t.oncomplete = () => ok((q && q.result) || null); t.onerror = t.onabort = () => ok(null); } catch (e) { ok(null); } }); };
  return { get: (id) => on('readonly', (s) => s.get(key(id))), put: (id, v) => { const ids = pref('lookIds', []).filter((x) => x !== id).concat(id), old = ids.splice(0, Math.max(0, ids.length - MOST)); setPref('lookIds', ids); return on('readwrite', (s) => { for (const x of old) s.delete(key(x)); s.put(v, key(id)); }); } };
})();
function deckKnown(name, { info, wave, stems }) { info = deckKeep(deckInfo, name, info, 300); info.wave = name + '#' + ++deckIds; deckKeep(deckWaves, info.wave, wave, 12); deckKeep(deckStems, name, stems, 300); return info; }
// What was found of it some other time. If its beat was only followed then, it is looked at once more (djmash.js stale).
const deckWas = new Map();
async function deckRecall(name) { const s = songs.find((x) => x.name === name), had = s && !deckInfo.has(name) && await looks.get(djId(s)); if (had && had.info && SSDJMash.stale(had.info.facts)) { deckWas.set(name, had.info.beat); return deckInfo.get(name) || null; } if (had && had.info && had.wave && had.stems && !deckInfo.has(name)) deckKnown(name, had); return deckInfo.get(name) || null; }
// A song's info; with stems: also those of it, as { rate, frames, st }.
// A piece of the DJ's mix is no song of the list: it goes by a name of its own, and is what the player holds.
const mixIds = new WeakMap(); let mixCount = 0;
const mixId = (song) => { if (!mixIds.has(song)) mixIds.set(song, 'mix piece ' + ++mixCount); return mixIds.get(song); };
const isMix = () => !!engine.song && !songs.some((s) => s.name === engine.song.name);
// Songs that are not split: those of a folder of this PC, and those of the list that still play as one sound.
const plainSong = (name) => { const s = songs.find((x) => x.name === name); return s && canSplit(s) ? s : null; };
const music = SSMusic.create({ fileOf: (name) => (plainSong(name) || {}).file || null, changed: () => { if (!sesWin) return; sesWin.musicChanged(); if (sepOpen && sep.source === 'file') sepPicker.load(); if (sepFile.state === 'error' && sepFile.file && music.find(sepFile.file.name)) sepFile.again(); }, sound: (k, run, at, x) => { const l = liveSounds.get(run); if (l) engine.addPart(l, at, x); }, heard: (name, w) => { deckKeep(rawHeard, name, w, 40); rawNews['raw|' + name] = (rawNews['raw|' + name] || 0) + 1; session.host.changed(); } });
const rawHeard = new Map(), rawNews = {};      // of songs that are not split, as far as they were separated for a slot: how loud their stems are; and how often more became known

const liveSounds = new Map();      // run -> a sound that is still being made
async function deckLook(name, stems, strict) {
  while (deckLooks.has(name)) await deckLooks.get(name); let done; deckLooks.set(name, new Promise((r) => { done = r; }));
  try { return await deckLookAt(name, stems, strict); } finally { deckLooks.delete(name); done(); }
}
async function deckLookAt(name, stems, strict) {
  const piece = isMix() && mixId(engine.song) === name, song = piece ? { name } : songs.find((s) => s.name === name); if (!song) throw new Error('it is not in the list');
  let info = deckInfo.get(name) || (piece ? null : await deckRecall(name)); if (info && !stems) return { info };
  if (info && stems) stems = SSDJMash.audible(info.facts, stems, strict);
  const d = engine.song && (piece || engine.song.name === name) && engine.song.base === undefined && Object.keys(engine.song.buffers).length ? { sampleRate: Object.values(engine.song.buffers)[0].sampleRate, stems: Object.fromEntries(Object.entries(engine.song.buffers).map(([s, b]) => [s, [b.getChannelData(0).slice(), b.getChannelData(1).slice()]])) } : await djDecode(song);
  const src = SSDJWeb.source(d); let want = SSDJMix.STEMS.map((s) => !stems || stems.includes(s));
  // Whole buffers of their own, so they can be handed to the worker and back.
  let st = src.st.map((s, i) => { if (!s || (info && !want[i])) return null; const own = (a) => (a.byteLength === a.buffer.byteLength ? a : a.slice()), L = own(s.L); let R = own(s.R); if (R.buffer === L.buffer) R = R.slice(); return [L, R]; });
  if (!info) {
    const r = await SSDJWeb.work({ op: 'look', keep: !!stems, src: { st, rate: src.rate, frames: src.frames } }, st.filter(Boolean).flat().map((a) => a.buffer));
    if (deckWas.has(name)) { SSDJMash.renewed(r.info, deckWas.get(name)); deckWas.delete(name); } if (!piece && !d.fallback) looks.put(djId(song), { info: r.info, wave: r.wave, stems: r.stems }); info = deckKnown(name, r); st = r.st;
    if (stems) { stems = SSDJMash.audible(info.facts, stems, strict); want = SSDJMix.STEMS.map((s) => stems.includes(s)); }
    if (!piece && !d.fallback && (!djFacts[djId(song)] || SSDJMash.stale(djFacts[djId(song)]))) { djFacts[djId(song)] = info.facts; setPref('djFacts', djFacts); }
  }
  return { info, stems, src: stems && { rate: src.rate, frames: src.frames, st: st.map((s, i) => (want[i] ? s : null)) } };
}
const liveNow = () => ({ id: isMix() ? mixId(engine.song) : engine.song ? engine.song.name : null, position: engine.song ? engine.position() : 0, playing: engine.playing, rate: engine.rate, t: Date.now() / 1000 });
setInterval(() => { if (music.active()) music.live('now', liveNow()); }, 200);
/* ---- "own": a song that is not split and plays itself is separated while it plays (the rig: bridge/server.js "own") ----
 * All of it is on `other`; decklive.js makes its four stems of it, piece by piece ahead of where it plays, and the player puts them in its place (engine.js
 * newOwn). It begins when its first seconds are there; what played before goes on meanwhile. The switch "Live sep" (session.js split) turns it off: then all
 * of it is on Other again. What is there is kept as long as the song is the one that plays. */
const OWN_FIRST_S = 3, OWN_MOST_MS = 12000, OWN_AGAIN_MS = 10000, OWN_NEWS_MS = 2500, OWN_LONG_S = 380;
const owns = new Map();                     // song of the list -> { own: engine.js newOwn, run, have: [[from, to]] in samples, from, no: why not, at: when that was, wave }
let ownNews = 0, ownSaid = '', ownSoon = null, ownWait = null;      // ownWait: the song that is being opened, { song, ok, at }
const ownCan = (song) => !!song && !isPhone && canSplit(song) && !!session && session.split;
// The song that plays, if it is one of those.
const ownNow = () => { const s = engine.song, song = s && [loadedSong, loading && loading.was.song].find((x) => x && x.name === s.name); return song && !isPhone && canSplit(song) && Object.keys(s.buffers).join() === 'other' ? song : null; };
const ownHas = (o, from, secs) => { const a = from * o.own.rate, b = Math.min(a + secs * o.own.rate, (o.secs || Infinity) * o.own.rate - 4096); return !!o.done || o.have.some(([x, y]) => x <= a + 4096 && y >= b); };
function ownRun(song, from) {
  const o = owns.get(song) || { own: engine.newOwn(), have: [], wave: null }; owns.set(song, o); Object.assign(o, { no: '', at: 0, from }); const long = (song.duration || 0) > OWN_LONG_S;
  o.run = music.own(song.file, { id: song.name, have: o.have, from, over: 1024, ahead: long ? 60 : 0 }, {
    part: (at, x, start, end) => { const left = engine.addOwn(o.own, at, x, start, end); ownLay(o, at, x); if (left) { o.have = left; o.done = false; music.live('owned', o.run, left); } ownGive(song); },
    told: (m) => { if (owns.get(song) !== o) return; if (m.have) o.have = m.have; if (m.done) { o.done = true; music.unown(o.run); o.run = 0; engine.ownDone(o.own); ownNews++; } if (m.no !== undefined) { o.run = 0; o.no = m.no; o.at = Date.now(); } ownStep(); },
  }); music.live('now', liveNow()); return o;
}
// The player gets what there is of the song that plays, from the first piece on.
function ownGive(song) { const o = owns.get(song); if (!o || !engine.song || engine.song.own === o.own || !o.have.length && !o.own.parts.length || ownNow() !== song || !session.split) return; o.secs = engine.song.duration; o.own.on = true; engine.setOwn(o.own); refreshCards(); requestRadar(); session.host.changed(); }
// Its first seconds, before it begins: a promise; soon: it is only to be ready later. It does not wait for ever.
function ownFirst(song, from, soon) {
  if (ownWait && !soon) { ownWait.ok(); ownWait = null; } if (!ownCan(song)) return null; let o = owns.get(song); if (!o || (!o.run && !o.done)) o = ownRun(song, from); if (soon || ownHas(o, from, OWN_FIRST_S)) return null;
  return new Promise((ok) => { ownWait = { song, ok, from, at: Date.now() }; ownStep(); });
}
function ownStep() {
  if (!session) return; const t = Date.now(), now = ownNow(), w = ownWait;
  if (w) { const o = owns.get(w.song); if (!o || o.no || !session.split || ownHas(o, w.from, OWN_FIRST_S) || t - w.at > OWN_MOST_MS) { ownWait = null; w.ok(); } }
  for (const [song, o] of [...owns]) {
    const used = song === now || (loading && loading.song === song) || (nextUp && nextUp.song === song); if (!used) { if (o.run) music.unown(o.run); owns.delete(song); continue; }
    if (!session.split && o.run) { music.unown(o.run); o.run = 0; } if (o.own.on !== session.split && engine.song && engine.song.own === o.own) { engine.ownOn(o.own, session.split); refreshCards(); requestRadar(); }
  }
  if (now && session.split) { const o = owns.get(now); if (!o || (!o.run && !o.done && (!o.no || t - o.at > OWN_AGAIN_MS))) ownRun(now, null); else if (o) ownGive(now); }
  const said = JSON.stringify(ownSay()); if (said !== ownSaid) { ownSaid = said; session.host.changed(); }
}
setInterval(ownStep, 200);
// For the screen: what it waits for, or why there are no stems.
function ownSay() {
  const song = ownWait ? ownWait.song : ownNow(); if (!session.split || !song) return { say: '', error: '' }; const o = owns.get(song);
  if (o && o.no) return { say: '', error: music.lack ? music.lack + ' All of this song is on Other.' : `This song cannot be separated: ${o.no}` };
  return { busy: !!ownWait || !o || !ownHas(o, engine.position(), engine.playing ? 0.2 : 1), say: ownWait ? `Separating ${song.name}: it starts in a moment.` : '', error: '' };
}
// How loud its stems are, as far as they are there (30 a second, js/djmash.js peaks).
function ownLay(o, at, x) {
  const step = o.own.rate / SSSession.PEAK_RATE, n = x.other[0].length, end = Math.ceil((at + n) / step) + 1, w = o.wave || (o.wave = {});
  for (const s of SEP_STEMS) { const had = w[s]; if (!had || had.length < end) { w[s] = new Uint8Array(Math.max(end + 1800, had ? 2 * had.length : 0)); if (had) w[s].set(had); } SSSession.peaks(w[s], at, x[s][0], x[s][1], n, step); }
  if (!ownSoon) ownSoon = setTimeout(() => { ownSoon = null; ownNews++; session.host.changed(); }, OWN_NEWS_MS);
}
// all: how loud all of the song is, which is on Other where it is not separated.
function ownWave(o, all) {
  const step = o.own.rate / SSSession.PEAK_RATE, n = all.length, out = {}; for (const s of SEP_STEMS) { out[s] = new Uint8Array(n); if (o.wave) out[s].set(o.wave[s].subarray(0, n)); }
  const rest = out.other, had = rest.slice(); rest.set(all); if (o.wave) for (const [a, b] of o.have) { const i = Math.ceil(a / step), j = o.done ? n : Math.floor(b / step); if (j > i) rest.set(had.subarray(i, j), i); } return out;
}
const deckBusy = async (f) => { deckWork++; try { return await f(); } finally { deckWork--; } };
// k: a take of the session, or 2, what the separator hears. Its sound is needed, or (null) not any more.
const liveKeep = (k, sound) => { music.live('keep', k, sound ? sound.run || 0 : null); for (const [n, s] of [...liveSounds]) if (s.k === k && s !== sound && (!sound || !music.waits(n))) liveSounds.delete(n); };
// An unsplit song along the song `base`, made as it is heard. What it gives: the sound, and what decklive.js said of it.
async function deckLiveStart(k, base, o, on, begun) {
  await engine.ensure(); const B = (await deckLook(base)).info, sound = { k, rate: B.rate, length: B.frames, duration: B.frames / B.rate, parts: [] }; music.live('now', liveNow());
  const made = music.start(k, Object.assign({ base: { beat: B.beat, key: B.key, rms: B.rms, rate: B.rate, frames: B.frames }, baseId: base }, o), Object.assign({ run: (n) => { sound.run = n; liveSounds.set(n, sound); }, there: (from) => { sound.since = from === null ? Infinity : from; } }, on));
  if (begun) begun(() => liveKeep(k, null)); return { r: await made, sound };
}
// What Live separate hears can be a song of the music folder (js/layers.js; the rig's sepFile).
const sepFile = new SSLayers.FileSource({
  now: liveNow,
  wanted: () => sep.on && !!sepRunning && sepRunning.source === 'file',
  match: async (file, id, place, say) => { const { r, sound } = await deckLiveStart(2, id, { name: file.name, stems: SEP_STEMS, everywhere: true, move: place ? place.move : undefined, tune: place ? place.tune : undefined }, { say }); const B = (await deckLook(id)).info.beat; return { move: r.move, shift: r.shift, sound, there: (t) => { const b = SSDJMash.barOf(B, t); return b >= r.first && b < Math.min(r.last, r.cells.length); } }; },
  arm: (sound, over) => { liveKeep(2, sound); if (engine.sep && !(over && engine.layers['@sep'] && engine.layers['@sep'].song !== engine.song)) engine.setLayer('@sep', sound); },
  alone: async (file) => {
    if (!file) return engine.sepAlone(null);
    const x = await music.read(file.name); if (engine.playing || sepFile.file !== file || !sepFile.host.wanted()) return;
    const b = engine.ctx.createBuffer(2, x[0].length, 44100); x.forEach((a, c) => b.copyToChannel(a, c)); engine.sepAlone(b);
  },
  changed: () => { refreshSepPanel(); layers.tick(); stage.bar(); },
});
setInterval(() => sepFile.tick(), 200);
const canPlace = (sound, over, name) => !over || (engine.layers[name] && engine.layers[name].song === engine.song);      // over: its song goes, and it fades away together with that
sources = new SSSources.Sources({
  inputs: INPUT_STEMS, shown: (j) => !!inputAdded[j], playing: () => engine.playing, route: (j, stem) => engine.routeInput(j, stem),
  link: (j) => { const o = onlineSettings[j], r = onlineRun[j]; return { url: o.url, title: o.title, ready: engine.hasOnline(j), state: r.state === 'decoding' ? 'converting' : r.state, progress: r.progress, error: r.error ? r.error[0].toUpperCase() + r.error.slice(1) : '', playing: engine.onlinePlaying(j) }; },
  fetch: (j, url) => { const r = onlineRun[j]; if (r.state === 'fetching' || r.state === 'decoding') cancelOnline(j); engine.clearOnline(j); fetchOnline(j, url); },
  playLink: (j, on) => { if (on || engine.onlinePlaying(j)) engine.playOnline(j, on); onlineRefresh(); }, linkGain: (j, g) => { onlineSettings[j].gain = g; if (engine.ctx) engine.setOnlineGain(j, g); saveOnline(); },
  inst: (j) => instruments.status().stems[j].inst, setInst: (j, id) => { instruments.handle({ stem: j, param: 'inst', value: id }, 'slot'); synthSoon(); }, instOn: (j) => instruments.shownChanged(j), instGain: (j, g) => { instruments.handle({ stem: j, param: 'level', value: g }, 'slot'); synthSoon(); },
  dev: (s) => { const l = liveSettings[s]; return { device: l.pair ? devId(l.deviceId) : '', chan: l.pair, off: !!l.off, error: '' }; },
  setDev: async (s, o) => {
    const l = liveSettings[s], was = l.pair + '|' + l.deviceId; if (o.off !== undefined) l.off = o.off; if (o.gain !== undefined) l.gain = o.gain;
    if (o.device === '') l.pair = 0; else if (o.device !== undefined) { l.deviceId = o.device === 'default' ? '' : o.device; l.label = devLabel(l.deviceId); l.pair = o.chan || l.pair || 1; } else if (o.chan) l.pair = o.chan;
    saveLive(); refreshExtPanel(); if (l.pair + '|' + l.deviceId === was) return void engine.setLiveGain(s, l.off ? 0 : l.gain);
    if (!(await applyLive(s))) session.ended(s, 'dev'); else if (o.device) listDevices();
  },
  sep: () => ({ on: sep.on || sepBusy, source: sep.source, file: sep.file, device: sep.source === 'device' ? devId(sep.deviceId) : '', state: sepBusy && !sep.on ? 'starting' : layers.host.sep(), hears: layers.host.hears(), error: sepFile.error || '', say: sep.source === 'file' ? sepFile.say : '', failed: sepFail }),
  setSep: (m) => {
    if (m.on === false) return void sepTurn(false); const patch = { source: m.source }; if (m.file) patch.file = m.file; if (m.device) { patch.deviceId = m.device === 'default' ? '' : m.device; patch.label = devLabel(patch.deviceId); }
    if (sep.on) sepChange(patch); else { Object.assign(sep, patch); saveSep(); sepTurn(true); }
  },
  sepGain: (s, g) => layers.volume(s, g), changed: () => { session.host.changed(); refreshCards(); },
  needs: () => music.active(), rested: () => { session._say('Live separate was turned off, as no stem played it. Start one of its slots and it comes back.', 15000); session.host.changed(); },
});
setInterval(() => sources.tick(), 200);
let sesSoon = 0, sesLib = '';
// A stem of another song is made once, for any place in this one (djmash.js layer, whole), and the player is only told where it lies: which songs,
// stems, key and tempo -> { sound, zero, sounds, ... }, the one used last at the end.
const deckMade = new Map(), MADE_KEEP = 3;
async function sessionRender({ base, from, stems, move, beats, tune, speed = 1, ms = 0, after, old }) {
  const B = (await deckLook(base)).info, { was, beat } = old && Number.isFinite(move) ? (await deckLook(from)).info : {}; if (was) move = SSDJMash.again(B.beat, was, beat, move, after, speed);
  const key = (t) => [B.wave, from, stems.join('+'), stems.join() === 'drums' ? 0 : t, speed].join('|'), known = Number.isFinite(move) && Number.isInteger(tune) ? key(tune) : null, wave = 'take#' + ++deckIds;
  let x = known && deckMade.get(known), parts = null; const quick = !!x;
  if (x) { deckKeep(deckMade, known, x, MADE_KEEP); parts = SSDJMash.placed(B, (await deckLook(from)).info, x.stems, { move, tune, speed }).parts; } else {
    const g = await deckLook(from, stems), r = await SSDJWeb.work({ op: 'layer', src: g.src, info: g.info, base: B, stems: g.stems, move, beats, tune, speed, ms, from: after, soon: move === undefined }, g.src.st.filter(Boolean).flat().map((a) => a.buffer));
    const sound = engine.ctx.createBuffer(2, r.audio[0].length, B.rate); r.audio.forEach((a, c) => sound.copyToChannel(a, c)); move = r.move; parts = r.parts;
    x = { sound, wave: r.wave, whole: r.whole, zero: r.zero, sounds: r.sounds, f: r.f, P: r.P, edge: r.edge, at: r.at, shift: r.shift, change: r.change, loose: r.loose, stems: g.stems }; if (x.whole) deckKeep(deckMade, key(x.shift), x, MADE_KEEP);
  }
  const by = x.whole ? SSDJMash.later(B.beat, x.zero, move, ms) : 0; deckKeep(deckWaves, wave, x.whole ? SSDJMash.waveAt(x.wave, by, B.frames / B.rate) : x.wave, 30);
  return { ...SSDJMash.span(B.n, x.sounds, x.f * speed, move), move, shift: x.shift, change: x.change, loose: x.loose, stems: x.stems, parts, a: x.sounds.a, z: x.sounds.z, f: x.f, P: x.P, edge: x.edge, at: x.at, was: !!was, quick, wave, sound: x.whole ? { buffer: x.sound, shift: by } : x.sound };
}
session = new SSSession.Session({
  layers, ext: sources, voices: 8, settle: 60, spare: 2,
  stems: () => ALL_STEMS.filter((s, i) => i < 6 || (IS_INPUT.has(s) ? inputAdded[s] : songHasParts())).map((stem) => ({ stem, input: IS_INPUT.has(stem), part: IS_PART.has(stem) })),
  songs: async () => songs.map((s) => ({ name: s.name, title: s.name, duration: s.duration || null, unsplit: canSplit(s) })),
  now: () => ({ song: engine.song ? engine.song.name : null, id: engine.song ? (isMix() ? mixId(engine.song) : engine.song.name) : undefined, offset: 0, mix: isMix(), playing: engine.playing, position: engine.song ? engine.position() : 0, rate: engine.rate }),
  facts: (name) => djFactsOf(name), tempo: (name) => { const x = songs.find((q) => q.name === name); return (x && djKnown[djId(x)]) || null; },
  look: (name) => deckBusy(async () => { let { info } = await deckLook(name); if (!deckWaves.has(info.wave)) { deckInfo.delete(name); ({ info } = await deckLook(name)); } return { info, wave: info.wave }; }),
  raw: (name) => music.has(name) || !!plainSong(name),
  find: async (name) => { const s = music.find(name); if (!s) { const p = plainSong(name); return p && { name, title: name }; } const there = songs.find((x) => !canSplit(x) && x.name.toLowerCase() === s.title.toLowerCase()); return there ? { name: there.name, title: there.name } : s; },
  hint: (name, stems) => music.live('hint', name, stems),
  open: async (name) => {
    const s = music.find(name); if (!s) throw new Error('it is not in the music folder any more');
    const at = () => songs.findIndex((x) => x.name.toLowerCase() === s.title.toLowerCase()); if (at() < 0) await addFiles([await music.file(name)]);
    if (at() < 0) throw new Error('this file cannot be read'); if (loading ? loading.song !== songs[at()] : songs[at()] !== loadedSong || !engine.playing) loadSongIndex(at(), true);
  },
  // Only what was looked at so far: a song has to be read whole for this. What is recommended is, one after the other (deckAhead).
  compare: async (base, names, stems) => { const b = (await deckLook(base)).info, guests = []; for (const name of names) { const info = await deckRecall(name); if (info) guests.push({ name, info }); } return SSDJWeb.work({ op: 'rank', stems, base: b, guests }, []); },
  render: (o) => deckBusy(() => sessionRender(o)),
  live: async ({ base, from, stems, move, beats, tune, speed, ms, after, old }, say, begun) => {
    const k = 'take' + ++deckIds, { r, sound } = await deckLiveStart(k, base, { name: from, stems, move, beats, tune, speed, ms, after, old, everywhere: true }, { say }, begun);
    liveKeep(k, sound); return { move: r.move, shift: r.shift, change: r.change, loose: r.loose, stems: r.stems, faint: r.faint, first: r.first, last: r.last, on: r.on, a: r.a, z: r.z, f: r.f, P: r.P, edge: r.edge, at: r.at, was: r.was, sound };
  },
  own: () => (isPhone ? null : Object.assign(ownSay(), { news: ownNews })),
  stemsOf: (name) => (music.has(name) || plainSong(name) ? 'raw|' + name : deckStems.has(name) ? 'stems|' + name : null), fresh: () => rawNews,
  arm: (v, sound, stem, over) => { if (canPlace(sound, over, 'v' + v)) engine.setLayer('v' + v, sound, undefined, stem); },
  level: (v, gain, ms) => engine.setLayerGain('v' + v, gain, ms),
  drop: (take) => { deckWaves.delete(take.wave); if (take.sound && take.sound.k) liveKeep(take.sound.k, null); },
  show: (stem) => { if (IS_INPUT.has(stem)) addInputStem(stem); },
  lacks: () => (isPhone ? 'On a phone the slots take inputs, links and instruments. Stems of other songs need more memory than it has.' : ''),
  busy: () => !!loading || (sep.on && !engine.playing) || dj.adding || !!(dj.set && dj.set.phase === 'prepare'),
  play: (name) => { const i = songs.findIndex((s) => s.name === name); if (i >= 0) loadSongIndex(i, true); },
  set: () => (dj.set && dj.set.songs.length ? { play: dj.set.songs.map((s) => s.plain || s.title), mashups: dj.set.songs.flatMap((s) => (s.guests || []).map((g) => ({ on: s.plain || s.title, from: g.song.title, stems: g.stems }))) } : null),
  playSet: (x) => dj.handle({ play: x.play, mashups: x.mashups }), switched: () => dj.think(),
  // The first time also the remixes of the Decks, which were here before.
  read: () => pref('session', null) || { remixes: (pref('decks', {}).remixes || []).map((r) => (r.kind === 'set' ? r : Object.assign({}, r, { kind: 'decks' }))) }, write: (x) => setPref('session', x),
  changed: () => { clearTimeout(sesSoon); sesSoon = setTimeout(showSession, 30); },
});
function showSession() {
  const had = ALL_STEMS.map(playsOwn).join(); sesView = session.view(); sesWin.state(sesView); const at = sesView.lib + '|' + (sesView.song ? sesView.song.name : ''); if (at !== sesLib) { sesLib = at; stage.facts(); }
  if (ALL_STEMS.map(playsOwn).join() !== had) { refreshCards(); requestRadar(); } else stage.cards();
}
const stemWavesOf = new WeakMap();      // song -> how loud each of its stems is
sesWin = SSSessionUI.create({
  send: (m) => session.handle(m).catch((e) => toast(e.message, 4000)), panel: $('stemCol'), grid: stemGrid, card: (s) => (cards[s] ? cards[s].card : null), title: stemTitle, colour: (s) => STEM_COLOR[s],
  muted: (s) => mutedStems.has(s), setMuted: (s, on) => setMuted(s, on, true), add: addStemBtn, level: (s) => engine.levelOf(s), icon: (s) => ICONS[s],
  library: () => session.library(), wave: async (id) => { const w = deckWaves.get(id); if (!w) throw new Error('gone'); return w; },
  stemWaves: async (id) => {
    if (String(id).startsWith('raw|')) { const w = rawHeard.get(id.slice(4)); if (!w) throw new Error('not yet'); return Object.assign({}, w); }
    if (String(id).startsWith('stems|')) { const w = deckStems.get(id.slice(6)); if (!w) throw new Error('gone'); return w; }
    const song = engine.song; if (!song) throw new Error('no song'); const o = song.own && song.own.on && [...owns.values()].find((x) => x.own === song.own), mine = (w) => (o && w.other ? ownWave(o, w.other) : w); if (stemWavesOf.has(song)) return mine(stemWavesOf.get(song)); const out = {};
    for (const s in song.buffers) { const b = song.buffers[s], step = b.sampleRate / SSSession.PEAK_RATE, zero = Math.round((song.base || 0) * SSSession.PEAK_RATE), w = out[s] = new Uint8Array(Math.ceil(b.length / step) + zero + 1); SSSession.peaks(w.subarray(zero), 0, b.getChannelData(0), b.getChannelData(b.numberOfChannels > 1 ? 1 : 0), b.length, step); await new Promise((r) => setTimeout(r, 0)); }
    stemWavesOf.set(song, out); return mine(out);
  },
  songs: () => songs.map((s) => ({ name: s.name, title: s.name, duration: s.duration || null, unsplit: canSplit(s) })),
  now: () => ({ name: engine.song ? engine.song.name : null, title: currentSongName() || '', playing: engine.playing, position: engine.song ? engine.position() : 0, duration: engine.song ? engine.song.duration : 0 }),
  seek: (t) => engine.seek(t), load: (name) => { const i = songs.findIndex((s) => s.name === name); if (i >= 0) loadSongIndex(i, true); },
  instruments: SSSynth.INSTRUMENTS,
  devices: () => [{ value: 'default', label: 'Default input' }, ...(isPhone ? [] : [engine.tabAudioId, engine.systemAudioId].map((id) => ({ value: id, label: devLabel(id) }))), ...deviceList.map((d) => ({ value: d.deviceId, label: d.label || 'Sound input' }))],
  // Their names are only told once an input has been allowed.
  askDevices: async () => { try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch (e) { toast('The browser may not use a sound input.', 3000); } listDevices(); },
  live: () => (isPhone ? [] : [
    { title: 'A browser tab', sub: 'you pick it when it is dropped', src: { kind: 'live', source: 'tab', title: 'A browser tab' } },
    ...(sep.source === 'file' && sep.file ? [{ title: sep.file.title, sub: 'the song file of Live separate', src: { kind: 'live', source: 'file', file: sep.file, title: sep.file.title } }] : []),
    ...[engine.systemAudioId, 'default', ...deviceList.map((d) => d.deviceId)].map((id) => ({ title: devLabel(id === 'default' ? '' : id), sub: id === engine.systemAudioId ? 'everything it plays, split live' : 'sound input, split live', src: { kind: 'live', source: 'device', device: id, title: devLabel(id === 'default' ? '' : id) } })),
  ]),
  settings: (s, x) => { if (x.kind === 'live') { if (!sepOpen) toggleSepPanel(); } else if (x.kind === 'inst') { if (!(synthOpen() && synthUi.stem === (x.via || s))) openSynthPanel(x.via || s); } else { const at = x.via || s; if (activeExtStem !== at) openExtPanel(at); } },
  showSources: () => { if (window.railShow) railShow('srcCol'); },
  music: { list: async (q) => music.list(q), pick: music.pick, again: music.again, remove: async (f) => music.remove(f) },
});
$('app').appendChild(sesWin.el); showSession();
// Where in this song the recommended ones go best is only known once they were looked at bar by bar: one at a time, when nothing else is to be done.
const deckBad = new Set(); let deckAt = false;
async function deckAhead() {
  if (isPhone || deckAt || djLooking || !engine.ctx || (document.hidden && !engine.playing) || deckWork || dj.adding || (dj.set && dj.set.phase === 'prepare') || loading || sep.on) return;
  const name = session.wants().find((n) => !deckInfo.has(n) && !deckBad.has(n)); if (!name) return;
  deckAt = true; try { await deckBusy(() => deckLook(name)); session.learned(true); } catch (e) { deckBad.add(name); } finally { deckAt = false; }
}
setInterval(deckAhead, 3000);
// What was on before: instruments and links of the added stems (inputs when they are opened, restoreLiveInputs).
for (const j of INPUT_STEMS) if (inputAdded[j]) { const st = instruments.status().stems[j]; if (st.inst > 0) session.adopt(j, { kind: 'inst', inst: st.inst, title: SSSynth.INSTRUMENTS[st.inst].name, gain: st.level / 0.8 }, true); if (onlineSettings[j].url) session.adopt(j, { kind: 'link', url: onlineSettings[j].url, title: onlineSettings[j].title || onlineSettings[j].url, gain: onlineSettings[j].gain }, false); }

/* ---------------- keyboard ---------------- */

// Space plays/pauses from anywhere that does not already use the key
// (buttons, fields and the dial/fader sliders keep their own meaning).
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || !startOverlay.hidden) return;
  if (e.target.closest && e.target.closest('input, textarea, select, button, [role="slider"], [role="button"]')) return;
  if (e.code === 'Space' || e.key === ' ') { e.preventDefault(); playPauseBtn.click(); }
});

/* ---------------- lists instead of long rows of buttons (stageui.js) ---------------- */

for (const [id, label] of [['fftSrcRow', 'Listens to'], ['fftModeRow', 'Follows'], ['beatPatternRow', 'Steps'], ['evAimRow', 'Where to'], ['fxStemRow', 'On stem'], ['fxTypeRow', 'Effect'], ['mvBandRow', 'Band that moves'], ['modelRow', 'Model']]) SSStage.asList(document.getElementById(id), label);
SSStage.tidy(document);

/* ---------------- init ---------------- */

buildCards();
applyPreset(0);
updateStemLabel(); refreshCards(); drawRadar(); renderSongs(); refreshTransportButtons(); showOutput();
// Reconnect to the stem splitter only where it has been used before: on a
// first visit the browser would otherwise ask about "local network access"
// before the user knows there is a helper at all.
refreshHelperUi(); refreshLed();
if (SSHelper.seen && !isPhone) checkHelper().then(() => { scheduleHelperPoll(); refreshLed(); });

/* ---------------- app shell: window rail ---------------- */
// One icon per window down the left edge: tap to show or hide it (a phone
// shows one at a time). Identical in the web app and the rig page - PARITY.md.
(function () {
  const ICON = {
    srcCol: '<path d="M4 5h10M4 10h10M4 15h6"/><path d="M17 9v10M13.5 15.5L17 19l3.5-3.5"/>',
    dj: '<path d="M4 5h16v11H10l-4 4v-4H4z"/><path d="M10 13V8.5l5-1v4.5"/><circle cx="8.9" cy="13" r="1.1"/><circle cx="13.9" cy="12" r="1.1"/>',
    perform: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><circle cx="16.8" cy="16.8" r="3.4"/>',
    stemCol: '<path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="9" r="2"/><circle cx="12" cy="15" r="2"/><circle cx="18" cy="8" r="2"/>',
    centerCol: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/>',
    songCol: '<path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="16" r="2"/>',
    sepCol: '<path d="M12 3v6l-6 4v8M12 9l6 4v8"/>',
    live: '<path d="M3 8.5v7l5-3.5z"/><path d="M11 12h10M11 12c4 0 4-7 10-7M11 12c4 0 4 7 10 7"/>',
    spatial: '<circle cx="12" cy="12" r="2.5"/><path d="M6.5 12a5.5 5.5 0 0 1 11 0M3 12a9 9 0 0 1 18 0"/>',
    effects: '<circle cx="12" cy="13" r="7"/><path d="M12 13l3.5-4M6 20l-1.5 1.5M18 20l1.5 1.5M12 3v2"/>',
    instruments: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 12v7M15 12v7M7.5 5v7h3V5M13.5 5v7h3V5"/>',
  };
  const LABEL = { perform: 'Perform', dj: 'DJ', stemCol: 'Stems', centerCol: 'Control', songCol: 'Songs', srcCol: 'Sources', sepCol: 'Split', live: 'Live separate', spatial: 'Motion control', effects: 'Effects', instruments: 'Synth' };
  const ids = ['stemCol', 'srcCol', 'songCol', 'centerCol', 'sepCol'].filter((id) => document.getElementById(id));
  const KEY = 'spatialstage.panels.2';
  const narrow = window.matchMedia('(max-width: 899px)');
  let shown = new Set(['stemCol', 'srcCol']);
  try { const v = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(v) && v.length) shown = new Set(v); } catch (e) {}
  let pick = 'centerCol';          // the one window a phone shows
  let full = null;                  // 'perform': that window has the whole place to itself
  let lastStem = null, lastFxStem = null;
  const rail = document.createElement('nav');
  rail.id = 'rail'; rail.setAttribute('aria-label', 'Windows');
  const btns = {};
  // A phone has no helper to separate with (the rig page has this everywhere: there the PC does it).
  for (const id of ['perform', 'dj', ...ids, ...(isPhone ? [] : ['live']), 'spatial', 'effects', 'instruments']) {
    const b = document.createElement('button');
    b.className = 'rail-btn'; b.type = 'button';
    if (id === 'live') b.id = 'sepBtn'; else if (id === 'perform') b.id = 'performBtn'; else if (id === 'dj') b.id = 'djBtn';
    b.title = id === 'srcCol' ? 'Sources: songs, live separated sound, instruments and inputs to drag onto a stem, and the saved remixes' : id === 'dj' ? 'DJ: ask in your own words, and it plays a set from your songs' : id === 'perform' ? 'Perform: the whole stage on one screen - scenes and effect pads in time with the beat' : id === 'live' ? 'Live separate: split a browser tab, a sound input or a link into Vocals, Drums, Bass and Other while it plays' : id === 'spatial' ? 'Motion control: what moves a stem' : id === 'effects' ? 'Effects: a reverb, echo, filter... per stem, driven by the knob of a stem' : id === 'instruments' ? 'Instruments: play a synthesiser along with the song, its sound turned by the motion of its stem' : 'Show or hide the ' + LABEL[id] + ' window';
    b.innerHTML = '<svg viewBox="0 0 24 24">' + ICON[id] + '</svg><span>' + LABEL[id] + '</span>';
    b.addEventListener('click', () => id === 'dj' ? djWin.toggle() : id === 'perform' ? toggleFull(id) : id === 'live' ? toggleSepPanel() : id === 'spatial' ? toggleSide() : id === 'effects' ? toggleFx() : id === 'instruments' ? openSynthPanel() : toggle(id));
    rail.appendChild(b); btns[id] = b;
  }
  function toggleFx() {
    if (activeFxStem) openFxPanel(activeFxStem);
    else openFxPanel(lastFxStem || ALL_STEMS.find(stemShown) || ALL_STEMS[0]);
  }
  document.body.appendChild(rail);
  for (const id of ids) {
    const el = document.getElementById(id);
    const h = document.createElement('button');
    h.className = 'pn-hide'; h.type = 'button'; h.innerHTML = '&minus;'; h.title = 'Collapse this window (bring it back from the rail)';
    h.addEventListener('click', () => toggle(id));
    el.appendChild(h);
  }
  function visible(id) { return !full && (narrow.matches ? id === pick : shown.has(id)); }
  function toggleFull(id) {
    full = full === id ? null : id;
    apply();
  }
  function toggle(id) {
    if (full) { full = null; if (narrow.matches) pick = id; else shown.add(id); }      // out of there, to that window
    else if (narrow.matches) pick = id;
    else if (shown.has(id)) shown.delete(id); else shown.add(id);
    try { localStorage.setItem(KEY, JSON.stringify([...shown])); } catch (e) {}
    apply();
  }
  function sideOpen() { return activeSpatialStem !== null; }
  function toggleSide() {
    if (sideOpen()) openSpatialPanel(activeSpatialStem);
    else openSpatialPanel(lastStem || ALL_STEMS[0]);
  }
  window.railShow = (id) => { if (full || !visible(id)) toggle(id); };
  function apply() {
    document.body.classList.toggle('nb-off', !!full);      // it has a bar of its own
    for (const id of ids) {
      document.getElementById(id).hidden = !visible(id);
      btns[id].classList.toggle('on', visible(id));
    }
    $('app').classList.toggle('performing', full === 'perform');
    btns.perform.classList.toggle('on', full === 'perform');
    if (full === 'perform') perform.open(); else perform.close();
    if (visible('stemCol') || visible('srcCol')) sesWin.refresh();
    railSync();
  }
  window.railSync = function () {
    if (activeSpatialStem) lastStem = activeSpatialStem;
    if (activeFxStem) lastFxStem = activeFxStem;
    btns.spatial.classList.toggle('on', sideOpen());
    btns.effects.classList.toggle('on', activeFxStem !== null);
    btns.instruments.classList.toggle('on', synthOpen());
    if (btns.live) btns.live.classList.toggle('on', sepOpen);
    btns.dj.classList.toggle('on', djWin.isOpen);
    btns.dj.classList.toggle('live', djWin.playing && !djWin.isOpen);
    btns.perform.classList.toggle('live', perform.busy);
    btns.perform.setAttribute('aria-label', 'Perform' + (perform.busy ? ': on' : ''));
  };
  narrow.addEventListener('change', apply);
  apply();
  SSUI.keepInView(document.getElementById('app'));
})();
