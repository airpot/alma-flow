import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {diskStore} from '../main.mjs';
import {createLedger} from '../ledger.mjs';
import {supervisor} from '../supervisor.mjs';
import {createReview} from '../review.mjs';
import {schedule} from '../schedule.mjs';
import {createBusinessVerifier} from '../business-auth.mjs?v=3.4.0';

// Exercise the actual reader, supervisor, review event, strict store and dispatch path.
// Replace only the host transport. A new plan must never alias a real thread.
async function setup(t) {
 const storagePath=mkdtempSync(join(import.meta.dirname,'.adoption-'));
 const before=globalThis.fetch;
 t.after(()=>{globalThis.fetch=before;rmSync(storagePath,{recursive:true,force:true})});
 const owner='isolation', scope={project:'p',goal:'existing',version:'auto1'};
 const grant={...scope,owner,existing:true,origin:'u1',authorizedAt:1000,model:'test',workspace:'ws',reason:null};
 const thread={id:owner,model:grant.model,workspaceId:grant.workspace,metadata:{activePath:['u1']},messages:[{id:'u1',createdAt:new Date(500).toISOString(),metadata:{source:'app'},message:{role:'user',parts:[{type:'text',text:'测试项目'}]}}]};
 const run={id:owner,state:'done',busy:false,activity:{backgroundShells:0,backgroundTasks:0,generating:false}};
 const context={storagePath,chat:{getThread:async()=>thread}};
 const store=diskStore(storagePath),verifyBusiness=createBusinessVerifier(context,store);
 const ledger=createLedger(store,{strict:true,verifyBusiness});
 const record={current:0,owner,grants:[grant],turns:[]};
 await store.set('alma-flow:autonomy',{owners:[record]});
 writeFileSync(join(storagePath,'relay-policy.json'),JSON.stringify({existing:[grant]}));
 const seed=await ledger(owner,{...scope,id:'task-legacy',action:'enroll',role:'developer',stage:'任务执行',next:'核查',authorization:'仅跟踪当前会话已有操作，不新增授权'});
 assert.equal(seed.ok,true);
 const cards=Array.from({length:72},(_,i)=>({id:'card-'+i,state:'active'}));
 const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'sample'},shards:[{status:'active',owner:'team',path:'.agent/task-board/shards/team.json'}]};
 const shard={schema:'agent-task-board-shard-v1',owner:'team',items:cards.concat({id:'archived',state:'merged'},{id:'waiting',state:'blocked'})};
 globalThis.fetch=async(url,options={})=>{
  const path=new URL(url).pathname;
  let result;
  if(path==='/api/workspaces/ws')result={id:'ws',remoteHostId:'remote',name:'sample',path:'/sample'};
  else if(path==='/api/subagents')result={subagents:[]};
  else if(path==='/api/tools/invoke'){
   const req=JSON.parse(options.body);assert.equal(req.name,'Read');assert.equal(req.context.threadId,owner);
   result={result:{content:'1#AB:'+JSON.stringify(req.args.file_path.endsWith('index.json')?index:shard)}};
  }else throw Error('unexpected host operation');
  return {ok:true,json:async()=>result};
 };
 const stopped=()=>false,control=supervisor({context,store,ledger,stopped,notify(){}});
 t.after(()=>control.dispose());
 const sync=()=>createReview({store,ledger,control,stopped}).sync(owner,thread,run,grant);
 return {sync,inspect:()=>control.inspect(owner,scope),ledger,scope,owner,record,store,verifyBusiness,shard,
   policy:extra=>writeFileSync(join(storagePath,'relay-policy.json'),JSON.stringify({existing:[{...grant,...extra}]}))};
}

test('one authorized review maps 72 unrelated IDs once without changing automatic mode or the original attempt',async t=>{
 const f=await setup(t), initial=await f.inspect();
 assert.equal(initial.items.length,1);assert.equal(initial.businessSnapshot.reviewIds.length,72);
 await Promise.all([f.sync(),f.sync()]);await f.sync();
 const state=await f.inspect(), triage=state.items.filter(i=>i.step==='triage');
 assert.equal(triage.length,72);assert.equal(new Set(triage.map(i=>i.businessId)).size,72);
 assert.ok(triage.every(i=>i.role==='researcher'&&i.id!==i.businessId));
 assert.equal(state.plans[0].automatic,true);assert.equal(state.plans[0].ids.length,73);
 assert.equal(state.items.find(i=>i.id==='task-legacy').attempt,initial.items[0].attempt);
 assert.equal(schedule(state).dispatchPlan.deficitIds.length,72);
 const first=triage[0];const claim=await f.ledger(f.owner,{...f.scope,id:first.id,action:'claim'});
 assert.equal(claim.ok,true,claim.error);
 await f.sync();const current=await f.inspect();assert.equal(current.items.length,73);
 assert.equal(current.items.find(i=>i.id===first.id).attempt,claim.item.attempt);
});

