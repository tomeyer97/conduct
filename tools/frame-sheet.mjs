// Street View contact sheet of up to 6 frames (3x2), each captioned with its frame id.
// Usage: node tools/frame-sheet.mjs <id1,id2,...|from-to[/step]> <out.png> [lookOffsetDeg]
//   e.g. 120-125   or   300-360/10 (every 10th)   or   120,121,121@-90,121@90   (@offset = look left/right)
import { readFileSync } from 'node:fs';
import { svUrl } from './geo.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const { frames } = JSON.parse(readFileSync(new URL('../data/frames.json', import.meta.url)));
const [spec, out, look = '0'] = process.argv.slice(2);
if (!spec || !out) { console.error('usage: node tools/frame-sheet.mjs <ids|from-to[/step]> <out.png> [look]'); process.exit(1); }
let ids = [];
const m = /^(\d+)-(\d+)(?:\/(\d+))?$/.exec(spec);
if (m) { for (let k = +m[1]; k <= +m[2]; k += +(m[3] || 1)) ids.push(String(k)); } else ids = spec.split(',');
ids = ids.slice(0, 6);
const views = ids.map(x => { const [id, o] = x.split('@'); const f = frames[+id]; const h = f.h + (o != null ? +o : +look);
  return { f, h, url: svUrl([f.lon, f.lat], h), cap: `#${f.id}${o ? ' look ' + o + '°' : ''} · ${f.route} ${f.d}m` }; });
const html = `<!doctype html><style>body{margin:0;background:#000;display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:340px;gap:3px}
div{position:relative}iframe{width:100%;height:100%;border:0}b{position:absolute;left:5px;bottom:5px;background:#000c;color:#ff0;font:700 15px sans-serif;padding:2px 7px}</style>
${views.map(v => `<div><iframe src="${v.url}"></iframe><b>${v.cap}</b></div>`).join('')}`;
const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1620, height: views.length > 3 ? 683 : 340 } });
await pg.setContent(html); await pg.waitForTimeout(4500); await pg.screenshot({ path: out }); await b.close();
console.log('wrote', out, views.map(v => v.cap).join(' | '));
