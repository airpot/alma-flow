import {createBusinessVerifier} from './business-auth.mjs?v=3.5.0';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mountSetup } from './setup/wizard.mjs?v=3.5.0';
import {createReview} from './review.mjs?v=3.5.0';
import {schedule} from './schedule.mjs?v=3.5.0';
import {isAuto} from './transitions.mjs?v=3.5.0';
import {createHandoff} from './handoff.mjs?v=3.5.0';
import {createEntry} from './entry.mjs?v=3.5.0';
import {supervisor} from './supervisor.mjs?v=3.5.0';
import { createLedger } from './ledger.mjs?v=3.5.0';
import { routeContext, summarizeEvidence } from './context.mjs?v=3.5.0';
import { recoverOutput } from './relay.mjs?v=3.5.0';
import { createReminder } from './reminder.mjs?v=3.5.0';
import { makeDesktop, panelFields, panelActions } from './desktop.mjs?v=3.5.0';

const marker = '[Alma flow v3.5]';
const toolName = 'plugin--alma-flow--work';
const rules = `${marker} 仅限软件开发。遵守用户授权、项目规则和角色分工。讨论、审阅、文档、原型止于所求，小修从简。接手先查原主控、工作树及在途，不抢占。持续开发先 ToolSearch 找 ${toolName}，查 board，按 board 处理；无未完成事项即可收尾。多步查 status，复用原计划和 intake，遇 intake_required 先统筹，不绕过。仅语义明确停止、暂停接续、撤权或转无关新目标才 stopContinuation，进度询问或催促后继续。
新功能、跨文件、架构或多角色先由 project-manager 盘点。G1 product-manager 写版本化 PRD，分清事实、假设、范围与依据。G2 product-designer、qa-delivery 独立审查可行性和验收，退回原作者复核，按需并行原型与技术设计，设计方定稿。授权内关键决定交 product-leader。G3 按范围核实授权、需求设计、样例、风险、分支、工作树、基线和写域后派 developer。
仅主控派单。首项 add 后 plan 全量 ids，按 depends 补项，仅授权终点列 terminalIds。claim 后 Task 用 agent_id，首行 flow-attempt=本次认领编号。派单只给目标、边界、差异、验收及可读原件引用，不复述规则和历史。异项用新实例，续作限原项。误派前 reassign 再认领。禁止伪造标记或实例。取消先查 dispatchIssue 与原执行，未明不重放，补 start 需宿主核实。triage 按映射派 researcher。
每次回执、失败、到期、解锁及回复等待前查 board，先按 reviewQueue 核实版本、尝试及 TaskOutput/BashOutput 原件，独立 ready 同轮并行，不等整批。共享资源只排冲突动作。长命令单独 main 用当前线程 start，Bash description 首行同认领标记，原生后台，按 jobs、relay.waitMs 回收，先声明 stages 再逐 phase 取证。核实退出与远端结果才 ackJob，超时或 CI 未核不算成功。通知非证据。中断先对账，暂停取消优先。checkpoint 留交接，写入未决 unknown，换版核权再 authorize。
先核实原件和后继或限时阻塞再 done，设计接实施，开发接独立 QA，验收接交付或返工，清单签收齐备才 close。自测不能代替验收。developer 为 gpt-6.1-terra 且 QA 为 deepseek-v4.1-flash 时，qa-delivery 新实例验收，核心计算、权限、数据库、并发、迁移、恢复、生产发布另由未参与实施的 gpt-6.2-sol 高推理新实例只读独立复核。双方同版盲验后比对自测和缺口，不改候选。核实模型、版本和原件，缺证或分歧未解决不得签收，返工复验。
portfolio list 复用编号，按业务能力归类，缺陷关联原需求，咨询及内部任务不计。requirement 关联实施，define 归组，逐项同版验收才 signoff。范围未确认不报百分比。提交、推送、PR、合并、上线分别核权取证，不重复。移交导入须本人确认。派单无需连接工作台，仅本人要求并提供当前窗口号才 connect。原文按授权归档并留版本指纹。Context Mode 可用时优先批查、过滤大输出，明确路径，远程用对应通道，失败回退。只回传脱敏差异，必要时按项目、目标、id 查 detail=full。
正文只报新增成果、阻塞和待决，无变化不重复。宿主标准通知一行≤100 字符，不列编号、路径列表、在途清单或统计数字。`;
const subRules = `${marker} 子实例按派单和角色执行，保留 flow-attempt、授权与写入边界；交回差异、原件引用、验证和未覆盖项。`;

