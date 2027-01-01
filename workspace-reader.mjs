import {readFile} from 'node:fs/promises';
import {join, posix} from 'node:path';
import {createHash} from 'node:crypto';
import {readBusinessSnapshot} from './business-tasks.mjs?v=3.4.0';

const hash = s => createHash('sha256').update(s).digest('hex');
const valid = x => typeof x==='string' && /^[\w.-]+$/.test(x) && !['.','..'].includes(x);
const same = (a,b) => ['project','goal','version'].every(k=>a?.[k] && a[k]===b?.[k]);
const cache = new WeakMap();
async function hostApi(path, body) {
  const port=Number(process.env.API_SERVER_PORT||process.env.ALMA_PORT||23001);
  const response=await fetch(`http://127.0.0.1:${port}/api/${path}`, {
    signal:AbortSignal.timeout(10000),redirect:'error',
    ...(body && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  });
  if(!response.ok) throw Error('workspace unavailable');
  return response.json();
}

// Host Read returns numbered lines and may stop at a byte boundary before `limit`.
async function readPages(api, context, file_path, assertGrant) {
  const lines=[];
  let total, bytes=0;
  for (;;) {
    const offset=lines.length+1;
    await assertGrant();
    const result=await api('tools/invoke',{name:'Read',context,args:{file_path,offset,limit:2000}});
    await assertGrant();
    const content=result?.result?.content;
    if(result.error||typeof content!=='string'||!content) throw Error('missing page');
    bytes+=Buffer.byteLength(content);
    if(bytes>32*1024*1024) throw Error('oversize source');
    const page=content.replaceAll('\r\n','\n').split('\n');
    const tail=/^\[Showing lines (\d+)-(\d+) of (\d+)\. .*Use offset=(\d+) to continue\.\]$/.exec(page.at(-1));
    if(tail) {
      page.pop();
      if(page.pop()!=='' || +tail[1]!==offset || (total!==undefined&&total!==+tail[3])) throw Error('inconsistent page');
      total=+tail[3];
    }
    for(const line of page) {
      const m=/^(\d+)#[A-Z0-9]+:([\s\S]*)$/.exec(line);
      if(!m||+m[1]!==lines.length+1) throw Error('unverified line');
      lines.push(m[2]);
    }
    if(!tail) {
      if(total!==undefined&&lines.length!==total) throw Error('incomplete source');
      return lines.join('\n');
    }
    if(!page.length || +tail[2]!==lines.length || +tail[4]!==lines.length+1 || total<=lines.length) throw Error('page gap');
  }
}

async function configuredGrants(ctx) {
  if(!ctx?.storagePath) return [];
  const file=key=>readFile(join(ctx.storagePath,key),'utf8').then(JSON.parse);
  const policy=await file('relay-policy.json');
  if(!Array.isArray(policy.existing)||!policy.existing.length)return [];
  const db=await file(`flow-${hash('alma-flow:autonomy')}.json`);
  return policy.existing.filter(g=>{
    const a=db.owners.find(v=>v.owner===g.owner), active=a?.grants[a.current];
    return active&&!active.reason&&same(g,active)&&['origin','workspace','model','authorizedAt'].every(k=>g[k]===active[k])&&!(a.revokedAt>=g.authorizedAt);
  });
}

export async function openWorkspaceReader(owner,scope,ctx,{api=hostApi,grants}={}) {
  if(!valid(owner)||owner==='cli')return null;
  const selectedScope={project:scope?.project,goal:scope?.goal,version:scope?.version};
  const getMatches=async()=>(grants??await configuredGrants(ctx)).filter(g=>g.owner===owner&&same(g,selectedScope));
  const matches=await getMatches();
  if(matches.length!==1)return null;
  const g={...matches[0]};
  if(!valid(g.workspace)||!g.origin||!Number.isFinite(g.authorizedAt))return null;
  let invalid=false;
  const assertGrant=async()=>{
    try {
      const latest=await getMatches();
      if(invalid||latest.length!==1||!same(latest[0],g)||!['owner','workspace','model','origin','authorizedAt'].every(k=>latest[0][k]===g[k]))throw Error('authorization changed');
    } catch(error) {invalid=true;throw error;}
  };
  const current=async()=>{
    let sdk;
    try {sdk=typeof ctx?.chat?.getThread==='function'?await ctx.chat.getThread(owner):null;}
    catch {throw Error('sdk_thread_error');}
    const conflict=t=>t && ((t.id!=null&&t.id!==owner)||t.parentThreadId||t.archived||t.archivedAt||t.isArchived||t.isIncognito||t.metadata?.isolated||
      (t.model!=null&&t.model!==g.model)||[t.artifactWorkspaceId,t.workspaceId].some(id=>id!=null&&id!==g.workspace));
    if(conflict(sdk))return null;
    const t=sdk?.id===owner&&sdk.model!=null&&(sdk.artifactWorkspaceId||sdk.workspaceId)?sdk:await api('threads/'+encodeURIComponent(owner)+'?limit=1');
    if(!t||conflict(t)||t.id!==owner||t.model!==g.model||(t.artifactWorkspaceId||t.workspaceId)!==g.workspace)return null;
    const w=await api('workspaces/'+encodeURIComponent(g.workspace));
    if(w?.id!==g.workspace||w.archivedAt||!valid(w.remoteHostId)||!posix.isAbsolute(w.path)||posix.normalize(w.path)!==w.path||w.path==='/')return null;
    return w;
  };
  const w=await current();if(!w)return null;
  const root=w.path,host=w.remoteHostId,context={threadId:owner,workspaceId:w.id};
  const assertCurrent=async()=>{
    try {
      await assertGrant();
      const latest=await current();
      await assertGrant();
      if(latest?.remoteHostId!==host||latest?.path!==root)throw Error('workspace changed');
    } catch(error) {invalid=true;throw error;}
  };
  return {root,host,projectName:w.name||posix.basename(root),assertCurrent,grantKey:JSON.stringify([g.workspace,g.origin,g.model,g.authorizedAt]),
    async probe(row,thread){
      const unknown={status:'unknown'};
      if(!same(row,selectedScope)||!row.commandFingerprint||!valid(row.bashId)||!valid(row.attempt)||thread?.id!==owner||
        (thread.artifactWorkspaceId||thread.workspaceId)!==w.id||!Array.isArray(thread.metadata?.activePath))return unknown;
      const active=new Set(thread.metadata.activePath);
      const launches=thread.messages.filter(m=>active.has(m.id)&&m.message?.role==='assistant').flatMap(m=>m.message.parts??[])
        .filter(p=>p.type==='tool-Bash'&&p.state==='output-available'&&p.output?.background===true&&p.output.bash_id===row.bashId);
      const launch=launches[0],flow=launch?.output.flow;
      if(launches.length!==1||launch.output.cwd!==root||!same(flow,row)||flow.id!==row.id||flow.attempt!==row.attempt||
        typeof launch.input?.command!=='string'||hash(launch.input.command)!==row.commandFingerprint)return unknown;
      await assertCurrent();
      const answer=await api('tools/invoke',{name:'BashOutput',context,args:{bash_id:row.bashId,block:false}});
      await assertCurrent();
      const r=answer?.result;
      if(answer?.error)return {status:'query_error'};
      if(r?.bash_id!==row.bashId||[r.threadId,r.parentThreadId,r.parent?.threadId].some(id=>id!==undefined&&id!==owner))return unknown;
      if(r.running===true)return {status:'running'};
      if(r.running!==false||r.timedOut||r.timed_out||r.signal||!Number.isInteger(r.exitCode)||!Number.isFinite(Date.parse(r.finishedAt))||
        (r.exitCode===0&&['error','failed'].includes(r.status)))return unknown;
      await assertCurrent();
      return {status:'terminal',at:Date.parse(r.finishedAt),exitCode:r.exitCode,bashId:row.bashId,attempt:row.attempt,owner,host,root};
    },
    async readFile(file){
      if(!file.startsWith(root+'/')||!/^\.agent\/task-board\/(?:index|shards\/[\w-]+)\.json$/.test(file.slice(root.length+1)))throw Error('outside board');
      await assertCurrent();
      const content=await readPages(api,context,file,assertGrant);
      await assertCurrent();
      return content;
    }};
}

export async function readWorkspaceBoard(owner,scope,ctx,diagnose=()=>{}) {
  try {
    scope={project:scope?.project,goal:scope?.goal,version:scope?.version};
    const reader=await openWorkspaceReader(owner,scope,ctx);if(!reader){diagnose('reader_unavailable');return null;}
    const key=JSON.stringify([owner,reader.host,reader.root,scope.project,scope.goal,scope.version,reader.grantKey]);
    const prior=cache.get(ctx);
    if(prior?.key===key && (prior.loading||Date.now()<prior.until)){
      const result=await prior.result;
      await reader.assertCurrent();
      return result;
    }
    const slot={key,loading:true,lastTrusted:prior?.key===key?prior.lastTrusted:undefined};
    slot.result=(async()=>{
      const snapshot=await readBusinessSnapshot({...reader,scope,lastTrustedSnapshot:slot.lastTrusted});
      await reader.assertCurrent();
      if(snapshot.complete) slot.lastTrusted=snapshot;
      slot.until=Date.now()+30000;
      return snapshot;
    })().finally(()=>{slot.loading=false});
    cache.set(ctx,slot);
    return await slot.result;
  }catch(error){diagnose(error?.message==='sdk_thread_error'?'sdk_thread_error':'read_failed');return null}
}
