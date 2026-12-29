import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger } from '../ledger.mjs';

function store() {
  const data = new Map();
  return { async get(k, d) { return structuredClone(data.has(k) ? data.get(k) : d); }, async set(k, v) { data.set(k, structuredClone(v)); } };
}
const base = { project: 'p', goal: 'g', version: 'req1/design1/ac1/c1' };
const add = (ledger, id, extra = {}) => ledger('t', { action: 'add', ...base, id, role: 'developer', stage: 'implement', next: 'dispatch', authorization: 'local work', ...extra });
const invoke = (ledger, action, id, extra = {}) => ledger('t', { action, ...base, id, ...extra });

test('claim is persisted before return and competing claims cannot both succeed', async () => {
  const s = store(), l = createLedger(s);
  await add(l, 'a');
  const [a, b] = await Promise.all([invoke(l, 'claim', 'a'), invoke(l, 'claim', 'a')]);
  assert.equal([a, b].filter(x => x.ok).length, 1);
  const claimed = [a, b].find(x => x.ok).item;
  assert.ok(claimed.attempt);
  const afterRestart = await createLedger(s)('t', { action: 'status', ...base });
  assert.equal(afterRestart.items[0].attempt, claimed.attempt);
});

test('only the bound thread accesses a goal; status is thread scoped', async () => {
  const l = createLedger(store());
  assert.equal((await l('', { action: 'status' })).ok, false);
  await add(l, 'a');
  assert.equal((await l('other', { action: 'add', ...base, id: 'b', role: 'r', stage: 's', next: 'n' })).ok, false);
  assert.deepEqual((await l('other', { action: 'status' })).items, []);
});

test('dependency and resource constraints do not hide other ready items', async () => {
  const l = createLedger(store());
  await add(l, 'a', { resource: 'lock' });
  await add(l, 'b', { resource: 'lock' });
  await add(l, 'c', { depends: ['a'] });
  await add(l, 'd');
  const a = (await invoke(l, 'claim', 'a')).item;
  let status = await l('t', { action: 'status' });
  assert.ok(status.next.some(x => x.id === 'b' && x.kind === 'waiting'));
  assert.ok(status.next.some(x => x.id === 'c' && x.kind === 'waiting'));
  assert.ok(status.next.some(x => x.id === 'd' && x.kind === 'ready'));
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  await invoke(l, 'start', 'a', { attempt: a.attempt, instance: 'i' });
  await invoke(l, 'done', 'a', { attempt: a.attempt, evidence: 'result' });
  status = await l('t', { action: 'status' });
  assert.ok(status.next.some(x => x.id === 'b' && x.kind === 'ready'));
  assert.ok(status.next.some(x => x.id === 'c' && x.kind === 'ready'));
});

test('receipts require attempt, version and evidence and duplicates are harmless', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  assert.equal((await invoke(l, 'start', 'a', { attempt: 'wrong', instance: 'i' })).ok, false);
  assert.equal((await invoke(l, 'start', 'a', { attempt, instance: 'i', version: 'old' })).ok, false);
  assert.equal((await invoke(l, 'start', 'a', { attempt, instance: 'i' })).ok, true);
  assert.equal((await invoke(l, 'done', 'a', { attempt })).ok, false);
  assert.equal((await invoke(l, 'done', 'a', { attempt, evidence: 'verified' })).ok, true);
  const duplicate = await invoke(l, 'done', 'a', { attempt, evidence: 'verified' });
  assert.equal(duplicate.ok, true); assert.equal(duplicate.duplicate, true);
});

test('pause and cancel dominate old callbacks; resume needs authorization', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  await invoke(l, 'pause', 'a', { reason: 'user stopped' });
  assert.equal((await invoke(l, 'start', 'a', { attempt, instance: 'i' })).ok, false);
  assert.equal((await invoke(l, 'resume', 'a')).ok, false);
  assert.equal((await invoke(l, 'resume', 'a', { authorization: 'user resumed' })).item.status, 'UNKNOWN');
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'a', { attempt, evidence: 'not dispatched', next: 'retry', reason: 'not_started' })).item.status, 'READY');
  await invoke(l, 'cancel', 'a', { reason: 'stop' });
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
});

test('revision invalidates old receipts and requires reconciliation of in-flight work', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  const newVersion = 'req1/design1/ac2/c1';
  assert.equal((await invoke(l, 'revise', 'a', { next: 'review', reason: 'acceptance changed', version: newVersion })).item.status, 'UNKNOWN');
  assert.equal((await invoke(l, 'done', 'a', { attempt, evidence: 'old pass' })).ok, false);
  assert.equal((await invoke(l, 'claim', 'a', { version: newVersion })).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'a', { version: newVersion, attempt, evidence: 'checked', reason: 'not_started', next: 'review' })).item.status, 'READY');
});

