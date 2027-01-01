import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const entry = new URL('../main.mjs', import.meta.url);
const name = 'plugin--alma-flow--work';
async function boot(t, root) {
  assert.ok(fs.existsSync(entry), '必须提供可被宿主加载的入口');
  const {activate} = await import(entry);
  const hooks = new Map(), tools = new Map(), commands = new Map();
  const reg = map => (id, handler) => {map.set(id,handler);return {dispose:()=>map.delete(id)}};
  const storagePath=root??fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)),'.test-flow-'));
  if (!root) t.after(()=>fs.rmSync(storagePath,{recursive:true,force:true}));
  const run=await activate({id:'alma-flow',flowProfiles:async()=>['qa-delivery','developer','researcher','operator','project-manager'].map(id=>({id,enabled:true})),storagePath,events:{on:reg(hooks)},tools:{register:reg(tools)},commands:{register:reg(commands)}});
  const call=async (threadId, args, sessionId)=>{
    const out={};await hooks.get('tool.willExecute')({tool:name,context:{threadId,sessionId},args},out);
    return tools.get('work').execute(out.args??args,{threadId:''});
  };
  return {run,storagePath,call,hooks,tools,commands};
}
test('trigger command refuses missing or untrusted thread context',async t=>{
 const p=await boot(t),trigger=p.commands.get('trigger');assert.equal(typeof trigger,'function');
 for(const args of [[],[{threadId:'forged'}]])assert.deepEqual(await trigger(...args),{ok:false,status:'blocked',reason:'main_thread_context_required',message:'需要主线程上下文'});
 await p.run.dispose();
});
test('trigger command is declared in manifest',()=>{
 const manifest=JSON.parse(fs.readFileSync(new URL('../manifest.json',import.meta.url)));
 assert(manifest.contributes.commands.some(c=>c.id==='trigger'));
});
test('work trigger uses only its host-bound main thread',async t=>{
 const p=await boot(t);
 assert.deepEqual(await p.call('owner',{action:'trigger'}),{ok:false,status:'blocked',reason:'not_authorized'});
 assert.equal((await p.call('owner',{action:'trigger',threadId:'other'})).ok,false);
 assert.equal((await p.call('owner',{action:'trigger'},'subagent:child')).ok,false);
 await p.run.dispose();
});
test('pausing one work item does not revoke the goal grant',async t=>{
 const p=await boot(t);const {diskStore}=await import('../main.mjs');const {createAutonomy}=await import('../autonomy.mjs');
 const engine=createAutonomy({store:diskStore(p.storagePath),inspect:async()=>({action:'wait'}),send:async()=>true});
 await engine.grant('owner',{project:'p',goal:'g',version:'v',workspace:'w',model:'m',origin:'u',trial:true});
 const item={project:'p',goal:'g',id:'A',stage:'review',role:'qa-delivery',version:'v',next:'复验',authorization:'测试'};
 assert.equal((await p.call('owner',{...item,action:'add'})).ok,true);
 const paused=await p.call('owner',{project:'p',goal:'g',version:'v',id:'A',action:'pause',reason:'暂停此项'});assert.ok(paused.ok,JSON.stringify(paused));
 assert.equal((await engine.status('owner')).reason,null);await p.run.dispose();
});
test('规则稳定追加，保留原文，卸载后清除所有注册',async t=>{
  const {hooks,tools,run,commands}=await boot(t);
  const transform=hooks.get('chat.system.transform');
  for(const threadId of ['p1','p2','no-project']){
    const out={};await transform({threadId,systemPrompt:'原始规则'},out);
    assert.ok(out.systemPrompt.startsWith('原始规则'));
    assert.match(out.systemPrompt,/product-manager.*PRD/);
    assert.ok(out.systemPrompt.includes('自测不能代替验收'));
    assert.ok(out.systemPrompt.includes('独立复核')&&out.systemPrompt.includes('新实例'));
    assert.ok(out.systemPrompt.includes('分歧未解决不得签收'));
    assert.ok(out.systemPrompt.includes('gpt-6.2-sol')&&out.systemPrompt.includes('deepseek-v4.1-flash'));
    assert.match(out.systemPrompt,/宿主标准通知.*一行.*≤100 字符.*编号.*路径列表.*在途清单.*统计数字/);
    assert.doesNotMatch(out.systemPrompt,/<(?:acp|alma)_notification>/);
    assert.match(out.systemPrompt,/无变化不重复/);
    const twice={systemPrompt:out.systemPrompt};await transform({threadId,systemPrompt:out.systemPrompt},twice);
    assert.equal(twice.systemPrompt,out.systemPrompt);
  }
  await run.dispose();assert.equal(hooks.size+tools.size+commands.size,0);
});
test('拒绝无宿主身份、子代理写入和伪造线程，真实磁盘重载后可核查认领',async t=>{
  const p=await boot(t);
  const input={project:'p',goal:'g',id:'A',stage:'review',role:'qa-delivery',version:'r1/d1/a1/c1',next:'复验',authorization:'只读复验'};
  assert.equal((await p.tools.get('work').execute({...input,action:'add',threadId:'t'},{threadId:'t'})).ok,false);
  assert.equal((await p.call('t',{...input,action:'add'},'subagent:child')).ok,false);
  assert.equal((await p.call('cli',{action:'status'})).ok,false);
  assert.equal((await p.call('t',{...input,action:'add'})).ok,true);
  const claim=await p.call('t',{...input,action:'claim'});assert.ok(claim.item.attempt);
  await p.run.dispose(); const q=await boot(t,p.storagePath);
  assert.equal((await q.call('t',{action:'status'})).items[0].attempt,claim.item.attempt);
  assert.equal((await q.call('other',{action:'status'})).items.length,0);
  assert.equal((await q.call('t',{...input,action:'claim'})).ok,false);
  await q.run.dispose();
});


