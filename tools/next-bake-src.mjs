// Data sources for tools/next-bake-tiles.mjs: the routes, swisstopo swissALTI3D (2 m) heights and OpenStreetMap (Overpass).
// Everything downloaded is cached under tools/.cache/ (outside the served 3d/ tree), so a re-bake needs no network.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';

export const ROOT = new URL('..', import.meta.url).pathname, CACHE = ROOT + 'tools/.cache/';
const UA = { 'User-Agent': 'route-practice-tool' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
for (const d of ['', 'alti/', 'osm/']) mkdirSync(CACHE + d, { recursive: true });

// WGS84 -> LV95 (swisstopo approximate formulas, ~1 m): the same formula the runtime (cesium-shim.js) uses
export const lv95 = (lon, lat) => { const p = (lat * 3600 - 169028.66) / 10000, l = (lon * 3600 - 26782.5) / 10000;
  return [2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l * l * l,
          1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p * p * p]; };
export const lonlat = (E, N) => { let lon = 6.51, lat = 46.6; for (let i = 0; i < 8; i++) { const p = lv95(lon, lat); lon += (E - p[0]) / 76500; lat += (N - p[1]) / 111200; } return [lon, lat]; };
export const loadRoutes = () => (new Function('window', readFileSync(ROOT + 'routes.js', 'utf8') + ';return window.ROUTES'))({});

// ---- swissALTI3D ---------------------------------------------------------------------------------------------------
// 1 km tiles of 500 x 500 cells (2 m), cell centres at odd metres, first row = north. Cached as raw Float32 (tools/.cache/alti/E-N.f32).
function unzipFirst(buf) {   // the single file inside a zip archive
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--; if (e < 0) throw new Error('not a zip');
  const cd = buf.readUInt32LE(e + 16), csize = buf.readUInt32LE(cd + 20), lho = buf.readUInt32LE(cd + 42), method = buf.readUInt16LE(cd + 10);
  const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28), data = buf.subarray(start, start + csize);
  return method === 0 ? data : inflateRawSync(data); }
async function get(url, tries = 4) { for (let t = 0; t < tries; t++) { try { const r = await fetch(url, { headers: UA }); if (r.ok) return r; console.warn(url, r.status); } catch (e) { console.warn(url, e.message); } await sleep(1500 * (t + 1)); } throw new Error('failed: ' + url); }
export async function loadAlti(E0, N0, E1, N1) {   // LV95 rectangle -> sampler h(E, N) (bilinear on the 2 m cells; NaN where there is no data)
  const want = []; for (let e = Math.floor(E0 / 1000); e <= Math.floor(E1 / 1000); e++) for (let n = Math.floor(N0 / 1000); n <= Math.floor(N1 / 1000); n++) want.push(e + '-' + n);
  const miss = want.filter(k => !existsSync(CACHE + 'alti/' + k + '.f32'));
  if (miss.length) { console.log(`swissALTI3D: ${miss.length} of ${want.length} km tiles to download…`);
    const a = lonlat(E0, N0), b = lonlat(E1, N1), href = new Map(); let url = `https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items?limit=100&bbox=${(a[0] - .002).toFixed(5)},${(a[1] - .002).toFixed(5)},${(b[0] + .002).toFixed(5)},${(b[1] + .002).toFixed(5)}`;
    while (url) { const j = await (await get(url)).json();
      for (const f of j.features) { const m = /swissalti3d_(\d{4})_(\d+-\d+)$/.exec(f.id); if (!m) continue; const as = Object.values(f.assets).find(x => /_2_2056_5728\.xyz\.zip$/.test(x.href)); if (as && (!href.has(m[2]) || href.get(m[2])[0] < +m[1])) href.set(m[2], [+m[1], as.href]); }
      url = (j.links.find(l => l.rel === 'next') || {}).href; await sleep(150); }
    let done = 0; const q = miss.slice();
    await Promise.all(Array.from({ length: 3 }, async () => { while (q.length) { const k = q.shift(), h = href.get(k); if (!h) { console.warn('  no swissALTI3D tile for', k); continue; }
      const txt = unzipFirst(Buffer.from(await (await get(h[1])).arrayBuffer())).toString('latin1'), [ke, kn] = k.split('-').map(Number), f = new Float32Array(250000).fill(NaN);
      let p = txt.indexOf('\n') + 1; while (p < txt.length) { const q2 = txt.indexOf('\n', p), ln = txt.slice(p, q2 < 0 ? txt.length : q2); p = q2 < 0 ? txt.length : q2 + 1; const s1 = ln.indexOf(' '), s2 = ln.indexOf(' ', s1 + 1); if (s2 < 0) continue;
        const ix = (+ln.slice(0, s1) - ke * 1000 - 1) / 2, iy = (kn * 1000 + 999 - +ln.slice(s1 + 1, s2)) / 2; if (ix >= 0 && ix < 500 && iy >= 0 && iy < 500) f[iy * 500 + ix] = +ln.slice(s2 + 1); }
      writeFileSync(CACHE + 'alti/' + k + '.f32', Buffer.from(f.buffer)); if (++done % 10 === 0) console.log(`  ${done}/${miss.length}`); await sleep(100); } })); }
  const T = new Map(); for (const k of want) if (existsSync(CACHE + 'alti/' + k + '.f32')) { const b = readFileSync(CACHE + 'alti/' + k + '.f32'); T.set(k, new Float32Array(b.buffer, b.byteOffset, 250000)); }
  const cell = (ix, iy) => { const ke = Math.floor(ix / 500), kn = Math.floor(iy / 500), t = T.get(ke + '-' + kn); return t ? t[(499 - (iy - kn * 500)) * 500 + ix - ke * 500] : NaN; };   // ix, iy: global 2 m cell indices (east, north)
  return (E, N) => { const fx = (E - 1) / 2, fy = (N - 1) / 2, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy, a = cell(ix, iy), b = cell(ix + 1, iy), c = cell(ix, iy + 1), d = cell(ix + 1, iy + 1);
    if (a !== a || b !== b || c !== c || d !== d) { const L = [a, b, c, d].filter(x => x === x); return L.length ? L.reduce((s, x) => s + x, 0) / L.length : NaN; }
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v; };
}

