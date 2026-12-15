// Annotates the routes with everything worth knowing while driving them, and writes routes.js for the app.
//   inputs:  data/routes-base.json (node build-routes.mjs), data/osm-maxspeed.json + data/osm-nodes.json
//            (OpenStreetMap via Overpass), data/visual-*.json (labels from Street View review, optional)
//   output:  routes.js  ->  window.ROUTES = [{ ..., speed: [{d, v}], labels: [{d, kind, text, sev, src}] }]
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { applyRouteFixes } from './tools/route-fixes.mjs';   // hand-verified corrections to the finished route (data/step-overrides.json entries with a "fix" key)

const here = new URL('.', import.meta.url).pathname;
const read = f => JSON.parse(readFileSync(here + f, 'utf8'));
const routes = read('data/routes-base.json');
const ways = read('data/osm-maxspeed.json').elements;
const nodes = read('data/osm-nodes.json').elements;
const stepOverrides = existsSync(here + 'data/step-overrides.json') ? read('data/step-overrides.json') : [];
const overrides = existsSync(here + 'data/label-overrides.json') ? read('data/label-overrides.json') : [];
const suppress = existsSync(here + 'data/suppress.json') ? read('data/suppress.json') : [];   // OSM objects proven wrong by Street View

// local metric projection (good enough over 20 km)
// local metric frame for geometry tests (accurate around 46.6°N); along-route distances use the SAME haversine as the apps
const LAT0 = 46.6, KX = 111412.84 * Math.cos(LAT0 * Math.PI / 180) - 93.5 * Math.cos(3 * LAT0 * Math.PI / 180), KY = 111132.95 - 559.82 * Math.cos(2 * LAT0 * Math.PI / 180);
const xy = ([lon, lat]) => [lon * KX, lat * KY];
function segDist(p, a, b) { // distance from p to segment ab, and t along it
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2; t = Math.max(0, Math.min(1, t));
  const qx = a[0] + t * dx, qy = a[1] + t * dy;
  return [Math.hypot(p[0] - qx, p[1] - qy), t];
}
const brg = (a, b) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180 / Math.PI + 360) % 360;
const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

function speedVal(v) {
  if (!v) return null;
  if (/^\d+$/.test(v)) return +v;
  return { 'CH:urban': 50, 'CH:rural': 80, 'CH:motorway': 120, 'CH:trunk': 100, walk: 10 }[v] ?? null;
}
// way segments with speed, in metres
const wsegs = [];
for (const w of ways) {
  const v = speedVal(w.tags.maxspeed); if (!v || !w.geometry) continue;
  const g = w.geometry.map(p => xy([p.lon, p.lat]));
  for (let i = 1; i < g.length; i++) wsegs.push({ a: g[i - 1], b: g[i], v, h: brg(g[i - 1], g[i]),
    minx: Math.min(g[i - 1][0], g[i][0]) - 20, maxx: Math.max(g[i - 1][0], g[i][0]) + 20,
    miny: Math.min(g[i - 1][1], g[i][1]) - 20, maxy: Math.max(g[i - 1][1], g[i][1]) + 20 });
}

// all passes of a point along the route: [{d, dist}] (a route can pass a place twice)
function passes(r, P, maxDist) {
  const hits = [];
  for (let i = 1; i < r._xy.length; i++) {
    const [dd, t] = segDist(P, r._xy[i - 1], r._xy[i]);
    if (dd <= maxDist) hits.push({ d: r._cum[i - 1] + t * (r._cum[i] - r._cum[i - 1]), dist: dd, i });
  }
  const out = [];
  for (const h of hits.sort((a, b) => a.d - b.d)) {
    const last = out[out.length - 1];
    if (last && h.d - last.d < 80) { if (h.dist < last.dist) Object.assign(last, h); } else out.push({ ...h });
  }
  return out;
}

