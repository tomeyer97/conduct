// Cossonay 3D Drive — priorité de droite (pr): awareness + dynamic side traffic at EVERY unsigned junction of the route.
//
// Data: pr-junctions.json (tools/pr-junctions.mjs: OSM side roads + STOP / give-way nodes + the Street View labels and coach
// texts, then overridden by the Street View audit data/junction-audit.json; nothing is fetched at runtime). Per junction: status 'pr' (give way to the right), 'pr_left' (unsigned, the only
// side road is on the LEFT: it gives way to you), 'likely' (no sign known, not confirmed: treat it as priority to the right),
// 'unclear' (NEUTRAL: only a painted yellow pedestrian strip / a flush kerb band crosses the side road's mouth, or the review could not
// settle it: one calm heads-up, NO side car, NO fault, NO tip, no praise: slowing and looking is fine, so is driving on) and
// 'yield' (the LEARNER has the give-way teeth / STOP on his own arm, J.own = 'give_way' | 'stop': he gives way to BOTH directions of the
// road he joins: vehicles come from the left and from the right arm and all of them have priority; never "you have priority" here;
// a STOP with a routes.js STOP step is judged by the STOP scenario of scenarios.js, this module then only keeps quiet).
// 1. Heads-up: a calm ⚠ toast ~140 m before each of them (examiner.js speaks its 'pr_ahead' / 'pr_unsigned' lines), a second
//    short "who goes first" toast ~70 m before the complex ones, small orange dots on the minimap.
// 2. Traffic: on PRT.cfg.p[traffic level] of the approaches (light 25 %, normal 50 %, heavy / rush 80 %) a vehicle comes
//    out of a side road, timed to reach the junction when the learner does:
//      'right'  car / van / sometimes a cyclist from the RIGHT arm: it has priority and drives through (crossing or turning)
//      'left'   a car from the LEFT arm: it must give way to the learner: it brakes, stops at the edge and waits
//      'both'   one from each side: the one from the right first, then the learner, then the one from the left
//    Paths are built from the OSM geometry of the arms (driving 1.3–1.6 m right of the centreline), through the junction and
//    out on another arm or along the route. The conflict point = where that path first touches the learner's lane.
// 3. Judging (same idea as scenarios.js' YieldScenario: never HINDER the vehicle from the right):
//      ✗ fault   the learner drives into the conflict zone while the vehicle from the right is < cfg.nearS seconds away
//                (turning right: only if it is < 1.2 s away, i.e. it would have to brake)
//      ✓ ok      the learner slowed / waited until it had passed, or it was still far away
//      ⚠ tip     the learner stands still > 2.5 s for a car from the LEFT that is waiting ("it gives way to you: go on")
//      ⚠ tip     an unsigned junction entered faster than cfg.maxKmh
//    'likely' junctions are never a fault (tip only). Autopilot gives way correctly and is not scored.
// No deadlocks: actors keep an IDM gap to the learner (traffic.js); a waiting car from the left drives on after 7 s of the
// learner standing still; any pr actor that stands > 14 s or lives > 70 s is removed; leaving the area removes them.
// Skipped where a scripted scenario of scenarios.js sits at the junction (dizy / daillens / lussery, zebras, STOP lines).
// API (window.PRT): cfg, sites, log, stats, force ('right' | 'left' | 'both' | 'none' for tests), on, _tick(dt), explain(i).
(() => {
  let SIM, S, T, DATA = null, sites = [], mains = [], cur = null, marks = [], tNow = 0;
  const cfg = {
    p: { light: 0.25, normal: 0.5, heavy: 0.8, rush: 0.8 },   // share of approaches on which somebody comes out of a side road
    mix: { right: 0.6, left: 0.22, both: 0.18 },              // what comes (where both sides exist)
    bike: 0.12, van: 0.25,                                    // share of cyclists / vans among the vehicles from the right
    warnAt: 145, warn2At: 72, armAt: 170,
    Ta: 6.5,          // the vehicle is placed so that it reaches the conflict point this many seconds after it appears = when the learner does
    nearS: 3.5,       // fault if it is closer than this (seconds) when the learner enters; 1.2 s when the learner turns right
    hold: 6,          // the learner "enters" this many metres before the conflict point
    maxKmh: 30,       // tip if an unsigned junction is entered faster
    minConf: 0.3,
  };
  const log = [], stats = { warned: 0, spawned: 0, faults: 0, ok: 0, tips: 0 };
  const say = (...a) => { log.push(a.join(' ')); if (log.length > 200) log.shift(); };
  const toRad = d => d * Math.PI / 180, KMH = 1 / 3.6;
  const RND = () => (window.LIFE && typeof LIFE.rand === 'function' ? LIFE.rand() : Math.random());
  const level = () => (window.SETTINGS ? SETTINGS.get('traffic') : 'normal') || 'normal';
  // ---------------- geometry (flat local metres) ----------------
  const KX = 111320 * Math.cos(toRad(46.61)), KY = 110540;
  const pd = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
  const brg = (a, b) => (Math.atan2((b[0] - a[0]) * KX, (b[1] - a[1]) * KY) * 180 / Math.PI + 360) % 360;
  const shift = (p, hdg, m) => { const e = toRad(hdg); return [p[0] + Math.sin(e) * m / KX, p[1] + Math.cos(e) * m / KY]; };
  const dAng = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const cumOf = pts => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + pd(pts[i - 1], pts[i])); return c; };
  function posOn(pts, cum, s) { s = Math.max(0, Math.min(s, cum[cum.length - 1])); let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; }
  function cut(pts, s0, s1) { const cum = cumOf(pts), L = cum[cum.length - 1]; s0 = Math.max(0, s0); s1 = Math.min(L, s1); if (s1 - s0 < 1) return null;
    const out = [posOn(pts, cum, s0)]; for (let i = 0; i < pts.length; i++) if (cum[i] > s0 + 0.5 && cum[i] < s1 - 0.5) out.push(pts[i]); out.push(posOn(pts, cum, s1)); return out; }
  const offs = (pts, m) => pts.map((p, i) => shift(p, brg(pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]) + 90, m));
  const resample = (pts, step = 1) => { const cum = cumOf(pts), out = []; for (let s = 0; s <= cum[cum.length - 1]; s += step) out.push(posOn(pts, cum, s)); return out; };
  const lane = d => (SIM.laneAt ? SIM.laneAt(d) : 1.6);
  const routeLine = (d0, d1, side, step = 3) => { const out = [], n = Math.max(1, Math.ceil(Math.abs(d1 - d0) / step)), L = SIM.route._len;
    for (let k = 0; k <= n; k++) { const d = Math.max(0, Math.min(L, d0 + (d1 - d0) * k / n)); out.push(shift(SIM.pointAt(d), SIM.headingAt(d) + 90, typeof side === 'function' ? side(d) : side)); } return out; };
  const laneW = hw => (/tertiary|secondary|primary/.test(hw) ? 1.6 : 1.3);
  const clock = rel => { const h = ((Math.round(rel / 30) % 12) + 12) % 12 || 12; return h + " o'clock"; };

  // path of a vehicle that comes in on arm `a` and leaves by `exit` ({arm} | {route:'back'|'fwd'}); null if the geometry is unusable
  function mkPath(site, a, exit) {
    const J = site.J, c = [J.lon, J.lat], inRaw = a.pts.slice().reverse(), inL = cumOf(inRaw).pop(); if (inL < 18) return null;
    const inn = cut(offs(inRaw, laneW(a.hw)), 0, inL - 5.5); if (!inn) return null;
    let out;
    if (exit.arm) { const o = exit.arm, L = cumOf(o.pts).pop(); if (L < 14) return null; out = cut(offs(o.pts, laneW(o.hw)), 5.5, Math.min(L, 110)); }
    else if (exit.route === 'back') out = routeLine(site.d - 7, Math.max(2, site.d - 110), d => -lane(d));
    else out = routeLine(site.d + 7, Math.min(SIM.route._len - 2, site.d + 120), d => lane(d));
    if (!out || out.length < 2) return null;
    const A = inn[inn.length - 1], B = out[0], hA = brg(inn[inn.length - 2], A), hB = brg(B, out[1]), turn = dAng(hB, hA);
    if (Math.abs(turn) > 150) return null;   // no U-turns
    // control point: where the two straight lines meet (fallback: the junction node), quadratic curve through the junction
    let ctl = c; { const ax = (A[0] - c[0]) * KX, ay = (A[1] - c[1]) * KY, bx = (B[0] - c[0]) * KX, by = (B[1] - c[1]) * KY, ux = Math.sin(toRad(hA)), uy = Math.cos(toRad(hA)), vx = Math.sin(toRad(hB)), vy = Math.cos(toRad(hB)), det = ux * -vy + vx * uy;
      if (Math.abs(det) > 0.25) { const t = ((bx - ax) * -vy + vx * (by - ay)) / det; if (t > 0 && t < 25) ctl = [c[0] + (ax + ux * t) / KX, c[1] + (ay + uy * t) / KY]; else ctl = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]; } else ctl = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]; }
    const mid = []; for (let k = 1; k < 7; k++) { const t = k / 7, u = 1 - t; mid.push([u * u * A[0] + 2 * u * t * ctl[0] + t * t * B[0], u * u * A[1] + 2 * u * t * ctl[1] + t * t * B[1]]); }
    const pts = [...inn, ...mid, ...out], cum = cumOf(pts), sJ = cumOf(inn).pop();
    // conflict = first metre of the path (near the junction) that touches the learner's lane; edge = where it reaches the learner's road
    let cs = null, dC = null, edge = null;
    for (let s = Math.max(0, sJ - 14); s <= Math.min(cum[cum.length - 1], sJ + 45); s += 0.5) { const p = posOn(pts, cum, s); let best = 9, bi = -1, bc = 99;
      for (let i = 0; i < site.LL.length; i++) { const x = pd(p, site.LL[i]); if (x < best) { best = x; bi = i; } const y = pd(p, site.CL[i]); if (y < bc) bc = y; }
      if (edge == null && bc < 4.8) edge = s;
      if (best < 1.7) { cs = s; dC = site.d0 + bi; break; } }
    return { pts, cum, len: cum[cum.length - 1], sJ, cs, dC, edge: edge ?? sJ - 3, turn, a, exit };
  }
  function pickPath(site, a, wantConflict) {
    const J = site.J, opts = [];
    for (const o of J.arms) if (o !== a && o.outbound && !o.yields && cumOf(o.pts).pop() > 30) opts.push({ arm: o });
    opts.push({ route: 'back' }, { route: 'fwd' }, { route: 'back' });
    for (let k = 0; k < 6 && opts.length; k++) { const i = Math.floor(RND() * opts.length), P = mkPath(site, a, opts.splice(i, 1)[0]); if (P && (!wantConflict || P.cs != null)) return P; }
    return null;
  }

  // ---------------- sites ----------------
  function scripted(d) { const L = window.SCENARIOS && SCENARIOS.list || []; return L.find(sc => d > sc.trig - 15 && d < sc.end + 15) || null; }
  function build() {
    clearActors(); cur = null; sites = []; for (const m of marks) try { m.remove(); } catch {} marks = [];
    const r = SIM.route, js = (DATA && DATA.routes && DATA.routes[r.id]) || [];
    for (const J of js) { if (!/^(pr|pr_left|likely|unclear|yield)$/.test(J.status) || J.conf < cfg.minConf || J.d < 60 || J.d > r._len - 40) continue;
      if (pd(SIM.pointAt(J.d), [J.lon, J.lat]) > 12) continue;   // routes.js was rebuilt since the inventory: run tools/pr-junctions.mjs again
      // 'yield': s.right = every arm with priority over the learner = both sides of the road he joins (incl. the arm he leaves by, exit: true), nobody waits for him
      const Y = J.status === 'yield', right = J.arms.filter(a => !a.yields && a.inbound && (Y ? a.side === 'right' || a.side === 'left' : !a.exit && (a.side === 'right' || (a.side === 'ahead' && J.turn === 'left')))), left = Y ? [] : J.arms.filter(a => !a.yields && a.inbound && !a.exit && a.side === 'left');
      sites.push({ J, d: J.d, right, left, st: 'idle', warned: 0, res: null }); }
    try { const L = window.L, mini = SIM.mini; if (L && mini) for (const s of sites) marks.push(L.circleMarker([s.J.lat, s.J.lon], { radius: s.J.status === 'pr' ? 5 : 3.5, color: '#7a4a00', weight: 1, fillColor: s.J.status === 'likely' ? '#ffe08a' : s.J.status === 'unclear' ? '#d9dde2' : s.J.status === 'yield' ? '#ff6b5e' : '#ffa51f', fillOpacity: 0.95, interactive: false }).addTo(mini)); } catch (e) { console.warn('pr: minimap marks', e); }
    // junctions verified on Street View where the learner HAS priority but it is not obvious (side road looks equal): one calm ✓ toast, no traffic drama
    mains = js.filter(J => J.status === 'main' && J.hint && J.d >= 60 && J.d < r._len - 40 && pd(SIM.pointAt(J.d), [J.lon, J.lat]) <= 12).map(J => ({ J, d: J.d, shown: false }));
    say('route', r.id, sites.length, 'sites', mains.length, 'priority hints');
  }
  const names = arms => [...new Set(arms.map(a => a.name).filter(Boolean))].slice(0, 2).join(' + ');
  function headsUp(s, m) {
    const J = s.J, n = names(s.right), mm = Math.max(10, Math.round(m / 10) * 10);
    // neutral: the wording must not tell him to give way, nor that he has priority ("Unclear priority in" is not turned into "And again, …" by tick())
    if (J.status === 'unclear') return `⚠ Unclear priority in ${mm} m — ${J.short || 'who goes first is not settled at the side road' + (n ? ' (' + n + ')' : '')}. Lift off and look; nothing is marked down here.`;
    if (J.status === 'yield') return J.own === 'stop' ? `⚠ STOP in ${mm} m: full stop at the line, then give way to BOTH directions${n ? ' of ' + n : ''}.`
      : `⚠ Give way in ${mm} m: the teeth are on YOUR road. ${n || 'The road you join'} has priority from BOTH sides: slow down, look left and right, wait for a gap.`;
    if (J.short) return `⚠ Priorité de droite in ${mm} m — ${J.short}`;
    if (J.status === 'pr') return `⚠ Priorité de droite in ${mm} m: no signs here. Slow down, look right${n ? ' (' + n + ')' : ''}, be ready to stop.`;
    if (J.status === 'pr_left') return s.left.length ? `⚠ Unsigned junction in ${mm} m: the side road is on your LEFT, it must give way to you. Lift off, look, keep rolling.`
      : `⚠ Unsigned junction in ${mm} m: nothing joins from your right on your way through. Lift off, look, keep rolling.`;   // e.g. turning right into the only side road
    return `⚠ Side road on the right in ${mm} m, no sign seen: unless it has give-way teeth it is priorité de droite. Lift off and look right.`;
  }
  function order(s) { const J = s.J; if (J.order) return '⚠ ' + J.order;
    return `⚠ Priorité de droite: ${s.right.map(a => (a.name || 'side road') + ' at ' + clock(a.rel)).join(', ')} go${s.right.length > 1 ? '' : 'es'} before you${s.left.length ? '; the road on the left waits for you' : ''}.`; }

  // ---------------- actors ----------------
  const live = new Set();
  function spawn(P, o) {
    let a = null; try { a = T.spawn({ kind: o.kind, path: P.pts, speed: o.va, v0: o.v0 ?? o.va, s0: Math.max(0, o.s0), tag: 'pr', atEnd: 'remove', stopAt: o.stopAt }); } catch (e) { console.warn('pr: spawn failed', e); return null; }
    if (!a) return null; try { if (Math.abs(P.turn) > 30) a.signal = P.turn > 0 ? 'right' : 'left'; } catch {}
    const w = { a, P, kind: o.kind, name: { car: 'car', van: 'van', bike: 'cyclist' }[o.kind] || o.kind, va: o.va, born: tNow, still: 0, from: o.from, slow: false,
      get s() { const x = a.s; return typeof x === 'number' && isFinite(x) ? x : 0; }, get dead() { return !!a.removed; },
      rem() { return P.cs != null ? P.cs - w.s : P.sJ - w.s; }, remove() { live.delete(w); try { if (!a.removed) a.remove(); } catch {} } };
    live.add(w); stats.spawned++; return w;
  }
  function clearActors() { for (const w of [...live]) w.remove(); try { T && T.clear && T.clear('pr'); } catch {} }
  const capV = x => { if (x < 3.2 && window.SCENARIOS && SCENARIOS.hold) SCENARIOS.hold(); if (SIM.v > x) SIM.v = x; };
  const brakeCap = (dLeft, a = 2.5) => Math.sqrt(2 * a * Math.max(0, dLeft));
  const kmh = v => Math.round(v * 3.6);

  function arm(s) {   // the learner comes within cfg.armAt metres: draw what happens on this approach
    s.st = 'armed'; s.rw = s.lw = null; s.spawned = false; s.lgo = false; s.lost = false; s.auto = false; s.res = null; s.entered = false; s.t0 = tNow; s.waitT = 0; s.hinted = false; s.dC = s.d; s.Pr = s.Pl = null; s.variant = 'none'; s.yielded = false;
    const sc = scripted(s.d); s.scripted = sc ? sc.id : null;
    s.d0 = Math.round(s.d - 30); s.LL = routeLine(s.d0, s.d0 + 60, d => lane(d), 1); s.CL = routeLine(s.d0, s.d0 + 60, 0, 1);
    if (sc || s.J.status === 'unclear' || !T || !T.spawn || (window.SCENARIOS && SCENARIOS.enabled === false)) return;   // unclear = neutral: never a vehicle that claims (or concedes) priority
    const f = PRT.force; let v = 'none';
    if (f ? f !== 'none' : RND() < (cfg.p[level()] ?? 0.5)) { const x = RND(), m = cfg.mix; v = f || (x < m.right ? 'right' : x < m.right + m.left ? 'left' : 'both'); }
    if (v === 'none') return;
    if (!s.right.length && v !== 'none') v = s.left.length ? 'left' : 'none';
    if (!s.left.length && v === 'left') v = RND() < 0.5 || f ? 'right' : 'none'; if (!s.left.length && v === 'both') v = 'right';
    if (v === 'right' || v === 'both') { const a = s.right[Math.floor(RND() * s.right.length)]; s.Pr = pickPath(s, a, true); if (!s.Pr) v = v === 'both' ? 'left' : 'none'; else s.dC = s.Pr.dC; }
    if (v === 'left' || v === 'both') { const a = s.left[Math.floor(RND() * s.left.length)]; s.Pl = pickPath(s, a, v === 'left'); if (!s.Pl) v = v === 'both' ? 'right' : 'none'; else if (!s.Pr && s.Pl.dC != null) s.dC = s.Pl.dC; }
    s.variant = v; say('arm', s.J.id, v, s.Pr ? 'R cs=' + s.Pr.cs.toFixed(0) + ' dC=' + s.Pr.dC : '', s.Pl ? 'L edge=' + s.Pl.edge.toFixed(0) : '');
  }
  function finish(s, why) { if (s.st === 'idle') return; say('finish', s.J.id, why || ''); s.st = 'done';
    for (const w of [s.rw, s.lw]) if (w && !w.dead) { try { w.a.setSpeed(w.va); w.a.go && w.a.go(); } catch {} } if (cur === s) cur = null; }
  const tip = (s, m, ms = 5200) => { stats.tips++; s.res = s.res || 'tip'; say('tip', s.J.id, m); SIM.toast('⚠ ' + m, '', ms); };

  function run(s, dt) {
    const d = SIM.d, v = SIM.v, J = s.J, soft = J.status === 'likely', Y = J.status === 'yield', enterD = s.dC - cfg.hold, left = enterD - d, auto = !!S.auto;
    // --- spawn, timed so that the vehicle and the learner reach the conflict point together
    if (s.variant !== 'none' && !s.spawned && left <= Math.max(v, 4.5) * cfg.Ta + 2 && left > 4) { s.spawned = true;
      if (s.Pr) { const x = RND(), kind = x < cfg.bike && s.Pr.exit.route !== 'fwd' ? 'bike' : x < cfg.bike + cfg.van ? 'van' : 'car', va = kind === 'bike' ? 5.2 : (/tertiary|secondary/.test(s.Pr.a.hw) ? 30 : 24) * KMH;
        s.rw = spawn(s.Pr, { kind, va, s0: s.Pr.cs - va * cfg.Ta, from: s.Pr.a.side === 'left' ? 'left' : 'right' }); }
      if (s.Pl) { const va = 26 * KMH, stopS = Math.max(2, s.Pl.edge - 2.2);
        s.lw = spawn(s.Pl, { kind: RND() < 0.2 ? 'van' : 'car', va, s0: stopS - va * (cfg.Ta - (s.Pr ? 0.5 : 1.8)), from: 'left', stopAt: [{ at: stopS }] }); if (s.lw) s.lw.stopS = stopS; }
      if (!s.rw && !s.lw) s.variant = 'none'; }
    const rw = s.rw && !s.rw.dead ? s.rw : null, lw = s.lw && !s.lw.dead ? s.lw : null;
    const pending = !!rw && rw.rem() > -3, rem = rw ? rw.rem() : 0;
    if (rw && !pending && !s.entered && left > -1) s.yielded = true;
    // --- autopilot: shows the correct behaviour
    if (auto && !s.entered && left < 60) {
      if (pending) { capV(left < 1.2 ? 0 : brakeCap(left - 1)); if (left < 40) S.look = rw.from === 'left' ? -60 : 60; s.auto = true; }
      else if (!s.scripted) { capV(Math.max(cfg.maxKmh * KMH - 1.5, brakeCap(left, 2) + cfg.maxKmh * KMH - 1.5)); if (left < 35 && left > 1) S.look = s.right.length ? 55 : -45; else if (S.look) S.look = 0; s.auto = true; }
    } else if (auto && s.auto && s.entered && S.look) S.look = 0;
    // --- the car from the left waits for the learner; never a deadlock
    if (lw && !s.lgo) { const waiting = lw.a.stopped || lw.a.v < 0.3;
      if (d > s.dC + 4) { s.lgo = true; try { lw.a.go(); } catch {} }
      else if (waiting && !pending && v < 0.5 && left < 28 && left > -3 && !auto) { s.waitT += dt;
        if (s.waitT > 2.5 && !s.hinted) { s.hinted = true; tip(s, `The ${lw.name} on your left must give way to you (you are on ITS right): go on carefully, do not stop without a reason.`); }
        if (s.waitT > 7) { s.lgo = true; s.lost = true; try { lw.a.go(); } catch {} } }
      else if (waiting && tNow - lw.born > 22) { s.lgo = true; try { lw.a.go(); } catch {} } }
    // --- the learner enters the junction: judge
    if (!s.entered && d >= enterD) { s.entered = true; const turnRight = J.turn === 'right' && !Y /* own give-way: turning right he joins the lane of the vehicle from the left: full gap */, thr = rw ? (turnRight ? rw.va * 1.2 : Math.max(9, rw.va * cfg.nearS)) : 0;
      const src = rw ? (Y ? ` from the ${rw.from}${rw.P.a.name ? ' (' + rw.P.a.name + ')' : ''}` : rw.P.a.name ? ` from ${rw.P.a.name}` : ' from the right') : '';
      if (auto || s.auto) { s.res = 'auto'; }
      else if (pending && rem < thr) {
        if (soft) tip(s, `A ${rw.name} came out of the unsigned side road on the right (${Math.max(0, Math.round(rem))} m away) and you drove on. Without give-way teeth on its road it has priority to the right: when unsure, slow down and let it go.`, 6500);
        else if (Y) { stats.faults++; s.res = 'fault'; say('fault', J.id, 'yield', rem.toFixed(1)); SIM.toast(`✗ Priority ignored: you had to give way here (${J.own === 'stop' ? 'STOP' : 'teeth'} on your road) and the ${rw.name}${src} was ${Math.max(0, Math.round(rem))} m from the junction`, 's3', 6500); }
        else { stats.faults++; s.res = 'fault'; say('fault', J.id, rem.toFixed(1)); SIM.toast(`✗ Priority to the right ignored: the ${rw.name}${src} was ${Math.max(0, Math.round(rem))} m from the junction${turnRight ? ' and had to brake for you' : ''}`, 's3', 6500); }
        if (rem > 8) { try { rw.a.setSpeed(Math.min(rw.va, 2)); } catch {} rw.slow = true; } }
      else if (rw) { stats.ok++; s.res = 'ok'; say('ok', J.id, s.yielded ? 'yielded' : 'far ' + rem.toFixed(0));
        SIM.toast(Y ? (s.yielded ? `✓ Give way: you let the ${rw.name}${src} go first` : `✓ Give way: the ${rw.name}${src} was still far enough away (${Math.round(rem)} m)`) : s.yielded ? `✓ Priorité de droite: you let the ${rw.name}${src} go first` : turnRight ? `✓ Priorité de droite: turning right you did not hinder the ${rw.name} (still ${Math.round(rem)} m away)` : `✓ Priorité de droite: the ${rw.name}${src} was still far enough away (${Math.round(rem)} m)`, 'ok', 4200); }
      else if (lw && !s.hinted && !s.lost && s.Pl.cs != null) { stats.ok++; s.res = 'ok'; say('ok', J.id, 'left waited'); SIM.toast(`✓ Unsigned junction: the ${lw.name} on your left gave way to you and you kept going. Correct.`, 'ok', 3800); }
      if (!auto && !s.auto && !s.scripted && s.res !== 'fault' && v * 3.6 > cfg.maxKmh + 4 && /^(pr|likely)$/.test(J.status))   // not at pr_left; not at 'unclear' (neutral) or 'yield' (not a priorité de droite junction)
        tip(s, `Priorité de droite junction entered at ${kmh(v)} km/h: too fast to stop for a vehicle from the right (aim for ${cfg.maxKmh} or less, foot over the brake).`); }
    if (rw && rw.slow && d > s.dC + 8) { rw.slow = false; try { rw.a.setSpeed(rw.va); } catch {} }
    // --- watchdog
    for (const w of [rw, lw]) { if (!w) continue; if (w.a.v < 0.3 && !(w === lw && !s.lgo)) w.still += dt; else w.still = 0;
      if (w.still > 14 || tNow - w.born > 70) { say('watchdog removes', w.name); w.remove(); } }
    if (d > Math.max(s.dC, s.d) + 30 && (!pending || d > s.dC + 70)) finish(s, 'passed');
  }

  function tick(dt) {
    if (!SIM.route || SIM.loading || S.mode !== 'drive' || S.paused || !PRT.on) return;
    tNow += dt; const d = SIM.d;
    for (const s of sites) { const m = s.d - d;
      if (s.st === 'idle' && m < cfg.armAt && m > 25) { arm(s); if (!cur) cur = s; }
      if (s.st === 'armed') {
        const prScript = s.scripted && /dizy|daillens|lussery/.test(s.scripted);
        const behind = sites.some(x => x !== s && x.d > d + 4 && x.d < s.d && x.st === 'armed');   // one junction at a time: the next heads-up comes once the one before is passed
        if (!prScript && !behind && s.warned < 1 && m <= cfg.warnAt && m > 18 && SIM.v > 1 && !(s.J.status === 'yield' && s.scripted) /* own STOP with a STOP scenario: scenarios.js briefs and judges it */) { s.warned = 1; stats.warned++; say('warn', s.J.id); SIM.toast(headsUp(s, m).replace(/^⚠ (Priorité de droite|Unsigned junction|Side road on the right) in/, m < 95 ? '⚠ And again, $1 in' : '⚠ $1 in'), '', s.J.complex ? 6500 : 4200); }
        if (!prScript && !behind && s.warned < 2 && (s.J.complex || s.J.order) && s.J.status === 'pr' && m <= cfg.warn2At && m > 25 && SIM.v > 1) { s.warned = 2; SIM.toast(order(s), '', 6000); }
        if (cur == null) cur = s; if (cur === s || (cur && cur.entered)) { try { run(s, dt); } catch (e) { console.error('pr', s.J.id, e); finish(s, 'error'); } }
        if (m > cfg.armAt + 60 || m < -260) finish(s, 'left the area'); }
      if (s.st === 'done' && (m > cfg.armAt + 30 || m < -320)) { s.st = 'idle'; s.spawned = false; s.warned = 0; s.auto = false; s.lgo = false; s.lost = false; }
    }
    for (const q of mains) { const m = q.d - d;
      if (!q.shown && m <= 110 && m > 20 && SIM.v > 1 && !sites.some(x => x.st === 'armed' && x.d > d && x.d < q.d)) { q.shown = true; SIM.toast('✓ ' + q.J.hint, 'ok', 4200); }
      if (q.shown && (m > 200 || m < -300)) q.shown = false; }
    if (cur && cur.st !== 'armed') cur = null;
    for (const w of [...live]) { if (w.dead) { live.delete(w); continue; } if (tNow - w.born > 90) w.remove(); }
  }

  const PRT = window.PRT = {
    cfg, log, stats, force: null, on: true,
    get sites() { return sites; }, get actors() { return [...live]; },
    explain(i) { const s = typeof i === 'number' ? sites[i] : sites.find(x => x.J.explain && x.d > SIM.d - 20) || sites.find(x => x.J.explain); return s ? s.J.explain || order(s) : null; },
    _tick: dt => tick(dt), _mkPath: mkPath, _pickPath: pickPath, _arm: arm,
    async init(sim) {
      SIM = sim; S = SIM.state; T = window.TRAFFIC;
      try { DATA = await (await fetch('pr-junctions.json')).json(); } catch (e) { console.warn('pr-junctions.json missing: no priority-to-the-right awareness', e); DATA = null; return; }
      SIM.onRoute(build); SIM.onTick(tick);
    },
  };
})();
