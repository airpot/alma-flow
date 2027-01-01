import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchDeficit} from '../dispatch-deficit.mjs';
import {schedule} from '../schedule.mjs';

const scope={project:'p',goal:'g',version:'v'};
const ref=(id,extra={})=>({...scope,id,...extra});
const snapshot=ready=>({source:'test',revision:'r1',digest:'d',readAt:'2027-01-01T00:00:00Z',...scope,complete:true,total:ready.length,ready});

test('a ready entry outside the trusted scope cannot be dispatched',()=>{
 const result=dispatchDeficit(snapshot([ref('a',{project:'other'})]),[],scope);
 assert.equal(result.status,'unknown');
 assert.deepEqual(result.eligible,[]);
});


test('a bound mirror job failure is reviewable once; running remains silent',()=>{
 const item=ref('mirror',{origin:'auto',status:'RUNNING',attempt:'a',instance:'worker',attempts:[{attempt:'a',version:'v',instance:'worker',trustedBinding:true}]});
 const state={ok:true,items:[item],next:[],jobs:[ref('mirror',{attempt:'a',bashId:'b',status:'running'})],plans:[],transitions:[]};
 assert.equal(schedule(state).action,'wait');
 const result=schedule({...state,jobs:[{...state.jobs[0],status:'failed'}]});
 assert.equal(result.action,'send');
 assert.equal(result.reviewQueue.length,1);
 assert.equal(result.reviewQueue[0].reason,'job_failed');
});

test('dispatch plan reports eligible, bound and remaining IDs from a complete board',()=>{
 const ready=['a','b','c'].map(id=>ref(id));
 const tasks=ready.map(x=>({...x,status:'ready',depends:[],writeScope:['src/'+x.id],resource:null,owner:null,revision:'r1'}));
 const board={...snapshot(ready),snapshotId:'s1',tasks,blocked:[],unknownIds:[]};
 const bindings=['a','b'].map(id=>ref(id,{taskId:'task-'+id,attempt:'attempt-'+id,flowAttempt:'attempt-'+id}));
 const result=dispatchDeficit(board,bindings,scope);
 assert.equal(result.snapshotId,'s1');
 assert.deepEqual(result.eligibleIds,['a','b','c']);
 assert.deepEqual(result.boundIds,['a','b']);
 assert.deepEqual(result.deficitIds,['c']);
 assert.deepEqual(result.blocked,[]);
 assert.deepEqual(result.unknownIds,[]);
});

test('stale attempts and mirror or main bindings cannot clear a deficit',()=>{
 const business=snapshot([ref('a')]);
 for(const extra of [{attempt:'old',flowAttempt:'new'},{attempt:'a',flowAttempt:'a',origin:'auto'},{attempt:'a',flowAttempt:'a',role:'main'}]){
  const result=dispatchDeficit(business,[ref('a',{taskId:'t',...extra})],scope);
  assert.deepEqual(result.deficitIds,['a']);
 }
});

test('scheduler does not use a main or mirror instance as a business binding',()=>{
 for(const extra of [{role:'main'},{role:'developer',origin:'auto'}]){
  const item=ref('a',{...extra,status:'RUNNING',attempt:'x',instance:'worker',attempts:[{attempt:'x',version:'v',instance:'worker',trustedBinding:true}]});
  const result=schedule({ok:true,items:[item],next:[],jobs:[],plans:[scope],businessSnapshot:snapshot([ref('a')])});
  assert.deepEqual(result.dispatchPlan.deficitIds,['a']);
 }
});

test('all board tasks must match the current scope',()=>{
 const ready=[ref('a')];
 const tasks=[ref('a'),ref('b',{goal:'other'})];
 assert.equal(dispatchDeficit({...snapshot(ready),tasks},[],scope).status,'unknown');
});

test('board review IDs remain inventory and do not create review work',()=>{
 const tasks=[ref('needs-review',{status:'review',depends:[],writeScope:[],resource:null,owner:null,revision:'r1'})];
 const businessSnapshot={...snapshot([]),snapshotId:'s1',tasks,blocked:['blocked'],unknownIds:['needs-review'],reviewIds:['needs-review']};
 const state={ok:true,items:[],next:[],jobs:[],plans:[scope],businessSnapshot};
 const result=schedule(state);
 assert.equal(result.action,'wait');
 assert.deepEqual(result.reviewQueue,[]);
 assert.deepEqual(result.dispatchPlan.blocked,['blocked']);
 assert.deepEqual(result.dispatchPlan.unknownIds,['needs-review']);
 const repeat=schedule({...state,businessSnapshot:{...businessSnapshot,digest:'body-timestamp-changed',readAt:'2027-01-01T00:01:00Z'}});
 assert.equal(repeat.progress,result.progress);
});

