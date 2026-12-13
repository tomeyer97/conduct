// Village drill: enter and leave every village of the instructor's list in every direction.
//   data   : villages.json (tools/village-gates.mjs): per village its "gates" = the through-roads where the built-up area begins / ends
//   open   : Shift+V or the 🏘 button next to the route pills (a small picker), or a link from ../villages.html:
//            /3d/?village=<slug>            all entry → exit combinations of that village, in order
//            /3d/?village=<slug>&combo=<i>  start at combination i          &order=random  shuffled
//   drive  : each combination is a short route built at runtime with the scenario builder (scenario-draw.js: OSRM route + speed limits + signs):
//            it starts ~400 m outside the entry gate, goes through the village (through the centre when that is not a big detour) and ends ~300 m
//            past the exit gate. The examiner gives the normal French directions. At the end the next combination loads.
//            Keys:  ]  next combination ·  [  repeat this one.     Built combinations are cached in localStorage ('3d:vilcombos').
// Network: router.project-osrm.org only (coordinates of the gates), like the scenario mode.
(() => {
  const Q = new URLSearchParams(location.search), OSRM = 'https://router.project-osrm.org', KEY = '3d:vilcombos', MAXC = 80;
  const V = window.VDRILL = { active: false, data: null, village: null, combos: [], order: [], pos: 0, state: 'idle', route: null, building: false };
  let SIM = null, nextT = null, panel = null, loadP = null;
  const rad = d => d * Math.PI / 180;
  function hav(a, b) { const dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]), h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * 6371000 * Math.asin(Math.sqrt(h)); }
  const toast = (t, cls = '', ms = 5000) => { try { SIM.toast(t, cls, ms); } catch (e) {} };
  const f6 = p => p[0].toFixed(6) + ',' + p[1].toFixed(6);
  const load = () => loadP || (loadP = fetch('villages.json', { cache: 'no-cache' }).then(r => r.json()).then(j => (V.data = j)).catch(e => { console.warn('village drill: villages.json missing', e); loadP = null; return null; }));
  // ---- combinations: every entry gate → every other exit gate (one-way gates only in their direction)
  function combosOf(v) { const out = []; for (const a of v.gates) { if (a.oneway === 'out') continue; for (const b of v.gates) { if (b === a || b.oneway === 'in') continue; out.push({ a: a.i, b: b.i }); } } return out; }
  const from = g => `from ${g.towards || 'the ' + g.compass} (${g.compass}${g.road ? ', ' + g.road : ''})`, to = g => `towards ${g.towards || 'the ' + g.compass} (${g.compass}${g.road ? ', ' + g.road : ''})`;
  V.combosOf = combosOf; V.label = (v, c) => `${from(v.gates[c.a])} → ${to(v.gates[c.b])}`;
  // ---- cache
  function cacheGet(id) { try { const c = JSON.parse(localStorage.getItem(KEY) || '{}'); return c.gen === V.data.generated && c.r && c.r[id] ? c.r[id] : null; } catch { return null; } }
  function cachePut(id, r) { try { let c = JSON.parse(localStorage.getItem(KEY) || '{}'); if (c.gen !== V.data.generated) c = { gen: V.data.generated, r: {}, o: [] };
      const o = {}; for (const k in r) if (k[0] !== '_' && k !== 'turns') o[k] = r[k]; c.r[id] = o; c.o = (c.o || []).filter(x => x !== id); c.o.push(id); while (c.o.length > MAXC) delete c.r[c.o.shift()];
      localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) { try { localStorage.removeItem(KEY); } catch {} } }
  // ---- build one combination as a ROUTES-compatible object
  async function osrm(pts, bearings) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), 12000);
    try { const b = bearings ? '&bearings=' + bearings.map(x => x == null ? '' : Math.round((x + 360) % 360) + ',45').join(';') : '';
      const j = await (await fetch(`${OSRM}/route/v1/driving/${pts.map(f6).join(';')}?overview=full&geometries=geojson&steps=true&continue_straight=true${b}`, { signal: ac.signal })).json();
      return j.code === 'Ok' && j.routes && j.routes[0] ? j.routes[0] : null; } catch (e) { return null; } finally { clearTimeout(t); } }
  const uturns = rt => rt.legs.reduce((n, l) => n + l.steps.filter(s => s.maneuver.modifier === 'uturn').length, 0);
  const minDist = (L, p) => { let m = 1e9; for (const q of L) { const d = hav(q, p); if (d < m) m = d; } return m; };
  function cut(pts, m) { const out = [pts[0]]; let len = 0; for (let i = 1; i < pts.length; i++) { const s = hav(pts[i - 1], pts[i]); if (len + s >= m) { const t = (m - len) / s; out.push([pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]); return out; } len += s; out.push(pts[i]); } return out; }
  async function build(v, c) {
    const id = `vil-${v.slug}-${c.a}-${c.b}`, hit = cacheGet(id); if (hit) return hit;
    const A = v.gates[c.a], B = v.gates[c.b], inn = cut(A.out, 400), start = inn[inn.length - 1], end = cut(B.out, 300).pop();
    const hIn = (A.hOut + 180) % 360, pts = [start, A.p, B.p, end], brg = [hIn, null, null, null];
    let rt = await osrm(pts, brg) || await osrm(pts, null); if (!rt) throw new Error('the router did not answer');
    if (uturns(rt)) { const r1 = await osrm([start, end], [hIn, null]); if (r1 && !uturns(r1)) rt = r1; }   // a gate point on the wrong carriageway: let the router find its own way from the start to the end
    // through the centre when the direct way misses it and the detour is small
    if (minDist(rt.geometry.coordinates, v.via) > 120) { const p2 = [start, A.p, v.via, B.p, end], r2 = await osrm(p2, [hIn, null, null, null, null]);
      if (r2 && !uturns(r2) && r2.distance <= rt.distance * 1.8 + 300) rt = r2; }
    const r = await window.SCN.build(rt.geometry.coordinates, `🏘 ${v.name}: ${from(A)} → ${to(B)}`);
    r.id = id; r.vil = v.slug; r.combo = [c.a, c.b];
    const arr = r.steps[r.steps.length - 1]; if (arr && arr.type === 'arrive') arr.endTxt = `You have left ${v.name}: stop on the right`;
    if (r.routed) cachePut(id, r); return r; }
  V._build = build;
  // ---- drive it: ONE route slot is reused for every combination (the pills do not grow)
  async function drive(r) { const R = SIM.ROUTES, D = window.SCNDRAW || {}; let k = R.findIndex(x => x.vil); if (k < 0) { R.push(r); k = R.length - 1; } else R[k] = r;
    if (D.pills) D.pills(); if (D.voiceLines) D.voiceLines(r); if (D.resign) await D.resign();
    await SIM._selectRoute(k, 0); SIM.state.v = 0; SIM.state.auto = false; V.route = r; }
  async function go(pos) { if (!V.village || !V.order.length || V.building) return; clearTimeout(nextT);
    V.pos = (pos + V.order.length) % V.order.length; const v = V.village, c = V.combos[V.order[V.pos]]; V.building = true; V.state = 'build';
    toast(`🏘 ${v.name} ${V.pos + 1}/${V.order.length}: building the road…`, '', 0);
    try { const r = await build(v, c); await drive(r); V.state = 'drive';
      setTimeout(() => toast(`🏘 ${v.name} ${V.pos + 1}/${V.order.length} — enter ${from(v.gates[c.a])}, leave ${to(v.gates[c.b])}  ·  ] next · [ repeat`, '', 7000), 500);
    } catch (e) { console.warn('village drill', e); V.state = 'error'; toast(`Village drill: this combination could not be built (${e.message || e}). ] = next`, 's3', 6000); }
    V.building = false; }
  function tick() { if (V.state !== 'drive' || !V.route || !SIM.route || SIM.route.id !== V.route.id || SIM.state.loading) return;
    const len = V.route.km * 1000; if (SIM.d < len - 15) return; V.state = 'done';
    const last = V.pos >= V.order.length - 1;
    toast(last ? `✓ ${V.village.name}: all ${V.order.length} entries / exits driven. [ = repeat the last one · Shift+V = another village` : `✓ Done. Next: ${V.label(V.village, V.combos[V.order[V.pos + 1]])}`, 'ok', 6000);
    if (!last) nextT = setTimeout(() => go(V.pos + 1), 4500); }
  async function start(slug, { combo = null, random = false, only = false } = {}) { const j = await load(); if (!j) { toast('Village drill: villages.json is missing', 's3'); return; }
    const v = j.villages.find(x => x.slug === slug); if (!v) { toast('Village drill: unknown village ' + slug, 's3'); return; }
    V.village = v; V.combos = combosOf(v); if (!V.combos.length) { toast(`${v.name}: no entry / exit combination`, 's3'); return; }
    V.order = V.combos.map((_, i) => i); if (random) for (let i = V.order.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [V.order[i], V.order[k]] = [V.order[k], V.order[i]]; }
    let pos = 0; if (combo != null && isFinite(combo)) { const ci = Math.max(0, Math.min(V.combos.length - 1, +combo)); if (only) V.order = [ci]; else pos = V.order.indexOf(ci); }
    V.active = true; closePanel(); await go(pos); }
  V.start = start; V.next = () => go(V.pos + 1); V.repeat = () => go(V.pos);
  // ---- the picker (hidden until asked for: the HUD stays calm)
  function closePanel() { if (panel) panel.style.display = 'none'; }
  async function openPanel(slug) { const j = await load(); if (!j) return;
    if (!panel) { panel = document.createElement('div'); panel.id = 'vilPanel'; panel.className = 'hud';
      const css = document.createElement('style'); css.textContent = `#vilPanel { position: absolute; left: 12px; top: 56px; z-index: 40; width: min(430px, 92vw); max-height: 76vh; overflow: auto; padding: 10px 12px; font-size: 13px; }
        #vilPanel h4 { margin: 0 0 6px; font-size: 14px; } #vilPanel .x { float: right; cursor: pointer; color: #9aa3b2; padding: 0 4px; } #vilPanel small { color: #9aa3b2; font-weight: 500; }
        #vilPanel button { display: block; width: 100%; text-align: left; margin: 3px 0; padding: 5px 8px; font: 600 12px/1.35 system-ui, sans-serif; color: #e8eaed; background: #1f232c; border: 1px solid #2a2f3a; border-radius: 7px; cursor: pointer; }
        #vilPanel button:hover { border-color: #4f8cff; } #vilPanel .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 0 6px; } #vilPanel button.go { background: #4f8cff; border-color: #4f8cff; color: #fff; }
        #pills button.vil { padding: 0 6px; }`; document.head.appendChild(css); document.body.appendChild(panel);
      ['keydown', 'keyup', 'pointerdown', 'mousedown', 'click', 'wheel'].forEach(ev => panel.addEventListener(ev, e => e.stopPropagation())); }
    const esc = t => String(t).replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]);
    const v = slug && j.villages.find(x => x.slug === slug);
    if (!v) { panel.innerHTML = `<span class="x">✕</span><h4>🏘 Village drill <small>— enter and leave in every direction</small></h4><div class="grid">${j.villages.map(x => `<button data-v="${x.slug}">${esc(x.name)} <small>${x.gates.length} gates · ${combosOf(x).length} ways through</small></button>`).join('')}</div><small>Each way through is a short drive with the examiner's directions. <b>]</b> next · <b>[</b> repeat · <a href="../villages.html" target="_blank" style="color:#9fd0ff">map of all gates</a></small>`;
    } else { const cs = combosOf(v);
      panel.innerHTML = `<span class="x">✕</span><h4>🏘 ${esc(v.name)} <small>— ${v.gates.length} gates, ${cs.length} ways through</small></h4><button class="go" data-all="0">▶ All ${cs.length} entries / exits, in order</button><button class="go" data-all="1">▶ All, random order</button>${cs.map((c, i) => `<button data-c="${i}">${i + 1}. ${esc(V.label(v, c))}</button>`).join('')}<button data-back="1">← all villages</button>`; }
    panel.style.display = 'block'; panel.scrollTop = 0;
    panel.querySelector('.x').onclick = closePanel;
    panel.querySelectorAll('button').forEach(b => b.onclick = () => { b.blur(); if (b.dataset.v) openPanel(b.dataset.v); else if (b.dataset.back) openPanel(); else if (b.dataset.all != null) start(v.slug, { random: b.dataset.all === '1' }); else start(v.slug, { combo: +b.dataset.c }); }); }
  V.open = openPanel; V.close = closePanel;
  function pillBtn() { const box = document.querySelector('#pills'); if (!box || box.querySelector('.vil')) return; const b = document.createElement('button'); b.className = 'vil'; b.textContent = '🏘'; b.title = 'Village drill: enter and leave a village in every direction (Shift+V)';
    b.onclick = () => { b.blur(); if (panel && panel.style.display === 'block') closePanel(); else openPanel(V.village && V.village.slug); }; box.appendChild(b); }
  // capture phase: Shift+V must not also toggle the steering mode (V)
  addEventListener('keydown', e => { if (!SIM || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test((e.target || {}).tagName || '')) return;
    if (e.shiftKey && (e.key || '').toLowerCase() === 'v') { e.preventDefault(); e.stopImmediatePropagation(); if (e.repeat) return; if (panel && panel.style.display === 'block') closePanel(); else openPanel(V.village && V.village.slug); return; }
    if (e.key === 'Escape' && panel && panel.style.display === 'block') { closePanel(); return; }
    if (!V.active) return;
    if (e.key === ']') { e.preventDefault(); go(V.pos + 1); } else if (e.key === '[') { e.preventDefault(); go(V.pos); } }, true);
  // start once the app has handed over (loader gone)
  const iv = setInterval(() => { const S = window.SIM; if (!S || !S.route || !S.state || S.state.loading || !S._selectRoute) return; const l = document.querySelector('#load'); if (l && l.style.display !== 'none') return;
    clearInterval(iv); SIM = S; SIM.onTick(tick); pillBtn(); const box = document.querySelector('#pills'); if (box) new MutationObserver(pillBtn).observe(box, { childList: true });
    const slug = Q.get('village'); if (slug) start(slug, { combo: Q.has('combo') ? +Q.get('combo') : null, random: Q.get('order') === 'random', only: Q.has('only') }); }, 300);
})();
