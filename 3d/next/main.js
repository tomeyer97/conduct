// The Three.js renderer: all seven exam routes around Cossonay, loaded as 500 m tiles while the car drives (world.js).
// Real geometry (OSM + swisstopo, see tools/next-bake-tiles.mjs), procedural materials, physically based light, post-processing.
// World: world.js keeps the tiles near the camera (built in tile-worker.js by build.js), graph.json is the area-wide road graph the traffic
// analysis (aware.js) runs on for the selected route. URL: tr=<m> tile radius (default 900) · worker=0 build tiles on the main thread ·
// all wait for every wanted tile before the first frame (screenshots) · q=0..3 quality · t=<hour> · d=<m> start (demo page).
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { makeWorld } from './world.js';
import * as ASSETS from './assets.js';
import * as SIGNS from './signs3d.js';
import { analyse, handover } from './aware.js';
import { makeAwareUI } from './aware-ui.js';
import { makeCesium } from './cesium-shim.js';

// FULL (set by ../next.html): the existing drive modules (../core.js, traffic.js, life.js …) run on this renderer through cesium-shim.js
const FULL = !!window.FULL, NOEL = document.createElement('div');
const Q = new URLSearchParams(location.search), $ = id => document.getElementById(id) || NOEL;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const SHOT = Q.has('shot'), say = m => { $('loadStep').textContent = m; return new Promise(r => setTimeout(r, 0)); };

// ---- renderer ------------------------------------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.info.autoReset = false; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
if (FULL) { document.getElementById('cesium').appendChild(renderer.domElement); renderer.domElement.style.display = 'block'; } else document.body.prepend(renderer.domElement);
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, .25, 130000); scene.add(camera);
scene.fog = new THREE.FogExp2(0xbcd0e0, .00011);

// ---- shared shader bits --------------------------------------------------------------------------------------------
function noiseTexture() {   // three independent tileable value-noise channels
  const N = 256, d = new Uint8Array(N * N * 4);
  for (let ch = 0; ch < 3; ch++) { const acc = new Float32Array(N * N); let amp = 1, tot = 0;
    for (const per of [4, 8, 16, 32, 64]) { const lat = new Float32Array(per * per); for (let i = 0; i < lat.length; i++) lat[i] = hash(i * 1.37 + ch * 91.7 + per * 13.1); const cs = N / per;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const fx = x / cs, fy = y / cs, x0 = fx | 0, y0 = fy | 0, u = fx - x0, v = fy - y0, su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v), x1 = (x0 + 1) % per, y1 = (y0 + 1) % per;
        acc[y * N + x] += amp * lerp(lerp(lat[y0 * per + x0], lat[y0 * per + x1], su), lerp(lat[y1 * per + x0], lat[y1 * per + x1], su), sv); }
      tot += amp; amp *= .55; }
    for (let i = 0; i < N * N; i++) d[i * 4 + ch] = clamp(((acc[i] / tot) - .5) * 1.9 + .5, 0, 1) * 255; }
  for (let i = 0; i < N * N; i++) d[i * 4 + 3] = 255;
  const t = new THREE.DataTexture(d, N, N); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
}
const blankTex = (() => { const t = new THREE.DataTexture(new Uint8Array([124, 148, 71, 0]), 1, 1); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; return t; })();
// tLand / uRect / uEdge: the land-use picture of ONE tile (each tile's terrain material carries its own, see terrainMaterial); tFar / uFarRect: the 8 m land-use raster of the whole area
const U = { tNoise: { value: noiseTexture() }, uNight: { value: 0 }, uTime: { value: 0 }, tLand: { value: blankTex }, uRect: { value: new THREE.Vector4(0, 0, 1, 1) }, uEdge: { value: new THREE.Vector4() }, tFar: { value: blankTex }, uFarRect: { value: new THREE.Vector4(0, 0, 1, 1) } };
const GL = `uniform sampler2D tNoise; uniform float uNight, uTime; varying vec3 vWp;
vec3 S(vec3 c){ return pow(c, vec3(2.2)); } float h1(float n){ return fract(sin(n)*43758.5453); } float h2(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }`;
function patch(mat, name, o) {
  mat.onBeforeCompile = sh => { Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp; uniform float uTime;\n' + (o.vDecl || ''))
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n' + (o.vert || ''))
      .replace('#include <color_vertex>', '#include <color_vertex>\n' + (o.vColor || ''))
      .replace('#include <project_vertex>', '#include <project_vertex>\n#ifdef USE_INSTANCING\nvWp = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;\n#else\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#endif');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GL + '\n' + (o.fDecl || ''))
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + (o.color || ''))
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + (o.rough || ''))
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n' + (o.metal || ''))
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + (o.emissive || '')); };
  mat.customProgramCacheKey = () => name; return mat;
}

const M = {};
const TERRAIN = { fDecl: 'uniform sampler2D tLand, tFar; uniform vec4 uRect, uEdge, uFarRect;', color: `float wat = 0.; {
  vec2 xz = vWp.xz; float n1 = texture2D(tNoise, xz / 37.).r, n2 = texture2D(tNoise, xz / 311.).g, n3 = texture2D(tNoise, xz / 4.3).b, n4 = texture2D(tNoise, xz / 2900.).r;
  vec2 fr2 = (mat2(.83, -.56, .56, .83) * xz) / vec2(230., 150.) + (n1 - .5) * .1; vec2 fc = floor(fr2); float fh = h2(fc), n5 = texture2D(tNoise, mat2(.8, -.6, .6, .8) * xz / 2.7).g, n6 = texture2D(tNoise, mat2(.6, .8, -.8, .6) * xz / .83).r;   // (rotated against each other: no lattice of repeats close up)
  vec3 field = fh < .3 ? S(vec3(.50, .60, .27)) : fh < .5 ? S(vec3(.72, .66, .38)) : fh < .64 ? S(vec3(.58, .50, .36)) : fh < .85 ? S(vec3(.47, .58, .26)) : S(vec3(.56, .63, .30));
  if (h2(fc + 7.) > .9) field = S(vec3(.30, .40, .20));
  { vec2 fwp = fwidth(fr2), ed = min(fract(fr2), 1. - fract(fr2)) / max(fwp, vec2(1e-5)); field = mix(mix(S(vec3(.36, .42, .22)), field, .45), field, smoothstep(.0, 2.4, min(ed.x, ed.y)));   // field boundaries: a thin anti-aliased verge line
    field = mix(field, S(vec3(.50, .57, .29)), smoothstep(.12, .6, max(fwp.x, fwp.y))); }
  { float ang = h2(fc + 3.) * 3.14; float rw = dot(xz, vec2(cos(ang), sin(ang))) / 1.6, fwr = fwidth(rw); field *= 1. + (smoothstep(.2, .5, abs(fract(rw) - .5)) - .5) * .16 * (1. - smoothstep(.2, .7, fwr)) * step(.3, fh); }
  vec2 uv = (xz - uRect.xy) / uRect.zw, fu = (xz - uFarRect.xy) / uFarRect.zw; vec3 col = field;
  if (fu.x > 0. && fu.x < 1. && fu.y > 0. && fu.y < 1.) { vec4 f = texture2D(tFar, fu); vec2 fe = min(fu, 1. - fu) * uFarRect.zw; col = mix(col, f.rgb, f.a * smoothstep(0., 300., min(fe.x, fe.y))); }
  if (uv.x > 0. && uv.x < 1. && uv.y > 0. && uv.y < 1.) { vec4 l = texture2D(tLand, uv); vec2 e0 = uv * uRect.zw, e1 = (1. - uv) * uRect.zw;   // a tile's own picture; it fades out only on sides where no tile follows
    float fd = mix(1., smoothstep(0., 40., e0.x), uEdge.x) * mix(1., smoothstep(0., 40., e0.y), uEdge.y) * mix(1., smoothstep(0., 40., e1.x), uEdge.z) * mix(1., smoothstep(0., 40., e1.y), uEdge.w); col = mix(col, l.rgb, l.a * fd); }
  wat = smoothstep(.02, .06, col.b - max(col.r, col.g));   // open water (lake, ponds): lighter, hazier than the map colour, a little movement instead of ground noise
  col *= mix(.74, 1.2, n1 * .5 + n3 * .5) * (.8 + .28 * n5 + .16 * n6); col = mix(col, col * vec3(1.12, 1.03, .78), n2 * .6);
  col = mix(col, S(vec3(.47, .60, .68)) * (.92 + .12 * texture2D(tNoise, xz / 190. + uTime * .004).r), wat);
  diffuseColor.rgb = col; }`, rough: 'roughnessFactor = mix(roughnessFactor, .35, wat);' };
