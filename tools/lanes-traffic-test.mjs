// Headless check of "other traffic in the surveyed lanes" (3d/lanes.js trafficSide, asked by 3d/traffic.js makePath) in the first version:
// spawns route-path vehicles at given d with their NOMINAL side and prints where they really stand (metres right of the app's route line)
// against LANES.at(d); then the same with LANES.cfg.traffic = false (= the old fixed offsets). Outside the surveyed passes both must agree.
//   PW=/path/to/playwright/index.mjs node tools/lanes-traffic-test.mjs [base url = http://127.0.0.1:8765]
const { chromium } = await import(process.env.PW || 'playwright');
const base = process.argv[2] || 'http://127.0.0.1:8765';
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }), pg = await b.newPage({ viewport: { width: 900, height: 560 } });
pg.on('pageerror', e => console.log('PAGE ERROR', e.message));
await pg.goto(base + '/3d/?fast&q=1'); await pg.waitForFunction(() => window.SIM && SIM.route && !SIM.loading && window.FREEDRIVE && FREEDRIVE.active && window.LANES && LANES.data && LANES.trafficSide, null, { timeout: 240000 });
async function goto(id, d) { await pg.evaluate(async ([id, d]) => { await SIM._selectRoute(SIM.ROUTES.findIndex(r => r.id === id), d); }, [id, d]); await pg.waitForFunction(() => !SIM.loading, null, { timeout: 120000 }); await pg.waitForTimeout(1200); }
// one vehicle per (d, side, dir, pick): spawned AT d (a path of 60 m from there), its offset from the route line read from its position, then removed
const probe = list => pg.evaluate(list => { const rad = Math.PI / 180, out = [];
  const offOf = (a, d) => { const p = SIM.pointAt(d), h = SIM.headingAt(d) * rad, ll = a.lonlat, e = (ll[0] - p[0]) * 111320 * Math.cos(p[1] * rad), n = (ll[1] - p[1]) * 110540; return e * Math.cos(h) - n * Math.sin(h); };
  for (const [d, side, dir, pick] of list) { const res = {}; for (const on of [true, false]) { LANES.cfg.traffic = on;
      const a = TRAFFIC.spawn({ kind: 'car', path: { route: SIM.route, from: d, to: d + dir * 60, side, pick }, speed: 0, tag: 'probe' }); res[on ? 'on' : 'off'] = +offOf(a, d).toFixed(2); a.remove(); } LANES.cfg.traffic = true;
    const A = LANES.at(d); out.push({ d, side, dir, pick, ...res, lanes: A ? A.lanes.filter(l => l.kind !== 'hatch' && l.kind !== 'island').map(l => `${l.id}${l.dir > 0 ? '→' : '←'}${l.kind === 'through' ? '' : '(' + l.kind + ')'} ${l.x.toFixed(2)}`).join(' · ') : '(no pass)' }); }
  return out; }, list);
let all = true; const near = (v, t, tol = 0.25) => Math.abs(v - t) <= tol;
const show = (title, rows, ok) => { console.log('\n' + title); for (const r of rows) { const good = ok(r); all = all && good; console.log(`  ${good ? 'ok  ' : 'FAIL'} d=${r.d} nominal ${r.side} ${r.dir > 0 ? 'with' : 'against'} pick ${r.pick}: now ${r.on}, before ${r.off}   | ${r.lanes}`); } };
const laneX = (r, id) => { const m = r.lanes.match(new RegExp('(?:^| )' + id + '[→←](?:\\([a-z]+\\))? (-?[\\d.]+)')); return m ? +m[1] : NaN; };
await goto('L-A1-N', 12800);
show("Route d'Eclépens (L-A1-N), ONCOMING cars, pick 0.2 = their right-hand lane (E-slow), pick 0.9 = their overtaking lane (E-fast)",
  await probe([12600, 12800, 13000, 13200].flatMap(d => [[d, -1.65, -1, 0.2], [d, -1.65, -1, 0.9]])), r => near(r.on, laneX(r, r.pick < 0.7 ? 'E-slow' : 'E-fast')) && near(r.off, -1.65, 0.1));
