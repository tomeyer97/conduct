// Road audit, step 2: one PNG per window of tools/.cache/road-audit/windows.json: swisstopo aerial photo (0.25 m) + what the system believes.
//   cyan outline = a road as the 3D world draws it (edges; dashed = its centre line; label = class, one-way arrow ">>" or "two-way", lanes, width)
//   magenta line + white numbers = the route line and metres along the route
//   green dots = where the learner's lane is assumed (1.6 m right of the route line) · red dots = where ONCOMING traffic is placed (1.6 m left)
//   PW=/path/to/playwright/index.mjs node tools/road-audit-render.mjs [from] [to]
import { readFileSync, existsSync } from 'node:fs';
import { ROOT } from './next-bake-src.mjs';
const { chromium } = await import(process.env.PW || 'playwright');
const OUT = ROOT + 'tools/.cache/road-audit/', W = JSON.parse(readFileSync(OUT + 'windows.json')), from = +(process.argv[2] || 0), to = +(process.argv[3] || W.length);
const b = await chromium.launch(), pg = await b.newPage({ viewport: { width: 800, height: 800 } }); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
let done = 0, bad = 0;
for (let i = from; i < Math.min(to, W.length); i++) { const D = W[i], f = OUT + D.id + '.png'; if (existsSync(f) && !process.env.FORCE) continue;
  const wd = Math.round((D.x1 - D.x0) * D.PPM), ht = Math.round((D.z1 - D.z0) * D.PPM); await pg.setViewportSize({ width: wd, height: ht });
  const ok = await pg.evaluate(async D => { const cv = document.getElementById('c'), P = D.PPM; cv.width = Math.round((D.x1 - D.x0) * P); cv.height = Math.round((D.z1 - D.z0) * P); const c = cv.getContext('2d'), X = x => (x - D.x0) * P, Y = z => (z - D.z0) * P; let ok = 0;
    await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.drawImage(im, X(t[1]), Y(t[2]), D.TS * P, D.TS * P); ok++; r(); }; im.onerror = r; im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; })));
    const txt = (s, x, y, col = '#fff', px = 12) => { c.font = `bold ${px}px sans-serif`; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
    for (const r of D.roads) { for (const sg of [1, -1]) { c.beginPath(); r.s.forEach((s, i) => { const x = X(s[0] + s[2] * r.w / 2 * sg), y = Y(s[1] + s[3] * r.w / 2 * sg); i ? c.lineTo(x, y) : c.moveTo(x, y); }); c.strokeStyle = r.st === 1 ? '#7df' : '#00ffff'; c.lineWidth = 1.3; c.stroke(); }
      c.beginPath(); r.s.forEach((s, i) => i ? c.lineTo(X(s[0]), Y(s[1])) : c.moveTo(X(s[0]), Y(s[1]))); c.setLineDash([5, 6]); c.strokeStyle = 'rgba(0,255,255,.75)'; c.lineWidth = 1; c.stroke(); c.setLineDash([]);
      const m = r.s[r.s.length >> 1]; if (r.s.length > 8) txt(`${r.k.replace('unclassified', 'uncl').replace('residential', 'resid').replace('motorway', 'mway')} ${r.oneway ? '>>1way' : '2way'}${r.lanes ? ' L' + r.lanes : ''} ${r.w}m`, X(m[0]) + 4, Y(m[1]) + 14, '#9ff', 11); }
    const off = (i, o) => { const p = D.pts[i], a = D.pts[Math.max(0, i - 1)], q = D.pts[Math.min(D.pts.length - 1, i + 1)], l = Math.hypot(q[0] - a[0], q[1] - a[1]) || 1; return [X(p[0] - (q[1] - a[1]) / l * o), Y(p[1] + (q[0] - a[0]) / l * o)]; };
    for (let i = 0; i < D.pts.length; i += 3) { let p = off(i, 1.6); c.fillStyle = '#3f6'; c.fillRect(p[0] - 1.2, p[1] - 1.2, 2.4, 2.4); p = off(i, -1.6); c.fillStyle = '#f33'; c.fillRect(p[0] - 1.2, p[1] - 1.2, 2.4, 2.4); }
    c.beginPath(); D.pts.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = '#ff2bd6'; c.lineWidth = 1.5; c.stroke();
    for (const p of D.pts) if (p[2] % 50 === 0) { c.fillStyle = '#ff2bd6'; c.beginPath(); c.arc(X(p[0]), Y(p[1]), 3, 0, 7); c.fill(); txt(String(p[2]), X(p[0]) + 6, Y(p[1]) - 5); }
    const a = D.pts[0], e = D.pts[D.pts.length - 1]; txt('START', X(a[0]) + 6, Y(a[1]) + 16, '#ff0'); txt('END', X(e[0]) + 6, Y(e[1]) + 16, '#ff0'); txt(`${D.id}  ${D.d0}-${D.d1} m  north up  ${Math.round(D.x1 - D.x0)} x ${Math.round(D.z1 - D.z0)} m`, 6, 16, '#ff0', 13);
    return ok === D.tiles.length; }, D);
  if (!ok) bad++; await pg.screenshot({ path: f }); done++; if (done % 20 === 0) console.log(done, 'rendered', i, '/', W.length, bad ? bad + ' with missing tiles' : ''); }
console.log('done', done, 'bad', bad); await b.close();
