// The Centre TCS as surveyed on the aerial photo (data/tcs-centre.json) -> what the simulator needs:
//   - tcsOsm(): OpenStreetMap-shaped elements + tag overrides that tools/next-bake-tiles.mjs merges into its OSM input, so the next version's world
//     gets the place through the mechanisms it already has: paved areas (a highway=pedestrian area=yes "plaza": the aerial photo is painted on it, plus
//     landuse=industrial under it so no verge grass grows there), the bay rows (amenity=parking: scenery cars), missing buildings, the real class /
//     width / 30 km/h of the internal road.
//   - 3d/tcs-centre.json (written by running this file): the start bay, its neighbours, the bridge deck and the 30 zone in lon/lat for 3d/tcs-start.js.
//   node tools/tcs-centre.mjs [overlay.json]     writes 3d/tcs-centre.json; the optional overlay (LV95, for tools/tcs-crop.mjs) shows every surveyed shape
import { readFileSync, writeFileSync } from 'node:fs';
import { ROOT, lonlat, lv95 } from './next-bake-src.mjs';
import { ROUTES, route, pointAt, dist } from './geo.mjs';
const D = JSON.parse(readFileSync(ROOT + 'data/tcs-centre.json', 'utf8')), B = D.base, EN = p => [p[0] + B[0], p[1] + B[1]], LL = p => lonlat(...EN(p)), r6 = v => Math.round(v * 1e6) / 1e6, r2 = v => Math.round(v * 100) / 100;
// a bay row: the kerb at the back of the bays runs K0 -> K1, the bays lie on its LEFT (west for a row that runs north); u = unit along, l = unit to the left
export function rowOf(id) { const R = D.bayRows.find(r => r.id === id), [a, b] = R.kerb, len = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], l = [-u[1], u[0]];
  const at = (s, o) => [a[0] + u[0] * s + l[0] * o, a[1] + u[1] * s + l[1] * o];   // s metres along the kerb, o metres out of the kerb towards the road
  const bay = i => { const s0 = R.first + i * R.w; return { i, poly: [at(s0, 0), at(s0 + R.w, 0), at(s0 + R.w, R.depth), at(s0, R.depth)], c: at(s0 + R.w / 2, R.depth / 2), mouth: at(s0 + R.w / 2, R.depth) }; };
  return { ...R, len, u, l, at, bay, hdgIn: (Math.atan2(-l[0], -l[1]) * 180 / Math.PI + 360) % 360, hdgAlong: (Math.atan2(u[0], u[1]) * 180 / Math.PI + 360) % 360 }; }   // hdgIn: compass heading of a car that stands nose to the kerb
// the bays that take scenery cars: every run of bays not reserved for the start (the start bay, its neighbours and one more each side stay empty of scenery)
function sceneryRuns(R) { const S = D.start, keep = new Set(); if (S.row === R.id) for (let i = Math.min(S.bay, ...S.neighbours) - 1; i <= Math.max(S.bay, ...S.neighbours) + 1; i++) keep.add(i);
  const runs = []; let cur = null; for (let i = 0; i < R.n; i++) { if (keep.has(i)) { cur = null; continue; } if (!cur) runs.push(cur = [i, i]); else cur[1] = i; } return runs.filter(r => r[1] - r[0] >= 1); }
export function shapes() { const rows = D.bayRows.map(r => rowOf(r.id)), parks = [];
  // assets.js stands its cars 2.75 m inside the longest edge, every 2.6 m from 1.6 m: the strip starts 0.3 m before the first bay so they stand in the bays
  for (const R of rows) for (const [i0, i1] of sceneryRuns(R)) { const s0 = R.first + i0 * R.w - .3, s1 = R.first + (i1 + 1) * R.w + .2; parks.push({ id: R.id + ':' + i0 + '-' + i1, p: [R.at(s0, -.2), R.at(s1, -.2), R.at(s1, R.depth + .2), R.at(s0, R.depth + .2)] }); }
  return { rows, parks }; }
// OSM-shaped elements for the bake. Ids from 9e12 up: they sort after every real element, so the indices of the existing roads do not change.
export function tcsOsm() { const { parks } = shapes(), E = []; let id = 9e12, nid = 9.1e12; const geom = P => { const g = P.map(p => { const q = LL(p); return { lon: q[0], lat: q[1] }; }); g.push({ ...g[0] }); return g; };
  for (const a of D.paved) { const g = geom(a.p); E.push({ type: 'way', id: id++, tags: { highway: 'pedestrian', area: 'yes', 'tcs:id': a.id }, geometry: g, nodes: g.map(() => nid++) }, { type: 'way', id: id++, tags: { landuse: 'industrial' }, geometry: g }); }
  for (const a of parks) E.push({ type: 'way', id: id++, tags: { amenity: 'parking', access: 'private' }, geometry: geom(a.p) });
  for (const b of D.buildings) E.push({ type: 'way', id: id++, tags: { building: b.kind, height: String(b.height) }, geometry: geom(b.p) });
  // OSM tree nodes inside a paved area marked noTrees are not there on the photo (lamp masts on the training area were mapped as trees)
  const inP = (P, x, y) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; }, NT = D.paved.filter(a => a.noTrees).map(a => a.p);
  return { add: E, drop: new Set(D.dropOsm.map(x => x.id)), set: new Map(D.roads.map(r => [r.osm, r.set])), noTree: (lon, lat) => { const q = lv95(lon, lat), x = q[0] - B[0], y = q[1] - B[1]; return NT.some(P => inP(P, x, y)); } }; }

