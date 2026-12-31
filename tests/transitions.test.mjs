import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {schedule} from '../schedule.mjs';
const base={project:'p',goal:'dispatch',version:'v1'};
function setup(){
 const map=new Map();const db=createLedger({get:async(k,v)=>structuredClone(map.get(k)??v),set:async(k,v)=>map.set(k,structuredClone(v))},{strict:true});
 const call=(action,id,more={})=>db('owner',{...base,action,id,...more});
 const ok=async(...args)=>{const r=await call(...args);assert(r.ok,r.error);return r};
 const add=(id,role,depends=[])=>ok('add',id,{role,stage:'work',authorization:'local',next:'继续',depends});
 const plan=(ids,terminalIds=[])=>ok('plan',undefined,{ids,terminalIds,authorization:'local'});
 async function start(id,role){const attempt=(await ok('claim',id)).item.attempt;const instance=role==='main'?'owner':'job-'+id;
 if(role!=='main')await ok('dispatch',id,{attempt,role});await ok('start',id,{attempt,instance,trustedTask:true});
 if(role!=='main')await ok('observe',id,{attempt,instance,reason:'succeeded'});return {attempt,evidence:'checked'};}
 return {call,ok,add,plan,start};
}
for(const role of ['main','project-manager','product-manager','product-leader','product-designer','designer','researcher','developer','operator','qa-delivery','planner','evaluator'])test(`no silent completion: ${role}`,async()=>{
 const {call,ok,add,plan,start}=setup();await add('source',role);await plan(['source']);const k=await start('source',role);
 const result=await call('done','source',{...k,next:'稍后我会处理'});assert.equal(result.ok,false);assert.equal(result.code,'route_required');
 const s=await ok('status');assert.notEqual(s.items[0].status,'DONE');assert(s.transitions.some(x=>x.id==='source'&&x.kind==='required'));
 await plan(['source'],['source']);if(['designer','product-designer'].includes(role))await ok('route','source',{...k,decision:'terminal',authorization:'document only',scope:'design-only'});await ok('done','source',k);await ok('close',undefined,{evidence:'check'});
});
test('reconcile cannot skip routing; cancelled successor returns the source to review',async()=>{
 const {call,ok,add,plan,start}=setup();await add('a','developer');await plan(['a']);const k=await start('a','developer');await ok('unknown','a',{...k,reason:'lost',next:'review'});
 assert.equal((await call('reconcile','a',{...k,reason:'done',next:'qa'})).ok,false);await add('b','qa-delivery',['a']);await plan(['a','b'],['b']);await ok('reconcile','a',{...k,reason:'done',next:'qa'});
 assert((await ok('status')).next.some(n=>n.id==='b'&&n.kind==='ready'));await ok('cancel','b',{reason:'withdrawn'});
 const s=await ok('status');assert(s.transitions.some(n=>n.id==='a'&&n.kind==='required'));assert(schedule(s).reviewQueue.some(n=>n.id==='a'));assert(!(await call('close',undefined,{evidence:'none'})).ok);
});
test('blocked requires owner, time, reason and action; must be resolved before close',async()=>{
 const {call,ok,add,plan,start}=setup();await add('a','operator');await plan(['a']);const k=await start('a','operator');
 const route={...k,authorization:'local',decision:'blocked',role:'main',next:'核对回函',reason:'外部回函',checkAt:new Date(Date.now()+3600000).toISOString()};
 for(const f of ['authorization','evidence','role','reason','next','checkAt'])assert(!(await call('route','a',{...route,[f]:''})).ok);
 await ok('route','a',route);await ok('done','a',k);assert(!(await call('close',undefined,{evidence:'none'})).ok);
 const s=await ok('status');assert.equal(s.transitions[0].kind,'blocked');assert.equal(schedule(s).action,'wait');assert(schedule(s,{now:Date.now()+4000000}).reviewQueue.some(x=>x.id==='a'));
 await ok('route','a',{...k,authorization:'approved',decision:'terminal',reason:'仅本次部署记录'});await ok('close',undefined,{evidence:'reviewed'});
});
test('dependent step cannot be impersonated by an unrelated, earlier or cyclic task',async()=>{
 const {call,ok,add,plan,start}=setup();await add('a','main');await add('b','researcher',['a']);await plan(['a','b']);const a=await start('a','main');await ok('done','a',a);const b=await start('b','researcher');
 assert(!(await call('route','b',{...b,decision:'link',sourceId:'a',authorization:'local'})).ok);
 assert(!(await call('route','b',{...b,decision:'link',sourceId:'b',authorization:'local'})).ok);
 assert(!(await call('route','b',{...b,decision:'terminal',authorization:'local',reason:'approved',attempt:'stale'})).ok);
});

test('a recorded blocker must prevent a dependent dispatch without stopping unrelated work',async()=>{
 const {call,ok,add,plan,start}=setup();await add('design','product-designer');await add('dev','developer',['design']);await add('other','researcher');await plan(['design','dev','other'],['dev','other']);
 const k=await start('design','product-designer');await ok('route','design',{...k,authorization:'test',decision:'blocked',role:'main',reason:'waiting',next:'review',checkAt:new Date(Date.now()+3600000).toISOString()});
 await ok('done','design',k);assert(!(await call('claim','dev')).ok);assert((await call('claim','other')).ok);
 await ok('route','design',{...k,authorization:'approved',decision:'link',sourceId:'dev'});assert((await call('claim','dev')).ok);
});
test('an explicit link cannot form a loop via declared dependencies',async()=>{
 const {call,ok,add,plan,start}=setup();await add('a','main');await add('b','developer',['a']);await plan(['a','b']);
 const a=await start('a','main');await ok('done','a',a);const b=await start('b','developer');
 assert(!(await call('route','b',{...b,sourceId:'a',authorization:'local',decision:'link'})).ok);
});
test('design-only evidence required even if a design is listed as a terminal',async()=>{
 const {call,ok,add,plan,start}=setup();await add('d','designer');await plan(['d'],['d']);const k=await start('d','designer');
 assert.equal((await call('done','d',k)).code,'route_required');
 await ok('route','d',{...k,authorization:'document only',scope:'design-only',decision:'terminal'});await ok('done','d',k);await ok('close',undefined,{evidence:'document delivered'});
});
test('expired blocker is explicitly due, cannot disappear from review or allow close',async()=>{
 const {transitions}=await import('../transitions.mjs');const i={...base,id:'step',role:'operator',status:'DONE',attempt:'t',route:{decision:'blocked',role:'main',version:base.version,attempt:'t',reason:'review',next:'call',checkAt:'2001-01-01T00:00:00Z'}};
 const s={ok:true,items:[i],plans:[{...base,ids:['step'],closed:false}],next:[]};s.transitions=transitions(s);assert.equal(s.transitions[0].kind,'due');assert(schedule(s).reviewQueue.some(n=>n.id==='step'));
});
test('到期未复核时真实关闭事务仍拒绝，不能用终点清单覆盖',async t=>{
 const {ok,call,add,plan,start}=setup();await add('a','operator');await plan(['a'],['a']);const k=await start('a','operator'),now=Date.now();
 await ok('route','a',{...k,decision:'blocked',role:'main',reason:'等待核实',next:'复查',checkAt:new Date(now+60000).toISOString(),authorization:'local'});await ok('done','a',k);
 t.mock.method(Date,'now',()=>now+120000);const result=await call('close',undefined,{evidence:'delivered'});assert.equal(result.ok,false);assert(result.continuity.missing.some(x=>x.reason==='route_due'));
});