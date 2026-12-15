// Bakes the tiled world for the Three.js renderer (3d/next/): every 500 m tile within 250 m of any of the 7 exam routes.
//   3d/next/tiles/<a>_<b>.bin   one file per tile: buildings, land use, trees, hedges, the indices of the roads near it, and its
//                                heights (swissALTI3D 2 m resampled to 5 m, with a 45 m margin shared with the neighbours)
//   3d/next/graph.json           the area-wide part: tile index, every road way (connected graph, tags), traffic nodes, POIs,
//                                car parks, restrictions, town names, the coarse terrain (100 m "mid" grid, 400 m "far" grid),
//                                bridge / tunnel deck heights, the demo route
//   3d/next/routes-h.json        road-surface height under every vertex of every route (the old drive core is given these)
//   3d/next/land-far.bin         8 m land-use raster of the whole area (what the ground looks like where no tile is loaded)
// Real data only: OpenStreetMap + swisstopo. Local metres: x = east, z = -north (LV95 minus the origin), y = height above sea.
// Usage: node tools/next-bake-tiles.mjs        (downloads are cached in tools/.cache/; a re-bake is offline and takes ~1 min)
import { writeFileSync, readFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ROOT, loadRoutes, lv95, lonlat, loadAlti, loadFar, loadOsm } from './next-bake-src.mjs';
import { TILE, HSTEP, HMARGIN, HN, prepRoad, decodeTile, buildTile, tri, roadY } from '../3d/next/build.js';
import { loadTlm, alignRoads } from './next-road-align.mjs';

const OX = 2528837, ON = 1163111;   // the world origin (LV95). Never change it: everything already built is in these local metres
const CORR = 250, MID = 100, DEMO = 'L-TOWN', OUT = ROOT + '3d/next/';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t, sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const r2 = v => Math.round(v * 100) / 100, loc = (lon, lat) => { const p = lv95(lon, lat); return [r2(p[0] - OX), r2(-(p[1] - ON))]; };
const ROUTES = loadRoutes(), T0 = Date.now(), log = (...a) => console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6) + 's', ...a);

// ---- which tiles ---------------------------------------------------------------------------------------------------------
const RL = ROUTES.map(r => r.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - OX, -(p[1] - ON)]; })), tset = new Set();
for (const L of RL) for (let i = 1; i < L.length; i++) { const a = L[i - 1], b = L[i], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20) || 1;
  for (let k = 0; k <= n; k++) { const px = a[0] + (b[0] - a[0]) * k / n, pz = a[1] + (b[1] - a[1]) * k / n;
    for (let ta = Math.floor((px - CORR) / TILE); ta <= Math.floor((px + CORR) / TILE); ta++) for (let tb = Math.floor((pz - CORR) / TILE); tb <= Math.floor((pz + CORR) / TILE); tb++) { const cx = clamp(px, ta * TILE, ta * TILE + TILE), cz = clamp(pz, tb * TILE, tb * TILE + TILE); if (Math.hypot(cx - px, cz - pz) <= CORR) tset.add(ta + ',' + tb); } } }
// the village drill (3d/villages.json) drives every entry -> exit of each listed village on routes built at run time: bake the whole village
// (its radius + the 450 m approach legs + a margin) so those drives have a world too
try { const VJ = JSON.parse(readFileSync(ROOT + '3d/villages.json', 'utf8')); let nv = 0;
  const disc = (px, pz, R) => { for (let ta = Math.floor((px - R) / TILE); ta <= Math.floor((px + R) / TILE); ta++) for (let tb = Math.floor((pz - R) / TILE); tb <= Math.floor((pz + R) / TILE); tb++) { const cx = clamp(px, ta * TILE, ta * TILE + TILE), cz = clamp(pz, tb * TILE, tb * TILE + TILE); if (Math.hypot(cx - px, cz - pz) <= R) tset.add(ta + ',' + tb); } };
  for (const v of VJ.villages || []) { const c = loc(v.c[0], v.c[1]); disc(c[0], c[1], (v.r || 500) + 350); nv++; for (const g of v.gates || []) for (const q of g.out || [g.p]) { const p = loc(q[0], q[1]); disc(p[0], p[1], CORR); } }
  console.log('villages for the drill:', nv); } catch (e) { console.log('no 3d/villages.json (village drill areas not baked):', e.message); }
const tiles = [...tset].map(k => k.split(',').map(Number)).sort((p, q) => p[1] - q[1] || p[0] - q[0]), has = (a, b) => tset.has(a + ',' + b);
const AX0 = Math.min(...tiles.map(t => t[0])) * TILE, AX1 = (Math.max(...tiles.map(t => t[0])) + 1) * TILE, AZ0 = Math.min(...tiles.map(t => t[1])) * TILE, AZ1 = (Math.max(...tiles.map(t => t[1])) + 1) * TILE;
const MX0 = Math.floor((AX0 - 600) / 400) * 400, MX1 = Math.ceil((AX1 + 600) / 400) * 400, MZ0 = Math.floor((AZ0 - 600) / 400) * 400, MZ1 = Math.ceil((AZ1 + 600) / 400) * 400;
log(`${tiles.length} tiles, detailed area ${AX1 - AX0} x ${AZ1 - AZ0} m, coarse area ${MX1 - MX0} x ${MZ1 - MZ0} m`);

// ---- heights -------------------------------------------------------------------------------------------------------------
const alt = await loadAlti(OX + MX0 - 60, ON - MZ1 - 60, OX + MX1 + 60, ON - MZ0 + 60), far = await loadFar(OX, ON);
far.h = Float32Array.from(far.h);
// one global 5 m lattice (local multiples of 5 m) over the detailed area + margin: every tile cuts its window from it
const GX0 = AX0 - HMARGIN, GZ0 = AZ0 - HMARGIN, GNX = (AX1 - AX0 + 2 * HMARGIN) / HSTEP + 1, GNZ = (AZ1 - AZ0 + 2 * HMARGIN) / HSTEP + 1, H5 = new Float32Array(GNX * GNZ);
for (let j = 0; j < GNZ; j++) for (let i = 0; i < GNX; i++) { const E = OX + GX0 + i * HSTEP, N = ON - (GZ0 + j * HSTEP); let s = 0; for (const [dx, dy] of [[-1.25, -1.25], [1.25, -1.25], [-1.25, 1.25], [1.25, 1.25]]) s += alt(E + dx, N + dy);
  let h = s / 4; if (h !== h) h = tri(far, GX0 + i * HSTEP, GZ0 + j * HSTEP); H5[j * GNX + i] = Math.round((h - 300) * 50) / 50 + 300; }   // 2 cm steps, as stored
