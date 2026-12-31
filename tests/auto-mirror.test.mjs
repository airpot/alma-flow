import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {schedule} from '../schedule.mjs';

function store(){const data=new Map();return {async get(k,d){return structuredClone(data.has(k)?data.get(k):d)},async set(k,v){data.set(k,structuredClone(v))}}}
const base={project:'p',goal:'g',id:'a',version:'auto1',role:'developer',stage:'任务执行',next:'run',authorization:'仅跟踪当前会话已有操作，不新增授权'};
async function running(l){const a=await l('thread',{...base,action:'enroll'});const attempt=a.item.attempt;await l('thread',{...base,action:'dispatch',attempt});await l('thread',{...base,action:'start',attempt,instance:'worker',trustedTask:true});return attempt}

test('successful observed auto execution closes idempotently without formal route',async()=>{
 const l=createLedger(store(),{strict:true}),attempt=await running(l);
 const input={...base,action:'observe',attempt,instance:'worker',reason:'succeeded'};
 const result=await l('thread',input);assert.equal(result.item.origin,'auto');assert.equal(result.item.status,'DONE');assert.ok(result.item.evidence);assert.ok(result.item.attempts[0].completedAt);
 assert.equal((await l('thread',input)).duplicate,true);
 assert.deepEqual((await l('thread',{action:'status'})).transitions,[]);
});

test('reconcileAuto closes only matching successful legacy observations and is idempotent',async()=>{
 const s=store(),l=createLedger(s,{strict:true}),attempt=await running(l),key='alma-flow:thread:thread';
 const state=await s.get(key);const i=state.groups[0].items[0];delete i.origin;i.observed={reason:'succeeded',attempt,instance:'worker',at:new Date().toISOString()};await s.set(key,state);
 const a=await l('thread',{action:'reconcileAuto',project:'p',goal:'g'});assert.equal(a.ok,true);assert.equal(a.reconciled,1);
 const b=await l('thread',{action:'reconcileAuto',project:'p',goal:'g'});assert.equal(b.reconciled,0);assert.equal((await l('thread',{action:'status'})).items[0].status,'DONE');
});

test('mirror jobs do not trigger scheduler review',()=>{
 const i={...base,origin:'auto',status:'RUNNING',attempt:'a',instance:'thread'};
 const r=schedule({ok:true,items:[i],next:[],jobs:[{...base,attempt:'a',status:'notice'}],plans:[],transitions:[]},{now:Date.now()});
 assert.deepEqual(r.reviewQueue,[]);assert.notEqual(r.action,'send');
});
