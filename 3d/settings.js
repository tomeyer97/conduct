// Cossonay 3D Drive — settings panel: traffic density, pedestrians, weather.
//
// ⚙ button (last button of the route pills, top-left) or key O opens a compact panel. Choices are saved in localStorage
// ('3d:set:<name>'); URL parameters override them for one session (tests): ?traffic=rush&weather=heavy&peds=busy
//
// API (window.SETTINGS) — readable as soon as this script has run (before SIM.start):
//   SETTINGS.get(name)            'traffic' -> 'light' | 'normal' | 'heavy' | 'rush'
//                                 'peds'    -> 'few' | 'normal' | 'busy'
//                                 'weather' -> 'sunny' | 'overcast' | 'rain' | 'heavy' | 'dusk'
//                                 'examiner' -> 'on' | 'directions' (no reactions / small talk) | 'off' (silent)
//   SETTINGS.set(name, value)     saves + notifies listeners (unknown values are ignored)
//   SETTINGS.on(name, fn)         fn(value, name) whenever that setting changes ('*' = any setting)
//   SETTINGS.trafficK             spawn-rate multiplier of the traffic level: 0.5 / 1 / 2 / 3.5
//   SETTINGS.pedK                 pedestrian density multiplier: 0.45 / 1 / 1.9
//   SETTINGS.open() / close() / toggle()
(() => {
  const DEF = {
    traffic: { label: 'Traffic', def: 'normal', opts: [['light', 'Light'], ['normal', 'Normal'], ['heavy', 'Heavy'], ['rush', 'Rush hour']] },
    peds: { label: 'Pedestrians', def: 'normal', opts: [['few', 'Few'], ['normal', 'Normal'], ['busy', 'Busy']] },
    examiner: { label: 'Examiner voice', def: 'on', opts: [['on', 'On'], ['directions', 'Directions only'], ['off', 'Off']] },   // on = directions + reactions; read by examiner.js and ../voice-fr.js
    weather: { label: 'Weather', def: 'sunny', opts: [['sunny', 'Sunny'], ['overcast', 'Overcast'], ['rain', 'Light rain'], ['heavy', 'Heavy rain + fog'], ['dusk', 'Dusk + rain']] },
  };
  const ALIAS = { 'rush hour': 'rush', rushhour: 'rush', 'light rain': 'rain', lightrain: 'rain', 'heavy rain': 'heavy', heavyrain: 'heavy', fog: 'heavy', sun: 'sunny', clear: 'sunny', low: 'light', high: 'heavy', many: 'busy' };
  const TK = { light: 0.5, normal: 1, heavy: 2, rush: 3.5 }, PK = { few: 0.45, normal: 1, busy: 1.9 };
  const valid = (n, v) => !!DEF[n] && DEF[n].opts.some(o => o[0] === v);
  const norm = v => { v = String(v == null ? '' : v).toLowerCase().trim(); return ALIAS[v] || v; };
  const val = {}, fns = {};
  let q; try { q = new URLSearchParams(location.search); } catch { q = new URLSearchParams(''); }
  for (const n in DEF) { let v = null;
    try { v = localStorage.getItem('3d:set:' + n); } catch {}
    if (!valid(n, v)) v = DEF[n].def;
    const u = norm(q.get(n)); if (q.has(n) && valid(n, u)) v = u;   // URL wins (not saved until the learner changes it in the panel)
    val[n] = v; }

  let el = null, btn = null, SIM = null;
  function render() { if (!el) return;
    for (const b of el.querySelectorAll('button[data-n]')) b.classList.toggle('on', val[b.dataset.n] === b.dataset.v);
    const w = window.WEATHER, info = el.querySelector('#setInfo'); if (info) info.textContent = w && w.summary ? w.summary() : ''; }
  function set(n, v) { v = norm(v); if (!valid(n, v) || val[n] === v) { render(); return val[n]; }
    val[n] = v; try { localStorage.setItem('3d:set:' + n, v); } catch {}
    for (const f of [...(fns[n] || []), ...(fns['*'] || [])]) try { f(v, n); } catch (e) { console.error('settings listener', e); }
    render(); return v; }
  function build() {
    const css = document.createElement('style');
    css.textContent = `#setBtn{font-size:16px;line-height:1;padding:0 6px}
#setPanel{position:absolute;left:12px;top:56px;z-index:30;width:330px;max-width:calc(100vw - 24px);box-sizing:border-box;padding:10px 12px;display:none;background:rgba(15,17,21,.97);border:1px solid #2a2f3a;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.45);color:#e8eaed;font:13px/1.35 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
#setPanel.open{display:block}
#setPanel h4{margin:0 0 6px;font-size:13px;display:flex;justify-content:space-between;align-items:center}
#setPanel h4 span{color:#9aa3b2;font-weight:500;font-size:11px}
#setPanel .row{margin:7px 0 0}#setPanel .row>b{display:block;font-size:11px;color:#9aa3b2;font-weight:600;text-transform:uppercase;letter-spacing:.05em;margin-bottom:3px}
#setPanel .seg{display:flex;flex-wrap:wrap;gap:4px}
#setPanel .seg button{font:inherit;font-weight:600;font-size:12px;color:#e8eaed;background:#1f232c;border:1px solid #2a2f3a;border-radius:8px;height:28px;padding:0 9px;cursor:pointer;flex:1 1 auto;white-space:nowrap}
#setPanel .seg button:hover{border-color:#4f8cff}#setPanel .seg button.on{background:#4f8cff;border-color:#4f8cff}
#setInfo{margin-top:8px;font-size:11px;color:#9aa3b2;min-height:14px}`;
    document.head.appendChild(css);
    el = document.createElement('div'); el.id = 'setPanel';
    el.innerHTML = `<h4>Settings <span><kbd>O</kbd> open / close</span></h4>` + Object.entries(DEF).map(([n, d]) =>
      `<div class="row"><b>${d.label}</b><div class="seg">${d.opts.map(o => `<button data-n="${n}" data-v="${o[0]}">${o[1]}</button>`).join('')}</div></div>`).join('') + '<div id="setInfo"></div>';
    document.body.appendChild(el);
    el.addEventListener('click', e => { const b = e.target.closest && e.target.closest('button[data-n]'); if (!b) return; set(b.dataset.n, b.dataset.v); b.blur(); });
    for (const t of ['pointerdown', 'mousedown', 'wheel']) el.addEventListener(t, e => e.stopPropagation());
    const pills = document.querySelector('#pills');
    btn = document.createElement('button'); btn.id = 'setBtn'; btn.title = 'Settings: traffic, pedestrians, weather (O)'; btn.textContent = '⚙️';
    btn.addEventListener('click', e => { e.stopPropagation(); toggle(); btn.blur(); });
    if (pills) pills.appendChild(btn); else { btn.className = 'hud btn'; btn.style.cssText = 'position:absolute;right:12px;bottom:12px;z-index:12'; document.body.appendChild(btn); }
    const help = document.querySelector('#help'); if (help) { const s = document.createElement('span'); s.innerHTML = '<br><kbd>O</kbd> settings: traffic, pedestrians, weather · <kbd>X</kbd> wipers'; help.appendChild(s); }
    render();
  }
  const isOpen = () => !!el && el.classList.contains('open');
  function open() { if (!el) return; el.classList.add('open'); render(); }
  function close() { if (el) el.classList.remove('open'); }
  function toggle() { if (isOpen()) close(); else open(); }
  function onKey(e) { if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !e.key) return; const k = e.key.toLowerCase();
    const tg = e.target && e.target.tagName; if (tg === 'INPUT' || tg === 'TEXTAREA' || tg === 'SELECT') return;
    if (k === 'o') toggle(); else if (k === 'escape' && isOpen()) close(); }

  window.SETTINGS = {
    defs: DEF,
    get: n => val[n], set,
    on(n, fn) { if (typeof fn === 'function') (fns[n] = fns[n] || []).push(fn); },
    get trafficK() { return TK[val.traffic] || 1; }, get pedK() { return PK[val.peds] || 1; },
    get isOpen() { return isOpen(); }, open, close, toggle, render,
    init(sim) { if (el) return; SIM = sim; build(); addEventListener('keydown', onKey); },
  };
})();