const G5 = { x0: GX0, z0: GZ0, step: HSTEP, nx: GNX, nz: GNZ, h: H5 }, hRaw = (x, z) => tri(G5, x, z);
// the same low-pass the runtime applies per tile (used here only to know how far the graded road is below a bridge abutment)
const G5S = { ...G5, h: Float32Array.from(H5) };
for (let pass = 0; pass < 3; pass++) { const src = Float32Array.from(G5S.h), tmp = new Float32Array(src.length);
  for (let j = 0; j < GNZ; j++) for (let i = 0; i < GNX; i++) { let a = 0; for (let k = -2; k <= 2; k++) a += src[j * GNX + clamp(i + k, 0, GNX - 1)]; tmp[j * GNX + i] = a / 5; }
  for (let j = 0; j < GNZ; j++) for (let i = 0; i < GNX; i++) { let a = 0; for (let k = -2; k <= 2; k++) a += tmp[clamp(j + k, 0, GNZ - 1) * GNX + i]; G5S.h[j * GNX + i] = a / 5; } }
const hSm = (x, z) => tri(G5S, x, z);
// the coarse grid (100 m): area means, melting into the 400 m far grid over its outer 300 m
const MNX = (MX1 - MX0) / MID + 1, MNZ = (MZ1 - MZ0) / MID + 1, mid = { x0: MX0, z0: MZ0, step: MID, nx: MNX, nz: MNZ, h: new Float32Array(MNX * MNZ) };
for (let j = 0; j < MNZ; j++) for (let i = 0; i < MNX; i++) { const x = MX0 + i * MID, z = MZ0 + j * MID; let s = 0, n = 0; for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) { const h = alt(OX + x + a * 20, ON - z + b * 20); if (h === h) { s += h; n++; } }
  const f = tri(far, x, z), e = Math.min(x - MX0, MX1 - x, z - MZ0, MZ1 - z); mid.h[j * MNX + i] = r2(n ? lerp(f, s / n, sstep(0, 300, e)) : f); }
log('heights ready');

// ---- OpenStreetMap -------------------------------------------------------------------------------------------------------
const c0 = lonlat(OX + AX0 - 80, ON - AZ1 - 80), c1 = lonlat(OX + AX1 + 80, ON - AZ0 + 80), OSM = await loadOsm(c0[0], c0[1], c1[0], c1[1], 4);
log('osm elements', OSM.length);
// ---- the Centre TCS, surveyed on the aerial photo (data/tcs-centre.json, tools/tcs-centre.mjs): OSM has its roads but not what they are (the 30 road is a
// "parking aisle", the exit road is tagged 80), none of the asphalt (the grounds were drawn as a meadow with ribbons) and not all the buildings. The survey is
// merged into the OSM input as OSM-shaped elements, so everything below treats it like mapped data. NO_TCS=1 bakes without it.
if (!process.env.NO_TCS) try { const X = (await import('./tcs-centre.mjs')).tcsOsm(); let nd = 0, ns = 0, nt = 0;
  for (let i = OSM.length - 1; i >= 0; i--) { const e = OSM[i]; if (e.type === 'node' && e.tags && e.tags.natural === 'tree' && X.noTree(e.lon, e.lat)) { OSM.splice(i, 1); nt++; continue; } if (e.type !== 'way') continue; if (X.drop.has(e.id)) { OSM.splice(i, 1); nd++; continue; }
    const st = X.set.get(e.id); if (st) { e.tags = { ...e.tags }; for (const [k, v] of Object.entries(st)) if (v == null) delete e.tags[k]; else e.tags[k] = v; ns++; } }
  OSM.push(...X.add); log(`Centre TCS survey: ${X.add.length} elements added, ${ns} ways retagged, ${nd} replaced, ${nt} mapped trees that are not there removed`); } catch (e) { console.warn('Centre TCS survey skipped:', e.message); }
if (process.env.FETCH_ONLY) process.exit(0);   // only fill tools/.cache/
const TAGS = /^(maxspeed|zone:maxspeed|zone:traffic|source:maxspeed|oneway|lanes|turn:lanes|turn:lanes:forward|turn:lanes:backward|access|motor_vehicle|vehicle|noexit|incline|lit|priority_road|bicycle|foot|junction|ref|service|living_street|traffic_calming|overtaking|width|maxheight|maxweight|sidewalk|bus|psv|crossing|crossing:island|crossing:markings|crossing:signals|direction|traffic_sign|traffic_signals|traffic_signals:direction|stop|highway|railway|barrier|amenity|name|bench|shelter|kerb|tactile_paving|supervised|button_operated|parking|capacity|fee|construction|smoothness|lane_markings|shoulder|bridge|tunnel|layer|destination|motorroad)$|^cycleway/;
const pick = t => Object.fromEntries(Object.entries(t).filter(([k]) => TAGS.test(k)));
const ring = g => g.filter(Boolean).map(p => loc(p.lon, p.lat));   // (a relation member can have gaps outside the query box)
// tiles a point / polyline / polygon touches (with a margin in metres)
const tilesNear = (P, m, poly) => { const S = new Set(); let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
  for (let a = Math.floor((x0 - m) / TILE); a <= Math.floor((x1 + m) / TILE); a++) for (let b = Math.floor((z0 - m) / TILE); b <= Math.floor((z1 + m) / TILE); b++) { if (!has(a, b)) continue; const rx0 = a * TILE - m, rx1 = a * TILE + TILE + m, rz0 = b * TILE - m, rz1 = b * TILE + TILE + m; let hit = false;
    if (poly) hit = clip(P, rx0, rz0, rx1, rz1).length >= 3;
    else for (let i = 0; i < P.length && !hit; i++) { const p = P[i]; if (p[0] >= rx0 && p[0] <= rx1 && p[1] >= rz0 && p[1] <= rz1) hit = true; else if (i) { const q = P[i - 1], n = Math.ceil(Math.hypot(p[0] - q[0], p[1] - q[1]) / 10); for (let k = 1; k < n && !hit; k++) { const x = q[0] + (p[0] - q[0]) * k / n, z = q[1] + (p[1] - q[1]) * k / n; hit = x >= rx0 && x <= rx1 && z >= rz0 && z <= rz1; } } }
    if (hit) S.add(a + ',' + b); }
  return S; };
function clip(P, x0, z0, x1, z1) {   // Sutherland–Hodgman against a rectangle
  let O = P; if (O.length > 1 && O[0][0] === O[O.length - 1][0] && O[0][1] === O[O.length - 1][1]) O = O.slice(0, -1);
  for (const [ax, v, sg] of [[0, x0, 1], [0, x1, -1], [1, z0, 1], [1, z1, -1]]) { const I = O; O = []; const inn = p => (p[ax] - v) * sg >= 0;
    for (let i = 0; i < I.length; i++) { const p = I[i], q = I[(i + 1) % I.length], pi = inn(p), qi = inn(q); if (pi) O.push(p); if (pi !== qi) { const t = (v - p[ax]) / (q[ax] - p[ax]); O.push(ax ? [r2(p[0] + (q[0] - p[0]) * t), v] : [v, r2(p[1] + (q[1] - p[1]) * t)]); } }
    if (O.length < 3) return []; }
  return O; }
