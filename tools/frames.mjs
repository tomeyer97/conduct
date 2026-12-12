// Builds data/frames.json: every distinct camera position the app shows (like the app: 10 m near turns, 20 m normally,
// 60 m on the motorway), deduplicated across routes by position (12 m) + heading (35°), grouped into work packages.
// Usage: node tools/frames.mjs            -> writes data/frames.json and prints a summary
import { writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt, bearing, dist } from './geo.mjs';
const frames = [];   // {id, lat, lon, h, route, d, pkg}
const grid = new Map(); const cell = (lat, lon) => `${Math.round(lat * 1500)}:${Math.round(lon * 1000)}`;
function findDup(p, h) {
  const [a, b] = [Math.round(p[1] * 1500), Math.round(p[0] * 1000)];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const f of grid.get(`${a + x}:${b + y}`) || []) {
    const dh = Math.abs(((f.h - h) % 360 + 540) % 360 - 180); if (dist([f.lon, f.lat], p) < 12 && dh < 35) return f; }
  return null;
}
const pkgs = [];
for (const r0 of ROUTES) {
  const r = route(r0.id), turns = r.steps.filter(s => s.type !== 'depart');
  const mw = []; let m0 = null; for (const s of turns) { if (s.type === 'merge' && /A\d/.test(s.ref || '')) m0 = s.d; if (s.type === 'off ramp' && m0 != null) { mw.push([m0, s.d]); m0 = null; } }
  let d = 0, cur = null;
  while (d <= r._len) {
    const nt = turns.find(t => t.d > d + 2), toTurn = nt ? nt.d - d : 1e9;
    const p = pointAt(r, d), h = d + 20 <= r._len ? bearing(p, pointAt(r, d + 20)) : bearing(pointAt(r, d - 20), p);
    const dup = findDup(p, h);
    if (!dup) {
      if (!cur) { cur = { id: `${r.id}@${Math.round(d)}`, route: r.id, from: frames.length, n: 0 }; pkgs.push(cur); }
      const f = { id: frames.length, lat: +p[1].toFixed(6), lon: +p[0].toFixed(6), h: Math.round(h), route: r.id, d: Math.round(d), pkg: cur.id,
        motorway: mw.some(([a, b]) => d > a + 50 && d < b - 700) };
      frames.push(f); cur.n++; const k = cell(f.lat, f.lon); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(f);
    } else cur = null;
    d += mw.some(([a, b]) => d > a + 50 && d < b - 700) ? 60 : toTurn < 70 ? 10 : 20;
  }
}
// merge tiny packages into their neighbours for workable chunks
writeFileSync(new URL('../data/frames.json', import.meta.url), JSON.stringify({ frames, packages: pkgs }));
const byRoute = {}; for (const f of frames) byRoute[f.route] = (byRoute[f.route] || 0) + 1;
console.log('distinct frames', frames.length, 'motorway', frames.filter(f => f.motorway).length, 'packages', pkgs.length, byRoute);
console.log('package sizes', pkgs.map(p => p.n).sort((a, b) => b - a).slice(0, 15).join(' '), '…', pkgs.filter(p => p.n < 5).length, 'tiny');
