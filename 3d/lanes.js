// Cossonay 3D Drive — lanes: where a road has more than one lane (a second lane in my direction, a turn pocket, a hatched median),
// know which lane the car is in, which lane the route needs, and judge the lane choice (pre-selection, "présélection").
//
// Data: lanes.json (tools/lanes.mjs from the survey data/lanes.json: lanes measured on the 0.1 m aerial photo, anchored by lon/lat and
//   carried to every route / direction that passes the site). Per route a list of PASSES: d0-d1, every lane's centre every `step` m as
//   metres right(+) of the ORIGINAL route line (the app's line may have been moved onto the road centre: SIM.centreShift(d) is subtracted
//   here), its width, direction (1 mine / -1 oncoming / 0 hatching, island), kind (through | pocket | slip | bus | cycle | hatch | island),
//   painted arrows; solid lines; the recommended car centre (`path`); and `req` when the route needs a particular lane:
//   { lanes, name ('left'), label ('the A1 (Yverdon / Bern)'), stay, other, d = decision point, by ('solid' = where the line between the
//   lanes becomes solid | 'speed' = 2 s before the end, no solid line surveyed), open, arrows, end, hint }.
// Rules (Swiss practice: choose the lane early, "se mettre en présélection"; OSR art. 74 arrows are binding once the line is solid, art. 73
//   solid line = no crossing, art. 78 hatched area = no driving; OCR art. 13 preselect in good time, art. 28 signal every lane change):
//   hint      once per pass, `hint` (7 s, >= 100 m before the decision point; for "stay" when the other lane is about to open):
//             "Lane choice: left lane for the A1 (Yverdon / Bern)"  /  "Lanes split: stay in the right lane (the left lane leads to …)"
//   ✗ wrong lane   at the decision point the car's centre is not in a required lane (0.4 m tolerance at the lane edge): ONE fault per pass
//   ✗ solid line   the car's centre crosses a solid line between two lanes of my direction (after the decision point this is the late swerve)
//   ✗ hatching     0.4 m or more of the car over a hatched area / island for 0.8 s at > 10 km/h: one per pass
//   ✗ wrong side   car centre in an oncoming lane for 1.5 s at > 15 km/h, only where freedrive's own "keep right" cannot see it (a one-way
//                  mapped carriageway, or a centre line that is not where the route line is: three-lane roads)
//   ⚠ signal       a change between two lanes of my direction without the indicator of that side in the last 6 s (below 100 km/h only: the
//                  motorway check stays in signals.js)
//   At most one ✗ toast per pass (later ones are only logged). Never judged: autopilot, on rails, parking exercise, paused, off the route,
//   the lane choice of a pass you were teleported into (N / B / J / route change inside the zone where both lanes exist), anything in the
//   first 3 s after a jump; Backspace = lane tracking starts again.
// Lane: SIM.setLaneHook — the assumed lane (autopilot, rails camera, traffic guard) follows `path`: the surveyed through lane, or the
//   required lane from where it opens, instead of line + 1.6 m; blended over 25 m at both ends of a pass (two passes closer than that:
//   straight from one to the other).
// Other traffic: route-path vehicles of traffic.js drive in the surveyed lanes too (trafficSide; ?nolanetraffic switches it off).
// API (window.LANES): init(SIM) · at(d, r?) -> { site, d0, d1, lanes: [{ id, kind, dir, w, arrows, x }], mine, oncoming, req } | null
//   (x = lane centre, metres right of the app's route line, CAR centre) · laneOf(d, offset, r?) -> lane | null · requiredAt(d, r?) -> req | null ·
//   laneCentre(d, r?) -> recommended car centre | null · oncomingCentre(d, r?) -> centre of the nearest oncoming lane | null ·
//   mineAt(d, r?) -> number of lanes in my direction (1 outside surveyed passes: ask SIM.lanesAt too) · freeLeft(d, offset, r?) -> a lane of my
//   direction left of the car · judges(d, r?) -> true where lanes.js judges side / lane changes (freedrive / signals stand down) ·
//   trafficSide(r, d, side, dir, pick) -> where a route-path vehicle of traffic.js really drives (see "other traffic") · laneDelta(r, d) -> how far
//   the lane hook moves the assumed lane at d (traffic.js: learner lane back to the nominal frame of the vehicles' `side`) · cfg · data · log · stats · _tick(dt)
(() => {
  let SIM, S, DATA = null, STEP = 2, tNow = 0;
  const Q = new URLSearchParams(location.search);
  const cfg = { on: !Q.has('nolanes'), hook: !Q.has('nolanehook'), traffic: !Q.has('nolanetraffic') /* other traffic in the surveyed lanes */, eye: 0.3 /* SIM.laneAt is the driver's eye; the car centre is 0.3 m right of it (freedrive P.eyeLeft) */, blend: 25,
    edgeTol: 0.4, hatchOver: 0.5 /* car half width 0.9: centre within w/2 + 0.5 of the hatching = 0.4 m of the car over it */, hatchT: 0.8, hatchV: 10 / 3.6,
    sideT: 1.5, sideV: 15 / 3.6, sigMem: 6, lcCool: 10, hintMs: 5000 };
  const log = [], stats = { hint: 0, ok: 0, fault: 0, warn: 0 };
  const DRIVE = { through: 1, pocket: 1, slip: 1 };
  const sstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const say = (kind, msg, p) => { log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, site: p ? p.s : null, auto: !!S.auto }); if (log.length > 120) log.shift(); };
  const toast = (t, cls, ms) => { try { SIM.toast(t, cls, ms); } catch (e) {} };

  // ---------------- data access ----------------
  function prep(r) { if (!r) return null; if (r._lanes) return r._lanes; if (!DATA) return null; const L = (DATA.routes && DATA.routes[r.id]) || [];
    for (const p of L) { p.n = p.path.length; p.st = 'idle'; p.mineN = p.lanes.filter(l => l.dir === 1 && DRIVE[l.kind]).length;
      for (const l of p.lanes) { l.i0 = l.x.findIndex(v => v != null); l.i1 = l.x.findLastIndex(v => v != null); }   // where the lane exists (other traffic blends in / out at its ends)
      // which solid lines lie between two lanes of MY direction (judged as "crossed a solid line"); a centre line is the wrong-side judge's business
      for (const s of p.solid || []) { const dm = (s.d0 + s.d1) / 2, k = Math.round((dm - p.d0) / STEP), sx = s.x[Math.round((dm - s.d0) / STEP)]; let a = false, b = false;
        for (const l of p.lanes) if (l.dir === 1 && DRIVE[l.kind] && l.x[k] != null && sx != null) { if (l.x[k] < sx) a = true; else b = true; } s.mine = a && b; } }
    return r._lanes = L; }
  function passAt(r, d, pad = 0) { const L = r && (r._lanes || prep(r)); if (!L) return null; for (let i = 0; i < L.length; i++) { const p = L[i]; if (d < p.d0 - pad) return null; if (d <= p.d1 + pad) return p; } return null; }
  // value of a sampled array (from d0, every STEP m) at d; null where the lane does not exist
  function val(a, d0, d) { const k = (d - d0) / STEP, i = Math.floor(k); if (k < 0 || i >= a.length) return null; const v = a[i]; if (v == null) return null; const w = i + 1 < a.length ? a[i + 1] : null; return w == null ? v : v + (w - v) * (k - i); }
  const shift = (r, d) => SIM.centreShift ? SIM.centreShift(d, r) : 0;
  function at(d, r = S.r) { if (!cfg.on) return null; const p = passAt(r, d); if (!p) return null; const sh = shift(r, d), lanes = []; let mine = 0, onc = 0;
    for (const l of p.lanes) { const x = val(l.x, p.d0, d); if (x == null) continue; lanes.push({ id: l.id, kind: l.kind, dir: l.dir, w: l.w, arrows: l.arrows, x: x - sh }); if (DRIVE[l.kind]) { if (l.dir === 1) mine++; else if (l.dir === -1) onc++; } }
    lanes.sort((a, b) => a.x - b.x); return { site: p.s, d0: p.d0, d1: p.d1, lanes, mine, oncoming: onc, req: p.req && d <= p.req.end ? p.req : null, pass: p }; }
  // the drivable lane whose band holds the car centre (nearest centre when two overlap in a taper); tol = how far outside the paint still counts
  function laneOf(d, off, r = S.r, tol = 0.25) { const A = at(d, r); if (!A) return null; let best = null, bd = 1e9;
    for (const l of A.lanes) { if (!DRIVE[l.kind]) continue; const e = Math.abs(off - l.x); if (e <= l.w / 2 + tol && e < bd) { bd = e; best = l; } } return best; }
  const requiredAt = (d, r = S.r) => { const p = cfg.on ? passAt(r, d) : null; return p && p.req && d <= p.req.end ? p.req : null; };
  function laneCentre(d, r = S.r) { const p = cfg.on ? passAt(r, d) : null; if (!p) return null; const x = val(p.path, p.d0, d); return x == null ? null : x - shift(r, d); }
  function oncomingCentre(d, r = S.r) { const A = at(d, r); if (!A) return null; const c = laneCentre(d, r); let best = null;
    for (const l of A.lanes) if (l.dir === -1 && DRIVE[l.kind] && (best == null || Math.abs(l.x - (c || 0)) < Math.abs(best - (c || 0)))) best = l.x; return best; }
  const mineAt = (d, r = S.r) => { const A = at(d, r); return A ? Math.max(1, A.mine) : 1; };
  function freeLeft(d, off, r = S.r) { const A = at(d, r); if (!A) return false; const me = laneOf(d, off, r, 0.6); return A.lanes.some(l => l.dir === 1 && DRIVE[l.kind] && l.x < (me ? me.x : off) - 1.5); }
  const judges = (d, r = S.r) => !!(cfg.on && passAt(r, d));

  // ---------------- the assumed lane (core laneAt hook) ----------------
  // target = the surveyed path (car centre) - eye offset, in the app's frame; full inside the pass, blended to the default over cfg.blend outside
  // the passes around d: [the one d is in], or [the one before, the one after] when their ends are within `pad`
  function around(r, d, pad) { const L = r && (r._lanes || prep(r)); if (!L) return null; let A = null, B = null;
    for (const p of L) { if (d >= p.d0 && d <= p.d1) return [p]; if (p.d1 < d) A = p; else { B = p; break; } }
    if (A && d - A.d1 > pad) A = null; if (B && B.d0 - d > pad) B = null; return A || B ? [A, B] : null; }
  // fn(pass, d inside it) -> target | null, carried past the ends of a pass: back to the default o over `blend`; between two passes whose blends
  // would overlap straight from the end of one to the start of the other (was: the earlier pass won for `blend` m INTO the next one, then a jump).
  // stretch: a big sideways move takes longer (12 m per metre, at most 90 m): other traffic must not swerve
  function carried(r, d, o, fn, blend, stretch) { const P = around(r, d, stretch ? 180 : 2 * blend); if (!P) return o; if (P.length === 1) { const x = fn(P[0], d); return x == null ? o : x; }
    const [A, B] = P, xa = A ? fn(A, A.d1) : null, xb = B ? fn(B, B.d0) : null, bl = x => stretch ? Math.min(90, Math.max(blend, 12 * Math.abs(x - o))) : blend;
    if (xa != null && xb != null && B.d0 - A.d1 < bl(xa) + bl(xb)) return xa + (xb - xa) * sstep((d - A.d1) / (B.d0 - A.d1));
    const wa = xa == null ? 0 : sstep(1 - (d - A.d1) / bl(xa)), wb = xb == null ? 0 : sstep(1 - (B.d0 - d) / bl(xb));
    return wa > 0 ? o + (xa - o) * wa : wb > 0 ? o + (xb - o) * wb : o; }
  const pathAt = (p, d) => { let x = val(p.path, p.d0, d); for (let j = 1, k = Math.round((d - p.d0) / STEP); j < 30 && x == null; j++) x = p.path[k - j] != null ? p.path[k - j] : p.path[k + j]; return x; };   // the recommended car centre (original frame); nearest sample where the path has a hole
  function laneHook(r, d, o) { if (!cfg.on || !cfg.hook || !DATA) return o;
    return carried(r, d, o, (p, dc) => { const x = pathAt(p, dc); return x == null ? null : x - shift(r, dc) - cfg.eye; }, cfg.blend, false); }

  // ---------------- other traffic in the surveyed lanes ----------------
  // traffic.js builds a route-path vehicle's path from its NOMINAL offset `side` (m right of the app's line: +1.6 = the lane with the route,
  // -1.65 = the oncoming lane, -1.9 with the route = the lane on my left on the motorway) and asks here once per path point. Inside a pass:
  //   with the route (side 0.8 … 2.4)   -> the recommended path: these cars follow the route line, so they need the lane the route needs (and
  //                                        turn with it: the only way a car gets into a turn pocket)
  //   with the route, on my left        -> the lane of my direction nearest to that offset (motorway overtaker stays in its lane)
  //   against the route (-1.0 … -2.4)   -> an oncoming THROUGH lane: their right-hand one for 7 of 10 cars, else the next one (`pick` 0…1, the same
  //                                        for the whole path); where the chosen lane begins / ends they merge over 30 m into the one that goes on
  // never hatching, islands, slips or pockets of the other direction. Blended over cfg.blend at both ends of the pass; no pass, parked cars,
  // cyclists, the far carriageway of the motorway (side outside the bands): unchanged.
  const laneX = (l, k) => { const i = k < l.i0 ? l.i0 : k > l.i1 ? l.i1 : Math.floor(k), a = l.x[i], b = k > i && i < l.i1 ? l.x[i + 1] : null; return a == null ? null : b == null ? a : a + (b - a) * (k - i); };   // clamped to where the lane exists
  function trafficSide(r, d, side, dir, pick = 0.5) { if (!cfg.on || !cfg.traffic || !DATA) return side;
    const what = dir > 0 ? (side >= 0.8 && side <= 2.4 ? 1 : side <= -1.2 && side >= -2.6 ? 2 : 0) : (side <= -1 && side >= -2.4 ? 3 : 0); if (!what) return side;
    return carried(r, d, side, (p, dc) => { const k = (dc - p.d0) / STEP, sh = shift(r, dc); let x = null;
      if (what === 1) x = pathAt(p, dc);
      else if (what === 2) { let bd = 2.5; for (const l of p.lanes) if (l.dir === 1 && (l.kind === 'through' || l.kind === 'slip') && k >= l.i0 && k <= l.i1) { const e = Math.abs(laneX(l, k) - sh - side); if (e < bd) { bd = e; x = laneX(l, k); } } }
      else { const O = p._onc || (p._onc = p.lanes.filter(l => l.dir === -1 && l.kind === 'through' && l.i0 >= 0).sort((a, b) => a.x[a.i0] - b.x[b.i0]));   // their right-hand lane first
        if (!O.length) return null; const c = O[O.length === 1 || pick < 0.7 ? 0 : 1 + Math.min(O.length - 2, Math.floor((pick - 0.7) / 0.3 * (O.length - 1)))];
        const wc = sstep(Math.min(c.i0 > 0 ? k - c.i0 : 1e9, c.i1 < p.n - 1 ? c.i1 - k : 1e9) * STEP / 30 + 0.5);   // 1 inside the chosen lane, 0 from 15 m past where it ends INSIDE the pass
        let o = null, bd = 1e9; for (const l of O) if (l !== c && k >= l.i0 && k <= l.i1) { const e = Math.abs(laneX(l, k) - laneX(c, k)); if (e < bd) { bd = e; o = l; } }   // the lane that goes on where the chosen one does not
        if (o) x = laneX(o, k) + (laneX(c, k) - laneX(o, k)) * wc; else return wc > 0 ? side + (laneX(c, k) - sh - side) * wc : null; }
      return x == null ? null : x - sh; }, cfg.blend, what === 3 /* with the route: exactly like the learner's assumed lane (the hook) */); }
  // how far the lane hook moves the assumed lane at d: traffic.js compares the learner's lane with the vehicles' nominal `side`
  const laneDelta = (r, d) => laneHook(r, d, 1.6) - 1.6;

  // ---------------- judge ----------------
  let lastR = null, prevD = 0, prevOff = null, cur = null, curT = 0, cand = null, hatchT = 0, sideT = 0, lcCool = 0, grace = 0; const sigSeen = { left: -99, right: -99 };
  const zone0 = p => p.req ? Math.min(Math.max(p.req.split != null ? p.req.split : p.req.open, p.req.hint), p.req.d - 60) : p.d1;   // the choice zone (both lanes exist, or the last 60 m): a teleport into it = the lane choice of this pass is not judged. Not before the heads-up: on a long multi-lane road (lanes side by side for 300 m and more) whoever is put down before it still gets the hint and 7 s
  function reset(r, d) { lastR = r; prevD = d; prevOff = null; cur = cand = null; curT = hatchT = sideT = 0; grace = 3;   // 3 s after any jump nothing is judged (the car is being put down)
    for (const p of prep(r) || []) { p.st = d > zone0(p) && d < p.d1 ? 'skip' : 'idle'; p.hinted = d > (p.req ? p.req.d - 15 : p.d0); p.faulted = p.hatched = p.sided = false; for (const s of p.solid || []) s.side = 0; } }
  function fault(p, msg, ms = 6000) { say('fault', msg, p); if (p.faulted || S.auto) return false; p.faulted = true; stats.fault++; toast('✗ ' + msg, 's3', ms); return true; }
  // what the lane the car is in is called, counted over the lanes of my direction at this point (was: the name of ONE other lane, wrong with three lanes and more)
  const nameOf = (A, me) => { const M = A.lanes.filter(l => l.dir === 1 && DRIVE[l.kind]), i = M.findIndex(l => l.id === me.id), n = M.length; return i < 0 || n < 2 ? null : i === 0 ? 'left' : i === n - 1 ? 'right' : n === 3 ? 'middle' : ['', 'second', 'third', 'fourth'][i] || null; };
  const by = q => q.by === 'solid' ? 'before the line becomes solid' : q.arrows != null ? 'before the arrows' : 'in good time';
  function tick(dt) {
    const r = SIM.route, F = window.FREEDRIVE; if (!cfg.on || !DATA || !r || SIM.loading || S.mode !== 'drive' || S.paused) return;
    tNow += dt; const d = SIM.d; if (S.signal) sigSeen[S.signal] = tNow; lcCool -= dt; grace -= dt;
    if (r !== lastR || Math.abs(d - prevD) > 15) reset(r, d);
    const L = prep(r); if (!L || !L.length) { prevD = d; return; }
    // heads-up (also on autopilot and on rails: it is information, not a verdict)
    for (const p of L) { const q = p.req; if (!q || p.hinted || p.st === 'skip') continue; if (d < q.hint) break; if (d > q.d - 15) { p.hinted = true; continue; }
      p.hinted = true; stats.hint++; const m = q.stay ? `Lanes split ahead: stay in the ${q.name} lane` + (q.other ? ` (the ${q.other.name} lane leads to ${q.other.label})` : '') : `Lane choice: ${q.name} lane for ${q.label}`;
      say('hint', m, p); toast(m, '', cfg.hintMs); break; }
    const free = F && F.active && !F.parking && !F.offRoute, p = free ? passAt(r, d) : null;
    if (!p) { prevD = d; prevOff = null; cur = cand = null; hatchT = sideT = 0; return; }
    const off = F.offset, A = at(d, r), v = SIM.v;
    if (prevOff != null && Math.abs(off - prevOff) > 1.5) { cur = cand = null; for (const s of p.solid || []) s.side = 0; }   // Backspace / a parking put-back moved the car sideways in one frame: start tracking again
    const me = laneOf(d, off, r), choice = p.st !== 'skip' && !S.auto /* lane choice + solid line: not after a teleport into the choice zone */, judge = grace <= 0 && !S.auto;
    // 1. pre-selection at the decision point
    const q = p.req; if (q && p.st === 'idle' && prevD < q.d && d >= q.d) { p.st = 'done'; const ok = A.lanes.some(l => q.lanes.includes(l.id) && Math.abs(off - l.x) <= l.w / 2 + cfg.edgeTol) && !(me && !q.lanes.includes(me.id) && Math.abs(off - me.x) < me.w / 2 - cfg.edgeTol);
      if (ok) { if (!S.auto) stats.ok++; say('ok', `In the ${q.name} lane for ${q.label}`, p); }
      else fault(p, `Wrong lane: the ${q.name} lane leads to ${q.label}` + (me && !q.lanes.includes(me.id) && nameOf(A, me) ? `, you are in the ${nameOf(A, me)} lane` : '') + ` — choose your lane ${by(q)}`, 7000); }
    // 2. solid line between two lanes of my direction
    for (const s of p.solid || []) { if (!s.mine || d < s.d0 || d > s.d1) { s.side = 0; continue; } const sx = val(s.x, s.d0, d); if (sx == null) continue; const e = off - (sx - shift(r, d)), sd = e > 0.3 ? 1 : e < -0.3 ? -1 : 0;
      if (sd && s.side && sd !== s.side && choice) fault(p, 'You crossed a solid line: change lanes before it, not over it');
      if (sd) s.side = sd; }
    // 3. hatched area / island
    let onH = false; for (const l of A.lanes) if ((l.kind === 'hatch' || l.kind === 'island') && Math.abs(off - l.x) < l.w / 2 + cfg.hatchOver) onH = l;
    hatchT = onH && v > cfg.hatchV ? hatchT + dt : 0;
    if (hatchT > cfg.hatchT && !p.hatched && judge) { p.hatched = true; fault(p, onH.kind === 'island' ? 'You are driving over the traffic island: keep to your lane' : 'You are driving over the hatched area: keep to your lane'); }
    // 4. wrong side: in an oncoming lane, where freedrive's keep-right cannot see it
    const fdSees = false /* freedrive.js keep-right stands down wherever lanes are judged (LANES.judges), so the side is judged here for the whole pass */, excuse = (window.BIKES && BIKES.overtaking) || (window.CALMING && CALMING.excuse && CALMING.excuse(d)) || r.turns.some(t => t.d > d - 20 && t.d < d + 30);
    sideT = me && me.dir === -1 && v > cfg.sideV && !fdSees && !excuse && !(F.gear === 'R') ? sideT + dt : 0;
    if (sideT > cfg.sideT && !p.sided && judge) { p.sided = true; fault(p, 'Wrong side of the road: that lane is for oncoming traffic — keep right'); }
    // 5. lane change between two lanes of my direction needs a signal (the lane is "mine" once the centre has been in it for 0.4 s)
    const m = me && me.dir === 1 ? me.id : null;
    if (m !== cand) { cand = m; curT = 0; } else if (m && m !== cur) { curT += dt; if (curT > 0.4) { const a = cur && A.lanes.find(l => l.id === cur), b = me;
        if (a && judge && (SIM.limitAt(d) || 50) < 100 && lcCool <= 0) { const side = b.x < a.x ? 'left' : 'right';
          if (S.signal !== side && tNow - sigSeen[side] > cfg.sigMem) { lcCool = cfg.lcCool; stats.warn++; const msg = `Lane change to the ${side} without signalling`; say('warn', msg, p); toast('⚠ ' + msg, '', 3200); } }
        cur = m; } }
    prevD = d; prevOff = off;
  }

  window.LANES = {
    cfg, log, stats, get data() { return DATA; }, at, laneOf, requiredAt, laneCentre, oncomingCentre, mineAt, freeLeft, judges, trafficSide, laneDelta, _tick: dt => tick(dt), _hook: laneHook,
    async init(sim) { SIM = sim; S = SIM.state;
      try { DATA = await (await fetch('lanes.json', { cache: 'no-cache' })).json(); STEP = DATA.step || 2; } catch (e) { console.warn('lanes.json missing: no lane model', e); DATA = null; return; }
      for (const r of SIM.ROUTES || []) delete r._lanes;
      if (SIM.setLaneHook) SIM.setLaneHook(laneHook);
      SIM.onRoute(r => { try { reset(r, SIM.d); } catch (e) { console.error('lanes route', e); } });
      SIM.onTick(dt => { try { tick(dt); } catch (e) { console.error('lanes', e); } });
      if (SIM.route) reset(SIM.route, SIM.d); },
  };
})();
