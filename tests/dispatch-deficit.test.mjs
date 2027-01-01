import test from 'node:test';
import assert from 'node:assert/strict';
import {schedule} from '../schedule.mjs';

const ref = id => ({project:'p', goal:'g', version:'v', id});
const snapshot = extra => ({source:'test', revision:'r1', digest:'d', readAt:'2026-12-31T00:00:00Z', project:'p', goal:'g', version:'v', complete:true, total:1, ready:[ref('a')], bindings:[], ...extra});
const decide = businessSnapshot => schedule({ok:true, items:[], next:[], jobs:[], plans:[{project:'p',goal:'g',version:'v'}], businessSnapshot});

test('source-reported bindings cannot clear a dispatch deficit', () => {
  const result = decide(snapshot({bindings:[ref('a')]}));
  assert.deepEqual(result.dispatchGap.unbound.map(x => x.id), ['a']);
  assert.equal(result.reason, 'dispatch_deficit');
});

test('an empty source needs evidence of a complete zero snapshot', () => {
  assert.equal(decide(snapshot({ready:[], total:undefined})).dispatchGap.status, 'unknown');
  assert.equal(decide(snapshot({ready:[], total:0})).dispatchGap.status, 'known');
});

import {dispatchDeficit} from '../dispatch-deficit.mjs';
test('only a complete real Task and flow-attempt binding clears the deficit',()=>{
 const source=snapshot({bindings:[ref('a')]});
 const forged=dispatchDeficit(source,source.bindings,{project:'p',goal:'g',version:'v'});
 assert.deepEqual(forged.bound,[]);assert.deepEqual(forged.unfulfilled.map(x=>x.id),['a']);
 const real=dispatchDeficit(source,[{...ref('a'),taskId:'task-1',attempt:'attempt-1',flowAttempt:'attempt-1'}],{project:'p',goal:'g',version:'v'});
 assert.deepEqual(real.bound.map(x=>x.id),['a']);assert.deepEqual(real.unfulfilled,[]);
});
test('unknown snapshots never produce eligible business work',()=>{
 const result=dispatchDeficit({...snapshot({ready:[],total:undefined}),complete:false},[],{project:'p',goal:'g',version:'v'});
 assert.equal(result.status,'unknown');assert.deepEqual(result.eligible,[]);assert.deepEqual(result.unfulfilled,[]);
});

import {supervisor} from '../supervisor.mjs';
test('supervisor injects a complete snapshot only through the read adapter',async()=>{
 const state={ok:true,items:[],next:[],jobs:[],plans:[],requirements:[],transitions:[]};
 const store={exclusive:fn=>fn(),get:async(_k,d)=>d,set:async()=>{}};
 const ledger=async()=>structuredClone(state);
 const missing=supervisor({context:{},store,ledger,notify:()=>{},stopped:()=>false});
 assert.equal((await missing.inspect('owner')).businessSnapshot.complete,false);missing.dispose();
 const snapshotValue=snapshot({ready:[],total:0});
 const available=supervisor({context:{flowBusinessSnapshot:async()=>snapshotValue},store,ledger,notify:()=>{},stopped:()=>false});
 assert.equal((await available.inspect('owner')).businessSnapshot.digest,'d');available.dispose();
});

test('known unfulfilled work drives dispatch and snapshot identity changes progress',()=>{
 const businessSnapshot=snapshot({bindings:[ref('a')]});
 const state={ok:true,items:[],next:[],jobs:[],plans:[{project:'p',goal:'g',version:'v'}],businessSnapshot};
 const result=schedule(state);
 assert.equal(result.action,'send');assert.equal(result.reason,'dispatch_deficit');
 assert.deepEqual(result.dispatchPlan.unfulfilled.map(x=>x.id),['a']);
 const revised=schedule({...state,businessSnapshot:{...businessSnapshot,digest:'d2'}});
 assert.equal(revised.progress,result.progress);assert.notEqual(revised.dispatchPlan.digest,result.dispatchPlan.digest);
});


test('auto mirrors are excluded and snapshot scope must match the requested scope',()=>{
 const business=snapshot({ready:[ref('real'),{...ref('mirror'),origin:'auto'}],total:2});
 const scoped=dispatchDeficit(business,[],{project:'p',goal:'g',version:'v'});
 assert.equal(scoped.status,'known');
 assert.deepEqual(scoped.eligible.map(x=>x.id),['real']);
 assert.equal(dispatchDeficit(business,[],{project:'other',goal:'g',version:'v'}).status,'unknown');
 assert.equal(dispatchDeficit(business,[],{project:'p',goal:'g',version:'old'}).status,'unknown');
});

test('the same business deficit keeps a stable dispatch key across unrelated changes',()=>{
 const first=snapshot({ready:[ref('same-id')],total:1});
 const second={...first,digest:'new-revision'};
 const state={ok:true,items:[],next:[],plans:[{project:'p',goal:'g',version:'v'}],businessSnapshot:first};
 const a=schedule(state);
 const b=schedule({...state,items:[{project:'p',goal:'g',version:'v',id:'unrelated',status:'READY'}],businessSnapshot:second});
 assert.equal(a.progress,b.progress);
});

test('a snapshot cannot establish known scope without a trusted current scope',()=>{
 const result=dispatchDeficit(snapshot(),[]);
 assert.equal(result.status,'unknown');
 assert.deepEqual(result.eligible,[]);
});