test('read-only inspection or revoked authorization cannot enroll any work',async t=>{
 const f=await setup(t);await f.inspect();await f.inspect();
 f.record.revokedAt=2000;f.record.grants[0].reason='revoked';
 await f.store.set('alma-flow:autonomy',{owners:[f.record]});
 await f.sync();assert.equal((await f.inspect()).items.length,1);
});

test('business authorization excludes closed and blocked IDs, rejects untrusted action grants and revocation even on cache hit',async t=>{
 const f=await setup(t);
 const proof=await f.verifyBusiness(f.owner,{...f.scope,allowedSteps:['release']});
 assert.equal(proof.sourceIds.length,72);assert.ok(!proof.sourceIds.includes('waiting'));
 assert.deepEqual(proof.grant.allowedSteps,[]);
 assert.equal(await f.verifyBusiness('other',f.scope),null);
 f.record.revokedAt=2000;await f.store.set('alma-flow:autonomy',{owners:[f.record]});
 assert.equal(await f.verifyBusiness(f.owner,f.scope),null);
});

test('verified triage admits scoped successors, waits for acceptance, and rechecks withdrawal',async t=>{
 const f=await setup(t);await f.sync();const before=await f.inspect();
 const task=before.items.find(i=>i.businessId==='card-0');
 const id=task.id, ref={...f.scope,id}, call=(action,args={})=>f.ledger(f.owner,{...ref,action,...args});
 const {item:{attempt}}=await call('claim');
 const businessSteps=['implement','test','release'].map(step=>({businessId:task.businessId,revision:task.revision,step,writeScope:'/sample/'+step,depends:step==='test'?['implement']:[]}));
 f.policy({allowedSteps:['implement','test','release'],businessSteps});
 await f.sync();assert.equal((await f.inspect()).items.length,73);
 assert.ok((await call('dispatch',{attempt,role:'researcher'})).ok);
 assert.ok((await call('start',{attempt,instance:'child',trustedTask:true})).ok);
 assert.ok((await call('observe',{attempt,instance:'child',reason:'succeeded',boundReceipt:true})).ok);
 await f.sync();const state=await f.inspect();
 const children=state.items.filter(i=>i.businessId===task.businessId&&i.id!==id);
 assert.deepEqual(children.map(i=>i.step),['implement','test']);
 assert.ok(children.every(x=>x.status==='PENDING'));
 const closed=await call('done',{attempt,evidence:'source-check'});assert.ok(closed.ok,closed.error);
 const after=await f.inspect();assert.ok(after.businessSnapshot.ready.some(i=>i.id===children[0].id));
 assert.ok(!after.businessSnapshot.ready.some(i=>i.id===children[1].id));
 f.policy({allowedSteps:['implement','test'],businessSteps:[]});
 assert.equal((await call('claim',{id:children[0].id})).ok,false);
});

test('a new card does not strand earlier scoped work, while changing its own content prevents dispatch',async t=>{
 const f=await setup(t);await f.sync();const state=await f.inspect();
 const triage=state.items.find(i=>i.businessId==='card-0');
 assert.ok(triage.cardRevision);
 const ref={...f.scope,id:triage.id},invoke=(action,args)=>f.ledger(f.owner,{...ref,action,...args});
 const {item:{attempt}}=await invoke('claim');
 await invoke('dispatch',{attempt,role:'researcher'});
 await invoke('start',{attempt,instance:'child',trustedTask:true});
 await invoke('observe',{attempt,instance:'child',reason:'succeeded',boundReceipt:true});
 f.policy({allowedSteps:['implement'],businessSteps:[{businessId:triage.businessId,cardRevision:triage.cardRevision,step:'implement',writeScope:'/sample/src',depends:[]}]});
 let now=Date.now();t.mock.method(Date,'now',()=>now);
 f.shard.items.push({id:'new',state:'planned'});now+=31000;await f.sync();
 const next=await f.inspect();assert.equal(next.items.filter(x=>x.businessId==='new').length,1);
 const dev=next.items.find(x=>x.step==='implement');assert.ok(dev);
 assert.equal((await invoke('done',{attempt,evidence:'source checked'})).ok,true);
 f.shard.items.push({id:'other',state:'active'});now+=31000;await f.sync();
 const a=await invoke('claim',{id:dev.id});assert.equal(a.ok,true,a.error);
 f.shard.items[0].updated_at='changed';now+=31000;
 assert.equal((await invoke('dispatch',{id:dev.id,attempt:a.item.attempt,role:'developer'})).ok,false);
 assert.ok((await f.inspect()).businessSnapshot.reviewIds.includes('card-0'));
});