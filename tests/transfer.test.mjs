import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransfer } from '../transfer.mjs';
import { createLedger } from '../ledger.mjs';

function memory(initial = {}) {
  const data = structuredClone(initial);
  let writes = 0;
  return { get: async (key, fallback) => structuredClone(data[key] ?? fallback), set: async (key, value) => { writes++; data[key] = structuredClone(value); }, get writes() { return writes; } };
}
const manifest = { project: 'p', goal: 'g', version: 'v1', items: [{ id: 'a', role: 'developer', stage: 'build', next: 'review', depends: [], resource: 'repo' }] };

test('preview validates without storage access or writes', async () => {
  const store = { get: async () => { throw new Error('unexpected read'); }, set: async () => { throw new Error('unexpected write'); }, writes: 0 };
  const transfer = createTransfer(store);
  assert.equal((await transfer('t', { action: 'preview', manifest })).ok, true);
  assert.equal(store.writes, 0);
  const cycle = structuredClone(manifest);
  cycle.items[0].depends = ['a'];
  assert.equal((await transfer('t', { action: 'preview', manifest: cycle })).ok, false);
  const secret = structuredClone(manifest);
  secret.items[0].next = 'token=abcdef';
  assert.equal((await transfer('t', { action: 'preview', manifest: secret })).ok, false);
});

test('project returns only current owner groups in the current thread', async () => {
  const store = memory({ 'alma-flow-v2:owners': { '["p","g"]': 'other', '["p","mine"]': 't' }, 'alma-flow-v2:thread:t': { groups: [{ project: 'p', goal: 'g', items: [{ id: 'secret' }] }, { project: 'p', goal: 'mine', items: [{ id: 'mine', status: 'READY' }] }] } });
  const result = await createTransfer(store)('t', { action: 'project', project: 'p' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.goals.map(g => g.goal), ['mine']);
  assert.equal(store.writes, 0);
});

test('unverifiable mutations fail closed', async () => {
  const store = memory();
  const transfer = createTransfer(store);
  for (const action of ['import', 'offer', 'accept']) {
    const result = await transfer('t', { action, manifest, project: 'p', goal: 'g', version: 'v1', authorization: 'user-ref', evidence: 'verified-ref', targetThread: 'other', offerId: 'id' });
    assert.equal(result.ok, false);
  }
  assert.equal(store.writes, 0);
});


test('verified import creates an unauthorized group and transfer retries after commit failure', async () => {
  const data = {}; let failCommit = false; let inLock = false;
  const store = {
    get: async (key, fallback) => structuredClone(data[key] ?? fallback),
    set: async (key, value) => { if (failCommit && key === 'alma-flow-v2:owners') { failCommit = false; throw Error('commit failure'); } data[key] = structuredClone(value); },
    exclusive: async fn => { assert.equal(inLock, false); inLock = true; try { return await fn(); } finally { inLock = false; } }
  };
  const transfer = createTransfer(store, { verify: async () => { assert.equal(inLock, true); return true; } });
  const ledger = createLedger(store);
  const proof = { project: 'p', goal: 'g', version: 'v1', authorization: 'user-ref', evidence: 'checked-ref' };
  assert.equal((await transfer('source', { action: 'import', ...proof, manifest })).ok, true);
  let status = await ledger('source', { action: 'status' });
  assert.equal(status.items[0].authorization, null);
  assert.equal(status.next[0].kind, 'blocked');
  const offer = await transfer('source', { action: 'offer', ...proof, targetThread: 'target' });
  assert.equal(offer.ok, true);
  failCommit = true;
  assert.equal((await transfer('target', { action: 'accept', ...proof, offerId: offer.offerId })).ok, false);
  assert.equal((await ledger('source', { action: 'status' })).items.length, 1);
  assert.equal((await ledger('target', { action: 'status' })).items.length, 0);
  assert.equal((await transfer('target', { action: 'accept', ...proof, offerId: offer.offerId })).ok, true);
  assert.equal((await ledger('source', { action: 'status' })).items.length, 0);
  assert.equal((await ledger('source', { action: 'authorize', ...proof, id: 'a' })).ok, false);
  status = await ledger('target', { action: 'status' });
  assert.equal(status.items.length, 1);
  assert.equal(status.items[0].authorization, null);
  assert.equal(status.next[0].kind, 'blocked');
});

test('transfer rejects wrong recipient, changed source, and active work', async () => {
  const data = {};
  const store = { get: async (k, d) => structuredClone(data[k] ?? d), set: async (k, v) => { data[k] = structuredClone(v); }, exclusive: async fn => fn() };
  const transfer = createTransfer(store, { verify: async () => true });
  const ledger = createLedger(store);
  const proof = { project: 'p', goal: 'g', version: 'v1', authorization: 'user-ref', evidence: 'checked-ref' };
  assert.equal((await transfer('source', { action: 'import', ...proof, manifest })).ok, true);
  const offer = await transfer('source', { action: 'offer', ...proof, targetThread: 'target' });
  assert.equal((await transfer('stranger', { action: 'accept', ...proof, offerId: offer.offerId })).ok, false);
  assert.equal((await ledger('source', { action: 'authorize', ...proof, id: 'a' })).ok, true);
  assert.equal((await transfer('target', { action: 'accept', ...proof, offerId: offer.offerId })).ok, false);
  assert.equal((await ledger('source', { action: 'claim', ...proof, id: 'a' })).ok, true);
  assert.equal((await transfer('source', { action: 'offer', ...proof, targetThread: 'target' })).ok, false);
});

test('non-boolean verification never writes', async () => {
  const store = memory(); store.exclusive = async fn => fn();
  const transfer = createTransfer(store, { verify: async () => ({ ok: true }) });
  assert.equal((await transfer('source', { action: 'import', project: 'p', goal: 'g', version: 'v1', authorization: 'user-ref', evidence: 'checked-ref', manifest })).ok, false);
  assert.equal(store.writes, 0);
});

test('an interrupted import can retry its staged candidate', async () => {
  const data = {}; let fail = true;
  const store = { get: async (k, d) => structuredClone(data[k] ?? d), set: async (k, v) => { if (k === 'alma-flow-v2:owners' && fail) { fail = false; throw Error('failure'); } data[k] = structuredClone(v); }, exclusive: async fn => fn() };
  const transfer = createTransfer(store, { verify: async () => true });
  const ledger = createLedger(store);
  const input = { action: 'import', project: 'p', goal: 'g', version: 'v1', authorization: 'user-ref', evidence: 'checked-ref', manifest };
  assert.equal((await transfer('source', input)).ok, false);
  assert.equal((await ledger('source', { action: 'status' })).items.length, 0);
  assert.equal((await transfer('source', input)).ok, true);
  assert.equal((await ledger('source', { action: 'status' })).items.length, 1);
});

test('F07 提交的移交版本必须匹配实际任务版本',async()=>{
  const map=new Map();const store={exclusive:fn=>fn(),get:(k,d)=>structuredClone(map.get(k)??d),set:(k,v)=>map.set(k,structuredClone(v))};
  const transfer=createTransfer(store,{verify:async()=>true});
  const b={project:'p',goal:'g',version:'v1',authorization:'allowed',evidence:'readback'};
  assert((await transfer('source',{...b,action:'import',manifest})).ok);
  assert.equal((await transfer('source',{...b,action:'offer',targetThread:'target',version:'v999'})).ok,false);
  assert.equal((await transfer('target',{action:'project',project:'p'})).goals.length,0);
});