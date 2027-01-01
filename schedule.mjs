import {dispatchDeficit} from './dispatch-deficit.mjs?v=3.5.0';
import {isAuto,transition} from './transitions.mjs?v=3.5.0';
import {createHash} from 'node:crypto';

const ids=['project','goal','version','id','attempt','bashId'];
const ref=x=>Object.fromEntries(ids.filter(k=>typeof x?.[k]==='string'&&x[k].length<=256&&/^[\p{L}\p{N} ._/@#:-]+$/u.test(x[k])).map(k=>[k,x[k]]));
const key=x=>JSON.stringify([x.project,x.goal,x.id]);
const list=x=>Array.isArray(x)?x:[];
const time=x=>typeof x==='number'?x:Date.parse(x);

export function schedule(state,{now=Date.now(),run,grant,previous}={}){
 const items=list(state?.items),next=list(state?.next),jobs=list(state?.jobs),plans=list(state?.plans);
 const lookup=new Map(items.map(x=>[key(x),x])),checks=new Map(),available=new Map(),diagnostics=new Set(),deadlines=[];
 const mirror=x=>isAuto(lookup.get(key(x)));
 const trusted=i=>!!i?.instance&&!i.attemptInvalidated&&list(i.attempts).some(a=>a.trustedBinding===true&&a.attempt===i.attempt&&a.version===i.version&&a.instance===i.instance);
 const matches=(i,x)=>i&&x.project===i.project&&x.goal===i.goal&&x.id===i.id&&x.version===i.version&&x.attempt===i.attempt;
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
  if(isAuto(i)){
   if(trusted(i)&&i.observed?.attempt===i.attempt&&i.observed?.instance===i.instance&&i.observed.reason==='failed')check(i,'task_failed');
   else if(trusted(i)&&i.status==='UNKNOWN'&&i.needsCheck&&i.reason==='task_output_error')check(i,'task_output_error');
   continue;
  }
  if(i.observed&&i.status!=='DONE')check(i,'verify_receipt');
  if(i.businessId&&i.step&&i.status==='DONE'&&(!i.evidence||typeof i.evidence!=='string'||!i.evidence.trim()||i.needsCheck||i.attemptInvalidated))check(i,'completion_evidence_missing');
  if(['CLAIMED','DISPATCHED'].includes(i.status)&&!i.instance)check(i,i.status==='CLAIMED'?'await_start':'await_receipt');
 }
 for(const j of jobs)if((!mirror(j)||(()=>{const i=lookup.get(key(j));return j.bashId&&matches(i,j)&&trusted(i)})())&&['notice','check','failed','unknown'].includes(j.status)){
  check(j,'job_'+j.status);if(j.status!=='check')diagnostics.add('job_'+j.status);
 }
 for(const x of list(state?.transitions)){
  if(x.kind==='required'||x.kind==='failed_review'){check(x,x.kind==='required'?'route_required':'failure_review');diagnostics.add('unresolved_step')}
  if(x.kind==='blocked'||x.kind==='due'){
   const due=time(x.checkAt);if(Number.isFinite(due)&&due>now)deadlines.push(due);else check(x,'route_due');
  }
 }
 for(const i of items){
  if(isAuto(i)||i.attemptInvalidated||['CANCELLED','BLOCKED','PAUSED'].includes(i.status)||i.observed||checks.has(key(i)))continue;
  const plan=plans.find(p=>!p.closed&&p.project===i.project&&p.goal===i.goal&&p.version===i.version&&p.ids?.includes(i.id));
  const started=list(i.attempts).some(a=>a.attempt===i.attempt&&a.version===i.version&&Number.isFinite(time(a.startedAt)));
  if(!plan||!started||transition(i,items.filter(x=>x.project===i.project&&x.goal===i.goal),plan).kind!=='required')continue;
  if(trusted(i)&&(jobs.some(j=>matches(i,j)&&j.status==='running')||i.role!=='main'&&i.status==='RUNNING'&&!i.needsCheck))continue;
  check(i,'continuation_gap');
 }
 let ready=[...available.values()];
 const stable=x=>typeof x==='string'?x.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)/g,''):x;
 const normalize=rows=>[...new Set(rows.map(i=>[...ids.map(k=>i[k]??''),i.kind,i.status,stable(i.reason),i.observed?.reason,i.attempts?.at(-1)?.phases?.map(p=>p.state)]).map(JSON.stringify))].sort();
 const bindings=items.flatMap(i=>!isAuto(i)&&i.role!=='main'&&!i.attemptInvalidated&&i.instance&&i.attempt?i.attempts?.filter(a=>a.trustedBinding===true&&a.attempt===i.attempt&&a.instance===i.instance&&a.version===i.version).map(a=>({project:i.project,goal:i.goal,version:i.version,id:i.id,businessId:i.businessId,step:i.step,revision:i.revision,taskId:i.instance,attempt:a.attempt,flowAttempt:a.attempt}))??[]:[]);
 const scopedPlan=plans.find(p=>!p.closed&&(!state?.project||p.project===state.project)&&(!state?.goal||p.goal===state.goal));
 const currentScope=scopedPlan?{project:scopedPlan.project,goal:scopedPlan.goal,version:scopedPlan.version}:state?.currentScope;
 let deficit=dispatchDeficit(state?.businessSnapshot,bindings,currentScope);
 if(deficit.status==='known'&&deficit.unfulfilled.some(row=>{
  const item=lookup.get(key(row));
  if(!item||!('businessId' in item||'step' in item||'revision' in item))return !!row.businessId;
  return !row.businessId||['businessId','step','revision','version'].some(k=>row[k]!==item[k])||item.status!=='READY'||item.needsCheck||item.attemptInvalidated||checks.has(key(item))||!available.has(key(item));
 }))deficit=dispatchDeficit(null,[],currentScope);
 const source=state?.businessSnapshot;
 const mapped=i=>i&&('businessId' in i||'step' in i||'revision' in i);
 const eligible=new Set(deficit.unfulfilled.map(i=>JSON.stringify([i.project,i.goal,i.version,i.id,i.businessId,i.step,i.revision])));
 ready=ready.filter(row=>{
  const item=lookup.get(key(row));
  if(mapped(item))return deficit.status==='known'&&eligible.has(JSON.stringify([item.project,item.goal,item.version,item.id,item.businessId,item.step,item.revision]));
  if(deficit.status==='known'&&source?.qualified&&source.tasks?.some(card=>key(card)===key(row)))return deficit.deficitIds.includes(row.id);
  return true;
 });
 if(deficit.status==='known'&&source?.qualified){
  for(const id of source.reviewIds??[]){
   if(!deficit.unknownIds.includes(id))continue;
   const row=ref({...currentScope,id});
   if(row.id&&!checks.has(key(row)))checks.set(key(row),{...row,reason:'business_review'});
  }
 }
 const reviewQueue=[...checks.values()];
 let progress=createHash('sha256').update(JSON.stringify([items.filter(i=>checks.has(key(i))),jobs.filter(j=>!mirror(j)),ready,reviewQueue,list(state?.transitions),list(state?.requirements),deficit.unfulfilled].map(normalize))).digest('hex');
 if(previous?.progress===progress&&now-time(previous.at)>=1800000){diagnostics.add('stalled');if(previous.promised)diagnostics.add('promise_unfulfilled')}
 let action='wait',reason='idle';
 const status=typeof run==='string'?run:run?.status??run?.state,act=run?.activity;
 const closed=state?.continuity?.action==='closed'||plans.length>0&&plans.every(p=>p.closed)&&!items.some(i=>!['DONE','CANCELLED'].includes(i.status));
 if(!state?.ok){action='stop';reason='invalid_state'}
 else if(closed){action='stop';reason='closed'}
 else if(grant===false||grant?.active===false||grant?.reason||['expired','revoked'].includes(grant?.status)){action='stop';reason='grant_inactive'}
 else if(['stopped','stop','shutdown','error'].includes(status)){action='stop';reason='host_stopped'}
 else if(act?.generating||act?.goalRunning||act?.sending||act?.queuedSteers||act?.pendingResumes||['generating','recovering','resuming'].includes(status)||status==='running'&&!act)reason='host_busy';

 else if(deficit.status==='known'&&deficit.unfulfilled.length){action='send';reason='dispatch_deficit'}
 else if(ready.length||reviewQueue.length){action='send';reason=ready.length?'ready':'review'}
 else if(jobs.some(j=>!mirror(j)&&j.status==='running'))reason='background_running';
 else if(state.transitions?.some(x=>x.kind==='blocked'))reason='waiting_on_owner';
 else if(plans.some(p=>!p.closed&&!p.automatic)&&items.length&&items.every(i=>i.status==='DONE')){action='send';reason='close_review'}
 else if(items.some(i=>!isAuto(i)&&i.status==='RUNNING'&&i.role==='main')&&!run?.busy){action='send';reason='verify_main'}
 const dispatchPlan=deficit;
 const dispatchFault=deficit.status==='unknown'||deficit.unfulfilled.length?{owner:grant?.owner??null,snapshotRevision:deficit.revision,ids:deficit.unfulfilled.map(x=>x.id),firstFoundAt:deficit.readAt??new Date(now).toISOString(),reason:deficit.status==='unknown'?'snapshot_unknown_or_scope_mismatch':'business_task_unfulfilled',nextCheckAt:new Date(now+60000).toISOString()}:null;
 return {action,progress,reason,ready,reviewQueue,dispatchGap:dispatchPlan,dispatchPlan,dispatchFault,diagnostics:[...diagnostics].sort(),nextCheckAt:deadlines.length?new Date(Math.min(...deadlines)).toISOString():null,reviewer:'main'};
}
