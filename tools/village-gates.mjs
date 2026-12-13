// Village "gates" for the village drill (3d/village-drill.js, villages.html): for every village of the instructor's list, every
// public through-road where you enter / leave the built-up area.  ->  3d/villages.json
//   input : data/osm-villages.json  (compact OSM extract: place nodes, city-limit signs (traffic_sign=city_limit), landuse=residential, drivable roads;
//           Overpass bbox 46.524,6.415,46.725,6.635, see tools/fetch-osm-base.mjs for the area)
//   gate  : where a through-road (primary..unclassified; not the motorway, not residential streets) crosses the edge of the built-up area
//           (a circle around the centre sized from the residential land use), moved to the village's city-limit sign when OSM has one on that road.
//   node tools/village-gates.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES, dist, bearing } from './geo.mjs';
const D = JSON.parse(readFileSync(new URL('../data/osm-villages.json', import.meta.url), 'utf8'));
const LIST = [['Crissier'], ['Bussigny'], ['Villars-Sainte-Croix'], ['Vufflens-la-Ville'], ['Mex', 'Mex VD'], ['Penthalaz'], ['Cossonay', 'Cossonay-Ville'], ['Penthaz'], ['Gollion'], ['Daillens'], ['Eclépens'], ['La Sarraz'],
  ['Dizy'], ['Lussery-Villars'], ['Bournens'], ['Bettens'], ['Chavornay'], ['Orny'], ['Penthéréaz'], ['Goumoens-la-Ville']];
