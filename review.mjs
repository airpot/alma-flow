import {schedule} from './schedule.mjs?v=3.2.0&r=state2';
import {reconcileReceipts} from './receipts.mjs?v=3.2.0&r=state1';

const key=owner=>'review:'+owner;
const inScope=(n,f)=>(!f.id||n.id===f.id)&&(!f.project||n.project===f.project&&n.goal===f.goal);
const promise=text=>typeof text==='string'&&/(?:我|稍后|下一步|随后|之后|再|自动|立即|接着|等.{0,30}后).{0,24}(?:继续|接着|跟进|推进|派发|回读|合并|提交|复查)|\bI(?:'ll| will) (?:resume|continue|follow up)/i.test(text.slice(-1200));

export function createReview({store,ledger,control,stopped}){
  const syncing=new Map();
  async function sync(owner,thread,run,grant){
    if(stopped()||thread?.id!==owner||run?.id!==owner||!grant?.project||!grant.goal||grant.reason)return;
    if(syncing.has(owner))return syncing.get(owner);
    const job=(async()=>{
      const runs=await control.listRuns();
      if(stopped())return;
      const scope={project:grant.project,goal:grant.goal};
      const scopedLedger=(id,x)=>ledger(id,{...x,...scope});
      const jobs={...control.jobs,list:async id=>(await control.jobs.list(id)).filter(j=>inScope(j,scope))};
      const result=await reconcileReceipts({owner,thread,runs,ledger:scopedLedger,jobs});
      const s=await control.inspect(owner,scope);if(!s.ok||stopped())return;
      const mismatch=s.jobs.filter(j=>j.status==='running').length>run.activity?.backgroundShells;
      await save(owner,s,undefined,{...scope,mismatch,checkedAt:Date.now()});
      return result;
    })();
    syncing.set(owner,job);
    try{return await job}finally{syncing.delete(owner)}
  }
  async function save(owner,s,content,host){
    const now=Date.now(),report=schedule(s,{now});
    await store.exclusive(async()=>{
      if(stopped())return;
      const bucket=await store.get(key(owner),{});
      const primary=host??s.items[0],identity=JSON.stringify([primary.project,primary.goal]);
      const old=bucket[identity]??{},same=old.progress===report.progress;
      const r={progress:report.progress,at:same?old.at:now,reviewer:'main',nextCheckAt:report.nextCheckAt,
        promised:content===undefined?!!(same&&old.promised):promise(content),
        repeat:!!(same&&old.promised&&(old.repeat||content!==undefined)),
        ...(host??(same?{project:old.project,goal:old.goal,mismatch:old.mismatch,checkedAt:old.checkedAt}:{}))};
      if(!r.nextCheckAt&&s.plans.some(p=>!p.closed))r.nextCheckAt=new Date(now+60000).toISOString();
      if(content===undefined&&same&&old.nextCheckAt&&Date.parse(old.nextCheckAt)>now)r.nextCheckAt=old.nextCheckAt;
      bucket[identity]={...r,project:primary.project,goal:primary.goal};
      await store.set(key(owner),bucket);
    });
  }
  async function record(owner,content){
    const s=await control.inspect(owner);
    if(!s.ok||stopped()||!s.items.length||(!s.plans.some(p=>!p.closed)&&!s.next.length))return;
    const groups=new Map(s.next.map(n=>[JSON.stringify([n.project,n.goal]),{project:n.project,goal:n.goal}]));
    for(const scope of groups.values()){
      const target={...s};
      for(const k of ['items','next','jobs','plans','requirements'])target[k]=(s[k]??[]).filter(x=>inScope(x,scope));
      await save(owner,target,content??'');
    }
  }
  async function project(owner,state,grant,scope={}){
    const records=Object.values(await store.get(key(owner),{})).filter(r=>inScope(r,{project:scope.project,goal:scope.goal})&&state.next.some(n=>inScope(n,r)));
    const prev=records.sort((a,b)=>(b.checkedAt??b.at)-(a.checkedAt??a.at))[0];
    const result=schedule(state,{previous:records.length===1?prev:undefined,grant});
    const diagnostics=new Set(result.diagnostics);
    if(!grant&&state.plans.some(p=>!p.closed))diagnostics.add('no_grant');
    if(grant?.reason)diagnostics.add('grant_'+grant.reason);
    if(grant?.pending)diagnostics.add('pending_confirmation');
    if(records.some(r=>r.mismatch))diagnostics.add('shell_count_mismatch');
    if(records.some(r=>r.repeat))diagnostics.add('promise_without_progress');
    return {ready:result.ready.filter(x=>inScope(x,scope)),reviewQueue:result.reviewQueue.filter(x=>inScope(x,scope)),
      diagnostics:[...diagnostics],reviewer:result.reviewer,nextCheckAt:result.nextCheckAt??prev?.nextCheckAt??null,
      followUp:prev?{at:prev.at,promised:prev.promised,checkedAt:prev.checkedAt??null}:null};
  }
  return {sync,record,project};
}
