import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {activate} from '../main.mjs';
const b={project:'sample',goal:'handoff',version:'v1'};
async function boot(t){
  const storagePath=mkdtempSync(join(import.meta.dirname,'.flow-test-'));
  const hooks={},tools={},commands={},notes=[];
  const reg=o=>(k,f)=>{o[k]=f;return {dispose(){delete o[k]}}};
  const profiles=['developer','qa-delivery','project-manager','product-leader'].map(id=>({id,name:id,enabled:true}));
  const ctx={id:'alma-flow',storagePath,events:{on:reg(hooks)},tools:{register:reg(tools)},commands:{register:reg(commands)},ui:{showNotification:s=>notes.push(s)},flowProfiles:async()=>profiles};
  const plugin=await activate(ctx);t.after(()=>{plugin.dispose();rmSync(storagePath,{recursive:true,force:true})});
  const before=async(tool,args,threadId='owner')=>{const out={};await hooks['tool.willExecute']({tool,args,context:{threadId}},out);return out};
  const work=async(action,input={},owner='owner')=>{const out=await before('plugin--alma-flow--work',{action,...b,...input},owner);return tools.work.execute(out.args)};
  const ok=async(...args)=>{const r=await work(...args);assert.equal(r.ok,true,r.error);return r};
  const add=(id,role,depends=[],extra={})=>ok('add',{id,role,stage:'实施',authorization:'test',next:'private',depends,...extra});
  const claim=async id=>(await ok('claim',{id})).item.attempt;
  const receipt=async(role,attempt,instance,status='completed')=>{
    const args={agent_id:role,prompt:`flow-attempt=${attempt}\nfixture`};
    assert.notEqual((await before('Task',args)).cancel,true);
    await hooks['tool.didExecute']({tool:'Task',context:{threadId:'owner'},args,result:{taskId:instance,status}});
  };
  return {work,ok,add,claim,before,receipt,profiles,hooks,notes};
}

test('真实入口拒绝主控别名、停用角色、伪造启动与未派发结项，认领给错角色可安全改正',async t=>{
  const {work,add,claim,ok,profiles,receipt}=await boot(t);
  const args={id:'a',role:'主控',stage:'实施',authorization:'local',next:'核验'};
  assert.equal((await work('add',args)).ok,false);
  assert.equal((await work('add',{...args,role:'operator'})).ok,false);
  await add('a','developer');const attempt=await claim('a');
  for(const more of [{action:'start',instance:'project-manager-main'},{action:'start',instance:'forged',trustedTask:true},{action:'done',evidence:'none'}])assert(!(await work(more.action,{...more,id:'a',attempt})).ok);
  await ok('reassign',{id:'a',role:'project-manager',reason:'纠正',authorization:'local',attempt});
  const next=await claim('a');assert.notEqual(next,attempt);await receipt('project-manager',next,'actual');
  await ok('plan',{ids:['a'],terminalIds:['a'],authorization:'test'});
  await ok('done',{id:'a',attempt:next,evidence:'checked'});
  await add('b','developer');profiles[0].enabled=false;assert(!(await work('claim',{id:'b'})).ok);
});

test('清单缺项、未签收及裁定未交接禁止收口，依赖满足立即提示，未配对仍可流转',async t=>{
  const {add,work,ok,claim,receipt,notes,hooks,before}=await boot(t);
  await add('decision','product-leader');
  const plan={ids:['decision','build'],terminalIds:['build'],authorization:'本轮'};
  await ok('plan',plan);assert(!(await work('close',{evidence:'not yet'})).ok);
  assert((await ok('board')).continuity.missing.some(i=>i.id==='build'));
  await add('build','developer',['decision']);
  const a=await claim('decision');assert((await before('Task',{agent_id:'product-leader',prompt:'no marker'})).cancel);
  await receipt('product-leader',a,'lead');const result=await ok('done',{id:'decision',attempt:a,evidence:'approved'});
  assert(result.next.some(x=>x.id==='build'&&x.kind==='ready'));
  assert.equal(result.continuity.canClose,false);
  await hooks['chat.message.didReceive']({threadId:'owner',response:{finishReason:'stop'}});
  assert(notes.length);assert(!JSON.stringify(notes).includes('private'));
  const dev=await claim('build');await receipt('developer',dev,'build1');await ok('done',{id:'build',attempt:dev,evidence:'tested'});
  assert((await ok('close',{evidence:'readback'})).ok);
  assert((await ok('board')).continuity.canClose);
});