if (process.argv[1] && process.argv[1].endsWith('tcs-centre.mjs')) {
  const { rows, parks } = shapes(), S = D.start, R = rows.find(r => r.id === S.row), sb = R.bay(S.bay), ll = p => LL(p).map(r6);
  // where the internal road joins the route line: all routes share their first ~95 m; d (app metres) of the nearest route point to the west end of the bend
  const r0 = route(ROUTES[0].id), near = p => { let b = 0, bd = 1e9; for (let d = 0; d <= 130; d += .25) { const dd = dist(pointAt(r0, d), LL(p)); if (dd < bd) { bd = dd; b = d; } } return [b, bd]; };
  const stop = (r0.steps || []).find(s => s.stop), same = ROUTES.every(r => JSON.stringify(r.line.slice(0, 8)) === JSON.stringify(r0.line.slice(0, 8)) && (r.steps.find(s => s.stop) || {}).d === stop.d);
  // the way out: the right-hand lane (1.5 m right of the painted centre line, in the direction of travel) from abreast of the start bay to the route line
  const CL = D.centre.p, way = CL.map((p, i) => { const a = CL[Math.max(0, i - 1)], b = CL[Math.min(CL.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [p[0] + (b[1] - a[1]) / l * 1.5, p[1] - (b[0] - a[0]) / l * 1.5]; }).filter(p => p[1] < sb.mouth[1] - 4);
  const out = { _note: 'made by tools/tcs-centre.mjs from data/tcs-centre.json (the Centre TCS surveyed on the swisstopo aerial photo): do not edit. start = the car at the start of a route (centre of the car, compass heading), cars = parked neighbours, bridge = deck the car must be carried over off the route, limit / limitEnd = km/h on the grounds for route metres below limitEnd.',
    start: { lon: ll(sb.c)[0], lat: ll(sb.c)[1], hdg: r2(S.noseIn ? R.hdgIn : (R.hdgIn + 180) % 360), row: S.row, bay: S.bay, mouth: ll(sb.mouth), exitHdg: r2((R.hdgAlong + 180) % 360) },
    cars: S.neighbours.map(i => { const b = R.bay(i); return { lon: ll(b.c)[0], lat: ll(b.c)[1], hdg: r2(R.hdgIn), bay: i }; }),
    bridge: { a: ll(D.bridge.axis[0]), b: ll(D.bridge.axis[1]), h: D.bridge.h, halfWidth: D.bridge.halfWidth },
    routeStart: r0.line[0], limit: D.limit, limitEnd: Math.round(stop.d - 3), stopD: stop.d, sameStart: same,
    // the way out, for the hint line and the tests: bay mouth -> 30 road centre line (southbound lane is its west half) -> bridge -> bend -> the route line
    way: way.map(ll) };
  writeFileSync(ROOT + '3d/tcs-centre.json', JSON.stringify(out)); console.log('3d/tcs-centre.json', JSON.stringify(out.start), 'routes share the start:', same, 'STOP d', stop.d);
  if (process.argv[2]) { const O = [];
    for (const a of D.paved) O.push({ pts: a.p.map(EN), close: 1, col: '#fff', w: 2, dash: [8, 4], label: 'paved ' + a.id });
    for (const a of parks) O.push({ pts: a.p.map(EN), close: 1, col: '#ff0', w: 1.5 });
    for (const b of D.buildings) O.push({ pts: b.p.map(EN), close: 1, col: '#f80', w: 2, label: b.id });
    for (const R2 of rows) for (let i = 0; i < R2.n; i++) O.push({ pts: R2.bay(i).poly.map(EN), close: 1, col: R2.id === S.row && i === S.bay ? '#0f0' : R2.id === S.row && S.neighbours.includes(i) ? '#f33' : '#6cf', w: R2.id === S.row && i === S.bay ? 3 : 1, label: i % 4 === 0 ? String(i) : '' });
    O.push({ pts: D.bridge.axis.map(EN), col: '#f33', w: 3, label: 'bridge' }); O.push({ pts: CL.map(EN), col: '#fff', w: 1 }); O.push({ pts: way.map(EN), col: '#0f0', w: 2, dash: [6, 4], dots: 1, label: 'way out' });
    writeFileSync(process.argv[2], JSON.stringify(O)); console.log(process.argv[2], O.length, 'shapes'); }
}
