import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAutonomy} from '../autonomy.mjs';
import {createHandoff} from '../handoff.mjs';
import {schedule} from '../schedule.mjs';

function storeFixture() {
  const data=new Map(); let queue=Promise.resolve();
  return {data,store:{get:async(k,d)=>structuredClone(data.get(k)??d),set:async(k,v)=>data.set(k,structuredClone(v)),exclusive(fn){const p=queue.then(fn);queue=p.catch(()=>{});return p;}}};
}
const grant={project:'p',goal:'g',version:'v',workspace:'w',model:'m',origin:'u',trial:true};

test('T01 NOT_SENT releases reservation without revoking authorization',async()=>{
 const {store}=storeFixture();let sends=0;
 const a=createAutonomy({store,inspect:async()=>({action:'send',turn:'t',progress:'p'}),send:async()=>{sends++;return {status:'NOT_SENT',reason:'host_busy'};}});
 await a.grant('owner',grant);await a.tick('owner');
 const status=await a.status('owner');assert.equal(sends,1);assert.equal(status.reason,null);assert.equal(status.used,0);assert.equal(status.pending,null);
});

test('T02 reserved phase recovers after reload; unknown phase is checked but never replayed',async()=>{
 const {store,data}=storeFixture();let sends=0,checks=0;
 const options={store,inspect:async()=>({action:'send',turn:'t',progress:'p'}),send:async()=>{sends++;return {status:'ACCEPTED'};},recover:async()=>{checks++;return {status:'UNKNOWN'};}};
 const a=createAutonomy(options);await a.grant('owner',grant);
 const state=data.get('alma-flow:autonomy');const g=state.owners[0].grants[0];g.pending='t';g.pendingPhase='reserved';g.used=1;g.progress='p';state.owners[0].turns.push('t');data.set('alma-flow:autonomy',state);
 await createAutonomy(options).tick('owner');assert.equal(sends,1);
 const state2=data.get('alma-flow:autonomy');const g2=state2.owners[0].grants[0];g2.pending='unknown';g2.pendingPhase='sending';state2.owners[0].turns.push('unknown');data.set('alma-flow:autonomy',state2);
 const b=createAutonomy(options);await b.tick('owner');await b.tick('owner');assert.equal(sends,1);assert.ok(checks>0);assert.equal((await b.status('owner')).reason,null);
});

test('T07 old auto mirror alone cannot trigger business dispatch',()=>{
 const item={project:'p',goal:'g',version:'auto1',id:'auto:legacy',role:'developer',status:'CLAIMED',origin:'auto'};
 const decision=schedule({ok:true,items:[item],next:[],plans:[{automatic:true,closed:false}],jobs:[]});
 assert.notEqual(decision.reason,'auto_work');assert.equal(decision.action,'wait');
});

test('T15 self-reported bindings cannot clear a verified business dispatch deficit',()=>{
 const items=['a','b','c'].map(id=>({project:'p',goal:'g',version:'v',id,status:'READY'}));
 const unknown=schedule({ok:true,items:[],next:[],jobs:[],plans:[]});assert.equal(unknown.dispatchGap.status,'unknown');
 const businessSnapshot={complete:true,source:'test-source',revision:'v1',digest:'d1',readAt:'2026-12-31T00:00:00Z',total:3,project:'p',goal:'g',version:'v',ready:items,bindings:[items[0]]};
 const state={ok:true,items,next:items.map(i=>({...i,kind:'ready'})),jobs:[],plans:[],currentScope:{project:'p',goal:'g',version:'v'},businessSnapshot};
 for(let tick=0;tick<3;tick++){const result=schedule(state);assert.equal(result.dispatchGap.status,'known');assert.deepEqual(result.dispatchGap.unfulfilled.map(x=>x.id),['a','b','c']);}
});

