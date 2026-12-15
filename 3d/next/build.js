// Pure geometry for the tiled world: turns one baked tile (tools/next-bake-tiles.mjs) + the area-wide road graph into typed arrays.
// No imports and no DOM: the same file runs in the tile worker (tile-worker.js), on the main thread (fallback, and for the
// road list the traffic analysis reads) and in Node (the bake uses it to work out the road height under every route vertex).
// world.js owns loading/unloading and wraps the arrays into meshes; main.js owns materials, light and the frame loop.
//
// Tile contract (what keeps borders seamless):
//  - heights come on a 5 m lattice with a 45 m margin around the 500 m tile, cut from ONE global lattice, so two neighbours
//    see identical numbers in the overlap; the low-pass "road surface" (±30 m support) and the terrain shaping are therefore
//    identical on both sides of a border;
//  - roads are not cut: a tile gets every way that comes near it, whole, and resamples it exactly like its neighbour does;
//    each 2.5 m ribbon segment, marking, pavement piece, hedge piece, tree and building is then drawn by exactly one tile
//    (the one that contains its midpoint / centroid);
//  - on sides without a baked neighbour (the outer edge of the corridor) the terrain melts into the coarse 100 m grid.

export const TILE = 500, HSTEP = 5, HMARGIN = 45, HN = (TILE + 2 * HMARGIN) / HSTEP + 1, FN = TILE / 2.5 + 1;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const hash2 = (x, z) => hash(x * 12.9898 + z * 78.233);
const lin = v => v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4);
const C = h => { const n = parseInt(h.slice(1), 16); return [lin((n >> 16 & 255) / 255), lin((n >> 8 & 255) / 255), lin((n & 255) / 255)]; };   // sRGB hex -> linear, like THREE.Color
const mixC = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
export const tri = (g, x, z) => { const fx = clamp((x - g.x0) / g.step, 0, g.nx - 1.0001), fz = clamp((z - g.z0) / g.step, 0, g.nz - 1.0001);
  const i = fx | 0, j = fz | 0, u = fx - i, v = fz - j, k = j * g.nx + i, a = g.h[k], b = g.h[k + 1], c = g.h[k + g.nx], d = g.h[k + g.nx + 1];
  return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d); };

// growable triangle soup with optional per-vertex extras; out() gives transferable typed arrays
class Soup {
  constructor(extra = {}) { this.p = []; this.n = []; this.c = []; this.x = {}; this.xs = extra; for (const k in extra) this.x[k] = []; }
  v(x, y, z, col, nrm, ex) { this.p.push(x, y, z); this.c.push(col[0], col[1], col[2]); if (nrm) this.n.push(nrm[0], nrm[1], nrm[2]); else this.n.push(0, 0, 0); for (const k in this.xs) { const a = ex && ex[k]; for (let i = 0; i < this.xs[k]; i++) this.x[k].push(a ? a[i] : 0); } }
  tri(a, b, c, col, nrm, ex) { this.v(a[0], a[1], a[2], col, nrm && nrm[0], ex && ex[0]); this.v(b[0], b[1], b[2], col, nrm && nrm[1], ex && ex[1]); this.v(c[0], c[1], c[2], col, nrm && nrm[2], ex && ex[2]); }
  quad(a, b, c, d, col, nrm, ex) { this.tri(a, b, c, col, nrm && [nrm[0], nrm[1], nrm[2]], ex && [ex[0], ex[1], ex[2]]); this.tri(a, c, d, col, nrm && [nrm[0], nrm[2], nrm[3]], ex && [ex[0], ex[2], ex[3]]); }
  out(flat) { const o = { position: new Float32Array(this.p), color: new Float32Array(this.c), normal: new Float32Array(this.n) }; for (const k in this.xs) o[k] = new Float32Array(this.x[k]);
    if (flat) { const p = o.position, n = o.normal; for (let i = 0; i < p.length; i += 9) { const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2], bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx; const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l; for (let k = 0; k < 9; k += 3) { n[i + k] = nx; n[i + k + 1] = ny; n[i + k + 2] = nz; } } }
    return o; }
}
// ear clipping of a simple polygon (building outlines): [[x, z], …] -> index triples
function earcut(P) { const n = P.length, out = []; if (n < 3) return out; let A = 0; for (let i = 0; i < n; i++) { const p = P[i], q = P[(i + 1) % n]; A += p[0] * q[1] - q[0] * p[1]; }
  const V = []; for (let i = 0; i < n; i++) V.push(A > 0 ? i : n - 1 - i);
  const cr = (a, b, c) => (P[b][0] - P[a][0]) * (P[c][1] - P[a][1]) - (P[b][1] - P[a][1]) * (P[c][0] - P[a][0]);
  const inside = (a, b, c, p) => cr(a, b, p) >= -1e-9 && cr(b, c, p) >= -1e-9 && cr(c, a, p) >= -1e-9;
  let guard = 0; while (V.length > 3 && guard++ < 20000) { let cut = false;
    for (let i = 0; i < V.length; i++) { const a = V[(i + V.length - 1) % V.length], b = V[i], c = V[(i + 1) % V.length]; if (cr(a, b, c) <= 1e-9) continue; let ok = true;
      for (let k = 0; k < V.length; k++) { const p = V[k]; if (p === a || p === b || p === c) continue; if (P[p][0] === P[a][0] && P[p][1] === P[a][1] || P[p][0] === P[b][0] && P[p][1] === P[b][1] || P[p][0] === P[c][0] && P[p][1] === P[c][1]) continue; if (inside(a, b, c, p)) { ok = false; break; } }
      if (ok) { out.push([a, b, c]); V.splice(i, 1); cut = true; break; } }
    if (!cut) { let bi = 0, ba = 1e18; for (let i = 0; i < V.length; i++) { const a = Math.abs(cr(V[(i + V.length - 1) % V.length], V[i], V[(i + 1) % V.length])); if (a < ba) { ba = a; bi = i; } } V.splice(bi, 1); } }   // degenerate or self-touching: drop the flattest corner and go on
  if (V.length === 3) out.push([V[0], V[1], V[2]]); return out; }

// ---- roads: classes, widths, rounded corners, 2.5 m samples (depends only on the way itself, so every tile agrees) -------
export const WIDTH = { motorway: 10.6, trunk: 7.6, primary: 7.4, secondary: 7, tertiary: 6.4, unclassified: 5.4, residential: 5.6, living_street: 5, motorway_link: 6, trunk_link: 5.4, primary_link: 5, secondary_link: 5, tertiary_link: 4.6,
  service: 3.4, raceway: 6, track: 2.8, pedestrian: 4.5, footway: 1.7, path: 1.3, steps: 1.7, cycleway: 2.2 };
const TLMW = { 8: 10.4, 20: 8.4, 9: 6.6, 10: 4.8, 11: 3.4, 15: 2.8, 16: 2.5 };
const MAIN = { primary: 1, secondary: 1, tertiary: 1, unclassified: 1, residential: 1, living_street: 1 };
const key = p => Math.round(p[0] * 2) + ':' + Math.round(p[1] * 2);
export function prepRoad(r) { if (r.s || r.skip) return r;
  if (r.area || !(r.k in WIDTH) || r.p.length < 2) { r.skip = 1; return r; }
  const mw = r.k === 'motorway';
  // width: an explicit OSM width first; else the swisstopo width class the bake matched to the way (r.tc: 8 = 10 m road, 20 = 8 m, 9 = 6 m, 10 = 4 m, 11 = 3 m,
  // 15/16 = track), widened to what tagged lanes need; else one default per OSM class
  // (a one-way way is one carriageway of a wider road: the class of the whole road says nothing about it unless it is a narrow class)
  const tcw = !mw && !r.rb && !/_link$/.test(r.k) && TLMW[r.tc] && (MAIN[r.k] || r.k === 'trunk' || r.k === 'service') && !(r.oneway && r.tc !== 10 && r.tc !== 11 && r.tc !== 15 && r.tc !== 16) ? TLMW[r.tc] : 0, ln = r.lanes >= 2 ? r.lanes : 0;
  r.w = r.w && r.w < 14 && !mw ? r.w : mw ? Math.max(2, r.lanes || 2) * 3.65 + 3.3 : r.rb ? 6.5
    : tcw ? (r.k === 'service' ? Math.min(tcw, 4.8) : r.tc === 9 ? clamp(Math.max(ln * 3.3, WIDTH[r.k]), 6.3, 8) : r.tc === 20 ? clamp(ln ? ln * 3.3 : 8.4, 7.4, 10) : r.tc === 8 ? clamp(ln ? ln * 3.3 : 10.4, 9, 13.5) : r.tc === 10 ? (ln ? 5.6 : 4.8) : tcw)
    : r.oneway && (MAIN[r.k] || r.k === 'trunk') && r.lanes >= 1 ? r.lanes * 3.4 + .7 : r.lanes >= 2 && (MAIN[r.k] || r.k === 'trunk') ? Math.max(WIDTH[r.k], r.lanes * 3.3) : r.lanes >= 2 && /_link$/.test(r.k) ? r.lanes * 3.5 + 1.5 : r.lanes === 1 && MAIN[r.k] ? Math.min(WIDTH[r.k], 4.2) : WIDTH[r.k];
  // centre line: only where two lanes are tagged, or on a through road of the 6 m class or wider (no class known: wide enough by its default); never with lane_markings=no,
  // never on a 4 m-class road without lanes=2
  { const t = r.t || {}, thru = /^(trunk|primary|secondary|tertiary)$/.test(r.k), wide = r.tc ? r.tc === 9 || r.tc === 20 || r.tc === 8 : r.w >= 6.2;
    r.cl = !mw && !r.rb && !r.oneway && t.lane_markings !== 'no' && r.lanes !== 1 && (r.lanes >= 2 ? thru || r.k === 'unclassified' || r.k === 'residential' : thru && wide) && r.w >= 5.2 ? 1 : 0; }
  r.kind = r.k === 'track' || r.k === 'path' ? 1 : /footway|pedestrian|steps|cycleway/.test(r.k) ? 2 : 0; r.drive = r.kind === 0; r.main = !!MAIN[r.k]; r.struct = r.sh ? (r.bridge ? 1 : 2) : 0;   // 1 = bridge deck, 2 = tunnel / underpass (drawn as an open cutting)
  // round the corners; u = position along the original polyline in node units (to carry per-node values to the samples)
  const P = r.p, Q = [[P[0][0], P[0][1], 0]];
  for (let i = 1; i < P.length - 1; i++) { const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]); if (la < .01 || lc < .01) continue;
    const rr = Math.min(7, la * .45, lc * .45), p0 = [b[0] + (a[0] - b[0]) * rr / la, b[1] + (a[1] - b[1]) * rr / la], p2 = [b[0] + (c[0] - b[0]) * rr / lc, b[1] + (c[1] - b[1]) * rr / lc], u0 = i - rr / la, u2 = i + rr / lc;
    for (let k = 0; k <= 5; k++) { const t = k / 5, u = 1 - t; Q.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1], t <= .5 ? lerp(u0, i, t * 2) : lerp(i, u2, t * 2 - 1)]); } }
  Q.push([P[P.length - 1][0], P[P.length - 1][1], P.length - 1]);
  const R = [Q[0]]; let acc = 0; const STEP = 2.5;
  for (let i = 1; i < Q.length; i++) { let a = Q[i - 1]; const b = Q[i]; let l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (acc + l >= STEP) { const t = (STEP - acc) / l; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; R.push(a); l = Math.hypot(b[0] - a[0], b[1] - a[1]); acc = 0; } acc += l; }
  const e = Q[Q.length - 1], la = R[R.length - 1]; if (Math.hypot(e[0] - la[0], e[1] - la[1]) > .6 || R.length < 2) R.push(e); else R[R.length - 1] = e;
  const pw = (a, u) => { const U = u * 1000; if (U <= a[0]) return a[1] / 100; let k = 2; while (k < a.length - 2 && a[k] < U) k += 2; if (U >= a[k]) return a[k + 1] / 100; const f = (U - a[k - 2]) / ((a[k] - a[k - 2]) || 1); return (a[k - 1] + (a[k + 1] - a[k - 1]) * f) / 100; };   // piecewise-linear [u * 1000, cm, …]
  const run = (R, u) => { const U = u * 1000; for (const a of R) if (U >= a[0] - 1 && U <= a[a.length - 2] + 1) return pw(a, u); return undefined; };   // runs of absolute heights: only where one covers this position
  const nv = (arr, u) => { const i = clamp(Math.floor(u), 0, arr.length - 2), f = clamp(u - i, 0, 1); return (arr[i] + (arr[i + 1] - arr[i]) * f) / 100; };
  let d = 0; r.s = R.map((p, i) => { const a = R[Math.max(0, i - 1)], b = R[Math.min(R.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l; if (i) d += Math.hypot(p[0] - R[i - 1][0], p[1] - R[i - 1][1]);
    return { x: p[0], z: p[1], tx, tz, nx: -tz, nz: tx, d, yo: r.yo ? pw(r.yo, p[2]) : 0, ab: r.sh ? nv(r.sh, p[2]) : r.ab ? run(r.ab, p[2]) : undefined }; });   // n = right-hand side of travel; yo = offset above the smoothed ground (ramps up to bridges); ab = absolute height where the road does not follow the ground (deck of a structure, last metres before one)
  r.len = d;
  r.nd = P.map(() => 0); { const bu = P.map(() => 1e9); R.forEach((p, k) => { const i = clamp(Math.round(p[2]), 0, P.length - 1), e = Math.abs(p[2] - i); if (e < bu[i]) { bu[i] = e; r.nd[i] = r.s[k].d; } }); }   // arc position of every node of the way
  return r; }
// a point of the sampled centreline at arc position d (interpolated)
const sAt = (r, d) => { const S = r.s; d = clamp(d, 0, r.len); let i = Math.min(S.length - 2, Math.floor(d / 2.5)); while (i > 0 && S[i].d > d) i--; while (i < S.length - 2 && S[i + 1].d < d) i++;
  const a = S[i], b = S[i + 1], f = clamp((d - a.d) / ((b.d - a.d) || 1), 0, 1); let nx = a.nx + (b.nx - a.nx) * f, nz = a.nz + (b.nz - a.nz) * f; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
  return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, nx, nz, tx: nz, tz: -nx, q: f < .5 ? a : b, d }; };
// Height of a road surface on the smoothed ground hS at (x, z), beside the centreline sample (sx, sz) with tangent (tx, tz).
// A road is LEVEL across: every point of a cross-section takes the height of the centre line (hS is asked at the point's projection onto the
// centre line, so it also runs smoothly between two samples). Sampling hS at each edge instead made a road on a hillside lean with the hill.
// At a junction the roads that join take the surface of the through road there, weight jw (jd = its change per metre along the road):
// (jx, jz) + u * (jtx, jtz) is the through road's centre line; jtx = jtz = 0 means "the smoothed ground itself" (roundabouts).
export const levelY = (hS, sx, sz, tx, tz, jw, jd, jx, jz, jtx, jtz, x, z) => { const t = (x - sx) * tx + (z - sz) * tz, w = clamp(jw + jd * t, 0, 1), own = w < 1 ? hS(sx + tx * t, sz + tz * t) : 0; if (w <= 0) return own;
  let dom; if (!jtx && !jtz) dom = hS(x, z); else { const u = (x - jx) * jtx + (z - jz) * jtz; dom = hS(jx + jtx * u, jz + jtz * u); } return w >= 1 ? dom : lerp(own, dom, w); };
export const roadY = (hS, q, x, z) => { const j = q.j; return j ? levelY(hS, q.x, q.z, q.tx, q.tz, q.jw, q.jd, j.x, j.z, j.tx, j.tz, x, z) : levelY(hS, q.x, q.z, q.tx, q.tz, 0, 0, 0, 0, 0, 0, x, z); };
const svcMinor = r => r.k === 'service' && /^(driveway|parking_aisle|drive-through|emergency_access)$/.test((r.t || {}).service || '');

// ---- tile file: [u32 json length][json][pad to 2][int16 row-delta heights, HN x HN, (h - 300 m) * 50] ----------------------
export function decodeTile(buf) { const dv = new DataView(buf), n = dv.getUint32(0, true), T = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), off = 4 + n + (n & 1), H = new Float32Array(HN * HN);
  let q = 0; for (let i = 0; i < HN * HN; i++) { q = (q + dv.getInt16(off + i * 2, true)) & 65535; H[i] = q / 50 + 300; }
  const ox = Math.round(T.x0 * 100), oz = Math.round(T.z0 * 100), pts = a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([(ox + a[i]) / 100, (oz + a[i + 1]) / 100]); return o; };
  T.H = H; T.mid = { x0: T.x0 - 100, z0: T.z0 - 100, step: 100, nx: 8, nz: 8, h: Float32Array.from(T.mid, v => v / 100) };
  T.bl = T.bl.map(b => ({ own: b[0], lv: b[1], h: b[2], kind: b[3], roof: b[4], p: pts(b[5]), x: b[6] || {} })); T.ar = T.ar.map(a => ({ k: a[0], fi: a[1], p: pts(a[2]), h: (a[3] || []).map(pts) }));
  T.tr = pts(T.tr); T.cr = pts(T.cr); T.mr = pts(T.mr); T.hg = T.hg.map(pts); T.wl = T.wl.map(pts); T.fc = (T.fc || []).map(pts); T.sh = (T.sh || []).map(q => ({ x: (ox + q[0]) / 100, z: (oz + q[1]) / 100, k: q[2] })); return T; }

