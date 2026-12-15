// Does the next version's own junction analysis (3d/next/aware.js: F2 panel, drawn signs) agree with the reviewed inventory 3d/pr-junctions.json?
// Same glue as `node tools/next-check.mjs aware` (graph.json + routes.js + the inventory as route.junctions), then every inventory pass that is not a plain
// generator 'main' (or: only the passes listed in a before-file; or EVERY pass with --all) is looked up among aware's junction facts and the two readings are compared.
//   node tools/pr-aware-compare.mjs [before.json] [--all] [--quiet]
//       before.json = an older pr-junctions.json: only the passes whose status differs from it are listed;  --quiet prints only the disagreements and the totals
// Reading: 'AGREE' / 'DISAGREE' + what aware tells the learner (title, the arms he must yield to). Read-only, writes nothing.
// What counts as agreeing (the inventory is the authority):
//   main     no own sign / exit, no arm to yield to except oncoming traffic when turning left, not titled priorité de droite / unclear
//   pr       a 'pr' fact with at least one arm to yield to on the right (or oncoming on a left turn), no own sign
//   pr_left  no own sign, nothing to yield to at all, not titled 'unclear'
//   likely   an unsigned junction (pr or 'main?': tips only) or no fact
//   unclear  the neutral fact 'unclear': no own sign, no arm to yield to   (or, for the neighbour node of a merged record, pr with nothing on the right)
//   yield    the learner's own sign is the inventory's (own stop / give_way) and it is DRAWN on his arm (a sign + a line / teeth of the analysis stand there)
// and for every status: each inventory arm that gives way by a sign (yields 'STOP …' / 'give-way …') has a sign on the matching arm of the fact ("arm sign missing").
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { ROOT, loadRoutes, lv95 } from './next-bake-src.mjs';
import { expandGraph, prepRoad } from '../3d/next/build.js';
const root = ROOT.replace(/\/$/, ''), G = expandGraph(JSON.parse(readFileSync(root + '/3d/next/graph.json'))), PRJ = JSON.parse(readFileSync(root + '/3d/pr-junctions.json'));
const ARGS = process.argv.slice(2), ALL = ARGS.includes('--all'), QUIET = ARGS.includes('--quiet'), BEF = ARGS.find(a => !a.startsWith('--')), OLD = BEF ? JSON.parse(readFileSync(BEF, 'utf8')).routes : null;
const { analyse, handover } = await import(process.env.AWARE ? pathToFileURL(process.env.AWARE).href : '../3d/next/aware.js');   // AWARE=<another copy of aware.js>: compare that one (before / after)
const roadList = G.roads.map(prepRoad).filter(r => !r.skip), blds = []; for (let i = 0; i < G.blds.length; i += 2) blds.push({ cx: G.blds[i] / 10, cz: G.blds[i + 1] / 10 });
const B = { roadList, blds, hRoad: () => 500 }, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
const makePath = P => { const Qp = [P[0]]; for (let i = 1; i < P.length - 1; i++) { const a = P[i - 1], b = P[i], c = P[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]); if (la < .01 || lc < .01) continue; const r = Math.min(9, la * .48, lc * .48), p0 = [b[0] + (a[0] - b[0]) * r / la, b[1] + (a[1] - b[1]) * r / la], p2 = [b[0] + (c[0] - b[0]) * r / lc, b[1] + (c[1] - b[1]) * r / lc];
    for (let k = 0; k <= 8; k++) { const t = k / 8, u = 1 - t; Qp.push([u * u * p0[0] + 2 * u * t * b[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * b[1] + t * t * p2[1]]); } }
  Qp.push(P[P.length - 1]); const R = []; let acc = 0, a = Qp[0]; R.push(a); for (let i = 1; i < Qp.length; i++) { const b = Qp[i]; let l = Math.hypot(b[0] - a[0], b[1] - a[1]); while (acc + l >= 1) { const t = (1 - acc) / l; a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; R.push(a); l = Math.hypot(b[0] - a[0], b[1] - a[1]); acc = 0; } acc += l; a = b; } return R; };
