// The DJ's chat window, the same file on both pages (the rig loads it from /shared/djui.js). What the DJ does
// is in dj.js; here is only the window.
//
//   const win = SSDjUI.create({ send(msg), needKey(), setKey(key), changed() });   document.body.appendChild(win.el);
//   win.state(view)      dj.js's view()          win.toggle()   win.isOpen   win.playing
//
// needKey / setKey: only where the page itself keeps the Gemini key (the web app). On the rig the PC has it.
(function () {
  'use strict';
  const CSS = `
  .dj { position: fixed; right: 14px; bottom: 14px; width: 350px; height: min(540px, calc(100dvh - 28px)); z-index: 40; display: flex; flex-direction: column; overflow: hidden;
        background: #191919; color: #eee; border: 1px solid rgba(255,255,255,0.16); border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,0.6); text-align: left; }
  .dj[hidden], .dj [hidden] { display: none !important; }
  .dj button { font-family: inherit; cursor: pointer; }
  .dj :focus-visible { outline: 2px solid #0f8; outline-offset: 1px; }
  .dj-head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 14px; border-bottom: 1px solid rgba(255,255,255,0.1); }
  .dj-head b { flex: 1; font-size: 0.95rem; }
  .dj-small { height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: #ddd; font-size: 0.75rem; }
  .dj-set { padding: 10px 14px; border-bottom: 1px solid rgba(255,255,255,0.1); font-size: 0.78rem; }
  .dj-set ol { margin: 0 0 8px; padding: 0 0 0 20px; max-height: 108px; overflow-y: auto; color: #aaa; line-height: 1.45; }
  .dj-set li.done { color: #777; } .dj-set li.on { color: #0f8; font-weight: 700; }
  .dj-prep { margin: 0 0 6px; color: #fc9; }
  .dj-set div { display: flex; gap: 8px; }
  .dj-log { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 8px; font-size: 0.86rem; line-height: 1.4; }
  .dj-log p { margin: 0; padding: 8px 11px; border-radius: 12px; max-width: 86%; white-space: pre-wrap; overflow-wrap: anywhere; align-self: flex-start; background: rgba(255,255,255,0.08); }
  .dj-log p.by-you { align-self: flex-end; background: #14532d; }
  .dj-log p.by-note { align-self: center; background: none; color: #aaa; font-size: 0.76rem; text-align: center; padding: 2px 6px; }
  .dj-try { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
  .dj-try button { border: 1px solid rgba(0,255,136,0.4); background: none; color: #8fd; border-radius: 999px; padding: 7px 12px; font-size: 0.8rem; text-align: left; }
  .dj form { display: flex; gap: 8px; padding: 10px; border-top: 1px solid rgba(255,255,255,0.1); }
  .dj input { flex: 1; min-width: 0; height: 40px; padding: 0 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.2); background: #101010; color: #eee; font: inherit; font-size: 16px; }
  .dj form button { height: 40px; padding: 0 14px; border: 0; border-radius: 10px; background: #0f8; color: #111; font-weight: 800; }
  .dj form button:disabled { opacity: 0.4; cursor: default; }
  .dj-key { padding: 12px 14px; font-size: 0.8rem; line-height: 1.45; color: #ccc; border-top: 1px solid rgba(255,255,255,0.1); }
  .dj-key form { padding: 8px 0 0; border: 0; } .dj-key a { color: #8fd; }
  @media (max-width: 899px) { .dj { left: 52px; right: 0; top: 0; bottom: 0; width: auto; height: auto; border-radius: 0; border-width: 0 0 0 1px; } }`;
  const TRY = ['Play a progressive mix', 'Play 3 slow songs', 'What is playing?'];

  function make(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(cls, text, fn) { const b = make('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }

  class DjWindow {
    constructor(page) {
      this.page = page; this.view = { log: [], busy: false, set: null };
      const style = make('style'); style.textContent = CSS; document.head.appendChild(style);
      const el = this.el = make('section', 'dj'); el.id = 'djWin'; el.hidden = true; el.setAttribute('aria-label', 'DJ chat');
      const head = make('div', 'dj-head'); head.append(make('b', '', 'DJ'),
        button('dj-small', 'Clear chat', () => page.send({ clear: true })), button('dj-small', 'Close', () => this.toggle()));
      this.setEl = make('div', 'dj-set'); this.listEl = make('ol');
      const row = make('div'); row.append(button('dj-small', 'Next song', () => page.send({ skip: true })), button('dj-small', 'End the mix', () => page.send({ stop: true })));
      this.prepEl = make('p', 'dj-prep', 'Preparing the mix. It starts by itself in a moment.');
      this.skipBtn = row.firstChild; this.setEl.append(this.prepEl, this.listEl, row);
      this.logEl = make('div', 'dj-log'); this.logEl.setAttribute('aria-live', 'polite');
      this.keyEl = this._keyForm();
      this.form = make('form'); this.input = make('input'); this.input.placeholder = 'Ask the DJ'; this.input.maxLength = 1000; this.input.setAttribute('aria-label', 'Message to the DJ');
      this.sendBtn = make('button', '', 'Send'); this.sendBtn.type = 'submit';
      this.form.append(this.input, this.sendBtn);
      this.form.addEventListener('submit', (e) => { e.preventDefault(); this._say(this.input.value); });
      el.append(head, this.setEl, this.logEl, this.keyEl, this.form);
      // Typing here is not for the page's shortcuts (Space, the Perform pads, the synth keys).
      for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => { if (t === 'keydown' && e.key === 'Escape') this.toggle(); e.stopPropagation(); });
      this._draw();
    }
    get isOpen() { return !this.el.hidden; }
    get playing() { return !!this.view.set; }
    toggle() {
      this.el.hidden = !this.el.hidden;
      if (this.isOpen) { this._draw(); if (window.matchMedia('(hover: hover)').matches) this.input.focus(); }      // no keyboard popping up on a phone
      if (this.page.changed) this.page.changed();
    }
    state(view) { this.view = view; this._draw(); if (this.page.changed) this.page.changed(); }
    _say(text) {
      text = text.trim();
      if (!text || this.view.busy || this._needKey()) return;
      this.input.value = ''; this.page.send({ say: text });
    }
    _needKey() { return !!(this.page.needKey && this.page.needKey()); }
    _keyForm() {
      const box = make('div', 'dj-key'), a = make('a', '', 'aistudio.google.com/apikey');
      a.href = 'https://aistudio.google.com/apikey'; a.target = '_blank'; a.rel = 'noopener';
      box.append('The DJ uses Google Gemini and needs your own free API key, from ', a, '. The key stays in this browser. Your messages and song titles go to Google, your audio does not.');
      const f = make('form'), i = make('input'), b = make('button', '', 'Save'); b.type = 'submit'; i.type = 'password'; i.autocomplete = 'off'; i.placeholder = 'API key'; i.setAttribute('aria-label', 'Gemini API key');
      f.append(i, b); f.addEventListener('submit', (e) => { e.preventDefault(); if (i.value.trim()) { this.page.setKey(i.value.trim()); i.value = ''; this._draw(); this.input.focus(); } });
      box.append(f);
      return box;
    }
    _draw() {
      const v = this.view, need = this._needKey();
      this.keyEl.hidden = !need; this.form.hidden = need; this.sendBtn.disabled = !!v.busy;
      this.setEl.hidden = !v.set;
      if (v.set) {
        this.prepEl.hidden = !v.set.preparing; this.skipBtn.disabled = !!v.set.preparing;
        this.listEl.replaceChildren(...v.set.titles.map((t, i) => make('li', i < v.set.i ? 'done' : i === v.set.i ? 'on' : '', t)));
        if (this._at !== v.set.i) { this._at = v.set.i; const li = this.listEl.children[v.set.i]; if (li) this.listEl.scrollTop = li.offsetTop - this.listEl.offsetTop - 20; }
      }
      const rows = v.log.map((m) => make('p', 'by-' + m.who, m.text));
      if (v.busy) rows.push(make('p', 'by-note', 'The DJ is thinking...'));
      if (!v.log.length && !need) { const t = make('div', 'dj-try'); t.append(make('span', '', 'Tell the DJ what to play. For example:'), ...TRY.map((x) => button('', x, () => this._say(x)))); rows.push(t); }
      this.logEl.replaceChildren(...rows);
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }
  }
  window.SSDjUI = { create: (page) => new DjWindow(page) };
})();
