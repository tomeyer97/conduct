// Top-down check picture for the calming data: swisstopo aerial photo at 0.1 m around a stretch of a route, with the route line AS THE APP
// DRIVES IT (magenta: 3d/core.js moves the routes.js line onto the real road centre, tools/calming-shift.mjs; a tick every 10 m with a dot
// every metre across, a number every 20 m; d = metres of the app), the routes.js line where it differs (thin cyan) and every calming pass of
// that route from 3d/calming.json drawn in its real footprint exactly as 3d/calming.js places it (site lon/lat projected onto the app line;
// yellow = central island, orange = kerb extension / pinch, dashed = `free` or `nodraw`), so a site can be checked / measured by eye.
// The label of a pass gives x (vs the app line) and x0 (vs the routes.js line: ref.x in data/calming.json is in THAT frame).
//   PW=/path/to/playwright/index.mjs node tools/calming-crop.mjs <routeId> <d0> <d1> <out.png> [px per metre = 10] [margin m = 14] [plain]
//   'plain' as the last argument: no calming overlay (to see the photo underneath)
import { readFileSync } from 'node:fs';
import { ROOT, lv95 } from './next-bake-src.mjs';
import { appRoute } from './calming-shift.mjs';
const { chromium } = await import(process.env.PW || 'playwright');
const [id, a0, a1, out, ppm0, m0, plain] = process.argv.slice(2), A = appRoute(id), A0 = appRoute(id, true), d0 = +a0, d1 = +a1, P = +(ppm0 || 10), M = +(m0 || 14);
const RES = 0.1, Z = 28, TS = 256 * RES, E0 = 2420000, N0 = 1350000;
const rad = Math.PI / 180, at = d => lv95(...A.pointAt(d)), nrm = d => { const h = A.headingAt(d) * rad; return [Math.cos(h), -Math.sin(h)]; };   // unit vector to the RIGHT of travel (E, N), along core's headingAt like LL() in 3d/calming.js
const lat = (d, x) => { const p = at(d), n = nrm(d); return [p[0] + n[0] * x, p[1] + n[1] * x]; };
const pts = []; for (let d = d0; d <= d1; d += 1) pts.push([...at(d), d]);
const pts0 = []; if (A.shifted) for (let d = d0; d <= d1; d += 1) pts0.push(lv95(...A0.pointAt(d)));
const x0 = Math.min(...pts.map(p => p[0])) - M, x1 = Math.max(...pts.map(p => p[0])) + M, n0 = Math.min(...pts.map(p => p[1])) - M, n1 = Math.max(...pts.map(p => p[1])) + M;
const tiles = []; for (let c = Math.floor((x0 - E0) / TS); c <= Math.floor((x1 - E0) / TS); c++) for (let w = Math.floor((N0 - n1) / TS); w <= Math.floor((N0 - n0) / TS); w++) tiles.push([`${Z}/${c}/${w}`, E0 + c * TS, N0 - w * TS]);
const CAL = JSON.parse(readFileSync(ROOT + '3d/calming.json', 'utf8')), sstep = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t), polys = [];
// same footprint as extents() in 3d/calming.js
const extents = (q, u) => { const a = Math.abs(u), sh = q.sh; if (a > sh.core / 2 + sh.taper) return []; const t = a <= sh.core / 2 ? 0 : sstep((a - sh.core / 2) / sh.taper), f = (i, o) => i + (o - i) * t;
  if (q.side === 'C') { const w = sh.half * (1 - t); return [[q.x - w, q.x + w]]; }
  const R = [q.x + f(q.iR, q.oR), q.x + q.oR + 0.6], L = [q.x - q.oL - 0.6, q.x - f(q.iL, q.oL)]; return q.side === 'R' ? [R] : q.side === 'L' ? [L] : [R, L]; };