test('后台等待不能吞掉独立就绪，完成回执核查前禁止主控结项',async t=>{
  const {add,claim,work,ok,before,hooks}=await boot(t);
  await add('push','main');await add('other','developer');await ok('plan',{ids:['push','other'],terminalIds:['push','other'],authorization:'local'});const attempt=await claim('push');
  await ok('start',{id:'push',attempt,instance:'owner'});
  const args={description:`flow-attempt=${attempt}\ncheck`,command:'private-command',run_in_background:true};
  assert.notEqual((await before('Bash',args)).cancel,true);
  const event={tool:'Bash',args,context:{threadId:'owner'},result:{bash_id:'job1',background:true,status:'running'}};
  await hooks['tool.didExecute'](event);
  const r=await ok('board');assert.equal(r.relay.waitMs,0);assert.equal(r.jobs[0].bashId,'job1');assert(!JSON.stringify(r).includes('private-command'));
  const end={id:'push',attempt,evidence:'checked'};assert(!(await work('done',end)).ok);
  await hooks['tool.didExecute']({tool:'BashOutput',context:event.context,args:{bash_id:'job1'},result:{bash_id:'job1',running:false,exitCode:0}});
  assert(!(await work('done',end)).ok);await ok('ackJob',{...end,bashId:'job1'});await ok('done',end);
});

test('等待中回收失败命令，不能验成成功；暂停时仍保留原回执',async t=>{
  const {add,claim,ok,work,before,hooks}=await boot(t);await add('push','main');const attempt=await claim('push');
  const key={id:'push',attempt};await ok('start',{...key,instance:'owner'});
  const args={description:'flow-attempt='+attempt+'\nrun',command:'not-run'},context={threadId:'owner'};
  assert(!(await before('Bash',args)).cancel);
  await hooks['tool.didExecute']({tool:'Bash',context,args,result:{bash_id:'job2',background:true}});
  await ok('wait',{...key,reason:'long',next:'read',checkAt:new Date(Date.now()+60000).toISOString()});
  await hooks['tool.didExecute']({tool:'BashOutput',context,args:{bash_id:'job2'},result:{bash_id:'job2',running:true,exitCode:null,timedOut:false}});
  assert.equal((await ok('board')).jobs[0].status,'running');
  await ok('pause',{id:'push',reason:'user'});
  await hooks['tool.didExecute']({tool:'BashOutput',context,args:{bash_id:'job2'},result:{bash_id:'job2',running:false,exitCode:1}});
  const r=await ok('board');assert.equal(r.rows[0].status,'PAUSED');assert.equal(r.jobs[0].status,'failed');
  await ok('ackJob',{...key,bashId:'job2',evidence:'failure'});
  await ok('resume',{id:'push',authorization:'check only'});
  assert(!(await work('reconcile',{...key,reason:'done',evidence:'wrong',next:'end'})).ok);
  await ok('reconcile',{...key,reason:'failed',evidence:'failure',next:'fix'});
});
test('主控命令前台完成不留死锁，真实超时不能计成功',async t=>{
  const {add,claim,ok,before,hooks}=await boot(t);await add('x','main');await ok('plan',{ids:['x'],terminalIds:['x'],authorization:'local'});const attempt=await claim('x');
  const key={id:'x',attempt};await ok('start',{...key,instance:'owner'});
  const args={description:'flow-attempt='+attempt,command:'not-run'};assert(!(await before('Bash',args)).cancel);
  await hooks['tool.didExecute']({tool:'Bash',context:{threadId:'owner'},args,result:{background:false,exitCode:0}});
  const job=(await ok('board')).jobs[0];assert.equal(job.status,'check');assert(job.bashId);
  await ok('ackJob',{...key,bashId:job.bashId,evidence:'checked'});await ok('done',{...key,evidence:'complete'});
});
test('同一版本收到失败时阻止结项；无面板的等待任务收到完成事件后立即可核',async t=>{
  const {add,claim,ok,work,receipt,hooks}=await boot(t);await add('A','developer');const attempt=await claim('A');
  await receipt('developer',attempt,'A-worker','running');
  await ok('wait',{id:'A',attempt,reason:'native',next:'read',checkAt:new Date(Date.now()+60000).toISOString()});
  await hooks['tool.didExecute']({tool:'TaskOutput',args:{task_id:'A-worker'},context:{threadId:'owner'},result:{task_id:'A-worker',status:'failed'}});
  const board=await ok('board');assert.equal(board.rows[0].kind,'check');assert(Number.isFinite(board.continuity.timing.waitingMs));
  assert(!(await work('done',{id:'A',attempt,evidence:'something'})).ok);
});

