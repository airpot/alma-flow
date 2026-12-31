import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { activate } from '../main.mjs';

async function fixture(t){
  const storagePath=mkdtempSync(join(import.meta.dirname,'.v23-'));
  const hooks={},commands={},tools={},messages=[];
  const reg=o=>(id,fn)=>{o[id]=fn;return {dispose(){delete o[id]}}};
  const ctx={id:'alma-flow',flowProfiles:async()=>['qa-delivery','developer','researcher','operator','project-manager'].map(id=>({id,enabled:true})),storagePath,events:{on:reg(hooks)},tools:{register:reg(tools)},commands:{register:reg(commands)},ui:{showNotification(...args){messages.push(args)}}};
  let plugin=await activate(ctx);
  const call=async (threadId,action,more={})=>{
    const args={action,project:'sample',goal:threadId,id:'work',version:'v1',...more},out={};
    await hooks['tool.willExecute']({tool:'plugin--alma-flow--work',context:{threadId},args},out);
    const r=await tools.work.execute(out.args);assert(r.ok,r.error);return r;
  };
  const schedule=async (id,ms)=>{
    await call(id,'add',{stage:'qa',role:'developer',next:'HIDDEN_INTERNAL',authorization:'local'});
    const {attempt}=(await call(id,'claim')).item;
    const e={tool:'Task',context:{threadId:id},args:{agent_id:'developer',prompt:'flow-attempt='+attempt+'\nverify'}};
    const out={};await hooks['tool.willExecute'](e,out);assert(!out.cancel);
    await hooks['tool.didExecute']({...e,result:{taskId:id+'-run',status:'running'}});
    await call(id,'wait',{attempt,reason:'HIDDEN_INTERNAL',next:'HIDDEN_INTERNAL',checkAt:new Date(Date.now()+ms).toISOString()});
    return attempt;
  };
  t.after(async()=>{await plugin.dispose();rmSync(storagePath,{force:true,recursive:true})});
  return {call,schedule,messages,hooks,stop:()=>plugin.dispose(),reload:async()=>{await plugin.dispose();plugin=await activate(ctx)}};
}

test('到期在无查询时提醒，互不覆盖，不发送任务数据或自动续派',{timeout:10000},async t=>{
  const f=await fixture(t);
  await f.schedule('one-PRIVATE',1700);await f.schedule('two-PRIVATE',300);
  await delay(2350);
  assert.equal(f.messages.length,2);assert.doesNotMatch(JSON.stringify(f.messages),/HIDDEN|PRIVATE|sample/);
  for(const id of ['one-PRIVATE','two-PRIVATE']){
    const r=await f.call(id,'board');assert.equal(r.rows[0].status,'WAITING');assert.equal(r.rows[0].kind,'check');
  }
});

test('暂停、停用抑制通知，重进只恢复仍有效的本线程等待',{timeout:10000},async t=>{
  const f=await fixture(t);await f.schedule('paused',900);await f.call('paused','pause',{reason:'stop'});
  await f.schedule('rejoin',400);await f.stop();await delay(1300);assert.equal(f.messages.length,0);
  await f.reload();await f.hooks['chat.system.transform']({systemPrompt:'BASE',threadId:'rejoin'},{});
  await delay(500);assert.equal(f.messages.length,1);
});