test('unknown cannot be retried without evidence and explicit disposition', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  await invoke(l, 'unknown', 'a', { attempt, reason: 'lost receipt', next: 'inspect' });
  assert.equal((await invoke(l, 'reconcile', 'a', { attempt, reason: 'not_started' })).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'a', { attempt, evidence: 'checked', reason: 'unknown' })).ok, false);
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
});


test('waiting and blocked work only resumes after verified reconciliation', async () => {
  const l = createLedger(store()); await add(l, 'a', { resource: 'r' });
  let { attempt } = (await invoke(l, 'claim', 'a')).item;
  await invoke(l, 'start', 'a', { attempt, instance: 'i' });
  await invoke(l, 'wait', 'a', { attempt, reason: 'waiting for CI', next: 'check CI', checkAt: '2999-01-01T00:00:00.000Z' });
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'a', { attempt, reason: 'done', evidence: 'CI passed', next: 'review' })).item.status, 'DONE');
  await add(l, 'b');
  attempt = (await invoke(l, 'claim', 'b')).item.attempt;
  await invoke(l, 'block', 'b', { attempt, reason: 'failure', next: 'diagnose' });
  assert.equal((await invoke(l, 'reconcile', 'b', { attempt, reason: 'failed', evidence: 'process exited', next: 'repair' })).item.status, 'BLOCKED');
  assert.equal((await invoke(l, 'resume', 'b', { authorization: 'repair complete', evidence: 'fixed' })).item.status, 'READY');
});

test('exclusive resource is shared between goals without reading another thread', async () => {
  const s = store(), l = createLedger(s);
  await add(l, 'a', { resource: 'shared' });
  const other = { ...base, goal: 'other' };
  await l('u', { action: 'add', ...other, id: 'b', stage: 'deliver', role: 'qa', next: 'deliver', resource: 'shared', authorization: 'local work' });
  const a = (await invoke(l, 'claim', 'a')).item;
  assert.equal((await l('u', { action: 'claim', ...other, id: 'b' })).ok, false);
  await invoke(l, 'done', 'a', { attempt: a.attempt, evidence: 'complete' });
  assert.equal((await l('u', { action: 'claim', ...other, id: 'b' })).ok, true);
});

test('waiting work remains subject to reconciliation after pause or revision', async () => {
  for (const change of ['pause', 'revise']) {
    const l = createLedger(store()); await add(l, 'a');
    const { attempt } = (await invoke(l, 'claim', 'a')).item;
    await invoke(l, 'wait', 'a', { attempt, reason: 'event', next: 'inspect', checkAt: '2999-01-01T00:00:00.000Z' });
    const params = change === 'pause' ? { reason: 'user stop' } : { reason: 'new criteria', version: 'new', next: 'inspect' };
    await invoke(l, change, 'a', params);
    const version = change === 'pause' ? base.version : 'new';
    if (change === 'pause') await invoke(l, 'resume', 'a', { authorization: 'resume', version });
    const item = (await l('t', { action: 'status', ...base })).items[0];
    assert.equal(item.status, 'UNKNOWN');
    assert.equal((await invoke(l, 'claim', 'a', { version })).ok, false);
  }
});

test('cancelled lock holder requires reconciliation before releasing resource', async () => {
  const l = createLedger(store()); await add(l, 'a', { resource: 'r' }); await add(l, 'b', { resource: 'r' });
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  await invoke(l, 'cancel', 'a', { reason: 'stop' });
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'a', { attempt, reason: 'done', evidence: 'observed', next: 'closed' })).item.status, 'CANCELLED');
  assert.equal((await invoke(l, 'claim', 'b')).ok, true);
});

test('records authorization and attempt timestamps', async () => {
  const l = createLedger(store());
  const created = (await add(l, 'a', { authorization: 'local development' })).item;
  assert.equal(created.authorization, 'local development');
  assert.ok(created.createdAt && created.readyAt);
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  await invoke(l, 'start', 'a', { attempt, instance: 'worker' });
  const item = (await invoke(l, 'done', 'a', { attempt, evidence: 'verified', next: 'review' })).item;
  const record = item.attempts[0];
  assert.ok(record.claimedAt && record.startedAt && record.completedAt && record.receiptAt && record.nextAt);
  assert.equal(record.dispatchedAt, null);
});