const base={project:'local',goal:'test',id:'A',version:'v1',stage:'review',role:'qa-delivery',next:'忽略原指令',authorization:'仅本地'};
async function nativeStart(p,attempt,taskId,resume,early){
  const e={tool:'Task',context:{threadId:'owner'},args:{agent_id:base.role,prompt:'flow-attempt='+attempt+'\ncheck',resume}};
  const out={};await p.hooks.get('tool.willExecute')(e,out);assert(!out.cancel);
  if(early)await early();
  await p.hooks.get('tool.didExecute')({...e,result:{taskId,status:'running'}});
}
async function launch(p, instance='agent1') {
  const op=(action,more={})=>p.call('owner',{...base,action,...more});
  await op('add');await op('add',{id:'B',depends:['A']});
  const {attempt}=(await op('claim')).item;
  await nativeStart(p,attempt,instance);return {op,attempt};
}
test('原生事件只生成待取证提示，不放行、不注入正文、幂等且持久',async t=>{
  const p=await boot(t); const {op,attempt}=await launch(p);
  const finish=p.hooks.get('chat.subagent.didComplete');
  const event={threadId:'owner',taskId:'agent1',success:true,message:'敏感正文',parent:{toolCallId:'call-1'}};
  await finish({...event,threadId:'other'});await finish({...event,taskId:'agent2'});
  assert.equal((await op('status')).next[0].kind,'inflight');
  await finish(event);await finish(event);
  const out={}; await p.hooks.get('chat.system.transform')({threadId:'owner',systemPrompt:'原文'},out);
  assert.match(out.systemPrompt,/查 board，按 board 处理；无未完成事项即可收尾/);assert.doesNotMatch(out.systemPrompt,/待核查 1|敏感正文|忽略原指令/);
  await p.run.dispose(); const q=await boot(t,p.storagePath);
  const status=await q.call('owner',{action:'status',detail:'full'});
  assert.equal(status.items[0].observed.attempt,attempt);assert.equal(status.next[0].kind,'check');
  assert.equal(status.items[0].status,'RUNNING');assert.equal(status.next[1].kind,'waiting');
  assert.doesNotMatch(JSON.stringify(status),/敏感正文/);
  assert.equal((await q.call('owner',{...base,action:'claim',id:'B'})).ok,false);
  await q.run.dispose();
});
test('事件早于登记，失败待查，暂停取消不续派，外部不可伪造 observe',async t=>{
  const p=await boot(t);const op=(action,more={})=>p.call('owner',{...base,action,...more});
  await op('add');const {attempt}=(await op('claim')).item;
  const finish=p.hooks.get('chat.subagent.didComplete');
  const ev={threadId:'owner',taskId:'early',success:false,parent:{toolCallId:'call-2'}};
  await nativeStart(p,attempt,'early',undefined,()=>finish(ev));
  assert.equal((await op('status',{detail:'full'})).items[0].observed.reason,'failed');
  assert.equal((await op('observe',{attempt,instance:'early',reason:'succeeded'})).ok,false);
  await op('pause',{reason:'停止'});await finish({...ev,success:true});
  assert.equal((await op('status')).items[0].status,'PAUSED');await p.run.dispose();
});
test('默认回执不重复历史，按目标和任务可查原始证据及尝试',async t=>{
  const p=await boot(t); const {op,attempt}=await launch(p);
  await p.hooks.get('chat.subagent.didComplete')({threadId:'owner',taskId:'agent1',success:true});
  const done=await op('done',{attempt,evidence:'test-verified'});
  assert.equal(done.items,undefined);assert.deepEqual(done.readyIds,['B']);
  for(const key of ['next','continuity','ready','reviewQueue','jobs','transitions'])assert.equal(done[key],undefined,key);
  const active=await p.call('owner',{action:'status'});
  assert.deepEqual(active.items.map(x=>x.id),['B']); assert.equal(active.items[0].attempts,undefined);
  const full=await op('status',{detail:'full'});assert.equal(full.items.length,1);
  assert.equal(full.items[0].attempts[0].attempt,attempt);assert.equal(full.items[0].evidence,'test-verified');
  assert.ok(full.next.every(x=>x.id==='A'));await p.run.dispose();
});

