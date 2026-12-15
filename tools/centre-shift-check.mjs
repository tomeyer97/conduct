// Offline check of the centre shift in 3d/core.js (shiftLine, run here from the very source between the SHIFT-BEGIN / SHIFT-END marks):
// distance from the route line to the swisstopo TLM road axis before and after the shift, for every route and for the "offset" audit findings.
// Usage: node tools/centre-shift-check.mjs [--old]   (--old: match like the first centre-fix.mjs did, every objektart >= 8, paths included)
import { readFileSync } from 'node:fs';
import { ROUTES, route, dist } from './geo.mjs';
import { loadTlm, sideAt } from './tlm-match.mjs';
const root = new URL('..', import.meta.url).pathname, core = readFileSync(root + '3d/core.js', 'utf8');
export const shiftLine = new Function(core.slice(core.indexOf('/*SHIFT-BEGIN*/'), core.indexOf('/*SHIFT-END*/')) + '; return shiftLine;')();
const CF = JSON.parse(readFileSync(process.env.CFX || root + '3d/centre-fix.json', 'utf8')), cache = loadTlm();
const RF = JSON.parse(readFileSync(root + '3d/road-facts.json', 'utf8'));
const RINGS = JSON.parse(readFileSync(root + '3d/roundabouts.json', 'utf8')).rings;
const ok = process.argv.includes('--old') ? (o => +o >= 8) : undefined;
const at = (L, c, d) => { d = Math.max(0, Math.min(c.at(-1), d)); let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; } const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; };
const side = (L, c, d) => { const b = sideAt(cache, at(L, c, d), at(L, c, d - 8), at(L, c, d + 8), ok); return b ? b.side : null; };
export function shifted(id) { const r = route(id), f = RF.routes && RF.routes[id], o = shiftLine(r.line, r._cum, CF.fix[id] || [], CF.step, { oneway: f && f.oneway, steps: r.steps, rings: RINGS }); return { r, o }; }
const st = a => { const v = a.filter(x => x != null).map(Math.abs).sort((x, y) => x - y); return v.length ? { n: v.length, med: v[v.length >> 1], p90: v[Math.floor(v.length * 0.9)], max: v.at(-1), mean: v.reduce((s, x) => s + x, 0) / v.length } : { n: 0, med: NaN, p90: NaN, max: NaN, mean: NaN }; };
const f1 = x => (isNaN(x) ? '  - ' : x.toFixed(1).padStart(4));
if (import.meta.url === 'file://' + process.argv[1]) {
  console.log('route            verts  ->  +new | samples ≥1.5 m off: before -> after | ≥2.5 m: before -> after | mean |off| | own-length drift (m) | worst step fwd');
  const res = {};
  for (const r0 of ROUTES) { const { r, o } = shifted(r0.id); if (!o) { console.log(r.id, 'not shifted'); continue; }
    const B = [], A = []; for (let d = 0; d <= r._len; d += 10) { B.push(side(r.line, r._cum, d)); A.push(side(o.line, o.cum, d)); }
    res[r.id] = { B, A, o };
    let own = 0, drift = 0, fwd = 1; for (let i = 1; i < o.line.length; i++) { own += dist(o.line[i - 1], o.line[i]); drift = Math.max(drift, Math.abs(own - o.cum[i]));
      const p = at(r.line, r._cum, o.cum[i - 1]), q = at(r.line, r._cum, o.cum[i]), l0 = dist(p, q); if (l0 > 0.5) { const kx = 111320 * Math.cos(p[1] * Math.PI / 180), dot = ((o.line[i][0] - o.line[i - 1][0]) * kx * (q[0] - p[0]) * kx + (o.line[i][1] - o.line[i - 1][1]) * 110540 * (q[1] - p[1]) * 110540) / (l0 * l0); fwd = Math.min(fwd, dot); } }
    const c = (a, t) => a.filter(x => x != null && Math.abs(x) >= t).length, sb = st(B), sa = st(A);
    console.log(r.id.padEnd(15), String(r.line.length).padStart(5), '->', String(o.line.length).padStart(5), '|', String(c(B, 1.5)).padStart(4), '->', String(c(A, 1.5)).padStart(4), '|', String(c(B, 2.5)).padStart(4), '->', String(c(A, 2.5)).padStart(4), '|', f1(sb.mean), '->', f1(sa.mean), '| drift', drift.toFixed(1), '| fwd', fwd.toFixed(2)); }
  const F = JSON.parse(readFileSync(root + 'data/road-audit-findings.json', 'utf8')), offs = (F.findings || F).filter(f => f.type === 'offset');
  console.log('\noffset findings (|metres from line to TLM axis|, sampled every 5 m):  before med/max -> after med/max   [n matched]');
  for (const f of offs) { const x = res[f.route]; if (!x) continue; const r = route(f.route), B = [], A = []; for (let d = f.d0; d <= f.d1; d += 5) { B.push(side(r.line, r._cum, d)); A.push(side(x.o.line, x.o.cum, d)); }
    const b = st(B), a = st(A); console.log(f.severity.padEnd(6), f.route.padEnd(14), String(f.d0).padStart(5) + '-' + String(f.d1).padEnd(5), ' before', f1(b.med), '/', f1(b.max), ' -> after', f1(a.med), '/', f1(a.max), `  [${b.n}/${B.length}]`); }
}