const TD = new Map(tiles.map(([a, b]) => [a + ',' + b, { a, b, r: [], bl: [], ar: [], tr: [], hg: [], wl: [], fc: [], cr: [], mr: [], sh: [] }]));
const G = { roads: [], nodes: [], pois: [], areas: [], restrictions: [], rails: [], blds: [] }, AREAK = /^(residential|farmland|meadow|grassland|orchard|allotments|industrial|farmyard|quarry|railway|grass|park|garden|cemetery|scrub|forest|wood|pitch|playground|water|parking|retail|commercial|vineyard)$/;
// land-use values that are drawn like one of the kinds above
const AREAMAP = { recreation_ground: 'park', village_green: 'grass', construction: 'quarry', brownfield: 'quarry', landfill: 'quarry', basin: 'water', greenhouse_horticulture: 'allotments', plant_nursery: 'allotments', education: 'residential', garages: 'industrial', flowerbed: 'garden', greenfield: 'meadow' };
const areaKind = t => { let k = t.amenity === 'parking' ? 'parking' : t.natural || t.landuse || t.leisure; k = AREAMAP[k] || k; return k && AREAK.test(k) ? k : null; };
const inPoly = (P, x, z) => { let c = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) { const a = P[i], b = P[j]; if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
// the member ways of a multipolygon, joined end to end into closed rings
const joinRings = L => { const out = [], K = p => p[0] + ':' + p[1]; L = L.filter(a => a.length >= 2).map(a => a.slice());
  while (L.length) { let R = L.shift(), grew = true; while (K(R[0]) !== K(R[R.length - 1]) && grew) { grew = false; for (let i = 0; i < L.length; i++) { const a = L[i], e = K(R[R.length - 1]); if (K(a[0]) === e) { R = R.concat(a.slice(1)); } else if (K(a[a.length - 1]) === e) { R = R.concat(a.slice(0, -1).reverse()); } else continue; L.splice(i, 1); grew = true; break; } }
    if (R.length >= 4 && K(R[0]) === K(R[R.length - 1])) out.push(R); } return out; };
const tileOf = p => TD.get(Math.floor(p[0] / TILE) + ',' + Math.floor(p[1] / TILE)), allAreas = [];
// one land-use polygon (H: its holes) -> the tiles it touches (clipped to the tile + 12 m), the far raster, the car-park list
const addArea = (k, P, H = []) => { if (P.length < 4) return; allAreas.push({ k, p: P, h: H }); const fi = Math.abs(Math.round(P[0][0] * 7 + P[0][1] * 3)) % 6; let anyT = false;
  for (const tk of tilesNear(P, 12, true)) { const td = TD.get(tk), R = [td.a * TILE - 12, td.b * TILE - 12, td.a * TILE + TILE + 12, td.b * TILE + TILE + 12], C = clip(P, ...R); if (C.length < 3) continue; const hs = H.map(h => clip(h, ...R)).filter(h => h.length >= 3); td.ar.push(hs.length ? [k, fi, C, hs] : [k, fi, C]); anyT = true; }
  if (k === 'parking' && anyT) G.areas.push({ k, p: [[r2(P.reduce((a, q) => a + q[0], 0) / P.length), r2(P.reduce((a, q) => a + q[1], 0) / P.length)]] }); };
const SHOPA = /^(restaurant|cafe|bar|pub|bank|pharmacy|post_office|fast_food|townhall|fuel|library)$/;
OSM.sort((a, b) => a.id - b.id);
for (const e of OSM) { const t = e.tags || {};
  if (e.type === 'relation' && t.type === 'restriction') { const m = e.members || [], f = m.find(x => x.role === 'from'), v = m.find(x => x.role === 'via'), to = m.find(x => x.role === 'to'); if (f && v && to) G.restrictions.push({ from: f.ref, via: v.ref, viaType: v.type, to: to.ref, r: t.restriction || t['restriction:conditional'] || '' }); continue; }
  if (e.type === 'node') { const p = loc(e.lon, e.lat), td = tileOf(p); if (t.natural === 'tree') { if (td) td.tr.push(p); continue; } if (t.highway === 'street_lamp') continue;
    if (!t.highway && (t.shop || SHOPA.test(t.amenity || ''))) { for (const k of tilesNear([p], 25)) TD.get(k).sh.push([p, t.shop && t.shop !== 'yes' ? t.shop : t.amenity || 'shop']); continue; }   // shopfronts
    if (!tilesNear([p], 60).size) continue; if (t.highway === 'crossing') for (const k of tilesNear([p], 8)) TD.get(k).cr.push(p); if (t.highway === 'mini_roundabout' && td) td.mr.push(p);
    if (t.amenity && /school|kindergarten|hospital|fire_station/.test(t.amenity)) { G.pois.push({ p, k: t.amenity, name: t.name || '' }); continue; }
    G.nodes.push({ id: e.id, p, t: pick(t) }); continue; }
  if (e.type === 'way' && t.amenity && /school|kindergarten|hospital|fire_station/.test(t.amenity) && e.geometry) { const P = ring(e.geometry); if (tilesNear(P, 60).size) G.pois.push({ p: [+(P.reduce((a, q) => a + q[0], 0) / P.length).toFixed(1), +(P.reduce((a, q) => a + q[1], 0) / P.length).toFixed(1)], k: t.amenity, name: t.name || '' }); if (!t.building) continue; }
  if (e.type === 'way' && t.railway && e.geometry) { const P = ring(e.geometry); if (tilesNear(P, 0).size) G.rails.push(P); continue; }
  if (t.building) { const rings = e.type === 'relation' ? (e.members || []).filter(m => m.role === 'outer' && m.geometry).map(m => ring(m.geometry)) : [ring(e.geometry || [])];
    for (const P of rings) { if (P.length < 4) continue; const n = P[0][0] === P[P.length - 1][0] && P[0][1] === P[P.length - 1][1] ? P.length - 1 : P.length, c = [0, 0]; for (let i = 0; i < n; i++) { c[0] += P[i][0] / n; c[1] += P[i][1] / n; }
      const home = tileOf(c), X = {}, B = [0, +t['building:levels'] || 0, parseFloat(t.height) || 0, t.building, t['roof:shape'] || '', P]; if (t.shop || SHOPA.test(t.amenity || '')) X.s = t.shop && t.shop !== 'yes' ? t.shop : t.amenity || 'shop'; if (/^#[0-9a-fA-F]{6}$/.test(t['building:colour'] || '')) X.c = t['building:colour']; if (/^#[0-9a-fA-F]{6}$/.test(t['roof:colour'] || '')) X.rc = t['roof:colour']; if (t.man_made || t.power) X.t = 1; if (Object.keys(X).length) B.push(X); if (home) { home.bl.push([1, ...B.slice(1)]); G.blds.push(Math.round(c[0] * 10), Math.round(c[1] * 10)); }
      for (const k of tilesNear(P, 56)) if (TD.get(k) !== home) TD.get(k).bl.push(B); } continue; }
  if (e.type === 'relation') { const k = t.type === 'multipolygon' && areaKind(t); if (!k) continue; const mem = role => (e.members || []).filter(m => m.type === 'way' && m.geometry && (m.role === role || role === 'outer' && !m.role)).map(m => ring(m.geometry));
    const outers = joinRings(mem('outer')), inners = joinRings(mem('inner')); for (const O of outers) addArea(k, O, inners.filter(I => inPoly(O, I[0][0], I[0][1]) || inPoly(O, I[1][0], I[1][1]))); continue; }
  if (e.type !== 'way' || !e.geometry) continue; const P = ring(e.geometry);
  if (t.highway) { if (/^(proposed|construction|corridor|elevator|platform|bus_stop|rest_area|services|razed|abandoned)$/.test(t.highway) || t.tunnel === 'yes' && /foot|path|steps/.test(t.highway)) continue; const near = tilesNear(P, 42); if (!near.size) continue;
    const r = { id: e.id, n: e.nodes || [], t: pick(t), p: P, k: t.highway, name: t.name || '', lanes: +t.lanes || 0, oneway: t.oneway === 'yes' || t.junction === 'roundabout' || t.highway === 'motorway' && t.oneway !== 'no' ? 1 : 0, rb: t.junction === 'roundabout' ? 1 : 0, surface: t.surface || '', w: parseFloat(t.width) || 0, sw: t.sidewalk || '',
      bridge: t.bridge && t.bridge !== 'no' ? 1 : 0, tn: t.tunnel === 'yes' || t.covered === 'yes' && !t.bridge ? 1 : 0, area: t.area === 'yes' ? 1 : 0, ms: +t.maxspeed || 0 };
    for (const k of near) TD.get(k).r.push(G.roads.length); G.roads.push(r); continue; }
  if (t.barrier) { for (const k of tilesNear(P, 3)) (t.barrier === 'hedge' ? TD.get(k).hg : t.barrier === 'fence' ? TD.get(k).fc : TD.get(k).wl).push(P); continue; }
  if (t.natural === 'tree_row') { for (const k of tilesNear(P, 12)) TD.get(k).ar.push(['tree_row', 0, P]); continue; }
  const k = areaKind(t); if (k) addArea(k, P);
}
{ const ids = new Set(G.roads.map(r => r.id)); G.restrictions = G.restrictions.filter(x => ids.has(x.from) || ids.has(x.to)); }
log('roads', G.roads.length, 'nodes', G.nodes.length, 'buildings', G.blds.length / 2, 'areas', allAreas.length);

// ---- road alignment: displaced OSM stretches are moved onto the swisstopo road axis (tools/next-road-align.mjs; NO_ALIGN=1 bakes the raw OSM geometry) ----
// Must come before everything below: tile road lists, TLM widths, decks and profiles are all derived from r.p / r.n. The traffic nodes (crossings, signs,
// mini-roundabouts: the same [x, z] arrays sit in G.nodes and in the tiles' cr / mr lists) move with their way node.
let ALIGN = null;
if (!process.env.NO_ALIGN) try { const A = alignRoads(G.roads, loadTlm(ROOT + 'data/tlm-roads.json', loc)); ALIGN = A.stats; let nn = 0;
  for (const n of G.nodes) { const q = A.moved.get(n.id); if (q) { n.p[0] = q[0]; n.p[1] = q[1]; nn++; } }
  for (const td of TD.values()) td.r.length = 0; G.roads.forEach((r, i) => { for (const k of tilesNear(r.p, 42)) TD.get(k).r.push(i); });   // a moved way can come near another tile
  log(`road alignment: ${A.stats.kmMoved} km of drivable ways moved onto the TLM axis (max ${A.stats.maxMove} m; ${A.stats.movedBins}: ${A.stats.movedKm.join(' | ')}), ${A.stats.waysMoved} ways touched, ${A.stats.nodesAdded} nodes added, ${nn} traffic nodes moved along`);
  log(`  ${A.stats.bins}: before ${A.stats.before.km.join(' | ')}, after ${A.stats.after.km.join(' | ')} (no single axis within 8 m: ${A.stats.before.noAxisKm} -> ${A.stats.after.noAxisKm} of ${A.stats.before.totalKm} km; ${A.stats.ambiguousSamples} samples left alone because another road is as close to that axis)`);
} catch (e) { console.warn('road alignment skipped:', e.stack); }

// ---- real road widths: the swisstopo swissTLM3D width class along every way (data/tlm-roads.json, the same cache tools/narrow-roads.mjs reads) ----
// objektart: 8 = 10 m road, 20 = 8 m, 9 = 6 m, 10 = 4 m (4.2-6.2 m), 11 = 3 m (2.8-4.2 m), 15 = 2 m track. A way gets the class that most of its
// length runs on (axis within 6 m, parallel); build.js (prepRoad) turns it into the drawn width and decides about the centre line.
try { const TLM = JSON.parse(readFileSync(ROOT + 'data/tlm-roads.json', 'utf8')), SG = new Map(), CS = 40, seenF = new Set(); let nseg = 0;
  for (const tk of Object.keys(TLM).sort()) for (const f of TLM[tk]) { if (![8, 9, 10, 11, 15, 16, 20].includes(f.o)) continue; for (const L of f.l) { const fk = f.o + ':' + L[0] + ':' + L[L.length - 1] + ':' + L.length; if (seenF.has(fk)) continue; seenF.add(fk); const P = L.map(c => loc(c[0], c[1]));
    for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i], sg = [a[0], a[1], b[0], b[1], f.o]; nseg++; for (let cx = Math.floor((Math.min(a[0], b[0]) - 6) / CS); cx <= Math.floor((Math.max(a[0], b[0]) + 6) / CS); cx++) for (let cz = Math.floor((Math.min(a[1], b[1]) - 6) / CS); cz <= Math.floor((Math.max(a[1], b[1]) + 6) / CS); cz++) { const k = cx + ':' + cz; if (!SG.has(k)) SG.set(k, []); SG.get(k).push(sg); } } } }
  let nm = 0, kmW = 0, kmC = 0, kmAll = 0, kmM = 0; const OLDW = { trunk: 7.6, primary: 7.4, secondary: 7, tertiary: 6.4, unclassified: 5.4, residential: 5.6, living_street: 5, service: 3.4 };
  for (const r of G.roads) { if (!(r.k in OLDW) || r.rb || r.area) continue; const P = r.p, tally = new Map(); let n = 0, len = 0;
    for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l < .01) continue; len += l; const ux = (b[0] - a[0]) / l, uz = (b[1] - a[1]) / l, m = Math.max(1, Math.round(l / 8));
      for (let k = 0; k < m; k++) { const x = a[0] + (b[0] - a[0]) * (k + .5) / m, z = a[1] + (b[1] - a[1]) * (k + .5) / m; let bd = 6, bo = 0; n++;
        for (const g of SG.get(Math.floor(x / CS) + ':' + Math.floor(z / CS)) || []) { const sx = g[2] - g[0], sz = g[3] - g[1], sl = Math.hypot(sx, sz) || 1; if (Math.abs(sx / sl * ux + sz / sl * uz) < .9) continue; const t = clamp(((x - g[0]) * sx + (z - g[1]) * sz) / (sl * sl), 0, 1), dd = Math.hypot(g[0] + sx * t - x, g[1] + sz * t - z); if (dd < bd) { bd = dd; bo = g[4]; } }
        if (bo) tally.set(bo, (tally.get(bo) || 0) + 1); } }
    let best = 0, bn = 0, tot = 0; for (const [o, c] of [...tally].sort((p, q) => p[0] - q[0])) { tot += c; if (c > bn) { bn = c; best = o; } }
    kmAll += len / 1000; if (n && tot >= n * .5 && bn >= tot * .5) { r.tc = best; nm++; kmM += len / 1000; }
    // what changes against the old one-width-per-class drawing (for the log)
    const w0 = r.w && r.w < 14 ? r.w : r.lanes >= 2 && r.k !== 'service' ? Math.max(OLDW[r.k], r.lanes * 3.3) : OLDW[r.k], c0 = !r.oneway && /trunk|primary|secondary|tertiary/.test(r.k), q = prepRoad({ ...r, p: r.p, s: null, t: r.t });
    if (Math.abs(q.w - w0) > .3) kmW += len / 1000; if (c0 && !q.cl) kmC += len / 1000; }
  log(`TLM widths: ${nseg} axis segments; ${nm} ways (${kmM.toFixed(1)} of ${kmAll.toFixed(1)} km) matched; drawn width changed on ${kmW.toFixed(1)} km; centre line removed on ${kmC.toFixed(1)} km`);
} catch (e) { console.warn('no TLM road widths (data/tlm-roads.json):', e.message); }

