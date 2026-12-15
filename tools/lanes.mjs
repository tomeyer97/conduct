// Lane model: data/lanes.json (curated survey: sites with their real cross-section, anchored by lon/lat) -> 3d/lanes.json (per route pass:
// where every lane lies sideways of the route line, which lanes are mine, which lane the route's next manoeuvre needs and from where).
// Read by 3d/lanes.js (window.LANES).
//
//   node tools/lanes.mjs                 build 3d/lanes.json, print the table of passes
//   node tools/lanes.mjs --freeze        first turn every measurement (m: [[d, x], …] against the ORIGINAL line of the site's ref route, as read off
//                                        a tools/lanes-crop.mjs strip) into lon/lat (c), written back into data/lanes.json; c wins when both exist
//                                        (delete c to re-measure). Then build.
//   node tools/lanes.mjs --refreeze      the same, but every c that has an m is computed again
//   node tools/lanes.mjs --site <id>     table for one site only (still writes everything)
//   node tools/lanes.mjs --osm           list every stretch where the road graph (3d/next/graph.json, OSM tags) has turn:lanes* or lanes >= 3 under
//                                        a route, off the motorway mainline, and whether a surveyed site covers it (the "to survey" list)
//
// Curated site (data/lanes.json):
//   { id, name, ref: <routeId the m-points were measured on>, status: 'surveyed' (built and judged) | 'geometry' (lanes built: hatching, wrong side,
//     traffic and the lane hook use them, but NO lane choice is derived) | 'draft' (recorded only, not built: paint not readable / road works),
//     evidence: […], note, decideBack: metres before the end of the choice where the car must be in lane when no solid line is painted (default 2 s),
//     exits: { KEY: { label: 'the A1 (Yverdon)', r: routeId, d, x?, f? } | { label, p: [lon, lat] } },     where each lane leads: a point PAST the junction
//                (x m right, f m straight ahead of the route point at d: for exits the route does not take)
//     lanes: [ { id, kind: 'through' | 'pocket' | 'slip' | 'bus' | 'cycle' | 'hatch' | 'island', dir: 1 with / -1 against the ref route (m only),
//                w: width m, arrows: 'left' | 'through' | 'right' | 'through;right' | '' (as painted), arrowsAt: [d, …] (m frame), to: [exit keys],
//                m: [[d, x], …] lane CENTRE, x = metres right(+) / left(-) of the ref route's original line,
//                c: [[lon, lat], …] lane centre in the lane's own TRAVEL direction (frozen from m), ac: [[lon, lat], …] arrows } ],
//     lines: [ { type: 'solid' | 'double', m: [[d, x], …], c: […] } ] }                                   lines that must not be crossed
// Why lon/lat: one site then serves every route and both directions that pass it. Why x against the ORIGINAL line in 3d/lanes.json: the app
// moves the line onto the road centre at load time (3d/core.js shiftRoute, switched off in the next version until its roads are aligned);
// the run-time subtracts SIM.centreShift(d), so the lanes stay on the photo whatever the shift is.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROOT, lv95, lonlat } from './next-bake-src.mjs';
import { ROUTES, route, pointAt } from './geo.mjs';
const A = process.argv.slice(2), has = k => A.includes(k), arg = k => { const i = A.indexOf(k); return i >= 0 ? A[i + 1] : null; };
const SRC = ROOT + 'data/lanes.json', OUT = ROOT + '3d/lanes.json', STEP = 2;
const DRIVE = new Set(['through', 'pocket', 'slip']);
const DATA = existsSync(SRC) ? JSON.parse(readFileSync(SRC, 'utf8')) : { sites: [] };
// ---------- route frame (original line of routes.js, the same maths as tools/lanes-crop.mjs) ----------
const at = (r, d) => lv95(...pointAt(r, d));
const frame = (r, d) => { const p = at(r, d), a = at(r, d - 1.5), b = at(r, d + 1.5), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, ty = (b[1] - a[1]) / l; return { p, tx, ty, nx: ty, ny: -tx }; };
const toLL = (r, d, x, fw = 0) => { const f = frame(r, d), q = lonlat(f.p[0] + f.nx * x + f.tx * fw, f.p[1] + f.ny * x + f.ty * fw); return [+q[0].toFixed(7), +q[1].toFixed(7)]; };
let SH = null; const shiftOf = async id => { if (!SH) { try { SH = (await import('./centre-shift-check.mjs')).shifted; } catch (e) { console.error('centre shift not available (' + e.message + '): app-frame columns = original frame'); SH = () => ({ o: null }); } }
  let o = null; try { o = SH(id).o; } catch {} return d => { const s = o && o.shift; if (!s) return 0; const x = Math.max(0, Math.min(s.length - 1.001, d / 5)), k = Math.floor(x); return s[k] + (s[k + 1] - s[k]) * (x - k); }; };
