// Narrow roads (roads too narrow for two cars to pass at speed) for the 3D drive.
//   input : routes.js, data/tlm-roads.json (swisstopo swissTLM3D road axes, cached / fetched like tools/centre-fix.mjs), 3d/heights.json (road heights per route vertex)
//   output: 3d/narrow.json  { generated, step, cfg, routes: { <routeId>: [ stretch, ... ] } }
// TLM objektart along the route (5 m samples, axis within 6 m, running along the route): 11 = 3m Strasse, 15 = 2m Weg, 16 = 1m Weg -> 'single'
// (single track: one car must stop or pull onto the verge when two meet); 10 = 4m Strasse -> 'tight' (two cars pass only slowly, wheels
// on the edge). Stretches are smoothed, merged (gaps < 40 m), and kept when long enough (single >= 100 m, tight >= 200 m).
// stretch: { d0, d1, cls, w (estimated carriageway width, m), name, lim (legal limit km/h, lowest on the stretch), pp: [d, ...] (passing places:
//   the road is briefly wider or a side road / field entrance joins), v: [km/h every `step` m from d0] (recommended max speed), s: [sight m every
//   `step` m from d0], vmin (lowest recommended speed), vmax (highest), blind: [[d, sight]] (sight shortest points), labels: [text] (Street View notes) }
// Recommended speed (OCR art. 4 al. 2): stop within HALF the sight distance (both cars may be moving): reaction 1 s + braking 5 m/s².
// Sight distance = min(horizontal sight round bends (the route line must stay within `clear` metres of the sight chord: hedges, walls, crops),
// vertical sight over crests (eye 1.1 m, oncoming car 1.0 m, road heights from 3d/heights.json), a cap per class (single 90 m, tight 120 m:
// field entrances, hidden farm exits, unknown obstacles)), smoothed so that the car can slow down before a blind bend (1.5 m/s²).
//   node tools/narrow-roads.mjs [--fetch]   (--fetch: fetch missing TLM tiles from the public geo.admin API, no key)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROUTES, route, pointAt, dist } from './geo.mjs';
const root = new URL('..', import.meta.url).pathname;
const cacheF = root + 'data/tlm-roads.json', outF = root + '3d/narrow.json';
const cache = existsSync(cacheF) ? JSON.parse(readFileSync(cacheF, 'utf8')) : {};
const HT = JSON.parse(readFileSync(root + '3d/heights.json', 'utf8')).routes;
const T = 0.004, key = (x, y) => `${Math.floor(x / T)}:${Math.floor(y / T)}`;
const CFG = { step: 10, react: 1.0, brake: 5.0, cap: { single: 90, tight: 120 }, clear: { single: 3.0, tight: 3.5 }, minLen: { single: 100, tight: 200 }, gap: 40, eye: 1.1, obj: 1.0, decel: 1.5, vMin: 20 };
const CLS = { 10: 'tight', 11: 'single', 15: 'single', 16: 'single' }, WIDTH = { 10: 4.5, 11: 3.2, 15: 2.8, 16: 2.5 };
const rad = Math.PI / 180;

// ---------- missing tiles (same request as tools/centre-fix.mjs) ----------
// practice area = bbox of all built-in routes + 1.5 km, in cache tiles
function areaTiles() { let x0 = 99, x1 = -99, y0 = 99, y1 = -99; for (const r of ROUTES) for (const p of r.line) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
  const mx = 1500 / (111320 * Math.cos(46.6 * rad)), my = 1500 / 110540, out = [];
  for (let i = Math.floor((x0 - mx) / T); i <= Math.floor((x1 + mx) / T); i++) for (let j = Math.floor((y0 - my) / T); j <= Math.floor((y1 + my) / T); j++) out.push(`${i}:${j}`); return out; }
