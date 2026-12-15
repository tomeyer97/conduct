// Hand-verified corrections to the FINISHED routes (road audit 2026-12-15): the entries of data/step-overrides.json that carry a "fix" key.
// One implementation, two callers, so both give the same result:
//   annotate.mjs            applies them as the last step for every route (a full regeneration keeps them)
//   node tools/route-fixes.mjs [--write]   patches routes.js in place (dry run without --write). Needed because routes.js is NOT what
//       annotate.mjs writes today: tools/city-limit-speeds.mjs --write and hand edits were applied on top, so regenerating it would lose those.
// Every fix describes the TARGET state and is idempotent (running it twice changes nothing). All d are metres along the route as the APP
// measures them (haversine, tools/geo.mjs) - NOT the LV95 metres printed on the road-audit pictures (those run 0.1 % longer: +9 m at 12 km).
//   { fix:'step',       route, d, tol?, type?, set:{...} }            the step nearest d (type starts with `type`, or is already set.type) gets `set`
//   { fix:'add-step',   route, d, step:{type,mod,name,ref,dest,exit,loc} }   a manoeuvre the router did not announce
//   { fix:'label',      route, d, label:{kind,text,sev,src} }         a label the generator has no source for
//   { fix:'relabel',    route, d, tol?, match, text, to? }             the label containing `match` near d gets a corrected text (and place)
//   { fix:'move-label', route, d, tol?, match, to }                   the label containing `match` near d is moved to `to` (the painted line)
//   { fix:'speed',      route, d0, d1, set:[{d,v,src}] }              the limit changes in [d0, d1) are replaced by `set`
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const put = (arr, x) => { const k = arr.findIndex(y => y.d > x.d); arr.splice(k < 0 ? arr.length : k, 0, x); };   // keeps the list in d order without re-sorting what is already there
export function applyRouteFixes(r, fixes, log = () => {}) {
  let n = 0; const did = (o, what) => { n++; log(`${r.id.padEnd(14)} ${o.fix.padEnd(10)} ${what}`); };
  for (const o of fixes) { if (!o.fix || o.route !== r.id) continue;
    if (o.fix === 'step') { const tol = o.tol ?? 30, want = [o.d, o.set.d].filter(x => x != null);
      const st = r.steps.filter(s => s.type !== 'depart' && s.type !== 'arrive' && (!o.type || s.type.startsWith(o.type) || s.type === o.set.type) && want.some(x => Math.abs(s.d - x) <= tol)).sort((a, b) => Math.abs(a.d - o.d) - Math.abs(b.d - o.d))[0];
      if (!st) { console.error('route fix not matched', JSON.stringify(o)); continue; }
      const ch = Object.keys(o.set).filter(k => JSON.stringify(st[k]) !== JSON.stringify(o.set[k])); if (!ch.length) continue;
      did(o, `@${st.d} ${ch.map(k => `${k}: ${JSON.stringify(st[k])} -> ${JSON.stringify(o.set[k])}`).join(', ')}`); Object.assign(st, o.set); const i = r.steps.indexOf(st); if ((r.steps[i - 1] && r.steps[i - 1].d > st.d) || (r.steps[i + 1] && r.steps[i + 1].d < st.d)) console.error('route fix moved a step past its neighbour', JSON.stringify(o));
    } else if (o.fix === 'add-step') {
      if (r.steps.some(s => s.type === o.step.type && s.mod === o.step.mod && Math.abs(s.d - o.d) <= 20)) continue;
      const k = r.steps.findIndex(s => s.d > o.d); r.steps.splice(k < 0 ? r.steps.length - 1 : k, 0, { type: o.step.type, mod: o.step.mod, name: o.step.name || '', ref: o.step.ref || '', dest: o.step.dest || '', exit: o.step.exit ?? null, loc: o.step.loc, d: o.d });
      did(o, `@${o.d} + ${o.step.type} ${o.step.mod} "${o.step.name || ''}"`);
    } else if (o.fix === 'label') {
      if (r.labels.some(l => l.kind === o.label.kind && Math.abs(l.d - o.d) <= 40)) continue;   // the generator's own de-duplication distance
      put(r.labels, { d: o.d, kind: o.label.kind, text: o.label.text, sev: o.label.sev ?? 2, src: o.label.src || 'road-audit' });
      did(o, `@${o.d} + ${o.label.kind} "${o.label.text}"`);
    } else if (o.fix === 'relabel') {   // { fix:'relabel', route, d, tol?, match, text, to? }: the label containing `match` near d gets the new text (and, with `to`, the new place)
      const at = o.to ?? o.d, l = r.labels.find(l => (l.text.includes(o.match) && Math.abs(l.d - o.d) <= (o.tol ?? 20)) || (l.text === o.text && l.d === at));
      if (!l) { console.error('route fix not matched', JSON.stringify(o)); continue; } if (l.text === o.text && l.d === at) continue;
      did(o, `"${l.text}" @${l.d} -> "${o.text}" @${at}`); l.text = o.text; if (l.d !== at) { r.labels.splice(r.labels.indexOf(l), 1); l.d = at; put(r.labels, l); }
    } else if (o.fix === 'move-label') {
      const l = r.labels.find(l => l.text.includes(o.match) && (Math.abs(l.d - o.d) <= (o.tol ?? 20) || l.d === o.to));
      if (!l) { console.error('route fix not matched', JSON.stringify(o)); continue; } if (l.d === o.to) continue;
      did(o, `"${o.match}" ${l.d} -> ${o.to}`); r.labels.splice(r.labels.indexOf(l), 1); l.d = o.to; put(r.labels, l);
    } else if (o.fix === 'speed') {
      const before = JSON.stringify(r.speed), next = [...r.speed.filter(x => x.d < o.d0 || x.d >= o.d1), ...o.set.map(x => ({ ...x }))].sort((a, b) => a.d - b.d).filter((x, k, a) => k === 0 || x.v !== a[k - 1].v);
      if (JSON.stringify(next) === before) continue;
      did(o, `${o.d0}-${o.d1}: ${r.speed.filter(x => x.d >= o.d0 - 1500 && x.d <= o.d1 + 200).map(x => x.d + ':' + x.v).join(' ')} -> ${next.filter(x => x.d >= o.d0 - 1500 && x.d <= o.d1 + 200).map(x => x.d + ':' + x.v).join(' ')}`); r.speed = next;
    } else console.error('unknown route fix', JSON.stringify(o));
  }
  return n;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const here = new URL('..', import.meta.url).pathname, WRITE = process.argv.includes('--write'), F = process.env.ROUTES_JS || here + 'routes.js';
  const src = readFileSync(F, 'utf8'), routes = (new Function('window', src + ';return window.ROUTES'))({});
  if ('window.ROUTES = ' + JSON.stringify(routes) + ';\n' !== src) { console.error('routes.js does not round-trip through JSON: not patching it'); process.exit(1); }
  const fixes = JSON.parse(readFileSync(here + 'data/step-overrides.json', 'utf8')).filter(o => o.fix); let total = 0;
  for (const r of routes) total += applyRouteFixes(r, fixes, s => console.log(s));
  for (const o of fixes) if (!routes.some(r => r.id === o.route)) console.error('unknown route in fix', JSON.stringify(o));
  console.log(total, 'changes', WRITE ? (total ? '(written)' : '(nothing to write)') : '(dry run: add --write)');
  if (WRITE && total) writeFileSync(process.env.OUT || F, 'window.ROUTES = ' + JSON.stringify(routes) + ';\n');
}