// ---- bridges and tunnels: deck heights, and the ramps that lead up to them ------------------------------------------------------
// swissALTI3D is bare earth (bridges removed), so a bridge would dive into the valley. Each connected group of bridge ways gets a
// straight deck between its abutments (ground a few metres beyond each end); tunnels / underpasses likewise between their portals.
// The ways that join a deck are told how far above the low-passed ground they must be at each node ("yo"), fading out over ~110 m.
{ for (const r of G.roads) prepRoad(r);
  const use = r => !r.skip, byNode = new Map(); G.roads.forEach((r, ri) => { if (use(r)) r.n.forEach((id, i) => { if (!byNode.has(id)) byNode.set(id, []); byNode.get(id).push([ri, i]); }); });
  const S = G.roads.map(r => use(r) && (r.bridge || r.tn) ? (r.bridge ? 1 : 2) : 0), comp = new Int32Array(G.roads.length).fill(-1), termH = new Map(), termDA = new Map(), termTop = new Map(); let nc = 0, nb = 0, nt = 0; const src = [];   // [node id, deck height - smoothed ground]
  for (let r0 = 0; r0 < G.roads.length; r0++) { if (!S[r0] || comp[r0] >= 0) continue; const ways = [], st = [r0]; comp[r0] = nc;
    while (st.length) { const ri = st.pop(); ways.push(ri); for (const id of G.roads[ri].n) for (const [rj] of byNode.get(id) || []) if (S[rj] === S[r0] && comp[rj] < 0) { comp[rj] = nc; st.push(rj); } }
    nc++; if (S[r0] === 1) nb++; else nt++;
    // node graph of the group
    const adj = new Map(), P = new Map(), deg = new Map(), link = (a, b, l) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, l]); };
    for (const ri of ways) { const r = G.roads[ri]; r.n.forEach((id, i) => { P.set(id, r.p[i]); deg.set(id, (deg.get(id) || 0) + (i === 0 || i === r.n.length - 1 ? 1 : 2)); if (i) { const l = Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]); link(id, r.n[i - 1], l); link(r.n[i - 1], id, l); } }); }
    const terms = [...deg].filter(([, d]) => d === 1).map(([id]) => id), th = new Map(), tda = new Map();
    for (const id of terms) { const p = P.get(id), q = P.get(adj.get(id)[0][0]), l = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1, ux = (p[0] - q[0]) / l, uz = (p[1] - q[1]) / l, rc = d => hRaw(p[0] + ux * d, p[1] + uz * d), h = [0, 6, 12].map(rc);
      // the mapped end of a bridge often hangs over the gap: walk on (straight) until the ground stops rising like an abutment face; the deck really ends there
      let dA = 0; if (S[r0] === 1) { for (let d = 0; d <= 36; d += 3) if (Math.abs(rc(d + 3) - rc(d)) < .54 && Math.abs(rc(d + 6) - rc(d + 3)) < .54) { dA = d; break; } if (dA && (rc(dA) + rc(dA + 3)) / 2 < h[0] + .5) dA = 0; }
      tda.set(id, dA); th.set(id, dA ? (rc(dA) + rc(dA + 3)) / 2 : S[r0] === 1 ? Math.max(h[0], (h[1] + h[2]) / 2) : Math.min(h[0], (h[1] + h[2]) / 2)); }
    const hNode = new Map();
    if (!terms.length) for (const [id, p] of P) hNode.set(id, hRaw(p[0], p[1]));
    else { const D = terms.map(t => { const d = new Map([[t, 0]]), q = [t]; while (q.length) { q.sort((a, b) => d.get(b) - d.get(a)); const u = q.pop(); for (const [v, l] of adj.get(u) || []) if (!d.has(v) || d.get(v) > d.get(u) + l) { d.set(v, d.get(u) + l); q.push(v); } } return d; });
      for (const [id, p] of P) { let s = 0, w = 0, exact = null; terms.forEach((t, k) => { let d = D[k].get(id); if (d == null) return; d += tda.get(t); if (d < .01) exact = th.get(t); else { s += th.get(t) / d; w += 1 / d; } }); let h = exact != null ? exact : w ? s / w : hRaw(p[0], p[1]);
        if (S[r0] === 1) h = Math.max(h, hRaw(p[0], p[1]) + .1); else h = Math.min(h, hRaw(p[0], p[1]) + .5); hNode.set(id, h); } }
    for (const ri of ways) G.roads[ri].sh = G.roads[ri].n.map(id => Math.round(hNode.get(id) * 100));
    for (const id of terms) { const p = P.get(id); src.push([id, hNode.get(id) - hSm(p[0], p[1])]); termH.set(id, hNode.get(id)); termDA.set(id, tda.get(id)); termTop.set(id, th.get(id)); } }
  // walk out from every deck end along the ordinary ways: bestT = for each node within 130 m, the nearest deck end and the distance to it
  const walk = q => { const best = new Map(); for (const s of q) best.set(s.id, s);
    while (q.length) { q.sort((a, b) => b.d - a.d); const u = q.pop(); if (best.get(u.id) !== u) continue;
      for (const [ri, i] of byNode.get(u.id) || []) { const r = G.roads[ri]; if (S[ri] || !(r.kind === 0 || r.k === 'track')) continue;
        for (const j of [i - 1, i + 1]) { if (j < 0 || j >= r.n.length) continue; const d = u.d + Math.hypot(r.p[j][0] - r.p[i][0], r.p[j][1] - r.p[i][1]), o = best.get(r.n[j]); if (d < 130 && (!o || o.d > d)) { const v = { id: r.n[j], src: u.src, d }; best.set(v.id, v); q.push(v); } } } }
    return best; };
  const bestT = walk(src.map(([id]) => ({ id, src: id, d: 0 })));
  // distance from a point to the nearest bridge / tunnel way (in plan), up to 120 m
  const SS = new Map(); G.roads.forEach((r, ri) => { if (!S[ri]) return; for (let i = 1; i < r.p.length; i++) { const a = r.p[i - 1], b = r.p[i]; for (let cx = Math.floor((Math.min(a[0], b[0]) - 120) / 120); cx <= Math.floor((Math.max(a[0], b[0]) + 120) / 120); cx++) for (let cz = Math.floor((Math.min(a[1], b[1]) - 120) / 120); cz <= Math.floor((Math.max(a[1], b[1]) + 120) / 120); cz++) { const k = cx + ':' + cz; if (!SS.has(k)) SS.set(k, []); SS.get(k).push([a, b]); } } });
  const distS = p => { let m = 121; for (const [a, b] of SS.get(Math.floor(p[0] / 120) + ':' + Math.floor(p[1] / 120)) || []) { const dx = b[0] - a[0], dz = b[1] - a[1], t = clamp(((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1), d = Math.hypot(a[0] + dx * t - p[0], a[1] + dz * t - p[1]); if (d < m) m = d; } return m; };
  // Underpasses: where a road passes under a bridge but the lidar shows no gap (a short bridge in an embankment is not removed from the
  // terrain model), the lower road is pushed down to 4.8 m of headroom, tapering off over 60 m along it; the terrain shaping then cuts the passage.
  const dips = new Map(), dipWay = new Map(); { let nlow = 0;   // node id -> [[crossing index, depth, distance along the lower roads]]; way index -> [[crossing index, depth, arc position of the crossing]]
    G.roads.forEach((rb, bi) => { if (S[bi] !== 1 || !rb.drive) return; G.roads.forEach((r, ri) => { if (S[ri] || !r.drive) return;
      for (let j = 1; j < rb.p.length; j++) for (let i = 1; i < r.p.length; i++) { const c = rb.p[j - 1], d = rb.p[j], a = r.p[i - 1], b = r.p[i]; if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.min(a[0], b[0]) > Math.max(c[0], d[0]) || Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.min(a[1], b[1]) > Math.max(c[1], d[1])) continue;
        const den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]); if (Math.abs(den) < 1e-9) continue; const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den, u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / den; if (t < 0 || t > 1 || u < 0 || u > 1) continue;
        if (r.n[i - 1] === rb.n[j - 1] || r.n[i - 1] === rb.n[j] || r.n[i] === rb.n[j - 1] || r.n[i] === rb.n[j]) continue;
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / l, uz = (b[1] - a[1]) / l, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t, deck = (rb.sh[j - 1] + (rb.sh[j] - rb.sh[j - 1]) * u) / 100, low = [-8, -4, 0, 4, 8].reduce((q, o) => q + hRaw(x + ux * o, z + uz * o), 0) / 5, depth = 4.8 - (deck - low); if (depth < .1) continue; nlow++;
        const B2 = walk([{ id: r.n[i - 1], src: 0, d: t * l }, { id: r.n[i], src: 0, d: (1 - t) * l }].sort((p, q) => p.d - q.d)); for (const [id, o] of B2) { if (!dips.has(id)) dips.set(id, []); dips.get(id).push([nlow, depth, o.d]); }
        let arc = 0; for (let k = 1; k < i; k++) arc += Math.hypot(r.p[k][0] - r.p[k - 1][0], r.p[k][1] - r.p[k - 1][1]); if (!dipWay.has(ri)) dipWay.set(ri, []); dipWay.get(ri).push([nlow, depth, arc + t * l]); } }); });
    log('underpasses the lidar does not show (lower road pushed down):', nlow); }
  // Within ~100 m of a bridge or tunnel (on the way to it, under it, beside it) every road follows the real ground under its own centreline
  // (lidar, smoothed along the road only) instead of the 2-D low-pass, which dives into the gap a bridge spans and fills the cutting under it. The difference is stored as
  // an offset every ~4 m ("yo": [node position x 1000, cm, …]) and fades out between 50 and 120 m.
  // Right at a deck end the height is absolute ("ab": runs of [node position x 1000, cm, …]): the deck's own line carried on to the
  // real abutment (the mapped end of a bridge often hangs over the gap), then 12 m to settle onto the profile.
  let ny = 0, na = 0; for (let ri = 0; ri < G.roads.length; ri++) { const r = G.roads[ri]; if (S[ri] || !(r.kind === 0 || r.k === 'track')) continue;
    const P = r.p, cum = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1])); const len = cum[cum.length - 1]; if (len < .5) continue;
    const at = d => { d = clamp(d, 0, len); let i = 1; while (i < cum.length - 1 && cum[i] < d) i++; const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * f, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * f]; };
    const ndT = r.n.map(id => bestT.has(id) ? bestT.get(id) : null), dpN = r.n.map(id => dips.get(id)), dpW = dipWay.get(ri), yo = [], runs = []; let any = false, run = null;
    // offset above the low-passed ground at arc position d (node: the same value for every way that meets there)
    const off = (i, k, d, dist, p) => k === 0 && termH.has(r.n[i]) ? termH.get(r.n[i]) - hSm(p[0], p[1]) : dist >= 120 ? 0
      : k === 0 ? ((hRaw(p[0], p[1]) * 2 + hRaw(p[0] - 3, p[1]) + hRaw(p[0] + 3, p[1]) + hRaw(p[0], p[1] - 3) + hRaw(p[0], p[1] + 3)) / 6 - hSm(p[0], p[1])) * (1 - sstep(50, 120, dist))
      : ([-8, -4, 0, 4, 8].reduce((s, o) => { const q2 = at(d + o); return s + hRaw(q2[0], q2[1]); }, 0) / 5 - hSm(p[0], p[1])) * (1 - sstep(50, 120, dist));
    for (let i = 0; i < P.length; i++) { const seg = i < P.length - 1 ? cum[i + 1] - cum[i] : 0, sub = i < P.length - 1 ? Math.max(1, Math.ceil(seg / 4)) : 1, ys = 1;
      for (let k = 0; k < sub; k++) { const f = k / sub, d = cum[i] + seg * f, p = at(d), dist = distS(p); let v = off(i, k, d, dist, p);
        if (dpN[i] || dpN[i + 1] || dpW) { let dip = 0; const seen = new Map(); for (const [c, dep, dX] of dpW || []) seen.set(c, [dep, Math.abs(d - dX)]); for (const [c, dep, dd] of dpN[i] || []) { const o = seen.get(c), d2 = dd + seg * f; if (!o || o[1] > d2) seen.set(c, [dep, d2]); } for (const [c, dep, dd] of dpN[i + 1] || []) { const o = seen.get(c), d2 = dd + seg * (1 - f); if (!o || o[1] > d2) seen.set(c, [dep, d2]); } for (const [dep, dd] of seen.values()) dip = Math.max(dip, dep * (1 - sstep(12, 60, dd))); v -= dip; }
        if (k % ys === 0) { if (Math.abs(v) > .04) any = true; yo.push(Math.round((i + f) * 1000), Math.round(v * 100)); }
        // absolute height near a deck end
        let tS = null, tD = Infinity; if (ndT[i] && ndT[i].d + seg * f < tD) { tD = ndT[i].d + seg * f; tS = ndT[i].src; } if (i < P.length - 1 && ndT[i + 1] && ndT[i + 1].d + seg * (1 - f) < tD) { tD = ndT[i + 1].d + seg * (1 - f); tS = ndT[i + 1].src; }
        const dA = tS != null ? termDA.get(tS) : 0;
        if (tS != null && tD <= dA + 12) { const hT = termH.get(tS), hA = termTop.get(tS), h = tD <= dA ? (dA ? hT + (hA - hT) * tD / dA : hT) : lerp(dA ? hA : hT, hSm(p[0], p[1]) + v, (tD - dA) / 12); if (!run) runs.push(run = []); run.push(Math.round((i + f) * 1000), Math.round(h * 100)); } else run = null; } }
    if (any) { r.yo = yo; ny++; } const ab = runs.filter(a => a.length >= 4); if (ab.length) { r.ab = ab; na++; } }
  const strip = r => { delete r.s; delete r.len; delete r.kind; delete r.drive; delete r.main; delete r.struct; delete r.skip; delete r.cl; delete r.nd; r.w = parseFloat(r.t.width) || 0; };
  for (const r of G.roads) strip(r);
  log(`structures: ${nb} bridge groups, ${nt} tunnel groups, ${ny} ways follow the lidar profile near them, ${na} join a deck`);
}

