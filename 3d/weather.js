// Cossonay 3D Drive — weather: reduced visibility, rain, wipers, wet-road physics, rain sound, HUD badge.
//
// The preset comes from SETTINGS ('weather': sunny | overcast | rain | heavy | dusk; key O opens the panel, ?weather=heavy in the URL).
// API (window.WEATHER) — other modules only READ these (all valid before init):
//   WEATHER.preset      current preset name            WEATHER.rain   0..1 rain intensity
//   WEATHER.fog         0..1                           WEATHER.light  1 = bright day … 0.28 = dusk (traffic lamps show below 0.9)
//   WEATHER.wet         true = wet road                WEATHER.visibility  metres (Infinity when clear)
//   WEATHER.brake       strongest braking of the learner's car, m/s² (dry 6.5, wet 5.0, heavy rain 4.5)
//   WEATHER.brakeK      brake / 6.5 (1 dry): scales the autopilot's and the traffic guard's braking
//   WEATHER.gripK       bend-speed factor (1 dry, 0.93 wet, 0.88 heavy rain)
//   WEATHER.autoK       autopilot target-speed factor (1, 0.9 rain, 0.8 heavy rain + fog)
//   WEATHER.follow      following distance to keep, seconds (2 dry, 3 in rain)
//   WEATHER.stopDist(v) metres to stop from v (m/s) with full braking (no reaction time)
//   WEATHER.summary()   'Rain · visibility ~400 m · braking distance +30%'
//   WEATHER.set(name)   same as SETTINGS.set('weather', name)      WEATHER.wipers('auto' | 'off')   (key X toggles)
//   WEATHER.snap()      (tests) jump the visual transition to its end      WEATHER._dbg   counters for tests
// Visuals: one post-process stage (distance fog from the depth buffer + grading + screen-space rain streaks), Cesium fog / sky /
// sun-light / imagery tweaks (wet road = darker, less saturated aerial imagery), a 2D windscreen canvas (drops, mist film, wipers),
// lamp glows on the moving traffic. Sound: rain on the roof + drops + wiper swish / thunk (uses AUDIO.graph, added to AUDIO.mix.rain).
(() => {
  const P0 = { rain: 0, fog: 0, light: 1, vis: Infinity, wet: false, brake: 6.5, gripK: 1, autoK: 1, follow: 2, sat: 1, cfog: 0.00016, ic: '☀️', label: 'Sunny' };
  const PRE = {
    sunny: P0,
    overcast: { ...P0, fog: 0.2, light: 0.78, vis: 2000, sat: 0.72, cfog: 0.0004, ic: '☁️', label: 'Overcast' },
    rain: { ...P0, rain: 0.45, fog: 0.5, light: 0.64, vis: 400, wet: true, brake: 5.0, gripK: 0.93, autoK: 0.9, follow: 3, sat: 0.6, cfog: 0.0012, ic: '🌦', label: 'Rain' },
    heavy: { ...P0, rain: 1, fog: 1, light: 0.52, vis: 135, wet: true, brake: 4.5, gripK: 0.88, autoK: 0.8, follow: 3, sat: 0.45, cfog: 0.003, ic: '🌧', label: 'Heavy rain + fog' },
    dusk: { ...P0, rain: 0.6, fog: 0.55, light: 0.28, vis: 300, wet: true, brake: 5.0, gripK: 0.93, autoK: 0.9, follow: 3, sat: 0.5, cfog: 0.0015, dusk: true, ic: '🌆', label: 'Dusk + rain' },
  };
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v, rad = Math.PI / 180;
  const get = () => { const s = window.SETTINGS, n = s && s.get ? s.get('weather') : 'sunny'; return PRE[n] ? n : 'sunny'; };
  let name = get(), p = PRE[name];
  let SIM = null, C = null, viewer = null, S = null;
  const vis = { rain: p.rain, fog: p.fog, light: p.light, visInv: isFinite(p.vis) ? 1 / p.vis : 0, sat: p.sat, dusk: p.dusk ? 1 : 0 };   // eased towards the preset
  const dbg = { sweeps: 0, drops: 0, lamps: 0, tips: 0, stage: false, audio: false };

  const W = window.WEATHER = {
    presets: PRE, _dbg: dbg,
    get preset() { return name; }, get rain() { return p.rain; }, get fog() { return p.fog; }, get light() { return p.light; }, get wet() { return p.wet; },
    get visibility() { return p.vis; }, get brake() { return p.brake; }, get brakeK() { return p.brake / 6.5; }, get gripK() { return p.gripK; },
    get autoK() { return p.autoK; }, get follow() { return p.follow; },
    stopDist(v, brake = p.brake) { const lo = Math.min(4.5, brake), v1 = Math.min(v, 3); return Math.max(0, v * v - v1 * v1) / (2 * brake) + v1 * v1 / (2 * lo); },
    summary() { const extra = Math.round((6.5 / p.brake - 1) * 20) * 5;
      return name === 'sunny' ? 'Sunny · dry road' : `${p.label} · visibility ~${p.vis >= 1000 ? (p.vis / 1000) + ' km' : Math.round(p.vis / 10) * 10 + ' m'}${p.wet ? ` · braking distance +${extra}% · keep ${p.follow} s` : ' · dry road'}`; },
    set(n) { if (window.SETTINGS) SETTINGS.set('weather', n); else apply(n); },
    wipers(m) { if (m) { wip.mode = m === 'off' ? 'off' : 'auto'; } return wip.mode; },
    snap() { ease(1e9); applyScene(); },
  };

  // ------------------------------------------------------------------ preset -> physics + scene
  function apply(n) {
    name = PRE[n] ? n : 'sunny'; p = PRE[name];
    const F = window.FREEDRIVE; if (F && F.params) { F.params.brake = p.brake; F.params.latMax = 4.5 * p.gripK * p.gripK; }   // weather: free-steering grip
    const A = window.AUDIO; if (A && A.mix) A.mix.wet = p.wet ? 0.5 + 0.5 * p.rain : 0;                                     // weather: tyre hiss on the wet road
    document.body.dataset.wx = name;
    if (viewer) { try { viewer.clock.currentTime = C.JulianDate.fromIso8601(p.dusk ? '2026-06-15T19:05:00Z' : '2026-06-15T10:30:00Z'); } catch {} }
    badge(); if (window.SETTINGS && SETTINGS.render) SETTINGS.render();
    tipT = 0;
  }
  function ease(dt) { const k = Math.min(1, dt * 1.3), t = { rain: p.rain, fog: p.fog, light: p.light, visInv: isFinite(p.vis) ? 1 / p.vis : 0, sat: p.sat, dusk: p.dusk ? 1 : 0 };
    for (const key in t) { vis[key] += (t[key] - vis[key]) * k; if (Math.abs(t[key] - vis[key]) < 1e-5) vis[key] = t[key]; } }
  let stage = null, fogCol = null, tint = null, layer0 = null, light0 = 2, lastSig = '';
  function applyScene() {
    if (!viewer) return; const sc = viewer.scene, g = sc.globe, dk = vis.dusk, L = vis.light;
    const sig = [vis.rain, vis.fog, L, vis.visInv, vis.sat, dk].map(x => x.toFixed(4)).join(); if (sig === lastSig) return; lastSig = sig;
    const on = vis.visInv > 1e-6 || vis.rain > 0.005 || L < 0.995 || vis.sat < 0.995;
    if (stage) stage.enabled = on; dbg.stage = !!stage && on;
    // fog colour: grey daylight, blue-grey at dusk
    const b = 0.3 + 0.62 * L; fogCol.x = b * (0.96 - 0.22 * dk); fogCol.y = b * (0.98 - 0.12 * dk); fogCol.z = b * (1.0 + 0.12 * dk);
    tint.x = 1 - 0.16 * dk; tint.y = 1 - 0.07 * dk; tint.z = 1 + 0.1 * dk;
    sc.fog.density = 0.00016 + (p.cfog - 0.00016) * clamp(vis.fog * 1.2 + (name === 'overcast' ? 0.8 : 0), 0, 1); sc.fog.minimumBrightness = 0.35 * L;
    try { sc.light.intensity = light0 * (0.25 + 0.75 * L); } catch {}
    const sky = sc.skyAtmosphere; if (sky) { sky.brightnessShift = -0.55 * (1 - L); sky.saturationShift = -(1 - vis.sat) * 0.9; }
    g.atmosphereBrightnessShift = -0.5 * (1 - L); g.atmosphereSaturationShift = -(1 - vis.sat) * 0.8;
    // wet road look: the aerial imagery gets darker, flatter in colour and a little more contrasty (wet asphalt is darker than dry)
    if (layer0) { const w = clamp(vis.rain * 1.6, 0, 1); layer0.brightness = 1 - 0.2 * w - 0.12 * (1 - L); layer0.saturation = 1 - 0.3 * w; layer0.contrast = 1 + 0.12 * w; }
  }
  const FS = `
uniform sampler2D colorTexture; uniform sampler2D depthTexture;
uniform float u_visInv; uniform float u_light; uniform float u_sat; uniform float u_rain; uniform float u_time; uniform vec3 u_fog; uniform vec3 u_tint;
in vec2 v_textureCoordinates;
float wxHash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
float wxStreak(vec2 uv, float cols, float stretch, float speed, float dens) {
  uv.x += uv.y * 0.14;
  vec2 gq = vec2(uv.x * cols, uv.y * cols * stretch + u_time * speed);
  vec2 id = floor(gq), f = fract(gq);
  float h = wxHash(id);
  float x = abs(f.x - 0.5 - (wxHash(id + 7.3) - 0.5) * 0.7);
  return step(1.0 - dens, h) * smoothstep(0.07, 0.0, x) * smoothstep(0.0, 0.25, f.y) * smoothstep(1.0, 0.45, f.y) * (0.5 + 0.5 * h);
}
void main() {
  vec4 c = texture(colorTexture, v_textureCoordinates);
  vec3 col = c.rgb;
  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  // lamps (the glow billboards on the traffic: near-white or pure red) keep their colour and cut through the fog much further than the car itself
  float lamp = max(step(0.97, c.r) * step(0.9, c.g) * step(0.7, c.b), step(0.55, c.r - max(c.g, c.b)) * step(0.75, c.r));
  col = mix(mix(vec3(lum), col, u_sat) * (0.3 + 0.7 * u_light) * u_tint, c.rgb, lamp);
  float depth = czm_unpackDepth(texture(depthTexture, v_textureCoordinates));
  float dist = 1.0e7;
  if (depth > 0.0 && depth < 1.0) { vec4 ec = czm_windowToEyeCoordinates(gl_FragCoord.xy, depth); dist = length(ec.xyz / ec.w); }
  float f = 1.0 - exp(-pow(dist * u_visInv * 2.2 * (1.0 - 0.62 * lamp), 1.3));
  col = mix(col, u_fog, clamp(f, 0.0, 1.0));
  if (u_rain > 0.01) {
    vec2 uv = v_textureCoordinates * vec2(czm_viewport.z / czm_viewport.w, 1.0);
    float s = wxStreak(uv, 46.0, 0.05, 2.6, 0.10 + 0.45 * u_rain) * 0.5 + wxStreak(uv + 3.7, 95.0, 0.07, 3.4, 0.12 + 0.5 * u_rain) * 0.32 + wxStreak(uv + 9.1, 170.0, 0.09, 4.4, 0.15 + 0.5 * u_rain) * 0.2;
    col = mix(col, u_fog * 1.18 + 0.08, clamp(s * (0.35 + 0.5 * u_rain), 0.0, 0.6));
    col = mix(vec3(dot(u_fog, vec3(0.333))), col, 1.0 - 0.1 * u_rain);
  }
  out_FragColor = vec4(col, c.a);
}`;
  function makeStage() {
    fogCol = new C.Cartesian3(0.8, 0.82, 0.85); tint = new C.Cartesian3(1, 1, 1);
    try { stage = new C.PostProcessStage({ name: 'wx_weather', fragmentShader: FS, uniforms: {
        u_visInv: () => vis.visInv, u_light: () => vis.light, u_sat: () => vis.sat, u_rain: () => vis.rain, u_time: () => (performance.now() / 1000) % 600, u_fog: () => fogCol, u_tint: () => tint } });
      stage.enabled = false; viewer.scene.postProcessStages.add(stage); } catch (e) { console.warn('weather: post-process stage failed', e); stage = null; }
  }

  // ------------------------------------------------------------------ windscreen: drops, mist film, wipers (2D canvas over the 3D view)
  let cv = null, cx = null, sprite = null, cw = 0, chh = 0;
  const drops = []; let film = 0, spawnAcc = 0;
  const wip = { mode: 'auto', t: -1, dur: 0.9, wait: 1, ang: 0.05, prev: 0.05, half: false };
  const A0 = 0.05, A1 = 1.72;   // blade angle: rest (flat, pointing right) … top (just past vertical)
  function makeGlass() {
    cv = document.createElement('canvas'); cv.id = 'wxGlass'; cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:3;pointer-events:none;display:none';
    const host = document.querySelector('#cesium'); host.parentNode.insertBefore(cv, host.nextSibling); cx = cv.getContext('2d');
    sprite = document.createElement('canvas'); sprite.width = sprite.height = 32; const s = sprite.getContext('2d');
    let g = s.createRadialGradient(16, 17, 2, 16, 16, 15); g.addColorStop(0, 'rgba(225,235,245,.10)'); g.addColorStop(0.75, 'rgba(200,214,228,.30)'); g.addColorStop(0.93, 'rgba(30,40,52,.42)'); g.addColorStop(1, 'rgba(30,40,52,0)');
    s.fillStyle = g; s.beginPath(); s.arc(16, 16, 15, 0, 7); s.fill();
    g = s.createRadialGradient(11, 10, 0, 11, 10, 6); g.addColorStop(0, 'rgba(255,255,255,.85)'); g.addColorStop(1, 'rgba(255,255,255,0)'); s.fillStyle = g; s.beginPath(); s.arc(11, 10, 6, 0, 7); s.fill();
    const st = document.createElement('style'); st.textContent = `body.fly #wxGlass{display:none!important}
#wxBadge{position:absolute;left:12px;top:270px;z-index:10;padding:6px 10px;font-size:12px;color:#c9d1dc;line-height:1.3;background:rgba(15,17,21,.9);border:1px solid #2a2f3a;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);pointer-events:none}#wxBadge b{color:#e8eaed;font-size:13px}#wxBadge:empty,body.fly #wxBadge{display:none}
body[data-wx=overcast] .ckM canvas{filter:saturate(.7) brightness(.85)}body[data-wx=rain] .ckM canvas{filter:saturate(.55) brightness(.7) contrast(.9)}
body[data-wx=heavy] .ckM canvas{filter:saturate(.4) brightness(.62) contrast(.75) blur(.6px)}body[data-wx=dusk] .ckM canvas{filter:saturate(.5) brightness(.36) contrast(.9)}`; document.head.appendChild(st);
  }
  const pivots = () => { const L = Math.min(cw * 0.36, chh * 0.7), y = chh * 0.845; return [[cw * 0.14, y, L], [cw * 0.5, y, L]]; };
  function glass(dt) {
    const R = vis.rain, show = (R > 0.02 || drops.length > 0 || film > 0.004) && S.mode === 'drive';
    if (!show) { if (cv.style.display !== 'none') cv.style.display = 'none'; return; }
    if (cv.style.display === 'none') cv.style.display = 'block';
    const w = cv.clientWidth, h = cv.clientHeight; if (w !== cw || h !== chh) { cw = cv.width = w; chh = cv.height = h; }
    // new drops (more with rain and with speed), big ones run down
    spawnAcc += dt * R * (26 + Math.min(30, SIM.v) * 1.2) * (cw * chh / 9e5);
    while (spawnAcc >= 1 && drops.length < 260) { spawnAcc -= 1; const big = Math.random() < 0.16; drops.push({ x: Math.random() * cw, y: Math.random() * chh * 0.86, r: big ? 4 + Math.random() * 3.5 : 1.4 + Math.random() * 2.4, vy: 0, a: 1 }); dbg.drops++; }
    if (spawnAcc > 3) spawnAcc = 3;
    film = R > 0.02 ? Math.min(0.2, film + dt * R * 0.07) : Math.max(0, film - dt * 0.12);   // the glass dries when the rain stops
    // wipers
    const P = pivots();
    if (wip.mode === 'auto' && R > 0.03) { const cont = R >= 0.8;
      if (wip.t < 0) { wip.wait -= dt; if (wip.wait <= 0) { wip.t = 0; wip.dur = cont ? 0.8 : 1.0; wip.half = false; dbg.sweeps++; sound('swish', wip.dur * 0.45); } }
    }
    wip.prev = wip.ang;
    if (wip.t >= 0) { wip.t += dt; const u = wip.t / wip.dur, sm = x => x * x * (3 - 2 * x);
      if (u >= 1) { wip.t = -1; wip.ang = A0; wip.wait = R >= 0.8 ? 0.12 : R >= 0.5 ? 1.1 : 2.6; sound('thunk'); }
      else { wip.ang = u < 0.45 ? A0 + (A1 - A0) * sm(u / 0.45) : A1 - (A1 - A0) * sm((u - 0.45) / 0.55); if (u >= 0.45 && !wip.half) { wip.half = true; sound('swish', wip.dur * 0.5); } }
      const lo = Math.min(wip.prev, wip.ang) - 0.04, hi = Math.max(wip.prev, wip.ang) + 0.04;
      for (let k = drops.length - 1; k >= 0; k--) { const d = drops[k]; for (const [px, py, L] of P) { const dx = d.x - px, dy = py - d.y, r = Math.hypot(dx, dy); if (r < L * 0.16 || r > L) continue; const a = Math.atan2(dy, dx); if (a >= lo && a <= hi) { drops.splice(k, 1); break; } } }
      if (wip.half) film = Math.min(film, 0.02);
    } else wip.ang = A0;
    // draw
    cx.clearRect(0, 0, cw, chh);
    if (film > 0.004) { cx.fillStyle = `rgba(${Math.round(150 + 60 * vis.light)},${Math.round(160 + 60 * vis.light)},${Math.round(172 + 60 * vis.light)},${film.toFixed(3)})`; cx.fillRect(0, 0, cw, chh); }
    for (let k = drops.length - 1; k >= 0; k--) { const d = drops[k];
      if (d.r > 4) { d.vy = Math.min(90, d.vy + (10 + Math.random() * 60) * dt); d.y += d.vy * dt; d.x += (Math.random() - 0.5) * 0.6; d.r -= dt * 0.15; }
      else d.a -= dt * 0.035;
      if (R <= 0.02) d.a -= dt * 0.5;
      if (d.y > chh * 0.9 || d.a <= 0.05 || d.r < 1) { drops.splice(k, 1); continue; }
      cx.globalAlpha = d.a; cx.drawImage(sprite, d.x - d.r, d.y - d.r * 1.15, d.r * 2, d.r * 2.3); }
    cx.globalAlpha = 1;
    if (R > 0.03 || wip.t >= 0) { cx.lineCap = 'round';
      for (const [px, py, L] of P) { const c = Math.cos(wip.ang), s = Math.sin(wip.ang);
        cx.strokeStyle = 'rgba(10,12,15,.92)'; cx.lineWidth = Math.max(4, cw / 260); cx.beginPath(); cx.moveTo(px, py); cx.lineTo(px + c * L * 0.62, py - s * L * 0.62); cx.stroke();
        cx.strokeStyle = 'rgba(8,9,12,.96)'; cx.lineWidth = Math.max(5, cw / 190); cx.beginPath(); cx.moveTo(px + c * L * 0.16, py - s * L * 0.16); cx.lineTo(px + c * L, py - s * L); cx.stroke(); } }
  }

  // ------------------------------------------------------------------ lamps on the moving traffic (rain / dusk / overcast)
  let lamps = null, glow = null; const lampPool = [], sp3 = { x: 0, y: 0, z: 0 };
  function makeLamps() { const c = document.createElement('canvas'); c.width = c.height = 64; const s = c.getContext('2d'), g = s.createRadialGradient(32, 32, 1, 32, 32, 31);
    g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.3, 'rgba(255,255,255,1)'); g.addColorStop(0.5, 'rgba(255,255,255,.3)'); g.addColorStop(1, 'rgba(255,255,255,0)'); s.fillStyle = g; s.fillRect(0, 0, 64, 64); glow = c;
    try { lamps = new C.BillboardCollection({ scene: viewer.scene }); viewer.scene.primitives.add(lamps); sp3.c = new C.Cartesian3(); } catch (e) { console.warn('weather: lamps failed', e); lamps = null; } }
  const HEAD = [1, 0.96, 0.82], TAIL = [1, 0.12, 0.1];
  function updateLamps() {
    if (!lamps) return; const T = window.TRAFFIC, pose = SIM.cameraPose && SIM.cameraPose(); let n = 0;
    const str = clamp((1 - vis.light) * 2.2 + vis.rain * 0.6 + vis.fog * 0.3, 0, 1);
    if (T && T.actors && pose && str > 0.05 && S.mode === 'drive') { const kx = 111320 * Math.cos(pose.lat * rad), max = SIM.quality <= 0 ? 16 : 40;
      for (const a of T.actors) { if (n >= max * 2) break; if (a.removed || a.static || a.blocked || !a.model || a.kind === 'ped' || a.h == null) continue;
        const ll = a.lonlat, dx = (ll[0] - pose.lon) * kx, dy = (ll[1] - pose.lat) * 110540, d2 = dx * dx + dy * dy; if (d2 > 380 * 380) continue;
        const front = -(dx * a.hx + dy * a.hy) > 0, bike = a.kind === 'bike', col = front ? HEAD : TAIL, off = (a.hl + 0.1) * (front ? 1 : -1), lat = bike ? 0 : Math.max(0.5, a.hw - 0.28), up = a.kind === 'bus' || a.kind === 'truck' ? 0.85 : bike ? 0.95 : 0.68;
        for (const sgn of bike ? [0] : [-1, 1]) { let b = lampPool[n]; if (!b) { b = lampPool[n] = lamps.add({ image: glow, show: false, scaleByDistance: new C.NearFarScalar(6, 1.5, 380, 0.2) }); b._c = new C.Color(); }
          const ex = a.hx * off + a.hy * lat * sgn, ny = a.hy * off - a.hx * lat * sgn;
          b.position = C.Cartesian3.fromDegrees(ll[0] + ex / kx, ll[1] + ny / 110540, a.h + up, undefined, sp3.c);
          const sz = (front ? 44 : 30) * (bike ? 0.6 : 1); b.width = sz; b.height = sz;
          b._c.red = col[0]; b._c.green = col[1]; b._c.blue = col[2]; b._c.alpha = 0.5 + 0.5 * str; b.color = b._c; b.show = true; n++; } } }
    for (let k = n; k < lampPool.length; k++) if (lampPool[k].show) lampPool[k].show = false;
    dbg.lamps = n;
  }

  // ------------------------------------------------------------------ sound: rain on the roof, single drops, wiper swish / thunk
  let au = null, dropT = 0;
  function audio() { const A = window.AUDIO, G = A && A.graph; if (!G) return null; if (au && au.G === G) return au;
    try { const K = G.K, out = K.gain(1); out.connect(G.duck);
      const roof = K.gain(0); K.chain(K.noise(K.white, 1.07), K.bq('highpass', 1500, 0.5), K.bq('lowpass', 6200, 0.5), roof, out);
      const body = K.gain(0); K.chain(K.noise(K.pink, 1.21), K.bq('bandpass', 430, 0.6), body, out);
      au = { G, out, roof, body }; dbg.audio = true; } catch (e) { console.warn('weather: audio failed', e); au = { G }; }
    return au; }
  function sound(kind, dur) { const a = audio(); if (!a || !a.out || a.G.ctx.state !== 'running') return; const ctx = a.G.ctx, K = a.G.K, t = ctx.currentTime + 0.01, m = (window.AUDIO.mix.rain ?? 1);
    try {
      if (kind === 'swish') { const s = ctx.createBufferSource(); s.buffer = K.pink; const bp = K.bq('bandpass', 520, 1.2), g = K.gain(0);
        bp.frequency.setValueAtTime(480, t); bp.frequency.linearRampToValueAtTime(1150, t + dur * 0.55); bp.frequency.linearRampToValueAtTime(600, t + dur);
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.16 * m, t + dur * 0.3); g.gain.linearRampToValueAtTime(0.0001, t + dur); K.chain(s, bp, g, a.out); s.start(t, Math.random() * 2); s.stop(t + dur + 0.05); }
      else if (kind === 'thunk') { const o = ctx.createOscillator(), g = K.gain(0); o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(62, t + 0.07);
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.14 * m, t + 0.006); g.gain.setTargetAtTime(0, t + 0.02, 0.025); o.connect(g); g.connect(a.out); o.start(t); o.stop(t + 0.2); }
      else { const s = ctx.createBufferSource(); s.buffer = K.white; const bp = K.bq('bandpass', 1700 + Math.random() * 3600, 3), g = K.gain(0);
        g.gain.setValueAtTime((0.03 + Math.random() * 0.1) * m, t); g.gain.setTargetAtTime(0, t, 0.006 + Math.random() * 0.012); K.chain(s, bp, g, a.out); s.start(t, Math.random() * 2.5); s.stop(t + 0.09); }
    } catch {} }
  function audioTick(dt) { const a = audio(); if (!a || !a.out) return; const ctx = a.G.ctx; if (ctx.state !== 'running') return; const t = ctx.currentTime, R = vis.rain, m = (window.AUDIO.mix.rain ?? 1), on = S.mode === 'drive' && !SIM.loading ? 1 : 0;
    a.roof.gain.setTargetAtTime(on * m * 0.11 * Math.pow(R, 0.8), t, 0.3); a.body.gain.setTargetAtTime(on * m * 0.16 * R, t, 0.3);
    if (R > 0.02 && on) { dropT -= dt; let n = 0; while (dropT <= 0 && n++ < 4) { dropT += (0.02 + Math.random() * 0.16) / (0.25 + R); sound('drop'); } } }

  // ------------------------------------------------------------------ HUD badge + "adapt your speed" tip
  let badgeEl = null, tipT = 0, tipCool = 0;
  function badge() { if (!badgeEl) return; if (name === 'sunny') { badgeEl.innerHTML = ''; return; }
    const extra = Math.round((6.5 / p.brake - 1) * 20) * 5, v = p.vis >= 1000 ? (p.vis / 1000) + ' km' : Math.round(p.vis / 10) * 10 + ' m';
    badgeEl.innerHTML = `<b>${p.ic} ${p.label}</b> · visibility ~${v}${p.wet ? `<br>braking distance +${extra}% · keep ${p.follow} s behind` : ''}`; }
  function tip(dt) { tipCool -= dt; if (p.vis > 320 || S.paused || S.mode !== 'drive' || S.auto) { tipT = 0; return; }
    const lim = SIM.limitAt(SIM.d) || 50, kmh = SIM.v * 3.6, stop = SIM.v * 1.0 + W.stopDist(SIM.v);   // 1 s reaction + braking
    const hot = (lim >= 50 && kmh >= lim - 3) || stop > p.vis * 0.75;
    tipT = hot ? tipT + dt : Math.max(0, tipT - dt * 2);
    if (tipT > 4 && tipCool <= 0) { tipT = 0; tipCool = 45; dbg.tips++;
      SIM.toast(`⚠ Adapt your speed to the visibility (Art. 32 SVG): at ${Math.round(kmh)} km/h you need ~${Math.round(stop)} m to stop on the wet road, you see ~${Math.round(p.vis / 10) * 10} m`, '', 5000); } }

  // ------------------------------------------------------------------ wiring
  function tick(dt) {
    ease(dt); applyScene();
    try { glass(dt); } catch (e) { console.error('weather glass', e); }
    try { updateLamps(); } catch (e) { console.error('weather lamps', e); }
    try { audioTick(dt); } catch (e) {}
    if (!SIM.loading) tip(dt);
  }
  W._tick = tick;
  W.init = sim => {
    SIM = sim; C = SIM.Cesium; viewer = SIM.viewer; S = SIM.state;
    try { light0 = viewer.scene.light.intensity || 2; } catch {}
    try { layer0 = viewer.imageryLayers.get(0); } catch {}
    makeStage(); makeGlass(); makeLamps();
    badgeEl = document.createElement('div'); badgeEl.id = 'wxBadge'; badgeEl.style.display = 'none';   /* the visibility / braking-distance badge is no longer shown */ document.body.appendChild(badgeEl);
    if (window.SETTINGS) SETTINGS.on('weather', n => { apply(n); SIM.toast(`${p.ic} ${W.summary()}`, '', 2600); });
    addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !e.key || e.key.toLowerCase() !== 'x') return;
      const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
      wip.mode = wip.mode === 'auto' ? 'off' : 'auto'; wip.wait = 0; SIM.toast(wip.mode === 'auto' ? 'Wipers: automatic' : 'Wipers: off', '', 1400); });
    apply(get()); W.snap();
    SIM.onTick(tick);
    setTimeout(() => apply(name), 0);   // FREEDRIVE / AUDIO are initialised after this module: push the physics once more
  };
})();
