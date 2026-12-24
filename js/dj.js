// The DJ you chat with: Gemini picks songs from the library, this file plays them as a set. One file for
// both rigs: the bridge requires it (songs play in Pd), the web app loads it (songs play in the page).
// The chat window is djui.js.
//
//   const dj = new SSDJ.DJ(host);   dj.handle({ say | play | skip | stop | clear });   dj.view()
//
// `host` is what differs:
//   songs()          async: [{ name, title, duration, bpm, confidence, level, drumsIn, drumsOut, stems }]
//                    (name is what play() takes; everything after title may be null; unsplit: it has no stems)
//   now()            { song (a name, or null), playing, position }
//   play(name)       load a song and start it from the top        seek(seconds)      pause()
//   gain(g)          0..1 on top of the master volume, so a fade never touches the user's own level
//   key()            async: the Gemini API key, or ''
//   changed()        view() is different: show it
//   url              optional: another address for the API (tests)
//   check(songs)     optional, async: for each song with guests null, or why its guests cannot go on it
//   mix(songs, { seconds, note(k, why) })   optional: the songs overlapped (djmix.js), as an object. A song may have
//                    guests: [{ song, stems }], whose stems replace its own (a mashup, djmash.js); note: song k's
//                    guests did not fit, so it plays as it is
//       start()      async: resolves when it plays (what played before goes on until then), rejects if it cannot
//       now()        { i: which song, over: it has ended, mine: it is still what plays }
//       skip()       jump to where the next song comes in; false if there is none yet
//       cancel()     stop preparing the rest
//
// Without mix (or for one song) the songs follow each other: out over the last 4 bars of one song's drums, in
// 8 bars before the next one's. Both fades are worked out from the position in the song, so pausing or
// seeking in the middle of one does no harm.
(function () {
  'use strict';
  const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
  // Tried in order. The free tier allows about 20 requests a day per model, so one that is used up or busy
  // is left alone for a while and the next one answers.
  const MODELS = ['gemini-3.5-flash', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
  const TIMEOUT_MS = 45000, BUSY_REST_MS = 60e3, SPENT_REST_MS = 3600e3;
  const MAX_STEPS = 8, MAX_LOG = 60, MAX_TURNS = 10, MAX_SONGS = 400, TICK_MS = 80;
  const LOAD_MS = 60000;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const time = (s) => (s === null || s === undefined ? '?' : Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'));

  const PROMPT = `You are the DJ inside SpatialStage, chatting with its user. You choose songs from the user's own library and play them with your tools.

Facts:
- The library is listed below: title | BPM | length | energy | vocals. "?" means not analysed yet. Use only titles from it, exactly as written. A BPM under 90 is often half the real tempo (68 can be 136).
- You cannot hear the songs. Never describe how a song sounds or guess its genre as if you knew; you may say a choice is based on the title or artist.
- The songs of a set overlap like a DJ mix: matched in tempo and on the beat where both have a steady kick and their BPM are within 8% of each other, with drums and bass changing over on a bar line; otherwise a plain crossfade. Preparing it takes from some seconds to a minute; what is playing goes on until then. So right after play_set, say the mix is coming, not that it plays.
- With overlap false the songs just follow each other with a fade. Use it only if the user asks for no overlap.
- You can make mashups: play_set with "mashups" puts stems of one song in place of the same stems of another, on its beat and in its key (tempo and key are adjusted for you). Stems: vocals, drums, bass, guitar, piano, other. The song named in "on" keeps all its other stems. Both songs need a steady beat, and their BPM must be within 12% of each other, or of half or double. If they do not fit you get an error: try other songs, at most twice, then tell the user why.
- For a vocal mashup take the vocals from a song whose "vocals" in the library is "clear", and put them on a song with a steady beat. A song that is "not split" has no stems and cannot be part of a mashup.

How to act:
- Asked to play something: call play_set right away with a sensible choice, 5 songs for a mix unless told otherwise, one song if one was asked for. Neighbouring songs should be close in BPM, within 5% if possible, or half or double. Do not ask for permission first.
- Asked for a mashup, or to mix stems of different songs: one mashup unless told otherwise. It needs no second song in "titles".
- "Next", "stop", "what is playing": use the tools.
- Only say something is playing if a tool result says so.
- Answer in the language of the user's last message (English if it could be several), in one to three short sentences of plain text, no markdown. The window already shows the running order, so do not repeat it.`;

  const STEMS = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other'];
  const str = (description) => ({ type: 'STRING', description });
  const TOOLS = [
    { name: 'play_set', description: 'Play these songs, in this order, instead of whatever is playing.',
      parameters: { type: 'OBJECT', properties: { titles: { type: 'ARRAY', items: { type: 'STRING' }, description: 'Titles exactly as in the library.' }, seconds_per_song: { type: 'NUMBER', description: 'Cut every song to this many seconds, for a quick preview. Leave out for whole songs.' }, overlap: { type: 'BOOLEAN', description: 'Default true.' },
        mashups: { type: 'ARRAY', description: 'Stems of one song in place of those of another. Leave out for songs as they are.', items: { type: 'OBJECT', properties: { on: str('A song from titles: the one that plays.'), from: str('Title of the song the stems come from. It does not have to be in titles.'), stems: { type: 'ARRAY', items: { type: 'STRING', enum: STEMS } } }, required: ['on', 'from', 'stems'] } } }, required: ['titles'] } },
    { name: 'skip_song', description: 'Fade to the next song of the set that is playing.' },
    { name: 'stop_music', description: 'End the set and pause the music.' },
    { name: 'now_playing', description: 'What is playing, how far in, and what is left of the set.' },
    { name: 'inspect_song', description: 'BPM, length and when each stem of one song plays.', parameters: { type: 'OBJECT', properties: { title: str('Title as in the library.') }, required: ['title'] } },
  ];

  // How much of a voice a song has, from the beat analysis: '?' where that was not done.
  const voice = (s) => { if (s.unsplit) return 'not split'; const v = s.stems && s.stems.vocals ? s.stems.vocals.level : s.stems ? 0 : null; return v === null || v === undefined ? '?' : v >= 0.3 ? 'clear' : v >= 0.12 ? 'some' : 'none'; };

  // Where a song of a set starts and ends, and how long its fades are.
  function plan(song, first, seconds) {
    const duration = song.duration || 0;
    let bpm = song.bpm || 120; while (bpm < 90) bpm *= 2;
    const bar = 240 / bpm;
    let start = first || !song.drumsIn ? 0 : song.drumsIn - 8 * bar;
    if (start < 10) start = 0;
    let end = Math.min(song.drumsOut || duration, duration - 1);
    if (end < start + 20) end = duration - 1;           // drums only at the very start, or none at all
    if (seconds > 0) end = Math.min(end, start + Math.max(6, seconds));
    end = Math.max(start + 2, end);
    const out = Math.min(4 * bar, (end - start) / 3);
    return { start, end, out, in: first ? Math.min(1, out) : out };
  }
  const gainAt = (p, pos) => clamp(Math.min(p.in > 0 ? (pos - p.start) / p.in : 1, (p.end - pos) / p.out), 0, 1);

  class DJ {
    constructor(host) {
      this.host = host;
      this.log = [];          // what the window shows: { who: 'you' | 'dj' | 'note', text }
      this.turns = [];        // what Gemini gets back: its own content objects, untouched
      this.busy = false;
      this.set = null;        // { songs, i, seconds, phase: load | seek | play, at, plan }, or with mix: { songs, i, mix, phase: prepare | mix }
      this.rest = {};         // model -> not before this time
      this.run = 0;           // goes up on clear, so an answer still on its way is dropped
      this._gain = 1; this._timer = null;
    }

    view() {
      const s = this.set;
      return { log: this.log, busy: this.busy, set: s && { titles: s.songs.map((x) => x.title), i: s.i, preparing: s.phase === 'prepare' } };
    }

    async handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.clear) { this.run++; this.busy = false; this.log = []; this.turns = []; this.host.changed(); }
      if (m.skip) this.skip();
      if (m.stop) {
        const s = this.set;
        if (s && s.phase === 'mix') await this._fadeOut('The mix has ended.');
        else this.end(s && s.mix ? 'The mix was called off.' : 'The mix has ended. The song that was on keeps playing.');
      }
      if (Array.isArray(m.play)) { const r = await this.play(m.play, m.seconds, m.overlap, m.mashups); if (r.error) this.note(r.error); }
      if (typeof m.say === 'string' && m.say.trim()) await this.say(m.say.trim().slice(0, 1000));
    }

    note(text, who = 'note') {
      this.log.push({ who, text }); if (this.log.length > MAX_LOG) this.log.shift();
      this.host.changed();
    }

    /* ---- the chat ---- */

    async say(text) {
      if (this.busy) return;
      const run = this.run;
      this.busy = true;
      this.note(text, 'you');
      const before = this.turns.slice();
      try {
        const answer = await this._ask(text, run);
        if (run === this.run) this.note(answer, 'dj');
      } catch (e) {
        if (run === this.run) { this.turns = before; this.note(e.message || String(e)); }
      }
      if (run === this.run) { this.busy = false; this.host.changed(); }
    }

    async _ask(text, run) {
      const key = await this.host.key();
      if (!key) throw new Error('The DJ needs a Gemini API key.');
      const songs = await this.host.songs();
      if (!songs.length) throw new Error('There are no songs to play yet. Add some first.');
      const list = songs.slice(0, MAX_SONGS).map((s) => `${s.title} | ${s.bpm ? Math.round(s.bpm * 10) / 10 : '?'} | ${time(s.duration)} | ${s.level ? s.level.toFixed(1) : '?'} | ${voice(s)}`).join('\n');
      const system = `${PROMPT}\n\nLibrary (${songs.length} songs${songs.length > MAX_SONGS ? `, the first ${MAX_SONGS} shown` : ''}):\n${list}`;
      this.turns.push({ role: 'user', parts: [{ text }] });
      // Keep the last few questions with everything that belongs to them: a call without its result is refused.
      const asked = this.turns.map((t, i) => (t.role === 'user' && t.parts[0].text ? i : -1)).filter((i) => i >= 0);
      if (asked.length > MAX_TURNS) this.turns.splice(0, asked[asked.length - MAX_TURNS]);
      let did = '';
      for (let step = 0; step < MAX_STEPS; step++) {
        let content;
        try { content = await this._generate(key, system); }
        catch (e) {
          if (!did || run !== this.run) throw e;
          // The music already does what was asked; only the sentence about it is missing.
          content = { role: 'model', parts: [{ text: did }] };
        }
        if (run !== this.run) return '';
        this.turns.push(content);
        const calls = (content.parts || []).filter((p) => p.functionCall).map((p) => p.functionCall);
        if (!calls.length) return (content.parts || []).filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim() || did || 'I have no answer to that. Try asking in other words.';
        const parts = [];
        for (const c of calls) {
          const r = await this._tool(c.name, c.args || {});
          if (!r.error && c.name !== 'inspect_song' && c.name !== 'now_playing') did = 'Done.';
          parts.push({ functionResponse: Object.assign({ name: c.name, response: r }, c.id ? { id: c.id } : {}) });
        }
        this.turns.push({ role: 'user', parts });
      }
      return did || 'That took too many steps. Try something simpler.';
    }

    async _generate(key, system) {
      const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: this.turns, tools: [{ functionDeclarations: TOOLS }] });
      let why = '', lost = 0;
      const now = Date.now();
      const ready = MODELS.filter((m) => !(this.rest[m] > now));
      const todo = [...(ready.length ? ready : MODELS)];
      while (todo.length) {
        const model = todo.shift();
        const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT_MS);
        let res, data;
        try {
          res = await fetch((this.host.url || API) + model + ':generateContent', { method: 'POST', signal: stop.signal, headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body });
          data = await res.json();
        } catch (e) {
          if (!stop.signal.aborted && !res) {              // no connection: often gone a moment later
            console.warn('DJ: no connection to Gemini:', (e.cause && (e.cause.code || e.cause.message)) || e.message);
            if (++lost > 2) throw new Error('Cannot reach Gemini. Is this device online?');
            await new Promise((r) => setTimeout(r, lost * 1500));
            todo.unshift(model); continue;
          }
          why = 'busy'; this.rest[model] = Date.now() + BUSY_REST_MS; continue;
        } finally { clearTimeout(timer); }
        if (res.ok) {
          const c = data.candidates && data.candidates[0] && data.candidates[0].content;
          if (c && c.parts) { delete this.rest[model]; return Object.assign({ role: 'model' }, c); }
          why = 'busy'; continue;                       // an empty answer: the next model may do better
        }
        const text = JSON.stringify(data.error || data);
        if (/API[ _]key/i.test(text) && (res.status === 400 || res.status === 401 || res.status === 403)) throw new Error('Gemini does not accept this API key.');
        if (res.status === 429 && /PerDay/i.test(text)) { why = why || 'spent'; this.rest[model] = Date.now() + SPENT_REST_MS; continue; }
        if (res.status === 429 || res.status >= 500) { why = 'busy'; this.rest[model] = Date.now() + BUSY_REST_MS; continue; }
        if (res.status === 403 || res.status === 404) { this.rest[model] = Date.now() + SPENT_REST_MS; continue; }
        throw new Error('Gemini refused the request: ' + String((data.error && data.error.message) || res.status).slice(0, 200));
      }
      throw new Error(why === 'spent' ? "Today's free Gemini requests are used up. The music goes on; the chat works again tomorrow." : 'Gemini is too busy right now. Try again in a minute.');
    }

    async _tool(name, a) {
      try {
        if (name === 'play_set') return await this.play(a.titles, a.seconds_per_song, a.overlap, a.mashups);
        if (name === 'skip_song') return this.skip();
        if (name === 'stop_music') { this.end(); this.host.pause(); return { ok: 'paused' }; }
        if (name === 'now_playing') {
          const n = this.host.now(), s = this.set, all = await this.host.songs(), cur = all.find((x) => x.name === n.song);
          return { playing: !!n.playing, preparing_a_mix: !!(s && s.phase === 'prepare'), title: s && s.phase === 'mix' ? s.songs[s.i].title : cur ? cur.title : null, position: time(n.position), length: cur ? time(cur.duration) : null, next: s ? s.songs.slice(s.i + 1).map((x) => x.title) : [] };
        }
        if (name === 'inspect_song') {
          const s = this._find(await this.host.songs(), a.title);
          if (!s) return { error: 'Not in the library: ' + a.title };
          return { title: s.title, bpm: s.bpm, length: time(s.duration), energy: s.level, drums: s.drumsOut ? time(s.drumsIn) + ' to ' + time(s.drumsOut) : null, stems: s.stems || null };
        }
        return { error: 'No such tool.' };
      } catch (e) { return { error: e.message || String(e) }; }
    }

    _find(songs, title) {
      const q = String(title || '').trim().toLowerCase();
      if (!q) return null;
      const exact = songs.find((s) => s.title.toLowerCase() === q || s.name.toLowerCase() === q);
      if (exact) return exact;
      const part = songs.filter((s) => s.title.toLowerCase().includes(q));
      return part.length === 1 ? part[0] : null;
    }

    /* ---- the set ---- */

    async play(titles, seconds, overlap, mashups) {
      const all = await this.host.songs(), songs = [], missing = [];
      for (const t of (Array.isArray(titles) ? titles : []).slice(0, 50)) { const s = this._find(all, t); if (s) songs.push(s); else missing.push(String(t)); }
      if (!songs.length) return { error: missing.length ? 'Not in the library: ' + missing.join(', ') : 'No songs given.' };
      seconds = Math.max(0, Number(seconds) || 0);
      const wrong = await this._addGuests(all, songs, mashups);
      if (wrong) return { error: wrong };
      if (this.set) { if (this.set.mix) this.set.mix.cancel(); this._setGain(1); }
      const mix = this.host.mix && (songs.some((s) => s.guests) || (overlap !== false && songs.length > 1));
      if (mix) this._mix(songs, seconds);
      else { this.set = { songs, i: -1, seconds }; this._next(); }
      if (!this._timer) this._timer = setInterval(() => this._tick(), TICK_MS);
      return Object.assign({ [mix ? 'being_prepared' : 'playing']: songs.map((s) => s.title) }, missing.length ? { not_in_library: missing } : {});
    }

    // Puts the guests of the mashups on the songs of a set. Returns what is wrong with them, if anything.
    async _addGuests(all, songs, mashups) {
      if (!Array.isArray(mashups) || !mashups.length) return null;
      if (!this.host.mix) return 'Mashups need more memory than a phone has. They work on a computer.';
      const beat = (b) => { while (b < 90) b *= 2; while (b >= 180) b /= 2; return b; };
      for (const m of mashups.slice(0, 20)) {
        const on = this._find(all, m && m.on), from = this._find(all, m && m.from), stems = STEMS.filter((s) => m && Array.isArray(m.stems) && m.stems.includes(s));
        if (!on || !from) return 'Not in the library: ' + String(m && (on ? m.from : m.on));
        if (on === from) return 'A mashup needs two different songs.';
        for (const s of [on, from]) if (s.unsplit) return s.title + ' is not split into stems, so it cannot be part of a mashup.';
        if (!stems.length) return 'Say which stems: ' + STEMS.join(', ') + '.';
        const i = songs.findIndex((s) => s.name === on.name);
        if (i < 0) return on.title + ' is not in titles.';
        const apart = on.bpm && from.bpm && on.confidence > 0.6 && from.confidence > 0.6 ? Math.abs(Math.log2(beat(on.bpm) / beat(from.bpm))) : 0;
        if (Math.min(apart, 1 - apart) > Math.log2(1.125)) return `${on.title} (${Math.round(on.bpm)} BPM) and ${from.title} (${Math.round(from.bpm)} BPM) are too far apart in tempo.`;
        const s = songs[i], names = stems.length > 1 ? stems.slice(0, -1).join(', ') + ' and ' + stems[stems.length - 1] : stems[0];
        songs[i] = Object.assign({}, s, { title: `${s.title} + ${names} of ${from.title}`, plain: s.plain || s.title, guests: [...(s.guests || []), { song: from, stems }] });
      }
      if (!this.host.check) return null;
      const with_ = songs.filter((s) => s.guests), no = await this.host.check(with_), k = no.findIndex(Boolean);
      return k < 0 ? null : `${with_[k].title}: ${no[k]}.`;
    }

    // The songs overlapped: the host renders them and says when they play.
    async _mix(songs, seconds) {
      const s = this.set = { songs, i: -1, phase: 'prepare', mix: null };
      s.mix = this.host.mix(songs, { seconds, note: (k, why) => { if (this.set === s) { songs[k] = Object.assign({}, songs[k], { title: songs[k].plain, guests: null }); this.note(`${songs[k].title} plays as it is: ${why}.`); } } });
      this.host.changed();
      try {
        await s.mix.start();
        if (this.set !== s) return;
        s.i = 0; s.phase = 'mix'; this.host.changed();
      } catch (e) {
        if (this.set !== s) return;
        s.mix.cancel();
        const mashed = songs.some((x) => x.guests);
        this.note(mashed ? 'Could not make the mashup (' + (e.message || e) + '), so the songs play as they are.' : 'Could not overlap these songs (' + (e.message || e) + '), so they follow each other.');
        this.set = { songs: songs.map((x) => (x.guests ? Object.assign({}, x, { title: x.plain, guests: null }) : x)), i: -1, seconds }; this._next();
      }
    }

    // The level to 0 or 1 in steps, for a mix (which has no fades of its own to work out from the position).
    async _ramp(to, ms) {
      const from = this._gain, n = Math.ceil(ms / 40);
      for (let i = 1; i <= n; i++) { this._setGain(from + (to - from) * i / n); await new Promise((r) => setTimeout(r, 40)); }
    }
    async _fadeOut(text) {
      const s = this.set;
      s.phase = 'out'; await this._ramp(0, 1500);
      if (this.set !== s) return;
      this.host.pause(); await new Promise((r) => setTimeout(r, 300));
      if (this.set === s) this.end(text);
    }
    async _skipMix(s) {
      s.phase = 'skip'; await this._ramp(0, 500);
      if (this.set !== s) return;
      const went = s.mix.skip();
      await new Promise((r) => setTimeout(r, went ? 700 : 50));
      if (this.set !== s) return;
      s.phase = 'mix'; this._tick(); await this._ramp(1, 500);
      if (!went && this.set === s) this.note('The next song is still being prepared.');
    }

    skip() {
      const s = this.set;
      if (!s) return { error: 'No set is playing.' };
      if (s.mix) {
        if (s.phase === 'prepare') return { error: 'The mix is still being prepared.' };
        if (s.phase !== 'mix') return { ok: 'on its way' };
        if (s.i + 1 >= s.songs.length) { this._fadeOut('The set is over.'); return { ok: 'that was the last song' }; }
        this._skipMix(s);
        return { ok: 'next: ' + s.songs[s.i + 1].title };
      }
      const pos = this.host.now().position;
      if (s.phase === 'play') {
        // Out over two seconds from here, from whatever level it is at now.
        const g = gainAt(s.plan, pos);
        s.plan = { start: s.plan.start, in: 0, end: pos + 2 * g, out: 2 };
      } else this._next();
      return { ok: s.songs[s.i + 1] ? 'next: ' + s.songs[s.i + 1].title : 'that was the last song' };
    }

    // The set is over; whatever plays goes on at the user's own level.
    end(text) {
      if (!this.set) return;
      if (this.set.mix) this.set.mix.cancel();
      this.set = null;
      clearInterval(this._timer); this._timer = null;
      this._setGain(1);
      if (text) this.note(text); else this.host.changed();
    }

    _next() {
      const s = this.set;
      s.i++;
      if (s.i >= s.songs.length) {
        this.host.pause();
        setTimeout(() => { if (!this.set) this._setGain(1); }, 400);       // once it is quiet
        this.set = null; clearInterval(this._timer); this._timer = null;
        this.note('The set is over.');
        return;
      }
      this._setGain(0);
      const song = s.songs[s.i];
      s.phase = 'load'; s.at = Date.now();
      s.plan = plan(song, s.i === 0, s.seconds);
      this.host.play(song.name);
      this.host.changed();
    }

    _tick() {
      const s = this.set;
      if (!s) return;
      try {
        if (s.mix) {
          if (s.phase !== 'mix') return;
          const m = s.mix.now();
          if (m.over) { this.host.pause(); this.end('The set is over.'); }
          else if (!m.mine) this.end('Another song was picked, so the mix stopped here.');
          else if (m.i !== s.i) { s.i = m.i; this.host.changed(); }
          return;
        }
        const n = this.host.now(), song = s.songs[s.i], here = n.song === song.name, waited = Date.now() - s.at;
        if (s.phase === 'load') {
          if (here && n.playing && n.position < 5 && waited > 500) {
            if (s.plan.start > 0) { this.host.seek(s.plan.start); s.phase = 'seek'; s.at = Date.now(); }
            else s.phase = 'play';
          } else if (waited > LOAD_MS) { this.note(song.title + ' did not start, so it was left out.'); if (this.set === s) this._next(); }
          return;
        }
        if (!here) { this.end('Another song was picked, so the mix stopped here.'); return; }
        if (s.phase === 'seek') { if (waited > 600) s.phase = 'play'; return; }
        if (n.position >= s.plan.end) { this._next(); return; }
        this._setGain(gainAt(s.plan, n.position));
      } catch (e) { this.end('The mix stopped: ' + (e.message || e)); }
    }

    _setGain(g) {
      g = Math.round(g * 1000) / 1000;
      if (g === this._gain) return;
      this._gain = g; this.host.gain(g);
    }
  }

  const api = { DJ, plan, gainAt, MODELS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else window.SSDJ = api;
})();