// ---- write tiles ---------------------------------------------------------------------------------------------------------------
mkdirSync(OUT + 'tiles', { recursive: true }); for (const f of readdirSync(OUT + 'tiles')) rmSync(OUT + 'tiles/' + f);
let raw = 0, gz = 0; const bufs = new Map();
for (const [key, td] of TD) { const { a, b } = td, x0 = a * TILE, z0 = b * TILE, ox = Math.round(x0 * 100), oz = Math.round(z0 * 100), flat = P => { const o = []; for (const p of P) o.push(Math.round(p[0] * 100) - ox, Math.round(p[1] * 100) - oz); return o; };
  let nb = 0, k = 0; for (let db = -1; db <= 1; db++) for (let da = -1; da <= 1; da++) { if (!da && !db) continue; if (has(a + da, b + db)) nb |= 1 << k; k++; }
  const m = []; for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) m.push(Math.round(tri(mid, x0 - 100 + i * 100, z0 - 100 + j * 100) * 100));
  const J = { a, b, x0, z0, nb, mid: m, r: td.r, bl: td.bl.map(B => B[6] ? [B[0], B[1], B[2], B[3], B[4], flat(B[5]), B[6]] : [B[0], B[1], B[2], B[3], B[4], flat(B[5])]), ar: td.ar.map(A => A[3] ? [A[0], A[1], flat(A[2]), A[3].map(flat)] : [A[0], A[1], flat(A[2])]), tr: flat(td.tr), cr: flat(td.cr), mr: flat(td.mr), hg: td.hg.map(flat), wl: td.wl.map(flat), fc: td.fc.map(flat), sh: td.sh.map(q => [...flat([q[0]]), q[1]]) };
  const js = Buffer.from(JSON.stringify(J), 'utf8'), pad = js.length & 1, buf = Buffer.alloc(4 + js.length + pad + HN * HN * 2); buf.writeUInt32LE(js.length, 0); js.copy(buf, 4);
  let prev = 0, off = 4 + js.length + pad; const i0 = (x0 - HMARGIN - GX0) / HSTEP, j0 = (z0 - HMARGIN - GZ0) / HSTEP;
  for (let j = 0; j < HN; j++) for (let i = 0; i < HN; i++) { const gi = clamp(i0 + i, 0, GNX - 1), gj = clamp(j0 + j, 0, GNZ - 1), qv = Math.round((H5[gj * GNX + gi] - 300) * 50) & 65535; let d = (qv - prev) & 65535; if (d > 32767) d -= 65536; buf.writeInt16LE(d, off); off += 2; prev = qv; }
  writeFileSync(`${OUT}tiles/${a}_${b}.bin`, buf); raw += buf.length; gz += gzipSync(buf).length; bufs.set(key, buf); }
