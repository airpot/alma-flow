import test from 'node:test';
import assert from 'node:assert/strict';
import { projectSnapshot } from '../metrics.mjs';

const now = Date.parse('2026-01-01T02:00:00.000Z');
const time = minutes => new Date(now + minutes * 60000).toISOString();
const task = (id, status, extra = {}) => ({ id, project: 'p', goal: 'g', role: 'dev', stage: 'build', status, version: 'v1', updatedAt: time(-10), attempts: [], ...extra });

test('empty status has a stable, zero snapshot', () => {
  const out = projectSnapshot({ ok: true, items: [], next: [] }, { now });
  assert.equal(out.ok, true);
  assert.deepEqual(out.snapshot.rows, []);
  assert.equal(out.snapshot.stats.total, 0);
  assert.equal(out.snapshot.stats.peak, 0);
  assert.equal(out.snapshot.stats.cost, null);
});

test('keeps terminal tasks and classifies checks outside running', () => {
  const items = [task('done', 'DONE'), task('cancel', 'CANCELLED'), task('run', 'RUNNING'), task('check', 'UNKNOWN'), task('wait', 'WAITING', { checkAt: time(5) })];
  const out = projectSnapshot({ ok: true, items, next: [{ project: 'p', goal: 'g', id: 'run', kind: 'inflight' }, { project: 'p', goal: 'g', id: 'check', kind: 'check' }, { project: 'p', goal: 'g', id: 'wait', kind: 'waiting' }] }, { now });
  assert.equal(out.snapshot.rows.length, 5);
  assert.deepEqual([out.snapshot.stats.done, out.snapshot.stats.cancelled, out.snapshot.stats.running, out.snapshot.stats.check, out.snapshot.stats.waiting], [1, 1, 1, 1, 1]);
});

test('deduplicates unordered advice and never attributes old instance timing to retry', () => {
  const attempts = [{ attempt: 'a', version: 'v1', instance: 'i', claimedAt: time(-100), actualStart: time(-90), actualEnd: time(-80) }, { attempt: 'b', version: 'v1', instance: 'i', claimedAt: time(-10), actualStart: null, actualEnd: null }];
  const item = task('x', 'RUNNING', { attempt: 'b', instance: 'i', attempts });
  const advice = { project: 'p', goal: 'g', id: 'x', kind: 'inflight' };
  const out = projectSnapshot({ ok: true, items: [item, item], next: [advice, advice] }, { now, instances: [{ id: 'i', state: 'running', startedAt: time(-90), updatedAt: time(-1), elapsedMs: 6000000 }] });
  assert.equal(out.snapshot.stats.total, 1);
  assert.equal(out.snapshot.stats.retries, 1);
  assert.equal(out.snapshot.rows[0].attempts[1].actualStart, null);
  assert.equal(out.snapshot.stats.peak, 1);
});

test('missing instance metadata is not evidence of loss; explicit not_found is', () => {
  const item = task('x', 'RUNNING', { instance: 'i' });
  const input = { ok: true, items: [item], next: [] };
  assert.notEqual(projectSnapshot(input, { now, instances: [] }).snapshot.rows[0].diagnosis, 'not_found');
  assert.equal(projectSnapshot(input, { now, instances: [{ id: 'i', state: 'not_found' }] }).snapshot.rows[0].diagnosis, 'not_found');
});

test('respects explicit check time and thresholds without changing task status', () => {
  const items = [task('late', 'RUNNING', { updatedAt: time(-31) }), task('test', 'RUNNING', { stage: 'full test', updatedAt: time(-40) }), task('scheduled', 'RUNNING', { updatedAt: time(-80), checkAt: time(1) })];
  const rows = projectSnapshot({ ok: true, items, next: [] }, { now }).snapshot.rows;
  assert.equal(rows.find(x => x.id === 'late').diagnosis, 'stalled');
  assert.equal(rows.find(x => x.id === 'test').diagnosis, null);
  assert.equal(rows.find(x => x.id === 'scheduled').diagnosis, null);
  assert.equal(rows[0].status, 'RUNNING');
});

test('does not expose credentials or internal objects', () => {
  const fixture = 'sample-' + String(Math.random());
  const item = task('x', 'DONE', { authorization: fixture, evidence: 'token=' + fixture, reason: { secret: fixture }, next: 'https://example.com/?' + new URLSearchParams({token:fixture}), attempts: [{ version: 'v1', evidence: 'secret=' + fixture, binding: { private: fixture } }] });
  const out = projectSnapshot({ ok: true, items: [item], next: [] }, { now });
  assert(!JSON.stringify(out).includes(fixture));
  assert.doesNotMatch(JSON.stringify(out), /authorization|binding/);
});


test('accepts an actual ledger status response without changing it', async () => {
  const { createLedger } = await import('../ledger.mjs');
  const data = new Map();
  const ledger = createLedger({ get: (key, fallback) => data.has(key) ? data.get(key) : fallback, set: (key, value) => data.set(key, value) });
  await ledger('thread', { action: 'add', project: 'p', goal: 'g', id: 't', role: 'dev', stage: 'build', next: 'work', version: 'v1', authorization: 'approved' });
  const status = await ledger('thread', { action: 'status' });
  const original = JSON.stringify(status);
  const out = projectSnapshot(status, { now });
  assert.equal(out.snapshot.rows[0].id, 't');
  assert.equal(out.snapshot.stats.ready, 1);
  assert.equal(JSON.stringify(status), original);
});

test('orders interval endpoints correctly and calculates the median wait', () => {
  const attempts = [
    { attempt: 'a', readyAt: time(-20), claimedAt: time(-10), actualStart: time(-9), actualEnd: time(-5) },
    { attempt: 'b', readyAt: time(-10), claimedAt: time(-6), actualStart: time(-7), actualEnd: time(-3) },
    { attempt: 'c', readyAt: time(-7), claimedAt: time(-5), actualStart: time(-3), actualEnd: time(-1) },
  ];
  const { snapshot } = projectSnapshot({ ok: true, items: [task('x', 'DONE', { attempts })], next: [] }, { now });
  assert.equal(snapshot.stats.peak, 2);
  assert.equal(snapshot.stats.medianWaitMs, 4 * 60000);
});