// Alma's local store queues writes. A claim must survive process exit before we report success.
export function diskStore(root) {
  const pathFor = key => join(root, 'flow-' + createHash('sha256').update(key).digest('hex') + '.json');
  return {
    // Hold the same lock for the complete read/decide/write transaction across processes.
    // Never steal an old lock based on elapsed time. An abrupt exit requires inspection.
    async exclusive(run) {
      await mkdir(root, {recursive:true, mode:0o700});
      const lock = join(root, 'flow-transaction.lock');
      for (let i=0; ;i++) {
        try { await mkdir(lock, {mode:0o700}); break; }
        catch(e) {
          if (e.code !== 'EEXIST' || i>=40) throw e;
          await delay(Math.min(100,10+i*5));
        }
      }
      try { return await run(); }
      finally { await rmdir(lock); }
    },
    async get(key, fallback) {
      try { return JSON.parse(await readFile(pathFor(key), 'utf8')); }
      catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
    },
    async set(key, value) {
      await mkdir(root, {recursive:true, mode:0o700});
      const file = pathFor(key), temp = file + '.' + randomUUID() + '.tmp';
      const handle = await open(temp, 'wx', 0o600);
      try {
        try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
        finally { await handle.close(); }
        await rename(temp, file);
      } catch(e) { await rm(temp,{force:true}); throw e; }
    }
  };
}
const fields = {
  title:'需求标题', criteria:'验收条件', qaId:'同目标同版独立验收项 ID', previousVersion:'修订前版本',
  project:'项目标识', goal:'目标 ID', id:'工作项 ID',
  stage:'工作阶段', role:'责任角色 ID',
  version:'需求/设计/验收/候选版本；revise 传新版本', next:'下一动作和回收条件',
  resource:'项目内互斥资源，不替代仓库锁', attempt:'claim 返回的尝试标识',
  instance:'宿主任务或进程标识', evidence:'已核对的非敏感证据引用',
  reason:'原因；reconcile 用 not_started/running/done/failed', checkAt:'下次检查时间 ISO 8601', authorization:'授权范围或恢复依据'
};
const actions = [...panelActions,'requirement','signoff','plan','close','route','routeDesign','stages','phase','ackJob','reassign','status','board','summary','add','authorize','claim','start','checkpoint','done','wait','block','pause','resume','cancel','unknown','reconcile','revise','unlock','stopContinuation','trigger'];
const integer={type:'integer',minimum:0}, flag={type:'boolean'};
const parameters = {type:'object',additionalProperties:false,required:['action'],properties:{
  ...panelFields,
  scope:{type:'string',enum:['design-only']},
  terminalIds:{type:'array',items:{type:'string'},maxItems:500}, bashId:{type:'string'},
  action:{type:'string',enum:actions}, depends:{type:'array',items:{type:'string'}},
  binding:{type:'object',additionalProperties:false,description:'add 可选声明，不能用来授权外部检索。路径用正斜杠',properties:Object.fromEntries(['workspace','host','root','baseline','candidate'].map(k=>[k,{type:'string'}]))},
  report:{type:'object',additionalProperties:false,description:'summary 仅提交已脱敏计数、相对路径及分类，禁止原始正文',properties:{exitCode:{type:'integer'},total:integer,passed:integer,failed:integer,skipped:integer,filtered:flag,timedOut:flag,truncated:flag,source:{type:'string'},failures:{type:'array',items:{type:'object',additionalProperties:false,properties:{category:{type:'string',enum:['assertion','timeout','error','exception','crash','setup','teardown','other']},path:{type:'string'},line:integer}}}}},
  detail:{type:'string',enum:['active','full'],description:'status 默认活动项，board 默认精简；full 含历史，可按 project、goal、id 定位。'},
  ...Object.fromEntries(Object.entries(fields).map(([k,description])=>[k,{type:'string',description}]))
}};

const pick=(item,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(item,k)).map(k=>[k,item[k]]));
const boardFields=['project','goal','id','status','kind','role','diagnostic','attempt','version','instance','next','reason','checkAt','pendingCheck','businessId','step','ready'];
const statusFields=['project','goal','id','status','role','version','attempt','instance','needsCheck'];
function compactRow(item,fields){
  const row=pick(item,fields);
  for(const key of ['attempt','reason','checkAt','next'])if(row[key]==null||row[key]==='')delete row[key];
  if(item.resource)row.resource=item.resource;
  if(item.holdsResource)row.holdsResource=true;
  if(item.depends?.length)row.depends=item.depends;
  if(item.attemptInvalidated)row.attemptInvalidated=true;
  if(item.binding)row.hasBinding=true;
  if(item.writeScope||item.hasWriteScope)row.hasWriteScope=true;
  if(item.phases?.length)row.phaseStates=item.phases.map(p=>[p.id,p.state]);
  return row;
}

// Project only the model-facing copy. The scheduler and panel keep full state.
function compactBoard(result){
  result.rows=result.rows.map(row=>compactRow(row,boardFields));
  result.plans=result.plans.map(p=>{
    const count=p.ids?.length??0,terminalCount=p.terminalIds?.length??0;
    return {...pick(p,['project','goal','version','closed','automatic','requiresApproval']),
      ...(p.terminalAuthorization?{terminalAuthorization:p.terminalAuthorization}:{}),
      count,terminalCount,omitted:{ids:count,terminalIds:terminalCount}};
  });
  const history=result.transitions;
  const key=r=>JSON.stringify([r.project,r.goal,r.version,r.id,r.attempt]);
  const queued=new Set(result.reviewQueue.filter(x=>x.reason==='route_required').map(key));
  result.transitions=history.filter(r=>{
    if(r.pendingReview)return true;
    if(r.kind==='required'&&queued.has(key(r)))return false;
    return !['completed','terminal'].includes(r.kind);
  });
  const hidden=history.length-result.transitions.length;
  if(hidden)result.omitted={transitions:hidden};
  if(result.dispatchPlan){
    const {ready,eligible,unbound,...plan}=result.dispatchPlan;
    if(Array.isArray(plan.shards)&&plan.shards.length){
      plan.shards=plan.shards.map(({ids,...shard})=>Array.isArray(ids)?{...shard,idCount:ids.length}:shard);
    }
    result.dispatchPlan=plan;
  }
}

