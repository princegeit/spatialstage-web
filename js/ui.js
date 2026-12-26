// Small rules the controls of both pages follow (the rig loads this from /shared/ui.js).
//
//   SSUI.beingTouched(el)   is someone on this control right now? Then whatever comes in must leave it alone.
//   SSUI.keepInView(app)    the radar and the transport stay on the screen while a longer window beside them scrolls.
//   SSUI.LIVE_MOVES         what Live separate's "Move with the music" sets for a stem that nothing moves yet.
//
// True while it is pressed and for a second after it last moved. Not document.activeElement: a slider keeps
// the focus after it was used, so it would never follow its value again, and on a touch screen the one being
// dragged often is not the active element at all. Only a text field or a list goes by the focus.
//
// keepInView: the page scrolls as a whole. A window that fits the screen sticks to the top; one that is taller
// scrolls until its lower edge is in view and sticks there. Only while all windows stand side by side: once they
// wrap (a narrow screen, one window on a phone) a stuck one would lie on top of the next row.
(function () {
  'use strict';
  const HOLD_MS = 1000;
  const last = new WeakMap();
  let pressed = null;
  const field = (el) => (el && el.matches && el.matches('input, select, textarea') ? el : null);
  const typed = (el) => el.tagName !== 'INPUT' || !/^(range|color|checkbox|radio)$/.test(el.type);
  const note = (el) => { if (el) last.set(el, performance.now()); };
  const on = (types, f) => types.forEach((t) => document.addEventListener(t, f, { capture: true, passive: true }));
  const release = () => { note(pressed); pressed = null; };
  on(['pointerdown', 'touchstart'], (e) => { pressed = field(e.target); note(pressed); });
  on(['input', 'keydown'], (e) => note(field(e.target)));
  on(['pointerup', 'pointercancel', 'touchend', 'touchcancel'], release);
  window.addEventListener('blur', release);

  const beingTouched = (el) => el === pressed || performance.now() - (last.has(el) ? last.get(el) : -Infinity) < HOLD_MS || (typed(el) && document.activeElement === el);

  // Something for each of the four that always shows, without any of them fighting for attention: the drums go round
  // the four corners, the bass changes sides now and then, the vocals sway and the rest circles slowly.
  // The names are the motion settings' (motion.js); beatSrc, the whole mix, is the page's to add.
  const LIVE_MOVES = {
    vocals: { presetMode: 1, presetRate: 0.05, blendWeights2: [0, 1] },
    drums: { fftMode: 6, beatFollow: 0, beatEvery: 2, beatSteps: 4, beatPattern: 0, blendWeights2: [1, 0] },
    bass: { fftMode: 6, beatFollow: 0, beatEvery: 4, beatSteps: 2, beatPattern: 0, blendWeights2: [1, 0] },
    other: { presetMode: 0, presetRate: 0.05, blendWeights2: [0, 1] },
  };

  const GAP = 10;      // the page's own margin
  function keepInView(app) {
    const windows = () => [...app.children].filter((el) => el.classList.contains('panel') && el.id !== 'sideCol' && !el.hidden);   // the menus lie over them
    const fit = () => {
      const nb = document.getElementById('nowBar'), bar = nb ? nb.offsetHeight : 0;      // what plays (stageui.js) lies above them
      app.style.setProperty('--bar', bar + 'px');
      app.classList.remove('stick');
      const els = windows().filter((el) => el.offsetParent !== null || getComputedStyle(el).position === 'fixed');
      for (const el of els) el.style.top = '';
      const row = els.length > 1 && els.every((el) => Math.abs(el.offsetTop - els[0].offsetTop) < 2);
      if (!row) return;
      for (const el of els) el.style.top = Math.min(GAP + bar, window.innerHeight - el.offsetHeight - GAP) + 'px';
      app.classList.add('stick');
    };
    let due = 0;
    const soon = () => { if (!due) due = requestAnimationFrame(() => { due = 0; fit(); }); };
    const sizes = new ResizeObserver(soon);
    for (const el of app.children) sizes.observe(el);
    if (document.getElementById('nowBar')) sizes.observe(document.getElementById('nowBar'));
    new MutationObserver((list) => { for (const m of list) for (const el of m.addedNodes) if (el.nodeType === 1) sizes.observe(el); soon(); }).observe(app, { childList: true });
    window.addEventListener('resize', soon);
    soon();
  }

  window.SSUI = { beingTouched, keepInView, LIVE_MOVES };
})();
