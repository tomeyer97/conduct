// Shared by tools/centre-fix.mjs and tools/centre-shift-check.mjs: where does the swisstopo TLM road axis lie beside a point of a route?
import { readFileSync, existsSync } from 'node:fs';
export const cacheF = new URL('../data/tlm-roads.json', import.meta.url).pathname;
export const T = 0.004, key = (x, y) => `${Math.floor(x / T)}:${Math.floor(y / T)}`;
export const loadTlm = () => existsSync(cacheF) ? JSON.parse(readFileSync(cacheF, 'utf8')) : {};
// objektart: 8 = 10 m road, 9 = 6 m, 10 = 4 m, 11 = 3 m, 20 = 8 m, 21 = Autostrasse. NOT 15-19 (2 m / 1 m paths, marked lanes: a footpath beside the
// road is not the road), not 12 (squares), not < 8 (motorway carriageways and ramps differ by design).
export const ROADS = new Set([8, 9, 10, 11, 20, 21]);
// p = point on the route, a / b = route points ~8 m behind / ahead (the travel direction). Returns metres the nearest TLM axis running along the
// route (±25°, within 7 m) lies RIGHT (+) / LEFT (-) of p, or null.
export function sideAt(cache, p, a, b, ok = o => ROADS.has(+o)) { const rad = Math.PI / 180;
  const kx = 111320 * Math.cos(p[1] * rad), hx = (b[0] - a[0]) * kx, hy = (b[1] - a[1]) * 110540, hl = Math.hypot(hx, hy) || 1, ux = hx / hl, uy = hy / hl;
  let best = null; const [i, j] = key(p[0], p[1]).split(':').map(Number);
  for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++)
    for (const f of cache[`${i + di}:${j + dj}`] || []) if (ok(f.o)) for (const L of f.l) for (let s = 1; s < L.length; s++) {
      const ax = (L[s - 1][0] - p[0]) * kx, ay = (L[s - 1][1] - p[1]) * 110540, bx = (L[s][0] - p[0]) * kx, by = (L[s][1] - p[1]) * 110540, sx = bx - ax, sy = by - ay, sl = Math.hypot(sx, sy) || 1;
      if (Math.abs(sx / sl * ux + sy / sl * uy) < 0.9) continue;   // must run along the route (±25°)
      const t = Math.max(0, Math.min(1, -(ax * sx + ay * sy) / (sl * sl))), qx = ax + t * sx, qy = ay + t * sy, dd = Math.hypot(qx, qy);
      if (dd < 7 && (!best || dd < best.dd)) best = { dd, side: qx * uy - qy * ux, o: +f.o }; }   // side > 0: TLM axis right of the route
  return best; }