log(`tiles written: ${TD.size} files, ${(raw / 1048576).toFixed(1)} MB raw, ${(gz / 1048576).toFixed(1)} MB gzipped`);

// ---- the graph file ------------------------------------------------------------------------------------------------------------
const towns = (() => { try { const tw = JSON.parse(readFileSync(ROOT + '3d/signs-towns.json', 'utf8')); return Object.entries(tw).map(([k, name]) => ({ name, p: loc(...k.split(',').map(Number)) })); } catch { return []; } })();
const demo = (() => { const r = ROUTES.find(x => x.id === DEMO), L = r.line.map(q => loc(q[0], q[1])), cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + Math.hypot(L[i][0] - L[i - 1][0], L[i][1] - L[i - 1][1]));
  const posAt = d => { let i = 1; while (i < cum.length - 1 && cum[i] < d) i++; const f = clamp((d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), 0, 1); return [r2(L[i - 1][0] + (L[i][0] - L[i - 1][0]) * f), r2(L[i - 1][1] + (L[i][1] - L[i - 1][1]) * f)]; };
  const o = { id: r.id, name: r.name, line: L, speed: (r.speed || []).map(x => ({ ...x, p: posAt(x.d) })), labels: (r.labels || []).map(x => ({ ...x, p: posAt(x.d) })), steps: (r.steps || []).map(x => ({ ...x, p: loc(...x.loc) })), junctions: [] };
  try { o.junctions = (JSON.parse(readFileSync(ROOT + '3d/pr-junctions.json', 'utf8')).routes[r.id] || []).map(x => ({ d: x.d, node: x.node, name: x.name, status: x.status, conf: x.conf, turn: x.turn, zone30: x.zone30, evidence: x.evidence, p: loc(x.lon, x.lat) })); } catch {} return o; })();
