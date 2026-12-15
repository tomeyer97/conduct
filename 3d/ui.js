// Calm HUD: what you need while driving stays, everything you'd have to READ goes away until you ask for it.
//  - feedback messages: a small strip under the next-turn banner (✗ red / ✓ green / info), fading, never mid-screen
//  - exam scenarios panel: a tiny score badge (top-right); Tab opens the full list + debriefs + coach
//  - coach panel (bottom): hidden by default, shown with Tab
//  - controls box: hidden by default; H toggles it (a small "H · controls" hint stays)
(() => {
  const css = document.createElement('style');
  css.textContent = `
  /* feedback strip instead of a mid-screen box */
  #toast { top: 300px !important; left: 12px !important; transform: none !important; padding: 4px 12px !important;
    font-size: 13px !important; font-weight: 600 !important; max-width: 520px !important; text-align: left !important;
    background: rgba(15,17,21,.72) !important; border: 0 !important; border-left: 3px solid #9aa3b2 !important; border-radius: 8px !important;
    box-shadow: none !important; transition: opacity .4s; z-index: 11 !important; }
  #toast.s3 { border-left-color: #ff4d4f !important; } #toast.ok { border-left-color: #2ecc71 !important; }
  #toast.s3::before { content: '✗ '; color: #ff4d4f; } #toast.ok::before { content: '✓ '; color: #2ecc71; }
  /* exam panel: score badge unless Tab */
  body:not(.ui-info) #scen { width: auto !important; max-height: none !important; overflow: visible !important; padding: 4px 10px !important;
    top: 12px !important; right: 12px !important; bottom: auto !important; opacity: .85; }
  body:not(.ui-info) #scen > :not(.scHead) { display: none !important; }
  body:not(.ui-info) #scen .scHead { margin: 0 !important; font-size: 12px !important; gap: 8px; }
  body.ui-info #scen { top: 12px !important; right: 12px !important; bottom: auto !important; max-height: 70vh !important; }
  /* coach: only with Tab */
  body:not(.ui-info) #coach { display: none !important; }
  /* controls box hidden by default */
  #help { display: none !important; }   /* the old run-on controls box (every module appended a line to it) is replaced by #helpClean below */
  #helpClean { position: absolute; right: 12px; top: 12px; z-index: 40; width: 430px; max-width: calc(100vw - 24px); max-height: calc(100vh - 24px); overflow: auto; box-sizing: border-box;
    padding: 14px 16px 12px; background: rgba(15,17,21,.96); border: 1px solid #2a2f3a; border-radius: 12px; box-shadow: 0 6px 24px rgba(0,0,0,.45); color: #e8eaed; font: 13px/1.45 system-ui, sans-serif; display: none; }
  #helpClean.on { display: block; }
  #helpClean h3 { margin: 0 0 8px; font-size: 15px; display: flex; justify-content: space-between; align-items: center; }
  #helpClean h3 button { font: 700 12px system-ui; color: #e8eaed; background: #2b3038; border: 1px solid #4f8cff; border-radius: 8px; padding: 5px 10px; cursor: pointer; }
  #helpClean h3 button:hover { background: #4f8cff; }
  #helpClean h4 { margin: 10px 0 3px; font-size: 11px; color: #9aa3b2; text-transform: uppercase; letter-spacing: .06em; }
  #helpClean table { border-collapse: collapse; width: 100%; } #helpClean td { padding: 2px 0; vertical-align: top; } #helpClean td:first-child { width: 118px; white-space: nowrap; }
  #helpClean kbd { background: #1f232c; border: 1px solid #3a4150; border-radius: 4px; padding: 0 5px; font: 600 11px ui-monospace, monospace; color: #e8eaed; }
  #uiHint { position: absolute; right: 12px; bottom: 12px; z-index: 10; font: 600 11px system-ui; color: #9aa3b2; background: rgba(15,17,21,.6);
    padding: 3px 8px; border-radius: 6px; pointer-events: none; }
  #uiHint kbd { background: #1f232c; border: 1px solid #2a2f3a; border-radius: 4px; padding: 0 4px; font: 600 10px ui-monospace, monospace; color: #e8eaed; }
  `;
  document.head.appendChild(css);
  let info = false, helpOn = false;
  try { info = JSON.parse(localStorage.getItem('3d:ui:info') ?? 'false'); helpOn = JSON.parse(localStorage.getItem('3d:ui:help') ?? 'false'); } catch {}
  const apply = () => {
    document.body.classList.toggle('ui-info', info);
    const h = document.getElementById('helpClean'); if (h) h.classList.toggle('on', helpOn);
    const hint = document.getElementById('uiHint'); if (hint) hint.innerHTML = `<kbd>H</kbd> ${helpOn ? 'close controls' : 'controls'} · <kbd>Tab</kbd> ${info ? 'hide coach' : 'coach'}`;
  };
  window.CALMUI = {
    init(SIM) {
      const hint = document.createElement('div'); hint.id = 'uiHint'; document.body.appendChild(hint);
      // the controls, grouped; H or the button closes it
      const K = t => t.split(' ').map(k => k === '/' || k === '+' || k === '–' ? k : `<kbd>${k}</kbd>`).join(' '), row = (k, t) => `<tr><td>${K(k)}</td><td>${t}</td></tr>`, grp = (name, rows) => `<h4>${name}</h4><table>${rows.map(r => row(r[0], r[1])).join('')}</table>`;
      const next = !!window.FULL, hc = document.createElement('div'); hc.id = 'helpClean';
      hc.innerHTML = `<h3>Controls <button type="button" id="helpClose">Close · H</button></h3>` +
        grp('Driving', [['W', 'accelerate'], ['S', 'brake · press again when stopped = reverse'], ['A / D', 'steer left / right'], ['Space', 'autopilot on / off'], ['Backspace', 'put the car back in its lane']]) +
        grp('Looking', [['Mouse', 'click the view once, then move the mouse to look around'], ['Esc', 'free the mouse'], ['Y', 'glance at the rear-view mirror'], ['C', 'cockpit and mirrors: full / mirrors only / off']]) +
        grp('Indicators', [['Q', 'left indicator (again = off)'], ['E', 'right indicator (again = off)']]) +
        grp('Route', [['1 – 9', 'choose a route (or the buttons top left)'], ['N / B', 'jump to the next / previous turn'], ['J', 'jump to the next exam scenario'], ['Shift + V', 'village drill']]) +
        grp('Parking practice', [['Shift + P', 'parallel parking (again = skip)'], ['Shift + B', 'reverse into a bay (again = skip)'], ['Shift + T', 'top-down view on / off']]) +
        grp('Sound and voice', [['M', 'sound on / off (Shift + M = volume)'], ['K', 'spoken directions on / off'], ['U', 'examiner comments on / off']]) +
        grp('Settings and extras', [['O', 'settings: traffic, pedestrians, weather, examiner voice'], ['G', 'graphics quality'], ['T / L / P', 'traffic / pedestrians / exam scenarios on / off'], ['F9', 'drive recorder on / off (F8 = save now)'], ...(next ? [['F4', 'real road photo on / off'], ['F2', 'traffic-rules panel']] : []), ['X', 'draw your own route on the map'], ['Tab', 'coach panel'], ['H', 'this list']]);
      document.body.appendChild(hc); for (const t of ['pointerdown', 'mousedown', 'wheel']) hc.addEventListener(t, e => e.stopPropagation());
      hc.querySelector('#helpClose').addEventListener('click', e => { e.stopPropagation(); helpOn = false; try { localStorage.setItem('3d:ui:help', 'false'); } catch {} apply(); });
      apply();
      // capture-phase so core's own H handler (which flips inline display) doesn't fight us
      addEventListener('keydown', e => {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); info = !info; try { localStorage.setItem('3d:ui:info', JSON.stringify(info)); } catch {} apply(); }
        else if (e.key.toLowerCase() === 'h') { e.stopImmediatePropagation(); helpOn = !helpOn; try { localStorage.setItem('3d:ui:help', JSON.stringify(helpOn)); } catch {} apply(); }
      }, true);
      // modules may re-render the help box: keep our state
      new MutationObserver(apply).observe(document.getElementById('help') || document.body, { attributes: true, attributeFilter: ['style'] });
    },
  };
})();