const limitAt = (r, d) => { let v = 50; for (const s of r.speed || []) { if (s.d <= d) v = s.v; else break; } return v; };

// ---------- freeze: m -> c ----------
// m is sparse (a point where the lane bends against the route line); the road itself curves with the route, so the lon/lat line gets a point every 4 m
const dense = m => { const o = []; for (let i = 0; i < m.length; i++) { if (i) { const a = m[i - 1], b = m[i], n = Math.max(1, Math.ceil((b[0] - a[0]) / 4)); for (let k = 1; k < n; k++) o.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); } o.push(m[i]); } return o; };
if (has('--freeze') || has('--refreeze')) { let n = 0; const re = has('--refreeze');   // --refreeze: every c that has an m is computed again (after a re-measure)
  for (const s of DATA.sites) { const rr = id => route(id || s.ref);
    for (const l of s.lanes || []) { if ((re || !l.c) && l.m) { const c = dense(l.m).map(q => toLL(rr(l.ref), q[0], q[1])); l.c = l.dir < 0 ? c.reverse() : c; n++; }
      if ((re || !l.ac) && l.arrowsAt && l.m) { const xm = d => { const m = l.m; if (d <= m[0][0]) return m[0][1]; for (let i = 1; i < m.length; i++) if (d <= m[i][0]) return m[i - 1][1] + (m[i][1] - m[i - 1][1]) * (d - m[i - 1][0]) / ((m[i][0] - m[i - 1][0]) || 1); return m.at(-1)[1]; }; l.ac = l.arrowsAt.map(d => toLL(rr(l.ref), d, xm(d))); n++; } }
    for (const l of s.lines || []) if ((re || !l.c) && l.m) { l.c = dense(l.m).map(q => toLL(rr(l.ref), q[0], q[1])); n++; }
    for (const e of Object.values(s.exits || {})) if ((re || !e.p) && e.r) { e.p = toLL(route(e.r), e.d, e.x || 0, e.f || 0); n++; }
    if (!s.where) { const l = (s.lanes || []).find(l => l.c); if (l) s.where = l.c[Math.floor(l.c.length / 2)]; } }
  // one line per lane / line / exit: the file stays readable and diffable
  const one = o => JSON.stringify(o).replace(/,"/g, ', "').replace(/":/g, '": ');
  const txt = '{\n "about": ' + JSON.stringify(DATA.about || '') + ',\n "sites": [\n' + DATA.sites.map(s => '  {\n' + Object.entries(s).map(([k, v]) => k === 'lanes' || k === 'lines' || k === 'evidence' ? `   "${k}": [\n` + v.map(x => '    ' + one(x)).join(',\n') + '\n   ]' : k === 'exits' ? '   "exits": {\n' + Object.entries(v).map(([a, b]) => `    "${a}": ` + one(b)).join(',\n') + '\n   }' : `   "${k}": ` + one(v)).join(',\n') + '\n  }').join(',\n') + '\n ]\n}\n';
  JSON.parse(txt); writeFileSync(SRC, txt); console.log('frozen', n, 'geometries into data/lanes.json'); }

// ---------- sites in LV95 ----------
const P2 = c => c.map(q => lv95(q[0], q[1]));
const BUILT = s => (s.status || 'surveyed') === 'surveyed' || s.status === 'geometry';   // 'draft' sites are a record only
const sites = DATA.sites.filter(s => BUILT(s) && (s.lanes || []).some(l => l.c)).map(s => { const lanes = s.lanes.filter(l => l.c).map(l => ({ ...l, P: P2(l.c), A: l.ac ? P2(l.ac) : [] })), lines = (s.lines || []).filter(l => l.c).map(l => ({ ...l, P: P2(l.c) }));
  const all = [...lanes, ...lines].flatMap(l => l.P), bb = [Math.min(...all.map(p => p[0])) - 25, Math.min(...all.map(p => p[1])) - 25, Math.max(...all.map(p => p[0])) + 25, Math.max(...all.map(p => p[1])) + 25];
  return { s, lanes, lines, bb, exits: Object.fromEntries(Object.entries(s.exits || {}).filter(([, e]) => e.p).map(([k, e]) => [k, { ...e, P: lv95(e.p[0], e.p[1]) }])) }; });
// where the normal of the route at frame f crosses polyline P: { x: metres right, dot: P's direction along the route (1 = same way) } or null
function cross(f, P, maxX = 16) { let best = null;
  for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i], ux = b[0] - a[0], uy = b[1] - a[1], L = Math.hypot(ux, uy) || 1, den = ux * f.tx + uy * f.ty; if (Math.abs(den) < 1e-6) continue;
    const s = ((f.p[0] - a[0]) * f.tx + (f.p[1] - a[1]) * f.ty) / den, e = 0.6 / L; if (s < -e || s > 1 + e) continue;
    const X = a[0] + ux * s, Y = a[1] + uy * s, x = (X - f.p[0]) * f.nx + (Y - f.p[1]) * f.ny; if (Math.abs(x) > maxX) continue; if (!best || Math.abs(x) < Math.abs(best.x)) best = { x, dot: den / L }; }
  return best; }
