// Inventory of every junction on the practice routes where "priorité de droite" (art. 36 al. 2 LCR) matters.
// Input : data/osm-pr-ways.json (tools/fetch-pr-osm.mjs), routes.js (labels from the Street View agents), data/pr-overrides.json (optional).
// Output: 3d/pr-junctions.json  { generated, routes: { <routeId>: [junction...] } }  +  a table on stdout.
//   junction = { id, d (m along the route), lon, lat, name, status, conf, evidence[], turn, zone30, complex,
//     arms: [{ side:'right'|'left'|'ahead', rel (deg, + = right of the learner's heading), hw, name, yields (why this arm gives way, or null),
//              inbound (vehicles can come out of it), pts:[[lon,lat]...] from the junction OUTWARDS (<= 130 m) }],
//     explain (plain-language text, only for the complex ones) }
//   status: 'pr'      learner must give way to the RIGHT here (no signs on either road)
//           'pr_left' unsigned junction, but the only public side road is on the LEFT: it must give way to the learner (stay alert)
//           'likely'  probably priority to the right (OSM shows no signs; not confirmed by a Street View label)
//           'main'    learner is on the bigger road and the side road is signed (give-way / STOP) or clearly subordinate: learner has priority
//           'unclear' NEUTRAL (review 2026-12-15): a public side road on the right whose mouth is crossed only by a painted yellow pedestrian strip /
//                     a flush kerb band, or a junction the reviewers could not settle: nobody is expected to give way, nothing is faulted, no side car
//           'yield'   the LEARNER has the give-way teeth / STOP on his own arm (own: 'give_way' | 'stop'): he gives way to BOTH directions of the road
//                     he joins; arms then also holds the arm he leaves by (exit: true), because traffic comes in along it too
//   data/pr-overrides.json, two kinds of entry:
//     { route, lon, lat, [d], ...fields }                 texts for a junction (title / short / order / explain), matched by position (as before)
//     { node, passes: ['<route>@<d>', ...] | '*', status, conf, why, reviewer, evidence: [files], [own, hint, short] }
//                     a reviewed correction for exact route passes of one OSM junction node (d within 60 m; a merged junction matches by any of its nodes);
//                     status 'skip' removes the pass (traffic lights), 'yield' also brings back a pass the generator drops for the learner's own sign
//   node tools/pr-junctions.mjs [--all] [--check]   (--all also lists the 'main' junctions and field tracks in the table; --check lists unsigned
//       junctions where the learner comes out of the smaller road: places to look for teeth / STOP on his OWN arm, which no data source records)
//   PR_OUT=<file> writes the inventory there instead of 3d/pr-junctions.json (dry run / before-after comparison)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ROUTES, dist, bearing, route as R_, pointAt, headingAt } from './geo.mjs';

const raw = JSON.parse(readFileSync(new URL('../data/osm-pr-ways.json', import.meta.url), 'utf8'));
// Street View audit (data/junction-audit.json, one record per junction + direction of travel): what the signs and markings really are. It WINS over the OSM guesses below.
const AUF = new URL('../data/junction-audit.json', import.meta.url), AUD = existsSync(AUF) ? JSON.parse(readFileSync(AUF, 'utf8')).junctions.filter(j => j.verdict && j.verdict !== 'UNKNOWN' && j.conf >= 0.5) : [];
const auditFor = (n, p, h) => AUD.find(j => Math.abs(((j.hIn - h) % 360 + 540) % 360 - 180) < 40 && (j.node === n || Math.hypot((j.lon - p[0]) * 76500, (j.lat - p[1]) * 111200) < 12)) || null;
const OVF = new URL('../data/pr-overrides.json', import.meta.url), OVA = existsSync(OVF) ? JSON.parse(readFileSync(OVF, 'utf8')) : [], OV = OVA.filter(o => o.node == null), OVN = OVA.filter(o => o.node != null);
const ovPass = (o, id, d) => o.passes === '*' || (o.passes || []).some(p => { const k = p.lastIndexOf('@'); return p.slice(0, k) === id && Math.abs(+p.slice(k + 1) - d) < 60; }), ovUsed = new Set();
const nodes = new Map(), ways = [];
for (const e of raw.elements) { if (e.type === 'node') nodes.set(e.id, e); else if (e.type === 'way') ways.push(e); }
const ROAD = new Set(['primary', 'primary_link', 'secondary', 'secondary_link', 'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street']);
const MINOR = new Set(['track', 'service']), FAST = new Set(['motorway', 'motorway_link', 'trunk', 'trunk_link']);
const RANK = { primary: 5, primary_link: 5, secondary: 4, secondary_link: 4, tertiary: 3, tertiary_link: 3, unclassified: 2, residential: 2, living_street: 1, service: 0, track: 0 };
const use = ways.filter(w => ROAD.has(w.tags.highway) || MINOR.has(w.tags.highway) || FAST.has(w.tags.highway));
const at = new Map();   // node id -> [{w, i}]
for (const w of use) w.nodes.forEach((n, i) => { if (!at.has(n)) at.set(n, []); at.get(n).push({ w, i }); });
const ll = id => { const n = nodes.get(id); return [n.lon, n.lat]; };
const dAng = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
const planar = (a, b) => Math.hypot((a[0] - b[0]) * 76500, (a[1] - b[1]) * 111200);

