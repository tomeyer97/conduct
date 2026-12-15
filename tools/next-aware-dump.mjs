// What the next version's traffic analysis (3d/next/aware.js) produces for every route, as one JSON file: the junction facts on the route, every sign
// and every road marking. For before / after comparisons of a change to aware.js (same glue as `node tools/next-check.mjs aware`; read-only on the repo).
//   node tools/next-aware-dump.mjs <out.json>            AWARE=<path to another copy of aware.js> analyses with that copy (the "before")
//   node tools/next-aware-dump.mjs --diff <before.json> <after.json>     table of signs / markings added, removed or moved, and junction facts whose reading changed
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const r1 = v => Math.round(v * 10) / 10;
if (process.argv[2] === '--diff') { const A = JSON.parse(readFileSync(process.argv[3], 'utf8')), Z = JSON.parse(readFileSync(process.argv[4], 'utf8'));
  // signs and markings of junction arms are the same for every route (they come from the whole graph), route-specific ones are listed per route: de-duplicate by position
  const key = o => `${o.kind}|${o.type}|${o.x}|${o.z}`, near = (o, L) => L.find(q => q.kind === o.kind && q.type === o.type && Math.hypot(q.x - o.x, q.z - o.z) < 12);
  const seen = new Set(); let add = 0, rem = 0, mov = 0;
  for (const id of Object.keys(Z)) { const a = A[id] || { items: [], facts: [] }, z = Z[id], ka = new Set(a.items.map(key)), kz = new Set(z.items.map(key));
    const plus = z.items.filter(o => !ka.has(key(o))), minus = a.items.filter(o => !kz.has(key(o)));
    for (const o of plus) { const m = near(o, minus), k = key(o); if (seen.has(k)) continue; seen.add(k); if (m) { mov++; minus.splice(minus.indexOf(m), 1); seen.add('-' + key(m)); console.log(`MOVED   ${id.padEnd(14)} s ${String(o.s ?? '-').padStart(6)} ${o.kind.padEnd(7)} ${o.type.padEnd(10)} ${r1(Math.hypot(m.x - o.x, m.z - o.z))} m | ${o.why || ''}`); } else { add++; console.log(`ADDED   ${id.padEnd(14)} s ${String(o.s ?? '-').padStart(6)} ${o.kind.padEnd(7)} ${o.type.padEnd(10)} (${o.x}, ${o.z}) | ${o.why || ''}`); } }
    for (const o of minus) { const k = '-' + key(o); if (seen.has(k)) continue; seen.add(k); rem++; console.log(`REMOVED ${id.padEnd(14)} s ${String(o.s ?? '-').padStart(6)} ${o.kind.padEnd(7)} ${o.type.padEnd(10)} (${o.x}, ${o.z})`); } }
  console.log(`signs / markings: ${add} added, ${rem} removed, ${mov} moved (each place counted once, under the first route that has it)`);
  let ch = 0; for (const id of Object.keys(Z)) { const fa = new Map((A[id] || { facts: [] }).facts.map(f => [f.node + '@' + Math.round(f.s / 20), f])), fz = new Map(Z[id].facts.map(f => [f.node + '@' + Math.round(f.s / 20), f]));
    for (const [k, f] of fz) { const o = fa.get(k); if (!o) { ch++; console.log(`FACT+   ${id.padEnd(14)} s ${String(f.s).padStart(6)} ${f.sub.padEnd(8)} "${f.title}" ${f.roles}${f.inv ? ' | inventory ' + f.inv + ' ' + f.invStatus : ''}`); } else if (o.sub !== f.sub || o.title !== f.title || o.roles !== f.roles || o.own !== f.own) { ch++; console.log(`FACT~   ${id.padEnd(14)} s ${String(f.s).padStart(6)} ${o.sub} "${o.title}" ${o.roles}  ->  ${f.sub} "${f.title}" ${f.roles}${f.inv ? ' | inventory ' + f.inv + ' ' + f.invStatus : ''}`); } }
    for (const [k, f] of fa) if (!fz.has(k)) { ch++; console.log(`FACT-   ${id.padEnd(14)} s ${String(f.s).padStart(6)} ${f.sub.padEnd(8)} "${f.title}" ${f.roles}`); } }
  console.log(`junction facts on the routes: ${ch} changed`); process.exit(0); }
