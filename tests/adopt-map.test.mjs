import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {readBusinessSnapshot, qualifyBusinessSnapshot} from '../business-tasks.mjs?v=3.4.0';
import * as business from '../business-tasks.mjs?v=3.4.0';

const scope={project:'p',goal:'g',version:'auto1'};
const step=(id,businessId)=>({id,businessId,step:'triage',role:'researcher',depends:[],next:'inspect'});
function fixture(){
 const data=new Map(); const store={get:async(k,d)=>structuredClone(data.has(k)?data.get(k):d),set:async(k,v)=>data.set(k,structuredClone(v))};
 let verification={grant:{...scope,owner:'owner',origin:'u1',workspace:'ws',model:'m',authorizedAt:1},revision:'r1',sourceIds:['card']};
 return {store,data,setVerification:v=>verification=v,ledger:createLedger(store,{strict:true,verifyBusiness:async()=>verification})};
}
async function seed(f){return f.ledger('owner',{...scope,action:'enroll',id:'legacy',role:'developer',stage:'任务执行',next:'inspect',authorization:'仅跟踪当前会话已有操作，不新增授权'});}
async function snapshot(){
 const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
 const shard={schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'card',state:'active'}]};
 return readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
}
test('adopt maps distinct work ids atomically and rechecks authorization generation',async()=>{
 const f=fixture(), snap=await snapshot(), revision=snap.revision; assert.equal((await seed(f)).ok,true);
 f.setVerification({grant:{...scope,owner:'owner',origin:'u1',workspace:'ws',model:'m',authorizedAt:1,allowedSteps:['test']},revision,sourceIds:['card']});
 const request={...scope,action:'adopt',revision,steps:[step('work1','card'),{...step('work2','card'),step:'test',role:'developer',writeScope:'D:/work'}]};
 const r=await f.ledger('owner',request); assert.equal(r.ok,true,r.error);
 const status=await f.ledger('owner',{...scope,action:'status'});
 assert.equal(status.plans[0].automatic,true); assert.equal(status.items.filter(x=>x.businessId==='card').length,2);
 const q=qualifyBusinessSnapshot(snap,status);
 assert.equal(typeof business.isQualifiedSnapshot,'function'); assert.equal(business.isQualifiedSnapshot(q),true);
 assert.equal(business.isQualifiedSnapshot(structuredClone(q)),false);
 assert.deepEqual(q.ready.map(x=>x.id).sort(),['work1','work2']);
 const claim=await f.ledger('owner',{...scope,id:'work1',action:'claim'});assert.equal(claim.ok,true,claim.error);
 f.setVerification({grant:{...scope,owner:'owner',origin:'u2',workspace:'ws',model:'m',authorizedAt:2,allowedSteps:['test']},revision,sourceIds:['card']});
 assert.equal((await f.ledger('owner',{...scope,id:'work1',action:'dispatch',role:'researcher',attempt:claim.item.attempt})).ok,false);
});
test('adopt rejects invalid batch without writing any item',async()=>{
 const f=fixture();await seed(f);
 const r=await f.ledger('owner',{...scope,action:'adopt',revision:'r1',steps:[step('work1','card'),step('work2','missing')]});
 assert.equal(r.ok,false);
 const s=await f.ledger('owner',{...scope,action:'status'});assert.deepEqual(s.items.map(x=>x.id),['legacy']);
});

test('rejects duplicate mappings, self reported authority and changed source set',async()=>{
 const f=fixture();await seed(f);
 const first=await f.ledger('owner',{...scope,action:'adopt',revision:'r1',steps:[step('one','card')]});assert.equal(first.ok,true,first.error);
 assert.equal((await f.ledger('owner',{...scope,action:'adopt',revision:'r1',steps:[step('two','card')]})).ok,false);
 assert.equal((await f.ledger('owner',{...scope,action:'adopt',revision:'r1',grant:{},steps:[step('three','card')]})).ok,false);
 f.setVerification({grant:{...scope,owner:'owner',origin:'u1',workspace:'ws',model:'m',authorizedAt:1},revision:'r1',sourceIds:['card','other']});
 assert.equal((await f.ledger('owner',{...scope,action:'claim',id:'one'})).ok,false);
 assert.equal((await f.ledger('owner',{...scope,action:'reassign',id:'one',role:'developer',reason:'test',authorization:'test'})).ok,false);
});

test('qualified snapshot detects mutation and mapped completion needs evidence',async()=>{
 const s=await snapshot();
 const item={...scope,id:'work',businessId:'card',step:'triage',revision:s.revision,origin:'formal',role:'researcher',status:'DONE',depends:[],authorization:'verified'};
 const state={ok:true,plans:[{...scope,closed:false,ids:['work']}],items:[item],next:[],jobs:[]};
 const q=qualifyBusinessSnapshot(s,state);assert.deepEqual(q.reviewIds,['card']);
 assert.equal(business.isQualifiedSnapshot(q),true); q.ready.push({id:'forged'}); assert.equal(business.isQualifiedSnapshot(q),false);
});

test('business terminal state alone cannot clear unfinished mapped work',async()=>{
 const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
 const shard={schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'card',state:'done'}]};
 const s=await readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
 const item={...scope,id:'work',businessId:'card',step:'triage',revision:s.revision,origin:'formal',role:'researcher',status:'DONE',depends:[]};
 const state={ok:true,plans:[{...scope,closed:false,ids:['work']}],items:[item],next:[],jobs:[]};
 assert.deepEqual(qualifyBusinessSnapshot(s,state).reviewIds,['card']);
});