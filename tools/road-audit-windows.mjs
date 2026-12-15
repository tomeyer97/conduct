// Road audit, step 1: cut every route into ~250 m windows, drop the ones another route already covers, and write what the SYSTEM believes
// about each window (drawn roads with class / width / one-way / lanes, the route line, manoeuvres, limits, narrow-road zones) so that
// tools/road-audit-render.mjs can draw it over the swisstopo aerial photo and a reviewer can compare belief with reality.
//   node tools/road-audit-windows.mjs            -> tools/.cache/road-audit/windows.json
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { ROOT, loadRoutes, lv95 } from './next-bake-src.mjs';
import { expandGraph, prepRoad } from '../3d/next/build.js';
const OUT = ROOT + 'tools/.cache/road-audit/'; mkdirSync(OUT, { recursive: true });
const G = expandGraph(JSON.parse(readFileSync(ROOT + '3d/next/graph.json'))), OX = G.origin.E, ON = G.origin.N;
const NARROW = JSON.parse(readFileSync(ROOT + '3d/narrow.json')).routes || {};
const WIN = 250, M = 35, PPM = 4, RES = .25, Z = 27, TS = 256 * RES, E0 = 2420000, N0 = 1350000;
const roads = G.roads.map(r => prepRoad(r)).filter(r => !r.skip && r.s && r.kind === 0);
const cell = new Map(), ck = (x, z) => Math.floor(x / 60) + ':' + Math.floor(z / 60);
roads.forEach((r, i) => { const seen = new Set(); for (const s of r.s) { const k = ck(s.x, s.z); if (!seen.has(k)) { seen.add(k); if (!cell.has(k)) cell.set(k, []); cell.get(k).push(i); } } });
const covered = new Set(), cov = (x, z) => Math.round(x / 14) + ':' + Math.round(z / 14);
const wins = [];
for (const r of loadRoutes()) { const L = r.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - OX, -(p[1] - ON)]; }), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
  const len = cum[cum.length - 1], at = d => { let i = 1; while (i < L.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [L[i - 1][0] + (L[i][0] - L[i - 1][0]) * f, L[i - 1][1] + (L[i][1] - L[i - 1][1]) * f]; };
  for (let d0 = 0; d0 < len; d0 += WIN) { const d1 = Math.min(len, d0 + WIN), pts = []; for (let d = d0; d <= d1; d += 2) pts.push([...at(d).map(v => Math.round(v * 10) / 10), Math.round(d)]);
    const samp = pts.filter((p, i) => i % 6 === 0), dup = samp.filter(p => covered.has(cov(p[0], p[1]))).length / samp.length;
    if (dup < .75) for (const p of pts) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) covered.add(Math.round(p[0] / 14 + a) + ':' + Math.round(p[1] / 14 + b));
    if (dup >= .75) continue;
    const x0 = Math.min(...pts.map(p => p[0])) - M, x1 = Math.max(...pts.map(p => p[0])) + M, z0 = Math.min(...pts.map(p => p[1])) - M, z1 = Math.max(...pts.map(p => p[1])) + M;
    const ids = new Set(); for (let a = Math.floor(x0 / 60); a <= Math.floor(x1 / 60); a++) for (let b = Math.floor(z0 / 60); b <= Math.floor(z1 / 60); b++) for (const i of cell.get(a + ':' + b) || []) ids.add(i);
    const rs = [...ids].map(i => roads[i]).map(q => ({ id: q.id, k: q.k, w: Math.round(q.w * 10) / 10, oneway: !!q.oneway, rb: !!q.rb, lanes: q.lanes || null, name: q.name || '', st: q.struct || 0, s: q.s.filter(s => s.x > x0 - 15 && s.x < x1 + 15 && s.z > z0 - 15 && s.z < z1 + 15).map(s => [Math.round(s.x * 10) / 10, Math.round(s.z * 10) / 10, Math.round(s.nx * 100) / 100, Math.round(s.nz * 100) / 100]) })).filter(q => q.s.length > 1);
    // the road the route is on, per 25 m: nearest drawn road roughly parallel to the route
    const under = []; for (let i = 0; i < pts.length; i += 12) { const p = pts[i], a = pts[Math.max(0, i - 2)], b = pts[Math.min(pts.length - 1, i + 2)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l; let best = null, bd = 9;
      for (const q of rs) for (const s of q.s) { const dd = Math.hypot(s[0] - p[0], s[1] - p[1]); if (dd > 9) continue; const al = Math.abs(-s[3] * tx + s[2] * tz), sc = dd + (1 - al) * 10; if (sc < bd) { bd = sc; best = { q, off: Math.round(((s[0] - p[0]) * -tz + (s[1] - p[1]) * tx) * 10) / 10 }; } }
      under.push({ d: p[2], road: best ? `${best.q.k}${best.q.oneway ? ' ONE-WAY' : ' two-way'}${best.q.lanes ? ' lanes=' + best.q.lanes : ''} w=${best.q.w}m${best.q.name ? ' "' + best.q.name + '"' : ''}` : 'NO DRAWN ROAD within 9 m', centreOff: best ? best.off : null }); }
    const facts = { under: under.filter((u, i) => !i || u.road !== under[i - 1].road || Math.abs((u.centreOff || 0) - (under[i - 1].centreOff || 0)) > 1),
      steps: (r.steps || []).filter(s => s.d >= d0 - 20 && s.d <= d1 + 20).map(s => ({ d: s.d, type: s.type, mod: s.mod, name: s.name, exit: s.exit, stop: !!s.stop })),
      limits: (r.speed || []).filter(s => s.d >= d0 - 50 && s.d <= d1).map(s => ({ d: s.d, v: s.v })),
      narrow: (NARROW[r.id] || []).filter(n => n.d1 > d0 && n.d0 < d1).map(n => ({ d0: n.d0, d1: n.d1, cls: n.cls, w: n.w, why: n.why })) };
    const tiles = []; for (let c = Math.floor((x0 + OX - E0) / TS); c <= Math.floor((x1 + OX - E0) / TS); c++) for (let w = Math.floor((N0 - (ON - z0)) / TS); w <= Math.floor((N0 - (ON - z1)) / TS); w++) tiles.push([`${Z}/${c}/${w}`, E0 + c * TS - OX, ON - (N0 - w * TS)]);
    wins.push({ id: `${r.id}_${String(Math.round(d0)).padStart(5, '0')}`, route: r.id, d0: Math.round(d0), d1: Math.round(d1), x0, x1, z0, z1, PPM, TS, tiles, roads: rs, pts, facts }); } }
writeFileSync(OUT + 'windows.json', JSON.stringify(wins));
writeFileSync(OUT + 'facts.json', JSON.stringify(Object.fromEntries(wins.map(w => [w.id, { route: w.route, d0: w.d0, d1: w.d1, ...w.facts }])), null, 1));
const by = {}; for (const w of wins) by[w.route] = (by[w.route] || 0) + 1;
console.log(wins.length, 'windows', JSON.stringify(by), 'tiles', wins.reduce((s, w) => s + w.tiles.length, 0));
