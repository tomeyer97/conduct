// Cossonay 3D Drive — telemetry: a flight recorder for every drive, and the data for the replay viewer (replay.html).
//
// ON by default. One SESSION = one drive (route loaded -> route switch / arrival / F9). While you drive it records
//   - SAMPLES at 10 Hz into preallocated typed arrays: t (s since the session start), d (m along the route), lon, lat, hdg (car heading),
//     v (m/s), lim (km/h), acc (m/s²), steer (-1..1), gear (1 = D, -1 = R), look / pitch (head, deg), sig (-1 left, 0, 1 right),
//     flags (bits: 1 autopilot, 2 free steering, 4 paused, 8 fly, 16 off route, 32 loading, 64 W, 128 S, 256 steer-left key, 512 steer-right key,
//     1024 "keep right" warning), fps, off (m off the route line), side (m right of the centre line)
//   - EVENTS (never per frame): toast (text + class: s3 = fault, ok, '' = info / ⚠ warning), toastEnd, bend (core's "too fast for the bend" chip),
//     voice (every French line: directions, examiner reactions with their category, parking), key (edge events), signal, mode, gear, pause /
//     resume, jump, judge (new entries of the modules' own logs: signals, lights, bikes, life, roadworks, roundabout, priority, parking),
//     scenario (state changes of the exam scenarios, with the result), coach (advice shown), setting / config changes, video, start / end
//   - TRAFFIC at 2 Hz: the 8 nearest actors within 150 m: [kind, east m, north m, v m/s, heading°, id, tag]
//   - VIDEO (optional): the 3D canvas drawn into a small 2D canvas ~6×/s and encoded by MediaRecorder (webm / VP8, low bitrate) on the
//     browser's encoder thread; meta.video.t0 = session time of video time 0. The HUD is DOM (not in the video): the replay viewer draws it.
// Everything is written to IndexedDB in small batches (every 5 s, in idle time). At the end of a session the JSON is built in a worker and
// uploaded to the local server (POST /telemetry of tools/serve.py -> recordings/<name>.json + .webm + index.json). A drive that could not
// be uploaded (tab closed, server without /telemetry) stays in IndexedDB and is uploaded on the next visit; Export downloads the files.
//
// Keys: F9 = recorder on / off · Shift+F9 = video on / off · F8 = save now · Shift+F8 = export (download) · the REC dot (bottom-right) = menu
// URL:  ?rec=0 (no recording) · ?video=1 | 0 · ?replay=<recording name> (3D replay: the camera follows a recorded drive; traffic off)
// API (window.TELEMETRY): on, video, toggle(on?), toggleVideo(on?), save() -> Promise<{ ok, name }>, export(), stop(), session (live numbers),
//   cost ({ perFrameMs, sampleMs, captureMs, … } measured on this machine), event(type, data) (custom events from other modules), list(),
//   replay ({ t, duration, speed, playing, seek(t) } in ?replay mode).
(() => {
  const SIM = window.SIM; if (!SIM) return;
  const S = SIM.state, Q = new URLSearchParams(location.search), $ = s => document.querySelector(s);
  const LS = { get(k, d) { try { const v = localStorage.getItem('3d:tel:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } }, set(k, v) { try { localStorage.setItem('3d:tel:' + k, JSON.stringify(v)); } catch {} } };
  const idle = fn => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 3000 }) : setTimeout(fn, 200));
  const REPLAY = Q.get('replay');
  const HZ = 10, MAXN = 54000 /* 90 min */, VFPS = 6, VW = 640, VBPS = 700000;
  const F64 = ['lon', 'lat'], COLS = ['t', 'd', 'lon', 'lat', 'hdg', 'v', 'lim', 'acc', 'steer', 'gear', 'look', 'pitch', 'sig', 'flags', 'fps', 'off', 'side'];
  let A = null;   // typed arrays, allocated once (about 4 MB), reused by every session (chunks are copies)
  const alloc = () => { if (A) return; A = {}; for (const k of COLS) A[k] = F64.includes(k) ? new Float64Array(MAXN) : new Float32Array(MAXN); };
  let recOn = !REPLAY && Q.get('rec') !== '0' && LS.get('on', true);
  // video: on unless this machine proved too slow for it (the guard below) or the learner switched it off; ?video=1 / 0 wins
  let videoOn = Q.has('video') ? Q.get('video') !== '0' : LS.get('video', true) && !LS.get('videoSlow', false);
  let ses = null, lastSaved = null;
  const cost = { ms: 0, frames: 0, sMs: 0, sN: 0, cMs: 0, cN: 0, cMax: 0 };

  // ---------------- store: IndexedDB (memory when it is not available) ----------------
  let db = null; const mem = { ses: new Map(), chunk: [], video: [] };
  const dbReady = new Promise(res => { try { const rq = indexedDB.open('conduct-telemetry', 1);
    rq.onupgradeneeded = () => { const d = rq.result; d.createObjectStore('ses', { keyPath: 'id' }); d.createObjectStore('chunk', { autoIncrement: true }).createIndex('id', 'id'); d.createObjectStore('video', { autoIncrement: true }).createIndex('id', 'id'); };
    rq.onsuccess = () => { db = rq.result; res(); }; rq.onerror = () => res(); rq.onblocked = () => res(); } catch { res(); } });
  const txDone = tx => new Promise(res => { tx.oncomplete = () => res(true); tx.onerror = tx.onabort = () => res(false); });
  const reqP = rq => new Promise(res => { rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); });
  const store = {
    put(sesRec, chunk) { if (!db) { mem.ses.set(sesRec.id, sesRec); if (chunk) mem.chunk.push(chunk); return Promise.resolve(true); }
      try { const tx = db.transaction(['ses', 'chunk'], 'readwrite'); if (chunk) tx.objectStore('chunk').add(chunk); tx.objectStore('ses').put(sesRec); return txDone(tx); } catch { return Promise.resolve(false); } },
    video(id, seq, blob) { if (!db) { mem.video.push({ id, seq, blob }); return; } try { db.transaction('video', 'readwrite').objectStore('video').add({ id, seq, blob }); } catch {} },
    getSes(id) { if (!db) return Promise.resolve(mem.ses.get(id) || null); try { return reqP(db.transaction('ses').objectStore('ses').get(id)); } catch { return Promise.resolve(null); } },
    allSes() { if (!db) return Promise.resolve([...mem.ses.values()]); try { return reqP(db.transaction('ses').objectStore('ses').getAll()).then(a => a || []); } catch { return Promise.resolve([]); } },
    // rows of one session, read with a cursor (one small task per row: nothing long on the main thread)
    rows(name, id) { if (!db) return Promise.resolve(mem[name].filter(x => x.id === id).sort((a, b) => a.seq - b.seq));
      return new Promise(res => { const out = []; try { const rq = db.transaction(name).objectStore(name).index('id').openCursor(IDBKeyRange.only(id));
        rq.onsuccess = () => { const c = rq.result; if (c) { out.push(c.value); c.continue(); } else res(out.sort((a, b) => a.seq - b.seq)); }; rq.onerror = () => res(out); } catch { res(out); } }); },
    remove(id) { if (!db) { mem.ses.delete(id); mem.chunk = mem.chunk.filter(x => x.id !== id); mem.video = mem.video.filter(x => x.id !== id); return; }
      try { const tx = db.transaction(['ses', 'chunk', 'video'], 'readwrite'); tx.objectStore('ses').delete(id);
        for (const n of ['chunk', 'video']) { const rq = tx.objectStore(n).index('id').openKeyCursor(IDBKeyRange.only(id)); rq.onsuccess = () => { const c = rq.result; if (c) { tx.objectStore(n).delete(c.primaryKey); c.continue(); } }; } } catch {} },
  };

  // ---------------- events ----------------
  const now = () => performance.now();
  const tOf = s => Math.round((now() - s.t0) / 10) / 100;
  function ev(type, o) { const s = ses; if (!s || s.pending) return; const e = { t: 0, type }; if (o) Object.assign(e, o); e.t = tOf(s); e.type = type; s.events.push(e); s.evN++; if (type === 'toast' && o.cls === 's3') s.faults++; }
  const clip = (x, n = 400) => { x = String(x == null ? '' : x); return x.length > n ? x.slice(0, n) + '…' : x; };
  function clean(e) {   // a module's log entry -> plain JSON (primitives and arrays of primitives only)
    if (e == null || typeof e !== 'object') return { msg: clip(e) }; const o = {};
    for (const k in e) { const v = e[k]; if (v == null || typeof v === 'boolean' || typeof v === 'number') o[k] = v; else if (typeof v === 'string') o[k] = clip(v); else if (Array.isArray(v) && v.length <= 12 && v.every(x => typeof x !== 'object')) o[k] = v.map(x => typeof x === 'string' ? clip(x, 300) : x); }
    return o; }

  // toasts: every message any module shows (SIM.toast, core's own, SIM.pause)
  const toastEl = $('#toast'); let tVis = false, tTxt = '', tCls = '';
  if (toastEl) new MutationObserver(muts => { let content = false; for (const m of muts) if (m.type !== 'attributes') content = true;
    const vis = toastEl.style.display !== 'none' && !!toastEl.textContent, txt = toastEl.textContent, cls = toastEl.className.replace(/\bhud\b/, '').trim();
    if (vis && (content || !tVis || txt !== tTxt || cls !== tCls)) ev('toast', { text: clip(txt), cls });
    else if (!vis && tVis) ev('toastEnd');
    tVis = vis; tTxt = txt; tCls = cls; }).observe(toastEl, { attributes: true, attributeFilter: ['style', 'class'], childList: true, characterData: true, subtree: true });

  // voice: wrap (never replace) VOICE_FR.say / speak (examiner, parking) and VOICE_FR.tick (the direction announcements)
  let lineCat = null;   // examiner line -> category (data/examiner-lines.json), loaded in idle time
  function voiceEv(text, urgent, src) { if (!text) return; const V = window.VOICE_FR, M = window.VOICE_MANIFEST;
    ev('voice', { text: clip(text), src, cat: (lineCat && lineCat.get(text)) || (src === 'direction' ? 'direction' : ''), urgent: !!urgent, on: !!(V && V.on), recorded: !!(M && M[text]) }); }
  const V = window.VOICE_FR;
  if (V) { let dirD = -1e9;
    for (const fn of ['say', 'speak']) { const f0 = V[fn]; if (typeof f0 === 'function') V[fn] = function (text, urgent) { try { voiceEv(text, urgent, 'examiner'); } catch {} return f0.apply(this, arguments); }; }
    const tick0 = V.tick; V.tick = function (routeKey, turns, d, kmh) { const n0 = this._routeKey === routeKey ? this._spoken.size : 0, l0 = this._last, line = tick0.apply(this, arguments);
      if (line && this._spoken.size > n0 && (line !== l0 || Math.abs(d - dirD) > 70)) { dirD = d; try { voiceEv(line, false, 'direction'); } catch {} } return line; }; }

  // keys: edge events only (no repeats); key-up only for the held driving keys
  const HOLD = new Set(['w', 's', 'a', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift']);
  const keyName = e => { const k = (e.key || '').toLowerCase(); return k === ' ' ? 'space' : k; };
  addEventListener('keydown', e => { if (e.repeat || !ses) return; const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA') return; const k = keyName(e); if (!k || k.length > 12) return;
    const o = { key: k, down: true }; if (e.shiftKey && k !== 'shift') o.shift = true; if (e.ctrlKey || e.metaKey || e.altKey) o.mod = true; ev('key', o); }, { capture: true, passive: true });
  addEventListener('keyup', e => { if (!ses) return; const k = keyName(e); if (HOLD.has(k)) ev('key', { key: k, down: false }); }, { capture: true, passive: true });
  document.addEventListener('pointerlockchange', () => ev('mouselook', { on: !!document.pointerLockElement }));
  if (window.SETTINGS && SETTINGS.on) SETTINGS.on('*', (v, n) => ev('setting', { name: n, value: v }));

  // the modules' own logs: polled twice per second (they are plain arrays; nothing is wrapped)
  const LOGS = { signals: () => window.SIGNALS && SIGNALS.log, lights: () => window.LIGHTS && LIGHTS.log, bikes: () => window.BIKES && BIKES.log, life: () => window.LIFE && LIFE.log,
    roadworks: () => window.ROADWORKS && ROADWORKS.log, roundabout: () => window.RBT && RBT.log, priority: () => window.PRT && PRT.log, parking: () => window.PARKING && PARKING.results };
  const seen = {}, scSt = new Map(), cfg = {}; let coach = null;
  function pollLogs(base) {
    for (const name in LOGS) { let L = null; try { L = LOGS[name](); } catch {} if (!L) continue; const n = L.length, last = n ? L[n - 1] : null, p = seen[name];
      if (base || !p) { seen[name] = { n, last }; continue; } if (p.n === n && p.last === last) continue;
      let k = n > p.n ? n - p.n : 1; if (n <= p.n) { const i = L.lastIndexOf(p.last); if (i >= 0) k = n - 1 - i; } k = Math.max(0, Math.min(k, 6, n));
      for (let i = n - k; i < n; i++) { const o = clean(L[i]); if ('t' in o) { o.simT = o.t; delete o.t; } if ('type' in o) { o.what = o.type; delete o.type; } o.src = name; ev('judge', o); } /* the modules' own t is their sim clock: kept as simT */ seen[name] = { n, last }; }
    const SC = window.SCENARIOS; if (SC && SC.list) for (const sc of SC.list) { const k = sc.id + '@' + Math.round(sc.at || 0), st = sc.st + (sc.res ? 1 : 0); if (scSt.get(k) === st) continue; const was = scSt.get(k); scSt.set(k, st);
      if (base || (was == null && sc.st === 'idle')) continue; const r = sc.res, o = { id: sc.id, title: clip(sc.title, 160), st: sc.st, at: Math.round(sc.at || 0) };
      if (r && sc.st === 'done') { o.ok = !!r.ok; o.faults = (r.faults || []).map(x => clip(x, 300)); o.goods = (r.goods || []).map(x => clip(x, 300)); o.auto = !!r.auto; o.variant = r.variant || ''; } ev('scenario', o); }
    const c = { traffic: window.TRAFFIC && TRAFFIC.ambient ? !!TRAFFIC.ambient() : null, scenarios: SC ? !!SC.enabled : null, voice: V ? !!V.on : null, quality: SIM.quality };
    for (const k in c) { if (cfg[k] !== c[k]) { if (!base && cfg[k] !== undefined) ev('config', { name: k, value: c[k] }); cfg[k] = c[k]; } }
    const a = SIM.advice || null; if (a !== coach) { coach = a; if (a && !base) ev('coach', { keep: clip(a.keep, 40), do: clip(a.do, 240), look: clip(a.look || '', 200), sev: a.sev || 0 }); }
  }

  // nearby traffic: the 8 nearest actors within 150 m, relative to the car (metres east / north)
  const ORG = [6.51, 46.61], KX = 111320 * Math.cos(ORG[1] * Math.PI / 180), KY = 110540, near = []; let xyOk = null;
  function snapTraffic(s, t, lon, lat) { const T = window.TRAFFIC; if (!T || !T.actors) return; const L = T.actors; if (!L.length) { if (s.trLast) { s.traffic.push({ t, a: [] }); s.trLast = 0; } return; }
    if (xyOk == null) { const a = L[0]; try { const p = a.lonlat; xyOk = Math.abs((p[0] - ORG[0]) * KX - a.x) < 1 && Math.abs((p[1] - ORG[1]) * KY - a.y) < 1; } catch { xyOk = false; } }
    const cx = (lon - ORG[0]) * KX, cy = (lat - ORG[1]) * KY; near.length = 0;
    for (let i = 0; i < L.length; i++) { const a = L[i]; if (a.removed) continue; let x, y; if (xyOk) { x = a.x; y = a.y; } else { const p = a.lonlat; x = (p[0] - ORG[0]) * KX; y = (p[1] - ORG[1]) * KY; }
      const dx = x - cx, dy = y - cy, r2 = dx * dx + dy * dy; if (r2 < 22500) near.push([r2, a, dx, dy]); }
    near.sort((p, q) => p[0] - q[0]); const out = [];
    for (let i = 0; i < near.length && i < 8; i++) { const [, a, dx, dy] = near[i]; out.push([a.kind || '?', Math.round(dx * 10) / 10, Math.round(dy * 10) / 10, Math.round((a.v || 0) * 10) / 10, Math.round(a.heading || 0), a.id == null ? 0 : a.id, a.tag || '']); }
    if (out.length || s.trLast) s.traffic.push({ t, a: out }); s.trLast = out.length; }

  // ---------------- session ----------------
  const pad = n => String(n).padStart(2, '0');
  function begin(r) {
    if (!recOn || !r || ses) return; alloc(); const D = new Date();
    const id = `${D.getFullYear()}${pad(D.getMonth() + 1)}${pad(D.getDate())}-${pad(D.getHours())}${pad(D.getMinutes())}${pad(D.getSeconds())}-${String(r.id || 'route').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 30) || 'route'}`;
    ses = { id, r, pending: true, t0: 0, next: 0, n: 0, saved: 0, seq: 0, events: [], traffic: [], evN: 0, faults: 0, maxV: 0, arr: 0, k2: 0, lastFlush: 0, vseq: 0, vbytes: 0, mr: null, meta: null, prev: null, trLast: 0 };
  }
  function fillMeta(s) { const r = s.r, m = s.meta, line = [], turns = []; if (!m || m.line.length) return;   // the route line + turn texts: in idle time, not in a frame
    for (let d = 0; d <= r._len; d += 8) { const p = SIM.pointAt(d, r); line.push([+p[0].toFixed(6), +p[1].toFixed(6)]); }
    r.turns.forEach((t, k) => { let txt = '', ic = '', fr = ''; try { const de = SIM.describe(t); txt = de.txt; ic = de.ic; } catch {} try { fr = V ? V.phrase(t, r.turns, k) : ''; } catch {}
      turns.push({ d: Math.round(t.d), type: t.type, mod: t.mod || '', name: t.name || '', exit: t.exit || null, stop: !!t.stop, ic, txt, fr }); });
    m.line = line; m.turns = turns; m.speed = (r.speed || []).map(x => ({ d: Math.round(x.d), v: x.v }));
    m.labels = (r.labels || []).map(l => ({ d: Math.round(l.d), kind: l.kind, text: clip(l.text, 160), sev: l.sev || 0 })); }
  function makeMeta(s) { const r = s.r;
    const set = {}; try { for (const n of ['traffic', 'peds', 'weather']) set[n] = SETTINGS.get(n); } catch {}
    const cv = SIM.viewer && SIM.viewer.canvas; let ex = null; try { ex = JSON.parse(localStorage.getItem('3d:examiner') ?? 'true'); } catch {}
    return { v: 1, name: s.id, started: new Date().toISOString(), hz: HZ, cols: COLS, n: 0, duration: 0, km: 0,
      route: { id: r.id, name: r.name, index: S.ri, len: Math.round(r._len), scn: !!r.scn }, line: [], lineStep: 8, turns: [], speed: [], labels: [],
      settings: set, config: { ...cfg, examiner: ex, free: !!(window.FREEDRIVE && FREEDRIVE.active), url: location.search }, canvas: cv ? { w: cv.width, h: cv.height } : null, ua: navigator.userAgent, video: null,
      flags: { auto: 1, free: 2, paused: 4, fly: 8, offRoute: 16, loading: 32, gas: 64, brake: 128, steerLeft: 256, steerRight: 512, keepRight: 1024 } }; }
  function flush(s, final) {
    if (s.pending) return Promise.resolve(false); if (final) fillMeta(s); const a = s.saved, b = s.n; let chunk = null;
    if (b > a || s.events.length || s.traffic.length) { const cols = {}; if (b > a) for (const k of COLS) cols[k] = A[k].slice(a, b); chunk = { id: s.id, seq: s.seq++, cols, events: s.events, traffic: s.traffic }; s.events = []; s.traffic = []; s.saved = b; }
    const m = s.meta; m.n = b; m.duration = b ? Math.round(A.t[b - 1] * 10) / 10 : 0; m.events = s.evN; m.faults = s.faults; m.maxKmh = Math.round(s.maxV * 3.6); m.km = Math.round(s.dist) / 1000; if (final) m.ended = final;
    return store.put({ id: s.id, meta: m, ended: !!final, uploaded: false, at: Date.now() }, chunk); }
  async function end(reason) {
    const s = ses; if (!s) return null; ses = null; if (s.pending) return null;
    s.events.push({ t: tOf(s), type: 'end', reason }); s.evN++;
    const vstop = videoStop(s), keep = s.n > 20 && A.t[s.n - 1] >= 10 && s.maxV > 1;   // under 10 s or never moved: not a drive
    await flush(s, reason); await vstop;
    if (!keep) { store.remove(s.id); dot(); return null; }
    dot('saving'); const res = await save(s.id); lastSaved = res; dot(res.ok ? 'saved' : 'kept'); setTimeout(dot, 4000); prune(); return res; }

  // ---------------- the 10 Hz sampler (SIM.onTick: after the car moved) ----------------
  let lastBend = '';
  function tick() {
    const c0 = now(); cost.frames++; const s = ses;
    if (!s) { if (recOn && S.r && !S.loading && S.v > 0.5 && S.d < S.r._len - 3) begin(S.r); return; }
    if (s.pending) { if (S.loading || !SIM.cameraPose()) return; s.pending = false; s.t0 = c0; s.next = 0; s.dist = 0; pollLogs(true); s.meta = makeMeta(s);
      s.events.push({ t: 0, type: 'start', route: s.r.id, d: Math.round(S.d) }); s.evN++; videoStart(s); dot(); idle(() => fillMeta(s)); return; }
    const t = (c0 - s.t0) / 1000; if (t < s.next) return;
    s.next = t - s.next > 0.3 ? t + 0.1 : s.next + 0.1;
    const i = s.n; if (i >= MAXN) { end('max'); return; }
    const p = SIM.cameraPose(), F = window.FREEDRIVE, free = !!(F && F.active), K = S.keys, pv = s.prev;
    const sig = S.signal === 'left' ? -1 : S.signal === 'right' ? 1 : 0, gear = free && F.gear === 'R' ? -1 : 1;
    const fl = (S.auto ? 1 : 0) | (free ? 2 : 0) | (S.paused ? 4 : 0) | (S.mode !== 'drive' ? 8 : 0) | (S.offRoute || (free && F.offRoute) ? 16 : 0) | (S.loading ? 32 : 0) | (K.w ? 64 : 0) | (K.s ? 128 : 0) |
      (free && F.steer < -0.05 ? 256 : 0) | (free && F.steer > 0.05 ? 512 : 0) | (free && F.keepRight ? 1024 : 0);
    A.t[i] = t; A.d[i] = S.d; A.lon[i] = p.lon; A.lat[i] = p.lat; A.hdg[i] = p.carHeading; A.v[i] = S.v; A.lim[i] = SIM.limitAt(S.d) || 0;
    A.acc[i] = pv && t > pv.t ? pv.acc + ((S.v - pv.v) / (t - pv.t) - pv.acc) * 0.5 : 0;
    A.steer[i] = free ? F.steer : 0; A.gear[i] = gear; A.look[i] = S.look; A.pitch[i] = S.pitchLook || 0; A.sig[i] = sig; A.flags[i] = fl; A.fps[i] = SIM._fps || 0;
    A.off[i] = free && F._car ? F._car.off : 0; A.side[i] = free ? F.offset : SIM.laneAt(S.d) + (S.lateral || 0); s.n = i + 1;
    if (S.v > s.maxV) s.maxV = S.v;
    if (pv) {   // transitions -> events
      const ch = fl ^ pv.fl; if (ch & 4) { if (fl & 4) ev('pause', { msg: typeof S.paused === 'string' ? clip(S.paused) : '' }); else ev('resume'); }
      if (ch & 1) ev('mode', { auto: !!(fl & 1) }); if (ch & 2) ev('mode', { free: !!(fl & 2) }); if (ch & 8) ev('mode', { fly: !!(fl & 8) }); if (ch & 16) ev('mode', { offRoute: !!(fl & 16) });
      if (sig !== pv.sig) ev('signal', { v: sig < 0 ? 'left' : sig > 0 ? 'right' : 'off', auto: !!S.auto }); if (gear !== pv.gear) ev('gear', { v: gear < 0 ? 'R' : 'D' });
      const dd = S.d - pv.d; if (Math.abs(dd) > 60) ev('jump', { from: Math.round(pv.d), to: Math.round(S.d) }); else s.dist += Math.abs(dd);
      pv.t = t; pv.v = S.v; pv.acc = A.acc[i]; pv.fl = fl; pv.sig = sig; pv.gear = gear; pv.d = S.d;
    } else s.prev = { t, v: S.v, acc: 0, fl, sig, gear, d: S.d };
    const be = $('#bend'), bt = be && be.style.display !== 'none' ? be.textContent : ''; if (bt !== lastBend) { lastBend = bt; if (bt) ev('bend', { text: clip(bt, 160) }); }
    if (S.d >= s.r._len - 1.5 && S.v < 0.1) { if (++s.arr > 30) { end('arrived'); return; } } else s.arr = 0;
    if (++s.k2 >= 5) { s.k2 = 0; pollLogs(false); snapTraffic(s, Math.round(t * 100) / 100, p.lon, p.lat); hudTxt(t);
      if (t - s.lastFlush > 5) { s.lastFlush = t; idle(() => { if (ses === s) flush(s); }); } }
    const c1 = now() - c0; cost.sMs += c1; cost.sN++; cost.ms += c1;
  }
  SIM.onTick(tick);
  SIM.onRoute(r => { if (REPLAY) return; if (ses && ses.r === r && ses.pending) return; end('route'); begin(r); });
  addEventListener('pagehide', () => { const s = ses; if (s && !s.pending) { try { if (s.mr && s.mr.state !== 'inactive') s.mr.stop(); } catch {} s.events.push({ t: tOf(s), type: 'end', reason: 'closed' }); flush(s, 'closed'); } });
  document.addEventListener('visibilitychange', () => { const s = ses; if (s && !s.pending) { ev('visibility', { hidden: document.hidden }); if (document.hidden) flush(s); } });

  // ---------------- video: small 2D copy of the 3D canvas -> MediaRecorder ----------------
  let vc = null, vctx = null, lastCap = 0, vGuard = null;
  function videoStart(s) {
    if (!videoOn || s.mr || !window.MediaRecorder || !SIM.viewer) return;
    try { const src = SIM.viewer.canvas; if (!src.width || !src.height) return;
      if (!vc) { vc = document.createElement('canvas'); vctx = vc.getContext('2d', { alpha: false }); }
      vc.width = VW; vc.height = Math.round(VW * src.height / src.width / 2) * 2; vctx.font = '11px ui-monospace, monospace'; vctx.textBaseline = 'bottom';
      let stream = vc.captureStream(0), track = stream.getVideoTracks()[0]; const manual = !!(track && track.requestFrame); if (!manual) { stream = vc.captureStream(VFPS); track = null; }
      const mime = ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)); if (!mime) return;
      const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: VBPS });
      s.vdone = new Promise(res => { mr.onstop = () => setTimeout(res, 0); mr.onerror = () => res(); });
      mr.ondataavailable = e => { if (e.data && e.data.size) { store.video(s.id, s.vseq++, e.data); s.vbytes += e.data.size; } };
      capture(s, track, true); mr.start(4000); s.mr = mr; s.track = track; vGuard = { n: 0, ms: 0 };
      s.meta.video = { file: s.id + '.webm', mime, t0: tOf(s), fps: VFPS, w: vc.width, h: vc.height, bps: VBPS }; ev('video', { on: true, w: vc.width, h: vc.height });
    } catch (e) { console.info('telemetry: no video', e); s.mr = null; } }
  function videoStop(s) { const mr = s.mr; s.mr = null; if (!mr) return Promise.resolve(); try { if (mr.state !== 'inactive') mr.stop(); else return Promise.resolve(); } catch { return Promise.resolve(); }
    return Promise.race([s.vdone, new Promise(r => setTimeout(r, 3000))]).then(() => { try { mr.stream.getTracks().forEach(t => t.stop()); } catch {} }); }
  function capture(s, track, first) { vctx.drawImage(SIM.viewer.canvas, 0, 0, vc.width, vc.height);
    const txt = first ? '0.0' : ((now() - s.t0) / 1000).toFixed(1); vctx.fillStyle = 'rgba(0,0,0,.55)'; vctx.fillRect(vc.width - 58, vc.height - 15, 58, 15); vctx.fillStyle = '#fff'; vctx.fillText(txt, vc.width - 54, vc.height - 1);   // time code: checks the sync in the viewer
    if (track) track.requestFrame(); }
  // after every rendered frame (the WebGL frame is still in the canvas): copy it ~6×/s. Costs one small GPU blit; guarded: too slow here -> video off
  SIM.onAfterRender(() => { const s = ses; if (!s || !s.mr) return; const t = now(); if (t - lastCap < 1000 / VFPS - 4) return; lastCap = t;
    try { capture(s, s.track); } catch (e) { videoOff(s, 'error'); return; }
    const c = now() - t; cost.cMs += c; cost.cN++; cost.ms += c; if (c > cost.cMax) cost.cMax = c;
    if (vGuard) { vGuard.n++; vGuard.ms += c; if (vGuard.n >= 45) { const avg = vGuard.ms / vGuard.n; vGuard = null;   // a copy must stay far below one frame (16 ms): above 2.5 ms on average, video goes off on this machine
      if (avg > 2.5 && !Q.has('video')) { LS.set('videoSlow', true); videoOn = false; videoOff(s, 'slow', avg); console.info('telemetry: video capture costs ' + avg.toFixed(1) + ' ms per copy on this machine: switched off (Shift+F9 = on again)'); } } } });
  function videoOff(s, why, avg) { ev('video', { on: false, why, ms: avg ? +avg.toFixed(2) : undefined }); videoStop(s); dot(); }

  // ---------------- save: JSON built in a worker, uploaded to the local server; video in parts ----------------
  const WORKER = `const DEC={t:2,d:1,lon:7,lat:7,hdg:1,v:2,lim:0,acc:2,steer:3,gear:0,look:1,pitch:1,sig:0,flags:0,fps:0,off:1,side:2};
onmessage=async e=>{const{meta,chunks,url,key}=e.data,cols={},events=[],traffic=[];
for(const k of meta.cols)cols[k]=[];
for(const c of chunks){for(const k in c.cols){const a=cols[k]||(cols[k]=[]),p=Math.pow(10,DEC[k]==null?2:DEC[k]),src=c.cols[k];for(let i=0;i<src.length;i++)a.push(Math.round(src[i]*p)/p);}
for(const x of c.events||[])events.push(x);for(const x of c.traffic||[])traffic.push(x);}
events.sort((a,b)=>a.t-b.t);meta.n=cols.t.length;
const blob=new Blob([JSON.stringify({v:1,meta,samples:cols,events,traffic})],{type:'application/json'});let up=null;
if(url){try{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:blob});up=r.ok?await r.json():{error:r.status};}catch(err){up={error:String(err)};}}
postMessage({key,blob,up});};`;
  let worker = null, wKey = 0; const wWait = new Map();
  function build(meta, chunks, url) { return new Promise(res => { const key = ++wKey; const t = setTimeout(() => { wWait.delete(key); res({ blob: null, up: { error: 'timeout' } }); }, 60000);
    try { if (!worker) { worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }))); worker.onmessage = e => { const f = wWait.get(e.data.key); if (f) { wWait.delete(e.data.key); f(e.data); } }; }
      wWait.set(key, d => { clearTimeout(t); res(d); }); worker.postMessage({ meta, chunks, url, key }); } catch (e) { clearTimeout(t); res({ blob: null, up: { error: String(e) } }); } }); }
  const API_URL = location.origin + '/telemetry';
  async function probe() { try { const r = await fetch(API_URL, { cache: 'no-store' }); if (!r.ok) return false; const j = await r.json(); return !!(j && j.telemetry); } catch { return false; } }
  async function uploadVideo(id, parts) { let i = 0, seq = 0;
    while (i < parts.length) { const grp = []; let sz = 0; while (i < parts.length && (!grp.length || sz + parts[i].size < 6e6)) { sz += parts[i].size; grp.push(parts[i++]); }
      try { const r = await fetch(`${API_URL}?kind=webm&name=${id}&seq=${seq++}&last=${i >= parts.length ? 1 : 0}`, { method: 'POST', headers: { 'Content-Type': 'video/webm' }, body: new Blob(grp, { type: 'video/webm' }) }); if (!r.ok) return false; } catch { return false; } }
    return true; }
  function download(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); }
  async function save(id, opt = {}) {
    const rec = await store.getSes(id); if (!rec) return { ok: false, name: id, error: 'not found' };
    const chunks = await store.rows('chunk', id), vparts = (await store.rows('video', id)).map(x => x.blob).filter(Boolean), can = opt.upload === false ? false : await probe();
    const meta = rec.meta; if (!vparts.length) meta.video = null; if (!meta.ended) meta.ended = opt.live ? 'live' : 'interrupted';
    const res = await build(meta, chunks, can ? `${API_URL}?kind=json&name=${id}` : null); let ok = !!(res.up && res.up.ok), video = false;
    if (ok && vparts.length) { video = await uploadVideo(id, vparts); ok = video; }
    if (ok && !opt.live) { rec.uploaded = true; store.put(rec, null); }
    if (opt.download && res.blob) { download(res.blob, id + '.json'); if (vparts.length) setTimeout(() => download(new Blob(vparts, { type: 'video/webm' }), id + '.webm'), 600); }
    return { ok, name: id, server: can, video: vparts.length ? video : null, samples: meta.n, bytes: res.blob ? res.blob.size : 0, videoBytes: vparts.reduce((a, b) => a + b.size, 0), error: ok ? undefined : (res.up && res.up.error) || (can ? 'upload failed' : 'no /telemetry on this server') }; }
  async function saveNow(dl) {   // the running drive, so far (it keeps recording)
    const s = ses; if (!s || s.pending) { if (lastSaved && dl) return save(lastSaved.name, { download: true, upload: false }); return { ok: false, error: 'nothing recorded yet' }; }
    if (s.mr && s.mr.state === 'recording') { try { s.mr.requestData(); } catch {} await new Promise(r => setTimeout(r, 400)); }
    await flush(s); dot('saving'); const res = await save(s.id, { live: true, download: !!dl }); dot(res.ok ? 'saved' : 'kept'); setTimeout(dot, 4000); return res; }
  // drives that were never uploaded (tab closed, server was not ready): upload them now; keep the 8 newest in this browser
  async function recover() { await dbReady; const all = (await store.allSes()).sort((a, b) => a.at - b.at), cur = ses && ses.id; let done = 0;
    for (const r of all) { if (r.uploaded || r.id === cur || done >= 3) continue; if (!r.meta || (r.meta.duration || 0) < 10 || !(r.meta.maxKmh > 3)) { store.remove(r.id); continue; } if (!(await probe())) break; done++; await save(r.id); } }
  async function prune() { const all = (await store.allSes()).sort((a, b) => b.at - a.at); all.slice(8).forEach(r => { if (!ses || r.id !== ses.id) store.remove(r.id); }); }

  // ---------------- HUD: a small REC dot (bottom-right) + menu ----------------
  let el = null, menu = null, dotState = '', lastTxt = '';
  function makeHud() {
    const css = document.createElement('style');
    css.textContent = `#telRec{position:absolute;right:12px;bottom:36px;z-index:12;display:flex;align-items:center;gap:5px;font:600 10px system-ui;color:#9aa3b2;background:rgba(15,17,21,.6);padding:3px 8px;border-radius:6px;cursor:pointer;user-select:none;opacity:.8}
#telRec i{width:7px;height:7px;border-radius:50%;background:#555c68}#telRec.rec i{background:#ff4d4f}#telRec.saving i{background:#ffb020}#telRec.saved i{background:#2ecc71}
#telMenu{position:absolute;right:12px;bottom:62px;z-index:31;width:250px;padding:8px;display:none;background:rgba(15,17,21,.97);border:1px solid #2a2f3a;border-radius:10px;color:#e8eaed;font:12px/1.4 system-ui;box-shadow:0 6px 24px rgba(0,0,0,.45)}
#telMenu.open{display:block}#telMenu button{display:flex;justify-content:space-between;width:100%;font:inherit;color:#e8eaed;background:#1f232c;border:1px solid #2a2f3a;border-radius:7px;padding:5px 8px;margin-top:4px;cursor:pointer}
#telMenu button:hover{border-color:#4f8cff}#telMenu button span{color:#9aa3b2}#telMenu p{margin:6px 2px 0;color:#9aa3b2;font-size:11px}body.fly #telRec{display:none}`;
    document.head.appendChild(css);
    el = document.createElement('div'); el.id = 'telRec'; el.title = 'Drive recorder · F9 on/off · F8 save now · click for more'; el.innerHTML = '<i></i><span></span>'; document.body.appendChild(el);
    menu = document.createElement('div'); menu.id = 'telMenu'; document.body.appendChild(menu);
    el.addEventListener('click', e => { e.stopPropagation(); menu.classList.toggle('open'); renderMenu(); });
    menu.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button'); if (!b) return; e.stopPropagation(); b.blur(); const a = b.dataset.a;
      if (a === 'rec') T.toggle(); else if (a === 'video') T.toggleVideo(); else if (a === 'save') userSave(false); else if (a === 'export') userSave(true); else if (a === 'replay') window.open('replay.html', '_blank'); renderMenu(); });
    for (const t of ['pointerdown', 'mousedown', 'wheel']) { el.addEventListener(t, e => e.stopPropagation()); menu.addEventListener(t, e => e.stopPropagation()); }
    addEventListener('click', () => menu.classList.remove('open'));
    const help = $('#help'); if (help) { const s = document.createElement('span'); s.innerHTML = '<br><kbd>F9</kbd> drive recorder (<kbd>Shift</kbd>+<kbd>F9</kbd> video) · <kbd>F8</kbd> save now (<kbd>Shift</kbd>+<kbd>F8</kbd> export)'; help.appendChild(s); }
    dot(); }
  const mmss = t => `${Math.floor(t / 60)}:${pad(Math.floor(t % 60))}`;
  function dot(st) { if (!el) return; if (st !== undefined) dotState = st || ''; const live = !!(ses && !ses.pending); el.className = dotState || (live ? 'rec' : ''); lastTxt = ''; hudTxt(live ? (now() - ses.t0) / 1000 : 0); }
  function hudTxt(t) { if (!el) return; const live = !!(ses && !ses.pending);
    const txt = dotState === 'saving' ? 'saving…' : dotState === 'saved' ? 'drive saved' : dotState === 'kept' ? 'drive kept (export: Shift+F8)' : REPLAY ? 'REPLAY' : !recOn ? 'rec off' : live ? `REC ${mmss(t)}${ses.mr ? ' ▪ video' : ''}` : 'rec ready';
    if (txt !== lastTxt) { lastTxt = txt; el.lastChild.textContent = txt; } if (menu && menu.classList.contains('open')) renderMenu(); }
  function renderMenu() { if (!menu) return; const s = ses && !ses.pending ? ses : null;
    menu.innerHTML = `<b>Drive recorder</b><button data-a="rec">Recording: ${recOn ? 'on' : 'off'}<span>F9</span></button><button data-a="video">Video: ${videoOn ? 'on' : 'off'}<span>Shift+F9</span></button>` +
      `<button data-a="save">Save now<span>F8</span></button><button data-a="export">Export files (download)<span>Shift+F8</span></button><button data-a="replay">Open the replays ↗<span></span></button>` +
      `<p>${s ? `${mmss((now() - s.t0) / 1000)} · ${s.n} samples · ${s.evN} events${s.vbytes ? ' · video ' + (s.vbytes / 1e6).toFixed(1) + ' MB' : ''}` : recOn ? 'Starts with the next drive.' : 'Off.'}${lastSaved ? `<br>Last: ${lastSaved.name} ${lastSaved.ok ? '✓ on the server' : '(in this browser only)'}` : ''}</p>`; }
  async function userSave(dl) { const r = await saveNow(dl); SIM.toast(r.ok ? `Drive recorder: saved ${r.name}` : dl && !r.error ? 'Drive recorder: files downloaded' : `Drive recorder: ${dl ? 'exported; ' : ''}not on the server (${r.error || 'no reply'})`, '', 2600); return r; }
  addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.key === 'F9') { e.preventDefault(); if (e.shiftKey) T.toggleVideo(); else T.toggle(); } else if (e.key === 'F8') { e.preventDefault(); userSave(e.shiftKey); } });

  // ---------------- 3D replay (?replay=<name>): the camera follows a recorded drive, traffic off ----------------
  const RP = { t: 0, duration: 0, speed: 1, playing: true, rec: null, seek(t) { this.t = Math.max(0, Math.min(this.duration, +t || 0)); } };
  async function startReplay() {
    const name = REPLAY.replace(/^.*\//, '').replace(/\.json$/, '').replace(/[^0-9A-Za-z_-]/g, '');
    let rec; try { rec = await (await fetch('../recordings/' + name + '.json', { cache: 'no-store' })).json(); } catch (e) { SIM.toast('Replay: recording not found: ' + name, 's3', 6000); return; }
    const X = rec.samples, n = X.t.length; if (!n) return; RP.rec = rec; RP.duration = X.t[n - 1];
    await new Promise(r => { const iv = setInterval(() => { if (!S.loading && S.r) { clearInterval(iv); r(); } }, 300); });
    const k = SIM.ROUTES.findIndex(r => r.id === rec.meta.route.id); if (k >= 0 && k !== S.ri) await SIM._selectRoute(k);
    try { if (window.TRAFFIC && TRAFFIC.ambient && TRAFFIC.ambient()) TRAFFIC.ambient(false); } catch {}
    let i = 0; const lerp = (a, b, f) => a + (b - a) * f, ang = (a, b, f) => a + (((b - a) % 360 + 540) % 360 - 180) * f;
    const pose = dt => { if (RP.playing && !S.paused) RP.t = Math.min(RP.duration, RP.t + dt * RP.speed); const t = RP.t; if (i >= n - 1 || X.t[i] > t) i = 0; while (i < n - 2 && X.t[i + 1] <= t) i++;
      const j = Math.min(n - 1, i + 1), f = X.t[j] > X.t[i] ? Math.max(0, Math.min(1, (t - X.t[i]) / (X.t[j] - X.t[i]))) : 0; S.look = lerp(X.look[i], X.look[j], f); S.pitchLook = lerp(X.pitch[i], X.pitch[j], f);
      const sg = X.sig[i] < 0 ? 'left' : X.sig[i] > 0 ? 'right' : null; if (window.SIGNALS && S.signal !== sg) SIGNALS.set(sg);
      return { lon: lerp(X.lon[i], X.lon[j], f), lat: lerp(X.lat[i], X.lat[j], f), height: null, heading: ang(X.hdg[i], X.hdg[j], f), v: lerp(X.v[i], X.v[j], f), d: lerp(X.d[i], X.d[j], f), off: 0 }; };
    SIM.onTick(() => { S.auto = true; if (SIM.poseProvider !== pose) { if (window.FREEDRIVE && FREEDRIVE.active) FREEDRIVE.toggle(false); SIM.setPoseProvider(pose); } hudTxt(0); });
    SIM.toast(`Replay of ${name} (${mmss(RP.duration)}) · TELEMETRY.replay.seek(t) / .speed / .playing`, '', 5000); }

  // ---------------- API ----------------
  const T = window.TELEMETRY = {
    get on() { return recOn; }, get video() { return videoOn; }, get recording() { return !!(ses && !ses.pending); },
    toggle(v) { recOn = v == null ? !recOn : !!v; LS.set('on', recOn); if (!recOn) end('stop'); else if (S.r && !REPLAY) begin(S.r); SIM.toast(recOn ? 'Drive recorder: on (F9)' : 'Drive recorder: off (F9)', '', 1600); dot(); return recOn; },
    toggleVideo(v) { videoOn = v == null ? !videoOn : !!v; LS.set('video', videoOn); if (videoOn) LS.set('videoSlow', false); const s = ses; if (s && !s.pending) { if (videoOn) videoStart(s); else videoOff(s, 'user'); }
      SIM.toast(videoOn ? 'Drive recorder: video on (Shift+F9)' : 'Drive recorder: video off (Shift+F9)', '', 1600); dot(); return videoOn; },
    save: () => saveNow(false), export: () => saveNow(true), stop: () => end('stop'),
    event(type, data) { ev(String(type), data && typeof data === 'object' ? clean(data) : undefined); },
    list: () => store.allSes().then(a => a.map(r => ({ name: r.id, uploaded: !!r.uploaded, ended: r.ended, samples: r.meta && r.meta.n, duration: r.meta && r.meta.duration }))),
    get session() { const s = ses; return s && !s.pending ? { name: s.id, t: (now() - s.t0) / 1000, samples: s.n, events: s.evN, faults: s.faults, video: !!s.mr, videoBytes: s.vbytes } : null; },
    get last() { return lastSaved; },
    // measured on this machine since the page loaded: ms per frame spent in the recorder (sampler + video copy), per 10 Hz sample, per video copy
    get cost() { return { perFrameMs: cost.frames ? cost.ms / cost.frames : 0, sampleMs: cost.sN ? cost.sMs / cost.sN : 0, samples: cost.sN, captureMs: cost.cN ? cost.cMs / cost.cN : 0, captureMax: cost.cMax, captures: cost.cN, frames: cost.frames }; },
    replay: REPLAY ? RP : null,
    _bench(n = 2000) { const s = ses; if (!s || s.pending) return null; const t = now(); let k = 0; for (; k < n && ses === s && s.n < MAXN - 1; k++) { s.next = 0; tick(); } return { n: k, msPerSample: (now() - t) / Math.max(1, k) }; },   // tests: the steady-state cost of one 10 Hz sample (incl. the 2 Hz work)
  };
  makeHud();
  if (REPLAY) startReplay();
  else { if (S.r) begin(S.r);
    idle(() => { fetch('../data/examiner-lines.json').then(r => r.json()).then(j => { lineCat = new Map(); for (const c in j) if (Array.isArray(j[c])) for (const l of j[c]) if (typeof l === 'string') lineCat.set(l, c); }).catch(() => {}); });
    setTimeout(function wait() { if (S.loading) return setTimeout(wait, 2000); idle(recover); }, 12000); }
})();
