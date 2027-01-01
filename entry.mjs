import {createHash,randomUUID} from 'node:crypto';

const development=new Set(['project-manager','product-designer','product-leader','developer','qa-delivery']);
const main=c=>typeof c?.threadId==='string'&&!!c.threadId.trim()&&c.threadId!=='cli'&&
  (c.sessionId===undefined||typeof c.sessionId==='string'&&!c.sessionId.startsWith('subagent:'));
const hash=s=>createHash('sha256').update(s).digest('hex').slice(0,16);
const scope=(a,b)=>a.project===b.project&&a.goal===b.goal;
const key=id=>'entry:'+id;
const guide='查 board，按 board 处理；无未完成事项即可收尾。';
const automatic=s=>s.plans?.find(p=>p.automatic&&!p.closed);
const active=i=>!['DONE','CANCELLED'].includes(i.status)||i.needsCheck||i.holdsResource;
const manual=s=>s.plans?.some(p=>!p.automatic&&!p.closed)||s.items.some(i=>active(i)&&!s.plans?.some(p=>p.automatic&&!p.closed&&scope(p,i)));
const blocked=s=>s.items.some(i=>['PAUSED','UNKNOWN'].includes(i.status)||i.needsCheck);
const continuation='核对原件，登记并行后继，全部验收后收口';
const messageText=raw=>typeof raw==='string'?raw.split(/\[Message sent-at:[^\]]+\]/).at(-1).trim():'';
const multi=raw=>{
  const t=messageText(raw);
  return /(?:并行|并发).{0,40}(?:开发|实现|修复|功能|任务)|(?:开发|实现|修复).{0,40}(?:并行|并发)|(?:多个|多项|多個|[2-9]|[1-9]\d+|[两二三四五六七八九十]+)\s*(?:个|项|条)?\s*(?:小型|独立)?(?:开发)?(?:任务|功能|模块|项目|需求|缺陷)|(?:接手|接管|接了).{0,40}(?:整批|全部|全面|所有|未完成|待办|剩余)/i.test(t);
};
const intakeComplete=i=>{
  const a=i?.attempts?.find(x=>x.attempt===i.attempt);
  return i?.role==='project-manager'&&i.id==='intake'&&!i.attemptInvalidated&&!i.needsCheck&&
    ['RUNNING','WAITING','DONE'].includes(i.status)&&!!i.instance&&a?.trustedBinding===true&&
    !!a.dispatchedAt&&a.version===i.version&&a.instance===i.instance&&
    (i.status==='DONE'&&!!i.evidence||i.observed?.reason==='succeeded'&&i.observed.attempt===i.attempt&&i.observed.instance===i.instance);
};