// every tile has its own terrain material (same program, its own land picture)
const terrainMaterial = (tex, rect, edge) => { const m = patch(new THREE.MeshStandardMaterial({ roughness: .95, metalness: 0 }), 'terrain', TERRAIN), base = m.onBeforeCompile; m.onBeforeCompile = sh => { base(sh); sh.uniforms.tLand = { value: tex }; sh.uniforms.uRect = { value: rect }; sh.uniforms.uEdge = { value: edge }; }; return m; };
M.terrain = terrainMaterial(blankTex, new THREE.Vector4(0, 0, 1, 1), new THREE.Vector4());
M.road = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -10 }), 'road', { color: `
  float rn = texture2D(tNoise, vWp.xz / 2.9).r, rn2 = texture2D(tNoise, vWp.xz / 47.).g, rn3 = texture2D(tNoise, vWp.xz / .41).b;
  float rn4 = texture2D(tNoise, vWp.xz / .13).g; diffuseColor.rgb *= .9 + .12 * rn + .07 * (rn2 - .5) + .12 * rn3 + .1 * (rn4 - .5);`, rough: 'roughnessFactor = .9 + .08 * rn3;' });
M.mark = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -22 }), 'mark', { color: `
  float wn = texture2D(tNoise, vWp.xz / 1.7).r; diffuseColor.rgb *= .72 + .3 * wn;` });
M.walk = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .92 }), 'walk', { color: `
  float sn = texture2D(tNoise, vWp.xz / 2.3).g; vec2 sl = fract(vWp.xz / 1.0); diffuseColor.rgb *= .8 + .28 * sn; ` });
M.hedge = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .95, side: THREE.DoubleSide }), 'hedge', { color: `
  vec2 hq = vec2(vWp.x + vWp.z * .73, vWp.y * 1.3 + vWp.z * .31); float hn = texture2D(tNoise, hq / 1.9).r, hn2 = texture2D(tNoise, hq / .31).b, hn3 = texture2D(tNoise, hq / .09).g; diffuseColor.rgb *= .5 + .5 * hn + .4 * hn2 + .3 * (hn3 - .4);` });
