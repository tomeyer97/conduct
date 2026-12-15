// Road alignment for tools/next-bake-tiles.mjs: OpenStreetMap ways can lie metres beside the real road (audit: 25 "offset" stretches, up to 5.5 m).
// The aerial photo is painted onto the drawn ribbon, so there the ribbon shows verge / field and the real asphalt is not drawn. This step moves such
// stretches onto the swisstopo swissTLM3D road axis (data/tlm-roads.json: same survey as the photo, the reference tools/centre-fix.mjs uses for the route line).
// Conservative by design:
//  - only drivable ways; roundabout rings, bridges / tunnels and motorways (+ links) are never moved: their nodes are pinned and the ways that join them taper to 0;
//    one-way ways and link roads are not measured either (they only follow the node they share with a moved two-way road);
//  - a stretch moves only where a parallel TLM road axis (classes 8 / 9 / 10 / 11 / 20, no tracks) lies within 8 m, the median displacement over ±30 m is
//    >= TRIG for >= MINLEN along the road (followed across way ends, since OSM cuts ways anywhere); such a run is then extended while the median stays
//    >= KEEP (so the road ends ON the axis, like the centre-fix route line) and tapers in / out over TAPER; never more than MAXS;
//  - nothing moves where the match is ambiguous: two different TLM axes at a similar distance, or another drawn road (not this one's continuation) that is as
//    close to that axis (dual carriageways mapped as two ways over one TLM axis, a parking aisle beside its road);
//  - the graph stays connected: every node id gets ONE displacement (least squares over the ways that meet there: a side road's end moves along the side road
//    to the shifted main axis); the other ways that share a moved node (side roads, footways, tracks) follow it and fade out over TAPER;
//  - moved stretches get extra nodes every <= 8 m (ids < 0) so a sparse straight way can follow the axis and taper where it should.
// Must run BEFORE anything derived from road coordinates (tile lists, TLM widths, bridge decks, "yo" / "ab" profiles): all of them index r.p / r.n.
import { readFileSync } from 'node:fs';
import { WIDTH } from '../3d/next/build.js';

const TRIG = 1, KEEP = .5, MINLEN = 60, TAPER = 30, MAXS = 7, NEAR = 8, EXT = 90, PIECE = 8, CS = 40;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), r2 = v => Math.round(v * 100) / 100;
const drivable = r => r.k in WIDTH && !r.area && r.p.length >= 2 && !/^(track|path|footway|pedestrian|steps|cycleway)$/.test(r.k);
const pinnedWay = r => r.rb || r.bridge || r.tn || /^motorway/.test(r.k);

// TLM road axes -> [[ax, az, bx, bz, class], …] in local metres (loc: lon, lat -> [x, z]); duplicates across the cache tiles dropped
export function loadTlm(file, loc, classes = [8, 9, 10, 11, 20]) { const TLM = JSON.parse(readFileSync(file, 'utf8')), seen = new Set(), S = [];
  for (const tk of Object.keys(TLM).sort()) for (const f of TLM[tk]) { if (!classes.includes(f.o)) continue; for (const L of f.l) { const fk = f.o + ':' + L[0] + ':' + L[L.length - 1] + ':' + L.length; if (seen.has(fk)) continue; seen.add(fk);
    const P = L.map(c => loc(c[0], c[1])); for (let i = 1; i < P.length; i++) if (Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]) > .01) S.push([P[i - 1][0], P[i - 1][1], P[i][0], P[i][1], f.o]); } }
  return S; }

