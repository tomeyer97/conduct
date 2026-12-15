// Survey / check pictures for the lane model (data/lanes.json -> 3d/lanes.json, tools/lanes.mjs), on the swisstopo 0.1 m aerial photo.
//   PW=/path/to/playwright/index.mjs node tools/lanes-crop.mjs strip <routeId> <d0> <d1> <out.png> [lanes] [half=14] [row=100] [ppm=8]
//       the road STRAIGHTENED along the route: x = metres along the route (the app's d, tools/geo.mjs), y = metres right (+, down) / left (-, up)
//       of the ORIGINAL route line (routes.js, before the centre shift of 3d/core.js; the cyan line is the shifted line = the app's line).
//       A grid line every metre sideways (bold every 5) and every 10 m along: lane centres and widths can be read off directly.
//   PW=... node tools/lanes-crop.mjs map <routeId> <d0> <d1> <out.png> [lanes] [ppm=8] [margin=25]
//       north-up crop with the route line and ticks every 10 m.
//   'lanes' draws every pass of that route from 3d/lanes.json: lane edges (green = a lane of mine, red = oncoming, yellow = turn pocket,
//   white hatching = hatched area, blue = bus / cycle), lane centre dotted, arrows as text, solid lines in orange, the decision point as a bar.
import { readFileSync, existsSync } from 'node:fs';
import { ROOT, lv95 } from './next-bake-src.mjs';
import { route, pointAt } from './geo.mjs';
import { shifted } from './centre-shift-check.mjs';
const { chromium } = await import(process.env.PW || 'playwright');
const [mode, id, a0, a1, out, ...rest] = process.argv.slice(2), withLanes = rest.includes('lanes'), num = (k, v) => { const a = rest.find(x => x.startsWith(k + '=')); return a ? +a.slice(k.length + 1) : v; };
const r = route(id), d0 = +a0, d1 = +a1, RES = 0.1, Z = 28, TS = 256 * RES, E0 = 2420000, N0 = 1350000;
const at = d => lv95(...pointAt(r, d)), nrm = d => { const a = at(d - 1.5), b = at(d + 1.5), l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]; };   // unit vector to the RIGHT of travel (E, N)
const lat = (d, x) => { const p = at(d), n = nrm(d); return [p[0] + n[0] * x, p[1] + n[1] * x]; };
let shiftAt = () => 0; try { const { o } = shifted(id); if (o && o.shift) shiftAt = d => { const s = o.shift, x = Math.max(0, Math.min(s.length - 1.001, d / 5)), k = Math.floor(x); return s[k] + (s[k + 1] - s[k]) * (x - k); }; } catch (e) { console.error('no shift:', e.message); }
const LJ = withLanes && existsSync(ROOT + '3d/lanes.json') ? JSON.parse(readFileSync(ROOT + '3d/lanes.json', 'utf8')) : null;
const passes = LJ ? (LJ.routes[id] || []).filter(p => p.d1 > d0 && p.d0 < d1) : [];
const xAt = (p, a, d) => { const k = (d - p.d0) / LJ.step, i = Math.floor(k); if (k < 0 || i >= a.length || a[i] == null) return null; const b = a[Math.min(a.length - 1, i + 1)]; return b == null ? a[i] : a[i] + (b - a[i]) * (k - i); };
const COL = { mine: '#3df07a', onc: '#ff5a5a', pocket: '#ffd23d', hatch: '#ffffff', bus: '#4fa3ff', cycle: '#4fa3ff', island: '#ffffff' };
// overlay as polylines in (d, x): [{pts:[[d,x]...], col, w, dash, label}]
const ov = [];
for (const p of passes) { for (const l of p.lanes) { const col = l.kind === 'hatch' || l.kind === 'island' ? COL.hatch : l.kind === 'bus' || l.kind === 'cycle' ? COL[l.kind] : l.dir < 0 ? COL.onc : l.kind === 'pocket' ? COL.pocket : COL.mine;
    const c = [], e1 = [], e2 = []; for (let d = Math.max(p.d0, d0); d <= Math.min(p.d1, d1); d += 1) { const x = xAt(p, l.x, d); if (x == null) continue; c.push([d, x]); e1.push([d, x - l.w / 2]); e2.push([d, x + l.w / 2]); }
    if (!c.length) continue; const req = p.req && p.req.lanes.includes(l.id);
    ov.push({ pts: c, col, w: 1, dash: [3, 5] }, { pts: e1, col, w: req ? 2.5 : 1.3 }, { pts: e2, col, w: req ? 2.5 : 1.3 });
    const m = c[Math.floor(c.length / 2)]; ov.push({ label: `${l.id}${l.arrows ? ' [' + l.arrows + ']' : ''}${req ? ' REQUIRED' : ''}`, at: m, col }); }
  for (const s of p.solid || []) { const q = []; for (let d = Math.max(s.d0, d0); d <= Math.min(s.d1, d1); d += 1) { const x = xAt({ d0: s.d0 }, s.x, d); if (x != null) q.push([d, x]); } if (q.length) ov.push({ pts: q, col: '#ff8a00', w: 2.5 }); }
  if (p.req && p.req.d >= d0 && p.req.d <= d1) ov.push({ pts: [[p.req.d, -9], [p.req.d, 9]], col: '#ff2bd6', w: 2 }, { label: 'DECIDE ' + p.req.d, at: [p.req.d, -9], col: '#ff2bd6' });
  if (p.req && p.req.hint >= d0 && p.req.hint <= d1) ov.push({ pts: [[p.req.hint, -9], [p.req.hint, 9]], col: '#9be', w: 1 }, { label: 'hint ' + p.req.hint, at: [p.req.hint, -9], col: '#9be' }); }
