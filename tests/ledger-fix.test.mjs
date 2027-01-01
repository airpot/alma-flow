import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {transitions} from '../transitions.mjs';
import {schedule} from '../schedule.mjs';

const scope={project:'p',goal:'g',version:'auto1'};
function fixture(){
 const data=new Map();let proof={grant:{...scope,owner:'owner',origin:'u',workspace:'ws',model:'m',authorizedAt:1},revision:'r1',sourceIds:['card']};
 const store={get:async(k,d)=>structuredClone(data.has(k)?data.get(k):d),set:async(k,v)=>data.set(k,structuredClone(v))};
 const ledger=createLedger(store,{strict:true,verifyBusiness:async()=>proof});
 return {run:input=>ledger('owner',{...scope,...input}),revoke:()=>{proof=null}};
}
const auto={action:'enroll',id:'legacy',role:'developer',stage:'任务执行',next:'inspect',authorization:'仅跟踪当前会话已有操作，不新增授权'};
const manual={action:'add',id:'manual',role:'developer',stage:'implement',next:'work',authorization:'authorized'};
const mapping={action:'adopt',revision:'r1',steps:[{id:'work',businessId:'card',step:'triage',role:'researcher',depends:[],next:'inspect'}]};
test('automatic plan remains consistent and extendable after explicit add',async()=>{
 const f=fixture();assert.equal((await f.run(auto)).ok,true);assert.equal((await f.run(manual)).ok,true);
 const s=await f.run({action:'status'});assert.equal(s.plans[0].automatic,true);assert.deepEqual(s.plans[0].ids,['legacy','manual']);
 assert.equal((await f.run({action:'claim',id:'manual'})).ok,true);
 assert.equal((await f.run({...auto,id:'legacy2'})).ok,true);
 assert.equal((await f.run(mapping)).ok,true);
 assert.equal((await f.run(mapping)).ok,false);
 f.revoke();assert.equal((await f.run({action:'claim',id:'work'})).ok,false);
});
test('incompatible add is rejected without changing the plan',async()=>{
 const f=fixture();await f.run(auto);assert.equal((await f.run({...manual,version:'other'})).ok,false);
 const s=await f.run({action:'status'});assert.deepEqual(s.plans[0].ids,['legacy']);assert.deepEqual(s.items.map(i=>i.id),['legacy']);
});
test('trusted business-linked mirror completion yields one review; independent history stays quiet',()=>{
 const attempt={attempt:'a',version:'auto1',instance:'worker',trustedBinding:true,startedAt:'2027-01-01T00:00:00Z',dispatchedAt:'2027-01-01T00:00:00Z',completedAt:'2027-01-01T00:01:00Z',evidence:'receipt'};
 const item={...scope,id:'mirror',origin:'auto',businessId:'card',step:'implement',role:'developer',status:'DONE',attempt:'a',instance:'worker',evidence:'receipt',attempts:[attempt]};
 const plan={...scope,automatic:true,closed:false,ids:['mirror'],terminalIds:[]};
 const state={ok:true,items:[item],plans:[plan],jobs:[],next:[]};state.transitions=transitions(state);
 assert.equal(schedule(state).reviewQueue.length,1);
 const independent={...item,businessId:undefined,step:undefined};const quiet={...state,items:[independent]};quiet.transitions=transitions(quiet);
 assert.equal(schedule(quiet).reviewQueue.length,0);
 const history=Array.from({length:100},(_,n)=>({...independent,id:`old-${n}`}));
 const bulk={...quiet,items:history};bulk.transitions=transitions(bulk);assert.equal(schedule(bulk).reviewQueue.length,0);
 const successor={...scope,id:'next',role:'researcher',status:'READY',authorization:'allowed',depends:['mirror']};
 const linked={...state,items:[item,successor],plans:[{...plan,ids:['mirror','next']}]};linked.transitions=transitions(linked);
 assert.equal(linked.transitions[0].successorId,'next');assert.equal(schedule(linked).reviewQueue.length,0);
});