function nodeKind(t) {
  if (t.railway === 'level_crossing') return ['level_crossing', 'Railway level crossing: slow down, look both ways, never stop on the tracks', 3];
  switch (t.highway) {
    case 'stop': return ['stop', 'STOP sign: full stop at the line, look left–right–left', 3];
    case 'give_way': return ['give_way', 'Give way (yield) sign: slow down, let traffic pass', 2];
    case 'traffic_signals': return ['signals', 'Traffic lights', 2];
    case 'mini_roundabout': return ['roundabout', 'Mini roundabout: give way to traffic on it', 2];
    case 'speed_camera': return ['camera', 'Speed camera', 1];
    case 'bus_stop': return ['bus', `Bus stop${t.name ? ' ' + t.name : ''}: a bus pulling out has priority in town`, 1];
    case 'crossing': {
      if (t.crossing === 'traffic_signals') return ['crossing', 'Pedestrian crossing with lights', 1];
      return ['crossing', 'Zebra crossing: stop for waiting pedestrians', 1];
    }
  }
  if (t.traffic_calming) return ['calming', ({ bump: 'Speed bump', hump: 'Speed hump', table: 'Raised table', island: 'Traffic island: keep right', chicane: 'Chicane: give way to oncoming traffic as signed', choker: 'Road narrows', mini_bumps: 'Speed bumps' })[t.traffic_calming] || 'Traffic calming', 1];
  if (t.amenity === 'school' || t.amenity === 'kindergarten') return ['school', `${t.amenity === 'school' ? 'School' : 'Kindergarten'}${t.name ? ' (' + t.name + ')' : ''} nearby: watch for children`, 2];
  return null;
}

const visual = [];
for (const f of existsSync(here + 'data') ? readdirSync(here + 'data') : []) {
  if (/^visual-.*\.json$/.test(f)) { try { visual.push(...read('data/' + f)); } catch (e) { console.error('bad', f, e.message); } }
}

function hav(a, b) { const R0 = 6371000, t = Math.PI / 180, dLat = (b[1] - a[1]) * t, dLon = (b[0] - a[0]) * t;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * t) * Math.cos(b[1] * t) * Math.sin(dLon / 2) ** 2; return 2 * R0 * Math.asin(Math.sqrt(h)); }
for (const r of routes) { r._xy = r.line.map(xy); r._cum = [0];
  for (let i = 1; i < r.line.length; i++) r._cum.push(r._cum[i - 1] + hav(r.line[i - 1], r.line[i])); }
function ptAt(r, d) { const c = r._cum, L = r._xy; d = Math.max(0, Math.min(d, c[c.length - 1]));
  let lo = 0, hi = c.length - 1; while (lo < hi - 1) { const m = (lo + hi) >> 1; if (c[m] <= d) lo = m; else hi = m; }
  const t = (d - c[lo]) / ((c[hi] - c[lo]) || 1); return [L[lo][0] + (L[hi][0] - L[lo][0]) * t, L[lo][1] + (L[hi][1] - L[lo][1]) * t]; }
function hdg(r, d0, d1) { return brg(ptAt(r, d0), ptAt(r, d1)); }
function headingNear(r, P) { let bi = 1, bd = Infinity;
  for (let i = 1; i < r._xy.length; i++) { const [dd] = segDist(P, r._xy[i - 1], r._xy[i]); if (dd < bd) { bd = dd; bi = i; } }
  return bd < 40 ? brg(r._xy[bi - 1], r._xy[bi]) : null; }
