import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJobs } from '../jobs.mjs';

const attempt = crypto.randomUUID();
const item = { project: 'p', goal: 'g', id: 'i', version: 'v1', attempt, role: 'main', instance: 'owner', status: 'RUNNING' };
function fixture() {
  const data = new Map(); let queue = Promise.resolve(); let current = [item];
  const store = {
    get: async (k, d) => structuredClone(data.get(k) ?? d),
    set: async (k, v) => data.set(k, structuredClone(v)),
    exclusive(fn) { const next = queue.then(fn); queue = next.catch(() => {}); return next; }
  };
  const ledger = async (owner, args) => ({ ok: true, items: owner === 'owner' && args.action === 'status' ? current : [] });
  const jobs = createJobs(store, ledger);
  const bash = { tool: 'Bash', context: { threadId: 'owner', sessionId: 'main' }, args: { description: `flow-attempt=${attempt}\nPRIVATE`, command: 'PRIVATE' } };
  const output = { tool: 'BashOutput', context: bash.context, args: { bash_id: 'shell-1' }, result: { bash_id: 'shell-1', status: 'completed', exitCode: 0, output: 'PRIVATE' } };
  return { jobs, data, bash, output, setItems: v => { current = v; } };
}

test('标记任务原子防重，后台回执只保存脱敏元数据', async () => {
  const f = fixture(); const outs = [{}, {}];
  await Promise.all(outs.map(out => f.jobs.before(f.bash, out)));
  assert.equal(outs.filter(out => out.cancel).length, 1);
  await f.jobs.after({ ...f.bash, result: { bash_id: 'shell-1', status: 'running', output: 'PRIVATE' } });
  const rows = await f.jobs.list('owner');
  assert.equal(rows.length, 1); assert.equal(rows[0].bashId, 'shell-1'); assert.equal(rows[0].status, 'running');
  assert(!JSON.stringify([...f.data]).includes('PRIVATE'));
});

test('未标记请求不拦截，非法上下文和失效台账拒绝启动', async () => {
  const f = fixture(); const plain = structuredClone(f.bash); plain.args.description = 'ordinary';
  const out = {}; await f.jobs.before(plain, out); assert.equal(out.cancel, undefined);
  for (const change of [x => x.context.sessionId = 'subagent:x', x => x.context.threadId = 'other', x => x.args.description = 'flow-attempt=bad']) {
    const bad = structuredClone(f.bash); change(bad); const denied = {}; await f.jobs.before(bad, denied); assert.equal(denied.cancel, true);
  }
  f.setItems([{ ...item, status: 'PAUSED' }]); const denied = {}; await f.jobs.before(f.bash, denied); assert.equal(denied.cancel, true);
  assert.deepEqual(await f.jobs.list('owner'), []);
});

test('仅同线程同原始 bash id 回收；终态去重、核实按版本目标匹配', async () => {
  const f = fixture(); await f.jobs.before(f.bash, {});
  await f.jobs.after({ ...f.bash, result: { bashId: 'shell-1', background: true } });
  assert.equal((await f.jobs.ack('owner', { ...item, bashId: 'shell-1', evidence: 'checked' })).ok, false);
  await f.jobs.after({ ...f.output, context: { threadId: 'other' } });
  await f.jobs.after({ ...f.output, result: { ...f.output.result, bash_id: 'other' } });
  assert.equal((await f.jobs.list('owner'))[0].status, 'running');
  await Promise.all([f.jobs.after(f.output), f.jobs.after(f.output)]);
  const row = (await f.jobs.list('owner'))[0]; assert.equal(row.status, 'check'); assert.equal(row.exitCode, 0);
  await f.jobs.after({ ...f.output, result: { ...f.output.result, status: 'running' } });
  assert.deepEqual((await f.jobs.list('owner'))[0], row);
  assert.equal((await f.jobs.ack('owner', { ...item, version: 'v2', bashId: 'shell-1', evidence: 'checked' })).ok, false);
  assert.equal((await f.jobs.ack('owner', { ...item, bashId: 'shell-1', evidence: 'checked' })).ok, true);
  assert.deepEqual(await f.jobs.list('owner'), []);
  await f.jobs.after(f.output); assert.deepEqual(await f.jobs.list('owner'), []);
});

test('超时不是成功，迟到回执不能跨版本更新', async () => {
  const f = fixture(); await f.jobs.before(f.bash, {});
  await f.jobs.after({ ...f.bash, result: { bash_id: 'shell-1', status: 'running' } });
  f.setItems([{ ...item, version: 'v2' }]); await f.jobs.after(f.output);
  assert.equal((await f.jobs.list('owner'))[0].status, 'running');
  f.setItems([item]); await f.jobs.after({ ...f.output, result: { ...f.output.result, timedOut: true } });
  const row = (await f.jobs.list('owner'))[0]; assert.equal(row.status, 'unknown'); assert.equal(row.timedOut, true);
});
