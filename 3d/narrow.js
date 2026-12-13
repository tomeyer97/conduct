// Cossonay 3D Drive — narrow roads (narrow): roads too narrow for two cars to pass at speed ("route étroite"), no sign, pure judgement.
//
// Data: narrow.json (tools/narrow-roads.mjs: swisstopo swissTLM3D road classes along every route + Street View notes + a curated list).
//   'single'  single track (~3 m, TLM 3m Strasse / 2m Weg, or a 4m-class road the survey / the user calls single-track): when two cars meet,
//             one of them stops at the edge (or in a passing place / field entrance) and the other creeps past
//   'tight'   4–6 m without a centre line (TLM 4m Strasse): two cars pass, but only slowly and with the right wheels at the edge
// Law: OCR art. 4 al. 2 — on a road too narrow for two vehicles, be able to stop within HALF the distance you can see. Art. 9 al. 1 — on a
// steep narrow road the downhill vehicle gives way (unless the uphill one is nearer a passing place); heavy vehicles have precedence.
// 1. Lane: the learner's rails lane (core laneAt hook) sits centre-right on the narrow road and moves to the right edge while a car comes;
//    every route-path actor (TRAFFIC.sideAdj) drives at the real width (oncoming cars close to the centre, not 3.5 m away).
// 2. Coach: the "keep" range shows the recommended speed (stop within half the sight distance, sight from the bends + crests, capped by the
//    limit); the autopilot follows it. ⚠ tip when clearly faster, ✗ when much faster into a blind bend.
// 3. Traffic: ambient oncoming cars on a narrow stretch slow down (~40 km/h on 'tight', 30 in villages); on 'single' one of the two gives way: the AI stops at
//    the edge when it should (downhill / nearer a passing place / random), otherwise it slows, expects the learner to stop and creeps past.
//    On some stretches (cfg.p[traffic level], always in the drill) a dedicated oncoming car is sent so that a meeting really happens.
// 4. Judging (not on autopilot): ✗ meeting faster than ~30 km/h on 'tight' / not stopping (> 12 km/h) on 'single' when it was your turn /
//    squeezing past a waiting car too fast / not moving right (free steering) · ✓ slowed and kept right / stopped at the edge.
// Free steering: no "keep right" warning for sitting centre-right on a narrow road (freedrive's two-way check is off where the lane is narrow,
// bikes.js asks NARROW.excuse); narrow.js itself warns when the car is clearly left of the middle.
// Drill: /3d/?narrow=<routeId>:<d>[,…] | all | single — the car starts ~200 m before the stretch, an oncoming car always comes.  ] next · [ repeat
// Per frame: a scan of the route's stretches (≤ 25) and of the traffic actors (≤ ~25); everything else is precomputed in narrow.json.
// API (window.NARROW): cfg, data, items, log, stats, force ('car' | 'none' | null), drill, at(d) (stretch or null), recAt(d) (km/h or null),
//   excuse(d), meetW, _tick(dt)
(() => {
  let SIM, S, T, DATA = null, items = [], builtFor = null, tNow = 0, meetW = 0, cfT = 0;
  const Q = new URLSearchParams(location.search);
  const cfg = { p: { light: 0.25, normal: 0.4, heavy: 0.6, rush: 0.6 }, blend: 25,
    lane: { single: { alone: 0.2, meet: 1.0, ai: 1.3 }, tight: { alone: 0.6, meet: 1.1, ai: 1.4 } },   /* eye lane (car centre = +0.3) alone / meeting; AI car centre */
    tightKmh: 40, tightFault: 50, vilKmh: 30, vilFault: 40,   /* 'tight' = swisstopo 4-6 m class: the wide end is ordinary, so only clearly too fast is a fault */   /* 'tight' in a village (limit <= 50): streets are a little wider, meet at 30 */
    singleStop: 12, passKmh: 22, warnOver: 8, faultOver: 15, tipCool: 25, look: 170, vAi: { single: 12.5, tight: 15 } };
  const log = [], stats = { warned: 0, spawned: 0, meetings: 0, faults: 0, ok: 0, tips: 0 };
  const say = (...a) => { log.push(a.join(' ')); if (log.length > 200) log.shift(); };
  const kmh = v => Math.round(v * 3.6), RND = () => (window.LIFE && typeof LIFE.rand === 'function' ? LIFE.rand() : Math.random());
  const level = () => (window.SETTINGS ? SETTINGS.get('traffic') : 'normal') || 'normal';
  const sstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  const freeOn = () => !!(window.FREEDRIVE && FREEDRIVE.active);
  const toast = (t, cls = '', ms = 5000) => { try { SIM.toast(t, cls, ms); } catch {} };

  // ---------------- stretches ----------------
  function prepRoute(r) {
    if (r._nar) return r._nar; const L = (DATA && DATA.routes && DATA.routes[r.id]) || [];
    r._nar = L.map((s, i) => ({ ...s, i, L: cfg.lane[s.cls] || cfg.lane.tight, a: s.d0 - cfg.blend, b: s.d1 + cfg.blend, len: s.d1 - s.d0 })); return r._nar; }
  let hitW = 0;   // weight of the last stretchAt hit (1 inside, 0..1 in the blend zones)
  function stretchAt(r, d) { const L = r._nar || (DATA ? prepRoute(r) : null); if (!L) return null;
    for (let i = 0; i < L.length; i++) { const q = L[i]; if (d < q.a || d > q.b) continue; hitW = sstep(Math.min((d - q.a) / cfg.blend, (q.b - d) / cfg.blend)); return q; } return null; }
  const inside = (r, d) => { const q = stretchAt(r, d); return q && d >= q.d0 && d <= q.d1 ? q : null; };
  const idx = (q, d) => Math.max(0, Math.min(q.v.length - 1, Math.round((d - q.d0) / (DATA.step || 10))));
  const recAt = (q, d) => q.v[idx(q, d)], sightAt = (q, d) => q.s[idx(q, d)];
  const cfAt = (d, r) => (SIM.centreFix ? SIM.centreFix(d, r) : 0) || 0;
  // where the real road centre is (swisstopo axis, centre-fix.json) relative to the route line: smoothed over ±30 m and clamped to ±2 m,
  // every 5 m of the stretch; on a 3 m road the route line can be off the tarmac. Built per route once centre-fix.json is loaded.
  function cfBuild(r) { for (const q of r._nar || []) { const a = []; for (let d = q.a; d <= q.b + 4.9; d += 5) { let s = 0; for (let k = -3; k <= 3; k++) s += cfAt(d + k * 10, r); a.push(Math.max(-2, Math.min(2, s / 7))); } q.cf = a; } }
  const cfQ = (q, d) => q.cf ? q.cf[Math.max(0, Math.min(q.cf.length - 1, Math.round((d - q.a) / 5)))] : 0;
  // core laneAt hook: centre-right on a narrow road, to the right edge while a car comes (meetW, current route only)
  function laneHook(r, d, o) { const q = stretchAt(r, d); if (!q) return o; const w = hitW, m = r === SIM.route ? meetW : 0;
    const tgt = cfQ(q, d) + q.L.alone + (q.L.meet - q.L.alone) * m; return o - Math.max(0, S.laneOffset - tgt) * w; }
  // TRAFFIC.sideAdj (chained before calming's): route-path vehicles drive at the real width of the narrow road
  function sideAdj(r, d, side, dir) { const q = stretchAt(r, d); if (!q) return side; const a = Math.abs(side), sg = side < 0 ? -1 : 1; let t;
    if (a >= 1.0 && a <= 2.2) t = sg * q.L.ai; else if (a > 2.2 && a <= 3.4) t = sg * Math.max(q.L.ai, q.w / 2 - 0.3); else return side;
    return side + (cfQ(q, d) + t - side) * hitW; }

  // ---------------- coach: the recommended speed in the "keep" range ----------------
  let advKey = '', advOut = null;
  function adviceHook(a, r, d) {
    if (r !== SIM.route) return a; const q = inside(r, d); if (!q) return a; const rec = recAt(q, d), sight = sightAt(q, d);
    const key = q.i + ':' + rec + ':' + sight + ':' + (a ? a.keep + a.do : ''); if (key === advKey) return advOut; advKey = key;
    const aoi = { kind: 'narrow', text: `Route étroite ~${q.w} m: you see ~${sight} m → max ${rec} km/h (stop within half of it)` };
    const nums = a && String(a.keep).match(/\d+/g);
    if (a && nums) { const lo = Math.min(...nums.map(Number)), hi = Math.max(...nums.map(Number));
      if (lo === 0) advOut = a;
      else advOut = { ...a, keep: hi <= rec ? a.keep : `${Math.min(lo, Math.max(15, rec - 10))}–${rec}`, aoi: [...(a.aoi || []), aoi] }; }
    else advOut = { keep: `${Math.max(15, rec - 10)}–${rec}`, do: q.cls === 'single' ? 'Single-track road: centre-right, ready to stop; pull right or stop at the edge for oncoming cars' : 'Narrow road, no centre line: keep right, slow right down when a car comes',
      look: 'As far ahead as you can see: oncoming cars, field entrances, passing places', sev: 1, quiet: true, aoi: [aoi] };
    return advOut; }

  // ---------------- meetings with oncoming vehicles ----------------
  const live = new Set();
  const nameOf = a => a.kind === 'truck' ? 'lorry' : a.kind === 'bus' ? 'bus' : a.kind === 'van' ? 'van' : 'car';
  function decide(q, a, d) {   // who gives way on a single-track road: 'ai' (the oncoming car stops at the edge) or 'lrn' (the learner)
    if (q.cls !== 'single') return { role: 'both', why: '' };
    const nm = nameOf(a);
    if (a.kind === 'truck' || a.kind === 'bus') return { role: 'lrn', why: `a ${nm} has precedence over a car (OCR art. 9)` };
    const e = Math.min(a.d, d + 120), h0 = SIM.terrainAt(d), h1 = SIM.terrainAt(e), g = h0 != null && h1 != null && e - d > 20 ? (h1 - h0) / (e - d) : 0;
    const pp = (q.pp || []).filter(x => x > d + 8 && x < a.d - 8), near = pp.length ? (pp[0] - d < a.d - pp[pp.length - 1] ? 'lrn' : 'ai') : null;
    if (Math.abs(g) > 0.05) { const down = g < 0 ? 'lrn' : 'ai';
      if (near && near !== down) return { role: near, why: near === 'lrn' ? 'you were nearer the passing place' : `the ${nm} was nearer the passing place` };
      return { role: down, why: down === 'lrn' ? `you were going downhill (${Math.round(-g * 100)} %): on a steep narrow road the downhill car gives way (OCR art. 9)` : `the ${nm} was coming downhill: it gives way (OCR art. 9)` }; }
    if (near) return { role: near, why: near === 'lrn' ? 'you were nearer the widening / side entrance' : `the ${nm} was nearer the widening / side entrance` };
    if (D.active) { const it = D.list[D.i]; return (D.i + (it ? it.rep || 0 : 0)) % 2 ? { role: 'lrn', why: 'you had the easier place to pull in at the edge' } : { role: 'ai', why: `the ${nm} had the easier place to pull in` }; }
    return RND() < 0.5 ? { role: 'lrn', why: 'you had the easier place to pull in at the edge' } : { role: 'ai', why: `the ${nm} had the easier place to pull in` }; }
  function judge(m, a) {
    stats.meetings++; if (m.auto || S.auto) { m.res = 'auto'; return; }
    const sp = kmh(m.vMax), nm = nameOf(a), q = m.q, needSide = q.L.meet + 0.3 - 0.45;
    const atJct = S.r && S.r.turns && S.r.turns.some(t => t.d > S.d - 30 && t.d < S.d + 30);   /* at a junction / STOP line the position is set by the junction, not by the meeting */
    const sideBad = m.free && m.sideMin < needSide && !atJct;
    let fault = null, ok = null;
    if (m.role === 'both') { const vil = q.lim <= 50; if (sp > (vil ? cfg.vilFault : cfg.tightFault)) fault = `✗ Narrow road: you met the oncoming ${nm} at ${sp} km/h. Two cars only just fit here — slow right down (about ${vil ? cfg.vilKmh : cfg.tightKmh} km/h or less) and keep your right wheels at the edge.`;
      else if (sideBad) fault = `✗ Narrow road: the ${nm} came and you stayed in the middle (${m.sideMin.toFixed(1)} m right of the centre). Move to the right edge when you meet someone.`;
      else ok = `✓ Narrow road: you slowed to ${sp} km/h and kept right to let the ${nm} by.`; }
    else if (m.role === 'lrn') { if (sp > cfg.singleStop) fault = `✗ Narrow road, single track: it was up to you to stop at the edge (${m.why}) — you met the ${nm} at ${sp} km/h. Stop, right wheels on the verge, and let it creep past.`;
      else if (sideBad) fault = `✗ Narrow road: you stopped, but in the middle of the track (${m.sideMin.toFixed(1)} m right of the centre) — pull to the right edge so the ${nm} can pass.`;
      else ok = `✓ Narrow road, single track: you ${m.vMin < 0.4 ? 'stopped' : 'crawled'} at the edge and let the ${nm} by (${m.why}). Correct.`; }
    else { if (sp > cfg.passKmh) fault = `✗ Narrow road: the ${nm} stopped at the edge for you (${m.why}), but you squeezed past at ${sp} km/h — walking pace past a waiting car.`;
      else if (sideBad) fault = `✗ Narrow road: the ${nm} waited at the edge, but you passed it in the middle of the track — keep to the right edge.`;
      else ok = `✓ Narrow road, single track: the ${nm} waited at the edge (${m.why}); you passed slowly on the right. Correct.`; }
    const now = performance.now();   /* one verdict per incident: a row of oncoming cars is one meeting, not one fault per car */
    if (fault) { stats.faults++; m.res = 'fault'; if (now - lastVerdict.fault < 30000) return; lastVerdict.fault = now; say('fault', m.role, sp); toast(fault, 's3', 7500); }
    else { stats.ok++; m.res = 'ok'; if (now - lastVerdict.ok < 30000 || now - lastVerdict.fault < 30000) return; lastVerdict.ok = now; say('ok', m.role, sp); toast(ok, 'ok', 4200); } }
  const lastVerdict = { fault: -1e9, ok: -1e9 };
  let waitT = 0, waitHint = false;
  function manage(dt, r, d, v) {
    let want = 0; const free = freeOn(), F = window.FREEDRIVE;
    for (const a of T.actors) {
      if (a.removed || !a.P || a.P.route !== r || a.P.dir > 0 || a.kind === 'ped' || a.kind === 'bike' || (a.tag !== 'ambient' && a.tag !== 'narrow')) continue;
      const ad = a.d; if (ad == null) continue; const gap = ad - d; let m = a._nm;
      if (!m) { if (gap > cfg.look || gap < 5) continue; const q = inside(r, Math.min(ad, d + 60)) || inside(r, ad) || inside(r, d); if (!q || ad > q.d1 + 40) continue;
        m = a._nm = { q, c0: a.cruise, st: 'app', vMax: 0, vMin: 99, sideMin: 9, free, judged: false, auto: false, t0: tNow, ...decide(q, a, d) }; say('meet', a.tag, m.role, Math.round(gap)); }
      if (m.st === 'gone') continue;
      if (gap < 95 && gap > -6) want = 1;
      if (S.auto && gap < 80) m.auto = true;
      if (gap < 15 && gap > -3) { m.vMax = Math.max(m.vMax, v); m.vMin = Math.min(m.vMin, v); if (free && F) m.sideMin = Math.min(m.sideMin, F.offset - cfQ(m.q, d)); m.free = m.free || free; }
      if (gap < -4 && !m.judged) { m.judged = true; judge(m, a); }
      if (gap < -6) { m.st = 'gone'; try { if (a.hold != null || a.held) a.go(); a.setSpeed(m.c0); } catch {} continue; }
      try {
        if (m.role === 'both') { a.setSpeed(Math.min(m.c0, gap < 30 ? 4.2 : gap < 110 ? (m.q.lim <= 50 ? cfg.vilKmh : cfg.tightKmh) / 3.6 : m.c0)); }
        else if (m.role === 'ai') {
          if (m.st === 'app' && gap < 120) { const s = Math.max(4, a.v * a.v / 4); a.stopIn(Math.min(s, Math.max(2, gap - 12))); m.st = 'hold'; say('ai holds', Math.round(gap)); }
          if (m.st === 'hold') { const waiting = a.v < 0.3 && v < 0.5 && gap > 8 && !S.auto;
            waitT = waiting ? waitT + dt : 0;
            if (waitT > 4 && !waitHint) { waitHint = true; stats.tips++; toast(`⚠ Narrow road: the oncoming ${nameOf(a)} waits for you at the edge — go on slowly, keep right.`, '', 5000); }
            if (waitT > 10) { m.st = 'creep'; a.go(); a.setSpeed(2.5); } } }
        else {   /* 'lrn': it slows down, expects the learner to stop at the edge, then creeps past */
          if (m.st === 'app') { a.setSpeed(Math.min(m.c0, gap < 140 ? 5 : m.c0)); if (gap < 40) { if (v < 1.5) { m.st = 'creep'; a.setSpeed(2.8); } else { a.stopIn(Math.max(1.5, Math.min(gap - 10, a.v * a.v / 5))); m.st = 'wait'; } } }
          else if (m.st === 'wait' && (v < 1.5 || gap < 6)) { m.st = 'creep'; a.go(); a.setSpeed(2.8); } }
      } catch (e) { console.warn('narrow', e); m.st = 'gone'; }
      if (tNow - m.t0 > 90) m.st = 'gone';
    }
    meetW += (want - meetW) * Math.min(1, dt * (want ? 1.6 : 0.8)); if (meetW < 0.002) meetW = 0;
    if (!want) { waitT = 0; waitHint = false; }
  }
  // autopilot: slow down / stop for a meeting (free steering asks SIM.autoCap too)
  function capNow() { const r = SIM.route, d = SIM.d; if (!r || !r._nar || !r._nar.length || !T) return Infinity; let cap = Infinity;
    for (const a of T.actors) { const m = a._nm; if (!m || m.st === 'gone' || a.removed || a.P.route !== r) continue; const gap = a.d - d; if (gap < -2 || gap > 120) continue;
      if (m.role === 'lrn' && m.st !== 'creep') cap = Math.min(cap, Math.sqrt(2 * 2 * Math.max(0, gap - 30)));
      else if (m.role === 'lrn') cap = Math.min(cap, gap > 1 ? 0 : Infinity);
      else cap = Math.min(cap, m.role === 'ai' ? 4.5 : 6.5); }
    return cap; }

  // ---------------- per stretch: heads-up, speed, dedicated oncoming car ----------------
  function reset(q) { q.st = 'idle'; q.warned = false; q.spawned = false; q.variant = 'none'; q.fastFault = false; q.w8 = null; q.dm = null; }
  function arm(q, d) { reset(q); q.st = 'armed';
    if (!T || !T.spawn || NARROW.on === false) return;
    if (D.active) { const it = D.list[D.i]; q.variant = it && it.d >= q.d0 - 30 && it.d <= q.d1 ? 'car' : 'none'; }
    else if (NARROW.force ? NARROW.force === 'car' : RND() < (cfg.p[level()] ?? 0.4)) q.variant = 'car';
    if (q.variant === 'car') {   /* where to meet: a blind spot half the time (that is the lesson), else somewhere in the first 900 m */
      const from = Math.max(q.d0 + 40, D.active ? D.list[D.i].d + 60 : d + 150), to = Math.min(q.d1 - 30, from + 900); if (to <= from) { q.variant = 'none'; return; }
      const bl = (q.blind || []).filter(b => b[0] > from && b[0] < to); q.dm = bl.length && RND() < 0.5 ? bl[Math.floor(RND() * bl.length)][0] : from + RND() * (to - from); }
    say('arm', q.u, q.cls, q.variant, q.dm && Math.round(q.dm)); }
  function spawnFor(q, d, v, r) {
    if (T.actors.some(a => !a.removed && a.P && a.P.route === r && a.P.dir < 0 && a.d > d && a.d < q.dm + 250 && a.kind !== 'ped' && a.kind !== 'bike')) { say('skip spawn: oncoming already there'); return; }
    const va = Math.min(cfg.vAi[q.cls], (SIM.limitAt(q.dm) || 50) / 3.6), Tl = (q.dm - d) / Math.max(v, 8), from = Math.min(r._len - 5, Math.max(q.dm + 40, Math.min(q.dm + 320, q.dm + va * Tl)));
    const kind = RND() < 0.12 ? 'van' : RND() < 0.05 ? 'truck' : 'car';
    let a = null; try { a = T.spawn({ kind, path: { route: r, from, to: Math.max(5, d - 150) }, speed: va, v0: va, followLimits: 1, tag: 'narrow', atEnd: 'remove' }); } catch (e) { console.warn('narrow: spawn failed', e); }
    if (a) { live.add(a); stats.spawned++; say('spawn', q.u, kind, Math.round(from), 'meet ~', Math.round(q.dm)); } }
  let overT = 0, lastTip = -1e9, leftT = 0;
  function headsUp(q, d) {
    const rec = recAt(q, Math.max(q.d0, d)), w = q.w;
    if (q.cls === 'single') return `⚠ Route étroite: single track (~${w} m), no room for two cars${q.name ? ' — ' + q.name : ''}. Vitesse adaptée à la visibilité, prêt à s'arrêter: stop within half of what you can see (now ≤ ${rec} km/h); for an oncoming car one of you stops at the edge.`;
    return `⚠ Route étroite (~${w} m, no centre line)${q.name ? ' — ' + q.name : ''}: two cars pass only slowly. Vitesse adaptée à la visibilité, prêt à s'arrêter (now ≤ ${rec} km/h); meet oncoming cars at ${cfg.tightKmh} km/h or less, right wheels at the edge.`; }
  function tick(dt) {
    const r = SIM.route; if (!r || SIM.loading || S.mode !== 'drive') return;
    if (builtFor !== r) { builtFor = r; items = prepRoute(r); items.forEach(reset); clearActors(); meetW = 0; cfBuild(r); cfT = 3; }
    if (cfT > 0 && (cfT -= dt) <= 0) cfBuild(r);   /* centre-fix.json may arrive after the first route */
    if (S.paused || !items.length) return;
    tNow += dt; const d = SIM.d, v = SIM.v, auto = !!S.auto;
    for (let i = 0; i < items.length; i++) { const q = items[i];
      if (d < q.d0 - 280 || d > q.d1 + 60) { if (q.st !== 'idle') reset(q); continue; }
      if (q.st === 'idle') arm(q, d);
      if (!q.warned && d > q.d0 - 45 && d < q.d0 + 30 && v > 1) { q.warned = true;
        if (q.cls === 'single' || (q.lim > 50 && q.len >= 400) || D.active) { stats.warned++; toast(headsUp(q, d), '', 7000); } }
      if (q.variant === 'car' && !q.spawned && q.dm != null && q.dm - d < 330 && q.dm - d > 60) { q.spawned = true; spawnFor(q, d, v, r); }
      if (d >= q.d0 && d <= q.d1 && !auto) {   /* speed vs. what can be seen */
        const rec = recAt(q, d), sp = v * 3.6, sight = sightAt(q, d);
        overT = sp > rec + cfg.warnOver ? overT + dt : 0;
        if (!q.fastFault && sight < 60 && rec <= 45 && sp > rec + cfg.faultOver && overT > 0.8) { q.fastFault = true; stats.faults++; lastTip = tNow;
          toast(`✗ Narrow road: ${Math.round(sp)} km/h into a blind bend — you can see only ~${sight} m. On a road too narrow for two cars you must be able to stop within half of that (OCR art. 4): ${rec} km/h at most here.`, 's3', 7000); }
        else if (overT > 2 && tNow - lastTip > cfg.tipCool) { lastTip = tNow; stats.tips++;
          toast(`⚠ Narrow road: ${Math.round(sp)} km/h — you can see about ${sight} m; to stop within half of it, ${rec} km/h at most. Someone may come round the bend.`, '', 5200); }
        const F = window.FREEDRIVE;   /* free steering: clearly left of the middle with nobody coming */
        if (freeOn() && F && meetW < 0.1 && sp > 15 && F.offset - cfQ(q, d) < -0.4) { leftT += dt; if (leftT > 3) { leftT = -6; toast('⚠ Narrow road: keep right — you are left of the middle; a car can appear any moment.', '', 3500); } } else if (leftT > 0) leftT = 0;
        else if (leftT < 0) leftT = Math.min(0, leftT + dt); } }
    try { manage(dt, r, d, v); } catch (e) { console.error('narrow manage', e); }
    if (S.auto && !freeOn()) { const cap = capNow(); if (SIM.v > cap) SIM.v = Math.max(0, Math.max(cap, SIM.v - 4 * dt)); }
    for (const a of [...live]) if (a.removed) live.delete(a); else if (a.d != null && a.d < d - 160) a.remove();
  }
  function clearActors() { for (const a of [...live]) { try { if (!a.removed) a.remove(); } catch {} } live.clear(); }
  function excuse(d) { const r = S && S.r; return !!(r && r._nar && inside(r, d)); }

  // ---------------- drill: ?narrow=<routeId>:<d>,… | all | single ----------------
  const D = { active: false, list: [], i: 0, state: 'idle' };
  let nextT = null, answered = false, drillActor = null;
  function drillList() { const spec = Q.get('narrow'); if (!spec || !DATA) return [];
    const all = []; for (const [id, L] of Object.entries(DATA.routes || {})) for (const s of L) all.push({ id, d: s.d0, u: s.u, first: s.first, cls: s.cls, name: s.name });
    if (spec === 'all' || spec === 'single') return all.filter(x => x.first && (spec === 'all' || x.cls === 'single')).sort((a, b) => (a.cls === 'single' ? 0 : 1) - (b.cls === 'single' ? 0 : 1));
    return spec.split(',').map(s => { const k = all.find(x => x.u === s); if (k) return k; const [id, d] = s.split(':'); return { id, d: +d }; }).filter(x => x.id && isFinite(x.d)); }
  async function go(i, rep) {
    clearTimeout(nextT); D.i = (i + D.list.length) % D.list.length; const it = D.list[D.i], k = SIM.ROUTES.findIndex(r => r.id === it.id);
    if (k < 0) { toast(`Narrow-road drill: route ${it.id} not found`, 's3'); return; }
    it.rep = (it.rep || 0) + (rep ? 1 : 0);
    const d0 = Math.max(5, it.d - 200); answered = false; D.state = 'drive'; drillActor = null;
    if (S.ri !== k) await SIM._selectRoute(k, d0); else { S.d = d0; S.v = 0; }
    S.v = 0; S.auto = false; for (const q of items) reset(q); clearActors();
    const q = (SIM.route._nar || []).find(x => it.d >= x.d0 - 30 && it.d <= x.d1);
    setTimeout(() => toast(`🔎 Narrow road ${D.i + 1}/${D.list.length}${q && q.name ? ': ' + q.name : ''}${q && q.where ? ' (' + q.where + ')' : ''} — route ${k + 1}, starts in ${Math.round(Math.max(0, (q ? q.d0 : it.d) - d0))} m. A car will come the other way.  ] next · [ repeat`, '', 6500), 600); }
  function drillTick() {
    if (D.state !== 'drive' || !SIM.route || S.loading) return; const it = D.list[D.i]; if (SIM.route.id !== it.id || answered) return;
    const q = (SIM.route._nar || []).find(x => it.d >= x.d0 - 30 && it.d <= x.d1); if (!q) return;
    if (!drillActor) drillActor = [...live].find(a => a._nm) || T.actors.find(a => !a.removed && a._nm && a._nm.q && a._nm.q.i === q.i) || null;
    const m = drillActor && drillActor._nm, done = (m && m.judged && SIM.d > drillActor.d + 40) || SIM.d > q.d1 + 20 || SIM.d > it.d + 1500; if (!done) return;
    answered = true; D.state = 'done';
    const rule = q.cls === 'single' ? `Single track (~${q.w} m): two cars cannot pass — one stops at the edge or in a passing place / field entrance (downhill car or the one nearer a widening; heavy vehicles have precedence), the other creeps past.`
      : `Narrow (~${q.w} m, no centre line): both slow right down (${cfg.tightKmh} km/h or less) and put the right wheels at the edge.`;
    const who = m ? (m.role === 'lrn' ? ` This time YOU had to stop: ${m.why}.` : m.role === 'ai' ? ` This time the oncoming car stopped: ${m.why}.` : '') : '';
    toast(`Answer: ${rule}${who} Speed: stop within half of what you can see — here ${q.vmin}–${q.vmax} km/h depending on the bends and crests.${m && m.res ? '  — you: ' + m.res : ''}`, '', 10000);
    if (D.i < D.list.length - 1) nextT = setTimeout(() => go(D.i + 1), 10500); else setTimeout(() => toast(`✓ Drill finished: ${D.list.length} narrow road${D.list.length > 1 ? 's' : ''}. [ = repeat the last one`, 'ok', 6000), 10500); }
  function startDrill() {
    D.list = drillList(); if (!D.list.length) return; D.active = true;
    addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test((e.target || {}).tagName || '')) return;
      if (e.key === ']') { e.preventDefault(); go(D.i + 1); } else if (e.key === '[') { e.preventDefault(); go(D.i, true); } });
    const iv = setInterval(() => { if (!SIM.route || S.loading) return; const l = document.querySelector('#load'); if (l && l.style.display !== 'none') return;
      clearInterval(iv); SIM.onTick(drillTick); go(Math.max(0, Math.min(D.list.length - 1, +(Q.get('i') || 0)))); }, 300); }

  const NARROW = window.NARROW = {
    cfg, log, stats, force: null, on: true, drill: D,
    get data() { return DATA; }, get items() { return items; }, get meetW() { return meetW; }, get actors() { return [...live]; },
    at: d => (S && S.r ? inside(S.r, d) : null), recAt: d => { const q = S && S.r ? inside(S.r, d) : null; return q ? recAt(q, d) : null; },
    excuse, _tick: dt => tick(dt), _cap: () => capNow(),
    async init(sim) {
      SIM = sim; S = SIM.state; T = window.TRAFFIC;
      try { DATA = await (await fetch('narrow.json')).json(); } catch (e) { console.warn('narrow.json missing: no narrow roads', e); DATA = null; return; }
      if (SIM.setLaneHook) SIM.setLaneHook(laneHook);
      if (SIM.setAdviceHook) SIM.setAdviceHook(adviceHook);
      if (T) { const prev = T.sideAdj; T.sideAdj = prev ? (r, d, side, dir) => prev(r, d, sideAdj(r, d, side, dir), dir) : sideAdj; }
      const prevCap = SIM.autoCap; SIM.autoCap = () => Math.min(prevCap ? prevCap() : Infinity, capNow());
      SIM.onRoute(() => { builtFor = null; clearActors(); });
      SIM.onTick(tick);
      if (Q.get('narrow') && !Q.get('drill')) startDrill();
    },
  };
})();
