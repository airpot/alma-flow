import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {activate} from '../main.mjs';
const base={project:'local',goal:'native',id:'A',version:'r/d/a/c'};
const threadId='owner';
async function setup(t) {
  const storagePath=mkdtempSync(join(import.meta.dirname,'.flow22-'));
  const hooks={},tools={},commands={},ui={};
  const register=group=>(name,fn)=>{group[name]=fn;return {dispose(){delete group[name]}}};
  const plugin=await activate({id:'alma-flow',flowProfiles:async()=>['qa-delivery','developer','researcher','operator','project-manager'].map(id=>({id,enabled:true})),storagePath,events:{on:register(hooks)},commands:{register:register(commands)},tools:{register:register(tools)},ui:{
    createPanel(opts){return ui.panel={...opts,postMessage(){throw Error('global broadcast')},show(){},dispose(){}}},
    createStatusBarItem(opts){return ui.bar={...opts,show(){},dispose(){}}}
  }});
  t.after(async()=>{await plugin.dispose();rmSync(storagePath,{force:true,recursive:true})});
  async function call(action,extra={},thread=threadId){
    const args=JSON.parse(JSON.stringify({...base,action,...extra}));
    const out={};await hooks['tool.willExecute']({tool:'plugin--alma-flow--work',args,context:{threadId:thread}},out);
    return tools.work.execute(out.args??{});
  }
  await call('add',{role:'developer',stage:'implementation',next:'PRIVATE-NEXT',authorization:'fixture',binding:{workspace:'ws',root:'D:/test',host:'local',baseline:'v0',candidate:'c'}});
  const attempt=(await call('claim')).item.attempt;
  const task={tool:'Task',args:{agent_id:'developer',prompt:`flow-attempt=${attempt}\nfixture`},context:{threadId}};
  const before=async (e=task)=>{const out={};await hooks['tool.willExecute'](e,out);return out};
  return {plugin,call,hooks,tools,task,attempt,ui,before};
}
test('board and status default responses are compact while full retains history',async t=>{
  const {call}=await setup(t);
  for(let i=0;i<11;i++) assert((await call('add',{id:`item-${i}`,role:'developer',stage:'implementation',next:'inspect',authorization:'fixture',binding:{root:'D:/test'}})).ok);
  const scope={id:undefined};
  const board=await call('board',scope), fullBoard=await call('board',{...scope,detail:'full'});
  const status=await call('status',scope), fullStatus=await call('status',{...scope,detail:'full'});
  console.log('response bytes',JSON.stringify({board:Buffer.byteLength(JSON.stringify(board)),fullBoard:Buffer.byteLength(JSON.stringify(fullBoard)),status:Buffer.byteLength(JSON.stringify(status)),fullStatus:Buffer.byteLength(JSON.stringify(fullStatus))}));
  assert.equal(board.rows.length,12);
  assert.deepEqual(board.rows.map(({id,status,kind,diagnostic})=>({id,status,kind,diagnostic})),fullBoard.rows.map(({id,status,kind,diagnostic})=>({id,status,kind,diagnostic})));
  assert.deepEqual(status.next,fullStatus.next);
  assert.ok(fullBoard.items.some(i=>i.attempts.length));
  assert.ok(board.rows.every(row=>!('attempts' in row)&&!('binding' in row)));
  assert.ok(status.items.every(item=>!('attempts' in item)&&!('binding' in item)));
  assert.ok(fullStatus.items.some(i=>i.attempts.length));
  assert.ok(Buffer.byteLength(JSON.stringify(board))<Buffer.byteLength(JSON.stringify(fullBoard))*0.7);
  assert.ok(Buffer.byteLength(JSON.stringify(status))<Buffer.byteLength(JSON.stringify(fullStatus))*0.7);
});
test('V01/V03 认领仅允许同角色同线程派一次，普通任务不受影响',async t=>{
  const {before,task,hooks,call}=await setup(t);
  assert.notEqual((await before({...task,args:{prompt:'plain'}})).cancel,true);
  for(const e of [{...task,context:{}},{...task,context:{threadId:'another'}},{...task,args:{...task.args,agent_id:'qa-delivery'}}]) assert.equal((await before(e)).cancel,true);
  assert.notEqual((await before()).cancel,true); assert.equal((await before()).cancel,true);
  await hooks['tool.didExecute']({...task,result:{status:'running',taskId:'i',agent_id:'operator'}});
  const row=(await call('status')).items[0];assert.equal(row.instance,null);assert.equal(row.status,'DISPATCHED');
});
test('V05/V14 暂停后阻止派出，旧句柄及迟到事件不能再写',async t=>{
  const {plugin,before,call,tools,hooks}=await setup(t);await call('pause',{reason:'paused'});
  assert.equal((await before()).cancel,true);
  const exec=tools.work.execute;const out=await before({tool:'plugin--alma-flow--work',context:{threadId},args:{...base,action:'cancel',reason:'late'}});
  const finish=hooks['chat.subagent.didComplete'];await plugin.dispose();
  assert.equal((await exec(out.args)).ok,false);await finish({threadId,taskId:'i',success:true});
});
test('V10/V13 只向绑定工具返回任务，广播界面不含任务与计数，登记时间不可冒充实际起止',async t=>{
  const {call,task,before,hooks,ui}=await setup(t);await before();
  await hooks['tool.didExecute']({...task,result:{taskId:'i',status:'completed',createdAt:'2024-02-01T00:00:00Z',updatedAt:'2024-02-01T00:00:01Z'}});
  const data=await call('board',{detail:'full'});assert(data.ok);assert.equal(data.rows[0].actualStart,null);assert.equal(data.rows[0].actualEnd,null);
  assert.equal(data.rows[0].kind,'check');assert.equal(data.rows[0].next,'PRIVATE-NEXT');
  assert(ui.bar.text&&ui.panel.html);assert.doesNotMatch(JSON.stringify(ui),/PRIVATE-NEXT|owner|待核查 1/);
  assert.equal((await call('board',{},'other')).ok,false);
  assert.equal((await call('status',{detail:'full'})).items[0].binding.root,'D:/test');
});
test('V07/V08 日志摘要无自动放行能力，未绑定时保留原生路径',async t=>{
  const {call}=await setup(t);const r=await call('summary',{report:{total:3,passed:1,failed:1,skipped:1,exitCode:1,source:'fixture.log',failures:[{category:'exception',path:'src/test.js',line:12}],truncated:true,filtered:false,timedOut:false}});
  assert.equal(r.ok,true);assert.match(JSON.stringify(r),/exception/);assert.equal((await call('status')).items[0].status,'CLAIMED');
});

