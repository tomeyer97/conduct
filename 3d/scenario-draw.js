// draw: Scenario mode — draw your own route on the map, it snaps to the roads while you draw, then drive it with the examiner's directions.
// Shared by the 3D app (index.html: loaded BEFORE core.js so saved scenarios are ordinary ROUTES entries at boot) and the pop-out map (map-window.html).
//   SCN.list() / save(route) / remove(id)        saved scenarios (localStorage '3d:scenarios')
//   SCN.snap(raw)                                raw [lon, lat] stroke -> road-matched line (OSRM match; route through sparse waypoints as fallback)
//   SCN.build(line, name?)                       matched line -> a route object shaped like a routes.js entry (line, steps, speed, labels)
//   SCN.Draw(leafletMap, { onDrive, onExit })    the drawing tool on any Leaflet map
//   SCNDRAW.init(SIM)                            3D app glue: minimap pop-out / dock, in-page big map, scenario pills, key X
// Network: only router.project-osrm.org (coordinates of the drawn line, nothing else) and this server's own data files.
(() => {
  const OSRM = 'https://router.project-osrm.org';
  const KEY = '3d:scenarios', MAXN = 12;
  const rad = d => d * Math.PI / 180;
  function hav(a, b) { const R0 = 6371000, dLat = rad(b[1] - a[1]), dLon = rad(b[0] - a[0]);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2; return 2 * R0 * Math.asin(Math.sqrt(h)); }
  function bearing(a, b) { const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
    const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360; }
  const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
  const cumOf = L => { const c = [0]; for (let i = 1; i < L.length; i++) c.push(c[i - 1] + hav(L[i - 1], L[i])); return c; };
  function ptAtLL(L, c, d) { d = Math.max(0, Math.min(d, c[c.length - 1])); let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
    const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; }
  const f6 = p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
  async function getJSON(url, ms = 9000) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms);
    try { const r = await fetch(url, { signal: ac.signal }); return await r.json(); } finally { clearTimeout(t); } }

  // ---------------- saved scenarios ----------------
  function list() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter(r => r && r.id && Array.isArray(r.line) && r.line.length > 1 && Array.isArray(r.steps)) : []; } catch { return []; } }
  function put(a) { try { localStorage.setItem(KEY, JSON.stringify(a)); return true; } catch (e) { console.warn('scenario: could not save', e); return false; } }
  function clean(r) { const o = {}; for (const k in r) if (k[0] !== '_' && k !== 'turns') o[k] = r[k]; return o; }   // never store core.js's caches
  function save(r) { const a = list().filter(x => x.id !== r.id); a.push(clean(r)); while (a.length > MAXN) a.shift(); return put(a); }
  function remove(id) { return put(list().filter(x => x.id !== id)); }

  // ---------------- snapping the stroke to the roads ----------------
  function thin(pts, minM, keep) { const out = []; let last = null; pts.forEach((p, i) => { if (!last || i === pts.length - 1 || (keep && keep.has(i)) || hav(last, p) >= minM) { out.push(p); last = p; } }); return out; }
  // out-and-back spurs (a waypoint that snapped into a driveway / side street): cut them out of the line. Geometric, by arc length: at every
  // reversal (bearing over ~8 m in vs out differs by >= 140 deg) walk out and back together in 2 m steps while both sides stay within 7 m of each other;
  // the whole spur goes, the line keeps the junction point. This also removes router OVERSHOOTS (past the junction, U-turn in a driveway, all the way
  // back: seen up to ~480 m in La Sarraz). Only a there-and-back longer than 800 m is kept as something the learner drew on purpose.
  // cuts (optional array) receives the junction point of every spur that was cut.
  function despur(L, cuts) { const c0 = cumOf(L); let O = c0.slice(); L = L.slice();   // O[k] = arc length of L[k] on the ORIGINAL line
    for (let guard = 0; guard < 60; guard++) { const c = cumOf(L), len = c[c.length - 1], pt = d => ptAtLL(L, c, d); let cut = false;
      const orig = d => { let k = 0; while (k < c.length - 2 && c[k + 1] < d) k++; const t = (d - c[k]) / ((c[k + 1] - c[k]) || 1); return O[k] + (O[k + 1] - O[k]) * Math.max(0, Math.min(1, t)); };
      for (let i = 1; i < L.length - 1 && !cut; i++) { const di = c[i]; if (di < 1 || len - di < 1) continue;
        if (angDiff(bearing(pt(di - 8), L[i]), bearing(L[i], pt(di + 8))) < 140) continue;
        let sp = 0; while (sp < 802 && di - sp - 2 >= 0 && di + sp + 2 <= len && hav(pt(di - sp - 2), pt(di + sp + 2)) < 7) sp += 2;
        if (sp >= 802) continue;
        const a = di - Math.max(sp, 0.5), b = di + Math.max(sp, 0.5), pa = pt(a), pb = pt(b), j = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2], oa = orig(a), ob = orig(b);
        const keepB = [], keepA = [], oB = [], oA = []; for (let k = 0; k < L.length; k++) { if (c[k] < a) { keepB.push(L[k]); oB.push(O[k]); } else if (c[k] > b) { keepA.push(L[k]); oA.push(O[k]); } }
        const NL = [...keepB, j, ...keepA], NO = [...oB, oa, ...oA]; L = []; O = [];
        for (let k = 0; k < NL.length; k++) if (!k || hav(L[L.length - 1], NL[k]) > 0.3) { L.push(NL[k]); O.push(NO[k]); }
        if (cuts && sp >= 6) cuts.push({ p: j, a: oa, b: ob }); cut = true; }
      if (!cut) break; }
    return L; }
  // original-line arc length of every step (s.d when the route was annotated, else the nearest point, searched forwards like annotate does)
  function stepPos(L0, steps) { const c = cumOf(L0); let from = 0;
    return steps.map(s => { if (typeof s.d === 'number') return s.d; let best = from, bd = Infinity, inRun = false;
      for (let i = from; i < L0.length; i++) { const dd = hav(L0[i], s.loc); if (dd < bd) { bd = dd; best = i; } if (dd < 25) inRun = true; else if (inRun) break; }
      from = best; return c[best]; }); }
  // the line lost its spurs / overshoots: drop the turn instructions that were inside a removed stretch (or right at its two ends: the turn into the
  // driveway and the turn out of it) and, where the cleaned line really turns at that junction, put one plain turn there, named after the road the
  // removed stretch rejoined (its last instruction)
  function despurSteps(L0, L, steps, cuts) { if (!cuts.length) return steps;
    const iv = cuts.map(x => ({ ...x })).sort((x, y) => x.a - y.a), M = [];
    for (const x of iv) { const l = M[M.length - 1]; if (l && x.a <= l.b + 1) { if (x.b - x.a > l.b - l.a) l.p = x.p; l.b = Math.max(l.b, x.b); } else M.push(x); }
    const pos = stepPos(L0, steps), out = [], c = cumOf(L);
    for (const m of M) m.last = null;
    steps.forEach((s, k) => { const m = s.type === 'depart' || s.type === 'arrive' ? null : M.find(x => pos[k] >= x.a - 10 && pos[k] <= x.b + 10);
      if (!m) { out.push(s); return; } if (pos[k] >= m.b - 25) m.last = s; else if (!m.last) m.last = { name: '', ref: '' }; });   /* name only from the instruction AT the rejoin */
    for (const m of M) { if (!m.last) continue; let bi = 0, bd = Infinity; for (let k = 0; k < L.length; k++) { const dd = hav(L[k], m.p); if (dd < bd) { bd = dd; bi = k; } }
      const d = c[bi], b1 = bearing(ptAtLL(L, c, d - 15), L[bi]), b2 = bearing(L[bi], ptAtLL(L, c, d + 15)), turn = ((b2 - b1 + 540) % 360) - 180, at = Math.abs(turn);
      if (at < 25) continue;
      const st = { type: 'turn', mod: (at < 60 ? 'slight ' : at > 150 ? 'sharp ' : '') + (turn > 0 ? 'right' : 'left'), name: m.last.name || '', ref: m.last.ref || '', dest: '', exit: null, loc: m.p, scn: true };
      let ins = out.length; for (let k = 0; k < out.length; k++) { const kk = steps.indexOf(out[k]); if (out[k].type === 'arrive' || (out[k].type !== 'depart' && pos[kk] > m.b)) { ins = k; break; } }
      out.splice(ins, 0, st); }
    return out; }
  const cumLen = (L, a, b) => { let s = 0; for (let i = a + 1; i <= b; i++) s += hav(L[i - 1], L[i]); return s; };
  // raw: [[lon, lat], …] in drawing order; clicks: Set of indices that are single clicked points (always kept as waypoints).
  // The public OSRM server accepts only ~10 points per `match` call, so the stroke is matched in CHUNKS of 10 points (about 250 m each, neighbours share
  // their end point). Finished chunks are cached, so while the learner draws only the newest chunk is asked again: one small request per update.
  // A chunk that cannot be matched (sparse clicked points, a stroke far from any road) is routed through its points instead.
  const CH = 10, chunkCache = new Map(); let lastCall = 0;
  async function paced(url) { const w = 260 - (Date.now() - lastCall); if (w > 0) await new Promise(r => setTimeout(r, w)); lastCall = Date.now(); try { return await getJSON(url); } finally { lastCall = Date.now(); } }
  async function snapChunk(pts) {
    const key = pts.map(f6).join(';'); if (chunkCache.has(key)) return chunkCache.get(key);
    let gap = 0; for (let i = 1; i < pts.length; i++) gap = Math.max(gap, hav(pts[i - 1], pts[i]));
    let line = null, how = '';
    if (gap <= 75) { try { const j = await paced(`${OSRM}/match/v1/driving/${key}?geometries=geojson&overview=full&tidy=true&gaps=ignore&radiuses=${pts.map(() => 25).join(';')}`);
        if (j.code === 'Ok' && j.matchings && j.matchings.length === 1 && j.matchings[0].geometry.coordinates.length > 1) { line = j.matchings[0].geometry.coordinates; how = 'match'; } } catch (e) { /* the router next */ } }
    if (!line) { const wp = gap <= 75 && pts.length > 3 ? [pts[0], pts[pts.length >> 1], pts[pts.length - 1]] : pts;   // a dense stroke: few waypoints (each one can snap into a side street)
      for (const radius of [40, null]) { try { const j = await paced(`${OSRM}/route/v1/driving/${wp.map(f6).join(';')}?geometries=geojson&overview=full&continue_straight=false${radius ? '&radiuses=' + wp.map(() => radius).join(';') : ''}`);
          if (j.code === 'Ok' && j.routes && j.routes[0] && j.routes[0].geometry.coordinates.length > 1) { line = despur(j.routes[0].geometry.coordinates); how = 'route'; break; } } catch (e) { /* next */ } } }
    if (line) { if (chunkCache.size > 400) chunkCache.clear(); chunkCache.set(key, { line, how }); }
    return line ? { line, how } : null; }
  async function snap(raw, clicks, alive) {
    if (raw.length < 2) return null; const c = cumOf(raw); if (c[c.length - 1] < 15) return null;
    const pts = thin(raw, 28, clicks), out = []; let nMatch = 0, nRoute = 0;
    for (let i = 0; i < pts.length - 1; i += CH - 1) { if (alive && !alive()) return null;
      const res = await snapChunk(pts.slice(i, i + CH)); if (!res) continue; if (res.how === 'match') nMatch++; else nRoute++;
      for (const p of res.line) { const l = out[out.length - 1]; if (!l || hav(l, p) > 0.3) out.push(p); } }
    return out.length > 1 ? { line: despur(out), how: nRoute ? (nMatch ? 'match+route' : 'route') : 'match', chunks: nMatch + nRoute } : null;
  }

  // ---------------- matched line -> route object (same shape and conventions as build-routes.mjs + annotate.mjs) ----------------
  const dataCache = {};
  const dataFile = f => dataCache[f] || (dataCache[f] = fetch('../data/' + f).then(r => r.ok ? r.json() : { elements: [] }).catch(() => ({ elements: [] })));
  // waypoints ON the matched line, on straight bits (never at a corner: a turn at a via point would lose its instruction), with the travel bearing
  function viaPoints(L, c, every) { const len = c[c.length - 1], out = [];
    const head = d => bearing(ptAtLL(L, c, Math.max(0, d - 6)), ptAtLL(L, c, Math.min(len, d + 6)));
    const bend = d => angDiff(bearing(ptAtLL(L, c, Math.max(0, d - 18)), ptAtLL(L, c, d)), bearing(ptAtLL(L, c, d), ptAtLL(L, c, Math.min(len, d + 18))));
    out.push({ p: L[0], h: bearing(L[0], ptAtLL(L, c, Math.min(len, 8))) });
    for (let d = every; d < len - every * 0.6; d += every) { let best = null, bb = 14;
      for (let o = -every * 0.35; o <= every * 0.35; o += 6) { const x = d + o; if (x < 25 || x > len - 25) continue; const b = bend(x) + Math.abs(o) * 0.02; if (b < bb) { bb = b; best = x; } }
      if (best != null) out.push({ p: ptAtLL(L, c, best), h: head(best) }); }
    out.push({ p: L[L.length - 1], h: bearing(ptAtLL(L, c, Math.max(0, len - 8)), L[L.length - 1]) });
    return out; }
  async function routeVia(L, c, every, strict) { const v = viaPoints(L, c, every);
    const q = strict ? `&bearings=${v.map(x => Math.round(x.h) + ',40').join(';')}&radiuses=${v.map(() => 20).join(';')}` : '';
    const j = await getJSON(`${OSRM}/route/v1/driving/${v.map(x => f6(x.p)).join(';')}?steps=true&overview=full&geometries=geojson&continue_straight=true${q}`, 12000);
    return j.code === 'Ok' && j.routes && j.routes[0] ? j.routes[0] : null; }
  function stepsOf(route) {   // = build-routes.mjs
    const steps = []; let first = '', last = '';
    for (const leg of route.legs) for (const s of leg.steps) { const t = s.maneuver.type;
      if (s.name) { if (!first) first = s.name; last = s.name; }
      if (t === 'depart' && steps.length) continue;
      if (t === 'arrive' && leg !== route.legs[route.legs.length - 1]) continue;
      if (t === 'new name' || t === 'exit roundabout' || t === 'exit rotary') continue;
      steps.push({ type: t, mod: s.maneuver.modifier || '', name: s.name || '', ref: s.ref || '', dest: s.destinations || '', exit: s.maneuver.exit || null, loc: s.maneuver.location });
    }
    return { steps, first, last }; }
  function speedVal(v) { if (!v) return null; if (/^\d+$/.test(v)) return +v; return { 'CH:urban': 50, 'CH:rural': 80, 'CH:motorway': 120, 'CH:trunk': 100, walk: 10 }[v] ?? null; }
  function nodeKind(t) {   // = annotate.mjs
    if (t.railway === 'level_crossing') return ['level_crossing', 'Railway level crossing: slow down, look both ways, never stop on the tracks', 3];
    switch (t.highway) {
      case 'stop': return ['stop', 'STOP sign: full stop at the line, look left–right–left', 3];
      case 'give_way': return ['give_way', 'Give way (yield) sign: slow down, let traffic pass', 2];
      case 'traffic_signals': return ['signals', 'Traffic lights', 2];
      case 'mini_roundabout': return ['roundabout', 'Mini roundabout: give way to traffic on it', 2];
      case 'bus_stop': return ['bus', `Bus stop${t.name ? ' ' + t.name : ''}: a bus pulling out has priority in town`, 1];
    }
    if (t.traffic_calming) return ['calming', ({ bump: 'Speed bump', hump: 'Speed hump', table: 'Raised table', island: 'Traffic island: keep right', chicane: 'Chicane: give way to oncoming traffic as signed', choker: 'Road narrows', mini_bumps: 'Speed bumps' })[t.traffic_calming] || 'Traffic calming', 1];
    if (t.amenity === 'school' || t.amenity === 'kindergarten') return ['school', `${t.amenity === 'school' ? 'School' : 'Kindergarten'}${t.name ? ' (' + t.name + ')' : ''} nearby: watch for children`, 2];
    return null; }
  async function annotate(r) {   // speed list + OSM labels + stop lines, the way annotate.mjs does it for the exam routes
    const LAT0 = 46.6, KX = 111412.84 * Math.cos(rad(LAT0)) - 93.5 * Math.cos(3 * rad(LAT0)), KY = 111132.95 - 559.82 * Math.cos(2 * rad(LAT0));
    const xy = ([lon, lat]) => [lon * KX, lat * KY];
    const segDist = (p, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1; let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2; t = Math.max(0, Math.min(1, t)); return [Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy), t]; };
    const brg = (a, b) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360;
    const X = r.line.map(xy), cum = cumOf(r.line), len = cum[cum.length - 1];
    let x0 = 1e12, x1 = -1e12, y0 = 1e12, y1 = -1e12; for (const p of X) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    const inBox = (p, m) => p[0] > x0 - m && p[0] < x1 + m && p[1] > y0 - m && p[1] < y1 + m;
    // maneuvers along the line (monotonic, so places passed twice work)
    let from = 0;
    for (const st of r.steps) { const P = xy(st.loc); let best = from, bd = Infinity, inRun = false;
      for (let i = from; i < X.length; i++) { const dd = Math.hypot(X[i][0] - P[0], X[i][1] - P[1]); if (dd < bd) { bd = dd; best = i; } if (dd < 25) inRun = true; else if (inRun) break; }
      st.d = Math.round(cum[best]); from = best; }
    if (r.steps.length) r.steps[r.steps.length - 1].d = Math.round(len);
    // speed limit per segment: the OSM way within 12 m on the same axis
    const ways = (await dataFile('osm-maxspeed.json')).elements || [], wsegs = [];
    for (const w of ways) { const tg = w.tags || {}; const v = speedVal(tg.maxspeed) ?? ({ living_street: 20, residential: 50, motorway: 120 })[tg.highway] ?? null; if (!v || !w.geometry) continue;
      const g = w.geometry.map(p => xy([p.lon, p.lat])); if (!g.some(p => inBox(p, 60))) continue;
      for (let i = 1; i < g.length; i++) wsegs.push({ a: g[i - 1], b: g[i], v, h: brg(g[i - 1], g[i]), minx: Math.min(g[i - 1][0], g[i][0]) - 20, maxx: Math.max(g[i - 1][0], g[i][0]) + 20, miny: Math.min(g[i - 1][1], g[i][1]) - 20, maxy: Math.max(g[i - 1][1], g[i][1]) + 20 }); }
    const segV = [];
    for (let i = 1; i < X.length; i++) { const a = X[i - 1], b = X[i], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], h = brg(a, b); let best = null, bd = 12;
      for (const s of wsegs) { if (m[0] < s.minx || m[0] > s.maxx || m[1] < s.miny || m[1] > s.maxy) continue; const ad = angDiff(h, s.h); if (ad > 35 && ad < 145) continue; const [dd] = segDist(m, s.a, s.b); if (dd < bd) { bd = dd; best = s; } }
      segV.push({ d0: cum[i - 1], d1: cum[i], v: best ? best.v : null }); }
    let prev = (segV.find(s => s.v != null) || { v: 50 }).v; for (const s of segV) { if (s.v == null) s.v = prev; else prev = s.v; }   // no data at all: 50 (in a village)
    let runs = []; for (const s of segV) { const l = runs[runs.length - 1]; if (l && l.v === s.v) l.d1 = s.d1; else runs.push({ ...s }); }
    for (let pass = 0; pass < 3; pass++) { runs = runs.filter((x, k) => !(x.d1 - x.d0 < 80 && k > 0)); const mg = []; for (const x of runs) { const l = mg[mg.length - 1]; if (l && l.v === x.v) l.d1 = x.d1; else mg.push({ ...x }); } runs = mg; }
    r.speed = runs.map((x, k) => ({ d: k ? Math.round(x.d0) : 0, v: x.v })); if (!r.speed.length) r.speed = [{ d: 0, v: 50 }];
    // point labels from OSM nodes
    const nodes = (await dataFile('osm-nodes.json')).elements || [], labels = [];
    const passes = (P, maxDist) => { const hits = []; for (let i = 1; i < X.length; i++) { const [dd, t] = segDist(P, X[i - 1], X[i]); if (dd <= maxDist) hits.push({ d: cum[i - 1] + t * (cum[i] - cum[i - 1]), dist: dd }); }
      const out = []; for (const h of hits.sort((a, b) => a.d - b.d)) { const l = out[out.length - 1]; if (l && h.d - l.d < 80) { if (h.dist < l.dist) Object.assign(l, h); } else out.push({ ...h }); } return out; };
    for (const n of nodes) { const k = nodeKind(n.tags || {}); if (!k) continue;
      const ll = n.type === 'node' ? [n.lon, n.lat] : n.center ? [n.center.lon, n.center.lat] : null; if (!ll) continue; const P = xy(ll); if (!inBox(P, 130)) continue;
      for (const p of passes(P, k[0] === 'school' ? 120 : k[0] === 'bus' ? 18 : 9)) {
        const sign = k[0] === 'stop' || k[0] === 'give_way';
        if (sign && !r.steps.some(s => s.type !== 'depart' && s.d >= p.d + 2 && s.d - p.d < 45)) continue;   // only when our line reaches the junction the sign guards
        if (sign && r.steps.some(s => s.type !== 'depart' && s.d <= p.d && p.d - s.d < 25)) continue;        // we just turned INTO that road: the sign faces the other way
        labels.push({ d: Math.round(p.d), kind: k[0], text: k[1], sev: k[2], src: 'osm' }); } }
    labels.sort((a, b) => a.d - b.d); const out = [];
    for (const l of labels) { if (out.find(o => o.kind === l.kind && Math.abs(o.d - l.d) < (l.kind === 'bus' ? 100 : 40))) continue; if (l.d >= 0 && l.d <= len + 5) out.push(l); }
    r.labels = out;
    // a STOP just before a turn IS that turn's stop line
    for (const st of r.steps) { if (st.type === 'depart' || st.type === 'arrive') continue; const stop = out.find(l => l.kind === 'stop' && st.d - l.d >= -40 && st.d - l.d <= 60); if (stop) { st.d = stop.d + 2; st.stop = true; } }
    return r; }
  async function build(line, name) {
    const c = cumOf(line), len = c[c.length - 1]; let got = null;
    for (const [every, strict] of [[len > 9000 ? len / 70 : 120, true], [60, true], [120, false]]) {
      let rt = null; try { rt = await routeVia(line, c, every, strict); } catch (e) { rt = null; }
      if (rt && (!got || Math.abs(rt.distance - len) < Math.abs(got.distance - len))) got = rt;
      if (got && Math.abs(got.distance - len) < Math.max(60, len * 0.12)) break; }
    let L, steps, first = '', last = '', dur;
    if (got) { L = got.geometry.coordinates; ({ steps, first, last } = stepsOf(got)); dur = got.duration; }
    else { L = line; dur = len / 8;   // the router is not reachable: the line as drawn, no turn instructions
      steps = [{ type: 'depart', mod: '', name: '', ref: '', dest: '', exit: null, loc: L[0] }, { type: 'arrive', mod: '', name: '', ref: '', dest: '', exit: null, loc: L[L.length - 1] }]; }
    L = L.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]).filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]);
    if (got) { const cuts = [], L0 = L; L = despur(L, cuts); steps = despurSteps(L0, L, steps, cuts); if (cuts.length) console.info('scenario: cut', cuts.length, 'driveway spur(s) from the routed line'); }
    const auto = first && last && first !== last ? `${first} → ${last}` : first ? `${first} (loop)` : 'my route';
    const r = { id: 'scn-' + Date.now().toString(36), name: (name && name.trim()) || 'Scenario: ' + auto, km: +(cumOf(L).pop() / 1000).toFixed(2), min: Math.max(1, Math.round(dur / 60)), line: L, steps, scn: true, made: new Date().toISOString(), routed: !!got };
    for (const s of steps) s.scn = true;
    const arr = steps[steps.length - 1]; if (arr && arr.type === 'arrive') { arr.endTxt = 'End of the scenario: stop on the right'; arr.say = 'Arrêtez-vous sur la droite, s\'il vous plaît.'; }
    try { await annotate(r); } catch (e) { console.warn('scenario: annotation failed', e); let from = 0; const cc = cumOf(L); for (const s of steps) { let b = from, bd = Infinity; for (let i = from; i < L.length; i++) { const dd = hav(L[i], s.loc); if (dd < bd) { bd = dd; b = i; } } s.d = Math.round(cc[b]); from = b; } r.speed = [{ d: 0, v: 50 }]; r.labels = []; }
    return r; }

  // ---------------- the drawing tool (any Leaflet map) ----------------
  const CSS = `
  .scnBar { position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); z-index: 1200; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: center; max-width: 94%;
    background: rgba(15,17,21,.9); border: 1px solid #2a2f3a; border-radius: 10px; padding: 6px 10px; color: #e8eaed; font: 600 12px/1.5 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.35); cursor: default; }
  .scnBar kbd { background: #1f232c; border: 1px solid #2a2f3a; border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; font: 600 11px ui-monospace, monospace; }
  .scnBar button { font: inherit; color: #e8eaed; background: #1f232c; border: 1px solid #2a2f3a; border-radius: 7px; padding: 2px 9px; cursor: pointer; }
  .scnBar button.go { background: #4f8cff; border-color: #4f8cff; color: #fff; } .scnBar button:disabled { opacity: .45; cursor: default; }
  .scnBar .st { color: #9fd0ff; min-width: 96px; } .scnBar .hint { color: #9aa3b2; font-weight: 500; }
  .scnBar input { font: inherit; width: 150px; color: #e8eaed; background: #14171d; border: 1px solid #2a2f3a; border-radius: 7px; padding: 2px 7px; }
  .scnSaved { display: flex; gap: 4px; align-items: center; flex-basis: 100%; justify-content: center; flex-wrap: wrap; color: #9aa3b2; font-weight: 500; }
  .scnSaved span.it { background: #1f232c; border: 1px solid #2a2f3a; border-radius: 7px; padding: 0 2px 0 8px; display: inline-flex; gap: 2px; align-items: center; max-width: 260px; }
  .scnSaved span.it b { font-weight: 600; color: #e8eaed; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; } .scnSaved button { border: 0; background: none; padding: 0 5px; }
  .scnDrawing, .scnDrawing .leaflet-interactive, .scnDrawing .leaflet-grab { cursor: crosshair !important; }
  .scnEnd div { width: 12px; height: 12px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 3px #000; }`;
  // one capture-phase key listener, registered before every other module's: the tool that is drawing gets the keys first
  let active = null;
  addEventListener('keydown', e => { if (active && active.on) active._key(e); }, true); addEventListener('keyup', e => { if (active && active.on) active._keyUp(e); }, true);
  function Draw(map, opts = {}) {
    const L = window.L, el = map.getContainer();
    if (!document.getElementById('scnCss')) { const s = document.createElement('style'); s.id = 'scnCss'; s.textContent = CSS; document.head.appendChild(s); }
    let on = false, raw = [], strokes = [] /* {from, click} */, cur = null, matched = null, how = '', dirty = false, busy = false, lastReq = 0, timer = 0, seq = 0, building = false, wasDrag = null;
    const layer = L.layerGroup(), rawLine = L.polyline([], { color: '#ff8a3d', weight: 2, opacity: .9, dashArray: '4 5', interactive: false }),
      road = L.polyline([], { color: '#1f5fe0', weight: 8, opacity: .85, interactive: false }), roadIn = L.polyline([], { color: '#9fd0ff', weight: 2, opacity: .95, interactive: false });
    const dot = col => L.divIcon({ className: 'scnEnd', html: `<div style="background:${col}"></div>`, iconSize: [16, 16] });
    const mA = L.marker([0, 0], { icon: dot('#2ecc71'), interactive: false, zIndexOffset: 1500 }), mB = L.marker([0, 0], { icon: dot('#e3141b'), interactive: false, zIndexOffset: 1500 });
    [road, roadIn, rawLine].forEach(x => layer.addLayer(x));
    const bar = document.createElement('div'); bar.className = 'scnBar'; bar.style.display = 'none';
    bar.innerHTML = `<span class="hint">✏ Drag along the streets; it snaps to the roads · <kbd>Enter</kbd> drive it · <kbd>Backspace</kbd> undo · <kbd>Esc</kbd> cancel · <kbd>Shift</kbd>+drag moves the map, wheel zooms</span>
      <span class="st"></span><input class="nm" placeholder="name (optional)" maxlength="60"><button class="un" title="Undo the last stroke (Backspace)">↶ Undo</button><button class="cl" title="Start again (Delete)">Clear</button><button class="go" title="Drive it (Enter)">▶ Drive it</button><button class="x" title="Close (Esc)">✕</button><div class="scnSaved"></div>`;
    el.appendChild(bar);
    const q = s => bar.querySelector(s), stEl = q('.st');
    ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'touchstart'].forEach(ev => bar.addEventListener(ev, e => e.stopPropagation()));
    const ll = p => [p[1], p[0]];
    function status(t) { stEl.textContent = t; }
    function redraw() {
      rawLine.setLatLngs(raw.map(ll)); road.setLatLngs(matched ? matched.map(ll) : []); roadIn.setLatLngs(matched ? matched.map(ll) : []);
      const a = matched ? matched[0] : raw[0], b = matched ? matched[matched.length - 1] : raw.length > 1 ? raw[raw.length - 1] : null;
      if (a) mA.setLatLng(ll(a)).addTo(layer); else layer.removeLayer(mA); if (b) mB.setLatLng(ll(b)).addTo(layer); else layer.removeLayer(mB);
      q('.go').disabled = !matched || building; q('.un').disabled = !strokes.length; q('.cl').disabled = !raw.length;
      if (!building) status(matched ? `${(cumOf(matched).pop() / 1000).toFixed(2)} km${busy || dirty ? ' …' : ''}` : raw.length > 1 ? (busy || dirty ? 'snapping…' : 'no road found here') : raw.length ? 'now the next point' : ''); }
    function clicksSet() { const s = new Set(); for (const k of strokes) if (k.click) s.add(k.from); return s; }
    function pump() { clearTimeout(timer); if (!on || !dirty || busy) return; const wait = 350 - (performance.now() - lastReq); if (wait > 0) { timer = setTimeout(pump, wait); return; }
      dirty = false; busy = true; lastReq = performance.now(); const my = ++seq, pts = raw.slice();
      snap(pts, clicksSet(), () => my === seq && on).then(res => { if (my !== seq || !on) return; if (res) { matched = res.line; how = res.how; } else if (pts.length < 2) matched = null; })
        .catch(e => console.warn('scenario: snap failed', e)).finally(() => { busy = false; lastReq = performance.now(); redraw(); pump(); }); redraw(); }
    const touch = () => { dirty = true; redraw(); pump(); };
    function add(e) { const p = map.mouseEventToLatLng(e), q2 = [p.lng, p.lat], last = raw[raw.length - 1]; if (last && hav(last, q2) < (cur ? 6 : 1)) return false; raw.push(q2); return true; }
    let pan = null;
    function down(e) { if (!on || bar.contains(e.target) || (e.target.closest && e.target.closest('.leaflet-control, .scnNoDraw'))) return;
      if (e.shiftKey || e.button > 0) { pan = { x: e.clientX, y: e.clientY }; try { el.setPointerCapture(e.pointerId); } catch {} e.preventDefault(); return; }   // Shift / right button: move the map
      if (building) return;
      cur = { from: raw.length, n: 0 }; if (add(e)) cur.n++; try { el.setPointerCapture(e.pointerId); } catch {} e.preventDefault(); touch(); }
    function move(e) { if (pan) { map.panBy([pan.x - e.clientX, pan.y - e.clientY], { animate: false }); pan = { x: e.clientX, y: e.clientY }; return; } if (!cur) return; if (add(e)) { cur.n++; touch(); } }
    function up() { pan = null; if (!cur) return; const k = cur; cur = null; if (k.n > 0) strokes.push({ from: k.from, click: k.n === 1 }); touch(); }
    function undo() { const k = strokes.pop(); if (!k) return; raw.length = k.from; if (raw.length < 2) { matched = null; seq++; } touch(); }
    function clear() { raw = []; strokes = []; matched = null; cur = null; seq++; dirty = false; redraw(); }
    async function drive() { if (!matched || building) return; building = true; q('.go').disabled = true; status('building the route…');
      for (let i = 0; i < 40 && (busy || dirty); i++) await new Promise(r => setTimeout(r, 150));   // the last stroke must be snapped first
      let r = null; try { r = await build(matched, q('.nm').value); } catch (e) { console.warn('scenario: build failed', e); }
      building = false; if (!r) { status('could not build the route (network?)'); redraw(); return; }
      save(r); q('.nm').value = ''; api.stop(); if (opts.onDrive) opts.onDrive(r); }
    function key(e) { if (!on || e.ctrlKey || e.metaKey || e.altKey) return; const inName = e.target === q('.nm');
      e.stopImmediatePropagation();   // while drawing, no key reaches the car
      if (e.key === 'Enter') { e.preventDefault(); drive(); return; }
      if (e.key === 'Escape') { e.preventDefault(); if (inName) q('.nm').blur(); else api.stop(true); return; }
      if (inName) return;
      if (e.key === 'Backspace') undo(); else if (e.key === 'Delete') clear();
      if (e.key.length === 1 || /^(Backspace|Delete|Tab|Home|End|Arrow)/.test(e.key)) e.preventDefault(); }
    function keyUp(e) { if (on) e.stopImmediatePropagation(); }
    function saved() { const box = q('.scnSaved'), a = list(); box.innerHTML = a.length ? 'Saved: ' : '';
      a.forEach((r, i) => { const s = document.createElement('span'); s.className = 'it'; s.innerHTML = '<b></b><button title="Delete this scenario">🗑</button>'; s.firstChild.textContent = r.name.replace(/^Scenario: /, ''); s.firstChild.title = `Drive “${r.name}” (${r.km} km)`;
        s.firstChild.onclick = () => { api.stop(); if (opts.onDrive) opts.onDrive(r); }; s.lastChild.onclick = () => { remove(r.id); if (opts.onDelete) opts.onDelete(r.id); saved(); }; box.appendChild(s); }); }
    q('.un').onclick = undo; q('.cl').onclick = clear; q('.go').onclick = drive; q('.x').onclick = () => api.stop(true);
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', e => { if (on) e.preventDefault(); });
    const api = {
      get on() { return on; }, get matched() { return matched; }, get how() { return how; }, get busy() { return busy || dirty || building; }, refreshSaved: saved,
      _key: key, _keyUp: keyUp,
      start() { if (on) return; on = true; active = api; clear(); wasDrag = map.dragging.enabled(); map.dragging.disable(); map.boxZoom.disable(); map.doubleClickZoom.disable(); map.scrollWheelZoom.enable();
        layer.addTo(map); el.classList.add('scnDrawing'); bar.style.display = ''; saved(); redraw(); },
      stop(cancelled) { if (!on) return; on = false; clearTimeout(timer); seq++; layer.remove(); el.classList.remove('scnDrawing'); bar.style.display = 'none'; if (wasDrag) map.dragging.enable(); else map.dragging.disable();
        if (opts.onExit) opts.onExit(!!cancelled); },
    };
    return api;
  }

  const SCN = window.SCN = { list, save, remove, snap, build, Draw, despur };

  // ---------------- 3D app glue ----------------
  // saved scenarios are appended to ROUTES before core.js reads them: keys 8, 9, … and every module see ordinary routes
  // scenarios saved before the overshoot fix: cut their driveway U-turns now (line + turn instructions), re-annotate, save back
  function repair(r) { if (r._fixed) return; r._fixed = true; const cuts = []; const L = despur(r.line, cuts); if (!cuts.length) return;
    const before = cumOf(r.line).pop(), L0 = r.line; r.line = L; r.steps = despurSteps(L0, L, r.steps, cuts); r.km = +(cumOf(L).pop() / 1000).toFixed(2);
    console.info(`scenario ${r.id}: removed ${cuts.length} overshoot / driveway U-turn(s), ${Math.round(before)} m -> ${Math.round(r.km * 1000)} m`);
    annotate(r).then(() => save(r)).catch(e => { console.warn('scenario: re-annotation failed', e); save(r); }); }
  if (window.ROUTES && !window.SCN_MAPWIN) for (const r of list()) if (!window.ROUTES.some(x => x.id === r.id)) { try { repair(r); } catch (e) { console.warn('scenario repair', e); } window.ROUTES.push(r); }
  window.SCNDRAW = {
    busy: false,   // the in-page big map is open (core.js leaves the minimap alone then)
    init(SIM) {
      const R = SIM.ROUTES, S = SIM.state, $ = s => document.querySelector(s), mini = SIM.mini, el = $('#mini'); const self = this;
      const css = document.createElement('style'); css.textContent = `
        #mini .scnBtns { position: absolute; right: 4px; top: 4px; z-index: 1100; display: flex; gap: 3px; }
        #mini .scnBtns span { background: rgba(15,17,21,.82); color: #e8eaed; font: 600 12px/20px system-ui; min-width: 20px; text-align: center; padding: 0 3px; border-radius: 5px; cursor: pointer; user-select: none; }
        #mini .scnBtns span[draggable] { cursor: grab; }
        #mini.big { position: fixed; left: 5vw !important; top: 6vh !important; width: 90vw !important; height: 86vh !important; z-index: 30; cursor: default; }
        #mini.big .scnBtns .po, #mini.big .scnBtns .dr { display: none; } #mini:not(.big) .scnBtns .cls { display: none; }
        #pills button.scn { font-weight: 600; } #pills button.draw { padding: 0 6px; }
        #miniBack { position: absolute; left: 12px; top: 62px; z-index: 10; padding: 3px 9px; font: 600 12px system-ui; color: #9aa3b2; cursor: pointer; display: none; }`;
      document.head.appendChild(css);
      // ---- pills: 1–7 the exam routes, then the saved scenarios, then ✏ ----
      function pills() { const box = $('#pills'); if (!box) return; box.innerHTML = '';
        R.forEach((r, k) => { const b = document.createElement('button'); b.textContent = k + 1; b.title = r.name + (r.scn ? ` · ${r.km} km (your scenario)` : ''); if (r.scn) b.className = 'scn'; if (k === S.ri) b.classList.add('on'); b.onclick = () => SIM._selectRoute(k); box.appendChild(b); });
        const d = document.createElement('button'); d.className = 'draw'; d.textContent = '✏'; d.title = 'Scenario mode: draw your own route on the map (X)'; d.onclick = () => openBig(); box.appendChild(d); }
      // ---- a new / saved scenario becomes a route of the running app ----
      async function resign() { const G = window.SIGNS; if (!G || !G.init || !SIM.viewer) return;   // signs + markings are placed once for all routes: place them again
        try { const sc = SIM.viewer.scene, p = G.primitive, m = G.marks; G.primitive = null; G.marks = null; await G.init(SIM); if (p) sc.primitives.remove(p); if (m) sc.groundPrimitives.remove(m); } catch (e) { console.warn('scenario: signs', e); } }
      async function driveScenario(r) {
        let k = R.findIndex(x => x.id === r.id); const fresh = k < 0;
        if (fresh) { R.push(r); k = R.length - 1; }
        pills(); voiceLines(R[k]);
        if (fresh) { SIM.toast('Scenario: placing the signs…', '', 0); await resign(); }   // before the route is selected: the modules read the stop lines when it is
        await SIM._selectRoute(k, 0);
        SIM.toast(`${R[k].name} · ${R[k].km} km · the examiner gives the directions`, 'ok', 4000); }
      function dropScenario(id) { const k = R.findIndex(x => x.id === id); if (k < 0) return; const go = () => { R.splice(k, 1); if (S.ri > k) S.ri--; pills(); };
        if (S.ri === k) SIM._selectRoute(0, 0).then(go); else go(); }
      // ---- examiner voice for street names that have no recording yet: the local server makes them (tools/serve.py /tts), else the browser voice speaks ----
      let ttsOk = null;
      async function voiceLines(r) { try { const V = window.VOICE_FR; if (!V || !r.scn) return; if (!window.VOICE_MANIFEST) window.VOICE_MANIFEST = {};
          const turns = r.steps.filter(s => s.type !== 'depart'), need = [...new Set(turns.map((t, k) => V.phrase(t, turns, k)))].filter(t => t && !window.VOICE_MANIFEST[t]).slice(0, 40); if (!need.length) return;
          if (ttsOk == null) { const h = await fetch('scenario-draw.js', { method: 'HEAD' }); ttsOk = h.headers.get('X-Tts') === '1'; } if (!ttsOk) return;
          for (const text of need) { const res = await fetch('/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }); if (!res.ok) { if (res.status !== 502) ttsOk = false; return; }
            const j = await res.json(); if (j && j.file) window.VOICE_MANIFEST[text] = j.file; } } catch (e) { console.info('scenario: examiner voice stays on the browser voice', e); } }
      self.pills = pills; self.resign = resign; self.voiceLines = voiceLines;   // village drill (village-drill.js) drives its own short routes the same way
      // ---- pop the map out into its own window (second screen) / dock it back ----
      const ch = 'BroadcastChannel' in window ? new BroadcastChannel('cossonay-trainer') : null; let detached = false;
      const back = document.createElement('div'); back.id = 'miniBack'; back.className = 'hud'; back.textContent = '⇤ map is in its own window · click to dock'; document.body.appendChild(back);
      function setDetached(v) { if (detached === v) return; detached = v; if (v) closeBig(); if (el) el.style.display = v ? 'none' : ''; back.style.display = v ? 'block' : 'none'; if (!v && mini) setTimeout(() => mini.invalidateSize(), 50); }
      function popOut(x, y, draw) { const w = Math.min(1100, screen.availWidth), h = Math.min(800, screen.availHeight), pos = x != null ? `,left=${Math.max(0, x - 120)},top=${Math.max(0, y - 30)}` : '';
        const win = window.open('map-window.html' + (draw ? '#draw' : ''), 'cossonay-3d-map', `popup,width=${w},height=${h}${pos}`);
        if (!win) { SIM.toast('The browser blocked the map window: allow pop-ups for this page (or press X to draw here)', 's3', 5000); return; } setDetached(true); }
      back.onclick = () => { if (ch) ch.postMessage({ type: 'dock-now' }); setDetached(false); };
      if (ch) ch.addEventListener('message', ({ data: m }) => { try { if (!m) return;
        if (m.type === 'hello' && m.app === '3d') setDetached(true); else if (m.type === 'dock') setDetached(false);
        else if (m.type === 'scn-drive') { const r = list().find(x => x.id === m.id); if (r) driveScenario(r); }
        else if (m.type === 'scn-delete') dropScenario(m.id);
        else if (m.type === 'scn-pause') { if (m.on) { if (!S.paused) { S.paused = 'draw'; S.v = 0; } } else if (S.paused === 'draw') S.paused = null; }
      } catch (e) { console.error(e); } });
      // ---- the in-page big map (no second window needed) ----
      let draw = null, zoom0 = 16;
      function openBig() { if (!mini || !el || self.busy) return; if (detached) { if (ch) ch.postMessage({ type: 'scn-draw' }); return; }
        self.busy = true; if (document.exitPointerLock) try { document.exitPointerLock(); } catch {}
        if (!S.paused) { S.paused = 'draw'; S.v = 0; } S.keys.w = S.keys.s = S.keys.left = S.keys.right = false;
        zoom0 = mini.getZoom(); el.classList.add('big'); mini.invalidateSize({ animate: false }); mini.setZoom(Math.max(16, zoom0), { animate: false });
        if (!draw) draw = Draw(mini, { onDrive: r => driveScenario(r), onDelete: id => dropScenario(id), onExit: () => closeBig() });
        draw.start(); }
      function closeBig() { if (!self.busy) return; if (draw && draw.on) { draw.stop(true); return; }   // stop() comes back here through onExit
        self.busy = false;
        el.classList.remove('big'); mini.scrollWheelZoom.disable(); mini.invalidateSize({ animate: false }); mini.setZoom(zoom0, { animate: false }); if (S.paused === 'draw') S.paused = null; }
      if (el && mini) { const b = document.createElement('div'); b.className = 'scnBtns scnNoDraw';
        b.innerHTML = '<span class="dr" title="Scenario mode: draw your own route (X)">✏</span><span class="po" draggable="true" title="Map in its own window (drag me off this window, or click): put it on a second screen">⧉</span><span class="cls" title="Close (Esc)">✕</span>';
        el.appendChild(b); ['click', 'pointerdown', 'mousedown', 'dblclick'].forEach(ev => b.addEventListener(ev, e => e.stopPropagation()));
        b.querySelector('.dr').onclick = () => openBig(); b.querySelector('.cls').onclick = () => closeBig();
        const po = b.querySelector('.po'); po.onclick = () => popOut();
        po.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', 'map'); e.dataTransfer.effectAllowed = 'move'; });
        po.addEventListener('dragend', e => { if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= innerWidth || e.clientY >= innerHeight) popOut(e.screenX, e.screenY); }); }
      addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.key.toLowerCase() !== 'x') return; if (/^(INPUT|TEXTAREA)$/.test((e.target && e.target.tagName) || '')) return; if (!self.busy && !S.loading) openBig(); });
      pills(); for (const r of R) if (r.scn) voiceLines(r);
      const help = $('#help'); if (help) help.insertAdjacentHTML('beforeend', '<br><kbd>X</kbd> scenario mode: draw your own route on the map · <kbd>8</kbd>… your scenarios');
      Object.assign(this, { open: openBig, close: closeBig, drive: driveScenario, drop: dropScenario, popOut, pills });
      Object.defineProperties(this, { draw: { get: () => draw, configurable: true }, detached: { get: () => detached, configurable: true } });
    },
  };
})();