const b = await chromium.launch(), tilesFor = (x0, x1, n0, n1) => { const t = []; for (let c = Math.floor((x0 - E0) / TS); c <= Math.floor((x1 - E0) / TS); c++) for (let w = Math.floor((N0 - n1) / TS); w <= Math.floor((N0 - n0) / TS); w++) t.push([`${Z}/${c}/${w}`, E0 + c * TS, N0 - w * TS]); return t; };
const LOAD = `async (D, c, X, Y, P) => { let ok = 0; await Promise.all(D.tiles.map(t => new Promise(r => { const im = new Image(); im.crossOrigin = 'anonymous'; im.onload = () => { c.drawImage(im, X(t[1]), Y(t[2]), D.TS * P, D.TS * P); ok++; r(); }; im.onerror = r; im.src = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/' + t[0] + '.jpeg'; }))); return ok === D.tiles.length; }`;
if (mode === 'map') { const P = num('ppm', 8), M = num('margin', 25), pts = []; for (let d = d0; d <= d1; d += 1) pts.push([...at(d), d]);
  const x0 = Math.min(...pts.map(p => p[0])) - M, x1 = Math.max(...pts.map(p => p[0])) + M, n0 = Math.min(...pts.map(p => p[1])) - M, n1 = Math.max(...pts.map(p => p[1])) + M;
  const ticks = []; for (let d = Math.ceil(d0 / 10) * 10; d <= d1; d += 10) ticks.push([d, lat(d, -1.2), lat(d, 1.2)]);
  const sh = []; for (let d = d0; d <= d1; d += 1) sh.push(lat(d, shiftAt(d)));
  const D = { P, x0, n1, w: Math.round((x1 - x0) * P), h: Math.round((n1 - n0) * P), TS, tiles: tilesFor(x0, x1, n0, n1), pts, ticks, sh, ov: ov.map(o => o.pts ? { ...o, pts: o.pts.map(q => lat(q[0], q[1])) } : { ...o, at: lat(o.at[0], o.at[1]) }), title: `${id} ${d0}-${d1} m · north up · ${P} px/m · magenta = route line (routes.js), cyan = the app's shifted line` };
  const pg = await b.newPage({ viewport: { width: D.w, height: D.h } }); await pg.setContent('<body style="margin:0;background:#333"><canvas id=c></canvas>');
  const ok = await pg.evaluate(`(async D => { const cv = document.getElementById('c'), P = D.P; cv.width = D.w; cv.height = D.h; const c = cv.getContext('2d'), X = e => (e - D.x0) * P, Y = n => (D.n1 - n) * P; const ok = await (${LOAD})(D, c, X, Y, P);
    const txt = (s, x, y, col = '#fff', px = 12) => { c.font = 'bold ' + px + 'px sans-serif'; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
    const line = (q, col, w, dash) => { c.beginPath(); q.forEach((p, i) => i ? c.lineTo(X(p[0]), Y(p[1])) : c.moveTo(X(p[0]), Y(p[1]))); c.strokeStyle = col; c.lineWidth = w; c.setLineDash(dash || []); c.stroke(); c.setLineDash([]); };
    line(D.pts, 'rgba(255,43,214,.8)', 1); line(D.sh, 'rgba(0,229,255,.8)', 1);
    for (const t of D.ticks) { line([t[1], t[2]], '#ff2bd6', 1.5); if (t[0] % 20 === 0) txt(String(t[0]), X(t[2][0]) + 4, Y(t[2][1]) + 4, '#fff', 11); }
    for (const o of D.ov) if (o.pts) line(o.pts, o.col, o.w, o.dash); for (const o of D.ov) if (o.label) txt(o.label, X(o.at[0]) + 5, Y(o.at[1]) - 4, o.col, 11);
    txt(D.title, 6, 16, '#ff0', 13); return ok; })(${JSON.stringify(D)})`);
  await pg.screenshot({ path: out }); console.log(out, D.w + 'x' + D.h, ok ? 'ok' : 'SOME TILES MISSING');
} else { const P = num('ppm', 8), H = num('half', 14), ROW = num('row', 100), st = 1 / P, S = [];
  for (let d = d0; d <= d1 + 1e-6; d += st) { const p = at(d), n = nrm(d); S.push(p[0], p[1], n[0], n[1]); }
  let x0 = 1e12, x1 = -1e12, n0 = 1e12, n1 = -1e12; for (let i = 0; i < S.length; i += 4) for (const s of [-H, H]) { const e = S[i] + S[i + 2] * s, n = S[i + 1] + S[i + 3] * s; x0 = Math.min(x0, e); x1 = Math.max(x1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); }
  x0 -= 2; n0 -= 2; x1 += 2; n1 += 2; const rows = Math.ceil((d1 - d0) / ROW), rh = Math.round(2 * H * P) + 22, sh = []; for (let d = d0; d <= d1; d += 1) sh.push([d, shiftAt(d)]);
  const D = { P, H, ROW, d0, d1, x0, n1, sw: Math.round((x1 - x0) * 10), shh: Math.round((n1 - n0) * 10), TS, tiles: tilesFor(x0, x1, n0, n1), S, rows, rh, w: Math.round(ROW * P) + 40, h: rows * rh + 20, sh, ov, title: `${id} ${d0}-${d1} m · straightened: travel left→right, down = RIGHT of the route line · grid 1 m (bold 5 m) x 10 m · cyan = the app's shifted line` };
  const pg = await b.newPage({ viewport: { width: D.w, height: D.h } }); await pg.setContent('<body style="margin:0;background:#222"><canvas id=c></canvas>');
  const ok = await pg.evaluate(`(async D => { const src = document.createElement('canvas'); src.width = D.sw; src.height = D.shh; const sc = src.getContext('2d', { willReadFrequently: true }); const ok = await (${LOAD})(D, sc, e => (e - D.x0) * 10, n => (D.n1 - n) * 10, 10);
    const im = sc.getImageData(0, 0, D.sw, D.shh).data, cv = document.getElementById('c'), P = D.P; cv.width = D.w; cv.height = D.h; const c = cv.getContext('2d'); c.fillStyle = '#222'; c.fillRect(0, 0, D.w, D.h);
    const hp = Math.round(D.H * P), n = D.S.length / 4, X = d => 36 + ((d - D.d0) % D.ROW) * P, row = d => Math.min(D.rows - 1, Math.floor((d - D.d0) / D.ROW)), Y = (d, x) => 20 + row(d) * D.rh + hp + x * P;
    for (let rw = 0; rw < D.rows; rw++) { const wpx = Math.min(Math.round(D.ROW * P), n - rw * D.ROW * P); if (wpx <= 0) break; const o = c.createImageData(wpx, 2 * hp), od = o.data;
      for (let i = 0; i < wpx; i++) { const k = (rw * D.ROW * P + i) * 4, e = D.S[k], nn = D.S[k + 1], ne = D.S[k + 2], nnn = D.S[k + 3];
        for (let j = 0; j < 2 * hp; j++) { const x = (j - hp + .5) / P, px = Math.floor((e + ne * x - D.x0) * 10), py = Math.floor((D.n1 - (nn + nnn * x)) * 10), q = (j * wpx + i) * 4; if (px < 0 || py < 0 || px >= D.sw || py >= D.shh) continue; const s = (py * D.sw + px) * 4; od[q] = im[s]; od[q + 1] = im[s + 1]; od[q + 2] = im[s + 2]; od[q + 3] = 255; } }
      c.putImageData(o, 36, 20 + rw * D.rh);
      const y0 = 20 + rw * D.rh; c.font = '10px sans-serif';
      for (let x = -D.H; x <= D.H; x++) { const y = y0 + hp + x * P; c.beginPath(); c.moveTo(36, y); c.lineTo(36 + wpx, y); c.strokeStyle = x === 0 ? 'rgba(255,43,214,.9)' : x % 5 === 0 ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.16)'; c.lineWidth = x === 0 ? 1 : .6; c.stroke(); if (x % 2 === 0) { c.fillStyle = x === 0 ? '#ff2bd6' : '#ddd'; c.fillText((x > 0 ? '+' : '') + x, 2, y + 3); } }
      for (let d = Math.ceil((D.d0 + rw * D.ROW) / 10) * 10; d <= Math.min(D.d1, D.d0 + (rw + 1) * D.ROW - .01); d += 10) { const x = X(d); c.beginPath(); c.moveTo(x, y0); c.lineTo(x, y0 + 2 * hp); c.strokeStyle = 'rgba(255,255,255,.3)'; c.lineWidth = .6; c.stroke(); c.fillStyle = '#ff0'; c.font = 'bold 11px sans-serif'; c.fillText(String(d), x + 2, y0 + 2 * hp + 12); } }
    const seg = (q, col, w, dash) => { c.strokeStyle = col; c.lineWidth = w; c.setLineDash(dash || []); let pr = null; c.beginPath(); for (const p of q) { const rr = row(p[0]); if (Math.abs(p[1]) > D.H) { pr = null; continue; } if (pr === rr && p[0] < D.d0 + (rr + 1) * D.ROW) c.lineTo(X(p[0]), Y(p[0], p[1])); else c.moveTo(X(p[0]), Y(p[0], p[1])); pr = rr; } c.stroke(); c.setLineDash([]); };
    seg(D.sh, 'rgba(0,229,255,.9)', 1);
    const txt = (s, x, y, col) => { c.font = 'bold 11px sans-serif'; c.strokeStyle = '#000'; c.lineWidth = 3; c.strokeText(s, x, y); c.fillStyle = col; c.fillText(s, x, y); };
    for (const o of D.ov) if (o.pts) seg(o.pts, o.col, o.w, o.dash); for (const o of D.ov) if (o.label && o.at[0] >= D.d0 && o.at[0] <= D.d1) txt(o.label, X(o.at[0]) + 3, Y(o.at[0], Math.max(-D.H + 1, Math.min(D.H - .5, o.at[1]))) + 4, o.col);
    c.fillStyle = '#ff0'; c.font = 'bold 12px sans-serif'; c.fillText(D.title, 4, 13); return ok; })(${JSON.stringify(D)})`);
  await pg.screenshot({ path: out }); console.log(out, D.w + 'x' + D.h, ok ? 'ok' : 'SOME TILES MISSING'); }
await b.close();
