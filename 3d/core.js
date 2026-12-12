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
    return r;
  }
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
    keys: {}, laneOffset: 1.6, eye: 1.25 };
  const tickFns = [], routeFns = [];

  // ---------------- viewer ----------------
  let viewer;
  async function makeViewer() {
    C.Ion.defaultAccessToken = '';
    viewer = new C.Viewer('cesium', {
      baseLayer: new C.ImageryLayer(new C.UrlTemplateImageryProvider({
        url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg', maximumLevel: 20, credit: '© swisstopo' })),
      baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false, navigationHelpButton: false, animation: false,
      timeline: false, fullscreenButton: false, infoBox: false, selectionIndicator: false, requestRenderMode: false,
      terrain: new C.Terrain(C.CesiumTerrainProvider.fromUrl('https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/', { requestVertexNormals: true })),
    });
    const sc = viewer.scene;
    sc.globe.depthTestAgainstTerrain = true; sc.globe.maximumScreenSpaceError = 1.5; sc.globe.tileCacheSize = 400;
    sc.fog.enabled = true; sc.fog.density = 0.00012; sc.skyAtmosphere.show = true; sc.globe.enableLighting = false;
    sc.postProcessStages.fxaa.enabled = true;
    viewer.clock.currentTime = C.JulianDate.fromIso8601('2026-06-15T10:30:00Z');   // pleasant midday sun
    const add = async (url, opts = {}) => { try { const t = await C.Cesium3DTileset.fromUrl(url, { maximumScreenSpaceError: 8, ...opts }); sc.primitives.add(t); return t; } catch (e) { console.warn('tileset failed', url, e); } };
    SIM.buildings = await add('https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json', { maximumScreenSpaceError: 4 });
    SIM.trees = await add('https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/tileset.json', { maximumScreenSpaceError: 6 });
    viewer.camera.frustum.fov = toRad(75); viewer.camera.frustum.near = 0.3;
    SIM.viewer = viewer;
  }

  // ---------------- terrain heights for the route (so the car sits on the road) ----------------
  async function loadHeights(r) {
    if (r._h) return;
    const pos = r.line.map(p => C.Cartographic.fromDegrees(p[0], p[1]));
    try { const res = await C.sampleTerrainMostDetailed(viewer.terrainProvider, pos); r._h = res.map(c => c.height || 0); }
    catch (e) { console.warn('height sampling failed', e); r._h = pos.map(() => 450); }
  }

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
  function limitAt(r, d) { let v = null; for (const x of r.speed || []) if (x.d <= d + 5) v = x.v; return v; }

  // coach (advice.js keyed by position + heading)
  const ADV = window.ADVICE && window.ADVICE.pts && window.ADVICE.pts.length ? window.ADVICE : null, advGrid = new Map();
  if (ADV) for (const q of ADV.pts) { const k = `${Math.round(q[0] * 1500)}:${Math.round(q[1] * 1000)}`; if (!advGrid.has(k)) advGrid.set(k, []); advGrid.get(k).push(q); }
  function adviceAt(p, h) { if (!ADV) return null; const a = Math.round(p[1] * 1500), b = Math.round(p[0] * 1000); let best = null, bd = 35;
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const q of advGrid.get(`${a + x}:${b + y}`) || []) {
      const dh = Math.abs(((q[2] - h) % 360 + 540) % 360 - 180); if (dh > 45) continue; const dd = dist(p, [q[1], q[0]]) + dh / 6; if (dd < bd) { bd = dd; best = q; } }
    return best ? ADV.ranges[best[3]] : null; }
  const AOI_IC = { crossing: '🚶', school: '🏫', bus: '🚌', junction: '⚠️', priority_right: '⚠️', stop: '🛑', give_way: '🔻', roundabout: '🔄', cyclists: '🚲', parked: '🅿️', narrow: '↔', bend: '↪', sign: '🪧', motorway: '🛣', other: '•' };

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
  let autoHold = 0;
  function step(dt) {
    if (S.paused || S.mode !== 'drive') return;
    const k = S.keys;
    if (S.auto) {
      let tgt = keepTarget();
      if (autoHold > 0) { autoHold -= dt; tgt = 0; if (autoHold <= 0) S.v = Math.max(S.v, 2); }
      else if (tgt === 0 && S.v < 0.5) { autoHold = 2.5; }   // stop line: wait, then go
      const a = tgt > S.v ? 2.2 : -4; S.v = Math.max(0, S.v + a * dt); if ((a > 0 && S.v > tgt) || (a < 0 && S.v < tgt)) S.v = tgt;
    } else {
      if (k.w) S.v += 2.8 * dt; else if (k.s) S.v -= 7 * dt; else S.v -= 0.5 * dt;
      S.v = Math.max(0, Math.min(S.v, 36));
    }
    S.d = Math.min(S.r._len, S.d + S.v * dt);
    if (S.d >= S.r._len - 1) { S.v = 0; S.auto = false; }
  }
  function placeCamera() {
    if (S.mode !== 'drive' || !S.r) return;
    const r = S.r, h = headingAt(r, S.d);
    viewer.camera.setView({ destination: cartAt(r, S.d, S.laneOffset, S.eye), orientation: { heading: toRad(h + S.look), pitch: toRad(-4), roll: 0 } });
  }

  // ---------------- routes ----------------
  async function selectRoute(k, d) {
    S.ri = k; S.r = prep(R[k]); store.set('ri', k);
    $('#pills').querySelectorAll('button').forEach((b, j) => b.classList.toggle('on', j === k));
    await loadHeights(S.r);
    S.d = d ?? 0; S.v = 0; S.auto = false; S.look = 0;
    if (SIM._routeLine) viewer.entities.remove(SIM._routeLine);
    SIM._routeLine = viewer.entities.add({ polyline: { positions: S.r.line.map(p => C.Cartesian3.fromDegrees(p[0], p[1])), clampToGround: true, width: 3,
      material: new C.PolylineDashMaterialProperty({ color: C.Color.fromCssColorString('#4f8cff').withAlpha(0.55), dashLength: 24 }) } });
    for (const fn of routeFns) try { fn(S.r) } catch (e) { console.error(e); }
  }
  const approachOf = s => s.type === 'off ramp' ? 600 : s.type === 'merge' ? 200 : 70;

  // ---------------- input ----------------
  function onKey(e, down) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'w' || k === 'arrowup') { S.keys.w = down; if (down) S.auto = false; e.preventDefault(); return; }
    if (k === 's' || k === 'arrowdown') { S.keys.s = down; if (down) S.auto = false; e.preventDefault(); return; }
    if (!down) return;
    switch (k) {
      case 'a': case 'arrowleft': S.look = Math.max(-150, S.look - 45); break;
      case 'd': case 'arrowright': S.look = Math.min(150, S.look + 45); break;
      case 'q': S.look = -90; break; case 'e': S.look = 90; break; case 'r': S.look = 0; break;
      case ' ': e.preventDefault(); S.auto = !S.auto; toast(S.auto ? 'Autopilot: follows the coach speeds, stops at STOP lines' : 'Manual: hold W / S', '', 1500); break;
      case 'n': { const n = S.r.turns.findIndex(t => t.d - approachOf(t) > S.d + 5); if (n >= 0) { S.d = Math.max(0, S.r.turns[n].d - approachOf(S.r.turns[n])); S.v = Math.min(S.v, 8); } break; }
      case 'b': { let n = -1; S.r.turns.forEach((t, j) => { if (t.d - approachOf(t) < S.d - 10) n = j; }); S.d = n >= 0 ? Math.max(0, S.r.turns[n].d - approachOf(S.r.turns[n])) : 0; S.v = Math.min(S.v, 8); break; }
      case 'home': S.d = 0; S.v = 0; break;
      case 'f': S.mode = S.mode === 'drive' ? 'fly' : 'drive'; viewer.scene.screenSpaceCameraController.enableInputs = S.mode === 'fly';
        toast(S.mode === 'fly' ? 'Fly mode: mouse to look around the map · F to drive again' : 'Drive mode', '', 1800); break;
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
    // ground height at lon/lat: terrain under the route if known, else the loaded terrain tile
    groundAt(lon, lat, r, d) {
      const g = viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(lon, lat));
      if (g != null) return g; if (r && d != null) { const t = terrainAt(r, d); if (t != null) return t; } return 450; },
    onTick: fn => tickFns.push(fn),          // fn(dt, SIM) every frame, after the car moved
    onRoute: fn => routeFns.push(fn),        // fn(route) when a route is (re)selected
    pause(msg, cls) { S.paused = msg || true; S.v = 0; if (msg) toast(msg, cls, 0); },
    resume() { S.paused = null; $('#toast').style.display = 'none'; },
    toast, describe: s => describe(s, S.r),
    get look() { return S.look; },           // current look offset in degrees (- left, + right)
    async start() {
      $('#pills').innerHTML = R.map((r, k) => `<button title="${r.name}">${k + 1}</button>`).join('');
      $('#pills').querySelectorAll('button').forEach((b, k) => b.onclick = () => selectRoute(k));
      await makeViewer();
      addEventListener('keydown', e => onKey(e, true)); addEventListener('keyup', e => onKey(e, false));
      for (const m of [window.SIGNS, window.TRAFFIC, window.SCENARIOS]) if (m && m.init) try { await m.init(SIM); } catch (e) { console.error('module init failed', e); }
      await selectRoute(S.ri, 0);
      $('#load').style.display = 'none';
      let last = performance.now();
      viewer.scene.preRender.addEventListener(() => {
        const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
        step(dt); for (const fn of tickFns) try { fn(dt, SIM) } catch (e) { console.error(e); }
        placeCamera(); hud();
      });
      toast('Hold W to drive · Space = autopilot', '', 3000);
    },
  };
})();