// The facade shader. Per wall: vF = (metres along the wall, metres above the building's base), vG = (wall length, eave height, seed, type + flags / 16).
// Types and flags are set in build.js (buildings): 0 house · 1 apartment block · 2 shed · 3 plain (chimney, post) · 4 old-town row house · 5 farm / barn ·
// 6 industrial shed · 7 commercial box · 8 modern villa · 9 public; flags: 1 street front, 2 / 4 gable half (ridge at start / end), 8 shopfront.
M.wall = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .93, metalness: 0 }), 'wall', {
  vDecl: 'attribute vec4 aF; attribute vec2 aS; varying vec2 vF; flat varying vec4 vG;', vert: 'vF = aF.xy; vG = vec4(aF.zw, aS);', fDecl: `varying vec2 vF; flat varying vec4 vG;
  // one opening seen with depth: p = position from its centre line / floor, hw = half width, y0..y1 = sill..head, par = view shift per metre of depth, dp = depth of the reveal,
  // bars: 0 none, 1 cross, 2 one mullion, 3 small panes
  vec3 fOpen(vec3 base, vec2 p, float hw, float y0, float y1, vec2 par, float dp, float bars, vec3 frameC, float rnd, float px, inout float glass, inout float lit) {
    vec2 s = p - par * dp; float ax = abs(s.x);
    if (ax > hw || s.y < y0 || s.y > y1) { if (s.y < y0) return mix(base, S(vec3(.80, .78, .74)), .6); return base * (s.y > y1 ? .46 : .64); }   // the reveal: sill, soffit, jambs
    float fr = min(hw - ax, min(s.y - y0, y1 - s.y)), mull = 9.; vec3 c;
    if (bars > .5 && bars < 1.5) mull = min(ax, abs(s.y - mix(y0, y1, .64))); else if (bars > 1.5 && bars < 2.5) mull = ax; else if (bars > 2.5) mull = min(abs(fract(s.x / .5 + .5) - .5) * .5, abs(fract((s.y - y0) / .6 + .5) - .5) * .6);
    bool nocur = rnd < 0.; rnd = abs(rnd);   // (a negative rnd: a shop or office window, no curtains)
    if (fr < .06 || mull < .02 + px * .3) c = frameC;
    else { float cur = nocur ? 1. : h1(rnd * 7.3 + 1.); glass = 1.; lit = step(.7, rnd);
      c = mix(S(vec3(.12, .15, .19)), S(vec3(.44, .52, .60)), rnd * rnd * .7) * mix(.65, 1.1, smoothstep(y0, y1, s.y));
      if (cur < .6) { bool in1 = cur < .32 ? ax > hw * .42 : s.y > mix(y0, y1, .5);   // curtains or a half-drawn blind
        if (in1) { c = mix(c, S(vec3(.88, .86, .80)) * (.84 + .16 * sin(s.x * 40. + rnd * 20.)), .85); glass = .2; } } }
    return c * mix(.45, 1., smoothstep(0., .28, y1 - s.y)) * mix(.72, 1., smoothstep(0., .13, hw - ax)); }
  // a door leaf set back in the wall; rib = width of its boards / panels
  vec3 fDoor(vec3 base, vec2 p, float hw, float y1, vec2 par, vec3 dc, float rib, float hrib) { vec2 s = p - par * .22; float ax = abs(s.x); if (ax > hw || s.y > y1 || s.y < 0.) return base * (s.y > y1 ? .45 : s.y < 0. ? .9 : .62);
    vec3 c = dc * (.8 + .2 * smoothstep(.03, .09, abs(fract(s.x / rib) - .5))) * (hrib > 0. ? .86 + .14 * smoothstep(.04, .12, abs(fract(s.y / hrib) - .5)) : 1.); if (min(hw - ax, y1 - s.y) < .06) c = dc * .6;
    return c * mix(.5, 1., smoothstep(0., .25, y1 - s.y)); }`,
  color: `float fGlass = 0., fLit = 0.;
  { float u = vF.x, v = vF.y, L = vG.x, eH = vG.y, seed = floor(vG.z * 8192.) / 8192., cls = floor(vG.w + .002), fl = floor(fract(vG.w + .002) * 16.), ws = fract(vG.z * 517.3);
    bool front = mod(fl, 2.) > .5, gab0 = mod(floor(fl / 2.), 2.) > .5, gab1 = mod(floor(fl / 4.), 2.) > .5, shop = fl > 7.5;
    vec3 base = diffuseColor.rgb, wall = base; float px = fwidth(u) * 1.2, py = fwidth(v);
    float nz = texture2D(tNoise, vec2(u * .09 + seed * 7., v * .09)).r, nz2 = texture2D(tNoise, vec2(u, v) * .83).g;
    vec3 Nv = normalize(vNormal), Uv = normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz), Tv = normalize(cross(Nv, Uv)), Vv = normalize(vViewPosition); float vn = max(dot(Vv, Nv), .2); vec2 par = vec2(dot(Vv, Tv), dot(Vv, Uv)) / vn;
    float s1 = h1(seed * 5.13 + 1.), s2 = h1(seed * 13.7 + 2.), s3 = h1(seed * 29.3 + 3.);
    vec3 shutC = s1 < .3 ? S(vec3(.26, .38, .29)) : s1 < .55 ? S(vec3(.40, .26, .19)) : s1 < .75 ? S(vec3(.52, .25, .20)) : s1 < .9 ? S(vec3(.36, .44, .50)) : S(vec3(.80, .78, .72));
    vec3 stone = S(vec3(.74, .71, .65)), white = S(vec3(.90, .89, .86)), dark = S(vec3(.22, .23, .25)), wood = S(vec3(.37, .26, .18));
    vec3 accent = s3 < .22 ? S(vec3(.70, .12, .10)) : s3 < .44 ? S(vec3(.10, .26, .52)) : s3 < .62 ? S(vec3(.88, .46, .06)) : s3 < .8 ? S(vec3(.12, .40, .22)) : S(vec3(.25, .26, .28));
    bool is0 = cls < .5, is1 = cls > .5 && cls < 1.5, is2 = cls > 1.5 && cls < 2.5, is4 = cls > 3.5 && cls < 4.5, is5 = cls > 4.5 && cls < 5.5, is6 = cls > 5.5 && cls < 6.5, is7 = cls > 6.5 && cls < 7.5, is8 = cls > 7.5 && cls < 8.5, is9 = cls > 8.5;
    if (cls > 2.5 && cls < 3.5) wall *= .9 + .14 * nz2;
    else {
      // ---- the wall surface
      float ph = is0 ? .45 : is1 ? .55 : is2 ? .2 : is4 ? .7 : is5 ? .5 : is6 || is7 ? .3 : is8 ? .25 : .8; bool timber = false;
      if (is6) { float rib = abs(fract(u * 3.3) - .5); wall *= mix(1., .88 + .14 * smoothstep(.12, .3, rib), 1. - smoothstep(.1, .4, px * 2.7)); wall *= .93 + .1 * nz; wall = mix(wall, wall * vec3(.8, .74, .66), smoothstep(.62, .9, texture2D(tNoise, vec2(u * .31 + seed, v * .05)).b) * .35); }
      else if (is7) { float jx = abs(fract(u / 1.25) - .5) * 1.25, jy = abs(fract(v / .62) - .5) * .62; wall *= mix(.8, 1., smoothstep(0., .02 + px, min(jx, jy))) * (.95 + .07 * nz); }
      else { wall *= .88 + .16 * nz + .07 * nz2; wall *= mix(.86, 1., smoothstep(0., 1.6, v)); }
      if (is5) timber = v > eH - .05 || (u / L > .56 && s2 > .25) || (v > 3.3 && s3 > .5);   // farm: boarded gables, a barn part, sometimes a boarded upper floor
      if (is2) timber = s2 > .45;
      if (timber) { float bd = fract(u * 5.5); wall = wood * (.72 + .5 * h1(floor(u * 5.5) + seed * 40.)) * (.8 + .3 * nz2) * mix(mix(.62, 1., smoothstep(0., .1, bd) * smoothstep(1., .9, bd)), .9, smoothstep(.08, .4, px * 4.6)); wall = mix(wall, wall * vec3(1.1, 1.15, 1.2) * 1.3, .3 * nz); }
      if (v < eH) wall *= mix(.7, 1., smoothstep(0., .6, eH - v)); else if (is6 || is7 || is1 || is8) wall *= .78;   // shade under the eaves; the coping of a flat roof
      if (v < ph) { wall = mix(stone * (is6 || is7 || is8 ? .8 : .9), base * .62, is4 || is9 ? .12 : .35) * (.86 + .2 * nz2); wall *= mix(1.14, 1., smoothstep(0., .05, ph - v)) * mix(.78, 1., smoothstep(0., .25, v)); }
      else if (v < ph + .035) wall *= .72;
      // ---- openings
      float fh = is4 ? 3. : is2 ? 2.5 : 2.9, bw0 = is0 ? 2.7 : is1 ? 3.3 : is2 ? 2.9 : is4 ? 2.5 : is5 ? 3.1 : is6 ? 5. : is7 ? 2.5 : is8 ? 3.3 : 3.;
      float nb = floor(L / bw0), bw = L / max(nb, 1.), bi = floor(u / bw), bx = u - (bi + .5) * bw, ax = abs(bx), fi = floor((v - .5) / fh), fy = (v - .5) - fi * fh;
      float r = h2(vec2(bi + floor(seed * 91.), fi + floor(seed * 57.))), rg = h2(vec2(bi * 3.1 + floor(seed * 31.), fi * 7.3 + 2.)), mid = floor(nb * .5);
      bool body = nb >= 1. && v > .5 && fi >= 0. && .5 + (fi + 1.) * fh < eH + .45;
      if (is0 || is1 || is4 || is5 || is8 || is9) {
        bool dbay = nb >= 1. && bi == mid && (front || (is0 && ws > .93)) && !(is5 && timber);
        if (shop && front && nb >= 1. && v < 3.25) {   // shopfront: display windows between piers, a glazed door, a fascia board
          if (v > 2.66 && v < 3.2) { vec3 fc = s3 < .25 ? S(vec3(.16, .27, .20)) : s3 < .5 ? S(vec3(.42, .13, .13)) : s3 < .7 ? S(vec3(.13, .18, .30)) : s3 < .85 ? S(vec3(.13, .13, .13)) : S(vec3(.85, .80, .66)); wall = fc * (.88 + .16 * nz2);
            float lx = abs(u / L - .5) * L, lw = min(L * .28, 2.2); if (lx < lw && v > 2.78 && v < 3.08) wall = mix(wall, s3 > .7 ? S(vec3(.9, .86, .7)) : S(vec3(.93, .91, .86)), min(lw - lx, min(v - 2.78, 3.08 - v)) < .03 ? .85 : .16); wall *= mix(.6, 1., smoothstep(0., .05, 3.2 - v)); }
          else if (v > .12 && v <= 2.66) { if (bi == mid && ax < .56) wall = fOpen(base, vec2(bx, v), .5, .14, 2.3, par, .18, 0., dark, .2, px, fGlass, fLit);
            else if (ax < bw * .5 - .16 && v > .55 && v < 2.5) wall = fOpen(base, vec2(bx, v), bw * .5 - .18, .6, 2.45, par, .22, 0., dark, -.01 - rg * .68, px, fGlass, fLit); else wall = mix(wall, stone, .35); } }
        else if (dbay && v < 2.5 && ax < .75) { float dw = is9 ? .72 : .5; vec3 dc = is8 ? dark * 1.2 : is1 ? S(vec3(.30, .33, .36)) : mix(wood, shutC, .45);
          if (ax < dw && v > .1 && v < 2.25) wall = fDoor(base, vec2(bx, v - .14), dw, 2.1, par, dc, dw * .667, 0.); else if ((is4 || is9) && ax < dw + .11 && v < 2.36) wall = stone * (.95 + .1 * nz2); else if (v < .14 && ax < dw + .2) wall = stone * .9; }
        else if (body && !timber) {
          float ww = .5, y0 = 1., y1 = 2.32, bars = 1.; vec3 frameC = white; bool shut = s2 > .3 && bw > 2.25, surr = false, win = r > .09;
          if (is1) { ww = 1.05; y0 = .9; y1 = 2.4; bars = 2.; shut = false; frameC = s1 < .5 ? white : dark; }
          else if (is4) { ww = .47; y0 = .95; y1 = 2.45; surr = true; shut = s2 > .2 && bw > 2.2; }
          else if (is5) { ww = .42; y0 = 1.05; y1 = 2.15; win = r > .3; shut = s2 > .5; }
          else if (is9) { ww = .55; y0 = .9; y1 = 2.6; surr = true; shut = false; bars = 3.; }
          else if (is8) { frameC = dark; bars = 0.; shut = false; win = r > .2; if (r > .6) { ww = min(1.15, bw * .5 - .3); y0 = .08; y1 = 2.45; bars = 2.; } else { ww = .55; y0 = .9; y1 = 2.3; } }
          bool logg = is1 && h1(bi * 7.7 + seed * 63.) > .45 && bw > 2.6;
          if (logg) { float lw = bw * .5 - .3; if (ax < lw && fy > .04 && fy < 2.5) { wall = fOpen(base, vec2(bx, fy), lw, .04, 2.5, par, .9, 2., frameC, rg, px, fGlass, fLit); if (fy < 1.02) { wall = mix(accent, white, s3 > .8 ? .1 : .55) * (.86 + .12 * nz2) * mix(1.15, 1., smoothstep(0., .05, 1.02 - fy)); fGlass = 0.; } } }
          else if (win && fy > y0 - .12 && fy < y1 + .12 && ax < ww + .45) {
            if (ax < ww && fy > y0 && fy < y1) wall = fOpen(base, vec2(bx, fy), ww, y0, y1, par, .16, bars, frameC, rg, px, fGlass, fLit);
            else if (shut && ax >= ww && ax < ww + .43 && fy > y0 && fy < y1) { float e = min(min(ww + .43 - ax, ax - ww), min(fy - y0, y1 - fy)); wall = shutC * mix(.86, .72 + .28 * step(.5, fract(fy * 11.)), 1. - smoothstep(.3, .9, py * 11.)) * mix(.5, 1., smoothstep(0., .025, e)); }
            else if (surr && ax < ww + .1) wall = stone * (.95 + .1 * nz2);
            else if (fy <= y0 && fy > y0 - .09 && ax < ww + .08) wall = S(vec3(.80, .78, .74)); }
          if (is1 && fy < .1) wall *= .9; }
        if (is5 && front && s2 > .25 && v < 3.3) { float bxx = u - L * .78, dhw = min(1.5, L * .19); if (abs(bxx) < dhw + .12 && dhw > .7) wall = abs(bxx) < dhw && v < 3.15 ? fDoor(base * .5, vec2(bxx, v - .06), dhw, 3.05, par, wood * .8, .2, 0.) : wood * .5; }   // barn door
        if ((gab0 || gab1) && !(gab0 && gab1) && L > 3.3 && v > eH + .4 && v < eH + 1.6) { float gx = gab0 ? u : u - L; if (abs(gx) < .4) wall = fOpen(base, vec2(gx, v), .34, eH + .55, eH + 1.4, par, .14, 1., white, .31, px, fGlass, fLit); }   // attic window under the ridge
      } else if (is2) {
        if (front && L > 2.9) { float gw = min(1.25, L * .5 - .3), gx = u - L * .5; if (abs(gx) < gw + .08 && v < 2.2) wall = abs(gx) < gw && v < 2.1 ? fDoor(base, vec2(gx, v - .04), gw, 2.06, par, s1 < .5 ? white * .9 : S(vec3(.45, .47, .5)), 9., .42) : base * .7; }
        else if (body && r > .55 && fy > 1.05 && fy < 2.05 && ax < .5) wall = fOpen(base, vec2(bx, fy), .42, 1.15, 1.95, par, .12, 1., white, rg, px, fGlass, fLit);
      } else if (is6) {
        float dh = min(4.2, eH - 1.3), bay = h1(bi * 5.3 + seed * 71.);
        if (v > eH - .34 && v < eH) wall = mix(base * .55, accent, s2 > .6 ? .7 : 0.);   // flashing along the top
        else if (front && nb >= 1. && bay > .4 && ax < 1.95 && v < dh + .12) wall = ax < 1.8 && v < dh ? fDoor(base, vec2(bx, v - .05), 1.8, dh - .05, par, S(vec3(.72, .73, .74)), 9., .5) : base * .6;   // sectional doors
        else if (!front && nb >= 1. && bay > .9 && ax < .55 && v < 2.25) wall = ax < .48 && v < 2.15 ? fDoor(base, vec2(bx, v - .05), .48, 2.1, par, S(vec3(.3, .33, .36)), 9., 0.) : base * .6;
        else if (eH > 4.6 && L > 7. && ws > .3 && u > 1. && u < L - 1. && v > eH - 2.05 && v < eH - .95) { float pw = 1.5, sx = (fract(u / pw) - .5) * pw; wall = fOpen(base, vec2(sx, v), pw * .5, eH - 2., eH - 1., par, .1, 0., dark, -.01 - h1(floor(u / pw) + seed * 9.) * .6, px, fGlass, fLit); }   // strip windows high up
      } else if (is7) {
        float top = min(4.5, eH - .25);
        if (front && L > 5. && u > .7 && u < L - .7 && v > .3 && v < 3.05) { float pw = (L - 1.4) / max(1., floor((L - 1.4) / 1.7)), sx = (fract((u - .7) / pw) - .5) * pw; wall = fOpen(base, vec2(sx, v), pw * .5, .32, 3.02, par, .12, 0., dark, -.01 - h1(floor((u - .7) / pw) + seed * 9.) * .65, px, fGlass, fLit); }   // glazed ground floor
        else if (front && L > 5. && v > 3.2 && v < top) { wall = accent * (.9 + .12 * nz2); float lx = abs(u - L * .5), lw = min(L * .25, 3.5); if (lx < lw && v > 3.38 && v < top - .18) wall = mix(wall, white, min(lw - lx, min(v - 3.38, top - .18 - v)) < .05 ? .9 : .12); }   // fascia with a sign panel
        else if (!front && body && r > .62 && ax < .95 && fy > 1.5 && fy < 2.5) wall = fOpen(base, vec2(bx, fy), .85, 1.6, 2.4, par, .12, 2., dark, rg, px, fGlass, fLit);
      }
    } diffuseColor.rgb = wall; }`,
  rough: 'roughnessFactor = mix(roughnessFactor, .06, fGlass);', metal: 'metalnessFactor = mix(metalnessFactor, .72, fGlass);',
  emissive: 'totalEmissiveRadiance += vec3(1., .66, .32) * fLit * step(.5, fGlass) * uNight * 3.2;' });
