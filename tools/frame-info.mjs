// Context for frames <from>..<to>: route, distance, speed limit (OSM + Street View), next turn, nearby labels.
// Usage: node tools/frame-info.mjs <fromId> <toId>
import { readFileSync } from 'node:fs';
import { route } from './geo.mjs';
const { frames } = JSON.parse(readFileSync(new URL('../data/frames.json', import.meta.url)));
const [a, b] = process.argv.slice(2).map(Number);
for (const f of frames.slice(a, b + 1)) {
  const r = route(f.route);
  let v = null; for (const s of r.speed) if (s.d <= f.d + 5) v = s.v;
  const nt = r.steps.filter(s => s.type !== 'depart').find(s => s.d > f.d + 2);
  const turn = nt ? `next: ${nt.type} ${nt.mod}${nt.exit ? ' exit ' + nt.exit : ''} → ${nt.name || nt.ref || nt.dest || ''} in ${Math.round(nt.d - f.d)} m` : 'end';
  const labs = r.labels.filter(l => l.d >= f.d - 15 && l.d - f.d <= 60).map(l => `[${l.kind} ${Math.round(l.d - f.d)}m] ${l.text}`);
  console.log(`#${f.id} ${f.route} d=${f.d} h=${f.h}°${f.motorway ? ' MOTORWAY' : ''} limit=${v ?? '?'} | ${turn}${labs.length ? '\n      ' + labs.join('\n      ') : ''}`);
}
