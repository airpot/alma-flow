import test from 'node:test';
import assert from 'node:assert/strict';
import { createLedger } from '../ledger.mjs';
import { createTransfer } from '../transfer.mjs';

function setup() {
  const data = new Map();
  const store = { async get(k, d) { return structuredClone(data.has(k) ? data.get(k) : d); }, async set(k, v) { data.set(k, structuredClone(v)); }, async exclusive(fn) { return fn(); } };
  return { data, store, ledger: createLedger(store) };
}
const base = { project: 'p', goal: 'g', version: 'v1' };
const call = (l, action, id, extra = {}, thread = 't') => l(thread, { ...base, action, id, ...extra });
const add = (l, id, extra = {}) => call(l, 'add', id, { role: 'developer', stage: 'implement', next: 'work', authorization: 'approved', ...extra });
const requirement = (l, extra = {}) => call(l, 'requirement', 'r', { title: '需求', criteria: '结果可用', depends: ['dev'], authorization: 'approved', ...extra });
async function complete(l, id, extra = {}) {
  const claim = await call(l, 'claim', id, extra); assert.equal(claim.ok, true);
  const attempt = claim.item.attempt;
  assert.equal((await call(l, 'start', id, { ...extra, attempt, instance: `instance-${id}` })).ok, true);
  assert.equal((await call(l, 'done', id, { ...extra, attempt, evidence: `evidence-${id}` })).ok, true);
  return attempt;
}
const sign = (l, attempt, extra = {}) => call(l, 'signoff', 'r', { qaId: 'qa', attempt, evidence: 'acceptance-ref', authorization: 'approved', ...extra });

test('registration is scoped, idempotent and never silently overwrites a version', async () => {
  const { ledger: l } = setup(); await add(l, 'dev');
  const first = await requirement(l); assert.equal(first.ok, true); assert.equal(first.requirement.status, 'pending');
  assert.equal((await requirement(l)).ok, true);
  assert.equal((await requirement(l, { title: 'changed' })).ok, false);
  assert.equal((await requirement(l, { version: 'v2' })).ok, false);
  assert.equal((await requirement(l, { version: 'v2', previousVersion: 'v1' })).ok, true);
  assert.equal((await requirement(l, { version: 'v1', previousVersion: 'v2' })).ok, false);
  await add(l, 'dev', { goal: 'g2' }); assert.equal((await requirement(l, { goal: 'g2' })).ok, true);
  const s = await l('t', { action: 'status' }); assert.equal(s.items.length, 2); assert.equal(s.requirements.length, 2);
  assert.equal((await l('other', { action: 'status' })).requirements?.length || 0, 0);
  assert.equal((await l('t', { action: 'status', project: 'p', goal: 'g2' })).requirements.length, 1);
});

test('only independent real QA signoff accepts; revised evidence becomes stale', async () => {
  const { ledger: l } = setup(); await add(l, 'dev'); await add(l, 'qa', { role: 'qa-delivery', stage: 'acceptance' });
  await requirement(l);
  assert.equal((await sign(l, 'fake')).ok, false);
  await complete(l, 'dev');
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'review');
  const attempt = await complete(l, 'qa');
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'review');
  assert.equal((await sign(l, 'fake')).ok, false);
  assert.equal((await sign(l, attempt)).requirement.status, 'accepted');
  assert.equal((await sign(l, attempt)).ok, true);
  await call(l, 'revise', 'dev', { version: 'v2', reason: 'change', next: 'work' });
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'stale');
});

test('empty dependencies, blocked work and review-only QA cannot pass', async () => {
  const { ledger: l } = setup(); await add(l, 'dev'); await add(l, 'qa', { role: 'qa-delivery', stage: 'review' });
  await requirement(l, { depends: [] }); const attempt = await complete(l, 'qa');
  assert.equal((await sign(l, attempt)).ok, false);
  await requirement(l, { version: 'v2', previousVersion: 'v1', depends: ['dev'] });
  assert.equal((await sign(l, attempt, { version: 'v2' })).ok, false);
  const c = await call(l, 'claim', 'dev'); await call(l, 'block', 'dev', { attempt: c.item.attempt, reason: 'blocked', next: 'check' });
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'stale');
});