test('长任务仅作短轮询，独立任务优先，已核实失败可返工，暂停不触发追派',async t=>{
  const {ok,add,before,claim,receipt,work,hooks}=await boot(t);
  await add('slow','developer');await add('fast','qa-delivery');
  await ok('plan',{ids:['slow','fast'],terminalIds:['fast','slow'],authorization:'test'});
  const a=await claim('slow');await receipt('developer',a,'slow-instance','running');
  const w=()=>before('TaskOutput',{task_id:'slow-instance',block:true,timeout:240000});
  assert.equal((await w()).args.block,false);assert.equal((await before('AttemptCompletion',{})).cancel,true);
  const q=await claim('fast');await receipt('qa-delivery',q,'fast-instance');
  await ok('done',{id:'fast',attempt:q,evidence:'checked'});assert.equal((await w()).args.timeout,10000);
  await hooks['tool.didExecute']({tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'slow-instance'},result:{task_id:'slow-instance',status:'completed'}});
  await ok('done',{id:'slow',attempt:a,evidence:'checked'});
  await ok('close',{evidence:'all good'});assert(!(await before('AttemptCompletion',{})).cancel);
  assert(!(await work('start',{id:'fast',attempt:q,instance:'changed'})).ok);
});
test('长命令异常无返回码时，仅允许明确失败对账并重新认领',async t=>{
  const {ok,add,before,claim,work,hooks}=await boot(t);await add('long','main');
  const attempt=await claim('long'),k={id:'long',attempt};await ok('start',{...k,instance:'owner'});
  const args={description:'flow-attempt='+attempt,command:'not-run'};assert(!(await before('Bash',args)).cancel);
  await hooks['tool.onError']({context:{threadId:'owner'},tool:'Bash',args,error:Error('private')},{});
  const job=(await ok('board')).jobs[0];assert(job.bashId&&job.status==='unknown');
  assert(!(await work('ackJob',{...k,bashId:job.bashId,evidence:'exit unknown'})).ok);
  await ok('ackJob',{...k,bashId:job.bashId,evidence:'confirmed stopped',reason:'failed'});
  assert(!(await work('done',{...k,evidence:'fake'})).ok);
  await ok('unknown',{...k,reason:'failed',next:'verify'});
  await ok('reconcile',{...k,reason:'failed',next:'retry',evidence:'verified'});
});
test('待复核认领不得冒充运行，错误角色主控不得去掉标记绕过',async t=>{
  const {add,claim,ok,before}=await boot(t);await add('lead','main');await claim('lead');
  await ok('plan',{ids:['lead'],terminalIds:['lead'],authorization:'local'});
  const board=await ok('board');assert.equal(board.rows[0].kind,'check');assert.equal(board.rows[0].diagnostic,'await_start');
  assert((await before('Task',{agent_id:'project-manager',prompt:'plain'})).cancel);
});

