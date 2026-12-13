// A stand-in for the small part of CesiumJS that the existing drive modules (../core.js, traffic.js, life.js, scenarios.js …) use,
// implemented on the Three.js world. With it those files run UNCHANGED: same driving, traffic, pedestrians, judging, voice.
// Coordinates: the old code thinks in lon/lat/height and Earth-centred Cartesian3 (ECEF); this file keeps real ECEF numbers
// (some modules build model matrices from east/north/up vectors by hand) and converts to the local world (x east, y up, z south,
// LV95 metres minus an origin) only where something is drawn or the camera is placed.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const RAD = Math.PI / 180, A = 6378137, E2 = 6.69437999014e-3;
const lv95 = (lon, lat) => { const p = (lat * 3600 - 169028.66) / 10000, l = (lon * 3600 - 26782.5) / 10000;
  return [2600072.37 + 211455.93 * l - 10938.51 * l * p - .36 * l * p * p - 44.54 * l * l * l, 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p * p * p]; };
const warned = new Set(), warn = n => { if (!warned.has(n)) { warned.add(n); console.info('cesium-shim: not implemented, ignored:', n); } };
// anything not implemented: an object that accepts every read, write and call
function loose(name, base) { const f = function () {}; Object.assign(f, base || {});
  return new Proxy(f, { get(t, k) { if (k in t) return t[k]; if (typeof k === 'symbol' || k === 'then' || k === 'toJSON') return undefined; warn(name + '.' + String(k)); return t[k] = loose(name + '.' + String(k)); },
    set(t, k, v) { t[k] = v; return true; }, apply() { return loose(name + '()'); }, construct() { return loose('new ' + name); } }); }
const evt = () => { const L = []; return { addEventListener(fn) { L.push(fn); return () => { const i = L.indexOf(fn); if (i >= 0) L.splice(i, 1); }; }, removeEventListener(fn) { const i = L.indexOf(fn); if (i >= 0) L.splice(i, 1); }, raise(...a) { for (const fn of L.slice()) try { fn(...a); } catch (e) { console.error(e); } }, _L: L }; };

