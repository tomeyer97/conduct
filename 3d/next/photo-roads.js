// The real road, painted on the drawn one: the swisstopo aerial photo (SWISSIMAGE, 10 cm per pixel) on the carriageways, so the paint
// the learner will meet is there to read: STOP lines, give-way teeth, lane arrows, yellow zebras — or nothing at all (priorité de droite).
//
//   source      https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/{z}/{col}/{row}.jpeg — the Swiss grid (LV95),
//               which is the grid the world is built in (local x = E - origin.E, z = origin.N - N), so a tile is an axis-aligned square of the
//               world and nothing is reprojected. Tile matrix set 2056_28: top-left corner E 2 420 000 / N 1 350 000, 256 px tiles, rows count
//               southwards; z 28 = 0.1 m per pixel, 27 = 0.25 m, 26 = 0.5 m. Public, CORS, no key; "© swisstopo" is shown while the photo is on.
//   cache       a clipmap: three square windows of N x N tiles that follow the car (a little ahead of it), one per zoom level. By graphics
//               quality (N per level, see NQ): Ultra 8/8/6 = 0.1 m within 89 m, 0.25 m within 223 m, 0.5 m within 319 m (57 MB of texture);
//               High 6/6/6 = 63 / 159 / 319 m (38 MB); Medium 4/6/6 = 38 / 159 / 319 m (31 MB); Low 4/4/4 = 38 / 95 / 191 m (17 MB).
//               Each window is ONE texture used as a torus (tile (c, r) lives in slot (c mod N, r mod N)), so driving on only uploads the
//               tiles that enter; nothing is moved or re-uploaded and memory is fixed: three textures, whatever the distance driven.
//               Chosen over one atlas per 500 m world tile because resolution must follow the CAR (10 cm near, coarser far), not the tile:
//               a 500 m tile at 10 cm would be 5000 px square. JPEGs are decoded off the main thread (createImageBitmap), their own five mip
//               levels are made the same way, and a few tiles per frame are copied into the texture (texSubImage2D, time-boxed).
//               The alpha channel of the texture says "this spot is loaded": the shader falls through to the next coarser level, and
//               finally to the procedural asphalt, wherever it is 0. Network: only tiles with a way of the road graph in or beside them
//               are asked for; at most 8 requests at a time, nearest first, coarse before fine; a request whose tile left the window is
//               aborted; no cookies, no referrer; what left the window is re-read from the browser's HTTP cache (the server allows 1 h).
//   drawn on    road ribbons of every kind (M.road), the tops of pavements / kerb strips / roundabout islands (M.walk, upward faces only),
//               and the ground within ~2-6 m of a carriageway and on car parks (terrain; a camera-following mask drawn from the road graph
//               says where) — the drawn ribbon has a guessed width, the real road is often wider or narrower and its junction mouths
//               flare: with the strip the real edge, kerb and mouth show where they are. Fields, gardens and houses stay procedural.
//   paint       the inferred markings (build.js: centre / edge lines, zebras, mini-roundabout discs; signs3d.js: stop lines, teeth, STOP)
//               are not drawn where the photo covers the road (per pixel: they come back where it is off, not loaded yet, or rejected).
//   levels      a vertical photo shows the TOP level: under a bridge deck it shows the deck, over a tunnel the field above. The mask
//               also carries a ceiling height there; a surface below it keeps its procedural look (within the mask, ~200 m).
//   look        the photo is used as albedo (scene light, shadows, wet roads and night still work on top); it is darkened to the level
//               of the procedural asphalt with a little more contrast so paint stays bright. Tree crowns over a carriageway (clearly
//               green pixels) are not painted on it. Cars and shadows that were there on the day of the flight remain.
//   alignment   see SHIFT below.
//   controls    F4 toggles (default on, remembered in localStorage '3d:photo'); ?photo=0 / 1 forces it for this visit; ?photo=all paints
//               the whole ground near the car, like the old Cesium view. window.PHOTO: state and counters for the console / tests.
// Coexists with shim-weather.js in either install order: both chain onBeforeCompile; this file adds a #define (part of the program key)
// instead of touching customProgramCacheKey, which the weather extension reads to recognise the materials.

