import {isAuto} from './transitions.mjs?v=3.2.0&r=state1';
import {createHash} from 'node:crypto';

const ids=['project','goal','version','id','attempt','bashId'];
const ref=x=>Object.fromEntries(ids.filter(k=>typeof x?.[k]==='string'&&x[k].length<=256&&/^[\p{L}\p{N} ._/@#:-]+$/u.test(x[k])).map(k=>[k,x[k]]));
const key=x=>JSON.stringify([x.project,x.goal,x.id]);
const list=x=>Array.isArray(x)?x:[];
const time=x=>typeof x==='number'?x:Date.parse(x);

export function schedule(state,{now=Date.now(),run,grant,previous}={}){
 const items=list(state?.items),next=list(state?.next),jobs=list(state?.jobs),plans=list(state?.plans);
 const lookup=new Map(items.map(x=>[key(x),x])),checks=new Map(),available=new Map(),diagnostics=new Set(),deadlines=[];
 const mirror=x=>{const i=lookup.get(key(x));return isAuto(i)&&(!x.attempt||x.attempt===i.attempt)};
 function check(x,reason){
  const item=lookup.get(key(x))??x;
  if(['PAUSED','BLOCKED'].includes(item.status)||item.status==='CANCELLED'&&!item.needsCheck)return;
  const row=ref({...item,...x});if(!row.id)return;
  checks.set(key(x),{...row,reason});available.delete(key(x));
 }
 for(const n of next){
  const i=lookup.get(key(n))??n;
  if(isAuto(i))continue;
  if(n.kind==='ready'&&i.status!=='PAUSED'&&!checks.has(key(i)))available.set(key(i),ref(i));
  if(n.kind==='check'||n.kind==='verify')check(n,'verify');
  if(['orphan_lock','missing_receipt'].includes(n.diagnostic)){diagnostics.add(n.diagnostic);check(n,n.diagnostic)}
  if(n.kind==='waiting'){
   const due=time(n.checkAt??n.nextCheckAt??n.retryAt??n.until);
   if(Number.isFinite(due)){if(due<=now)check(n,'due');else deadlines.push(due)}
  }
 }
 for(const i of items){
  if(isAuto(i))continue;
  if(i.observed&&i.status!=='DONE')check(i,'verify_receipt');
  if(['CLAIMED','DISPATCHED'].includes(i.status)&&!i.instance)check(i,i.status==='CLAIMED'?'await_start':'await_receipt');
 }
 for(const j of jobs)if(!mirror(j)&&['notice','check','failed','unknown'].includes(j.status)){
  check(j,'job_'+j.status);if(j.status!=='check')diagnostics.add('job_'+j.status);
 }
 for(const x of list(state?.transitions)){
  if(x.kind==='required'||x.kind==='failed_review'){check(x,x.kind==='required'?'route_required':'failure_review');diagnostics.add('unresolved_step')}
  if(x.kind==='blocked'||x.kind==='due'){
   const due=time(x.checkAt);if(Number.isFinite(due)&&due>now)deadlines.push(due);else check(x,'route_due');
  }
 }
 const ready=[...available.values()],reviewQueue=[...checks.values()];
 const normalize=rows=>rows.map(i=>[...ids.map(k=>i[k]??''),i.kind,i.status,i.observed?.reason,i.attempts?.at(-1)?.phases?.map(p=>p.state)]).map(JSON.stringify).sort();
 const progress=createHash('sha256').update(JSON.stringify([items,next,jobs,ready,reviewQueue,list(state?.transitions),list(state?.requirements)].map(normalize))).digest('hex');
 if(previous?.progress===progress&&now-time(previous.at)>=1800000){diagnostics.add('stalled');if(previous.promised)diagnostics.add('promise_unfulfilled')}
 let action='wait',reason='idle';
 const status=typeof run==='string'?run:run?.status??run?.state,act=run?.activity;
 const closed=state?.continuity?.action==='closed'||plans.length>0&&plans.every(p=>p.closed)&&!items.some(i=>!['DONE','CANCELLED'].includes(i.status));
 if(!state?.ok){action='stop';reason='invalid_state'}
 else if(closed){action='stop';reason='closed'}
 else if(grant===false||grant?.active===false||grant?.reason||['expired','revoked'].includes(grant?.status)){action='stop';reason='grant_inactive'}
 else if(['stopped','stop','shutdown','error'].includes(status)){action='stop';reason='host_stopped'}
 else if(act?.generating||act?.goalRunning||act?.sending||act?.queuedSteers||act?.pendingResumes||['generating','recovering','resuming'].includes(status)||status==='running'&&!act)reason='host_busy';

 else if(ready.length||reviewQueue.length){action='send';reason=ready.length?'ready':'review'}
 else if(jobs.some(j=>!mirror(j)&&j.status==='running'))reason='background_running';
 else if(state.transitions?.some(x=>x.kind==='blocked'))reason='waiting_on_owner';
 else if(plans.some(p=>!p.closed&&!p.automatic)&&items.length&&items.every(i=>i.status==='DONE')){action='send';reason='close_review'}
 else if(items.some(i=>!isAuto(i)&&i.status==='RUNNING'&&i.role==='main')&&!run?.busy){action='send';reason='verify_main'}
 const snapshot=state?.businessSnapshot;
 const validRef=x=>x&&['project','goal','version','id'].every(k=>typeof x[k]==='string'&&x[k].length>0&&ref(x)[k]===x[k])&&['project','goal','version'].every(k=>x[k]===snapshot[k])&&!isAuto(x);
 const complete=snapshot?.complete===true&&['source','revision','project','goal','version'].every(k=>typeof snapshot[k]==='string'&&snapshot[k].length>0&&snapshot[k].length<=256)&&Array.isArray(snapshot.ready)&&Array.isArray(snapshot.bindings)&&snapshot.ready.every(validRef)&&snapshot.bindings.every(validRef)&&new Set(snapshot.ready.map(key)).size===snapshot.ready.length&&new Set(snapshot.bindings.map(key)).size===snapshot.bindings.length;
 let dispatchGap={status:'unknown',reason:'business_snapshot_unavailable'};
 if(complete){
  const bound=new Set(snapshot.bindings.map(key));
  dispatchGap={status:'known',source:snapshot.source,revision:snapshot.revision,ready:snapshot.ready.map(ref),bound:snapshot.bindings.map(ref),unbound:snapshot.ready.filter(i=>!bound.has(key(i))).map(ref)};
 }
 return {action,progress,reason,ready,reviewQueue,dispatchGap,diagnostics:[...diagnostics].sort(),nextCheckAt:deadlines.length?new Date(Math.min(...deadlines)).toISOString():null,reviewer:'main'};
}