export function makeCesium({ scene, camera, renderer, origin, hGround, onBeforeCamera }) {
  // ---- geodesy -----------------------------------------------------------------------------------------------------
  class Cartesian3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } clone(r) { r = r || new Cartesian3(); r.x = this.x; r.y = this.y; r.z = this.z; return r; }
    static fromRadians(lon, lat, h = 0, ell, r) { r = r || new Cartesian3(); const s = Math.sin(lat), c = Math.cos(lat), N = A / Math.sqrt(1 - E2 * s * s); r.x = (N + h) * c * Math.cos(lon); r.y = (N + h) * c * Math.sin(lon); r.z = (N * (1 - E2) + h) * s; return r; }
    static fromDegrees(lon, lat, h = 0, ell, r) { return Cartesian3.fromRadians(lon * RAD, lat * RAD, h, ell, r); }
    static fromDegreesArray(a) { const o = []; for (let i = 0; i < a.length; i += 2) o.push(Cartesian3.fromDegrees(a[i], a[i + 1], 0)); return o; }
    static fromDegreesArrayHeights(a) { const o = []; for (let i = 0; i < a.length; i += 3) o.push(Cartesian3.fromDegrees(a[i], a[i + 1], a[i + 2])); return o; }
    static clone(a, r) { return a ? a.clone(r) : undefined; } static distance(a, b) { return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z); }
    static subtract(a, b, r) { r = r || new Cartesian3(); r.x = a.x - b.x; r.y = a.y - b.y; r.z = a.z - b.z; return r; } static add(a, b, r) { r = r || new Cartesian3(); r.x = a.x + b.x; r.y = a.y + b.y; r.z = a.z + b.z; return r; }
    static multiplyByScalar(a, s, r) { r = r || new Cartesian3(); r.x = a.x * s; r.y = a.y * s; r.z = a.z * s; return r; } static magnitude(a) { return Math.hypot(a.x, a.y, a.z); }
    static normalize(a, r) { return Cartesian3.multiplyByScalar(a, 1 / (Math.hypot(a.x, a.y, a.z) || 1), r); } static dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    static cross(a, b, r) { r = r || new Cartesian3(); const x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z, z = a.x * b.y - a.y * b.x; r.x = x; r.y = y; r.z = z; return r; } }
  Cartesian3.ZERO = new Cartesian3(); Cartesian3.UNIT_X = new Cartesian3(1, 0, 0); Cartesian3.UNIT_Y = new Cartesian3(0, 1, 0); Cartesian3.UNIT_Z = new Cartesian3(0, 0, 1);
  class Cartographic { constructor(lon = 0, lat = 0, h = 0) { this.longitude = lon; this.latitude = lat; this.height = h; } clone() { return new Cartographic(this.longitude, this.latitude, this.height); }
    static fromDegrees(lon, lat, h = 0, r) { r = r || new Cartographic(); r.longitude = lon * RAD; r.latitude = lat * RAD; r.height = h; return r; } static fromRadians(lon, lat, h = 0, r) { r = r || new Cartographic(); r.longitude = lon; r.latitude = lat; r.height = h; return r; }
    static fromCartesian(c, ell, r) { r = r || new Cartographic(); const p = Math.hypot(c.x, c.y); let lat = Math.atan2(c.z, p * (1 - E2)), N = A; for (let i = 0; i < 5; i++) { const s = Math.sin(lat); N = A / Math.sqrt(1 - E2 * s * s); lat = Math.atan2(c.z + E2 * N * s, p); }
      r.longitude = Math.atan2(c.y, c.x); r.latitude = lat; r.height = p / Math.cos(lat) - N; return r; } }
  // lon/lat (deg) -> local x, z; grid directions of true east / north at the origin (LV95 north is ~0.7° off true north here)
  const toLocal = (lon, lat) => { const p = lv95(lon, lat); return [p[0] - origin.E, -(p[1] - origin.N)]; };
  const o0 = (() => { let lon = 6.51, lat = 46.615; for (let i = 0; i < 6; i++) { const p = lv95(lon, lat); lon += (origin.E - p[0]) / 76500; lat += (origin.N - p[1]) / 111200; } return [lon, lat]; })();
  const dirE = (() => { const a = toLocal(o0[0], o0[1]), b = toLocal(o0[0] + 1e-4, o0[1]), l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; })();
  const dirN = (() => { const a = toLocal(o0[0], o0[1]), b = toLocal(o0[0], o0[1] + 1e-4), l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; })();
  const toLonLat = (x, z) => { let lon = o0[0], lat = o0[1]; for (let i = 0; i < 4; i++) { const p = toLocal(lon, lat), dx = x - p[0], dz = z - p[1]; lon += (dx * dirE[0] + dz * dirE[1]) / (111320 * Math.cos(lat * RAD)); lat += (dx * dirN[0] + dz * dirN[1]) / 110540; } return [lon, lat]; };
  const cg = new Cartographic(), v3 = new THREE.Vector3();
  const ecefToLocal = (c, out) => { Cartographic.fromCartesian(c, null, cg); const p = toLocal(cg.longitude / RAD, cg.latitude / RAD); return out.set(p[0], cg.height, p[1]); };
  // an ECEF direction as a local direction, given the lon/lat (rad) where it applies
  const dirToLocal = (dx, dy, dz, lon, lat, out) => { const sl = Math.sin(lon), cl = Math.cos(lon), sp = Math.sin(lat), cp = Math.cos(lat), e = -sl * dx + cl * dy, n = -sp * cl * dx - sp * sl * dy + cp * dz, u = cp * cl * dx + cp * sl * dy + sp * dz;
    return out.set(e * dirE[0] + n * dirN[0], u, e * dirE[1] + n * dirN[1]); };

  // ---- small value types ---------------------------------------------------------------------------------------------
  class Color { constructor(r = 1, g = 1, b = 1, a = 1) { this.red = r; this.green = g; this.blue = b; this.alpha = a; } clone(r) { r = r || new Color(); r.red = this.red; r.green = this.green; r.blue = this.blue; r.alpha = this.alpha; return r; }
    withAlpha(a) { return new Color(this.red, this.green, this.blue, a); } toCssColorString() { return `rgba(${Math.round(this.red * 255)},${Math.round(this.green * 255)},${Math.round(this.blue * 255)},${this.alpha})`; }
    static fromCssColorString(s, r) { r = r || new Color(); const c = new THREE.Color(), t = {}; let a = 1; const m = /rgba\(([^)]+)\)/.exec(s || ''); if (m) { const p = m[1].split(',').map(Number); c.setRGB(p[0] / 255, p[1] / 255, p[2] / 255, THREE.SRGBColorSpace); a = p[3]; } else { try { c.set(s); } catch {} } c.getRGB(t, THREE.SRGBColorSpace); r.red = t.r; r.green = t.g; r.blue = t.b; r.alpha = a; return r; }
    static fromBytes(r, g, b, a = 255) { return new Color(r / 255, g / 255, b / 255, a / 255); } static fromAlpha(c, a) { return c.withAlpha(a); } static clone(c, r) { return c.clone(r); } }
  for (const [k, v] of Object.entries({ WHITE: '#fff', BLACK: '#000', RED: '#f00', YELLOW: '#ff0', GREEN: '#008000', BLUE: '#00f', ORANGE: '#ffa500', GRAY: '#808080', TRANSPARENT: 'rgba(0,0,0,0)' })) Color[k] = Color.fromCssColorString(v);
  class HeadingPitchRoll { constructor(h = 0, p = 0, r = 0) { this.heading = h; this.pitch = p; this.roll = r; } }
  class NearFarScalar { constructor(n, nv, f, fv) { this.near = n; this.nearValue = nv; this.far = f; this.farValue = fv; } }
  class CallbackProperty { constructor(fn) { this.fn = fn; } getValue(t) { return this.fn(t); } }
  const val = p => p && typeof p.getValue === 'function' ? p.getValue() : p;
  function Matrix4(...r) { const m = this; for (let i = 0; i < 16; i++) m[i] = 0; if (r.length >= 16) for (let row = 0; row < 4; row++) for (let c = 0; c < 4; c++) m[c * 4 + row] = r[row * 4 + c]; m.length = 16; }   // like Cesium: row-major arguments, column-major storage
  Object.assign(Matrix4, { clone(m, r) { r = r || new Matrix4(); for (let i = 0; i < 16; i++) r[i] = m[i]; return r; }, fromTranslation(t) { const m = Matrix4.IDENTITY; m[12] = t.x; m[13] = t.y; m[14] = t.z; return m; },
    multiply(a, b, r) { const o = new THREE.Matrix4().fromArray(a).multiply(new THREE.Matrix4().fromArray(b)).elements; r = r || new Matrix4(); for (let i = 0; i < 16; i++) r[i] = o[i]; return r; }, getTranslation(m, r) { r = r || new Cartesian3(); r.x = m[12]; r.y = m[13]; r.z = m[14]; return r; } });
  Object.defineProperty(Matrix4, 'IDENTITY', { get() { const m = new Matrix4(); m[0] = m[5] = m[10] = m[15] = 1; return m; } });   // a fresh one each time: callers write into it
  // heading/pitch/roll at an ECEF point -> fixed-frame matrix whose x axis points along the heading (Cesium's convention: heading 0 = east axis of ENU rotated… = x east, y north, z up, heading turns clockwise)
  const enu = (c) => { Cartographic.fromCartesian(c, null, cg); const lon = cg.longitude, lat = cg.latitude, sl = Math.sin(lon), cl = Math.cos(lon), sp = Math.sin(lat), cp = Math.cos(lat); return { e: [-sl, cl, 0], n: [-sp * cl, -sp * sl, cp], u: [cp * cl, cp * sl, sp] }; };
  const hprMatrix = (pos, hpr) => { const { e, n, u } = enu(pos), q = new THREE.Quaternion().setFromEuler(new THREE.Euler(hpr.roll || 0, -(hpr.pitch || 0), -(hpr.heading || 0), 'ZYX')), R = new THREE.Matrix4().makeRotationFromQuaternion(q).elements, M = new Array(16);
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) M[c * 4 + k] = e[k] * R[c * 4] + n[k] * R[c * 4 + 1] + u[k] * R[c * 4 + 2]; M[3] = M[7] = M[11] = 0; M[12] = pos.x; M[13] = pos.y; M[14] = pos.z; M[15] = 1; return M; };
  const Transforms = { headingPitchRollToFixedFrame: hprMatrix, eastNorthUpToFixedFrame: pos => hprMatrix(pos, new HeadingPitchRoll()), headingPitchRollQuaternion: (pos, hpr) => ({ _m: hprMatrix(pos, hpr) }) };

  // ---- things that are drawn -----------------------------------------------------------------------------------------
  const root = new THREE.Group(); root.name = 'sim'; scene.add(root);
  const loader = new GLTFLoader(), AXIS = new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);   // glTF (x right, y up, z forward) -> Cesium model frame (x forward, y left… see Model below)
  const models = new Set(), tmpM = new THREE.Matrix4(), cx = new THREE.Vector3(), cy = new THREE.Vector3(), cz = new THREE.Vector3(), cpos = new THREE.Vector3();
  // ECEF 4x4 (column-major array) -> local THREE matrix
  const fixedToLocal = (M, out) => { ecefToLocal({ x: M[12], y: M[13], z: M[14] }, cpos); const lon = cg.longitude, lat = cg.latitude; dirToLocal(M[0], M[1], M[2], lon, lat, cx); dirToLocal(M[4], M[5], M[6], lon, lat, cy); dirToLocal(M[8], M[9], M[10], lon, lat, cz);
    return out.set(cx.x, cy.x, cz.x, cpos.x, cx.y, cy.y, cz.y, cpos.y, cx.z, cy.z, cz.z, cpos.z, 0, 0, 0, 1); };
  class Model { constructor(o) { this.modelMatrix = Matrix4.IDENTITY; this.scale = o.scale || 1; this.show = o.show !== false; this.color = null; this.colorBlendAmount = 0; this.colorBlendMode = 0; this.ready = false; this.readyEvent = evt(); this.errorEvent = evt(); this._nodes = new Map(); this._anims = [];
      const self = this; this.activeAnimations = { animateWhilePaused: true, addAll(opt) { self._anims.push(opt); return []; }, add(opt) { self._anims.push(opt); return {}; }, removeAll() { self._anims.length = 0; } }; this.obj = new THREE.Group(); this.obj.matrixAutoUpdate = false; this.obj.visible = false; }
    static fromGltfAsync(o) { const m = new Model(o); return new Promise((res, rej) => loader.load(o.url, g => { const s = g.scene; s.traverse(n => { if (n.isMesh) { n.castShadow = true; n.receiveShadow = true; n.frustumCulled = false; if (n.material) { n.material.envMapIntensity = .9; if (n.material.metalness === 1 && !n.material.metalnessMap) n.material.metalness = .2; } } if (n.name) m._nodes.set(n.name, n); });
        m.obj.add(s); m._clips = g.animations || []; if (m._clips.length) m._mixer = new THREE.AnimationMixer(s); res(m); queueMicrotask(() => { m.ready = true; m.readyEvent.raise(m); }); }, undefined, e => rej(e))); }
    getNode(name) { const n = this._nodes.get(name); if (!n) return undefined; if (!n._w) { n.matrixAutoUpdate = false; n._w = { name, get matrix() { return n.matrix.elements; }, set matrix(a) { n.matrix.fromArray(a); n.matrixWorldNeedsUpdate = true; }, get show() { return n.visible; }, set show(v) { n.visible = v; } }; } return n._w; }
    isDestroyed() { return false; } destroy() { root.remove(this.obj); models.delete(this); }
    _sync() { const o = this.obj; if (!this.show || !this.ready) { o.visible = false; return; } o.visible = true; fixedToLocal(this.modelMatrix, o.matrix); o.matrix.multiply(AXIS); if (this.scale !== 1) o.matrix.scale(v3.set(this.scale, this.scale, this.scale)); o.matrixWorldNeedsUpdate = true;
      if (this._mixer && this._anims.length) { const a = this._anims[0]; if (!this._act) this._act = this._clips.map(c => { const x = this._mixer.clipAction(c); x.play(); return x; }); const d = this._clips[0].duration || 1, t = a.animationTime ? a.animationTime(d, 0) : 0; this._mixer.setTime(((t % 1) + 1) % 1 * d); }
      if (this.color && this.colorBlendAmount > 0 && this._tint !== this.color.toCssColorString() + this.colorBlendAmount) { this._tint = this.color.toCssColorString() + this.colorBlendAmount; const c = new THREE.Color().setRGB(this.color.red, this.color.green, this.color.blue, THREE.SRGBColorSpace); o.traverse(n => { if (n.isMesh && n.material && n.material.color) { if (!n.material._own) { n.material = n.material.clone(); n.material._own = n.material.color.clone(); } n.material.color.copy(n.material._own).lerp(c, this.colorBlendAmount); } }); } } }
  const sprites = new Set();
  class BillboardCollection { constructor() { this.show = true; this._b = []; } get length() { return this._b.length; } isDestroyed() { return false; } destroy() { for (const b of this._b) { root.remove(b._s); sprites.delete(b); } }
    add(o = {}) { const tex = o.image ? new THREE.CanvasTexture(o.image) : null; if (tex) tex.colorSpace = THREE.SRGBColorSpace; const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false, toneMapped: false })); s.visible = false; s.renderOrder = 8; root.add(s);
      let pos = o.position ? o.position.clone() : null; const b = { _s: s, show: o.show !== false, get position() { return pos; }, set position(v) { pos = v ? (pos ? v.clone(pos) : v.clone()) : null; },   /* copied on assignment, like Cesium: callers reuse one scratch vector */ scale: o.scale == null ? 1 : o.scale, width: o.width || 16, height: o.height || 16, color: o.color || null, scaleByDistance: o.scaleByDistance || null, eyeOffset: o.eyeOffset || null, get image() { return o.image; }, set image(c) { s.material.map = new THREE.CanvasTexture(c); s.material.map.colorSpace = THREE.SRGBColorSpace; s.material.needsUpdate = true; } }; this._b.push(b); sprites.add(b); b._coll = this; return b; }
    remove(b) { const i = this._b.indexOf(b); if (i >= 0) this._b.splice(i, 1); root.remove(b._s); sprites.delete(b); return true; } removeAll() { for (const b of this._b.slice()) this.remove(b); } }
  // entities: boxes and ground polygons (parking bays, fallback actors); route polyline is not drawn
  const ents = [], entities = { values: ents,
    add(o) { const e = { ...o, _o: null }; if (o.box) { const d = val(o.box.dimensions), c = val(o.box.material) || Color.WHITE; e._o = new THREE.Mesh(new THREE.BoxGeometry(d.x, d.y, d.z), new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(c.red, c.green, c.blue, THREE.SRGBColorSpace), transparent: c.alpha < 1, opacity: c.alpha, roughness: .7 })); e._o.matrixAutoUpdate = false; e._o.castShadow = true; }
      else if (o.polygon) { const h = val(o.polygon.hierarchy), pts = (h && h.positions) || h || [], c = val(o.polygon.material) || Color.WHITE, sh = new THREE.Shape(), P = pts.map(p => ecefToLocal(p, new THREE.Vector3())); if (P.length > 2) { P.forEach((p, i) => i ? sh.lineTo(p.x, -p.z) : sh.moveTo(p.x, -p.z)); const g = new THREE.ShapeGeometry(sh).rotateX(-Math.PI / 2), pa = g.attributes.position; for (let i = 0; i < pa.count; i++) pa.setY(i, (hGround(pa.getX(i), pa.getZ(i)) ?? P[0].y) + .1 + (o.polygon.zIndex || 0) * .004);
          e._o = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(c.red, c.green, c.blue, THREE.SRGBColorSpace), transparent: true, opacity: Math.min(1, c.alpha), depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -30, side: THREE.DoubleSide })); e._o.renderOrder = 3 + (o.polygon.zIndex || 0) * .01; } }
      if (e._o) { root.add(e._o); ents.push(e); } else if (o.polyline) ents.push(e); else if (!o.polyline) { warn('entity type ' + Object.keys(o).join(',')); ents.push(e); } return e; },
    remove(e) { const i = ents.indexOf(e); if (i >= 0) ents.splice(i, 1); if (e && e._o) { root.remove(e._o); e._o.geometry.dispose(); } return true; }, removeAll() { for (const e of ents.slice()) entities.remove(e); } };
  const prims = { add(p) { if (p instanceof Model) { models.add(p); root.add(p.obj); } return p; }, remove(p) { if (p instanceof Model) { models.delete(p); root.remove(p.obj); } else if (p && p.destroy) try { p.destroy(); } catch {} return true; }, contains(p) { return models.has(p); }, get length() { return models.size; } };

  // ---- camera ----------------------------------------------------------------------------------------------------------
  const camState = { lon: o0[0], lat: o0[1], h: 600, heading: 0, pitch: 0, roll: 0, wc: new Cartesian3() }, fwd = new THREE.Vector3();
  const frustum = { fov: 75 * RAD, near: .25, far: 1e5, get aspectRatio() { return camera.aspect; } };
  const cam = { frustum, get positionWC() { return camState.wc; }, get position() { return camState.wc; }, get positionCartographic() { return Cartographic.fromDegrees(camState.lon, camState.lat, camState.h); }, get heading() { return camState.heading; }, get pitch() { return camState.pitch; }, get roll() { return camState.roll; },
    setView({ destination, orientation = {} }) { const c = Cartographic.fromCartesian(destination); camState.lon = c.longitude / RAD; camState.lat = c.latitude / RAD; camState.h = c.height; camState.wc = destination.clone(); camState.heading = orientation.heading || 0; camState.pitch = orientation.pitch || 0; camState.roll = orientation.roll || 0; },
    flyTo(o) { cam.setView(o); if (o.complete) o.complete(); }, cancelFlight() {}, lookAt() {}, lookAtTransform() {} };
  const applyCamera = () => { const p = toLocal(camState.lon, camState.lat), h = camState.heading, s = Math.sin(h), c = Math.cos(h); fwd.set(s * dirE[0] + c * dirN[0], 0, s * dirE[1] + c * dirN[1]);
    camera.position.set(p[0], camState.h, p[1]); camera.rotation.order = 'YXZ'; camera.rotation.set(camState.pitch, Math.atan2(-fwd.x, -fwd.z), -camState.roll);
    const vf = 2 * Math.atan(Math.tan(frustum.fov / 2) / Math.max(1, camera.aspect)) / RAD; if (Math.abs(camera.fov - vf) > .01) { camera.fov = vf; camera.updateProjectionMatrix(); } };

  // ---- viewer ------------------------------------------------------------------------------------------------------------
  const preRender = evt(), postRender = evt(), tileEvt = evt();
  const globe = loose('globe', { getHeight(c) { const p = toLocal(c.longitude / RAD, c.latitude / RAD); return hGround(p[0], p[1]); }, tilesLoaded: true, tileLoadProgressEvent: tileEvt, baseColor: null, maximumScreenSpaceError: 2, show: true, depthTestAgainstTerrain: true });
  const sceneS = loose('scene', { globe, primitives: prims, camera: cam, preRender, postRender, fog: loose('fog', { enabled: true, density: 0 }), skyAtmosphere: loose('sky', { show: true }), highDynamicRange: false, msaaSamples: 4, light: { intensity: 2 },
    postProcessStages: loose('pps', { fxaa: { enabled: false }, add: s => s, remove: () => {} }), screenSpaceCameraController: { enableInputs: false }, context: { _gl: renderer.getContext() }, canvas: renderer.domElement, requestRender() {}, shadowMap: loose('shadowMap', {}), backgroundColor: null });
  let viewer = null;
  class Viewer { constructor() { viewer = this; Object.assign(this, { scene: sceneS, camera: cam, canvas: renderer.domElement, entities, clock: { currentTime: null, shouldAnimate: false }, shadowMap: sceneS.shadowMap, shadows: false, terrainShadows: 0, terrainProvider: { _shim: true }, resolutionScale: 1, useBrowserRecommendedResolution: false,
      imageryLayers: { get: () => loose('imageryLayer', { brightness: 1, contrast: 1, saturation: 1, gamma: 1, hue: 0, alpha: 1, show: true }), length: 1 }, container: renderer.domElement.parentElement }); return loose('viewer', this); } }
  const sampleTerrainMostDetailed = async (prov, pos) => { for (const c of pos) c.height = globe.getHeight(c); return pos; };

  const C = loose('Cesium', { Cartesian3, Cartographic, Color, HeadingPitchRoll, NearFarScalar, CallbackProperty, Matrix4, Transforms, Model, BillboardCollection, Viewer, sampleTerrainMostDetailed, sampleTerrain: (p, l, pos) => sampleTerrainMostDetailed(p, pos),
    Math: { toRadians: d => d * RAD, toDegrees: r => r / RAD, PI: Math.PI, TWO_PI: Math.PI * 2, PI_OVER_TWO: Math.PI / 2, clamp: (v, a, b) => Math.max(a, Math.min(b, v)), negativePiToPi: a => Math.atan2(Math.sin(a), Math.cos(a)), zeroToTwoPi: a => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) },
    Ion: {}, RequestScheduler: { requestsByServer: {} }, ShadowMode: { DISABLED: 0, ENABLED: 1, CAST_ONLY: 2, RECEIVE_ONLY: 3 }, ColorBlendMode: { HIGHLIGHT: 0, REPLACE: 1, MIX: 2 }, ModelAnimationLoop: { NONE: 0, REPEAT: 1, MIRRORED_REPEAT: 2 }, ClassificationType: { TERRAIN: 0, CESIUM_3D_TILE: 1, BOTH: 2 }, ArcType: { NONE: 0, GEODESIC: 1, RHUMB: 2 },
    JulianDate: { fromIso8601: s => ({ iso: s }), clone: d => d && { ...d }, now: () => ({ iso: new Date().toISOString() }) }, Rectangle: { fromDegrees: (w, s, e, n) => ({ west: w, south: s, east: e, north: n }) },
    Cesium3DTileset: { fromUrl: async () => loose('tileset', { show: true, tilesLoaded: true, style: null, customShader: null }) }, CesiumTerrainProvider: { fromUrl: async () => ({ _shim: true }) },
    defined: v => v !== undefined && v !== null, VERSION: 'shim' });

  // called by the render loop: old modules tick (preRender), we place the camera and every model, the frame is drawn, then postRender
  const sv = new THREE.Vector3();
  return { C, get viewer() { return viewer; }, toLocal, toLonLat, ecefToLocal, root, camState,
    before() { preRender.raise(); if (onBeforeCamera) onBeforeCamera(); applyCamera(); for (const m of models) m._sync();
      const H = renderer.domElement.clientHeight || 720, k = 2 * Math.tan(camera.fov * RAD / 2) / H;
      for (const b of sprites) { const s = b._s; if (!b.show || !b._coll.show || !b.position) { s.visible = false; continue; } ecefToLocal(b.position, s.position); const d = s.position.distanceTo(camera.position); let f = b.scale; const q = b.scaleByDistance; if (q) f *= d <= q.near ? q.nearValue : d >= q.far ? q.farValue : q.nearValue + (q.farValue - q.nearValue) * (d - q.near) / (q.far - q.near);
        if (b.eyeOffset && b.eyeOffset.z) { sv.copy(camera.position).sub(s.position).normalize(); s.position.addScaledVector(sv, -b.eyeOffset.z); } s.scale.set(b.width * f * k * d, b.height * f * k * d, 1); if (b.color) { s.material.color.setRGB(b.color.red, b.color.green, b.color.blue, THREE.SRGBColorSpace); s.material.opacity = b.color.alpha; } s.visible = true; }
      for (const e of ents) { const o = e._o; if (!o || !e.box) continue; const p = val(e.position); if (!p) continue; const q = val(e.orientation); if (q && q._m) { fixedToLocal(q._m, o.matrix); const pl = ecefToLocal(p, sv); o.matrix.setPosition(pl); } else { ecefToLocal(p, sv); o.matrix.makeTranslation(sv.x, sv.y, sv.z); } o.matrixWorldNeedsUpdate = true; o.visible = e.show !== false; } },
    after() { postRender.raise(); } };
}
