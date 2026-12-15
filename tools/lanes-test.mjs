// Headless test of 3d/lanes.js in the first version: loads /3d/?fast&q=1, injects lanes.js (until the coordinator adds the script tag), and
// drives the STATE through surveyed sites — the car is placed on the route geometry (lon/lat from the app's line + a sideways offset), freedrive
// projects it (FREEDRIVE.offset), LANES._tick judges. Everything runs inside one synchronous page.evaluate, so the page's own frame loop cannot
// interleave.   PW=/path/to/playwright/index.mjs node tools/lanes-test.mjs [base url = http://127.0.0.1:8765]
const { chromium } = await import(process.env.PW || 'playwright');
const base = process.argv[2] || 'http://127.0.0.1:8765';
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), pg = await b.newPage({ viewport: { width: 900, height: 560 } });
pg.on('pageerror', e => console.log('PAGE ERROR', e.message));
await pg.goto(base + '/3d/?fast&q=1'); const t0 = Date.now();
await pg.waitForFunction(() => window.SIM && SIM.route && !SIM.loading && window.FREEDRIVE && FREEDRIVE.active, null, { timeout: 240000 });
console.log('loaded in', ((Date.now() - t0) / 1000).toFixed(0), 's');
const pre = await pg.evaluate(() => !!window.LANES);
if (!pre) { await pg.addScriptTag({ url: base + '/3d/lanes.js' }); await pg.evaluate(() => LANES.init(SIM)); }
console.log('LANES', pre ? 'was loaded by the page' : 'injected', await pg.evaluate(() => LANES.data ? Object.keys(LANES.data.routes).length + ' routes with passes' : 'NO DATA'));
async function goto(id, d) { await pg.evaluate(async ([id, d]) => { const k = SIM.ROUTES.findIndex(r => r.id === id); await SIM._selectRoute(k, d); }, [id, d]); await pg.waitForFunction(() => !SIM.loading && FREEDRIVE.active && !FREEDRIVE.parking, null, { timeout: 120000 }); await pg.waitForTimeout(1500); }   // not at d = 0: the route start is a parking exercise (tcs-start.js), where lanes.js does not judge
// each run: the car is first put 300 m back in the assumed lane for 10 s (= a teleport to `from` afterwards). run: [{ from, to, x: lateral (m right of the app line) | fn-string of d, sig: [[d, side|null]…], auto, kmh, pause }] ; first the car is put 300 m back (a tick there), then at `from`
const drive = (name, o) => pg.evaluate(({ name, o }) => { const S = SIM.state, F = FREEDRIVE, car = F._car, rad = Math.PI / 180, T = [], t0 = SIM.toast; SIM.toast = (t, cls) => { T.push((cls === 's3' ? '[FAULT] ' : '') + t); };
  const xf = typeof o.x === 'string' ? new Function('d', 'L', 'return ' + o.x) : () => o.x, v = (o.kmh || 50) / 3.6, dt = 0.05, st0 = { ...LANES.stats }, log0 = LANES.log.length;
  const place = (d, lane) => { const x = lane ? SIM.laneAt(d) + 0.3 : xf(d, n => { const A = LANES.at(d); const l = A && A.lanes.find(l => l.id === n); return l ? l.x : 0; }), p = SIM.pointAt(d), h = SIM.headingAt(d), e = (h + 90) * rad;
    car.lon = p[0] + Math.sin(e) * x / (111320 * Math.cos(p[1] * rad)); car.lat = p[1] + Math.cos(e) * x / 110540; car.h = h; car.v = v; car.gear = 'D'; S.d = d; S.v = v; F._sync(); F._pose(1e-4); S.d = car.d; S.v = v; };
  try { S.auto = !!o.auto; S.paused = null; SIGNALS.set(null);
    place(Math.max(0, o.from - 300), true); for (let i = 0; i < 200; i++) LANES._tick(dt);   /* 10 s far away: the signal memory of the run before is gone */ place(o.from); LANES._tick(dt);   // a jump of 300 m = a teleport to `from`
    let offs = []; for (let d = o.from + v * dt; d <= o.to; d += v * dt) { for (const [sd, side] of o.sig || []) if (d >= sd && d - v * dt < sd) SIGNALS.set(side); if (o.pause && d > o.pause[0] && d < o.pause[1]) S.paused = true; else S.paused = null;
      place(d); if (Math.round(d) % 20 === 0 && d - Math.floor(d) < v * dt) { const l = LANES.laneOf(SIM.d, F.offset); offs.push(Math.round(SIM.d) + ':' + F.offset.toFixed(1) + (l ? '=' + l.id : '')); } LANES._tick(dt); SIGNALS._tick && 0; }
    return { name, toasts: T, faults: T.filter(t => t.startsWith('[FAULT]')).length, stats: Object.fromEntries(Object.keys(st0).map(k => [k, LANES.stats[k] - st0[k]])), log: LANES.log.slice(log0).map(e => e.kind + ': ' + e.msg), offs: offs.join(' ') };
  } finally { SIM.toast = t0; S.auto = false; S.paused = null; SIGNALS.set(null); } }, { name, o });