if (process.argv.includes('--fetch')) {
  const tiles = new Set(); for (const r0 of ROUTES) { const r = route(r0.id); for (let d = 0; d < r._len; d += 50) { const p = pointAt(r, d); tiles.add(key(p[0], p[1])); } }
  for (const k of areaTiles()) tiles.add(k);   /* the whole practice area: drawn scenarios / village drills leave the built-in routes */
  let fetched = 0;
  for (const k of tiles) { if (cache[k]) continue; const [i, j] = k.split(':').map(Number), e = [i * T - 0.0003, j * T - 0.0003, (i + 1) * T + 0.0003, (j + 1) * T + 0.0003].map(v => +v.toFixed(5)).join(',');
    const u = `https://api3.geo.admin.ch/rest/services/api/MapServer/identify?geometryType=esriGeometryEnvelope&geometry=${e}&sr=4326&layers=all:ch.swisstopo.swisstlm3d-strassen&tolerance=0&mapExtent=${e}&imageDisplay=800,600,96&returnGeometry=true&geometryFormat=geojson&limit=500`;
    const res = await fetch(u, { headers: { 'User-Agent': 'route-practice-tool' } }); if (!res.ok) { console.error('tile', k, res.status); continue; }
    const R = (await res.json()).results || []; if (R.length >= 500) console.warn('tile', k, 'hit the 500-feature limit');
    cache[k] = R.map(f => { const g = f.geometry; const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []; return { o: f.properties.objektart, l: parts.map(p => p.map(c => [+c[0].toFixed(7), +c[1].toFixed(7)])) }; });
    fetched++; if (fetched % 50 === 0) { writeFileSync(cacheF, JSON.stringify(cache)); console.log('tiles', fetched); } await new Promise(r => setTimeout(r, 150)); }
  if (fetched) writeFileSync(cacheF, JSON.stringify(cache)); console.log('tiles fetched', fetched, 'of', tiles.size);
  if (process.argv.includes('--fetch-only')) process.exit(0);
}

// ---------- TLM class along a route ----------
function classAt(r, d) {   // objektart of the TLM axis the route runs on at d (null: none matched)
  const p = pointAt(r, d), a = pointAt(r, Math.max(0, d - 8)), b = pointAt(r, Math.min(r._len, d + 8));
  const kx = 111320 * Math.cos(p[1] * rad), hx = (b[0] - a[0]) * kx, hy = (b[1] - a[1]) * 110540, hl = Math.hypot(hx, hy) || 1, ux = hx / hl, uy = hy / hl;
  let best = null; const [i, j] = key(p[0], p[1]).split(':').map(Number);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const f of cache[`${i + di}:${j + dj}`] || []) for (const L of f.l) for (let s = 1; s < L.length; s++) {
    const ax = (L[s - 1][0] - p[0]) * kx, ay = (L[s - 1][1] - p[1]) * 110540, bx = (L[s][0] - p[0]) * kx, by = (L[s][1] - p[1]) * 110540, sx = bx - ax, sy = by - ay, sl = Math.hypot(sx, sy) || 1;
    if (Math.abs(sx / sl * ux + sy / sl * uy) < 0.9) continue;
    const t = Math.max(0, Math.min(1, -(ax * sx + ay * sy) / (sl * sl))), dd = Math.hypot(ax + t * sx, ay + t * sy);
    if (dd < 6 && (!best || dd < best.dd)) best = { dd, o: f.o }; }
  return best ? best.o : null;
}
// ---------- sight distance ----------
const XY = (r, d) => { const p = pointAt(r, d), o = r.line[0]; return [(p[0] - o[0]) * 111320 * Math.cos(o[1] * rad), (p[1] - o[1]) * 110540]; };
function hAt(r, d) { const H = HT[r.id]; if (!H || H.h.length !== r.line.length) return null; const c = r._cum; d = Math.max(0, Math.min(r._len, d));
  let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; } const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return H.h[lo] + (H.h[hi] - H.h[lo]) * t; }
