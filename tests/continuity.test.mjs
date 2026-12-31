import test from 'node:test';
import assert from 'node:assert/strict';
import { assessContinuity } from '../continuity.mjs';

const item = (id, status = 'DONE', extra = {}) => ({ project: 'p', goal: 'g', id, version: 'v', status, depends: [], ...extra });
const plan = (extra = {}) => ({ project: 'p', goal: 'g', version: 'v', ids: ['a'], closed: true, ...extra });
const state = (items, next = [], extra = {}) => ({ ok: true, items, next, ...extra });

test('closure requires an explicit complete closed plan', () => {
  assert.equal(assessContinuity(state([item('a')])).canClose, false);
  assert.equal(assessContinuity(state([item('a')], [], { plans: [plan()] })).canClose, true);
  const result = assessContinuity(state([item('a')], [], { plans: [plan({ ids: ['a', 'b'] })] }));
  assert.equal(result.canClose, false);
  assert.deepEqual(result.missing, [{ project: 'p', goal: 'g', id: 'b', reason: 'missing_item' }]);
});

test('old unplanned completed goal does not block a planned goal', () => {
  const old = item('old', 'DONE', { goal: 'old' });
  assert.equal(assessContinuity(state([old, item('a')], [], { plans: [plan()] })).canClose, true);
});

test('prioritizes independent ready and verification while preserving local blockers', () => {
  const entries = [item('a', 'BLOCKED'), item('b', 'READY'), item('c', 'RUNNING', { observed: { reason: 'succeeded' } }), item('d', 'PAUSED')];
  const next = [{ ...entries[0], kind: 'blocked' }, { ...entries[1], kind: 'ready' }, { ...entries[2], kind: 'check' }, { ...entries[3], kind: 'blocked' }];
  const result = assessContinuity(state(entries, next, { plans: [plan({ ids: ['a', 'b', 'c', 'd'], closed: false })] }));
  assert.equal(result.action, 'dispatch');
  assert.deepEqual(result.ready.map(x => x.id), ['b']);
  assert.deepEqual(result.verify.map(x => x.id), ['c']);
  assert.deepEqual(result.blocked.map(x => x.id), ['a', 'd']);
});

test('unsigned requirements, in-flight jobs, unresolved cancellations and orphan locks prevent closure', () => {
  for (const extra of [
    { requirements: [{ project: 'p', goal: 'g', id: 'r', status: 'review' }] },
    { jobs: [{ project: 'p', goal: 'g', id: 'a', attempt: '1', bashId: 'b', status: 'running' }] },
  ]) assert.equal(assessContinuity(state([item('a')], [], { plans: [plan()], ...extra })).canClose, false);
  assert.equal(assessContinuity(state([item('a', 'CANCELLED', { needsCheck: true })], [], { plans: [plan()] })).canClose, false);
  assert.equal(assessContinuity(state([item('a')], [{ project: 'p', goal: 'g', id: 'a', kind: 'check', diagnostic: 'orphan_lock' }], { plans: [plan()] })).canClose, false);
});

test('completed product owner needs a successor or declared terminal', () => {
  const owner = item('a', 'DONE', { role: 'product-leader' });
  assert.equal(assessContinuity(state([owner], [], { plans: [plan()] })).canClose, false);
  assert.equal(assessContinuity(state([owner], [], { plans: [plan({ terminalIds: ['a'] })] })).canClose, true);
});

test('timing only uses recorded timestamps and trusted actual retry times', () => {
  const a = item('a', 'READY', { readyAt: '2025-01-01T00:00:00Z', attempts: [] });
  const result = assessContinuity(state([a], [{ project: 'p', goal: 'g', id: 'a', kind: 'ready' }], { plans: [plan({ closed: false })] }), Date.parse('2025-01-01T00:00:10Z'));
  assert.equal(result.timing.readyWaitMs, 10000);
  assert.equal(result.timing.waitingMs, null);
  assert.equal(result.timing.reworkMs, null);
  assert.equal(result.timing.retries, 0);
});

test('outputs never include command text or untrusted reason', () => {
  const a = item('a', 'READY', { next: 'secret command', reason: 'secret command' });
  const output = assessContinuity(state([a], [{ project: 'p', goal: 'g', id: 'a', kind: 'ready', action: 'secret command', reason: 'secret command' }], { plans: [plan({ closed: false })] }));
  assert.equal(JSON.stringify(output).includes('secret command'), false);
});