M.roof = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .86, side: THREE.DoubleSide }), 'roof', { vDecl: 'varying vec2 vT;', vert: 'vT = uv;', fDecl: 'varying vec2 vT;', color: `
  if (vT.y >= 0.) { float row = vT.y / .36, fr = fract(row), fw = fwidth(row), k = 1. - smoothstep(.25, .9, fw); float cx = vT.x / .24 + floor(row) * .5;
    float t = (.74 + .26 * smoothstep(0., .3, fr)) * (.86 + .28 * h2(vec2(floor(row), floor(cx)))) * (.9 + .1 * smoothstep(.0, .12, abs(fract(cx) - .5)));
    diffuseColor.rgb *= mix(.9, t, k); }
  float mo = texture2D(tNoise, vWp.xz / 9.).r, mo2 = texture2D(tNoise, vWp.xz / 1.9).g; diffuseColor.rgb *= .72 + .4 * mo + .18 * mo2; diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(.8, .92, .7), smoothstep(.55, .8, mo) * .5);` });

// ---- sky, sun, clouds ----------------------------------------------------------------------------------------------
const sky = new Sky(); sky.scale.setScalar(400000); scene.add(sky);
const envScene = new THREE.Scene(), envSky = new Sky(); envSky.scale.setScalar(400000); envScene.add(envSky);
for (const s of [sky, envSky]) { const u = s.material.uniforms; u.turbidity.value = 5.5; u.rayleigh.value = 1.5; u.mieCoefficient.value = .004; u.mieDirectionalG.value = .82; }
const pmrem = new THREE.PMREMGenerator(renderer); let envRT = null;
const sun = new THREE.DirectionalLight(0xffffff, 3); sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -.00025; sun.shadow.normalBias = .07;
{ const c = sun.shadow.camera; c.left = c.bottom = -150; c.right = c.top = 150; c.near = 10; c.far = 1500; c.updateProjectionMatrix(); } scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xe8ecf4, 0x8f8876, .5); scene.add(hemi);
const clouds = new THREE.Mesh(new THREE.PlaneGeometry(160000, 160000).rotateX(Math.PI / 2), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
  uniforms: { tNoise: U.tNoise, uTime: U.uTime, uLit: { value: new THREE.Color() }, uShade: { value: new THREE.Color() }, uSun: { value: new THREE.Vector3() }, uCover: { value: .54 } },
  vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
  fragmentShader: `uniform sampler2D tNoise; uniform float uTime, uCover; uniform vec3 uLit, uShade, uSun; varying vec3 vW;
    float fbm(vec2 p){ return texture2D(tNoise, p).r * .5 + texture2D(tNoise, p * 2.3 + .31).g * .25 + texture2D(tNoise, p * 5.9 + .7).b * .13 + texture2D(tNoise, p * 13.7).r * .08 + texture2D(tNoise, p * 31.).g * .04; }
    void main(){ vec2 p = vW.xz / 21000. + uTime * vec2(.0011, .0004); p += (texture2D(tNoise, p * .41).gb - .5) * .16; float d = fbm(p), dist = length(vW.xz - cameraPosition.xz);
      float a = smoothstep(uCover, uCover + .26, d), core = smoothstep(uCover + .12, uCover + .42, d), tow = clamp((fbm(p + uSun.xz * .02) - d) * 4. + .5, 0., 1.);
      vec3 c = mix(uLit, uShade, core * .75 + tow * .25); a *= smoothstep(60000., 16000., dist);
      gl_FragColor = vec4(c, a * .9); }` }));
clouds.position.y = 3200; clouds.renderOrder = -1; clouds.frustumCulled = false; scene.add(clouds);

