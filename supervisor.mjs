import {assessContinuity} from './continuity.mjs?v=3.2.0&r=state1';
import {createJobs} from './jobs.mjs?v=3.2.0';

const text=x=>typeof x==='string'&&x.trim().length>0;
const fail=error=>({ok:false,error});
const scope=(a,b)=>a.project===b.project&&a.goal===b.goal;
const roleIds=new Set(['designer','product-manager','developer','researcher','operator','planner','evaluator','product-leader','product-designer','project-manager','qa-delivery']);
const validList=a=>Array.isArray(a)&&a.length<=500&&a.every(id=>text(id)&&id.length<=128)&&new Set(a).size===a.length;
const host=async path=>{
  const port=Number(process.env.API_SERVER_PORT||process.env.ALMA_PORT||23001);
  const res=await fetch(`http://127.0.0.1:${port}/api/${path}`,{signal:AbortSignal.timeout(3000),redirect:'error'});
  if(!res.ok)throw Error('host unavailable');
  return res.json();
};
export function supervisor({context,store,ledger,notify,stopped}){
  const jobs=createJobs(store,ledger,{verifyLocked:true});
  const seen=new Map();
  const profiles=async()=>{
    if(context.flowProfiles)return context.flowProfiles();
    const a=(await host('settings')).agents;
    return a?.enabled&&a.subagents&&a.allowSubagentDelegation?a.profiles:[];
  };
  async function validate(role){
    if(role==='main')return null;
    let available;
    try{available=(await profiles()).filter(p=>p.enabled&&roleIds.has(p.id)).map(p=>p.id)}catch{return '无法核实宿主已启用角色，请检查本机设置服务。'}
    if(!roleIds.has(role)||!available.includes(role))return '请填写已启用的角色 ID，例如 project-manager。主对话自行执行用 main。当前可用 '+available.join('、');
    return null;
  }
  // A missing hook can be recovered only when the host also confirms the parent,
  // original marked prompt and a unique registered profile. No caller-supplied trust flag.
  async function recover(owner,args,item){
    if(!item||!text(args.instance)||item.attempt!==args.attempt||args.version!==item.version)return fail('请核实当前认领和版本');
    if(item.role==='main')return ledger(owner,args);
    if(item.status==='RUNNING'&&item.instance===args.instance&&item.attempts.at(-1)?.trustedBinding)return {ok:true,item,duplicate:true};
    if(item.status!=='DISPATCHED'||!item.attempts.at(-1)?.dispatchedAt||!/^[\da-f-]{36}$/i.test(args.instance))return fail('子任务须经 Task 正式派发并取得宿主回执，禁止填写自拟实例。');
    try{
      const roster=await profiles();
      const profile=roster.find(p=>p.enabled&&p.id===item.role);
      if(!profile?.name||roster.filter(p=>p.name===profile.name).length!==1)return fail('角色身份无法唯一确认');
      const match=(await host('subagents')).subagents.find(t=>t.id===args.instance);
      if(!match||match.parentThreadId!==owner||match.agentName!==profile.name||match.subagentType!==profile.executionMode)return fail('宿主没有匹配当前线程及角色的实例');
      const {task}=await host('agents/tasks/'+args.instance);
      if(task?.id!==args.instance||task.prompt?.split(/\r?\n/)[0]!=='flow-attempt='+item.attempt||!['running','completed','failed'].includes(task.status))return fail('实例与本次派发不匹配，请取原始回执');
      const result=await ledger(owner,{...args,trustedTask:true});
      if(result.ok&&task.status!=='running')await ledger(owner,{...args,action:'observe',boundReceipt:true,reason:task.status==='completed'?'succeeded':'failed'});
      return result;
    }catch{return fail('宿主执行记录无法核实，未补登记。')}
  }
  async function inspect(owner,filter={}){
    const state=await ledger(owner,{action:'status',project:filter.project,goal:filter.goal});
    if(!state.ok)return state;
    state.jobs??=[];
    return {...state,continuity:assessContinuity(state)};
  }
  async function changed(owner,action){
    if(stopped())return;
    const s=await inspect(owner);
    if(!s.ok||stopped())return;
    const c=s.continuity;
    if(!s.plans?.some(p=>!p.closed)&&!s.jobs.length&&!s.next.some(n=>['inflight','ready','check','waiting'].includes(n.kind)))return;
    const signature=JSON.stringify([c.action,c.ready,c.verify,c.missing,c.unplanned,s.jobs.map(j=>[j.bashId,j.status]),s.items.filter(i=>!['DONE','CANCELLED'].includes(i.status)).map(i=>[i.id,i.status,i.updatedAt])]);
    if(!c.canClose&&seen.get(owner)!==signature){
      seen.delete(owner);if(seen.size>=128)seen.delete(seen.keys().next().value);seen.set(owner,signature);
      notify();
    }
  }
  async function guard(owner,args){
    if(['add','reassign'].includes(args.action)){
      const error=await validate(args.role);if(error)return fail(error);
    }
    if(args.action==='import'||args.action==='preview'){
      for(const role of new Set((args.manifest?.items||[]).map(x=>x.role))){const error=await validate(role);if(error)return fail(error)}
    }
    if(args.action==='plan'&&(!validList(args.ids)||!args.ids.length||!validList(args.terminalIds||[])||!text(args.authorization)))return fail('计划需要明确授权、工作项 ID 清单和可选终点');
    if(!['claim','start','reconcile','offer','revise','reassign','done','close','unlock'].includes(args.action))return null;
    const s=await ledger(owner,{action:'status',project:args.project,goal:args.goal});
    if(!s.ok)return s;
    const item=s.items.find(i=>scope(args,i)&&i.id===args.id);
    if(args.action==='claim'&&item){const error=await validate(item.role);if(error)return fail(error+'。尚未派发时可用 reassign 纠正。')}
    if(args.action==='start')return {startResult:await recover(owner,args,item)};
    if((s.jobs??[]).some(j=>scope(j,args)&&(['close','offer'].includes(args.action)||j.id===args.id))){
      return fail('关联命令尚未核实，请先用 BashOutput 取回结果并核实，再用 ackJob 登记。');
    }
    return null;
  }
  return {validate,guard,inspect,changed,jobs,listRuns:async()=>(await host('subagents')).subagents,dispose(){jobs.dispose();seen.clear()}};
}
