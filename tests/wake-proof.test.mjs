import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandoff} from '../handoff.mjs';

function fixture(mode='valid'){
 const owner='owner',project='p',goal='g',version='auto1',model='m',workspace='w';
 const request='接手本项目并持续推进开发任务直到全部交付。',data=new Map(),sent=[];let chain=Promise.resolve();
 const store={get:(k,v)=>structuredClone(data.get(k)??v),set:(k,v)=>data.set(k,structuredClone(v)),exclusive(fn){const p=chain.then(fn);chain=p.catch(()=>{});return p}};
 const message=(id,role,text,metadata={})=>({id,metadata,createdAt:new Date(Date.now()-20000).toISOString(),message:{role,parts:[{type:'text',text}]}});
 const thread={id:owner,model,workspaceId:workspace,metadata:{activePath:['u','a']},messages:[message('u','user',request,{source:'app'}),message('a','assistant','继续',{turnEndReason:'stop'})]};
 const run={id:owner,state:'done',busy:false,activity:{generating:false,queuedSteers:0,pendingResumes:0,backgroundTasks:0,backgroundShells:0,sending:0,goalRunning:false}};
 const item={project,goal,version,id:'intake',role:'project-manager',status:'READY'};
 const state={ok:true,items:[item],next:[{...item,kind:'ready'}],plans:[{project,goal,version,ids:['intake'],automatic:true,closed:false}],jobs:[]};
 const api=async(path,body)=>{if(path.endsWith('/send')){sent.push(body);return mode==='unknown'?{ok:false,requestId:'r1'}:{ok:true,started:true,threadId:owner,model,requestId:'r'+sent.length}}if(path.endsWith('/run-status'))return run;if(path==='subagents')return {subagents:[]};return thread};
 const options={store,control:{inspect:async()=>state},policy:async()=>({daily:true,enabledAt:Date.now()-100000,trials:[]}),api,now:()=>Date.now()+15000,interval:0};
 const append=(m)=>{thread.messages.push(m);thread.metadata.activePath.push(m.id)};
 return {owner,request,sent,thread,state,item,options,append,message};
}

test('accepted request with a text-only linked turn retries the still-ready obligation once across restart',async()=>{
 const f=fixture(),h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});await h.tick();assert.equal(f.sent.length,1);
 f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:'r1'}));f.append(f.message('answer','assistant','已知晓',{turnEndReason:'stop'}));h.dispose();
 const restarted=createHandoff(f.options);await restarted.tick();assert.equal(f.sent.length,2);
 f.append(f.message('auto2','user',f.sent[1].text,{automated:true,requestId:'r2'}));f.append(f.message('answer2','assistant','已知晓',{turnEndReason:'stop'}));await restarted.tick();assert.equal(f.sent.length,2);restarted.dispose();
});

test('unconfirmed or unrelated requests and turns with tool calls never replay',async()=>{
 for(const mode of ['unknown','unrelated','tool']){
  const f=fixture(mode),h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});await h.tick();assert.equal(f.sent.length,1,mode);
  f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:mode==='tool'?'r1':'other'}));
  const answer=f.message('answer','assistant','已知晓',{turnEndReason:'stop'});if(mode==='tool')answer.message.parts.push({type:'tool-call',toolName:'Task'});f.append(answer);
  await h.tick();await h.tick();assert.equal(f.sent.length,1,mode);h.dispose();
 }
});

test('business deficit remains recoverable after a linked text-only reply',async()=>{
 const f=fixture(),h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});
 f.state.items=[];f.state.next=[];f.state.businessSnapshot={source:'trusted-test',revision:'r',digest:'d',readAt:new Date().toISOString(),project:'p',goal:'g',version:'auto1',complete:true,total:1,ready:[{project:'p',goal:'g',version:'auto1',id:'business'}]};
 await h.tick();assert.equal(f.sent.length,1);f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:'r1'}));f.append(f.message('answer','assistant','已知晓',{turnEndReason:'stop'}));
 await h.tick();assert.equal(f.sent.length,2);h.dispose();
});

