import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {activate,diskStore} from '../main.mjs';

async function setup(t,overrides={}){
  const storagePath=mkdtempSync(join(import.meta.dirname,'.compact-')),hooks={},tools={};
  const register=o=>(k,f)=>{o[k]=f;return {dispose(){}}};
  const plugin=await activate({storagePath,flowProfiles:async()=>[{id:'developer',enabled:true}],events:{on:register(hooks)},commands:{register(){}},tools:{register:register(tools)},...overrides});
  t.after(()=>{plugin.dispose();rmSync(storagePath,{recursive:true,force:true})});
  const call=async(action,extra={})=>{const args=JSON.parse(JSON.stringify({project:'p',goal:'g',version:'v',action,...extra})),out={};await hooks['tool.willExecute']({tool:'plugin--alma-flow--work',args,context:{threadId:'owner'}},out);return tools.work.execute(out.args)};
  return {hooks,call,tools,storagePath};
}

test('notification instructions and subagent prompt stay concise',async t=>{
  const {hooks}=await setup(t),transform=hooks['chat.system.transform'];
  const main={},sub={};
  await transform({threadId:'owner',systemPrompt:'base'},main);
  await transform({threadId:'owner',sessionId:'subagent:one',systemPrompt:'base'},sub);
  console.log('prompt bytes',JSON.stringify({main:Buffer.byteLength(main.systemPrompt),sub:Buffer.byteLength(sub.systemPrompt)}));
  assert.doesNotMatch(main.systemPrompt,/acp_notification|<alma_notification>/);
  assert.match(main.systemPrompt,/通知/);
  assert.match(sub.systemPrompt,/flow-attempt|Alma flow/);
  assert(!sub.systemPrompt.includes('product-manager'));
  assert(Buffer.byteLength(sub.systemPrompt)<Buffer.byteLength(main.systemPrompt)/2);
  const repeated={};await transform({threadId:'owner',sessionId:'subagent:one',systemPrompt:sub.systemPrompt},repeated);
  assert.equal(repeated.systemPrompt,undefined);
});

test('board omits repeated plan ids while full preserves them',async t=>{
  const {call}=await setup(t);
  const ids=Array.from({length:20},(_,i)=>`item-${i}`);
  for(const id of ids) assert((await call('add',{id,role:'developer',stage:'implementation',next:'inspect',authorization:'fixture'})).ok);
  assert((await call('plan',{ids,terminalIds:[ids.at(-1)],authorization:'fixture'})).ok);
  const compact=await call('board'),full=await call('board',{detail:'full'});
  console.log('board bytes',JSON.stringify({compact:Buffer.byteLength(JSON.stringify(compact)),full:Buffer.byteLength(JSON.stringify(full))}));
  assert.deepEqual(compact.ready,full.ready);
  assert.deepEqual(compact.reviewQueue,full.reviewQueue);
  assert.deepEqual(full.plans[0].ids,ids);
  assert.equal(compact.plans[0].ids,undefined);
  assert(Buffer.byteLength(JSON.stringify(compact))<Buffer.byteLength(JSON.stringify(full)));
});

test('stable instructions stay small without losing recovery and acceptance rules', async t=>{
  const {hooks,call,tools}=await setup(t);
  const prompt=async()=>{const out={};await hooks['chat.system.transform']({threadId:'owner',systemPrompt:'base'},out);return out.systemPrompt};
  const before=await prompt();
  assert((await call('add',{id:'demo',role:'developer',stage:'dev',next:'verify',authorization:'fixture'})).ok);
  const active=await prompt();
  console.log('prompt UTF8',Buffer.byteLength(before),Buffer.byteLength(active),Buffer.byteLength(tools.work.description));
  for(const token of ['stopContinuation','flow-attempt=','reviewQueue','relay.waitMs','dispatchIssue','不重放','同轮','自测不能代替验收','不得签收','Context Mode','原件引用'])assert(active.includes(token),token);
  assert.equal(before,active);
  assert(Buffer.byteLength(active)<3500);
  assert(Buffer.byteLength(tools.work.description)<1200);
});

test('compact query retains decision facts and omits redundant placeholders',async t=>{
  const {call}=await setup(t);
  for(const id of ['first','later'])assert((await call('add',{id,role:'developer',stage:'dev',next:'verify',authorization:'fixture',resource:'shared',binding:{root:'D:/fixture'},depends:id==='later'?['first']:[]})).ok);
  const claim=await call('claim',{id:'first'});assert(claim.ok);
  const b=await call('board'),s=await call('status'),full=await call('board',{detail:'full'});
  for(const rows of [b.rows,s.items]){
    const first=rows.find(x=>x.id==='first'),later=rows.find(x=>x.id==='later');
    assert.equal(first.attempt,claim.item.attempt);assert.equal(first.holdsResource,true);assert.equal(first.resource,'shared');
    assert.deepEqual(later.depends,['first']);assert.equal(later.attempt,undefined);
    assert.equal(first.hasBinding,true);assert.equal(first.binding,undefined);
  }
  assert.equal(full.items.find(x=>x.id==='first').binding.root,'D:/fixture');
  assert.deepEqual(b.reviewQueue,full.reviewQueue);
});