// ---- the coarse far grid (400 m, ±13 km): swisstopo profile service, one request per row; fetched once ------------------
export async function loadFar(OX, ON) {
  const f = CACHE + `far-${OX}-${ON}.json`; if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const old = ROOT + '3d/next/world.json'; if (existsSync(old)) { const W = JSON.parse(readFileSync(old, 'utf8')); if (W.far && W.origin && W.origin.E === OX && W.origin.N === ON) { writeFileSync(f, JSON.stringify(W.far)); return W.far; } }
  console.log('far grid (400 m): swisstopo profile service…'); const FAR = 13000, step = 400, e0 = OX - FAR, n1 = ON + FAR, nx = 2 * FAR / step + 1, h = [];
  for (let j = 0; j < nx; j++) { const n = n1 - j * step, geom = JSON.stringify({ type: 'LineString', coordinates: [[e0, n], [e0 + (nx - 1) * step, n]] });
    const js = await (await get(`https://api3.geo.admin.ch/rest/services/profile.json?sr=2056&nb_points=${nx}&geom=${encodeURIComponent(geom)}`)).json(), L = (nx - 1) * step;
    for (let i = 0, k = 0; i < nx; i++) { const d = L * i / (nx - 1); while (k < js.length - 2 && js[k + 1].dist < d) k++; const a = js[k], b = js[Math.min(k + 1, js.length - 1)], t = b.dist > a.dist ? Math.min(1, Math.max(0, (d - a.dist) / (b.dist - a.dist))) : 0, ha = a.alts.COMB ?? a.alts.DTM2 ?? a.alts.DTM25, hb = b.alts.COMB ?? b.alts.DTM2 ?? b.alts.DTM25; h.push(+(ha + (hb - ha) * t).toFixed(2)); }
    await sleep(120); }
  const far = { x0: -FAR, z0: -FAR, step, nx, nz: nx, h }; writeFileSync(f, JSON.stringify(far)); return far;
}

