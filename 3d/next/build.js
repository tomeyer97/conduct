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
const MAIN = { primary: 1, secondary: 1, tertiary: 1, unclassified: 1, residential: 1, living_street: 1 };
const key = p => Math.round(p[0] * 2) + ':' + Math.round(p[1] * 2);
export function prepRoad(r) { if (r.s || r.skip) return r;
  if (r.area || !(r.k in WIDTH) || r.p.length < 2) { r.skip = 1; return r; }
  const mw = r.k === 'motorway';
  r.w = r.w && r.w < 14 && !mw ? r.w : mw ? Math.max(2, r.lanes || 2) * 3.65 + 3.3 : r.lanes >= 2 && (MAIN[r.k] || r.k === 'trunk') ? Math.max(WIDTH[r.k], r.lanes * 3.3) : r.lanes >= 2 && /_link$/.test(r.k) ? r.lanes * 3.5 + 1.5 : r.rb ? 6.5 : WIDTH[r.k];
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
  return r; }

// ---- tile file: [u32 json length][json][pad to 2][int16 row-delta heights, HN x HN, (h - 300 m) * 50] ----------------------
export function decodeTile(buf) { const dv = new DataView(buf), n = dv.getUint32(0, true), T = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), off = 4 + n + (n & 1), H = new Float32Array(HN * HN);
  let q = 0; for (let i = 0; i < HN * HN; i++) { q = (q + dv.getInt16(off + i * 2, true)) & 65535; H[i] = q / 50 + 300; }
  const ox = Math.round(T.x0 * 100), oz = Math.round(T.z0 * 100), pts = a => { const o = []; for (let i = 0; i < a.length; i += 2) o.push([(ox + a[i]) / 100, (oz + a[i + 1]) / 100]); return o; };
  T.H = H; T.mid = { x0: T.x0 - 100, z0: T.z0 - 100, step: 100, nx: 8, nz: 8, h: Float32Array.from(T.mid, v => v / 100) };
  T.bl = T.bl.map(b => ({ own: b[0], lv: b[1], h: b[2], kind: b[3], roof: b[4], p: pts(b[5]) })); T.ar = T.ar.map(a => ({ k: a[0], fi: a[1], p: pts(a[2]) }));
  T.tr = pts(T.tr); T.cr = pts(T.cr); T.mr = pts(T.mr); T.hg = T.hg.map(pts); T.wl = T.wl.map(pts); return T; }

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
  // spatial index of the drivable samples within 30 m of the tile: typed arrays, so the main thread can ask the same questions
  const QM = 30, QC = 10, qn = Math.ceil((TILE + 2 * QM) / QC), sx = [], sz = [], shw = [], sfl = [], sy = [], sri = [], si = [], cells = Array.from({ length: qn * qn }, () => []);
  roads.forEach((r, ri) => { if (!r.drive) return; const fl = (r.struct === 1 ? 1 : 0) | (r.struct === 2 ? 2 : 0) | (r.main || r.rb || r.k === 'raceway' ? 4 : 0) | (r.main || r.k === 'service' ? 8 : 0);   // + 16: this sample has an absolute height
    r.s.forEach((q, i) => { if (!near(q.x, q.z, QM - .01)) return; const k = Math.floor((q.z - z0 + QM) / QC) * qn + Math.floor((q.x - x0 + QM) / QC); cells[k].push(sx.length); sx.push(q.x); sz.push(q.z); shw.push(r.w / 2); sfl.push(q.ab === undefined ? fl : fl | 16); sy.push(q.ab === undefined ? q.yo : q.ab); sri.push(ri); si.push(i); }); });
  const QI = { x0: x0 - QM, z0: z0 - QM, n: qn, start: new Uint32Array(qn * qn + 1), item: new Uint32Array(sx.length), sx: new Float32Array(sx), sz: new Float32Array(sz), shw: new Float32Array(shw), sfl: new Uint8Array(sfl), sy: new Float32Array(sy) };
  { let k = 0; cells.forEach((c, i) => { QI.start[i] = k; for (const v of c) QI.item[k++] = v; }); QI.start[qn * qn] = k; }
  const yq = (q, x, z) => q.ab === undefined ? hS(x, z) + q.yo : q.ab;   // road surface height at (x, z) beside sample q
  // nearest drivable sample whose carriageway (+ pad) covers the point; pred(road, roadIndex) filters
  const nearRoad = (x, z, pad, pred) => { const cx = Math.floor((x - QI.x0) / QC), cz = Math.floor((z - QI.z0) / QC); let best = -1, bd = 1e9;
    for (let b = cz - 1; b <= cz + 1; b++) { if (b < 0 || b >= qn) continue; for (let a = cx - 1; a <= cx + 1; a++) { if (a < 0 || a >= qn) continue; for (let m = QI.start[b * qn + a], e = QI.start[b * qn + a + 1]; m < e; m++) { const k = QI.item[m]; if (pred && !pred(roads[sri[k]], sri[k])) continue; const d = Math.hypot(QI.sx[k] - x, QI.sz[k] - z) - QI.shw[k] - pad; if (d < bd) { bd = d; best = k; } } } }
    return bd < 0 ? best : -1; };

  // ---- shape the terrain to the carriageways: flat shoulder beside the road, then a short bank back to the natural ground ----
  // Each ground point follows the nearest road; but on a carriageway and 2.6 m (one ground cell) beside it the LOWEST road there wins, so a road that
  // passes under an embankment gets its passage (with near-vertical sides) instead of being buried. A bridge is left alone (the ground stays in the valley) except
  // where its deck lies on the ground anyway; a tunnel becomes an open cutting at the level of its portals.
  const E = new Float32Array(G.nx * G.nz).fill(1e9), EY = new Float32Array(G.nx * G.nz), EI = new Uint8Array(G.nx * G.nz), ER = new Int32Array(G.nx * G.nz).fill(-1), ES = new Int32Array(G.nx * G.nz);
  roads.forEach((r, ri) => { if (!(r.kind === 0 || r.k === 'track')) return; const hw = r.w / 2, R = hw + 9.5, n = Math.ceil(R / 2.5), S = r.s, a = S[0], b = S[S.length - 1];
    const cutA = r.ab && a.ab !== undefined, cutB = r.ab && b.ab !== undefined;   // this end meets a bridge deck: the ground is not built up beyond it, under the bridge
    S.forEach((q, qi) => { if (!near(q.x, q.z, R + 3)) return; if (r.struct === 1 && Math.max(tri(G0, q.x, q.z), tri(G0, q.x + q.nx * hw, q.z + q.nz * hw), tri(G0, q.x - q.nx * hw, q.z - q.nz * hw)) < q.ab - .6) return; const ci = Math.round((q.x - G.x0) / 2.5), cj = Math.round((q.z - G.z0) / 2.5);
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

  // ---- carriageways, paths, paint ------------------------------------------------------------------------------------------
  const ASPH = C('#77736d'), GRAVEL = C('#a59a80'), PAVE = C('#8d8b86'), STONE = C('#9b9488'), CONC = C('#a9a69e'), CONC2 = C('#8f8c85'), RAILC = C('#8e9499');
  const WHITE = C('#e9e8e2'), YELLOW = C('#e8b100'), KERB = C('#b9b5ab'), WALK = C('#99968f');
  const RS = new Soup(), MK = new Soup(), SW = new Soup(), UP = [0, 1, 0];
  const nS = (x, z) => { const e = 2.5, dx = hS(x + e, z) - hS(x - e, z), dz = hS(x, z + e) - hS(x, z - e), l = Math.hypot(dx, 2 * e, dz); return [-dx / l, 2 * e / l, -dz / l]; };
  roads.forEach((r, ri) => { const hw = r.w / 2, S = r.s, off = r.kind === 0 ? .07 : r.kind === 2 ? .05 : .035, onS = r.kind === 0 || r.k === 'track';
    const Y = r.struct || onS ? (x, z, o, q) => yq(q, x, z) + o : (x, z, o) => hAt(x, z) + o;
    const nAt = q => q.ab === undefined ? nS(q.x, q.z) : UP;
    const col = r.kind === 1 ? GRAVEL : r.kind === 2 ? (r.k === 'pedestrian' ? STONE : PAVE) : ASPH;
    const mine = i => own((S[i].x + S[i + 1].x) / 2, (S[i].z + S[i + 1].z) / 2);
    let any = false; for (let i = 0; i < S.length - 1 && !any; i++) any = mine(i); if (!any && !own(S[0].x, S[0].z) && !own(S[S.length - 1].x, S[S.length - 1].z)) return;
    const pt = (q, oo, o2) => { const x = q.x + q.nx * oo, z = q.z + q.nz * oo; return [x, Y(x, z, o2, q), z]; };
    const under = q => r.kind !== 0 && !r.struct && nearRoad(q.x, q.z, -.2) >= 0;   // paths and tracks stop at the carriageway edge instead of lying on it
    for (let i = 0; i < S.length - 1; i++) { if (!mine(i) || under(S[i]) && under(S[i + 1])) continue; const a = S[i], b = S[i + 1], na = nAt(a), nb2 = nAt(b), aL = pt(a, -hw, off), aC = pt(a, 0, off), aR = pt(a, hw, off), bL = pt(b, -hw, off), bC = pt(b, 0, off), bR = pt(b, hw, off);
      RS.quad(aL, aC, bC, bL, col, [na, na, nb2, nb2]); RS.quad(aC, aR, bR, bC, col, [na, na, nb2, nb2]);
      if (r.k === 'motorway' && !r.struct) { const o = -hw - .55, A = pt(a, o, 0), Bq = pt(b, o, 0), up = (p, h) => [p[0], p[1] + h, p[2]];   // median crash barrier on the left of each carriageway
        SW.quad(up(A, .45), up(A, .78), up(Bq, .78), up(Bq, .45), RAILC); SW.quad(up(Bq, .45), up(Bq, .78), up(A, .78), up(A, .45), RAILC);
        if (i % 2 === 0) { const P0 = [A[0] - a.tx * .05, A[1] - .2, A[2] - a.tz * .05], P1 = [A[0] + a.tx * .05, A[1] - .2, A[2] + a.tz * .05]; SW.quad(P0, up(P0, .9), up(P1, .9), P1, RAILC); SW.quad(P1, up(P1, .9), up(P0, .9), P0, RAILC); } }
      if (r.struct === 1 || r.kind === 0 && aC[1] - hAt(a.x, a.z) > 1.3 && bC[1] - hAt(b.x, b.z) > 1.3) { const D = .95, o = hw + .28, d1 = p => [p[0], p[1] - D, p[2]], aLo = pt(a, -o, off), aRo = pt(a, o, off), bLo = pt(b, -o, off), bRo = pt(b, o, off), up = (p, h) => [p[0], p[1] + h, p[2]];   // a bridge (or any carriageway left in the air, e.g. over the cutting of a road below): kerb strip, fascia, soffit, parapets
        SW.quad(aLo, aL, bL, bLo, CONC); SW.quad(aR, aRo, bRo, bR, CONC); SW.quad(d1(aLo), aLo, bLo, d1(bLo), CONC2); SW.quad(aRo, d1(aRo), d1(bRo), bRo, CONC2); SW.quad(d1(aRo), d1(aLo), d1(bLo), d1(bRo), CONC2);
        for (const [p, q2, s] of [[aLo, bLo, 1], [aRo, bRo, -1]]) { const A1 = up(p, 1.05), B1 = up(q2, 1.05), A0 = up(p, .78), B0 = up(q2, .78), A2 = up(p, .42), B2 = up(q2, .42), A3 = up(p, .3), B3 = up(q2, .3);
          if (s > 0) { SW.quad(A0, A1, B1, B0, RAILC); SW.quad(B0, B1, A1, A0, RAILC); SW.quad(A3, A2, B2, B3, RAILC); SW.quad(B3, B2, A2, A3, RAILC); } else { SW.quad(B0, B1, A1, A0, RAILC); SW.quad(A0, A1, B1, B0, RAILC); SW.quad(B3, B2, A2, A3, RAILC); SW.quad(A3, A2, B2, B3, RAILC); }
          if (Math.floor(a.d / 2.5) % 2 === 0) { const t = .05, P0 = [p[0] - a.tx * t, p[1], p[2] - a.tz * t], P1 = [p[0] + a.tx * t, p[1], p[2] + a.tz * t]; SW.quad(P0, up(P0, 1.05), up(P1, 1.05), P1, RAILC); SW.quad(P1, up(P1, 1.05), up(P0, 1.05), P0, RAILC); } } } }
    // round caps close the gaps where ways meet
    if (!r.struct) for (const q of [S[0], S[S.length - 1]]) { if (!own(q.x, q.z) || under(q)) continue; const n = nAt(q), c = [q.x, Y(q.x, q.z, off, q), q.z]; for (let k = 0; k < 12; k++) { const a0 = k / 12 * 6.2832, a1 = (k + 1) / 12 * 6.2832, xa = q.x + Math.cos(a0) * hw, za = q.z + Math.sin(a0) * hw, xb = q.x + Math.cos(a1) * hw, zb = q.z + Math.sin(a1) * hw; RS.tri(c, [xb, Y(xb, zb, off, q), zb], [xa, Y(xa, za, off, q), za], col, [n, n, n]); } }
    if (!r.drive) return;
    // where the paint stops: near junctions
    const jd = []; r.p.forEach(p => { if ((nodeUse.get(key(p)) || 0) >= 3) { let bi = 0, bd = 1e9; S.forEach((q, i) => { const d = Math.hypot(q.x - p[0], q.z - p[1]); if (d < bd) { bd = d; bi = i; } }); jd.push(S[bi].d); } });
    const clear = (d, m) => jd.every(j => Math.abs(j - d) > m);
    const strip = (o, wd, on, m, c = WHITE) => { for (let i = 0; i < S.length - 1; i++) { const a = S[i], b = S[i + 1]; if (!mine(i) || !on((a.d + b.d) / 2) || !clear((a.d + b.d) / 2, m)) continue; const n = nAt(a);
      MK.quad(pt(a, o - wd / 2, off + .018), pt(a, o + wd / 2, off + .018), pt(b, o + wd / 2, off + .018), pt(b, o - wd / 2, off + .018), c, [n, n, n, n]); } };
    if (r.k === 'motorway') { const n = Math.max(2, r.lanes || 2), L = -hw + .55, Rr = hw - 2.75, lw = (Rr - L) / n; strip(L, .2, () => true, 0); strip(Rr, .2, () => true, 6); for (let k = 1; k < n; k++) strip(L + lw * k, .15, d => d % 18 < 6, 0); }
    else if (/_link$/.test(r.k) || r.k === 'trunk' && r.oneway) { strip(-hw + .4, .15, () => true, 6); strip(hw - .4, .15, () => true, 6); if (r.lanes >= 2) strip(0, .14, d => d % 12 < 6, 9); }
    else { if (!r.rb && !r.oneway && /trunk|primary|secondary|tertiary/.test(r.k)) strip(0, .14, d => r.k === 'tertiary' ? d % 9 < 3 : d % 12 < 6, 11);
      if (/trunk|primary|secondary/.test(r.k)) { strip(-hw + .28, .14, () => true, 7); strip(hw - .28, .14, () => true, 7); } }
  });
  { // roundabout islands (the tile that holds the centre draws it), mini-roundabouts
    const done = []; for (const r of roads) { if (!r.rb || r.p.length < 5) continue; const cx = r.p.reduce((a, p) => a + p[0], 0) / r.p.length, cz = r.p.reduce((a, p) => a + p[1], 0) / r.p.length, rad = r.p.reduce((a, p) => a + Math.hypot(p[0] - cx, p[1] - cz), 0) / r.p.length; if (key(r.p[0]) !== key(r.p[r.p.length - 1]) && done.every(d => Math.hypot(d[0] - cx, d[1] - cz) > 6) && rad > 60) continue; if (done.some(d => Math.hypot(d[0] - cx, d[1] - cz) < 6)) continue; done.push([cx, cz]);
      if (key(r.p[0]) !== key(r.p[r.p.length - 1]) || !own(cx, cz)) continue;   // an open arc is a piece of a ring made of several ways: its own centre means nothing
      const ri = rad - r.w / 2 - .15; if (ri < 1.2) continue; const y = hS(cx, cz) + .07, N2 = 28, GR = C('#6f8f3c'), ST = C('#b9b5ab'), AP = C('#8f8a80');
      for (let k = 0; k < N2; k++) { const a0 = k / N2 * 6.2832, a1 = (k + 1) / N2 * 6.2832, P = (a, rr, h) => [cx + Math.cos(a) * rr, y + h, cz + Math.sin(a) * rr], ra = ri * .72;
        SW.quad(P(a0, ri, -.1), P(a1, ri, -.1), P(a1, ri, .05), P(a0, ri, .05), ST); SW.quad(P(a0, ri, .05), P(a1, ri, .05), P(a1, ra, .12), P(a0, ra, .12), AP); SW.quad(P(a0, ra, .12), P(a1, ra, .12), P(a1, ra, .3), P(a0, ra, .3), ST); SW.tri(P(a0, ra, .3), P(a1, ra, .3), [cx, y + .75, cz], GR); } }
    for (const [cx, cz] of T.mr) { if (!own(cx, cz)) continue; const y = hS(cx, cz), N2 = 24; for (let k = 0; k < N2; k++) { const a0 = k / N2 * 6.2832, a1 = (k + 1) / N2 * 6.2832, P = (a, rr, h) => [cx + Math.cos(a) * rr, y + h, cz + Math.sin(a) * rr];
        MK.tri(P(a0, 1.6, .1), [cx, y + .17, cz], P(a1, 1.6, .1), WHITE, [UP, UP, UP]); MK.quad(P(a0, 2.6, .09), P(a0, 2.35, .09), P(a1, 2.35, .09), P(a1, 2.6, .09), WHITE, [UP, UP, UP, UP]); } } }
  // zebra crossings: yellow, as in Switzerland
  for (const c of T.cr) { if (!own(c[0], c[1])) continue; const k = nearRoad(c[0], c[1], 1.5, r => r.main || r.k === 'service'); if (k < 0) continue; const r = roads[sri[k]], s = r.s[si[k]], hw = r.w / 2, n = s.ab === undefined ? nS(s.x, s.z) : UP;
    for (let o = -hw + .25; o < hw - .6; o += 1) { const pt = (oo, al) => { const x = s.x + s.nx * oo + s.tx * al, z = s.z + s.nz * oo + s.tz * al; return [x, yq(s, x, z) + .095, z]; };
      MK.quad(pt(o, -1.9), pt(o + .5, -1.9), pt(o + .5, 1.9), pt(o, 1.9), YELLOW, [n, n, n, n]); } }

  // ---- buildings -----------------------------------------------------------------------------------------------------------
  const inPoly = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  const bh = new Map(), bk = (x, z) => Math.floor(x / 16) + ':' + Math.floor(z / 16);
  const area2 = P => { let a = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
  const PLASTER = ['#ece0c6', '#f1ebdf', '#e2c796', '#e6cbb6', '#d6d2c8', '#eddca6', '#d2c1a2', '#f3ead2', '#e9d4bd', '#dcd6c2'].map(C);
  const ROOFS = ['#b25a3b', '#a6563c', '#98513b', '#ba6641', '#8c5642', '#a96a4a', '#7d5c4e'].map(C);
  const WS = new Soup({ aF: 4, aS: 2 }), RF = new Soup({ uv: 2 }), FLAT = /^(industrial|commercial|retail|warehouse|school|hospital|office|supermarket|garages|carport|roof|hangar|service|sports_hall|civic|public)$/;
  const blds = [], NOUV = [0, 0, 0, 0].map(() => ({ uv: [0, -1] })); let lifted = 0;
  for (const b0 of T.bl) { let P = b0.p.slice(); if (key(P[0]) === key(P[P.length - 1])) P.pop(); if (P.length < 3) continue; let A = area2(P); if (A < 0) { P.reverse(); A = -A; } if (A < 6) continue;
    for (const p of P) { const k = bk(p[0], p[1]); if (!bh.has(k)) bh.set(k, []); bh.get(k).push(p); }
    if (!b0.own) { blds.push({ P, ghost: 1 }); continue; }
    const seed = hash2(P[0][0], P[0][1]), cx = P.reduce((s, p) => s + p[0], 0) / P.length, cz = P.reduce((s, p) => s + p[1], 0) / P.length;
    // tightest bounding rectangle -> ridge direction
    let best = null; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < .5) continue; const dx = (q[0] - p[0]) / l, dz = (q[1] - p[1]) / l; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
      for (const s of P) { const u = s[0] * dx + s[1] * dz, v = -s[0] * dz + s[1] * dx; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
      const ar = (u1 - u0) * (v1 - v0); if (!best || ar < best.ar) best = { ar, dx, dz, u0, u1, v0, v1 }; }
    if (!best) continue;
    let rx = best.dx, rz = best.dz, ax = -best.dz, az = best.dx, ext = best.u1 - best.u0, wid = best.v1 - best.v0;
    if (wid > ext) { [rx, rz, ax, az] = [ax, az, rx, rz]; [ext, wid] = [wid, ext]; }
    let va = 1e9, vb = -1e9; for (const s of P) { const v = s[0] * ax + s[1] * az; va = Math.min(va, v); vb = Math.max(vb, v); } const vc = (va + vb) / 2;
    const hw = wid / 2, vOf = p => p[0] * ax + p[1] * az - vc;
    const small = A < 45 || /^(shed|garage|hut|cabin|kiosk|greenhouse|farm_auxiliary)$/.test(b0.kind);
    const flat = b0.roof === 'flat' || FLAT.test(b0.kind) || hw > 10.5 || hw < 1.3 || (b0.kind === 'garage');
    const levels = b0.lv || (small ? 1 : b0.kind === 'church' || b0.kind === 'chapel' ? 4 : flat ? 2 : 2 + (seed < .38 ? 1 : 0));
    let g0 = 1e9, g1 = -1e9; for (const p of P) { const h = hAt(p[0], p[1]); g0 = Math.min(g0, h); g1 = Math.max(g1, h); }
    const base = g0 + Math.min(.9, (g1 - g0) * .35), eaveH = (b0.h ? Math.max(2.6, b0.h - (flat ? 0 : 2)) : .5 + levels * (small ? 2.5 : 2.9)) + (flat ? .4 : 0), eave = base + eaveH; let y0 = g0 - .6;
    // a street that runs through the outline (a passage under a building, a covered road): the walls start above it instead of blocking it
    { let bx0 = 1e9, bx1 = -1e9, bz0 = 1e9, bz1 = -1e9, top = -1e9; for (const p of P) { bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); bz0 = Math.min(bz0, p[1]); bz1 = Math.max(bz1, p[1]); }
      for (let cb = Math.max(0, Math.floor((bz0 - QI.z0) / QC)); cb <= Math.min(qn - 1, Math.floor((bz1 - QI.z0) / QC)); cb++) for (let ca = Math.max(0, Math.floor((bx0 - QI.x0) / QC)); ca <= Math.min(qn - 1, Math.floor((bx1 - QI.x0) / QC)); ca++) for (let m = QI.start[cb * qn + ca], e = QI.start[cb * qn + ca + 1]; m < e; m++) { const k = QI.item[m]; if (!(QI.sfl[k] & 6) || !inPoly(P, QI.sx[k], QI.sz[k])) continue; const q = roads[sri[k]].s[si[k]]; top = Math.max(top, yq(q, q.x, q.z)); }
      if (top > -1e8) { y0 = Math.min(Math.max(y0, top + 4.6), eave - 1); lifted++; } }
    const roofH = flat ? 0 : Math.min(hw * (small ? .5 : .78), b0.kind === 'church' ? 7 : 5.6);
    const hOf = v => eave + roofH * (1 - Math.abs(v) / hw);
    // insert ridge crossings into the outline so gables come to a point
    const R = []; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length], vp = vOf(p), vq = vOf(q); R.push(p); if (!flat && vp * vq < -1e-6) { const t = vp / (vp - vq); R.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); } }
    const wallCol = flat && !small && b0.kind !== 'yes' ? mixC(C('#d9d6cf'), PLASTER[(seed * 97 | 0) % PLASTER.length], .35) : small ? mixC(C('#b9a78c'), PLASTER[(seed * 97 | 0) % PLASTER.length], .5) : PLASTER[(seed * 97 | 0) % PLASTER.length];
    const kindF = small ? 2 : flat ? 1 : 0;
    for (let i = 0; i < R.length; i++) { const p = R[i], q = R[(i + 1) % R.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l < .05) continue; const n = [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l];
      const tp = flat ? eave : hOf(vOf(p)), tq = flat ? eave : hOf(vOf(q)), ex = (u, y) => ({ aF: [u, y - base, l, eaveH - (flat ? .4 : 0)], aS: [seed + i * .013, kindF] });
      WS.quad([q[0], y0, q[1]], [p[0], y0, p[1]], [p[0], tp, p[1]], [q[0], tq, q[1]], wallCol, [n, n, n, n], [ex(l, y0), ex(0, y0), ex(0, tp), ex(l, tq)]); }
    // roof
    const rc = ROOFS[(seed * 53 | 0) % ROOFS.length], rcol = flat ? mixC(C('#7d7b76'), C('#9a968c'), seed) : mixC(rc, C('#b06a48'), hash(seed * 7) * .35);
    if (flat) { for (const t of earcut(R)) { const a = R[t[0]], b = R[t[1]], c = R[t[2]], y = eave - .32; let Tq = [[a[0], y, a[1]], [b[0], y, b[1]], [c[0], y, c[1]]]; if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 0) Tq = [Tq[0], Tq[2], Tq[1]]; RF.tri(Tq[0], Tq[1], Tq[2], rcol, null, NOUV); } }
    else { const OV = .42, O = R.map((p, i) => { const a = R[(i + R.length - 1) % R.length], c = R[(i + 1) % R.length]; let n1x = p[1] - a[1], n1z = -(p[0] - a[0]), n2x = c[1] - p[1], n2z = -(c[0] - p[0]); const l1 = Math.hypot(n1x, n1z) || 1, l2 = Math.hypot(n2x, n2z) || 1; n1x /= l1; n1z /= l1; n2x /= l2; n2z /= l2; let mx = n1x + n2x, mz = n1z + n2z; const ml = Math.hypot(mx, mz); if (ml < .3) { mx = n1x; mz = n1z; } else { mx /= ml; mz /= ml; } const k = Math.min(2, 1 / Math.max(.5, mx * n1x + mz * n1z)); return [p[0] + mx * OV * k, p[1] + mz * OV * k]; });
      const sl = Math.hypot(1, roofH / hw), FC = C('#4b382c');
      for (let i = 0; i < O.length; i++) { const p = O[i], q = O[(i + 1) % O.length], yp = hOf(vOf(p)) + .04, yq = hOf(vOf(q)) + .04; RF.quad([p[0], yp, p[1]], [q[0], yq, q[1]], [q[0], yq - .2, q[1]], [p[0], yp - .2, p[1]], FC, null, NOUV); }
      for (const t of earcut(O)) { const pts = t.map(i => ({ x: O[i][0], z: O[i][1], v: vOf(O[i]) })), eps = 1e-4, pos = pts.some(p => p.v > eps), neg = pts.some(p => p.v < -eps); let polys = [pts];
        if (pos && neg) { const Pp = [], Np = []; for (let k = 0; k < 3; k++) { const p = pts[k], q = pts[(k + 1) % 3]; if (p.v >= -eps) Pp.push(p); if (p.v <= eps) Np.push(p); if ((p.v > eps && q.v < -eps) || (p.v < -eps && q.v > eps)) { const tt = p.v / (p.v - q.v), m = { x: p.x + (q.x - p.x) * tt, z: p.z + (q.z - p.z) * tt, v: 0 }; Pp.push(m); Np.push(m); } } polys = [Pp, Np]; }
        for (const pl of polys) for (let k = 1; k < pl.length - 1; k++) { let Tq = [pl[0], pl[k], pl[k + 1]]; if ((Tq[1].x - Tq[0].x) * (Tq[2].z - Tq[0].z) - (Tq[1].z - Tq[0].z) * (Tq[2].x - Tq[0].x) > 0) Tq = [Tq[0], Tq[2], Tq[1]];
          RF.tri(...Tq.map(p => [p.x, hOf(p.v) + .04, p.z]), rcol, null, Tq.map(p => ({ uv: [p.x * rx + p.z * rz, Math.abs(p.v) * sl] }))); } }
      // chimney
      if (!small && A > 70 && hash(seed * 3.3) < .7) { const along = (hash(seed * 9.1) - .5) * ext * .5, vv = (hash(seed * 5.7) < .5 ? -1 : 1) * Math.min(1.1, hw * .3);
        const ox = cx + rx * along + ax * vv, oz = cz + rz * along + az * vv, top = eave + roofH + .75, bot = eave + roofH * .4, s = .34, cc = mixC(wallCol, C('#8a8078'), .35);
        const cn = [[ox - rx * s - ax * s, oz - rz * s - az * s], [ox + rx * s - ax * s, oz + rz * s - az * s], [ox + rx * s + ax * s, oz + rz * s + az * s], [ox - rx * s + ax * s, oz - rz * s + az * s]]; const or = area2(cn) < 0 ? cn.reverse() : cn;
        for (let i = 0; i < 4; i++) { const p = or[i], q = or[(i + 1) % 4], l = Math.hypot(q[0] - p[0], q[1] - p[1]), n = [(q[1] - p[1]) / l, 0, -(q[0] - p[0]) / l], e = { aF: [0, 99, 0, 0], aS: [seed, 3] }; WS.quad([q[0], bot, q[1]], [p[0], bot, p[1]], [p[0], top, p[1]], [q[0], top, q[1]], cc, [n, n, n, n], [e, e, e, e]); }
        RF.quad([or[0][0], top, or[0][1]], [or[3][0], top, or[3][1]], [or[2][0], top, or[2][1]], [or[1][0], top, or[1][1]], C('#4a4542'), null, NOUV); } }
    blds.push({ P, cx, cz });
  }
  const nearBuilding = (x, z, m) => { const cx = Math.floor(x / 16), cz = Math.floor(z / 16), n = Math.ceil(m / 16); for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const p of bh.get((cx + a) + ':' + (cz + b)) || []) if (Math.hypot(p[0] - x, p[1] - z) < m) return true; return false; };

  // ---- pavements beside built-up streets -------------------------------------------------------------------------------------
  roads.forEach((r, ri) => { if (!r.main || r.rb || r.struct) return; const hw = r.w / 2, S = r.s, SWW = 1.7, KH = .13;
    for (const side of [-1, 1]) { let run = [];
      const Qd = (a, b, c, d, col) => side > 0 ? SW.quad(a, b, c, d, col) : SW.quad(d, c, b, a, col);
      const flush = () => { if (run.length >= 5) for (let i = 0; i < run.length - 1; i++) { const a = run[i], b = run[i + 1]; if (!own((a.I0[0] + b.I0[0]) / 2, (a.I0[2] + b.I0[2]) / 2)) continue;
          Qd(b.I0, a.I0, a.I1, b.I1, KERB); Qd(b.I1, a.I1, a.O1, b.O1, WALK); Qd(b.O1, a.O1, a.O0, b.O0, WALK); } run = []; };
      for (const q of S) { if (!near(q.x, q.z, 22)) { flush(); continue; } const mx = q.x + q.nx * side * (hw + SWW / 2), mz = q.z + q.nz * side * (hw + SWW / 2);
        const ok = nearBuilding(q.x, q.z, 26) && nearRoad(mx, mz, 1.1, (o, oi) => oi !== ri && (o.main || o.rb || o.k === 'raceway')) < 0;
        if (!ok) { flush(); continue; }
        const ix = q.x + q.nx * side * hw, iz = q.z + q.nz * side * hw, ox = q.x + q.nx * side * (hw + SWW), oz = q.z + q.nz * side * (hw + SWW), y = yq(q, ix, iz) + .07;
        for (const f of [.2, .5, .8]) for (const al of [-1.25, 0, 1.25]) { const i = Math.round(ix + (ox - ix) * f + q.tx * al - x0), j = Math.round(iz + (oz - iz) * f + q.tz * al - z0); if (i >= 0 && i <= TILE && j >= 0 && j <= TILE) sw[j * (TILE + 1) + i] = 1; }
        run.push({ I0: [ix, y - .1, iz], I1: [ix, y + KH, iz], O1: [ox, y + KH, oz], O0: [ox, Math.min(y, hAt(ox, oz)) - .25, oz] }); }
      flush(); } });

  // ---- hedges and walls ------------------------------------------------------------------------------------------------------
  const HG = new Soup(), box = (L, wd, hgt, col, jit) => { const D = []; for (let i = 0; i < L.length; i++) { const p = L[i]; if (i && Math.hypot(p[0] - D[D.length - 1][0], p[1] - D[D.length - 1][1]) < .3) continue; D.push(p); }
    if (D.length < 2) return; const prof = jit ? [[-.5, -.3, .55], [-.5, .55, .8], [-.36, .9, 1], [0, 1, 1.12], [.36, .9, 1], [.5, .55, .8], [.5, -.3, .55]] : [[-.5, -.3, .8], [-.5, 1, .95], [-.56, 1, 1], [-.56, 1.1, 1.05], [.56, 1.1, 1.05], [.56, 1, 1], [.5, 1, .95], [.5, -.3, .8]];
    const ring = D.map((p, i) => { const a = D[Math.max(0, i - 1)], c = D[Math.min(D.length - 1, i + 1)], l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, nx = (c[1] - a[1]) / l, nz = -(c[0] - a[0]) / l, y = hAt(p[0], p[1]), h = hgt * (jit ? .85 + hash2(Math.round(p[0]), Math.round(p[1])) * .35 : 1), k = jit ? 1 + (hash2(p[1], p[0]) - .5) * .25 : 1;
      return prof.map(q => [p[0] + nx * q[0] * wd * k, y + (q[1] < 0 ? q[1] : q[1] * h), p[1] + nz * q[0] * wd * k]); });
    for (let i = 0; i < ring.length - 1; i++) { if (!own((D[i][0] + D[i + 1][0]) / 2, (D[i][1] + D[i + 1][1]) / 2)) continue; const c0 = jit ? mixC(col, C('#2f4a22'), hash2(D[i][1], D[i][0]) * .5) : col; for (let k = 0; k < prof.length - 1; k++) HG.quad(ring[i][k], ring[i + 1][k], ring[i + 1][k + 1], ring[i][k + 1], mixC(c0, [0, 0, 0], 1 - (prof[k][2] + prof[k + 1][2]) / 2 * .9)); }
    for (const [e, p] of [[ring[0], D[0]], [ring[ring.length - 1], D[D.length - 1]]]) if (own(p[0], p[1])) for (let k = 1; k < prof.length - 1; k++) HG.tri(e[0], e[k], e[k + 1], mixC(col, [0, 0, 0], .3)); };
  for (const L of T.hg) box(L, 1.0, 1.35, C('#41632c'), true);
  for (const L of T.wl) box(L, .42, 1.15, C('#b3ada1'), false);

  // ---- trees (forests are planted on one area-wide lattice, so neighbours never plant the same tree twice) -------------------
  const trees = [], addTree = (x, z, s, t) => { if (!own(x, z) || nearRoad(x, z, .6) >= 0) return; trees.push(x, hAt(x, z), z, s, t, hash2(x, z)); };
  for (const p of T.tr) addTree(p[0], p[1], .8 + hash2(p[0], p[1]) * .6, 0);
  for (const a of T.ar) { const P = a.p;
    if (a.k === 'tree_row') { let acc = 0; for (let i = 1; i < P.length; i++) { const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); for (let d = -acc; d < l; d += 9) if (d >= 0) addTree(P[i - 1][0] + (P[i][0] - P[i - 1][0]) * d / l, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * d / l, 1 + hash(d + i) * .4, 0); acc = (acc + l) % 9; } continue; }
    const forest = a.k === 'forest' || a.k === 'wood', orch = a.k === 'orchard'; if (!forest && !orch) continue; const st = forest ? 6.5 : 7.5;
    let ax0 = 1e9, ax1 = -1e9, az0 = 1e9, az1 = -1e9; for (const p of P) { ax0 = Math.min(ax0, p[0]); ax1 = Math.max(ax1, p[0]); az0 = Math.min(az0, p[1]); az1 = Math.max(az1, p[1]); }
    for (let i = Math.ceil(Math.max(ax0, x0 - 4) / st), ie = Math.min(ax1, x1 + 4) / st; i <= ie; i++) for (let j = Math.ceil(Math.max(az0, z0 - 4) / st), je = Math.min(az1, z1 + 4) / st; j <= je; j++) { const x = i * st, z = j * st, jx = x + (hash2(x, z) - .5) * st * .9, jz = z + (hash2(z, x) - .5) * st * .9;
      if (own(jx, jz) && inPoly(P, jx, jz) && !nearBuilding(jx, jz, 3)) addTree(jx, jz, forest ? 1.0 + hash2(jx, jz) * .6 : .6, forest && hash2(jz, jx) < .16 ? 1 : 0); } }
  out.trees = new Float32Array(trees);

  out.roads = RS.out(false); out.marks = MK.out(false); out.walks = SW.out(true); out.walls = WS.out(false); out.roofs = RF.out(true); out.hedges = HG.out(true);
  // what the land-use picture needs (drawn by drawLand, in the worker when it has a canvas, else on the main thread)
  out.land = { x0, z0, nb, areas: T.ar.filter(a => a.k !== 'tree_row'), blds: blds.map(b => b.P), roads: roads.map(r => ({ p: r.p, w: r.w, kind: r.kind, st: r.struct })), plazas: T.r.map(roadOf).filter(r => r.area).map(r => r.p) };
  // for assets.makeProps on the main thread: this tile's road indices, building outlines (its own and the neighbours' near the border), land-use areas
  out.aux = { ri: T.r, blds: blds.map(b => ({ P: b.P, ghost: b.ghost ? 1 : 0 })), areas: T.ar };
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
  const find = (x, z, reach, deck) => { const cx = Math.floor((x - QI.x0) / QC), cz = Math.floor((z - QI.z0) / QC), w = reach > 2 ? 2 : 1; let best = -1, bd = reach, bb = -1, bbd = reach;
    for (let b = cz - w; b <= cz + w; b++) { if (b < 0 || b >= qn) continue; for (let a = cx - w; a <= cx + w; a++) { if (a < 0 || a >= qn) continue; for (let m = QI.start[b * qn + a], e = QI.start[b * qn + a + 1]; m < e; m++) { const k = QI.item[m], d = Math.hypot(QI.sx[k] - x, QI.sz[k] - z) - QI.shw[k]; if (QI.sfl[k] & 1) { if (d < bbd) { bbd = d; bb = k; } } else if (d < bd) { bd = d; best = k; } } } }
    return deck && bb >= 0 && bbd < Math.max(0, reach) ? bb : best >= 0 && (bb < 0 || bd <= 0 || bbd > 0) ? best : bb; };
  const yOf = (k, x, z) => QI.sfl[k] & 16 ? QI.sy[k] : hS(x, z) + QI.sy[k];
  const sw = q.sw, swAt = (x, z) => { const i = Math.round(x - x0), j = Math.round(z - z0); return i >= 0 && i <= TILE && j >= 0 && j <= TILE && sw[j * (TILE + 1) + i]; };
  return { hAt, hS,
    hRoad: (x, z, deck) => { const k = find(x, z, 7, deck); return k >= 0 ? yOf(k, x, z) : hS(x, z); },   // the road surface here (or the graded ground a road would lie on)
    surface: (x, z, deck) => { const k = find(x, z, 0, deck); if (k >= 0) return yOf(k, x, z) + .07; if (swAt(x, z)) { const k2 = find(x, z, 3.5, deck); return (k2 >= 0 ? yOf(k2, x, z) : hS(x, z)) + .2; } return hAt(x, z); },   // what a wheel or a foot stands on
    onRoad: (x, z) => find(x, z, 0, false) >= 0,   // is this point on a carriageway (any level)
    onBridge: (x, z) => { const k = find(x, z, 0, true); return k >= 0 && !!(QI.sfl[k] & 1); } }; }

