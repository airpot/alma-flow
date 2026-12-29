import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { diskStore } from '../main.mjs';
import { createLedger } from '../ledger.mjs';
const self=fileURLToPath(import.meta.url);
const base={project:'scope',goal:'recovery',id:'job',version:'r/d/a/c'};
if(process.argv[2]==='worker'){
  const store=diskStore(process.argv[3]);
  // Widen the window between reading the original state and committing a claim.
  const write=store.set;
  store.set=async (...args)=>{await delay(80);await write(...args)};
  const start=once(process,'message');process.send('ready');await start;
  const r=await createLedger(store)('owner',{action:'claim',...base});
  process.send({ok:r.ok,attempt:r.item?.attempt});process.disconnect();
}else{
  test('两个独立进程同时恢复时只有一个能认领，磁盘记录为胜者',{timeout:10000},async t=>{
    const root=await mkdtemp(join(dirname(self),'.claim-'));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const op=createLedger(diskStore(root));
    assert((await op('owner',{...base,action:'add',stage:'verify',role:'qa-delivery',next:'check',resource:'shared',authorization:'fixture'})).ok);
    const workers=[1,2].map(()=>fork(self,['worker',root],{execArgv:[],stdio:['ignore','ignore','inherit','ipc']}));
    t.after(()=>workers.forEach(w=>{if(w.exitCode===null)w.kill()}));
    await Promise.all(workers.map(w=>once(w,'message')));
    const replies=workers.map(w=>once(w,'message'));
    workers.forEach(w=>w.send('run'));
    const wins=(await Promise.all(replies)).map(([message])=>message).filter(x=>x.ok);
    assert.equal(wins.length,1);
    const check=await op('owner',{...base,action:'status'});
    assert.equal(check.items[0].attempt,wins[0].attempt);
    assert.equal(check.items[0].attempts.length,1);
  });
}
