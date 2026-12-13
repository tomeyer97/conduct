// Swiss road signs and the road markings that belong to them. main.js calls makeSigns once with the lists from the traffic analysis.
//   ctx = { scene, camera, U, patch, hAt, hRoad }   hRoad(x, z): height of the road surface, hAt(x, z): height of the ground beside it
//   signs:    [{ types: ['giveway', 'roundabout'], x, z, dir: [tx, tz], text: ['', ''], src }]
//             x, z = foot of the pole; dir = unit travel direction of the traffic the sign addresses (the face looks back along -dir);
//             types are stacked top to bottom on one pole; text[i] = value for that plate (speed number, town name...)
//   markings: [{ type: 'stopline' | 'teeth' | 'stoptext', x, z, dir: [tx, tz], w }]   x, z = centre of the approach lane at the line, w = lane width
//             'stoptext': x, z = centre of the word; if a 'stopline' lies at (nearly) the same spot the word is moved back so it ends 2 m before the line
//
// How it is drawn: every distinct face (type + text) is painted once into one canvas atlas (centimetre drawing units, PPM pixels per metre);
// all poles and plates (true outline, 22 mm folded edge, aluminium back with two rails and pole clamps) are merged into ONE mesh with one
// material (vertex attribute aK: 0 = printed retro-reflective face, 1 = bare metal). All markings are a second mesh of plain triangles
// that follow the road surface. So: 2 draw calls per pass, no alpha cut-outs.
// The faces follow the signs of the Ordonnance sur la signalisation routière (OSR) as published in its picture tables.
//
// Text conventions: 'speed' / 'speed_end' number · 'town' / 'town_minor' name · 'town_end' / 'town_minor_end' 'Next village|Destination 21 km'
// (the real layout; a single name gives that name struck through in red instead) · 'descent' / 'climb' percentage · 'plate' free text
// ('|' or '\n' = second line) · 'bus_stop' stop name · 'max_weight' / 'max_width' / 'max_height' value.
import * as THREE from 'three';

export const SIGN_TYPES = [
  // priority
  'stop', 'giveway', 'priority', 'priority_end', 'junction_minor', 'junction_right', 'yield_oncoming', 'prio_oncoming',
  // prohibitions and mandatory signs
  'roundabout', 'noentry', 'no_vehicles', 'no_left', 'no_right', 'no_overtaking', 'keep_right', 'straight_only', 'right_only', 'left_only', 'dir_right', 'dir_left', 'no_parking', 'no_stopping',
  'max_weight', 'max_width', 'max_height', 'cycle_path', 'footpath',
  // speed
  'speed', 'speed_end', 'general50', 'general50_end', 'zone30', 'zone30_end', 'zone20', 'zone20_end',
  // warnings
  'crossing_warn', 'children', 'bend_right', 'bend_left', 'double_bend', 'double_bend_left', 'bump', 'narrow', 'descent', 'climb', 'roadworks', 'level_crossing', 'signals_warn',
  'cyclists', 'roundabout_warn', 'other_danger', 'two_way',
  // information
  'crossing', 'oneway', 'deadend', 'parking', 'hospital', 'bus_stop', 'town', 'town_end', 'town_minor', 'town_minor_end', 'plate',
];

// ---- colours and type ----------------------------------------------------------------------------------------------
const RED = '#dc1c26', BLUE = '#1a5fb4', YEL = '#ffc800', INK = '#161616', WHITE = '#f8f8f4', GREY = '#939495', PLATE_GREY = '#9aa0a4';
const FONT = '"Frutiger LT Std", "Frutiger", "Segoe UI", "Helvetica Neue", Helvetica, Arial, "Liberation Sans", sans-serif';
const PPM = 420, PAD = 12, ATLAS_W = 4096;          // atlas resolution (pixels per metre), gutter per cell, atlas width
const POLE_R = .03, EDGE = .022, RAIL = .018, GAP = .045, MOUNT = 2.25;   // 60 mm tube, plate edge depth, rail depth, gap between plates, height of the lowest edge

// ---- small canvas helpers (units: centimetres, origin = centre of the plate, y down) ---------------------------------
const capCache = {};
function fontFor(g, capH, weight) { if (!capCache[weight]) { g.font = `${weight} 100px ${FONT}`; const m = g.measureText('H'); capCache[weight] = (m.actualBoundingBoxAscent > 20 ? m.actualBoundingBoxAscent : 72) / 100; } g.font = `${weight} ${capH / capCache[weight]}px ${FONT}`; }
function txt(g, s, x, y, capH, maxW, col = INK, weight = 700, squeeze = 1) {   // text whose capital height is capH, centred on (x, y), narrowed to fit maxW
  fontFor(g, capH, weight); const w = g.measureText(s).width || 1;
  g.save(); g.translate(x, y + capH / 2); g.scale(Math.min(squeeze, maxW / w), 1); g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillStyle = col; g.fillText(s, 0, 0); g.restore(); }
function arcText(g, s, r, capH, col, weight = 600, squeeze = .92) {   // text set round the top of a circle of radius r
  fontFor(g, capH, weight); const ws = [...s].map(c => g.measureText(c).width * squeeze), tot = ws.reduce((a, b) => a + b, 0); let acc = 0; g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  [...s].forEach((c, i) => { const a = (acc + ws[i] / 2 - tot / 2) / r; acc += ws[i]; g.save(); g.rotate(a); g.translate(0, -r + capH / 2); g.scale(squeeze, 1); g.fillText(c, 0, 0); g.restore(); }); }
const poly = (g, pts, col) => { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.closePath(); g.fillStyle = col; g.fill(); };
function rpoly(g, pts, r, col) { const n = pts.length; g.beginPath(); g.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2);
  for (let i = 1; i <= n; i++) g.arcTo(pts[i % n][0], pts[i % n][1], pts[(i + 1) % n][0], pts[(i + 1) % n][1], r); g.closePath(); g.fillStyle = col; g.fill(); }
const disc = (g, x, y, r, col) => { g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fillStyle = col; g.fill(); };
const rrect = (g, x, y, w, h, r, col) => { g.beginPath(); g.roundRect(x, y, w, h, r); g.fillStyle = col; g.fill(); };
function line(g, pts, lw, col, cap = 'round', join = 'round') { g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])); g.lineWidth = lw; g.strokeStyle = col; g.lineCap = cap; g.lineJoin = join; g.stroke(); }
// straight arrow pointing up, centred on the origin: tail width w0, width under the head w1, head hl long and hw wide with swept-back barbs
function arrowUp(g, len, w0, w1, hl, hw, col, sweep = .18) { const t = -len / 2, b = len / 2, hb = t + hl; poly(g, [[-w0 / 2, b], [-w1 / 2, hb], [-hw / 2, hb + hl * sweep], [0, t], [hw / 2, hb + hl * sweep], [w1 / 2, hb], [w0 / 2, b]], col); }
const arrowAt = (g, x, y, rot, ...a) => { g.save(); g.translate(x, y); g.rotate(rot); arrowUp(g, ...a); g.restore(); };
// arrow that goes up and then turns to the right (m = 1) or left (m = -1) round a quarter circle
function turnArrow(g, m, col, lw, x0, yb, yt, r, xh, hl, hw) { g.save(); g.scale(m, 1); g.beginPath(); g.moveTo(x0, yb); g.lineTo(x0, yt + r); g.arcTo(x0, yt, x0 + r, yt, r); g.lineTo(xh + .4, yt); g.lineWidth = lw; g.strokeStyle = col; g.lineCap = 'butt'; g.stroke();
  poly(g, [[xh - hl * .18, yt - hw / 2], [xh + hl, yt], [xh - hl * .18, yt + hw / 2], [xh, yt]], col); g.restore(); }
