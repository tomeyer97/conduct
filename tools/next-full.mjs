const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
const [W, H] = (process.env.SIZE || '640x360').split('x').map(Number);
const pg = await b.newPage({ viewport: { width: W, height: H } }); const seen = new Map();
const note = t => { t = t.slice(0, 420); seen.set(t, (seen.get(t) || 0) + 1); };
pg.on('console', m => { const t = m.text(); if (m.type() === 'error' || /cesium-shim|failed|Error/.test(t)) note('[' + m.type() + '] ' + t); }); pg.on('pageerror', e => note('PAGEERROR ' + (e.stack || e.message)));
await pg.goto((process.env.BASE || 'http://127.0.0.1:8765') + '/3d/next.html?fast&q=' + (process.env.Q || 0) + '&' + (process.argv[2] || ''), { waitUntil: 'domcontentloaded' });
try { await pg.waitForFunction(() => window.FULLREADY, null, { timeout: 200000 }); } catch { note('NOT READY in time'); }
const steps = (process.argv[3] || '').split(';').filter(Boolean);
for (const st of steps) { const [cmd, arg] = st.split(':'); if (cmd === 'wait') await pg.waitForTimeout(+arg); else if (cmd === 'key') await pg.keyboard.press(arg); else if (cmd === 'down') await pg.keyboard.down(arg); else if (cmd === 'up') await pg.keyboard.up(arg); else if (cmd === 'shot') await pg.screenshot({ path: arg, timeout: 300000 }); else if (cmd === 'evalfile') console.log('eval>', JSON.stringify(await pg.evaluate((await import('node:fs')).readFileSync(arg, 'utf8')).catch(e => 'ERR ' + e.message), null, 1)); else if (cmd === 'eval') console.log('eval>', JSON.stringify(await pg.evaluate(arg).catch(e => 'ERR ' + e.message))); }
console.log(JSON.stringify(await pg.evaluate(() => window.SIM ? { d: SIM.d, v: SIM.v, loading: SIM.loading, route: SIM.route && SIM.route.id, boot: SIM.bootLog.map(x => x.name + ':' + x.ms).join(' '), actors: window.TRAFFIC && TRAFFIC.actors ? TRAFFIC.actors.length : null, models: SIMN.shim.root.children.length } : 'no SIM').catch(e => 'ERR ' + e.message)));
for (const [t, n] of seen) console.log(n + '× ' + t);
await b.close();
