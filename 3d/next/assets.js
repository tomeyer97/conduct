// Everything that is an "asset" lives here: trees, the car, street furniture. main.js only calls the four exports.
//   ctx = { scene, camera, U, patch, hAt }   U: shared uniforms (tNoise, uTime, uNight), patch(material, cacheName, hooks): see main.js
//   hAt(x, z): ground height in metres. World: x = east, z = south, y = up, 1 unit = 1 m.
// Nothing is loaded: geometry is generated here, the only texture (a leaf / spruce-bough atlas) is drawn on a canvas and added to U as tLeaf.
// One trick is used throughout for things that must not show up in the ambient-occlusion pass (which re-renders the scene with its
// own material): leaf cards, lamp halos and light pools are quads whose four corners sit on one point and are only opened by this
// file's vertex shaders, so any other material rasterises nothing for them.
// Level of detail is switched in update(): trees (4 levels, 80 m cells inside 240 m blocks), parked cars (3), verge grass (near only).
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

// ---------------------------------------------------------------------------------------------------------------------
// small geometry builder: indexed triangles with position / normal / colour / uv / aCard
class Geo {
  constructor() { this.p = []; this.n = []; this.c = []; this.u = []; this.a = []; this.i = []; this.count = 0; }
  v(px, py, pz, nx, ny, nz, r, g, b, u = 0, v = 0, a0 = 0, a1 = 0, a2 = 0, a3 = 0) { this.p.push(px, py, pz); this.n.push(nx, ny, nz); this.c.push(r, g, b); this.u.push(u, v); this.a.push(a0, a1, a2, a3); return this.count++; }
  tri(a, b, c) { this.i.push(a, b, c); }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  get tris() { return this.i.length / 3; }
  build(pad = 0) { const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2)); g.setAttribute('aCard', new THREE.Float32BufferAttribute(this.a, 4)); g.setIndex(this.i);
    g.computeBoundingSphere(); g.boundingSphere.radius += pad; g.computeBoundingBox(); g.boundingBox.expandByScalar(pad); return g; }
}
const rng = seed => { let s = (seed * 2654435761 >>> 0) % 2147483647 || 1; return () => (s = s * 16807 % 2147483647) / 2147483647; };
const nrm3 = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };

// tube along a list of points with per-point radius; smooth normals; uv.x carries `kind` for the tree shader
function tube(G, P, R, sides, col, kind) { const rings = [];
  for (let i = 0; i < P.length; i++) { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], t = nrm3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    let u = Math.abs(t[1]) > .95 ? [1, 0, 0] : [0, 1, 0]; const w = nrm3(t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]); u = [w[1] * t[2] - w[2] * t[1], w[2] * t[0] - w[0] * t[2], w[0] * t[1] - w[1] * t[0]];
    const ring = []; for (let k = 0; k < sides; k++) { const an = k / sides * 6.2832, c = Math.cos(an), s = Math.sin(an), nx = w[0] * c + u[0] * s, ny = w[1] * c + u[1] * s, nz = w[2] * c + u[2] * s, sh = col[3] ? col[3](P[i], k) : 1;
      ring.push(G.v(P[i][0] + nx * R[i], P[i][1] + ny * R[i], P[i][2] + nz * R[i], nx, ny, nz, col[0] * sh, col[1] * sh, col[2] * sh, kind, 0)); } rings.push(ring); }
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < sides; k++) { const k1 = (k + 1) % sides; G.quad(rings[i][k], rings[i + 1][k], rings[i + 1][k1], rings[i][k1]); } }

// ---- trees ----------------------------------------------------------------------------------------------------------
// Each tree = bark tube(s) + a lumpy solid "core" hull + camera-facing leaf cards that only exist in the colour and shadow passes
// (all four corners of a card sit on the card centre until the vertex shader spreads them, so the ambient-occlusion normal
// pass, which uses its own material, rasterises nothing for them and only sees trunk + core).
function leafAtlas() { const N = 256, cv = document.createElement('canvas'); cv.width = cv.height = N * 2; const c = cv.getContext('2d'), R = rng(11);
  const leaf = (x, y, L, w, a, l, warm) => { c.save(); c.translate(x, y); c.rotate(a);
    c.fillStyle = `rgb(${l * 118 | 0},${l * 140 | 0},${l * 92 | 0})`; c.beginPath(); c.moveTo(-L / 2, 2); c.quadraticCurveTo(0, -w + 3, L / 2 + 1, 2); c.quadraticCurveTo(0, w + 4, -L / 2, 2); c.fill();   // soft shadow of the leaf on the ones below
    c.fillStyle = `rgb(${Math.min(255, l * (218 + warm * 30)) | 0},${Math.min(255, l * 250) | 0},${l * (176 - warm * 40) | 0})`; c.beginPath(); c.moveTo(-L / 2, 0); c.quadraticCurveTo(0, -w, L / 2, 0); c.quadraticCurveTo(0, w, -L / 2, 0); c.fill();
    c.strokeStyle = `rgba(255,255,220,.16)`; c.lineWidth = 1; c.beginPath(); c.moveTo(-L / 2, 0); c.lineTo(L / 2, 0); c.stroke(); c.restore(); };
  const broad = (ox, oy, n, rad, L0) => { for (let i = 0; i < n; i++) { const f = i / n, a = R() * 6.2832, r = Math.pow(R(), .62) * rad * (1 - f * .12), x = ox + N / 2 + Math.cos(a) * r, y = oy + N / 2 + Math.sin(a) * r * .94;
      leaf(x, y, L0 * (.75 + R() * .5), L0 * (.27 + R() * .1), a + (R() - .5) * 2.2, .46 + .38 * f + R() * .18, R()); } };
  broad(0, 0, 190, 94, 25); broad(N, 0, 150, 90, 29); broad(N, N, 170, 96, 22);
  // spruce bough seen from above: stem along +x, twigs to both sides, lighter at the tips (the two halves hang down like a curtain in 3D)
  { const oy = N, x0 = 12, x1 = N - 10, env = t => (t < .28 ? lerp(.5, 1, t / .28) : 1 - Math.pow((t - .28) / .72, 1.7) * .94) * 108; c.lineCap = 'round';
    c.fillStyle = 'rgb(122,152,120)'; c.beginPath(); c.moveTo(x0, oy + N / 2); for (let t = 0; t <= 1.001; t += .05) c.lineTo(lerp(x0, x1, t), oy + N / 2 - env(t) * .55); for (let t = 1; t >= -.001; t -= .05) c.lineTo(lerp(x0, x1, t), oy + N / 2 + env(t) * .55); c.fill();
    const tw = []; for (let t = .02; t < .99; t += .034) for (const sd of [-1, 1]) tw.push([t + R() * .02, sd, R()]); tw.sort((a, b) => a[2] - b[2]);
    for (const [t, sd, q] of tw) { const x = lerp(x0, x1, t), len = env(t) * (.82 + R() * .3), an = (1.05 + R() * .25) * sd, dx = Math.cos(an), dy = Math.sin(an), l = .62 + .38 * q;
      for (const [w, k, e] of [[11, .66, 1], [7, .84, .97], [3, 1, .7]]) { c.strokeStyle = `rgb(${l * k * 205 | 0},${l * k * 250 | 0},${l * k * 200 | 0})`; c.lineWidth = w; c.beginPath(); c.moveTo(x, oy + N / 2); c.lineTo(x + dx * len * e, oy + N / 2 + dy * len * e); c.stroke(); }
      c.strokeStyle = `rgba(${l * 250 | 0},${l * 255 | 0},${l * 170 | 0},.55)`; c.lineWidth = 6; c.beginPath(); c.moveTo(x + dx * len * .78, oy + N / 2 + dy * len * .78); c.lineTo(x + dx * len, oy + N / 2 + dy * len); c.stroke(); }
    c.strokeStyle = 'rgb(120,105,80)'; c.lineWidth = 4; c.beginPath(); c.moveTo(x0, oy + N / 2); c.lineTo(lerp(x0, x1, .8), oy + N / 2); c.stroke(); }
  const im = c.getImageData(0, 0, N * 2, N * 2), d = new Uint8Array(im.data.length); d.set(im.data);
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] < 6) { d[i] = 150; d[i + 1] = 178; d[i + 2] = 118; d[i + 3] = 0; }   // no black fringes in the mip chain
  const t = new THREE.DataTexture(d, N * 2, N * 2, THREE.RGBAFormat); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true; return t; }

