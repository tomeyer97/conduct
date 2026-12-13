// Extends the three raw OpenStreetMap extracts that annotate.mjs / the 3D app read to a larger area (the instructor's village
// list reaches Chavornay in the north and Goumoens-la-Ville / Penthéréaz in the east):
//   data/osm-maxspeed.json   way[highway][maxspeed]                      (out geom)
//   data/osm-nodes.json      stop / give_way / signals / crossings / bus stops / level crossings / traffic calming / schools (out center)
//   data/osm-bridges.json    way[bridge][highway]                         (out geom)   + 3d/bridges.json (road bridges only)
// MERGE, never replace: every element already in a file stays exactly as it is (the first 7 routes' labels, speeds and the
// Street View review are tied to it); only elements with a new id that reach OUTSIDE the old area are appended.
//   node tools/fetch-osm-base.mjs            fetch (Overpass, polite User-Agent) and merge
//   OSM_CACHE=<dir with ms.json nd.json br.json> node tools/fetch-osm-base.mjs     merge already downloaded answers
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const root = new URL('..', import.meta.url).pathname;
export const BB = '46.524,6.415,46.725,6.635';            // south, west, north, east
const OLD = [46.535, 6.44, 46.668, 6.60];                 // the area of the first extracts
const Q = {
  ms: ['data/osm-maxspeed.json', `[out:json][timeout:170];way[highway][maxspeed](${BB});out geom;`],
  nd: ['data/osm-nodes.json', `[out:json][timeout:170];(node[highway~'^(stop|give_way|traffic_signals|mini_roundabout|speed_camera|bus_stop|crossing)$'](${BB});node[railway=level_crossing](${BB});node[traffic_calming](${BB});way[traffic_calming](${BB});nwr[amenity~'^(school|kindergarten)$'](${BB}););out center;`],
  br: ['data/osm-bridges.json', `[out:json][timeout:170];way[bridge][highway](${BB});out geom;`],
};
async function overpass(q) {
  for (let k = 0; k < 6; k++) for (const host of ['https://overpass-api.de', 'https://overpass.osm.ch']) {
    try { const res = await fetch(host + '/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'route-practice-tool', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
      if (res.ok) return await res.json(); console.error(host, res.status); } catch (e) { console.error(host, String(e).slice(0, 80)); }
    await new Promise(r => setTimeout(r, 6000)); }
  throw new Error('Overpass not reachable');
}
const ptsOf = e => e.geometry || (e.lat != null ? [e] : e.center ? [e.center] : []);
const outside = e => ptsOf(e).some(p => p.lat < OLD[0] || p.lon < OLD[1] || p.lat > OLD[2] || p.lon > OLD[3]);
for (const [k, [file, q]] of Object.entries(Q)) {
  const cache = process.env.OSM_CACHE ? `${process.env.OSM_CACHE}/${k}.json` : null;
  const fresh = cache && existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : await overpass(q);
  const cur = JSON.parse(readFileSync(root + file, 'utf8')), ids = new Set(cur.elements.map(e => e.type + e.id));
  const add = fresh.elements.filter(e => !ids.has(e.type + e.id) && outside(e));
  cur.elements.push(...add); cur.extended = { bbox: BB, added: (cur.extended ? cur.extended.added : 0) + add.length, at: new Date().toISOString() };
  writeFileSync(root + file, JSON.stringify(cur)); console.log(file, '+', add.length, '=', cur.elements.length);
  if (k === 'br') {   // the 3D app's bridge decks: road bridges only
    const bp = root + '3d/bridges.json', B = JSON.parse(readFileSync(bp, 'utf8')), have = new Set(B.map(b => b.id));
    const road = /^(motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified|residential|living_street)$/;
    const nb = add.filter(e => !have.has(e.id) && road.test(e.tags.highway) && e.geometry).map(e => ({ id: e.id, hw: e.tags.highway, name: e.tags.name || e.tags.ref || '', pts: e.geometry.map(p => [+p.lon.toFixed(6), +p.lat.toFixed(6)]) }));
    B.push(...nb); writeFileSync(bp, JSON.stringify(B)); console.log('3d/bridges.json +', nb.length, '=', B.length);
  }
}
