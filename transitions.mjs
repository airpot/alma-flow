// Execution evidence, handoff and business acceptance are distinct records.
const designers=new Set(['product-designer','designer']);
export const isAuto=i=>i?.origin==='auto'||i?.origin===undefined&&i?.authorization==='仅跟踪当前会话已有操作，不新增授权'&&['任务执行','后台执行','接续核查'].includes(i?.stage);
const text=v=>typeof v==='string'&&v.trim().length>0;
const same=(g,x)=>x.project===g.project&&x.goal===g.goal;
const validRoute=i=>i.route?.attempt===i.attempt&&i.route?.version===i.version?i.route:null;
const record=i=>i.attempts?.find(r=>r.attempt===i.attempt);
const trusted=i=>{
 const a=record(i);
 return a?.trustedBinding===true&&a.version===i.version&&a.instance===i.instance&&text(i.instance)&&Number.isFinite(Date.parse(a.startedAt))&&(i.role==='main'||Number.isFinite(Date.parse(a.dispatchedAt)));
};
function canAttach(i){
 if(i.attemptInvalidated||!trusted(i)||['PAUSED','CANCELLED'].includes(i.status))return false;
 if(i.status==='DONE')return !i.needsCheck&&text(i.evidence)&&record(i).evidence===i.evidence&&Number.isFinite(Date.parse(record(i).completedAt));
 if(i.role==='main')return ['RUNNING','WAITING','UNKNOWN','BLOCKED'].includes(i.status);
 return i.observed?.reason==='succeeded'&&i.observed.attempt===i.attempt&&i.observed.instance===i.instance;
}
function validTarget(source,t,plan){
 if(!t||source.id===t.id||!text(t.role)||!text(t.authorization)||t.attemptInvalidated||t.status==='CANCELLED')return false;
 if(plan&&!plan.ids.includes(t.id))return false;
 if(source.version!==t.version&&!(source.id==='intake'&&source.role==='project-manager'&&source.version==='auto1'&&t.version===plan?.version))return false;
 if(designers.has(source.role)&&t.role!=='developer')return false;
 if(t.instance||t.status==='DONE'){
  if(!trusted(t))return false;
  const since=record(source)?.observedAt??source.observed?.at??record(source)?.startedAt;
  if(!(Date.parse(record(t).startedAt)>=Date.parse(since)))return false;
  if(t.status==='DONE'&&!canAttach(t))return false;
 }
 return true;
}
function links(i,items,plan){
 const r=validRoute(i);
 if(r?.decision==='blocked')return [];
 return items.filter(t=>validTarget(i,t,plan)&&(t.depends?.includes(i.id)||r?.decision==='link'&&r.sourceId===t.id));
}
function cyclic(source,t,items,plan){
 const seen=new Set(),todo=[t];
 while(todo.length){const n=todo.pop();if(n.id===source.id)return true;if(seen.has(n.id))continue;seen.add(n.id);todo.push(...links(n,items,plan))}
 return false;
}
export function assignRoute(group,item,input,{validTime,roles,safe}){
 const {decision,role,sourceId,checkAt,reason,next,evidence,authorization}=input;
 const plan=group.plan;
 if(plan?.closed||!canAttach(item)||input.attempt!==item.attempt||input.version!==item.version||!safe(evidence)||!safe(authorization))return false;
 const route={version:item.version,attempt:item.attempt,decision,evidence,authorization,at:new Date().toISOString()};
 if(decision==='link'){
  const target=group.items.find(x=>x.id===sourceId);
  if(!validTarget(item,target,plan)||cyclic(item,target,group.items,plan))return false;
  route.sourceId=sourceId;
 }else if(decision==='blocked'){
  if(!roles.has(role)||!safe(reason)||!safe(next)||!validTime(checkAt)||Date.parse(checkAt)<=Date.now())return false;
  Object.assign(route,{role,reason,next,checkAt});
 }else if(decision==='terminal'){
  if(designers.has(item.role)?input.scope!=='design-only':!safe(reason))return false;
  route.reason=designers.has(item.role)?'design-only':reason;
 }else return false;
 if(item.route)(item.routeHistory??=[]).push(item.route);
 item.route=route;item.updatedAt=route.at;return true;
}
export function transition(i,items,plan){
 const r=validRoute(i),design=designers.has(i.role);
 const row={id:i.id,project:i.project,goal:i.goal,role:i.role,version:i.version,attempt:i.attempt,reviewer:'main'};
 if(r?.decision==='blocked')return {...row,kind:Date.parse(r.checkAt)<=Date.now()?'due':'blocked',reviewer:r.role,checkAt:r.checkAt,reason:r.reason,next:r.next};
 const children=links(i,items,plan);
 if(children.length){
  const t=children.find(x=>x.status==='READY')??children.find(x=>x.status!=='DONE')??children[0];
  const kind=t.status==='DONE'?'completed':t.status==='READY'?'ready':t.status==='PENDING'?'waiting':t.needsCheck||['BLOCKED','PAUSED','UNKNOWN'].includes(t.status)?'blocked_child':'inflight';
  return {...row,kind,successorId:t.id,successors:children.map(x=>({id:x.id,role:x.role,status:x.status})),reviewer:t.role};
 }
 if(r?.decision==='terminal'||!design&&plan?.terminalIds?.includes(i.id)&&plan.version===i.version)return {...row,kind:'terminal'};
 return {...row,kind:'required',next:design?'核实准入并接开发，缺条件登记责任人与复查时间':'核验后继、阻塞责任或授权终点'};
}
export function transitions(state){
 const out=[];
 for(const i of state.items??[]){
  const plan=state.plans?.find(g=>same(g,i));
  const linkedAuto=isAuto(i)&&text(i.businessId)&&text(i.step)&&i.status==='DONE'&&plan?.version===i.version&&plan.ids?.includes(i.id)&&canAttach(i);
  if(isAuto(i)&&!linkedAuto||plan?.closed||i.status==='CANCELLED'||i.attemptInvalidated)continue;
  if(i.status!=='DONE'&&!(i.observed&&i.observed.attempt===i.attempt)&&!record(i)?.awaitingRoute&&!validRoute(i))continue;
  const row=transition(i,state.items.filter(x=>same(i,x)),plan);
  if(i.status!=='DONE')row.pendingReview=true;
  if(i.observed?.reason==='failed')Object.assign(row,{kind:'failed_review',reviewer:'main'});
  out.push(row);
 }
 return out;
}
export function designQueue(state){
 return transitions(state).filter(x=>designers.has(x.role)).map(x=>({...x,kind:x.pendingReview?'design_review':({required:'need_developer',completed:'implemented',blocked_child:'blocked'})[x.kind]??x.kind}));
}
