import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {activate} from '../main.mjs';
const owner='local-thread', context={threadId:owner};
const goal='检查尚未完成且无人认领的项目任务，接手后全面推进开发。';
const task={agent_id:'project-manager',prompt:'PRIVATE 盘点任务',run_in_background:false};
async function boot(t){
 const dir=mkdtempSync(join(import.meta.dirname,'.entry-'));
 let instance;const hooks={},tools={},notes=[];
 const on=(name,fn)=>{(hooks[name]??=[]).push(fn);return {dispose(){}}};
 const run=async()=>{for(const k of Object.keys(hooks))delete hooks[k];instance=await activate({id:'alma-flow',storagePath:dir,events:{on},commands:{register(){}},tools:{register(k,v){tools[k]=v}},ui:{showNotification(m){notes.push(m)}},flowProfiles:async()=>['project-manager','developer','qa-delivery','researcher'].map(id=>({id,enabled:true}))})};
 await run();t.after(()=>{instance.dispose();rmSync(dir,{recursive:true,force:true})});
 const emit=async(k,e,out={})=>{for(const fn of hooks[k]??[])await fn(e,out);return out};
 const begin=(content=goal)=>emit('chat.message.willSend',{threadId:owner,content});
 const before=(tool,args,ctx=context)=>emit('tool.willExecute',{tool,args,context:ctx});
 const after=(tool,args,result)=>emit('tool.didExecute',{tool,args,context,result},{result});
 const work=async(action,extra={})=>tools.work.execute((await before('plugin--alma-flow--work',{action,...extra})).args);
 const stop=()=>emit('chat.message.didReceive',{threadId:owner,response:{finishReason:'stop'}});
 const prompt=async()=> (await emit('chat.system.transform',{threadId:owner,systemPrompt:'original'})).systemPrompt;
 return {begin,before,after,work,stop,prompt,notes,reload:async()=>{instance.dispose();await run()},disk:()=>readdirSync(dir).filter(f=>f.endsWith('.json')).map(f=>readFileSync(join(dir,f),'utf8')).join('')};
}
test('接手指令从空台账进入，普通 stop 留下可复查断点，重载后无需重复授权',async t=>{
 const f=await boot(t);await f.begin();const p=await f.prompt();assert.match(p,/ToolSearch/);assert.match(p,/plugin--alma-flow--work/);
 await f.stop();assert(f.notes.length>0);const b=await f.work('board');assert.equal(b.plans.length,1);assert(!b.continuity.canClose);assert(b.entry?.interrupted);
 await f.reload();assert((await f.work('board')).entry?.interrupted);assert.match(await f.prompt(),/查 board，按 board 处理；无未完成事项即可收尾/);
 assert(!f.disk().includes(goal));
});
test('新线程并发未标记角色经同一计划绑定，回执提示下一步，只有真实实例待核',async t=>{
 const f=await boot(t);await f.begin();
 const a=await Promise.all(['project-manager','qa-delivery'].map(agent_id=>f.before('Task',{...task,agent_id})));
 for(const o of a){assert(!o.cancel);assert.match(o.args?.prompt??'',/^flow-attempt=[a-f0-9-]{36}\nPRIVATE/)}
 for(const [i,o] of a.entries()){const r=await f.after('Task',o.args,{taskId:'agent-'+i,status:'completed',result:'PRIVATE'});assert(r.result.flow);assert.equal(r.result.flow.next,undefined);assert.equal(r.result.result,'PRIVATE')}
 const b=await f.work('board');assert.equal(b.plans.length,1);assert.equal(b.rows.filter(x=>x.instance?.startsWith('agent-')&&x.kind==='check').length,1);assert.equal(new Set(b.rows.map(x=>x.attempt)).size,b.rows.length);assert(!f.disk().includes('PRIVATE'));
 assert(!(await f.before('Task',task,{threadId:'other',sessionId:'subagent:X'})).args);
});
test('后台先行和前台转后台均关联真实进程，普通 shell 不改命令，不伪造成功',async t=>{
 const f=await boot(t);await f.begin();const a={command:'PRIVATE',description:'PRIVATE test',run_in_background:true};
 const out=await f.before('Bash',a);assert.match(out.args?.description??'',/^flow-attempt=/);assert.equal(out.args.command,a.command);
 await f.after('Bash',out.args,{background:true,bash_id:'shellA'});
 const plain={command:'PRIVATE',description:'test'};await f.after('Bash',plain,{background:true,bash_id:'shellB'});
 const b=await f.work('board');assert.deepEqual(b.jobs.map(x=>x.bashId).sort(),['shellA','shellB']);assert(!f.disk().includes('PRIVATE'));
 await f.after('BashOutput',{bash_id:'shellA'},{bash_id:'shellA',running:false,exitCode:0});assert.equal((await f.work('board')).jobs.find(x=>x.bashId==='shellA').status,'check');
});
test('咨询、仅阅读、暂停、普通问候不触发开发接管',async t=>{
 const f=await boot(t);for(const text of ['只读检查这段代码，不要修改','解释一下自动开发怎么实现？','你好','不要开始开发，只讨论方案','翻译“全面推进开发”']){await f.begin(text);await f.stop()}
 assert.equal((await f.work('board')).rows.length,0);assert.equal(f.notes.length,0);
 await f.begin();await f.begin('暂停开发，不要继续');await f.stop();assert.equal(f.notes.length,0);
});
test('已手工登记的任务不被未标记命令或角色绕过，明确的手工计划保持不变',async t=>{
 const f=await boot(t);const b={project:'demo',goal:'manual',version:'v1'};
 await f.work('add',{...b,id:'A',stage:'实施',role:'developer',authorization:'local',next:'test'});
 assert((await f.before('Task',{...task,agent_id:'developer'})).cancel);
 assert((await f.before('Bash',{command:'not-run',description:'test',run_in_background:true})).cancel);
 assert((await f.before('AttemptCompletion',{})).cancel);
 assert.equal((await f.work('board')).rows.length,1);
});

