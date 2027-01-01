import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAutonomy} from '../autonomy.mjs';

function fixture() {
  let data, chain = Promise.resolve(), time = 1000, snapshot = {action:'send', turn:'t1', progress:'p1'};
  const calls = [];
  const store = {
    exclusive(fn) { const p = chain.then(fn); chain = p.catch(()=>{}); return p; },
    async get(key, fallback) { return data === undefined ? fallback : structuredClone(data); },
    async set(key, value) { data = structuredClone(value); }
  };
  const options = {store, now:()=>time, inspect:async()=>({...snapshot}), send:async (...args)=>{calls.push(args); return true;}};
  const input = {project:'p', goal:'g', version:'v', workspace:'w', model:'m', origin:'origin', trial:true};
  return {store, options, input, calls, change:s=>{snapshot=s;}, advance:n=>{time+=n;}, data:()=>data};
}

test('idempotent grant records usage without caps; duplicate turn does not stop', async()=>{
  const f=fixture(), a=createAutonomy(f.options);
  assert.equal((await a.grant('owner',f.input)).ok,true);
  await a.tick('owner');
  const first=await a.status('owner');
  assert.equal(first.used,1); assert.equal(first.limit,undefined); assert.equal(first.expiresAt,undefined);
  await a.tick('owner');
  assert.equal((await a.status('owner')).reason,null);
  assert.equal((await a.grant('owner',f.input)).ok,true);
  assert.equal((await a.status('owner')).limit,undefined);
  assert.equal(f.calls.length,1);
  f.change({action:'send',turn:'t1',progress:'p1'});
  await a.tick('owner');
  assert.equal(f.calls.length,1); assert.equal((await a.status('owner')).reason,null);
});

test('instances and restart cannot send the same turn twice', async()=>{
  const f=fixture(), a=createAutonomy(f.options), b=createAutonomy(f.options);
  await a.grant('owner',f.input);
  await Promise.all([a.tick('owner'),b.tick('owner')]);
  await createAutonomy(f.options).tick();
  assert.equal(f.calls.length,1);
  assert.equal((await b.status('owner')).used,1);
});

test('revoke and expiry cannot reset permanent turn deduplication', async()=>{
  const f=fixture(), a=createAutonomy(f.options);
  await a.grant('owner',f.input); await a.tick('owner'); await a.revoke('owner');
  assert.equal((await a.grant('owner',f.input)).ok,false);
  await a.grant('owner',{...f.input,goal:'other'}); await a.tick('owner');
  assert.equal(f.calls.length,1);
  f.advance(1800001); await a.status('owner');
  await a.grant('owner',{...f.input,goal:'third'}); await a.tick('owner');
  assert.equal(f.calls.length,1);
});

test('wait, stop, and uncertain send fail closed; time alone never expires', async()=>{
  const f=fixture(), a=createAutonomy({...f.options,send:async()=>undefined});
  await a.grant('owner',f.input); f.change({action:'wait'}); await a.tick('owner');
  assert.equal((await a.status('owner')).used,0);
  f.change({action:'send',turn:'t1',progress:'p1'}); await a.tick('owner');
  assert.equal((await a.status('owner')).reason,null); assert.equal((await a.status('owner')).pendingPhase,'unknown');
  await a.grant('other', {...f.input,trial:false});
  f.change({action:'stop'}); await a.tick('other'); assert.equal((await a.status('other')).reason,'stopped');
  const b=createAutonomy(f.options);await b.grant('third',f.input); f.advance(86400000*400); f.change({action:'send',turn:'t2',progress:'p2'}); await b.tick('third');
  assert.equal((await b.status('third')).used,1); assert.equal((await b.status('third')).reason,null);
});

test('reinspection and revocation invalidate reserved delivery', async()=>{
  const f=fixture(); let a, count=0;
  a=createAutonomy({...f.options,inspect:async()=>{if (++count===2) await a.revoke('owner'); return {action:'send',turn:'t1',progress:'p1'};}});
  await a.grant('owner',f.input); await a.tick('owner');
  assert.equal(f.calls.length,0); assert.equal((await a.status('owner')).reason,'revoked');
});


