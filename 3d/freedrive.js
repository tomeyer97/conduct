// Cossonay 3D Drive — free steering (prototype): a second driving mode where the learner steers the car.
//
// Key V toggles "On rails" <-> "Free steering". In free mode this module is the SIM pose provider (SIM.setPoseProvider):
// a kinematic bicycle model moves the car, core places the camera from the returned driver's-eye pose and keeps
// SIM.d = the car's projection onto the route, so signs / traffic / scenarios keep working on route metres.
//
// Controls in free mode
//   A / D (or Left / Right)   steer (progressive: the wheel turns while the key is held, self-centres when released)
//   W / S (or Up / Down)      gas / brake.  Stopped + press S again = reverse (max 8 km/h); W = forward again
//   Shift + mouse / wheel     optional fine steering (mouse look stays on the plain mouse, Q / E / R glances unchanged)
//   Gamepad                   left stick X = steer, right trigger = gas, left trigger = brake / reverse
//   Space                     autopilot: pure-pursuit lane following at the coach speeds (shows the good lane position)
//   Backspace or Z            reset: back into the lane at the nearest point of the route
//   V                         back to rails (at the projected route position)
//
// API (window.FREEDRIVE): active, steer (-1..1, + = right), wheelAngle (deg, steering-wheel rotation), gear ('D'|'R'),
//   offset (m, car centre right of the route centreline), offRoute (m off the line when > 12, else 0), state (copy),
//   toggle(on?), reset(), _input ({steer, throttle, brake} or null: test / external input override).
(() => {
  let SIM, S;
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const angd = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const $ = s => document.querySelector(s);
  // car: wheelbase 2.6 m, max steer 35°, at most ~4.5 m/s² lateral at full lock (the usable lock shrinks with v²), understeer K
  const P = { L: 2.6, lr: 1.3, maxSteer: 35, latMax: 4.5, K: 0.001, eyeLeft: 0.3, eyeFwd: 0.1, vMax: 38, vRev: 8 / 3.6, halfL: 2.2, halfW: 0.9, ratio: 14,
    brake: 6.5 };   // weather: strongest braking m/s² (weather.js lowers brake and latMax on a wet road)
  const car = { lon: 0, lat: 0, h: 0, v: 0, steer: 0, delta: 0, gear: 'D', yaw: 0, pitch: -3.2, roll: 0, accel: 0, d: 0, off: 0, side: 0 };
  let active = false, expD = 0, outV = 0, lastR = null, guard0 = true;
  const K = { l: false, r: false };            // steering keys
  let mSteer = 0;                              // analogue steering from Shift+mouse / wheel (held, slowly self-centres)
  let prevBrk = false, leftT = 0, warnCool = 0, crashT = 0, crashA = null, gpSeen = false;
  let autoHold = 0, stopDone = -1e9, goUntil = -1e9, detT = 0 /* parking: steering detent timer */;
  const F = window.FREEDRIVE = { _input: null };

  // ---------------- geometry helpers ----------------
  const mLon = lat => 111320 * Math.cos(lat * rad), MLAT = 110540;
  function move(lon, lat, east, north) { return [lon + east / mLon(lat), lat + north / MLAT]; }
  function eyeOf() { const h = car.h * rad, f = P.eyeFwd, l = -P.eyeLeft;   // eye = centre + f forward + eyeLeft to the left
    return move(car.lon, car.lat, Math.sin(h) * f + Math.cos(h) * l, Math.cos(h) * f - Math.sin(h) * l); }
  function setFromEye(lon, lat, hdg) { const h = hdg * rad, f = -P.eyeFwd, l = P.eyeLeft; car.h = (hdg % 360 + 360) % 360;
    [car.lon, car.lat] = move(lon, lat, Math.sin(h) * f + Math.cos(h) * l, Math.cos(h) * f - Math.sin(h) * l); }
  function lanePoint(d, extra = 0) { const r = S.r; d = clamp(d, 0, r._len); const p = SIM.pointAt(d), e = (SIM.camHeadingAt(d) + 90) * rad, o = SIM.laneAt(d) + extra;
    return move(p[0], p[1], Math.sin(e) * o, Math.cos(e) * o); }
  // projection onto the route near the previous d. Narrow window + heading check, so a route that passes the same spot twice
  // (roundabouts, out-and-back) or cuts a corner does not make d jump; a wide search only when the car is lost.
  function scan(q, a, b, step, hdg, best, bd) { const r = S.r;
    for (let x = Math.max(0, a); x <= Math.min(r._len, b); x += step) { let dd = SIM.dist(SIM.pointAt(x), q);
      if (hdg != null && Math.abs(angd(SIM.headingAt(x), hdg)) > 100) dd += 25; if (dd < bd) { bd = dd; best = x; } }
    return [best, bd]; }
  function project(lon, lat, d0, hdg) { const q = [lon, lat];
    let [b, c] = scan(q, d0 - 15, d0 + 40, 2, hdg, d0, Infinity); [b, c] = scan(q, b - 2, b + 2, 0.25, hdg, b, c);
    if (c > 20) { let [b2, c2] = scan(q, d0 - 60, d0 + 140, 4, hdg, b, c); [b2, c2] = scan(q, b2 - 4, b2 + 4, 0.5, hdg, b2, c2); if (c2 < c - 5) b = b2; }
    const p = SIM.pointAt(b), off = SIM.dist(p, q), hr = SIM.headingAt(b) * rad;
    const ex = (lon - p[0]) * mLon(lat), ny = (lat - p[1]) * MLAT, side = ex * Math.cos(hr) - ny * Math.sin(hr);   // + = right of the centreline
    return [b, off, side >= 0 ? off : -off]; }

  // ---------------- enter / leave / reset ----------------
  function snapToRails(d, v) { const r = S.r; d = clamp(d, 0, r._len); const e = lanePoint(d);
    setFromEye(e[0], e[1], SIM.camHeadingAt(d)); car.v = v; car.steer = 0; car.delta = 0; car.yaw = 0; car.gear = 'D'; car.d = d; car.off = 0; car.side = SIM.laneAt(d) + P.eyeLeft;
    mSteer = 0; leftT = 0; expD = d; outV = Math.abs(v); S.d = d; S.v = outV; S.offRoute = false; }
  function enter() {
    if (active || !S.r || S.mode !== 'drive') { if (S.mode !== 'drive') SIM.toast('Free steering works in drive mode (press F first)', '', 1800); return; }
    const cp = SIM.cameraPose && SIM.cameraPose();
    snapToRails(S.d, S.v);
    if (cp && isFinite(cp.lon) && SIM.dist([cp.lon, cp.lat], eyeOf()) < 6) setFromEye(cp.lon, cp.lat, cp.carHeading);   // exactly where the rails camera is now
    active = true; lastR = S.r; S.auto = false; K.l = K.r = false; autoHold = 0; stopDone = -1e9; goUntil = -1e9; crashA = null;
    if (window.TRAFFIC) guard0 = window.TRAFFIC.guard;
    const b = $('#bend'); if (b) b.style.display = 'none';
    SIM.setPoseProvider(pose); expD = S.d;
    document.body.classList.add('free'); SIM.toast('A / D steer · W gas · S brake · Backspace = back to the lane', '', 3500); render();
  }
  function leave() {
    if (!active) return; active = false; SIM.setPoseProvider(null); S.v = Math.abs(car.v); car.steer = 0; car.delta = 0;
    if (window.TRAFFIC) { window.TRAFFIC.guard = guard0; window.TRAFFIC.coachOnly = false; }
    document.body.classList.remove('free'); SIM.toast('On rails: the car follows the route · V = free steering', '', 2200); render();
  }
  function reset() { if (!active) return; snapToRails(S.d, 0); S.auto = false; SIM.toast('Back in the lane', '', 1200);
    // the lane may be occupied: being put back ON a passing car counted as a crash. Passing traffic within 16 m of the spot is taken away.
    try { const T = window.TRAFFIC, p = SIM.pointAt(S.d); if (T && T.near) for (const a of T.near(p[0], p[1], 16)) if (a.tag === 'ambient' && !a.static && a.kind !== 'ped') a.remove(); } catch (e) { console.error(e); } }

  // ---------------- input ----------------
  function gamepad() { let gp = null; try { for (const g of navigator.getGamepads ? navigator.getGamepads() : []) if (g && g.connected && g.axes.length >= 2) { gp = g; break; } } catch {}
    if (!gp) return null; const dz = x => Math.abs(x) < 0.1 ? 0 : (x - Math.sign(x) * 0.1) / 0.9, b = i => gp.buttons[i] ? gp.buttons[i].value || 0 : 0;
    const ax = dz(gp.axes[0] || 0); const o = { steer: Math.sign(ax) * Math.abs(ax) ** 1.6, throttle: b(7), brake: b(6) };
    if (!gpSeen && (o.steer || o.throttle > 0.05 || o.brake > 0.05)) { gpSeen = true; SIM.toast('Gamepad: stick = steer · right trigger = gas · left trigger = brake', 'ok', 2500); }
    return gpSeen ? o : null; }
  function onKey(e, down) {
    if (!active || e.ctrlKey || e.metaKey || e.altKey) return; const k = (e.key || '').toLowerCase();
    if (k === 'a' || k === 'arrowleft') K.l = down; else if (k === 'd' || k === 'arrowright') K.r = down; else return;
    e.preventDefault(); e.stopImmediatePropagation();   // A / D steer here: core must not turn the head
  }

  // ---------------- autopilot (same speed rules as the rails autopilot in core.js) ----------------
  function keepTarget() { const a = SIM.advice, lim = SIM.limitAt(S.d) || 50;
    if (a) { const nums = String(a.keep).match(/\d+/g); if (nums) { const v = Math.min(...nums.map(Number)); return (v === 0 ? 0 : Math.max(10, Math.min(v + 3, lim))) / 3.6; } }
    return lim / 3.6; }
  function stopPoints(r) { if (r._fdStops) return r._fdStops; const a = [];
    for (const t of r.turns) { if (t.stop) a.push({ d: t.d, hard: true }); else if (t.type === 'end of road') a.push({ d: t.d, hard: false }); }
    for (const l of r.labels || []) { if (l.kind === 'stop') a.push({ d: l.d, hard: true }); else if (l.kind === 'give_way') a.push({ d: l.d, hard: false }); }
    return r._fdStops = a.sort((x, y) => x.d - y.d); }
  const WX = () => window.WEATHER || { brakeK: 1, gripK: 1, autoK: 1 };   // weather: same wet-road rules as the rails autopilot in core.js
  function bendCap(d) { let cap = 99; const gk = WX().gripK, bk = WX().brakeK; for (let s = 0; s <= 150; s += 5) { const vb = SIM.bendSpeedAt(d + s) * gk; if (vb < 59 * gk) cap = Math.min(cap, Math.sqrt(vb * vb + 2 * 2.8 * bk * s)); } return cap; }
  function autoSpeed(dt) { const r = S.r, d = car.d; if (car.gear === 'R') { car.gear = 'D'; car.v = 0; }
    if (d < stopDone - 5) { stopDone = -1e9; goUntil = -1e9; autoHold = 0; }
    const wx = WX(), bk = wx.brakeK;   // weather: slower target, earlier and gentler braking
    let tgt = keepTarget(); const zero = tgt === 0; if (zero) tgt = 3.6; else if (wx.autoK < 1) tgt = Math.max(Math.min(tgt, 10 / 3.6), tgt * wx.autoK);
    const sp = stopPoints(r).find(x => x.d > d - 1.5 && x.d > stopDone + 15 && (x.hard || zero));
    if (d < goUntil) tgt = Math.max(tgt, 3.3);
    else if (sp && sp.d - d < 45 / bk) { const gap = sp.d - 2 - d; tgt = gap <= 0.4 ? 0 : Math.min(tgt, Math.sqrt(2 * 1.8 * bk * gap) + 0.4); }
    tgt = Math.min(tgt, bendCap(d));
    if (car.off > 4 && Math.abs(car.side - SIM.laneAt(d)) > 4) tgt = Math.min(tgt, 5);   // far from the lane: rejoin slowly
    if (autoHold > 0) { autoHold -= dt; tgt = 0; if (autoHold <= 0 && sp) { stopDone = sp.d; goUntil = d + 40; car.v = Math.max(car.v, 1.5); } }
    else if (tgt === 0 && car.v < 0.3) autoHold = 2.5;
    if (SIM.autoCap) try { tgt = Math.min(tgt, SIM.autoCap()); } catch (e) { console.error(e); }   // lights: the autopilot stops at a red / amber traffic light (lights.js)
    const a = tgt > car.v ? 2.3 * (1 - car.v / 60) : -Math.min(4 * bk, 1.2 + (car.v - tgt) * 0.9); car.v = Math.max(0, car.v + a * dt); if ((a > 0 && car.v > tgt) || (a < 0 && car.v < tgt)) car.v = tgt;
    if (d >= r._len - 1) { car.v = 0; S.auto = false; } }
  const lockAt = v => Math.min(P.maxSteer * rad, Math.atan(P.L * P.latMax / Math.max(v * v, 0.01)));   // usable steering lock (rad) at speed v
  function autoSteer() { const v = Math.abs(car.v), ld = clamp(2.5 + 0.8 * v, 4.5, 20), t = lanePoint(car.d + ld, P.eyeLeft + (S.lateral || 0) /* bikes: the autopilot's sideways offset while it overtakes a cyclist */);
    const ex = (t[0] - car.lon) * mLon(car.lat), ny = (t[1] - car.lat) * MLAT, L = Math.hypot(ex, ny) || 1, al = Math.atan2(ex, ny) - car.h * rad;
    const want = Math.atan(2 * P.L * Math.sin(al) / L) * (1 + P.K * v * v); return clamp(want / lockAt(v), -1, 1); }

  // ---------------- vehicle ----------------
  let sHold = 0;
  function step(dt) {
    const k = S.keys, gp = F._input || gamepad(), v0 = car.v;
    sHold = k.s ? sHold + dt : 0; const kb = k.s ? Math.min(1, 0.35 + 0.65 * sHold / 1.2) : 0;   // keyboard brake builds up like a real pedal
    const thr = Math.max(k.w ? 1 : 0, gp ? gp.throttle || 0 : 0), brk = Math.max(kb, gp ? gp.brake || 0 : 0);
    if (gp && (gp.throttle > 0.05 || gp.brake > 0.05)) S.auto = false;
    const brkEdge = brk > 0.1 && !prevBrk; prevBrk = brk > 0.1;
    const PK = F.parking;   // parking: set by parking.js during a parking exercise ({ precise, vCmd, steerCmd, after })
    if (crashT > 0) { crashT -= dt; car.v = 0; }
    else if (PK && PK.vCmd != null) { if (PK.vCmd < 0) car.gear = 'R'; else if (PK.vCmd > 0) car.gear = 'D';   // parking: the demo autopilot commands the speed
      const a = (Math.abs(PK.vCmd) < Math.abs(car.v) ? 3 : 1.2) * dt; car.v += clamp(PK.vCmd - car.v, -a, a); }
    // --- speed: same engine / brake as the rails car (0-50 km/h in ~6 s, engine braking, firm foot brake) ---
    else if (S.auto) autoSpeed(dt);
    else if (car.gear === 'D') {
      if (v0 === 0 && brkEdge) { car.gear = 'R'; SIM.toast('Reverse (max 8 km/h) · W = forward again', '', 1600); }
      else { if (brk > 0) car.v -= (car.v < 3 ? Math.min(4.5, P.brake) : P.brake) * brk * dt; else if (thr > 0) car.v += Math.max(0, 2.75 * (1 - car.v / 46)) * thr * dt * (PK && PK.precise ? 0.45 : 1); else car.v -= ((PK && PK.precise ? 0.8 : 0.35) + 0.0007 * car.v * car.v) * dt;   // parking: gentle creep
        car.v = clamp(car.v, 0, PK && PK.precise ? 3.4 : P.vMax); }
    } else {   // reverse: S backs up, W brakes and then selects forward
      if (v0 === 0 && thr > 0) car.gear = 'D';
      else if (brk > 0) car.v = Math.max(PK && PK.precise ? -5 / 3.6 : -P.vRev, car.v - (PK && PK.precise ? 1.0 : 1.6) * brk * dt);   // parking: reverse at walking pace (5 km/h)
      else if (PK && PK.precise) car.v = Math.min(0, car.v + (thr > 0 ? 5 : 1.4) * dt); else car.v = Math.min(0, car.v + (thr > 0 ? 5 : 0.8) * dt);
    }
    // --- steering wheel: rate limited, self-centring, lock shrinks with v² ---
    const v = Math.abs(car.v), dir = (K.r ? 1 : 0) - (K.l ? 1 : 0);
    let tgt, rate;
    if (PK && PK.steerCmd != null) { tgt = PK.steerCmd; rate = 1.3; }   // parking: demo autopilot turns the wheel at a human pace
    else if (S.auto) { tgt = autoSteer(); rate = 3; }
    else if (gp && (gp.steer || !dir)) { tgt = clamp((gp.steer || 0) + (F._input ? 0 : mSteer), -1, 1); rate = 5; }
    else if (dir) { tgt = dir; rate = car.steer * dir < 0 ? 3.2 : 1.5; }                 // counter-steer is quicker than winding on lock
    else { tgt = mSteer; rate = 0.5 + 2.2 * Math.min(1, v / 4); }                       // hands off: the wheel centres itself (faster when rolling)
    if (PK && PK.precise && PK.steerCmd == null && !S.auto && v < 2.3 && !(gp && gp.steer)) {   // parking: precision steering at walking pace — the wheel turns slowly,
      if (dir) { rate = 0.8; if (detT > 0) { detT -= dt; rate = 0; }                                // stays where you leave it (full lock while standing still is possible)
        else if (car.steer * dir < 0 && Math.abs(car.steer) <= rate * dt) { car.steer = 0; detT = 0.3; rate = 0; } }   // and pauses for a moment at straight ahead
      else if (mSteer) rate = 1.5; else { tgt = car.steer; detT = 0; } }
    if (mSteer && !F._shift) { const m = 0.35 * Math.min(1, v / 4) * dt; mSteer = Math.abs(mSteer) <= m ? 0 : mSteer - Math.sign(mSteer) * m; }
    car.steer += clamp(tgt - car.steer, -rate * dt, rate * dt);
    const lock = lockAt(v); car.delta = car.steer * lock * deg;
    const de = car.steer * lock / (1 + P.K * v * v);                                    // understeer: less bite at speed
    // --- kinematic bicycle (reference = car centre, slip angle beta) ---
    const beta = Math.atan(P.lr / P.L * Math.tan(de)), h = car.h * rad;
    car.yaw = car.v / P.lr * Math.sin(beta);
    [car.lon, car.lat] = move(car.lon, car.lat, car.v * Math.sin(h + beta) * dt, car.v * Math.cos(h + beta) * dt);
    car.h = ((car.h + car.yaw * deg * dt) % 360 + 360) % 360;
    car.accel += ((car.v - v0) / Math.max(dt, 1e-3) - car.accel) * Math.min(1, dt * 4);
    if (PK && PK.after) try { PK.after(car, dt); } catch (e) { console.error(e); }   // parking: kerb / parked-car contact (may stop the car and put it back)
    crash();
  }
  function crash() { const T = window.TRAFFIC; if (!T || !T.actors || crashT > 0) return; const h = car.h * rad, sh = Math.sin(h), ch = Math.cos(h); let still = false;
    for (const a of T.actors) { if (a.removed || a.x == null) continue; const q = a.lonlat, ex = (q[0] - car.lon) * mLon(car.lat), ny = (q[1] - car.lat) * MLAT;
      if (Math.abs(ex) > 12 || Math.abs(ny) > 12) continue;
      if (F.parking && a.tag === 'parking') continue;   // parking: parking.js judges contact with the parked cars itself (exact boxes, any speed)
      const f = ex * sh + ny * ch, l = ex * ch - ny * sh, c = Math.abs(a.hx * sh + a.hy * ch), s = Math.sqrt(Math.max(0, 1 - c * c)), hl = a.hl || 2, hw = a.hw || 0.8;
      if (Math.abs(f) > P.halfL + c * hl + s * hw - 0.25 || Math.abs(l) > P.halfW + s * hl + c * hw - 0.2) continue;
      if (a === crashA) { still = true; continue; }          // still touching the one we already hit: let the learner drive away
      if (Math.abs(car.v) < 0.3 && (a._v || 0) < 0.3) continue;
      crashA = a; still = true; car.v = 0; crashT = 1.2; S.auto = false; F.crashes = (F.crashes || 0) + 1; F.lastCrash = { a, t: performance.now() };   // life.js: this contact is already reported
      SIM.toast(`💥 Crash: you hit the ${a.kind === 'ped' ? 'pedestrian' : a.kind === 'bike' ? 'cyclist' : a.kind || 'vehicle'}. Steer away or press Backspace`, 's3', 3500); break; }
    const CM = window.CALMING;   // calming: the kerbs / islands of the village-entry narrowings are solid too
    if (!still && CM && CM.hit) { const m = CM.hit(car, P); if (m) { still = true;
      if (crashA !== 'calming' && Math.abs(car.v) > 0.3) { crashA = 'calming'; car.v = 0; crashT = 1.2; S.auto = false; F.crashes = (F.crashes || 0) + 1; SIM.toast(`💥 Crash: you hit ${m}. Steer round it or press Backspace`, 's3', 3500); } else if (crashA !== 'calming') crashA = 'calming'; } }
    if (!still) crashA = null; }

  // ---------------- road awareness ----------------
  function aware(dt) { const r = S.r, d = car.d, T = window.TRAFFIC, lane = SIM.laneAt(d), v = Math.abs(car.v);
    if (F.parking && F.parking.precise) { if (T) T.guard = false; leftT = 0; F.keepRight = false; F.offRoute = 0; return; }   // parking: no lane coaching while manoeuvring
    // the traffic guard assumes the learner is in its lane at d: only keep it while that is true (e.g. not while passing on the left)
    if (T) { T.guard = guard0 && Math.abs(car.side - (lane + P.eyeLeft)) < 2; T.coachOnly = true; }   // user: no auto-slowing behind cars/cyclists in free steering
    const twoWay = lane > 1.3 && (SIM.limitAt(d) || 50) < 100, junction = r.turns.some(t => t.d > d - 20 && t.d < d + 30);
    warnCool -= dt;
    if (twoWay && !(window.LANES && LANES.judges && LANES.judges(d)) /* surveyed lanes: lanes.js knows where the real centre line is and judges the side itself */ && !(SIM.oneWayAt && SIM.oneWayAt(d)) /* one-way carriageway: no centre line to keep right of */ && !junction && car.gear === 'D' && v > 15 / 3.6 && car.side - (SIM.centreFix ? SIM.centreFix(d) : 0) < 0.5 && car.off < 12 && !(window.BIKES && BIKES.overtaking) /* bikes: overtaking a cyclist is a reason to be on the left */ && !(window.CALMING && CALMING.excuse(d)) /* calming: swerving round a narrowing */ && !(window.NARROW && NARROW.excuse(d)) /* narrow: no centre line, centre-right is right (narrow.js judges the clearly-left case) */) leftT = Math.min(3, leftT + dt) /* capped: it used to grow without limit, so after a long spell on the left the fault kept firing for seconds after the car was back on the right */; else leftT = Math.max(0, leftT - dt * 2);
    F.keepRight = leftT > 2;
    if (F.keepRight && warnCool <= 0 && !S.auto) { warnCool = 6; F.keepRightCount = (F.keepRightCount || 0) + 1; SIM.toast('Keep right: you are left of the centre line', 's3', 2200); }
    F.offRoute = car.off > 12 ? car.off : 0; }

  // ---------------- pose for core ----------------
  function pose(dt) {
    const r = S.r; if (!r) return null; dt = clamp(dt || 0, 0, 0.1);
    if (r !== lastR || Math.abs(S.d - expD) > 0.05) { lastR = r; snapToRails(S.d, Math.min(S.v, 8)); }      // route change / N, B, J, Home jumps
    if (Math.abs(S.v - outV) > 1e-6) car.v = (car.gear === 'R' ? -1 : 1) * S.v;                              // traffic guard / scenarios clamped the speed
    if (!S.paused && !S.loading) step(dt);
    const [d, off, side] = project(car.lon, car.lat, S.d, car.v >= 0 ? car.h : car.h + 180);
    const lost = off > 40; car.d = lost ? S.d : d; car.off = off; car.side = side; expD = car.d; outV = Math.abs(car.v);
    if (!S.paused && !S.loading) aware(dt);
    // pitch from the slope under the car (ground 4 m ahead / behind), nose-dive / squat, small roll out of the bend
    const h = car.h * rad, a = move(car.lon, car.lat, Math.sin(h) * 4, Math.cos(h) * 4), b = move(car.lon, car.lat, -Math.sin(h) * 4, -Math.cos(h) * 4);
    const rr = lost || off > 8 ? null : r, slope = clamp((SIM.groundAt(a[0], a[1], rr, d + 4) - SIM.groundAt(b[0], b[1], rr, d - 4)) / 8, -0.2, 0.2);
    const pT = -3.2 + Math.atan(slope) * deg * 0.85 - clamp(car.accel * 0.22, -1.2, 1.2), rT = clamp(-car.yaw * car.v * 0.45, -2, 2);
    car.pitch += (pT - car.pitch) * (1 - Math.exp(-dt / 0.45)); car.roll += (rT - car.roll) * (1 - Math.exp(-dt / 0.4));
    const e = eyeOf(); render();
    return { lon: e[0], lat: e[1], height: null, heading: car.h, pitch: car.pitch, roll: car.roll, v: outV, d, off };
  }

  // ---------------- HUD ----------------
  let el, wheelEl, dotEl, zoneEl, txtEl, warnEl, arrowEl, lastTxt = '';
  function makeHud() {
    const css = document.createElement('style');
    css.textContent = `#free{position:absolute;left:12px;top:232px;z-index:10;padding:6px 10px;display:flex;gap:10px;align-items:center;font-size:12px;color:#9aa3b2;background:rgba(15,17,21,.9);border:1px solid #2a2f3a;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);pointer-events:none}
#free b{color:#e8eaed}#free.on{border-color:#2ecc71}#free.warn{border-color:#ff4d4f}
#free:not(.warn){display:none}   /* the chip only appears with a warning (off route, keep right, crash) */
#free svg{width:34px;height:34px;display:none;flex:none}#free.on svg{display:block}
#fdLane{display:none;position:relative;width:120px;height:14px;border-radius:4px;background:#2b3038;overflow:hidden}#free.on #fdLane{display:block}
#fdLane i{position:absolute;top:0;bottom:0}#fdMid{left:50%;width:0;border-left:2px dashed #e8eaed;margin-left:-1px;opacity:.8}
#fdZone{background:rgba(46,204,113,.35)}#fdDot{width:22px;margin-left:-11px;top:2px!important;bottom:2px!important;border-radius:3px;background:#4f8cff}
#free.warn #fdDot{background:#ff4d4f}#fdWarn{font-weight:800;color:#ff8a8c;white-space:nowrap}#fdWarn:empty{display:none}
#fdArrow{display:inline-block;font-size:16px;line-height:1}
body.fly #free{display:none}`;
    document.head.appendChild(css);
    el = document.createElement('div'); el.id = 'free';
    el.innerHTML = `<svg viewBox="-20 -20 40 40" aria-hidden="true"><g id="fdWheel" fill="none" stroke="#e8eaed" stroke-width="3"><circle r="15"/><path d="M-15,0H15M0,0V15" stroke-width="2.5"/><circle r="3" fill="#e8eaed" stroke="none"/><path d="M-3,-15H3" stroke="#ffb020" stroke-width="4"/></g></svg>
<div><div id="fdTxt"></div><div id="fdLane" title="Lane position: dashed = centre line, green = your lane"><i id="fdZone"></i><i id="fdMid"></i><i id="fdDot"></i></div></div><div id="fdWarn"></div>`;
    document.body.appendChild(el);
    wheelEl = $('#fdWheel'); dotEl = $('#fdDot'); zoneEl = $('#fdZone'); txtEl = $('#fdTxt'); warnEl = $('#fdWarn');
    const help = $('#help'); if (help) { const s = document.createElement('span'); s.innerHTML = '<br><kbd>V</kbd> free steering (<kbd>A</kbd>/<kbd>D</kbd> steer, <kbd>Backspace</kbd> back to lane)'; help.appendChild(s); }
  }
  const pct = m => clamp(50 + m / 6 * 50, 0, 100) + '%';   // lane bar: ±6 m around the centre line
  function render() { if (!el) return;
    el.classList.toggle('on', active);
    const txt = active ? (S.auto ? 'autopilot' : car.gear === 'R' ? '<b>R</b> reverse' : '') : '';
    if (txt !== lastTxt) { txtEl.innerHTML = txt; lastTxt = txt; }
    if (!active) { el.classList.remove('warn'); if (warnEl.textContent) warnEl.textContent = ''; return; }
    wheelEl.setAttribute('transform', `rotate(${(car.delta * P.ratio).toFixed(1)})`);
    const lane = SIM.laneAt(car.d) + P.eyeLeft; zoneEl.style.left = pct(lane - 1.4); zoneEl.style.width = (2.8 / 12 * 100) + '%'; dotEl.style.left = pct(car.side);
    let w = '';
    if ((S.offRoute || F.offRoute) && !F.parking /* parking: the bay is off the route on purpose */) { const p = SIM.pointAt(car.d), rel = angd(SIM.bearing([car.lon, car.lat], p), car.h);
      w = `<span id="fdArrow" style="transform:rotate(${rel.toFixed(0)}deg)">⬆</span> Off route (${Math.round(car.off)} m) · Backspace`; }
    else if (F.keepRight) w = 'Keep right';
    else if (crashT > 0) w = 'Crash';
    if (warnEl.innerHTML !== w) warnEl.innerHTML = w; el.classList.toggle('warn', !!w);
  }

  Object.defineProperties(F, {
    active: { get: () => active }, steer: { get: () => active ? car.steer : 0 }, wheelAngle: { get: () => active ? car.delta * P.ratio : 0 },
    gear: { get: () => car.gear }, offset: { get: () => car.side }, pose: { get: () => car } /* traffic.js: the real car position, read-only */, state: { get: () => ({ ...car, active, auto: !!S.auto, lane: S.r ? SIM.laneAt(car.d) + P.eyeLeft : 0 }) }, params: { value: P },
  });
  F.toggle = on => { if (on == null) on = !active; if (on) enter(); else leave(); return active; };
  F.reset = reset;
  // parking: hooks for parking.js — the live car object (lon, lat, h, v, steer, gear), "I moved the car / S.d on purpose" and (tests) one physics step without rendering
  F._car = car; F._sync = () => { expD = S.d; outV = Math.abs(car.v); car.d = S.d; }; F._pose = dt => pose(dt); F._snap = d => { if (active) snapToRails(d, 0); };
  F.init = async sim => {
    SIM = sim; S = SIM.state; makeHud(); render();
    // capture phase on window: runs before core's key handlers, so A / D can be taken over while free steering is on
    addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey) return; const k = (e.key || '').toLowerCase();
      if (k === 'shift') F._shift = true;
      // (the V key used to switch to "on rails": free steering is now the only way to drive; ?rails still forces rails for tests)
      if (active && (k === 'backspace' || k === 'z') && !e.repeat) { e.preventDefault(); reset(); return; }
      onKey(e, true); }, true);
    addEventListener('keyup', e => { if ((e.key || '').toLowerCase() === 'shift') F._shift = false; onKey(e, false); }, true);
    addEventListener('blur', () => { K.l = K.r = false; F._shift = false; });
    // optional fine steering: Shift + mouse X (pointer locked or not) and Shift/any wheel; plain mouse stays the driver's head
    addEventListener('mousemove', e => { if (!active || !e.shiftKey || Math.abs(e.movementX) > 300) return; mSteer = clamp(mSteer + (e.movementX || 0) * 0.004, -1, 1); e.stopImmediatePropagation(); }, true);
    addEventListener('wheel', e => { if (!active || S.mode !== 'drive') return; mSteer = clamp(mSteer + Math.sign(e.deltaY || e.deltaX) * 0.06, -1, 1); }, { passive: true });
    SIM.onTick(() => { if (active && S.mode !== 'drive') render(); });
    // free steering is the DEFAULT (user preference); ?rails forces rails, ?free forces free; V remembers the last choice
    const Qs = new URLSearchParams(location.search); let pref = true;
    if (Qs.has('rails')) pref = false; if (Qs.has('free')) pref = true;
    if (pref) { const iv = setInterval(() => { if (!S.loading && S.r && S.mode === 'drive') { clearInterval(iv); enter(); } }, 300); }
  };
})();
