import test from 'node:test';
import assert from 'node:assert/strict';
import * as ledgerModule from '../ledger.mjs';

function setup() {
  const data = new Map();
  const store = { async get(k, d) { return structuredClone(data.has(k) ? data.get(k) : d); }, async set(k, v) { data.set(k, structuredClone(v)); } };
  const ledger = ledgerModule.createLedger(store, { strict: true });
  const call = (action, id, extra = {}) => ledger('thread', { project: 'p', goal: 'g', version: 'v1', action, id, ...extra });
  return { call };
}
async function add(call, id, role, extra = {}) {
  assert.equal((await call('add', id, { role, stage: 'work', next: 'continue', authorization: 'approved', ...extra })).ok, true);
}
async function start(call, id, role) {
  const c = await call('claim', id); assert.equal(c.ok, true);
  const attempt = c.item.attempt;
  assert.equal((await call('dispatch', id, { attempt, role })).ok, true);
  assert.equal((await call('start', id, { attempt, instance: `instance-${id}`, trustedTask: true })).ok, true);
  return attempt;
}
async function observe(call, id, attempt) {
  assert.equal((await call('observe', id, { attempt, instance: `instance-${id}`, reason: 'succeeded' })).ok, true);
}
async function done(call, id, attempt) {
  assert.equal((await call('done', id, { attempt, evidence: 'result' })).ok, true);
}
const route = (call, attempt, decision, extra = {}) => call('routeDesign', 'design', { attempt, decision, evidence: 'routing evidence', authorization: 'approved', ...extra });

test('design receipt needs review, then an implementation successor before close', async () => {
  const { call } = setup(); await add(call, 'design', 'product-designer');
  assert.equal((await call('plan', undefined, { ids: ['design'], authorization: 'approved' })).ok, true);
  const attempt = await start(call, 'design', 'product-designer'); await observe(call, 'design', attempt);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'design_review');
  assert.equal((await call('done','design',{attempt,evidence:'checked'})).code,'route_required');
  assert.equal((await call('status')).transitions[0].kind,'required');
  const close = await call('close', undefined, { evidence: 'final' });
  assert.equal(close.ok, false); assert.ok(close.continuity.missing.some(x => x.id === 'design'));
});

test('blocked routing stays blocked and can be linked to a planned developer', async () => {
  const { call } = setup(); await add(call, 'design', 'designer');
  const attempt = await start(call, 'design', 'designer'); await observe(call, 'design', attempt);
  await add(call, 'dev', 'developer');
  await call('plan', undefined, { ids: ['design', 'dev'], terminalIds:['dev'], authorization: 'approved' });
  assert.equal((await route(call, attempt, 'blocked', { reason: 'waiting', next: 'review', role: 'main', checkAt: '2030-01-01T00:00:00Z' })).ok, true);
  await done(call,'design',attempt);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'blocked');
  assert.equal((await route(call, attempt, 'link', { sourceId: 'dev' })).ok, true);
  let q = ledgerModule.designQueue(await call('status'))[0]; assert.equal(q.kind, 'ready'); assert.equal(q.successorId, 'dev');
  const devAttempt = await start(call, 'dev', 'developer');
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'inflight');
  await observe(call, 'dev', devAttempt); await done(call, 'dev', devAttempt);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'implemented');
});

test('routing rejects stale, unsafe, unauthorized and non-developer targets', async () => {
  const { call } = setup(); await add(call, 'design', 'designer'); const attempt = await start(call, 'design', 'designer'); await observe(call, 'design', attempt);
  await add(call, 'other', 'researcher'); await add(call, 'dev', 'developer', { authorization: '' });
  await call('plan', undefined, { ids: ['design', 'other', 'dev'], authorization: 'approved' });
  for (const extra of [{ sourceId: 'other' }, { sourceId: 'dev' }, { sourceId: 'missing' }, { sourceId: 'other', evidence: 'secret=abc' }, { sourceId: 'other', attempt: 'old' }]) assert.equal((await route(call, attempt, 'link', extra)).ok, false);
  assert.equal((await route(call, attempt, 'blocked', { reason: 'waiting', next: 'check', role: 'invalid', checkAt: '2030-01-01T00:00:00Z' })).ok, false);
  assert.equal((await route(call, attempt, 'terminal')).ok, false);
});


test('explicit dependency qualifies and terminal requires design-only scope', async () => {
  const { call } = setup(); await add(call, 'design', 'designer'); await add(call, 'dev', 'developer', { depends: ['design'] });
  await call('plan', undefined, { ids: ['design', 'dev'], terminalIds:['dev'], authorization: 'approved' });
  const attempt = await start(call, 'design', 'designer'); await observe(call, 'design', attempt); await done(call, 'design', attempt);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'ready');
  assert.equal((await route(call, attempt, 'terminal', { scope: 'design-only' })).ok, true);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'ready');
  assert.equal((await call('cancel', 'dev', { reason: 'not required' })).ok, true);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'terminal');
  assert.equal((await call('close', undefined, { evidence: 'final' })).ok, true);
});

test('an old completed developer cannot be linked to a later design', async () => {
  const { call } = setup(); await add(call, 'dev', 'developer');
  const d = await start(call, 'dev', 'developer'); await observe(call, 'dev', d); await call('plan',undefined,{ids:['dev'],terminalIds:['dev'],authorization:'test'});await done(call, 'dev', d);
  await new Promise(resolve => setTimeout(resolve, 5));
  await add(call, 'design', 'designer'); const a = await start(call, 'design', 'designer'); await observe(call, 'design', a);
  await call('plan', undefined, { ids: ['design', 'dev'], terminalIds:['dev'], authorization: 'approved' });
  assert.equal((await route(call, a, 'link', { sourceId: 'dev' })).ok, false);
  assert.equal((await call('done','design',{attempt:a,evidence:'result'})).code,'route_required');
});

test('explicit terminal list cannot bypass actual blocked work', async () => {
  const { call } = setup(); await add(call, 'design', 'designer'); const a = await start(call, 'design', 'designer'); await observe(call, 'design', a);
  await call('plan', undefined, { ids: ['design'], terminalIds: ['design'], authorization: 'approved' });
  assert.equal((await call('done','design',{attempt:a,evidence:'result'})).code,'route_required');
  assert((await route(call,a,'terminal',{scope:'design-only'})).ok);
  await done(call,'design',a);
  assert.equal(ledgerModule.designQueue(await call('status'))[0].kind, 'terminal');
  assert.equal((await route(call, a, 'blocked', { reason: 'waiting', next: 'review', role: 'main', checkAt: '2030-01-01T00:00:00Z' })).ok, true);
  assert.equal((await call('close', undefined, { evidence: 'final' })).ok, false);
});

test('a forged completed developer without a trusted execution cannot implement a design', () => {
  const t = '2030-01-01T00:00:00Z';
  const design = { project: 'p', goal: 'g', id: 'design', role: 'designer', version: 'v1', status: 'DONE', attempt: 'a', instance: 'i', evidence: 'result', attempts: [{ attempt: 'a', version: 'v1', instance: 'i', trustedBinding: true, dispatchedAt: t, startedAt: t, completedAt: t, evidence: 'result' }] };
  const dev = { project: 'p', goal: 'g', id: 'dev', role: 'developer', version: 'v1', status: 'DONE', authorization: 'approved', depends: ['design'], attempts: [] };
  const plan = { project: 'p', goal: 'g', version: 'v1', ids: ['design', 'dev'], terminalIds: [] };
  assert.equal(ledgerModule.designQueue({ items: [design, dev], plans: [plan] })[0].kind, 'need_developer');
});