test('an interrupted lock write stays closed and can be cleared with explicit evidence', async () => {
  const backing = store(); let failThread = false;
  const s = { get: backing.get, async set(k, v) { if (failThread && k.includes(':thread:')) { failThread = false; throw new Error('write failed'); } return backing.set(k, v); } };
  const l = createLedger(s); await add(l, 'a', { resource: 'r' });
  failThread = true;
  assert.deepEqual(await invoke(l, 'claim', 'a'), { ok: false, error: 'storage or processing failure' });
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  assert.equal((await invoke(l, 'unlock', 'a', { evidence: 'no dispatch occurred', reason: 'claim failed' })).ok, true);
  assert.equal((await invoke(l, 'claim', 'a')).ok, true);
});

test('claim requires recorded authorization', async () => {
  const l = createLedger(store());
  await add(l, 'a', { authorization: undefined });
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  await invoke(l, 'authorize', 'a', { authorization: 'approved' });
  assert.equal((await invoke(l, 'claim', 'a')).ok, true);
});

test('revised attempts cannot pass new acceptance and can be safely retried', async () => {
  for (const disposition of ['done', 'running', 'not_started', 'failed']) {
    const l = createLedger(store()); await add(l, 'a');
    const { attempt } = (await invoke(l, 'claim', 'a')).item;
    await invoke(l, 'start', 'a', { attempt, instance: 'old worker' });
    await invoke(l, 'revise', 'a', { version: 'v2', reason: 'new acceptance', next: 'review' });
    const result = await invoke(l, 'reconcile', 'a', { version: 'v2', attempt, reason: disposition, evidence: 'observed', next: 'review', instance: 'old worker' });
    if (disposition === 'running') assert.equal(result.ok, false);
    else {
      assert.equal(result.ok, true);
      assert.notEqual(result.item.status, 'DONE');
      if (disposition === 'failed') await invoke(l, 'resume', 'a', { version: 'v2', authorization: 'retry', evidence: 'repaired' });
      await invoke(l, 'authorize', 'a', { version: 'v2', authorization: 'approved revised work' });
      const retry = await invoke(l, 'claim', 'a', { version: 'v2' });
      assert.equal(retry.ok, true); assert.notEqual(retry.item.attempt, attempt);
    }
  }
});

test('dependent status and ready time reflect dependency completion', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const added = await add(l, 'b', { depends: ['a'] });
  assert.equal(added.item.status, 'PENDING'); assert.equal(added.item.readyAt, null);
  assert.equal(added.items.find(x => x.id === 'b').status, 'PENDING');
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  await invoke(l, 'done', 'a', { attempt, evidence: 'accepted' });
  const b = (await l('t', { action: 'status', ...base })).items.find(x => x.id === 'b');
  assert.equal(b.status, 'READY'); assert.ok(b.readyAt);
});

test('upstream revision invalidates completed and running downstream acceptance', async () => {
  const l = createLedger(store()); await add(l, 'a'); await add(l, 'b', { depends: ['a'] }); await add(l, 'c', { depends: ['b'] });
  const a = (await invoke(l, 'claim', 'a')).item.attempt;
  await invoke(l, 'done', 'a', { attempt: a, evidence: 'a passed' });
  const b = (await invoke(l, 'claim', 'b')).item.attempt;
  await invoke(l, 'done', 'b', { attempt: b, evidence: 'b passed' });
  const c = (await invoke(l, 'claim', 'c')).item.attempt;
  await invoke(l, 'start', 'c', { attempt: c, instance: 'worker' });
  await invoke(l, 'revise', 'a', { version: 'v2', reason: 'changed', next: 'redo' });
  const status = await l('t', { action: 'status', ...base });
  assert.equal(status.items.find(x => x.id === 'b').status, 'PENDING');
  assert.equal(status.items.find(x => x.id === 'c').status, 'UNKNOWN');
  assert.equal((await invoke(l, 'done', 'c', { attempt: c, evidence: 'old acceptance' })).ok, false);
  assert.equal((await invoke(l, 'reconcile', 'c', { attempt: c, reason: 'running', evidence: 'observed', instance: 'worker' })).ok, false);
  const ended = await invoke(l, 'reconcile', 'c', { attempt: c, reason: 'done', evidence: 'old work ended', next: 'redo' });
  assert.equal(ended.ok, true); assert.notEqual(ended.item.status, 'DONE');
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  await invoke(l, 'authorize', 'a', { version: 'v2', authorization: 'approved revised work' });
  await invoke(l, 'authorize', 'b', { authorization: 'approved after upstream revision' });
  await invoke(l, 'authorize', 'c', { authorization: 'approved after upstream revision' });
  const nextA = (await invoke(l, 'claim', 'a', { version: 'v2' })).item.attempt;
  await invoke(l, 'done', 'a', { version: 'v2', attempt: nextA, evidence: 'new a accepted' });
  const nextB = (await invoke(l, 'claim', 'b')).item.attempt;
  assert.notEqual(nextB, b);
  await invoke(l, 'done', 'b', { attempt: nextB, evidence: 'new b accepted' });
  const nextC = (await invoke(l, 'claim', 'c')).item.attempt;
  assert.notEqual(nextC, c);
  assert.equal((await invoke(l, 'done', 'c', { attempt: nextC, evidence: 'new c accepted' })).item.status, 'DONE');
});

