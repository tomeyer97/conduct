// Builds 3d/roundabouts.json for 3d/rbtraffic.js: every OSM roundabout ring (and mini-roundabout node) that one of the
// practice routes drives over, with the roads ("arms") that lead into and out of it. One Overpass query, cached raw in
// data/osm-roundabouts.json; nothing is fetched at runtime.
//   node tools/fetch-roundabouts.mjs            (uses the cached raw answer if there is one)
//   node tools/fetch-roundabouts.mjs --fetch    (asks Overpass again)
// Output: { rings: [{ id, mini, name, c:[lon,lat], r (m), pts:[[lon,lat]...] closed + counter-clockwise (the driving
//   direction in Switzerland), arms:[{ i (index into pts where the arm meets the ring), in, out (traffic may drive
//   towards / away from the ring on it), tw (index into the arm's pts from where the road is two-way = drive 1.5 m
//   right of its line; -1 = one-way all along), name,
//   pts:[[lon,lat]...] from the ring outwards, <= ARM_LEN m }] }] }
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROUTES, dist, bearing } from './geo.mjs';

const RAW = new URL('../data/osm-roundabouts.json', import.meta.url), OUT = new URL('../3d/roundabouts.json', import.meta.url);
const BBOX = '46.524,6.415,46.725,6.635', ARM_LEN = 150, MINI_R = 4;
const HW = '^(motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street|service)$';
const Q = `[out:json][timeout:90];
way["junction"~"roundabout|circular"](${BBOX})->.r;
node["highway"="mini_roundabout"](${BBOX})->.m;
(way(around.r:170)["highway"~"${HW}"];way(around.m:170)["highway"~"${HW}"];)->.a;
.r out geom;.m out;.a out geom;`;

