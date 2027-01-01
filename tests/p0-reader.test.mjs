import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
const file = new URL('../workspace-reader.mjs',import.meta.url);
const reader = existsSync(file) ? await import(file) : {};
const owner='thread', workspace='ws', root='/work/learnscope', host='remote';
const scope={project:'project',goal:'goal',version:'v'};
const grant={...scope,owner,workspace,model:'model',origin:'start',authorizedAt:10};
function fixture() {
 const calls=[];
 const ctx={chat:{getThread:async()=>({id:owner,workspaceId:workspace,model:'model'})}};
 const api=async(path,body)=>{
  if(path==='workspaces/ws')return {id:workspace,path:root,remoteHostId:host};
  assert.equal(path,'tools/invoke');assert.equal(body.name,'Read');assert.deepEqual(body.context,{threadId:owner,workspaceId:workspace});
  calls.push(body.args.offset);
  return {result:{content:body.args.offset===1?'1#AB:{\n2#BB:  "id":\n\n[Showing lines 1-2 of 3. (stopped before byte limit; no partial line returned) Use offset=3 to continue.]':'3#CC: "ok"}'}};
 };
 return {ctx,calls,api};
}
test('remote Read follows the exact returned offset, strips only real line annotations and keeps the owner',async()=>{
 assert.equal(typeof reader.openWorkspaceReader,'function');
 const {ctx,calls,api}=fixture();const r=await reader.openWorkspaceReader(owner,scope,ctx,{api,grants:[grant]});
 assert.deepEqual(JSON.parse(await r.readFile(root+'/.agent/task-board/index.json')),{id:'ok'});
 assert.deepEqual(calls,[1,3]);
 await assert.rejects(r.readFile(root+'/.agent/task-board/shards/../../secret.json'));
 await assert.rejects(r.readFile('/elsewhere/.agent/task-board/index.json'));
 assert.equal(calls.length,2);
});
test('foreign goals, session changes and broken page chains fail closed',async()=>{
 assert.equal(typeof reader.openWorkspaceReader,'function');
 const {ctx,api,calls}=fixture();const open=(g,fn=api)=>reader.openWorkspaceReader(owner,scope,ctx,{api:fn,grants:[g]});
 assert.equal(await open({...grant,goal:'other'}),null);
 const r=await open(grant,(path,body)=>body?{result:{content:'2#AB:{}'}}:api(path));
 await assert.rejects(r.readFile(root+'/.agent/task-board/index.json'));
 ctx.chat.getThread=async()=>({id:owner,workspaceId:'moved',model:'model'});
 assert.equal(await open(grant),null);assert.equal(calls.length,0);
});

test('lost SSH command is reconciled only through an original host launch, never rerun',async()=>{
 const {createHash}=await import('node:crypto');
 const {ctx,api}=fixture();const command='demo',attempt='attempt',bashId='shell';
 const row={...scope,attempt,bashId,id:'job',commandFingerprint:createHash('sha256').update(command).digest('hex')};
 const launch={type:'tool-Bash',state:'output-available',input:{command},output:{background:true,bash_id:bashId,cwd:root,flow:{...scope,id:row.id,attempt}}};
 const t={id:owner,workspaceId:workspace,metadata:{activePath:['a']},messages:[{id:'a',message:{role:'assistant',parts:[launch]}}]};
 let calls=0;const request=async(p,b)=>{if(!b)return api(p);calls++;assert.equal(b.name,'BashOutput');assert.equal(b.args.block,false);return {result:{bash_id:bashId,running:false,exitCode:1,finishedAt:new Date().toISOString()}}};
 const r=await reader.openWorkspaceReader(owner,scope,ctx,{api:request,grants:[grant]});
 assert.equal(typeof r.probe,'function');
 assert.equal((await r.probe({...row,attempt:'old'},t)).status,'unknown');
 assert.equal(calls,0);assert.equal((await r.probe(row,t)).exitCode,1);assert.equal(calls,1);
 const lost=await reader.openWorkspaceReader(owner,scope,ctx,{api:(path,body)=>body?{error:'shell unavailable'}:api(path),grants:[grant]});
 assert.equal((await lost.probe(row,t)).status,'query_error');
});

test('old reader stops before a shard after authorization changes',async()=>{
 const {ctx,api,calls}=fixture();const grants=[{...grant}];
 const r=await reader.openWorkspaceReader(owner,scope,ctx,{api,grants});
 grants[0]={...grant,authorizedAt:11};
 await assert.rejects(r.readFile(root+'/.agent/task-board/shards/a.json'));
 assert.deepEqual(calls,[]);
});

