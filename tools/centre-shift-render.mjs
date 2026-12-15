// Before / after pictures of the centre shift (3d/core.js shiftLine) over the swisstopo aerial photo, one PNG per audit window:
// left = the route line as it was, right = the moved line. Magenta = route line (white numbers = metres along the route),
// green dots = the learner's lane (1.6 m right), red dots = oncoming traffic (1.6 m left). Uses the windows of tools/road-audit-windows.mjs.
//   PW=/path/to/playwright/index.mjs node tools/centre-shift-render.mjs <outDir> <route>:<d> [<route>:<d> ...]
import { readFileSync } from 'node:fs';
import { ROOT, lv95 } from './next-bake-src.mjs';
import { shifted } from './centre-shift-check.mjs';
const { chromium } = await import(process.env.PW || 'playwright');
const W = JSON.parse(readFileSync(ROOT + 'tools/.cache/road-audit/windows.json')), O = JSON.parse(readFileSync(ROOT + '3d/next/graph.json')).origin, out = process.argv[2];
const b = await chromium.launch(), pg = await b.newPage(); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
for (const a of process.argv.slice(3)) { const [id, d] = a.split(':'), D = W.find(w => w.route === id && +d >= w.d0 && +d < w.d1); if (!D) { console.log('no window for', a); continue; }
  const { r, o } = shifted(id), at = (L, c, d) => { d = Math.max(0, Math.min(c.at(-1), d)); let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; } const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1), q = lv95(L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t); return [q[0] - O.E, -(q[1] - O.N)]; };
  const pts = (L, c) => { const P = []; for (let x = D.d0; x <= D.d1; x += 2) P.push([...at(L, c, x), x]); return P; };
  const J = { ...D, roads: null, A: pts(r.line, r._cum), B: pts(o.line, o.cum) }, wd = Math.round((D.x1 - D.x0) * D.PPM), ht = Math.round((D.z1 - D.z0) * D.PPM); await pg.setViewportSize({ width: wd * 2 + 6, height: ht });
  const ok = await pg.evaluate(async D => { const cv = document.getElementById('c'), P = D.PPM, w = Math.round((D.x1 - D.x0) * P); cv.width = w * 2 + 6; cv.height = Math.round((D.z1 - D.z0) * P); const c = cv.getContext('2d'); let ok = 0;
    const ims = await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { ok++; r([im, t]); }; im.onerror = () => r(null); im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; })));
    const txt = (s, x, y, col = '#fff', px = 12) => { c.font = `bold ${px}px sans-serif`; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
    [[D.A, 0, 'BEFORE (route line as mapped)'], [D.B, w + 6, 'AFTER (line moved onto the real centre)']].forEach(([pts, ox, title]) => { const X = x => ox + (x - D.x0) * P, Y = z => (z - D.z0) * P;
      c.save(); c.beginPath(); c.rect(ox, 0, w, cv.height); c.clip(); for (const q of ims) if (q) c.drawImage(q[0], X(q[1][1]), Y(q[1][2]), D.TS * P, D.TS * P);
      const off = (i, o) => { const p = pts[i], a = pts[Math.max(0, i - 1)], q = pts[Math.min(pts.length - 1, i + 1)], l = Math.hypot(q[0] - a[0], q[1] - a[1]) || 1; return [X(p[0] - (q[1] - a[1]) / l * o), Y(p[1] + (q[0] - a[0]) / l * o)]; };
      for (let i = 0; i < pts.length; i += 3) { let p = off(i, 1.6); c.fillStyle = '#3f6'; c.fillRect(p[0] - 1.2, p[1] - 1.2, 2.4, 2.4); p = off(i, -1.6); c.fillStyle = '#f33'; c.fillRect(p[0] - 1.2, p[1] - 1.2, 2.4, 2.4); }
      c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = '#ff2bd6'; c.lineWidth = 1.2; c.stroke();
      for (const p of pts) if (p[2] % 50 === 0) { c.fillStyle = '#ff2bd6'; c.beginPath(); c.arc(X(p[0]), Y(p[1]), 2.5, 0, 7); c.fill(); txt(String(p[2]), X(p[0]) + 6, Y(p[1]) - 5); }
      txt(`${D.id}  ${title}`, ox + 6, 16, '#ff0', 13); c.restore(); });
    return ok === D.tiles.length; }, J);
  await pg.screenshot({ path: `${out}/shift_${D.id}.png` }); console.log(`${out}/shift_${D.id}.png`, ok ? '' : '(tiles missing)', wd * 2, 'x', ht); }
await b.close();
