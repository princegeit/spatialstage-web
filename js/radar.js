// What both pages' radars have in common (the rig loads this from /shared/radar.js): where the stem
// names go, and dragging.
//
// Names: stems that share a spot (every stem parks at 0 deg after Arm None) or sit close together must not
// print on top of each other. Each label gets its natural spot beside its dot; labels whose boxes
// collide are merged into a group, drawn as a vertical list at the sides of the ring or as one
// coloured line (two if it would not fit) at the front and back, where there is width but no height
// to spare.
//
//   SSRadar.labels(items, { cx, cy, ring, width }) -> lines: [{ x, y, anchor, spans: [{ stem, text }] }]
//   items: [{ stem, a, name, short }], a = degrees, 0 at the top, clockwise; short names are used where
//   a row of full ones would be wider than `width`
//
// Dragging: a dot goes where it is dragged; with a mouse, dragging the empty space inside the ring turns
// every armed stem together, like the rotate slider. A finger has to start on a dot, so that the radar (a
// phone's whole first screen) can still be used to scroll.
//
//   SSRadar.drag(svg, { cx, cy, ring,
//     dots()            the dots that can be dragged: [{ stem, a }]
//     canTurn()         whether there is anything to turn together
//     start(stem)       a drag begins (null: the group)      end()
//     place(stem, deg)  it is here now                       turn(deg)  by this much more
//   })
(function () {
  'use strict';
  // Metrics for 11px bold, measured with getBBox: 5.7-6.3 units per character (6.4 keeps a margin);
  // the line box runs from 11.6 above the baseline to 2.9 below it.
  const CHAR_W = 6.4, LINE_H = 14.6;
  const RAD = Math.PI / 180;
  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180;
  const deg = (a) => Math.round(a) + '°';
  const hit = (p, q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];

  function lineBox(line) {
    const w = line.spans.reduce((n, s) => n + s.text.length, 0) * CHAR_W;
    const x0 = line.anchor === 'start' ? line.x : line.anchor === 'end' ? line.x - w : line.x - w / 2;
    return [x0 - 1, line.y - 11.6, x0 + w + 1, line.y + 2.9];
  }

  // Lines for one group of { stem, a, name }: a lone stem sits beside its dot; a crowd becomes a list
  // (sides) or one or two lines (front / back).
  function layoutGroup(g, geo) {
    const at = (a, r) => [geo.cx + r * Math.sin(a * RAD), geo.cy - r * Math.cos(a * RAD)];
    const R = geo.ring + 22, span = (l, text) => ({ stem: l.stem, text }), full = (l) => l.name + ' ' + deg(l.a);
    if (g.length === 1) {
      const a = wrap180(g[0].a), [lx, ly] = at(a, R);
      const near = Math.abs(a) < 8 || Math.abs(Math.abs(a) - 180) < 8;
      return [{ x: lx, y: ly + 4, anchor: near ? 'middle' : Math.sin(a * RAD) >= 0 ? 'start' : 'end', spans: [span(g[0], full(g[0]))] }];
    }
    // Circular mean of the group's angles.
    let sx = 0, sy = 0;
    for (const l of g) { sx += Math.sin(l.a * RAD); sy += Math.cos(l.a * RAD); }
    const m = Math.atan2(sx, sy) / RAD, [mx, my] = at(m, R);
    if (Math.abs(Math.sin(m * RAD)) > 0.55) {
      // A list reading top to bottom in the same order as the dots, kept inside the drawing.
      const sorted = g.slice().sort((p, q) => at(p.a, geo.ring)[1] - at(q.a, geo.ring)[1]);
      let top = my + 4 - (sorted.length - 1) * LINE_H / 2;
      top = Math.max(12, Math.min(top, 2 * geo.cy - 4 - (sorted.length - 1) * LINE_H));
      return sorted.map((l, i) => ({ x: mx, y: top + i * LINE_H, anchor: Math.sin(m * RAD) >= 0 ? 'start' : 'end', spans: [span(l, full(l))] }));
    }
    // Front or back: left to right in the same order as the dots, with one shared degree reading when
    // they all sit at the same angle.
    const sorted = g.slice().sort((p, q) => at(p.a, geo.ring)[0] - at(q.a, geo.ring)[0]);
    const same = sorted.every((l) => Math.round(l.a) === Math.round(sorted[0].a));
    const perLine = sorted.length > 6 ? Math.ceil(sorted.length / 2) : sorted.length > 3 && !same ? Math.ceil(sorted.length / 2) : sorted.length;
    const rows = [];
    for (let i = 0; i < sorted.length; i += perLine) rows.push(sorted.slice(i, i + perLine));
    // Front groups grow upward from the ring, back groups downward.
    const y0 = my + 4 + (Math.cos(m * RAD) >= 0 ? -(rows.length - 1) * LINE_H : 0);
    return rows.map((row, r) => {
      const last = r === rows.length - 1, line = { x: mx, y: y0 + r * LINE_H, anchor: 'middle' };
      const spans = (text) => row.map((l, i) => span(l, (i ? '  ' : '') + text(l, i)));
      line.spans = spans((l, i) => (same ? l.name + (last && i === row.length - 1 ? ' ' + deg(l.a) : '') : full(l)));
      const b = lineBox(line);
      if (geo.width && b[2] - b[0] > geo.width) line.spans = spans((l) => l.short || l.name);
      return line;
    });
  }

  // Start with every stem on its own; while any two groups' lines touch, merge them and lay the merged
  // group out again.
  function labels(items, geo) {
    const groups = items.map((it) => [it]);
    for (;;) {
      const laid = groups.map((g) => layoutGroup(g, geo)), boxes = laid.map((lines) => lines.map(lineBox));
      let pair = null;
      for (let i = 0; i < boxes.length && !pair; i++) for (let j = i + 1; j < boxes.length && !pair; j++) {
        if (boxes[i].some((p) => boxes[j].some((q) => hit(p, q)))) pair = [i, j];
      }
      if (!pair) return [].concat(...laid);
      groups[pair[0]] = groups[pair[0]].concat(groups[pair[1]]);
      groups.splice(pair[1], 1);
    }
  }

  const DOT_HIT = 20;          // how near a dot counts as on it (in the drawing's units)
  function drag(svg, o) {
    const point = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
    const angle = (p) => wrap180(Math.atan2(p.x - o.cx, o.cy - p.y) / RAD);
    const dotAt = (p) => {
      let best = null, near = DOT_HIT;
      for (const { stem, a } of o.dots()) {
        const d = Math.hypot(p.x - (o.cx + o.ring * Math.sin(a * RAD)), p.y - (o.cy - o.ring * Math.cos(a * RAD)));
        if (d < near) { near = d; best = stem; }
      }
      return best;
    };
    let now = null;            // { id, stem, last }
    svg.addEventListener('pointerdown', (e) => {
      if (e.button > 0 || now) return;
      const p = point(e), stem = dotAt(p), r = Math.hypot(p.x - o.cx, p.y - o.cy);
      if (!stem && (e.pointerType === 'touch' || r > 122 || r < 14 || !o.canTurn())) return;
      now = { id: e.pointerId, stem, last: angle(p) };
      try { svg.setPointerCapture(e.pointerId); } catch (err) {}
      svg.classList.add('dragging');
      o.start(stem);
      e.preventDefault();
    });
    svg.addEventListener('pointermove', (e) => {
      if (!now || e.pointerId !== now.id) return;
      const a = angle(point(e));
      if (now.stem) o.place(now.stem, Math.round(a)); else o.turn(wrap180(a - now.last));
      now.last = a;
    });
    const end = (e) => {
      if (!now || e.pointerId !== now.id) return;
      now = null;
      svg.classList.remove('dragging');
      o.end();
    };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('touchstart', (e) => { if (e.touches.length === 1 && dotAt(point(e.touches[0]))) e.preventDefault(); }, { passive: false });
  }

  const api = { labels, lineBox, drag };
  if (typeof window !== 'undefined') window.SSRadar = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
