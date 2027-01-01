import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger } from '../ledger.mjs';

function store() {
  const data = new Map();
  return { async get(k, d) { return structuredClone(data.has(k) ? data.get(k) : d); }, async set(k, v) { data.set(k, structuredClone(v)); } };
}
const base = { project: 'p', goal: 'g', version: 'auto1', id: 'a', role: 'developer', stage: 'work', next: 'run', authorization: 'approved' };
const call = (l, action, extra = {}, thread = 'thread') => l(thread, { ...base, action, ...extra });
const ledger = () => createLedger(store(), { strict: true });

test('concurrent enrollment creates claimed independent tasks with normal attempt records', async () => {
  const l = ledger();
  const [a, b] = await Promise.all([call(l, 'enroll'), call(l, 'enroll', { id: 'b', role: 'researcher' })]);
  assert.equal(a.ok, true); assert.equal(b.ok, true);
  const status = await call(l, 'status');
  assert.deepEqual(status.plans[0].ids, ['a', 'b']);
  assert.equal(status.plans[0].automatic, true);
  assert.deepEqual(status.plans[0].terminalIds, []);
  assert.equal(status.plans[0].closed, false);
  for (const result of [a, b]) {
    assert.equal(result.item.status, 'CLAIMED');
    assert.deepEqual(result.item.depends, []);
    assert.equal(result.item.attempts.length, 1);
    assert.equal(result.item.attempts[0].attempt, result.item.attempt);
    assert.equal(result.item.attempts[0].authorization, 'approved');
    assert.equal(result.item.attempts[0].dispatchedAt, null);
    assert.ok(result.next.some(x => x.id === result.item.id && x.kind === 'inflight'));
  }
  assert.equal((await call(l, 'enroll')).ok, false);
  assert.equal((await call(l, 'dispatch', { attempt: a.item.attempt, role: 'researcher' })).ok, false);
  assert.equal((await call(l, 'dispatch', { attempt: a.item.attempt })).ok, true);
  assert.equal((await call(l, 'start', { attempt: a.item.attempt, instance: 'worker', trustedTask: true })).ok, true);
  assert.equal((await call(l, 'done', { attempt: a.item.attempt, evidence: 'unverified' })).ok, false);
});

test('enrollment rejects non-strict, invalid inputs and foreign threads', async () => {
  const s = store(); const l = createLedger(s, { strict: true });
  assert.equal((await call(createLedger(store()), 'enroll')).ok, false);
  for (const extra of [{ role: 'invalid' }, { version: 'v2' }, { authorization: '' }, { depends: ['other'] }, { resource: 'r' }]) assert.equal((await call(l, 'enroll', extra)).ok, false);
  assert.equal((await call(l, 'enroll')).ok, true);
  assert.equal((await call(l, 'enroll', { id: 'b' }, 'foreign')).ok, false);
  assert.equal((await call(l, 'status')).items.length, 1);
});

test('manual groups and explicit plans cannot be extended automatically', async () => {
  const manual = ledger();
  assert.equal((await call(manual, 'add', { automatic: true })).ok, true);
  assert.equal((await call(manual, 'enroll', { id: 'b' })).ok, false);
  const l = ledger();
  assert.equal((await call(l, 'enroll')).ok, true);
  const plan = await call(l, 'plan', { ids: ['a'], terminalIds: [], authorization: 'approved' });
  assert.equal(plan.ok, true); assert.equal(plan.plan.automatic, undefined);
  assert.equal((await call(l, 'enroll', { id: 'b' })).ok, false);
});

test('pause and version changes block enrollment, explicit additions preserve an automatic plan', async () => {
  const paused = ledger(); await call(paused, 'enroll'); await call(paused, 'pause', { reason: 'stop' });
  assert.equal((await call(paused, 'enroll', { id: 'b' })).ok, false);
  const revised = ledger(); await call(revised, 'enroll'); await call(revised, 'revise', { version: 'v2', reason: 'change', next: 'review' });
  assert.equal((await call(revised, 'enroll', { id: 'b' })).ok, false);
  const added = ledger();
  assert((await call(added, 'enroll')).ok);
  assert((await call(added, 'add', { id: 'manual' })).ok);
  assert((await call(added, 'enroll', { id: 'b' })).ok);
  const {plans:[plan]}=await call(added, 'status');
  assert.equal(plan.automatic,true);
  assert.deepEqual(plan.ids,['a','manual','b']);
});


test('claim record has the same shape as ordinary add and claim', async () => {
  const a = ledger(); const b = ledger();
  const automatic = (await call(a, 'enroll')).item;
  await call(b, 'add'); const ordinary = (await b('thread', { action: 'claim', project: 'p', goal: 'g', id: 'a', version: 'auto1' })).item;
  assert.deepEqual(Object.keys(automatic).sort(), Object.keys(ordinary).sort());
  assert.deepEqual(Object.keys(automatic.attempts[0]).sort(), Object.keys(ordinary.attempts[0]).sort());
  for (const key of Object.keys(ordinary.attempts[0]).filter(k => !['attempt', 'readyAt', 'claimedAt'].includes(k))) assert.deepEqual(automatic.attempts[0][key], ordinary.attempts[0][key]);
});

test('closed groups reject enrollment and other projects stay unchanged', async () => {
  const s = store(); const l = createLedger(s, { strict: true });
  const original = await call(l, 'enroll', { project: 'other', goal: 'other' });
  assert.equal(original.ok, true);
  const threadKey = 'alma-flow:thread:thread';
  const state = await s.get(threadKey, null);
  state.groups[0].plan.closed = true;
  await s.set(threadKey, state);
  assert.equal((await call(l, 'enroll', { project: 'other', goal: 'other', id: 'b' })).ok, false);
  const before = structuredClone((await s.get(threadKey, null)).groups[0]);
  assert.equal((await call(l, 'enroll')).ok, true);
  assert.deepEqual((await s.get(threadKey, null)).groups[0], before);
});