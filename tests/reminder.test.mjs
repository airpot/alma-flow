import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReminder } from '../reminder.mjs';
import { createLedger } from '../ledger.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const item = (overrides = {}) => ({ project:'p', goal:'g', id:'i', status:'RUNNING', version:'v', attempt:'a', instance:'x', attemptInvalidated:false, attempts:[{attempt:'a',version:'v'}], observed:{attempt:'a',instance:'x',reason:'succeeded',at:'2026-01-01T00:00:00Z'}, ...overrides });
const snapshot = i => ({ok:true,items:[i],next:[{project:i.project,goal:i.goal,id:i.id,kind:i.status==='WAITING' && Date.parse(i.checkAt)>Date.now()?'waiting':'check',diagnostic:i.status==='RUNNING'?'verify_receipt':null}]});

test('observed completion is rechecked, coalesced and notified once without arguments', async () => {
  let reads=0; const calls=[];
  const r=createReminder({ledger:async (thread,input)=>{reads++;assert.equal(thread,'t');assert.deepEqual(input,{action:'status'});return snapshot(item());},notify:(...args)=>calls.push(args),mergeMs:10});
  await Promise.all([r.refresh('t'),r.refresh('t')]); await sleep(40);
  await r.refresh('t'); await sleep(30);
  assert.ok(reads>=2); assert.deepEqual(calls,[[]]); r.dispose();
});

test('waiting deadline rechecks latest state; pause prevents notification', async () => {
  let state=item({status:'WAITING',observed:undefined,checkAt:new Date(Date.now()+40).toISOString()}); let reads=0, calls=0;
  const r=createReminder({ledger:async()=>{reads++;return snapshot(state)},notify:()=>calls++,mergeMs:5});
  await r.refresh('t'); state=item({status:'PAUSED'}); await sleep(100);
  assert.ok(reads>=2); assert.equal(calls,0); r.dispose();
});

test('due wait notifies and repeating the same deadline is idempotent', async () => {
  let calls=0; const state=item({status:'WAITING',observed:undefined,checkAt:new Date(Date.now()+30).toISOString()});
  const r=createReminder({ledger:async()=>snapshot(state),notify:()=>calls++,mergeMs:5});
  await r.refresh('t'); await sleep(90); await r.refresh('t'); await sleep(30);
  assert.equal(calls,1); r.dispose();
});

test('invalidated and mismatched attempts, non-check entries and disposal never notify', async () => {
  let state=snapshot(item({attemptInvalidated:true})), calls=0;
  const r=createReminder({ledger:async()=>state,notify:()=>calls++,mergeMs:5});
  await r.refresh('t'); state=snapshot(item({attempts:[{attempt:'a',version:'old'}]})); await r.refresh('t');
  state=snapshot(item()); state.next[0].kind='blocked'; await r.refresh('t');
  state=snapshot(item()); await r.refresh('t'); r.dispose(); await sleep(40); assert.equal(calls,0);
});

test('late status cannot revive a previous thread or disposed reminder', async () => {
  let release; const pending=new Promise(resolve=>release=resolve); let calls=0;
  const r=createReminder({ledger:async t=>t==='old'?pending:{ok:true,items:[],next:[]},notify:()=>calls++,mergeMs:5});
  const old=r.refresh('old'); await r.refresh('new'); release(snapshot(item())); await old; await sleep(30); assert.equal(calls,0); r.dispose();
});


test('real ledger observation is read only and pause prevents a pending reminder', async () => {
  const data=new Map(); let writes=0, calls=0;
  const ledger=createLedger({get:async(k,d)=>structuredClone(data.get(k)??d),set:async(k,v)=>{writes++;data.set(k,structuredClone(v));}});
  const base={project:'p',goal:'g',id:'i',version:'v'};
  const act=(action,extra={})=>ledger('t',{action,...base,...extra});
  assert.equal((await act('add',{role:'developer',stage:'work',next:'verify',authorization:'local'})).ok,true);
  const {attempt}=(await act('claim')).item;
  assert.equal((await act('start',{attempt,instance:'x'})).ok,true);
  assert.equal((await act('observe',{attempt,instance:'x',reason:'succeeded'})).ok,true);
  const r=createReminder({ledger,notify:()=>calls++,mergeMs:25});
  const before=writes; await r.refresh('t'); await sleep(60);
  assert.equal(calls,1); assert.equal(writes,before);
  const second=createReminder({ledger,notify:()=>calls++,mergeMs:25});
  await second.refresh('t');
  assert.equal((await act('pause',{reason:'stop'})).ok,true);
  await r.refresh('t'); await sleep(60); assert.equal(calls,1); r.dispose(); second.dispose();
});