test('revocation or workspace change during a page rejects the result',async()=>{
 for(const change of ['grant','workspace']){
  const {ctx,api,calls}=fixture();const grants=[{...grant}];
  const request=async(p,b)=>{const result=await api(p,b);if(b && b.args.offset===1){
   if(change==='grant')grants.length=0;
   else ctx.chat.getThread=async()=>({id:owner,workspaceId:'moved',model:'model'});
  }return result;};
  const r=await reader.openWorkspaceReader(owner,scope,ctx,{api:request,grants});
  await assert.rejects(r.readFile(root+'/.agent/task-board/index.json'));
  if(change==='grant')assert.deepEqual(calls,[1]);
 }
});

test('probe discards running result when authorization changes during request',async()=>{
 const {createHash}=await import('node:crypto');const {ctx,api}=fixture();const grants=[{...grant}];
 const row={...scope,attempt:'attempt',bashId:'shell',id:'job',commandFingerprint:createHash('sha256').update('demo').digest('hex')};
 const launch={type:'tool-Bash',state:'output-available',input:{command:'demo'},output:{background:true,bash_id:'shell',cwd:root,flow:{...scope,id:row.id,attempt:row.attempt}}};
 const t={id:owner,workspaceId:workspace,metadata:{activePath:['a']},messages:[{id:'a',message:{role:'assistant',parts:[launch]}}]};
 const request=async(p,b)=>{if(!b)return api(p);grants.length=0;return {result:{bash_id:'shell',running:true}}};
 const r=await reader.openWorkspaceReader(owner,scope,ctx,{api:request,grants});
 await assert.rejects(r.probe(row,t));
});

test('board cache is bound to authorization generation and rechecked on return',async t=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
 const dir=mkdtempSync(join(tmpdir(),'flow-reader-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const db=join(dir,`flow-${createHash('sha256').update('alma-flow:autonomy').digest('hex')}.json`);
 const setGrant=g=>{writeFileSync(join(dir,'relay-policy.json'),JSON.stringify({existing:[g]}));writeFileSync(db,JSON.stringify({owners:[{owner,current:0,grants:[g]}]}));};
 setGrant(grant);let reads=0;let threadCalls=0;let revokeOnThread=0;
 const ctx={storagePath:dir,chat:{getThread:async()=>{if(++threadCalls===revokeOnThread)writeFileSync(join(dir,'relay-policy.json'),JSON.stringify({existing:[]}));return {id:owner,workspaceId:workspace,model:'model'}}}};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async(url,options)=>({ok:true,json:async()=>{
  if(!options.body)return {id:workspace,path:root,remoteHostId:host,name:'learnscope'};
  reads++;return {result:{content:'1#AB:'+JSON.stringify({schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'learnscope'},shards:[]})}};
 }});
 assert.equal((await reader.readWorkspaceBoard(owner,scope,ctx)).complete,true);assert.equal(reads,2);
 assert.equal((await reader.readWorkspaceBoard(owner,scope,ctx)).complete,true);assert.equal(reads,2);
 setGrant({...grant,authorizedAt:11});
 assert.equal((await reader.readWorkspaceBoard(owner,scope,ctx)).complete,true);assert.equal(reads,4);
 revokeOnThread=threadCalls+2;
 assert.equal(await reader.readWorkspaceBoard(owner,scope,ctx),null);
});

test('trusted loopback fills absent SDK fields but never overrides an explicit conflict',async()=>{
 const {api}=fixture();let hostThread={id:owner,workspaceId:workspace,model:'model'}, requests=0;
 const request=async(path,body)=>path.startsWith('threads/')?(requests++,hostThread):api(path,body);
 for(const chat of [{},{getThread:async()=>({id:owner})}]){
  const r=await reader.openWorkspaceReader(owner,scope,{chat},{api:request,grants:[grant]});
  assert.ok(r);assert.deepEqual(JSON.parse(await r.readFile(root+'/.agent/task-board/index.json')),{id:'ok'});
 }
 assert.ok(requests>1);
 for(const bad of [{id:'other'},{id:owner,workspaceId:'other'},{id:owner,model:'other'},{id:owner,archived:true}]){
  assert.equal(await reader.openWorkspaceReader(owner,scope,{chat:{getThread:async()=>bad}},{api:request,grants:[grant]}),null);
 }
 hostThread={id:owner,workspaceId:workspace,model:'other'};
 assert.equal(await reader.openWorkspaceReader(owner,scope,{chat:{}},{api:request,grants:[grant]}),null);
});