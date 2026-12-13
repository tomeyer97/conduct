// third view: from the learner's road PAST the junction, looking back at each side-road mouth (teeth are best seen from there)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { route, pointAt, headingAt, bearing, dist } from '../geo.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const S=(process.env.AUDIT_DIR||'/tmp/conduct-audit')+'/';
const U=JSON.parse(readFileSync(S+'uniq.json')); const only=process.argv[2].split(',').map(Number);
const along=(pts,m)=>{let acc=0;for(let i=1;i<pts.length;i++){const l=dist(pts[i-1],pts[i]);if(acc+l>=m){const t=(m-acc)/l;return [pts[i-1][0]+(pts[i][0]-pts[i-1][0])*t,pts[i-1][1]+(pts[i][1]-pts[i-1][1])*t];}acc+=l;}return pts.at(-1);};
const url=t=>`https://www.google.com/maps/embed?origin=mfe&pb=!6m7!1m6!2m2!1d${t.p[1].toFixed(6)}!2d${t.p[0].toFixed(6)}!3f${(((t.h%360)+360)%360).toFixed(1)}!4f-8!5f${t.z||0.78}`;
const b=await chromium.launch(); const meta={}; const jobs=[];
for(const u of U){ if(!only.includes(u.n))continue; const us=u.uses[0], r=route(us.id), d=us.d, T=[];
  for(const a of u.arms.filter(a=>a.side!=='behind'&&!/track|drive/.test(a.yields||'')).slice(0,3)){ const m5=along(a.pts,5);
    for(const [off,z] of [[20,1.6],[9,1.2],[-20,1.6]]){ const p=pointAt(r,Math.max(d+off,1)); T.push({lab:`X main road ${Math.abs(off)} m ${off>0?'AFTER':'BEFORE'} junction, looking at mouth of ${a.side} "${a.name||a.hw}" (zoom)`,p,h:bearing(p,m5),z}); } }
  if(T.length) jobs.push({u,T}); }
async function run({u,T}){ const out=S+'sheets/x'+String(u.n).padStart(3,'0')+'.jpg';
  meta['x'+u.n]=T.map(t=>({lab:t.lab,lat:+t.p[1].toFixed(6),lon:+t.p[0].toFixed(6),h:Math.round((t.h+360)%360)}));
  const pg=await b.newPage({viewport:{width:1920,height:Math.ceil(T.length/3)*420+30}});
  await pg.setContent(`<!doctype html><style>body{margin:0;background:#000;color:#fff;font:700 15px sans-serif}h1{font-size:15px;margin:0;height:30px;line-height:30px;padding-left:8px;color:#0f0}main{display:grid;grid-template-columns:repeat(3,640px);grid-auto-rows:420px}div{position:relative}iframe{width:640px;height:420px;border:0}b{position:absolute;left:4px;bottom:22px;background:#000d;color:#ff0;padding:2px 6px;font-size:13px}</style><h1>MOUTH VIEWS #${u.n} ${u.name||''} — learner heading ${u.hIn}°</h1><main>${T.map(t=>`<div><iframe src="${url(t)}"></iframe><b>${t.lab.replace(/"/g,'&quot;')}</b></div>`).join('')}</main>`);
  await pg.waitForTimeout(6500); await pg.screenshot({path:out,type:'jpeg',quality:76});
  for(let i=0;i<T.length;i++) await pg.screenshot({path:`${new URL('../../junctions/',import.meta.url).pathname}j${String(u.n).padStart(3,'0')}-x${i}.jpg`,type:'jpeg',quality:52,clip:{x:(i%3)*640+60,y:30+Math.floor(i/3)*420+50,width:520,height:340}});
  await pg.close(); }
let k=0; await Promise.all([0,1,2].map(async()=>{while(k<jobs.length){const j=jobs[k++];try{await run(j);}catch(e){console.log('ERR',j.u.n,e.message);}}}));
await b.close(); const mf=S+'meta-x.json'; const M=existsSync(mf)?JSON.parse(readFileSync(mf)):{}; Object.assign(M,meta); writeFileSync(mf,JSON.stringify(M)); console.log('done',jobs.length);
