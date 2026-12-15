// Cossonay 3D Drive — the start at the Centre TCS: parked in a bay of the car park, as on exam day.
//
// Every exam route line begins ~90 m before the STOP at Route de Dizy, on an apron beside the exit road (where the routing engine could first snap to a
// public road). In reality the car stands in a bay next to the TCS buildings: you back out, follow the 30 km/h internal road south, cross the bridge
// over the training track, take the right-hand bend and only then reach that stretch and the STOP. The route lines cannot be made longer (every dataset
// is addressed by metres along them), so the extra ~250 m are driven OFF the route: when a TCS route is selected at its start, this module stands the
// car in the surveyed bay (3d/tcs-centre.json, made by tools/tcs-centre.mjs from data/tcs-centre.json), nose to the kerb, with parked neighbours.
// Free steering keeps SIM.d = 0 while the car is more than 40 m from the line and picks the projection up by itself when the car comes round the bend,
// so signs, the STOP scenario, limits and voice lines run on unchanged route metres.
//
// What it does while the car is on the grounds ("prologue"):
//   - FREEDRIVE.parking = { tcsStart: true }: freedrive's own switch for "the car is off the route on purpose" (no off-route warning; not 'precise',
//     so the car drives normally). parking.js owns that field during an exercise: it is only set while nobody else has it, and given back at the end.
//   - 30 km/h: the routes' speed lists start after the STOP, so the limit before it was unknown (50 assumed). SIM.limitOverride is chained (roadworks.js
//     keeps its say) to give 30 where the list has nothing yet, up to 3 m before the STOP. '30' is painted on the internal road.
//   - the bridge: neither renderer has a deck under a car that is off the route (Cesium: bare-earth terrain with the 6 m cutting; next version: the deck
//     is only chosen where the ROUTE is on a bridge), so the camera height over the span is given here (pose provider wrapped, as parking.js does).
//   - Space (autopilot) in the bay runs a demo of the way out — back out straight, full left lock in reverse until the car points down the road, then
//     follow the right-hand lane to the route line — and hands over to the normal autopilot there.
// API (window.TCSSTART): state ('off' | 'bay' | 'out' | 'joined'), data, place(), demo(), _tick(dt) (tests: one step of this module's logic).
// ?tcsstart=0 turns it off (the car then starts on the route line as before). Needs freedrive.js; loads after it.
(() => {
  const Q = new URLSearchParams(location.search), rad = Math.PI / 180, MLAT = 110540, mLon = lat => 111320 * Math.cos(lat * rad);
  const angd = (a, b) => ((a - b) % 360 + 540) % 360 - 180, clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const X = window.TCSSTART = { state: 'off', data: null, on: Q.get('tcsstart') !== '0' };
  const SIM = window.SIM; if (!SIM || !X.on) { if (!SIM) console.warn('tcs-start: needs core.js'); return; }
  let Z = null, S = null, F = null, T = null, pending = false, mine = null, cars = [], demo = null, wrap = null, base = null, hinted = -1e9;
  const loc = (lon, lat) => [(lon - Z.start.lon) * mLon(Z.start.lat), (lat - Z.start.lat) * MLAT];   // metres east / north of the start bay
  const isT = new WeakMap(), tcsRoute = r => { if (!Z || !r || !r.line || !r.line.length) return false; let v = isT.get(r); if (v === undefined) isT.set(r, v = SIM.dist(r.line[0], Z.routeStart) < 25); return v; };   // the exam routes: they all begin at the same vertex (asked many times per frame by the limit hook: remembered per route)

  // ---- 30 km/h on the grounds: chained in front of whoever else uses SIM.limitOverride (set at script load, before the modules are initialised) ----
  if (SIM.limitOverride) { const set0 = SIM.limitOverride.bind(SIM); let other = null;
    const fn = (d, r, b) => { let o = null; if (other) o = other(d, r, b); if (o != null) return o; return b == null && Z && d < Z.limitEnd && tcsRoute(r) ? Z.limit : null; };
    SIM.limitOverride = f => { other = typeof f === 'function' ? f : null; set0(fn); }; set0(fn); }

  // ---- the bridge deck under a car that is off the route ----
  function deckAt(lon, lat) { const B = Z.bridge, a = loc(B.a[0], B.a[1]), b = loc(B.b[0], B.b[1]), p = loc(lon, lat), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L, o = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / L;
    return t > -3 && t < L + 3 && o < B.halfWidth ? B.h[0] + (B.h[1] - B.h[0]) * clamp(t / L, 0, 1) + 0.07 : null; }
  function wrapPose() { const pp = SIM.poseProvider; if (!pp || pp === wrap) return; base = pp;
    wrap = dt => { const p = base(dt); if (p && Z && p.height == null && !(S.r && !S.offRoute && F.pose && F.pose.off < 8)) { const h = deckAt(p.lon, p.lat); if (h != null) { p.height = h + (S.eye || 1.22); p.pitch = -3.2; } } return p; };   // level over the span: freedrive's slope probe looks into the cutting
    SIM.setPoseProvider(wrap); }
  function unwrapPose() { if (wrap && SIM.poseProvider === wrap) SIM.setPoseProvider(base); wrap = base = null; }

  // ---- the car in the bay ----
  function dropCars() { for (const a of cars) try { a.remove(); } catch (e) {} cars = []; }
  function spawnCars() { dropCars(); if (!T || !T.spawn) return; const COL = ['#2b2e33', '#c9ccd1', '#1f3f7a', '#8f1d1d', '#f2f2f0'];
    Z.cars.forEach((c, i) => { const h = c.hdg * rad, k = mLon(c.lat), ex = Math.sin(h) * 3 / k, ny = Math.cos(h) * 3 / MLAT;
      try { cars.push(T.spawn({ kind: 'car', speed: 0, tag: 'tcsstart', color: COL[i % COL.length], path: [[c.lon - ex, c.lat - ny], [c.lon + ex, c.lat + ny]], s0: 3 })); } catch (e) { console.warn('tcs-start: neighbour', e); } }); }
  function place() { if (!Z || !F || !F.active || !tcsRoute(S.r)) return false; const car = F._car;
    car.lon = Z.start.lon; car.lat = Z.start.lat; car.h = Z.start.hdg; car.v = 0; car.steer = 0; car.delta = 0; car.gear = 'D'; S.d = 0; S.v = 0; S.auto = false; F._sync();
    X.state = 'bay'; demo = null; pending = false; spawnCars(); wrapPose();
    if (performance.now() - hinted > 20000) { hinted = performance.now(); SIM.toast('Centre TCS: back out of the bay (stopped, S again = reverse), then follow the 30 road to the exit · Space = show me', '', 9000); }
    return true; }
  function end(st) { X.state = st; if (F) { if (demo) F._input = null; if (F.parking === mine) F.parking = null; } demo = null; if (st === 'off') { dropCars(); unwrapPose(); } }

  // ---- the demo of the way out (Space in the bay): scripted reverse, then pure pursuit along the surveyed right-hand lane ----
  function drive(dt) { const car = F._car, p = loc(car.lon, car.lat), back = Math.hypot(p[0], p[1]); let steer = 0, thr = 0, brk = 0;
    if (S.keys && (S.keys.w || S.keys.s)) { demo = null; F._input = null; return; }   // the learner takes over
    if (demo.ph === 0) { if (car.gear === 'R') demo.ph = 1; else brk = car.v > 0.05 ? 1 : demo.t++ % 2 ? 1 : 0; }   // stopped in D: a fresh press of the brake selects reverse
    if (demo.ph === 1) { brk = car.v > -1.2 ? 0.6 : 0; if (back > 5) demo.ph = 2; }   // straight back until the nose is clear of the neighbours
    if (demo.ph === 2) { steer = -1; const left = Math.abs(angd(car.h, Z.start.exitHdg)); brk = left > 12 && car.v > -1.1 ? 0.6 : 0; if (left < 12) { thr = 1; if (Math.abs(car.v) < 0.05) demo.ph = 3; } }   // rear to the left (north): the nose comes round to face the exit; W in reverse = brake
    if (demo.ph === 3) { const W = demo.way, h = car.h * rad; let bi = demo.i, bd = 1e9; for (let i = demo.i; i < Math.min(W.length, demo.i + 8); i++) { const d = Math.hypot(W[i][0] - p[0], W[i][1] - p[1]); if (d < bd) { bd = d; bi = i; } } demo.i = bi;
      let ti = bi; while (ti < W.length - 1 && Math.hypot(W[ti][0] - p[0], W[ti][1] - p[1]) < 6) ti++; const ex = W[ti][0] - p[0], ny = W[ti][1] - p[1], L = Math.hypot(ex, ny) || 1, al = Math.atan2(ex, ny) - h;
      steer = clamp(Math.atan(2 * 2.6 * Math.sin(al) / L) / (35 * rad), -1, 1); const tgt = Math.abs(steer) > 0.35 ? 3.2 : 5.5;   // 12-20 km/h: it is a car park
      if (car.gear !== 'D') thr = 1; else if (car.v < tgt) thr = 0.5; else if (car.v > tgt + 0.8) brk = 0.3;
      if (X.state === 'joined' || ti >= W.length - 1 && L < 4) { demo = null; F._input = null; S.auto = true; return; } }   // on the route line: the normal autopilot carries on
    F._input = { steer, throttle: thr, brake: brk }; }
  function startDemo() { if (X.state !== 'bay' && X.state !== 'out') return false; const W = [];   // the way, densified to 2 m, in metres from the bay
    for (let i = 1; i < Z.way.length; i++) { const a = loc(...Z.way[i - 1]), b = loc(...Z.way[i]), n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2)); for (let k = i > 1 ? 1 : 0; k <= n; k++) W.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); }
    const car = F._car, p = loc(car.lon, car.lat), near = Math.hypot(p[0], p[1]) < 14 && Math.abs(angd(car.h, Z.start.exitHdg)) > 50;   // still in or just out of the bay and not yet facing the exit: finish backing out first
    demo = { ph: X.state === 'bay' || near ? 0 : 3, t: 0, i: 0, way: W }; S.auto = false; SIM.toast('Demo: back out, rear to the left, then down the 30 road to the STOP · W / S = take over', '', 5000); return true; }

  // ---- every frame ----
  function tick(dt) { if (!Z) return; F = F || window.FREEDRIVE; T = T || window.TRAFFIC; if (!F || !F._car) return;
    if (pending && F.active && !S.loading && S.mode === 'drive' && !S.paused) { if (tcsRoute(S.r) && S.d < 0.5 && Math.abs(F._car.v) < 0.1 && !(F.parking && F.parking !== mine)) place(); else pending = false; }
    if (X.state === 'off' || X.state === 'joined') { if (X.state === 'joined' && (S.d > 160 || !tcsRoute(S.r))) end('off'); return; }
    if (!F.active || !tcsRoute(S.r)) { end('off'); return; }
    const car = F._car, p = loc(car.lon, car.lat);
    if (X.state === 'bay' && Math.hypot(p[0], p[1]) > 3) X.state = 'out';
    if (!F.parking) F.parking = mine; wrapPose();
    if (S.auto && !demo) startDemo(); if (demo) drive(dt);
    if (car.off < 6 && S.d > 3 && X.state === 'out') { const dm = !!demo; end('joined'); if (dm) S.auto = true; }   // round the bend and on the line: an ordinary drive from here (also after Backspace)
  }

  mine = { tcsStart: true };
  X.place = () => { pending = false; return place(); }; X.demo = startDemo; X._tick = dt => tick(dt);
  fetch('tcs-centre.json').then(r => r.json()).then(j => { Z = X.data = j; S = SIM.state; SIM.onRoute(r => { end('off'); pending = tcsRoute(r) && (S.d || 0) < 0.5; }); SIM.onTick(tick); pending = tcsRoute(S.r) && (S.d || 0) < 0.5; })
    .catch(e => console.warn('tcs-start: no tcs-centre.json, the car starts on the route line', e));
})();