// ---- one tile -----------------------------------------------------------------------------------------------------------
// T: decoded tile; roadOf(i): graph road i; opts.meshes === false: heights and queries only (bake)
export function buildTile(T, roadOf, opts = {}) {
  const t0 = Date.now(), x0 = T.x0, z0 = T.z0, x1 = x0 + TILE, z1 = z0 + TILE, out = { a: T.a, b: T.b, x0, z0 };
  const own = (x, z) => x >= x0 && x < x1 && z >= z0 && z < z1, near = (x, z, m) => x >= x0 - m && x <= x1 + m && z >= z0 - m && z <= z1 + m;

  // ---- heights ---------------------------------------------------------------------------------------------------------
  const G0 = { x0: x0 - HMARGIN, z0: z0 - HMARGIN, step: HSTEP, nx: HN, nz: HN, h: T.H }, MID = T.mid, nb = T.nb;
  // distance to the nearest ground that no baked tile covers (neighbour bits: 0 NW, 1 N, 2 NE, 3 W, 4 E, 5 SW, 6 S, 7 SE)
  const miss = []; { let k = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if (!a && !b) continue; if (!(nb >> k & 1)) miss.push([x0 + a * TILE, z0 + b * TILE]); k++; } }
  const edge = miss.length ? (x, z) => { let e = 1e9; for (const m of miss) { const dx = Math.max(m[0] - x, 0, x - m[0] - TILE), dz = Math.max(m[1] - z, 0, z - m[1] - TILE), d = Math.hypot(dx, dz); if (d < e) e = d; } return e; } : () => 1e9;
  if (miss.length) for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) { const x = G0.x0 + i * HSTEP, z = G0.z0 + j * HSTEP, e = edge(x, z); if (e < 90) G0.h[j * HN + i] = lerp(tri(MID, x, z), G0.h[j * HN + i], sstep(25, 90, e)); }
  // a low-pass copy of the terrain: the surface roads are laid on (real roads are graded, they do not follow every bump of the lidar)
  const GS = { ...G0, h: Float32Array.from(G0.h) };
  for (let pass = 0; pass < 3; pass++) { const src = Float32Array.from(GS.h), R = 2, tmp = new Float32Array(src.length);
    for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) { let a = 0; for (let k = -R; k <= R; k++) a += src[j * HN + clamp(i + k, 0, HN - 1)]; tmp[j * HN + i] = a / (2 * R + 1); }
    for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) { let a = 0; for (let k = -R; k <= R; k++) a += tmp[clamp(j + k, 0, HN - 1) * HN + i]; GS.h[j * HN + i] = a / (2 * R + 1); } }
  const hS = miss.length ? (x, z) => { const e = edge(x, z); return e >= 60 ? tri(GS, x, z) : lerp(tri(G0, x, z), tri(GS, x, z), sstep(20, 60, e)); } : (x, z) => tri(GS, x, z);
  // the drawn terrain: twice as fine (2.5 m), one extra ring so normals at the border match the neighbour's
  const G = { x0: x0 - 2.5, z0: z0 - 2.5, step: 2.5, nx: FN + 2, nz: FN + 2 }; G.h = new Float32Array(G.nx * G.nz);
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) G.h[j * G.nx + i] = tri(G0, G.x0 + i * 2.5, G.z0 + j * 2.5);

  // ---- roads near this tile ----------------------------------------------------------------------------------------------
  const roads = []; for (const i of T.r) { const r = prepRoad(roadOf(i)); if (!r.skip) roads.push(r); }
  const nodeUse = new Map(); for (const r of roads) if (r.drive) r.p.forEach((p, i) => { const k = key(p); nodeUse.set(k, (nodeUse.get(k) || 0) + (i === 0 || i === r.p.length - 1 ? 1 : 2)); });
  // level cross-sections (see levelY). Round a junction of real roads every arm melts back into the smoothed ground over ~14 m: there all arms ask the
  // same surface, so they meet without a step whatever their angles (a junction on a slope keeps the slope). Where only a driveway or a track joins,
  // the road it joins stays level and the minor one takes that road's surface at its mouth. A roundabout ring follows the smoothed ground throughout.
  { const RAW = { x: 0, z: 0, tx: 0, tz: 0 }, at = new Map();
    for (const r of roads) { for (const q of r.s) { q.jw = r.rb ? 1 : 0; q.jd = 0; q.j = r.rb ? RAW : null; } if (!(r.kind === 0 || r.k === 'track')) continue;
      r.p.forEach((p, i) => { const k = key(p); let a = at.get(k); if (!a) at.set(k, a = []); a.push({ r, i, thru: i > 0 && i < r.p.length - 1 ? 1 : 0, real: r.drive && !svcMinor(r) }); }); }
    for (const a of at.values()) { let use = 0, realUse = 0, hw = 0; for (const e of a) { use += e.thru ? 2 : 1; if (e.real) { realUse += e.thru ? 2 : 1; hw = Math.max(hw, e.r.w / 2); } } if (use < 3) continue;
      const raw = realUse >= 3 || a.some(e => e.r.rb), dom = raw ? null : a.slice().sort((e, f) => (f.real - e.real) || (f.thru - e.thru) || (f.r.w - e.r.w) || (f.r.len - e.r.len) || (e.r.p[0][0] - f.r.p[0][0]) || (e.r.p[0][1] - f.r.p[0][1]))[0];
      let J = RAW; if (dom) { const c = sAt(dom.r, dom.r.nd[dom.i]); J = { x: c.x, z: c.z, tx: c.tx, tz: c.tz }; hw = dom.r.w / 2; }
      const R0 = hw + 2, R1 = R0 + 14;
      for (const e of a) { if (e === dom || e.r.rb || dom && e.real) continue; const d0 = e.r.nd[e.i]; for (const q of e.r.s) { const dd = Math.abs(q.d - d0); if (dd >= R1) continue; const w = 1 - sstep(R0, R1, dd); if (w > q.jw) { q.jw = w; q.j = J; } } } }
    for (const r of roads) { const S = r.s; S.forEach((q, i) => { const a = S[Math.max(0, i - 1)], b = S[Math.min(S.length - 1, i + 1)]; q.jd = (b.jw - a.jw) / ((b.d - a.d) || 1); }); } }
  // spatial index of the drivable samples within 30 m of the tile: typed arrays, so the main thread can ask the same questions
  const QM = 30, QC = 10, qn = Math.ceil((TILE + 2 * QM) / QC), sx = [], sz = [], shw = [], sfl = [], sy = [], sri = [], si = [], cells = Array.from({ length: qn * qn }, () => []), sL = [[], [], [], [], [], [], [], []];   // sL: tangent (2), junction weight + slope, through-road line (4): what levelY needs
  roads.forEach((r, ri) => { if (!r.drive) return; const fl = (r.struct === 1 ? 1 : 0) | (r.struct === 2 ? 2 : 0) | (r.main || r.rb || r.k === 'raceway' ? 4 : 0) | (r.main || r.k === 'service' ? 8 : 0);   // + 16: this sample has an absolute height
    r.s.forEach((q, i) => { if (!near(q.x, q.z, QM - .01)) return; const k = Math.floor((q.z - z0 + QM) / QC) * qn + Math.floor((q.x - x0 + QM) / QC); cells[k].push(sx.length); sx.push(q.x); sz.push(q.z); shw.push(r.w / 2); sfl.push(q.ab === undefined ? fl : fl | 16); sy.push(q.ab === undefined ? q.yo : q.ab); sri.push(ri); si.push(i); const j = q.j || { x: 0, z: 0, tx: 0, tz: 0 }; [q.tx, q.tz, q.jw, q.jd, j.x, j.z, j.tx, j.tz].forEach((v, m) => sL[m].push(v)); }); });
  const QI = { x0: x0 - QM, z0: z0 - QM, n: qn, start: new Uint32Array(qn * qn + 1), item: new Uint32Array(sx.length), sx: new Float32Array(sx), sz: new Float32Array(sz), shw: new Float32Array(shw), sfl: new Uint8Array(sfl), sy: new Float32Array(sy),
    stx: new Float32Array(sL[0]), stz: new Float32Array(sL[1]), sjw: new Float32Array(sL[2]), sjd: new Float32Array(sL[3]), sjx: new Float32Array(sL[4]), sjz: new Float32Array(sL[5]), sjtx: new Float32Array(sL[6]), sjtz: new Float32Array(sL[7]) };
  { let k = 0; cells.forEach((c, i) => { QI.start[i] = k; for (const v of c) QI.item[k++] = v; }); QI.start[qn * qn] = k; }
  const yq = (q, x, z) => q.ab === undefined ? roadY(hS, q, x, z) + q.yo : q.ab;   // road surface height at (x, z) beside sample q
  // nearest drivable sample whose carriageway (+ pad) covers the point; pred(road, roadIndex) filters
  const nearRoad = (x, z, pad, pred) => { const cx = Math.floor((x - QI.x0) / QC), cz = Math.floor((z - QI.z0) / QC); let best = -1, bd = 1e9;
    for (let b = cz - 1; b <= cz + 1; b++) { if (b < 0 || b >= qn) continue; for (let a = cx - 1; a <= cx + 1; a++) { if (a < 0 || a >= qn) continue; for (let m = QI.start[b * qn + a], e = QI.start[b * qn + a + 1]; m < e; m++) { const k = QI.item[m]; if (pred && !pred(roads[sri[k]], sri[k])) continue; const d = Math.hypot(QI.sx[k] - x, QI.sz[k] - z) - QI.shw[k] - pad; if (d < bd) { bd = d; best = k; } } } }
    return bd < 0 ? best : -1; };

  // ---- shape the terrain to the carriageways: flat shoulder beside the road, then a short bank back to the natural ground ----
  // Each ground point follows the nearest road; but on a carriageway and 2.6 m (one ground cell) beside it the LOWEST road there wins, so a road that
  // passes under an embankment gets its passage (with near-vertical sides) instead of being buried. A bridge is left alone (the ground stays in the valley) except
  // where its deck lies on the ground anyway; a tunnel becomes an open cutting at the level of its portals.
  const E = new Float32Array(G.nx * G.nz).fill(1e9), EY = new Float32Array(G.nx * G.nz), EI = new Uint8Array(G.nx * G.nz), ER = new Int32Array(G.nx * G.nz).fill(-1), ES = new Int32Array(G.nx * G.nz);
  roads.forEach((r, ri) => { if (!(r.kind === 0 || r.k === 'track')) return; const hw0 = r.w / 2, S = r.s, a = S[0], b = S[S.length - 1];
    const jn = r.drive && !r.struct && !svcMinor(r) ? r.p.map((p, i) => (nodeUse.get(key(p)) || 0) >= 3 ? r.nd[i] : -1).filter(d => d >= 0) : [];   // junctions: the bell-mouth between the arms is paved, so the ground is levelled a little wider there
    const hwAt = q => { let m = 0; for (const d of jn) m = Math.max(m, 1 - Math.abs(q.d - d) / 9); return hw0 + 3.5 * Math.max(0, m); }, R = hw0 + 13, n = Math.ceil(R / 2.5);
    const cutA = r.ab && a.ab !== undefined, cutB = r.ab && b.ab !== undefined;   // this end meets a bridge deck: the ground is not built up beyond it, under the bridge
    S.forEach((q, qi) => { if (!near(q.x, q.z, R + 3)) return; if (r.struct === 1 && Math.max(tri(G0, q.x, q.z), tri(G0, q.x + q.nx * hw0, q.z + q.nz * hw0), tri(G0, q.x - q.nx * hw0, q.z - q.nz * hw0)) < q.ab - .6) return; const ci = Math.round((q.x - G.x0) / 2.5), cj = Math.round((q.z - G.z0) / 2.5);
      const hw = jn.length ? hwAt(q) : hw0;
      for (let j = Math.max(0, cj - n); j <= Math.min(G.nz - 1, cj + n); j++) for (let i = Math.max(0, ci - n); i <= Math.min(G.nx - 1, ci + n); i++) { const x = G.x0 + i * 2.5, z = G.z0 + j * 2.5, e = Math.hypot(x - q.x, z - q.z) - hw, k = j * G.nx + i; if (e >= 2.6 && (EI[k] || e >= E[k])) continue;
        if (cutA && q.d < 25 && (x - a.x) * a.tx + (z - a.z) * a.tz < -.6 || cutB && r.len - q.d < 25 && (x - b.x) * b.tx + (z - b.z) * b.tz > .6) continue;
        if (e < 2.6) { const y = yq(q, x, z); if (EI[k] && y >= EY[k]) continue; EI[k] = 1; EY[k] = y; }
        E[k] = e; ER[k] = ri; ES[k] = qi; } }); });
  for (let j = 0; j < G.nz; j++) for (let i = 0; i < G.nx; i++) { const k = j * G.nx + i, e = E[k]; if (e > 9) continue; const x = G.x0 + i * 2.5, z = G.z0 + j * 2.5;
    const v = EI[k] ? EY[k] - .03 : lerp(G.h[k], yq(roads[ER[k]].s[ES[k]], x, z) - .03, 1 - sstep(3.8, 9, e)); G.h[k] = roads[ER[k]].struct === 1 ? Math.min(G.h[k], v) : v; }   // a deck only ever cuts ground away, it never fills the valley it spans
  const hAt = (x, z) => x >= G.x0 && x <= G.x0 + (G.nx - 1) * 2.5 && z >= G.z0 && z <= G.z0 + (G.nz - 1) * 2.5 ? tri(G, x, z) : tri(G0, x, z);
  const sw = new Uint8Array((TILE + 1) * (TILE + 1)), swAt = (x, z) => { const i = Math.round(x - x0), j = Math.round(z - z0); return i >= 0 && i <= TILE && j >= 0 && j <= TILE && sw[j * (TILE + 1) + i]; };
  out.q = { G: G.h, G0: G0.h, GS: GS.h, MID: MID.h, nb, QI, sw };
  out.fn = makeQueries(out);
  if (opts.meshes === false) { out.roads = roads; out.ms = Date.now() - t0; return out; }

  { // terrain mesh: fine triangles only where the ground was shaped to a road; elsewhere one 5 m cell = two triangles (no cracks: untouched mid-points lie on the coarse edges)
    const pos = new Float32Array((FN * FN + 8 * FN) * 3), nrm = new Float32Array(pos.length), idx = [], far = (i, j) => E[(j + 1) * G.nx + i + 1] > 12, gh = (i, j) => G.h[(j + 1) * G.nx + i + 1];
    for (let j = 0; j < FN; j++) for (let i = 0; i < FN; i++) { const k = (j * FN + i) * 3; pos[k] = x0 + i * 2.5; pos[k + 1] = gh(i, j); pos[k + 2] = z0 + j * 2.5;
      const dx = gh(i + 1, j) - gh(i - 1, j), dz = gh(i, j + 1) - gh(i, j - 1), l = Math.hypot(dx, 5, dz); nrm[k] = -dx / l; nrm[k + 1] = 5 / l; nrm[k + 2] = -dz / l; }
    for (let j = 0; j < FN - 2; j += 2) for (let i = 0; i < FN - 2; i += 2) { let coarse = true; for (let b = 0; b <= 2 && coarse; b++) for (let a = 0; a <= 2; a++) if (!far(i + a, j + b)) { coarse = false; break; }
      const v = (a, b) => (j + b) * FN + i + a; if (coarse) idx.push(v(0, 0), v(0, 2), v(2, 0), v(2, 0), v(0, 2), v(2, 2)); else for (let b = 0; b < 2; b++) for (let a = 0; a < 2; a++) idx.push(v(a, b), v(a, b + 1), v(a + 1, b), v(a + 1, b), v(a, b + 1), v(a + 1, b + 1)); }
    // skirt: hides the step to a neighbour that is still shown as coarse ground
    let k = FN * FN; const ring = []; for (let i = 0; i < FN; i++) ring.push(i); for (let j = 1; j < FN; j++) ring.push(j * FN + FN - 1); for (let i = FN - 2; i >= 0; i--) ring.push((FN - 1) * FN + i); for (let j = FN - 2; j > 0; j--) ring.push(j * FN);
    const base = k; for (const v of ring) { for (const dy of [0, -12]) { pos[k * 3] = pos[v * 3]; pos[k * 3 + 1] = pos[v * 3 + 1] + dy; pos[k * 3 + 2] = pos[v * 3 + 2]; nrm[k * 3] = nrm[v * 3]; nrm[k * 3 + 1] = nrm[v * 3 + 1]; nrm[k * 3 + 2] = nrm[v * 3 + 2]; k++; } }
    for (let i = 0; i < ring.length; i++) { const a = base + i * 2, b = base + ((i + 1) % ring.length) * 2; idx.push(a, b, a + 1, b, b + 1, a + 1, a, a + 1, b, b, a + 1, b + 1); }
    out.terrain = { position: pos.slice(0, k * 3), normal: nrm.slice(0, k * 3), index: new Uint32Array(idx) }; }

  // building outlines first (their corners in a 16 m hash): roads, pavements and plots ask what stands near
  const bh = new Map(), bk = (x, z) => Math.floor(x / 16) + ':' + Math.floor(z / 16);
  const area2 = P => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const BL = [];
  for (const b0 of T.bl) { let P = b0.p.slice(); if (key(P[0]) === key(P[P.length - 1])) P.pop(); if (P.length < 3) continue; let A = area2(P); if (A < 0) { P.reverse(); A = -A; } if (A < 6) continue;
    for (const p of P) { const k = bk(p[0], p[1]); if (!bh.has(k)) bh.set(k, []); bh.get(k).push([p[0], p[1], BL.length]); } BL.push({ b0, P, A }); }
  const nearBuilding = (x, z, m) => { const cx = Math.floor(x / 16), cz = Math.floor(z / 16), n = Math.ceil(m / 16); for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const p of bh.get((cx + a) + ':' + (cz + b)) || []) if (Math.hypot(p[0] - x, p[1] - z) < m) return true; return false; };

  // ---- carriageways, paths, paint ------------------------------------------------------------------------------------------
  const ASPH = C('#77736d'), GRAVEL = C('#a59a80'), PAVE = C('#8d8b86'), STONE = C('#9b9488'), CONC = C('#a9a69e'), CONC2 = C('#8f8c85'), RAILC = C('#8e9499'), RAILC2 = C('#7b8085'), POSTW = C('#e6e5e0'), POSTB = C('#1c1c1e');
  const WHITE = C('#e9e8e2'), YELLOW = C('#e8b100');
  const RS = new Soup(), MK = new Soup(), SW = new Soup(), UP = [0, 1, 0];
  // zebra crossings: one per mapped crossing node, on the carriageway it lies on; the lines of that road stop for it
  const zebras = [], zd = new Map(); { const C0 = T.cr.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const c of C0) { const k = nearRoad(c[0], c[1], 1.5, r => r.main || r.k === 'service' || /_link$/.test(r.k) || r.k === 'trunk'); if (k < 0) continue; const ri = sri[k], r = roads[ri], q = r.s[si[k]]; if (r.struct === 2) continue;
      if (zebras.some(z => Math.hypot(z.c[0] - c[0], z.c[1] - c[1]) < (z.ri === ri ? 7 : 2.5))) continue;   // the same crossing mapped twice
      zebras.push({ c, ri, q }); if (!zd.has(ri)) zd.set(ri, []); zd.get(ri).push(q.d); } }
  const nS = (x, z) => { const e = 2.5, dx = hS(x + e, z) - hS(x - e, z), dz = hS(x, z + e) - hS(x, z - e), l = Math.hypot(dx, 2 * e, dz); return [-dx / l, 2 * e / l, -dz / l]; };
  roads.forEach((r, ri) => { const hw = r.w / 2, S = r.s, off = r.kind === 0 ? .07 : r.kind === 2 ? .05 : .035, onS = r.kind === 0 || r.k === 'track';
    const Y = r.struct || onS ? (x, z, o, q) => yq(q, x, z) + o : (x, z, o) => hAt(x, z) + o;
    const nAt = q => { if (q.ab !== undefined) return UP; const n0 = nS(q.x, q.z); if (q.jw >= 1) return n0;   // level across: the surface only slopes along the road
      const g = (hS(q.x + q.tx * 2.5, q.z + q.tz * 2.5) - hS(q.x - q.tx * 2.5, q.z - q.tz * 2.5)) / 5, l = Math.hypot(g, 1), n = [lerp(-g * q.tx / l, n0[0], q.jw), lerp(1 / l, n0[1], q.jw), lerp(-g * q.tz / l, n0[2], q.jw)], m = Math.hypot(n[0], n[1], n[2]); return [n[0] / m, n[1] / m, n[2] / m]; };
    const col = r.kind === 1 ? GRAVEL : r.kind === 2 ? (r.k === 'pedestrian' ? STONE : PAVE) : ASPH;
    const mine = i => own((S[i].x + S[i + 1].x) / 2, (S[i].z + S[i + 1].z) / 2);
    let any = false; for (let i = 0; i < S.length - 1 && !any; i++) any = mine(i); if (!any && !own(S[0].x, S[0].z) && !own(S[S.length - 1].x, S[S.length - 1].z)) return;
    const pt = (q, oo, o2) => { const x = q.x + q.nx * oo, z = q.z + q.nz * oo; return [x, Y(x, z, o2, q), z]; };
    const swDup = q => { const k = nearRoad(q.x, q.z, 2.7, o => o.main && !o.rb && !o.struct); if (k < 0) return false; const s2 = roads[sri[k]].s[si[k]]; return Math.abs(s2.tx * q.tx + s2.tz * q.tz) > .8; };   // a mapped footway that runs along a street IS its pavement: the kerbed pavement is built there instead (see PV)
    const under = q => r.kind !== 0 && !r.struct && (nearRoad(q.x, q.z, -.2) >= 0 || r.kind === 2 && r.k !== 'pedestrian' && swDup(q));   // paths and tracks stop at the carriageway edge instead of lying on it
    // The carriageway BESIDE this one: a road mapped as two or more parallel ways (one way per direction or per lane group, split only by paint) is still ONE
    // surface — a parapet, wall or barrier of one way must not stand on the asphalt of the other. beside(i, sd): the nearest drivable way abreast of sample i on
    // side sd (-1 left, 1 right) that runs parallel (within ~25°) at the same level, its near edge at most 3 m from ours and its far edge beyond ours:
    // g = gap between the two edges (negative: the drawn ribbons overlap), y = its surface, opp = it runs the other way. Further apart it is a separate road: null.
    // Same level: within 1.2 m; overlapping ribbons count as one road even with a step of up to 2.5 m (each half of a motorway is level across on a side slope).
    const bsC = [[], []], beside = (i, sd) => { const c = bsC[sd > 0 ? 1 : 0]; if (c[i] !== undefined) return c[i]; const a = S[i], ya = yq(a, a.x, a.z), cx = Math.floor((a.x - QI.x0) / QC), cz = Math.floor((a.z - QI.z0) / QC); let best = null;
      for (let v = cz - 2; v <= cz + 2; v++) { if (v < 0 || v >= qn) continue; for (let u = cx - 2; u <= cx + 2; u++) { if (u < 0 || u >= qn) continue; for (let m = QI.start[v * qn + u], e = QI.start[v * qn + u + 1]; m < e; m++) { const k = QI.item[m]; if (sri[k] === ri) continue;
        const dx = sx[k] - a.x, dz = sz[k] - a.z; if (Math.abs(dx * a.tx + dz * a.tz) > 1.6) continue; const s = (dx * a.nx + dz * a.nz) * sd, g = s - hw - shw[k]; if (s + shw[k] < hw + .3 || g > 3 || best && g >= best.g) continue;
        const dot = sL[0][k] * a.tx + sL[1][k] * a.tz; if (Math.abs(dot) < .9) continue; const y = yq(roads[sri[k]].s[si[k]], sx[k], sz[k]); if (Math.abs(y - ya) > (g < 0 ? 2.5 : 1.2)) continue; best = { g, y, opp: dot < 0 }; } } }
      return c[i] = best; };
    for (let i = 0; i < S.length - 1; i++) { if (!mine(i) || under(S[i]) && under(S[i + 1])) continue; const a = S[i], b = S[i + 1], na = nAt(a), nb2 = nAt(b), aL = pt(a, -hw, off), aC = pt(a, 0, off), aR = pt(a, hw, off), bL = pt(b, -hw, off), bC = pt(b, 0, off), bR = pt(b, hw, off);
      RS.quad(aL, aC, bC, bL, col, [na, na, nb2, nb2]); RS.quad(aC, aR, bR, bC, col, [na, na, nb2, nb2]);
      const up = (p, h) => [p[0], p[1] + h, p[2]], i5 = Math.round(a.d / 2.5);
      // crash barrier: a steel beam on posts every 5 m at lateral offset o
      const rail = (o, ob = o) => { const A = pt(a, o, 0), Bq = pt(b, ob, 0); SW.quad(up(A, .45), up(A, .78), up(Bq, .78), up(Bq, .45), RAILC); SW.quad(up(Bq, .45), up(Bq, .78), up(A, .78), up(A, .45), RAILC); SW.quad(up(A, .78), up(pt(a, o + .09, 0), .74), up(pt(b, ob + .09, 0), .74), up(Bq, .78), RAILC2); SW.quad(up(Bq, .78), up(pt(b, ob - .09, 0), .74), up(pt(a, o - .09, 0), .74), up(A, .78), RAILC2);
        if (i5 % 2 === 0) { const P0 = [A[0] - a.tx * .05, A[1] - .2, A[2] - a.tz * .05], P1 = [A[0] + a.tx * .05, A[1] - .2, A[2] + a.tz * .05]; SW.quad(P0, up(P0, .9), up(P1, .9), P1, RAILC2); SW.quad(P1, up(P1, .9), up(P0, .9), P0, RAILC2); } };
      // delineator post (white, black band with a reflector) every 50 m
      const post = o => { const A = pt(a, o, 0), w = .06, P0 = [A[0] - a.nx * w, A[1] - .1, A[2] - a.nz * w], P1 = [A[0] + a.nx * w, A[1] - .1, A[2] + a.nz * w]; for (const [y0, y1, c] of [[0, .78, POSTW], [.78, 1.0, POSTB], [1.0, 1.12, POSTW]]) { SW.quad(up(P0, y0), up(P0, y1), up(P1, y1), up(P1, y0), c); SW.quad(up(P1, y0), up(P1, y1), up(P0, y1), up(P0, y0), c); } };
      const clearOf = o => { const x = a.x + a.nx * o, z = a.z + a.nz * o; return nearRoad(x, z, 1.6, (q, qi) => qi !== ri && q.drive && q.struct !== 1) < 0; };
      // median barrier of a motorway: 0.55 m left of the carriageway; where the opposite carriageway is closer than that (the two ribbons touch or overlap: both are drawn
      // symmetric about the mapped way, wider than the real asphalt on the median side) each half keeps its barrier 0.4 m on its own side of the middle of the shared strip,
      // so no beam runs along the other half's fast lane. No barrier towards a carriageway that runs the same way (a lane mapped apart, a slip road still alongside).
      const nL = r.kind === 0 && (r.k === 'motorway' || r.struct === 1) ? beside(i, -1) : null, nLb = nL && beside(i + 1, -1), med = n => -Math.max(1, hw + Math.min(.55, n.g / 2 - .4));
      if (r.k === 'motorway' && !r.struct) { if (!nL || !nLb) { rail(-hw - .55); if (i5 % 20 === 0 && !nL) post(-hw - 1.1); } else if (nL.opp && nLb.opp) rail(med(nL), med(nLb)); if (clearOf(hw + .7)) { rail(hw + .7); if (i5 % 20 === 0) post(hw + 1.25); } }
      else if (r.kind === 0 && !r.struct && (/^(trunk|primary|secondary)$/.test(r.k) || /_link$/.test(r.k) && /motorway|trunk/.test(r.k)) && !r.rb && i5 % 20 === 0) { for (const sd of [-1, 1]) { const o = sd * (hw + .55), x = a.x + a.nx * (o + sd * .6), z = a.z + a.nz * (o + sd * .6); if (!nearBuilding(x, z, 22) && clearOf(o + sd * 1.2) && !(r.oneway && sd < 0 && r.k !== 'motorway_link')) post(o); } }
      // a cutting with near-vertical sides (an underpass pushed under an embankment, a tunnel drawn open): concrete retaining walls; a real tunnel also gets its roof
      if (r.kind === 0 && r.struct !== 1) { const tun = r.struct === 2 && (r.t || {}).tunnel === 'yes' && r.k !== 'service', o = hw + 2.45;
        for (const sd of [-1, 1]) { const ga = hAt(a.x + a.nx * sd * (hw + 5.2), a.z + a.nz * sd * (hw + 5.2)), gb = hAt(b.x + b.nx * sd * (hw + 5.2), b.z + b.nz * sd * (hw + 5.2)), A = pt(a, sd * o, 0), Bq = pt(b, sd * o, 0), ha = Math.max(ga - A[1] + .25, tun ? 5.6 : 0), hb = Math.max(gb - Bq[1] + .25, tun ? 5.6 : 0); if (ha < 2 && hb < 2 || beside(i, sd) || beside(i + 1, sd)) continue;   // no wall towards a carriageway alongside at the same level: it would stand on it
          const A0 = up(A, -.3), B0 = up(Bq, -.3), A1 = up(A, Math.max(ha, .3)), B1 = up(Bq, Math.max(hb, .3)), A2 = up(pt(a, sd * (o + .45), 0), Math.max(ha, .3)), B2 = up(pt(b, sd * (o + .45), 0), Math.max(hb, .3)); if (sd > 0) { SW.quad(B0, B1, A1, A0, CONC); SW.quad(B1, B2, A2, A1, CONC2); } else { SW.quad(A0, A1, B1, B0, CONC); SW.quad(A1, A2, B2, B1, CONC2); } }
        if (tun) { const L0 = up(pt(a, -o, 0), 5.2), R0 = up(pt(a, o, 0), 5.2), L1 = up(pt(b, -o, 0), 5.2), R1 = up(pt(b, o, 0), 5.2); SW.quad(L0, R0, R1, L1, CONC2); SW.quad(up(L1, .6), up(R1, .6), up(R0, .6), up(L0, .6), CONC);
          if (i === 0 || !S[i - 1] || i === S.length - 2) { const e = i === 0 ? [L0, R0] : [L1, R1]; SW.quad(e[0], e[1], up(e[1], .6), up(e[0], .6), CONC); SW.quad(e[1], e[0], up(e[0], .6), up(e[1], .6), CONC); } } }
      if (r.struct === 1 || r.kind === 0 && aC[1] - hAt(a.x, a.z) > 1.3 && bC[1] - hAt(b.x, b.z) > 1.3) { const D = 1.3, o = hw + .3, d1 = p => [p[0], p[1] - D, p[2]], aLo = pt(a, -o, off), aRo = pt(a, o, off), bLo = pt(b, -o, off), bRo = pt(b, o, off);   // a bridge (or any carriageway left in the air, e.g. over the cutting of a road below): edge beam, fascia, soffit, parapets, piers
        SW.quad(d1(aRo), d1(aLo), d1(bLo), d1(bRo), CONC2);
        for (const [sd, pa, pb, ia, ib] of [[-1, aLo, bLo, aL, bL], [1, aRo, bRo, aR, bR]]) {
          // a way alongside on the same deck (parallel ways of one bridge): no fascia and no parapet between them, and the strip the two ribbons leave open (a painted
          // median) is decked over up to the neighbour's edge at the neighbour's height — both ways lay the same strip, so it has no crack and nobody looks into a hole.
          // Only the two halves of a motorway keep a steel barrier there.
          const na2 = beside(i, sd), nb3 = beside(i + 1, sd); if (na2 || nb3) { if (na2 && nb3) { if (na2.g > 0 || nb3.g > 0) { const fa = pt(a, sd * (hw + Math.max(na2.g, 0) + .05), 0), fb = pt(b, sd * (hw + Math.max(nb3.g, 0) + .05), 0); fa[1] = na2.y + off; fb[1] = nb3.y + off;
                if (sd > 0) { RS.quad(ia, fa, fb, ib, col, [na, na, nb2, nb2]); SW.quad(d1(fa), d1(ia), d1(ib), d1(fb), CONC2); } else { RS.quad(fa, ia, ib, fb, col, [na, na, nb2, nb2]); SW.quad(d1(ia), d1(fa), d1(fb), d1(ib), CONC2); } }
              if (sd < 0 && r.struct === 1 && r.k === 'motorway' && na2.opp && nb3.opp) rail(med(na2), med(nb3)); } continue; }
          if (sd > 0) SW.quad(aRo, d1(aRo), d1(bRo), bRo, CONC2); else SW.quad(d1(aLo), aLo, bLo, d1(bLo), CONC2);
          const qa = up(pa, .62), qb = up(pb, .62), ja = up(ia, .62), jb = up(ib, .62), ra = up(pt(a, sd * (hw + .15), off), 0), rb2 = up(pt(b, sd * (hw + .15), off), 0), f = (p1, p2, p3, p4, c) => sd > 0 ? SW.quad(p1, p2, p3, p4, c) : SW.quad(p4, p3, p2, p1, c);
          f(pa, pb, qb, qa, CONC); f(qa, qb, jb, ja, CONC); f(ja, jb, ib, ia, CONC2);   // solid concrete parapet: outer face, top, inner face
          f(up(ra, .92), up(rb2, .92), up(rb2, 1.05), up(ra, 1.05), RAILC); f(up(rb2, .92), up(ra, .92), up(ra, 1.05), up(rb2, 1.05), RAILC);   // steel rail on top
          if (i5 % 2 === 0) { const t = .04, P0 = [ra[0] - a.tx * t, ra[1] + .6, ra[2] - a.tz * t], P1 = [ra[0] + a.tx * t, ra[1] + .6, ra[2] + a.tz * t]; SW.quad(P0, up(P0, .45), up(P1, .45), P1, RAILC2); SW.quad(P1, up(P1, .45), up(P0, .45), P0, RAILC2); } }
        if (i5 % 6 === 3) { const g = Math.min(hAt(a.x, a.z), hAt(a.x + a.nx * hw * .7, a.z + a.nz * hw * .7), hAt(a.x - a.nx * hw * .7, a.z - a.nz * hw * .7)), yt = aC[1] - D; if (yt - g > 2.2 && yt - g < 60 && nearRoad(a.x, a.z, 2.2, (q, qi) => qi !== ri && q.struct !== 1) < 0 && nearRoad(a.x + a.nx * hw * .6, a.z + a.nz * hw * .6, 1.5, (q, qi) => qi !== ri && q.struct !== 1) < 0 && nearRoad(a.x - a.nx * hw * .6, a.z - a.nz * hw * .6, 1.5, (q, qi) => qi !== ri && q.struct !== 1) < 0) {   // a wall pier every 15 m where nothing passes underneath
            const pw = hw * .72, th = .45, K = [[-pw, -th], [pw, -th], [pw, th], [-pw, th]].map(k => [a.x + a.nx * k[0] + a.tx * k[1], a.z + a.nz * k[0] + a.tz * k[1]]); for (let k = 0; k < 4; k++) { const u = K[k], v = K[(k + 1) % 4]; SW.quad([v[0], g - .6, v[1]], [u[0], g - .6, u[1]], [u[0], yt, u[1]], [v[0], yt, v[1]], CONC); SW.quad([u[0], g - .6, u[1]], [v[0], g - .6, v[1]], [v[0], yt, v[1]], [u[0], yt, u[1]], CONC); } } } } }
    // round caps close the gaps where ways meet
    if (!r.struct) for (const q of [S[0], S[S.length - 1]]) { if (!own(q.x, q.z) || under(q)) continue; const n = nAt(q), c = [q.x, Y(q.x, q.z, off, q), q.z]; for (let k = 0; k < 12; k++) { const a0 = k / 12 * 6.2832, a1 = (k + 1) / 12 * 6.2832, xa = q.x + Math.cos(a0) * hw, za = q.z + Math.sin(a0) * hw, xb = q.x + Math.cos(a1) * hw, zb = q.z + Math.sin(a1) * hw; RS.tri(c, [xb, Y(xb, zb, off, q), zb], [xa, Y(xa, za, off, q), za], col, [n, n, n]); } }
    if (!r.drive) return;
    // where the paint stops: near junctions
    const jd = []; r.p.forEach(p => { if ((nodeUse.get(key(p)) || 0) >= 3) { let bi = 0, bd = 1e9; S.forEach((q, i) => { const d = Math.hypot(q.x - p[0], q.z - p[1]); if (d < bd) { bd = d; bi = i; } }); jd.push(S[bi].d); } });
    const zz = zd.get(ri) || [], clear = (d, m) => jd.every(j => Math.abs(j - d) > m) && zz.every(j => Math.abs(j - d) > 3.4);
    // an edge line is not painted where it would run across another carriageway (a slip road leaving or joining at a flat angle, parallel ways)
    const foreign = (a, o) => { const x = a.x + a.nx * o, z = a.z + a.nz * o, k = nearRoad(x, z, -.75, (q, qi) => qi !== ri && !q.struct === !r.struct); if (k < 0) return false; const q2 = roads[sri[k]].s[si[k]]; return Math.abs((x - q2.x) * q2.nx + (z - q2.z) * q2.nz) < roads[sri[k]].w / 2 - .75; };
    const strip = (o, wd, on, m, c = WHITE) => { for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]; if (!mine(i) || !on((a.d + b.d) / 2) || !clear((a.d + b.d) / 2, m) || o && foreign(a, o)) continue; const n = nAt(a);
      MK.quad(pt(a, o - wd / 2, off + .018), pt(a, o + wd / 2, off + .018), pt(b, o + wd / 2, off + .018), pt(b, o - wd / 2, off + .018), c, [n, n, n, n]); } };
    if (r.k === 'motorway') { const n = Math.max(2, r.lanes || 2), L = -hw + .55, Rr = hw - 2.75, lw = (Rr - L) / n; strip(L, .2, () => true, 0); strip(Rr, .2, () => true, 6); for (let k = 1; k < n; k++) strip(L + lw * k, .15, d => d % 18 < 6, 0); }
    else if (/_link$/.test(r.k) || r.k === 'trunk' && r.oneway) { strip(-hw + .4, .15, () => true, 6); strip(hw - .4, .15, () => true, 6); if (r.lanes >= 2) strip(0, .14, d => d % 12 < 6, 9); }
    else { if (r.cl) strip(0, .14, d => r.k === 'tertiary' || r.k === 'unclassified' || r.k === 'residential' ? d % 9 < 3 : d % 12 < 6, 11);
      if (/trunk|primary|secondary/.test(r.k) && r.w >= 5.8 && (r.t || {}).lane_markings !== 'no') { strip(-hw + .28, .14, () => true, 7); strip(hw - .28, .14, () => true, 7); } }
  });
  const rbTrees = [];
  { // roundabout islands (the tile that holds the centre draws it), mini-roundabouts
    const rbs = roads.filter(r => r.rb && r.n && !r.struct), par = rbs.map((r, i) => i), find = i => par[i] === i ? i : (par[i] = find(par[i])), byN = new Map();   // the ways of one ring share nodes
    rbs.forEach((r, i) => { for (const id of r.n) { if (byN.has(id)) par[find(i)] = find(byN.get(id)); else byN.set(id, i); } });
    const grp = new Map(); rbs.forEach((r, i) => { const g = find(i); if (!grp.has(g)) grp.set(g, []); grp.get(g).push(r); });
    for (const ways of grp.values()) { const seen = new Set(), P = []; for (const r of ways) r.p.forEach((p, i) => { if (!seen.has(r.n[i])) { seen.add(r.n[i]); P.push(p); } }); if (P.length < 5) continue;
      let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9; for (const p of P) { bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); bz0 = Math.min(bz0, p[1]); bz1 = Math.max(bz1, p[1]); }
      const cx = (bx0 + bx1) / 2, cz = (bz0 + bz1) / 2, ds = P.map(p => Math.hypot(p[0] - cx, p[1] - cz)), rad = ds.reduce((a, d) => a + d, 0) / ds.length; if (!own(cx, cz) || rad > 60 || Math.max(...ds) - Math.min(...ds) > rad * .45 + 1.5) continue;   // not a ring (an open arc, a teardrop)
      const ri = Math.min(...ds) - ways[0].w / 2 - .1; if (ri < 1.2) continue; const y = hS(cx, cz) + .07 + (ways[0].s[0].yo || 0), N2 = Math.max(20, Math.min(40, Math.round(ri * 3))), GR = C('#6a8a3a'), ST = C('#8b8a87'), AP = C('#a09a8e'), SOIL = C('#5d6b38'), ra = ri > 5 ? ri - Math.min(1.8, ri * .22) : ri * .78;
      for (let k = 0; k < N2; k++) { const a0 = k / N2 * 6.2832, a1 = (k + 1) / N2 * 6.2832, P3 = (a, rr, h) => [cx + Math.cos(a) * rr, y + h, cz + Math.sin(a) * rr];
        SW.quad(P3(a0, ri, -.1), P3(a1, ri, -.1), P3(a1, ri, .04), P3(a0, ri, .04), ST); SW.quad(P3(a0, ri, .04), P3(a1, ri, .04), P3(a1, ra + .16, .1), P3(a0, ra + .16, .1), AP);   // low outer kerb, the paved apron lorries may cross
        SW.quad(P3(a0, ra + .16, .1), P3(a1, ra + .16, .1), P3(a1, ra + .16, .26), P3(a0, ra + .16, .26), ST); SW.quad(P3(a0, ra + .16, .26), P3(a1, ra + .16, .26), P3(a1, ra, .26), P3(a0, ra, .26), ST); SW.quad(P3(a0, ra, .26), P3(a1, ra, .26), P3(a1, ra - .5, .3), P3(a0, ra - .5, .3), SOIL);   // granite ring round the planted centre
        SW.quad(P3(a0, ra - .5, .3), P3(a1, ra - .5, .3), P3(a1, ra * .55, .26 + ra * .1), P3(a0, ra * .55, .26 + ra * .1), GR); SW.tri(P3(a0, ra * .55, .26 + ra * .1), P3(a1, ra * .55, .26 + ra * .1), [cx, y + .26 + ra * .15, cz], GR); }
      if (ra > 3.5) { const h = hash2(cx, cz); rbTrees.push([cx, cz, .7 + h * .3, h < .3 ? 1 : 0]); } }
    for (const [cx, cz] of T.mr) { if (!own(cx, cz)) continue; const y = hS(cx, cz), N2 = 24; for (let k = 0; k < N2; k++) { const a0 = k / N2 * 6.2832, a1 = (k + 1) / N2 * 6.2832, P = (a, rr, h) => [cx + Math.cos(a) * rr, y + h, cz + Math.sin(a) * rr];
        MK.tri(P(a0, 1.6, .1), [cx, y + .17, cz], P(a1, 1.6, .1), WHITE, [UP, UP, UP]); MK.quad(P(a0, 2.6, .09), P(a0, 2.35, .09), P(a1, 2.35, .09), P(a1, 2.6, .09), WHITE, [UP, UP, UP, UP]); } } }
  // zebra crossings: yellow, as in Switzerland
  // (stripes 50 cm wide, 50 cm apart, parallel to the direction of travel, 4 m long, between the edge lines / kerbs)
  for (const zb of zebras) { if (!own(zb.c[0], zb.c[1])) continue; const r = roads[zb.ri], s = zb.q, n = s.ab === undefined ? nS(s.x, s.z) : UP, e = r.w / 2 - (/trunk|primary|secondary/.test(r.k) && r.w >= 5.8 ? .5 : .22), nst = Math.max(2, Math.round((2 * e + .5) / 1)), o0 = -(nst - .5) / 2;
    for (let k = 0; k < nst; k++) { const o = o0 + k, pt = (oo, al) => { const x = s.x + s.nx * oo + s.tx * al, z = s.z + s.nz * oo + s.tz * al; return [x, yq(s, x, z) + .095, z]; };
      MK.quad(pt(o, -2), pt(o + .5, -2), pt(o + .5, 2), pt(o, 2), YELLOW, [n, n, n, n]); } }

  // ---- buildings -----------------------------------------------------------------------------------------------------------
  // Every building is given a type from what OSM says and from where it stands (land use under it, distance to the street, attached neighbours):
  //   0 rendered house · 1 apartment block · 2 shed / garage · 4 old-town row house · 5 farmhouse / barn · 6 industrial shed · 7 commercial box ·
  //   8 modern villa · 9 public building / church.   The type picks the wall and roof palette here and the facade the wall shader draws (main.js, M.wall):
  //   aS.y = type + flags / 16 (1 = the wall that faces the street, 2 / 4 = gable half with the ridge at its start / end, 8 = shopfront).
  const inPoly = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const PAL = { 0: ['#ece0c6', '#f1ebdf', '#e9d9b4', '#ead3c0', '#dedad0', '#eddca6', '#f3ead2', '#e6dccb', '#f0e6d6'], 1: ['#d8d4c8', '#cfc7b8', '#e4ddd0', '#c9cdd0', '#d9c9b0', '#e8e4da', '#c8bfae'], 2: ['#b9a78c', '#cfc5b2', '#a89a84', '#d6d0c4'],
    4: ['#e3c58c', '#e8cdb0', '#d9b99a', '#efe6d0', '#cfd3cc', '#e6d9a8', '#d7c3a5', '#f0ead9', '#dfa98a', '#c9d2c0'], 5: ['#e7e0cf', '#ddd5c2', '#efe9da', '#d3c9b4'], 6: ['#b8bcc0', '#8f979e', '#c9c5b6', '#7f8d80', '#e3e3e0', '#a8adb0', '#9c5a4a', '#c2c6c9'],
    7: ['#e6e6e3', '#bfc3c6', '#d6cfc0', '#eceae4', '#a9aeb3'], 8: ['#f2f1ec', '#e4e2dc', '#b9b6b0', '#f4efe4', '#8c8a86', '#e9e2d2'], 9: ['#e5dcc6', '#d8d2c4', '#ece4d0', '#dccfb4'] };
  const RPAL = { 0: ['#b25a3b', '#a6563c', '#98513b', '#ba6641', '#8c5642', '#a96a4a', '#5a5654', '#4d4b4c'], 1: ['#8c5642', '#7d5c4e', '#5a5654', '#98513b'], 2: ['#8c5642', '#6a625c', '#98513b', '#77706a'], 4: ['#8a4f3a', '#7a4a3a', '#96583f', '#6f4a3e', '#a05c40', '#845544'],
    5: ['#8c5642', '#7d5c4e', '#96603f', '#70503f'], 6: ['#8f9294', '#a3a5a4', '#7c8082'], 7: ['#8f9294', '#a3a5a4'], 8: ['#4d4b4c', '#5a5654', '#3f3e40', '#6b6866', '#98513b'], 9: ['#8a4f3a', '#7a4a3a', '#96583f'] };
  for (const k in PAL) PAL[k] = PAL[k].map(C); for (const k in RPAL) RPAL[k] = RPAL[k].map(C);
  const WS = new Soup({ aF: 4, aS: 2 }), RF = new Soup({ uv: 2 }), FLAT = /^(industrial|commercial|retail|warehouse|school|hospital|office|supermarket|garages|carport|roof|hangar|service|sports_hall|civic|public|manufacture|kiosk|parking|transportation|sports_centre|data_center|government|kindergarten)$/;
  const blds = [], NOUV = [0, 0, 0, 0].map(() => ({ uv: [0, -1] })); let lifted = 0;
  const LUK = { residential: 1, industrial: 2, railway: 2, commercial: 3, retail: 3, farmyard: 4 }, luA = T.ar.filter(a => LUK[a.k]).map(a => { let ax0 = 1e9, ax1 = -1e9, az0 = 1e9, az1 = -1e9; for (const p of a.p) { ax0 = Math.min(ax0, p[0]); ax1 = Math.max(ax1, p[0]); az0 = Math.min(az0, p[1]); az1 = Math.max(az1, p[1]); } return { c: LUK[a.k], p: a.p, ax0, ax1, az0, az1 }; });
  const luAt = (x, z) => { let v = 0; for (const a of luA) if (a.c > v && x >= a.ax0 && x <= a.ax1 && z >= a.az0 && z <= a.az1 && inPoly(a.p, x, z)) v = a.c; return v; };   // 1 residential, 2 industrial, 3 commercial / retail, 4 farmyard
  // the street a building belongs to: nearest carriageway (driveways and aisles count less)
  const frontOf = (x, z, m = 45) => { const cx = Math.floor((x - QI.x0) / QC), cz = Math.floor((z - QI.z0) / QC), w = Math.ceil(m / QC); let best = -1, bd = m;
    for (let b = cz - w; b <= cz + w; b++) { if (b < 0 || b >= qn) continue; for (let a = cx - w; a <= cx + w; a++) { if (a < 0 || a >= qn) continue; for (let i = QI.start[b * qn + a], e = QI.start[b * qn + a + 1]; i < e; i++) { const k = QI.item[i]; if (QI.sfl[k] & 3) continue; const r = roads[sri[k]], d = Math.hypot(QI.sx[k] - x, QI.sz[k] - z) - QI.shw[k] + (svcMinor(r) ? 12 : r.main || r.rb ? 0 : 5); if (d < bd) { bd = d; best = k; } } } }
    return best < 0 ? null : { r: roads[sri[best]], ri: sri[best], q: roads[sri[best]].s[si[best]] }; };
  const shopNear = (x, z, m) => T.sh.some(s => Math.hypot(s.x - x, s.z - z) < m);
  const BLb = [];   // BL index -> what was made of it
  BL.forEach(({ b0, P, A }, bi) => {
    const seed = hash2(P[0][0], P[0][1]), cx = P.reduce((s, p) => s + p[0], 0) / P.length, cz = P.reduce((s, p) => s + p[1], 0) / P.length, kd = b0.kind;
    // tightest bounding rectangle -> ridge direction
    let best = null; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < .5) continue; const dx = (q[0] - p[0]) / l, dz = (q[1] - p[1]) / l; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
      for (const s of P) { const u = s[0] * dx + s[1] * dz, v = -s[0] * dz + s[1] * dx; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      const ar = (u1 - u0) * (v1 - v0); if (!best || ar < best.ar) best = { ar, dx, dz, u0, u1, v0, v1 }; }
    if (!best) return;
    let rx = best.dx, rz = best.dz, ax = -best.dz, az = best.dx, ext = best.u1 - best.u0, wid = best.v1 - best.v0;
    if (wid > ext) { [rx, rz, ax, az] = [ax, az, rx, rz]; [ext, wid] = [wid, ext]; }
    let va = 1e9, vb = -1e9; for (const s of P) { const v = s[0] * ax + s[1] * az; va = Math.min(va, v); vb = Math.max(vb, v); } const vc = (va + vb) / 2;
    const hw = wid / 2, vOf = p => p[0] * ax + p[1] * az - vc;
    const ob = (() => { const uc = (best.u0 + best.u1) / 2, vn = (best.v0 + best.v1) / 2; return { x: uc * best.dx - vn * best.dz, z: uc * best.dz + vn * best.dx, rx, rz, ax, az }; })();   // centre and axes of the bounding rectangle
    // where it stands
    const fr = frontOf(cx, cz), lu = luAt(cx, cz); let rd = 99, att = 0; if (fr) for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; for (const s of [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]]) rd = Math.min(rd, Math.hypot(s[0] - fr.q.x, s[1] - fr.q.z) - fr.r.w / 2); }
    for (const p of P) { let hit = false; const kx = Math.floor(p[0] / 16), kz = Math.floor(p[1] / 16); for (let a = -1; a <= 1 && !hit; a++) for (let b = -1; b <= 1 && !hit; b++) for (const o of bh.get((kx + a) + ':' + (kz + b)) || []) if (o[2] !== bi && Math.abs(o[0] - p[0]) + Math.abs(o[1] - p[1]) < .8) { hit = true; break; } if (hit) att++; }
    const canopy = kd === 'roof' || kd === 'carport', small = !canopy && (A < 45 || /^(shed|garage|hut|cabin|kiosk|greenhouse|farm_auxiliary|toilets|sty)$/.test(kd));
    let cls = small ? 2 : /^(industrial|warehouse|hangar|manufacture|silo|storage_tank|data_center|service)$/.test(kd) || lu === 2 && A > 110 && !/^(house|detached|apartments|residential|semidetached_house|terrace)$/.test(kd) ? 6
      : /^(retail|commercial|supermarket|office|sports_centre|sports_hall|parking|transportation|garages)$/.test(kd) || lu === 3 && A > 140 && !/^(house|detached|apartments|residential|semidetached_house|terrace)$/.test(kd) ? 7
      : /^(church|chapel|cathedral|school|kindergarten|hospital|public|civic|government|train_station|university|college)$/.test(kd) ? 9
      : /^(farm|barn|stable|cowshed|livestock|granary)$/.test(kd) || lu === 4 && A > 70 ? 5
      : /^(apartments|residential|dormitory|hotel|sheltered_housing)$/.test(kd) || b0.lv >= 4 || A > 430 && att < 2 ? 1
      : att >= 2 && rd < 6 || rd < 2.2 && A > 60 || kd === 'terrace' ? 4
      : kd === 'yes' && A > 250 && hw > 5.5 && lu !== 1 && seed < .6 ? 5
      : seed < .3 && A < 240 && rd > 4 ? 8 : 0;
    if (!b0.own) { blds.push(BLb[bi] = { P, ghost: 1, cx, cz, cls: canopy ? 3 : cls, canopy: canopy ? 1 : 0, seed, A, fr, rd, lu, att, ext, hw, ob }); return; }   // a neighbour's building near the border: known (for plots, pavements), not drawn
    const flat = b0.roof === 'flat' || FLAT.test(kd) || cls === 6 || cls === 7 || hw > 10.5 || hw < 1.3 || kd === 'garage' || cls === 8 && !b0.roof && hash(seed * 4.7) < .4 || cls === 1 && !b0.roof && hash(seed * 6.1) < .55;
    const church = kd === 'church' || kd === 'chapel' || kd === 'cathedral';
    const levels = b0.lv || (small ? 1 : church ? 4 : cls === 1 ? 3 + (seed * 13 % 1 < .45 ? 1 : 0) + (A > 600 ? 1 : 0) : cls === 4 ? 2 + (seed < .55 ? 1 : 0) : flat ? 2 : 2 + (seed < .38 ? 1 : 0));
    let g0 = 1e9, g1 = -1e9; for (const p of P) { const h = hAt(p[0], p[1]); g0 = Math.min(g0, h); g1 = Math.max(g1, h); }
    const base = g0 + Math.min(.9, (g1 - g0) * .35), eaveH = (b0.h ? Math.max(2.6, b0.h - (flat ? 0 : 2)) : canopy ? (kd === 'carport' ? 2.4 : 4.6) : cls === 6 ? 5.5 + Math.min(4, Math.sqrt(A) * .09) + hash(seed * 2.9) * 1.5 : cls === 7 && !b0.lv ? 4.6 + Math.min(3, Math.sqrt(A) * .06) : .5 + levels * (small ? 2.5 : cls === 4 ? 3 : 2.9)) + (flat ? .4 : 0), eave = base + eaveH; let y0 = g0 - .6;
    const pal = PAL[cls] || PAL[0], wallCol = b0.x.c ? C(b0.x.c) : mixC(pal[(seed * 97 | 0) % pal.length], pal[(seed * 53 | 0) % pal.length], hash(seed * 8.3) * .4), rpal = RPAL[cls] || RPAL[0];
    if (canopy) {   // a roof on posts (filling station, carport, shelter): no walls
      const yt = eave, th = .35, pc = C('#8d9093'), e = { aF: [0, 99, 0, 0], aS: [seed, 3] }; let n = 0;
      for (let i = 0; i < P.length && n < 8; i++) { const p = P[i], a = P[(i + P.length - 1) % P.length], c = P[(i + 1) % P.length], tx = Math.sign(cx - p[0]) * .25, tz = Math.sign(cz - p[1]) * .25; if (Math.hypot(c[0] - p[0], c[1] - p[1]) < 1.5 && Math.hypot(a[0] - p[0], a[1] - p[1]) < 1.5) continue; n++;
        const ox = p[0] + tx, oz = p[1] + tz, s = .1, cn = [[ox - s, oz - s], [ox + s, oz - s], [ox + s, oz + s], [ox - s, oz + s]]; if (area2(cn) < 0) cn.reverse();
        for (let k = 0; k < 4; k++) { const u = cn[k], v = cn[(k + 1) % 4], l = Math.hypot(v[0] - u[0], v[1] - u[1]), nn = [(v[1] - u[1]) / l, 0, -(v[0] - u[0]) / l]; WS.quad([v[0], y0, v[1]], [u[0], y0, u[1]], [u[0], yt - th, u[1]], [v[0], yt - th, v[1]], pc, [nn, nn, nn, nn], [e, e, e, e]); } }
      const rc2 = C('#a9acad'), fc = b0.x.rc ? C(b0.x.rc) : C('#d9dadb');
      for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; RF.quad([p[0], yt, p[1]], [q[0], yt, q[1]], [q[0], yt - th, q[1]], [p[0], yt - th, p[1]], fc, null, NOUV); }
      for (const t of earcut(P)) { const a = P[t[0]], b = P[t[1]], c = P[t[2]]; RF.tri([a[0], yt, a[1]], [b[0], yt, b[1]], [c[0], yt, c[1]], rc2, null, NOUV); RF.tri([a[0], yt - th, a[1]], [c[0], yt - th, c[1]], [b[0], yt - th, b[1]], C('#c9cacb'), null, NOUV); }
      blds.push(BLb[bi] = { P, cx, cz, cls: 3, canopy: 1 }); return; }
    // a street that runs through the outline (a passage under a building, a covered road): the walls start above it instead of blocking it
    { let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9, top = -1e9; for (const p of P) { bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); bz0 = Math.min(bz0, p[1]); bz1 = Math.max(bz1, p[1]); }
      for (let cb = Math.max(0, Math.floor((bz0 - QI.z0) / QC)); cb <= Math.min(qn - 1, Math.floor((bz1 - QI.z0) / QC)); cb++) for (let ca = Math.max(0, Math.floor((bx0 - QI.x0) / QC)); ca <= Math.min(qn - 1, Math.floor((bx1 - QI.x0) / QC)); ca++) for (let m = QI.start[cb * qn + ca], e = QI.start[cb * qn + ca + 1]; m < e; m++) { const k = QI.item[m]; if (!(QI.sfl[k] & 6) || !inPoly(P, QI.sx[k], QI.sz[k])) continue; const q = roads[sri[k]].s[si[k]]; top = Math.max(top, yq(q, q.x, q.z)); }
      if (top > -1e8) { y0 = Math.min(Math.max(y0, top + 4.6), eave - 1); lifted++; } }
    const roofH = flat ? 0 : Math.min(hw * (small ? .5 : cls === 5 ? .85 : cls === 8 ? .5 : .78), church ? 7 : cls === 5 ? 6.5 : 5.6);
    const hOf = v => eave + roofH * (1 - Math.abs(v) / hw);
    // insert ridge crossings into the outline so gables come to a point
    const R = []; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], vp = vOf(p), vq = vOf(q); R.push(p); if (!flat && vp * vq < -1e-6) { const t = vp / (vp - vq), m = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]; m.ridge = 1; R.push(m); } }
    // the wall(s) facing the street
    const mids = R.map((p, i) => { const q = R[(i + 1) % R.length]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; }), fd = fr ? mids.map(m => Math.hypot(m[0] - fr.q.x, m[1] - fr.q.z)) : [], fmin = fr ? Math.min(...fd) : 0;
    const shopB = !!b0.x.s || cls === 4 && fr && /primary|secondary|tertiary/.test(fr.r.k) && rd < 3.5 && hash(seed * 11.3) < .3, kindF0 = cls;
    for (let i = 0; i < R.length; i++) { const p = R[i], q = R[(i + 1) % R.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < .05) continue; const n = [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l];
      let fl = 0; if (fr && rd < 40) { const m = mids[i], dl = fd[i] || 1; if (fd[i] < fmin + 2.2 && ((fr.q.x - m[0]) * n[0] + (fr.q.z - m[1]) * n[2]) / dl > .55) { fl |= 1; if (l > 2.4 && (shopB || shopNear(m[0], m[1], Math.max(7, l * .6)))) fl |= 8; } }
      if (p.ridge) fl |= 2; if (q.ridge) fl |= 4;
      const tp = flat ? eave : hOf(vOf(p)), tq = flat ? eave : hOf(vOf(q)), ex = (u, y) => ({ aF: [u, y - base, l, eaveH - (flat ? .4 : 0)], aS: [seed + i * .013, kindF0 + (fl + .5) / 16] });
      WS.quad([q[0], y0, q[1]], [p[0], y0, p[1]], [p[0], tp, p[1]], [q[0], tq, q[1]], wallCol, [n, n, n, n], [ex(l, y0), ex(0, y0), ex(0, tp), ex(l, tq)]); }
    // roof
    const rc = rpal[(seed * 53 | 0) % rpal.length], rcol = b0.x.rc ? C(b0.x.rc) : flat ? mixC(C('#7d7b76'), C('#9a968c'), seed) : mixC(rc, rpal[(seed * 29 | 0) % rpal.length], hash(seed * 7) * .4);
    if (flat) { for (const t of earcut(R)) { const a = R[t[0]], b = R[t[1]], c = R[t[2]], y = eave - .32; let Tq = [[a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]]]; if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) Tq = [Tq[0], Tq[2], Tq[1]]; RF.tri(Tq[0], Tq[1], Tq[2], rcol, null, NOUV); } }
    else { const OV = cls === 5 ? .7 : cls === 8 ? .25 : .42, O = R.map((p, i) => { const a = R[(i + R.length - 1) % R.length], c = R[(i + 1) % R.length]; let n1x = p[1] - a[1], n1z = -(p[0] - a[0]), n2x = c[1] - p[1], n2z = -(c[0] - p[0]); const l1 = Math.hypot(n1x, n1z) || 1, l2 = Math.hypot(n2x, n2z) || 1; n1x /= l1; n1z /= l1; n2x /= l2; n2z /= l2; let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz); if (ml < .3) { mx = n1x; mz = n1z; } else { mx /= ml; mz /= ml; } const k = Math.min(2, 1 / Math.max(.5, mx * n1x + mz * n1z)); return [p[0] + mx * OV * k, p[1] + mz * OV * k]; });
      const sl = Math.hypot(1, roofH / hw), FC = cls === 8 ? C('#d8d6d0') : C('#4b382c');
      for (let i = 0; i < O.length; i++) { const p = O[i], q = O[(i + 1) % O.length], yp = hOf(vOf(p)) + .04, yq = hOf(vOf(q)) + .04; RF.quad([p[0], yp, p[1]], [q[0], yq, q[1]], [q[0], yq - .2, q[1]], [p[0], yp - .2, p[1]], FC, null, NOUV); }
      for (const t of earcut(O)) { const pts = t.map(i => ({ x: O[i][0], z: O[i][1], v: vOf(O[i]) })), eps = 1e-4, pos = pts.some(p => p.v > eps), neg = pts.some(p => p.v < -eps); let polys = [pts];
        if (pos && neg) { const Pp = [], Np = []; for (let k = 0; k < 3; k++) { const p = pts[k], q = pts[(k + 1) % 3]; if (p.v >= -eps) Pp.push(p); if (p.v <= eps) Np.push(p); if ((p.v > eps && q.v < -eps) || (p.v < -eps && q.v > eps)) { const tt = p.v / (p.v - q.v), m = { x: p.x + (q.x - p.x) * tt, z: p.z + (q.z - p.z) * tt, v: 0 }; Pp.push(m); Np.push(m); } } polys = [Pp, Np]; }
        for (const pl of polys) for (let k = 1; k < pl.length - 1; k++) { let Tq = [pl[0], pl[k], pl[k + 1]]; if ((Tq[1].x - Tq[0].x) * (Tq[2].z - Tq[0].z) - (Tq[1].z - Tq[0].z) * (Tq[2].x - Tq[0].x) > 0) Tq = [Tq[0], Tq[2], Tq[1]];
          RF.tri(...Tq.map(p => [p.x, hOf(p.v) + .04, p.z]), rcol, null, Tq.map(p => ({ uv: [p.x * rx + p.z * rz, Math.abs(p.v) * sl] }))); } }
      const uOf = p => p[0] * rx + p[1] * rz, uc = uOf([cx, cz]), simple = P.length <= 6 && best.ar < A * 1.25, at = (al, v, h) => [cx + rx * al + ax * (v + vc - (cx * ax + cz * az)), hOf(v) + h, cz + rz * al + az * (v + vc - (cx * ax + cz * az))];
      // chimney
      if (!small && A > 70 && cls !== 8 && hash(seed * 3.3) < .7) { const along = (hash(seed * 9.1) - .5) * ext * .5, vv = (hash(seed * 5.7) < .5 ? -1 : 1) * Math.min(1.1, hw * .3);
        const ox = cx + rx * along + ax * vv, oz = cz + rz * along + az * vv, top = eave + roofH + .75, bot = eave + roofH * .4, s = .34, cc = mixC(wallCol, C('#8a8078'), .35);
        const cn = [[ox - rx * s - ax * s, oz - rz * s - az * s], [ox + rx * s - ax * s, oz + rz * s - az * s], [ox + rx * s + ax * s, oz + rz * s + az * s], [ox - rx * s + ax * s, oz - rz * s + az * s]]; const or = area2(cn) < 0 ? cn.reverse() : cn;
        for (let i = 0; i < 4; i++) { const p = or[i], q = or[(i + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]), n = [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l], e = { aF: [0, 99, 0, 0], aS: [seed, 3] }; WS.quad([q[0], bot, q[1]], [p[0], bot, p[1]], [p[0], top, p[1]], [q[0], top, q[1]], cc, [n, n, n, n], [e, e, e, e]); }
        RF.quad([or[0][0], top, or[0][1]], [or[3][0], top, or[3][1]], [or[2][0], top, or[2][1]], [or[1][0], top, or[1][1]], C('#4a4542'), null, NOUV); }
      if (simple && !small && hw > 3) {
        // solar panels on some roofs (a dark glassy rectangle just above the tiles)
        if ((cls === 0 || cls === 8 || cls === 5 || cls === 1) && hash(seed * 17.9) < (cls === 5 ? .35 : .2)) { const sg = hash(seed * 21.3) < .5 ? -1 : 1, a0 = -ext * .32, a1 = ext * (.05 + hash(seed * 23.1) * .27), v0 = sg * hw * .22, v1 = sg * hw * .8, pc = C('#1c2536');
          const q4 = [at(a0, v0, .1), at(a1, v0, .1), at(a1, v1, .1), at(a0, v1, .1)]; RF.quad(q4[0], q4[1], q4[2], q4[3], pc, null, NOUV); RF.quad(q4[3], q4[2], q4[1], q4[0], pc, null, NOUV); }
        // dormers on old-town houses and some others: a small gabled box on the slope facing the street (or both)
        else if ((cls === 4 || cls === 0 && hash(seed * 31.7) < .3 || cls === 9 && !church) && roofH > 2.6 && ext > 6) { const nd = Math.max(1, Math.min(4, Math.floor(ext / 4.2))), dw = .65, e = { aF: [0, 99, 0, 0], aS: [seed, 3] }, dc = mixC(wallCol, C('#ffffff'), .15), gl = C('#27313d');
          for (const sg of [-1, 1]) { if (cls !== 4 && hash(seed * 37.1 + sg) < .5) continue; for (let k = 0; k < nd; k++) { const al = (k + .5 - nd / 2) * (ext * .8 / nd), vf = sg * hw * .72, vb = sg * hw * .3, yb = hOf(vf) + .05, yt = yb + 1.15, yr = yt + .5; if (hOf(vb) < yr + .1) continue;
              const A0 = at(al - dw, vf, 0), A1 = at(al + dw, vf, 0), vr = sg * (hw - (yt - eave) * hw / roofH), vr2 = sg * (hw - (yr - eave) * hw / roofH), up = (p, y) => [p[0], y, p[2]], B0 = up(at(al - dw, vr, 0), yt), B1 = up(at(al + dw, vr, 0), yt), Tf = up(at(al, vf, 0), yr), Tb = up(at(al, vr2, 0), yr), F0 = up(A0, yt), F1 = up(A1, yt);
              const fn = [ax * sg, 0, az * sg], q2 = (a, b, c, d, col, n) => { WS.quad(a, b, c, d, col, [n, n, n, n], [e, e, e, e]); WS.quad(d, c, b, a, col, [n, n, n, n], [e, e, e, e]); };
              q2(up(A0, yb - .1), up(A1, yb - .1), F1, F0, dc, fn); WS.tri(F0, F1, Tf, dc, [fn, fn, fn], [e, e, e]); WS.tri(F1, F0, Tf, dc, [fn, fn, fn], [e, e, e]);
              { const i0 = at(al - dw + .14, vf + sg * .02, 0), i1 = at(al + dw - .14, vf + sg * .02, 0); q2(up(i0, yb + .25), up(i1, yb + .25), up(i1, yt - .08), up(i0, yt - .08), gl, fn); }
              const sn = [rx, 0, rz]; q2(up(A0, yb - .1), F0, B0, B0, dc, sn); q2(up(A1, yb - .1), F1, B1, B1, dc, sn);
              RF.quad(F0, Tf, Tb, B0, rcol, null, NOUV); RF.quad(B0, Tb, Tf, F0, rcol, null, NOUV); RF.quad(Tf, F1, B1, Tb, rcol, null, NOUV); RF.quad(Tb, B1, F1, Tf, rcol, null, NOUV); } } } } }
    blds.push(BLb[bi] = { P, cx, cz, cls, seed, A, fr, rd, lu, att, ext, hw, ob });
  });


  // ---- junctions and pavements ---------------------------------------------------------------------------------------------------
  // Junction: the arms that meet at a node are sorted by direction; between two neighbouring arms the corner is closed with asphalt up to a
  // rounded kerb return (a circle tangent to both carriageway edges). Pavement: a 12 cm granite kerb, the walking surface, a short bank back to
  // the ground; it runs along built-up streets (OSM sidewalk tags first, else houses on that side), stops at the tangent point of each kerb
  // return and continues round it, so it never ends in a wedge. Driveways and car-park aisles do not interrupt it (dropped kerb).
  const KH = .12, KERB = C('#8b8a87'), KERB2 = C('#7d7c79'), WALK = C('#9a9792'), BANK = C('#6d7448'), fwh = new Map();
  for (const r of roads) if (r.kind === 2 && !r.struct && (r.t || {}).footway !== 'crossing' && r.k !== 'steps') for (const q of r.s) { if (!near(q.x, q.z, 30)) continue; const k = Math.floor(q.x / 8) + ':' + Math.floor(q.z / 8); if (!fwh.has(k)) fwh.set(k, []); fwh.get(k).push(q); }
  const fwNear = (x, z, m, tx, tz) => { const cx = Math.floor(x / 8), cz = Math.floor(z / 8); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of fwh.get((cx + a) + ':' + (cz + b)) || []) if (Math.hypot(q.x - x, q.z - z) < m && Math.abs(q.tx * tx + q.tz * tz) > .8) return true; return false; };
  const kerbRoad = r => r.drive && !r.struct && !svcMinor(r) && r.k !== 'raceway';
  const pvC = new Map(), SWWof = r => r.w < 5 ? 1.5 : 1.7;
  // per sample of one side of a way: is there a pavement (1) — side: +1 right of the direction of the way, -1 left
  const PV = (r, ri, side) => { const ck = ri * 2 + (side > 0 ? 1 : 0); if (pvC.has(ck)) return pvC.get(ck); let res = null;
    if (r.main && !r.rb && !r.struct) { const S = r.s, n = S.length, raw = new Uint8Array(n), t = r.t || {}, sl = side > 0 ? 'right' : 'left', hw = r.w / 2, W = SWWof(r); let st = t['sidewalk:' + sl] || t['sidewalk:both'] || '', any = false;
      if (!st && r.sw) st = r.sw === 'both' || r.sw === sl ? 'yes' : r.sw === 'separate' ? 'separate' : 'no';
      for (let i = 0; i < n; i++) { const q = S[i]; if (!near(q.x, q.z, 70)) continue; const mx = q.x + q.nx * side * (hw + W / 2), mz = q.z + q.nz * side * (hw + W / 2);
        if (nearRoad(mx, mz, .3, (o, oi) => oi !== ri && o.drive && !svcMinor(o) && !o.struct) >= 0) { raw[i] = 3; continue; }
        if (fwNear(mx, mz, 2.6, q.tx, q.tz)) { raw[i] = 2; any = true; continue; }   // a footway mapped along this side
        if (st === 'no' || st === 'none' || st === 'separate') { raw[i] = 3; continue; }
        raw[i] = st === 'yes' ? 2 : nearBuilding(q.x + q.nx * side * 12, q.z + q.nz * side * 12, 24) ? 1 : 0; if (raw[i]) any = true; }
      if (any) { for (let i = 0; i < n; i++) { if (raw[i] !== 0) continue; let j = i; while (j < n && raw[j] === 0) j++; if (i > 0 && j < n && j - i <= 16 && (raw[i - 1] === 1 || raw[i - 1] === 2) && (raw[j] === 1 || raw[j] === 2)) for (let k = i; k < j; k++) raw[k] = 1; i = j; }   // short gaps between houses are closed
        for (let i = 0; i < n; i++) { if (raw[i] !== 1 && raw[i] !== 2) continue; let j = i, tag = false; while (j < n && (raw[j] === 1 || raw[j] === 2)) { if (raw[j] === 2) tag = true; j++; } if (!tag && j - i < 7) for (let k = i; k < j; k++) raw[k] = 0; i = j; }   // no 10 m stubs
        res = raw.map(v => v === 1 || v === 2 ? 1 : 0); if (!res.some(v => v)) res = null; } }
    pvC.set(ck, res); return res; };
  const pvAt = (r, ri, side, d) => { const a = PV(r, ri, side); if (!a) return false; const i = clamp(Math.round(d / 2.5), 0, a.length - 1); return !!(a[i] || a[Math.max(0, i - 1)] || a[Math.min(a.length - 1, i + 1)]); };
  const qd = (a, b, c, d, col, dx, dy, dz) => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2]; if ((uy * vz - uz * vy) * dx + (uz * vx - ux * vz) * dy + (ux * vy - uy * vx) * dz >= 0) SW.quad(a, b, c, d, col); else SW.quad(d, c, b, a, col); };
  const markSw = (x, z) => { const i = Math.round(x - x0), j = Math.round(z - z0); if (i >= 0 && i <= TILE && j >= 0 && j <= TILE) sw[j * (TILE + 1) + i] = 1; };
  // cross-section at a kerb point (x, z): (mx, mz) points from the road to the land, yb = road surface there, W = width, flat = no bank (the back is a point)
  const sec = (x, z, mx, mz, yb, W, flat) => { const bx = x + mx * (W + .3), bz = z + mz * (W + .3), top = yb + KH; for (const f of [.15, .5, .85]) markSw(x + mx * W * f, z + mz * W * f);
    return [[x - mx * .025, yb - .04, z - mz * .025], [x, top, z], [x + mx * .16, top, z + mz * .16], [x + mx * W, top - .015, z + mz * W], flat ? [x + mx * W, top - .03, z + mz * W] : [bx, Math.min(top - .03, hAt(bx, bz) - .05), bz], mx, mz]; };
  const span = (A, B, cap0, cap1) => { const mx = (A[5] + B[5]) / 2, mz = (A[6] + B[6]) / 2;
    qd(A[0], A[1], B[1], B[0], KERB2, -mx, .2, -mz); qd(A[1], A[2], B[2], B[1], KERB, 0, 1, 0); qd(A[2], A[3], B[3], B[2], WALK, 0, 1, 0); qd(A[3], A[4], B[4], B[3], BANK, mx * .3, 1, mz * .3);
    for (const e of [cap0 && A, cap1 && B]) if (e) { const lo = [e[3][0], e[0][1], e[3][2]]; SW.quad(e[0], e[1], e[3], lo, KERB2); SW.quad(lo, e[3], e[1], e[0], KERB2); } };
  const cuts = new Map(), addCut = (ri, side, d0, d1) => { const k = ri * 2 + (side > 0 ? 1 : 0); if (!cuts.has(k)) cuts.set(k, []); cuts.get(k).push([d0, d1]); }, noTuft = [];
  { const J = new Map();   // node id -> arms
    roads.forEach((r, ri) => { if (!kerbRoad(r) || !r.n) return; for (let i = 0; i < r.p.length; i++) { const p = r.p[i]; if (!near(p[0], p[1], 45) || (nodeUse.get(key(p)) || 0) < 3) continue;
      for (const dir of [-1, 1]) { const dN = r.nd[i], av = dir > 0 ? r.len - dN : dN; if (av < 1.5 || (dir > 0 ? i === r.p.length - 1 : i === 0)) continue; const c = sAt(r, dN), e = sAt(r, dN + dir * Math.min(6, av)), l = Math.hypot(e.x - c.x, e.z - c.z); if (l < .5) continue;
        const id = r.n[i]; if (!J.has(id)) J.set(id, { p, arms: [] }); J.get(id).arms.push({ r, ri, dir, dN, av, dx: (e.x - c.x) / l, dz: (e.z - c.z) / l, hw: r.w / 2, q: c.q }); } } });
    for (const { p: N, arms } of J.values()) { if (arms.length < 3) continue; arms.sort((a, b) => Math.atan2(a.dz, a.dx) - Math.atan2(b.dz, b.dx)); const mine = own(N[0], N[1]); let reach = 0;
      for (let i = 0; i < arms.length; i++) { const a = arms[i], b = arms[(i + 1) % arms.length]; let th = Math.atan2(b.dz, b.dx) - Math.atan2(a.dz, a.dx); if (th <= 0) th += 6.2832; if (th > 2.9 || th < .12) continue;
        const sn = Math.sin(th), cs = Math.cos(th), s = (b.hw + a.hw * cs) / sn, t = (a.hw + b.hw * cs) / sn, sideA = a.dir, sideB = -b.dir, cutA = (d) => a.dir > 0 ? addCut(a.ri, sideA, a.dN - .01, a.dN + d) : addCut(a.ri, sideA, a.dN - d, a.dN + .01), cutB = (d) => b.dir > 0 ? addCut(b.ri, sideB, b.dN - .01, b.dN + d) : addCut(b.ri, sideB, b.dN - d, b.dN + .01);
        if (s < 0 || t < 0 || s > 28 || t > 28) { cutA(clamp(s, 3, 12)); cutB(clamp(t, 3, 12)); continue; }
        const minor = !a.r.main && !a.r.rb || !b.r.main && !b.r.rb, tn = Math.tan(th / 2); let R = minor ? 3.2 : a.r.rb || b.r.rb ? 7 : 5, tl = Math.min(R / tn, 11, a.av - s - .5, b.av - t - .5); if (tl < .25) { cutA(s + .3); cutB(t + .3); continue; } R = tl * tn;
        cutA(s + tl); cutB(t + tl); reach = Math.max(reach, s + tl, t + tl); if (!mine) continue;
        const Cx = N[0] - a.dz * a.hw + a.dx * s, Cz = N[1] + a.dx * a.hw + a.dz * s, bl = Math.hypot(a.dx + b.dx, a.dz + b.dz) || 1, Ox = Cx + (a.dx + b.dx) / bl * R / Math.sin(th / 2), Oz = Cz + (a.dz + b.dz) / bl * R / Math.sin(th / 2);
        const a0 = Math.atan2(Cz + a.dz * tl - Oz, Cx + a.dx * tl - Ox); let da = Math.atan2(Cz + b.dz * tl - Oz, Cx + b.dx * tl - Ox) - a0; while (da > 3.1416) da -= 6.2832; while (da < -3.1416) da += 6.2832;
        const ns = clamp(Math.ceil(Math.abs(da) * R / 1.1), 3, 9), Y = (x, z) => yq(a.q, x, z) + .07, nn = a.q.ab === undefined ? nS(Cx, Cz) : UP, cP = [Cx, Y(Cx, Cz), Cz], arc = [];
        for (let k = 0; k <= ns; k++) { const an = a0 + da * k / ns, x = Ox + Math.cos(an) * R, z = Oz + Math.sin(an) * R; arc.push([x, Y(x, z), z]); }
        for (let k = 0; k < ns; k++) { const p1 = arc[k], p2 = arc[k + 1]; if ((p1[2] - cP[2]) * (p2[0] - cP[0]) - (p1[0] - cP[0]) * (p2[2] - cP[2]) >= 0) RS.tri(cP, p1, p2, ASPH, [nn, nn, nn]); else RS.tri(cP, p2, p1, ASPH, [nn, nn, nn]); }
        const pa = pvAt(a.r, a.ri, sideA, a.dN + a.dir * (s + tl + 1.2)), pb = pvAt(b.r, b.ri, sideB, b.dN + b.dir * (t + tl + 1.2)); if (!pa && !pb || R < .7) continue;
        const W = Math.min(SWWof(pa ? a.r : b.r), R - .04), flat = R < SWWof(pa ? a.r : b.r) + .5, X = arc.map(p => { const l = Math.hypot(Ox - p[0], Oz - p[2]) || 1; return sec(p[0], p[2], (Ox - p[0]) / l, (Oz - p[2]) / l, p[1], W, flat); });
        for (let k = 0; k < ns; k++) span(X[k], X[k + 1], k === 0 && !pa, k === ns - 1 && !pb); }
      if (mine && reach > 0) { const P = [], R2 = reach + Math.max(...arms.map(a => a.hw)) * .6; for (let k = 0; k < 8; k++) P.push([N[0] + Math.cos(k * .7854) * R2, N[1] + Math.sin(k * .7854) * R2]); noTuft.push({ k: 'quarry', fi: 0, p: P, h: [] }); } } }
  roads.forEach((r, ri) => { if (!r.main || r.rb || r.struct) return; const hw = r.w / 2, S = r.s, W = SWWof(r);
    for (const side of [-1, 1]) { const on = PV(r, ri, side); if (!on) continue; const cs = cuts.get(ri * 2 + (side > 0 ? 1 : 0)) || [];
      for (let i = 0; i < S.length; i++) { if (!on[i]) continue; let j = i; while (j + 1 < S.length && on[j + 1]) j++;
        let segs = [[S[i].d, S[j].d]]; for (const c of cs) segs = segs.flatMap(([u0, u1]) => c[1] <= u0 || c[0] >= u1 ? [[u0, u1]] : [[u0, c[0]], [c[1], u1]].filter(x => x[1] - x[0] > 0));
        for (const [u0, u1] of segs) { if (u1 - u0 < 1) continue; const pts = [sAt(r, u0)]; for (let k = i; k <= j; k++) if (S[k].d > u0 + .5 && S[k].d < u1 - .5 && !((k & 1) && k > 0 && k < S.length - 1 && Math.abs(S[k + 1].tx - S[k - 1].tx) + Math.abs(S[k + 1].tz - S[k - 1].tz) < .02)) pts.push(S[k]); pts.push(sAt(r, u1));   // (5 m pieces where the street runs straight) if (!pts.some(q => near(q.x, q.z, 3))) continue;
          const X = pts.map(q => { const x = q.x + q.nx * side * hw, z = q.z + q.nz * side * hw; return sec(x, z, q.nx * side, q.nz * side, yq(q.q || q, x, z) + .07, W, false); });
          for (let k = 0; k < X.length - 1; k++) if (own((X[k][3][0] + X[k + 1][3][0]) / 2, (X[k][3][2] + X[k + 1][3][2]) / 2)) span(X[k], X[k + 1], k === 0, k === X.length - 2); }
        i = j; } } });

  // ---- hedges, walls, fences ---------------------------------------------------------------------------------------------------
  const HG = new Soup(), HPROF3 = [[-.5, -.3, .5], [-.54, .62, .82], [0, 1.04, 1.1], [.54, .62, .82], [.5, -.3, .5]], HPROF2 = [[-.5, -.3, .5], [-.55, .5, .78], [-.3, .98, 1.08], [.3, .98, 1.08], [.55, .5, .78], [.5, -.3, .5]], WPROF = [[-.5, -.3, .8], [-.5, 1, .95], [-.6, 1, 1], [-.6, 1.08, 1.06], [.6, 1.08, 1.06], [.6, 1, 1], [.5, 1, .95], [.5, -.3, .8]], FPROF = [[-.5, -.2, .8], [-.5, 1, 1], [.5, 1, 1], [.5, -.2, .8]];
  const box = (L, wd, hgt, col, kind, lite) => { const D = [], jit = kind === 'hedge'; for (let i = 0; i < L.length; i++) { const p = L[i]; if (i && Math.hypot(p[0] - D[D.length - 1][0], p[1] - D[D.length - 1][1]) < .3) continue; D.push(p); }
    if (D.length < 2) return; let any = false; for (const p of D) if (near(p[0], p[1], 3)) { any = true; break; } if (!any) return; const prof = jit ? (lite ? HPROF3 : HPROF2) : kind === 'fence' ? FPROF : WPROF, DG = C('#2f4a22');
    const ring = D.map((p, i) => { const a = D[Math.max(0, i - 1)], c = D[Math.min(D.length - 1, i + 1)], l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, nx = (c[1] - a[1]) / l, nz = -(c[0] - a[0]) / l, y = hAt(p[0], p[1]), h = hgt * (jit ? .88 + hash2(Math.round(p[0]), Math.round(p[1])) * .26 : 1), k = jit ? 1 + (hash2(p[1], p[0]) - .5) * .25 : 1;
      return prof.map(q => [p[0] + nx * q[0] * wd * k, y + (q[1] < 0 ? q[1] : q[1] * h), p[1] + nz * q[0] * wd * k]); });
    for (let i = 0; i < ring.length - 1; i++) { if (!own((D[i][0] + D[i + 1][0]) / 2, (D[i][1] + D[i + 1][1]) / 2)) continue; const c0 = jit ? mixC(col, DG, hash2(D[i][1], D[i][0]) * .45) : col; for (let k = 0; k < prof.length - 1; k++) HG.quad(ring[i][k], ring[i + 1][k], ring[i + 1][k + 1], ring[i][k + 1], mixC(c0, [0, 0, 0], 1 - (prof[k][2] + prof[k + 1][2]) / 2 * .9)); }
    for (const [e, p, fl] of [[ring[0], D[0], 0], [ring[ring.length - 1], D[D.length - 1], 1]]) if (own(p[0], p[1])) for (let k = 1; k < prof.length - 1; k++) { if (fl) HG.tri(e[0], e[k], e[k + 1], mixC(col, [0, 0, 0], .3)); else HG.tri(e[0], e[k + 1], e[k], mixC(col, [0, 0, 0], .3)); } };
  const HEDGEC = ['#4a6e30', '#557a36', '#3f6330', '#4f7140', '#5b7a3a'].map(C), WALLC = ['#b3ada1', '#c4bfb4', '#a39d92', '#cfc8b8', '#9d988f'].map(C), FENCEC = ['#7a6248', '#8a8d88', '#6b5a48', '#9a9488'].map(C);
  const barr = new Map(), bput = (x, z) => { const k = Math.floor(x / 8) + ':' + Math.floor(z / 8); if (!barr.has(k)) barr.set(k, []); barr.get(k).push([x, z]); };   // where something already stands in the way of an inferred boundary: mapped barriers, paths, driveways
  const bnear = (x, z, m) => { const cx = Math.floor(x / 8), cz = Math.floor(z / 8); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of barr.get((cx + a) + ':' + (cz + b)) || []) if (Math.hypot(q[0] - x, q[1] - z) < m) return true; return false; };
  const dense = L => { for (let i = 0; i < L.length; i++) { const p = L[i]; if (!near(p[0], p[1], 30)) continue; bput(p[0], p[1]); if (i) { const a = L[i - 1], n = Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1]) / 2.5); for (let k = 1; k < n; k++) bput(a[0] + (p[0] - a[0]) * k / n, a[1] + (p[1] - a[1]) * k / n); } } };
  for (const L of T.hg) { const h = hash2(L[0][0], L[0][1]); dense(L); box(L, .75 + h * .35, 1.05 + hash(h * 9.1) * .75, HEDGEC[(h * 37 | 0) % HEDGEC.length], 'hedge'); }
  for (const L of T.wl) { const h = hash2(L[0][0], L[0][1]); dense(L); box(L, .36, .7 + h * .6, WALLC[(h * 37 | 0) % WALLC.length], 'wall'); }
  for (const L of T.fc) { const h = hash2(L[0][0], L[0][1]); dense(L); box(L, .09, 1 + h * .35, FENCEC[(h * 37 | 0) % FENCEC.length], 'fence'); }
  for (const r of roads) if (!r.struct && (r.kind !== 0 || svcMinor(r) || r.k === 'service')) for (const q of r.s) if (near(q.x, q.z, 30)) bput(q.x, q.z);

  // ---- plots: what gives a house its setting -----------------------------------------------------------------------------------
  // A driveway from each house to its street where none is mapped (widening into a forecourt at the house), a hedge or low wall along the street side of each
  // garden (with a gap at the driveway, none where houses stand at the pavement), a hedge or fence between neighbouring gardens, a tree or two behind the house.
  const GARDEN = { 0: 1, 8: 1, 5: 1, 1: 1 }, bgrid = new Map(), gardenTrees = [];
  blds.forEach((b, i) => { let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9; for (const p of b.P) { bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); bz0 = Math.min(bz0, p[1]); bz1 = Math.max(bz1, p[1]); }
    for (let a = Math.floor(bx0 / 16); a <= Math.floor(bx1 / 16); a++) for (let c = Math.floor(bz0 / 16); c <= Math.floor(bz1 / 16); c++) { const k = a + ':' + c; if (!bgrid.has(k)) bgrid.set(k, []); bgrid.get(k).push(b); } });
  const inBld = (x, z, not) => { for (const b of bgrid.get(Math.floor(x / 16) + ':' + Math.floor(z / 16)) || []) if (b !== not && inPoly(b.P, x, z)) return true; return false; };
  const ownerAt = (x, z, m) => { const cx = Math.floor(x / 16), cz = Math.floor(z / 16), n = Math.ceil(m / 16); let bd = m, bb = -1; for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const p of bh.get((cx + a) + ':' + (cz + b)) || []) { const d = Math.hypot(p[0] - x, p[1] - z); if (d < bd) { bd = d; bb = p[2]; } } return bb < 0 ? null : BLb[bb]; };
  const drives = [], DRC = [mixC(ASPH, [1, 1, 1], .06), C('#a7a39b'), C('#a59a80'), C('#8f8b84')];
  for (const b of blds) { if (!b.fr || b.canopy || !(GARDEN[b.cls] || b.cls === 2 && b.A > 16 && b.A < 60)) continue; const r = b.fr.r; if (svcMinor(r) || r.kind !== 0 || r.struct || b.rd < 2.5 || b.rd > 30) continue; const P = b.P;
    if (P.some(p => nearRoad(p[0], p[1], 5, o => o.k === 'service' || o.k === 'track') >= 0)) continue;   // a mapped driveway or yard road already reaches the house
    let bm = null, be = 0, bdm = 1e9; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < 2.2) continue; const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], d = Math.hypot(m[0] - b.fr.q.x, m[1] - b.fr.q.z); if (((b.fr.q.x - m[0]) * (q[1] - p[1]) - (b.fr.q.z - m[1]) * (q[0] - p[0])) / (l * d || 1) > .4 && d < bdm) { bdm = d; bm = m; be = l; } }
    if (!bm) continue; const S = r.s, i0 = clamp(Math.round(b.fr.q.d / 2.5), 0, S.length - 1); let qn = b.fr.q, qd = 1e9; for (let i = Math.max(0, i0 - 8); i <= Math.min(S.length - 1, i0 + 8); i++) { const d = Math.hypot(S[i].x - bm[0], S[i].z - bm[1]); if (d < qd) { qd = d; qn = S[i]; } }
    const side = (bm[0] - qn.x) * qn.nx + (bm[1] - qn.z) * qn.nz > 0 ? 1 : -1, E = [qn.x + qn.nx * side * (r.w / 2 + .05), qn.z + qn.nz * side * (r.w / 2 + .05)], len = Math.hypot(E[0] - bm[0], E[1] - bm[1]); if (len < 2.5 || len > 32) continue;
    const dx = (E[0] - bm[0]) / len, dz = (E[1] - bm[1]) / len; let ok = true; for (let t = 1; t < len - .5 && ok; t += 1.5) { const x = bm[0] + dx * t, z = bm[1] + dz * t; if (inBld(x, z, null) || nearRoad(x, z, .4, o => o !== r && o.drive) >= 0) ok = false; } if (!ok) continue;
    const w1 = b.cls === 1 ? 4.6 : b.cls === 2 ? 2.6 : 3, w0 = clamp(be * .8, w1, b.cls === 1 ? 9 : 6.5), dv = { m: bm, E, dx, dz, len }; drives.push(dv); for (let t = 0; t <= len; t += 2) bput(bm[0] + dx * t, bm[1] + dz * t);
    if (b.ghost) continue; const col = DRC[b.cls === 5 ? 2 : (b.seed * 71 | 0) % DRC.length], st = []; for (let t = -.25; t < len; t += 2.5) st.push(t); st.push(len);
    const pt = st.map(t => { const w = t < 3.5 ? lerp(w0, w1, clamp(t / 3.5, 0, 1)) : t > len - 2 ? w1 + (t - len + 2) * .8 : w1, x = bm[0] + dx * t, z = bm[1] + dz * t, L = [x - dz * w / 2, 0, z + dx * w / 2], Rr = [x + dz * w / 2, 0, z - dx * w / 2]; L[1] = hAt(L[0], L[2]) + .05; Rr[1] = hAt(Rr[0], Rr[2]) + .05; return [L, Rr]; });
    for (let i = 0; i < pt.length - 1; i++) RS.quad(pt[i][0], pt[i + 1][0], pt[i + 1][1], pt[i][1], col, [UP, UP, UP, UP]);
 }
  const driveNear = (x, z, m) => { for (const d of drives) { const t = clamp((x - d.m[0]) * d.dx + (z - d.m[1]) * d.dz, 0, d.len); if (Math.hypot(d.m[0] + d.dx * t - x, d.m[1] + d.dz * t - z) < m) return true; } return false; };
  { const styleOf = b => { const h = hash(b.seed * 41.7); return b.cls === 5 ? (h < .45 ? 2 : 0) : b.cls === 1 ? (h < .45 ? 1 : 0) : h < .4 ? 1 : h < .68 ? 2 : h < .78 ? 3 : 0; };   // 1 hedge, 2 low wall, 3 fence, 0 open
    const emit = (run, b, st) => { if (run.length < 3) return; const h = hash(b.seed * 47.3); if (st === 1) box(run, .62 + h * .2, .95 + h * .55, HEDGEC[(h * 29 | 0) % HEDGEC.length], 'hedge'); else if (st === 2) box(run, .24, .4 + h * .45, WALLC[(h * 29 | 0) % WALLC.length], 'wall'); else box(run, .08, .9 + h * .3, FENCEC[(h * 29 | 0) % FENCEC.length], 'fence'); };
    const sides = [];
    roads.forEach((r, ri) => { if (!r.main || r.rb || r.struct) return; const S = r.s, hw = r.w / 2;
      for (const side of [-1, 1]) { const on = PV(r, ri, side), cs = cuts.get(ri * 2 + (side > 0 ? 1 : 0)) || []; let run = [], cur = null, cst = 0, prev = null;
        const flush = () => { if (cur) emit(run, cur, cst); run = []; cur = null; };
        for (let i = 0; i < S.length; i++) { const q = S[i]; if (!near(q.x, q.z, 8)) { flush(); prev = null; continue; }
          const o = hw + (on && on[i] ? SWWof(r) + .5 : 1.1), x = q.x + q.nx * side * o, z = q.z + q.nz * side * o; let b = null;
          if (!cs.some(c => q.d > c[0] - 1.5 && q.d < c[1] + 1.5)) { b = ownerAt(x + q.nx * side * 5, z + q.nz * side * 5, 24); if (b && (!GARDEN[b.cls] || b.rd < 3 || (b.cx - x) * q.nx * side + (b.cz - z) * q.nz * side < 2)) b = null; }
          const free = b && !nearBuilding(x, z, 2.2) && nearRoad(x, z, 1.2, (o2, oi) => oi !== ri) < 0, st = free ? styleOf(b) : 0;
          if (free && prev && prev.b !== b && prev.i === i - 1 && hash(prev.b.seed + b.seed) < .75) sides.push({ x: (x + prev.x) / 2, z: (z + prev.z) / 2, nx: q.nx * side, nz: q.nz * side, h: hash(prev.b.seed * 3.1 + b.seed) });
          prev = free ? { b, i, x, z } : null;
          if (!free || !st || bnear(x, z, 2.3)) { flush(); continue; }
          if (cur !== b) { flush(); cur = b; cst = st; } run.push([x, z]); }
        flush(); } });
    // the rest of the plot: a rectangle round the house (its own axes), kept only where this house is the nearest one, open towards the street
    for (const b of blds) { if (!b.ob || !GARDEN[b.cls] || b.canopy || b.att >= 2) continue; const h0 = hash(b.seed * 83.1), st = b.cls === 1 ? (h0 < .2 ? 1 : 0) : b.cls === 5 ? (h0 < .25 ? 1 : h0 < .4 ? 3 : 0) : h0 < .38 ? 1 : h0 < .6 ? 3 : 0, o = b.ob;
      const he = b.ext / 2 + 5 + hash(b.seed * 87.3) * 3.5, hv = b.hw + 5 + hash(b.seed * 89.9) * 3.5, K = [[-he, -hv], [he, -hv], [he, hv], [-he, hv]].map(k => [o.x + o.rx * k[0] + o.ax * k[1], o.z + o.rz * k[0] + o.az * k[1]]);
      if (!K.some(k => near(k[0], k[1], 2))) continue;
      const okPt = (x, z) => ownerAt(x, z, 30) === b && !inBld(x, z, null) && nearRoad(x, z, 1.6) < 0 && !bnear(x, z, 2) && !driveNear(x, z, 2.2);
      if (st) for (let e = 0; e < 4; e++) { const p = K[e], q = K[(e + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]), mx = (p[0] + q[0]) / 2, mz = (p[1] + q[1]) / 2; if (hash(b.seed * 91 + e) < .25) continue;
        if (b.fr && b.rd < 26) { const dl = Math.hypot(b.fr.q.x - b.cx, b.fr.q.z - b.cz) || 1; if (((mx - b.cx) * (b.fr.q.x - b.cx) + (mz - b.cz) * (b.fr.q.z - b.cz)) / (dl * Math.hypot(mx - b.cx, mz - b.cz)) > .6) continue; }   // the street side is the frontage's business
        const n = Math.max(2, Math.round(l / 6)); let run = []; const fl = () => { if (run.length >= 2) { if (st === 1) box(run, .62 + h0 * .2, 1 + h0 * .7, HEDGEC[(h0 * 31 | 0) % HEDGEC.length], 'hedge', true); else box(run, .08, .95 + h0 * .3, FENCEC[(h0 * 31 | 0) % FENCEC.length], 'fence'); } run = []; };
        for (let k = 0; k <= n; k++) { const x = p[0] + (q[0] - p[0]) * k / n, z = p[1] + (q[1] - p[1]) * k / n; if (okPt(x, z)) run.push([x, z]); else fl(); } fl(); }
      if (b.ghost || b.cls === 1 && h0 > .5) continue;   // garden trees: in the corners of the plot
      const nt = hash(b.seed * 51.3) < .05 ? 2 : hash(b.seed * 51.3) < .27 ? 1 : 0; /* every tree costs the asset module some thousand triangles close up: about one garden in four has one */ for (let k = 0; k < nt; k++) { const c = (hash(b.seed * 61.7 + k) * 4) | 0, f = .55 + hash(b.seed * 67.1 + k) * .3, g = .55 + hash(b.seed * 69.3 + k) * .3, x = o.x + (K[c][0] - o.x) * f, z = o.z + (K[c][1] - o.z) * g;
        if (okPt(x, z) && !nearBuilding(x, z, 2.5)) gardenTrees.push([x, z, .55 + hash(b.seed * 73 + k) * .4, hash(b.seed * 79 + k) < .2 ? 1 : 0]); } }
    // between two gardens: from the street boundary back as far as the houses reach
    for (const s of sides) { const L = []; for (let t = 0; t <= 17; t += 2) { const x = s.x + s.nx * t, z = s.z + s.nz * t; if (nearBuilding(x, z, 1.4) || inBld(x, z, null) || nearRoad(x, z, 1.5) >= 0 || t > 1 && bnear(x, z, 1.6)) break; L.push([x, z]); } if (L.length < 4) continue;
      if (s.h < .55) box(L, .6 + s.h * .3, 1.1 + s.h * .8, HEDGEC[(s.h * 53 | 0) % HEDGEC.length], 'hedge'); else box(L, .08, 1 + s.h * .3, FENCEC[(s.h * 53 | 0) % FENCEC.length], 'fence'); } }

  // ---- trees (forests are planted on one area-wide lattice, so neighbours never plant the same tree twice) -------------------
  const trees = [], addTree = (x, z, s, t, pad = .6) => { if (!own(x, z) || nearRoad(x, z, pad) >= 0) return; trees.push(x, hAt(x, z), z, s, t, hash2(x, z)); }, planted = new Set();
  const seenFrom = new Set(); for (const r of roads) if (r.drive) for (const q of r.s) { const a = Math.floor(q.x / 25), b = Math.floor(q.z / 25); for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) seenFrom.add((a + i) * 4096 + b + j); }   // 25 m cells within 50-75 m of a carriageway
  for (const p of T.tr) addTree(p[0], p[1], .8 + hash2(p[0], p[1]) * .6, 0); for (const g of rbTrees) addTree(g[0], g[1], g[2], g[3]);
  for (const g of gardenTrees) if (!nearBuilding(g[0], g[1], 2.6) && !inBld(g[0], g[1], null) && nearRoad(g[0], g[1], 2.5) < 0 && !bnear(g[0], g[1], 1.5)) addTree(g[0], g[1], g[2], g[3]);
  for (const a of T.ar) { const P = a.p;
    if (a.k === 'tree_row') { let acc = 0; for (let i = 1; i < P.length; i++) { const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); for (let d = -acc; d < l; d += 9) if (d >= 0) addTree(P[i - 1][0] + (P[i][0] - P[i - 1][0]) * d / l, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * d / l, 1 + hash(d + i) * .4, 0); acc = (acc + l) % 9; } continue; }
    const forest = a.k === 'forest' || a.k === 'wood', orch = a.k === 'orchard'; if (!forest && !orch) continue; const st = forest ? 7.2 : 7.5;
    let ax0 = 1e9, ax1 = -1e9, az0 = 1e9, az1 = -1e9; for (const p of P) { ax0 = Math.min(ax0, p[0]); ax1 = Math.max(ax1, p[0]); az0 = Math.min(az0, p[1]); az1 = Math.max(az1, p[1]); }
    for (let i = Math.ceil(Math.max(ax0, x0 - 4) / st), ie = Math.min(ax1, x1 + 4) / st; i <= ie; i++) for (let j = Math.ceil(Math.max(az0, z0 - 4) / st), je = Math.min(az1, z1 + 4) / st; j <= je; j++) { const x = i * st, z = j * st, jx = x + (hash2(x, z) - .5) * st * .9, jz = z + (hash2(z, x) - .5) * st * .9, pk = (forest ? 'f' : 'o') + i + ':' + j;
      if (forest && hash2(x * .37, z * .61) < .6 && !seenFrom.has(Math.floor(jx / 25) * 4096 + Math.floor(jz / 25))) continue;   // deep inside a wood, more than 50 m from any carriageway, three trees in five are left out (the dark ground picture carries the wood there)
      if (own(jx, jz) && !planted.has(pk) && inPoly(P, jx, jz) && !a.h.some(h => inPoly(h, jx, jz)) && !nearBuilding(jx, jz, 3)) { planted.add(pk); addTree(jx, jz, forest ? 1.0 + hash2(jx, jz) * .6 : .6, forest && hash2(jz, jx) < .16 ? 1 : 0, forest ? 2.6 : 1.2); } } }   // forest trees keep their trunks 2.6 m from a carriageway: the crowns still meet over a lane, the branches do not sweep it
  out.trees = new Float32Array(trees);

  out.roads = RS.out(false); out.marks = MK.out(false); out.walks = SW.out(true); out.walls = WS.out(false); out.roofs = RF.out(true); out.hedges = HG.out(true);
  // what the land-use picture needs (drawn by drawLand, in the worker when it has a canvas, else on the main thread)
  out.land = { x0, z0, nb, areas: T.ar.filter(a => a.k !== 'tree_row').map(a => ({ k: a.k, fi: a.fi, p: a.p, h: a.h })), blds: blds.map(b => ({ P: b.P, c: b.cls || 0, cn: b.canopy ? 1 : 0 })), roads: roads.map(r => ({ p: r.p, w: r.w, kind: r.kind, st: r.struct, sv: svcMinor(r) ? 1 : 0 })), plazas: T.r.map(roadOf).filter(r => r.area).map(r => r.p) };
  // for assets.makeProps on the main thread: this tile's road indices, building outlines (its own and the neighbours' near the border), land-use areas
  out.aux = { ri: T.r, blds: blds.map(b => ({ P: b.P, ghost: b.ghost ? 1 : 0 })), areas: T.ar.concat(noTuft) };   // noTuft: paved junction mouths (as a 'hard' area the verge grass keeps out of)
  out.stats = { roads: roads.length, lifted, buildings: blds.filter(b => !b.ghost).length, trees: trees.length / 6, tris: out.terrain.index.length / 3 + [out.roads, out.marks, out.walks, out.walls, out.roofs, out.hedges].reduce((s, g) => s + g.position.length / 9, 0) | 0 };
  out.ms = Date.now() - t0; return out;
}

