import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHandoff} from '../handoff.mjs';

function fixture(){
 const owner='owner', workspace='workspace', model='model', now=1700000000000;
 const data=new Map(), sent=[], reviews=[]; let lock=Promise.resolve();
 const store={get:async(k,v)=>structuredClone(data.get(k)??v),set:async(k,v)=>data.set(k,structuredClone(v)),exclusive(fn){const p=lock.then(fn);lock=p.catch(()=>{});return p}};
 const message=(id,role,text,time,metadata={})=>({id,createdAt:new Date(time).toISOString(),metadata,message:{role,parts:[{type:'text',text}]}});
 const origin=message('origin','user','既有项目',now-1000,{source:'app'});
 const thread={id:owner,workspaceId:workspace,model,metadata:{activePath:['origin','answer']},messages:[origin,message('answer','assistant','处理中',now-9000,{turnEndReason:'stop'})]};
 const run={id:owner,state:'done',busy:false,activity:{generating:false,goalRunning:false,sending:0,queuedSteers:0,pendingResumes:0,backgroundTasks:0,backgroundShells:0}};
 const plan={project:'p',goal:'g',version:'v1',closed:false};
 const item={...plan,id:'work',status:'READY'};
 const state={ok:true,plans:[plan],items:[item],next:[{id:'work',kind:'ready'}],jobs:[]};
 const policy={existing:[{owner,workspace,model,project:'p',goal:'g',version:'v1',origin:'origin',authorizedAt:now}]};
 const opts={store,control:{inspect:async()=>state},policy:async()=>policy,now:()=>now+20000,interval:0,onReview:async(...args)=>reviews.push(args),api:async(path,body)=>{if(path.endsWith('/send')){sent.push(body);return {ok:true,started:true,threadId:owner,model}}if(path.endsWith('/run-status'))return run;if(path==='subagents')return {subagents:[]};return thread}};
 return {owner,now,thread,run,state,item,policy,opts,sent,reviews,message,store};
}

test('existing 策略按原消息、线程、工作区和模型精确恢复，无次数与期限限制',async()=>{
 const f=fixture(),h=createHandoff(f.opts);await h.tick();
 const grant=await h.status(f.owner);
 assert.equal(grant?.origin,'origin');assert.equal(f.sent.length,1);
 assert.equal(grant.limit,undefined); assert.equal(grant.expiresAt,undefined);
 assert.equal(f.reviews.length>0,true);assert.match(f.sent[0].text,/查 board.*按.*处理.*无未完成.*收尾/);assert.equal(f.sent[0].text.split('\n').length,1);assert.doesNotMatch(f.sent[0].text,/待核\s*\d|eligible=|缺派\s*\d/);h.dispose();
});

test('错误锚点、范围和授权时间不能恢复',async()=>{
 for(const kind of ['origin','workspace','model','goal','version','time','source']){
  const f=fixture();if(kind==='source')f.thread.messages[0].metadata.source='thread-send';else if(kind==='time')f.policy.existing[0].authorizedAt=f.now-2000;else f.policy.existing[0][kind]='wrong';
  const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,0,kind);assert.equal(await h.status(f.owner),null,kind);h.dispose();
 }
});

test('撤销后恢复策略不能复活授权，显式撤销停止全部自动投递',async()=>{
 const f=fixture(),h=createHandoff(f.opts);await h.tick();await h.revoke(f.owner);h.dispose();
 const q=createHandoff(f.opts);await q.tick();assert.equal((await q.status(f.owner)).reason,'revoked');assert.equal(f.sent.length,1);q.dispose();
});

test('插件不再按固定词句判断本人消息，只由模型语义判断后调用停止动作',async()=>{
 for(const text of ['暂停开发','切换项目继续','为什么 4442 还卡着的？','现在的并行度完全不够啊','帮我部署其他项目']){
  const f=fixture(),m=f.message('later','user',text,f.now+1000,{source:'app'});f.thread.messages.push(m,f.message('later-answer','assistant','处理中',f.now+2000,{turnEndReason:'stop'}));f.thread.metadata.activePath.push(m.id,'later-answer');
  const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,1,text);assert.equal((await h.status(f.owner)).reason,null,text);h.dispose();
 }
});

test('仅后台任务时可由调度器补位；生成、发送、排队与原生唤醒仍禁止',async()=>{
 for(const kind of ['backgroundTasks','backgroundShells','generating','sending','queuedSteers','pendingResumes','goalRunning']){
  const f=fixture();f.run.activity[kind]=kind==='generating'||kind==='goalRunning'?true:1;f.run.busy=true;let calls=0;
  f.opts.schedule=async()=>{calls++;return {action:'send',progress:'p',reason:'ready'}};
  const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,kind.startsWith('background')?1:0,kind);if(kind!=='goalRunning')assert.ok(calls>0,kind);h.dispose();
 }
});

