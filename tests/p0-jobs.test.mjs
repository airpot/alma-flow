import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createJobs } from '../jobs.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { reconcileReceipts } from '../receipts.mjs';

function fixture() {
  const attempt = randomUUID(), id = randomUUID(), now = Date.now() + 1000;
  const binding = { host: 'host', root: '/work' };
  const item = { project: 'p', goal: 'g', id: 'i', version: 'v', attempt, role: 'main', instance: 'owner', status: 'RUNNING', binding,
    attempts: [{ attempt, version: 'v', instance: 'owner', trustedBinding: true, binding, startedAt: new Date(now - 10000).toISOString() }] };
  const data = new Map(); let queue = Promise.resolve();
  const store = { get: async (k, d) => structuredClone(data.get(k) ?? d), set: async (k, v) => data.set(k, structuredClone(v)), exclusive(fn) { const p = queue.then(fn); queue = p.catch(() => {}); return p; } };
  const ledger = async () => ({ ok: true, items: [item] });
  const jobs = createJobs(store, ledger);
  const event = { tool: 'Bash', context: { threadId: 'owner' }, args: { description: `flow-attempt=${attempt}`, command: 'ssh host work' } };
  return { jobs, item, event, id, now, data };
}
async function start(f) { await f.jobs.before(f.event, {}); await f.jobs.after({ ...f.event, result: { bash_id: f.id, status: 'running' } }); }

test('BashOutput query error retains the original unresolved ID without timeout', async () => {
  const f = fixture(); await start(f);
  await f.jobs.after({ tool: 'BashOutput', context: f.event.context, args: { bash_id: f.id }, result: { status: 'unknown', queryError: true } });
  const [row] = await f.jobs.list('owner');
  assert.equal(row.bashId, f.id); assert.equal(row.status, 'unknown'); assert.equal(row.timedOut, false); assert.equal(row.finishedAt, null);
});

test('watchdog marks explicit missing and host zero as pending investigation, never failure', async () => {
  for (const options of [{ probeShell: async () => ({ status: 'missing' }) }, { run: { id: 'owner', activity: { backgroundShells: 0 } } }]) {
    const f = fixture(); await start(f);
    const result = await f.jobs.watchdog('owner', { ...options, now: f.now });
    assert.equal((await f.jobs.list('owner'))[0].status, 'unknown');
    assert.equal(result[0].classification, 'investigate');
  }
  const f = fixture(); await start(f);
  const result = await f.jobs.watchdog('owner', { now: f.now });
  assert.equal((await f.jobs.list('owner'))[0].status, 'running');
  assert.equal(result[0].classification, 'unavailable');
});

test('trusted remote terminal requires complete matching binding and cannot replay', async () => {
  const f = fixture(); await start(f);
  const fingerprint = createHash('sha256').update(f.event.args.command).digest('hex');
  const proof = { owner: 'owner', host: 'host', root: '/work', attempt: f.item.attempt, bashId: f.id, commandFingerprint: fingerprint, at: f.now, exitCode: 0 };
  let result = await f.jobs.watchdog('owner', { now: f.now, readRemote: async () => ({ ...proof, host: 'other' }) });
  assert.equal(result[0].classification, 'conflict'); assert.equal((await f.jobs.list('owner'))[0].status, 'running');
  result = await f.jobs.watchdog('owner', { now: f.now, readRemote: async () => proof });
  assert.equal(result[0].classification, 'terminal'); assert.equal((await f.jobs.list('owner'))[0].status, 'check');
  result = await f.jobs.watchdog('owner', { now: f.now, readRemote: async () => proof });
  assert.notEqual(result[0]?.classification, 'terminal');
});


test('older failed history cannot override a newer running observation', async () => {
  const f = fixture(); await start(f);
  const state = f.data.get('jobs:owner');
  state.pending[0].updatedAt = state.pending[0].lastRunningAt = new Date(f.now - 100).toISOString();
  const at = new Date(f.now - 500).toISOString();
  const part = { type: 'tool-BashOutput', state: 'output-available', input: { bash_id: f.id }, output: { bash_id: f.id, running: false, exitCode: 1 } };
  const thread = { id: 'owner', metadata: { activePath: ['m'] }, messages: [{ id: 'm', createdAt: at, message: { role: 'assistant', parts: [part] } }] };
  await reconcileReceipts({ owner: 'owner', thread, ledger: async () => ({ok: true, items: [f.item]}), jobs: f.jobs, now: f.now });
  assert.equal((await f.jobs.list('owner'))[0].status, 'running');
});
test('an unavailable bound shell must be investigated even when another shell is live',async()=>{
 const f=fixture();await start(f);
 await f.jobs.watchdog('owner',{run:{id:'owner',activity:{backgroundShells:1}},probeShell:async()=>({status:'query_error'}),now:f.now});
 const [row]=await f.jobs.list('owner');assert.equal(row.status,'unknown');assert.equal(row.exitCode,null);
});

test('probe exceptions investigate the bound shell without affecting another shell', async () => {
  for (const error of [new Error('network error'), Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })]) {
    const f = fixture(); await start(f);
    const otherId = randomUUID();
    const state = f.data.get('jobs:owner');
    state.pending.push({ ...structuredClone(state.pending[0]), attempt: randomUUID(), bashId: otherId });
    const calls = [];
    const result = await f.jobs.watchdog('owner', { run: { id: 'owner', activity: { backgroundShells: 1 } }, now: f.now, probeShell: async row => { calls.push(row.bashId); throw error; } });
    const rows = await f.jobs.list('owner');
    assert.deepEqual(calls, [f.id]);
    assert.equal(result[0].classification, 'investigate');
    const target = rows.find(row => row.bashId === f.id);
    assert.equal(target.status, 'unknown'); assert.equal(target.exitCode, null);
    assert.equal(target.finishedAt, null); assert.equal(target.timedOut, false);
    assert.equal(rows.find(row => row.bashId === otherId).status, 'running');
  }
});
