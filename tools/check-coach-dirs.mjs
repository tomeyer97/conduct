// For every turn of every route: does the coach advice shown in the 120 m before it mention the opposite direction?
import { readFileSync } from 'node:fs';
import { ROUTES, route, pointAt, bearing, dist } from './geo.mjs';
const src = readFileSync(new URL('../advice.js', import.meta.url), 'utf8'); const A = JSON.parse(src.slice(src.indexOf('{'), src.lastIndexOf('}') + 1));
const grid = new Map(); for (const q of A.pts) { const k = `${Math.round(q[0] * 1500)}:${Math.round(q[1] * 1000)}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(q); }
const ad = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
function at(p, h, h100) { const a = Math.round(p[1] * 1500), b = Math.round(p[0] * 1000); let best = null, bd = 35;
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (const q of grid.get(`${a + x}:${b + y}`) || []) {
    if (ad(q[2], h) > 45) continue; if (q[4] >= 0 && ad(q[4], h100) > 35) continue; const dd = dist(p, [q[1], q[0]]) + ad(q[2], h) / 6; if (dd < bd) { bd = dd; best = q; } }
  return best ? A.ranges[best[3]] : null; }
const dirOf = t => { const l = /\b(signal|indicate|turn|indicator|blinker)\w*\s+(sharp |slightly |slight )?left\b|\bleft (turn|indicator|signal)\b/i.test(t), r = /\b(signal|indicate|turn|indicator|blinker)\w*\s+(sharp |slightly |slight )?right\b|\bright (turn|indicator|signal)\b/i.test(t); return l && !r ? 'left' : r && !l ? 'right' : null; };
let total = 0, bad = 0;
for (const r0 of ROUTES) { const r = route(r0.id); const turns = r.steps.filter(s => s.type !== 'depart' && s.type !== 'arrive');
  turns.forEach((t, k) => { if (/roundabout|rotary|merge|ramp/.test(t.type) || !/left|right/.test(t.mod)) return; total++;
    const nx = turns[k + 1], fin = nx && nx.d - t.d < 40 && /left|right/.test(nx.mod) ? nx : t;   // right+left pairs: the final direction counts
    const want = /left/.test(fin.mod) ? 'left' : 'right', prev = k ? turns[k - 1].d : 0, seen = new Set();
    for (let d = Math.max(prev + 5, t.d - 120); d < t.d - 2; d += 10) { const p = pointAt(r, d), h = bearing(p, pointAt(r, d + 20)), h100 = bearing(p, pointAt(r, Math.min(d + 100, r._len)));
      const a = at(p, h, h100); if (!a) continue; const txt = a.do; if (/roundabout|centre dot|ring/i.test(txt)) continue; const got = dirOf(txt); if (got && got !== want && !seen.has(a.do)) { seen.add(a.do); bad++; console.log(`${r.id} turn@${Math.round(t.d)} ${want} | at ${Math.round(t.d - d)}m before: "${a.do}"`); } } }); }
console.log(`checked ${total} left/right turns, ${bad} contradicting advice lines`);
