// Cossonay 3D Drive — roundabout traffic (rbt): at every roundabout of the route a vehicle regularly circulates on the ring
// and arrives from the learner's LEFT just as the learner reaches the give-way line, so that giving way is practised on
// (nearly) every approach, not only at the two scripted roundabout scenarios of scenarios.js.
//
// Geometry: roundabouts.json (OSM rings + their arms, built by tools/fetch-roundabouts.mjs; nothing is fetched at runtime).
// Every stretch of the route that runs on a ring becomes a "site" (dE = route metre where the learner meets the ring).
// The vehicle comes in on another arm, drives counter-clockwise on the ring and then either
//   'pass'   crosses the learner's entry and leaves at a later exit  => the learner must give way
//   'exits'  indicates right and leaves at the exit just BEFORE the learner's entry => the learner may go (read the indicator)
//   'two'    two vehicles in a row, both pass          'mixed'  the first one exits, a second one right behind it passes
// How often: RBT.cfg.p[traffic level] (share of the approaches on which a vehicle comes); the vehicle's speed is steered so
// that it reaches the learner's entry about 1–2 s after the learner reaches the line.
// Judging (like scenarios.js' YieldScenario): entering while a passing vehicle is within 2.6 s (or 9 m) of the entry = fault
// (toast class s3; examiner.js maps the text to its 'roundabout' lines); waiting / slowing until it has passed = ✓;
// entering while the vehicle signals and leaves = ✓; stopping for a vehicle that was leaving = a tip. Autopilot runs wait
// for the vehicle and are not scored. Skipped where a scripted roundabout scenario (cossMini / penthRing) is placed.
// Never a deadlock: the vehicle keeps an IDM gap to the learner; if the learner stands with the nose on the ring and both
// wait, the vehicle drives around after 3 s; a vehicle that stands for 15 s is removed.
// API (window.RBT): cfg, sites, stats, log, force ('pass' | 'exits' | 'two' | 'mixed' | 'none' for tests), on, _tick(dt).
(() => {
  let SIM, S, T, RINGS = [], sites = [], lastD = 0, hooked = false, routeFor = null;
  const cfg = {
    p: { light: 0.35, normal: 0.65, heavy: 0.9, rush: 0.92 },                    // share of approaches with a vehicle on the ring
    mix: {                                                                        // what comes, given that something comes
      light: { pass: 0.62, exits: 0.3, two: 0.04, mixed: 0.04 }, normal: { pass: 0.55, exits: 0.25, two: 0.12, mixed: 0.08 },
      heavy: { pass: 0.48, exits: 0.2, two: 0.2, mixed: 0.12 }, rush: { pass: 0.4, exits: 0.14, two: 0.3, mixed: 0.16 } },
    refill: { light: 0, normal: 0.5, heavy: 1, rush: 2 },   // more vehicles if the first ones are through long before the learner arrives
    nearS: 2.6,          // fault if the vehicle is less than this many seconds (or 9 m) from the learner's entry when the learner drives onto the ring
    vArm: 9, armIn: 95, armOut: 110, lane: 1.5,
  };
  const stats = { approaches: 0, withCar: 0, ok: 0, faults: 0, tips: 0 }, log = [];
  const rad = Math.PI / 180, ORG = [6.51, 46.61], KX = 111320 * Math.cos(ORG[1] * rad), KY = 110540;   // same flat frame as traffic.js
  const xy = p => [(p[0] - ORG[0]) * KX, (p[1] - ORG[1]) * KY], LL = p => [ORG[0] + p[0] / KX, ORG[1] + p[1] / KY];
  const hyp = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), clamp = (v, a, b) => v < a ? a : v > b ? b : v, rnd = (a, b) => a + Math.random() * (b - a);
  const mod = (a, n) => ((a % n) + n) % n;
  const NAMES = { car: 'car', van: 'van', bus: 'PostBus', truck: 'truck' };
  const level = () => { const l = window.SETTINGS ? SETTINGS.get('traffic') : T && T.densityLevel; return cfg.p[l] != null ? l : 'normal'; };

  // ---------------- geometry ----------------
  function cumOf(P) { const c = [0]; for (let i = 1; i < P.length; i++) c.push(c[i - 1] + hyp(P[i - 1], P[i])); return c; }
  function at(P, cum, s) { s = clamp(s, 0, cum[cum.length - 1]); let i = 1; while (i < cum.length - 1 && cum[i] < s) i++; const t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
    return [P[i - 1][0] + (P[i][0] - P[i - 1][0]) * t, P[i - 1][1] + (P[i][1] - P[i - 1][1]) * t]; }
  function proj(P, cum, p) { let best = { dist: 1e9, s: 0 };   // nearest point of a polyline: { dist, s }
    for (let i = 1; i < P.length; i++) { const ax = P[i - 1][0], ay = P[i - 1][1], ex = P[i][0] - ax, ey = P[i][1] - ay, L2 = ex * ex + ey * ey || 1, t = clamp(((p[0] - ax) * ex + (p[1] - ay) * ey) / L2, 0, 1), q = Math.hypot(ax + ex * t - p[0], ay + ey * t - p[1]);
      if (q < best.dist) best = { dist: q, s: cum[i - 1] + t * Math.sqrt(L2) }; } return best; }
  const ringAt = (g, s) => at(g.xy, g.cum, mod(s, g.circ));
  function prep(g) { g.xy = g.pts.map(xy); g.cum = cumOf(g.xy); g.circ = g.cum[g.cum.length - 1]; g.cxy = xy(g.c);
    for (const a of g.arms) { a.xy = a.pts.map(xy); a.cum = cumOf(a.xy); a.sA = g.cum[Math.min(a.i, g.cum.length - 1)] % g.circ; } return g; }
  // an arm as a driven line: dir 'in' = towards the ring, 'out' = away from it; the two-way part is driven 1.5 m right of the OSM line
  function armPath(a, dir, L) { const P = a.xy, n = P.length, out = [], two0 = a.tw === 0, sgn = dir === 'out' ? 1 : -1; L = Math.min(L, a.cum[n - 1]);
    const pt = j => { const p = P[j], q0 = P[Math.max(0, j - 1)], q1 = P[Math.min(n - 1, j + 1)], l = hyp(q0, q1) || 1, tx = (q1[0] - q0[0]) / l, ty = (q1[1] - q0[1]) / l, off = a.tw >= 0 && j >= a.tw ? cfg.lane * sgn : 0;
      return [p[0] + ty * off, p[1] - tx * off]; };   // right of the outward tangent (tx, ty) is (ty, -tx)
    const lerp = (j, s) => { const A = pt(j - 1), B = pt(j), t = (s - a.cum[j - 1]) / ((a.cum[j] - a.cum[j - 1]) || 1); return [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t]; };
    const near = two0 ? Math.min(6, L * 0.4) : 0;   // a two-way arm meets the ring at one node: leave the last metres to the blend onto the ring
    for (let j = 0; j < n; j++) { const s = a.cum[j];
      if (s < near) { if (j + 1 < n && a.cum[j + 1] > near) out.push(lerp(j + 1, near)); continue; }
      if (s > L) { if (j > 0 && a.cum[j - 1] < L) out.push(lerp(j, L)); break; }
      out.push(pt(j)); }
    return dir === 'in' ? out.reverse() : out; }

  // ---------------- sites: where the route drives onto a ring ----------------
  function mkSite(r, g, dE, dX) {
    const P = d => xy(SIM.pointAt(clamp(d, 0, r._len), r)), sE = proj(g.xy, g.cum, P(dE)).s, pA = P(dE - 14), minUp = g.mini ? 5 : 7;
    const arms = g.arms.map(a => ({ a, up: mod(sE - a.sA, g.circ), down: mod(a.sA - sE, g.circ), own: proj(a.xy, a.cum, pA).dist < 6 }));
    const srcs = arms.filter(x => x.a.in && !x.own && x.up >= minUp && x.up <= g.circ - 4 && x.a.cum[x.a.cum.length - 1] >= 30);
    return { id: (g.mini ? 'mini' : 'ring') + g.id + '@' + Math.round(dE), g, dE, dX, sE, lineD: dE - 5, enterD: dE - 3.5, arms, srcs, st: 'idle', cars: [], plan: [] };
  }
  function buildSites(r) { const out = []; if (!r || !r._len) return out; const len = r._len;
    for (const g of RINGS) { const R0 = g.r + 14, wins = []; let win = null;
      for (let d = 0; d <= len; d += 5) { const p = xy(SIM.pointAt(d, r));
        if (Math.abs(p[0] - g.cxy[0]) < R0 && Math.abs(p[1] - g.cxy[1]) < R0) { if (!win) win = [d, d]; win[1] = d; } else if (win) { wins.push(win); win = null; } }
      if (win) wins.push(win);
      for (const w of wins) { let a = null, b = null; const flush = () => { if (a != null && b - a >= 2.5 && a > 60 && b < len - 30) out.push(mkSite(r, g, a, b)); a = b = null; };
        for (let d = Math.max(0, w[0] - 6); d <= Math.min(len, w[1] + 6); d += 0.5) { const p = xy(SIM.pointAt(d, r)), on = g.mini ? hyp(p, g.cxy) <= g.r + 0.05 : proj(g.xy, g.cum, p).dist < 1.4;
          if (on) { if (a == null) a = d; b = d; } else if (a != null && d - b > 4) flush(); }
        flush(); } }
    return out.sort((a, b) => a.dE - b.dE); }

  // the vehicle's line: in on `src`, counter-clockwise on the ring, out at an exit. Returns { pts (lon/lat), cs, exS, ringS0, len, variant } or null
  function buildPath(site, src, variant) { const g = site.g; let ex = null;
    if (variant === 'exits') { const c = site.arms.filter(x => x.a.out && x !== src && x.up <= src.up - 4 && x.up < g.circ * 0.6).sort((p, q) => p.up - q.up); ex = c[0] || null; }
    else { let c = site.arms.filter(x => x.a.out && x !== src && x.down >= 4 && x.down + src.up <= g.circ - 2); if (!c.length) c = site.arms.filter(x => x.a.out && x !== src && x.down >= 4 && x.down <= g.circ - 3);
      if (!c.length && src.a.out) c = [src];   // a roundabout with two roads: the only vehicle that crosses your entry is one that turns back
      ex = c.length ? c[(Math.random() * c.length) | 0] : null; }
    if (!ex) return null;
    const inXY = armPath(src.a, 'in', cfg.armIn), outXY = armPath(ex.a, 'out', cfg.armOut), a0 = src.a.tw === 0 ? 3 : 0, a1 = ex.a.tw === 0 ? 3 : 0;
    const s0 = src.a.sA + a0, ringLen = (variant === 'exits' ? src.up - ex.up : src.up + ex.down) - a0 - a1; if (ringLen < 3 || inXY.length < 2 || outXY.length < 1) return null;
    const ss = []; const n = Math.max(2, Math.ceil(ringLen / 2)); for (let k = 0; k <= n; k++) ss.push(ringLen * k / n);
    const sc = src.up - a0; if (variant !== 'exits') { ss.push(sc); ss.sort((p, q) => p - q); }
    const ringXY = ss.map(s => ringAt(g, s0 + s)), P = [...inXY, ...ringXY, ...outXY], cum = cumOf(P), i0 = inXY.length, i1 = i0 + ringXY.length - 1;
    return { variant, pts: P.map(LL), len: cum[cum.length - 1], ringS0: cum[i0], exS: cum[i1], cs: variant === 'exits' ? null : cum[i0 + ss.indexOf(sc)], vRing: clamp(Math.sqrt(2.3 * g.r), 2.6, 7) };
  }
  // rough travel time from s to the target point (before the actor exists)
  // (on the slow side on purpose: a vehicle that set off a little early is simply held back, one that set off late cannot catch up)
  const tRough = (p, s, tgt) => Math.max(0, Math.min(tgt, p.ringS0) - s) / (cfg.vArm * 0.62) + Math.max(0, tgt - Math.max(s, p.ringS0)) / (p.vRing * 0.85);
  // travel time of a live actor from where it is to s = tgt at its normal speed (bend caps of its path included)
  function eta(a, tgt, cruise) { const P = a.P, cum = P.cum, s = a.s; let t = 0; if (tgt <= s) return 0;
    for (let i = Math.max(0, a.i | 0); i < P.n - 1 && cum[i] < tgt; i++) { const p = Math.max(s, cum[i]), q = Math.min(tgt, cum[i + 1]); if (q > p) t += (q - p) / Math.max(1.2, Math.min(cruise, P.cap[i])); } return t; }
  // seconds until the learner is at the give-way line (assumes it slows to about 15 km/h on the way)
  const tLearner = left => left <= 0 ? 0 : left / (SIM.v > 5 ? (SIM.v + 4.5) / 2 : Math.max(SIM.v, 3.5));

  // ---------------- vehicles ----------------
  function pickKind(g) { const x = Math.random(); return g.mini || g.r < 8 ? (x < 0.85 ? 'car' : 'van') : x < 0.72 ? 'car' : x < 0.88 ? 'van' : x < 0.94 ? 'truck' : 'bus'; }
  function spawnCar(site, path, s0, v0, lead) { const kind = pickKind(site.g), vA = site.g.mini ? Math.min(cfg.vArm, 6.2) : kind === 'bus' || kind === 'truck' ? cfg.vArm * 0.82 : cfg.vArm;
    let a; try { a = T.spawn({ kind, path: path.pts, speed: vA, v0: Math.min(v0 ?? vA, vA), s0: Math.max(0, s0 || 0), tag: 'rbt', atEnd: 'remove', signal: null }); } catch (e) { console.warn('rbt: spawn failed', e); return null; }
    const c = { a, kind, name: NAMES[kind], path, variant: path.variant, vA, lead: !!lead, commit: !lead, stopT: 0, passed: false, tgt: path.variant === 'exits' ? path.exS : path.cs,
      rem() { return path.cs == null ? Infinity : path.cs - a.s; },
      get gone() { return a.removed; } };
    site.cars.push(c); site.cameN++; return c; }
  const scripted = site => { const SC = window.SCENARIOS; return !!(SC && SC.enabled && (SC.list || []).some(s => /^(cossMini|penthRing)@/.test(s.id || '') && Math.abs(s.at - site.dE) < 45)); };
  function roll(site) {
    Object.assign(site, { st: 'quiet', cars: [], plan: [], variant: 'none', entered: false, looked: false, waitedFor: false, waitedExit: false, gaveWay: 0, cameN: 0, exitN: 0, auto: false, autoLook: false, refills: 0, path0: null, src: null, lastS0: 0 });
    if (scripted(site)) { site.st = 'skip'; site.variant = 'scripted'; return; }
    stats.approaches++; const lv = level(), f = RBT.force;
    if (!site.srcs.length || f === 'none' || (!f && Math.random() >= cfg.p[lv])) return;
    let v = f; if (!v) { let x = Math.random(); const m = cfg.mix[lv]; for (const k in m) { if (x < m[k]) { v = k; break; } x -= m[k]; } v = v || 'pass'; }
    // the source arm: any road that leads onto the ring upstream of the learner's entry (for 'exits' one with an exit in between)
    const order = [...site.srcs].sort(() => Math.random() - 0.5), first = v === 'exits' || v === 'mixed' ? 'exits' : 'pass';
    for (const src of order) { const p = buildPath(site, src, first); if (p) { site.src = src; site.path0 = p; break; } }
    if (!site.path0 && first === 'exits') { v = v === 'mixed' ? 'two' : 'pass'; for (const src of order) { const p = buildPath(site, src, 'pass'); if (p) { site.src = src; site.path0 = p; break; } } }
    if (!site.path0) return;
    site.variant = v; site.plan = v === 'two' ? ['pass'] : v === 'mixed' ? ['pass'] : [];   // vehicles still to come after the first
    site.delta = site.path0.variant === 'exits' ? -rnd(0.4, 1.4) : rnd(0.5, 1.8);           // first vehicle at its target this long after the learner is at the line
    site.gap = rnd(2.6, 3.8) * site.path0.vRing + 6; site.refillMax = Math.floor(cfg.refill[lv]) + (Math.random() < cfg.refill[lv] % 1 ? 1 : 0);
    site.st = 'armed'; stats.withCar++;
  }
  function release(site, now) { for (const c of site.cars) { if (c.gone) continue; if (now) c.a.remove(); else { c.a.noLrn = false; c.a.capF = 1; c.a.setSpeed(c.vA); c.a.signal = undefined; orphans.push(c); } } site.cars = []; site.st = 'idle'; }
  const orphans = [];   // vehicles of finished approaches: they drive to the end of their path; removed if they get stuck
  function note(site, kind, msg, cls, ms) { log.push({ t: Date.now(), site: site.id, kind, msg, variant: site.variant }); if (log.length > 60) log.shift();
    if (kind === 'fault') stats.faults++; else if (kind === 'ok') stats.ok++; else stats.tips++;
    SIM.toast((kind === 'fault' ? '✗ ' : kind === 'ok' ? '✓ ' : '') + msg, cls, ms); render(); }

  function tickSite(site, dt, d, v) {
    const left = site.lineD - d;
    if (site.st === 'idle') { if (left < 300 && left > 12 && RBT.on && (!T.ambient || T.ambient() !== false)) roll(site); return; }
    if (left > 340 || d > site.dX + 80) { release(site); return; }
    if (site.st === 'skip' || site.st === 'quiet') { if (site.st === 'quiet' && !site.entered && d >= site.enterD) site.entered = true; return; }
    const p0 = site.path0;
    if (site.st === 'armed') {   // start the (next) lead vehicle so that it is at its target `delta` after the learner is at the line
      if (site.entered || left < 2) site.st = 'run';
      else { const tgt = p0.variant === 'exits' ? p0.exS : p0.cs, tt = tLearner(left) + site.delta;
        if (tt <= tRough(p0, 0, tgt)) { let s0 = 0; const sMax = Math.max(0, p0.ringS0 - 10); while (s0 < sMax && tRough(p0, s0, tgt) > tt + 0.2) s0 += 2;
          const c = spawnCar(site, p0, s0, null, true); site.st = c || site.cars.length ? 'run' : 'quiet'; site.lastS0 = s0; if (site.st === 'quiet') return; } }
    }
    // ---- vehicles on the way ----
    site.cars = site.cars.filter(c => !c.gone);
    const lead = site.cars.find(c => c.lead && !c.passed);
    // a second vehicle right behind the first (same source road), once there is room behind it
    if (site.plan.length && lead && !site.entered && lead.a.s >= site.gap) { const kind = site.plan.shift(), p = kind === lead.variant ? lead.path : buildPath(site, site.src, kind);
      if (p) { const c = spawnCar(site, p, Math.max(0, Math.min(lead.a.s - site.gap, p.ringS0 - 8)), lead.a.v, false); if (c) c.follow = lead; } }
    else if (site.plan.length && !lead && site.st === 'run') site.plan.length = 0;
    for (const c of site.cars) { const a = c.a, p = c.path;
      // timing: steer the lead vehicle's speed so that it meets the learner at the entry
      if (!c.commit) { if (left < 7 || site.entered || c.tgt - a.s < 8) { c.commit = true; a.setSpeed(c.vA); a.capF = 1; }
        else if (v < 1) { a.setSpeed(c.vA); a.capF = 1; }
        else { const f = clamp(eta(a, c.tgt, c.vA) / Math.max(0.5, tLearner(left) + site.delta), 0.55, 1.3); a.setSpeed(c.vA * f); a.capF = clamp(f, 0.55, 1.15); } }
      else if (c.follow && !c.follow.gone && !c.follow.commit) { a.setSpeed(c.follow.a.cruise); a.capF = c.follow.a.capF; } else if (c.follow) { c.follow = null; a.setSpeed(c.vA); a.capF = 1; }
      // indicator: right for the last metres before its exit, never while it still has to cross the learner's entry
      const sigOn = Math.max(p.exS - 14, p.cs != null ? p.cs + 1 : p.ringS0 - 4); a.signal = a.s > sigOn && a.s < p.exS + 8 ? 'right' : null;
      if (!c.passed && (p.cs != null ? a.s > p.cs + 2.5 : a.s > p.exS + 2)) { c.passed = true; a.noLrn = false; if (!site.entered && left < 25 && p.cs != null) site.gaveWay++; }
      // never a deadlock: both standing, the learner with the nose at / on the ring => the vehicle drives around; standing for 15 s => removed
      if (a.v < 0.2) c.stopT += dt; else c.stopT = 0;
      if (c.stopT > 3 && v < 0.3 && !c.passed && d > site.dE - 9 && d < site.dE - 1) a.noLrn = true;
      if (c.stopT > 15) a.remove();
    }
    const pend = site.cars.filter(c => !c.gone && !c.passed && c.path.cs != null).sort((x, y) => x.rem() - y.rem()), w = pend[0];
    const exiting = site.cars.some(c => !c.gone && !c.passed && c.path.cs == null && c.a.s > c.path.ringS0 - 12);
    if (!site.entered) {
      if (left < 45 && SIM.look <= -40) site.looked = true;
      if (!S.auto && v < 0.5 && left > -1.5 && left < 14) { if (w && w.rem() < 45) site.waitedFor = true; else if (exiting) site.waitedExit = true; }
      // autopilot: stop at the line and wait while a passing vehicle is less than ~5 s from the entry
      if (S.auto) { const hot = pend.some(c => c.rem() < 14 || eta(c.a, c.path.cs, c.vA) < 5.5);
        if (hot) { site.auto = true; site.autoLook = true; const x = left < 1.2 ? 0 : Math.sqrt(2 * 2.5 * Math.max(0, left - 1)); if (SIM.v > x) SIM.v = x; if (x < 3.2 && window.SCENARIOS && SCENARIOS.hold) SCENARIOS.hold(); if (left < 40) S.look = -60; }
        else if (site.autoLook) { site.autoLook = false; S.look = 0; } }
      // more traffic: everything is through long before the learner arrives => another vehicle, timed again
      if (site.st === 'run' && site.cameN > 0 && !site.cars.some(c => !c.passed) && !site.plan.length && site.refills < site.refillMax && left > 30 && v > 1.5) { site.refills++; site.delta = rnd(0.5, 1.8);
        const src = site.srcs[(Math.random() * site.srcs.length) | 0], p = buildPath(site, src, 'pass'); if (p) { site.src = src; site.path0 = p; site.st = 'armed'; } }
      if (d >= site.enterD) { site.entered = true; if (site.autoLook) { site.autoLook = false; S.look = 0; } judge(site, w, left); }
    }
  }
  function judge(site, w, left) {
    const came = site.cars.length > 0 || site.gaveWay > 0;
    if (S.auto || site.auto) { site.auto = true; log.push({ t: Date.now(), site: site.id, kind: 'auto', msg: 'autopilot gave way', variant: site.variant }); return; }
    const tip = came && !site.looked ? ' Tip: turn your head left (mouse) before you enter.' : '';
    if (w) { const rem = w.rem();
      if (rem < 9 || eta(w.a, w.path.cs, w.vA) < cfg.nearS) { /* closer than 9 m, or less than nearS seconds from the entry (its bends included) */ note(site, 'fault', `Entered the roundabout in front of a ${w.name} coming from the left (it was ${Math.max(0, Math.round(rem))} m from your entry): give way to vehicles on the ring`, 's3', 6000); return; }
      if (site.gaveWay) note(site, 'ok', `Roundabout: gave way to the ${site.gaveWay > 1 ? 'vehicles' : 'vehicle'} from the left, the next ${w.name} was still ${Math.round(rem)} m away.` + tip, 'ok', 3800);
      else if (rem < 60) note(site, 'ok', `Roundabout: the ${w.name} from the left was still far enough away (${Math.round(rem)} m).` + tip, 'ok', 3800);
      return; }
    if (site.gaveWay) { note(site, 'ok', `Roundabout: gave way to the ${site.gaveWay > 1 ? site.gaveWay + ' vehicles' : 'vehicle'} coming from the left.` + tip, 'ok', 3800); return; }
    const ex = site.cars.find(c => c.path.cs == null);
    if (ex && site.waitedExit && !site.waitedFor) note(site, 'tip', `Tip: the ${ex.name} on the roundabout was indicating right and left it before your entry: you could have entered (read the indicator, and check that it really turns out).`, '', 5200);
    else if (ex && !ex.gone && ex.a.s > ex.path.ringS0 - 15 && ex.a.s < ex.path.exS + 25) note(site, 'ok', `Roundabout: the ${ex.name} indicated right and left before your entry: you could go.` + tip, 'ok', 3800);
  }

  // ---------------- engine ----------------
  function clearAll() { if (T && T.clear) T.clear('rbt'); orphans.length = 0; for (const s of sites) { s.cars = []; s.st = 'idle'; } }
  function tick(dt) {
    if (!SIM.route || SIM.loading || S.mode !== 'drive' || S.paused || !T) return;
    if (!hooked) { hooked = true; hookPanel(); }
    if (routeFor !== SIM.route) onRoute(SIM.route);
    const d = SIM.d, v = SIM.v;
    if (Math.abs(d - lastD) > 60) clearAll();   // teleport (N / B / J, the map): drop what belongs to the old place
    lastD = d;
    const next = sites.find(s => s.lineD - d > 12);   // only the next roundabout ahead draws its traffic (two roundabouts 200 m apart: one after the other)
    for (const site of sites) { if (site.st === 'idle' && (site !== next || site.lineD - d > 300)) continue; try { tickSite(site, dt, d, v); } catch (e) { console.error('rbt', site.id, e); release(site, true); site.st = 'skip'; } }
    for (let k = orphans.length - 1; k >= 0; k--) { const c = orphans[k]; if (c.gone) { orphans.splice(k, 1); continue; } if (c.a.v < 0.2) c.stopT += dt; else c.stopT = 0; if (c.stopT > 15) { c.a.remove(); orphans.splice(k, 1); } }
  }
  function onRoute(r) { routeFor = r; if (T && T.clear && SIM.viewer) try { T.clear('rbt'); } catch (e) {} orphans.length = 0; try { sites = buildSites(r); } catch (e) { console.error('rbt: sites', e); sites = []; } lastD = SIM.d; render(); }
  // "Roundabouts" line at the end of the scenarios panel (same chaining as lights.js)
  const panelHtml = () => !sites.length || !(stats.ok + stats.faults + stats.tips) ? '' : `<div class="scDb" style="border-left-color:#5aa9ff"><b>Roundabout traffic</b> <span>gave way correctly ×${stats.ok}${stats.faults ? ` · <b style="color:#ff4d4f">entered in front of a vehicle ×${stats.faults}</b>` : ''}${stats.tips ? ` · waited for a vehicle that was leaving ×${stats.tips}` : ''}</span></div>`;
  function render() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }
  function hookPanel() { const SC = window.SCENARIOS; if (!SC) return; const desc = Object.getOwnPropertyDescriptor(SC, 'extra') || {}; let plain = desc.get ? null : SC.extra;
    const prev = () => desc.get ? desc.get.call(SC) : plain, mine = () => { let h = ''; try { const f = prev(); h = typeof f === 'function' ? f() : ''; } catch (e) {} return h + panelHtml(); };
    try { Object.defineProperty(SC, 'extra', { configurable: true, get: () => mine, set: f => { if (f === mine) return; if (desc.set) desc.set.call(SC, f); else plain = f; } }); } catch (e) { console.warn('rbt: panel', e); } }

  const RBT = window.RBT = {
    cfg, stats, log, force: null, on: true,
    get sites() { return sites; }, get rings() { return RINGS; }, _tick: dt => tick(dt), _buildPath: buildPath, _sitesFor: r => buildSites(r),
    async init(sim) {
      SIM = sim; S = SIM.state; T = window.TRAFFIC; if (!T || !T.spawn) { console.warn('rbt: no TRAFFIC, roundabout traffic off'); return; }
      try { RINGS = ((await (await fetch('roundabouts.json')).json()).rings || []).map(prep); } catch (e) { console.warn('rbt: roundabouts.json missing, roundabout traffic off', e); RINGS = []; return; }
      SIM.onRoute(onRoute); SIM.onTick(tick);
    },
  };
})();