// the Jura (north-west) and the Alps (south-east) as hazy silhouettes: they hide the bare horizon line
const ranges = []; { const mk = (R, base, f, col, snow) => { const N = 720, pos = [], colr = [], idx = [], c0 = new THREE.Color(col), cs = new THREE.Color('#e9eef5');
    for (let i = 0; i <= N; i++) { const a = i / N * 6.28318, h = f(a), x = Math.sin(a) * R, z = -Math.cos(a) * R; pos.push(x, base - 300, z, x, base + h, z); const sn = snow ? sstep(snow, snow + 700, h) : 0; colr.push(c0.r, c0.g, c0.b, lerp(c0.r, cs.r, sn), lerp(c0.g, cs.g, sn), lerp(c0.b, cs.b, sn)); if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k, k - 1, k + 1); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide, transparent: true, opacity: 1, depthWrite: false })); m.frustumCulled = false; m.renderOrder = -2; scene.add(m); ranges.push(m); return m; };
  const nz = (a, k, s) => { let v = 0, am = 1, fr = k; for (let o = 0; o < 5; o++) { v += am * Math.sin(a * fr + s * (o + 1) * 1.7 + Math.sin(a * fr * .37 + o)); am *= .5; fr *= 2.13; } return v; };
  const lobe = (a, c, w) => Math.exp(-Math.pow(((a - c + 9.42478) % 6.28318 - 3.14159) / w, 2));
  mk(88000, 380, a => 600 + lobe(a, 2.35, .95) * (2700 + 900 * Math.abs(nz(a, 31, 2.1)) + 500 * nz(a, 9, .4)) + lobe(a, 2.0, .16) * 1500 + 120 * nz(a, 60, 5), '#5f7896', 1900);   // Alps, south-east; Mont Blanc bump
  mk(52000, 380, a => 250 + lobe(a, 5.25, 1.15) * (1050 + 170 * nz(a, 7, 1.3) + 60 * nz(a, 40, 3)) + lobe(a, 2.3, 1.0) * (500 + 180 * nz(a, 17, 6)), '#4f6a78', 0);   // Jura ridge north-west, pre-Alps south-east
}
const headlamp = new THREE.SpotLight(0xfff0d2, 0, 80, .5, .8, 1.3); scene.add(headlamp, headlamp.target);
let sunDir = new THREE.Vector3(), tod = +(Q.get('t') || 17.4), envDirty = true, envAt = 0;
function setTime(h) { tod = h;
  const H = (h - 13.5) * 15 * Math.PI / 180, ph = 46.6 * Math.PI / 180, de = 14 * Math.PI / 180;
  const el = Math.asin(Math.sin(ph) * Math.sin(de) + Math.cos(ph) * Math.cos(de) * Math.cos(H)), az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(ph) - Math.tan(de) * Math.cos(ph)) + Math.PI;
  sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)); const eld = el * 180 / Math.PI;
  const day = sstep(-3, 9, eld), high = sstep(3, 40, eld), night = 1 - sstep(-6, 5, eld);
  sky.material.uniforms.sunPosition.value.copy(sunDir); envSky.material.uniforms.sunPosition.value.copy(sunDir);
  sun.color.copy(new THREE.Color('#ff7a2e').lerp(new THREE.Color('#fff1dc'), high)); sun.intensity = 3.9 * day * (.5 + .5 * high);
  if (day < .02) { sun.color.set('#8fa6ff'); sun.intensity = .32; sunDir.set(.35, .8, .3).normalize(); }   // moonlight
  sun.castShadow = true; hemi.intensity = lerp(.3, 1.0, day); hemi.color.set(day < .5 ? '#7f8fc0' : '#e8ecf4');
  scene.environmentIntensity = lerp(.6, .8, day);
  scene.fog.color.copy(new THREE.Color('#0c1222').lerp(new THREE.Color('#f0b58a').lerp(new THREE.Color('#bfd3e6'), high), day)); scene.fog.density = lerp(.00011, .000075, high);
  renderer.toneMappingExposure = lerp(1.25, lerp(.72, .5, high), day);
  headlamp.intensity = 170 * (1 - sstep(.25, .8, day));
  const cu = clouds.material.uniforms; cu.uLit.value.copy(new THREE.Color('#ffd2a6').lerp(new THREE.Color('#ffffff'), high)).multiplyScalar(lerp(.05, 2.1, day)); cu.uShade.value.copy(new THREE.Color('#8f8a9c').lerp(new THREE.Color('#b4c0d0'), high)).multiplyScalar(lerp(.05, 1.3, day)); cu.uSun.value.copy(sunDir);
  U.uNight.value = night; envDirty = true;
  const hh = Math.floor(h), mm = Math.round((h - hh) * 60); $('clock').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
const hCam = new THREE.PerspectiveCamera(6, 1, 1, 1e6), hRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.FloatType }), hBuf = new Float32Array(64), fogDay = new THREE.Color();
function refreshEnv() { const rt = pmrem.fromScene(envScene, 0, 1, 1000); if (envRT) envRT.dispose(); envRT = rt; scene.environment = rt.texture; envDirty = false;
  // fog takes the colour the sky really has at the horizon, so far hills melt into it
  let r = 0, g = 0, b = 0; const tm = renderer.toneMapping; renderer.toneMapping = THREE.NoToneMapping;
  for (let k = 0; k < 8; k++) { const a = k / 8 * 6.2832; hCam.lookAt(Math.cos(a), .11, Math.sin(a)); renderer.setRenderTarget(hRT); renderer.render(envScene, hCam); renderer.readRenderTargetPixels(hRT, 0, 0, 4, 4, hBuf); for (let i = 0; i < 64; i += 4) { r += hBuf[i]; g += hBuf[i + 1]; b += hBuf[i + 2]; } }
  renderer.setRenderTarget(null); renderer.toneMapping = tm; if (isFinite(r) && r + g + b > 0) scene.fog.color.setRGB(r / 128 * .8, g / 128 * .84, b / 128 * .9);
  ranges.forEach((m, i) => { m.material.color.copy(scene.fog.color).multiplyScalar(i ? .78 : .95); m.material.opacity = 1; }); }
const fogNight = new THREE.Color('#0c1222');

// ---- world ---------------------------------------------------------------------------------------------------------
await say('Downloading the road graph (OpenStreetMap + swisstopo heights)…');
// what assets.js / signs3d.js add to the scene for one tile is found by comparing the scene before and after the call, so it can be removed with the tile
const grab = fn => { const before = new Set(scene.children); try { fn(); } catch (e) { console.error(e); } return scene.children.filter(o => !before.has(o)); };
const dropObjs = L => { for (const o of L || []) { scene.remove(o); o.traverse(n => { if (n.geometry) n.geometry.dispose(); for (const m of [].concat(n.material || [])) { for (const v of Object.values(m)) if (v && v.isTexture) v.dispose(); m.dispose(); } if (n.isInstancedMesh) n.dispose(); }); } };
const signB = new Map();   // "a,b" -> the signs and road markings of the current analysis that stand in that tile
// street furniture, parked cars, verges: assets.makeProps is given one tile at a time — B and W narrowed to that tile (its roads, its buildings with outlines, its land-use polygons, its rectangle)
let propsOn = false; const tileProps = t => { const a = t.aux, P = a.blds.map(b => ({ P: b.P, ghost: b.ghost, cx: b.P.reduce((s, p) => s + p[0], 0) / b.P.length, cz: b.P.reduce((s, p) => s + p[1], 0) / b.P.length }));
  const Bt = { ...B, roadList: a.ri.map(world.roadOf).filter(r => !r.skip), blds: P, rect: [t.x0, t.z0, world.TILE, world.TILE], tile: t }, Wt = { ...W, areas: a.areas, buildings: [], route: W.route };
  t.propObjs = grab(() => ASSETS.makeProps(ctx, Bt, Wt)); };
const tileSigns = t => { dropObjs(t.signObjs); const b = signB.get(t.a + ',' + t.b); t.signObjs = b && !Q.has('signtest') ? grab(() => SIGNS.makeSigns(ctx, b.signs, b.marks)) : []; };
const world = await makeWorld({ scene, renderer, M, U, terrainMaterial, radius: +(Q.get('tr') || 900), useWorker: Q.get('worker') !== '0',
  onLoad: t => { t.treeObjs = t.trees.length ? grab(() => ASSETS.makeTrees(ctx, t.trees)) : []; tileSigns(t); if (propsOn) tileProps(t); }, onUnload: t => { dropObjs(t.treeObjs); dropObjs(t.signObjs); dropObjs(t.propObjs); } });
const G = world.G, hAt = world.hAt;
// B: what the builder used to return for the single baked area; the same questions, now answered for whatever tiles are loaded
const B = { world, hAt: world.hAt, hRoad: world.hRoad, surface: world.surface, inNear: world.inNear, blds: world.blds, get roadList() { return world.roadList; }, get rect() { return world.rect; },
  get stats() { let tris = 0, roads = 0, buildings = 0, trees = 0; for (const t of world.tiles.values()) if (t.stats) { tris += t.stats.tris; roads += t.stats.roads; buildings += t.stats.buildings; trees += t.stats.trees; } return { tiles: world.shown, roads, buildings, trees, tris, loaded: world.stats.loaded, disposed: world.stats.disposed }; } };
