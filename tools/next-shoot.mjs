// Screenshots of the Three.js prototype: node tools/next-shoot.mjs <outdir> "<query>=<name>" ...
//   PW=/path/to/node_modules/playwright/index.mjs   GPU=1 to try the real GPU instead of SwiftShader
const { chromium } = await import(process.env.PW || 'playwright');
const [outdir, ...shots] = process.argv.slice(2), base = process.env.BASE || 'http://127.0.0.1:8765/3d/next/';
const args = process.env.GPU ? ['--use-angle=gl-egl', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-webgl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const b = await chromium.launch({ args });
for (const sh of shots) { const i = sh.lastIndexOf('='), q = sh.slice(0, i), name = sh.slice(i + 1);
  const pg = await b.newPage({ viewport: { width: +(process.env.W || 1280), height: +(process.env.H || 720) } }); const errs = [];
  pg.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.text().slice(0, 400)); }); pg.on('pageerror', e => errs.push('PAGEERROR ' + e.message.slice(0, 600)));
  const t0 = Date.now(); await pg.goto(base + '?shot&v=0&' + q, { waitUntil: 'domcontentloaded' });
  try { await pg.waitForFunction(() => window.READY, null, { timeout: 240000 }); await pg.waitForTimeout(+(process.env.WAIT || 800)); } catch (e) { errs.push('TIMEOUT ' + e.message.slice(0, 200)); }
  const info = await pg.evaluate(() => window.SIMN ? { stats: SIMN.B.stats, gl: (() => { const g = SIMN.renderer.getContext(), e = g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'; })(), fps: document.getElementById('fps').textContent, stat: document.getElementById('stat').textContent } : null).catch(() => null);
  await pg.screenshot({ path: `${outdir}/${name}.png`, timeout: 400000 }); console.log(name, ((Date.now() - t0) / 1000).toFixed(1) + 's', JSON.stringify(info), [...new Set(errs)].slice(0, 8).join('\n  ')); await pg.close(); }
await b.close();