const TREE = { supers: [], near: 44, mid: 170, far: 310 };
// trees: [{ x, y, z, s (scale ~0.6-1.7), t (0 broadleaf, 1 conifer), r (0..1 random) }]
export function makeTrees(ctx, trees) { const { scene, patch, U } = ctx;
  if (!U.tLeaf) U.tLeaf = { value: leafAtlas() };
  const VDECL = 'attribute vec4 aCard; varying vec3 vLuv; varying float vK;';
  // shared by the colour and the shadow-depth programs: wind, then spread the leaf cards so they face the viewer (or the sun)
  const VERT = `vK = aCard.x > 0. ? 0. : uv.x; vLuv = vec3(uv * .5 + .5, aCard.z);
  #ifdef USE_INSTANCING
    mat3 tIm = mat3(instanceMatrix); float tSc = length(tIm[1]), tPh = instanceMatrix[3].x * .21 + instanceMatrix[3].z * .17, tH = position.y, tSw = tH * tH * .0017;
    transformed.x += (sin(uTime * 1.25 + tPh + tH * .35) + .35 * sin(uTime * 2.9 + tPh * 2.3)) * tSw; transformed.z += cos(uTime * .93 + tPh * 1.3) * tSw * .7;
    if (aCard.z > 3.5) { vec2 bR = normalize(position.xz + vec2(1e-4, 0.)); float bD = aCard.w + sin(uTime * 1.6 + tPh * 2. + position.y) * .03 * uv.x; vec3 bU = vec3(bR.x * cos(bD), -sin(bD), bR.y * cos(bD)), bV = vec3(-bR.y, 0., bR.x), bN = cross(bV, bU);
      transformed += bU * uv.x * aCard.x + (bV * uv.y * .66 - bN * abs(uv.y) * .75) * aCard.y; vLuv.z = aCard.z - 4.; }
    else if (aCard.x > 0.) { vec3 tWc = (modelMatrix * instanceMatrix * vec4(transformed, 1.)).xyz, tCam = -transpose(mat3(viewMatrix)) * viewMatrix[3].xyz;
      vec3 tTo = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : normalize(tCam - tWc);
      vec3 tRt = normalize(cross(vec3(0., 1., 0.), tTo)), tUp = cross(tTo, tRt);
      float tA = aCard.w + sin(uTime * 1.9 + tPh * 3. + aCard.w * 7.) * .06, tC = cos(tA), tS = sin(tA);
      vec2 tO = vec2(uv.x * tC - uv.y * tS, uv.x * tS + uv.y * tC) * aCard.xy * tSc; if (!isOrthographic) tO *= smoothstep(.6, 2.4, length(tCam - tWc));
      transformed += inverse(tIm) * (tRt * tO.x + tUp * tO.y); }
  #endif`;
  const mat = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, alphaTest: .42, alphaToCoverage: true, side: THREE.DoubleSide, shadowSide: THREE.DoubleSide }), 'tree2', {
    vDecl: VDECL, vert: VERT, vColor: 'if (aCard.x <= 0. && uv.x < 1.5) vColor.rgb = color;', fDecl: 'uniform sampler2D tLeaf; varying vec3 vLuv; varying float vK;',
    color: `float tTr = 0.;
      if (vK < .5) { vec2 cell = vec2(mod(vLuv.z, 2.), floor(vLuv.z * .5 + .01)); vec4 lt = texture2D(tLeaf, (cell + vec2(vLuv.x, 1. - vLuv.y)) * .5); diffuseColor.rgb *= lt.rgb * 1.25; diffuseColor.a = lt.a; tTr = 1.; }
      else if (vK < 1.5) { float bn = texture2D(tNoise, vec2((vWp.x + vWp.z) * 1.3, vWp.y * .17)).r, bn2 = texture2D(tNoise, vec2((vWp.x - vWp.z) * 4.1, vWp.y * .9)).g; diffuseColor.rgb *= (.35 + .9 * bn) * (.6 + .8 * bn2); }
      else { float ln = texture2D(tNoise, vWp.xz * .31 + vWp.y * .23).r, ln2 = texture2D(tNoise, vWp.xz * 1.9 + vWp.y * 1.3).g; diffuseColor.rgb *= .55 + .5 * ln + .4 * ln2; tTr = .5;
        if (vK < 2.5) { vec2 hw = vWp.xz * .7, hv = vec2(vWp.x + vWp.z, vWp.y) * .6; diffuseColor.rgb *= sqrt(texture2D(tLeaf, .25 + (abs(fract(hw) * 2. - 1.) - .5) * .2).rgb * texture2D(tLeaf, .25 + (abs(fract(hv) * 2. - 1.) - .5) * .2).rgb) * 1.4; }
        else diffuseColor.rgb *= vec3(.6, .7, .52) * (.55 + .6 * texture2D(tNoise, vec2(vWp.x + vWp.z, vWp.y * 3.) * .8).b); }`,
    rough: 'if (vK > .5) roughnessFactor = .95;',
    emissive: `#if NUM_DIR_LIGHTS > 0
      { float tB = pow(clamp(dot(-normalize(vViewPosition), directionalLights[0].direction), 0., 1.), 3.); totalEmissiveRadiance += diffuseColor.rgb * directionalLights[0].color * (.035 + .16 * tB) * tTr; }
    #endif` });
  // shadow casters: near trees throw real leaf shadows; further away only the (dappled) core does, the cards stay collapsed
  const depthMat = full => { const dmat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  dmat.onBeforeCompile = sh => { Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime; varying vec3 vTw;\n' + VDECL).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + (full ? VERT : 'vK = aCard.x > 0. ? 0. : uv.x; vLuv = vec3(0.);') + '\n#ifdef USE_INSTANCING\nvTw = (instanceMatrix * vec4(transformed, 1.)).xyz;\n#endif');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D tLeaf, tNoise; varying vec3 vLuv, vTw; varying float vK;')
      .replace('#include <alphatest_fragment>', 'if (vK < .5) { vec2 cell = vec2(mod(vLuv.z, 2.), floor(vLuv.z * .5 + .01)); if (texture2D(tLeaf, (cell + vec2(vLuv.x, 1. - vLuv.y)) * .5).a < .4) discard; } else if (vK > 1.5 && texture2D(tNoise, vTw.xz * .55 + vTw.y * .31).r * .6 + texture2D(tNoise, vTw.xz * 1.7 - vTw.y * .9).g * .4 > .6) discard;'); };
  dmat.customProgramCacheKey = () => 'tree2depth' + full; return dmat; };
  const dmats = [depthMat(1), depthMat(0)]; dmats.push(dmats[1], dmats[1]);

  // --- one species at four levels of detail: full / fewer, larger cards / core + a few cards / 20-triangle core ---
  const BARK = [.1, .078, .058];
  function broadleaf(seed, o) { const R = rng(seed), lobes = [[0, o.cy, 0, o.rx, o.ry, o.rx]];
    for (let i = 0; i < o.side; i++) { const a = (i + R() * .6) / o.side * 6.2832, d = o.rx * (.62 + R() * .16), r = o.rx * (.56 + R() * .14); lobes.push([Math.cos(a) * d, o.cy - o.ry * (.28 + R() * .2), Math.sin(a) * d, r, r * .86, r]); }
    for (let i = 0; i < o.upper; i++) { const a = (i + .5 + R() * .5) / o.upper * 6.2832, d = o.rx * (.4 + R() * .14), r = o.rx * (.5 + R() * .1); lobes.push([Math.cos(a) * d, o.cy + o.ry * (.42 + R() * .14), Math.sin(a) * d, r, r * .9, r]); }
    lobes.push([(R() - .5) * .5, o.cy + o.ry * .86, (R() - .5) * .5, o.rx * .5, o.rx * .46, o.rx * .5]);
    const y0 = o.cy - o.ry * 1.02, y1 = o.cy + o.ry * .86 + o.rx * .46, c0 = [0, o.cy, 0];
    const inside = (p, skip, k) => lobes.some((l, j) => j !== skip && Math.hypot((p[0] - l[0]) / l[3], (p[1] - l[1]) / l[4], (p[2] - l[2]) / l[5]) < k);
    const radial = d => { let best = 0; for (const l of lobes) { const ox = (c0[0] - l[0]) / l[3], oy = (c0[1] - l[1]) / l[4], oz = (c0[2] - l[2]) / l[5], dx = d[0] / l[3], dy = d[1] / l[4], dz = d[2] / l[5];
        const A = dx * dx + dy * dy + dz * dz, B = 2 * (ox * dx + oy * dy + oz * dz), C = ox * ox + oy * oy + oz * oz - 1, D = B * B - 4 * A * C; if (D > 0) best = Math.max(best, (-B + Math.sqrt(D)) / (2 * A)); } return best; };
    const shade = (p, n) => clamp((.42 + .58 * sstep(y0, y1, p[1] + n[1] * .8)) * (.8 + .2 * sstep(-.6, .5, n[1])), 0, 1);
    const hull = (G, detail, k, bright) => { const ico = mergeVertices(new THREE.IcosahedronGeometry(1, detail).deleteAttribute('normal').deleteAttribute('uv'), 1e-4), P = ico.attributes.position, base = G.count;
      for (let i = 0; i < P.count; i++) { const d = nrm3(P.getX(i), P.getY(i), P.getZ(i)), r = radial(d) * k * (1 + (hash(i * 3.7 + seed) - .5) * .12), p = [c0[0] + d[0] * r, Math.max(y0 + .1, c0[1] + d[1] * r), c0[2] + d[2] * r], n = nrm3(d[0], d[1] + .15, d[2]), s = bright ? shade(p, n) * bright : .3;
        G.v(p[0], p[1], p[2], n[0], n[1], n[2], s, s, s, 2, 0); }
      const I = ico.index.array; for (let i = 0; i < I.length; i += 3) G.tri(base + I[i], base + I[i + 1], base + I[i + 2]); };
    const cards = (G, n, size, cellPick) => { const per = lobes.map(l => l[3] * l[3] + l[3] * l[4] * 2), tot = per.reduce((a, b) => a + b, 0); let made = 0;
      lobes.forEach((l, li) => { const m = Math.round(n * per[li] / tot * 1.5);
        for (let i = 0; i < m; i++) { const yy = 1 - (i + .5) / m * 2, rr = Math.sqrt(1 - yy * yy), a = i * 2.39996 + li, d = [Math.cos(a) * rr, yy, Math.sin(a) * rr], dep = .8 + R() * .2;
          const p = [l[0] + d[0] * l[3] * dep, l[1] + d[1] * l[4] * dep, l[2] + d[2] * l[5] * dep]; if (inside(p, li, .82) || p[1] < y0 - .2) continue; const crease = inside(p, li, .97) ? .7 : inside(p, li, 1.08) ? .86 : 1;
          const g = nrm3(p[0] - c0[0], (p[1] - c0[1]) * 1.1, p[2] - c0[2]), nn = nrm3(g[0] * .65 + d[0] * .35, g[1] * .65 + d[1] * .35 + .3, g[2] * .65 + d[2] * .35), s = shade(p, nn) * (.86 + R() * .22) * (.72 + .28 * dep) * crease, sz = size * (.8 + R() * .45), rot = R() * 6.2832, cell = cellPick[(R() * cellPick.length) | 0];
          const b = G.count; for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) G.v(p[0], p[1], p[2], nn[0], nn[1], nn[2], s, s * (1 + (R() - .5) * .04), s * .96, u, v, sz, sz, cell, rot); G.quad(b, b + 1, b + 2, b + 3); made++; } }); return made; };
    const trunk = (G, sides, full) => { const bend = [(R() - .5) * .5, (R() - .5) * .5], top = o.cy + o.ry * .25, P = [], Rr = [], n = full ? 6 : 2;
      for (let i = 0; i <= n; i++) { const t = i / n, y = t * top; P.push([bend[0] * t * t, y - .25 * (i === 0), bend[1] * t * t]); Rr.push(o.tr * (1 - t * .62) * (1 + .55 * Math.exp(-y * 3.2))); }
      tube(G, P, Rr, sides, BARK, 1);
      if (full) for (let i = 0; i < 5; i++) { const l = lobes[1 + ((i * 2) % (lobes.length - 2))], h = y0 - .75 + i * .42, t = h / top, s = [bend[0] * t * t, h, bend[1] * t * t], e = [l[0] * .9, l[1] + l[4] * .1, l[2] * .9], m = [lerp(s[0], e[0], .5), lerp(s[1], e[1], .38), lerp(s[2], e[2], .5)];
        tube(G, [s, m, e], [o.tr * .42, o.tr * .3, o.tr * .12], 5, BARK, 1); } };
    const L0 = new Geo(), L1 = new Geo(), L2 = new Geo(), L3 = new Geo();
    trunk(L0, 8, true); hull(L0, 1, .8, 0); cards(L0, o.n0, o.size, [0, 1, 3]);
    trunk(L1, 5, false); hull(L1, 1, .84, 0); cards(L1, o.n1, o.size * 1.75, [0, 1, 3]);
    trunk(L2, 3, false); hull(L2, 1, .98, .6); cards(L2, 34, o.size * 3.3, [0, 1, 3]);
    trunk(L3, 3, false); hull(L3, 0, 1.06, .6); cards(L3, 16, o.size * 4.2, [0, 1, 3]);
    return [L0.build(o.size * 2), L1.build(o.size * 3.6), L2.build(o.size * 5), L3.build(o.size * 6)]; }

  function spruce(seed) { const R = rng(seed), H = 12.6, yb = 1.4, RB = 2.55, rad = y => RB * Math.pow(clamp(1 - (y - yb) / (H - yb), 0, 1), .88) + .05;
    const shade = (y, out) => (.5 + .5 * sstep(yb, H, y)) * (.62 + .38 * out);
    const hull = (G, seg, rings, k, bright) => { const rows = [];
      for (let j = 0; j <= rings; j++) { const t = j / rings, y = lerp(yb - (bright ? .75 : .1), H - .1, t), saw = j % 2 ? 1 : .6, r = j === rings ? .02 : rad(y) * k * (bright ? saw : .8) + (j === 0 ? 0 : .04), row = [];
        for (let i = 0; i < seg; i++) { const a = (i + (j % 2) * .5) / seg * 6.2832, n = nrm3(Math.cos(a), .55, Math.sin(a)), s = bright ? shade(y, saw * .9) * bright * (.9 + hash(i + j * 9 + seed) * .2) : .26; row.push(G.v(Math.cos(a) * r, y - (bright && j % 2 ? .4 : 0), Math.sin(a) * r, n[0], n[1], n[2], s * .93, s, s * .95, 3, 0)); } rows.push(row); }
      for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) { const i1 = (i + 1) % seg; if (j % 2 === 0) { G.tri(rows[j][i], rows[j + 1][i], rows[j][i1]); G.tri(rows[j][i1], rows[j + 1][i], rows[j + 1][i1]); } else { G.tri(rows[j][i], rows[j + 1][i], rows[j + 1][i1]); G.tri(rows[j][i], rows[j + 1][i1], rows[j][i1]); } } };
    // a bough = two quads folded along the branch, the halves hanging down; spread in the vertex shader like the leaf cards
    const boughs = (G, tiers, k) => { for (let t = 0; t < tiers; t++) { const f = t / (tiers - 1), y = yb + .55 + (H - yb - 1.25) * Math.pow(f, .95), r = rad(y), L = (r * .56 + .2) * k, droop = lerp(.62, -.5, Math.pow(f, 1.5)), n = Math.max(4, Math.round((5 + r * 3.6) / Math.sqrt(k)));
        for (let i = 0; i < n; i++) { const a = (i + (t % 2) * .5 + (R() - .5) * .5) / n * 6.2832, dr = droop + (R() - .5) * .22, len = L * (.85 + R() * .3), ca = Math.cos(a), sa = Math.sin(a), rc = .12 + len * Math.cos(dr), p = [ca * rc, y - len * Math.sin(dr) + (R() - .5) * .25, sa * rc], W = len * (.62 + R() * .16), s = shade(y, 1) * (.82 + R() * .3);
          const U = [ca * Math.cos(dr), -Math.sin(dr), sa * Math.cos(dr)], V = [-sa, 0, ca], Nb = [V[1] * U[2] - V[2] * U[1], V[2] * U[0] - V[0] * U[2], V[0] * U[1] - V[1] * U[0]], b = G.count;
          for (const [u, v] of [[-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) { const nn = nrm3(Nb[0] * .64 + V[0] * .5 * v + ca * .5, Nb[1] * .64 + V[1] * .5 * v + .45, Nb[2] * .64 + V[2] * .5 * v + sa * .5), sh = s * (u < 0 ? .7 : 1.08) * (v === 0 ? 1 : .9); G.v(p[0], p[1], p[2], nn[0], nn[1], nn[2], sh * .93, sh, sh * .95, u, v, len, W, 6, dr); }
          G.quad(b, b + 4, b + 5, b + 1); G.quad(b, b + 1, b + 3, b + 2); } } };
    const trunk = (G, sides, n) => { const P = [], Rr = []; for (let i = 0; i <= n; i++) { const t = i / n; P.push([0, t * (H - .2) - .25 * (i === 0), 0]); Rr.push(.21 * (1 - t * .93) * (1 + .6 * Math.exp(-t * 30))); } tube(G, P, Rr, sides, [BARK[0] * 1.1, BARK[1], BARK[2]], 1); };
    const L0 = new Geo(), L1 = new Geo(), L2 = new Geo(), L3 = new Geo();
    trunk(L0, 7, 5); hull(L0, 8, 6, .4, 0); boughs(L0, 15, 1);
    trunk(L1, 4, 1); hull(L1, 7, 4, .55, 0); boughs(L1, 11, 1.3);
    trunk(L2, 3, 1); hull(L2, 7, 10, 1.22, .62);
    trunk(L3, 3, 1); hull(L3, 5, 4, 1.22, .62);
    return [L0.build(3), L1.build(4.5), L2.build(.3), L3.build(.3)]; }

  const species = [broadleaf(3, { cy: 5.5, rx: 2.45, ry: 2.5, side: 5, upper: 3, tr: .2, n0: 420, n1: 190, size: .6 }), broadleaf(8, { cy: 4.9, rx: 3.0, ry: 2.15, side: 6, upper: 4, tr: .25, n0: 470, n1: 210, size: .62 }), spruce(5)];
  const supers = new Map(), d = new THREE.Object3D(), c = new THREE.Color(), CELL = 80, SUP = 240;
  // two broadleaf shapes, one per 80 m cell (stands of the same kind; also one draw call per cell instead of two)
  const spOf = t => t.t ? 2 : hash(Math.floor(t.x / CELL) * 7.13 + Math.floor(t.z / CELL) * 3.71) < .55 ? 0 : 1;
  for (const t of trees) { const k = Math.floor(t.x / SUP) + ':' + Math.floor(t.z / SUP); if (!supers.has(k)) supers.set(k, []); supers.get(k).push(t); }
  const inst = (sp, lod, L) => { const m = new THREE.InstancedMesh(species[sp][lod], mat, L.length); m.castShadow = m.receiveShadow = true; m.customDepthMaterial = dmats[lod];
    L.forEach((t, i) => { const s = t.s * (sp === 2 ? 1.1 : sp === 1 ? .96 : 1.02), w = .88 + hash(t.r * 5) * .3; d.position.set(t.x, t.y - .1, t.z); d.rotation.set((hash(t.r * 13) - .5) * .07, t.r * 6.28, (hash(t.r * 23) - .5) * .07); d.scale.set(s * w, s * (.9 + hash(t.r * 9) * .3), s * w); d.updateMatrix(); m.setMatrixAt(i, d.matrix);
      const hsh = hash(t.r * 31); if (sp === 2) c.setHSL(lerp(.3, .37, hsh), lerp(.3, .44, hash(t.r * 3)), lerp(.2, .27, hash(t.r * 17))); else c.setHSL(lerp(.2, .285, hsh), lerp(.42, .6, hash(t.r * 3)), lerp(.3, .41, hash(t.r * 17))); m.setColorAt(i, c); });
    m.computeBoundingSphere(); m.visible = false; scene.add(m); return m; };
  const box = L => { const b = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9, y: 0 }; for (const t of L) { b.x0 = Math.min(b.x0, t.x); b.x1 = Math.max(b.x1, t.x); b.z0 = Math.min(b.z0, t.z); b.z1 = Math.max(b.z1, t.z); b.y += (t.y + 5) / L.length; } return b; };
  // a 240 m block draws all its trees at the lowest detail in one call per species; when the camera comes near, its 80 m cells take over, each at its own level
  for (const SL of supers.values()) { const S = { ...box(SL), far: [], cells: [], cur: -1 }, bySp = [[], [], []], cells = new Map();
    for (const t of SL) { const sp = spOf(t); bySp[sp].push(t); const k = Math.floor(t.x / CELL) + ':' + Math.floor(t.z / CELL) + ':' + sp; if (!cells.has(k)) cells.set(k, { sp, L: [] }); cells.get(k).L.push(t); }
    bySp.forEach((L, sp) => { if (L.length) S.far.push(inst(sp, 3, L)); });
    for (const { sp, L } of cells.values()) S.cells.push({ ...box(L), sp, L, lod: null, cur: -1, k: L.length > 28 ? .7 : 1 });   // woodland cells switch sooner: their inner trees are hidden anyway
    TREE.supers.push(S); }
  TREE.inst = inst;
}
function updateTrees(ctx) { const cam = ctx.camera, p = cam.position, f = Math.tan(cam.fov * Math.PI / 360) / .6, fc = Math.max(f, .8), near = TREE.near / fc, mid = TREE.mid / fc, far = TREE.far / f;   // a narrower lens (aerial view) pushes the ranges out, within limits
  const dist = c => Math.hypot(Math.max(c.x0 - p.x, 0, p.x - c.x1), Math.max(0, Math.abs(p.y - c.y) - 8), Math.max(c.z0 - p.z, 0, p.z - c.z1));
  for (const S of TREE.supers) { const split = dist(S) < far ? 1 : 0;
    if (split !== S.cur) { S.cur = split; for (const m of S.far) m.visible = !split; if (!split) for (const c of S.cells) if (c.lod) { c.lod.forEach(m => m.visible = false); c.cur = -1; } }
    if (split) for (const c of S.cells) { const dd = dist(c), lod = dd < near * c.k ? 0 : dd < mid * c.k ? 1 : 2; if (lod === c.cur) continue;
      if (!c.lod) c.lod = [0, 1, 2].map(l => TREE.inst(c.sp, l, c.L));   // built the first time the camera gets close
      c.cur = lod; c.lod.forEach((m, l) => m.visible = l === lod); } } }

