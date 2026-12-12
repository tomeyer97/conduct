// Street View contact sheet: up to 4 views of a route in one PNG (2x2), each captioned with its distance.
// Usage: node tools/shoot.mjs <routeId|1-7> <d1,d2,d3,d4> <out.png> [lookOffsetDeg=0]
//   d = metres along the route; the view faces the direction of travel (+ lookOffset, e.g. -90 = look left).
//   Append @offset to one distance to change only that view, e.g. 120,120@-90,120@90,300
import { route, pointAt, headingAt, svUrl } from './geo.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const [id, ds, out, look = '0'] = process.argv.slice(2);
if (!ds || !out) { console.error('usage: node tools/shoot.mjs <route> <d1,d2,...> <out.png> [look]'); process.exit(1); }
const r = route(id);
const views = ds.split(',').slice(0, 4).map(x => { const [d, o] = x.split('@'); const dd = Math.min(+d, r._len);
  const p = pointAt(r, dd), h = headingAt(r, dd) + (o != null ? +o : +look); return { d: dd, p, h, url: svUrl(p, h) }; });
const html = `<!doctype html><style>body{margin:0;background:#000;display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:450px;gap:4px}
div{position:relative}iframe{width:100%;height:100%;border:0}b{position:absolute;left:6px;bottom:6px;background:#000c;color:#ff0;font:700 16px sans-serif;padding:2px 8px}</style>
${views.map(v => `<div><iframe src="${v.url}"></iframe><b>${Math.round(v.d)} m · heading ${Math.round(v.h)}°</b></div>`).join('')}`;
const b = await chromium.launch(); const pg = await b.newPage({ viewport: { width: 1600, height: views.length > 2 ? 904 : 450 } });
await pg.setContent(html); await pg.waitForTimeout(4500); await pg.screenshot({ path: out }); await b.close();
console.log('wrote', out, views.map(v => `${Math.round(v.d)}m@${Math.round(v.h)}° ${v.p[1].toFixed(5)},${v.p[0].toFixed(5)}`).join(' | '));