const TMS = { E0: 2420000, N0: 1350000, px: 256 }, URL_T = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/2056/';
const ZOOMS = [[28, .1], [27, .25], [26, .5]], MIPS = 6, MAX_REQ = 8;
const NQ = [[4, 4, 4], [4, 6, 6], [6, 6, 6], [8, 8, 6]];   // tiles across each level's window, by graphics quality 0..3
// Where the photo's road lies relative to the drawn one, metres east / south. The geometry is baked with swisstopo's approximate
// WGS84 -> LV95 formula; against the rigorous projection that formula is off by only 3-6 cm around Cossonay (checked on a grid over the
// area), so there is no projection error to undo. What remains is how well each OSM way was traced: measured on painted centre lines
// against drawn centrelines (see the report), a constant of a few decimetres with a per-road scatter that is larger than it.
const SHIFT = [-.15, -.1];

const DECL = `
#ifdef PHOTO_ROADS
uniform sampler2D tPh0, tPh1, tPh2, tPhM; uniform vec4 uPhL0, uPhL1, uPhL2, uPhC0, uPhC1, uPhC2, uPhM, uPhK, uPhT, uPhG;
void phLvl(sampler2D t, vec4 L, vec4 C, vec2 p, vec2 gx, vec2 gy, inout float need, inout vec3 acc) { float d = distance(p, C.xy);
  if (need > .004 && d < L.w) { vec2 uv = (p - L.xy) * L.z, tg = gx * L.z, th = gy * L.z, q = uv * C.w - .5, f = fract(q);
    float mag = clamp(2. - 2.5 * max(length(tg), length(th)) * C.w, 0., 1.) * uPhT.w;   // a texel covers several pixels: steeper interpolation between texels, so a 15 cm line keeps an edge
    uv = (q - f + mix(f, smoothstep(0., 1., f), mag) + .5) / C.w; vec4 s = textureGrad(t, uv, tg, th); float w = 1. - smoothstep(C.z, L.w, d); acc += need * w * s.rgb; need *= 1. - w * s.a; } }
#endif`;
// PHOTO_ROADS: 0 road ribbon, 1 inferred paint, 2 pavement / kerb / island, 3 terrain
const CODE = `
#ifdef PHOTO_ROADS
if (uPhK.x > .002) { float phGate = uPhK.x;
  // the cheap questions first (one mask lookup, no mip chain): is this surface under a deck, is this ground near a road at all, does this face look up
  vec2 phm = (vWp.xz - uPhM.xy) * uPhM.z; float phIn = step(0., min(min(phm.x, phm.y), 1. - max(phm.x, phm.y))); vec4 phk = texture2D(tPhM, phm) * phIn;
  if (phk.g > .35 && vWp.y < uPhM.w + phk.b / phk.g * 96.) phGate = 0.;   // below a bridge deck / in a tunnel: the photo shows the level above
  #if PHOTO_ROADS == 3
    phGate *= mix(smoothstep(.12, .8, phk.r) * (1. - smoothstep(.8, 1., distance(vWp.xz, uPhM.xy + .5 / uPhM.z) * uPhM.z * 2.08)), 1., uPhK.w);
  #elif PHOTO_ROADS == 2
    phGate *= smoothstep(.7, .9, dot(normalize(vNormal), normalize((viewMatrix * vec4(0., 1., 0., 0.)).xyz)));
  #endif
  vec2 php = vWp.xz + uPhK.yz, phx = dFdx(php), phy = dFdy(php);
  if (phGate > .004) { float phNeed = 1.; vec3 phAcc = vec3(0.);
    phLvl(tPh0, uPhL0, uPhC0, php, phx, phy, phNeed, phAcc); phLvl(tPh1, uPhL1, uPhC1, php, phx, phy, phNeed, phAcc); phLvl(tPh2, uPhL2, uPhC2, php, phx, phy, phNeed, phAcc);
    float phCov = (1. - phNeed) * phGate; vec3 ph = phAcc / max(1. - phNeed, .004);
    // the shadows of the day of the flight: where the photo is dark over metres (the coarsest level, blurred to ~6 m), lift it towards the brightness of sunlit asphalt;
    // a painted line is far narrower than that blur, so it keeps its contrast, also inside a shadow. The scene's own sun then casts today's shadows on top.
    { vec4 phb = textureLod(tPh2, (php - uPhL2.xy) * uPhL2.z, 3.); if (phb.a > .6 && distance(php, uPhC2.xy) < uPhL2.w) ph *= pow(clamp(uPhG.z / max(dot(phb.rgb, vec3(.3333)) / phb.a, .012), 1., 9.), uPhG.w); }
    #if PHOTO_ROADS == 3
      diffuseColor.rgb = mix(diffuseColor.rgb, ph * uPhG.x * (1. + uPhG.y * dot(ph, vec3(.3333))), phCov);
    #else
      #if PHOTO_ROADS < 2
        phCov *= 1. - uPhT.z * smoothstep(.1, .22, (2. * ph.g - ph.r - ph.b) / (ph.r + ph.g + ph.b + .01)) * smoothstep(-.02, .03, (ph.g - ph.r) / (ph.g + ph.r + .01));   // a tree crown over the road
      #endif
      #if PHOTO_ROADS == 1
        if (phCov > .5) discard;
      #else
        diffuseColor.rgb = mix(diffuseColor.rgb, ph * uPhT.x * (1. + uPhT.y * dot(ph, vec3(.3333))), phCov);
      #endif
    #endif
  } }
#endif`;

