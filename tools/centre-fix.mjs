// Road-centre correction: OSM road lines (our route lines) can sit metres beside the real road in the swisstopo aerial photo
// (user, Les Fontanettes: "he says I'm in the middle of the road when I'm clearly on the right, he expects me to drive in the grass").
// Compares every route with the swisstopo swissTLM3D road axis (same survey as the photo) and writes 3d/centre-fix.json:
// { routeId: [[d, metres], ...] } = how far the real road centre is RIGHT (+) / LEFT (-) of the route line, every 10 m (0 where < 0.7 m).
// Usage: node tools/centre-fix.mjs   (TLM tiles cached in data/tlm-roads.json; public geo.admin API, no key)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROUTES, route, pointAt } from './geo.mjs';
const cacheF = new URL('../data/tlm-roads.json', import.meta.url).pathname, outF = new URL('../3d/centre-fix.json', import.meta.url).pathname;
const cache = existsSync(cacheF) ? JSON.parse(readFileSync(cacheF, 'utf8')) : {};
const T = 0.004, key = (x, y) => `${Math.floor(x / T)}:${Math.floor(y / T)}`;
const tiles = new Set();
for (const r0 of ROUTES) { const r = route(r0.id); for (let d = 0; d < r._len; d += 50) { const p = pointAt(r, d); tiles.add(key(p[0], p[1])); } }
let fetched = 0;
for (const k of tiles) { if (cache[k]) continue; const [i, j] = k.split(':').map(Number), e = [i * T - 0.0003, j * T - 0.0003, (i + 1) * T + 0.0003, (j + 1) * T + 0.0003].map(v => +v.toFixed(5)).join(',');
  const u = `https://api3.geo.admin.ch/rest/services/api/MapServer/identify?geometryType=esriGeometryEnvelope&geometry=${e}&sr=4326&layers=all:ch.swisstopo.swisstlm3d-strassen&tolerance=0&mapExtent=${e}&imageDisplay=800,600,96&returnGeometry=true&geometryFormat=geojson&limit=500`;
  const res = await fetch(u, { headers: { 'User-Agent': 'route-practice-tool' } }); if (!res.ok) { console.error('tile', k, res.status); continue; }
  const R = (await res.json()).results || [];
  cache[k] = R.map(f => { const g = f.geometry; const parts = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []; return { o: f.properties.objektart, l: parts.map(p => p.map(c => [+c[0].toFixed(7), +c[1].toFixed(7)])) }; });
  fetched++; if (fetched % 20 === 0) { writeFileSync(cacheF, JSON.stringify(cache)); console.log('tiles', fetched); } await new Promise(r => setTimeout(r, 120)); }
writeFileSync(cacheF, JSON.stringify(cache)); console.log('tiles fetched', fetched, 'total', tiles.size);
const rad = Math.PI / 180, out = {};
for (const r0 of ROUTES) { const r = route(r0.id), raw = [];
  for (let d = 0; d <= r._len; d += 10) { const p = pointAt(r, d), a = pointAt(r, Math.max(0, d - 8)), b = pointAt(r, Math.min(r._len, d + 8));
    const kx = 111320 * Math.cos(p[1] * rad), hx = (b[0] - a[0]) * kx, hy = (b[1] - a[1]) * 110540, hl = Math.hypot(hx, hy) || 1, ux = hx / hl, uy = hy / hl;
    let best = null;   // ordinary TLM roads only (objektart >= 8): motorway carriageways and ramps differ by design
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const [i, j] = key(p[0], p[1]).split(':').map(Number);
      for (const f of cache[`${i + di}:${j + dj}`] || []) if (f.o >= 8) for (const L of f.l) for (let s = 1; s < L.length; s++) {
        const ax = (L[s - 1][0] - p[0]) * kx, ay = (L[s - 1][1] - p[1]) * 110540, bx = (L[s][0] - p[0]) * kx, by = (L[s][1] - p[1]) * 110540, sx = bx - ax, sy = by - ay, sl = Math.hypot(sx, sy) || 1;
        if (Math.abs(sx / sl * ux + sy / sl * uy) < 0.9) continue;   // must run along the route (±25°)
        const t = Math.max(0, Math.min(1, -(ax * sx + ay * sy) / (sl * sl))), qx = ax + t * sx, qy = ay + t * sy, dd = Math.hypot(qx, qy);
        if (dd < 7 && (!best || dd < best.dd)) best = { dd, side: qx * uy - qy * ux }; } }   // side > 0: TLM axis right of the route
    raw.push(best ? best.side : null); }
  // median over ±30 m, keep only consistent offsets ≥ 0.7 m
  const fix = raw.map((_, i) => { const w = raw.slice(Math.max(0, i - 3), i + 4).filter(v => v != null).sort((x, y) => x - y); if (w.length < 4) return 0; const m = w[w.length >> 1]; return Math.abs(m) >= 0.7 ? +m.toFixed(1) : 0; });
  out[r0.id] = fix; const big = fix.filter(v => Math.abs(v) >= 1.5).length; console.log(r0.id, 'samples', fix.length, '≥0.7 m:', fix.filter(v => v).length, '≥1.5 m:', big, 'max', Math.max(...fix.map(Math.abs)));
}
writeFileSync(outF, JSON.stringify({ step: 10, fix: out }));