// W: the area-wide data (road graph, traffic nodes, POIs, car parks, towns) + the route being driven; buildings, trees and hedges live in the tiles
const W = { ...G, route: G.route, crossings: G.nodes.filter(n => n.t.highway === 'crossing').map(n => n.p), buildings: [], trees: [], hedges: [], walls: [], lamps: [] };
{ const g = new THREE.Mesh(new THREE.CircleGeometry(120000, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x6f7f55 })); g.position.y = 380; scene.add(g); }   // haze floor out to the horizon
const ctx = { scene, camera, U, patch, hAt, hRoad: world.hRoad };

// ---- the route: its path, the traffic analysis along it, its signs ------------------------------------------------------
const makePath = P => { const Qp = [P[0]];   // rounded corners, 1 m samples
  for (let i = 1; i < P.length - 1; i++) { const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]); if (la < .01 || lc < .01) continue; const r = Math.min(9, la * .48, lc * .48), p0 = [b[0] + (a[0] - b[0]) * r / la, b[1] + (a[1] - b[1]) * r / la], p2 = [b[0] + (c[0] - b[0]) * r / lc, b[1] + (c[1] - b[1]) * r / lc];
    for (let k = 0; k <= 8; k++) { const t = k / 8, u = 1 - t; Qp.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]); } }
  Qp.push(P[P.length - 1]); const R = []; let acc = 0, a = Qp[0]; R.push(a);
  for (let i = 1; i < Qp.length; i++) { const b = Qp[i]; let l = Math.hypot(b[0] - a[0], b[1] - a[1]); while (acc + l >= 1) { const t = (1 - acc) / l; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; R.push(a); l = Math.hypot(b[0] - a[0], b[1] - a[1]); acc = 0; } acc += l; a = b; }
  return R; };
// baked road height under every route vertex (tools/next-bake-tiles.mjs) -> height at every metre of the path (gradients are known before any tile is loaded)
const RH = await fetch(new URL('routes-h.json', import.meta.url)).then(r => r.json()).catch(() => ({})); for (const k in RH) { RH[k].arr = RH[k].h.map(v => v / 100); if (RH[k].hs) RH[k].arrS = RH[k].hs.map(v => v / 100); }
// heights for a route line: the baked per-vertex list of the original line (n) or of the line moved onto the real road centre (ns: core.js shiftRoute adds vertices)
const rhArr = (rh, n) => !rh ? null : rh.arrS && rh.ns === n ? rh.arrS : rh.n === n ? rh.arr : null;
const pathHeights = (line, hv, path) => { const o = new Float32Array(path.length); let i = 0;
  for (let s = 0; s < path.length; s++) { const p = path[s]; let bi = i, bt = 0, bd = 1e18; for (let k = i; k < Math.min(line.length - 1, i + 4); k++) { const a = line[k], b = line[k + 1], dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz || 1, t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l2, 0, 1), d = (a[0] + dx * t - p[0]) ** 2 + (a[1] + dz * t - p[1]) ** 2; if (d < bd - 1e-9) { bd = d; bi = k; bt = t; } }
    i = bi; o[s] = lerp(hv[bi], hv[Math.min(hv.length - 1, bi + 1)], bt); } return o; };
let path = [], LEN = 0, AW = null, AUI = null, routeMs = 0;
function useRoute(route) { const t0 = performance.now(); path = makePath(route.line); LEN = path.length - 12; const rh = RH[route.id]; const ha = rhArr(rh, route.line.length); route.h = ha ? pathHeights(route.line, ha, path) : null;
  W.route = route; AW = analyse(W, B, path); signB.clear();
  const bucket = (o, k) => { const key = Math.floor(o.x / world.TILE) + ',' + Math.floor(o.z / world.TILE); if (!signB.has(key)) signB.set(key, { signs: [], marks: [] }); signB.get(key)[k].push(o); };
  for (const s of AW.signs) bucket(s, 'signs'); for (const m of AW.markings) bucket(m, 'marks');
  for (const t of world.tiles.values()) if (t.group) tileSigns(t);
  if (AUI) AUI.setData(AW, path); routeMs = Math.round(performance.now() - t0); console.info(`route ${route.id}: ${path.length} m, ${AW.features.length} traffic facts, ${AW.signs.length} signs, analysed in ${Math.round(performance.now() - t0)} ms`); }
function at(s, lane = 1.45) { s = clamp(s, 0, path.length - 1.001); const i = s | 0, f = s - i, a = path[i], b = path[i + 1], p0 = path[Math.max(0, i - 3)], p1 = path[Math.min(path.length - 1, i + 4)];
  let tx = p1[0] - p0[0], tz = p1[1] - p0[1]; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l; const x = lerp(a[0], b[0], f) - tz * lane, z = lerp(a[1], b[1], f) + tx * lane; return { x, z, y: B.hRoad(x, z, onDeck(x, z)), tx, tz }; }
// is the route itself on a bridge here (then heights asked near it mean the deck, not the road underneath)?
const onDeck = (x, z) => { const t = world.tileAt(x, z); if (!t || !t.hasDeck || !AW) return false; const pr = AW.project(x, z, 9), rd = pr && AW.roadAt(pr.s); return !!(rd && rd.struct === 1); };
await say('Reading the traffic situation along the route…');
useRoute(G.route);
await say('Building the first tiles (terrain, roads, houses, trees)…');
{ const p0 = at(FULL ? 0 : +(Q.get('d') || 20)); await world.ready(p0.x, p0.z, p0.tx, p0.tz, SHOT || Q.has('all')); }

const car = ASSETS.makeCar(ctx); propsOn = true; for (const t of world.tiles.values()) if (t.group) tileProps(t);
// ?signtest: every sign type in turn on the right-hand kerb every 22 m, and the three markings every 70 m (a harness for signs3d.js; first kilometre only)
if (Q.has('signtest')) { const L = [], Mk = [], E = Math.min(LEN, 900); let k = 0; for (let d = 30; d < E - 20; d += 22) { const c = at(d, 0), ty = SIGNS.SIGN_TYPES[k++ % SIGNS.SIGN_TYPES.length], pair = k % 7 === 0 ? [ty, SIGNS.SIGN_TYPES[k % SIGNS.SIGN_TYPES.length]] : [ty];
    L.push({ types: pair, x: c.x - c.tz * 4.1, z: c.z + c.tx * 4.1, dir: [c.tx, c.tz], text: pair.map(t => /speed/.test(t) ? '60' : /town/.test(t) ? 'Cossonay' : ''), src: 'test' }); }
  for (let d = 60, i = 0; d < E - 20; d += 70, i++) { const c = at(d, 1.6); Mk.push({ type: ['stopline', 'teeth', 'stoptext'][i % 3], x: c.x, z: c.z, dir: [c.tx, c.tz], w: 3.2 }); }
  SIGNS.makeSigns(ctx, L, Mk); }

