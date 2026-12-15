// Cockpit for the Three.js renderer: interior frame (A/B-pillars, dashboard, steering wheel) + three live mirrors.
// A port of ../cockpit.js (which needs a second Cesium widget and is therefore not loaded on next.html). Same DOM, CSS, keys, modes and
// window.COCKPIT API; only the "mirror world" is new:
//
// HOW THE MIRRORS WORK HERE (live mode, since 2026-12: every mirror, every frame)
//   Each visible mirror is rendered EVERY frame with its own camera into a small off-screen target (no post-processing, the main frame's shadow
//   map, far tree cells hidden) and drawn straight into the main canvas at the place where the mirror's DOM frame sits: tone-mapped, flipped
//   left-right, cut to the frame's rounded corners. Nothing is read back to the CPU, so the picture is as fresh as the windscreen view. The DOM
//   element keeps the frame, the gloss and our own car's flank / rear window (a transparent 2D canvas over the picture). When frames get long
//   the side mirrors take turns (and below ~25 fps the rear one every second frame); a skipped mirror shows its previous picture.
//   The text below describes the older budgeted read-back design; of it only the 2D sketch fallback (?mirrors=2d, or a failed pass) is still used.
// HOW THE MIRRORS WORKED BEFORE
//   The mirrors show the SAME scene as the main view (same traffic, pedestrians, weather, fog, lamps), rendered with one extra camera per
//   pass into a small off-screen target: no post-processing (no AO, bloom, weather pass), no shadow-map update (the main frame's shadow map
//   is reused), far tree cells hidden. A tiny full-screen pass tone-maps the picture and flips it left-right (a mirror swaps sides); the
//   8-bit result is read back through a pixel-pack buffer a frame or two later (no pipeline stall) into the mirror's 2D canvas, where our own car's flank / rear
//   window frame is drawn over it. Being ordinary DOM canvases, the mirrors sit above the HUD exactly like the old ones.
//   Passes are on a budget (api.quality): 3 = ~15 passes/s and at most every 4th frame, 2 = ~8/s (6th frame), 1 = ~5/s (8th frame),
//   round-robin rear, left, rear, right, skipping mirrors
//   that are out of view; 0 = live rear mirror only (~5/s), side mirrors drawn as the old cheap 2D sketch (road + traffic blocks).
//   ?mirrors=2d forces the sketch for all three (also the fallback when a pass fails).
//
// KEYS      C  cycle: cockpit + mirrors -> mirrors only -> off (persisted in localStorage '3d:cockpit'; ?cockpit=full|mirrors|off)
//           Y  glance at the rear-view mirror (enlarges it at the top centre for 2 s)
//
// API (window.COCKPIT), unchanged: lastGlance, glanced(which, withinMs), onGlance(fn), zones, mode, setMode(mode), stats { passMs, passes, live },
//   warm(), warmBusy(), init(sim) (called by core.js like every other module).
import * as THREE from 'three';