show("Route d'Eclépens, cars WITH the route (my single lane W)", await probe([12600, 13000].map(d => [d, 1.6, 1, 0.5])), r => near(r.on, laneX(r, 'W')) && near(r.off, 1.6, 0.1));
show('the overtaking lane ends at the hatching (12445): an E-fast car has merged into E-slow by 12400', await probe([[12470, -1.65, -1, 0.9], [12400, -1.65, -1, 0.9], [12360, -1.65, -1, 0.9]]), r => r.d > 12445 ? near(r.on, laneX(r, 'E-fast'), 0.6) : near(r.on, laneX(r, 'E-slow'), 0.3));
show('La Sarraz bridge (L-A1-N 11926-12072): with the route = the through lane, not the pocket', await probe([[12030, 1.6, 1, 0.5]]), r => near(r.on, laneX(r, 'NW-T')));
show('outside the surveyed passes: unchanged', await probe([[5000, -1.65, -1, 0.2], [5000, 1.6, 1, 0.5], [9000, -1.65, -1, 0.9], [9000, 1.6, 1, 0.5], [15500, -1.65, -1, 0.3]]), r => r.lanes === '(no pass)' && near(r.on, r.off, 0.01));
show('parked cars, cyclists and the far carriageway keep their offset inside a pass', await probe([[12800, 4.55, 1, 0.5], [12800, -4.55, 1, 0.5], [12800, -2.7, -1, 0.5], [12800, 3.2, 1, 0.5], [12800, -12.65, -1, 0.5]]), r => near(r.on, r.off, 0.01));
await goto('L-E-GOUMOENS', 9000);
show('La Sarraz bridge (L-E-GOUMOENS, the route turns left into the pocket): with the route = through lane, then the pocket', await probe([[9310, 1.6, 1, 0.5], [9395, 1.6, 1, 0.5]]), r => near(r.on, laneX(r, r.d < 9330 ? 'SE-T' : 'SE-L'), 0.4));
// the real ambient spawner: let the simulation run on the three-lane road and look at what it put there
await goto('L-A1-N', 12900);
const amb = await pg.evaluate(async () => { const rad = Math.PI / 180, seen = new Map(); SIM.state.auto = true; const t0 = performance.now();
  while (performance.now() - t0 < 45000) { await new Promise(r => setTimeout(r, 500));
    for (const a of TRAFFIC.actors) { if (a.removed || a.tag !== 'ambient' || a.static || a.kind === 'bike' || !a.P || a.P.route !== SIM.route || a.d == null) continue; const A = LANES.at(a.d); if (!A) continue;
      const p = SIM.pointAt(a.d), h = SIM.headingAt(a.d) * rad, ll = a.lonlat, off = (ll[0] - p[0]) * 111320 * Math.cos(p[1] * rad) * Math.cos(h) - (ll[1] - p[1]) * 110540 * Math.sin(h);
      let best = null; for (const l of A.lanes) if (l.kind === 'through' && (!best || Math.abs(off - l.x) < Math.abs(off - best.x))) best = l;
      const k = TRAFFIC.actors.indexOf(a) + ':' + a.kind + (a.P.dir > 0 ? ' with' : ' against') + ' nominal ' + a.P.side; const e = seen.get(k) || { n: 0, max: 0, lanes: new Set(), wrongDir: 0 }; e.n++; e.max = Math.max(e.max, Math.abs(off - best.x)); e.lanes.add(best.id); if ((a.P.dir > 0 ? 1 : -1) !== best.dir) e.wrongDir++; seen.set(k, e); } }
  SIM.state.auto = false; return { d: Math.round(SIM.d), cars: [...seen].map(([k, e]) => ({ k, n: e.n, max: +e.max.toFixed(2), lanes: [...e.lanes].join('+'), wrongDir: e.wrongDir })) }; });
console.log(`\nambient traffic on Route d'Eclépens, 45 s on autopilot (learner now at d=${amb.d}): every sample of every ambient vehicle inside the pass`);
for (const c of amb.cars) { const good = c.max <= 0.35 && !c.wrongDir; all = all && good; console.log(`  ${good ? 'ok  ' : 'FAIL'} ${c.k}: ${c.n} samples in lane ${c.lanes}, at most ${c.max} m off its centre${c.wrongDir ? ', ' + c.wrongDir + ' samples in a lane of the other direction' : ''}`); }
if (!amb.cars.length) console.log('  (no ambient vehicle was inside the pass in that time: not a failure, nothing shown)');
console.log('\n' + (all ? 'ALL PASS' : 'SOME FAILED')); await b.close(); process.exit(all ? 0 : 1);
