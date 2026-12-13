// The world manager: keeps the baked 500 m tiles around the camera loaded (more of them in the direction of travel), has them
// built in a Web Worker (tile-worker.js; time-sliced on the main thread if a module worker cannot start), wraps the arrays in
// meshes, throws far tiles away again (geometries, textures, materials), and answers the height questions everything else asks:
//   hAt(x, z) ground · hRoad(x, z) road surface · surface(x, z) what a wheel stands on · inNear(x, z) is the detailed tile here loaded
// Where no tile is loaded the ground is the coarse terrain (100 m grid over the whole area, 400 m beyond), coloured by an 8 m
// land-use raster, so forests and villages are already "there" before their tile arrives.
import * as THREE from 'three';
import { TILE, tri, prepRoad, expandGraph, makeTile, makeQueries, drawLand } from './build.js';

export async function makeWorld({ scene, renderer, M, U, terrainMaterial, radius = 900, onLoad = () => {}, onUnload = () => {}, useWorker = true }) {
  const base = new URL('./', import.meta.url).href, G = expandGraph(await (await fetch(base + 'graph.json')).json()), F = G.far, MID = G.mid;
  const baked = new Set(G.tiles.map(t => t[0] + ',' + t[1])), has = (a, b) => baked.has(a + ',' + b);
  const mx1 = MID.x0 + (MID.nx - 1) * MID.step, mz1 = MID.z0 + (MID.nz - 1) * MID.step, inMid = (x, z) => x >= MID.x0 && x <= mx1 && z >= MID.z0 && z <= mz1;
  const coarse = (x, z) => inMid(x, z) ? tri(MID, x, z) : tri(F, x, z);
  const stats = { loaded: 0, disposed: 0, buildMs: [], failed: 0, worker: false };

  // ---- coarse terrain -----------------------------------------------------------------------------------------------------
  const add = (g, m, cast, recv, ro) => { const o = new THREE.Mesh(g, m); o.castShadow = !!cast; o.receiveShadow = !!recv; if (ro) o.renderOrder = ro; return o; };
  const gridGeo = (g, skip) => { const { x0, z0, step, nx, nz } = g, pos = new Float32Array(nx * nz * 3), idx = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) { const k = (j * nx + i) * 3; pos[k] = x0 + i * step; pos[k + 1] = g.h[j * nx + i]; pos[k + 2] = z0 + j * step; }
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { if (skip && skip(x0 + i * step, z0 + j * step, step)) continue; const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1; idx.push(a, c, b, b, c, d); }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx); geo.computeVertexNormals(); return geo; };
  // the far grid stops 13 km out, half-way up the Jura: its rim is eased down to the haze floor, so no cliff stands on the horizon
  const farDraw = { ...F, h: Float32Array.from(F.h, (h, k) => { const i = k % F.nx, j = (k - i) / F.nx, e = Math.min(i, j, F.nx - 1 - i, F.nz - 1 - j) * F.step, t = Math.min(1, e / 2400); return 370 + (h - 370) * t * t * (3 - 2 * t); }) };
  const farMesh = add(gridGeo(farDraw, (x, z, s) => x >= MID.x0 - 1 && x + s <= mx1 + 1 && z >= MID.z0 - 1 && z + s <= mz1 + 1), M.terrain, 0, 0); farMesh.frustumCulled = false; scene.add(farMesh);
  // the 100 m grid: cells under a tile that is on screen are left out (index rewritten in place when the set changes)
  const midGeo = gridGeo(MID), midIdx = new Uint32Array((MID.nx - 1) * (MID.nz - 1) * 6); midGeo.setIndex(new THREE.BufferAttribute(midIdx, 1)); midGeo.index.setUsage(THREE.DynamicDrawUsage);
  const midMesh = add(midGeo, M.terrain, 0, 1); midMesh.frustumCulled = false; scene.add(midMesh);
  const tiles = new Map(), kOf = (a, b) => (a + 512) * 2048 + b + 512;
  const rebuildMid = () => { let n = 0; const { nx, nz, x0, z0, step } = MID;
    for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) { const t = tiles.get(kOf(Math.floor((x0 + (i + .5) * step) / TILE), Math.floor((z0 + (j + .5) * step) / TILE))); if (t && t.group) continue; const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1; midIdx[n++] = a; midIdx[n++] = c; midIdx[n++] = b; midIdx[n++] = b; midIdx[n++] = c; midIdx[n++] = d; }
    midGeo.setDrawRange(0, n); midGeo.index.needsUpdate = true; };
  rebuildMid();
  // land use of the whole area at 8 m (classes -> the colours the detailed land picture uses)
  try { const buf = await (await fetch(base + 'land-far.bin')).arrayBuffer(), u8 = new Uint8Array(buf), nl = u8.indexOf(10), h = JSON.parse(new TextDecoder().decode(u8.subarray(0, nl))), R = u8.subarray(nl + 1), px = new Uint8Array(h.nx * h.nz * 4);
    const PAL = [null, '#7c9447', null, '#7f9a45', '#7a9645', '#8f8d86', '#a89f8a', '#62773a', '#4b5f2d', '#44657c'], FARM = ['#b8a55c', '#8ea04a', '#9a8a5a', '#a3ad55', '#c2b269', '#7f9647'], rgb = s => { const n = parseInt(s.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
    for (let i = 0; i < R.length; i++) { const v = R[i], c = v >= 10 ? rgb(FARM[v - 10]) : PAL[v] ? rgb(PAL[v]) : null; px[i * 4] = c ? c[0] : 124; px[i * 4 + 1] = c ? c[1] : 148; px[i * 4 + 2] = c ? c[2] : 71; px[i * 4 + 3] = c ? 255 : 0; }
    const t = new THREE.DataTexture(px, h.nx, h.nz); t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = 4; t.needsUpdate = true;
    U.tFar.value = t; U.uFarRect.value.set(h.x0, h.z0, h.nx * h.px, h.nz * h.px); } catch (e) { console.warn('world: no far land-use raster', e); }

  // ---- roads of the graph, prepared on demand (the traffic analysis reads them all) ----------------------------------------------
  let roadList = null; const roadOf = i => G.roads[i];
  const blds = []; for (let i = 0; i < G.blds.length; i += 2) blds.push({ cx: G.blds[i] / 10, cz: G.blds[i + 1] / 10 });

  // ---- building tiles ---------------------------------------------------------------------------------------------------------
  let worker = null, busy = false, cam = [0, 0], centre = [0, 0], lastAt = [1e9, 1e9, 0, 0];
  const rectDist = (t, p) => Math.hypot(Math.max(t.a * TILE - p[0], 0, p[0] - t.a * TILE - TILE), Math.max(t.b * TILE - p[1], 0, p[1] - t.b * TILE - TILE));
  const prio = t => Math.min(rectDist(t, cam), rectDist(t, centre) * .7);
  const built = (key, data) => { busy = false; const t = tiles.get(key); if (t && t.state === 'building') { t.data = data; t.state = 'built'; stats.buildMs.push(Math.round(data.ms)); } else if (data.bitmap) data.bitmap.close(); pump(); };
  const failed = (key, msg) => { busy = false; console.error('world: tile ' + key + ' failed: ' + msg); stats.failed++; const t = tiles.get(key); if (t) t.state = 'failed'; pump(); };
  function pump() { if (busy) return; let best = null, bp = 1e9; for (const t of tiles.values()) if (t.state === 'queued') { const p = prio(t); if (p < bp) { bp = p; best = t; } } if (!best) return;
    busy = true; best.state = 'building'; const url = `${base}tiles/${best.a}_${best.b}.bin`;
    if (worker) worker.postMessage({ type: 'tile', key: best.key, url });
    else setTimeout(() => makeTile(url, roadOf).then(([o]) => built(best.key, o), e => failed(best.key, String(e))), 0); }
  if (useWorker && typeof Worker !== 'undefined') try { worker = new Worker(new URL('./tile-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = e => { const m = e.data; if (m.type === 'tile') built(m.key, m.tile); else if (m.type === 'error') { if (m.key == null) { console.warn('world: tile worker could not start, building on the main thread: ' + m.message); worker.terminate(); worker = null; busy = false; for (const t of tiles.values()) if (t.state === 'building') t.state = 'queued'; pump(); } else failed(m.key, m.message); } else if (m.type === 'ready') stats.worker = true; };
    worker.onerror = e => { console.warn('world: tile worker failed (' + (e.message || 'load error') + '), building on the main thread'); try { worker.terminate(); } catch {} worker = null; busy = false; for (const t of tiles.values()) if (t.state === 'building') t.state = 'queued'; pump(); };
    worker.postMessage({ type: 'init', graph: base + 'graph.json' }); } catch (e) { console.warn('world: no worker', e); worker = null; }

  const geo = (d, extra) => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(d.position, 3)); if (d.normal) g.setAttribute('normal', new THREE.BufferAttribute(d.normal, 3)); if (d.color) g.setAttribute('color', new THREE.BufferAttribute(d.color, 3));
    for (const [k, n] of extra || []) g.setAttribute(k, new THREE.BufferAttribute(d[k], n)); if (d.index) g.setIndex(new THREE.BufferAttribute(d.index, 1)); g.computeBoundingSphere(); return g; };
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  function show(t) { const d = t.data, grp = new THREE.Group(); grp.name = 'tile ' + t.a + ',' + t.b; t.data = null;
    let tex; if (d.bitmap) { tex = new THREE.Texture(d.bitmap); tex.flipY = false; } else { const cv = document.createElement('canvas'); cv.width = cv.height = TILE * 2; drawLand(cv.getContext('2d'), d.land); tex = new THREE.CanvasTexture(cv); tex.flipY = false; }
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = maxAniso; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.needsUpdate = true; t.tex = tex; t.bitmap = d.bitmap || null;
    const nb = d.q.nb; t.mat = terrainMaterial(tex, new THREE.Vector4(t.a * TILE, t.b * TILE, TILE, TILE), new THREE.Vector4(nb >> 3 & 1 ? 0 : 1, nb >> 1 & 1 ? 0 : 1, nb >> 4 & 1 ? 0 : 1, nb >> 6 & 1 ? 0 : 1));
    grp.add(add(geo(d.terrain), t.mat, 0, 1));
    if (d.roads.position.length) grp.add(add(geo(d.roads), M.road, 0, 1, 1)); if (d.marks.position.length) grp.add(add(geo(d.marks), M.mark, 0, 1, 2)); if (d.walks.position.length) grp.add(add(geo(d.walks), M.walk, 1, 1));
    if (d.walls.position.length) grp.add(add(geo(d.walls, [['aF', 4], ['aS', 2]]), M.wall, 1, 1)); if (d.roofs.position.length) grp.add(add(geo(d.roofs, [['uv', 2]]), M.roof, 1, 1)); if (d.hedges.position.length) grp.add(add(geo(d.hedges), M.hedge, 1, 1));
    t.fn = makeQueries(d); t.q = d.q; t.hasDeck = d.q.QI.sfl.some(f => f & 1); t.stats = d.stats; t.ms = d.ms; t.aux = d.aux; t.x0 = d.x0; t.z0 = d.z0; t.group = grp; t.state = 'shown'; scene.add(grp); stats.loaded++; last = null;
    const tr = []; for (let i = 0; i < d.trees.length; i += 6) tr.push({ x: d.trees[i], y: d.trees[i + 1], z: d.trees[i + 2], s: d.trees[i + 3], t: d.trees[i + 4], r: d.trees[i + 5] }); t.trees = tr;
    rebuildMid(); try { onLoad(t); } catch (e) { console.error(e); } }
  function drop(t) { tiles.delete(t.key); last = null; if (t.data && t.data.bitmap) t.data.bitmap.close(); if (!t.group) return;
    try { onUnload(t); } catch (e) { console.error(e); }
    scene.remove(t.group); t.group.traverse(o => { if (o.geometry) o.geometry.dispose(); }); t.mat.dispose(); t.tex.dispose(); if (t.bitmap) t.bitmap.close(); t.group = null; t.fn = null; t.q = null; stats.disposed++; rebuildMid(); }

  // ---- which tiles: everything within `radius` of a point a little ahead of the camera, and a smaller ring around the camera itself ----
  let R = radius, settled = false;
  function update(x, z, dx = 0, dz = 0, force) {
    { const urgent = !nearDone(); for (const t of tiles.values()) if (t.state === 'built') { show(t); if (!urgent) break; } }   // one tile becomes meshes per frame; all that are ready when the ground under the camera is still missing (start, jumps)
    if (!force && Math.hypot(x - lastAt[0], z - lastAt[1]) < 15 && Math.abs(dx - lastAt[2]) + Math.abs(dz - lastAt[3]) < .25) { settled = nearDone(); return; }
    lastAt = [x, z, dx, dz]; cam = [x, z]; centre = [x + dx * R * .4, z + dz * R * .4]; const Rc = R * .6;
    for (let a = Math.floor((Math.min(x, centre[0]) - R) / TILE); a <= Math.floor((Math.max(x, centre[0]) + R) / TILE); a++) for (let b = Math.floor((Math.min(z, centre[1]) - R) / TILE); b <= Math.floor((Math.max(z, centre[1]) + R) / TILE); b++) { if (!has(a, b)) continue; const k = kOf(a, b); if (tiles.has(k)) continue; const t = { key: k, a, b, state: 'queued' }; if (rectDist(t, centre) < R || rectDist(t, cam) < Rc) tiles.set(k, t); }
    for (const t of [...tiles.values()]) if (rectDist(t, centre) > R + 260 && rectDist(t, cam) > Rc + 260 && t.state !== 'building') drop(t);
    pump(); settled = nearDone(); }
  const nearDone = all => { for (const t of tiles.values()) if (t.state !== 'shown' && t.state !== 'failed' && (all || rectDist(t, cam) < 320)) return false; return true; };
  // wait until the tiles around a point are on screen (start-up, jumps); all: every wanted tile, not only the nearest ring
  const ready = async (x, z, dx = 0, dz = 0, all = false, ms = 90000) => { const t0 = performance.now(); update(x, z, dx, dz, true); while (!nearDone(all) && performance.now() - t0 < ms) { await new Promise(r => setTimeout(r, 20)); update(x, z, dx, dz, true); } };

  // ---- heights ------------------------------------------------------------------------------------------------------------------
  let last = null; const tileAt = (x, z) => { const a = Math.floor(x / TILE), b = Math.floor(z / TILE); if (last && last.a === a && last.b === b) return last; const t = tiles.get(kOf(a, b)); return t && t.fn ? (last = t) : null; };
  const W = { TILE, G, tiles, stats, roadOf: i => prepRoad(G.roads[i]), baked: has, coarse, tileAt, update, ready, get settled() { return settled; }, get idle() { return nearDone(true); }, get radius() { return R; }, set radius(v) { R = v; lastAt[0] = 1e9; },
    hAt: (x, z) => { const t = tileAt(x, z); return t ? t.fn.hAt(x, z) : coarse(x, z); },
    hRoad: (x, z, deck) => { const t = tileAt(x, z); return t ? t.fn.hRoad(x, z, deck) : coarse(x, z); },
    surface: (x, z, deck) => { const t = tileAt(x, z); return t ? t.fn.surface(x, z, deck) : undefined; },
    inNear: (x, z) => !!tileAt(x, z),
    get roadList() { if (!roadList) roadList = G.roads.map(prepRoad).filter(r => !r.skip); return roadList; }, blds,
    get shown() { let n = 0; for (const t of tiles.values()) if (t.group) n++; return n; },
    get rect() { return [MID.x0, MID.z0, mx1 - MID.x0, mz1 - MID.z0]; } };
  return W;
}
