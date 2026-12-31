import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule } from '../schedule.mjs';

const item = (id, status = 'READY', extra = {}) => ({ project: 'p', goal: 'g', version: 'v', id, status, ...extra });
const state = (items, next, extra = {}) => ({ ok: true, items, next, plans: [], jobs: [], requirements: [], ...extra });
const now = Date.parse('2025-01-01T01:00:00Z');

test('dispatches independent ready and verification despite blockers', () => {
  const a = item('a'), b = item('b', 'RUNNING', { observed: { reason: 'SECRET' } });
  const s = state([a, b, item('c', 'BLOCKED')], [{ ...a, kind: 'ready', reason: 'SECRET' }, { ...b, kind: 'check' }, { ...item('c'), kind: 'blocked' }]);
  const result = schedule(s, { now });
  assert.equal(result.action, 'send');
  assert.deepEqual(result.ready.map(x => x.id), ['a']);
  assert.deepEqual(result.reviewQueue.map(x => x.id), ['b']);
  assert.equal(result.reviewer, 'main');
  assert(!JSON.stringify(result).includes('SECRET'));
});

test('jobs and observed states require independent review', () => {
  const rows = ['notice', 'check', 'failed', 'unknown'].map((status, i) => ({ ...item(String(i), 'RUNNING'), attempt: String(i), bashId: `shell-${i}`, status }));
  const s = state(rows.map((_, i) => item(String(i), 'RUNNING')), [], { jobs: rows });
  const result = schedule(s, { now });
  assert.equal(result.action, 'send');
  assert.deepEqual(result.reviewQueue.map(x => x.id), ['0', '1', '2', '3']);
  assert(result.diagnostics.includes('job_notice'));
  assert(result.diagnostics.includes('job_failed'));
  assert(result.diagnostics.includes('job_unknown'));
  assert.equal(schedule(state([item('x', 'RUNNING', { observed: { reason: 'done' } })], []), { now }).reviewQueue[0].id, 'x');
});

test('running background alone waits; closed and host suppression do not send', () => {
  const s = state([item('a', 'RUNNING')], [], { jobs: [{ ...item('a'), status: 'running' }] });
  assert.equal(schedule(s, { now }).action, 'wait');
  const ready = state([item('a')], [{ ...item('a'), kind: 'ready' }]);
  for (const status of ['generating', 'stopped', 'recovering']) assert.notEqual(schedule(ready, { now, run: { status } }).action, 'send');
  assert.notEqual(schedule({ ...ready, continuity: { action: 'closed' } }, { now }).action, 'send');
});

test('due waits and reconciliation diagnostics produce review work', () => {
  const a = item('a', 'WAITING');
  const result = schedule(state([a, item('b', 'RUNNING')], [
    { ...a, kind: 'waiting', nextCheckAt: '2025-01-01T00:59:00Z' },
    { ...item('b'), kind: 'check', diagnostic: 'orphan_lock' },
    { ...item('c'), kind: 'check', diagnostic: 'missing_receipt' },
  ]), { now });
  assert.equal(result.action, 'send');
  assert.deepEqual(result.reviewQueue.map(x => x.id), ['a', 'b', 'c']);
  assert(result.diagnostics.includes('orphan_lock'));
  assert(result.diagnostics.includes('missing_receipt'));
});

test('progress ignores elapsed time and detects stalled promises', () => {
  const s = state([item('a')], [{ ...item('a'), kind: 'ready' }], { continuity: { timing: { readyWaitMs: 100 } } });
  const first = schedule(s, { now });
  const second = schedule({ ...s, continuity: { timing: { readyWaitMs: 5000 } } }, { now: now + 3600000, previous: { progress: first.progress, promised: true, at: new Date(now).toISOString() } });
  assert.equal(second.progress, first.progress);
  assert(second.diagnostics.includes('stalled'));
  assert(second.diagnostics.includes('promise_unfulfilled'));
  assert.equal(second.action, 'send');
});

test('native host busy, due timestamps, one queue entry per attempt and Chinese work IDs',()=>{
 const task=item('复核','RUNNING',{attempt:'one',observed:{reason:'succeeded'}});
 const s=state([task],[{project:'p',goal:'g',id:task.id,kind:'check'}]);
 const run={state:'running',busy:true,activity:{generating:false,goalRunning:false,sending:0,queuedSteers:0,pendingResumes:0,backgroundShells:1,backgroundTasks:1}};
 const decision=schedule(s,{run,now});assert.equal(decision.action,'send');assert.equal(decision.reviewQueue.length,1);assert.equal(decision.reviewQueue[0].attempt,'one');
 for(const k of ['generating','goalRunning','sending','queuedSteers','pendingResumes'])assert.notEqual(schedule(s,{run:{...run,activity:{...run.activity,[k]:1}}}).action,'send');
 assert.equal(schedule(state([],[{id:'a',kind:'waiting',checkAt:new Date(now+1000).toISOString()}]),{now}).nextCheckAt,new Date(now+1000).toISOString());
 assert.equal(schedule(state([item('a','DONE')],[],{plans:[{project:'p',goal:'g',closed:false}]}),{now}).action,'send');
 assert.equal(schedule(state([item('a','DONE')],[],{plans:[{project:'p',goal:'g',closed:true}]}),{now}).action,'stop');
});