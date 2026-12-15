// Village-entry traffic calming (chicanes / chokers / central islands) for the 3D drive.
//   input : data/calming.json (curated sites, see its _note), routes.js, 3d/villages.json (village names)
//   output: 3d/calming.json  { generated, sites: [...], routes: { <routeId>: [ { s (site index), d, side, yield, ... } ] } }
// Every site is projected onto every route that passes it (within 7 m of the line, heading within 50 deg of the road): a route
// that drives the other way sees the obstacle on the other side. Per pass:
//   side   'R' = the obstacle takes the LEARNER's lane (swerve left into the oncoming lane), 'L' = it takes the oncoming lane,
//          'C' = central island (keep right of it), 'B' = BOTH sides pinch the road to one lane (facing tree pits, a one-lane bridge)
//   yield  'us'    = the learner gives way to oncoming traffic (own lane obstructed and no sign, or sign 3.09 for this direction)
//          'them'  = oncoming traffic gives way to the learner (their lane obstructed and no sign, or sign 3.10 for this direction)
//          'first' = an unsigned pinch from both sides: nobody has the obstacle "on his side", whoever reaches it second waits
//          null    = no priority question (central island; or `free`: a build-out beside which two cars still fit)
//   x      metres the obstacle's reference point lies RIGHT of the APP's route line (3d/core.js moves the routes.js line onto the real road
//          centre at run time: tools/calming-shift.mjs runs that code here), x0 = the same against the routes.js line (?noshift).
//          3d/calming.js does not trust either: it projects the site's lon/lat onto the line it really drives (locate()), so a new
//          3d/centre-fix.json cannot move an obstacle off its place. (OSM split carriageways put a central island 4 m left.)
//   sign   '3.09' (give way to oncoming traffic) | '3.10' (priority over oncoming traffic) | null, for the learner's direction: 3.09 for one
//          direction means 3.10 for the other. (Until 2026-12-15 this file called them 3.08 / 3.09: wrong numbers, no site used them.)
//   rev    true = the route passes against the direction the site was surveyed in (a 'B' shape swaps its two sides)
// Passes with a turn of the route within 30 m are dropped (the obstacle would sit in the learner's turning path).
// Measured sites (road audit 2026-12-15, swisstopo aerial photo at 0.1 m, see tools/calming-crop.mjs): ref.x = metres the obstacle's
// reference point lies RIGHT of the ref route line AS IN routes.js at ref.d (that line is seldom the real road centre; the crop tool prints
// the value to enter); shape = its own footprint instead of the default of its kind (island: core + 2 x taper = kerbed length, half = half
// width; choker: inner = free metres between the reference point and its inner face, outer = where the old road edge was; pinch: inner /
// outer for the obstacle on the right of the ref direction, innerL / outerL for the one on the left, the reference point between them;
// onc = where an oncoming car's centre runs through it, metres from the reference point, default -2.55)
// -> site.own, 3d/calming.js then uses site.shape;
// quiet = no heads-up toast and not in the 'all' drill (refuge / junction / median islands: the route labels already announce them);
// free = a build-out that leaves room for two cars: drawn and solid, traffic keeps off it, but nobody gives way (yield null) and no oncoming
// car is staged; paved = paved top instead of planted (islands), planted = planted top instead of paved (kerb extensions); nodraw = nothing is built (the parapets of a bridge are in the photo / the world).
//   node tools/calming.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt, dist, bearing } from './geo.mjs';
import { appRoute } from './calming-shift.mjs';
const root = new URL('..', import.meta.url).pathname;
const IN = JSON.parse(readFileSync(root + 'data/calming.json', 'utf8'));
const V = JSON.parse(readFileSync(root + '3d/villages.json', 'utf8')).villages;
const rad = Math.PI / 180, adiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const hdg = (r, d) => bearing(pointAt(r, Math.max(0, d - 8)), pointAt(r, Math.min(r._len, d + 8)));
const SHAPE = { choker: { core: 3, taper: 3.5, inner: 0.5, outer: 3.4 }, island: { core: 5, taper: 1.5, half: 0.45 }, pinch: { core: 4, taper: 2, inner: 1.7, outer: 3.2, innerL: 1.7, outerL: 3.2 } };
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
  const ref = route(s.ref.route), h0 = hdg(ref, s.ref.d), p0 = pointAt(ref, s.ref.d), e0 = (h0 + 90) * rad, x0 = s.ref.x || 0;
  const p = s.lon != null ? [s.lon, s.lat] : [p0[0] + Math.sin(e0) * x0 / (111320 * Math.cos(p0[1] * rad)), p0[1] + Math.cos(e0) * x0 / 110540];
  const v = V.slice().sort((a, b) => dist(a.c, p) - dist(b.c, p))[0];
  const site = { key: s.key, name: s.name, village: s.village || (v && v.name), slug: v && v.slug, kind: s.kind, lon: +p[0].toFixed(6), lat: +p[1].toFixed(6), h: Math.round(h0),
    blocked: s.blocked, sign: s.sign, conf: s.conf, source: s.source, shape: { ...(SHAPE[s.kind] || SHAPE.choker), ...(s.shape || {}) }, uses: [] };
  if (s.shape) site.own = true; for (const k of ['quiet', 'paved', 'planted', 'free', 'nodraw']) if (s[k]) site[k] = true;
  if (s.sign && s.sign !== '3.09' && s.sign !== '3.10') throw new Error(`${s.key}: sign must be null, '3.09' (the ref direction gives way) or '3.10' (it has priority)`);
  if (!['right', 'left', 'centre', 'both'].includes(s.blocked)) throw new Error(`${s.key}: blocked = ${s.blocked}`);
  const si = sites.push(site) - 1;
  for (const r of ROUTES) for (const q of passes(r, p)) {
    const h = hdg(r, q.d), same = adiff(h, h0) < 50, opp = adiff(h, h0) > 130; if (!same && !opp) continue;
    const turn = r.steps.find(t => t.type !== 'depart' && t.type !== 'arrive' && Math.abs(t.d - q.d) < 30 && t.mod !== 'straight');
    if (turn) { console.log(`  skip ${s.key} on ${r.id} @${Math.round(q.d)}: ${turn.type} ${turn.mod} at ${Math.round(turn.d)}`); continue; }
    const side = s.blocked === 'centre' ? 'C' : s.blocked === 'both' ? 'B' : (s.blocked === 'right') === same ? 'R' : 'L';
    const sign = !s.sign ? null : same ? s.sign : s.sign === '3.09' ? '3.10' : '3.09';
    const yld = side === 'C' || s.free ? null : sign === '3.09' ? 'us' : sign === '3.10' ? 'them' : side === 'B' ? 'first' : side === 'R' ? 'us' : 'them';
    const A = appRoute(r.id), a = A.project(p, q.d), d = Math.round(a.d * 2) / 2;   // the frame the app drives in (line moved onto the real road centre)
    const e = { s: si, key: s.key, d, side, yield: yld, sign, kind: s.kind, x: +a.x.toFixed(2), x0: +q.x.toFixed(2) }; if (!same) e.rev = true;
    (byRoute[r.id] = byRoute[r.id] || []).push(e);
    site.uses.push({ route: r.id, n: ROUTES.indexOf(r) + 1, d: Math.round(d), side, yield: yld });
  }
}
for (const k in byRoute) byRoute[k].sort((a, b) => a.d - b.d);
const out = { generated: new Date().toISOString(), source: 'data/calming.json via tools/calming.mjs (OpenStreetMap contributors, ODbL; Google Street View survey; swisstopo SWISSIMAGE 0.1 m)', shapes: SHAPE, sites, routes: byRoute };
writeFileSync(root + '3d/calming.json', JSON.stringify(out));
for (const s of sites) console.log(s.key.padEnd(26), s.kind.padEnd(7), s.uses.map(u => `${u.n}:${u.route}@${u.d}${u.side}${u.yield ? '/' + u.yield : ''}`).join('  ') || '(no route)');
const gw = sites.filter(s => s.uses.some(u => u.yield));
console.log(`${sites.length} sites, ${gw.length} with a give-way question (${sites.filter(s => !s.uses.length).length} on no route); passes ${Object.values(byRoute).reduce((n, a) => n + a.length, 0)}, of them give-way ${Object.values(byRoute).reduce((n, a) => n + a.filter(e => e.yield).length, 0)} (learner waits: ${Object.values(byRoute).reduce((n, a) => n + a.filter(e => e.yield === 'us').length, 0)})`);
console.log('routes:', Object.entries(byRoute).map(([k, a]) => `${k} ${a.length}`).join(', '));
