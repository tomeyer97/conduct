import { readFileSync, writeFileSync } from 'node:fs';
import { ROUTES, route, pointAt, headingAt, bearing, dist } from '../geo.mjs';
const S=(process.env.AUDIT_DIR||'/tmp/conduct-audit')+'/';
const E=JSON.parse(readFileSync(S+'enum.json')).routes;
const dA=(a,b)=>((a-b)%360+540)%360-180;
const U=[];
const find=(lon,lat,h)=>U.find(u=>Math.hypot((u.lon-lon)*76500,(u.lat-lat)*111200)<22&&Math.abs(dA(u.hIn,h))<40);
ROUTES.forEach((r0,ri)=>{const r=route(r0.id);
  for(const J of E[r.id]){ const pub=J.arms.filter(a=>!a.yields||/STOP|give/.test(a.yields));
    if(!pub.length) continue;
    let u=find(J.lon,J.lat,J.hIn); if(!u){u={k:'J',lon:J.lon,lat:J.lat,hIn:J.hIn,node:J.node,name:J.name,turn:J.turn,old:J.status,arms:J.arms,inName:J.inName,outName:J.outName,inHw:J.inHw,ev:J.evidence,uses:[]};U.push(u);}
    u.uses.push({r:ri+1,id:r.id,d:J.d,old:J.status,turn:J.turn}); }
  r.steps.forEach((s,si)=>{ if(s.type==='depart'||s.type==='arrive')return; if(/motorway|ramp|fork|merge/.test(s.type)&&0)return;
    const h=Math.round(headingAt(r,Math.max(s.d-3,0)));
    let u=find(s.loc[0],s.loc[1],h); if(!u){u={k:'S',lon:s.loc[0],lat:s.loc[1],hIn:h,name:s.name,turn:s.mod,old:'step',arms:[],uses:[],stype:s.type};U.push(u);}
    u.step=u.step||{type:s.type,mod:s.mod,name:s.name,stop:!!s.stop}; const us=u.uses.find(x=>x.r===ri+1&&Math.abs(x.d-s.d)<40); if(us){us.step=s.type+' '+s.mod+(s.stop?' STOP':'');} else u.uses.push({r:ri+1,id:r.id,d:s.d,old:'step',turn:s.mod,step:s.type+' '+s.mod+(s.stop?' STOP':'')}); });
});
U.sort((a,b)=>a.uses[0].r-b.uses[0].r||a.uses[0].d-b.uses[0].d);
U.forEach((u,i)=>u.n=i+1);
writeFileSync(S+'uniq.json',JSON.stringify(U));
for(const u of U) console.log(u.n,u.k,u.step?u.step.type+'/'+u.step.mod+(u.step.stop?'/STOP':''):'-',u.uses.map(x=>x.r+'@'+x.d+':'+x.old).join(' '),'|',u.name,'|',u.arms.map(a=>(a.yields?'(':'')+a.side[0]+':'+a.hw.slice(0,5)+' '+a.name+(a.yields?')':'')).join('; '));
console.log(U.length);