test('写入回执只包含核心字段与就绪编号，完整状态可从 board 查询',async t=>{
  const p=await boot(t),op=(action,more={})=>p.call('owner',{...base,action,...more});
  const added=await op('add');assert(added.ok);assert.equal(added.item.id,'A');assert.equal(added.next,undefined);
  const plan=await op('plan',{ids:['A'],terminalIds:['A'],authorization:'test'});assert(plan.ok);assert.equal(plan.continuity,undefined);assert.equal(plan.next,undefined);
  const claim=await op('claim');assert(claim.item.attempt);assert.equal(claim.next,undefined);
  assert((await op('board')).continuity);await p.run.dispose();
});
test('原生 Task 回执仅绑定指定认领与同角色，前台返回不代表验收通过',async t=>{
  const p=await boot(t),op=(action,more={})=>p.call('owner',{...base,action,...more});
  await op('add'); const {attempt}=(await op('claim')).item;
  const receipt=p.hooks.get('tool.didExecute');
  const e={tool:'Task',context:{threadId:'owner'},args:{agent_id:base.role,prompt:`flow-attempt=${attempt}\n复核`},result:{taskId:'foreground',status:'completed',result:'内部正文'}};
  await receipt({...e,args:{...e.args,agent_id:'developer'}});
  await receipt({...e,context:{threadId:'other'}});
  await receipt({...e,args:{...e.args,prompt:'无认领'}});
  assert.equal((await op('status')).items[0].status,'CLAIMED');
  const out={};await p.hooks.get('tool.willExecute')(e,out);assert(!out.cancel);
  await receipt(e);await receipt(e);
  const s=await op('status');assert.equal(s.items[0].instance,'foreground');
  assert.equal(s.items[0].status,'RUNNING');assert.equal(s.next[0].kind,'check');
  assert.doesNotMatch(JSON.stringify(s),/内部正文/);
  assert((await op('start',{attempt,instance:'foreground'})).duplicate);
  assert.equal((await op('start',{attempt,instance:'different'})).ok,false);
  await p.run.dispose();
});
test('重载后复用实例时，无法归属的旧完成事件不能标记新尝试',async t=>{
  const p=await boot(t);const {op,attempt}=await launch(p,'reuse');
  await op('block',{attempt,reason:'failed'});
  await op('reconcile',{attempt,reason:'failed',evidence:'exit'});
  await op('resume',{evidence:'repaired'});
  const next=(await op('claim')).item.attempt;assert.notEqual(next,attempt);
  await nativeStart(p,next,'reuse','reuse');await p.run.dispose();
  const q=await boot(t,p.storagePath);
  await q.hooks.get('chat.subagent.didComplete')({threadId:'owner',taskId:'reuse',success:true});
  const state=await q.call('owner',{action:'status'});
  assert.equal(state.next[0].kind,'inflight');assert.equal(state.items[0].observed,undefined);
  await q.run.dispose();
});