// band of varying width along a centre line [[x, y, width], ...], optionally with a notch cut into its start
function ribbon(g, P, col, notch = 0) { const n = P.length, L = [], R = [];
  for (let i = 0; i < n; i++) { const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)], c = P[i]; let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; let mit = 1;
    if (i > 0 && i < n - 1) { const sx = c[0] - a[0], sy = c[1] - a[1], sl = Math.hypot(sx, sy) || 1; mit = 1 / Math.max(.55, (sx * dx + sy * dy) / sl); }
    const h = c[2] / 2 * mit; L.push([c[0] - dy * h, c[1] + dx * h]); R.push([c[0] + dy * h, c[1] - dx * h]); }
  const d0 = [P[1][0] - P[0][0], P[1][1] - P[0][1]], l0 = Math.hypot(...d0) || 1; poly(g, [...L, ...R.reverse(), ...(notch ? [[P[0][0] + d0[0] / l0 * notch, P[0][1] + d0[1] / l0 * notch]] : [])], col); }
const bez = (p0, p1, p2, p3, n, wf) => { const o = []; for (let i = 0; i <= n; i++) { const t = i / n, u = 1 - t; o.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1], wf(t)]); } return o; };
// the black bars that cancel a sign ("fin de ..."), rising from bottom left to top right
function endBars(g, len, n = 5, pitch = 2.5, lw = 1.15, col = INK, ang = -Math.PI / 4, off = 0) { g.save(); g.rotate(ang); g.fillStyle = col; for (let i = 0; i < n; i++) g.fillRect(-len / 2, (i - (n - 1) / 2 + off) * pitch - lw / 2, len, lw); g.restore(); }
function clipDisc(g, r, f) { g.save(); g.beginPath(); g.arc(0, 0, r, 0, 6.2832); g.clip(); f(); g.restore(); }

// ---- plate backgrounds ---------------------------------------------------------------------------------------------
const TS = 90, TH = TS * Math.sqrt(3) / 2, TC = TH / 2 - TH / 3, TB = 7.2, TK = (TH / 3 - TB) / (TH / 3);   // triangle: side, height, centroid below the box centre, red border, scale of the white field
const triIn = s => [[0, -s * TH * 2 / 3 * TK], [TS / 2 * TK, s * TH / 3 * TK], [-TS / 2 * TK, s * TH / 3 * TK]];   // white field, relative to the centroid
function triFace(g, up) { const s = up ? 1 : -1; g.fillStyle = RED; g.fillRect(-60, -60, 120, 120); rpoly(g, triIn(s).map(p => [p[0], p[1] + s * TC]), 1.6, WHITE); }
// danger triangle: the pictogram is drawn round the centroid of the triangle
const warn = (f, dyn) => ({ s: ['tri', 1], bg: RED, dyn, draw(g, t) { triFace(g, true); g.translate(0, TC); f(g, t); } });
const ringFace = (g, rw = 10, col = RED) => { disc(g, 0, 0, 34, col); disc(g, 0, 0, 30 - rw, WHITE); };
const ban = (f, dyn, rw) => ({ s: ['circ', .6], bg: RED, dyn, draw(g, t) { ringFace(g, rw); f(g, t); } });
const blueDisc = g => { disc(g, 0, 0, 34, WHITE); disc(g, 0, 0, 29.1, BLUE); };
const must = f => ({ s: ['circ', .6], bg: WHITE, draw(g, t) { blueDisc(g); f(g, t); } });
const bluePanel = (g, W, H, r = 3) => { g.fillStyle = WHITE; g.fillRect(-W, -H, 2 * W, 2 * H); rrect(g, -W / 2 + .9, -H / 2 + .9, W - 1.8, H - 1.8, Math.max(.5, r - .6), BLUE); };
function whitePanel(g, W, H, r = 3, inset = 1.6, lw = .9, col = INK) { g.fillStyle = WHITE; g.fillRect(-W, -H, 2 * W, 2 * H); g.beginPath(); g.roundRect(-W / 2 + inset, -H / 2 + inset, W - 2 * inset, H - 2 * inset, Math.max(.4, r - inset * .5)); g.lineWidth = lw; g.strokeStyle = col; g.stroke(); }
const info = (w, h, f) => ({ s: ['rect', w, h, .03], bg: WHITE, draw(g, t, W, H) { bluePanel(g, W, H); f(g, t, W, H); } });

// ---- pictograms ----------------------------------------------------------------------------------------------------
function person(g, x, y, s, col = INK, run = false, flip = 1, hat = false) {   // walking / running figure, about 29 s tall, (x, y) = hip
  g.save(); g.translate(x, y); g.scale(s * flip, s); disc(g, .9, -13.6, 2.75, col); if (hat) { g.fillStyle = col; g.fillRect(-2.6, -16.4, 7, 1.1); rrect(g, -1.2, -18.6, 4.2, 2.8, .8, col); }
  line(g, [[.4, -8.8], [-.3, .4]], 5, col);
  if (run) { line(g, [[-.3, 1], [5, 5.2], [8.6, 10.6]], 3.3, col); line(g, [[-.3, 1], [-4, 6], [-9.6, 6.6]], 3.3, col); line(g, [[.3, -8.4], [5.4, -6.4], [8, -10]], 2.6, col); line(g, [[.3, -8.4], [-4.6, -5.6], [-7.4, -1.6]], 2.6, col); }
  else { line(g, [[-.3, 1], [3.4, 6.6], [5.6, 13.2]], 3.3, col); line(g, [[-.3, 1], [-3, 7], [-7.4, 12.4]], 3.3, col); line(g, [[5.6, 13.4], [7.6, 13.4]], 2.2, col); line(g, [[.3, -8.4], [4.6, -4.4], [7.2, -1.2]], 2.6, col); line(g, [[.3, -8.4], [-4, -4], [-6.2, -.2]], 2.6, col); }
  g.restore(); }
// zebra stripes fanned out in perspective under a walking figure
function zebra(g, y, n = 6, wTop = 2.4, pitchTop = 4.6, h = 4.6, spread = 1.5, col = INK) { for (let i = 0; i < n; i++) { const k = i - (n - 1) / 2, xt = k * pitchTop, xb = k * pitchTop * spread; poly(g, [[xt - wTop / 2, y], [xt + wTop / 2, y], [xb + wTop * .62, y + h], [xb - wTop * .62, y + h]], col); } }
function bicycle(g, x, y, s, col = INK) { g.save(); g.translate(x, y); g.scale(s, s); g.lineWidth = 1.5; g.strokeStyle = col;
  for (const wx of [-8.6, 8.6]) { g.beginPath(); g.arc(wx, 4.6, 6.1, 0, 6.2832); g.stroke(); }
  line(g, [[-8.6, 4.6], [-1, 4.6], [-3.4, -4], [-8.6, 4.6]], 1.5, col); line(g, [[-3.4, -4], [5.6, -4], [-1, 4.6]], 1.5, col); line(g, [[8.6, 4.6], [5.2, -6.8]], 1.5, col);
  line(g, [[2.4, -8], [5.2, -6.9], [7.4, -8.4]], 1.5, col); line(g, [[-3.4, -4], [-3.9, -6.2]], 1.5, col); line(g, [[-6.2, -6.5], [-1.6, -6.5]], 2.2, col); disc(g, -1, 4.6, 1.4, col); g.restore(); }
function carFront(g, x, y, s, col, hole = WHITE) { g.save(); g.translate(x, y); g.scale(s, s);   // a car seen head-on, 17 wide
  rrect(g, -8.5, -1.2, 17, 7.4, 1.8, col); poly(g, [[-7, -.8], [-5.2, -7], [5.2, -7], [7, -.8]], col); poly(g, [[-5.3, -1.3], [-4.1, -5.6], [4.1, -5.6], [5.3, -1.3]], hole);
  g.fillStyle = col; g.fillRect(-7.9, 5.4, 3.7, 3.4); g.fillRect(4.2, 5.4, 3.7, 3.4); g.fillRect(-10, 7.9, 20, 1); g.fillStyle = hole; g.fillRect(-7, 1.1, 3.2, 1.6); g.fillRect(3.8, 1.1, 3.2, 1.6); g.restore(); }
