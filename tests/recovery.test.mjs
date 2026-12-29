import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, appendFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { createLedger } from '../ledger.mjs';
import { diskStore } from '../main.mjs';

const self=fileURLToPath(import.meta.url);
const scope={project:'isolated',goal:'concurrent',version:'r1/d1/a1/c1'};
const perform = root => {
  const call=createLedger(diskStore(root));
  return (action,id,rest={})=>call('owner',{...scope,id,action,...rest});
};
if(process.argv[2]==='deliver'){
  const root=process.argv[3], op=perform(root);
  const {item}=await op('claim','B');
  assert((await op('start','B',{attempt:item.attempt,instance:`child-${process.pid}`})).ok);
  appendFileSync(join(root,'delivered'),'B\n',{flush:true});
  process.exit(27); // 交付已生效，模拟调度者在登记结果前退出
}else if(process.argv[2]==='long'){
  process.send('running');
  await once(process,'message');
  process.exit(1); // 预设首次验收失败
}else{
  test('跨进程回读、释放资源、独立交付、返工和复验',{timeout:12000},async t=>{
    const root=mkdtempSync(join(dirname(self),'.run-'));
    t.after(()=>rmSync(root,{force:true,recursive:true}));
    const spawn=role=>fork(self,[role,root],{execArgv:[],env:{...process.env,NODE_TEST_CONTEXT:''},stdio:['ignore','ignore','inherit','ipc']});
    let op=perform(root);
    const add=async (id,extra={})=>assert((await op('add',id,{role:'qa-delivery',stage:'verify',next:'check',authorization:'isolated',...extra})).ok);
    await add('A');await add('B');await add('hold',{resource:'push'});await add('C',{resource:'push'});
    const holder=(await op('claim','hold')).item;
    const a=(await op('claim','A')).item;
    const long=spawn('long');t.after(()=>{if(long.exitCode===null)long.kill()});
    assert.equal((await once(long,'message'))[0],'running');
    const exit=once(long,'exit');
    assert((await op('start','A',{attempt:a.attempt,instance:`long-${long.pid}`})).ok);
    assert.equal((await op('claim','C')).ok,false);
    const unlocked=await op('done','hold',{attempt:holder.attempt,evidence:'owner released'});
    assert(unlocked.next.some(x=>x.id==='C'&&x.kind==='ready'));
    const c=(await op('claim','C')).item;
    const b=spawn('deliver');assert.equal((await once(b,'exit'))[0],27);
    op=perform(root);
    const pending=(await op('status')).items.find(x=>x.id==='B');
    assert.equal(pending.status,'RUNNING');assert.equal((await op('claim','B')).ok,false);
    const attempt=pending.attempt;
    assert((await op('unknown','B',{attempt,reason:'exit',next:'read target'})).ok);
    const read=()=>readFileSync(join(root,'delivered'),'utf8');
    assert.equal(read(),'B\n');
    assert((await op('reconcile','B',{attempt,reason:'done',evidence:'read B',next:'verified'})).ok);
    assert.equal((await op('claim','B')).ok,false);
    appendFileSync(join(root,'delivered'),'C\n');assert.equal(read(),'B\nC\n');
    assert((await op('done','C',{attempt:c.attempt,evidence:'read C'})).ok);
    assert.equal(long.exitCode,null);long.send('finish');assert.equal((await exit)[0],1);
    assert((await op('block','A',{attempt:a.attempt,reason:'fixture failed',next:'repair'})).ok);
    assert((await op('reconcile','A',{attempt:a.attempt,reason:'failed',next:'repair',evidence:'exit 1'})).ok);
    await add('repair',{role:'developer',stage:'fix'});
    const repair=(await op('claim','repair')).item;
    assert((await op('done','repair',{attempt:repair.attempt,evidence:'fixture v2'})).ok);
    const version='r1/d1/a1/c2';
    assert((await op('revise','A',{version,reason:'new fixture',next:'QA'})).ok);
    assert.equal((await op('claim','A',{version})).ok,false,'修订后不得凭旧批准开工');
    assert((await op('authorize','A',{version,authorization:'isolated fixture recheck'})).ok);
    const fix=(await op('claim','A',{version})).item;
    assert.notEqual(fix.attempt,a.attempt);
    assert((await op('done','A',{version,attempt:fix.attempt,evidence:'simulated second review'})).ok);
    assert.deepEqual((await perform(root)('status')).next,[]);
  });
}