// ---- OpenStreetMap ---------------------------------------------------------------------------------------------------
// One query per latitude band (same tag selection as the first prototype), raw answers cached by query text.
export async function loadOsm(lon0, lat0, lon1, lat1, bands = 4) {
  const seen = new Set(), E = [];
  for (let b = 0; b < bands; b++) { const s = lat0 + (lat1 - lat0) * b / bands, n = lat0 + (lat1 - lat0) * (b + 1) / bands, BB = `${s.toFixed(5)},${lon0.toFixed(5)},${n.toFixed(5)},${lon1.toFixed(5)}`;
    const q = `[out:json][timeout:240][maxsize:1073741824];(
 way["building"](${BB}); relation["building"](${BB});
 way["highway"](${BB});
 way["landuse"](${BB}); way["natural"~"^(wood|scrub|water|tree_row|grassland)$"](${BB}); way["leisure"~"^(park|pitch|garden|playground)$"](${BB});
 way["amenity"="parking"](${BB}); way["barrier"~"^(hedge|wall|retaining_wall|fence)$"](${BB});
 node["natural"="tree"](${BB}); node["highway"](${BB}); node["traffic_calming"](${BB}); node["traffic_sign"](${BB}); node["railway"="level_crossing"](${BB});
 node["barrier"~"^(bollard|gate|lift_gate|block)$"](${BB}); node["noexit"](${BB}); node["amenity"~"^(school|kindergarten|hospital|fire_station|parking_entrance)$"](${BB});
 way["amenity"~"^(school|kindergarten|hospital|fire_station)$"](${BB}); way["railway"~"^(rail|narrow_gauge)$"](${BB});
 relation["type"="restriction"](${BB});
);out geom;`;
    const f = CACHE + 'osm/' + createHash('sha1').update(q).digest('hex').slice(0, 16) + '.json'; let txt;
    if (existsSync(f)) txt = readFileSync(f, 'utf8');
    else { console.log(`overpass: band ${b + 1}/${bands} ${BB}…`);
      for (const host of ['https://overpass.osm.ch', 'https://overpass.private.coffee']) { try {
        const res = await fetch(host + '/api/interpreter', { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q) });
        if (res.ok) { const t = await res.text(); if (t.trimStart()[0] === '{' && /"elements"/.test(t.slice(0, 2000)) && !/"remark": "runtime error/.test(t.slice(-600))) { txt = t; break; } console.warn(host, 'bad answer', t.slice(-300)); } else console.warn(host, res.status); } catch (e) { console.warn(host, e.message); } await sleep(5000); }
      if (!txt) throw new Error('overpass failed'); writeFileSync(f, txt); await sleep(3000); }
    for (const e of JSON.parse(txt).elements) { const k = e.type[0] + e.id; if (!seen.has(k)) { seen.add(k); E.push(e); } }
    // second query (added later, so the first one's cache stays valid): land-use multipolygon RELATIONS (woods, farmland, residential areas and
    // water are often mapped that way) and the shops / restaurants that become shopfronts. Without network and without cache it is skipped with a warning.
    const q2 = `[out:json][timeout:240][maxsize:1073741824];(
 relation["type"="multipolygon"]["landuse"](${BB}); relation["type"="multipolygon"]["natural"~"^(wood|scrub|water|grassland)$"](${BB}); relation["type"="multipolygon"]["leisure"~"^(park|pitch|garden|playground)$"](${BB}); relation["type"="multipolygon"]["amenity"="parking"](${BB});
 node["shop"](${BB}); node["amenity"~"^(restaurant|cafe|bar|pub|bank|pharmacy|post_office|fast_food|townhall|fuel|library)$"](${BB});
);out geom;`;
    const f2 = CACHE + 'osm/x' + createHash('sha1').update(q2).digest('hex').slice(0, 15) + '.json'; let t2;
    if (existsSync(f2)) t2 = readFileSync(f2, 'utf8');
    else { console.log(`overpass (relations, shops): band ${b + 1}/${bands} ${BB}…`);
      for (const host of ['https://overpass.osm.ch', 'https://overpass.private.coffee', 'https://overpass-api.de']) { try {
        const res = await fetch(host + '/api/interpreter', { method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(q2) });
        if (res.ok) { const t = await res.text(); if (t.trimStart()[0] === '{' && /"elements"/.test(t.slice(0, 2000)) && !/"remark": "runtime error/.test(t.slice(-600))) { t2 = t; break; } console.warn(host, 'bad answer', t.slice(-300)); } else console.warn(host, res.status); } catch (e) { console.warn(host, e.message); } await sleep(5000); }
      if (t2) { writeFileSync(f2, t2); await sleep(3000); } else console.warn('  no answer: land-use relations and shops are missing for this band'); }
    if (t2) for (const e of JSON.parse(t2).elements) { const k = e.type[0] + e.id; if (!seen.has(k)) { seen.add(k); E.push(e); } } }
  return E;
}
