// French examiner voice: speaks the next direction the way a Vaud driving examiner would ("Au giratoire, prenez la
// deuxième sortie…"), at a realistic distance before each turn. Shared by the Street View trainer and the 3D drive.
// Uses the browser's speech synthesis (no download); prefers a fr-CH voice, else any French voice.
(() => {
  const ORD = ['', 'première', 'deuxième', 'troisième', 'quatrième', 'cinquième'];
  const side = m => /left/.test(m) ? 'à gauche' : /right/.test(m) ? 'à droite' : 'tout droit';
  const clean = s => (s || '').replace(/\b\d+\s*;?\s*/g, '').split(/[;,]/)[0].trim();
  const roadName = t => t && t.name && !/TCS entrance/i.test(t.name) ? t.name : '';
  function towards(t, turns, k) {   // "direction X": destination sign text; for the A1 ramp, the direction from the exit we'll take
    if (t.dest) { const d = clean(t.dest); if (d) return d; }
    if (t.type === 'on ramp' || t.type === 'merge') {
      const ex = turns.slice(k + 1).find(x => x.type === 'off ramp'); const dd = ex ? ex.dest || '' : '';
      if (/la sarraz|echallens|yverdon|orbe/i.test(dd)) return 'Yverdon'; if (/cossonay|crissier|renens|lausanne|morges/i.test(dd)) return 'Lausanne';
    }
    return '';
  }
  // the French sentence for turn t (with the following turn, to chain "puis tout de suite à gauche")
  function phrase(t, turns, k) {
    const nx = turns[k + 1], chain = nx && nx.d - t.d < 70 && !/arrive/.test(nx.type) && /left|right/.test(nx.mod) && !/roundabout|rotary/.test(nx.type)
      ? `, puis tout de suite ${side(nx.mod)}` : '';
    const dir = towards(t, turns, k), rd = roadName(t);
    const dirTxt = dir ? `, direction ${dir}` : '';
    switch (true) {
      case t.type === 'arrive': return t.say /* draw: a drawn scenario ends where the line ends */ || 'Nous rentrons au centre TCS. Garez-vous où je vous indique.';
      case /roundabout|rotary/.test(t.type): {
        const mw = turns.slice(k + 1, k + 3).find(x => (x.type === 'merge' || x.type === 'on ramp') && x.d - t.d < 900);
        if (mw && !dir) { const w = towards(mw, turns, turns.indexOf(mw)); return `Au giratoire, prenez la ${ORD[t.exit] || 'prochaine'} sortie, direction autoroute${w ? ' ' + w : ''}.`; }
        const onto = !dir && rd ? `, ${rd}` : '';
        if (t.exit) return `Au giratoire, prenez la ${ORD[t.exit] || t.exit + 'e'} sortie${dirTxt}${onto}${chain}.`;
        if (t.mod === 'straight') return `Au giratoire, continuez tout droit${dirTxt}${chain}.`;
        return /left/.test(t.mod) ? `Au giratoire, faites le tour et sortez à gauche${dirTxt}.` : `Au giratoire, prenez la première sortie à droite${dirTxt}${chain}.`;
      }
      case t.stop: return `Au stop, tournez ${side(t.mod)}${chain}.`;
      case t.type === 'end of road': return `Au bout de la route, tournez ${side(t.mod)}${chain}.`;
      case t.type === 'on ramp': return `Prenez l'autoroute${dirTxt}.`;
      case t.type === 'merge': return `Insérez-vous sur l'autoroute.`;
      case t.type === 'off ramp': return `Prenez la prochaine sortie${dir ? ', ' + dir : ''}.`;
      case t.type === 'fork': return `À la bifurcation, gardez ${/left/.test(t.mod) ? 'la gauche' : 'la droite'}${dirTxt}.`;
      case t.mod === 'straight' || t.type === 'continue' && !/left|right/.test(t.mod): return `Continuez tout droit${dirTxt}.`;
      case /slight/.test(t.mod): return `Prenez légèrement ${side(t.mod)}${rd ? ', ' + rd : ''}${chain}.`;
      case /sharp/.test(t.mod): return `Tournez franchement ${side(t.mod)}${chain}.`;
      default: return (k === 0 && !t.scn /* draw: a drawn scenario does not start at the TCS */ ? `En sortant du centre, tournez ${side(t.mod)}` : `À la prochaine intersection, tournez ${side(t.mod)}${rd ? ', ' + rd : ''}`) + `${chain}.`;
    }
  }
  // when to speak: examiners announce close in town, earlier at speed and before motorway exits
  function announceAt(t, kmh) {
    if (t.type === 'off ramp') return 900;
    if (t.type === 'on ramp') return 350;
    if (t.type === 'merge') return 120;
    if (t.type === 'arrive') return 250;
    return Math.max(90, Math.min(260, 60 + kmh * 2.4));   // ~2.5–4 s of driving + reaction margin
  }
  let voice = null, on = true;
  try { on = JSON.parse(localStorage.getItem('voiceFr') ?? 'true'); } catch {}
  function pickVoice() {
    const vs = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
    voice = vs.find(v => /fr[-_]CH/i.test(v.lang)) || vs.find(v => /^fr/i.test(v.lang) && /google|natural|online/i.test(v.name)) || vs.find(v => /^fr/i.test(v.lang)) || null;
  }
  if (window.speechSynthesis) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
  // ElevenLabs recordings (voice/manifest.js: { text: file }) when available, else the browser's French voice.
  const BASE = (() => { const s = [...document.scripts].find(x => /voice-fr\.js/.test(x.src)); return s ? s.src.replace(/voice-fr\.js.*$/, '') : ''; })();
  let cur = null, curText = '', curUrgent = false, curStart = 0; const queue = [];
  function finished() { cur = null; curText = ''; curUrgent = false; const n = queue.shift(); if (n) play(n.text, n.urgent); }
  function play(text, urgent) {
    curText = text; curUrgent = urgent; curStart = performance.now();
    const file = window.VOICE_MANIFEST && window.VOICE_MANIFEST[text];
    if (file) { const a = new Audio(BASE + 'voice/' + file); a.volume = 1; cur = a; a.onended = finished; a.onerror = () => { cur = null; tts(text, urgent); }; a.play().catch(() => { cur = null; tts(text, urgent); }); return; }
    tts(text, urgent);
  }
  function tts(text, urgent) {
    if (!window.speechSynthesis) { finished(); return; }
    const u = new SpeechSynthesisUtterance(text); u.lang = voice ? voice.lang : 'fr-CH'; if (voice) u.voice = voice;
    const shout = /!\s*$|!!|\?!/.test(text); u.rate = shout ? 1.12 : 0.95; u.pitch = shout ? 0.85 : 0.9;
    u.onend = finished; u.onerror = finished; cur = { pause() { speechSynthesis.cancel(); } }; speechSynthesis.speak(u);
  }
  function stopCurrent() { if (cur) { try { cur.pause(); } catch {} } if (window.speechSynthesis) speechSynthesis.cancel(); cur = null; }
  // urgent (examiner reactions) interrupt; an interrupted direction is repeated afterwards
  function speak(text, urgent = false) {
    if (!on || !text) return;
    if (window.SETTINGS && SETTINGS.get && SETTINGS.get('examiner') === 'off') return;   // 3D settings panel: examiner voice off = nothing is spoken (the text line stays on screen)
    if (urgent) {
      if (cur && !curUrgent && curText) queue.unshift({ text: curText, urgent: false });
      if (cur && curUrgent) { queue.unshift({ text, urgent: true }); return; }   // don't cut the examiner off mid-shout
      stopCurrent(); play(text, true); return;
    }
    if (cur) { if (curUrgent) { queue.push({ text, urgent: false }); return; } stopCurrent(); }
    play(text, false);
  }
  const VOICE_FR = window.VOICE_FR = {
    phrase, announceAt, speak,
    get on() { return on; },
    toggle() { on = !on; try { localStorage.setItem('voiceFr', JSON.stringify(on)); } catch {} if (!on) { queue.length = 0; stopCurrent(); } return on; },
    say: (text, urgent) => speak(text, urgent),
    get busy() { return !!cur; },
    hasVoice: () => !!voice,
    // call every frame/step with the current route turns, position d (m) and speed (km/h); returns the current French line (or '')
    _spoken: new Set(), _routeKey: null, _last: '',
    tick(routeKey, turns, d, kmh) {
      if (routeKey !== this._routeKey) { this._routeKey = routeKey; this._spoken.clear(); this._last = ''; }
      const k = turns.findIndex(t => t.d > d + 2); if (k < 0) return this._last;
      const t = turns[k], m = t.d - d, key = routeKey + ':' + k;
      if (m <= announceAt(t, kmh) && !this._spoken.has(key)) {
        // don't announce what was already chained into the previous sentence
        const prev = turns[k - 1], chained = prev && t.d - prev.d < 70 && this._spoken.has(routeKey + ':' + (k - 1)) && /left|right/.test(t.mod) && !/roundabout|rotary/.test(t.type);
        this._spoken.add(key);
        if (!chained) { this._last = phrase(t, turns, k); speak(this._last); }
      }
      if (m > announceAt(t, kmh) + 80) this._last = '';   // far from the next turn: clear the line
      return this._last;
    },
    // jumping (N/B, click): forget announcements ahead of the new position so they are spoken again
    reset(d, turns) { for (const k of [...this._spoken]) { const i = +k.split(':').pop(); if (turns[i] && turns[i].d > d) this._spoken.delete(k); } this._last = ''; },
    // 3D drive module hook
    init(SIM) {
      const el = document.createElement('div'); el.id = 'frLine';
      el.style.cssText = 'display:none';   // the quoted French sentence is spoken, no longer shown: the banner is one short line
      const top = document.getElementById('top'); if (top) top.appendChild(el);
      let lastD = 0;
      SIM.onTick(() => {
        const r = SIM.route; if (!r) return;
        if (Math.abs(SIM.d - lastD) > 150) this.reset(SIM.d, r.turns); lastD = SIM.d;
        const line = this.tick(r.id, r.turns, SIM.d, SIM.v * 3.6);
        el.textContent = line ? '🗣 « ' + line + ' »' : '';
      });
      addEventListener('keydown', e => { if (e.key.toLowerCase() === 'k' && !e.ctrlKey && !e.metaKey) SIM.toast(this.toggle() ? 'Voix française: activée (K)' : 'Voix française: coupée (K)', '', 1500); });
    },
  };
})();