// ---- the car --------------------------------------------------------------------------------------------------------
// The body is one lofted shell: cross-sections (floor -> sill -> side -> glass -> roof) swept along the length, with the side
// silhouette, the plan outline and the wheel arches given as curves. Everything that is "printed" on a real car body (glass,
// pillars, shut lines, lamps, grilles, number plates, the L plate) is drawn by the fragment shader from the object-space
// position and the section parameter aB.x (0 floor centre, .25 sill, 1 beltline, 2 roof rail, 3 roof centre). aB.y = part id.
const CAR = { zw: [-1.3, 1.26], yw: .325, ra: .362, tx: .752, fw: new THREE.Vector3() };
const pchip = (X, Y) => { const n = X.length, h = [], dl = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) { h[i] = X[i + 1] - X[i]; dl[i] = (Y[i + 1] - Y[i]) / h[i]; } m[0] = dl[0]; m[n - 1] = dl[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = dl[i - 1] * dl[i] <= 0 ? 0 : (h[i - 1] + h[i]) * 3 / ((2 * h[i] + h[i - 1]) / dl[i - 1] + (h[i] + 2 * h[i - 1]) / dl[i]);
  return x => { let i = 0; while (i < n - 2 && x > X[i + 1]) i++; const t = clamp((x - X[i]) / h[i], 0, 1), t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * Y[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * Y[i + 1] + (t3 - t2) * h[i] * m[i + 1]; }; };
const withB = (g, t, part) => { g = g.index ? g : mergeVertices(g); g.deleteAttribute('uv'); const n = g.attributes.position.count, a = new Float32Array(n * 2); for (let i = 0; i < n; i++) { a[i * 2] = t; a[i * 2 + 1] = part; } g.setAttribute('aB', new THREE.BufferAttribute(a, 2)); return g; };

function carShell(lv) { const hi = lv === 3; const ZN = -2.1, ZT = 1.94, ZF = -1.36, ZR = 1.45, WM = .875;
  const TP = [[-2.1, .63], [-2.088, .7], [-2.045, .748], [-1.93, .79], [-1.6, .855], [-1.25, .912], [-1, .948], [-.88, 1.0], [-.6, 1.16], [-.3, 1.31], [-.08, 1.388], [.15, 1.425], [.5, 1.438], [.95, 1.426], [1.3, 1.4], [1.52, 1.372], [1.6, 1.31], [1.76, 1.105], [1.85, .985], [1.885, .86], [1.9, .72], [1.925, .66], [1.94, .56]];
  const BP = [[-2.1, .3], [-2.07, .225], [-1.95, .19], [-1.5, .185], [1.5, .2], [1.75, .24], [1.9, .33], [1.94, .42]];
  const yTop = pchip(TP.map(p => p[0]), TP.map(p => p[1])), yBot0 = pchip(BP.map(p => p[0]), BP.map(p => p[1]));
  const plan = z => z < ZF ? WM * Math.pow(Math.max(0, 1 - Math.pow((ZF - z) / (ZF - ZN), 2.9)), 1 / 2.9) : z > ZR ? WM * Math.pow(Math.max(0, 1 - Math.pow((z - ZR) / (ZT - ZR), 3)), 1 / 3) : WM - .012 * Math.sin((z - ZF) / (ZR - ZF) * Math.PI);
  const sec = (z, t) => { const yt = yTop(z), w = plan(z), k = Math.min(1, w / .3); let yb = yBot0(z), fl = 0;
    if (lv) for (const zw of CAR.zw) { const dz = z - zw; if (Math.abs(dz) <= CAR.ra + 1e-6) yb = Math.max(yb, CAR.yw + Math.sqrt(Math.max(0, CAR.ra * CAR.ra - dz * dz))); }
    const belt = .9 + .035 * (z + 1) / 2.4, ysh = Math.max(yb + .02, Math.min(belt, yt - .05)), h = yt - ysh, g = sstep(.1, .36, h), tum = (.16 * g + .012) * k, rc = Math.min(h, lerp(h, .085, g)), yr = yt - rc;
    const dw = sstep(-1.95, -1.55, z) * (1 - sstep(1.55, 1.85, z)), ycr = belt - .105;
    const side = (q, y) => { let f = 0; for (const zw of CAR.zw) { const d = Math.hypot(z - zw, y - CAR.yw) - CAR.ra; f = Math.max(f, .02 * Math.exp(-d * d / .005)); }
      const crease = .017 * Math.max(0, 1 - Math.abs(y - ycr) / .075) - .014 * Math.exp(-Math.pow((y - .5) / .12, 2)) + .012 * Math.exp(-Math.pow((y - .26) / .06, 2));
      return Math.max(0, w - (.045 * Math.pow(1 - q, 3) + .03 * Math.pow(q, 4)) * k + Math.max(f, crease * dw) * k); };
    if (t <= .25) return [side(0, yb) * (t / .25) * .97, yb + .012 * (1 - t / .25)];
    if (t <= 1) { const q = (t - .25) / .75, y = lerp(yb, ysh, q); return [side(q, y), y]; }
    if (t <= 2) { const q = t - 1, x1 = side(1, ysh); return [lerp(x1, Math.max(0, x1 - tum), q), lerp(ysh, yr, q)]; }
    const th = (t - 2) * Math.PI / 2, a = Math.max(0, side(1, ysh) - tum); return [a * Math.pow(Math.cos(th), .8), yr + rc * Math.pow(Math.sin(th), .8)]; };
  // stations along the length: dense at the rounded ends and around the wheel arches
  const must = [], zs = [], NF = hi ? 12 : lv > 1 ? 4 : 2;
  for (let k = 0; k <= NF; k++) { const u = Math.sin(k / NF * Math.PI / 2); must.push(ZF - u * (ZF - ZN), ZR + u * (ZT - ZR)); }
  if (lv) for (const zw of CAR.zw) { const n = hi ? 14 : lv > 1 ? 4 : 2; for (let k = 0; k <= n; k++) must.push(zw + CAR.ra * Math.cos(k / n * Math.PI)); must.push(zw - CAR.ra - .004, zw + CAR.ra + .004); }
  for (let z = ZF; z <= ZR + 1e-6; z += (ZR - ZF) / (hi ? 40 : lv > 1 ? 7 : lv ? 4 : 2)) if (must.every(m => Math.abs(m - z) > (hi ? .03 : .12))) zs.push(z);
  zs.push(...must); zs.sort((a, b) => a - b);
  const ts = lv ? [0, .25] : [.25]; { const ns = hi ? 18 : lv > 1 ? 4 : lv ? 3 : 1, ng = hi ? 4 : lv > 1 ? 2 : 1, nr = hi ? 11 : lv > 1 ? 4 : lv ? 3 : 2; for (let i = 1; i <= ns; i++) ts.push(.25 + .75 * i / ns); for (let i = 1; i <= ng; i++) ts.push(1 + i / ng); for (let i = 1; i <= nr; i++) ts.push(2 + i / nr); }
  const n = ts.length, K = 2 * (n - 1), P = [], T = [];
  for (const z of zs) { const row = []; for (let j = 0; j < K; j++) { const t = j < n ? ts[j] : ts[K - j], p = sec(z, t); row.push([j < n ? p[0] : -p[0], p[1], z]); } P.push(row); }
  for (let j = 0; j < K; j++) T.push(j < n ? ts[j] : ts[K - j]);
  const pos = [], nor = [], aB = [], idx = [], S = zs.length, sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  for (let i = 0; i < S; i++) for (let j = 0; j < K; j++) { const dz = sub(P[Math.min(S - 1, i + 1)][j], P[Math.max(0, i - 1)][j]), dt = sub(P[i][(j + 1) % K], P[i][(j + K - 1) % K]);
    let nn = [dt[1] * dz[2] - dt[2] * dz[1], dt[2] * dz[0] - dt[0] * dz[2], dt[0] * dz[1] - dt[1] * dz[0]]; if (Math.hypot(...nn) < 1e-9) nn = [0, 0, i < S / 2 ? -1 : 1]; nn = nrm3(...nn);
    pos.push(...P[i][j]); nor.push(...nn); aB.push(T[j], lv ? 0 : 8); }
  for (let i = 0; i < S - 1; i++) for (let j = 0; j < K; j++) { const a = i * K + j, b = i * K + (j + 1) % K, c = (i + 1) * K + (j + 1) % K, d = (i + 1) * K + j; idx.push(a, b, c, a, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('aB', new THREE.Float32BufferAttribute(aB, 2)); g.setIndex(idx);
  // door mirrors (body-colour cap on a black foot) and the roof aerial
  const parts = [g]; if (lv > 1) for (const sx of [-1, 1]) { parts.push(withB(new THREE.SphereGeometry(1, hi ? 12 : 6, hi ? 8 : 4).scale(.092, .06, .042).rotateY(-sx * .25).translate(sx * .935, .995, -.7), 0, 2), withB(new THREE.BoxGeometry(.12, .035, .05).translate(sx * .86, .955, -.7), 0, 2)); }
  if (hi) parts.push(withB(new THREE.ConeGeometry(.04, .07, 4).scale(.45, 1, 2.6).translate(0, 1.437, 1.22), 0, 2));
  return mergeGeometries(parts); }

// wheel: tyre + alloy rim, lathed round the x axis; the outer face looks towards +x. parts: tyre / rim ids
function wheelGeo(seg, pT, pR, zc = 0, lo = false) { const prof = lo ? [[-.1, .29, pT], [-.06, .316, pT], [.06, .316, pT], [.1, .29, pT], [.1, .218, pT], [.1, .218, pR], [.07, .19, pR], [.06, .001, pR]] : [[-.085, .001, pT], [-.085, .2, pT], [-.1, .215, pT], [-.103, .255, pT], [-.097, .292, pT], [-.078, .311, pT], [-.04, .316, pT], [.04, .316, pT], [.078, .311, pT], [.097, .292, pT], [.103, .255, pT], [.1, .218, pT],
    [.1, .218, pR], [.093, .223, pR], [.085, .206, pR], [.07, .19, pR], [.052, .075, pR], [.062, .03, pR], [.062, .001, pR]];
  const pos = [], aB = [], idx = [], N = prof.length;
  for (let i = 0; i < N; i++) for (let k = 0; k < seg; k++) { const a = k / seg * 6.2832; pos.push(prof[i][0], prof[i][1] * 1.03 * Math.cos(a), prof[i][1] * 1.03 * Math.sin(a)); aB.push(zc, prof[i][2]); }
  for (let i = 0; i < N - 1; i++) { if (prof[i][2] !== prof[i + 1][2]) continue; for (let k = 0; k < seg; k++) { const k1 = (k + 1) % seg, a = i * seg + k, b = i * seg + k1, c = (i + 1) * seg + k1, d = (i + 1) * seg + k; idx.push(a, c, b, a, d, c); } }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('aB', new THREE.Float32BufferAttribute(aB, 2)); g.setIndex(idx); g.computeVertexNormals();
  const nA = g.attributes.normal, q = (lo ? 1 : 6) * seg; if (nA.getY(q) * pos[q * 3 + 1] + nA.getZ(q) * pos[q * 3 + 2] < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } g.setIndex(idx); g.computeVertexNormals(); }
  return g; }

function carMaterial(ctx, color) { const m = ctx.patch(new THREE.MeshPhysicalMaterial({ color, metalness: .55, roughness: .34, clearcoat: 1, clearcoatRoughness: .05 }), 'car', {
  vDecl: 'attribute vec2 aB; varying vec3 vOp; varying vec3 vBt;', vert: 'vOp = position; vBt = vec3(aB, 1.);\n#ifdef USE_INSTANCING\nvBt.z = 0.;\n#endif',
  fDecl: `varying vec3 vOp; varying vec3 vBt;
    float cBox(vec2 p, vec2 c, vec2 h, float r) { vec2 d = abs(p - c) - h + r; return length(max(d, 0.)) + min(max(d.x, d.y), 0.) - r; }
    float cSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)); }
    float cRnd(vec4 d, float r) { return r - length(max(r - d, 0.)); }
    vec3 cPlate(vec2 u, float rear) { vec3 c = vec3(.86); c = mix(c, vec3(.04), smoothstep(-.03, .0, max(abs(u.x) - .96, abs(u.y) - .86)));
      float gx = (u.x * .5 + .5) * 9., ci = floor(gx); vec2 f = vec2(fract(gx), u.y * .5 + .5);
      if (ci > .5 && ci < 7.5 && abs(ci - 3.) > .5) { vec2 b = floor(vec2((f.x - .14) / .72 * 3., (f.y - .2) / .6 * 5.)); if (b.x >= 0. && b.x < 3. && b.y >= 0. && b.y < 5.) c = mix(c, vec3(.03), step(.5 - .22 * abs(b.x - 1.), h2(b + ci * 7.3))); }
      if (ci < .5) c = mix(c, vec3(.75, .03, .03), step(abs(f.x - .55), .28) * step(abs(f.y - .5), .3) * rear); return c; }`,
  color: `vec3 P = vOp, cc = diffuseColor.rgb, cEm = vec3(0.); float ct = vBt.x, cp = vBt.y > 7.5 ? 0. : vBt.y, ax = abs(P.x), fw = max(length(fwidth(P)), 1e-4), cRo = .34, cMe = .55, cGl = 0., cCc = 1., cSp = 1., cOn = vBt.z;
  #define IN(d) smoothstep(fw, -fw, d)
  if (cp < .5) { float belt = .9 + .035 * (P.z + 1.) / 2.4, lineK = clamp(.012 / fw, 0., 1.), blk = 0., gls = 0.; vec2 sv = vec2(P.z, P.y), fv = vec2(ax, P.y);
    // glass: side windows, windscreen, rear window
    { float s = cRnd(vec4((ct - 1.09) * .42, (1.93 - ct) * .42, (P.z + .83 - (P.y - .95) * 1.98) * .45, 1.4 - (P.y - .95) * .85 - P.z), .05); gls = smoothstep(-fw, fw, s); blk = smoothstep(-fw, fw, s + .024);
      float zb = -.93 + .13 * P.x * P.x / .49, zt = -.075 - .06 * P.x * P.x / .36, w = cRnd(vec4((ct - 2.21) * .35, P.z - zb, zt - P.z, 1.), .045); gls = max(gls, smoothstep(-fw, fw, w)); blk = max(blk, smoothstep(-fw, fw, w + .03) * step(-1.02, P.z));
      blk = max(blk, IN(max(max(-1.0 - P.z, P.z - zb - .02), 2.06 - ct)));   // scuttle panel under the wipers
      float r = cRnd(vec4((ct - 2.24) * .35, P.z - 1.59, 1.835 - P.z, 1.), .04); gls = max(gls, smoothstep(-fw, fw, r)); blk = max(blk, smoothstep(-fw, fw, r + .028) * step(1.5, P.z)); }
    // shut lines
    { float dl = 9.;
      if (ct > .25 && ct < 1.06) { dl = min(min(cSeg(sv, vec2(-.8, .27), vec2(-.8, belt)), cSeg(sv, vec2(.17, .27), vec2(.17, belt))), cSeg(sv, vec2(-.8, .27), vec2(.8, .27)));
        dl = min(dl, min(min(cSeg(sv, vec2(1.03, belt), vec2(1.0, .7)), cSeg(sv, vec2(1.0, .7), vec2(.86, .5))), cSeg(sv, vec2(.86, .5), vec2(.8, .27))));
        if (P.x > 0.) dl = min(dl, abs(length(sv - vec2(1.5, .8)) - .065));
        for (int i = 0; i < 2; i++) { float hz = i == 0 ? .03 : .9, hd = cBox(sv, vec2(hz, belt - .078), vec2(.068, .014), .013); cc *= mix(1., .35, IN(hd)); cc = mix(cc, cc * 1.6 + .05, IN(abs(hd + .004) - .003) * step(belt - .078, P.y) * lineK); }
        float da = min(abs(length(sv - vec2(${CAR.zw[0]}, ${CAR.yw})) - ${CAR.ra}), abs(length(sv - vec2(${CAR.zw[1]}, ${CAR.yw})) - ${CAR.ra})); float al = IN(da - .022) * step(.2, P.y); cc = mix(cc, vec3(.012), al); cRo = mix(cRo, .7, al); cMe *= 1. - al; cCc *= 1. - al; }
      if (ct > 2. && P.z < -.98) { float zf = -1.99 + .08 * P.x * P.x; dl = min(dl, max(abs(ct - 2.32) * .3, max(zf - P.z, P.z + 1.0) )); if (ct > 2.32) dl = min(dl, abs(P.z - zf)); }
      if (P.z > 1.5) { dl = min(dl, cSeg(fv, vec2(.7, .62), vec2(.7, 1.0))); if (P.z > 1.8) dl = min(dl, cSeg(fv, vec2(0., .6), vec2(.7, .6))); }
      if (ct > 2.25 && P.z > 1.2 && P.z < 1.5) dl = min(dl, abs(P.z - 1.44));
      cc *= mix(1., .1, IN(dl - .0045) * lineK); }
    blk *= step(.99, ct);
    if (P.z < -1.5) {   // the face: lamps, grilles, plate
      float yl = P.y - (.715 + (ax - .6) * .1), dL = max(cBox(vec2(ax, yl), vec2(.66, 0.), vec2(.235, .05), .03), P.z + 1.6), lamp = IN(dL);
      if (lamp > 0.) { vec3 lc = vec3(.2, .21, .23) * (.6 + .6 * smoothstep(-.05, .05, yl)); float drl = IN(cBox(vec2(ax, yl), vec2(.69, -.03), vec2(.19, .007), .007)), pr = min(length(vec2(ax - .55, yl - .006)), length(vec2(ax - .65, yl - .008))) - .027;
        lc = mix(lc, vec3(.02), IN(abs(pr) - .006)); lc = mix(lc, vec3(.5, .55, .6), IN(pr)); cEm += (vec3(1., .97, .9) * drl * 5. + vec3(1., .95, .82) * IN(pr) * (.5 + 14. * uNight)) * lamp * cOn; lc = mix(lc, vec3(.7), drl * (1. - cOn));
        cc = mix(cc, lc, lamp); cRo = mix(cRo, .12, lamp); cMe = mix(cMe, .9, lamp); cc *= mix(1., .15, IN(abs(dL) - .006) * lineK); }
      float g1 = cBox(fv, vec2(0., .645), vec2(.4, .022), .016), g2 = cBox(fv, vec2(0., .285), vec2(.5, .055), .03), g3 = cBox(fv, vec2(.71, .305), vec2(.085, .048), .025), gr = IN(min(g1, min(g2, g3))) * step(P.z, -1.8);
      vec3 gc = vec3(.012) + .03 * step(.55, fract(P.y * 46.)) * IN(g2 + .012); float fog = length(fv - vec2(.71, .305)) - .03; gc = mix(gc, vec3(.45, .47, .5), IN(fog)); cEm += vec3(1., .95, .85) * IN(fog) * gr * .25 * cOn;
      gc = mix(gc, vec3(.8), IN(abs(length(vec2(P.x, P.y - .645)) - .034) - .007) * step(P.z, -1.9));
      cc = mix(cc, gc, gr); cRo = mix(cRo, .45, gr); cCc *= 1. - gr * (1. - IN(fog)); cMe = mix(cMe, mix(0., 1., IN(fog)), gr);
      float pl = cBox(vec2(P.x, P.y), vec2(0., .46), vec2(.25, .055), .008) ; if (P.z < -1.95 && pl < fw) { float k = IN(pl); cc = mix(cc, cPlate((vec2(P.x, P.y) - vec2(0., .46)) / vec2(.25, .055), 0.), k); cRo = mix(cRo, .5, k); cMe *= 1. - k; } }
    if (P.z > 1.5) {   // the tail: lamps, plates, diffuser
      float yl = P.y - (.83 + (ax - .65) * .07), dT = max(cBox(vec2(ax, yl), vec2(.68, 0.), vec2(.205, .082), .035), 1.62 - P.z), lamp = IN(dT);
      if (lamp > 0.) { float bar = IN(max(abs(yl - .018) - .013, abs(ax - .69) - .165)), bar2 = IN(max(abs(yl + .034) - .01, abs(ax - .72) - .13)), rev = IN(cBox(vec2(ax, yl), vec2(.535, -.036), vec2(.03, .018), .008));
        vec3 lc = vec3(.3, .008, .01) * (.7 + .5 * step(.5, fract(yl * 60.))); lc = mix(lc, vec3(.75), rev); cEm += vec3(1., .05, .02) * ((bar + bar2 * .6) * (3.2 + 2.5 * uNight) + .12 + .5 * uNight) * lamp * (1. - rev) * cOn; lc = mix(lc, vec3(.55, .02, .02), (bar + bar2) * (1. - cOn));
        cc = mix(cc, lc, lamp); cRo = mix(cRo, .1, lamp); cMe = mix(cMe, 0., lamp); cc *= mix(1., .15, IN(abs(dT) - .005) * lineK); }
      if (P.z > 1.8) { float pl = cBox(vec2(P.x, P.y), vec2(0., .672), vec2(.26, .055), .008), k = IN(pl); cc = mix(cc, cPlate((vec2(P.x, P.y) - vec2(0., .672)) / vec2(.26, .055), 1.), k); cRo = mix(cRo, .5, k); cMe *= 1. - k;
        vec2 lp = vec2(P.x + .37, P.y - .815); float lb = max(abs(lp.x), abs(lp.y)) - .072, lk = IN(lb), lw = min(cBox(lp, vec2(-.022, .003), vec2(.012, .043), .002), cBox(lp, vec2(.004, -.03), vec2(.038, .012), .002));   // the learner's "L"
        lk *= cOn; cc = mix(cc, mix(vec3(.015, .1, .55), vec3(.9), IN(lw)), lk); cRo = mix(cRo, .45, lk); cMe *= 1. - lk;
        float df = IN(max(P.y - .3, ax - .6)); cc = mix(cc, vec3(.015), df); cRo = mix(cRo, .6, df); cMe *= 1. - df; cCc *= 1. - df;
        float rf = IN(cBox(fv, vec2(.72, .365), vec2(.07, .013), .005)); cc = mix(cc, vec3(.5, .01, .01), rf); cEm += vec3(.2, .0, .0) * rf;
        cc = mix(cc, vec3(.8), IN(abs(length(vec2(P.x, P.y - .875)) - .032) - .006)); }
      float tb = IN(max(max(abs(P.z - 1.565) - .012, ax - .2), 2.2 - ct)); cc = mix(cc, vec3(.25, .0, .0), tb); }
    cc = mix(cc, vec3(.008), blk); cRo = mix(cRo, .3, blk); cMe = mix(cMe, 0., blk);
    { float pil = IN(min(abs(P.z - .17) - .05, abs(P.z - 1.04) - .02)) * step(1., ct) * step(ct, 2.); vec3 gcol = mix(vec3(.02, .028, .034) + vec3(.035, .033, .03) * smoothstep(.5, 0., ct - 1.) * step(ct, 2.), vec3(.006), pil);
      // wipers resting on the screen
      float wp = min(cSeg(vec2(P.x, P.z), vec2(-.42, -.865), vec2(.2, -.9)), cSeg(vec2(P.x, P.z), vec2(.22, -.895), vec2(.66, -.84))); gcol = mix(gcol, vec3(.012), IN(wp - .011) * step(2., ct) * step(P.z, 0.)); cGl = gls * (1. - IN(wp - .011) * step(2., ct) * step(P.z, 0.));
      cc = mix(cc, gcol, gls); cRo = mix(cRo, .035, cGl); cMe = mix(cMe, 0., gls); cCc *= 1. - gls * .8; cSp = mix(1., .6, gls); }
    float und = smoothstep(.325, .295, ct); if (vBt.y > 7.5) und = max(und, IN(min(length(sv - vec2(${CAR.zw[0]}, ${CAR.yw})), length(sv - vec2(${CAR.zw[1]}, ${CAR.yw}))) - .34)); cc = mix(cc, vec3(.01), und); cRo = mix(cRo, .9, und); cMe *= 1. - und; cCc *= 1. - und;
  } else if (cp < 1.5) { float bk = step(-.685, P.z); cc = mix(cc, vec3(.03), bk); cRo = mix(cRo, .08, bk); cMe = mix(cMe, 1., bk); }
  else if (cp < 2.5) { cc = vec3(.012); cRo = .55; cMe = 0.; cCc = 0.; }
  else { vec2 q = cp > 5.5 ? vec2(P.z - ct, P.y - ${CAR.yw}) : P.zy; float r = length(q), a = atan(q.y, q.x);
    if (abs(cp - 3.) < .5 || abs(cp - 6.) < .5) { cc = vec3(.014) * (1. + .5 * smoothstep(.3, .25, r) * step(.52, fract(r * 55.))); cRo = .85; cMe = 0.; cCc = 0.; }
    else { cCc = .3; float sa = (mod(a + 6.2832, 1.2566) - .6283) * r, sp = max(abs(abs(sa) - .028) - .014, .05 - r), hub = r - .05, rim = .178 - r, m = max(max(IN(sp), IN(hub)), IN(rim));
      vec3 hole = vec3(.012) + vec3(.1) * IN(abs(r - .115) - .045); float lug = IN(length(vec2(mod(a + 6.2832, 1.2566) - .6283, 0.) * r + vec2(0., r - .03)) - .006);
      cc = mix(hole, vec3(.66, .67, .69) * (.75 + .25 * smoothstep(.0, .012, min(-sp, 9.) + 9. * step(r, .05) + 9. * step(.178, r))), m); cc = mix(cc, vec3(.05), lug * IN(hub)); cRo = mix(.5, .28, m); cMe = mix(.6, 1., m); } }
  diffuseColor.rgb = cc;`,
  rough: 'roughnessFactor = cRo;', metal: 'metalnessFactor = cMe;', emissive: 'totalEmissiveRadiance += cEm;' });
  const f = m.onBeforeCompile; m.onBeforeCompile = sh => { f(sh); sh.fragmentShader = sh.fragmentShader.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.clearcoat *= cCc; material.specularF90 *= cSp; material.specularColor *= cSp;'); }; return m; }

// the learner's car. Forward is -z, origin on the ground under the middle of the car. Returns a Group (already added to the scene).
// car.userData.cockpit (optional): a Group parented to the camera, shown only in the driver's-eye view (camera sits 1.24 m above the road,
// 0.36 m left of the car's centre line, looking forward along -z in camera space).
export function makeCar(ctx) { const { scene, camera } = ctx;
  const car = CAR.car = new THREE.Group(), mat = CAR.mat = carMaterial(ctx, '#1a4a94');
  const body = new THREE.Mesh(carShell(3), mat); car.add(body);
  const wg = wheelGeo(28, 3, 4); CAR.wheels = []; CAR.steer = [];
  for (const [sx, zi] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) { const pivot = new THREE.Group(), w = new THREE.Mesh(wg, mat); pivot.position.set(sx * CAR.tx, CAR.yw, CAR.zw[zi]); if (sx < 0) pivot.rotation.y = Math.PI; pivot.add(w); car.add(pivot); CAR.wheels.push({ w, dir: sx < 0 ? -1 : 1 }); if (zi === 0) CAR.steer.push({ pivot, base: pivot.rotation.y }); }
  car.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); scene.add(car);
  // dipped beam on the road at dusk: a strip laid over the ground ahead of the car, re-fitted to the terrain every frame (no real light)
  { const NS = 14, g = new THREE.BufferGeometry(), pos = new Float32Array((NS + 1) * 3 * 3), uv = new Float32Array((NS + 1) * 3 * 2), idx = [];
    for (let i = 0; i <= NS; i++) for (let k = 0; k < 3; k++) { uv[(i * 3 + k) * 2] = k - 1; uv[(i * 3 + k) * 2 + 1] = i / NS; if (i < NS && k < 2) { const a = i * 3 + k; idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4); } }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(idx);
    const beam = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, uniforms: { uNight: ctx.U.uNight },
      vertexShader: 'varying vec2 vU; void main() { vU = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }',
      fragmentShader: `uniform float uNight; varying vec2 vU; void main() { float x = vU.x, d = vU.y, w = 1. - smoothstep(.2, 1., abs(x - .1 * d)), two = .75 + .25 * cos(x * 9.) * (1. - smoothstep(0., .35, d));
        float a = w * two * smoothstep(0., .16, d) * pow(1. - d, 1.3) * (1. - .5 * smoothstep(.45, .7, d) * step(x, -.1)); gl_FragColor = vec4(vec3(1., .93, .8) * a * .65 * uNight, 1.); }` }));
    beam.frustumCulled = false; beam.visible = false; beam.renderOrder = 3; scene.add(beam); CAR.beam = beam; CAR.beamN = NS; }
  car.userData.cockpit = makeCockpit(ctx); car.userData.cockpit.visible = false; camera.add(car.userData.cockpit);
  return car;
}
// What the driver sees of the car, in camera space (eye at the origin looking down -z, car centre line at x = +.36). It is laid out by
// viewing angle, not by the real cabin dimensions: bonnet, dashboard and wheel stay below about -18 degrees and the A-pillars sit at
// the frame edges (the right one is only seen on wide screens), so the road is never covered.
function makeCockpit(ctx) { const g = new THREE.Group(), CX = .36;
  const surf = (nu, nv, f) => { const pos = [], idx = []; for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) pos.push(...f(i / nu, j / nv)); for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) { const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1; idx.push(a, c, b, b, c, d); }
    const q = new THREE.BufferGeometry(); q.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); q.setIndex(idx); q.computeVertexNormals();
    const N = q.attributes.normal; let up = 0; for (let i = 0; i < N.count; i++) up += N.getY(i); if (up < 0) { for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; } q.setIndex(idx); q.computeVertexNormals(); } return q; };
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.castShadow = false; m.frustumCulled = false; g.add(m); return m; };
  const paint = new THREE.MeshPhysicalMaterial({ color: '#1a4a94', metalness: .4, roughness: .45, clearcoat: .35, clearcoatRoughness: .2, envMapIntensity: .55 });
  const trim = new THREE.MeshStandardMaterial({ color: '#3b3c41', roughness: .8 }), dark = new THREE.MeshStandardMaterial({ color: '#1a1a1d', roughness: .55 }), cloth = new THREE.MeshStandardMaterial({ color: '#5a5a5e', roughness: .95 });
  // bonnet: a low band of paint beyond the scuttle, rolling off at the nose
  add(surf(28, 12, (u, v) => { const k = u * 2 - 1, vv = v * 1.1, roll = Math.max(0, vv - 1) / .1; return [CX + k * lerp(1.5, 1.22, Math.min(1, vv)), lerp(-.455, -.74, Math.min(1, vv)) - .035 * k * k + .018 * Math.sin(Math.min(1, vv) * Math.PI) - .16 * roll * roll, lerp(-1.2, -2.25 + .16 * k * k, Math.min(1, vv)) - .05 * roll]; }), paint);
  add(surf(8, 1, (u, v) => [CX + (u * 2 - 1) * 1.52, -.452 - .012 * v, lerp(-1.1, -1.215, v)]), dark);
  // dashboard top with the instrument hood in front of the driver, then the face dropping out of view
  add(surf(48, 14, (u, v) => { const x = lerp(-1.1, 1.82, u), t = Math.min(1, v / .8), drop = Math.max(0, v - .8) / .2, hump = .105 * Math.exp(-Math.pow(x / .21, 2)) * sstep(.05, .6, t) + .03 * Math.exp(-Math.pow((x - CX) / .5, 2)) * sstep(0, .5, t);
    return [x, -.462 + .03 * t + hump * (1 - drop * .6) - .4 * drop * drop, lerp(-1.11, -.6, t) + .05 * drop]; }), trim);
  // A-pillars, header rail, door top
  const bar = (a, b, r, mat) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), m = add(new THREE.CylinderGeometry(r, r * 1.15, A.distanceTo(B), 7), mat); m.position.copy(A).add(B).multiplyScalar(.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize()); return m; };
  bar([-1.03, -.47, -1.2], [-.76, .3, -.3], .042, cloth); bar([1.75, -.47, -1.2], [1.48, .3, -.3], .042, cloth);
  add(new THREE.BoxGeometry(1.5, .012, .05).translate(CX, -.452, -1.045), dark);   // demister slot
  add(new THREE.BoxGeometry(.5, .34, 1.4).translate(-1.12, -.62, -.55), trim);
  // steering wheel: only the top of the rim reaches into the picture
  const sw = new THREE.Group(), rim = new THREE.Group(); sw.position.set(0, -.475, -.47); sw.rotation.x = -.38; sw.add(rim); g.add(sw);
  const part = (geo, mat) => { const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.frustumCulled = false; rim.add(m); };
  part(new THREE.TorusGeometry(.188, .0165, 10, 44), dark); part(new THREE.CylinderGeometry(.062, .07, .05, 16).rotateX(Math.PI / 2), dark);
  for (const a of [0, Math.PI, -Math.PI / 2]) part(new THREE.BoxGeometry(.13, .035, .018).translate(.118, 0, 0).rotateZ(a), dark);
  CAR.swheel = rim; return g; }

