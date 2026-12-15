// Cossonay 3D Drive — dynamic exam scenarios at the hardest junctions (priority to the right, STOP lines, zebras,
// roundabouts, motorway merges). Plugs into window.SIM (core.js) and window.TRAFFIC (traffic.js; a tiny built-in
// fallback draws plain boxes if traffic.js is missing). Side-road geometry comes from scenario-paths.json (OSM).
// Keys: P = scenarios on/off · J = jump to ~200 m before the next scenario · Enter = continue after a collision.
(() => {
  let SIM, C, S, PATHS = {}, enabled = true, list = [], tNow = 0;
  const toRad = d => d * Math.PI / 180, KMH = 1 / 3.6;
  const store = { get(k, d) { try { const v = localStorage.getItem('3d:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('3d:' + k, JSON.stringify(v)); } catch {} } };

  // randomised variants: every approach draws what happens (none / one car / two cars / late car / ...). Uses LIFE's seeded RNG when present.
  const RND = () => (window.LIFE && typeof LIFE.rand === 'function' ? LIFE.rand() : Math.random());
  // density: the traffic / pedestrian level (settings.js) shifts the odds: rush hour => "none" variants rare, "two" / "late" common
  const DW = { light: { quiet: 1.6, one: 1, many: 0.5 }, normal: { quiet: 1, one: 1, many: 1 }, heavy: { quiet: 0.5, one: 1, many: 1.7 }, rush: { quiet: 0.15, one: 0.8, many: 2.6 } };
  const PW = { few: { quiet: 1.6, one: 1, many: 0.7 }, normal: { quiet: 1, one: 1, many: 1 }, busy: { quiet: 0.4, one: 1, many: 1.5 } };
  const VCLS = { none: 'quiet', stays: 'quiet', stand: 'one', one: 'one', two: 'many', late: 'many', traffic: 'many', cross: 'many', 'pulls out': 'many', cyclist: 'many' };
  function weigh(tbl) { const st = window.SETTINGS; if (!st) return tbl; const ped = tbl.some(t => t[0] === 'cross' || t[0] === 'stand');
    const w = (ped ? PW[st.get('peds')] : DW[st.get('traffic')]) || DW.normal; let sum = 0; const out = tbl.map(([n, p]) => { const q = p * (w[VCLS[n]] ?? 1); sum += q; return [n, q]; });
    return sum > 0 ? out.map(([n, q]) => [n, q / sum]) : tbl; }
  const crossP = () => ({ light: 0.4, normal: 0.62, heavy: 0.8, rush: 0.95 }[window.SETTINGS ? SETTINGS.get('traffic') : 'normal'] || 0.62);   // density: share of the cross vehicles that really come
  function pick(tbl) { const f = window.SCENARIOS && SCENARIOS.force; if (f && tbl.some(t => t[0] === f)) return f; tbl = weigh(tbl); let x = RND(); for (const [n, p] of tbl) { if (x < p) return n; x -= p; } return tbl[tbl.length - 1][0]; }
  // ---------------- geometry ----------------
  const dist = (a, b) => SIM.dist(a, b), bearing = (a, b) => SIM.bearing(a, b);
  function shift(p, hdg, m) { const e = toRad(hdg); return [p[0] + Math.sin(e) * m / (111320 * Math.cos(toRad(p[1]))), p[1] + Math.cos(e) * m / 110540]; }
  function cumOf(pts) { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + dist(pts[i - 1], pts[i])); return c; }
  function posOn(pts, cum, s) { s = Math.max(0, Math.min(s, cum[cum.length - 1])); let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    const t = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; }
  function subPath(pts, s0, s1) { const cum = cumOf(pts), out = [posOn(pts, cum, s0)]; for (let i = 0; i < pts.length; i++) if (cum[i] > s0 + 0.5 && cum[i] < s1 - 0.5) out.push(pts[i]); out.push(posOn(pts, cum, s1)); return out; }
  function offsetPath(pts, m) { if (!m) return pts; return pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]; return shift(p, bearing(a, b) + 90, m); }); }
  const lane = d => (SIM.laneAt ? SIM.laneAt(d) : 1.6);
  const learnerPos = (d = SIM.d) => shift(SIM.pointAt(d), SIM.headingAt(d) + 90, lane(d));
  const routePath = (d0, d1, side, step = 4) => { const out = []; for (let d = d0; d < d1; d += step) out.push(shift(SIM.pointAt(d), SIM.headingAt(d) + 90, side)); out.push(shift(SIM.pointAt(d1), SIM.headingAt(d1) + 90, side)); return out; };

  // ---------------- actors (adapter over TRAFFIC, with own bookkeeping) ----------------
  const NAMES = { car: 'car', van: 'van', bus: 'PostBus', truck: 'truck', bike: 'cyclist', ped: 'pedestrian' };
  const actors = new Set();
  function fallbackSpawn(o) {   // minimal stand-in when traffic.js is not there: a coloured box moving along the path
    const pts = o.path, cum = cumOf(pts), dim = { car: [4.4, 1.8, 1.5], van: [5.2, 2, 2.2], bus: [11, 2.5, 3.1], truck: [10, 2.5, 3.4], bike: [1.8, 0.6, 1.7], ped: [0.5, 0.5, 1.75] }[o.kind] || [4.4, 1.8, 1.5];
    const col = { car: '#c0392b', van: '#ecf0f1', bus: '#f1c40f', truck: '#2c3e50', bike: '#27ae60', ped: '#e67e22' }[o.kind] || '#c0392b';
    const a = { s: 0, v: o.speed, lonlat: pts[0], gone: false,
      setSpeed(v) { a.v = v; }, go() {}, stopIn() { a.v = 0; }, remove() { a.gone = true; SIM.viewer.entities.remove(ent); } };
    const pos = new C.CallbackProperty(() => C.Cartesian3.fromDegrees(a.lonlat[0], a.lonlat[1], SIM.groundAt(a.lonlat[0], a.lonlat[1]) + dim[2] / 2), false);
    const ori = new C.CallbackProperty(() => { const h = bearing(posOn(pts, cum, a.s), posOn(pts, cum, a.s + 2));
      return C.Transforms.headingPitchRollQuaternion(C.Cartesian3.fromDegrees(a.lonlat[0], a.lonlat[1], 0), new C.HeadingPitchRoll(toRad(h - 90), 0, 0)); }, false);
    const ent = SIM.viewer.entities.add({ position: pos, orientation: ori, box: { dimensions: new C.Cartesian3(dim[0], dim[1], dim[2]), material: C.Color.fromCssColorString(col), outline: true, outlineColor: C.Color.BLACK } });
    a._step = dt => { a.s = Math.min(cum[cum.length - 1], a.s + a.v * dt); a.lonlat = posOn(pts, cum, a.s); if (a.s >= cum[cum.length - 1] - 0.1 && a.v > 0 && !o.keep) a.remove(); };
    return a;
  }
  // spawn({kind, pts, speed (m/s), keep}) -> wrapper with s (m along pts), v, pos(), setSpeed(), remove()
  function spawn(o) {
    const pts = o.pts, cum = cumOf(pts), T = window.TRAFFIC;
    const w = { kind: o.kind, name: NAMES[o.kind] || o.kind, pts, cum, len: cum[cum.length - 1], s: 0, v: o.speed, a: null, fb: false, dead: false, mark: o.mark || 0,
      pos() { const ll = w.a && w.a.lonlat; return w.fb || !ll ? posOn(pts, cum, w.s) : (Array.isArray(ll) ? ll : [ll.lon ?? ll[0], ll.lat ?? ll[1]]); },
      setSpeed(v) { v = Math.max(0, v); if (Math.abs(v - w.v) < 0.05) return; w.v = v; try { if (w.a.setSpeed) w.a.setSpeed(v); else w.a.v = v; if (v > 0 && w.a.go && !w.fb) w.a.go(); } catch (e) {} },
      remove() { if (w.dead) return; w.dead = true; actors.delete(w); try { w.a.remove(); } catch (e) {} } };
    try { if (T && T.spawn) w.a = T.spawn({ kind: o.kind, path: pts, speed: o.speed, v0: o.speed, tag: 'scenario', atEnd: o.keep ? 'stop' : 'remove' }); } catch (e) { console.warn('TRAFFIC.spawn failed', e); }
    if (!w.a) { w.a = fallbackSpawn({ kind: o.kind, path: pts, speed: o.speed, keep: o.keep }); w.fb = true; }
    actors.add(w); return w;
  }
  function stepActors(dt) { const lp = SIM.pointAt(SIM.d); for (const w of actors) {
    if (w.linger && (w.s >= w.len - 1 || planar(lp, w.pos()) > 160)) { w.remove(); continue; }
    if (w.fb) { w.a._step(dt); w.s = w.a.s; if (w.a.gone) { w.dead = true; actors.delete(w); } }
    else { if (w.a.removed) { w.dead = true; actors.delete(w); continue; } const as = w.a && w.a.s; w.s = typeof as === 'number' && isFinite(as) ? as : Math.min(w.len, w.s + w.v * dt); }
  } }

  // ---------------- scenario context ----------------
  function mkCtx(sc) {
    const ctx = { sc, own: [], faults: [], goods: [], notes: [], auto: false, t: 0,
      spawn(o) { const w = spawn(o); ctx.own.push(w); return w; },
      // actor that passes the conflict point (cs metres along the named path) `lead` metres after its start
      through(name, o) { const P = PATHS[name]; if (!P) { console.warn('scenario path missing', name); return null; }
        const lead = Math.min(o.lead, P.cs - 1), after = o.after || 140, raw = subPath(P.pts, P.cs - lead, Math.min(P.cs + after, cumOf(P.pts).pop()));
        const w = ctx.spawn({ kind: o.kind || 'car', pts: offsetPath(raw, o.lane ?? 1.5), speed: o.speed, mark: lead }); w.rem = () => w.mark - w.s; w.v0 = o.speed; return w; },
      fault(m) { if (!ctx.faults.includes(m)) { ctx.faults.push(m); SIM.toast('✗ ' + m, 's3', 4500); } },
      good(m) { if (!ctx.goods.includes(m)) ctx.goods.push(m); },
      note(m) { if (!ctx.notes.includes(m)) ctx.notes.push(m); },
      cleanup(now) { for (const w of ctx.own) { if (now || w.s >= w.len - 1 || w.v === 0) w.remove(); else w.linger = true; } } };   // lingering actors leave once they are far away
    return ctx;
  }
  const brakeCap = (dLeft, a = 3) => Math.sqrt(2 * a * Math.max(0, dLeft));
  let holding = -9;   // last time a scenario deliberately held the autopilot back
  const capV = x => { if (x < 3.2) holding = tNow; if (SIM.v > x) SIM.v = x; };
  const kmh = v => Math.round(v * 3.6);

  // ---------------- scenario types ----------------
  // STOP line with cross traffic. o: stopD, boxD, turn 'left'|'right', alt [other accepted stop ds], cross [{path, kind, kmh, t, from:'left'|'right', lane}]
  function StopScenario(o) { return ctx => {
    let armed = false, t0 = 0, stopped = false, stoppedFar = false, lookL = false, lookR = false, entered = false, pend = [], cross = [], autoT = 0, released = false, minV = 99, slowed = null;
    const lines = [o.stopD, ...(o.alt || [])], enterD = o.stopD + 3.5;
    const variant = !o.cross.length ? 'empty' : pick([['traffic', 0.8], ['none', 0.2]]);   // which of the cross vehicles really come, and when, is random
    let sel = variant === 'none' ? [] : o.cross.filter(() => RND() < crossP()).map(c => ({ ...c, t: Math.max(1.5, c.t + RND() * 3 - 1) }));
    if (variant === 'traffic' && !sel.length) sel = [{ ...o.cross[0] }];
    ctx.variant = variant === 'traffic' ? sel.length + ' vehicle' + (sel.length > 1 ? 's' : '') : variant;
    const judged = w => o.turn === 'left' || w.from === 'left';
    const threat = () => cross.find(w => !w.dead && judged(w) && w.rem() > -4 && w.rem() < Math.max(25, w.v * 4.5));
    return { tick(dt) {
      const d = SIM.d, v = SIM.v;
      if (!armed && (d > o.stopD - 9 || (d > o.stopD - 25 && v < 2.5))) { armed = true; t0 = ctx.t; pend = sel.map(c => ({ ...c, at: t0 + c.t })); }
      for (const c of pend.slice()) { const sp = c.kmh * KMH, P = PATHS[c.path]; if (!P) { pend.splice(pend.indexOf(c), 1); continue; } const lead = Math.min(P.cs - 1, 190);
        if (ctx.t >= c.at - lead / sp) { pend.splice(pend.indexOf(c), 1); const w = ctx.through(c.path, { kind: c.kind, speed: sp, lead: Math.min(lead, Math.max(5, (c.at - ctx.t) * sp)), lane: c.lane }); if (w) { w.from = c.from; cross.push(w); } } }
      const inWin = lines.some(L => d >= L - 6 && d <= L + 1.5);
      if (inWin) minV = Math.min(minV, v);
      if (v < 0.3 && inWin) stopped = true;
      if (v < 0.3 && d < o.stopD - 6 && d > o.stopD - 20) stoppedFar = true;
      if (d > o.stopD - 12 && d < enterD && v < 2.2) { if (SIM.look <= -60) lookL = true; if (SIM.look >= 60) lookR = true; }
      if (S.auto && !entered) {   // autopilot demonstrates: stop at the line, look left and right, wait for a gap
        ctx.auto = true; const hold = o.stopD - 0.6;
        if (!stopped) { if (d > o.stopD - 90) { holding = tNow; SIM.v = hold - d < 0.35 ? 0 : Math.min(Math.max(v, 4.5), brakeCap(hold - d, 2.2) + 0.3); } }
        else if (!released) { autoT += dt; SIM.v = 0; holding = tNow; S.look = autoT < 1.3 ? -90 : autoT < 2.6 ? 90 : autoT < 3.4 ? -90 : 0;
          if (autoT > 3.4 && armed && !cross.some(w => !w.dead && judged(w) && w.rem() > -4 && w.rem() < w.v * 8) && !pend.some(c => c.at - ctx.t < 9 && (o.turn === 'left' || c.from === 'left'))) { released = true; S.look = 0; } else if (autoT > 3.4) S.look = (Math.floor(autoT / 1.3) % 2) ? 90 : -90; }
        else SIM.v = Math.max(SIM.v, 2.5);
      }
      if (!entered && d > enterD) { entered = true;
        if (!stopped) ctx.fault(stoppedFar ? 'Stopped too far back, then rolled over the STOP line: stop AT the line' : `Rolled through the STOP (slowest ${kmh(minV === 99 ? v : minV)} km/h): the wheels must stop completely at the line`);
        else ctx.good('full stop at the line');
        if (!lookL || !lookR) ctx.fault('Moved off without looking ' + (!lookL && !lookR ? 'left and right' : !lookL ? 'left' : 'right') + ' while stopped (turn your head with the mouse)');
        else ctx.good('looked left and right');
        const w = threat();
        if (w) { ctx.fault(`Pulled out in front of a ${w.name} from the ${w.from} (${Math.max(0, Math.round(w.rem()))} m away at ${kmh(w.v)} km/h)`); if (w.rem() > 12) { w.setSpeed(Math.min(w.v, 4)); slowed = w; } }
        else ctx.good(sel.length ? 'waited for a safe gap' : 'road was empty this time (the full stop still counts)');
      }
      if (slowed && d > o.boxD + 9) { slowed.setSpeed(slowed.v0); slowed = null; }
      if (entered && S.auto && d < o.boxD + 5) SIM.v = Math.max(SIM.v, 2.5);
      return d > o.boxD + 28;
    }, rule: 'STOP (Swiss rule): come to a complete halt at the line even if the road looks empty, look left–right–left, creep if the view is blocked, and go only when you force nobody to brake.' };
  }; }

  // Give way to ONE vehicle that arrives at the same moment. o: boxD, hold (m before boxD), path, kind, kmh, lane, lead (s), nearS, maxKmh, fromTxt, faultMsg, okMsg, rule, look (deg, sign = side)
  function YieldScenario(o) { return ctx => {
    const va = o.kmh * KMH, Ta = o.lead || 7, enterD = o.boxD - (o.hold ?? 6); let ws = null, entered = false, looked = false, vEnter = 0, spedIn = false;
    // random variant per approach: nobody / one vehicle / two in a row / one that arrives late
    const variant = pick(o.exitVar ? [['none', 0.2], ['one', 0.32], ['exits', 0.24], ['two', 0.12], ['late', 0.12]] /* signals: 'exits' = a car on the ring that indicates right and leaves before your entry */ : o.rule === PR_RULE ? [['none', 0.45], ['one', 0.3], ['two', 0.13], ['late', 0.12]] : [['none', 0.3], ['one', 0.4], ['two', 0.18], ['late', 0.12]]);
    const leads = variant === 'none' || variant === 'exits' /* signals: */ ? [] : variant === 'one' ? [Ta] : variant === 'two' ? [Ta, Ta + 2.8] : [Ta + 2.2];
    ctx.variant = variant;
    let exW = null, waited = false;
    const exitCar = () => { const P = PATHS[o.path]; if (!P) return null; const back = []; for (let x = o.boxD - 9; x > Math.max(5, o.boxD - 135); x -= 5) back.push(shift(SIM.pointAt(x), SIM.headingAt(x) + 90, -1.7));
      const w = ctx.spawn({ kind: 'car', pts: [...offsetPath(subPath(P.pts, Math.max(0, P.cs - 36), P.cs - 9), o.lane ?? 1.5), ...back], speed: va }); try { w.a.signal = 'right'; } catch (e) {} return w; };
    return { tick() {
      const d = SIM.d, v = SIM.v, left = enterD - d;
      if (variant === 'exits') { if (!exW && left <= Math.max(v, 4.5) * 6 + 2) exW = exitCar(); if (exW && left < 14 && left > 0 && v < 0.5 && !S.auto) waited = true; }
      if (!ws && left <= Math.max(v, 4.5) * Ta + 2) ws = leads.map((t, i) => ctx.through(o.path, { kind: i ? 'car' : o.kind, speed: va, lead: va * t, lane: o.lane, after: o.after })).filter(Boolean);
      if (!ws) return d > o.boxD + 25;
      const pend = ws.filter(w => !w.dead && w.rem() > -3).sort((a, b) => a.rem() - b.rem()), pending = pend.length > 0, w = pend[0], rem = w ? w.rem() : 0;
      if (o.look && left < 45 && left > -1 && (o.look > 0 ? SIM.look >= o.look : SIM.look <= o.look)) looked = true;
      if (o.maxKmh && left < 6 && left > 0 && v * 3.6 > o.maxKmh + 3 && (pending || !ws.length)) spedIn = Math.max(spedIn || 0, v);
      if (S.auto && !entered && pending) { ctx.auto = true; capV(left < 1.2 ? 0 : brakeCap(left - 1, 2.5)); if (left < 40) S.look = o.look ? Math.sign(o.look) * 60 : 0; }
      else if (S.auto && !entered && !ws.length && o.maxKmh && left < 30) { ctx.auto = true; capV(Math.max(o.maxKmh * KMH - 0.5, brakeCap(left, 2) + o.maxKmh * KMH - 0.5)); if (o.look) S.look = left > 1 ? Math.sign(o.look) * 60 : 0; }
      else if (S.auto && ctx.auto && S.look && !pending) S.look = 0;
      if (!entered && d >= enterD) { entered = true; vEnter = v;
        // priority to the right = never HINDER the car from the right. Turning right you join the far lane of its road
        // (not its path): it's only a fault if you pull out so close that it would have to brake (~1.2 s)
        const myTurn = SIM.route.turns.find(t => Math.abs(t.d - o.boxD) < 30), turnRight = o.rule === PR_RULE && myTurn && /right/.test(myTurn.mod || '');
        const thr = turnRight ? va * 1.2 : Math.max(o.nearM || 0, va * (o.nearS || 3.5));
        if (pending && rem < thr) { ctx.fault((turnRight ? 'Turning right, you pulled out just in front of the car from the right: it would have had to brake' : o.faultMsg) + ` (the ${w.name} was ${Math.max(0, Math.round(rem))} m from the junction)`); if (rem > 8) w.setSpeed(Math.min(va, 2)); }
        else if (!ws.length && variant === 'exits') { ctx.good('the car on the roundabout indicated right and left it before your entry: you could go');
          if (waited) ctx.note('You stopped for a car that was indicating right: it was leaving the roundabout, so you could have entered (trust the indicator once the car really starts to turn out).'); }
        else if (!ws.length) ctx.good('nobody came this time: junction was clear');
        else if (!pending) ctx.good((o.okMsg || 'gave way correctly') + (ws.length > 1 ? ' (both vehicles)' : ''));
        else if (turnRight) ctx.good(`turning right, you did not hinder the ${w.name} from the right (it was still ${Math.round(rem)} m away) — correct, as long as you slowed and looked right first`);
        else ctx.good('the ' + w.name + ' was still far enough away');
        if (spedIn && ws.length) ctx.fault(`Too fast into the junction (${kmh(spedIn)} km/h): approach at walking pace so that you can stop`);
        else if (spedIn) ctx.note(`Nobody came this time, but you entered at ${kmh(spedIn)} km/h: too fast to stop if a vehicle had appeared (aim for ${o.maxKmh} km/h or less).`);
        if (o.look && !looked) ctx.note('Tip: turn your head ' + (o.look > 0 ? 'right' : 'left') + ' (mouse)' + ' before the junction; the examiner must see you look.');
      }
      if (entered && d > o.boxD + 8) for (const x of ws) if (!x.dead && x.v < va) x.setSpeed(va);
      return d > o.boxD + 25 && (!pending || d > o.boxD + 60);
    }, rule: o.rule };
  }; }

  // Pedestrian at a zebra. o: zd, from 'right'|'left', stepAt (m), speed (m/s), child
  function ZebraScenario(o) { return ctx => {
    const sgn = o.from === 'left' ? -1 : 1, a0 = sgn * (o.from === 'left' ? 6.5 : 5.2), a1 = -sgn * 6.5, sp = o.speed || 1.4, who = o.child ? 'child' : 'pedestrian';
    const tHit = Math.abs(a0 - 1.6) / sp;   // seconds until the pedestrian is in the middle of the learner's lane
    let w = null, walking = false, crossed = false, stoppedFor = false, made = false, minV = 99;
    const variant = pick(o.child ? [['cross', 0.6], ['stand', 0.25], ['none', 0.15]] : [['cross', 0.55], ['stand', 0.25], ['none', 0.2]]);   // crosses / stands nearby and does NOT cross / nobody
    ctx.variant = variant;
    const lat = () => a0 + (a1 - a0) * Math.min(1, w.s / w.len);
    const cleared = () => !w || w.dead || variant !== 'cross' || (o.from === 'left' ? lat() > lane(o.zd) + 2.2 : lat() < -0.6);
    return { tick() {
      const d = SIM.d, v = SIM.v, left = o.zd - d;
      if (!made) { made = true; if (variant === 'none') return false; const p = SIM.pointAt(o.zd), h = SIM.headingAt(o.zd) + 90, q = shift(shift(p, h, a0 + sgn * 1.3), h - 90, -2.5);
        w = ctx.spawn({ kind: 'ped', pts: variant === 'stand' ? [q, shift(q, h - 90, 0.4)] : [shift(p, h, a0), shift(p, h, a1)], speed: 0, keep: true }); w.name = who; w.v = 0; if (o.child && w.a && w.a.setHuman) w.a.setHuman({ child: true }); try { w.a.setSpeed && w.a.setSpeed(0); } catch (e) {} }
      if (left > 0 && left < 30) minV = Math.min(minV, v);
      if (variant === 'stand' && S.auto && left > 0 && left < 35) { ctx.auto = true; capV(Math.max(7, brakeCap(left - 12, 2) + 7)); }
      if (variant === 'cross' && !walking && left < 70 && (left / Math.max(v, 0.1) <= tHit + (o.child ? 0.5 : 0.8) || (left < 14 && v < 2.5))) { walking = true; w.setSpeed(sp); }
      if (walking && !cleared() && v < 0.4 && left > 0.5 && left < 25) stoppedFor = true;
      if (S.auto && !cleared() && !crossed) { ctx.auto = true; capV(left < 3.2 ? 0 : brakeCap(left - 3, 3)); }
      if (!crossed && left < 1.5) { crossed = true;
        if (!cleared()) ctx.fault(walking ? `Drove over the zebra while the ${who} was crossing` : `Drove past a ${who} waiting at the zebra`);
        else if (variant === 'none') ctx.good('nobody at the zebra this time');
        else if (variant === 'stand') { if (minV * 3.6 <= 36) ctx.good(`the ${who} near the zebra did not cross: you had slowed to ${kmh(minV)} km/h, ready to stop`); else { ctx.good(`the ${who} near the zebra did not cross`); ctx.note(`A ${who} stood near the zebra and you passed at ${kmh(minV)} km/h: you cannot know whether they will cross. Lift off and cover the brake.`); } }
        else ctx.good(stoppedFor ? `stopped and let the ${who} cross` : `the ${who} had crossed before you arrived`); }
      return d > o.zd + 15;
    }, rule: 'Zebra (Swiss rule): pedestrians on the crossing or visibly about to step onto it have priority. Slow early, stop before the yellow stripes, wait until your half of the road is clear.' };
  }; }

  // Motorway on-ramp. o: nodeD (where the acceleration lane meets the carriageway), path
  function MergeScenario(o) { return ctx => {
    // The right lane carries real motorway traffic: three vehicles from behind, each at its own 100-120 km/h (it used to be a truck and a car at 85, far too easy to merge in front of).
    const P = PATHS[o.path], mergeD = o.nodeD - 12, vOf = () => (100 + Math.random() * 20) * KMH, kOf = () => Math.random() < 0.25 ? 'van' : 'car'; let T = null, A = null, B = null, W = [], looked = false, merged = false, autoLookT = 0;
    const remL = () => o.nodeD - SIM.d, gap = w => w.rem() - remL();   // >0: actor is behind the learner
    return { tick(dt) {
      const d = SIM.d, v = SIM.v; if (!P) return true;
      if (!T) { const lead = Math.min(P.cs - 80, remL() + 10); const gB = 62 + 55 + Math.random() * 45; T = ctx.through(o.path, { kind: kOf(), speed: vOf(), lead, lane: 1.6, after: 560 }); A = ctx.through(o.path, { kind: kOf(), speed: vOf(), lead: lead + 62, lane: 1.6, after: 560 }); B = ctx.through(o.path, { kind: kOf(), speed: vOf(), lead: lead + gB, lane: 1.6, after: 560 });
        W = [T, A, B]; for (const w of W) w.vT = vOf(); B.gB = gB; }
      if (!merged) {
        if (remL() > 170) { const want = remL() + 10, sp = Math.max(7, Math.min(36, v + (T.rem() - want) * 0.8)); T.setSpeed(sp); A.setSpeed(Math.max(7, Math.min(36, sp + (A.rem() - T.rem() - 62) * 0.8))); B.setSpeed(Math.max(7, Math.min(36, sp + (B.rem() - T.rem() - B.gB) * 0.8))); }
        else for (const w of W) w.setSpeed(w.vT);   // released 170 m before the end of the lane: from here each drives its own speed and closes in from behind
        if (remL() < 300 && SIM.look <= -60) looked = true;
        if (S.auto && remL() < 260) { ctx.auto = true; if (remL() < 150 && autoLookT < 1.2) { autoLookT += dt; S.look = -90; } else if (S.look === -90) S.look = 0;
          if (remL() < 230 && gap(T) < 34) SIM.v = Math.min(31, SIM.v + 1.6 * dt); }   // accelerate briskly to get clear ahead of the truck
        if (d >= mergeD) { merged = true; if (S.auto) S.look = 0; let bad = false;
          for (const w of W) { const g = gap(w), L = w.kind === 'truck' ? 11 : 7;
            if (Math.abs(g) < L) { bad = true; ctx.fault(`Merged straight into the ${w.name} in the right lane: there was no gap`); }
            else if (g > 0 && g < Math.max(14, w.v * 1.0) && w.v > v - 1) { bad = true; ctx.fault(`Cut in ${Math.round(g)} m in front of the ${w.name}: it had to brake. Merge only into a gap of about 2 seconds`); }
            else if (g < 0 && -g < Math.max(12, v * 0.8) && v > w.v + 1) { bad = true; ctx.fault(`Merged ${Math.round(-g)} m behind the ${w.name} while still faster: keep a 2-second gap`); } }
          if (v * 3.6 < 68) ctx.fault(`Joined the A1 at only ${kmh(v)} km/h: use the acceleration lane to reach traffic speed (90–110)`); else ctx.good(`matched traffic speed (${kmh(v)} km/h)`);
          if (!looked) ctx.fault('No shoulder check to the left (mouse) before moving into the lane'); else ctx.good('shoulder check done');
          if (!bad) ctx.good('picked a safe gap'); }
      } else for (const w of W) { const g = gap(w); w.setSpeed(g > 0 && g < 28 ? Math.min(w.vT, Math.max(8, v - (g < 14 ? 2 : 0))) : w.vT); }   // traffic behind keeps its distance
      return d > o.nodeD + 220;
    }, rule: 'Motorway entry: traffic on the A1 has priority. Accelerate on the lane to traffic speed, mirror – indicator – shoulder check, then slide into a gap without making anyone brake; never stop at the end of the lane unless you must.' };
  }; }

  // PostBus pulling out of a stop in town. o: stopD (bus stop position on the route)
  function BusScenario(o) { return ctx => {
    let w = null, out = false, judged = false, tOut = 0; const vb = 30 * KMH, variant = pick([['pulls out', 0.65], ['stays', 0.35]]); ctx.variant = variant;
    const busD = () => o.stopD + (w ? w.s : 0);
    return { tick(dt) {
      const d = SIM.d, v = SIM.v;
      if (!w) { const pts = [...routePath(o.stopD, o.stopD + 14, 4.2), ...routePath(o.stopD + 22, Math.min(SIM.route._len, o.stopD + 700), 1.6, 6)]; w = ctx.spawn({ kind: 'bus', pts, speed: 0 }); w.v = 0; try { w.a.setSpeed && w.a.setSpeed(0); } catch (e) {} }
      const gapB = busD() - d;
      if (variant === 'stays') { if (!judged && gapB < -12) { judged = true; ctx.good('the bus stayed at the stop this time'); } return judged; }
      if (!out && gapB < Math.max(42, v * 3.5)) { out = true; w.setSpeed(2); try { w.a.signal = 'left'; } catch (e) {} /* signals: */ SIM.toast('🚌 The bus at the stop indicates left…', '', 2500); }
      if (out) { tOut += dt; if (tOut > 1.5 && w.v < vb && !judged) w.setSpeed(vb); if (w.s > 30 && w.a && w.a.sigSet === 'left') w.a.signal = undefined; /* signals: in the lane: indicator off (automatic again) */ }
      if (S.auto && out && gapB < 40 && gapB > -5) { ctx.auto = true; capV(Math.max(0, (w.a.v ?? w.v) + (gapB - 17) * 0.5)); }
      if (out && !judged && gapB < 11 && w.s < 60) { judged = true; ctx.fault(gapB < 5 ? 'Overtook / squeezed past the bus while it was pulling out' : 'Did not slow for the bus pulling out: you closed right up to it'); }
      if (out && !judged && w.s > 60) { judged = true; ctx.good('let the bus pull out'); }
      if (judged && w.s > 60) w.setSpeed(Math.min(50, SIM.limitAt(busD()) || 50) * KMH);
      return (judged && (w.s > 110 || d > busD() + 20)) || d > o.stopD + 200;
    }, rule: 'In built-up areas a bus leaving a marked stop with its indicator on has priority: slow down or stop and let it out (and watch for passengers crossing).' };
  }; }

  // Cyclist riding on the right just before the learner turns right. o: turnD
  function CyclistScenario(o) { return ctx => {
    let w = null, judged = false, looked = false, passed = false, autoT = 0, made = false; const vb = 5, s0 = o.turnD - 78, variant = pick([['cyclist', 0.7], ['none', 0.3]]); ctx.variant = variant;
    const bikeD = () => s0 + (w ? w.s : 0);
    return { tick(dt) {
      const d = SIM.d, left = o.turnD - d;
      if (!made) { made = true; if (variant === 'cyclist') { w = ctx.spawn({ kind: 'bike', pts: routePath(s0, o.turnD + 45, 3.1, 3), speed: vb }); w.name = 'cyclist'; } }
      const gapB = w ? bikeD() - d : 99;
      if (left < 32 && left > -2 && SIM.look >= 60) looked = true;
      if (w && !passed && left < 45 && left > -4 && gapB < -1 && !w.dead) passed = true;
      if (S.auto && !judged && (!w || !w.dead)) { ctx.auto = true; if (gapB < 16 && gapB > -3) capV(Math.max(2.5, vb - 0.5 + (gapB - 9) * 0.4)); if (left < 22 && left > 6) { autoT += dt; S.look = autoT < 1.3 ? 90 : 0; } }
      if (!judged && left < -3) { judged = true; if (S.auto) S.look = 0;
        if (!w) ctx.good('no cyclist this time'); else if (passed) ctx.fault('Overtook the cyclist just before turning right and cut across their path: stay behind and turn after them'); else ctx.good('stayed behind the cyclist');
        if (!looked) ctx.fault('No shoulder check to the right (mouse) before turning right' + (w ? ': a cyclist was beside you' : ' (there was no cyclist this time, but you must always check)')); else ctx.good('right shoulder check done'); }
      return d > o.turnD + 20;
    }, rule: 'Turning right: mirror, indicator, then a shoulder check to the right. Cyclists and mopeds on your right going straight on have priority; never overtake a cyclist shortly before you turn right.' };
  }; }

  // ---------------- definitions ----------------
  // Nothing here is tied to route distances: junction scenarios are anchored on the OSM junction node of their side-road
  // path (scenario-paths.json) and placed wherever the current route passes that node from the right direction; zebra and
  // bus scenarios are anchored on the route's own labels. So they survive route rebuilds and apply to every route that
  // drives through the same junction.
  const PR_RULE = 'Priority to the right: at a junction without signs or markings the vehicle from your right goes first, even from a tiny lane: you must never make it brake or swerve. Slow to walking pace, look right, be ready to stop. Turning right you may go if it is far enough not to be hindered; going straight or left you must let it pass.';
  const RB_RULE = 'Roundabout: vehicles already on it (coming from your left) have priority. Slow, look left, wait for a gap, do not push in; indicate right when leaving.';
  const GW_RULE = 'Give way (triangle): traffic on the road you are joining has priority. Slow down early, look left, stop at the line if there is no safe gap, then join without making anyone brake.';
  const dAng = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  // junction scenarios: path = anchor; rel = direction the actor comes from, relative to the learner's heading (-90 = from the left, +90 = from the right)
  const JUNCTIONS = [
    { id: 'tcs', path: 'tcs_L', rel: -97, tol: 40, make: (b, x) => { const turn = x.exit > 0 ? 'right' : 'left', sd = x.stopD ?? b - 9; return { title: 'STOP: TCS exit onto Route de Dizy', at: sd, trig: Math.max(5, b - 75), end: b + 30,
        brief: 'STOP ahead, turn ' + turn + '. Fast cross traffic, the hedge blocks the view.',
        make: StopScenario({ stopD: sd, boxD: b, turn, cross: [
          { path: 'tcs_L', from: 'left', kind: 'car', kmh: 76, t: 3.2 }, { path: 'tcs_R', from: 'right', kind: 'van', kmh: 70, t: 6.4 }, { path: 'tcs_L', from: 'left', kind: 'car', kmh: 80, t: 9.8 }] }) }; } },
    { id: 'sarrazStop', path: 'sarraz_L', rel: -63, tol: 35, make: (b, x) => ({ title: 'STOP: end of the A1 exit ramp La Sarraz', at: x.stopD ?? b - 3.5, trig: b - 185, end: b + 40,   // the painted STOP line is at 11909 m of route 1 in the app's metres (anchor 11912.5); the route step was moved there (data/step-overrides.json), so x.stopD normally gives it. The old b - 12 judged the stop 8 m before the line
        brief: 'STOP at the end of the ramp, turn left. 80 km/h traffic hidden by bushes.',
        make: StopScenario({ stopD: x.stopD ?? b - 3.5, boxD: b + 10.5, turn: 'left', cross: [
          { path: 'sarraz_L', from: 'left', kind: 'car', kmh: 80, t: 3.4, lane: 0 }, { path: 'sarraz_R', from: 'right', kind: 'truck', kmh: 72, t: 7, lane: 0 }, { path: 'sarraz_L', from: 'left', kind: 'van', kmh: 78, t: 10.5, lane: 0 }] }) }) },
    { id: 'dizy1', path: 'dizy1_R', rel: 83, tol: 35, make: b => ({ title: 'Dizy: priority to the right at Chemin du Mare', at: b, trig: b - 145, end: b + 26, brief: 'Unmarked junction in Dizy: a car may come out of the lane on the right.',
        make: YieldScenario({ boxD: b, hold: 7, path: 'dizy1_R', kind: 'car', kmh: 24, lead: 6, maxKmh: 27, look: 45, rule: PR_RULE, faultMsg: 'Priority to the right ignored', okMsg: 'let the car from the right go first' }) }) },
    { id: 'dizy2', path: 'dizy2_R', rel: 90, tol: 35, make: b => ({ title: 'Dizy: blind unmarked T-junction', at: b, trig: b - 120, end: b + 26, brief: 'Blind T-junction: no signs = priority to the right. Creep out.',
        make: YieldScenario({ boxD: b, hold: 6, path: 'dizy2_R', kind: 'van', kmh: 30, lead: 6, maxKmh: 15, look: 45, rule: PR_RULE, faultMsg: 'Priority to the right ignored at the blind T-junction', okMsg: 'crept out and let the van from the right pass' }) }) },
    { id: 'daillens', path: 'daillens_R', rel: 63, tol: 35, make: b => ({ title: 'Daillens centre: priority to the right', at: b, trig: b - 95, end: b + 28, brief: 'Daillens crossroads: no priority here. Give way to the right.',
        make: YieldScenario({ boxD: b, hold: 8, path: 'daillens_R', kind: 'car', kmh: 27, lead: 6, maxKmh: 20, look: 45, rule: PR_RULE, faultMsg: 'Priority to the right ignored', okMsg: 'let the car from the right go first' }) }) },
    { id: 'lussery', path: 'lussery_R', rel: 121, tol: 30, make: b => ({ title: 'Lussery-Villars: blind priority to the right', at: b, trig: b - 150, end: b + 30, brief: 'Stone wall hides the road from the right: priority to the right.',
        make: YieldScenario({ boxD: b, hold: 8, path: 'lussery_R', kind: 'car', kmh: 34, lead: 6, maxKmh: 20, look: 45, rule: PR_RULE, faultMsg: 'Priority to the right ignored behind the stone wall', okMsg: 'slowed, looked and let the car from the right pass' }) }) },
    { id: 'cossMini', path: 'coss_L', rel: -96, tol: 35, make: b => ({ title: 'Cossonay mini-roundabout: car from the left', at: b, trig: b - 105, end: b + 25, brief: 'Mini-roundabout: give way to traffic already on it (from Route de Morges on your left).',
        make: YieldScenario({ boxD: b, hold: 7, path: 'coss_L', kind: 'car', kmh: 22, lead: 5, nearS: 3, look: -45, rule: RB_RULE, faultMsg: 'Entered the mini-roundabout in front of a car coming from the left', okMsg: 'gave way to the car on the mini-roundabout' }) }) },
    { id: 'penthRing', path: 'penth_ring', rel: -101, tol: 35, make: b => ({ title: 'Penthalaz roundabout: car already on it', at: b, trig: b - 140, end: b + 25, brief: 'Small roundabout: give way to the left.',
        make: YieldScenario({ exitVar: true, boxD: b, hold: 5, path: 'penth_ring', kind: 'car', kmh: 20, lane: 0, lead: 2.3, nearS: 2.3, look: -45, rule: RB_RULE, after: 120, faultMsg: 'Entered the roundabout in front of a car already on it', okMsg: 'gave way to the car on the roundabout' }) }) },
    { id: 'crissier', path: 'crissier_L', rel: -169, tol: 25, ramp: true, make: b => ({ title: 'Crissier: give way at the end of the A1 exit', at: b, trig: b - 190, end: b + 25, brief: 'End of the exit ramp: give way to Route de Crissier (traffic from the left).',
        make: YieldScenario({ boxD: b, hold: 14, path: 'crissier_L', kind: 'van', kmh: 52, lane: 0, lead: 6, nearS: 3.2, look: -45, after: 200, rule: GW_RULE,
          faultMsg: 'Give-way ignored: you pulled onto Route de Crissier in front of traffic', okMsg: 'gave way and joined behind the van' }) }) },
    { id: 'mergeCoss', path: 'mergeCoss', rel: 180, tol: 25, ramp: true, make: b => ({ title: 'A1 on-ramp Cossonay: merge', at: b - 12, trig: b - 400, end: b + 220, brief: 'Acceleration lane: traffic comes up from behind at 100–120 km/h. Find your gap, indicate left (Q), shoulder check (mouse).', make: MergeScenario({ nodeD: b, path: 'mergeCoss' }) }) },
    { id: 'mergeSarraz', path: 'mergeSarraz', rel: 180, tol: 25, ramp: true, make: b => ({ title: 'A1 on-ramp La Sarraz: merge', at: b - 12, trig: b - 380, end: b + 220, brief: 'Tight ramp, then a short acceleration lane: traffic comes up from behind at 100–120 km/h. Indicate left (Q), shoulder check (mouse).', make: MergeScenario({ nodeD: b, path: 'mergeSarraz' }) }) },
  ];
  const zebra = (zd, o = {}) => ({ id: 'zebra' + Math.round(zd), title: o.title || 'Zebra: pedestrian', at: zd, trig: zd - (o.trig || 95), end: zd + 15, brief: o.brief || 'Zebra ahead.', make: ZebraScenario({ zd, ...o }) });
  // label-anchored scenarios (text of the route's own labels)
  const LABELS = [
    { re: /Zebra at the corner right before the mini-roundabout/, kind: 'crossing', o: { from: 'left', title: 'Cossonay old town: zebra before the mini-roundabout', brief: 'Old town, 30 zone: zebra at the corner.' } },
    { re: /Zebras on both sides by the Coop/, kind: 'crossing', o: { from: 'right', trig: 45, title: 'Penthalaz: pedestrian on the exit zebra', brief: 'Leaving the roundabout: zebra on the exit.' } },
    { re: /Zebra just before the mini roundabout/, kind: 'crossing', o: { from: 'right', title: 'Cossonay: zebra before the mini-roundabout', brief: 'Back in Cossonay: zebra just before the mini-roundabout.' } },
    { re: /Zebra in Grand'Rue: parked cars hide/, kind: 'crossing', o: { from: 'right', child: true, speed: 2.3, trig: 60, title: "Grand'Rue: child runs out between parked cars", brief: "Grand'Rue: kindergarten, parked cars hide the zebra. Walking pace." } },
    { re: /Yellow zebra by the flower tubs/, kind: 'crossing', o: { from: 'right', child: true, speed: 1.7, trig: 100, title: 'Daillens school: child at the yellow zebra', brief: 'Collège de Daillens: yellow zebra by the flower tubs.' } },
    { re: /Bus stop (Champ-Vionnet|Cossonay-Ville Centre|Dizy Village)/, kind: 'bus', bus: true },
  ];
  const planar = (a, b) => Math.hypot((a[0] - b[0]) * 76500, (a[1] - b[1]) * 111200);
  function passesOf(r, c) {   // route distances where the route drives over point c
    const out = []; let best = null;
    for (let d = 0; d <= r._len; d += 3) { const x = planar(SIM.pointAt(d, r), c); if (x < 16) { if (!best || x < best.x) best = { d, x }; } else if (best) { out.push(best); best = null; } }
    if (best) out.push(best);
    return out.map(b => { let bd = b.d, bx = b.x; for (let d = b.d - 3; d <= b.d + 3; d += 0.5) { const x = planar(SIM.pointAt(d, r), c); if (x < bx) { bx = x; bd = d; } } return { d: bd, x: bx }; }).filter(b => b.x < 8);
  }
  function distToPath(p, pts) { let m = 1e9; for (let i = 1; i < pts.length; i++) { const ax = (pts[i - 1][0] - p[0]) * 76500, ay = (pts[i - 1][1] - p[1]) * 111200, bx = (pts[i][0] - p[0]) * 76500, by = (pts[i][1] - p[1]) * 111200, ex = bx - ax, ey = by - ay;
    const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / ((ex * ex + ey * ey) || 1))); m = Math.min(m, Math.hypot(ax + ex * t, ay + ey * t)); } return m; }
  // signals: a bus never stands on a roundabout ring or in a junction. Returns the stop position moved >= 40 m past the ring
  // (25 m past a turn), or null (= no bus scenario) when that is too far from the real stop or outside a 50 zone.
  function busSpot(r, d0) { const z = [], SG = window.SIGNALS, pl = SG && SG.plan ? SG.plan(r) : [];
    for (const s of r.steps || []) { if (/roundabout|rotary/.test(s.type)) { const m = pl.find(m => m.step === s); z.push([s.d - 45, (m ? Math.max(m.d, m.d0 || 0) : s.d + 45) + 42]); }
      else if (s.type !== 'depart' && s.type !== 'arrive' && !/straight/.test(s.mod || '')) z.push([s.d - 30, s.d + 26]); }
    for (const l of r.labels || []) if (l.kind === 'roundabout') z.push([l.d - 45, l.d + 60]);
    let d = d0; for (let k = 0; k < 5; k++) { const hit = z.find(q => d > q[0] && d < q[1]); if (!hit) break; d = hit[1] + 1; }
    return d - d0 > 170 || d > r._len - 200 || (SIM.limitAt(d, r) || 50) > 50 ? null : d; }
  // the route's STOP distances can sit several metres before the white line signs.js paints (user: "I stop at the STOP but he says I didn't"):
  // judge against the painted line when one is within 15 m
  function snapStop(r, d) { const M = window.SIGNS && SIGNS.data && SIGNS.data.marks; if (!M || d == null) return d; let best = null;
    for (const m of M) { if (!(m.t === 'stop' || (m.t === 'line' && (m.w || 0) >= 0.4))) continue; const c = m.c; if (!c) continue;
      const pr = SIM.projectToRoute(c[0], c[1], d, r); if (pr && pr[1] < 8 && Math.abs(pr[0] - d) < 15 && (best == null || Math.abs(pr[0] - d) < Math.abs(best - d))) best = pr[0]; }
    return best == null ? d : best; }
  function defsFor(r) {
    const out = [], near = (d, m = 150) => out.some(s => d > s.trig - m && d < s.end + m), P = d => SIM.pointAt(Math.max(0, Math.min(r._len, d)), r);
    for (const J of JUNCTIONS) { const A = PATHS[J.path]; if (!A) continue; const cum = cumOf(A.pts), pIn = posOn(A.pts, cum, A.cs - 14);
      for (const ps of passesOf(r, A.c)) { const d = ps.d; if (d < 20 || d > r._len - 40) continue; const hd = bearing(P(d - 15), P(d - 3)), rel = dAng(bearing(A.c, pIn), hd);
        if (Math.abs(dAng(rel, J.rel)) > J.tol) continue;
        if (J.ramp && distToPath(P(d - 150), A.pts) < 5) continue;   // already on that road: not joining it here
        const stp = (r.steps || []).find(q => q.stop && q.d > d - 40 && q.d < d + 6);   // the route's own STOP line position, if it has one here
        out.push({ ...J.make(d, { stopD: stp ? snapStop(r, stp.d) : null, exit: dAng(bearing(P(d + 6), P(d + 22)), hd) }), id: J.id + '@' + Math.round(d) }); } }
    // any other STOP line on the route (no cross traffic modelled there): still judge the full stop and the looks
    for (const s0 of r.steps || []) if (s0.stop && !near(s0.d, 60)) { const s = { ...s0, d: snapStop(r, s0.d) }; out.push({ id: 'stop@' + Math.round(s.d), title: 'STOP: ' + (s.name || 'junction'), at: s.d, trig: Math.max(5, s.d - 90), end: s.d + 30, brief: 'STOP line ahead: full stop, look left and right.',
      make: StopScenario({ stopD: s.d, boxD: s.d + 6, turn: /left/.test(s.mod || '') ? 'left' : 'right', cross: [] }) }); }
    for (const L of LABELS) for (const l of r.labels || []) { if (l.kind !== L.kind || !L.re.test(l.text) || l.d < 150 || l.d > r._len - 200) continue;
      if (L.bus) { const bd = busSpot(r, l.d);   // signals: bug fix, the label can sit on a roundabout ring (Champ-Vionnet): the bus stood on the roundabout
        if (bd != null && !near(bd, 120) && !out.some(s => s.bus)) out.push({ id: 'bus@' + Math.round(bd), bus: true, title: 'PostBus pulling out (' + l.text.replace(/^Bus stop /, '').replace(/:.*/, '') + ')', at: bd, trig: bd - 92, end: bd + 200, brief: 'Bus stop ahead: a bus that indicates has priority in town.', make: BusScenario({ stopD: bd }) }); }
      else out.push(zebra(l.d, L.o)); }
    // a cyclist on the right before the first free right turn in a built-up area
    for (const st of r.steps || []) { if (st.type !== 'turn' || st.mod !== 'right' || st.d < 400 || near(st.d, 170) || (SIM.limitAt(st.d - 30, r) || 99) > 50) continue;
      out.push({ id: 'bike@' + Math.round(st.d), title: 'Cyclist on your right before turning right' + (st.name ? ' (' + st.name + ')' : ''), at: st.d, trig: st.d - 135, end: st.d + 22, brief: 'Right turn ahead and a cyclist on your right: stay behind, indicate (E), shoulder check right (mouse).', make: CyclistScenario({ turnD: st.d }) }); break; }
    // extra zebra practice from the remaining "Zebra" labels where the route has room for it (max 2 per route)
    let n = 0; for (const l of r.labels || []) { if (n >= 2) break; if (l.kind !== 'crossing' || !/zebra/i.test(l.text) || l.d < 400 || l.d > r._len - 300 || near(l.d)) continue;
      out.push(zebra(l.d, { from: n % 2 ? 'left' : 'right', title: 'Zebra: ' + l.text.replace(/^(Yellow )?Zebras?\s*(crossing\s*)?/i, '').replace(/:.*/, '').slice(0, 44), brief: l.text })); n++; }
    return out.sort((a, b) => a.trig - b.trig);
  }

  // ---------------- engine ----------------
  const score = { speeding: 0 }; let stuckT = 0, overT = 0, overCool = 0, lastDebrief = null, crash = null;
  function buildList() { for (const w of [...actors]) w.remove(); crash = null; lastDebrief = null; let defs = [];
    try { defs = defsFor(SIM.route); } catch (e) { console.error('scenario placement failed', e); }
    list = defs.map(s => ({ ...s, st: 'idle', res: null, run: null, ctx: null })); render(); }
  function start(sc) { sc.st = 'active'; sc.ctx = mkCtx(sc); sc.run = sc.make(sc.ctx); SIM.toast('⚠ ' + sc.brief, '', 3200); render(); }
  function finish(sc, aborted) {
    const c = sc.ctx; sc.st = aborted ? 'idle' : 'done'; c.cleanup(aborted);
    if (!aborted) { const ok = !c.faults.length; sc.res = { ok, faults: c.faults, goods: c.goods, auto: c.auto, variant: c.variant || '' };
      const head = c.auto ? (ok ? 'Autopilot shows the correct way: ' + (c.goods.join(', ') || 'done') : 'Autopilot: ' + c.faults.join('; ')) : ok ? 'Well done: ' + (c.goods.join(', ') || 'clean') + '.' : c.faults.join('. ') + '.';
      lastDebrief = { title: sc.title, ok, text: head, rule: sc.run.rule, notes: c.notes };
      SIM.toast((ok ? '✓ ' : '✗ ') + sc.title + ' — ' + head, ok ? 'ok' : 's3', ok ? 4500 : 7000); }
    sc.run = null; sc.ctx = null; render();
  }
  function collide() {
    if (crash || S.paused) return; const p = learnerPos();
    for (const w of actors) { if (w.dead) continue; const q = w.pos(), dd = dist(p, q), lim = w.kind === 'truck' || w.kind === 'bus' ? 4 : w.kind === 'ped' ? 1.8 : w.kind === 'bike' ? 1.1 : 2.5;
      if (dd < lim && (SIM.v > 0.5 || w.v > 0.5)) { const sc = list.find(s => s.st === 'active' && s.ctx.own.includes(w));
        const why = w.kind === 'ped' ? 'A pedestrian on a zebra always has priority: stop before the stripes.' : sc ? sc.run.rule : 'Keep your distance.';
        if (sc) sc.ctx.fault(`Collision with the ${w.name}`); crash = { sc, w };
        SIM.pause(`💥 Collision with the ${w.name}. ${why}  —  press Enter to continue`, 's3'); return; } }
  }
  function tick(dt) {
    if (!enabled || !SIM.route || SIM.loading || S.mode !== 'drive' || S.paused) return;
    tNow += dt; const d = SIM.d;
    for (const sc of list) {
      if (sc.st === 'idle' && d >= sc.trig && d < sc.at - 3) start(sc);
      else if (sc.st === 'active') { sc.ctx.t += dt; let done = false; try { done = sc.run.tick(dt); } catch (e) { console.error('scenario', sc.id, e); done = true; }
        if (d < sc.trig - 40 || d > sc.end + 400) finish(sc, true); else if (done || d > sc.end + 60) finish(sc); }
      else if (sc.st === 'done' && d < sc.trig - 15) { sc.st = 'idle'; render(); }
    }
    stepActors(dt); collide();
    // autopilot helper: core's autopilot only inches through long "keep 0" zones (give-way lines); once it has made its stop, carry on at walking pace
    if (S.auto) { if (SIM.v < 0.5) stuckT += dt; else if (SIM.v > 4) stuckT = 0; if (stuckT > 3 && tNow - holding > 0.4 && SIM.v < 3) SIM.v = 3; } else stuckT = 0;
    const lim = SIM.limitAt(d); overCool -= dt;
    if (lim && SIM.v * 3.6 > lim + 5 && !S.auto) { overT += dt; if (overT > 3 && overCool <= 0) { score.speeding++; overCool = 12; overT = 0; SIM.toast(`✗ Speeding: ${kmh(SIM.v)} km/h in a ${lim} zone for more than 3 s`, 's3', 3500); render(); } } else overT = 0;
  }

  // ---------------- panel ----------------
  let el;
  function render() { if (!el) return;
    const done = list.filter(s => s.res && !s.res.auto), ok = done.filter(s => s.res.ok).length, esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const rows = list.map((s, i) => { const r = s.res, ic = s.st === 'active' ? '▶' : !r ? '○' : r.ok ? '✓' : '✗', col = s.st === 'active' ? '#ffb020' : !r ? '#9aa3b2' : r.ok ? '#2ecc71' : '#ff4d4f';
      return `<div class="scRow" data-i="${i}" title="Click to jump there"><b style="color:${col}">${ic}</b> ${esc(s.title)}${r && r.auto ? ' <i>(autopilot)</i>' : ''}${r && !r.ok ? `<div class="scWhy">${esc(r.faults[0])}</div>` : ''}</div>`; }).join('');
    const db = lastDebrief ? `<div class="scDb" style="border-left-color:${lastDebrief.ok ? '#2ecc71' : '#ff4d4f'}"><b>${esc(lastDebrief.title)}</b><br>${esc(lastDebrief.text)}<br><span>${esc(lastDebrief.rule)}</span>${lastDebrief.notes.map(n => '<br><em>' + esc(n) + '</em>').join('')}</div>` : '';
    el.innerHTML = `<div class="scHead"><b>Exam scenarios</b> <span>${enabled ? `${done.length ? `${ok}/${done.length} passed · ` : ''}${list.length} on this route${score.speeding ? ` · speeding ×${score.speeding}` : ''}` : 'OFF'}</span></div>` +
      (enabled ? rows + db : '') + (window.SCENARIOS && typeof SCENARIOS.extra === 'function' ? SCENARIOS.extra() : '') + `<div class="scKeys"><kbd>P</kbd> ${enabled ? 'off' : 'on'} · <kbd>J</kbd> jump to next · indicators <kbd>Q</kbd>/<kbd>E</kbd></div>`;
  }
  const jumpD = sc => Math.max(0, Math.min(sc.trig - 15, sc.at - 200));
  function jumpTo(sc) { if (S.paused) return; for (const s of list) if (s.st === 'active') finish(s, true); for (const w of [...actors]) w.remove();
    S.d = jumpD(sc); { const lim = SIM.limitAt(S.d) || 50; S.v = lim >= 80 ? Math.min(S.v, lim * 0.8 * KMH) : Math.min(S.v, 6); } S.look = 0;   // teardown 3d-r1: J kept 44 km/h
    for (const s of list) if (s.st === 'done' && S.d < s.trig) s.st = 'idle'; SIM.toast('Jumped to: ' + sc.title, '', 2000); render(); }
  function makePanel() {
    const css = document.createElement('style');
    css.textContent = `#scen{position:absolute;right:12px;bottom:12px;z-index:10;width:290px;max-height:52vh;overflow:auto;background:rgba(15,17,21,.9);border:1px solid #2a2f3a;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);padding:10px 12px;font:12px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e8eaed}
#scen .scHead{display:flex;justify-content:space-between;margin-bottom:4px;font-size:13px}#scen .scHead span{color:#9aa3b2}
#scen .scRow{padding:2px 0;cursor:pointer}#scen .scRow:hover{color:#fff}#scen .scRow i{color:#9aa3b2}#scen .scWhy{color:#ff8a8c;margin-left:16px;font-size:11px}
#scen .scDb{margin-top:6px;padding:6px 8px;border-left:3px solid #2ecc71;background:rgba(255,255,255,.05);border-radius:6px}#scen .scDb span{color:#c9d1dc;font-size:11px}#scen .scDb em{color:#ffc861;font-size:11px}
#scen .scKeys{margin-top:6px;color:#9aa3b2;font-size:11px}#scen kbd{background:#1f232c;border:1px solid #2a2f3a;border-bottom-width:2px;border-radius:4px;padding:0 4px;font:600 11px ui-monospace,monospace;color:#e8eaed}
body.fly #scen{display:none}`;
    document.head.appendChild(css); el = document.createElement('div'); el.id = 'scen'; el.style.setProperty('display', 'none', 'important');   /* hidden: the scenarios still run and are judged, the list is just not on screen */ document.body.appendChild(el);
    el.addEventListener('click', e => { const row = e.target.closest('.scRow'); if (row && enabled) jumpTo(list[+row.dataset.i]); });
  }
  function onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return; const k = e.key.toLowerCase();
    if (k === 'enter' && crash) { const c = crash; crash = null; c.w.remove(); SIM.resume(); if (c.sc && c.sc.st === 'active') { for (const w of c.sc.ctx.own) w.remove(); finish(c.sc); } return; }
    if (k === 'p') { enabled = !enabled; store.set('scen', enabled); if (!enabled) { for (const s of list) if (s.st === 'active') finish(s, true); for (const w of [...actors]) w.remove(); }
      SIM.toast(enabled ? 'Exam scenarios ON' : 'Exam scenarios OFF', '', 1500); render(); }
    if (k === 'j' && enabled && SIM.route) { const sc = list.find(s => jumpD(s) > SIM.d + 10 && s.st !== 'active') || null; if (sc) jumpTo(sc); else SIM.toast('No more scenarios on this route (try another route: 1–7)', '', 2200); }
  }

  window.SCENARIOS = {
    async init(sim) {
      SIM = sim; C = SIM.Cesium; S = SIM.state; enabled = store.get('scen', true);
      try { PATHS = await (await fetch('scenario-paths.json')).json(); } catch (e) { console.warn('scenario-paths.json missing: junction scenarios disabled', e); PATHS = {}; }
      makePanel(); SIM.onRoute(buildList); SIM.onTick(tick); addEventListener('keydown', onKey);
    },
    get list() { return list; }, get actors() { return [...actors]; }, get enabled() { return enabled; }, score, jumpTo: i => jumpTo(list[i]),
    // hooks for life.js: hold() = "something is deliberately holding the autopilot" (suppresses the un-stick helper); extra = fn() -> html appended to the panel; force = variant name for tests
    hold() { holding = tNow; }, _tick: dt => tick(dt), render: () => render(), extra: null, force: null,
  };
})();