test('optional store exclusive wraps each ledger operation', async () => {
  const s = store(); let calls = 0, inside = false;
  s.exclusive = async run => { calls++; inside = true; try { return await run(); } finally { inside = false; } };
  const get = s.get; s.get = async (...args) => { assert.equal(inside, true); return get(...args); };
  const l = createLedger(s); await add(l, 'a'); await l('t', { action: 'status' });
  assert.equal(calls, 2);
});

test('due and legacy invalid waits require checking while retaining the lock', async () => {
  const s = store(), l = createLedger(s);
  await add(l, 'a', { resource: 'r' }); await add(l, 'b', { resource: 'r' });
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  let result = await invoke(l, 'wait', 'a', { attempt, reason: 'external', next: 'check', checkAt: '2000-01-01T00:00:00.000Z' });
  assert.equal(result.item.status, 'WAITING');
  assert.equal(result.next.find(x => x.id === 'a').kind, 'check');
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  result = await invoke(l, 'wait', 'a', { attempt, reason: 'still waiting', next: 'check again', checkAt: '2999-01-01T00:00:00.000Z' });
  assert.equal(result.next.find(x => x.id === 'a').kind, 'waiting');
  assert.equal((await invoke(l, 'wait', 'a', { attempt, reason: 'bad', next: 'check', checkAt: 'later' })).ok, false);
  const state = await s.get('alma-flow-v2:thread:t', {});
  state.groups[0].items.find(x => x.id === 'a').checkAt = 'later';
  await s.set('alma-flow-v2:thread:t', state);
  result = await l('t', { action: 'status', ...base });
  assert.equal(result.next.find(x => x.id === 'a').kind, 'check');
  assert.equal(result.items.find(x => x.id === 'a').holdsResource, true);
});

test('mutation receipts include ready work in other goals of the same project and thread', async () => {
  const l = createLedger(store());
  await add(l, 'a', { resource: 'r' });
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  const other = { ...base, goal: 'other' };
  await l('t', { action: 'add', ...other, id: 'b', role: 'qa', stage: 'test', next: 'run', resource: 'r', authorization: 'local' });
  await l('u', { action: 'add', ...base, goal: 'private', id: 'c', role: 'qa', stage: 'test', next: 'run', resource: 'r', authorization: 'local' });
  await l('t', { action: 'add', ...base, project: 'different', goal: 'other', id: 'd', role: 'qa', stage: 'test', next: 'run', authorization: 'local' });
  for (const result of [await invoke(l, 'done', 'a', { attempt, evidence: 'verified' }), await invoke(l, 'done', 'a', { attempt, evidence: 'verified' })]) {
    assert.ok(result.next.some(x => x.goal === 'other' && x.id === 'b' && x.kind === 'ready'));
    assert.ok(!result.next.some(x => x.id === 'c' || x.id === 'd'));
    assert.ok(!result.items.some(x => x.id === 'b'));
  }
  assert.deepEqual((await l('t', { action: 'status', ...base })).next, []);
});