for (const r of routes) {
  const len = r._cum[r._cum.length - 1];
  // place maneuvers along the line (monotonic, so places passed twice work)
  let from = 0;
  for (const st of r.steps) {
    const P = xy(st.loc); let best = from, bd = Infinity, inRun = false;
    for (let i = from; i < r._xy.length; i++) {
      const dd = Math.hypot(r._xy[i][0] - P[0], r._xy[i][1] - P[1]);
      if (dd < bd) { bd = dd; best = i; }
      if (dd < 25) inRun = true; else if (inRun) break;
    }
    st.d = Math.round(r._cum[best]); from = best;
  }

  // ---- speed limit per route segment (matching way within 12 m, same axis)
  const segV = [];
  for (let i = 1; i < r._xy.length; i++) {
    const a = r._xy[i - 1], b = r._xy[i], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], h = brg(a, b);
    let best = null, bd = 12;
    for (const s of wsegs) {
      if (m[0] < s.minx || m[0] > s.maxx || m[1] < s.miny || m[1] > s.maxy) continue;
      const ad = angDiff(h, s.h); if (ad > 35 && ad < 145) continue;
      const [dd] = segDist(m, s.a, s.b); if (dd < bd) { bd = dd; best = s; }
    }
    segV.push({ d0: r._cum[i - 1], d1: r._cum[i], v: best ? best.v : null });
  }
  // fill gaps with the previous limit, then drop runs shorter than 80 m (junction noise)
  let prev = null; for (const s of segV) { if (s.v == null) s.v = prev; else prev = s.v; }
  let runs = [];
  for (const s of segV) { const last = runs[runs.length - 1]; if (last && last.v === s.v) last.d1 = s.d1; else runs.push({ ...s }); }
  for (let pass = 0; pass < 3; pass++) {
    runs = runs.filter((x, k) => !(x.d1 - x.d0 < 80 && k > 0));
    const merged = []; for (const x of runs) { const l = merged[merged.length - 1]; if (l && l.v === x.v) l.d1 = x.d1; else merged.push({ ...x }); }
    runs = merged;
  }
  r.speed = runs.filter(x => x.v != null).map(x => ({ d: Math.round(x.d0), v: x.v }));

  // ---- point labels from OSM
  const labels = [];
  for (const n of nodes) {
    const k = nodeKind(n.tags || {}); if (!k) continue;
    const ll = n.type === 'node' ? [n.lon, n.lat] : n.center ? [n.center.lon, n.center.lat] : null; if (!ll) continue;
    const isArea = k[0] === 'school';
    for (const p of passes(r, xy(ll), isArea ? 120 : k[0] === 'bus' ? 18 : 9)) {
      const maneuverAhead = r.steps.some(s => { const sd = s.d ?? null; return sd != null && sd >= p.d + 2 && sd - p.d < 45 && s.type !== 'depart'; });
      // stop/give-way signs only matter when our route reaches the junction they guard
      if ((k[0] === 'stop' || k[0] === 'give_way') && !maneuverAhead) continue;
      // we just turned INTO the road the sign guards (sign faces the other way)
      if ((k[0] === 'stop' || k[0] === 'give_way') && r.steps.some(s => s.type !== 'depart' && s.d <= p.d && p.d - s.d < 25)) continue;
      if (suppress.some(x => x.kind === k[0] && Math.hypot(...(([a, b]) => [a[0] - b[0], a[1] - b[1]])([xy([x.lon, x.lat]), xy(ll)])) < 30)) continue;
      labels.push({ d: Math.round(p.d), kind: k[0], text: k[1], sev: k[2], src: 'osm' });
    }
  }
  // ---- visual review labels (Street View). With lat/lon they are projected onto every route that passes the
  // same spot in the same direction of travel; without, they only apply to their own route at their d.
  for (const v of visual) {
    if (v.lat != null && v.lon != null) {
      const P = xy([v.lon, v.lat]);
      const src = routes.find(x => x.id === v.route);
      const sp = src ? passes(src, P, 40).sort((a, b) => Math.abs(a.d - v.d) - Math.abs(b.d - v.d))[0] : null;
      for (const p of passes(r, P, 25)) {
        if (r.id === v.route && sp && p.d === sp.d) { /* the label's own pass */ } else {
          // other passes (or other routes) only if we arrive AND leave the same way (turn-specific advice must match)
          if (!sp) continue;
          if (angDiff(hdg(r, p.d - 30, p.d), hdg(src, sp.d - 30, sp.d)) > 45) continue;
          if (angDiff(hdg(r, p.d, p.d + 40), hdg(src, sp.d, sp.d + 40)) > 45) continue;
        }
        const lab = { d: Math.round(p.d), kind: v.kind, text: v.text, sev: v.sev ?? 2, src: 'visual', v: v.v };
        if (v.kind === 'speed' && sp && src !== r) {   // a shared limit only holds until the two routes part ways
          let t = 0; while (t < 8000 && Math.hypot(...((a, b) => [a[0] - b[0], a[1] - b[1]])(ptAt(r, p.d + t), ptAt(src, sp.d + t))) < 30) t += 20;
          lab.until = Math.round(p.d + t);
        }
        labels.push(lab);
      }
    } else if (v.route === r.id) labels.push({ d: Math.round(v.d), kind: v.kind, text: v.text, sev: v.sev ?? 2, src: 'visual', v: v.v });
  }

  for (const l of labels) {
    if (/priority to the right/i.test(l.text) || l.kind === 'priority_right') l.sev = 3;
    l.text = l.text.replace(/\bblue (A1|motorway)\b/gi, 'green $1').replace(/\s*\bin \d+ ?m\b/gi, '').replace(/\s{2,}/g, ' ');
  }
  // overrides from review rounds (exact text → new text/sev/kind, or delete)
  for (const o of overrides) for (let k = labels.length - 1; k >= 0; k--) if (labels[k].text.includes(o.match)) {
    if (o.delete) labels.splice(k, 1); else { let nd = labels[k].d + (o.shift || 0);
      if (o.at) { const ps = passes(r, xy(o.at), 40).sort((x, y) => Math.abs(x.d - labels[k].d) - Math.abs(y.d - labels[k].d)); if (ps[0]) nd = Math.round(ps[0].d); }
      Object.assign(labels[k], { text: o.text ?? labels[k].text, sev: o.sev ?? labels[k].sev, kind: o.kind ?? labels[k].kind, d: nd }); }
  }
  // noise the learner can't act on
  for (let k = labels.length - 1; k >= 0; k--) {
    const l = labels[k];
    if (/\bthey give way|\bit gives way/i.test(l.text)) { labels.splice(k, 1); continue; }
    if (l.kind === 'crossing' && l.src === 'osm') { labels.splice(k, 1); continue; }   // zebras are visible in Street View
    if (l.kind === 'roundabout' && /give way/i.test(l.text) && !/mini|lane|zebra|two|bypass|tight|small|island|truck|careful|blind|exit [a-z]/i.test(l.text)) { labels.splice(k, 1); continue; }
  }
  // Street View labels are specific; generic OSM labels next to them are noise
  const vis = labels.filter(l => l.src === 'visual');
  for (let k = labels.length - 1; k >= 0; k--) {
    const l = labels[k]; if (l.src !== 'osm') continue;
    const near = vis.some(v => Math.abs(v.d - l.d) < (l.kind === 'give_way' || l.kind === 'stop' ? 60 : 30));
    if (near && l.kind !== 'level_crossing' && l.kind !== 'school') labels.splice(k, 1);
  }
  // drop turn advice that contradicts what this route actually does at the nearest turn (labels shared from routes that turn elsewhere)
  const dirOf = t => /\bturn(ing)?( sharp| slight(ly)?)? left|\bleft into|\bleft onto/i.test(t) ? 'left' : /\bturn(ing)?( sharp| slight(ly)?)? right|\bright into|\bright onto/i.test(t) ? 'right' : /\bgo straight|\bstraight on|\bstraight \(/i.test(t) ? 'straight' : null;
  for (let k = labels.length - 1; k >= 0; k--) {
    const l = labels[k], want = dirOf(l.text); if (!want) continue;
    const st = r.steps.filter(x => x.type !== 'depart' && Math.abs(x.d - l.d) < 60).sort((a, b) => Math.abs(a.d - l.d) - Math.abs(b.d - l.d))[0];
    if (!st) continue;
    const has = /left/.test(st.mod) ? 'left' : /right/.test(st.mod) ? 'right' : 'straight';
    const ex = st.exit && /roundabout|rotary/.test(st.type);   // at a roundabout, 'turn left/right into X' (not exit wording) is another route's junction
    if (ex ? /\bturn(ing)?( sharp| slight(ly)?)? (left|right)\b/i.test(l.text) && !/roundabout|exit/i.test(l.text) : has !== want) labels.splice(k, 1);
  }
  // motorway direction advice must match where THIS route joins the A1 (Yverdon = north, Lausanne = south)
  const merges = r.steps.filter(x => x.type === 'merge' && /A1/.test(x.ref || ''));
  for (const mg of merges) {
    const north = (h => h > 270 || h < 90)(hdg(r, mg.d, mg.d + 300));
    const wrong = north ? /\b(lausanne|south)\b/i : /\b(yverdon|north|bern)\b/i;
    for (let k = labels.length - 1; k >= 0; k--) {
      const l = labels[k];
      if (l.d > mg.d - 2500 && l.d < mg.d + 300 && /\bA1\b|motorway/i.test(l.text) && wrong.test(l.text)) labels.splice(k, 1);
    }
  }
  // roundabout advice naming an exit number must match the route's exit at that roundabout
  for (let k = labels.length - 1; k >= 0; k--) {
    const m = /\b([1-5])(st|nd|rd|th) exit\b/i.exec(labels[k].text); if (!m) continue;
    const rb = r.steps.filter(x => x.exit && Math.abs(x.d - labels[k].d) < 80).sort((a, b) => Math.abs(a.d - labels[k].d) - Math.abs(b.d - labels[k].d))[0];
    if (rb && rb.exit !== +m[1]) labels.splice(k, 1);
  }
  // one label per kind per 100 m for the chatty kinds (keep the most severe)
  labels.sort((a, b) => a.d - b.d);
  for (const kind of ['crossing', 'hazard', 'roundabout', 'junction', 'note', 'bus']) {
    const ks = labels.filter(l => l.kind === kind); const keep = new Set();
    for (const l of ks) { const clash = [...keep].find(o => Math.abs(o.d - l.d) < 100); if (!clash) keep.add(l); else if (l.sev > clash.sev) { keep.delete(clash); keep.add(l); } }
    for (let k = labels.length - 1; k >= 0; k--) if (labels[k].kind === kind && !keep.has(labels[k])) labels.splice(k, 1);
  }
  // de-duplicate same kind within 40 m (keep the highest severity / visual first)
  labels.sort((a, b) => a.d - b.d);
  const out = [];
  for (const l of labels) {
    const dup = out.find(o => o.kind === l.kind && Math.abs(o.d - l.d) < 40);
    if (dup) { if (l.src === 'visual' && dup.src !== 'visual') Object.assign(dup, l); continue; }
    if (l.d < 0 || l.d > len + 5) continue;
    out.push(l);
  }
  // speed signs seen in Street View win over OSM: drop OSM changes within 150 m of a seen sign
  const seen = out.filter(l => l.kind === 'speed' && l.v);
  if (seen.length) {
    const osm = r.speed.filter(s => !seen.some(l => Math.abs(l.d - s.d) < 150));
    const osmAt = d => { let v = null; for (const x of r.speed) if (x.d <= d) v = x.v; return v; };
    const ends = seen.filter(l => l.until != null && l.until < len && !seen.some(o => o.d > l.d && o.d <= l.until))
      .map(l => ({ d: l.until, v: osmAt(l.until) })).filter(x => x.v != null);
    const merged = [...osm, ...ends, ...seen.map(l => ({ d: l.d, v: l.v, seen: true }))].sort((a, b) => a.d - b.d);
    r.speed = merged.filter((s, k) => k === 0 || s.v !== merged[k - 1].v);
  }
  r.labels = out.filter(l => l.kind !== 'speed');   // speed is shown by the roundel, not as a label
  // per-turn corrections from the Street View reviews
  for (const o of stepOverrides.filter(o => o.route === r.id && !o.fix)) {
    const st = r.steps.filter(x => (!o.type || x.type.startsWith(o.type)) && Math.abs(x.d - o.d) <= (o.tol || 100)).sort((a, b) => Math.abs(a.d - o.d) - Math.abs(b.d - o.d))[0];
    if (st) Object.assign(st, o.set); else console.error('step override not matched', o);
  }
  // a STOP 5–60 m before a turn IS that turn's stop line: snap the turn there so the banner counts down to the line
  for (const st of r.steps) {
    if (st.type === 'depart' || st.type === 'arrive') continue;
    const stop = r.labels.find(l => l.kind === 'stop' && st.d - l.d >= -40 && st.d - l.d <= 60);   // OSRM's turn point can sit before or after the real line
    if (stop) { st.d = stop.d + 2; st.stop = true; }
  }
  // motorway rules (120) start at the green motorway sign at the START of the entry ramp, not at the merge:
  // on the acceleration lane the learner must reach 100–120 to merge (teardown feedback: '80 on the merge part')
  for (const mg of r.steps.filter(x => x.type === 'merge' && /A1/.test(x.ref || ''))) {
    const before = r.steps.filter(x => x.d < mg.d && mg.d - x.d < 900 && (x.type === 'on ramp' || /roundabout|rotary/.test(x.type)));
    const ramp = before.length ? before[before.length - 1] : null;
    const start = ramp ? Math.round(ramp.d + (ramp.type === 'on ramp' ? 0 : 30)) : Math.round(mg.d - 300);
    r.speed = r.speed.filter(x => !(x.d > start && x.d < mg.d + 300 && x.v !== 120 && !(x.seen && x.v > 120)));
    r.speed.push({ d: start, v: 120 }); r.speed.sort((a, b) => a.d - b.d);
    r.speed = r.speed.filter((x, k, a2) => k === 0 || x.v !== a2[k - 1].v);
  }
  // the motorway limit ends at the off-ramp (unless a seen sign says otherwise soon after)
  for (const st of r.steps.filter(x => x.type === 'off ramp')) {
    const cur = (() => { let v = null; for (const x of r.speed) if (x.d <= st.d) v = x.v; return v; })();
    if (cur === 120) {
      r.speed = r.speed.filter(x => !(x.d > st.d && x.d < st.d + 700 && x.v === 80 && !x.seen));
      r.speed.push({ d: st.d + 60, v: 80 }); r.speed.sort((a, b) => a.d - b.d);
    }
  }
  // nothing on the TCS access road (private-ish, unsigned): the first limit starts after the exit STOP
  r.speed = r.speed.map(x => x.d < 100 ? { ...x, d: 100 } : x).filter((x, k, a) => !(a[k + 1] && a[k + 1].d <= x.d));
  r.speed = r.speed.filter((x, k, a) => k === 0 || x.v !== a[k - 1].v);

  // ---- clean up maneuvers: unnamed turns into the TCS at the end
  const arrive = r.steps[r.steps.length - 1];
  for (const s of r.steps) if (!s.name && !s.ref && s !== arrive && len - (s.d ?? 0) < 250) s.name = 'the TCS entrance';
  // road-audit corrections last, on the finished steps / labels / limits (so the snapping and de-duplication above cannot undo them);
  // the same function patches an existing routes.js: node tools/route-fixes.mjs --write
  applyRouteFixes(r, stepOverrides);
  const c = {}; out.forEach(l => c[l.kind] = (c[l.kind] || 0) + 1);
  console.log(r.id.padEnd(10), 'speed', r.speed.map(s => s.v).join('→'), '|', JSON.stringify(c));
}