const API = { THREE, scene, camera, renderer, U, patch, B, W, world, get AW() { return AW; }, sun, hemi, setTime, get time() { return tod; }, get sunDir() { return sunDir; }, hooks: { beforeRender: [], afterRender: [] }, passes: [], get composer() { return composer; }, get quality() { return quality; } };
// ---- post-processing -----------------------------------------------------------------------------------------------
const aoCam = new THREE.PerspectiveCamera();   // same view, but only the first 450 m: ambient occlusion needs depth precision, not range
let composer, gtao, bloom, grade, fx = Q.get('fx') !== '0', quality = +(Q.get('q') ?? 3);
function buildComposer() { const w = innerWidth, h = innerHeight, dpr = Math.min(devicePixelRatio || 1, 1.5), pr = [.7, 1, Math.min(dpr, 1.25), dpr][quality] ; renderer.setPixelRatio(pr); renderer.setSize(w, h);
  const rt = new THREE.WebGLRenderTarget(w * pr, h * pr, { type: THREE.HalfFloatType, samples: quality >= 1 ? 4 : 0 });
  composer = new EffectComposer(renderer, rt); composer.setPixelRatio(pr); composer.setSize(w, h); composer.addPass(new RenderPass(scene, camera));
  gtao = new GTAOPass(scene, aoCam, w * pr, h * pr); gtao.updateGtaoMaterial({ radius: 2.2, distanceExponent: 1.4, thickness: 1.6, scale: 1.5, samples: 16, distanceFallOff: 1 }); gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 8, rings: 2, samples: 12 }); gtao.blendIntensity = .9; gtao.enabled = quality >= 3; composer.addPass(gtao);
  bloom = new UnrealBloomPass(new THREE.Vector2(w, h), .22, .6, 3.2); bloom.enabled = quality >= 2; composer.addPass(bloom);
  for (const mk of API.passes) try { composer.addPass(mk(w * pr, h * pr)); } catch (e) { console.error(e); }
  composer.addPass(new OutputPass());
  grade = new ShaderPass({ uniforms: { tDiffuse: { value: null }, uT: U.uTime }, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uT; varying vec2 vUv; void main(){ vec3 c = texture2D(tDiffuse, vUv).rgb; float l = dot(c, vec3(.2126, .7152, .0722));
      c = mix(vec3(l), c, 1.12); c = c * c * (3. - 2. * c) * .35 + c * .65; c *= vec3(1.02, 1.0, .97); vec2 d = vUv - .5; c *= 1. - dot(d, d) * .55;
      c += (fract(sin(dot(vUv * 913. + uT, vec2(12.9898, 78.233))) * 43758.5453) - .5) * .012; gl_FragColor = vec4(c, 1.); }` });
  composer.addPass(grade);
  sun.shadow.mapSize.setScalar(quality >= 2 ? 4096 : 2048); if (sun.shadow.map) { sun.shadow.map.dispose(); sun.shadow.map = null; }
  camera.aspect = w / h; camera.updateProjectionMatrix(); $('ql').textContent = ['Low', 'Medium', 'High', 'Ultra'][quality]; }
buildComposer(); addEventListener('resize', buildComposer);

// ---- driving, cameras, UI ------------------------------------------------------------------------------------------
let s = +(Q.get('d') || 20), speed = Q.has('v') ? +Q.get('v') / 3.6 : 40 / 3.6, paused = Q.has('v') && +Q.get('v') === 0, cam = Q.get('cam') || 'drive', orbit = +(Q.get('o') || 0);
const camPos = new THREE.Vector3(), camTgt = new THREE.Vector3(), tmp = new THREE.Vector3(); let snap = true;
const setCam = c => { cam = c; snap = true; document.querySelectorAll('[data-cam]').forEach(b => b.classList.toggle('on', b.dataset.cam === c)); };
document.querySelectorAll('[data-cam]').forEach(b => b.onclick = () => setCam(b.dataset.cam));
$('time').value = tod; $('time').oninput = e => setTime(+e.target.value);
$('fx').onclick = () => { fx = !fx; $('fx').classList.toggle('on', fx); }; $('fx').classList.toggle('on', fx);
$('ql').onclick = () => { quality = (quality + 3) % 4; auto = false; buildComposer(); };
if (!FULL) addEventListener('keydown', e => { if (e.key === 'ArrowUp') speed = Math.min(speed + 10 / 3.6, 120 / 3.6); else if (e.key === 'ArrowDown') speed = Math.max(speed - 10 / 3.6, 0); else if (e.key === ' ') { paused = !paused; e.preventDefault(); }
  else if (e.key === '1') setCam('drive'); else if (e.key === '2') setCam('chase'); else if (e.key === '3') setCam('aerial'); else if (e.key === 'f') $('fx').click(); else if (e.key === 'h') document.body.classList.toggle('noui');
  else if (e.key === 't') { const T = [8, 11, 14, 17.4, 19.3, 20.4]; setTime(T[(T.findIndex(x => Math.abs(x - tod) < .3) + 1) % T.length]); $('time').value = tod; } });
if (Q.get('ui') === '0') document.body.classList.add('noui');
setTime(tod); setCam(cam); refreshEnv();

let onSimRoute = () => {};
const t0 = performance.now(); let last = t0, frames = 0, fpsT = last, slow = 0, auto = !SHOT && !Q.has('q'), n = 0;
let SHIM = null, sAw = 0, simRoute = null; const trav = { x: 0, z: 0, dx: 0, dz: 0, set: false };
function frame(now) { const dt = Math.max(0, Math.min(.05, (now - last) / 1000)); last = now; U.uTime.value = now / 1000;
  if (FULL) return frameFull(now, dt);
  if (!paused) { s += speed * dt; if (s > LEN) s = 20; } orbit += dt * .06;
  const p = at(s), yaw = Math.atan2(-p.tx, -p.tz), ahead = at(s + 4), pitch = Math.atan2(ahead.y - p.y, 4); world.update(p.x, p.z, p.tx, p.tz);
  car.position.set(p.x, p.y + .07, p.z); car.rotation.set(0, 0, 0); car.rotateY(yaw); car.rotateX(pitch);
  headlamp.position.set(p.x + p.tx * 1.6, p.y + .75, p.z + p.tz * 1.6); headlamp.target.position.set(p.x + p.tx * 40, p.y + .1, p.z + p.tz * 40);
  const drive = cam === 'drive'; car.visible = !drive; if (car.userData.cockpit) car.userData.cockpit.visible = drive;
  ASSETS.update(ctx, dt, now / 1000, { cam, speed: paused ? 0 : speed, s, night: U.uNight.value });
  if (drive) { const la = at(s + 15); camPos.set(p.x + p.tz * .36 + p.tx * .15, p.y + 1.24, p.z - p.tx * .36 + p.tz * .15); camTgt.set(la.x + la.tz * .36, la.y + 1.02, la.z - la.tx * .36); }
  else if (cam === 'chase') { const b = at(s - 8.5); camPos.set(b.x, Math.max(b.y, p.y) + 3.1, b.z); const f = at(s + 7); camTgt.set(f.x, f.y + .9, f.z); }
  else { const R = 210; camPos.set(p.x + Math.cos(orbit) * R, p.y + 115, p.z + Math.sin(orbit) * R); camTgt.set(p.x, p.y + 4, p.z); }
  if (snap || drive) { camera.position.copy(camPos); snap = false; } else camera.position.lerp(camPos, 1 - Math.exp(-dt * 3.5));
  camera.lookAt(camTgt); camera.fov = cam === 'aerial' ? 42 : drive ? 62 : 55; camera.updateProjectionMatrix();
  // the shadow box travels with the view
  const R = cam === 'aerial' ? 330 : 150, sc = sun.shadow.camera; if (sc.right !== R) { sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.updateProjectionMatrix(); }
  camera.getWorldDirection(tmp); tmp.y = 0; tmp.normalize(); const fwd = cam === 'aerial' ? 0 : R * .62, g = R / 64;
  const tx = cam === 'aerial' ? p.x : camera.position.x + tmp.x * fwd, tz = cam === 'aerial' ? p.z : camera.position.z + tmp.z * fwd;
  sun.target.position.set(Math.round(tx / g) * g, p.y, Math.round(tz / g) * g); sun.position.copy(sun.target.position).addScaledVector(sunDir, 700);
  clouds.position.x = camera.position.x; clouds.position.z = camera.position.z;
  AUI.update(s, cam, car.position);
  finish(now, dt); }
// FULL: the old core moves the car and asks for the camera; this only follows with light, shadows, awareness
function frameFull(now, dt) {
  { const r = window.SIM && SIM.route;   // the old core keeps its own heights per route vertex: give it ours (what is drawn), and no bridge spans (the deck is in hGround)
    if (r && r._cum && r !== simRoute) onSimRoute(r);
    const rh = r && RH[r.id], ha = r ? rhArr(rh, r.line.length) : null; if (ha && r._h && r._h !== ha) { r._h = ha; r._bridge = []; } }
  if (SHIM) SHIM.before(); camera.updateMatrixWorld();
  { const cp = camera.position, dx = cp.x - trav.x, dz = cp.z - trav.z, l = Math.hypot(dx, dz);   // tiles follow the direction of travel, not where the driver looks
    if (!trav.set || l > 60) { trav.x = cp.x; trav.z = cp.z; trav.set = true; if (l > 60) { trav.dx = trav.dz = 0; } } else if (l > 4) { trav.dx = lerp(trav.dx, dx / l, .5); trav.dz = lerp(trav.dz, dz / l, .5); trav.x = cp.x; trav.z = cp.z; }
    world.update(cp.x, cp.z, trav.dx, trav.dz); if (SHIM && SHIM.viewer) SHIM.viewer.scene.globe.tilesLoaded = world.settled; } for (const fn of API.hooks.beforeRender) try { fn(dt); } catch (e) { console.error(e); }
  camera.getWorldDirection(tmp); const fx0 = tmp.x, fz0 = tmp.z; tmp.y = 0; tmp.normalize(); const cp = camera.position, R = 150, sc = sun.shadow.camera, g = R / 64;
  if (sc.right !== R) { sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.updateProjectionMatrix(); }
  sun.target.position.set(Math.round((cp.x + tmp.x * R * .62) / g) * g, cp.y - 1.2, Math.round((cp.z + tmp.z * R * .62) / g) * g); sun.position.copy(sun.target.position).addScaledVector(sunDir, 700);
  headlamp.position.set(cp.x + tmp.x * 1.4, cp.y - .5, cp.z + tmp.z * 1.4); headlamp.target.position.set(cp.x + tmp.x * 40, cp.y - 1.1, cp.z + tmp.z * 40);
  clouds.position.x = cp.x; clouds.position.z = cp.z; car.visible = false; if (car.userData.cockpit) car.userData.cockpit.visible = false;   // FULL: the old page's own bonnet overlay is the cockpit
  const pr = AW.projectAt(cp.x, cp.z, 40, window.SIM && SIM.route === simRoute ? SIM.d : sAw); if (pr) sAw = pr.s; AUI.update(sAw, 'drive', cp);   // the passage the car is on (routes overlap themselves)
  ASSETS.update(ctx, dt, now / 1000, { cam: 'drive', speed: window.SIM ? SIM.v : 0, s: sAw, night: U.uNight.value });
  finish(now, dt); for (const fn of API.hooks.afterRender) try { fn(dt); } catch (e) { console.error(e); } if (SHIM) SHIM.after(); }
function finish(now, dt) {
  if (envDirty && now - envAt > 120) { refreshEnv(); envAt = now; }
  camera.updateMatrixWorld(); aoCam.copy(camera, false); aoCam.near = .4; aoCam.far = 450; aoCam.updateProjectionMatrix(); aoCam.matrixWorld.copy(camera.matrixWorld); aoCam.matrixWorldInverse.copy(camera.matrixWorldInverse);
  const tris = renderer.info.render.triangles, calls = renderer.info.render.calls; renderer.info.reset();
  if (fx) composer.render(dt); else { renderer.setRenderTarget(null); renderer.render(scene, camera); }
  frames++; n++; if (now - fpsT > 500) { const fps = frames * 1000 / (now - fpsT); $('fps').textContent = fps.toFixed(0) + ' fps'; $('kmh').textContent = paused ? 'paused' : Math.round(speed * 3.6) + ' km/h';
    $('stat').textContent = `${(tris / 1e6).toFixed(2)} M triangles · ${calls} draw calls per frame`;
    if (auto && now - t0 > 5000) { slow = fps < 40 ? slow + 1 : 0; if (slow >= 4 && quality > 0) { quality--; slow = 0; buildComposer(); } } frames = 0; fpsT = now; }
  if (n === (SHOT ? 3 : 6)) { $('load').classList.add('gone'); window.READY = true; if (SHOT) return; }
  requestAnimationFrame(frame); }
AUI = makeAwareUI({ AW, B, path, scene, camera, key: FULL ? 'F2' : 'a', jump: d => { if (FULL && window.SIM) { const r = SIM.route, p = path[Math.max(0, Math.min(path.length - 1, Math.round(d)))], ll = SHIM.toLonLat(p[0], p[1]); SIM._selectRoute(SIM.state.ri, SIM.projectToRoute(ll[0], ll[1], d, r)[0]); } else { s = d; snap = true; } } });
window.SIMN = { THREE, scene, camera, get AW() { return AW; }, B, W, world, API, onDeck, ground: (x, z) => world.surface(x, z, onDeck(x, z)), get frames() { return n; }, get routeMs() { return routeMs; }, get path() { return path; }, get shim() { return SHIM; }, setTime, setCam, jump: d => { s = d; snap = true; }, get s() { return s; }, renderer };
requestAnimationFrame(frame);

// ---- FULL: hand the world to the existing drive code -----------------------------------------------------------------
if (FULL) {
  // the ground under a point, for the old core: the road / pavement / terrain of the loaded tile (the deck when the route is on a bridge there)
  SHIM = makeCesium({ scene, camera, renderer, origin: W.origin, hGround: (x, z) => { const t = world.tileAt(x, z); if (t) return t.fn.surface(x, z, onDeck(x, z));
    const pr = AW && W.route.h && AW.project(x, z, 12); return pr ? W.route.h[pr.s] : world.coarse(x, z); } });   // no tile yet: on the route its baked road height, elsewhere the coarse ground that is drawn
  window.Cesium = SHIM.C;
  // extensions: optional files that teach the shim more of the old engine (each exports install(api)); a missing file is simply skipped
  //   api.mods: the old modules to load, in order (an extension may add e.g. 'lights' once it can draw them)
  //   api.hooks.beforeRender / afterRender: fn(dt) every frame; api.passes: fn(w, h) -> post-processing pass, inserted before tone mapping
  const MODS = Q.get('mods') ? Q.get('mods').split(',') : (window.FULL_MODS || 'core,weather,settings,perf,humans,traffic,scenarios,rbtraffic,prtraffic,signals,life,bikes,audio,examiner,ui,freedrive,parking'.split(',')).filter(m => !Q.getAll('no').includes(m));   // FULL_MODS: the old page's own module list (tools/next-page.py)
  Object.assign(API, { shim: SHIM, C: SHIM.C, mods: MODS });
  for (const f of (Q.get('ext') || 'shim-geometry,shim-weather,shim-mirrors,photo-roads').split(',').filter(Boolean)) { try { const m = await import('./' + f + '.js'); await m.install(API); console.info('extension loaded:', f); } catch (e) { if (!/fetch|import|module/i.test(String(e && e.message))) console.error('extension ' + f, e); } }
  if (API.passes.length) buildComposer();
  const PRJ = await fetch(new URL('../pr-junctions.json', import.meta.url)).then(r => r.json()).catch(() => ({ routes: {} }));
  // the learner picked a route: its line, manoeuvres, limits, notes and junction inventory in local metres, then the analysis and the signs again
  onSimRoute = r => { simRoute = r; const toL = q => { const v = SHIM.toLocal(q[0], q[1]); return [v[0], v[1]]; }, atD = d => toL(SIM.pointAt(Math.max(0, Math.min(r._len, d)), r));
    try { useRoute({ id: r.id, name: r.name, line: r.line.map(toL), speed: (r.speed || []).map(x => ({ ...x, p: atD(x.d) })), labels: (r.labels || []).map(x => ({ ...x, p: atD(x.d) })), steps: (r.steps || []).map(x => ({ ...x, p: x.loc ? toL(x.loc) : null })),
      // the reviewed junction inventory, one record per route PASS, in the machine-readable form of aware.js (handover: status, the learner's own sign, per arm its
      // compass bearing and why it gives way: stop / giveway / pavement / access / …). The analysis takes it as the authority and draws the signs it names
      junctions: ((PRJ.routes || {})[r.id] || []).map(x => ({ ...handover(x), p: toL([x.lon, x.lat]) })) }); } catch (e) { console.error('route analysis failed', e); } };
  for (const m of MODS) await new Promise((res, rej) => { const el = document.createElement('script'); el.src = m + '.js'; el.onload = res; el.onerror = () => { console.error('could not load ' + m + '.js'); res(); }; document.head.appendChild(el); });
  // keep-right judging: the old core shifts the judged centre line to where swisstopo has the road (centre-fix.json, made for the aerial photo).
  // Here the road is DRAWN on the route line itself, so the judged centre must be the drawn one — otherwise a car visibly in its lane is told off.
  // The judged centre is the centre line of the road that is DRAWN under the route there (the route line can run up to a few metres beside it, e.g.
  // along one edge of a carriageway), and on a one-way carriageway or a roundabout there is no centre line to keep right of at all (-99 = never "left").
  if (window.SIM) { let cfAW = null, cf = new Map(); window.SIM.centreFix = d => { try { if (cfAW !== AW) { cfAW = AW; cf = new Map(); } if (!AW || !path.length) return 0;
      const s = Math.max(1, Math.min(path.length - 2, Math.round(d))); let v = cf.get(s); if (v !== undefined) return v;
      const r = AW.roadAt(s); if (!r || !r.s) v = 0; else if (r.oneway || r.rb) v = -99; else { const p = path[s], a = path[s - 1], b = path[s + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l;
        let q = null, bd = 1e9; for (const c of r.s) { const dd = (c.x - p[0]) ** 2 + (c.z - p[1]) ** 2; if (dd < bd) { bd = dd; q = c; } } v = q && bd < 64 ? (q.x - p[0]) * -tz + (q.z - p[1]) * tx : 0; }
      cf.set(s, v); return v; } catch (e) { return 0; } }; }
  try { await window.SIM.start(); } catch (e) { console.error('SIM.start failed', e); }
  window.FULLREADY = true;
}