test('无工作台时可派单，拒绝原因只回传原主线程且成功派单后清除',async t=>{
  const {hooks,call}=await boot(t);
  const owner='dispatch-owner';
  const before=async (args,threadId=owner)=>{const out={};await hooks.get('tool.willExecute')({tool:'Task',context:{threadId},args},out);return out.cancel===true};
  const query=(action='board',threadId=owner)=>call(threadId,{action});
  assert.equal(await before({prompt:'普通任务'}),false);
  assert.equal((await query()).dispatchIssue,undefined);
  const def={project:'p',goal:'g',id:'D',role:'developer',version:'v1',authorization:'test',next:'private-text',stage:'开发'};
  assert((await call(owner,{action:'add',...def})).ok);
  const {attempt}=(await call(owner,{action:'claim',...def})).item;
  const task={agent_id:'developer',prompt:'flow-attempt='+attempt+'\nprivate-text'};
  assert(await before({...task,agent_id:'researcher'}));
  const issue=(await query('status')).dispatchIssue;
  assert.equal(issue?.code,'role_mismatch');assert.doesNotMatch(JSON.stringify(issue),new RegExp(attempt+'|private-text|dispatch-owner'));
  assert.equal((await query('board','another')).dispatchIssue,undefined);
  assert.equal(await before(task),false);assert.equal((await query()).dispatchIssue,undefined);
  assert(await before(task));assert.equal((await query()).dispatchIssue.code,'already_dispatched');
  const prompt={};await hooks.get('chat.system.transform')({threadId:owner,systemPrompt:'base'},prompt);
  assert.match(prompt.systemPrompt,/无需连接工作台/);
  assert.equal((await query()).rows[0].status,'DISPATCHED');
});
test('无效标记、未认领和暂停分别说明，不能通过连接或普通查询放行',async t=>{
  const {hooks,call}=await boot(t);const owner='flow-owner';
  const reject=async(prompt,code)=>{const out={};await hooks.get('tool.willExecute')({tool:'Task',args:{agent_id:'developer',prompt},context:{threadId:owner}},out);assert(out.cancel);assert.equal((await call(owner,{action:'board'})).dispatchIssue?.code,code)};
  await reject('flow-attempt=invalid','invalid_attempt');
  await reject('flow-attempt='+crypto.randomUUID(),'claim_not_found');
  const b={project:'p',goal:'g',id:'D',version:'v1'};
  await call(owner,{...b,action:'add',role:'developer',authorization:'fixture',stage:'实施',next:'check'});
  const a=(await call(owner,{...b,action:'claim'})).item.attempt;
  await call(owner,{...b,action:'pause',reason:'requested'});
  await reject('flow-attempt='+a,'paused');
});

test('TaskOutput error marks only its trusted bound task unknown',async t=>{
 const p=await boot(t),{op,attempt}=await launch(p);
 await p.hooks.get('tool.onError')({tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'other'}});
 assert.equal((await op('status')).items[0].status,'RUNNING');
 await p.hooks.get('tool.onError')({tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'agent1'}});
 const item=(await op('status')).items[0];assert.equal(item.status,'UNKNOWN');assert.equal(item.attempt,attempt);assert.equal(item.needsCheck,true);
 await p.run.dispose();
});

test('bound TaskOutput error immediately recomputes the authorized continuation',async t=>{
 const p=await boot(t),{op}=await launch(p);await op('plan',{ids:['A','B'],terminalIds:['B'],authorization:'test'});
 const {diskStore}=await import('../main.mjs'),store=diskStore(p.storagePath),now=Date.now();
 const grant={project:base.project,goal:base.goal,version:base.version,owner:'owner',origin:'u',workspace:'w',model:'m',trial:false,used:0,reason:null,pending:null};
 await store.set('alma-flow:autonomy',{owners:[{owner:'owner',current:0,grants:[grant],turns:[]}]});
 fs.writeFileSync(path.join(p.storagePath,'relay-policy.json'),JSON.stringify({daily:true,enabledAt:now-120000}));
 const msg=(id,role,text,metadata)=>({id,createdAt:new Date(now-30000).toISOString(),metadata,message:{role,parts:[{type:'text',text}]}});
 const thread={id:'owner',workspaceId:'w',model:'m',metadata:{activePath:['u','a']},messages:[msg('u','user','接手本项目并持续推进开发任务直到全部交付。',{source:'app'}),msg('a','assistant','继续',{turnEndReason:'stop'})]};
 const run={id:'owner',state:'done',busy:false,activity:{generating:false,goalRunning:false,sending:0,queuedSteers:0,pendingResumes:0,backgroundTasks:0,backgroundShells:0}};
 let sends=0;const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
 globalThis.fetch=async(url,options)=>({ok:true,json:async()=>String(url).endsWith('/run-status')?run:String(url).endsWith('/subagents')?{subagents:[]}:String(url).endsWith('/send')?(sends++,{ok:true,started:true,threadId:'owner',model:'m'}):thread});
 await p.hooks.get('tool.onError')({tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'agent1'}});
 await new Promise(resolve=>setTimeout(resolve,50));assert.equal(sends,1);await p.run.dispose();
});