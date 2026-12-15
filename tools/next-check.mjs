// Offline checks of the baked tiled world (no browser): node tools/next-check.mjs [seams] [onroad] [headroom] [terrain] [aware]   (all when none is named)
//   seams     every tile is built; the shared terrain edge (heights, normals) and the road surface of neighbours are compared; build times, triangles
//   onroad    every 5 m of every route: is there a carriageway under the centreline, how far is the baked route height from it, steps steeper than 16 %
//   headroom  deck height minus the lower road's surface wherever a road passes under a bridge
//   terrain   does the ground poke through a bridge deck or bury a road; where does a road hang above its ground
//   aware     the traffic analysis for every route over the graph (same glue as main.js): counts, time, exceptions
import { readFileSync } from 'node:fs';
import { ROOT, loadRoutes, lv95 } from './next-bake-src.mjs';
import { decodeTile, buildTile, expandGraph, prepRoad, roadY, TILE, FN } from '../3d/next/build.js';
const root = ROOT.replace(/\/$/, ''), want = process.argv.slice(2), on = k => !want.length || want.includes(k);
const G = expandGraph(JSON.parse(readFileSync(root + '/3d/next/graph.json'))), RH = JSON.parse(readFileSync(root + '/3d/next/routes-h.json'));
const tileBuf = (a, b) => { const buf = readFileSync(`${root}/3d/next/tiles/${a}_${b}.bin`); return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); };
const cache = new Map(), tileAt = (x, z) => { const k = Math.floor(x / TILE) + '_' + Math.floor(z / TILE); if (!cache.has(k)) { if (cache.size > 40) cache.delete(cache.keys().next().value); let t = null; try { t = buildTile(decodeTile(tileBuf(Math.floor(x / TILE), Math.floor(z / TILE))), i => G.roads[i], { meshes: false }); } catch {} cache.set(k, t); } return cache.get(k); };
const local = r => r.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - G.origin.E, -(p[1] - G.origin.N)]; });

