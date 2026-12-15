// Checks the road alignment of the baked graph against the swisstopo road axis ALONG THE ROUTES (what the learner sees):
//   node tools/next-align-eval.mjs [graph.json] [--all]     (default 3d/next/graph.json; give an older graph to compare; --all lists every route stretch still > 1.2 m off)
// per route point (every 10 m): c = how far the nearest drawn carriageway centre is right(+) of the route line, t = the same for the TLM axis,
// f = 3d/centre-fix.json (what the run-time route shift uses). Prints |c - t| (drawn road vs real road) and |c - f| (drawn road vs shifted route line).
import { readFileSync } from 'node:fs';
import { ROOT, loadRoutes, lv95 } from './next-bake-src.mjs';
import { expandGraph, prepRoad } from '../3d/next/build.js';
import { loadTlm } from './next-road-align.mjs';
const args = process.argv.slice(2), gf = args.find(a => !a.startsWith('--')) || ROOT + '3d/next/graph.json', ALL = args.includes('--all');
const G = expandGraph(JSON.parse(readFileSync(gf))), OX = G.origin.E, ON = G.origin.N, loc = (lon, lat) => { const p = lv95(lon, lat); return [p[0] - OX, -(p[1] - ON)]; };
const CF = JSON.parse(readFileSync(ROOT + '3d/centre-fix.json')).fix, FIND = JSON.parse(readFileSync(ROOT + 'data/road-audit-findings.json')), OFF = (FIND.findings || FIND).filter(f => f.type === 'offset');
const grid = new Map(), put = (x, z, v) => { const k = Math.floor(x / 20) + ':' + Math.floor(z / 20); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(v); };
for (const r of G.roads.map(r => prepRoad(r))) if (!r.skip && r.s && r.drive) for (const s of r.s) put(s.x, s.z, [s.x, s.z, s.tx, s.tz, 0, r]);
for (const g of loadTlm(ROOT + 'data/tlm-roads.json', loc, [8, 9, 10, 11, 12, 15, 16, 20])) { const l = Math.hypot(g[2] - g[0], g[3] - g[1]), n = Math.max(1, Math.ceil(l / 2)); for (let k = 0; k <= n; k++) put(g[0] + (g[2] - g[0]) * k / n, g[1] + (g[3] - g[1]) * k / n, [g[0] + (g[2] - g[0]) * k / n, g[1] + (g[3] - g[1]) * k / n, (g[2] - g[0]) / l, (g[3] - g[1]) / l, 1, null]); }
const near = (p, tx, tz, kind) => { let b = null, bd = 9; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (const q of grid.get((Math.floor(p[0] / 20) + a) + ':' + (Math.floor(p[1] / 20) + c)) || []) { if (q[4] !== kind || Math.abs(q[2] * tx + q[3] * tz) < .9) continue; const dx = q[0] - p[0], dz = q[1] - p[1]; if (Math.abs(dx * tx + dz * tz) > 2) continue; const lat = -dx * tz + dz * tx; if (Math.abs(lat) < bd) { bd = Math.abs(lat); b = { lat, r: q[5] }; } } return b; };
const E = [.5, 1.2, 2, 3, 4], H = () => [0, 0, 0, 0, 0, 0], bin = (h, v) => { let j = 0; while (j < E.length && v >= E[j]) j++; h[j]++; }, hT = H(), hF = H(), rows = {}, left = [];
for (const r of loadRoutes()) { const L = r.line.map(q => loc(q[0], q[1])), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1])); const len = cum[cum.length - 1];
  const at = d => { d = Math.max(0, Math.min(len, d)); let i = 1; while (i < L.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [L[i - 1][0] + (L[i][0] - L[i - 1][0]) * f, L[i - 1][1] + (L[i][1] - L[i - 1][1]) * f]; };
  const row = rows[r.id] = []; for (let d = 0; d <= len; d += 10) { const p = at(d), a = at(d - 8), b = at(d + 8), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l, c = near(p, tx, tz, 0), t = near(p, tx, tz, 1), f = (CF[r.id] || [])[d / 10] || 0;
    row.push({ d, c: c ? c.lat : null, t: t ? t.lat : null, f, k: c ? c.r.k + (c.r.rb ? ' rb' : c.r.struct ? ' struct' : c.r.oneway ? ' 1way' : '') : '' }); if (c && t && !/motorway/.test(c.r.k)) bin(hT, Math.abs(c.lat - t.lat)); if (c && !/motorway/.test(c.r.k)) bin(hF, Math.abs(c.lat - f)); }
  let run = null; for (const q of row) { const bad = q.c != null && q.t != null && Math.abs(q.c - q.t) >= 1.2 && !/motorway/.test(q.k); if (bad) { if (!run) left.push(run = { id: r.id, d0: q.d, d1: q.d, mx: 0, k: new Set() }); run.d1 = q.d; run.mx = Math.max(run.mx, Math.abs(q.c - q.t)); run.k.add(q.k); } else run = null; } }
console.log(gf.replace(ROOT, ''));
console.log('route points (10 m, not motorway) by |drawn centre - TLM axis|   <0.5 | 0.5-1.2 | 1.2-2 | 2-3 | 3-4 | >=4 m:', hT.join(' | '));
console.log('route points by |drawn centre - centre-fix shift of the route|  <0.5 | 0.5-1.2 | 1.2-2 | 2-3 | 3-4 | >=4 m:', hF.join(' | '));
console.log('audit "offset" stretches: mean / max |drawn centre - TLM axis| (m), points with both known');
for (const f of OFF) { const q = (rows[f.route] || []).filter(q => q.d >= f.d0 && q.d <= f.d1 && q.c != null && q.t != null), v = q.map(q => Math.abs(q.c - q.t)), vf = q.map(q => Math.abs(q.c - q.f)); console.log(' ', f.route.padEnd(14), String(f.d0).padStart(5) + '-' + String(f.d1).padEnd(5), f.severity.padEnd(6), q.length ? `mean ${(v.reduce((s, x) => s + x, 0) / v.length).toFixed(2)} max ${Math.max(...v).toFixed(2)} | vs shifted route: max ${Math.max(...vf).toFixed(2)} | n ${q.length} ${[...new Set(q.map(q => q.k))].join(',')}` : 'no data'); }
const long = left.filter(x => x.d1 - x.d0 >= 30); console.log(`route stretches still >= 1.2 m beside the TLM axis: ${left.length} (${left.reduce((s, x) => s + x.d1 - x.d0 + 10, 0)} m), of which >= 30 m long: ${long.length} (${long.reduce((s, x) => s + x.d1 - x.d0 + 10, 0)} m)`);
if (ALL) for (const x of long) console.log(' ', x.id, x.d0 + '-' + x.d1, 'max', x.mx.toFixed(1), [...x.k].join(','));