export async function install(api) {
  const { THREE, scene, camera, renderer, world } = api, gl = renderer.getContext(), Q = new URLSearchParams(location.search);
  if (!renderer.capabilities.isWebGL2 || typeof createImageBitmap !== 'function') { console.info('photo-roads: needs WebGL 2 and createImageBitmap, skipped'); return; }
  const O = world.G.origin, AX = O.E - TMS.E0, AZ = TMS.N0 - O.N;   // local x, z -> metres east / south of the tile matrix's top-left corner
  const store = { get() { try { const v = localStorage.getItem('3d:photo'); return v == null ? null : v !== '0'; } catch { return null; } }, set(v) { try { localStorage.setItem('3d:photo', v ? '1' : '0'); } catch {} } };
  const qp = Q.get('photo'), ALL = qp === 'all';
  let on = qp != null ? qp !== '0' : (store.get() ?? true), ease = 0, levels = null, curQ = -1;
  const stats = { requests: 0, bytes: 0, uploaded: 0, aborted: 0, failed: 0, cleared: 0, inflight: 0, maxInflight: 0, uploadMs: 0, maskMs: 0, masks: 0 };

  // ---- uniforms (shared by every patched material) ---------------------------------------------------------------------------
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
  const V4 = () => ({ value: new THREE.Vector4() });
  const PU = { tPh0: { value: blank }, tPh1: { value: blank }, tPh2: { value: blank }, tPhM: { value: blank }, uPhL0: V4(), uPhL1: V4(), uPhL2: V4(), uPhC0: V4(), uPhC1: V4(), uPhC2: V4(), uPhM: V4(),
    uPhK: { value: new THREE.Vector4(0, SHIFT[0], SHIFT[1], ALL ? 1 : 0) }, uPhT: { value: new THREE.Vector4(.52, .62, 1, 1) }, uPhG: { value: new THREE.Vector4(.78, .2, .2, .6) } };   // uPhT: gain, contrast, tree-crown rejection, sharper magnification (hard surfaces); uPhG: gain, contrast (ground), shadow lift: level it lifts to, strength

  // ---- materials: found by program key as tiles (and their sign markings) arrive ------------------------------------------------
  const KIND = { road: 0, mark: 1, signs3dmark: 1, walk: 2, terrain: 3 }, seen = new WeakSet(); let patched = 0;
  function patch(m) { if (!m || m.userData.photoRoads !== undefined || !m.isMeshStandardMaterial || !m.customProgramCacheKey || !m.onBeforeCompile) return;
    let key; try { key = String(m.customProgramCacheKey()).replace(/-wx$/, ''); } catch { return; } const kind = KIND[key]; if (kind === undefined) return;
    const prev = m.onBeforeCompile; m.userData.photoRoads = kind; m.defines = { ...(m.defines || {}), PHOTO_ROADS: kind };
    m.onBeforeCompile = function (sh, r) { prev.call(this, sh, r); Object.assign(sh.uniforms, PU);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + DECL).replace('#include <alphamap_fragment>', CODE + '\n#include <alphamap_fragment>'); };
    m.needsUpdate = true; patched++; }
  function scan() { for (const o of scene.children) { if (seen.has(o)) continue; const tile = o.isGroup && o.name.startsWith('tile '); if (!tile && o.name !== 'sign-markings') continue; seen.add(o);
      if (tile) for (const c of o.children) patch(c.material); else patch(o.material); } }

  // ---- one zoom level: a torus texture of N x N tiles ------------------------------------------------------------------------------
  const zeros = []; for (let m = 0; m < MIPS; m++) zeros.push(new Uint8Array((TMS.px >> m) ** 2 * 4));
  const aniso = renderer.extensions.get('EXT_texture_filter_anisotropic');
  const bind = L => renderer.state.bindTexture(gl.TEXTURE_2D, L.gl);
  function makeLevel(i, N) { const [z, res] = ZOOMS[i], W = TMS.px * N, t = gl.createTexture(), tex = new THREE.Texture(), L = { i, z, res, N, W, tile: TMS.px * res, size: W * res, gl: t, tex,
      own: new Float64Array(N * N).fill(-1), ent: new Array(N * N).fill(null), filled: new Uint8Array(N * N), R: (N / 2 - .5) * TMS.px * res - .5, cx: 0, cz: 0 };
    renderer.state.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, MIPS, gl.SRGB8_ALPHA8, W, W);   // zero-filled: alpha 0 = nothing loaded
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min([4, 8, 16, 16][Math.max(0, Math.min(3, curQ | 0))], renderer.capabilities.getMaxAnisotropy()));   // the road is seen at a grazing angle: without this the far paint smears renderer.state.unbindTexture();
    const p = renderer.properties.get(tex); p.__webglTexture = t; p.__webglInit = true;   // three only binds it (version stays 0): the pixels are written here
    return L; }
  const cancel = e => { if (!e || e.dead) return; e.dead = true; if (e.state === 'loading') { stats.aborted++; try { e.ctrl.abort(); } catch {} } if (e.bm) { for (const b of e.bm) b.close(); e.bm = null; } };
  function dropLevels() { if (!levels) return; for (const L of levels) { for (const e of L.ent) cancel(e); gl.deleteTexture(L.gl); renderer.properties.remove(L.tex); } levels = null; uploads.length = 0; for (const k of ['tPh0', 'tPh1', 'tPh2']) PU[k].value = blank; }
  function makeLevels() { dropLevels(); curQ = api.quality; const N = NQ[Math.max(0, Math.min(3, curQ | 0))]; levels = ZOOMS.map((_, i) => makeLevel(i, N[i])); levels.forEach((L, i) => { PU['tPh' + i].value = L.tex; }); }
  const texBytes = () => levels ? levels.reduce((s, L) => { let b = 0; for (let m = 0; m < MIPS; m++) b += (L.W >> m) ** 2 * 4; return s + b; }, 0) : 0;

  // tiles nobody will look at are never asked for: only those with a way of the road graph in them or within 12 m (the ribbon, its strip of ground)
  const occ = ZOOMS.map(() => new Set()); if (!ALL) { const RAD = 12; for (const r of world.G.roads) { const P = r.p; for (let i = 0; i < P.length - 1; i++) { const a = P[i], b = P[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
      for (let k = i ? 1 : 0; k <= n; k++) { const x = a[0] + (b[0] - a[0]) * k / n + AX, z = a[1] + (b[1] - a[1]) * k / n + AZ; ZOOMS.forEach((zr, li) => { const T = TMS.px * zr[1]; for (let c = Math.floor((x - RAD) / T); c <= Math.floor((x + RAD) / T); c++) for (let q = Math.floor((z - RAD) / T); q <= Math.floor((z + RAD) / T); q++) occ[li].add(c * 32768 + q); }); } } } }
  // the window of a level follows its centre; a slot that changes hands is emptied at once (its old picture must not show at the new place)
  const mod = (a, n) => ((a % n) + n) % n, now = () => performance.now();
  function clearSlot(L, s) { const x = (s % L.N) * TMS.px, y = Math.floor(s / L.N) * TMS.px; bind(L); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (let m = 0; m < MIPS; m++) gl.texSubImage2D(gl.TEXTURE_2D, m, x >> m, y >> m, TMS.px >> m, TMS.px >> m, gl.RGBA, gl.UNSIGNED_BYTE, zeros[m]); L.filled[s] = 0; stats.cleared++; }
  function track(L, x, z) { L.cx = x; L.cz = z; const N = L.N, T = L.tile, ax = x + AX, az = z + AZ, c0 = Math.round(ax / T - N / 2), r0 = Math.round(az / T - N / 2), t = now();
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const c = c0 + i, r = r0 + j, s = mod(c, N) + N * mod(r, N), key = c * 32768 + r;
      if (L.own[s] !== key) { cancel(L.ent[s]); L.ent[s] = null; L.own[s] = key; if (L.filled[s]) clearSlot(L, s); }
      const d = Math.hypot(Math.max(c * T - ax, 0, ax - c * T - T), Math.max(r * T - az, 0, az - r * T - T)); let e = L.ent[s];
      if (!e) { if (d < L.R + T * .2 && (ALL || occ[L.i].has(key))) L.ent[s] = { L, c, r, s, d, state: 'queued' }; continue; }
      e.d = d; if (e.state === 'failed' && t > e.retry) e.state = 'queued'; if (e.state === 'loading' && t - e.t0 > 20000) { cancel(e); L.ent[s] = null; continue; }   // a request that hangs: drop it, ask again
      if ((e.state === 'queued' || e.state === 'loading') && d > L.R + T) { cancel(e); L.ent[s] = null; } } }

  // ---- network: nearest first (relative to the level's radius), coarse before fine ----------------------------------------------------
  const uploads = [];
  async function load(e) { e.state = 'loading'; e.t0 = now(); e.ctrl = new AbortController(); stats.requests++; stats.inflight++; stats.maxInflight = Math.max(stats.maxInflight, stats.inflight); let bm = [];
    try { const res = await fetch(`${URL_T}${e.L.z}/${e.c}/${e.r}.jpeg`, { signal: e.ctrl.signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!res.ok) { e.state = res.status === 404 || res.status === 204 ? 'none' : 'failed'; e.retry = now() + 30000; if (e.state === 'failed') stats.failed++; return; }
      const blob = await res.blob(); stats.bytes += blob.size; if (e.dead) return;
      bm.push(await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
      for (let m = 1; m < MIPS; m++) bm.push(await createImageBitmap(bm[m - 1], { resizeWidth: TMS.px >> m, resizeHeight: TMS.px >> m, resizeQuality: 'low' }));   // each halves the one before (a 2 x 2 box)
      if (e.dead || bm[0].width !== TMS.px) { for (const b of bm) b.close(); if (!e.dead) e.state = 'none'; return; }
      e.bm = bm; bm = null; e.state = 'decoded'; uploads.push(e);
    } catch (err) { if (bm) for (const b of bm) b.close(); if (!e.dead) { e.state = 'failed'; e.retry = now() + 30000; stats.failed++; } }
    finally { stats.inflight--; if (levels) pump(); } }
  function pump() { while (stats.inflight < MAX_REQ) { let best = null, bp = 1e9; for (const L of levels) for (const e of L.ent) if (e && e.state === 'queued') { const p = e.d / L.R - L.i * .3; if (p < bp) { bp = p; best = e; } } if (!best) return; load(best); } }
  function upload(budget) { if (!uploads.length) return; const t0 = now(); let n = 0; gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    while (uploads.length && (n < 2 || now() - t0 < budget)) { const e = uploads.shift(); if (e.dead || !e.bm) continue; const L = e.L, x = (e.s % L.N) * TMS.px, y = Math.floor(e.s / L.N) * TMS.px; bind(L);
      for (let m = 0; m < MIPS; m++) { gl.texSubImage2D(gl.TEXTURE_2D, m, x >> m, y >> m, gl.RGBA, gl.UNSIGNED_BYTE, e.bm[m]); e.bm[m].close(); }
      e.bm = null; e.state = 'up'; L.filled[e.s] = 1; stats.uploaded++; n++; }
    renderer.state.unbindTexture(); stats.uploadMs += now() - t0; }

  // ---- the mask: where the ground beside a road takes the photo (R), and the ceiling under which nothing does (G = there is one, B = its height) --
  const MRES = 1, MRANGE = 96; let mask = null;
  function makeMask() { const n = curQ >= 2 ? 512 : 256, cv = document.createElement('canvas'); cv.width = cv.height = n; const tex = new THREE.CanvasTexture(cv); tex.flipY = false; tex.generateMipmaps = false; tex.minFilter = tex.magFilter = THREE.LinearFilter; tex.colorSpace = THREE.NoColorSpace;
    mask = { n, cv, c: cv.getContext('2d', { willReadFrequently: false }), tex, x: 1e9, z: 1e9, y: 0, ver: -1, at: 0 }; PU.tPhM.value = tex; }
  function dropMask() { if (!mask) return; mask.tex.dispose(); mask = null; PU.tPhM.value = blank; }
  function drawMask(cx, cy, cz) { const t0 = now(), m = mask, n = m.n, half = n * MRES / 2, x0 = Math.round(cx - half), z0 = Math.round(cz - half), hB = cy - MRANGE / 2, c = m.c, T = world.TILE;
    c.globalCompositeOperation = 'source-over'; c.fillStyle = '#000'; c.fillRect(0, 0, n, n); c.lineJoin = c.lineCap = 'round';
    const ids = new Set(), parks = [];
    for (let a = Math.floor(x0 / T); a <= Math.floor((x0 + n * MRES) / T); a++) for (let b = Math.floor(z0 / T); b <= Math.floor((z0 + n * MRES) / T); b++) { const t = world.tileAt(a * T + 1, b * T + 1); if (!t || !t.aux) continue; for (const i of t.aux.ri) ids.add(i); for (const ar of t.aux.areas) if (ar.k === 'parking') parks.push(ar.p); }
    const X = x => (x - x0) / MRES, Z = z => (z - z0) / MRES, strips = [], decks = [];
    for (const i of ids) { const g = world.G.roads[i]; if (g.area) { if (g.p.length > 2) parks.push(g.p); continue; } const r = world.roadOf(i); if (r.skip || !r.s) continue;
      let inside = false; for (const q of r.s) if (q.x > x0 - 20 && q.x < x0 + n * MRES + 20 && q.z > z0 - 20 && q.z < z0 + n * MRES + 20) { inside = true; break; } if (!inside) continue;
      if (r.struct) decks.push(r); if (r.drive && r.struct !== 2) strips.push(r); }
    // the ceilings first (opaque), then the strips add their red on top
    for (const r of decks) { c.lineWidth = (r.w + (r.struct === 1 ? 9 : 1.6)) / MRES;   // a deck's picture leans a metre or two and its shadow lies beside it: the ground a few metres either side stays procedural too
      for (let k = 0; k < r.s.length - 1; k++) { const a = r.s[k], b = r.s[k + 1], top = ((a.ab ?? cy) + (b.ab ?? cy)) / 2 + (r.struct === 1 ? -1.2 : 3);
        c.strokeStyle = `rgb(0,255,${Math.round(Math.max(0, Math.min(1, (top - hB) / MRANGE)) * 255)})`; c.beginPath(); c.moveTo(X(a.x), Z(a.z)); c.lineTo(X(b.x), Z(b.z)); c.stroke(); } }
    c.globalCompositeOperation = 'lighter'; c.strokeStyle = c.fillStyle = 'rgb(85,0,0)';
    for (const e of [2, 4, 6]) { for (const r of strips) { c.lineWidth = (r.w + 2 * e) / MRES; c.beginPath(); r.s.forEach((q, k) => k ? c.lineTo(X(q.x), Z(q.z)) : c.moveTo(X(q.x), Z(q.z))); c.stroke(); }
      c.lineWidth = (e - 2) / MRES + .01; for (const P of parks) { c.beginPath(); P.forEach((p, k) => k ? c.lineTo(X(p[0]), Z(p[1])) : c.moveTo(X(p[0]), Z(p[1]))); c.closePath(); c.fill(); if (e > 2) c.stroke(); } }
    m.tex.needsUpdate = true; m.x = cx; m.z = cz; m.y = cy; m.ver = world.stats.loaded + world.stats.disposed; m.at = t0; PU.uPhM.value.set(x0, z0, 1 / (n * MRES), hB); stats.masks++; stats.maskMs += now() - t0; }

  // ---- every frame ------------------------------------------------------------------------------------------------------------------
  const last = { x: 1e9, z: 1e9 }, dir = { x: 0, z: 0 }; let view = null, easeAt = 0, offAt = 0;
  api.hooks.beforeRender.push(dt => {
    if (view) { camera.position.set(view.x, view.y, view.z); camera.rotation.order = 'YXZ'; camera.rotation.set(view.pitch, -view.yaw, 0); camera.updateMatrixWorld(); }   // PHOTO.view(): a free look (straight down by default), for checking alignment
    { const t = now(), d = Math.min(.25, (t - easeAt) / 1000); easeAt = t; ease = on ? Math.min(1, ease + d * 2.5) : Math.max(0, ease - d * 4); } PU.uPhK.value.x = ease; if (on) offAt = 0; else if (ease === 0) { if (!offAt) offAt = now(); if (levels && now() - offAt > 30000) { dropLevels(); dropMask(); } return; }   // off: nothing is loaded; the textures are kept half a minute (flipping back and forth to compare is the point), then freed
    scan(); if (!levels || api.quality !== curQ) { makeLevels(); dropMask(); makeMask(); }
    const p = camera.position, dx = p.x - last.x, dz = p.z - last.z, l = Math.hypot(dx, dz);
    if (l > 80) { dir.x = dir.z = 0; last.x = p.x; last.z = p.z; } else if (l > 1.5) { dir.x += (dx / l - dir.x) * .25; dir.z += (dz / l - dir.z) * .25; last.x = p.x; last.z = p.z; }
    levels.forEach((L, i) => { const lead = L.R * .3; track(L, p.x + SHIFT[0] + dir.x * lead, p.z + SHIFT[1] + dir.z * lead);
      const b = Math.floor((L.cx + AX) / L.size) * L.size, bz = Math.floor((L.cz + AZ) / L.size) * L.size; PU['uPhL' + i].value.set(b - AX, bz - AZ, 1 / L.size, L.R); PU['uPhC' + i].value.set(L.cx, L.cz, L.R * .8, L.W); });
    pump(); upload(curQ >= 2 ? 5 : 3);
    const m = mask, moved = Math.hypot(p.x - m.x, p.z - m.z); if (moved > 40 || Math.abs(p.y - m.y) > 30 || (m.ver !== world.stats.loaded + world.stats.disposed && now() - m.at > 500)) drawMask(p.x, p.y, p.z);
  });

  // ---- the learner's switch --------------------------------------------------------------------------------------------------------
  const hud = document.createElement('div'); hud.id = 'photoHud'; hud.style.cssText = 'position:fixed;right:12px;bottom:62px;z-index:30;font:600 11px system-ui,sans-serif;color:#dfe6ee;background:rgba(18,22,28,.72);border-radius:9px;padding:4px 9px;cursor:pointer;user-select:none;letter-spacing:.2px';
  const paint = () => { hud.innerHTML = on ? '<span style="opacity:.6;border:1px solid rgba(255,255,255,.3);border-radius:4px;padding:0 4px;margin-right:6px">F4</span>Real road photo <span style="opacity:.75;font-weight:500">· © swisstopo</span>' : '<span style="opacity:.6;border:1px solid rgba(255,255,255,.3);border-radius:4px;padding:0 4px;margin-right:6px">F4</span><span style="opacity:.6">Real road photo off</span>'; hud.title = 'Aerial photo SWISSIMAGE © swisstopo, painted on the roads (F4)'; };
  const set = (v, save = true) => { on = !!v; if (save) store.set(on); paint(); try { if (save && window.SIM && SIM.toast) SIM.toast(on ? 'Real road photo on (F4) · © swisstopo' : 'Real road photo off (F4): drawn markings'); } catch {} };
  hud.onclick = () => set(!on); paint(); document.body.appendChild(hud);
  addEventListener('keydown', e => { if (e.key !== 'F4' || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return; e.preventDefault(); set(!on); });

  window.PHOTO = { get on() { return on; }, set, stats, U: PU, shift: SHIFT, get patched() { return patched; }, get textureBytes() { return texBytes() + (mask ? mask.n * mask.n * 4 : 0); },
    get levels() { return (levels || []).map(L => ({ z: L.z, res: L.res, tiles: L.N, radius: Math.round(L.R), up: L.ent.filter(e => e && e.state === 'up').length, wanted: L.ent.filter(e => e).length, states: L.ent.reduce((o, e) => { if (e) o[e.state] = (o[e.state] || 0) + 1; return o; }, {}) })); },
    get settled() { return !!levels && levels.every(L => L.ent.every(e => !e || e.state === 'up' || e.state === 'none' || e.state === 'failed')); },
    view(x, z, h = 60, yaw = 0, pitch = -90) { view = x == null ? null : { x, z, y: world.hRoad(x, z) + h, yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180 }; },   // a test camera; yaw: degrees clockwise from north, pitch -90 = straight down; view() gives the camera back
    setShift(x, z) { SHIFT[0] = x; SHIFT[1] = z; PU.uPhK.value.y = x; PU.uPhK.value.z = z; } };
}