test('started formal work without successor or trustworthy running evidence enters review',()=>{
 const i=ref('a',{role:'developer',status:'RUNNING',attempt:'x',attempts:[{attempt:'x',version:'v',startedAt:'2027-01-01T00:00:00Z'}]});
 const plan={...scope,ids:['a','b'],terminalIds:[]};
 const state={ok:true,items:[i],next:[],jobs:[],plans:[plan]};
 assert.equal(schedule(state).reviewQueue[0]?.reason,'continuation_gap');
 const successor=ref('b',{role:'developer',authorization:'allowed',status:'READY',depends:['a']});
 assert.deepEqual(schedule({...state,items:[i,successor]}).reviewQueue,[]);
 assert.deepEqual(schedule({...state,plans:[{...plan,terminalIds:['a']}]}).reviewQueue,[]);
 assert.deepEqual(schedule({...state,items:[{...i,origin:'auto'}]}).reviewQueue,[]);
});

test('mirror job anomalies require an exact trusted binding and deduplicate',()=>{
 const i=ref('a',{origin:'auto',status:'RUNNING',attempt:'x',instance:'worker',attempts:[{attempt:'x',version:'v',instance:'worker',trustedBinding:true}]});
 const job=ref('a',{attempt:'x',bashId:'b',status:'unknown'});
 const state={ok:true,items:[i],next:[],jobs:[job,job],plans:[]};
 assert.equal(schedule(state).reviewQueue.length,1);
 assert.equal(schedule({...state,items:[{...i,attempts:[]}]}).reviewQueue.length,0);
 assert.equal(schedule({...state,jobs:[{...job,version:'old'}]}).reviewQueue.length,0);
 assert.equal(schedule({...state,jobs:[]}).reviewQueue.length,0);
});

test('trusted mirror Task failure enters review, absent signal does not',()=>{
 const i=ref('m',{origin:'auto',status:'RUNNING',attempt:'x',instance:'worker',attempts:[{attempt:'x',version:'v',instance:'worker',trustedBinding:true}]});
 const state={ok:true,items:[i],next:[],jobs:[],plans:[]};
 assert.equal(schedule(state).reviewQueue.length,0);
 assert.equal(schedule({...state,items:[{...i,observed:{reason:'failed',attempt:'x',instance:'worker'}}]}).reviewQueue[0]?.reason,'task_failed');
 assert.equal(schedule({...state,items:[{...i,observed:{reason:'failed',attempt:'old',instance:'worker'}}]}).reviewQueue.length,0);
 assert.equal(schedule({...state,items:[{...i,status:'UNKNOWN',needsCheck:true,reason:'task_output_error'}]}).reviewQueue[0]?.reason,'task_output_error');
 assert.equal(schedule({...state,items:[{...i,status:'UNKNOWN',needsCheck:true,reason:'task_output_error',attempts:[]}]}).reviewQueue.length,0);
});

test('release causes a fresh continuation evaluation',()=>{
 const i=ref('a',{role:'main',status:'RUNNING',attempt:'x',instance:'worker',attempts:[{attempt:'x',version:'v',instance:'worker',trustedBinding:true,startedAt:'2027-01-01T00:00:00Z'}]});
 const job=ref('a',{attempt:'x',bashId:'b',status:'running'});
 const state={ok:true,items:[i],next:[],jobs:[job],plans:[{...scope,ids:['a'],terminalIds:[]}]};
 assert.deepEqual(schedule(state).reviewQueue,[]);
 assert.equal(schedule({...state,jobs:[]}).reviewQueue[0]?.reason,'continuation_gap');
});

test('progress preserves new events while ignoring readAt-only changes',()=>{
 const businessSnapshot=snapshot([ref('a')]);
 const event=ref('b',{kind:'waiting',reason:'readAt=2027-01-01T00:00:00Z'});
 const state={ok:true,items:[],next:[event],jobs:[],plans:[scope],businessSnapshot};
 const first=schedule(state);
 assert.equal(first.progress,schedule({...state,next:[{...event,reason:'readAt=2027-01-01T00:01:00Z'}]}).progress);
 assert.notEqual(first.progress,schedule({...state,next:[{...event,kind:'check'}]}).progress);
});

