// Junction drill: drive straight to the audited junctions (data/junction-audit.json) — opened from ../junctions.html.
//   /3d/?drill=<routeId>:<d>:<n>,<routeId>:<d>:<n>,…[&i=<start index>]
// For each junction: the car is put ~250 m before it, standing; drive through it; ~60 m after it the answer is shown
// (who has priority and why), then the next junction follows. Keys:  ]  next junction ·  [  repeat this one.
(() => {
  const Q = new URLSearchParams(location.search), spec = Q.get('drill');
  if (!spec) { window.DRILL = { active: false }; return; }
  const items = spec.split(',').map(s => { const [id, d, n] = s.split(':'); return { id, d: +d, n: +n }; }).filter(x => x.id && isFinite(x.d));
  const LAB = { PR: 'PRIORITÉ DE DROITE — give way to the right', MAIN: 'YOU HAVE PRIORITY', STOP: 'STOP', YIELD: 'GIVE WAY', PR_LEFT: 'Unsigned, side road only on your left: it gives way to you',
    ROUNDABOUT: 'ROUNDABOUT — give way to the left', LIGHTS: 'TRAFFIC LIGHTS', UNKNOWN: 'Not verified', NONE: 'No conflict' };
  const D = window.DRILL = { active: true, items, i: Math.max(0, Math.min(items.length - 1, +(Q.get('i') || 0))), info: new Map(), state: 'wait' };
  let SIM = null, answered = false, nextT = null;
  fetch('../data/junction-audit.json').then(r => r.json()).then(j => { for (const x of j.junctions || []) D.info.set(x.n, x); }).catch(() => {});
  const toast = (t, cls = '', ms = 5000) => { try { SIM.toast(t, cls, ms); } catch (e) {} };
  async function go(i) {
    clearTimeout(nextT); D.i = (i + items.length) % items.length; const it = items[D.i];
    const k = SIM.ROUTES.findIndex(r => r.id === it.id); if (k < 0) { toast(`Junction drill: route ${it.id} not found`, 's3'); return; }
    const d0 = Math.max(5, it.d - 250); answered = false; D.state = 'drive';
    if (SIM.state.ri !== k) await SIM._selectRoute(k, d0); else { SIM.state.d = d0; SIM.state.v = 0; }
    SIM.state.v = 0; SIM.state.auto = false;
    const j = D.info.get(it.n), nm = j ? (j.title || j.name || '') : '';
    setTimeout(() => toast(`🔎 Junction ${D.i + 1}/${items.length}${nm ? ': ' + nm : ''} (route ${k + 1}, in ${Math.round(it.d - d0)} m) — who has priority? Drive through it.  ] next · [ repeat`, '', 6500), 600);
  }
  function tick() {
    if (D.state !== 'drive' || !SIM.route || SIM.state.loading) return; const it = items[D.i];
    if (SIM.route.id !== it.id || answered || SIM.d < it.d + 60) return;
    answered = true; D.state = 'done'; const j = D.info.get(it.n) || {};
    const txt = (j.plain || j.look || '').replace(/\s+/g, ' ').trim();
    toast(`Answer: ${LAB[j.verdict] || j.verdict || '?'}${txt ? ' — ' + txt : ''}`, j.verdict === 'PR' || j.verdict === 'STOP' || j.verdict === 'YIELD' ? '' : 'ok', 9000);
    if (D.i < items.length - 1) nextT = setTimeout(() => go(D.i + 1), 9500); else setTimeout(() => toast(`✓ Drill finished: ${items.length} junction${items.length > 1 ? 's' : ''}. [ = repeat the last one`, 'ok', 6000), 9500);
  }
  addEventListener('keydown', e => { if (!SIM || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA/.test((e.target || {}).tagName || '')) return;
    if (e.key === ']') { e.preventDefault(); go(D.i + 1); } else if (e.key === '[') { e.preventDefault(); go(D.i); } });
  // start once the app has handed over (loader gone)
  const iv = setInterval(() => { const S = window.SIM; if (!S || !S.route || !S.state || S.state.loading || !S._selectRoute) return; const l = document.querySelector('#load'); if (l && l.style.display !== 'none') return;
    clearInterval(iv); SIM = S; SIM.onTick(tick); go(D.i); }, 300);
})();