test('rejects unsafe fields and requirement dependencies that do not exist', async () => {
  const { ledger: l } = setup(); await add(l, 'dev');
  assert.equal((await requirement(l, { criteria: 'secret=abc' })).ok, false);
  assert.equal((await requirement(l, { depends: ['missing'] })).ok, false);
  assert.equal((await requirement(l, { authorization: 'Bearer abc' })).ok, false);
});

test('transfer preserves requirements without adding task counts', async () => {
  const { store, ledger: l } = setup(); await add(l, 'dev'); await requirement(l);
  const transfer = createTransfer(store, { verify: async () => true });
  const fields = { project: 'p', goal: 'g', version: 'v1', authorization: 'approved', evidence: 'transfer' };
  const offer = await transfer('t', { action: 'offer', ...fields, targetThread: 'u' }); assert.equal(offer.ok, true);
  assert.equal((await transfer('u', { action: 'accept', ...fields, offerId: offer.offerId })).ok, true);
  const s = await l('u', { action: 'status', ...base }); assert.equal(s.items.length, 1); assert.equal(s.requirements.length, 1);
  assert.equal((await l('t', { action: 'status' })).requirements?.length || 0, 0);
});

test('read revalidates invalidated completed work even if its receipt is unchanged', async () => {
  const { data, ledger: l } = setup(); await add(l, 'dev'); await add(l, 'qa', { role: 'qa-delivery', stage: 'acceptance' });
  await requirement(l); await complete(l, 'dev'); const attempt = await complete(l, 'qa');
  assert.equal((await sign(l, attempt)).requirement.status, 'accepted');
  const state = data.get('alma-flow-v2:thread:t'); state.groups[0].items.find(x => x.id === 'dev').attemptInvalidated = true;
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'stale');
});

test('review stage and dependent QA are rejected even with completed work', async () => {
  const { ledger: l } = setup(); await add(l, 'dev'); await add(l, 'qa', { role: 'qa-delivery', stage: 'review' });
  await requirement(l); await complete(l, 'dev'); const attempt = await complete(l, 'qa');
  assert.equal((await sign(l, attempt)).ok, false);
  await requirement(l, { id: 'r2', depends: ['qa'] });
  assert.equal((await sign(l, attempt, { id: 'r2' })).ok, false);
});

test('same-version blocked required task shows blocked', async () => {
  const { ledger: l } = setup(); await add(l, 'dev'); await requirement(l);
  const c = await call(l, 'claim', 'dev'); await call(l, 'block', 'dev', { attempt: c.item.attempt, reason: 'blocked', next: 'check' });
  assert.equal((await l('t', { action: 'status', ...base })).requirements[0].status, 'blocked');
});


test('验收时间早于必需任务完成或复用实施实例，均不可签收',async()=>{
  const {data,ledger:l}=setup();await add(l,'dev');await add(l,'qa',{role:'qa-delivery',stage:'验收'});
  await requirement(l);await complete(l,'dev');const a=await complete(l,'qa');
  const [dev,qa]=data.get('alma-flow-v2:thread:t').groups[0].items;
  const record=qa.attempts[0],end=record.completedAt;record.completedAt='2020-01-01T00:00:00.000Z';
  assert.equal((await sign(l,a)).ok,false);record.completedAt=end;
  qa.instance=record.instance=dev.instance;assert.equal((await sign(l,a)).ok,false);
});
test('短验收条件可用中文标点，候选验收和实装签收保留实际证据',async()=>{
  for(const stage of ['候选验收','实装签收']){
    const {ledger:l}=setup();await add(l,'dev');await add(l,'qa',{role:'qa-delivery',stage});
    assert.ok((await requirement(l,{criteria:'打开「开发进度」，显示当前项目。'})).ok);
    await complete(l,'dev');const attempt=await complete(l,'qa');assert.equal((await sign(l,attempt)).requirement.status,'accepted');
  }
});