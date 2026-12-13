// Weather visuals for the Three.js renderer. ../weather.js runs unchanged and keeps owning the STATE (window.WEATHER: preset, rain, fog,
// light, wet-road physics, wipers, sound, HUD badge, the 2D windscreen canvas with mist film + wiper blades). Its Cesium-only visuals
// (post-process stage, scene.light, sky / imagery tweaks, clock time for dusk) are no-ops on the shim; this file re-creates them here,
// driven by the same WEATHER values every frame (eased like the module eases its own: ~1.3 /s; WEATHER.snap() jumps both).
//
//   sky + light   an overcast dome (own noise "cloud deck", fog-coloured at the horizon) over the clear sky; sun cut to ~9 %, hemisphere
//                 light up and grey, a grey image-based-lighting map (so wet asphalt / glass reflect a grey sky, not a blue one), exposure
//                 down with WEATHER.light; dusk = api.setTime(20.3 h) + lit windows + own dipped beam.
//   fog           scene.fog density from WEATHER.visibility (same optical depth at the visibility distance as the old post-process fog),
//                 fog colour grey (blue-grey at dusk); the far mountain ranges melt into it.
//   rain          (a) a camera-following volume of streak particles, slanted by the car's speed (1 draw call; quality >= 1);
//                 (b) one full-screen pass before tone mapping: the old screen-space streak layers + colour grading (saturation, dusk tint)
//                     + refraction through the windscreen drops. The pass is disabled in clear weather (zero cost).
//   windscreen    the drops are the module's own (spawned, running down, CLEARED BY ITS WIPERS): their draw calls on the 2D canvas are
//                 intercepted and the drops are drawn as little refracting lenses in pass (b) instead of grey discs (quality >= 1).
//   wet road      road / markings / pavements / roofs get darker and glossy with WEATHER.wet (puddles from noise, rain ripples at quality >= 2).
//   lamps         the module's lamp billboards (BillboardCollection of the shim) are re-shaded here: metric size, additive, HDR (they bloom
//                 at quality >= 2), they cut through fog further than the car, and each gets a streak reflection on the wet road.
//
// window.WXN = { vis (the eased values), snap(), dbg } for tests and for shim-mirrors.js (mirror grading).
import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

