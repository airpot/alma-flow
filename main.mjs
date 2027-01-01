import {createBusinessVerifier} from './business-auth.mjs?v=3.4.0';
import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { mountSetup } from './setup/wizard.mjs?v=3.4.0';
import {createReview} from './review.mjs?v=3.4.0';
import {schedule} from './schedule.mjs?v=3.4.0';
import {isAuto} from './transitions.mjs?v=3.4.0';
import {createHandoff} from './handoff.mjs?v=3.4.0';
import {createEntry} from './entry.mjs?v=3.4.0';
import {supervisor} from './supervisor.mjs?v=3.4.0';
import { createLedger } from './ledger.mjs?v=3.4.0';
import { routeContext, summarizeEvidence } from './context.mjs?v=3.4.0';
import { recoverOutput } from './relay.mjs?v=3.4.0';
import { createReminder } from './reminder.mjs?v=3.4.0';
import { makeDesktop, panelFields, panelActions } from './desktop.mjs?v=3.4.0';

const marker = '[Alma flow v3.4]';
const toolName = 'plugin--alma-flow--work';
const rules = `${marker} 仅用于软件开发协作，沿用用户授权、项目规则和原有角色分工。以下细化初步需求入口。只讨论、审阅、写文档或做原型时止于用户目标，不自行实施。小修从简。
明确持续开发至交付时，首个动作使用 ToolSearch 查找 plugin--alma-flow--work 并调用 board。若已有 intake，就派 Task(agent_id=project-manager) 盘点；不要重新建目标。自动计划会登记子任务和后台命令，核对返回的 flow 与 board 逐项验收，按独立写入范围在同一轮并发派 developer，测试完成回读后再 close。遇到 intake_required 或 Write/Edit 被拦截，先完成统筹，不绕过。自动接续提醒不扩大原授权。不要用文字承诺代替执行。本人消息是否改变目标由你按语义理解：只有明确叫停、暂停接续、撤回授权或转入无关新目标时，调用 work action=stopContinuation；询问进度、抱怨并行不足或关心卡住都属于原目标，立即继续并补足并行。并行度硬要求：回复前盘点在途与未完成任务；有互不依赖且写范围/资源不冲突的就同轮一次性补满并行 Task（共享资源仅该动作排队），不得等催或只报队列；确无可并行且已有在途才简短报阻塞。
强制每一步有去向。成功先核实原件，再登记后继并以 depends 关联前项，随后 done 立即派出就绪项。设计后须接实施，开发后接独立验收，验收后交付或返工。确有阻塞用 route decision=blocked 带 role、reason、next、checkAt 和证据与授权。明确授权的最后一步使用 terminalIds。不能无条件把所有步骤设为终点。
每次任务返回先查 board.reviewQueue。收到后台通知只代表待取证，先用原编号核对 TaskOutput、BashOutput 或等价原件，再 done、ackJob。多阶段长命令在启动前用 stages 列出 ids，每个阶段用 phase 记录独立证据。不要重复推送、提交或合并。已明确可做的下一项立即派发，不等待整批完成。
新功能、跨文件、架构及多角色任务由主对话先派 project-manager 盘点已有成果、选入口和列出全部独立可派项。初步想法先交 product-manager 负责详细 PRD 正文、版本和修订。G1 核实用户、问题、范围与业务依据，区分事实和假设。并行调查，关键取舍在授权内交 product-leader，只有必要的业务决定才找用户。G2 由 product-designer 和 qa-delivery 独立评审可行性和可验证性，退回原作者修订复核。按需并行交互原型与技术设计，由 product-designer 整合定稿。G3 由统筹逐范围核对 PRD、设计、验收样例、风险、基线、分支、工作树和写入边界，主对话核实授权后派 developer，自测后交独立 QA 对实际版本验收。复用有效证据，已完成阶段不重做。
跨模型交叉验收（developer 为 gpt-6.1-terra、qa-delivery 为 deepseek-v4.1-flash 时适用）：自测不能代替验收。普通开发由 qa-delivery 新实例独立验收，主控核实原件。核心业务计算、数据权限、数据库变更、并发、迁移、状态恢复及生产发布，另派未参与实施的 gpt-6.2-sol 高推理角色新实例只读独立复核。两方先各自根据同版需求、验收条件和候选制定检查并取证，不提供彼此结论，随后对照开发自测及未覆盖项。不得改受测代码。核对实际模型、版本和双方原件，缺任一证据或分歧未解决不得签收，返工后同版再验；交付另核授权。
产品需求按项目分配稳定编号，先查 portfolio list 复用原编号。标题用业务能力名称，排版和操作细节归验收条件，缺陷关联原需求，咨询和内部任务不计。用 requirement 登记同目标独立验收条件和必需实施项 depends，再用 portfolio define 将条件归入模块与需求。核实同版独立 QA 原件逐条通过后才 signoff，变更须复验。范围未确认不报百分比，交付另核授权终点和凭据。导入须本人确认。
持续执行：登记首项后用 plan(ids,terminalIds,authorization)列明全部工作，逐项 add，优先并行派发独立 ready，按 depends 连接产品裁定与实施准备。缺资料、等待授权及共享资源只阻塞对应项。新角色使用真实 agent_id，自己执行用 main。误登记在派单前用 reassign 更正后重新认领。禁止删除 flow-attempt 标记绕过校验，不得手填虚假实例。长命令单独登记 main 并启动，将 flow-attempt=本次认领编号 放在 Bash 的 description 第一行，使用原生后台，不用 nohup 脱管。根据 board 的 jobs 和 relay.waitMs 回收，核实原始退出和远端结果后 ackJob。不能把超时、无返回码或未核验 CI 当成功。轮末先查 board，完成 close 前核查清单、后继及签收。收到新的问题后答复并继续已授权的独立工作。
工作台仅用于可视化。派单、回收、status、board、overview 均无需连接工作台。Task 被钩子取消时先查当前主对话的 board 或 status，核对 dispatchIssue、认领编号、角色和原执行实例。没有对应诊断时原因未明，禁止据此要求配对、伪造认领或盲目重派。
仅主对话正式派单。授权多步开发先查 ${toolName} 的 status，保留项目原台账。先 add、claim，Task 的 prompt 首行写 flow-attempt=实际认领编号，带可读原件。不同工作项使用新实例，只有原工作项可 resume 已登记的旧实例。若回执后仍为 CLAIMED 或 DISPATCHED，先核对角色、版本和真实 taskId，只有已派发且宿主可核实才补 start。身份缺失回项目台账单主控。查进度用 board。关键交接用 checkpoint，未决写入用 unknown。版本变更后核对授权再 authorize。每次回执、失败、解锁或到期核对 next，及时并行派出授权内的独立 ready 项。check 必须取原件核实再 done。长短分开，指定回收人，有独立工作时长任务用后台执行。等待前先处理 ready/check，board 的 relay.waitMs 是本轮原生 TaskOutput/BashOutput 阻塞等待建议上限，超时复查其他任务，禁止只等最慢一项。等待不代表停工。进度问询后继续。缺陷回开发，业务回需求，设计回设计，环境另派。中断先查原进程和目标，未知不得重放，暂停取消优先。分别核实推送、PR、合并与上线授权和结果。
只在核实服务会话、主机及工作树归属后使用辅助上下文工具。否则原生读取并限制输出。大日志在目标环境按类别汇总，summary 只接收脱敏计数和引用。按项目写入授权将通过评审的需求、设计、决定和验收原文归档到项目已有文档位置，保留版本、来源和实测文件指纹；无依据不编造、只读任务不写。接手先核实旧主控及工作树，不抢占。交接直传关键约束，QA 另核原件、候选与未覆盖项。开发进度优先由用户点击状态栏和「连接当前对话」。仅当用户明确提供当前窗口编号请求手动连接开发进度时调用 work connect(view)。看历史用 overview，操作申请用 requests，必须经主控核实用户意图和原实例。移交和导入必须由用户本人确认，禁止自行发送确认句。`;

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
  title:'需求短标题', criteria:'可核验的简短验收条件', qaId:'同目标同版的独立验收工作项 ID', previousVersion:'修订需求时核对旧版',
  project:'项目稳定标识，与 goal 一起提供', goal:'本次目标 ID', id:'唯一阶段工作项 ID',
  stage:'需求、评审、设计、实施、验收或具体交付步骤', role:'责任角色 ID',
  version:'当前需求/设计/验收/候选复合版本，revise 传新版本', next:'下一动作和回收条件',
  resource:'本项目内互斥资源名，不替代真实仓库锁', attempt:'claim 返回的尝试标识',
  instance:'宿主返回的任务或进程标识', evidence:'已核对的非敏感证据引用',
  reason:'原因，reconcile 仅用 not_started/running/done/failed', checkAt:'下次检查时间 ISO 8601', authorization:'授权范围或明确恢复依据'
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
  detail:{type:'string',enum:['active','full'],description:'status 默认 active 仅未结项，full 包含历史和每次尝试。可用 project、goal、id 定位。'},
  ...Object.fromEntries(Object.entries(fields).map(([k,description])=>[k,{type:'string',description}]))
}};