test('observe only marks the current running instance and never releases its lock', async () => {
  const l = createLedger(store()); await add(l, 'a', { resource: 'r' }); await add(l, 'b', { resource: 'r' });
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  const observation = { attempt, instance: 'worker', reason: 'succeeded' };
  assert.equal((await invoke(l, 'observe', 'a', observation)).ok, false);
  await invoke(l, 'start', 'a', { attempt, instance: 'worker' });
  for (const bad of [{ attempt: 'old' }, { version: 'old' }, { instance: 'old' }, { reason: 'done' }, { instance: '' }])
    assert.equal((await invoke(l, 'observe', 'a', { ...observation, ...bad })).ok, false);
  const result = await invoke(l, 'observe', 'a', observation);
  assert.equal(result.ok, true); assert.equal(result.item.status, 'RUNNING');
  assert.deepEqual(result.item.observed, { at: result.item.observed.at, reason: 'succeeded', attempt, instance: 'worker' });
  assert.ok(result.item.observed.at);
  assert.equal(result.next.find(x => x.id === 'a').kind, 'check');
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  const duplicate = await invoke(l, 'observe', 'a', observation);
  assert.equal(duplicate.duplicate, true); assert.deepEqual(duplicate.item, result.item);
  assert.equal((await invoke(l, 'observe', 'a', { ...observation, reason: 'failed' })).ok, false);
  const waiting = await invoke(l, 'wait', 'a', { attempt, reason: 'verify', next: 'check', checkAt: '2999-01-01T00:00:00.000Z' });
  assert.equal(waiting.item.observed ?? null, null);
  assert.equal((await invoke(l, 'observe', 'a', observation)).ok, false);
});

test('observe rejects late events after pause, cancel, revision or retry', async () => {
  for (const change of ['pause', 'cancel', 'revise', 'retry']) {
    const l = createLedger(store()); await add(l, 'a', { resource: 'r' }); await add(l, 'b', { resource: 'r' });
    const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
    await invoke(l, 'start', 'a', { attempt, instance: 'old' });
    if (change === 'retry') {
      await invoke(l, 'unknown', 'a', { attempt, reason: 'lost', next: 'inspect' });
      await invoke(l, 'reconcile', 'a', { attempt, reason: 'not_started', evidence: 'checked', next: 'retry' });
      const retry = (await invoke(l, 'claim', 'a')).item.attempt;
      await invoke(l, 'start', 'a', { attempt: retry, instance: 'new' });
    } else await invoke(l, change, 'a', change === 'revise' ? { version: 'v2', reason: 'changed', next: 'review' } : { reason: 'stop' });
    assert.equal((await invoke(l, 'observe', 'a', { attempt, instance: 'old', reason: 'succeeded' })).ok, false);
    assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  }
});

test('observation requires matching recorded version and explicit actions clear it', async () => {
  for (const action of ['done', 'block', 'unknown', 'pause', 'cancel', 'revise']) {
    const l = createLedger(store()); await add(l, 'a');
    const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
    await invoke(l, 'start', 'a', { attempt, instance: 'worker' });
    assert.equal((await invoke(l, 'observe', 'a', { attempt, instance: 'worker', reason: 'failed' })).ok, true);
    const args = { attempt, reason: 'checked', next: 'inspect', evidence: 'verified', version: base.version };
    if (action === 'revise') args.version = 'new';
    const result = await invoke(l, action, 'a', args);
    assert.equal(result.ok, true, action); assert.equal(result.item.observed ?? null, null, action);
  }
  const s = store(), l = createLedger(s); await add(l, 'a');
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  await invoke(l, 'start', 'a', { attempt, instance: 'worker' });
  const state = await s.get('alma-flow-v2:thread:t', {});
  state.groups[0].items[0].attempts[0].version = 'old';
  await s.set('alma-flow-v2:thread:t', state);
  assert.equal((await invoke(l, 'observe', 'a', { attempt, instance: 'worker', reason: 'failed' })).ok, false);
});

test('dispatch, checkpoint and trusted timing survive reload without replay', async () => {
  const s = store(), l = createLedger(s);
  await add(l, 'a', { resource: 'r', binding: { workspace: 'w', host: 'h', root: '/repo', baseline: 'b', candidate: 'c' } });
  const { attempt } = (await invoke(l, 'claim', 'a')).item;
  assert.equal((await invoke(l, 'dispatch', 'a', { attempt, role: 'qa' })).ok, false);
  const dispatched = await invoke(l, 'dispatch', 'a', { attempt, role: 'developer' });
  assert.equal(dispatched.item.status, 'DISPATCHED');
  assert.ok(dispatched.item.attempts[0].dispatchedAt);
  assert.equal((await invoke(l, 'dispatch', 'a', { attempt, role: 'developer' })).ok, false);
  assert.equal((await invoke(l, 'start', 'a', { attempt, instance: 'i', timing: { start: 'invalid', source: 'host' } })).ok, false);
  await invoke(l, 'start', 'a', { attempt, instance: 'i', timing: { start: '2026-01-01T00:00:00Z', source: 'host' } });
  assert.equal((await invoke(l, 'checkpoint', 'a', { attempt: 'old', next: 'check' })).ok, false);
  assert.equal((await invoke(l, 'checkpoint', 'a', { attempt, next: 'verify', evidence: 'receipt:1', checkAt: '2026-01-02T00:00:00Z' })).ok, true);
  await invoke(l, 'observe', 'a', { attempt, instance: 'i', reason: 'succeeded', timing: { end: '2026-01-01T01:00:00Z', source: 'host' } });
  const result = await createLedger(s)('t', { action: 'status', ...base });
  const item = result.items[0], record = item.attempts[0];
  assert.equal(record.authorization, 'local work'); assert.equal(record.instance, 'i');
  assert.equal(record.actualStart, '2026-01-01T00:00:00Z'); assert.equal(record.actualEnd, '2026-01-01T01:00:00Z'); assert.equal(record.actualSource, 'host');
  assert.equal(record.evidence, 'receipt:1'); assert.equal(item.binding.workspace, 'w');
  assert.equal(result.next.find(x => x.id === 'a').kind, 'check');
});

