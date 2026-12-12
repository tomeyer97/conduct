// Detects routes that circle a roundabout more than needed (cumulative turning > 300° within 250 m).
import { ROUTES, route, pointAt, bearing } from './geo.mjs';
let n = 0;
for (const r0 of ROUTES) { const r = route(r0.id); const hs = [];
  for (let d = 0; d < r._len - 5; d += 5) hs.push(bearing(pointAt(r, d), pointAt(r, d + 5)));
  for (let i = 1, last = -1e9; i < hs.length; i++) { let tot = 0;
    for (let j = i; j < Math.min(hs.length, i + 50); j++) { tot += ((hs[j] - hs[j - 1]) % 360 + 540) % 360 - 180;
      if (Math.abs(tot) > 300 && i * 5 - last > 300) { const p = pointAt(r, i * 5); console.log(r.id, 'loop from d', i * 5, p.map(x => x.toFixed(5)).join(',')); last = i * 5; n++; break; } } } }
console.log(n ? n + ' loop(s)' : 'no loops');
