// Road furniture standing on a carriageway of the next version (3d/next): survey + top-down pictures.
// The tiles are built offline exactly as the browser builds them (buildTile of 3d/next/build.js); the "walks" soup (rails, parapets, walls,
// posts, pavements) and the hedges are then tested against every drivable carriageway: a piece counts when its centroid lies inside ANOTHER
// way's carriageway (0.3 m inside its edge), stands up from about that road's level (top > surface + 0.25 m, foot < surface + 2.5 m).
// Not counted: the median barrier of two opposite carriageways whose drawn ribbons touch or overlap (a piece within 0.7 m of the middle of the shared strip).
//   node tools/next-rails.mjs survey [out.json]            counts per class, per 2.5 m cell, places (clusters) with route + d (tools/geo.mjs metres)
//   PW=…/playwright/index.mjs node tools/next-rails.mjs crop <routeId> <d> <out.png> [radius m = 45] [px per m = 10]
//        0.1 m aerial photo, carriageway edges (white = at grade, cyan = bridge deck, blue = tunnel), red = steel rail, yellow = concrete
//        (parapet / wall / fascia), orange = posts, magenta ring = a piece the survey counts, green = hedge, thin grey = pavement / kerb,
//        blue fill = asphalt drawn outside every ribbon (the strip decked over between parallel bridge ways; footpaths and round caps show too)
//   BUILD=/path/to/another/build.js: use that copy of build.js (before / after comparisons)
import { readFileSync, writeFileSync } from 'node:fs';
import { ROOT, lv95 } from './next-bake-src.mjs';
import * as geo from './geo.mjs';
const B = await import(process.env.BUILD || '../3d/next/build.js'), { decodeTile, buildTile, expandGraph, roadY, TILE } = B;
const root = ROOT.replace(/\/$/, ''), G = expandGraph(JSON.parse(readFileSync(root + '/3d/next/graph.json')));
const tileBuf = (a, b) => { const buf = readFileSync(`${root}/3d/next/tiles/${a}_${b}.bin`); return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); };
const lin = v => v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4), C = h => { const n = parseInt(h.slice(1), 16); return [lin((n >> 16 & 255) / 255), lin((n >> 8 & 255) / 255), lin((n & 255) / 255)]; };
const CLS = [['rail', '#8e9499'], ['rail', '#7b8085'], ['conc', '#a9a69e'], ['conc', '#8f8c85'], ['post', '#e6e5e0'], ['post', '#1c1c1e']].map(([k, h]) => [k, C(h)]);
const cls = (c, i) => { for (const [k, v] of CLS) if (Math.abs(c[i] - v[0]) < 2e-3 && Math.abs(c[i + 1] - v[1]) < 2e-3 && Math.abs(c[i + 2] - v[2]) < 2e-3) return k; return 'walk'; };
// one tile -> { segs: carriageway samples with surface height, items: pieces of furniture with the way they stand on (or null) }
export function tileItems(a, b) { const T0 = decodeTile(tileBuf(a, b)), q0 = buildTile(T0, i => G.roads[i], { meshes: false }), hS = q0.fn.hS, segs = [], H = new Map();
  q0.roads.forEach((r, ri) => { if (!r.drive) return; r.s.forEach((q, i) => { if (q.x < a * TILE - 40 || q.x > a * TILE + TILE + 40 || q.z < b * TILE - 40 || q.z > b * TILE + TILE + 40) return;
    const y = (q.ab === undefined ? roadY(hS, q, q.x, q.z) + q.yo : q.ab) + .07, s = { r, ri, q, y, i, end: Math.min(q.d, r.len - q.d) }, k = Math.floor(q.x / 10) + ':' + Math.floor(q.z / 10); if (!H.has(k)) H.set(k, []); H.get(k).push(s); segs.push(s); }); });
  const o = buildTile(decodeTile(tileBuf(a, b)), i => G.roads[i]), items = [];
  const hit = (x, z, y0, y1) => { let best = null, bd = 1e9; const cx = Math.floor(x / 10), cz = Math.floor(z / 10); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const s of H.get((cx + u) + ':' + (cz + v)) || []) { const q = s.q, t = (x - q.x) * q.tx + (z - q.z) * q.tz; if (Math.abs(t) > 1.5) continue;
      const l = Math.abs((x - q.x) * q.nx + (z - q.z) * q.nz), m = s.r.w / 2 - .3 - l; if (m < 0 || y1 < s.y + .25 || y0 > s.y + 2.5) continue; if (l < bd) { bd = l; best = s; } }
    // not counted: a piece in the middle of the strip that two OPPOSITE carriageways share (their drawn ribbons overlap or touch there: the median barrier of a motorway)
    if (best) for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const s of H.get((cx + u) + ':' + (cz + v)) || []) { const q = s.q; if (s.r === best.r || q.tx * best.q.tx + q.tz * best.q.tz > -.7 || Math.abs(s.y - best.y) > 2.5 || Math.abs((x - q.x) * q.tx + (z - q.z) * q.tz) > 1.5) continue;
      const e2 = s.r.w / 2 - Math.abs((x - q.x) * q.nx + (z - q.z) * q.nz), e1 = best.r.w / 2 - bd; if (e2 > -.7 && Math.abs(e1 - e2) < 1.4) return null; }
    return best; };
  for (const [name, soup] of [['walks', o.walks], ['hedges', o.hedges]]) { const p = soup.position, c = soup.color;
    for (let i = 0; i < p.length; i += 9) { const x = (p[i] + p[i + 3] + p[i + 6]) / 3, z = (p[i + 2] + p[i + 5] + p[i + 8]) / 3, y0 = Math.min(p[i + 1], p[i + 4], p[i + 7]), y1 = Math.max(p[i + 1], p[i + 4], p[i + 7]), k = name === 'hedges' ? 'hedge' : cls(c, i);
      if (k === 'walk' && y1 - y0 < .04) { const s = hit(x, z, y0 + .3, y0 + .3); items.push({ k: 'walkflat', x, z, y0, y1, on: s && y0 > s.y + .05 && y0 < s.y + .5 ? s : null, tri: [p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8]] }); continue; }
      items.push({ k, x, z, y0, y1, on: hit(x, z, y0, y1), tri: [p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8]] }); } }
  { const p = o.roads.position, inRoad = (x, z) => { const cx = Math.floor(x / 10), cz = Math.floor(z / 10); for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const s of H.get((cx + u) + ':' + (cz + v)) || []) { const q = s.q; if (Math.abs((x - q.x) * q.tx + (z - q.z) * q.tz) < 1.6 && Math.abs((x - q.x) * q.nx + (z - q.z) * q.nz) < s.r.w / 2 - .02) return true; } return false; };   // asphalt outside every ribbon: the strip decked over between two parallel bridge ways (and the round caps at way ends)
    for (let i = 0; i < p.length; i += 9) { const x = (p[i] + p[i + 3] + p[i + 6]) / 3, z = (p[i + 2] + p[i + 5] + p[i + 8]) / 3; if (!inRoad(x, z) && H.size) items.push({ k: 'fill', x, z, y0: 0, y1: 0, on: null, tri: [p[i], p[i + 2], p[i + 3], p[i + 5], p[i + 6], p[i + 8]] }); } }
  for (let i = 0; i < o.trees.length; i += 6) { const x = o.trees[i], z = o.trees[i + 2], y = o.trees[i + 1]; items.push({ k: 'tree', x, z, y0: y, y1: y + 3, on: hit(x, z, y, y + 3), tri: null }); }
  return { segs, items, roads: q0.roads }; }
