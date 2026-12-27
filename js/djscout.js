// What the DJ could play next, worked out from facts about the songs (djmash.js facts): no listening, no internet, so it
// can be asked at any moment. One file for both rigs, used by dj.js.
//
//   suggest({ now, songs, facts(name), played, ideas, n, skip }) -> [{ id, title, why, by, on, from, stems }]
//     now      the song that plays (as in songs), or null     songs    [{ name, title, unsplit }]
//     played   names not to offer (played, or already coming)  hidden   ids the user does not want
//     off      stems (a Set) for which nothing is looked for: no mashups with these
//     ideas    [{ on, from, stems, why } | { after, play, why }]: thought of by somebody, in titles; first if they fit
//     on       name of the song to play; from, stems: for a mashup, whose stems go on it
(function () {
  'use strict';
  const M = typeof module !== 'undefined' && module.exports ? require('./djmix.js') : window.SSDJMix, H = typeof module !== 'undefined' && module.exports ? require('./djmash.js') : window.SSDJMash;
  const CLEAR = 0.3;                                 // a stem this loud beside the whole song carries a mashup
  const bpm = (g) => Math.round(60 / g.P);

  // How two keys go together: 0 the same or relative, 1 neighbours, 2 not, null not known.
  function keys(a, b, by = 0) {
    if (!a || !b || a.confidence < 0.1 || b.confidence < 0.1) return null;
    const home = (k) => k.root + (k.minor ? 3 : 0), d = (((home(a) - home(b) - by) % 12) + 12) % 12;
    return d === 0 ? 0 : d === 5 || d === 7 ? 1 : 2;
  }
  const KEY = ['same key', 'keys that go together'];

  // Song b after song a: { score, beat, why }.
  function follow(a, b) {
    const apart = a && a.out && b.in ? Math.abs(Math.log(a.out.P / b.in.P)) : 9, beat = apart <= 2 * M.MAX_SHIFT, k = a ? keys(a.key, b.key) : null;
    const loud = a && a.rms && b.rms ? Math.abs(Math.log2(a.rms / b.rms)) : 0;
    const score = (beat ? 1 - apart * 5 : a ? 0.15 : 0.5) - (k === null ? 0.15 : [0, 0.05, 0.3][k]) - 0.12 * Math.min(2, loud);
    const why = [];
    if (beat) why.push(bpm(a.out) === bpm(b.in) ? `also ${bpm(b.in)} BPM` : `${bpm(a.out)} to ${bpm(b.in)} BPM`, 'on the beat');
    else if (a) why.push(b.in && a.out ? `${bpm(a.out)} to ${bpm(b.in)} BPM, too far apart to mix on the beat: a plain fade` : 'no steady beat to mix on: a plain fade');
    else if (b.in) why.push(bpm(b.in) + ' BPM');
    if (k !== null && k < 2) why.push(KEY[k]);
    return { score, beat, why };
  }

  // Stems of g on song b: { score, why } or null if they do not go together.
  function over(b, g, stems) {
    let r; try { r = H.fit(b.steady, g.steady); } catch (e) { return null; }
    if (stems.some((s) => !(g.stems[M.STEMS.indexOf(s)] >= 0.05))) return null;
    const by = stems.some((s) => s !== 'drums') ? H.shiftFor(b.key, g.key) : 0, k = stems.some((s) => s !== 'drums') ? keys(b.key, g.key, by) : 0, change = Math.abs(Math.log(r.r));
    if (k === 2) return null;
    const why = [change < 0.004 ? 'the same tempo' : `tempo changed by ${Math.max(1, Math.round((Math.exp(change) - 1) * 100))}%`];
    if (k !== null && stems.some((s) => s !== 'drums')) why.push(by ? `key moved by ${Math.abs(by) === 1 ? 'a semitone' : 'two semitones'}` : KEY[k]);
    return { score: 1 - change * 5 - 0.12 * Math.abs(by) - (k === null ? 0.2 : k * 0.05) - (r.f === 1 ? 0 : 0.35), why };
  }

  const names = (stems) => (stems.length > 1 ? stems.slice(0, -1).join(', ') + ' and ' + stems[stems.length - 1] : stems[0]);

  function suggest({ now, songs, facts, played = new Set(), hidden = new Set(), off = new Set(), ideas = [], n = 4 }) {
    const all = songs.map((s) => ({ s, f: facts(s.name) })).filter((x) => x.f), a = now && facts(now.name);
    const free = all.filter((x) => !(now && x.s.name === now.name) && !played.has(x.s.name));
    const find = (t) => { const q = String(t || '').toLowerCase(); return all.find((x) => x.s.title.toLowerCase() === q || x.s.name.toLowerCase() === q); };
    const out = [], used = new Set(), guests = new Set();
    const put = (kind, x, g, stems, why, by) => {
      const id = [x.s.name, g ? g.s.name : '', stems ? stems.join('+') : ''].join('|');
      if (hidden.has(id) || used.has(x.s.name) || (g && guests.has(g.s.name))) return false;
      used.add(x.s.name); if (g) guests.add(g.s.name);
      out.push({ id, kind, title: g ? `${x.s.title} + ${names(stems)} of ${g.s.title}` : x.s.title, why, by, on: x.s.name, from: g ? g.s.name : null, stems: stems || null });
      return true;
    };
    // Somebody's ideas, as long as they work from here.
    const good = [];
    for (const i of Array.isArray(ideas) ? ideas : []) {
      const x = find(i.play || i.on), g = i.from ? find(i.from) : null;
      if (!x || !free.includes(x) || (i.from && !g) || (i.after && !(now && find(i.after) && find(i.after).s.name === now.name))) continue;
      const stems = g ? M.STEMS.filter((s) => (i.stems || []).includes(s)) : null, f = follow(a, x.f), o = g ? stems.length && over(x.f, g.f, stems) : null;
      if (g && (!o || stems.some((s) => off.has(s)))) continue;
      if (a && !f.beat && !i.after) continue;
      good.push({ x, g, stems, score: f.score + (i.after ? 1 : 0) + (o ? o.score / 2 : 0), why: i.why ? String(i.why).slice(0, 200) : [...(o ? o.why : f.why)].join(', ') });
    }
    good.sort((p, q) => q.score - p.score);
    for (const i of good) if (out.length < Math.ceil(n / 2)) put(i.g ? 'mashup' : 'next', i.x, i.g, i.stems, i.why, 'claude');

    const next = free.map((x) => Object.assign({ x }, follow(a, x.f))).sort((p, q) => q.score - p.score);
    // Voices: over the songs that would follow best anyway.
    const voices = off.has('vocals') ? [] : all.filter((x) => x.f.steady && x.f.stems[0] >= CLEAR && !x.s.unsplit), mash = [];
    for (const b of next.filter((x) => x.x.f.steady && !x.x.s.unsplit && (x.beat || !a || !a.out)).slice(0, 25)) for (const g of voices) {
      if (g === b.x || hidden.has([b.x.s.name, g.s.name, 'vocals'].join('|'))) continue;
      const o = over(b.x.f, g.f, ['vocals']); if (!o) continue;
      mash.push({ x: b.x, g, score: b.score * 0.5 + o.score * 0.5 + 0.15 * Math.min(1, g.f.stems[0]) - (b.x.f.stems[0] < 0.1 ? 0 : 0.05) - (played.has(g.s.name) ? 0.3 : 0), why: [...o.why, ...(a ? [`comes in ${b.beat ? 'on the beat' : 'with a fade'}`] : [])].join(', ') });
    }
    mash.sort((p, q) => q.score - p.score);
    const wantMash = Math.floor(n / 2);
    for (const m of mash) if (out.filter((o) => o.kind === 'mashup').length < wantMash) put('mashup', m.x, m.g, ['vocals'], m.why, 'rig');
    for (const m of next) if (out.length < n) put('next', m.x, null, null, m.why.join(', '), 'rig');
    return out;
  }

  const api = { suggest, follow, over, keys };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else window.SSDJScout = api;
})();