// height questions about one built tile, answered from its typed arrays (so they work on either side of the worker boundary)
export function makeQueries(o) { const { x0, z0 } = o, q = o.q, QI = q.QI, qn = QI.n, QC = 10, x1 = x0 + TILE, z1 = z0 + TILE;
  const G = { x0: x0 - 2.5, z0: z0 - 2.5, step: 2.5, nx: FN + 2, nz: FN + 2, h: q.G }, G0 = { x0: x0 - HMARGIN, z0: z0 - HMARGIN, step: HSTEP, nx: HN, nz: HN, h: q.G0 }, GS = { ...G0, h: q.GS };
  const miss = []; { let k = 0; for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { if (!a && !b) continue; if (!(q.nb >> k & 1)) miss.push([x0 + a * TILE, z0 + b * TILE]); k++; } }
  const edge = (x, z) => { let e = 1e9; for (const m of miss) { const dx = Math.max(m[0] - x, 0, x - m[0] - TILE), dz = Math.max(m[1] - z, 0, z - m[1] - TILE), d = Math.hypot(dx, dz); if (d < e) e = d; } return e; };
  const hS = miss.length ? (x, z) => { const e = edge(x, z); return e >= 60 ? tri(GS, x, z) : lerp(tri(G0, x, z), tri(GS, x, z), sstep(20, 60, e)); } : (x, z) => tri(GS, x, z);
  const hAt = (x, z) => x >= G.x0 && x <= x1 + 2.5 && z >= G.z0 && z <= z1 + 2.5 ? tri(G, x, z) : tri(G0, x, z);
  // the drivable sample that matters at a point: reach = extra metres beside the carriageway; a road at ground level wins over a
  // bridge above it unless deck is asked for (see world.js: the route knows whether it is on the bridge or under it)
  const find = (x, z, reach, deck) => { const cx = Math.floor((x - QI.x0) / QC), cz = Math.floor((z - QI.z0) / QC), w = reach > 2 ? 2 : 1, dr = deck ? Math.max(1.6, reach) : reach; let best = -1, bd = reach, bb = -1, bbd = dr;
    for (let b = cz - w; b <= cz + w; b++) { if (b < 0 || b >= qn) continue; for (let a = cx - w; a <= cx + w; a++) { if (a < 0 || a >= qn) continue; for (let m = QI.start[b * qn + a], e = QI.start[b * qn + a + 1]; m < e; m++) { const k = QI.item[m], d = Math.hypot(QI.sx[k] - x, QI.sz[k] - z) - QI.shw[k]; if (QI.sfl[k] & 1) { if (d < bbd) { bbd = d; bb = k; } } else if (d < bd) { bd = d; best = k; } } } }
    // On a bridge (deck asked) the deck also carries a point up to 1.6 m beside its ribbon: a bridge mapped as parallel ways leaves a strip of up to 3 m between the
    // ribbons (decked over when drawn, see beside() in buildTile) — a car driving there must not drop to the road underneath.
    return deck && bb >= 0 && bbd < dr ? bb : best >= 0 && (bb < 0 || bd <= 0 || bbd > 0) ? best : bb; };
  const yOf = (k, x, z) => QI.sfl[k] & 16 ? QI.sy[k] : levelY(hS, QI.sx[k], QI.sz[k], QI.stx[k], QI.stz[k], QI.sjw[k], QI.sjd[k], QI.sjx[k], QI.sjz[k], QI.sjtx[k], QI.sjtz[k], x, z) + QI.sy[k];
  const sw = q.sw, swAt = (x, z) => { const i = Math.round(x - x0), j = Math.round(z - z0); return i >= 0 && i <= TILE && j >= 0 && j <= TILE && sw[j * (TILE + 1) + i]; };
  return { hAt, hS,
    hRoad: (x, z, deck) => { const k = find(x, z, 7, deck); return k >= 0 ? yOf(k, x, z) : hS(x, z); },   // the road surface here (or the graded ground a road would lie on)
    surface: (x, z, deck) => { const k = find(x, z, 0, deck); if (k >= 0) return yOf(k, x, z) + .07; if (swAt(x, z)) { const k2 = find(x, z, 3.5, deck); return (k2 >= 0 ? yOf(k2, x, z) : hS(x, z)) + .2; } return hAt(x, z); },   // what a wheel or a foot stands on
    onRoad: (x, z) => find(x, z, 0, false) >= 0,   // is this point on a carriageway (any level)
    onBridge: (x, z) => { const k = find(x, z, 0, true); return k >= 0 && !!(QI.sfl[k] & 1); } }; }