function house(g, x, y, s, col, hole) { g.save(); g.translate(x, y); g.scale(s, s); poly(g, [[-8.6, 8], [-8.6, -1.4], [-10.6, .2], [-11.6, -1.2], [0, -10.6], [11.6, -1.2], [10.6, .2], [8.6, -1.4], [8.6, 8]], col);
  poly(g, [[-6.6, 6], [-6.6, -2.4], [0, -7.8], [6.6, -2.4], [6.6, 6]], hole); g.fillStyle = col; g.fillRect(-3.6, -1.6, 3, 3); g.fillRect(1, -.6, 3, 6.6); g.restore(); }
function ringArrows(g, x, y, R, lw, col, hl, hw) {   // three arrows running anticlockwise round a circle
  g.save(); g.translate(x, y); g.strokeStyle = col; g.lineWidth = lw; g.lineCap = 'butt';
  for (let i = 0; i < 3; i++) { const a0 = i * 2.0944 + .62, a1 = a0 - 1.22, ah = a1 - hl / R; g.beginPath(); g.arc(0, 0, R, a0, a1 - .03, true); g.stroke();
    const bx = R * Math.cos(a1), by = R * Math.sin(a1), px = Math.cos(a1), py = Math.sin(a1), tx = Math.sin(a1), ty = -Math.cos(a1);
    poly(g, [[bx + px * hw / 2 - tx * hl * .15, by + py * hw / 2 - ty * hl * .15], [bx, by], [bx - px * hw / 2 - tx * hl * .15, by - py * hw / 2 - ty * hl * .15], [R * 1.03 * Math.cos(ah), R * 1.03 * Math.sin(ah)]], col); }
  g.restore(); }
function worker(g) {   // 1.14: a man digging between two heaps
  g.beginPath(); g.moveTo(5.5, 15.6); g.bezierCurveTo(8, 9, 10, 5.6, 13, 6); g.bezierCurveTo(15, 3.4, 18, 6, 19, 9); g.bezierCurveTo(21.6, 10, 23.4, 13, 24.5, 15.6); g.closePath(); g.fillStyle = INK; g.fill();
  g.beginPath(); g.moveTo(-25, 15.6); g.bezierCurveTo(-23.6, 11.6, -21, 10.4, -19, 11.4); g.bezierCurveTo(-17.4, 10, -15.4, 12, -14.6, 15.6); g.closePath(); g.fill(); g.fillRect(-26, 14.6, 51, 1.3);
  disc(g, -2.2, -10, 2.8, INK); line(g, [[-4.6, -5.4], [-9.4, 2.6]], 5.2, INK); line(g, [[-9.6, 3.6], [-12.4, 13.6]], 3.5, INK); line(g, [[-9.4, 3.6], [-4.4, 7.6], [-5.4, 13.6]], 3.5, INK); line(g, [[-12.4, 14], [-9.6, 14]], 2.4, INK); line(g, [[-5.4, 14], [-2.6, 14]], 2.4, INK);
  line(g, [[-3.6, -5], [1.2, -1.4], [3, 2]], 2.7, INK); line(g, [[-5, -4.4], [-2.2, 1], [4.6, 5.4]], 2.7, INK); line(g, [[-.4, -5], [8.6, 9.6]], 1.5, INK, 'butt'); poly(g, [[6.6, 8.6], [9.6, 6.8], [12.4, 11.6], [9, 12.6]], INK); }
function fence(g) { for (let i = -2; i <= 2; i++) { const x = i * 7.2; poly(g, [[x - 2, 12], [x - 2, -5.4], [x, -8.4], [x + 2, -5.4], [x + 2, 12]], INK); } g.fillStyle = INK; g.fillRect(-18.6, -2.6, 37.2, 3); g.fillRect(-18.6, 5.6, 37.2, 3); }   // 1.15
const bend = (g, m) => { g.save(); g.scale(m, 1); ribbon(g, bez([-5.4, 15.6], [-5.4, 3], [-4.4, -8.4], [11.6, -12.4], 22, t => t < .8 ? 6.6 : 6.6 * (1 - (t - .8) / .2)), INK, 2.6); g.restore(); };
const dbend = (g, m) => { g.save(); g.scale(m, 1); ribbon(g, [[-6.2, 15.6, 6.2], [-6.2, 4.6, 6.2], [6.2, -3.4, 6.2], [6.2, -9.4, 6.2], [6.2, -16.6, 0]], INK, 2.4); g.restore(); };
function slash(g, r, lw, m = 1, col = RED) { line(g, [[-m * r * .7071, -r * .7071], [m * r * .7071, r * .7071]], lw, col, 'butt'); }   // m = 1: from top left to bottom right
function speedNum(g, t, col = INK, k = 1) { const s = String(t || '50'); txt(g, s, 0, .3 * k, 17.6 * k, (s.length > 2 ? 33 : 28) * k, col, 700, .86); }
function roundel(g, x, y, r, t, end) { g.save(); g.translate(x, y); disc(g, 0, 0, r, end ? GREY : RED); disc(g, 0, 0, r * .64, WHITE); speedNum(g, t, INK, r / 30); g.restore(); }
// the cancelling band over a number: black bars with the digits showing through between them
function cancelNum(g, r, n = 6, pitch = 2.3) { clipDisc(g, r, () => { endBars(g, 4 * r, n, pitch, 1.35); endBars(g, 4 * r, n - 1, pitch, .8, WHITE, -Math.PI / 4, .5); }); }
function townFace(g, t, W, H, blue, end) { const parts = String(t || 'Cossonay').split('|'), fg = blue ? WHITE : INK;
  if (blue) bluePanel(g, W, H, 3.4); else whitePanel(g, W, H, 3.4, 1.3, 1.5);
  if (end && parts.length > 1) {   // 4.28 / 4.30: next village above the bar, the next larger destination and its distance below
    const m = parts[1].match(/^(.*?)\s+(\d[\d.,]*\s*km)$/), dest = m ? m[1] : parts[1], km = m ? m[2] : '';
    txt(g, parts[0], 0, -H / 2 + H * .145, H * .1, W - 10, fg, 500, .9); g.fillStyle = blue ? WHITE : INK; g.fillRect(-W / 2 + (blue ? .9 : 1.3), -H / 2 + H * .265, W - (blue ? 1.8 : 2.6), H * .07);
    txt(g, dest, 0, km ? H * .06 : H * .14, H * .2, W - 12, fg, 600, .9); if (km) txt(g, km, 0, H * .345, H * .1, W - 12, fg, 500, .9); return; }
  txt(g, parts[0], 0, 0, H * .3, W - 13, fg, 600, .92);
  if (end) { g.save(); g.beginPath(); g.roundRect(-W / 2 + .9, -H / 2 + .9, W - 1.8, H - 1.8, 3); g.clip(); line(g, [[-W / 2, H / 2], [W / 2, -H / 2]], 6.4, WHITE, 'butt'); line(g, [[-W / 2, H / 2], [W / 2, -H / 2]], 4.4, RED, 'butt'); g.restore(); } }