let agree = 0, dis = 0; const by = {}, rel = (a, b) => ((a - b + 540) % 360) - 180;
for (const r of loadRoutes()) { const toL = q => { const p = lv95(q[0], q[1]); return [p[0] - G.origin.E, -(p[1] - G.origin.N)]; }, line = r.line.map(toL), cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const atD = d => { let i = 1; while (i < cum.length - 1 && cum[i] < d) i++; const f = clamp((d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), 0, 1); return [lerp(line[i - 1][0], line[i][0], f), lerp(line[i - 1][1], line[i][1], f)]; };
  const inv = PRJ.routes[r.id] || [], old = OLD ? new Map((OLD[r.id] || []).map(J => [J.node + '@' + J.d, J.status])) : null;
  const pick = ALL ? inv : OLD ? inv.filter(J => old.get(J.node + '@' + J.d) !== J.status) : inv.filter(J => J.status !== 'main' || /review 2/.test(J.evidence.join(' ')));
  if (!pick.length) continue;
  const route = { id: r.id, name: r.name, line, speed: (r.speed || []).map(x => ({ ...x, p: atD(x.d) })), labels: (r.labels || []).map(x => ({ ...x, p: atD(x.d) })), steps: (r.steps || []).map(x => ({ ...x, p: x.loc ? toL(x.loc) : null })), junctions: inv.map(x => ({ ...x, p: toL([x.lon, x.lat]) })) };
  const path = makePath(line); route.h = Float32Array.from(path, () => 500);
  const AW = analyse({ ...G, route }, B, path), facts = AW.route.filter(f => f.type === 'junction' || f.type === 'roundabout');
  for (const J of pick) { const p = toL([J.lon, J.lat]), near = facts.filter(f => Math.hypot(f.p[0] - p[0], f.p[1] - p[1]) < 12 && Math.abs(f.s - J.d) < 80).sort((a, b) => Math.abs(a.s - J.d) - Math.abs(b.s - J.d)), here = near.filter(f => Math.hypot(f.p[0] - p[0], f.p[1] - p[1]) < 2),
      f = near.find(f => f.inv === J.id) || here[0] || (J.status === 'main' ? null : near[0]);   // the fact of this pass; else the fact at this very node; a 'main' pass may have none (nothing to decide, or folded into its neighbour's fact)
    const yl = f && f.arms ? f.arms.filter(a => a.role === 'yield') : [], own = f && f.meIn && (f.meIn.sign || (f.sub === 'exit' && 'minor/exit')), yR = yl.filter(a => a.side === 'right' || a.side === 'ahead');
    const says = !f ? 'no fact (nothing to decide)' : `${f.sub || f.type} "${f.title}"` + (own ? ' [own ' + own + ']' : '') + (yl.length ? ' yield to: ' + yl.map(a => a.side + (a.name ? ' ' + a.name : '')).join(', ') : ' yield to nobody');
    const notes = [];
    // the learner's own sign must also be drawn: a sign of that type and its line / teeth within 12 m of the junction, on his side of it
    if (J.status === 'yield' && f) { const want = J.own === 'stop' ? 'stop' : 'giveway', t = [Math.sin(J.hIn * Math.PI / 180), -Math.cos(J.hIn * Math.PI / 180)], back = o => (f.p[0] - o.x) * t[0] + (f.p[1] - o.z) * t[1], nearMe = o => Math.hypot(o.x - f.p[0], o.z - f.p[1]) < 24 && back(o) > 1 && o.dir[0] * t[0] + o.dir[1] * t[1] > .6;
      if (own !== want) notes.push(`own sign is ${own || 'none'}, inventory says ${want}`); if (!AW.signs.some(o => o.types.includes(want) && nearMe(o))) notes.push(want + ' sign not drawn on the learner\'s arm'); if (!AW.markings.some(o => o.type === (want === 'stop' ? 'stopline' : 'teeth') && nearMe(o))) notes.push((want === 'stop' ? 'stop line' : 'teeth') + ' not drawn on the learner\'s arm'); }
    // the neighbour nodes of a merged record (parts) carry the same record: they must not say priorité de droite / unclear / own sign where the record says main
    if (J.status === 'main') for (const g of facts) if (g !== f && g.inv === J.id && (/^(pr|main\?|unclear|exit)$/.test(g.sub) || g.meIn.sign)) notes.push(`neighbour node at ${g.s} m says ${g.sub} "${g.title}"`);
    // every arm the inventory knows to give way by a sign (generator phrase 'STOP … / give-way …', or the reviewed arms aware.js lists: handover().arms[].gives)
    // must carry that sign in the fact AND have it drawn: a plate of that type on the arm, facing the traffic that comes out of it
    if (f && f.arms && (f.inv === J.id || f.inv === undefined)) { const H = handover ? handover({ ...J, p }).arms : J.arms.map(a => ({ b: J.hIn + a.rel, off: a.off, exit: a.exit, name: a.name, side: a.side, gives: /^STOP/.test(a.yields || '') ? 'stop' : /^give-way/.test(a.yields || '') ? 'giveway' : null }));
      for (const a of H) { if (a.off || a.exit || !/^(stop|giveway)$/.test(a.gives || '')) continue; const m = f.arms.filter(x => x !== f.meIn && Math.abs(rel(x.bearing, a.b)) < 30).sort((x, y) => Math.abs(rel(x.bearing, a.b)) - Math.abs(rel(y.bearing, a.b)))[0]; if (!m || !m.canEnter) continue;
        const u = [Math.sin(m.bearing * Math.PI / 180), -Math.cos(m.bearing * Math.PI / 180)], drawn = AW.signs.some(o => (o.types.includes('stop') || o.types.includes('giveway')) && Math.hypot(o.x - f.p[0], o.z - f.p[1]) < 50 && (o.x - f.p[0]) * u[0] + (o.z - f.p[1]) * u[1] > 1 && -(o.dir[0] * u[0] + o.dir[1] * u[1]) > .5);
        if (!m.sign) notes.push(`arm sign missing (${a.side} ${a.name || 'unnamed'}: ${a.gives})`); else if (!drawn) notes.push(`arm sign not drawn (${a.side} ${a.name || 'unnamed'}: ${a.gives})`); } }
    const ok = !notes.length && (J.status === 'main' ? !own && !yl.some(a => a.side !== 'ahead') && !(f && /^(pr|main\?|unclear)$/.test(f.sub))
      : J.status === 'pr' ? !!f && !own && yR.length > 0 && f.sub === 'pr'
      : J.status === 'pr_left' ? !own && !yl.length && !(f && f.sub === 'unclear')
      : J.status === 'likely' ? !own && (!f || /^(pr|main\?)$/.test(f.sub))
      : J.status === 'unclear' ? !!f && !own && !yl.length && (f.sub === 'unclear' || (f.sub === 'pr' && near.some(g => g.sub === 'unclear')))
      : J.status === 'yield' ? !!own
      : false);
    ok ? agree++ : dis++; (by[J.status] = by[J.status] || [0, 0])[ok ? 0 : 1]++; if (!ok || !QUIET) console.log(`${ok ? 'AGREE   ' : 'DISAGREE'} ${J.id.padEnd(20)} ${String(J.node).padEnd(12)} ${J.status.padEnd(8)} | next: ${says}${notes.length ? ' | ' + notes.join('; ') : ''}`); } }
console.log(Object.entries(by).map(([k, v]) => `${k} ${v[0]}/${v[0] + v[1]}`).join(', '));
console.log(agree, 'agree,', dis, 'disagree');
