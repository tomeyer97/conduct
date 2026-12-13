// Village-entry traffic calming (chicanes / chokers / central islands) for the 3D drive.
//   input : data/calming.json (curated sites, see its _note), routes.js, 3d/villages.json (village names)
//   output: 3d/calming.json  { generated, sites: [...], routes: { <routeId>: [ { s (site index), d, side, yield, ... } ] } }
// Every site is projected onto every route that passes it (within 7 m of the line, heading within 50 deg of the road): a route
// that drives the other way sees the obstacle on the other side. Per pass:
//   side   'R' = the obstacle takes the LEARNER's lane (swerve left into the oncoming lane), 'L' = it takes the oncoming lane,
//          'C' = central island (keep right of it)
//   yield  'us'   = the learner gives way to oncoming traffic (own lane obstructed and no 3.09, or a 3.08 for this direction)
//          'them' = oncoming traffic gives way to the learner;  null = no priority question (island)
//   x      metres the obstacle's reference point lies RIGHT of the route line (OSM split carriageways put a central island 4 m left)
//   sign   '3.08' | '3.09' | null for the learner's direction (3.08 for one direction means 3.09 for the other)
// Passes with a turn of the route within 30 m are dropped (the obstacle would sit in the learner's turning path).
//   node tools/calming.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt, dist, bearing } from './geo.mjs';
const root = new URL('..', import.meta.url).pathname;
const IN = JSON.parse(readFileSync(root + 'data/calming.json', 'utf8'));
const V = JSON.parse(readFileSync(root + '3d/villages.json', 'utf8')).villages;
const rad = Math.PI / 180, adiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const hdg = (r, d) => bearing(pointAt(r, Math.max(0, d - 8)), pointAt(r, Math.min(r._len, d + 8)));
const SHAPE = { choker: { core: 3, taper: 3.5, inner: 0.5, outer: 3.4 }, island: { core: 5, taper: 1.5, half: 0.45 } };
function passes(r, p) {   // every place where route r runs within 7 m of p: [{ d, e }]
  const out = []; let cur = null; const c = r._cum;
  for (let i = 1; i < r.line.length; i++) { const a = r.line[i - 1], b = r.line[i], kx = Math.cos(a[1] * rad) * 111320, ky = 110540;
    const bx = (b[0] - a[0]) * kx, by = (b[1] - a[1]) * ky, px = (p[0] - a[0]) * kx, py = (p[1] - a[1]) * ky, L2 = bx * bx + by * by || 1;
    const t = Math.max(0, Math.min(1, (px * bx + py * by) / L2)), e = Math.hypot(px - t * bx, py - t * by), d = c[i - 1] + t * (c[i] - c[i - 1]);
    const x = bx * py - by * px > 0 ? -e : e;   // signed: + = p lies right of the direction of travel
    if (e < 7) { if (!cur || d - cur.d > 60) { cur = { d, e, x }; out.push(cur); } else if (e < cur.e) { cur.d = d; cur.e = e; cur.x = x; } } }
  return out;
}
for (const r of ROUTES) route(r.id);
const sites = [], byRoute = {};
for (const s of IN.sites) {
  const ref = route(s.ref.route), p = s.lon != null ? [s.lon, s.lat] : pointAt(ref, s.ref.d), h0 = hdg(ref, s.ref.d);
  const v = V.slice().sort((a, b) => dist(a.c, p) - dist(b.c, p))[0];
  const site = { key: s.key, name: s.name, village: s.village || (v && v.name), slug: v && v.slug, kind: s.kind, lon: +p[0].toFixed(6), lat: +p[1].toFixed(6), h: Math.round(h0),
    blocked: s.blocked, sign: s.sign, conf: s.conf, source: s.source, shape: SHAPE[s.kind] || SHAPE.choker, uses: [] };
  const si = sites.push(site) - 1;
  for (const r of ROUTES) for (const q of passes(r, p)) {
    const h = hdg(r, q.d), same = adiff(h, h0) < 50, opp = adiff(h, h0) > 130; if (!same && !opp) continue;
    const turn = r.steps.find(t => t.type !== 'depart' && t.type !== 'arrive' && Math.abs(t.d - q.d) < 30 && t.mod !== 'straight');
    if (turn) { console.log(`  skip ${s.key} on ${r.id} @${Math.round(q.d)}: ${turn.type} ${turn.mod} at ${Math.round(turn.d)}`); continue; }
    const side = s.blocked === 'centre' ? 'C' : (s.blocked === 'right') === same ? 'R' : 'L';
    const sign = !s.sign ? null : same ? s.sign : s.sign === '3.08' ? '3.09' : '3.08';
    const yld = side === 'C' ? null : sign === '3.08' ? 'us' : sign === '3.09' ? 'them' : side === 'R' ? 'us' : 'them';
    (byRoute[r.id] = byRoute[r.id] || []).push({ s: si, key: s.key, d: Math.round(q.d * 2) / 2, side, yield: yld, sign, kind: s.kind, x: +q.x.toFixed(2) });
    site.uses.push({ route: r.id, n: ROUTES.indexOf(r) + 1, d: Math.round(q.d), side, yield: yld });
  }
}
for (const k in byRoute) byRoute[k].sort((a, b) => a.d - b.d);
const out = { generated: new Date().toISOString(), source: 'data/calming.json via tools/calming.mjs (OpenStreetMap contributors, ODbL; Google Street View survey)', shapes: SHAPE, sites, routes: byRoute };
writeFileSync(root + '3d/calming.json', JSON.stringify(out));
for (const s of sites) console.log(s.key.padEnd(26), s.kind.padEnd(7), s.uses.map(u => `${u.n}:${u.route}@${u.d}${u.side}${u.yield ? '/' + u.yield : ''}`).join('  ') || '(no route)');
console.log('routes:', Object.entries(byRoute).map(([k, a]) => `${k} ${a.length}`).join(', '));