const townW = t => Math.max(.95, Math.min(2.2, .34 + Math.max(...String(t || 'Cossonay').split('|').map((s, i) => s.length * (i ? .085 : .124)))));
const townDef = (blue, end) => ({ s: t => ['rect', townW(t), end && /\|/.test(t || '') ? .7 : .55, .04], bg: WHITE, base: 1.6, dyn: true, draw(g, t, W, H) { townFace(g, t, W, H, blue, end); } });
function zonePlate(g, W, H, end, capH, f) { whitePanel(g, W, H, 3.2, 1.7, .95); txt(g, 'ZONE', 0, -H / 2 + 4.6 + capH / 2, capH, W - 16, INK, 600, .86); f();
  if (end) { g.save(); g.beginPath(); g.roundRect(-W / 2 + 2.2, -H / 2 + 2.2, W - 4.4, H - 4.4, 2); g.clip(); endBars(g, 2 * Math.hypot(W, H), 5, 1.9, .95, INK, -Math.atan2(H, W)); g.restore(); } }
function meetPicture(g, end) {   // 2.59.5: the blue picture of the "zone de rencontre", 60 x 39
  const B = end ? '#77797a' : BLUE; g.fillStyle = B; g.fillRect(-30, -19.5, 60, 39);
  person(g, -22.4, 4.6, .92, WHITE); carFront(g, -8.6, -8.4, .78, WHITE, B); person(g, 4.6, -7.8, .46, WHITE); person(g, 9, -5.6, .3, WHITE); house(g, 20, -9.6, .72, WHITE, B);
  person(g, 2.6, 10.6, .46, WHITE, true); disc(g, -4.6, 15.6, 1.5, WHITE);
  g.save(); g.beginPath(); g.rect(-30, -19.5, 60, 39); g.clip(); disc(g, 21.4, 11, 12.6, WHITE); roundel(g, 21.4, 11, 11.4, '20', end); g.restore(); }
function busFront(g, x, y, s, col, hole) { g.save(); g.translate(x, y); g.scale(s, s); rrect(g, -7, -9, 14, 16.4, 2.2, col); g.fillStyle = col; g.fillRect(-5.8, 7, 3, 2.6); g.fillRect(2.8, 7, 3, 2.6); g.fillRect(-8.6, -5.6, 1.4, 3.6); g.fillRect(7.2, -5.6, 1.4, 3.6);
  rrect(g, -5.4, -5, 10.8, 6.6, .8, hole); rrect(g, -4, -8, 8, 1.7, .5, hole); disc(g, -4.4, 4.4, 1.1, hole); disc(g, 4.4, 4.4, 1.1, hole); g.restore(); }
function slope(g, t, m) {   // 1.10 / 1.11: the black wedge fills the foot of the triangle, the percentage stands on the slope (m = 1: falls to the right)
  const A = [-20.4, -3.4], B = [30.4, 18.6], a = Math.atan2(B[1] - A[1], B[0] - A[0]); g.save(); g.scale(m, 1); g.beginPath(); const I = triIn(1); g.moveTo(...I[0]); g.lineTo(...I[1]); g.lineTo(...I[2]); g.closePath(); g.clip(); g.beginPath(); g.rect(-29.4, -40, 58.8, 58.4); g.clip();
  poly(g, [[A[0] - 30, A[1] - 30 * Math.tan(a)], [B[0] + 10, B[1] + 10 * Math.tan(a)], [B[0] + 10, 40], [A[0] - 30, 40]], INK); g.restore();
  g.save(); g.translate(m * 7.4, 1.4); g.rotate(m * a); txt(g, String(t || '10%').replace(/\s*%/, ' %'), 0, 0, 6.2, 17.5, INK, 600, .9); g.restore(); }

