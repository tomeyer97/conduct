// Performance overlay for the 3D drive: press ` (backquote) or I to show it.
// Measures on YOUR machine: frames per second, frame time split (Cesium render vs our JS), the cost of each
// module's per-frame work (attributed by source file), and how much 3D content is loaded.
// Loaded right after core.js so it can wrap SIM.onTick before the modules register their tick functions.
(() => {
  const SIM = window.SIM; if (!SIM) return;
  const stat = new Map();   // module file -> {ms, n}
  const origOnTick = SIM.onTick;
  SIM.onTick = fn => {
    const m = /\/([\w-]+\.js)/.exec((new Error().stack || '').split('\n').slice(2).join('\n')); const name = m ? m[1] : '?';
    if (!stat.has(name)) stat.set(name, { ms: 0, n: 0 });
    const st = stat.get(name);
    return origOnTick(function (...a) { const t = performance.now(); try { return fn.apply(this, a); } finally { st.ms += performance.now() - t; st.n++; } });
  };
  let el = null, on = false, frames = 0, t0 = performance.now(), pre = 0, renderMs = 0, renderN = 0, longest = 0, lastRaf = performance.now();
  const hist = [];
  function ensure() {
    if (el) return; el = document.createElement('div'); el.id = 'perf';
    el.style.cssText = 'position:absolute;z-index:30;left:12px;top:220px;background:rgba(10,12,16,.92);color:#cfd6e0;font:12px/1.35 ui-monospace,monospace;padding:8px 10px;border-radius:10px;border:1px solid #2a2f3a;white-space:pre;pointer-events:none;min-width:260px';
    document.body.appendChild(el);
  }
  function rafLoop(now) { frames++; const dt = now - lastRaf; lastRaf = now; if (dt > longest) longest = dt; requestAnimationFrame(rafLoop); }
  requestAnimationFrame(rafLoop);
  function hookScene() {
    const sc = SIM.viewer && SIM.viewer.scene; if (!sc || sc.__perf) return !!sc; sc.__perf = true;
    sc.preRender.addEventListener(() => { pre = performance.now(); });
    sc.postRender.addEventListener(() => { if (pre) { renderMs += performance.now() - pre; renderN++; } });
    return true;
  }
  function report() {
    const now = performance.now(), sec = (now - t0) / 1000; if (sec < 1) return;
    const fps = frames / sec; hist.push(fps); if (hist.length > 30) hist.shift();
    const sc = SIM.viewer && SIM.viewer.scene;
    let tiles = '', prims = '';
    try {
      const g = sc.globe; const ts = g._surface && g._surface._tilesToRender ? g._surface._tilesToRender.length : '?';
      tiles = `globe tiles drawn ${ts} · cache ${g.tileCacheSize}`;
      const sets = []; for (let i = 0; i < sc.primitives.length; i++) { const p = sc.primitives.get(i); if (p && p.statistics) sets.push(`${(p.basePath || p._url || '').split('/').find(x => /ch\.swisstopo/.test(x))?.replace('ch.swisstopo.', '') || '3dtiles'} ${p.statistics.selected || 0} sel, ${((p.totalMemoryUsageInBytes || 0) / 1e6).toFixed(0)} MB`); }
      prims = `primitives ${sc.primitives.length} · entities ${SIM.viewer.entities.values.length}${sets.length ? '\n' + sets.map(s => '  ' + s).join('\n') : ''}`;
    } catch {}
    const mods = [...stat.entries()].map(([k, v]) => [k, v.n ? v.ms / sec : 0]).sort((a, b) => b[1] - a[1]);
    const jsTotal = mods.reduce((s, [, v]) => s + v, 0);
    const rAvg = renderN ? renderMs / renderN : 0;
    const res = sc ? `${sc.canvas.width}×${sc.canvas.height}px (dpr×${(SIM.viewer.resolutionScale || 1).toFixed(2)})` : '';
    const feats = sc ? `MSAA ${sc.msaaSamples || 1} · shadows ${SIM.viewer.shadows ? 'on' : 'off'} · fog ${sc.fog.enabled ? 'on' : 'off'} · quality ${SIM.quality ?? '?'} · SSE ${sc.globe.maximumScreenSpaceError}` : '';
    const mirrors = document.querySelectorAll('canvas').length - 1;
    if (on && el) el.textContent =
      `FPS ${fps.toFixed(1)}  (min of last 30 s ${Math.min(...hist).toFixed(1)}) · worst frame ${longest.toFixed(0)} ms\n` +
      `render (Cesium) ${rAvg.toFixed(1)} ms/frame · our JS ${(jsTotal / Math.max(1, fps)).toFixed(2)} ms/frame\n` +
      `${res}\n${feats}\nextra canvases (mirrors, minimap…) ${mirrors}\n${tiles}\n${prims}\n` +
      `per-module JS (ms per second):\n` + mods.slice(0, 10).map(([k, v]) => `  ${k.padEnd(14)} ${v.toFixed(1)}`).join('\n') +
      `\nGPU: ${gpuName()}`;
    window.__perf = { fps, worst: longest, renderMs: rAvg, jsPerFrame: jsTotal / Math.max(1, fps), mods: Object.fromEntries(mods), res, feats, mirrors, gpu: gpuName() };
    frames = 0; t0 = now; renderMs = 0; renderN = 0; longest = 0; for (const v of stat.values()) { v.ms = 0; v.n = 0; }
  }
  let gpu = null;
  function gpuName() {
    if (gpu) return gpu;
    try { const gl = SIM.viewer.scene.context._gl; const ext = gl.getExtension('WEBGL_debug_renderer_info'); gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); } catch { gpu = '?'; }
    return gpu;
  }
  setInterval(() => { hookScene(); report(); }, 1000);
  addEventListener('keydown', e => { if ((e.key === '`' || e.key.toLowerCase() === 'i') && !e.ctrlKey && !e.metaKey) { on = !on; ensure(); el.style.display = on ? '' : 'none'; if (on) report(); } });
  if (/[?&]perf\b/.test(location.search)) { on = true; ensure(); }
  window.PERF = { get last() { return window.__perf; }, show(v = true) { on = v; ensure(); el.style.display = on ? '' : 'none'; } };
})();