// Avoid ambiguous bare IDs from unrelated projects in targeted writes.
function pendingHints(board,args){
  const local=r=>r.project===args.project&&r.goal===args.goal;
  const ready=board.ready??[],check=board.reviewQueue??[];
  const readyIds=ready.filter(local).map(x=>x.id),checkIds=check.filter(local).map(x=>x.id);
  const otherPending={ready:ready.length-readyIds.length,check:check.length-checkIds.length};
  return {readyIds,checkIds,...(otherPending.ready||otherPending.check?{otherPending}:{})};
}

function writeHints(result,args){
  const readyIds=(result.next??[]).filter(n=>n.kind==='ready'&&n.project===args.project&&n.goal===args.goal).map(n=>n.id);
  return {readyIds,...(result.otherPending?{otherPending:result.otherPending}:{})};
}

function concise(result, args) {
  if(!result.ok) return result;
  if(args.action!=='status') return {ok:true,item:{project:args.project,goal:args.goal,...pick(result.item,['id','role','stage','status','version','attempt','instance','next','reason','checkAt','needsCheck'])},...writeHints(result,args),...(result.duplicate?{duplicate:true}:{})};
  const scoped = x=> !args.id || x.id===args.id;
  const next=result.next.filter(scoped);
  const rows=result.items.filter(scoped);
  if(args.detail==='full') return {ok:true,items:rows,next,...(result.requirements?.length&&!args.id?{requirements:result.requirements}:{})};
  const items=rows.filter(i=>args.id || (i.status!=='DONE' && (i.status!=='CANCELLED'||i.needsCheck))).map(i=>compactRow(i,statusFields));
  return {ok:true,items,next,hidden:rows.length-items.length};
}

// The host has no attempt field on completion. Never infer acceptance from the event.
// Only retain opaque IDs and a boolean for early events that race start registration.
function completionTracker(ledger,count) {
  const early=new Map();
  const key=(threadId,instance)=>JSON.stringify([threadId,instance]);
  const observe=async (threadId,item,reason)=>{
    const {project,goal,id,version,instance,attempt}=item;
    const r=await ledger(threadId,{action:'observe',project,goal,id,version,instance,attempt,reason});
    if (r.ok && !r.duplicate) count.notices++;
    return r;
  };
  async function finish(event) {
    const {threadId,taskId,success,parent}=event;
    if(!threadId || !taskId || typeof success!=='boolean' || (parent?.threadId && parent.threadId!==threadId))return;
    count.events++;
    const state=await ledger(threadId,{action:'status'});
    if(!state.ok){count.errors++;return;}
    const reason=success?'succeeded':'failed';
    const running=state.items.filter(i=>['RUNNING','WAITING'].includes(i.status) && i.instance===taskId);
    if(running.length===1){
      if(receiptMatches(event,running[0])&&!running[0].observed)await observe(threadId,running[0],reason);
      return;
    }
    if(running.length || state.items.some(i=>i.instance===taskId))return;
    const attempts=state.items.filter(i=>['CLAIMED','DISPATCHED'].includes(i.status)&&receiptMatches(event,i)).map(i=>i.attempt);
    if(!attempts.length)return;
    const k=key(threadId,taskId);
    if(early.size>=128)early.delete(early.keys().next().value);
    early.set(k,{reason,attempts,expires:Date.now()+300000});
    // Close a race with start completing between the snapshot and the insertion.
    const fresh=await ledger(threadId,{action:'status'});
    const match=fresh.items?.find(i=>['RUNNING','WAITING'].includes(i.status) && i.instance===taskId && attempts.includes(i.attempt));
    if(match)await started(threadId,match);
  }
  async function started(threadId,item){
    const k=key(threadId,item.instance), pending=early.get(k);
    early.delete(k);
    if(pending?.expires>Date.now() && pending.attempts.includes(item.attempt))return observe(threadId,item,pending.reason);
  }
  return {finish,started,clear:()=>early.clear()};
}

function hostTiming(result,args,item){
  // Never treat createdAt/updatedAt as execution boundaries, especially on resume.
  if(args.resume || item.status!=='DISPATCHED')return;
  const start=result.startedAt, end=result.finishedAt;
  const sent=item.attempts?.at(-1)?.dispatchedAt;
  if(typeof start!=='string'||!Number.isFinite(Date.parse(start))||!(Date.parse(start)>=Date.parse(sent))||Date.parse(start)>Date.now())return;
  const timing={start,source:'alma.task'};
  if(['completed','failed'].includes(result.status)&&typeof end==='string'&&Date.parse(end)>=Date.parse(start)&&Date.parse(end)<=Date.now())timing.end=end;
  return timing;
}

// A resume is allowed only for a prior attempt of this same work item.
function canResume(item,instance){
  return typeof instance==='string' && item.attempts?.some(a=>a.attempt!==item.attempt && a.instance===instance);
}
function receiptMatches(event,item) {
  return [event.agent_id,event.agentId,event.role,event.parent?.agent_id,event.parent?.agentId].every(v=>v===undefined||v===item.role) &&
    (event.attempt===undefined||event.attempt===item.attempt) && (event.version===undefined||event.version===item.version);
}
const attemptOf=args=>typeof args?.prompt==='string'&&/^flow-attempt=([0-9a-f-]{36})(?:\s|$)/.exec(args.prompt)?.[1];
const isMain=ctx=>typeof ctx?.threadId==='string' && !!ctx.threadId.trim() && ctx.threadId!=='cli' && !ctx.sessionId?.startsWith('subagent:');

