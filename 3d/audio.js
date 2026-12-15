// Cossonay 3D Drive — sound: everything is synthesised with the Web Audio API (no audio files).
// window.AUDIO = { init(SIM), toggleMute(), setVolume(0..1), _debug(), _render(kind), _test }
//   M = mute / unmute · Shift+M = volume 40 / 70 / 100 %   (mute + volume are remembered in localStorage)
// What you hear (from inside a small petrol car, so everything is muffled):
//   engine (4 cylinders, 5 gears, load-dependent) · tyre rumble / hiss · wind · motorway drone · brake scrub / squeal / creak ·
//   other traffic, spatialised (HRTF) with Doppler and a whoosh when it passes close · pass chime, fault buzz, collision thud ·
//   a few birds at low speed in the villages.
// The graph is built on the first key press / click (browsers block audio before a user gesture).
// The same builders run in an OfflineAudioContext (AUDIO._render) so the sound can be checked numerically without speakers.
(() => {
  'use strict';
  const LS = { get(k, d) { try { const v = localStorage.getItem('3d:audio:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
               set(k, v) { try { localStorage.setItem('3d:audio:' + k, JSON.stringify(v)); } catch {} } };
  const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
  const rad = Math.PI / 180;
  let slew = 1;   // > 1 when the frame rate is low: longer ramps, so pitch and volume glide instead of stepping
  const sp = (p, v, t, tc) => p.setTargetAtTime(v, t, tc * slew);   // smooth ramp: no zipper noise
  // per-bus trims (AUDIO.mix.engine = 0 … to solo things while tuning)
  const mix = { engine: 1, road: 1, wind: 1, brakes: 1, traffic: 1, ui: 1, amb: 1,
    wet: 0, rain: 1 };   // weather: wet = 0..1 extra tyre hiss on a wet road (set by weather.js), rain = trim of weather.js's rain / wiper sounds

  // ------------------------------------------------------------------ engine / gearbox model (no audio in here)
  const KPH1000 = [0, 7.6, 13.8, 20.5, 27.5, 35.5];   // km/h per 1000 rpm in gears 1–5 (small petrol hatchback)
  const IDLE = 800;
  const mkEngine = () => ({ rpm: IDLE, gear: 1, shiftT: 0, since: 9, load: 0, thr: 0 });
  // dt s, v m/s, thr 0..1 (accelerator), brk bool -> updates E.rpm / E.gear / E.load (0 while the clutch is in)
  function engStep(E, dt, v, thr, brk) {
    const kmh = v * 3.6, geared = g => kmh / KPH1000[g] * 1000; E.since += dt; E.thr = thr;
    if (kmh < 1.5) { E.gear = 1; E.shiftT = 0; }
    else if (E.shiftT > 0) E.shiftT -= dt;
    else {
      const r = geared(E.gear), up = 1900 + thr * 1000;   // cruising: shifts early (~2100); foot down: ~2650–2900
      if (E.gear < 5 && r > up && E.since > 0.9 && geared(E.gear + 1) > 1150) { E.gear++; E.shiftT = 0.34; E.since = 0; }
      else if (E.gear > 1 && E.since > 0.6 && (r < (brk ? 1250 : 1100) || (thr > 0.8 && r < 1500 && geared(E.gear - 1) < 2400))) { E.gear--; E.shiftT = 0.26; E.since = 0; }
    }
    const shifting = E.shiftT > 0;
    let target = Math.max(IDLE, geared(E.gear));
    if (E.gear === 1) target = Math.max(target, IDLE + thr * 1100 * clamp(1 - kmh / 14, 0, 1));   // clutch slipping when moving off
    E.rpm += (target - E.rpm) * (1 - Math.exp(-dt / (shifting ? 0.13 : 0.07)));
    const L = shifting ? 0 : thr; E.load += (L - E.load) * (1 - Math.exp(-dt / (L < E.load ? 0.05 : 0.12)));
    return E;
  }
  // accelerator estimate from the motion (autopilot / free driving): acceleration + what it takes to hold the speed
  const loadFor = (a, v) => a < -0.35 || (v < 0.3 && a < 0.15) ? 0 : clamp(a / 2.2 + 0.12 + (v / 36) * (v / 36) * 0.35, 0, 1);

  // ------------------------------------------------------------------ shared buffers / waves (per context)
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function noiseBuffer(ctx, secs, pink, seed) {
    const n = Math.floor(ctx.sampleRate * secs), F = Math.floor(ctx.sampleRate * 0.05), raw = new Float32Array(n + F), r = rng(seed);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n + F; i++) { const w = r() * 2 - 1;
      if (!pink) { raw[i] = w * 0.5; continue; }
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852; b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898; raw[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926; }
    const buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = raw[i];
    for (let i = 0; i < F; i++) { const k = i / F; d[i] = raw[i] * k + raw[n + i] * (1 - k); }   // cross-fade: the loop has no click
    return buf;
  }
  function tickBuffer(ctx) {   // bicycle freewheel: 12 small clicks per second at rate 1
    const n = Math.floor(ctx.sampleRate), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0), r = rng(7);
    for (let c = 0; c < 12; c++) { const o = Math.floor(c * n / 12); for (let i = 0; i < 90; i++) d[o + i] = (r() * 2 - 1) * Math.exp(-i / 14) * 0.6; }
    return buf;
  }
  function engineWave(ctx) {   // one engine cycle (2 revolutions): firing orders strong, engine orders weaker, half orders a little (the burble)
    const N = 33, re = new Float32Array(N), im = new Float32Array(N), r = rng(3);
    for (let n = 1; n < N; n++) { let a;
      if (n % 4 === 0) a = n === 4 ? 0.75 : 1 / Math.pow(n / 4, 0.8); else if (n % 2 === 0) a = 0.2 / Math.pow(n / 2, 0.8); else a = 0.09 / Math.sqrt(n);
      const ph = r() * 6.283; re[n] = a * Math.cos(ph); im[n] = a * Math.sin(ph); }
    return ctx.createPeriodicWave(re, im);
  }
  function shaperCurve(k) { const n = 1024, c = new Float32Array(n), d = Math.tanh(k); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / d; } return c; }
  function limiterCurve() {   // input scaled by 0.5 before: clean up to ±0.6, then rounds off below ±0.98
    const n = 2048, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1) * 2 - 1) * 2, a = Math.abs(x);
      c[i] = Math.sign(x) * (a <= 0.6 ? a : 0.6 + 0.38 * Math.tanh((a - 0.6) / 0.38)); } return c;
  }
  function kit(ctx) {
    const res = { white: noiseBuffer(ctx, 3.1, false, 11), pink: noiseBuffer(ctx, 4.3, true, 23), tick: tickBuffer(ctx), wave: engineWave(ctx) };
    let off = 0;
    res.gain = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
    res.bq = (type, f, q, g) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; if (q != null) n.Q.value = q; if (g != null) n.gain.value = g; return n; };
    res.noise = (buf, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; off = (off + 0.731) % 2.9; s.start(0, off); return s; };
    res.chain = (...nodes) => { for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]); return nodes[nodes.length - 1]; };
    return res;
  }

  // ------------------------------------------------------------------ own car: engine, road, wind, brakes
  function buildCar(ctx, K, out) {
    const { gain: g, bq, noise, chain } = K, dbg = {};
    const cabin = bq('lowpass', 2600, 0.5); chain(cabin, bq('highpass', 38, 0.7), out);
    // engine: periodic wave at the cycle frequency + a sine on the firing frequency -> grit -> load-dependent lowpass -> cabin resonances
    const osc = ctx.createOscillator(); osc.setPeriodicWave(K.wave); osc.frequency.value = IDLE / 120;
    const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = IDLE / 30;
    const pre = g(0.6), shaper = ctx.createWaveShaper(); shaper.curve = shaperCurve(1.6); shaper.oversample = '2x';
    const lp = bq('lowpass', 350, 0.8), boom = bq('peaking', 112, 1.1, 4), body = bq('peaking', 330, 1.4, 3), eg = g(0);
    osc.connect(pre); chain(sub, g(0.2), pre); chain(pre, shaper, lp, boom, body, eg, cabin);
    // intake: noise pulsing with the firing, only under load
    const ibp = bq('bandpass', 450, 0.9), iam = g(0.6), ig = g(0);
    chain(noise(K.pink), ibp, iam, ig, cabin); chain(sub, g(0.4), iam.gain);
    // road: rumble (low), hiss (high, faster), wind, motorway drone
    const rlp = bq('lowpass', 120, 0.7), rg = g(0); chain(noise(K.pink), rlp, rg, cabin);
    const hbp = bq('bandpass', 1900, 0.6), hg = g(0); chain(noise(K.white), hbp, hg, cabin);
    const wbp = bq('bandpass', 600, 0.8), wg = g(0), gust = g(1); chain(noise(K.pink, 0.83), wbp, gust, wg, cabin);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.19; chain(lfo, g(0.18), gust.gain);
    const dbp = bq('bandpass', 92, 5), dg = g(0); chain(noise(K.pink, 0.91), dbp, dg, cabin);
    // brakes: tyre scrub (firm braking) and a squeal on top (emergency braking)
    const scr = bq('bandpass', 620, 1.4), scg = g(0); chain(noise(K.white, 0.77), scr, scg, cabin);
    const sq1 = bq('bandpass', 1050, 9), sq2 = bq('bandpass', 1720, 14), sqg = g(0), sqs = noise(K.white, 1.13); chain(sqs, sq1, sqg, cabin); chain(sqs, sq2, sqg);
    osc.start(); sub.start(); lfo.start();
    return { dbg,
      // s: { rpm, load 0..1, shifting, v m/s, decel m/s² (>0 = slowing), on 0..1 }
      set(s, t) {
        const rpm = s.rpm, rn = clamp((rpm - IDLE) / 3200, 0, 1), L = s.load, on = s.on, v = s.v;
        sp(osc.frequency, rpm / 120, t, 0.03); sp(sub.frequency, rpm / 30, t, 0.03);
        sp(pre.gain, 0.5 + 0.8 * L, t, 0.06);
        sp(lp.frequency, 320 + rpm * 0.15 + L * (450 + rpm * 0.22), t, 0.07);
        const e = dbg.engine = on * mix.engine * (0.05 + 0.02 * rn + L * (0.028 + 0.036 * rn)) * (s.shifting ? 0.75 : 1); sp(eg.gain, e, t, 0.05);
        sp(ibp.frequency, 380 + rpm * 0.18, t, 0.08); sp(ig.gain, dbg.intake = on * mix.engine * L * (0.04 + 0.12 * rn), t, 0.06);
        const road = on * mix.road;
        sp(rlp.frequency, 150 + v * 7, t, 0.2); sp(rg.gain, dbg.rumble = road * 0.22 * Math.pow(Math.min(v, 38) / 14, 0.9), t, 0.12);
        sp(hg.gain, dbg.hiss = road * (0.05 * Math.pow(clamp((v - 12) / 22, 0, 1.3), 1.6) + (mix.wet || 0) * 0.075 * Math.pow(clamp(v / 16, 0, 1.4), 1.2)), t, 0.15);   // weather: + spray hiss on the wet road, already at town speeds
        sp(wbp.frequency, 380 + v * 13, t, 0.3); sp(wg.gain, dbg.wind = on * mix.wind * 0.45 * Math.pow(clamp((v - 18) / 16, 0, 1.3), 2), t, 0.25);
        sp(dg.gain, dbg.drone = road * 0.12 * clamp((v - 27) / 7, 0, 1), t, 0.4);
        const grip = clamp(v / 4, 0, 1) * on * mix.brakes, dec = s.decel || 0;
        sp(scg.gain, dbg.scrub = grip * 0.11 * clamp((dec - 5) / 3, 0, 1), t, 0.06);
        sp(sqg.gain, dbg.squeal = grip * 0.5 * clamp((dec - 7.2) / 2, 0, 1), t, 0.05);
        sp(sq1.frequency, 950 + v * 9, t, 0.1); sp(sq2.frequency, 1600 + v * 12, t, 0.1);
      } };
  }

  // ------------------------------------------------------------------ other traffic: one spatialised voice per nearby vehicle
  const VK = {   // pitch: engine pitch factor · eng / tyre: loudness · lp: engine lowpass Hz · tick: freewheel
    car: { pitch: 1, eng: 0.5, tyre: 0.55, lp: 520 }, van: { pitch: 0.9, eng: 0.6, tyre: 0.65, lp: 460 },
    bus: { pitch: 0.62, eng: 0.78, tyre: 0.72, lp: 330 }, truck: { pitch: 0.55, eng: 0.88, tyre: 0.8, lp: 300 },
    bike: { pitch: 1, eng: 0, tyre: 0.05, lp: 500, tick: 1 } };
  function otherRpm(v) { const kmh = v * 3.6; if (kmh < 2) return 850; for (let g = 1; g <= 5; g++) { const r = kmh / KPH1000[g] * 1000; if (r <= 2600 || g === 5) return Math.max(900, r); } }
  function buildVoice(ctx, K, out, hrtf) {
    const { gain: g, bq, noise, chain } = K;
    const pan = ctx.createPanner(); pan.panningModel = hrtf ? 'HRTF' : 'equalpower'; pan.distanceModel = 'inverse'; pan.refDistance = 5; pan.rolloffFactor = 1.15; pan.maxDistance = 400;
    const vg = g(0); chain(vg, pan, out);
    const osc = ctx.createOscillator(); osc.setPeriodicWave(K.wave); osc.frequency.value = 10;
    const elp = bq('lowpass', 500, 0.7), eg = g(0); chain(osc, elp, eg, vg);
    const ns = noise(K.pink, 0.9 + Math.random() * 0.2), tbp = bq('bandpass', 900, 0.7), tg = g(0); chain(ns, tbp, tg, vg);
    const wbp = bq('bandpass', 1500, 1.1), wg = g(0); chain(ns, wbp, wg, vg);
    const tk = ctx.createBufferSource(); tk.buffer = K.tick; tk.loop = true; const tkg = g(0); chain(tk, bq('highpass', 1800, 0.7), tkg, vg);
    osc.start(); tk.start();
    const V = { actor: null, on: false, prevVr: 0, info: null,
      // c: { kind, x (m right), z (m, negative = ahead), dist, vr (radial speed, + = moving away), v (its speed), rel (closing speed magnitude) }
      set(c, t) {
        const k = VK[c.kind] || VK.car, dop = clamp(343 / (343 + c.vr), 0.75, 1.3), fresh = !V.on;
        if (fresh) { for (const p of [pan.positionX, pan.positionZ]) p.cancelScheduledValues(t); pan.positionX.setValueAtTime(c.x, t); pan.positionZ.setValueAtTime(c.z, t); V.prevVr = c.vr; }
        else { sp(pan.positionX, c.x, t, 0.05); sp(pan.positionZ, c.z, t, 0.05); }
        const tcF = fresh ? 0.001 : 0.05;
        sp(osc.frequency, otherRpm(c.v) / 120 * k.pitch * dop, t, tcF); sp(elp.frequency, k.lp * dop, t, tcF);
        sp(eg.gain, k.eng * (0.35 + 0.65 * Math.min(1, c.v / 12)), t, 0.1);
        sp(tbp.frequency, (650 + c.v * 28) * dop, t, tcF); sp(tg.gain, k.tyre * Math.pow(Math.min(1.7, c.v / 14), 1.6), t, 0.1);
        sp(tkg.gain, k.tick && c.v > 1 ? 0.5 : 0, t, 0.1); if (k.tick) sp(tk.playbackRate, clamp(c.v / 5, 0.4, 2.5), t, 0.1);
        sp(vg.gain, 1, t, 0.12); V.on = true;
        let whoosh = false;
        if (V.prevVr < -1 && c.vr >= -1 && c.dist < 11 && c.rel > 9 && !k.tick) { whoosh = true;   // closest approach of something fast
          const pk = 0.38 * Math.min(1, c.rel / 32) * Math.min(1.3, k.tyre / 0.55);
          wbp.frequency.cancelScheduledValues(t); wbp.frequency.setValueAtTime(2100, t); wbp.frequency.exponentialRampToValueAtTime(480, t + 0.7);
          wg.gain.cancelScheduledValues(t); wg.gain.setValueAtTime(0.0001, t); wg.gain.linearRampToValueAtTime(pk, t + 0.09); wg.gain.setTargetAtTime(0, t + 0.09, 0.2); }
        V.prevVr = c.vr; V.info = { kind: c.kind, dist: +c.dist.toFixed(1), x: +c.x.toFixed(1), z: +c.z.toFixed(1), doppler: +dop.toFixed(3), vr: +c.vr.toFixed(1) };
        return whoosh;
      },
      release(t) { if (!V.on) return; V.on = false; V.actor = null; V.info = null; sp(vg.gain, 0, t, 0.08); } };
    return V;
  }

  // ------------------------------------------------------------------ one-shot sounds
  function note(ctx, out, t, f, dur, vol, type = 'sine') {
    const o = ctx.createOscillator(), g = ctx.createGain(); o.type = type; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(vol, t + 0.012); g.gain.setTargetAtTime(0, t + 0.012, dur / 4);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.1); return o;
  }
  const UI = {
    crash(ctx, K, out, t, kmh = 30) {   // collision: boom + crunch + metal + (glass) + (debris), all scaled by impact speed
      const k = Math.max(0.15, Math.min(1.3, kmh / 55)), r = Math.random;
      const bus = K.gain(Math.min(1, 0.45 + 0.5 * k)); bus.connect(out);
      const boom = note(ctx, bus, t, 70, 0.25 + 0.5 * k, 0.9); boom.frequency.setValueAtTime(70, t); boom.frequency.exponentialRampToValueAtTime(28, t + 0.35 + 0.2 * k);
      const crunchDur = 0.12 + 0.55 * k;
      for (let i = 0; i < 3 + Math.round(5 * k); i++) {   // crumpling: grainy band-passed noise bursts
        const s0 = ctx.createBufferSource(); s0.buffer = K.white; const g = K.gain(0), bp = K.bq('bandpass', 500 + r() * 2200, 1.2 + r() * 2);
        const tt = t + r() * crunchDur; g.gain.setValueAtTime(0.0001, tt); g.gain.linearRampToValueAtTime(0.35 + 0.35 * k, tt + 0.005); g.gain.setTargetAtTime(0, tt + 0.01, 0.03 + 0.05 * r());
        K.chain(s0, bp, g, bus); s0.start(tt, r()); s0.stop(tt + 0.3); }
      if (k > 0.35) for (const f of [380, 1130, 1790, 2610, 3720]) {   // panels ringing: inharmonic metal partials
        const o = ctx.createOscillator(), g = K.gain(0); o.type = 'sine'; o.frequency.value = f * (0.95 + 0.1 * r());
        g.gain.setValueAtTime(0.0001, t + 0.01); g.gain.linearRampToValueAtTime(0.06 * k, t + 0.02); g.gain.setTargetAtTime(0, t + 0.03, 0.12 + 0.35 * k * r());
        K.chain(o, g, bus); o.start(t); o.stop(t + 2); }
      if (kmh > 35) for (let i = 0; i < 6 + Math.round(10 * k); i++) {   // breaking glass: bright short shards
        const s1 = ctx.createBufferSource(); s1.buffer = K.white; const g = K.gain(0), hp = K.bq('highpass', 3500 + r() * 4000, 0.7);
        const tt = t + 0.05 + r() * (0.25 + 0.4 * k); g.gain.setValueAtTime(0.0001, tt); g.gain.linearRampToValueAtTime(0.18 * k, tt + 0.002); g.gain.setTargetAtTime(0, tt + 0.004, 0.012 + 0.02 * r());
        K.chain(s1, hp, g, bus); s1.start(tt, r()); s1.stop(tt + 0.12); }
      if (kmh > 45) for (let i = 0; i < 5 + Math.round(6 * k); i++) {   // debris settling
        const tt = t + 0.4 + r() * 1.2; note(ctx, bus, tt, 900 + r() * 2500, 0.03 + 0.03 * k, 0.04 + 0.05 * r(), 'triangle'); }
    },
    chime(ctx, K, out, t) { for (const [f, dt] of [[783.99, 0], [1046.5, 0.14]]) { note(ctx, out, t + dt, f, 0.7, 0.11); note(ctx, out, t + dt, f * 2, 0.4, 0.025); } },
    buzz(ctx, K, out, t) { const lp = K.bq('lowpass', 900, 0.7); lp.connect(out); for (const [f, dt] of [[233.08, 0], [196, 0.15]]) note(ctx, lp, t + dt, f, 0.22, 0.12, 'triangle'); },
    thud(ctx, K, out, t) {
      const o = note(ctx, out, t, 95, 0.4, 0.55); o.frequency.setValueAtTime(95, t); o.frequency.exponentialRampToValueAtTime(36, t + 0.28);
      const s = ctx.createBufferSource(); s.buffer = K.white; const g = K.gain(0), lp = K.bq('lowpass', 520, 0.6);
      g.gain.setValueAtTime(0.5, t); g.gain.setTargetAtTime(0, t, 0.06); K.chain(s, lp, g, out); s.start(t, 0.3); s.stop(t + 0.5); },
    creak(ctx, K, out, t) {   // the last centimetres of a stop: pads settling
      const o = ctx.createOscillator(), g = K.gain(0), bp = K.bq('bandpass', 420, 4); o.type = 'sawtooth'; o.frequency.setValueAtTime(74, t); o.frequency.linearRampToValueAtTime(46, t + 0.2);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.05, t + 0.03); g.gain.setTargetAtTime(0, t + 0.08, 0.05); K.chain(o, bp, g, out); o.start(t); o.stop(t + 0.4); },
    tick(ctx, K, out, t, hi) {   // indicator relay: click (on) - clack (off). It used to be a 8 ms hiss at a fifth of this level, lost under engine and rain
      const s = ctx.createBufferSource(); s.buffer = K.white; const g = K.gain(0), bp = K.bq('bandpass', hi ? 2600 : 1900, 2.2);
      g.gain.setValueAtTime(0.9, t); g.gain.setTargetAtTime(0, t + 0.004, 0.012); K.chain(s, bp, g, out); s.start(t, 0.9); s.stop(t + 0.1);
      const o = ctx.createOscillator(), og = K.gain(0); o.type = 'triangle'; o.frequency.setValueAtTime(hi ? 420 : 300, t); o.frequency.exponentialRampToValueAtTime(hi ? 210 : 150, t + 0.03);   // the body of the relay
      og.gain.setValueAtTime(0.34, t); og.gain.setTargetAtTime(0, t + 0.006, 0.014); K.chain(o, og, out); o.start(t); o.stop(t + 0.12); },
    bird(ctx, K, out, t, r = Math.random) {
      const p = ctx.createStereoPanner(); p.pan.value = r() * 1.6 - 0.8; p.connect(out); const base = 2600 + r() * 1800, n = 2 + Math.floor(r() * 4); let tt = t;
      for (let i = 0; i < n; i++) { const o = ctx.createOscillator(), g = ctx.createGain(), d = 0.05 + r() * 0.07, f = base * (0.9 + r() * 0.3);
        o.frequency.setValueAtTime(f, tt); o.frequency.exponentialRampToValueAtTime(f * (r() < 0.5 ? 1.25 : 0.8), tt + d);
        g.gain.setValueAtTime(0.0001, tt); g.gain.linearRampToValueAtTime(0.035, tt + d * 0.3); g.gain.linearRampToValueAtTime(0.0001, tt + d);
        o.connect(g); g.connect(p); o.start(tt); o.stop(tt + d + 0.02); tt += d + 0.03 + r() * 0.09; } },
  };

  // ------------------------------------------------------------------ whole graph (real-time or offline)
  function buildGraph(ctx, o = {}) {
    const K = kit(ctx);
    const master = K.gain(o.vol ?? 1), pre = K.gain(0.5), lim = ctx.createWaveShaper(); lim.curve = limiterCurve();
    K.chain(pre, lim, master, ctx.destination);                     // soft limiter: nothing can clip
    const duck = K.gain(1); duck.connect(pre);                       // car + traffic + ambience are ducked while paused
    const ui = K.gain(1); ui.connect(pre);
    const carBus = K.gain(1); carBus.connect(duck);
    const trafLp = K.bq('lowpass', 1900, 0.5), trafBus = K.gain(0.5); K.chain(trafLp, trafBus, duck);   // heard through the car body
    const amb = K.bq('lowpass', 5200, 0.5), ambBus = K.gain(0.5); K.chain(amb, ambBus, duck);
    const car = buildCar(ctx, K, carBus), voices = [];
    for (let i = 0; i < (o.voices ?? 6); i++) voices.push(buildVoice(ctx, K, trafLp, o.hrtf !== false));
    return { ctx, K, master, duck, ui, carBus, trafBus, ambBus, amb, car, voices };
  }

  // ------------------------------------------------------------------ real-time state
  let SIM = null, G = null, inited = false, hinted = false;
  const A = { muted: !!LS.get('mute', false), vol: clamp(+LS.get('vol', 0.7) || 0.7, 0.1, 1), key: 'm' };
  const E = mkEngine();
  const kin = { v: 0, d: 0, a: 0, ri: -1, thr: 0, decel: 0, lastMove: 0 };
  const ev = { chime: 0, buzz: 0, thud: 0, crash: 0, whoosh: 0, creak: 0, bird: 0, tick: 0 };
  const vHist = [];
  let carT = 0, trafT = 0, birdT = 4, lastImpact = -9, lastCreak = -9, blink = 0, blinkPh = 0, wallT = 0, duckV = 1;

  function ensure() {
    if (G) { if (G.ctx.state === 'suspended' && !document.hidden && !A.muted) G.ctx.resume(); return G; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
    try { const ctx = new AC({ latencyHint: 'interactive' }); G = buildGraph(ctx, { vol: 0, hrtf: LS.get('hrtf', true) });
      sp(G.master.gain, A.muted ? 0 : A.vol, ctx.currentTime, 0.4);   // fades in
      if (A.muted || document.hidden) ctx.suspend(); else ctx.resume();
    } catch (e) { console.warn('audio: could not start', e); G = null; return null; }
    if (!hinted) { hinted = true; say(A.muted ? 'Sound is muted · M to unmute' : 'Sound on · M to mute', 2200); }
    return G;
  }
  function say(t, ms = 1500) { try { if (SIM && !SIM.state.paused && !SIM.loading) SIM.toast('🔊 ' + t, '', ms); } catch {} }   // never wipes a pause message
  function applyMaster() { if (!G) return; const t = G.ctx.currentTime;
    if (!A.muted && !document.hidden) G.ctx.resume();
    sp(G.master.gain, A.muted ? 0 : A.vol, t, 0.05);
    if (A.muted) setTimeout(() => { if (A.muted && G) G.ctx.suspend(); }, 400); }
  function toggleMute(m) { A.muted = m == null ? !A.muted : !!m; LS.set('mute', A.muted); ensure(); applyMaster(); say(A.muted ? 'Sound off · M to turn it on' : 'Sound on'); return A.muted; }
  function setVolume(v) { A.vol = clamp(+v || 0.7, 0.1, 1); LS.set('vol', A.vol); applyMaster(); return A.vol; }
  function play(name, ...args) { if (!G || A.muted || G.ctx.state !== 'running') return false; ev[name]++; UI[name](G.ctx, G.K, name === 'bird' ? G.amb : G.ui, G.ctx.currentTime + 0.01, ...args); return true; }

  function onKey(e) {
    ensure();
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !e.key || e.key.toLowerCase() !== A.key) return;
    const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
    if (e.shiftKey) { const nv = A.vol < 0.55 ? 0.7 : A.vol < 0.85 ? 1 : 0.4; setVolume(nv); if (A.muted) toggleMute(false); else say('Volume ' + Math.round(nv * 100) + ' %'); }
    else toggleMute();
  }

  // toasts: 's3' = fault (buzz, or a thud for a collision), 'ok' = passed (chime)
  let toastAt = 0;
  function onToast(el) {
    if (el.style.display === 'none' || !el.textContent) return;
    const now = performance.now(); if (now - toastAt < 350) return;
    const c = el.classList, txt = el.textContent;
    // collisions pause the drive with a 💥 message that often has no 's3' class: match the text first
    if (/💥|collision|crash|you hit|hit the|head-on/i.test(txt)) { toastAt = now; impact(); }
    else if (c.contains('s3')) { toastAt = now; if (/touched/i.test(txt)) impact(); else play('buzz'); }
    else if (c.contains('ok')) { toastAt = now; play('chime'); }
  }
  function impact() { if (wallT - lastImpact < 1.2) return; lastImpact = wallT; const kmh = Math.max(5, ...vHist.map(x => x[1] * 3.6)); play('crash', kmh); }

  function nearestActor() { const T = window.TRAFFIC; if (!T || !T.actors || !SIM.cameraPose) return 1e9; const p = SIM.cameraPose(); if (!p) return 1e9;
    let best = 1e9; const kx = 111320 * Math.cos(p.lat * rad);
    for (const a of T.actors) { if (a.removed) continue; const ll = a.lonlat, dx = (ll[0] - p.lon) * kx, dy = (ll[1] - p.lat) * 110540, d = Math.hypot(dx, dy) - (a.length || 4) / 2; if (d < best) best = d; }
    return best; }

  function tick(dt) {
    wallT += dt;
    const S = SIM.state, v = SIM.v || 0, d = SIM.d || 0;
    vHist.push([wallT, v]); while (vHist.length && wallT - vHist[0][0] > 1.2) vHist.shift();
    const active = S.mode === 'drive' && !SIM.loading, running = active && !S.paused;
    // --- kinematics (own acceleration estimate; jumps along the route are not braking)
    const jumped = S.ri !== kin.ri || Math.abs((d - kin.d) - v * dt) > 6, dv = v - kin.v;
    if (jumped || !running || dt <= 0) { kin.a = 0; }
    else if (dv < -2.5) {   // stopped dead in one frame: hit something?
      kin.a = 0; if (v < 0.3 && nearestActor() < 3) impact();
    } else kin.a += (dv / dt - kin.a) * (1 - Math.exp(-dt / 0.12));
    if (S.paused && kin.v > 1.5 && v === 0 && nearestActor() < 3) impact();
    // soft creak in the last moment of a gentle stop
    if (running && !jumped && kin.v > 0.05 && v <= 0.05 && dv > -1.2 && kin.a < -0.6 && kin.lastMove > 1 && wallT - lastCreak > 2) { lastCreak = wallT; play('creak'); }
    kin.lastMove = v > 0.5 ? kin.lastMove + dt : v <= 0.05 ? 0 : kin.lastMove;
    kin.v = v; kin.d = d; kin.ri = S.ri;
    // --- accelerator
    const est = loadFor(kin.a, v), powered = S.auto || !!SIM.poseProvider;
    kin.thr = !running ? 0 : S.keys.w ? Math.max(est, 0.75) : powered ? est : 0;
    kin.decel = running ? -kin.a : 0;
    engStep(E, dt, running ? v : 0, kin.thr, !!S.keys.s || kin.a < -1);
    if (!G || G.ctx.state !== 'running') return;
    const now = G.ctx.currentTime; slew = clamp(dt / 0.033, 1, 4);
    const dk = S.paused ? 0.12 : 1; if (dk !== duckV) { duckV = dk; sp(G.duck.gain, dk, now, 0.15); }
    carT -= dt; if (carT <= 0) { carT = 0.03;
      const wob = E.rpm < 1000 ? 9 * Math.sin(wallT * 4.4) + 5 * Math.sin(wallT * 11.9) : 0;
      G.car.set({ rpm: E.rpm + wob, load: E.load, shifting: E.shiftT > 0, v: active ? v : 0, decel: kin.decel, on: active ? 1 : 0 }, now); }
    trafT -= dt; if (trafT <= 0) { trafT = 0.045; traffic(now, active); }
    // --- indicator relay, if some module exposes one (state.indicator / blinker / signal)
    const ind = S.indicator || S.blinker || S.signal;
    if (ind && running) { blink -= dt; if (blink <= 0) { blink = 0.36; blinkPh ^= 1; play('tick', !!blinkPh); } } else { blink = 0; blinkPh = 0; }
    // --- a few birds when rolling slowly through a village
    birdT -= dt; if (birdT <= 0) { birdT = 2.5 + Math.random() * 6; let lim = 50; try { lim = SIM.limitAt(d) || 50; } catch {}
      if (running && v < 9 && lim <= 50 && mix.amb) play('bird'); }
  }

  const cand = [];
  function traffic(now, active) {
    const T = window.TRAFFIC, V = G.voices; let p = null; try { p = SIM.cameraPose && SIM.cameraPose(); } catch {}
    if (!T || !T.actors || !p || !active || !mix.traffic) { for (const vc of V) vc.release(now); return; }
    const kx = 111320 * Math.cos(p.lat * rad), h = (p.heading || 0) * rad, sh = Math.sin(h), ch = Math.cos(h);
    const hc = (p.carHeading ?? p.heading ?? 0) * rad, lvx = Math.sin(hc) * SIM.v, lvy = Math.cos(hc) * SIM.v;
    cand.length = 0;
    const lists = [T.actors, window.LIFE && Array.isArray(window.LIFE.actors) && window.LIFE.actors !== T.actors ? window.LIFE.actors : null];
    for (const list of lists) if (list) for (const a of list) {
      if (!a || a.removed || a.kind === 'ped' || a.static || a.pk) continue; const ll = a.lonlat; if (!ll) continue;
      const dx = (ll[0] - p.lon) * kx, dy = (ll[1] - p.lat) * 110540, d2 = dx * dx + dy * dy; if (d2 > 22500) continue;
      const av = a.v || 0; if (av < 0.2 && d2 > 900) continue;   // standing far away: silent
      cand.push({ a, dx, dy, d2, av }); }
    cand.sort((x, y) => x.d2 - y.d2); if (cand.length > V.length) cand.length = V.length;
    for (const vc of V) if (vc.on && !cand.some(c => c.a === vc.actor)) vc.release(now);
    for (const c of cand) {
      let vc = V.find(x => x.actor === c.a); if (!vc) { vc = V.find(x => !x.on); if (!vc) continue; vc.actor = c.a; }
      const dist = Math.max(1.5, Math.sqrt(c.d2)), ah = (c.a.heading || 0) * rad, rvx = Math.sin(ah) * c.av - lvx, rvy = Math.cos(ah) * c.av - lvy;
      const vr = (rvx * c.dx + rvy * c.dy) / dist, s = dist / Math.max(0.1, Math.sqrt(c.d2));   // never closer than 1.5 m (not inside the head)
      const fwd = c.dx * sh + c.dy * ch, right = c.dx * ch - c.dy * sh;
      if (vc.set({ kind: c.a.kind, x: right * s, z: -fwd * s, dist, vr, v: c.av, rel: Math.hypot(rvx, rvy) }, now)) ev.whoosh++;
    }
  }

  // ------------------------------------------------------------------ offline rendering (tests / tuning)
  function wav16(buf) {
    const ch = buf.numberOfChannels, n = buf.length, out = new DataView(new ArrayBuffer(44 + n * ch * 2)), W = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    W(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); W(8, 'WAVEfmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
    out.setUint32(24, buf.sampleRate, true); out.setUint32(28, buf.sampleRate * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); W(36, 'data'); out.setUint32(40, n * ch * 2, true);
    const cs = []; for (let c = 0; c < ch; c++) cs.push(buf.getChannelData(c)); let o = 44, peak = 0, bad = 0;
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const x = cs[c][i]; if (!(x === x) || !isFinite(x)) bad++; const a = Math.abs(x); if (a > peak) peak = a; out.setInt16(o, Math.round(clamp(x, -1, 1) * 32767), true); o += 2; }
    const u = new Uint8Array(out.buffer); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return { b64: btoa(s), peak, bad };
  }
  // kind: 'idle' | 'accel' (0 -> 80 km/h through the gears) | 'cruise120' | 'cruise50' | 'pass' (oncoming car at 50 + 50 km/h) | 'brake' | 'ui'
  async function render(kind, o = {}) {
    const dur = o.dur || { idle: 4, accel: 14, cruise120: 5, cruise50: 5, pass: 7, brake: 6, ui: 4 }[kind] || 5, sr = o.sr || 44100;
    const ctx = new OfflineAudioContext(2, Math.floor(sr * dur), sr), g = buildGraph(ctx, { vol: o.vol ?? 1, voices: kind === 'pass' ? 1 : 0, hrtf: o.hrtf });
    const e = mkEngine(), trace = [], dt = 0.02; let v = 0, whoosh = 0;
    const sc = t => { switch (kind) {   // -> [speed m/s, accel m/s², W held]
      case 'accel': { const a = v < 22.2 ? 2.75 * (1 - v / 46) : 0; return [Math.min(22.25, v + a * dt), a, a > 0]; }
      case 'cruise120': return [33.33, 0, false];
      case 'cruise50': case 'pass': return [13.89, 0, false];
      case 'brake': return t < 1 ? [20, 0, false] : [Math.max(0, v - (v < 3 ? 4.5 : o.decel || 8.5) * dt), v > 0 ? -(v < 3 ? 4.5 : o.decel || 8.5) : 0, false];
      default: return [0, 0, false]; } };
    if (kind !== 'accel' && kind !== 'idle' && kind !== 'ui') { const v0 = sc(0)[0]; for (let i = 0; i < 1500; i++) engStep(e, dt, Math.min(v0, i * dt * 2.5), 0.4, false); for (let i = 0; i < 100; i++) engStep(e, dt, v0, loadFor(0, v0), false); v = v0; }
    for (let i = 0, n = Math.floor(dur / dt); i < n; i++) { const t = i * dt, [nv, a, w] = sc(t); v = nv;
      const thr = w ? Math.max(loadFor(a, v), 0.75) : kind === 'idle' || kind === 'ui' ? 0 : loadFor(a, v);
      engStep(e, dt, v, thr, a < -1);
      g.car.set({ rpm: e.rpm, load: e.load, shifting: e.shiftT > 0, v, decel: Math.max(0, -a), on: 1 }, t);
      if (kind === 'pass') { const fwd = 110 - (13.89 + 13.89) * t, x = -3.2, dist = Math.max(1.5, Math.hypot(fwd, x)), vr = -(27.78 * fwd) / dist;   // it comes towards us on the left
        if (g.voices[0].set({ kind: o.actor || 'car', x, z: -fwd, dist, vr, v: 13.89, rel: 27.78 }, t)) whoosh++; }
      if (i % 5 === 0) trace.push({ t: +t.toFixed(2), rpm: Math.round(e.rpm), gear: e.gear, load: +e.load.toFixed(2), kmh: +(v * 3.6).toFixed(1) }); }
    if (kind === 'ui') { const r = rng(5); UI.chime(ctx, g.K, g.ui, 0.3); UI.buzz(ctx, g.K, g.ui, 1.3); UI.thud(ctx, g.K, g.ui, 2.1); UI.creak(ctx, g.K, g.ui, 2.8); UI.tick(ctx, g.K, g.ui, 3.2, true); UI.tick(ctx, g.K, g.ui, 3.56, false); UI.bird(ctx, g.K, g.amb, 3.7, r); }
    const buf = await ctx.startRendering(), w = wav16(buf);
    return { kind, sr, dur, trace, whoosh, peak: w.peak, bad: w.bad, wav: o.noWav ? null : w.b64 };
  }

  // ------------------------------------------------------------------ public
  window.AUDIO = {
    mix,
    init(sim) {
      if (inited || !sim) return; inited = true; SIM = sim;
      for (const t of ['keydown', 'pointerdown', 'click', 'touchstart']) addEventListener(t, t === 'keydown' ? onKey : () => ensure(), { capture: true, passive: true });
      document.addEventListener('visibilitychange', () => { if (!G) return; if (document.hidden) G.ctx.suspend(); else if (!A.muted) G.ctx.resume(); });
      const el = document.querySelector('#toast');
      if (el && window.MutationObserver) new MutationObserver(() => onToast(el)).observe(el, { attributes: true, attributeFilter: ['class', 'style'], childList: true, characterData: true, subtree: true });
      SIM.onTick(tick);
      // every collision in any module goes through SIM.pause('💥 …'): play the crash there too (impact() de-duplicates)
      const p0 = SIM.pause; if (p0 && !p0._crash) { SIM.pause = function (msg, cls) { try { if (msg && /💥|collision|head-on|you hit/i.test(String(msg))) { ensure(); impact(); } } catch (e) {} return p0.apply(this, arguments); }; SIM.pause._crash = true; }
    },
    toggleMute, setVolume,
    get graph() { return G; },   // weather: the live audio graph (null before the first key press) so weather.js can add rain / wiper sounds to G.duck
    get muted() { return A.muted; }, get volume() { return A.vol; }, get muteKey() { return A.key.toUpperCase(); },
    _debug() {
      return { ctx: G ? G.ctx.state : 'none', muted: A.muted, volume: A.vol, muteKey: A.key.toUpperCase(),
        rpm: Math.round(E.rpm), gear: E.gear, shifting: E.shiftT > 0, load: +E.load.toFixed(2), throttle: +kin.thr.toFixed(2), accel: +kin.a.toFixed(2), kmh: +(kin.v * 3.6).toFixed(1),
        gains: G ? { ...Object.fromEntries(Object.entries(G.car.dbg).map(([k, x]) => [k, +x.toFixed(4)])), master: +G.master.gain.value.toFixed(3), duck: duckV } : null,
        voices: G ? G.voices.filter(x => x.on).map(x => x.info) : [], events: { ...ev } };
    },
    _render: render,
    _engine: { mkEngine, engStep, loadFor },
    _test: { chime: () => play('chime'), buzz: () => play('buzz'), thud: () => play('thud'), creak: () => play('creak'), bird: () => play('bird'), tick: () => play('tick', true) },
  };
})();
