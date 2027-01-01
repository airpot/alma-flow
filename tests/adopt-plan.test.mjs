import test from 'node:test';
import assert from 'node:assert/strict';
import {readBusinessSnapshot, qualifyBusinessSnapshot} from '../business-tasks.mjs?v=3.4.0';

const scope = {project:'p', goal:'g', version:'v'};
const state = () => ({ok:true, plans:[{...scope, closed:false, automatic:true, ids:[]}], items:[], next:[], jobs:[]});

async function qualified() {
  const index = {schema:'agent-task-board-shards-v1', board_schema:'agent-task-board-v1', meta:{project_name:'p'}, shards:[{owner:'o', path:'.agent/task-board/shards/o.json', status:'active'}]};
  const shard = {schema:'agent-task-board-shard-v1', owner:'o', items:[{id:'a', state:'active'}, {id:'blocked', state:'blocked'}, {id:'done', state:'done'}]};
  const snapshot = await readBusinessSnapshot({scope, root:'D:/fixture', readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json') ? index : shard)});
  return qualifyBusinessSnapshot(snapshot, state());
}

async function planner() {
  let module;
  try { module = await import('../triage.mjs?v=3.4.0'); } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  assert.equal(typeof module?.planTriage, 'function', 'planTriage must be exported');
  return module.planTriage;
}

test('only a genuine qualified snapshot produces stable unmapped triage steps', async () => {
  const planTriage = await planner();
  const snapshot = await qualified();
  assert.equal(snapshot.qualified, true);
  const steps = planTriage(snapshot, state());
  assert.equal(steps.length, 1);
  assert.equal(steps[0].businessId, 'a');
  assert.equal(steps[0].step, 'triage');
  assert.equal(steps[0].role, 'researcher');
  assert.deepEqual(steps[0].depends, []);
  assert.ok(Object.hasOwn(steps[0], 'next'));
  assert.match(steps[0].id, /^triage-[a-f0-9]+$/);
  assert.deepEqual(planTriage(snapshot, state()), steps);
  assert.deepEqual(planTriage(structuredClone(snapshot), state()), []);
});


test('unavailable business snapshot never schedules a mapped step', async () => {
  const {schedule} = await import('../schedule.mjs');
  const item = {...scope, id:'work-1', businessId:'a', step:'build', revision:'r', status:'READY'};
  const result = schedule({...state(), items:[item], next:[{...item, kind:'ready'}]});
  assert.deepEqual(result.ready, []);
});

test('a mapped DONE without completion evidence is sent for verification', async () => {
  const {schedule} = await import('../schedule.mjs');
  const item = {...scope, id:'work-1', businessId:'a', step:'build', revision:'r', status:'DONE'};
  const result = schedule({...state(), items:[item]});
  assert.ok(result.reviewQueue.some(row => row.id === item.id));
});

test('step deficits distinguish two steps and reject duplicate mappings', async () => {
  const {calculateDispatchDeficit} = await import('../dispatch-deficit.mjs');
  const one = {...scope, id:'w1', businessId:'a', step:'build', revision:'r'};
  const two = {...scope, id:'w2', businessId:'a', step:'review', revision:'r'};
  const snapshot = {...scope, source:'test', revision:'r', digest:'d', readAt:'2026-01-01T00:00:00Z', complete:true, total:2, ready:[one,two]};
  const binding = {...one, taskId:'task', attempt:'1', flowAttempt:'1'};
  assert.deepEqual(calculateDispatchDeficit(snapshot,[binding],scope).deficitIds,['w2']);
  assert.equal(calculateDispatchDeficit({...snapshot,ready:[one,{...one,id:'w3'}]},[],scope).status,'unknown');
});

test('qualified mapped steps retain only the unfulfilled work item', async () => {
  const {schedule} = await import('../schedule.mjs');
  const index = {schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
  const shard = {schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'a',state:'active'}]};
  const snapshot = await readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
  const step = (id,step) => ({...scope,id,businessId:'a',step,revision:snapshot.revision,origin:'formal',status:'READY',role:'developer',authorization:'ok',depends:[],writeScope:'/work/'+id});
  const one=step('w1','build'), two=step('w2','review');
  const s={ok:true,plans:[{...scope,closed:false,automatic:true,ids:['w1','w2']}],items:[one,two],next:[{...one,kind:'ready'},{...two,kind:'ready'}],jobs:[]};
  s.businessSnapshot=qualifyBusinessSnapshot(snapshot,s);
  assert.deepEqual(schedule(s).dispatchPlan.deficitIds,['w1','w2']);
  one.status='RUNNING';
  assert.equal(schedule(s).dispatchPlan.status,'unknown');
});