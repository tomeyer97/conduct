// Cossonay 3D Drive — signs: Swiss road signs on poles + crisp road markings (STOP lines, give-way teeth, yellow zebras)
// for ALL routes. Placements are computed at load from the routes' turns / speed lists / labels and the OSM crossing, give-way and
// stop nodes (../data/osm-nodes.json). Town names come from signs-towns.json (cached Nominatim lookups; nothing is looked up at runtime).
(() => {
  const CELL = 256, COLS = 8, PAD = 20;   // PAD: transparent gutter round every face, wide enough that the mipmaps of one face never pick up its neighbour
  const RED = '#d8141b', BLUE = '#1d4f9c', YEL = '#ffcc00', GREEN = '#0b7a3b';
  const FONT = 'Arial, "Helvetica Neue", Helvetica, sans-serif';

  // ---------- sign faces: each draws into a 100 x 100 box (stretched to the plate's real aspect on the quad) ----------
  const tri = (g, up) => {   // red-bordered warning triangle (point up) / give way (point down)
    const P = up ? [[50, 4], [97, 92], [3, 92]] : [[3, 8], [97, 8], [50, 96]];
    const path = (pts, r) => { g.beginPath(); g.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); for (let i = 1; i <= 3; i++) g.arcTo(pts[i % 3][0], pts[i % 3][1], pts[(i + 1) % 3][0], pts[(i + 1) % 3][1], r); g.closePath(); };
    path(P, 7); g.fillStyle = RED; g.fill();
    const c = [50, up ? 62.7 : 37.3], Q = P.map(p => [c[0] + (p[0] - c[0]) * 0.62, c[1] + (p[1] - c[1]) * 0.62]);
    path(Q, 3); g.fillStyle = '#fff'; g.fill();
  };
  const disc = (g, num, grey) => { g.beginPath(); g.arc(50, 50, 48, 0, 7); g.fillStyle = grey ? '#fff' : RED; g.fill(); if (grey) { g.lineWidth = 2; g.strokeStyle = '#333'; g.stroke(); }
    g.beginPath(); g.arc(50, 50, grey ? 46 : 36, 0, 7); g.fillStyle = '#fff'; g.fill();
    g.fillStyle = grey ? '#8a8a8a' : '#111'; g.font = `bold ${String(num).length > 2 ? 40 : 48}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, 50, 53);
    if (grey) { g.save(); g.beginPath(); g.arc(50, 50, 46, 0, 7); g.clip(); g.translate(50, 50); g.rotate(-Math.PI / 4); g.fillStyle = '#111'; for (const y of [-9, -3, 3, 9]) g.fillRect(-60, y - 1.2, 120, 2.4); g.restore(); } };
  const person = (g, x, y, s, col = '#111') => { g.fillStyle = col; g.strokeStyle = col; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.arc(x, y - 17 * s, 4.2 * s, 0, 7); g.fill(); g.lineWidth = 5 * s;
    g.beginPath(); g.moveTo(x, y - 11 * s); g.lineTo(x - 1 * s, y + 2 * s); g.stroke(); g.lineWidth = 3.6 * s;
    g.beginPath(); g.moveTo(x - 1 * s, y + 2 * s); g.lineTo(x - 8 * s, y + 16 * s); g.moveTo(x - 1 * s, y + 2 * s); g.lineTo(x + 7 * s, y + 16 * s);
    g.moveTo(x, y - 9 * s); g.lineTo(x - 8 * s, y - 1 * s); g.moveTo(x, y - 9 * s); g.lineTo(x + 8 * s, y - 3 * s); g.stroke(); };
  // rectangular plate filling a W x H box
  const plate = (g, fill, border, r = 8, bw = 4, W = 100, H = 100) => { g.beginPath(); g.roundRect(1, 1, W - 2, H - 2, r); g.fillStyle = border; g.fill(); g.beginPath(); g.roundRect(1 + bw, 1 + bw, W - 2 - 2 * bw, H - 2 - 2 * bw, Math.max(1, r - bw)); g.fillStyle = fill; g.fill(); };
  const fitText = (g, t, x, y, maxW, px, weight = 'bold') => { g.font = `${weight} ${px}px ${FONT}`; const w = g.measureText(t).width; g.save(); g.translate(x, y); if (w > maxW) g.scale(maxW / w, 1); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 0, 0); g.restore(); };
  // draw(g, W, H): the drawing box is W x H units with the plate's true aspect (the shorter side is 100)
  const SIGN = {
    stop: { w: 0.9, h: 0.9, draw(g) { const oct = (R) => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; g.lineTo(50 + R * Math.cos(a), 50 + R * Math.sin(a)); } g.closePath(); };
      oct(50); g.fillStyle = '#fff'; g.fill(); oct(46.5); g.fillStyle = RED; g.fill(); g.fillStyle = '#fff'; fitText(g, 'STOP', 50, 52, 74, 36); } },
    giveway: { w: 0.9, h: 0.9, draw(g) { tri(g, false); } },
    priority: { w: 0.85, h: 0.85, draw(g) { const dia = (R, c) => { g.beginPath(); g.moveTo(50, 50 - R); g.lineTo(50 + R, 50); g.lineTo(50, 50 + R); g.lineTo(50 - R, 50); g.closePath(); g.fillStyle = c; g.fill(); }; dia(49, '#222'); dia(47, '#fff'); dia(35, '#222'); dia(33.5, YEL); } },
    roundabout: { w: 0.6, h: 0.6, draw(g) { g.beginPath(); g.arc(50, 50, 49, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(50, 50, 46, 0, 7); g.fillStyle = BLUE; g.fill();
      g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 9; g.lineCap = 'butt';
      for (let i = 0; i < 3; i++) { const a0 = i * 2.094 + 0.3, a1 = a0 - 1.35; g.beginPath(); g.arc(50, 50, 24, a0, a1, true); g.stroke();   // anticlockwise flow
        const x = 50 + 24 * Math.cos(a1), y = 50 + 24 * Math.sin(a1), t = a1 - Math.PI / 2; g.save(); g.translate(x, y); g.rotate(t); g.beginPath(); g.moveTo(13, 0); g.lineTo(-3, -11); g.lineTo(-3, 11); g.closePath(); g.fill(); g.restore(); } } },
    ped: { w: 0.65, h: 0.65, draw(g) { plate(g, BLUE, '#fff', 8, 3); g.beginPath(); g.moveTo(50, 12); g.lineTo(90, 86); g.lineTo(10, 86); g.closePath(); g.fillStyle = '#fff'; g.fill();
      person(g, 50, 56, 1.15); g.fillStyle = '#111'; for (let i = 0; i < 5; i++) g.fillRect(24 + i * 11, 78, 7, 6); } },
    children: { w: 0.9, h: 0.9, draw(g) { tri(g, true); person(g, 41, 66, 0.72); person(g, 59, 69, 0.58); } },
    cross: { w: 0.9, h: 0.9, draw(g) { tri(g, true); g.strokeStyle = '#111'; g.lineWidth = 6; g.lineCap = 'butt'; g.beginPath(); g.moveTo(38, 52); g.lineTo(62, 82); g.moveTo(62, 52); g.lineTo(38, 82); g.stroke(); } },
    mway: { w: 0.9, h: 0.9, draw(g, W, H, end) { plate(g, GREEN, '#fff', 8, 3); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(34, 86); g.lineTo(44, 30); g.lineTo(47, 30); g.lineTo(46, 86); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(66, 86); g.lineTo(56, 30); g.lineTo(53, 30); g.lineTo(54, 86); g.closePath(); g.fill(); g.fillRect(14, 22, 72, 8); g.fillRect(24, 14, 6, 10); g.fillRect(70, 14, 6, 10);
      if (end) { g.strokeStyle = RED; g.lineWidth = 9; g.beginPath(); g.moveTo(10, 90); g.lineTo(90, 10); g.stroke(); } } },
    endmway: { w: 0.9, h: 0.9, draw(g) { SIGN.mway.draw(g, 100, 100, true); } },
    rbboard: { w: 1.3, h: 1.0, draw(g, W, H) { plate(g, BLUE, '#fff', 6, 3, W, H); const cx = W / 2; g.strokeStyle = '#fff'; g.lineWidth = 7; g.beginPath(); g.arc(cx, 52, 17, 0, 7); g.stroke();
      g.lineWidth = 6; g.beginPath(); g.moveTo(cx, 92); g.lineTo(cx, 69); g.moveTo(cx, 35); g.lineTo(cx, 14); g.moveTo(cx + 17, 52); g.lineTo(cx + 46, 52); g.moveTo(cx - 17, 52); g.lineTo(cx - 46, 52); g.stroke();
      g.fillStyle = '#fff'; for (const [x, y, r] of [[cx, 8, 0], [cx + 52, 52, 1], [cx - 52, 52, 3]]) { g.save(); g.translate(x, y); g.rotate(r * Math.PI / 2); g.beginPath(); g.moveTo(0, -5); g.lineTo(9, 8); g.lineTo(-9, 8); g.closePath(); g.fill(); g.restore(); } } },
  };
  function signFor(key) {
    if (SIGN[key]) return SIGN[key];
    const [t, v] = key.split(':');
    if (t === 'sp' && !/g$/.test(v)) return { w: 0.75, h: 0.75, draw: g => disc(g, v) };
    if (t === 'end' && !/g$/.test(v)) return { w: 0.75, h: 0.75, draw: g => disc(g, v, true) };
    if (t === 'sp' || t === 'end' || key === 'zone30' || key === 'endzone30') {   // rectangular plate: disc + text ("Limite générale" / "ZONE")
      const zone = /zone/.test(key), end = t === 'end' || key === 'endzone30', n = zone ? '30' : v.replace('g', '');
      return { w: 0.75, h: 1.0, draw(g, W, H) { plate(g, '#fff', '#222', 7, 2, W, H); g.save(); g.translate(8, zone ? 42 : 7); g.scale(0.84, 0.84); disc(g, n, end); g.restore();
        g.fillStyle = end ? '#777' : '#111'; if (zone) fitText(g, 'ZONE', 50, 24, 76, 28); else { fitText(g, 'Limite', 50, 103, 80, 17); fitText(g, 'générale', 50, 120, 80, 17); }
        if (end && zone) { g.save(); g.translate(50, H / 2); g.rotate(-0.93); g.fillStyle = '#111'; for (const y of [-7, 0, 7]) g.fillRect(-90, y - 1.3, 180, 2.6); g.restore(); } } };
    }
    if (t === 'town') return { w: Math.max(1.3, Math.min(2.6, 0.35 + v.length * 0.17)), h: 0.6, draw(g, W, H) { plate(g, BLUE, '#fff', 12, 5, W, H); g.fillStyle = '#fff'; fitText(g, v, W / 2, 54, W - 26, 46); } };
    if (t === 'dist') return { w: 0.7, h: 0.3, draw(g, W, H) { plate(g, '#fff', '#222', 10, 4, W, H); g.fillStyle = '#111'; fitText(g, v + ' m', W / 2, 54, W - 30, 62); } };
    return { w: 0.6, h: 0.6, draw(g) { plate(g, '#fff', '#222'); } };
  }

  // ---------- markings: polygons in local metres (x = right of centreline, y = forward) ----------
  const GLYPH = { S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'] };
  function markPolys(m) {
    const out = [], rect = (x0, y0, x1, y1, c) => out.push({ c, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
    if (m.t === 'stopline') rect(m.center ? -1.6 : 0.15, -0.25, m.center ? 1.6 : 3.3, 0.25, 'w');
    else if (m.t === 'stoptext') {   // "STOP" painted before the line, stretched like the real thing; origin = centre of the word
      const cw = 0.11, ch = 0.5, gap = 0.16, x0 = -(4 * 5 * cw + 3 * gap) / 2, yTop = 3.5 * ch;
      'STOP'.split('').forEach((L, li) => GLYPH[L].forEach((row, ri) => { let c = 0; while (c < 5) { if (row[c] === '1') { let e = c; while (e < 5 && row[e] === '1') e++;
        rect(x0 + li * (5 * cw + gap) + c * cw, yTop - (ri + 1) * ch, x0 + li * (5 * cw + gap) + e * cw, yTop - ri * ch, 'w'); c = e; } else c++; } }));
    } else if (m.t === 'teeth') { for (let x = 0.3; x < 3.1; x += 0.75) out.push({ c: 'w', pts: [[x, 0.3], [x + 0.5, 0.3], [x + 0.25, -0.4]] }); }
    else if (m.t === 'zebra') { if (m.narrow) for (let x = -1.75; x < 1.5; x += 1) rect(x, -1.6, x + 0.5, 1.6, 'y');
      else if (m.island) { for (let x = -5.25; x < 5; x += 1) if (Math.abs(x + 0.25) > 1.3) rect(x, -1.6, x + 0.5, 1.6, 'y'); }   // two lanes + central refuge
      else for (let x = -2.75; x < 2.5; x += 1) rect(x, -1.6, x + 0.5, 1.6, 'y'); }
    return out;
  }

  // ---------- placement: computed at load from the routes (turns, speed lists, labels) + OSM nodes, so it always matches routes.js ----------
  const rad = d => d * Math.PI / 180;
  const dist = (a, b) => { const R = 6371000, dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]); const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  const bearing = (a, b) => { const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1])), x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0])); return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360; };
  const hdiff = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
  const offset = (p, h, side, fwd = 0) => { const e = rad(h + 90), f = rad(h), dx = Math.sin(e) * side + Math.sin(f) * fwd, dy = Math.cos(e) * side + Math.cos(f) * fwd; return [p[0] + dx / (111320 * Math.cos(rad(p[1]))), p[1] + dy / 110540]; };
  function place(ROUTES, osm, towns) {
    const geo = new Map();   // own cumulative distances (never touch the route objects: core.js owns them)
    const G = r => { let g = geo.get(r); if (!g) { let cum = r._cumS && r._cumS.length === r.line.length ? r._cumS : null;   // a route moved onto the real road centre (core.js shiftRoute) keeps the distances of its ORIGINAL line: use those, or d drifts by metres
        if (!cum) { cum = [0]; for (let i = 1; i < r.line.length; i++) cum.push(cum[i - 1] + dist(r.line[i - 1], r.line[i])); } geo.set(r, g = { cum, len: cum[cum.length - 1] }); } return g; };
    const pointAt = (r, d) => { const { cum: c, len } = G(r), L = r.line; d = Math.max(0, Math.min(d, len)); let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
      const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; };
    const headIn = (r, d) => bearing(pointAt(r, Math.max(0, d - 12)), pointAt(r, Math.max(12, d)));   // direction a driver arriving at d faces
    const limitAt = (r, d) => { let v = null; for (const x of r.speed || []) if (x.d <= d + 5) v = x.v; return v; };
    function passes(r, p, tol = 4) {   // every time the route passes within tol metres of p: [{d, off}]
      const out = [], L = r.line, c = G(r).cum, kx = 111320 * Math.cos(rad(p[1])), ky = 110540;
      for (let i = 0; i < L.length - 1; i++) { const ax = (L[i][0] - p[0]) * kx, ay = (L[i][1] - p[1]) * ky, bx = (L[i + 1][0] - p[0]) * kx, by = (L[i + 1][1] - p[1]) * ky;
        if ((ax > tol && bx > tol) || (ax < -tol && bx < -tol) || (ay > tol && by > tol) || (ay < -tol && by < -tol)) continue;
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9; let t = -(ax * dx + ay * dy) / l2; t = Math.max(0, Math.min(1, t));
        const off = Math.hypot(ax + dx * t, ay + dy * t); if (off > tol) continue;
        const d = c[i] + (c[i + 1] - c[i]) * t, last = out[out.length - 1];
        if (last && d - last.d < 40) { if (off < last.off) { last.d = d; last.off = off; } } else out.push({ d, off }); }
      return out; }
    // turn distances in routes.js drift from the true spot (they are summed step lengths): snap each turn to its own coordinates
    const stepD = (r, s) => { if (!s.loc) return s.d; let best = null; for (const ps of passes(r, s.loc, 25)) if (Math.abs(ps.d - s.d) < 200 && (!best || Math.abs(ps.d - s.d) < Math.abs(best.d - s.d))) best = ps; return best ? best.d : s.d; };
    const townAt = p => { let best = null, bd = 350; for (const k in towns) { const [x, y] = k.split(',').map(Number), dd = dist(p, [x, y]); if (dd < bd) { bd = dd; best = towns[k]; } } if (best == null) misses.push(p); return best; };
    const signs = [], marks = [], misses = [];
    function addSign(r, d, plates, { radius = 25, side } = {}) {
      d = Math.max(2, Math.min(G(r).len - 1, d)); const key = plates.join('+'); let c = pointAt(r, d), h = headIn(r, d);
      // at a corner, a sign that is not a stop / give-way belongs to the new road: move it just past the corner and face along that road
      if (!/^(stop|giveway)/.test(key) && hdiff(h, bearing(c, pointAt(r, Math.min(G(r).len, d + 12)))) > 25) { d = Math.min(G(r).len - 1, d + 7); c = pointAt(r, d); h = bearing(c, pointAt(r, Math.min(G(r).len, d + 12))); }
      for (const s of signs) if (s.key === key && dist(s.c, c) < radius && hdiff(s.h, h) < 50) return null;
      if (side == null) side = (limitAt(r, d) || 50) >= 100 ? 8 : 4;
      const s = { key, c, h, side, plates }; signs.push(s); return s; }
    function addMark(t, r, d, extra = {}, radius = 6, anyHeading = false) {
      d = Math.max(1, Math.min(G(r).len - 1, d)); const c = pointAt(r, d), h = headIn(r, d);
      for (const m of marks) if (m.t === t && dist(m.c, c) < radius && (anyHeading || hdiff(m.h, h) < 50)) return null;
      const m = { t, c, h, ...extra }; marks.push(m); return m; }
    const isRb = s => /roundabout|rotary/.test(s.type);
    const tag = e => e.tags || {};
    const crossings = osm.filter(e => tag(e).highway === 'crossing' && !/unmarked|informal|^no$/.test(tag(e).crossing || '') && tag(e)['crossing:markings'] !== 'no');
    const gw = osm.filter(e => tag(e).highway === 'give_way'), stops = osm.filter(e => tag(e).highway === 'stop');
    const ENTER = /Entering ([A-ZÉ][\wéèàç\-' ]+?)(?= \(|:|,|$| village)/;

    for (const r of ROUTES) {
      const steps = (r.steps || []).filter(s => s.type !== 'depart').map(s => ({ ...s, d: stepD(r, s) })), labels = r.labels || [], speed = r.speed || [];
      const gwD = gw.flatMap(e => passes(r, [e.lon, e.lat], 3).map(ps => ps.d));
      // closest approach of the route to an OSM node within a stretch [d0, d1] (the approach to a junction, not the road after it)
      const nodeD = (list, d0, d1, tol) => { let b = null, bd = tol; for (let x = d0; x <= d1; x += 0.5) { const q = pointAt(r, x); for (const e of list) { const dd = dist(q, [e.lon, e.lat]); if (dd < bd) { bd = dd; b = x; } } } return b; };
      const nearest = (list, d, lo, hi) => { let b = null; for (const x of list) if (x >= d + lo && x <= d + hi && (b == null || Math.abs(x - d) < Math.abs(b - d))) b = x; return b; };
      // ---- STOP: sign + stop line + painted STOP (line at the OSM stop node when there is one, else just before the junction) ----
      const stopLines = [];
      const stopAt = (ld, center) => { stopLines.push(ld); addSign(r, ld - 1.5, ['stop'], center ? { side: 3.2 } : {}); const m = addMark('stopline', r, ld, center ? { center: 1 } : {});
        if (m) marks.push({ t: 'stoptext', c: offset(m.c, m.h, center ? 0 : 1.7, -4.3), h: m.h }); };
      steps.forEach((s, i) => { if (!s.stop) return; const n = nodeD(stops, s.d - 18, s.d + 1, 1.5);
        stopAt(n != null ? n : s.d - 4.5, i > 0 && /ramp/.test(steps[i - 1].type) ? 1 : 0); });   // one-way ramp: the lane is centred on the route line
      for (const l of labels) if (l.kind === 'stop' && !stopLines.some(d => Math.abs(d - l.d) < 60)) stopAt(l.d - 0.5, 0);
      // ---- roundabout entries: give way + blue roundabout disc, give-way teeth ----
      for (const s of steps) if (isRb(s)) { const n = nodeD(gw, s.d - 14, s.d + 7, 3), ld = n != null ? n : s.d - 2.5; addSign(r, ld - 4.5, ['giveway', 'roundabout']); addMark('teeth', r, ld); }
      // ---- give way ----
      for (const l of labels) if (l.kind === 'give_way') {
        if (steps.some(s => isRb(s) && s.d > l.d - 15 && s.d < l.d + 35)) continue;
        const adv = (l.text.match(/(\d+) m\b/) || [])[1], withRb = /roundabout/i.test(l.text);
        addSign(r, l.d, ['giveway', ...(adv ? ['dist:' + adv] : []), ...(withRb && !adv ? ['roundabout'] : [])], { radius: 40 });
        if (adv || withRb || /ahead|approaching|direction sign/i.test(l.text)) continue;
        const n = nearest(gwD, l.d, -15, 60), st = steps.find(s => !isRb(s) && s.d > l.d - 10 && s.d < l.d + 80);
        addMark('teeth', r, n != null ? n : st ? st.d - 4.5 : l.d + 3, {}, 15);
      }
      for (const d of gwD) {   // OSM give-way nodes on the route: only where a junction lies just ahead (the node faces one direction only)
        const st = steps.find(s => s.d > d + 1 && s.d < d + 25 && !steps.some(q => q.d > d - 15 && q.d <= d + 1)), lb = labels.find(l => l.kind === 'give_way' && Math.abs(l.d - d) < 40);
        if ((!st && !lb) || (st && st.stop)) continue; const c = pointAt(r, d), h = headIn(r, d);
        if (!marks.some(m => m.t === 'teeth' && dist(m.c, c) < 15 && hdiff(m.h, h) < 60)) addMark('teeth', r, d, {}, 15);
        if (!signs.some(s => s.plates[0] === 'giveway' && dist(s.c, c) < 30 && hdiff(s.h, h) < 60)) addSign(r, d - 4, ['giveway']); }
      // ---- speed limits, town entries (60/80 -> 50), end-of-limit, motorway ----
      for (let i = 0; i < speed.length; i++) { const { d, v } = speed[i], prev = i ? speed[i - 1].v : null;
        if (d < 20) continue;
        if (v === 120) { addSign(r, d, ['mway'], { radius: 40 }); continue; }
        if (prev === 120 && v <= 80) { addSign(r, d, ['endmway'], { radius: 40, side: 5 }); continue; }
        if (v === 30) { addSign(r, d, ['zone30'], { radius: 40 }); continue; }
        if (prev === 30) { addSign(r, d, ['endzone30'], { radius: 40 }); continue; }
        if (v === 50 && (prev == null || prev >= 60)) { const lb = labels.find(l => Math.abs(l.d - d) < 120 && ENTER.test(l.text));
          const name = lb ? lb.text.match(ENTER)[1] : townAt(pointAt(r, Math.min(G(r).len, d + 150)));
          addSign(r, d, name ? ['town:' + name, 'sp:50g'] : ['sp:50'], { radius: 40 }); continue; }
        if (v === 80 && prev && prev < 80) { addSign(r, d, [prev === 50 ? 'end:50g' : 'end:' + prev], { radius: 40 }); continue; }
        addSign(r, d, ['sp:' + v], { radius: 40 });
      }
      // ---- zebras (precise OSM crossing nodes on the route, else the label position) + pedestrian-crossing signs ----
      const zd = [];
      for (const e of crossings) for (const ps of passes(r, [e.lon, e.lat], 3.5)) { if ((limitAt(r, ps.d) || 50) > 80) continue;
        zd.push(ps.d); addMark('zebra', r, ps.d, { island: tag(e)['crossing:island'] === 'yes' ? 1 : 0 }, 3, true); addSign(r, ps.d - 1, ['ped'], { radius: 12 }); }
      for (const l of labels) if (l.kind === 'crossing' && !zd.some(d => Math.abs(d - l.d) < 45)) { addMark('zebra', r, l.d, { approx: 1 }, 20, true); addSign(r, l.d - 1, ['ped'], { radius: 20 }); }
      // ---- warnings and boards from the labels ----
      for (const l of labels) {
        if (l.kind === 'school') addSign(r, l.d - 35, ['children'], { radius: 220 });
        if (l.kind === 'priority_right') addSign(r, l.d - 30, ['cross'], { radius: 70 });
        if (l.kind === 'sign' && /crossroads warning/i.test(l.text)) addSign(r, l.d, ['cross'], { radius: 70 });
        if (/priority-road sign/i.test(l.text)) addSign(r, l.d + 15, ['priority'], { radius: 60 });
        if (l.kind === 'sign' && /roundabout/i.test(l.text)) addSign(r, l.d, ['rbboard'], { radius: 60, side: 4.5 });
      }
    }
    // split carriageways (roundabout arms with a splitter island): another route leg runs the other way a few metres to the side -> one-lane zebra
    for (const m of marks) if (m.t === 'zebra') m.narrow = ROUTES.some(r => passes(r, m.c, 9).some(ps => ps.off > 2.5 && hdiff(headIn(r, ps.d), m.h) > 110)) ? 1 : 0;
    // hand-surveyed from the aerial photo: the TCS exit onto Route de Dizy (the exit lane runs north of the island, the STOP line follows the main road's edge)
    const TCS = [6.50545, 46.62082];
    for (let i = marks.length - 1; i >= 0; i--) if (/^stop/.test(marks[i].t) && dist(marks[i].c, TCS) < 30) marks.splice(i, 1);
    marks.push({ t: 'line', c: TCS, a: [6.5054337, 46.6209195], b: [6.5054794, 46.6208426], w: 0.5 }, { t: 'stoptext', c: [6.5055056, 46.6208869], h: 290 });
    for (const s of signs) if (s.key === 'stop' && dist(s.c, TCS) < 30) { s.c = [6.5054435, 46.6209385]; s.h = 285; s.side = 0; }
    // keep other poles out of a stop junction's mouth: push them 15 m further along their road
    for (const s of signs) if (s.key !== 'stop' && marks.some(m => (m.t === 'line' || m.t === 'stopline') && dist(s.c, m.t === 'line' ? m.a : m.c) < 12)) s.c = offset(s.c, s.h, 0, 15);
    for (let i = 0; i < signs.length; i++) for (let j = 0; j < i; j++) { const a = signs[i], b = signs[j];   // no two poles on the same spot
      if (dist(a.c, b.c) < 3.5 && hdiff(a.h, b.h) < 50) a.c = offset(a.c, a.h, 0, -4.5); }
    return { signs: signs.map(s => ({ p: offset(s.c, s.h, s.side), h: s.h, plates: s.plates })), marks: marks.map(m => ({ ...m, p: m.c })), misses };
  }

  // the polygons of one marking in [lon, lat]
  function markLonLat(m) {
    if (m.t === 'line') { const h = bearing(m.a, m.b), w = (m.w || 0.5) / 2; return [{ c: 'w', pts: [offset(m.a, h, -w), offset(m.a, h, w), offset(m.b, h, w), offset(m.b, h, -w)] }]; }
    const e = rad(m.h + 90), f = rad(m.h), kx = 111320 * Math.cos(rad(m.p[1])), ky = 110540;
    return markPolys(m).map(poly => ({ c: poly.c, pts: poly.pts.map(([x, y]) => [m.p[0] + (Math.sin(e) * x + Math.sin(f) * y) / kx, m.p[1] + (Math.cos(e) * x + Math.cos(f) * y) / ky]) })); }

  window.SIGNS = {
    data: null, place, markLonLat,
    async init(SIM) {
      const C = SIM.Cesium, viewer = SIM.viewer, toRad = C.Math.toRadians;
      const get = async (u, d) => { try { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status); return await r.json(); } catch (e) { console.warn('signs: could not load', u, e); return d; } };
      const [osm, towns] = await Promise.all([get('../data/osm-nodes.json', { elements: [] }), get('signs-towns.json', {})]);
      const data = place(SIM.ROUTES, osm.elements || [], towns);
      this.data = data;

      // ---- texture atlas: one cell per distinct sign face, each drawn once ----
      const keys = ['_grey', ...new Set(data.signs.flatMap(s => s.plates))], rows = Math.ceil(keys.length / COLS);
      const cv = document.createElement('canvas'); cv.width = CELL * COLS; cv.height = 2 ** Math.ceil(Math.log2(CELL * rows)); const g = cv.getContext('2d');   // power-of-two atlas: clean mipmaps, cells stay aligned on every level
      const cell = {}; this.atlas = cv;
      keys.forEach((k, i) => { const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL; g.save(); g.translate(x + PAD, y + PAD); g.scale((CELL - 2 * PAD) / 100, (CELL - 2 * PAD) / 100);
        if (k === '_grey') { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#8d9399'; g.fillRect(x, y, CELL, CELL); cell[k] = { def: null }; }
        else { const def = signFor(k), a = def.w / def.h, W = a > 1 ? 100 * a : 100, H = a > 1 ? 100 : 100 / a;
          g.scale(100 / W, 100 / H); g.beginPath(); g.rect(0, 0, W, H); g.clip(); def.draw(g, W, H); cell[k] = { def }; }
        g.restore();
        const u0 = (x + PAD) / cv.width, u1 = (x + CELL - PAD) / cv.width, v1 = 1 - (y + PAD) / cv.height, v0 = 1 - (y + CELL - PAD) / cv.height;
        Object.assign(cell[k], k === '_grey' ? { u0: (u0 + u1) / 2, u1: (u0 + u1) / 2, v0: (v0 + v1) / 2, v1: (v0 + v1) / 2 } : { u0, u1, v0, v1 }); });   // grey: one texel in the middle of its cell (no edge to blur)

      // ---- heights of all poles (one terrain query) ----
      const carto = data.signs.map(s => C.Cartographic.fromDegrees(s.p[0], s.p[1]));
      try { await Promise.race([SIM.sampleHeights(carto), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]); }
      catch (e) { console.warn('signs: terrain sampling failed, using globe heights', e); }

      // ---- one mesh for all signs: textured quads (front = face, back = grey), poles = crossed grey quads ----
      // nrm: for pole vertices the unit vector pointing sideways out of the pole (the vertex shader widens thin poles along it), zero for plates
      const pos = [], st = [], nrm = [], idx = []; let n = 0;
      const quad = (bl, br, tr, tl, c, flipU, ax) => { for (const p of [bl, br, tr, tl]) pos.push(p.x, p.y, p.z);
        for (const sg of [-1, 1, 1, -1]) { if (ax) nrm.push(ax.x * sg, ax.y * sg, ax.z * sg); else nrm.push(0, 0, 0); }
        const [ua, ub] = flipU ? [c.u1, c.u0] : [c.u0, c.u1]; st.push(ua, c.v0, ub, c.v0, ub, c.v1, ua, c.v1); idx.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; };
      const sc = new C.Cartesian3(), mk = (o, R, U, r, u) => { const p = C.Cartesian3.clone(o); C.Cartesian3.add(p, C.Cartesian3.multiplyByScalar(R, r, sc), p); C.Cartesian3.add(p, C.Cartesian3.multiplyByScalar(U, u, sc), p); return p; };
      data.signs.forEach((s, i) => {
        const h0 = carto[i].height != null && isFinite(carto[i].height) ? carto[i].height : SIM.groundAt(s.p[0], s.p[1]);
        const o = C.Cartesian3.fromDegrees(s.p[0], s.p[1], h0), m = C.Transforms.eastNorthUpToFixedFrame(o);
        const E = C.Cartesian3.fromElements(m[0], m[1], m[2]), N = C.Cartesian3.fromElements(m[4], m[5], m[6]), U = C.Cartesian3.fromElements(m[8], m[9], m[10]);
        const a = toRad(s.h + 90), f = toRad(s.h);
        const R = C.Cartesian3.add(C.Cartesian3.multiplyByScalar(E, Math.sin(a), new C.Cartesian3()), C.Cartesian3.multiplyByScalar(N, Math.cos(a), new C.Cartesian3()), new C.Cartesian3());
        const F = C.Cartesian3.add(C.Cartesian3.multiplyByScalar(E, Math.sin(f), new C.Cartesian3()), C.Cartesian3.multiplyByScalar(N, Math.cos(f), new C.Cartesian3()), new C.Cartesian3());
        const defs = s.plates.map(k => cell[k]), total = defs.reduce((t, c) => t + c.def.h + 0.05, 0), big = defs.some(c => c.def.w > 1.2);
        let top = (big ? 1.5 : 1.9) + total;
        const gc = cell._grey, pw = 0.035;   // pole
        quad(mk(o, R, U, -pw, -0.3), mk(o, R, U, pw, -0.3), mk(o, R, U, pw, top - 0.05), mk(o, R, U, -pw, top - 0.05), gc, false, R);
        quad(mk(o, F, U, -pw, -0.3), mk(o, F, U, pw, -0.3), mk(o, F, U, pw, top - 0.05), mk(o, F, U, -pw, top - 0.05), gc, false, F);
        const of = C.Cartesian3.add(o, C.Cartesian3.multiplyByScalar(F, -0.05, new C.Cartesian3()), new C.Cartesian3());   // plates sit just in front of the pole, facing oncoming traffic
        for (const c of defs) { const w = c.def.w / 2, y1 = top, y0 = top - c.def.h; top = y0 - 0.05;
          quad(mk(of, R, U, -w, y0), mk(of, R, U, w, y0), mk(of, R, U, w, y1), mk(of, R, U, -w, y1), c); }
      });
      if (n) {
        const P = new Float64Array(pos), geom = new C.Geometry({
          attributes: { position: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: P }),
                        normal: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3, values: new Float32Array(nrm) }),
                        st: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: new Float32Array(st) }) },
          indices: n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(P) });
        // The atlas is sampled with mipmaps (+ anisotropy): without them a sign 8 px wide on screen read near-random texels of its 256 px face,
        // so its picture and outline changed with every metre driven. The mipmapped alpha is smooth, so the cut-out edge is stable too.
        const material = new C.Material({ translucent: false, fabric: { uniforms: { image: cv },
          source: `czm_material czm_getMaterial(czm_materialInput materialInput) { czm_material m = czm_getDefaultMaterial(materialInput);
            vec4 c = texture(image, materialInput.st); if (c.a < 0.4) discard;
            vec3 rgb = gl_FrontFacing ? min(c.rgb / c.a, vec3(1.0)) : vec3(0.52, 0.55, 0.58);   // / alpha: the transparent gutter is black, do not let it darken the rim
            m.diffuse = czm_gammaCorrect(rgb); m.emission = vec3(0.0); m.alpha = 1.0; return m; }` } });
        try { const ctx = viewer.scene.context, tex = new C.Texture({ context: ctx, source: cv, sampler: new C.Sampler({ minificationFilter: C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
            magnificationFilter: C.TextureMagnificationFilter.LINEAR, maximumAnisotropy: Math.min(8, C.ContextLimits.maximumTextureFilterAnisotropy || 1) }) });
          tex.generateMipmap(C.MipmapHint.NICEST); material.uniforms.image = tex; }
        catch (e) { console.warn('signs: mipmapped atlas failed, plain texture', e); }
        // Poles are 7 cm wide: under one pixel beyond ~20 m, where they broke into dashes and flickered. The vertex shader keeps them at least
        // ~1.3 px wide (capped, so a far pole never becomes a pillar); plates have a zero "normal" and are left alone.
        const vertexShaderSource = `in vec3 position3DHigh; in vec3 position3DLow; in vec3 normal; in vec2 st; in float batchId;
          out vec3 v_positionEC; out vec3 v_normalEC; out vec2 v_st;
          void main() { vec4 p = czm_computePosition();
            vec4 ec = czm_modelViewRelativeToEye * p;
            p.xyz += normal * clamp(0.65 * czm_metersPerPixel(ec) - 0.035, 0.0, 0.2);
            v_positionEC = (czm_modelViewRelativeToEye * p).xyz; v_normalEC = vec3(0.0, 0.0, 1.0); v_st = st;
            gl_Position = czm_modelViewProjectionRelativeToEye * p; }`;
        this.primitive = viewer.scene.primitives.add(new C.Primitive({ geometryInstances: new C.GeometryInstance({ geometry: geom }), asynchronous: false, compressVertices: false,
          appearance: new C.MaterialAppearance({ material, flat: true, faceForward: false, translucent: false, closed: false, vertexShaderSource,
            renderState: { depthTest: { enabled: true }, cull: { enabled: false } } }) }));
      }

      // ---- road markings draped on the terrain ----
      const col = { w: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#f4f4f0')), y: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#f2c200')) };
      const inst = [];
      for (const m of data.marks) { for (const poly of markLonLat(m)) { const flat = poly.pts.flat();
          inst.push(new C.GeometryInstance({ geometry: new C.PolygonGeometry({ polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(flat)), arcType: C.ArcType.GEODESIC }), attributes: { color: col[poly.c] } })); } }
      if (inst.length) this.marks = viewer.scene.groundPrimitives.add(new C.GroundPrimitive({ geometryInstances: inst, classificationType: C.ClassificationType.TERRAIN,
        appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }) }));
      console.log(`signs: ${data.signs.length} poles, ${data.marks.length} markings (${inst.length} polygons)`);
    },
  };
})();