test('仅自动计划可在生成中复核一次，撤销后不发送',async()=>{
 for(const kind of ['valid','ambiguous','revoked']){
  const f=fixture();if(kind==='ambiguous')f.state.plans.push({...f.state.plans[0]});
  const h=createHandoff(f.opts);if(kind==='revoked')await h.revoke(f.owner);await h.tick();
  assert.equal(f.reviews.length,kind==='valid'?1:0,kind);if(kind==='valid')assert.equal(f.reviews[0][3].origin,'origin');h.dispose();
 }
});

test('无次数上限：持续接续超过原 8 次与 24 小时后仍按状态可继续',async()=>{
 const f=fixture();let now=f.now;
 f.opts.now=()=>now;
 const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,1);
 for(let i=2;i<=12;i++){
  now=f.now+(i-1)*3600000;
  f.thread.messages.push(f.message('reply'+i,'assistant','继续处理',now,{turnEndReason:'stop'}));f.thread.metadata.activePath.push('reply'+i);
  f.state.jobs=[{id:'job'+i,status:'notice'}];
  now+=15000; await h.tick();
 }
 assert.equal(f.sent.length,12);const g=await h.status(f.owner);assert.equal(g.used,12);assert.equal(g.reason,null);assert.equal(g.limit,undefined);assert.equal(g.expiresAt,undefined);h.dispose();
});

test('台账长期不变不再自动停机，仍按可执行状态继续补位',async()=>{
 const f=fixture(),{schedule}=await import('../schedule.mjs');f.opts.schedule=schedule;
 const progress=schedule(f.state).progress;
 await f.store.set('review:'+f.owner,{[JSON.stringify(['p','g'])]:{project:'p',goal:'g',at:f.now-1900000,progress,promised:true}});
 const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,1);assert.equal((await h.status(f.owner)).reason,null);h.dispose();
});

test('项目继承仍须明确选择、旧计划关闭且源授权一致',async()=>{
 for(const mode of ['allowed','default','other','open','revoke','automated','different']){
  const f=fixture();if(mode!=='default')f.policy.existing[0].scope='project';const h=createHandoff(f.opts);await h.tick();const first=await h.status(f.owner);assert.equal(first.used,1);
  if(mode==='revoke')await h.revoke(f.owner);h.dispose();
  const start=f.now+11000;f.state.plans[0].closed=mode!=='open';
  const next={project:mode==='other'?'different':'p',goal:'new',version:'auto1',automatic:true,closed:false};
  f.state.plans.push(next);f.state.items.push({...next,id:'intake',role:'project-manager',status:'READY',createdAt:new Date(start).toISOString()});
  f.state.next=[{...next,id:'intake',kind:'ready'}];
  const text='接手新项目，持续推进开发直到交付';f.thread.messages.push(f.message('request2','user',text,start,{source:'app',automated:mode==='automated'}),f.message('reply2','assistant','处理中',start+100,{turnEndReason:'stop'}));f.thread.metadata.activePath.push('request2','reply2');
  if(mode==='different')f.thread.workspaceId='new-workspace';
  f.opts.control.inspect=async(owner,filter)=>filter?{...f.state,items:f.state.items.filter(i=>i.goal===filter.goal),plans:f.state.plans.filter(p=>p.goal===filter.goal)}:f.state;
  const q=createHandoff(f.opts);await q.tick();const g=await q.status(f.owner);assert.equal(f.sent.length,mode==='allowed'?2:1,mode);
  assert.equal(g.used,mode==='allowed'?2:1);q.dispose();
 }
});

test('ACCESS1 默认不继承：跨线程、跨工作区、改版与非本人来源一律不投递',async()=>{
 for(const scenario of ['owner','workspace','version','source','not-inherited']){
  const f=fixture();
  if(scenario==='owner')f.thread.id='other-owner';
  if(scenario==='workspace')f.thread.workspaceId='another-workspace';
  if(scenario==='version')f.state.plans[0].version='v2';
  if(scenario==='source')f.thread.messages[0].metadata.automated=true;
  if(scenario==='not-inherited'){f.state.plans[0].goal='another-goal';f.item.goal='another-goal'}
  const h=createHandoff(f.opts);await h.tick();assert.equal(f.sent.length,0,scenario);assert.equal(await h.status(f.owner),null,scenario);h.dispose();
 }
});

test('新增原生消息后再次检查回执，未变化时不反复处理',async()=>{
 const f=fixture(),h=createHandoff(f.opts);await h.tick();await h.tick();assert.equal(f.reviews.length,1);
 f.thread.messages.push(f.message('n','user','native',f.now+1000,{automated:true,source:'background-resume'}));f.thread.metadata.activePath.push('n');await h.tick();assert.equal(f.reviews.length,2);h.dispose();
});
