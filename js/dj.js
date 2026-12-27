// The DJ you chat with: Gemini picks songs from the library, this file plays them as a set. One file for
// both rigs: the bridge requires it (songs play in Pd), the web app loads it (songs play in the page).
// The chat window is djui.js.
//
//   const dj = new SSDJ.DJ(host);   dj.view()
//   dj.handle({ say | play | skip | stop | clear | add: [titles], mashups | take: id | drop: id | more })
//     add: after the song that plays, without stopping it; take, drop, more: the suggestions (djscout.js)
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
//       now() also says { into: { k, x, beat, bars }: song k is coming in, x 0..1; next: { in: seconds, over, beat, bars };
//       left: seconds to the end, in the last song; room: seconds left to change what follows, or null }
//     options after: that mix goes on differently, songs[0] being the one of it that plays. join: songs[0] is the
//     ordinary song that plays now. start() then rejects with .late if there was not enough time.
//   facts()          optional: { of(name) -> djmash.js facts or null, done, total }      ideas(), off()   optional: djscout.js
//   brain(), ask(text)   optional: somebody other than Gemini who answers: handle({ answer: text }) in reply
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
  const LOAD_MS = 60000, BRAIN_MS = 120000, VIEW_MS = 1000;
  const node = typeof module !== 'undefined' && module.exports, S = node ? require('./djscout.js') : window.SSDJScout, MIX = node ? require('./djmix.js') : window.SSDJMix, T = node ? require('./djmatch.js') : window.SSDJMatch;
  const KEYS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const time = (s) => (s === null || s === undefined ? '?' : Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'));

  const PROMPT = `You are the DJ inside SpatialStage, chatting with its user. You choose songs from the user's own library and play them with your tools.

Facts:
- The library is listed below: title | BPM | length | energy | vocals. "?" means not analysed yet. Use only titles from it, exactly as written. A BPM under 90 is often half the real tempo (68 can be 136).
- You cannot hear the songs. Never describe how a song sounds or guess its genre as if you knew; you may say a choice is based on the title or artist.
- The songs of a set overlap like a DJ mix: matched in tempo and on the beat where both have a steady kick and their BPM are within 8% of each other, with drums and bass changing over on a bar line; otherwise a plain crossfade. Preparing it takes from some seconds to a minute; what is playing goes on until then. So right after play_set, say the mix is coming, not that it plays.
- add_next puts songs or a mashup after the one that plays, which goes on. Use it when the user wants something next, or added.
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
    { name: 'add_next', description: 'Mix these songs in after the one that is playing now, without stopping it. The rest of the set comes after them.', parameters: null },
    { name: 'skip_song', description: 'Fade to the next song of the set that is playing.' },
    { name: 'stop_music', description: 'End the set and pause the music.' },
    { name: 'now_playing', description: 'What is playing, how far in, and what is left of the set.' },
    { name: 'inspect_song', description: 'BPM, length and when each stem of one song plays.', parameters: { type: 'OBJECT', properties: { title: str('Title as in the library.') }, required: ['title'] } },
  ];

  { const p = TOOLS[0].parameters.properties; TOOLS[1].parameters = { type: 'OBJECT', properties: { titles: p.titles, mashups: p.mashups }, required: ['titles'] }; }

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
      this.adding = null;     // the songs being mixed in behind the one that plays (see add)
      this.waiting = [];      // and those that come after them
      this.played = new Set(); this.hidden = new Set(); this.tips = []; this._tipsFor = null; this._songs = [];
      if (this.host.facts) { const t = setInterval(() => this._watch(), VIEW_MS); if (t.unref) t.unref(); }
    }

    view() {
      const s = this.set;
      const v = { log: this.log, busy: this.busy, set: s && { titles: s.songs.map((x) => x.title), i: s.i, preparing: s.phase === 'prepare' } };
      if (!this.host.facts) return v;
      const f = this.host.facts();
      return Object.assign(v, { now: this._nowView(), adding: [...(this.adding || []), ...this.waiting].map((x) => x.title), tips: this.tips, scan: { done: f.done, total: f.total }, brain: !!(this.host.brain && this.host.brain()) });
    }

    /* ---- what plays on each stem, and what could come next ---- */

    _nowView() {
      const n = this.host.now(), s = this.set, m = s && s.phase === 'mix' ? s.mix.now() : null;
      if (!n.playing) return null;
      const song = m ? s.songs[s.base + m.i] : this._songs.find((x) => x.name === n.song);
      if (!song) return null;
      const f = this.host.facts().of(song.name), has = (x) => { const q = x && this.host.facts().of(x.name); return (i) => !q || q.stems[i] >= 0.02; };
      const who = (x, i) => { const g = (x.guests || []).filter((q) => q.stems.includes(STEMS[i])).pop(), from = g ? g.song : x; return from.unsplit ? (STEMS[i] === 'other' ? x.plain || x.title : null) : has(from)(i) ? (g ? g.song.title : x.plain || x.title) : null; };
      const into = m && m.into, a = into && s.songs[s.base + into.k - 1], b = into && s.songs[s.base + into.k];
      const stems = STEMS.map((stem, i) => {
        if (!a || !b) return { stem, from: who(song, i), to: null, x: 0 };
        const g = MIX.gains(into, i, clamp(into.x, 0, 1)), x = g[1] / (g[0] + g[1] || 1);
        return { stem, from: who(a, i), to: who(b, i), x: Math.round(x * 100) / 100 };
      });
      const r = (v) => (v === null || v === undefined ? null : Math.round(v)), nx = m && m.next, nextSong = m ? s.songs[s.base + m.i + 1] : s && s.songs[s.i + 1], g = f && (f.steady || f.in || f.out);
      return { title: song.title, bpm: g ? Math.round(60 / g.P) : song.bpm ? Math.round(song.bpm) : null, key: f && f.key && f.key.confidence >= 0.1 ? `${KEYS[f.key.root]} ${f.key.minor ? 'minor' : 'major'} (${T.camelot(f.key)})` : null, mixing: !!into, stems,
        next: nextSong ? { title: nextSong.title, in: nx ? r(nx.in) : null, over: nx ? r(nx.over) : null, beat: nx ? nx.beat : null, bars: nx ? nx.bars : null } : null, room: m ? r(m.room) : null, left: m ? r(m.left) : null };
    }

    // Once a second: the clock of the window, and new suggestions when another song plays.
    async _watch() {
      const n = this.host.now();
      if (!n.playing && !this._was) {                 // quiet: ideas for a first song, once
        if (!this.tips.length && this.host.facts().done && !(Date.now() - this._looked < 10000)) { this._looked = Date.now(); await this.think(); }
        return;
      }
      this._was = n.playing;
      const s = this.set, on = s && s.i >= 0 && s.songs[s.i] ? s.songs[s.i].name : n.song;
      if (on !== this._tipsFor) await this.think();
      if (this.host.watched ? this.host.watched() : true) this.host.changed();
    }

    // soft: more is known about the songs; suggestions already on show stay as they are.
    async think(soft) {
      if (!this.host.facts) return;
      if (soft && this.tips.length >= 4) { this.host.changed(); return; }
      const all = this._songs = await this.host.songs(), s = this.set, name = s && s.i >= 0 && s.songs[s.i] ? s.songs[s.i].name : this.host.now().song;
      this._tipsFor = name;
      const now = all.find((x) => x.name === name) || null;
      if (now && this.host.now().playing) this.played.add(now.name);
      if (this.played.size > all.length / 2) this.played = new Set([...this.played].slice(-Math.floor(all.length / 4)));
      const coming = [...(s ? s.songs : []), ...(this.adding || []), ...this.waiting].map((x) => x.name);
      const can = this.host.mix ? all : all.map((x) => Object.assign({}, x, { unsplit: true }));       // no mashups on a phone
      this.tips = S.suggest({ now, songs: can, facts: this.host.facts().of, played: new Set([...this.played, ...coming]), hidden: this.hidden, off: new Set(this.host.off ? this.host.off() : []), ideas: this.host.ideas ? this.host.ideas() : [] });
      this.host.changed();
    }

    async _tip(id, take) {
      const t = this.tips.find((x) => x.id === id);
      if (!t) return;
      if (!take) this.hidden.add(id);
      this.tips = this.tips.filter((x) => x !== t); this.host.changed();
      if (take) { const r = await this.add([t.on], t.from ? [{ on: t.on, from: t.from, stems: t.stems }] : null); if (r.error) this.note(r.error); }
      await this.think();
    }

    /* ---- songs behind the one that plays ---- */

    async add(titles, mashups) {
      const all = this._songs = await this.host.songs(), { songs, missing, error } = await this._pick(all, titles, mashups);
      if (error) return { error };
      const n = this.host.now(), s = this.set, extra = missing.length ? { not_in_library: missing } : {}, ok = { comes_next: songs.map((x) => x.title) };
      const cur = !s && n.playing ? all.find((x) => x.name === n.song) : null;
      if (!s && !cur && !this.adding) { const r = this._begin(songs, 0, true); return Object.assign(r, extra); }
      if (s && s.phase !== 'prepare' && !s.mix && !songs.some((x) => x.guests)) {                    // songs that follow each other
        const at = s.i + 1 + (s.picked || 0); s.songs.splice(at, 0, ...songs); s.picked = (s.picked || 0) + songs.length; this.host.changed(); return Object.assign(ok, extra);
      }
      this.waiting.push(...songs); this.host.changed();
      if (!this.adding) this._mixIn(cur).catch((e) => { this.adding = null; this.note('Could not add it: ' + (e.message || e)); });
      return Object.assign({ being_mixed_in: songs.map((x) => x.title), after: s ? (s.songs[Math.max(0, s.i)] || {}).title : cur ? cur.title : null }, extra);
    }

    // Takes what is waiting, a batch at a time, and has the mix go on with it.
    async _mixIn(cur) {
      const pause = () => new Promise((r) => setTimeout(r, 250));
      while (this.waiting.length) {
        const s = this.set, batch = this.adding = this.waiting.splice(0);
        const note = (list) => (k, why) => { const x = list[k]; if (x.guests) { list[k] = Object.assign({}, x, { title: x.plain, guests: null }); this.note(`${x.plain} plays as it is: ${why}.`); } };
        this.host.changed();
        if (!s) {
          // An ordinary song plays: the mix takes over from it in the middle.
          if (!cur || !this.host.mix || this.host.now().song !== cur.name) { this.adding = null; this._begin(batch, 0, true); continue; }
          const list = [cur, ...batch], mix = this.host.mix(list, { seconds: 0, join: true, note: note(list) });
          this._joining = mix;
          try {
            await mix.start();
            this._joining = null; this.adding = null;
            this.set = { songs: list, i: 0, base: 0, phase: 'mix', mix, picked: batch.length, seconds: 0 };
          } catch (e) {
            this._joining = null; mix.cancel(); this.adding = null;
            if (this._called === mix) { this._called = null; continue; }
            if (this.set) continue;
            const n = this.host.now();
            if (n.playing && n.song === cur.name) {
              // Not in time, or not possible: it follows when this song ends.
              const p = plan(cur, true, 0); this.set = { songs: [cur, ...batch.map((x) => (x.guests ? Object.assign({}, x, { title: x.plain, guests: null }) : x))], i: 0, seconds: 0, phase: 'play', at: Date.now(), plan: Object.assign(p, { in: 0, end: Math.max(p.end, n.position + 3) }), picked: batch.length };
              this.note(`Could not mix it in (${e.message || e}), so it follows when this song ends.`);
            } else this.note('Nothing was added: ' + (e.message || e) + '.');
          }
          this._startTimer(); await this.think();
          continue;
        }
        // Behind the song of the set that plays, or behind the next one if this one is as good as over.
        for (;;) {
          if (this.set !== s) { this.adding = null; if (s.over && !this.set) this.waiting.unshift(...batch); break; }       // over: they are next. Otherwise the user wanted something else.
          if (!s.mix && s.phase !== 'prepare') {                                          // songs that follow each other
            const plain = batch.map((x) => { if (x.guests) this.note(`${x.plain} plays as it is: this set is not mixed.`); return x.guests ? Object.assign({}, x, { title: x.plain, guests: null }) : x; });
            s.songs.splice(s.i + 1 + (s.picked || 0), 0, ...plain); s.picked = (s.picked || 0) + plain.length; this.adding = null; await this.think(); break;
          }
          const room = s.mix && s.phase === 'mix' ? s.mix.now().room : null;
          if (!s.mix || !(room > 0)) { await pause(); continue; }
          const i = s.i, at = s.picked || 0, list = [s.songs[i], ...s.songs.slice(i + 1, i + 1 + at), ...batch, ...s.songs.slice(i + 1 + at)];
          const mix = this.host.mix(list, { seconds: s.seconds, after: s.mix, note: note(list) });
          this._joining = mix;
          try {
            await mix.start(); this._joining = null;
            if (this.set !== s) { mix.cancel(); continue; }
            s.songs = [...s.songs.slice(0, i), ...list]; s.base = i; s.mix = mix; s.picked = at + batch.length; this.adding = null;
            await this.think(); break;
          } catch (e) {
            this._joining = null; mix.cancel();
            if (this.set !== s) continue;
            if (!e.late) { this.adding = null; this.note('Could not mix it in (' + (e.message || e) + ').'); break; }
            await pause();
          }
        }
      }
      this.adding = null; this.host.changed();
    }
    // Forget what was to be mixed in.
    _callOff() { this.waiting = []; if (this._joining) { this._called = this._joining; this._joining.cancel(); this._joining = null; } }

    async handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.clear) { this.run++; this.busy = false; this.log = []; this.turns = []; if (this._answer) this._answer(''); this.host.changed(); }
      if (typeof m.answer === 'string' && this._answer) this._answer(m.answer.slice(0, 2000));
      if (m.note && typeof m.note === 'string') this.note(m.note.slice(0, 2000), 'dj');
      if (m.take) await this._tip(m.take, true);
      if (m.drop) await this._tip(m.drop, false);
      if (m.more) { this.tips.forEach((t) => this.hidden.add(t.id)); await this.think(); if (!this.tips.length) { this.hidden.clear(); await this.think(); } }
      if (Array.isArray(m.add)) { const r = await this.add(m.add, m.mashups); if (r.error) this.note(r.error); }
      if (m.skip) this.skip();
      if (m.stop) {
        const s = this.set; this._callOff();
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
        const answer = (this.host.brain && this.host.brain() ? await this._askBrain(text) : null) || (run === this.run ? await this._ask(text, run) : '');
        if (run === this.run) this.note(answer, 'dj');
      } catch (e) {
        if (run === this.run) { this.turns = before; this.note(e.message || String(e)); }
      }
      if (run === this.run) { this.busy = false; this.host.changed(); }
    }

    // Whoever listens in place of Gemini. null: no answer in time, or gone.
    _askBrain(text) {
      return new Promise((resolve) => {
        const t0 = Date.now(), done = (a) => { clearInterval(t); this._answer = null; resolve(a); };
        const t = setInterval(() => { if (!this.host.brain() || Date.now() - t0 > BRAIN_MS) { this.note('Claude is not answering, so Gemini does.'); done(null); } }, 500);
        this._answer = done; this.host.ask(text);
      });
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
        if (name === 'add_next') return await this.add(a.titles, a.mashups);
        if (name === 'skip_song') return this.skip();
        if (name === 'stop_music') { this._callOff(); this.end(); this.host.pause(); return { ok: 'paused' }; }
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
      const { songs, missing, error } = await this._pick(await this.host.songs(), titles, mashups);
      if (error) return { error };
      this._callOff();
      return Object.assign(this._begin(songs, Math.max(0, Number(seconds) || 0), overlap), missing.length ? { not_in_library: missing } : {});
    }

    async _pick(all, titles, mashups) {
      const songs = [], missing = [];
      for (const t of (Array.isArray(titles) ? titles : []).slice(0, 50)) { const s = this._find(all, t); if (s) songs.push(s); else missing.push(String(t)); }
      if (!songs.length) return { error: missing.length ? 'Not in the library: ' + missing.join(', ') : 'No songs given.' };
      const wrong = await this._addGuests(all, songs, mashups);
      return wrong ? { error: wrong } : { songs, missing };
    }

    _begin(songs, seconds, overlap) {
      if (this.set) { if (this.set.mix) this.set.mix.cancel(); this._setGain(1); }
      const mix = this.host.mix && (songs.some((s) => s.guests) || (overlap !== false && songs.length > 1));
      if (mix) this._mix(songs, seconds);
      else { this.set = { songs, i: -1, seconds }; this._next(); }
      this._startTimer();
      return { [mix ? 'being_prepared' : 'playing']: songs.map((s) => s.title) };
    }
    _startTimer() { if (!this._timer && this.set) this._timer = setInterval(() => this._tick(), TICK_MS); }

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
      const s = this.set = { songs, i: -1, base: 0, seconds, phase: 'prepare', mix: null };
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
    _smooth() { return !!this.host.smooth && this.host.smooth(); }
    async _skipMix(s) {
      if (this._smooth()) { if (!s.mix.skip()) this.note('The next song is still being prepared.'); else this._tick(); return; }     // the player goes over by itself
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
        if (s.i + 1 >= s.songs.length) { s.over = !!this.adding; this._fadeOut('The set is over.'); return { ok: 'that was the last song' }; }
        this._skipMix(s);
        return { ok: 'next: ' + s.songs[s.i + 1].title };
      }
      const pos = this.host.now().position;
      if (s.phase === 'play' && !this._smooth()) {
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
      s.i++; if (s.i) s.picked = Math.max(0, (s.picked || 0) - 1);
      if (s.i >= s.songs.length) {
        this.host.pause();
        setTimeout(() => { if (!this.set) this._setGain(1); }, 400);       // once it is quiet
        this.set = null; clearInterval(this._timer); this._timer = null;
        this.note('The set is over.');
        return;
      }
      const song = s.songs[s.i], smooth = this._smooth();
      if (!smooth) this._setGain(0);
      s.phase = 'load'; s.at = Date.now();
      s.plan = plan(song, s.i === 0, s.seconds);
      // The song before plays on until this one takes over: no fades to silence, and it starts where it should.
      if (smooth) { s.plan.end -= Math.min(3, s.plan.out); s.plan.smooth = true; }
      this.host.play(song.name, smooth ? s.plan.start : 0);
      this.host.changed();
    }

    _tick() {
      const s = this.set;
      if (!s) return;
      try {
        if (s.mix) {
          if (s.phase !== 'mix') return;
          const m = s.mix.now();
          if (m.over) {
            s.over = !!this.adding;                                                         // _mixIn goes on with what was added
            this.host.pause(); this.end(s.over ? '' : 'The set is over.');
          }
          else if (!m.mine) this.end('Another song was picked, so the mix stopped here.');
          else if (s.base + m.i !== s.i) { s.picked = Math.max(0, (s.picked || 0) - 1); s.i = s.base + m.i; this.host.changed(); }
          return;
        }
        const n = this.host.now(), song = s.songs[s.i], here = n.song === song.name, waited = Date.now() - s.at;
        if (s.phase === 'load') {
          if (s.plan.smooth && here && n.playing && waited > 300 && n.position >= s.plan.start - 1 && n.position < s.plan.start + 15) s.phase = 'play';
          else if (here && n.playing && !s.plan.smooth && n.position < 5 && waited > 500) {
            if (s.plan.start > 0) { this.host.seek(s.plan.start); s.phase = 'seek'; s.at = Date.now(); }
            else s.phase = 'play';
          } else if (waited > LOAD_MS) { this.note(song.title + ' did not start, so it was left out.'); if (this.set === s) this._next(); }
          return;
        }
        if (!here) { this.end('Another song was picked, so the mix stopped here.'); return; }
        if (s.phase === 'seek') { if (waited > 600) s.phase = 'play'; return; }
        if (n.position >= s.plan.end) { this._next(); return; }
        if (!s.plan.smooth) this._setGain(gainAt(s.plan, n.position));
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
