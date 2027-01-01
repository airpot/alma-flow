import test from 'node:test';
import assert from 'node:assert/strict';
import {createEntry} from '../entry.mjs';

const attempt='12345678-1234-1234-1234-123456789abc';
function fixture(){
 const records=new Map(),states=new Map();let queries=0;
 const store={get:async k=>records.get(k),set:async(k,v)=>records.set(k,v),exclusive:async fn=>fn()};
 const ledger=async id=>{queries++;return states.get(id)};
 const entry=createEntry({store,ledger,control:{},stopped:()=>false,context:{}});
 const setup=(id='a')=>{records.set('entry:'+id,{project:'p',goal:'g',version:'v'});states.set(id,{ok:true,plans:[{project:'p',goal:'g',automatic:true}],items:[{project:'p',goal:'g',id:'intake',version:'v',status:'READY'}],jobs:[],next:[{project:'p',goal:'g',id:'intake',kind:'ready',action:'盘点'}]})};
 const call=async(tool,args,result,id='a')=>{const out={result};await entry.feedback({tool,args,result,context:{threadId:id}},out);return out.result};
 return {setup,states,call,entry,queries:()=>queries};
}

test('重复反馈按线程去重，同数换项与重新激活仍可见',async()=>{
 const f=fixture();f.setup();f.setup('b');
 const original={stdout:'ok',exitCode:0};
 assert((await f.call('Bash',{},original)).flow);
 assert.deepEqual(await f.call('Bash',{},original),original);
 assert((await f.call('Bash',{},original,'b')).flow);
 const s=f.states.get('a');s.items[0].id='other';s.next[0].id='other';
 assert((await f.call('Bash',{},original)).flow);
 s.next=[];s.items=[];s.plans=[];await f.call('Bash',{},original);
 s.plans=[{project:'p',goal:'g',automatic:true}];s.items=[{project:'p',goal:'g',id:'other',version:'v',status:'READY'}];s.next=[{project:'p',goal:'g',id:'other',kind:'ready',action:'盘点'}];
 assert((await f.call('Bash',{},original)).flow);
});

test('同数同项换版本或 attempt 时重新提示，完全重复仍抑制',async()=>{
 const f=fixture();f.setup();const s=f.states.get('a'),result={stdout:'ok',exitCode:0};
 s.items.push({project:'other',goal:'g',id:'intake',version:'unrelated',attempt:'unrelated',status:'READY'});
 s.next.push({project:'p',goal:'g',id:'task',kind:'check',action:'核对'});
 s.items.push({project:'p',goal:'g',id:'task',version:'v1',attempt:'a1',status:'RUNNING'});
 assert((await f.call('Bash',{},result)).flow);
 assert.deepEqual(await f.call('Bash',{},result),result);
 s.items[2].version='v2';
 assert((await f.call('Bash',{},result)).flow);
 assert.deepEqual(await f.call('Bash',{},result),result);
 s.items[2].attempt='a2';
 assert((await f.call('Bash',{},result)).flow);
 assert.deepEqual(await f.call('Bash',{},result),result);
 s.items[1].version='changed';
 assert.deepEqual(await f.call('Bash',{},result),result);
 s.next.reverse();
 assert.deepEqual(await f.call('Bash',{},result),result);
});

test('暂停后未发生工具调用，再恢复仍重新提示',async()=>{
 const f=fixture();f.setup();const result={stdout:'ok',exitCode:0};
 assert((await f.call('Bash',{},result)).flow);
 await f.entry.message({threadId:'a',content:'暂停开发'});
 await f.entry.message({threadId:'a',content:'继续'});
 assert((await f.call('Bash',{},result)).flow);
});

test('真实任务绑定、终态和失败原件完整，空状态不附 flow',async()=>{
 const f=fixture();f.setup();const s=f.states.get('a');
 s.items=[{project:'p',goal:'g',id:'task-real',version:'v',attempt,instance:'real-task-id',status:'RUNNING'}];s.next=[];
 const args={prompt:`flow-attempt=${attempt}\nhello`};
 const start={taskId:'real-task-id',status:'running',result:'raw'};
 const first=await f.call('Task',args,start);assert.equal(first.flow.id,'task-real');assert.equal(first.flow.attempt,attempt);assert.equal(first.taskId,'real-task-id');
 for(const status of ['completed','failed','unknown']){
  const result={task_id:'real-task-id',status,error:'original error',result:'original receipt'};
  const out=await f.call('TaskOutput',{task_id:'real-task-id'},result);
  assert.equal(out.status,status);assert.equal(out.error,result.error);assert.equal(out.result,result.result);
 }
 s.items=[];s.plans=[];const empty={status:'unknown',error:'raw'};assert.deepEqual(await f.call('TaskOutput',{task_id:'missing'},empty),empty);
 const before=f.queries();assert.deepEqual(await f.call('Bash',{},'raw'),'raw');assert.equal(f.queries(),before);
});

test('相同重复样本实际 UTF8 输出减少',async()=>{
 const f=fixture();f.setup();const sample={stdout:'same',exitCode:0};
 const first=await f.call('Bash',{},sample);let before=0,after=0;
 for(let i=0;i<10;i++){before+=Buffer.byteLength(JSON.stringify(first));after+=Buffer.byteLength(JSON.stringify(await f.call('Bash',{},sample)))}
 assert(after<before,`${after} >= ${before}`);
 console.log(`repeat UTF8: ${before} -> ${after} bytes`);
});