function board(state,{id,project,goal}) {
  const scoped=Boolean(id||project||goal);
  if(!state.ok)return state;
  const priority=['check','ready','blocked','waiting','inflight'];
  const rows=state.next.filter(n=>!id||id===n.id).map(n=>{
    const i=state.items.find(r=>r.id===n.id&&r.goal===n.goal&&r.project===n.project);
    const a=i.attempts?.find(x=>x.attempt===i.attempt);
    const unbound=!isAuto(i)&&['CLAIMED','DISPATCHED'].includes(i.status)&&!i.instance;
    const businessReady=!i.businessId||!!state.businessSnapshot?.ready?.some(x=>x.id===i.id&&x.project===i.project&&x.goal===i.goal&&x.version===i.version);
    return {...n,phases:a?.phases??[],...(unbound?{kind:'check',diagnostic:i.status==='CLAIMED'?'await_start':'await_receipt'}:n.kind==='ready'&&!businessReady?{kind:'blocked',diagnostic:'business_not_ready'}:{}),next:n.action,status:i.status,version:i.version,instance:i.instance,attempt:i.attempt,
      binding:i.binding??null,resource:i.resource,depends:i.depends,holdsResource:i.holdsResource,
      ...(i.attemptInvalidated?{attemptInvalidated:true}:{}),...(i.writeScope?{hasWriteScope:true}:{}),
      ...(i.businessId?{businessId:i.businessId,step:i.step,revision:i.revision,ready:businessReady&&n.kind==='ready'}:{}),
      progressAt:i.updatedAt,checkpointAt:a?.checkpointAt??null,dispatchObservedAt:a?.dispatchedAt??null,
      receiptObservedAt:a?.observedAt??a?.receiptAt??null,actualStart:a?.actualStart??null,
      actualEnd:a?.actualEnd??null,actualSource:a?.actualSource??null,cost:null,
      pendingCheck:!isAuto(i)&&(!!i.needsCheck||n.kind==='check'||['DISPATCHED','CLAIMED'].includes(i.status))};
  }).sort((a,b)=>priority.indexOf(a.kind)-priority.indexOf(b.kind));
  // Read only. The native TaskOutput owns cancellation; this plugin never sleeps under the ledger lock.
  const ready=rows.filter(r=>r.kind==='ready').length;
  const verify=rows.filter(r=>r.kind==='check'||['CLAIMED','DISPATCHED'].includes(r.status)).length;
  const running=rows.filter(r=>r.kind==='inflight'&&r.status==='RUNNING'&&r.instance&&r.role!=='main').length;
  const deadlines=rows.filter(r=>r.status==='WAITING').map(r=>Date.parse(r.checkAt)).filter(Number.isFinite);
  const due=deadlines.reduce((a,b)=>Math.min(a,b),Infinity);
  const waitMs=scoped||ready||verify||!running?0:Math.min(10000,Math.max(0,due-Date.now()));
  const relay={scoped,ready,verify,running,waitMs,checkAt:Number.isFinite(due)?new Date(due).toISOString():null};
  return {ok:true,rows,relay,context:routeContext(null,null)};
}