if (on('seams')) {
  const T = new Map(), ms = [], tris = [];
  for (const [a, b] of G.tiles) { const t0 = performance.now(), o = buildTile(decodeTile(tileBuf(a, b)), i => G.roads[i]); ms.push(performance.now() - t0); tris.push(o.stats.tris);
    T.set(a + ',' + b, { pos: o.terrain.position, nrm: o.terrain.normal, stats: o.stats, hS: o.fn.hS, hRoad: o.fn.hRoad, surface: o.fn.surface, roads: o.roads.position.length / 9, bytes: Object.values(o).reduce((s, v) => s + (v && v.position ? Object.values(v).reduce((q, x) => q + x.byteLength, 0) : 0), 0) }); }
  let worst = 0, worstN = 0, pairs = 0, wS = 0, wR = 0, where = '', whereR = '', nR = 0;
  for (const [a, b] of G.tiles) { const A = T.get(a + ',' + b), E = T.get((a + 1) + ',' + b), S = T.get(a + ',' + (b + 1));
    if (E) { pairs++; for (let j = 0; j < FN; j++) { const ka = (j * FN + FN - 1) * 3, kb = (j * FN) * 3, d = Math.abs(A.pos[ka + 1] - E.pos[kb + 1]); if (d > worst) { worst = d; where = `${a},${b} E j=${j}`; } worstN = Math.max(worstN, Math.abs(A.nrm[ka] - E.nrm[kb]) + Math.abs(A.nrm[ka + 2] - E.nrm[kb + 2]));
        const x = (a + 1) * TILE, z = b * TILE + j * 2.5; wS = Math.max(wS, Math.abs(A.hS(x - .01, z) - E.hS(x + .01, z))); { const dR = Math.abs(A.hRoad(x - .01, z) - E.hRoad(x + .01, z)); if (dR > .15) nR++; if (dR > wR) { wR = dR; whereR = `${Math.round(x)},${Math.round(z)}`; } } } }
    if (S) { pairs++; for (let i = 0; i < FN; i++) { const ka = ((FN - 1) * FN + i) * 3, kb = i * 3, d = Math.abs(A.pos[ka + 1] - S.pos[kb + 1]); if (d > worst) { worst = d; where = `${a},${b} S i=${i}`; } worstN = Math.max(worstN, Math.abs(A.nrm[ka] - S.nrm[kb]) + Math.abs(A.nrm[ka + 2] - S.nrm[kb + 2]));
        const x = a * TILE + i * 2.5, z = (b + 1) * TILE; wS = Math.max(wS, Math.abs(A.hS(x, z - .01) - S.hS(x, z + .01))); { const dR = Math.abs(A.hRoad(x, z - .01) - S.hRoad(x, z + .01)); if (dR > .15) nR++; if (dR > wR) { wR = dR; whereR = `${Math.round(x)},${Math.round(z)}`; } } } } }
  ms.sort((a, b) => a - b); tris.sort((a, b) => a - b); const sum = a => a.reduce((s, v) => s + v, 0);
  console.log(`tiles ${T.size}, neighbour pairs ${pairs}; shared terrain edge: max height difference ${worst.toExponential(2)} m (${where}), max normal difference ${worstN.toExponential(2)}; road surface across borders: hS ${wS.toFixed(4)} m, hRoad ${wR.toFixed(4)} m at ${whereR}, ${nR} border points above 0.15 m (2 cm apart)`);
  console.log(`build ms (Node, one thread): median ${ms[ms.length >> 1].toFixed(0)}, p90 ${ms[ms.length * .9 | 0].toFixed(0)}, max ${ms[ms.length - 1].toFixed(0)}; triangles per tile: median ${tris[tris.length >> 1]}, max ${tris[tris.length - 1]}, total ${sum(tris)}`);
  console.log('totals', JSON.stringify([...T.values()].reduce((s, t) => ({ roads: s.roads + t.stats.roads, buildings: s.buildings + t.stats.buildings, trees: s.trees + t.stats.trees, lifted: (s.lifted || 0) + t.stats.lifted, MB: s.MB + t.bytes / 1048576 }), { roads: 0, buildings: 0, trees: 0, MB: 0 })));
}
if (on('onroad')) {
  for (const r of loadRoutes()) { const L = local(r), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
    const h = RH[r.id].h.map(v => v / 100), off = [], dev = [], steep = []; let n = 0, i = 1, prev = null, maxG = 0, noTile = 0;
    for (let d = 0; d <= cum[cum.length - 1]; d += 5) { while (i < cum.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), x = L[i - 1][0] + (L[i][0] - L[i - 1][0]) * f, z = L[i - 1][1] + (L[i][1] - L[i - 1][1]) * f, t = h[i - 1] + (h[i] - h[i - 1]) * f, tl = tileAt(x, z); n++; if (!tl) { noTile++; continue; }
      const deck = RH[r.id].br.includes(i - 1) || RH[r.id].br.includes(i), s = tl.fn.surface(x, z, deck), on = tl.fn.onRoad(x, z); if (!on) off.push(Math.round(d)); if (Math.abs(s - t) > 1) dev.push(Math.round(d) + ':' + (t - s).toFixed(1));
      if (prev != null) { const g = Math.abs(s - prev) / 5; if (g > .16) steep.push(Math.round(d) + ':' + (g * 100).toFixed(0) + '%'); maxG = Math.max(maxG, g); } prev = s; }
    const runs = []; for (const d of off) { const l = runs[runs.length - 1]; if (l && d - l[1] <= 5) l[1] = d; else runs.push([d, d]); }
    console.log(`${r.id}: ${n} points, no tile ${noTile}, off carriageway ${off.length} (${runs.map(a => a[0] === a[1] ? a[0] : a[0] + '-' + a[1]).join(' ')}), |route height - surface| > 1 m: ${dev.length} (${dev.slice(0, 14).join(' ')}), steps > 16 %: ${steep.slice(0, 12).join(' ')}`); }
}
if (on('headroom')) {
  const out = [];
  for (const rb of G.roads) { if (rb.struct !== 1 || !rb.drive) continue; for (const r of G.roads) { if (r.skip || !r.drive || r.struct === 1 || r === rb) continue;
    for (let j = 1; j < rb.p.length; j++) for (let i = 1; i < r.p.length; i++) { const c = rb.p[j - 1], d = rb.p[j], a = r.p[i - 1], b = r.p[i]; if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.min(a[0], b[0]) > Math.max(c[0], d[0]) || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.min(a[1], b[1]) > Math.max(c[1], d[1])) continue;
      const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]); if (Math.abs(den) < 1e-9) continue; const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den, u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      if (r.n[i - 1] === rb.n[j - 1] || r.n[i - 1] === rb.n[j] || r.n[i] === rb.n[j - 1] || r.n[i] === rb.n[j]) continue;
      const x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t, tl = tileAt(x, z); if (!tl) continue; const hi = tl.fn.surface(x, z, true), lo = tl.fn.surface(x, z, false); out.push({ h: hi - lo, at: [Math.round(x), Math.round(z)], over: rb.k + ' ' + rb.id, under: r.k + ' ' + r.id }); } } }
  out.sort((a, b) => a.h - b.h); console.log(`${out.length} road-under-bridge crossings; headroom: min ${out[0].h.toFixed(1)}, median ${out[out.length >> 1].h.toFixed(1)}, max ${out[out.length - 1].h.toFixed(1)} m; below 4 m: ${out.filter(o => o.h < 4).length}`);
  for (const o of out.filter(o => o.h < 4.3)) console.log(o.h.toFixed(2), o.at.join(','), o.over, '/', o.under);
}
if (on('terrain')) {
  let nb = 0, poke = [], nr = 0, bury = [], hang = [];
  for (const [a, b] of G.tiles) { const t = buildTile(decodeTile(tileBuf(a, b)), i => G.roads[i], { meshes: false });
    for (const r of t.roads) { if (!r.drive) continue; for (const q of r.s) { if (q.x < a * TILE || q.x >= a * TILE + TILE || q.z < b * TILE || q.z >= b * TILE + TILE) continue; const hw = r.w / 2;
      for (const o of [-hw * .8, 0, hw * .8]) { const x = q.x + q.nx * o, z = q.z + q.nz * o; if (x < a * TILE || x >= a * TILE + TILE || z < b * TILE || z >= b * TILE + TILE) continue; const y = (q.ab === undefined ? roadY(t.fn.hS, q, x, z) + q.yo : q.ab) + .07, g = t.fn.hAt(x, z);
        if (r.struct === 1) { nb++; if (g > y + .02) poke.push([(g - y).toFixed(2), Math.round(x), Math.round(z), r.id]); }
        else { nr++; if (g > y + .02) bury.push([(g - y).toFixed(2), Math.round(x), Math.round(z), r.id, r.k]); else if (g < y - .6) hang.push([(y - g).toFixed(2), Math.round(x), Math.round(z), r.id, r.k]); } } } } }
  const top = L => L.sort((p, q) => q[0] - p[0]).slice(0, 8).map(x => x.join(' ')).join(' | ');
  console.log(`bridge deck points ${nb}: terrain above the deck at ${poke.length} (${top(poke)})`);
  console.log(`ordinary road points ${nr}: terrain above the road at ${bury.length} (${top(bury)}); road more than 0.6 m above its terrain at ${hang.length} (${top(hang)})`);
}
if (on('aware')) {
  const { analyse } = await import('../3d/next/aware.js'), PRJ = JSON.parse(readFileSync(root + '/3d/pr-junctions.json'));
  const roadList = G.roads.map(prepRoad).filter(r => !r.skip), blds = []; for (let i = 0; i < G.blds.length; i += 2) blds.push({ cx: G.blds[i] / 10, cz: G.blds[i + 1] / 10 });
  const B = { roadList, blds, hRoad: () => 500 }, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
  const makePath = P => { const Qp = [P[0]]; for (let i = 1; i < P.length - 1; i++) { const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]); if (la < .01 || lc < .01) continue; const r = Math.min(9, la * .48, lc * .48), p0 = [b[0] + (a[0] - b[0]) * r / la, b[1] + (a[1] - b[1]) * r / la], p2 = [b[0] + (c[0] - b[0]) * r / lc, b[1] + (c[1] - b[1]) * r / lc];
      for (let k = 0; k <= 8; k++) { const t = k / 8, u = 1 - t; Qp.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]); } }
    Qp.push(P[P.length - 1]); const R = []; let acc = 0, a = Qp[0]; R.push(a); for (let i = 1; i < Qp.length; i++) { const b = Qp[i]; let l = Math.hypot(b[0] - a[0], b[1] - a[1]); while (acc + l >= 1) { const t = (1 - acc) / l; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; R.push(a); l = Math.hypot(b[0] - a[0], b[1] - a[1]); acc = 0; } acc += l; a = b; } return R; };
  for (const r of loadRoutes()) { const toL = q => { const p = lv95(q[0], q[1]); return [p[0] - G.origin.E, -(p[1] - G.origin.N)]; }, line = r.line.map(toL), cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
    const atD = d => { let i = 1; while (i < cum.length - 1 && cum[i] < d) i++; const f = clamp((d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), 0, 1); return [lerp(line[i - 1][0], line[i][0], f), lerp(line[i - 1][1], line[i][1], f)]; };
    const route = { id: r.id, name: r.name, line, speed: (r.speed || []).map(x => ({ ...x, p: atD(x.d) })), labels: (r.labels || []).map(x => ({ ...x, p: atD(x.d) })), steps: (r.steps || []).map(x => ({ ...x, p: x.loc ? toL(x.loc) : null })), junctions: (PRJ.routes[r.id] || []).map(x => ({ ...x, p: toL([x.lon, x.lat]) })) };
    const path = makePath(line); route.h = Float32Array.from(path, () => 500);
    try { const t0 = performance.now(), AW = analyse({ ...G, route }, B, path), ms = performance.now() - t0, by = {}; for (const f of AW.route) by[f.type] = (by[f.type] || 0) + 1;
      const rb = AW.route.filter(f => f.type === 'roundabout'), span = Math.max(0, ...rb.map(f => f.sEnd - f.s)), lim = AW.route.filter(f => f.type === 'limit').length, kinds = new Set(); for (let s = 0; s < path.length; s += 50) { const rd = AW.roadAt(s); kinds.add(rd ? rd.k : 'none'); }
      console.log(`${r.id}: path ${path.length} m, ${Math.round(ms)} ms, ${AW.features.length} facts, on route ${AW.route.length} (${Object.entries(by).map(x => x.join(' ')).join(', ')}), ${AW.signs.length} signs, ${AW.markings.length} markings; longest roundabout passage ${span} m; road classes under the route: ${[...kinds].join(' ')}`); }
    catch (e) { console.log(r.id, 'ANALYSIS FAILED', e.stack.split('\n').slice(0, 3).join(' | ')); } }
}
