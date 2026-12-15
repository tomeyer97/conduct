// What kind of carriageway each route runs on, metre by metre, from the road graph (OpenStreetMap ways in 3d/next/graph.json):
//   oneway  stretches where the route follows a ONE-WAY carriageway (one half of a divided road, a slip lane, a ramp): there is no oncoming
//           traffic on it, no centre line to keep right of, and it is not a "narrow two-way road"
//   multi   stretches with two or more lanes in the route's direction: [d0, d1, lanes]
// -> 3d/road-facts.json, read by core.js (SIM.oneWayAt / SIM.lanesAt) for traffic.js, narrow.js, freedrive.js.   node tools/road-facts.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { ROOT, loadRoutes, lv95 } from './next-bake-src.mjs';
import { expandGraph, prepRoad } from '../3d/next/build.js';
import { dist as appDist } from './geo.mjs';   // the app measures d along a route with this (haversine); the projected LV95 line is ~0.1 % longer (up to 35 m at the end of a route)
const G = expandGraph(JSON.parse(readFileSync(ROOT + '3d/next/graph.json'))), OX = G.origin.E, ON = G.origin.N, STEP = 5;
const roads = G.roads.map(r => prepRoad(r)).filter(r => !r.skip && r.s && r.drive), cell = new Map();
roads.forEach((r, i) => { for (const s of r.s) { const k = Math.floor(s.x / 20) + ':' + Math.floor(s.z / 20); if (!cell.has(k)) cell.set(k, new Set()); cell.get(k).add(i); } });
const runs = (flag, minLen, gap) => { const out = []; let a = -1; for (let i = 0; i <= flag.length; i++) { if (flag[i] && a < 0) a = i; if (!flag[i] && a >= 0) { out.push([a * STEP, (i - 1) * STEP]); a = -1; } }
  const m = []; for (const r of out) { if (m.length && r[0] - m[m.length - 1][1] <= gap) m[m.length - 1][1] = r[1]; else m.push(r); } return m.filter(r => r[1] - r[0] >= minLen); };
// curated corrections (data/road-fixes.json, from the top-down audit): a stretch of one route, carried to every route on the same road
const FIX = (() => { try { return JSON.parse(readFileSync(ROOT + 'data/road-fixes.json')).fixes || []; } catch { return []; } })();
const RL = {}; for (const r of loadRoutes()) { const L = r.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - OX, -(p[1] - ON)]; }), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1])); RL[r.id] = { L, cum }; }
const atR = (id, d) => { const { L, cum } = RL[id]; let i = 1; while (i < L.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [L[i - 1][0] + (L[i][0] - L[i - 1][0]) * f, L[i - 1][1] + (L[i][1] - L[i - 1][1]) * f]; };
const fixPts = FIX.filter(f => RL[f.route]).map(f => { const pts = []; for (let d = f.d0; d <= Math.max(f.d1, f.d0 + 1); d += 5) { const p = atR(f.route, d), q = atR(f.route, d + 3), l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; pts.push([p[0], p[1], (q[0] - p[0]) / l, (q[1] - p[1]) / l]); } return { f, pts }; });
const fixAt = (p, tx, tz, kind) => { for (const { f, pts } of fixPts) { if (f.kind !== kind) continue; for (const q of pts) { if (Math.abs(q[0] - p[0]) > 9 || Math.abs(q[1] - p[1]) > 9 || Math.hypot(q[0] - p[0], q[1] - p[1]) > 9) continue; const dot = q[2] * tx + q[3] * tz; if (kind === 'lanesFwd' ? dot > .8 : Math.abs(dot) > .8) return f; } } return null; };
const out = { generated: new Date().toISOString(), source: 'OpenStreetMap ways (3d/next/graph.json) matched to each route line; tools/road-facts.mjs', routes: {} };
for (const r of loadRoutes()) { const L = r.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - OX, -(p[1] - ON)]; }), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
  const cumA = [0]; for (let i = 1; i < r.line.length; i++) cumA.push(cumA[i - 1] + appDist(r.line[i - 1], r.line[i]));
  const appD = d => { let i = 1; while (i < L.length - 1 && cum[i] < d) i++; const f = Math.max(0, Math.min(1, (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1))); return Math.round(cumA[i - 1] + (cumA[i] - cumA[i - 1]) * f); }, inApp = z => [appD(z[0]), appD(z[1]), ...z.slice(2)];   // zones are found on the projected line, written in the app's metres
  const len = cum[cum.length - 1]; let seg = 1; const at = d => { while (seg < L.length - 1 && cum[seg] < d) seg++; const f = (d - cum[seg - 1]) / ((cum[seg] - cum[seg - 1]) || 1); return [L[seg - 1][0] + (L[seg][0] - L[seg - 1][0]) * f, L[seg - 1][1] + (L[seg][1] - L[seg - 1][1]) * f]; };
  const P = []; for (let d = 0; d <= len; d += STEP) P.push(at(d));
  const one = [], lanes = [], notN = [];
  P.forEach((p, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l; let best = null, bd = 8;
    for (let ca = -1; ca <= 1; ca++) for (let cb = -1; cb <= 1; cb++) for (const ri of cell.get((Math.floor(p[0] / 20) + ca) + ':' + (Math.floor(p[1] / 20) + cb)) || []) { const q = roads[ri]; for (const s of q.s) { const dd = Math.hypot(s.x - p[0], s.z - p[1]); if (dd > 8) continue; const al = Math.abs(s.tx * tx + s.tz * tz); if (al < .8) continue; const sc = dd + (1 - al) * 12; if (sc < bd) { bd = sc; best = q; } } }
    one.push(!!(best && best.oneway && !best.rb)); const n = best ? (best.oneway ? (best.lanes || 1) : best.lanes >= 4 ? Math.floor(best.lanes / 2) : 1) : 1; const fl = fixAt(p, tx, tz, 'lanesFwd'); lanes.push(fl ? fl.lanes : best && !best.rb ? n : 1); notN.push(!!fixAt(p, tx, tz, 'notNarrow')); });
  const multi = []; for (const n of [2, 3, 4]) for (const z of runs(lanes.map(v => v === n), 60, 20)) multi.push([z[0], z[1], n]); multi.sort((a, b) => a[0] - b[0]);
  out.routes[r.id] = { oneway: runs(one, 40, 30).map(inApp), multi: multi.map(inApp), notNarrow: runs(notN, 20, 15).map(inApp) };
  console.log(r.id.padEnd(15), 'one-way', out.routes[r.id].oneway.map(z => z.join('-')).join(' ').slice(0, 200), '| multi', multi.map(z => z.join('-')).join(' ').slice(0, 90), '| notNarrow', out.routes[r.id].notNarrow.map(z => z.join('-')).join(' ').slice(0, 200)); }
writeFileSync(ROOT + '3d/road-facts.json', JSON.stringify(out));