test('same deficit ignores unrelated completion and old mirror changes, but new anomalies and due work matter',()=>{
 const base={ok:true,items:[ref('done',{status:'RUNNING',attempt:'x'}),ref('mirror',{origin:'auto',status:'DONE'})],next:[ref('done',{kind:'waiting'})],jobs:[],plans:[scope],businessSnapshot:snapshot([ref('a')])};
 const first=schedule(base,{now:Date.parse('2027-01-01T00:00:00Z')});
 const changed={...base,next:[],items:[{...base.items[0],status:'DONE',attempt:'y'}, {...base.items[1],status:'RUNNING'}],businessSnapshot:{...base.businessSnapshot,digest:'new-body',readAt:'2027-01-01T00:01:00Z'}};
 assert.equal(schedule(changed).progress,first.progress);
 const lost=ref('lost',{status:'UNKNOWN',observed:{reason:'lost',attempt:'z'},attempt:'z'});
 assert.notEqual(schedule({...changed,items:[...changed.items,lost]}).progress,first.progress);
 const waiting=ref('due',{kind:'waiting',checkAt:'2027-01-01T00:01:00Z'});
 const before=schedule({...base,next:[waiting]},{now:Date.parse('2027-01-01T00:00:00Z')});
 const after=schedule({...base,next:[waiting]},{now:Date.parse('2027-01-01T00:02:00Z')});
 assert.notEqual(before.progress,after.progress);
});

test('real handoff sends once across replies for an unchanged deficit',async()=>{
 const {createHandoff}=await import('../handoff.mjs');
 const data=new Map(),sent=[];let chain=Promise.resolve();
 const store={get:(k,v)=>structuredClone(data.get(k)??v),set:(k,v)=>data.set(k,structuredClone(v)),exclusive(fn){const p=chain.then(fn);chain=p.catch(()=>{});return p}};
 const now=Date.now(),owner='owner',request='接手本项目并持续推进开发任务直到全部交付。';
 const message=(id,role,text,metadata={})=>({id,metadata,createdAt:new Date(now-20000).toISOString(),message:{role,parts:[{type:'text',text}]}});
 const thread={id:owner,model:'m',workspaceId:'w',metadata:{activePath:['u','a']},messages:[message('u','user',request,{source:'app'}),message('a','assistant','done',{turnEndReason:'stop'})]};
 const run={id:owner,state:'done',busy:false,activity:{generating:false,goalRunning:false,sending:0,queuedSteers:0,pendingResumes:0,backgroundTasks:0,backgroundShells:0}};
 const hostRef=(id,extra={})=>ref(id,{version:'auto1',...extra}),hostScope={...scope,version:'auto1'};
 const state={ok:true,items:[hostRef('intake',{role:'project-manager',status:'DONE',attempt:'old',createdAt:new Date(now-20000).toISOString()})],next:[],jobs:[],plans:[{...hostScope,ids:['intake'],automatic:true}],businessSnapshot:{...snapshot([hostRef('a')]),...hostScope}};
 const api=async(path,body)=>{if(path.endsWith('/send')){sent.push(body);return {ok:true,started:true,threadId:owner,model:'m'}}if(path.endsWith('/run-status'))return run;if(path==='subagents')return {subagents:[]};return thread};
 const h=createHandoff({store,control:{inspect:async()=>state},policy:async()=>({daily:true,enabledAt:now-30000}),api,now:()=>now,interval:0});
 try{
  await h.message({threadId:owner,content:request});await h.tick();assert.equal(sent.length,1);
  thread.messages.push(message('u2','user',sent[0].text,{automated:true,source:'thread-send'}),message('a2','assistant','done',{turnEndReason:'stop'}));thread.metadata.activePath.push('u2','a2');
  state.items[0].attempt='new';state.businessSnapshot.digest='new-body';state.businessSnapshot.readAt='2027-01-01T00:01:00Z';
  await h.tick();assert.equal(sent.length,1);
  state.items.push(hostRef('lost',{status:'UNKNOWN',attempt:'z',observed:{reason:'lost',attempt:'z'}}));
  await h.tick();assert.equal(sent.length,2);
 }finally{h.dispose()}
});

test('qualified board review IDs request a read-only inventory',async()=>{
 const {readBusinessSnapshot,qualifyBusinessSnapshot}=await import('../business-tasks.mjs');
 const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
 const shard={schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'unmatched',state:'review'}]};
 const raw=await readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
 const state={ok:true,items:[],next:[],jobs:[],plans:[{...scope,closed:false,ids:[]}]};
 const businessSnapshot=qualifyBusinessSnapshot(raw,state);
 assert.equal(businessSnapshot.qualified,true);assert.deepEqual(businessSnapshot.reviewIds,['unmatched']);
 const result=schedule({...state,businessSnapshot});
 assert.equal(result.action,'send');assert.deepEqual(result.reviewQueue.map(x=>[x.id,x.reason]),[['unmatched','business_review']]);
});