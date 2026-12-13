// data/junction-audit.json -> data/visual-audit.json: labels for annotate.mjs (which merges every data/visual-*.json) wherever the Street View
// audit found a give-way / STOP / priorité de droite that the route labels do not announce yet. Also prints labels that contradict the audit.
// node tools/junction-labels.mjs && node annotate.mjs
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { route, pointAt } from './geo.mjs';
const here = new URL('..', import.meta.url).pathname;
const A = JSON.parse(readFileSync(here + 'data/junction-audit.json', 'utf8')).junctions;
const OUT = here + 'data/visual-audit.json', mine = new Set(existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')).map(l => l.text) : []);
const nm = a => a.name || 'the side road', out = [], bad = [];
const pubRight = j => j.arms.filter(a => (a.side === 'right' || (a.side === 'ahead' && j.turn === 'left')) && a.marking === 'none_seen');
for (const j of A) {
  if (j.conf < 0.6 || /^No sign needed/.test(j.own || '')) continue;
  for (const u of j.uses) { const r = route(u.id), L = (r.labels || []).filter(l => !mine.has(l.text)), near = (re, a = 70, b = 30) => L.filter(l => l.d > u.d - a && l.d < u.d + b && re.test(l.kind));
    let lab = null;
    if (j.verdict === 'YIELD' && j.conf >= 0.75 && !near(/give_way|stop/, 110, 30).length && !(r.steps || []).some(s => /roundabout|rotary/.test(s.type) && Math.abs(s.d - u.d) < 40)) lab = { kind: 'give_way', sev: 3, back: 9, text: `Give way (Cédez le passage) at the teeth${j.step?.name && j.step.name !== j.inName ? ': ' + j.step.name + ' has priority' : ': the crossing road has priority'}` };
    if (j.verdict === 'STOP' && !near(/stop/).length) lab = { kind: 'stop', sev: 3, back: 4, text: 'STOP: full stop at the line, look left, right, left' };
    if (j.verdict === 'PR' && !near(/priority_right/, 130, 45).length && pubRight(j).length) lab = { kind: /cross|priority to the right|\bX\b/i.test((j.signs || []).join(' ') + j.own) ? 'priority_right' : 'junction', sev: 3, back: 25, text: `No signs here: priorité de droite, give way to ${[...new Set(pubRight(j).map(nm))].slice(0, 2).join(' and ')} on your right` };
    if (j.verdict === 'MAIN' && j.hint && !near(/junction/, 60, 20).some(l => /you have priority/i.test(l.text))) lab = { kind: 'junction', sev: 1, back: 30, text: j.hint.replace(/ Keep going.*$/, '') };
    if (lab && !out.some(o => o.text === lab.text && Math.hypot((o.lon - j.lon) * 76500, (o.lat - j.lat) * 111200) < 60 && o._h === j.hIn)) { const d = Math.max(u.d - lab.back, 1), p = pointAt(r, d);
      out.push({ route: u.id, d: Math.round(d), kind: lab.kind, text: lab.text, sev: lab.sev, lat: +p[1].toFixed(6), lon: +p[0].toFixed(6), src: 'junction-audit #' + j.n, _h: j.hIn }); }
    for (const l of near(/priority_right/, 90, 30)) if (/^(MAIN|YIELD|STOP)$/.test(j.verdict) && j.conf >= 0.8) bad.push(`${u.id} @${l.d} "${l.text}"  <-> audit #${j.n} ${j.verdict}`);
    for (const l of near(/^stop$/, 40, 25)) if (j.verdict !== 'STOP' && j.conf >= 0.8) bad.push(`${u.id} @${l.d} "${l.text}"  <-> audit #${j.n} ${j.verdict}`);
    for (const l of near(/give_way/, 30, 15)) if (/^(MAIN|PR|PR_LEFT)$/.test(j.verdict) && j.conf >= 0.8) bad.push(`${u.id} @${l.d} "${l.text}"  <-> audit #${j.n} ${j.verdict}`);
  }
}
writeFileSync(OUT, JSON.stringify(out.map(({ _h, ...o }) => o), null, 1));
console.log('visual-audit.json:', out.length, 'labels'); for (const o of out) console.log('  +', o.route, o.d, o.kind, o.text);
console.log('labels that contradict the audit:', bad.length); for (const b of [...new Set(bad)]) console.log('  !', b);