let raw;
if (existsSync(RAW) && !process.argv.includes('--fetch')) raw = JSON.parse(readFileSync(RAW, 'utf8'));
else {
  let res; for (const host of ['https://overpass-api.de', 'https://overpass.osm.ch', 'https://overpass-api.de', 'https://overpass.osm.ch']) {
    try { res = await fetch(host + '/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'route-practice-tool', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(Q) }); } catch (e) { res = null; }
    if (res && res.ok) break; console.error(host, res ? res.status : 'unreachable'); await new Promise(r => setTimeout(r, 5000)); }
  if (!res || !res.ok) throw new Error('Overpass not reachable');
  raw = await res.json();
  // MERGE: what is already cached stays as it is (the rings of the first routes must not move), only new ids are added
  if (existsSync(RAW)) { const old = JSON.parse(readFileSync(RAW, 'utf8')), ids = new Set(old.elements.map(e => e.type + e.id));
    old.elements.push(...raw.elements.filter(e => !ids.has(e.type + e.id))); raw = old; }
  writeFileSync(RAW, JSON.stringify(raw));
  console.log('fetched', raw.elements.length, 'elements');
}

const KX = 111320 * Math.cos(46.61 * Math.PI / 180), KY = 110540;
const planar = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
const r6 = p => [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6];
const ways = new Map(), minis = [];
for (const e of raw.elements) {
  if (e.type === 'node') minis.push(e);
  else if (e.type === 'way' && e.geometry && e.nodes && !ways.has(e.id)) ways.set(e.id, { id: e.id, tags: e.tags || {}, nodes: e.nodes, pts: e.geometry.map(g => [g.lon, g.lat]) });
}
const isRing = w => /roundabout|circular/.test(w.tags.junction || '');
const roads = [...ways.values()].filter(w => !isRing(w) && new RegExp(HW).test(w.tags.highway || '') && !(w.tags.highway === 'service' && /parking_aisle|driveway|drive-through|emergency_access/.test(w.tags.service || '')) && !/^(no|private)$/.test(w.tags.access || ''));
const byNode = new Map();   // node id -> [{ w, k }]
for (const w of roads) w.nodes.forEach((n, k) => { if (!byNode.has(n)) byNode.set(n, []); byNode.get(n).push({ w, k }); });
const oneway = w => w.tags.oneway === 'yes' || w.tags.oneway === '1' ? 1 : w.tags.oneway === '-1' ? -1 : /motorway/.test(w.tags.highway) ? 1 : 0;

// rings: a roundabout can be split into several ways; join them into closed loops
const ringWays = [...ways.values()].filter(isRing), used = new Set(), loops = [];
for (const w0 of ringWays) { if (used.has(w0.id)) continue; used.add(w0.id);
  let nodes = [...w0.nodes], pts = [...w0.pts], names = [w0.tags.name];
  for (let guard = 0; guard < 20 && nodes[0] !== nodes[nodes.length - 1]; guard++) {
    const nx = ringWays.find(w => !used.has(w.id) && w.nodes[0] === nodes[nodes.length - 1]); if (!nx) break;
    used.add(nx.id); nodes = nodes.concat(nx.nodes.slice(1)); pts = pts.concat(nx.pts.slice(1)); names.push(nx.tags.name); }
  if (nodes[0] !== nodes[nodes.length - 1]) { console.warn('open ring skipped', w0.id); continue; }
  loops.push({ id: w0.id, nodes, pts, name: names.find(Boolean) || '' }); }

// follow a road away from a node: direction dir (+1 = along the way's node order), chaining into the straightest next way
function walk(w, k, dir, maxLen, ringNodes) {
  const pts = [w.pts[k]]; let len = 0, tw = oneway(w) === 0 ? 0 : -1, seen = new Set([w.id]);
  for (let hop = 0; hop < 8; hop++) {
    let j = k + dir; for (; j >= 0 && j < w.pts.length; j += dir) { if (ringNodes.has(w.nodes[j])) return { pts, len, tw, loop: true }; len += planar(pts[pts.length - 1], w.pts[j]); pts.push(w.pts[j]); if (len >= maxLen) return { pts, len, tw }; }
    const endK = dir > 0 ? w.pts.length - 1 : 0, endN = w.nodes[endK], hd = bearing(pts[Math.max(0, pts.length - 2)], pts[pts.length - 1]);
    let best = null;
    for (const c of byNode.get(endN) || []) { if (seen.has(c.w.id)) continue; const d2 = c.k === 0 ? 1 : c.k === c.w.pts.length - 1 ? -1 : 0; if (!d2) continue;
      const turn = Math.abs(((bearing(c.w.pts[c.k], c.w.pts[c.k + d2]) - hd) % 360 + 540) % 360 - 180); if (turn < 50 && (!best || turn < best.turn)) best = { ...c, d2, turn }; }
    if (!best) break; seen.add(best.w.id); w = best.w; k = best.k; dir = best.d2; if (tw < 0 && oneway(w) === 0) tw = pts.length - 1;
  }
  return { pts, len, tw };
}
function armsAt(nodeId, ringNodes) {   // roads leaving this ring node
  const out = [];
  for (const { w, k } of byNode.get(nodeId) || []) for (const dir of [1, -1]) {
    if ((dir > 0 && k === w.pts.length - 1) || (dir < 0 && k === 0)) continue;
    if (ringNodes.has(w.nodes[k + dir])) continue;   // a chord between two ring nodes
    const ow = oneway(w), a = walk(w, k, dir, ARM_LEN, ringNodes); if (a.len < 12 || a.loop && a.len < 25) continue;
    // moving outwards = dir; oneway(w) * dir > 0 => outbound only, < 0 => inbound only
    out.push({ in: ow * dir <= 0, out: ow * dir >= 0, tw: a.tw, name: w.tags.name || w.tags.ref || '', pts: a.pts.map(r6), len: Math.round(a.len) });
  }
  return out;
}
const area = pts => { let s = 0; for (let i = 1; i < pts.length; i++) s += (pts[i - 1][0] * KX) * (pts[i][1] * KY) - (pts[i][0] * KX) * (pts[i - 1][1] * KY); return s / 2; };

const rings = [];
for (const L of loops) {
  let pts = L.pts, nodes = L.nodes; if (area(pts) < 0) { pts = [...pts].reverse(); nodes = [...nodes].reverse(); console.warn('ring', L.id, 'was clockwise: reversed'); }
  const c = [0, 0]; for (let i = 1; i < pts.length; i++) { c[0] += pts[i][0]; c[1] += pts[i][1]; } c[0] /= pts.length - 1; c[1] /= pts.length - 1;
  const r = pts.reduce((s, p) => s + planar(p, c), 0) / pts.length, set = new Set(nodes), arms = [];
  for (let i = 0; i < nodes.length - 1; i++) for (const a of armsAt(nodes[i], set)) arms.push({ i, ...a });
  rings.push({ id: L.id, mini: false, name: L.name, c: r6(c), r: Math.round(r * 10) / 10, pts: pts.map(r6), arms });
}
for (const m of minis) {   // mini-roundabout: a small synthetic circle around the node, arms attached where they point
  const c = [m.lon, m.lat], N = 16, pts = [];
  for (let k = 0; k <= N; k++) { const a = 2 * Math.PI * k / N; pts.push(r6([c[0] + Math.cos(a) * MINI_R / KX, c[1] + Math.sin(a) * MINI_R / KY])); }   // east -> north -> west: counter-clockwise
  const arms = [];
  for (const a of armsAt(m.id, new Set([m.id]))) { if (a.pts.length < 2) continue; const q = a.pts.find(p => planar(p, c) > 6) || a.pts[a.pts.length - 1];
    const ang = Math.atan2((q[1] - c[1]) * KY, (q[0] - c[0]) * KX), i = ((Math.round(ang / (2 * Math.PI) * N) % N) + N) % N;
    arms.push({ i, ...a }); }
  rings.push({ id: m.id, mini: true, name: '', c: r6(c), r: MINI_R, pts, arms });
}

// keep only what a route drives over
const keep = rings.filter(g => ROUTES.some(r => r.line.some(p => Math.abs(p[0] - g.c[0]) < 0.001 && Math.abs(p[1] - g.c[1]) < 0.001 && planar(p, g.c) < g.r + 6)));
writeFileSync(OUT, JSON.stringify({ _note: 'OSM roundabouts on the practice routes (tools/fetch-roundabouts.mjs). pts: closed, counter-clockwise. © OpenStreetMap contributors (ODbL).', rings: keep }));
console.log(`${rings.length} rings in the area (${rings.filter(g => g.mini).length} mini) -> ${keep.length} on the routes (${keep.filter(g => g.mini).length} mini)`);
for (const g of keep) console.log(String(g.id).padEnd(12), g.mini ? 'mini' : 'ring', 'r=' + String(g.r).padEnd(5), g.c.join(','), (g.name || '').padEnd(24), 'arms:', g.arms.map(a => `${a.i}${a.in ? 'i' : ''}${a.out ? 'o' : ''}${a.len}`).join(' '));
