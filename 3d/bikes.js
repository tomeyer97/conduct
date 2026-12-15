// Cossonay 3D Drive — bikes: cyclists ahead in the learner's lane that have to be overtaken, with oncoming traffic that makes it real.
//
// Where: two-way roads with a 50–80 limit (villages, country roads), never on the motorway, its ramps or at roundabouts.
// How often: by the SETTINGS traffic level (light: every 5–7 km · normal: 1.4–2.2 km · heavy: 1.1–1.7 km · rush: 0.7–1.1 km of driving).
// A cyclist rides at 15–25 km/h (slower uphill), 0.6–0.9 m from the right road edge, wobbling a little; one in four is a group of two.
//
// Controls on rails: hold A (or ←) = move the car left, D (or →) = right, 1.5 m/s, from the right road edge to fully in the oncoming lane.
//   Released: the car holds its line while it is next to the cyclist and drifts back to the lane centre once that is safe.
//   Q / E = indicators (signals.js). In free steering (V) the learner simply steers.
// Oncoming cars are real: in their lane with < 3 s to the meeting point they brake hard and flash their lights (fault); if the two cars
//   overlap it is a head-on crash (pause, Enter continues).
// Judging (Swiss rules, strict): 1.5 m to the cyclist (warn < 1.5 m, fault < 1.0 m) · no overtaking before a blind bend / crest, within 50 m
//   of a junction, at a zebra, or when an oncoming car would have to brake · signal LEFT before moving out, RIGHT before moving back in ·
//   no cutting in (< one bike length + 1 s ahead of the cyclist) · waiting behind while it is not safe = good · all of it right = clean overtake.
// Autopilot: follows, signals, waits for a real gap, passes with 1.5 m, signals right, moves back.
//
// API (window.BIKES): init(SIM) · overtaking (bool: the learner is out / next to / just past a cyclist) · log · stats · panelHtml() ·
//   random (false = no automatic encounters, for tests) · spawn(d, {speed, group, edge}) -> [actors] · oncoming(d, {speed}) -> actor ·
//   assess(margin?) -> why overtaking is not safe now (null = safe) · enc (the current encounter, debug) · clear() · _tick(dt)
(() => {
  let SIM, S, T, C, tNow = 0;
  const rad = Math.PI / 180, clamp = (v, a, b) => v < a ? a : v > b ? b : v, rnd = (a, b) => a + Math.random() * (b - a);
  const CAR = { hw: 0.9, front: 2.7, rear: 1.9 };          // learner's car around SIM.d (the driver's eye): same box as traffic.js uses
  const BHW = 0.3, BHL = 0.9, BLEN = 1.8;                  // bicycle half width / half length / length
  const RATE = 1.5, BACK = 1.0;                            // sideways speed with the key held / drifting back (m/s)
  const MIN_OK = 1.5, MIN_FAULT = 1.0;                     // lateral distance to a cyclist: below 1.5 = warning, below 1.0 = fault
  const LV = { light: { gap: [5000, 7000], first: [1500, 3000], onc: 0.3 }, normal: { gap: [1400, 2200], first: [400, 900], onc: 0.6 },
    heavy: { gap: [1100, 1700], first: [300, 700], onc: 0.75 }, rush: { gap: [700, 1100], first: [200, 500], onc: 0.9 } };
  const lv = () => LV[window.SETTINGS ? SETTINGS.get('traffic') : 'normal'] || LV.normal;
  const lim = d => SIM.limitAt(d) || 50;
  const halfRoad = d => (lim(d) <= 30 ? 2.9 : 3.3);       // half width of the carriageway (same estimate as life.js)
  const free = () => !!(window.FREEDRIVE && FREEDRIVE.active);

  // ---------------- route data: where cycling encounters fit, junctions, zebras ----------------
  let R = null;   // { r, ok: Uint8Array per 10 m, junc: [d], zeb: [d] }
  function buildRoute(r) {
    const n = Math.ceil(r._len / 10) + 1, ok = new Uint8Array(n), Z = T && T._amb && T._amb.zones, no = Z ? Z.noOnc : [];
    for (let i = 0; i < n; i++) { const d = i * 10, l = lim(d);
      ok[i] = l >= 50 && l <= 80 && SIM.laneAt(d, r) > 1.3 && d > 110 && d < r._len - 120 && !no.some(z => d >= z[0] - 15 && d <= z[1] + 15) ? 1 : 0; }
    const junc = [], zeb = [];
    for (const s of r.steps || []) if (s.type !== 'depart') junc.push(s.d);
    for (const l of r.labels || []) { if (/^(junction|priority_right|stop|give_way|roundabout)$/.test(l.kind)) junc.push(l.d); if (l.kind === 'crossing') zeb.push(l.d); }
    const halt = []; for (const s of r.steps || []) if (s.stop || s.type === 'end of road') halt.push(s.d); for (const l of r.labels || []) if (l.kind === 'stop' || l.kind === 'give_way') halt.push(l.d);
    R = { r, ok, junc, zeb, n, halt }; }
  // road works (roadworks.js: cones, temporary lights, a temporary limit) are never a place for a cyclist encounter or an overtake
  const inWorks = d => { const W = window.ROADWORKS, zs = W && W.zones; if (!zs || !zs.length) return false; for (const z of zs) if (d > z.a - 170 && d < z.b + 70) return true; return false; };
  const suit = d => !!(R && d >= 0 && R.ok[Math.min(R.n - 1, Math.round(d / 10))]) && !inWorks(d);
  function suitRun(a, b) { for (let d = a; d <= b; d += 10) if (!suit(d)) return false; return true; }
  const zebras = () => { const L = window.LIFE, z = L && L.route && L.route.zebras; return z && z.length ? R.zeb.concat(z) : R.zeb; };
  const scenBusy = (d, m = 160) => { const SC = window.SCENARIOS; try { return !!(SC && SC.enabled && SC.list && SC.list.some(s => s.st === 'active' || (d > s.trig - m && d < s.end + 40))); } catch { return false; } };

  // ---------------- log / feedback / panel ----------------
  const log = [], stats = { fault: 0, warn: 0, ok: 0, met: 0, passed: 0 };
  function note(kind, msg, quiet) { const auto = !!S.auto; log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, auto }); if (log.length > 120) log.shift();
    if (!auto) stats[kind]++;
    if (!quiet && !S.paused) SIM.toast((kind === 'fault' ? '✗ ' : kind === 'warn' ? '⚠ ' : '✓ ') + msg + (auto && kind === 'ok' ? ' (autopilot)' : ''), kind === 'fault' ? 's3' : kind === 'ok' ? 'ok' : '', kind === 'fault' ? 5500 : 3500);
    render(); }
  const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function panelHtml() { const col = { fault: '#ff4d4f', warn: '#ffb020', ok: '#2ecc71' }, ic = { fault: '✗', warn: '⚠', ok: '✓' }, last = log.slice(-4).reverse();
    return `<div class="scDb" style="border-left-color:#f2c21a"><b>Cyclists</b> <span>${stats.met} met · ${stats.passed} overtaken · ✗ ${stats.fault} · ⚠ ${stats.warn} · ✓ ${stats.ok} · <kbd>A</kbd>/<kbd>D</kbd> move left / right</span>` +
      last.map(e => `<br><b style="color:${col[e.kind]}">${ic[e.kind]}</b> <span>${esc(e.msg)}${e.auto ? ' (autopilot)' : ''}</span>`).join('') + '</div>'; }
  function render() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }
  function hookPanel() {   // "Cyclists" block under whatever life.js / signals.js put into the scenarios panel (SCENARIOS.extra)
    const SC = window.SCENARIOS; if (!SC) return; let base = typeof SC.extra === 'function' ? SC.extra : null;
    const both = () => { let h = ''; try { h = base ? base() : ''; } catch (e) {} return h + panelHtml(); };
    try { Object.defineProperty(SC, 'extra', { configurable: true, get: () => both, set: f => { if (f !== both) base = typeof f === 'function' ? f : null; } }); } catch (e) { console.warn('bikes: panel', e); } }

  // ---------------- cyclists ----------------
  const mine = [];   // actors spawned here (tag 'bikes')
  const bikeSide = a => a.P.side + (a.bk ? a.bk.amp * Math.sin(a.s / a.bk.wl * 2 * Math.PI + a.bk.ph) : 0);   // metres right of the centreline, with the wobble
  function wobble(a) {   // bend the actor's path sideways by a few centimetres, so the cyclist weaves a little
    const P = a.P, bk = a.bk; if (!P || !P.x || P.n < 3) return;
    const nx = new Float64Array(P.n), ny = new Float64Array(P.n);
    for (let i = 0; i < P.n; i++) { const p = Math.max(0, i - 1), q = Math.min(P.n - 1, i + 1); let tx = P.x[q] - P.x[p], ty = P.y[q] - P.y[p]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const o = bk.amp * Math.sin(P.cum[i] / bk.wl * 2 * Math.PI + bk.ph); nx[i] = P.x[i] + ty * o; ny[i] = P.y[i] - tx * o; }
    P.x.set(nx); P.y.set(ny); }
  function slopeAt(d, r) { const a = SIM.terrainAt(Math.max(0, d - 4), r), b = SIM.terrainAt(Math.min(r._len, d + 12), r); return a == null || b == null ? 0 : clamp((b - a) / 16, -0.15, 0.15); }
  function spawnBike(d0, o = {}) {
    const r = S.r; let end = d0 + 60; while (end < r._len - 60 && end < d0 + 1500 && suit(end + 40) && !R.halt.some(h => h > end && h < end + 45)) end += 10;   // rides on until the road stops being suitable (roundabout, 30 zone, motorway) or a STOP / give-way line comes up
    if (o.to) end = o.to;
    const side = halfRoad(d0) - (o.edge ?? rnd(0.6, 0.9)), base = o.speed ?? rnd(15, 25) / 3.6;
    const a = T.spawn({ kind: 'bike', path: { route: r, from: d0, to: end, side }, speed: base, v0: base, tag: 'bikes', atEnd: 'remove' });
    a.bk = { base, amp: o.wobble ?? rnd(0.06, 0.14), wl: rnd(18, 32), ph: rnd(0, 6.28), tS: 0 }; wobble(a); mine.push(a); return a; }
  function spawnEncounter(d0, o = {}) { const out = [spawnBike(d0, o)];
    if (o.group ?? Math.random() < 0.25) { const b = spawnBike(d0 - rnd(6, 8), { ...o, speed: out[0].bk.base + 0.2, edge: (o.edge ?? rnd(0.6, 0.9)) }); out.push(b); }
    return out; }
  function spawnOncoming(from, o = {}) { const r = S.r, d = SIM.d, Z = T._amb && T._amb.zones; let to = Math.max(0, d - 190);
    if (Z) for (const z of Z.noOnc) { if (z[0] > d && z[0] - 4 < from) from = z[0] - 4; if (z[1] < d && z[1] + 4 > to) to = z[1] + 4; }
    if (from - d < 120) return null;
    const a = T.spawn({ kind: o.kind || (Math.random() < 0.85 ? 'car' : 'van'), path: { route: r, from, to, side: -1.65 }, speed: o.speed ?? 45, followLimits: o.speed ? 0 : rnd(0.9, 1.0), tag: 'ambient', atEnd: 'remove' });
    a._v = o.speed ?? Math.min(a.cruise, a.P.cap[0], a.P.lim ? a.P.lim[0] * a.limF : 99); return a; }
  function clearAll() { for (const a of mine) if (!a.removed) a.remove(); mine.length = 0; E = null; ap.phase = 'none'; ap.target = null; crash = null; }

  // encounters by distance driven
  let nextIn = 600, lastD = 0, retry = 0;
  function schedule(first) { const g = lv()[first ? 'first' : 'gap']; nextIn = rnd(g[0], g[1]); }
  function spawner(d, v, moved) {
    if (lim(d) < 100) nextIn -= moved;
    for (let k = mine.length - 1; k >= 0; k--) { const a = mine[k]; if (a.removed) { mine.splice(k, 1); continue; }
      const g = a.d - d; if (g < -150 || g > 450) { a.remove(); mine.splice(k, 1); continue; }
      }
    if (!BIKES.random || nextIn > 0 || mine.length || v < 4) return;
    retry -= moved; if (retry > 0) return; retry = 40;
    const d0 = d + rnd(160, 230), amb = T._amb;
    if (!suitRun(d - 20, d0 + 220) || scenBusy(d, 200) || scenBusy(d0 + 150, 200)) return;
    if (T.actors.some(a => !a.removed && a.solid && !a.static && a.P.route === S.r && a.P.dir > 0 && a.d > d + 3 && a.d < d0 + 120)) return;   // a car ahead in the lane: not now
    spawnEncounter(d0); schedule(false); if (amb) amb.tLead = Math.max(amb.tLead, 25); }

  // ---------------- is overtaking safe here? ----------------
  function autoSpeed(d) {   // what the autopilot will drive (same rule as core's keepTarget)
    const a = SIM.advice, l = lim(d); let v = l / 3.6;
    if (a) { const nums = String(a.keep).match(/\d+/g); if (nums) { const m = Math.min(...nums.map(Number)); v = (m === 0 ? 0 : Math.max(10, Math.min(m + 3, l))) / 3.6; } }
    const W = window.WEATHER; if (W && W.autoK < 1) v = Math.max(Math.min(v, 10 / 3.6), v * W.autoK); return v; }
  const oncomingList = () => T.actors.filter(a => !a.removed && !a.blocked && a.solid && a.kind !== 'ped' && a.P.route === S.r && a.P.dir < 0 && a.P.side < 0.5 && a.P.side > -4);
  const xy = (d, r) => { const p = SIM.pointAt(clamp(d, 0, r._len), r); return [p[0] * 111320 * Math.cos(p[1] * rad), p[1] * 110540]; };
  // -> null (safe) or { why: 'slow' | 'zone' | 'junction' | 'zebra' | 'bend' | 'crest' | 'oncoming', t (s the manoeuvre takes), dist (m) }
  function assessE(e, margin = 2.5, auto = false) {
    const r = S.r, d = SIM.d, v = SIM.v, vb = e.vb, l = lim(d);
    let vmax = l / 3.6; if (auto) vmax = Math.min(vmax, autoSpeed(d)); for (let x = 0; x <= 80; x += 10) vmax = Math.min(vmax, SIM.bendSpeedAt(d + x));
    if (!auto) vmax = Math.max(vmax, v);
    const res = { why: null, t: 0, dist: 0 };
    if (vmax < vb + 2.5) { res.why = 'slow'; return res; }
    const need = e.frontB + BLEN + vb * 1.0 + 1 - (d - CAR.rear);      // metres to gain on the cyclist(s) until it is safe to move back in
    let t = 0, rel = 0, dist = 0, vl = v; const tOut = e.out ? 0 : 1.0;    // still held behind the cyclist while moving out
    while (rel < need && t < 30) { if (t >= tOut) vl = Math.min(vmax, vl + 0.2); else vl = Math.min(vl, vb + 0.5); rel += (vl - vb) * 0.1; dist += vl * 0.1; t += 0.1; }
    if (t >= 30) { res.why = 'slow'; return res; }
    t += 1.2; dist += vl * 1.2; res.t = t; res.dist = dist; const end = d + dist;
    for (let x = d; x <= end + 20; x += 10) if (!suit(x)) { res.why = 'zone'; return res; }
    if (R.junc.some(j => j > d - 5 && j < end + 50)) { res.why = 'junction'; return res; }
    if (zebras().some(z => z > d - 5 && z < end + 15)) { res.why = 'zebra'; return res; }
    // two or more lanes in our own direction for the whole manoeuvre (road-facts.json): passing uses our second lane, nobody comes towards us in it
    if (SIM.lanesAt) { let own = true; for (let x = d; x <= end && own; x += 20) own = Math.max(SIM.lanesAt(x, r), window.LANES && LANES.mineAt ? LANES.mineAt(x, r) : 0) >= 2;   /* lanes.js: surveyed lanes in my direction (a three-lane road has two only one way) */ if (own) return null; }
    // sight: far enough to see an oncoming car that would arrive during the manoeuvre
    const sight = Math.min(350, dist + lim(end) / 3.6 * t + 30), a = xy(d, r), b = xy(d + sight, r), cx = b[0] - a[0], cy = b[1] - a[1], cl = Math.hypot(cx, cy) || 1, W = l <= 50 ? 7 : 14;
    for (let x = 10; x < sight; x += 10) { const p = xy(d + x, r); if (Math.abs((p[0] - a[0]) * cy - (p[1] - a[1]) * cx) / cl > W) { res.why = 'bend'; return res; } }   // the line of sight leaves the road corridor: hedges, houses, crops
    const h0 = SIM.terrainAt(d, r), h1 = SIM.terrainAt(Math.min(r._len, d + sight), r);
    if (h0 != null && h1 != null) for (let x = 10; x < sight - 5; x += 10) { const h = SIM.terrainAt(d + x, r); if (h != null && h > h0 + 1.15 + (h1 + 1.0 - h0 - 1.15) * x / sight + 0.25) { res.why = 'crest'; return res; } }
    for (const o of oncomingList()) { const g = o.d - o.hl - (d + CAR.front); if (g < -8) continue; const vo = o._bkBrake ? o._v : Math.max(o._v, 8);
      if (g / (dist / t + vo) < t + margin) { res.why = 'oncoming'; res.car = o; return res; } }
    return res; }
  const WHY = { zone: 'Overtaking before a roundabout / junction area: wait until you are through', junction: 'Overtaking within 50 m of a junction: never overtake there',
    zebra: 'Overtaking at a pedestrian crossing is forbidden', bend: 'Overtaking before a blind bend: you cannot see far enough ahead',
    crest: 'Overtaking before a crest: you cannot see what is coming', oncoming: 'Overtaking with an oncoming car too close: it has to brake for you' };
  const WAIT = { zone: 'junction ahead', junction: 'junction ahead', zebra: 'pedestrian crossing', bend: 'blind bend', crest: 'crest', oncoming: 'oncoming traffic' };

  // ---------------- the encounter with the cyclist(s) ahead ----------------
  let E = null, hints = 0, leftT = 0, leftCool = 0;
  function findEncounter(d) {
    let near = null; for (const a of T.actors) { if (a.removed || a.kind !== 'bike' || a.P.route !== S.r || a.P.dir <= 0 || a.d == null) continue; const g = a.d - d; if (g > 2 && g < 70 && (!near || a.d < near.d)) near = a; }
    if (!near) return null; const bikes = [near];
    for (let k = 0; k < 3; k++) for (const a of T.actors) if (!a.removed && a.kind === 'bike' && a.P.route === S.r && a.P.dir > 0 && !bikes.includes(a) && bikes.some(b => Math.abs(b.d - a.d) < 16)) bikes.push(a);
    if (!near.bkMet) { near.bkMet = true; stats.met++; render(); }
    return { bikes, st: 'behind', out: false, followT: 0, unsafeT: 0, safeT: 0, why: null, whyT: 0, sigL: null, minClr: Infinity, faults: 0, warns: 0, committed: false, passed: false, inDone: false,
      goodDone: false, hintDone: false, closeF: false, oncF: false, gapMade: false, seeded: false, frontB: 0, rearB: 0, vb: 5, clr: 0, auto: false, passD: 0 }; }
  function eFault(e, msg) { e.faults++; note('fault', msg); }
  function eWarn(e, msg) { e.warns++; note('warn', msg); }
  function encounter(dt, d, v, side) {
    if (E) { E.bikes = E.bikes.filter(a => !a.removed); if (!E.bikes.length || E.bikes[0].d - d > 110 || (!E.passed && d - E.bikes[E.bikes.length - 1].d > 30 && E.st === 'behind')) E = null; }
    if (!E) { E = findEncounter(d); if (!E) return; }
    const e = E; e.bikes.sort((a, b) => a.d - b.d);
    const first = e.bikes[e.bikes.length - 1], last = e.bikes[0]; e.rearB = last.d - BHL; e.frontB = first.d + BHL; e.vb = first._v; e.vRear = last._v;
    const front = d + CAR.front, rear = d - CAR.rear;
    // lateral air between the car and the nearest cyclist of the group (car on the left of them, as it should be)
    let clr = Infinity, bs = Infinity; for (const a of e.bikes) { const s = bikeSide(a); bs = Math.min(bs, s); clr = Math.min(clr, (s - BHW) - (side + CAR.hw)); }
    e.clr = clr; const wasOut = e.out; e.out = clr >= 0.5;
    e.st = front < e.rearB ? 'behind' : rear > e.frontB ? 'ahead' : 'beside';
    const gap = e.rearB - front;   // bumper to the rear wheel
    e.whyT -= dt; if (e.whyT <= 0 && e.st === 'behind') { e.whyT = 0.3; e.res = assessE(e, S.auto ? 2.5 : 1.0, !!S.auto); e.why = e.res.why; }
    // --- an oncoming car now and then, so the timing decision is real ---
    if (!e.seeded && e.st === 'behind' && gap < 75 && BIKES.random) { e.seeded = true;
      if (Math.random() < lv().onc && !oncomingList().some(o => o.d > d + 120 && o.d < d + 620)) try { spawnOncoming(d + rnd(300, 500)); } catch (x) { console.warn('bikes: oncoming', x); } }
    if (e.st === 'behind') {
      // signal left before moving out
      if (e.out && !wasOut && gap < 45) { if (S.signal === 'left') e.sigL = true; else if (e.sigL !== false) { e.sigL = false; eFault(e, 'Moved out to overtake the cyclist without signalling left'); } }
      // following: patience is good; a clear road for a long time = a hint
      if (!e.out && gap < 28 && v < e.vb + 2.5) { e.followT += dt; if (e.why && e.why !== 'slow') e.unsafeT += dt; else e.safeT += dt;
        if (!e.goodDone && e.followT >= 5 && e.unsafeT >= 3 && gap >= 4.5 && !S.auto) { e.goodDone = true; note('ok', `Good: you waited behind the cyclist (${WAIT[e.why] || 'no safe gap'})`); }
        if (!e.hintDone && e.safeT >= 9 && !S.auto) { e.hintDone = true; SIM.toast(free() ? 'The road is clear: signal left (Q), pass the cyclist with 1.5 m, signal right (E), move back in' : 'The road is clear: signal left (Q), hold A to move out, pass with 1.5 m, signal right (E), move back in', '', 5000); }
        // stuck behind in dense traffic: after a while there is a real gap in the oncoming stream
        if (!e.gapMade && e.followT > 12 && e.why === 'oncoming' && T._amb) { e.gapMade = true; T._amb.tOnc = Math.max(T._amb.tOnc, 16); }
        if (hints < 2 && e.followT > 0.5 && !e.hinted && !S.auto) { e.hinted = true; hints++; SIM.toast(free() ? 'Cyclist ahead: stay behind until the road ahead is clear, then pass with 1.5 m' : 'Cyclist ahead: stay behind until the road is clear · A / D move the car left / right', '', 4500); } }
      // commit: starting to pass. Was it the place and the moment for it?
      if (!e.committed && gap < 3 && clr > -0.2) { e.committed = true; e.auto = !!S.auto; e.passD = d; const res = assessE(e, 1.0, !!S.auto);
        if (res.why && WHY[res.why] && !(res.why === 'oncoming' && e.oncF)) { if (res.why === 'oncoming') e.oncF = true; eFault(e, WHY[res.why]); } }
    }
    if (e.st === 'beside') { if (!e.committed) { e.committed = true; e.auto = !!S.auto; e.passD = d; }
      for (const a of e.bikes) if (front > a.d - BHL && rear < a.d + BHL) { const s = bikeSide(a), c = Math.max((s - BHW) - (side + CAR.hw), (side - CAR.hw) - (s + BHW)); if (c < e.minClr) e.minClr = c;
        if (c < MIN_FAULT && !e.closeF && v > e.vb + 0.3) { e.closeF = true; eFault(e, `Too close to the cyclist: ${Math.max(0, c).toFixed(1)} m beside it. Keep 1.5 m`); } } }
    if (e.st === 'ahead') {
      if (!e.passed) { e.passed = true; stats.passed++; if (!e.closeF && e.minClr < MIN_OK) eWarn(e, `Close pass: ${e.minClr.toFixed(1)} m to the cyclist. The rule is 1.5 m`); }
      const ahead = rear - e.frontB;
      if (!e.inDone && clr < 0.5) { e.inDone = true;
        if (ahead < BLEN + e.vb * 1.0) eFault(e, `Cut in too early in front of the cyclist (${ahead.toFixed(0)} m): leave a bike length + 1 second`);
        else if (S.signal !== 'right') eWarn(e, 'Moved back in without signalling right'); }
      if (!e.inDone && ahead > 45 && !e.lateF) { e.lateF = true; eWarn(e, 'Move back to the right after overtaking'); }
      const home = free() ? side > SIM.laneAt(d) - 0.5 : Math.abs(S.lateral) < 0.25;
      if ((e.inDone && home) || ahead > 70) {
        if (!e.faults && !e.warns && e.sigL !== false) note('ok', 'Clean overtake: signal, gap, 1.5 m, back in safely');
        if (S.signal === 'right' && window.SIGNALS && e.inDone) SIGNALS.set(null);
        for (const a of e.bikes) a.bkDone = true; E = null; }
    }
  }

  // ---------------- oncoming traffic is real ----------------
  let crash = null, flashBB = null; const flashes = new Map();
  function flashCanvas() { const c = document.createElement('canvas'); c.width = c.height = 48; const g = c.getContext('2d'), gr = g.createRadialGradient(24, 24, 1, 24, 24, 24);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,250,225,.95)'); gr.addColorStop(1, 'rgba(255,245,200,0)'); g.fillStyle = gr; g.fillRect(0, 0, 48, 48); return c; }
  function flash(a, secs) { if (!flashBB) return; let f = flashes.get(a); if (!f) { f = { t: 0, left: 0, bb: [0, 1].map(() => flashBB.add({ image: flashImg, width: 34, height: 34, show: false, scaleByDistance: new C.NearFarScalar(6, 2.6, 300, 0.7), eyeOffset: new C.Cartesian3(0, 0, -0.5) })) }; flashes.set(a, f); } f.left = Math.max(f.left, secs); }
  let flashImg = null;
  function flashTick(dt) { for (const [a, f] of flashes) { f.left -= dt; f.t += dt;
      if (f.left <= 0 || a.removed || a.h == null) { for (const b of f.bb) flashBB.remove(b); flashes.delete(a); continue; }
      const on = (f.t % 0.5) < 0.28, q = a.lonlat, k = 111320 * Math.cos(q[1] * rad);
      for (let j = 0; j < 2; j++) { const b = f.bb[j]; b.show = on; if (!on) continue; const sx = (j ? -1 : 1) * 0.62, fx = a.hx * (a.hl + 0.05) + a.hy * sx, fy = a.hy * (a.hl + 0.05) - a.hx * sx;
        b.position = C.Cartesian3.fromDegrees(q[0] + fx / k, q[1] + fy / 110540, a.h + 0.68); } } }
  function oncoming(dt, d, v, side) {
    const front = d + CAR.front, rear = d - CAR.rear, left = side - CAR.hw, auto = !!S.auto; let out = false;
    if (window.CALMING && CALMING.excuse(d)) return false;   /* calming: swerving round a village-entry narrowing; calming.js judges the oncoming car there */
    for (const a of oncomingList()) {
      const g = a.d - a.hl - front, conflict = left < a.P.side + a.hw - 0.05;   // the learner's car reaches into this car's path
      if (g < -(2 * a.hl + CAR.front + CAR.rear) - 1) { if (a._bkBrake) { a._bkBrake = false; a.setSpeed(a._bkCruise); } continue; }
      if (!conflict) { if (a._bkBrake && (side > 0.6 || g < 0)) { a._bkBrake = false; a.setSpeed(a._bkCruise); } continue; }
      out = true;
      if (g > 0) { const ttc = g / Math.max(0.5, v + a._v);
        if (ttc < 5 && g < 160) flash(a, 0.6);                                   // "what are you doing in my lane?"
        if ((ttc < 3 || g < 10) && !a._bkBrake) { a._bkBrake = true; a._bkCruise = a.cruise; a.setSpeed(0); flash(a, 2.5);
          if (!a._bkFault && !(E && E.oncF)) { a._bkFault = true; if (E) { E.oncF = true; E.faults++; }
            note('fault', E && (E.committed || E.out) ? 'Dangerous overtake: the oncoming car had to brake for you' : 'You are in the oncoming lane: the oncoming car had to brake for you'); } }
      } else if (!crash && !a._bkHit && v + a._v > 1.5) {                        // nose to nose
        a._bkHit = true; if (E) E.faults++; const kmh = Math.round((v + a._v) * 3.6), who = a.kind === 'bike' ? 'cyclist' : a.kind === 'car' ? 'car' : 'vehicle';
        note('fault', `Collision with an oncoming ${who}`, true);
        if (!free()) { crash = { a }; S.lateral = Math.min(S.lateral, 0); SIM.pause(`💥 Collision with an oncoming ${who} (closing speed ${kmh} km/h). Overtake only when the oncoming lane is clear for the whole manoeuvre; if in doubt, stay behind the cyclist.  —  press Enter to continue`, 's3'); }
        return true; }
    }
    return out; }

  // ---------------- lateral position on rails ----------------
  let prevLat = 0;
  function sameDir() { return T.actors.filter(a => !a.removed && !a.blocked && a.solid && a.kind !== 'ped' && a.P.route === S.r && a.P.dir > 0 && a.d != null && Math.abs(a.d - SIM.d) < 40); }
  function lateral(dt, d, v) {
    const lane = SIM.laneAt(d), two = lane > 1.3 && lim(d) < 100, k = S.keys, front = d + CAR.front, rear = d - CAR.rear;
    let lo = two ? -1.65 - lane : 0, hi = two ? halfRoad(d) - CAR.hw - lane : 0, tgt = null, rate = RATE;
    const others = sameDir();
    // never into something that is next to the car: at least 0.3 m of air to a cyclist / vehicle on the right
    let wall = Infinity; for (const a of others) if (a.d + a.hl + 0.5 > rear && a.d - a.hl - 0.5 < front && a.P.side > lane + S.lateral) wall = Math.min(wall, (a.kind === 'bike' ? bikeSide(a) : a.P.side) - a.hw - 0.3 - CAR.hw - lane);
    if (ap.target != null && S.auto) { tgt = ap.target; rate = ap.rate; }
    else if (!S.auto && (k.left || k.right) && two) tgt = k.left && !k.right ? lo : k.right && !k.left ? hi : S.lateral;
    else {   // released: back to the lane centre when nothing is in the way there
      let blocked = false; if (S.lateral < -0.05) for (const a of others) { const as = a.kind === 'bike' ? bikeSide(a) : a.P.side; if (Math.abs(as - lane) > a.hw + CAR.hw + 0.5) continue;
        if (a.d - a.hl - 2 < front && a.d + a.hl + BLEN + a._v * 1.0 + 0.6 > rear) { blocked = true; break; } }
      tgt = blocked ? S.lateral : 0; rate = two ? BACK : RATE; }
    tgt = clamp(tgt, lo, hi);
    let x = S.lateral + clamp(tgt - S.lateral, -rate * dt, rate * dt);
    if (x > wall) x = Math.max(wall, Math.min(x, S.lateral));       // may not move further right than the wall (and is not thrown left by it either)
    S.lateral = x; }
  function yaw(dt, v) { const vl = dt > 0 ? (S.lateral - prevLat) / dt : 0; prevLat = S.lateral; const t = free() ? 0 : clamp(Math.atan2(vl, Math.max(v, 4)) / rad, -6, 6); S.latYaw += (t - S.latYaw) * Math.min(1, dt * 5); if (Math.abs(S.latYaw) < 0.01) S.latYaw = 0; }

  // ---------------- autopilot: how it is done properly ----------------
  const ap = { phase: 'none', t: 0, target: null, rate: RATE };
  const sig = s => { if (window.SIGNALS && SIGNALS.set && S.signal !== s) SIGNALS.set(s); };
  function autopilot(dt, d, v, side) {
    const e = E, lane = SIM.laneAt(d);
    if (!S.auto || !e) { if (ap.phase !== 'none') { if (S.auto && ap.phase !== 'follow') sig(null); ap.phase = 'none'; ap.target = null; } return; }
    const SC = window.SCENARIOS; ap.t += dt;
    // close in on the cyclist gently (1.5 m/s²) and sit 3.5 m + 0.8 s behind it (about 8 m): the traffic guard (2.2 m + 0.7 s, hard braking, "too close") is never needed
    if (e.st === 'behind' && !e.out) { const g = e.rearB - (d + CAR.front), vr = Math.min(e.vb, e.vRear ?? e.vb), want = 3.5 + 0.8 * vr, allow = g >= want ? vr + Math.sqrt(3 * (g - want)) : Math.max(0, vr - 0.6 * (want - g)) /* closer than that (the cyclist slowed on a climb): fall back a little */; if (SIM.v > allow) SIM.v = Math.max(allow, SIM.v - 8 * dt); }
    const go = p => { ap.phase = p; ap.t = 0; };
    switch (ap.phase) {
      case 'none': if (e.st === 'behind' && e.rearB - (d + CAR.front) < 30) go('follow'); break;
      case 'follow': ap.target = null; if (SC && SC.hold && v < 3.3) SC.hold();
        if (e.st !== 'behind') { go('none'); break; }
        if (e.followT > 2 && e.why == null && e.safeT > 0.6 && ap.t > 1) { sig('left'); go('signal'); } break;
      case 'signal': if (SC && SC.hold && v < 3.3) SC.hold();
        if (ap.t > 1.3) { const res = assessE(e, 2.5, true); if (!res.why) go('out'); else { sig(null); e.safeT = 0; go('follow'); } } break;
      case 'out': { let bs = Infinity; for (const a of e.bikes) bs = Math.min(bs, a.P.side - (a.bk ? a.bk.amp : 0));
        ap.target = Math.min(0, bs - BHW - (MIN_OK + (free() ? 0.5 : 0.2)) - CAR.hw - lane); ap.rate = RATE;   // (free steering follows the line less exactly: more margin)
        if (e.st === 'behind' && e.rearB - (d + CAR.front) > 2.5) { const res = assessE(e, 1.5, true); if (res.why && res.why !== 'slow') { sig(null); ap.target = 0; e.safeT = 0; go('abort'); break; } }   // something changed while moving out: tuck back in behind
        if (e.st === 'ahead' && (d - CAR.rear) - e.frontB > BLEN + e.vb * 1.0 + 1.5) { sig('right'); go('back'); } break; }
      case 'abort': ap.target = 0; if (Math.abs(S.lateral) < 0.05) { ap.target = null; go('follow'); } break;
      case 'back': if (ap.t > 0.6) { ap.target = 0; ap.rate = 1.2; } if (ap.t > 0.6 && Math.abs(S.lateral) < 0.05) { ap.target = null; sig(null); go('none'); } break;
    }
    if (ap.phase === 'back' && E !== e) { ap.target = 0; }
  }
  function apIdle() { if (ap.phase === 'back' || ap.phase === 'out' || ap.phase === 'abort') { ap.target = 0; ap.rate = 1.2; if (Math.abs(S.lateral) < 0.05) { ap.target = null; ap.phase = 'none'; if (S.auto && (S.signal === 'right' || S.signal === 'left') && !(window.SIGNALS && SIGNALS.wantAt && SIGNALS.wantAt(S.r, SIM.d))) sig(null); } } else { ap.target = null; ap.phase = 'none'; } }

  // ---------------- tick ----------------
  function tick(dt) {
    const r = S.r; if (!r || !R || R.r !== r || S.loading) return; if (S.mode !== 'drive') return;
    flashTick(S.paused ? 0 : dt); if (S.paused || dt <= 0) return; tNow += dt;
    const d = SIM.d, v = SIM.v, F = window.FREEDRIVE, fr = free();
    if (Math.abs(d - lastD) > 60) { clearAll(); S.lateral = 0; retry = 0; if (nextIn < 150) nextIn = 150; lastD = d; }   // jumped (N / B / J / Home): not driven distance
    const moved = Math.max(0, d - lastD); lastD = d;
    const side = fr ? F.offset : SIM.laneAt(d) + S.lateral;
    // cyclists pedal slower uphill, faster downhill
    for (const a of mine) if (!a.removed && a.bk) { a.bk.tS -= dt; if (a.bk.tS <= 0) { a.bk.tS = 0.5; const sl = slopeAt(a.d, r), sp = clamp(a.bk.base * (1 - 7 * sl), 10 / 3.6, 30 / 3.6); if (!a.bk.fixed) a.setSpeed(clamp(sp, a.cruise - 0.2, a.cruise + 0.3)); /* gradually: a cyclist does not brake for a hill */ } }
    spawner(d, v, moved);
    encounter(dt, d, v, side);
    const inOnc = oncoming(dt, d, v, side);
    if (S.paused) return;
    if (S.auto && E) autopilot(dt, d, v, side); else if (S.auto) apIdle(); else { ap.phase = 'none'; ap.target = null; }
    if (fr) { if (!S.auto) S.lateral = 0; else if (ap.target != null) S.lateral += clamp(ap.target - S.lateral, -ap.rate * dt, ap.rate * dt); else S.lateral += clamp(-S.lateral, -dt, dt); S.latYaw = 0; prevLat = S.lateral; }
    else { lateral(dt, d, v); yaw(dt, v); }
    // while the learner is out on the left no new oncoming car pops up at the horizon (the ones already there are the test)
    const outNow = side < SIM.laneAt(d) - 0.6;
    if (outNow && T._amb) T._amb.tOnc = Math.max(T._amb.tOnc, 4);
    if (E && T._amb) T._amb.tLead = Math.max(T._amb.tLead, 8);       // no extra car between the learner and the cyclist
    // on the left for no reason (rails): keep right
    leftCool -= dt;
    if (!fr && !S.auto && side < 0.4 && v > 3 && !E && !(window.CALMING && CALMING.excuse(d)) /* calming: */ && !(window.NARROW && NARROW.excuse(d)) /* narrow: centre-right on a narrow road is right */ && !sameDir().some(a => a.d > d - 8 && a.d < d + 40 && Math.abs(a.P.side - 1.6) < 1.6)) { leftT += dt; if (leftT > 3 && leftCool <= 0) { leftCool = 8; note('warn', 'Keep right: you are in the oncoming lane'); } } else leftT = 0;
    BIKES._inOnc = inOnc;
  }

  const BIKES = window.BIKES = {
    random: true, log, stats, panelHtml,
    get overtaking() { if (!E || !SIM) return false; return E.st === 'beside' || (E.st === 'behind' && E.out) || (E.st === 'ahead' && !E.inDone) || (ap.phase !== 'none' && ap.phase !== 'follow'); },
    get enc() { return E; }, get ap() { return ap; }, get bikes() { return mine; }, get crash() { return crash; },
    spawn: (d, o) => spawnEncounter(d, o || {}), oncoming: (d, o) => spawnOncoming(d, o || {}),
    assess: (margin, auto) => (E ? assessE(E, margin, auto) : null), suitable: d => suit(d),
    clear: () => clearAll(), _tick: dt => tick(dt),
    _probe(d, auto = true) { const d0 = S.d, v0 = S.v; S.d = d; S.v = 5.5; let res; try { res = assessE({ frontB: d + CAR.front + 6 + BLEN, rearB: d + CAR.front + 6, vb: 5.5, out: false }, 2.5, auto); } finally { S.d = d0; S.v = v0; } return res; },   // (tests) would overtaking be safe at d, following 6 m behind a 20 km/h cyclist?
    _schedule: m => { nextIn = m; retry = 0; },
    init(sim) {
      SIM = sim; S = SIM.state; T = window.TRAFFIC; C = SIM.Cesium; if (!T) { console.warn('bikes: no TRAFFIC'); return; }
      try { flashImg = flashCanvas(); flashBB = SIM.viewer.scene.primitives.add(new C.BillboardCollection()); } catch (e) { console.warn('bikes: headlight flash off', e); }
      SIM.onRoute(r => { clearAll(); S.lateral = 0; lastD = SIM.d; buildRoute(r); schedule(true); retry = 0; });
      SIM.onTick(tick);
      if (window.SETTINGS) SETTINGS.on('traffic', () => { const g = lv().gap; nextIn = Math.min(nextIn, rnd(g[0], g[1]) * 0.5); });
      addEventListener('keydown', e => { if ((e.key || '').toLowerCase() === 'enter' && crash) { const c = crash; crash = null; try { c.a.remove(); } catch (x) {} S.lateral = 0; if (E) E = null; SIM.resume(); render(); } });
      hookPanel();
      const help = document.getElementById('help'); if (help) help.insertAdjacentHTML('beforeend', '<br><kbd>A</kbd>/<kbd>D</kbd> move left / right in the lane (overtake cyclists: signal <kbd>Q</kbd>, pass with 1.5 m, signal <kbd>E</kbd>)');
    },
  };
})();
