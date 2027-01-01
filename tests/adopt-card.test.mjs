import test from 'node:test';
import assert from 'node:assert/strict';
import {readBusinessSnapshot, qualifyBusinessSnapshot} from '../business-tasks.mjs?v=3.5.0';
import {planTriage} from '../triage.mjs?v=3.5.0';

const scope = {project:'p', goal:'g', version:'v'};
async function snapshot(items) {
  const index = {schema:'agent-task-board-shards-v1', board_schema:'agent-task-board-v1', meta:{project_name:'p'}, shards:[{owner:'o', path:'.agent/task-board/shards/o.json', status:'active'}]};
  const shard = {schema:'agent-task-board-shard-v1', owner:'o', items};
  return readBusinessSnapshot({scope, root:'D:/fixture', readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json') ? index : shard)});
}
function state(item, automatic = true) {
  return {ok:true, plans:[{...scope, closed:false, automatic, ids:[item.id]}], items:[item], next:[{...scope, id:item.id, kind:'ready'}], jobs:[]};
}
const work = (id, extra = {}) => ({...scope, id, origin:'formal', status:'READY', role:'researcher', step:'triage', authorization:'ok', depends:[], ...extra});

test('automatic plans triage legacy same-id items while manual plans keep compatibility', async () => {
  const snap = await snapshot([{id:'b', state:'active'}]);
  const item = work('b');
  const auto = state(item);
  const q = qualifyBusinessSnapshot(snap, auto);
  assert.deepEqual(q.ready, []);
  assert.deepEqual(q.reviewIds, ['b']);
  assert.deepEqual(planTriage(q, auto).map(x=>x.businessId), ['b']);
  assert.deepEqual(qualifyBusinessSnapshot(snap, state(item, false)).ready.map(x=>x.id), ['b']);
});

test('card revision isolates unrelated changes and retains original board revision', async () => {
  const b = {id:'b', state:'active', title:'original'};
  const first = await snapshot([b]);
  const cardRevision = first.tasks[0].cardRevision;
  assert.equal(typeof cardRevision, 'string');
  const item = work('work-b', {businessId:'b', revision:first.revision, cardRevision});
  const s = state(item);
  for (const items of [[b, {id:'c', state:'active'}], [b, {id:'c', state:'blocked', title:'changed'}], [b]]) {
    const current = await snapshot(items);
    const ready = qualifyBusinessSnapshot(current, s).ready;
    assert.deepEqual(ready.map(x=>x.id), ['work-b']);
    assert.equal(ready[0].revision, first.revision);
  }
  const changed = qualifyBusinessSnapshot(await snapshot([{...b, title:'changed'}]), s);
  assert.deepEqual(changed.ready, []);
  assert.deepEqual(changed.reviewIds, ['b']);
  assert.deepEqual(planTriage(changed, s), []);
  const blocked = qualifyBusinessSnapshot(await snapshot([{...b, state:'blocked'}]), s);
  assert.deepEqual(blocked.ready, []);
  assert.deepEqual(blocked.reviewIds, ['b']);
  assert.deepEqual(planTriage(blocked, s), []);
  const ended = qualifyBusinessSnapshot(await snapshot([{...b, state:'done'}]), s);
  assert.deepEqual(ended.ready, []);
  assert.deepEqual(ended.reviewIds, ['b']);
  assert.deepEqual(planTriage(ended, s), []);
  item.status = 'DONE';
  item.evidence = 'completed';
  assert.deepEqual(qualifyBusinessSnapshot(await snapshot([{...b, state:'done'}]), s).reviewIds, ['b']);
});

test('legacy mapped items still compare board revision and blocked cards are not triaged', async () => {
  const first = await snapshot([{id:'b', state:'active'}]);
  const item = work('work-b', {businessId:'b', revision:first.revision});
  const s = state(item);
  assert.deepEqual(qualifyBusinessSnapshot(first, s).ready.map(x=>x.id), ['work-b']);
  const changed = await snapshot([{id:'b', state:'active'}, {id:'c', state:'blocked'}]);
  const q = qualifyBusinessSnapshot(changed, s);
  assert.deepEqual(q.ready, []);
  assert.deepEqual(q.reviewIds, ['b']);
  assert.deepEqual(planTriage(q, s), []);
});
