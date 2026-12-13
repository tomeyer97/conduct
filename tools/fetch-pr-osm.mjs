// Fetches every OSM highway way that touches the corridor of the practice routes (with the tags of their nodes:
// highway=stop / give_way / mini_roundabout / traffic_signals...). ONE Overpass query, cached raw in data/osm-pr-ways.json.
//   node tools/fetch-pr-osm.mjs [--fetch]      then: node tools/pr-junctions.mjs
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { ROUTES, dist } from './geo.mjs';
const RAW = new URL('../data/osm-pr-ways.json', import.meta.url);
// --routes id,id : only these routes' corridors are asked for and MERGED into the cached answer (elements already there stay as they are)
const onlyIds = process.argv.includes('--routes') ? process.argv[process.argv.indexOf('--routes') + 1].split(',') : null;
if (existsSync(RAW) && !process.argv.includes('--fetch') && !onlyIds) { console.log('cached:', RAW.pathname); process.exit(0); }
// thin every route line to ~1 point per 25 m (corridor radius 45 m covers the gaps)
const lines = ROUTES.filter(r => !onlyIds || onlyIds.includes(r.id)).map(r => { const out = [r.line[0]]; for (const p of r.line) if (dist(out.at(-1), p) > 25) out.push(p); out.push(r.line.at(-1)); return out; });
const ar = l => `way(around:45,${l.map(p => p[1].toFixed(5) + ',' + p[0].toFixed(5)).join(',')})["highway"];`;
const Q = `[out:json][timeout:170];(${lines.map(ar).join('')})->.w;.w out body;node(w.w);out body;`;
console.log('query', (Q.length / 1024).toFixed(0), 'kB');
let res;
for (let k = 0, wait = 8; k < 6; k++, wait *= 2) {   // the public server is often busy: same query, exponential backoff
  try { res = await fetch((k % 2 ? 'https://overpass.osm.ch' : 'https://overpass-api.de') + '/api/interpreter', { method: 'POST', headers: { 'User-Agent': 'route-practice-tool', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(Q) }); } catch (e) { res = { ok: false, status: String(e).slice(0, 60), text: async () => '' }; }
  if (res.ok) break; console.error('Overpass', res.status, '- retry in', wait, 's'); await new Promise(r => setTimeout(r, wait * 1000));
}
if (!res.ok) { console.error('Overpass', res.status, (await res.text()).slice(0, 400)); process.exit(1); }
let txt = await res.text(); const j = JSON.parse(txt);
if (onlyIds && existsSync(RAW)) { const old = JSON.parse(readFileSync(RAW, 'utf8')), ids = new Set(old.elements.map(e => e.type + e.id));
  old.elements.push(...j.elements.filter(e => !ids.has(e.type + e.id))); j.elements = old.elements; j.osm3s = old.osm3s; txt = JSON.stringify(j); }
writeFileSync(RAW, txt); console.log('elements', j.elements.length, (txt.length / 1e6).toFixed(1), 'MB');