// d of the route (within [a, b]) nearest to point Q, and the distance
function nearest(r, Q, a, b) { let bd = 1e9, bx = a; for (let d = a; d <= b; d += 1) { const p = at(r, d), dd = Math.hypot(p[0] - Q[0], p[1] - Q[1]); if (dd < bd) { bd = dd; bx = d; } } return [bx, bd]; }
const sstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t), r2 = v => v == null ? null : Math.round(v * 20) / 20;

// ---------- passes ----------
const out = { generated: new Date().toISOString(), source: 'data/lanes.json (lanes measured on the swisstopo 0.1 m aerial photo) carried to every route that passes a site; tools/lanes.mjs',
  step: STEP, frame: 'x / path / solid.x = metres right(+) of the ORIGINAL route line (routes.js) every `step` m from d0; the app subtracts SIM.centreShift(d). path = recommended CAR CENTRE.',
  sites: Object.fromEntries(DATA.sites.filter(BUILT).map(s => [s.id, { name: s.name, status: s.status || 'surveyed' }])), routes: {} };
const rows = [], only = arg('--site');
for (const r0 of ROUTES) { const r = route(r0.id), shift = await shiftOf(r.id), list = [];
  for (const S of sites) { // coarse: route samples inside the site's box
    const flag = [], D = []; for (let d = 0; d <= r._len; d += STEP) { const p = at(r, d); if (p[0] < S.bb[0] || p[0] > S.bb[2] || p[1] < S.bb[1] || p[1] > S.bb[3]) { if (D.length && D.at(-1) !== null) { D.push(null); flag.push(null); } continue; }
      const f = frame(r, d); let on = false; for (const l of S.lanes) { if (!DRIVE.has(l.kind)) continue; const c = cross(f, l.P, 7); if (c && c.dot > 0.6) { on = true; break; } } D.push(d); flag.push(on); }
    // runs of "on" samples (gaps <= 10 m bridged), at least 15 m long
    const runs = []; let a = null, last = null; for (let i = 0; i <= D.length; i++) { const on = i < D.length && flag[i]; if (on) { if (a != null && D[i] - last > 10) { runs.push([a, last]); a = null; } if (a == null) a = D[i]; last = D[i]; } else if (i === D.length || D[i] === null) { if (a != null) runs.push([a, last]); a = null; } }
    for (const [a0, b0] of runs) { if (b0 - a0 < 15) continue; const d0 = a0, d1 = b0, n = Math.floor((d1 - d0) / STEP) + 1, F = []; for (let i = 0; i < n; i++) F.push(frame(r, d0 + i * STEP));
      const lanes = []; for (const l of S.lanes) { const x = [], dots = []; for (const f of F) { const c = cross(f, l.P); x.push(c && (Math.abs(c.dot) > 0.5 || !DRIVE.has(l.kind)) ? c.x : null); if (c) dots.push(c.dot); }
        if (x.filter(v => v != null).length < 3) continue; const md = dots.reduce((s, v) => s + v, 0) / (dots.length || 1), dir = l.kind === 'hatch' || l.kind === 'island' ? 0 : md > 0 ? 1 : -1;
        lanes.push({ id: l.id, kind: l.kind, dir, w: l.w, arrows: l.arrows || '', to: l.to || null, x, _A: l.A }); }
      const mine = lanes.filter(l => l.dir === 1 && DRIVE.has(l.kind)); if (!mine.length) continue;
      const solid = []; for (const l of S.lines) { const x = F.map(f => { const c = cross(f, l.P); return c ? c.x : null; }), i0 = x.findIndex(v => v != null); if (i0 < 0) continue; let i1 = i0; while (i1 + 1 < x.length && x[i1 + 1] != null) i1++; if (i1 - i0 < 1) continue; solid.push({ type: l.type || 'solid', d0: d0 + i0 * STEP, d1: d0 + i1 * STEP, x: x.slice(i0, i1 + 1).map(r2) }); }
      // which exit does the route take?  (exit points lie past the junction: looked for up to 300 m after the pass)
      let req = null; const warn = [];
      if (S.s.status !== 'geometry' && mine.some(l => l.to)) { const hit = []; for (const [k, e] of Object.entries(S.exits)) { const [dx, dd] = nearest(r, e.P, d0, Math.min(r._len, d1 + 300)); if (dd < 8) hit.push([k, e, dx]); }
        if (hit.length > 1) { hit.sort((p, q) => p[2] - q[2]); warn.push('several exits on the route: ' + hit.map(h => h[0]).join(',') + ' (first used)'); }
        if (!hit.length) warn.push('route leaves by none of the exits ' + Object.keys(S.exits).join(','));
        else { const [k, e, dx] = hit[0], ok = mine.filter(l => (l.to || []).includes(k));
          if (!ok.length) warn.push('no lane of mine leads to ' + k);
          else if (ok.length === mine.length) { /* every lane leads there: nothing to choose */ }
          else { // the end of the choice = where the required lanes end (or the route's step), the decision point = where a solid line begins between a required and another lane of mine
            const lastI = Math.max(...ok.map(l => l.x.findLastIndex(v => v != null))), end = d0 + lastI * STEP, step = (r.steps || []).find(s => s.d > d0 + 5 && s.d < d1 + 60 && !/depart|arrive/.test(s.type)) || null;
            let dS = null; for (const s of solid) { for (let i = 0; i < s.x.length && dS == null; i++) { const d = s.d0 + i * STEP, k2 = Math.round((d - d0) / STEP), sx = s.x[i]; if (sx == null) continue;
                const sideOf = l => l.x[k2] == null ? null : Math.sign(l.x[k2] - sx), a = ok.map(sideOf).filter(v => v != null), b = mine.filter(l => !ok.includes(l)).map(sideOf).filter(v => v != null);
                if (a.length && b.length && a.some(v => b.some(w => w && v && w !== v))) dS = d; } }
            const v = limitAt(r, Math.max(0, end - 30)) / 3.6, N = S.s.decideBack || Math.max(20, Math.round(2 * v));   // not surveyed / no solid line: be in lane 2 s (>= 20 m) before the end
            const endC = d0 + Math.min(lastI, Math.max(...mine.filter(l => !ok.includes(l)).map(l => l.x.findLastIndex(v => v != null)))) * STEP;   // where the other lane leaves (the gore): the choice is over there
            const firstI = Math.min(...ok.map(l => l.x.findIndex(v => v != null))), open = d0 + firstI * STEP, both = d0 + Math.max(firstI, Math.min(...mine.filter(l => !ok.includes(l)).map(l => l.x.findIndex(v => v != null)))) * STEP;
            const d = dS != null ? dS : Math.max(d0, Math.min(both + 6, endC - 4), endC - N);   // never before the other lane exists (a pocket shorter than 2 s of driving: judged 6 m into it)
            const arrows = ok.flatMap(l => l._A.map(q => nearest(r, q, d0, d1)).filter(q => q[1] < 12).map(q => q[0])).sort((p, q) => p - q)[0] ?? null;
            const kd = Math.round((d - d0) / STEP), ord = mine.filter(l => l.x[kd] != null).sort((p, q) => p.x[kd] - q.x[kd]), nm = l => { const i = ord.indexOf(l), n2 = ord.length; return i < 0 ? null : n2 === 1 ? 'only' : i === 0 ? 'left' : i === n2 - 1 ? 'right' : n2 === 3 ? 'middle' : ['', 'second', 'third', 'fourth'][i] || (i + 1) + 'th'; };   // four lanes and more: counted from the left
            const names = [...new Set(ok.slice().sort((p, q) => p.x[kd] - q.x[kd]).map(nm).filter(Boolean))];
            const oth = mine.filter(l => !ok.includes(l) && l.x[kd] != null)[0] || mine.find(l => !ok.includes(l)), oe = oth && S.exits[(oth.to || [])[0]];
            // stay = the required lane is the one I am in anyway (it exists before the other lane opens): the hint is "stay", not "move"
            const stay = firstI < Math.min(...mine.filter(l => !ok.includes(l)).map(l => l.x.findIndex(v => v != null)));   // strictly earlier: where all lanes exist from the start of the pass it is a choice ("left lane for …"), not "stay"
            req = { lanes: ok.map(l => l.id), name: (names.length > 2 ? names.slice(0, -1).join(', ') + ' or ' + names.at(-1) : names.join(' or ')) || 'marked', label: e.label || k, exit: k, stay, split: d0 + Math.max(firstI, Math.min(...mine.filter(l => !ok.includes(l)).map(l => l.x.findIndex(v => v != null)))) * STEP /* from here both a required and another lane exist */, other: oth ? { name: nm(oth) || 'other', label: oe ? oe.label : (oth.arrows ? oth.arrows + ' turns' : 'elsewhere') } : null, d, by: dS != null ? 'solid' : 'speed', open, arrows, end, hint: Math.max(0, Math.round(stay && oth ? Math.max(d - Math.max(100, 7 * v), d0 + oth.x.findIndex(v => v != null) * STEP - 40) : d - Math.max(100, 7 * v))) /* 7 s (>= 100 m) before the decision point; a 'stay' hint only when the other lane is about to open */, step: step ? { d: Math.round(step.d), type: step.type, mod: step.mod || '' } : null }; } } }
      // recommended car centre: the required lane from where it exists (blended in over 20 m), before that / otherwise the rightmost through lane of mine
      const thr = mine.filter(l => l.kind === 'through'), base = i => { const c = (thr.length ? thr : mine).filter(l => l.x[i] != null).sort((p, q) => q.x[i] - p.x[i])[0]; return c ? c.x[i] : null; };
      const wantL = req ? mine.filter(l => req.lanes.includes(l.id)) : [], lastOf = l => l.x.findLastIndex(v => v != null);
      // of several required lanes the one nearest the lane I am in anyway (the rightmost through lane), not simply the longest: no needless lane change
      const want = req ? wantL.sort((p, q) => (lastOf(q) >= (req.d - d0) / STEP ? 1 : 0) - (lastOf(p) >= (req.d - d0) / STEP ? 1 : 0) || (thr.includes(q) ? 1 : 0) - (thr.includes(p) ? 1 : 0) || q.x[lastOf(q)] - p.x[lastOf(p)])[0] : null;
      // the path moves over where the lane opens, but not before the heads-up (a long multi-lane road: no 300 m in the left lane), over 20 m (2.5 s on fast roads)
      const w0 = want ? Math.max(want.x.findIndex(v => v != null), Math.min(Math.round((req.hint - d0) / STEP), Math.round((req.d - d0) / STEP) - 20)) : -1, BL = Math.max(20, limitAt(r, d0 + 10) >= 80 ? 2.5 * limitAt(r, d0 + 10) / 3.6 : 0);
      const path = F.map((_, i) => { const b = base(i); if (!want || i < w0) return b; const x = want.x[i]; if (x == null) return null; const t = sstep((i - w0) * STEP / BL); return b == null ? x : b + (x - b) * t; });
      // a lane of mine that leads elsewhere must not be the path after the choice: where the path is null past the required lane, hold the last value
      for (let i = 1; i < path.length; i++) if (path[i] == null && path[i - 1] != null && want && i > w0) path[i] = path[i - 1];
      const pass = { s: S.s.id, d0, d1, lanes: lanes.map(l => ({ id: l.id, kind: l.kind, dir: l.dir, w: l.w, arrows: l.arrows, x: l.x.map(r2) })), solid, path: path.map(r2), req };
      list.push(pass);
      if (!only || only === S.s.id) rows.push({ r: r.id, pass, mine, warn, shift, lim: limitAt(r, d0 + 10) }); } }
  list.sort((a, b) => a.d0 - b.d0); if (list.length) out.routes[r.id] = list; }