// top-down colour map of one tile (2 px per metre): land use, gardens and yards round the buildings, verges. c: a 2D canvas context of (TILE * 2)²
export function drawLand(c, L) { const S = 2, { x0, z0 } = L;
  const ring = P => { for (let i = 0; i < P.length; i++) { const p = P[i]; if (i) c.lineTo((p[0] - x0) * S, (p[1] - z0) * S); else c.moveTo((p[0] - x0) * S, (p[1] - z0) * S); } }, path = P => { c.beginPath(); ring(P); };
  const COL = { residential: '#7c9447', farmland: null, meadow: '#7f9a45', grass: '#84a34a', park: '#7fa348', garden: '#7c9d47', forest: '#4b5f2d', wood: '#4b5f2d', scrub: '#62773a', orchard: '#7a9645', allotments: '#84874c', cemetery: '#839a58', pitch: '#6da24a', playground: '#a79f86',
    parking: '#5f6062', industrial: '#84827d', retail: '#7b7a78', commercial: '#807f7b', vineyard: '#8a9647', farmyard: '#9a917c', quarry: '#b0a690', railway: '#7b756c', water: '#44657c', grassland: '#869c48' };
  const FARM = ['#b8a55c', '#8ea04a', '#9a8a5a', '#a3ad55', '#c2b269', '#7f9647'];
  const order = ['residential', 'farmland', 'meadow', 'grassland', 'orchard', 'vineyard', 'allotments', 'industrial', 'commercial', 'retail', 'farmyard', 'quarry', 'railway', 'grass', 'park', 'garden', 'cemetery', 'scrub', 'forest', 'wood', 'pitch', 'playground', 'water', 'parking'];
  for (const k of order) for (const a of L.areas) { if (a.k !== k) continue; c.beginPath(); ring(a.p); c.closePath(); for (const h of a.h || []) { ring(h); c.closePath(); } c.fillStyle = k === 'farmland' ? FARM[a.fi % FARM.length] : COL[k]; c.fill('evenodd'); }   // holes of multipolygons stay open
  // the ground round each building, by its type (see buildTile): garden, cobbles, farmyard gravel, asphalt yard; then a paved apron along the walls
  c.lineJoin = c.lineCap = 'round'; const B = L.blds.map(b => b.P ? b : { P: b, c: 0 });
  const YARD = { 0: ['rgba(104,140,62,.8)', 13], 8: ['rgba(110,146,66,.8)', 13], 1: ['rgba(112,142,68,.75)', 11], 4: ['rgba(142,137,128,.9)', 7], 5: ['rgba(160,150,126,.85)', 11], 6: ['rgba(118,117,116,.9)', 15], 7: ['rgba(112,112,113,.9)', 16], 9: ['rgba(158,152,140,.85)', 8], 2: ['rgba(140,136,120,.6)', 3] };
  for (const pass of [0, 1, 4, 6]) for (const b of B) { const y = YARD[b.c]; if (!y || b.cn || (pass === 0) !== (b.c === 0 || b.c === 8 || b.c === 1) || pass && pass !== 1 && b.c !== pass && !(pass === 6 && b.c === 7) && !(pass === 4 && (b.c === 5 || b.c === 9 || b.c === 2))) continue; if (pass === 1) continue; path(b.P); c.closePath(); c.strokeStyle = y[0]; c.lineWidth = y[1] * S; c.stroke(); }
  for (const b of B) { path(b.P); c.closePath(); if (!b.cn) { c.strokeStyle = b.c === 6 || b.c === 7 ? 'rgba(150,149,146,.8)' : 'rgba(152,146,132,.8)'; c.lineWidth = (b.c === 6 || b.c === 7 ? 3.2 : 2.2) * S; c.stroke(); } c.fillStyle = b.cn ? '#77767a' : '#8b867b'; c.fill(); }
  for (const r of L.roads) { if (r.st === 1) continue; path(r.p); c.strokeStyle = r.kind === 1 ? 'rgba(150,140,112,.9)' : 'rgba(118,112,96,.85)'; c.lineWidth = (r.w + (r.kind === 0 ? (r.sv ? .6 : 1.6) : .8)) * S; c.stroke(); }
  for (const P of L.plazas) { path(P); c.closePath(); c.fillStyle = '#9b9488'; c.fill(); }
}

