// The examiner: a stern male voice that reacts to your mistakes in French (ElevenLabs recordings when generated,
// else the browser voice). Watches the fault/ok toasts raised by scenarios/life/signals, plus its own speeding check.
// Lines: ../data/examiner-lines.json (loaded at start). U toggles the examiner (directions stay on K).
(() => {
  const RULES = [   // fault text (English, from the modules) -> line category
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
  let L = null, on = true, last = {}, faults = [], lastAny = 0, startedFor = null, overSince = 0, lastSpeedLine = 0;
  try { on = JSON.parse(localStorage.getItem('3d:examiner') ?? 'true'); } catch {}
  const pick = cat => { const arr = L && L[cat]; if (!arr || !arr.length) return null; let i, n = 0; do { i = Math.floor(Math.random() * arr.length); } while (arr.length > 1 && i === last[cat] && ++n < 5); last[cat] = i; return arr[i]; };
  function say(cat, urgent = true) {
    if (!on || !window.VOICE_FR) return; const now = performance.now();
    if (now - lastAny < 2500 && cat !== 'collision') return;       // never a wall of shouting
    const line = pick(cat); if (!line) return; lastAny = now;
    VOICE_FR.say(line, urgent);
    if (['good', 'start'].includes(cat)) return;
    faults.push(now); faults = faults.filter(t => now - t < 90000);
    if (faults.length >= 3 && Math.random() < 0.7) { faults = []; setTimeout(() => { const e = pick('escalate'); if (e && on) VOICE_FR.say(e, true); }, 2600); }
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
        if (/\bs3\b/.test(cls)) say(categorize(txt));
        else if (/\bok\b/.test(cls) && Math.random() < 0.35 && !/autopilot/i.test(txt)) say('good', false);
      }).observe(t, { attributes: true, childList: true, characterData: true, subtree: true });
      // speeding: over the limit by > 5 km/h for 1.5 s (not on autopilot); much over: the harsher line
      SIM.onTick(dt => {
        const S = SIM.state; if (!SIM.route || S.paused) return;
        if (!S.auto && startedFor !== SIM.route.id && SIM.v > 2) { startedFor = SIM.route.id; if (SIM.d < 150) say('start', false); }
        const lim = SIM.limitAt(SIM.d), kmh = SIM.v * 3.6, now = performance.now();
        if (!lim || S.auto || kmh <= lim + 5) { overSince = 0; return; }
        if (!overSince) overSince = now;
        if (now - overSince > 1500 && now - lastSpeedLine > 15000) { lastSpeedLine = now; say(kmh > lim + 20 ? 'speeding_bad' : 'speeding'); }
      });
      addEventListener('keydown', e => { if (e.key.toLowerCase() === 'u' && !e.ctrlKey && !e.metaKey) { on = !on; try { localStorage.setItem('3d:examiner', JSON.stringify(on)); } catch {} SIM.toast(on ? "L'expert est là (U)" : 'Examiner muted (U)', '', 1500); } });
      const help = document.getElementById('help'); if (help) help.insertAdjacentHTML('beforeend', '<br><kbd>U</kbd> examiner reactions on/off');
    },
  };
})();