function updateCar(ctx, dt, state) { const car = CAR.car; if (!car) return;
  const spin = state.speed * dt / CAR.yw; for (const w of CAR.wheels) w.w.rotation.x -= spin * w.dir;
  // steering angle from how fast the heading turns
  const fw = CAR.fw.set(0, 0, -1).applyQuaternion(car.quaternion), yaw = Math.atan2(-fw.x, -fw.z);   // heading (car.rotation.y is not it once the car pitches)
  if (CAR.yaw !== undefined && dt > 0 && state.speed > .5) { let d = yaw - CAR.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); const target = clamp(Math.atan(2.56 * d / (state.speed * dt)), -.6, .6); CAR.sa = lerp(CAR.sa || 0, target, 1 - Math.exp(-dt * 8)); }
  if (CAR.beam) { const on = state.night > .03; CAR.beam.visible = on;
    if (on) { const P = CAR.beam.geometry.attributes.position, fx = -Math.sin(yaw), fz = -Math.cos(yaw), NS = CAR.beamN;
      for (let i = 0; i <= NS; i++) { const t = i / NS, d = 1.9 + t * 40, hw = 1.7 + t * 7.5; for (let k = 0; k < 3; k++) { const o = (k - 1) * hw, x = car.position.x + fx * d - fz * o, z = car.position.z + fz * d + fx * o; P.setXYZ(i * 3 + k, x, ctx.hAt(x, z) + .25, z); } }
      P.needsUpdate = true; } }
  CAR.yaw = yaw; for (const s of CAR.steer) s.pivot.rotation.y = s.base + (CAR.sa || 0); if (CAR.swheel) CAR.swheel.rotation.z = (CAR.sa || 0) * 11;
}