const slugOf = n => n.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
const clean = n => n.replace(/ VD$/, '').replace(/ \(.*\)$/, '').replace(/^Cossonay-Ville$/, 'Cossonay');
const THROUGH = { primary: 5, primary_link: 5, secondary: 4, secondary_link: 4, tertiary: 3, tertiary_link: 3, unclassified: 2 };
const roads = D.roads.filter(w => THROUGH[w.hw] || w.hw === 'residential' || w.hw === 'living_street');
const key = p => p[0].toFixed(6) + ',' + p[1].toFixed(6), ends = new Map();
for (const w of roads) w.pts.forEach((p, k) => { const q = key(p); if (!ends.has(q)) ends.set(q, []); ends.get(q).push({ w, k }); });
const adiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const COMP = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'], compass = b => COMP[Math.round(b / 45) % 8];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
// follow a road from point index k of way w in direction dir for maxLen metres, chaining into the straightest continuation
function follow(w, k, dir, maxLen, first) {
  const pts = first ? [first] : [w.pts[k]]; let len = 0; const seen = new Set([w.id]); let names = w.name || w.ref;
  for (let hop = 0; hop < 30; hop++) {
    for (let j = k + dir; j >= 0 && j < w.pts.length; j += dir) { const s = dist(pts[pts.length - 1], w.pts[j]); if (len + s >= maxLen) { pts.push(lerp(pts[pts.length - 1], w.pts[j], (maxLen - len) / s)); return { pts, len: maxLen, name: names }; } len += s; pts.push(w.pts[j]); k = j; }
    const here = w.pts[k], h = pts.length > 1 ? bearing(pts[pts.length - 2], here) : 0; let best = null, bd = 70;
    for (const { w: w2, k: k2 } of ends.get(key(here)) || []) { if (seen.has(w2.id)) continue;
      for (const d2 of [1, -1]) { const j = k2 + d2; if (j < 0 || j >= w2.pts.length) continue; if (w2.ow && w2.ow !== d2 && !w2.rb && dir !== 0 && false) continue;
        const a = adiff(h, bearing(here, w2.pts[j])) + (THROUGH[w2.hw] ? 0 : 25) + (w2.rb ? 10 : 0); if (a < bd) { bd = a; best = { w: w2, k: k2, dir: d2 }; } } }
    if (!best) break; w = best.w; k = best.k; dir = best.dir; seen.add(w.id); if (!names) names = w.name || w.ref; }
  return { pts, len, name: names };
}
const out = { generated: new Date().toISOString(), source: D.source, villages: [] };
for (const [name, osm] of LIST) {
  const pl = D.places.find(p => p.name === (osm || name)), c = pl.p, town = pl.place === 'town';
  // size of the built-up area: residential land use around the centre
  const ds = []; for (const poly of D.built) { const m = Math.min(...poly.map(p => dist(p, c))); if (m < 350) for (const p of poly) { const d = dist(p, c); if (d < 900) ds.push(d); } }
  ds.sort((a, b) => a - b); let R = Math.round(Math.max(280, Math.min(town ? 650 : 600, ds.length ? ds[Math.floor(ds.length * 0.85)] + 40 : 350)));
  for (let k = 0; k < 4 && roads.some(w => w.rb && w.pts.some(p => Math.abs(dist(p, c) - R) < 45)); k++) R += 70;   // never put the edge on a roundabout
  const mySigns = D.signs.filter(s => dist(s.p, c) < 1300 && (s.name ? slugOf(s.name).startsWith(slugOf(name).slice(0, 6)) : dist(s.p, c) < 800));
  const cand = [];
  for (const w of roads) { if (!THROUGH[w.hw] || w.rb || (town && THROUGH[w.hw] < 3)) continue;
    for (let i = 1; i < w.pts.length; i++) { const a = w.pts[i - 1], b = w.pts[i], da = dist(a, c), db = dist(b, c); if ((da < R) === (db < R)) continue;
      const dir = da < R ? 1 : -1, t = (R - da) / (db - da), x = lerp(a, b, t), f = follow(w, dir === 1 ? i - 1 : i, dir, 450, x);
      const end = f.pts[f.pts.length - 1]; if (f.len < 120 || dist(end, c) < R + Math.min(200, f.len * 0.5)) continue;   // a dead end, or the road only grazes the edge
      const inw = follow(w, dir === 1 ? i : i - 1, -dir, 350, x);
      cand.push({ p: x, w, dir, f, inw, rank: THROUGH[w.hw] }); } }
  // one gate per road: merge crossings that are close together (dual carriageways, ways split at the edge)
  cand.sort((a, b) => b.rank - a.rank); const gates = [];
  for (const g of cand) { const hOut = bearing(g.p, g.f.pts[Math.min(g.f.pts.length - 1, 3)]);
    const dup = gates.find(o => dist(o.p, g.p) < 140 || (adiff(bearing(c, o.p), bearing(c, g.p)) < 14 && dist(o.f.pts[o.f.pts.length - 1], g.f.pts[g.f.pts.length - 1]) < 160));
    if (dup) { if (g.w.ow) dup.oneway = true; continue; } g.hOut = hOut; gates.push(g); }
  if (gates.length > 8) gates.length = 8;
  const res = [];
  for (const g of gates) {
    // the village's city-limit sign on this road (within 25 m of the road, up to 450 m outside / 350 m inside the edge)
    let sign = null; const path = [...g.inw.pts.slice().reverse(), ...g.f.pts.slice(1)], i0 = g.inw.pts.length - 1;
    for (const s of mySigns) for (let i = 0; i < path.length; i++) if (dist(path[i], s.p) < 28 && (!sign || Math.abs(i - i0) < Math.abs(sign.i - i0))) sign = { i, p: path[i] };
    let p = g.p, outPts = g.f.pts;
    if (sign) { p = sign.p; const rest = path.slice(sign.i); let len = 0; outPts = [rest[0]]; for (let i = 1; i < rest.length && len < 450; i++) { len += dist(rest[i - 1], rest[i]); outPts.push(rest[i]); } if (outPts.length < 2) { p = g.p; outPts = g.f.pts; sign = null; } }
    const hOut = bearing(p, outPts[Math.min(outPts.length - 1, 4)]), far = outPts[outPts.length - 1];
    // where the road leads: the nearest other village / town roughly ahead
    let to = null, bs = 1e9; const hFar = bearing(c, far);
    for (const o of D.places) { if (o === pl || o.place === 'hamlet' || o.place === 'suburb' || clean(o.name) === name) continue; const d = dist(far, o.p); if (d > 7000) continue;
      const a = Math.min(adiff(hOut, bearing(far, o.p)), adiff(hFar, bearing(c, o.p)) + 10); if (a > 55) continue; const score = d * (1 + a / 40); if (score < bs) { bs = score; to = clean(o.name); } }
    let len = 0; for (let i = 1; i < outPts.length; i++) len += dist(outPts[i - 1], outPts[i]);
    res.push({ p: p.map(x => +x.toFixed(6)), road: g.f.name || g.w.name || g.w.ref || '', hw: g.w.hw, compass: compass(bearing(c, p)), towards: to || '', hOut: Math.round(hOut), sign: !!sign,
      dist: Math.round(dist(c, p)), outLen: Math.round(len), out: outPts.map(q => q.map(x => +x.toFixed(6))), ...(g.w.ow && !g.oneway ? { oneway: (g.w.ow === g.dir ? 'out' : 'in') } : {}) });
  }
  res.sort((a, b) => bearing(c, a.p) - bearing(c, b.p)); res.forEach((g, i) => { g.i = i; });
  // the through-the-centre waypoint: the nearest through-road point to the place node (else any street)
  let via = null, vd = 1e9; for (const w of roads) for (const p of w.pts) { const d = dist(p, c) * (THROUGH[w.hw] ? 1 : 2.5); if (d < vd) { vd = d; via = p; } }
  const onRoutes = ROUTES.filter(r => !r.scn && r.line.some(p => dist(p, c) < 200)).map(r => r.id);
  out.villages.push({ name, slug: slugOf(name), c, r: R, via, routes: onRoutes, gates: res });
  console.log(name.padEnd(22), 'R', String(R).padStart(3), 'signs', mySigns.length, '| ' + res.map(g => `${g.i}:${g.compass}${g.sign ? '*' : ''} ${g.road || '?'}→${g.towards || '?'}${g.oneway ? ' [' + g.oneway + ']' : ''}`).join(' | '));
}
writeFileSync(new URL('../3d/villages.json', import.meta.url), JSON.stringify(out));
console.log('wrote 3d/villages.json', out.villages.length, 'villages,', out.villages.reduce((s, v) => s + v.gates.length, 0), 'gates (* = at the OSM city-limit sign)');
