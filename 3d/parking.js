// Cossonay 3D Drive — parking manoeuvres (Vaud exam): parallel parking ("créneau") and reversing into a bay ("marche arrière en case").
//
// SPOTS
//   parallel  one per route, drawn at random from parking-spots.json ("parallel": straight 30/50 stretches without junction / zebra / bus stop
//             within 45 m, checked offline against OSM: no building, wall, side road or driveway in the strip; village streets preferred;
//             without the file: a heuristic). 2–3 parked cars at the right kerb with a gap of 6.6–7.3 m (1.5–1.65 car lengths), asphalt
//             strip with a white edge line, a raised grey kerb and a pavement. The silver car is the one you pass first.
//   bay       a row of 8 marked bays (2.5 × 5 m, white lines) with parked cars and free bays in the real TCS car park next to the
//             driving track (OSM way 588909798; parking-spots.json "bayRows").
// TRIGGER     the examiner asks for the créneau when you reach the spot (once per route) and for the bay when you have stopped at the end
//             of the route (the car is put into the car-park aisle, afterwards back at the route end). On demand: Shift+P = créneau,
//             Shift+B = bay (same key again = give up), or the buttons in the ⚙ settings panel.
//             During an exercise: Space = demo (the autopilot parks; W / S = take over) · Backspace = again from the start · Shift+T = top-down aid.
// DRIVING     the exercise switches to free steering (freedrive.js) in "parking precision" mode (FREEDRIVE.parking): slow wheel that stays
//             where you leave it (full lock while standing), short stop at straight ahead, creep throttle (max 12 km/h), reverse max 5 km/h,
//             head turns ±175° (SIM.state.lookMax). The kerb and the parked cars are solid (the car is stopped and put back).
//             Vehicles behind wait ~10 m back while you manoeuvre in the lane, oncoming ones wait while your nose is in their lane.
// JUDGING     parallel: kerb 10–30 cm ideal (≤ 40 cm ok), ≤ 5° to the kerb, ≥ 30 cm to the cars in front / behind, ≤ 3 corrections (changes of
//             direction after the first reverse), kerb contact (wheel at the kerb line; < 2 km/h = warning, else fault), contact with a car
//             = éliminatoire, looking back while reversing (head ≥ 120° within 3 s; rear mirror counts 1.5 s; > 2.5 m blind = fault),
//             right signal before stopping. bay: 4 corners inside the lines (≥ 20 cm ideal), ≤ 5°, rear not over the back line, front
//             ≤ 30 cm out, same corrections / looks. Standing still in a correct position for 1 s = "C'est bon.", then the EXIT is judged
//             when the car leaves the place: signal (left out of the créneau; out of the bay the side you turn to), shoulder check
//             (créneau: head ≤ -100° within 4 s; bay: left and right within 5 s), gap ≥ 3 s in the passing traffic ("Vous coupez la route !").
//             Results: "Parking" block in the scenarios panel (Tab). French lines: ../data/examiner-lines.json, categories park_*.
// API (window.PARKING): init(SIM) · start('parallel' | 'bay') · abort() · demo() · results · spots · offLane (traffic.js: the learner is
//             out of its lane) · active · _tick(dt) / _state() (tests)
(() => {
  let SIM, S, C, viewer, F, T, now = 0, LINES = null;
  const rad = Math.PI / 180, deg = 180 / Math.PI, MLAT = 110540, mLon = lat => 111320 * Math.cos(lat * rad);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, rnd = (a, b) => a + Math.random() * (b - a);
  const angd = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const $ = s => document.querySelector(s), esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const CAR = { hl: 2.2, hw: 0.9, ax: 1.3 }, RMIN = 2.6 / Math.tan(35 * rad);   // learner car (freedrive.js), rear-axle turning radius at full lock (3.71 m)
  const KERB = 5.7, PCY = 4.6, STRIP = 3.5;   // parallel spot, metres right of the route centreline: kerb line, parked cars' centre, left edge of the parking strip
  const BW = 2.5, BD = 5;                     // bay width / depth
  const BAY_DEF = { name: 'TCS Cossonay car park', lon: 6.507418, lat: 46.621453, hdg: 17.1, n: 8 };   // fallback when parking-spots.json is missing
  const P = window.PARKING = { results: [], spots: { parallel: null, bay: null }, aid: true };   // aid: the top-down view is on by default during an exercise (Shift+T hides it)
  let CAND = null, par = null, bay = null, ex = null, PK = null, prevD = 0, bayDone = false, lastAutoT = -1e9, spotT = 0;
  const look = { back: -1e9, shL: -1e9, shR: -1e9, mL: -1e9, mR: -1e9 };

  // ---------------- local frame of a spot: x = metres along (street / aisle direction), y = metres to the right ----------------
  function frame(type, lon, lat, hdg) { const h = hdg * rad; return { type, lon, lat, hdg, sh: Math.sin(h), ch: Math.cos(h), kx: mLon(lat), cars: [], ents: [], kerbs: [] }; }
  function toLocal(sp, lon, lat) { const e = (lon - sp.lon) * sp.kx, n = (lat - sp.lat) * MLAT; return [e * sp.sh + n * sp.ch, e * sp.ch - n * sp.sh]; }
  function toLonLat(sp, x, y) { return [sp.lon + (x * sp.sh + y * sp.ch) / sp.kx, sp.lat + (x * sp.ch - y * sp.sh) / MLAT]; }
  function poseOf(sp, car) { const [x, y] = toLocal(sp, car.lon, car.lat); return { x, y, th: angd(car.h, sp.hdg), v: car.v, hl: CAR.hl, hw: CAR.hw }; }
  function pts(L, list) { const t = L.th * rad, c = Math.cos(t), s = Math.sin(t); return list.map(([a, b]) => [L.x + a * c - b * s, L.y + a * s + b * c]); }
  const corners = L => pts(L, [[L.hl, -L.hw], [L.hl, L.hw], [-L.hl, L.hw], [-L.hl, -L.hw]]);   // front-left, front-right, rear-right, rear-left
  const wheels = L => pts(L, [[CAR.ax, -0.9], [CAR.ax, 0.9], [-CAR.ax, 0.9], [-CAR.ax, -0.9]]);
  const axle = L => pts(L, [[-CAR.ax, 0]])[0];
  // separation of two oriented boxes (SAT): > 0 = metres of air between them (exact for face contact, a lower bound at corners), <= 0 = overlap
  function sep(A, B) { const ta = A.th * rad, tb = B.th * rad, dx = B.x - A.x, dy = B.y - A.y; let best = -1e9;
    for (const t of [ta, ta + Math.PI / 2, tb, tb + Math.PI / 2]) { const ux = Math.cos(t), uy = Math.sin(t);
      const ra = A.hl * Math.abs(Math.cos(t - ta)) + A.hw * Math.abs(Math.sin(t - ta)), rb = B.hl * Math.abs(Math.cos(t - tb)) + B.hw * Math.abs(Math.sin(t - tb));
      best = Math.max(best, Math.abs(dx * ux + dy * uy) - ra - rb); } return best; }

  // ---------------- drawing: ground polygons (asphalt, pavement, white lines) and the raised kerb ----------------
  function quad(sp, x0, x1, y0, y1, css, z) { const a = []; for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) a.push(...toLonLat(sp, x, y));
    sp.ents.push(viewer.entities.add({ polygon: { hierarchy: C.Cartesian3.fromDegreesArray(a), material: C.Color.fromCssColorString(css), classificationType: C.ClassificationType.TERRAIN, zIndex: z } })); }
  function kerb(sp, x0, x1, y, css = '#8f9296') { const n = Math.max(1, Math.round((x1 - x0) / 2)), len = (x1 - x0) / n;   // ~12 cm high, 15 cm wide, in 2 m pieces that follow the ground
    for (let i = 0; i < n; i++) { const [lon, lat] = toLonLat(sp, x0 + (i + 0.5) * len, y + 0.075), pos = C.Cartesian3.fromDegrees(lon, lat, 450);
      const e = viewer.entities.add({ position: pos, orientation: C.Transforms.headingPitchRollQuaternion(pos, new C.HeadingPitchRoll((sp.hdg - 90) * rad, 0, 0)),
        box: { dimensions: new C.Cartesian3(len + 0.02, 0.15, 0.5), material: C.Color.fromCssColorString(css) } });
      sp.ents.push(e); sp.kerbs.push({ e, lon, lat }); } }
  function reground(sp) { for (const k of sp.kerbs) { let g = SIM.groundAt(k.lon, k.lat, sp.r || null, sp.r ? sp.d0 : null); if (!sp.r && sp.h0 != null && viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(k.lon, k.lat)) == null) g = sp.h0; if (k.g == null || Math.abs(g - k.g) > 0.02) { k.g = g; k.e.position = C.Cartesian3.fromDegrees(k.lon, k.lat, g - 0.13); } } }
  function spawnCars(sp) { if (!T) return; for (const c of sp.cars) { if (c.actor && !c.actor.removed) continue; const t = c.th * rad, fx = Math.cos(t) * 3, fy = Math.sin(t) * 3;
      try { c.actor = T.spawn({ kind: 'car', speed: 0, tag: 'parking', color: c.color, path: [toLonLat(sp, c.x - fx, c.y - fy), toLonLat(sp, c.x + fx, c.y + fy)], s0: 3 }); } catch (e) { console.warn('parking: spawn', e); } } }
  function dropSpot(sp) { if (!sp) return; for (const e of sp.ents) viewer.entities.remove(e); for (const c of sp.cars) if (c.actor) c.actor.remove(); sp.ents.length = 0; sp.kerbs.length = 0; }
  const COLS = ['#2b2e33', '#f2f2f0', '#1f3f7a', '#8f1d1d', '#27503a', '#c9ccd1', '#3a6ea8', '#b9b3a2'];
  const col = () => COLS[(Math.random() * COLS.length) | 0];

  // parallel spot on route r around d0 (the middle of the gap)
  function makeParallel(r, d0) { const p = SIM.pointAt(d0, r), sp = frame('parallel', p[0], p[1], SIM.headingAt(d0, r));
    sp.r = r; sp.d0 = d0; sp.gap = +rnd(6.6, 7.3).toFixed(2); const g = sp.g = sp.gap / 2, mk = (x, color) => ({ x, y: PCY, th: 0, hl: 2.15, hw: 0.9, color });
    sp.cars.push(mk(-(g + 2.15), '#c9ccd1'), mk(g + 2.15, COLS[(Math.random() * 5) | 0]));   // the grey car is the one you pass first ("après la voiture grise")
    if (Math.random() < 0.6) sp.cars.push(Math.random() < 0.5 ? mk(g + 4.3 + 0.9 + 2.15, col()) : mk(-(g + 4.3 + 0.9 + 2.15), col()));
    const x0 = Math.min(...sp.cars.map(c => c.x)) - 5, x1 = Math.max(...sp.cars.map(c => c.x)) + 5; sp.x0 = x0; sp.x1 = x1;
    quad(sp, x0, x1, 2.5, KERB, '#4b4e53', 1); quad(sp, x0, x1, STRIP - 0.07, STRIP + 0.07, '#e9e9e4', 2);   // asphalt from the lane to the kerb (narrow lanes: the street widens here) + the white edge line of the parking strip
    quad(sp, x0, x1, KERB, KERB + 1.7, '#a8a7a0', 1); kerb(sp, x0, x1, KERB);                                   // pavement + raised kerb
    for (const x of [-g - 4.6, -g - 0.15, g + 0.15, g + 4.6]) quad(sp, x - 0.07, x + 0.07, STRIP, STRIP + 1.1, '#e9e9e4', 2);   // short ticks between the places
    // ambient parked cars of traffic.js that would stand in the spot
    try { const Z = T && T._amb && T._amb.zones; if (Z && Z.parked) Z.parked = Z.parked.filter(q => { const hit = Math.abs(q.d - d0) < 45; if (hit && q.a) q.a.remove(); return !hit; }); } catch (e) {}
    return sp; }
  // can a créneau be asked at d? straight village street, nothing that needs attention within 40 m
  function suitable(r, d) { const lim = SIM.limitAt(d, r) || 50; if (lim > 50 || (SIM.limitAt(d - 60, r) || 50) > 50 || (SIM.limitAt(d + 60, r) || 50) > 50) return false;
    if (SIM.onBridge(d, r) || SIM.onBridge(d - 30, r) || SIM.onBridge(d + 30, r)) return false;
    const h0 = SIM.headingAt(d, r); for (const o of [-45, -30, -15, 15, 30, 45]) if (Math.abs(angd(SIM.headingAt(d + o, r), h0)) > 3.5) return false;
    if (r.steps.some(s => Math.abs(s.d - d) < 60)) return false;
    if ((r.labels || []).some(l => /crossing|junction|stop|give_way|bus|priority|roundabout|school|signals/.test(l.kind) && Math.abs(l.d - d) < 45)) return false;
    try { const W = window.ROADWORKS; if (W && W.zones && W.zones.some(z => d > (z.a ?? 1e9) - 150 && d < (z.limEnd ?? z.b ?? -1e9) + 60)) return false; } catch (e) {}
    return true; }
  // candidates anywhere between 12 % and 88 % of the route; the ones deep inside a 30 / 50 zone (a village, not its edge) win, and one of those is drawn at random
  function pickParallel(r) { const c = [], slow = d => d > 0 && d < r._len && (SIM.limitAt(d, r) || 50) <= 50;
    for (let d = Math.max(200, r._len * 0.12); d < Math.min(r._len - 200, r._len * 0.88); d += 20) if (suitable(r, d)) { let depth = 0; while (depth < 400 && slow(d - depth - 20) && slow(d + depth + 20)) depth += 20; c.push({ d, depth }); }
    // parking-spots.json: places checked offline against OSM (no building, wall, side road or driveway where the cars and the kerb go); houses nearby = a village street
    const pre = ((CAND && CAND[r.id]) || []).filter(x => suitable(r, x.d)); if (pre.length) { const vil = pre.filter(x => x.houses >= 2), use = vil.length ? vil : pre; return use[(Math.random() * use.length) | 0].d; }
    if (!c.length) return null; const best = Math.max(...c.map(x => x.depth)), top = c.filter(x => x.depth >= Math.min(best, Math.max(140, best * 0.6)));
    return top[(Math.random() * top.length) | 0].d; }
  function makeBay(def) { const sp = frame('bay', def.lon, def.lat, def.hdg), n = sp.n = def.n || 8, x0 = sp.x0 = -n * BW / 2; sp.name = def.name;
    sp.free = 2 + ((Math.random() * (n - 4)) | 0); sp.xb = x0 + (sp.free + 0.5) * BW; sp.occ = [];
    for (let i = 0; i < n; i++) { const occ = i !== sp.free && (Math.abs(i - sp.free) === 1 || Math.random() < 0.65); sp.occ.push(occ);
      if (occ) sp.cars.push({ x: x0 + (i + 0.5) * BW + rnd(-0.1, 0.1), y: 2.5 + rnd(-0.15, 0.2), th: Math.random() < 0.5 ? 90 : -90, hl: 2.15, hw: 0.9, color: col(), bay: i }); }
    quad(sp, x0 - 9, -x0 + 9, -8.5, BD + 0.6, '#4b4e53', 1);
    for (let i = 0; i <= n; i++) quad(sp, x0 + i * BW - 0.075, x0 + i * BW + 0.075, 0, BD, '#f1f1ec', 2);
    quad(sp, x0, -x0, BD - 0.075, BD + 0.075, '#f1f1ec', 2); kerb(sp, x0 - 1, -x0 + 1, BD + 0.6);
    try { SIM.sampleHeights([C.Cartographic.fromDegrees(sp.lon, sp.lat)]).then(a => { if (a[0] && a[0].height != null) sp.h0 = a[0].height; }).catch(() => {}); } catch (e) {}   // ground height for the first moments after the jump (tiles still loading)
    return sp; }
  // bay: until the terrain tile under the car is loaded, core would put the camera at its 450 m fallback: give it the sampled height
  let baseProv = null, wrapProv = null;
  function wrapPose(on) { if (on) { if (wrapProv || !bay) return; baseProv = SIM.poseProvider; if (!baseProv) return;
      wrapProv = dt => { const p = baseProv(dt); if (p && p.height == null && bay.h0 != null && viewer.scene.globe.getHeight(C.Cartographic.fromDegrees(p.lon, p.lat)) == null) p.height = bay.h0 + (S.eye || 1.22); return p; }; SIM.setPoseProvider(wrapProv); }
    else { if (wrapProv && SIM.poseProvider === wrapProv) SIM.setPoseProvider(baseProv); wrapProv = baseProv = null; } }

  // ---------------- voice + toasts ----------------
  const said = {}; let lastSay = -1e9;
  function say(cat, force) { const arr = LINES && LINES[cat]; if (!arr || !arr.length || !window.VOICE_FR) return; let on = true; try { on = JSON.parse(localStorage.getItem('3d:examiner') ?? 'true'); } catch (e) {}
    if (!on || (!force && (now - lastSay < 1.6 || now - (said[cat] ?? -1e9) < 5))) return; said[cat] = now; lastSay = now;
    try { VOICE_FR.say(arr[(Math.random() * arr.length) | 0], true); } catch (e) {} }
  // every toast starts with 🅿: examiner.js leaves those alone (this module speaks its own lines); 💥 = crash sound in audio.js
  function note(kind, msg, cat, ms = 3800) { if (ex) { if (kind === 'fault') { if (!ex.auto || /Contact|Trottoir|bordure/.test(msg)) ex.faults.push(msg); } else if (kind === 'warn') ex.warns.push(msg); }
    SIM.toast('🅿 ' + (kind === 'warn' ? '⚠ ' : '') + msg, kind === 'fault' ? 's3' : kind === 'ok' ? 'ok' : '', ms); if (cat) say(cat, kind === 'fault' || kind === 'ok'); renderPanel(); }

  // ---------------- start / stop ----------------
  const carOf = () => F._car;
  function place(sp, x, y, th = 0) { const car = carOf(), [lon, lat] = toLonLat(sp, x, y); car.lon = lon; car.lat = lat; car.h = ((sp.hdg + th) % 360 + 360) % 360; car.v = 0; car.steer = 0; car.gear = 'D'; S.v = 0; F._sync(); }
  function startPose(e) { const sp = e.sp; if (sp.type === 'bay') place(sp, sp.x0 - 16, -2.6, 0); else { S.d = Math.max(0, sp.d0 - 38); S.v = 0; F._snap(S.d); } }   // créneau: S.d jump = freedrive snaps into the lane there
  function fresh(e) { releaseHeld(e); Object.assign(e, { phase: 'approach', t0: now, corr: 0, dir: 0, reversed: false, faults: [], warns: [], blind: 0, blindFault: false, sigRight: false, stillT: 0, safe: null,
      hitT: {}, touch: false, held: [], heldOnc: [], ap: null, res: null, lockSaid: false, nagT: -1e9, passT: 0, passers: [], judged: false, turnChecked: false, okT: 0 }); for (const k in look) look[k] = -1e9; return e; }
  function start(type, opt = {}) {
    if (ex) abort('restart'); const sp = type === 'bay' ? bay : par;
    if (!S.r || S.loading || S.paused || S.mode !== 'drive') return false;
    if (!sp) { SIM.toast(type === 'bay' ? '🅿 The parking bays are not ready yet' : '🅿 No straight village street for a créneau on this route: try another route', '', 3000); return false; }
    const wasFree = F.active, wasAuto = !!S.auto || now - lastAutoT < 1.5, dPrev = S.d; spawnCars(sp); reground(sp);
    S.auto = false; if (opt.jump && type !== 'bay') { S.d = Math.max(0, sp.d0 - 45); S.v = 0; }
    if (!F.active) F.toggle(true); else if (opt.jump && type !== 'bay') F._snap(S.d); if (!F.active) return false;
    ex = fresh({ sp, type, wasFree, wasAuto, dPrev: type === 'bay' ? dPrev : null, auto: false, demand: !!opt.jump });
    PK = F.parking = { precise: type === 'bay', vCmd: null, steerCmd: null, after }; S.lookMax = 175;
    if (type === 'bay') { startPose(ex); S.look = 0; wrapPose(true); }
    if (type === 'parallel') { sp.done = true; SIM.toast('🅿 Créneau: stop next to the car in FRONT of the gap, then reverse in · free steering: A / D wheel, S again = reverse · Space = demo', 'ok', 6500); say('park_parallel', true); }
    else { bayDone = true; SIM.toast('🅿 Marche arrière en case: reverse into the free bay on the right · A / D wheel, S again = reverse · Space = demo', 'ok', 6500); say('park_bay', true); }
    if (wasAuto || opt.demo) setAuto(true);
    renderHud(true); renderPanel(); return true; }
  function cleanup() { wrapPose(false); releaseHeld(ex); if (PK) { PK.vCmd = PK.steerCmd = null; } if (F) F.parking = null; PK = null; S.lookMax = 0; if (T) for (const a of T.actors) if (a.tag === 'parkpass' && ex && ex.type === 'bay') a.remove(); }
  function finish(label) { const e = ex; if (!e) return; const r = e.res || {}; cleanup(); ex = null;
    const row = { type: e.type, auto: e.autoUsed || false, ok: !!e.res && !e.faults.length, parked: !!e.res, label: label || '', corr: e.corr, kerb: r.kerb, ang: r.ang, margin: r.margin, time: Math.round((e.res ? e.res.t : now) - e.t0), faults: e.faults.slice(), warns: e.warns.slice() };
    P.results.push(row); if (P.results.length > 12) P.results.shift();
    if (e.auto || e.wasAuto) { S.look = 0; if (window.SIGNALS) SIGNALS.set(null); }
    if (e.dPrev != null) { S.d = e.dPrev; S.v = 0; S.look = 0; if (F.active) { if (e.wasFree) F._snap(S.d); else F.toggle(false); } }   // bay: back to where you were on the route
    else if (F.active && !e.wasFree) F.toggle(false);
    if (e.wasAuto && e.dPrev == null) S.auto = true;
    renderHud(true); renderPanel(); return row; }
  function abort(why) { if (!ex) return; if (why !== 'restart') SIM.toast('🅿 Parking exercise stopped', '', 1800); finish('abandonné'); }
  function setAuto(on) { if (!ex) return; if (on) { ex.autoUsed = true; if (ex.phase !== 'approach' && ex.phase !== 'exit') { const a = ex.autoUsed; fresh(ex); ex.autoUsed = a; startPose(ex); }
      ex.auto = true; ex.ap = { k: ex.phase === 'exit' ? 6 : 0, t: 0 }; SIM.toast('🅿 Demo: watch the reference points, the looks and the signals · W / S = take over', 'ok', 3500); }
    else { ex.auto = false; S.auto = false; if (PK) PK.vCmd = PK.steerCmd = null; SIM.toast('🅿 Your turn', '', 1500); } renderHud(true); }

  // ---------------- judging ----------------
  function evaluate(sp, L) { const cs = corners(L), xs = cs.map(c => c[0]), ys = cs.map(c => c[1]), E = { ok: false, in: false, why: null, cat: null };
    if (sp.type === 'parallel') { const g = sp.g, ws = wheels(L); E.kerb = KERB - Math.max(ws[1][1], ws[2][1]); E.ang = Math.abs(L.th); E.front = g - Math.max(...xs); E.rear = Math.min(...xs) + g;
      E.in = Math.abs(L.x) < g && L.y > 3.6;
      if (E.front < 0.3 || E.rear < 0.3) { E.why = `too close to the car ${E.front < E.rear ? 'in front' : 'behind'} (${Math.round(Math.max(0, Math.min(E.front, E.rear)) * 100)} cm)`; E.cat = 'park_fix'; }
      else if (E.ang > 5) { E.why = `not parallel to the kerb (${E.ang.toFixed(0)}°)`; E.cat = 'park_straight'; }
      else if (E.kerb > 0.4) { E.why = `too far from the kerb (${Math.round(E.kerb * 100)} cm, max 40)`; E.cat = 'park_far'; }
      E.margin = Math.min(E.front, E.rear); }
    else { const i = Math.floor((L.x - sp.x0) / BW), bx = sp.x0 + (i + 0.5) * BW; E.bay = i; E.in = i >= 0 && i < sp.n && !sp.occ[i] && L.y > 0.8 && L.y < BD;
      E.ang = Math.min(Math.abs(angd(L.th, -90)), Math.abs(angd(L.th, 90))); E.margin = Math.min(Math.min(...xs) - (bx - BW / 2), (bx + BW / 2) - Math.max(...xs)); E.rearOver = Math.max(...ys) - BD; E.frontOut = -Math.min(...ys);
      if (E.frontOut > 0.3) { E.why = `the front sticks out of the bay (${Math.round(E.frontOut * 100)} cm)`; E.cat = 'park_deeper'; }
      else if (E.rearOver > 0) { E.why = `the rear is over the back line (${Math.round(E.rearOver * 100)} cm)`; E.cat = 'park_fix'; }
      else if (E.margin < 0.05) { E.why = 'on the side line of the bay'; E.cat = 'park_line'; }
      else if (E.ang > 5) { E.why = `not straight in the bay (${E.ang.toFixed(0)}°)`; E.cat = 'park_straight'; } }
    E.ok = E.in && !E.why; return E; }
  // contact with the kerb and the parked cars: called by freedrive right after the car moved (may put it back and stop it)
  function after(car) { if (!ex) return; const sp = ex.sp, L = poseOf(sp, car); let hit = null, obst = null;
    if (sp.type === 'parallel') { if (L.x > sp.x0 - 2 && L.x < sp.x1 + 2 && wheels(L).some(w => w[1] >= KERB)) hit = 'kerb'; }
    else if (corners(L).some(c => c[1] >= BD + 0.6)) hit = 'kerb';
    if (!hit) for (const c of sp.cars) if (Math.abs(c.x - L.x) < 6 && Math.abs(c.y - L.y) < 6 && sep(L, c) <= 0) { hit = 'car'; obst = c; break; }
    if (!hit) { ex.safe = { lon: car.lon, lat: car.lat, h: car.h }; if (ex.touch) { let free = true; for (const c of sp.cars) if (Math.abs(c.x - L.x) < 6 && Math.abs(c.y - L.y) < 6 && sep(L, c) < 0.12) free = false; if (free) ex.touch = false; } return; }
    const v = Math.abs(car.v); if (ex.safe) { car.lon = ex.safe.lon; car.lat = ex.safe.lat; car.h = ex.safe.h; } car.v = 0;
    const key = hit + (obst ? sp.cars.indexOf(obst) : ''); if (hit === 'car') { if (ex.touch) return; ex.touch = true; } else { if (now - (ex.hitT[key] ?? -1e9) < 4) return; ex.hitT[key] = now; }
    if (ex.auto) { ex.ap = { k: 99, t: 0 }; }
    if (hit === 'car') note('fault', '💥 Contact avec une voiture : éliminatoire (you touched the parked car)', 'park_car_fault', 5000);
    else if (v < 2 / 3.6) note('warn', sp.type === 'bay' ? 'Bordure touchée au pas (kerb touched lightly)' : 'Trottoir touché au pas (wheel against the kerb, lightly)', 'park_kerb_warn');
    else note('fault', sp.type === 'bay' ? 'Bordure touchée (you hit the kerb behind the bay)' : 'Trottoir touché (the wheel hit the kerb)', 'park_kerb_fault', 4500); }
  // traffic coming from behind / along the aisle: seconds until it is level with the learner (Infinity = nothing coming)
  function gapS(e, L) { let best = Infinity; if (!T) return best; const sp = e.sp;
    for (const a of T.actors) { if (a.removed || a.tag === 'parking' || a.kind === 'ped' || !(a._v > 0.8)) continue;
      if (sp.type === 'parallel' && a.P && a.P.route === sp.r) {   // vehicles on the route: measured in route metres (the street may bend behind the spot)
        if (a.P.dir <= 0 || Math.abs(a.P.side - SIM.laneAt(sp.d0, sp.r)) > 1.7) continue; const al = sp.d0 + L.x - a.d - (a.hl || 2.2) - CAR.hl; if (al < -9 || al > 200) continue; best = Math.min(best, Math.max(0, al) / a._v); continue; }
      const q = a.lonlat, [ax, ay] = toLocal(sp, q[0], q[1]), fwd = a.hx * sp.sh + a.hy * sp.ch;
      if (sp.type === 'parallel') { if (fwd < 0.7 || ay < 0 || ay > STRIP) continue; } else if (Math.abs(fwd) < 0.7 || ay > 0 || ay < -7) continue;
      const along = (L.x - ax) * Math.sign(fwd) - (a.hl || 2.2) - CAR.hl; if (along < -9) continue; best = Math.min(best, Math.max(0, along) / a._v); }
    return best; }
  function passers(e, dt) { if (!T) return; e.passT -= dt; if (e.passT > 0) return; const K = window.SETTINGS ? SETTINGS.trafficK : 1, sp = e.sp; e.passT = rnd(5, 10) / Math.min(3, Math.sqrt(K) * 1.2);
    try { if (sp.type === 'parallel') { const r = sp.r, v = Math.min(12.5, (SIM.limitAt(sp.d0, r) || 50) / 3.6 * 0.85);
        if (!T.actors.some(a => !a.removed && a.P && a.P.route === r && a.P.dir > 0 && a.d > sp.d0 - 150 && a.d < sp.d0 - 60))
          T.spawn({ kind: Math.random() < 0.85 ? 'car' : 'van', path: { route: r, from: Math.max(5, sp.d0 - 110), to: Math.min(r._len - 5, sp.d0 + 320), side: SIM.laneAt(sp.d0, r) }, speed: v, v0: v, tag: 'parkpass', atEnd: 'remove' }); }
      else { const rev = Math.random() < 0.4, a = [sp.x0 - 42, -2.9], b = [-sp.x0 + 38, -2.9]; const pa = toLonLat(sp, ...(rev ? b : a)), pb = toLonLat(sp, ...(rev ? a : b));
        T.spawn({ kind: 'car', path: [pa, pb], speed: 4.5, v0: 4.5, tag: 'parkpass', atEnd: 'remove' }); } } catch (err) { console.warn('parking: passer', err); } }

  // créneau: the vehicles behind wait ~10 m back while you manoeuvre in the lane (they see the indicator and the reversing lights) and drive on once you are in the place
  function holdFollowers(e, L) { if (!T) return; const sp = e.sp, lane = SIM.laneAt(sp.d0, sp.r);
    if (P.offLane) { releaseHeld(e); return; }
    const myD = sp.d0 + L.x, noseOut = L.th < -10 || Math.min(...corners(L).map(c => c[1])) < 0.6;   // the nose swings into the other lane: oncoming drivers wait for you (as they do for someone parking)
    if (!noseOut && e.heldOnc.length) { for (const a of e.heldOnc) { a._pkHold = false; if (!a.removed) try { a.go(); } catch (err) {} } e.heldOnc.length = 0; }
    if (noseOut) for (const a of T.actors) { if (a.removed || a._pkHold || a.kind === 'ped' || !a.P || a.P.route !== sp.r || a.P.dir >= 0 || typeof a.stopIn !== 'function') continue; const gap = a.d - myD - (a.hl || 2.2) - 3;
      if (gap < -1 || gap > 90 || a.P.side > 0.5) continue; a.stopIn(Math.max(0, gap - 8)); a._pkHold = true; e.heldOnc.push(a); }
    for (const a of T.actors) { if (a.removed || a._pkHold || a.kind === 'ped' || !a.P || a.P.route !== sp.r || a.P.dir <= 0 || typeof a.stopIn !== 'function') continue; const q = a.lonlat, [ax, ay] = toLocal(sp, q[0], q[1]);
      if (ax > L.x - 2 || ax < L.x - 70 || Math.abs(ay - lane) > 1.6) continue; a.stopIn(Math.max(0, L.x - 13 - ax - (a.hl || 2.2))); a._pkHold = true; e.held.push(a); } }
  function releaseHeld(e) { if (!e || !e.held) return; for (const a of [...e.held, ...(e.heldOnc || [])]) { a._pkHold = false; if (!a.removed) try { a.go(); } catch (err) {} } e.held.length = 0; if (e.heldOnc) e.heldOnc.length = 0; }
  // seconds until an oncoming vehicle reaches the car (the nose swings into the other lane while you reverse in)
  function oncomingS(e, L) { let best = Infinity; if (!T) return best; const sp = e.sp; for (const a of T.actors) { if (a.removed || a.kind === 'ped' || !(a._v > 1)) continue; const q = a.lonlat, [ax, ay] = toLocal(sp, q[0], q[1]);
      if (a.P && a.P.route === sp.r) { if (a.P.dir >= 0) continue; const g = a.d - (sp.d0 + L.x) - 4; if (g > -4 && g < 300) best = Math.min(best, Math.max(0, g) / a._v); continue; }
      if (a.hx * sp.sh + a.hy * sp.ch > -0.7 || ay > 1.2 || ay < -5 || ax < L.x - 4) continue; best = Math.min(best, (ax - L.x) / a._v); } return best; }
  function looks() { const l = S.look || 0; if (Math.abs(l) >= 120) look.back = now; if (l <= -100) look.shL = now; if (l >= 100) look.shR = now; if (l <= -35 && l > -100) look.mL = now; if (l >= 35 && l < 100) look.mR = now; }
  const rearMirror = () => { const CK = window.COCKPIT, t = CK && CK.lastGlance && CK.lastGlance.rear; return !!t && performance.now() - t < 1500; };

  function tickEx(dt) { const e = ex, sp = e.sp, car = carOf(), L = poseOf(sp, car), v = car.v, sp0 = Math.abs(v); e.L = L;
    if (Math.hypot(L.x, L.y) > 170) { abort(); return; }   // jumped away (N / B / J / map click)
    looks(); if (e.auto && (S.keys.w || S.keys.s)) setAuto(false);
    if (S.signal === 'right' && e.phase === 'approach') e.sigRight = true;
    const dir = v > 0.12 ? 1 : v < -0.12 ? -1 : 0, near = sp.type === 'parallel' ? L.x > -sp.g - 4 : L.x > sp.xb - 9;
    if (e.phase === 'approach') {
      if (!PK.precise && L.x > -26 && sp0 < 3.4) PK.precise = true;
      if (sp.type === 'parallel' && L.x > sp.g + 40) { note('fault', 'Place dépassée (you drove past the parking space)', 'park_missed'); finish('manqué'); return; }
      if (near && (sp0 < 0.05 || dir < 0)) { e.phase = 'manoeuvre'; PK.precise = true; } }
    if (e.phase === 'manoeuvre') {
      if (dir && dir !== e.dir) {
        if (!e.reversed) { if (dir < 0) { e.reversed = true;
            if (sp.type === 'parallel' && !e.sigRight && !e.auto) note('fault', 'Pas de clignotant à droite avant de vous arrêter pour le créneau (no right signal)', 'park_signal');
            else if (now - Math.max(look.back, look.shL, look.shR) > 4 && !rearMirror() && !e.auto) note('warn', 'Regardez autour de vous avant de reculer (look around before you reverse)', 'park_look'); } }
        else { e.corr++; if (e.corr === 4 && !e.auto) note('fault', 'Trop de corrections : 3 au maximum (too many changes of direction)', 'park_many'); }
        e.dir = dir; }
      if (dir < 0) {   // reversing: the head must be turned back (or at least the rear mirror used)
        if (now - look.back < 3 || rearMirror()) { if (now - look.back < 3) e.blind = Math.max(0, e.blind - sp0 * dt * 0.5); } else e.blind += sp0 * dt;
        if (e.blind > 0.6 && !e.auto) { if (e.blind > 2.5 && !e.blindFault) { e.blindFault = true; note('fault', 'Marche arrière sans regarder derrière (reversing without looking back: turn your head with the mouse)', 'park_look'); }
          else if (now - (said.park_look ?? -1e9) > 6) { say('park_look'); if (!e.blindFault) SIM.toast('🅿 ⚠ Regardez derrière vous ! (turn your head: mouse, beyond 120°)', '', 2200); } } }
      if (sp.type === 'parallel') { holdFollowers(e, L);
        if (dir < 0 && !e.auto && L.th < -6 && L.th > -40 && oncomingS(e, L) < 5 && now - (said.park_traffic ?? -1e9) > 8) { say('park_traffic'); SIM.toast('🅿 ⚠ Oncoming traffic: your nose swings into the other lane — wait', '', 2500); } }
      coach(e, L, dir, sp0);
      // parked? standing still after at least one reverse
      if (sp0 < 0.03 && e.reversed) { e.stillT += dt; const E = e.E = evaluate(sp, L);
        if (E.ok && e.stillT > 1.0) { parked(e, E); }
        else if (E.in && !E.ok && e.stillT > 2.5 && now - e.nagT > 9 && !e.auto) { e.nagT = now; SIM.toast('🅿 ⚠ Pas encore : ' + E.why + ' — corrigez', '', 3800); say(E.cat || 'park_fix', true); }
      } else e.stillT = 0; }
    else if (e.phase === 'exit') exitPhase(e, L, dir, dt);
    else if (e.phase === 'leaving') { const done = sp.type === 'parallel' ? (Math.abs(L.y - (SIM.laneAt(sp.d0, sp.r) + 0.3)) < 1.3 && Math.abs(L.th) < 12) || L.x > sp.g + 30
        : (L.y < -1 && L.y > -6 && Math.min(Math.abs(L.th), 180 - Math.abs(L.th)) < 20) || Math.hypot(L.x - sp.xb, L.y) > 28;
      if (sp.type === 'bay' && !e.turnChecked && Math.abs(angd(L.th, -90)) > 30 && Math.abs(angd(L.th, -90)) < 150) { e.turnChecked = true; const side = angd(L.th, -90) > 0 ? 'right' : 'left';
        if (e.exitSig && e.exitSig !== side && !e.auto) note('fault', `Mauvais clignotant : vous tournez à ${side === 'right' ? 'droite' : 'gauche'} (wrong indicator)`, 'park_exit_signal'); }
      if (done) { const row = finish(); if (row) SIM.toast(`🅿 ${row.ok ? '✓' : '✗'} ${row.type === 'bay' ? 'Marche arrière en case' : 'Créneau'} · ${row.corr} correction${row.corr === 1 ? '' : 's'} · ${row.faults.length ? row.faults.length + ' fault(s)' : 'no fault'}${row.auto ? ' (demo)' : ''}`, row.ok ? 'ok' : '', 4500); return; } }
    if (e.auto) try { autopilot(e, L, dt); } catch (err) { console.error(err); }
  }
  function parked(e, E) { const sp = e.sp; e.phase = 'exit'; releaseHeld(e); e.res = { kerb: E.kerb, ang: E.ang, margin: E.margin, t: now }; e.passT = rnd(1.2, 3); e.exitT = now; e.dir = 0;
    const ideal = sp.type === 'parallel' ? E.kerb >= 0.1 && E.kerb <= 0.3 : E.margin >= 0.2;
    note('ok', sp.type === 'parallel' ? `C'est bon : ${Math.round(E.kerb * 100)} cm from the kerb${ideal ? '' : ' (aim for 10–30)'}, ${E.ang.toFixed(0)}°, ${e.corr} correction${e.corr === 1 ? '' : 's'}. Now leave: signal LEFT (Q), mirror, left shoulder, wait for a gap`
      : `C'est bon : ${Math.round(E.margin * 100)} cm to the line${ideal ? '' : ' (aim for 20+)'}, ${E.ang.toFixed(0)}°, ${e.corr} correction${e.corr === 1 ? '' : 's'}. Now leave: signal, look left and right, wait for a gap`, 'park_ok', 7000); }
  function exitPhase(e, L, dir, dt) { const sp = e.sp; passers(e, dt); const cs = corners(L);
    const out = sp.type === 'parallel' ? Math.min(cs[0][1], cs[3][1]) < STRIP - 0.1 : Math.min(...cs.map(c => c[1])) < -0.4;
    if (!out || e.judged) return; e.judged = true; e.phase = 'leaving'; e.exitSig = S.signal; const bad = [];
    if (e.auto) { note('ok', 'Sortie : clignotant, rétroviseur, angle mort, créneau dans le trafic (demo)', null, 3000); return; }
    if (sp.type === 'parallel') { if (S.signal !== 'left') bad.push(['Pas de clignotant à gauche en sortant de la place (no left signal)', 'park_exit_signal']);
      if (now - look.shL > 4) bad.push(["Pas de contrôle de l'angle mort à gauche avant de sortir (no left shoulder check)", 'park_exit_look']);
      else if (now - Math.max(look.mL, look.shL) > 6 && !rearMirror()) e.warns.push('mirror'); }
    else { if (!S.signal) bad.push(['Pas de clignotant en sortant de la case (no signal)', 'park_exit_signal']);
      if (now - Math.max(look.mL, look.shL) > 5 || now - Math.max(look.mR, look.shR) > 5) bad.push(['Sortie de la case sans regarder à gauche et à droite (look both ways)', 'park_exit_look']); }
    const gs = gapS(e, L); if (gs < 3) bad.unshift([`Vous coupez la route ! (a vehicle was ${gs.toFixed(1)} s away: wait for a gap of 3 s)`, 'park_cut']);
    if (!bad.length) note('ok', 'Sortie correcte : clignotant, regards, créneau suffisant', 'park_exit_ok', 3000);
    else { for (const b of bad.slice(1)) e.faults.push(b[0]); note('fault', bad[0][0] + (bad.length > 1 ? ` (+${bad.length - 1})` : ''), bad[0][1], 5000); } }
  // live remarks of the examiner while you manoeuvre
  function coach(e, L, dir, sp0) { const sp = e.sp; if (e.auto) return; let clr = Infinity; for (const c of sp.cars) if (Math.abs(c.x - L.x) < 7 && Math.abs(c.y - L.y) < 7) clr = Math.min(clr, sep(L, c)); e.clr = clr;
    if (dir && clr < 0.15) return say('park_stop'); if (dir && clr < 0.35) return say('park_car_warn');
    if (sp0 > 6.5 / 3.6) return say('park_slow');
    const cs = corners(L), xs = cs.map(c => c[0]), ys = cs.map(c => c[1]), ra = axle(L);
    if (sp.type === 'parallel') { const ws = wheels(L), kd = KERB - Math.max(ws[1][1], ws[2][1]);
      if (dir < 0 && kd < 0.15 && L.th < -4) return say('park_kerb_warn');
      if (dir < 0 && !e.lockSaid && e.corr === 0 && L.th > -6 && L.y < 3.3 && ra[0] < sp.g + 0.9 && ra[0] > sp.g - 0.6 && carOf().steer < 0.5) { e.lockSaid = true; return say('park_lock'); }
      if (dir < 0 && Math.abs(L.th) < 6 && L.y > 3.9 && Math.min(...xs) + sp.g > 1.3) return say('park_more'); }
    else { const inLat = Math.abs(L.x - sp.xb) < 0.6 && Math.abs(angd(L.th, -90)) < 8;
      if (dir < 0 && inLat && Math.max(...ys) > BD - 0.45) return say('park_stop');
      if (dir < 0 && inLat && Math.min(...ys) < -0.3 && Math.max(...ys) > 1.5) return say('park_more'); } }

  // ---------------- demo autopilot: textbook manoeuvres from reference points (dry steering, two arcs at full lock) ----------------
  const sig = s => { if (window.SIGNALS && S.signal !== s) SIGNALS.set(s); };
  function follow(L, yRef) { const ra = axle(L), des = clamp((yRef - ra[1]) * 9, -16, 16); return clamp((des - L.th) / 9, -1, 1); }
  const vTo = (dist, vmax) => dist <= 0.03 ? 0 : Math.min(vmax, Math.sqrt(2 * 0.7 * dist) + 0.08);
  function autopilot(e, L, dt) { const sp = e.sp, a = e.ap, car = carOf(), ra = axle(L), still = Math.abs(car.v) < 0.02, next = k => { a.k = k ?? a.k + 1; a.t = 0; }; a.t += dt;
    const set = (v, st) => { PK.vCmd = v; PK.steerCmd = st; };
    if (a.k === 99) { set(0, 0); if (a.t > 1.5) setAuto(false); return; }
    if (e.phase === 'exit' && (a.k < 6 || a.k === 50)) next(6);
    if (sp.type === 'parallel') { const g = sp.g, yF = KERB - 0.2 - 0.9, xF = -g + 0.42 + CAR.hl - CAR.ax;   // rear axle after the two arcs: 20 cm from the kerb, ~40 cm in front of the car behind
      switch (a.k) {
        case 0: { if (L.x > -30) sig('right'); const al = Math.acos(clamp(1 - (yF - ra[1]) / (2 * RMIN), -1, 1)), xs = xF + 2 * RMIN * Math.sin(al), dist = xs - ra[0];   // stop with the rear bumper level with the rear bumper of the car in front
          const far = L.x < -20; S.auto = far;   // far from the spot: freedrive's own lane-following steering (the street may bend before the straight)
          set(vTo(dist, far ? 5 : 2.2), far ? null : follow(L, 2.1)); if (dist < 0.04 && still) { a.al = al * deg; next(); } break; }
        case 1: set(0, 1); S.look = a.t < 0.8 ? -110 : a.t < 1.6 ? 125 : 155; if (a.t > 2 && car.steer > 0.985 && oncomingS(e, L) > 10) { a.al = Math.acos(clamp(1 - (yF - ra[1]) / (2 * RMIN), -1, 1)) * deg; next(); } break;   // look around, full right lock
        case 2: S.look = 155; set(L.th < -a.al + 7 ? -0.28 : -0.8, 1); if (L.th <= -a.al + 0.15) next(); break;                          // reverse until ~45°…
        case 3: set(0, -1); S.look = a.t < 0.7 ? 25 : 155; if (still && car.steer < -0.985 && a.t > 0.9) next(); break;                    // …stop, full left lock (watch the front corner)
        case 4: S.look = 155; set(L.th > -7 ? -0.25 : -0.7, -1); if (L.th >= -0.25) next(); break;                                          // reverse until parallel
        case 5: S.look = a.t < 0.6 ? 155 : 0; if (a.t < 0.8) set(0, 0); else set(vTo(-L.x, 0.6), clamp(-L.th / 6, -0.4, 0.4)); break;   // straighten the wheels, move up to the middle
        case 6: sig('left'); S.look = 150; { const dist = L.x - (-g + 0.35 + CAR.hl); set(a.t < 1.5 ? 0 : -vTo(dist, 0.5), 0); if (a.t > 1.5 && dist < 0.04 && still) next(); } break;   // leave: back up first
        case 7: set(0, -1); S.look = a.t < 0.9 ? -50 : -115; if (a.t > 1.9 && car.steer < -0.985 && gapS(e, L) > 5.5) next(); break;       // signal left, mirror, shoulder, wait for a gap
        case 8: S.look = a.t < 0.5 ? -115 : a.t < 1.2 ? -45 : 0; if (L.th > -27 && !a.out) set(1.1, -1); else { a.out = true; const lane = SIM.laneAt(sp.d0, sp.r) + 0.3, des = -clamp((L.y - lane) * 22, -8, 30); set(2.2, clamp((des - L.th) / 10, -1, 1)); } break;
      } }
    else { const xb = sp.xb, yA = -0.6;   // rear axle at the end of the reverse arc: 60 cm in front of the bay mouth, in line with the bay
      switch (a.k) {
        case 0: { if (L.x > xb - 16) sig('right'); const t1 = Math.acos(clamp((yA - ra[1] + RMIN) / (2 * RMIN), -1, 1)), xa = xb + RMIN - 2 * RMIN * Math.sin(t1), dist = xa - ra[0];   // drive along the row, stop level with the free bay
          set(vTo(dist, 2.2), follow(L, -2.3)); if (dist < 0.04 && still) next(); break; }
        case 1: set(0, -1); S.look = a.t < 0.8 ? -95 : 95; if (a.t > 1.6 && car.steer < -0.985) { a.t1 = Math.acos(clamp((yA - ra[1] + RMIN) / (2 * RMIN), -1, 1)) * deg; next(); } break;   // look around, full left lock
        case 2: S.look = 0; set(L.th < -a.t1 + 7 ? 0.28 : 0.8, -1); if (L.th <= -a.t1 + 0.15) next(); break;                                 // swing away from the bays to ~45°
        case 3: set(0, 1); S.look = a.t < 0.8 ? -110 : 150; if (still && car.steer > 0.985 && a.t > 1.6) next(); break;                      // stop, full right lock, look back
        case 4: S.look = L.th < -70 ? -150 : 150; set(L.th < -83 ? -0.25 : -0.75, 1); if (L.th <= -89.75) next(); break;                   // reverse into the bay until straight
        case 5: S.look = 160; { const tgt = BD - 0.35 - (CAR.hl - CAR.ax), d2 = tgt - ra[1], des = -90 + clamp((ra[0] - xb) * 20, -8, 8);
            set(a.t < 0.9 ? 0 : -vTo(d2, 0.6), a.t < 0.9 ? 0 : clamp(-(des - L.th) / 8, -0.6, 0.6)); if (d2 < 0.04 && still && a.t > 1) { S.look = 0; next(50); } } break;   // straight back to 35 cm from the back line
        case 50: set(0, 0); S.look = 0; break;
        case 6: sig('right'); set(0, 0); S.look = a.t < 0.9 ? -90 : 90; if (a.t > 1.8 && gapS(e, L) > 6) next(); break;                      // leave: signal, look left and right, wait for a gap
        case 7: S.look = a.t < 0.6 ? 90 : 0; { const dist = ra[1] - (-2.5 + RMIN); set(vTo(dist, 1.0), 0); if (dist < 0.04 && still) next(); } break;   // straight out until the turn-in point
        case 8: set(0, 1); if (car.steer > 0.985) next(); break;
        case 9: if (L.th < -4 && !a.out) set(L.th > -12 ? 0.4 : 1.0, 1); else { a.out = true; set(1.6, follow(L, -2.5)); } break;
      } } }

  // ---------------- per-frame ----------------
  function myPos() { if (F && F.active) return [F._car.lon, F._car.lat]; const cp = SIM.cameraPose && SIM.cameraPose(); return cp ? [cp.lon, cp.lat] : null; }
  function tick(dt) { if (!S || !S.r || S.loading) return; if (S.paused) return; now += dt; if (S.auto) lastAutoT = now;
    spotT -= dt; if (spotT <= 0) { spotT = 1; const q = myPos();
      for (const sp of [par, bay]) { if (!sp || !q) continue; const dd = SIM.dist(q, [sp.lon, sp.lat]); if (dd < 380 || sp === bay) { spawnCars(sp); if (dd < 260) reground(sp); } else if (dd > 520) for (const c of sp.cars) if (c.actor) { c.actor.remove(); c.actor = null; } } }
    if (ex) { if (!F.active || S.mode !== 'drive' || (ex.sp.r && ex.sp.r !== S.r)) { abort(); return; } tickEx(dt); renderHud(); drawAid(); prevD = S.d; return; }
    // triggers: the créneau when you reach the spot, the bay when you are back at the TCS
    const d = S.d, r = S.r;
    if (par && !par.done && par.r === r && d > par.d0 - 75 && d < par.d0 - 48 && d >= prevD && d - prevD < 6 && S.mode === 'drive') start('parallel');
    else if (bay && !bayDone && d >= r._len - 6 && prevD > r._len - 80 && S.v < 0.6 && S.mode === 'drive') start('bay');
    prevD = d; }

  // ---------------- HUD: phase + steering-angle indicator, optional top-down aid ----------------
  let hudEl, aidEl, ctx, lastHud = '';
  function makeHud() { const css = document.createElement('style');
    css.textContent = `#park{position:absolute;left:50%;transform:translateX(-50%);bottom:64px;z-index:10;padding:6px 12px;display:none;gap:12px;align-items:center;font-size:12px;color:#9aa3b2;background:rgba(15,17,21,.9);border:1px solid #2a2f3a;border-left:4px solid #4f8cff;border-radius:12px;pointer-events:none;white-space:nowrap}
#pkSkip{pointer-events:auto;cursor:pointer;font:700 13px system-ui;color:#e8eaed;background:#2b3038;border:1px solid #4f8cff;border-radius:8px;padding:7px 12px}#pkSkip:hover{background:#4f8cff}
#park b{color:#e8eaed}#park .pkBar{position:relative;width:150px;height:12px;border-radius:6px;background:#2b3038}#park .pkBar i{position:absolute;top:-3px;bottom:-3px;width:2px;left:50%;margin-left:-1px;background:#9aa3b2}
#park .pkBar u{position:absolute;top:1px;bottom:1px;width:10px;margin-left:-5px;border-radius:4px;background:#ffb020}#park .pkBar.lock u{background:#ff4d4f}#park .pkBar.zero u{background:#2ecc71}
#park .pkAng{min-width:150px;text-align:center;font-variant-numeric:tabular-nums}body.fly #park,body.fly #parkAid{display:none!important}
#parkAid{position:absolute;right:12px;top:52px;z-index:10;display:none;background:rgba(15,17,21,.92);border:1px solid #2a2f3a;border-radius:12px;padding:6px;pointer-events:none;color:#9aa3b2;font:600 11px system-ui;text-align:center}
#parkAid canvas{display:block;width:230px;height:230px}#setPanel .seg button[data-park]{flex:1 1 auto}`;
    document.head.appendChild(css);
    hudEl = document.createElement('div'); hudEl.id = 'park'; hudEl.innerHTML = '<div id="pkTxt"></div><div><div class="pkBar" id="pkBar"><i></i><u id="pkDot"></u></div><div class="pkAng" id="pkAng"></div></div><div id="pkR"></div><button id="pkSkip" type="button">Skip ▸</button>'; document.body.appendChild(hudEl);
    // a visible way out: the exercise is optional (the keyboard way is Shift+P / Shift+B again)
    hudEl.querySelector('#pkSkip').addEventListener('click', ev => { ev.stopPropagation(); ev.currentTarget.blur(); abort(); });
    aidEl = document.createElement('div'); aidEl.id = 'parkAid'; aidEl.innerHTML = '<canvas width="460" height="460"></canvas><div id="pkAidTxt"></div>aide (pas à l\'examen) · <kbd>Shift</kbd>+<kbd>T</kbd>'; document.body.appendChild(aidEl); ctx = aidEl.querySelector('canvas').getContext('2d');
    const help = $('#help'); if (help) help.insertAdjacentHTML('beforeend', '<br><kbd>Shift</kbd>+<kbd>P</kbd> créneau · <kbd>Shift</kbd>+<kbd>B</kbd> parking bay · <kbd>Shift</kbd>+<kbd>T</kbd> top-down aid'); }
  const PH = { approach: ['Approach', 'stop beside the car in front of the gap', 'drive along the row and stop just past the free bay'], manoeuvre: ['Manoeuvre', 'reverse in: look back, full lock, straighten', 'reverse in: look back, straight between the lines'],
    exit: ["C'est bon ✓", 'leave: signal left · mirror · left shoulder · gap', 'leave: signal · look left and right · gap'], leaving: ['Leaving', 'back into your lane', 'drive off along the aisle'] };
  function renderHud(force) { if (!hudEl) return; if (!ex) { if (hudEl.style.display !== 'none') hudEl.style.display = 'none'; if (aidEl) aidEl.style.display = 'none'; lastHud = ''; return; }
    const car = carOf(), e = ex, ph = PH[e.phase], st = car.steer, ang = Math.round(Math.abs(F.wheelAngle) / 10) * 10, key = [e.phase, e.auto, car.gear, e.corr, Math.round(st * 50), ang, e.faults.length].join('|');
    if (key === lastHud && !force) return; lastHud = key; hudEl.style.display = 'flex';
    $('#pkTxt').innerHTML = `<b>🅿 ${e.type === 'bay' ? 'Bay' : 'Créneau'}</b> · ${ph[0]}${e.auto ? ' (demo)' : ''}<br>${ph[e.type === 'bay' ? 2 : 1]}`;
    $('#pkDot').style.left = (50 + st * 46) + '%'; $('#pkBar').className = 'pkBar' + (Math.abs(st) > 0.97 ? ' lock' : Math.abs(st) < 0.03 ? ' zero' : '');
    $('#pkAng').innerHTML = Math.abs(st) < 0.03 ? '<b>wheels straight</b>' : `<b>${st < 0 ? '⟲ left' : 'right ⟳'}</b> ${ang}° · ${(ang / 360).toFixed(1)} turn${Math.abs(st) > 0.97 ? ' · <b>full lock</b>' : ''}`;
    $('#pkR').innerHTML = `<b>${car.gear === 'R' ? 'R' : 'D'}</b> · corrections <b style="color:${e.corr > 3 ? '#ff4d4f' : '#e8eaed'}">${e.corr}</b>/3${e.faults.length ? ` · <b style="color:#ff4d4f">✗ ${e.faults.length}</b>` : ''}<br><kbd>Space</kbd> demo · <kbd>Backspace</kbd> again`;
    const sk = $('#pkSkip'); if (sk) sk.title = `Skip this parking exercise (Shift+${e.type === 'bay' ? 'B' : 'P'})`; }
  function drawAid() { if (!aidEl) return; const on = P.aid && !!ex; if ((aidEl.style.display === 'block') !== on) aidEl.style.display = on ? 'block' : 'none'; if (!on) return;
    const e = ex, sp = e.sp, L = e.L || poseOf(sp, carOf()), k = 30, cx = sp.type === 'bay' ? sp.xb : 0, cy = sp.type === 'bay' ? 0.5 : 3.4, X = y => 230 + (y - cy) * k, Y = x => 230 - (x - cx) * k;
    ctx.fillStyle = '#3a3d42'; ctx.fillRect(0, 0, 460, 460);
    const box = (o, fill, stroke) => { const c = corners(o); ctx.beginPath(); c.forEach((p, i) => i ? ctx.lineTo(X(p[1]), Y(p[0])) : ctx.moveTo(X(p[1]), Y(p[0]))); ctx.closePath(); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); } };
    ctx.strokeStyle = '#f1f1ec'; ctx.lineWidth = 3;
    if (sp.type === 'parallel') { ctx.fillStyle = '#8f9296'; ctx.fillRect(X(KERB), 0, 460, 460); ctx.fillStyle = 'rgba(46,204,113,.25)'; ctx.fillRect(X(KERB - 0.3), Y(sp.g), 0.2 * k, sp.gap * k);
      ctx.setLineDash([8, 8]); ctx.beginPath(); ctx.moveTo(X(STRIP), 0); ctx.lineTo(X(STRIP), 460); ctx.stroke(); ctx.setLineDash([]); }
    else { for (let i = 0; i <= sp.n; i++) { const x = sp.x0 + i * BW; ctx.beginPath(); ctx.moveTo(X(0), Y(x)); ctx.lineTo(X(BD), Y(x)); ctx.stroke(); } ctx.beginPath(); ctx.moveTo(X(BD), Y(sp.x0)); ctx.lineTo(X(BD), Y(-sp.x0)); ctx.stroke();
      ctx.fillStyle = 'rgba(46,204,113,.25)'; ctx.fillRect(X(0), Y(sp.xb + BW / 2), BD * k, BW * k); }
    for (const c of sp.cars) box(c, '#6b7078', '#1a1c20');
    box(L, 'rgba(79,140,255,.9)', '#fff'); const d = carOf().delta * rad;
    for (const w of [[CAR.ax, -0.8], [CAR.ax, 0.8]]) { const p = pts(L, [w])[0], t = L.th * rad + d; ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(X(p[1] - Math.sin(t) * 0.38), Y(p[0] - Math.cos(t) * 0.38)); ctx.lineTo(X(p[1] + Math.sin(t) * 0.38), Y(p[0] + Math.cos(t) * 0.38)); ctx.stroke(); }
    const f = pts(L, [[CAR.hl, 0], [CAR.hl - 0.7, -0.5], [CAR.hl - 0.7, 0.5]]); ctx.fillStyle = '#fff'; ctx.beginPath(); f.forEach((p, i) => i ? ctx.lineTo(X(p[1]), Y(p[0])) : ctx.moveTo(X(p[1]), Y(p[0]))); ctx.fill();
    const E = evaluate(sp, L), t = sp.type === 'parallel' ? `kerb ${Math.round(E.kerb * 100)} cm · angle ${E.ang.toFixed(0)}° · front ${Math.round(E.front * 100)} / rear ${Math.round(E.rear * 100)} cm` : `line ${Math.round(E.margin * 100)} cm · angle ${E.ang.toFixed(0)}° · rear ${Math.round(-E.rearOver * 100)} cm to the back line`;
    const el = $('#pkAidTxt'); if (el.textContent !== t) el.textContent = t; }

  // ---------------- "Parking" block in the scenarios panel ----------------
  function panelHtml() { const last = P.results.slice(-4).reverse(), sp = par, where = ex ? `<b style="color:#ffb020">▶ ${ex.type === 'bay' ? 'bay' : 'créneau'}: ${ex.phase}</b>` : sp && !sp.done && sp.r === S.r ? `créneau in ${Math.max(0, Math.round((sp.d0 - S.d) / 100) * 100)} m · bay at the TCS` : 'bay at the TCS';
    return `<div class="scDb" style="border-left-color:#4f8cff"><b>Parking</b> <span>${where} · <kbd>Shift</kbd>+<kbd>P</kbd> créneau · <kbd>Shift</kbd>+<kbd>B</kbd> bay · <kbd>Shift</kbd>+<kbd>T</kbd> aid</span>` +
      last.map(r => `<br><b style="color:${r.ok ? '#2ecc71' : '#ff4d4f'}">${r.ok ? '✓' : '✗'}</b> <span>${r.type === 'bay' ? 'Bay' : 'Créneau'}${r.auto ? ' (demo)' : ''}: ${r.parked ? `${r.corr} corr. · ${r.type === 'bay' ? `line ${Math.round(r.margin * 100)} cm` : `kerb ${Math.round(r.kerb * 100)} cm`} · ${r.ang.toFixed(0)}° · ${r.time} s` : esc(r.label || 'not parked')}${r.faults.length ? '<br><em>' + r.faults.map(esc).join('<br>') + '</em>' : ''}</span>`).join('') + '</div>'; }
  function renderPanel() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }
  function hookPanel() { const SC = window.SCENARIOS; if (!SC) return; const desc = Object.getOwnPropertyDescriptor(SC, 'extra') || {}; let plain = desc.get ? null : SC.extra;
    const prev = () => desc.get ? desc.get.call(SC) : plain, mine = () => { let h = ''; try { const f = prev(); h = typeof f === 'function' ? f() : ''; } catch (e) {} return h + panelHtml(); };
    try { Object.defineProperty(SC, 'extra', { configurable: true, get: () => mine, set: f => { if (f === mine) return; if (desc.set) desc.set.call(SC, f); else plain = f; } }); } catch (e) { console.warn('parking: panel', e); } }
  function settingsRow() { const el = $('#setPanel'); if (!el || el.querySelector('[data-park]')) return; const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = '<b>Practice parking</b><div class="seg"><button data-park="parallel">Parallel (créneau)</button><button data-park="bay">Reverse into a bay</button><button data-park="aid" class="on">Top-down aid</button></div>'; el.insertBefore(row, el.querySelector('#setInfo'));
    row.addEventListener('click', ev => { const b = ev.target.closest && ev.target.closest('button[data-park]'); if (!b) return; b.blur(); const k = b.dataset.park;
      if (k === 'aid') { P.aid = !P.aid; b.classList.toggle('on', P.aid); return; } if (window.SETTINGS) SETTINGS.close(); start(k, { jump: true }); }); }

  // keys: registered at script load in the capture phase, so they run before core / freedrive / scenarios see the key
  addEventListener('keydown', ev => { if (!SIM || ev.ctrlKey || ev.metaKey || ev.altKey || !ev.key || S.loading) return; const k = ev.key.toLowerCase(), tg = ev.target && ev.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA') return;
    const eat = () => { ev.preventDefault(); ev.stopImmediatePropagation(); };
    if (ev.shiftKey && (k === 'p' || k === 'b')) { eat(); if (ev.repeat) return; const type = k === 'p' ? 'parallel' : 'bay'; if (ex && ex.type === type) abort(); else start(type, { jump: true }); return; }
    if (ev.shiftKey && k === 't') { eat(); if (ev.repeat) return; P.aid = !P.aid; SIM.toast(P.aid ? "🅿 Top-down aid on (aide : pas à l'examen)" : '🅿 Top-down aid off', '', 1500); const b = $('#setPanel [data-park="aid"]'); if (b) b.classList.toggle('on', P.aid); return; }
    if (!ex) return;
    if (k === ' ') { eat(); if (!ev.repeat) setAuto(!ex.auto); }
    else if (k === 'backspace' || k === 'z') { eat(); if (ev.repeat) return; const a = ex.autoUsed; fresh(ex); ex.autoUsed = a; ex.auto = false; PK.vCmd = PK.steerCmd = null; PK.precise = ex.type === 'bay'; startPose(ex); S.look = 0; SIM.toast('🅿 Again from the start', '', 1500); }
  }, true);

  Object.defineProperties(P, {
    active: { get: () => !!ex }, exercise: { get: () => ex },
    // traffic.js: while the learner's car stands in the parking place / bay it is not an obstacle in its lane (so traffic passes)
    offLane: { get: () => { if (!ex || !F || !F.active) return false; if (ex.type === 'bay') return true; const L = poseOf(ex.sp, F._car); return Math.min(...corners(L).map(c => c[1])) > STRIP - 0.5; } },
  });
  P.start = (type, opt) => start(type, { jump: true, ...(opt || {}) }); P.abort = () => abort(); P.demo = () => setAuto(true);
  P._tick = dt => tick(dt); P._state = () => ex ? { phase: ex.phase, type: ex.type, auto: ex.auto, ap: ex.ap && ex.ap.k, corr: ex.corr, faults: ex.faults.slice(), warns: ex.warns.slice(), L: poseOf(ex.sp, F._car), E: evaluate(ex.sp, poseOf(ex.sp, F._car)), steer: F._car.steer, gear: F._car.gear, gap: ex.sp.gap, xb: ex.sp.xb, now, gapS: gapS(ex, poseOf(ex.sp, F._car)) } : null;
  P._place = (x, y, th) => { if (ex) { place(ex.sp, x, y, th); ex.safe = null; } };
  P.init = async sim => { SIM = sim; S = SIM.state; C = SIM.Cesium; viewer = SIM.viewer; F = window.FREEDRIVE; T = window.TRAFFIC; if (!F || !F._car) { console.warn('parking: needs freedrive.js'); return; }
    makeHud(); hookPanel(); settingsRow();
    try { LINES = await (await fetch('../data/examiner-lines.json')).json(); } catch (e) { console.warn('parking: no examiner lines', e); }
    let def = BAY_DEF; try { const j = await (await fetch('parking-spots.json')).json(); if (j && j.bayRows && j.bayRows[0]) def = j.bayRows[0]; if (j && j.parallel) CAND = j.parallel; } catch (e) {}
    try { bay = P.spots.bay = makeBay(def); } catch (e) { console.warn('parking: bay', e); }
    SIM.onRoute(r => { if (ex) { cleanup(); ex = null; renderHud(true); } dropSpot(par); par = P.spots.parallel = null; bayDone = false; prevD = 0;
      try { const d0 = pickParallel(r); if (d0 != null) par = P.spots.parallel = makeParallel(r, d0); } catch (e) { console.warn('parking: parallel spot', e); }
      spotT = 0; renderPanel(); });
    SIM.onTick(tick); };
})();