// a vertex is "near a junction" if the route turns there by more than 25° within ±20 m (cheap proxy)
function nearJunction(r, i) {
  const a = r._xy[Math.max(0, i - 3)], b = r._xy[i], c = r._xy[Math.min(r._xy.length - 1, i + 3)];
  return angDiff(brg(a, b), brg(b, c)) > 25;
}

// short names: what you do at the TCS stop, then the gist
const NAMES = {
  'L-A1-N': 'A1 north → La Sarraz',
  'R-A1-S': 'Dizy village + A1 south',
  'L-N-A1-S': 'Route 9 to La Sarraz + A1 south',
  'L-A1-LSN': 'A1 to Crissier + Vufflens (long)',
  'R-COUNTRY': 'Villages, no motorway',
  'L-DAILLENS': 'Daillens & Lussery, no motorway',
  'L-TOWN': 'Short loop via Gollion',
  'L-N-CHAVORNAY': 'Eclépens, Orny, Chavornay + A1 south, La Sarraz',
  'L-E-GOUMOENS': 'A1 north + Penthéréaz, Goumoens, Bettens, Daillens',
  'L-S-CRISSIER': 'A1 to Crissier + Bussigny, Mex, Penthaz',
  'L-E-BOURNENS': 'Penthaz, Bournens, Bettens, Daillens (no motorway)',
};
for (const r of routes) { delete r._xy; delete r._cum; if (NAMES[r.id]) r.name = NAMES[r.id]; delete r.note; }
writeFileSync(here + 'routes.js', 'window.ROUTES = ' + JSON.stringify(routes) + ';\n');
console.log('wrote routes.js');
