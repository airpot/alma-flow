import test from 'node:test';
import assert from 'node:assert/strict';
import {readBusinessSnapshot, qualifyBusinessSnapshot} from '../business-tasks.mjs?v=3.5.0';
import {dispatchDeficit} from '../dispatch-deficit.mjs';

const scope={project:'p',goal:'g',version:'v'}, root='/work';
const index=owners=>({schema:'agent-task-board-shards-v1',board_schema:'agent-task-board-v1',meta:{project_name:'p'},shards:owners.map(owner=>({owner,status:'active',path:`.agent/task-board/shards/${owner}.json`}))});
const shard=(owner,items)=>({schema:'agent-task-board-shard-v1',owner,items});
const source=(owners, cards)=>Object.fromEntries([['.agent/task-board/index.json',JSON.stringify(index(owners))],...owners.map(owner=>[`.agent/task-board/shards/${owner}.json`,JSON.stringify(shard(owner,cards[owner]||[]))])]);
const read=files=>async p=>{const value=files[p.slice(root.length+1)];if(value===undefined)throw Error('missing');return value;};

test('six unverified shards remain unknown while retaining per-shard evidence',async()=>{
 const owners=['a','b','c','d','e','f'], files=source(owners,Object.fromEntries(owners.map(id=>[id,[{id,state:'active'}]])));
 const result=await readBusinessSnapshot({scope,root,readFile:read(files)});
 assert.equal(result.complete,false);
 assert.deepEqual(result.shards.map(s=>s.owner),owners);
 assert.deepEqual(result.shards.map(s=>s.ids[0]),owners);
 assert.equal(dispatchDeficit(result,[],scope).status,'unknown');
 assert.deepEqual(dispatchDeficit(result,[],scope).ready,[]);
});

test('qualification retains reasons for paused, dependent and resource held work',async()=>{
 const cards=['pause','dep','resource'].map(id=>({id,state:'active'}));
 const snap=await readBusinessSnapshot({scope,root,readFile:read(source(['a'],{a:cards}))});
 const base=id=>({...scope,id,origin:'formal',status:'READY',authorization:'yes',writeScope:id,depends:[]});
 const items=[base('pause'),{...base('dep'),depends:['missing']},{...base('resource'),holdsResource:true}];
 const state={ok:true,plans:[{...scope,closed:false,ids:items.map(i=>i.id)}],items,next:items.map(i=>({...scope,id:i.id,kind:i.id==='pause'?'paused':'ready'})),jobs:[]};
 const result=qualifyBusinessSnapshot(snap,state);
 assert.deepEqual(result.ready,[]);
 assert.deepEqual(result.blocked.map(x=>x.id).sort(),['dep','pause','resource']);
 assert.ok(result.blocked.every(x=>x.reason&&x.recheck));
});


test('a trusted atomic batch can prove a six-shard board',async()=>{
 const owners=['a','b','c','d','e','f'], files=source(owners,Object.fromEntries(owners.map(id=>[id,[{id,state:'active'}]])));
 const result=await readBusinessSnapshot({scope,root,readFile:read(files),readConsistentBatch:async()=>files});
 assert.equal(result.complete,true);
 assert.deepEqual(result.tasks.map(x=>x.id),owners);
});

test('a mutable migration cannot be certified by repeated reads',async()=>{
 const owners=['a','b'], files=source(owners,{a:[],b:[]});
 const result=await readBusinessSnapshot({scope,root,readFile:read(files)});
 assert.equal(result.complete,false);
 assert.equal(dispatchDeficit(result,[],scope).status,'unknown');
});

test('unknown reads retain only a verified last trusted reference',async()=>{
 const good=await readBusinessSnapshot({scope,root,readFile:read(source(['a'],{a:[{id:'x',state:'active',private:'secret'}]}))});
 const bad=await readBusinessSnapshot({scope,root,readFile:read(source(['a','b'],{})),lastTrustedSnapshot:good});
 assert.equal(bad.complete,false);
 assert.equal(bad.lastTrusted.snapshotId,good.snapshotId);
 assert.equal(JSON.stringify(bad).includes('secret'),false);
 const gap=dispatchDeficit(bad,[],scope);
 assert.equal(gap.status,'unknown');
 assert.equal(gap.lastTrusted.snapshotId,good.snapshotId);
 assert.equal(gap.shards.length,2);
});

test('an unreadable shard does not erase other shard evidence',async()=>{
 const files=source(['a','b'],{a:[{id:'one',state:'active'}]});
 delete files['.agent/task-board/shards/b.json'];
 const result=await readBusinessSnapshot({scope,root,readFile:read(files)});
 assert.equal(result.complete,false);
 assert.deepEqual(result.shards.map(x=>x.status),['observed','unknown']);
 assert.deepEqual(result.shards[0].ids,['one']);
});

test('a malformed shard does not erase other shard evidence',async()=>{
 const files=source(['a','b'],{a:[{id:'one',state:'active'}]});
 files['.agent/task-board/shards/b.json']='{';
 const result=await readBusinessSnapshot({scope,root,readFile:read(files)});
 assert.equal(result.complete,false);
 assert.deepEqual(result.shards.map(x=>x.status),['observed','unknown']);
 assert.deepEqual(result.shards[0].ids,['one']);
});