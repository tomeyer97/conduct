// Shows what aware.js recognised: a panel (limit, road, the next situation with a who-gives-way diagram and the rule),
// labels pinned in the world, and coloured junction arms on the road itself.
import * as THREE from 'three';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const COL = { yield: '#ff5d5d', yields: '#3ddc84', equal: '#ffc247', none: '#8792a2', me: '#4da3ff', unclear: '#b79cff' };   // unclear: the inventory's neutral verdict (priority not settled: nobody is told to give way)
const DOT = f => f.type === 'junction' ? (f.arms && f.arms.some(a => a.role === 'yield') ? COL.yield : f.sub === 'unclear' ? COL.unclear : f.sub === 'pr' || f.sub === 'main?' ? '#ff9f43' : COL.yields) : f.type === 'roundabout' ? '#4da3ff' : f.type === 'crossing' ? '#f2c200' : f.type === 'limit' || f.type === 'zone' || f.type === 'town' ? '#ffffff' : f.type === 'note' ? '#c9a6ff' : f.type === 'school' || f.type === 'bus' ? '#ff9f43' : '#9fb0c6';
const SRC = f => f.src === 'verified' ? ['verified on Street View', 'ok'] : f.src === 'osm' ? ['mapped (OpenStreetMap)', 'ok'] : f.src === 'route inventory' ? ['route inventory + map', f.conf >= .7 ? 'ok' : 'warn'] : /inferred|width|geometry|heights/.test(f.src) ? ['worked out from the map', 'warn'] : [f.src, ''];
const SHORT = f => f.type === 'junction' ? ({ pr: f.arms && f.invStatus === 'pr_left' ? 'Priorité de droite (rien à droite)' : 'Priorité de droite', unclear: 'Priority not settled', 'main?': 'Priority unclear', exit: 'Give way (exit)', minor: 'Side access', main: 'Priority road', signals: 'Lights', signed: f.meIn && f.meIn.sign === 'stop' ? 'STOP' : f.meIn && f.meIn.sign ? 'Cédez le passage' : f.arms && f.arms.some(a => a.sign === 'stop') ? 'They have STOP' : 'They give way' }[f.sub] || 'Junction')
  : f.type === 'roundabout' ? (f.exit ? `Giratoire · exit ${f.exit}` : 'Giratoire') : f.type === 'crossing' ? (f.sub === 'unmarked' ? 'Crossing point' : 'Passage piétons') : f.type === 'limit' ? (f.v === 30 ? 'Zone 30' : f.v + ' km/h') : f.type === 'bus' ? 'Arrêt de bus' : f.type === 'school' ? 'Children' : f.type === 'note' ? f.title.slice(0, 30) + (f.title.length > 30 ? '…' : '') : f.title.split(/[:,(]/)[0].slice(0, 28);

function diagram(f) {   // top-down: I arrive from the bottom
  const S = 132, c = S / 2, L = 50, P = (deg, r) => [c + Math.sin(deg * Math.PI / 180) * r, c - Math.cos(deg * Math.PI / 180) * r]; let o = `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" role="img" aria-label="Who gives way">`;
  const arm = (deg, col, w, r0 = 0) => { const a = P(deg, r0), b = P(deg, L + 10); return `<line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}" stroke="${col}" stroke-width="${w}" stroke-linecap="butt"/>`; };
  const signAt = (deg, kind) => { const p = P(deg + 16, L - 4); return kind === 'stop' ? `<polygon points="${[0, 1, 2, 3, 4, 5, 6, 7].map(i => (p[0] + Math.cos((i + .5) * Math.PI / 4) * 7).toFixed(1) + ',' + (p[1] + Math.sin((i + .5) * Math.PI / 4) * 7).toFixed(1)).join(' ')}" fill="#d8141b" stroke="#fff" stroke-width="1.2"/>` : `<polygon points="${p[0] - 7},${p[1] - 6} ${p[0] + 7},${p[1] - 6} ${p[0]},${p[1] + 7}" fill="#fff" stroke="#d8141b" stroke-width="2.4" stroke-linejoin="round"/>`; };
  if (f.type === 'roundabout') { const hin = f.meIn ? (f.meIn.bearing + 180) % 360 : 0, R = 22; const arms = f.ring.arms.filter((a, i, A) => A.findIndex(b => Math.abs(((b.bearing - a.bearing + 540) % 360) - 180) < 22) === i);
    for (const a of arms) { const deg = Math.atan2(a.at[0] - f.ring.c[0], -(a.at[1] - f.ring.c[1])) * 180 / Math.PI - hin, mine = f.meIn && a.node === f.meIn.node && a.r === f.meIn.r || f.exitArm && a.r === f.exitArm.r && a.node === f.exitArm.node; o += arm(f.ring.rad < 5 ? a.bearing - hin : deg, mine ? COL.me : '#56606f', 13, R - 2); }
    o += `<circle cx="${c}" cy="${c}" r="${R}" fill="none" stroke="${COL.yield}" stroke-width="12"/><circle cx="${c}" cy="${c}" r="${R - 9}" fill="#3c5a34"/>`;
    o += `<path d="M ${c + R} ${c} A ${R} ${R} 0 0 0 ${c} ${c - R}" fill="none" stroke="#fff" stroke-width="1.6" marker-end="url(#ah)"/><defs><marker id="ah" viewBox="0 0 6 6" refX="3" refY="3" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0 L6 3 L0 6z" fill="#fff"/></marker></defs>`;
    return o + '</svg>'; }
  const arms = f.arms || []; for (const a of arms) { if (a === f.meIn) continue; o += arm(a.relIn, a.role === 'yield' ? COL.yield : a.role === 'yields' ? COL.yields : a.role === 'equal' ? COL.equal : a.role === 'unclear' ? COL.unclear : COL.none, 14); }
  o += arm(180, COL.me, 14); o += `<circle cx="${c}" cy="${c}" r="9" fill="#56606f"/>`;
  for (const a of arms) if (a.sign) o += signAt(a === f.meIn ? 180 : a.relIn, a.sign);
  if (f.meOut) { const e = P(f.meOut.relIn, L - 6), s0 = P(180, L - 2); o += `<defs><marker id="ah" viewBox="0 0 6 6" refX="4" refY="3" markerWidth="4.5" markerHeight="4.5" orient="auto"><path d="M0 0 L6 3 L0 6z" fill="#fff"/></marker></defs><path d="M ${s0[0]} ${s0[1]} Q ${c} ${c} ${e[0].toFixed(1)} ${e[1].toFixed(1)}" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" marker-end="url(#ah)"/>`; }
  return o + '</svg>'; }

export function makeAwareUI({ AW, B, path, scene, camera, jump, key = 'a' }) {
  const $ = id => document.getElementById(id), panel = $('aware'), labels = $('labels'); let on = false, showAll = false, lastKey = '', lastList = '';   // the panel starts closed: F2 (or its button) opens it
  let route = AW.route, offRoute = [];
  const inventory = () => { const n = AW.features.length, c = AW.counts, sum = k => Object.entries(c).filter(([x]) => x.startsWith(k)).reduce((a, [, v]) => a + v, 0); $('awInv').innerHTML = `<b>${n}</b> traffic facts read from the map here: ${sum('junction')} junctions (${c['junction:pr'] || 0} priorité de droite, ${c['junction:signed'] || 0} signed, ${c['junction:minor'] || 0} private/access exits), ${sum('roundabout')} roundabouts, ${c.crossing || 0} crossings, ${AW.signs.length} signs placed, ${c.bus || 0} bus stops, ${c.school || 0} schools.`; };
  // ---- coloured arms on the road, built once per junction ---------------------------------------------------------
  const mats = {}, mat = col => mats[col] || (mats[col] = new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: .22, side: THREE.DoubleSide, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -40 }));
  const ribbon = (pts, w, col, y = .1) => { const pos = [], idx = []; pts.forEach((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = -(b[1] - a[1]) / l * w / 2, nz = (b[0] - a[0]) / l * w / 2, h = (B.surface(p[0], p[1]) ?? B.hRoad(p[0], p[1])) + y - .06; pos.push(p[0] - nx, h, p[1] - nz, p[0] + nx, h, p[1] + nz); if (i) { const k = i * 2; idx.push(k - 2, k, k - 1, k - 1, k, k + 1); } });
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); const m = new THREE.Mesh(g, mat(col)); m.renderOrder = 5; m.frustumCulled = false; return m; };
  const dense = pts => { const o = []; for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3)); for (let j = i === 1 ? 0 : 1; j <= k; j++) o.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]); } return o; };
  // built only once the ground under the junction is loaded (else the paint would hang at the coarse height, across house fronts)
  const groundReady = f => { if (!B.inNear(f.p[0], f.p[1])) return false; if (f.arms) for (const a of f.arms) { const e = a.line && a.line[a.line.length - 1]; if (e && !B.inNear(e[0], e[1])) return false; } return true; };
  const overlay = new Map(), getOverlay = f => { if (overlay.has(f.id)) return overlay.get(f.id); if (!groundReady(f)) return null; const g = new THREE.Group();
    if (f.type === 'junction') for (const a of f.arms) { if (a === f.meIn || a === f.meOut || !a.role || a.role === 'none') continue; g.add(ribbon(dense(a.line.slice(0)), a.w * .92, COL[a.role] || COL.none)); }
    if (f.type === 'roundabout') { const pts = []; for (let i = 0; i <= 40; i++) pts.push([f.ring.c[0] + Math.cos(i / 40 * 6.2832) * f.ring.rad, f.ring.c[1] + Math.sin(i / 40 * 6.2832) * f.ring.rad]); if (f.ring.rad > 5) g.add(ribbon(pts, 5.4, COL.yield)); }
    const mine = []; for (let s = Math.max(0, f.s - 26); s <= Math.min(path.length - 1, (f.sEnd || f.s) + 26); s += 2) { const a = path[Math.max(0, s - 3)], b = path[Math.min(path.length - 1, s + 3)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; mine.push([path[s][0] - (b[1] - a[1]) / l * 1.45, path[s][1] + (b[0] - a[0]) / l * 1.45]); } g.add(ribbon(mine, .45, COL.me, .13));
    g.visible = false; scene.add(g); overlay.set(f.id, g); return g; };
  // ---- world labels ------------------------------------------------------------------------------------------------
  const pool = [], v = new THREE.Vector3(); for (let i = 0; i < 18; i++) { const d = document.createElement('div'); d.className = 'wl'; d.innerHTML = '<span class="pill"><i></i><b></b><em></em></span><span class="stem"></span>'; labels.appendChild(d); pool.push(d); }
  // another route (or the first one): new analysis, new path; the overlays of the old one are thrown away
  const setData = (aw, p) => { AW = aw; path = p; route = AW.route; inventory(); for (const g of overlay.values()) { scene.remove(g); g.traverse(o => { if (o.geometry) o.geometry.dispose(); }); } overlay.clear(); lastKey = ''; lastList = ''; for (const el of pool) el._id = null;
    offRoute = AW.features.filter(f => f.s == null && !f.merged && (f.type === 'junction' || f.type === 'roundabout' || f.type === 'crossing' || f.type === 'school' || f.type === 'bus')); };
  setData(AW, path);
  $('awAll').onclick = () => { showAll = !showAll; $('awAll').textContent = showAll ? 'Show next only' : `All ${route.length} on this route`; lastList = ''; };
  $('awList').onclick = e => { const li = e.target.closest('[data-s]'); if (li) jump(Math.max(2, +li.dataset.s - 28)); };
  const setOn = x => { on = x; $('awBtn').classList.toggle('on', on); document.body.classList.toggle('noaware', !on); if (!on) for (const g of overlay.values()) g.visible = false; };
  $('awBtn').onclick = () => setOn(!on); addEventListener('keydown', e => { if (e.key === key) setOn(!on); }); setOn(on);

  function update(s, cam, carPos) { if (!on || document.body.classList.contains('noui')) { for (const g of overlay.values()) g.visible = false; return; }
    // --- panel ---
    const lim = AW.limitAt(s), r = AW.roadAt(s); $('awLim').textContent = lim.v; $('awRoad').textContent = r ? (r.name || 'Unnamed road') : '—';
    $('awKind').textContent = r ? `${{ primary: 'Main road', secondary: 'Main road', tertiary: 'Through road', unclassified: 'Minor road', residential: 'Residential street', living_street: 'Zone de rencontre', service: 'Private access', raceway: 'TCS grounds' }[r.k] || r.k} · ${r.oneway ? 'one-way' : 'two-way'} · ${r.w.toFixed(1)} m · ${lim.v === 30 ? 'zone 30' : lim.v <= 60 ? 'built-up' : 'out of town'}` : '';
    const ahead = route.filter(f => (f.sEnd || f.s) > s - 7), main = ahead.find(f => f.pri === 1 && f.s - s < 130 && (f.s > s - 1 || f.type === 'junction' || f.type === 'roundabout')) || ahead.find(f => f.pri <= 2 && f.type !== 'note' && f.s - s < 170) || ahead.find(f => f.pri <= 2);
    const key = main ? main.id : -1; if (key !== lastKey) { lastKey = key; const st = main ? SRC(main) : null;
      $('awMain').innerHTML = main ? `<div class="awT"><i style="background:${DOT(main)}"></i><div><b>${esc(main.title)}</b>${main.fr || main.name ? `<span>${esc([main.fr, main.name].filter(Boolean).join(' · '))}</span>` : ''}</div><em id="awD"></em></div>
        ${main.type === 'junction' || main.type === 'roundabout' ? `<div class="awDia">${diagram(main)}<ul><li><i style="background:${COL.me}"></i>your path</li><li><i style="background:${COL.yield}"></i>you give way</li><li><i style="background:${COL.yields}"></i>gives way to you</li><li><i style="background:${COL.equal}"></i>oncoming</li>${main.arms && main.arms.some(a => a.role === 'unclear') ? `<li><i style="background:${COL.unclear}"></i>not settled: look</li>` : ''}</ul></div>` : ''}
        <p>${esc(main.rule || '')}</p>${main.why && main.why.length ? `<details><summary>Why I think so</summary><ul class="why">${main.why.slice(0, 6).map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
        <div class="awS"><span class="${st[1]}">${esc(st[0])}</span><span>confidence ${Math.round(main.conf * 100)} %</span></div>` : '<p>No further situations on this stretch.</p>'; }
    const dEl = $('awD'); if (dEl && main) { const d = main.s - s; dEl.textContent = d > 4 ? Math.round(d / 5) * 5 + ' m' : 'now'; }
    const list = (showAll ? route : ahead.filter(f => f !== main).slice(0, 6)), lk = list.map(f => f.id).join() + (showAll ? Math.round(s / 20) : Math.round(s / 5));
    if (lk !== lastList) { lastList = lk; $('awList').innerHTML = list.map(f => `<li data-s="${f.s}" class="${f.pri >= 3 ? 'lo' : ''}${showAll && f.s < s - 7 ? ' past' : ''}"><i style="background:${DOT(f)}"></i><span>${esc(f.title)}</span><em>${showAll ? f.s + ' m' : Math.max(0, Math.round((f.s - s) / 5) * 5) + ' m'}</em></li>`).join(''); }
    // --- overlays: the junction being approached ---
    const act = route.filter(f => (f.type === 'junction' || f.type === 'roundabout') && f.s - s < (cam === 'aerial' ? 260 : 110) && (f.sEnd || f.s) - s > -14 && (f.pri <= 2));
    for (const [id, g] of overlay) g.visible = false; for (const f of act.slice(0, cam === 'aerial' ? 8 : 2)) { const g = getOverlay(f); if (g) g.visible = true; }
    if (overlay.size > 12) for (const [id, g] of overlay) if (!g.visible) { scene.remove(g); g.traverse(o => { if (o.geometry) o.geometry.dispose(); }); overlay.delete(id); }   // a whole route has hundreds of junctions: keep only the ones in view
    // --- world labels ---
    const W2 = innerWidth, H2 = innerHeight, cand = [];
    for (const f of ahead) { const d = f.s - s; if (d > (cam === 'aerial' ? 320 : 150)) break; if (d < -4 || f.type === 'road' || f.type === 'grade' || f.type === 'note' || (f.pri >= 3 && d > 60)) continue; cand.push([f, d]); }
    if (cam === 'aerial') for (const f of offRoute) { const d = Math.hypot(f.p[0] - carPos.x, f.p[1] - carPos.z); if (d < 230 && (f.type !== 'junction' || f.sub !== 'minor')) cand.push([f, d + 60]); }
    else for (const f of offRoute) { if (f.type !== 'junction' || f.sub === 'minor') continue; const d = Math.hypot(f.p[0] - carPos.x, f.p[1] - carPos.z); if (d < 60) cand.push([f, d + 40]); }
    cand.sort((a, b) => a[1] - b[1]); const placed = []; let k = 0;
    for (const [f, d] of cand) { if (k >= pool.length) break; const lift = cam === 'aerial' ? 9 : 3.4 + Math.min(3, d / 40); v.set(f.p[0], B.hRoad(f.p[0], f.p[1]) + lift, f.p[1]).project(camera); if (v.z > 1 || v.z < -1) continue;
      const x = (v.x * .5 + .5) * W2, y = (-v.y * .5 + .5) * H2; if (x < 40 || x > W2 - 40 || y < 70 || y > H2 - 90) continue; const txt = SHORT(f), w = txt.length * 6.6 + 70;
      if (placed.some(p => Math.abs(p[0] - x) < (p[2] + w) / 2 && Math.abs(p[1] - y) < 26)) continue; placed.push([x, y, w]);
      const el = pool[k++], on2 = f.s != null; el.style.display = 'block'; el.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px)`; el.style.opacity = on2 ? clampOp(d) : .78; el.classList.toggle('off', !on2);
      if (el._id !== f.id) { el._id = f.id; el.querySelector('i').style.background = DOT(f); el.querySelector('b').textContent = txt; } el.querySelector('em').textContent = on2 ? (d > 4 ? Math.round(d / 5) * 5 + ' m' : 'now') : ''; }
    for (; k < pool.length; k++) pool[k].style.display = 'none';
  }
  const clampOp = d => d < 90 ? 1 : Math.max(.45, 1 - (d - 90) / 120);
  return { update, setData };
}
