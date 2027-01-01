import test from 'node:test';
import assert from 'node:assert/strict';
import {createJobs} from '../jobs.mjs';
import {schedule} from '../schedule.mjs';
import {readBusinessSnapshot,qualifyBusinessSnapshot} from '../business-tasks.mjs';
const scope={project:'p',goal:'g',version:'v'};
const card=(id,extra={})=>({...scope,id,...extra});
const plan={...scope,ids:['a','b','c','d'],terminalIds:[],closed:false};
const ready=id=>card(id,{status:'READY',origin:'formal',role:'developer',depends:[],binding:{root:'/work/'+id},authorization:'approved'});
const snap=async()=>readBusinessSnapshot({scope,root:'/work',readFile:async path=>JSON.stringify(path.endsWith('index.json')?{schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',status:'active',path:'.agent/task-board/shards/o.json'}]}:{schema:'agent-task-board-shard-v1',owner:'o',items:plan.ids.map(id=>({id,state:'active'}))})});
const running=id=>card(id,{origin:'formal',role:'developer',status:'RUNNING',attempt:id,instance:'task-'+id,attempts:[{attempt:id,instance:'task-'+id,version:'v',trustedBinding:true,startedAt:'2026-12-31T00:00:00Z'}]});

test('same resource or nested write roots are not offered twice and a release exposes independent work',async()=>{
 const s=await snap();const items=plan.ids.map(ready);
 items[0].resource=items[1].resource='resource-push';items[3].binding.root='/work/c/nested';
 const state={ok:true,items,plans:[plan],next:items.map(i=>({...i,kind:'ready'})),jobs:[]};
 const run=()=>schedule({...state,businessSnapshot:qualifyBusinessSnapshot(s,state)});
 assert.deepEqual(run().dispatchPlan.deficitIds,['a','c']);
 assert.deepEqual(run().ready.map(x=>x.id),['a','c']);
 items[0].status='DONE';items[2].status='DONE';state.next=state.next.filter(x=>['b','d'].includes(x.id));
 assert.deepEqual(run().dispatchPlan.deficitIds,['b','d']);
});
test('a bound running child is not an orphan, unrelated execution activity cannot resend the same work',()=>{
 const s={ok:true,items:[running('a')],next:[],jobs:[],plans:[plan],businessSnapshot:{...scope,source:'fixture',complete:true,revision:'v',digest:'d',readAt:new Date().toISOString(),total:3,ready:['a','b','c'].map(id=>card(id))}};
 const first=schedule(s);assert.deepEqual(first.reviewQueue,[]);assert.deepEqual(first.dispatchPlan.deficitIds,['b','c']);
 s.items.push({...running('irrelevant'),origin:'auto'});assert.equal(schedule(s).progress,first.progress);
 s.items.push(running('b'));assert.deepEqual(schedule(s).dispatchPlan.deficitIds,['c']);assert.notEqual(schedule(s).progress,first.progress);
});
test('one owner with multiple goals only recovers the scoped SSH original and never replays it',async()=>{
 const row=card('q',{attempt:'one',bashId:'shell',status:'running',startedAt:new Date(1000).toISOString(),updatedAt:new Date(1000).toISOString()});
 const db=new Map([['jobs:owner',{pending:[row,{...row,goal:'other',attempt:'two',bashId:'other'}],acknowledged:[]}]]);
 const store={get:async(k,d)=>structuredClone(db.get(k)??d),set:async(k,v)=>db.set(k,structuredClone(v)),exclusive:f=>f()};
 const items=db.get('jobs:owner').pending.map(x=>({...x,role:'main',instance:'owner',status:'RUNNING',attempts:[{...x,trustedBinding:true,instance:'owner'}]}));
 const jobs=createJobs(store,async()=>({ok:true,items}));let reads=0;
 const probeShell=async x=>{reads++;return {status:'terminal',owner:'owner',bashId:x.bashId,attempt:x.attempt,at:2000,exitCode:1}};
 for(let k=0;k<2;k++)await jobs.watchdog('owner',{scope,probeShell,now:3000});
 assert.equal(reads,1);assert.deepEqual((await jobs.list('owner')).map(j=>j.status),['failed','running']);
});