// ---- the catalogue: outline (metres), colour of the outermost band (fills the atlas gutter), painter --------------------
const octo = R => { const P = []; for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; P.push([R * Math.cos(a), R * Math.sin(a)]); } return P; };
const diamond = (g, R, c) => rpoly(g, [[0, -R], [R, 0], [0, R], [-R, 0]], R * .06, c);
const T = {
  stop: { s: ['oct', .6], bg: WHITE, draw(g) { g.fillStyle = WHITE; g.fillRect(-40, -40, 80, 80); poly(g, octo(31.2), RED); txt(g, 'STOP', 0, .2, 19.6, 47.5, WHITE, 700, .84); } },
  giveway: { s: ['tri', -1], bg: RED, draw(g) { triFace(g, false); } },
  priority: { s: ['dia', .5], bg: INK, draw(g) { g.fillStyle = INK; g.fillRect(-45, -45, 90, 90); diamond(g, 34.5, WHITE); diamond(g, 22.6, INK); diamond(g, 21.4, YEL); } },
  priority_end: { s: ['dia', .5], bg: INK, draw(g) { T.priority.draw(g); g.save(); g.beginPath(); g.moveTo(0, -33); g.lineTo(33, 0); g.lineTo(0, 33); g.lineTo(-33, 0); g.clip(); line(g, [[-30, 30], [30, -30]], 13.6, WHITE, 'butt'); line(g, [[-30, 30], [30, -30]], 5.6, INK, 'butt'); g.restore(); } },
  junction_minor: warn(g => { poly(g, [[-3.5, 16.6], [-3.5, -10.4], [0, -18.6], [3.5, -10.4], [3.5, 16.6]], INK); g.fillStyle = INK; g.fillRect(-15.6, 1.2, 31.2, 3.4); }),
  junction_right: warn(g => { line(g, [[-11.4, -8], [11.4, 14.8]], 5.8, INK, 'butt'); line(g, [[11.4, -8], [-11.4, 14.8]], 5.8, INK, 'butt'); }),
  yield_oncoming: ban(g => { arrowAt(g, -7, 0, Math.PI, 29, 4.4, 4.4, 9.4, 11.4, INK); arrowAt(g, 7, 0, 0, 29, 4.4, 4.4, 9.4, 11.4, RED); }),
  prio_oncoming: info(.6, .6, g => { arrowAt(g, 11.4, 0, 0, 45, 6, 8, 14, 18.4, WHITE); arrowAt(g, -12.6, 0, Math.PI, 45.6, 8.4, 4, 12.4, 16.4, WHITE); arrowAt(g, -12.6, 0, Math.PI, 43.6, 6.8, 2.6, 10.6, 13.8, RED); }),

  roundabout: must(g => ringArrows(g, 0, 0, 15.4, 6.6, WHITE, 10.4, 14.2)),
  noentry: { s: ['circ', .6], bg: RED, draw(g) { g.fillStyle = RED; g.fillRect(-40, -40, 80, 80); g.fillStyle = WHITE; g.fillRect(-24.6, -4.8, 49.2, 9.6); } },
  no_vehicles: ban(() => {}),
  no_left: ban(g => { turnArrow(g, -1, INK, 7, -7.4, 17.5, -7.4, 8.6, 5.4, 11.6, 15.6); clipDisc(g, 24.6, () => slash(g, 26, 4.2, 1)); }, false, 5.8),
  no_right: ban(g => { turnArrow(g, 1, INK, 7, -7.4, 17.5, -7.4, 8.6, 5.4, 11.6, 15.6); clipDisc(g, 24.6, () => slash(g, 26, 4.2, -1)); }, false, 5.8),
  no_overtaking: ban(g => { carFront(g, -9.6, -.6, .92, RED); carFront(g, 9.6, -.6, .92, INK); }),
  keep_right: must(g => arrowAt(g, 0, 0, Math.PI * .75, 47, 6.4, 9.4, 14.6, 20.4, WHITE)),
  straight_only: must(g => arrowAt(g, 0, 0, 0, 48, 6.4, 9.4, 15, 21, WHITE)),
  right_only: must(g => turnArrow(g, 1, WHITE, 7.4, -14.4, 17, -8.4, 13, 5.4, 16.6, 20.6)),
  left_only: must(g => turnArrow(g, -1, WHITE, 7.4, -14.4, 17, -8.4, 13, 5.4, 16.6, 20.6)),
  dir_right: must(g => arrowAt(g, 0, 0, Math.PI / 2, 48, 6.4, 9.4, 15, 21, WHITE)),
  dir_left: must(g => arrowAt(g, 0, 0, -Math.PI / 2, 48, 6.4, 9.4, 15, 21, WHITE)),
  no_parking: { s: ['circ', .6], bg: RED, draw(g) { ringFace(g); disc(g, 0, 0, 19.8, BLUE); clipDisc(g, 20.6, () => { slash(g, 22, 6, 1, WHITE); }); slash(g, 22, 4.6); } },
  no_stopping: { s: ['circ', .6], bg: RED, draw(g) { ringFace(g); disc(g, 0, 0, 19.8, BLUE); clipDisc(g, 20.6, () => { slash(g, 22, 6, 1, WHITE); slash(g, 22, 6, -1, WHITE); }); slash(g, 22, 4.6); slash(g, 22, 4.6, -1); } },
  max_weight: ban((g, t) => txt(g, t || '3,5 t', 0, .3, 11.4, 32, INK, 700, .86), true),
  max_width: ban((g, t) => { txt(g, t || '2,3 m', 0, .3, 8.4, 22, INK, 700, .86); poly(g, [[-20.6, -6.4], [-20.6, 6.4], [-13.4, 0]], INK); poly(g, [[20.6, -6.4], [20.6, 6.4], [13.4, 0]], INK); }, true),
  max_height: ban((g, t) => { txt(g, t || '3,5 m', 0, .3, 9.4, 30, INK, 700, .86); poly(g, [[-6.4, -20.6], [6.4, -20.6], [0, -13.4]], INK); poly(g, [[-6.4, 20.6], [6.4, 20.6], [0, 13.4]], INK); }, true),
  cycle_path: must(g => bicycle(g, 0, 1, 1.42, WHITE)),
  footpath: must(g => { person(g, -5.6, -1.6, 1.22, WHITE, false, 1, true); person(g, 9.6, 6.2, .7, WHITE); }),

  speed: ban((g, t) => speedNum(g, t), true),
  speed_end: { s: ['circ', .6], bg: INK, dyn: true, draw(g, t) { disc(g, 0, 0, 34, INK); disc(g, 0, 0, 29.5, WHITE); const s = String(t || '50'); txt(g, s, 0, .3, 23, s.length > 2 ? 47 : 41, INK, 700, .86); cancelNum(g, 29.5, 6, 2.5); } },
  general50: { s: ['circ', .6], bg: RED, draw(g) { ringFace(g); arcText(g, 'Limite générale', 24.6, 5.5, WHITE); speedNum(g, '50'); } },
  general50_end: { s: ['circ', .6], bg: GREY, draw(g) { ringFace(g, 10, GREY); arcText(g, 'Limite générale', 24.6, 5.5, WHITE); speedNum(g, '50'); cancelNum(g, 20, 6, 2.2); } },
  zone30: { s: ['rect', .7, .9, .03], bg: WHITE, draw(g, t, W, H) { zonePlate(g, W, H, false, 9.4, () => roundel(g, 0, 9, 26, '30')); } },
  zone30_end: { s: ['rect', .7, .9, .03], bg: WHITE, draw(g, t, W, H) { zonePlate(g, W, H, true, 9.4, () => roundel(g, 0, 9, 26, '30', true)); } },
  zone20: { s: ['rect', .9, .63, .03], bg: WHITE, draw(g, t, W, H) { zonePlate(g, W, H, false, 7.4, () => { g.save(); g.translate(0, 6.6); meetPicture(g, false); g.restore(); }); } },
  zone20_end: { s: ['rect', .9, .63, .03], bg: WHITE, draw(g, t, W, H) { zonePlate(g, W, H, true, 7.4, () => { g.save(); g.translate(0, 6.6); meetPicture(g, true); g.restore(); }); } },

  crossing_warn: warn(g => { zebra(g, 10.4, 6, 2.5, 4.7, 5.4, 1.55); person(g, .6, -1.4, .8, INK, false, 1, true); }),
  children: warn(g => { person(g, -6.6, 4.4, .74, INK, true); person(g, 7.4, 6.6, .62, INK, true); g.fillStyle = INK; g.fillRect(11.6, 5.4, 4.4, 3.4); }),
  bend_right: warn(g => bend(g, 1)), bend_left: warn(g => bend(g, -1)),
  double_bend: warn(g => dbend(g, 1)), double_bend_left: warn(g => dbend(g, -1)),
  bump: warn(g => { g.beginPath(); g.moveTo(-17.4, 12.6); g.lineTo(-17.4, 6.4); g.bezierCurveTo(-13.4, 6.4, -13, .4, -8.6, .4); g.bezierCurveTo(-4.4, .4, -3.6, 4.4, 0, 4.4); g.bezierCurveTo(3.6, 4.4, 4.4, .4, 8.6, .4); g.bezierCurveTo(13, .4, 13.4, 6.4, 17.4, 6.4); g.lineTo(17.4, 12.6); g.closePath(); g.fillStyle = INK; g.fill(); }),
  narrow: warn(g => { for (const m of [-1, 1]) { g.beginPath(); g.moveTo(m * 10.4, 16.4); g.lineTo(m * 10.4, 9); g.bezierCurveTo(m * 10.4, 3, m * 4.6, 2.4, m * 4.6, -3.6); g.lineTo(m * 4.6, -13.4); g.lineWidth = 4.4; g.strokeStyle = INK; g.lineCap = 'butt'; g.stroke(); } }),
  descent: warn((g, t) => slope(g, t, 1), true),
  climb: warn((g, t) => slope(g, t, -1), true),
  roadworks: warn(g => { g.translate(.6, .4); g.scale(.94, .94); worker(g); }),
  level_crossing: warn(g => { g.translate(0, 3.4); fence(g); }),
  signals_warn: warn(g => { [['#e3222b', -10.4], ['#ffd012', -.4], ['#0f9a4a', 9.6]].forEach(([c, y]) => { disc(g, 0, y, 4.5, INK); disc(g, 0, y, 3.5, c); }); }),
  cyclists: warn(g => bicycle(g, 0, 5.4, 1.1)),
  roundabout_warn: warn(g => ringArrows(g, 0, 3.4, 9.6, 3.9, INK, 6.4, 9)),
  other_danger: warn(g => { poly(g, [[-3.2, -16], [3.2, -16], [2, 6.4], [-2, 6.4]], INK); disc(g, 0, 12.4, 3.1, INK); }),
  two_way: warn(g => { arrowAt(g, -6.6, 1.6, Math.PI, 28, 3.6, 3.6, 8.4, 10.6, INK); arrowAt(g, 6.6, 1.6, 0, 28, 3.6, 3.6, 8.4, 10.6, INK); }),

  crossing: info(.5, .7, g => { rpoly(g, [[0, -31.4], [20.4, 3.4], [-20.4, 3.4]], 1, WHITE); g.save(); g.translate(0, -9.4); g.scale(.62, .62); zebra(g, 10.4, 6, 2.5, 4.7, 5.4, 1.55); person(g, .6, -1.4, .8, INK, false, 1, true); g.restore(); }),
  oneway: info(.6, .6, g => arrowAt(g, 0, 0, 0, 46, 6.4, 9.4, 15, 21, WHITE)),
  deadend: info(.6, .6, g => { g.fillStyle = WHITE; g.fillRect(-6.4, -10, 12.8, 39.1); g.fillRect(-15.4, -17.6, 30.8, 12.4); g.fillStyle = RED; g.fillRect(-14.2, -16.4, 28.4, 10); }),
  parking: info(.6, .6, g => txt(g, 'P', 1.4, .4, 37, 40, WHITE, 700)),
  hospital: info(.6, .6, g => txt(g, 'H', 0, .2, 35, 40, WHITE, 700)),
  bus_stop: { s: ['rect', .46, .58, .025], bg: WHITE, dyn: true, draw(g, t, W, H) { g.fillStyle = WHITE; g.fillRect(-W, -H, 2 * W, 2 * H); rrect(g, -W / 2 + 1.2, -H / 2 + 1.2, W - 2.4, 35, 1.8, BLUE); g.fillStyle = YEL; g.fillRect(-W / 2 + 1.2, -H / 2 + 34.6, W - 2.4, 2.4);
    disc(g, 0, -H / 2 + 18, 13.4, WHITE); busFront(g, 0, -H / 2 + 18, 1.06, BLUE, WHITE); const s = String(t || 'Arrêt').split(/\||\n/); if (s.length > 1) { txt(g, s[0], 0, 14.6, 4.6, W - 7, INK); txt(g, s[1], 0, 22.4, 3.6, W - 7, INK, 500); } else txt(g, s[0], 0, 17.4, 5.4, W - 7, INK); } },
  town: townDef(true, false), town_end: townDef(true, true), town_minor: townDef(false, false), town_minor_end: townDef(false, true),
  plate: { s: t => { const L = String(t || '50 m').split(/\||\n/); return ['rect', Math.max(.4, Math.min(1.05, .14 + Math.max(...L.map(x => x.length)) * .06)), L.length > 1 ? .3 : .2, .02]; }, bg: WHITE, dyn: true,
    draw(g, t, W, H) { whitePanel(g, W, H, 2, .7, .6); const L = String(t || '50 m').split(/\||\n/); L.slice(0, 2).forEach((s, i) => txt(g, s, 0, L.length > 1 ? (i - .5) * 11.6 : .2, L.length > 1 ? 6.4 : 8.6, W - 6, INK, 600, .92)); } },
  _unknown: { s: ['rect', .5, .5, .03], bg: PLATE_GREY, draw(g) { g.fillStyle = PLATE_GREY; g.fillRect(-40, -40, 80, 80); } },
};
T.keep_right.base = 1.25;   // on traffic islands the disc sits low