test('completed history does not scale the default board with old transitions',async t=>{
  const {call}=await setup(t);
  const ids=Array.from({length:24},(_,i)=>'previous-run-'+i);
  for(const id of ids)assert((await call('add',{id,role:'main',stage:'review',next:'verified',authorization:'fixture'})).ok);
  assert((await call('plan',{ids,terminalIds:ids,authorization:'fixture'})).ok);
  for(const id of ids.slice(0,-1)){
    const c=await call('claim',{id});assert(c.ok);const args={id,attempt:c.item.attempt};
    assert((await call('start',{...args,instance:'owner'})).ok);
    assert((await call('done',{...args,evidence:'verified'})).ok);
  }
  const b=await call('board'),full=await call('board',{detail:'full'});
  console.log('history UTF8',Buffer.byteLength(JSON.stringify(b)),Buffer.byteLength(JSON.stringify(full)));
  assert.equal(full.transitions.length,23);assert.equal(b.transitions.length,0);
  assert.equal(b.omitted.transitions,23);assert.deepEqual(b.ready,full.ready);
  assert.equal(b.plans[0].terminalCount,24);assert.deepEqual(full.plans[0].terminalIds,ids);
  assert(Buffer.byteLength(JSON.stringify(b))<3000);
});


test('unknown source preserves its reason and full evidence without repeating shard IDs',async t=>{
  const ids=Array.from({length:1448},(_,n)=>`private-card-${n}`);
  const snapshot={complete:false,reason:'board_consistency_unknown',source:'test',total:null,ready:[],shards:[{owner:'a',status:'observed',ids},{owner:'b',status:'unknown',reason:'unavailable'}]};
  const {call}=await setup(t,{flowBusinessSnapshot:async()=>snapshot});
  const brief=await call('board'),full=await call('board',{detail:'full'});
  console.log('unknown-source UTF8',Buffer.byteLength(JSON.stringify(brief)),Buffer.byteLength(JSON.stringify(full)));
  assert.equal(brief.dispatchPlan.status,'unknown');
  assert.equal(brief.dispatchPlan.reason,snapshot.reason);
  assert.equal(brief.dispatchPlan.shards[0].idCount,ids.length);
  assert.equal(brief.dispatchPlan.shards[1].reason,'unavailable');
  assert(!JSON.stringify(brief).includes(ids[0]));
  assert.deepEqual(full.dispatchPlan.shards[0].ids,ids);
  assert(Buffer.byteLength(JSON.stringify(brief))<3000);
});

test('route backlog keeps all actionable identities once and scopes write hints',async t=>{
  const {call,storagePath}=await setup(t);
  const store=diskStore(storagePath);
  const items=Array.from({length:129},(_,n)=>({id:`old-${n}`,role:'developer',stage:'implementation',version:'v',status:'DONE',attempt:`receipt-${n}`,attempts:[],depends:[],evidence:'old-result'}));
  const group={project:'other',goal:'history',items,plan:{project:'other',goal:'history',version:'v',closed:false,ids:items.map(x=>x.id),terminalIds:[]}};
  await store.set('alma-flow:owners',{[JSON.stringify(['other','history'])]:'owner'});
  await store.set('alma-flow:thread:owner',{groups:[group]});
  const all={project:undefined,goal:undefined};
  const b=await call('board',all),full=await call('board',{...all,detail:'full'});
  console.log('route backlog UTF8',Buffer.byteLength(JSON.stringify(b)),Buffer.byteLength(JSON.stringify(full)));
  assert.equal(b.reviewQueue.length,129);assert.deepEqual(b.reviewQueue,full.reviewQueue);
  assert.equal(b.transitions.length,0);assert.equal(b.omitted.transitions,129);
  assert.equal(full.transitions.length,129);
  const add=await call('add',{id:'now',role:'main',stage:'verify',next:'test',authorization:'fixture'});assert(add.ok);
  const plan=await call('plan',{ids:['now'],terminalIds:['now'],authorization:'fixture'});assert(plan.ok);
  const {item:{attempt}}=await call('claim',{id:'now'});
  assert((await call('start',{id:'now',attempt,instance:'owner'})).ok);
  const receipt=await call('done',{id:'now',attempt,evidence:'ok'});
  assert.deepEqual(receipt.checkIds,[]);assert.equal(receipt.otherPending.check,129);
  assert.equal((await call('board',all)).reviewQueue.length,129);
});


test('compact plan retains terminal authorization and discloses omitted members',async t=>{
  const {call}=await setup(t);
  assert((await call('add',{id:'one',role:'main',stage:'review',next:'verify',authorization:'fixture'})).ok);
  const authorization='local test only, no release';
  assert((await call('plan',{ids:['one'],terminalIds:['one'],authorization})).ok);
  const {plans:[brief]}=await call('board');
  assert.equal(brief.terminalAuthorization,authorization);
  assert.deepEqual(brief.omitted,{ids:1,terminalIds:1});
});

test('claim and plan keep ready IDs local and signal other goals, including reused IDs',async t=>{
  const {call}=await setup(t);
  const add=extra=>call('add',{id:'same',role:'main',stage:'review',next:'verify',authorization:'fixture',...extra});
  for(const target of [{goal:'elsewhere'},{project:'second'},{},{id:'mine'}])assert((await add(target)).ok);
  const p=await call('plan',{ids:['same','mine'],terminalIds:['mine'],authorization:'fixture'});
  assert.deepEqual(p.readyIds.sort(),['mine','same']);
  assert.equal(p.otherPending.ready,2);
  const claimed=await call('claim',{id:'mine'});
  assert.deepEqual(claimed.readyIds,['same']);
  assert.equal(claimed.otherPending.ready,2);
  assert(!JSON.stringify(claimed).includes('elsewhere'));
});