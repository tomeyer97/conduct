// Top-down survey picture of the Centre TCS (or any LV95 box): swisstopo aerial photo at 0.1 m with a metre grid and optional overlays,
// used to trace data/tcs-centre.json and to check what the bake draws there against the photo.
//   PW=/path/to/playwright/index.mjs node tools/tcs-crop.mjs <E0> <N0> <E1> <N1> <out.png> [px per metre = 6] [overlay.json] [grid m = 10, 0 = none]
//   overlay.json: [{pts:[[E,N],...], close?, col?, w?, fill?, label?, dash?}]  (LV95 metres)
import { readFileSync } from 'node:fs';
const { chromium } = await import(process.env.PW || 'playwright');
const [a, b_, c_, d_, out, p0, ovf, g0] = process.argv.slice(2), x0 = +a, n0 = +b_, x1 = +c_, n1 = +d_, P = +(p0 || 6), G = g0 === undefined ? 10 : +g0;
const RES = 0.1, Z = 28, TS = 256 * RES, E0 = 2420000, N0 = 1350000;
const tiles = []; for (let c = Math.floor((x0 - E0) / TS); c <= Math.floor((x1 - E0) / TS); c++) for (let w = Math.floor((N0 - n1) / TS); w <= Math.floor((N0 - n0) / TS); w++) tiles.push([`${Z}/${c}/${w}`, E0 + c * TS, N0 - w * TS]);
const ov = ovf && ovf !== '-' ? JSON.parse(readFileSync(ovf, 'utf8')) : [];
const D = { P, x0, n0, x1, n1, w: Math.round((x1 - x0) * P), h: Math.round((n1 - n0) * P), TS, tiles, ov, G };
const b = await chromium.launch(), pg = await b.newPage({ viewport: { width: D.w, height: D.h } }); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
const ok = await pg.evaluate(async D => { const cv = document.getElementById('c'), P = D.P; cv.width = D.w; cv.height = D.h; const c = cv.getContext('2d'), X = e => (e - D.x0) * P, Y = n => (D.n1 - n) * P; let ok = 0;
  await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.drawImage(im, X(t[1]), Y(t[2]), D.TS * P, D.TS * P); ok++; r(); }; im.onerror = r; im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; })));
  const txt = (s, x, y, col = '#fff', px = 11) => { c.font = `bold ${px}px sans-serif`; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
  if (D.G) { c.lineWidth = 1; for (let e = Math.ceil(D.x0 / D.G) * D.G; e < D.x1; e += D.G) { c.strokeStyle = 'rgba(255,255,255,.28)'; c.beginPath(); c.moveTo(X(e), 0); c.lineTo(X(e), D.h); c.stroke(); txt(String(e % 1000), X(e) + 2, D.h - 4, '#9ff', 10); }
    for (let n = Math.ceil(D.n0 / D.G) * D.G; n < D.n1; n += D.G) { c.strokeStyle = 'rgba(255,255,255,.28)'; c.beginPath(); c.moveTo(0, Y(n)); c.lineTo(D.w, Y(n)); c.stroke(); txt(String(n % 1000), 2, Y(n) - 2, '#9ff', 10); } }
  for (const q of D.ov) { if (!q.pts || !q.pts.length) continue; c.beginPath(); q.pts.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); if (q.close) c.closePath(); c.setLineDash(q.dash || []);
    if (q.fill) { c.fillStyle = q.fill; c.fill(); } c.strokeStyle = q.col || '#ff0'; c.lineWidth = q.w || 2; c.stroke(); c.setLineDash([]);
    if (q.dots) for (const p of q.pts) { c.fillStyle = q.col || '#ff0'; c.fillRect(X(p[0]) - 2, Y(p[1]) - 2, 4, 4); }
    if (q.label) txt(q.label, X(q.pts[0][0]) + 4, Y(q.pts[0][1]) - 4, q.col || '#ff0', 11); }
  return ok === D.tiles.length; }, D);
await pg.screenshot({ path: out }); await b.close(); console.log(out, D.w + 'x' + D.h, ok ? 'ok' : 'SOME TILES MISSING');