// one arm = the road leaving junction node `n` along way w in direction dir (+1 / -1); followed across way splits up to LEN m
function armFrom(n, w, i, dir, LEN = 130) {
  const pts = [ll(n)], ids = [n]; let len = 0, cw = w, ci = i, cd = dir; const sign = []; let hops = 0;
  for (;;) {
    const ni = ci + cd; if (ni < 0 || ni >= cw.nodes.length) {   // end of this way: continue on the single other way that goes on (same kind of road)
      const here = cw.nodes[ci], others = (at.get(here) || []).filter(x => x.w !== cw); if (others.length !== 1 || hops++ > 6) break;
      const o = others[0]; if (o.i !== 0 && o.i !== o.w.nodes.length - 1) break; cw = o.w; ci = o.i; cd = o.i === 0 ? 1 : -1; continue; }
    const id = cw.nodes[ni], p = ll(id); len += dist(pts.at(-1), p); pts.push(p); ids.push(id); ci = ni;
    const t = nodes.get(id).tags || {};
    if (len < 45 && (t.highway === 'give_way' || t.highway === 'stop')) sign.push({ kind: t.highway, at: Math.round(len), dir: t.direction || '' });
    if (len >= LEN) break;
    if (ids.length > 2 && (at.get(id) || []).filter(x => ROAD.has(x.w.tags.highway)).length > 2 && len > 60) break;   // stop at the next real junction once far enough
  }
  // direction of traffic on the arm relative to the junction: dir +1 along the way = away from the junction
  const ow = w.tags.oneway === 'yes' || w.tags.junction === 'roundabout' ? 1 : w.tags.oneway === '-1' ? -1 : 0;
  const inbound = ow === 0 || ow !== dir, outbound = ow === 0 || ow === dir;
  let b = bearing(pts[0], pts[1]); { let acc = 0; for (let k = 1; k < pts.length; k++) { acc += dist(pts[k - 1], pts[k]); if (acc >= 10) { b = bearing(pts[0], pts[k]); break; } } }
  return { w, dir, pts, len, b, sign, inbound, outbound, hw: w.tags.highway, name: w.tags.name || '', tags: w.tags };
}
function armsOf(n) { const out = []; for (const { w, i } of at.get(n) || []) { if (i < w.nodes.length - 1) out.push(armFrom(n, w, i, 1)); if (i > 0) out.push(armFrom(n, w, i, -1)); } return out; }

// candidate junction nodes: >= 3 arms
const cand = [];
for (const [n, l] of at) { if (l.length < 2 && !(l.length === 1)) continue; let arms = 0; for (const { w, i } of l) arms += (i > 0) + (i < w.nodes.length - 1); if (arms >= 3) cand.push(n); }

