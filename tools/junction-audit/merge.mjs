// uniq.json + meta.json + read-*.json (+ fixes.json: my own corrections keyed by n) -> data/junction-audit.json
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
const S=(process.env.AUDIT_DIR||'/tmp/conduct-audit')+'/';
const U=JSON.parse(readFileSync(S+'uniq.json')), M=JSON.parse(readFileSync(S+'meta.json'));
const RD=new Map(), PASS=new Map(); for(const [re,p] of [[/^read-\d+\.json$/,1],[/^read2-\d+\.json$/,2],[/^read3-\d+\.json$/,3]]) for(const f of readdirSync(S).filter(f=>re.test(f))) for(const x of JSON.parse(readFileSync(S+f))) { if(p>1&&RD.has(x.n)) x.firstVerdict=RD.get(x.n).firstVerdict||RD.get(x.n).verdict; RD.set(x.n,x); PASS.set(x.n,p); }
const MR=existsSync(S+'meta-r.json')?JSON.parse(readFileSync(S+'meta-r.json')):{}, MX=existsSync(S+'meta-x.json')?JSON.parse(readFileSync(S+'meta-x.json')):{};
const XT=JSON.parse(readFileSync(S+'extra-tiles.json'));
const FX=existsSync(S+'fixes.json')?JSON.parse(readFileSync(S+'fixes.json')):{};
const out=[]; let miss=0; const P3=n=>String(n).padStart(3,'0');
for(const u of U){ const rd={...(RD.get(u.n)||{}),...(FX[u.n]||{})}; const ramp=u.k==='S'&&/ramp|merge|fork/.test(u.step.type);
  if(!rd.verdict){ if(ramp){rd.verdict='NONE';rd.confidence=0.7;rd.evidence='Motorway ramp / merge / lane fork: no junction priority question (not photographed).';} else {rd.verdict='UNKNOWN';rd.confidence=0;miss++;} }
  const arms=u.arms.filter(a=>a.side!=='behind').map(a=>{ const r=(rd.arms||[]).find(x=>(x.name||'')===(a.name||'')&&x.side===a.side)||(rd.arms||[]).find(x=>x.side===a.side&&(x.name||'')===(a.name||a.hw))||(rd.arms||[]).filter(x=>x.side===a.side)[0]; 
    return {side:a.side,rel:a.rel,name:a.name,hw:a.hw,osmYields:a.yields||null,marking:r?r.marking:(a.yields?'not_public':'not_checked'),evidence:r?r.evidence:''}; });
  if(!rd.hint&&rd.verdict==='MAIN'&&/pr|likely/.test(u.uses.map(x=>x.old).join())&&(rd.confidence??0)>=0.8){ const g=arms.find(a=>/give_way|teeth|stop/.test(a.marking||'')&&!a.osmYields); if(g) rd.hint=`You have priority here: ${g.name||'the side road'} on the ${g.side} has ${/stop/.test(g.marking)?'a STOP':/teeth/.test(g.marking)?'give-way teeth':'a give-way sign'}. Keep going, glance ${g.side}.`; }
  out.push({n:u.n,lon:u.lon,lat:u.lat,hIn:u.hIn,node:u.node||null,name:u.name,turn:u.turn,step:u.step||null,inName:u.inName||'',outName:u.outName||'',uses:u.uses.map(x=>({r:x.r,id:x.id,d:x.d,old:x.old,step:x.step||null})),
    old:[...new Set(u.uses.map(x=>x.old))].join('/'),verdict:rd.verdict,conf:rd.confidence??0,own:rd.own||'',signs:rd.signs_seen||[],evidence:rd.evidence||'',look:rd.look_for||'',coverage:rd.coverage||'',reshoot:rd.reshoot||'',note:rd.note||'',title:rd.title||'',plain:rd.plain||'',
    hint:rd.hint||'',changedText:rd.changedText||'',passes:PASS.get(u.n)||0,firstVerdict:rd.firstVerdict||'',
    arms:FX[u.n]?.arms?FX[u.n].arms.map(a=>({...a,rel:(u.arms.find(x=>x.side===a.side&&(x.name||'')===a.name)||u.arms.find(x=>x.side===a.side)||{}).rel??0,hw:(u.arms.find(x=>x.side===a.side)||{}).hw||''})):arms,
    tiles:[...(XT[u.n]||[]).map(t=>({f:t[0],lab:t[1],lat:t[2],lon:t[3],h:t[4]})),...(M[u.n]||[]).map((t,i)=>({f:`j${P3(u.n)}-${i}.jpg`,...t})),...(MX['x'+u.n]||[]).map((t,i)=>({f:`j${P3(u.n)}-x${i}.jpg`,...t})),...(!MX['x'+u.n]?(MR['r'+u.n]||[]):[]).map((t,i)=>({f:`j${P3(u.n)}-r${i}.jpg`,...t}))]}); }
writeFileSync(new URL('../../data/junction-audit.json',import.meta.url),JSON.stringify({generated:new Date().toISOString().slice(0,10),method:'Every junction on routes 1-7 (OSM ways) photographed on Google Street View (approach + each side road, both directions of view) and read for signs / markings; see junctions.html',junctions:out},null,1));
const c={};for(const j of out)c[j.verdict]=(c[j.verdict]||0)+1;console.log(out.length,c,'unread',miss);