// signed distance (right of travel = +, like 3d/centre-fix.json) from a point with heading (ux, uz) to the nearest parallel TLM axis; null = none / ambiguous
function tlmIndex(segs) { const SG = new Map();
  for (const g of segs) for (let cx = Math.floor((Math.min(g[0], g[2]) - NEAR) / CS); cx <= Math.floor((Math.max(g[0], g[2]) + NEAR) / CS); cx++) for (let cz = Math.floor((Math.min(g[1], g[3]) - NEAR) / CS); cz <= Math.floor((Math.max(g[1], g[3]) + NEAR) / CS); cz++) { const k = cx + ':' + cz; if (!SG.has(k)) SG.set(k, []); SG.get(k).push(g); }
  return (x, z, ux, uz) => { let b = null, b2 = null;
    for (const g of SG.get(Math.floor(x / CS) + ':' + Math.floor(z / CS)) || []) { const sx = g[2] - g[0], sz = g[3] - g[1], sl = Math.hypot(sx, sz); if (Math.abs(sx * ux + sz * uz) / sl < .9) continue;   // must run along the way (±25°)
      const t = clamp(((x - g[0]) * sx + (z - g[1]) * sz) / (sl * sl), 0, 1), fx = g[0] + sx * t - x, fz = g[1] + sz * t - z, along = fx * ux + fz * uz, lat = -fx * uz + fz * ux, dd = Math.hypot(fx, fz);
      if (dd > NEAR || Math.abs(along) > 3) continue;   // beyond the end of that axis: not beside it
      const c = { s: lat, dd, fx: x + fx, fz: z + fz }; if (!b || dd < b.dd) { if (b && Math.abs(b.s - lat) > 2.5 && (!b2 || b.dd < b2.dd)) b2 = b; b = c; } else if (Math.abs(b.s - lat) > 2.5 && (!b2 || dd < b2.dd)) b2 = c; }
    if (b && b2 && b2.dd - b.dd < 1.5) return null;   // two different axes about as near: do not guess
    return b; }; }

