// Cossonay 3D Drive — signs: Swiss road signs on poles + crisp road markings (STOP lines, give-way teeth, yellow zebras)
// for ALL routes. Placements are precomputed in signs-data.json (built from the routes' turns/speed lists/labels and the
// OSM crossing/give-way nodes; town names cached from Nominatim in signs-towns.json — nothing is looked up at runtime).
(() => {
  const CELL = 256, COLS = 8, PAD = 6;
  const RED = '#d8141b', BLUE = '#1d4f9c', YEL = '#ffcc00', GREEN = '#0b7a3b';
  const FONT = 'Arial, "Helvetica Neue", Helvetica, sans-serif';

  // ---------- sign faces: each draws into a 100 x 100 box (stretched to the plate's real aspect on the quad) ----------
  const tri = (g, up) => {   // red-bordered warning triangle (point up) / give way (point down)
    const P = up ? [[50, 4], [97, 92], [3, 92]] : [[3, 8], [97, 8], [50, 96]];
    const path = (pts, r) => { g.beginPath(); g.moveTo((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); for (let i = 1; i <= 3; i++) g.arcTo(pts[i % 3][0], pts[i % 3][1], pts[(i + 1) % 3][0], pts[(i + 1) % 3][1], r); g.closePath(); };
    path(P, 7); g.fillStyle = RED; g.fill();
    const c = [50, up ? 62.7 : 37.3], Q = P.map(p => [c[0] + (p[0] - c[0]) * 0.62, c[1] + (p[1] - c[1]) * 0.62]);
    path(Q, 3); g.fillStyle = '#fff'; g.fill();
  };
  const disc = (g, num, grey) => { g.beginPath(); g.arc(50, 50, 48, 0, 7); g.fillStyle = grey ? '#fff' : RED; g.fill(); if (grey) { g.lineWidth = 2; g.strokeStyle = '#333'; g.stroke(); }
    g.beginPath(); g.arc(50, 50, grey ? 46 : 36, 0, 7); g.fillStyle = '#fff'; g.fill();
    g.fillStyle = grey ? '#8a8a8a' : '#111'; g.font = `bold ${String(num).length > 2 ? 40 : 48}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(num, 50, 53);
    if (grey) { g.save(); g.beginPath(); g.arc(50, 50, 46, 0, 7); g.clip(); g.translate(50, 50); g.rotate(-Math.PI / 4); g.fillStyle = '#111'; for (const y of [-9, -3, 3, 9]) g.fillRect(-60, y - 1.2, 120, 2.4); g.restore(); } };
  const person = (g, x, y, s, col = '#111') => { g.fillStyle = col; g.strokeStyle = col; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.arc(x, y - 17 * s, 4.2 * s, 0, 7); g.fill(); g.lineWidth = 5 * s;
    g.beginPath(); g.moveTo(x, y - 11 * s); g.lineTo(x - 1 * s, y + 2 * s); g.stroke(); g.lineWidth = 3.6 * s;
    g.beginPath(); g.moveTo(x - 1 * s, y + 2 * s); g.lineTo(x - 8 * s, y + 16 * s); g.moveTo(x - 1 * s, y + 2 * s); g.lineTo(x + 7 * s, y + 16 * s);
    g.moveTo(x, y - 9 * s); g.lineTo(x - 8 * s, y - 1 * s); g.moveTo(x, y - 9 * s); g.lineTo(x + 8 * s, y - 3 * s); g.stroke(); };
  // rectangular plate filling a W x H box
  const plate = (g, fill, border, r = 8, bw = 4, W = 100, H = 100) => { g.beginPath(); g.roundRect(1, 1, W - 2, H - 2, r); g.fillStyle = border; g.fill(); g.beginPath(); g.roundRect(1 + bw, 1 + bw, W - 2 - 2 * bw, H - 2 - 2 * bw, Math.max(1, r - bw)); g.fillStyle = fill; g.fill(); };
  const fitText = (g, t, x, y, maxW, px, weight = 'bold') => { g.font = `${weight} ${px}px ${FONT}`; const w = g.measureText(t).width; g.save(); g.translate(x, y); if (w > maxW) g.scale(maxW / w, 1); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 0, 0); g.restore(); };
  // draw(g, W, H): the drawing box is W x H units with the plate's true aspect (the shorter side is 100)
  const SIGN = {
    stop: { w: 0.9, h: 0.9, draw(g) { const oct = (R) => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = Math.PI / 8 + i * Math.PI / 4; g.lineTo(50 + R * Math.cos(a), 50 + R * Math.sin(a)); } g.closePath(); };
      oct(52); g.fillStyle = '#fff'; g.fill(); oct(48.5); g.fillStyle = RED; g.fill(); g.fillStyle = '#fff'; fitText(g, 'STOP', 50, 52, 74, 36); } },
    giveway: { w: 0.9, h: 0.9, draw(g) { tri(g, false); } },
    priority: { w: 0.85, h: 0.85, draw(g) { const dia = (R, c) => { g.beginPath(); g.moveTo(50, 50 - R); g.lineTo(50 + R, 50); g.lineTo(50, 50 + R); g.lineTo(50 - R, 50); g.closePath(); g.fillStyle = c; g.fill(); }; dia(49, '#222'); dia(47, '#fff'); dia(35, '#222'); dia(33.5, YEL); } },
    roundabout: { w: 0.6, h: 0.6, draw(g) { g.beginPath(); g.arc(50, 50, 49, 0, 7); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(50, 50, 46, 0, 7); g.fillStyle = BLUE; g.fill();
      g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 9; g.lineCap = 'butt';
      for (let i = 0; i < 3; i++) { const a0 = i * 2.094 + 0.3, a1 = a0 - 1.35; g.beginPath(); g.arc(50, 50, 24, a0, a1, true); g.stroke();   // anticlockwise flow
        const x = 50 + 24 * Math.cos(a1), y = 50 + 24 * Math.sin(a1), t = a1 - Math.PI / 2; g.save(); g.translate(x, y); g.rotate(t); g.beginPath(); g.moveTo(13, 0); g.lineTo(-3, -11); g.lineTo(-3, 11); g.closePath(); g.fill(); g.restore(); } } },
    ped: { w: 0.65, h: 0.65, draw(g) { plate(g, BLUE, '#fff', 8, 3); g.beginPath(); g.moveTo(50, 12); g.lineTo(90, 86); g.lineTo(10, 86); g.closePath(); g.fillStyle = '#fff'; g.fill();
      person(g, 50, 56, 1.15); g.fillStyle = '#111'; for (let i = 0; i < 5; i++) g.fillRect(24 + i * 11, 78, 7, 6); } },
    children: { w: 0.9, h: 0.9, draw(g) { tri(g, true); person(g, 41, 66, 0.72); person(g, 59, 69, 0.58); } },
    cross: { w: 0.9, h: 0.9, draw(g) { tri(g, true); g.strokeStyle = '#111'; g.lineWidth = 6; g.lineCap = 'butt'; g.beginPath(); g.moveTo(38, 52); g.lineTo(62, 82); g.moveTo(62, 52); g.lineTo(38, 82); g.stroke(); } },
    mway: { w: 0.9, h: 0.9, draw(g, W, H, end) { plate(g, GREEN, '#fff', 8, 3); g.fillStyle = '#fff'; g.beginPath(); g.moveTo(34, 86); g.lineTo(44, 30); g.lineTo(47, 30); g.lineTo(46, 86); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(66, 86); g.lineTo(56, 30); g.lineTo(53, 30); g.lineTo(54, 86); g.closePath(); g.fill(); g.fillRect(14, 22, 72, 8); g.fillRect(24, 14, 6, 10); g.fillRect(70, 14, 6, 10);
      if (end) { g.strokeStyle = RED; g.lineWidth = 9; g.beginPath(); g.moveTo(10, 90); g.lineTo(90, 10); g.stroke(); } } },
    endmway: { w: 0.9, h: 0.9, draw(g) { SIGN.mway.draw(g, 100, 100, true); } },
    rbboard: { w: 1.3, h: 1.0, draw(g, W, H) { plate(g, BLUE, '#fff', 6, 3, W, H); const cx = W / 2; g.strokeStyle = '#fff'; g.lineWidth = 7; g.beginPath(); g.arc(cx, 52, 17, 0, 7); g.stroke();
      g.lineWidth = 6; g.beginPath(); g.moveTo(cx, 92); g.lineTo(cx, 69); g.moveTo(cx, 35); g.lineTo(cx, 14); g.moveTo(cx + 17, 52); g.lineTo(cx + 46, 52); g.moveTo(cx - 17, 52); g.lineTo(cx - 46, 52); g.stroke();
      g.fillStyle = '#fff'; for (const [x, y, r] of [[cx, 8, 0], [cx + 52, 52, 1], [cx - 52, 52, 3]]) { g.save(); g.translate(x, y); g.rotate(r * Math.PI / 2); g.beginPath(); g.moveTo(0, -5); g.lineTo(9, 8); g.lineTo(-9, 8); g.closePath(); g.fill(); g.restore(); } } },
  };
  function signFor(key) {
    if (SIGN[key]) return SIGN[key];
    const [t, v] = key.split(':');
    if (t === 'sp' && !/g$/.test(v)) return { w: 0.75, h: 0.75, draw: g => disc(g, v) };
    if (t === 'end' && !/g$/.test(v)) return { w: 0.75, h: 0.75, draw: g => disc(g, v, true) };
    if (t === 'sp' || t === 'end' || key === 'zone30' || key === 'endzone30') {   // rectangular plate: disc + text ("Limite générale" / "ZONE")
      const zone = /zone/.test(key), end = t === 'end' || key === 'endzone30', n = zone ? '30' : v.replace('g', '');
      return { w: 0.75, h: 1.0, draw(g, W, H) { plate(g, '#fff', '#222', 7, 2, W, H); g.save(); g.translate(8, zone ? 42 : 7); g.scale(0.84, 0.84); disc(g, n, end); g.restore();
        g.fillStyle = end ? '#777' : '#111'; if (zone) fitText(g, 'ZONE', 50, 24, 76, 28); else { fitText(g, 'Limite', 50, 103, 80, 17); fitText(g, 'générale', 50, 120, 80, 17); }
        if (end && zone) { g.save(); g.translate(50, H / 2); g.rotate(-0.93); g.fillStyle = '#111'; for (const y of [-7, 0, 7]) g.fillRect(-90, y - 1.3, 180, 2.6); g.restore(); } } };
    }
    if (t === 'town') return { w: Math.max(1.3, Math.min(2.6, 0.35 + v.length * 0.17)), h: 0.6, draw(g, W, H) { plate(g, BLUE, '#fff', 12, 5, W, H); g.fillStyle = '#fff'; fitText(g, v, W / 2, 54, W - 26, 46); } };
    if (t === 'dist') return { w: 0.7, h: 0.3, draw(g, W, H) { plate(g, '#fff', '#222', 10, 4, W, H); g.fillStyle = '#111'; fitText(g, v + ' m', W / 2, 54, W - 30, 62); } };
    return { w: 0.6, h: 0.6, draw(g) { plate(g, '#fff', '#222'); } };
  }

  // ---------- markings: polygons in local metres (x = right of centreline, y = forward) ----------
  const GLYPH = { S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'], T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'], P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'] };
  function markPolys(m) {
    const out = [], rect = (x0, y0, x1, y1, c) => out.push({ c, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
    if (m.t === 'stopline') {
      rect(0.15, -0.25, 3.3, 0.25, 'w');
      const cw = 0.11, ch = 0.5, gap = 0.16, x0 = 0.55, yTop = -2.2;   // "STOP" painted before the line, stretched like the real thing
      'STOP'.split('').forEach((L, li) => GLYPH[L].forEach((row, ri) => { let c = 0; while (c < 5) { if (row[c] === '1') { let e = c; while (e < 5 && row[e] === '1') e++;
        rect(x0 + li * (5 * cw + gap) + c * cw, yTop - (ri + 1) * ch, x0 + li * (5 * cw + gap) + e * cw, yTop - ri * ch, 'w'); c = e; } else c++; } }));
    } else if (m.t === 'teeth') { for (let x = 0.3; x < 3.1; x += 0.75) out.push({ c: 'w', pts: [[x, 0.3], [x + 0.5, 0.3], [x + 0.25, -0.4]] }); }
    else if (m.t === 'zebra') { for (let x = -2.75; x < 2.5; x += 1) { if (m.island && Math.abs(x + 0.25) < 0.8) continue; rect(x, -1.6, x + 0.5, 1.6, 'y'); } }
    return out;
  }

  window.SIGNS = {
    data: null,
    async init(SIM) {
      const C = SIM.Cesium, viewer = SIM.viewer, toRad = C.Math.toRadians;
      let data; try { data = await (await fetch('signs-data.json', { cache: 'no-cache' })).json(); } catch (e) { console.warn('signs: no signs-data.json', e); return; }
      this.data = data;

      // ---- texture atlas: one cell per distinct sign face, each drawn once ----
      const keys = ['_grey', ...new Set(data.signs.flatMap(s => s.plates))], rows = Math.ceil(keys.length / COLS);
      const cv = document.createElement('canvas'); cv.width = CELL * COLS; cv.height = CELL * rows; const g = cv.getContext('2d');
      const cell = {}; this.atlas = cv;
      keys.forEach((k, i) => { const x = (i % COLS) * CELL, y = Math.floor(i / COLS) * CELL; g.save(); g.translate(x + PAD, y + PAD); g.scale((CELL - 2 * PAD) / 100, (CELL - 2 * PAD) / 100);
        if (k === '_grey') { g.fillStyle = '#8d9399'; g.fillRect(-3, -3, 106, 106); cell[k] = { def: null }; }
        else { const def = signFor(k), a = def.w / def.h, W = a > 1 ? 100 * a : 100, H = a > 1 ? 100 : 100 / a;
          g.scale(100 / W, 100 / H); def.draw(g, W, H); cell[k] = { def }; }
        g.restore();
        const u0 = (x + PAD) / cv.width, u1 = (x + CELL - PAD) / cv.width, v1 = 1 - (y + PAD) / cv.height, v0 = 1 - (y + CELL - PAD) / cv.height;
        Object.assign(cell[k], { u0, u1, v0, v1 }); });

      // ---- heights of all poles (one terrain query) ----
      const carto = data.signs.map(s => C.Cartographic.fromDegrees(s.p[0], s.p[1]));
      try { await Promise.race([C.sampleTerrainMostDetailed(viewer.terrainProvider, carto), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20000))]); }
      catch (e) { console.warn('signs: terrain sampling failed, using globe heights', e); }

      // ---- one mesh for all signs: textured quads (front = face, back = grey), poles = crossed grey quads ----
      const pos = [], st = [], idx = []; let n = 0;
      const quad = (bl, br, tr, tl, c, flipU) => { for (const p of [bl, br, tr, tl]) pos.push(p.x, p.y, p.z);
        const [ua, ub] = flipU ? [c.u1, c.u0] : [c.u0, c.u1]; st.push(ua, c.v0, ub, c.v0, ub, c.v1, ua, c.v1); idx.push(n, n + 1, n + 2, n, n + 2, n + 3); n += 4; };
      const sc = new C.Cartesian3(), mk = (o, R, U, r, u) => { const p = C.Cartesian3.clone(o); C.Cartesian3.add(p, C.Cartesian3.multiplyByScalar(R, r, sc), p); C.Cartesian3.add(p, C.Cartesian3.multiplyByScalar(U, u, sc), p); return p; };
      data.signs.forEach((s, i) => {
        const h0 = carto[i].height != null && isFinite(carto[i].height) ? carto[i].height : SIM.groundAt(s.p[0], s.p[1]);
        const o = C.Cartesian3.fromDegrees(s.p[0], s.p[1], h0), m = C.Transforms.eastNorthUpToFixedFrame(o);
        const E = C.Cartesian3.fromElements(m[0], m[1], m[2]), N = C.Cartesian3.fromElements(m[4], m[5], m[6]), U = C.Cartesian3.fromElements(m[8], m[9], m[10]);
        const a = toRad(s.h + 90), f = toRad(s.h);
        const R = C.Cartesian3.add(C.Cartesian3.multiplyByScalar(E, Math.sin(a), new C.Cartesian3()), C.Cartesian3.multiplyByScalar(N, Math.cos(a), new C.Cartesian3()), new C.Cartesian3());
        const F = C.Cartesian3.add(C.Cartesian3.multiplyByScalar(E, Math.sin(f), new C.Cartesian3()), C.Cartesian3.multiplyByScalar(N, Math.cos(f), new C.Cartesian3()), new C.Cartesian3());
        const defs = s.plates.map(k => cell[k]), total = defs.reduce((t, c) => t + c.def.h + 0.05, 0), big = defs.some(c => c.def.w > 1.2);
        let top = (big ? 1.5 : 1.9) + total;
        const gc = cell._grey, pw = 0.035;   // pole
        quad(mk(o, R, U, -pw, -0.3), mk(o, R, U, pw, -0.3), mk(o, R, U, pw, top - 0.05), mk(o, R, U, -pw, top - 0.05), gc);
        quad(mk(o, F, U, -pw, -0.3), mk(o, F, U, pw, -0.3), mk(o, F, U, pw, top - 0.05), mk(o, F, U, -pw, top - 0.05), gc);
        const of = C.Cartesian3.add(o, C.Cartesian3.multiplyByScalar(F, -0.05, new C.Cartesian3()), new C.Cartesian3());   // plates sit just in front of the pole, facing oncoming traffic
        for (const c of defs) { const w = c.def.w / 2, y1 = top, y0 = top - c.def.h; top = y0 - 0.05;
          quad(mk(of, R, U, -w, y0), mk(of, R, U, w, y0), mk(of, R, U, w, y1), mk(of, R, U, -w, y1), c); }
      });
      if (n) {
        const P = new Float64Array(pos), geom = new C.Geometry({
          attributes: { position: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.DOUBLE, componentsPerAttribute: 3, values: P }),
                        st: new C.GeometryAttribute({ componentDatatype: C.ComponentDatatype.FLOAT, componentsPerAttribute: 2, values: new Float32Array(st) }) },
          indices: n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), primitiveType: C.PrimitiveType.TRIANGLES, boundingSphere: C.BoundingSphere.fromVertices(P) });
        const material = new C.Material({ translucent: false, fabric: { uniforms: { image: cv.toDataURL('image/png') },
          source: `czm_material czm_getMaterial(czm_materialInput materialInput) { czm_material m = czm_getDefaultMaterial(materialInput);
            vec4 c = texture(image, materialInput.st); if (c.a < 0.5) discard;
            vec3 rgb = gl_FrontFacing ? c.rgb : vec3(0.52, 0.55, 0.58);
            m.diffuse = czm_gammaCorrect(rgb); m.emission = vec3(0.0); m.alpha = 1.0; return m; }` } });
        this.primitive = viewer.scene.primitives.add(new C.Primitive({ geometryInstances: new C.GeometryInstance({ geometry: geom }), asynchronous: false,
          appearance: new C.MaterialAppearance({ material, flat: true, faceForward: false, translucent: false, closed: false,
            renderState: { depthTest: { enabled: true }, cull: { enabled: false } } }) }));
      }

      // ---- road markings draped on the terrain ----
      const col = { w: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#f4f4f0')), y: C.ColorGeometryInstanceAttribute.fromColor(C.Color.fromCssColorString('#f2c200')) };
      const inst = [];
      for (const m of data.marks) { const e = toRad(m.h + 90), f = toRad(m.h), kx = 111320 * Math.cos(toRad(m.p[1])), ky = 110540;
        for (const poly of markPolys(m)) { const flat = []; for (const [x, y] of poly.pts) flat.push(m.p[0] + (Math.sin(e) * x + Math.sin(f) * y) / kx, m.p[1] + (Math.cos(e) * x + Math.cos(f) * y) / ky);
          inst.push(new C.GeometryInstance({ geometry: new C.PolygonGeometry({ polygonHierarchy: new C.PolygonHierarchy(C.Cartesian3.fromDegreesArray(flat)), arcType: C.ArcType.GEODESIC }), attributes: { color: col[poly.c] } })); } }
      if (inst.length) this.marks = viewer.scene.groundPrimitives.add(new C.GroundPrimitive({ geometryInstances: inst, classificationType: C.ClassificationType.TERRAIN,
        appearance: new C.PerInstanceColorAppearance({ flat: true, translucent: false }) }));
      console.log(`signs: ${data.signs.length} poles, ${data.marks.length} markings (${inst.length} polygons)`);
    },
  };
})();
