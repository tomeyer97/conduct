// Fetches every OSM highway way that touches the corridor of the practice routes (with the tags of their nodes:
// highway=stop / give_way / mini_roundabout / traffic_signals...). ONE Overpass query, cached raw in data/osm-pr-ways.json.
//   node tools/fetch-pr-osm.mjs [--fetch]      then: node tools/pr-junctions.mjs
import { writeFileSync, existsSync } from 'node:fs';
import { ROUTES, dist } from './geo.mjs';
const RAW = new URL('../data/osm-pr-ways.json', import.meta.url);
if (existsSync(RAW) && !process.argv.includes('--fetch')) { console.log('cached:', RAW.pathname); process.exit(0); }
// thin every route line to ~1 point per 25 m (corridor radius 45 m covers the gaps)
const lines = ROUTES.map(r => { const out = [r.line[0]]; for (const p of r.line) if (dist(out.at(-1), p) > 25) out.push(p); out.push(r.line.at(-1)); return out; });
const ar = l => `way(around:45,${l.map(p => p[1].toFixed(5) + ',' + p[0].toFixed(5)).join(',')})["highway"];`;
const Q = `[out:json][timeout:170];(${lines.map(ar).join('')})->.w;.w out body;node(w.w);out body;`;
console.log('query', (Q.length / 1024).toFixed(0), 'kB');
let res;
for (let k = 0, wait = 8; k < 6; k++, wait *= 2) {   // the public server is often busy: same query, exponential backoff
  res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'route-practice-tool', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(Q) });
  if (res.ok) break; console.error('Overpass', res.status, '- retry in', wait, 's'); await new Promise(r => setTimeout(r, wait * 1000));
}
if (!res.ok) { console.error('Overpass', res.status, (await res.text()).slice(0, 400)); process.exit(1); }
const txt = await res.text(); const j = JSON.parse(txt);
writeFileSync(RAW, txt); console.log('elements', j.elements.length, (txt.length / 1e6).toFixed(1), 'MB');