test('T01 handoff fourth run-status turns busy before send',async()=>{
 const {store}=storeFixture(),owner='owner',now=Date.now()+15000,request='接手本项目并持续推进开发任务直到全部交付。';let reads=0,sends=0;
 const message=(id,role,text,metadata={})=>({id,metadata,createdAt:new Date(now-15000).toISOString(),message:{role,parts:[{type:'text',text}]}});
 const thread={id:owner,model:'m',workspaceId:'w',metadata:{activePath:['u','a']},messages:[message('u','user',request,{source:'app'}),message('a','assistant','工作仍在继续',{turnEndReason:'stop'})]};
 const item={project:'p',goal:'g',version:'auto1',id:'intake',role:'project-manager',status:'READY'};
 const state={ok:true,items:[item],next:[{...item,kind:'ready'}],plans:[{project:'p',goal:'g',version:'auto1',automatic:true,closed:false}],jobs:[]};
 const run={id:owner,state:'done',busy:false,activity:{generating:false,queuedSteers:0,pendingResumes:0,backgroundTasks:0,backgroundShells:0,sending:0,goalRunning:false}};
 const api=async path=>{if(path.endsWith('/send')){sends++;return {ok:true,threadId:owner,model:'m',started:true};}if(path.endsWith('/run-status')){if(++reads===4)return {...run,busy:true,activity:{...run.activity,generating:true}};return run;}if(path==='subagents')return {subagents:[]};return thread;};
 const h=createHandoff({store,control:{inspect:async()=>state},policy:async()=>({daily:true,enabledAt:now-60000,trials:[]}),api,now:()=>now,interval:0});
 await h.message({threadId:owner,content:request});await h.tick();const status=await h.status(owner);assert.equal(reads,4);assert.equal(sends,0);assert.equal(status.reason,null);assert.equal(status.used,0);h.dispose();
});


test('T05 successful notice never observes success before or after failed terminal',async()=>{
 const {createJobs}=await import('../jobs.mjs');const {reconcileReceipts}=await import('../receipts.mjs');
 for(const noticeFirst of [true,false]){
  const {store}=storeFixture(),attempt=crypto.randomUUID(),shell=crypto.randomUUID(),owner='owner',at=Date.now()+3000,calls=[];
  const item={project:'p',goal:'g',id:'i',version:'v',attempt,role:'main',instance:owner,status:'RUNNING',origin:'auto',attempts:[{attempt,version:'v',instance:owner,trustedBinding:true,startedAt:new Date(at-20000).toISOString()}]};
  const ledger=async(_owner,input)=>{if(input.action==='status')return {ok:true,items:[item]};calls.push(input);return {ok:true};};
  const jobs=createJobs(store,ledger),launch={tool:'Bash',context:{threadId:owner},args:{description:'flow-attempt='+attempt}};
  await jobs.before(launch,{});await jobs.after({...launch,result:{bash_id:shell,status:'running'}});
  const notice={id:'n',createdAt:new Date(at).toISOString(),metadata:{source:'background-resume',automated:true},message:{role:'user',parts:[{type:'text',text:`<system-reminder>A background task you started has finished while you were idle:\n  • [shell] "work" (id: ${shell}) ✅ succeeded; read full output with BashOutput\nRetrieve output</system-reminder>`}]}};
  const terminal={id:'t',createdAt:new Date(at).toISOString(),message:{role:'assistant',parts:[{type:'tool-BashOutput',state:'output-available',input:{bash_id:shell},output:{bash_id:shell,running:false,exitCode:1}}]}};
  const messages=[];const reconcile=async m=>{messages.push(m);return reconcileReceipts({owner,thread:{id:owner,metadata:{activePath:messages.map(x=>x.id)},messages},ledger,jobs,now:at+1000});};
  await reconcile(noticeFirst?notice:terminal);await reconcile(noticeFirst?terminal:notice);
  assert.equal((await jobs.list(owner))[0].status,'failed');assert.equal((await jobs.list(owner))[0].exitCode,1);assert.equal(calls.some(x=>x.reason==='succeeded'),false);assert.equal(calls.at(-1)?.reason,'failed');
 }
});

test('T08 schedule host_busy cannot be bypassed by automatic handoff',async()=>{
 const {store}=storeFixture(),owner='owner',now=Date.now()+15000,request='接手本项目并持续推进开发任务直到全部交付。';let sends=0;
 const message=(id,role,text,metadata={})=>({id,metadata,createdAt:new Date(now-15000).toISOString(),message:{role,parts:[{type:'text',text}]}});
 const thread={id:owner,model:'m',workspaceId:'w',isGenerating:true,metadata:{activePath:['u','a']},messages:[message('u','user',request,{source:'app'}),message('a','assistant','等待',{turnEndReason:'stop'})]};
 const item={project:'p',goal:'g',version:'auto1',id:'intake',role:'project-manager',status:'CLAIMED',origin:'auto'};
 const state={ok:true,items:[item],next:[],plans:[{project:'p',goal:'g',version:'auto1',automatic:true,closed:false}],jobs:[]};
 const run={id:owner,state:'running',busy:true,activity:{generating:true,queuedSteers:0,pendingResumes:2,backgroundTasks:0,backgroundShells:0,sending:0,goalRunning:false}};
 const api=async path=>{if(path.endsWith('/send')){sends++;return {ok:true,threadId:owner,model:'m',started:true};}if(path.endsWith('/run-status'))return run;if(path==='subagents')return {subagents:[]};return thread;};
 const h=createHandoff({store,control:{inspect:async()=>state},policy:async()=>({daily:true,enabledAt:now-60000,trials:[]}),api,now:()=>now,interval:0,schedule});
 await h.message({threadId:owner,content:request});await h.tick();assert.equal(sends,0);assert.equal((await h.status(owner)).reason,null);h.dispose();
});

