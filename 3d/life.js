// Cossonay 3D Drive — life: random pedestrians with hidden intentions + random cars, with judging.
//
// Pedestrians walk on the pavements of built-up stretches (limit <= 50; more of them near zebras, schools, bus stops).
// Each one draws a hidden intent when it appears (different on every pass; seeded RNG, ?seed=N repeats a session):
//   walker      never crosses (the majority)
//   crosser     goes to the nearest zebra, slows, turns towards the road, waits 1–3 s, crosses when the learner is far / slow / stopped
//   hesitant    goes to the kerb (not at a zebra), turns towards the road, pauses, turns back and walks on
//   distracted  walks slowly along the kerb edge; may step out off a zebra (only with >= 3.3 s time-to-collision for the learner)
//   child       near schools: small, quick; darts to the kerb, stops there or runs across (same fairness rule)
// Cars: now and then a car ahead brakes hard (parking space), cars wait in side roads (other routes' geometry) and
// about 1 in 8 of them pulls out late (always >= 4 s ahead of the learner).
// Judging -> LIFE.log (+ toast + "Life" block in the scenarios panel). Keys: L = life on/off, Enter = continue after a collision.
// API: LIFE.init(SIM) · LIFE.rand() · LIFE.seed · LIFE.reseed(n) · LIFE.peds · LIFE.log · LIFE.stats · LIFE.spawn(intent, d, opts)
//      LIFE.enable(on) · LIFE.random (false = no automatic spawning, for tests) · LIFE.clear() · LIFE._tick(dt)
(() => {
  let SIM, S, T, on = true, inited = false, tNow = 0;
  const rad = Math.PI / 180, KMH = 1 / 3.6, STEP = 3;
  const ORG = [6.51, 46.61], KX = 111320 * Math.cos(ORG[1] * rad), KY = 110540;
  const X = lon => (lon - ORG[0]) * KX, Y = lat => (lat - ORG[1]) * KY;
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const store = { get(k, d) { try { const v = localStorage.getItem('3d:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('3d:' + k, JSON.stringify(v)); } catch {} } };

  // ---------------- seeded RNG ----------------
  let seed = 1, st = 1;
  const rand = () => { st = (st + 0x6D2B79F5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const rnd = (a, b) => a + rand() * (b - a);
  function reseed(n) { seed = (n >>> 0) || 1; st = seed; }

  // ---------------- route data ----------------
  let R = null;   // { r, n, x, y, hx, hy, zebras[], schools[], buses[], excl[[a,b]], slots[], juncs[] }
  const shift = (p, hdg, m) => { const e = hdg * rad; return [p[0] + Math.sin(e) * m / (111320 * Math.cos(p[1] * rad)), p[1] + Math.cos(e) * m / 110540]; };
  const off = (d, lat) => shift(SIM.pointAt(d), SIM.headingAt(d) + 90, lat);
  const lim = d => SIM.limitAt(d) || 50;
  const hw = d => (lim(d) <= 30 ? 2.9 : 3.3);            // half width of the carriageway
  const kerb = d => hw(d) + 0.35;
  const near = (arr, d, m) => arr.some(x => Math.abs(x - d) < m);
  const nearest = (arr, d) => { let b = null; for (const x of arr) if (b == null || Math.abs(x - d) < Math.abs(b - d)) b = x; return b; };
  const inExcl = d => R.excl.some(z => d > z[0] && d < z[1]);
  const pedOK = d => d > 40 && d < R.len - 40 && lim(d) <= 50 && !inExcl(d);
  function sampleRoute(r) { const len = r._len, n = Math.floor(len / STEP) + 1, x = new Float64Array(n), y = new Float64Array(n), hx = new Float32Array(n), hy = new Float32Array(n);
    for (let i = 0; i < n; i++) { const p = SIM.pointAt(Math.min(len, i * STEP), r); x[i] = X(p[0]); y[i] = Y(p[1]); }
    for (let i = 0; i < n; i++) { const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1), dx = x[b] - x[a], dy = y[b] - y[a], l = Math.hypot(dx, dy) || 1; hx[i] = dx / l; hy[i] = dy / l; }
    return { n, x, y, hx, hy, len }; }
  // project local xy onto sampled route near index hint: {i, d, lat (m right of the centreline), dist}
  function project(Q, px, py, hint, win = 25) { let bi = -1, bd = 1e18; const a = hint == null ? 0 : Math.max(0, hint - win), b = hint == null ? Q.n - 1 : Math.min(Q.n - 1, hint + win);
    for (let i = a; i <= b; i++) { const dx = px - Q.x[i], dy = py - Q.y[i], dd = dx * dx + dy * dy; if (dd < bd) { bd = dd; bi = i; } }
    const dx = px - Q.x[bi], dy = py - Q.y[bi], f = dx * Q.hx[bi] + dy * Q.hy[bi];
    return { i: bi, d: bi * STEP + f, lat: dx * Q.hy[bi] - dy * Q.hx[bi], dist: Math.sqrt(bd) }; }
  function passesOf(Q, px, py, tol) { const out = []; let best = null;   // every pass of the route within tol of a point
    for (let i = 0; i < Q.n; i++) { const dx = px - Q.x[i], dy = py - Q.y[i], dd = dx * dx + dy * dy;
      if (dd < 400) { if (!best || dd < best.dd) best = { i, dd }; } else if (best) { out.push(best); best = null; } }
    if (best) out.push(best);
    return out.map(b => project(Q, px, py, b.i, 3)).filter(p => p.dist < tol); }
  function buildRoute(r) {
    const Q = sampleRoute(r); R = { r, ...Q, zebras: [], schools: [], buses: [], excl: [], slots: [], juncs: [], jdbg: { tr: 0, side: 0, place: 0, straight: 0 }, lead: null, tLead: rnd(25, 70) };
    for (const m of (window.SIGNS && SIGNS.data && SIGNS.data.marks) || []) if (m.t === 'zebra') { const c = m.p || m.c; for (const ps of passesOf(Q, X(c[0]), Y(c[1]), 5)) if (!near(R.zebras, ps.d, 8)) R.zebras.push(ps.d); }
    for (const l of r.labels || []) { if (l.kind === 'school') R.schools.push(l.d); if (l.kind === 'bus') R.buses.push(l.d);
      if (l.kind === 'crossing' && /zebra/i.test(l.text) && !near(R.zebras, l.d, 30)) R.zebras.push(l.d);
      if (l.kind === 'roundabout') R.excl.push([l.d - 32, l.d + 36]); }
    if (window.LIGHTS && LIGHTS.exclFor) try { for (const z of LIGHTS.exclFor(r)) { R.excl.push(z); R.zebras = R.zebras.filter(d => d < z[0] || d > z[1]); } } catch (e) { console.error(e); }   // lights: signalised crossings have their own pedestrians (lights.js), who wait for their green
    for (const e of OSM) { const t = e.tags || {}, lon = e.lon ?? (e.center && e.center.lon), lat = e.lat ?? (e.center && e.center.lat); if (lon == null) continue;
      const sch = t.amenity === 'school' || t.amenity === 'kindergarten', bus = t.highway === 'bus_stop'; if (!sch && !bus) continue;
      for (const ps of passesOf(Q, X(lon), Y(lat), sch ? 20 : 12)) (sch ? R.schools : R.buses).push(ps.d); }
    for (const s of r.steps || []) if (/roundabout|rotary/.test(s.type)) R.excl.push([s.d - 34, s.d + 46]);
    for (let d = 20; d < Q.len - 20; d += 8) if (Math.abs(((SIM.headingAt(d + 9) - SIM.headingAt(d - 9)) % 360 + 540) % 360 - 180) > 38) R.excl.push([d - 14, d + 14]);
    R.zebras.sort((a, b) => a - b);
    // pedestrian slots: where somebody may appear on this pass (denser in 30 zones and near zebras / schools / bus stops)
    for (let d = 60; d < Q.len - 60;) { const hot = near(R.zebras, d, 50) || near(R.schools, d, 90) || near(R.buses, d, 40);
      if (pedOK(d)) R.slots.push({ d, used: false }); d += (hot ? rnd(14, 34) : lim(d) <= 30 ? rnd(28, 60) : lim(d) <= 50 ? rnd(45, 110) : 60) / pedK(); }   // density: pedestrians setting = closer / wider slots
    try { buildJunctions(r, Q); } catch (e) { console.warn('life: side roads', e); }
    console.log(`life: route ${r.id}: ${R.zebras.length} zebras, ${R.schools.length} school spots, ${R.slots.length} pedestrian slots, ${R.juncs.length} side roads (seed ${seed})`);
  }

  function resample(line, st) { const out = [line[0]]; let need = st;
    for (let i = 1; i < line.length; i++) { const a = line[i - 1], b = line[i], L2 = SIM.dist(a, b); let t = need; while (t <= L2) { out.push([a[0] + (b[0] - a[0]) * t / L2, a[1] + (b[1] - a[1]) * t / L2]); t += st; } need = t - L2; }
    return out; }
  // side roads = where another route joins / leaves this one at an angle
  function buildJunctions(r, Q) {
    const cell = 25, grid = new Map(), key = (a, b) => a * 100003 + b;
    for (let i = 0; i < Q.n; i++) { const k = key(Math.floor(Q.x[i] / cell), Math.floor(Q.y[i] / cell)); let g = grid.get(k); if (!g) grid.set(k, g = []); g.push(i); }
    const nearestI = (px, py) => { let bi = -1, bd = 1e18; const cx = Math.floor(px / cell), cy = Math.floor(py / cell);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const g = grid.get(key(cx + a, cy + b)); if (g) for (const i of g) { const dd = (px - Q.x[i]) ** 2 + (py - Q.y[i]) ** 2; if (dd < bd) { bd = dd; bi = i; } } }
      return bi < 0 ? null : { i: bi, dist: Math.sqrt(bd) }; };
    const stops = [...(r.steps || []).filter(s => s.stop).map(s => s.d), ...(r.labels || []).filter(l => /^(stop|give_way|priority_right)$/.test(l.kind)).map(l => l.d)];
    for (const r2 of SIM.ROUTES) { if (r2 === r) continue; const pts = resample(r2.line, 5), m = pts.length - 1, dd = new Float32Array(m + 1), ii = new Int32Array(m + 1);
      for (let k = 0; k <= m; k++) { const p = pts[k]; const q = nearestI(X(p[0]), Y(p[1])); dd[k] = q ? q.dist : 99; ii[k] = q ? q.i : -1; }
      for (let k = 1; k <= m; k++) { const join = dd[k - 1] >= 6 && dd[k] < 6, leave = dd[k - 1] < 6 && dd[k] >= 6; if (!join && !leave) continue;
        const k0 = join ? k : k - 1, sgn = join ? -1 : 1, far = k0 + sgn * 18; if (far < 0 || far > m || ii[k0] < 0) continue;   // 90 m out along the side road
        R.jdbg.tr++; let ok = dd[far] > 22; for (let j = 5; j <= 18 && ok; j++) if (dd[k0 + sgn * j] < 9) ok = false; if (!ok) continue; R.jdbg.side++;
        const jd = ii[k0] * STEP; if (jd < 150 || jd > Q.len - 150 || lim(jd) > 80 || inExcl(jd) || near(stops, jd, 40) || R.juncs.some(j => Math.abs(j.d - jd) < 30)) continue; R.jdbg.place++;
        if (Math.abs(((SIM.headingAt(jd + 15) - SIM.headingAt(jd - 15)) % 360 + 540) % 360 - 180) > 25) continue; R.jdbg.straight++;   // (past here: the learner goes straight on)
        const side = []; for (let j = 18; j >= 0; j--) side.push(pts[k0 + sgn * j]);                                  // towards the junction
        const out = pts[k0 + sgn * 4], pr = project(Q, X(out[0]), Y(out[1]), ii[k0], 12), hSide = SIM.bearing(pts[k0 + sgn * 4], pts[k0 + sgn]), rel = ((hSide - SIM.headingAt(jd)) % 360 + 540) % 360 - 180;
        if (Math.abs(rel) < 35 || Math.abs(rel) > 145 || Math.abs(pr.lat) < 8) continue;
        R.juncs.push({ d: jd, pts: side, right: pr.lat > 0, pass: -1, car: null }); } }
    R.juncs.sort((a, b) => a.d - b.d);
  }

  // density: SETTINGS (settings.js) -> pedestrian density / cap, side-road cars, queues in side roads
  const pedK = () => (window.SETTINGS ? SETTINGS.pedK : 1);
  const trafLvl = () => (window.SETTINGS ? SETTINGS.get('traffic') : 'normal');
  const SIDE_P = { light: 0.25, normal: 0.45, heavy: 0.72, rush: 0.93 }, SIDE_Q = { light: 0, normal: 0, heavy: 0.35, rush: 0.8 };   // a car waits in the side road / a second (third) one queues behind it
  function applyPeds(live) { const lv = window.SETTINGS ? SETTINGS.get('peds') : 'normal', q = SIM && SIM.quality <= 1;
    LIFE.maxPeds = lv === 'few' ? 5 : lv === 'busy' ? (q ? 15 : 22) : 12;
    if (live && R && SIM.route) { const r = SIM.route; clearAll(); R = null; buildRoute(r); lastD = SIM.d; renderPanel(); } }
  const follow = () => (window.WEATHER ? WEATHER.follow : 2);   // weather: seconds to keep behind the vehicle ahead (3 in rain)

  // ---------------- learner ----------------
  const L = { x: 0, y: 0, hx: 0, hy: 1, d: 0, v: 0, prevD: 0 };
  function updateLearner() { const pose = SIM.poseProvider && SIM.cameraPose ? SIM.cameraPose() : null; let p, h;
    if (pose && pose.lon != null) { p = [pose.lon, pose.lat]; h = pose.carHeading; }
    else { const d = SIM.d; h = SIM.headingAt(d); p = shift(SIM.pointAt(d), h + 90, SIM.laneAt ? SIM.laneAt(d) : 1.6); }
    L.x = X(p[0]); L.y = Y(p[1]); L.hx = Math.sin(h * rad); L.hy = Math.cos(h * rad); L.prevD = L.d; L.d = SIM.d; L.v = SIM.v; }
  const rel = (x, y) => { const dx = x - L.x, dy = y - L.y; return [dx * L.hx + dy * L.hy, dx * L.hy - dy * L.hx]; };   // [forward, right]

  // ---------------- log / feedback ----------------
  const log = [], stats = { faults: 0, warns: 0, goods: 0, spawned: 0, stepOuts: 0, minStepTTC: Infinity, intents: {} };
  let crash = null, lastToast = -9;
  function note(kind, msg, extra) { log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, ...extra }); if (log.length > 200) log.shift();
    if (kind === 'fault') stats.faults++; else if (kind === 'warn') stats.warns++; else if (kind === 'good') stats.goods++;
    if (kind !== 'info' && !S.paused) { SIM.toast((kind === 'fault' ? '✗ ' : kind === 'warn' ? '⚠ ' : '✓ ') + msg, kind === 'good' ? 'ok' : kind === 'fault' ? 's3' : '', kind === 'fault' ? 5500 : 3500); lastToast = tNow; }
    renderPanel(); }
  const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function panelHtml() { const last = log.filter(e => e.kind !== 'info').slice(-4).reverse(), col = { fault: '#ff4d4f', warn: '#ffb020', good: '#2ecc71' }, ic = { fault: '✗', warn: '⚠', good: '✓' };
    return `<div class="scDb" style="border-left-color:#4f8cff"><b>Life</b> <span>${on ? `${peds.length} pedestrians nearby · ✗ ${stats.faults} · ⚠ ${stats.warns} · ✓ ${stats.goods}` : 'OFF'} · <kbd>L</kbd> ${on ? 'off' : 'on'}</span>` +
      last.map(e => `<br><b style="color:${col[e.kind]}">${ic[e.kind]}</b> <span>${esc(e.msg)}</span>`).join('') + '</div>' + (window.SIGNALS && SIGNALS.panelHtml ? SIGNALS.panelHtml() : ''); }   // signals: "Signals" block under "Life"
  let ownEl = null, lastN = -1;
  function renderPanel() { const SC = window.SCENARIOS;
    if (SC && SC.render && document.getElementById('scen')) { SC.extra = panelHtml; SC.render(); return; }
    if (!ownEl) { ownEl = document.createElement('div'); ownEl.id = 'lifePanel'; ownEl.style.cssText = 'position:absolute;right:12px;bottom:12px;z-index:10;width:290px;background:rgba(15,17,21,.9);border:1px solid #2a2f3a;border-radius:12px;padding:8px 10px;font:12px/1.35 system-ui,sans-serif;color:#e8eaed'; document.body.appendChild(ownEl); }
    ownEl.innerHTML = panelHtml(); }
  const kmh = v => Math.round(v * 3.6);

  // ---------------- pedestrians ----------------
  const peds = [];
  const parked = (d, side) => T.actors.some(a => a.static && !a.removed && a.P && a.P.route === R.r && Math.sign(a.P.side) === side && Math.abs(a.d - d) < 6);
  const pavLat = (p, d) => p.side * (parked(d, p.side) ? Math.max(p.pav, 6.1) : p.pav);
  function along(p, d0, d1, lat) { const pts = [], n = Math.max(1, Math.ceil(Math.abs(d1 - d0) / 4)); for (let k = 0; k <= n; k++) { const d = d0 + (d1 - d0) * k / n; pts.push(off(d, lat != null ? lat : pavLat(p, d))); } return pts; }
  function reach(d, dir, want) { let L2 = 0; while (L2 < want && pedOK(d + dir * (L2 + 10))) L2 += 10; return L2; }
  function intentFor(d, forced) {
    if (forced) return forced; const z = near(R.zebras, d, 60), sch = near(R.schools, d, 120), x = rand();
    const tbl = sch ? [['walker', 0.5], ['crosser', z ? 0.14 : 0.06], ['hesitant', 0.08], ['distracted', 0.06], ['child', 0.22]]
      : z ? [['walker', 0.58], ['crosser', 0.22], ['hesitant', 0.1], ['distracted', 0.1]] : [['walker', 0.7], ['crosser', 0.1], ['hesitant', 0.1], ['distracted', 0.1]];
    let acc = 0; for (const [n, p] of tbl) { acc += p; if (x < acc) return n; } return 'walker'; }
  const scenZebra = zd => { const SC = window.SCENARIOS; return !!(SC && SC.enabled && SC.list.some(s => /^zebra/.test(s.id) && Math.abs(s.at - zd) < 25)); };
  function spawnPed(d0, forced, o = {}) {
    let intent = intentFor(d0, forced), side = o.side || (rand() < 0.55 ? 1 : -1), dir = o.dir || (rand() < 0.5 ? 1 : -1), zd = null;
    if (intent === 'crosser') {   // needs a zebra close by (not one that a scripted scenario is using)
      zd = o.zd ?? nearest(R.zebras.filter(z => Math.abs(z - d0) < 70 && !scenZebra(z)), d0);
      if (zd == null) intent = forced ? 'crosser' : 'hesitant'; if (zd == null && forced) return null;
      if (zd != null) { const back = rnd(7, 18); dir = o.dir || (rand() < 0.5 ? 1 : -1); d0 = zd - dir * back; } }
    if (intent === 'hesitant' && near(R.zebras, d0, 28) && !forced) intent = 'walker';
    const sch = near(R.schools, d0, 120), child = intent === 'child' || (o.child ?? (sch && rand() < 0.3));
    const p = { intent, side, dir, child, st: 'walk', d: d0, lat: 0, i: Math.round(d0 / STEP), t: 0, zd, onRoad: false, id: ++stats.spawned, trigK: rnd(3.7, 4.7), vHi: 0, drop: 0, seen: false, cue: null, flags: {}, from: side, a: null,
      pav: intent === 'distracted' ? hw(d0) + 0.6 : hw(d0) + 1.35 + rand() * 0.45,
      speed: intent === 'distracted' ? rnd(0.9, 1.1) : child ? rnd(1.5, 1.9) : rnd(1.0, 1.6),
      plan: intent === 'distracted' ? (o.plan || (rand() < 0.55 ? (rand() < 0.5 ? 'stepCue' : 'step') : 'none')) : intent === 'child' ? (o.plan || (rand() < 0.45 ? 'fake' : rand() < 0.55 ? 'run' : 'none')) : '' };
    let path, speed = p.speed;
    if (intent === 'crosser') { path = [...along(p, d0, zd - dir * 2.5), off(zd, side * kerb(zd))]; p.st = 'idle'; speed = 0; p.trigT = rnd(1, 4); }
    else { const len = reach(d0, dir, rnd(110, 230)); if (len < 30 && !forced) return null; path = along(p, d0, d0 + dir * Math.max(len, 30)); }
    p.a = T.spawn({ kind: 'ped', path, speed, v0: speed, tag: 'life', sampleTerrain: false, atEnd: 'stop', solid: false, scale: child ? rnd(0.66, 0.76) : rnd(0.94, 1.06) });
    if (intent === 'crosser') p.a.static = false;
    stats.intents[intent] = (stats.intents[intent] || 0) + 1; peds.push(p); return p;
  }
  const cur = p => p.a.lonlat;
  const roadFace = p => SIM.headingAt(p.d) + (p.side > 0 ? -90 : 90);   // compass heading that looks across the road
  function goKerb(p, dk, speed) { const pts = [cur(p)]; if (Math.abs(dk - p.d) > 5) pts.push(...along(p, p.d + p.dir * 1.5, dk - p.dir * 2.5)); pts.push(off(dk, p.side * kerb(dk)));
    p.a.setPath(pts); p.a.setSpeed(speed || p.speed); p.kd = dk; p.st = 'toKerb'; cueSeen(p); }
  const cueSeen = p => { const g = p.d - L.d; if (g > 0 && g < 100) { p.seen = true; p.vHi = Math.max(p.vHi, L.v); } };   // learner's speed when the body language started
  function startTurn(p, t) { p.st = 'turn'; p.t = t; p.a.face(roadFace(p)); cueSeen(p);
    const zd = p.intent === 'crosser' ? p.zd : p.d; p.cue = { gap: zd - L.d, v: L.v, t: tNow }; }
  function startCross(p, speed) { const dk = p.d, far = -p.side * (hw(dk) + 1.4 + rand() * 0.3), old = p.side; p.side = -old;
    const pts = [cur(p), off(dk + p.dir * 0.4, far)], len = reach(dk, p.dir, rnd(40, 90)); if (len >= 10) pts.push(...along(p, dk + p.dir * 4, dk + p.dir * len, far));
    p.from = old; p.dropPre = p.drop; p.a.setPath(pts); p.a.face(null); p.a.setSpeed(speed); p.st = 'cross'; p.tCross = tNow;
    const gap = p.d - L.d - 2.7; p.stepTTC = L.v > 0.5 && gap > 0 ? gap / L.v : Infinity; p.stepGap = gap; p.stepV = L.v;
    if (p.intent !== 'crosser') { stats.stepOuts++; if (gap > 0 && gap < 150) stats.minStepTTC = Math.min(stats.minStepTTC, p.stepTTC); note('info', `${p.child ? 'child' : p.intent} #${p.id} steps out: gap ${gap.toFixed(0)} m, learner ${kmh(L.v)} km/h, TTC ${p.stepTTC.toFixed(1)} s`); } }
  function goBack(p) { const len = reach(p.d, p.dir, rnd(70, 140)), pts = [cur(p), off(p.d + p.dir * 2.5, pavLat(p, p.d + p.dir * 2.5))]; if (len >= 10) pts.push(...along(p, p.d + p.dir * 6, p.d + p.dir * len));
    p.a.setPath(pts); p.a.face(null); p.a.setSpeed(p.speed); p.resolveAt = tNow + 2; p.st = 'walk'; p.intent0 = p.intent; p.intent = 'done'; }
  // fairness: a step-out must leave the learner at least 3.3 s (to the front bumper) at the current speed
  const fair = (p, extra = 0) => { const gap = p.d - L.d - 2.7; return gap > 0 && gap >= L.v * (3.3 + extra) + 1; };
  function resolve(p) {   // the uncertain moment is over: credit good anticipation
    if (p.flags.resolved) return; p.flags.resolved = true;
    const dr = p.dropPre ?? p.drop; if (p.seen && !p.flags.fault && !S.auto && dr >= 10 * KMH) note('good', `Good anticipation: you slowed by ${kmh(dr)} km/h for the ${who(p)} at the kerb before you knew what they would do`); }
  const who = p => p.child ? 'child' : p.intent === 'distracted' || p.intent0 === 'distracted' ? 'distracted pedestrian' : 'pedestrian';
  const blocking = p => p.st === 'cross' && (p.from > 0 ? p.lat > -0.4 : p.lat < hw(p.d) + 0.2);   // still on / heading into the learner's half
  function fault(p, msg, extra) { if (p.flags.fault) return; p.flags.fault = true; note('fault', msg, extra); }

  function stepPed(p, dt) {
    const a = p.a, ll = a.lonlat, px = X(ll[0]), py = Y(ll[1]), pr = project(R, px, py, p.i); p.i = pr.i; p.d = pr.d; p.lat = pr.lat;
    const gap = p.d - L.d, v = L.v, [f, l] = rel(px, py);
    p.onRoad = Math.abs(p.lat) < hw(p.d) - 0.05 && p.st === 'cross';
    // ---- behaviour ----
    if (p.st === 'idle') {   // crosser standing near the zebra: sets off so that it reaches the kerb a few seconds before the learner
      const zg = p.zd - L.d, walkT = Math.abs(p.zd - p.d) / p.speed + 1.2;
      if (zg > 0 && zg < 320 && zg / Math.max(v, 3) < walkT + 2 + p.trigT) { a.go(); a.setSpeed(p.speed); p.st = 'toKerb'; p.kd = p.zd; cueSeen(p); } }
    else if (p.st === 'walk') {
      if (p.intent === 'hesitant' && gap > v * 3 + 8 && gap < v * 5 + 20 && pedOK(p.d + p.dir * 5) && !near(R.zebras, p.d, 20)) goKerb(p, p.d + p.dir * 4.5);
      else if (p.intent === 'distracted' && p.plan !== 'none' && v > 2.5 && gap > 14 && gap < v * p.trigK + 4 && !near(R.zebras, p.d, 10)) {
        if (p.plan === 'step' && fair(p)) startCross(p, 1.25);
        else if (p.plan === 'stepCue' && fair(p, 0.9)) { a.stopIn(0.3); startTurn(p, 0.7); } }
      else if (p.intent === 'child' && p.plan !== 'none' && gap > v * 2.5 + 8 && gap < v * 4.6 + 15 && (p.plan === 'fake' || fair(p, 1.2))) goKerb(p, p.d + p.dir * 2.5, 2.8);
      else if (a.arrived) p.gone = true; }
    else if (p.st === 'toKerb') {
      if (!p.child && a.pathLength - a.s < 3.5 && a.v > 0.85) a.setSpeed(0.8);          // slows before the kerb: first cue
      if (a.arrived) startTurn(p, p.intent === 'crosser' ? 1.0 : p.intent === 'hesitant' ? rnd(1.6, 3) : p.child ? rnd(0.5, 1.4) : 0.8); }
    else if (p.st === 'turn') { p.t -= dt;
      if (p.t <= 0) { if (p.intent === 'crosser') { p.st = 'kerbWait'; p.t = rnd(1, 3); }
        else if (p.intent === 'hesitant' || p.plan === 'fake') goBack(p);
        else if (fair(p) || gap < -8) startCross(p, p.child ? 2.8 : 1.25);
        else goBack(p); } }
    else if (p.st === 'kerbWait') { p.t -= dt; const zg = p.zd - L.d - 2.7;
      if (p.t <= 0 && (zg < -8 || zg > Math.max(45, v * 6 + 10) || (v < 3.5 && zg > 10) || (v < 0.8 && zg > 3))) startCross(p, p.child ? 1.9 : Math.max(1.2, p.speed)); }
    else if (p.st === 'cross') { if (p.from * p.lat < -(hw(p.d) + 0.25) || a.arrived) {
        if (p.stopped && !p.flags.fault && !S.auto) note('good', `You stopped and let the ${who(p)} cross`);
        else if (p.intent !== 'crosser' && !p.flags.fault && !S.auto && p.drop - (p.dropPre || 0) >= 10 * KMH) note('good', `You reacted in time to the ${who(p)} who stepped out${p.req > 0.5 ? ` (hardest braking needed: ${p.req.toFixed(1)} m/s²)` : ''}`);
        resolve(p); p.st = 'walk'; p.intent0 = p.intent0 || p.intent; p.intent = 'done'; a.setSpeed(p.speed); } }
    // ---- judging ----
    if (p.resolveAt && tNow > p.resolveAt) resolve(p);
    if (gap > 0 && gap < 60 && p.intent !== 'walker' && !p.flags.resolved && p.st !== 'idle' && (p.intent !== 'done' || p.resolveAt)) { p.seen = true; p.vHi = Math.max(p.vHi, v); p.drop = Math.max(p.drop, p.vHi - v); }
    if ((p.st === 'kerbWait' || p.st === 'turn' || blocking(p)) && v < 0.5 && gap > 0 && gap < 30) p.stopped = true;
    if (crash) return;
    const adx = Math.max(0, Math.abs(f) - 2.2), ady = Math.max(0, Math.abs(l) - 0.9), clr = Math.hypot(adx, ady);
    if (v > 0.8 && Math.abs(l) < 1.2 && f > -1.5 && f < 2.6) { p.flags.fault = false; fault(p, `Collision with a ${who(p)}`); crash = p;
      SIM.pause(`💥 You hit a ${who(p)} at ${kmh(v)} km/h. ${p.intent === 'crosser' ? 'A pedestrian on or about to step onto a zebra has priority: stop before the stripes.' : 'In villages expect people to step out: watch body language (slowing, turning towards the road) and cover the brake.'}  —  press Enter to continue`, 's3'); return; }
    if (p.onRoad && f > 2.2 && f < 80 && Math.abs(l) < 1.9 && v > 2) { const req = v * v / (2 * Math.max(0.3, f - 2.7)); p.req = Math.max(p.req || 0, req);
      if (req > 6) fault(p, `Too late: you needed an emergency stop (${req.toFixed(0)} m/s²) for the ${who(p)} who stepped out ${(tNow - p.tCross).toFixed(1)} s earlier`, { req }); }
    if (p.onRoad && v > 3 && clr < 2) fault(p, `Passed within ${clr.toFixed(1)} m of a ${who(p)} on the road at ${kmh(v)} km/h: slow right down or stop`);
    if (p.intent === 'crosser' && L.prevD < p.zd - 1 && L.d >= p.zd - 1 && L.d - L.prevD < 30) {   // the learner drives onto the zebra now
      const c = p.cue, fairCue = c && c.gap - 3 >= c.v * 1.0 + c.v * c.v / 8;
      if (blocking(p)) fault(p, 'Pedestrian on the zebra: you must stop and let them cross');
      else if ((p.st === 'kerbWait' || p.st === 'turn') && fairCue) fault(p, 'Pedestrian waiting at the zebra: you must stop');
      else if (p.st === 'kerbWait' || p.st === 'turn') note('info', `crosser #${p.id} reached the kerb too late for the learner to stop (no fault)`); }
    if (!p.onRoad && !p.flags.fast && v > 30 * KMH && Math.abs(f) < 3 && ady < 1.5 && l > 0) { p.flags.fast = true;
      if (!S.auto && tNow - lastFast > 6) { lastFast = tNow; note('warn', `Too fast past pedestrians: ${kmh(v)} km/h with only ${ady.toFixed(1)} m to the ${who(p)} at the kerb (aim for 30 or less, or leave more room)`); } }
    if (gap < -3 && !p.flags.resolved && p.st !== 'cross' && p.st !== 'kerbWait' && p.seen) resolve(p);
  }
  let lastFast = -99;

  function spawnPeds() {
    if (!LIFE.random) return; const d = L.d; let n = peds.length;
    for (const s of R.slots) { const g = s.d - d; if (g < -120 || g > 420) { s.used = false; continue; }
      if (s.used || n >= LIFE.maxPeds || g < (firstFill ? 25 : 60) || g > 300) continue;
      s.used = true; try { if (spawnPed(s.d)) n++; } catch (e) { console.warn('life spawn', e); } }
    firstFill = false; }
  let firstFill = true;
  function clearAll() { for (const p of peds) p.a.remove(); peds.length = 0; if (T) T.clear('life'); if (R) { for (const s of R.slots) s.used = false; for (const j of R.juncs) { j.car = null; j.pass = -1; } R.lead = null; } firstFill = true; crash = null; }

  // ---------------- autopilot: shows the correct behaviour ----------------
  function autopilot() { let cap = Infinity;
    for (const p of peds) { const gap = p.d - L.d; if (gap < -2 || gap > 90) continue;
      const must = blocking(p) || (p.intent === 'crosser' && (p.st === 'turn' || p.st === 'kerbWait'));
      if (must) { const left = (p.intent === 'crosser' ? p.zd : p.d) - L.d - 5.5; cap = Math.min(cap, left < 0.4 ? 0 : Math.sqrt(2 * 3 * left)); }
      else if (gap < 50 && (p.st === 'toKerb' || p.st === 'turn' || (p.intent === 'child' && gap < 35) || (p.intent === 'distracted' && gap < 30))) cap = Math.min(cap, Math.sqrt(5.5 * 5.5 + 2 * 2 * Math.max(0, gap - 12))); }
    const c = R.lead && R.lead.a; if (c && !c.removed) { const g = c.d - L.d - 5; if (g > 0 && g < 60) cap = Math.min(cap, Math.max(0, c.v + (g - Math.max(6, L.v * 2)) * 0.6)); }
    if (cap < Infinity) { if (cap < 3.2 && window.SCENARIOS && SCENARIOS.hold) SCENARIOS.hold(); if (SIM.v > cap) SIM.v = cap; } }

  // ---------------- cars ----------------
  const scenBusy = (d, m = 160) => { const SC = window.SCENARIOS; return !!(SC && SC.enabled && SC.list.some(s => s.st === 'active' || (d > s.trig - m && d < s.end + 40))); };
  let tailT = 0, tailCool = 0;
  function cars(dt) {
    const d = L.d, v = L.v;
    // (a) car ahead that brakes hard for a parking space
    if (LIFE.random && !R.lead) { R.tLead -= dt * (v > 5 && lim(d) <= 50 ? 1 : 0);
      if (R.tLead <= 0) { R.tLead = rnd(50, 120) / Math.sqrt(window.SETTINGS ? SETTINGS.trafficK : 1) /* density */; const from = d + rnd(42, 60), to = from + 420;
        if (!scenBusy(d, 260) && !scenBusy(from + 150, 200) && pedOK(from) && pedOK(from + 120) && !T.actors.some(a => a.solid && !a.removed && a.d != null && a.P.route === R.r && a.P.dir > 0 && a.d > d && a.d < from + 30)) {
          const a = T.spawn({ kind: rand() < 0.8 ? 'car' : 'van', path: { route: R.r, from, to: Math.min(R.len - 30, to), side: 1.6 }, speed: 45, followLimits: 0.92, v0: Math.min(v, lim(from) * KMH * 0.9), tag: 'life', atEnd: 'remove' });
          R.lead = { a, t: rnd(4, 9), ph: 0 }; } } }
    const Ld = R.lead;
    if (Ld) { const a = Ld.a, g = a.removed ? 999 : a.d - d; Ld.t -= dt;
      if (a.removed || g > 260 || g < -20) { if (!a.removed) a.remove(); R.lead = null; }
      else if (Ld.ph === 0 && Ld.t <= 0) { if (g < 70 && a.v > 5 && pedOK(a.d + 30)) { Ld.ph = 1; Ld.t = 0; a.stopIn(a.v * 1.1 + 3); Ld.gapT = v > 1 ? (g - 4.4) / v : 99; Ld.v0 = v;
            note('info', `car ahead brakes hard (gap ${(g - 4.4).toFixed(0)} m = ${Ld.gapT.toFixed(1)} s)`); SIM.toast('⚠ The car ahead brakes for a parking space', '', 2200); } else { Ld.ph = 3; } }
      else if (Ld.ph === 1 && a.stopped) { Ld.ph = 2; Ld.t = rnd(2, 3.5);
        if (!S.auto && Ld.v0 > 30 * KMH) note(Ld.gapT >= 0.75 * follow() ? 'good' : 'warn', Ld.gapT >= 0.75 * follow() ? `Good following distance (${Ld.gapT.toFixed(1)} s) when the car ahead braked` : `Only ${Ld.gapT.toFixed(1)} s behind the car when it braked: keep ${follow()} seconds${follow() > 2 ? ' on a wet road' : ''}`); }   // weather: 3 s in rain
      else if (Ld.ph === 2 && Ld.t <= 0) { Ld.ph = 3; a.go(); a.limF = 1.25; a.capF = 1.4; } }
    // (b) side roads: a car arrives and waits; now and then it pulls out late (never closer than 4 s)
    for (const j of R.juncs) { const g = j.d - d;
      if (!j.car && LIFE.random && g > 70 && g < 150 && v > 3 && j.pass !== passId) { j.pass = passId; if (rand() < (SIDE_P[trafLvl()] ?? 0.45) /* density */ && !scenBusy(j.d, 120)) spawnSide(j, rand() < 0.13); }
      const c = j.car; if (!c) continue;
      if (c.a.removed || g < -140 || g > 400) { if (!c.a.removed) c.a.remove(); for (const x of c.extra || []) if (!x.removed) x.remove(); j.car = null; continue; }
      if (c.late && !c.out && c.a.stopped && c.a.s > c.stopS - 1.5 && g - 2.7 >= v * 4 && g - 2.7 <= v * 5.5 + 6 && v > 4) { c.out = true; c.a.go(); stats.pullOuts = (stats.pullOuts || 0) + 1; stats.minPullTTC = Math.min(stats.minPullTTC ?? Infinity, (g - 2.7) / v);
        note('info', `car pulls out late from the ${j.right ? 'right' : 'left'}: ${(g - 2.7).toFixed(0)} m ahead, TTC ${((g - 2.7) / v).toFixed(1)} s`); c.v0 = v; c.vMin = v; }
      if (c.out && c.a.sigSet && c.a.s > c.stopS + 22) c.a.signal = undefined;   // signals: turn done, indicator off (automatic again)
      if (c.out && !c.done) { c.vMin = Math.min(c.vMin, v); if (g < -5 || c.a.d == null && c.a.s > c.stopS + 60) { c.done = true; if (!S.auto && c.v0 - c.vMin >= 8 * KMH) note('good', 'You eased off in time for the car that pulled out late'); } } }
    // (c) following distance behind any vehicle in the lane
    tailCool -= dt; let best = Infinity;
    if (v > 30 * KMH) for (const a of T.actors) { if (!a.solid || a.removed || a.static || a.kind === 'ped') continue; const [f, l] = rel(a.x, a.y);
      if (f < 2 || f > 45 || Math.abs(l) > 1.3 || a.hx * L.hx + a.hy * L.hy < 0.5) continue; best = Math.min(best, (f - a.hl - 2.2) / v); }
    const fs = follow();   // weather: "keep 2 seconds" becomes "keep 3 seconds" in rain (warns below half of that)
    if (best < fs / 2) { tailT += dt; if (tailT > 3 && tailCool <= 0 && !S.auto) { tailCool = 20; tailT = 0; note('warn', `Keep ${fs} seconds${fs > 2 ? ' on a wet road' : ''}: you followed ${best.toFixed(1)} s behind the vehicle ahead for over 3 s`); } } else tailT = 0;
    // collisions with life / ambient vehicles (free steering only: on rails the traffic guard holds the car back)
    if (SIM.poseProvider && !crash && v > 0.5) for (const a of T.actors) { { const fc = window.FREEDRIVE && FREEDRIVE.lastCrash; if (fc && fc.a === a && performance.now() - fc.t < 15000) continue; }   // free steering already reported this crash ("steer away or Backspace"): no second message with a pause
      if (!a.solid || a.removed || a.kind === 'ped' || a.tag === 'scenario' || a.tag === 'parking' /* parking: parking.js / freedrive judge contact with the parked cars of the parking spots (exact boxes) */) continue; const [f, l] = rel(a.x, a.y), al = Math.abs(a.hx * L.hx + a.hy * L.hy) > 0.5;
      if (Math.abs(f) < (al ? a.hl : a.hw) + 2.1 && Math.abs(l) < (al ? a.hw : a.hl) + 0.8) { crash = { a }; note('fault', 'Collision with a vehicle'); SIM.pause('💥 Collision with a vehicle: keep your distance and your lane.  —  press Enter to continue', 's3'); break; } }
  }
  let passId = 0;
  function spawnSide(j, late) {
    const pts = j.pts, h = i => SIM.bearing(pts[Math.max(0, i - 1)], pts[Math.min(pts.length - 1, i + 1)]), lanePts = pts.map((p, i) => shift(p, h(i) + 90, 1.4));   // right-hand side of its road
    // stop where the car's nose reaches the edge of the main road
    let cut = lanePts.length - 1; const need = hw(j.d) + 3.2; while (cut > 1 && Math.abs(project(R, X(lanePts[cut][0]), Y(lanePts[cut][1]), Math.round(j.d / STEP), 15).lat) < need) cut--;
    let path = lanePts.slice(0, cut + 1), stopS = 0; for (let i = 1; i < path.length; i++) stopS += SIM.dist(path[i - 1], path[i]);
    if (stopS < 25) return;
    if (late) for (let d = j.d + 9; d < Math.min(R.len - 20, j.d + 330); d += 5) path.push(off(d, 1.6));   // …then turns into the learner's lane and drives off
    const vS = 8, tL = (j.d - L.d) / Math.max(L.v, 4), s0 = clamp(stopS - vS * Math.max(1, tL - rnd(2, 4.5)), 0, stopS - 6);
    const a = T.spawn({ kind: rand() < 0.8 ? 'car' : 'van', path, speed: late ? Math.min(13.5, lim(j.d) * KMH) : vS, v0: Math.min(vS, 6), s0, tag: 'life', stopAt: [{ at: stopS - 0.3, wait: Infinity }], atEnd: late ? 'remove' : 'stop' });
    a.signal = late && rand() < 0.3 ? null : j.right ? 'right' : 'left';   // signals: indicates the way it will turn; a late puller-out sometimes does not (realistic)
    j.car = { a, late, stopS, out: false, extra: [] }; stats.sideCars = (stats.sideCars || 0) + 1;
    // density: heavy / rush-hour traffic => one or two more cars queue behind it in the side road
    const qp = SIDE_Q[trafLvl()] || 0, wait = lanePts.slice(0, cut + 1);
    for (let k = 1; k <= 2 && rand() < qp / k; k++) { const sk = s0 - k * rnd(9, 13); if (sk < 1) break;
      try { j.car.extra.push(T.spawn({ kind: rand() < 0.8 ? 'car' : 'van', path: wait, speed: vS, v0: Math.min(vS, 6), s0: sk, tag: 'life', stopAt: [{ at: stopS - 0.3, wait: Infinity }], atEnd: 'stop' })); stats.sideQueue = (stats.sideQueue || 0) + 1; } catch (e) { console.warn('life side queue', e); } } }

  // ---------------- tick ----------------
  let lastD = 0, panelT = 0;
  function tick(dt) {
    if (!on || !R || !SIM.route || SIM.loading || S.mode !== 'drive' || S.paused) return;
    tNow += dt; updateLearner();
    if (Math.abs(L.d - lastD) > 70) { clearAll(); passId++; L.prevD = L.d; } else if (L.d < lastD - 0.01 && L.d < 30) passId++;
    lastD = L.d;
    spawnPeds();
    for (let k = peds.length - 1; k >= 0; k--) { const p = peds[k]; if (p.a.removed) { peds.splice(k, 1); continue; }
      try { stepPed(p, dt); } catch (e) { console.error('life ped', e); p.gone = true; }
      const g = p.d - L.d; if ((g < -70 && p.st !== 'cross') || g > 440 || (p.gone && Math.abs(g) > 35)) { p.a.remove(); peds.splice(k, 1); } }
    try { cars(dt); } catch (e) { console.error('life cars', e); }
    if (S.auto && !crash) autopilot();
    panelT -= dt; if (panelT <= 0 && peds.length !== lastN) { panelT = 1; lastN = peds.length; renderPanel(); }
  }
  function enable(v) { on = !!v; store.set('life', on); if (!on) clearAll(); renderPanel(); return on; }
  function onKey(e) { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return; const k = e.key.toLowerCase();
    if (k === 'enter' && crash) { const c = crash; crash = null; try { c.a.remove(); } catch (x) {} const i = peds.indexOf(c); if (i >= 0) peds.splice(i, 1); SIM.resume(); renderPanel(); return; }
    if (k === 'l') SIM.toast(enable(!on) ? 'Life ON: random pedestrians and cars (watch their body language)' : 'Life OFF', '', 1800); }

  let OSM = [];
  const LIFE = window.LIFE = {
    random: true, maxPeds: 12, rand, reseed, peds, log, stats,
    get seed() { return seed; }, get enabled() { return on; }, get route() { return R; }, get crash() { return crash; },
    enable, clear: clearAll, _tick: tick,
    spawn(intent, d, o) { return spawnPed(d, intent, o || {}); },
    async init(sim) {
      if (inited) return; inited = true; SIM = sim; S = SIM.state; T = window.TRAFFIC; if (!T || !T.spawn) { console.warn('life: traffic.js missing'); return; }
      applyPeds(false); if (window.SETTINGS) SETTINGS.on('peds', l => { applyPeds(true); SIM.toast({ few: 'Pedestrians: few', normal: 'Pedestrians: normal', busy: 'Pedestrians: busy' }[l] || 'Pedestrians: ' + l, '', 1800); });   // density
      const q = new URLSearchParams(location.search); reseed(q.has('seed') ? +q.get('seed') : (Date.now() ^ (Math.random() * 1e9)) >>> 0);
      on = q.get('life') === '0' ? false : store.get('life', true);
      try { OSM = ((await (await fetch('../data/osm-nodes.json')).json()).elements || []).filter(e => { const t = e.tags || {}; return t.amenity === 'school' || t.amenity === 'kindergarten' || t.highway === 'bus_stop'; }); } catch (e) { OSM = []; }
      SIM.onRoute(r => { try { clearAll(); R = null; buildRoute(r); lastD = SIM.d; renderPanel(); } catch (e) { console.error('life route', e); } });
      SIM.onTick(tick); addEventListener('keydown', onKey);
      if (SIM.route && SIM.route._len) { buildRoute(SIM.route); lastD = SIM.d; }
      renderPanel();
    },
  };
})();
