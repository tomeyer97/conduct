// Cossonay 3D Drive — cockpit: interior frame (A/B-pillars, dashboard, steering wheel) + three live mirrors.
//
// HOW THE MIRRORS WORK
//   One extra, small, hidden Cesium widget (its own WebGL context, same swisstopo terrain / aerial imagery / buildings, coarse
//   detail, no shadows / trees / MSAA). Each pass points its camera backwards from one mirror (rear, left, right), renders, and the
//   result is copied horizontally FLIPPED (a mirror swaps left and right) into that mirror's 2D canvas. One widget for all three
//   mirrors = one tile cache instead of three. Traffic lives in the main viewer, so every nearby TRAFFIC actor gets a stand-in
//   model in the mirror scene (same glTF url, same model matrix each pass).
//   Passes are throttled by SIM.quality: 3/2 = one pass per frame (rear every 2nd frame, each side every 4th), 1 = one pass every
//   2nd frame, 0 = live rear mirror every 3rd frame, side mirrors drawn as a cheap 2D sketch (road + traffic blocks).
//   If the WebGL widget cannot be created, all mirrors use the 2D sketch.
//
// KEYS      C  cycle: cockpit + mirrors -> mirrors only -> off (persisted in localStorage '3d:cockpit')
//           Y  glance at the rear-view mirror (enlarges it at the top centre for 2 s)
//
// API (window.COCKPIT)
//   COCKPIT.lastGlance   { left, right, rear, shoulderLeft, shoulderRight }: performance.now() timestamps (0 = never) of the last
//                        time the learner LOOKED at that mirror (driven by the mouse look = SIM.cameraPose().look / pitchLook): left = look <= -35°, right = look >= +35°, rear = Y key or looking
//                        a little up at the mirror (look -6..26°, pitchLook >= 4°); shoulder checks = look beyond ±100°.
//   COCKPIT.glanced(which, withinMs = 4000) -> bool      e.g. COCKPIT.glanced('left', 5000) before a signal / lane change
//   COCKPIT.onGlance(fn)                                 fn(which, timestamp) once per new glance (when the look enters the zone)
//   COCKPIT.zones        { left, right, rear }: nearest same-direction moving vehicle in that mirror zone as { actor, dist } or null
//   COCKPIT.mode         'full' | 'mirrors' | 'off'      COCKPIT.setMode(mode)
//   COCKPIT.stats        { passMs, passes, live }         (average cost of one mirror pass in ms, passes rendered, WebGL mirrors on)
(() => {
  const MODES = ['full', 'mirrors', 'off'];
  const store = { get(k, d) { try { const v = localStorage.getItem('3d:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
                  set(k, v) { try { localStorage.setItem('3d:' + k, JSON.stringify(v)); } catch {} } };
  const rad = Math.PI / 180, clamp = (v, a, b) => v < a ? a : v > b ? b : v, smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  let SIM, C, S, mode = 'full';
  const glanceFns = [];
  const CK = window.COCKPIT = {
    lastGlance: { left: 0, right: 0, rear: 0, shoulderLeft: 0, shoulderRight: 0 },
    zones: { left: null, right: null, rear: null },
    stats: { passMs: 0, passes: 0, live: false },
    get mode() { return mode; },
    glanced(which, withinMs = 4000) { const t = CK.lastGlance[which]; return !!t && performance.now() - t <= withinMs; },
    onGlance(fn) { if (typeof fn === 'function') glanceFns.push(fn); },
    setMode(m) { if (!MODES.includes(m)) return; mode = m; store.set('cockpit', m); applyMode(); },
  };

  // the three mirrors. yaw/elev: where the mirror sits as seen from the driver's eye (deg; left-hand drive: the left mirror is close).
  // cam: fwd/right/up offset of the mirror camera from the driver's eye (m), turn = degrees towards that side when facing backwards,
  // fov = horizontal field of view, pitch = downward tilt. w/h: size in CSS px at a 1280 px wide window.
  const M = {
    rear:  { w: 330, h: 100, yaw: 9,   fov: 40, turn: 0,   pitch: -2.2, cam: [-2.0, 0.37, 0.05] },
    left:  { w: 214, h: 128, yaw: -66, fov: 30, turn: 13,  pitch: -4,   cam: [-0.3, -0.95, -0.12] },
    right: { w: 184, h: 112, yaw: 66,  fov: 34, turn: -15, pitch: -4,   cam: [-0.3, 1.55, -0.12] },
  };

  // ------------------------------------------------------------------ DOM
  let root, mroot, dash, wheel, pillars = {}, sill, helpAdded = false;
  function build() {
    const css = document.createElement('style'); css.textContent = `
#ck,#ckMir{position:absolute;inset:0;z-index:4;pointer-events:none;overflow:hidden}
#ckMir{z-index:11}
#ck>*,#ckMir>*{position:absolute;left:0;top:0;will-change:transform,opacity}
body.fly #ck,body.ck-off #ck,body.fly #ckMir,body.ck-off #ckMir{display:none}
body.ck-full #car{display:none}
body.ck-mirrors #ck .ckFrame{display:none}
#ckDash{left:-15%!important;top:auto!important;bottom:0;width:130%;height:21vh}
#ckWheel{transform-origin:50% 50%}
.ckPil{height:100%;background:linear-gradient(90deg,#090b0e,#272c35 55%,#12151a)}
#ckPL{clip-path:polygon(46% 0,100% 0,56% 100%,0 100%)}
#ckPR{clip-path:polygon(0 0,54% 0,100% 100%,44% 100%)}
.ckB{background:linear-gradient(90deg,#0b0d10,#20242c 50%,#0b0d10)}
#ckSill{top:auto!important;bottom:0;width:100%;height:17vh;background:linear-gradient(180deg,#2b3039,#14171c 30%,#0a0c0f);border-top:2px solid #454c58}
.ckM{z-index:2;box-sizing:border-box;background:#0d0f13;border:5px solid #15181d;box-shadow:0 0 0 1px #343a45,0 8px 22px rgba(0,0,0,.55);overflow:visible;transition:opacity .12s}
.ckM canvas{display:block;width:100%;height:100%;border-radius:inherit;background:#59636e}
.ckM::after{content:"";position:absolute;inset:0;border-radius:inherit;pointer-events:none;background:linear-gradient(160deg,rgba(255,255,255,.14),transparent 30%,transparent 70%,rgba(0,10,30,.22));box-shadow:inset 0 0 14px rgba(0,0,0,.5)}
#ckMrear{border-radius:16px/22px;transform-origin:50% 0}
#ckMrear::before{content:"";position:absolute;left:50%;top:-17px;width:26px;height:13px;margin-left:-13px;background:linear-gradient(90deg,#0c0e12,#252a32,#0c0e12);border-radius:0 0 6px 6px}
#ckMleft{border-radius:18px 12px 14px 34px/18px 12px 14px 44px}
#ckMright{border-radius:12px 18px 34px 14px/12px 18px 44px 14px}
#ckMleft::before,#ckMright::before{content:"";position:absolute;top:58%;width:46px;height:30px;background:linear-gradient(180deg,#22262e,#0c0e12);z-index:-1}
#ckMleft::before{right:-40px;border-radius:0 10px 14px 0}
#ckMright::before{left:-40px;border-radius:10px 0 0 14px}
.ckIc{position:absolute;top:5px;width:22px;height:22px;border-radius:50%;background:rgba(10,12,16,.72);display:none;place-items:center;z-index:3}
.ckIc svg{width:15px;height:15px;fill:#ffb020}
#ckMleft .ckIc{left:6px}#ckMright .ckIc{right:6px}#ckMrear .ckIc{right:8px}
.ckM.warn .ckIc{display:grid;animation:ckBlink 1s steps(2,jump-none) infinite}
.ckM.hot .ckIc{display:grid;animation:ckBlink .36s steps(2,jump-none) infinite;background:rgba(120,10,12,.85)}
.ckM.hot .ckIc svg{fill:#fff}
.ckM.seen{border-color:#2f7d4f}
.ckM.hot{box-shadow:0 0 0 2px #ff4d4f,0 8px 22px rgba(0,0,0,.55)}
@keyframes ckBlink{from{opacity:1}to{opacity:.25}}
.ckTag{position:absolute;bottom:3px;left:50%;transform:translateX(-50%);font:700 9px/1 system-ui,sans-serif;color:rgba(255,255,255,.55);letter-spacing:.08em;z-index:3;text-shadow:0 1px 2px #000}`;
    document.head.appendChild(css);
    root = document.createElement('div'); root.id = 'ck'; root.setAttribute('aria-hidden', 'true');
    const car = '<svg viewBox="0 0 24 24"><path d="M5 11l1.6-4.6A2 2 0 0 1 8.5 5h7a2 2 0 0 1 1.9 1.4L19 11a2 2 0 0 1 2 2v4h-2v2h-3v-2H8v2H5v-2H3v-4a2 2 0 0 1 2-2zm2.2 0h9.6l-1.2-3.6H8.4zM6.5 15.5a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4zm11 0a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z"/></svg>';
    root.innerHTML = `
<div id="ckPBL" class="ckFrame ckPil ckB"></div><div id="ckPBR" class="ckFrame ckPil ckB"></div>
<div id="ckSill" class="ckFrame"></div>
<svg id="ckDash" class="ckFrame" viewBox="0 0 1300 210" preserveAspectRatio="none">
  <defs>
    <linearGradient id="ckg1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b6470" stop-opacity=".93"/><stop offset=".35" stop-color="#39404a" stop-opacity=".96"/><stop offset="1" stop-color="#1b1f26" stop-opacity=".98"/></linearGradient>
    <linearGradient id="ckg2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1e24"/><stop offset="1" stop-color="#0b0d10"/></linearGradient>
  </defs>
  <path d="M150,210 C170,150 260,92 420,74 C560,60 860,58 1010,72 C1130,84 1200,130 1230,210 Z" fill="url(#ckg1)"/>
  <path d="M190,150 C240,104 320,86 430,78 C570,66 850,64 1000,76 C1090,84 1150,110 1185,150" fill="none" stroke="#aeb7c4" stroke-opacity=".5" stroke-width="2"/>
  <path d="M600,66 C596,110 590,160 580,210 M830,64 C836,110 846,160 860,210" fill="none" stroke="#11141a" stroke-opacity=".35" stroke-width="2"/>
  <path d="M-200,210 L-200,170 C200,148 420,140 650,140 C880,140 1100,148 1500,170 L1500,210 Z" fill="url(#ckg2)"/>
  <path d="M500,210 L500,158 C530,126 770,126 800,158 L800,210 Z" fill="#101317" stroke="#2c323c" stroke-width="2"/>
</svg>
<svg id="ckWheel" class="ckFrame" viewBox="0 0 100 100">
  <circle cx="50" cy="50" r="45" fill="none" stroke="#0b0d10" stroke-width="6.4"/>
  <circle cx="50" cy="50" r="45" fill="none" stroke="#3a414c" stroke-width="1.1" stroke-dasharray="3 5" opacity=".7"/>
  <circle cx="50" cy="50" r="47.6" fill="none" stroke="#59616d" stroke-width=".7" opacity=".8"/>
  <path d="M6,48 L36,46 M94,48 L64,46 M50,64 L50,94" stroke="#0e1014" stroke-width="7" stroke-linecap="round"/>
  <circle cx="50" cy="50" r="15" fill="#14171c" stroke="#2c323c" stroke-width="1"/>
  <rect x="48.6" y="2" width="2.8" height="6.4" fill="#c9ced6" opacity=".8"/>
</svg>
<div id="ckPL" class="ckFrame ckPil"></div><div id="ckPR" class="ckFrame ckPil"></div>`;
    mroot = document.createElement('div'); mroot.id = 'ckMir'; mroot.setAttribute('aria-hidden', 'true');
    mroot.innerHTML = `${['rear', 'left', 'right'].map(k => `<div id="ckM${k}" class="ckM"><canvas></canvas><div class="ckIc">${car}</div></div>`).join('')}`;
    document.body.appendChild(root); document.body.appendChild(mroot);
    const q = s => root.querySelector(s) || mroot.querySelector(s);
    dash = q('#ckDash'); wheel = q('#ckWheel'); sill = q('#ckSill');
    pillars = { L: q('#ckPL'), R: q('#ckPR'), BL: q('#ckPBL'), BR: q('#ckPBR') };
    for (const k in M) { const m = M[k]; m.el = q('#ckM' + k); m.cv = m.el.firstChild; m.ctx = m.cv.getContext('2d', { alpha: false }); m.key = k; m.drawn = false; }
  }
  function applyMode() {
    for (const m of MODES) document.body.classList.toggle('ck-' + m, mode === m);
    if (mode !== 'off' && S && (!S.loading || SIM.warming)) ensureWidget();   // startup: the mirror world (a second Cesium scene) is created after the first view, see CK.warm
  }

  // ------------------------------------------------------------------ the hidden mirror world
  let W = null, wBox = null, wFailed = false, wReady = false, wBld = null; const RW = [384, 144];
  function ensureWidget() {
    if (W || wFailed || !SIM || !SIM.viewer) return;
    try {
      const Q = new URLSearchParams(location.search); if (Q.get('mirrors') === '2d') throw new Error('2D mirrors requested');
      const CH = [5.85, 45.75, 10.6, 47.9];
      wBox = document.createElement('div'); wBox.style.cssText = `position:absolute;left:-4000px;top:0;width:${RW[0]}px;height:${RW[1]}px;pointer-events:none;opacity:0`;
      document.body.appendChild(wBox);
      const credits = document.createElement('div');
      const imagery = new C.UrlTemplateImageryProvider({ url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
        maximumLevel: 19, rectangle: C.Rectangle.fromDegrees(...CH) });
      W = new C.CesiumWidget(wBox, {
        baseLayer: new C.ImageryLayer(imagery, { rectangle: C.Rectangle.fromDegrees(...CH) }),
        terrain: new C.Terrain(C.CesiumTerrainProvider.fromUrl('https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/')),
        useDefaultRenderLoop: false, scene3DOnly: true, skyBox: false, shadows: false, msaaSamples: 1, creditContainer: credits,
        contextOptions: { webgl: { alpha: false, antialias: false, powerPreference: 'low-power' } },
      });
      const sc = W.scene, g = sc.globe;
      // the three mirror cameras take turns in this one scene: without this, Cesium destroys the shader programs the previous mirror used and
      // compiles them again on its next turn (a compile on every pass). Keep them; the set of variants is small and bounded.
      try { sc.context.shaderCache.destroyReleasedShaderPrograms = () => {}; } catch {}
      g.baseColor = C.Color.fromCssColorString('#7d8f6b'); sc.backgroundColor = C.Color.fromCssColorString('#a9c8e8');
      g.depthTestAgainstTerrain = false;   // the mirror terrain is coarser than the main view's: cars must not sink into it
      g.tileCacheSize = 160;
      g.preloadSiblings = false; g.preloadAncestors = true; g.enableLighting = false; g.showGroundAtmosphere = true;
      g.maximumScreenSpaceError = 3; g.loadingDescendantLimit = 8;
      sc.fog.enabled = true; sc.fog.density = 0.0003; sc.fog.minimumBrightness = 0.35; sc.highDynamicRange = false;
      if (sc.sun) sc.sun.show = false; if (sc.moon) sc.moon.show = false;
      sc.screenSpaceCameraController.enableInputs = false;
      W.clock.currentTime = C.JulianDate.clone(SIM.viewer.clock.currentTime); W.clock.shouldAnimate = false;
      W.useBrowserRecommendedResolution = true; W.resolutionScale = 1;
      sc.renderError.addEventListener((s, e) => { console.warn('cockpit: mirror render error, falling back to 2D mirrors', e); wFailed = true; });
      sc.camera.frustum.near = 0.4; sc.camera.frustum.far = 6000;
      C.Cesium3DTileset.fromUrl('https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json',
        { maximumScreenSpaceError: 6, dynamicScreenSpaceError: true, cacheBytes: 64e6, maximumCacheOverflowBytes: 32e6 })
        .then(t => { if (W) { wBld = t; sc.primitives.add(t); wQuality = -1; } }).catch(e => console.warn('cockpit: mirror buildings failed', e));
      wReady = true; CK.stats.live = true; CK._widget = W; CK._twins = twins; CK._M = M;
    } catch (e) { console.warn('cockpit: live mirrors unavailable, using 2D mirrors:', e && e.message || e); wFailed = true; W = null; CK.stats.live = false; }
  }
  let wQuality = -1;
  function tuneWidget() {   // follow the quality governor
    const q = SIM.quality; if (q === wQuality || !W) return; wQuality = q;
    const s = q >= 2 ? 1 : 0.75; wBox.style.width = Math.round(RW[0] * s) + 'px'; wBox.style.height = Math.round(RW[1] * s) + 'px';
    W.scene.globe.maximumScreenSpaceError = [5, 4, 3, 2.5][q];
    if (wBld) { wBld.maximumScreenSpaceError = [16, 10, 6, 5][q]; wBld.show = q > 0; }
  }

  // stand-ins for the traffic: one model per nearby actor, same url + matrix as the main viewer's
  const twins = new Map(), twinPool = new Map(); let twinLoading = 0;
  function twinFree(t) { t.dead = true; if (t.m) { t.m.show = false; let f = twinPool.get(t.url); if (!f) twinPool.set(t.url, f = []); f.push(t.m); t.m = null; } }
  function twinGet(url) {
    const t = { url, m: null, dead: false }, f = twinPool.get(url);
    if (f && f.length) { t.m = f.pop(); return t; }
    if (twinLoading >= 3) return null; twinLoading++;
    C.Model.fromGltfAsync({ url, shadows: C.ShadowMode.DISABLED, allowPicking: false, show: false, incrementallyLoadTextures: false })
      .then(m => { twinLoading--; if (!W) return; W.scene.primitives.add(m); t.m = m; if (t.dead) twinFree(t); })
      .catch(e => { twinLoading--; t.failed = true; console.warn('cockpit: mirror model failed', e && e.message || e); });
    return t;
  }
  const seen = new Set();
  function syncTwins(pose) {
    const A = (window.TRAFFIC && window.TRAFFIC.actors) || []; seen.clear();
    const p = pose.position;
    for (let k = 0; k < A.length; k++) { const a = A[k], m = a.model; if (!m || a.removed || !m.show || !m._url) continue;
      const mm = m.modelMatrix, dx = mm[12] - p.x, dy = mm[13] - p.y, dz = mm[14] - p.z; if (dx * dx + dy * dy + dz * dz > 320 * 320) continue;
      let t = twins.get(a); if (t && t.url !== m._url) { twinFree(t); t = null; twins.delete(a); }
      if (!t) { t = twinGet(m._url); if (!t) continue; twins.set(a, t); }
      seen.add(a); const tm = t.m; if (!tm) continue;
      C.Matrix4.clone(mm, tm.modelMatrix); tm.scale = m.scale; tm.show = true;
      if (m.colorBlendAmount > 0 && m.color) { tm.color = m.color; tm.colorBlendMode = m.colorBlendMode; tm.colorBlendAmount = m.colorBlendAmount; } else if (tm.colorBlendAmount) tm.colorBlendAmount = 0;
    }
    for (const [a, t] of twins) if (!seen.has(a)) { twinFree(t); twins.delete(a); }
  }

  // ------------------------------------------------------------------ mirror passes
  let backPitch = 0;
  function backSlope(pose, dt) {   // the road behind rises/falls: tilt the mirror cameras with it
    let g1; const gEye = pose.height - (S.eye || 1.22), B = 22;
    try {
      if (!S.offRoute && !SIM.poseProvider && SIM.route && SIM.d > B) { const p = SIM.pointAt(SIM.d - B); g1 = SIM.groundAt(p[0], p[1], SIM.route, SIM.d - B); }
      else { const h = (pose.carHeading + 180) * rad; g1 = SIM.groundAt(pose.lon + Math.sin(h) * B / (111320 * Math.cos(pose.lat * rad)), pose.lat + Math.cos(h) * B / 110540); }
    } catch { g1 = gEye; }
    const t = clamp(Math.atan2(g1 - gEye, B) / rad, -9, 9); backPitch += (t - backPitch) * Math.min(1, dt * 3);
  }
  function camFor(m, pose, out) {
    const H = pose.carHeading * rad, sh = Math.sin(H), ch = Math.cos(H), [f, r, u] = m.cam;
    out.lon = pose.lon + (sh * f + ch * r) / (111320 * Math.cos(pose.lat * rad)); out.lat = pose.lat + (ch * f - sh * r) / 110540;
    out.h = pose.height + u; out.heading = pose.carHeading + 180 + m.turn; out.pitch = m.pitch + backPitch * 0.9; return out;
  }
  const cs = {};
  function sizeCanvas(m, w, h) { const dpr = Math.min(devicePixelRatio || 1, 1.5), cw = Math.round(w * dpr), chh = Math.round(h * dpr); if (m.cv.width !== cw || m.cv.height !== chh) { m.cv.width = cw; m.cv.height = chh; m.drawn = false; } }
  // our own car in the mirror: the flank in the side mirrors, the rear window frame in the centre mirror
  function ownCar(m) {
    const x = m.ctx, w = m.cv.width, h = m.cv.height;
    if (m.key === 'rear') {
      x.fillStyle = 'rgba(12,14,18,.9)'; x.beginPath(); x.moveTo(0, h); x.lineTo(0, h * 0.86); x.quadraticCurveTo(w / 2, h * 0.8, w, h * 0.86); x.lineTo(w, h); x.fill();
      for (const cx of [0.17, 0.83]) { x.beginPath(); x.ellipse(w * cx, h * 0.98, w * 0.06, h * 0.24, 0, Math.PI, 0); x.fill(); }
      return;
    }
    const s = m.key === 'left' ? 1 : -1, X = t => m.key === 'left' ? w * (1 - t) : w * t;   // t = 0 at the car side of the mirror
    const g = x.createLinearGradient(X(0.2), 0, X(0), 0); g.addColorStop(0, '#59616d'); g.addColorStop(0.5, '#3b424c'); g.addColorStop(1, '#1d2127');
    x.fillStyle = g; x.beginPath(); x.moveTo(X(0), h * 0.3); x.quadraticCurveTo(X(0.1), h * 0.36, X(0.13), h * 0.52); x.quadraticCurveTo(X(0.2), h * 0.8, X(0.23), h); x.lineTo(X(0), h); x.fill();
    x.strokeStyle = 'rgba(190,198,210,.55)'; x.lineWidth = Math.max(1, w / 200); x.beginPath(); x.moveTo(X(0.02), h * 0.33); x.quadraticCurveTo(X(0.1), h * 0.38, X(0.13), h * 0.52); x.stroke(); void s;
  }
  function pass(m, pose) {
    const t0 = performance.now(), c = camFor(m, pose, cs), cam = W.scene.camera;
    cam.setView({ destination: C.Cartesian3.fromDegrees(c.lon, c.lat, c.h), orientation: { heading: c.heading * rad, pitch: c.pitch * rad, roll: 0 } });
    cam.frustum.fov = m.fov * rad; cam.frustum.aspectRatio = m.w / m.h;
    W.render();
    cam.frustum.aspectRatio = m.w / m.h;   // (a resize inside render() resets it)
    const x = m.ctx, cw = m.cv.width, chh = m.cv.height;
    x.setTransform(-1, 0, 0, 1, cw, 0); x.imageSmoothingQuality = 'medium';
    x.drawImage(W.canvas, 0, 0, W.canvas.width, W.canvas.height, 0, 0, cw, chh);
    x.setTransform(1, 0, 0, 1, 0, 0); ownCar(m); m.drawn = true;
    const ms = performance.now() - t0; CK.stats.passes++; CK.stats.passMs += (ms - CK.stats.passMs) * (CK.stats.passes < 5 ? 0.5 : 0.08);
  }
  // cheap 2D sketch of a mirror view (quality 0 side mirrors, or no WebGL): sky, ground, the road behind, traffic as blocks
  function rel(a, pose) { const ll = a.lonlat, dx = (ll[0] - pose.lon) * 111320 * Math.cos(pose.lat * rad), dy = (ll[1] - pose.lat) * 110540, H = pose.carHeading * rad;
    return [dx * Math.sin(H) + dy * Math.cos(H), dx * Math.cos(H) - dy * Math.sin(H)]; }   // [metres ahead, metres to the right] of the driver
  function sketch(m, pose) {
    const x = m.ctx, w = m.cv.width, h = m.cv.height, hz = h * (0.42 + (m.pitch + backPitch) * -0.02), k = w / (m.fov * rad);
    let g = x.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, '#7fa6d6'); g.addColorStop(1, '#cfdbe6'); x.fillStyle = g; x.fillRect(0, 0, w, hz);
    g = x.createLinearGradient(0, hz, 0, h); g.addColorStop(0, '#8a9a7c'); g.addColorStop(1, '#5f6f55'); x.fillStyle = g; x.fillRect(0, hz, w, h - hz);
    // mirrored screen x of a point `f` m ahead (negative = behind) and `r` m to the right; null if not behind the mirror
    const [cf, cr, cu] = m.cam, eye = (S.eye || 1.22) + cu;
    const prj = (f, r, up) => { const b = cf - f, lat = r - cr; if (b < 1) return null; const phi = Math.atan2(lat, b) + m.turn * rad; return [w / 2 + phi * k, hz + (eye - up) / b * k, b]; };
    const lane = 0.37, roadL = prj(-3, lane - 4.6, 0), roadR = prj(-3, lane + 1.7, 0), far = prj(-300, lane - 1.4, 0);
    if (roadL && roadR && far) { x.fillStyle = '#4b4f55'; x.beginPath(); x.moveTo(roadL[0], roadL[1]); x.lineTo(roadR[0], roadR[1]); x.lineTo(far[0] + 2, far[1]); x.lineTo(far[0] - 2, far[1]); x.fill();
      const c0 = prj(-3, lane - 1.6, 0); x.strokeStyle = 'rgba(255,255,255,.7)'; x.setLineDash([h * 0.08, h * 0.08]); x.lineWidth = 1.5; x.beginPath(); x.moveTo(c0[0], c0[1]); x.lineTo(far[0], far[1]); x.stroke(); x.setLineDash([]); }
    const A = ((window.TRAFFIC && window.TRAFFIC.actors) || []).filter(a => !a.removed && a.model).map(a => [a, rel(a, pose)]).filter(o => o[1][0] < cf - 1 && o[1][0] > -160).sort((p, q) => p[1][0] - q[1][0]);
    for (const [a, [f, r]] of A) { const p = prj(f, r, 0); if (!p || p[0] < -w * 0.3 || p[0] > w * 1.3) continue;
      const ww = (a.hw || 0.9) * 2 * k / p[2], hh = (a.kind === 'ped' || a.kind === 'bike' ? 1.7 : a.kind === 'bus' || a.kind === 'truck' ? 3 : 1.45) * k / p[2];
      x.fillStyle = typeof a.color === 'string' ? a.color : '#c8ccd2'; x.strokeStyle = '#111'; x.lineWidth = 1;
      x.beginPath(); x.roundRect(p[0] - ww / 2, p[1] - hh, ww, hh, Math.min(ww, hh) * 0.18); x.fill(); x.stroke();
      if (ww > 8 && a.kind !== 'ped' && a.kind !== 'bike') { x.fillStyle = 'rgba(20,30,40,.8)'; x.fillRect(p[0] - ww * 0.38, p[1] - hh * 0.88, ww * 0.76, hh * 0.32); x.fillStyle = '#fff6c8'; x.fillRect(p[0] - ww * 0.46, p[1] - hh * 0.42, ww * 0.16, hh * 0.13); x.fillRect(p[0] + ww * 0.3, p[1] - hh * 0.42, ww * 0.16, hh * 0.13); } }
    ownCar(m); m.drawn = true;
  }

  // ------------------------------------------------------------------ blind-spot zones (same-direction moving traffic)
  function zones(pose) {
    const A = (window.TRAFFIC && window.TRAFFIC.actors) || [], H = pose.carHeading * rad, sh = Math.sin(H), ch = Math.cos(H), z = { left: null, right: null, rear: null };
    for (let k = 0; k < A.length; k++) { const a = A[k]; if (a.removed || a.blocked || !a.model || a.kind === 'ped') continue;
      if ((a._v || 0) < 0.5 || a.hx * sh + a.hy * ch < 0.35) continue;   // parked / oncoming / crossing: not a mirror hazard
      const [f, r] = rel(a, pose), front = f + (a.hl || 2);   // front bumper relative to the driver's eye
      let key = null;
      if (r < -1.1 && r > -6.5 && front > -45 && f < 1.5) key = 'left';
      else if (r > 1.3 && r < 5.2 && front > -30 && f < 1.5) key = 'right';
      else if (r >= -1.1 && r <= 1.3 && front < -1.5 && front > -45) key = 'rear';
      if (!key) continue; const dist = Math.max(0, -front); if (!z[key] || dist < z[key].dist) z[key] = { actor: a, dist }; }
    CK.zones = z;
    for (const k in M) { const e = M[k].el, o = z[k]; e.classList.toggle('warn', !!o && !(k !== 'rear' && o.dist < 9)); e.classList.toggle('hot', !!o && k !== 'rear' && o.dist < 9); }
  }

  // ------------------------------------------------------------------ glances
  const inZone = {}; let rearUntil = 0;
  function mark(which, on) { if (on) { const t = performance.now(); CK.lastGlance[which] = t; if (!inZone[which]) for (const fn of glanceFns) try { fn(which, t); } catch (e) { console.error(e); } } inZone[which] = on; const m = M[which]; if (m && m.el) m.el.classList.toggle('seen', on); }
  function glances(pose) {
    if (S.mode !== 'drive') return; const l = pose.look, p = pose.pitchLook || 0;
    mark('left', l <= -35 && l > -100); mark('right', l >= 35 && l < 100); mark('shoulderLeft', l <= -100); mark('shoulderRight', l >= 100);
    mark('rear', performance.now() < rearUntil || (mode !== 'off' && l >= -6 && l <= 26 && p >= 4));
  }

  // ------------------------------------------------------------------ layout: where everything is on screen for the current look
  let steer = 0, lastH = null, scenW = 0, layT = 0;
  const T = (e, x, y, extra = '') => { e.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)${extra}`; };
  function layout(pose, dt) {
    const Wd = innerWidth, Hd = innerHeight, fr = SIM.viewer.camera.frustum, asp = Wd / Hd;
    const kx = (asp >= 1 ? Wd : Hd) / 2 / Math.tan((fr.fov || 75 * rad) / 2);   // px per unit tangent
    const look = pose.look || 0, pl = pose.pitchLook || 0, u = Math.min(Wd, Hd * 1.78), sc = clamp(u / 1280, 0.62, 1.3);
    const px = yaw => Wd / 2 + kx * Math.tan(clamp(yaw - look, -80, 80) * rad);
    const vis = yaw => 1 - smooth((Math.abs(yaw - look) - 76) / 12);
    const dy = kx * Math.tan(pl * rad);   // look up: the car moves down the screen
    layT -= dt; if (layT <= 0) { layT = 0.5; const sn = document.getElementById('scen'); scenW = sn && sn.offsetWidth && sn.offsetHeight > 60 ? sn.offsetWidth + 12 : 0; }
    // mirrors
    const now = performance.now(), big = now < rearUntil;
    for (const k in M) { const m = M[k], w = Math.round(m.w * sc), h = Math.round(m.h * sc); if (m.pw !== w) { m.pw = w; m.el.style.width = w + 'px'; m.el.style.height = h + 'px'; sizeCanvas(m, w, h); }
      let x, y, o = vis(m.yaw), ex = '';
      if (k === 'rear') { x = px(m.yaw) - w / 2; y = 80 + dy; if (big) { x = Wd / 2 - w / 2; y = 80; o = 1; ex = ' scale(1.75)'; } }
      else { const lo = 12, hi = Wd - w - 12 - (k === 'right' ? scenW : 0); x = clamp(px(m.yaw) - w / 2, lo, Math.max(lo, hi)); y = Hd - h - Math.round(150 * Math.min(1, Hd / 720)) + clamp(dy, -60, 200); }
      T(m.el, x, y, ex); m.el.style.opacity = o.toFixed(2); m.el.style.zIndex = big && k === 'rear' ? 3 : ''; m.vis = o > 0.02; }
    if (mode !== 'full') return;
    // dashboard + bonnet: slides away as the head turns
    const dx = -kx * Math.tan(clamp(look, -70, 70) * rad), away = Math.abs(look), fade = 1 - smooth((away - 35) / 40);
    T(dash, dx, dy * 0.9 + away * 0.6); dash.style.opacity = fade.toFixed(2);
    // steering wheel: turns with the road (yaw rate / speed -> front wheel angle -> steering ratio 15)
    let tgt = 0; const v = SIM.v || 0;
    if (SIM.poseProvider) { if (lastH != null && v > 0.7 && dt > 0) { const dh = ((pose.carHeading - lastH + 540) % 360) - 180; tgt = Math.atan(2.6 * (dh * rad / dt) / v) / rad * 15; } }
    else try { tgt = Math.atan(2.6 * SIM.curvatureAt(SIM.d)) / rad * 15; } catch {}
    lastH = pose.carHeading; steer += (clamp(tgt, -400, 400) - steer) * Math.min(1, dt * 5);
    const D = 0.4 * u; if (wheel._d !== D) { wheel._d = D; wheel.style.width = wheel.style.height = D + 'px'; }
    T(wheel, Wd / 2 - D / 2 + dx, Hd + 0.105 * u - D / 2 + dy * 0.9 + away * 0.6, ` rotate(${steer.toFixed(1)}deg)`); wheel.style.opacity = fade.toFixed(2);
    // pillars
    const pil = (e, yaw, wf) => { const w = wf * u; if (e._w !== w) { e._w = w; e.style.width = w + 'px'; } T(e, px(yaw) - w / 2, 0); e.style.opacity = vis(yaw).toFixed(2); };
    pil(pillars.L, -41, 0.105); pil(pillars.R, 55, 0.08); pil(pillars.BL, -118, 0.15); pil(pillars.BR, 118, 0.13);
    // door top under the side windows
    const so = smooth((away - 38) / 34); sill.style.opacity = so.toFixed(2); if (so > 0) T(sill, 0, clamp(dy, -40, 200));
  }

  // ------------------------------------------------------------------ frame loop
  let frame = 0, lastT = 0, zoneT = 0, lastPass = { rear: -1e9, left: -1e9, right: -1e9 };
  const ORDER = ['rear', 'left', 'rear', 'right'];
  function after() {
    const now = performance.now(), dt = Math.min(0.1, (now - lastT) / 1000 || 0.016); lastT = now;
    const pose = SIM.cameraPose(); if (!pose || !S) return;
    glances(pose);
    if (mode === 'off' || S.mode !== 'drive') return;
    layout(pose, dt); backSlope(pose, dt);
    zoneT -= dt; if (zoneT <= 0) { zoneT = 0.12; zones(pose); }
    if ((S.loading && !SIM.warming) || document.hidden) return;   // SIM.warming: the last boot step renders the mirrors under the loading screen (shaders, first tiles)
    if (!W && !wFailed && mode !== 'off') ensureWidget();
    frame++;
    const q = SIM.quality, live = W && wReady && !wFailed, big = now < rearUntil;
    if (!live) { if (frame % 3 === 0) for (const k in M) if (M[k].vis) sketch(M[k], pose); return; }
    tuneWidget();
    if (q === 0) { if (frame % 6 === 1) { if (M.left.vis) sketch(M.left, pose); if (M.right.vis) sketch(M.right, pose); } }
    // perf run: mirror passes on a time budget (~15/s at q3, ~8/s at q2, ~5/s below) instead of one per frame
    const tPass = performance.now(), gapMs = q >= 3 ? 66 : q === 2 ? 125 : 200; if (!big && !SIM.warming && tPass - (CK._lastPass || 0) < gapMs) return;   // (warm-up under the loading screen: one pass per frame) CK._lastPass = tPass;
    // pick the mirror for this pass: the usual round-robin, skipping mirrors that are out of view; never-drawn ones first
    let pick = null; const seq = q === 0 ? ['rear'] : ORDER, n = CK.stats.passes | 0;   // (was `frame / every`: `every` no longer exists since the passes are time-budgeted; the ReferenceError stopped all live mirrors)
    for (let i = 0; i < seq.length && !pick; i++) { const m = M[seq[(n + i) % seq.length]]; if (m.vis || !m.drawn) pick = m; }
    if (big && frame % 2) pick = M.rear;
    if (!pick) return;
    if (SIM.warming) warmN++;
    try { syncTwins(pose); pass(pick, pose); lastPass[pick.key] = now; } catch (e) { console.warn('cockpit: mirror pass failed, switching to 2D mirrors', e); wFailed = true; CK.stats.live = false; }
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return; const k = e.key.toLowerCase();
    const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
    if (k === 'c') { CK.setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
      SIM.toast({ full: 'Cockpit + mirrors', mirrors: 'Mirrors only', off: 'Cockpit and mirrors off' }[mode] + ' · C to change', '', 1500); }
    else if (k === 'y' && S.mode === 'drive') { rearUntil = performance.now() + 2000; mark('rear', true); }
  }

  // boot: create the mirror world and say when its first passes are through (core.js keeps the loading screen up meanwhile, with a time cap)
  let warmN = 0;
  CK.warm = () => { if (mode !== 'off') ensureWidget(); };
  CK.warmBusy = () => { if (mode === 'off' || !W || wFailed || !wReady) return false; try { return warmN < 9 || !W.scene.globe.tilesLoaded; } catch { return false; } };
  CK.init = async sim => {
    SIM = sim; C = SIM.Cesium; S = SIM.state;
    const Q = new URLSearchParams(location.search);
    mode = MODES.includes(Q.get('cockpit')) ? Q.get('cockpit') : store.get('cockpit', 'full'); if (!MODES.includes(mode)) mode = 'full';
    build(); applyMode();
    SIM.onAfterRender(after); addEventListener('keydown', onKey);
    const help = document.getElementById('help');
    if (help && !helpAdded) { helpAdded = true; help.insertAdjacentHTML('beforeend', '<br><b>Mirrors</b>: move the mouse left / right to check the side mirrors, a little up and right for the rear mirror (or <kbd>Y</kbd>) · <kbd>C</kbd> cockpit on/off'); }
  };
})();