test('手工接手并收口后普通回复不再凭旧意图重开目标',async t=>{
 const f=await boot(t);await f.begin();const b={project:'demo',goal:'owned',version:'v1'},w={...b,id:'A'};
 await f.work('add',{...w,role:'main',stage:'实施',authorization:'test',next:'test'});
 await f.work('plan',{...b,ids:['A'],terminalIds:['A'],authorization:'test'});const attempt=(await f.work('claim',w)).item.attempt;
 await f.work('start',{...w,attempt,instance:owner});await f.work('done',{...w,attempt,evidence:'confirmed'});
 assert((await f.work('close',{...b,evidence:'done'})).ok);await f.stop();
 const r=await f.work('board');assert.equal(r.rows.length,0);assert.equal(r.plans.length,1);assert(!r.entry);
});
test('显式暂停后不执行新的未标记操作，主控子任务不能以通用 coder 绕过开发目标',async t=>{
 const f=await boot(t);await f.begin();assert((await f.before('Task',{subagent_type:'coder',prompt:'build'})).cancel);
 await f.begin('暂停开发');assert((await f.before('Task',task)).cancel);assert((await f.before('Bash',{command:'test',run_in_background:true})).cancel);
});
test('只登记已收到的后台操作，开发任务真实上报错误后给出待核提示',async t=>{
 const f=await boot(t);await f.begin();const a=await f.before('Task',task);assert(a.args);
 await f.after('Task',a.args,{taskId:'pm',status:'failed',error:'PRIVATE'});const b=await f.work('board');
 assert(b.rows.some(i=>i.instance==='pm'&&i.kind==='check'));assert(!f.disk().includes('PRIVATE'));
});
test('多角色明确任务在首次工具调用前已经有可执行计划，普通对话无副作用',async t=>{
 const f=await boot(t);await f.begin();const b=await f.work('board');assert.equal(b.plans.length,1);assert.equal(b.rows[0].role,'project-manager');assert.equal(b.rows[0].kind,'ready');
 await f.begin();assert.equal((await f.work('board')).rows.length,1);
 const pm=await f.before('Task',task);assert(pm.args?.prompt.startsWith('flow-attempt='));assert.equal((await f.work('board')).rows.length,1);
});
test('复用实例必须用宿主本轮启动窗口与终态快照交叉核对，旧回执无法结项',async()=>{
 const {recoverOutput}=await import('../relay.mjs');
 const t=n=>new Date(Date.UTC(2026,0,1,0,0,n)).toISOString();
 const current={attempt:'new',version:'v',instance:'agent',trustedBinding:true,dispatchedAt:t(10),startedAt:t(12)};
 const task={...current,role:'developer',status:'RUNNING',project:'p',goal:'g',id:'i',attempts:[{attempt:'old',instance:'agent',version:'v'},current]};
 const ledger=async(id,x)=>x.action==='status'?{ok:true,items:[task]}:{ok:x.boundReceipt===true};
 const event={tool:'TaskOutput',context,args:{task_id:'agent'},result:{task_id:'agent',status:'completed',updatedAt:t(18)}};
 const host={id:'agent',state:'completed',startedAt:t(11),updatedAt:t(18),parentThreadId:owner};
 for(const patch of [{startedAt:t(1)},{startedAt:t(15)},{parentThreadId:'other'},{updatedAt:t(8)},{state:'failed'},{id:'wrong'},{startedAt:null}])assert(!(await recoverOutput(event,ledger,async()=>[{...host,...patch}])).marked);
 assert((await recoverOutput(event,ledger,async()=>[host])).marked);
 assert(!(await recoverOutput(event,ledger,async()=>[host,host])).marked);
});
test('三项开发首轮：先读再写时不得绕开统筹，真实成功回执后解锁',async t=>{
 const f=await boot(t);await f.begin('接手当前项目，完成三个小型开发任务并逐项测试交付。');
 const inspect={command:'not-run',description:'inspect'};assert(!(await f.before('Bash',inspect)).cancel);
 const hint=(await f.after('Bash',inspect,{exitCode:0})).result.flow;assert(hint.ready>0);assert.equal(hint.next,undefined);
 for(const name of ['a.test','b.test','c.test','a','b','c'])assert((await f.before('Write',{file_path:name})).cancel);
 assert.equal((await f.work('board')).dispatchIssue.code,'intake_required');await f.reload();
 assert((await f.before('Edit',{path:'one'})).cancel);assert(!(await f.before('Read',{file_path:'one'})).cancel);
 assert(!(await f.before('Write',{file_path:'one'},{threadId:owner,sessionId:'subagent:X'})).cancel);
 const pm=await f.before('Task',task);assert(!pm.cancel);await f.after('Task',pm.args,{taskId:'pm-1',status:'running'});
 assert((await f.before('Write',{file_path:'one'})).cancel);
 await f.after('TaskOutput',{task_id:'pm-1'},{task_id:'pm-1',status:'completed'});
 assert(!(await f.before('Write',{file_path:'one'})).cancel);
});

