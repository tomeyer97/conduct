// Cossonay 3D Drive — traffic: actor system (cars, vans, buses, trucks, bikes, pedestrians) + light ambient traffic.
//
// ======================= API (window.TRAFFIC) — stable, used by scenarios.js =======================
// TRAFFIC.spawn(spec) -> actor
//   spec.kind      'car' | 'van' | 'bus' | 'truck' | 'bike' | 'ped'            (default 'car')
//   spec.path      [[lon,lat], ...]  polyline the actor follows (first point = start), OR
//                  { route: routeObj, from: d0, to: d1, side: metres }
//                     route = a SIM.ROUTES entry (default SIM.route); from/to = metres along the route.
//                     to < from  => the actor drives AGAINST the route direction (oncoming).
//                     side = metres to the RIGHT of the route centreline, in the ROUTE's frame (same as SIM.cartAt):
//                     learner lane = +1.6, oncoming lane = -1.6. Default: +1.6 if to > from, else -1.6.
//   spec.speed     cruise speed m/s (default: car 13.9, bus/truck 11, bike 5.5, ped 1.35). speed 0 = parked/standing.
//   spec.startDelay seconds the actor waits (visible, standing at the start of its path) before it sets off
//   spec.accel     m/s² (optional)          spec.color  css colour (optional; random car colour otherwise)
//   spec.onArrive  fn(actor) called once when it reaches the end of its path
//   spec.stopAt    [{ at: metresAlongPath, wait: seconds }]  brakes to a halt at `at`, waits, drives on.
//                  wait omitted / Infinity => waits until actor.go()
//   spec.tag       string; TRAFFIC.clear(tag) removes all actors with that tag
//   Extras (all optional):
//   spec.atEnd     'remove' (default for vehicles: drives off the end at speed and disappears)
//                  | 'stop' (default for 'ped': brakes to a halt at the end and stays until removed)
//   spec.v0        initial speed m/s (default 0; e.g. spawn already rolling)
//   spec.s0        start this many metres along the path
//   spec.solid     false => the learner can drive through it. Default: vehicles + bikes solid, pedestrians not.
//                  (Solid actors ahead in the learner's lane clamp the learner's speed so it never drives through
//                   them; set TRAFFIC.guard = false to disable that globally.)
//   spec.followLimits  number f: also obey the route speed limits × f (route paths only)
//   spec.scale     model scale factor (e.g. 0.72 for a child)     spec.sampleTerrain  false => polyline path without a terrain query (uses loaded tiles)
//   actor.face(deg|null)  pedestrians: turn the body to a compass heading (smoothly, ~140°/s); null = face along the path again
//   actor.setPath(path, stopAt?)  replace the path from the actor's current spot (path[0] should be where it stands)
//   spec.model     'car' | 'van' | 'bus' | 'lorry' | 'milktruck' | 'bike' | 'ped' to override the model
//   spec.human     pedestrians (humans.js): { child, senior, hivis } to choose the kind of person (default: child if spec.scale < 0.85,
//                  otherwise a random adult, slow walkers are often seniors); actor.setHuman({ child: true }) swaps the figure later
// actor: { id, kind, tag,
//          s (getter, metres along its path), v (m/s), lonlat ([lon,lat]), d (route metres for route paths, else null),
//          heading (compass degrees), length (m), pathLength (m), stopped (bool), arrived (bool), removed (bool),
//          setSpeed(v)   change cruise speed (accelerates/brakes smoothly),
//          stopIn(m)     brake to a halt `m` metres further along the path and hold there until go(),
//          go()          release a stopIn / an indefinite stopAt wait / a startDelay,
//          remove() }
// TRAFFIC.actors                 live array of all actors (ambient ones have tag 'ambient')
// TRAFFIC.clear(tag?)            remove actors with that tag (no tag: everything, incl. ambient)
// TRAFFIC.near(lon, lat, radiusM)  -> actors within radius (metres)
// TRAFFIC.ambient(on?)           switch ambient traffic on/off (no arg: returns state). Key 'T' toggles it.
// TRAFFIC.guard                  true: learner cannot drive through a solid actor ahead in its lane (SIM.v is clamped so it
//                                queues ~2 m + 0.7 s behind; route-path actors count when within 1.5 m of the learner's lane,
//                                polyline-path actors when straight ahead within 25 m). Toasts a "too close" warning.
// TRAFFIC.maxAmbient             cap on moving ambient actors (default 22).  TRAFFIC._tick(dt): test hook.
// Behaviour: actors sit on the terrain, face along their path, slow for bends, keep an IDM gap to anything ahead on
// their path (other actors, pedestrians crossing, the learner's car), never spawn inside the learner's car, and
// freeze while SIM is paused.
// ====================================================================================================
(() => {
  let SIM, C, viewer, globe;
  const actors = [];
  const T = window.TRAFFIC = { actors, guard: true, maxAmbient: 22 };
  const rad = Math.PI / 180;
  const ORG = [6.51, 46.61], KX = 111320 * Math.cos(ORG[1] * rad), KY = 110540;   // flat local frame (metres)
  const X = lon => (lon - ORG[0]) * KX, Y = lat => (lat - ORG[1]) * KY;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ------------------------------------------------------------------ procedural models (glTF built in JS)
  const lin = css => { const c = C.Color.fromCssColorString(css); return [c.red ** 2.2, c.green ** 2.2, c.blue ** 2.2]; };
  class Mesh {
    constructor() { this.p = []; this.n = []; this.c = []; }
    tri(a, b, c, col, ref) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (ref) { const mx = (a[0] + b[0] + c[0]) / 3 - ref[0], my = (a[1] + b[1] + c[1]) / 3 - ref[1], mz = (a[2] + b[2] + c[2]) / 3 - ref[2];
        if (mx * nx + my * ny + mz * nz < 0) { const t = b; b = c; c = t; nx = -nx; ny = -ny; nz = -nz; } }
      this.p.push(...a, ...b, ...c); this.n.push(nx, ny, nz, nx, ny, nz, nx, ny, nz); this.c.push(...col, ...col, ...col);
    }
    quad(a, b, c, d, col, ref) { this.tri(a, b, c, col, ref); this.tri(a, c, d, col, ref); }
    // hexahedron: bottom rect (half-width wb, z from zb0..zb1 at y0), top rect (half-width wt, z zt0..zt1 at y1). x = sideways, y = up, z = forward
    hexa(wb, wt, y0, y1, zb0, zb1, zt0, zt1, col, cx = 0) {
      const A = [cx - wb, y0, zb0], B = [cx + wb, y0, zb0], Cc = [cx + wb, y0, zb1], D = [cx - wb, y0, zb1];
      const E = [cx - wt, y1, zt0], F = [cx + wt, y1, zt0], G = [cx + wt, y1, zt1], H = [cx - wt, y1, zt1];
      const ref = [cx, (y0 + y1) / 2, (zb0 + zb1 + zt0 + zt1) / 4];
      this.quad(A, B, Cc, D, col, ref); this.quad(E, F, G, H, col, ref); this.quad(A, B, F, E, col, ref);
      this.quad(D, Cc, G, H, col, ref); this.quad(A, D, H, E, col, ref); this.quad(B, Cc, G, F, col, ref);
    }
    box(cx, cy, cz, sx, sy, sz, col) { this.hexa(sx / 2, sx / 2, cy - sy / 2, cy + sy / 2, cz - sz / 2, cz + sz / 2, cz - sz / 2, cz + sz / 2, col, cx); }
    cylX(cx, cy, cz, r, w, col, seg = 12, capCol = col) {   // cylinder with its axis along x (a wheel)
      const x0 = cx - w / 2, x1 = cx + w / 2, ref = [cx, cy, cz];
      for (let k = 0; k < seg; k++) { const a0 = k / seg * 2 * Math.PI, a1 = (k + 1) / seg * 2 * Math.PI;
        const y0 = cy + Math.cos(a0) * r, z0 = cz + Math.sin(a0) * r, y1 = cy + Math.cos(a1) * r, z1 = cz + Math.sin(a1) * r;
        this.quad([x0, y0, z0], [x1, y0, z0], [x1, y1, z1], [x0, y1, z1], col, ref);
        this.tri([x0, cy, cz], [x0, y0, z0], [x0, y1, z1], capCol, ref); this.tri([x1, cy, cz], [x1, y0, z0], [x1, y1, z1], capCol, ref); }
    }
    shadow(w, z0, z1) { const y = 0.04, c = [0.012, 0.012, 0.012]; this.quad([-w, y, z0], [w, y, z0], [w, y, z1], [-w, y, z1], c, [0, -1, 0]); }
    wheels(xs, zs, r, w) { const ty = lin('#15171a'), hub = lin('#9aa0a8');
      for (const z of zs) for (const sx of [-1, 1]) { this.cylX(sx * xs, r, z, r, w, ty, 12); this.cylX(sx * (xs + w / 2), r, z, r * 0.55, 0.03, hub, 8); } }
    toUrl() {
      const n = this.p.length / 3, f = new Float32Array(n * 9); f.set(this.p, 0); f.set(this.n, n * 3); f.set(this.c, n * 6);
      const u8 = new Uint8Array(f.buffer); let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9]; for (let i = 0; i < n * 3; i++) { const k = i % 3, v = this.p[i]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
      const g = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0, mode: 4 }] }],
        materials: [{ pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.05, roughnessFactor: 0.6 }, doubleSided: true }],
        buffers: [{ uri: 'data:application/octet-stream;base64,' + btoa(bin), byteLength: u8.length }],
        bufferViews: [0, 1, 2].map(k => ({ buffer: 0, byteOffset: k * n * 12, byteLength: n * 12, target: 34962 })),
        accessors: [{ bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min: mn, max: mx }, { bufferView: 1, componentType: 5126, count: n, type: 'VEC3' }, { bufferView: 2, componentType: 5126, count: n, type: 'VEC3' }] };
      return URL.createObjectURL(new Blob([JSON.stringify(g)], { type: 'model/gltf+json' }));
    }
  }
  const GLASS = '#1c2733', LAMP = '#fff6d0', TAIL = '#c1121f';
  const BUILD = {
    car(col) { const m = new Mesh(), b = lin(col), g = lin(GLASS), dk = lin('#1a1c20');
      m.shadow(1.0, -2.3, 2.3);
      m.hexa(0.9, 0.88, 0.28, 0.82, -2.15, 2.15, -2.1, 2.02, b);                 // body
      m.hexa(0.9, 0.9, 0.2, 0.3, -2.1, 2.1, -2.1, 2.1, dk);                      // sill / bumper shadow line
      m.hexa(0.84, 0.68, 0.82, 1.4, -1.75, 0.95, -1.3, 0.2, g);                  // glasshouse
      m.hexa(0.7, 0.68, 1.4, 1.45, -1.32, 0.22, -1.25, 0.15, b);                 // roof
      m.hexa(0.86, 0.7, 0.82, 1.41, -0.42, -0.3, -0.42, -0.36, b);               // B pillar
      m.wheels(0.8, [1.38, -1.32], 0.33, 0.22);
      for (const sx of [-0.62, 0.62]) { m.box(sx, 0.66, 2.1, 0.38, 0.14, 0.12, lin(LAMP)); m.box(sx, 0.7, -2.13, 0.36, 0.14, 0.08, lin(TAIL)); }
      m.box(0, 0.45, 2.14, 0.5, 0.11, 0.03, lin('#f4f4f4')); m.box(0, 0.5, -2.16, 0.5, 0.11, 0.03, lin('#f4f4f4'));   // number plates
      return m; },
    van(col) { const m = new Mesh(), b = lin(col), g = lin(GLASS), dk = lin('#1a1c20');
      m.shadow(1.08, -2.7, 2.7);
      m.hexa(0.98, 0.98, 0.3, 1.15, -2.55, 2.55, -2.55, 2.45, b);
      m.hexa(0.98, 0.98, 0.22, 0.32, -2.5, 2.5, -2.5, 2.5, dk);
      m.hexa(0.98, 0.94, 1.15, 2.15, -2.55, 1.45, -2.5, 1.4, b);                  // cargo box
      m.hexa(0.95, 0.9, 1.15, 2.1, 1.45, 2.4, 1.4, 1.62, g);                      // cab glass
      m.hexa(0.92, 0.92, 2.08, 2.15, 1.3, 1.66, 1.3, 1.62, b);
      m.box(0, 1.62, -2.54, 1.5, 0.6, 0.06, g); m.box(0, 1.2, -2.56, 0.04, 1.7, 0.04, dk);   // rear windows, door gap
      m.wheels(0.9, [1.7, -1.55], 0.36, 0.24);
      for (const sx of [-0.7, 0.7]) { m.box(sx, 0.8, 2.52, 0.36, 0.16, 0.1, lin(LAMP)); m.box(sx * 1.25, 1.3, -2.56, 0.12, 0.5, 0.06, lin(TAIL)); }
      return m; },
    bus(col) { const m = new Mesh(), b = lin(col), g = lin(GLASS), dk = lin('#1a1c20');
      m.shadow(1.35, -6.0, 6.0);
      m.hexa(1.27, 1.27, 0.35, 3.05, -5.8, 5.8, -5.75, 5.7, b);
      m.hexa(1.25, 1.25, 0.25, 0.37, -5.7, 5.7, -5.7, 5.7, dk);
      m.box(0, 2.0, -0.2, 2.58, 0.95, 10.4, g);                                    // side window band
      m.box(0, 1.95, 5.72, 2.3, 1.5, 0.12, g);                                     // windscreen
      m.box(0, 2.2, -5.78, 2.1, 0.8, 0.06, g);                                     // rear window
      m.box(0, 1.28, 0, 2.57, 0.14, 11.3, lin('#d11a1a'));                         // red PostBus stripe
      m.box(0, 2.82, 5.76, 1.6, 0.26, 0.06, lin('#141414'));                       // destination display
      m.wheels(1.14, [3.6, -3.3], 0.5, 0.3);
      for (const sx of [-0.95, 0.95]) { m.box(sx, 0.75, 5.78, 0.36, 0.18, 0.08, lin(LAMP)); m.box(sx, 0.9, -5.8, 0.3, 0.3, 0.06, lin(TAIL)); }
      return m; },
    lorry(col) { const m = new Mesh(), b = lin(col), g = lin(GLASS), dk = lin('#1a1c20'), bx = lin('#e9e9e4');
      m.shadow(1.35, -4.5, 4.5);
      m.hexa(1.2, 1.2, 0.55, 1.05, -4.2, 4.2, -4.2, 4.2, dk);                      // chassis
      m.hexa(1.22, 1.2, 1.0, 3.0, 2.25, 4.25, 2.25, 4.1, b);                       // cab
      m.box(0, 2.3, 4.2, 2.2, 0.85, 0.12, g); m.box(0, 2.35, 3.6, 2.46, 0.7, 0.9, g);
      m.hexa(1.27, 1.27, 1.05, 3.7, -4.25, 2.05, -4.25, 2.05, bx);                 // box body
      m.wheels(1.1, [3.3, -2.3, -3.5], 0.52, 0.32);
      for (const sx of [-0.9, 0.9]) { m.box(sx, 0.85, 4.25, 0.34, 0.18, 0.08, lin(LAMP)); m.box(sx, 0.85, -4.26, 0.3, 0.2, 0.06, lin(TAIL)); }
      return m; },
    bike(col) { const m = new Mesh(), j = lin(col), fr = lin('#22262b'), skin = lin('#d9a37c'), tr = lin('#1d2740');
      const ty = lin('#111'); m.cylX(0, 0.34, 0.52, 0.34, 0.05, ty, 14, lin('#8a8f96')); m.cylX(0, 0.34, -0.52, 0.34, 0.05, ty, 14, lin('#8a8f96'));
      m.hexa(0.025, 0.025, 0.34, 0.9, -0.52, -0.46, -0.2, -0.14, fr);              // seat stays
      m.hexa(0.025, 0.025, 0.34, 0.98, 0.46, 0.52, 0.3, 0.36, fr);                 // fork
      m.box(0, 0.62, 0.08, 0.05, 0.06, 0.6, fr); m.box(0, 0.9, 0.05, 0.05, 0.05, 0.5, fr);
      m.box(0, 1.0, 0.36, 0.44, 0.04, 0.04, fr); m.box(0, 0.94, -0.2, 0.14, 0.05, 0.26, ty);   // bars, saddle
      m.hexa(0.19, 0.21, 0.95, 1.52, -0.3, -0.06, 0.0, 0.26, j);                   // torso leaning forward
      m.box(0, 1.66, 0.22, 0.2, 0.24, 0.22, skin); m.box(0, 1.76, 0.21, 0.24, 0.12, 0.28, lin('#f2f2f2'));   // head + helmet
      for (const sx of [-0.12, 0.12]) { m.hexa(0.06, 0.06, 0.42, 0.98, 0.02, 0.14, -0.22, -0.1, tr, sx);     // legs
        m.hexa(0.045, 0.045, 1.0, 1.42, 0.3, 0.38, 0.12, 0.2, j, sx * 1.5); }                               // arms
      return m; },
    ped(col) { const m = new Mesh(), j = lin(col), tr = lin('#27303f'), skin = lin('#d9a37c');
      for (const sx of [-0.1, 0.1]) m.box(sx, 0.43, 0, 0.15, 0.86, 0.18, tr);
      m.box(0, 1.16, 0, 0.44, 0.62, 0.24, j); for (const sx of [-0.28, 0.28]) m.box(sx, 1.14, 0, 0.1, 0.6, 0.12, j);
      m.box(0, 1.62, 0, 0.2, 0.26, 0.21, skin); m.box(0, 1.76, -0.01, 0.22, 0.07, 0.23, lin('#3a2a1c'));
      return m; },
  };
  const SAMPLE = 'https://raw.githubusercontent.com/CesiumGS/cesium/main/Apps/SampleData/models/';
  // model definitions: len/wid in metres (after scale); yaw = model's forward vs our +X forward (radians)
  const DEFS = {
    car: { build: 'car', len: 4.3, wid: 1.8 }, van: { build: 'van', len: 5.1, wid: 1.96 }, bus: { build: 'bus', len: 11.6, wid: 2.55 },
    lorry: { build: 'lorry', len: 8.5, wid: 2.5 }, bike: { build: 'bike', len: 1.8, wid: 0.6 }, pedbox: { build: 'ped', len: 0.5, wid: 0.5 },
    milktruck: { url: SAMPLE + 'CesiumMilkTruck/CesiumMilkTruck.glb', len: 5.6, wid: 2.4, scale: 1.0, yaw: 0, fallback: 'van' },
    ped: { url: SAMPLE + 'CesiumMan/Cesium_Man.glb', len: 0.5, wid: 0.5, scale: 1.25, yaw: 0, anim: true, fallback: 'pedbox' },
    human: { human: true, len: 0.5, wid: 0.5, fallback: 'ped' },   // procedural people from humans.js (window.HUMANS); real metres, posed per frame
  };
  const KIND = {   // a = accel, b = comfy braking, v = default cruise, s0 = standstill gap
    car: { model: 'car', a: 2.3, b: 2.6, v: 13.9, s0: 2.2 }, van: { model: 'van', a: 1.9, b: 2.4, v: 13.9, s0: 2.4 },
    bus: { model: 'bus', a: 1.2, b: 1.8, v: 11, s0: 2.8 }, truck: { model: 'lorry', a: 1.0, b: 1.8, v: 11, s0: 3 },
    bike: { model: 'bike', a: 1.0, b: 2.0, v: 5.5, s0: 1.2 }, ped: { model: 'ped', a: 1.6, b: 2.5, v: 1.35, s0: 0.5 },
  };
  const CAR_COLORS = ['#c9ccd1', '#c9ccd1', '#2b2e33', '#2b2e33', '#f2f2f0', '#f2f2f0', '#6b7078', '#1f3f7a', '#8f1d1d', '#27503a', '#b9b3a2', '#3a6ea8'];
  const DEF_COLOR = { van: ['#f2f2f0', '#f2f2f0', '#c9ccd1', '#2f5d9c', '#d9a514'], bus: ['#FFCC00'], lorry: ['#2f5d9c', '#b02a2a', '#e8e8e8', '#2c7a4b'],
    bike: ['#e0432b', '#f2c21a', '#2e8ae6', '#35b06b'], pedbox: ['#b33a3a', '#2f5d9c', '#3d7a4a', '#7a5a9c', '#c98a1c'] };
  const urlCache = new Map(), pool = new Map(), failed = new Set();
  function modelUrl(defName, color, a) { const def = DEFS[defName]; if (def.url) return def.url; if (def.human) return window.HUMANS.url(a.human);
    const k = defName + '|' + color; let u = urlCache.get(k); if (!u) { u = BUILD[def.build](color).toUrl(); urlCache.set(k, u); } return u; }
  // acquire a Cesium Model for an actor (pooled per url)
  async function acquire(a) {
    let defName = a.defName; if (failed.has(defName)) defName = DEFS[defName].fallback; const tok = a._acq = (a._acq || 0) + 1;
    const def = DEFS[defName], url = modelUrl(defName, a.color, a), free = pool.get(url);
    let m = free && free.pop(); if (m && m._human) humanPooled--;
    if (!m) {
      try { m = await C.Model.fromGltfAsync({ url, scale: def.scale || 1, shadows: C.ShadowMode.DISABLED, allowPicking: false, show: false, incrementallyLoadTextures: false });
      } catch (e) { console.warn('traffic model failed', defName, e); if (def.fallback && !failed.has(defName)) { failed.add(defName); return acquire(a); } return; }
      m._url = url; m._st = { phase: 0 };
      viewer.scene.primitives.add(m);
      if (def.human) { const hd = a.human; m._human = true; m.readyEvent.addEventListener(() => { try { window.HUMANS.bind(m, hd); } catch (e) { console.warn(e); } }); }
      if (def.anim) m.readyEvent.addEventListener(() => { try { m.activeAnimations.animateWhilePaused = true; const st = m._st;
        m.activeAnimations.addAll({ loop: C.ModelAnimationLoop.REPEAT, animationTime: dur => (st.phase / dur) % 1 }); } catch (e) { console.warn(e); } });
      m.errorEvent.addEventListener(e => console.warn('traffic model error', defName, e));
    }
    if (a.removed || tok !== a._acq) { release(m); return; }
    a.def = def; a.model = m; m.scale = def.human ? 1 : (def.scale || 1) * (a.scale || 1); a.yc = Math.cos(def.yaw || 0); a.ys = Math.sin(def.yaw || 0);
    if (def.url && a.tint) { m.color = C.Color.fromCssColorString(a.tint); m.colorBlendMode = C.ColorBlendMode.MIX; m.colorBlendAmount = 0.45; } else if (def.url) m.colorBlendAmount = 0;
    a.dirty = true;
  }
  let humanPooled = 0;   // people are many different models: keep only a few hidden ones around
  function release(m) { m.show = false; let f = pool.get(m._url); if (!f) pool.set(m._url, f = []);
    if (m._human ? f.length < 2 && humanPooled < 28 : f.length < 8) { f.push(m); if (m._human) humanPooled++; } else viewer.scene.primitives.remove(m); }

  // ------------------------------------------------------------------ paths (flat local metres)
  const cumCache = new WeakMap();
  function routeCum(r) { if (r._cum) return r._cum; let c = cumCache.get(r); if (!c) { c = [0]; for (let i = 1; i < r.line.length; i++) c.push(c[i - 1] + SIM.dist(r.line[i - 1], r.line[i])); cumCache.set(r, c); } return c; }
  function routePt(r, d, out) { const c = routeCum(r), L = r.line; let lo = 0, hi = c.length - 1; d = clamp(d, 0, c[hi]);
    while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; } const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1);
    out[0] = L[lo][0] + (L[hi][0] - L[lo][0]) * t; out[1] = L[lo][1] + (L[hi][1] - L[lo][1]) * t; return out; }
  const rp0 = [0, 0], rp1 = [0, 0], rp2 = [0, 0];
  function routeXY(r, d, side, out) {   // local metres of the point `side` m right of the centreline (same smoothing as core's headingAt)
    const len = routeCum(r)[r.line.length - 1]; routePt(r, d, rp0); routePt(r, Math.max(0, d - 6), rp1); routePt(r, Math.min(len, d + 10), rp2);
    let hx = X(rp2[0]) - X(rp1[0]), hy = Y(rp2[1]) - Y(rp1[1]); const l = Math.hypot(hx, hy) || 1; hx /= l; hy /= l;
    out[0] = X(rp0[0]) + hy * side; out[1] = Y(rp0[1]) - hx * side; out[2] = hx; out[3] = hy; return out; }
  function finishPath(xs, ys, P) {
    const n = xs.length, x = new Float64Array(n), y = new Float64Array(n), cum = new Float64Array(n), cap = new Float32Array(n);
    for (let i = 0; i < n; i++) { x[i] = xs[i]; y[i] = ys[i]; if (i) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]); }
    P.n = n; P.x = x; P.y = y; P.cum = cum; P.cap = cap; P.len = cum[n - 1];
    // bend speed cap: heading change over ~±6 m => radius => v = sqrt(a_lat * r)
    for (let i = 0; i < n; i++) { let a = i, b = i; while (a > 0 && cum[i] - cum[a] < 6) a--; while (b < n - 1 && cum[b] - cum[i] < 6) b++;
      let v = 60; if (a < i && b > i) { const ax = x[i] - x[a], ay = y[i] - y[a], bx = x[b] - x[i], by = y[b] - y[i];
        const ang = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)); if (ang > 0.02) v = Math.sqrt(2.3 * ((cum[b] - cum[a]) / 2) / ang); }
      cap[i] = clamp(v, 2.4, 60); }
    for (let i = n - 2; i >= 0; i--) cap[i] = Math.min(cap[i], Math.sqrt(cap[i + 1] ** 2 + 2 * 1.7 * (cum[i + 1] - cum[i])));   // brake early enough
    return P;
  }
  const tmp4 = [0, 0, 0, 0];
  function makePath(p, followLimits, noSample) {
    const xs = [], ys = [];
    if (Array.isArray(p)) {
      let px, py; for (const q of p) { const x = X(q[0]), y = Y(q[1]);
        if (px != null) { const L = Math.hypot(x - px, y - py); if (L < 0.05) continue; const k = Math.ceil(L / 4); for (let j = 1; j < k; j++) { xs.push(px + (x - px) * j / k); ys.push(py + (y - py) * j / k); } }
        xs.push(x); ys.push(y); px = x; py = y; }
      if (xs.length === 1) { xs.push(xs[0] + 0.01); ys.push(ys[0]); }
      const P = finishPath(xs, ys, {});
      // exact terrain heights for the path (independent of which tiles are loaded), like core does for the route
      const pos = []; for (let i = 0; i < P.n; i++) pos.push(new C.Cartographic((ORG[0] + P.x[i] / KX) * rad, (ORG[1] + P.y[i] / KY) * rad));
      if (!noSample) SIM.sampleHeights(pos, false).then(res => { if (res.every(c => c.height != null)) P.h = Float32Array.from(res, c => c.height); }).catch(() => {});
      return P;
    }
    const r = p.route || SIM.route, len = routeCum(r)[r.line.length - 1];
    const from = clamp(p.from ?? 0, 0, len), to = clamp(p.to ?? len, 0, len), dir = to >= from ? 1 : -1, side = p.side ?? (dir > 0 ? 1.6 : -1.6);
    const L = Math.max(0.5, Math.abs(to - from)), k = Math.max(1, Math.ceil(L / 4)), ds = [];
    const adj = T.sideAdj;   // calming: route paths swerve round village-entry narrowings / islands (calming.js), computed once per path
    const LN = window.LANES && LANES.trafficSide, pick = p.pick ?? Math.random();   // lanes: where the lanes are surveyed (lanes.js) a vehicle drives in a real lane (`side` stays its nominal lane); pick = which of several oncoming lanes, one choice per path
    for (let j = 0; j <= k; j++) { const d = from + dir * L * j / k; let sd = LN ? LN(r, d, side, dir, pick) : side; if (adj) sd = adj(r, d, sd, dir); routeXY(r, d, sd, tmp4); xs.push(tmp4[0]); ys.push(tmp4[1]); ds.push(d); }
    const P = finishPath(xs, ys, { route: r, from, dir, side });
    if (followLimits) { P.lim = new Float32Array(P.n); for (let i = 0; i < P.n; i++) P.lim[i] = (SIM.limitAt(ds[i], r) || 50) / 3.6;
      for (let i = P.n - 2; i >= 0; i--) P.lim[i] = Math.min(P.lim[i], Math.sqrt(P.lim[i + 1] ** 2 + 2 * 1.2 * (P.cum[i + 1] - P.cum[i]))); }
    return P;
  }
  // point on path at s, walking from index hint i; writes sx, sy; returns the segment index
  let sx = 0, sy = 0;
  function sample(P, s, i) { const cum = P.cum, n = P.n; s = clamp(s, 0, P.len); if (i > n - 2) i = n - 2; if (i < 0) i = 0;
    while (i < n - 2 && cum[i + 1] <= s) i++; while (i > 0 && cum[i] > s) i--;
    const t = (s - cum[i]) / ((cum[i + 1] - cum[i]) || 1); sx = P.x[i] + (P.x[i + 1] - P.x[i]) * t; sy = P.y[i] + (P.y[i + 1] - P.y[i]) * t; return i; }

  // ------------------------------------------------------------------ signals: other vehicles' indicators
  // Where a path makes a vehicle signal: [{s0, s1, side, exit}] (metres along the path). Sharp left arc followed at once by a right
  // kink = a roundabout ring + its exit: nothing on the ring, RIGHT for the last metres before the exit. A right kink followed by a
  // left arc = roundabout entry: nothing. Any other sharp turn of 40° or more: signal that side from ~3 s before to just after it.
  function sigSpans(P) { const n = P.n, cum = P.cum, a = new Float32Array(n), t = new Float32Array(n), runs = [], out = [];
    for (let i = 1; i < n - 1; i++) { let p = i, q = i; while (p > 0 && cum[i] - cum[p] < 5) p--; while (q < n - 1 && cum[q] - cum[i] < 5) q++;
      let ax = P.x[i] - P.x[p], ay = P.y[i] - P.y[p], bx = P.x[q] - P.x[i], by = P.y[q] - P.y[i]; a[i] = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) / rad;   // + = left
      ax = P.x[i] - P.x[i - 1]; ay = P.y[i] - P.y[i - 1]; bx = P.x[i + 1] - P.x[i]; by = P.y[i + 1] - P.y[i]; t[i] = Math.atan2(ax * by - ay * bx, ax * bx + ay * by) / rad; }
    for (let i = 1; i < n - 1; i++) { if (Math.abs(a[i]) < 20) continue; const sg = Math.sign(a[i]); let j = i; while (j + 1 < n - 1 && Math.abs(a[j + 1]) >= 20 && Math.sign(a[j + 1]) === sg) j++;
      let tot = 0; for (let k = 1; k < n - 1; k++) if (cum[k] > cum[i] - 5.5 && cum[k] < cum[j] + 5.5) tot += t[k];
      runs.push({ s0: cum[i], s1: cum[j], left: sg > 0, tot: Math.abs(tot) }); i = j; }
    const ring = k => { const x = runs[k], nx = runs[k + 1]; return !!x && x.left && (x.tot > 135 || (!!nx && !nx.left && nx.s0 - x.s1 < 8)); };
    for (let k = 0; k < runs.length; k++) { const r = runs[k], pv = runs[k - 1], nx = runs[k + 1];
      if (r.left) { if (!ring(k) && r.tot >= 40) out.push({ s0: r.s0, s1: r.s1 + 4, side: 'left' }); }
      else if (pv && ring(k - 1) && r.s0 - pv.s1 < 8) out.push({ s0: Math.max(pv.s0 + 1, r.s0 - 9), s1: r.s1 + 6, side: 'right', exit: true });
      else if (nx && nx.left && nx.s0 - r.s1 < 12 && ring(k + 1)) continue;   // roundabout entry
      else if (r.tot >= 40) out.push({ s0: r.s0, s1: r.s1 + 4, side: 'right' }); }
    return out; }
  let lampBB = null, lampImg = null, lampT = 0; const LAMP_Y = { car: 0.68, van: 0.82, bus: 0.85, lorry: 0.88, milktruck: 1.0 };
  function lampCanvas() { const c = document.createElement('canvas'); c.width = c.height = 32; const g = c.getContext('2d'), gr = g.createRadialGradient(16, 16, 1, 16, 16, 16);
    gr.addColorStop(0, 'rgba(255,244,200,1)'); gr.addColorStop(0.3, 'rgba(255,176,24,1)'); gr.addColorStop(0.6, 'rgba(255,150,0,.55)'); gr.addColorStop(1, 'rgba(255,140,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 32, 32); return c; }
  // amber lamps at the front and rear corner of the signalled side, blinking at ~1.4 Hz; bigger glow when WEATHER.light says it is dark
  function lamps(dt) { if (!lampBB) return; lampT += dt; const W = window.WEATHER, lv = W && typeof W.light === 'number' ? clamp(W.light, 0, 1) : 1, k = 1 + (1 - lv) * 0.7;
    for (let q = 0; q < actors.length; q++) { const a = actors[q], ok = !a.removed && !a.blocked && a.model && a.model.show && a.h != null && a.kind !== 'ped' && a.kind !== 'bike';
      const sig = ok ? a._sig() : null; a.sigNow = sig;
      if (!sig) { if (a.ind && a.ind[0].show) for (const b of a.ind) b.show = false; continue; }
      if (!a.ind) a.ind = [0, 1].map(() => lampBB.add({ image: lampImg, width: 1, height: 1, sizeInMeters: true, show: false, eyeOffset: new C.Cartesian3(0, 0, -0.4) }));
      const on = ((lampT + a.id * 0.13) % 0.72) < 0.4; for (const b of a.ind) b.show = on; if (!on) continue;
      const sg = sig === 'left' ? -1 : 1, rx = a.hy * sg, ry = -a.hx * sg, w = a.hw + 0.04, up = (LAMP_Y[a.defName] || 0.7) * (a.scale || 1);
      for (let j = 0; j < 2; j++) { const f = (j ? -1 : 1) * (a.hl - 0.12), x = a.x + a.hx * f + rx * w, y = a.y + a.hy * f + ry * w;
        a.ind[j].position = C.Cartesian3.fromDegrees(ORG[0] + x / KX, ORG[1] + y / KY, a.h + up); a.ind[j].scale = 0.2 * k * Math.max(1, C.Cartesian3.distance(viewer.camera.positionWC, a.ind[j].position) / 60); } } }   // lamp diameter in metres (a 1 m billboard: Cesium rounds width / height to whole numbers)

  // ------------------------------------------------------------------ learner as an obstacle
  const LRN = { lane: 1.6, x: 0, y: 0, hx: 0, hy: 1, v: 0, hl: 2.3, hw: 0.9, d: 0, ok: false };
  function updateLearner() { const r = SIM.route; if (!r) { LRN.ok = false; return; }
    LRN.lane = (SIM.laneAt ? SIM.laneAt(SIM.d) : 1.6) + (SIM.state.lateral || 0) /* bikes: the learner's sideways offset on rails (overtaking) */; LRN.nom = LRN.lane - (window.LANES && LANES.laneDelta ? LANES.laneDelta(r, SIM.d) : 0) /* lanes: the same in the nominal frame of the vehicles' P.side (a surveyed lane moves both the learner and the cars in it) */; routeXY(r, SIM.d + 0.4, LRN.lane, tmp4); LRN.x = tmp4[0]; LRN.y = tmp4[1]; LRN.hx = tmp4[2]; LRN.hy = tmp4[3]; LRN.v = SIM.v; LRN.d = SIM.d;
    { const F = window.FREEDRIVE, c = F && F.active && F.pose; if (c && c.lon) { const h = c.h * rad; LRN.x = X(c.lon); LRN.y = Y(c.lat); LRN.hx = Math.sin(h); LRN.hy = Math.cos(h); LRN.v = Math.abs(c.v); } }   /* free steering: other road users see the real car (kerb, junction mouth, reversing), not the lane centre */ LRN.ok = SIM.state.mode === 'drive' && !(window.PARKING && PARKING.offLane) /* parking: parked at the kerb / in a bay = not an obstacle in the lane */; }

  // ------------------------------------------------------------------ actors
  let nextId = 1, carto, scratchPos;
  class Actor {
    constructor(spec) {
      const kind = KIND[spec.kind] ? spec.kind : 'car', K = KIND[kind];
      this.id = nextId++; this.kind = kind; this.tag = spec.tag || ''; this.K = K;
      this.defName = DEFS[spec.model] ? spec.model : K.model;
      if (this.defName === 'ped' && window.HUMANS && !failed.has('human')) {   // realistic people: spec.human = {child, senior, hivis} (or a HUMANS descriptor); default: child if spec.scale < 0.85
        const hu = spec.human || {}, sp = spec.speed ?? K.v, child = hu.child ?? (+spec.scale > 0 && +spec.scale < 0.85);
        try { this.human = hu.key ? hu : window.HUMANS.random({ child, senior: hu.senior ?? (!child && Math.random() < (sp > 0 && sp <= 1.15 ? 0.55 : sp > 0 ? 0.04 : 0.15)), hivis: hu.hivis }); this.defName = 'human'; } catch (e) { console.warn('humans', e); } }
      const pal = DEF_COLOR[this.defName] || (this.defName === 'ped' ? DEF_COLOR.pedbox : CAR_COLORS);
      this.tint = spec.color || null; this.color = spec.color || pal[(Math.random() * pal.length) | 0];
      const d0 = DEFS[this.defName]; this.hl = d0.len / 2; this.hw = d0.wid / 2; this.length = d0.len;
      this.noSample = spec.sampleTerrain === false; this.scale = +spec.scale || 1; this.faceH = null; this.dh = null; this.faceT = 0; this.hs = null;
      this.P = makePath(spec.path, spec.followLimits ? 1 : 0, this.noSample); this.limF = +spec.followLimits || 1; this.capF = 1;
      this.cruise = spec.speed ?? K.v; this.acc = spec.accel || K.a; this.static = this.cruise === 0 && !spec.stopAt;
      this.delay = spec.startDelay || 0; this.onArrive = spec.onArrive; this.atEnd = spec.atEnd || (kind === 'ped' ? 'stop' : 'remove');
      this.solid = spec.solid ?? (kind !== 'ped');
      this.stops = (spec.stopAt || []).map(o => ({ at: o.at, wait: o.wait })).sort((a, b) => a.at - b.at); this.si = 0;
      this._s = clamp(spec.s0 || 0, 0, this.P.len); this._v = spec.v0 || 0; this.i = 0;
      this.hold = null; this.held = false; this.waitT = 0; this.arrived = false; this.removed = false; this.blocked = false;
      this.x = 0; this.y = 0; this.hx = 0; this.hy = 1; this.h = null; this.lastG = null; this.pitch = 0; this.dirty = true; this.frame = (Math.random() * 30) | 0;
      this.model = null; this.def = d0; this.yc = 1; this.ys = 0; this.gap = Infinity;
      this.sigSet = spec.signal; this.sigNow = null; this.ind = null;   // signals: indicator (undefined = automatic from the path)
      this._xy(); this._unblock(true);
    }
    get s() { return this._s; } get v() { return this._v; }
    get lonlat() { return [ORG[0] + this.x / KX, ORG[1] + this.y / KY]; }
    get d() { return this.P.route ? this.P.from + this.P.dir * this._s : null; }
    get heading() { return (Math.atan2(this.hx, this.hy) / rad + 360) % 360; }
    get pathLength() { return this.P.len; }
    // signals: actor.signal = 'left' | 'right' | null. Read: what the lamps show now. Write: force it (undefined = automatic again).
    get signal() { return this.sigSet !== undefined ? this.sigSet : this.sigNow; } set signal(v) { this.sigSet = v === 'left' || v === 'right' ? v : v === undefined ? undefined : null; }
    _sig() { if (this.sigSet !== undefined) return this.sigSet; if (this.static || this.arrived) return null; const P = this.P;
      if (P.route && P.dir > 0) { const SG = window.SIGNALS, r = P.route, d = this.d; return SG && SG.wantAt && r._len && (SIM.limitAt(d, r) || 50) < 100 ? SG.wantAt(r, d) : null; }
      if (!P.sig) P.sig = sigSpans(P); const s = this._s, look = Math.max(22, this._v * 3);
      for (const sp of P.sig) if (s <= sp.s1 && s >= (sp.exit ? sp.s0 : sp.s0 - look)) return sp.side; return null; }
    get stopped() { return this._v < 0.05; }
    setSpeed(v) { this.cruise = Math.max(0, +v || 0); if (this.cruise > 0) this.static = false; return this; }
    stopIn(m) { this.hold = Math.min(this.P.len, this._s + Math.max(0, +m || 0)); this.held = false; this.static = false; return this; }
    go() { this.hold = null; this.held = false; this.delay = 0; if (this.waitT > 0 || this.waiting) { this.waitT = 0; this.waiting = false; this.si++; } return this; }
    face(deg) { const f = deg == null ? null : deg * rad; if (f !== this.faceH) this.faceT = f == null ? 0 : 0.3; this.faceH = f; this.dirty = true; return this; }   // the head turns first, the body follows 0.3 s later
    setHuman(o) { if (this.defName !== 'human' || this.removed) return this;   // pedestrians: swap the figure, e.g. actor.setHuman({ child: true }) / ({ senior: true }) / ({ hivis: true })
      try { this.human = o && o.key ? o : window.HUMANS.random(o || {}); if (this.model) { release(this.model); this.model = null; } acquire(this); } catch (e) { console.warn('humans', e); } return this; }
    get facing() { return this.dh == null ? this.heading : (this.dh / rad % 360 + 360) % 360; }
    setPath(path, stopAt) { this.P = makePath(path, 0, this.noSample); this._s = 0; this.i = 0; this.arrived = false; this.hold = null; this.held = false; this.waiting = false; this.waitT = 0;
      this.stops = (stopAt || []).map(o => ({ at: o.at, wait: o.wait })).sort((a, b) => a.at - b.at); this.si = 0; this.static = false; this._xy(); this.dirty = true; return this; }
    remove() { if (this.removed) return; this.removed = true; if (this.ind) { for (const b of this.ind) lampBB.remove(b); this.ind = null; } /* signals: */ if (this.model) { release(this.model); this.model = null; } needCompact = true; }
    _xy() { const P = this.P; this.i = sample(P, this._s, this.i); this.x = sx; this.y = sy;
      const back = Math.max(0, this._s - Math.max(1, this.hl * 0.7)), fwd = Math.min(P.len, this._s + Math.max(1.2, this.hl * 0.7));
      sample(P, back, this.i); const bx = sx, by = sy; sample(P, fwd, this.i); const dx = sx - bx, dy = sy - by, l = Math.hypot(dx, dy);
      if (l > 0.01) { this.hx = dx / l; this.hy = dy / l; } }
    _nearLearner() { if (!LRN.ok) return false; const dx = this.x - LRN.x, dy = this.y - LRN.y, f = dx * LRN.hx + dy * LRN.hy, l = dx * LRN.hy - dy * LRN.hx;
      return Math.abs(f) < this.hl + LRN.hl + 1.5 && Math.abs(l) < this.hw + LRN.hw + 0.3; }
    _unblock(first) {   // never appear inside the learner's car: slide forward along the path, else stay hidden until clear
      if (!this._nearLearner()) { this.blocked = false; return; }
      if (first) for (let k = 0; k < 12 && this._s < this.P.len - 1; k++) { this._s = Math.min(this.P.len, this._s + 3); this._xy(); if (!this._nearLearner()) { this.blocked = false; return; } }
      this.blocked = true; }
    _leader() {   // nearest obstacle ahead on my path: sets this.gap, returns its speed along my heading
      const P = this.P, look = Math.max(14, this._v * 4 + 12), look2 = (look + 8) * (look + 8); let best = Infinity, bv = 0;
      const n = actors.length + (LRN.ok ? 1 : 0);
      for (let k = 0; k < n; k++) { const o = k < actors.length ? actors[k] : LRN; if (o === this || o.removed || o.blocked || (o === LRN && this.noLrn) /* rbt: a ring vehicle that drives around the learner standing at the give-way line (rbtraffic.js) */) continue;
        const dx = o.x - this.x, dy = o.y - this.y; if (dx * dx + dy * dy > look2) continue;
        const cosd = o.hx * this.hx + o.hy * this.hy; if (cosd < -0.5 && !(o.kind === 'ped') && o !== LRN) continue;   // oncoming: ignore (never the learner: a learner car standing nose-on in my lane is an obstacle, not traffic that will pass)
        if (dx * this.hx + dy * this.hy < -2) continue;
        const ow = o === LRN ? Math.abs(o.hx * this.hy - o.hy * this.hx) * o.hl + Math.abs(cosd) * o.hw : o.hw;   /* the learner can stand at an angle (kerb, junction mouth): its footprint across my path */
        const lat = 0.75 + ow + (this.kind === 'ped' ? 0 : 0.25), cum = P.cum, end = this._s + look;
        for (let j = this.i; j < P.n - 1 && cum[j] < end; j++) { const ax = P.x[j], ay = P.y[j], ex = P.x[j + 1] - ax, ey = P.y[j + 1] - ay, L2 = ex * ex + ey * ey || 1;
          const t = clamp(((o.x - ax) * ex + (o.y - ay) * ey) / L2, 0, 1), qx = ax + ex * t - o.x, qy = ay + ey * t - o.y;
          if (qx * qx + qy * qy < lat * lat) { const along = cum[j] + t * Math.sqrt(L2) - this._s; if (along > 0.3) { const g = along - this.hl - (cosd > 0.5 || (o === LRN && cosd < -0.5) ? o.hl : o.hw);
            if (g < best) { best = g; bv = Math.max(0, (o.v ?? o._v) * cosd); } } break; } } }
      this.gap = best; return bv;
    }
    _step(dt) {
      if (this.blocked) { this._unblock(false); return; }
      if (this.static || this.arrived) { this._v = 0; return; }
      if (this.delay > 0) { this.delay -= dt; this._v = 0; return; }
      if (this.held || this.waiting) { this._v = 0; return; }
      if (this.waitT > 0) { this.waitT -= dt; this._v = 0; if (this.waitT <= 0) this.si++; return; }
      const P = this.P, K = this.K; let v = this._v, v0 = Math.min(this.cruise, P.cap[this.i] * this.capF); if (P.lim) v0 = Math.min(v0, P.lim[this.i] * this.limF);
      // next place to halt
      let gStop = Infinity, why = 0;
      if (this.hold != null) { gStop = this.hold - this._s; why = 1; }
      while (this.si < this.stops.length && this.stops[this.si].at < this._s - 3) this.si++;
      if (this.si < this.stops.length) { const g = this.stops[this.si].at - this._s; if (g < gStop) { gStop = g; why = 2; } }
      if (this.atEnd === 'stop') { const g = P.len - this._s; if (g < gStop) { gStop = g; why = 3; } }
      if (why && gStop < 0.3 && v < 0.8) {
        this._v = 0;
        if (why === 1) this.held = true;
        else if (why === 2) { const w = this.stops[this.si].wait; if (w == null || !isFinite(w)) this.waiting = true; else if (w > 0) this.waitT = w; else this.si++; }
        else this._arrive();
        return;
      }
      const vdes = Math.min(v0, Math.sqrt(2 * K.b * 0.8 * Math.max(0, gStop - 0.1)));
      let acc = v < vdes ? this.acc * (1 - Math.pow(v / Math.max(vdes, 0.1), 4)) : Math.max(-7, (vdes - v) / 0.3);
      if (why && gStop < 3 && v < 0.6 && vdes > 0) acc = Math.max(acc, 0.4);   // creep the last bit to the stop line
      const lv = this._leader();
      if (this.gap < 1e9) { const g = Math.max(this.gap, 0.2), ss = K.s0 + Math.max(0, v * 1.3 + v * (v - lv) / (2 * Math.sqrt(this.acc * K.b)));
        acc -= this.acc * (ss / g) * (ss / g); if (this.gap < 0.4) { acc = -8; if (v < 1) v = 0; } }
      if (acc < -8) acc = -8;
      v = Math.max(0, v + acc * dt); this._v = v; this._s += v * dt;
      if (this._s >= P.len - 0.02) { this._s = P.len; this._xy(); this._arrive(); } else if (v > 0) this._xy();
    }
    _arrive() { if (this.arrived) return; this.arrived = true; if (this.atEnd !== 'remove') this._v = 0;
      if (this.onArrive) try { this.onArrive(this); } catch (e) { console.error(e); }
      if (this.atEnd === 'remove') this.remove(); }
    _place(dt) {
      const m = this.model; if (!m) return;
      if (this.blocked) { m.show = false; return; }
      const moving = this._v > 0.01; this.frame++;
      if (this.kind === 'ped') {   // body heading follows the path (or face()) with a limited turn rate, so turns are visible
        const tg = this.faceH != null ? this.faceH : Math.atan2(this.hx, this.hy); if (this.dh == null) this.dh = tg;
        let df = (tg - this.dh) % (2 * Math.PI); if (df > Math.PI) df -= 2 * Math.PI; else if (df < -Math.PI) df += 2 * Math.PI;
        if (this.faceT > 0) this.faceT -= dt; else if (Math.abs(df) > 0.005 && dt > 0) { this.dh += clamp(df, -2.4 * dt, 2.4 * dt); this.dirty = true; }
        if (m._hj) {   // humans.js figure: walk cycle from the speed, idle stance, head leads every turn; at the kerb (face()) it looks both ways
          const st = this.hs || (this.hs = window.HUMANS.state());
          const look = this.faceH != null && !moving && Math.abs(df) < 0.3 ? 0.8 * Math.sin(st.t * 1.4) : clamp(df, -1.3, 1.3);
          window.HUMANS.pose(m, st, dt, this._v, look); } }
      if (!moving && !this.dirty && this.frame % 45) return;   // standing actors: re-ground now and then (terrain LOD refines)
      const s1 = this._s;
      const lon = (ORG[0] + this.x / KX) * rad, lat = (ORG[1] + this.y / KY) * rad;
      carto.longitude = lon; carto.latitude = lat; carto.height = 0;
      // same rule as core's groundAt: loaded terrain tile, unless it is a coarse far-off tile => sampled road height
      const P = this.P, t = P.h ? P.h[this.i] + (P.h[this.i + 1] - P.h[this.i]) * clamp((s1 - P.cum[this.i]) / ((P.cum[this.i + 1] - P.cum[this.i]) || 1), 0, 1) : P.route && P.route._h ? SIM.terrainAt(this.d, P.route) : null;
      // perf run: globe.getHeight is ~1 ms per call; re-sample only after moving ~2 m (heights change slowly along a road)
      let g;
      if (this._gh != null && Math.abs(this.x - this._gx) + Math.abs(this.y - this._gy) < 2) g = this._gh;
      else { g = globe.getHeight(carto); if (g == null || (t != null && Math.abs(g - t) >= 12)) g = t ?? g ?? this.h ?? LRN.h ?? 450; this._gh = g; this._gx = this.x; this._gy = this.y; }
      if (t != null && P.route && this.d != null && SIM.onBridge && SIM.onBridge(this.d, P.route)) g = t;   // bridges: ride on the deck (core corrects route heights on bridge spans)
      if (this.h == null || !moving) this.h = g; else this.h += (g - this.h) * Math.min(1, dt * 12);
      if (moving && this.lastS != null) { const ds = s1 - this.lastS; if (ds > 0.03) this.pitch += (clamp((g - this.lastG) / ds, -0.2, 0.2) - this.pitch) * Math.min(1, dt * 3); }
      this.lastS = s1; this.lastG = g;
      const cl = Math.cos(lat), sl = Math.sin(lat), co = Math.cos(lon), so = Math.sin(lon);
      const ux = cl * co, uy = cl * so, uz = sl, ex = -so, ey = co, nx = -sl * co, ny = -sl * so, nz = cl;
      const bx = this.dh != null ? Math.sin(this.dh) : this.hx, by = this.dh != null ? Math.cos(this.dh) : this.hy;
      const hx = bx * this.yc - by * this.ys, hy = bx * this.ys + by * this.yc;   // model yaw offset
      let fx = hx * ex + hy * nx, fy = hx * ey + hy * ny, fz = hy * nz;                               // forward (horizontal)
      const lx = -hy * ex + hx * nx, ly = -hy * ey + hx * ny, lz = hx * nz;                           // left
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      const Fx = fx * cp + ux * sp, Fy = fy * cp + uy * sp, Fz = fz * cp + uz * sp, Ux = ux * cp - fx * sp, Uy = uy * cp - fy * sp, Uz = uz * cp - fz * sp;
      const p = C.Cartesian3.fromRadians(lon, lat, this.h + 0.03, undefined, scratchPos), M = m.modelMatrix;
      M[0] = Fx; M[1] = Fy; M[2] = Fz; M[3] = 0; M[4] = lx; M[5] = ly; M[6] = lz; M[7] = 0; M[8] = Ux; M[9] = Uy; M[10] = Uz; M[11] = 0; M[12] = p.x; M[13] = p.y; M[14] = p.z; M[15] = 1;
      m.show = true; this.dirty = false;
      if (this.def.anim) m._st.phase += this._v * dt * 0.8;
    }
  }
  let needCompact = false;
  function compact() { if (!needCompact) return; needCompact = false; let w = 0; for (let k = 0; k < actors.length; k++) if (!actors[k].removed) actors[w++] = actors[k]; actors.length = w; }

  T.spawn = spec => { if (!SIM || !viewer) throw new Error('TRAFFIC.spawn before SIM.start()'); updateLearner();
    const a = new Actor(spec || {}); actors.push(a); acquire(a); return a; };
  T.clear = tag => { for (const a of actors) if (tag == null || a.tag === tag) a.remove(); compact(); };
  T.near = (lon, lat, r) => { const x = X(lon), y = Y(lat), r2 = r * r; return actors.filter(a => !a.removed && (a.x - x) ** 2 + (a.y - y) ** 2 <= r2); };

  // ------------------------------------------------------------------ learner guard: no driving through solid actors
  let lastWarn = -1e9;
  function guard() {
    if (!T.guard || !LRN.ok || SIM.v <= 0) return; const r = SIM.route; let allow = Infinity, tight = false, leadV = 0;
    for (let k = 0; k < actors.length; k++) { const a = actors[k]; if (!a.solid || a.removed || a.blocked || !a.model) continue; let g;
      const P = a.P;
      if (P.route === r) { if (P.dir < 0) continue;   // oncoming
        // bikes: a cyclist from bikes.js rides at the right edge of the learner's lane: it blocks until the learner has moved out so far that
        // at least 0.5 m of air is left between car and bicycle (centres >= 1.7 m apart); from there the learner may pass (bikes.js judges the 1.5 m)
        if (a.tag === 'bikes') { const F = window.FREEDRIVE, ls = F && F.active ? F.offset : LRN.lane; if (P.side - ls >= a.hw + LRN.hw + 0.5) continue; }
        else if (Math.abs(P.side - LRN.nom) > 1.5) continue;   // other lane / parked at the kerb
        g = a.d - LRN.d; if (g < -0.5 || g > 90) continue; g -= a.hl + 2.9; }
      else { const dx = a.x - LRN.x, dy = a.y - LRN.y, f = dx * LRN.hx + dy * LRN.hy, l = dx * LRN.hy - dy * LRN.hx;
        if (f < 0 || f > 25 || Math.abs(l) > a.hw + 0.6) continue; const cosd = a.hx * LRN.hx + a.hy * LRN.hy; g = f - (Math.abs(cosd) > 0.5 ? a.hl : a.hw) - 2.5; }
      // allowed learner speed: the actor's own speed + what can still be braked away (4.5 m/s²) before a 2 m + 0.7 s gap
      const cosd = a.hx * LRN.hx + a.hy * LRN.hy, av = Math.max(0, a._v * cosd), room = g - 2 - 0.7 * av, al = room > 0 ? av + Math.sqrt(9 * (window.WEATHER ? WEATHER.brakeK : 1) * room) /* weather: less braking on a wet road */ : Math.max(0, av + room * 1.5);
      if (al < allow) { allow = al; tight = room < 1; leadV = av; } }
    // free steering (T.coachOnly): no automatic slowing — the learner brakes; the guard only warns (contact = crash in freedrive.js)
    if (SIM.v > allow) { const hard = tight && SIM.v > 3; if (!T.coachOnly) SIM.v = Math.max(0, allow);
      const now = performance.now();
      // the car ahead is stopped or crawling: the "2 seconds" rule is meaningless there; the mistake is braking too late
      if (hard && leadV < 2.5 && now - lastWarn > 12000) { lastWarn = now; SIM.toast(`⚠ Brake earlier: the vehicle ahead is ${leadV < 0.3 ? 'stopped' : 'crawling'}. Slow down in good time and stop about 2 m behind it`, '', 2600); }
      // below 30 km/h (a queue, a village crawl) a time gap of 2-3 s is not the rule that matters: no fault there, contact is judged as a crash
      else if (hard && SIM.v > 30 / 3.6 && now - lastWarn > 12000) { lastWarn = now; SIM.toast(`Too close: keep ${window.WEATHER ? WEATHER.follow : 2} seconds behind the vehicle ahead${window.WEATHER && WEATHER.wet ? ' on a wet road' : ''}`, 's3', 2200);   /* weather: 3 s in rain */ } }
  }

  // ------------------------------------------------------------------ ambient traffic
  const AMB = { on: true, tOnc: 3, tLead: 14, tMwL: 4, tMwO: 1, tMwR: 9, lead: null, zones: null, parked: [], lastD: 0, t: 0, tFol: 6, tBike: 20, queues: [] };
  // density: traffic level from SETTINGS (settings.js). k = spawn-rate multiplier (intervals ÷ k), cap = moving ambient actors (capLow when the
  // graphics quality is 0–1), park = parked-car fill, fol = cars following the learner (mirrors), queue = chance of a standing queue at a STOP /
  // roundabout ahead, qn = [min, max] cars in it, bike = cyclists ahead at the right edge.
  const DLV = { light: { k: 0.5, cap: 12, capLow: 12, park: 0.6, fol: 0, queue: 0, qn: [0, 0], bike: 0 }, normal: { k: 1, cap: 22, capLow: 20, park: 1, fol: 0, queue: 0, qn: [0, 0], bike: 0 },
    heavy: { k: 2, cap: 32, capLow: 26, park: 1.5, fol: 1, queue: 0.55, qn: [1, 2], bike: 1 }, rush: { k: 3.5, cap: 45, capLow: 32, park: 2, fol: 2, queue: 1, qn: [2, 3], bike: 1.6 } };
  let DN = DLV.normal;
  const ambCap = () => (SIM.quality <= 1 ? Math.min(T.maxAmbient, DN.capLow) : T.maxAmbient);
  function setDensity(lvl, live) {   // density: apply a level; live = re-seed parked cars, trim to the new cap, spawn soon
    DN = DLV[lvl] || DLV.normal; T.maxAmbient = DN.cap; T.density = DN.k; T.densityLevel = DLV[lvl] ? lvl : 'normal';
    if (!live || !SIM || !SIM.route) return;
    for (const a of actors) if (a.tag === 'ambient' && a.pk) a.remove();
    const z = buildZones(SIM.route); if (AMB.zones) { AMB.zones.parked = z.parked; } else AMB.zones = z;
    const mv = actors.filter(a => a.tag === 'ambient' && !a.static && !a.removed && a !== AMB.lead), cap = ambCap();
    if (mv.length > cap) { mv.sort((a, b) => ((b.x - LRN.x) ** 2 + (b.y - LRN.y) ** 2) - ((a.x - LRN.x) ** 2 + (a.y - LRN.y) ** 2)); for (let k = 0; k < mv.length - cap; k++) mv[k].remove(); }
    if (!DN.fol) for (const a of actors) if (a.fol) a.remove();
    if (!DN.queue) { for (const q of AMB.queues) for (const c of q.cars) if (!q.go) c.remove(); AMB.queues.length = 0; }
    compact(); AMB.tOnc = 0.5; AMB.tLead = Math.min(AMB.tLead, 3); AMB.tFol = 2; AMB.tMwO = 0.3; AMB.tMwL = Math.min(AMB.tMwL, 2); AMB.tMwR = Math.min(AMB.tMwR, 3); AMB.tBike = Math.min(AMB.tBike, 6);
  }
  T.setDensity = setDensity; T._amb = AMB;   // density: (tests) ambient state
  const MW_OPP = 10.8;   // opposite carriageway centre, metres left of the route line on the A1
  function inZone(zs, d) { for (const z of zs) if (d >= z[0] && d <= z[1]) return z; return null; }
  function buildZones(r) {
    const st = r.steps, noOnc = [], mw = [], len = routeCum(r)[r.line.length - 1];
    for (let k = 0; k < st.length; k++) { const s = st[k];
      if (/roundabout|rotary/.test(s.type)) noOnc.push([s.d - 32, s.d + 45]);
      if (s.type === 'merge') { let j = k + 1; while (j < st.length && st[j].type !== 'off ramp') j++; if (j >= st.length) continue;
        let e = j + 1; while (e < st.length - 1 && st[e].type === 'fork') e++;
        const a0 = k > 0 ? st[k - 1].d : s.d - 300, b0 = e < st.length ? st[e].d : st[j].d + 400;
        mw.push([s.d + 150, st[j].d - 60]); noOnc.push([a0 - 20, b0 + 20]); } }
    for (const l of r.labels || []) if (l.kind === 'roundabout') noOnc.push([l.d - 28, l.d + 32]);
    noOnc.push([-50, 25], [len - 25, len + 50]);
    if (SIM.oneWayZones) for (const z of SIM.oneWayZones(r)) noOnc.push([z[0] - 8, z[1] + 8]);   // one-way carriageway (divided road, ramp): the oncoming traffic is on the OTHER carriageway, not in a lane beside the learner
    if (window.CALMING && CALMING.noOnc) try { for (const z of CALMING.noOnc(r)) noOnc.push(z); } catch (e) { console.error(e); }   // calming: no ambient oncoming car through a one-lane narrowing (calming.js sends its own)
    // parked cars: deterministic spots in built-up (<= 50) stretches, away from junctions and bends
    let seed = 7 + (r.line.length * 131) % 1000; const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const parked = []; let d = 120 + rand() * 80; const a = [0, 0, 0, 0], b = [0, 0, 0, 0];
    while (d < len - 150) { const lim = SIM.limitAt(d, r) || 50;
      if (lim <= 50 && !inZone(noOnc, d) && !st.some(s => Math.abs(s.d - d) < 40) && !(r.labels || []).some(l => /crossing|junction|stop|give_way|bus|priority/.test(l.kind) && Math.abs(l.d - d) < 22)) {
        routeXY(r, d - 12, 0, a); routeXY(r, d + 14, 0, b);
        if (a[2] * b[2] + a[3] * b[3] > 0.985) { const left = rand() < 0.3, n = Math.min(5, 1 + ((rand() * 2.4 * DN.park) | 0)) /* density: longer rows */, col = () => CAR_COLORS[(rand() * CAR_COLORS.length) | 0];
          for (let j = 0; j < n; j++) parked.push({ d: d + j * 5.9, side: left ? -4.55 : 4.55, rev: left && rand() < 0.7, color: col(), kind: rand() < 0.12 ? 'van' : 'car', a: null }); } }
      d += ((lim <= 30 ? 70 : 150) + rand() * 160) / DN.park; }   // density: parked rows closer together
    // density: places where a queue can stand in the learner's lane (STOP lines, give-ways, roundabout entries)
    const qp = []; const addQ = (qd, kind) => { if (qd > 30 && qd < len - 60 && !inZone(mw, qd) && !qp.some(q => Math.abs(q.d - qd) < 45)) qp.push({ d: qd, kind, pass: false }); };
    for (const s of st) { if (s.stop) addQ(s.d - 2.5, 'stop'); else if (/roundabout|rotary/.test(s.type)) addQ(s.d - 6, 'rbt'); }
    for (const l of r.labels || []) { if (l.kind === 'stop') addQ(l.d - 2.5, 'stop'); else if (l.kind === 'give_way') addQ(l.d - 3, 'give'); }
    qp.sort((a, b) => a.d - b.d);
    return { noOnc, mw, parked, len, qp };
  }
  function ambCount() { let n = 0; for (const a of actors) if (a.tag === 'ambient' && !a.static) n++; return n; }
  function pickKind(lim) { const x = Math.random(); if (lim >= 100) return x < 0.74 ? 'car' : x < 0.88 ? 'van' : 'truck';
    if (lim <= 30) return x < 0.82 ? 'car' : x < 0.92 ? 'van' : 'bike';
    return x < 0.74 ? 'car' : x < 0.86 ? 'van' : x < 0.91 ? 'truck' : x < (DN.k >= 2 ? 0.935 : 0.95) /* density: more cyclists when busy */ ? 'bus' : 'bike'; }
  function ambSpawn(kind, from, to, side, o = {}) { const r = SIM.route;
    const a = T.spawn({ kind, path: { route: r, from, to, side }, speed: 45, followLimits: o.f ?? rnd(0.9, 1.02), tag: 'ambient', atEnd: 'remove', ...o });
    if (o.v0 == null) a._v = Math.min(a.cruise, a.P.cap[0], a.P.lim ? a.P.lim[0] * a.limF : 99);
    return a; }
  function stuckWatch(dt) {
    const r = SIM.route, d = SIM.d; if (!r) return;
    // deadlock watchdog (user report: a car signalling left stopped before a junction in rush hour and never went):
    // a vehicle standing still in front of the learner gets a real gap in the oncoming stream after 8 s, and is
    // removed after 18 s, so the learner (on rails, unable to pass) is never trapped behind it
    for (const a of actors) {
      if (a.tag !== 'ambient' || a.removed || a.static || a.kind === 'ped' || a.kind === 'bike') continue;
      if (a._rwHold || a._lgHold /* lights: waiting at a red traffic light */) { a._stuckT = 0; continue; }   // roadworks: waiting at a temporary light / flagman is not a deadlock
      const ahead = a.d != null ? a.d - d : null, blocking = ahead != null && ahead > 0 && ahead < 60 && a.P && a.P.route === r && a.P.dir > 0 && Math.abs((a.P.side ?? 1.6) - LRN.nom) < 1.5 && !a.pk;
      if (blocking && (a.v || 0) < 0.3) a._stuckT = (a._stuckT || 0) + dt; else a._stuckT = 0;
      if (a._stuckT > 8 && !a._nudged) { a._nudged = true; AMB.tOnc = Math.max(AMB.tOnc, 8); try { a.go(); } catch (e) {} }
      if (a._stuckT > 18) { if (AMB.lead === a) AMB.lead = null; a.remove(); }
      if (a._stuckT === 0) a._nudged = false;
    }
  }
  function ambient(dt) {
    const r = SIM.route; if (!r || !AMB.zones) return; const Z = AMB.zones, d = SIM.d, lim = SIM.limitAt(d) || 50, v = SIM.v;
    if (Math.abs(d - AMB.lastD) > 60) {   // teleport (N/B keys, scenarios): drop ambient traffic that is now in the wrong place
      for (const a of actors) if (a.tag === 'ambient' && (a.static ? false : true)) a.remove(); AMB.lead = null; AMB.tOnc = 1.5; AMB.tLead = rnd(6, 20) / DN.k; AMB.queues.length = 0; for (const q of Z.qp || []) q.pass = false; }
    AMB.lastD = d;
    // despawn what is far away / long passed
    for (const a of actors) { if (a.tag !== 'ambient' || a.removed) continue; const dx = a.x - LRN.x, dy = a.y - LRN.y, f = dx * LRN.hx + dy * LRN.hy, dd = dx * dx + dy * dy;
      if (dd > 520 * 520 || (f < -170 && dd > 170 * 170)) { a.remove(); if (a.pk) a.pk.a = null; } }
    if (AMB.lead && AMB.lead.removed) AMB.lead = null;
    // parked cars near the learner
    for (const p of Z.parked) { if (p.a && p.a.removed) p.a = null; const near = p.d > d - 140 && p.d < d + 380;
      if (near && !p.a) { p.a = T.spawn({ kind: p.kind, color: p.color, speed: 0, tag: 'ambient', path: { route: r, from: p.d + (p.rev ? 3 : -3), to: p.d + (p.rev ? -3 : 3), side: p.side }, s0: 3 }); p.a.pk = p; }
      else if (!near && p.a) { p.a.remove(); p.a = null; } }
    const n = ambCount(), room = n < ambCap(), inMw = inZone(Z.mw, d), K = DN.k;   // density: K scales every spawn interval
    try { busy(dt, r, Z, d, v, lim, room, inMw); } catch (e) { console.error('ambient busy', e); }
    if (inMw) {
      const a0 = inMw[0], b0 = inMw[1];
      AMB.tMwO -= dt; if (AMB.tMwO <= 0 && room) { AMB.tMwO = rnd(1.2, 4.5) / K; const from = Math.min(b0, d + rnd(380, 460)), to = Math.max(a0, d - 220);
        if (from - d > 200) { const kind = pickKind(120), slow = kind === 'truck'; ambSpawn(kind, from, to, -(MW_OPP + (slow || Math.random() < 0.7 ? 1.85 : -1.85)), { f: slow ? rnd(0.66, 0.72) : rnd(0.82, 1.0) }); } }
      AMB.tMwL -= dt; if (AMB.tMwL <= 0 && room && v > 14) { AMB.tMwL = rnd(5, 13) / K;   // overtakes the learner in the left lane
        const from = Math.max(a0, d - rnd(90, 130)), to = Math.min(b0, d + 480); if (d - from > 60 && to - d > 150) { const a = ambSpawn(Math.random() < 0.85 ? 'car' : 'van', from, to, -1.9, { f: 1.2 }); a.cruise = clamp(v + rnd(4, 9), 27, 35); a._v = a.cruise; } }
      AMB.tMwR -= dt; if (AMB.tMwR <= 0 && room && v > 14) { AMB.tMwR = rnd(12, 26) / K;  // right-lane car ahead that pulls away
        const slow = K >= 2 && Math.random() < (K > 3 ? 0.65 : 0.4);   // density: now and then a slower lorry / van ahead in the right lane (follow it or, in free steering, overtake)
        const from = Math.min(b0, d + rnd(230, 300)), to = Math.min(b0, d + (slow ? 1600 : 520)); if (from - d > 200 && to - from > 80) { const a = ambSpawn(slow ? (Math.random() < 0.6 ? 'truck' : 'van') : 'car', from, to, 1.75, { f: 1.2 }); a.cruise = slow ? rnd(23.5, 26.5) : Math.max(v + 3, 31); a._v = a.cruise; } }
    } else if (!inZone(Z.noOnc, d) || lim < 100) {
      // oncoming traffic in the other lane
      AMB.tOnc -= dt;
      if (AMB.tOnc <= 0 && room) { AMB.tOnc = (lim <= 30 ? rnd(9, 22) : lim <= 50 ? rnd(6, 16) : rnd(3.5, 11)) / K;
        const here = inZone(Z.noOnc, d);
        if (!here) { let from = Math.min(Z.len - 30, d + rnd(300, 400)), to = Math.max(0, d - 190);
          for (const z of Z.noOnc) { if (z[0] > d && z[0] - 4 < from) from = z[0] - 4; if (z[1] < d && z[1] + 4 > to) to = z[1] + 4; }
          if (from - d > 110) { const kind = pickKind(SIM.limitAt(from) || lim); ambSpawn(kind, from, to, kind === 'bike' ? -2.7 : -1.65, kind === 'bike' ? { speed: rnd(4.5, 7), f: 1 } : {}); } } }
      // sometimes a car ahead in the learner's lane
      AMB.tLead -= dt;
      if (!AMB.lead && AMB.tLead <= 0 && room && v > 4) { AMB.tLead = rnd(45, 100) / K;
        const from = d + (K >= 2 ? rnd(120, 170) : rnd(170, 230)), to = Math.min(Z.len - 40, from + rnd(500, 1100)), mz = Z.noOnc.find(z => z[1] - z[0] > 400 && from < z[1] && to > z[0]);
        if (to - from > 200 && !mz && (SIM.limitAt(from) || 50) < 100) { const stops = r.steps.filter(s => s.stop && s.d > from + 10 && s.d < to).map(s => ({ at: s.d - from - 2.5, wait: 1.6 }));
          const a = AMB.lead = ambSpawn(Math.random() < 0.8 ? 'car' : 'van', from, to, 1.6, { f: 1, stopAt: stops }); a.limF = 0.8; a._v *= 0.8; a.life = rnd(45, 90) * (K >= 2 ? 1.6 : 1);
          if (K >= 2) { a.busy = true; a.limF = 0.9;   // density: a real slower car ahead (does not make way), often with one or two more in front of it
            for (let j = 1, m = K > 3 ? 1 + ((Math.random() * 2) | 0) : (Math.random() < 0.5 ? 1 : 0); j <= m; j++) { const f2 = from + j * rnd(16, 24); if (to - f2 < 150) break;
              ambSpawn(Math.random() < 0.8 ? 'car' : 'van', f2, to, 1.6, { f: 0.93, stopAt: r.steps.filter(s => s.stop && s.d > f2 + 10 && s.d < to).map(s => ({ at: s.d - f2 - 2.5, wait: 1.6 })) }); } } } }
    }
    const L = AMB.lead;
    if (L && !L.removed && L.busy) { const gap = L.d - d; L.life -= dt; if (L.life <= 0) { L.limF = 1.3; L.capF = 1.4; }   // density: stays in the way until its time is up
      if (gap > 330 || gap < -30) { L.remove(); AMB.lead = null; AMB.tLead = Math.max(AMB.tLead, rnd(4, 12)); } }
    else if (L && !L.removed) { const gap = L.d - d; L.life -= dt;   // keeps clear of the learner, then pulls away
      const close = gap < Math.max(24, v * 2.3);
      if (L.life <= 0) L.limF = 1.3; else if (close) L.limF = 1.15; else if (gap < Math.max(40, v * 3.2)) L.limF = 1.0; else if (gap > 90) L.limF = 0.8;
      L.capF = close || L.life <= 0 ? 1.5 : 1;
      // never in the learner's way: if the learner closes in, it simply goes at least as fast (unless it is halting at a STOP line)
      if (gap < 14 + v * 1.1 && L._v < v + 0.5 && L.waitT <= 0 && !(L.si < L.stops.length && L.stops[L.si].at - L._s < 25)) L._v = v + 0.5;
      if (gap > 330 || gap < -30) { L.remove(); AMB.lead = null; AMB.tLead = Math.max(AMB.tLead, rnd(20, 60)); } }
  }
  // density: heavy / rush-hour extras — cars behind the learner, standing queues at STOP lines and roundabouts, cyclists at the right edge
  function busy(dt, r, Z, d, v, lim, room, inMw) {
    // queues already standing: release them one by one once the learner has joined the tail
    for (let k = AMB.queues.length - 1; k >= 0; k--) { const q = AMB.queues[k]; q.cars = q.cars.filter(c => !c.removed);
      if (!q.cars.length || q.d < d - 60) { AMB.queues.splice(k, 1); continue; }
      const tail = q.cars[q.cars.length - 1], g = tail.d - d;
      if (!q.go && g < 150) { q.go = true; q.t = rnd(0.4, 1.4); }   // user: queues waited at empty roundabouts until the learner arrived; now they flow on their own once in view
      if (q.go) { q.t -= dt; if (q.t <= 0) { const c = q.cars.find(c => c.waiting); if (c) { c.go(); q.t = q.kind === 'stop' ? rnd(2.2, 3.5) : rnd(1.0, 2.5); } else if (!q.cars.some(c => !c.waiting && c.d < q.d - 1)) { AMB.queues.splice(k, 1); } else q.t = 0.5; } } }
    if (!DN.queue && !DN.fol && !DN.bike) return;
    // a queue ahead at the next STOP / give-way / roundabout (drawn once per approach)
    for (const q of Z.qp || []) { const g = q.d - d; if (g < -80 || g > 420) { q.pass = false; continue; }
      if (q.pass || g < 24 || g > 240) continue; q.pass = true;
      if (Math.random() >= DN.queue * (q.kind === 'give' ? 0.6 : 1)) continue;
      let n = DN.qn[0] + ((Math.random() * (DN.qn[1] - DN.qn[0] + 1)) | 0); n = Math.min(n, Math.floor((g - 14) / 7)); if (n < 1) continue;
      const cars = [], to = Math.min(Z.len - 20, q.d + rnd(380, 560)); let p0 = q.d;
      for (let j = 0; j < n; j++) { const kind = Math.random() < 0.82 ? 'car' : 'van'; p0 -= (j ? rnd(6.6, 7.6) : 0.4) + (kind === 'van' ? 0.6 : 0);
        const a = ambSpawn(kind, p0, to, 1.6, { f: rnd(0.9, 1), v0: 0, stopAt: [{ at: Math.max(0.3, q.d - p0), wait: Infinity }] }); a.inQueue = true; cars.push(a); }
      AMB.queues.push({ d: q.d, kind: q.kind, cars, go: false, t: 0 }); }
    // cars behind the learner (they follow with a normal gap: visible in the mirrors)
    AMB.tFol -= dt;
    if (DN.fol && AMB.tFol <= 0 && room) { AMB.tFol = rnd(5, 14); let have = 0, back = 0; for (const a of actors) if (a.fol && !a.removed) { have++; back = Math.max(back, d - a.d); }
      if (have < DN.fol && v > 4 && d > 130 && d < Z.len - 200) { const from = d - Math.max(rnd(70, 95), back + rnd(18, 30));
        if (from > 20 && !actors.some(a => !a.removed && a.solid && a.P.route === r && a.P.dir > 0 && Math.abs(a.d - from) < 14)) { const a = ambSpawn(Math.random() < 0.8 ? 'car' : 'van', from, Z.len - 15, SIM.laneAt ? Math.max(1.0, SIM.laneAt(d) - (window.LANES && LANES.laneDelta ? LANES.laneDelta(r, d) : 0) /* lanes: nominal lane, the survey puts the car in the real one */) : 1.6, { f: 1.08 }); a._v = Math.max(v, 5); a.fol = true; } } }
    // a cyclist ahead at the right edge of the lane (to be passed with room)
    AMB.tBike -= dt;
    if (DN.bike && !window.BIKES /* bikes: bikes.js owns the cyclists ahead (to be overtaken) at every traffic level */ && AMB.tBike <= 0 && room && !inMw && lim <= 60 && v > 4) { AMB.tBike = rnd(50, 110) / DN.bike; const from = d + rnd(170, 240), to = Math.min(Z.len - 30, from + rnd(250, 500));
      if (to - from > 120 && !inZone(Z.noOnc, from) && (SIM.limitAt(from) || 50) <= 60) ambSpawn('bike', from, to, 3.2, { speed: rnd(4.5, 6.5), f: 1 }); }
  }
  T.ambient = on => { if (on === undefined) return AMB.on; AMB.on = !!on; if (!AMB.on) { for (const a of actors) if (a.tag === 'ambient') a.remove(); compact(); AMB.lead = null; AMB.queues.length = 0; if (AMB.zones) for (const p of AMB.zones.parked) p.a = null; } return AMB.on; };

  // ------------------------------------------------------------------ wiring
  function tick(dt) {
    if (!SIM.route) return;
    updateLearner(); LRN.h = SIM.groundAt(ORG[0] + LRN.x / KX, ORG[1] + LRN.y / KY, SIM.route, SIM.d);
    const run = !SIM.state.paused;
    if (run) for (let k = 0; k < actors.length; k++) { const a = actors[k]; if (!a.removed) a._step(dt); }
    for (let k = 0; k < actors.length; k++) { const a = actors[k]; if (!a.removed) a._place(run ? dt : 0); }
    try { lamps(run ? dt : 0); } catch (e) { console.error('lamps', e); }   // signals: indicator lamps
    if (run) { guard(); try { stuckWatch(dt); } catch (e) { console.error('stuckWatch', e); } AMB.t -= dt; if (AMB.on && AMB.t <= 0) { AMB.t = 0.25; try { ambient(0.25); } catch (e) { console.error('ambient', e); } } }
    compact();
  }
  T._tick = tick;   // (tests) advance traffic by dt seconds
  T.init = sim => {
    SIM = sim; C = SIM.Cesium; viewer = SIM.viewer; globe = viewer.scene.globe; carto = new C.Cartographic(); scratchPos = new C.Cartesian3();
    try { lampImg = lampCanvas(); lampBB = viewer.scene.primitives.add(new C.BillboardCollection()); } catch (e) { console.warn('indicator lamps off', e); }   // signals:
    SIM.onTick(tick);
    if (window.SETTINGS) { setDensity(SETTINGS.get('traffic')); SETTINGS.on('traffic', l => { setDensity(l, true); SIM.toast({ light: 'Traffic: light', normal: 'Traffic: normal', heavy: 'Traffic: heavy', rush: 'Traffic: rush hour (queues, cars behind you)' }[l] || 'Traffic: ' + l, '', 2000); }); }   // density
    SIM.onRoute(r => { for (const a of actors) if (a.tag === 'ambient') a.remove(); compact(); AMB.lead = null; AMB.queues.length = 0; AMB.zones = buildZones(r); AMB.lastD = SIM.d; AMB.tOnc = 2.5 / DN.k; AMB.tLead = rnd(10, 25) / DN.k; AMB.tFol = 6; });
    addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.key.toLowerCase() !== 't') return;
      SIM.toast(T.ambient(!AMB.on) ? 'Ambient traffic ON' : 'Ambient traffic OFF', '', 1500); });
    // warm the model cache so the first cars appear instantly
    for (const [k, col] of [['car', CAR_COLORS[0]], ['car', CAR_COLORS[2]], ['car', CAR_COLORS[4]]]) C.Model.fromGltfAsync({ url: modelUrl(k, col), show: false, shadows: C.ShadowMode.DISABLED, allowPicking: false })
      .then(m => { m._url = modelUrl(k, col); m._st = { phase: 0 }; viewer.scene.primitives.add(m); release(m); }).catch(() => {});
  };
})();
