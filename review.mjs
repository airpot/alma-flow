import {createHash} from 'node:crypto';
import {planTriage as defaultPlanTriage} from './triage.mjs?v=3.5.0';
import {schedule} from './schedule.mjs?v=3.5.0';
import {reconcileReceipts} from './receipts.mjs?v=3.5.0';

const key=owner=>'review:'+owner;
const inScope=(n,f)=>(!f.id||n.id===f.id)&&(!f.project||n.project===f.project&&n.goal===f.goal);
const promise=text=>typeof text==='string'&&/(?:我|稍后|下一步|随后|之后|再|自动|立即|接着|等.{0,30}后).{0,24}(?:继续|接着|跟进|推进|派发|回读|合并|提交|复查)|\bI(?:'ll| will) (?:resume|continue|follow up)/i.test(text.slice(-1200));
// Only a complete, standalone trailing protocol block is excluded from diagnosis.
function businessText(text){
  if(typeof text!=='string')return '';
  let fence=null,open=null,tail=null,businessEnd=0;
  for(const match of text.matchAll(/[^\n]+\n?|\n/g)){
    const line=match[0].replace(/\r?\n$/,''),start=match.index;
    if(!open){
      const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line);
      if(marker){
        if(!fence)fence=marker[1];
        else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!line.slice(marker[0].length).trim())fence=null;
      }
    }
    const opening=!fence&&/^ {0,3}<(acp_notification|alma_notification)>/.exec(line);
    if(opening){
      if(open){businessEnd=start;tail=null}
      open=opening[1];
      if(tail===null)tail=businessEnd;
    }
    if(open){
      const close=`</${open}>`,from=opening?opening[0].length:0,at=line.indexOf(close,from);
      if(at!==-1){
        if(line.slice(at+close.length).trim()){open=null;tail=null;businessEnd=start+line.length}
        else open=null;
      }
    }else if(!opening&&line.trim()){
      tail=null;businessEnd=start+line.length;
    }
  }
  return tail!==null&&!open?text.slice(0,tail):text;
}

export function createReview({store,ledger,control,stopped,planTriage=defaultPlanTriage}){
  const syncing=new Map();
  let sequence=0;
  const applied=new Map();
  async function sync(owner,thread,run,grant,{recoveryOnly=false}={}){
    if(stopped()||thread?.id!==owner||run?.id!==owner||!grant?.project||!grant.goal||grant.reason)return;
    const identity=JSON.stringify([owner,grant.project,grant.goal,grant.version,recoveryOnly]);
    const order=++sequence;
    if(syncing.has(identity))return syncing.get(identity);
    const job=(async()=>{
      const runs=await control.listRuns().catch(()=>null);
      if(stopped())return;
      const scope={project:grant.project,goal:grant.goal};
      const scopedLedger=(id,x)=>ledger(id,{...x,...scope});
      const jobs={...control.jobs,list:async id=>(await control.jobs.list(id)).filter(j=>inScope(j,scope)&&j.version===grant.version)};
      const result=await reconcileReceipts({owner,thread,runs,ledger:scopedLedger,jobs,version:grant.version});
      if(!recoveryOnly&&typeof control.jobs.watchdog==='function'){
        const probeShell=control.probeShell??await control.workspaceProbe?.(owner,grant,thread);
        await control.jobs.watchdog(owner,{scope:{...scope,version:grant.version},run,runs,probeShell,readRemote:control.readRemote,now:Date.now()});
      }
      let s=await control.inspect(owner,scope);if(!s.ok||stopped())return;
      if(!recoveryOnly&&grant.version){
        const steps=await planTriage(s.businessSnapshot,s);
        if(Array.isArray(steps)&&control.followUp)steps.push(...await control.followUp(owner,s));
        if(Array.isArray(steps)&&steps.length&&!stopped()){
          const adopted=await ledger(owner,{...scope,version:grant.version,action:'adopt',revision:s.businessSnapshot?.revision,steps});
          if(adopted?.ok){s=await control.inspect(owner,scope);if(!s.ok||stopped())return}
        }
      }
      const mismatch=s.jobs.filter(j=>j.status==='running').length>run.activity?.backgroundShells;
      await save(owner,s,undefined,{...scope,version:grant.version,mismatch,checkedAt:Date.now()},order);
      return result;
    })();
    syncing.set(identity,job);
    try{return await job}finally{syncing.delete(identity)}
  }
  async function save(owner,s,content,host,order){
    const now=Date.now(),report=schedule(s,{now});
    await store.exclusive(async()=>{
      if(stopped())return;
      const bucket=await store.get(key(owner),{});
      const primary=host??s.items[0],identity=JSON.stringify(primary.version?[primary.project,primary.goal,primary.version]:[primary.project,primary.goal]);
      const slot=JSON.stringify([owner,identity]),previousOrder=applied.get(slot)??0;
      const body=content===undefined?undefined:businessText(content);
      const fingerprint=body===undefined?undefined:createHash('sha256').update(body).digest('hex');
      const old=bucket[identity]??{},same=old.progress===report.progress;
      if(order<previousOrder){
        if(same&&body!==undefined&&promise(body)&&!old.promised){
          bucket[identity]={...old,promised:true};
          await store.set(key(owner),bucket);
        }
        return;
      }
      const r={progress:report.progress,at:same?old.at:now,reviewer:'main',nextCheckAt:report.nextCheckAt,
        promised:!!(same&&old.promised)||promise(body),
        repeat:!!(same&&old.promised&&(old.repeat||body!==undefined&&fingerprint!==old.fingerprint)),
        ...(host??(same?{project:old.project,goal:old.goal,mismatch:old.mismatch,checkedAt:old.checkedAt}:{}))};
      if(!r.nextCheckAt&&s.plans.some(p=>!p.closed))r.nextCheckAt=new Date(now+60000).toISOString();
      if(same&&!report.nextCheckAt&&old.nextCheckAt&&Date.parse(old.nextCheckAt)>now)r.nextCheckAt=old.nextCheckAt;
      const next={...r,project:primary.project,goal:primary.goal,...(primary.version?{version:primary.version}:{}),...(same&&body===undefined&&old.fingerprint?{fingerprint:old.fingerprint}:{}),...(fingerprint?{fingerprint}:{})};
      if(JSON.stringify(old)!==JSON.stringify(next)){
        bucket[identity]=next;
        await store.set(key(owner),bucket);
      }
      applied.set(slot,order);
    });
  }
  async function record(owner,content){
    const order=++sequence;
    const s=await control.inspect(owner);
    if(!s.ok||stopped()||!s.items.length||(!s.plans.some(p=>!p.closed)&&!s.next.length))return;
    const groups=new Map(s.next.map(n=>[JSON.stringify([n.project,n.goal]),{project:n.project,goal:n.goal}]));
    for(const scope of groups.values()){
      const target={...s};
      for(const k of ['items','next','jobs','plans','requirements'])target[k]=(s[k]??[]).filter(x=>inScope(x,scope));
      await save(owner,target,content??'',undefined,order);
    }
  }
  async function project(owner,state,grant,scope={}){
    const records=Object.values(await store.get(key(owner),{})).filter(r=>(!grant?.version||!r.version||r.version===grant.version)&&inScope(r,{project:scope.project,goal:scope.goal})&&state.next.some(n=>inScope(n,r)));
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
