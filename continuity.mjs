import {isAuto} from './transitions.mjs?v=3.2.0&r=state1';
// Pure projection of a complete, thread-visible ledger status. Times are milliseconds.
const safe = value => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
  /^[\p{L}\p{N} _.:：/@#，。、（）()-]+$/u.test(value) && !/(?:secret|pass\x77ord|token|bearer|api[_-]?key)/i.test(value) ? value : null;
const key = x => JSON.stringify([x.project, x.goal, x.id]);
const scope = x => JSON.stringify([x.project, x.goal]);
const ref = (x, reason) => ({ project: safe(x.project), goal: safe(x.goal), id: safe(x.id), reason });
const stamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const duration = (start, end) => start !== null && end !== null && end >= start ? end - start : null;
const sum = values => values.length && values.every(x => x !== null) ? values.reduce((a, b) => a + b, 0) : null;

// An auto-created intake is administrative history, never business acceptance evidence.
export function verifiedIntake(plan,item){
  if(!item||!plan||item.id!=='intake'||item.role!=='project-manager'||item.stage!=='统筹盘点'||
    item.authorization!=='仅跟踪现有目标，不扩大授权'||item.version!=='auto1'||item.status!=='DONE'||
    item.project!==plan.project||item.goal!==plan.goal||item.attemptInvalidated||item.needsCheck||item.holdsResource||
    !item.instance||!item.attempt||!item.evidence||!plan.ids?.includes(item.id)||plan.ids.length<2||plan.terminalIds?.includes(item.id))return false;
  const a=item.attempts?.find(r=>r.attempt===item.attempt);
  return a?.trustedBinding===true&&a.instance===item.instance&&a.version===item.version&&a.evidence===item.evidence&&
    Date.parse(a.dispatchedAt)<=Date.parse(a.startedAt)&&Date.parse(a.startedAt)<=Date.parse(a.completedAt);
}
export function assessContinuity(state, now = Date.now()) {
  const result = { canClose: false, action: 'inspect', ready: [], verify: [], waiting: [], blocked: [], missing: [], unplanned: [], timing: { readyWaitMs: null, waitingMs: null, reworkMs: null, retries: null } };
  if (!state || state.ok !== true || !Array.isArray(state.items) || !Array.isArray(state.next) || !Number.isFinite(now)) return result;
  const items = state.items.filter(x => x && typeof x === 'object');
  const plans = Array.isArray(state.plans) ? state.plans : [];
  const requirements = Array.isArray(state.requirements) ? state.requirements : [];
  const jobs = Array.isArray(state.jobs) ? state.jobs : [];
  const byKey = new Map(items.map(x => [key(x), x]));
  const advice = new Map();
  for (const entry of state.next) if (entry && typeof entry === 'object') {
    const k = key(entry), old = advice.get(k);
    const priority = { ready: 1, inflight: 2, waiting: 3, blocked: 4, check: 5 };
    if (!old || (priority[entry.kind] || 0) > (priority[old.kind] || 0)) advice.set(k, entry);
  }
  const planByScope = new Map();
  let valid = plans.length > 0;
  for (const p of plans) {
    if (!p || !safe(p.project) || !safe(p.goal) || !safe(p.version) || !Array.isArray(p.ids) || !p.ids.length || p.ids.some(id => !safe(id)) || new Set(p.ids).size !== p.ids.length || planByScope.has(scope(p)) || (p.terminalIds !== undefined && (!Array.isArray(p.terminalIds) || p.terminalIds.some(id => !p.ids.includes(id))))) { valid = false; continue; }
    planByScope.set(scope(p), p);
    if (p.closed !== true) valid = false;
    for (const id of p.ids) {
      const task = byKey.get(key({ ...p, id }));
      if (!task) { result.missing.push(ref({ ...p, id }, 'missing_item')); valid = false; }
      else if (task.version !== p.version && !verifiedIntake(p,task)) { result.missing.push(ref(task, 'version_mismatch')); valid = false; }
    }
  }
  const readyDurations = [], reworkDurations = [], waits=[];
  let retries = 0, retriesKnown = true, hasRetry = false;
  for (const task of items) {
    const p = planByScope.get(scope(task)), entry = advice.get(key(task));
    const planned = p && p.ids.includes(task.id);
    const settled = ['DONE', 'CANCELLED'].includes(task.status) && !task.needsCheck && !task.holdsResource && !task.attemptInvalidated && entry?.diagnostic !== 'orphan_lock' && entry?.kind !== 'check';
    if (!planned && (p || !settled)) { result.unplanned.push(ref(task, 'unplanned_item')); valid = false; }
    if (planned && !settled) valid = false;
    if (planned && !isAuto(task) && task.status === 'DONE' && task.role === 'product-leader' && !(task.route?.attempt===task.attempt&&task.route?.version===task.version&&['link','terminal'].includes(task.route?.decision)) && !p.terminalIds?.includes(task.id) && !items.some(x => scope(x) === scope(task) && p.ids.includes(x.id) && x.version === p.version && x.status !== 'CANCELLED' && !x.attemptInvalidated && Array.isArray(x.depends) && x.depends.includes(task.id))) {
      result.missing.push(ref(task, 'next_step')); valid = false;
    }
    if(settled&&task.status==='CANCELLED')continue;
    if(isAuto(task))continue;
    if(['CLAIMED','DISPATCHED'].includes(task.status)&&!task.instance){result.verify.push(ref(task,'await_receipt'));valid=false;continue;}
    let kind = entry?.kind;
    if (entry?.diagnostic === 'orphan_lock' || (task.needsCheck && !['PAUSED', 'BLOCKED'].includes(task.status)) || task.status === 'UNKNOWN' || task.observed) kind = 'check';
    else if (['PAUSED', 'BLOCKED'].includes(task.status)) kind = 'blocked';
    else if (!kind && !settled) kind = ({ READY: 'ready', PENDING: 'waiting', WAITING: 'waiting', CLAIMED: 'inflight', DISPATCHED: 'inflight', RUNNING: 'inflight', CANCELLED: 'check' })[task.status] || 'check';
    if (task.status === 'WAITING' && kind === 'waiting' && stamp(task.checkAt) !== null && stamp(task.checkAt) <= now) kind = 'check';
    if (kind === 'ready') { result.ready.push(ref(task, 'ready')); readyDurations.push(duration(stamp(task.readyAt), now)); }
    else if (kind === 'check') result.verify.push(ref(task, entry?.diagnostic === 'orphan_lock' ? 'orphan_lock' : 'verify'));
    else if (kind === 'waiting' || kind === 'inflight') result.waiting.push(ref(task, kind));
    else if (kind === 'blocked') result.blocked.push(ref(task, task.status === 'PAUSED' ? 'paused' : 'blocked'));
    if (!Array.isArray(task.attempts)) retriesKnown = false;
    else {
      const attempts = task.attempts;
      for(const a of attempts){if(!a)continue;if(Number.isFinite(a.waitedMs))waits.push(a.waitedMs);if(a.waitingSince)waits.push(duration(stamp(a.waitingSince),now));}
      if (attempts.some(a => !a || typeof a.attempt !== 'string') || new Set(attempts.map(a => a?.attempt)).size !== attempts.length) retriesKnown = false;
      else {
        retries += Math.max(0, attempts.length - 1);
        for (const attempt of attempts.slice(1)) { hasRetry = true; reworkDurations.push(attempt.actualSource ? duration(stamp(attempt.actualStart), stamp(attempt.actualEnd)) : null); }
      }
    }
  }
  for(const req of requirements)if(req&&req.status!=='accepted'){
    if(['review','stale'].includes(req.status))result.verify.push(ref(req,'requirement_signoff'));
    else if(req.status==='blocked')result.blocked.push(ref(req,'requirement_blocked'));
    valid=false;
  }
  for(const job of jobs){
    if(!job||isAuto(byKey.get(key(job))))continue;
    const running=job.status==='running';
    result[running?'waiting':'verify'].push(ref(job,running?'job_inflight':'job_receipt'));
    valid=false;
  }
  result.timing.waitingMs=sum(waits);
  result.timing.readyWaitMs = sum(readyDurations);
  result.timing.retries = retriesKnown ? retries : null;
  result.timing.reworkMs = retriesKnown && hasRetry ? sum(reworkDurations) : null;
  result.canClose = valid && result.missing.length === 0 && result.unplanned.length === 0 && result.verify.length === 0 && result.waiting.length === 0 && result.blocked.length === 0 && result.ready.length === 0;
  result.action = result.ready.length ? 'dispatch' : result.verify.length ? 'verify' : result.waiting.length ? 'wait' : result.blocked.length ? 'resolve' : result.missing.length || result.unplanned.length ? 'plan' : result.canClose ? 'close' : 'plan';
  return result;
}
