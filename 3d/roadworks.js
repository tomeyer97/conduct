// Cossonay 3D Drive — road works: dynamic "chantier" zones on the route, with workers, temporary limits, temporary traffic lights,
// a flagman and mobile works. Generated afresh every time a route is loaded.
//
// Zone types (z.type):
//   'narrow'   works on the right edge behind cones + barriers, 2–5 hi-vis workers, an excavator / van; temporary 30 (workers next to the
//              lane) or 40 (workers further away)
//   'lights'   the oncoming lane is closed: one lane, alternating, regulated by TEMPORARY TRAFFIC LIGHTS (stop line + light at each end);
//              oncoming traffic comes through in the learner's lane on its phase
//   'flagman'  the same, regulated by a worker with a STOP / GO paddle
//   'mobile'   a slow works van with a flashing arrow board creeping along the right edge, a worker walking with it
// Along the road (a = start of the works, b = end): "Travaux" triangle at a-150 (with "150 m", or with 60 on 80 roads) · narrowing /
// traffic-light warning at a-95 · temporary limit sign at a-50 (a-60 with lights / flagman; SIM.limitAt returns the temporary limit from
// there) · stop line at a-22 (lights / flagman) · end-of-limit sign after b. Real Swiss works use the normal sign faces and ORANGE
// temporary markings; here the faces sit on yellow boards on low two-leg stands so that they read as "temporary" at a glance.
//
// Judging (strict): > limit + 3 km/h for 1.5 s inside the temporary limit = fault · passing a worker with < 1.5 m of air (faster than
// 10 km/h) or with < 3 m of air faster than 33 km/h = fault · crossing the temporary stop line on red / against the flagman's STOP = fault
// (amber: warning if you could have stopped) · touching the cones = fault · overtaking in the zone = fault · waiting at red and going on
// green = ok · through the whole zone without a fault = ok (says whether you were already slow at the limit sign).
// Autopilot: brakes down to the temporary limit BEFORE the sign, stops at the temporary line on red / STOP, goes on green / GO.
//
// API (window.ROADWORKS): init(SIM) · zones (live list) · log · stats · panelHtml() · regen({ only: type, n }) · _tick(dt) (tests)
// URL: ?works=narrow|lights|flagman|mobile  -> exactly one zone of that type at the first suitable spot of the route (tests);
//      ?works=none -> no road works;  &wlim=30|40 forces the temporary limit of that zone.
(() => {
  let SIM, C, viewer, T, S, bbs = null;
  const Q = new URLSearchParams(location.search), rad = Math.PI / 180;
  const rnd = (a, b) => a + Math.random() * (b - a), clamp = (v, a, b) => v < a ? a : v > b ? b : v, kmhOf = v => Math.round(v * 3.6);
  const TYPES = ['narrow', 'lights', 'flagman', 'mobile'];
  let zones = [], zr = null, tNow = 0, prevD = 0, crash = null, gen = 0;
  const log = [], stats = { fault: 0, warn: 0, ok: 0, passed: 0 };

  // ------------------------------------------------------------------ texture atlas: sign faces, stripes, flat colours (3 shades each)
  const CELL = 160, COLS = 8, PAD = 5, RED = '#d8141b', FONT = 'Arial, "Helvetica Neue", Helvetica, sans-serif';
  const SOLID = { grey: '#8d9399', dark: '#23272d', orange: '#f26a00', white: '#f1f1ee', yellow: '#f2b400', board: '#ffc400', black: '#101214', dirt: '#6f5d48', gravel: '#9a9388', glass: '#1c2733' };
  const tri = g => { const P = [[50, 4], [97, 92], [3, 92]];
    const path = (pts, r) => { g.beginPath(); g.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); for (let i = 1; i <= 3; i++) g.arcTo(pts[i % 3][0], pts[i % 3][1], pts[(i + 1) % 3][0], pts[(i + 1) % 3][1], r); g.closePath(); };
    path(P, 7); g.fillStyle = RED; g.fill(); const c = [50, 62.7]; path(P.map(p => [c[0] + (p[0] - c[0]) * 0.62, c[1] + (p[1] - c[1]) * 0.62]), 3); g.fillStyle = '#fff'; g.fill(); };
  const disc = (g, num, grey) => { g.beginPath(); g.arc(50, 50, 48, 0, 7); g.fillStyle = grey ? '#fff' : RED; g.fill(); if (grey) { g.lineWidth = 2; g.strokeStyle = '#333'; g.stroke(); }
    g.beginPath(); g.arc(50, 50, grey ? 46 : 36, 0, 7); g.fillStyle = '#fff'; g.fill();
    g.fillStyle = grey ? '#8a8a8a' : '#111'; g.font = `bold 48px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, 50, 53);
    if (grey) { g.save(); g.beginPath(); g.arc(50, 50, 46, 0, 7); g.clip(); g.translate(50, 50); g.rotate(-Math.PI / 4); g.fillStyle = '#111'; for (const y of [-9, -3, 3, 9]) g.fillRect(-60, y - 1.2, 120, 2.4); g.restore(); } };
  const FACE = {   // each draws into a 100 x 100 box; w / h = size of the plate in metres
    travaux: { w: 0.9, h: 0.9, draw(g) { tri(g); g.save(); g.translate(50, 80); g.scale(0.8, 0.8); g.translate(-50, -84); g.fillStyle = '#111'; g.strokeStyle = '#111'; g.lineCap = 'round';   // 1.14 "Travaux": a man digging
      g.beginPath(); g.moveTo(56, 84); g.quadraticCurveTo(70, 60, 84, 84); g.fill();
      g.beginPath(); g.arc(44, 45, 4.8, 0, 7); g.fill(); g.lineWidth = 6; g.beginPath(); g.moveTo(42, 52); g.lineTo(33, 67); g.stroke();
      g.lineWidth = 4.5; g.beginPath(); g.moveTo(33, 67); g.lineTo(25, 84); g.moveTo(33, 67); g.lineTo(42, 84); g.moveTo(41, 55); g.lineTo(52, 63); g.stroke();
      g.lineWidth = 2.6; g.beginPath(); g.moveTo(45, 54); g.lineTo(63, 79); g.stroke(); g.restore(); } },
    narrow: { w: 0.9, h: 0.9, draw(g) { tri(g); g.strokeStyle = '#111'; g.lineWidth = 4.6; g.lineJoin = 'round'; g.beginPath(); g.moveTo(37, 80); g.lineTo(37, 68); g.lineTo(45, 58); g.lineTo(45, 44); g.moveTo(63, 80); g.lineTo(63, 68); g.lineTo(55, 58); g.lineTo(55, 44); g.stroke(); } },   // 1.07
    narrowR: { w: 0.9, h: 0.9, draw(g) { tri(g); g.strokeStyle = '#111'; g.lineWidth = 4.6; g.lineJoin = 'round'; g.beginPath(); g.moveTo(41, 80); g.lineTo(41, 44); g.moveTo(63, 80); g.lineTo(63, 68); g.lineTo(53, 58); g.lineTo(53, 44); g.stroke(); } },   // 1.08
    lightsW: { w: 0.9, h: 0.9, draw(g) { tri(g); g.fillStyle = '#111'; g.beginPath(); g.roundRect(43, 39, 14, 39, 3); g.fill(); [['#e3141b', 46], ['#ffb400', 58.5], ['#12a150', 71]].forEach(([c, y]) => { g.beginPath(); g.arc(50, y, 4.4, 0, 7); g.fillStyle = c; g.fill(); }); } },   // 1.27
    dist: { w: 0.8, h: 0.32, draw(g, W, H) { g.fillStyle = '#222'; g.beginPath(); g.roundRect(1, 1, W - 2, H - 2, 10); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.roundRect(5, 5, W - 10, H - 10, 6); g.fill();
      g.fillStyle = '#111'; g.font = `bold 62px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('150 m', W / 2, H / 2 + 4); } },
    cone: { draw(g) { g.fillStyle = '#f25c05'; g.fillRect(-4, -4, 108, 108); g.fillStyle = '#f4f4f2'; g.fillRect(-4, 22, 108, 18); g.fillRect(-4, 54, 108, 16); } },
    stripe: { draw(g) { g.fillStyle = '#f4f4f2'; g.fillRect(-4, -4, 108, 108); g.fillStyle = RED; for (let x = -10; x < 110; x += 25) { g.beginPath(); g.moveTo(x, 104); g.lineTo(x + 12.5, 104); g.lineTo(x + 22.5, -4); g.lineTo(x + 10, -4); g.closePath(); g.fill(); } } },
    lampOff: { draw(g) { g.fillStyle = '#101214'; g.fillRect(-4, -4, 108, 108); g.beginPath(); g.arc(50, 50, 40, 0, 7); g.fillStyle = '#3a3f46'; g.fill(); } },
  };
  for (const v of [30, 40, 60]) { FACE['sp:' + v] = { w: 0.72, h: 0.72, draw: g => disc(g, v) }; FACE['end:' + v] = { w: 0.72, h: 0.72, draw: g => disc(g, v, true) }; }
  let atlasUrl = null; const cell = {};
  function makeAtlas() {
    const keys = [...Object.keys(FACE)]; for (const k in SOLID) keys.push(k, k + 'b', k + 'c');
    const rows = Math.ceil(keys.length / COLS), cv = document.createElement('canvas'); cv.width = CELL * COLS; cv.height = CELL * rows; const g = cv.getContext('2d');
    keys.forEach((k, i) => { const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL, f = FACE[k]; let inset = PAD;
      g.save(); g.beginPath(); g.rect(x, y, CELL, CELL); g.clip();
      if (f) { g.translate(x + PAD, y + PAD); g.scale((CELL - 2 * PAD) / 100, (CELL - 2 * PAD) / 100);
        if (f.w) { const a = f.w / f.h, W = a > 1 ? 100 * a : 100, H = a > 1 ? 100 : 100 / a; g.scale(100 / W, 100 / H); f.draw(g, W, H); } else f.draw(g, 100, 100); }
      else { const base = k.replace(/[bc]$/, ''), sh = k === base ? 1 : /b$/.test(k) ? 0.8 : 0.62, n = parseInt(SOLID[base].slice(1), 16);
        g.fillStyle = `rgb(${((n >> 16) & 255) * sh | 0},${((n >> 8) & 255) * sh | 0},${(n & 255) * sh | 0})`; g.fillRect(x, y, CELL, CELL); inset = CELL * 0.35; }
      g.restore();
      cell[k] = { u0: (x + inset) / cv.width, u1: (x + CELL - inset) / cv.width, v1: 1 - (y + inset) / cv.height, v0: 1 - (y + CELL - inset) / cv.height, f }; });
    atlasUrl = cv.toDataURL('image/png'); ROADWORKS.atlas = cv;
  }
  // small images for the lights (billboards)
  // lamp glows are sized in metres (scale of a 1 m billboard: Cesium rounds width / height to whole numbers); true size up to 47 m, then constant on screen
  const farLamp = (b, w) => { b.scale = w * Math.max(1, C.Cartesian3.distance(viewer.camera.positionWC, b.position) / 47); };
  function glowImg() { const c = document.createElement('canvas'); c.width = c.height = 48; const g = c.getContext('2d'), gr = g.createRadialGradient(24, 24, 1, 24, 24, 24);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.95)'); gr.addColorStop(0.6, 'rgba(255,255,255,.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, 48, 48); return c.toDataURL(); }
  function paddleImg(go) { const c = document.createElement('canvas'); c.width = c.height = 96; const g = c.getContext('2d'); g.beginPath(); g.arc(48, 48, 46, 0, 7); g.fillStyle = '#fff'; g.fill();
    g.beginPath(); g.arc(48, 48, 41, 0, 7); g.fillStyle = go ? '#11a04a' : '#e3141b'; g.fill(); g.fillStyle = '#fff';
    if (go) { g.font = `bold 34px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('GO', 48, 51); } else { g.font = `bold 27px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('STOP', 48, 50); }
    return c.toDataURL(); }
  function arrowImg(on) { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); g.fillStyle = '#16181c'; g.beginPath(); g.roundRect(2, 2, 124, 124, 8); g.fill();
    g.strokeStyle = '#f2b400'; g.lineWidth = 5; g.strokeRect(6, 6, 116, 116);
    const lamp = (x, y, lit) => { g.beginPath(); g.arc(x, y, 6.5, 0, 7); g.fillStyle = lit ? '#ffd23a' : '#4a4334'; g.fill(); };
    for (let i = 0; i < 6; i++) lamp(100 - i * 14, 64, on);                                   // shaft
    for (let i = 1; i < 4; i++) { lamp(30 + i * 11, 64 - i * 12, on); lamp(30 + i * 11, 64 + i * 12, on); }   // head (points left: pass on the left)
    lamp(16, 16, !on); lamp(112, 16, !on); return c.toDataURL(); }
  const IMG = {};

  // ------------------------------------------------------------------ geometry helpers
  function LL(d, side) { const p = SIM.pointAt(d), e = (SIM.headingAt(d) + 90) * rad; return [p[0] + Math.sin(e) * side / (111320 * Math.cos(p[1] * rad)), p[1] + Math.cos(e) * side / 110540]; }
  function frame(ll, h, hd) { const o = C.Cartesian3.fromDegrees(ll[0], ll[1], h), m = C.Transforms.eastNorthUpToFixedFrame(o), s = Math.sin(hd * rad), c = Math.cos(hd * rad);
    return { o: [o.x, o.y, o.z], F: [m[0] * s + m[4] * c, m[1] * s + m[5] * c, m[2] * s + m[6] * c], R: [m[0] * c - m[4] * s, m[1] * c - m[5] * s, m[2] * c - m[6] * s], U: [m[8], m[9], m[10]] }; }
  const pt = (fr, x, y, z) => [fr.o[0] + fr.R[0] * x + fr.F[0] * y + fr.U[0] * z, fr.o[1] + fr.R[1] * x + fr.F[1] * y + fr.U[1] * z, fr.o[2] + fr.R[2] * x + fr.F[2] * y + fr.U[2] * z];   // x = right, y = forward, z = up (metres)
  const c3 = (fr, x, y, z) => C.Cartesian3.fromArray(pt(fr, x, y, z));
  class MB {   // textured quads -> one Cesium primitive per zone
    constructor() { this.pos = []; this.st = []; this.idx = []; this.n = 0; }
    quad(a, b, c, d, k) { const q = cell[k] || cell.grey; this.pos.push(...a, ...b, ...c, ...d); this.st.push(q.u0, q.v0, q.u1, q.v0, q.u1, q.v1, q.u0, q.v1); const n = this.n; this.idx.push(n, n + 1, n + 2, n, n + 2, n + 3); this.n += 4; }
    hexa(fr, P, k, flat) {   // P = 8 local points: bottom 0-3 (anticlockwise), top 4-7
      const p = P.map(q => pt(fr, q[0], q[1], q[2])), s1 = flat ? k : k + 'b', s2 = flat ? k : k + 'c';
      this.quad(p[4], p[5], p[6], p[7], k); this.quad(p[0], p[1], p[5], p[4], s1); this.quad(p[2], p[3], p[7], p[6], s1); this.quad(p[1], p[2], p[6], p[5], s2); this.quad(p[3], p[0], p[4], p[7], s2); }
    box(fr, cx, cy, cz, sx, sy, sz, k, flat) { const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
      this.hexa(fr, [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], k, flat); }
    beam(fr, a, b, w, k) {   // square bar between two local points
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz) || 1, t = [dx / L, dy / L, dz / L];
      let u = Math.abs(t[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]; let s = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]]; const sl = Math.hypot(...s); s = s.map(v => v / sl * w / 2);
      u = [s[1] * t[2] - s[2] * t[1], s[2] * t[0] - s[0] * t[2], s[0] * t[1] - s[1] * t[0]];
      const c = (o, i, j) => pt(fr, o[0] + s[0] * i + u[0] * j, o[1] + s[1] * i + u[1] * j, o[2] + s[2] * i + u[2] * j);
      this.quad(c(a, -1, -1), c(a, 1, -1), c(b, 1, -1), c(b, -1, -1), k + 'b'); this.quad(c(a, 1, 1), c(a, -1, 1), c(b, -1, 1), c(b, 1, 1), k); this.quad(c(a, 1, -1), c(a, 1, 1), c(b, 1, 1), c(b, 1, -1), k + 'c'); this.quad(c(a, -1, 1), c(a, -1, -1), c(b, -1, -1), c(b, -1, 1), k + 'c'); }
    primitive() { if (!this.n) return null; const P = new Float64Array(this.pos);
      const geom = new C.Geometry({ attributes: { position: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: P }),
        st: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: new Float32Array(this.st) }) },
        indices: this.n > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(P) });
      const material = new C.Material({ translucent: false, fabric: { uniforms: { image: atlasUrl }, source: `czm_material czm_getMaterial(czm_materialInput materialInput) { czm_material m = czm_getDefaultMaterial(materialInput);
        vec4 c = texture(image, materialInput.st); if (c.a < 0.5) discard; m.diffuse = czm_gammaCorrect(c.rgb); m.emission = vec3(0.0); m.alpha = 1.0; return m; }` } });
      return new C.Primitive({ geometryInstances: new C.GeometryInstance({ geometry: geom }), asynchronous: false,
        appearance: new C.MaterialAppearance({ material, flat: true, faceForward: false, translucent: false, closed: false, renderState: { depthTest: { enabled: true }, cull: { enabled: false } } }) }); }
  }
  // --- props (all in the local frame of their anchor: x = right, y = along the road, z = up)
  function cone(mb, fr, lamp) { const b = 0.15, t = 0.035, H = 0.62; mb.box(fr, 0, 0, 0.02, 0.4, 0.4, 0.04, 'orange');
    const B = [[-b, -b], [b, -b], [b, b], [-b, b]], Tp = [[-t, -t], [t, -t], [t, t], [-t, t]];
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; mb.quad(pt(fr, B[i][0], B[i][1], 0.04), pt(fr, B[j][0], B[j][1], 0.04), pt(fr, Tp[j][0], Tp[j][1], H), pt(fr, Tp[i][0], Tp[i][1], H), 'cone'); }
    if (lamp) mb.box(fr, 0, 0, H + 0.07, 0.13, 0.13, 0.14, 'yellow'); }
  function barrier(mb, fr, w) {   // red-and-white boards on two legs, w metres wide across the road
    for (const [z0, z1] of [[0.78, 1.03], [0.36, 0.56]]) for (let x = -w / 2; x < w / 2 - 0.01; x += 1.25) { const x1 = Math.min(w / 2, x + 1.25);
      mb.quad(pt(fr, x, 0, z0), pt(fr, x1, 0, z0), pt(fr, x1, 0, z1), pt(fr, x, 0, z1), 'stripe'); }
    for (const x of [-w / 2 + 0.15, w / 2 - 0.15]) { mb.beam(fr, [x, 0.03, 0], [x, 0.03, 1.1], 0.05, 'grey'); mb.beam(fr, [x, -0.3, 0.03], [x, 0.36, 0.03], 0.06, 'grey'); mb.box(fr, x, 0.03, 1.17, 0.14, 0.14, 0.14, 'yellow'); } }
  function sign(mb, fr, plates) {   // yellow board(s) on a low two-leg stand, facing traffic that drives along +y
    const defs = plates.map(k => FACE[k]), total = defs.reduce((t, f) => t + f.h + 0.16, 0), top = 0.95 + total, lw = Math.max(...defs.map(f => f.w)) / 2 + 0.02;
    for (const x of [-lw, lw]) { mb.beam(fr, [x, 0, 0], [x, 0, top], 0.045, 'grey'); mb.beam(fr, [x, -0.38, 0.03], [x, 0.38, 0.03], 0.06, 'grey'); }
    let y1 = top;
    plates.forEach((k, i) => { const f = defs[i], w = f.w / 2, y0 = y1 - f.h - 0.12;
      mb.quad(pt(fr, -w - 0.06, -0.035, y0), pt(fr, w + 0.06, -0.035, y0), pt(fr, w + 0.06, -0.035, y1), pt(fr, -w - 0.06, -0.035, y1), 'board');
      mb.quad(pt(fr, -w, -0.05, y0 + 0.06), pt(fr, w, -0.05, y0 + 0.06), pt(fr, w, -0.05, y1 - 0.06), pt(fr, -w, -0.05, y1 - 0.06), k); y1 = y0 - 0.04; }); }
  function excavator(mb, fr) { for (const x of [-0.78, 0.78]) mb.box(fr, x, 0, 0.26, 0.42, 2.5, 0.52, 'dark');
    mb.box(fr, 0, 0, 0.62, 1.7, 1.9, 0.2, 'yellow'); mb.box(fr, 0.1, -0.45, 1.12, 1.5, 1.0, 0.8, 'yellow'); mb.box(fr, -0.38, 0.45, 1.3, 0.8, 0.95, 1.15, 'glass'); mb.box(fr, -0.38, 0.45, 1.92, 0.86, 1.0, 0.08, 'yellow');
    mb.beam(fr, [0.35, 0.6, 0.9], [0.35, 2.3, 2.7], 0.26, 'yellow'); mb.beam(fr, [0.35, 2.3, 2.7], [0.35, 3.3, 0.95], 0.2, 'yellow'); mb.box(fr, 0.35, 3.3, 0.6, 0.62, 0.5, 0.5, 'dark'); }
  function heap(mb, fr) { const p = (x, y, z) => pt(fr, x, y, z), a = p(-1.3, -1.6, 0), b = p(1.3, -1.6, 0), c = p(1.3, 1.6, 0), d = p(-1.3, 1.6, 0), t1 = p(-0.2, -0.4, 1.0), t2 = p(0.2, 0.4, 1.05);
    mb.quad(a, b, t1, t1, 'gravelb'); mb.quad(b, c, t2, t1, 'gravel'); mb.quad(c, d, t2, t2, 'gravelb'); mb.quad(d, a, t1, t2, 'gravelc'); }
  function lightStand(mb, fr) {   // battery box, mast, black head with three lamps; faces traffic driving along +y
    mb.box(fr, 0, 0, 0.25, 0.62, 0.5, 0.5, 'yellow'); mb.beam(fr, [0, 0, 0.5], [0, 0, 2.5], 0.07, 'grey'); mb.box(fr, 0, -0.02, 2.05, 0.32, 0.16, 0.92, 'black');
    for (const z of LAMPZ) mb.quad(pt(fr, -0.11, -0.105, z - 0.11), pt(fr, 0.11, -0.105, z - 0.11), pt(fr, 0.11, -0.105, z + 0.11), pt(fr, -0.11, -0.105, z + 0.11), 'lampOff'); }
  const LAMPZ = [2.33, 2.05, 1.77], LCOL = () => [C.Color.fromCssColorString('#ff2a1c'), C.Color.fromCssColorString('#ffb000'), C.Color.fromCssColorString('#2bff6a')];
  // polygon along the road between two lateral offsets (lon/lat ring)
  function strip(d0, d1, s0, s1) { const A = [], B = []; for (let d = d0; d < d1; d += 4) { A.push(LL(d, s0)); B.push(LL(d, s1)); } A.push(LL(d1, s0)); B.push(LL(d1, s1)); return [...A, ...B.reverse()].flat(); }

  // ------------------------------------------------------------------ zones: where, what
  const baseLim = (d, r) => (SIM.baseLimitAt ? SIM.baseLimitAt(d, r) : SIM.limitAt(d, r)) || 50;
  function suit(r, a, b, type, used) {
    const two = type === 'lights' || type === 'flagman', lo = a - 200, hi = b + (two ? 170 : 70);
    if (lo < 30 || hi > r._len - 120) return false;
    const base = baseLim(a, r); if (base < 50 || base > 80) return false;
    for (let d = lo; d <= hi; d += 10) { const l = baseLim(d, r); if (l < 50 || l > 80 || (d > a - 70 && d < b + 30 && l !== base)) return false; if (SIM.onBridge(d, r)) return false;
      if (d > a - 40 && Math.abs(SIM.curvatureAt(d, r)) > (two ? 1 / 110 : 1 / 45)) return false; }
    for (const [x, y] of r._ramps || []) if (hi > x - 60 && lo < y + 60) return false;
    for (const t of r.turns || []) if (t.d > a - (two ? 140 : 110) && t.d < b + (two ? 140 : 70)) return false;
    for (const l of r.labels || []) if (/crossing|stop|give_way|roundabout|school|bus|priority_right|junction/.test(l.kind) && l.d > a - 45 && l.d < b + (two ? 60 : 30)) return false;
    const SC = window.SCENARIOS; if (SC && SC.list) for (const s of SC.list) if (s.end > lo - 30 && s.trig < hi + 30) return false;
    for (const z of used) if (hi > z.a - 520 && lo < z.b + 320) return false;
    return true;
  }
  function makeZone(r, type, a, len) {
    const base = baseLim(a, r), two = type === 'lights' || type === 'flagman', b = a + len; let lim, near;
    if (two) { lim = 30; near = true; } else if (base <= 50) { lim = 30; near = true; } else { near = Math.random() < 0.5; lim = near ? 30 : 40; }
    const wl = +Q.get('wlim'); if (!two && (wl === 30 || wl === 40) && wl < base) { lim = wl; near = wl === 30; }
    const limStart = a - (two ? 60 : 50), limEnd = b + (two ? 32 : 15), step = base >= 80;
    const z = { id: ++gen, type, a, b, len, left: two, base, lim, near, step, limStart, limEnd, line: two ? a - 22 : null, far: two ? b + 22 : null,
      coneS: two ? -0.1 : 3.35, outer: two ? -3.5 : 6.8, limits: step ? [{ from: a - 150, to: limStart, v: 60 }, { from: limStart, to: limEnd, v: lim }] : [{ from: limStart, to: limEnd, v: lim }],
      from: (step ? a - 150 : limStart) - 5, say: Math.random() < 0.6, active: false, tok: 0, prim: null, ground: null, bb: [], lamps: [], actors: [], workers: [], sig: null, van: null, j: null };
    resetJudge(z); return z;
  }
  function resetJudge(z) { z.j = { in: false, faults: 0, over: 0, lastSp: -99, vAt: null, vMaxW: 0, heads: false, cones: false, ovt: false, waited: false, crossed: false, trig: false, amber: null, wClose: false, wFast: false, holdD: null }; for (const w of z.workers) w.judged = false; }
  function generate(r) {
    const out = [], only = Q.get('works');
    if (only === 'none' || !r || !r._len) return out;
    if (TYPES.includes(only)) { for (let a = 240; a < r._len - 400; a += 10) { const len = only === 'narrow' ? 110 : only === 'mobile' ? 150 : 70; if (suit(r, a, a + len, only, out)) { out.push(makeZone(r, only, a, len)); break; } } return out; }
    const lvl = window.SETTINGS ? SETTINGS.get('traffic') : 'normal', [lo, hi] = lvl === 'light' ? [0, 2] : lvl === 'heavy' || lvl === 'rush' ? [2, 4] : [1, 3];
    const want = lo + ((Math.random() * (hi - lo + 1)) | 0), bag = [...TYPES].sort(() => Math.random() - 0.5);
    for (let k = 0, tries = 0; out.length < want && tries < 500; tries++) { const type = bag[k % bag.length];
      const len = type === 'narrow' ? rnd(60, 250) : type === 'mobile' ? rnd(120, 250) : rnd(55, 95), a = rnd(240, r._len - 420);
      if (suit(r, a, a + len, type, out)) { out.push(makeZone(r, type, Math.round(a), Math.round(len))); k++; } else if (tries % 60 === 59) k++; }   // a type that never fits this route: try the next
    return out.sort((x, y) => x.a - y.a);
  }
  function dropParked() {   // no parked cars where the works are
    const Z = T && T._amb && T._amb.zones; if (!Z || !Z.parked) return;
    Z.parked = Z.parked.filter(p => { const hit = zones.some(z => p.d > z.a - 30 && p.d < z.b + 30 && (z.left ? true : p.side > 0)); if (hit && p.a && !p.a.removed) p.a.remove(); return !hit; });
  }

  // ------------------------------------------------------------------ build / dispose one zone
  function spawnActors(z) {
    const r = SIM.route, sg = z.left ? -1 : 1, mid = z.left ? -2.0 : 5.2, keep = [];
    const free = d => keep.every(k => Math.abs(k - d) > 4.5);
    if (z.type !== 'mobile') {
      z.exD = z.a + z.len * rnd(0.3, 0.45); keep.push(z.exD, z.exD + 3);
      if (z.len >= 90) { const vd = z.a + z.len * rnd(0.6, 0.72); keep.push(vd); try { z.actors.push(T.spawn({ kind: Math.random() < 0.7 ? 'van' : 'truck', color: Math.random() < 0.6 ? '#f28c00' : '#f2f2f0', speed: 0, tag: 'works', path: { route: r, from: vd - 3, to: vd + 3, side: z.left ? -2.0 : 5.0 }, s0: 3 })); } catch (e) { console.warn('roadworks van', e); } }
      const n = 2 + ((Math.random() * 4) | 0);
      for (let i = 0; i < n; i++) { let d = 0, ok = false; for (let t = 0; t < 12 && !ok; t++) { d = rnd(z.a + 5, z.b - 5); ok = free(d); } if (!ok) continue; keep.push(d);
        const side = z.left ? rnd(-3.0, -1.5) : z.near ? rnd(4.8, 5.8) : rnd(6.0, 6.6), x = Math.random(), mode = x < 0.4 ? 'dig' : x < 0.7 ? 'stand' : 'walk';
        try { if (mode === 'walk') { const d2 = clamp(d + (Math.random() < 0.5 ? -1 : 1) * rnd(6, 13), z.a + 3, z.b - 3);
            const a = T.spawn({ kind: 'ped', human: { hivis: true }, path: { route: r, from: d, to: d2, side }, speed: rnd(0.8, 1.2), tag: 'works', solid: false, atEnd: 'stop' });
            z.workers.push({ a, mode, d, d2, side, wait: 0, judged: false }); z.actors.push(a); }
          else { const h = Math.random() * 360, p = LL(d, side), q = [p[0] + Math.sin(h * rad) * 1e-5, p[1] + Math.cos(h * rad) * 0.7e-5];
            const a = T.spawn({ kind: 'ped', human: { hivis: true }, path: [p, q], speed: 0, tag: 'works', solid: false });
            z.workers.push({ a, mode, d, side, ph: Math.random() * 6, judged: false }); z.actors.push(a); } } catch (e) { console.warn('roadworks worker', e); } }
    } else {   // mobile works: an orange van creeping along the right edge + a worker walking with it
      try { z.van = T.spawn({ kind: 'van', color: '#f28c00', path: { route: r, from: z.a + 22, to: z.b - 10, side: 4.25 }, speed: 1.1, tag: 'works', atEnd: 'stop', signal: null }); z.actors.push(z.van);
        const side = z.near ? 4.9 : 6.2, from = z.near ? z.a + 14 : z.a + 24, a = T.spawn({ kind: 'ped', human: { hivis: true }, path: { route: r, from, to: z.b - (z.near ? 17 : 8), side }, speed: 1.1, tag: 'works', solid: false, atEnd: 'stop' });
        z.workers.push({ a, mode: 'follow', d: from, side, judged: false }); z.actors.push(a); } catch (e) { console.warn('roadworks mobile', e); }
    }
    if (z.type === 'flagman') for (const far of [false, true]) { try { const d = far ? z.far - 5 : z.line + 5, side = far ? -3.7 : 3.7, p = LL(d, side), q = LL(d + (far ? 1 : -1), side);
      const a = T.spawn({ kind: 'ped', human: { hivis: true }, path: [p, q], speed: 0, tag: 'works', solid: false }); z.actors.push(a); z.workers.push({ a, mode: 'flag', d, side: far ? -3.7 : 3.7, far, judged: true }); } catch (e) { console.warn('roadworks flagman', e); } }
    void sg; void mid;
  }
  async function build(z) {
    const tok = ++z.tok, items = [], add = (d, side, fn, yaw = 0) => items.push({ d, side, fn, yaw });
    const lampAt = [];   // [frame, x, y, z] of the blinking amber lamps
    const two = z.left, sR = 4.2;
    // signs for the learner
    add(z.a - 150, sR, (mb, fr) => sign(mb, fr, z.step ? ['travaux', 'sp:60'] : ['travaux', 'dist']));
    if (z.type !== 'mobile') add(z.a - 95, sR, (mb, fr) => sign(mb, fr, [z.type === 'lights' ? 'lightsW' : z.type === 'flagman' ? 'narrow' : 'narrowR']));
    add(z.limStart, sR, (mb, fr) => sign(mb, fr, ['sp:' + z.lim]));
    add(z.limEnd, sR, (mb, fr) => sign(mb, fr, ['end:' + z.lim]));
    // and for the oncoming traffic
    add(z.b + (two ? 150 : 110), -4.2, (mb, fr) => sign(mb, fr, ['travaux']), 180); add(z.b + (two ? 62 : 45), -4.2, (mb, fr) => sign(mb, fr, ['sp:' + z.lim]), 180);
    if (z.type !== 'mobile') {
      const cs = z.coneS, out = z.outer, k0 = items.length;
      for (let d = z.a, i = 0; d <= z.b + 0.1; d += 5, i++) { const lamp = i % 3 === 0; add(d, cs, (mb, fr) => { cone(mb, fr, lamp); if (lamp) lampAt.push([fr, 0, 0, 0.78]); }); }
      for (const end of [-1, 1]) for (let t = 0.25; t <= 1.01; t += 0.25) add((end < 0 ? z.a : z.b) + end * 12 * t, cs + (out - cs) * t * 0.92, (mb, fr) => { cone(mb, fr, true); lampAt.push([fr, 0, 0, 0.78]); });
      const w = Math.abs(out - cs) - 0.7, mid = (out + cs) / 2;
      for (const d of [z.a + 0.6, z.b - 0.6]) add(d, mid, (mb, fr) => { barrier(mb, fr, w); for (const x of [-w / 2 + 0.15, w / 2 - 0.15]) lampAt.push([fr, x, 0.03, 1.28]); });
      add(z.exD, two ? -2.0 : 5.2, (mb, fr) => excavator(mb, fr), Math.random() < 0.5 ? rnd(-20, 20) : rnd(160, 200));
      if (z.len > 70) add(z.a + z.len * 0.85, two ? -2.1 : 5.3, (mb, fr) => heap(mb, fr));
      void k0;
    }
    if (z.type === 'lights') { add(z.line + 4, 3.9, (mb, fr) => { lightStand(mb, fr); z.headN = fr; }); add(z.far - 4, -3.9, (mb, fr) => { lightStand(mb, fr); z.headF = fr; }, 180); }
    if (z.type === 'flagman') { add(z.line + 4.75, 3.42, (mb, fr) => { z.padN = c3(fr, 0, 0, 2.2); mb.beam(fr, [0, 0, 1.45], [0, 0, 2.0], 0.03, 'white'); }); add(z.far - 4.75, -3.42, (mb, fr) => { z.padF = c3(fr, 0, 0, 2.2); mb.beam(fr, [0, 0, 1.45], [0, 0, 2.0], 0.03, 'white'); }); }
    // exact terrain heights under every prop (the loaded tiles are still coarse when the zone is 600 m away)
    const cart = items.map(it => { it.ll = LL(it.d, it.side); return C.Cartographic.fromDegrees(it.ll[0], it.ll[1]); });
    try { await Promise.race([SIM.sampleHeights(cart), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 9000))]); } catch (e) { console.warn('roadworks: terrain sampling failed, using the road heights', e); }
    if (tok !== z.tok || !z.active) return;
    const mb = new MB(), r = SIM.route;
    items.forEach((it, i) => { const road = SIM.terrainAt(it.d, r); let h = cart[i].height; if (h == null || !isFinite(h) || h === 0 || (road != null && Math.abs(h - road) > 3)) h = road != null ? road : SIM.groundAt(it.ll[0], it.ll[1], r, it.d);
      try { it.fn(mb, frame(it.ll, h, SIM.headingAt(it.d) + it.yaw)); } catch (e) { console.error('roadworks prop', e); } });
    z.prim = mb.primitive(); if (z.prim) viewer.scene.primitives.add(z.prim);
    // blinking amber lamps (billboards)
    lampAt.forEach(([fr, x, y, h], i) => { const b = bbs.add({ image: IMG.glow, position: c3(fr, x, y, h), color: C.Color.fromCssColorString('#ffb300'), width: 1, height: 1, scale: 0.2, sizeInMeters: true, eyeOffset: new C.Cartesian3(0, 0, -0.3) }); z.bb.push(b); z.lamps.push({ b, ph: i * 0.37 }); });
    if (z.type === 'lights') { const col = LCOL(); z.heads = [z.headN, z.headF].map(fr => [0, 1].map(() => { const b = bbs.add({ image: IMG.glow, position: c3(fr, 0, -0.14, LAMPZ[0]), color: col[0], width: 1, height: 1, scale: 0.3, sizeInMeters: true, show: false, eyeOffset: new C.Cartesian3(0, 0, -0.25) }); z.bb.push(b); return { b, fr, col }; })); }
    if (z.type === 'flagman') z.pads = [z.padN, z.padF].map(p => ['stop', 'go'].map(k => { const b = bbs.add({ image: IMG[k], position: p, width: 1, height: 1, scale: 0.36, sizeInMeters: true, show: false, eyeOffset: new C.Cartesian3(0, 0, -0.3) }); z.bb.push(b); return b; }));
    // temporary markings + the dug-up strip, draped on the terrain
    const inst = [], poly = (flat, css, a = 1) => inst.push(new C.GeometryInstance({ geometry: new C.PolygonGeometry({ polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(flat)), arcType: C.ArcType.GEODESIC }), attributes: { color: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString(css).withAlpha(a)) } }));
    if (z.type !== 'mobile') { const e = z.coneS - (two ? -1 : 1) * 0.32; poly(strip(z.a - 2, z.b + 2, e - 0.07, e + 0.07), '#f59a00');
      poly(strip(z.a + 2, z.b - 2, two ? z.outer + 0.3 : z.coneS + 0.4, two ? z.coneS - 0.4 : z.outer - 0.3), '#6f5d48'); }
    if (two) { poly(strip(z.line - 0.25, z.line + 0.25, 0.2, 3.2), '#f59a00'); poly(strip(z.far - 0.25, z.far + 0.25, -3.2, -0.2), '#f59a00'); }
    if (inst.length) z.ground = viewer.scene.groundPrimitives.add(new C.GroundPrimitive({ geometryInstances: inst, classificationType: C.ClassificationType.TERRAIN, appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }) }));
    z.built = true;
  }
  function activate(z) { z.active = true; z.built = false; z.sig = z.left ? { st: 'G', t: rnd(0, 4), gL: rnd(10, 14), gO: rnd(8, 12) } : null;
    if (z.type === 'mobile') { z.arrow = [0, 1].map(k => bbs.add({ image: IMG['arrow' + k], show: false, sizeInMeters: true, width: 1.25, height: 1.25, position: C.Cartesian3.ZERO })); z.bb.push(...z.arrow); }
    try { spawnActors(z); } catch (e) { console.error('roadworks actors', e); }
    build(z).catch(e => console.error('roadworks build', e)); }
  function dispose(z) { z.active = false; z.built = false; z.tok++;
    if (z.prim) { viewer.scene.primitives.remove(z.prim); z.prim = null; } if (z.ground) { viewer.scene.groundPrimitives.remove(z.ground); z.ground = null; }
    for (const b of z.bb) bbs.remove(b); z.bb = []; z.lamps = []; z.heads = null; z.pads = null; z.arrow = null;
    for (const a of z.actors) if (!a.removed) a.remove(); z.actors = []; z.workers = []; z.van = null;
    for (const a of T.actors) if (a._rwHold === z.id) { a._rwHold = null; try { a.go(); } catch (e) {} } }

  // ------------------------------------------------------------------ other traffic: temporary limit, lane shift past the closed lane, queues at the lights
  function adapt(a) {   // once per actor: slow it through the zones; oncoming vehicles swing over to the open lane where theirs is closed
    a._rw = gen; const P = a.P; if (!P || P.route !== zr || a.static || a.kind === 'ped' || !P.cum) return;
    const n = P.n, dOf = i => P.from + P.dir * P.cum[i]; let ox = null, oy = null, capped = false;
    for (const z of zones) {
      const lo = Math.min(...z.limits.map(s => s.from)), hi = z.limEnd; if (Math.max(dOf(0), dOf(n - 1)) < lo || Math.min(dOf(0), dOf(n - 1)) > hi) continue;
      if (!(a.tag === 'works' && z.type === 'mobile')) { if (!P.lim) P.lim = new Float32Array(n).fill(60); for (let i = 0; i < n; i++) { const d = dOf(i); for (const s of z.limits) if (d >= s.from && d <= s.to) { P.lim[i] = Math.min(P.lim[i], s.v / 3.6 * 0.95); capped = true; } } }
      if (z.left && P.dir < 0 && P.side < 0) {
        if (a.tag === 'ambient' && a.s < 6 && a.d > z.a - 25 && a.d < z.far + 1) { a.remove(); return; }   // appeared inside the closed lane
        const tgt = a.kind === 'bike' ? 2.3 : 1.6, sh = tgt - P.side; if (!ox) { ox = Float64Array.from(P.x); oy = Float64Array.from(P.y); }
        for (let i = 0; i < n; i++) { const d = dOf(i), w = Math.min(1, (d - (z.a - 16)) / 14, (z.b + 16 - d) / 14); if (w <= 0) continue; const s = w * w * (3 - 2 * w) * sh;
          const p = Math.max(0, i - 1), q = Math.min(n - 1, i + 1); let tx = ox[q] - ox[p], ty = oy[q] - oy[p]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
          P.x[i] = ox[i] - ty * s; P.y[i] = oy[i] + tx * s; }   // path-left = route-right for an oncoming path
      }
    }
    if (capped) for (let i = n - 2; i >= 0; i--) P.lim[i] = Math.min(P.lim[i], Math.sqrt(P.lim[i + 1] ** 2 + 2 * 1.2 * (P.cum[i + 1] - P.cum[i])));
  }
  const carSide = () => { const F = window.FREEDRIVE; return F && F.active ? F.offset : SIM.laneAt(SIM.d) + (S.lateral || 0) + 0.25; };   // car centre, metres right of the centreline (the driver sits ~0.25 m left of it)
  function control(z, dt) {   // the lights / the flagman, and the vehicles that obey them
    const sg = z.sig, d = SIM.d, flag = z.type === 'flagman'; sg.t += dt;
    const fwd = [], onc = [];
    for (const a of T.actors) { if (a.removed || a.static || a.kind === 'ped' || !a.P || a.P.route !== zr || a.d == null) continue;
      if (a.P.dir > 0) { if (Math.abs(a.P.side - 1.6) < 2 && a.tag !== 'works') fwd.push(a); } else if (a.P.side < 0) onc.push(a); }
    const lrnIn = d > z.line - 1.5 && d < z.far - 4;
    const inF = lrnIn || fwd.some(a => a.d > z.line + 1 && a.d < z.far - 2), inO = onc.some(a => a.d < z.far - 1 && a.d > z.line - 3), oncWait = onc.some(a => a.d >= z.far - 1 && a.d < z.far + 70);
    const go = st => { sg.st = st; sg.t = 0; };
    // the approach: most of the time the learner meets a red light / STOP with a queue coming the other way
    if (!z.j.trig && d > z.line - 125 && d < z.line - 60) { z.j.trig = true;
      if (ROADWORKS.forceRed ?? Math.random() < 0.75) { const lvl = window.SETTINGS ? SETTINGS.get('traffic') : 'normal', n = lvl === 'light' ? 1 : lvl === 'normal' ? 1 + ((Math.random() * 2) | 0) : 2 + ((Math.random() * 2) | 0);
        for (let j = 0; j < n; j++) try { const a = T.spawn({ kind: Math.random() < 0.8 ? 'car' : 'van', path: { route: zr, from: z.far + 3.5 + j * 7.4, to: Math.max(0, z.a - 280), side: -1.65 }, speed: 45, followLimits: rnd(0.9, 1), tag: 'works', atEnd: 'remove' }); z.actors.push(a); onc.push(a); } catch (e) { console.warn('roadworks queue', e); }
        if (sg.st === 'G') go(flag ? 'R1' : 'A'); } else if (sg.st === 'G') sg.t = 0; }
    const gapL = z.line - d;
    if (sg.st === 'G') { if (sg.t > sg.gL && (oncWait || sg.t > sg.gL + 8)) { if (!flag) go('A'); else if (gapL < 0 || gapL > SIM.v * 1.5 + SIM.v * SIM.v / 5 + 10) go('R1'); } }
    else if (sg.st === 'A') { if (sg.t > 3) go('R1'); }
    else if (sg.st === 'R1') { if (sg.t > 2 && !inF) go('O'); }
    else if (sg.st === 'O') { if (sg.t > sg.gO || (!oncWait && sg.t > 4)) go('R2'); }
    else if (sg.st === 'R2') { if (sg.t > 2 && !inO) go(flag ? 'G' : 'RA'); }
    else if (sg.st === 'RA') { if (sg.t > 1.2) go('G'); }
    const hold = (a, m, may) => { if (may) { if (a._rwHold === z.id) { a._rwHold = null; a.go(); } return; }
      if (a._rwHold !== z.id && m < a.v * a.v / 7 - 1) return;   // too close to stop: it goes through (the other side waits until the zone is clear)
      a._rwHold = z.id; a.stopIn(Math.max(0, m)); };
    for (const a of fwd) { const m = z.line - 1 - a.hl - a.d; if (m > -1.5 && m < 150) hold(a, m, sg.st === 'G'); }
    for (const a of onc) { const m = a.d - (z.far + 1 + a.hl); if (m > -1.5 && m < 150) hold(a, m, sg.st === 'O' && !lrnIn); }
    // the learner went in against the red light while oncoming vehicles have the lane: they brake; a head-on is a crash
    if (lrnIn) for (const a of onc) { const g = a.d - d; if (a.d < z.b + 18 && g > 0 && g < 70) { if (!a._rwPanic) { a._rwPanic = true; a.stopIn(Math.min(g / 3, a.v * a.v / 12 + 0.5)); }
        if (!crash && !S.paused && g < a.hl + 3.1 && a.d > z.a - 16 && carSide() > 0.4 && (SIM.v > 0.5 || a.v > 0.5)) { crash = { a, z };
          note('fault', flag ? "Passed the flagman's STOP paddle: head-on with the oncoming vehicle" : 'Ran the temporary red light at the road works: head-on with the oncoming vehicle', true);
          SIM.pause(`💥 Head-on in the road works: the oncoming ${a.kind} had the lane. ${flag ? 'The flagman showed STOP' : 'Your temporary light was red'}: wait at the line until the queue has come through.  —  press Enter to continue`, 's3'); } }
      else if (a._rwPanic && g < -2) { a._rwPanic = false; a.go(); } }
    else for (const a of onc) if (a._rwPanic) { a._rwPanic = false; if (a._rwHold !== z.id) a.go(); }
  }
  // what the lights / paddles / lamps show
  function show(z, dt) {
    const blink = t => ((tNow * 1.5 + t) % 1) < 0.45; for (const l of z.lamps) { l.b.show = blink(l.ph); farLamp(l.b, 0.2); }
    const st = z.sig && z.sig.st;
    if (z.heads) { const near = st === 'G' ? [2] : st === 'A' ? [1] : st === 'RA' ? [0, 1] : [0], far = st === 'O' ? [2] : [0];
      [near, far].forEach((on, k) => z.heads[k].forEach((h, i) => { const li = on[i]; h.b.show = li != null; if (li != null) { h.b.position = c3(h.fr, 0, -0.14, LAMPZ[li]); h.b.color = h.col[li]; farLamp(h.b, 0.3); } })); }
    if (z.pads) { const g = [st === 'G', st === 'O']; z.pads.forEach((p, k) => { p[0].show = !g[k]; p[1].show = g[k]; }); }
    if (z.arrow && z.van && !z.van.removed && z.van.h != null) { const ll = z.van.lonlat, hd = z.van.heading * rad, p = C.Cartesian3.fromDegrees(ll[0] - Math.sin(hd) * 2.3 / (111320 * Math.cos(ll[1] * rad)), ll[1] - Math.cos(hd) * 2.3 / 110540, z.van.h + 2.85), on = ((tNow * 1.2) % 1) < 0.55;
      z.arrow[0].position = p; z.arrow[1].position = p; z.arrow[0].show = !on; z.arrow[1].show = on; }
    // workers: shovelling, walking up and down, the flagman's raised arm
    for (const w of z.workers) { const a = w.a; if (a.removed) continue;
      if (w.mode === 'walk' && a.arrived) { w.wait += dt; if (w.wait > 2.5) { w.wait = 0; const t = w.d; w.d = w.d2; w.d2 = t; try { a.setPath({ route: zr, from: w.d, to: w.d2, side: w.side }); } catch (e) { w.mode = 'stand'; } } }
      const m = a.model, j = m && m._hj, dm = m && m._hd; if (!j || !dm) continue;
      try { if (w.mode === 'dig') { const ph = tNow * 2.1 + w.ph, lean = 0.55 + 0.22 * Math.sin(ph), sy = dm.shY - dm.hipY;
          node(j.body, 0, dm.hipY - 0.04, 0, lean, 0, 0); node(j.legL, dm.hx, 0, 0, -lean - 0.12, 0, 0); node(j.legR, -dm.hx, 0, 0, -lean + 0.1, 0, 0);
          node(j.armL, dm.sx, sy, 0, -0.55 - 0.4 * Math.sin(ph), 0, 0.05); node(j.armR, -dm.sx, sy, 0, -0.75 - 0.4 * Math.sin(ph), 0, -0.05); }
        else if (w.mode === 'flag') { const sy = dm.shY - dm.hipY; node(j.armR, -dm.sx, sy, 0, -2.55, 0, -0.12); node(j.foreR, 0, -dm.ua, 0, -0.1, 0, 0); } } catch (e) { w.mode = 'stand'; } }
  }
  let M4 = null;
  function node(nd, tx, ty, tz, rx, ry, rz) {   // matrix = T · Ry · Rx · Rz (as humans.js poses its joints)
    if (!M4) M4 = new C.Matrix4(); const cx = Math.cos(rx), sx = Math.sin(rx), cy = Math.cos(ry), sy = Math.sin(ry), cz = Math.cos(rz), sz = Math.sin(rz);
    M4[0] = cy * cz + sy * sx * sz; M4[1] = cx * sz; M4[2] = -sy * cz + cy * sx * sz; M4[3] = 0; M4[4] = -cy * sz + sy * sx * cz; M4[5] = cx * cz; M4[6] = sy * sz + cy * sx * cz; M4[7] = 0;
    M4[8] = sy * cx; M4[9] = -sx; M4[10] = cy * cx; M4[11] = 0; M4[12] = tx; M4[13] = ty; M4[14] = tz; M4[15] = 1; nd.matrix = M4; }

  // ------------------------------------------------------------------ feedback
  function note(kind, msg, quiet) { const auto = !!S.auto; log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, auto }); if (log.length > 120) log.shift();
    if (!auto) stats[kind]++;
    if (!quiet && !S.paused) SIM.toast((kind === 'fault' ? '✗ ' : kind === 'warn' ? '⚠ ' : '✓ ') + msg + (auto && kind === 'ok' ? ' (autopilot)' : ''), kind === 'fault' ? 's3' : kind === 'ok' ? 'ok' : '', kind === 'fault' ? 5500 : 3500);
    render(); }
  const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const NAME = { narrow: 'works at the right edge', lights: 'temporary lights', flagman: 'flagman', mobile: 'mobile works' };
  function panelHtml() { const col = { fault: '#ff4d4f', warn: '#ffb020', ok: '#2ecc71' }, ic = { fault: '✗', warn: '⚠', ok: '✓' }, last = log.slice(-4).reverse(), nx = zones.find(z => z.limEnd > SIM.d);
    return `<div class="scDb" style="border-left-color:#ff8a00"><b>Road works</b> <span>${zones.length} on this route · ${stats.passed} passed · ✗ ${stats.fault} · ⚠ ${stats.warn} · ✓ ${stats.ok}${nx ? ` · next: ${NAME[nx.type]} (${nx.lim}) in ${Math.max(0, Math.round((nx.a - SIM.d) / 10) * 10)} m` : ''}</span>` +
      last.map(e => `<br><b style="color:${col[e.kind]}">${ic[e.kind]}</b> <span>${esc(e.msg)}${e.auto ? ' (autopilot)' : ''}</span>`).join('') + '</div>'; }
  function render() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }
  function hookPanel() {   // "Road works" block at the end of whatever life.js / signals.js / bikes.js put into the scenarios panel (SCENARIOS.extra)
    const SC = window.SCENARIOS; if (!SC) return; const desc = Object.getOwnPropertyDescriptor(SC, 'extra') || {}; let plain = desc.get ? null : SC.extra;
    const prev = () => desc.get ? desc.get.call(SC) : plain, mine = () => { let h = ''; try { const f = prev(); h = typeof f === 'function' ? f() : ''; } catch (e) {} return h + panelHtml(); };
    try { Object.defineProperty(SC, 'extra', { configurable: true, get: () => mine, set: f => { if (f === mine) return; if (desc.set) desc.set.call(SC, f); else plain = f; } }); } catch (e) { console.warn('roadworks: panel', e); } }

  // ------------------------------------------------------------------ judging + autopilot
  function judge(z, dt, d) {
    const j = z.j, kmh = SIM.v * 3.6, auto = S.auto, side = carSide(), fault = m => { j.faults++; note('fault', m); };
    if (d < z.from - 260) { if (j.heads || j.in || j.trig) resetJudge(z); return; }
    if (!j.heads && d > z.from - 60 && d < z.a) { j.heads = true; if (z.say && !auto) note('warn', 'Road works ahead: slow down and watch for workers'); }
    const inside = d >= z.limStart - 5 && d < z.limEnd;
    if (prevD < z.limStart - 5 && inside) { j.in = true; j.vAt = kmh; } else if (inside && !j.in) { j.in = true; j.vAt = null; }
    if (inside) {
      const lim = SIM.limitAt(d) || z.lim;
      if (kmh > lim + 3) { j.over += dt; if (j.over > 1.5 && tNow - j.lastSp > 10) { j.lastSp = tNow; fault(`Speeding in road works: ${kmhOf(SIM.v)} km/h in a ${lim} zone (workers present)`); } } else j.over = 0;
      // workers: the moment the car is next to one
      for (const w of z.workers) { if (w.a.removed || w.mode === 'flag') continue; const wd = w.a.d != null ? w.a.d : w.d, rel = wd - (d + 0.4);
        if (rel > 30) w.judged = false; if (w.judged || Math.abs(rel) > 2.6) continue; w.judged = true; const air = Math.abs(w.side - side) - 0.9 - 0.25; j.vMaxW = Math.max(j.vMaxW, kmh);
        if (air < 1.5 && kmh > 10) { if (!j.wClose) fault(`Too close to a worker: ${Math.max(0, air).toFixed(1)} m of room at ${kmhOf(SIM.v)} km/h (keep 1.5 m, or walking pace)`); j.wClose = true; }
        else if (air < 3 && kmh > 33 && !j.wFast) { j.wFast = true; fault(`Too fast past the workers: ${kmhOf(SIM.v)} km/h (30 at most right next to workers)`); } }
      if (z.type !== 'mobile' && !j.cones && d > z.a - 2 && d < z.b + 2 && (z.left ? side - 0.9 < z.coneS + 0.12 : side + 0.9 > z.coneS - 0.12)) { j.cones = true; fault('You hit the cones of the road works: stay in your lane'); }
      const B = window.BIKES; if (!j.ovt && !auto && d > z.limStart && d < z.b && ((B && B.overtaking && (S.lateral || 0) < -0.8) || (!z.left && (S.lateral || 0) < -1.3))) { j.ovt = true; fault('Overtaking in the road works zone: stay behind until the end of the works'); }
    }
    if (z.left) { const st = z.sig.st, X = z.line - 1.5, flag = z.type === 'flagman';
      if (st === 'A' && j.amber == null) j.amber = { gap: z.line - 2.7 - d, v: SIM.v }; else if (st !== 'A' && st !== 'R1') j.amber = null;
      if (st !== 'G' && SIM.v < 0.3 && d > z.line - 45 && d < X) j.waited = true;
      if (prevD < X && d >= X && !j.crossed) { j.crossed = true;
        if (st === 'A') { if (j.amber && j.amber.gap > j.amber.v * 1 + j.amber.v * j.amber.v / 8) note('warn', 'Amber at the temporary light: stop when you can do so safely'); }
        else if (st !== 'G') fault(flag ? "Passed the flagman's STOP paddle: wait until he shows GO" : 'Ran the temporary red light at the road works');
        else if (j.waited) note('ok', flag ? "Waited for the flagman's GO at the road works" : 'Waited at the temporary red light, went on green'); }
      if (d < X - 60) j.crossed = false; }
    if (j.in && d >= z.limEnd) { j.in = false; stats.passed++;
      if (!j.faults) note('ok', j.vAt != null && j.vAt <= z.lim + 3 ? `Road works passed correctly: already at ${Math.round(j.vAt)} km/h at the ${z.lim} sign${j.vMaxW ? `, ${Math.round(j.vMaxW)} km/h past the workers` : ''}` : `Road works passed without a fault${j.vAt != null ? ` (but be down to ${z.lim} AT the sign, not after it)` : ''}`); else render(); }
  }
  function autopilot(z, d) {   // brake to the temporary limit before its sign; stop at the temporary line while it is not green
    let cap = Infinity; for (const s of z.limits) { const g = s.from - 5 - d; if (g > -0.6 && g < 220) cap = Math.min(cap, Math.sqrt(((s.v - 1.5) / 3.6) ** 2 + 2 * 1.5 * Math.max(0, g))); }
    if (z.left && d < z.line - 1.5 && d > z.line - 160) { const st = z.sig.st, gap = z.line - 4 - d;   // stops with the bumper ~1.3 m before the line
      if (st !== 'G' && !(st === 'A' && gap < SIM.v * SIM.v / 7)) { cap = Math.min(cap, gap <= 0.3 ? 0 : Math.sqrt(2 * 1.8 * gap) + 0.3);
        if (gap <= 0.3) { if (z.j.holdD == null) z.j.holdD = d; S.d = Math.min(S.d, z.j.holdD); } }   // standing at the line: no creeping while core's autopilot keeps nudging
      else z.j.holdD = null; }
    if (cap < Infinity) { if (cap < 3.2 && window.SCENARIOS && SCENARIOS.hold) SCENARIOS.hold(); if (SIM.v > cap) SIM.v = cap; }
  }

  function tick(dt) {
    const r = SIM.route; if (!r || r !== zr || S.mode !== 'drive' || SIM.loading) return;
    const d = SIM.d, run = !S.paused; if (run) tNow += dt;
    if (Math.abs(d - prevD) > 60) prevD = d;   // jumped (N / B / J / Home)
    for (const z of zones) { const want = d > z.a - 600 && d < (z.far || z.b) + 160;
      if (want && !z.active) activate(z); else if (!want && z.active) dispose(z);
      if (!z.active) { if (d < z.from - 260 && (z.j.heads || z.j.trig || z.j.in)) resetJudge(z); continue; }
      try { if (run && z.left) control(z, dt); show(z, run ? dt : 0); if (run) { judge(z, dt, d); if (S.auto) autopilot(z, d); } } catch (e) { console.error('roadworks', e); } }
    if (run) for (const a of T.actors) if (a._rw !== gen && !a.removed) try { adapt(a); } catch (e) { console.error('roadworks adapt', e); a._rw = gen; }
    prevD = d;
  }
  function load(r, opts) { for (const z of zones) if (z.active) dispose(z); gen++; zr = r; prevD = SIM.d;
    try { zones = opts && opts.only ? (() => { const out = []; for (let a = opts.from || 240; a < r._len - 400; a += 10) { const len = opts.len || (opts.only === 'narrow' ? 110 : opts.only === 'mobile' ? 150 : 70); if (suit(r, a, a + len, opts.only, out)) { out.push(makeZone(r, opts.only, a, len)); break; } } return out; })() : generate(r); } catch (e) { console.error('roadworks: placement failed', e); zones = []; }
    ROADWORKS.zones = zones; dropParked(); render();
    console.info('roadworks:', zones.map(z => `${z.type} ${Math.round(z.a)}–${Math.round(z.b)} m (${z.base}→${z.lim})`).join(' · ') || 'none on this route'); }

  const ROADWORKS = window.ROADWORKS = {
    zones, log, stats, panelHtml, forceRed: null,
    regen: opts => load(SIM.route, opts), _tick: dt => tick(dt),
    init(sim) {
      SIM = sim; C = SIM.Cesium; viewer = SIM.viewer; T = window.TRAFFIC; S = SIM.state; if (!T || !SIM.limitOverride) { console.warn('roadworks: needs traffic.js and SIM.limitOverride'); return; }
      makeAtlas(); IMG.glow = glowImg(); IMG.stop = paddleImg(false); IMG.go = paddleImg(true); IMG.arrow0 = arrowImg(false); IMG.arrow1 = arrowImg(true);
      bbs = viewer.scene.primitives.add(new C.BillboardCollection());
      // the temporary limit, for the roundel, the coach clamp, the autopilot, the examiner and the speeding checks of the other modules
      SIM.limitOverride((d, r, base) => { if (r !== zr) return null; for (const z of zones) { if (d < z.from - 5 || d > z.limEnd) continue; let v = null; for (const s of z.limits) if (d + 5 >= s.from && d < s.to) v = Math.min(v ?? 999, s.v); if (v != null) return Math.min(base || 99, v); } return null; });
      SIM.onRoute(r => load(r)); SIM.onTick(tick); hookPanel();
      if (window.SETTINGS) SETTINGS.on('traffic', () => setTimeout(dropParked, 0));
      addEventListener('keydown', e => { if (e.key === 'Enter' && crash) { const c = crash; crash = null; try { c.a.remove(); } catch (x) {} SIM.resume(); } });
    },
  };
})();