const show = (r, expect) => { const ok = expect(r); console.log(`\n${ok ? 'PASS' : 'FAIL'}  ${r.name}\n   toasts: ${r.toasts.length ? r.toasts.join('\n           ') : '(none)'}\n   stats ${JSON.stringify(r.stats)} · logged: ${r.log.join(' | ') || '-'}\n   car: ${r.offs}`); return ok; };
let all = true; const T = async (name, o, expect) => { all = show(await drive(name, o), expect) && all; };
const lanesToasts = r => r.toasts.filter(t => /lane|solid|hatch|wrong side/i.test(t) && !/keep right: you are left/i.test(t));
await goto('L-E-GOUMOENS', 9000);
console.log('lane hook: SIM.laneAt (eye, m right of the line) at 9200 / 9300 / 9345 / 9390 / 9440 =', await pg.evaluate(() => [9200, 9300, 9345, 9390, 9440].map(d => +SIM.laneAt(d).toFixed(2))), ' centreShift there:', await pg.evaluate(() => [9300, 9390].map(d => +SIM.centreShift(d).toFixed(2))));
console.log('LANES.at(9390):', await pg.evaluate(() => { const A = LANES.at(9390); return JSON.stringify({ site: A.site, mine: A.mine, oncoming: A.oncoming, lanes: A.lanes.map(l => `${l.id} ${l.dir} x=${l.x.toFixed(1)} w=${l.w}`), req: A.req && A.req.lanes, laneCentre: LANES.laneCentre(9390), onc: LANES.oncomingCentre(9390), requiredAt: LANES.requiredAt(9390).name }); }));
await T('A  bridge, stays in the THROUGH (right) lane, route goes left', { from: 9300, to: 9402, x: 'L("SE-T")' }, r => r.faults === 1 && /Wrong lane: the left lane leads to the A1/.test(r.toasts.join()) && r.stats.hint === 1);
await T('B  bridge, signals left at 9335 and moves into the left pocket 9340-9365', { from: 9300, to: 9402, x: 'd < 9340 ? L("SE-T") : d > 9365 ? L("SE-L") : L("SE-T") + (L("SE-L") - L("SE-T")) * (d - 9340) / 25', sig: [[9335, 'left']] }, r => r.faults === 0 && lanesToasts(r).length === 1 && r.stats.ok === 1 && r.stats.warn === 0);
await T('C  same move WITHOUT a signal', { from: 9300, to: 9402, x: 'd < 9340 ? L("SE-T") : d > 9365 ? L("SE-L") : L("SE-T") + (L("SE-L") - L("SE-T")) * (d - 9340) / 25' }, r => r.faults === 0 && r.stats.warn === 1 && /Lane change to the left without signalling/.test(r.toasts.join()));
await T('D  late swerve: through lane until 9388, then over the solid line into the pocket', { from: 9300, to: 9402, x: 'd < 9388 ? L("SE-T") : d > 9398 ? L("SE-L") : L("SE-T") + (L("SE-L") - L("SE-T")) * (d - 9388) / 10', sig: [[9330, 'left']] }, r => r.faults === 1 && r.log.some(l => /crossed a solid line/.test(l)));
await T('E  in the pocket at the decision point, then back over the solid line to the right at 9390', { from: 9300, to: 9402, x: 'd < 9340 ? L("SE-T") : d < 9365 ? L("SE-T") + (L("SE-L") - L("SE-T")) * (d - 9340) / 25 : d < 9390 ? L("SE-L") : d > 9398 ? L("SE-T") : L("SE-L") + (L("SE-T") - L("SE-L")) * (d - 9390) / 8', sig: [[9335, 'left']] }, r => r.faults === 1 && /crossed a solid line/.test(r.toasts.join()));
await T('F  wrong lane on AUTOPILOT (never judged)', { from: 9300, to: 9402, x: 'L("SE-T")', auto: true }, r => r.faults === 0);
await T('G  teleported INTO the zone (9360), wrong lane (not judged)', { from: 9360, to: 9402, x: 'L("SE-T")' }, r => r.faults === 0 && lanesToasts(r).length === 0);
await T('H  paused while passing the decision point (9375-9395), wrong lane', { from: 9300, to: 9402, x: 'L("SE-T")', pause: [9375, 9395] }, r => r.faults === 0);
await T('I  right wheels on the hatched strip of the bridge (x = +1.6)', { from: 9285, to: 9330, x: 1.6 }, r => r.faults === 1 && /hatched area/.test(r.toasts.join()));
await T('J  in the oncoming lane on the bridge (mapped one-way: freedrive cannot see it)', { from: 9280, to: 9375, x: 'L("NW-T")' }, r => r.faults === 1 && /Wrong side/.test(r.toasts.join()));
// the real autopilot (freedrive physics, stepped by hand) from 9230: does it follow the surveyed path into the left pocket?
const ap = await pg.evaluate(() => { const S = SIM.state, F = FREEDRIVE, car = F._car, out = []; S.d = 9230; F._snap(9230); F._sync(); S.auto = true; const T = [], t0 = SIM.toast; SIM.toast = (t, c) => T.push((c === 's3' ? '[FAULT] ' : '') + t);
  try { for (let i = 0; i < 6000 && car.d < 9399; i++) { F._pose(0.05); S.d = car.d; S.v = Math.abs(car.v); LANES._tick(0.05); if (i % 25 === 0) { const l = LANES.laneOf(car.d, F.offset); out.push(Math.round(car.d) + ':' + F.offset.toFixed(1) + (l ? '=' + l.id : '') + '@' + Math.round(car.v * 3.6)); } } } finally { SIM.toast = t0; S.auto = false; }
  const l = LANES.laneOf(car.d, F.offset); return { end: Math.round(car.d), lane: l && l.id, off: +F.offset.toFixed(2), want: +LANES.laneCentre(car.d).toFixed(2), track: out.join(' '), toasts: T }; });
