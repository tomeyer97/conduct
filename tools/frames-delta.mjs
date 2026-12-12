// Adds frames where a route passes an existing frame's spot but continues DIFFERENTLY (turns elsewhere within 100 m),
// so turn-specific advice never leaks between routes. Existing frame ids stay stable; new frames are appended.
import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt, bearing, dist } from './geo.mjs';
const F = JSON.parse(readFileSync(new URL('../data/frames.json', import.meta.url)));
const frames = F.frames, ad = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const ahead = (r, d) => bearing(pointAt(r, Math.min(d, r._len - 1)), pointAt(r, Math.min(d + 100, r._len)));
for (const f of frames) if (f.h50 == null) f.h50 = Math.round(ahead(route(f.route), f.d));
const grid = new Map(), key = (la, lo) => `${Math.round(la * 1500)}:${Math.round(lo * 1000)}`;
const index = f => { const k = key(f.lat, f.lon); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(f); };
frames.forEach(index);
const before = frames.length, added = {};
for (const r0 of ROUTES) {
  const r = route(r0.id), turns = r.steps.filter(s => s.type !== 'depart');
  const mw = []; let m0 = null; for (const s of turns) { if (s.type === 'merge' && /A\d/.test(s.ref || '')) m0 = s.d; if (s.type === 'off ramp' && m0 != null) { mw.push([m0, s.d]); m0 = null; } }
  let d = 0;
  while (d <= r._len) {
    const nt = turns.find(t => t.d > d + 2), toTurn = nt ? nt.d - d : 1e9, onMw = mw.some(([a, b]) => d > a + 50 && d < b - 700);
    const p = pointAt(r, d), h = d + 20 <= r._len ? bearing(p, pointAt(r, d + 20)) : bearing(pointAt(r, d - 20), p), h50 = ahead(r, d);
    const [a, b] = [Math.round(p[1] * 1500), Math.round(p[0] * 1000)]; let ok = false;
    for (let x = -1; x <= 1 && !ok; x++) for (let y = -1; y <= 1 && !ok; y++) for (const q of grid.get(`${a + x}:${b + y}`) || [])
      if (dist([q.lon, q.lat], p) < 14 && ad(q.h, h) < 35 && ad(q.h50, h50) < 35) { ok = true; break; }
    if (!ok) { const f = { id: frames.length, lat: +p[1].toFixed(6), lon: +p[0].toFixed(6), h: Math.round(h), h50: Math.round(h50), route: r.id, d: Math.round(d), pkg: 'delta', motorway: onMw };
      frames.push(f); index(f); added[r.id] = (added[r.id] || 0) + 1; }
    d += onMw ? 60 : toTurn < 70 ? 10 : 20;
  }
}
writeFileSync(new URL('../data/frames.json', import.meta.url), JSON.stringify(F));
console.log('frames', before, '->', frames.length, 'added', added);