export function install(api) {
  const { scene, renderer } = api;
  const Q = new URLSearchParams(location.search);
  const MODES = ['full', 'mirrors', 'off'];
  const store = { get(k, d) { try { const v = localStorage.getItem('3d:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
                  set(k, v) { try { localStorage.setItem('3d:' + k, JSON.stringify(v)); } catch {} } };
  const rad = Math.PI / 180, clamp = (v, a, b) => v < a ? a : v > b ? b : v, smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  let SIM, S, mode = 'full';
  const glanceFns = [];
  const CK = window.COCKPIT = {
    lastGlance: { left: 0, right: 0, rear: 0, shoulderLeft: 0, shoulderRight: 0 },
    zones: { left: null, right: null, rear: null },
    stats: { passMs: 0, passes: 0, live: false },
    get mode() { return mode; },
    glanced(which, withinMs = 4000) { const t = CK.lastGlance[which]; return !!t && performance.now() - t <= withinMs; },
    onGlance(fn) { if (typeof fn === 'function') glanceFns.push(fn); },
    setMode(m) { if (!MODES.includes(m)) return; mode = m; store.set('cockpit', m); applyMode(); },
    warm() {}, warmBusy: () => false,
  };

  // the three mirrors (numbers from cockpit.js). yaw: where the mirror sits as seen from the driver's eye (deg; left-hand drive).
  // cam: fwd/right/up offset of the mirror camera from the driver's eye (m), turn = degrees towards that side when facing backwards,
  // fov = horizontal field of view, pitch = downward tilt. w/h: size in CSS px at a 1280 px wide window.
  const M = {
    rear:  { w: 330, h: 100, yaw: 9,   fov: 40, turn: 0,   pitch: -2.2, cam: [-2.0, 0.37, 0.05], rr: [[11, 17], [11, 17], [11, 17], [11, 17]] },   // rr: corner radii of the glass in CSS px (tl, tr, br, bl), from the CSS below minus the 5 px frame
    left:  { w: 214, h: 128, yaw: -66, fov: 30, turn: 13,  pitch: -4,   cam: [-0.3, -0.95, -0.12], rr: [[13, 13], [7, 7], [9, 9], [29, 39]] },
    right: { w: 184, h: 112, yaw: 66,  fov: 34, turn: -15, pitch: -4,   cam: [-0.3, 1.55, -0.12], rr: [[7, 7], [13, 13], [29, 39], [9, 9]] },
  };

  // ------------------------------------------------------------------ DOM (as cockpit.js)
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
.ckM.gl{background:transparent}.ckM.gl canvas{background:transparent}
#ckMir .ckM canvas{filter:none}
body[data-wx=heavy] #ckMir .ckM canvas{filter:blur(.5px)}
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
@keyframes ckBlink{from{opacity:1}to{opacity:.25}}`;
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
    for (const k in M) { const m = M[k]; m.el = q('#ckM' + k); m.cv = m.el.firstChild; m.ctx = m.cv.getContext('2d'); m.key = k; m.drawn = false; }
  }
  function applyMode() { for (const m of MODES) document.body.classList.toggle('ck-' + m, mode === m); }

  // ------------------------------------------------------------------ the mirror passes (Three.js)
  let failed = Q.get('mirrors') === '2d', dirs = null;
  const mcam = new THREE.PerspectiveCamera(20, 3, 0.35, 130000); mcam.rotation.order = 'YXZ';
  // tone-map (ACES like the main view) + grade + flip: linear HDR target -> 8-bit, row 0 = top of the picture, left and right swapped
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quadScene = new THREE.Scene();
  const quadMat = new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, toneMapped: false,
    transparent: true,
    uniforms: { tMap: { value: null }, uExp: { value: 1 }, uSat: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) }, uSize: { value: new THREE.Vector2(100, 100) }, uRx: { value: new THREE.Vector4() }, uRy: { value: new THREE.Vector4() }, uA: { value: 1 } },
    vertexShader: 'varying vec2 vUv, vP; void main(){ vUv = vec2(1. - uv.x, uv.y); vP = uv; gl_Position = vec4(position.xy, 0., 1.); }',   // left and right swapped (a mirror); vP = position on the glass, y up
    fragmentShader: `uniform sampler2D tMap; uniform float uExp, uSat, uA; uniform vec3 uTint; uniform vec2 uSize; uniform vec4 uRx, uRy; varying vec2 vUv, vP;
      float corner(vec2 q, float rx, float ry){ if (q.x >= rx || q.y >= ry) return 1.; vec2 e = (vec2(rx, ry) - q) / vec2(rx, ry); return clamp((1. - length(e)) * min(rx, ry) + .5, 0., 1.); }   // q = px from that corner; elliptical corner, 1 px soft edge
      vec3 fit(vec3 v){ vec3 a = v * (v + .0245786) - .000090537, b = v * (.983729 * v + .4329510) + .238081; return a / b; }
      void main(){ vec3 c = max(texture2D(tMap, vUv).rgb, 0.) * uExp / .6;
        c = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777) * c; c = fit(c);
        c = clamp(mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602) * c, 0., 1.);
        c = pow(c, vec3(1. / 2.2)); float l = dot(c, vec3(.2126, .7152, .0722));
        c = mix(vec3(l), c, 1.1 * uSat) * uTint; c = c * c * (3. - 2. * c) * .35 + c * .65;
        vec2 d = vUv - .5; c *= (1. - dot(d, d) * .35) * vec3(.93, .95, .97);   // mirror glass: a touch darker and cooler than the windscreen view
        vec2 p = vec2(vP.x, 1. - vP.y) * uSize, o = uSize - p;   // px from the top-left / bottom-right corner of the glass
        float m = corner(p, uRx.x, uRy.x) * corner(vec2(o.x, p.y), uRx.y, uRy.y) * corner(o, uRx.z, uRy.z) * corner(vec2(p.x, o.y), uRx.w, uRy.w);
        gl_FragColor = vec4(c, m * uA); }` });
  quadScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), quadMat));
  let trees = null; const hidden = [], tv = new THREE.Vector3();
  function target(m) {   // off-screen target the size of the mirror's canvas
    const w = m.cv.width, h = m.cv.height, ms = api.quality >= 2 ? 4 : 0;
    if (m.rt && m.rt.w === w && m.rt.h === h && m.rt.ms === ms) return m.rt;
    if (m.rt) m.rt.hdr.dispose();
    return m.rt = { w, h, ms, hdr: new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: ms }), has: false };
  }
  function localDirs(pose) {   // unit vectors of true east / north in the local world (x east, z south)
    const sh = api.shim, a = sh.toLocal(pose.lon, pose.lat), e = sh.toLocal(pose.lon + 1e-4, pose.lat), n = sh.toLocal(pose.lon, pose.lat + 1e-4);
    const le = Math.hypot(e[0] - a[0], e[1] - a[1]), ln = Math.hypot(n[0] - a[0], n[1] - a[1]);
    dirs = { ex: (e[0] - a[0]) / le, ez: (e[1] - a[1]) / le, nx: (n[0] - a[0]) / ln, nz: (n[1] - a[1]) / ln };
  }
  function placeCam(m, pose) {
    if (!dirs) localDirs(pose);
    const H = pose.carHeading * rad, sh = Math.sin(H), ch = Math.cos(H), [f, r, u] = m.cam, p = api.shim.toLocal(pose.lon, pose.lat);
    const east = sh * f + ch * r, north = ch * f - sh * r;
    mcam.position.set(p[0] + east * dirs.ex + north * dirs.nx, pose.height + u, p[1] + east * dirs.ez + north * dirs.nz);
    const hd = (pose.carHeading + 180 + m.turn) * rad, fx = Math.sin(hd) * dirs.ex + Math.cos(hd) * dirs.nx, fz = Math.sin(hd) * dirs.ez + Math.cos(hd) * dirs.nz;
    mcam.rotation.set((m.pitch + backPitch * 0.9) * rad, Math.atan2(-fx, -fz), 0);
    mcam.aspect = m.w / m.h; mcam.fov = 2 * Math.atan(Math.tan(m.fov * rad / 2) / mcam.aspect) / rad; mcam.updateProjectionMatrix(); mcam.updateMatrixWorld(true);
  }
  function pass(m, pose) {   // the scene as this mirror sees it -> its off-screen target
    const t0 = performance.now(), rt = target(m);
    placeCam(m, pose);
    // culling: tree cells further than a couple of hundred metres are not drawn in the mirrors (everything else is merged geometry: one draw each)
    if (!trees) { trees = []; scene.traverse(o => { if (o.isInstancedMesh && o.geometry) { if (!o.boundingSphere) o.computeBoundingSphere(); trees.push(o); } }); }
    const far = [140, 180, 260, 360][api.quality] || 220; hidden.length = 0;
    for (const o of trees) { if (!o.visible) continue; const bs = o.boundingSphere; if (bs && tv.copy(bs.center).applyMatrix4(o.matrixWorld).distanceTo(mcam.position) - bs.radius > far) { o.visible = false; hidden.push(o); } }
    const sm = renderer.shadowMap, au = sm.autoUpdate, prev = renderer.getRenderTarget();
    sm.autoUpdate = false;   // reuse the shadow map of the main frame
    try { renderer.setRenderTarget(rt.hdr); renderer.clear(); renderer.render(scene, mcam); rt.has = true; }
    finally { renderer.setRenderTarget(prev); sm.autoUpdate = au; for (const o of hidden) o.visible = true; }
    const ms = performance.now() - t0; CK.stats.passes++; CK.stats.passMs += (ms - CK.stats.passMs) * (CK.stats.passes < 5 ? 0.5 : 0.08);
  }
  // the mirror's picture -> the main canvas, exactly where the glass of its DOM frame is (m.gx, m.gy, m.gw, m.gh in CSS px, set by layout())
  const vp0 = new THREE.Vector4(), sc0 = new THREE.Vector4();
  function show(m) {
    const rt = m.rt; if (!rt || !rt.has || !(m.ga > 0.01)) return; const Hd = innerHeight, U = quadMat.uniforms, wx = window.WXN && window.WXN.vis, k = m.gk || 1;
    U.tMap.value = rt.hdr.texture; U.uExp.value = renderer.toneMappingExposure; U.uSat.value = wx ? 0.3 + 0.7 * wx.sat : 1;
    U.uTint.value.set(1 - 0.1 * (wx ? wx.dusk : 0), 1 - 0.04 * (wx ? wx.dusk : 0), 1 + 0.06 * (wx ? wx.dusk : 0));
    U.uSize.value.set(m.gw, m.gh); U.uRx.value.set(m.rr[0][0] * k, m.rr[1][0] * k, m.rr[2][0] * k, m.rr[3][0] * k); U.uRy.value.set(m.rr[0][1] * k, m.rr[1][1] * k, m.rr[2][1] * k, m.rr[3][1] * k); U.uA.value = m.ga;
    const ac = renderer.autoClear, st = renderer.getScissorTest(); renderer.getViewport(vp0); renderer.getScissor(sc0);
    try { renderer.setRenderTarget(null); renderer.autoClear = false; renderer.setViewport(m.gx, Hd - m.gy - m.gh, m.gw, m.gh); renderer.setScissor(m.gx, Hd - m.gy - m.gh, m.gw, m.gh); renderer.setScissorTest(true); renderer.render(quadScene, quadCam); }
    finally { renderer.autoClear = ac; renderer.setScissorTest(st); renderer.setViewport(vp0); renderer.setScissor(sc0); }
  }

  let backPitch = 0;
  function backSlope(pose, dt) {   // the road behind rises/falls: tilt the mirror cameras with it
    let g1; const gEye = pose.height - (S.eye || 1.22), B = 22;
    try {
      if (!S.offRoute && !SIM.poseProvider && SIM.route && SIM.d > B) { const p = SIM.pointAt(SIM.d - B); g1 = SIM.groundAt(p[0], p[1], SIM.route, SIM.d - B); }
      else { const h = (pose.carHeading + 180) * rad; g1 = SIM.groundAt(pose.lon + Math.sin(h) * B / (111320 * Math.cos(pose.lat * rad)), pose.lat + Math.cos(h) * B / 110540); }
    } catch { g1 = gEye; }
    if (!isFinite(g1)) g1 = gEye;
    const t = clamp(Math.atan2(g1 - gEye, B) / rad, -9, 9); backPitch += (t - backPitch) * Math.min(1, dt * 3);
  }
  function sizeCanvas(m, w, h) { const s = api.quality >= 2 ? Math.min(devicePixelRatio || 1, 1.5) : 0.75, cw = Math.max(8, Math.round(w * s)), chh = Math.max(8, Math.round(h * s)); if (m.cv.width !== cw || m.cv.height !== chh) { m.cv.width = cw; m.cv.height = chh; m.drawn = false; m.glass = null; } }
  // what the DOM canvas of a mirror holds: live = nothing but our own car (the picture is drawn in the main canvas behind it); sketch = everything
  function glass(m, live) { if (m.glass === live) return; m.glass = live; m.el.classList.toggle('gl', live); const x = m.ctx, w = m.cv.width, h = m.cv.height; x.clearRect(0, 0, w, h); if (!live) { x.fillStyle = '#59636e'; x.fillRect(0, 0, w, h); } ownCar(m); }
  // our own car in the mirror: the flank in the side mirrors, the rear window frame in the centre mirror
  function ownCar(m) {
    const x = m.ctx, w = m.cv.width, h = m.cv.height;
    if (m.key === 'rear') {
      x.fillStyle = 'rgba(12,14,18,.9)'; x.beginPath(); x.moveTo(0, h); x.lineTo(0, h * 0.86); x.quadraticCurveTo(w / 2, h * 0.8, w, h * 0.86); x.lineTo(w, h); x.fill();
      for (const cx of [0.17, 0.83]) { x.beginPath(); x.ellipse(w * cx, h * 0.98, w * 0.06, h * 0.24, 0, Math.PI, 0); x.fill(); }
      return;
    }
    const X = t => m.key === 'left' ? w * (1 - t) : w * t;   // t = 0 at the car side of the mirror
    const g = x.createLinearGradient(X(0.2), 0, X(0), 0); g.addColorStop(0, '#59616d'); g.addColorStop(0.5, '#3b424c'); g.addColorStop(1, '#1d2127');
    x.fillStyle = g; x.beginPath(); x.moveTo(X(0), h * 0.3); x.quadraticCurveTo(X(0.1), h * 0.36, X(0.13), h * 0.52); x.quadraticCurveTo(X(0.2), h * 0.8, X(0.23), h); x.lineTo(X(0), h); x.fill();
    x.strokeStyle = 'rgba(190,198,210,.55)'; x.lineWidth = Math.max(1, w / 200); x.beginPath(); x.moveTo(X(0.02), h * 0.33); x.quadraticCurveTo(X(0.1), h * 0.38, X(0.13), h * 0.52); x.stroke();
  }
  // cheap 2D sketch of a mirror view (quality 0 side mirrors, or when the live passes fail): sky, ground, the road behind, traffic as blocks
  function rel(a, pose) { const ll = a.lonlat, dx = (ll[0] - pose.lon) * 111320 * Math.cos(pose.lat * rad), dy = (ll[1] - pose.lat) * 110540, H = pose.carHeading * rad;
    return [dx * Math.sin(H) + dy * Math.cos(H), dx * Math.cos(H) - dy * Math.sin(H)]; }   // [metres ahead, metres to the right] of the driver
  function sketch(m, pose) {
    const x = m.ctx, w = m.cv.width, h = m.cv.height, hz = h * (0.42 + (m.pitch + backPitch) * -0.02), k = w / (m.fov * rad);
    const L = window.WEATHER ? window.WEATHER.light : 1, sh = c => c.map(v => Math.round(v * (0.3 + 0.7 * L))).join();
    let g = x.createLinearGradient(0, 0, 0, hz); g.addColorStop(0, L < 0.95 ? `rgb(${sh([190, 196, 204])})` : '#7fa6d6'); g.addColorStop(1, `rgb(${sh([207, 219, 230])})`); x.fillStyle = g; x.fillRect(0, 0, w, hz);
    g = x.createLinearGradient(0, hz, 0, h); g.addColorStop(0, `rgb(${sh([138, 154, 124])})`); g.addColorStop(1, `rgb(${sh([95, 111, 85])})`); x.fillStyle = g; x.fillRect(0, hz, w, h - hz);
    const [cf, cr, cu] = m.cam, eye = (S.eye || 1.22) + cu;
    const prj = (f, r, up) => { const b = cf - f, lat = r - cr; if (b < 1) return null; const phi = Math.atan2(lat, b) + m.turn * rad; return [w / 2 + phi * k, hz + (eye - up) / b * k, b]; };
    const lane = 0.37, roadL = prj(-3, lane - 4.6, 0), roadR = prj(-3, lane + 1.7, 0), far = prj(-300, lane - 1.4, 0);
    if (roadL && roadR && far) { x.fillStyle = `rgb(${sh([75, 79, 85])})`; x.beginPath(); x.moveTo(roadL[0], roadL[1]); x.lineTo(roadR[0], roadR[1]); x.lineTo(far[0] + 2, far[1]); x.lineTo(far[0] - 2, far[1]); x.fill();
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
  let steer = 0, lastH = null, layT = 0; const blockers = [];
  const T = (e, x, y, extra = '') => { e.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)${extra}`; };
  function layout(pose, dt) {
    const Wd = innerWidth, Hd = innerHeight, fr = SIM.viewer.camera.frustum, asp = Wd / Hd;
    const kx = (asp >= 1 ? Wd : Hd) / 2 / Math.tan((fr.fov || 75 * rad) / 2);   // px per unit tangent
    const look = pose.look || 0, pl = pose.pitchLook || 0, u = Math.min(Wd, Hd * 1.78), sc = clamp(u / 1280, 0.62, 1.3);
    const px = yaw => Wd / 2 + kx * Math.tan(clamp(yaw - look, -80, 80) * rad);
    const vis = yaw => 1 - smooth((Math.abs(yaw - look) - 76) / 12);
    const dy = kx * Math.tan(pl * rad);   // look up: the car moves down the screen
    // panels docked on the right edge (old: the scenario list; new page: also the traffic-awareness panel): the right mirror moves left of them
    layT -= dt; if (layT <= 0) { layT = 0.5; blockers.length = 0; for (const id of ['scen', 'aware']) { const e = document.getElementById(id); if (!e || !e.offsetWidth || e.offsetHeight <= 60) continue; const r = e.getBoundingClientRect(); if (r.right > Wd - 40 && r.width < Wd * 0.5) blockers.push(r); } }
    const now = performance.now(), big = now < rearUntil;
    for (const k in M) { const m = M[k], w = Math.round(m.w * sc), h = Math.round(m.h * sc), ql = api.quality >= 2; if (m.pw !== w || m.pq !== ql) { m.pw = w; m.pq = ql; m.el.style.width = w + 'px'; m.el.style.height = h + 'px'; sizeCanvas(m, w, h); }
      let x, y, o = vis(m.yaw), ex = '';
      if (k === 'rear') { x = px(m.yaw) - w / 2; y = 80 + dy; if (big) { x = Wd / 2 - w / 2; y = 80; o = 1; ex = ' scale(1.75)'; } }
      else { y = Hd - h - Math.round(150 * Math.min(1, Hd / 720)) + clamp(dy, -60, 200);
        let off = 0; if (k === 'right') for (const r of blockers) if (r.bottom > y && r.top < y + h) off = Math.max(off, Wd - r.left + 12);
        const lo = 12, hi = Wd - w - 12 - off; x = clamp(px(m.yaw) - w / 2, lo, Math.max(lo, hi)); }
      T(m.el, x, y, ex); m.el.style.opacity = o.toFixed(2); m.el.style.zIndex = big && k === 'rear' ? 3 : ''; m.vis = o > 0.02;
      const gs = ex ? 1.75 : 1, bw = 5 * gs; m.gk = gs; m.gw = w * gs - 2 * bw; m.gh = h * gs - 2 * bw; m.gx = x + w / 2 - w * gs / 2 + bw; m.gy = y + bw; m.ga = o; }   // the glass inside the 5 px frame (the enlarged rear mirror grows from its top centre)
    if (mode !== 'full') return;
    // dashboard + bonnet: slides away as the head turns
    const dx = -kx * Math.tan(clamp(look, -70, 70) * rad), away = Math.abs(look), fade = 1 - smooth((away - 35) / 40);
    T(dash, dx, dy * 0.9 + away * 0.6); dash.style.opacity = fade.toFixed(2);
    // steering wheel: turns with the road (yaw rate / speed -> front wheel angle -> steering ratio 15)
    let tgt = 0; const v = SIM.v || 0;
    if (SIM.poseProvider) { if (lastH != null && v > 0.7 && dt > 0) { const dh = ((pose.carHeading - lastH + 540) % 360) - 180; tgt = Math.atan(2.6 * (dh * rad / dt) / v) / rad * 15; } }
    else try { tgt = Math.atan(2.6 * SIM.curvatureAt(SIM.d)) / rad * 15; } catch {}
    if (!isFinite(tgt)) tgt = 0;
    lastH = pose.carHeading; steer += (clamp(tgt, -400, 400) - steer) * Math.min(1, dt * 5);
    const D = 0.4 * u; if (wheel._d !== D) { wheel._d = D; wheel.style.width = wheel.style.height = D + 'px'; }
    T(wheel, Wd / 2 - D / 2 + dx, Hd + 0.105 * u - D / 2 + dy * 0.9 + away * 0.6, ` rotate(${steer.toFixed(1)}deg)`); wheel.style.opacity = fade.toFixed(2);
    // pillars
    const pil = (e, yaw, wf) => { const w = wf * u; if (e._w !== w) { e._w = w; e.style.width = w + 'px'; } T(e, px(yaw) - w / 2, 0); e.style.opacity = vis(yaw).toFixed(2); };
    pil(pillars.L, -41, 0.105); pil(pillars.R, 55, 0.08); pil(pillars.BL, -118, 0.15); pil(pillars.BR, 118, 0.13);
    // door top under the side windows
    const so = smooth((away - 38) / 34); sill.style.opacity = so.toFixed(2); if (so > 0) T(sill, 0, clamp(dy, -40, 200));
  }

  // ------------------------------------------------------------------ frame loop (after the main frame is drawn)
  let frame = 0, lastT = 0, zoneT = 0, avgDt = 0.016;
  function after() {
    const now = performance.now(), dt = Math.min(0.1, (now - lastT) / 1000 || 0.016); lastT = now;
    const pose = SIM.cameraPose(); if (!pose || !S) return;
    glances(pose);
    if (mode === 'off' || S.mode !== 'drive') return;
    layout(pose, dt); backSlope(pose, dt);
    zoneT -= dt; if (zoneT <= 0) { zoneT = 0.12; zones(pose); }
    if ((S.loading && !SIM.warming) || document.hidden) return;
    frame++; avgDt += (dt - avgDt) * 0.05;
    const live = !failed; CK.stats.live = live;
    if (!live) { for (const k in M) glass(M[k], false); if (frame % 3 === 0) for (const k in M) if (M[k].vis) sketch(M[k], pose); return; }
    // every visible mirror every frame; when frames get long the side mirrors take turns, below ~25 fps the rear one too (every second frame)
    const slow = avgDt > 0.024, crawl = avgDt > 0.04;
    try {
      for (const k of ['rear', 'left', 'right']) { const m = M[k]; if (!m.cv.width) continue; glass(m, true); if (!m.vis && m.rt && m.rt.has) continue;
        const due = !(m.rt && m.rt.has) || (k === 'rear' ? !crawl || frame % 2 === 0 : !slow || (frame + (k === 'left' ? 0 : 1)) % 2 === 0);
        if (due) { pass(m, pose); m.started = true; m.drawn = true; } }
      for (const k in M) if (M[k].vis) show(M[k]);
    } catch (e) { console.warn('cockpit: mirror pass failed, switching to 2D mirrors', e); failed = true; CK.stats.live = false; }
  }

  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !e.key) return; const k = e.key.toLowerCase();
    const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
    if (k === 'c') { CK.setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length]);
      SIM.toast({ full: 'Cockpit + mirrors', mirrors: 'Mirrors only', off: 'Cockpit and mirrors off' }[mode] + ' · C to change', '', 1500); }
    else if (k === 'y' && S.mode === 'drive') { rearUntil = performance.now() + 2000; mark('rear', true); }
  }

  CK._M = M; CK._cam = mcam;
  CK.init = async sim => {
    SIM = sim; S = SIM.state;
    mode = MODES.includes(Q.get('cockpit')) ? Q.get('cockpit') : store.get('cockpit', 'full'); if (!MODES.includes(mode)) mode = 'full';
    build(); applyMode();
    SIM.onAfterRender(after); addEventListener('keydown', onKey);
    const help = document.getElementById('help');
    if (help && !helpAdded) { helpAdded = true; help.insertAdjacentHTML('beforeend', '<br><b>Mirrors</b>: move the mouse left / right to check the side mirrors, a little up and right for the rear mirror (or <kbd>Y</kbd>) · <kbd>C</kbd> cockpit on/off'); }
  };
}
