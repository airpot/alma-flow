import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWake } from '../wake.mjs';

const time = Date.parse('2026-01-01T00:00:00Z');
const base = {project:'p', goal:'g', id:'i', version:'v', attempt:'a', authorization:'user-consent-1', evidence:'user-evidence-1', expiresAt:new Date(time+60000).toISOString(), budget:1, maxCost:1, currency:'USD'};
const item = () => ({project:'p',goal:'g',id:'i',version:'v',attempt:'a',status:'RUNNING',instance:'x',attempts:[{attempt:'a',version:'v',instance:'x',startedAt:'2026-01-01T00:00:00Z'}],observed:{attempt:'a',instance:'x',reason:'succeeded'}});
function fixture() {
  let current=item(), row={project:'p',goal:'g',id:'i',kind:'check'}, tail=Promise.resolve();
  const data=new Map(), calls=[];
  const store={get:async(k,d)=>structuredClone(data.get(k)??d),set:async(k,v)=>data.set(k,structuredClone(v)),exclusive:fn=>{const p=tail.then(fn); tail=p.catch(()=>{}); return p;}};
  const ledger=async()=>({ok:true,items:[current],next:[row]});
  const opts={store,ledger,send:async(...args)=>calls.push(args),now:()=>time,quote:async()=>({maxCost:0.5,currency:'USD'})};
  return {opts,calls,setItem:x=>current=x,setRow:x=>row=x};
}

test('explicit authorization, independent quote and expiry are required', async()=>{
  for (const patch of [{authorization:''},{evidence:''},{budget:0.1},{maxCost:0.1},{currency:'CNY'},{expiresAt:new Date(time+900001).toISOString()}]) {
    const f=fixture(), w=createWake(f.opts); assert.equal((await w.arm('t',{...base,...patch})).ok,false); assert.equal(f.calls.length,0);
  }
  for (const patch of [{quote:undefined},{send:undefined},{quote:async()=>({maxCost:NaN,currency:'USD'})}]) {
    const f=fixture(), w=createWake({...f.opts,...patch}); assert.equal((await w.arm('t',base)).ok,false);
  }
});

test('sends only once after persistent consumption, including concurrency and restart', async()=>{
  const f=fixture(), w=createWake(f.opts);
  assert.equal((await w.arm('t',base)).ok,true);
  await Promise.all([w.check('t'),w.check('t'),w.check('t')]);
  assert.equal(f.calls.length,1); assert.deepEqual(f.calls[0],['t','A task event needs review.']);
  const restarted=createWake(f.opts); await restarted.check('t'); assert.equal(f.calls.length,1);
  assert.equal((await restarted.arm('t',base)).ok,false);
});

test('pause, mismatch, revocation and disposal prevent sending', async()=>{
  for (const action of ['pause','version','attempt','orphan','revoke','dispose']) {
    const f=fixture(), w=createWake(f.opts); assert.equal((await w.arm('t',base)).ok,true);
    if(action==='pause') f.setItem({...item(),status:'PAUSED'});
    if(action==='version') f.setItem({...item(),version:'other'});
    if(action==='attempt') f.setItem({...item(),attemptInvalidated:true});
    if(action==='orphan') f.setRow({project:'p',goal:'g',id:'i',kind:'check',diagnostic:'orphan_lock'});
    if(action==='revoke') await w.revoke('t',base);
    if(action==='dispose') w.dispose();
    await w.check('t'); assert.equal(f.calls.length,0,action);
  }
});

test('send failure consumes permission and never retries', async()=>{
  const f=fixture(); let calls=0; f.opts.send=async()=>{calls++;throw Error('unknown outcome');};
  const w=createWake(f.opts); assert.equal((await w.arm('t',base)).ok,true); await w.check('t'); await w.check('t');
  assert.equal(calls,1);
});

test('revocation while consumption is pending suppresses delivery', async()=>{
  const f=fixture(); let release, entered;
  const pending=new Promise(r=>release=r), started=new Promise(r=>entered=r);
  const set=f.opts.store.set; f.opts.store.set=async(...args)=>{ entered(); await pending; return set(...args); };
  const w=createWake(f.opts); assert.equal((await w.arm('t',base)).ok,true);
  const checking=w.check('t'); await started; await w.revoke('t',base); release(); await checking;
  assert.equal(f.calls.length,0);
});

test('two instances cannot deliver the same attempt twice', async()=>{
  const f=fixture(), a=createWake(f.opts), b=createWake(f.opts);
  assert.equal((await a.arm('t',base)).ok,true); assert.equal((await b.arm('t',base)).ok,true);
  await Promise.all([a.check('t'),b.check('t')]); assert.equal(f.calls.length,1);
});

test('durable write failure and unstarted attempts fail closed', async()=>{
  const f=fixture(), w=createWake(f.opts);
  f.setItem({...item(),attempts:[{attempt:'a',version:'v'}]});
  assert.equal((await w.arm('t',base)).ok,false);
  f.setItem(item()); assert.equal((await w.arm('t',base)).ok,true);
  f.opts.store.set=async()=>{throw Error('disk');};
  await w.check('t'); await w.check('t'); assert.equal(f.calls.length,0);
});