// ---- street furniture -----------------------------------------------------------------------------------------------
const PROPS = { groups: [], verge: [], glow: null };
// optional extras placed from the world data (street lamps, parked cars, grass, fences...). B = buildWorld() result, W = world.json
export function makeProps(ctx, B, W) { const { scene, patch, U, hAt } = ctx, roads = B.roadList;
  // spatial helpers (build.js keeps its own private)
  const RC = 10, rh = new Map(), bh = new Map(), key = (x, z, c) => Math.floor(x / c) + ':' + Math.floor(z / c);
  roads.forEach((r, ri) => { if (r.kind !== 1) r.s.forEach(q => { const k = key(q.x, q.z, RC); if (!rh.has(k)) rh.set(k, []); rh.get(k).push([q.x, q.z, r.w / 2, ri]); }); });
  B.blds.forEach((b, bi) => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of b.P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    for (let i = Math.floor(x0 / 16); i <= Math.floor(x1 / 16); i++) for (let j = Math.floor(z0 / 16); j <= Math.floor(z1 / 16); j++) { const k = i + ':' + j; if (!bh.has(k)) bh.set(k, []); bh.get(k).push(b); } });
  const inPoly = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  // clearance to the nearest road edge (negative = on a road); skip = road index to ignore
  const roadGap = (x, z, skip, pred) => { const cx = Math.floor(x / RC), cz = Math.floor(z / RC); let best = 1e9; for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (const q of rh.get((cx + a) + ':' + (cz + b)) || []) { if (q[3] === skip || (pred && !pred(roads[q[3]]))) continue; best = Math.min(best, Math.hypot(q[0] - x, q[1] - z) - q[2]); } return best; };
  const bldDist = (x, z, m) => { const n = Math.ceil(m / 16), cx = Math.floor(x / 16), cz = Math.floor(z / 16); let best = 1e9; for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const bl of bh.get((cx + a) + ':' + (cz + b)) || []) { if (inPoly(bl.P, x, z)) return -1;
      for (let i = 0; i < bl.P.length; i++) { const p = bl.P[i], q = bl.P[(i + 1) % bl.P.length], dx = q[0] - p[0], dz = q[1] - p[1], t = clamp(((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1); best = Math.min(best, Math.hypot(p[0] + dx * t - x, p[1] + dz * t - z)); } } return best; };
  const inNear = (x, z) => x > B.rect[0] + 4 && x < B.rect[0] + B.rect[2] - 4 && z > B.rect[1] + 4 && z < B.rect[1] + B.rect[3] - 4;
  const chunked = (items, size, make) => { const m = new Map(); for (const it of items) { const k = key(it.x, it.z, size); if (!m.has(k)) m.set(k, []); m.get(k).push(it); } for (const L of m.values()) make(L); };
  const bounds = L => { const b = { x0: 1e9, x1: -1e9, z0: 1e9, z1: -1e9, y: 0 }; for (const t of L) { b.x0 = Math.min(b.x0, t.x); b.x1 = Math.max(b.x1, t.x); b.z0 = Math.min(b.z0, t.z); b.z1 = Math.max(b.z1, t.z); b.y += t.y / L.length; } return b; };

  // ---- street lamps along built-up streets: on the pavement's back edge, arm over the kerb ----
  { const lamps = [];
    roads.forEach((r, ri) => { if (!r.main || r.rb || r.len < 25) return; const hw = r.w / 2, side0 = hash(ri * 7.7) < .5 ? -1 : 1, sp = /primary|secondary|tertiary/.test(r.k) ? 34 : 38; let next = 9 + hash(ri * 3.1) * 14;
      for (const q of r.s) { if (q.d < next) continue; let placed = false;
        for (const [side, o] of [[side0, hw + 1.42], [-side0, hw + 1.42], [side0, hw + .5], [-side0, hw + .5]]) { const x = q.x + q.nx * side * o, z = q.z + q.nz * side * o;
          if (!inNear(x, z) || bldDist(q.x, q.z, 26) > 26 || roadGap(x, z, ri, o => o.kind === 0) < 1.3 || bldDist(x, z, 3) < .3) continue;
          if (lamps.some(l => Math.hypot(l.x - x, l.z - z) < 22)) continue;
          lamps.push({ x, z, y: hAt(x, z) + .1, yaw: Math.atan2(q.nx * side, q.nz * side), rx: q.x + q.nx * side * (hw - 1.1), rz: q.z + q.nz * side * (hw - 1.1) }); placed = true; break; }
        next = q.d + (placed ? sp : 6); } });
    if (lamps.length) {
      // geometry: tapered galvanised mast, short curved bracket, flat LED head (uv.x = 1 marks the light panel). Local -z points at the road.
      const parts = [], paintG = (g, c, lit = 0) => { g = g.index ? g.toNonIndexed() : g; const n = g.attributes.position.count, col = new Float32Array(n * 3), uv = new Float32Array(n * 2); for (let i = 0; i < n; i++) { col[i * 3] = c[0]; col[i * 3 + 1] = c[1]; col[i * 3 + 2] = c[2]; uv[i * 2] = lit; } g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return g; };
      const steel = [.36, .37, .38], darkS = [.1, .105, .11], H = 6.4;
      parts.push(paintG(new THREE.CylinderGeometry(.055, .09, H + .5, 8).translate(0, H / 2 - .25, 0), steel), paintG(new THREE.CylinderGeometry(.11, .12, .5, 8).translate(0, .2, 0), steel));
      { const G = new Geo(), P = [], Rr = []; for (let i = 0; i <= 5; i++) { const a = i / 5 * 1.25; P.push([0, H - .05 + Math.sin(a) * .42, -(1 - Math.cos(a)) * .95]); Rr.push(.046 - i * .003); } tube(G, P, Rr, 6, steel, 0); const g = G.build(); g.deleteAttribute('aCard'); parts.push(g.toNonIndexed()); }
      const hy = H + .35, hz = -.95; parts.push(paintG(new THREE.BoxGeometry(.3, .075, .62).translate(0, hy, hz - .2), darkS), paintG(new THREE.PlaneGeometry(.24, .5).rotateX(Math.PI / 2).translate(0, hy - .04, hz - .22), [.9, .88, .8], 1));
      const geo = mergeGeometries(parts); geo.computeBoundingSphere();
      const mat = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .5, metalness: .6 }), 'lamp', { vDecl: 'varying float vLm;', vert: 'vLm = uv.x;', fDecl: 'varying float vLm;', metal: 'metalnessFactor *= 1. - vLm;', emissive: 'totalEmissiveRadiance += vec3(1., .8, .52) * vLm * (.02 + uNight * 16.);' });
      const d = new THREE.Object3D();
      chunked(lamps, 240, L => { const m = new THREE.InstancedMesh(geo, mat, L.length); L.forEach((l, i) => { d.position.set(l.x, l.y, l.z); d.rotation.set(0, l.yaw, 0); d.updateMatrix(); m.setMatrixAt(i, d.matrix); }); m.castShadow = m.receiveShadow = true; m.computeBoundingSphere(); scene.add(m); });
      // night only: a halo round each head and a pool of light on the road. Both are quads collapsed onto their anchor point and
      // opened in the vertex shader, so the depth/normal passes never see them.
      const pos = [], aQ = [], aN = [], idx = []; let n = 0;
      for (const l of lamps) { const c = Math.cos(l.yaw), s = Math.sin(l.yaw), hx = l.x + s * (hz - .22), hzz = l.z + c * (hz - .22), px = lerp(hx, l.rx, .8), pz = lerp(hzz, l.rz, .8), e = 1.5,
          nn = nrm3(hAt(px - e, pz) - hAt(px + e, pz), 2 * e, hAt(px, pz - e) - hAt(px, pz + e));
        for (const kind of [0, 1]) { const A = kind ? [px, hAt(px, pz) + .27, pz] : [hx, l.y + hy - .06, hzz]; for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { pos.push(...A); aQ.push(u, v, kind); aN.push(...nn); } idx.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; } }
      const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); gg.setAttribute('aQ', new THREE.Float32BufferAttribute(aQ, 3)); gg.setAttribute('aN', new THREE.Float32BufferAttribute(aN, 3)); gg.setIndex(idx);
      const glow = new THREE.Mesh(gg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -30, uniforms: { uNight: U.uNight },
        vertexShader: `attribute vec3 aQ, aN; varying vec3 vQ; void main() { vQ = aQ; vec3 p = position;
          if (aQ.z < .5) { vec4 mv = viewMatrix * vec4(p, 1.); mv.xy += aQ.xy * 2.4; gl_Position = projectionMatrix * mv; }
          else { vec3 t = normalize(cross(aN, vec3(0., 0., 1.))), b = cross(aN, t); p += (t * aQ.x + b * aQ.y) * 8.5; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.); } }`,
        fragmentShader: `uniform float uNight; varying vec3 vQ; void main() { float r = length(vQ.xy); if (r > 1.) discard; vec3 c = vec3(1., .74, .42);
          float a = vQ.z < .5 ? (.03 / (r * r + .01) - .03) * .45 * (1. - r) : pow(1. - r, 2.) * .55; gl_FragColor = vec4(c * a * uNight, 1.); }` }));
      glow.frustumCulled = false; glow.visible = false; glow.renderOrder = 3; scene.add(glow); PROPS.glow = glow; } }

  // ---- parked cars in the real (OSM) car parks: bays along the aisles, otherwise along the longest edge ----
  { const cars = [], ok = (x, z, P) => inPoly(P, x, z) && inNear(x, z);
    const tryBay = (x, z, dx, dz, P, seed) => { // (dx,dz) = the way the car points
      const cx = [x + dx * 2.2, x - dx * 2.2], cz = [z + dz * 2.2, z - dz * 2.2]; if (!ok(x, z, P) || !ok(cx[0], cz[0], P) || !ok(cx[1], cz[1], P)) return;
      if (roadGap(x, z, -1) < 1.25 || roadGap(cx[0], cz[0], -1) < .5 || roadGap(cx[1], cz[1], -1) < .5 || bldDist(x, z, 4) < 1.4 || bldDist(cx[0], cz[0], 3) < .4 || bldDist(cx[1], cz[1], 3) < .4) return;
      for (const c of cars) { const ex = c.x - x, ez = c.z - z; if (ex * ex + ez * ez < 30) { const al = Math.abs(ex * dx + ez * dz), ac = Math.abs(-ex * dz + ez * dx); if (al < 4.7 && ac < 2.35) return; } }
      if (hash(seed) > .58) { cars.push({ x, z, dx, dz, skip: true }); return; }   // an empty bay still keeps its neighbours apart
      const fl = hash(seed * 1.7) < .5 ? 1 : -1; cars.push({ x, z, dx: dx * fl, dz: dz * fl, seed }); };
    W.areas.forEach((a, ai) => { if (a.k !== 'parking') return; const P = a.p; let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
      let aisle = false; const before = cars.length;
      roads.forEach(r => { if (r.kind !== 0) return; let acc = 1.3;
        for (let i = 1; i < r.s.length; i++) { const q = r.s[i], p = r.s[i - 1]; if (q.x < x0 || q.x > x1 || q.z < z0 || q.z > z1 || !inPoly(P, q.x, q.z)) continue; aisle = true; const l = q.d - p.d;
          while (acc < l) { const t = acc / l, x = lerp(p.x, q.x, t), z = lerp(p.z, q.z, t); for (const side of [-1, 1]) { const o = r.w / 2 + 2.55; tryBay(x + q.nx * side * o, z + q.nz * side * o, q.nx * side, q.nz * side, P, ai * 31.7 + cars.length * 1.31 + side); } acc += 2.55; } acc -= l; } });
      if (!aisle || cars.length === before) { let bi = 0, bl = 0; for (let i = 0; i < P.length - 1; i++) { const l = Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]); if (l > bl) { bl = l; bi = i; } }
        const p = P[bi], q = P[bi + 1], tx = (q[0] - p[0]) / bl, tz = (q[1] - p[1]) / bl; for (const sgn of [1, -1]) { const nx = -tz * sgn, nz = tx * sgn; if (!inPoly(P, (p[0] + q[0]) / 2 + nx * 2.8, (p[1] + q[1]) / 2 + nz * 2.8)) continue;
          for (let d = 1.6; d < bl - 1.4; d += 2.6) tryBay(p[0] + tx * d + nx * 2.75, p[1] + tz * d + nz * 2.75, nx, nz, P, ai * 17.3 + d); break; } } });
    const real = cars.filter(c => !c.skip);
    if (real.length) { const shell = lv => { const parts = [carShell(lv)]; if (lv) for (const [sx, zi] of [[-1, 0], [1, 0], [-1, 1], [1, 1]]) { const w = wheelGeo(lv > 1 ? 10 : 6, 6, 7, CAR.zw[zi], true); if (sx < 0) w.rotateY(Math.PI); w.translate(sx * CAR.tx, CAR.yw, CAR.zw[zi]); parts.push(w); } return mergeGeometries(parts); };
      const geos = [shell(2), shell(1), shell(0)], mat = carMaterial(ctx, '#ffffff'), PAL = ['#e9e9e6', '#e9e9e6', '#dcdcd8', '#b4b8bd', '#b4b8bd', '#74787d', '#5b5f66', '#17181b', '#17181b', '#1d2f52', '#7d1719', '#39493f', '#c2b394', '#2b4a78', '#8b8f94'];
      const m4 = new THREE.Matrix4(), X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3(), col = new THREE.Color();
      for (const c of real) c.y = hAt(c.x, c.z);
      chunked(real, 130, L => { const grp = { ...bounds(L), lod: [], cur: -1 };
        for (const geo of geos) { const m = new THREE.InstancedMesh(geo, mat, L.length);
          L.forEach((c, i) => { const j = (hash(c.seed * 3.3) - .5) * .09, cs = Math.cos(j), sn = Math.sin(j), fx = c.dx * cs - c.dz * sn, fz = c.dx * sn + c.dz * cs, ox = c.x + c.dx * (hash(c.seed * 5.1) - .5) * .5, oz = c.z + c.dz * (hash(c.seed * 5.1) - .5) * .5;
            // sit on the ground: heights under the axles and the two sides give the frame
            const hf = hAt(ox + fx * 1.3, oz + fz * 1.3), hb = hAt(ox - fx * 1.3, oz - fz * 1.3), hl = hAt(ox + fz * .75, oz - fx * .75), hr = hAt(ox - fz * .75, oz + fx * .75);
            Z.set(-fx * 2.6, hb - hf, -fz * 2.6).normalize(); X.set(-fz * 1.5, hr - hl, fx * 1.5).normalize(); Y.crossVectors(Z, X).normalize(); X.crossVectors(Y, Z);
            X.multiplyScalar(.97 + hash(c.seed * 2.3) * .06); Y.multiplyScalar(.96 + Math.pow(hash(c.seed * 4.9), 2) * .16); Z.multiplyScalar(.93 + hash(c.seed * 6.1) * .14);
            m4.makeBasis(X, Y, Z).setPosition(ox, (hf + hb + hl + hr) / 4 + .05, oz); m.setMatrixAt(i, m4); col.set(PAL[(hash(c.seed * 9.7) * PAL.length) | 0]); m.setColorAt(i, col); });
          m.castShadow = m.receiveShadow = true; m.computeBoundingSphere(); m.visible = false; scene.add(m); grp.lod.push(m); }
        PROPS.groups.push(grp); }); } }

  // ---- unmown verges: tufts of long grass (real blades, a few flower heads) hugging the edges of the country roads ----
  { const G = new Geo(), R = rng(21), up = .75;
    for (let b = 0; b < 9; b++) { const a = b / 9 * 6.2832 + R() * .8, lean = .2 + R() * .5, h = .11 + R() * .2, w = .014 + R() * .008, ca = Math.cos(a), sa = Math.sin(a), ox = ca * .24 * R(), oz = sa * .24 * R(), px = -sa * w, pz = ca * w, sh = .8 + R() * .35;
      const n = nrm3(ca * (1 - up), up, sa * (1 - up)), at = t => [ox + ca * lean * t * t * h * 2.2, h * t, oz + sa * lean * t * t * h * 2.2], c0 = [.13 * sh, .2 * sh, .045 * sh], c1 = [.2 * sh, .29 * sh, .07 * sh], c2 = [.33 * sh, .4 * sh, .13 * sh];
      const m = at(.55), t = at(1), i0 = G.v(ox - px, -.03, oz - pz, ...n, ...c0), i1 = G.v(ox + px, -.03, oz + pz, ...n, ...c0), i2 = G.v(m[0] - px * .7, m[1], m[2] - pz * .7, ...n, ...c1, 0, .55), i3 = G.v(m[0] + px * .7, m[1], m[2] + pz * .7, ...n, ...c1, 0, .55), i4 = G.v(t[0], t[1], t[2], ...n, ...c2, 0, 1);
      G.quad(i0, i1, i3, i2); G.tri(i2, i3, i4); }
    for (let f = 0; f < 1; f++) { const x = (R() - .5) * .2, z = (R() - .5) * .2, y = .27, s = .035; const i = [[-s, 0, 0], [0, 0, s], [s, 0, 0], [0, 0, -s]].map(o => G.v(x + o[0], y, z + o[2], 0, 1, 0, 1, 1, 1, 1, 1)); G.quad(i[0], i[1], i[2], i[3]); }   // uv.x = 1: flower head
    const geo = G.build(.1); geo.deleteAttribute('aCard');
    const mat = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .9, side: THREE.DoubleSide }), 'verge', { vDecl: 'varying float vFl;',
      vert: `vFl = 0.;
      #ifdef USE_INSTANCING
        vec3 gO = instanceMatrix[3].xyz; float gH = fract(sin(dot(gO.xz, vec2(12.9898, 78.233))) * 43758.5453), gD = distance(gO, cameraPosition);
        transformed *= 1. - smoothstep(38., 58., gD);
        transformed.xz += (vec2(sin(uTime * 1.7 + gO.x * .6 + gO.z * .4), cos(uTime * 1.3 + gO.z * .7)) * .035 + vec2(sin(uTime * 4.1 + gO.x * 2.3), 0.) * .012) * uv.y * uv.y;
        if (uv.x > .5) { vFl = 1. + floor(gH * 40.); if (gH > .3) transformed = vec3(0.); }
      #endif`,
      vColor: 'if (uv.x > .5) vColor.rgb = vec3(1.);', fDecl: 'varying float vFl;',
      color: `if (vFl > .5) diffuseColor.rgb = vFl < 5.5 ? vec3(.9, .9, .86) : vFl < 9.5 ? vec3(.9, .72, .06) : vFl < 11.5 ? vec3(.5, .3, .75) : vec3(.9, .9, .86);
        else diffuseColor.rgb *= .7 + .6 * texture2D(tNoise, vWp.xz / 23.).r;` });
    const bad = W.areas.filter(a => /^(parking|industrial|farmyard|quarry|railway|water|playground|pitch|residential)$/.test(a.k)).map(a => { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of a.p) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); } return { P: a.p, x0, x1, z0, z1, hard: a.k !== 'residential' }; });
    const tufts = []; let seed = 1;
    roads.forEach((r, ri) => { if (r.kind === 2 || r.rb || r.k === 'raceway') return; const hw = r.w / 2;
      for (let i = 0; i < r.s.length - 1; i++) { const q = r.s[i], q2 = r.s[i + 1]; if (!inNear(q.x, q.z)) continue; const built = bldDist(q.x, q.z, 27) < 27; if (built && r.main) continue;
        for (const side of [-1, 1]) for (let k = 0; k < (built ? 3 : 9); k++) { const t = hash(seed++ * 1.37), o = hw + .12 + Math.pow(hash(seed * 2.11), 1.6) * 1.5, x = lerp(q.x, q2.x, t) + q.nx * side * o, z = lerp(q.z, q2.z, t) + q.nz * side * o;
          if (roadGap(x, z, ri) < .5 || bad.some(b => b.hard && x > b.x0 && x < b.x1 && z > b.z0 && z < b.z1 && inPoly(b.P, x, z)) || (built && bldDist(x, z, 2) < .5)) continue;
          tufts.push({ x, z, y: hAt(x, z), s: (.8 + hash(seed * 3.3) * .7) * (1.1 - .25 * (o - hw)), r: hash(seed * 5.7) }); } } });
    const d = new THREE.Object3D(), col = new THREE.Color();     chunked(tufts, 48, L => { const m = new THREE.InstancedMesh(geo, mat, L.length);
      L.forEach((t, i) => { d.position.set(t.x, t.y, t.z); d.rotation.set(0, t.r * 6.2832, 0); d.scale.set(t.s, t.s * (.8 + t.r * .5), t.s); d.updateMatrix(); m.setMatrixAt(i, d.matrix); col.setHSL(.15 + hash(t.r * 7) * .1, .45, .52 + hash(t.r * 3) * .2); m.setColorAt(i, col); });
      m.receiveShadow = true; m.castShadow = false; m.computeBoundingSphere(); m.visible = false; scene.add(m); PROPS.verge.push({ ...bounds(L), m, on: false }); }); }
}
function updateProps(ctx, state) { const cam = ctx.camera, p = cam.position, f = Math.max(.8, Math.tan(cam.fov * Math.PI / 360) / .6);
  if (PROPS.glow) PROPS.glow.visible = state.night > .02;
  for (const c of PROPS.verge) { const on = Math.hypot(Math.max(c.x0 - p.x, 0, p.x - c.x1), Math.max(0, Math.abs(p.y - c.y) - 4), Math.max(c.z0 - p.z, 0, p.z - c.z1)) < 60; if (on !== c.on) c.m.visible = c.on = on; }
  for (const c of PROPS.groups) { const dist = Math.hypot(Math.max(c.x0 - p.x, 0, p.x - c.x1), Math.max(0, Math.abs(p.y - c.y) - 6), Math.max(c.z0 - p.z, 0, p.z - c.z1)), lod = dist < 40 / f ? 0 : dist < 105 / f ? 1 : 2;
    if (lod !== c.cur) { c.cur = lod; c.lod.forEach((m, l) => m.visible = l === lod); } } }

// called every frame: dt seconds, t seconds since start, state = { cam: 'drive'|'chase'|'aerial', speed (m/s), s (m along route), night (0..1) }
export function update(ctx, dt, t, state) { updateTrees(ctx); updateCar(ctx, dt, state); updateProps(ctx, state); }
