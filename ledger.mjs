import { createHash, randomUUID } from 'node:crypto';
import {portfolio} from './portfolio.mjs?v=2.6.0';

/*
 * createLedger(store)(threadId, input) -> JSON response.
 * store.get(key, defaultValue) and store.set(key, value) may be asynchronous.
 * input is flat: action, project, goal, id, role, stage, next, version,
 * depends (task IDs), resource (one exclusive resource name), attempt,
 * instance, evidence, reason, checkAt, authorization.
 * version is an opaque composite of requirement/design/acceptance/candidate.
 * Status returns items and next [{project,goal,id,kind,action,reason}].
 * claim returns a persisted random attempt; start requires instance; done requires
 * evidence. Pass the current version and attempt with every execution event.
 * reconcile reason: not_started, running, done, or failed; evidence is mandatory.
 * revise applies only to the specified item. resume requires explicit authorization.
 * add records authorization; authorize updates it without resuming a task.
 * claim requires recorded authorization. External authority must be rechecked by caller.
 * unlock requires current version, reason and evidence; only clears this task's
 * orphan lock after its item no longer holds it. Caller must verify reality.
 * Lock reservation and task record use separate durable writes; failures can
 * leave an orphan lock, which fails closed until explicitly unlocked.
 * revise invalidates downstream acceptance; callers must revise affected task versions.
 * A stale completed attempt can be reconciled as ended but needs a new attempt.
 * Timestamps are UTC observations, not proof of external execution. No commands run.
 * Optional store.exclusive(run) wraps each operation; its implementation owns
 * cross-process coordination. The store must durably replace each value on set.
 */
const ownersKey = 'alma-flow-v2:owners';
const locksKey = 'alma-flow-v2:locks';
const lockKey = (project, resource) => JSON.stringify([project, resource]);
const threadKey = id => `alma-flow-v2:thread:${encodeURIComponent(id)}`;
let queue = Promise.resolve();
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const active = new Set(['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING', 'UNKNOWN']);
const validTime = x => {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(x) || !Number.isFinite(Date.parse(x))) return false;
  const [year, month, day] = x.slice(0, 10).split('-').map(Number);
  const date = new Date(0); date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
