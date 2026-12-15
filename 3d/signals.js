// Cossonay 3D Drive — signals: the learner's indicators, the "did you signal?" judge, autopilot signalling,
// and the signalling plan that other vehicles (traffic.js) follow on the route.
//
// Keys: Q = left indicator, E = right indicator (toggle; the other key switches side; the same key again cancels).
// State: SIM.state.signal = 'left' | 'right' | null   (audio.js plays the relay tick from this).
// Auto-cancel like a real car: 25 m after a turn, 12 m after leaving a roundabout, 60 m after a motorway exit,
//   150 m after a motorway merge; in free steering also when the car has turned > 45° and straightened again.
//
// Rules judged (Swiss rules / Vaud exam practice), for every step of the route:
//   turn (junction, STOP, end of road, on-ramp, TCS entrance)  correct side on >= 30 m before (>= 50 m where the limit is > 50), or >= 3 s.
//       nothing -> fault · other side -> fault · on later than 15 m AND 2 s before -> warning "Signal earlier"
//       (when two turns follow each other closely the distances shrink to 60 % of the room there is)
//   roundabout, 1st exit close to the entry    like a right turn: right signal on the approach
//   roundabout, other exits                    nothing on entry; RIGHT on when you leave the ring, switched on after the exit before
//       yours: not on when leaving -> fault · on before the last (ring / exit-number x 1.5) metres -> warning "too early" ·
//       on only in the last min(6 m, 25 % of the ring) -> warning "earlier" · LEFT on entry: accepted when the exit is to the left, else a warning (misleading)
//   mini-roundabout taken as a left turn        never a fault: left signal accepted, right when leaving -> good
//   motorway merge                              LEFT on >= 60 m (or 3 s) before the end of the acceleration lane; still on 100 m after -> warning
//   motorway exit                               RIGHT on >= 100 m before the exit lane; less -> warning; nothing -> fault
//   signal on with nothing within 150 m for 4 s / 40 m -> warning "Why are you signalling?" (or "Indicator still on" after a manoeuvre)
//   free steering on the motorway: sideways move > 2 m without a signal -> warning
// N / B / J jumps and route changes: a manoeuvre whose signalling zone you were teleported into is not judged.
//
// API (window.SIGNALS): init(SIM) · toggle(side) · set(side|null) · plan(route) -> manoeuvres · wantAt(route, d) -> side a
//   vehicle driving the route forwards should show at d (used by traffic.js and by the autopilot) · log · stats · panelHtml()
(() => {
  let SIM, S, tNow = 0;
  const ang = (a, b) => ((a - b) % 360 + 540) % 360 - 180;
  const RB = /roundabout|rotary/, ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th' };
  const pt = (r, d) => SIM.pointAt(Math.max(0, Math.min(r._len, d)), r);
  const brg = (r, a, b) => SIM.bearing(pt(r, a), pt(r, b));
  const hd = (r, d) => brg(r, d - 2.5, d + 2.5);

  // ---------------- plan: what has to be signalled where ----------------
  function plan(r) {
    if (!r) return []; if (r._sig) return r._sig; if (!r._len || !SIM) return [];
    const out = [], st = r.steps || [], lab = r.labels || []; let prevEnd = 0;
    for (let k = 0; k < st.length; k++) { const s = st[k]; if (s.type === 'depart' || s.type === 'arrive') continue;
      const base = (SIM.limitAt(Math.max(0, s.d - 25), r) || 50) > 50 ? 50 : 30, room = Math.max(5, s.d - prevEnd);
      let m = null;
      if (RB.test(s.type)) {
        // ring = the left-hand arc after the entry kink; it ends where the route stops curving left (the exit kink follows)
        let last = null, gap = 0;
        for (let x = 2.5; x <= 110; x += 2.5) { const t = ang(hd(r, s.d + x + 2.5), hd(r, s.d + x - 2.5));
          if (t < -8) { last = x; gap = 0; } else if (last != null) { if (++gap > 1) break; } else if (x > 15) break; }
        const Lr = last != null ? last + 2.5 : 8, n = s.exit || (Lr < 20 ? 1 : 2), first = Lr < 10 || (n === 1 && Lr < 15);
        const late = Math.min(6, 0.25 * Lr);
        m = { kind: 'rbt', side: 'right', d0: s.d, d: s.d + Lr, Lr, n, first, late, early: s.d + Lr - Lr / n * 1.5, noEarly: n === 1,
          lead: Math.min(base, room * 0.6), cancelD: s.d + Lr + 12, txt: 'the roundabout exit', act: 'left the roundabout to the right' };
        if (first) { m.d = s.d + Math.min(Lr, 8); m.late = Math.min(15, m.lead / 2); m.onA = s.d - m.lead - 12; m.txt = 'taking the 1st exit of the roundabout'; }
        else m.onA = m.d - Math.max(late + 3, Lr / n);
      } else if (s.type === 'merge') {
        m = { kind: 'merge', side: 'left', d: s.d - 12, lead: 60, late: 25, cancelD: s.d + 150, stillD: s.d + 100, offA: s.d + 40, onA: s.d - 150, txt: 'merging onto the motorway', act: 'merged to the left' };
      } else if (s.type === 'off ramp') {
        m = { kind: 'exit', side: 'right', d: s.d, lead: 100, late: 40, cancelD: s.d + 60, onA: s.d - 180, txt: 'leaving the motorway', act: 'took the exit to the right' };
      } else {
        const nx = st[k + 1], pv = st[k - 1], nearN = nx && nx.d - s.d < 36, nearP = pv && pv.type !== 'depart' && s.d - pv.d < 36;
        const hb = nearP ? brg(r, s.d - 13, s.d - 5) : brg(r, s.d - 30, s.d - 12), ha = nearN ? brg(r, s.d + 5, Math.max(s.d + 9, Math.min(s.d + 16, nx.d - 4))) : brg(r, s.d + 15, s.d + 30);
        let dh = ang(ha, hb), xT = 0; const mod = s.mod || '';
        // the step can sit on the STOP line some metres before the corner itself: look for the bend up to 45 m further on
        if (!nearN && !nearP && /^(sharp )?(left|right)$/.test(mod)) for (let x = 5; x <= 45 && (!nx || s.d + x < nx.d - 30); x += 5) { const q = ang(brg(r, s.d + x + 15, s.d + x + 30), brg(r, s.d + x - 30, s.d + x - 12));
          if (Math.abs(q) > Math.abs(dh) + 10 && (q > 0) === /right/.test(mod)) { dh = q; xT = x; } }
        let side = /left|uturn/.test(mod) ? 'left' : /right/.test(mod) ? 'right' : null; if (Math.abs(dh) >= 45 || !side) side = Math.abs(dh) >= 30 ? (dh > 0 ? 'right' : 'left') : side;
        // a real turn: plain left / right of 30° or more (or an on-ramp); "slight" only when a turn / end of road bends 45° or more;
        // forks, "continue slight ..." and "straight" steps are bends or lane choices: signalling there is optional, never a fault
        const ad = Math.abs(dh), need = side && (s.type === 'on ramp' || (ad >= 30 && /^(sharp )?(left|right)$|uturn/.test(mod)) || (ad >= 45 && /slight/.test(mod) && /^(turn|end of road)$/.test(s.type)));
        if (!side) continue;
        const mini = lab.some(l => l.kind === 'roundabout' && Math.abs(l.d - s.d) < 25);
        const lead = Math.min(base, room * 0.6);
        if (!need || s.d < 40) m = { kind: 'opt', opt: true, side, d: s.d, cancelD: s.d + 25 };   // a turn within 40 m of the start (pulling out of the car park): nothing to signal for, never judged
        else if (mini && side === 'left') m = { kind: 'mini', side: 'right', d: s.d + 6, onA: s.d - 1, cancelD: s.d + 28, lead: 3, late: 0, txt: 'leaving the mini-roundabout' };
        else m = { kind: 'turn', side, d: s.d, lead, late: Math.min(15, lead / 2), base, cancelD: s.d + xT + 25, onA: s.d - lead - 12,
          txt: 'turning ' + side + (s.name ? ' (' + s.name + ')' : ''), act: 'turned ' + side };
      }
      m.step = s; m.st = 'idle'; if (m.offA == null) m.offA = m.cancelD; out.push(m); if (!m.opt) prevEnd = (m.kind === 'rbt' ? m.d : s.d) + 8;
    }
    return r._sig = out;
  }
  // side a vehicle that drives route r forwards should be showing at d (null = none)
  function wantAt(r, d, keep = true) { const P = plan(r); let pv = null;
    for (const m of P) { if (m.opt) continue; if (m.d > d) { if (d >= m.onA) return m.side; break; } pv = m; }
    if (keep && pv && d < Math.min(pv.offA, pv.d + 15)) return pv.side;
    return null; }

  // ---------------- the indicator itself ----------------
  let onD = 0, onT = 0, onWall = 0, hRef = null, hLow = 0, hPrev = null, straightT = 0, whyT = 0, whyM = 0, whyDone = false, stillDone = false;
  let prevSig = null;   // the indicator that was just switched off: { side, onD, onT, offT }
  function setSig(side, quiet) { side = side === 'left' || side === 'right' ? side : null; if (S.signal === side) return;
    if (S.signal) prevSig = { side: S.signal, onD, onT, offT: tNow };
    S.signal = side; onD = SIM.d; onT = tNow; onWall = performance.now(); hRef = null; straightT = 0; whyT = whyM = 0; whyDone = stillDone = false; hud(); }
  function toggle(side) { if (S.mode !== 'drive' || S.loading) return; setSig(S.signal === side ? null : side); }

  let elL, elR, lastHud = '';
  function makeHud() {
    const css = document.createElement('style');
    css.textContent = `.sigA{font-size:30px;line-height:1;color:#26302a;transition:color .05s;user-select:none}.sigA.on{color:#3df07a;text-shadow:0 0 12px #3df07a,0 0 3px #fff}`;
    document.head.appendChild(css);
    const dash = document.querySelector('#dash'); elL = document.createElement('div'); elR = document.createElement('div'); elL.className = elR.className = 'sigA'; elL.textContent = '⬅'; elR.textContent = '➡';
    elL.title = 'Left indicator (Q)'; elR.title = 'Right indicator (E)';
    if (dash) { dash.insertBefore(elL, dash.firstChild); dash.appendChild(elR); }
    const help = document.querySelector('#help'); if (help) { const s = document.createElement('span'); s.innerHTML = '<br><kbd>Q</kbd> / <kbd>E</kbd> indicator left / right (press again = off)'; help.appendChild(s); }
  }
  function hud() { const sig = S.signal, lit = sig && Math.floor((performance.now() - onWall) / 360) % 2 === 0, k = (sig || '') + (lit ? 1 : 0); if (k === lastHud) return; lastHud = k;
    elL.classList.toggle('on', sig === 'left' && lit); elR.classList.toggle('on', sig === 'right' && lit); }

  // ---------------- judge ----------------
  const log = [], stats = { fault: 0, warn: 0, ok: 0 };
  function report(kind, msg, m) { const auto = !!S.auto; log.push({ t: +tNow.toFixed(1), d: Math.round(SIM.d), kind, msg, auto, at: m ? Math.round(m.step.d) : null }); if (log.length > 120) log.shift();
    if (!auto) stats[kind]++;
    if (kind !== 'ok' && !S.paused) SIM.toast((kind === 'fault' ? '✗ ' : '⚠ ') + msg, kind === 'fault' ? 's3' : '', kind === 'fault' ? 5000 : 3200);
    render(); }
  const esc = t => String(t).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  function panelHtml() { const col = { fault: '#ff4d4f', warn: '#ffb020', ok: '#2ecc71' }, ic = { fault: '✗', warn: '⚠', ok: '✓' }, last = log.slice(-4).reverse();
    return `<div class="scDb" style="border-left-color:#3df07a"><b>Signals</b> <span>✗ ${stats.fault} · ⚠ ${stats.warn} · ✓ ${stats.ok} · <kbd>Q</kbd> left <kbd>E</kbd> right</span>` +
      last.map(e => `<br><b style="color:${col[e.kind]}">${ic[e.kind]}</b> <span>${esc(e.msg)}${e.auto ? ' (autopilot)' : ''}</span>`).join('') + '</div>'; }
  function render() { const SC = window.SCENARIOS; if (SC && SC.render) try { SC.render(); } catch (e) {} }

  // A manoeuvre is judged at one point (the merge point, the end of the ring…). Drivers often cancel the indicator a moment before it, when the
  // manoeuvre feels done: an indicator switched off within the last 3 s still counts, with its own switch-on point.
  function judge(m) { let sig = S.signal, oD = onD, oT = onT; if (!sig && prevSig && tNow - prevSig.offT < 3) { sig = prevSig.side; oD = prevSig.onD; oT = prevSig.onT; }
    const leadM = m.d - oD, leadT = tNow - oT;
    if (m.kind === 'mini') { if (sig === 'right') report('ok', 'Mini-roundabout: right signal when leaving', m); return; }
    if (m.kind === 'rbt' && !m.first) { const ex = (ORD[m.n] || m.n + 'th') + ' exit';
      if (sig !== 'right') report('fault', `No right signal when leaving the roundabout (${ex})`, m);
      else if (m.wasEarly && !m.noEarly) report('warn', 'Right signal too early on the roundabout: switch it on only after you have passed the exit before yours', m);
      else if (leadM < m.late && leadT < 1) report('warn', 'Signal earlier: right indicator as soon as you pass the exit before yours', m);
      else report('ok', `Roundabout (${ex}): right signal before leaving`, m);
      return; }
    if (m.leftF && sig === 'left') return;   // already faulted for signalling left at the roundabout
    if (!sig) report('fault', 'No signal before ' + m.txt, m);
    else if (sig !== m.side) report('fault', `Signalled ${sig} but ${m.act}`, m);
    else if (leadM >= m.lead - 0.5 || leadT >= 3) report('ok', `Signalled ${sig} ${Math.round(leadM)} m before ${m.txt}`, m);
    else if (leadM < m.late && leadT < 2) report('warn', `Signal earlier: only ${Math.max(0, Math.round(leadM))} m before ${m.txt} (aim for ${m.kind === 'exit' ? 100 : m.kind === 'merge' ? 60 : m.base || 30} m or 3 s)`, m);
    else if (m.kind === 'exit') report('warn', `Signal earlier: ${Math.round(leadM)} m before the motorway exit (aim for 100 m or more)`, m);
    else report('ok', `Signalled ${sig} ${Math.round(leadM)} m before ${m.txt} (a little late: aim for ${m.base || m.lead} m)`, m);
  }

  let lastR = null, prevD = 0, latRef = null, latT = 0, lcCool = 0; const sigSeen = { left: -99, right: -99 };   // when each indicator was last on
  function reset(r, d) { lastR = r; prevD = d; for (const m of plan(r)) { m.wasEarly = m.leftF = false;
      const z0 = m.kind === 'rbt' && !m.first ? m.d0 - 5 : m.kind === 'mini' ? m.d - 8 : m.d - Math.min(m.lead || 0, m.kind === 'merge' || m.kind === 'exit' ? 30 : 99) - 5;
      m.st = d > z0 && d < m.cancelD ? 'skip' : 'idle'; }
    if (S.signal && d > 1) setSig(null); onD = d; latRef = null; }
  function tick(dt) {
    hud();
    const r = SIM.route; if (!r || SIM.loading || S.mode !== 'drive' || S.paused) return;
    tNow += dt; const d = SIM.d, v = SIM.v, P = plan(r), sig0 = S.signal;
    if (r !== lastR || Math.abs(d - prevD) > 15) reset(r, d);
    let nearM = false;
    for (const m of P) {
      if (m.d - d > 520) break; if (d - m.cancelD > 200) continue;
      if (m.d > d - 5 && m.d - d < (m.kind === 'exit' ? 500 : m.kind === 'merge' ? 320 : 150) || (d >= m.d && d < m.cancelD + 5)) nearM = true;
      if (m.opt) { if (prevD < m.cancelD && d >= m.cancelD && S.signal === m.side && onD < m.d && wantAt(r, d, false) !== S.signal) setSig(null); continue; }
      if (m.kind === 'rbt' && m.st === 'idle' && d < m.d) {
        // LEFT on entry: fine when you leave to the left (many instructors teach it; never a fault). Only when the exit is NOT to the left is it a remark: it misleads
        if (S.signal === 'left' && d > m.d0 - 30 && !m.leftF) { m.leftF = true; if (ang(hd(r, m.d + 10), hd(r, m.d0 - 10)) > -30) report('warn', 'Left signal on entering the roundabout, but your exit is not to the left: it misleads the others (RIGHT when you leave)', m); }
        if (!m.first && S.signal === 'right' && d > m.d0 - 40 && d < m.early) m.wasEarly = true; }
      if (prevD < m.d && d >= m.d && m.st === 'idle') { m.st = 'done'; judge(m); }
      if (m.stillD && prevD < m.stillD && d >= m.stillD && S.signal === m.side && onD < m.d && !S.auto) report('warn', 'Indicator still on 100 m after merging: cancel it', m);
      if (S.auto && m.offA < m.cancelD && prevD < m.offA && d >= m.offA && S.signal === m.side) setSig(null);
      if (prevD < m.cancelD && d >= m.cancelD && S.signal && (S.signal === m.side || onD < m.d) && wantAt(r, d, false) !== S.signal) setSig(null);   // (not when the next manoeuvre already needs it)
    }
    // free steering: the stalk clicks off when the car has turned > 45° towards the signalled side and runs straight again
    const cp = SIM.poseProvider && SIM.cameraPose ? SIM.cameraPose() : null;
    if (S.signal && cp && dt > 0) { const h = cp.carHeading; if (hRef == null) { hRef = h; hLow = 0; hPrev = h; }
      const dh = ang(h, hRef) * (S.signal === 'right' ? 1 : -1), rate = Math.abs(ang(h, hPrev)) / dt; hPrev = h; hLow = Math.min(hLow, dh);
      if (dh - hLow > 45 && rate < 4 && v > 0.5) { straightT += dt; if (straightT > 0.6) setSig(null); } else straightT = 0; }
    // forgotten / pointless signal
    const bikeM = !!(window.BIKES && BIKES.enc) || !!(S.signal === 'left' && window.CALMING && CALMING.sigZone && CALMING.sigZone(d));   // calming: moving out round an obstacle on your side is a reason to signal left   // bikes: a cyclist to overtake is a reason to signal (bikes.js judges those signals)
    if (S.signal && !S.auto && v > 2 && !nearM && !bikeM && !(window.LANES && LANES.mineAt && LANES.mineAt(d) >= 2) /* lanes: two lanes my way = a lane change is a reason to signal */) { whyT += dt; whyM += v * dt;
      const mw = (SIM.limitAt(d) || 50) >= 100;   // motorway: an indicator may be on for a lane change; only a forgotten one (10 s) is remarked
      if (!whyDone && whyT > (mw ? 10 : 4) && whyM > 40) { whyDone = true; report('warn', P.some(m => !m.opt && m.d < d && m.d > onD) ? 'Indicator still on: cancel it' : 'Why are you signalling? There is nothing to signal for within 150 m'); }
      if (!stillDone && whyT > 8 && whyM > 100) { stillDone = true; report('warn', `Indicator still on (${S.signal}): press ${S.signal === 'left' ? 'Q' : 'E'} to cancel`); } }
    else if (nearM || bikeM) whyT = whyM = 0;
    // free steering on the motorway: a lane change needs a signal. The signal counts when it was on at any moment of the last 8 s: the move is only
    // recognised once the car is 2 m over, and by then the driver has often cancelled it (or the stalk clicked off).
    if (S.signal) sigSeen[S.signal] = tNow;
    const F = window.FREEDRIVE; lcCool -= dt;
    if (F && F.active && (SIM.limitAt(d) || 50) >= 100 && !nearM && v > 15 && !(window.LANES && LANES.judges && LANES.judges(d)) /* lanes.js judges lane changes where lanes are surveyed */) { const lat = F.offset;   // the car against the route line. (It was measured against laneAt(d): where the intended lane itself shifts, that reported a lane change the car never made.)
      if (latRef == null) { latRef = lat; latT = 0; }
      if (Math.abs(lat - latRef) < 0.6) { latT += dt; if (latT > 3) { latRef = lat; latT = 0; } }
      else if (Math.abs(lat - latRef) > 2) { const side = lat < latRef ? 'left' : 'right'; if (S.signal !== side && tNow - sigSeen[side] > 8 && lcCool <= 0 && !S.auto) { lcCool = 10; report('warn', `Lane change to the ${side} without signalling`); } latRef = lat; latT = 0; } }
    else latRef = null;
    // autopilot shows the right timing
    if (S.auto) { const w = wantAt(r, d, false); if (w && S.signal !== w) setSig(w); }
    prevD = d;
  }

  window.SIGNALS = {
    init(sim) { SIM = sim; S = SIM.state; S.signal = null; makeHud();
      SIM.onRoute(r => { try { reset(r, SIM.d); setSig(null); } catch (e) { console.error('signals route', e); } });
      SIM.onTick(dt => { try { tick(dt); } catch (e) { console.error('signals', e); } }); setInterval(hud, 60);   // the arrows blink on wall time, also at low frame rates
      render(); },
    toggle, set: setSig, plan, wantAt, log, stats, panelHtml, _tick: dt => tick(dt),
  };
})();
