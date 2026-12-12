// Prints a route's maneuvers, speed limits and labels with distances.  Usage: node tools/route-info.mjs <routeId|1-7>
import { route, ROUTES } from './geo.mjs';
const id = process.argv[2]; if (!id) { ROUTES.forEach((r, k) => console.log(k + 1, r.id, r.km + ' km', r.name)); process.exit(); }
const r = route(id);
console.log(`${r.id}  ${r.name}  (${Math.round(r._len)} m)`);
const rows = [...r.steps.map(s => ({ d: s.d, t: `TURN  ${s.type} ${s.mod} ${s.exit ? 'exit ' + s.exit : ''} → ${s.name || ''} ${s.ref || ''} ${s.dest || ''}` })),
  ...r.speed.map(s => ({ d: s.d, t: `SPEED ${s.v}` })), ...r.labels.map(l => ({ d: l.d, t: `LABEL ${l.kind} [${l.src}] ${l.text}` }))].sort((a, b) => a.d - b.d);
for (const x of rows) console.log(String(Math.round(x.d)).padStart(6), x.t);