function sightAt(r, d, cls) {
  const cap = CFG.cap[cls], clear = CFG.clear[cls], P0 = XY(r, d), h0 = hAt(r, d); let S = cap;
  for (let D = 10; D <= cap; D += 5) { const e = Math.min(r._len, d + D); if (e - d < D - 1) { S = Math.min(S, Math.max(D, 60)); break; }   /* route ends: whatever */
    const P1 = XY(r, e), cx = P1[0] - P0[0], cy = P1[1] - P0[1], cl = Math.hypot(cx, cy) || 1, h1 = hAt(r, e); let blocked = false;
    for (let u = 5; u < D; u += 5) { const Q = XY(r, d + u), off = Math.abs((Q[0] - P0[0]) * cy - (Q[1] - P0[1]) * cx) / cl;
      if (off > clear) { blocked = true; break; }
      if (h0 != null && h1 != null) { const los = (h0 + CFG.eye) + ((h1 + CFG.obj) - (h0 + CFG.eye)) * u / D, g = hAt(r, d + u); if (g != null && g > los - 0.05) { blocked = true; break; } } }
    if (blocked) { S = D - 5; break; } }
  return Math.max(15, S);
}
const vFor = (S, cls) => { const b = CFG.brake, t = CFG.react, half = cls === 'single' ? S / 2 : S; return -b * t + Math.sqrt(b * b * t * t + 2 * b * half); };   // m/s: v·t + v²/(2b) = S/2 on single track (art. 4 al. 2 OCR: two cars cannot pass), = S on 'tight' (normal rule: stop within the sight distance)
const limAt = (r, d) => { let v = null; for (const x of r.speed || []) if (x.d <= d + 5) v = x.v; return v; };

// ---------- road names: OSM way names along every route (data/osm-route-names.json, runs [[d, name], ...]; rebuilt with --osm <overpass ways.json>) ----------
const namesF = root + 'data/osm-route-names.json';
if (process.argv.includes('--osm')) {   // ways.json: [out:json];way[highway~"^(primary|secondary|tertiary|unclassified|residential|service|track|living_street|road)$"](46.524,6.415,46.725,6.635);out tags geom;
  const J = JSON.parse(readFileSync(process.argv[process.argv.indexOf('--osm') + 1], 'utf8')).elements, G = new Map();
  for (const w of J) { if (!w.geometry || !w.tags || !w.tags.name) continue; for (const k of new Set(w.geometry.map(p => key(p.lon, p.lat)))) { if (!G.has(k)) G.set(k, []); G.get(k).push(w); } }
  const N = {};
  for (const r0 of ROUTES) { const r = route(r0.id), runs = []; let prev = null;
    for (let d = 0; d <= r._len; d += 10) { const p = pointAt(r, d), a = pointAt(r, Math.max(0, d - 8)), b = pointAt(r, Math.min(r._len, d + 8)), kx = 111320 * Math.cos(p[1] * rad);
      const hx = (b[0] - a[0]) * kx, hy = (b[1] - a[1]) * 110540, hl = Math.hypot(hx, hy) || 1, ux = hx / hl, uy = hy / hl; let best = null; const [i, j] = key(p[0], p[1]).split(':').map(Number);
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const w of G.get(`${i + di}:${j + dj}`) || []) { const L = w.geometry;
        for (let s = 1; s < L.length; s++) { const ax = (L[s - 1].lon - p[0]) * kx, ay = (L[s - 1].lat - p[1]) * 110540, bx = (L[s].lon - p[0]) * kx, by = (L[s].lat - p[1]) * 110540, sx = bx - ax, sy = by - ay, sl = Math.hypot(sx, sy) || 1;
          if (Math.abs(sx / sl * ux + sy / sl * uy) < 0.9) continue; const t = Math.max(0, Math.min(1, -(ax * sx + ay * sy) / (sl * sl))), dd = Math.hypot(ax + t * sx, ay + t * sy); if (dd < 8 && (!best || dd < best.dd)) best = { dd, n: w.tags.name }; } }
      const n = best ? best.n : ''; if (n !== prev) { runs.push([d, n]); prev = n; } }
    N[r.id] = runs; }
  writeFileSync(namesF, JSON.stringify({ source: 'OpenStreetMap contributors (ODbL), way names matched to the routes by tools/narrow-roads.mjs --osm', routes: N })); console.log('osm names written');
}
const OSMN = existsSync(namesF) ? JSON.parse(readFileSync(namesF, 'utf8')).routes : {};
const VIL = JSON.parse(readFileSync(root + '3d/villages.json', 'utf8')).villages;
const nearVil = p => VIL.slice().sort((a, b) => dist(a.c, p) - dist(b.c, p))[0];
function osmName(r, d0, d1) { const R = OSMN[r.id]; if (!R) return ''; const len = {};
  for (let k = 0; k < R.length; k++) { const a = Math.max(d0, R[k][0]), b = Math.min(d1, k + 1 < R.length ? R[k + 1][0] : r._len); if (b > a && R[k][1]) len[R[k][1]] = (len[R[k][1]] || 0) + b - a; }
  const e = Object.entries(len).sort((x, y) => y[1] - x[1])[0]; return e ? e[0] : ''; }
