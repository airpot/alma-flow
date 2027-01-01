import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';

const scope={project:'p',goal:'g',version:'auto1'};
const grant={...scope,owner:'owner',origin:'u',workspace:'ws',model:'m',authorizedAt:1,allowedSteps:['test']};
const triage=(id,businessId)=>({id,businessId,step:'triage',role:'researcher',depends:[],next:'inspect'});
function fixture(){
 const data=new Map();
 const store={get:async(k,d)=>structuredClone(data.has(k)?data.get(k):d),set:async(k,v)=>data.set(k,structuredClone(v))};
 let proof={grant,revision:'r1',sourceIds:['a'],cardRevisions:{a:'a1'}};
 const ledger=createLedger(store,{strict:true,verifyBusiness:async()=>{if(proof instanceof Error)throw proof;return proof;}});
 return {run:input=>ledger('owner',{...scope,...input}),set:p=>proof=p};
}
async function old(f,auto=false){
 const r=await f.run({action:'enroll',id:'a',role:'developer',stage:auto?'任务执行':'implementation',next:'inspect',authorization:auto?'仅跟踪当前会话已有操作，不新增授权':'authorized'});
 assert.equal(r.ok,true,r.error); return r.item;
}
test('formal same-id legacy cannot claim or dispatch after separate triage mapping',async()=>{
 const f=fixture(), item=await old(f);
 assert.equal((await f.run({action:'adopt',revision:'r1',steps:[triage('triage-a','a')]})).ok,true);
 f.set(null);
 assert.equal((await f.run({action:'dispatch',id:'a',role:'developer',attempt:item.attempt})).ok,false);
 assert.equal((await f.run({action:'reassign',id:'a',role:'developer',reason:'retry',authorization:'authorized',attempt:item.attempt})).ok,true);
 assert.equal((await f.run({action:'claim',id:'a'})).ok,false);
});
test('trusted snapshot alone identifies an old same-id formal task',async()=>{
 const f=fixture(), item=await old(f);
 assert.equal((await f.run({action:'dispatch',id:'a',role:'developer',attempt:item.attempt})).ok,false);
});
test('unmapped formal work fails closed when its original proof is unavailable',async()=>{
 for(const proof of [null, {}, new Error('offline'), {grant:{...grant,goal:'other'},sourceIds:['a']}, {grant,sourceIds:[]}, {grant,sourceIds:['other']}] ) {
  const f=fixture(), item=await old(f); f.set(proof);
  assert.equal((await f.run({action:'dispatch',id:'a',role:'developer',attempt:item.attempt})).ok,false);
  assert.equal((await f.run({action:'reassign',id:'a',role:'developer',reason:'retry',authorization:'authorized',attempt:item.attempt})).ok,true);
  assert.equal((await f.run({action:'claim',id:'a'})).ok,false);
 }
});
test('fresh intake remains dispatchable without a business proof',async()=>{
 const f=fixture(); f.set(null);
 const seed=await f.run({action:'seed',id:'intake',role:'project-manager',stage:'intake',next:'inspect',authorization:'authorized'});
 assert.equal(seed.ok,true,seed.error);
 const claim=await f.run({action:'claim',id:'intake'}); assert.equal(claim.ok,true,claim.error);
 const dispatch=await f.run({action:'dispatch',id:'intake',role:'project-manager',attempt:claim.item.attempt}); assert.equal(dispatch.ok,true,dispatch.error);
});
test('automatic mirror and manual plan retain their existing dispatch',async()=>{
 const f=fixture(), item=await old(f,true);
 assert.equal((await f.run({action:'dispatch',id:'a',role:'developer',attempt:item.attempt})).ok,true);
 const g=fixture();
 assert.equal((await g.run({action:'add',id:'a',role:'developer',stage:'implementation',next:'inspect',authorization:'authorized'})).ok,true);
 const claim=await g.run({action:'claim',id:'a'}); assert.equal(claim.ok,true,claim.error);
 assert.equal((await g.run({action:'dispatch',id:'a',role:'developer',attempt:claim.item.attempt})).ok,true);
});
test('opaque new card does not prevent old card successor registration',async()=>{
 const f=fixture(); await old(f,true);
 assert.equal((await f.run({action:'adopt',revision:'r1',steps:[triage('triage-a','a')]})).ok,true);
 f.set({grant,revision:'r2',sourceIds:['a','CARD+NEW'],cardRevisions:{a:'a1','CARD+NEW':'new1'}});
 const result=await f.run({action:'adopt',revision:'r2',steps:[{id:'test-a',businessId:'a',step:'test',role:'developer',depends:['triage-a'],next:'test',writeScope:'D:/work'}]});
 assert.equal(result.ok,true,result.error);
});
test('business identifiers follow reader bounds while work fields stay restricted',async()=>{
 for(const id of ['', 'x'.repeat(257), 'bad\ncard']){
  const f=fixture(); await old(f,true); f.set({grant,revision:'r1',sourceIds:['a',id]});
  assert.equal((await f.run({action:'adopt',revision:'r1',steps:[triage('work','a')]})).ok,false);
 }
 const f=fixture(); await old(f,true); f.set({grant,revision:'r1',sourceIds:['a','CARD+NEW']});
 assert.equal((await f.run({action:'adopt',revision:'r1',steps:[triage('bad+work','CARD+NEW')]})).ok,false);
 assert.equal((await f.run({action:'adopt',revision:'r1',steps:[triage('work','CARD+NEW')]})).ok,true);
});