// ---- outlines in metres, counter-clockwise, origin = centre of the bounding box -----------------------------------------
function roundPoly(P, r, seg = 4) { const out = [], n = P.length;
  for (let i = 0; i < n; i++) { const v = P[i], a = P[(i + n - 1) % n], b = P[(i + 1) % n], ua = [a[0] - v[0], a[1] - v[1]], ub = [b[0] - v[0], b[1] - v[1]], la = Math.hypot(...ua), lb = Math.hypot(...ub);
    ua[0] /= la; ua[1] /= la; ub[0] /= lb; ub[1] /= lb; const half = Math.acos(Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1]))) / 2, d = r / Math.tan(half), bl = Math.hypot(ua[0] + ub[0], ua[1] + ub[1]) || 1;
    const c = [v[0] + (ua[0] + ub[0]) / bl * r / Math.sin(half), v[1] + (ua[1] + ub[1]) / bl * r / Math.sin(half)], p0 = [v[0] + ua[0] * d, v[1] + ua[1] * d], p1 = [v[0] + ub[0] * d, v[1] + ub[1] * d];
    let a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]), a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]); while (a1 - a0 > Math.PI) a1 -= 2 * Math.PI; while (a1 - a0 < -Math.PI) a1 += 2 * Math.PI;
    for (let k = 0; k <= seg; k++) { const t = a0 + (a1 - a0) * k / seg; out.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); } }
  return out; }
function outline(s) {   // -> { pts, w, h, cut: how far below the top edge the pole stops }
  const [k, a, b, r] = s;
  if (k === 'tri') { const S = TS / 100, H = TH / 100; return a > 0 ? { pts: roundPoly([[-S / 2, -H / 2], [S / 2, -H / 2], [0, H / 2]], .035, 5), w: S, h: H, cut: .17 } : { pts: roundPoly([[0, -H / 2], [S / 2, H / 2], [-S / 2, H / 2]], .035, 5), w: S, h: H, cut: .035 }; }
  if (k === 'oct') { const R = a / 2 / Math.cos(Math.PI / 8), P = []; for (let i = 0; i < 8; i++) { const t = Math.PI / 8 + i * Math.PI / 4; P.push([R * Math.cos(t), R * Math.sin(t)]); } return { pts: roundPoly(P, .02, 2), w: a, h: a, cut: .03 }; }
  if (k === 'circ') { const P = []; for (let i = 0; i < 40; i++) { const t = i / 40 * 2 * Math.PI; P.push([a / 2 * Math.cos(t), a / 2 * Math.sin(t)]); } return { pts: P, w: a, h: a, cut: .035 }; }
  if (k === 'dia') { const R = a * Math.SQRT1_2; return { pts: roundPoly([[R, 0], [0, R], [-R, 0], [0, -R]], .035, 4), w: 2 * R, h: 2 * R, cut: .13 }; }
  return { pts: roundPoly([[-a / 2, -b / 2], [a / 2, -b / 2], [a / 2, b / 2], [-a / 2, b / 2]], r || .03, 4), w: a, h: b, cut: .03 };
}
function spanAt(pts, y) { let x0 = 1e9, x1 = -1e9; const n = pts.length; for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; if ((a[1] - y) * (b[1] - y) > 0 || a[1] === b[1]) continue; const x = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]); x0 = Math.min(x0, x); x1 = Math.max(x1, x); } return x1 > x0 ? [x0, x1] : null; }

// ---- geometry soup --------------------------------------------------------------------------------------------------
class Soup { constructor() { this.p = []; this.n = []; this.u = []; this.c = []; this.k = []; this.i = []; this.count = 0; }
  v(p, n, u, v, c, k) { this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.u.push(u, v); this.c.push(c[0], c[1], c[2]); this.k.push(k); return this.count++; }
  geo() { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3)); g.setAttribute('aK', new THREE.Float32BufferAttribute(this.k, 1)); g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1)); g.computeBoundingSphere(); return g; } }
const lin = h => { const c = new THREE.Color(h); return [c.r, c.g, c.b]; };   // THREE.Color converts sRGB hex to linear
const hash = (x, z, k) => { const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return s - Math.floor(s); };
const STEEL = lin('#aeb4b8'), ALU = lin('#b9bdc0'), ALU_EDGE = lin('#c9cccd'), CLAMP = lin('#8f969b'), RAILC = lin('#9da3a7'), CAP = lin('#2b2d30'), ONE = [1, 1, 1];

