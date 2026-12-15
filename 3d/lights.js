// Cossonay 3D Drive — lights: REAL traffic lights where OpenStreetMap has them on the routes (data/osm-nodes.json:
// highway=traffic_signals / crossing=traffic_signals), with Swiss cycles, obeying traffic + pedestrians, judging and autopilot.
//
// Sites (route id -> signal):
//   L-A1-N   (route 1)  A1 ramp metering at the Cossonay junction      OSM node 14405782977 (stop line at the node, d ≈ 6829)
//   L-A1-LSN (route 4)  A1 ramp metering on the southbound Cossonay ramp (Street View label "Ramp signal ahead", no OSM node, d ≈ 6525)
//   L-A1-LSN (route 4)  Crissier exit, signalised pedestrian crossing on the ramp   OSM crossing 377063489 (d ≈ 11638, stop line 5 m before)
//   L-A1-LSN (route 4)  Crissier exit, Route de Crissier / Route de Buyère          OSM signal 8829830580 (stop line, d ≈ 11793)
//                        + signalised crossings 60437926 (d ≈ 11801) and 476037046 (d ≈ 11819)
// Positions are projected onto the route when it is selected, so they follow the route geometry.
//
// Cycle (Swiss): red -> red+amber (1 s) -> green -> amber (3 s) -> red.  Pedestrian green only inside the vehicle red (after a clearance).
// Ramp metering: short cycles, ONE vehicle per green; only active when SETTINGS traffic = heavy / rush (otherwise the heads are dark
// and there is nothing to obey).
//
// API (window.LIGHTS):
//   init(SIM) · sites (this route's sites) · heads ([{ id, site, kind: 'veh'|'ped', lon, lat, state }]) · log · stats
//   stateAt(route?, d?) -> { state: 'R'|'RA'|'G'|'A'|'off', stopD, dist, id, name, kind } | null   the learner's next signal
//       (route = SIM.ROUTES index + 1, a route object, or omitted = current; d omitted = SIM.d)
//   force(id, state|null)   hold a site in a state (tests; null = run the cycle again) · phase(id, state)  jump to the start of a state
//   exclFor(route) -> [[d0, d1]]   stretches where life.js must not run its own (unsignalled) zebra pedestrians
//   _tick(dt)  test hook
(() => {
  let SIM, C, viewer, S, T, bbs = null, prim = null, ground = null, tok = 0, zr = null, tNow = 0, prevD = 0, panelHooked = false;
  const rad = Math.PI / 180, rnd = (a, b) => a + Math.random() * (b - a);
  const DEFS = [
    // no ramp metering here: the A1 on-ramps at Cossonay have no traffic lights in reality (the two 'meter-cossonay' sites were removed)
    { id: 'crissier-ramp', routeId: 'L-A1-LSN', kind: 'junction', name: 'the Crissier exit (pedestrian crossing)', cross: [[6.5655918, 46.550968, 11638]], stopBefore: 5, G: 22, R: 14, osm: [377063489] },
    { id: 'crissier-buyere', routeId: 'L-A1-LSN', kind: 'junction', name: 'the Crissier junction (Route de Crissier)', sig: [6.5641726, 46.5499685], near: 11793,
      cross: [[6.5641104, 46.5499136, 11801], [6.5638792, 46.5498806, 11819]], G: 26, R: 18, repeater: true, osm: [8829830580, 60437926, 476037046] },
  ];
  const sites = [], heads = [], log = [], stats = { fault: 0, warn: 0, ok: 0, passed: 0 };
  const LIGHTS = window.LIGHTS = { sites, heads, log, stats };
  const level = () => (window.SETTINGS ? SETTINGS.get('traffic') : 'normal') || 'normal';
  const meterOn = () => { const l = level(); return l === 'heavy' || l === 'rush'; };
  const frontOf = () => SIM.d + (window.FREEDRIVE && FREEDRIVE.active ? 2.2 : 2.7);   // the learner's front bumper (route metres)

  // ------------------------------------------------------------------ geometry
  function LL(d, side, r = zr) { const p = SIM.pointAt(d, r), e = (SIM.headingAt(d, r) + 90) * rad; return [p[0] + Math.sin(e) * side / (111320 * Math.cos(p[1] * rad)), p[1] + Math.cos(e) * side / 110540]; }
  // local frame at lon/lat/h: x = right, y = forward (compass heading hd), z = up
  function frame(ll, h, hd) { const o = C.Cartesian3.fromDegrees(ll[0], ll[1], h), m = C.Transforms.eastNorthUpToFixedFrame(o);
    return C.Matrix4.multiply(m, C.Matrix4.fromRotationTranslation(C.Matrix3.fromRotationZ(-hd * rad)), new C.Matrix4()); }
  const wpt = (M, x, y, z) => C.Matrix4.multiplyByPoint(M, new C.Cartesian3(x, y, z), new C.Cartesian3());
  function box(inst, M, cx, cy, cz, sx, sy, sz, css) {
    inst.push(new C.GeometryInstance({ geometry: C.BoxGeometry.fromDimensions({ dimensions: new C.Cartesian3(sx, sy, sz), vertexFormat: C.PerInstanceColorAppearance.VERTEX_FORMAT }),
      modelMatrix: C.Matrix4.multiply(M, C.Matrix4.fromTranslation(new C.Cartesian3(cx, cy, cz)), new C.Matrix4()),
      attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(css)) } })); }
  function strip(d0, d1, s0, s1) { return [LL(d0, s0), LL(d1, s0), LL(d1, s1), LL(d0, s1)].flat(); }

  // images for the lamps (billboards)
  function glowImg() { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 1, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.42, 'rgba(255,255,255,1)'); gr.addColorStop(0.62, 'rgba(255,255,255,.5)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64); return c.toDataURL(); }
  function manImg(walk, css) { const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d');
    g.fillStyle = '#050505'; g.beginPath(); g.arc(32, 32, 30, 0, 7); g.fill();
    g.shadowColor = css; g.shadowBlur = 9; g.fillStyle = css; g.strokeStyle = css; g.lineCap = 'round'; g.lineWidth = 6;
    g.beginPath(); g.arc(walk ? 35 : 32, 13, 5, 0, 7); g.fill();
    const ln = (...p) => { g.beginPath(); g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.stroke(); };
    if (walk) { ln(34, 22, 31, 36); ln(31, 36, 22, 52); ln(31, 36, 40, 44, 42, 54); g.lineWidth = 4; ln(34, 24, 24, 32); ln(34, 24, 43, 31); }
    else { g.lineWidth = 9; ln(32, 23, 32, 36); g.lineWidth = 5; ln(29, 38, 29, 54); ln(35, 38, 35, 54); g.lineWidth = 4; ln(25, 23, 25, 37); ln(39, 23, 39, 37); }
    return c.toDataURL(); }
  const IMG = {};
  const COL = { R: '#ff2a1c', A: '#ffb000', G: '#2bff6a' };
  const LAMPZ = [3.07, 2.75, 2.43], PEDZ = [2.44, 2.16];

  // vehicle head: grey pole, black housing with three lenses, black backplate with a white border; faces traffic driving along +y
  function vehHead(inst, M, low) {
    box(inst, M, 0, 0.12, 1.72, 0.11, 0.11, 3.44, '#8d9399'); box(inst, M, 0, 0.12, 0.5, 0.13, 0.13, 0.5, '#e8c21a'); box(inst, M, 0, 0.12, 0.5, 0.135, 0.135, 0.16, '#16181c');
    box(inst, M, 0, 0.075, 2.75, 0.68, 0.02, 1.34, '#f2f2f2'); box(inst, M, 0, 0.06, 2.75, 0.62, 0.03, 1.28, '#101214');
    box(inst, M, 0, -0.04, 2.75, 0.34, 0.2, 1.02, '#0b0c0e');
    LAMPZ.forEach((z, i) => { box(inst, M, 0, -0.142, z, 0.215, 0.012, 0.215, ['#4a0f0c', '#4a3608', '#0c3a1c'][i]); box(inst, M, 0, -0.2, z + 0.125, 0.25, 0.14, 0.02, '#0b0c0e'); });
    if (low) { box(inst, M, 0, 0.0, 1.5, 0.16, 0.13, 0.42, '#0b0c0e'); [1.63, 1.5, 1.37].forEach((z, i) => box(inst, M, 0, -0.068, z, 0.085, 0.01, 0.085, ['#4a0f0c', '#4a3608', '#0c3a1c'][i])); }   // small repeater at eye level (as on Swiss poles)
  }
  function pedHead(inst, M) { box(inst, M, 0, 0.1, 1.35, 0.09, 0.09, 2.7, '#8d9399'); box(inst, M, 0, -0.02, 2.3, 0.3, 0.17, 0.62, '#0b0c0e');
    PEDZ.forEach((z, i) => box(inst, M, 0, -0.108, z, 0.2, 0.01, 0.2, ['#3d0d0a', '#0a3018'][i])); }

  // ------------------------------------------------------------------ sites for the selected route
  function makeSites(r) {
    sites.length = 0; heads.length = 0;
    for (const D of DEFS) { if (D.routeId !== r.id) continue;
      let stopD = D.d; const cross = [];
      try {
        if (D.sig) { const [d, off] = SIM.projectToRoute(D.sig[0], D.sig[1], D.near, r); if (off > 12) { console.warn('lights: signal', D.id, 'is', Math.round(off), 'm off the route, skipped'); continue; } stopD = d; }
        for (const c of D.cross || []) { const [d, off] = SIM.projectToRoute(c[0], c[1], c[2], r); if (off <= 12) cross.push({ d, peds: [], tSpawn: 0, delay: 2 }); }
        if (stopD == null && cross.length) stopD = cross[0].d - (D.stopBefore || 5);
      } catch (e) { console.error('lights: projection', e); continue; }
      if (stopD == null || stopD < 30 || stopD > r._len - 30) continue;
      for (const c of cross) c.delay = c.d - stopD > 14 ? 4 : 2;   // pedestrian green starts later at the crossing farther behind the line (vehicles still clearing)
      const s = { ...D, r, stopD, cross, lane: SIM.laneAt(stopD, r), st: D.kind === 'meter' ? 'R' : ['G', 'G', 'R', 'A'][(Math.random() * 4) | 0], t: 0, forced: null, served: 0, redFor: 6, greenFor: 2.6, heads: [], queued: false, cars: [], j: newJ(), on: true };
      s.t = D.kind === 'meter' ? 0 : rnd(0, s.st === 'G' ? D.G * 0.7 : s.st === 'R' ? D.R * 0.5 : 1);
      sites.push(s);
    }
    sites.sort((a, b) => a.stopD - b.stopD);
  }
  const newJ = () => ({ waited: false, x: null, done: false, over: false, stopped: false, amber: null, near: false });

  async function build(r) {
    const my = ++tok; dispose();
    if (!sites.length) return;
    // head positions: lon/lat, heading they face traffic from, kind
    const items = [];
    for (const s of sites) { const hd = SIM.headingAt(s.stopD, r), c = s.lane, X = s.stopD;
      const add = (d, side, hdg, kind, o = {}) => items.push({ s, d, side, hdg, kind, ll: LL(d, side, r), ...o });
      if (s.kind === 'meter') { add(X + 2.5, c + 3.0, hd, 'veh', { low: true }); add(X + 2.5, c - 3.0, hd, 'veh', { low: true }); }
      else { add(X + 2.2, c + 2.9, hd, 'veh', { low: true }); if (s.repeater) add(X + 24, c - 5.5, hd, 'veh'); else add(X + 11, c + 2.9, hd, 'veh'); }   // repeater on the far side of the junction / crossing
      for (const cr of s.cross) { const h2 = SIM.headingAt(cr.d, r), w = 3.9; cr.w = w;
        add(cr.d + 2.4, w + 0.5, h2 + 90, 'ped', { cr }); add(cr.d - 2.4, -w - 0.5, h2 - 90, 'ped', { cr }); }   // each faces the walker waiting on the other side
    }
    const carto = items.map(it => C.Cartographic.fromDegrees(it.ll[0], it.ll[1]));
    try { await Promise.race([SIM.sampleHeights(carto), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))]); } catch (e) { console.warn('lights: terrain sampling failed, using the road heights', e); }
    if (my !== tok) return;
    const inst = []; bbs = viewer.scene.primitives.add(new C.BillboardCollection());
    items.forEach((it, i) => { const road = SIM.terrainAt(it.d, r); let h = carto[i].height; if (h == null || !isFinite(h) || h === 0 || (road != null && Math.abs(h - road) > 2.5)) h = road != null ? road : SIM.groundAt(it.ll[0], it.ll[1], r, it.d);
      const M = frame(it.ll, h, it.hdg), s = it.s, lamps = [];
      // lamp glows are sized in METRES (they were screen pixels: at 50 m the glow was 7x the housing, so the head changed shape on approach). The metres go
      // in `scale` of a 1 m billboard because Cesium rounds width / height to whole numbers; show() enlarges far lamps just enough to keep the colour readable
      const bb = (y, z, img, css, w) => { const b = bbs.add({ image: img, position: wpt(M, 0, y, z), color: css ? C.Color.fromCssColorString(css) : C.Color.WHITE, width: 1, height: 1, scale: w, sizeInMeters: true, show: false, eyeOffset: new C.Cartesian3(0, 0, -0.22) }); b._w = w; return b; };
      if (it.kind === 'veh') { vehHead(inst, M, it.low); ['R', 'A', 'G'].forEach((k, j) => lamps.push({ k, b: bb(-0.16, LAMPZ[j], IMG.glow, COL[k], 0.34) }));
        if (it.low) ['R', 'A', 'G'].forEach((k, j) => lamps.push({ k, b: bb(-0.08, [1.63, 1.5, 1.37][j], IMG.glow, COL[k], 0.13) })); }
      else { pedHead(inst, M); lamps.push({ k: 'R', b: bb(-0.125, PEDZ[0], IMG.manR, null, 0.22) }, { k: 'G', b: bb(-0.125, PEDZ[1], IMG.manG, null, 0.22) }); }
      const H = { id: s.id + ':' + it.kind + s.heads.length, site: s.id, kind: it.kind, lon: it.ll[0], lat: it.ll[1], d: it.d, state: 'off', cr: it.cr || null, lamps, pos: wpt(M, 0, 0, 2.6), face: C.Cartesian3.subtract(wpt(M, 0, -1, 2.6), wpt(M, 0, 0, 2.6), new C.Cartesian3()) };
      s.heads.push(H); heads.push(H); });
    try { prim = viewer.scene.primitives.add(new C.Primitive({ geometryInstances: inst, asynchronous: false, appearance: new C.PerInstanceColorAppearance({ flat: false, translucent: false, closed: true }) })); } catch (e) { console.error('lights: heads', e); }
    // white stop lines (0.5 m) across the lane, draped on the road
    const gi = sites.map(s => new C.GeometryInstance({ geometry: new C.PolygonGeometry({ polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(strip(s.stopD, s.stopD + 0.5, s.lane - 1.75, s.lane + 1.75))), arcType: C.ArcType.GEODESIC }),
      attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#f4f4f1')) } }));
    try { ground = viewer.scene.groundPrimitives.add(new C.GroundPrimitive({ geometryInstances: gi, classificationType: C.ClassificationType.TERRAIN, appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }) })); } catch (e) { console.error('lights: stop lines', e); }
    LIGHTS.built = true;
  }
  function dispose() { LIGHTS.built = false;
    if (prim) { viewer.scene.primitives.remove(prim); prim = null; } if (ground) { viewer.scene.groundPrimitives.remove(ground); ground = null; } if (bbs) { viewer.scene.primitives.remove(bbs); bbs = null; }
    for (const s of sites) s.heads = []; heads.length = 0; }

  // ------------------------------------------------------------------ cycles
  const pedGreen = (s, cr) => s.st === 'R' && !s.forcedPedOff && (s.forced ? s.t > cr.delay : s.t > cr.delay && s.t < s.R - 6);
  function enter(s, st) { s.st = st; s.t = 0;
    if (st === 'G') s.served = 0;
    if (st === 'A') { const gap = s.stopD - frontOf(), v = SIM.v, room = gap - v * 0.8;   // could the learner stop comfortably? (0.8 s reaction, then < 3.5 m/s²)
      s.j.amber = gap > -0.3 ? { gap, v, need: room > 0.1 ? v * v / (2 * room) : Infinity, stoppable: room > 0.1 && v * v / (2 * room) < 3.5 } : null; }
    if (s.kind === 'meter' && st === 'R') { const rush = level() === 'rush'; s.redFor = rush ? rnd(6, 9) : rnd(4, 6); s.greenFor = rush ? 2.4 : 3.2; } }
  function cycle(s, dt) {
    if (s.forced) { if (s.forced === 'off') { s.on = false; s.st = 'off'; return; } s.on = true; if (s.st !== s.forced) enter(s, s.forced); s.t += dt; return; }
    if (s.kind === 'meter') { if (!meterOn()) { s.on = false; s.st = 'off'; s.t = 0; return; } if (s.st === 'off') enter(s, 'R'); s.on = true; }
    s.t += dt;
    if (s.kind === 'meter') {
      if (s.st === 'R' && s.t >= s.redFor) enter(s, 'RA'); else if (s.st === 'RA' && s.t >= 1) enter(s, 'G');
      else if (s.st === 'G' && (s.t >= s.greenFor || (s.served >= 1 && s.t >= 1.2))) enter(s, 'A'); else if (s.st === 'A' && s.t >= 2) enter(s, 'R');
    } else {
      if (s.st === 'G' && s.t >= s.G) enter(s, 'A'); else if (s.st === 'A' && s.t >= 3) enter(s, 'R'); else if (s.st === 'R' && s.t >= s.R) enter(s, 'RA'); else if (s.st === 'RA' && s.t >= 1) enter(s, 'G');
    }
  }
  function show(s) { const cam = viewer.camera.positionWC, v = new C.Cartesian3();
    for (const H of s.heads) { const front = C.Cartesian3.dot(C.Cartesian3.subtract(cam, H.pos, v), H.face) > 0;
      const far = Math.max(1, C.Cartesian3.magnitude(v) / 47); for (const l of H.lamps) l.b.scale = l.b._w * far;   // true size up to 47 m, then a constant size on screen (~6 px on a 1280 px view)
      if (H.kind === 'veh') { H.state = s.st; const on = s.st === 'off' ? '' : s.st === 'RA' ? 'RA' : s.st; for (const l of H.lamps) l.b.show = front && on.includes(l.k); }
      else { const g = pedGreen(s, H.cr); H.state = s.st === 'off' ? 'off' : g ? 'G' : 'R'; for (const l of H.lamps) l.b.show = front && H.state === l.k; } } }

  // ------------------------------------------------------------------ other traffic + pedestrians
  function control(s, dt) {
    const X = s.stopD, d = SIM.d;
    // a short queue already waiting at the light when the learner comes into view (heavier traffic = longer)
    if (!s.queued && s.on && X - d > 110 && X - d < 260) { s.queued = true; const l = level();
      let n = s.kind === 'meter' ? (l === 'rush' ? 2 + ((Math.random() * 2) | 0) : 1 + ((Math.random() * 2) | 0)) : s.st === 'G' && s.t < s.G - 12 ? 0 : l === 'rush' ? 2 + ((Math.random() * 2) | 0) : l === 'heavy' ? 1 + ((Math.random() * 2) | 0) : l === 'normal' ? (Math.random() * 2) | 0 : 0;
      if (LIGHTS.queue != null) n = LIGHTS.queue;
      for (let j = 0, p0 = X - 3.4; j < n; j++, p0 -= rnd(6.8, 7.6)) { if (p0 < d + 60) break;
        if (T.actors.some(a => !a.removed && a.P && a.P.route === zr && a.d != null && Math.abs(a.d - p0) < 7 && Math.abs((a.P.side ?? 1.6) - s.lane) < 2.2)) continue;
        try { const a = T.spawn({ kind: Math.random() < 0.85 ? 'car' : 'van', path: { route: zr, from: p0, to: Math.min(zr._len - 20, X + 620), side: s.lane }, speed: 45, followLimits: rnd(0.9, 1), tag: 'lights', atEnd: 'remove', v0: 0 }); s.cars.push(a); } catch (e) { console.warn('lights: queue', e); } } }
    if (X - d > 400 || d - X > 120) s.queued = false;
    // vehicles in the learner's lane obey: stop at the line on red / red+amber / amber (when they can), go on green; metering: one per green
    for (const a of T.actors) { if (a.removed || a.static || a.kind === 'ped' || !a.P || a.P.route !== zr || a.P.dir <= 0 || a.d == null || Math.abs((a.P.side ?? 1.6) - s.lane) > 2.2) continue;
      const m = X - 1 - a.hl - a.d;
      if (a._lgPrev != null && a._lgSite === s.id && a._lgPrev <= X - a.hl && a.d > X - a.hl) { if (s.st === 'G') s.served++; }   // its front crossed the line
      if (m > -4 && m < 200) { a._lgPrev = a.d; a._lgSite = s.id; }
      if (m <= -1.5 || m >= 150) { if (a._lgHold === s.id && m <= -1.5) { a._lgHold = null; } continue; }
      const may = !s.on || (s.st === 'G' && (s.kind !== 'meter' || s.served < 1));
      if (may) { if (a._lgHold === s.id) { a._lgHold = null; a.go(); } continue; }
      if (a._lgHold !== s.id && m < a.v * a.v / 7 - 1) continue;   // too close to stop: it goes through
      a._lgHold = s.id; a.stopIn(Math.max(0, m)); }
    // pedestrians at the signalised crossings: wait at the kerb on red, cross on their green
    for (const cr of s.cross) { const near = cr.d - d > -40 && cr.d - d < 240, g = pedGreen(s, cr);
      cr.peds = cr.peds.filter(p => !p.a.removed);
      for (const p of cr.peds) { const a = p.a;
        if (!p.released && g && (s.forced || s.t < s.R - 6 - 3) && a.v < 0.05 && a.s > 1.8) { p.wait = (p.wait || 0) + dt; if (p.wait > p.react) { p.released = true; a.go(); } }
        if (a.arrived) { p.done = (p.done || 0) + dt; if (p.done > 3) a.remove(); }
        if (!near && !(p.released && !a.arrived)) a.remove(); }
      cr.tSpawn -= dt; const want = LIGHTS.peds != null ? LIGHTS.peds : level() === 'light' ? 1 : 2;
      if (near && cr.tSpawn <= 0 && cr.peds.filter(p => !p.released).length < want && cr.peds.length < want + 2 && cr.d - d > 25) { cr.tSpawn = rnd(5, 12);
        const sg = Math.random() < 0.5 ? 1 : -1, w = cr.w || 3.9, along = sg * rnd(0.7, 0.95), path = [LL(cr.d + along, sg * (w + 2.6)), LL(cr.d + along, sg * (w + 0.3)), LL(cr.d + along, -sg * (w + 0.3)), LL(cr.d + along, -sg * (w + 4.5))];   // two tracks 1.6 m apart: walkers coming the other way do not block each other
        try { const a = T.spawn({ kind: 'ped', path, speed: rnd(1.25, 1.5), tag: 'lights', sampleTerrain: false, atEnd: 'stop', solid: false, stopAt: [{ at: 2.25, wait: Infinity }] }); cr.peds.push({ a, released: false, react: rnd(0.3, 1.2) }); } catch (e) { console.warn('lights: pedestrian', e); } } }
  }

  // ------------------------------------------------------------------ judging the learner
  function note(kind, msg, fr) { const auto = !!S.auto; log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, fr: fr || null, auto }); if (log.length > 120) log.shift();
    if (!auto) stats[kind]++;
    if (!S.paused && !(auto && kind !== 'ok')) SIM.toast((kind === 'fault' ? '✗ ' : kind === 'warn' ? '⚠ ' : '✓ ') + msg + (auto && kind === 'ok' ? ' (autopilot)' : ''), kind === 'fault' ? 's3' : kind === 'ok' ? 'ok' : '', kind === 'fault' ? 5500 : 3500);
    render(); }
  function judge(s, pf) {
    const j = s.j, X = s.stopD, f = frontOf(), v = SIM.v, st = s.st;
    if (f < X - 180 || f > X + 60) { if (j.x || j.waited || j.near) s.j = newJ(); return; }
    j.near = true;
    if (j.done) return;
    if (!s.on || st === 'off') { if (f > X + 4) j.done = true; return; }
    if (st !== 'G' && v < 0.3 && f > X - 60 && f <= X + 1) j.waited = true;
    if (!j.x && pf <= X + 0.3 && f > X + 0.3) { j.x = { st, served: s.served };
      if (st === 'G') { j.done = true; stats.passed++;
        if (s.kind === 'meter' && s.served >= 1) note('fault', `Ramp metering: one vehicle per green — you followed the car ahead through at ${s.name}`, 'Un seul véhicule par vert');
        else if (j.waited) note('ok', `Waited for green at ${s.name}`); else render();
        s.served++; return; }
      if (st === 'RA') { j.done = true; stats.passed++; note('warn', `Moved off before green at ${s.name}: red + amber means get ready, wait for the green light`, 'Départ avant le vert'); return; } }
    if (!j.x) return;
    // over the line while it was not green: stopped just past it = warning; carried on = red light / amber
    if (st === 'G') { j.done = true; stats.passed++; if (j.x.st === 'R' && !j.stopped) note('warn', `Moved off before green at ${s.name}: wait for the green light`, 'Départ avant le vert'); return; }
    if (v < 0.3 && f <= X + 4.5) { if (!j.stopped) { j.stopped = true; if (f > X + 1 && !j.over) { j.over = true; note('warn', `Stopped over the stop line at ${s.name} (${(f - X).toFixed(1)} m past it)`, "Ligne d'arrêt dépassée"); } } return; }
    if (f > X + 4) { j.done = true; stats.passed++; const was = j.stopped ? st : j.x.st;
      if (was === 'A') { if (j.amber && j.amber.stoppable) note('warn', `Amber light at ${s.name}: you had room to stop (${j.amber.gap.toFixed(0)} m at ${Math.round(j.amber.v * 3.6)} km/h, ${j.amber.need.toFixed(1)} m/s²)`, "Orange: s'arrêter si possible"); else render(); }
      else note('fault', `Ran a red light at ${s.name}`, 'Feu rouge brûlé'); }
  }
  // autopilot (rails and free steering): SIM.autoCap = highest speed (m/s) the autopilot may drive now
  function autoCap() { let cap = Infinity; if (!zr || SIM.route !== zr) return cap; const f = frontOf(), v = SIM.v;
    for (const s of sites) { if (!s.on || s.st === 'off') continue; const X = s.stopD; if (f > X + 0.3 || f < X - 170) continue;
      const go = (s.st === 'G' && !(s.kind === 'meter' && s.served >= 1)) || (s.st === 'A' && (!s.j.amber || !s.j.amber.stoppable));
      if (go) continue; const gap = X - 2.3 - f; cap = Math.min(cap, gap <= 0.25 ? 0 : Math.sqrt(2 * 1.8 * gap) + 0.3);   // the autopilot's own braking lags ~1 m: it ends about 1 m before the line
      if (cap < 3.2 && window.SCENARIOS && SCENARIOS.hold) SCENARIOS.hold(); }
    void v; return cap; }

  // ------------------------------------------------------------------ panel
  const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const STN = { R: '🔴 red', RA: '🔴🟡 red + amber', G: '🟢 green', A: '🟡 amber', off: '⚫ off (no metering at this traffic level)' };
  function panelHtml() { const col = { fault: '#ff4d4f', warn: '#ffb020', ok: '#2ecc71' }, ic = { fault: '✗', warn: '⚠', ok: '✓' }, last = log.slice(-4).reverse(), nx = stateAt();
    return `<div class="scDb" style="border-left-color:#2bff6a"><b>Lights</b> <span>${sites.length} on this route · ${stats.passed} passed · ✗ ${stats.fault} · ⚠ ${stats.warn} · ✓ ${stats.ok}${nx ? ` · next: ${STN[nx.state] || nx.state} in ${Math.max(0, Math.round(nx.dist / 10) * 10)} m` : ''}</span>` +
      last.map(e => `<br><b style="color:${col[e.kind]}">${ic[e.kind]}</b> <span>${esc(e.msg)}${e.fr ? ` <i>(${esc(e.fr)})</i>` : ''}${e.auto ? ' (autopilot)' : ''}</span>`).join('') + '</div>'; }
  function render() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }
  function hookPanel() {   // "Lights" block after whatever the other modules put into the scenarios panel (SCENARIOS.extra); hooked on the first tick = after all inits
    const SC = window.SCENARIOS; if (!SC) return; const desc = Object.getOwnPropertyDescriptor(SC, 'extra') || {}; let plain = desc.get ? null : SC.extra;
    const prev = () => desc.get ? desc.get.call(SC) : plain, mine = () => { let h = ''; try { const f = prev(); h = typeof f === 'function' ? f() : ''; } catch (e) {} return h + (sites.length ? panelHtml() : ''); };
    try { Object.defineProperty(SC, 'extra', { configurable: true, get: () => mine, set: f => { if (f === mine) return; if (desc.set) desc.set.call(SC, f); else plain = f; } }); } catch (e) { console.warn('lights: panel', e); } }

  // ------------------------------------------------------------------ API + wiring
  function stateAt(route, d) { let r = route == null ? SIM.route : typeof route === 'number' ? SIM.ROUTES[route - 1] : route; if (!r || r !== zr) return null; if (d == null) d = SIM.d;
    const f = d + (frontOf() - SIM.d), s = sites.find(s => s.stopD + 0.3 > f); if (!s) return null;
    return { state: s.on ? s.st : 'off', stopD: s.stopD, dist: s.stopD - f, id: s.id, name: s.name, kind: s.kind }; }
  let lastPanel = '';
  function tick(dt) {
    if (!panelHooked) { panelHooked = true; hookPanel(); }
    const r = SIM.route; if (!r || r !== zr || !sites.length || SIM.loading) return;
    const run = !S.paused && S.mode === 'drive'; if (run) tNow += dt;
    const d = SIM.d, f = frontOf(); if (Math.abs(d - prevD) > 60 || d < prevD - 3) { prevD = d; for (const s of sites) { s.j = newJ(); s.queued = false; } }   // jumped (N / B / J / Home / Backspace)
    const pf = f - (d - prevD);
    for (const s of sites) { try { if (run) { cycle(s, dt); if (Math.abs(s.stopD - d) < 450) control(s, dt); judge(s, pf); } if (LIGHTS.built) show(s); } catch (e) { console.error('lights', e); } }
    prevD = d;
    const nx = stateAt(), key = nx ? nx.state + Math.round(nx.dist / 10) : ''; if (key !== lastPanel && nx && nx.dist < 400) { lastPanel = key; render(); }
  }
  function load(r) { for (const a of (T && T.actors) || []) if (a.tag === 'lights' && !a.removed) a.remove();
    zr = r; prevD = SIM.d; try { makeSites(r); } catch (e) { console.error('lights: sites', e); sites.length = 0; }
    build(r).catch(e => console.error('lights: build', e));
    console.info('lights:', sites.map(s => `${s.id} stop line ${Math.round(s.stopD)} m${s.cross.length ? ' · crossings ' + s.cross.map(c => Math.round(c.d)).join(', ') : ''}`).join(' · ') || 'none on this route'); }

  Object.assign(LIGHTS, {
    stateAt, panelHtml, queue: null, peds: null, _tick: dt => tick(dt),
    force(id, st) { const s = sites.find(s => s.id === id); if (s) { s.forced = st || null; if (st) { if (st === 'off') { s.st = 'off'; s.on = false; } else { s.on = true; if (s.st !== st) enter(s, st); } } } return s; },
    phase(id, st) { const s = sites.find(s => s.id === id); if (s) { s.on = true; enter(s, st); } return s; },
    exclFor(r) { const out = []; if (r === zr) { for (const s of sites) for (const c of s.cross) out.push([c.d - 45, c.d + 45]); } else for (const D of DEFS) if (D.routeId === r.id) for (const c of D.cross || []) out.push([c[2] - 45, c[2] + 75]); return out; },
    init(sim) {
      SIM = sim; C = SIM.Cesium; viewer = SIM.viewer; S = SIM.state; T = window.TRAFFIC; if (!T) { console.warn('lights: needs traffic.js'); return; }
      IMG.glow = glowImg(); IMG.manR = manImg(false, '#ff3a2a'); IMG.manG = manImg(true, '#38ff7a');
      SIM.autoCap = autoCap;
      SIM.onRoute(r => load(r)); SIM.onTick(tick);
    },
  });
})();
