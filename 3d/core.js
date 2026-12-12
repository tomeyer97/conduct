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
    const L = r.line, cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + dist(L[i - 1], L[i]));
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
  function laneAt(r, d) { let o = S.laneOffset; for (const [a, b] of r._ramps || []) { if (d > a - 40 && d < b + 40) { const t = Math.min(1, (d - (a - 40)) / 40, ((b + 40) - d) / 40); o = Math.min(o, S.laneOffset * (1 - t) + 1.0 * t); } } return o; }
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
    setQuality(Q.has('q') ? +Q.get('q') : store.get('q', (navigator.deviceMemory || 8) >= 8 ? 2 : 1));   // first visit: 2 on ≥8 GB devices, else 1; G raises it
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
  let fps = 60, slowT = 0, readyAt = 0;
  function govern(dt) {
    fps += (1 / Math.max(dt, 1e-3) - fps) * Math.min(1, dt * 2); SIM._fps = Math.round(fps);
    if (S.loading || Q.has('q') || document.hidden || performance.now() - readyAt < 10000) { slowT = 0; return; }
    slowT = fps < 24 ? slowT + dt : 0;   // perf run: react before it becomes a slideshow
    if (slowT > 4 && S.quality > 0) { slowT = 0; setQuality(S.quality - 1); store.set('q', S.quality); console.info('3d: slow frames, quality →', QN[S.quality]); }
  }
  // warm the browser cache with the sharpest aerial tiles along the road ahead, so they are there when Cesium asks
  const warmed = new Set(); let warmQ = [], warmBusy = 0, warmFrom = -1e9;
  function tileXY(lon, lat, z) { const n = 2 ** z; return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.asinh(Math.tan(toRad(lat))) / Math.PI) / 2 * n)]; }
  function warmAhead() {
    const r = S.r; if (!r || Q.has('nowarm') || Math.abs(S.d - warmFrom) < 40) return; warmFrom = S.d; warmQ = [];
    for (const [z, reach, stepM] of [[20, 320, 12], [19, 700, 25], [18, 1200, 50]]) for (let s = 0; s <= reach; s += stepM) {
      const p = pointAt(r, S.d + s), [x, y] = tileXY(p[0], p[1], z);
      for (const [dx, dy] of z === 20 ? [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] : [[0, 0]]) { const k = `${z}/${x + dx}/${y + dy}`; if (!warmed.has(k)) { warmed.add(k); warmQ.push(k); } } }
    pumpWarm();
  }
  function pumpWarm() { while (warmBusy < 4 && warmQ.length) { const k = warmQ.shift(); warmBusy++;
    fetch(`https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/${k}.jpeg`, { mode: 'cors', priority: 'low' }).then(x => x.blob()).catch(() => {}).finally(() => { warmBusy--; pumpWarm(); }); } }

  // ---------------- terrain heights for the route (so the car sits on the road) ----------------
  async function loadHeights(r) {
    if (r._h) return;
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
    else if (s.type === 'arrive') { ic = '🏁'; txt = 'Back at the TCS: park'; }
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

  let hudAcc = 1;   // perf run: the HUD is refreshed 10× per second, not every frame (forced layout each write)
  function hud() {
    const r = S.r, d = S.d;
    const kmh = Math.round(S.v * 3.6), lim = limitAt(r, d);
    $('#spd').firstChild.textContent = kmh; $('#spd').classList.toggle('over', lim && kmh > lim + 2);
    $('#lim').style.display = lim ? '' : 'none'; $('#lim').textContent = lim || '';
    const n = r.turns.findIndex(t => t.d > d + 2);
    if (n < 0) { $('#mIc').textContent = '🏁'; $('#mDist').textContent = ''; $('#mTxt').textContent = 'Route done · press 1–7 for another'; $('#top').className = 'hud'; }
    else { const st = r.turns[n], de = describe(st, r), m = st.d - d; $('#mIc').textContent = de.ic; $('#mDist').textContent = fmtD(m); $('#mTxt').textContent = de.txt;
      $('#top').className = 'hud' + (m < 40 ? ' now' : m < 150 ? ' soon' : ''); }
    const a = adviceAt(pointAt(r, d), headingAt(r, d)), c = $('#coach');
    if (!a) c.style.display = 'none'; else { c.style.display = 'flex'; c.className = 'hud ' + (a.quiet ? 'quiet ' : '') + 's' + a.sev;
      $('#cKeep').textContent = a.keep; $('#cDo').textContent = a.do; $('#cLook').textContent = a.look ? '👀 ' + a.look : '';
      $('#cAoi').textContent = (a.aoi || []).map(x => `${AOI_IC[x.kind] || '•'} ${x.text}`).join('   '); }
    SIM.advice = a;
    const lk = $('#look'); lk.className = S.look < -10 ? 'l' : S.look > 10 ? 'r' : '';
  }
  let toastT; function toast(t, cls = '', ms = 2800) { const e = $('#toast'); e.textContent = t; e.className = 'hud ' + cls; e.style.display = 'block'; clearTimeout(toastT); if (ms) toastT = setTimeout(() => e.style.display = 'none', ms); }

  // ---------------- driving ----------------
  function keepTarget() {   // autopilot speed (m/s): lower bound of the coach's keep, else the limit
    const a = SIM.advice, lim = limitAt(S.r, S.d) || 50;
    if (a) { const nums = String(a.keep).match(/\d+/g); if (nums) { const v = Math.min(...nums.map(Number)); return (v === 0 ? 0 : Math.max(10, Math.min(v + 3, lim))) / 3.6; } }
    return lim / 3.6;
  }
  let autoHold = 0, warnT = 0, accel = 0, stopDone = -1e9, goUntil = -1e9, stopRi = -1;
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
      if (k.s) S.v -= (S.v < 3 ? Math.min(4.5, bMax) : bMax) * dt; else if (k.w) S.v += Math.max(0, 2.75 * (1 - S.v / 46)) * dt; else S.v -= (0.35 + 0.0007 * S.v * S.v) * dt;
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
    setCam(lon, lat, cam.g + S.eye, cam.h + cam.look + (S.latYaw || 0) /* bikes: the nose points a little into the sideways move */, cam.pitch * (1 - away * 0.5) + cam.lookP, cam.roll * (1 - away), cam.h + (S.latYaw || 0));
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
      el.addEventListener('click', () => { miniWide = !miniWide; if (miniWide && miniLine) mini.fitBounds(miniLine.getBounds(), { padding: [8, 8], animate: false }); else mini.setZoom(16, { animate: false }); updateMini(true); });
      el.title = 'Click: whole route / follow the car';
    } catch (e) { console.warn('minimap failed', e); mini = null; el.style.display = 'none'; }
  }
  function miniRoute() { if (!mini) return; const L = window.L; if (miniLine) mini.removeLayer(miniLine);
    miniLine = L.polyline(S.r.line.map(c => [c[1], c[0]]), { color: '#2f6be0', weight: 4, opacity: .85, interactive: false }).addTo(mini); miniWide = false; mini.setZoom(16, { animate: false }); }
  function updateMini() { if (!mini || !S.r) return; const p = pointAt(S.r, S.d); miniMe.setLatLng([p[1], p[0]]);
    const a = miniMe.getElement() && miniMe.getElement().firstChild; if (a) a.style.transform = `rotate(${(cam.h + S.look).toFixed(0)}deg)`;
    if (!miniWide) mini.setView([p[1], p[0]], mini.getZoom(), { animate: false }); }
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
  async function selectRoute(k, d) {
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
    pause(msg, cls) { S.paused = msg || true; S.v = 0; if (msg) toast(msg, cls, 0); },
    resume() { S.paused = null; $('#toast').style.display = 'none'; },
    toast, describe: s => describe(s, S.r),
    get look() { return S.look; },           // current look offset in degrees (- left, + right)
    // --- additions (core v2) ---
    laneAt: (d, r = S.r) => laneAt(r, d),          // metres right of the centreline where the car drives at d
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
    _step: dt => step(dt),   // weather: (tests) advance the learner's car on its rails by dt seconds
    async start() {
      $('#pills').innerHTML = R.map((r, k) => `<button title="${r.name}">${k + 1}</button>`).join('');
      $('#pills').querySelectorAll('button').forEach((b, k) => b.onclick = () => selectRoute(k));
      const ld = $('#loadMsg') || $('#load'), say = t => { ld.textContent = t; };
      say('Loading swisstopo terrain, buildings, trees and aerial imagery…');
      await makeViewer();
      addEventListener('keydown', e => onKey(e, true)); addEventListener('keyup', e => onKey(e, false));
      addEventListener('blur', () => { S.keys.w = S.keys.s = S.keys.left = S.keys.right = false; });   // bikes: + left / right
      initMouseLook(); initMini();
      for (const m of [window.SETTINGS, window.WEATHER, window.SIGNS, window.TRAFFIC, window.LIGHTS /* lights: before life.js (it asks LIGHTS.exclFor) */, window.SCENARIOS, window.LIFE, window.AUDIO, window.VOICE_FR, window.EXAMINER, window.CALMUI, window.COCKPIT, window.FREEDRIVE, window.SIGNALS /* signals: */, window.BIKES /* bikes: */, window.ROADWORKS /* roadworks: last, its panel block wraps the others */, window.PARKING /* parking: */]) if (m && m.init) try { await m.init(SIM); } catch (e) { console.error('module init failed', e); }
      say('Measuring the road…');
      await selectRoute(S.ri, 0);
      let last = performance.now();
      viewer.scene.preRender.addEventListener(() => {
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        try { step(dt); recentre(dt); } catch (e) { console.error(e); }
        for (const fn of tickFns) try { fn(dt, SIM) } catch (e) { console.error(e); }
        try { placeCamera(dt); hudAcc += dt; if (hudAcc >= 0.1) { hudAcc = 0; hud(); } slowTick(dt); govern(dt); } catch (e) { console.error(e); }
      });
      viewer.scene.postRender.addEventListener(() => { for (const fn of afterFns) try { fn(SIM) } catch (e) { console.error(e); } });
      // loading screen until the first view has its tiles (or 20 s at most)
      const t0 = performance.now(); let left = 0; const off = viewer.scene.globe.tileLoadProgressEvent.addEventListener(n => { left = n; });
      await new Promise(res => { const iv = setInterval(() => { const t = (performance.now() - t0) / 1000;
        say(`Loading the view from the driver's seat… ${left ? left + ' tiles to go' : ''}`);
        if ((t > 1.5 && viewer.scene.globe.tilesLoaded) || t > (Q.has('fast') ? 0.1 : 20)) { clearInterval(iv); res(); } }, 200); });
      off(); S.loading = false; readyAt = performance.now(); $('#load').style.display = 'none';
      if (ch) ch.postMessage({ type: 'main-hello' });
      toast('Hold W to drive · Space = autopilot', '', 3000); showLookHint();
    },
  };
})();