function concise(result, args) {
  if(!result.ok) return result;
  const brief = ({attempts, ...item})=>item;
  if(args.action!=='status') return {ok:true,item:{project:args.project,goal:args.goal,...brief(result.item)},next:result.next,...(result.duplicate?{duplicate:true}:{})};
  const scoped = x=> !args.id || x.id===args.id;
  const next=result.next.filter(scoped);
  const rows=result.items.filter(scoped);
  if(args.detail==='full') return {ok:true,items:rows,next,...(result.requirements?.length&&!args.id?{requirements:result.requirements}:{})};
  const items=rows.filter(i=>args.id || (i.status!=='DONE' && (i.status!=='CANCELLED'||i.needsCheck))).map(brief);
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
    const autonomy=grant?{used:grant.used,limit:grant.limit,expiresAt:grant.expiresAt,reason:grant.reason,pending:!!grant.pending}:null;
    const dispatch=schedule(state,{grant:grant?{...current,owner}:null});
    const preview=await review.project(owner,state,grant,scope);
    preview.ready=preview.ready.filter(r=>{const item=state.items.find(i=>i.id===r.id&&i.project===r.project&&i.goal===r.goal);return !item?.businessId||state.businessSnapshot?.ready?.some(x=>x.id===r.id&&x.project===r.project&&x.goal===r.goal&&x.version===r.version)});
    for(const r of result.rows){const j=relevantJobs.find(x=>x.project===r.project&&x.goal===r.goal&&x.id===r.id&&x.attempt===r.attempt);if(j&&j.status!=='running'&&!['PAUSED','CANCELLED'].includes(r.status)){r.kind='check';r.diagnostic='job_'+j.status;r.pendingCheck=true}}
    if(preview.reviewQueue.length)result.relay.waitMs=0;
    return {...result,...(state.businessSnapshot?.reason?{businessReason:state.businessSnapshot.reason}:{}),transitions:state.transitions??[],designQueue:state.designQueue??[],continuity,jobs,plans,autonomy,dispatchPlan:dispatch.dispatchPlan,dispatchFault:dispatch.dispatchFault,entry:await entry.describe(owner,state),...preview};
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
    out.systemPrompt=input.systemPrompt+'\n\n'+rules;
    count.prompts++;
    if (!input.threadId) return;
    try {
      const state=await ledger(input.threadId,{action:'status'});
      if(!state.ok)throw new Error('ledger unavailable');
      reschedule(input.threadId,state);
      const tracked=await entry.describe(input.threadId,state);
      const grant=await handoff.status(input.threadId);
      if(grant&&!grant.reason)out.systemPrompt+='\n本目标已授权有界自动接续。现在主动工作，先查 board 并派出统筹，独立任务真正并发派发。先核对已完成子任务再 done，不得重复原操作。有明确阻塞请登记，完成后核对最终 close。';
      if(tracked)out.systemPrompt+='\n'+(tracked.interrupted?'本线程有未收口断点，核实原进程及回执，暂停和用户新指令优先。':'已识别开发接手任务。')+tracked.next;
      if(state.jobs?.length||state.plans?.some(p=>!p.closed))out.systemPrompt+='\n本线程仍有未收口计划或命令，请先查 board 核对剩余工作。';
      if(state.next.length){
        const counts=Object.create(null);
        for(const row of state.next)counts[row.kind]=(counts[row.kind]??0)+1;
        out.systemPrompt+=`\n本线程开发台账：待核查 ${counts.check??0}、可派 ${counts.ready??0}、在途 ${counts.inflight??0}、等待 ${counts.waiting??0}、阻塞或暂停 ${counts.blocked??0}。仅当用户任务相关时查 status。check 先取原件，核对 attempt、版本和真实结果，禁止据通知直接放行或重派。暂停和取消优先。`;
      }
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
      if(args.action==='board')return withIssue(owner,await inspect(owner,args));
      if(args.action==='ackJob'){
        if(['project','goal','version','id','attempt','evidence'].some(k=>!args[k]?.trim()))return {ok:false,error:'ackJob 必填 project、goal、version、id、attempt、evidence，原执行有 bashId 时也须填写；请从原记录核对填写'};
        const ack=await control.jobs.ack(owner,args);if(!ack.ok)return ack;
        const pending=await inspect(owner);return {...ack,reviewQueue:pending.reviewQueue,ready:pending.ready};
      }
      const guard=await control.guard(owner,args);
      if(guard&&!guard.startResult)return guard;
      let result=guard?.startResult??await (args.action==='add'?entry.explicit(owner,args):ledger(owner,args));
      if(!result.ok)return withIssue(owner,result);
      if(['pause','cancel'].includes(args.action))await handoff.revoke(owner);
      if(args.action==='plan'||args.action==='close')return {...result,continuity:(await inspect(owner,args)).continuity};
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
        if(next.ok){receipt.continuity=next.continuity;receipt.jobs=next.jobs;receipt.reviewQueue=next.reviewQueue;receipt.ready=next.ready;receipt.transitions=next.transitions;}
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
      description:'主对话台账。每一步 done 前必须有有效后继或明确终点。route 按原项及 attempt，decision=link 另给 sourceId 指向真实后继；blocked 给 role、reason、next、checkAt；terminal 给 reason，设计仅限 scope=design-only。均须 evidence 和 authorization。board 返回 reviewQueue、ready、diagnostics 和 nextCheckAt。主控分阶段命令在启动前按认领用 stages 传 ids 与 authorization，phase 带 stage、bashId、attempt、evidence 逐项核实。首项 add 后 plan 带 ids、terminalIds、authorization，close 带 evidence。主控 role=main，只能用当前线程 ID 启动。子智能体由宿主回执绑定，不能手填。reassign 带新 role、reason、authorization，已认领须附 attempt。长命令按 description 首行绑定，ackJob 必填 project、goal、version、id、attempt、evidence，原执行有 bashId 时也须填写。派单与台账查询无需面板配对。Task 被取消可查 board/status 的 dispatchIssue（本线程最近五分钟内的拒因）。portfolio 必填 project、goal、op。list 查产品清单，define 带 uid/module/title/revision/checks（同目标验收条件 id 与 label）及 authorization；scope 需已确认 ids、label、evidence；deliver 另需实际凭据。preview/import 使用 plan，真实导入须本人确认。requirement 以 project/goal/id/version、title、criteria、depends 和 authorization 登记独立需求，改版带 previousVersion。签收 signoff 另带 qaId、QA attempt、evidence 和 authorization。connect 用本人提供的窗口编号 view 配对。overview 查本线程历史。requests 查申请。project 按项目汇总。preview 只读检查 manifest；import、offer、accept 需用户本人另行确认。arm 需可信费用上限。board 返回本线程优先级、待核查及原生等待建议 relay.waitMs；status 默认活动项，detail=full 含历史；summary 仅归纳脱敏报告。变更带 project/goal/id/version。add 需 role/stage/next/authorization，按依赖顺序登记。claim 后标记派单，start 带 instance，执行回执带 attempt。checkpoint 可带 next 和短证据。done 需 evidence。wait 需 reason/next/checkAt，unknown 或 block 需 reason/next，reconcile 需 reason/evidence/next。版本变更后复核再 authorize。禁止保存密钥与正文。',
      parameters,execute
    }),
    context.commands.register('health',()=>({version:'3.4.0',...count})),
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
