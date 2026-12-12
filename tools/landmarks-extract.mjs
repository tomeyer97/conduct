// Extends 3d/spike/landmarks-data.json to every route: OSM POIs (named shops/amenities), hedges, walls/fences,
// fountains, bus stops, sidewalks, churches, crossings — only what lies within ~150 m (points) / 80 m (lines) of a route.
// Usage: node tools/landmarks-extract.mjs   (one Overpass request, polite User-Agent)
import { writeFileSync, readFileSync, copyFileSync, existsSync } from 'node:fs';
import { ROUTES, route, pointAt, dist } from './geo.mjs';
const out = new URL('../3d/spike/landmarks-data.json', import.meta.url).pathname;
if (existsSync(out) && !existsSync(out + '.cossonay-only')) copyFileSync(out, out + '.cossonay-only');
const BB = '46.535,6.44,46.668,6.60';
const q = `[out:json][timeout:170];(
 node["name"]["shop"](${BB}); node["name"]["amenity"~"^(restaurant|cafe|bar|pub|bank|post_office|pharmacy|fuel|townhall|library|cinema|theatre|fast_food|doctors|dentist|kindergarten|school|place_of_worship|police|fire_station|community_centre)$"](${BB});
 way["name"]["shop"](${BB}); way["name"]["amenity"~"^(restaurant|cafe|bar|pub|bank|post_office|pharmacy|fuel|townhall|library|school|place_of_worship|community_centre|fire_station)$"](${BB});
 way["barrier"~"^(hedge|wall|fence|retaining_wall)$"](${BB});
 node["amenity"="fountain"](${BB}); node["highway"="bus_stop"](${BB});
 way["footway"="sidewalk"](${BB}); node["highway"="crossing"](${BB}); );out geom;`;
const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'route-practice-tool', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
if (!res.ok) { console.error('overpass', res.status, (await res.text()).slice(0, 300)); process.exit(1); }
const E = (await res.json()).elements; console.log('osm elements', E.length);
// route proximity: sample every 15 m into a grid
const grid = new Map(), key = (lo, la) => `${Math.round(la * 1000)}:${Math.round(lo * 700)}`;
for (const r0 of ROUTES) { const r = route(r0.id); for (let d = 0; d < r._len; d += 15) { const p = pointAt(r, d), k = key(p[0], p[1]); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(p); } }
const near = (p, m) => { const a = Math.round(p[1] * 1000), b = Math.round(p[0] * 700); for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const q2 of grid.get(`${a + x}:${b + y}`) || []) if (dist(p, q2) < m) return true; return false; };
const ptOf = e => { if (e.type === 'node') return [e.lon, e.lat]; const g = e.geometry || []; if (!g.length) return null; let x = 0, y = 0; for (const q of g) { x += q.lon; y += q.lat; } return [x / g.length, y / g.length]; };
const line = e => (e.geometry || []).map(g => [+g.lon.toFixed(6), +g.lat.toFixed(6)]);
const D = { source: `OpenStreetMap contributors (ODbL), Overpass extract along all routes, bbox ${BB}`, pois: [], hedges: [], walls: [], fountains: [], bus: [], sidewalks: [], towers: [], crossings: [] };
const seen = new Set();
for (const e of E) { const t = e.tags || {}, p = ptOf(e); if (!p) continue; const P = [+p[0].toFixed(6), +p[1].toFixed(6)];
  if (t.barrier && e.type === 'way') { const L = line(e); if (L.length > 1 && L.some(q2 => near(q2, 80))) (t.barrier === 'hedge' ? D.hedges : D.walls).push(L); continue; }
  if (t.footway === 'sidewalk') { const L = line(e); if (L.length > 1 && L.some(q2 => near(q2, 60))) D.sidewalks.push(L); continue; }
  if (!near(P, t.highway === 'crossing' ? 25 : 150)) continue;
  if (t.amenity === 'fountain') { D.fountains.push(P); continue; }
  if (t.highway === 'bus_stop') { if (t.name && !seen.has('bus' + t.name + P[0].toFixed(3))) { seen.add('bus' + t.name + P[0].toFixed(3)); D.bus.push({ p: P, name: t.name }); } continue; }
  if (t.highway === 'crossing') { D.crossings.push(P); continue; }
  if (t.amenity === 'place_of_worship') { D.towers.push({ p: P, name: t.name }); continue; }
  if (t.name) { const k = t.name + P[0].toFixed(4); if (seen.has(k)) continue; seen.add(k); D.pois.push({ p: P, name: t.name, kind: t.amenity || 'shop', sub: t.shop || '' }); }
}
writeFileSync(out, JSON.stringify(D));
console.log(Object.fromEntries(Object.entries(D).filter(([k]) => k !== 'source').map(([k, v]) => [k, v.length])));
