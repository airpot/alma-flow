import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger } from '../ledger.mjs';

function store() {
  const data = new Map();
  return { async get(k, d) { return structuredClone(data.has(k) ? data.get(k) : d); }, async set(k, v) { data.set(k, structuredClone(v)); } };
}
const base = { project: 'p', goal: 'g', id: 'a', version: 'v1' };
const call = (l, action, extra = {}) => l('thread', { ...base, action, ...extra });
const add = (l, extra = {}) => call(l, 'add', { role: 'developer', stage: 'work', next: 'run', authorization: 'approved', ...extra });
async function claimed(l, extra = {}) { assert.equal((await add(l, extra)).ok, true); assert((await call(l,'plan',{ids:['a'],terminalIds:['a'],authorization:'standalone'})).ok);return (await call(l, 'claim')).item.attempt; }
async function started(l) {
  const attempt = await claimed(l);
  assert.equal((await call(l, 'dispatch', { attempt, role: 'developer' })).ok, true);
  assert.equal((await call(l, 'start', { attempt, instance: 'worker', trustedTask: true })).ok, true);
  return attempt;
}

test('strict roles and revision reject unapproved role changes', async () => {
  const l = createLedger(store(), { strict: true });
  assert.equal((await add(l, { role: 'unknown' })).ok, false);
  assert.equal((await add(l)).ok, true);
  assert.equal((await call(l, 'revise', { version: 'v2', reason: 'change', next: 'run', role: 'researcher' })).ok, false);
});

test('dispatch and trusted start bind child attempts before completion', async () => {
  const l = createLedger(store(), { strict: true });
  const attempt = await claimed(l);
  assert.equal((await call(l, 'start', { attempt, instance: 'fake', trustedTask: true })).ok, false);
  assert.equal((await call(l, 'done', { attempt, evidence: 'fake' })).ok, false);
  assert.equal((await call(l, 'dispatch', { attempt, role: 'developer' })).ok, true);
  assert.equal((await call(l, 'start', { attempt, instance: 'fake' })).ok, false);
  assert.equal((await call(l, 'start', { attempt, instance: 'worker', trustedTask: true })).ok, true);
  assert.equal((await call(l, 'start', { attempt, instance: 'worker', trustedTask: true })).duplicate, true);
  assert.equal((await call(l, 'done', { attempt, evidence: 'fake' })).ok, false);
  assert.equal((await call(l, 'observe', { attempt, instance: 'worker', reason: 'succeeded' })).ok, true);
  assert.equal((await call(l, 'done', { attempt, evidence: 'verified' })).ok, true);
});

test('waiting and unknown retain receipt and reconciliation cannot rebind', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await started(l);
  assert.equal((await call(l, 'wait', { attempt, reason: 'wait', next: 'check', checkAt: '2999-01-01T00:00:00Z' })).ok, true);
  assert.equal((await call(l, 'reconcile', { attempt, reason: 'running', evidence: 'check', instance: 'forged' })).ok, false);
  assert.equal((await call(l, 'observe', { attempt, reason: 'succeeded', instance: 'worker' })).ok, true);
  assert.equal((await call(l, 'unknown', { attempt, reason: 'lost', next: 'check' })).ok, true);
  assert.equal((await call(l, 'reconcile', { attempt, reason: 'done', evidence: 'verified', next: 'review' })).item.status, 'DONE');
});

test('failed receipt and stale version cannot authorize done', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await started(l);
  await call(l, 'observe', { attempt, instance: 'worker', reason: 'failed' });
  assert.equal((await call(l, 'done', { attempt, evidence: 'fake' })).ok, false);
  await call(l, 'unknown', { attempt, reason: 'lost', next: 'check' });
  assert.equal((await call(l, 'reconcile', { attempt, reason: 'done', evidence: 'fake', next: 'check' })).ok, false);
});

test('main executes only on own thread and does not dispatch', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await claimed(l, { role: 'main' });
  assert.equal((await call(l, 'dispatch', { attempt, role: 'main' })).ok, false);
  assert.equal((await call(l, 'start', { attempt, instance: 'other' })).ok, false);
  assert.equal((await call(l, 'start', { attempt, instance: 'thread' })).ok, true);
  assert.equal((await call(l, 'done', { attempt, evidence: 'self verified' })).ok, true);
});