export function install(api) {
  const { scene, camera, renderer, U, sun, hemi } = api, Q = new URLSearchParams(location.search);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, lerp = (a, b, t) => a + (b - a) * t;
  const vis = { rain: 0, fog: 0, light: 1, visInv: 0, sat: 1, dusk: 0, cloud: 0, wet: 0 }, dbg = { lamps: 0, refl: 0, drops: 0, env: 0, pass: false, particles: 0 };
  let snapNext = true, W = null;
  const WXN = window.WXN = { vis, dbg, snap() { snapNext = true; } };

  // ---- what main.js built (found in the scene graph: there is no handle for these on the api)
  const clouds = scene.children.find(o => o.isMesh && o.material && o.material.uniforms && o.material.uniforms.uCover);
  const ranges = scene.children.filter(o => o.isMesh && o.renderOrder === -2 && o.material && o.material.isMeshBasicMaterial);
  const headlamp = scene.children.find(o => o.isSpotLight);
  const fog = scene.fog;

  // ---- eased weather values --------------------------------------------------------------------------------------------
  function ease(dt) {
    if (!W && window.WEATHER) { W = window.WEATHER; snapNext = true; const s0 = W.snap; W.snap = function () { snapNext = true; return s0.apply(this, arguments); }; }
    const p = W ? (W.presets[W.preset] || {}) : {};
    const t = W ? { rain: W.rain, fog: W.fog, light: W.light, visInv: isFinite(W.visibility) ? 1 / W.visibility : 0, sat: p.sat == null ? 1 : p.sat, dusk: p.dusk ? 1 : 0, cloud: W.preset === 'sunny' ? 0 : 1, wet: W.wet ? 1 : 0 }
                : { rain: 0, fog: 0, light: 1, visInv: 0, sat: 1, dusk: 0, cloud: 0, wet: 0 };
    const snap = snapNext || (window.SIM && window.SIM.loading), k = snap ? 1 : Math.min(1, dt * 1.3); snapNext = false;
    for (const key in t) { vis[key] += (t[key] - vis[key]) * (key === 'wet' && !snap ? k * (t.wet ? 0.5 : 0.12) : k); if (Math.abs(t[key] - vis[key]) < 1e-4) vis[key] = t[key]; }
  }

  // ---- time of day (dusk) and the clear-weather base values setTime() leaves behind ---------------------------------------
  const DUSK = 20.3, base = {}; let userT = api.time, seenT = null;
  function capture() { const cu = clouds && clouds.material.uniforms;
    Object.assign(base, { sun: sun.intensity, hemi: hemi.intensity, hemiCol: hemi.color.clone(), env: scene.environmentIntensity, exp: renderer.toneMappingExposure, night: U.uNight.value,
      head: headlamp ? headlamp.intensity : 0, fogD: fog.density, lit: cu ? cu.uLit.value.clone() : null, shade: cu ? cu.uShade.value.clone() : null }); seenT = api.time; }
  capture();
  function timeCtl() {
    if (Math.abs(api.time - seenT) > 1e-5) { if (vis.dusk < 0.01) userT = api.time; capture(); }   // someone else called setTime: new base
    const want = lerp(userT, Math.max(userT, DUSK), vis.dusk), settled = vis.dusk === 0 || vis.dusk === 1;
    if (Math.abs(want - api.time) > (settled ? 1e-4 : 0.05)) { api.setTime(want); capture(); }
  }

  // ---- overcast dome: replaces the clear sky when it is cloudy (drawn after sky, clouds and mountain ranges, behind everything else)
  const domeU = { tNoise: U.tNoise, uTime: U.uTime, uFog: { value: new THREE.Color() }, uZen: { value: new THREE.Color() }, uA: { value: 0 }, uTex: { value: 0.3 } };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), new THREE.ShaderMaterial({ uniforms: domeU, side: THREE.BackSide, transparent: true, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position * 30000., 1.); gl_Position = p; }',
    fragmentShader: `uniform sampler2D tNoise; uniform float uTime, uA, uTex; uniform vec3 uFog, uZen; varying vec3 vD;
      void main(){ vec3 d = normalize(vD); float e = max(d.y, 0.);
        vec2 p = d.xz / (e + .12) * .26 + uTime * vec2(.0016, .0006);
        float n = texture2D(tNoise, p * .31).g * .45 + texture2D(tNoise, p).r * .35 + texture2D(tNoise, p * 2.7 + .31).b * .2; n = smoothstep(.22, .78, n);
        float hz = smoothstep(.0, .34, e);
        vec3 c = mix(uFog, uZen * (1. + (n - .5) * uTex * (.4 + .6 * hz)), hz);
        gl_FragColor = vec4(c, uA); }` }));
  dome.frustumCulled = false; dome.renderOrder = -0.5; dome.visible = false; scene.add(dome);

  // ---- grey image-based light for cloudy weather (scene.environment is main.js's clear-sky map otherwise)
  const pmrem = new THREE.PMREMGenerator(renderer), envScene = new THREE.Scene(), envU = { uFog: { value: new THREE.Color() }, uZen: { value: new THREE.Color() } };
  envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 24, 12), new THREE.ShaderMaterial({ uniforms: envU, side: THREE.BackSide, depthWrite: false, toneMapped: false,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: 'uniform vec3 uFog, uZen; varying vec3 vD; void main(){ float e = normalize(vD).y; vec3 c = e > 0. ? mix(uFog, uZen, smoothstep(0., .5, e)) : mix(uFog, uFog * vec3(.34, .33, .30), smoothstep(0., -.18, e)); gl_FragColor = vec4(c, 1.); }' })));
  let myEnv = null, mainEnv = null, envKey = '', envAt = 0;
  function envCtl(now) {
    if (vis.cloud < 0.5 || !haveFog) return;
    const key = [wxFog.r, wxFog.g, wxFog.b, wxZen.r, wxZen.g, wxZen.b].map(v => Math.round(Math.log(v + 1e-4) * 22)).join();
    if (key === envKey || (myEnv && now - envAt < 220)) return; envKey = key; envAt = now;
    envU.uFog.value.copy(wxFog); envU.uZen.value.copy(wxZen);
    const rt = pmrem.fromScene(envScene, 0, 1, 1000), old = myEnv; myEnv = rt; dbg.env++;
    if (old) { if (scene.environment === old.texture) scene.environment = rt.texture; old.dispose(); }
  }

  // ---- fog colour, sky dome, ranges: finalised at the very start of the scene's render (main.js rewrites the fog colour whenever it
  //      refreshes its environment map, after the beforeRender hooks have run)
  const baseFog = new THREE.Color(), wxFog = new THREE.Color(), wxZen = new THREE.Color(), lastFog = new THREE.Color(-1, -1, -1); let haveFog = false;
  function mixFog() {
    const L = vis.light, dk = vis.dusk, lum = baseFog.r * 0.2126 + baseFog.g * 0.7152 + baseFog.b * 0.0722, b = lum * (0.3 + 0.62 * L) / 0.92 * lerp(1, 0.8, dk);
    wxFog.setRGB(b * (0.96 - 0.2 * dk), b * (0.98 - 0.1 * dk), b * (1.0 + 0.14 * dk));
    const zk = lerp(lerp(1.45, 1.06, vis.fog), 0.82, dk); wxZen.setRGB(wxFog.r * zk, wxFog.g * zk, wxFog.b * zk * (1 + 0.05 * dk));
  }
  const prevOBR = scene.onBeforeRender;
  scene.onBeforeRender = function (r, s, cam, rt) {
    if (prevOBR) prevOBR.apply(this, arguments);
    if (!fog.color.equals(lastFog)) { baseFog.copy(fog.color); haveFog = true; }   // main.js wrote a new clear-weather fog colour
    mixFog(); const c = vis.cloud;
    fog.color.copy(baseFog).lerp(wxFog, c); lastFog.copy(fog.color);
    ranges.forEach((m, i) => { m.material.color.copy(baseFog).multiplyScalar(i ? 0.78 : 0.95).lerp(wxFog, c); });
    domeU.uFog.value.copy(wxFog); domeU.uZen.value.copy(wxZen); domeU.uA.value = c; domeU.uTex.value = lerp(1.3, 0.25, vis.fog); dome.visible = c > 0.003;
    if (myEnv && c >= 0.5) { if (scene.environment !== myEnv.texture) { mainEnv = scene.environment; scene.environment = myEnv.texture; } }
    else if (myEnv && scene.environment === myEnv.texture) scene.environment = mainEnv;
  };

  // ---- wet surfaces: extend main.js's patched materials (found by their program key) ------------------------------------------
  const WU = { uWet: { value: 0 }, uRainK: { value: 0 }, uRip: { value: 0 } };
  const WET = {
    road: { c: `{ float wn = texture2D(tNoise, vWp.xz / 14.).r * .6 + texture2D(tNoise, vWp.xz / 3.3).g * .4; wxPud = smoothstep(.44, .72, wn) * uWet;
        diffuseColor.rgb *= mix(1., .54, uWet) * (1. - .25 * wxPud); roughnessFactor = mix(roughnessFactor, mix(.33, .06, wxPud), uWet); }`,
      n: `if (uWet * uRip > .01) { vec2 q = vWp.xz; vec2 dn = (texture2D(tNoise, q / .83 + uTime * vec2(.37, .23)).rg - .5) + (texture2D(tNoise, q / .31 - uTime * vec2(.29, .43)).gb - .5);
        normal = normalize(normal + (viewMatrix * vec4(dn.x, 0., dn.y, 0.)).xyz * (.015 + .13 * wxPud * uRainK) * uWet * smoothstep(45., 6., length(vViewPosition))); }` },
    mark: { c: 'diffuseColor.rgb *= mix(1., .68, uWet); roughnessFactor = mix(roughnessFactor, .3, uWet);' },
    walk: { c: '{ float wn = texture2D(tNoise, vWp.xz / 5.1).b; diffuseColor.rgb *= mix(1., .6, uWet); roughnessFactor = mix(roughnessFactor, mix(.55, .2, smoothstep(.45, .7, wn)), uWet); }' },
    roof: { c: 'diffuseColor.rgb *= mix(1., .7, uWet); roughnessFactor = mix(roughnessFactor, .42, uWet);' },
    wall: { c: 'diffuseColor.rgb *= mix(1., .9, uWet);' },
  };
  { const done = new Set();
    scene.traverse(o => { const m = o.material; if (!m || !m.isMeshStandardMaterial || done.has(m) || !m.customProgramCacheKey || !m.onBeforeCompile) return; let key; try { key = m.customProgramCacheKey(); } catch { return; }
      const w = WET[key]; if (!w) return; done.add(m); const obc = m.onBeforeCompile;
      m.onBeforeCompile = function (sh, r) { obc.call(this, sh, r); Object.assign(sh.uniforms, WU);
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uWet, uRainK, uRip; float wxPud = 0.;')
          .replace('#include <normal_fragment_begin>', w.c + '\n#include <normal_fragment_begin>');
        if (w.n) sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + w.n); };
      m.customProgramCacheKey = () => key + '-wx'; m.needsUpdate = true; }); }

  // ---- rain particles: streaks in a box that travels with the camera -----------------------------------------------------------
  const NP = 7000, BOX = new THREE.Vector3(26, 15, 26);
  const rainU = { uBox: { value: BOX }, uOff: { value: new THREE.Vector3() }, uCamM: { value: new THREE.Vector3() }, uStreak: { value: new THREE.Vector3(0, .4, 0) }, uPx: { value: .001 }, uCol: { value: new THREE.Color() }, uA: { value: 0 } };
  const rain = (() => { const pos = new Float32Array(NP * 12), ac = new Float32Array(NP * 8), idx = new Uint32Array(NP * 6); let s = 12345; const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < NP; i++) { const x = rnd(), y = rnd(), z = rnd(); for (let k = 0; k < 4; k++) { pos.set([x, y, z], i * 12 + k * 3); ac[i * 8 + k * 2] = k & 1 ? 1 : -1; ac[i * 8 + k * 2 + 1] = k >> 1; } idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aC', new THREE.BufferAttribute(ac, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: rainU, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
      vertexShader: `attribute vec2 aC; uniform vec3 uBox, uOff, uCamM, uStreak; uniform float uPx; varying float vA, vS;
        void main(){ vec3 rel = mod(position * uBox + uOff - uCamM, uBox) - .5 * uBox;
          vec3 a = mat3(viewMatrix) * rel, b = mat3(viewMatrix) * (rel - uStreak), p = mix(a, b, aC.y);
          vec3 n = normalize(cross(b - a, p) + vec3(1e-6, 0., 0.)); float dist = length(p), px = dist * uPx, w = max(.0026, px * .6);
          p += n * aC.x * w; vS = aC.x;
          vA = smoothstep(1.0, 2.4, dist) * smoothstep(.5 * uBox.x, .3 * uBox.x, length(rel.xz)) * clamp(.0026 / (px * .6), .22, 1.);
          gl_Position = vA < .004 ? vec4(2., 2., 2., 1.) : projectionMatrix * vec4(p, 1.); }`,
      fragmentShader: 'uniform vec3 uCol; uniform float uA; varying float vA, vS; void main(){ gl_FragColor = vec4(uCol, uA * vA * (1. - vS * vS)); }' }));
    m.frustumCulled = false; m.renderOrder = 7; m.visible = false; scene.add(m); return m; })();
  const rainVel = new THREE.Vector3(1.4, -8.6, 0.5), rainOff = new THREE.Vector3(), carVel = new THREE.Vector3(), lastCam = new THREE.Vector3(), v3 = new THREE.Vector3();
  function rainCtl(dt, q) {
    v3.copy(camera.position).sub(lastCam); lastCam.copy(camera.position); const mv = v3.length(), sp = window.SIM && window.SIM.state && window.SIM.state.mode === 'drive' ? (window.SIM.v || 0) : 0;
    if (mv > 1e-4 && mv < 20 && sp > 0.05) carVel.lerp(v3.multiplyScalar(sp / mv), 0.3); else carVel.multiplyScalar(0.8);
    const on = q >= 1 && vis.rain > 0.01; rain.visible = on; dbg.particles = 0; if (!on) return;
    rainOff.addScaledVector(rainVel, dt); for (const k of ['x', 'y', 'z']) { rainOff[k] = ((rainOff[k] % BOX[k]) + BOX[k]) % BOX[k]; rainU.uCamM.value[k] = ((camera.position[k] % BOX[k]) + BOX[k]) % BOX[k]; }
    rainU.uOff.value.copy(rainOff); rainU.uStreak.value.copy(rainVel).sub(carVel).multiplyScalar(0.042);
    const H = renderer.domElement.clientHeight || 720; rainU.uPx.value = 2 * Math.tan(camera.fov * Math.PI / 360) / H;
    rainU.uCol.value.copy(fog.color).multiplyScalar(1.5).addScalar(0.02); rainU.uA.value = 0.3 + 0.25 * vis.rain;
    const n = Math.round(NP * clamp(vis.rain, 0, 1) * (q >= 2 ? 1 : 0.5)); rain.geometry.setDrawRange(0, n * 6); dbg.particles = n;
  }

  // ---- lamps on the traffic: the module's billboards, re-shaded; plus their reflections on the wet road -----------------------------
  const lampBB = [], BC = api.C && api.C.BillboardCollection;
  if (BC && BC.prototype && !BC.prototype._wxWrapped) { const add0 = BC.prototype.add; BC.prototype._wxWrapped = true;
    BC.prototype.add = function (o) { const b = add0.apply(this, arguments);
      // the shim keeps the billboard's collection in b._c, and weather.js keeps its scratch colour in b._c too (b._c = new C.Color()): the shim then
      // reads "collection.show" from a Color, gets undefined and never shows a lamp. Whatever is stored there answers show = true from now on.
      try { let cur = b._c; Object.defineProperty(b, '_c', { configurable: true, get: () => cur, set(v) { if (v && typeof v === 'object' && v.show === undefined) v.show = true; cur = v; } }); } catch {}
      // ... and Cesium copies an assigned position, while the shim keeps the reference: weather.js writes every lamp through ONE scratch
      // Cartesian3, so all lamps would sit on the last one. Copy on assignment, like Cesium.
      try { let pos = null; const set = v => { if (!v) { pos = null; return; } if (!pos) pos = { x: 0, y: 0, z: 0 }; pos.x = v.x; pos.y = v.y; pos.z = v.z; }; set(b.position); Object.defineProperty(b, 'position', { configurable: true, get: () => pos, set }); } catch {}
      try { const q = o && o.scaleByDistance; if (q && q.near === 6 && q.far === 380 && o.image && o.image.width === 64) { b._wxLamp = true; lampBB.push(b); const m = b._s.material; m.blending = THREE.AdditiveBlending; m.needsUpdate = true; } } catch {} return b; }; }
  const NR = 64, reflGeo = new THREE.BufferGeometry();
  reflGeo.setAttribute('position', new THREE.Float32BufferAttribute([-.5, 0, 0, .5, 0, 0, -.5, 0, 1, .5, 0, 1], 3)); reflGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2)); reflGeo.setIndex([0, 2, 1, 1, 2, 3]);
  const refl = new THREE.InstancedMesh(reflGeo, new THREE.ShaderMaterial({ uniforms: { tNoise: U.tNoise }, transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40,
    vertexShader: 'varying vec2 vUv; varying vec3 vC, vWp; void main(){ vUv = uv; vC = instanceColor; vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.); vWp = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `uniform sampler2D tNoise; varying vec2 vUv; varying vec3 vC, vWp; void main(){ float x = (vUv.x - .5) * 3.6, a = exp(-x * x) * smoothstep(0., .14, vUv.y) * smoothstep(1., .3, vUv.y);
      a *= .45 + 1.1 * texture2D(tNoise, vWp.xz / 1.1).r * texture2D(tNoise, vWp.xz / .23).g * 2.; gl_FragColor = vec4(vC * a, 1.); }` }), NR);
  refl.setColorAt(0, new THREE.Color(0, 0, 0)); refl.count = 0; refl.frustumCulled = false; refl.renderOrder = 4; refl.visible = false; scene.add(refl);
  const mI = new THREE.Matrix4(), vx = new THREE.Vector3(), vy = new THREE.Vector3(0, 1, 0), vz = new THREE.Vector3(), cI = new THREE.Color();
  function lampCtl(q) {
    const str = clamp((1 - vis.light) * 2.2 + vis.rain * 0.6 + vis.fog * 0.3, 0, 1), rho = fog.density, cp = camera.position;
    const H = renderer.domElement.clientHeight || 720, kpx = 2 * Math.tan(camera.fov * Math.PI / 360) / H, hRoad = api.B && api.B.hRoad, doRefl = q >= 1 && vis.wet > 0.05;
    let n = 0, nr = 0;
    for (const b of lampBB) { const s = b._s; if (!s.visible) continue; n++;
      const d = s.position.distanceTo(cp), c = b.color, front = !c || c.green > 0.5, att = Math.exp(-Math.pow(rho * d * 0.38, 2));
      const size = Math.max((front ? 0.46 : 0.36) * (1 + 2.2 * vis.fog * clamp(d / 60, 0.05, 1)) * (b.width < 30 && front ? 0.6 : 1), 3.2 * kpx * d); s.scale.set(size, size, 1);   // the halo grows with the fog between lamp and eye
      const I = (front ? 7.5 : 2.4) * (0.35 + 0.65 * str) * att, r = c ? c.red : 1, g = c ? c.green : 1, bl = c ? c.blue : 1;
      s.material.color.setRGB(r * r * I, g * g * I, bl * bl * I); s.material.opacity = 1;
      if (doRefl && nr < NR && d > 5 && d < 130) {   // the mirror point of a lamp 0.7 m up, seen from 1.2 m up, lies ~1/3 of the way towards the viewer: a long streak around it
        const dx = cp.x - s.position.x, dz = cp.z - s.position.z, dh = Math.hypot(dx, dz) || 1, ux = dx / dh, uz = dz / dh, a0 = Math.max(0.5, dh * 0.1), a1 = Math.min(dh - 2.2, dh * 0.62); if (a1 - a0 < 1) continue;
        const x0 = s.position.x + ux * a0, z0 = s.position.z + uz * a0, x1 = s.position.x + ux * a1, z1 = s.position.z + uz * a1; let y0 = s.position.y - 0.66, y1 = y0;
        if (hRoad) { const h0 = hRoad(x0, z0), h1 = hRoad(x1, z1); if (isFinite(h0) && Math.abs(h0 + 0.07 - y0) < 1.2) y0 = h0 + 0.09; if (isFinite(h1) && Math.abs(h1 + 0.07 - y1) < 2.5) y1 = h1 + 0.09; }
        vz.set(x1 - x0, y1 - y0, z1 - z0); vx.set(-uz, 0, ux).multiplyScalar(front ? 0.62 : 0.5); mI.makeBasis(vx, vy, vz); mI.setPosition(x0, y0, z0); refl.setMatrixAt(nr, mI);
        const k = I * (front ? 0.16 : 0.3) * vis.wet; refl.setColorAt(nr, cI.setRGB(r * r * k, g * g * k, bl * bl * k)); nr++; } }
    refl.count = nr; refl.visible = nr > 0; if (nr) { refl.instanceMatrix.needsUpdate = true; refl.instanceColor.needsUpdate = true; }
    dbg.lamps = n; dbg.refl = nr;
    if (headlamp) headlamp.intensity = Math.max(base.head, 120 * str * (0.35 + 0.65 * clamp((1 - vis.light) * 1.6, 0, 1)));   // own dipped beam
  }

  // ---- windscreen drops: taken from the module's 2D canvas, drawn as lenses ------------------------------------------------------
  const MAXD = 300, dropList = new Float32Array(MAXD * 5); let nDrops = 0, glassCv = null, glassOn = false, refract = false, glassW = 1, glassH = 1;
  function hookGlass() { const cv = document.getElementById('wxGlass'); if (!cv) return; glassCv = cv; const cx = cv.getContext('2d'); if (!cx || cx._wx) return; cx._wx = true;
    const draw0 = cx.drawImage, clear0 = cx.clearRect;
    cx.clearRect = function () { nDrops = 0; return clear0.apply(this, arguments); };
    cx.drawImage = function (img, x, y, w, h) { if (refract && arguments.length === 5 && img && img.width === 32 && img.height === 32) { if (nDrops < MAXD) { dropList.set([x + w / 2, y + h / 2, w / 2, h / 2, this.globalAlpha], nDrops * 5); nDrops++; } return; } return draw0.apply(this, arguments); }; }
  const dropGeo = new THREE.InstancedBufferGeometry(); dropGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0], 3)); dropGeo.setIndex([0, 1, 2, 2, 1, 3]);
  const dropA = new THREE.InstancedBufferAttribute(new Float32Array(MAXD * 4), 4), dropB = new THREE.InstancedBufferAttribute(new Float32Array(MAXD), 1); dropA.setUsage(THREE.DynamicDrawUsage); dropB.setUsage(THREE.DynamicDrawUsage);
  dropGeo.setAttribute('aD', dropA); dropGeo.setAttribute('aA', dropB); dropGeo.instanceCount = 0;
  const dropMesh = new THREE.Mesh(dropGeo, new THREE.ShaderMaterial({ depthTest: false, depthWrite: false, blending: THREE.NoBlending, side: THREE.DoubleSide, toneMapped: false,
    vertexShader: 'attribute vec4 aD; attribute float aA; varying vec2 vP; varying float vR, vAl; void main(){ vP = position.xy; vR = aD.z; vAl = aA; gl_Position = projectionMatrix * viewMatrix * vec4(aD.xy + position.xy * aD.zw, 0., 1.); }',
    fragmentShader: 'varying vec2 vP; varying float vR, vAl; void main(){ float r2 = dot(vP, vP); if (r2 > 1.) discard; gl_FragColor = vec4(vP.x * .5 + .5, -vP.y * .5 + .5, min(vR / 32., 1.), vAl * smoothstep(1., .72, r2)); }' }));
  dropMesh.frustumCulled = false; const dropScene = new THREE.Scene(); dropScene.add(dropMesh); const dropCam = new THREE.OrthographicCamera(0, 1, 0, 1, -1, 1);
  let dropRT = null, dropDirty = false; const DROPK = 1.7, ccol = new THREE.Color(), FLAT = new THREE.Color().setRGB(0.5, 0.5, 0);   // FLAT: "no tilt" where there is no drop
  function dropCtl() {
    if (!glassCv) hookGlass();
    glassOn = !!glassCv && glassCv.style.display !== 'none'; if (!glassOn) nDrops = 0;
    glassW = (glassCv && glassCv.clientWidth) || innerWidth; glassH = (glassCv && glassCv.clientHeight) || innerHeight;
    dbg.drops = nDrops; if (!dropRT || (!nDrops && !dropDirty)) return;
    for (let i = 0; i < nDrops; i++) { const o = i * 5; dropA.array[i * 4] = dropList[o]; dropA.array[i * 4 + 1] = dropList[o + 1]; dropA.array[i * 4 + 2] = dropList[o + 2] * DROPK; dropA.array[i * 4 + 3] = dropList[o + 3] * DROPK; dropB.array[i] = dropList[o + 4]; }
    dropA.needsUpdate = true; dropB.needsUpdate = true; dropGeo.instanceCount = nDrops;
    dropCam.right = glassW; dropCam.bottom = glassH; dropCam.updateProjectionMatrix();
    const prev = renderer.getRenderTarget(), a0 = renderer.getClearAlpha(), ac = renderer.autoClear; renderer.getClearColor(ccol);
    renderer.setRenderTarget(dropRT); renderer.setClearColor(FLAT, 0); renderer.autoClear = true; dropMesh.visible = nDrops > 0; renderer.render(dropScene, dropCam);
    renderer.setRenderTarget(prev); renderer.setClearColor(ccol, a0); renderer.autoClear = ac; dropDirty = nDrops > 0;
  }

  // ---- the full-screen weather pass (linear HDR, before tone mapping): drops, grading, screen-space rain -----------------------------
  const PASS = { uniforms: { tDiffuse: { value: null }, tDrops: { value: null }, uDrops: { value: 0 }, uRes: { value: new THREE.Vector2(1280, 720) }, uSat: { value: 1 }, uTint: { value: new THREE.Vector3(1, 1, 1) },
      uRain: { value: 0 }, uStreakK: { value: 1 }, uTime: { value: 0 }, uFog: { value: new THREE.Vector3(.5, .5, .5) }, uShift: { value: new THREE.Vector2() } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `uniform sampler2D tDiffuse, tDrops; uniform float uDrops, uSat, uRain, uStreakK, uTime; uniform vec2 uRes, uShift; uniform vec3 uTint, uFog; varying vec2 vUv;
      float wxHash(vec2 q){ return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
      float wxStreak(vec2 uv, float cols, float stretch, float speed, float dens){ uv.x += uv.y * (.14 + uShift.y);
        vec2 gq = vec2(uv.x * cols, uv.y * cols * stretch + uTime * speed), id = floor(gq), f = fract(gq); float h = wxHash(id), x = abs(f.x - .5 - (wxHash(id + 7.3) - .5) * .7);
        return step(1. - dens, h) * smoothstep(.07, 0., x) * smoothstep(0., .25, f.y) * smoothstep(1., .45, f.y) * (.5 + .5 * h); }
      void main(){ vec3 col = texture2D(tDiffuse, vUv).rgb; float fl = dot(uFog, vec3(.3333));
        if (uDrops > .5) { vec4 dr = texture2D(tDrops, vUv);
          if (dr.a > .03) { vec2 n = dr.xy * 2. - 1.; float R = dr.b * 32., r2 = min(dot(n, n), 1.);
            vec3 rc = texture2D(tDiffuse, clamp(vUv - n * R * 2.6 / uRes, vec2(.002), vec2(.998))).rgb * .94;   // a drop is a tiny wide-angle lens: the picture in it is upside down
            rc *= 1. - .6 * smoothstep(.5, 1., r2); vec3 nn = normalize(vec3(n, sqrt(1. - r2) + .25));
            rc += fl * 1.9 * pow(max(dot(nn, normalize(vec3(-.45, .62, .64))), 0.), 28.) + fl * .22 * smoothstep(.2, .9, -n.y) * (1. - r2);
            col = mix(col, rc, smoothstep(.03, .5, dr.a)); } }
        float lum = dot(col, vec3(.2126, .7152, .0722)), lamp = smoothstep(1.6, 3.2, max(col.r, max(col.g, col.b)));   // lamps keep their colour
        col = mix(mix(vec3(lum), col, uSat) * uTint, col, lamp);
        if (uRain > .01) { vec2 uv = vUv * vec2(uRes.x / uRes.y, 1.) + vec2(uShift.x, 0.);
          float s = wxStreak(uv, 46., .05, 2.6, .10 + .45 * uRain) * .5 + wxStreak(uv + 3.7, 95., .07, 3.4, .12 + .5 * uRain) * .32 + wxStreak(uv + 9.1, 170., .09, 4.4, .15 + .5 * uRain) * .2;
          col = mix(col, uFog * 1.3 + .02, clamp(s * (.35 + .5 * uRain) * uStreakK, 0., .6));
          col = mix(vec3(fl), col, 1. - .1 * uRain); }
        gl_FragColor = vec4(col, 1.); }` };
  let pass = null; const fxOn = Q.get('fx') !== '0';
  api.passes.push((w, h) => { if (pass && pass.dispose) try { pass.dispose(); } catch {}
    pass = new ShaderPass(PASS); pass.enabled = false;
    if (dropRT) dropRT.dispose(); dropRT = new THREE.WebGLRenderTarget(Math.max(8, Math.round(w / 2)), Math.max(8, Math.round(h / 2)), { depthBuffer: false }); dropDirty = true; return pass; });
  function passCtl(q) {
    refract = fxOn && q >= 1 && !!pass && !!dropRT;
    if (!pass) return; const u = pass.uniforms, dk = vis.dusk;
    u.tDrops.value = dropRT ? dropRT.texture : null; u.uDrops.value = refract && nDrops > 0 ? 1 : 0; u.uRes.value.set(glassW, glassH);
    u.uSat.value = lerp(1, vis.sat, 0.75); u.uTint.value.set(1 - 0.12 * dk, 1 - 0.05 * dk, 1 + 0.08 * dk);
    u.uRain.value = vis.rain; u.uStreakK.value = q >= 1 ? 0.6 : 1; u.uTime.value = (performance.now() / 1000) % 600; u.uFog.value.set(fog.color.r, fog.color.g, fog.color.b);
    u.uShift.value.set(camera.rotation.y * 1.15, clamp((window.SIM ? window.SIM.v || 0 : 0) * 0.004, 0, 0.1));
    pass.enabled = vis.rain > 0.005 || vis.sat < 0.995 || dk > 0.005 || u.uDrops.value > 0; dbg.pass = pass.enabled;
  }

  // ---- every frame -----------------------------------------------------------------------------------------------------------------
  const GREY = new THREE.Color(0xdfe4ec);
  api.hooks.beforeRender.push(dt => {
    const q = api.quality, now = performance.now();
    ease(dt); timeCtl();
    const c = vis.cloud, L = vis.light, dk = vis.dusk;
    sun.intensity = base.sun * lerp(1, 0.09, c);
    hemi.intensity = base.hemi * lerp(1, 1.5 * (0.5 + 0.5 * L), c); hemi.color.copy(base.hemiCol).lerp(GREY, c * 0.85);
    scene.environmentIntensity = base.env * lerp(1, 1.1, c);
    renderer.toneMappingExposure = base.exp * lerp(1, 0.74 + 0.26 * L, c);
    U.uNight.value = Math.max(base.night, c * clamp((0.62 - L) * 2.4, 0, 0.85));
    fog.density = Math.max(base.fogD, 1.68 * vis.visInv);
    if (clouds && base.lit) { const cu = clouds.material.uniforms; cu.uLit.value.copy(base.lit).multiplyScalar(lerp(1, 0.5, c)); cu.uShade.value.copy(base.shade).multiplyScalar(lerp(1, 0.5, c)); }
    WU.uWet.value = vis.wet; WU.uRainK.value = vis.rain; WU.uRip.value = q >= 2 ? 1 : 0;
    mixFog(); envCtl(now);
    try { lampCtl(q); } catch (e) { if (!dbg.err) console.error('shim-weather lamps', dbg.err = e); }
    try { rainCtl(dt, q); } catch (e) { if (!dbg.err) console.error('shim-weather rain', dbg.err = e); }
    try { dropCtl(); passCtl(q); } catch (e) { if (!dbg.err) console.error('shim-weather pass', dbg.err = e); }
  });
}
