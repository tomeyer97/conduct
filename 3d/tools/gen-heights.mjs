// Precomputes the static terrain heights the 3D drive needs at start-up -> ../heights.json (read by core.js, see "heights.json" there).
// It drives the app itself in a headless browser (so the numbers come from exactly the same swisstopo terrain + the same code paths):
// one page load per route with ?genheights (= ignore the existing file, sample everything live), then SIM._dumpHeights().
// Run again whenever routes.js, bridges.json, the signs / landmarks / parking data change:
//   PW=/path/to/node_modules/playwright/index.mjs node 3d/tools/gen-heights.mjs [http://127.0.0.1:8765/3d/]
// (a missing or stale heights.json is harmless: the app falls back to live sampling for whatever is not in it.)
import fs from 'fs'; import path from 'path'; import { fileURLToPath } from 'url';
const { chromium } = await import(process.env.PW || 'playwright');
// --from <k> : only the routes from index k (0-based) on are sampled and MERGED into the existing heights.json (new routes appended to routes.js)
const fromArg = process.argv.indexOf('--from'), FROM = fromArg > 0 ? +process.argv[fromArg + 1] : 0;
const base = process.argv.slice(2).find((a, i, A) => /^https?:/.test(a)) || 'http://127.0.0.1:8765/3d/';
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'heights.json');
const res = { generated: new Date().toISOString(), routes: {}, pts: {} };
if (FROM > 0 && fs.existsSync(out)) { const old = JSON.parse(fs.readFileSync(out, 'utf8')); Object.assign(res.routes, old.routes); Object.assign(res.pts, old.pts); }
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
try {
  let n = FROM + 1;
  for (let k = FROM; k < n; k++) {
    const pg = await b.newPage({ viewport: { width: 800, height: 450 } });
    await pg.addInitScript(k => { try { localStorage.setItem('3d:ri', String(k)); } catch {} }, k);
    await pg.goto(base + '?genheights&fast&q=0&rails&traffic=light&cockpit=off&facades=0&nowarm', { waitUntil: 'domcontentloaded' });
    await pg.waitForFunction(() => window.SIM && SIM.route && SIM.route._h && !SIM.loading, null, { timeout: 300000 });
    await pg.waitForTimeout(9000);   // lights / road works / parking sample their props after the route is set
    const d = await pg.evaluate(() => ({ n: SIM.ROUTES.length, id: SIM.route.id, dump: SIM._dumpHeights() }));
    n = d.n; if (FROM > 0) { for (const id in d.dump.routes) if (!(id in res.routes) || id === d.id) res.routes[id] = d.dump.routes[id]; for (const q in d.dump.pts) if (!(q in res.pts)) res.pts[q] = d.dump.pts[q]; }
    else { Object.assign(res.routes, d.dump.routes); Object.assign(res.pts, d.dump.pts); }
    console.log(`route ${k + 1}/${n} ${d.id}: ${res.routes[d.id] ? res.routes[d.id].n : 0} vertices, ${Object.keys(d.dump.pts).length} points`);
    await pg.close();
  }
} finally { await b.close(); }
fs.writeFileSync(out, JSON.stringify(res));
console.log('wrote', out, (fs.statSync(out).size / 1024).toFixed(0) + ' kB,', Object.keys(res.routes).length, 'routes,', Object.keys(res.pts).length, 'points');
