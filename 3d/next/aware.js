// Traffic awareness: reads the baked map (OSM ways, nodes, tags + the route's verified notes) and works out every traffic
// situation it can recognise: who has priority at each junction and why, roundabouts, crossings, limits and zones, one-ways,
// bus stops, schools, bends, gradients, narrow stretches, cycle lanes, car-park exits, the route's own manoeuvres.
// Pure data in, pure data out (no drawing): { features, route, signs, markings, junctions, limitAt, roadAt, counts }.
// Every item carries src (where the fact comes from) and conf (0..1), so the display can say "mapped", "verified" or "inferred".

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const brg = (dx, dz) => (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360;            // compass bearing of a vector (north = -z)
const rel = (a, b) => ((a - b + 540) % 360) - 180;                                    // signed difference a - b in (-180, 180]
const RANK = { motorway: 6, trunk: 5, primary: 5, secondary: 4, tertiary: 3, motorway_link: 4, trunk_link: 4, primary_link: 4, secondary_link: 3, tertiary_link: 2, unclassified: 2, residential: 2, living_street: 1, pedestrian: 0, service: 0, track: 0, raceway: 0 };
const NICE = { motorway: 'motorway', trunk: 'expressway', motorway_link: 'motorway slip road', trunk_link: 'slip road', primary_link: 'slip road', secondary_link: 'link road', tertiary_link: 'link road', primary: 'main road', secondary: 'main road', tertiary: 'through road', unclassified: 'minor road', residential: 'residential street', living_street: 'zone de rencontre', service: 'access / car park', track: 'farm track', raceway: 'TCS track', pedestrian: 'pedestrian street' };
const SIDE = a => Math.abs(a) < 28 ? 'ahead' : Math.abs(a) > 152 ? 'behind' : a > 0 ? 'right' : 'left';


// ---- the reviewed junction inventory (3d/pr-junctions.json, tools/pr-junctions.mjs) as this analysis wants it ------------------------------------
// One record per route PASS (the same node driven twice, or in the other direction, has another record). handover() turns a raw inventory record
// into the small machine-readable form used below; main.js calls it for the route it hands over, analyse() calls it again for records that still
// arrive raw (tools/next-check.mjs, the baked start route), so every caller reads the inventory the same way.
//   status  main | pr | pr_left | likely | unclear | yield        own  'stop' | 'giveway' (status yield: the sign on the LEARNER's arm)
//   seen    a Street View audit or the review looked at this pass (else the record is the generator's reading of OSM, which does not look at the learner's own arm)
//   arms[]  { b: compass bearing of the arm leaving the junction (hIn + rel), side, name, off (m after d: arm of a merged neighbour node), exit,
//             gives: why this arm gives way to everyone: 'stop' | 'giveway' (sign / teeth: drawn) | 'pavement' | 'access' | 'private' | 'oneway' | null }
// The inventory has no code for the reason an arm gives way: `yields` is one of a fixed set of generator phrases (classified by GIVES), and the
// arms settled by the review of 2026-12-15 (data/pr-overrides.json) say it only in their prose `why`. REVIEWED is that prose read by hand, per
// junction node: [compass bearing of the arm, reason]. It belongs in data/pr-overrides.json (and from there in arms[].gives of the inventory).
const GIVES = y => !y ? null : /^STOP/.test(y) ? 'stop' : /^give-way/.test(y) ? 'giveway' : /^one-way/.test(y) ? 'oneway' : /kerb/.test(y) ? 'pavement' : /^private/.test(y) ? 'private' : 'access';
const REVIEWED = { 316395645: [[18, 'pavement']], 278221506: [[115, 'pavement']], 12395568489: [[274, 'pavement']], 2314086937: [[6, 'stop']], 2321628701: [[199, 'access']], 1183087716: [[14, 'giveway']], 2653693691: [[345, 'access']],
  305747509: [[86, 'pavement']], 335560545: [[350, 'stop']], 278988206: [[67, 'giveway']], 319065210: [[299, 'pavement']], 1204829086: [[305, 'access']], 309734865: [[28, 'giveway']], 3956250445: [[142, 'pavement']], 2315556876: [[6, 'stop']],
  278221507: [[301, 'pavement']], 331233312: [[27, 'stop']], 271330471: [[25, 'giveway'], [218, 'pavement']], 10181510472: [[21, 'giveway'], [217, 'pavement']], 245441823: [[211, 'giveway']], 279097003: [[29, 'giveway']], 6341771879: [[59, 'pavement']],
  2269527944: [[22, 'stop']], 10103659200: [[26, 'stop']], 274222526: [[148, 'stop']], 332062487: [[260, 'giveway']], 1946267117: [[231, 'giveway']] };
export function handover(x) { if (x.pass) return x; const rv = REVIEWED[x.node] || [];
  return { pass: 1, id: x.id || null, d: x.d, node: x.node, name: x.name, status: x.status, conf: x.conf, turn: x.turn, zone30: x.zone30, own: x.status === 'yield' ? (x.own === 'stop' ? 'stop' : 'giveway') : null, hIn: x.hIn, parts: x.parts || null, short: x.short || null, hint: x.hint || null, evidence: x.evidence || [], p: x.p, seen: x.audit != null || (x.evidence || []).some(e => /^review 2/.test(e)),
    arms: (x.arms || []).map(a => { const b = ((x.hIn + a.rel) % 360 + 360) % 360, r = a.exit ? null : rv.find(q => Math.abs(rel(q[0], b)) < 30), g = GIVES(a.yields); return { b, side: a.side, name: a.name || '', off: a.off || 0, exit: !!a.exit, gives: r && (!g || g === 'access') ? r[1] : g, from: r && (!g || g === 'access') ? 'review' : /Street View/.test(a.yields || '') ? 'audit' : g ? 'osm' : null }; }) }; }

export function analyse(W, B, path) {
  const roads = B.roadList.filter(r => r.kind === 0 || r.k === 'track'), features = [], signs = [], markings = [];
  const F = o => { o.id = features.length; features.push(o); return o; };

  // ---- the route as a search structure -----------------------------------------------------------------------------
  const PH = new Map(), pk = (x, z) => Math.floor(x / 12) + ':' + Math.floor(z / 12);
  path.forEach((p, i) => { const k = pk(p[0], p[1]); if (!PH.has(k)) PH.set(k, []); PH.get(k).push(i); });
  const project = (x, z, max = 30) => { const cx = Math.floor(x / 12), cz = Math.floor(z / 12), n = Math.ceil(max / 12); let bi = -1, bd = max;
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const i of PH.get((cx + a) + ':' + (cz + b)) || []) { const d = Math.hypot(path[i][0] - x, path[i][1] - z); if (d < bd) { bd = d; bi = i; } }
    return bi < 0 ? null : { s: bi, dist: bd }; };
  // A full route can pass the same place more than once (out and back, loops). projectAll: every passage within max metres;
  // projectAt: the passage nearest to a known distance along the route (the route's own lists carry d)
  const projectAll = (x, z, max = 30) => { const cx = Math.floor(x / 12), cz = Math.floor(z / 12), n = Math.ceil(max / 12), I = [];
    for (let a = -n; a <= n; a++) for (let b = -n; b <= n; b++) for (const i of PH.get((cx + a) + ':' + (cz + b)) || []) { const d = Math.hypot(path[i][0] - x, path[i][1] - z); if (d < max) I.push([i, d]); }
    I.sort((a, b) => a[0] - b[0]); const out = []; let cur = null, lastI = -1e9; for (const [i, d] of I) { if (i - lastI > Math.max(30, max * 3)) out.push(cur = { s: i, dist: d }); else if (d < cur.dist) { cur.s = i; cur.dist = d; } lastI = i; } return out; };
  const projectAt = (x, z, max, d) => { const A = projectAll(x, z, max); if (!A.length) return null; return d == null ? A.reduce((b, a) => a.dist < b.dist ? a : b) : A.reduce((b, a) => Math.abs(a.s - d) < Math.abs(b.s - d) ? a : b); };
  const tan = s => { const a = path[clamp(Math.round(s) - 4, 0, path.length - 1)], b = path[clamp(Math.round(s) + 4, 0, path.length - 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const head = s => { const t = tan(s); return brg(t[0], t[1]); };
  const LEN = path.length - 1;
  const hP = W.route.h ? s => W.route.h[s] : s => B.hRoad(path[s][0], path[s][1]);   // road height along the route: baked per-route heights when given (tiles need not be loaded), else the loaded world

  // ---- which road is under each metre of the route -----------------------------------------------------------------
  const RH = new Map(), rk = (x, z) => Math.floor(x / 10) + ':' + Math.floor(z / 10);
  roads.forEach((r, ri) => r.s.forEach((q, i) => { const k = rk(q.x, q.z); if (!RH.has(k)) RH.set(k, []); RH.get(k).push([q.x, q.z, ri, i]); }));
  const nearestRoad = (x, z, hdg) => { const cx = Math.floor(x / 10), cz = Math.floor(z / 10); let best = null, bd = 1e9;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const q of RH.get((cx + a) + ':' + (cz + b)) || []) { const r = roads[q[2]], sm = r.s[q[3]]; let d = Math.hypot(q[0] - x, q[1] - z);
      if (hdg != null) { const al = Math.abs(rel(brg(sm.tx, sm.tz), hdg)); d += Math.min(al, 180 - al) * .12; } if (d < bd) { bd = d; best = { r, i: q[3], d: Math.hypot(q[0] - x, q[1] - z) }; } }
    return best; };
  const roadAtS = []; for (let s = 0; s <= LEN; s++) { const n = nearestRoad(path[s][0], path[s][1], head(s)); roadAtS.push(n && n.d < 6 ? n.r : (roadAtS[s - 1] || null)); }
  const roadAt = s => roadAtS[clamp(Math.round(s), 0, LEN)];
  const sameDir = (r, s) => { const n = nearestRoad(path[s][0], path[s][1], head(s)); if (!n) return true; const q = r.s[Math.min(n.i, r.s.length - 1)]; return Math.abs(rel(brg(q.tx, q.tz), head(s))) < 90; };

  // ---- graph: nodes shared by ways ---------------------------------------------------------------------------------
  const N = new Map();
  for (const r of roads) r.n.forEach((id, i) => { if (!N.has(id)) N.set(id, { id, p: r.p[i], ways: [] }); N.get(id).ways.push({ r, i }); });
  const TN = new Map(); for (const n of W.nodes) TN.set(n.id, n);
  const along = (r, i, dir, dist) => { let acc = 0, a = r.p[i], j = i; const pts = [a];   // polyline leaving node i of way r in direction dir, up to dist metres
    while (true) { const k = j + dir; if (k < 0 || k >= r.p.length) break; const b = r.p[k], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (acc + l >= dist) { const f = (dist - acc) / (l || 1); pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); acc = dist; break; } acc += l; pts.push(b); a = b; j = k; }
    return { pts, len: acc }; };
  const degree = id => { const n = N.get(id); if (!n) return 0; let d = 0; for (const w of n.ways) d += (w.i > 0 ? 1 : 0) + (w.i < w.r.p.length - 1 ? 1 : 0); return d; };
  const speedOf = r => { const m = r.t.maxspeed; return m && /^\d+$/.test(m) ? +m : m === 'CH:rural' ? 80 : m === 'CH:urban' ? 50 : r.k === 'living_street' ? 20 : null; };
  const priv = r => /^(private|no|customers|delivery|permit|destination)$/.test(r.t.access || '') || /^(private|no)$/.test(r.t.motor_vehicle || '');
  const mkArm = (n, w, dir) => { const r = w.r, seg = along(r, w.i, dir, 14), e = seg.pts[seg.pts.length - 1];
    const a = { r, i: w.i, dir, bearing: brg(e[0] - n.p[0], e[1] - n.p[1]), k: r.k, name: r.name || '', rank: RANK[r.k] ?? 0, rb: !!r.rb, w: r.w,
      canEnter: !(r.oneway && dir === 1), canExit: !(r.oneway && dir === -1), speed: speedOf(r), minor: /^(service|track|raceway|pedestrian)$/.test(r.k), living: r.k === 'living_street', priv: priv(r), sign: null, signNode: null, line: along(r, w.i, dir, 34).pts };
    // a STOP / give-way node on this arm, facing the junction
    let acc = 0; for (let j = w.i + dir, prev = r.p[w.i]; j >= 0 && j < r.p.length && acc < 45; j += dir) { acc += Math.hypot(r.p[j][0] - prev[0], r.p[j][1] - prev[1]); prev = r.p[j]; const t = TN.get(r.n[j]);
      if (t && /^(stop|give_way)$/.test(t.t.highway || '')) { const dtag = t.t.direction; if (!dtag || (dtag === 'backward') === (dir === 1) || !/^(forward|backward)$/.test(dtag)) { a.sign = t.t.highway === 'stop' ? 'stop' : 'giveway'; a.signNode = t; a.signAt = { x: r.p[j][0], z: r.p[j][1], dist: acc }; } break; }
      if (degree(r.n[j]) >= 3 && acc > 4) break; }
    return a; };
  const junctions = [], jById = new Map();
  for (const n of N.values()) { const arms = []; for (const w of n.ways) { if (w.i > 0) arms.push(mkArm(n, w, -1)); if (w.i < w.r.p.length - 1) arms.push(mkArm(n, w, 1)); }
    if (arms.length < 3) continue; const tn = TN.get(n.id), mini = tn && tn.t.highway === 'mini_roundabout', sig = tn && tn.t.highway === 'traffic_signals';
    if (arms.every(a => a.minor) && !mini) continue;                                  // car-park internals
    const j = { node: n.id, p: n.p, arms, mini, name: [...new Set(arms.map(a => a.name).filter(Boolean))].join(' / ') };
    const signed = arms.filter(a => a.sign), minors = arms.filter(a => !a.sign && (a.minor || a.priv)), equals = arms.filter(a => !a.sign && !a.minor && !a.priv && !a.rb);
    if (mini || arms.some(a => a.rb)) { j.type = 'roundabout'; j.conf = .95; j.why = ['mapped as a roundabout (OSM)']; }
    else if (sig) { j.type = 'signals'; j.conf = .95; j.why = ['traffic signals mapped (OSM)']; }
    else if (signed.length) { j.type = 'signed'; j.conf = .9; j.why = signed.map(a => `${a.sign === 'stop' ? 'STOP' : 'give-way'} mapped on ${a.name || NICE[a.k]} (OSM)`); }
    else if (!minors.length && equals.filter(a => a.canEnter).length <= 2) { j.type = 'split'; j.conf = .9; j.why = ['the carriageway only divides or merges here']; }
    else if (equals.length <= 2) { j.type = 'minor'; j.conf = .85; j.why = [...new Set(minors.map(a => `${a.name || NICE[a.k]} is ${a.priv ? 'a private access' : NICE[a.k]}: whoever comes out of it gives way to everyone (OCR art. 15 al. 3)`))]; }
    else { const sp = equals.map(a => a.speed), z30 = sp.every(v => v != null && v <= 30), rk2 = equals.map(a => a.rank), spread = Math.max(...rk2) - Math.min(...rk2), liv = equals.some(a => a.living);
      if (liv && equals.filter(a => !a.living).length >= 2) { j.type = 'minor'; j.conf = .7; j.why = ['the side street is a zone de rencontre (20): leaving it you give way']; equals.filter(a => a.living).forEach(a => a.minor = true); }
      else if (z30) { j.type = 'pr'; j.conf = .85; j.why = ['no STOP or give-way mapped on any arm', 'all arms are in a 30 zone: zones 30 have priorité de droite unless signed']; }
      else if (spread >= 2) { j.type = 'main?'; j.conf = .5; j.why = ['no STOP or give-way mapped on any arm', `a ${NICE[equals.find(a => a.rank === Math.max(...rk2)).k]} meets a ${NICE[equals.find(a => a.rank === Math.min(...rk2)).k]}: the big road usually has priority here, but without a sign it is priorité de droite — look for the give-way triangle or teeth on the side road`]; }
      else { j.type = 'pr'; j.conf = .7; j.why = ['no STOP or give-way mapped on any arm', 'roads of equal rank: priorité de droite']; } }
    junctions.push(j); jById.set(n.id, j); }

  // ---- roundabouts as rings ----------------------------------------------------------------------------------------
  const rings = []; { const rbWays = roads.filter(r => r.rb), seen = new Set();
    for (const r0 of rbWays) { if (seen.has(r0)) continue; const comp = [], st = [r0]; seen.add(r0); while (st.length) { const r = st.pop(); comp.push(r); for (const id of r.n) for (const w of N.get(id).ways) if (w.r.rb && !seen.has(w.r)) { seen.add(w.r); st.push(w.r); } }
      const ids = new Set(comp.flatMap(r => r.n)), pts = [...ids].map(id => N.get(id).p), cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cz = pts.reduce((a, p) => a + p[1], 0) / pts.length, rad = pts.reduce((a, p) => a + Math.hypot(p[0] - cx, p[1] - cz), 0) / pts.length;
      const arms = []; for (const id of ids) { const j = jById.get(id); if (j) { j.ring = rings.length; for (const a of j.arms) if (!a.rb) arms.push({ ...a, node: id, at: j.p }); } }
      rings.push({ ids, c: [cx, cz], rad, arms, name: [...new Set(arms.map(a => a.name).filter(Boolean))].join(' / ') }); } }

  // ---- helpers for placing things beside the road ------------------------------------------------------------------
  const sideOf = (x, z, t, off) => [x - t[1] * off, z + t[0] * off];                    // off metres to the right of travel direction t
  const addSign = (types, text, x, z, t, hw, src) => { const p = sideOf(x, z, t, hw + .8); signs.push({ types, text: text || types.map(() => ''), x: p[0], z: p[1], dir: t, src }); };
  const approach = a => { const p0 = a.line[Math.min(1, a.line.length - 1)], p1 = a.line[0], l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1; return [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l]; };   // travel direction into the junction along arm a
  const pointOn = (a, dist) => { let acc = 0; for (let i = 1; i < a.line.length; i++) { const p = a.line[i - 1], q = a.line[i], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (acc + l >= dist) { const f = (dist - acc) / (l || 1); return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]; } acc += l; } return a.line[a.line.length - 1]; };
  // how far back from the junction a sign (and its line) of arm a must stand so that the pole is not on the carriageway of another arm: the mapped
  // stop / give-way node is often only 2-3 m from the junction node, which is the MIDDLE of the road being joined (wide or skewed junctions)
  const distPL = (x, z, L) => { let m = 1e9; for (let i = 1; i < L.length; i++) { const p = L[i - 1], q = L[i], dx = q[0] - p[0], dz = q[1] - p[1], f = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / ((dx * dx + dz * dz) || 1))); m = Math.min(m, Math.hypot(x - p[0] - dx * f, z - p[1] - dz * f)); } return m; };
  const clearOf = (j, a, d0) => { const t = approach(a), room = d => { const c = pointOn(a, d), s = sideOf(c[0], c[1], t, a.w / 2 + .8); let m = 1e9; for (const b of j.arms) if (b !== a && b.r !== a.r) m = Math.min(m, distPL(s[0], s[1], b.line) - b.w / 2 - .9); return m; };
    let best = d0, bm = room(d0); for (let d = d0; d <= 22 && bm < 0; d += .5) { const m = room(d); if (m > bm) { bm = m; best = d; } } return best; };
  const laneMark = (type, a, dist) => { const t = approach(a), c = pointOn(a, dist), two = a.canEnter && a.canExit, lw = two ? a.w / 2 : a.w, p = two ? sideOf(c[0], c[1], t, a.w / 4) : c; markings.push({ type, x: p[0], z: p[1], dir: t, w: lw - .25 }); };
  const signedArms = new Set();
  for (const j of junctions) for (const a of j.arms) { if (!a.canEnter) continue;
    if (a.sign) { const t = approach(a), d = clearOf(j, a, Math.max(3.5, Math.min(a.signAt.dist, 9))), c = pointOn(a, d); addSign(j.type === 'roundabout' && a.sign === 'giveway' ? ['giveway', 'roundabout'] : [a.sign], null, c[0], c[1], t, a.w / 2, 'osm'); laneMark(a.sign === 'stop' ? 'stopline' : 'teeth', a, d - 1.2); if (a.sign === 'stop') laneMark('stoptext', a, d + 3.5); signedArms.add(a); }
    else if (j.type === 'roundabout' && !a.rb) { const t = approach(a), c = pointOn(a, 6); addSign(['giveway', 'roundabout'], null, c[0], c[1], t, a.w / 2, 'inferred'); laneMark('teeth', a, 4.5); } }
  // a STOP / give-way that only the reviewed inventory knows (Street View audit, review): sign + line / teeth on arm a, once, the pole clear of the other arms
  const invSigns = [], drawInv = (j, a, sign, rec, who) => { if (signedArms.has(a) || !a.canEnter || a.rb) return; const t = approach(a), d = clearOf(j, a, Math.max(5, 1.7 + Math.max(0, ...j.arms.filter(b => b !== a && b.r !== a.r).map(b => b.w / 2)))), c = pointOn(a, d), n0 = signs.length   /* the line 0.5 m outside the edge of the road joined (the node is its centre line) */, m0 = markings.length; addSign([sign], null, c[0], c[1], t, a.w / 2, 'route inventory'); laneMark(sign === 'stop' ? 'stopline' : 'teeth', a, d - 1.2); if (sign === 'stop') laneMark('stoptext', a, d + 3.5); signedArms.add(a);
    invSigns.push({ node: j.node, at: rec.id || rec.node + '@' + rec.d, sign, who, arm: a.name || NICE[a.k], back: d, signs: signs.slice(n0), markings: markings.slice(m0) }); };

  // ---- junctions the route drives through --------------------------------------------------------------------------
  // the inventory records of this route, keyed by PASS: each is projected onto the route at its own d, and a junction pass takes the record of its
  // node within 30 m of that place (was: one record per node, so both passes of a node driven twice shared the last one). A merged record
  // (parts: neighbour nodes < 28 m further on) also serves those neighbours, with the arms that carry their offset.
  const INV = (W.route.junctions || []).filter(v => v && v.p).map(handover), invAt = new Map(), route = [];
  for (const v of INV) { const pr = projectAt(v.p[0], v.p[1], 14, v.d); v.s = pr ? pr.s : null; if (pr) { if (!invAt.has(v.node)) invAt.set(v.node, []); invAt.get(v.node).push(v); } }
  const invFor = (j, s) => { let b = null; for (const v of invAt.get(j.node) || []) if (Math.abs(v.s - s) < 30 && (!b || Math.abs(v.s - s) < Math.abs(b.s - s))) b = v; if (b) return { v: b, arms: b.arms.filter(a => !a.off) };
    for (const v of INV) if (v.s != null && v.parts && Math.abs(v.s - s) < 34 && Math.hypot(v.p[0] - j.p[0], v.p[1] - j.p[1]) < 34) { const A = v.arms.filter(a => a.off && Math.abs(v.s + a.off - s) < 7); if (A.length && (!b || Math.abs(v.s - s) < Math.abs(b.v.s - s))) b = { v, arms: A }; } return b; };
  const ringDone = new Set(), ringLast = new Map();
  const onRoute = junctions.flatMap(j => projectAll(j.p[0], j.p[1], 4.5).map(pr => ({ j, pr }))).filter(o => o.pr.s > 3 && o.pr.s < LEN - 3).sort((a, b) => a.pr.s - b.pr.s);
  for (const { j, pr } of onRoute) { const s = pr.s, hin = head(s - 9), hout = head(s + 9);
    const arms = j.arms.map(a => ({ ...a, base: a, relIn: rel(a.bearing, hin), side: SIDE(rel(a.bearing, hin)) }));
    const meIn = arms.reduce((b, a) => Math.abs(rel(a.bearing, hin + 180)) < Math.abs(rel(b.bearing, hin + 180)) ? a : b), meOut = arms.filter(a => a !== meIn).reduce((b, a) => !b || Math.abs(rel(a.bearing, hout)) < Math.abs(rel(b.bearing, hout)) ? a : b, null);
    if (Math.abs(rel(meIn.bearing, hin + 180)) > 60 || !meOut || Math.abs(rel(meOut.bearing, hout)) > 60) continue;
    const turnA = rel(hout, hin), turn = Math.abs(turnA) < 28 ? 'straight' : turnA > 0 ? 'right' : 'left';
    if (j.ring != null || j.mini) { const key = j.ring != null ? 'r' + j.ring : 'm' + j.node; const pf = ringLast.get(key); if (pf && s - pf.sEnd < 90) { pf.sEnd = s; pf.exitArm = meOut.rb ? pf.exitArm : meOut; continue; } ringDone.add(key);   // the same passage through the ring; a full route may come back to this roundabout kilometres later: that is a new situation
      const ring = j.ring != null ? rings[j.ring] : { c: j.p, rad: 3, arms: j.arms.map(a => ({ ...a, at: j.p })), name: j.name };
      ringLast.set(key, F({ type: 'roundabout', cat: 'junction', ringKey: key, s, sEnd: s, p: j.p, ring, meIn, title: j.mini ? 'Mini-roundabout' : 'Roundabout (giratoire)', fr: 'Carrefour à sens giratoire', name: ring.name, conf: .95, src: 'osm',
        rule: 'Traffic already in the circle has priority: give way to vehicles coming from your LEFT. No indicator on entry; signal RIGHT just before your exit, after passing the exit before it. Check the right-hand blind spot for cyclists as you leave.', why: j.why })); route.push(ringLast.get(key)); continue; }
    const inv = invFor(j, s), v = inv && inv.v; let type = j.type, why = [...j.why], conf = j.conf, src = 'osm';
    // Where the inventory has a record for this pass it is the authority: the junction type, the learner's own sign, and which arms give way (and why)
    let own0 = false; if (v) { src = 'route inventory'; const t0 = type;
      for (const q of inv.arms) { let ba = null, be = 30; for (const a of arms) { if (a === meIn || a.inv) continue; const e = Math.abs(rel(a.bearing, q.b)); if (e < be) { be = e; ba = a; } } if (ba) ba.inv = q; }
      if (v.status === 'yield') { type = 'signed'; if (meIn.sign !== v.own) { meIn.sign = v.own; meIn.signNode = null; } drawInv(j, meIn.base, v.own, v, 'learner'); }
      else if (!v.seen && (meIn.sign || meIn.minor || meIn.priv)) own0 = true;   // an unreviewed record says nothing about the learner's own arm: the map's sign / private exit stands
      else { if (meIn.sign) why.push(`(a ${meIn.sign === 'stop' ? 'STOP' : 'give-way'} is mapped on your arm in OSM, but the reviewed inventory says it is not yours here)`); meIn.sign = null;
        type = v.status === 'unclear' ? 'unclear' : v.status === 'pr' || v.status === 'pr_left' ? 'pr' : v.status === 'likely' ? (type === 'pr' || type === 'main?' ? 'main?' : type) : /^(pr|main\?|unclear)$/.test(type) ? 'main' : type; }
      for (const a of arms) { const g = a.inv && a.inv.gives; if (a !== meIn && !a.sign && (g === 'stop' || g === 'giveway')) { a.sign = g; drawInv(j, a.base, g, v, 'side arm'); } }
      conf = type === t0 ? Math.max(conf, v.conf) : v.conf; why = [...new Set([...(type === t0 ? why : why.filter(w => !/priorité de droite|No STOP|no STOP/.test(w))), ...v.evidence])]; }
    // who gives way to whom, from where I come from
    const iYieldAll = v && !own0 ? v.status === 'yield' : meIn.sign || meIn.minor || meIn.priv; let prL = !!v && v.status === 'pr_left';
    const sub = a => a.sign || a.minor || a.priv || (a.inv && a.inv.gives && a.inv.gives !== 'oneway');   // this arm gives way to everyone
    for (const a of arms) { if (a === meIn) { a.role = 'me-in'; continue; } if (a === meOut) a.out = true;
      if (!a.canEnter || (a.inv && a.inv.gives === 'oneway')) { a.role = 'none'; a.note = 'one-way away from the junction: nothing comes out of it'; continue; }
      if (iYieldAll) { a.role = 'yield'; continue; }
      if (sub(a)) { a.role = 'yields'; continue; }
      // neutral (inventory 'unclear'): nobody is told to give way; only what is certain keeps its colour (my own road, a road on my left when I do not turn across it)
      if (type === 'unclear') { a.role = a === meOut && v.turn === 'straight' || (a === meOut || a.side === 'ahead') && turn === 'straight' ? 'equal' : a.side === 'left' && turn !== 'left' ? 'yields' : 'unclear'; continue; }
      if (type === 'pr' || type === 'main?') { const sd = v && a.inv && !a.inv.exit ? a.inv.side : a.side;   // the inventory's side of the arm (its sectors differ by 3 deg from SIDE)
        // the road I turn INTO is not "a road on my right": nothing that comes out of it crosses my right turn. pr_left: the review found nothing joining from the right
        if (a === meOut && a.side === 'right') { a.role = 'none'; a.note = 'the road you turn into'; }
        else if (prL) a.role = sd === 'left' ? 'yields' : sd === 'ahead' ? 'equal' : 'none';
        else if (sd === 'right') a.role = 'yield'; else if (sd === 'left') a.role = 'yields'; else a.role = turn === 'left' ? 'yield' : 'equal';
        if (type === 'main?' && a.role === 'yield' && sd === 'right' && a.rank < meIn.rank) a.note = 'probably gives way to you, but unsigned: be ready to yield'; continue; }
      a.role = a.side === 'ahead' && turn === 'left' ? 'yield' : a.side === 'ahead' ? 'equal' : meIn.rank > a.rank || type === 'main' || (v && v.status === 'main' && a !== meOut) ? 'yields' : 'equal'; }
    if (iYieldAll && !meIn.sign) type = 'exit';
    // a node of a merged 'unclear' record where nothing unsettled joins (the unsettled arm is at its neighbour): plain "nothing from the right" — unless the
    // neighbour is so close (< 11 m) that the two are told as one situation just below
    if (type === 'unclear' && !arms.some(a => a.role === 'unclear')) { const o0 = inv.arms.length ? inv.arms[0].off : 0; if (!v.arms.some(a => a.off !== o0 && Math.abs(a.off - o0) < 11)) { type = 'pr'; prL = true; } }
    if (type === 'split' && v && arms.some(a => a.role === 'yields')) type = arms.some(a => a.role === 'yields' && (a.sign || !(a.minor || a.priv || (a.inv && /access|pavement|private/.test(a.inv.gives || ''))))) ? 'main' : 'minor';   // the map sees only a carriageway dividing, the inventory a side arm that gives way
    if (turn === 'straight' && !arms.some(a => a.role === 'yield' || a.role === 'yields' || a.role === 'unclear')) continue;   // nothing to decide here
    const yl = arms.filter(a => a.role === 'yield'), T = { exit: 'Leaving a private exit / minor road: give way to everyone', split: 'Carriageway divides', unclear: 'Priority not clear here — slow down and look', pr: prL ? 'Priorité de droite — nothing joins from your right' : 'Priorité de droite', 'main?': 'Unsigned junction — check for priorité de droite', signed: meIn.sign === 'stop' ? 'STOP' : meIn.sign === 'giveway' ? 'Give way (cédez le passage)' : 'You are on the priority road', minor: iYieldAll ? 'Leaving a minor road / private exit: give way' : 'Side access joins — you have priority', main: 'You are on the priority road', signals: 'Traffic lights' }[type];
    const desc = a => `${a.side === 'ahead' ? 'oncoming' : 'from the ' + a.side}${a.name ? ' (' + a.name + ')' : ''}`;
    let rule = type === 'signals' ? 'Obey the lights. On green, turning traffic still gives way to pedestrians and oncoming vehicles.'
      : meIn.sign === 'stop' ? 'Come to a complete stop at the line (wheels still), then give way to everyone on the road you join. If you cannot see, stop first, then creep.'
      : meIn.sign === 'giveway' ? 'Give-way sign and teeth on your arm: slow to walking pace, give way to every vehicle from both directions of the road you join, stop at the teeth if anyone is coming.'
      : iYieldAll ? 'You give way to every vehicle on the road you join, and to pedestrians and cyclists on the pavement you cross.'
      : type === 'unclear' ? (v.short ? v.short[0].toUpperCase() + v.short.slice(1).replace(/\.$/, '') + '. ' : 'Priority is not clear here: typically a painted pedestrian strip or a flush kerb band crosses the mouth of the side road. ') + 'Neither a give-way nor priorité de droite is certain: slow down, look into the side road and be ready to stop. Nothing is marked down either way.'
      : type === 'pr' || type === 'main?' ? (yl.length ? `Give way to traffic ${yl.map(desc).join(' and ')}. ` : 'No road joins from your right here. ') + 'Slow enough to stop, look right, then left. Vehicles from your left give way to you — but confirm they have seen you.'
      : (v && v.status === 'main' && v.hint ? v.hint.replace(/\s*Keep going.*$/, '') + ' ' : '') + (yl.length ? `Turning left: give way to traffic ${yl.map(desc).join(' and ')}. ` : '') + 'Vehicles from the side roads give way to you. Keep your speed, cover the brake, and watch that they really stop.';
    if (turn !== 'straight') rule += turn === 'left' ? ' Turning left: mirror, signal, blind spot; position near the centre line; give way to oncoming traffic; do not cut the corner.' : ' Turning right: mirror, signal, right blind spot for cyclists; keep close to the right edge; pedestrians crossing the road you enter have priority.';
    const blind = B.blds.some(b => Math.hypot(b.cx - j.p[0], b.cz - j.p[1]) < 14) && (type === 'pr' || type === 'main?' || type === 'unclear' || iYieldAll);
    if (blind) rule += ' Buildings stand close to the corner: visibility is poor, creep forward until you can see.';
    const pv = route[route.length - 1]; if (pv && pv.type === 'junction' && s - pv.s < 11 && pv.title === T && pv.turn === turn) { for (const a of arms) if (a !== meIn && a !== meOut && a.role !== 'equal') pv.arms.push(a); continue; }
    route.push(F({ type: 'junction', cat: 'junction', sub: type, s, p: j.p, arms, meIn, meOut, turn, title: T, inv: v ? v.id || v.node + '@' + v.d : null, invStatus: v ? v.status : null, fr: type === 'pr' ? 'Priorité de droite' : type === 'unclear' ? 'Priorité incertaine' : meIn.sign === 'stop' ? 'Stop' : meIn.sign === 'giveway' ? 'Cédez le passage' : 'Route prioritaire', name: j.name, rule, why, conf, src, blind, hin }));
  }
  // exit numbers of roundabouts from the route's turn list (the step nearest along the route: a route can use the same roundabout twice)
  for (const f of features) if (f.type === 'roundabout') { const st = (W.route.steps || []).filter(x => /roundabout|rotary/.test(x.type) && x.p && Math.hypot(x.p[0] - f.p[0], x.p[1] - f.p[1]) < 45).sort((a, b) => Math.abs((a.d ?? f.s) - f.s) - Math.abs((b.d ?? f.s) - f.s))[0]; if (st && st.exit) { f.exit = st.exit; f.title += ` — take exit ${st.exit}`; f.rule = `Your exit is number ${st.exit}${st.name ? ' (' + st.name + ')' : ''}. ` + f.rule; } }

  // ---- everything else along the route ------------------------------------------------------------------------------
  const R = (o, max = 12) => { const A = projectAll(o.p[0], o.p[1], max); if (!A.length) return null; A.forEach((pr, k) => { const f = k ? { ...o } : o; f.s = pr.s; f.off = pr.dist; route.push(F(f)); }); return o; };   // one entry per passage
  // pedestrian crossings
  for (const n of W.nodes) { const t = n.t; if (t.highway !== 'crossing') continue; const kind = t['crossing:markings'] === 'no' || t.crossing === 'unmarked' || t.crossing === 'informal' ? 'unmarked' : t.crossing === 'traffic_signals' ? 'signals' : 'zebra', island = t['crossing:island'] === 'yes';
    const o = { type: 'crossing', cat: 'pedestrians', sub: kind, p: n.p, island, conf: .9, src: 'osm', title: kind === 'unmarked' ? 'Unmarked pedestrian crossing point' : kind === 'signals' ? 'Signal-controlled crossing' : 'Pedestrian crossing' + (island ? ' with island' : ''), fr: 'Passage pour piétons',
      rule: kind === 'unmarked' ? 'No yellow stripes: pedestrians have no priority here, but people do cross — be ready to stop.' : 'Anyone on the crossing or clearly about to step onto it has priority: slow early and stop if needed. Never overtake a vehicle that has stopped at a crossing. No stopping on it or within 5 m before it.' + (island ? ' The island splits it into two crossings: you only wait for people on your half.' : '') };
    const nr = nearestRoad(n.p[0], n.p[1]); if (kind !== 'unmarked' && nr && nr.d < 3 && nr.r.main) { const q = nr.r.s[nr.i]; for (const sg of [1, -1]) { if (nr.r.oneway && sg < 0) continue; const t2 = [q.tx * sg, q.tz * sg]; addSign(['crossing'], null, q.x - t2[0] * 2.6, q.z - t2[1] * 2.6, t2, nr.r.w / 2, 'inferred'); } }
    if (!R(o, 7)) F(o); }
  // speed limits and zones (the route's verified list first, OSM for the start)
  const lim = []; { const first = roadAtS.find(Boolean), v0 = (first && speedOf(first)) || 50; lim.push({ s: 0, v: v0, src: 'osm' });
    for (const x of W.route.speed || []) { const pr = projectAt(x.p[0], x.p[1], 20, x.d); if (pr) lim.push({ s: pr.s, v: x.v, src: x.seen ? 'verified' : 'route list', p: x.p }); } lim.sort((a, b) => a.s - b.s); }
  const limitAt = s => { let v = lim[0]; for (const l of lim) if (l.s <= s) v = l; return v; };
  for (let i = 1; i < lim.length; i++) { const a = lim[i - 1], b = lim[i], t = tan(b.s), hw = (roadAt(b.s) || { w: 6 }).w / 2; let ty, tx = [''], title, rule;
    if (b.v === 30) { ty = ['zone30']; title = 'Zone 30 begins'; rule = '30 km/h on every street until the end-of-zone sign. Priorité de droite at junctions unless signed, usually no zebra crossings: pedestrians may cross anywhere, give them room.'; }
    else if (b.v === 20) { ty = ['zone20']; title = 'Zone de rencontre (20) begins'; rule = '20 km/h. Pedestrians have priority everywhere on the carriageway; parking only in marked bays.'; }
    else if (b.v === 50 && a.v <= 30) { ty = [a.v === 20 ? 'zone20_end' : 'zone30_end']; title = `End of zone ${a.v} — 50 applies`; rule = 'Back to the general 50 km/h limit of built-up areas. Leaving the zone, normal priority signing resumes.'; }
    else if (b.v === 50) { ty = ['general50']; title = 'Built-up area: 50 général'; rule = 'From this sign 50 km/h applies on every street of the locality until the end sign. Expect pedestrians, crossings, side streets, parked cars.'; const tw = (W.towns || []).filter(x => Math.hypot(x.p[0] - b.p[0], x.p[1] - b.p[1]) < 220)[0]; if (tw) { ty = ['town', 'general50']; tx = [tw.name, '']; } }
    else if (b.v >= 80 && a.v <= 60) { ty = ['general50_end']; title = 'End of built-up area — 80 applies'; rule = 'Outside localities the limit is 80 km/h unless signed. Accelerate briskly to the limit when the road is clear: driving needlessly slowly is an exam fault.'; }
    else { ty = ['speed']; tx = [String(b.v)]; title = `Limit ${b.v} km/h`; rule = `Maximum ${b.v} km/h from the sign. Adjust before the sign when the limit drops, after it when it rises.`; }
    if (b.p) addSign(ty, tx, path[b.s][0], path[b.s][1], t, hw, b.src === 'verified' ? 'verified' : 'route list');
    route.push(F({ type: 'limit', cat: 'speed', s: b.s, p: [path[b.s][0], path[b.s][1]], v: b.v, from: a.v, title, fr: b.v === 30 ? 'Zone 30' : b.v === 50 ? '50 Limite générale' : `Vitesse maximale ${b.v}`, rule, conf: b.src === 'verified' ? .98 : .8, src: b.src })); }
  // bus stops, traffic calming, level crossings, town signs
  for (const n of W.nodes) { const t = n.t;
    if (t.highway === 'bus_stop') { const o = R({ type: 'bus', cat: 'others', p: n.p, title: 'Bus stop' + (t.name ? ' ' + t.name : ''), fr: 'Arrêt de bus', conf: .9, src: 'osm', rule: 'In built-up areas let a bus that signals to pull out of its stop go first. Pass a stopped bus slowly: passengers may step out in front of it. No stopping at the stop.' }, 16);
      const nr = nearestRoad(n.p[0], n.p[1]); if (nr && nr.d < 14) { const q = nr.r.s[nr.i], sg = (n.p[0] - q.x) * q.nx + (n.p[1] - q.z) * q.nz > 0 ? 1 : -1; signs.push({ types: ['bus_stop'], text: [t.name || ''], x: q.x + q.nx * sg * (nr.r.w / 2 + .9), z: q.z + q.nz * sg * (nr.r.w / 2 + .9), dir: [q.tx * sg, q.tz * sg], src: 'osm' }); } if (!o) F({ type: 'bus', cat: 'others', p: n.p, title: 'Bus stop', src: 'osm', conf: .9 }); }
    else if (t.traffic_calming) R({ type: 'calming', cat: 'road', p: n.p, title: 'Traffic calming: ' + t.traffic_calming, fr: 'Modération du trafic', conf: .85, src: 'osm', rule: /bump|hump|table|cushion/.test(t.traffic_calming) ? 'Raised surface: brake before it, release over it.' : 'The road narrows on purpose: whoever has the obstacle on their side gives way; if unclear, slow and agree by eye contact.' }, 8);
    else if (t.railway === 'level_crossing') R({ type: 'rail', cat: 'road', p: n.p, title: 'Level crossing', fr: 'Passage à niveau', conf: .9, src: 'osm', rule: 'Trains always have priority. Flashing light or closing barrier: stop at the line. Never stop on the tracks; cross only when the exit is clear.' }, 8);
    else if (t.traffic_sign === 'city_limit') { const nr = nearestRoad(n.p[0], n.p[1]); if (nr && nr.d < 12) { const tw = (W.towns || []).slice().sort((a, b) => Math.hypot(a.p[0] - n.p[0], a.p[1] - n.p[1]) - Math.hypot(b.p[0] - n.p[0], b.p[1] - n.p[1]))[0]; R({ type: 'town', cat: 'speed', p: n.p, title: 'Locality sign' + (tw ? ': ' + tw.name : ''), fr: 'Début de localité', conf: .9, src: 'osm', rule: 'Place-name sign: you are entering a built-up area. With the 50 général sign the urban rules begin.' }, 10) || F({ type: 'town', cat: 'speed', p: n.p, title: 'Locality sign', src: 'osm', conf: .9 }); } }
    else if (t.barrier) F({ type: 'barrier', cat: 'road', p: n.p, title: t.barrier === 'bollard' ? 'Bollard: no through traffic' : 'Gate / barrier', src: 'osm', conf: .8 }); }
  // schools and nurseries near the route
  for (const q of W.pois) if (/school|kindergarten/.test(q.k)) { const pr = project(q.p[0], q.p[1], 130); if (!pr) { F({ type: 'school', cat: 'pedestrians', p: q.p, title: (q.k === 'school' ? 'School' : 'Nursery') + (q.name ? ': ' + q.name : ''), src: 'osm', conf: .9 }); continue; }
    route.push(F({ type: 'school', cat: 'pedestrians', s: pr.s, p: q.p, title: (q.k === 'school' ? 'School' : 'Nursery') + ' nearby' + (q.name ? ': ' + q.name : ''), fr: 'Enfants', conf: .8, src: 'osm', off: pr.dist, rule: `About ${Math.round(pr.dist / 10) * 10} m from the road. Children are unpredictable and have priority in doubt: at school times drive so that you can stop at once, and stop for any child waiting at a crossing.` })); }
  // what the road itself tells: name, class, one-way, lanes, cycle lanes, width, zone de rencontre
  { let prev = null, since = 0; for (let s = 0; s <= LEN; s += 2) { const r = roadAtS[s]; if (!r || r === prev) continue; if (prev && r.id === prev.id) { prev = r; continue; }
      const P = [path[s][0], path[s][1]], cyc = Object.keys(r.t).filter(k => /^cycleway/.test(k) && /lane|track|shared/.test(r.t[k])), pc = prev ? Object.keys(prev.t).filter(k => /^cycleway/.test(k) && /lane|track|shared/.test(prev.t[k])) : [];
      if (prev && r.name && r.name !== prev.name && s - since > 25) { route.push(F({ type: 'road', cat: 'road', s, p: P, title: `Now on ${r.name}`, fr: r.t.ref ? 'Route ' + r.t.ref : '', conf: .95, src: 'osm', rule: `${(NICE[r.k] || r.k)[0].toUpperCase() + (NICE[r.k] || r.k).slice(1)}, about ${r.w.toFixed(1)} m wide, ${r.oneway ? 'one-way' : 'two-way'}${speedOf(r) ? ', mapped limit ' + speedOf(r) : ''}. Keep to the right-hand third of your lane.` })); since = s; }
      if (r.oneway && !r.rb && !(prev && prev.oneway)) route.push(F({ type: 'oneway', cat: 'road', s, p: P, title: 'One-way street', fr: 'Sens unique', conf: .9, src: 'osm', rule: 'No oncoming traffic, but cyclists may be allowed against the flow. To turn left, position on the left edge.' }));
      if (r.k === 'living_street' && !(prev && prev.k === 'living_street')) route.push(F({ type: 'zone', cat: 'speed', s, p: P, title: 'Zone de rencontre (20)', fr: 'Zone de rencontre', conf: .9, src: 'osm', rule: 'Walking pace to 20 km/h; pedestrians may use the whole road and have priority.' }));
      if (cyc.length && !pc.length) route.push(F({ type: 'cycle', cat: 'others', s, p: P, title: 'Cycle lane alongside', fr: 'Bande cyclable', conf: .85, src: 'osm', rule: 'Yellow broken line: you may cross it only when no cyclist is hindered. Before turning right, mirror and RIGHT blind spot: a cyclist on your inside has priority. Pass cyclists with at least 1.5 m.' }));
      if (!r.oneway && r.main && r.w < 5.2 && !(prev && prev.w < 5.2)) route.push(F({ type: 'narrow', cat: 'road', s, p: P, title: `Narrow two-way road (~${r.w.toFixed(1)} m)`, fr: 'Chaussée étroite', conf: .6, src: 'osm width class', rule: 'Two cars barely pass. Meet oncoming vehicles slowly, use gaps between parked cars, and if the obstacle is on your side you wait.' }));
      if ((+r.t.lanes >= 3 || r.t['turn:lanes'] || r.t['turn:lanes:forward']) && !(prev && (prev.t['turn:lanes'] || prev.t['turn:lanes:forward']))) route.push(F({ type: 'lanes', cat: 'road', s, p: P, title: 'Lane choice (présélection)', fr: 'Présélection', conf: .8, src: 'osm', rule: `Lanes: ${r.t['turn:lanes:forward'] || r.t['turn:lanes'] || r.t.lanes}. Choose your lane early: mirror, signal, blind spot, then move over.` }));
      prev = r; } }
  // bends and gradients, measured on the route itself
  { const turnS = route.filter(f => f.type === 'junction' && f.turn !== 'straight' || f.type === 'roundabout').map(f => f.s); let last = -99;
    for (let s = 20; s < LEN - 20; s += 4) { const a = rel(head(s + 14), head(s - 14)); if (Math.abs(a) > 42 && s - last > 55 && turnS.every(t => Math.abs(t - s) > 28 && !(s > t - 10 && s < t + 60 && false))) { const rad = 28 / (Math.abs(a) * Math.PI / 180); last = s;
        route.push(F({ type: 'bend', cat: 'road', s: s - 12, p: [path[s][0], path[s][1]], title: `${a > 0 ? 'Right' : 'Left'}-hand bend, radius ≈ ${Math.round(rad / 5) * 5} m`, fr: a > 0 ? 'Virage à droite' : 'Virage à gauche', conf: .9, src: 'route geometry', rule: `Brake in a straight line before the bend (about ${rad < 25 ? 25 : rad < 45 ? 35 : 45} km/h here), look through to the exit, hold your lane — ${a > 0 ? 'do not drift onto the kerb or pavement' : 'do not cut across the centre line'} — and accelerate out.` })); } }
    let lastG = -999; for (let s = 30; s < LEN - 30; s += 10) { const g = (hP(s + 25) - hP(s - 25)) / 50; if (Math.abs(g) > .07 && s - lastG > 150) { lastG = s;
        route.push(F({ type: 'grade', cat: 'road', s: s - 25, p: [path[s][0], path[s][1]], title: `${g < 0 ? 'Descent' : 'Climb'} of about ${Math.round(Math.abs(g) * 100)} %`, fr: g < 0 ? 'Descente' : 'Montée', conf: .85, src: 'swisstopo heights', rule: g < 0 ? 'Shift down and let the engine brake; do not ride the brake. On a narrow hill the vehicle going DOWN gives way to the one coming up when they cannot pass.' : 'Keep momentum, change down in good time. Stopping on the hill: handbrake start, no rolling back.' })); } } }
  // car parks opening onto the route
  { let last = -99; const cps = W.areas.filter(a => a.k === 'parking').map(a => { const c = [a.p.reduce((x, q) => x + q[0], 0) / a.p.length, a.p.reduce((x, q) => x + q[1], 0) / a.p.length]; return { c, pr: project(c[0], c[1], 28) }; }).filter(o => o.pr).sort((a, b) => a.pr.s - b.pr.s);
    for (const o of cps) { F({ type: 'parking', cat: 'others', p: o.c, title: 'Car park', src: 'osm', conf: .9 }); if (o.pr.s - last < 90) continue; last = o.pr.s; route.push(Object.assign(features[features.length - 1], { s: o.pr.s, title: 'Parked cars / car-park exit beside the road', fr: 'Sortie de parking', rule: 'Cars leaving a parking space or car park must give way to you, but drivers reversing out see little: watch for reversing lights and wheels turning, and leave a door\'s width past parked cars.' })); } }
  // the route's own manoeuvres and the notes verified on Street View
  for (const st of W.route.steps || []) { if (/depart|arrive|roundabout|rotary/.test(st.type) || !st.p) continue; const pr = projectAt(st.p[0], st.p[1], 15, st.d); if (!pr) continue; const cand = route.filter(f => f.type === 'junction' && Math.abs(f.s - pr.s) < 22).sort((a, b) => (b.meIn.sign ? 1 : 0) - (a.meIn.sign ? 1 : 0) || Math.abs(a.s - pr.s) - Math.abs(b.s - pr.s)), jf = cand[0]; if (jf) { jf.step = st; jf.title += ` · turn ${st.mod}${st.name ? ' into ' + st.name : ''}`; if (st.stop && !jf.meIn.sign) { jf.meIn.sign = 'stop'; jf.sub = 'signed'; jf.title = 'STOP' + ` · turn ${st.mod}${st.name ? ' into ' + st.name : ''}`; jf.fr = 'Stop'; jf.src = 'verified'; jf.conf = .98; jf.arms.forEach(a => { if (a !== jf.meIn && a.canEnter) a.role = 'yield'; }); jf.rule = 'Come to a complete stop at the line (wheels still), then give way to everyone on the road you join. If you cannot see, stop first, then creep. ' + (st.mod.includes('left') ? 'Turning left: both directions must be clear.' : 'Turning right: traffic from the left must be clear; watch for cyclists.'); const t = approach(jf.meIn), c = pointOn(jf.meIn, 5); if (!signedArms.has(jf.meIn)) { addSign(['stop'], null, c[0], c[1], t, jf.meIn.w / 2, 'verified'); laneMark('stopline', jf.meIn, 3.8); laneMark('stoptext', jf.meIn, 8.5); } } continue; }
    route.push(F({ type: 'manoeuvre', cat: 'junction', s: pr.s, p: st.p, title: `${st.type === 'end of road' ? 'End of road: turn' : st.type === 'turn' ? 'Turn' : st.type} ${st.mod}${st.name ? ' into ' + st.name : ''}`, fr: st.mod.includes('left') ? 'Obliquer à gauche' : st.mod.includes('right') ? 'Obliquer à droite' : '', conf: .9, src: 'route', rule: st.mod.includes('left') ? 'Mirror, signal left, left blind spot; move towards the centre line; give way to oncoming traffic and to pedestrians on the road you enter.' : 'Mirror, signal right, right blind spot (cyclists); stay close to the right edge; pedestrians on the road you enter have priority.' })); }
  // a route note that says "priority to the right" is superseded where the reviewed inventory no longer does (the junction passes within 45 m before / 130 m
  // after it are pr_left, unclear or the learner's own give-way, none is pr): the junction fact tells that story, the note would contradict it
  const prNote = (l, s) => { if (l.kind !== 'priority_right' && !/priorité de droite|priority to the right|from the right has priority/i.test(l.text || '')) return false; const N = INV.filter(v => v.s != null && v.status !== 'main' && v.s > s - 45 && v.s < s + 130); return N.length > 0 && !N.some(v => v.status === 'pr' || v.status === 'likely'); };
  for (const l of W.route.labels || []) { const pr = projectAt(l.p[0], l.p[1], 20, l.d); if (pr && prNote(l, pr.s)) continue; if (pr) route.push(F({ type: 'note', cat: 'note', sub: l.kind, s: pr.s, p: l.p, title: l.text, fr: '', conf: l.src === 'visual' ? .98 : .8, src: l.src === 'visual' ? 'verified' : 'route notes', rule: '', sev: l.sev })); }

  // ---- junctions off the route: labelled by type, so the whole map is read -----------------------------------------
  const onIds = new Set(route.filter(f => f.type === 'junction').map(f => f.arms && f.p.join())); const seenRing = new Set();
  for (const j of junctions) { if (onIds.has(j.p.join()) || j.type === 'split') continue; if (j.ring != null) { if (seenRing.has(j.ring) || ringDone.has('r' + j.ring)) continue; seenRing.add(j.ring); F({ type: 'roundabout', cat: 'junction', p: rings[j.ring].c, title: 'Roundabout', name: rings[j.ring].name, conf: .95, src: 'osm' }); continue; } if (ringDone.has('m' + j.node)) continue;
    F({ type: 'junction', cat: 'junction', sub: j.type, p: j.p, name: j.name, conf: j.conf, src: 'osm', why: j.why, arms: j.arms, title: { pr: 'Priorité de droite', 'main?': 'Unsigned — check priority', signed: j.arms.some(a => a.sign === 'stop') ? 'STOP on side road' : 'Give-way on side road', minor: 'Private / access exit', signals: 'Traffic lights', roundabout: 'Mini-roundabout' }[j.type] }); }
  // one-way streets: no-entry at the far end, one-way plate at the start; zone de rencontre gates (signs inferred from the map)
  for (const r of roads) { if (r.rb || r.p.length < 2) continue; const first = r.s[0], last = r.s[r.s.length - 1];
    // no inferred "no entry" / "one-way" plates at the ends of one-way ways: on the map every split carriageway, slip lane and roundabout arm is a
    // one-way way, and the guessed signs stood where no real sign is (user: never once in the right place). Real ones would need mapped sign data.
    if (r.k === 'living_street' && r.len > 20) for (const [q, sg, id] of [[first, 1, r.n[0]], [last, -1, r.n[r.n.length - 1]]]) { const n = N.get(id); if (n && n.ways.some(w => w.r.k !== 'living_street' && w.r.main)) { addSign(['zone20'], null, q.x + q.tx * sg * 4, q.z + q.tz * sg * 4, [q.tx * sg, q.tz * sg], r.w / 2, 'inferred'); addSign(['zone20_end'], null, q.x + q.tx * sg * 4, q.z + q.tz * sg * 4, [-q.tx * sg, -q.tz * sg], r.w / 2, 'inferred'); } } }
  for (const n of W.nodes) if (n.t.amenity === 'parking_entrance') { const nr = nearestRoad(n.p[0], n.p[1]); if (nr && nr.d < 8) { const q = nr.r.s[nr.i]; addSign(['parking'], null, q.x, q.z, [q.tx, q.tz], nr.r.w / 2, 'osm'); } }

  const PRI = { roundabout: 1, limit: 1, manoeuvre: 1, rail: 1, zone: 1, note: 2, bus: 2, school: 2, town: 2, calming: 2, bend: 2, oneway: 2, lanes: 2, narrow: 2, road: 3, grade: 3, parking: 3, cycle: 3 };
  for (const f of features) f.pri = f.type === 'junction' ? (f.sub === 'unclear' || f.arms && f.arms.some(a => a.role === 'yield') ? 1 : 2) : f.type === 'crossing' ? (f.sub === 'unmarked' ? 3 : 1) : PRI[f.type] || 3;
  // a triangle island just before a STOP / give-way line is part of that junction, not a priorité de droite of its own
  for (let i = route.length - 1; i >= 0; i--) { const f = route[i]; if (f.type === 'junction' && (f.sub === 'pr' || f.sub === 'main?') && route.some(g => g !== f && g.type === 'junction' && g.meIn && g.meIn.sign && g.s > f.s && g.s - f.s < 18)) { route.splice(i, 1); f.s = null; f.merged = true; } }
  route.sort((a, b) => a.s - b.s || a.pri - b.pri);
  const counts = {}; for (const f of features) { const k = f.type === 'junction' ? 'junction:' + f.sub : f.type; counts[k] = (counts[k] || 0) + 1; }
  return { features, route, signs, markings, invSigns, junctions, rings, limitAt, roadAt, counts, project, projectAt, projectAll, speedOf };
}
