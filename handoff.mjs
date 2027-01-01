import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createAutonomy} from './autonomy.mjs?v=3.5.0';
import {verifiedIntake} from './continuity.mjs?v=3.5.0';
import {schedule as defaultSchedule} from './schedule.mjs?v=3.5.0';

const wait={action:'wait'},stop={action:'stop'};
const marker='[Flow 自动接续]';
const clean=s=>typeof s==='string'?s.trim():'';
const currentText=s=>clean(s).split(/\[Message sent-at:[^\]]+\]/).at(-1).trim();
const watchKey='alma-flow:pending-origins';
const fingerprint=text=>createHash('sha256').update(text).digest('hex');
const msg=m=>m?.message?.parts?.filter(p=>p.type==='text').map(p=>p.text).join('\n').trim()||'';
const workspace=t=>t.artifactWorkspaceId||t.workspaceId;
const pathFor=id=>'threads/'+encodeURIComponent(id);
const scope=(a,b)=>a.project===b.project&&a.goal===b.goal&&a.version===b.version;
const obligation=x=>JSON.stringify(['project','goal','version','id','businessId','step','revision'].map(k=>x?.[k]??''));
// Only text or known read-only Flow lookups prove there was no Task or write.
function readOnlyDelivery(rows,delivery){
 const sent=delivery?.recovered?delivery.retry:delivery;
 if(!sent?.requestId||!Array.isArray(delivery.obligations)||!delivery.obligations.length)return false;
 const matches=rows.filter(m=>m.metadata?.requestId===sent.requestId);
 if(matches.length!==1)return false;
 const m=matches[0],i=rows.indexOf(m),answers=rows.slice(i+1);
 if(i<=0||rows[i-1].id!==sent.turn||m.message?.role!=='user'||m.metadata?.automated!==true||!msg(m).startsWith(marker)||!answers.length)return false;
 const readIds=new Set();
 for(const {message} of answers){
  if(!['assistant','tool'].includes(message?.role)||!Array.isArray(message.parts)||!message.parts.length)return false;
  for(const p of message.parts){
   if(p?.type==='text'&&message.role==='assistant')continue;
   if(p?.type==='tool-result'&&p.toolCallId&&readIds.delete(p.toolCallId))continue;
   if(message.role!=='assistant'||p?.type!=='tool-call'||!['plugin--alma-flow--work','alma-flow.work'].includes(p.toolName))return false;
   const args=p.args??p.input;
   if(!['board','status'].includes(args?.action)||p.input&&p.args&&p.input.action!==p.args.action)return false;
   if(p.toolCallId)readIds.add(p.toolCallId);
  }
 }
 return true;
}
const pause=/暂停|停止|取消|不要继续|别再|先停|撤销|\b(?:pause|stop|cancel|revoke)\b/i;
export function authorizedGoal(text){
 const s=clean(text);
 if(!/^(?:(?:请你|请|你|帮我|直接|开始|现在|麻烦你|给我|把|将)\s*){0,3}(?:接手|接管|开发|实现|构建|修改|修复|重构|完成|持续|自动|自主|推进|并行|检查|在.{0,30}项目|implement\b|build\b|continue\b|work autonomously\b)/i.test(s))return false;
 if(/转述|引用|复盘|原话|意思|总结|分析一下|不授权|不想|不应|不可以|不愿|(?:人|他说|她说|客户|用户|领导|同事).{0,4}(?:说|要求|提出|希望)|(?:would|could|should)\b/i.test(s))return false;
 if(!s||s.length>6000||pause.test(s)||/只读|仅讨论|只讨论|不要|不允许|禁止|不希望|不需要|不必|不准|不能|无需|假设|如果|如何|怎么|解释|翻译|举例|示例|[?？]|[「『“”」』`<>]|^\s*["']|system-reminder|自动接续|\b(?:no|not|never|don't|example|explain)\b/i.test(s))return false;
 return /(?:开发|编程|代码|软件|项目|仓库|功能|模块|插件|程序|implement|project|code)/i.test(s)&&
  /(?:(?:持续|自动|不停|一直|自主|无人值守|连续).{0,32}(?:推进|开发|执行|工作|完成|实现).{0,40}(?:直到|直至|到|至).{0,14}(?:交付|全部完成|完工)|(?:持续|自动|自主|连续)(?:开发|推进|执行).{0,16}(?:全部完成|完成交付)|(?:continue|work autonomously).{0,60}until.{0,30}(?:delivered|complete|done))/i.test(s.replace(/\s+/g,' '));
}
async function local(path,body){
 const port=Number(process.env.API_SERVER_PORT||23001);
 const res=await fetch(`http://127.0.0.1:${port}/api/${path}`,{redirect:'error',signal:AbortSignal.timeout(6000),...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
 if(!res.ok)throw Error('host unavailable');return res.json();
}
function history(t){
 const ids=t.metadata?.activePath;if(!Array.isArray(ids)||!ids.length||!Array.isArray(t.messages))return [];
 const byId=new Map(t.messages.map(m=>[m.id,m]));const result=ids.map(id=>byId.get(id));return result.every(Boolean)?result:[];
}
function allowedThread(t,id){return t?.id===id&&!t.parentThreadId&&!t.archived&&!t.isArchived&&!t.isIncognito&&!t.metadata?.isolated&&!t.metadata?.leadParentId&&!t.metadata?.goal?.condition&&!!workspace(t)&&!!t.model}
function direct(m){return m?.message.role==='user'&&m.metadata?.source==='app'&&!m.metadata?.automated&&!m.metadata?.fromThreadId}
function scopeMode(policy,t,m){
 if(!policy||!Number.isFinite(policy.enabledAt)||!(Date.parse(m?.createdAt)>=policy.enabledAt))return null;
 const trial=policy.trials?.length===1?policy.trials.find(x=>x.owner===t.id):null;
 if(trial)return trial.workspace===workspace(t)&&trial.from&&m.metadata?.source==='thread-send'&&m.metadata?.automated===true&&m.metadata?.fromThreadId===trial.from?'trial':null;
 return policy.daily===true&&direct(m)&&authorizedGoal(msg(m))?'daily':null;
}
function existingMatch(policy,t,rows,g){
 const root=g.pool?{...g,...g.pool}:g;
 const matches=policy.existing?.filter(x=>['owner','workspace','model','project','goal','version','origin'].every(k=>x[k]===(k==='owner'?t.id:root[k]))&&Number.isFinite(x.authorizedAt)&&x.authorizedAt===g.authorizedAt)??[];
 const x=matches.length===1&&matches[0],m=rows.find(r=>r.id===root.origin);
 if(!x||!m||!direct(m)||Date.parse(m.createdAt)>=x.authorizedAt||rows.filter(r=>direct(r)&&Date.parse(r.createdAt)<x.authorizedAt).at(-1)?.id!==m.id)return false;
 if(!g.pool)return true;
 if(x.scope!=='project')return false;
 if(root.origin===g.origin)return true;
 const next=rows.find(r=>r.id===g.origin);
 return !!next&&direct(next)&&Date.parse(next.createdAt)>x.authorizedAt&&authorizedGoal(msg(next));
}
function idle(r,id){const a=r?.activity;return r?.id===id&&r.busy===false&&r.state==='done'&&a?.generating===false&&a.goalRunning===false&&['sending','queuedSteers','pendingResumes','backgroundTasks','backgroundShells'].every(k=>a[k]===0)}
function backgroundOnly(r,id){const a=r?.activity;return r?.id===id&&typeof r.busy==='boolean'&&['done','running'].includes(r.state)&&a?.generating===false&&a.goalRunning===false&&['sending','queuedSteers','pendingResumes'].every(k=>a[k]===0)&&['backgroundTasks','backgroundShells'].every(k=>Number.isSafeInteger(a[k])&&a[k]>=0)&&(a.backgroundTasks>0||a.backgroundShells>0)}
function guidance(){return marker+' 查 board，按 board 处理；无未完成事项即可收尾。';}
export function createHandoff({store,control,storagePath,policy,api=local,now=()=>Date.now(),interval=4000,onReview,schedule=defaultSchedule}){
 let disposed=false,busy=false,timer;const reviewed=new Map();
 const config=policy??(async()=>{try{return JSON.parse(await readFile(join(storagePath,'relay-policy.json'),'utf8'))}catch{return null}});
 async function inspect(owner,g){
  if(disposed)return stop;
  const policy=await config();if(!policy)return stop;
  const run=await api(pathFor(owner)+'/run-status');
  if(run?.state==='stopped')return stop;
  if(run?.state==='error'||run?.activity?.goalRunning)return wait;
  const t=await api(pathFor(owner));if(!allowedThread(t,owner)||t.model!==g.model||workspace(t)!==g.workspace)return stop;
  const rows=history(t),idx=rows.findIndex(m=>m.id===g.origin),last=rows.at(-1);
  const existing=g.existing&&existingMatch(policy,t,rows,g);
  if(idx<0||!(existing||!g.existing&&scopeMode(policy,t,rows[idx])===(g.trial?'trial':'daily')))return stop;
  let s=await control.inspect(owner,{project:g.project,goal:g.goal});
  if(g.pool&&s?.plans?.some(p=>scope(p,g)&&p.closed))return wait;
  const plans=s?.plans?.filter(p=>p.project===g.project&&p.goal===g.goal&&!p.closed)??[],plan=plans[0];
  if(!s?.ok)return wait;
  if(plans.length!==1)return stop;
  if(s.items.length&&s.items.every(i=>i.status==='PAUSED'))return wait;
  // The main turn registers children, updates the plan, then verifies intake in separate transactions.
  // Do not consume or revoke a grant on a transient mismatch. Never send or accept evidence here.
  const aligned=state=>state.items.every(i=>scope(i,plan)||verifiedIntake(plan,i))&&
    (plan.version===g.version||!g.existing&&g.version==='auto1'&&state.items.some(i=>verifiedIntake(plan,i)));
  const editingIntake=state=>!g.existing&&g.version==='auto1'&&(t.isGenerating||run.activity?.generating)&&
    state.items.some(i=>scope(i,g)&&i.id==='intake'&&i.role==='project-manager'&&!i.attemptInvalidated&&
      i.status==='RUNNING'&&i.observed?.reason==='succeeded'&&i.observed.attempt===i.attempt&&i.observed.instance===i.instance&&
      i.attempts?.some(a=>a.attempt===i.attempt&&a.version===i.version&&a.instance===i.instance&&a.trustedBinding===true));
  if(!aligned(s))return editingIntake(s)?wait:stop;
  const entry=await store.get('entry:'+owner,null),active=await engine.status(owner);
  if(entry?.paused||entry?.project&&entry.project!==g.project||entry?.goal&&entry.goal!==g.goal||!active||active.reason||active.origin!==g.origin)return stop;
  const reviewKey=JSON.stringify([g.origin,g.project,g.goal,g.version,g.authorizedAt,last?.id,last?.updatedAt,run.activity?.backgroundShells,run.activity?.backgroundTasks,Math.floor(now()/60000),!!g.pending]);
  if(typeof onReview==='function'&&reviewed.get(owner)!==reviewKey){
   await onReview(owner,t,run,{...active},{recoveryOnly:!!g.pending});reviewed.set(owner,reviewKey);
   s=await control.inspect(owner,{project:g.project,goal:g.goal});
   if(!s?.ok)return wait;
   if(s.items.length&&s.items.every(i=>i.status==='PAUSED'))return wait;
   if(!s.plans.some(p=>!p.closed&&scope(p,plan))||!aligned(s))return editingIntake(s)?wait:stop;
  }
  const reviews=await store.get('review:'+owner,{}),previous=reviews[JSON.stringify([g.project,g.goal,g.version])]??reviews[JSON.stringify([g.project,g.goal])];
  const decision=await schedule(s,{now:now(),run,grant:{...g,owner},previous});
  if(decision?.action==='stop')return ['closed','grant_inactive'].includes(decision.reason)?stop:wait;
  if(decision?.action!=='send'||typeof decision.progress!=='string'||!decision.progress||typeof decision.reason!=='string'||!decision.reason)return wait;
  const background=typeof schedule==='function'&&backgroundOnly(run,owner);
  if(!idle(run,owner)&&!background||t.isGenerating)return wait;
  if(!last||last.message.role!=='assistant')return wait;
  const readOnly=readOnlyDelivery(rows,g.delivery),failedTurn=last.metadata?.turnEndReason==='error';
  if(last.metadata?.turnEndReason!=='stop'&&!(failedTurn&&readOnly))return wait;
  if(plan.requiresApproval===true||run?.activity?.awaitingApproval===true)return wait;
  const ended=Date.parse(last.updatedAt||last.createdAt);if(!Number.isFinite(ended)||now()-ended<8000)return wait;
  const candidates=s.items.filter(i=>!['DONE','CANCELLED','BLOCKED','PAUSED','UNKNOWN'].includes(i.status)&&!i.needsCheck);
  const actionable=s.transitions?.some(r=>r.kind==='required'||r.kind==='due'||r.kind==='blocked'&&Date.parse(r.checkAt)<=now())||s.next.some(n=>candidates.some(i=>i.id===n.id)&&['check','ready'].includes(n.kind))||
    candidates.some(i=>i.observed||i.status==='CLAIMED'||i.status==='DISPATCHED'||i.status==='RUNNING')||s.jobs?.some(j=>j.status!=='running')||decision.dispatchPlan?.unfulfilled?.length>0||decision.reviewQueue?.length>0||decision.reason==='continuation_gap';
  if(!actionable&&!s.items.every(i=>i.status==='DONE'))return candidates.length?wait:stop;
  const runs=await api('subagents');if(!Array.isArray(runs?.subagents)||!background&&runs.subagents.some(x=>x.parentThreadId===owner&&['created','resumed','running'].includes(x.state)))return wait;
  const progress=decision.progress;
  const obligations=[...new Set([...(decision.ready??[]),...(decision.dispatchPlan?.unfulfilled??[])].filter(x=>['project','goal','version','id'].every(k=>typeof x?.[k]==='string'&&x[k])).map(obligation))].sort();
  const unstarted=obligations.filter(k=>!s.items.some(i=>obligation(i)===k&&(i.instance||i.attempt||i.attempts?.length)));
  if(failedTurn&&!unstarted.length)return wait;
  // A consumed retry cannot suppress a newly ready independent item.
  if(failedTurn&&g.delivery.recovered&&!unstarted.some(k=>!g.delivery.obligations.includes(k)))return wait;
  if(readOnly&&['ready','dispatch_deficit'].includes(decision.reason)&&obligations.length&&!unstarted.length&&obligations.every(k=>g.delivery.obligations.includes(k))&&!decision.reviewQueue?.length)return wait;
  const recovery=g.progress===progress&&readOnly&&!g.delivery.recovered&&unstarted.some(k=>g.delivery.obligations.includes(k));
  if(g.progress===progress&&!recovery)return wait;
  return {action:'send',turn:last.id,progress,obligations,recovery};
 }
 // Unavailable reads before reserving a turn are safe to retry. A send is never retried.
 const engine=createAutonomy({store,now:()=>now(),inspect:async(...args)=>{try{return await inspect(...args)}catch{return wait}},recover:async(owner,g)=>{
  if(!g.pendingRequestId)return {status:'UNKNOWN'};
  try{
   const t=await api(pathFor(owner));if(!allowedThread(t,owner)||t.model!==g.model||workspace(t)!==g.workspace)return {status:'UNKNOWN'};
   const matches=history(t).filter(m=>m.metadata?.requestId===g.pendingRequestId&&m.metadata?.automated===true&&m.message?.role==='user'&&clean(msg(m)).startsWith(marker));
   return matches.length===1?{status:'ACCEPTED',requestId:g.pendingRequestId}:{status:'UNKNOWN'};
  }catch{return {status:'UNKNOWN'};}
 },send:async(owner,g,snapshot)=>{
  let s,check,hosts,decision;
  try {
   s=await control.inspect(owner,{project:g.project,goal:g.goal});if(!s.ok||disposed)return {status:'NOT_SENT',reason:'state_changed'};
   const fresh=await inspect(owner,g);
   if(fresh.action!=='send'||fresh.turn!==snapshot.turn||fresh.progress!==snapshot.progress||fresh.recovery!==snapshot.recovery||JSON.stringify(fresh.obligations)!==JSON.stringify(snapshot.obligations))return {status:'NOT_SENT',reason:'decision_changed'};
   const grant=await engine.status(owner);if(!grant||grant.reason||grant.pending!==snapshot.turn)return {status:'NOT_SENT',reason:'grant_changed'};
   check=await api(pathFor(owner)+'/run-status');
   decision=await schedule(s,{now:now(),run:check,grant:{...grant,owner}});
   if(decision?.action!=='send'||decision.progress!==snapshot.progress||check?.activity?.awaitingApproval===true||!((snapshot.steer===true)||idle(check,owner)||backgroundOnly(check,owner))||disposed)return {status:'NOT_SENT',reason:'host_busy'};
   let subs;try{subs=await api('subagents')}catch{}
   hosts={running:(subs?.subagents??[]).filter(x=>x?.parentThreadId===owner&&x.state==='running').length,background:Number(check?.activity?.backgroundTasks??0)+Number(check?.activity?.backgroundShells??0)};
  } catch { return {status:'NOT_SENT',reason:'preflight_unavailable'}; }
  // Initiate the request while holding the same lock as revoke. Release before awaiting HTTP.
  let request,attempted=false;
  try {
   await store.exclusive(async()=>{
    const a=(await store.get('alma-flow:autonomy',null))?.owners.find(x=>x.owner===owner);
    const saved=a?.grants[a.current],entry=await store.get('entry:'+owner,null);
    if(disposed||entry?.paused||!saved||saved.reason||saved.pending!==snapshot.turn||saved.pendingPhase!=='sending'||saved.origin!==g.origin||
       saved.progress!==snapshot.progress||saved.used!==g.used+1||!scope(saved,g))return;
    attempted=true;request=api(pathFor(owner)+'/send',{text:guidance(s,hosts,decision),model:g.model});
   });
   if(!attempted)return {status:'NOT_SENT',reason:'grant_changed'};
   const r=await request;
   if(r?.ok===true&&r.threadId===owner&&(r.steered===true||(r.started===true&&r.model===g.model)))return {status:'ACCEPTED',requestId:r.requestId};
   return {status:'UNKNOWN',reason:'unconfirmed_response',requestId:r?.requestId};
  } catch { return {status:attempted?'UNKNOWN':'NOT_SENT',reason:attempted?'send_error':'preflight_unavailable'}; }
 }});
 async function message(input){
  const owner=input.threadId;if(!owner||disposed||owner==='cli'||input.sessionId?.startsWith('subagent:'))return;
  const policy=await config();if(!policy)return;
  const text=currentText(input.content);if(text.startsWith(marker)||text.includes('<system-reminder>'))return;
  if(!authorizedGoal(text)&&!policy.trials?.some(x=>x.owner===owner))return;
  const t=await api(pathFor(owner));if(!allowedThread(t,owner))return;
  const rows=history(t),m=rows.findLast(r=>r.message.role==='user');if(!m||msg(m)!==text)return;
  const mode=scopeMode(policy,t,m);if(!mode)return;
  const s=await control.inspect(owner);if(!s.ok)return;
  const entry=await store.get('entry:'+owner,null);if(entry?.paused)return;
  const plans=s.plans.filter(p=>!p.closed&&s.items.some(i=>{
   if(i.id!=='intake'||i.role!=='project-manager'||Math.abs(Date.parse(i.createdAt||m.createdAt)-Date.parse(m.createdAt))>30000||!(Date.parse(i.createdAt||m.createdAt)>=Date.parse(m.createdAt)-1000))return false;
   if(!scope(p,i)&&!verifiedIntake(p,i))return false;
   return p.automatic||entry&&scope(i,entry);
  }));
  if(plans.length!==1)return;
  const {project,goal}=plans[0],version='auto1';
  const previous=await engine.status(owner);
  if(mode==='trial'&&previous&&previous.origin!==m.id)return;
  if(previous?.pool&&previous.project===project&&previous.workspace===workspace(t))return;
  return engine.grant(owner,{project,goal,version,origin:m.id,originAt:Date.parse(m.createdAt),workspace:workspace(t),model:t.model,trial:mode==='trial'});
 }
 async function onUser(input,entryMessage){
  const text=currentText(input.content);
  const owner=input.threadId;
  if(owner&&owner!=='cli'&&!input.sessionId?.startsWith('subagent:')&&authorizedGoal(text)&&(await config())?.daily){
   await store.exclusive(async()=>{
    const a=await store.get(watchKey,[]);
    await store.set(watchKey,[...a.filter(w=>w.owner!==owner&&w.until>now()).slice(-127),{owner,until:now()+86400000,digest:fingerprint(text)}]);
   });
  }
  await entryMessage(input);
  const grant=await message(input);
  if(grant?.ok)await forget(owner);
  return grant;
 }
 async function forget(owner){
  await store.exclusive(async()=>{
   const a=await store.get(watchKey,[]);
   if(a.some(w=>w.owner===owner))await store.set(watchKey,a.filter(w=>w.owner!==owner));
  });
 }
 async function recover(owner){
  if(disposed||!owner)return;
  const settings=await config();if(!settings)return;
  const s=await control.inspect(owner);if(!s.ok||!s.plans?.some(p=>!p.closed))return;
  const prior=await engine.status(owner);if(prior&&s.plans.some(p=>p.project===prior.project&&p.goal===prior.goal))return;
  const t=await api(pathFor(owner));if(!allowedThread(t,owner))return;
  const rows=history(t),last=rows.at(-1),m=rows.findLast(x=>x.message.role==='user');
  if(!m||!scopeMode(settings,t,m))return;
  if(!t.isGenerating&&(last?.metadata?.turnEndReason!=='stop'||last.message.role!=='assistant'))return;
  const waiting=(await store.get(watchKey,[])).find(w=>w.owner===owner);
  if(waiting&&(waiting.until<=now()||waiting.digest!==fingerprint(msg(m))))return;
  if(!s.items.some(i=>i.id==='intake'&&i.createdAt&&Date.parse(i.createdAt)>=Date.parse(m.createdAt)-1000))return;
  const granted=await message({threadId:owner,content:msg(m)});
  if(granted?.ok)await forget(owner);
  return granted;
 }
 async function recoverExisting(x,settings){
  if(!x?.owner)return;
  if(!Number.isFinite(x.authorizedAt))return;
  const current=await engine.status(x.owner);
  if(current&&(!current.pool||current.pending||current.reason||x.scope!=='project'))return;
  const t=await api(pathFor(x.owner));
  if(!allowedThread(t,x.owner)||workspace(t)!==x.workspace||t.model!==x.model)return;
  const rows=history(t),g={...x,existing:true};
  if(!existingMatch(settings,t,rows,g)||x.authorizedAt>now())return;
  const entry=await store.get('entry:'+x.owner,null);if(entry?.paused)return;
  if(current&&current.pool){
   if(current.authorizedAt!==x.authorizedAt||current.project!==x.project||!existingMatch(settings,t,rows,current))return;
   const all=await control.inspect(x.owner);
   if(!all?.ok||!all.plans.some(p=>scope(p,current)&&p.closed))return;
   const targets=all.plans.filter(p=>!p.closed&&p.automatic&&p.project===x.project);
   const latest=rows.findLast(m=>m.message.role==='user');
   if(targets.length!==1||!latest||!direct(latest)||!authorizedGoal(msg(latest))||latest.id===current.origin||Date.parse(latest.createdAt)<=x.authorizedAt)return;
   const prior=rows.findIndex(m=>m.id===current.origin);
   if(prior<0)return;
   const target=targets[0],intake=all.items.find(i=>scope(i,target)&&i.id==='intake'&&i.role==='project-manager');
   const delta=Date.parse(intake?.createdAt)-Date.parse(latest.createdAt);
   if(!(delta>=0&&delta<=30000))return;
   return engine.grant(x.owner,{...x,goal:target.goal,version:target.version,origin:latest.id,existing:true,pool:current.pool,previousOrigin:current.origin,originAt:x.authorizedAt,trial:false});
  }
  const s=await control.inspect(x.owner,{project:x.project,goal:x.goal});
  if(!s?.ok||s.plans?.filter(p=>!p.closed&&scope(p,x)).length!==1||!s.items?.length||s.items.some(i=>!scope(i,x)))return;
  await engine.grant(x.owner,{...x,existing:true,originAt:x.authorizedAt,trial:false});
 }
 async function tick(){
  if(busy||disposed)return;busy=true;
  try{
   const settings=await config();if(!settings)return;
   for(const x of settings.existing??[]){
    if(disposed)return;
    try{await recoverExisting(x,settings)}catch{/* retry only after a complete trusted snapshot */}
   }
   if(settings.daily)for(const w of await store.get(watchKey,[])){
    if(disposed)return;
    try{if(w.until<=now())await forget(w.owner);else await recover(w.owner)}catch{/* wait for a complete snapshot */}
   }
   for(const trial of settings.trials?.length===1?settings.trials:[]){
    if(!trial.owner||await engine.status(trial.owner))continue;
    try{await recover(trial.owner)}catch{/* recheck after the local host is ready */}
   }
   await engine.tick();
  }finally{busy=false}
 }
 async function trigger(owner){
  if(typeof owner!=='string'||!owner.trim()||owner==='cli')return {ok:false,status:'blocked',reason:'main_thread_context_required'};
  if(disposed)return {ok:false,status:'blocked',reason:'disposed'};
  const before=await engine.status(owner);
  if(!before)return {ok:false,status:'blocked',reason:'not_authorized'};
  if(before.reason)return {ok:false,status:'blocked',reason:before.reason};
  const result=await engine.tick(owner);
  if(!result.ok)return {ok:false,status:'error',reason:result.error};
  const after=await engine.status(owner);
  if(!after)return {ok:false,status:'error',reason:'status_unavailable'};
  if(after.reason)return {ok:false,status:'blocked',reason:after.reason};
  if(after.pending)return {ok:true,status:'pending',reason:'delivery_unconfirmed'};
  if(after.used>before.used)return {ok:true,status:'sent',reason:'accepted'};
  return {ok:true,status:'waiting',reason:'no_new_action'};
 }
 if(interval>0){timer=setInterval(()=>{void tick().catch(()=>{})},interval);timer.unref?.()}
 return {tick,trigger,message,onUser,recover,status:engine.status,revoke:engine.revoke,dispose(){disposed=true;clearInterval(timer);engine.dispose()}};
}
