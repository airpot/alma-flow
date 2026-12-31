import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {activate} from '../main.mjs';
import {createDecipheriv,randomBytes} from 'node:crypto';
const run=async t=>{
  const storagePath=mkdtempSync(join(import.meta.dirname,'.native24-'));
  const events={},commands={},tools={},frames=[];let receive,html;
  const reg=map=>(id,fn)=>{map[id]=fn;return {dispose(){delete map[id]}}};
  const plugin=await activate({id:'alma-flow',flowProfiles:async()=>['qa-delivery','developer','researcher','operator','project-manager'].map(id=>({id,enabled:true})),storagePath,events:{on:reg(events)},commands:{register:reg(commands)},tools:{register:reg(tools)},ui:{createPanel(opts){html=opts.html;return {onMessage(fn){receive=fn;return {dispose(){}}},show(){},postMessage(f){frames.push(f)}}},createStatusBarItem(){return {show(){}}}}});
  t.after(()=>{plugin.dispose();rmSync(storagePath,{recursive:true,force:true})});
  async function call(args,threadId='owner'){
    const out={};await events['tool.willExecute']({tool:'plugin--alma-flow--work',context:{threadId},args},out);
    return tools.work.execute(out.args);
  }
  return {call,events,receive,frames,html};
};
test('原生视图：绑定后能看到已完成的真实记录，切换即清空',async t=>{
  const {call,receive,frames,events,html}=await run(t);assert.match(html,/flowUI/);
  const b={id:'sample',project:'class',goal:'demo',version:'v1'};
  await call({...b,action:'add',role:'main',authorization:'local',stage:'build',next:'check'});
  await call({...b,action:'plan',ids:['sample'],terminalIds:['sample'],authorization:'local'});const {attempt}=(await call({...b,action:'claim'})).item;assert((await call({...b,action:'start',attempt,instance:'owner'})).ok);await call({...b,action:'done',attempt,evidence:'readback'});
  const key=randomBytes(32);const code='74532109';await receive({type:'join',key:key.toString('base64'),proof:randomBytes(32).toString('base64'),code});
  assert.equal(frames.length,0);assert((await call({action:'connect',view:code})).ok);
  function read(m){const d=createDecipheriv('aes-256-gcm',key,Buffer.from(m.iv,'base64'));const v=Buffer.from(m.body,'base64');d.setAuthTag(v.subarray(-16));return JSON.parse(Buffer.concat([d.update(v.subarray(0,-16)),d.final()]).toString())}
  const data=read(frames[0]).data;assert.equal(data.stats.done,1);assert.equal(data.rows[0].id,'sample');
  assert(!JSON.stringify(frames).includes('sample'));await events['thread.activated']({threadId:'another'});assert.equal(read(frames[1]).clear,true);
});
test('只读迁入及费用未知的唤醒不写入工作记录',async t=>{
  const {call}=await run(t);const manifest={project:'demo',goal:'goal',version:'one',items:[{id:'task',role:'developer',stage:'develop',next:'check',depends:[]}]};
  assert((await call({action:'preview',manifest})).ok);assert.equal((await call({action:'import',manifest})).ok,false);
  assert.equal((await call({action:'arm',budget:1,maxCost:1,currency:'USD'})).ok,false);assert.equal((await call({action:'status'})).items.length,0);
});

test('F06 读取尚未返回时停用，绝不继续查询宿主',async t=>{
  const {makeDesktop}=await import('../desktop.mjs');
  const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});let queries=0,release;
  globalThis.fetch=async()=>{queries++;throw Error('unexpected')};
  const d=makeDesktop({context:{events:{on(){return {dispose(){}}}}},store:{get(){},set(){}},ledger:()=>new Promise(r=>{release=r}),subscriptions:[],count:{}});
  const r=d.action('owner123',{action:'overview'}).catch(()=>null);d.dispose();release({ok:true,items:[{instance:'one',status:'RUNNING'}],next:[]});
  const out=await r;assert.equal(queries,0);assert(!out?.ok);
});
test('F09 只经可信宿主适配器授权，提醒事件触发一次，用户输入不能自行配置发送器',async()=>{
  const {makeDesktop}=await import('../desktop.mjs');
  const data=new Map(),store={get:(k,d)=>data.get(k)??d,set:(k,v)=>data.set(k,v),exclusive:f=>f()};
  const id='session-A',key={project:'demo',goal:'verify',id:'qa',attempt:'x',version:'r1'};
  let due=false,approved=false,calls=0;
  const ledger=async()=>({ok:true,items:[{...key,status:'RUNNING',instance:'agent',attempts:[{attempt:'x',version:'r1',instance:'agent',startedAt:'2026-12-29T02:00:00Z'}],observed:due?{attempt:'x',instance:'agent',reason:'succeeded'}:null}],next:[{...key,kind:due?'check':'inflight'}]});
  const adapter={quote:async()=>({currency:'USD',maxCost:0.01}),verifyConsent:async()=>approved,sendBounded:async(owner,text,limit)=>{assert.equal(owner,id);assert.equal(limit.maxCost,0.02);assert(!text.includes('demo'));calls++}};
  const d=makeDesktop({context:{events:{on(){return{dispose(){}}}}},subscriptions:[],ledger,store,count:{},wakeAdapter:adapter});
  const args={...key,action:'arm',budget:0.02,maxCost:0.02,currency:'USD',expiresAt:new Date(Date.now()+60000).toISOString(),authorization:'owner',evidence:'reference'};
  assert(!(await d.action(id,args)).ok);approved=true;assert((await d.action(id,args)).ok);
  await d.onReminder(id);assert.equal(calls,0);due=true;await Promise.all([d.onReminder(id),d.onReminder(id)]);assert.equal(calls,1);d.dispose();
});

