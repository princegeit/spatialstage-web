// The library window: every song there is, in one list - sorted and narrowed by what is in it (tempo, key, genre, mood,
// energy, singing, artist, folder), and ranked by how well it goes with what plays. A row is clicked to choose the stem it
// goes on, or dragged there (sessionui.js's dragging: the window steps back while something is carried).
// The same file on both rigs; the songs and what is known of them come from the host (sessionui.js).
//   const lib = SSLibWin.create(host)   lib.open(view)   lib.close()   lib.shown()   lib.like(src)
//                                       lib.changed(progress): more is known   lib.playing(name): what plays now
//   host.data() -> { songs: [row], progress, ai, note }     host.fit(name) -> { title, waiting, list: [[k, score, why, use]] }
//   host.play(src, row)   host.to(src)   host.rest(name): the pointer rests on a song that is not split   host.now() -> { name }
//   row: { k ('show:<file>' or 'music:<id>'), split, as (its title elsewhere), title, artist, album, folder, genre, style,
//          year, bpm, key, camelot, dur, energy 1..10, voice 0..1, dance 0..1, mood, themes, failed }
(function () {
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const button = (cls, text, fn, title) => { const b = h('button', cls, text); b.type = 'button'; if (title) { b.title = title; b.setAttribute('aria-label', title); } if (fn) b.addEventListener('click', fn); return b; };
  const pref = (k, d) => { try { const v = localStorage.getItem('spatialstage.library.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const keep = (k, v) => { try { localStorage.setItem('spatialstage.library.' + k, JSON.stringify(v)); } catch (e) {} };
  const ROW = 42, MORE = 8;      // a row's height; how many rows are made beyond the ones seen
  const num = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const time = (s) => { if (!s) return ''; const t = Math.round(s); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  const short = (t) => { const m = /^.+? - (.+)$/.exec(t || ''); return m ? m[1] : t || ''; };
  const known = (v) => v !== null && v !== undefined && v !== '';
  const TEMPOS = [[0, 'under 80'], [80, '80 to 89'], [90, '90 to 99'], [100, '100 to 109'], [110, '110 to 119'], [120, '120 to 127'], [128, '128 to 139'], [140, '140 to 159'], [160, '160 and faster']];
  const tempoOf = (b) => { if (!b) return ''; let i = TEMPOS.length - 1; while (Math.round(b) < TEMPOS[i][0]) i--; return TEMPOS[i][1]; };
  const camNum = (c) => (c ? parseInt(c, 10) * 2 + (c.endsWith('B') ? 1 : 0) : null);
  // What the songs can be narrowed by: [id, name, a song's value ('' if not known), the order of the values (else the commonest first)].
  const FACETS = [
    ['genre', 'Genre', (r) => r.genre],
    ['style', 'Style', (r) => r.style],
    ['tempo', 'Tempo', (r) => tempoOf(r.bpm), (v) => TEMPOS.findIndex((t) => t[1] === v)],
    ['key', 'Key', (r) => (r.camelot ? r.camelot + (r.key ? ' · ' + r.key : '') : ''), (v) => camNum(v.split(' ')[0])],
    ['mood', 'Mood', (r) => r.mood],
    ['energy', 'Energy', (r) => (r.energy ? (r.energy <= 3 ? 'Calm (1 to 3)' : r.energy <= 6 ? 'Medium (4 to 6)' : 'High (7 to 10)') : ''), (v) => 'CMH'.indexOf(v[0])],
    ['voice', 'Singing', (r) => (known(r.voice) ? (r.voice > 0.65 ? 'With singing' : r.voice < 0.35 ? 'Without singing' : 'Some singing') : '')],
    ['artist', 'Artist', (r) => r.artist],
    ['folder', 'Folder', (r) => r.folder || (r.split ? 'Split songs' : '')],
    ['year', 'Decade', (r) => { const m = /(19|20)\d\d/.exec(r.year || ''); return m ? m[0].slice(0, 3) + '0s' : ''; }, (v) => -parseInt(v, 10)],
  ];
  const UNKNOWN = 'Not known yet';
  const valueOf = (id, r) => FACETS.find((f) => f[0] === id)[2](r) || UNKNOWN;
  // What a column is sorted by; what is not known goes last either way.
  const SORTS = {
    title: (r) => r._t, artist: (r) => r.artist.toLowerCase(), bpm: (r) => r.bpm, key: (r) => camNum(r.camelot),
    genre: (r) => (r.genre ? (r.genre + ' ' + r.style).toLowerCase() : ''), energy: (r) => r.energy, voice: (r) => r.voice, dur: (r) => r.dur,
    fit: (r, w) => { const f = w.fits.get(r.k); return f ? f[0] : null; },
  };
  const SORT_NAMES = [['fit', 'Best fit'], ['title', 'Title'], ['artist', 'Artist'], ['bpm', 'Tempo'], ['key', 'Key'], ['genre', 'Genre'], ['energy', 'Energy'], ['voice', 'Singing'], ['dur', 'Length']];
  const DOWN = ['fit', 'energy', 'voice'];      // these are looked at from the top
  // The columns: [class, heading, what it sorts by], of all songs and of what goes with one.
  const COLS = [['', ''], ['t', 'Title', 'title'], ['b', 'BPM', 'bpm'], ['k', 'Key', 'key'], ['x', 'Genre', 'genre'], ['x', 'Energy', 'energy'], ['x', 'Sings', 'voice'], ['x', 'Time', 'dur'], ['', '']];
  const FIT = [['', ''], ['t', 'Title', 'title'], ['f', 'Fit', 'fit'], ['x', 'Why'], ['b', 'BPM', 'bpm'], ['k', 'Key', 'key'], ['x', 'Try'], ['', '']];

  const CSS = `
  .lw { position: fixed; left: 16px; top: 16px; width: min(1100px, calc(100vw - 32px)); height: min(700px, calc(100vh - 32px)); min-width: min(860px, calc(100vw - 32px)); min-height: min(360px, calc(100vh - 32px)); max-width: 100vw; max-height: 100vh; box-sizing: border-box; resize: both; z-index: 50; display: flex; flex-direction: column; overflow: hidden; background: #161619; color: #ddd; border: 1px solid #3a3a40; border-radius: 14px; box-shadow: 0 24px 80px #000d; font-size: .8rem; }
  .lw[hidden] { display: none; } .lw:focus { outline: none; } body.ss-carry .lw { opacity: .06; pointer-events: none; transition: opacity .15s; }
  .lw button { font: inherit; color: inherit; cursor: pointer; } .lw select, .lw input { font: inherit; color: #eee; background: #0d0d0f; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; }
  .lw-top { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid #2a2a2f; cursor: move; touch-action: none; user-select: none; -webkit-user-select: none; } .lw-top h2 { margin: 0; font-size: .95rem; } .lw-top .n { color: #8a8a91; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .lw-top input { flex: 1; min-width: 0; max-width: 560px; height: 34px; padding: 0 10px; } .lw-top select { height: 34px; padding: 0 6px; } .lw-top .lw-x { margin-left: auto; width: 36px; height: 34px; background: #222226; border: 1px solid rgba(255,255,255,.18); border-radius: 8px; }
  .lw-main { flex: 1; min-height: 0; display: flex; }
  .lw-side { flex: none; width: 232px; min-height: 0; display: flex; flex-direction: column; gap: 3px; padding: 8px; border-right: 1px solid #2a2a2f; }
  .lw-view, .lw-val { display: flex; align-items: center; gap: 8px; width: 100%; padding: 6px 8px; border: 0; border-radius: 7px; background: none; text-align: left; } .lw-view span, .lw-val span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lw-view i, .lw-val i { font-style: normal; color: #7c7c82; font-variant-numeric: tabular-nums; } .lw-view:hover, .lw-val:hover { background: #222226; } .lw-view[aria-pressed="true"] { background: #12291e; color: #0f8; font-weight: 600; }
  .lw-val { flex: none; content-visibility: auto; contain-intrinsic-size: auto 29px; } .lw-val[aria-pressed="true"] { background: #0f8; color: #052; font-weight: 700; } .lw-val[aria-pressed="true"] i { color: #052; }
  .lw button.lw-add { flex: none; margin-top: 6px; padding: 7px 8px; border: 1px solid #3a3a40; border-radius: 7px; background: #222226; } .lw-by { display: flex; align-items: center; gap: 8px; margin: 8px 0 4px; padding-top: 10px; border-top: 1px solid #2a2a2f; color: #a8a8ad; } .lw-by select { flex: 1; height: 30px; }
  .lw-values { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; }
  .lw-list { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
  .lw-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px 10px; border-bottom: 1px solid #2a2a2f; } .lw-chips:empty { display: none; } .lw-chips button { padding: 4px 9px; border: 1px solid #0f8; border-radius: 20px; background: #12291e; color: #0f8; }
  .lw-head, .lw-row { display: grid; grid-template-columns: 26px minmax(0, 2.4fr) 40px 66px minmax(0, 1.3fr) 52px 36px 40px 26px; align-items: center; gap: 10px; padding: 0 10px; }
  .lw.fit .lw-head, .lw.fit .lw-row { grid-template-columns: 26px minmax(0, 2fr) 40px minmax(0, 2.2fr) 40px 66px 62px 26px; }
  .lw-head { flex: none; height: 30px; border-bottom: 1px solid #2a2a2f; color: #8a8a91; font-size: .68rem; text-transform: uppercase; letter-spacing: .05em; } .lw-head button { min-width: 0; padding: 0; border: 0; background: none; text-align: left; text-transform: inherit; letter-spacing: inherit; white-space: nowrap; } .lw-head button.on { color: #0f8; }
  .lw-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.25) transparent; } .lw-space { position: relative; } .lw-say { margin: 24px 16px; color: #96969c; text-align: center; } .lw-say[hidden] { display: none; }
  .lw-row { position: absolute; left: 0; right: 0; height: 42px; box-sizing: border-box; border-bottom: 1px solid rgba(255,255,255,.05); cursor: grab; touch-action: pan-y; user-select: none; -webkit-user-select: none; }
  .lw-row:hover, .lw-row.cur { background: #24242a; } .lw-row.now .t b { color: #0f8; } .lw-row > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .lw-row .t b, .lw-row .t small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .lw-row .t b { font-weight: 500; } .lw-row .t small { color: #8a8a91; font-size: .68rem; } .lw-row .f { color: #0f8; font-weight: 700; }
  .lw-row .en { height: 6px; border-radius: 3px; background: #2e2e33; } .lw-row .en em { display: block; height: 100%; border-radius: 3px; background: linear-gradient(90deg, #2b8a6e, #0f8); }
  .lw-row button { height: 30px; padding: 0; border: 0; border-radius: 6px; background: none; color: #9a9aa0; } .lw-row button:hover { color: #fff; background: #33333a; }
  .lw-foot { padding: 6px 12px; border-top: 1px solid #2a2a2f; color: #8a8a91; font-size: .7rem; }
  .lw-top select.lw-sort { display: none; }
  @media (max-width: 760px) {
    .lw { left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important; min-width: 0; resize: none; border-radius: 0; } .lw-top { cursor: default; } .lw-top { gap: 6px; padding: 8px; } .lw-top h2, .lw-top .n { display: none; } .lw-top select.lw-sort { display: block; }
    .lw-main { flex-direction: column; } .lw-side { width: auto; flex-direction: row; flex-wrap: wrap; border-right: 0; border-bottom: 1px solid #2a2a2f; padding: 6px; }
    .lw-view { width: auto; flex: 1 1 auto; padding: 6px; } .lw-view i { display: none; } .lw-by { flex: 1 1 100%; margin: 2px 0; padding-top: 6px; }
    .lw-values { flex: 1 1 100%; flex-direction: row; gap: 4px; overflow-x: auto; overflow-y: hidden; } .lw-values .lw-val { width: auto; flex: none; border: 1px solid #2a2a2f; } .lw-values .lw-val span { flex: none; max-width: 180px; }
    .lw-head, .lw-row, .lw.fit .lw-head, .lw.fit .lw-row { grid-template-columns: 30px minmax(0, 1fr) 36px 46px 30px; gap: 6px; padding: 0 6px; } .lw.fit .lw-head, .lw.fit .lw-row { grid-template-columns: 30px minmax(0, 1fr) 38px 36px 46px 30px; }
    .lw-head .x, .lw-row .x { display: none; }
  }`;

  class LibWin {
    constructor(host) {
      this.host = host; this.rows = []; this.list = []; this.fits = new Map(); this.filters = {}; this.q = ''; this.ref = null; this.cur = -1; this.now = '';
      this.view = pref('view', 'all'); this.facet = pref('facet', 'genre'); this.sort = pref('sort', { key: 'title', dir: 1 }); this.fitSort = { key: 'fit', dir: -1 };
      if (!FACETS.some((f) => f[0] === this.facet)) this.facet = 'genre';
      if (!['all', 'fit', 'split', 'unsplit'].includes(this.view)) this.view = 'all';
      if (!document.getElementById('ssLibCss')) { const st = h('style', '', CSS); st.id = 'ssLibCss'; document.head.append(st); }
      this._build();
    }
    _build() {
      const w = this.el = h('div', 'lw'); w.hidden = true; w.tabIndex = -1; w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', 'Library');
      const top = h('div', 'lw-top'), find = this.find = h('input'), sort = this.sortSel = h('select', 'lw-sort'); this.count = h('span', 'n');
      find.type = 'search'; find.placeholder = 'Search titles, artists, genres, folders'; find.setAttribute('aria-label', 'Search the library');
      find.addEventListener('input', () => { clearTimeout(this.findSoon); this.findSoon = setTimeout(() => { this.q = find.value.trim().toLowerCase(); this._top(); }, 120); });
      sort.setAttribute('aria-label', 'Sort by'); for (const [k, t] of SORT_NAMES) sort.append(new Option(t, k)); sort.addEventListener('change', () => this._sort(sort.value, DOWN.includes(sort.value) ? -1 : 1));
      top.append(h('h2', '', 'Library'), this.count, find, sort, button('lw-x', '✕', () => this.close(), 'Close the library'));
      const main = h('div', 'lw-main'), side = h('div', 'lw-side'); this.views = {};
      for (const [v, t] of [['all', 'All songs'], ['fit', 'Goes with what plays'], ['split', 'Stems ready'], ['unsplit', 'Not split']]) { const b = this.views[v] = button('lw-view', '', () => this._view(v)); b.append(h('span', '', t), h('i')); side.append(b); }
      const by = h('label', 'lw-by', 'Browse by'), sel = h('select'); for (const [id, name] of FACETS) sel.append(new Option(name, id)); sel.value = this.facet; sel.addEventListener('change', () => { this.facet = sel.value; keep('facet', this.facet); this.values.scrollTop = 0; this._values(); }); by.append(sel);
      this.values = h('div', 'lw-values'); side.append(by, this.values);
      if (this.host.addFolder) side.append(button('lw-add', '+ Add a music folder', () => this.host.addFolder(), 'Its songs come in beside those of the folders already open'));
      const list = h('div', 'lw-list'); this.chips = h('div', 'lw-chips'); this.head = h('div', 'lw-head'); this.scroll = h('div', 'lw-scroll'); this.say = h('p', 'lw-say'); this.space = h('div', 'lw-space'); this.rowsEl = h('div');
      this.space.append(this.rowsEl); this.scroll.append(this.say, this.space); list.append(this.chips, this.head, this.scroll); main.append(side, list); this.foot = h('div', 'lw-foot'); w.append(top, main, this.foot); document.body.append(w);
      this.scroll.addEventListener('scroll', () => { if (this.due) return; this.due = true; requestAnimationFrame(() => { this.due = false; this._rows(false); }); }, { passive: true });
      new ResizeObserver(() => { if (this.shown()) this._rows(true); }).observe(this.scroll);
      this.rowsEl.addEventListener('click', (e) => { const r = e.target.closest('.lw-row'); if (!r || e.target.closest('button')) return; this._cursor(Number(r.dataset.i)); this.host.to(r._src); });
      const unsplit = (r) => r && r._row && !r._row.k.startsWith('show:');      // a song of a music folder: worth getting ready
      this.rowsEl.addEventListener('pointerover', (e) => { if (e.pointerType !== 'mouse') return; const r = e.target.closest('.lw-row'); if (r === this.overRow) return; this.overRow = r; clearTimeout(this.resting); if (unsplit(r)) this.resting = setTimeout(() => this.host.rest(r._src.name), 350); });
      this.rowsEl.addEventListener('pointerleave', () => { this.overRow = null; clearTimeout(this.resting); });
      this.rowsEl.addEventListener('pointerdown', (e) => { const r = e.target.closest('.lw-row'); if (unsplit(r)) this.host.rest(r._src.name); });
      this._movable(top);
      for (const t of ['keyup', 'keypress']) w.addEventListener(t, (e) => { if (e.target.matches('input, select')) e.stopPropagation(); });
      w.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return; }
        if (e.key === 'Tab' || e.target.matches('select')) { e.stopPropagation(); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); if (this.list.length) this._cursor(Math.max(0, Math.min(this.list.length - 1, this.cur + (e.key === 'ArrowDown' ? 1 : -1))), true); return; }
        if (e.key === 'Enter' && !e.target.closest('button') && this.list[this.cur]) { e.preventDefault(); e.stopPropagation(); this.host.to(this._src(this.list[this.cur])); return; }
        if (e.target.matches('input')) e.stopPropagation();
      });
    }
    shown() { return !this.el.hidden; }
    // The window is moved by its top bar and sized by its lower right corner; a double click on the bar fills the screen and back.
    // Where it was stays. On a narrow screen it is the whole screen (CSS), and none of this shows.
    _movable(top) {
      const w = this.el; this.spot = pref('spot', null); this.full = false;
      const free = () => this.shown() && !this.full && !matchMedia('(max-width: 760px)').matches;
      const stay = () => { if (!free()) return; const r = w.getBoundingClientRect(); this.spot = { x: r.left, y: r.top, w: r.width, h: r.height }; keep('spot', this.spot); };
      top.addEventListener('pointerdown', (e) => {
        if (e.button || e.target.closest('input, select, button') || !free()) return;
        const r = w.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top; top.setPointerCapture(e.pointerId);
        const move = (m) => { w.style.left = Math.max(0, Math.min(innerWidth - r.width, m.clientX - dx)) + 'px'; w.style.top = Math.max(0, Math.min(innerHeight - r.height, m.clientY - dy)) + 'px'; };
        const end = () => { top.removeEventListener('pointermove', move); top.removeEventListener('pointerup', end); top.removeEventListener('pointercancel', end); stay(); };
        top.addEventListener('pointermove', move); top.addEventListener('pointerup', end); top.addEventListener('pointercancel', end);
      });
      top.addEventListener('dblclick', (e) => { if (e.target.closest('input, select, button') || matchMedia('(max-width: 760px)').matches) return; this.full = !this.full; this._place(); });
      new ResizeObserver(() => { if (w.style.width || w.style.height) stay(); }).observe(w);      // sized by the corner
      window.addEventListener('resize', () => { if (this.shown()) this._place(); });
    }
    _place() {
      const w = this.el, s = w.style; s.left = s.top = s.width = s.height = '';
      if (this.full) { s.left = s.top = '8px'; s.width = 'calc(100vw - 16px)'; s.height = 'calc(100vh - 16px)'; return; }
      const p = this.spot; if (p) { s.width = Math.min(p.w, innerWidth) + 'px'; s.height = Math.min(p.h, innerHeight) + 'px'; }
      const r = w.getBoundingClientRect(), x = p ? p.x : (innerWidth - r.width) / 2, y = p ? p.y : (innerHeight - r.height) / 2;
      s.left = Math.max(0, Math.min(innerWidth - r.width, x)) + 'px'; s.top = Math.max(0, Math.min(innerHeight - r.height, y)) + 'px';
    }
    open(view, q) {
      if (view) this._view(view, true);
      if (q !== undefined) { this.find.value = q; this.q = q.trim().toLowerCase(); }
      if (!this.shown()) { this.back = document.activeElement; this.el.hidden = false; this._place(); if (matchMedia('(pointer: fine)').matches) this.find.focus(); else this.el.focus(); }
      this.now = this.host.now().name || ''; this._paint(); this._load();
    }
    close() { if (!this.shown()) return; this.el.hidden = true; clearTimeout(this.resting); clearTimeout(this.again); if (this.back && this.back.focus) this.back.focus({ preventScroll: true }); }
    // What goes with this song.
    like(src) { this.ref = src.name; this.view = 'fit'; this.fitSort = { key: 'fit', dir: -1 }; this.cur = -1; this.scroll.scrollTop = 0; if (!this.shown()) { this.back = document.activeElement; this.el.hidden = false; this._place(); } if (!this.rows.length) this._load(); else this._fit(); }
    playing(name) { if ((name || '') === this.now) return; this.now = name || ''; if (!this.shown()) return; if (this.view === 'fit' && !this.ref) this._fit(); else this._rows(true); }
    changed(p) { if (p) this.progress = p; if (!this.shown()) return; this._foot(); if (!p || (p.done !== this.doneAt && Date.now() - this.fetched > 30000)) this._load(); }

    async _load() {
      const n = this.loads = (this.loads || 0) + 1; this.fetched = Date.now();
      try {
        const d = await this.host.data(); if (n !== this.loads) return;
        this.rows = d.songs.map((r) => Object.assign(r, { artist: r.artist || '', title: r.title || r.as || '', _t: String(r.title || r.as || '').toLowerCase(), _s: [r.title, r.as, r.artist, r.album, r.genre, r.style, r.folder, r.mood].filter(Boolean).join(' ').toLowerCase() }));
        this.progress = d.progress || null; this.ai = !!d.ai; this.note = d.note || ''; this.err = ''; this.read = true; this.doneAt = this.progress ? this.progress.done : 0;
      } catch (e) { this.err = 'The library cannot be read: ' + e.message; }
      if (this.view === 'fit') await this._fit(); else this._apply();
    }
    async _fit() {
      const name = this.ref || this.host.now().name || '', n = this.fitN = (this.fitN || 0) + 1; clearTimeout(this.again);
      if (name !== this.fitOf) { this.fits = new Map(); this.fitTitle = ''; this.waiting = false; } this.fitOf = name; this.asking = !!name;
      this._apply(); if (!name) return;
      try { const d = await this.host.fit(name); if (n !== this.fitN) return; this.fits = new Map(d.list.map((x) => [x[0], x.slice(1)])); this.fitTitle = d.title || name; this.waiting = !!d.waiting; this.err = ''; }
      catch (e) { if (n !== this.fitN) return; this.waiting = false; this.err = 'What goes with it cannot be worked out: ' + e.message; }
      this.asking = false; this._apply();
      if (this.waiting) this.again = setTimeout(() => { if (this.shown() && this.view === 'fit') this._fit(); }, 8000);
    }
    _view(v, quiet) { this.view = v; keep('view', v); if (v === 'fit') { this.ref = null; this.fitSort = { key: 'fit', dir: -1 }; } this.cur = -1; this.scroll.scrollTop = 0; if (quiet) return; if (v === 'fit') this._fit(); else this._apply(); }
    _sort(key, dir) {
      const s = this.view === 'fit' ? this.fitSort : this.sort, d = dir || (s.key === key ? -s.dir : DOWN.includes(key) ? -1 : 1); Object.assign(s, { key, dir: d });
      if (this.view !== 'fit') keep('sort', this.sort); this._top();
    }
    _filter(id, v) { if (v === null) delete this.filters[id]; else this.filters[id] = v; this._top(); }
    _top() { this.cur = -1; this.scroll.scrollTop = 0; this._apply(); }
    _match(r, skip, view) {
      const v = view || this.view;
      if (v === 'split' && !r.split) return false; if (v === 'unsplit' && r.split) return false; if (v === 'fit' && !this.fits.has(r.k)) return false;
      if (this.q && !this.q.split(/\s+/).every((w) => r._s.includes(w))) return false;
      for (const id in this.filters) if (id !== skip && valueOf(id, r) !== this.filters[id]) return false;
      return true;
    }
    _apply() {
      const sort = this.view === 'fit' ? this.fitSort : this.sort, get = SORTS[sort.key] || SORTS.title, keyed = [];
      for (const r of this.rows) if (this._match(r)) keyed.push([get(r, this), r]);
      keyed.sort((a, b) => { const x = a[0], y = b[0], ux = !known(x), uy = !known(y); if (ux !== uy) return ux ? 1 : -1; if (!ux && x !== y) return (x < y ? -1 : 1) * sort.dir; return a[1]._t < b[1]._t ? -1 : a[1]._t > b[1]._t ? 1 : 0; });
      this.list = keyed.map((k) => k[1]); if (this.cur >= this.list.length) this.cur = -1;
      this._paint();
    }
    _paint() { this._views(); this._values(); this._chips(); this._heads(); this._rows(true); this._foot(); }
    _views() {
      let all = 0, split = 0; for (const r of this.rows) if (this._match(r, null, 'all')) { all++; if (r.split) split++; }
      const n = { all, split, unsplit: all - split };
      for (const id in this.views) { const b = this.views[id]; b.setAttribute('aria-pressed', String(id === this.view)); b.lastChild.textContent = id === 'fit' || !this.rows.length ? '' : num(n[id]); }
      this.count.textContent = this.rows.length ? (this.list.length === this.rows.length ? `${num(this.rows.length)} songs` : `${num(this.list.length)} of ${num(this.rows.length)}`) : '';
    }
    _values() {
      const [id, , get, order] = FACETS.find((f) => f[0] === this.facet), counts = new Map();
      for (const r of this.rows) if (this._match(r, id)) { const v = get(r) || UNKNOWN; counts.set(v, (counts.get(v) || 0) + 1); }
      const sorted = [...counts].sort((a, b) => (a[0] === UNKNOWN) - (b[0] === UNKNOWN) || (order ? order(a[0]) - order(b[0]) : b[1] - a[1] || a[0].localeCompare(b[0]))), picked = this.filters[id];
      if (picked && !counts.has(picked)) sorted.unshift([picked, 0]);
      const sig = id + '|' + picked + '|' + sorted.join('|'); if (sig === this.valSig) return; this.valSig = sig;
      const top = this.values.scrollTop, left = this.values.scrollLeft;
      this.values.replaceChildren(...sorted.map(([v, n]) => { const b = button('lw-val', '', () => this._filter(id, picked === v ? null : v)); b.append(h('span', '', v), h('i', '', num(n))); b.setAttribute('aria-pressed', String(picked === v)); b.title = v; return b; }));
      this.values.scrollTop = top; this.values.scrollLeft = left;
    }
    _chips() {
      const out = Object.entries(this.filters).map(([id, v]) => button('', `${FACETS.find((f) => f[0] === id)[1]}: ${v}  ✕`, () => this._filter(id, null), `Show every ${FACETS.find((f) => f[0] === id)[1].toLowerCase()} again`));
      if (this.view === 'fit' && this.fitOf) out.unshift(button('', `Goes with: ${short(this.fitTitle || this.fitOf)}${this.ref ? '  ✕' : ''}`, () => { if (this.ref) { this.ref = null; this._top(); this._fit(); } }, this.ref ? 'Back to what plays' : 'What plays now'));
      this.chips.replaceChildren(...out);
    }
    _heads() {
      const fit = this.view === 'fit', sort = fit ? this.fitSort : this.sort; this.el.classList.toggle('fit', fit);
      this.head.replaceChildren(...(fit ? FIT : COLS).map(([c, t, key]) => (key ? button((c + (sort.key === key ? ' on' : '')).trim(), t + (sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''), () => this._sort(key)) : h('span', c, t))));
      this.sortSel.options[0].hidden = this.sortSel.options[0].disabled = !fit; this.sortSel.value = sort.key;
    }
    _src(r) { return { kind: 'clip', name: r.k.startsWith('show:') ? r.k.slice(5) : r.k, title: r.as || r.title }; }
    _row(r, i) {
      const src = this._src(r), e = h('div', 'lw-row' + (src.name === this.now ? ' now' : '') + (i === this.cur ? ' cur' : '')), t = h('span', 't');
      e.style.top = i * ROW + 'px'; e.dataset.i = i; e._src = src; e._row = r;
      e.title = [src.title, [r.genre, r.style].filter(Boolean).join(', '), r.mood, (r.themes || []).join(', '), r.folder, r.split ? 'Stems ready' : 'Not split: separated while it plays', r.failed ? 'Not analysed: ' + r.failed : ''].filter(Boolean).join('\n');
      t.append(h('b', '', r.title), h('small', '', [r.artist || r.folder, r.split ? 'stems ready' : ''].filter(Boolean).join(' · ')));
      const bpm = h('span', 'b', r.bpm ? String(Math.round(r.bpm)) : ''), key = h('span', 'k', r.camelot ? r.camelot + (r.key ? ' ' + r.key : '') : '');
      e.append(button('', '▶', () => this.host.play(src, r), 'Play ' + src.title), t);
      if (this.view === 'fit') { const [score, why, use] = this.fits.get(r.k) || [0, '', ''], w = h('span', 'x', why); w.title = why; e.append(h('span', 'f', Math.round(score * 100) + '%'), w, bpm, key, h('span', 'x', use ? 'its ' + use : '')); }
      else {
        const energy = h('span', r.energy ? 'x en' : 'x'); if (r.energy) { const bar = h('em'); bar.style.width = r.energy * 10 + '%'; energy.append(bar); energy.title = 'Energy ' + r.energy + ' of 10'; }
        const sings = h('span', 'x', known(r.voice) ? (r.voice > 0.65 ? 'yes' : r.voice < 0.35 ? 'no' : 'some') : '');
        e.append(bpm, key, h('span', 'x', r.style || r.genre || ''), energy, sings, h('span', 'x', time(r.dur)));
      }
      e.append(button('', '≈', () => this.like(src), 'What goes with ' + src.title));
      return e;
    }
    // Only the rows that are seen are made (and a few around them): the list can be of every song there is.
    _rows(anew) {
      const n = this.list.length, box = this.scroll, first = Math.max(0, Math.floor(box.scrollTop / ROW) - MORE), last = Math.min(n, Math.ceil((box.scrollTop + box.clientHeight) / ROW) + MORE);
      this.space.style.height = n * ROW + 'px';
      const say = this.err || (n ? '' : !this.read ? 'Reading the library…' : !this.rows.length ? 'No songs yet. Open a folder in Sources, under Music folder.' : this.view === 'fit' ? (!this.fitOf ? 'Play a song, or press ≈ on one, to see what goes with it.' : this.asking ? 'Looking for what goes with it…' : this.waiting ? `Listening to “${short(this.fitTitle || this.fitOf)}” first…` : 'Nothing is known yet that goes with it.') : 'No song like that.');
      if (this.say.textContent !== say) this.say.textContent = say; this.say.hidden = !say;
      if (!anew && first >= this.first && last <= this.last) return;
      this.first = first; this.last = last; const out = []; for (let i = first; i < last; i++) out.push(this._row(this.list[i], i)); this.rowsEl.replaceChildren(...out);
    }
    _cursor(i, show) {
      this.cur = i;
      if (show) { const top = i * ROW, box = this.scroll; if (top < box.scrollTop) box.scrollTop = top; else if (top + ROW > box.scrollTop + box.clientHeight) box.scrollTop = top + ROW - box.clientHeight; }
      this._rows(true);
    }
    _foot() {
      const p = this.progress; let t = '';
      if (this.ai && p && p.total) t = `${num(p.done)} of ${num(p.total)} songs listened to by the AI` + (p.state === 'working' ? (p.perMinute ? ` · about ${Math.max(1, Math.round(p.perMinute))} a minute` : ' · listening now') : p.state === 'paused' ? ' · goes on when the PC is quieter' : '');
      else if (this.rows.length) t = this.note || 'Tempo and key where known';
      if (this.foot.textContent !== t) this.foot.textContent = t;
    }
  }
  window.SSLibWin = { create: (host) => new LibWin(host) };
})();