test('普通写入结果不重复追加反馈，任务回执保留简短提示',async t=>{
 const f=await boot(t);await f.begin();
 for(const tool of ['Write','Edit'])assert.equal((await f.after(tool,{}, {ok:true})).result.flow,undefined);
 const pm=await f.before('Task',task),result=await f.after('Task',pm.args,{taskId:'pm',status:'completed'});
 assert(result.result.flow);assert.equal(result.result.flow.next,undefined);
});
test('小修或纯问答不能因为全局安装受到首写限制',async t=>{
 const f=await boot(t);await f.begin('只改一处文案');assert(!(await f.before('Edit',{path:'one'})).cancel);
 await f.begin('这个项目怎么实现？');assert(!(await f.before('Write',{file_path:'one'})).cancel);
});
test('一个任务、引文里的历史多项指令和咨询不能触发首写限制',async t=>{
 const f=await boot(t);for(const text of ['请解释如何并行开发多个任务？','如何开发多个功能？','[Context: 并行开发多个任务] [Message sent-at: example] 开发 1 个功能','开发1个功能']){
  await f.begin(text);assert(!(await f.before('Write',{file_path:'x'})).cancel,text);
 }
});
test('统筹已核实完成后不再提示重新派同一项，收到停止仍保护现场',async t=>{
 const f=await boot(t);await f.begin('接手项目，完成三个开发任务');const a=await f.before('Task',task);await f.after('Task',a.args,{taskId:'p3',status:'completed'});
 const b=await f.work('board'),i=b.rows.find(x=>x.id==='intake');assert((await f.work('route',{project:i.project,goal:i.goal,id:i.id,version:i.version,attempt:i.attempt,decision:'terminal',reason:'仅盘点',authorization:'local',evidence:'review'})).ok);assert((await f.work('done',{project:i.project,goal:i.goal,id:i.id,version:i.version,attempt:i.attempt,evidence:'checked'})).ok);
 assert(!(await f.before('Write',{file_path:'x'})).cancel);assert.doesNotMatch((await f.work('board')).entry.next,/写入前先派/);
 await f.begin('暂停开发');assert((await f.before('Edit',{path:'x'})).cancel);
});
test('同轮工具句柄失效只允许新钩子绑定的原始参数安全重取，跨线程与重复请求拒绝',async t=>{
 const f=await boot(t);await f.begin();const tool='plugin--alma-flow--work';
 const failure={ok:false,error:'缺少主线程执行上下文或已停用，未读写记录'};
 const raw={action:'board'};await f.reload();const current=await f.before(tool,raw);
 assert(!(await f.after(tool,{...current.args},failure)).result.ok);
 const response=await f.after(tool,current.args,failure);assert(response.result.ok);assert.equal(response.result.rows[0].role,'project-manager');
 assert(!(await f.after(tool,current.args,failure)).result.ok);
 const other=await f.before(tool,{action:'board'},{threadId:'other'});assert(!(await f.after(tool,other.args,failure)).result.ok);
 const write=await f.before(tool,{action:'add',role:'main',project:'p',goal:'g',id:'x',version:'v',next:'n',stage:'s',authorization:'a'});
 assert(!(await f.after(tool,write.args,{ok:false,error:'状态未知'})).result.ok);
 assert.equal((await f.work('board')).rows.length,1);
});