const shortRef = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 256 && /^[\p{L}\p{N} ._:\\/@#-]+$/u.test(x) && !/\b(?:token|pass\x77ord|secret|authorization)\s*[:=]/i.test(x);
const terminal = new Set(['DONE', 'CANCELLED']);
const clone = x => JSON.parse(JSON.stringify(x));
const fail = error => ({ ok: false, error });
const key = (project, goal) => JSON.stringify([project, goal]);

const safeRequirementText = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256 &&
  /^[\p{L}\p{N} ._:\\/@#，。；、（）：！？「」《》()%+-]+$/u.test(value) &&
  !/(?:\b(?:token|pass\x77ord|secret|authorization|api[ _-]?key|bearer)\b|\bsk[-_]|\bghp_|\bgithub_pat_|[A-Za-z0-9_-]{40,})/i.test(value);
function requirementSnapshot(group, req, qa) {
  const evidence = [...req.depends.map(id => group.items.find(x => x.id === id)), qa].map(x => {
    const a = x.attempts.find(record => record.attempt === x.attempt);
    return [x.id,x.version,x.role,x.stage,x.attempt,x.instance,x.evidence,a.startedAt,a.completedAt];
  });
  return createHash('sha256').update(JSON.stringify([req.id,req.version,req.title,req.criteria,evidence])).digest('hex');
}
function requirementView(group, req) {
  const tasks = req.depends.map(id => group.items.find(x => x.id === id));
  const qa = req.signoff && group.items.find(x => x.id === req.signoff.qaId);
  let status, reason = null;
  if (tasks.some(x => !x || x.version !== req.version) || (req.signoff && (!validSignoff(group, req, req.signoff) || JSON.stringify(requirementSnapshot(group, req, qa)) !== req.signoff.snapshot))) { status = 'stale'; reason = '版本或验收证据已变更，需要重新核验。'; }
  else if (req.signoff) status = 'accepted';
  else if (tasks.some(x => x.needsCheck || ['BLOCKED', 'PAUSED', 'CANCELLED', 'UNKNOWN'].includes(x.status))) {
    const item=tasks.find(x=>x.needsCheck||['BLOCKED','PAUSED','CANCELLED','UNKNOWN'].includes(x.status));
    status='blocked';reason=item.id+' · '+(safeRequirementText(item.reason)?item.reason:'关联任务受阻或需要核查');
  }
  else if (tasks.length && tasks.every(x => x.status === 'DONE')) status = 'review';
  else if (tasks.some(x => active.has(x.status) || x.status === 'DONE')) status = 'active';
  else status = 'pending';
  return { project: group.project, goal: group.goal, id: req.id, title: req.title, criteria: req.criteria, version: req.version, depends: req.depends, status, qaId: req.signoff?.qaId ?? null, evidence: req.signoff?.evidence ?? null, reason, updatedAt: req.updatedAt };
}
function currentRequirements(group) {
  const latest = new Map();
  for (const req of group.requirements || []) latest.set(req.id, req);
  return [...latest.values()];
}
function validSignoff(group, req, input) {
  if (!req.depends.length || req.depends.includes(input.qaId)) return false;
  const qa = group.items.find(x => x.id === input.qaId);
  const record = qa?.attempts.find(x => x.attempt === input.attempt);
  if (!qa || qa.role !== 'qa-delivery' || !/^(?:acceptance|accept|验收|候选验收|实装签收)$/i.test(qa.stage) ||
      qa.version !== req.version || qa.status !== 'DONE' || qa.needsCheck || qa.attemptInvalidated ||
      qa.attempt !== input.attempt || !nonempty(qa.instance) || !nonempty(qa.evidence) || !record ||
      record.version !== req.version || !validTime(record.startedAt) || !validTime(record.completedAt) ||
      Date.parse(record.startedAt) > Date.parse(record.completedAt) || record.instance !== qa.instance || record.evidence !== qa.evidence) return false;
  return req.depends.every(id => {
    const task = group.items.find(x => x.id === id);
    const a = task?.attempts.find(x => x.attempt === task.attempt);
    return task && task.status === 'DONE' && !task.needsCheck && !task.attemptInvalidated && task.version === req.version &&
      task.instance !== qa.instance && a?.version === req.version && nonempty(task.evidence) && a.evidence === task.evidence &&
      validTime(a.completedAt) && Date.parse(a.completedAt) <= Date.parse(record.completedAt);
  });
}

function syncDependencies(group, now) {
  for (const item of group.items) {
    if (!['READY', 'PENDING'].includes(item.status)) continue;
    const ready = item.depends.every(id => group.items.some(x => x.id === id && x.status === 'DONE'));
    if (!ready) { item.status = 'PENDING'; item.readyAt = null; }
    else if (item.status === 'PENDING') { item.status = 'READY'; item.readyAt = now; }
  }
}

function invalidateDependants(group, id) {
  const affected = new Set([id]);
  for (const item of group.items) {
    if (!item.depends.some(dep => affected.has(dep))) continue;
    affected.add(item.id);
    item.evidence = null;
    item.attemptInvalidated = true;
    item.authorization = null;
    if (active.has(item.status) || item.holdsResource || item.needsCheck) {
      item.needsCheck = true;
      if (!['PAUSED', 'CANCELLED'].includes(item.status)) item.status = 'UNKNOWN';
    } else if (item.status === 'DONE') item.status = 'PENDING';
  }
}

function advice(groups, locks = {}) {
  const items = groups.flatMap(g => g.items.map(item => ({ ...item, project: g.project, goal: g.goal })));
  const next = [];
  for (const g of groups) for (const item of g.items) {
    const lock = item.resource && locks[lockKey(g.project, item.resource)];
    const orphan = lock && lock.threadId === g.threadId && lock.goal === g.goal && lock.id === item.id && (!item.holdsResource || lock.attempt !== item.attempt);
    if (item.status === 'DONE' && !orphan) continue;
    let kind, reason = item.reason || '';
    if (orphan) { kind = 'check'; reason = 'orphan lock: verify the original attempt and unresolved writes before unlock'; }
    else if (item.status === 'CANCELLED') {
      kind = item.needsCheck ? 'check' : 'blocked';
    } else if (item.status === 'UNKNOWN') kind = 'check';
    else if (item.status === 'PAUSED' || item.status === 'BLOCKED') kind = 'blocked';
    else if (item.status === 'WAITING') kind = !Number.isFinite(Date.parse(item.checkAt)) || Date.parse(item.checkAt) <= Date.now() ? 'check' : 'waiting';
    else if (item.status === 'RUNNING' && item.observed) kind = 'check';
    else if (active.has(item.status)) kind = 'inflight';
    else {
      const missing = item.depends.filter(id => !g.items.some(x => x.id === id && x.status === 'DONE'));
      const holder = item.resource && locks[lockKey(g.project, item.resource)];
      if (!nonempty(item.authorization)) { kind = 'blocked'; reason = 'authorization required'; }
      else if (missing.length) { kind = 'waiting'; reason = `dependencies: ${missing.join(', ')}`; }
      else if (holder) { kind = 'waiting'; reason = `resource held: ${item.resource}`; }
      else kind = 'ready';
    }
    next.push({ project: g.project, goal: g.goal, id: item.id, kind, action: item.next, reason, role: item.role, checkAt: item.checkAt || null, diagnostic: orphan ? 'orphan_lock' : item.needsCheck || item.status === 'UNKNOWN' ? 'reconcile' : item.status === 'CANCELLED' ? 'terminal' : item.observed ? 'verify_receipt' : null });
  }
  return { items, next };
}

export function createLedger(store) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') throw new TypeError('store.get and store.set are required');
  return (threadId, input) => {
    const run = async () => {
      if (!nonempty(threadId)) return fail('threadId required');
      if (!input || typeof input !== 'object' || Array.isArray(input) || !nonempty(input.action)) return fail('flat input and action required');
      const { action, project, goal, id } = input;
      if ((project === undefined) !== (goal === undefined)) return fail('project and goal must be supplied together');
      if (project !== undefined && (!nonempty(project) || !nonempty(goal))) return fail('project and goal required');
      if (action !== 'status' && (!nonempty(project) || !nonempty(goal))) return fail('project and goal required');
      const owners = await store.get(ownersKey, {});
      const locks = clone(await store.get(locksKey, {}));
      const scope = project === undefined ? null : key(project, goal);
      if (scope && Object.hasOwn(owners, scope) && owners[scope] !== threadId) return fail('goal owned by another thread');
      let state = await store.get(threadKey(threadId), { groups: [] });
      state = clone(state);
      for (const g of state.groups) {
        g.threadId = threadId;
        for (const item of g.items) {
          item.attempts ??= []; item.depends ??= [];
          for (const record of item.attempts) { record.actualStart ??= null; record.actualEnd ??= null; record.actualSource ??= null; }
        }
      }
      const visibleGroups = state.groups.filter(g => owners[key(g.project, g.goal)] === threadId);
      for (const g of visibleGroups) syncDependencies(g, new Date().toISOString());
      let group = scope && visibleGroups.find(g => g.project === project && g.goal === goal);
      const receiptAdvice = () => {
        const result = advice([group], locks);
        const otherGroups = visibleGroups.filter(g => g.project === project && g !== group);
        result.next.push(...advice(otherGroups, locks).next.filter(x => x.kind === 'ready'));
        return result;
      };
      const checked=groups=>groups.flatMap(g=>currentRequirements(g).map(r=>({
        ...requirementView(g,r),receipt:r.signoff?.attempt??null
      })));
      if(action==='portfolio'){
        if(!group)return fail('需要当前会话拥有的目标');
        const groups=visibleGroups.filter(g=>g.project===project);
        const reqs=checked(groups);
        return portfolio(store,project,groups,reqs,input);
      }
      if (action === 'status') {
        const groups = group ? [group] : scope ? [] : visibleGroups;
        const result = { ok: true, ...advice(groups, locks) };
        const requirements=checked(groups);
        if(requirements.length)result.requirements=requirements.map(({receipt,...entry})=>entry);
        if(input.withCatalog){
          result.catalogs=[];
          for(const p of new Set(groups.map(g=>g.project))){
            const {catalog}=await portfolio(store,p,groups,requirements);
            result.catalogs.push({project:p,catalog});
          }
        }
        return result;
      }
      if (!nonempty(id)) return fail('id required');
      if (action === 'add') {
        if (!nonempty(input.role) || !nonempty(input.stage) || !nonempty(input.next) || !nonempty(input.version)) return fail('role, stage, next and version required');
        if (input.depends !== undefined && (!Array.isArray(input.depends) || input.depends.some(x => !nonempty(x)))) return fail('depends must be an array of task IDs');
        if (input.resource !== undefined && !nonempty(input.resource)) return fail('resource must be a nonempty string');
        if (input.binding !== undefined && (!input.binding || typeof input.binding !== 'object' || Array.isArray(input.binding) || Object.entries(input.binding).some(([k, v]) => !['workspace', 'host', 'root', 'baseline', 'candidate'].includes(k) || !shortRef(v)))) return fail('binding requires short declarations');
        if (!group && state.groups.some(g => g.project === project && g.goal === goal)) return fail('inactive group exists');
        if (!group) group = { project, goal, items: [] };
        if (group.items.some(x => x.id === id)) return fail('task already exists');
        const depends = [...new Set(input.depends || [])];
        if (depends.includes(id) || depends.some(d => !group.items.some(x => x.id === d))) return fail('dependencies must be existing tasks');
        const now = new Date().toISOString();
        const item = { id, role: input.role, stage: input.stage, next: input.next, version: input.version, authorization: input.authorization ?? null, binding: input.binding ?? null, depends, resource: input.resource || null, status: 'PENDING', attempt: null, instance: null, evidence: null, reason: null, checkAt: null, holdsResource: false, needsCheck: false, createdAt: now, readyAt: null, updatedAt: now, attempts: [] };
        group.threadId = threadId;
        group.items.push(item);
        syncDependencies(group, now);
        if (!state.groups.includes(group)) state.groups.push(group);
        if (!Object.hasOwn(owners, scope)) {
          owners[scope] = threadId;
          await store.set(ownersKey, owners);
        }
        await store.set(threadKey(threadId), state);
        return { ok: true, item, ...receiptAdvice() };
      }
      if (!group) return fail('goal not found');
      if (action === 'requirement') {
        if (![project, goal, id, input.version, input.title, input.criteria, input.authorization].every(safeRequirementText) || !Array.isArray(input.depends) || input.depends.length > 100 || !input.depends.every(safeRequirementText) || new Set(input.depends).size !== input.depends.length || input.depends.some(dep => !group.items.some(x => x.id === dep))) return fail('safe requirement fields and existing dependencies required');
        const records = group.requirements || [];
        const previous = currentRequirements(group).find(x => x.id === id);
        const same = records.find(x => x.id === id && x.version === input.version);
        if (same) {
          if (same !== previous || same.title !== input.title || same.criteria !== input.criteria || JSON.stringify(same.depends) !== JSON.stringify(input.depends) || same.authorization !== input.authorization) return fail('requirement version already exists');
          return { ok: true, requirement: requirementView(group, same) };
        }
        if (previous ? input.previousVersion !== previous.version : input.previousVersion !== undefined) return fail('previousVersion mismatch');
        const req = { id, version: input.version, title: input.title, criteria: input.criteria, depends: [...input.depends], authorization: input.authorization, signoff: null, updatedAt: new Date().toISOString() };
        group.requirements ??= []; group.requirements.push(req);
        await store.set(threadKey(threadId), state);
        return { ok: true, requirement: requirementView(group, req) };
      }
      if (action === 'signoff') {
        if (![project, goal, id, input.version, input.qaId, input.attempt, input.evidence, input.authorization].every(safeRequirementText)) return fail('safe signoff fields required');
        const req = currentRequirements(group).find(x => x.id === id);
        if (!req || req.version !== input.version || !validSignoff(group, req, input)) return fail('current requirement and independent completed QA evidence required');
        const snapshot = JSON.stringify(requirementSnapshot(group, req, group.items.find(x => x.id === input.qaId)));
        if (req.signoff && req.signoff.qaId === input.qaId && req.signoff.attempt === input.attempt && req.signoff.evidence === input.evidence && req.signoff.authorization === input.authorization && req.signoff.snapshot === snapshot) return { ok: true, requirement: requirementView(group, req) };
        req.signoff = { qaId: input.qaId, attempt: input.attempt, evidence: input.evidence, authorization: input.authorization, snapshot };
        req.updatedAt = new Date().toISOString();
        await store.set(threadKey(threadId), state);
        return { ok: true, requirement: requirementView(group, req) };
      }
      const item = group.items.find(x => x.id === id);
      if (!item) return fail('task not found');
      const exact = () => nonempty(input.attempt) && input.attempt === item.attempt && input.version === item.version;
      const needs = fields => fields.every(f => nonempty(input[f]));
      const patch = () => { for (const f of ['next', 'reason', 'checkAt', 'evidence', ...(['start','reconcile'].includes(action)?['instance']:[])]) if (input[f] !== undefined) item[f] = input[f]; };
      if (action === 'done' && item.status === 'DONE' && exact() && nonempty(input.evidence) && input.evidence === item.evidence) return { ok: true, duplicate: true, item, ...receiptAdvice() };
      const wasHolding = item.holdsResource;
      const now = new Date().toISOString();
      if (input.timing !== undefined && ['start', 'observe'].includes(action)) {
        const t = input.timing;
        if (!t || typeof t !== 'object' || Array.isArray(t) || !shortRef(t.source) || !Object.keys(t).every(k => ['start', 'end', 'source'].includes(k)) || (!t.start && !t.end) || (t.start !== undefined && !validTime(t.start)) || (t.end !== undefined && !validTime(t.end)) || (t.start && t.end && Date.parse(t.start) > Date.parse(t.end))) return fail('valid trusted timing and source required');
        const r = item.attempts.find(x => x.attempt === item.attempt);
        if (r && ((r.actualSource && r.actualSource !== t.source) || (r.actualStart && t.start && r.actualStart !== t.start) || (r.actualEnd && t.end && r.actualEnd !== t.end) || ((t.start || r.actualStart) && (t.end || r.actualEnd) && Date.parse(t.start || r.actualStart) > Date.parse(t.end || r.actualEnd)))) return fail('conflicting timing');
      }
      if (action === 'unlock') {
        const lk = lockKey(project, item.resource);
        const lock = locks[lk];
        if (!item.resource || item.holdsResource || input.version !== item.version || !needs(['reason', 'evidence']) || !lock || lock.threadId !== threadId || lock.goal !== goal || lock.id !== id) return fail('orphan lock, current version, reason and evidence required');
        item.lockRecovery = { reason: input.reason, evidence: input.evidence, attempt: lock.attempt, at: now };
        item.updatedAt = now;
        await store.set(threadKey(threadId), state);
        delete locks[lk];
        await store.set(locksKey, locks);
        return { ok: true, item, ...receiptAdvice() };
      } else if (action === 'claim') {
        if (input.version !== item.version) return fail('version mismatch');
        const suggestion = advice([group], locks).next.find(x => x.id === id);
        if (!suggestion || suggestion.kind !== 'ready') return fail('task not ready');
        const previous=item.attempts.find(a=>a.attempt===item.attempt);
        if(previous && item.instance)previous.instance??=item.instance;
        item.status = 'CLAIMED'; item.attempt = randomUUID(); item.attemptInvalidated = false; item.instance = null; item.evidence = null; item.reason = null; item.checkAt = null; item.holdsResource = !!item.resource; item.needsCheck = false; delete item.observed;
        item.attempts.push({ attempt: item.attempt, version: item.version, authorization: item.authorization, binding: item.binding ?? null, readyAt: item.readyAt, claimedAt: now, dispatchedAt: null, startedAt: null, completedAt: null, receiptAt: null, nextAt: null, actualStart: null, actualEnd: null, actualSource: null, instance: null, evidence: null, next: item.next, checkAt: null });
        if (item.resource) {
          locks[lockKey(project, item.resource)] = { threadId, goal, id, attempt: item.attempt };
          await store.set(locksKey, locks);
        }
      } else if (action === 'dispatch') {
        const record = item.attempts.find(x => x.attempt === item.attempt);
        const lock = item.resource && locks[lockKey(project, item.resource)];
        if (!exact() || item.status !== 'CLAIMED' || input.role !== item.role || !record || record.version !== item.version || item.attemptInvalidated || !nonempty(item.authorization) || (item.resource && (!item.holdsResource || !lock || lock.threadId !== threadId || lock.goal !== goal || lock.id !== id || lock.attempt !== item.attempt))) return fail('current claimed attempt and matching role required');
        item.status = 'DISPATCHED'; record.dispatchedAt = now;
      } else if (action === 'checkpoint') {
        if(input.instance!==undefined)return fail('checkpoint cannot rebind an instance');
        const record = item.attempts.find(x => x.attempt === item.attempt);
        if (!exact() || !record || record.version !== item.version || item.attemptInvalidated || !['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING'].includes(item.status) || !['next', 'evidence', 'reason'].every(f => input[f] === undefined || shortRef(input[f])) || (input.checkAt !== undefined && !validTime(input.checkAt))) return fail('current attempt and safe checkpoint references required');
        patch(); record.checkpointAt = now;
      } else if (action === 'authorize') {
        if (input.version !== item.version || !needs(['authorization']) || terminal.has(item.status)) return fail('current version and authorization required');
        item.authorization = input.authorization;
      } else if (action === 'pause' || action === 'cancel') {
        if (!needs(['reason'])) return fail('reason required');
        if (terminal.has(item.status)) return fail('task already terminal');
        item.needsCheck = item.needsCheck || active.has(item.status) || item.holdsResource;
        item.status = action === 'pause' ? 'PAUSED' : 'CANCELLED'; patch();
      } else if (action === 'resume') {
        if (!['PAUSED', 'BLOCKED'].includes(item.status) || !needs(['authorization', 'version']) || input.version !== item.version) return fail('explicit authorization and current version required');
        if (item.status === 'BLOCKED' && (item.needsCheck || !needs(['evidence']))) return fail('reconcile and evidence required');
        item.status = item.needsCheck ? 'UNKNOWN' : 'READY'; item.reason = null; item.authorization = input.authorization; patch();
      } else if (action === 'revise') {
        if (terminal.has(item.status) && item.status !== 'DONE') return fail('cancelled task cannot be revised');
        if (!needs(['version', 'reason', 'next']) || input.version === item.version) return fail('new version, reason and next required');
        item.version = input.version; item.evidence = null; item.authorization = null;
        invalidateDependants(group, id);
        if (active.has(item.status) || item.holdsResource || item.needsCheck) { item.needsCheck = true; if (item.status !== 'PAUSED') item.status = 'UNKNOWN'; }
        else if (item.status !== 'PAUSED') item.status = 'READY';
        patch();
      } else if (action === 'reconcile') {
        if (!(['UNKNOWN', 'WAITING', 'BLOCKED'].includes(item.status) || (item.status === 'CANCELLED' && item.needsCheck)) || !exact() || !needs(['evidence', 'reason']) || !['not_started', 'running', 'done', 'failed'].includes(input.reason)) return fail('reconciliation requires matching attempt, version, evidence and disposition');
        const attemptRecord = item.attempts.find(x => x.attempt === item.attempt);
        const stale = !attemptRecord || attemptRecord.version !== item.version || item.attemptInvalidated;
        if (stale && input.reason === 'running') return fail('stale attempt cannot continue under current acceptance');
        if (input.reason === 'running' && !needs(['instance'])) return fail('instance required');
        if (input.reason !== 'running' && !needs(['next'])) return fail('next required');
        const cancelled = item.status === 'CANCELLED';
        patch(); item.needsCheck = input.reason === 'running' && cancelled;
        if (!cancelled) item.status = stale && input.reason === 'done' ? 'READY' : { not_started: 'READY', running: 'RUNNING', done: 'DONE', failed: 'BLOCKED' }[input.reason];
        if (stale && input.reason === 'done') item.evidence = null;
        if (input.reason !== 'running') item.holdsResource = false;
      } else if (action === 'observe') {
        const record = item.attempts.find(x => x.attempt === item.attempt);
        if (item.status !== 'RUNNING' || !exact() || !needs(['instance']) || input.instance !== item.instance || !record || record.version !== item.version || item.attemptInvalidated || !['succeeded', 'failed'].includes(input.reason)) return fail('observation requires current running attempt, version, instance and reason');
        // A resumed Alma agent retains taskId. Only the marked Task result carries an attempt.
        if (!input.boundReceipt && state.groups.some(g=>g.items.some(other=>
          (other.attempt!==item.attempt && other.instance===item.instance) ||
          other.attempts.some(a=>a.attempt!==item.attempt && (a.instance===item.instance ||
            (other===item && a.startedAt && !a.instance)))))) return fail('ambiguous reused instance');
        if (item.observed) {
          if (item.observed.attempt !== input.attempt || item.observed.instance !== input.instance || item.observed.reason !== input.reason) return fail('conflicting observation');
          return { ok: true, duplicate: true, item, ...receiptAdvice() };
        }
        item.observed = { at: now, reason: input.reason, attempt: input.attempt, instance: input.instance };
      } else if (['start', 'wait', 'done', 'block', 'unknown'].includes(action)) {
        if (!exact()) return fail('attempt or version mismatch');
        if (!['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING'].includes(item.status)) return fail('event not allowed in current state');
        if (action === 'start' && item.status === 'RUNNING' && needs(['instance']) && input.instance === item.instance) return { ok: true, duplicate: true, item, ...receiptAdvice() };
        if (action === 'start' && (!needs(['instance']) || !['CLAIMED', 'DISPATCHED'].includes(item.status))) return fail('start requires claimed attempt and instance');
        if (action === 'done' && !needs(['evidence'])) return fail('evidence required');
        if (['wait', 'block', 'unknown'].includes(action) && !needs(['reason', 'next'])) return fail('reason and next required');
        if (action === 'wait' && (!needs(['checkAt']) || !Number.isFinite(Date.parse(input.checkAt)))) return fail('valid checkAt required');
        item.status = { start: 'RUNNING', wait: 'WAITING', done: 'DONE', block: 'BLOCKED', unknown: 'UNKNOWN' }[action];
        patch();
        if (action === 'done') item.holdsResource = false;
        if (action === 'unknown') item.needsCheck = true;
        if (action === 'block') item.needsCheck = true;
      } else return fail('unknown action');
      if (['wait', 'done', 'block', 'unknown', 'reconcile', 'pause', 'cancel', 'revise'].includes(action)) delete item.observed;
      item.updatedAt = now;
      if (item.status === 'READY') item.readyAt = now;
      const record = item.attempts.find(x => x.attempt === item.attempt);
      if (record) {
        if (action === 'start') record.startedAt = now;
        if (item.instance) record.instance ??= item.instance;
        if (['done', 'block', 'unknown', 'wait', 'reconcile'].includes(action)) record.receiptAt = now;
        if (action === 'done' || (action === 'reconcile' && input.reason === 'done')) record.completedAt = now;
        if (input.next !== undefined) record.nextAt = now;
        if (['start', 'observe'].includes(action) && input.timing) {
          record.actualStart = input.timing.start ?? record.actualStart ?? null;
          record.actualEnd = input.timing.end ?? record.actualEnd ?? null;
          record.actualSource = input.timing.source;
        }
        if (input.evidence !== undefined) record.evidence = input.evidence;
        if (input.next !== undefined) record.next = input.next;
        if (input.checkAt !== undefined) record.checkAt = input.checkAt;
        if (input.reason !== undefined) record.reason = input.reason;
        if (action === 'observe') record.observedAt = now;
      }
      syncDependencies(group, now);
      await store.set(threadKey(threadId), state);
      if (wasHolding && !item.holdsResource && item.resource) {
        const lk = lockKey(project, item.resource);
        if (locks[lk]?.attempt === item.attempt && locks[lk]?.threadId === threadId) { delete locks[lk]; await store.set(locksKey, locks); }
      }
      return { ok: true, item, ...receiptAdvice() };
    };
    const result = queue.then(() => store.exclusive ? store.exclusive(run) : run());
    queue = result.then(() => undefined, () => undefined);
    return result.then(clone).catch(() => fail('storage or processing failure'));
  };
}
