// Road-centre correction: OSM road lines (our route lines) can sit metres beside the real road in the swisstopo aerial photo
// (user, Les Fontanettes: "he says I'm in the middle of the road when I'm clearly on the right, he expects me to drive in the grass").
// Compares every route with the swisstopo swissTLM3D road axis (same survey as the photo) and writes 3d/centre-fix.json:
// { step: 10, fix: { routeId: [metres, ...] } } = how far the real road centre is RIGHT (+) / LEFT (-) of the route line, every 10 m (0 where < 0.7 m).
// 3d/core.js moves the route line itself by these values (shiftLine; check with node tools/centre-shift-check.mjs).
// Usage: node tools/centre-fix.mjs   (TLM tiles cached in data/tlm-roads.json; public geo.admin API, no key)
import { writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt } from './geo.mjs';
import { cacheF, T, key, loadTlm, sideAt } from './tlm-match.mjs';
const outF = new URL('../3d/centre-fix.json', import.meta.url).pathname;
const cache = loadTlm();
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
const out = {};
for (const r0 of ROUTES) { const r = route(r0.id), raw = [];
  // real roads only (tlm-match.mjs ROADS): the first version took every objektart >= 8, so a footpath or farm track beside the road could win
  // and pull the "centre" off the carriageway. That was harmless for judging keep-right, not once 3d/core.js MOVES the route line onto it.
  for (let d = 0; d <= r._len; d += 10) { const best = sideAt(cache, pointAt(r, d), pointAt(r, Math.max(0, d - 8)), pointAt(r, Math.min(r._len, d + 8))); raw.push(best ? best.side : null); }
  // median over ±30 m, keep only consistent offsets ≥ 0.7 m
  const fix = raw.map((_, i) => { const w = raw.slice(Math.max(0, i - 3), i + 4).filter(v => v != null).sort((x, y) => x - y); if (w.length < 4) return 0; const m = w[w.length >> 1]; return Math.abs(m) >= 0.7 ? +m.toFixed(1) : 0; });
  out[r0.id] = fix; const big = fix.filter(v => Math.abs(v) >= 1.5).length; console.log(r0.id, 'samples', fix.length, '≥0.7 m:', fix.filter(v => v).length, '≥1.5 m:', big, 'max', Math.max(...fix.map(Math.abs)));
}
writeFileSync(outF, JSON.stringify({ step: 10, fix: out }));