// graph.json stores coordinates as flat centimetre integers: back to [[x, z], …] (in place)
export function expandGraph(G) { const un = a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([a[i] / 100, a[i + 1] / 100]); return o; };
  for (const r of G.roads) if (typeof r.p[0] === 'number') r.p = un(r.p); G.rails = (G.rails || []).map(p => typeof p[0] === 'number' ? un(p) : p);
  if (!(G.mid.h instanceof Float32Array)) G.mid.h = Float32Array.from(G.mid.h, v => v / 100); if (!(G.far.h instanceof Float32Array)) G.far.h = Float32Array.from(G.far.h); return G; }

// fetch + decode + build one tile; the land-use picture is drawn here when this thread can (OffscreenCanvas), else left to the caller.
// Returns [result, transferables]: only typed arrays, an ImageBitmap and plain data, so it can cross the worker boundary.
export async function makeTile(url, roadOf) { const res = await fetch(url); if (!res.ok) throw new Error(url + ' ' + res.status);
  const t0 = performance.now(), o = buildTile(decodeTile(await res.arrayBuffer()), roadOf); delete o.fn;
  if (typeof OffscreenCanvas !== 'undefined') { try { const cv = new OffscreenCanvas(TILE * 2, TILE * 2), c = cv.getContext('2d'); if (c) { drawLand(c, o.land); o.bitmap = cv.transferToImageBitmap(); o.land = null; } } catch (e) { o.bitmap = null; } }
  o.ms = performance.now() - t0; const tr = []; for (const k of ['terrain', 'roads', 'marks', 'walks', 'walls', 'roofs', 'hedges']) for (const a of Object.values(o[k])) tr.push(a.buffer);
  tr.push(o.trees.buffer, o.q.G.buffer, o.q.G0.buffer, o.q.GS.buffer, o.q.MID.buffer, o.q.sw.buffer); for (const a of Object.values(o.q.QI)) if (a && a.buffer) tr.push(a.buffer); if (o.bitmap) tr.push(o.bitmap);
  return [o, tr]; }
