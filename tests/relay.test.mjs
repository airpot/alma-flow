import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLedger } from '../ledger.mjs';
import { recoverOutput } from '../relay.mjs';

const base = { project: 'p', goal: 'g', id: 'a', version: 'v1' };
async function fixture() {
  const data = new Map();
  const ledger = createLedger({ get: (k, d) => data.get(k) ?? d, set: (k, v) => data.set(k, structuredClone(v)) });
  const call = (action, extra = {}) => ledger('owner', { ...base, action, ...extra });
  assert((await call('add', { role: 'developer', stage: 'work', next: 'review', authorization: 'yes', resource: 'r' })).ok);
  const attempt = (await call('claim')).item.attempt;
  assert((await call('dispatch', { attempt, role: 'developer' })).ok);
  assert((await call('start', { attempt, instance: 'task-1' })).ok);
  const event = { tool: 'TaskOutput', context: { threadId: 'owner', sessionId: 'main' }, args: { task_id: 'task-1' }, result: { task_id: 'task-1', status: 'completed', output: 'PRIVATE', error: 'PRIVATE', createdAt: '2020-01-01', updatedAt: '2020-01-02' } };
  return { ledger, call, attempt, event, data };
}

test('完成和失败回执仅记录观察，保留状态和锁，不保存正文', async () => {
  for (const status of ['completed', 'failed']) {
    const f = await fixture(); f.event.result.status = status;
    assert.deepEqual(await recoverOutput(f.event, f.ledger), { ok: true, marked: true });
    const state = await f.call('status'); const item = state.items[0];
    assert.equal(item.status, 'RUNNING'); assert.equal(item.holdsResource, true);
    assert.equal(item.observed.reason, status === 'completed' ? 'succeeded' : 'failed');
    assert.equal(state.next[0].kind, 'check');
    assert(!JSON.stringify([...f.data]).includes('PRIVATE'));
    assert.equal(item.attempts[0].actualStart, null); assert.equal(item.attempts[0].actualEnd, null);
    const before = JSON.stringify([...f.data]);
    assert.deepEqual(await recoverOutput(f.event, f.ledger), { ok: true, marked: false });
    assert.equal(JSON.stringify([...f.data]), before);
  }
});

test('拒绝不可信上下文、非最终状态及明确身份错配', async () => {
  const variants = [
    e => { e.tool = 'Task'; }, e => { delete e.context.threadId; },
    e => { e.context.threadId = 'cli'; }, e => { e.context.sessionId = 'subagent:x'; },
    e => { e.context.threadId = 'other'; }, e => { e.args.task_id = 'other'; },
    e => { e.result.task_id = 'other'; }, e => { delete e.result.task_id; },
    ...['running', 'not_found', 'unknown'].map(status => e => { e.result.status = status; }),
    ...[{ threadId: 'other' }, { parentThreadId: 'other' }, { parent: { threadId: 'other' } },
      { agent_id: 'operator' }, { agentId: 'operator' }, { role: 'operator' },
      { parent: { agent_id: 'operator' } }, { attempt: 'old' }, { version: 'old' }]
      .map(fields => e => Object.assign(e.result, fields))
  ];
  for (const change of variants) {
    const f = await fixture(); change(f.event);
    const before = JSON.stringify([...f.data]);
    assert.equal((await recoverOutput(f.event, f.ledger)).marked, false);
    assert.equal(JSON.stringify([...f.data]), before);
  }
});

test('暂停、未知或版本失效后不补记', async () => {
  for (const [action, extra] of [
    ['pause', { reason: 'pause' }],
    ['unknown', { reason: 'unknown', next: 'check' }],
    ['revise', { version: 'v2', reason: 'changed', next: 'review' }]
  ]) {
    const f = await fixture(); assert((await f.call(action, { attempt: f.attempt, ...extra })).ok);
    const before = JSON.stringify([...f.data]);
    assert.equal((await recoverOutput(f.event, f.ledger)).marked, false);
    assert.equal(JSON.stringify([...f.data]), before);
  }
});

test('复用实例和多个运行项均不能误记', async () => {
  for (const duplicate of [false, true]) {
    const f = await fixture();
    if (!duplicate) {
      assert((await f.call('done', { attempt: f.attempt, evidence: 'checked' })).ok);
      assert((await f.call('revise', { version: 'v2', reason: 'new', next: 'review' })).ok);
      assert((await f.call('authorize', { version: 'v2', authorization: 'yes' })).ok);
      const attempt = (await f.call('claim', { version: 'v2' })).item.attempt;
      assert((await f.call('start', { version: 'v2', attempt, instance: 'task-1' })).ok);
    } else {
      assert((await f.call('add', { id: 'b', role: 'developer', stage: 'work', next: 'review', authorization: 'yes' })).ok);
      const attempt = (await f.call('claim', { id: 'b' })).item.attempt;
      assert((await f.call('start', { id: 'b', attempt, instance: 'task-1' })).ok);
    }
    const before = JSON.stringify([...f.data]);
    assert.equal((await recoverOutput(f.event, f.ledger)).marked, false);
    assert.equal(JSON.stringify([...f.data]), before);
  }
});


test('显式身份匹配及并发重复回收只标记一次', async () => {
  const f = await fixture();
  Object.assign(f.event.result, { threadId: 'owner', parentThreadId: 'owner', parent: { threadId: 'owner', agent_id: 'developer' }, agentId: 'developer', role: 'developer', attempt: f.attempt, version: 'v1', instance: 'task-1', project: 'p', goal: 'g', id: 'a' });
  const results = await Promise.all([recoverOutput(f.event, f.ledger), recoverOutput(f.event, f.ledger)]);
  assert.equal(results.filter(r => r.ok && r.marked).length, 1);
  assert.equal((await f.call('status')).items[0].observed.attempt, f.attempt);
});

test('台账错误时失败关闭，且不触碰正文', async () => {
  const f = await fixture();
  Object.defineProperty(f.event.result, 'output', { get() { throw new Error('must not read'); } });
  Object.defineProperty(f.event.result, 'error', { get() { throw new Error('must not read'); } });
  assert.deepEqual(await recoverOutput(f.event, async () => { throw new Error('unavailable'); }), { ok: false, marked: false });
  assert.deepEqual(await recoverOutput(f.event, f.ledger), { ok: true, marked: true });
});