test('upstream revision requires new authorization before downstream retry', async () => {
  const l = createLedger(store()); await add(l, 'a'); await add(l, 'b', { depends: ['a'] });
  let attempt = (await invoke(l, 'claim', 'a')).item.attempt; await invoke(l, 'done', 'a', { attempt, evidence: 'ok' });
  attempt = (await invoke(l, 'claim', 'b')).item.attempt; await invoke(l, 'done', 'b', { attempt, evidence: 'ok' });
  await invoke(l, 'revise', 'a', { version: 'v2', reason: 'changed', next: 'redo' });
  assert.equal((await invoke(l, 'claim', 'a', { version: 'v2' })).ok, false);
  await invoke(l, 'authorize', 'a', { version: 'v2', authorization: 'approved v2' });
  attempt = (await invoke(l, 'claim', 'a', { version: 'v2' })).item.attempt; await invoke(l, 'done', 'a', { version: 'v2', attempt, evidence: 'ok' });
  assert.equal((await invoke(l, 'claim', 'b')).ok, false);
  await invoke(l, 'authorize', 'b', { authorization: 'approved after upstream' });
  assert.equal((await invoke(l, 'claim', 'b')).ok, true);
});

test('orphan lock is diagnosed only for its owner and remains closed', async () => {
  const backing = store(); let interrupted = false;
  const s = { get: backing.get, async set(k, v) { if (interrupted && k.includes(':thread:')) { interrupted = false; throw Error('interrupted'); } return backing.set(k, v); } };
  const l = createLedger(s); await add(l, 'a', { resource: 'r' }); interrupted = true;
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  const own = await createLedger(s)('t', { action: 'status', ...base });
  assert.equal(own.next.find(x => x.id === 'a').diagnostic, 'orphan_lock');
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
  assert.deepEqual((await l('other', { action: 'status' })).next, []);
});

test('checkpoint rejects secret-like and oversized references; impossible times are rejected', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  assert.equal((await invoke(l, 'checkpoint', 'a', { attempt, next: 'check', evidence: 'token:abc' })).ok, false);
  assert.equal((await invoke(l, 'checkpoint', 'a', { attempt, next: 'x'.repeat(257) })).ok, false);
  assert.equal((await invoke(l, 'start', 'a', { attempt, instance: 'i', timing: { start: '2026-02-30T00:00:00Z', source: 'host' } })).ok, false);
});

test('cancelled tasks remain visible as terminal diagnostics without becoming runnable', async () => {
  const l = createLedger(store()); await add(l, 'a');
  await invoke(l, 'cancel', 'a', { reason: 'stopped' });
  const status = await l('t', { action: 'status', ...base });
  assert.equal(status.next.find(x => x.id === 'a').diagnostic, 'terminal');
  assert.equal((await invoke(l, 'claim', 'a')).ok, false);
});

test('binding accepts a Windows workspace declaration', async () => {
  const l = createLedger(store());
  const result = await add(l, 'a', { binding: { root: 'D:\\code\\dsh' } });
  assert.equal(result.ok, true); assert.equal(result.item.binding.root, 'D:\\code\\dsh');
});

test('checkpoint permits optional fields to be omitted', async () => {
  const l = createLedger(store()); await add(l, 'a');
  const attempt = (await invoke(l, 'claim', 'a')).item.attempt;
  assert.equal((await invoke(l, 'checkpoint', 'a', { attempt })).ok, true);
});