// Only the user's current message can introduce an intent. Never persist its text.
function intent(raw){
  if(typeof raw!=='string')return 'none';
  const t=messageText(raw);
  if(!t||t.startsWith('[Flow 自动接续]')||t.includes('<system-reminder>'))return 'none';
  if(/^(?:请|先)?(?:暂停|停止|别再|不用继续|不要继续|取消开发|stop\b|pause\b)/i.test(t))return 'pause';
  if(/^(?:请|请你|帮我)?(?:只读|仅查|只查|只看|讨论|解释|翻译|分析一下|请问|问一下|如何|怎么)|不要(?:执行|开发|修改|动手)|先不(?:改|做)|仅(?:讨论|分析|检查)|(?:怎么|如何).{0,40}[？?]$/i.test(t))return 'skip';
  if(/(?:接手|接管|接了|认领|待办|未完成|剩余|并行|项目|开发|代码|修正|实现|功能|仓库|分支|批次|任务|修复).{0,60}(?:推进|执行|开发|实现|开工|交付|修复|改完|做完|完成|修正|验收)|(?:实现|开发|修复|构建|重构|推进|接手|完成).{0,50}(?:项目|程序|软件|代码|模块|功能|任务|待办|缺陷|插件|应用|接口|网站|批次|组件|测试|工具)|\b(?:implement|build|fix|refactor|take over)\b.{0,80}\b(?:app|code|tasks?|project|bugs?|feature|tests?|module|repository)\b/i.test(t))return 'start';
  if(/^(?:继续|推进|恢复开发|继续推进|开工|resume|continue)[。！!\s]*$/i.test(t))return 'resume';
  return 'none';
}
export function createEntry({store,ledger,control,stopped,context}){
  const queue=new Map(),skipped=new Set(),feedbackSeen=new Map();
  function serial(id,fn){
    const work=(queue.get(id)??Promise.resolve()).then(fn,fn);queue.set(id,work);
    const clear=()=>{if(queue.get(id)===work)queue.delete(id)};
    work.then(clear,clear);return work;
  }
  const read=id=>store.get(key(id),null);
  const save=(id,data)=>store.exclusive(async()=>{if(!stopped())await store.set(key(id),data)});
  async function state(id){const s=await ledger(id,{action:'status'});if(!s.ok||stopped())throw Error('state unavailable');return s}
  async function message(input){
    if(!main(input)||stopped())return;
    const id=input.threadId,mode=intent(input.content);
    if(mode==='pause'||mode==='skip')feedbackSeen.delete(id);
    if(mode==='skip'){if(skipped.size>=256)skipped.delete(skipped.values().next().value);skipped.add(id)}else skipped.delete(id);
    if(['skip','none'].includes(mode))return;
    return serial(id,async()=>{
      const old=await read(id);
      if(mode==='pause'){if(old)await save(id,{...old,paused:true});return}
      const s=await state(id),open=automatic(s);
      if(manual(s)||open){if(old&&(old.paused||open&&multi(input.content)))await save(id,{...old,paused:false,intakeGuard:old.intakeGuard||!!open&&multi(input.content)});return}
      if(mode!=='start')return;
      if(old?.pending){await save(id,{...old,paused:false});return}
      let workspace;
      try{const t=await context.chat?.getThread?.(id);if(t?.parentThreadId)return;if(t?.id===id)workspace=t.artifactWorkspaceId||t.workspaceId}catch{}
      const b={project:'workspace-'+hash(workspace||id),goal:'dev-'+randomUUID().slice(0,12),version:'auto1'};
      const ready=!await control.validate('project-manager')&&await ledger(id,{...b,action:'seed',role:'project-manager',id:'intake',stage:'统筹盘点',next:'盘点独立可派项及各自依赖',authorization:'仅跟踪现有目标，不扩大授权'});
      await save(id,{...b,pending:!ready?.ok,paused:false,intakeGuard:multi(input.content)});
    });
  }
  async function register(owner,role,kind,force=false){
    return serial(owner,async()=>{
      const s=await state(owner),open=automatic(s);let record=await read(owner);
      if(record?.paused)return {deny:true};
      if(skipped.has(owner))return open||manual(s)?{deny:true}:null;
      if(manual(s))return {deny:true};
      if(!open&&!record?.pending&&!force)return null;
      if(blocked(s))return {deny:true};
      if(open)record={...record,project:open.project,goal:open.goal,version:open.version};
      else if(!record?.pending)record={project:'workspace-'+hash(owner),goal:'dev-'+randomUUID().slice(0,12),version:'auto1'};
      const {project,goal,version}=record;
      if(await control.validate(role))return {deny:true};
      if(open&&role==='project-manager'){
        const seed=s.items.find(i=>scope(open,i)&&i.id==='intake'&&i.role===role&&i.status==='READY'&&!i.attempt);
        if(seed){
          const b={project,goal,version,id:seed.id};
          const r=await ledger(owner,{...b,action:'claim'});
          return r.ok?{...b,attempt:r.item.attempt}:{deny:true};
        }
      }
      const id=kind+'-'+randomUUID().slice(0,12),b={project,goal,version,id};
      const r=await ledger(owner,{...b,role,action:'enroll',stage:kind==='shell'?'后台执行':kind==='review'?'接续核查':'任务执行',authorization:'仅跟踪当前会话已有操作，不新增授权',next:continuation});
      if(!r.ok||stopped())return {deny:true};
      const attempt=r.item.attempt;
      if(role==='main'&&!(await ledger(owner,{...b,action:'start',attempt,instance:owner})).ok)return {deny:true};
      await save(owner,{...record,project,goal,version,pending:false,paused:false});
      return {...b,attempt};
    });
  }
  async function prepare(input,out){
    const {tool,context:ctx}=input;if(!main(ctx)||stopped())return;
    const args=out.args??input.args,id=ctx.threadId;
    if(tool==='Write'||tool==='Edit'){
      const r=await read(id);if(!r?.intakeGuard)return;
      const s=await state(id),open=automatic(s);
      if(manual(s))return;
      if(r.paused||(!open&&r.pending)||open&&scope(open,r)&&!s.items.some(i=>scope(open,i)&&i.version===open.version&&intakeComplete(i))){out.cancel=true;return 'intake_required'}
      return;
    }
    if(tool==='Task'&&!args?.agent_id&&args?.subagent_type){
      const s=await state(id),r=await read(id);
      if(automatic(s)||manual(s)||r?.pending)out.cancel=true;
      return;
    }
    const task=tool==='Task'&&args?.agent_id&&typeof args.prompt==='string'&&!args.prompt.startsWith('flow-attempt=');
    const shell=tool==='Bash'&&args?.run_in_background===true&&!args.description?.startsWith('flow-attempt=');
    if(!task&&!shell)return;
    if(task&&args.resume){const s=await state(id);if(automatic(s)||manual(s)||development.has(args.agent_id))out.cancel=true;return}
    const item=await register(id,task?args.agent_id:'main',task?'task':'shell',task&&development.has(args.agent_id));
    if(!item)return;
    if(item.deny){out.cancel=true;return}
    const field=task?'prompt':'description';
    out.args={...args,[field]:`flow-attempt=${item.attempt}\n${args[field]??''}`};
  }
  async function promote(event){
    const {tool,args,result,context:ctx}=event;
    if(tool!=='Bash'||!main(ctx)||stopped()||!result?.background||args?.description?.startsWith('flow-attempt='))return event;
    const id=ctx.threadId;
    const s=await state(id);if(s.jobs?.some(j=>j.bashId===(result.bash_id??result.bashId)))return event;
    const item=await register(id,'main','shell');
    if(!item||item.deny)return event;
    const bound={...event,args:{...args,description:'flow-attempt='+item.attempt}};
    const out={};await control.jobs.before(bound,out);return out.cancel?event:bound;
  }
  async function explicit(owner,args){
    const old=await read(owner);
    if(!old)return ledger(owner,args);
    return serial(owner,async()=>{
      const record=await read(owner);
      const r=await ledger(owner,{...args,replaceIntake:record?.goal});
      if(r.ok)await save(owner,{...record,pending:false});
      return r;
    });
  }
  async function finish(id){
    if(skipped.has(id)||stopped())return;
    const initial=await read(id);if(initial?.paused)return;
    const s=await state(id);
    if(initial?.pending&&!manual(s)&&!automatic(s))await register(id,'main','review');
    const current=await read(id),fresh=await state(id);
    if(!fresh.plans?.some(p=>!p.closed)&&!fresh.items.some(active)&&!fresh.jobs?.length)return;
    if(fresh.items.some(active)&&fresh.items.filter(active).every(i=>i.status==='PAUSED'))return;
    await save(id,{...current,pending:false,interrupted:true,at:new Date().toISOString()});
    await control.changed(id);
  }
  async function describe(id,s,record){
    const r=record??await read(id);if(!r||r.paused||skipped.has(id))return;
    if(!r.pending&&!s.plans?.some(p=>!p.closed)&&!s.items.some(active)&&!s.jobs?.length)return;
    const open=automatic(s);
    return {interrupted:!!r.interrupted,at:r.at??null,automatic:!!open,next:guide};
  }
  async function feedback(event,out){
    if(!out||stopped()||!main(event.context)||!['Bash','BashOutput','Task','TaskOutput'].includes(event.tool))return;
    const result=out.result??event.result;if(!result||typeof result!=='object'||Array.isArray(result)||Object.hasOwn(result,'flow'))return;
    const id=event.context.threadId;if(skipped.has(id)){feedbackSeen.delete(id);return}
    const r=await read(id);if(!r||r.paused){feedbackSeen.delete(id);return}
    const s=await state(id),entry=await describe(id,s,r);if(!entry){feedbackSeen.delete(id);return}
    const attempt=/^flow-attempt=([\da-f-]{36})/.exec(event.args?.prompt??event.args?.description??'')?.[1];
    const i=s.items.find(x=>attempt?x.attempt===attempt:x.instance&&x.instance===event.args?.task_id);
    const job=s.jobs?.find(j=>j.bashId&&j.bashId===event.args?.bash_id);
    const row=i??job??(['Task','TaskOutput'].includes(event.tool)?undefined:s.items.find(x=>x.id==='intake'&&x.status==='READY'));
    const relevant=s.next.filter(n=>n.kind==='ready'||n.kind==='check');
    const ready=relevant.filter(n=>n.kind==='ready').length,check=relevant.length-ready;
    if(!ready&&!check&&!row){feedbackSeen.delete(id);return}
    const identity=x=>[x.project,x.goal,x.id,x.version,x.attempt];
    const itemKey=x=>JSON.stringify([x.project,x.goal,x.id]);
    const items=new Map(s.items.map(x=>[itemKey(x),x]));
    const entries=relevant.map(n=>{
      const item=items.get(itemKey(n));
      return JSON.stringify([n.project,n.goal,n.id,n.kind,n.action,n.reason,n.role,n.diagnostic,item?.version,item?.attempt]);
    }).sort((a,b)=>a.localeCompare(b));
    const signature=JSON.stringify([entries,row?identity(row):null]);
    if(feedbackSeen.get(id)===signature)return;
    if(feedbackSeen.size>=256&&!feedbackSeen.has(id))feedbackSeen.delete(feedbackSeen.keys().next().value);
    feedbackSeen.set(id,signature);
    out.result={...result,flow:{ready,check,...(row?{project:row.project,goal:row.goal,id:row.id,version:row.version,attempt:row.attempt}:{})}};
  }
  return {message,prepare,promote,finish,describe,feedback,explicit,dispose(){skipped.clear();feedbackSeen.clear()}};
}