test('需求进入工具与快照，工作项全部结束仍需独立签收，跨线程不可见',async t=>{
  const {call,events}=await run(t);
  const base={project:'demo',goal:'feature',version:'release1',authorization:'local'};
  async function complete(id,role,stage){
    const b={...base,id};assert.ok((await call({...b,action:'add',role,stage,next:'核实'})).ok);
    const {attempt}=(await call({...b,action:'claim'})).item;
    const event={tool:'Task',context:{threadId:'owner'},args:{agent_id:role,prompt:'flow-attempt='+attempt+'\nverify'}};
    const out={};await events['tool.willExecute'](event,out);assert(!out.cancel);
    await events['tool.didExecute']({...event,result:{taskId:'test-'+id,status:'completed'}});
    assert.ok((await call({...b,action:'route',attempt,decision:'terminal',reason:'独立验证',evidence:'verified'})).ok);
    assert.ok((await call({...b,action:'done',attempt,evidence:'checked-'+id})).ok);return attempt;
  }
  await complete('dev','developer','实施');const attempt=await complete('qa','qa-delivery','验收');
  const req={...base,id:'R1',action:'requirement',title:'进度按需求显示',criteria:'无签收不计算完成',depends:['dev']};
  const res=await call(req);assert.equal(res.ok,true,res.error);assert.equal(res.requirement.status,'review');
  const view=async(owner='owner')=>(await call({action:'overview'},owner)).snapshot;
  const before=await view();assert.equal(before.stats.done,2);assert.equal(before.requirements.length,1);assert.equal(before.requirements[0].status,'review');
  assert.equal(before.requirements[0].authorization,undefined);assert.deepEqual((await view('other')).requirements,[]);
  const sign={...base,id:'R1',action:'signoff',qaId:'qa',attempt,evidence:'test-qa-confirmed'};
  assert.equal((await call({...sign,attempt:'stale'})).ok,false);
  const ok=await call(sign);assert.equal(ok.ok,true,ok.error);assert.equal((await view()).requirements[0].status,'accepted');
  assert.equal((await call({action:'status',detail:'full'})).requirements[0].status,'accepted');
  assert.equal((await call({action:'board'})).rows.length,0);
});

test('产品清单真实工具链，确认导入不得跳过、跨线程或重放',async t=>{
  const {call,events}=await run(t);const owner='owner26';
  const b={project:'class',goal:'g',version:'v1',authorization:'用户已确认'};
  const runOp=args=>call({...b,action:'portfolio',...args},owner);
  assert((await call({...b,action:'add',id:'dev',role:'developer',stage:'开发',next:'核验'},owner)).ok);
  assert((await call({...b,action:'requirement',id:'R1',title:'测试条件',criteria:'按班级筛选',depends:['dev']},owner)).ok);
  const def={op:'define',uid:'FR-01',title:'成绩查询',module:'成绩分析',revision:'v1',milestone:'一期',endpoint:'本机验收',checks:[{id:'R1',label:'按班级筛选'}]};
  assert((await runOp(def)).ok);const snapshot=(await call({action:'overview'},owner)).snapshot;
  assert.equal(snapshot.projects[0].catalog.items[0].title,'成绩查询');assert.equal(snapshot.projects[0].catalog.scope.confirmed,false);
  const {plan}=await runOp({op:'export'});Object.assign(plan.items[0],{uid:'FR-02',title:'年级排名'});
  const args={op:'import',plan,evidence:'原清单'};assert(!(await runOp({...args,confirmedImport:true})).ok);
  const pending=await runOp(args);assert(!pending.ok&&pending.confirmation);
  const send=threadId=>events['chat.message.willSend']({threadId,content:pending.confirmation});
  await send('other26');assert(!(await runOp(args)).ok);await send(owner);
  assert.equal((await runOp(args)).drafts,1);assert(!(await runOp(args)).ok);
  const items=(await runOp({op:'list'})).catalog.items;assert.equal(items[1].status,'draft');assert.equal(items[1].accepted,false);
});