// roads: the bake's way list (r.p [[x, z], …] and r.n node ids are rewritten in place). Returns { moved: Map(node id -> [x, z]), stats, log lines }
export function alignRoads(roads, segs, opt = {}) {
  const measure = tlmIndex(segs), W = roads.map((r, ri) => ({ r, ri, drive: drivable(r), pin: pinnedWay(r) })); for (const w of W) w.cand = w.drive && !w.pin && !w.r.oneway && !/_link$|^raceway$/.test(w.r.k);
  // (one-way ways are never measured: they are the carriageways, slip lanes and lane fans of the big junctions, where swisstopo draws one axis for what
  //  OSM draws as several ways; like footways they only follow a moved neighbour at the node they share)
  // ---- samples of every drivable way (nodes + pieces of <= PIECE m): position, heading -------------------------------------------------
  const sample = w => { const P = w.r.p, S = [], nodeS = []; let arc = 0;
    const dirAt = i => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
    for (let i = 0; i < P.length; i++) { const u = dirAt(i); nodeS.push(S.length); S.push({ x: P[i][0], z: P[i][1], ux: u[0], uz: u[1], arc, i, f: 0 });
      if (i < P.length - 1) { const a = P[i], b = P[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]), m = Math.max(1, Math.ceil(l / PIECE)), vx = (b[0] - a[0]) / (l || 1), vz = (b[1] - a[1]) / (l || 1);
        for (let k = 1; k < m; k++) S.push({ x: a[0] + (b[0] - a[0]) * k / m, z: a[1] + (b[1] - a[1]) * k / m, ux: vx, uz: vz, arc: arc + l * k / m, i, f: k / m }); arc += l; } }
    w.S = S; w.nodeS = nodeS; w.len = arc; };
  for (const w of W) if (w.drive) sample(w);
  // every drawn carriageway on a 20 m grid: is another road (not this way's continuation) about as close to the axis this way would move to?
  const RG = new Map(); for (const w of W) if (w.drive) for (const s of w.S) { const k = Math.floor(s.x / 20) + ':' + Math.floor(s.z / 20); if (!RG.has(k)) RG.set(k, []); RG.get(k).push([s.x, s.z, s.ux, s.uz, w.ri]); }
  for (const w of W) if (w.drive) w.ids = new Set(w.r.n);
  const shareC = new Map(), shared = (a, b) => { const k = a.ri + ':' + b.ri; if (!shareC.has(k)) { const L = []; a.r.n.forEach((id, i) => { if (b.ids.has(id)) L.push(a.r.p[i]); }); shareC.set(k, L); } return shareC.get(k); };
  const rival = (w, s, m) => { const lim = Math.max(4.5, m.dd + 1.5);
    for (let ca = -1; ca <= 1; ca++) for (let cb = -1; cb <= 1; cb++) for (const q of RG.get((Math.floor(m.fx / 20) + ca) + ':' + (Math.floor(m.fz / 20) + cb)) || []) { if (q[4] === w.ri || Math.abs(q[2] * s.ux + q[3] * s.uz) < .85 || Math.hypot(q[0] - m.fx, q[1] - m.fz) > lim + 2) continue;
      // distance from the axis point to that road's line through the sample (samples are up to 8 m apart)
      const dx = m.fx - q[0], dz = m.fz - q[1], al = dx * q[2] + dz * q[3]; if (Math.abs(al) > PIECE / 2 + .5 || Math.abs(-dx * q[3] + dz * q[2]) > lim) continue;
      if (shared(w, W[q[4]]).some(p => Math.hypot(p[0] - s.x, p[1] - s.z) < 30)) continue;   // the next way of the same road, or a road that forks off right here
      return true; }
    return false; };
  let nAmb = 0; const rawOf = w => { for (const s of w.S) { const m = measure(s.x, s.z, s.ux, s.uz); if (m && Math.abs(m.s) >= .3 && rival(w, s, m)) { nAmb++; s.raw = null; s.blocked = 1; } else s.raw = m ? m.s : null; } };
  for (const w of W) if (w.cand) rawOf(w);
  const hist = () => { const B = [0, 0, 0, 0, 0, 0, 0], E = [.5, 1.2, 2, 3, 4, 5.5]; let un = 0, tot = 0; for (const w of W) { if (!w.cand) continue; for (let k = 1; k < w.S.length; k++) { const a = w.S[k - 1], b = w.S[k], l = b.arc - a.arc; tot += l; if (a.raw == null || b.raw == null) { un += l; continue; } const v = (Math.abs(a.raw) + Math.abs(b.raw)) / 2; let j = 0; while (j < E.length && v >= E[j]) j++; B[j] += l; } }
    return { km: B.map(v => +(v / 1000).toFixed(2)), noAxisKm: +(un / 1000).toFixed(1), totalKm: +(tot / 1000).toFixed(1) }; };
  const before = hist();
  // ---- how far a way's displacement run goes on beyond its ends: follow the straightest continuation (other candidate ways) for EXT metres ----
  const at = new Map(); for (const w of W) if (w.cand) w.r.n.forEach((id, i) => { if (!at.has(id)) at.set(id, []); at.get(id).push([w, i]); });
  const extend = (w, end) => { const out = []; let cur = w, i = end ? w.r.p.length - 1 : 0, dir = end ? 1 : -1, done = 0; const seen = new Set([w.ri]);   // dir: the sense in which "cur" is being left
    while (done < EXT) { const P = cur.r.p, a = P[i - dir], b = P[i]; if (!a) break; const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, hx = (b[0] - a[0]) / l, hz = (b[1] - a[1]) / l; let best = null, bc = Math.cos(35 * Math.PI / 180);
      for (const [v, j] of at.get(cur.r.n[i]) || []) { if (v === cur || seen.has(v.ri)) continue; for (const d of [1, -1]) { const q = v.r.p[j + d]; if (!q) continue; const m = Math.hypot(q[0] - b[0], q[1] - b[1]) || 1, c = ((q[0] - b[0]) * hx + (q[1] - b[1]) * hz) / m; if (c > bc) { bc = c; best = [v, j, d]; } } }
      if (!best) break; const [v, j, d] = best, a0 = v.S[v.nodeS[j]].arc; seen.add(v.ri);
      for (let k = v.nodeS[j] + d; k >= 0 && k < v.S.length; k += d) { const s = v.S[k], da = Math.abs(s.arc - a0); if (done + da > EXT) break; out.push({ arc: done + da, raw: s.raw == null ? null : s.raw * d * (end ? 1 : -1) }); }
      done += d > 0 ? v.len - a0 : a0; cur = v; i = d > 0 ? v.r.p.length - 1 : 0; dir = d; }
    return out; };
  // ---- per way: median over ±30 m, runs, weights -> the lateral shift at each of its samples ---------------------------------------------
  for (const w of W) { if (!w.cand) continue; const pre = extend(w, 0), post = extend(w, 1), Q = [];
    // (a way left backwards is seen from its other side: extend() already gave those offsets this way's sign)
    for (let k = pre.length - 1; k >= 0; k--) Q.push({ arc: -pre[k].arc, raw: pre[k].raw }); const o0 = Q.length; for (const s of w.S) Q.push({ arc: s.arc, raw: s.raw }); for (const e of post) Q.push({ arc: w.len + e.arc, raw: e.raw });
    let lo = 0, hi = 0; for (let k = 0; k < Q.length; k++) { while (Q[lo].arc < Q[k].arc - 30) lo++; while (hi < Q.length - 1 && Q[hi + 1].arc <= Q[k].arc + 30) hi++; const L = []; for (let j = lo; j <= hi; j++) if (Q[j].raw != null) L.push(Q[j].raw); L.sort((a, b) => a - b); Q[k].med = L.length >= 4 && L.length >= (hi - lo + 1) * .5 ? L[L.length >> 1] : null; }
    for (const q of Q) { q.w = 0; q.v = 0; } let any = false;
    for (let k = 0; k < Q.length; k++) { if (Q[k].med == null || Math.abs(Q[k].med) < TRIG) continue; const sg = Math.sign(Q[k].med); let e = k; while (e + 1 < Q.length && Q[e + 1].med != null && Q[e + 1].med * sg >= TRIG) e++;
      if (Q[e].arc - Q[k].arc >= MINLEN) { let a = k, b = e; while (a > 0 && Q[a - 1].med != null && Q[a - 1].med * sg >= KEEP) a--; while (b + 1 < Q.length && Q[b + 1].med != null && Q[b + 1].med * sg >= KEEP) b++;
        const val = q => clamp(q.raw != null && Math.abs(q.raw - q.med) < 1.5 ? q.raw : q.med, -MAXS, MAXS);
        for (let j = a; j <= b; j++) { Q[j].w = 1; Q[j].v = val(Q[j]); }
        // taper: the value at the end of the run fades out over TAPER (a measured offset of the same sign is used where there is one)
        for (const [from, st] of [[a, -1], [b, 1]]) { const v0 = Q[from].v; for (let j = from + st; j >= 0 && j < Q.length; j += st) { const dd = Math.abs(Q[j].arc - Q[from].arc); if (dd >= TAPER) break; const t = 1 - dd / TAPER, wt = t * t * (3 - 2 * t); if (wt <= Q[j].w) continue; const m = Q[j].med != null && Q[j].med * sg > 0 ? Math.min(Math.abs(Q[j].med), Math.abs(v0)) * sg : v0; Q[j].w = wt; Q[j].v = m * wt; } }
        any = true; }
      k = e; }
    w.S.forEach((s, k) => { const q = Q[o0 + k]; s.sh = any ? q.v : 0; s.meas = q.med != null; }); w.any = any; }
  // ---- extra nodes where a way moves (so it can follow the axis between two far-apart OSM nodes) -----------------------------------------
  let nid = -1, nNew = 0;
  for (const w of W) { if (!w.cand) continue; const r = w.r, S = w.S, n = [], p = [], sh = [], nrm = [], meas = [];
    for (let i = 0; i < r.p.length; i++) { const k0 = w.nodeS[i], k1 = i < r.p.length - 1 ? w.nodeS[i + 1] : k0; let mv = false; for (let k = k0; k <= k1; k++) if (Math.abs(S[k].sh) > .03) mv = true;
      for (let k = k0; k < (i < r.p.length - 1 ? k1 : k0 + 1); k++) { if (k > k0 && !mv) continue; const s = S[k]; n.push(k === k0 ? r.n[i] : nid--); if (k > k0) nNew++; p.push([s.x, s.z]); sh.push(s.sh); nrm.push([-s.uz, s.ux]); meas.push(s.meas); } }
    if (n.length !== r.n.length) { r.n = n; r.p = p; } w.sh = sh; w.nrm = nrm; w.meas = meas; }
  // ---- one displacement per node id ------------------------------------------------------------------------------------------------------
  const occ = new Map(), pos = new Map(), pin = new Set(), props = new Map();
  for (const w of W) w.r.n.forEach((id, i) => { occ.set(id, (occ.get(id) || 0) + 1); pos.set(id, w.r.p[i]); if (w.pin) pin.add(id); if (w.cand && w.meas[i]) { if (!props.has(id)) props.set(id, []); props.get(id).push([w.nrm[i][0], w.nrm[i][1], w.sh[i]]); } });
  const D = new Map();
  for (const id of pin) D.set(id, [0, 0]);
  for (const [id, L] of props) { if (pin.has(id)) continue; let a = 1e-3, b = 0, c = 1e-3, e = 0, f = 0, mx = 0; for (const [nx, nz, s] of L) { a += nx * nx; b += nx * nz; c += nz * nz; e += nx * s; f += nz * s; mx = Math.max(mx, Math.abs(s)); }
    const det = a * c - b * b; let dx = (e * c - b * f) / det, dz = (a * f - b * e) / det; const l = Math.hypot(dx, dz), cap = Math.min(MAXS, mx * 1.6); if (l > cap) { dx *= cap / l; dz *= cap / l; }   // ways meeting at a shallow angle: no long slide along them
    D.set(id, [dx, dz]); }
  // shared nodes nobody measured (footpath crossings, junctions of side roads): they follow the nearest moved node, fading out over TAPER along the ways
  { const adj = new Map(), link = (a, b, l) => { if (!adj.has(a)) adj.set(a, []); adj.get(a).push([b, l]); }; for (const w of W) for (let i = 1; i < w.r.n.length; i++) { const l = Math.hypot(w.r.p[i][0] - w.r.p[i - 1][0], w.r.p[i][1] - w.r.p[i - 1][1]); link(w.r.n[i], w.r.n[i - 1], l); link(w.r.n[i - 1], w.r.n[i], l); }
    const best = new Map(), q = []; for (const [id, d] of D) if (Math.hypot(d[0], d[1]) > .02) { const o = { id, d: 0, src: id }; best.set(id, o); q.push(o); }
    while (q.length) { let m = 0; for (let k = 1; k < q.length; k++) if (q[k].d < q[m].d) m = k; const u = q.splice(m, 1)[0]; if (best.get(u.id) !== u) continue;
      for (const [v, l] of adj.get(u.id) || []) { if (D.has(v)) continue; const d = u.d + l, o = best.get(v); if (d < TAPER && (!o || o.d > d)) { const n = { id: v, d, src: u.src }; best.set(v, n); q.push(n); } } }
    for (const [id, o] of best) if (!D.has(id) && occ.get(id) >= 2) { const s = D.get(o.src), t = 1 - o.d / TAPER; D.set(id, [s[0] * t, s[1] * t]); } }
  for (const [id, c] of occ) if (c >= 2 && !D.has(id)) D.set(id, [0, 0]);   // every shared node is an anchor: two ways can never place it differently
  // ---- new positions: anchors (shared / pinned nodes) take their node displacement; the nodes between them their own shift + the anchors' remainder ----
  const moved = new Map(); let kmMoved = 0, maxMove = 0, nWays = 0; const mh = [0, 0, 0, 0, 0, 0], ME = [1.2, 2, 3, 4, 5.5];
  for (const w of W) { const r = w.r, N = r.n.length, own = i => w.cand ? [w.nrm[i][0] * w.sh[i], w.nrm[i][1] * w.sh[i]] : [0, 0], cum = [0]; for (let i = 1; i < N; i++) cum.push(cum[i - 1] + Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]));
    const anc = []; for (let i = 0; i < N; i++) { const id = r.n[i]; if (D.has(id) && (occ.get(id) >= 2 || pin.has(id))) { const o = own(i), d = D.get(id); anc.push([i, d[0] - o[0], d[1] - o[1]]); } }
    const out = []; let ai = 0, mv = false;
    for (let i = 0; i < N; i++) { while (ai < anc.length && anc[ai][0] < i) ai++; const o = own(i); let dx = o[0], dz = o[1];
      if (ai < anc.length && anc[ai][0] === i) { const d = D.get(r.n[i]); dx = d[0]; dz = d[1]; }
      else { const A = anc[ai - 1], B = anc[ai]; let wa = A ? Math.max(0, 1 - (cum[i] - cum[A[0]]) / TAPER) : 0, wb = B ? Math.max(0, 1 - (cum[B[0]] - cum[i]) / TAPER) : 0; const s = wa + wb; if (s > 1) { wa /= s; wb /= s; } if (A) { dx += A[1] * wa; dz += A[2] * wa; } if (B) { dx += B[1] * wb; dz += B[2] * wb; } }
      const l = Math.hypot(dx, dz); if (l > MAXS) { dx *= MAXS / l; dz *= MAXS / l; } if (l > .005) mv = true; out.push([dx, dz]); }
    if (!mv) continue; nWays++;
    for (let i = 0; i < N; i++) { const l = Math.min(MAXS, Math.hypot(out[i][0], out[i][1])); maxMove = Math.max(maxMove, l); if (i && w.drive) { const m = (l + Math.min(MAXS, Math.hypot(out[i - 1][0], out[i - 1][1]))) / 2, sl = cum[i] - cum[i - 1]; if (m >= .3) kmMoved += sl / 1000; let j = 0; while (j < ME.length && m >= ME[j]) j++; if (m >= .3) mh[j] += sl / 1000; } }
    r.p = r.p.map((q, i) => { const np = [r2(q[0] + out[i][0]), r2(q[1] + out[i][1])]; if (np[0] !== q[0] || np[1] !== q[1]) moved.set(r.n[i], np); return np; }); }
  // ---- after: the same measurement on the new geometry ---------------------------------------------------------------------------------
  for (const w of W) if (w.drive) sample(w); RG.clear(); for (const w of W) if (w.drive) for (const s of w.S) { const k = Math.floor(s.x / 20) + ':' + Math.floor(s.z / 20); if (!RG.has(k)) RG.set(k, []); RG.get(k).push([s.x, s.z, s.ux, s.uz, w.ri]); }
  shareC.clear(); for (const w of W) if (w.drive) w.ids = new Set(w.r.n); const nAmb0 = nAmb; for (const w of W) if (w.cand) rawOf(w); const after = hist();
  return { moved, stats: { bins: '<0.5 | 0.5-1.2 | 1.2-2 | 2-3 | 3-4 | 4-5.5 | >=5.5 m beside the TLM axis (km of candidate ways)', before, after, kmMoved: +kmMoved.toFixed(2), movedBins: '0.3-1.2 | 1.2-2 | 2-3 | 3-4 | 4-5.5 | >=5.5 m moved (km of drivable ways)', movedKm: mh.map(v => +v.toFixed(2)), maxMove: +maxMove.toFixed(2), waysMoved: nWays, nodesAdded: nNew, nodesMoved: moved.size, ambiguousSamples: nAmb0, candidates: W.filter(w => w.cand).length } };
}
