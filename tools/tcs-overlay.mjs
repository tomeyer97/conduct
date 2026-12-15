// What the next version DRAWS in an LV95 box, as an overlay for tools/tcs-crop.mjs: every road of 3d/next/graph.json as its ribbon outline
// (width from build.js prepRoad; cyan = drivable, grey = paths, label = class / width / maxspeed), car parks (yellow), grass (green),
// buildings (orange), hedges / fences (dark green / white dashes), the route line of one route (magenta, tick every 10 m in app metres).
//   node tools/tcs-overlay.mjs <E0> <N0> <E1> <N1> <out.json> [routeId = L-TOWN] [metres of route = 160] [extra.json to append]
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROOT, lv95 } from './next-bake-src.mjs';
import { prepRoad, decodeTile, TILE } from '../3d/next/build.js';
import { route, pointAt } from './geo.mjs';
const [a, b, c, d, out, rid = 'L-TOWN', rl = '160', extra] = process.argv.slice(2), x0 = +a, n0 = +b, x1 = +c, n1 = +d;
const G = JSON.parse(readFileSync(ROOT + '3d/next/graph.json', 'utf8')), OX = G.origin.E, ON = G.origin.N, EN = p => [p[0] + OX, ON - p[1]], inb = P => P.some(p => p[0] > x0 - 20 && p[0] < x1 + 20 && p[1] > n0 - 20 && p[1] < n1 + 20), O = [];
const tiles = new Set(); for (const e of [x0, x1]) for (const n of [n0, n1]) tiles.add(Math.floor((e - OX) / TILE) + '_' + Math.floor(-(n - ON) / TILE));
for (const k of tiles) { const f = ROOT + '3d/next/tiles/' + k + '.bin'; if (!existsSync(f)) continue; const bf = readFileSync(f), T = decodeTile(bf.buffer.slice(bf.byteOffset, bf.byteOffset + bf.byteLength));
  for (const A of T.ar) { const P = A.p.map(EN); if (!inb(P)) continue; if (A.k === 'parking') O.push({ pts: P, close: 1, col: '#ff0', w: 2, fill: 'rgba(255,255,0,.10)', label: 'parking' }); else if (/grass|park|garden|meadow/.test(A.k)) O.push({ pts: P, close: 1, col: '#3f3', w: 1, dash: [4, 3] }); }
  for (const B of T.bl) { if (!B.own) continue; const P = B.p.map(EN); if (inb(P)) O.push({ pts: P, close: 1, col: '#f80', w: 2, fill: 'rgba(255,136,0,.12)' }); }
  for (const H of T.hg) { const P = H.map(EN); if (inb(P)) O.push({ pts: P, col: '#083', w: 3, dash: [6, 4] }); } for (const H of [...T.fc, ...T.wl]) { const P = H.map(EN); if (inb(P)) O.push({ pts: P, col: '#fff', w: 1.5, dash: [3, 3] }); }
  for (const p of T.tr) { const q = EN(p); if (inb([q])) O.push({ pts: [[q[0] - 1.5, q[1]], [q[0], q[1] + 1.5], [q[0] + 1.5, q[1]], [q[0], q[1] - 1.5]], close: 1, col: '#0c4', w: 1.5 }); } }
for (const g of G.roads) { const P = []; for (let i = 0; i < g.p.length; i += 2) P.push([g.p[i] / 100, g.p[i + 1] / 100]); if (!inb(P.map(EN))) continue; if (g.area) { O.push({ pts: P.map(EN), close: 1, col: '#fff', w: 2, dash: [8, 4], fill: 'rgba(255,255,255,.10)', label: 'paved area (photo painted)' }); continue; } const r = prepRoad({ ...g, p: P, s: null }); if (r.skip) continue;
  const L = [], R = []; for (const q of r.s) { L.push(EN([q.x - q.nx * r.w / 2, q.z - q.nz * r.w / 2])); R.push(EN([q.x + q.nx * r.w / 2, q.z + q.nz * r.w / 2])); }
  const col = r.drive ? (g.k === 'raceway' ? '#f6f' : r.struct ? '#f33' : '#0ff') : '#bbb', m = r.s[r.s.length >> 1];
  O.push({ pts: [...L, ...R.reverse()], close: 1, col, w: 1.5 }); O.push({ pts: r.s.map(q => EN([q.x, q.z])), col, w: 1, dash: [5, 5] });
  O.push({ pts: [EN([m.x, m.z])], col, label: `${g.k.slice(0, 5)}${g.t.service ? '/aisle' : ''} ${r.w.toFixed(1)}m${g.t.maxspeed ? ' ' + g.t.maxspeed : ''}${g.oneway ? ' 1way' : ''}${r.struct === 1 ? ' BRIDGE' : ''}` }); }
{ const r = route(rid), L = []; for (let s = 0; s <= +rl; s += 1) L.push(lv95(...pointAt(r, s))); O.push({ pts: L, col: '#ff2bd6', w: 2 });
  for (let s = 0; s <= +rl; s += 10) { const p = lv95(...pointAt(r, s)); O.push({ pts: [[p[0] - .6, p[1] - .6], [p[0] + .6, p[1] + .6]], col: '#fff', w: 3, label: s % 20 === 0 ? String(s) : '' }); } }
if (extra) O.push(...JSON.parse(readFileSync(extra, 'utf8')));
writeFileSync(out, JSON.stringify(O)); console.log(out, O.length, 'shapes');
