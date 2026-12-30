import { mkdir, open, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createLedger } from './ledger.mjs?v=2.6.0';
import { routeContext, summarizeEvidence } from './context.mjs?v=2.4.0';
import { recoverOutput } from './relay.mjs?v=2.4.0';
import { createReminder } from './reminder.mjs?v=2.4.0';
import { makeDesktop, panelFields, panelActions } from './desktop.mjs?v=2.6.0-dispatch1';
import { mountSetup } from './setup/wizard.mjs?v=3.0.0';

const marker = '[Alma flow v3.0]';
const toolName = 'plugin--alma-flow-v2--work';
const rules = `${marker} 仅用于软件开发协作，沿用用户授权、项目规则和原有角色分工。以下细化初步需求入口。只讨论、审阅、写文档或做原型时止于用户目标，不自行实施。小修从简。
仅在软件开发协作中使用团队。缺少工作角色时，提示用户从工具栏「设置与维护」初始化，不冒用角色。正式分阶段规划和阶段验收仅在用户明确要求时使用 planner 与 evaluator。按任务需要选用 flow 系列技能。
新功能、跨文件、架构及多角色任务由主对话先派 project-manager 盘点已有成果、选入口和列出全部独立可派项。初步想法先交 product-manager 负责详细 PRD 正文、版本和修订。G1 核实用户、问题、范围与业务依据，区分事实和假设。并行调查，关键取舍在授权内交 product-leader，只有必要的业务决定才找用户。G2 由 product-designer 和 qa-delivery 独立评审可行性和可验证性，退回原作者修订复核。按需并行交互原型与技术设计，由 product-designer 整合定稿。G3 由统筹逐范围核对 PRD、设计、验收样例、风险、基线、分支、工作树和写入边界，主对话核实授权后派 developer，自测后交独立 QA 对实际版本验收。复用有效证据，已完成阶段不重做。
跨模型交叉验收（developer 为 gpt-6.1-terra、qa-delivery 为 deepseek-v4.1-flash 时适用）：自测不能代替验收。普通开发由 qa-delivery 新实例独立验收，主控核实原件。核心业务计算、数据权限、数据库变更、并发、迁移、状态恢复及生产发布，另派未参与实施的 gpt-6.2-sol 高推理角色新实例只读独立复核。两方先各自根据同版需求、验收条件和候选制定检查并取证，不提供彼此结论，随后对照开发自测及未覆盖项。不得改受测代码。核对实际模型、版本和双方原件，缺任一证据或分歧未解决不得签收，返工后同版再验；交付另核授权。
产品需求按项目分配稳定编号，先查 portfolio list 复用原编号。标题用业务能力名称，排版和操作细节归验收条件，缺陷关联原需求，咨询和内部任务不计。用 requirement 登记同目标独立验收条件和必需实施项 depends，再用 portfolio define 将条件归入模块与需求。核实同版独立 QA 原件逐条通过后才 signoff，变更须复验。范围未确认不报百分比，交付另核授权终点和凭据。导入须本人确认。
工作台仅用于可视化。派单、回收、status、board、overview 均无需连接工作台。Task 被钩子取消时先查当前主对话的 board 或 status，核对 dispatchIssue、认领编号、角色和原执行实例。没有对应诊断时原因未明，禁止据此要求配对、伪造认领或盲目重派。
仅主对话正式派单。授权多步开发先查 ${toolName} 的 status，保留项目原台账。先 add、claim，Task 的 prompt 首行写 flow-attempt=实际认领编号，带可读原件。不同工作项使用新实例，只有原工作项可 resume 已登记的旧实例。若回执后仍为 CLAIMED 或 DISPATCHED，先核对角色、版本和真实 taskId，再补 start。身份缺失回项目台账单主控。查进度用 board。关键交接用 checkpoint，未决写入用 unknown。版本变更后核对授权再 authorize。每次回执、失败、解锁或到期核对 next，及时并行派出授权内的独立 ready 项。check 必须取原件核实再 done。长短分开，指定回收人，有独立工作时长任务用后台执行。等待前先处理 ready/check，board 的 relay.waitMs 是本轮原生 TaskOutput/BashOutput 阻塞等待建议上限，超时复查其他任务，禁止只等最慢一项。等待不代表停工。进度问询后继续。缺陷回开发，业务回需求，设计回设计，环境另派。中断先查原进程和目标，未知不得重放，暂停取消优先。分别核实推送、PR、合并与上线授权和结果。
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
const actions = [...panelActions,'requirement','signoff','status','board','summary','add','authorize','claim','start','checkpoint','done','wait','block','pause','resume','cancel','unknown','reconcile','revise','unlock'];
const integer={type:'integer',minimum:0}, flag={type:'boolean'};
const parameters = {type:'object',additionalProperties:false,required:['action'],properties:{
  ...panelFields,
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
    const running=state.items.filter(i=>i.status==='RUNNING' && i.instance===taskId);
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
    const match=fresh.items?.find(i=>i.status==='RUNNING' && i.instance===taskId && attempts.includes(i.attempt));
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
    return {...n,next:n.action,status:i.status,version:i.version,instance:i.instance,attempt:i.attempt,
      binding:i.binding??null,resource:i.resource,depends:i.depends,holdsResource:i.holdsResource,
      progressAt:i.updatedAt,checkpointAt:a?.checkpointAt??null,dispatchObservedAt:a?.dispatchedAt??null,
      receiptObservedAt:a?.observedAt??a?.receiptAt??null,actualStart:a?.actualStart??null,
      actualEnd:a?.actualEnd??null,actualSource:a?.actualSource??null,cost:null,
      pendingCheck:!!i.needsCheck||n.kind==='check'||['DISPATCHED','CLAIMED'].includes(i.status)};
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
  const rawLedger=createLedger({...store,exclusive:run=>store.exclusive(()=>disposed?{ok:false,error:'插件已停用'}:run())});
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
  const tracker=completionTracker(ledger,count);
  const afterTask=async event=>{
    const {tool,args,result,context:ctx}=event;
    if(!disposed&&tool==='TaskOutput'&&isMain(ctx)){
      try {const r=await recoverOutput(event,ledger);if(r?.marked){count.recovered++;count.notices++;}}
      catch {count.errors++;}
      return;
    }
    if(disposed||tool!=='Task'||!isMain(ctx))return;
    const attempt=attemptOf(args);
    const instance=result?.taskId;
    if(!attempt||!args.agent_id||typeof instance!=='string'||!instance||!['running','completed','failed'].includes(result.status))return;
    const owner=ctx.threadId, state=await ledger(owner,{action:'status'});
    if(!state.ok){count.errors++;return;}
    const item=state.items.find(i=>['CLAIMED','DISPATCHED'].includes(i.status) && i.attempt===attempt && i.role===args.agent_id);
    if(!item||!receiptMatches(result,item)||disposed)return;
    if([result.threadId,result.parent?.threadId,result.parentThreadId].some(v=>v!==undefined&&v!==owner))return;
    if(args.resume && (args.resume!==instance || !canResume(item,instance)))return;
    if(!args.resume && state.items.some(x=>x.instance===instance || x.attempts?.some(a=>a.instance===instance)))return;
    const {id,project,goal,version}=item;
    const timing=hostTiming(result,args,item);
    const start=await ledger(owner,{action:'start',project,goal,id,version,attempt,instance,...(timing?{timing}:{})});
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
    if(input.tool==='Task'){
      const task=out.args??input.args;
      if(typeof task?.prompt!=='string'||!task.prompt.startsWith('flow-attempt='))return;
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
        if(item.role!==task.agent_id)return deny('role_mismatch','agent_id 与认领角色不一致，请核对原工作项。');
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
    if (disposed||![toolName,'alma-flow-v2.work'].includes(input.tool)||!isMain(ctx)) return;
    const args={...(out?.args??input.args)};
    invocation.set(args,ctx.threadId);out.args=args;count.bindings++;
  };
  const execute=async args=>{
    const owner=invocation.get(args);invocation.delete(args);
    if(disposed||!owner) return {ok:false,error:'缺少主线程执行上下文或已停用，未读写记录'};
    count.calls++;
    if(Object.keys(args).some(k=>!Object.hasOwn(parameters.properties,k)))return {ok:false,error:'未知字段'};
    if(panelActions.includes(args.action)){
      try{return await desktop.action(owner,args)}catch{count.errors++;return {ok:false,error:'操作未确认，请核对查询参数、目标归属和台账状态。派单无需连接工作台。'}}
    }
    if (!actions.includes(args.action) || Object.entries(args).some(([k,v])=>!['binding','report','depends'].includes(k) && typeof v!=='string')) return {ok:false,error:'检查操作及字段类型'};
    if(args.action==='summary'){const summary=summarizeEvidence(args.report);return {ok:summary.valid,summary};}
    if(args.report!==undefined||(args.binding!==undefined&&args.action!=='add'))return {ok:false,error:'report 只用于 summary，binding 只用于 add'};
    if (args.action==='wait' && !Number.isFinite(Date.parse(args.checkAt))) return {ok:false,error:'检查 checkAt 时间'};
    if (['add','requirement','signoff'].includes(args.action) && !args.authorization?.trim()) return {ok:false,error:'按实际授权填写 authorization'};
    if (args.detail && !['active','full'].includes(args.detail))return {ok:false,error:'detail 仅支持 active 或 full'};
    try {
      if(args.action==='board')return withIssue(owner,board(await ledger(owner,{...args,action:'status'}),args));
      let result=await ledger(owner,args);
      if(args.action==='requirement'||args.action==='signoff')return result;
      if(result.ok)desktop.after(owner,args);
      if(result.ok && args.action==='start'){
        const notice=await tracker.started(owner,{project:args.project,goal:args.goal,...result.item});
        if(notice?.ok)result=notice;
      }
      return args.action==='status'?withIssue(owner,concise(result,args)):concise(result,args);
    }catch {count.errors++;return {ok:false,error:'持久化读写异常，请核实记录，勿重复派发'};}
  };
  const subscriptions=[
    context.events.on('chat.system.transform',transform),
    context.events.on('tool.willExecute',before),
    context.events.on('tool.didExecute',afterTask),
    context.events.on('chat.subagent.didComplete',async event=>{if(!disposed)try{await tracker.finish(event);await desktop.onReply(event);}catch{count.errors++;}}),
    context.tools.register('work',{
      description:'主对话台账。派单与台账查询无需面板配对。Task 被取消可查 board/status 的 dispatchIssue（本线程最近五分钟内的拒因）。portfolio 必填 project、goal、op。list 查产品清单，define 带 uid/module/title/revision/checks（同目标验收条件 id 与 label）及 authorization；scope 需已确认 ids、label、evidence；deliver 另需实际凭据。preview/import 使用 plan，真实导入须本人确认。requirement 以 project/goal/id/version、title、criteria、depends 和 authorization 登记独立需求，改版带 previousVersion。签收 signoff 另带 qaId、QA attempt、evidence 和 authorization。connect 用本人提供的窗口编号 view 配对。overview 查本线程历史。requests 查申请。project 按项目汇总。preview 只读检查 manifest；import、offer、accept 需用户本人另行确认。arm 需可信费用上限。board 返回本线程优先级、待核查及原生等待建议 relay.waitMs；status 默认活动项，detail=full 含历史；summary 仅归纳脱敏报告。变更带 project/goal/id/version。add 需 role/stage/next/authorization，按依赖顺序登记。claim 后标记派单，start 带 instance，执行回执带 attempt。checkpoint 可带 next 和短证据。done 需 evidence。wait 需 reason/next/checkAt，unknown 或 block 需 reason/next，reconcile 需 reason/evidence/next。版本变更后复核再 authorize。禁止保存密钥与正文。',
      parameters,execute
    }),
    context.commands.register('health',()=>({version:'3.0.0',...count}))
  ];
  subscriptions.push(mountSetup(context));
  const desktop=makeDesktop({context,store,ledger,subscriptions,count,wakeAdapter:context.flowWakeAdapter});
  try{count.entry=desktop.mount()}catch{count.entry=false;count.errors++;}
  return {dispose(){
    if(disposed)return;
    disposed=true;rejected.clear();desktop.dispose();tracker.clear();
    for(const r of reminders.values())r.dispose();
    reminders.clear();
    for(const s of subscriptions.reverse())s?.dispose?.();
  }};
}
