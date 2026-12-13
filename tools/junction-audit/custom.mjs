// node custom.mjs out.jpg "lat,lon,heading,label[,zoom]" ...   (free-form shots, 3 per row)
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const [out,...vs]=process.argv.slice(2);
const T=vs.map(v=>{const [lat,lon,h,lab,z]=v.split(',');return {lat:+lat,lon:+lon,h:+h,lab,z:z||'0.78'};});
const url=t=>`https://www.google.com/maps/embed?origin=mfe&pb=!6m7!1m6!2m2!1d${t.lat}!2d${t.lon}!3f${((t.h%360)+360)%360}!4f-5!5f${t.z}`;
const b=await chromium.launch(); const pg=await b.newPage({viewport:{width:1920,height:Math.ceil(T.length/3)*420}});
await pg.setContent(`<!doctype html><style>body{margin:0;background:#000;display:grid;grid-template-columns:repeat(3,640px);grid-auto-rows:420px}div{position:relative}iframe{width:640px;height:420px;border:0}b{position:absolute;left:4px;bottom:22px;background:#000d;color:#ff0;padding:2px 6px;font:700 13px sans-serif}</style>${T.map(t=>`<div><iframe src="${url(t)}"></iframe><b>${t.lab}</b></div>`).join('')}`);
await pg.waitForTimeout(6500); await pg.screenshot({path:out,type:'jpeg',quality:75});
if(process.env.TILES){ for(let i=0;i<T.length;i++) await pg.screenshot({path:process.env.TILES+'-'+i+'.jpg',type:'jpeg',quality:52,clip:{x:(i%3)*640+60,y:Math.floor(i/3)*420+50,width:520,height:340}}); }
await b.close(); console.log('wrote',out);
