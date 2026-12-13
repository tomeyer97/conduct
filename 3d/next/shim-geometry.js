// Extension of cesium-shim.js: the Cesium GEOMETRY API that ../lights.js (real traffic lights) and ../roadworks.js (road works) use,
// drawn with Three.js meshes. Loaded by main.js ("extensions"); the old modules stay untouched.
//
//   Cesium                                         here
//   Primitive + GeometryInstance + BoxGeometry     one merged, lit mesh with vertex colours per Primitive (PerInstanceColorAppearance)
//   Primitive + Geometry (raw ECEF triangles)      one mesh, texture from Material.fabric.uniforms.image (MaterialAppearance)
//   GroundPrimitive + PolygonGeometry              a mesh lying on the road / terrain (B.surface) + a few cm, polygonOffset
//   viewer.entities.add({ polygon })               the same draped mesh (replaces the shim's unlit, 10 cm floating one)
//   BillboardCollection                            the shim's sprites, plus: images given as data URLs, sizeInMeters
//   Matrix3, Matrix4.fromRotationTranslation / multiplyByPoint, Cartesian3.fromArray, BoundingSphere, ComponentDatatype …
//
// Three deliberate upgrades over a literal translation (?georound=0 switches the first and the last off):
//   - a box with a small square cross-section (<= 0.25 m) is drawn as a cylinder along its third axis: poles become round, the thin
//     square lens plates of the signal heads become round lenses;
//   - a billboard lamp that sits on such a round lens lights the lens itself (an unlit disc in the lamp's colour, shown with the lamp;
//     ?geolens=0 switches that off): which lamp is on stays exact at any distance and window size, the billboard is only the glow;
//     a lamp with a picture and no colour (the pedestrian man) is painted on its lens instead of floating as a camera-facing sprite, so it
//     is seen from where the head faces and not by the driver coming along the road;
//   - four consecutive quads with the same texture that close into a tapered ring (the 4-sided cones of roadworks.js) become a round cone.
export function install(api) {
  const { THREE, shim, C, B } = api, root = shim.root, Q = new URLSearchParams(location.search), ROUND = Q.get('georound') !== '0';
  const L = c => shim.ecefToLocal(c, new THREE.Vector3());
  const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
  const live = new Set(), metreBB = new Set(), polyEnts = new Set(), allBB = new Set();

  // ---- small maths the modules call -----------------------------------------------------------------------------------
  const C3 = C.Cartesian3, M4 = C.Matrix4;
  if (!C3.fromArray) C3.fromArray = (a, i = 0, r) => { r = r || new C3(); r.x = a[i]; r.y = a[i + 1]; r.z = a[i + 2]; return r; };
  if (!C3.negate) C3.negate = (a, r) => { r = r || new C3(); r.x = -a.x; r.y = -a.y; r.z = -a.z; return r; };
  if (!C3.lerp) C3.lerp = (a, b, t, r) => { r = r || new C3(); r.x = a.x + (b.x - a.x) * t; r.y = a.y + (b.y - a.y) * t; r.z = a.z + (b.z - a.z) * t; return r; };
  if (!C3.equals) C3.equals = (a, b) => a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z);
  const m3 = (...v) => { const m = new Array(9).fill(0); v.forEach((x, i) => m[i] = x); return m; };   // column-major, like Cesium
  C.Matrix3 = { IDENTITY: m3(1, 0, 0, 0, 1, 0, 0, 0, 1),
    fromRotationZ(a) { const c = Math.cos(a), s = Math.sin(a); return m3(c, s, 0, -s, c, 0, 0, 0, 1); },
    fromRotationX(a) { const c = Math.cos(a), s = Math.sin(a); return m3(1, 0, 0, 0, c, s, 0, -s, c); },
    fromRotationY(a) { const c = Math.cos(a), s = Math.sin(a); return m3(c, 0, -s, 0, 1, 0, s, 0, c); },
    multiply(a, b) { const o = m3(); for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2]; return o; },
    multiplyByVector(m, v, r) { r = r || new C3(); const x = m[0] * v.x + m[3] * v.y + m[6] * v.z, y = m[1] * v.x + m[4] * v.y + m[7] * v.z, z = m[2] * v.x + m[5] * v.y + m[8] * v.z; r.x = x; r.y = y; r.z = z; return r; } };
  if (!M4.fromRotationTranslation) M4.fromRotationTranslation = (rot, t, r) => { r = r || new M4(); t = t || C3.ZERO;
    r[0] = rot[0]; r[1] = rot[1]; r[2] = rot[2]; r[3] = 0; r[4] = rot[3]; r[5] = rot[4]; r[6] = rot[5]; r[7] = 0; r[8] = rot[6]; r[9] = rot[7]; r[10] = rot[8]; r[11] = 0; r[12] = t.x; r[13] = t.y; r[14] = t.z; r[15] = 1; return r; };
  if (!M4.multiplyByPoint) M4.multiplyByPoint = (m, p, r) => { r = r || new C3(); const x = m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12], y = m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13], z = m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14]; r.x = x; r.y = y; r.z = z; return r; };
  if (!M4.multiplyByPointAsVector) M4.multiplyByPointAsVector = (m, p, r) => { r = r || new C3(); const x = m[0] * p.x + m[4] * p.y + m[8] * p.z, y = m[1] * p.x + m[5] * p.y + m[9] * p.z, z = m[2] * p.x + m[6] * p.y + m[10] * p.z; r.x = x; r.y = y; r.z = z; return r; };
  if (!M4.fromScale) M4.fromScale = (s, r) => { r = r || new M4(); for (let i = 0; i < 16; i++) r[i] = 0; r[0] = s.x; r[5] = s.y; r[10] = s.z; r[15] = 1; return r; };
  if (!M4.fromUniformScale) M4.fromUniformScale = (s, r) => M4.fromScale({ x: s, y: s, z: s }, r);
  if (!M4.fromArray) M4.fromArray = (a, i = 0, r) => { r = r || new M4(); for (let k = 0; k < 16; k++) r[k] = a[i + k]; return r; };
  C.BoundingSphere = class { constructor(c, r) { this.center = c || new C3(); this.radius = r || 0; }
    static fromVertices(v, c, stride = 3) { let x0 = 1e30, y0 = 1e30, z0 = 1e30, x1 = -1e30, y1 = -1e30, z1 = -1e30; for (let i = 0; i < (v ? v.length : 0); i += stride) { x0 = Math.min(x0, v[i]); x1 = Math.max(x1, v[i]); y0 = Math.min(y0, v[i + 1]); y1 = Math.max(y1, v[i + 1]); z0 = Math.min(z0, v[i + 2]); z1 = Math.max(z1, v[i + 2]); }
      return v && v.length ? new C.BoundingSphere(new C3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2) : new C.BoundingSphere(); }
    static fromPoints(p) { return C.BoundingSphere.fromVertices((p || []).flatMap(q => [q.x, q.y, q.z])); } };
  C.ComponentDatatype = { BYTE: 5120, UNSIGNED_BYTE: 5121, SHORT: 5122, UNSIGNED_SHORT: 5123, INT: 5124, UNSIGNED_INT: 5125, FLOAT: 5126, DOUBLE: 5130 };
  C.PrimitiveType = { POINTS: 0, LINES: 1, LINE_LOOP: 2, LINE_STRIP: 3, TRIANGLES: 4, TRIANGLE_STRIP: 5, TRIANGLE_FAN: 6 };
  C.VertexFormat = { POSITION_ONLY: {}, POSITION_AND_NORMAL: {}, POSITION_NORMAL_AND_ST: {}, POSITION_AND_ST: {}, ALL: {}, DEFAULT: {} };

  // ---- geometry descriptions (plain data; the mesh is made when the primitive is added to the scene) ----------------------
  C.GeometryAttribute = class { constructor(o = {}) { Object.assign(this, { componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 3, normalize: false, values: null }, o); } };
  C.GeometryAttributes = class { constructor(o = {}) { Object.assign(this, o); } };
  C.Geometry = class { constructor(o = {}) { this._k = 'raw'; this.attributes = o.attributes || {}; this.indices = o.indices || null; this.primitiveType = o.primitiveType ?? 4; this.boundingSphere = o.boundingSphere || null; } };
  C.BoxGeometry = class { constructor(o = {}) { this._k = 'box'; const a = o.minimum, b = o.maximum; this.dim = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }; this.off = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 }; }
    static fromDimensions(o) { const d = o.dimensions, g = Object.create(C.BoxGeometry.prototype); g._k = 'box'; g.dim = { x: d.x, y: d.y, z: d.z }; g.off = { x: 0, y: 0, z: 0 }; return g; } };
  C.CylinderGeometry = class { constructor(o = {}) { this._k = 'cyl'; this.length = o.length; this.top = o.topRadius; this.bottom = o.bottomRadius; this.slices = o.slices || 24; } };
  C.EllipsoidGeometry = class { constructor(o = {}) { this._k = 'ell'; this.radii = o.radii || { x: 1, y: 1, z: 1 }; } };
  C.SphereGeometry = class { constructor(o = {}) { this._k = 'ell'; const r = o.radius ?? 1; this.radii = { x: r, y: r, z: r }; } };
  C.PolygonHierarchy = class { constructor(positions, holes) { this.positions = positions || []; this.holes = holes || []; } };
  C.PolygonGeometry = class { constructor(o = {}) { this._k = 'poly'; this.hierarchy = o.polygonHierarchy; this.height = o.height; this.extrudedHeight = o.extrudedHeight; this.perPositionHeight = !!o.perPositionHeight; }
    static fromPositions(o) { return new C.PolygonGeometry({ ...o, polygonHierarchy: new C.PolygonHierarchy(o.positions) }); } };
  C.GeometryInstance = class { constructor(o = {}) { this.geometry = o.geometry; this.modelMatrix = o.modelMatrix || null; this.id = o.id; this.attributes = o.attributes || {}; } };
  C.ColorGeometryInstanceAttribute = class { constructor(r = 1, g = 1, b = 1, a = 1) { this.value = C.ColorGeometryInstanceAttribute.toValue({ red: r, green: g, blue: b, alpha: a }); this.componentsPerAttribute = 4; this.normalize = true; }
    static fromColor(c) { return new C.ColorGeometryInstanceAttribute(c.red, c.green, c.blue, c.alpha); }
    static toValue(c, r) { r = r || new Uint8Array(4); r[0] = Math.round(c.red * 255); r[1] = Math.round(c.green * 255); r[2] = Math.round(c.blue * 255); r[3] = Math.round((c.alpha ?? 1) * 255); return r; } };
  C.ShowGeometryInstanceAttribute = class { constructor(s = true) { this.value = C.ShowGeometryInstanceAttribute.toValue(s); } static toValue(s, r) { r = r || new Uint8Array(1); r[0] = s ? 1 : 0; return r; } };
  C.Material = class { constructor(o = {}) { this.translucent = !!o.translucent; this.fabric = o.fabric || {}; this.uniforms = { ...(this.fabric.uniforms || {}) }; this.type = this.fabric.type || 'custom'; }
    static fromType(type, uniforms) { return new C.Material({ fabric: { type, uniforms } }); } };
  class Appearance { constructor(o = {}) { Object.assign(this, { flat: false, translucent: true, closed: false, faceForward: false, material: null, renderState: null }, o); } }
  C.Appearance = Appearance;
  C.PerInstanceColorAppearance = class extends Appearance { constructor(o) { super(o); this._perInstance = true; } };
  C.PerInstanceColorAppearance.VERTEX_FORMAT = C.VertexFormat.POSITION_AND_NORMAL; C.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT = C.VertexFormat.POSITION_ONLY;
  C.MaterialAppearance = class extends Appearance {}; C.MaterialAppearance.VERTEX_FORMAT = C.VertexFormat.POSITION_NORMAL_AND_ST;
  C.MaterialAppearance.MaterialSupport = { BASIC: { vertexFormat: {} }, TEXTURED: { vertexFormat: {} }, ALL: { vertexFormat: {} } };
  C.EllipsoidSurfaceAppearance = class extends Appearance {};

  // ---- ground height for draped things ----------------------------------------------------------------------------------
  // inside the built world: what a wheel stands on. Outside it there is no terrain model: the height the route itself has there.
  function groundFn(cx, cz) {
    // on the carriageway: the road itself. Beside it (pavement, verge): the highest of the surfaces around the point, because the pavement
    // mesh is wider than the cells B.surface knows it by (otherwise it pokes through the dug-up strip of a works zone)
    const R = .7, near = (x, z) => { const s = B.surface(x, z); if (Math.abs(s - B.hRoad(x, z) - .07) < 1e-4) return s; let m = s;
      for (const [dx, dz] of [[R, 0], [-R, 0], [0, R], [0, -R], [R, R], [-R, R], [R, -R], [-R, -R]]) { const q = B.surface(x + dx, z + dz); if (q > m && q - s < .3 && Math.abs(q - B.hRoad(x + dx, z + dz) - .07) > 1e-4) m = q; } return m + .02; };
    if (B.inNear(cx, cz)) return (x, z) => B.inNear(x, z) ? near(x, z) : B.hAt(x, z);
    const SIM = window.SIM, r = SIM && SIM.route; if (!r || !r._len) return (x, z) => B.hAt(x, z);
    const ll = shim.toLonLat(cx, cz), kx = 111320 * Math.cos(ll[1] * Math.PI / 180); let d0 = 0, bd = Infinity;
    for (let d = 0; d <= r._len; d += 10) { const p = SIM.pointAt(d, r), dd = Math.hypot((p[0] - ll[0]) * kx, (p[1] - ll[1]) * 110540); if (dd < bd) { bd = dd; d0 = d; } }
    return (x, z) => { if (B.inNear(x, z)) return near(x, z); const q = shim.toLonLat(x, z), t = SIM.terrainAt(SIM.projectToRoute(q[0], q[1], d0, r)[0], r); return t != null && isFinite(t) ? t : B.hAt(x, z); };
  }
  // a lon/lat ring (ECEF points) as triangles lying on the ground: pushes into acc (positions relative to nothing yet)
  const MAXE = 1.3, LENS = Q.get('geolens') !== '0', lensGeo = new THREE.CircleGeometry(1, 28), iconGeo = new THREE.PlaneGeometry(2, 2);
  function drape(acc, positions, holes, rgba, lift, id) {
    const ring = pts => { const o = pts.map(p => { const v = L(p); return new THREE.Vector2(v.x, v.z); }); if (o.length > 1 && o[0].distanceTo(o[o.length - 1]) < 1e-4) o.pop(); return o; };
    const contour = ring(positions || []); if (contour.length < 3) return;
    const hs = (holes || []).map(h => ring(h.positions || h)).filter(h => h.length > 2), all = contour.concat(...hs);
    let cx = 0, cz = 0; for (const p of contour) { cx += p.x; cz += p.y; } cx /= contour.length; cz /= contour.length;
    const gy = groundFn(cx, cz), base = acc.n, start = acc.pos.length / 3;
    const seen = new Map(), put = (p) => { const k = Math.round(p.x * 100) + ',' + Math.round(p.y * 100), i = seen.get(k); if (i !== undefined) return i;   // shared corners: one height lookup, one vertex
      acc.pos.push(p.x, gy(p.x, p.y) + lift, p.y); acc.nor.push(0, 1, 0); acc.col.push(rgba[0], rgba[1], rgba[2], rgba[3]); acc.uv.push(0, 0); seen.set(k, acc.n); return acc.n++; };
    const tri = (a, b, c, depth) => { const ab = a.distanceTo(b), bc = b.distanceTo(c), ca = c.distanceTo(a), m = Math.max(ab, bc, ca);
      if (m > MAXE && depth < 9) { if (m === ab) { const q = a.clone().lerp(b, .5); tri(a, q, c, depth + 1); tri(q, b, c, depth + 1); } else if (m === bc) { const q = b.clone().lerp(c, .5); tri(a, b, q, depth + 1); tri(a, q, c, depth + 1); } else { const q = c.clone().lerp(a, .5); tri(a, b, q, depth + 1); tri(q, b, c, depth + 1); } return; }
      const up = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0;   // x east, z south: this sign = facing up
      const i = put(a), j = put(up ? b : c), k = put(up ? c : b); acc.idx.push(i, j, k); };
    for (const f of THREE.ShapeUtils.triangulateShape(contour, hs)) tri(all[f[0]], all[f[1]], all[f[2]], 0);
    acc.range(id, base, acc.n - base); void start;
  }

  // ---- mesh building ------------------------------------------------------------------------------------------------------
  class Acc { constructor() { this.pos = []; this.nor = []; this.col = []; this.uv = []; this.idx = []; this.n = 0; this.ranges = new Map(); this.alpha = false; }
    range(id, base, count) { if (id === undefined || !count) return; if (!this.ranges.has(id)) this.ranges.set(id, []); this.ranges.get(id).push([base, count]); }
    addGeo(g, rgba, id) { const p = g.attributes.position, nn = g.attributes.normal, uv = g.attributes.uv, ix = g.index, base = this.n;
      for (let i = 0; i < p.count; i++) { this.pos.push(p.getX(i), p.getY(i), p.getZ(i)); if (nn) this.nor.push(nn.getX(i), nn.getY(i), nn.getZ(i)); else this.nor.push(0, 1, 0); this.col.push(rgba[0], rgba[1], rgba[2], rgba[3]); if (uv) this.uv.push(uv.getX(i), uv.getY(i)); else this.uv.push(0, 0); }
      if (ix) for (let i = 0; i < ix.count; i++) this.idx.push(base + ix.getX(i)); else for (let i = 0; i < p.count; i++) this.idx.push(base + i);
      this.n += p.count; this.range(id, base, p.count); g.dispose(); }
    geometry(withNormals) { if (!this.n) return null; const g = new THREE.BufferGeometry(), o = [Math.round(this.pos[0]), Math.round(this.pos[1]), Math.round(this.pos[2])], P = new Float32Array(this.pos.length);
      for (let i = 0; i < P.length; i += 3) { P[i] = this.pos[i] - o[0]; P[i + 1] = this.pos[i + 1] - o[1]; P[i + 2] = this.pos[i + 2] - o[2]; }
      g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 4)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
      g.setIndex(this.n > 65535 ? new THREE.BufferAttribute(new Uint32Array(this.idx), 1) : new THREE.BufferAttribute(new Uint16Array(this.idx), 1));
      if (withNormals) g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nor), 3)); else g.computeVertexNormals();
      g.computeBoundingSphere(); g.computeBoundingBox(); return { g, o }; } }
  const rgbaOf = inst => { const v = inst.attributes && inst.attributes.color && inst.attributes.color.value, c = v ? lin(v[0] / 255, v[1] / 255, v[2] / 255) : lin(1, 1, 1); return [c.r, c.g, c.b, v ? v[3] / 255 : 1]; };
  const mp = (M, x, y, z) => ({ x: M[0] * x + M[4] * y + M[8] * z + M[12], y: M[1] * x + M[5] * y + M[9] * z + M[13], z: M[2] * x + M[6] * y + M[10] * z + M[14] });
  const IDM = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  // model matrix (model -> ECEF) as model -> local world; exact at the model origin, which is all a few metres of prop need
  function localFrame(M, off) { const o = off || { x: 0, y: 0, z: 0 }, p0 = L(mp(M, o.x, o.y, o.z)), ax = L(mp(M, o.x + 1, o.y, o.z)).sub(p0), ay = L(mp(M, o.x, o.y + 1, o.z)).sub(p0), az = L(mp(M, o.x, o.y, o.z + 1)).sub(p0); return new THREE.Matrix4().makeBasis(ax, ay, az).setPosition(p0); }
  function shapeGeo(G) {
    if (G._k === 'box') { const d = G.dim, eq = (a, b) => Math.abs(a - b) < 1e-6;
      if (ROUND) { const ax = eq(d.x, d.z) && !eq(d.x, d.y) ? 'y' : eq(d.x, d.y) && !eq(d.x, d.z) ? 'z' : eq(d.y, d.z) && !eq(d.x, d.y) ? 'x' : null;
        if (ax) { const w = ax === 'x' ? d.y : d.x, len = d[ax]; if (w <= .25) { const g = new THREE.CylinderGeometry(w / 2, w / 2, len, len < w ? 24 : 12); if (ax === 'z') g.rotateX(Math.PI / 2); else if (ax === 'x') g.rotateZ(Math.PI / 2); if (len < w) g.userData.lens = { axis: 'xyz'.indexOf(ax), r: w / 2, half: len / 2 }; return g; } } }
      return new THREE.BoxGeometry(d.x, d.y, d.z); }
    if (G._k === 'cyl') return new THREE.CylinderGeometry(G.top, G.bottom, G.length, Math.min(32, G.slices)).rotateX(Math.PI / 2);   // Cesium cylinders stand along z
    if (G._k === 'ell') return new THREE.SphereGeometry(1, 20, 12).rotateX(Math.PI / 2).scale(G.radii.x, G.radii.y, G.radii.z);
    return null; }
  // raw ECEF triangles (roadworks.js builds its props as textured quads)
  function rawGeo(acc, inst, rgba) { const G = inst.geometry, A = G.attributes, P = A.position && A.position.values, st = A.st && A.st.values, M = inst.modelMatrix; if (!P) return;
    const n = P.length / 3, V = new Array(n), base = acc.n, c = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < n; i++) { c.x = P[i * 3]; c.y = P[i * 3 + 1]; c.z = P[i * 3 + 2]; V[i] = L(M ? mp(M, c.x, c.y, c.z) : c); }
    const I = G.indices || Array.from({ length: n }, (_, i) => i), used = new Uint8Array(n), near = (a, b) => V[a].distanceToSquared(V[b]) < 1e-6;
    const sameUV = (a, b) => st && Math.abs(st[a * 2] - st[b * 2]) < 1e-6 && Math.abs(st[a * 2 + 1] - st[b * 2 + 1]) < 1e-6;
    // cones: quads q, q+1, q+2, q+3 (4 vertices each: bottom a b, top c d) closing into a tapered ring
    const cones = []; if (ROUND && st && n % 4 === 0 && I.length === n / 4 * 6) for (let q = 0; q + 15 < n; q += 4) { let ok = true;
      for (let k = 0; k < 4 && ok; k++) { const a = q + k * 4, nx = q + ((k + 1) % 4) * 4; ok = near(a + 1, nx) && near(a + 2, nx + 3) && sameUV(a, q) && sameUV(a + 2, q + 2); }
      if (!ok) continue; const bw = V[q].distanceTo(V[q + 1]), tw = V[q + 3].distanceTo(V[q + 2]); if (!(tw < bw * .5) || bw > 1) continue;
      cones.push(q); for (let k = 0; k < 16; k++) used[q + k] = 1; q += 12; }
    for (let i = 0; i < n; i++) { const v = V[i]; acc.pos.push(v.x, v.y, v.z); acc.nor.push(0, 1, 0); acc.col.push(rgba[0], rgba[1], rgba[2], rgba[3]); acc.uv.push(st ? st[i * 2] : 0, st ? st[i * 2 + 1] : 0); }
    for (let i = 0; i < I.length; i += 3) if (!used[I[i]]) acc.idx.push(base + I[i], base + I[i + 1], base + I[i + 2]);
    acc.n += n;
    for (const q of cones) { const N = 14, cb = new THREE.Vector3(), ct = new THREE.Vector3(); for (let k = 0; k < 4; k++) { cb.add(V[q + k * 4]); ct.add(V[q + k * 4 + 3]); } cb.multiplyScalar(.25); ct.multiplyScalar(.25);
      const u = V[q + 1].clone().sub(V[q]), bw = u.length(), tw = V[q + 3].distanceTo(V[q + 2]); u.normalize(); const w = V[q + 5].clone().sub(V[q + 4]).normalize(), rb = bw * .54, rt = Math.max(tw * .54, .02);
      const u0 = st[q * 2], u1 = st[(q + 1) * 2], v0 = st[q * 2 + 1], v1 = st[(q + 2) * 2 + 1], b0 = acc.n, ax = ct.clone().sub(cb), sl = (rb - rt) / (ax.length() || 1); ax.normalize();
      for (let k = 0; k <= N; k++) { const a = k / N * Math.PI * 2, dx = Math.cos(a), dy = Math.sin(a), dir = u.clone().multiplyScalar(dx).addScaledVector(w, dy), nrm = dir.clone().addScaledVector(ax, sl).normalize();
        for (const [cen, r, vv] of [[cb, rb, v0], [ct, rt, v1]]) { acc.pos.push(cen.x + dir.x * r, cen.y + dir.y * r, cen.z + dir.z * r); acc.nor.push(nrm.x, nrm.y, nrm.z); acc.col.push(rgba[0], rgba[1], rgba[2], rgba[3]); acc.uv.push(u0 + (u1 - u0) * (k / N), vv); acc.n++; }
        if (k) { const i = b0 + k * 2; acc.idx.push(i - 2, i, i - 1, i - 1, i, i + 1); } }
      acc.cone = true; }
    acc.range(inst.id, base, acc.n - base); }

  const texCache = new Map(), BLANK = (() => { const c = document.createElement('canvas'); c.width = c.height = 2; const t = new THREE.CanvasTexture(c); return t; })();
  // a texture for an image given as a URL / data URL: transparent until it has loaded, then every user gets the real one
  function texFor(url, use) { let e = texCache.get(url);
    if (!e) { e = { tex: null, users: [] }; texCache.set(url, e); const img = new Image(); img.crossOrigin = 'anonymous';
      img.onload = () => { const t = new THREE.Texture(img); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; e.tex = t; for (const u of e.users) u(t); e.users = null; };
      img.onerror = () => console.warn('shim-geometry: image did not load'); img.src = url; }
    if (e.tex) use(e.tex); else { use(BLANK); e.users.push(use); } }
  const groundMats = new Map();
  function groundMat(z, translucent) { const k = z + (translucent ? 't' : ''); let m = groundMats.get(k);
    if (!m) { m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: .78, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3 - z, polygonOffsetUnits: -30 - 8 * z, transparent: !!translucent, depthWrite: !translucent }); groundMats.set(k, m); } return m; }

  class Primitive {
    constructor(o = {}) { this._opt = o; this.show = o.show !== false; this.ready = true; this.geometryInstances = o.geometryInstances; this.appearance = o.appearance; this.modelMatrix = o.modelMatrix || null; this._obj = null; this._dead = false; this._ground = false; this._attrs = new Map(); this._lenses = []; }
    get readyPromise() { return Promise.resolve(this); }
    isDestroyed() { return this._dead; }
    _build() { const insts = [].concat(this.geometryInstances || []).filter(Boolean), ap = this.appearance || {}, acc = new Acc(), ground = this._ground; let smooth = true, anyRaw = false;
      for (const inst of insts) { const G = inst.geometry, rgba = rgbaOf(inst); if (!G) continue; if (rgba[3] < .999) acc.alpha = true;
        if (G._k === 'poly') { const h = G.hierarchy || {}, pos = h.positions || h;
          if (ground || (G.height == null && !G.perPositionHeight && G.extrudedHeight == null)) drape(acc, pos, h.holes, rgba, .03, inst.id);
          else { // a flat polygon at its own height (and its walls when extruded)
            const top = pos.map(p => { const cg = C.Cartographic.fromCartesian(p); return L(C3.fromRadians(cg.longitude, cg.latitude, G.perPositionHeight ? cg.height : G.height || 0)); }), s2 = top.map(v => new THREE.Vector2(v.x, v.z)), base = acc.n;
            for (const v of top) { acc.pos.push(v.x, v.y, v.z); acc.nor.push(0, 1, 0); acc.col.push(...rgba); acc.uv.push(0, 0); acc.n++; }
            for (const f of THREE.ShapeUtils.triangulateShape(s2, [])) acc.idx.push(base + f[0], base + f[1], base + f[2]);
            if (G.extrudedHeight != null) { const dy = G.extrudedHeight - (G.height || 0); for (let i = 0; i < top.length; i++) { const a = top[i], b = top[(i + 1) % top.length], k = acc.n; for (const [v, y] of [[a, 0], [b, 0], [b, dy], [a, dy]]) { acc.pos.push(v.x, v.y + y, v.z); acc.nor.push(0, 1, 0); acc.col.push(...rgba); acc.uv.push(0, 0); acc.n++; } acc.idx.push(k, k + 1, k + 2, k, k + 2, k + 3); } }
            acc.range(inst.id, base, acc.n - base); smooth = false; } }
        else if (G._k === 'raw') { rawGeo(acc, inst, rgba); anyRaw = true; }
        else { const g = shapeGeo(G); if (!g) { console.info('cesium-shim: not implemented, ignored: geometry', G && G.constructor && G.constructor.name); continue; } const F = localFrame(inst.modelMatrix || this.modelMatrix || IDM, G.off);
          if (g.userData.lens) { const e = F.elements, k = g.userData.lens.axis * 4; this._lenses.push({ c: new THREE.Vector3(e[12], e[13], e[14]), n: new THREE.Vector3(e[k], e[k + 1], e[k + 2]).normalize(), r: g.userData.lens.r, half: g.userData.lens.half }); }
          const dark = g.userData.lens ? .28 : 1;   // an unlit lens is dark glass: it must not light up in its colour in the headlamps at night
          g.applyMatrix4(F); acc.addGeo(g, dark < 1 ? [rgba[0] * dark, rgba[1] * dark, rgba[2] * dark, rgba[3]] : rgba, inst.id); } }
      this._acc = acc; if (!acc.n) return null;
      let geo, mat; const mtl = ap.material, img = mtl && mtl.uniforms && mtl.uniforms.image, cullOff = ap.renderState && ap.renderState.cull && ap.renderState.cull.enabled === false;
      if (anyRaw) { // flat facets from the triangles themselves; the round cones bring their own normals
        const r = acc.geometry(false); geo = r; if (acc.cone) { const na = r.g.attributes.normal; for (let i = 0; i < acc.n; i++) if (acc.nor[i * 3] !== 0 || acc.nor[i * 3 + 1] !== 1 || acc.nor[i * 3 + 2] !== 0) na.setXYZ(i, acc.nor[i * 3], acc.nor[i * 3 + 1], acc.nor[i * 3 + 2]); }
      } else geo = acc.geometry(smooth);
      if (ground) mat = groundMat(0, acc.alpha);
      else { mat = new THREE.MeshStandardMaterial({ vertexColors: !!ap._perInstance || !img, roughness: img ? .8 : .55, metalness: 0, transparent: acc.alpha, side: cullOff || (anyRaw && !ap.closed) ? THREE.DoubleSide : THREE.FrontSide });
        if (img) { mat.alphaTest = .5; if (typeof img === 'string') texFor(img, t => { mat.map = t; mat.needsUpdate = true; }); else { const t = new THREE.CanvasTexture(img); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; mat.map = t; } }
        else if (mtl && mtl.uniforms && mtl.uniforms.color) { const c = mtl.uniforms.color; mat.vertexColors = false; mat.color.copy(lin(c.red, c.green, c.blue)); }
        this._ownMat = mat; }
      const m = new THREE.Mesh(geo.g, mat); m.position.set(geo.o[0], geo.o[1], geo.o[2]); m.updateMatrix(); m.matrixAutoUpdate = false;
      if (ground) { m.receiveShadow = true; m.renderOrder = 3; } else { m.castShadow = true; m.receiveShadow = true; }
      m.name = ground ? 'ground-primitive' : 'primitive'; return m; }
    _attach() { if (this._dead) return; if (!this._obj) try { this._obj = this._build(); } catch (e) { console.error('shim-geometry: primitive', e); } if (this._obj) { root.add(this._obj); this._obj.visible = this.show; } live.add(this); }
    _detach() { if (this._obj) root.remove(this._obj); live.delete(this); }
    destroy() { this._detach(); if (this._obj) { this._obj.geometry.dispose(); if (this._ownMat) { if (this._ownMat.map && this._ownMat.map !== BLANK && ![...texCache.values()].some(e => e.tex === this._ownMat.map)) this._ownMat.map.dispose(); this._ownMat.dispose(); } this._obj = null; } this._dead = true; }
    // colour / show of one instance at runtime (what Cesium's per-instance attributes are for)
    getGeometryInstanceAttributes(id) { if (this._attrs.has(id)) return this._attrs.get(id); const self = this, R = () => (self._acc && self._acc.ranges.get(id)) || [];
      if (!this._acc || !this._acc.ranges.has(id)) return undefined;
      const inst = [].concat(this.geometryInstances || []).find(i => i && i.id === id), cv = inst && inst.attributes.color ? Uint8Array.from(inst.attributes.color.value) : new Uint8Array([255, 255, 255, 255]); let sv = new Uint8Array([1]), saved = null;
      const a = { get color() { return cv; }, set color(v) { cv.set(v); const o = self._obj; if (!o) return; const ca = o.geometry.attributes.color, c = lin(v[0] / 255, v[1] / 255, v[2] / 255); for (const [b, n] of R()) for (let i = b; i < b + n; i++) ca.setXYZW(i, c.r, c.g, c.b, v[3] / 255); ca.needsUpdate = true; },
        get show() { return sv; }, set show(v) { const on = !!(v && v[0]); if (on === !!sv[0]) return; sv = new Uint8Array([on ? 1 : 0]); const o = self._obj; if (!o) return; const pa = o.geometry.attributes.position;
          if (!on) { saved = []; for (const [b, n] of R()) { saved.push(pa.array.slice(b * 3, (b + n) * 3)); for (let i = b; i < b + n; i++) pa.setXYZ(i, pa.getX(b), pa.getY(b), pa.getZ(b)); } } else if (saved) { R().forEach(([b], k) => pa.array.set(saved[k], b * 3)); saved = null; } pa.needsUpdate = true; } };
      this._attrs.set(id, a); return a; }
  }
  class GroundPrimitive extends Primitive { constructor(o) { super(o); this._ground = true; } static isSupported() { return true; } static initializeTerrainHeights() { return Promise.resolve(); } }
  C.Primitive = Primitive; C.GroundPrimitive = GroundPrimitive; C.ClassificationPrimitive = GroundPrimitive;

  // ---- billboards: the shim's sprites + images as (data) URLs + sizes in metres -------------------------------------------
  const BB0 = C.BillboardCollection;
  C.BillboardCollection = class extends BB0 {
    add(o = {}) { const str = typeof o.image === 'string', b = super.add(str ? { ...o, image: undefined } : o), s = b._s; let cur = o.image;
      const setStr = url => texFor(url, t => { if (cur === url) { s.material.map = t; s.material.needsUpdate = true; } });
      if (str) setStr(o.image);
      Object.defineProperty(b, 'image', { configurable: true, get: () => cur, set(v) { if (v === cur) return; cur = v; if (typeof v === 'string') setStr(v); else if (v) { const t = new THREE.CanvasTexture(v); t.colorSpace = THREE.SRGBColorSpace; s.material.map = t; s.material.needsUpdate = true; } } });
      b.sizeInMeters = !!o.sizeInMeters; if (b.sizeInMeters) metreBB.add(b); allBB.add(b); return b; }
    remove(b) { metreBB.delete(b); return super.remove(b); }
    contains(b) { return this._b.includes(b); } get(i) { return this._b[i]; }
  };

  // ---- scene.primitives / scene.groundPrimitives / entities polygons ---------------------------------------------------------
  function patchViewer(v) {
    const sc = v.scene, P = sc.primitives, add0 = P.add.bind(P), rem0 = P.remove.bind(P), has0 = P.contains.bind(P);
    P.add = p => { if (p instanceof Primitive) { p._attach(); return p; } return add0(p); };
    P.remove = p => { if (p instanceof Primitive) { const had = live.has(p); p.destroy(); return had; } return rem0(p); };
    P.contains = p => p instanceof Primitive ? live.has(p) : has0(p);
    P.raiseToTop = P.raiseToTop || (() => {}); P.lowerToBottom = P.lowerToBottom || (() => {});
    sc.groundPrimitives = { add: P.add, remove: P.remove, contains: P.contains, raiseToTop() {}, lowerToBottom() {}, get length() { let n = 0; for (const p of live) if (p._ground) n++; return n; } };
    const E = v.entities, eadd0 = E.add.bind(E), val = p => p && typeof p.getValue === 'function' ? p.getValue() : p;
    E.add = o => { if (!o || !o.polygon) return eadd0(o);
      const pg = o.polygon, h = val(pg.hierarchy), c = val(pg.material) || C.Color.WHITE, z = +val(pg.zIndex) || 0, acc = new Acc(), col = lin(c.red, c.green, c.blue), e = { ...o, _o: null };
      try { drape(acc, (h && h.positions) || h || [], h && h.holes, [col.r, col.g, col.b, c.alpha ?? 1], .03 + z * .004, 0); const r = acc.geometry(false);
        if (r) { const m = new THREE.Mesh(r.g, groundMat(z, (c.alpha ?? 1) < .999)); m.position.set(r.o[0], r.o[1], r.o[2]); m.updateMatrix(); m.matrixAutoUpdate = false; m.receiveShadow = true; m.renderOrder = 3 + z * .01; m.name = 'entity-polygon'; e._o = m; root.add(m); polyEnts.add(e); } } catch (err) { console.error('shim-geometry: polygon', err); }
      E.values.push(e); return e; };
    // test camera (SHIMGEO.look): replaces whatever view the drive code asks for, so sprites and "is the camera in front" checks follow it
    const cam = v.camera, sv0 = cam.setView.bind(cam);
    cam.setView = o => { sv0(o); const c = window.SHIMGEO && window.SHIMGEO.cam; if (!c) return; const cs = shim.camState, ll = shim.toLonLat(c.p[0], c.p[2]), dx = c.t[0] - c.p[0], dy = c.t[1] - c.p[1], dz = c.t[2] - c.p[2];
      cs.lon = ll[0]; cs.lat = ll[1]; cs.h = c.p[1]; cs.heading = Math.atan2(dx, -dz); cs.pitch = Math.atan2(dy, Math.hypot(dx, dz)); cs.roll = 0; cs.wc = C3.fromDegrees(ll[0], ll[1], c.p[1]); };
    const erem0 = E.remove.bind(E); E.remove = e => { polyEnts.delete(e); return erem0(e); };
  }
  const Viewer0 = C.Viewer;
  C.Viewer = function (...a) { const v = new Viewer0(...a); try { patchViewer(v); } catch (e) { console.error('shim-geometry: viewer', e); } return v; };
  if (shim.viewer) patchViewer(shim.viewer);

  // ---- every frame ----------------------------------------------------------------------------------------------------------
  api.hooks.beforeRender.push(() => {
    for (const p of live) if (p._obj && p._obj.visible !== !!p.show) p._obj.visible = !!p.show;
    for (const e of polyEnts) { if (!e._o.parent) { polyEnts.delete(e); continue; } const s = e.show !== false && (!e.polygon || e.polygon.show !== false); if (e._o.visible !== s) e._o.visible = s; }
    // a lamp billboard that sits on a round lens of a signal head: the lens itself lights up in the lamp's colour while the lamp is shown
    for (const b of allBB) { const s = b._s; if (!s.parent) { if (b._lens) { root.remove(b._lens); b._lens.material.dispose(); b._lens = null; } allBB.delete(b); continue; }
      if (b._lens === undefined && b.show && b.position) { b._lens = null; const c = b.color, white = !c || (c.red > .98 && c.green > .98 && c.blue > .98);
        if (LENS && (!white || s.material.map)) { const p = L(b.position); let best = null, bd = .09;
          for (const pr of live) for (const l of pr._lenses) { const d = l.c.distanceTo(p); if (d < bd) { bd = d; best = l; } }
          if (best) { const sg = p.clone().sub(best.c).dot(best.n) < 0 ? -1 : 1, z = best.n.clone().multiplyScalar(sg), x = new THREE.Vector3(0, 1, 0).cross(z), m = new THREE.Mesh(white ? iconGeo : lensGeo, white
              ? new THREE.MeshBasicMaterial({ map: s.material.map, transparent: true, alphaTest: .4, toneMapped: false, fog: false })
              : new THREE.MeshBasicMaterial({ color: lin(c.red, c.green, c.blue).multiplyScalar(1.6), toneMapped: false, fog: false }));
            if (x.lengthSq() < 1e-6) x.set(1, 0, 0); x.normalize(); m.matrix.makeBasis(x, z.clone().cross(x), z).scale(new THREE.Vector3().setScalar(best.r * (white ? 1.07 : .96))).setPosition(best.c.clone().addScaledVector(z, best.half + .004));
            m.matrixAutoUpdate = false; m.matrixWorldNeedsUpdate = true; m.name = white ? 'lens-icon' : 'lit-lens'; root.add(m); b._lens = m; b._icon = white; } } }
      if (b._lens) { b._lens.visible = s.visible;
        if (b._icon) { s.visible = false; if (b._lens.material.map !== s.material.map) { b._lens.material.map = s.material.map; b._lens.material.needsUpdate = true; } }   // a pictogram lamp (the walking / standing man) is painted on its lens and faces where the head faces
        else s.material.opacity *= .55 - .3 * (api.U ? api.U.uNight.value : 0); } }   // the lens is the light, the billboard only its halo (fainter in the dark, where it would swallow the head)
    for (const b of metreBB) { const s = b._s; if (!s.parent) { metreBB.delete(b); continue; } if (s.visible) s.scale.set(b.width * b.scale, b.height * b.scale, 1); }
  });

  // ---- the modules that can now be drawn (same places as in ../index.html) --------------------------------------------------
  const mods = api.mods, ins = (name, after) => { if (mods.includes(name) || Q.get('no') === name) return; const i = mods.indexOf(after); if (i >= 0) mods.splice(i + 1, 0, name); else mods.push(name); };
  if (mods.includes('traffic')) { ins('lights', 'traffic'); ins('roadworks', 'life'); }
  // debugging / tests: SHIMGEO.look(d, { back, side, up, tside, th }) puts the camera `back` metres before route metre d, `side` metres right of
  // the centre line and `up` above the ground, looking at (d, tside, th); SHIMGEO.cam = null gives the view back to the drive code
  const at = (d, side) => { const SIM = window.SIM, p = SIM.pointAt(d), e = (SIM.headingAt(d) + 90) * Math.PI / 180, ll = [p[0] + Math.sin(e) * side / (111320 * Math.cos(p[1] * Math.PI / 180)), p[1] + Math.cos(e) * side / 110540], q = shim.toLocal(ll[0], ll[1]);
    return [q[0], B.inNear(q[0], q[1]) ? B.surface(q[0], q[1]) : SIM.terrainAt(d), q[1]]; };
  window.SHIMGEO = { live, polyEnts, texCache, cam: null, at,
    look(d, o = {}) { const p = at(d - (o.back ?? 12), o.side ?? 1.6), t = at(d, o.tside ?? o.side ?? 1.6); p[1] += o.up ?? 1.3; t[1] += o.th ?? 1; this.cam = { p, t }; return this.cam; } };
}
