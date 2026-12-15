// The examiner: a stern male voice that reacts to your mistakes in French (ElevenLabs recordings when generated,
// else the browser voice). Watches the fault/ok toasts raised by scenarios/life/signals, plus its own speeding check.
// Lines: ../data/examiner-lines.json (loaded at start). U toggles the examiner (directions stay on K).
(() => {
  const RULES = [   // fault text (English, from the modules) -> line category
    [/wrong lane/i, 'lane_wrong'], [/crossed a solid line/i, 'lane_solid'], [/hatched area|traffic island/i, 'lane_hatch'],   // lanes.js
    [/narrow road.*(blind bend|half of)/i, 'nroad_fast'], [/narrow road|route étroite/i, 'nroad_meet'],   // narrow: roads too narrow for two cars (narrow.js) — first, their texts also contain 'oncoming', 'km/h', 'keep'
    [/narrowing|rétrécissement/i, 'narrow_fault'],   // calming: village-entry narrowing (calming.js) — first, its texts also contain 'oncoming car', 'priority'
    // lights: traffic lights (lights.js) — first, their texts also contain 'stop line', 'merge'…
    [/ran a red light/i, 'light_red'],
    [/one vehicle per green/i, 'light_meter'],
    // roadworks: road works (roadworks.js) — first, their texts also contain 'speeding', 'too close', 'overtaking', 'oncoming'…
    [/speeding in road works/i, 'works_speed'],
    [/temporary (red )?light|red light at the road works/i, 'works_red'],
    [/flagman/i, 'works_flagman'],
    [/worker|hit the cones/i, 'works_close'],
    [/overtaking in the road works/i, 'works_overtake'],
    [/road works/i, 'works_speed'],
    // bikes: overtaking cyclists (bikes.js) — before the general rules, their texts also contain 'too close', 'collision', 'crossing', 'signal'…
    [/too close to the cyclist|close pass/i, 'bike_close'],
    [/oncoming (car|van|vehicle|cyclist|lane)/i, 'bike_oncoming'],
    [/overtaking (before|within|at|with)/i, 'bike_blind'],
    [/cut in too early/i, 'bike_cutin'],
    [/collision|you hit|crash|touch/i, 'collision'],
    [/emergency stop|too late|braked late|late reaction/i, 'late'],
    [/pedestrian|zebra|child/i, 'pedestrian'],
    [/without looking|look(ed)? (left|right)|didn'?t look/i, 'look'],
    [/full stop|no stop|stop line|rolled|\bstop\b/i, 'stop'],
    [/priority/i, 'priority'],
    [/roundabout|on the ring|give way to the left/i, 'roundabout'],
    [/signalled (left|right) but|wrong (side|indicator)/i, 'signal_wrong'],
    [/signal|indicator|blinker/i, 'signal'],
    [/2 seconds|3 seconds|too close|keep \d/i, 'distance'],
    [/merg|acceleration lane|below \d+ km\/h/i, 'merge'],
    [/keep right/i, 'keepright'],
    [/speed|too fast|km\/h over/i, 'speeding'],
  ];
  let L = null, on = true, last = {}, faults = [], lastAny = -1e9, startedFor = null, overSince = 0, lastSpeedLine = -1e9;
  let lastVoice = performance.now(), talkAfter = 45000 + Math.random() * 35000, slowSince = 0, lastSlow = -1e9, lastBrake = -1e9, prevV = 0, decS = 0, hardT = 0, brakeFrom = 0;
  const bag = {};   // small talk: a shuffled bag, so every line comes once before any repeats
  const fromBag = cat => { const arr = L && L[cat]; if (!arr) return null; if (!bag[cat] || !bag[cat].length) bag[cat] = [...arr].sort(() => Math.random() - 0.5); return bag[cat].pop(); };
  try { on = JSON.parse(localStorage.getItem('3d:examiner') ?? 'true'); } catch {}
  const pick = cat => { const arr = L && L[cat]; if (!arr || !arr.length) return null; let i, n = 0; do { i = Math.floor(Math.random() * arr.length); } while (arr.length > 1 && i === last[cat] && ++n < 5); last[cat] = i; return arr[i]; };
  const voiceSet = () => (window.SETTINGS && SETTINGS.get('examiner')) || 'on';   // settings panel: 'on' | 'directions' | 'off'
  function say(cat, urgent = true, isWarn = false) { if (voiceSet() !== 'on') return;
    if (!on || !window.VOICE_FR) return; const now = performance.now();
    if (now - lastAny < 2500 && cat !== 'collision') return;       // never a wall of shouting
    const line = pick(cat); if (!line) return; lastAny = now;
    VOICE_FR.say(line, urgent);
    if (isWarn || ['good', 'start', 'smalltalk', 'too_slow', 'patience' /* bikes: */].includes(cat)) return;
    faults.push(now); faults = faults.filter(t => now - t < 90000);
    if (faults.length >= 3 && Math.random() < 0.7) { faults = []; setTimeout(() => { const e = pick('escalate'); if (e && on) VOICE_FR.say(e, true); }, 2600); }
  }
  const WARN_RULES = [   // ⚠ warnings (no colour class) -> line category
    [/narrow road:.*waits for you/i, 'nroad_go'], [/narrow road:.*you can see/i, 'nroad_fast'], [/route étroite/i, 'nroad_ahead'],   // narrow: (narrow.js)
    [/you have priority at the narrowing/i, 'narrow_go'], [/rétrécissement in \d|narrowing ahead/i, 'narrow_ahead'],   // calming:
    [/priorité de droite in \d|priorité de droite:|again, priorité/i, 'pr_ahead'], [/unsigned junction in|no sign seen|again, (unsigned|side road)/i, 'pr_unsigned'], [/must give way to you/i, 'pr_go'], [/priorité de droite junction entered/i, 'pr_fast'],   // pr: heads-up / tips of prtraffic.js
    [/brake earlier/i, 'brake_late'],
    [/amber light at/i, 'light_amber'], [/over the stop line/i, 'light_line'], [/before green/i, 'light_early'],   // lights: (lights.js)
    [/road works ahead/i, 'works_ahead'],   // roadworks: heads-up ~200 m before a zone
    [/amber at the temporary light/i, 'works_amber'],   // roadworks:
    [/close pass|to the cyclist/i, 'bike_close'],   // bikes: passed a cyclist with 1.0–1.5 m
    [/(seconds|too close|following distance).*(wet|rain)|(wet|rain).*(seconds|too close)/i, 'distance_wet'],
    [/seconds behind|too close|following distance|keep \d/i, 'distance'],
    [/visibility/i, 'visibility'],
    [/too early/i, 'signal_early'],
    [/left signal is not needed/i, 'mini_left'],
    [/still on|cancel it/i, 'indicator_on'],
    [/why are you signalling/i, 'why_signal'],
    [/signal earlier|indicator|signal/i, 'signal'],
    [/pedestrian/i, 'ped_fast'],
    [/lane choice|lanes split ahead/i, 'lane_ahead'],   // lanes.js
    [/unclear priority in/i, 'pr_unclear'],   // prtraffic: neutral junctions (painted strip / flush band across the side road)
    [/give way in \d|teeth are on your road/i, 'yield_ahead'],   // prtraffic: the learner's own give-way
    [/keep right|left of the centre/i, 'keepright'],
    [/bend/i, 'bend'],
    [/brakes for a parking|car ahead brakes/i, 'lead_brake'],
  ];
  const warnCool = {};
  function warnVoice(text) {
    let cat = 'warn_generic'; for (const [re, c] of WARN_RULES) if (re.test(text)) { cat = c; break; }
    const now = performance.now(); if (warnCool[cat] != null && now - warnCool[cat] < 15000) return; warnCool[cat] = now;
    say(cat, false, true);
  }
  function categorize(text) { for (const [re, cat] of RULES) if (re.test(text)) return cat; return 'generic'; }
  window.EXAMINER = {
    async init(SIM) {
      try { L = await (await fetch('../data/examiner-lines.json')).json(); } catch (e) { console.warn('examiner: no lines', e); return; }
      // fault / pass toasts from the other modules
      const t = document.getElementById('toast');
      if (t) new MutationObserver(() => {
        if (t.style.display === 'none' || !t.textContent) return;
        const txt = t.textContent, cls = t.className;
        if (/^\s*🅿/.test(txt)) return;   // parking: parking.js speaks its own lines (park_* categories)
        if (/\bs3\b/.test(cls)) say(categorize(txt));
        else if (!/\bok\b/.test(cls) && (/^\s*⚠/.test(txt) || /too close|keep right|signal earlier|indicator still|visibility|too fast past/i.test(txt))) warnVoice(txt);
        else if (/\bok\b/.test(cls) && /road works|temporary red light|flagman/i.test(txt)) { if (!/autopilot/i.test(txt)) say('works_good', false); }   // roadworks: praise at the works
        else if (/\bok\b/.test(cls) && /waited for green/i.test(txt)) { if (!/autopilot/i.test(txt)) say('light_good', false); }   // lights: waited for the green light
        else if (/\bok\b/.test(cls) && /waited behind the cyclist/i.test(txt)) say('patience', false);
        else if (/\bok\b/.test(cls) && /narrow road/i.test(txt)) { if (!/autopilot/i.test(txt)) say('nroad_good', false); }   // narrow: slowed / stopped at the edge for an oncoming car
        else if (/\bok\b/.test(cls) && /narrowing/i.test(txt)) { if (!/autopilot/i.test(txt)) say('narrow_good', false); }   // calming: waited for the oncoming car at a narrowing   // bikes: patience behind a cyclist gets its own praise
        else if (/\bok\b/.test(cls) && Math.random() < 0.35 && !/autopilot/i.test(txt)) say('good', false);
      }).observe(t, { attributes: true, childList: true, characterData: true, subtree: true });
      // speeding: over the limit by > 5 km/h for 1.5 s (not on autopilot); much over: the harsher line
      SIM.onTick(dt => {
        const S = SIM.state; if (!SIM.route || S.paused) return;
        if (!S.auto && startedFor !== SIM.route.id && SIM.v > 2) { startedFor = SIM.route.id; if (SIM.d < 150) say('start', false); }
        const lim = SIM.limitAt(SIM.d), kmh = SIM.v * 3.6, now = performance.now();
        // any speech (directions or reactions) resets the silence timer
        if (window.VOICE_FR && VOICE_FR.busy) lastVoice = now;
        const r = SIM.route, nt = r && r.turns.find(t => t.d > SIM.d + 2), calm = !nt || nt.d - SIM.d > 250;
        const scenarioActive = !!document.querySelector('#scen .scRow b[style*="ffb020"]');
        // awkward small talk after a long silence, only when nothing demanding is coming
        if (on && voiceSet() === 'on' && !S.auto && SIM.v > 4 && calm && !scenarioActive && now - lastVoice > talkAfter && now - lastAny > 20000) {
          const line = fromBag('smalltalk'); if (line && window.VOICE_FR) { VOICE_FR.say(line, false); lastVoice = now; lastAny = now; talkAfter = 40000 + Math.random() * 50000; }
        }
        // harsh braking (> 6.5 m/s²), not when an emergency was the right call (fault toasts handle those)
        // smoothed over ~0.3 s; 'too hard' = close to full braking for half a second from above 25 km/h (normal stops stay quiet)
        const raw = (prevV - SIM.v) / Math.max(dt, 0.016); prevV = SIM.v; decS += (raw - decS) * Math.min(1, dt / 0.3);
        const bMax = (window.WEATHER && WEATHER.brake) || 6.5; hardT = decS > 0.85 * bMax ? hardT + dt : 0; if (decS < 0.5) brakeFrom = SIM.v;
        if (!S.auto && hardT > 0.5 && brakeFrom > 7 && SIM.v > 1 && now - lastBrake > 30000 && !scenarioActive) { lastBrake = now; hardT = 0; say('hard_brake'); }
        // far too slow on a clear road (under 60 % of a ≥ 50 limit for 8 s, no turn within 150 m, nobody right ahead)
        const blocked = window.TRAFFIC && TRAFFIC.actors && TRAFFIC.actors.some(a => !a.removed && a.d != null && a.d > SIM.d && a.d - SIM.d < 70 && a.P && a.P.route === r && a.P.dir > 0);
        const slowOk = lim >= 50 && !S.auto && SIM.v > 1.5 && kmh < lim * 0.6 && (!nt || nt.d - SIM.d > 150) && !blocked && !scenarioActive;
        if (slowOk) { if (!slowSince) slowSince = now; if (now - slowSince > 8000 && now - lastSlow > 45000) { lastSlow = now; say('too_slow', false); } } else slowSince = 0;
        if (!lim || S.auto || kmh <= lim + 5) { overSince = 0; return; }
        if (!overSince) overSince = now;
        if (now - overSince > 1500 && now - lastSpeedLine > 15000) { lastSpeedLine = now; say(kmh > lim + 20 ? 'speeding_bad' : 'speeding'); }
      });
      addEventListener('keydown', e => { if (e.key.toLowerCase() === 'u' && !e.ctrlKey && !e.metaKey) { on = !on; try { localStorage.setItem('3d:examiner', JSON.stringify(on)); } catch {} SIM.toast(on ? "L'expert est là (U)" : 'Examiner muted (U)', '', 1500); } });
      // core's "too fast for the bend" chip
      const bend = document.getElementById('bend');
      if (bend) new MutationObserver(() => { if (bend.offsetParent && bend.textContent) warnVoice('bend ' + bend.textContent); }).observe(bend, { attributes: true, childList: true, subtree: true });
      const help = document.getElementById('help'); if (help) help.insertAdjacentHTML('beforeend', '<br><kbd>U</kbd> examiner reactions on/off');
    },
  };
})();