test('T08 interrupted resource claim exposes orphan diagnostic and keeps competing lock closed',async()=>{
 const {createLedger}=await import('../ledger.mjs');const {store}=storeFixture();const set=store.set;let fail=false;
 store.set=async(k,v)=>{if(fail&&k.startsWith('alma-flow:thread:')){fail=false;throw Error('injected interruption');}return set(k,v);};
 const ledger=createLedger(store),base={project:'p',goal:'g',version:'v'};
 for(const [id,resource] of [['a','r'],['b','r'],['c','independent']])assert.equal((await ledger('owner',{action:'add',...base,id,role:'developer',stage:'work',next:'dispatch',authorization:'local',resource})).ok,true);
 fail=true;assert.equal((await ledger('owner',{action:'claim',...base,id:'a'})).ok,false);
 const status=await ledger('owner',{action:'status',...base});
 assert.equal(status.next.find(x=>x.id==='a').diagnostic,'orphan_lock');assert.equal(status.next.find(x=>x.id==='b').kind,'waiting');assert.equal(status.next.find(x=>x.id==='c').kind,'ready');
 assert.equal((await ledger('owner',{action:'claim',...base,id:'b'})).ok,false);assert.equal((await ledger('owner',{action:'claim',...base,id:'c'})).ok,true);
});

test('T05 late failed terminal corrects legacy auto DONE while retaining success evidence',async()=>{
 const {createLedger}=await import('../ledger.mjs');const {createJobs}=await import('../jobs.mjs');const {reconcileReceipts}=await import('../receipts.mjs');
 const {store}=storeFixture(),ledger=createLedger(store,{strict:true}),owner='owner',shell=crypto.randomUUID();
 const base={project:'p',goal:'g',id:'legacy',version:'auto1',role:'main',stage:'后台执行',next:'verify',authorization:'仅跟踪当前会话已有操作，不新增授权'};
 const enrolled=await ledger(owner,{...base,action:'enroll'});assert.equal(enrolled.ok,true);const attempt=enrolled.item.attempt;
 assert.equal((await ledger(owner,{...base,action:'start',attempt,instance:owner})).ok,true);
 const jobs=createJobs(store,ledger),launch={tool:'Bash',context:{threadId:owner},args:{description:'flow-attempt='+attempt}};
 await jobs.before(launch,{});await jobs.after({...launch,result:{bash_id:shell,status:'running'}});
 assert.equal((await ledger(owner,{...base,action:'observe',attempt,instance:owner,reason:'succeeded',boundReceipt:true})).item.status,'DONE');
 const now=Date.now()+1000,thread={id:owner,metadata:{activePath:['terminal']},messages:[{id:'terminal',createdAt:new Date(now).toISOString(),message:{role:'assistant',parts:[{type:'tool-BashOutput',state:'output-available',input:{bash_id:shell},output:{bash_id:shell,running:false,exitCode:1}}]}}]};
 await reconcileReceipts({owner,thread,ledger,jobs,now:now+1000});
 const result=(await ledger(owner,{action:'status'})).items[0],job=(await jobs.list(owner))[0];
 assert.notEqual(result.status,'DONE');assert.equal(job.status,'failed');assert.equal(job.exitCode,1);
 assert.ok(JSON.stringify(result).includes('succeeded'));assert.ok(JSON.stringify(result).includes('failed'));
});

test('T02 revoked grant still reconciles an unknown delivery without a new send',async()=>{
 const {store}=storeFixture();let sends=0,checks=0;
 const options={store,inspect:async()=>({action:'send',turn:'t',progress:'p'}),send:async()=>{sends++;return {status:'UNKNOWN',requestId:'req'};},recover:async()=>{checks++;return {status:'ACCEPTED'};}};
 const a=createAutonomy(options);await a.grant('owner',grant);await a.tick('owner');await a.revoke('owner');
 await createAutonomy(options).tick('owner');const status=await a.status('owner');
 assert.equal(checks,1);assert.equal(sends,1);assert.equal(status.reason,'revoked');assert.equal(status.pending,null);
});