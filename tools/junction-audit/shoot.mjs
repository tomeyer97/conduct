import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { route, pointAt, headingAt, bearing, dist, svUrl } from '../geo.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT || 'playwright');
const S=(process.env.AUDIT_DIR||'/tmp/conduct-audit')+'/';
const U=JSON.parse(readFileSync(S+'uniq.json'));
const only=process.argv[2]?process.argv[2].split(',').map(Number):null; const force=!!process.argv[3];
const along=(pts,m)=>{let acc=0;for(let i=1;i<pts.length;i++){const l=dist(pts[i-1],pts[i]);if(acc+l>=m){const t=(m-acc)/l;return [pts[i-1][0]+(pts[i][0]-pts[i-1][0])*t,pts[i-1][1]+(pts[i][1]-pts[i-1][1])*t];}acc+=l;}return pts.at(-1);};
const jobs=[];
for(const u of U){ if(only&&!only.includes(u.n))continue;
  if(u.k==='S'&&/ramp|merge|fork/.test(u.step.type)) continue;
  const us=u.uses[0], r=route(us.id), d=us.d, T=[];
  const ap=(back,lab)=>{const dd=Math.max(d-back,1);T.push({lab,p:pointAt(r,dd),h:headingAt(r,dd)});};
  ap(45,'A approach 45 m before'); ap(16,'B approach 16 m before');
  const pub=u.arms.filter(a=>a.side!=='behind'&&(!a.yields||/STOP|give/.test(a.yields))).slice(0,2);
  pub.forEach((a,i)=>{ const q=along(a.pts,24), jn=a.pts[0];
    T.push({lab:`C${i+1} FROM side road ${a.side} "${a.name||a.hw}" 24 m out, looking at junction`,p:q,h:bearing(q,jn)});
    const pj=pointAt(r,Math.max(d-9,1)); T.push({lab:`D${i+1} from main road looking INTO ${a.side} "${a.name||a.hw}"`,p:pj,h:bearing(pj,along(a.pts,14))}); });
  if(!pub.length){ ap(90,'Z approach 90 m before'); const dd=d+12; T.push({lab:'Y 12 m after, looking back',p:pointAt(r,dd),h:headingAt(r,dd)+180}); }
  jobs.push({u,T});
}
const b=await chromium.launch(); const meta={};
async function run(job){ const {u,T}=job; const out=S+'sheets/j'+String(u.n).padStart(3,'0')+'.jpg'; 
  meta[u.n]=T.map((t,i)=>({lab:t.lab,lat:+t.p[1].toFixed(6),lon:+t.p[0].toFixed(6),h:Math.round((t.h+360)%360)}));
  if(existsSync(out)&&!force) return;
  const pg=await b.newPage({viewport:{width:1920,height:Math.ceil(T.length/3)*420+30}});
  const html=`<!doctype html><style>body{margin:0;background:#000;color:#fff;font:700 15px sans-serif}h1{font-size:15px;margin:0;height:30px;line-height:30px;padding-left:8px;color:#0f0}main{display:grid;grid-template-columns:repeat(3,640px);grid-auto-rows:420px}
div{position:relative}iframe{width:640px;height:420px;border:0}b{position:absolute;left:4px;bottom:22px;background:#000d;color:#ff0;padding:2px 6px;font-size:13px}</style>
<h1>#${u.n} ${u.name||''} — routes ${u.uses.map(x=>x.r+'@'+x.d).join(' ')} — heading ${u.hIn}° ${u.step?'— step: '+u.step.type+' '+u.step.mod:''}</h1><main>${T.map(t=>`<div><iframe src="${svUrl(t.p,t.h,-6)}"></iframe><b>${t.lab.replace(/"/g,'&quot;')}</b></div>`).join('')}</main>`;
  await pg.setContent(html); await pg.waitForTimeout(6000); await pg.screenshot({path:out,type:'jpeg',quality:72});
  for(let i=0;i<T.length;i++){ await pg.screenshot({path:`${new URL('../../junctions/',import.meta.url).pathname}j${String(u.n).padStart(3,'0')}-${i}.jpg`,type:'jpeg',quality:52,clip:{x:(i%3)*640+60,y:30+Math.floor(i/3)*420+50,width:520,height:340}}); }
  await pg.close(); }
let k=0; await Promise.all([0,1,2].map(async()=>{ while(k<jobs.length){ const j=jobs[k++]; try{await run(j);}catch(e){console.log('ERR',j.u.n,e.message);} } }));
await b.close();
const mf=S+'meta.json'; const M=existsSync(mf)?JSON.parse(readFileSync(mf)):{}; Object.assign(M,meta); writeFileSync(mf,JSON.stringify(M));
console.log('done',jobs.length);
