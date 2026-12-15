// The route line as the APP drives it: 3d/core.js moves every route line onto the real road centre at run time (shiftRoute / shiftLine,
// 3d/centre-fix.json; not on one-way carriageways or roundabouts). This runs that very code offline (cut out of core.js between the
// SHIFT-BEGIN / SHIFT-END marks, like tools/centre-shift-check.mjs, but without the swisstopo TLM cache that tool loads) so that the calming
// tools measure and draw against the same line as 3d/calming.js.   d stays the metre along the ORIGINAL line (core keeps every d valid).
//   appRoute(id) -> { id, r (tools/geo.mjs route), shifted (bool), line, cum, len, pointAt(d), headingAt(d) (core's -6/+10 m chord), shiftAt(d),
//                     project(p, d0) -> { d, x } : p = [lon, lat] seen from the line near d0: d of its foot, x = metres RIGHT of the line }
//   node tools/calming-shift.mjs            prints, for every calming pass, how far the line moves there
import { readFileSync } from 'node:fs';
import { route, bearing } from './geo.mjs';
const root = new URL('..', import.meta.url).pathname, core = readFileSync(root + '3d/core.js', 'utf8');
const shiftLine = new Function(core.slice(core.indexOf('/*SHIFT-BEGIN*/'), core.indexOf('/*SHIFT-END*/')) + '; return shiftLine;')();
const J = f => JSON.parse(readFileSync(root + f, 'utf8'));
const CF = J('3d/centre-fix.json'), RF = J('3d/road-facts.json'), RINGS = (J('3d/roundabouts.json').rings || []).filter(q => q.c), rad = Math.PI / 180, cache = {};
export function appRoute(id, noShift) {
  const k = id + (noShift ? ':0' : ''); if (cache[k]) return cache[k];
  const r = route(id), f = RF.routes && RF.routes[r.id], F = CF.fix && CF.fix[r.id];
  const o = !noShift && F ? shiftLine(r.line, r._cum, F, CF.step || 10, { oneway: f && f.oneway, steps: r.steps, rings: RINGS }) : null;
  const line = o ? o.line : r.line, cum = o ? o.cum : r._cum, len = r._len;
  const pointAt = d => { d = Math.max(0, Math.min(len, d)); let lo = 0, hi = cum.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (cum[m] <= d) lo = m; else hi = m; }
    const t = (d - cum[lo]) / ((cum[hi] - cum[lo]) || 1); return [line[lo][0] + (line[hi][0] - line[lo][0]) * t, line[lo][1] + (line[hi][1] - line[lo][1]) * t]; };
  const headingAt = d => bearing(pointAt(Math.max(0, d - 6)), pointAt(Math.min(len, d + 10)));   // = headingAt in 3d/core.js, which LL() of 3d/calming.js offsets along
  const shiftAt = d => { const s = o && o.shift; if (!s) return 0; const x = Math.max(0, Math.min(s.length - 1.001, d / 5)), i = Math.floor(x); return s[i] + (s[i + 1] - s[i]) * (x - i); };
  // the same three-step projection as locate() in 3d/calming.js
  const project = (p, d0) => { let d = d0, x = 0; for (let it = 0; it < 4; it++) { const c = pointAt(d), h = headingAt(d) * rad, ex = (p[0] - c[0]) * 111320 * Math.cos(c[1] * rad), ny = (p[1] - c[1]) * 110540;
      const al = ex * Math.sin(h) + ny * Math.cos(h); x = ex * Math.cos(h) - ny * Math.sin(h); if (Math.abs(al) < 0.02) break; d = Math.max(0, Math.min(len, d + al)); } return { d, x }; };
  return cache[k] = { id: r.id, r, shifted: !!o, line, cum, len, pointAt, headingAt, shiftAt, project };
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const CAL = J('3d/calming.json'); let n = 0, moved = 0;
  for (const [id, L] of Object.entries(CAL.routes)) for (const e of L) { const A = appRoute(id), s = A.shiftAt(e.d), st = CAL.sites[e.s], q = A.project([st.lon, st.lat], e.d); n++; if (Math.abs(s) >= 0.3) moved++;
    if (Math.abs(s) >= 0.3) console.log(id.padEnd(14), String(e.d).padStart(8), e.key.padEnd(28), 'line moved', s.toFixed(2).padStart(6), 'm right | x vs routes.js line', String(e.x0 ?? e.x).padStart(6), '-> vs app line', q.x.toFixed(2).padStart(6)); }
  console.log(`${n} passes, ${moved} where the app's line is moved 0.3 m or more`);
}