// top-down colour map of one tile (2 px per metre): land use, verges, yards. c: a 2D canvas context of (TILE * 2)²
export function drawLand(c, L) { const S = 2, { x0, z0 } = L;
  const path = P => { c.beginPath(); for (let i = 0; i < P.length; i++) { const p = P[i]; if (i) c.lineTo((p[0] - x0) * S, (p[1] - z0) * S); else c.moveTo((p[0] - x0) * S, (p[1] - z0) * S); } };
  const COL = { residential: '#7c9447', farmland: null, meadow: '#7f9a45', grass: '#84a34a', park: '#7fa348', garden: '#7c9d47', forest: '#4b5f2d', wood: '#4b5f2d', scrub: '#62773a', orchard: '#7a9645', allotments: '#84874c', cemetery: '#839a58', pitch: '#6da24a', playground: '#a79f86',
    parking: '#5b5c5f', industrial: '#8f8d86', farmyard: '#9a917c', quarry: '#b0a690', railway: '#7b756c', water: '#44657c', grassland: '#869c48' };
  const FARM = ['#b8a55c', '#8ea04a', '#9a8a5a', '#a3ad55', '#c2b269', '#7f9647'];
  const order = ['residential', 'farmland', 'meadow', 'grassland', 'orchard', 'allotments', 'industrial', 'farmyard', 'quarry', 'railway', 'grass', 'park', 'garden', 'cemetery', 'scrub', 'forest', 'wood', 'pitch', 'playground', 'water', 'parking'];
  for (const k of order) for (const a of L.areas) { if (a.k !== k) continue; path(a.p); c.closePath(); c.fillStyle = k === 'farmland' ? FARM[a.fi % FARM.length] : COL[k]; c.fill(); }
  // yards around houses, verges under roads
  c.lineJoin = c.lineCap = 'round';
  for (const P of L.blds) { path(P); c.closePath(); c.strokeStyle = 'rgba(150,144,130,.75)'; c.lineWidth = 5 * S; c.stroke(); c.fillStyle = '#8b867b'; c.fill(); }
  for (const r of L.roads) { if (r.st === 1) continue; path(r.p); c.strokeStyle = r.kind === 1 ? 'rgba(150,140,112,.9)' : 'rgba(118,112,96,.85)'; c.lineWidth = (r.w + (r.kind === 0 ? 1.6 : .8)) * S; c.stroke(); }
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