const ADV = (() => { try { const t = readFileSync(new URL('../advice.js', import.meta.url), 'utf8'); return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch { return null; } })();
// coach text (written from the Street View frames) that says "priority to the right" for someone driving heading h at p
function advPR(p, h) { if (!ADV) return null; for (const q of ADV.pts) { if (Math.abs(q[0] - p[1]) > 0.0009 || Math.abs(q[1] - p[0]) > 0.0013) continue; if (Math.abs(dAng(q[2], h)) > 50 || planar(p, [q[1], q[0]]) > 75) continue;
  const a = ADV.ranges[q[3]]; if ((a.aoi || []).some(x => x.kind === 'priority_right') || /priority to the right|give way (to anything from|to the) right|give way right/i.test(a.do || '')) return a; } return null; }
const limitAt = (r, d) => { let v = null; for (const s of r.speed || []) if (s.d <= d + 5) v = s.v; return v; };
const confirmed = new Set();   // junction nodes where a Street View label / coach text of ANY route says "priority to the right"
const labelNear = (r, d, re, kinds, before = 90, after = 40) => (r.labels || []).filter(l => l.d > d - before && l.d < d + after && (!kinds || kinds.includes(l.kind)) && (!re || re.test(l.text)));
const out = {}, rows = [], changed = [], ownChk = [];
for (const PASS of [0, 1]) { rows.length = 0; ownChk.length = 0;
ROUTES.forEach((r0, ri) => {
  const r = R_(r0.id), list = [];
  // passes of the route over candidate nodes
  const grid = new Map(), key = p => Math.round(p[0] * 2000) + ':' + Math.round(p[1] * 2000);
  for (const n of cand) { const p = ll(n), kx = Math.round(p[0] * 2000), ky = Math.round(p[1] * 2000); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const k = (kx + a) + ':' + (ky + b); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(n); } }
  const best = new Map();   // node -> [{d, x}] passes
  for (let d = 0; d <= r._len; d += 2) { const p = pointAt(r, d); for (const n of grid.get(key(p)) || []) { const x = planar(p, ll(n)); if (x > 7) continue;
    const L = best.get(n) || []; const last = L.at(-1); if (last && d - last.d < 40) { if (x < last.x) { last.d = d; last.x = x; } } else L.push({ d, x }); best.set(n, L); } }
  for (const [n, passes] of best) for (const ps of passes) {
    const d = ps.d; if (d < 25 || d > r._len - 25) continue;
    const hIn = bearing(pointAt(r, d - 14), pointAt(r, d - 3)), hOut = bearing(pointAt(r, d + 3), pointAt(r, d + 14));
    const arms = armsOf(n); if (arms.some(a => FAST.has(a.hw))) continue;
    const tn = nodes.get(n).tags || {}; if (tn.highway === 'mini_roundabout' || tn.highway === 'traffic_signals') continue;
    if (arms.some(a => a.tags.junction === 'roundabout' || a.tags.junction === 'circular')) continue;
    const pickArm = (h, not) => arms.filter(a => a !== not).map(a => ({ a, e: Math.abs(dAng(a.b, h)) })).sort((x, y) => x.e - y.e)[0];
    const inA = pickArm(hIn + 180), outA = inA && pickArm(hOut, inA.a);
    if (!inA || inA.e > 40 || !outA || outA.e > 40) continue;   // the route does not really drive through this node (bridge, parallel road)
    if (!ROAD.has(inA.a.hw) && !ROAD.has(outA.a.hw)) continue;
    const side = arms.filter(a => a !== inA.a && a !== outA.a);
    if (!side.length) continue;
    const turnAng = dAng(hOut, hIn), turn = turnAng > 35 ? 'right' : turnAng < -35 ? 'left' : 'straight';
    // the learner's own obligation: give-way / STOP on the approach (OSM node within 45 m, the route's own STOP step, or a label)
    const stp = (r.steps || []).find(s => s.stop && Math.abs(s.d - d) < 30);
    const ownSign = inA.a.sign.find(s => s.dir !== 'backward' || true) || null;
    const ownLbl = labelNear(r, d, /give.?way|STOP|yield/i, ['give_way', 'stop'], 60, 15)[0];
    const A = side.map(a => { const rel = dAng(a.b, hIn), sd = rel > 25 && rel < 155 ? 'right' : rel < -25 && rel > -155 ? 'left' : Math.abs(rel) <= 25 ? 'ahead' : 'behind';
      let yields = null;
      if (!ROAD.has(a.hw)) yields = a.hw === 'track' ? 'field track' : (a.tags.service === 'driveway' ? 'driveway' : a.tags.service === 'parking_aisle' || a.tags.amenity === 'parking' ? 'car park' : 'service road / private exit');
      else if (/^(private|no)$/.test(a.tags.access || '') || /^(private|no)$/.test(a.tags.motor_vehicle || '')) yields = 'private / no motor vehicles';
      else if (a.sign.length) yields = (a.sign[0].kind === 'stop' ? 'STOP' : 'give-way') + ' on it (OSM, ' + a.sign[0].at + ' m back)';
      else if (!a.inbound) yields = 'one-way away from the junction (nobody comes out)';
      return { side: sd, rel: Math.round(rel), hw: a.hw, name: a.name, yields, inbound: a.inbound && ROAD.has(a.hw), outbound: a.outbound && ROAD.has(a.hw), pts: a.pts.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]), _a: a }; });
    const pub = A.filter(a => !a.yields && a.side !== 'behind' && (a.side !== 'ahead' || turn === 'left')), minor = A.filter(a => a.yields && /track|drive|park|service|private/.test(a.yields));
    const signedSide = A.filter(a => a.yields && /STOP|give-way/.test(a.yields));
    const inHw = inA.a.hw, rkIn = RANK[inHw] ?? 0, zone30 = +inA.a.tags.maxspeed <= 30 || /zone30|zone:30/i.test(inA.a.tags['maxspeed:type'] || '') || pub.some(a => +a._a.tags.maxspeed <= 30);
    const prLbl = labelNear(r, d, null, ['priority_right'], 130, 45)[0] || labelNear(r, d, /priority to the right|no priority/i, null, 130, 45)[0];
    const mainLbl = labelNear(r, d, /you have priority|main road|give-way (marks|on both)/i, null, 80, 40)[0];
    const ev = []; let status = null, conf = 0, hint = null, own = false;
    const AU = auditFor(n, ll(n), hIn), ovY = OVN.some(o => o.node === n && o.status === 'yield' && ovPass(o, r.id, d));
    const hasRight = L => L.some(a => !a.yields && a.side === 'right' && a.inbound) || (turn === 'left' && L.some(a => !a.yields && a.side === 'ahead' && a.inbound));
    if (AU) {
      for (const a of A) { const m = (AU.arms.find(x => x.side === a.side && (x.name || '') === (a.name || '')) || AU.arms.find(x => x.side === a.side && Math.abs(x.rel - a.rel) < 25) || {}).marking || '';
        if (/give_way|teeth|stop/.test(m)) a.yields = (/stop/.test(m) ? 'STOP' : 'give-way') + ' on it (Street View)';
        else if (/^not_public/.test(m)) a.yields = a.yields || 'driveway / track / exit over the kerb (Street View)';
        else if (m === 'none_seen' && /^PR/.test(AU.verdict) && ROAD.has(a.hw) && a.yields && !/one-way|private/.test(a.yields)) a.yields = null; }
      if (!/^(MAIN|PR|PR_LEFT)$/.test(AU.verdict)) { if (!ovY) continue;   // STOP / give way / roundabout / lights for the learner: the STOP and roundabout scenarios cover those (kept as 'yield' only where a reviewed override asks for it)
        status = 'yield'; conf = AU.conf; ev.push('Street View audit #' + AU.n + ': ' + AU.evidence); }
      else { status = AU.verdict === 'MAIN' ? 'main' : AU.verdict === 'PR' ? 'pr' : 'pr_left'; conf = AU.conf; ev.push('Street View audit #' + AU.n + ': ' + AU.evidence);
        if (status === 'main' && AU.hint) hint = AU.hint;
        // the audit says "unsigned"; on WHICH side the other road lies depends on this pass's movement (a record is matched by approach heading only, and audit #174
        // called a right turn INTO the only other road 'PR'): take the side from the arms of this pass
        if (status !== 'main' && A.some(a => !a.yields && a.inbound && a.side !== 'behind')) { const s2 = hasRight(A) ? 'pr' : 'pr_left';
          if (s2 !== status) { ev.push(s2 === 'pr_left' ? 'turning ' + turn + ' here no public road is on your right (the audit verdict ' + AU.verdict + ' is about the junction being unsigned)' : 'on this movement a public road IS on your right (audit verdict ' + AU.verdict + ')'); status = s2; } } }
    }
    else if (!pub.length) { if (!minor.length && !signedSide.length) continue; status = 'main'; conf = 0.8; ev.push(signedSide.length ? 'side road signed: ' + signedSide.map(a => a.yields).join('; ') : 'only ' + minor.map(a => a.yields).join(' / ') + ' joins here: it gives way to everyone'); }
    else if (ownSign || stp || ownLbl) { if (!ovY) continue; status = 'yield'; conf = 0.8; ev.push(stp ? 'STOP on your own road (routes.js step @' + stp.d + ')' : ownSign ? (ownSign.kind === 'stop' ? 'STOP' : 'give-way') + ' on your own road (OSM, ' + ownSign.at + ' m back)' : 'label @' + ownLbl.d + ': ' + ownLbl.text); }
    else if (pub.every(x => x.side === 'ahead')) { continue; }   // plain left turn off a road: give way to oncoming traffic (not a priority-to-the-right case)   // the learner has a STOP / give-way here: other scenarios cover it
    else {
      const rkSide = Math.max(...pub.map(a => RANK[a.hw] ?? 0)), sameRoad = inA.a.name && inA.a.name === outA.a.name || (inA.a.tags.ref && inA.a.tags.ref === outA.a.tags.ref);
      ev.push(`your road: ${inHw}${inA.a.name ? ' "' + inA.a.name + '"' : ''}${inA.a.tags.ref ? ' (road ' + inA.a.tags.ref + ')' : ''}`, 'side: ' + pub.map(a => `${a.side} ${a.hw}${a.name ? ' "' + a.name + '"' : ''}`).join(', '), 'no STOP / give-way mapped on any arm (OSM)');
      if (rkIn >= 4 && sameRoad) { status = 'main'; conf = 0.6; ev.push('cantonal through road: side roads normally have give-way teeth (not mapped)'); }
      else if (rkIn >= 3 && rkSide <= 2 && sameRoad && !zone30) { status = 'likely'; conf = 0.35; ev.push('tertiary through road vs. a smaller side road: could be either, look for give-way teeth on the side road'); }
      else if (rkIn < rkSide && turn === 'straight') { status = 'likely'; conf = 0.4; ev.push('side road is the bigger road'); }
      else { status = 'pr'; conf = 0.6; }
      if (zone30) { ev.push('30 zone: priority to the right is the default'); if (status !== 'main') { status = 'pr'; conf = Math.max(conf, 0.75); } }
      const lim = limitAt(r, d), adv = advPR(ll(n), hIn);
      if (lim >= 60 && !prLbl && !adv && !confirmed.has(n)) { ev.push('outside a built-up area (' + lim + ' km/h): side roads normally carry a give-way'); if (status === 'likely') { status = 'main'; conf = 0.6; } else if (status === 'pr') { status = 'likely'; conf = 0.4; } }
      if (prLbl || adv) { confirmed.add(n); ev.push(prLbl ? 'Street View label @' + prLbl.d + ': ' + prLbl.text : 'Street View coach: ' + adv.do); status = 'pr'; conf = prLbl ? 0.95 : 0.85; }
      else if (confirmed.has(n) && status !== 'main') { ev.push('same junction is confirmed "priority to the right" from another approach (Street View)'); status = 'pr'; conf = 0.85; }
      else if (mainLbl && status !== 'pr') { ev.push('Street View label @' + mainLbl.d + ': ' + mainLbl.text); status = 'main'; conf = 0.85; }
      if ((status === 'pr' || status === 'likely') && !hasRight(pub)) {   // also 'likely' (was: only 'pr'): with no public road on the right there is nobody to give way to, whatever signs the side road has
        if (status === 'likely') ev.push('the side road is on your LEFT only: signed or not, it gives way to you'); status = 'pr_left'; }
      own = rkIn < rkSide && turn !== 'straight' && !sameRoad;
    }
    const names = [...new Set([inA.a.name, ...pub.map(a => a.name), ...A.map(a => a.name)].filter(Boolean))];
    const J = { id: r.id + '@' + Math.round(d), d: Math.round(d), lon: +ll(n)[0].toFixed(6), lat: +ll(n)[1].toFixed(6), node: n, name: names.slice(0, 2).join(' / ') || inHw, status, conf, turn, zone30: !!zone30,
      inHw, inName: inA.a.name, outName: outA.a.name, hIn: Math.round(hIn), evidence: ev, ...(hint ? { hint } : {}), ...(AU ? { audit: AU.n } : {}), arms: A.filter(a => a.side !== 'behind').map(({ _a, ...a }) => a) };
    // not written to the file: the nodes of the (merged) junction for the overrides, the arm the learner leaves by (a 'yield' junction needs it: traffic comes in along it), the --check flag
    { const a = outA.a, rel = dAng(a.b, hIn); Object.defineProperties(J, { _nodes: { value: [n], writable: true }, _own: { value: own && /pr|likely/.test(status) }, _out: { value: { side: rel > 25 && rel < 155 ? 'right' : rel < -25 && rel > -155 ? 'left' : 'ahead', rel: Math.round(rel), hw: a.hw, name: a.name, yields: null, inbound: a.inbound && ROAD.has(a.hw), outbound: a.outbound && ROAD.has(a.hw), pts: a.pts.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]), exit: true } } }); }
    list.push(J);
  }
  list.sort((a, b) => a.d - b.d);
  // merge junction nodes < 28 m apart into one "complex" junction (offset arms, small islands): keep the first, append the arms of the others
  const merged = []; for (const J of list) { const p = merged.at(-1);
    if (p && J.d - p.d < 28 && /^(pr|pr_left|likely)$/.test(p.status) && /^(pr|pr_left|likely)$/.test(J.status)) { p.complex = true; p._nodes = p._nodes.concat(J._nodes); p.parts = (p.parts || [p.d]).concat(J.d); p.arms.push(...J.arms.map(a => ({ ...a, off: J.d - p.d }))); p.conf = Math.max(p.conf, J.conf);
      // strongest wins: pr > likely > pr_left (was: a 'likely' arm on the right of the 2nd node was dropped and the pair stayed 'pr_left')
      if (J.status === 'pr' || (J.status === 'likely' && p.status === 'pr_left')) p.status = J.status; p.evidence.push(...J.evidence.filter(e => !p.evidence.includes(e))); if (J.turn !== 'straight') p.turn = J.turn; }
    else merged.push(J); }
  for (const J of merged) { const pubN = J.arms.filter(a => !a.yields).length; if (pubN >= 2 && /pr/.test(J.status)) J.complex = true;
    for (const o of OV) if ((o.route === r.id || o.route === '*') && Math.abs((o.lon - J.lon) * 76500) < 25 && Math.abs((o.lat - J.lat) * 111200) < 25 && (o.d == null || Math.abs(o.d - J.d) < 60)) { const { route, lon, lat, d, ...rest } = o; Object.assign(J, rest); if (o.why) J.evidence.push('override: ' + o.why); }
    // reviewed corrections per junction node and route pass (they win over everything above)
    for (const o of OVN) if (J._nodes.includes(o.node) && ovPass(o, r.id, J.d)) { ovUsed.add(o); const { node, name, passes, why, reviewer, evidence, was, ...rest } = o;
      if (PASS && J.status !== rest.status) changed.push([J.id, J.status, rest.status, rest.conf ?? J.conf, o.node]);
      if (rest.status !== 'main') delete J.hint; Object.assign(J, rest); J.evidence.push('review 2' + (reviewer ? ' ' + reviewer : '') + ': ' + (why || '') + (evidence && evidence.length ? ' [' + evidence.join(', ') + ']' : ''));
      if (J.status === 'yield') { J.own = J.own || 'give_way'; if (!J.arms.some(a => a.exit)) J.arms.push(J._out); } } }
  out[r.id] = merged.filter(J => J.status !== 'skip');
  for (const J of out[r.id]) if (J._own && /^(pr|likely)$/.test(J.status)) ownChk.push(J);
  for (const J of out[r.id]) rows.push([ri + 1, r.id, J.d, J.status, J.conf.toFixed(2), J.turn, J.name.slice(0, 44), J.arms.map(a => (a.yields ? '(' : '') + a.side[0].toUpperCase() + ':' + a.hw.slice(0, 5) + (a.yields ? ')' : '')).join(' '), J.complex ? 'COMPLEX' : '']);
});
}
writeFileSync(process.env.PR_OUT || new URL('../3d/pr-junctions.json', import.meta.url), JSON.stringify({ generated: new Date().toISOString().slice(0, 10), note: 'tools/pr-junctions.mjs — arms in (brackets) give way to everyone', routes: out }));
const all = process.argv.includes('--all');
for (const row of rows) if (all || row[3] !== 'main') console.log(row.join(' | '));
const cnt = {}; for (const row of rows) cnt[row[3]] = (cnt[row[3]] || 0) + 1; console.log(cnt);
for (const o of OVN) if (!ovUsed.has(o)) console.log('WARNING: override matched no junction (stale d or node?):', o.node, JSON.stringify(o.passes), o.status);
if (changed.length) console.log(changed.length + ' route passes changed by reviewed overrides (data/pr-overrides.json)');
if (process.argv.includes('--overrides')) for (const c of changed) console.log('  ' + c.join(' | '));
// no data source records teeth / a STOP on the learner's OWN arm unless OSM has the node or routes.js a STOP step: list where it is worth a look
if (process.argv.includes('--check')) { console.log('learner comes out of the smaller road at an unsigned junction (look for teeth / STOP on his own arm):'); for (const J of ownChk) console.log('  ' + [J.id, J.status, J.conf, J.turn, J.node, J.name].join(' | ')); }