writeFileSync(OUT, JSON.stringify(out));
const f1 = v => v == null ? '  - ' : (v >= 0 ? '+' : '') + v.toFixed(1);
console.log('site            route           d0-d1          lanes at the decision point (app frame = after the centre shift: centre m right of the line, width)        required / decide at');
for (const { r, pass: p, mine, warn, shift } of rows) { const dq = p.req ? p.req.d : Math.round((p.d0 + p.d1) / 2), k = Math.round((dq - p.d0) / STEP), sh = shift(dq);
  const ls = p.lanes.filter(l => l.x[k] != null).sort((a, b) => a.x[k] - b.x[k]).map(l => `${l.id}${l.dir > 0 ? '→' : l.dir < 0 ? '←' : '▨'}${l.kind === 'through' ? '' : '(' + l.kind + ')'} ${f1(l.x[k] - sh)}/${l.w}${l.arrows ? ' [' + l.arrows + ']' : ''}`).join(' · ');
  console.log(p.s.padEnd(15), r.padEnd(15), (p.d0 + '-' + p.d1).padEnd(14), ls, '\n' + ' '.repeat(46) + (p.req ? `REQUIRED ${p.req.lanes.join('/')} (${p.req.name} lane → ${p.req.label}) decide by d=${p.req.d} (${p.req.by}), hint at ${p.req.hint}, lane opens ${p.req.open}, first arrow ${p.req.arrows ?? '-'}, ends ${p.req.end}, step ${p.req.step ? p.req.step.d + ' ' + p.req.step.type + ' ' + p.req.step.mod : '-'}` : 'no lane choice') + ` · path ${f1(p.path[k] != null ? p.path[k] - sh : null)} · shift here ${f1(sh)}` + (warn.length ? '  !! ' + warn.join('; ') : '')); }