test('reassign clears an undispatched claim and releases its resource, rejecting old receipts', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await claimed(l, { resource: 'r' });
  assert.equal((await call(l, 'reassign', { role: 'researcher', reason: 'correct role', authorization: 'approved' })).ok, false);
  const changed = await call(l, 'reassign', { attempt, role: 'researcher', reason: 'correct role', authorization: 'approved' });
  assert.equal(changed.ok, true); assert.equal(changed.item.role, 'researcher'); assert.equal(changed.item.attempt, null);
  assert.equal(changed.item.attempts[0].attempt, attempt);
  assert.equal((await call(l, 'start', { attempt, instance: 'old', trustedTask: true })).ok, false);
  const retry = await call(l, 'claim'); assert.equal(retry.ok, true); assert.notEqual(retry.item.attempt, attempt);
  assert.equal((await call(l, 'reassign', { attempt: retry.item.attempt, role: 'invalid', reason: 'bad', authorization: 'approved' })).ok, false);
  await call(l, 'dispatch', { attempt: retry.item.attempt, role: 'researcher' });
  assert.equal((await call(l, 'reassign', { attempt: retry.item.attempt, role: 'developer', reason: 'late', authorization: 'approved' })).ok, false);
});


test('a previously dispatched attempt cannot be reassigned after reconciliation', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await started(l);
  await call(l, 'unknown', { attempt, reason: 'lost', next: 'check' });
  await call(l, 'reconcile', { attempt, reason: 'not_started', evidence: 'checked', next: 'retry' });
  assert.equal((await call(l, 'reassign', { role: 'researcher', reason: 'change', authorization: 'approved' })).ok, false);
});

test('pause protects state and old observations across revision and retry', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await started(l);
  await call(l, 'observe', { attempt, instance: 'worker', reason: 'succeeded' });
  await call(l, 'pause', { reason: 'stop' });
  assert.equal((await call(l, 'done', { attempt, evidence: 'old' })).ok, false);
  await call(l, 'resume', { authorization: 'resume' });
  await call(l, 'revise', { version: 'v2', reason: 'new', next: 'check' });
  assert.equal((await call(l, 'reconcile', { version: 'v2', attempt, reason: 'done', evidence: 'old', next: 'review' })).ok, false);
  assert.equal((await call(l, 'observe', { attempt, instance: 'worker', reason: 'succeeded' })).ok, false);
});

test('strict claim rejects legacy bad role and arbitrary trust fields do not bind', async () => {
  const s = store(); const legacy = createLedger(s); await add(legacy, { role: 'invalid' });
  const l = createLedger(s, { strict: true });
  assert.equal((await call(l, 'claim')).ok, false);
  assert.equal((await call(l, 'reassign', { role: 'developer', reason: 'correct', authorization: 'approved' })).ok, true);
  const attempt = (await call(l, 'claim')).item.attempt;
  await call(l, 'checkpoint', { attempt, trustedBinding: true, instance: 'worker' });
  assert.equal((await call(l, 'done', { attempt, evidence: 'forged', trustedBinding: true, observed: { reason: 'succeeded' } })).ok, false);
});

test('reassignment records the original role and authorization in attempt history', async () => {
  const l = createLedger(store(), { strict: true }); const attempt = await claimed(l);
  const changed = await call(l, 'reassign', { attempt, role: 'researcher', reason: 'correct', authorization: 'new approval' });
  assert.equal(changed.item.attempts[0].role, 'developer');
  assert.equal(changed.item.attempts[0].authorization, 'approved');
  assert.equal(changed.item.authorization, 'new approval');
});

test('reassigning an unclaimed task retains the role change in history', async () => {
  const l = createLedger(store(), { strict: true }); await add(l);
  const changed = await call(l, 'reassign', { role: 'researcher', reason: 'correct', authorization: 'new approval' });
  assert.equal(changed.item.reassignments[0].from, 'developer');
  assert.equal(changed.item.reassignments[0].role, 'researcher');
  assert.equal(changed.item.reassignments[0].reason, 'correct');
});