const toLocal = ll => { const p = lv95(ll[0], ll[1]); return [p[0] - G.origin.E, -(p[1] - G.origin.N)]; };
const cmd = process.argv[2];
if (cmd === 'survey') {
  const bad = [], tot = {}; let nstruct = 0;
  for (const [a, b] of G.tiles) { const t = tileItems(a, b); for (const it of t.items) { tot[it.k] = (tot[it.k] || 0) + 1; if (it.on) bad.push({ k: it.k, x: it.x, z: it.z, way: it.on.r.id, st: it.on.r.struct, kd: it.on.r.k, end: it.on.end }); } }
  const by = {}, cells = {}; for (const e of bad) { by[e.k] = (by[e.k] || 0) + 1; (cells[e.k] = cells[e.k] || new Set()).add(Math.round(e.x / 2.5) + ':' + Math.round(e.z / 2.5)); }
  // places: clusters of the standing classes (rail / conc / post / hedge / tree; pavements listed apart), 25 m apart
  const places = []; for (const e of bad) { if (e.k === 'walk' || e.k === 'walkflat') continue; let p = places.find(p => Math.hypot(p.x - e.x, p.z - e.z) < 25); if (!p) places.push(p = { x: e.x, z: e.z, n: 0, k: {}, ways: new Set(), st: 0 }); p.n++; p.k[e.k] = (p.k[e.k] || 0) + 1; p.ways.add(e.way); if (e.st) p.st = e.st; }
  const RL = geo.ROUTES.map(r => { geo.route(r.id); return { id: r.id, L: r.line.map(toLocal), cum: r._cum }; });
  for (const p of places) { p.routes = []; for (const R of RL) { let bd = 1e9, bdm = 0; for (let i = 1; i < R.L.length; i++) { const A = R.L[i - 1], Bq = R.L[i], dx = Bq[0] - A[0], dz = Bq[1] - A[1], l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((p.x - A[0]) * dx + (p.z - A[1]) * dz) / l2)), d = Math.hypot(A[0] + dx * t - p.x, A[1] + dz * t - p.z); if (d < bd) { bd = d; bdm = R.cum[i - 1] + (R.cum[i] - R.cum[i - 1]) * t; } } if (bd < 20) p.routes.push(R.id + ' d ' + Math.round(bdm)); } p.ways = [...p.ways]; }
  places.sort((p, q) => q.n - p.n);
  console.log('pieces built', JSON.stringify(tot)); console.log('pieces standing on a carriageway', JSON.stringify(by), '; 2.5 m cells', JSON.stringify(Object.fromEntries(Object.entries(cells).map(([k, s]) => [k, s.size]))));
  console.log(`places (rail / concrete / post / hedge / tree): ${places.length}, on a route: ${places.filter(p => p.routes.length).length}`);
  for (const p of places) console.log(`${String(p.n).padStart(5)}  ${Math.round(p.x)},${Math.round(p.z)}  ${JSON.stringify(p.k)}  ways ${p.ways.slice(0, 4).join(' ')}${p.st ? ' [structure]' : ''}  ${p.routes.join('; ') || '(off the routes)'}`);
  if (process.argv[3]) writeFileSync(process.argv[3], JSON.stringify({ tot, by, places }));
}
if (cmd === 'crop') {
  const [id, d0, out, rad0, ppm0] = process.argv.slice(3), R = +(rad0 || 45), P = +(ppm0 || 10), c = id === 'at' ? d0.split(',').map(Number) : toLocal(geo.pointAt(geo.route(id), +d0));
  const its = [], segs = []; for (let a = Math.floor((c[0] - R) / TILE); a <= Math.floor((c[0] + R) / TILE); a++) for (let b = Math.floor((c[1] - R) / TILE); b <= Math.floor((c[1] + R) / TILE); b++) { let t; try { t = tileItems(a, b); } catch { continue; }
    for (const it of t.items) if (Math.abs(it.x - c[0]) < R + 3 && Math.abs(it.z - c[1]) < R + 3) its.push({ k: it.k, x: it.x, z: it.z, on: it.on ? 1 : 0, tri: it.tri });
    if (!segs.length) for (const r of t.roads) { if (!r.drive) continue; const L = [], Rr = []; let any = false; for (const q of r.s) { if (Math.abs(q.x - c[0]) < R + 20 && Math.abs(q.z - c[1]) < R + 20) any = true; L.push([q.x - q.nx * r.w / 2, q.z - q.nz * r.w / 2]); Rr.push([q.x + q.nx * r.w / 2, q.z + q.nz * r.w / 2]); } if (any) segs.push({ st: r.struct, L, R: Rr, id: r.id, w: r.w, mid: [r.s[r.s.length >> 1].x, r.s[r.s.length >> 1].z] }); } }
  const RES = .1, Z = 28, TS = 256 * RES, E0 = 2420000, N0 = 1350000, x0 = G.origin.E + c[0] - R, x1 = G.origin.E + c[0] + R, n1 = G.origin.N - c[1] + R, n0 = G.origin.N - c[1] - R, tiles = [];
  for (let cc = Math.floor((x0 - E0) / TS); cc <= Math.floor((x1 - E0) / TS); cc++) for (let w = Math.floor((N0 - n1) / TS); w <= Math.floor((N0 - n0) / TS); w++) tiles.push([`${Z}/${cc}/${w}`, E0 + cc * TS, N0 - w * TS]);
  const { chromium } = await import(process.env.PW || 'playwright'), D = { P, x0, n1, OE: G.origin.E, ON: G.origin.N, w: Math.round(2 * R * P), TS, tiles, its, segs, title: `${id} ${d0} · north up · ${P} px/m · ${process.env.BUILD ? 'build: ' + process.env.BUILD.split('/').pop() : 'current build.js'} · counted pieces: ${its.filter(i => i.on).length}` };
  const br = await chromium.launch(), pg = await br.newPage({ viewport: { width: D.w, height: D.w } }); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
  const ok = await pg.evaluate(async D => { const cv = document.getElementById('c'), P = D.P; cv.width = cv.height = D.w; const c = cv.getContext('2d'), X = x => (D.OE + x - D.x0) * P, Y = z => (D.n1 - (D.ON - z)) * P; let ok = 0;
    await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.drawImage(im, (t[1] - D.x0) * P, (D.n1 - t[2]) * P, D.TS * P, D.TS * P); ok++; r(); }; im.onerror = r; im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; })));
    const txt = (s, x, y, col = '#fff', px = 12) => { c.font = `bold ${px}px sans-serif`; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
    for (const s of D.segs) { for (const L of [s.L, s.R]) { c.beginPath(); L.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = s.st === 1 ? '#0ff' : s.st === 2 ? '#48f' : '#fff'; c.lineWidth = 1; c.stroke(); } txt(s.id + ' w' + s.w.toFixed(1), X(s.mid[0]), Y(s.mid[1]), '#9cf', 10); }
    const COL = { rail: '#f00', conc: '#ff0', post: '#f80', hedge: '#0c0', walk: 'rgba(200,200,200,.6)', walkflat: 'rgba(200,200,200,.35)', tree: '#0a0' };
    for (const it of D.its) if (it.k === 'fill') { c.beginPath(); c.moveTo(X(it.tri[0]), Y(it.tri[1])); c.lineTo(X(it.tri[2]), Y(it.tri[3])); c.lineTo(X(it.tri[4]), Y(it.tri[5])); c.closePath(); c.fillStyle = 'rgba(40,110,255,.55)'; c.fill(); }
    for (const it of D.its) { if (it.k === 'fill') continue; if (it.tri) { c.beginPath(); c.moveTo(X(it.tri[0]), Y(it.tri[1])); c.lineTo(X(it.tri[2]), Y(it.tri[3])); c.lineTo(X(it.tri[4]), Y(it.tri[5])); c.closePath(); c.strokeStyle = COL[it.k]; c.lineWidth = it.k === 'rail' || it.k === 'conc' || it.k === 'post' ? 2 : 1; c.stroke(); } else { c.beginPath(); c.arc(X(it.x), Y(it.z), 6, 0, 7); c.strokeStyle = COL.tree; c.stroke(); } }
    for (const it of D.its) if (it.on) { c.beginPath(); c.arc(X(it.x), Y(it.z), 5, 0, 7); c.strokeStyle = '#f0f'; c.lineWidth = 1; c.stroke(); }
    txt(D.title, 6, 16, '#ff0', 13); return ok === D.tiles.length; }, D);
  await pg.screenshot({ path: out }); await br.close(); console.log(out, ok ? 'ok' : 'SOME TILES MISSING', 'counted', its.filter(i => i.on).length);
}