test('approval or running child blocks recovery until cleared',async()=>{
 for(const mode of ['approval','child']){
  const f=fixture();let blocked=false;const api=f.options.api;f.options.api=async(path,body)=>path==='subagents'&&blocked?{subagents:[{parentThreadId:f.owner,state:'running'}]}:path.endsWith('/run-status')&&blocked&&mode==='approval'?{...(await api(path,body)),activity:{...(await api(path,body)).activity,awaitingApproval:true}}:api(path,body);
  const h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});await h.tick();f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:'r1'}));f.append(f.message('answer','assistant','已知晓',{turnEndReason:'stop'}));
  blocked=true;await h.tick();assert.equal(f.sent.length,1,mode);blocked=false;await h.tick();assert.equal(f.sent.length,2,mode);h.dispose();
 }
});

test('historical stopped grant stays inactive and exposes review and release conditions',async()=>{
 const f=fixture(),h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});
 const state=await f.options.store.get('alma-flow:autonomy');state.owners[0].grants[0].reason='stopped';await f.options.store.set('alma-flow:autonomy',state);
 await h.tick();const status=await h.status(f.owner);assert.equal(f.sent.length,0);assert.equal(status.reason,'stopped');assert.equal(status.stoppedReview.status,'pending');assert.match(status.stoppedReview.releaseCondition,/authorization/);h.dispose();
});

test('a trusted existing task binding cannot be recovered as unstarted',async()=>{
 const f=fixture(),h=createHandoff(f.options);await h.message({threadId:f.owner,content:f.request});await h.tick();
 f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:'r1'}));f.append(f.message('answer','assistant','已知晓',{turnEndReason:'stop'}));
 Object.assign(f.item,{instance:'worker',attempt:'a1',attempts:[{attempt:'a1',instance:'worker',version:'auto1',trustedBinding:true}]});
 await h.tick();assert.equal(f.sent.length,1);h.dispose();
});


test('a linked read-only board turn recovers once; writes, cancellation and ambiguous activity stay silent',async()=>{
 for(const mode of ['board','status','error','cancelled','claim','unknown','mixed','intervening']){
  const f=fixture(),first=createHandoff(f.options);await first.message({threadId:f.owner,content:f.request});await first.tick();first.dispose();
  f.append(f.message('auto','user',f.sent[0].text,{automated:true,requestId:'r1'}));
  if(mode==='intervening')f.append(f.message('human','user','暂停',{source:'app'}));
  const a=f.message('answer','assistant','read',{turnEndReason:['error','cancelled'].includes(mode)?mode:'stop'});
  if(mode!=='error')a.message.parts.push({type:'tool-call',toolName:'plugin--alma-flow--work',args:{action:['status','claim','unknown'].includes(mode)?mode:'board'}});
  if(mode==='mixed')a.message.parts.push({type:'tool-call',toolName:'Task',args:{}});
  f.append(a);
  if(mode==='error'){
   const b={...f.item,id:'other'};f.state.items.push(b);f.state.next.push({...b,kind:'ready'});f.state.plans[0].ids.push(b.id);
  }
  for(let i=0;i<3;i++){const h=createHandoff(f.options);await h.tick();h.dispose()}
  assert.equal(f.sent.length,['board','status','error'].includes(mode)?2:1,mode);
 }
});


test('a second failed read-only turn does not suppress an independent new obligation',async()=>{
 for(const addNew of [false,true]){
  const f=fixture();const first=createHandoff(f.options);await first.message({threadId:f.owner,content:f.request});await first.tick();first.dispose();
  for(let i=1;i<=2;i++){
   f.append(f.message(`auto${i}`,'user',f.sent[i-1].text,{automated:true,requestId:`r${i}`}));
   const response=f.message(`answer${i}`,'assistant','read',{turnEndReason:'error'});
   response.message.parts.push({type:'tool-call',toolName:'plugin--alma-flow--work',args:{action:'board'}});f.append(response);
   if(i===2&&addNew){
    const b={...f.item,id:'new'};f.state.items.push(b);f.state.plans[0].ids.push(b.id);
    Object.assign(f.item,{status:'RUNNING',instance:'worker',attempt:'a1',attempts:[{version:'auto1',attempt:'a1',instance:'worker',trustedBinding:true}]});
    f.state.next=[{...f.item,kind:'inflight'},{...b,kind:'ready'}];
   }
   for(let n=0;n<3;n++){const h=createHandoff(f.options);await h.tick();h.dispose()}
   assert.equal(f.sent.length,i===2&&addNew?3:2);
  }
 }
});