const apOk = ap.lane === 'SE-L' && Math.abs(ap.off - ap.want) < 0.8 /* the last metres already steer into the left turn */ && !ap.toasts.some(t => t.startsWith('[FAULT]')); all = all && apOk;
console.log(`\n${apOk ? 'PASS' : 'FAIL'}  O  autopilot (pure pursuit on SIM.laneAt) drives 9230 -> ${ap.end}: ends in ${ap.lane} at ${ap.off} m (path ${ap.want})\n   toasts: ${ap.toasts.join(' | ') || '(none)'}\n   car: ${ap.track}`);
await goto('L-A1-N', 11600);
await T('K  L-A1-N north-west over the bridge, stays in the through (right) lane = correct', { from: 11930, to: 12072, x: 'L("NW-T")' }, r => r.faults === 0 && /stay in the right lane/.test(r.toasts.join()) && r.stats.ok === 1);
await T('L  L-A1-N drifts into the left pocket (A1 Lausanne) with a signal, route goes straight', { from: 11930, to: 12060, x: 'd < 12000 ? L("NW-T") : d > 12020 ? L("NW-L") : L("NW-T") + (L("NW-L") - L("NW-T")) * (d - 12000) / 20', sig: [[11995, 'left']] }, r => r.faults === 1 && /Wrong lane: the right lane leads to La Sarraz/.test(r.toasts.join()));
console.log('lane hook on the three-lane road: SIM.laneAt at 12300 / 12600 / 13000 =', await pg.evaluate(() => [12300, 12600, 13000].map(d => +SIM.laneAt(d).toFixed(2))), '· LANES.oncomingCentre(12600) =', await pg.evaluate(() => LANES.oncomingCentre(12600)), '· mineAt 4300 =', await pg.evaluate(() => LANES.mineAt(4300)), '· freeLeft(4300, 3.1) =', await pg.evaluate(() => LANES.freeLeft(4300, 3.1)));
await T('M  Route d\'Eclépens three lanes: in my single lane', { from: 12500, to: 12700, x: 'L("W")', kmh: 80 }, r => r.faults === 0 && lanesToasts(r).length === 0);
await T('N  Route d\'Eclépens: in the middle lane (oncoming overtaking lane, right of the app line + 0.5)', { from: 12800, to: 12950, x: 'L("E-fast") + 0.9', kmh: 80 }, r => r.faults === 1 && /Wrong side/.test(r.toasts.join()));
// second survey: the Crissier exit ramp (left | left | right), where the two routes fork opposite ways at 11651
await goto('L-A1-LSN', 11100);
console.log('LANES.at(11620) on L-A1-LSN:', await pg.evaluate(() => { const A = LANES.at(11620), q = LANES.requiredAt(11620); return JSON.stringify({ site: A.site, lanes: A.lanes.map(l => `${l.id} x=${l.x.toFixed(1)}`), req: q && q.lanes, name: q && q.name, d: q && q.d, laneCentre: LANES.laneCentre(11620) }); }));
await T('P  Crissier ramp, L-A1-LSN (forks RIGHT): in the right lane', { from: 11430, to: 11675, x: 'L("R")', kmh: 60 }, r => r.faults === 0 && r.stats.ok === 1 && r.stats.hint === 1 && /Lane choice: right lane for Bussigny/.test(r.toasts.join()));
await T('Q  Crissier ramp, L-A1-LSN: stays in the LEFT lane', { from: 11430, to: 11655, x: 'L("L1")', kmh: 60 }, r => r.faults === 1 && /Wrong lane: the right lane leads to Bussigny/.test(r.toasts.join()));
await T('R  A1 before the exit, L-A1-LSN: stays in lane 3 past the gore line (misses the exit lane)', { from: 11000, to: 11290, x: 'L("M3")', kmh: 100 }, r => r.faults === 1 && /Wrong lane: the right lane leads to the exit Lausanne-Crissier/.test(r.toasts.join()));
await T('S  Route de Crissier, L-A1-LSN turns right: third lane (straight + right arrow) up to the stop bar', { from: 11745, to: 11836, x: 'L("C")' }, r => r.faults === 1 && /Wrong lane: the right lane leads to Sullens/.test(r.toasts.join()));
await T('T  Route de Buyère: my lane past the first centre pocket', { from: 12100, to: 12250, x: 'L("T") || 1.8' }, r => r.faults === 0 && r.stats.ok === 1);
await goto('L-S-CRISSIER', 11100);
await T('U  Crissier ramp, L-S-CRISSIER (forks LEFT): in the middle lane (2nd left-turn lane)', { from: 11430, to: 11660, x: 'd < 11600 ? L("L1") : L("L2")', sig: [[11585, 'right']], kmh: 60 }, r => r.faults === 0 && r.stats.ok === 1 && /Lane choice: left or middle lane for Crissier/.test(r.toasts.join()));
await T('V  Crissier ramp, L-S-CRISSIER: in the RIGHT lane', { from: 11430, to: 11655, x: 'L("R")', kmh: 60 }, r => r.faults === 1 && /Wrong lane: the left or middle lane leads to Crissier/.test(r.toasts.join()));
await T('W  Route de Crissier east, L-S-CRISSIER turns left at Rue du Timonet: in the middle (through) lane', { from: 12100, to: 12320, x: 'L("B")' }, r => r.faults === 1 && /Wrong lane: the left lane leads to Rue du Timonet/.test(r.toasts.join()) && r.stats.hint === 1);
await T('X  the same, moved to the left lane with a signal at 12200', { from: 12100, to: 12320, x: 'd < 12205 ? L("B") : d > 12235 ? L("A") : L("B") + (L("A") - L("B")) * (d - 12205) / 30', sig: [[12195, 'left']] }, r => r.faults === 0 && r.stats.ok === 1 && r.stats.warn === 0);
await T('Y  Route de Crissier west, L-S-CRISSIER goes straight on at the Route de Buyère junction: third lane', { from: 14500, to: 14598, x: 'L("C")' }, r => r.faults === 0 && r.stats.ok === 1);
await T('Z  last junction, L-S-CRISSIER turns right: middle lane', { from: 14612, to: 14748, x: 'L("B") || 0.1' }, r => r.faults === 1 && /Wrong lane: the right lane leads to Rue de Lausanne/.test(r.toasts.join()));
console.log('\n' + (all ? 'ALL PASS' : 'SOME FAILED')); await b.close(); process.exit(all ? 0 : 1);