const warned = new Set();
export function makeSigns(ctx, signs = [], markings = []) {
  const { scene, U, patch, hAt, hRoad } = ctx;

  // ---- 1. which faces are needed, and where they go in the atlas ------------------------------------------------------
  const faces = new Map();
  const faceOf = (type, text) => { let def = T[type]; if (!def || type[0] === '_') { if (!warned.has(type)) { warned.add(type); console.warn(`signs3d: unknown sign type "${type}" — drawing a blank plate`); } def = T._unknown; type = '_unknown'; text = ''; }
    const dyn = !!def.dyn, key = type + (dyn && text ? '|' + text : ''); let f = faces.get(key);
    if (!f) { const o = outline(typeof def.s === 'function' ? def.s(text) : def.s); faces.set(key, f = { key, def, text: text || '', ...o }); } return f; };
  const poles = signs.map(s => ({ s, plates: (s.types || []).map((t, i) => faceOf(String(t), s.text && s.text[i] != null ? String(s.text[i]) : '')) }));
  let ppm = PPM, AH = 64; const list = [...faces.values()].sort((a, b) => b.h - a.h || b.w - a.w);
  for (; ;) { let x = 0, y = 0, row = 0; for (const f of list) { f.cw = Math.ceil(f.w * ppm) + 2 * PAD; f.ch = Math.ceil(f.h * ppm) + 2 * PAD; if (x + f.cw > ATLAS_W) { x = 0; y += row; row = 0; } f.x = x; f.y = y; x += f.cw; row = Math.max(row, f.ch); }
    if (y + row <= 4096) { while (AH < y + row) AH *= 2; break; } ppm *= .85; }
  const cv = document.createElement('canvas'); cv.width = ATLAS_W; cv.height = AH; const g = cv.getContext('2d'); g.fillStyle = PLATE_GREY; g.fillRect(0, 0, ATLAS_W, AH);
  for (const f of list) { g.save(); g.beginPath(); g.rect(f.x, f.y, f.cw, f.ch); g.clip(); g.fillStyle = f.def.bg; g.fillRect(f.x, f.y, f.cw, f.ch);
    g.translate(f.x + f.cw / 2, f.y + f.ch / 2); g.scale(ppm / 100, ppm / 100);
    try { f.def.draw(g, f.text, f.w * 100, f.h * 100); } catch (e) { console.warn('signs3d: could not paint ' + f.key, e); }
    g.restore(); }
  const atlas = new THREE.CanvasTexture(cv); atlas.colorSpace = THREE.SRGBColorSpace; atlas.anisotropy = 16; atlas.generateMipmaps = true; atlas.minFilter = THREE.LinearMipmapLinearFilter; atlas.magFilter = THREE.LinearFilter;

  // ---- 2. poles and plates: one mesh -----------------------------------------------------------------------------------
  const S = new Soup();
  for (const pole of poles) { const { s, plates } = pole; if (!plates.length) continue;
    let tx = s.dir ? s.dir[0] : 0, tz = s.dir ? s.dir[1] : -1; const tl = Math.hypot(tx, tz) || 1, yaw = (hash(s.x, s.z, 1) - .5) * .09, cs = Math.cos(yaw), sn = Math.sin(yaw);
    tx /= tl; tz /= tl; [tx, tz] = [tx * cs - tz * sn, tx * sn + tz * cs];
    const X = [-tz, 0, tx], N = [-tx, 0, -tz], y0 = hAt(s.x, s.z);
    const W = (x, y, z) => [s.x + X[0] * x + N[0] * z, y0 + y, s.z + X[2] * x + N[2] * z], D = (x, y, z) => [X[0] * x + N[0] * z, y, X[2] * x + N[2] * z];
    const box = (cx, cy, cz, hx, hy, hz, col) => { for (const [ax, sg] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) { const n = [0, 0, 0]; n[ax] = sg; const a1 = (ax + 1) % 3, a2 = (ax + 2) % 3, h = [hx, hy, hz], c = [cx, cy, cz], id = [];
      for (const [e1, e2] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const q = [0, 0, 0]; q[ax] = c[ax] + sg * h[ax]; q[a1] = c[a1] + e1 * sg * h[a1]; q[a2] = c[a2] + e2 * h[a2]; id.push(S.v(W(q[0], q[1], q[2]), D(n[0], n[1], n[2]), 0, 0, col, 1)); }
      S.i.push(id[0], id[1], id[2], id[0], id[2], id[3]); } };
    // stack from the bottom up
    let y = Math.min(...plates.map(f => f.def.base || MOUNT)); const placed = [];
    for (let i = plates.length - 1; i >= 0; i--) { const f = plates[i]; placed[i] = y + f.h / 2; y += f.h + GAP; }
    const top = placed[0] + plates[0].h / 2 - plates[0].cut; pole.top = top; pole.base = placed[plates.length - 1] - plates[plates.length - 1].h / 2; const zf = POLE_R + RAIL + EDGE;
    // the pole: 60 mm galvanised tube with a plastic cap
    { const SEG = 10, ring = [], bot = -.35; for (let k = 0; k <= SEG; k++) { const a = k / SEG * 2 * Math.PI, c = Math.cos(a), si = Math.sin(a); ring.push([S.v(W(c * POLE_R, bot, si * POLE_R), D(c, 0, si), 0, 0, STEEL, 1), S.v(W(c * POLE_R, top, si * POLE_R), D(c, 0, si), 0, 0, STEEL, 1)]); }
      for (let k = 0; k < SEG; k++) { const a = ring[k], b = ring[k + 1]; S.i.push(a[0], a[1], b[1], a[0], b[1], b[0]); }
      const c0 = S.v(W(0, top + .012, 0), [0, 1, 0], 0, 0, CAP, 1), cap = []; for (let k = 0; k < SEG; k++) { const a = k / SEG * 2 * Math.PI; cap.push(S.v(W(Math.cos(a) * (POLE_R + .002), top, Math.sin(a) * (POLE_R + .002)), D(Math.cos(a) * .7, .7, Math.sin(a) * .7), 0, 0, CAP, 1)); }
      for (let k = 0; k < SEG; k++) S.i.push(c0, cap[(k + 1) % SEG], cap[k]); }
    plates.forEach((f, pi) => { const cy = placed[pi], P = f.pts, n = P.length, zb = zf - EDGE;
      const uv = p => [(f.x + PAD + (p[0] + f.w / 2) * ppm) / ATLAS_W, 1 - (f.y + PAD + (f.h / 2 - p[1]) * ppm) / AH];
      // printed face
      { const c = uv([0, 0]), c0 = S.v(W(0, cy, zf), N, c[0], c[1], ONE, 0), id = P.map(p => { const t = uv(p); return S.v(W(p[0], cy + p[1], zf), N, t[0], t[1], ONE, 0); }); for (let k = 0; k < n; k++) S.i.push(c0, id[k], id[(k + 1) % n]); }
      // back
      { const nb = [-N[0], 0, -N[2]], c0 = S.v(W(0, cy, zb), nb, 0, 0, ALU, 1), id = P.map(p => S.v(W(p[0], cy + p[1], zb), nb, 0, 0, ALU, 1)); for (let k = 0; k < n; k++) S.i.push(c0, id[(k + 1) % n], id[k]); }
      // folded edge
      { const id = P.map((p, k) => { const a = P[(k + n - 1) % n], b = P[(k + 1) % n]; let nx = b[1] - a[1], ny = -(b[0] - a[0]); const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l; const nn = D(nx, ny, 0); return [S.v(W(p[0], cy + p[1], zf), nn, 0, 0, ALU_EDGE, 1), S.v(W(p[0], cy + p[1], zb), nn, 0, 0, ALU_EDGE, 1)]; });
        for (let k = 0; k < n; k++) { const a = id[k], b = id[(k + 1) % n]; S.i.push(a[0], a[1], b[1], a[0], b[1], b[0]); } }
      // rails across the back and the clamps that hold them to the pole
      for (const ry of f.h < .36 ? [0] : [-f.h * .2, f.h * .2]) { const sp = spanAt(P, ry), yy = cy + ry; if (!sp || yy + .03 > top) continue; const x0 = sp[0] * .86, x1 = sp[1] * .86;
        box((x0 + x1) / 2, yy, zb - RAIL / 2, (x1 - x0) / 2, .019, RAIL / 2, RAILC); box(0, yy, -.004, POLE_R + .013, .026, POLE_R + .012, CLAMP); box(POLE_R + .02, yy, .0, .008, .012, .012, CAP); box(-POLE_R - .02, yy, 0, .008, .012, .012, CAP); }
    }); }
  const mat = patch(new THREE.MeshStandardMaterial({ map: atlas, vertexColors: true, roughness: .5, metalness: 0 }), 'signs3d', {
    vDecl: 'attribute float aK; varying float vK;', vert: 'vK = aK;', fDecl: 'varying float vK;',
    color: `float sgn = texture2D(tNoise, vWp.xy * .31 + vWp.z * .27).r, sgf = texture2D(tNoise, vWp.xz * 2.3 + vWp.y * 1.7).g;
      if (vK > .5) diffuseColor.rgb = vColor.rgb * (.8 + .22 * sgn + .14 * sgf); else diffuseColor.rgb *= .76 + .08 * sgn;`,
    rough: 'roughnessFactor = vK > .5 ? mix(.34, .62, sgf) : .46;', metal: 'metalnessFactor = vK > .5 ? .78 : 0.;',
    emissive: 'if (vK < .5) totalEmissiveRadiance += diffuseColor.rgb * (.05 + .62 * uNight);' });   // retro-reflective sheeting: never quite dark
  let mesh = null; if (S.count) { mesh = new THREE.Mesh(S.geo(), mat); mesh.castShadow = true; mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.name = 'signs'; scene.add(mesh); }

  // ---- 3. markings: one mesh of white triangles on the road ---------------------------------------------------------------
  const MP = [], MN = [], MC = [], PAINT = lin('#e6e4dc');
  const stopLines = markings.filter(m => m.type === 'stopline');
  for (const m of markings) { let tx = m.dir ? m.dir[0] : 0, tz = m.dir ? m.dir[1] : -1; const l = Math.hypot(tx, tz) || 1; tx /= l; tz /= l; const rx = -tz, rz = tx, w = m.w || 3.2; let ox = m.x, oz = m.z;
    const P = (a, b) => { const x = ox + rx * a + tx * b, z = oz + rz * a + tz * b; return [x, hRoad(x, z) + .094, z]; };   // a = metres to the right, b = metres ahead
    const tri = (A, B, C) => { const up = (B[2] - A[2]) * (C[0] - A[0]) - (B[0] - A[0]) * (C[2] - A[2]) > 0; for (const p of up ? [A, B, C] : [A, C, B]) { MP.push(p[0], p[1], p[2]); MN.push(0, 1, 0); MC.push(PAINT[0], PAINT[1], PAINT[2]); } };
    const quad = (A, B, C, D) => { tri(A, B, C); tri(A, C, D); };
    if (m.type === 'stopline') { const n = Math.max(1, Math.round(w / .8)); for (let i = 0; i < n; i++) { const a0 = -w / 2 + w * i / n, a1 = -w / 2 + w * (i + 1) / n; quad(P(a0, -.25), P(a1, -.25), P(a1, .25), P(a0, .25)); } }
    else if (m.type === 'teeth') { const base = .5, len = .7, pitch = .75, n = Math.max(1, Math.floor((w - .1 + .25) / pitch)), x0 = -((n - 1) * pitch) / 2;   // "dents de requin": the points face the waiting driver
      for (let i = 0; i < n; i++) { const c = x0 + i * pitch; tri(P(c - base / 2, len / 2), P(c + base / 2, len / 2), P(c, -len / 2)); } }
    else if (m.type === 'stoptext') { const H = 3, total = Math.min(w - .7, 2.7), lw = total * .2, gap = total * .2 / 3, pen = .08;
      const sl = stopLines.find(q => Math.hypot(q.x - m.x, q.z - m.z) < 2.4 && (q.dir ? q.dir[0] * tx + q.dir[1] * tz : 1) > .7 * Math.hypot(...(q.dir || [1, 0])));
      if (sl) { ox = sl.x - tx * (2.25 + H / 2); oz = sl.z - tz * (2.25 + H / 2); }
      const arc = (cx, cy, r, a0, a1, n = 10) => { const o = []; for (let k = 0; k <= n; k++) { const t = (a0 + (a1 - a0) * k / n) * Math.PI / 180; o.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]); } return o; };
      const GL = {   // centre lines in a 0.62 x 1 box, pen 0.16
        S: [{ p: [...arc(.34, .72, .2, 12, 90, 6), ...arc(.28, .71, .21, 90, 270, 12), ...arc(.34, .29, .21, 90, -90, 12), ...arc(.28, .28, .2, 270, 192, 6)] }],
        T: [{ p: [[0, .92], [.62, .92]] }, { p: [[.31, 0], [.31, .92]] }],
        O: [{ p: [...arc(.34, .72, .2, 0, 90, 6), ...arc(.28, .72, .2, 90, 180, 6), ...arc(.28, .28, .2, 180, 270, 6), ...arc(.34, .28, .2, 270, 360, 6)], closed: true }],
        P: [{ p: [[.08, 0], [.08, 1]] }, { p: [[.08, .92], [.33, .92], ...arc(.33, .69, .23, 90, -90, 12), [.08, .46]] }] };
      'STOP'.split('').forEach((ch, li) => { const cx = -total / 2 + lw / 2 + li * (lw + gap), M = (u, v) => P(cx + (u - .31) / .62 * lw, (v - .5) * H);
        for (const st of GL[ch]) { const p = st.p.filter((q, i) => !i || Math.hypot(q[0] - st.p[i - 1][0], q[1] - st.p[i - 1][1]) > 1e-4), n = p.length, e = [];
          for (let i = 0; i < n; i++) { const a = st.closed ? p[(i + n - 1) % n] : p[Math.max(0, i - 1)], b = st.closed ? p[(i + 1) % n] : p[Math.min(n - 1, i + 1)]; let dx = b[0] - a[0], dy = b[1] - a[1]; const dl = Math.hypot(dx, dy) || 1; dx /= dl; dy /= dl;
            const c = p[i], nx = -dy, ny = dx; let mit = 1; if (i > 0 || st.closed) { const q = p[(i + n - 1) % n]; let sx = c[0] - q[0], sy = c[1] - q[1]; const sl2 = Math.hypot(sx, sy) || 1; mit = 1 / Math.max(.6, Math.abs((-sy / sl2) * nx + (sx / sl2) * ny)); }
            e.push([M(c[0] + nx * pen * mit, c[1] + ny * pen * mit), M(c[0] - nx * pen * mit, c[1] - ny * pen * mit)]); }
          for (let i = 0; i < (st.closed ? n : n - 1); i++) { const a = e[i], b = e[(i + 1) % n]; quad(a[0], a[1], b[1], b[0]); } } }); }
    else if (!warned.has('m:' + m.type)) { warned.add('m:' + m.type); console.warn(`signs3d: unknown marking type "${m.type}"`); } }
  let marks = null;
  if (MP.length) { const mg = new THREE.BufferGeometry(); mg.setAttribute('position', new THREE.Float32BufferAttribute(MP, 3)); mg.setAttribute('normal', new THREE.Float32BufferAttribute(MN, 3)); mg.setAttribute('color', new THREE.Float32BufferAttribute(MC, 3));
    const mm = patch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .72, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -30 }), 'signs3dmark', { color: `
      float wn = texture2D(tNoise, vWp.xz / 1.7).r, wf = texture2D(tNoise, vWp.xz / .11).g, wm = texture2D(tNoise, vWp.xz / .47).b, wc = texture2D(tNoise, vWp.xz / .031).r;
      diffuseColor.rgb *= .76 + .26 * wn; float worn = smoothstep(.56, .8, wf * .4 + wm * .38 + wc * .14 + (1. - wn) * .3);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.1, .1, .105) * (.8 + .5 * wm), worn * .42);`, rough: 'roughnessFactor = mix(.62, .9, worn);' });
    marks = new THREE.Mesh(mg, mm); marks.receiveShadow = true; marks.frustumCulled = false; marks.renderOrder = 3; marks.name = 'sign-markings'; scene.add(marks); }

  const out = { mesh, marks, atlas: cv, markList: markings.map(m => ({ type: m.type, x: m.x, z: m.z, y: hRoad(m.x, m.z), dir: m.dir })), list: poles.map(p => ({ x: p.s.x, z: p.s.z, y: hAt(p.s.x, p.s.z), dir: p.s.dir, types: p.s.types, top: p.top, base: p.base })), stats: { poles: poles.length, faces: faces.size, atlas: [ATLAS_W, AH], ppm: Math.round(ppm), signTriangles: S.i.length / 3, markTriangles: MP.length / 9, drawCalls: (mesh ? 1 : 0) + (marks ? 1 : 0) } };
  if (typeof window !== 'undefined') window.SIGNS3D = out;   // for inspection from the console / screenshot tools
  return out;
}