test('未建清单的旧认领也不能脱管，目标明确收口后恢复普通派单',async t=>{
  const {add,claim,before,ok,receipt}=await boot(t);await add('pm','project-manager');
  const attempt=await claim('pm'),plain={agent_id:'project-manager',prompt:'ordinary'};
  assert((await before('Task',plain)).cancel);
  await ok('plan',{ids:['pm'],terminalIds:['pm'],authorization:'local'});
  await receipt('project-manager',attempt,'pm1');await ok('done',{id:'pm',attempt,evidence:'checked'});
  assert((await before('AttemptCompletion',{})).cancel);
  await ok('close',{evidence:'checked'});assert(!(await before('Task',plain)).cancel);
});
test('完成对账不残留待核提示，计划不能漏掉后来加入并完成的项',async t=>{
  const {ok,add,work,claim,receipt}=await boot(t);await add('dev','developer');
  await ok('plan',{ids:['dev'],terminalIds:['dev'],authorization:'local'});const attempt=await claim('dev');
  await receipt('developer',attempt,'dev');await ok('unknown',{id:'dev',attempt,reason:'check',next:'read'});
  await ok('reconcile',{id:'dev',attempt,reason:'done',next:'verify',evidence:'read'});
  assert(!(await ok('board')).continuity.verify.length);
  await add('extra','main');const a=await claim('extra');await ok('start',{id:'extra',attempt:a,instance:'owner'});
  await ok('route',{id:'extra',attempt:a,decision:'terminal',authorization:'local',reason:'完成补验',evidence:'log'});
  await ok('done',{id:'extra',attempt:a,evidence:'read'});
  assert(!(await work('close',{evidence:'incomplete'})).ok);
  await ok('plan',{ids:['dev','extra'],terminalIds:['dev','extra'],authorization:'updated'});await ok('close',{evidence:'complete'});
});
test('进程被信号终止且无退出码时不能报成功，仍允许记录已核实的失败',async t=>{
  const {ok,add,claim,before,hooks,work}=await boot(t);await add('cmd','main');const attempt=await claim('cmd');
  const k={id:'cmd',attempt},context={threadId:'owner'},args={description:'flow-attempt='+attempt,command:'not-run'};
  await ok('start',{...k,instance:'owner'});assert(!(await before('Bash',args)).cancel);
  await hooks['tool.didExecute']({tool:'Bash',context,args,result:{bash_id:'signal',background:true}});
  await hooks['tool.didExecute']({tool:'BashOutput',context,args:{bash_id:'signal'},result:{bash_id:'signal',running:false,exitCode:null,signal:'SIGTERM',finishedAt:new Date().toISOString()}});
  await ok('ackJob',{...k,bashId:'signal',reason:'failed',evidence:'stopped'});
  assert(!(await work('done',{...k,evidence:'wrong'})).ok);
});

test('取消唯一后继不能代表裁决已落实，明确授权改列终点方可收口',async t=>{
  const {add,ok,work,claim,receipt}=await boot(t);await add('lead','product-leader');await add('next','developer',['lead']);
  const plan={ids:['lead','next'],authorization:'local'};await ok('plan',plan);
  const attempt=await claim('lead');await receipt('product-leader',attempt,'leader');
  await ok('done',{id:'lead',attempt,evidence:'approved'});await ok('cancel',{id:'next',reason:'withdrawn'});
  assert(!(await work('close',{evidence:'no handoff'})).ok);
  assert((await ok('board')).continuity.missing.some(x=>x.reason==='next_step'));
  await ok('plan',{...plan,terminalIds:['lead'],authorization:'explicitly end at decision'});
  await ok('close',{evidence:'decision only'});
});
for(const lost of [true,false])test(`命令${lost?'丢失初始回执':'终态字段缺失'}只允许同次明确失败核销`,async t=>{
  const {add,ok,work,claim,before,hooks}=await boot(t);await add('shell','main');
  const attempt=await claim('shell'),k={id:'shell',attempt},args={description:'flow-attempt='+attempt,command:'not-run'},context={threadId:'owner'};
  await ok('start',{...k,instance:'owner'});assert(!(await before('Bash',args)).cancel);
  const event={tool:'Bash',context,args,result:{bash_id:'job-lost',background:true}};
  if(!lost){
    await hooks['tool.didExecute'](event);
    assert(!(await work('ackJob',{...k,bashId:'job-lost',reason:'failed',evidence:'running'})).ok);
    await hooks['tool.didExecute']({tool:'BashOutput',context,args:{bash_id:'job-lost'},result:{bash_id:'job-lost',running:false}});
  }
  const recovery={...k,...(lost?{}:{bashId:'job-lost'}),evidence:'confirmed stopped',reason:'failed'};
  for(const bad of [{version:'wrong'},{attempt:'stale'},{bashId:'another'},{reason:'done'},{evidence:''}])assert(!(await work('ackJob',{...recovery,...bad})).ok);
  assert(!(await work('ackJob',recovery,'other')).ok);await ok('ackJob',recovery);
  await hooks['tool.didExecute']({...event,result:{bash_id:'job-lost',exitCode:0}});
  assert.equal((await ok('board')).jobs.length,0);assert(!(await work('done',{...k,evidence:'late'})).ok);
  await ok('unknown',{...k,reason:'confirmed failed',next:'retry'});await ok('reconcile',{...k,reason:'failed',evidence:'stopped',next:'retry'});
  await ok('resume',{id:'shell',authorization:'retry allowed',evidence:'stopped'});assert.notEqual(await claim('shell'),attempt);
});