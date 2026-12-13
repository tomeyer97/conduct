// SPIKE: procedural "Swiss village" look for the swissBUILDINGS3D blocks (no key, no new data source).
//   window.FACADES = { init(SIM), enable(on), busy(), debug() }      needs SIM.buildings (the buildings Cesium3DTileset) and SIM.viewer
// What it does (one Cesium CustomShader on the buildings tileset, everything computed per pixel):
//   * roofs  = the REAL roof, taken from the SWISSIMAGE aerial photo and projected straight down by world position
//              (a 5x5 mosaic of level-18 tiles around the car, ~0.4 m per pixel, plus a coarse level-16 mosaic for far roofs)
//   * walls  = plaster colour picked per building (hash of the building's feature id), a darker plinth, window rows every 2.8 m
//              above the ground with shutters, a door now and then on the ground floor
//   * ground height under each wall comes from a small height texture sampled from the loaded terrain (so plinth and floors sit on the ground)
// Honest limits: wall colours / window positions are plausible, not the real ones. Roof colours and shapes ARE the real ones.
(function () {
  const Z1 = 18, N1 = 5, Z2 = 16, N2 = 5, TP = 256, GC = 8, GN = N1 * GC;   // ground texture: GC x GC cells per level-18 tile (~13 m), aligned with the tiles so cells survive a mosaic shift
  const URL = (z, x, y) => `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/${z}/${x}/${y}.jpeg`;
  const MERC = 20037508.342789244;
  let SIM, C, shader, on = true, pending = 0, hooked = false;
  const dbg = { ortho1: 0, ortho2: 0, ground: 0, groundValid: 0, err: null };

  const FS = `
  float fhash(float n) { return fract(sin(n * 12.9898 + 4.1414) * 43758.5453); }
  float fhash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  vec3 fpal(float h) {            // plaster colours seen in Vaud villages
    if (h < 0.16) return vec3(0.93, 0.90, 0.82);     // cream
    if (h < 0.32) return vec3(0.90, 0.84, 0.70);     // beige
    if (h < 0.46) return vec3(0.93, 0.83, 0.58);     // ochre yellow
    if (h < 0.58) return vec3(0.92, 0.80, 0.74);     // pale pink
    if (h < 0.70) return vec3(0.88, 0.88, 0.86);     // white-grey
    if (h < 0.80) return vec3(0.86, 0.74, 0.62);     // salmon / sand
    if (h < 0.90) return vec3(0.80, 0.82, 0.76);     // grey-green
    return vec3(0.78, 0.76, 0.72);                    // stone grey
  }
  vec3 fshut(float h) {           // shutter colours
    if (h < 0.35) return vec3(0.20, 0.36, 0.26);     // dark green
    if (h < 0.60) return vec3(0.45, 0.20, 0.16);     // ox-blood
    if (h < 0.80) return vec3(0.36, 0.27, 0.20);     // brown
    return vec3(0.30, 0.38, 0.46);                    // grey-blue
  }
  float fground(vec2 uv) {        // metres; -1 if unknown. Manual bilinear over a (hi,lo,valid) byte texture
    if (u_o1.w < 0.5 || uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return -1.0;
    vec2 p = uv * ${GN}.0 - 0.5; vec2 i = floor(p), f = p - i; float s = 0.0, wsum = 0.0;
    for (int k = 0; k < 4; k++) { vec2 o = vec2(float(k - (k / 2) * 2), float(k / 2));
      vec4 t = texture(u_ground, (clamp(i + o, 0.0, ${GN - 1}.0) + 0.5) / ${GN}.0);
      float wt = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y) * step(0.5, t.b);
      s += wt * (t.r * 255.0 * 256.0 + t.g * 255.0) / 16.0; wsum += wt; }
    return wsum > 0.01 ? s / wsum : -1.0;
  }
  void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
    vec3 pEC = fsInput.attributes.positionEC;
    vec3 nEC = normalize(cross(dFdx(pEC), dFdy(pEC))); if (dot(nEC, pEC) > 0.0) nEC = -nEC;
    vec3 rel = u_enu * (czm_inverseViewRotation * pEC);          // metres east / north / up from the camera
    vec3 n = normalize(u_enu * (czm_inverseViewRotation * nEC));
    vec3 sun = normalize(u_enu * (czm_inverseViewRotation * czm_lightDirectionEC));
    vec2 w = u_camW.xy + rel.xy; float h = u_camW.z + rel.z; float dist = length(pEC);
    vec2 mo = vec2(rel.x, -rel.y) * u_k;                         // web-mercator offset from the camera (y down = image rows)
    vec2 uv1 = (u_o1.xy + mo) * u_o1.z, uv2 = (u_o2.xy + mo) * u_o2.z;
    vec2 st1 = vec2(uv1.x, u_flip > 0.5 ? 1.0 - uv1.y : uv1.y), st2 = vec2(uv2.x, u_flip > 0.5 ? 1.0 - uv2.y : uv2.y);   // u_flip stays 0: Cesium keeps typed-array rows as given (checked from above, shots/roofs-aerial.png)
    float fid = float(fsInput.featureIds.featureId_0) + floor(u_tileSeed);   // building id inside its tile
    float hb = fhash(fid), hb2 = fhash(fid + 17.0), hb3 = fhash(fid + 41.0);
    vec3 col;
    if (n.z > 0.25) {                                            // ---- roof: the real one from the aerial photo
      vec3 def = mix(vec3(0.50, 0.30, 0.24), vec3(0.42, 0.33, 0.30), hb);
      bool in1 = u_o1.w > 0.5 && uv1.x > 0.004 && uv1.y > 0.004 && uv1.x < 0.996 && uv1.y < 0.996;
      bool in2 = u_o2.w > 0.5 && uv2.x > 0.004 && uv2.y > 0.004 && uv2.x < 0.996 && uv2.y < 0.996;
      col = in1 ? texture(u_ortho1, st1).rgb : in2 ? texture(u_ortho2, st2).rgb : def;
      float sl = length(n.xy);
      if (sl > 0.12 && dist < 60.0) {                            // tile rows across the slope, only close up
        float s = dot(w, n.xy / sl) / n.z;                       // metres down the slope
        float row = fract(s / 0.34), cx = fract(dot(w, vec2(-n.y, n.x) / sl) / 0.24 + floor(s / 0.34) * 0.5);
        float m = 0.90 + 0.10 * smoothstep(0.0, 0.25, row) - 0.05 * step(0.92, cx);
        col *= mix(1.0, m, clamp(1.0 - dist / 60.0, 0.0, 1.0));
      }
      col *= 1.04;
    } else if (n.z < -0.3) {                                     // ---- underside
      col = vec3(0.35);
    } else {                                                     // ---- wall
      float g = fground(st1); bool hasG = g > 0.0; float ag = hasG ? h - g : 3.0;
      vec3 wall = fpal(hb);
      wall *= 0.975 + 0.035 * fhash2(floor(w * 9.0) + floor(h * 9.0));        // plaster grain
      float nl = length(n.xy); vec2 t = nl > 0.01 ? vec2(-n.y, n.x) / nl : vec2(1.0, 0.0);
      float u = dot(w, t);
      float cw = 2.5 + 0.9 * hb2;                                // window spacing of this building
      float cell = floor(u / cw), cx = (fract(u / cw) - 0.5) * cw;           // metres from the middle of the cell
      const float FH = 2.8; float fl = hasG ? floor(ag / FH) : floor(h / FH); float fy = hasG ? ag - fl * FH : h - fl * FH;
      float px = max(fwidth(u), fwidth(h));                      // metres per pixel: fade details that would alias
      float det = clamp(1.6 - px * 9.0, 0.0, 1.0);
      col = wall;
      if (hasG && ag < 0.55) col = wall * 0.62 + vec3(0.06);     // plinth
      bool door = hasG && fl < 0.5 && fhash(cell * 7.3 + fid) < 0.22;
      bool shut = hb3 < 0.72;
      float ww = 0.5, y0 = 0.95, y1 = 2.35;
      if (door) { ww = 0.52; y0 = 0.05; y1 = 2.15; }
      float ax = abs(cx);
      if (fl >= 0.0 && fy > y0 - 0.09 && fy < y1 + 0.09 && ax < ww + 0.09) {
        vec3 d = vec3(0.80, 0.79, 0.75);                         // stone surround
        if (fy > y0 && fy < y1 && ax < ww) {
          if (door) { d = mix(vec3(0.32, 0.22, 0.15), fshut(hb2), 0.5); if (ax < 0.03 || fy > y1 - 0.5) d *= 0.75; }
          else {
            float fx = (cx + ww) / (2.0 * ww), fyy = (fy - y0) / (y1 - y0);
            vec3 glass = mix(vec3(0.16, 0.20, 0.25), vec3(0.42, 0.50, 0.58), fyy * 0.7 + 0.3 * fhash(cell + fl * 3.0 + fid));
            bool frame = ax > ww - 0.06 || ax < 0.035 || fy < y0 + 0.06 || fy > y1 - 0.06 || abs(fyy - 0.62) < 0.02;
            d = frame ? vec3(0.93) : glass;
          }
        }
        col = mix(wall, d, det);
      } else if (shut && !door && fl >= 0.0 && fy > y0 && fy < y1 && ax >= ww + 0.09 && ax < ww + 0.09 + 0.46) {
        vec3 s = fshut(hb2) * (0.88 + 0.12 * step(0.5, fract((fy - y0) / 0.09)));   // louvres
        col = mix(wall, s, det);
      }
      if (hasG && ag > 0.55 && abs(fy) < 0.05 && fl > 0.5) col *= 0.93;   // faint floor line
      col *= 0.74 + 0.26 * max(dot(n, sun), 0.0) + 0.06 * n.z;
    }
    material.diffuse = pow(clamp(col, 0.0, 1.0), vec3(u_gamma));
    material.specular = vec3(0.0); material.roughness = 1.0; material.occlusion = 1.0;
  }`;

  // one square mosaic of orthophoto tiles around the camera, uploaded as a texture when complete
  function mosaic(z, n, uTex, uOrg, key) {
    const cv = document.createElement('canvas'); cv.width = cv.height = n * TP; const ctx = cv.getContext('2d', { willReadFrequently: true });
    const tile = 2 * MERC / (1 << z); let cur = null, gen = 0;
    return { z, n, tile, org: null,
      update(mx, my) {
        const tx = Math.floor((mx + MERC) / tile), ty = Math.floor((MERC - my) / tile), x0 = tx - (n >> 1), y0 = ty - (n >> 1), id = x0 + '/' + y0;
        if (id === cur) return; cur = id; const g = ++gen; let left = n * n; pending++;
        const done = () => { if (--left) return; pending--; if (g !== gen) return;
          try { const px = ctx.getImageData(0, 0, n * TP, n * TP);
            shader.setUniform(uTex, new C.TextureUniform({ typedArray: new Uint8Array(px.data.buffer), width: n * TP, height: n * TP, repeat: false,
              minificationFilter: C.TextureMinificationFilter.LINEAR, magnificationFilter: C.TextureMagnificationFilter.LINEAR }));
            this.org = [x0 * tile - MERC, MERC - y0 * tile]; dbg[key]++; } catch (e) { dbg.err = String(e); } };
        ctx.fillStyle = '#7a5a4a'; ctx.fillRect(0, 0, n * TP, n * TP);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const im = new Image(); im.crossOrigin = 'anonymous';
          im.onload = () => { if (g === gen) ctx.drawImage(im, i * TP, j * TP); done(); }; im.onerror = done; im.src = URL(z, x0 + i, y0 + j); }
      } };
  }

  function init(sim) {
    SIM = sim; C = SIM.Cesium;
    if (new URLSearchParams(location.search).get('facades') === '0') return;
    if (!SIM.buildings) { console.warn('FACADES: no SIM.buildings'); return; }
    const U = C.UniformType, blank = () => new C.TextureUniform({ typedArray: new Uint8Array(16), width: 2, height: 2, repeat: false });
    shader = new C.CustomShader({ lightingModel: C.LightingModel.UNLIT,
      uniforms: { u_enu: { type: U.MAT3, value: C.Matrix3.IDENTITY.clone() }, u_camW: { type: U.VEC3, value: new C.Cartesian3() }, u_k: { type: U.FLOAT, value: 1.45 },
        u_gamma: { type: U.FLOAT, value: 2.2 }, u_flip: { type: U.FLOAT, value: 0 }, u_tileSeed: { type: U.FLOAT, value: 0 },
        u_o1: { type: U.VEC4, value: new C.Cartesian4() }, u_o2: { type: U.VEC4, value: new C.Cartesian4() },
        u_ortho1: { type: U.SAMPLER_2D, value: blank() }, u_ortho2: { type: U.SAMPLER_2D, value: blank() }, u_ground: { type: U.SAMPLER_2D, value: blank() } },
      fragmentShaderText: FS });
    const m1 = mosaic(Z1, N1, 'u_ortho1', 'u_o1', 'ortho1'), m2 = mosaic(Z2, N2, 'u_ortho2', 'u_o2', 'ortho2');
    const ref = C.Cartesian3.fromDegrees(6.5073, 46.6148, 0), refInv = C.Matrix4.inverse(C.Transforms.eastNorthUpToFixedFrame(ref), new C.Matrix4());
    const enu = new C.Matrix4(), rot = new C.Matrix3(), rotT = new C.Matrix3(), cw = new C.Cartesian3(), carto = new C.Cartographic(), probe = new C.Cartographic();
    // Ground heights under the fine mosaic. STARTUP-LAG FIX: this used to ask the globe for 64 x 64 = 4096 heights in one go, every 4 s; each
    // globe.getHeight() walks every triangle of a terrain tile (~1 ms), so the page froze for seconds, again and again. Now:
    //   * heights are remembered per world cell (they do not change), so a mosaic shift only needs the newly covered strip;
    //   * the cells still unknown are sampled nearest-first under a small time budget per frame (more while the loading screen is up);
    //   * a cell first seen from far (coarse terrain) is sampled once more when the car comes close; unknown cells are retried every 3 s.
    const gdata = new Uint8Array(GN * GN * 4), gcache = new Map(); let gOrg = null, gList = [], gPos = 0, gDirty = false, gUp = 0, gRetry = 0, gFirst = false;
    const gput = (k, h) => { if (h > 0) { const v = Math.min(65535, Math.round(h * 16)); gdata[k] = v >> 8; gdata[k + 1] = v & 255; gdata[k + 2] = 255; gdata[k + 3] = 255; } else gdata[k + 2] = 0; };
    function gplan(mx, my, now) {      // which cells of the current window still need a height, nearest to the car first
      const cs = m1.tile / GC, X0 = Math.round((m1.org[0] + MERC) / cs), Y0 = Math.round((MERC - m1.org[1]) / cs); gList = []; gPos = 0;
      for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) { const key = (X0 + i) * 4194304 + (Y0 + j), c = gcache.get(key), k = (j * GN + i) * 4;
        const cx = m1.org[0] + (i + 0.5) * cs, cy = m1.org[1] - (j + 0.5) * cs, d = Math.hypot(cx - mx, cy - my) / 1.45;   // ~metres on the ground
        gput(k, c ? c.h : -1);
        if (!c || (c.h <= 0 && now - c.t > 3000) || (c.d > 150 && d < 110)) gList.push({ key, k, cx, cy, d }); }
      gList.sort((a, b) => a.d - b.d); gDirty = true;
      if (gcache.size > 12000) { const keep = new Set(); for (let j = 0; j < GN; j++) for (let i = 0; i < GN; i++) keep.add((X0 + i) * 4194304 + (Y0 + j)); for (const key of gcache.keys()) if (!keep.has(key)) gcache.delete(key); }
    }
    function ground(now, mx, my) {
      if (!m1.org) return;
      if (m1.org.join() !== gOrg) { gOrg = m1.org.join(); gplan(mx, my, now); gRetry = now; }
      else if (gPos >= gList.length && now - gRetry > 3000) { gRetry = now; gplan(mx, my, now); }
      if (gPos < gList.length) { const globe = SIM.viewer.scene.globe, t0 = performance.now(), budget = SIM.loading ? 7 : 1.2;
        do { const c = gList[gPos++]; probe.latitude = 2 * Math.atan(Math.exp(c.cy / 6378137)) - Math.PI / 2; probe.longitude = c.cx / 6378137;
          const hh = globe.getHeight(probe), h = hh == null || !(hh > 0) ? -1 : hh; gcache.set(c.key, { h, t: now, d: c.d }); gput(c.k, h); gDirty = true;
        } while (gPos < gList.length && performance.now() - t0 < budget);
        if (gPos >= gList.length) gFirst = true; }
      if (gDirty && (gPos >= gList.length || now - gUp > 500)) { gDirty = false; gUp = now; let ok = 0; for (let k = 2; k < gdata.length; k += 4) if (gdata[k]) ok++;
        dbg.ground++; dbg.groundValid = ok / (GN * GN); dbg.groundLeft = gList.length - gPos;
        shader.setUniform('u_ground', new C.TextureUniform({ typedArray: gdata.slice(), width: GN, height: GN, repeat: false,
          minificationFilter: C.TextureMinificationFilter.NEAREST, magnificationFilter: C.TextureMagnificationFilter.NEAREST })); }
    }
    function frame() {
      if (!on) return; const cam = SIM.viewer.camera, p = cam.positionWC;
      C.Transforms.eastNorthUpToFixedFrame(p, undefined, enu); C.Matrix4.getMatrix3(enu, rot); C.Matrix3.transpose(rot, rotT); shader.setUniform('u_enu', rotT);
      C.Cartographic.fromCartesian(p, undefined, carto); C.Matrix4.multiplyByPoint(refInv, p, cw); cw.z = carto.height; shader.setUniform('u_camW', cw);
      const mx = carto.longitude * 6378137, my = Math.log(Math.tan(Math.PI / 4 + carto.latitude / 2)) * 6378137;
      shader.setUniform('u_k', 1 / Math.cos(carto.latitude));
      m1.update(mx, my); m2.update(mx, my);
      for (const [m, u] of [[m1, 'u_o1'], [m2, 'u_o2']]) shader.setUniform(u, m.org ? new C.Cartesian4(mx - m.org[0], m.org[1] - my, 1 / (m.tile * m.n), 1) : new C.Cartesian4(0, 0, 1, 0));
      ground(performance.now(), mx, my);
    }
    SIM.buildings.customShader = shader;
    // register after core's own preRender listener (which places the camera), so the uniforms match the camera of the same frame
    const hook = () => { if (hooked) return; hooked = true; SIM.viewer.scene.preRender.addEventListener(frame); };
    SIM.viewer.scene.postRender.addEventListener(hook);
    FACADES.shader = shader; FACADES._groundDone = () => gFirst; console.info('FACADES: on');
  }
  const FACADES = window.FACADES = { init, _groundDone: () => true,
    enable(v) { on = !!v; if (SIM && SIM.buildings) SIM.buildings.customShader = on ? shader : undefined; },
    busy: () => pending > 0 || !dbg.ortho1 || !dbg.ground || !FACADES._groundDone(), debug: () => ({ ...dbg, pending }) };
})();
