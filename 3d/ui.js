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
  #help.ui-hidden { display: none !important; }
  #uiHint { position: absolute; right: 12px; bottom: 12px; z-index: 10; font: 600 11px system-ui; color: #9aa3b2; background: rgba(15,17,21,.6);
    padding: 3px 8px; border-radius: 6px; pointer-events: none; }
  #uiHint kbd { background: #1f232c; border: 1px solid #2a2f3a; border-radius: 4px; padding: 0 4px; font: 600 10px ui-monospace, monospace; color: #e8eaed; }
  `;
  document.head.appendChild(css);
  let info = false, helpOn = false;
  try { info = JSON.parse(localStorage.getItem('3d:ui:info') ?? 'false'); helpOn = JSON.parse(localStorage.getItem('3d:ui:help') ?? 'false'); } catch {}
  const apply = () => {
    document.body.classList.toggle('ui-info', info);
    const h = document.getElementById('help'); if (h) { h.classList.toggle('ui-hidden', !helpOn); h.style.display = ''; }
    const hint = document.getElementById('uiHint'); if (hint) hint.innerHTML = `<kbd>H</kbd> controls · <kbd>Tab</kbd> ${info ? 'hide' : 'exam details & coach'}`;
  };
  window.CALMUI = {
    init(SIM) {
      const hint = document.createElement('div'); hint.id = 'uiHint'; document.body.appendChild(hint); apply();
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
