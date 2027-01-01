import test from 'node:test';
import assert from 'node:assert/strict';
import * as board from '../business-tasks.mjs';
import { schedule } from '../schedule.mjs';

const scope = { project: 'p', goal: 'g', version: 'v' };

test('unverified snapshots cannot become dispatchable or a known empty board', () => {
  assert.equal(typeof board.normalizeBusinessSnapshot, 'function');
  const result = board.normalizeBusinessSnapshot({ complete: true, tasks: [], source: 'claimed' }, { scope, now: '2027-01-01T00:00:00Z' });
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'source_unavailable');
  assert.deepEqual(result.ready, []);
});

test('reader uses the provided absolute index path and rejects unverified schema', async () => {
  assert.equal(typeof board.readBusinessSnapshot, 'function');
  const paths = [];
  const result = await board.readBusinessSnapshot({ scope, root: 'D:/fixture', readFile: async path => { paths.push(path); return '{invalid json'; }, now: '2027-01-01T00:00:00Z' });
  assert.match(paths[0].replaceAll('\\', '/'), /\/fixture\/\.agent\/task-board\/index\.json$/);
  assert.equal(result.complete, false);
  assert.ok(result.reason);
  assert.deepEqual(result.ready, []);
});

test('reads active shards as unverified index entries and preserves review work', async () => {
  const index = { schema:'agent-task-board-shards-v1', board_schema:'agent-task-board-v1', meta:{project_name:'p'}, shards:[{owner:'main-session',path:'.agent/task-board/shards/main-session.json',status:'active'}, {owner:'old',path:'ignored',status:'retired'}] };
  const shard = { schema:'agent-task-board-shard-v1', owner:'main-session', items:[{id:'a',state:'active',owner:'main-session'}, {id:'b',state:'review',owner:'main-session'}, {id:'c',state:'done',owner:'main-session'}] };
  const paths = [];
  const result = await board.readBusinessSnapshot({scope, root:'D:/fixture', host:'host', now:'2027-01-01T00:00:00Z', readFile: async p => { paths.push(p); return JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json') ? index : shard); }});
  assert.equal(result.complete, true);
  assert.deepEqual(result.ready, []);
  assert.deepEqual(result.unknownIds, ['a','b']);
  assert.deepEqual(result.reviewIds, ['a','b']);
  assert.ok(paths.every(p => !p.includes('ignored')));
  assert.equal(result.total, 0);
});

test('rejects traversal, identity mismatch, missing shard and index drift', async () => {
  const index = {schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
  for (const mode of ['traversal','identity','missing','drift']) {
    let indexReads=0; const seen=[];
    const result = await board.readBusinessSnapshot({scope,root:'D:/fixture',now:'2027-01-01T00:00:00Z',readFile:async p=>{
      seen.push(p);
      if (p.replaceAll('\\','/').endsWith('/index.json')) { indexReads++; return JSON.stringify(mode==='traversal' ? {...index,shards:[{...index.shards[0],path:'../../outside'}]} : mode==='drift' && indexReads>1 ? {...index,meta:{project_name:'other'}} : index); }
      if (mode==='missing') throw Error('missing');
      return JSON.stringify({schema:'agent-task-board-shard-v1',owner:mode==='identity'?'wrong':'o',items:[]});
    }});
    assert.equal(result.complete,false,mode);
    assert.deepEqual(result.ready,[],mode);
    assert.ok(seen.every(p=>!p.includes('outside')),mode);
  }
});

test('uses trusted workspace name and projects only safe fields', async () => {
  const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'learnscope'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
  const shard={schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'x',state:'active',review_gate:{passed:true},secret:'private'}, {id:'y',state:'blocked'}]};
  const readFile=async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard);
  const result=await board.readBusinessSnapshot({scope,projectName:'learnscope',root:'D:/fixture',readFile});
  assert.equal(result.complete,true);
  assert.deepEqual(result.reviewIds,['x']);
  assert.equal(result.tasks[0].secret,undefined);
  assert.deepEqual(result.ready,[]);
  const invalid=structuredClone(shard); invalid.items[0].id='x\nforged';
  assert.equal((await board.readBusinessSnapshot({scope,projectName:'learnscope',root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:invalid)})).complete,false);
});