export async function activate(context) {
  let disposed=false;
  const store=diskStore(context.storagePath);
  const verifyBusiness=createBusinessVerifier(context,store);
  const rawLedger=createLedger({...store,exclusive:run=>store.exclusive(()=>disposed?{ok:false,error:'插件已停用'}:run())},{strict:true,verifyBusiness});
  // The native tool wrapper provides an empty threadId. Bind the host-owned arguments by identity.
  const invocation=new WeakMap();
  const count={reminders:0,recovered:0,prompts:0,bindings:0,calls:0,events:0,notices:0,registered:0,errors:0};
  // One independent deadline per thread. Only track threads with active timers or pending receipts.
  const reminders=new Map();
  const notify=()=>{
    if(disposed || typeof context.ui?.showNotification!=='function')return;
    context.ui.showNotification('开发进度有待核查事项，请在原主对话查看。',{type:'info',duration:5000});
    count.reminders++;
  };
  function reschedule(threadId,state){
    if(disposed||!isMain({threadId})||!state?.ok||!context.ui?.showNotification)return;
    if(!reminders.has(threadId)){
      if(!state.items?.some(i=>i.status==='WAITING'||(i.status==='RUNNING'&&i.observed)))return;
      if(reminders.size>=64){count.errors++;return;}
      reminders.set(threadId,createReminder({ledger:rawLedger,notify:()=>{notify();void desktop.onReminder(threadId).catch(()=>{count.errors++});}}));
    }
    const r=reminders.get(threadId);
    if(!state.items.some(i=>i.status==='WAITING'||(i.status==='RUNNING'&&i.observed))){
      r.dispose(); reminders.delete(threadId);return;
    }
    void r.refresh(threadId).catch(()=>{count.errors++});
  }
  const ledger=async(threadId,args)=>{
    const result=await rawLedger(threadId,args);
    if(!disposed && result.ok && !result.duplicate && args.action!=='status' &&
       (reminders.has(threadId)||['observe','wait'].includes(args.action))){
      try{reschedule(threadId,await rawLedger(threadId,{action:'status'}));}catch{count.errors++;}
    }
    return result;
  };
  const control=supervisor({context,store,ledger,notify,stopped:()=>disposed});
  const entry=createEntry({store,ledger,context,control,stopped:()=>disposed});
  const review=createReview({store,ledger,control,stopped:()=>disposed});
  const handoff=createHandoff({store,control,storagePath:context.storagePath,onReview:review.sync,schedule});
  const inspect=async(owner,scope={})=>{
    const state=await control.inspect(owner,scope);
    if(!state.ok)return state;
    const result=board(state,scope);
    const {continuity,jobs,plans}=state;
    const relevantJobs=jobs.filter(j=>!isAuto(state.items.find(i=>i.project===j.project&&i.goal===j.goal&&i.id===j.id&&i.attempt===j.attempt)));
    const running=relevantJobs.filter(j=>j.status==='running').length;
    result.relay.running+=running;
    result.relay.verify+=relevantJobs.length-running;
    if(result.relay.verify||continuity.ready.length||continuity.missing.length)result.relay.waitMs=0;
    else if(running&&!result.relay.scoped)result.relay.waitMs=Math.min(10000,Math.max(0,result.relay.checkAt?Date.parse(result.relay.checkAt)-Date.now():10000));
    const current=await handoff.status(owner);
    const grant=current&&(!scope.project||scope.project===current.project&&scope.goal===current.goal)?current:null;
    const autonomy=grant?{used:grant.used,limit:grant.limit,expiresAt:grant.expiresAt,reason:grant.reason,pending:!!grant.pending,...(grant.stoppedReview?{stoppedReview:grant.stoppedReview}:{})}:null;
    const dispatch=schedule(state,{grant:grant?{...current,owner}:null});
    const preview=await review.project(owner,state,grant,scope);
    preview.ready=preview.ready.filter(r=>{const item=state.items.find(i=>i.id===r.id&&i.project===r.project&&i.goal===r.goal);return !item?.businessId||state.businessSnapshot?.ready?.some(x=>x.id===r.id&&x.project===r.project&&x.goal===r.goal&&x.version===r.version)});
    for(const r of result.rows){const j=relevantJobs.find(x=>x.project===r.project&&x.goal===r.goal&&x.id===r.id&&x.attempt===r.attempt);if(j&&j.status!=='running'&&!['PAUSED','CANCELLED'].includes(r.status)){r.kind='check';r.diagnostic='job_'+j.status;r.pendingCheck=true}}
    if(preview.reviewQueue.length)result.relay.waitMs=0;
    const items=scope.id?state.items.filter(i=>i.id===scope.id):state.items;
    return {...result,...(scope.detail==='full'?{items}:{}),...(state.businessSnapshot?.reason?{businessReason:state.businessSnapshot.reason}:{}),transitions:state.transitions??[],designQueue:state.designQueue??[],continuity,jobs,plans,autonomy,dispatchPlan:dispatch.dispatchPlan,dispatchFault:dispatch.dispatchFault,entry:await entry.describe(owner,state),...preview};
  };
  const tracker=completionTracker(ledger,count);
  const afterTask=async event=>{
    const {tool,args,result,context:ctx}=event;
    if(!disposed&&['Bash','BashOutput'].includes(tool)&&isMain(ctx)){
      await control.jobs.after(event);return;
    }
    if(!disposed&&tool==='TaskOutput'&&isMain(ctx)){
      try {const r=await recoverOutput(event,ledger,control.listRuns);if(r?.marked){count.recovered++;count.notices++;}}
      catch {count.errors++;}
      return;
    }
    if(disposed||tool!=='Task'||!isMain(ctx))return;
    const attempt=attemptOf(args);
    const instance=result?.taskId;
    if(!attempt||!args.agent_id||typeof instance!=='string'||!instance||!['running','completed','failed'].includes(result.status))return;
    const owner=ctx.threadId, state=await ledger(owner,{action:'status'});
    if(!state.ok){count.errors++;return;}
    const item=state.items.find(i=>i.status==='DISPATCHED' && i.attempt===attempt && i.role===args.agent_id);
    if(!item||!receiptMatches(result,item)||disposed)return;
    if([result.threadId,result.parent?.threadId,result.parentThreadId].some(v=>v!==undefined&&v!==owner))return;
    if(args.resume && (args.resume!==instance || !canResume(item,instance)))return;
    if(!args.resume && state.items.some(x=>x.instance===instance || x.attempts?.some(a=>a.instance===instance)))return;
    const {id,project,goal,version}=item;
    const timing=hostTiming(result,args,item);
    const start=await ledger(owner,{action:'start',trustedTask:true,project,goal,id,version,attempt,instance,...(timing?{timing}:{})});
    if(!start.ok||start.duplicate)return;
    count.registered++;
    await tracker.started(owner,{...item,instance});
    if(result.status!=='running'){
      const r=await ledger(owner,{action:'observe',project,goal,id,version,attempt,instance,boundReceipt:true,
        reason:result.status==='completed'?'succeeded':'failed'});
      if(r.ok&&!r.duplicate)count.notices++;
    }
  };
  const transform=async(input,out)=>{
    if (disposed||typeof input.systemPrompt!=='string'||input.systemPrompt.includes(marker)) return;
    out.systemPrompt=input.systemPrompt+'\n\n'+(input.sessionId?.startsWith('subagent:')?subRules:rules);
    count.prompts++;
    if (!isMain(input)) return;
    try {
      const state=await ledger(input.threadId,{action:'status'});
      if(!state.ok)throw new Error('ledger unavailable');
      reschedule(input.threadId,state);
    } catch { count.errors++;out.systemPrompt+='\n任务记录读取异常，先核查原实例再决定是否派发。'; }
  };
  // Alma returns a generic cancellation error. Keep a short, thread-local explanation only.
  const rejected=new Map();
  function withIssue(owner,result){
    const issue=rejected.get(owner);
    if(!issue)return result;
    if(Date.now()-issue.at>=300000){rejected.delete(owner);return result}
    return {...result,dispatchIssue:issue};
  }
  const before=async(input,out)=>{
    const ctx=input.context;
    if(['TaskOutput','BashOutput'].includes(input.tool)&&!disposed&&isMain(ctx)){
      const a=out.args??input.args;
      if(a?.block===false)return;
      const r=await inspect(ctx.threadId);
      const linked=r.ok&&(input.tool==='TaskOutput'?r.rows.some(i=>i.instance&&i.instance===a?.task_id):r.jobs.some(j=>j.bashId&&j.bashId===a?.bash_id));
      if(linked){
        const ms=r.relay.waitMs;
        out.args=ms>0?{...a,timeout:Math.min(a.timeout??ms,ms)}:{...a,block:false};
      }
      return;
    }
    if(!disposed&&isMain(ctx)&&['Task','Bash','Write','Edit'].includes(input.tool)){
      let issue;
      try{issue=await entry.prepare(input,out)}catch{out.cancel=true;count.errors++}
      if(out.cancel&&issue==='intake_required'){
        if(rejected.size>=128)rejected.delete(rejected.keys().next().value);
        rejected.set(ctx.threadId,{code:issue,message:'多项开发写入前请先查 board，派发并核实 project-manager 统筹结果。不要改用其他工具绕过。',at:Date.now()});
        return;
      }
      if(out.cancel){
        rejected.set(ctx.threadId,{code:'entry_required',message:'请查 board，核实当前目标和暂停状态。手工任务须使用原认领标记，长命令请登记 main。',at:Date.now()});return;
      }
    }
    if(input.tool==='Bash')return control.jobs.before(input,out);
    if(input.tool==='AttemptCompletion'&&isMain(ctx)&&!disposed){
      const r=await inspect(ctx.threadId);
      if(r.ok&&(r.plans.some(p=>!p.closed)||r.jobs.length||r.rows.length)&&!r.continuity.canClose&&r.continuity.action!=='resolve')out.cancel=true;
      return;
    }
    if(input.tool==='Task'){
      const task=out.args??input.args;
      if(typeof task?.prompt!=='string'||!task.prompt.startsWith('flow-attempt=')){
        if(isMain(ctx)&&task?.agent_id&&!disposed){
          const s=await ledger(ctx.threadId,{action:'status'});
          if(s.ok&&(s.items.some(i=>['CLAIMED','DISPATCHED'].includes(i.status))||s.plans?.some(p=>!p.closed&&s.items.some(i=>i.project===p.project&&i.goal===p.goal&&!['DONE','CANCELLED','PAUSED'].includes(i.status))))){
            out.cancel=true;rejected.set(ctx.threadId,{code:'missing_marker',message:'本线程有未完成的计划，请核实角色、登记并使用 claim 回执填写 flow-attempt 首行。',at:Date.now()});
          }
        }
        return;
      }
      const attempt=attemptOf(task);
      if(disposed||!isMain(ctx)){out.cancel=true;return;}
      const owner=ctx.threadId;
      const deny=(code,message)=>{
        out.cancel=true;
        if(disposed)return;
        rejected.delete(owner);
        if(rejected.size>=128)rejected.delete(rejected.keys().next().value);
        rejected.set(owner,{code,message,at:Date.now()});
      };
      if(!attempt)return deny('invalid_attempt','首行应使用 claim 返回的完整 flow-attempt 编号。');
      if(!task.agent_id)return deny('missing_role','请使用认领工作项的 agent_id。');
      try {
        const state=await ledger(owner,{action:'status'});
        if(disposed||!state.ok)return deny('ledger_unavailable','台账暂不可读，请核查存储及在途操作。');
        const item=state.items.find(i=>i.attempt===attempt);
        if(!item)return deny('claim_not_found','当前主对话中无此有效认领，请核对原线程和最新 claim 回执。');
        if(item.role==='main')return deny('main_only','main 只能由当前主对话执行，派单前可用 reassign 更正角色。');
        if(await control.validate(item.role))return deny('disabled_role','角色无效或未启用，请核对配置，未派发时用 reassign 更正。');
        if(item.role!==task.agent_id)return deny('role_mismatch','agent_id 与认领角色不一致，按认领角色重派，或先用 reassign 更正并重新 claim。');
        if(item.status==='PAUSED')return deny('paused','任务已暂停，等待明确恢复。');
        if(item.status==='CANCELLED')return deny('cancelled','任务已取消，禁止继续派发。');
        if(item.attemptInvalidated||item.attempts?.find(a=>a.attempt===attempt)?.version!==item.version)return deny('stale_attempt','认领已失效，请核对版本和原实例。');
        if(['DISPATCHED','RUNNING','DONE'].includes(item.status))return deny('already_dispatched','已经派发或完成，请核查原实例，禁止重派。');
        if(item.status!=='CLAIMED')return deny('not_claimed','当前状态不可派发，先核对原工作项和回执。');
        if(task.resume&&!canResume(item,task.resume))return deny('invalid_resume','只能恢复同一工作项已登记的历史实例。');
        const {project,goal,id,version,role}=item;
        const result=await ledger(owner,{project,goal,id,version,role,attempt,action:'dispatch'});
        if(!result.ok||disposed)return deny('dispatch_rejected','派单未确认，请回查授权、版本、资源锁及并发派发记录。');
        rejected.delete(owner);
      } catch {count.errors++;return deny('dispatch_error','派单状态未确认，请回查原实例和台账。');}
      return;
    }
    if (disposed||![toolName,'alma-flow.work'].includes(input.tool)||!isMain(ctx)) return;
    const args={...(out?.args??input.args)};
    invocation.set(args,ctx.threadId);out.args=args;count.bindings++;
  };
  const execute=async args=>{
    const owner=invocation.get(args);invocation.delete(args);
    if(disposed||!owner) return {ok:false,error:'缺少主线程执行上下文或已停用，未读写记录'};
    count.calls++;
    if(Object.keys(args).some(k=>!Object.hasOwn(parameters.properties,k)))return {ok:false,error:'未知字段'};
    if(args.action==='trigger')return Object.keys(args).length===1?handoff.trigger(owner):{ok:false,error:'trigger 不接受目标参数'};
    if(args.action==='offer'){
      const refused=await control.guard(owner,args);if(refused)return refused;
    }
    if(['import','preview'].includes(args.action)){
      if(!Array.isArray(args.manifest?.items))return {ok:false,error:'需要任务清单'};
      const refused=await control.guard(owner,args);if(refused)return refused;
    }
    if(args.action==='stopContinuation'){await handoff.revoke(owner);return {ok:true,stopped:true};}
    if(args.action==='revoke')await handoff.revoke(owner);
    if(panelActions.includes(args.action)){
      try{return await desktop.action(owner,args)}catch{count.errors++;return {ok:false,error:'操作未确认，请核对查询参数、目标归属和台账状态。派单无需连接工作台。'}}
    }
    if (!actions.includes(args.action) || Object.entries(args).some(([k,v])=>!['binding','report','depends','terminalIds','ids'].includes(k) && typeof v!=='string')) return {ok:false,error:'检查操作及字段类型'};
    if(args.action==='summary'){const summary=summarizeEvidence(args.report);return {ok:summary.valid,summary};}
    if(args.report!==undefined||(args.binding!==undefined&&args.action!=='add'))return {ok:false,error:'report 只用于 summary，binding 只用于 add'};
    if (args.action==='wait' && !Number.isFinite(Date.parse(args.checkAt))) return {ok:false,error:'检查 checkAt 时间'};
    if (['add','requirement','signoff'].includes(args.action) && !args.authorization?.trim()) return {ok:false,error:'按实际授权填写 authorization'};
    if (args.detail && !['active','full'].includes(args.detail))return {ok:false,error:'detail 仅支持 active 或 full'};
    try {
      if(args.action==='board'){
        const result=await inspect(owner,args);
        if(result.ok&&args.detail!=='full')compactBoard(result);
        return withIssue(owner,result);
      }
      if(args.action==='ackJob'){
        if(['project','goal','version','id','attempt','evidence'].some(k=>!args[k]?.trim()))return {ok:false,error:'ackJob 必填 project、goal、version、id、attempt、evidence，原执行有 bashId 时也须填写；请从原记录核对填写'};
        const ack=await control.jobs.ack(owner,args);if(!ack.ok)return ack;
        const pending=await inspect(owner);return {...ack,...(pending.ok?pendingHints(pending,args):{refreshRequired:true})};
      }
      const guard=await control.guard(owner,args);
      if(guard&&!guard.startResult)return guard;
      let result=guard?.startResult??await (args.action==='add'?entry.explicit(owner,args):ledger(owner,args));
      if(!result.ok)return withIssue(owner,result);
      if(args.action==='cancel')await handoff.revoke(owner);
      if(args.action==='plan'||args.action==='close')return {ok:true,plan:pick(result.plan,['project','goal','version','closed']),...writeHints(result,args)};
      if(args.action==='requirement'||args.action==='signoff')return result;
      if(result.ok)desktop.after(owner,args);
      if(result.ok && args.action==='start'){
        const notice=await tracker.started(owner,{project:args.project,goal:args.goal,...result.item});
        if(notice?.ok&&notice.item)result=notice;
      }
      if(args.action==='status')return withIssue(owner,concise(result,args));
      const receipt=concise(result,args);
      if(['done','reconcile','cancel','wait','block','reassign','route','routeDesign','phase','ackJob'].includes(args.action)){
        const next=await inspect(owner);
        if(next.ok){delete receipt.otherPending;Object.assign(receipt,pendingHints(next,args));}
        else receipt.refreshRequired=true;
      }
      return receipt;
    }catch {count.errors++;return {ok:false,error:'持久化读写异常，请核实记录，勿重复派发'};}
  };
  const subscriptions=[
    context.events.on('chat.message.willSend',async input=>{try{await handoff.onUser(input,entry.message)}catch{count.errors++}}),
    context.events.on('chat.message.didReceive',async({threadId,response})=>{
      if(disposed||!isMain({threadId})||['tool-calls','tool_calls'].includes(response?.finishReason))return;
      try{await entry.finish(threadId);await review.record(threadId,response?.content);await handoff.recover(threadId)}catch{count.errors++}
      if(!disposed)setTimeout(()=>{if(!disposed)handoff.tick().catch(()=>{})},800);
    }),
    context.events.on('chat.system.transform',transform),
    context.events.on('tool.willExecute',before),
    context.events.on('tool.onError',async event=>{
      if(disposed||!isMain(event.context))return;
      try{
        if(event.tool==='Bash')await control.jobs.after({...event,result:{status:'unknown',timedOut:true}});
        if(event.tool==='BashOutput')await control.jobs.after({...event,result:{status:'unknown',queryError:true}});
        if(event.tool==='TaskOutput'&&typeof event.args?.task_id==='string'){
          const owner=event.context.threadId,state=await ledger(owner,{action:'status'});
          const matches=state.items?.filter(i=>['RUNNING','WAITING'].includes(i.status)&&i.instance===event.args.task_id&&!i.attemptInvalidated&&i.attempts?.some(a=>a.trustedBinding===true&&a.attempt===i.attempt&&a.version===i.version&&a.instance===i.instance))??[];
          if(matches.length===1){const {project,goal,id,version,attempt}=matches[0];await ledger(owner,{action:'unknown',project,goal,id,version,attempt,reason:'task_output_error',next:'核实原任务执行状态'});}
        }
        if(['Bash','BashOutput','TaskOutput'].includes(event.tool))await handoff.trigger(event.context.threadId);
      }catch{count.errors++;}
    }),
    context.events.on('tool.didExecute',async(event,out)=>{
      if(disposed||!isMain(event.context))return;
      // An in-flight turn may retain the pre-reload tool closure. Only recover an
      // explicit no-I/O rejection using this generation's unconsumed, host-bound args.
      if(out&&[toolName,'alma-flow.work'].includes(event.tool)&&event.result?.ok===false&&
         event.result.error==='缺少主线程执行上下文或已停用，未读写记录'&&
         invocation.get(event.args)===event.context.threadId){
        out.result=await execute(event.args);return;
      }
      try{const e=await entry.promote(event);await afterTask(e);await entry.feedback(e,out);if(['Task','TaskOutput','Bash','BashOutput',toolName,'alma-flow.work'].includes(event.tool)&&!([toolName,'alma-flow.work'].includes(event.tool)&&event.args?.action==='board'))await handoff.trigger(event.context.threadId)}catch{count.errors++}
    }),
    context.events.on('chat.subagent.didComplete',async event=>{if(!disposed)try{await tracker.finish(event);await desktop.onReply(event);if(isMain({threadId:event.threadId}))await handoff.trigger(event.threadId);}catch{count.errors++;}}),
    context.tools.register('work',{
      description:'主控台账。变更带 project/goal/id/version。board 查就绪与待核，status 查状态，detail=full 查历史/权限/写域。otherPending 表示其他目标有待办，查全局 board。add(role,stage,next,authorization)，claim 返回 attempt，start(instance)，done(attempt,evidence)先核后继。plan(ids,terminalIds,authorization)，close(evidence)。route(attempt,decision,evidence,authorization)用 link+sourceId、blocked+role/reason/next/checkAt 或 terminal+reason（设计限 scope=design-only）。wait(reason,next,checkAt)，block/unknown(reason,next)，reconcile 另带 evidence。reassign(role,reason,authorization)已认领带 attempt。stages(ids,authorization)，phase(stage,bashId,attempt,evidence)，ackJob(project,goal,version,id,attempt,evidence)有 bashId 必填。requirement(title,criteria,depends,authorization)改版带 previousVersion，signoff(qaId,attempt,evidence,authorization)。portfolio(project,goal,op)的 define 用 uid/module/title/revision/checks/authorization，scope 用 ids/label/evidence，deliver 要凭据。preview 只读，import/offer/accept 须本人确认。禁止密钥和正文。',
      parameters,execute
    }),
    context.commands.register('health',()=>({version:'3.5.0',...count})),
    context.commands.register('trigger',()=>({ok:false,status:'blocked',reason:'main_thread_context_required',message:'需要主线程上下文'}))
  ];
  subscriptions.push(mountSetup(context));
  const desktop=makeDesktop({context,store,ledger,getAutonomy:handoff.status,subscriptions,count,wakeAdapter:context.flowWakeAdapter});
  try{count.entry=desktop.mount()}catch{count.entry=false;count.errors++;}
  return {dispose(){
    if(disposed)return;
    disposed=true;handoff.dispose();entry.dispose();control.dispose();rejected.clear();desktop.dispose();tracker.clear();
    for(const r of reminders.values())r.dispose();
    reminders.clear();
    for(const s of subscriptions.reverse())s?.dispose?.();
  }};
}