test('检查点不能替换真实执行实例，错配回执不能标记取证',async t=>{
  const {call,attempt,before,task,hooks}=await setup(t);await before();
  await hooks['tool.didExecute']({...task,result:{taskId:'real',status:'running'}});
  const invalid=await call('checkpoint',{attempt,instance:'unrelated',next:'review'});
  assert.equal(invalid.ok,false);
  await hooks['chat.subagent.didComplete']({threadId,success:true,taskId:'real',agent_id:'qa-delivery'});
  const s=await call('status');assert.equal(s.items[0].instance,'real');assert.equal(s.next[0].kind,'inflight');
});
test('多类失败超过输出上限仍保留每类计数',async t=>{
  const {call}=await setup(t);
  const failures=Array.from({length:22},(_,i)=>({category:i===21?'timeout':'error',line:i+1,path:'test.js'}));
  const r=await call('summary',{report:{exitCode:1,total:22,failed:22,passed:0,skipped:0,filtered:false,truncated:false,timedOut:true,source:'test.log',failures}});
  assert.deepEqual(r.summary.categories,{error:21,timeout:1});assert.equal(r.summary.approved,false);
});
test('V03 拒绝回执顶层或父线程错配，已结束实例不得无证据串入新工作项',async t=>{
  const {call,before,task,hooks,attempt}=await setup(t);await before();
  const receive=result=>hooks['tool.didExecute']({...task,result:{status:'completed',taskId:'old',...result}});
  for(const mismatch of [{threadId:'wrong'},{parent:{threadId:'wrong'}}]){
    await receive(mismatch);assert.equal((await call('status')).items[0].instance,null);
  }
  await receive({});await call('plan',{ids:['A'],terminalIds:['A'],authorization:'fixture'});assert((await call('done',{attempt,evidence:'checked'})).ok);
  await call('add',{id:'B',role:'developer',stage:'implement',next:'next',authorization:'demo'});
  const next=(await call('claim',{id:'B'})).item.attempt;
  const resumed={...task,args:{...task.args,resume:'old',prompt:`flow-attempt=${next}\nnext`}};
  assert.equal((await before(resumed)).cancel,true);
  await hooks['tool.didExecute']({...resumed,result:{taskId:'old',status:'completed'}});
  const b=(await call('status',{id:'B'})).items[0];assert.equal(b.instance,null);assert.equal(b.status,'CLAIMED');
});
test('V06 TaskOutput 终态补回漏事件，不能自动放行；运行中建议原生限时回收',async t=>{
  const {call,before,task,hooks}=await setup(t);await before();
  await hooks['tool.didExecute']({...task,result:{status:'running',taskId:'first'}});
  const event={tool:'TaskOutput',context:{threadId},args:{task_id:'first'},result:{task_id:'first',status:'completed',output:'PRIVATE-RECEIPT'}};
  const board=await call('board',{project:undefined,goal:undefined,id:undefined});assert.equal(board.relay.waitMs,10000);assert.equal(board.relay.running,1);
  await hooks['tool.didExecute'](event);
  const r=await call('board');assert.equal(r.rows[0].kind,'check');assert.equal(r.rows[0].status,'RUNNING');assert.equal(r.relay.waitMs,0);assert.equal(r.relay.verify,1);
  assert.doesNotMatch(JSON.stringify(r),/PRIVATE-RECEIPT/);
});
test('V06 解锁前可做的任务优先，等待窗口受最早到期和暂停约束',async t=>{
  const {call,before,task,hooks,attempt}=await setup(t);await before();
  await hooks['tool.didExecute']({...task,result:{status:'running',taskId:'first'}});
  await call('add',{id:'B',role:'researcher',stage:'research',authorization:'local',next:'inspect'});
  const get=async()=> (await call('board',{project:undefined,goal:undefined,id:undefined})).relay;
  const r=await get();assert.equal(r.ready,1);assert.equal(r.waitMs,0);
  await call('pause',{id:'B',reason:'paused'});
  await call('wait',{attempt,reason:'external',next:'check',checkAt:new Date(Date.now()+5000).toISOString()});
  assert.equal((await get()).waitMs,0,'未来检查点本身不能作为回收目标');
  await call('add',{id:'C',role:'researcher',stage:'research',authorization:'local',next:'inspect'});
  const c=(await call('claim',{id:'C'})).item.attempt;
  const event={tool:'Task',context:{threadId},args:{agent_id:'researcher',prompt:'flow-attempt='+c+'\nverify'}};
  assert(!(await before(event)).cancel);await hooks['tool.didExecute']({...event,result:{taskId:'another',status:'running'}});
  const due=await get();assert.ok(due.waitMs>0&&due.waitMs<=5000);
  await call('pause',{id:'C',reason:'stop C'});
  await call('pause',{attempt,reason:'user'});assert.equal((await get()).waitMs,0);
});
test('V06 筛选工作项时禁止给出阻塞建议，提示查全线程',async t=>{
  const {call,before,task,hooks}=await setup(t);await before();
  await hooks['tool.didExecute']({...task,result:{status:'running',taskId:'first'}});
  await call('add',{id:'B',goal:'other-goal',role:'researcher',stage:'research',authorization:'local',next:'inspect'});
  for(const extra of [{},{id:undefined}]){
    const result=await call('board',extra);assert.equal(result.relay.waitMs,0);assert.equal(result.relay.scoped,true);
    assert.equal(result.rows.length,1);
  }
});