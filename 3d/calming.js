// Cossonay 3D Drive — village-entry traffic calming (calming): chicanes / chokers ("rétrécissement", "écluse") and central islands.
//
// Data: calming.json (tools/calming.mjs from data/calming.json: OSM traffic_calming + a Street View survey of every village gate).
// Per route pass of a site (seen in the learner's direction of travel):
//   'R'  a kerb extension / planted bed takes the LEARNER's lane: the car swerves left round it (on rails automatically, through the core
//        laneAt hook; in free steering the learner steers, the kerb is solid) and gives way to oncoming traffic (unsigned rule, or sign 3.09)
//   'L'  it takes the ONCOMING lane: the learner has priority, oncoming traffic waits (unsigned rule, or sign 3.10)
//   'B'  BOTH sides pinch the road to one lane (facing tree pits, a one-lane bridge): the lane runs through the middle; a sign decides
//        (3.09 = give way to oncoming traffic, 3.10 = priority), unsigned = whoever is there second waits ('first')
//   'C'  central island at the village entry: keep right of it
// Who waits is the pass's `yield` ('us' | 'them' | 'first' | null), not its side: at arm time it becomes q.role 'give' (an oncoming car is
// timed to be in the narrowing when the learner arrives: wait for it) or 'prio' (the car stops before it and waits for the learner);
// 'first' is drawn at random (drill: give first, prio on the repeat). yield null (islands, `free` build-outs with room for two cars): drawn,
// solid, traffic keeps off, no staged car and no judging.
// Position: every site carries its own lon / lat; locate() projects it onto the line the app really drives (core.js moves the routes.js
// line onto the real road centre, 0.9-1.9 m at 7 of the first 32 passes), so the obstacle stays on its place in the photo whatever the line does.
// 1. Heads-up ⚠ toast ~120 m before (the examiner speaks 'narrow_ahead').
// 2. Traffic: on cfg.p[traffic level] of the approaches (always in the drill) an oncoming car comes: at 'R' timed to be in the
//    narrowing when the learner arrives (wait for it), at 'L' it stops before its blocked side and waits for the learner.
//    Ambient oncoming traffic never drives through a narrowing (traffic.js noOnc zones); every route-path actor swerves round the
//    obstacles (TRAFFIC.sideAdj, computed once per path).
// 3. Judging: ✗ entering a 'give' narrowing while the oncoming car is in it or close · ✓ waited for it · ⚠ waiting without a reason at a
//    'prio' narrowing · ⚠ through a narrowing faster than cfg.maxKmh · ⚠ no LEFT signal before moving out round an obstacle on your own
//    side ('R' give-way passes: S.signal === 'left' at some moment of the last cfg.sigFrom m before it; a warning appended to the verdict,
//    never a fault). The autopilot gives way correctly, shows the left signal (SIGNALS.set) and is not judged.
//    signals.js: its "Why are you signalling?" check should stand down while CALMING.sigZone(d) is true (it is not ours to edit).
// Free steering: CALMING.hit(car, P) = contact with a kerb / island (freedrive.js crash), CALMING.excuse(d) = no "keep right"
// warning while swerving round an obstacle (freedrive.js, bikes.js).
// Drill: /3d/?calming=<routeId>:<d>[,<routeId>:<d>…] or ?calming=all — the car is put ~220 m before each one, standing; an oncoming
// car always comes; ~45 m after it the answer is shown, then the next one.  Keys:  ]  next · [  repeat.
// Per frame: a few comparisons per site of the current route (2–3 sites at most); the geometry is built once per route.
// API (window.CALMING): cfg, data, items, log, stats, force ('car' | 'none' | null), on, drill, noOnc(r), excuse(d), sigZone(d), hit(car, P), _tick(dt)
(() => {
  let SIM, S, C, viewer, T, DATA = null, items = [], prim = null, tok = 0, tNow = 0, builtFor = null, hooked = false;
  const Q = new URLSearchParams(location.search);
  const cfg = { p: { light: 0.35, normal: 0.6, heavy: 0.85, rush: 0.85 }, warnAt: 125, armAt: 280, va: 32 / 3.6, nearS: 4.5, nearM: 24, maxKmh: 40,
    tgtGap: 0.5, oncSide: -2.55, sigFrom: 60 };
  const log = [], stats = { warned: 0, spawned: 0, faults: 0, ok: 0, tips: 0, noSignal: 0, signalled: 0 };
  const say = (...a) => { log.push(a.join(' ')); if (log.length > 200) log.shift(); };
  const rad = Math.PI / 180, kmh = v => Math.round(v * 3.6);
  const RND = () => (window.LIFE && typeof LIFE.rand === 'function' ? LIFE.rand() : Math.random());
  const level = () => (window.SETTINGS ? SETTINGS.get('traffic') : 'normal') || 'normal';
  const sstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const angd = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const freeOn = () => !!(window.FREEDRIVE && FREEDRIVE.active);
  const CAR_HW = 0.9, EYE = 0.3;   // the lane value is where the driver's eye runs: the car's centre is 0.3 m right of it (as in narrow.js)

  // ---------------- per-route geometry (route frame: d along the route, lat = metres right of the route line) ----------------
  // lateral extents [[lo, hi], …] of the obstacle(s) at u = d - centre: one for a kerb extension / island, two for a pinch from both sides
  const NONE = [];
  function extents(q, u) { const a = Math.abs(u), sh = q.sh; if (a > q.half) return NONE; const t = a <= sh.core / 2 ? 0 : sstep((a - sh.core / 2) / sh.taper), f = (i, o) => i + (o - i) * t;
    if (q.side === 'C') { const w = sh.half * (1 - t); return [[q.x - w, q.x + w]]; }
    const R = [q.x + f(q.iR, q.oR), q.x + q.oR + 0.6], L = [q.x - q.oL - 0.6, q.x - f(q.iL, q.oL)]; return q.side === 'R' ? [R] : q.side === 'L' ? [L] : [R, L]; }
  const extent = (q, u) => extents(q, u)[0] || null;
  // where the site lies against the line the app drives NOW: d of its foot and metres right of the line, along the same heading LL() offsets
  // with. calming.json's own x was measured against the line of the day it was generated (x0: against the routes.js line, ?noshift).
  function locate(r, site, e) { try { let d = e.d, x = 0; for (let it = 0; it < 4; it++) { const c = SIM.pointAt(d, r), h = SIM.headingAt(d, r) * rad, ex = (site.lon - c[0]) * 111320 * Math.cos(c[1] * rad), ny = (site.lat - c[1]) * 110540,
        al = ex * Math.sin(h) + ny * Math.cos(h); x = ex * Math.cos(h) - ny * Math.sin(h); if (Math.abs(al) < 0.02) break; d = Math.max(0, Math.min(r._len, d + al)); }
      if (isFinite(x) && isFinite(d) && Math.abs(d - e.d) < 12 && Math.abs(x) < 12) return { d, x }; } catch (err) { console.warn('calming: locate', e.key, err); }
    return { d: e.d, x: (r._line0 ? e.x : e.x0 != null ? e.x0 : e.x) || 0 }; }
  function prepRoute(r) {   // r._calm (R sites: the learner's swerve), r._calmB (pinches), r._calmC (wide islands) and r._calmAll (every site), once per route object
    if (r._calmAll) return r._calmAll; const list = (DATA && DATA.routes && DATA.routes[r.id]) || [];
    r._calmAll = list.map(e => { const site = DATA.sites[e.s], sh = (site.own && site.shape) /* a measured footprint of its own (tools/calming.mjs) */ || (DATA.shapes && DATA.shapes[e.kind]) || site.shape, half = sh.core / 2 + sh.taper, g = locate(r, site, e);
      const sw = e.side === 'B' && e.rev, iL0 = sh.innerL != null ? sh.innerL : sh.inner, oL0 = sh.outerL != null ? sh.outerL : sh.outer;   // a pinch seen against its survey direction: its two sides swap
      const q = { e, site, key: e.key, d: g.d, d0: e.d, side: e.side, yld: e.yield || null, sign: e.sign, kind: e.kind, x: g.x, sh, half, dIn: g.d - half, dOut: g.d + half, nodraw: !!site.nodraw,
        iR: e.side === 'B' ? (sw ? iL0 : sh.inner) : sh.inner, oR: e.side === 'B' ? (sw ? oL0 : sh.outer) : sh.outer, iL: e.side === 'B' ? (sw ? sh.inner : iL0) : sh.inner, oL: e.side === 'B' ? (sw ? sh.outer : oL0) : sh.outer, onc: sh.onc != null ? sh.onc : cfg.oncSide };
      q.a = q.dIn - 18; q.b = q.dOut + 16;   // the lane moves out over the last 18 m (was 32: a car waiting 5 m before the bed already stood in the oncoming lane and was hit by the car it waited for)
      if (q.side === 'R') q.tgt = q.x + q.iR - CAR_HW - cfg.tgtGap - EYE;
      if (q.side === 'B') { q.gap = q.iR + q.iL; q.one = q.gap < 4.4;   /* one lane: drive through the middle; wider (a gate where two cars fit): only keep off the right-hand obstacle */
        q.tgt = q.one ? q.x + (q.iR - q.iL) / 2 - EYE : q.x + q.iR - CAR_HW - cfg.tgtGap - EYE; }
      return q; });
    r._calm = r._calmAll.filter(q => q.side === 'R'); r._calmB = r._calmAll.filter(q => q.side === 'B'); r._calmC = r._calmAll.filter(q => q.side === 'C' && q.x + q.sh.half + CAR_HW + 0.4 > 0.8); return r._calmAll; }
  // core laneAt hook: the learner's lane bends left round an 'R' obstacle (from 18 m before it, full offset from 2 m before it to 1 m after it).
  // q.hold (0..1, run()): while the learner stands / crawls before it and waits for the oncoming car, the lane stays where it was — you wait in
  // your own lane and pull out when the road is clear, as behind a parked car (on rails the car used to wait half-way into the oncoming lane)
  function laneHook(r, d, o) { const L = r._calm || (DATA ? (prepRoute(r), r._calm) : null); if (!L) return o;
    for (let i = 0; i < L.length; i++) { const q = L[i]; if (d < q.a || d > q.b) continue;
      const w = (d < q.d ? sstep((d - q.a) / 16) : sstep((q.b - d) / 15)) * (1 - (q.hold || 0)); o += (Math.min(o, q.tgt) - o) * w; }
    const B = r._calmB; if (B) for (let i = 0; i < B.length; i++) { const q = B[i]; if (d < q.a || d > q.b) continue;   // pinch: through the middle of the one lane
      const w = (d < q.dIn ? sstep((d - q.a) / 16) : d > q.dOut ? sstep((q.b - d) / 15) : 1) * (1 - (q.hold || 0)); o += ((q.one ? q.tgt : Math.min(o, q.tgt)) - o) * w; }
    // a WIDE central island (measured width, e.g. a planted village-gate island on the route line): the lane passes right of its kerb, like
    // every other route-path actor (sideAdj) — on rails the car would otherwise drive through the island's edge
    const K = r._calmC; if (K) for (let i = 0; i < K.length; i++) { const q = K[i]; if (d < q.dIn - 22 || d > q.dOut + 16) continue;
      const w = d < q.dIn ? sstep((d - q.dIn + 22) / 22) : d > q.dOut ? sstep((q.dOut + 16 - d) / 16) : 1; o += (Math.max(o, q.x + q.sh.half + CAR_HW + 0.4) - o) * w; }
    return o; }
  // TRAFFIC.sideAdj: any route-path actor (lateral `side` in the route frame) is moved out of the obstacle's way; oncoming cars hug their
  // edge in an 'R' narrowing so that a careful learner could squeeze past them (no ghosting through each other on rails)
  function sideAdj(r, d, side, dir) { const L = r._calmAll || (DATA ? prepRoute(r) : null); if (!L || !L.length) return side; let s = side;
    for (let i = 0; i < L.length; i++) { const q = L[i], m = Math.abs(d - q.d); if (m > q.half + 14) continue; const w = m <= q.half ? 1 : sstep((q.half + 14 - m) / 14);
      if (q.side === 'R') { const lo = q.x + q.iR; if (side + CAR_HW + 0.35 > lo) s += (Math.min(side, lo - CAR_HW - 0.4) - side) * w; else if (dir < 0 && side < 0 && q.yld) s += (Math.min(side, q.onc + q.x) - side) * w; }
      else if (q.side === 'L') { const hi = q.x - q.iL; if (side - CAR_HW - 0.35 < hi) s += (Math.max(side, hi + CAR_HW + 0.4) - side) * w; else if (dir > 0 && side > 0 && q.yld) s += (Math.max(side, -q.onc + q.x) - side) * w; }
      else if (q.side === 'B') { const lo = q.x - q.iL + CAR_HW + 0.3, hi = q.x + q.iR - CAR_HW - 0.3, mid = (lo + hi) / 2; s += ((lo > hi || q.one ? mid : Math.max(lo, Math.min(hi, side))) - side) * w; }   // one lane: everybody through the middle
      else { const sg = side >= q.x ? 1 : -1, need = q.sh.half + CAR_HW + 0.4; if (Math.abs(side - q.x) < need) s += (q.x + sg * need - side) * w; } }
    return s; }

  // ---------------- rendering: one textured primitive per route ----------------
  const CELL = 64, COLS = 8, PAD = 3;
  const SOLID = { kerb: '#e2dfd8', top: '#a19d95', grass: '#6c8a45', white: '#f4f4f0', black: '#161616', post: '#8b9097', yellow: '#f0c000', conc: '#bdb9b1' };
  const disc = (g, fill) => { g.beginPath(); g.arc(50, 50, 48, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(50, 50, 45, 0, 7); g.fillStyle = fill; g.fill(); };
  const arrow = (g, x, y, ang, len, w, col) => { g.save(); g.translate(x, y); g.rotate(ang * rad); g.fillStyle = col; g.beginPath();
    g.moveTo(0, -len / 2); g.lineTo(w, -len / 2 + w * 1.15); g.lineTo(w * 0.38, -len / 2 + w * 1.15); g.lineTo(w * 0.38, len / 2); g.lineTo(-w * 0.38, len / 2); g.lineTo(-w * 0.38, -len / 2 + w * 1.15); g.lineTo(-w, -len / 2 + w * 1.15); g.closePath(); g.fill(); g.restore(); };
  const FACE = {
    keepR: g => { disc(g, '#1d5fc0'); arrow(g, 50, 50, 135, 62, 20, '#fff'); },   // 2.33 pass on the right
    keepL: g => { disc(g, '#1d5fc0'); arrow(g, 50, 50, -135, 62, 20, '#fff'); },  // 2.34 pass on the left
    s309: g => {   /* 3.09 give way to oncoming traffic */ g.beginPath(); g.arc(50, 50, 48, 0, 7); g.fillStyle = '#d8111b'; g.fill(); g.beginPath(); g.arc(50, 50, 38, 0, 7); g.fillStyle = '#fff'; g.fill(); arrow(g, 62, 50, 0, 50, 11, '#d8111b'); arrow(g, 38, 50, 180, 50, 11, '#111'); },
    s310: g => {   /* 3.10 priority over oncoming traffic */ g.fillStyle = '#fff'; g.fillRect(0, 0, 100, 100); g.fillStyle = '#1d5fc0'; g.fillRect(5, 5, 90, 90); arrow(g, 62, 50, 0, 60, 13, '#fff'); arrow(g, 36, 50, 180, 44, 9, '#d8111b'); },
    beacon: g => { g.fillStyle = '#f4f4f0'; g.fillRect(-4, -4, 108, 108); g.fillStyle = '#161616'; for (let x = -100; x < 120; x += 34) { g.beginPath(); g.moveTo(x, 104); g.lineTo(x + 17, 104); g.lineTo(x + 117, -4); g.lineTo(x + 100, -4); g.closePath(); g.fill(); } },
    bollard: g => { g.fillStyle = '#f0c000'; g.fillRect(-4, -4, 108, 108); g.fillStyle = '#161616'; for (const y of [10, 46, 82]) g.fillRect(-4, y, 108, 16); },
  };
  let atlasUrl = null; const cell = {};
  function makeAtlas() {
    const keys = [...Object.keys(FACE), ...Object.keys(SOLID)], rows = Math.ceil(keys.length / COLS), cv = document.createElement('canvas'); cv.width = CELL * COLS; cv.height = CELL * rows;
    const g = cv.getContext('2d');
    keys.forEach((k, i) => { const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL; let inset = PAD; g.save(); g.beginPath(); g.rect(x, y, CELL, CELL); g.clip();
      if (FACE[k]) { g.translate(x + PAD, y + PAD); g.scale((CELL - 2 * PAD) / 100, (CELL - 2 * PAD) / 100); FACE[k](g); } else { g.fillStyle = SOLID[k]; g.fillRect(x, y, CELL, CELL); inset = CELL * 0.35; }
      g.restore(); cell[k] = { u0: (x + inset) / cv.width, u1: (x + CELL - inset) / cv.width, v1: 1 - (y + inset) / cv.height, v0: 1 - (y + CELL - inset) / cv.height }; });
    atlasUrl = cv.toDataURL('image/png'); }
  class MB {
    constructor() { this.pos = []; this.st = []; this.idx = []; this.n = 0; }
    quad(a, b, c, d, k) { const q = cell[k] || cell.top; this.pos.push(...a, ...b, ...c, ...d); this.st.push(q.u0, q.v0, q.u1, q.v0, q.u1, q.v1, q.u0, q.v1); const n = this.n; this.idx.push(n, n + 1, n + 2, n, n + 2, n + 3); this.n += 4; }
    box(fr, cx, cy, cz, sx, sy, sz, k, kTop) { const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2, p = (x, y, z) => pt(fr, x, y, z);
      this.quad(p(x0, y1, z1), p(x1, y1, z1), p(x1, y0, z1), p(x0, y0, z1), kTop || k);
      this.quad(p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1), k); this.quad(p(x1, y1, z0), p(x0, y1, z0), p(x0, y1, z1), p(x1, y1, z1), k);
      this.quad(p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), p(x1, y0, z1), k); this.quad(p(x0, y1, z0), p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), k); }
    primitive() { if (!this.n) return null; const P = new Float64Array(this.pos);
      const geom = new C.Geometry({ attributes: { position: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: P }),
        st: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: new Float32Array(this.st) }) },
        indices: this.n * 4 > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(P) });
      const material = new C.Material({ translucent: false, fabric: { uniforms: { image: atlasUrl }, source: `czm_material czm_getMaterial(czm_materialInput materialInput) { czm_material m = czm_getDefaultMaterial(materialInput);
        vec4 c = texture(image, materialInput.st); if (c.a < 0.5) discard; m.diffuse = czm_gammaCorrect(c.rgb); m.emission = vec3(0.0); m.alpha = 1.0; return m; }` } });
      return new C.Primitive({ geometryInstances: new C.GeometryInstance({ geometry: geom }), asynchronous: false,
        appearance: new C.MaterialAppearance({ material, flat: true, faceForward: false, translucent: false, closed: false, renderState: { depthTest: { enabled: true }, cull: { enabled: false } } }) }); }
  }
  function frame(ll, h, hd) { const o = C.Cartesian3.fromDegrees(ll[0], ll[1], h), m = C.Transforms.eastNorthUpToFixedFrame(o), s = Math.sin(hd * rad), c = Math.cos(hd * rad);
    return { o: [o.x, o.y, o.z], F: [m[0] * s + m[4] * c, m[1] * s + m[5] * c, m[2] * s + m[6] * c], R: [m[0] * c - m[4] * s, m[1] * c - m[5] * s, m[2] * c - m[6] * s], U: [m[8], m[9], m[10]] }; }
  const pt = (fr, x, y, z) => [fr.o[0] + fr.R[0] * x + fr.F[0] * y + fr.U[0] * z, fr.o[1] + fr.R[1] * x + fr.F[1] * y + fr.U[1] * z, fr.o[2] + fr.R[2] * x + fr.F[2] * y + fr.U[2] * z];
  function LL(r, d, lat) { const p = SIM.pointAt(d, r), e = (SIM.headingAt(d, r) + 90) * rad; return [p[0] + Math.sin(e) * lat / (111320 * Math.cos(p[1] * rad)), p[1] + Math.cos(e) * lat / 110540]; }
  // a sign plate (w m square) on its post; viewer = -1: seen by traffic driving along +y of the frame, +1: by traffic driving along -y
  function plate(mb, fr, y, z0, w, k, viewer) { const a = w / 2, s = viewer < 0 ? 1 : -1;
    mb.quad(pt(fr, -a * s, y, z0), pt(fr, a * s, y, z0), pt(fr, a * s, y, z0 + w), pt(fr, -a * s, y, z0 + w), k); }
  function signPost(mb, fr, k, viewer) { mb.box(fr, 0, 0, 1.1, 0.07, 0.07, 2.2, 'post'); plate(mb, fr, viewer * 0.05, 1.55, 0.64, k, viewer); }

  async function build(r) {
    const my = ++tok; if (prim) { viewer.scene.primitives.remove(prim); prim = null; } builtFor = r;
    const L = prepRoute(r); if (!L.length || !C) return;
    const verts = [], props = [], need = [];
    const P = (d, lat) => { const ll = LL(r, d, lat), c = C.Cartographic.fromDegrees(ll[0], ll[1]); need.push(c); return { d, ll, c }; };
    for (const q of L) {
      if (!q.nodraw) for (const sg of (q.side === 'C' ? [0] : q.side === 'R' ? [1] : q.side === 'L' ? [-1] : [1, -1])) {   // one part per obstacle: a pinch has one on each side
        const k = sg < 0 && q.side === 'B' ? 1 : 0, rows = [], inn = sg < 0 ? q.iL : q.iR, out = sg < 0 ? q.oL : q.oR;
        for (let u = -q.half; u <= q.half + 1e-6; u += 0.75) { const ex = extents(q, u)[k]; if (ex) rows.push({ u, lo: P(q.d + u, ex[0]), hi: P(q.d + u, ex[1]) }); }
        const marks = [];
        if (sg) {   // hatched approach on the road for the traffic whose lane is blocked: an edge line + 4 stripes (obstacle frame: u towards it, x to its side)
          const o2r = (u, x) => [q.d + sg * u, q.x + sg * x], line = [], uA = -q.half - 9, xIn = inn + 0.05, xOut = out;
          for (let k = 0; k <= 4; k++) { const t = k / 4, u = uA + (-q.half - uA) * t, x = xOut + (xIn - xOut) * t; line.push([u, x]); }
          for (let k = 0; k < 4; k++) { const [u1, x1] = line[k], [u2, x2] = line[k + 1]; marks.push([o2r(u1, x1 - 0.07), o2r(u2, x2 - 0.07), o2r(u2, x2 + 0.07), o2r(u1, x1 + 0.07)].map(([d, l]) => P(d, l))); }
          for (let k = 1; k <= 4; k++) { const t = k / 5, u = uA + (-q.half - uA) * t, xe = xOut + (xIn - xOut) * t; if (xOut - xe < 0.5) continue;
            marks.push([o2r(u - 0.15, xe + 0.1), o2r(u + 0.15, xe + 0.1), o2r(u + 1.3, xOut - 0.1), o2r(u + 1.0, xOut - 0.1)].map(([d, l]) => P(d, l))); } }
        verts.push({ q, sg, rows, marks });
        // props: beacon (+ keep-left / keep-right discs) at the tip of a kerb extension, yellow bollards with keep-right discs at the noses of an island
        if (!sg) { for (const end of [-1, 1]) { const u = end * (q.half - 0.7), p = P(q.d + u, q.x); props.push({ p, hd: SIM.headingAt(q.d + u, r), fn: (mb, fr) => {
            mb.box(fr, 0, 0, 0.55, 0.22, 0.22, 0.8, 'bollard', 'black'); mb.box(fr, 0, 0, 1.25, 0.05, 0.05, 0.6, 'post'); plate(mb, fr, end * 0.04, 1.5, 0.5, 'keepR', end); } }); } }
        else { const u = sg * -q.sh.core / 2, p = P(q.d + u, q.x + sg * (inn + 0.3)); props.push({ p, hd: SIM.headingAt(q.d + u, r) + (sg < 0 ? 180 : 0), fn: (mb, fr) => {
            mb.box(fr, 0, 0, 0.13, 0.5, 0.5, 0.26, 'conc'); mb.box(fr, 0, 0, 0.85, 0.3, 0.1, 1.2, 'beacon', 'black');
            mb.box(fr, 0, 0, 1.65, 0.05, 0.05, 0.4, 'post'); plate(mb, fr, -0.06, 1.62, 0.52, 'keepL', -1); plate(mb, fr, 0.06, 1.62, 0.52, 'keepR', 1); } }); }
      }
      if (q.sign) {   // 3.09 / 3.10 for the learner before the narrowing, the opposite sign for the oncoming traffic after it
        const other = q.sign === '3.09' ? 's310' : 's309', mine = q.sign === '3.09' ? 's309' : 's310', off = Math.max(q.oR, 3.3) + 0.6, offL = Math.max(q.oL, 3.3) + 0.6;
        props.push({ p: P(q.dIn - 6, q.x + off), hd: SIM.headingAt(q.dIn - 6, r), fn: (mb, fr) => signPost(mb, fr, mine, -1) });
        props.push({ p: P(q.dOut + 6, q.x - offL), hd: SIM.headingAt(q.dOut + 6, r), fn: (mb, fr) => signPost(mb, fr, other, 1) }); }
    }
    try { await Promise.race([SIM.sampleHeights(need, false), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5000))]); } catch (e) { console.warn('calming: terrain sampling failed, using the road heights', e); }
    if (my !== tok || SIM.route !== r) return;
    const H = p => { const road = SIM.terrainAt(p.d, r); let h = p.c.height; if (h == null || !isFinite(h) || h === 0 || (road != null && Math.abs(h - road) > 3)) h = road != null ? road : SIM.groundAt(p.ll[0], p.ll[1], r, p.d); return h; };
    const W = (p, z) => { const c = C.Cartesian3.fromDegrees(p.ll[0], p.ll[1], H(p) + z); return [c.x, c.y, c.z]; };
    const mb = new MB();
    for (const { q, sg, rows, marks } of verts) { const top = !q.site.paved && (q.side === 'C' || q.site.planted) ? 'grass' : 'top', zt = q.side === 'C' ? 0.17 : 0.15;
      for (let i = 1; i < rows.length; i++) { const a = rows[i - 1], b = rows[i];
        mb.quad(W(a.lo, zt), W(b.lo, zt), W(b.hi, zt), W(a.hi, zt), top);
        if (sg <= 0) mb.quad(W(a.hi, -0.15), W(b.hi, -0.15), W(b.hi, zt), W(a.hi, zt), 'kerb');   // kerb faces towards the road
        if (sg >= 0) mb.quad(W(b.lo, -0.15), W(a.lo, -0.15), W(a.lo, zt), W(b.lo, zt), 'kerb'); }
      for (const m of marks) mb.quad(W(m[0], 0.035), W(m[1], 0.035), W(m[2], 0.035), W(m[3], 0.035), 'white'); }
    for (const pr of props) try { pr.fn(mb, frame(pr.p.ll, H(pr.p), pr.hd)); } catch (e) { console.error('calming prop', e); }
    prim = mb.primitive(); if (prim) viewer.scene.primitives.add(prim);
    say('built', r.id, L.length, 'sites', mb.n, 'quads');
  }

  // ---------------- traffic + judging ----------------
  const live = new Set();
  function spawn(q, o) {
    let a = null; try { a = T.spawn({ kind: o.kind, path: { route: SIM.route, from: o.from, to: o.to, side: -1.65 }, speed: cfg.va, v0: cfg.va, followLimits: 1, tag: 'calming', atEnd: 'remove', stopAt: o.stopAt }); } catch (e) { console.warn('calming: spawn failed', e); return null; }
    if (!a) return null; const w = { a, kind: o.kind, name: o.kind === 'van' ? 'van' : 'car', born: tNow, get dead() { return !!a.removed; }, remove() { live.delete(w); try { if (!a.removed) a.remove(); } catch {} } };
    live.add(w); stats.spawned++; return w; }
  function clearActors() { for (const w of [...live]) w.remove(); try { T && T.clear && T.clear('calming'); } catch {} }
  const toast = (t, cls = '', ms = 5000) => { try { SIM.toast(t, cls, ms); } catch {} };
  const tip = (q, m, ms = 5200) => { stats.tips++; q.res = q.res || 'tip'; say('tip', q.key, m); toast('⚠ ' + m, '', ms); };
  function reset(q) { q.st = 'idle'; q.w = null; q.spawned = false; q.entered = false; q.res = null; q.warned = false; q.waited = false; q.stallT = 0; q.hinted = false; q.auto = false; q.lost = false; q.fastTip = false; q.variant = 'none'; q.slowed = false;
    q.role = null; q.sig = false; q.autoSig = false; q.sigRes = null; q.hold = 0; }
  // who waits on THIS approach, and the reason in words (the toasts say why)
  function setRole(q) { const y = q.yld;
    q.role = y === 'us' ? 'give' : y === 'them' ? 'prio' : y === 'first' ? ((D.active ? (q.nFirst = (q.nFirst || 0) + 1) % 2 === 1 : RND() < 0.5) ? 'give' : 'prio') : null;
    q.what = q.nodraw ? 'one-lane bridge' : q.side === 'B' ? 'pinch' : 'island';
    q.why = q.role === 'give' ? (q.sign === '3.09' ? 'Sign 3.09 (red ring, two arrows): you give way to oncoming traffic here' : y === 'first' ? 'No sign and an obstacle on both sides: it was at the narrowing first, the second one waits' : `The ${q.what} is on YOUR side: stop before it and let oncoming traffic through first`)
      : q.role === 'prio' ? (q.sign === '3.10' ? 'sign 3.10 (blue): you have priority over oncoming traffic' : y === 'first' ? 'no sign, obstacles on both sides: you were there first' : 'the obstacle is on the oncoming side') : ''; }
  function arm(q) { reset(q); q.st = 'armed'; setRole(q);
    if (!q.role || !T || !T.spawn || CALMING.on === false) return;
    if (D.active) { const it = D.list[D.i]; q.variant = it && Math.abs(q.d0 - it.d) < 3 ? 'car' : 'none'; }   /* drill: a car at the drilled site only */
    else if (CALMING.force ? CALMING.force === 'car' : RND() < (cfg.p[level()] ?? 0.6)) q.variant = 'car';
    say('arm', q.key, q.side, q.role, q.variant); }
  function headsUp(q, m, next) {
    const mm = Math.max(10, Math.round(m / 10) * 10), sgn = q.sign === '3.09' ? ' (sign 3.09: give way to oncoming traffic)' : q.sign === '3.10' ? ' (sign 3.10: you have priority)' : ' (no sign: the side that is blocked gives way)';
    if (q.side === 'C') return `🛈 Traffic island at the village entry in ${mm} m: pass on its right.`;
    if (q.side === 'B') return q.sign === '3.09' ? `⚠ Rétrécissement in ${mm} m: ${q.nodraw ? 'one-lane bridge' : 'one lane only'} — sign 3.09: oncoming traffic has priority. Stop before it if anyone is coming.`
      : q.sign === '3.10' ? `⚠ Rétrécissement in ${mm} m: ${q.nodraw ? 'one-lane bridge' : 'one lane only'} — sign 3.10: you have priority, oncoming traffic must wait. Slow down and check they do.`
      : `⚠ Rétrécissement in ${mm} m: pinched from both sides, one car at a time, no sign — whoever is there first goes, the second waits.`;
    if (q.side === 'R' && q.yld === 'them') return `⚠ Rétrécissement in ${mm} m on your side: pass LEFT of the island (signal left), you have priority${sgn}.`;
    if (q.side === 'R') return `⚠ Rétrécissement in ${mm} m: your lane is blocked — oncoming traffic has priority${sgn}. If a car comes, wait in your lane well before it; then signal left and pass LEFT of the island.` + (next ? ' Then a second one on the oncoming side: there you go first.' : '');
    if (q.yld === 'us') return `⚠ Rétrécissement in ${mm} m on the oncoming side: keep right, but oncoming traffic has priority${sgn}.`;
    return `⚠ Rétrécissement in ${mm} m on the oncoming side: you keep right and have priority, oncoming traffic must wait${sgn}.`; }
  const pendingOf = q => { const w = q.w && !q.w.dead ? q.w : null; if (!w) return null; const ad = w.a.d; if (ad == null || !isFinite(ad)) return null;
    return { w, gap: ad - q.dIn, past: ad < q.dIn - 5 }; };
  function capFor(q, d) {   // autopilot: highest speed for this site now (Infinity = no limit)
    if (q.st !== 'armed' || q.entered || q.role !== 'give') return Infinity; const p = pendingOf(q); const m = q.a - 2 - d;   /* wait in the own lane, before the lane moves out (20 m before the obstacle): core's speed controller runs ~4 m long, and stopping 4 m before the bed (as before) meant standing in the oncoming car's way */
    if (!p || p.past || m > 110) return Infinity; q.auto = true; return m <= 0.3 ? 0 : Math.sqrt(2 * 1.4 * m); }
  // 'R' give-way pass: you pull out round an obstacle on your own side, like round a parked car -> LEFT signal first
  const needSig = q => q.side === 'R' && !!q.yld;
  function run(q, dt) {
    const d = SIM.d, v = SIM.v, auto = !!S.auto, r = SIM.route, mIn = q.dIn - d;
    if (q.variant === 'car' && !q.spawned) {
      if (q.role === 'give' && mIn <= Math.max(v, 6) * 7 + 5 && mIn > 12) { q.spawned = true; const Tl = mIn / Math.max(v, 6), from = Math.min(r._len - 5, Math.max(q.dOut + 30, Math.min(q.dOut + 260, q.dOut + cfg.va * Tl + 12)));
        q.w = spawn(q, { kind: RND() < 0.2 ? 'van' : 'car', from, to: Math.max(5, q.dIn - 170) }); say('spawn give', q.key, Math.round(from)); }
      if (q.role === 'prio' && q.d - d <= Math.max(v, 6) * 7 + 10 && q.d - d > 20 && items.some(o => o !== q && o.w && !o.w.dead && o.w.a.d != null && o.w.a.d > q.dIn - 20)) { q.spawned = true; q.variant = 'none'; say('skip prio', q.key, 'a car of the other half of the chicane is still there'); }
      else if (q.role === 'prio' && q.d - d <= Math.max(v, 6) * 7 + 10 && q.d - d > 20) { q.spawned = true; const stopD = q.dOut + 15, Tl = (q.dIn - d) / Math.max(v, 6);
        const from = Math.min(r._len - 5, Math.max(stopD + 25, Math.min(stopD + 260, stopD + cfg.va * (Tl - 1.5))));
        if (from > stopD + 5) { q.w = spawn(q, { kind: RND() < 0.2 ? 'van' : 'car', from, to: Math.max(5, q.dIn - 170), stopAt: [{ at: from - stopD }] }); q.stopD = stopD; say('spawn prio', q.key, Math.round(from)); } } }
    const w = q.w && !q.w.dead ? q.w : null;
    // left signal before moving out round an obstacle on your side
    if (needSig(q) && !q.entered) { if (mIn < cfg.sigFrom && S.signal === 'left') q.sig = true;
      if (auto && window.SIGNALS && SIGNALS.set && mIn < 34 && !q.autoSig && !S.signal && !(SIGNALS.wantAt && SIGNALS.wantAt(r, d, false))) { q.autoSig = true; q.sig = true; try { SIGNALS.set('left'); } catch {} } }
    if (q.autoSig && d > q.d + 1) { q.autoSig = false; try { if (S.signal === 'left') SIGNALS.set(null); } catch {} }   // back towards the own lane: the autopilot cancels it
    // the verdict on the signal rides on the verdict toast (one toast at a time); alone if there was nothing else to say
    const sigNote = () => { if (!needSig(q) || auto || q.auto || q.sigRes) return ''; q.sigRes = q.sig ? 'ok' : 'missing'; if (q.sig) { stats.signalled++; return ' Left signal before moving out: ✓'; }
      stats.noSignal++; say('nosignal', q.key); return ' ⚠ No LEFT signal: indicate left (Q) before you move out round an obstacle on your side, as for a parked car.'; };
    if (q.role === 'give') {
      const p = pendingOf(q), pending = !!p && !p.past;
      q.hold += ((pending && !q.entered && v < 3 ? 1 : 0) - q.hold) * Math.min(1, dt * 1.5);
      if (pending && !q.entered && v < 1.5 && mIn < 40 && mIn > -2) q.waited = true;
      if (!q.entered && d >= q.dIn - 1) { q.entered = true; const nm = w ? w.name : 'car';
        if (auto || q.auto) q.res = 'auto';
        else if (pending && (p.gap < cfg.nearM || p.gap / Math.max(w.a.v || 0, 1) < cfg.nearS)) { stats.faults++; q.res = 'fault'; say('fault', q.key, p.gap.toFixed(1));
          toast(`✗ Narrowing: the oncoming ${nm} had priority (${Math.max(0, Math.round(p.gap))} m away). ${q.why}.${sigNote()}`, 's3', 7000);
          try { w.a.setSpeed(2); q.slowed = true; } catch {} }
        else if (w && !pending) { stats.ok++; q.res = 'ok'; toast((q.waited ? `✓ Narrowing: you waited before the ${q.what} and let the oncoming ${nm} through first. Correct.` : `✓ Rétrécissement: the oncoming ${nm} was through before you went in.`) + sigNote(), 'ok', 5000); }
        else if (pending) { stats.ok++; q.res = 'ok'; toast(`✓ Rétrécissement: the oncoming ${nm} was still far (${Math.round(p.gap)} m) — OK to go, keep watching it.${sigNote()}`, 'ok', 4500); }
        if (!auto && !q.auto && q.res !== 'fault' && v * 3.6 > cfg.maxKmh + 3) tip(q, `Through the narrowing at ${kmh(v)} km/h: slow down (${cfg.maxKmh} or less), it is one lane and a car can appear round it.`);
        else if (!q.res || q.res === 'tip') { const n = sigNote(); if (n && q.sigRes === 'missing') tip(q, 'Narrowing:' + n.replace(' ⚠', '')); } }
      if (q.slowed && w && d > q.dOut + 3) { q.slowed = false; try { w.a.setSpeed(cfg.va); } catch {} }
      if (d > q.dOut + 40 || (q.entered && d > q.dOut + 12 && !pending)) q.st = 'done';
    } else if (q.role === 'prio') {
      if (w && !q.lost) { const waiting = w.a.stopped || (w.a.v || 0) < 0.3;
        if (d > q.dOut + 1) { q.lost = true; try { w.a.go(); } catch {} if (!auto && !q.hinted) { stats.ok++; q.res = 'ok'; toast(`✓ You had priority (${q.why}) and kept going, the ${w.name} waited. Correct.${sigNote()}`, 'ok', 4500); } }
        else if (waiting && v < 0.5 && d > q.dIn - 40 && !auto) { q.stallT += dt;
          if (q.stallT > 3 && !q.hinted) { q.hinted = true; tip(q, `You have priority at the narrowing: ${q.why}, the ${w.name} waits for you. Go on.`); }
          if (q.stallT > 8) { q.lost = true; try { w.a.go(); } catch {} } }
        else if (waiting && tNow - w.born > 30) { q.lost = true; try { w.a.go(); } catch {} } }
      if (!q.entered && d >= q.dIn - 1) { q.entered = true; if (!auto && v * 3.6 > cfg.maxKmh + 3) tip(q, `Past the narrowing at ${kmh(v)} km/h: slow down (${cfg.maxKmh} or less) — you have priority, but a car may already be in it.`);
        else if (!w) { const n = sigNote(); if (n && q.sigRes === 'missing') tip(q, 'Narrowing:' + n.replace(' ⚠', '')); } }
      if (d > q.dOut + 40) q.st = 'done';
    } else if (d > q.dOut + 20) q.st = 'done';
    for (const x of [w]) if (x && (tNow - x.born > 80)) x.remove();
  }
  function tick(dt) {
    if (!hooked && SIM.setLaneHook) { hooked = true; SIM.setLaneHook(laneHook); }   // on the first tick, so AFTER narrow.js' hook (it subtracts a fixed metre on a narrow road: applied after ours it pushed the swerve 1 m too far left)
    const r = SIM.route; if (!r || SIM.loading || S.mode !== 'drive') { if (S) S.calmYaw = 0; return; }
    if (builtFor !== r) { clearActors(); items = prepRoute(r); items.forEach(reset); build(r).catch(e => console.error('calming build', e)); }
    if (S.paused || !items.length) { S.calmYaw = 0; return; }
    tNow += dt; const d = SIM.d, v = SIM.v; let near = false;
    for (let i = 0; i < items.length; i++) { const q = items[i], m = q.d - d;
      if (m < 80 && m > -40) near = true;
      if (q.st === 'idle' && m < cfg.armAt && m > 15) arm(q);
      if (q.st === 'armed') {
        const pv = i > 0 ? items[i - 1] : null, held = !!(pv && pv.yld && q.yld && q.d - pv.d < 90 && d < pv.dOut + 12);   // a give-way narrowing just before this one: first things first, its heads-up, then its verdict, would be overwritten
        if (!q.warned && !held && m <= cfg.warnAt && m > (pv && pv.yld && q.d - pv.d < 90 ? 8 : 30) && v > 1) { q.warned = true; stats.warned++; const nx = items[i + 1], pair = nx && nx.d - q.d < 70 && q.side === 'R' && nx.side === 'L' && q.yld === 'us' && nx.yld === 'them';
          if (pair) { nx.warned = true; } if (!q.site.quiet /* refuge / junction island: the route label announces it */ && !(q.side !== 'C' && !q.yld) /* free: room for two, nothing to decide */ && !(i > 0 && items[i - 1].side === 'R' && items[i - 1].yld === 'us' && q.side === 'L' && q.d - items[i - 1].d < 70)) toast(headsUp(q, m, pair), '', q.side === 'C' ? 3200 : 6500); }
        try { run(q, dt); } catch (e) { console.error('calming', q.key, e); q.st = 'done'; }
        if (m > cfg.armAt + 60 || m < -200) q.st = 'done'; }
      if (q.st === 'done' && (m > cfg.armAt + 30 || m < -300)) reset(q); }
    // autopilot on rails: give way where it is the learner's turn to wait (free steering asks SIM.autoCap)
    if (S.auto && !freeOn()) { let cap = Infinity; for (const q of items) cap = Math.min(cap, capFor(q, d)); if (SIM.v > cap) SIM.v = cap; }
    // rails: the nose points a little into the swerve
    if (near && !freeOn() && ((r._calm && r._calm.length) || (r._calmB && r._calmB.length))) { const a = SIM.laneAt(d - 2), b = SIM.laneAt(d + 2), y = Math.atan2(b - a, 4) / rad; S.calmYaw += (y - (S.calmYaw || 0)) * Math.min(1, dt * 4); }
    else if (S.calmYaw) { S.calmYaw *= Math.max(0, 1 - dt * 4); if (Math.abs(S.calmYaw) < 0.01) S.calmYaw = 0; }
    for (const w of [...live]) if (w.dead) live.delete(w);
  }

  // ---------------- free steering: contact with a kerb / island ----------------
  function hit(car, P) {
    const r = S && S.r; if (!r || !r._calmAll || !r._calmAll.length) return null; const dd = car.d;
    for (const q of r._calmAll) { if (q.nodraw || Math.abs(dd - q.d) > q.half + 4) continue;
      const rel = angd(car.h, SIM.headingAt(dd)) * rad, c = Math.cos(rel), s = Math.sin(rel), hl = (P && P.halfL) || 2.2, hw = (P && P.halfW) || 0.9;
      for (const fx of [-hl, 0, hl]) for (const ly of [-hw, 0, hw]) { const u = dd - q.d + fx * c - ly * s, lat = car.side + fx * s + ly * c;
        for (const ex of extents(q, u)) if (lat > ex[0] + 0.05 && lat < ex[1] - 0.05) return q.kind === 'island' ? 'the traffic island' : 'the kerb extension'; } }
    return null; }
  function excuse(d) { const r = S && S.r; if (!r || !r._calmAll) return false; for (const q of r._calmAll) if ((q.side === 'R' || q.side === 'B') && d > q.a - 12 && d < q.b + 10) return true; return false; }
  // a left signal is expected here (signals.js should not ask "why are you signalling?"): from sigFrom before an 'R' give-way obstacle until back in lane
  function sigZone(d) { const r = S && S.r; if (!r || !r._calmAll) return false; for (const q of r._calmAll) if (needSig(q) && d > q.dIn - cfg.sigFrom - 15 && d < q.dOut + 20) return true; return false; }
  function noOnc(r) { const out = []; for (const q of prepRoute(r)) if (q.yld) /* not at islands / `free` build-outs: two cars fit there */ out.push([q.d - q.half - 70, q.d + q.half + 70]); return out; }

  // ---------------- drill: ?calming=<routeId>:<d>,… | all ----------------
  const D = { active: false, list: [], i: 0, state: 'idle' };
  let nextT = null, answered = false;
  function drillList() { const spec = Q.get('calming'); if (!spec || !DATA) return [];
    const all = []; for (const [id, L] of Object.entries(DATA.routes || {})) for (const e of L) all.push({ id, d: e.d, key: e.key, quiet: !!(DATA.sites[e.s] || {}).quiet });
    if (spec === 'all') { const seen = new Set(); return all.filter(x => { if (x.quiet || seen.has(x.key)) return false; seen.add(x.key); return true; }); }
    return spec.split(',').map(s => { const [id, d] = s.split(':'); const k = all.find(x => x.key === s); if (k) return k; return { id, d: +d }; }).filter(x => x.id && isFinite(x.d)); }
  async function go(i) {
    clearTimeout(nextT); D.i = (i + D.list.length) % D.list.length; const it = D.list[D.i], k = SIM.ROUTES.findIndex(r => r.id === it.id);
    if (k < 0) { toast(`Narrowing drill: route ${it.id} not found`, 's3'); return; }
    const d0 = Math.max(5, it.d - 220); answered = false; D.state = 'drive';
    if (S.ri !== k) await SIM._selectRoute(k, d0); else { S.d = d0; S.v = 0; }
    S.v = 0; S.auto = false; clearActors();   /* [ repeat: the car of the last try was left standing in the narrowing */ for (const q of items) reset(q);
    const q = (SIM.route._calmAll || []).find(x => Math.abs(x.d0 - it.d) < 3), nm = q ? q.site.name : '';
    setTimeout(() => toast(`🔎 Narrowing ${D.i + 1}/${D.list.length}${nm ? ': ' + nm : ''} (route ${k + 1}, in ${Math.round(it.d - d0)} m) — who goes first? Drive through it.  ] next · [ repeat`, '', 6500), 600); }
  function drillTick() {
    if (D.state !== 'drive' || !SIM.route || S.loading) return; const it = D.list[D.i];
    if (SIM.route.id !== it.id || answered || SIM.d < it.d + 45) return; answered = true; D.state = 'done';
    const q = (SIM.route._calmAll || []).find(x => Math.abs(x.d0 - it.d) < 3);
    const ans = !q ? 'Not found on this route' : q.side === 'C' ? 'Central island: keep right of it, no priority question.' : !q.yld ? 'A build-out with room for two cars: keep off it, nobody has to wait.'
      : q.side === 'B' ? (q.sign === '3.09' ? 'One lane, sign 3.09 (red ring, black + red arrow): YOU give way to oncoming traffic.' : q.sign === '3.10' ? 'One lane, sign 3.10 (blue square): you have priority, oncoming traffic waits.' : 'Pinched from both sides and no sign: nobody has the obstacle "on his side" — whoever is there first goes, the second waits. If in doubt, wait.')
      : q.yld === 'us' ? (q.side === 'R' ? 'The island was on YOUR side: signal left, pass on the left of it and wait for oncoming traffic (unsigned: the side that is blocked gives way; sign 3.09 says the same).' : 'Sign 3.09: you give way to oncoming traffic although the obstacle is on their side.')
      : q.side === 'L' ? 'The island was on the ONCOMING side: you had priority (they wait; sign 3.10 says the same). Keep right, keep moving, watch them.' : 'Sign 3.10: you had priority although the obstacle is on your side.';
    toast(`Answer: ${ans}${q && q.res ? '  — you: ' + q.res : ''}`, '', 9000);
    if (D.i < D.list.length - 1) nextT = setTimeout(() => go(D.i + 1), 9500); else setTimeout(() => toast(`✓ Drill finished: ${D.list.length} narrowing${D.list.length > 1 ? 's' : ''}. [ = repeat the last one`, 'ok', 6000), 9500); }
  function startDrill() {
    D.list = drillList(); if (!D.list.length) return; D.active = true;
    addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test((e.target || {}).tagName || '')) return;
      if (e.key === ']') { e.preventDefault(); go(D.i + 1); } else if (e.key === '[') { e.preventDefault(); go(D.i); } });
    const iv = setInterval(() => { if (!SIM.route || S.loading) return; const l = document.querySelector('#load'); if (l && l.style.display !== 'none') return;
      clearInterval(iv); SIM.onTick(drillTick); go(Math.max(0, Math.min(D.list.length - 1, +(Q.get('i') || 0)))); }, 300); }

  const CALMING = window.CALMING = {
    cfg, log, stats, force: null, on: true, drill: D,
    get data() { return DATA; }, get items() { return items; }, get actors() { return [...live]; },
    noOnc, excuse, sigZone, hit, sideAdj, _tick: dt => tick(dt), _extent: extent, _extents: extents, _lane: (r, d, o) => laneHook(r, d, o), _cap: d => items.map(q => [q.key, q.st, q.entered, String(capFor(q, d)), JSON.stringify(pendingOf(q) && { gap: pendingOf(q).gap, past: pendingOf(q).past })]),
    async init(sim) {
      SIM = sim; S = SIM.state; C = SIM.Cesium; viewer = SIM.viewer; T = window.TRAFFIC;
      try { DATA = await (await fetch('calming.json')).json(); } catch (e) { console.warn('calming.json missing: no village-entry narrowings', e); DATA = null; return; }
      makeAtlas(); S.calmYaw = 0;
      if (T) T.sideAdj = sideAdj;
      const prevCap = SIM.autoCap; SIM.autoCap = () => { let cap = prevCap ? prevCap() : Infinity; if (SIM.route && items.length) for (const q of items) cap = Math.min(cap, capFor(q, SIM.d)); return cap; };
      SIM.onRoute(() => { builtFor = null; clearActors(); });
      SIM.onTick(tick);
      if (Q.get('calming') && !Q.get('drill')) startDrill();
    },
  };
})();