// Street View notes that say 'single-track' (any route): the same physical road is single on every route that uses it
const SINGLE_EV = []; for (const r0 of ROUTES) { const r = route(r0.id); for (const l of r.labels || []) if (/single[- ]track/i.test(l.text)) SINGLE_EV.push(pointAt(r, l.d)); }
// curated: what the user / a survey says about a road (a point on it, within 20 m), wins over the TLM class
const CURATED = [
  { p: [6.53211, 46.6416], cls: 'single', why: 'user 2026-12-13: the small road towards Eclépens / La Sarraz (not the main road) is too small for two cars; Street View: no centre line, narrowing with warning posts' },
];
// local names quoted by the Street View notes ("Narrow lane 'Beauregard': ..."), any route
const QNAME = []; for (const r0 of ROUTES) { const r = route(r0.id); for (const l of r.labels || []) { const m = /\b(lane|road|track|chemin|route) '([^']{3,30})'/i.exec(l.text); if (m) QNAME.push({ p: pointAt(r, l.d), n: m[2] }); } }
// ---------- per route ----------
const out = {}, summary = [];
for (const r0 of ROUTES) {
  const r = route(r0.id), n = Math.floor(r._len / 5), raw = [];
  for (let k = 0; k <= n; k++) raw.push(classAt(r, k * 5));
  // smooth: the class at k = the most common class within ±15 m (null counts only when nothing matched there)
  const cl = raw.map((_, k) => { const cnt = {}; for (let q = Math.max(0, k - 3); q <= Math.min(n, k + 3); q++) { const o = raw[q]; if (o == null) continue; cnt[o] = (cnt[o] || 0) + 1; }
    let bo = null, bc = 0; for (const o in cnt) if (cnt[o] > bc) { bc = cnt[o]; bo = +o; } return bo; });
  const kind = cl.map(o => CLS[o] || null);
  // runs per class (a gap of < CFG.gap m of anything else inside a run = passing place / widening); single wins where a tight run overlaps it
  const runsOf = cls => { const out = []; let cur = null;
    for (let k = 0; k <= n; k++) { if (kind[k] !== cls) continue; const d = k * 5;
      if (cur && d - cur.end <= CFG.gap) { if (d - cur.end > 5) cur.pp.push((cur.end + d) / 2); cur.end = d; cur.codes.push(cl[k]); }
      else { if (cur) out.push(cur); cur = { cls, start: d, end: d, pp: [], codes: [cl[k]] }; } }
    if (cur) out.push(cur); return out; };
  const single = runsOf('single').filter(x => x.end - x.start + 5 >= CFG.minLen.single), tight = [];
  for (const t of runsOf('tight')) { let parts = [t];
    for (const s of single) parts = parts.flatMap(p => { if (p.end < s.start - 10 || p.start > s.end + 10) return [p]; const o = [];
      if (p.start < s.start - 10) o.push({ ...p, end: s.start - 10, pp: p.pp.filter(v => v < s.start - 10) }); if (p.end > s.end + 10) o.push({ ...p, start: s.end + 10, pp: p.pp.filter(v => v > s.end + 10) }); return o; });
    tight.push(...parts); }
  const runs = [...single, ...tight].sort((a, b) => a.start - b.start);
  // split where the road enters / leaves a village (limit <= 50 vs > 50): a farm road and a village street are judged apart
  const open = d => (limAt(r, d) || 50) > 50, merged = [];
  for (const x of runs) { let a = x.start;
    const whole = x.end - x.start + 5; for (let d = x.start + 5; d <= x.end; d += 5) if (open(d) !== open(d - 5)) { merged.push({ ...x, whole, start: a, end: d - 5, pp: x.pp.filter(v => v >= a && v < d) }); a = d; }
    merged.push({ ...x, whole, start: a, pp: x.pp.filter(v => v >= a) }); }   /* a piece split off at a village sign stays narrow if the whole run was long enough */
  // curated list first, then Street View evidence: a 'single-track' note on a 4m-class stretch makes it single
  for (const x of merged) { const c = CURATED.find(o => { for (let d = x.start; d <= x.end; d += 10) if (dist(pointAt(r, d), o.p) < 20) return true; return false; }); if (c) { x.cls = c.cls; x.why = c.why; } }
  for (const x of merged) if (x.cls === 'tight' && SINGLE_EV.some(q => { for (let d = x.start; d <= x.end; d += 10) if (dist(pointAt(r, d), q) < 20) return true; return false; })) { x.cls = 'single'; if (!x.why) x.why = 'Street View: single-track'; }
  const list = [];
  for (const x of merged) {
    const d0 = x.start - 2.5, d1 = x.end + 2.5; if (d1 - d0 < 30 || (x.whole || d1 - d0) < CFG.minLen[x.cls]) continue;
    // name: the OSM name along most of the stretch (+ a local name quoted by a Street View note), and where it is
    let name = osmName(r, d0, d1);
    const q = QNAME.find(o => { for (let d = d0; d <= d1; d += 10) if (dist(pointAt(r, d), o.p) < 20) return true; return false; }); if (q && !name.includes(q.n)) name = name ? `${name} (${q.n})` : q.n;
    const va = nearVil(pointAt(r, d0)), vb = nearVil(pointAt(r, d1)), where = va.name === vb.name ? (dist(va.c, pointAt(r, (d0 + d1) / 2)) < 900 ? `in ${va.name}` : `near ${va.name}`) : `${va.name} → ${vb.name}`;
    // passing places: also every junction (route step) and every side road where the class changes for a moment
    const pp = [...x.pp]; for (const s of r.steps) if (s.d > d0 + 15 && s.d < d1 - 15) pp.push(s.d);
    for (const l of r.labels || []) if (/junction|priority/.test(l.kind) && l.d > d0 + 15 && l.d < d1 - 15) pp.push(l.d);
    const ppU = [...new Set(pp.map(v => Math.round(v)))].sort((a, b) => a - b).filter((v, i, a) => i === 0 || v - a[i - 1] > 25);
    const codeCnt = {}; for (const c of x.codes) codeCnt[c] = (codeCnt[c] || 0) + 1;
    const wc = Object.entries(codeCnt).sort((a, b) => b[1] - a[1])[0][0], w = WIDTH[wc] || 4;
    // sight + speed profile every CFG.step m (sight looks ahead up to the class cap, also past the end of the stretch)
    const S = [], V = [], st = CFG.step;
    const lc = {}; for (let d = d0; d <= d1; d += st) { const L = limAt(r, d) || 50; lc[L] = (lc[L] || 0) + 1; } const lim = +Object.entries(lc).sort((a, b) => b[1] - a[1])[0][0];
    for (let d = d0; d <= d1 + 1e-6; d += st) { const s = sightAt(r, d, x.cls); S.push(Math.round(s)); V.push(Math.min(limAt(r, d) || 50, vFor(s, x.cls) * 3.6)); }
    // brake in time for a blind spot ahead (CFG.decel m/s²), then round down to 5 km/h
    for (let i = V.length - 2; i >= 0; i--) { const a = V[i + 1] / 3.6; V[i] = Math.min(V[i], Math.sqrt(a * a + 2 * CFG.decel * st) * 3.6); }
    const VR = V.map(v => Math.max(CFG.vMin, Math.floor(v / 5) * 5));
    const blind = []; for (let i = 1; i < S.length - 1; i++) if (S[i] < 55 && S[i] <= S[i - 1] && S[i] <= S[i + 1] && (!blind.length || d0 + i * st - blind[blind.length - 1][0] > 60)) blind.push([Math.round(d0 + i * st), S[i]]);
    const labels = (r.labels || []).filter(l => l.d > d0 - 30 && l.d < d1 + 30 && /narrow|single|no centre line|farm road|oncoming/i.test(l.text)).map(l => `@${l.d} ${l.text}`);
    list.push({ d0: Math.round(d0), d1: Math.round(d1), cls: x.cls, where, w: x.why ? Math.min(w, 3.5) : w, why: x.why || ('TLM ' + wc), tlm: +wc, name, lim, pp: ppU, v: VR, s: S, vmin: Math.min(...VR), vmax: Math.max(...VR), blind, labels });
  }
  out[r.id] = list;
  const km = c => list.filter(x => x.cls === c).reduce((s, x) => s + x.d1 - x.d0, 0) / 1000;
  summary.push(`${ROUTES.indexOf(r0) + 1} ${r.id.padEnd(14)} single ${km('single').toFixed(2)} km (${list.filter(x => x.cls === 'single').length})  tight ${km('tight').toFixed(2)} km (${list.filter(x => x.cls === 'tight').length})  of ${(r._len / 1000).toFixed(1)} km`);
}
// the same physical road on several routes (either direction): one id 'u' (drill / list: one entry per road); the first one met is canonical
const roads = []; let nu = 0;
for (const [id, L] of Object.entries(out)) { const r = route(id);
  for (const x of L) { const P = []; for (let d = x.d0 + 10; d < x.d1 - 10; d += 25) P.push(pointAt(r, d)); x._P = P;
    const same = roads.find(o => { if (o.cls !== x.cls || Math.min(P.length, o.P.length) < 0.5 * Math.max(P.length, o.P.length)) return false; const A = P.length <= o.P.length ? P : o.P, B = A === P ? o.P : P; let k = 0; for (const p of A) if (B.some(q => dist(p, q) < 18)) k++; return A.length && k / A.length > 0.6; });
    if (same) { x.u = same.u; same.uses.push(id + ':' + x.d0); } else { x.u = 'n' + (++nu); x.first = true; roads.push({ u: x.u, cls: x.cls, P, uses: [id + ':' + x.d0] }); } } }