test('no turn or time cap for trial or formal grants', async()=>{
  const f=fixture(), a=createAutonomy(f.options);
  await a.grant('owner',f.input);
  for (let i=1;i<=12;i++) { f.change({action:'send',turn:`t${i}`,progress:`p${i}`}); await a.tick('owner'); }
  assert.equal(f.calls.length,12); assert.equal((await a.status('owner')).reason,null);
  await a.grant('other',{...f.input,trial:false});
  const g=await a.status('other'); assert.equal(g.limit,undefined); assert.equal(g.expiresAt,undefined);
});

test('changed inspection cancels only the reservation, never permanently stops; next tick retries latest snapshot', async()=>{
  const f=fixture(); let n=0;
  const a=createAutonomy({...f.options,inspect:async()=>({action:'send',turn:'t1',progress:++n===1?'p1':'p2'})});
  await a.grant('owner',f.input); await a.tick('owner');
  assert.equal(f.calls.length,0); const s=await a.status('owner'); assert.equal(s.reason,null); assert.equal(s.pending,null); assert.equal(s.used,0);
  await a.tick('owner'); assert.equal(f.calls.length,1); assert.equal((await a.status('owner')).used,1);
  const b=createAutonomy({...f.options,send:async()=>{throw Error('unknown');}});
  await b.grant('other',f.input); await b.tick('other'); await b.tick('other');
  assert.equal((await b.status('other')).used,1); assert.equal((await b.status('other')).reason,null); assert.equal((await b.status('other')).pendingPhase,'unknown');
});

test('external adapters run outside lock and stalled state survives restart', async()=>{
  const f=fixture(); let locked=false, snap={action:'send',turn:'one',progress:'same'};
  const store={...f.store,exclusive:fn=>f.store.exclusive(async()=>{locked=true; try{return await fn();}finally{locked=false;}})};
  const options={...f.options,store,inspect:async()=>{assert.equal(locked,false);return snap;},send:async()=>{assert.equal(locked,false);return true;}};
  const a=createAutonomy(options); await a.grant('owner',f.input); await a.tick('owner');
  snap={action:'send',turn:'two',progress:'same'}; await createAutonomy(options).tick();
  assert.equal((await a.status('owner')).used,2); assert.equal((await a.status('owner')).reason,null);
});

test('existing grants continue beyond the former eight-turn cap', async()=>{
  const f=fixture(), a=createAutonomy(f.options);
  const input={...f.input,trial:false,existing:true,originAt:1000,authorizedAt:900};
  assert.equal((await a.grant('owner',input)).ok,true);
  for(let i=1;i<=10;i++){f.change({action:'send',turn:'t'+i,progress:'p'+i});await a.tick('owner')}
  const next=await a.status('owner'); assert.equal(next.used,10); assert.equal(next.reason,null); assert.equal(f.calls.length,10);
});

test('unconfirmed delivery continues inspection without retrying its turn',async()=>{
 const f=fixture();let inspections=0;
 const a=createAutonomy({...f.options,inspect:async()=>{inspections++;return {action:'send',turn:'t1',progress:'p1'}},send:async()=>({status:'UNKNOWN'})});
 await a.grant('owner',f.input);await a.tick('owner');const before=inspections;
 await a.tick('owner');assert.ok(inspections>before);
 assert.equal((await a.status('owner')).pending,'t1');assert.equal((await a.status('owner')).used,1);
});

test('a restarted sending phase remains pending but still inspects independent facts',async()=>{
 const f=fixture();let inspections=0,release,arrived;
 const gate=new Promise(r=>release=r),started=new Promise(r=>arrived=r);
 const options={...f.options,inspect:async()=>{inspections++;return {action:'send',turn:'t1',progress:'p1'}},send:async()=>{arrived();await gate;return {status:'UNKNOWN'}}};
 const a=createAutonomy(options);await a.grant('owner',f.input);const pending=a.tick('owner');await started;
 const before=inspections;await createAutonomy(options).tick('owner');assert.ok(inspections>before);
 assert.equal((await a.status('owner')).pendingPhase,'sending');release();await pending;
});