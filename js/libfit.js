// How well a song of the library goes with another one, from what is known of both: tempo, key, how alike they sound (the
// AI's fingerprint, rig only) and how much energy they have. The bridge ranks the whole library with it (/library/fit);
// the web app, which knows tempo and key only, does the same here in the page (libwin.js).
//   SSLibFit.score(ref, c, alike) -> { score 0..1, why, use }
//     ref, c: { bpm, camelot, energy, voice, dance }, any of them missing.  alike: 0..1, how much more alike c sounds than
//     the rest of the library does; null if not known.  use: the stem of c worth trying ('vocals', 'drums' or '').
//   SSLibFit.tempo(a, b)   SSLibFit.key(camelotA, camelotB)
(function () {
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const known = (v) => v !== null && v !== undefined && v !== '';
  const UNKNOWN = 0.35;      // what a part counts that is not known: below a good match, above a bad one

  // Half and double time are the same tempo for mixing, a little less so. d: log2 of how much faster b is, m: how b was counted.
  function tempo(a, b) {
    if (!(a > 0) || !(b > 0)) return null;
    let best = null;
    for (const m of [1, 2, 0.5]) { const d = Math.log2((b * m) / a); if (!best || Math.abs(d) < Math.abs(best.d) - 1e-9) best = { d, m }; }
    return { score: clamp01((0.12 - Math.abs(best.d)) / 0.1) * (best.m === 1 ? 1 : 0.85), d: best.d, m: best.m };
  }
  // The DJ's numbers for keys (djmatch.js camelot): the same, a neighbour or the other letter go together.
  function key(a, b) {
    if (!a || !b) return null;
    const n = parseInt(a, 10), m = parseInt(b, 10), same = a.slice(-1) === b.slice(-1), d = Math.min((n - m + 12) % 12, (m - n + 12) % 12);
    if (d === 0) return { score: same ? 1 : 0.85, why: same ? 'same key' : 'relative key' };
    if (d === 1 && same) return { score: 0.85, why: `${b} fits ${a}` };
    if (d === 1 || (d === 2 && same)) return { score: 0.45, why: `${b} is near ${a}` };
    return { score: 0.1, why: 'keys clash' };
  }
  function score(ref, c, alike) {
    const t = tempo(ref.bpm, c.bpm), k = key(ref.camelot, c.camelot);
    const e = ref.energy && c.energy ? clamp01(1 - Math.abs(ref.energy - c.energy) / 6) : null;
    const a = known(alike) ? alike * alike : null;      // only what sounds clearly more alike than most counts much
    let s = 0;
    for (const [v, w] of [[t && t.score, 0.32], [k && k.score, 0.26], [a, 0.3], [e, 0.12]]) s += w * (known(v) ? v : UNKNOWN);
    if (t && t.score === 0) s *= 0.7;                    // the song plays at its own speed: tempos far apart do not mix
    if (k && k.score <= 0.1) s *= 0.85;
    const why = [];
    if (t) {
      const pct = (Math.pow(2, t.d) - 1) * 100, how = Math.abs(pct) < 1.5 ? 'same tempo' : Math.abs(pct) < 9 ? `tempo ${pct > 0 ? '+' : ''}${Math.round(pct)}%` : 'other tempo';
      why.push(t.m === 1 ? how : `${how} (${t.m === 2 ? 'half' : 'double'} time)`);
    }
    if (k) why.push(k.why);
    if (known(alike)) why.push(alike > 0.95 ? 'sounds alike' : alike > 0.75 ? 'similar sound' : '');
    if (ref.energy && c.energy) why.push(c.energy - ref.energy >= 3 ? 'more energy' : ref.energy - c.energy >= 3 ? 'calmer' : '');
    let use = '';
    if (known(c.voice) && known(ref.voice)) {
      if (c.voice > 0.65 && ref.voice < 0.4) use = 'vocals';
      else if (c.voice < 0.4 && ref.voice > 0.65 && c.dance > 0.6) use = 'drums';
    }
    if (!use && known(c.dance) && known(ref.dance) && c.dance > 0.75 && ref.dance < 0.5) use = 'drums';
    return { score: clamp01(s), why: why.filter(Boolean).join(' · '), use };
  }

  const api = { score, tempo, key };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof self !== 'undefined') self.SSLibFit = api;
})();