for (const L of Object.values(out)) for (const x of L) delete x._P;
console.log('unique narrow roads', roads.length);
writeFileSync(outF, JSON.stringify({ generated: new Date().toISOString(), source: 'swisstopo swissTLM3D road classes (data/tlm-roads.json) via tools/narrow-roads.mjs; sight from route geometry + 3d/heights.json', step: CFG.step, cfg: CFG, routes: out }));
if (process.argv.includes('-v')) for (const [id, L] of Object.entries(out)) for (const x of L) console.log(id.padEnd(14), String(x.d0).padStart(6), String(x.d1).padStart(6), x.cls.padEnd(6), ('tlm' + x.tlm).padEnd(6), `${x.w}m lim ${x.lim} rec ${x.vmin}-${x.vmax} pp ${x.pp.length} blind ${x.blind.map(b => b.join(':')).join(' ')}`, '|', x.name, x.labels.length ? '| ' + x.labels.join(' ; ') : '');
console.log(summary.join('\n'));

// ---------- area index for the browser: 3d/narrow-area.json (drawn scenarios, village drills: any line in the practice area) ----------
// lines: [objektart, x0, y0, dx1, dy1, ...] in micro-degrees (first point absolute, then deltas), Douglas-Peucker simplified (0.6 m),
// segments <= 120 m; grid: { "i:j": [line index, ...] } with the same 0.004° cells as data/tlm-roads.json (narrow.js looks at ±1 cell);
// ev: Street View / curated evidence points [lon, lat, cls, why], qn: quoted local names [lon, lat, name]; cfg: the classification constants.
// Classes kept: 8, 9 (wide: so that a route on a 6 m road beside a farm track is not called narrow), 10, 11, 15. Not 16 (footpaths) nor 0-6.
{
  const KEEP = new Set([8, 9, 10, 11, 15]), seen = new Set(), lines = [], grid = {};
  const simp = (P, tol) => { if (P.length < 3) return P; const kx = 111320 * Math.cos(P[0][1] * rad), keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
    const st = [[0, P.length - 1]]; while (st.length) { const [a, b] = st.pop(); let bi = -1, bd = tol;
      const ax = P[a][0] * kx, ay = P[a][1] * 110540, bx = P[b][0] * kx - ax, by = P[b][1] * 110540 - ay, L = Math.hypot(bx, by) || 1e-9;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((P[i][0] * kx - ax) * by - (P[i][1] * 110540 - ay) * bx) / L; if (d > bd) { bd = d; bi = i; } }
      if (bi > 0) { keep[bi] = 1; st.push([a, bi], [bi, b]); } }
    const out = P.filter((_, i) => keep[i]), dense = [out[0]];
    for (let i = 1; i < out.length; i++) { const a = out[i - 1], b = out[i], n = Math.ceil(dist(a, b) / 120); for (let k = 1; k < n; k++) dense.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); dense.push(b); }
    return dense; };
  for (const k in cache) for (const f of cache[k]) { if (!KEEP.has(f.o)) continue;
    for (const L of f.l) { if (L.length < 2) continue; const id = f.o + ':' + L[0].join(',') + ':' + L[L.length - 1].join(',') + ':' + L.length; if (seen.has(id)) continue; seen.add(id);
      const P = simp(L, 0.6), enc = [f.o]; let px = 0, py = 0;
      P.forEach((p, i) => { const x = Math.round(p[0] * 1e6), y = Math.round(p[1] * 1e6); enc.push(i ? x - px : x, i ? y - py : y); px = x; py = y; });
      const li = lines.push(enc) - 1, cells = new Set(P.map(p => key(p[0], p[1])));
      for (const c of cells) (grid[c] = grid[c] || []).push(li); } }
  const ev = [...CURATED.map(c => [c.p[0], c.p[1], c.cls, c.why]), ...SINGLE_EV.map(p => [+p[0].toFixed(6), +p[1].toFixed(6), 'single', 'Street View: single-track'])];
  const qn = QNAME.map(q => [+q.p[0].toFixed(6), +q.p[1].toFixed(6), q.n]);
  const areaF = root + '3d/narrow-area.json';
  writeFileSync(areaF, JSON.stringify({ generated: new Date().toISOString(), source: 'swisstopo swissTLM3D road axes (data/tlm-roads.json) via tools/narrow-roads.mjs', cell: T, cfg: CFG, lines, grid, ev, qn }));
  console.log('3d/narrow-area.json:', lines.length, 'lines,', Object.keys(grid).length, 'cells,', (readFileSync(areaF).length / 1e6).toFixed(2), 'MB');
}