const flatP = P => { const o = []; for (const p of P) o.push(Math.round(p[0] * 100), Math.round(p[1] * 100)); return o; };
const graph = { v: 1, origin: { E: OX, N: ON }, tile: TILE, tiles: tiles.map(([a, b]) => [a, b]), far: { ...far, h: Array.from(far.h, r2) }, mid: { ...mid, h: Array.from(mid.h, v => Math.round(v * 100)) },
  roads: G.roads.map(r => ({ ...r, p: flatP(r.p) })), nodes: G.nodes, pois: G.pois, areas: G.areas, restrictions: G.restrictions, rails: G.rails.map(flatP), towns, blds: G.blds, route: demo };
{ const s = JSON.stringify(graph); writeFileSync(OUT + 'graph.json', s); log(`graph.json: ${(s.length / 1048576).toFixed(2)} MB raw, ${(gzipSync(s).length / 1048576).toFixed(2)} MB gzipped`); }

// ---- land-use raster of the whole coarse area (8 m): the ground colour where no tile is loaded --------------------------------
{ const PX = 8, nx = (MX1 - MX0) / PX, nz = (MZ1 - MZ0) / PX, R = new Uint8Array(nx * nz), CLS = { residential: 1, farmland: 2, meadow: 3, grassland: 3, grass: 3, park: 3, garden: 3, cemetery: 3, pitch: 3, orchard: 4, allotments: 4, industrial: 5, farmyard: 5, quarry: 6, railway: 6, scrub: 7, forest: 8, wood: 8, water: 9, parking: 5, playground: 3, retail: 5, commercial: 5, vineyard: 4 };
  const order = ['residential', 'farmland', 'meadow', 'grassland', 'orchard', 'allotments', 'industrial', 'farmyard', 'quarry', 'railway', 'grass', 'park', 'garden', 'cemetery', 'scrub', 'forest', 'wood', 'pitch', 'playground', 'water', 'parking', 'retail', 'commercial', 'vineyard'];
  // areas were only kept for the query bbox; scanline fill, in the same paint order as the detailed land picture
  for (const k of order) for (const a of allAreas) { if (a.k !== k) continue; const P = a.p, v = k === 'farmland' ? 10 + Math.abs(Math.round(P[0][0] * 7 + P[0][1] * 3)) % 6 : CLS[k]; let z0 = 1e9, z1 = -1e9; for (const p of P) { z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    for (let j = Math.max(0, Math.ceil((z0 - MZ0) / PX - .5)); j <= Math.min(nz - 1, Math.floor((z1 - MZ0) / PX - .5)); j++) { const z = MZ0 + (j + .5) * PX, xs = []; for (const P of [a.p, ...a.h]) for (let i = 0, n = P.length, jj = n - 1; i < n; jj = i++) { const p = P[i], q = P[jj]; if ((p[1] > z) !== (q[1] > z)) xs.push(p[0] + (q[0] - p[0]) * (z - p[1]) / (q[1] - p[1])); } xs.sort((p, q) => p - q);   // even-odd: holes are left out
      for (let m = 0; m + 1 < xs.length; m += 2) for (let i = Math.max(0, Math.ceil((xs[m] - MX0) / PX - .5)); i <= Math.min(nx - 1, Math.floor((xs[m + 1] - MX0) / PX - .5)); i++) R[j * nx + i] = v; } }
  const head = Buffer.from(JSON.stringify({ x0: MX0, z0: MZ0, px: PX, nx, nz }) + '\n'); writeFileSync(OUT + 'land-far.bin', Buffer.concat([head, Buffer.from(R.buffer)])); log(`land-far.bin: ${nx} x ${nz}, ${(R.length / 1024) | 0} kB raw, ${(gzipSync(R).length / 1024) | 0} kB gzipped`); }

// ---- road height under every route vertex (the tile builder itself answers, so the numbers are what will be drawn) -----------
{ const cache = new Map(), tileAt = (x, z) => { const k = Math.floor(x / TILE) + ',' + Math.floor(z / TILE); if (!cache.has(k)) { if (cache.size > 12) cache.delete(cache.keys().next().value); const b = bufs.get(k); cache.set(k, b ? buildTile(decodeTile(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), i => G.roads[i], { meshes: false }) : null); } return cache.get(k); };
  const H = {}; let worst = 0;
  const under = L => { const h = [], br = [];
    for (let i = 0; i < L.length; i++) { const p = L[i], a = L[Math.max(0, i - 1)], b = L[Math.min(L.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = (b[1] - a[1]) / l, t = tileAt(p[0], p[1]); if (!t) { h.push(Math.round(hRaw(p[0], p[1]) * 100)); continue; }
      let best = null, bd = 9; for (const rd of t.roads) { if (!rd.drive) continue; for (const q of rd.s) { const d0 = Math.hypot(q.x - p[0], q.z - p[1]); if (d0 > 9) continue; const d = d0 + (1 - Math.abs(q.tx * tx + q.tz * tz)) * 12; if (d < bd) { bd = d; best = [rd, q]; } } }
      const y = best ? (best[1].ab === undefined ? roadY(t.fn.hS, best[1], p[0], p[1]) + best[1].yo : best[1].ab) + .07 : t.fn.surface(p[0], p[1]); h.push(Math.round(y * 100)); if (best && best[0].struct === 1) br.push(i); }
    return { n: L.length, h, br }; };
  ROUTES.forEach((r, k) => { H[r.id] = under(RL[k]); });
  // The drive core moves the route line onto the real road centre at run time (3d/core.js shiftLine, from 3d/centre-fix.json; for this renderer once
  // window.NEXT_ROADS_ALIGNED is set) and adds vertices where it moves, so "h" (per ORIGINAL vertex) no longer fits that line: "ns" / "hs" / "brs" are the
  // same answers for the moved line, worked out with the core's own shiftLine (tools/centre-shift-check.mjs runs it from the source). It reads
  // 3d/road-facts.json (one-way stretches stay unmoved), which is made from graph.json: after a bake that moves roads run tools/road-facts.mjs and, if its
  // one-way stretches changed, bake once more.
  if (ALIGN) try { const { shifted } = await import('./centre-shift-check.mjs'); let ns = 0, mx = 0;
    for (const r of ROUTES) { const o = shifted(r.id).o; if (!o) continue; const u = under(o.line.map(q => { const p = lv95(q[0], q[1]); return [p[0] - OX, -(p[1] - ON)]; })); H[r.id].ns = u.n; H[r.id].hs = u.h; H[r.id].brs = u.br; ns++; mx = Math.max(mx, u.n - H[r.id].n); }
    log(`routes-h.json: heights under the centre-shifted line too for ${ns} routes (up to ${mx} extra vertices)`); } catch (e) { console.warn('no heights for the shifted route lines (tools/centre-shift-check.mjs):', e.message); }
  writeFileSync(OUT + 'routes-h.json', JSON.stringify(H)); log('routes-h.json written'); }
log('done');
