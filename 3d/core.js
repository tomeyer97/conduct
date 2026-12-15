// Cossonay 3D Drive — core: swisstopo 3D world, routes, driving on rails, camera, HUD, coach.
// Other modules (signs.js, traffic.js, scenarios.js) plug in through window.SIM (API documented below).
(() => {
  const C = window.Cesium; const $ = s => document.querySelector(s);
  const R = window.ROUTES || [];
  const toRad = d => d * Math.PI / 180, toDeg = r => r * 180 / Math.PI;
  const store = { get(k, d) { try { const v = localStorage.getItem('3d:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
                  set(k, v) { try { localStorage.setItem('3d:' + k, JSON.stringify(v)); } catch {} } };
  function dist(a, b) { const R0 = 6371000, dLat = toRad(b[1] - a[1]), dLon = toRad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * R0 * Math.asin(Math.sqrt(h)); }
  function bearing(a, b) { const y = Math.sin(toRad(b[0] - a[0])) * Math.cos(toRad(b[1]));
    const x = Math.cos(toRad(a[1])) * Math.sin(toRad(b[1])) - Math.sin(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.cos(toRad(b[0] - a[0]));
    return (toDeg(Math.atan2(y, x)) + 360) % 360; }

  // ---------------- route geometry ----------------
  function prep(r) {
    if (r._cum) return r;
    shiftRoute(r);   // centre shift: the line onto the real road first (no-op when already done / nothing to shift / switched off)
    let cum = r._cumS; if (!cum) { const L = r.line; cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + dist(L[i - 1], L[i])); }   // shifted route: d stays the distance along the ORIGINAL line
    r._cum = cum; r._len = cum[cum.length - 1];
    r.turns = r.steps.filter(s => s.type !== 'depart');
    r._h = null;   // terrain heights per vertex, filled async
    // signed curvature (1/m, + = right-hand bend) every 5 m from 20 m chords, and the comfortable bend speed (m/s) derived from it
    const n = Math.ceil(r._len / 5) + 1, k = new Float32Array(n), vb = new Float32Array(n);
    for (let i = 0; i < n; i++) { const d = i * 5, a = pointAt(r, d - 20), b = pointAt(r, d), c = pointAt(r, d + 20);
      const la = dist(a, b), lb = dist(b, c); if (la < 8 || lb < 8) { k[i] = 0; continue; }
      const dth = angDiff(bearing(b, c), bearing(a, b)); k[i] = Math.abs(dth) < 4 ? 0 : toRad(dth) / ((la + lb) / 2); }
    for (let i = 0; i < n; i++) { const m = Math.max(Math.abs(k[i]), ((Math.abs(k[i - 1] || 0) + Math.abs(k[i]) + Math.abs(k[i + 1] || 0)) / 3)); vb[i] = m ? Math.max(4.2, Math.min(60, Math.sqrt(2.8 / m))) : 60; }
    r._k = k; r._vb = vb;
    // one-lane stretches (motorway slip roads): the OSRM line is already the middle of the lane there
    r._ramps = []; for (const s of r.steps) { if (s.type === 'merge') r._ramps.push([s.d - 420, s.d + 60]); if (s.type === 'off ramp') r._ramps.push([s.d + 40, s.d + 330]); if (s.type === 'on ramp') r._ramps.push([s.d, s.d + 420]); }
    return r;
  }
  const WX0 = { brake: 6.5, brakeK: 1, gripK: 1, autoK: 1, follow: 2 }, WX = () => window.WEATHER || WX0;   // weather: wet-road physics (weather.js)
  const angDiff = (a, b) => ((a - b) % 360 + 540) % 360 - 180;   // a - b in (-180, 180]
  const curvAt = (r, d) => r._k[Math.max(0, Math.min(r._k.length - 1, Math.round(d / 5)))];
  const bendSpeedAt = (r, d) => r._vb[Math.max(0, Math.min(r._vb.length - 1, Math.round(d / 5)))];
  // highest speed (m/s) at d from which every bend in the next 150 m can still be reached at its bend speed with gentle braking
  let capBend = 60;   // bend speed (m/s) of the bend that currently limits the car
  function bendCap(r, d) { let cap = 99; capBend = 60; const gk = WX().gripK, bk = WX().brakeK;   // weather: wet road = slower through bends, gentler braking towards them
    for (let s = 0; s <= 150; s += 5) { let vb = bendSpeedAt(r, d + s); if (vb < 59) { vb *= gk; const c = Math.sqrt(vb * vb + 2 * 2.8 * bk * s); if (c < cap) { cap = c; capBend = vb; } } } return cap; }
  // metres right of the centreline where the car drives at d (right lane; ~0 on one-lane slip roads)
  let CFX = null, RINGS0 = []; const cfxP = Promise.all([fetch('centre-fix.json').then(x => x.json()).then(j => { CFX = j; }).catch(() => {}),   // tools/centre-fix.mjs
    fetch('roundabouts.json').then(x => x.json()).then(j => { RINGS0 = (j.rings || []).filter(q => q.c); }).catch(() => {})]);   // centre shift: rings stay on the OSM line
  // ---- centre shift (road audit: 25 stretches where the OSM route line lies 2-5.5 m beside the road in the photo, so the lane and the traffic
  // were on the verge or in the wrong lane). The route GEOMETRY moves onto the real centre (centre-fix.json), every d stays valid:
  // r.line = shifted (and densified where shifted) line, r._cumS = for each of its vertices the distance along the ORIGINAL line (prep uses it as
  // r._cum, so steps / limits / scenarios / heights / road-facts keep their d), r._line0 / r._cum0 = the original, r._shift = metres applied every 5 m.
  // An earlier try moved only the learner's lane: learner and oncoming cars disagreed. Moving the line moves everything that is addressed by d.
  // shiftLine is pure (no globals) so tools/centre-shift-check.mjs can run this very code offline.
  /*SHIFT-BEGIN*/
  function shiftLine(L0, cum0, F, step, opt) {
    const len = cum0[cum0.length - 1], g = 5, n = Math.floor(len / g) + 2, rad = Math.PI / 180, ky = 110540;
    let s = new Float32Array(n), any = false;
    for (let i = 0; i < n; i++) { const x = i * g / step, k = Math.floor(x), a = F[Math.min(F.length - 1, k)] || 0, b = F[Math.min(F.length - 1, k + 1)] || 0, v = a + (b - a) * (x - k);
      s[i] = Math.max(-6.5, Math.min(6.5, v)); if (v) any = true; }   // the matcher looks 7 m wide at most
    if (!any) return null;
    const at0 = d => { d = Math.max(0, Math.min(len, d)); let lo = 0, hi = cum0.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum0[m] <= d) lo = m; else hi = m; }
      const t = (d - cum0[lo]) / ((cum0[hi] - cum0[lo]) || 1); return [L0[lo][0] + (L0[hi][0] - L0[lo][0]) * t, L0[lo][1] + (L0[hi][1] - L0[lo][1]) * t]; };
    // one-way carriageways (road-facts.json) stay where they are: OSM draws each carriageway of a divided road / each arm round a splitter island, swisstopo
    // ONE axis in the middle, so the "fix" there (1.6-5.3 m, always to the left) would put the learner on the central island.
    // Roundabouts too (steps + roundabouts.json rings, 25 m around): the swisstopo ring is smaller, the moved line cut 7-10 m off across the island,
    // and the ring traffic (rbtraffic.js) drives on the OSM ring.
    const zero = (d0, d1) => { for (let i = Math.max(0, Math.floor(d0 / g)); i <= Math.min(n - 1, Math.ceil(d1 / g)); i++) s[i] = 0; };
    for (const z of opt.oneway || []) zero(z[0] - 15, z[1] + 15);
    for (const st of opt.steps || []) if (/roundabout|rotary/.test(st.type || '')) zero(st.d - 25, st.d + 50);
    if (opt.rings && opt.rings.length) for (let i = 0; i < n; i++) { if (!s[i]) continue; const p = at0(i * g), kx = 111320 * Math.cos(p[1] * rad);
      for (const q of opt.rings) if (Math.hypot((p[0] - q.c[0]) * kx, (p[1] - q.c[1]) * ky) < (q.r || 8) + 25) { s[i] = 0; break; } }
    // taper: two ±15 m box passes. The file is a ±30 m median with a 0.7 m dead band, so it steps; a step of 3 m becomes a 60 m S with ≤ 6° of yaw
    for (let pass = 0; pass < 2; pass++) { const t = new Float32Array(n); for (let i = 0; i < n; i++) { let a = 0, c = 0; for (let j = Math.max(0, i - 3); j <= Math.min(n - 1, i + 3); j++) { a += s[j]; c++; } t[i] = a / c; } s = t; }
    const sAt = d => { const x = Math.max(0, Math.min(n - 1.001, d / g)), k = Math.floor(x); return s[k] + (s[k + 1] - s[k]) * (x - k); };
    // vertices: every original one, plus one every 10 m wherever the line moves (original vertices are up to 490 m apart on straights)
    const D = []; for (let i = 0; i < cum0.length; i++) { D.push(cum0[i]); if (i + 1 < cum0.length) for (let d = Math.ceil((cum0[i] + 2) / 10) * 10; d < cum0[i + 1] - 2; d += 10) if (Math.abs(sAt(d)) > 0.03 || Math.abs(sAt(d - 10)) > 0.03 || Math.abs(sAt(d + 10)) > 0.03) D.push(d); }
    const P0 = D.map(at0), kx = 111320 * Math.cos(P0[0][1] * rad);
    // right-hand normal from the same ±8 m chord tools/centre-fix.mjs measured against
    const N = D.map(d => { const a = at0(d - 8), b = at0(d + 8), hx = (b[0] - a[0]) * kx, hy = (b[1] - a[1]) * ky, hl = Math.hypot(hx, hy) || 1; return [hy / hl, -hx / hl]; });
    let line;
    for (let it = 0; it < 8; it++) {
      line = D.map((d, i) => { const v = sAt(d); return v ? [P0[i][0] + N[i][0] * v / kx, P0[i][1] + N[i][1] * v / ky] : P0[i]; });
      // inside a tight turn a parallel line folds back on itself: halve the shift around every place where the moved line no longer runs forward
      const bad = []; for (let i = 1; i < D.length; i++) { const ox = (P0[i][0] - P0[i - 1][0]) * kx, oy = (P0[i][1] - P0[i - 1][1]) * ky, o2 = ox * ox + oy * oy; if (o2 < 0.25) continue;
        const vx = (line[i][0] - line[i - 1][0]) * kx, vy = (line[i][1] - line[i - 1][1]) * ky; if (vx * ox + vy * oy < 0.4 * o2) bad.push((D[i] + D[i - 1]) / 2); }
      if (!bad.length) break;
      const m = new Float32Array(n).fill(1); for (const d of bad) for (let i = Math.max(0, Math.floor((d - 25) / g)); i <= Math.min(n - 1, Math.ceil((d + 25) / g)); i++) { const w = 1 - Math.abs(i * g - d) / 25; if (w > 0) m[i] = Math.min(m[i], 1 - 0.5 * Math.min(1, w * 2)); }
      for (let i = 0; i < n; i++) s[i] *= m[i];
    }
    return { line, cum: D, shift: s, g };
  }
  /*SHIFT-END*/
  // next version: its roads are DRAWN from OSM, so the line may only move once those are aligned too (NEXT_ROADS_ALIGNED). ?noshift: compare. ?genheights: heights.json is per ORIGINAL vertex.
  const shiftOn = () => !(window.FULL && !window.NEXT_ROADS_ALIGNED) && !Q.has('noshift') && !Q.has('genheights');
  function shiftRoute(r) { if (r._line0 || r._cum || r._noShift || !CFX || !r.line || r.line.length < 2) return; const F = CFX.fix && CFX.fix[r.id]; if (!F || !shiftOn()) { r._noShift = true; return; }
    const L0 = r.line, cum0 = [0]; for (let i = 1; i < L0.length; i++) cum0.push(cum0[i - 1] + dist(L0[i - 1], L0[i]));
    const f = rfOf(r), o = shiftLine(L0, cum0, F, CFX.step || 10, { oneway: f && f.oneway, steps: r.steps, rings: RINGS0 }); if (!o) { r._noShift = true; return; }
    r._line0 = L0; r._cum0 = cum0; r.line = o.line; r._cumS = o.cum; r._shift = o.shift; }
  const shiftAt = (r, d) => { const s = r && r._shift; if (!s) return 0; const x = Math.max(0, Math.min(s.length - 1.001, d / 5)), k = Math.floor(x); return s[k] + (s[k + 1] - s[k]) * (x - k); };
  const laneHooks = [];   // calming: fn(r, d, lane) -> lane (the swerve around a village-entry narrowing, calming.js); narrow: the lane on a narrow road (narrow.js)
  function laneAt(r, d) { let o = S.laneOffset; for (const [a, b] of r._ramps || []) { if (d > a - 40 && d < b + 40) { const t = Math.min(1, (d - (a - 40)) / 40, ((b + 40) - d) / 40); o = Math.min(o, S.laneOffset * (1 - t) + 1.0 * t); } } for (let i = 0; i < laneHooks.length; i++) o = laneHooks[i](r, d, o); return o; }
  // heading for the driver's eyes: average of several chords, biased ahead (a driver looks into the bend); no steps at polyline vertices
  function camHeadingAt(r, d) { let sx = 0, sy = 0; for (const o of [-6, -2, 2, 6, 10, 14]) { const a = pointAt(r, Math.max(0, d + o - 7)), b = pointAt(r, Math.min(r._len, d + o + 7)); if (a[0] === b[0] && a[1] === b[1]) continue;
      const h = toRad(bearing(a, b)); sx += Math.sin(h); sy += Math.cos(h); } return sx || sy ? (toDeg(Math.atan2(sx, sy)) + 360) % 360 : headingAt(r, d); }
  function idxAt(r, d) { const c = r._cum; let lo = 0, hi = c.length - 1; d = Math.max(0, Math.min(d, r._len));
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; } return [lo, hi, (d - c[lo]) / ((c[hi] - c[lo]) || 1)]; }
  function pointAt(r, d) { const [lo, hi, t] = idxAt(r, d), L = r.line; return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; }
  function terrainAt(r, d) { if (!r._h) return null; const [lo, hi, t] = idxAt(r, d); return r._h[lo] + (r._h[hi] - r._h[lo]) * t; }
  function headingAt(r, d) { // smoothed heading of travel at d
    const a = pointAt(r, Math.max(0, d - 6)), b = pointAt(r, Math.min(r._len, d + 10)); return bearing(a, b); }
  // position on the road at distance d, `side` metres to the right of the centreline (negative = left), `up` metres above the ground
  function cartAt(r, d, side = 0, up = 0) {
    const p = pointAt(r, d), h = headingAt(r, d), g = SIM.groundAt(p[0], p[1], r, d);
    const e = toRad(h + 90), dx = Math.sin(e) * side, dy = Math.cos(e) * side;
    const lon = p[0] + dx / (111320 * Math.cos(toRad(p[1]))), lat = p[1] + dy / 110540;
    return C.Cartesian3.fromDegrees(lon, lat, g + up);
  }

  // ---------------- state ----------------
  const S = { ri: Math.min(store.get('ri', 0), R.length - 1), r: null, d: 0, v: 0, look: 0, mode: 'drive', auto: false, paused: null,
    keys: {}, lateral: 0 /* bikes: metres the learner has moved sideways out of its lane (- = left, towards the oncoming lane); set by bikes.js */, latYaw: 0 /* bikes: small heading offset (deg) while moving sideways */, laneOffset: 1.6, eye: 1.22, pitchLook: 0, offRoute: false, loading: true };
  const tickFns = [], routeFns = [];

  // ---------------- viewer ----------------
  let viewer;
  const Q = new URLSearchParams(location.search);
  const CH = [5.85, 45.75, 10.6, 47.9];   // swisstopo serves imagery only for Switzerland: outside this box every tile is a 400
  async function makeViewer() {
    C.Ion.defaultAccessToken = '';
    const imagery = new C.UrlTemplateImageryProvider({
      url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
      maximumLevel: 20,   // level 20 = the native 10 cm pixels; 21+ does not exist (400)
      rectangle: C.Rectangle.fromDegrees(...CH), credit: '© swisstopo' });
    viewer = new C.Viewer('cesium', {
      baseLayer: new C.ImageryLayer(imagery, { rectangle: C.Rectangle.fromDegrees(...CH) }),
      baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false, animation: false,
      timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, requestRenderMode: false,
      msaaSamples: 4, shadows: false,
      terrain: new C.Terrain(C.CesiumTerrainProvider.fromUrl('https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/', { requestVertexNormals: true })),
    });
    const sc = viewer.scene, g = sc.globe;
    g.baseColor = C.Color.fromCssColorString('#7d8f6b');   // outside Switzerland (no imagery): hazy green instead of blue
    g.depthTestAgainstTerrain = true; g.tileCacheSize = (navigator.deviceMemory || 8) >= 8 ? 320 : 200; g.preloadSiblings = !Q.has('nops'); g.preloadAncestors = true;   // tileCacheSize: teardown 3d-r1 (1200 blew past 1 GiB)
    g.enableLighting = false; g.showGroundAtmosphere = true;
    sc.fog.enabled = true; sc.fog.density = 0.00016; sc.fog.minimumBrightness = 0.35; sc.skyAtmosphere.show = true;
    sc.highDynamicRange = false;
    viewer.clock.currentTime = C.JulianDate.fromIso8601('2026-06-15T10:30:00Z');   // pleasant midday sun, like the aerial photos
    viewer.clock.shouldAnimate = false;
    // more parallel tile downloads: the default 6 per server starves the road ahead when driving
    if (!Q.has('nors')) C.RequestScheduler.maximumRequestsPerServer = 18; if (!Q.has('nors')) C.RequestScheduler.requestsByServer['wmts.geo.admin.ch:443'] = 18; C.RequestScheduler.requestsByServer['3d.geo.admin.ch:443'] = 18;
    const add = async (url, opts = {}) => { try { const t = await C.Cesium3DTileset.fromUrl(url, { maximumScreenSpaceError: 8, dynamicScreenSpaceError: true, cacheBytes: (navigator.deviceMemory || 8) >= 8 ? 160e6 : 96e6, maximumCacheOverflowBytes: 64e6, ...opts }); sc.primitives.add(t); return t; } catch (e) { console.warn('tileset failed', url, e); } };
    const [bld, trees, tlm] = await Promise.all([
      add('https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json', { maximumScreenSpaceError: 3 }),
      add('https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/tileset.json', { maximumScreenSpaceError: 6 }),
      Q.get('tlm') === '0' ? null : add('https://3d.geo.admin.ch/ch.swisstopo.swisstlm3d.3d/v1/tileset.json', { maximumScreenSpaceError: 6 }),   // bridges, walls, masts…
    ]);
    SIM.buildings = bld; SIM.trees = trees; SIM.tlm = tlm;
    viewer.camera.frustum.fov = toRad(75); viewer.camera.frustum.near = 0.25;
    // sharp on hi-dpi screens, but never more than 1.5x the css pixels
    viewer.useBrowserRecommendedResolution = false; viewer.resolutionScale = Math.min(devicePixelRatio || 1, 1.5) / (devicePixelRatio || 1);
    sc.screenSpaceCameraController.enableInputs = false;   // drive mode: the camera is ours (F = fly)
    // sun shadows from buildings and trees (cheap settings; the governor switches them off on slow GPUs)
    viewer.shadowMap.size = 2048; viewer.shadowMap.maximumDistance = 260; viewer.shadowMap.softShadows = true; viewer.shadowMap.darkness = 0.5;
    viewer.terrainShadows = C.ShadowMode.RECEIVE_ONLY;
    SIM.viewer = viewer;
    // startup-lag fix: the old 4 s freezes (facades ground texture) made the governor walk the stored quality down to "low" on every machine.
    // Forget that polluted value once; from then on a first visit starts conservative (medium) and steps up by itself once the frame rate is stable.
    if (!store.get('qfix1', false)) { store.set('qfix1', true); try { localStorage.removeItem('3d:q'); } catch {} }
    const q0 = store.get('q', null); autoUp = !Q.has('q') && q0 == null && (navigator.deviceMemory || 8) >= 8;
    setQuality(Q.has('q') ? +Q.get('q') : q0 != null ? q0 : 1);   // first visit: 1 (medium), then → 2 (high) when stable; G changes it by hand
  }
  // quality levels: 3 = everything, 2 = no shadows, 1 = no MSAA + coarser tiles, 0 = low resolution
  const QN = ['low', 'medium', 'high', 'full'];
  function setQuality(q) {
    q = Math.max(0, Math.min(3, q | 0)); S.quality = q; const sc = viewer.scene;
    viewer.shadows = q >= 3 && Q.get('shadows') !== '0';
    sc.msaaSamples = q >= 3 ? 4 : q === 2 ? 2 : 1; sc.postProcessStages.fxaa.enabled = q < 2;
    sc.globe.maximumScreenSpaceError = [3, 2.4, 1.8, 1.2][q];
    if (SIM.buildings) SIM.buildings.maximumScreenSpaceError = [16, 10, 6, 3][q];
    if (SIM.trees) SIM.trees.maximumScreenSpaceError = [32, 20, 12, 6][q]; if (SIM.tlm) SIM.tlm.maximumScreenSpaceError = [32, 20, 12, 6][q];
    const dpr = devicePixelRatio || 1; viewer.resolutionScale = (q === 0 ? 0.7 : q === 1 ? 0.85 : q === 2 ? Math.min(dpr, 1) : Math.min(dpr, 1.5)) / dpr;
  }
  // governor: if the frame rate stays low, step the quality down (never up by itself; G cycles by hand)
  let fps = 60, slowT = 0, fastT = 0, readyAt = 0, autoUp = false;
  function govern(dt) {
    fps += (1 / Math.max(dt, 1e-3) - fps) * Math.min(1, dt * 2); SIM._fps = Math.round(fps);
    if (S.loading || Q.has('q') || document.hidden || performance.now() - readyAt < 10000) { slowT = 0; fastT = 0; return; }
    slowT = fps < 24 ? slowT + dt : 0;   // perf run: react before it becomes a slideshow
    if (slowT > 4 && S.quality > 0) { slowT = 0; autoUp = false; setQuality(S.quality - 1); store.set('q', S.quality); console.info('3d: slow frames, quality →', QN[S.quality]); }
    // first visit: started at medium; one step up to high once the machine has shown 8 s of comfortable frames (never to "full": shadows stay a manual choice)
    fastT = autoUp && fps > 48 ? fastT + dt : 0;
    if (autoUp && fastT > 8) { autoUp = false; setQuality(2); store.set('q', 2); readyAt = performance.now(); console.info('3d: stable frames, quality → high'); }
  }
  // warm the browser cache with the sharpest aerial tiles along the road ahead, so they are there when Cesium asks
  const warmed = new Set(); let warmQ = [], warmBusy = 0, warmFrom = -1e9;
  function tileXY(lon, lat, z) { const n = 2 ** z; return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.asinh(Math.tan(toRad(lat))) / Math.PI) / 2 * n)]; }
  function warmAhead() {
    const r = S.r; if (!r || Q.has('nowarm') || S.loading || performance.now() - readyAt < 2500 || Math.abs(S.d - warmFrom) < 40) return;   // startup: never compete with the first view warmFrom = S.d; warmQ = [];
    for (const [z, reach, stepM] of [[20, 320, 12], [19, 700, 25], [18, 1200, 50]]) for (let s = 0; s <= reach; s += stepM) {
      const p = pointAt(r, S.d + s), [x, y] = tileXY(p[0], p[1], z);
      for (const [dx, dy] of z === 20 ? [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] : [[0, 0]]) { const k = `${z}/${x + dx}/${y + dy}`; if (!warmed.has(k)) { warmed.add(k); warmQ.push(k); } } }
    pumpWarm();
  }
  function pumpWarm() { while (warmBusy < 3 && warmQ.length) { const k = warmQ.shift(); warmBusy++;
    fetch(`https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/${k}.jpeg`, { mode: 'cors', priority: 'low' }).then(x => x.blob()).catch(() => {}).finally(() => { warmBusy--; pumpWarm(); }); } }

  // ---------------- terrain heights for the route (so the car sits on the road) ----------------
  // Startup-lag fix: terrain heights are static data, so they are PRECOMPUTED (heights.json, written by tools/gen-heights.mjs from the same
  // swisstopo terrain) instead of asked from the terrain server on every page load (that was ~1100 tile requests at start-up):
  //   heights.json = { routes: { id: { n, sig, h: [m per vertex, bridge decks already applied], bridge: [[d0, d1], …] } }, pts: { "lon,lat (1e-6°)": m } }
  // SIM.sampleHeights(cartographics) is the drop-in for Cesium.sampleTerrainMostDetailed used by every module: cache first (file + this
  // browser's localStorage), and only the misses go to the terrain server, in small batches.
  const HC = new Map(), GEN = Q.has('genheights'); let HJ = { routes: {}, pts: {} }, hcNew = {}, hcNewN = 0, hcT = 0;
  const hkey = c => Math.round(toDeg(c.longitude) * 1e6) + ',' + Math.round(toDeg(c.latitude) * 1e6);
  const lineSig = r => { let s = 0; for (const p of r._line0 || r.line) s = (s * 31 + Math.round(p[0] * 1e6) + Math.round(p[1] * 1e6) * 7) % 2147483647; return s; };
  // road facts (road-facts.json, tools/road-facts.mjs): where each route runs on a one-way carriageway (half of a divided road, ramp, slip lane)
  // and where it has two or more lanes in its own direction. Modules ask SIM.oneWayAt(d) / SIM.oneWayZones(r) / SIM.lanesAt(d).
  let RF = null; const rfOf = r => (RF && r && RF.routes && RF.routes[r.id]) || null;
  async function loadRoadFacts() { try { const x = await fetch('road-facts.json', { cache: 'no-cache' }); if (x.ok) RF = await x.json(); } catch (e) { console.warn('road-facts.json missing', e); } }
  async function loadHeightFile() {
    if (GEN) return;
    try { const j = await (await fetch('heights.json')).json(); if (j && j.routes) HJ = j; for (const k in HJ.pts || {}) HC.set(k, HJ.pts[k]); } catch (e) { console.info('3d: no heights.json (heights are sampled live; run tools/gen-heights.mjs)'); }
    hcNew = store.get('hc', {}) || {}; for (const k in hcNew) { HC.set(k, hcNew[k]); hcNewN++; }
  }
  async function sampleHeights(pos, persist = true) {
    const miss = [];
    for (const c of pos) { const k = hkey(c), h = HC.get(k); if (h !== undefined) c.height = h; else miss.push([c, k]); }
    SIM.heightStats.hit += pos.length - miss.length; SIM.heightStats.miss += miss.length;
    for (let i = 0; i < miss.length; i += 150) {   // misses: small batches, so neither the network nor the main thread gets a burst
      const part = miss.slice(i, i + 150); await C.sampleTerrainMostDetailed(viewer.terrainProvider, part.map(x => x[0]));
      for (const [c, k] of part) if (c.height != null && isFinite(c.height)) { const h = Math.round(c.height * 100) / 100; if (persist) { HC.set(k, h); if (hcNewN < 4000) { hcNew[k] = h; hcNewN++; } } }
      if (persist && !GEN) { clearTimeout(hcT); hcT = setTimeout(() => store.set('hc', hcNew), 3000); }
    }
    return pos;
  }
  async function loadHeights(r) {
    if (r._h) return;
    const pre = HJ.routes[r.id];
    if (pre && pre.n === (r._line0 || r.line).length && pre.sig === lineSig(r)) { r._bridge = (pre.bridge || []).map(b => b.slice());
      if (!r._line0) { r._h = pre.h.slice(); return; }
      // centre shift: heights.json is per ORIGINAL vertex; the moved line has more vertices, each at a known d → interpolate along d (a few metres beside the sampled spot: groundAt prefers the loaded terrain tile anyway)
      const c0 = r._cum0, h0 = pre.h; let k = 0; r._h = r._cum.map(d => { while (k < c0.length - 2 && c0[k + 1] <= d) k++; const t = Math.max(0, Math.min(1, (d - c0[k]) / ((c0[k + 1] - c0[k]) || 1))); return h0[k] + (h0[k + 1] - h0[k]) * t; }); return; }
    const pos = r.line.map(p => C.Cartographic.fromDegrees(p[0], p[1]));
    try { const res = await C.sampleTerrainMostDetailed(viewer.terrainProvider, pos); r._h = res.map(c => c.height || 0); }
    catch (e) { console.warn('height sampling failed', e); r._h = pos.map(() => 450); }
    try { await bridgeHeights(r); } catch (e) { console.warn('bridges', e); }
  }
  // bridges: the terrain model is bare earth, so on a bridge the route would dive to the valley floor.
  // For every OSM road bridge the route drives along, replace the heights on the span with a straight line
  // between the two abutments (sampled 12 m beyond each end). r._bridge = [[d0, d1], ...] spans.
  let BRIDGES = null;
  async function bridgeHeights(r) {
    if (BRIDGES === null) { try { BRIDGES = await (await fetch('bridges.json')).json(); } catch { BRIDGES = []; } }
    r._bridge = [];
    const L = r.line, cum = r._cum, n = L.length;
    // densify: does vertex i lie on a bridge, travelling along it?
    const on = new Uint8Array(n);
    for (const b of BRIDGES) {
      const P = b.pts; let minLon = 1e9, maxLon = -1e9, minLat = 1e9, maxLat = -1e9;
      for (const q of P) { minLon = Math.min(minLon, q[0]); maxLon = Math.max(maxLon, q[0]); minLat = Math.min(minLat, q[1]); maxLat = Math.max(maxLat, q[1]); }
      for (let i = 0; i < n; i++) {
        const p = L[i]; if (p[0] < minLon - 2e-4 || p[0] > maxLon + 2e-4 || p[1] < minLat - 2e-4 || p[1] > maxLat + 2e-4) continue;
        let best = 1e9, bh = 0;
        for (let k = 1; k < P.length; k++) { const m = [(P[k - 1][0] + P[k][0]) / 2, (P[k - 1][1] + P[k][1]) / 2];
          const dd = Math.min(dist(P[k - 1], p), dist(P[k], p), dist(m, p)); if (dd < best) { best = dd; bh = bearing(P[k - 1], P[k]); } }
        if (best > 9) continue;
        const h = headingAt(r, cum[i]), dh = Math.abs(((h - bh) % 180 + 270) % 180 - 90);
        if (dh < 25) on[i] = 1;
      }
    }
    for (let i = 0; i < n; i++) {
      if (!on[i]) continue; let j = i; while (j + 1 < n && (on[j + 1] || cum[j + 1] - cum[j] < 0.5)) j++;
      const d0 = Math.max(0, cum[i] - 12), d1 = Math.min(r._len, cum[j] + 12);
      r._bridge.push([d0, d1]); i = j;
    }
    if (!r._bridge.length) return;
    // abutment heights from the terrain just outside the span, then a straight deck between them
    for (const [d0, d1] of r._bridge) {
      const a = pointAt(r, d0), b = pointAt(r, d1);
      const [ca, cb] = await C.sampleTerrainMostDetailed(viewer.terrainProvider, [C.Cartographic.fromDegrees(a[0], a[1]), C.Cartographic.fromDegrees(b[0], b[1])]);
      const ha = ca.height || 0, hb = cb.height || 0;
      for (let i = 0; i < n; i++) if (cum[i] >= d0 && cum[i] <= d1) { const t = (cum[i] - d0) / ((d1 - d0) || 1); const deck = ha + (hb - ha) * t; if (deck > r._h[i]) r._h[i] = deck; }
    }
    console.info('bridges on route', r.id, r._bridge.map(([a, b]) => Math.round(a) + '–' + Math.round(b)).join(', '));
  }
  const onBridge = (r, d) => !!(r && r._bridge && r._bridge.some(([a, b]) => d >= a && d <= b));

  // ---------------- HUD ----------------
  const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th' };
  const ARROW = { left: '⬅', right: '➡', 'slight left': '↖', 'slight right': '↗', 'sharp left': '↰', 'sharp right': '↱', straight: '⬆' };
  function road(s) { if (s.name) return s.name; const ref = s.ref ? s.ref.split(';')[0].trim() : ''; return /^\d+$/.test(ref) ? 'route ' + ref : ref; }
  function describe(s, r) {
    const k = r.turns.indexOf(s), ahead = r.turns.slice(k + 1).find(t => road(t) && t.d - s.d < 3000);
    const target = road(s) || (s.dest ? s.dest.split(',')[0] : '') || (ahead ? road(ahead) : ''); const onto = target ? ` → ${target}` : '';
    let ic = ARROW[s.mod] || '⬆', txt;
    if (/roundabout|rotary/.test(s.type)) { ic = '🔄'; txt = s.exit ? `Roundabout: ${ORD[s.exit] || s.exit + 'th'} exit${onto}` : s.mod === 'straight' ? `Roundabout: straight across${onto}` : /left/.test(s.mod) ? `Roundabout: exit left${onto}` : `Roundabout: 1st exit (right)${onto}`; }
    else if (s.stop) { ic = '🛑'; txt = `STOP, then turn ${s.mod.replace('slight ', '')}${onto}`; }
    else if (s.type === 'merge') txt = 'Merge onto the A1';
    else if (s.type === 'on ramp') { ic = '↗'; txt = 'Take the A1 ramp'; }
    else if (s.type === 'off ramp') { ic = '↗'; txt = `Exit${s.dest ? ' ' + s.dest.split(',')[0] : ''}`; }
    else if (s.type === 'arrive') { ic = '🏁'; txt = s.endTxt /* draw: a drawn scenario ends where the line ends */ || 'Back at the TCS: park'; }
    else if (s.type === 'end of road') txt = `End of road: turn ${s.mod}${onto}`;
    else txt = s.mod === 'straight' ? `Straight on${onto}` : `Turn ${s.mod.replace('slight ', 'slightly ')}${onto}`;
    return { ic, txt };
  }
  const fmtD = m => m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
  function baseLimitAt(r, d) { let v = null; for (const x of r.speed || []) if (x.d <= d + 5) v = x.v; return v; }
  let limitFn = null;   // roadworks: temporary limit override (SIM.limitOverride); fn(d, route, baseLimit) -> km/h or null
  function limitAt(r, d) { const v = baseLimitAt(r, d); if (limitFn) { try { const o = limitFn(d, r, v); if (o != null) return o; } catch (e) { console.error(e); } } return v; }

  // coach (advice.js keyed by position + heading)
  const ADV = window.ADVICE && window.ADVICE.pts && window.ADVICE.pts.length ? window.ADVICE : null, advGrid = new Map();
  if (ADV) for (const q of ADV.pts) { const k = `${Math.round(q[0] * 1500)}:${Math.round(q[1] * 1000)}`; if (!advGrid.has(k)) advGrid.set(k, []); advGrid.get(k).push(q); }
  function adviceAt(p, h) { if (!ADV) return null; const a = Math.round(p[1] * 1500), b = Math.round(p[0] * 1000); let best = null, bd = 35;
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const q of advGrid.get(`${a + x}:${b + y}`) || []) {
      const dh = Math.abs(((q[2] - h) % 360 + 540) % 360 - 180); if (dh > 45) continue; const dd = dist(p, [q[1], q[0]]) + dh / 6; if (dd < bd) { bd = dd; best = q; } }
    return best ? ADV.ranges[best[3]] : null; }
  const AOI_IC = { crossing: '🚶', school: '🏫', bus: '🚌', junction: '⚠️', priority_right: '⚠️', stop: '🛑', give_way: '🔻', roundabout: '🔄', cyclists: '🚲', parked: '🅿️', narrow: '↔', bend: '↪', sign: '🪧', motorway: '🛣', other: '•' };

  let adviceHook = null;   // narrow: SIM.setAdviceHook
  let hudAcc = 1;   // perf run: the HUD is refreshed 10× per second, not every frame (forced layout each write)
  function hud() {
    const r = S.r, d = S.d;
    const kmh = Math.round(S.v * 3.6), lim = limitAt(r, d);
    $('#spd').firstChild.textContent = kmh; $('#spd').classList.toggle('over', lim && kmh > lim + 2);
    $('#lim').style.display = lim ? '' : 'none'; $('#lim').textContent = lim || '';
    const n = r.turns.findIndex(t => t.d > d + 2);
    if (n < 0) { $('#mIc').textContent = '🏁'; $('#mDist').textContent = ''; $('#mTxt').textContent = r.scn ? 'Scenario done · Home = again · X = draw another' /* draw: */ : 'Route done · press 1–7 for another'; $('#top').className = 'hud'; }
    else { const st = r.turns[n], de = describe(st, r), m = st.d - d; $('#mIc').textContent = de.ic; $('#mDist').textContent = fmtD(m); $('#mTxt').textContent = de.txt;
      $('#top').className = 'hud' + (m < 40 ? ' now' : m < 150 ? ' soon' : ''); }
    let a = adviceAt(pointAt(r, d), headingAt(r, d)); const c = $('#coach'); if (adviceHook) try { a = adviceHook(a, r, d); } catch (e) { console.error(e); }   // narrow: recommended speed on a narrow road
    if (!a) c.style.display = 'none'; else { c.style.display = 'flex'; c.className = 'hud ' + (a.quiet ? 'quiet ' : '') + 's' + a.sev;
      $('#cKeep').textContent = a.keep; $('#cDo').textContent = a.do; $('#cLook').textContent = a.look ? '👀 ' + a.look : '';
      $('#cAoi').textContent = (a.aoi || []).map(x => `${AOI_IC[x.kind] || '•'} ${x.text}`).join('   '); }
    SIM.advice = a;
    const lk = $('#look'); lk.className = S.look < -10 ? 'l' : S.look > 10 ? 'r' : '';
  }
  let enterEl = null; function enterHint(on) { if (!enterEl) { if (!on) return; enterEl = document.createElement('div'); enterEl.textContent = 'Press Enter to continue';
      enterEl.style.cssText = 'position:fixed;left:50%;top:56%;transform:translate(-50%,-50%);z-index:60;pointer-events:none;background:none;border:0;color:#fff;font:800 34px system-ui,sans-serif;letter-spacing:.3px;white-space:nowrap;text-shadow:0 2px 6px #000,0 0 18px #000,0 0 2px #000'; document.body.appendChild(enterEl); }
    enterEl.style.display = on ? 'block' : 'none'; }
  let toastT; function toast(t, cls = '', ms = 2800) { const e = $('#toast'); e.textContent = t; e.className = 'hud ' + cls; e.style.display = 'block'; clearTimeout(toastT); if (ms) toastT = setTimeout(() => e.style.display = 'none', ms); }

  // ---------------- driving ----------------
  function keepTarget() {   // autopilot speed (m/s): lower bound of the coach's keep, else the limit
    const a = SIM.advice, lim = limitAt(S.r, S.d) || 50;
    if (a) { const nums = String(a.keep).match(/\d+/g); if (nums) { const v = Math.min(...nums.map(Number)); return (v === 0 ? 0 : Math.max(10, Math.min(v + 3, lim))) / 3.6; } }
    return lim / 3.6;
  }
  let sHoldR = 0, autoHold = 0, warnT = 0, accel = 0, stopDone = -1e9, goUntil = -1e9, stopRi = -1;
  // where the autopilot must stop: hard = always (STOP), soft = only when the coach says "0" (give way / end of road)
  function stopPoints(r) { if (r._stops) return r._stops; const a = [];
    for (const t of r.turns) { if (t.stop) a.push({ d: t.d, hard: true }); else if (t.type === 'end of road') a.push({ d: t.d, hard: false }); }
    for (const l of r.labels || []) { if (l.kind === 'stop') a.push({ d: l.d, hard: true }); else if (l.kind === 'give_way') a.push({ d: l.d, hard: false }); }
    return r._stops = a.sort((x, y) => x.d - y.d); }
  function bendWarn(on, txt) { const e = $('#bend'); if (!e) return; if (on) { e.textContent = txt; e.style.display = 'block'; warnT = 1.6; } else if (warnT <= 0) e.style.display = 'none'; }
  function step(dt) {
    if (S.paused || S.loading || S.mode !== 'drive' || poseFn) { accel = 0; bendWarn(false); return; }
    const k = S.keys, r = S.r, v0 = S.v, cap = bendCap(r, S.d);
    warnT -= dt;
    if (S.auto) {
      // "keep 0" advice = stop ONCE at the line (next STOP / give-way point), wait, then crawl on; never inch through a long 0-zone
      if (S.d < stopDone - 5 || stopRi !== S.ri) { stopDone = -1e9; goUntil = -1e9; stopRi = S.ri; autoHold = 0; }
      const wx = WX(), bk = wx.brakeK;   // weather: the autopilot drives slower in rain / fog and brakes earlier on the wet road
      let tgt = keepTarget(); const zero = tgt === 0; if (zero) tgt = 3.6; else if (wx.autoK < 1) tgt = Math.max(Math.min(tgt, 10 / 3.6), tgt * wx.autoK);
      const sp = stopPoints(r).find(x => x.d > S.d - 1.5 && x.d > stopDone + 15 && (x.hard || zero));
      if (S.d < goUntil) tgt = Math.max(tgt, 3.3);
      else if (sp && sp.d - S.d < 45 / bk) { const gap = sp.d - 2 - S.d; tgt = gap <= 0.4 ? 0 : Math.min(tgt, Math.sqrt(2 * 1.8 * bk * gap) + 0.4); }
      tgt = Math.min(tgt, cap);
      if (autoHold > 0) { autoHold -= dt; tgt = 0; if (autoHold <= 0 && sp) { stopDone = sp.d; goUntil = S.d + 40; S.v = Math.max(S.v, 1.5); } }
      else if (tgt === 0 && S.v < 0.3) autoHold = 2.5;
      if (SIM.autoCap) try { tgt = Math.min(tgt, SIM.autoCap()); } catch (e) { console.error(e); }   // lights: the autopilot stops at a red / amber traffic light (lights.js)
      const a = tgt > S.v ? 2.3 * (1 - S.v / 60) : -Math.min(4 * bk, 1.2 + (S.v - tgt) * 0.9); S.v = Math.max(0, S.v + a * dt); if ((a > 0 && S.v > tgt) || (a < 0 && S.v < tgt)) S.v = tgt;
      bendWarn(false);
    } else {
      // petrol-car feel: 0–50 km/h in about 6 s, engine braking when coasting, firm foot brake
      const bMax = WX().brake;   // weather: foot brake 6.5 m/s² dry, 5.0 wet, 4.5 in heavy rain
      sHoldR = k.s ? sHoldR + dt : 0; const kb = Math.min(1, 0.35 + 0.65 * sHoldR / 1.2);   // keyboard brake builds up: tap = gentle, hold = full
      if (k.s) S.v -= (S.v < 3 ? Math.min(4.5, bMax) : bMax) * kb * dt; else if (k.w) S.v += Math.max(0, 2.75 * (1 - S.v / 46)) * dt; else S.v -= (0.35 + 0.0007 * S.v * S.v) * dt;
      S.v = Math.max(0, Math.min(S.v, 38));
      // too fast for a bend ahead: the car slows itself (as an instructor's foot would) and says why
      if (S.v > cap + 0.4) { S.v = Math.max(cap, S.v - 5 * dt); bendWarn(true, `Too fast for the bend ahead: slowing to ${Math.max(15, Math.round(capBend * 3.6 / 5) * 5)} km/h`); }
      else bendWarn(false);
    }
    S.d = Math.min(r._len, S.d + S.v * dt);
    if (S.d >= r._len - 1) { S.v = 0; S.auto = false; }
    accel += ((S.v - v0) / Math.max(dt, 1e-3) - accel) * Math.min(1, dt * 4);
  }
  // camera: driver's eye in the right lane, heading/pitch/roll/height low-pass filtered so nothing jitters
  const cam = { d: -1e9, ri: -1, h: 0, pitch: 0, roll: 0, g: null, lane: 1.6, look: 0, lookP: 0 };
  let poseFn = null, lastPose = null; const afterFns = [];
  // project lon/lat onto the route near the previous d: [d, metres off the line]
  function projectNear(r, lon, lat, d0) { let bd = Infinity, best = d0; const q = [lon, lat];
    for (let x = Math.max(0, d0 - 60); x <= Math.min(r._len, d0 + 140); x += 4) { const dd = dist(pointAt(r, x), q); if (dd < bd) { bd = dd; best = x; } }
    for (let x = Math.max(0, best - 4); x <= Math.min(r._len, best + 4); x += 0.5) { const dd = dist(pointAt(r, x), q); if (dd < bd) { bd = dd; best = x; } }
    return [best, bd]; }
  function setCam(lon, lat, height, heading, pitch, roll, carHeading) {
    const position = C.Cartesian3.fromDegrees(lon, lat, height);
    viewer.camera.setView({ destination: position, orientation: { heading: toRad(heading), pitch: toRad(pitch), roll: toRad(roll) } });
    lastPose = { position, lon, lat, height, heading: (heading % 360 + 360) % 360, pitch, roll, carHeading: (carHeading % 360 + 360) % 360, look: cam.look, pitchLook: cam.lookP };
    const bn = $('#bonnet'); if (bn) { bn.style.transform = `translateX(${(-cam.look * 1.6).toFixed(1)}%) translateY(${(cam.lookP * 0.9 + Math.abs(cam.look) * 0.25).toFixed(1)}%)`; bn.style.opacity = Math.max(0, 1 - Math.abs(cam.look) / 75); }
  }
  function easeLook(dt, snap) { const f = snap ? 1 : 1 - Math.exp(-dt / 0.07); cam.look += (S.look - cam.look) * f; cam.lookP += ((S.pitchLook || 0) - cam.lookP) * f; }
  // camera from an external pose provider (free driving): see SIM.setPoseProvider
  function placeFromPose(dt) {
    let p = null; try { p = poseFn(dt); } catch (e) { console.error(e); } if (!p || !isFinite(p.lon) || !isFinite(p.lat)) return false;
    const r = S.r; if (isFinite(p.v)) S.v = Math.max(0, p.v);
    if (r) { const [d, off] = isFinite(p.d) && isFinite(p.off) ? [p.d, p.off] /* freedrive: the provider may supply its own route projection */ : projectNear(r, p.lon, p.lat, S.d); if (off <= 40) { S.d = d; S.offRoute = false; } else S.offRoute = true; }
    let h = p.height; if (h == null || !isFinite(h)) { const gT = SIM.groundAt(p.lon, p.lat, S.offRoute ? null : r, S.offRoute ? null : S.d);
      const snap = cam.g == null; cam.g = snap ? gT : cam.g + (gT - cam.g) * (1 - Math.exp(-dt / 0.18)); h = cam.g + S.eye; }
    easeLook(dt, false); cam.h = ((p.heading || 0) % 360 + 360) % 360; cam.d = S.d; cam.ri = S.ri;
    const away = Math.min(1, Math.abs(cam.look) / 60);
    setCam(p.lon, p.lat, h, cam.h + cam.look, (p.pitch == null ? -3.2 : p.pitch) * (1 - away * 0.5) + cam.lookP, (p.roll || 0) * (1 - away), cam.h);
    return true;
  }
  function placeCamera(dt) {
    if (S.mode !== 'drive' || !S.r) { if (viewer) { const c = viewer.camera, g = c.positionCartographic; lastPose = { position: c.positionWC.clone(), lon: toDeg(g.longitude), lat: toDeg(g.latitude), height: g.height, heading: toDeg(c.heading), pitch: toDeg(c.pitch), roll: toDeg(c.roll), carHeading: toDeg(c.heading), look: 0, pitchLook: 0 }; } return; }
    if (poseFn && placeFromPose(dt)) return;
    const r = S.r, d = S.d, snap = cam.ri !== S.ri || Math.abs(d - cam.d) > 12 || cam.g == null;
    const lp = (tc) => snap ? 1 : 1 - Math.exp(-dt / tc);
    const hT = camHeadingAt(r, d); cam.h = (cam.h + angDiff(hT, cam.h) * lp(0.12) + 360) % 360;
    cam.lane += (laneAt(r, d) - cam.lane) * lp(0.5);
    const p = pointAt(r, d), e = toRad(hT + 90), cl = Math.cos(toRad(p[1]));
    const side = cam.lane + (S.lateral || 0);   // bikes: lane position + the learner's sideways offset (overtaking a cyclist)
    const lon = p[0] + Math.sin(e) * side / (111320 * cl), lat = p[1] + Math.cos(e) * side / 110540;
    const gT = SIM.groundAt(lon, lat, r, d); cam.g += snap ? gT - (cam.g || 0) : (gT - cam.g) * lp(0.18);
    // pitch follows the slope of the road over the next metres; a little nose-dive/squat with braking/accelerating
    const pa = pointAt(r, d + 14), ga = SIM.groundAt(pa[0], pa[1], r, Math.min(r._len, d + 14));
    const slope = Math.max(-0.2, Math.min(0.2, (ga - gT) / 14));
    const pT = -3.2 + toDeg(Math.atan(slope)) * 0.85 - Math.max(-1.2, Math.min(1.2, accel * 0.22));
    cam.pitch += (pT - cam.pitch) * lp(0.45);
    // slight body roll: the car leans out of the bend
    const rT = Math.max(-2, Math.min(2, -curvAt(r, d) * S.v * S.v * 0.45));
    cam.roll += (rT - cam.roll) * lp(0.4);
    easeLook(dt, snap);
    cam.d = d; cam.ri = S.ri;
    const away = Math.min(1, Math.abs(cam.look) / 60);   // looking sideways: level the view
    setCam(lon, lat, cam.g + S.eye, cam.h + cam.look + (S.latYaw || 0) + (S.calmYaw || 0) /* bikes: the nose points a little into the sideways move; calming: and into the swerve round a narrowing */, cam.pitch * (1 - away * 0.5) + cam.lookP, cam.roll * (1 - away), cam.h + (S.latYaw || 0) + (S.calmYaw || 0));
  }
  // mouse look: click the view = pointer lock, the mouse then turns the driver's head (Esc releases); dragging works too (touch / no lock)
  let drag = null, mouseLook = false, mouseT = 0, hinted = false;
  const clampLook = () => { const lm = S.lookMax || 150 /* parking: parking.js lets the head turn to ±175° while manoeuvring */; S.look = Math.max(-lm, Math.min(lm, S.look)); S.pitchLook = Math.max(-35, Math.min(20, S.pitchLook || 0)); mouseLook = true; mouseT = performance.now(); };
  function lookHint(t, ms = 6000) { const e = $('#lookHint'); if (!e) return; e.textContent = t; e.style.display = 'block'; clearTimeout(lookHint.t); lookHint.t = setTimeout(() => e.style.display = 'none', ms); }
  function initMouseLook() {
    const cv = viewer.canvas; cv.style.touchAction = 'none';
    const locked = () => document.pointerLockElement === cv;
    cv.addEventListener('pointerdown', e => { if (S.mode !== 'drive' || e.button > 0 || locked()) return; drag = { x: e.clientX, y: e.clientY, look: S.look, p: S.pitchLook || 0, moved: 0, touch: e.pointerType !== 'mouse' }; try { cv.setPointerCapture(e.pointerId); } catch {} });
    cv.addEventListener('pointermove', e => { if (!drag || S.mode !== 'drive' || locked()) return; const k = 2.4 * toDeg(viewer.camera.frustum.fov) / cv.clientWidth;
      drag.moved = Math.max(drag.moved, Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y)); if (drag.moved < 4) return;
      S.look = drag.look - (e.clientX - drag.x) * k; S.pitchLook = drag.p + (e.clientY - drag.y) * k; clampLook(); });
    const up = () => { const d = drag; drag = null; if (d && d.moved < 4 && !d.touch && S.mode === 'drive' && !locked() && cv.requestPointerLock) { try { const pr = cv.requestPointerLock(); if (pr && pr.catch) pr.catch(() => {}); } catch {} } };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', () => { drag = null; });
    document.addEventListener('mousemove', e => { if (!locked() || S.mode !== 'drive' || Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300) return; S.look += (e.movementX || 0) * 0.15; S.pitchLook = (S.pitchLook || 0) - (e.movementY || 0) * 0.15; clampLook(); });
    document.addEventListener('pointerlockchange', () => { document.body.classList.toggle('locked', locked()); if (locked()) lookHint('Mouse turns your head · R = straight ahead · Esc to release', 3500); });
  }
  function showLookHint() { if (hinted) return; hinted = true; lookHint('Click to look with the mouse · Esc to release'); }
  function recentre(dt) {   // after a mouse look: ease back to straight ahead, but only while accelerating (W) with the mouse still for 2 s
    if (!mouseLook || drag || !S.keys.w || performance.now() - mouseT < 2000) return;
    const f = Math.exp(-dt / 1.1); S.look *= f; S.pitchLook *= f;
    if (Math.abs(S.look) < 0.5 && Math.abs(S.pitchLook) < 0.5) { S.look = 0; S.pitchLook = 0; mouseLook = false; }
  }

  // ---------------- minimap + pop-out map window (same BroadcastChannel protocol as ../index.html) ----------------
  let mini = null, miniLine = null, miniMe = null, miniWide = false, bcT = 0, detached = false;
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel('cossonay-trainer') : null;
  function initMini() {
    const L = window.L, el = $('#mini'); if (!L || !el) { if (el) el.style.display = 'none'; return; }
    try {
      mini = L.map(el, { zoomControl: false, attributionControl: false, dragging: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, zoomSnap: 0.25 }).setView([46.62, 6.506], 16);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(mini);
      miniMe = L.marker([46.62, 6.506], { interactive: false, icon: L.divIcon({ className: 'miniMe', html: '<div></div>', iconSize: [22, 22] }), zIndexOffset: 1000 }).addTo(mini);
      el.addEventListener('click', () => { if (window.SCNDRAW && SCNDRAW.busy) return;   // draw: the big map is the drawing board
        miniWide = !miniWide; if (miniWide && miniLine) mini.fitBounds(miniLine.getBounds(), { padding: [8, 8], animate: false }); else mini.setZoom(16, { animate: false }); updateMini(true); });
      el.title = 'Click: whole route / follow the car';
    } catch (e) { console.warn('minimap failed', e); mini = null; el.style.display = 'none'; }
  }
  function miniRoute() { if (!mini) return; const L = window.L; if (miniLine) mini.removeLayer(miniLine);
    miniLine = L.polyline(S.r.line.map(c => [c[1], c[0]]), { color: '#2f6be0', weight: 4, opacity: .85, interactive: false }).addTo(mini); miniWide = false; mini.setZoom(16, { animate: false }); }
  function updateMini() { if (!mini || !S.r) return; const p = pointAt(S.r, S.d); miniMe.setLatLng([p[1], p[0]]);
    const a = miniMe.getElement() && miniMe.getElement().firstChild; if (a) a.style.transform = `rotate(${(cam.h + S.look).toFixed(0)}deg)`;
    if (!miniWide && !(window.SCNDRAW && SCNDRAW.busy) /* draw: */) mini.setView([p[1], p[0]], mini.getZoom(), { animate: false }); }
  function sendRoute() { if (!ch || !detached || !S.r) return; const r = S.r;
    ch.postMessage({ type: 'route', id: r.id, name: r.name, line: r.line.map(c => [c[1], c[0]]),
      turns: r.turns.map((t, k) => ({ n: k + 1, lat: t.loc[1], lng: t.loc[0], text: describe(t, r).txt })),
      hazards: (r.labels || []).filter(l => l.sev >= 3).map(l => { const p = pointAt(r, l.d); return { lat: p[1], lng: p[0], ic: AOI_IC[l.kind] || '⚠️', text: l.text }; }) }); }
  function sendPos() { if (!ch || !detached || !S.r) return; const r = S.r, p = pointAt(r, S.d), lim = limitAt(r, S.d);
    ch.postMessage({ type: 'pos', route: r.id, lat: p[1], lng: p[0], h: ((cam.h + S.look) % 360 + 360) % 360, doneIdx: idxAt(r, S.d)[0],
      next: r.turns.findIndex(x => x.d > S.d + 2), ic: $('#mIc').textContent, dist: $('#mDist').textContent, txt: $('#mTxt').textContent, speed: lim ? String(lim) : '' }); }
  const pulse = {};
  if (ch) ch.onmessage = ({ data: m }) => { try {
    if (!m || !S.r) return;
    if (m.type === 'hello') { detached = true; sendRoute(); sendPos(); }
    else if (m.type === 'dock') detached = false;
    else if (m.type === 'jumpTurn') { const t = S.r.turns[m.n]; if (t) { S.d = Math.max(0, t.d - approachOf(t)); S.v = Math.min(S.v, 8); } }
    else if (m.type === 'jumpTo') { const r = S.r; let b = 0, bd = Infinity; for (let j = 0; j < r.line.length; j++) { const dd = dist(r.line[j], [m.lng, m.lat]); if (dd < bd) { bd = dd; b = j; } } S.d = r._cum[b]; S.v = Math.min(S.v, 8); }
    else if (m.type === 'key' && typeof m.key === 'string') { const ev = { key: m.key, preventDefault() {} }; onKey(ev, true);
      const k = m.key.toLowerCase(); if (k === 'w' || k === 's' || k === 'arrowup' || k === 'arrowdown' || k === 'a' || k === 'd' || k === 'arrowleft' || k === 'arrowright' /* bikes: A / D are held keys now */) { clearTimeout(pulse[k]); pulse[k] = setTimeout(() => onKey(ev, false), 600); } }   // key-repeat from the map window keeps it held
  } catch (e) { console.error(e); } };
  function slowTick(dt) { bcT -= dt; if (bcT > 0) return; bcT = 0.2; updateMini(); sendPos(); warmAhead(); }

  // ---------------- routes ----------------
  // ---------------- staged loading: hand over only when the view is there AND the main thread is calm ----------------
  const FAST = Q.has('fast'); let booted = false /* modules + route are set up */, handed = false /* the loading screen is gone */, loadTok = 0;
  const frameLog = [];   // real time between rendered frames (ms), newest last
  // resolves when: at least `min` ms passed, the terrain / imagery (and the 3D tilesets) of the current view are loaded, `extra()` is true and the
  // last `calmN` frames were all short (< 50 ms, or < 1.6× this machine's median frame) — or after `cap` ms, whatever happens.
  function waitView({ min = 300, cap = 8000, calmN = 12, extra = null, onTick = null } = {}) {
    const t0 = performance.now(), n0 = frameLog.length, g = viewer.scene.globe; let left = 0; const off = g.tileLoadProgressEvent.addEventListener(n => { left = n; });
    const setsDone = () => [SIM.buildings, SIM.trees, SIM.tlm].every(t => !t || t.tilesLoaded !== false);
    const calm = () => { if (!calmN) return true; const got = frameLog.length - n0; if (got < calmN) return false;
      const med = frameLog.slice(-40).sort((a, b) => a - b), lim = Math.max(50, 1.6 * med[med.length >> 1]); return frameLog.slice(-calmN).every(x => x < lim); };
    return new Promise(res => { const iv = setInterval(() => { const t = performance.now() - t0; if (onTick) try { onTick(left, t); } catch {}
      if (t > cap || (t >= min && g.tilesLoaded && setsDone() && (!extra || extra()) && calm())) { clearInterval(iv); off(); res(t > cap ? 'cap' : 'ok'); } }, 100); });
  }
  // translucent "one moment" veil over the running scene (route switch, long jump): the car is held (S.loading) until the new view is there
  function veil(on, msg) { const l = $('#load'); if (!l) return; if (on) { l.classList.add('veil'); if ($('#loadMsg')) $('#loadMsg').textContent = msg || ''; l.style.display = ''; } else l.style.display = 'none'; }
  async function settle(tok, opts) { await waitView(opts); if (tok !== loadTok) return; S.loading = false; readyAt = performance.now(); veil(false); }
  async function selectRoute(k, d) {
    if (!handed) return applyRoute(k, d);
    const tok = ++loadTok; S.loading = true; S.v = 0; veil(true, `Route ${k + 1}: loading the road and the view…`);
    try { await applyRoute(k, d); } catch (e) { console.error(e); }
    if (tok === loadTok) await settle(tok, { min: 400, cap: FAST ? 100 : 9000, calmN: FAST ? 0 : 10 });
  }
  function jumped() {   // the car was moved far along the route (N / B / Home, the map window, a scenario): same short veil instead of a half-loaded view
    if (FAST || !handed || S.mode !== 'drive') return; const tok = ++loadTok; S.loading = true; veil(true, 'Loading the view…');
    settle(tok, { min: 300, cap: 5000, calmN: 6 });
  }
  async function applyRoute(k, d) {
    S.ri = k; S.r = prep(R[k]); store.set('ri', k);
    $('#pills').querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === k));
    await loadHeights(S.r);
    S.d = d ?? 0; S.v = 0; S.auto = false; S.look = 0; S.lateral = 0; S.latYaw = 0;   // bikes: back in the lane
    if (SIM._routeLine) viewer.entities.remove(SIM._routeLine);
    // faint guide line in the car's own lane (not on the centreline: the painted markings must stay visible)
    const gl = []; for (let x = 0; x <= S.r._len; x += 4) { const p = pointAt(S.r, x), e = toRad(camHeadingAt(S.r, x) + 90), o = laneAt(S.r, x);
      gl.push(C.Cartesian3.fromDegrees(p[0] + Math.sin(e) * o / (111320 * Math.cos(toRad(p[1]))), p[1] + Math.cos(e) * o / 110540)); }
    SIM._routeLine = viewer.entities.add({ polyline: { positions: gl, clampToGround: true, width: 5, material: C.Color.fromCssColorString('#4f8cff').withAlpha(Q.get('line') === '0' ? 0 : 0.28) } });
    cam.d = -1e9; warmFrom = -1e9; miniRoute(); sendRoute();
    for (const fn of routeFns) try { fn(S.r) } catch (e) { console.error(e); }
  }
  const approachOf = s => s.type === 'off ramp' ? 600 : s.type === 'merge' ? 200 : 70;

  // ---------------- input ----------------
  function onKey(e, down) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'w' || k === 'arrowup') { S.keys.w = down; if (down) S.auto = false; e.preventDefault(); return; }
    if (k === 's' || k === 'arrowdown') { S.keys.s = down; if (down) S.auto = false; e.preventDefault(); return; }
    // bikes: A / D (or the arrow keys) now move the car left / right in its lane on rails (bikes.js reads keys.left / keys.right); the head is turned with the mouse
    if (window.BIKES && (k === 'a' || k === 'arrowleft' || k === 'd' || k === 'arrowright')) { S.keys[k === 'a' || k === 'arrowleft' ? 'left' : 'right'] = down; if (down) S.auto = false; e.preventDefault(); return; }
    if (!down) return;
    switch (k) {
      case 'a': case 'arrowleft': S.look = Math.max(-150, Math.round(S.look / 45) * 45 - 45); mouseLook = false; break;
      case 'd': case 'arrowright': S.look = Math.min(150, Math.round(S.look / 45) * 45 + 45); mouseLook = false; break;
      case 'q': case 'e': if (!e.repeat && window.SIGNALS) window.SIGNALS.toggle(k === 'q' ? 'left' : 'right'); break;   // signals: Q / E are the indicators now (look = mouse)
      case 'r': S.look = 0; S.pitchLook = 0; mouseLook = false; break;
      case 'g': setQuality((S.quality + 1) % 4); store.set('q', S.quality); toast('Graphics: ' + QN[S.quality] + (S.quality === 3 ? ' (shadows on)' : ''), '', 1500); break;
      case ' ': e.preventDefault(); S.auto = !S.auto; toast(S.auto ? 'Autopilot: follows the coach speeds, stops at STOP lines' : 'Manual: hold W / S', '', 1500); break;
      case 'n': { const n = S.r.turns.findIndex(t => t.d - approachOf(t) > S.d + 5); if (n >= 0) { S.d = Math.max(0, S.r.turns[n].d - approachOf(S.r.turns[n])); S.v = Math.min(S.v, 8); } break; }
      case 'b': { let n = -1; S.r.turns.forEach((t, j) => { if (t.d - approachOf(t) < S.d - 10) n = j; }); S.d = n >= 0 ? Math.max(0, S.r.turns[n].d - approachOf(S.r.turns[n])) : 0; S.v = Math.min(S.v, 8); break; }
      case 'home': S.d = 0; S.v = 0; break;
      case 'f': S.mode = S.mode === 'drive' ? 'fly' : 'drive'; viewer.scene.screenSpaceCameraController.enableInputs = S.mode === 'fly'; document.body.classList.toggle('fly', S.mode === 'fly'); cam.d = -1e9; S.v = 0; S.auto = false;
        if (S.mode === 'fly' && document.exitPointerLock) try { document.exitPointerLock(); } catch {}
        if (S.mode === 'fly') try { const p = pointAt(S.r, S.d), h = toRad(cam.h + 180), back = 140, cl = Math.cos(toRad(p[1]));   // lift off: bird's view from behind the car
          viewer.camera.flyTo({ destination: C.Cartesian3.fromDegrees(p[0] + Math.sin(h) * back / (111320 * cl), p[1] + Math.cos(h) * back / 110540, (cam.g || 500) + 110), orientation: { heading: toRad(cam.h), pitch: toRad(-35), roll: 0 }, duration: 0.9 }); } catch (e) { console.warn(e); }
        else viewer.camera.cancelFlight();
        toast(S.mode === 'fly' ? 'Fly mode: drag / wheel to move around the map · F to drive again' : 'Drive mode', '', 1800); break;
      case 'h': $('#help').style.display = $('#help').style.display === 'none' ? '' : 'none'; break;
      default: if (/^[1-9]$/.test(k) && +k <= R.length) selectRoute(+k - 1);
    }
  }

  // ---------------- public API for modules ----------------
  const SIM = window.SIM = {
    Cesium: C, ROUTES: R, state: S, viewer: null,
    get route() { return S.r; }, get d() { return S.d; }, get v() { return S.v; }, set v(x) { S.v = x; },
    pointAt: (d, r = S.r) => pointAt(r, d), headingAt: (d, r = S.r) => headingAt(r, d), terrainAt: (d, r = S.r) => terrainAt(r, d),
    cartAt: (d, side = 0, up = 0, r = S.r) => cartAt(r, d, side, up),   // Cartesian3 on the road surface (side: + = right of centreline)
    limitAt: (d, r = S.r) => limitAt(r, d), dist, bearing,
    baseLimitAt: (d, r = S.r) => baseLimitAt(r, d), limitOverride(fn) { limitFn = typeof fn === 'function' ? fn : null; },   // roadworks: the signed limit without / a hook for temporary limits (road works)
    // ground height at lon/lat: terrain under the route if known, else the loaded terrain tile
    onBridge: (d, r = S.r) => onBridge(r, d),   // true if d (m along route r) is on a bridge span
    groundAt(lon, lat, r, d) {
      const g = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(lon, lat));
      const t = r && d != null ? terrainAt(r, d) : null;
      if (t != null && onBridge(r, d)) return t;   // on a bridge deck: never the valley floor under it
      if (g != null && (t == null || Math.abs(g - t) < 12)) return g;   // coarse tiles still loading can be far off: trust the sampled road height then
      return t != null ? t : g != null ? g : 450; },
    onTick: fn => tickFns.push(fn),          // fn(dt, SIM) every frame, after the car moved
    onRoute: fn => routeFns.push(fn),        // fn(route) when a route is (re)selected
    // A collision pause ends its message with "press Enter to continue": that part is shown on its own in the middle of the screen, as plain
    // text without a box (it was easy to miss at the end of a long message), and stays until the drive resumes.
    pause(msg, cls) { S.paused = msg || true; S.v = 0; const RX = /\s*[—-]*\s*press Enter to continue\s*$/i, ask = typeof msg === 'string' && RX.test(msg);
      if (msg) toast(ask ? msg.replace(RX, '') : msg, cls, 0); enterHint(ask); },
    resume() { S.paused = null; $('#toast').style.display = 'none'; enterHint(false); },
    toast, describe: s => describe(s, S.r),
    get mini() { return mini; },   // pr: the Leaflet minimap (or null), for small markers
    get look() { return S.look; },           // current look offset in degrees (- left, + right)
    // --- additions (core v2) ---
    // centre-fix: metres the real road centre (swisstopo TLM, matches the aerial photo) lies RIGHT (+) of the route line at d; used to judge "keep right"
    centreFix: (d, r = S.r) => { if (r && r._line0) return 0;   /* centre shift: the line itself already lies on the real centre */ const F = CFX && r && CFX.fix[r.id]; if (!F) return 0; const i = d / CFX.step, k = Math.floor(i), a = F[Math.max(0, Math.min(F.length - 1, k))] || 0, b = F[Math.max(0, Math.min(F.length - 1, k + 1))] || 0;
      return Math.max(-3.5, Math.min(3.5, a + (b - a) * (i - k))); },
    centreShift: (d, r = S.r) => shiftAt(r, d),   // metres the route line was moved to the RIGHT (+) at d to lie on the real road (0 = not moved); the original line is route._line0 with route._cum0
    oneWayZones: (r = S.r) => { const f = rfOf(r); return f ? f.oneway : []; },   // [[d0, d1], …] one-way carriageway stretches of route r
    oneWayAt: (d, r = S.r) => { const f = rfOf(r); return !!f && f.oneway.some(z => d >= z[0] && d <= z[1]); },
    notNarrowAt: (d, r = S.r) => { const f = rfOf(r); return !!f && !!f.notNarrow && f.notNarrow.some(z => d >= z[0] && d <= z[1]); },   // checked on the aerial photo: a normal two-lane road, whatever the swisstopo class says
    lanesAt: (d, r = S.r) => { const f = rfOf(r), z = f && f.multi.find(z => d >= z[0] && d <= z[1]); return z ? z[2] : 1; },   // lanes in the route's direction (1 unless mapped)
    laneAt: (d, r = S.r) => laneAt(r, d),          // metres right of the centreline where the car drives at d
    setLaneHook(fn) { if (typeof fn === 'function' && !laneHooks.includes(fn)) laneHooks.push(fn); },   // calming / narrow: fn(r, d, lane) -> lane, applied in the order added; keep it cheap, laneAt runs many times per frame
    setAdviceHook(fn) { adviceHook = typeof fn === 'function' ? fn : null; },   // narrow: fn(advice|null, route, d) -> advice|null (the coach's keep range on a narrow road)
    curvatureAt: (d, r = S.r) => curvAt(r, d),     // signed curvature 1/m (+ = right-hand bend)
    bendSpeedAt: (d, r = S.r) => bendSpeedAt(r, d),// comfortable speed (m/s) through the bend at d
    camHeadingAt: (d, r = S.r) => camHeadingAt(r, d),
    // free driving: fn(dt) -> { lon, lat, height (absolute m, or null = ground + eye height), heading, pitch, roll (deg), v (m/s) } = the driver's eye.
    // While set, core does not move the car on its rails: it places the camera from the pose (plus the look yaw/pitch), sets state.v = v and
    // state.d = the projection onto the route (within 40 m, searched near the previous d; farther away: d is kept and state.offRoute = true).
    setPoseProvider(fn) { poseFn = typeof fn === 'function' ? fn : null; S.offRoute = false; cam.d = -1e9; },
    get poseProvider() { return poseFn; },
    // camera actually used this frame: { position: Cartesian3, lon, lat, height, heading, pitch, roll (deg, incl. the look), carHeading (deg, without the look), look, pitchLook }
    cameraPose: () => lastPose,
    onAfterRender: fn => afterFns.push(fn),     // fn(SIM) after every rendered frame (scene.postRender)
    projectToRoute: (lon, lat, near = S.d, r = S.r) => projectNear(r, lon, lat, near),   // [d, metres off the line]
    setQuality, get quality() { return S.quality; }, get loading() { return S.loading; },
    // terrain heights (m) for an array of Cartographics, like Cesium.sampleTerrainMostDetailed (fills .height, resolves to the same array) but
    // answered from the precomputed heights.json / the local cache; only unknown points are asked from the terrain server (persist = false: do not remember them)
    sampleHeights: (pos, persist) => sampleHeights(pos, persist), heightStats: { hit: 0, miss: 0 },
    _dumpHeights: () => ({ routes: Object.fromEntries(R.filter(r => r._h && !r._line0 /* per original vertex only */).map(r => [r.id, { n: r.line.length, sig: lineSig(r), h: r._h.map(x => Math.round(x * 100) / 100), bridge: (r._bridge || []).map(b => b.map(x => Math.round(x * 10) / 10)) }])), pts: Object.fromEntries(HC) }),
    _selectRoute: (k, d) => selectRoute(k, d), warming: false, bootLog: [], waitView,
    _step: dt => step(dt),   // weather: (tests) advance the learner's car on its rails by dt seconds
    async start() {
      $('#pills').innerHTML = R.map((r, k) => `<button title="${r.name}">${k + 1}</button>`).join('');
      $('#pills').querySelectorAll('button').forEach((b, k) => b.onclick = () => selectRoute(k));
      // ---- staged boot (startup-lag fix). 1 world → 2 modules → 3 first view → 4 heavy extras + shader warm-up UNDER the loading screen → 5 hand over when calm.
      // Every step is timed: SIM.bootLog and performance.getEntriesByType('measure') ("boot:<step>").
      const ld = $('#loadMsg') || $('#load'), bar = $('#loadBar'), stepEl = $('#loadStep');
      const say = (n, t, p) => { ld.textContent = t; if (stepEl) stepEl.textContent = `Step ${n} of 5`; if (bar && p != null) bar.style.width = Math.round(p * 100) + '%'; };
      const T0 = performance.now(), log = SIM.bootLog;
      const timed = async (name, fn) => { const t = performance.now(); try { performance.mark('boot:' + name); } catch {}
        try { return await fn(); } catch (e) { console.error('boot step failed: ' + name, e); }
        finally { log.push({ name, at: Math.round(t - T0), ms: Math.round(performance.now() - t) }); try { performance.measure('boot:' + name, 'boot:' + name); } catch {} } };
      const breathe = () => new Promise(r => setTimeout(r, 0));   // let the browser paint / handle input between two init steps
      say(1, 'Opening Switzerland in 3D (swisstopo terrain, buildings, aerial imagery)…', 0.04);
      const hf = loadHeightFile(), rf = loadRoadFacts();
      await timed('viewer', makeViewer); await hf; await rf; await cfxP;
      for (const r of R) shiftRoute(r);   // centre shift: EVERY route, before any module is set up, so a module that reads route.line itself (signs, traffic, life, narrow, telemetry) never sees a line change under it
      addEventListener('keydown', e => onKey(e, true)); addEventListener('keyup', e => onKey(e, false));
      addEventListener('blur', () => { S.keys.w = S.keys.s = S.keys.left = S.keys.right = false; });   // bikes: + left / right
      initMouseLook(); initMini();
      // the driver's seat first: with the camera at the start of the route, the tiles of the first view stream in while everything else is set up
      S.r = prep(R[S.ri]); S.d = 0; await timed('heights', () => loadHeights(S.r));
      let last = performance.now(), lastReal = last, jumpP = null, jumpRi = -1;
      viewer.scene.preRender.addEventListener(() => {
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        frameLog.push(now - lastReal); lastReal = now; if (frameLog.length > 400) frameLog.splice(0, 200);
        if (!booted) { try { placeCamera(dt); } catch (e) { console.error(e); } return; }
        try { step(dt); recentre(dt); } catch (e) { console.error(e); }
        for (const fn of tickFns) try { fn(dt, SIM) } catch (e) { console.error(e); }
        try { placeCamera(dt); hudAcc += dt; if (hudAcc >= 0.1) { hudAcc = 0; hud(); } slowTick(dt); govern(dt); } catch (e) { console.error(e); }
        // teleport (N / B / Home, the map window, a scenario start): the camera moved > 150 m within one frame on the same route
        if (lastPose) { if (!S.loading && S.ri === jumpRi && jumpP && dist(jumpP, [lastPose.lon, lastPose.lat]) > 150) jumped(); jumpP = [lastPose.lon, lastPose.lat]; jumpRi = S.ri; }
      });
      viewer.scene.postRender.addEventListener(() => { for (const fn of afterFns) try { fn(SIM) } catch (e) { console.error(e); } });
      say(2, 'Setting up signs, traffic, scenarios, cockpit…', 0.15);
      const mods = Object.entries({ SETTINGS: window.SETTINGS, WEATHER: window.WEATHER, SIGNS: window.SIGNS, TRAFFIC: window.TRAFFIC, LIGHTS: window.LIGHTS /* lights: before life.js (it asks LIGHTS.exclFor) */, SCENARIOS: window.SCENARIOS, RBT: window.RBT /* rbt: roundabout traffic, after scenarios.js */, PRT: window.PRT /* pr: priorité de droite awareness + side traffic, after scenarios.js */, LANES: window.LANES /* lanes: surveyed lanes; before calming / narrow so their lane hooks apply on top */, CALMING: window.CALMING /* calming: village-entry narrowings, after pr */, NARROW: window.NARROW /* narrow: roads too narrow for two cars, after calming (chains its lane / sideAdj hooks) */, LIFE: window.LIFE, AUDIO: window.AUDIO, VOICE_FR: window.VOICE_FR, EXAMINER: window.EXAMINER, CALMUI: window.CALMUI, COCKPIT: window.COCKPIT, FREEDRIVE: window.FREEDRIVE, SIGNALS: window.SIGNALS /* signals: */, BIKES: window.BIKES /* bikes: */, ROADWORKS: window.ROADWORKS /* roadworks: last, its panel block wraps the others */, PARKING: window.PARKING /* parking: */, SCNDRAW: window.SCNDRAW /* draw: scenario mode (draw your own route), map pop-out */ });
      for (let i = 0; i < mods.length; i++) { const [name, m] = mods[i]; if (!m || !m.init) continue;
        await timed('init:' + name, () => m.init(SIM)); say(2, 'Setting up signs, traffic, scenarios, cockpit…', 0.15 + 0.3 * (i + 1) / mods.length); await breathe(); }
      await timed('route', () => applyRoute(S.ri, 0)); booted = true;
      say(3, 'Loading the view from the driver\'s seat…', 0.5);
      await timed('firstView', () => waitView({ min: FAST ? 0 : 800, cap: FAST ? 100 : 14000, calmN: 0, onTick: (left, t) => say(3, `Loading the view from the driver's seat…${left ? ' ' + left + ' tiles to go' : ''}`, 0.5 + 0.22 * Math.min(1, t / 8000)) }));
      // heavy extras start only now, still under the loading screen: roof photos + façade shader, landmarks, the mirror world; then render until
      // their shaders are compiled, their textures uploaded and the frames are short again
      say(4, 'Façades, landmarks and mirrors · warming up the graphics…', 0.75); SIM.warming = true;
      for (const [name, m] of [['FACADES', window.FACADES], ['LANDMARKS', window.LANDMARKS]]) if (m && m.init) { await timed('init:' + name, () => m.init(SIM)); await breathe(); }
      if (window.COCKPIT && window.COCKPIT.warm) await timed('init:mirrorWorld', () => window.COCKPIT.warm());
      const F = window.FACADES, extra = () => !(F && F.shader && F.busy && F.busy()) && !(window.COCKPIT && window.COCKPIT.warmBusy && window.COCKPIT.warmBusy());
      await timed('warmUp', () => waitView({ min: FAST ? 0 : 1000, cap: FAST ? 100 : 11000, calmN: FAST ? 0 : 20, extra, onTick: (left, t) => say(4, 'Façades, landmarks and mirrors · warming up the graphics…', 0.75 + 0.23 * Math.min(1, t / 9000)) }));
      say(5, 'Ready', 1); await breathe();
      SIM.warming = false; S.loading = false; handed = true; readyAt = performance.now(); $('#load').style.display = 'none';
      log.push({ name: 'TOTAL', at: 0, ms: Math.round(performance.now() - T0) }); console.info('3d boot (ms):', log.map(x => x.name.replace('init:', '') + ' ' + x.ms).join(' · '));
      if (ch) ch.postMessage({ type: 'main-hello' });
      toast('Hold W to drive · Space = autopilot', '', 3000); showLookHint();
    },
  };
})();