if (!plain) for (const e of (CAL.routes[id] || [])) { if (e.d < d0 - 60 || e.d > d1 + 60) continue; const st = CAL.sites[e.s], sh = (st.own && st.shape) || CAL.shapes[e.kind], half = sh.core / 2 + sh.taper;
  const g = A.project([st.lon, st.lat], e.d), sw = e.side === 'B' && e.rev, q = { side: e.side, x: g.x, d: g.d, sh, iR: sw ? sh.innerL : sh.inner, oR: sw ? sh.outerL : sh.outer, iL: e.side === 'B' ? (sw ? sh.inner : sh.innerL) : sh.inner, oL: e.side === 'B' ? (sw ? sh.outer : sh.outerL) : sh.outer };
  const n = extents(q, 0).length;
  for (let k = 0; k < n; k++) { const lo = [], hi = []; for (let u = -half; u <= half + 1e-6; u += 0.5) { const ex = extents(q, u)[k]; if (!ex) continue; lo.push(lat(q.d + u, ex[0])); hi.push(lat(q.d + u, ex[1])); }
    polys.push({ key: k ? '' : `${e.key} @${g.d.toFixed(1)} ${e.side}${e.yield ? '/' + e.yield : ''} x${g.x.toFixed(2)} x0 ${e.x0}`, side: e.side, dash: !!(st.free || st.nodraw), c: lat(q.d, q.x), pts: [...lo, ...hi.reverse()] }); } }
const ticks = []; for (let d = Math.ceil(d0 / 10) * 10; d <= d1; d += 10) ticks.push([d, lat(d, -1.2), lat(d, 1.2), lat(d, 0), [-5, -4, -3, -2, -1, 1, 2, 3, 4, 5].map(x => lat(d, x))]);
const D = { P, x0, n1, w: Math.round((x1 - x0) * P), h: Math.round((n1 - n0) * P), TS, tiles, pts, pts0, polys, ticks, title: `${id} ${d0}-${d1} m · north up · ${P} px/m · magenta = the app's line${A.shifted ? ' (cyan = routes.js)' : ' (not moved)'} · dots every 1 m across${plain ? ' · photo only' : ''}` };
const b = await chromium.launch(), pg = await b.newPage({ viewport: { width: D.w, height: D.h } }); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
const ok = await pg.evaluate(async D => { const cv = document.getElementById('c'), P = D.P; cv.width = D.w; cv.height = D.h; const c = cv.getContext('2d'), X = e => (e - D.x0) * P, Y = n => (D.n1 - n) * P; let ok = 0;
  await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.drawImage(im, X(t[1]), Y(t[2]), D.TS * P, D.TS * P); ok++; r(); }; im.onerror = r; im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; })));
  const txt = (s, x, y, col = '#fff', px = 12) => { c.font = `bold ${px}px sans-serif`; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
  if (D.pts0.length) { c.beginPath(); D.pts0.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = 'rgba(0,229,255,.7)'; c.lineWidth = 1; c.stroke(); }
  c.beginPath(); D.pts.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = 'rgba(255,43,214,.8)'; c.lineWidth = 1; c.stroke();
  for (const t of D.ticks) { c.beginPath(); c.moveTo(X(t[1][0]), Y(t[1][1])); c.lineTo(X(t[2][0]), Y(t[2][1])); c.strokeStyle = '#ff2bd6'; c.lineWidth = 1.5; c.stroke(); for (const m of t[4]) { c.fillStyle = '#ff2bd6'; c.fillRect(X(m[0]) - 1, Y(m[1]) - 1, 2, 2); } if (t[0] % 20 === 0) txt(String(t[0]), X(t[4][9][0]) + 4, Y(t[4][9][1]) + 4, '#fff', 11); }
  for (const q of D.polys) { c.beginPath(); q.pts.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.closePath(); c.setLineDash(q.dash ? [5, 4] : []); c.strokeStyle = q.side === 'C' ? '#ff0' : '#f80'; c.lineWidth = 1.5; c.stroke(); c.setLineDash([]); if (q.key) txt(q.key, X(q.c[0]) + 30, Y(q.c[1]) - 30, '#ff0', 12); }
  const a = D.pts[0]; txt('START', X(a[0]) + 6, Y(a[1]) + 16, '#ff0'); txt(D.title, 6, 16, '#ff0', 13); return ok === D.tiles.length; }, D);
await pg.screenshot({ path: out }); await b.close(); console.log(out, D.w + 'x' + D.h, ok ? 'ok' : 'SOME TILES MISSING');