const { ROOT, loadRoutes, lv95 } = await import('./next-bake-src.mjs'), { expandGraph, prepRoad } = await import('../3d/next/build.js');
const root = ROOT.replace(/\/$/, ''), G = expandGraph(JSON.parse(readFileSync(root + '/3d/next/graph.json'))), PRJ = JSON.parse(readFileSync(process.env.PRJ || root + '/3d/pr-junctions.json'));
const { analyse } = await import(process.env.AWARE ? pathToFileURL(process.env.AWARE).href : '../3d/next/aware.js');
const roadList = G.roads.map(prepRoad).filter(r => !r.skip), blds = []; for (let i = 0; i < G.blds.length; i += 2) blds.push({ cx: G.blds[i] / 10, cz: G.blds[i + 1] / 10 });
const B = { roadList, blds, hRoad: () => 500 }, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const makePath = P => { const Qp = [P[0]]; for (let i = 1; i < P.length - 1; i++) { const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]); if (la < .01 || lc < .01) continue; const r = Math.min(9, la * .48, lc * .48), p0 = [b[0] + (a[0] - b[0]) * r / la, b[1] + (a[1] - b[1]) * r / la], p2 = [b[0] + (c[0] - b[0]) * r / lc, b[1] + (c[1] - b[1]) * r / lc];
    for (let k = 0; k <= 8; k++) { const t = k / 8, u = 1 - t; Qp.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]); } }
  Qp.push(P[P.length - 1]); const R = []; let acc = 0, a = Qp[0]; R.push(a); for (let i = 1; i < Qp.length; i++) { const b = Qp[i]; let l = Math.hypot(b[0] - a[0], b[1] - a[1]); while (acc + l >= 1) { const t = (1 - acc) / l; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; R.push(a); l = Math.hypot(b[0] - a[0], b[1] - a[1]); acc = 0; } acc += l; a = b; } return R; };
const out = {};
for (const r of loadRoutes()) { const toL = q => { const p = lv95(q[0], q[1]); return [p[0] - G.origin.E, -(p[1] - G.origin.N)]; }, line = r.line.map(toL), cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const atD = d => { let i = 1; while (i < cum.length - 1 && cum[i] < d) i++; const f = clamp((d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), 0, 1); return [lerp(line[i - 1][0], line[i][0], f), lerp(line[i - 1][1], line[i][1], f)]; };
  const route = { id: r.id, name: r.name, line, speed: (r.speed || []).map(x => ({ ...x, p: atD(x.d) })), labels: (r.labels || []).map(x => ({ ...x, p: atD(x.d) })), steps: (r.steps || []).map(x => ({ ...x, p: x.loc ? toL(x.loc) : null })), junctions: (PRJ.routes[r.id] || []).map(x => ({ ...x, p: toL([x.lon, x.lat]) })) };
  const path = makePath(line); route.h = Float32Array.from(path, () => 500); const AW = analyse({ ...G, route }, B, path);
  const why = new Map(); for (const q of AW.invSigns || []) for (const o of [...q.signs, ...q.markings]) why.set(o, `inventory ${q.at}: ${q.sign} on ${q.who === 'learner' ? "the LEARNER's arm" : 'side arm'} ${q.arm}, ${r1(q.back)} m back`);
  const sOf = o => { const pr = AW.project(o.x, o.z, 40); return pr ? pr.s : null; };
  const items = [...AW.signs.map(o => ({ kind: 'sign', type: o.types.join('+'), x: r1(o.x), z: r1(o.z), src: o.src, s: sOf(o), why: why.get(o) })), ...AW.markings.map(o => ({ kind: 'marking', type: o.type, x: r1(o.x), z: r1(o.z), s: sOf(o), why: why.get(o) }))];
  const facts = AW.route.filter(f => f.type === 'junction').map(f => ({ s: f.s, node: AW.junctions.find(j => j.p === f.p)?.node, sub: f.sub, title: f.title, own: (f.meIn && f.meIn.sign) || '', inv: f.inv || null, invStatus: f.invStatus || null, roles: f.arms.filter(a => a !== f.meIn).map(a => `${a.side[0]}${a.out ? '*' : ''}:${a.role}${a.sign ? '(' + a.sign + ')' : ''}`).sort().join(' ') }));
  out[r.id] = { items, facts, counts: { facts: AW.features.length, onRoute: AW.route.length, signs: AW.signs.length, markings: AW.markings.length } }; }
writeFileSync(process.argv[2], JSON.stringify(out)); console.log('wrote', process.argv[2], Object.entries(out).map(([k, v]) => `${k} ${v.counts.signs}/${v.counts.markings}`).join(', '));
