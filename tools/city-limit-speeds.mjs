// Village exits: OSM tags maxspeed on road ways, and between two villages the ways are often untagged, so the route keeps 50 from the last
// tagged way across open country. Fix: inside each 50 zone that STARTS at a village sign (city_limit, data/osm-city-limits.json), the following
// signs alternate exit / entry: exit -> 80 (rural default), next entry -> 50. Only gaps >= 150 m between exit and next entry/limit change.
//   node tools/city-limit-speeds.mjs          (dry run: prints the plan)      node tools/city-limit-speeds.mjs --write   (patches routes.js)
import { readFileSync, writeFileSync } from 'node:fs';
const here = new URL('..', import.meta.url).pathname, WRITE = process.argv.includes('--write');
const src = readFileSync(here + 'routes.js', 'utf8'); globalThis.window = globalThis; (0, eval)(src);
const E = JSON.parse(readFileSync(here + 'data/osm-city-limits.json', 'utf8')).elements.filter(e => e.lat);
const H = (a, b) => Math.hypot((b[0] - a[0]) * 76500, (b[1] - a[1]) * 111200);
let out = src, total = 0;
for (const r of window.ROUTES) { const L = r.line, cum = [0]; for (let i = 1; i < L.length; i++) cum.push(cum[i - 1] + H(L[i - 1], L[i]));
  const signs = []; for (const n of E) for (let i = 0; i < L.length; i++) if (H(L[i], [n.lon, n.lat]) < 20) { if (!signs.some(h => Math.abs(h.d - cum[i]) < 60)) signs.push({ d: Math.round(cum[i]), name: n.tags.name || '' }); }
  signs.sort((a, b) => a.d - b.d);
  const sp = r.speed, add = [];
  for (let k = 0; k < sp.length; k++) { if (sp[k].v !== 50) continue; const z0 = sp[k].d, z1 = k + 1 < sp.length ? sp[k + 1].d : Infinity;
    const zs = signs.filter(s => s.d >= z0 - 60 && s.d < z1 - 30); if (!zs.length || Math.abs(zs[0].d - z0) > 60) continue;   // zone must start at an entry sign
    let cur = zs[0].name;   // the village we are in: an exit sign must carry ITS name (else an exit sign is missing in OSM and the alternation is unsafe)
    for (let i = 1; i < zs.length; i += 2) { const ex = zs[i], nx = zs[i + 1], end = nx ? nx.d : z1;
      if (ex.name && cur && ex.name !== cur) break;
      if (nx) cur = nx.name;
      if (end - ex.d < 150) continue; add.push({ d: ex.d, v: 80, src: `village exit ${ex.name || ''} (city_limit sign)`.replace('  ', ' ') }); if (nx) add.push({ d: nx.d, v: 50, src: `village entry ${nx.name || ''} (city_limit sign)`.replace('  ', ' ') }); } }
  // reviewed by hand (2026-12-13): the Gollion ENTRY sign is missing in OSM (the 50 at 13410 is it); 13850 is the exit, then 2 km of country road
  if (r.id === 'R-COUNTRY' && !sp.some(x => x.d === 13850)) add.push({ d: 13850, v: 80, src: 'village exit Gollion (city_limit sign, reviewed)' }, { d: 15774, v: 50, src: 'village entry Penthalaz (Cossonay-Gare) (city_limit sign, reviewed)' });
  if (!add.length) continue;
  for (const a of add) console.log(r.id.padEnd(14), String(a.d).padStart(6), a.v, a.src);
  total += add.length;
  if (WRITE) { const ns = [...sp, ...add].sort((a, b) => a.d - b.d), old = JSON.stringify(sp); if (out.split(old).length !== 2) { console.error('cannot patch', r.id); continue; } out = out.replace(old, JSON.stringify(ns)); } }
console.log(total, 'changes'); if (WRITE) writeFileSync(here + 'routes.js', out);
