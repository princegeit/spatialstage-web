// The DJ's chat window, the same file on both pages (the rig loads it from /shared/djui.js). What the DJ does
// is in dj.js; here is only the window.
//
//   const win = SSDjUI.create({ send(msg), level(stem) 0..1, colours: { stem }, needKey(), setKey(key), changed() });   document.body.appendChild(win.el);
//   win.state(view)      dj.js's view()          win.toggle()   win.isOpen   win.playing
//
// needKey / setKey: only where the page itself keeps the Gemini key (the web app). On the rig the PC has it.
(function () {
  'use strict';
  const CSS = `
  .dj { position: fixed; right: 14px; bottom: 14px; width: 390px; height: min(720px, calc(100dvh - 28px)); z-index: 40; display: flex; flex-direction: column; overflow: hidden;
        background: #191919; color: #eee; border: 1px solid rgba(255,255,255,0.16); border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,0.6); text-align: left; }
  .dj[hidden], .dj [hidden] { display: none !important; }
  .dj button { font-family: inherit; cursor: pointer; }
  .dj :focus-visible { outline: 2px solid #0f8; outline-offset: 1px; }
  .dj-head { display: flex; align-items: center; gap: 8px; padding: 10px 10px 10px 14px; border-bottom: 1px solid rgba(255,255,255,0.1); }
  .dj-head b { flex: 1; font-size: 0.95rem; }
  .dj-small { height: 32px; padding: 0 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.06); color: #ddd; font-size: 0.75rem; }
  .dj-tabs { display: flex; border-bottom: 1px solid rgba(255,255,255,0.1); }
  .dj-tabs button { flex: 1; height: 38px; border: 0; border-bottom: 2px solid transparent; background: none; color: #aaa; font-size: 0.82rem; }
  .dj-tabs button[aria-selected=true] { color: #fff; border-bottom-color: #0f8; font-weight: 700; }
  .dj-mix { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px; font-size: 0.8rem; line-height: 1.4; }
  .dj-mix h3 { margin: 16px 0 6px; font-size: 0.8rem; color: #aaa; font-weight: 600; } .dj-mix h3:first-child { margin-top: 0; }
  .dj-mix p { margin: 0; color: #aaa; }
  .dj-now b { display: block; font-size: 0.95rem; color: #fff; overflow-wrap: anywhere; }
  .dj-stems { margin: 8px 0 0; padding: 0; list-style: none; }
  .dj-stems li { display: grid; grid-template-columns: 52px 44px 1fr; gap: 8px; align-items: center; min-height: 24px; }
  .dj-stems i { height: 6px; border-radius: 3px; background: rgba(255,255,255,0.09); overflow: hidden; } .dj-stems i u { display: block; height: 100%; transform-origin: 0 0; transform: scaleX(0); }
  .dj-stems span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ddd; }
  .dj-stems .none { color: #777 !important; } .dj-stems .guest { color: #fc9 !important; } .dj-stems .both { white-space: normal !important; }
  .dj-next { margin-top: 8px !important; color: #cdd !important; }
  .dj-tip { border: 1px solid rgba(255,255,255,0.14); border-radius: 10px; padding: 9px 11px; margin-bottom: 8px; background: rgba(255,255,255,0.04); }
  .dj-tip b { display: block; color: #fff; overflow-wrap: anywhere; } .dj-tip em { font-style: normal; color: #8fd; }
  .dj-tip div { display: flex; gap: 8px; margin-top: 8px; }
  .dj-yes { height: 34px; padding: 0 14px; border: 0; border-radius: 8px; background: #0f8; color: #111; font-weight: 700; font-size: 0.78rem; }
  .dj-tip .dj-small { height: 34px; }
  .dj-hint { position: fixed; right: 14px; bottom: 14px; width: 330px; max-width: calc(100vw - 28px); box-sizing: border-box; z-index: 39; margin: 0; background: #191919; color: #aaa; font-size: 0.8rem; line-height: 1.4; text-align: left; box-shadow: 0 8px 30px rgba(0,0,0,0.6); }
  .dj-hint[hidden] { display: none; } .dj-hint button { font-family: inherit; cursor: pointer; }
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
  @media (max-width: 899px) { .dj-hint { left: 60px; right: 8px; bottom: 8px; width: auto; } .dj { left: 52px; right: 0; top: 0; bottom: 0; width: auto; height: auto; border-radius: 0; border-width: 0 0 0 1px; } }`;
  const TRY = ['Play a progressive mix', 'Play 3 slow songs', 'What is playing?'];

  function make(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function button(cls, text, fn) { const b = make('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }

  class DjWindow {
    constructor(page) {
      this.page = page; this.view = { log: [], busy: false, set: null };
      const style = make('style'); style.textContent = CSS; document.head.appendChild(style);
      const el = this.el = make('section', 'dj'); el.id = 'djWin'; el.hidden = true; el.setAttribute('aria-label', 'DJ chat');
      const head = make('div', 'dj-head'); head.append(this.nameEl = make('b', '', 'DJ'),
        button('dj-small', 'Clear chat', () => page.send({ clear: true })), button('dj-small', 'Close', () => this.toggle()));
      this.setEl = make('div', 'dj-set'); this.listEl = make('ol');
      const row = make('div'); row.append(button('dj-small', 'Next song', () => page.send({ skip: true })), button('dj-small', 'End the mix', () => page.send({ stop: true })));
      this.prepEl = make('p', 'dj-prep', 'Preparing the mix. It starts by itself in a moment.');
      this.skipBtn = row.firstChild; this.setEl.append(this.prepEl, this.listEl, row);
      this.tabsEl = make('div', 'dj-tabs'); this.tabsEl.setAttribute('role', 'tablist');
      this.tabs = {}; for (const [id, text] of [['mix', 'Mix'], ['chat', 'Chat']]) { const b = this.tabs[id] = button('', text, () => { this.tab = id; this._draw(); }); b.setAttribute('role', 'tab'); this.tabsEl.append(b); }
      this.tab = 'chat';
      this.mixEl = make('div', 'dj-mix');
      this.nowEl = make('div', 'dj-now'); this.nextEl = make('p', 'dj-next'); this.addEl = make('p', 'dj-next'); this.tipsEl = make('div'); this.scanEl = make('p');
      this.moreBtn = button('dj-small', 'Other ideas', () => page.send({ more: true }));
      this.mixEl.append(make('h3', '', 'Playing now'), this.nowEl, this.nextEl, this.addEl, make('h3', '', 'What could come next'), this.tipsEl, this.moreBtn, this.scanEl);
      this.hintEl = make('div', 'dj-tip dj-hint'); this.hintEl.hidden = true; document.body.appendChild(this.hintEl);
      this.seen = {}; this.shut = null;
      setInterval(() => this._meters(), 100);
      this.logEl = make('div', 'dj-log'); this.logEl.setAttribute('aria-live', 'polite');
      this.keyEl = this._keyForm();
      this.form = make('form'); this.input = make('input'); this.input.placeholder = 'Ask the DJ'; this.input.maxLength = 1000; this.input.setAttribute('aria-label', 'Message to the DJ');
      this.sendBtn = make('button', '', 'Send'); this.sendBtn.type = 'submit';
      this.form.append(this.input, this.sendBtn);
      this.form.addEventListener('submit', (e) => { e.preventDefault(); this._say(this.input.value); });
      el.append(head, this.tabsEl, this.mixEl, this.setEl, this.logEl, this.keyEl, this.form);
      // Typing here is not for the page's shortcuts (Space, the Perform pads, the synth keys).
      for (const t of ['keydown', 'keyup', 'keypress']) el.addEventListener(t, (e) => { if (t === 'keydown' && e.key === 'Escape') this.toggle(); e.stopPropagation(); });
      this._draw();
    }
    get isOpen() { return !this.el.hidden; }
    get playing() { return !!this.view.set; }
    toggle() {
      this.el.hidden = !this.el.hidden;
      if (this.isOpen) { if (this.view.now) this.tab = 'mix'; this._draw(); if (window.matchMedia('(hover: hover)').matches) this.input.focus(); }      // no keyboard popping up on a phone
      if (this.page.changed) this.page.changed();
    }
    state(view) { if (view.set && !this.view.set) this.tab = 'mix'; this.view = view; this._draw(); if (this.page.changed) this.page.changed(); }
    _say(text) {
      text = text.trim();
      if (!text || this.view.busy || this._needKey()) return;
      this.input.value = ''; this.tab = 'chat'; this.page.send({ say: text });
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
    // Only what is different is drawn again: this comes once a second, and a button must not go from under a finger.
    _new(part, value) { const s = JSON.stringify(value); if (this.seen[part] === s) return false; this.seen[part] = s; return true; }
    _meters() {
      if (!this.isOpen || !this.bars || !this.page.level) return;
      for (const s in this.bars) this.bars[s].style.transform = 'scaleX(' + (this.view.now ? Math.max(0, Math.min(1, this.page.level(s) || 0)) : 0).toFixed(2) + ')';
    }
    _tip(t, row) {
      const e = make('div', 'dj-tip'); e.append(make('b', '', t.title), t.by === 'claude' ? make('em', '', "Claude's idea: ") : '', t.why);
      const r = make('div'); r.append(button('dj-yes', this.view.now ? 'Mix it in' : 'Play it', () => { this.page.send({ take: t.id }); }), ...row); e.append(r); return e;
    }
    _drawMix() {
      const v = this.view, n = v.now, clock = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (this._new('now', n && [n.title, n.bpm, n.key, n.mixing, n.stems])) {
        if (!n) { this.bars = null; this.nowEl.replaceChildren(make('p', '', 'Nothing from your songs is playing.')); }
        else {
          const ul = make('ul', 'dj-stems'), main = n.title.replace(/ \+ .*$/, ''); this.bars = {};
          for (const s of n.stems) {
            const li = make('li'), i = make('i'), u = make('u'), c = (this.page.colours || {})[s.stem] || '#0f8', name = make('span', '', s.stem[0].toUpperCase() + s.stem.slice(1)); name.style.color = c; u.style.background = c; i.append(u); this.bars[s.stem] = u;
            const both = n.mixing && s.from !== s.to, text = !n.mixing ? s.from || 'not in this song' : both ? (s.x < 0.03 ? s.from || 'nothing' : s.x > 0.97 ? s.to || 'nothing' : `${s.from || 'nothing'} to ${s.to || 'nothing'}, ${Math.round(s.x * 100)}%`) : s.from || 'not in these songs';
            const t = make('span', !s.from && !s.to ? 'none' : both ? 'both' : !n.mixing && !n.title.startsWith(s.from) ? 'guest' : '', text); t.title = text;
            li.append(name, i, t); ul.append(li);
          }
          this.nowEl.replaceChildren(make('b', '', n.title), make('p', '', [n.mixing ? 'Mixing two songs' : '', n.bpm ? n.bpm + ' BPM' : '', n.key || ''].filter(Boolean).join(', ')), ul);
        }
      }
      const x = n && n.next, adding = v.adding || [];
      this.nextEl.hidden = !x && !(n && n.left !== null);
      this.nextEl.textContent = x ? `Next: ${x.title}` + (x.in === null ? '' : n.mixing ? '' : `, in ${clock(Math.max(0, x.in))}`) + (x.beat === null ? '' : x.beat ? `, over ${x.bars} bars on the beat` : ', with a plain fade') : n && n.left !== null ? `Last song, ${clock(Math.max(0, n.left))} left` : '';
      if (n && n.room > 0 && !adding.length) this.nextEl.textContent += `. ${clock(n.room)} left to change what comes next`;
      this.addEl.hidden = !adding.length; this.addEl.textContent = adding.length ? 'Being mixed in: ' + adding.join(', ') : '';
      const tips = v.tips || [];
      if (this._new('tips', [tips, !!n])) this.tipsEl.replaceChildren(...tips.map((t) => this._tip(t, [button('dj-small', 'Not this one', () => this.page.send({ drop: t.id }))])));
      this.moreBtn.hidden = !tips.length;
      const s = v.scan; this.scanEl.hidden = !s || s.done >= s.total;
      if (s) this.scanEl.textContent = tips.length ? `Still going through your songs: ${s.done} of ${s.total}.` : `Going through your songs for ideas: ${s.done} of ${s.total}.`;
      // With the window shut, the best idea shows by itself once a song, while a set plays.
      const best = tips[0], show = !this.isOpen && !!v.set && !v.set.preparing && !!n && !n.mixing && !adding.length && !!best && this.shut !== n.title;
      if (!show) this.hintEl.hidden = true;
      else { if (this._new('hint', best) || this.hintEl.hidden) this.hintEl.replaceChildren(...this._tip(best, [button('dj-small', 'More', () => this.toggle()), button('dj-small', 'Not now', () => { this.shut = n.title; this.hintEl.hidden = true; })]).childNodes); this.hintEl.hidden = false; }
    }
    _draw() {
      const v = this.view, need = this._needKey(), mix = v.now !== undefined;      // the rig's old bridge has no mix view
      this.nameEl.textContent = v.brain ? 'DJ: Claude is listening' : 'DJ';
      this.tabsEl.hidden = !mix; if (!mix) this.tab = 'chat';
      for (const id in this.tabs) this.tabs[id].setAttribute('aria-selected', String(id === this.tab));
      this.mixEl.hidden = this.tab !== 'mix'; this.logEl.hidden = this.tab !== 'chat';
      if (mix) this._drawMix();
      this.keyEl.hidden = !need || this.tab !== 'chat'; this.form.hidden = need; this.sendBtn.disabled = !!v.busy;
      this.setEl.hidden = !v.set;
      if (v.set) {
        this.prepEl.hidden = !v.set.preparing; this.skipBtn.disabled = !!v.set.preparing;
        if (this._new('set', v.set)) this.listEl.replaceChildren(...v.set.titles.map((t, i) => make('li', i < v.set.i ? 'done' : i === v.set.i ? 'on' : '', t)));
        if (this._at !== v.set.i) { this._at = v.set.i; const li = this.listEl.children[v.set.i]; if (li) this.listEl.scrollTop = li.offsetTop - this.listEl.offsetTop - 20; }
      }
      if (!this._new('log', [v.log, v.busy, need, this.tab])) return;
      const rows = v.log.map((m) => make('p', 'by-' + m.who, m.text));
      if (v.busy) rows.push(make('p', 'by-note', 'The DJ is thinking...'));
      if (!v.log.length && !need) { const t = make('div', 'dj-try'); t.append(make('span', '', 'Tell the DJ what to play. For example:'), ...TRY.map((x) => button('', x, () => this._say(x)))); rows.push(t); }
      this.logEl.replaceChildren(...rows);
      this.logEl.scrollTop = this.logEl.scrollHeight;
    }
  }
  window.SSDjUI = { create: (page) => new DjWindow(page) };
})();