test('原生移交入口逐端确认并复核工作区，项目目录随所有权切换',async t=>{
  const {call,events}=await run(t),source='source26',target='target26';
  const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original});
  let same=false;globalThis.fetch=async url=>{
    const id=new URL(url).pathname.split('/').at(-1);
    return {ok:true,json:async()=>id==='subagents'?{subagents:[]}:{id,workspaceId:same||id===source?'aa':'bb'}};
  };
  const b={project:'demo',goal:'g',version:'v1',authorization:'本机隔离'};
  const confirm=async(owner,args)=>{
    const r=await call(args,owner);assert(!r.ok&&r.confirmation);
    await events['chat.message.willSend']({threadId:owner,content:r.confirmation});return call(args,owner);
  };
  assert((await call({...b,action:'add',id:'dev',stage:'实施',role:'developer',next:'验收'},source)).ok);
  assert((await call({...b,action:'requirement',id:'R1',depends:['dev'],title:'班级查询',criteria:'按班级筛选'},source)).ok);
  const p={...b,action:'portfolio',op:'list'};
  assert((await call({...p,op:'define',module:'成绩',title:'成绩查询',uid:'FR-01',revision:'v1',milestone:'一期',endpoint:'本地验收',checks:[{id:'R1',label:'按班级筛选'}]},source)).ok);
  const offer={...b,action:'offer',targetThread:target,evidence:'checked'};
  assert(!(await confirm(source,offer)).ok);same=true;
  const ticket=await confirm(source,offer);assert(ticket.ok,ticket.error);
  assert(!(await call(p,target)).ok);const r=await confirm(target,{...b,action:'accept',evidence:'verified',offerId:ticket.offerId});assert(r.ok,r.error);
  assert.equal((await call(p,target)).catalog.items[0].uid,'FR-01');assert(!(await call(p,source)).ok);
});

test('overview 支持项目筛选并拒绝无效范围',async t=>{
  const {call}=await run(t);
  for(const project of ['alpha','beta']){
    const b={project,goal:'g',version:'v1',authorization:'local'};
    assert((await call({...b,action:'add',id:'dev',role:'developer',stage:'开发',next:'验收'})).ok);
    assert((await call({...b,action:'requirement',id:'R',title:project,criteria:'验收',depends:['dev']})).ok);
    assert((await call({...b,action:'portfolio',op:'define',uid:'FR-'+project,module:'模块',title:project,revision:'v1',milestone:'一期',endpoint:'本机',checks:[{id:'R',label:'验收'}]})).ok);
  }
  const result=await call({action:'overview',project:'alpha'});assert.equal(result.ok,true,result.error);
  assert.deepEqual(result.snapshot.rows.map(r=>r.project),['alpha']);
  assert.deepEqual(result.snapshot.requirements.map(r=>r.project),['alpha']);
  assert.deepEqual(result.snapshot.projects.map(r=>r.project),['alpha']);
  assert.deepEqual(result.snapshot.projects[0].catalog.items.map(r=>r.title),['alpha']);
  assert((await call({action:'overview',project:'alpha',goal:'g'})).ok);
  assert.equal((await call({action:'overview'})).snapshot.rows.length,2);
  for(const args of [{goal:'g'},{project:''},{project:42},{project:'alpha',goal:''},{project:'alpha',goal:null}]){
    const r=await call({action:'overview',...args});assert.equal(r.ok,false);assert(!/面板|视图/.test(r.error));
  }
});

test('无面板按项目读取单次快照，拒绝越权与异常正文泄露',async t=>{
  const {makeDesktop}=await import('../desktop.mjs');let calls=0;
  const cells=['alpha','beta'].map(project=>({project,goal:'g',id:'job',stage:'检查',role:'developer',status:'READY'}));
  const ledger=async(owner,a)=>{
    calls++;if(a.goal==='broken')throw Error('private-raw-detail');
    return {ok:true,items:cells,next:cells.map(i=>({...i,kind:i.project==='alpha'?'ready':'blocked'})),catalogs:cells.map(({project})=>({project,catalog:{items:[{title:project}]}}))};
  };
  const d=makeDesktop({context:{events:{on(){}}},subscriptions:[],ledger,store:{get(){},set(){}},count:{}});t.after(()=>d.dispose());
  assert.equal(d.mount(),false);
  const x=await d.action('owner',{action:'overview',project:'alpha'});
  assert.equal(calls,1);assert(x.ok);assert.equal(x.snapshot.stats.ready,1);assert.equal(x.snapshot.stats.blocked,0);
  assert(!JSON.stringify(x).includes('beta'));assert.equal(cells.length,2);
  const e=await d.action('owner',{action:'overview',project:'alpha',goal:'broken'});
  assert(!e.ok);assert(!e.error.includes('private-raw-detail'));
});
test('其他主线程拥有的目标不可读；单项目筛选不可跨线程',async t=>{
  const {call}=await run(t);const b={project:'alpha',goal:'g'};
  assert((await call({...b,action:'add',role:'developer',stage:'实施',version:'v1',authorization:'local',id:'job',next:'核对'})).ok);
  const denied=await call({...b,action:'overview'},'other');assert(!denied.ok);assert.doesNotMatch(denied.error,/配对|面板|连接/);
  const other=await call({action:'overview',project:'alpha'},'other');assert.equal(other.snapshot.rows.length,0);
});