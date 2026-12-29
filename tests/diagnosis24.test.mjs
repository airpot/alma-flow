import test from 'node:test';
import assert from 'node:assert/strict';
import {projectSnapshot} from '../metrics.mjs';
import {createTransfer} from '../transfer.mjs';
import {createLedger} from '../ledger.mjs';
const at=n=>new Date(Date.now()-n*60000).toISOString();
const record={id:'T',project:'demo',goal:'g',role:'developer',status:'RUNNING',stage:'build',updatedAt:at(40),instance:'abc',next:'核查结果，等待下游。',version:'req/1',attempts:[{instance:'abc',claimedAt:at(50)}]};
const snapshot=(state,item=record,lastActivityAt)=>projectSnapshot({ok:true,items:[item],next:[]},{instances:[{id:'abc',state,startedAt:at(49),lastActivityAt}]}).snapshot;
test('宿主异常中止及已结束未回收均须查证，不能列为在跑',()=>{
 for(const state of ['terminated','completed','failed']){
   const s=snapshot(state);assert.equal(s.stats.check,1);assert.equal(s.stats.running,0);assert.equal(s.rows[0].status,'RUNNING');assert(s.rows[0].diagnosis);
 }
 assert.equal(snapshot('terminated',{...record,status:'DONE'}).stats.done,1);
 assert.equal(snapshot('running',record,at(2)).rows[0].diagnosis,null);
 assert.equal(snapshot('running').rows[0].next,record.next);
});
test('接管多版本目标时，核对全部条目的版本组合，单一伪报不通过',async()=>{
 const map=new Map(),store={get:(k,d)=>structuredClone(map.get(k)??d),set:(k,v)=>map.set(k,structuredClone(v)),exclusive:f=>f()};
 const tx=createTransfer(store,{verify:async()=>true}),l=createLedger(store);
 for(const [id,version] of [['one','req/1'],['two','req/2']])assert((await l('source',{...record,action:'add',id,version,authorization:'local'})).ok);
 const read=await tx('source',{action:'project',project:'demo'});const version=read.goals[0].transferVersion;assert(version);
 const b={project:'demo',goal:'g',evidence:'confirmed',authorization:'allowed',targetThread:'target'};
 assert(!(await tx('source',{...b,action:'offer',version:'req/1'})).ok);
 const offer=await tx('source',{...b,action:'offer',version});assert(offer.ok,offer.error);
 assert((await tx('target',{...b,action:'accept',offerId:offer.offerId,version})).ok);
 const rows=(await l('target',{action:'status'})).items;assert.equal(rows.length,2);assert(rows.every(x=>!x.authorization));
});