async function fixtureSnapshot() {
  const index = {schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',path:'.agent/task-board/shards/o.json',status:'active'}]};
  const shard = {schema:'agent-task-board-shard-v1',owner:'o',items:[{id:'a',state:'active',body:'PRIVATE BOARD'}, {id:'b',state:'done'}]};
  return board.readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
}

function fixtureState() {
  return {ok:true,plans:[{...scope,closed:false,ids:['a','dep']}],items:[
    {...scope,id:'a',origin:'formal',authorization:'approved',binding:{root:'D:/work'},status:'READY',depends:['dep'],resource:'r',body:'PRIVATE LEDGER'},
    {...scope,id:'dep',origin:'formal',status:'DONE',depends:[]}
  ],next:[{project:'p',goal:'g',id:'a',kind:'ready'}],jobs:[]};
}

test('qualifies only formal authorized same-version ledger items and projects no private text', async () => {
  const snapshot=await fixtureSnapshot(); const state=fixtureState();
  assert.equal(typeof board.qualifyBusinessSnapshot,'function');
  const result=board.qualifyBusinessSnapshot(snapshot,state);
  assert.deepEqual(result.ready.map(x=>x.id),['a']);
  assert.equal(result.total,1);
  assert.deepEqual(result.reviewIds,[]); // terminal cards never request another review
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  assert.deepEqual(board.qualifyBusinessSnapshot({...snapshot,complete:false},state).ready,[]);
});

test('fails closed on ambiguous plans, authorization, status, dependencies and live work; recomputes after release', async () => {
  const snapshot=await fixtureSnapshot();
  const mutations=[
    s=>s.plans.push({...s.plans[0]}), s=>s.items[0].origin='auto', s=>s.items[0].authorization='',
    s=>s.items[0].binding=null, s=>s.items[0].version='other', s=>s.items[0].status='RUNNING',
    s=>s.next[0].kind='waiting', s=>s.items[1].status='READY', s=>s.items[1].version='other',
    s=>s.items[1].depends=['a'], s=>s.items[0].needsCheck=true,
    s=>s.jobs.push({project:'p',goal:'g',id:'a',status:'running'}),
    s=>s.items.push({...s.items[0],id:'other',status:'RUNNING',holdsResource:true})
  ];
  for (const mutate of mutations) { const state=fixtureState(); mutate(state); assert.deepEqual(board.qualifyBusinessSnapshot(snapshot,state).ready,[]); }
  const state=fixtureState(); state.next[0].kind='waiting'; assert.equal(board.qualifyBusinessSnapshot(snapshot,state).total,0);
  state.next[0].kind='ready'; assert.equal(board.qualifyBusinessSnapshot(snapshot,state).total,1);
});

test('rejects fabricated snapshots and ambiguous task identities', async () => {
  const snapshot=await fixtureSnapshot();
  const fake={...snapshot,tasks:[]};
  assert.equal(board.qualifyBusinessSnapshot(fake,fixtureState()).complete,false);
  const state=fixtureState(); state.items.push({...state.items[0],version:'other'});
  assert.deepEqual(board.qualifyBusinessSnapshot(snapshot,state).ready,[]);
});

test('unknown shard statuses do not establish an empty board', async () => {
  for (const shards of [[{owner:'o',status:'mystery'}], [{owner:'o'}]]) {
    const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards};
    const result=await board.readBusinessSnapshot({scope,root:'D:/fixture',readFile:async()=>JSON.stringify(index)});
    assert.equal(result.complete,false);
  }
});

test('contract permits no shards or one empty active shard', async () => {
  for (const shards of [[], [{owner:'o',status:'active',path:'.agent/task-board/shards/o.json'}]]) {
    const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards};
    const result=await board.readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:{schema:'agent-task-board-shard-v1',owner:'o',items:[]})});
    assert.equal(result.complete,true);
    assert.equal(result.tasks.length,0);
  }
});

test('interleaved shard migration cannot establish an empty board', async () => {
  const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:['L','R'].map(owner=>({owner,status:'active',path:`.agent/task-board/shards/${owner}.json`}))};
  let reads=0;
  const result=await board.readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>{
    if (p.replaceAll('\\','/').endsWith('/index.json')) return JSON.stringify(index);
    const owner=p.replaceAll('\\','/').endsWith('/L.json')?'L':'R';
    const location=reads++%2===0?'R':'L';
    return JSON.stringify({schema:'agent-task-board-shard-v1',owner,items:owner===location?[{id:'a',state:'active'}]:[]});
  }});
  assert.equal(result.complete,false);
});

test('same-weight resource selection is stable across all card permutations', async () => {
  const permutations = [['a','b','c'],['a','c','b'],['b','a','c'],['b','c','a'],['c','a','b'],['c','b','a']];
  for (const [paths,expected] of [[['src/a','src/b','src/c'],['a','b','c']], [['src','src','src'],['a']], [['src','src/b','src/c'],['b','c']]]) {
    for (const order of permutations) {
      const index={schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:[{owner:'o',status:'active',path:'.agent/task-board/shards/o.json'}]};
      const shard={schema:'agent-task-board-shard-v1',owner:'o',items:order.map(id=>({id,state:'active'}))};
      const snapshot=await board.readBusinessSnapshot({scope,root:'D:/fixture',readFile:async p=>JSON.stringify(p.replaceAll('\\','/').endsWith('/index.json')?index:shard)});
      const state={ok:true,plans:[{...scope,closed:false,ids:['a','b','c']}],items:['a','b','c'].map((id,i)=>({...scope,id,origin:'formal',authorization:'approved',writeScope:paths[i],status:'READY',depends:[]})),next:['a','b','c'].map(id=>({...scope,id,kind:'ready'})),jobs:[]};
      const result=board.qualifyBusinessSnapshot(snapshot,state);
      assert.deepEqual(result.ready.map(x=>x.id).sort(),expected);
      const gap=schedule({...state,businessSnapshot:result}).dispatchGap;
      assert.equal(gap.status,'known');
      assert.deepEqual(gap.deficitIds.slice().sort(),expected);
      for (const id of ['a','b','c'].filter(id=>!expected.includes(id))) assert.ok(gap.blocked.some(x=>x.id===id && x.conflicts?.length && x.recheck));
      for (const id of ['a','b','c'].filter(id=>!expected.includes(id))) assert.ok(result.blocked.some(x=>x.id===id && x.conflicts?.length && x.recheck));
    }
  }
});