for (const s of DATA.sites) if (!BUILT(s)) console.log('NOT BUILT (status ' + s.status + '):', s.id, '—', s.name);
console.log(`${OUT}: ${Object.values(out.routes).reduce((s, l) => s + l.length, 0)} passes of ${sites.length} sites on ${Object.keys(out.routes).length} routes, ${(JSON.stringify(out).length / 1024).toFixed(0)} kB`);

// ---------- --osm: the "to survey" list from the road graph ----------
if (has('--osm')) { const { expandGraph, prepRoad } = await import('../3d/next/build.js'); const G = expandGraph(JSON.parse(readFileSync(ROOT + '3d/next/graph.json'))), OX = G.origin.E, ON = G.origin.N;
  const roads = G.roads.map(r => prepRoad(r)).filter(r => !r.skip && r.s && r.drive), cell = new Map(); roads.forEach((r, i) => { for (const s of r.s) { const k = Math.floor(s.x / 20) + ':' + Math.floor(s.z / 20); if (!cell.has(k)) cell.set(k, new Set()); cell.get(k).add(i); } });
  const seen = new Map(), flush = (r, c) => { const e = seen.get(c.key) || { ...c, passes: [] }; const cov = (out.routes[r.id] || []).some(p => p.d0 <= c.d1 && p.d1 >= c.d0); e.passes.push(`${r.id}:${c.d0}-${c.d1}${cov ? '✓' : ''}`); e.cov = e.cov || cov; if (!e.p) e.p = pointAt(r, (c.d0 + c.d1) / 2); seen.set(c.key, e); };
  for (const r0 of ROUTES) { const r = route(r0.id); let cur = null;
    for (let d = 0; d <= r._len; d += 5) { const a = at(r, d), b = at(r, Math.min(r._len, d + 3)), p = [a[0] - OX, -(a[1] - ON)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, tx = (b[0] - a[0]) / l, tz = -(b[1] - a[1]) / l; let best = null, bd = 8, fw = 0;
      for (let ca = -1; ca <= 1; ca++) for (let cb = -1; cb <= 1; cb++) for (const ri of cell.get((Math.floor(p[0] / 20) + ca) + ':' + (Math.floor(p[1] / 20) + cb)) || []) { const w = roads[ri]; for (const s of w.s) { const dd = Math.hypot(s.x - p[0], s.z - p[1]); if (dd > 8) continue; const dot = s.tx * tx + s.tz * tz, al = Math.abs(dot); if (al < .8) continue; const sc = dd + (1 - al) * 12; if (sc < bd) { bd = sc; best = w; fw = dot; } } }
      const t = best ? best.t || {} : {}, key = best ? best.id + (fw > 0 ? 'F' : 'B') : null, tl = t['turn:lanes'] || (fw > 0 ? t['turn:lanes:forward'] : t['turn:lanes:backward']) || '', mw = /motorway$/.test(t.highway || ''), hit = best && (tl || (+t.lanes >= 3 && !mw)) && !(mw && !/left|right/.test(tl.replace(/merge_to_\w+/g, '')));
      if (hit && cur && cur.key === key) cur.d1 = d; else { if (cur) flush(r, cur); cur = hit ? { key, d0: d, d1: d, t, tl } : null; } }
    if (cur) flush(r, cur); }
  console.log('\nOSM lane tags under the routes (✓ = inside a surveyed pass):');
  for (const e of seen.values()) console.log(e.cov ? 'SURVEYED ' : 'to survey', ('way ' + e.key).padEnd(16), (e.t.highway || '').padEnd(14), 'lanes=' + (e.t.lanes || '?'), e.t.oneway ? 'oneway' : 'two-way', e.tl ? 'turn=' + e.tl : '', '|', e.t.name || e.t.ref || '', '|', e.p.map(x => x.toFixed(5)).join(','), '|', e.passes.join(' ')); }
