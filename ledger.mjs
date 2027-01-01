import {assignRoute,transition,transitions,designQueue,isAuto} from './transitions.mjs?v=3.5.0';
export {designQueue};
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {assessContinuity} from './continuity.mjs?v=3.5.0';
import {portfolio} from './portfolio.mjs?v=3.5.0';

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
const ownersKey = 'alma-flow:owners';
const locksKey = 'alma-flow:locks';
const lockKey = (project, resource) => JSON.stringify([project, resource]);
const threadKey = id => `alma-flow:thread:${encodeURIComponent(id)}`;
let queue = Promise.resolve();
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const active = new Set(['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING', 'UNKNOWN']);
const roles = new Set(['designer', 'product-manager', 'developer', 'researcher', 'operator', 'planner', 'evaluator', 'product-leader', 'product-designer', 'project-manager', 'qa-delivery', 'main']);
const validTime = x => {
  if (typeof x !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(x) || !Number.isFinite(Date.parse(x))) return false;
  const [year, month, day] = x.slice(0, 10).split('-').map(Number);
  const date = new Date(0); date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
const shortRef = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 256 && /^[\p{L}\p{N} ._:\\/@#-]+$/u.test(x) && !/\b(?:token|pass\x77ord|secret|authorization)\s*[:=]/i.test(x);
const businessId = x => typeof x === 'string' && x.length > 0 && x.length <= 256 && !/[\u0000-\u001f\u007f-\u009f]/.test(x);
const terminal = new Set(['DONE', 'CANCELLED']);
const clone = x => JSON.parse(JSON.stringify(x));
function completeAuto(item, at) {
  const record=item.attempts.find(a=>a.attempt===item.attempt);
  const evidence='宿主回执 '+item.instance;
  item.origin='auto'; item.status='DONE'; item.evidence=evidence; item.needsCheck=false; item.updatedAt=at;
  if(record){record.evidence=evidence;record.receiptAt=at;record.completedAt=at;}
}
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

function permittedStep(grant,item,items){
  if(item.step==='triage'||!Array.isArray(grant.businessSteps))return true;
  const row=grant.businessSteps.find(x=>x.businessId===item.businessId&&x.step===item.step);
  if(!row||row.role!==item.role||row.writeScope!==item.writeScope||(row.resource??null)!==(item.resource??null))return false;
  const deps=item.depends.map(id=>items.find(x=>x.id===id&&x.businessId===item.businessId)?.step);
  return JSON.stringify(deps)===JSON.stringify(['triage',...row.depends]);
}
const released=i=>i.status==='DONE'&&!i.needsCheck&&!i.attemptInvalidated&&!(i.route?.attempt===i.attempt&&i.route?.version===i.version&&i.route?.decision==='blocked');
function syncDependencies(group, now) {
  for (const item of group.items) {
    if (!['READY', 'PENDING'].includes(item.status)) continue;
    const ready = item.depends.every(id => group.items.some(x => x.id === id && released(x)));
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
    if (!orphan && (item.status === 'DONE' || (g.supersededPlan&&item.status==='CANCELLED'&&!item.needsCheck&&!item.holdsResource))) continue;
    let kind, reason = item.reason || '';
    if (orphan) { kind = 'check'; reason = 'orphan lock: verify the original attempt and unresolved writes before unlock'; }
    else if (item.status === 'CANCELLED') {
      kind = item.needsCheck ? 'check' : 'blocked';
    } else if (item.status === 'UNKNOWN') kind = 'check';
    else if (item.status === 'PAUSED' || item.status === 'BLOCKED') kind = 'blocked';
    else if (item.status === 'WAITING' && item.observed) kind = 'check';
    else if (item.status === 'WAITING') kind = !Number.isFinite(Date.parse(item.checkAt)) || Date.parse(item.checkAt) <= Date.now() ? 'check' : 'waiting';
    else if (item.status === 'RUNNING' && item.observed) kind = 'check';
    else if (active.has(item.status)) kind = 'inflight';
    else {
      const missing = item.depends.filter(id => !g.items.some(x => x.id === id && released(x)));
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

export function createLedger(store, { strict = false, verifyBusiness } = {}) {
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
        if (action === 'enroll' && (g.project !== project || g.goal !== goal)) continue;
        g.threadId = threadId;
        for (const item of g.items) {
          item.attempts ??= []; item.depends ??= [];
          for (const record of item.attempts) { record.actualStart ??= null; record.actualEnd ??= null; record.actualSource ??= null; }
        }
      }
      const visibleGroups = state.groups.filter(g => owners[key(g.project, g.goal)] === threadId);
      for (const g of visibleGroups) if (action !== 'enroll' || (g.project === project && g.goal === goal)) syncDependencies(g, new Date().toISOString());
      let group = scope && visibleGroups.find(g => g.project === project && g.goal === goal);
      const receiptAdvice = () => {
        const result = advice([group], locks);
        // Reuse the owner-filtered, locked snapshot. Never expose foreign IDs on tool writes.
        const otherPending={ready:0,check:0};
        for(const g of visibleGroups){
          if(g===group||g.plan?.closed)continue;
          for(const n of advice([g],locks).next){
            if(n.kind==='ready'){
              if(g.project===project)result.next.push(n);
              otherPending.ready++;
            }else if(n.kind==='check')otherPending.check++;
          }
        }
        if(otherPending.ready||otherPending.check)result.otherPending=otherPending;
        return result;
      };
      const checked=groups=>groups.flatMap(g=>currentRequirements(g).map(r=>({
        ...requirementView(g,r),receipt:r.signoff?.attempt??null
      })));
      const jobState=strict&&['phase','stages','status','close','done','reconcile','revise','reassign','unlock','claim'].includes(action)
        ?await store.get('jobs:'+threadId,{pending:[],acknowledged:[]}):{pending:[],acknowledged:[]};
      const attached=(g,j)=>g.project===j.project&&g.goal===j.goal;
      const pending=jobState.pending.filter(j=>visibleGroups.some(g=>attached(g,j)));
      if(group&&pending.some(j=>attached(group,j)&&j.id===id)&&['done','reconcile','revise','reassign','unlock','claim'].includes(action))return fail('尚有后台命令待核实，先查询 board 和 BashOutput');
      if(group&&(action==='done'||(action==='reconcile'&&input.reason==='done'))&&jobState.acknowledged.some(j=>attached(group,j)&&j.id===id&&j.attempt===input.attempt&&j.status!=='check'))return fail('后台执行失败或结果不明，请核对后按失败处理');
      if(action==='plan'||action==='close'){
        if(!group||!nonempty(input.version))return fail('请先登记当前目标的首个工作项和版本');
        const at=new Date().toISOString();
        if(action==='plan'){
          const ids=input.ids,terminalIds=input.terminalIds??[];
          if(!nonempty(input.authorization)||!Array.isArray(ids)||!ids.length||ids.length>500||!ids.every(shortRef)||new Set(ids).size!==ids.length||!Array.isArray(terminalIds)||!terminalIds.every(x=>ids.includes(x))||group.items.some(i=>!ids.includes(i.id)))return fail('清单须覆盖已登记工作，终点必须在清单内');
          if(group.plan&&group.plan.ids.some(x=>!ids.includes(x))&&!nonempty(input.reason))return fail('缩减已声明范围需要变更依据');
          group.plan={project,goal,ids,terminalIds,version:input.version,closed:false,updatedAt:at,terminalAuthorization:terminalIds.length?input.authorization:null};
        }else{
          if(!group.plan||group.plan.version!==input.version||!nonempty(input.evidence))return fail('收口需要当前清单、版本和最终证据');
          const candidate={...group.plan,closed:true};
          const continuity=assessContinuity({ok:true,...advice([group],locks),requirements:checked([group]),plans:[candidate],jobs:pending.filter(j=>attached(group,j))});
          if (strict) {
            const routes=transitions({...advice([group],locks),plans:[group.plan]});
            for(const row of routes.filter(r=>['required','blocked','due','blocked_child','failed_review'].includes(r.kind)))continuity.missing.push({project,goal,id:row.id,reason:'route_'+row.kind});
            if (continuity.missing.length) continuity.canClose = false;
          }
          if(!continuity.canClose)return {ok:false,error:'仍有未核实工作，不能收口',continuity};
          group.plan={...candidate,closedAt:at,evidence:input.evidence};
        }
        await store.set(threadKey(threadId),state);
        return {ok:true,plan:group.plan,...receiptAdvice()};
      }
      if(action==='portfolio'){
        if(!group)return fail('需要当前会话拥有的目标');
        const groups=visibleGroups.filter(g=>g.project===project);
        const reqs=checked(groups);
        return portfolio(store,project,groups,reqs,input);
      }
      if (action === 'status') {
        const groups = group ? [group] : scope ? [] : visibleGroups;
        const result = { ok: true, ...advice(groups, locks) };
        if(strict){result.plans=groups.flatMap(g=>g.plan?[g.plan]:[]);result.jobs=pending.filter(j=>groups.some(g=>attached(g,j)));result.transitions=transitions(result);result.designQueue=designQueue(result);}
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
      if (action==='reconcileAuto') {
        if(!strict||!group)return fail('strict current goal required');
        let reconciled=0; const now=new Date().toISOString();
        for(const item of group.items){
          const o=item.observed, record=item.attempts.find(a=>a.attempt===item.attempt);
          if(isAuto(item)&&item.status==='RUNNING'&&o?.reason==='succeeded'&&o.attempt===item.attempt&&o.instance===item.instance&&nonempty(item.instance)&&record?.version===item.version&&record.instance===item.instance&&!item.attemptInvalidated){completeAuto(item,now);reconciled++;}
        }
        if(reconciled){syncDependencies(group,now);await store.set(threadKey(threadId),state);}
        return {ok:true,reconciled};
      }
      if (action === 'adopt') {
        if (!strict || !group || typeof verifyBusiness !== 'function' || !nonempty(input.version) || !nonempty(input.revision) || Object.keys(input).some(k=>!['action','project','goal','version','revision','steps'].includes(k)) || !Array.isArray(input.steps) || !input.steps.length || input.steps.length > 500) return fail('invalid adoption request');
        const p=group.plan;
        if (!p || p.automatic!==true || p.closed!==false || p.version!==input.version || p.project!==project || p.goal!==goal || !Array.isArray(p.ids) || !Array.isArray(p.terminalIds) || p.terminalIds.length || p.ids.length!==group.items.length || group.items.some(i=>i.version!==input.version || !p.ids.includes(i.id))) return fail('automatic plan is not extendable');
        const verified=await verifyBusiness(threadId,{project,goal,version:input.version});
        const grant=verified?.grant;
        if (!grant || grant.owner!==threadId || grant.project!==project || grant.goal!==goal || grant.version!==input.version || !nonempty(grant.origin) || !nonempty(grant.workspace) || !nonempty(grant.model) || grant.authorizedAt==null || verified.revision!==input.revision || !Array.isArray(verified.sourceIds) || !verified.sourceIds.every(businessId) || new Set(verified.sourceIds).size!==verified.sourceIds.length) return fail('business authorization unavailable');
        const prior=[...group.items];
        const ids=new Set(group.items.map(i=>i.id)); const pairs=new Set(group.items.filter(i=>i.businessId).map(i=>JSON.stringify([i.businessId,i.step])));
        for (const s of input.steps) {
          if (!s || Object.keys(s).some(k=>!['businessId','step','id','role','depends','next','writeScope','resource'].includes(k)) || !businessId(s.businessId) || ![s.id,s.step,s.role,s.next].every(shortRef) || !roles.has(s.role) || !verified.sourceIds.includes(s.businessId) || (verified.sourceIds.includes(s.id) || Object.hasOwn(verified.cardRevisions??{},s.id)) || ids.has(s.id) || pairs.has(JSON.stringify([s.businessId,s.step])) || !Array.isArray(s.depends) || new Set(s.depends).size!==s.depends.length || s.depends.some(d=>!ids.has(d)) || !['triage','design','implement','develop','test','qa','review','repair','evidence','docs','freeze'].includes(s.step) || (s.step==='triage' ? s.role!=='researcher' || s.depends.length!==0 || s.writeScope!==undefined || s.resource!==undefined : !Array.isArray(grant.allowedSteps) || !grant.allowedSteps.includes(s.step) || !(shortRef(s.writeScope) || Array.isArray(s.writeScope) && s.writeScope.length && s.writeScope.every(shortRef))) || (s.resource!==undefined && !shortRef(s.resource))) return fail('invalid business mapping');
          if(!permittedStep(grant,s,prior))return fail('step outside authorized scope');
          prior.push(s);ids.add(s.id); pairs.add(JSON.stringify([s.businessId,s.step]));
        }
        const now=new Date().toISOString();
        for (const s of input.steps) {
          group.items.push({id:s.id,businessId:s.businessId,step:s.step,revision:verified.revision,...(nonempty(verified.cardRevisions?.[s.businessId])?{cardRevision:verified.cardRevisions[s.businessId]}:{}),businessGrant:{origin:grant.origin,authorizedAt:grant.authorizedAt,workspace:grant.workspace,model:grant.model,...(!nonempty(verified.cardRevisions?.[s.businessId])?{sourceDigest:createHash('sha256').update(JSON.stringify(verified.sourceIds)).digest('hex')}: {})},role:s.role,stage:s.step,next:s.next,version:input.version,authorization:'verified business grant',origin:'formal',binding:null,writeScope:s.writeScope??null,depends:[...s.depends],resource:s.resource??null,status:'PENDING',attempt:null,instance:null,evidence:null,reason:null,checkAt:null,holdsResource:false,needsCheck:false,createdAt:now,readyAt:null,updatedAt:now,attempts:[]});
          p.ids.push(s.id);
        }
        p.updatedAt=now; syncDependencies(group,now); await store.set(threadKey(threadId),state);
        return {ok:true,plan:p,...receiptAdvice()};
      }
      if (!nonempty(id)) return fail('id required');
      if (['add','enroll','seed'].includes(action)) {
        const enrolling = action !== 'add';
        if(action==='seed'&&(group||input.role!=='project-manager'||id!=='intake'))return fail('fresh intake required');
        if(enrolling&&visibleGroups.some(g=>g!==group&&!g.plan?.closed&&(g.plan||g.items.some(i=>!terminal.has(i.status)||i.needsCheck||i.holdsResource))))return fail('active goal already exists');
        if (enrolling && (!strict || input.version !== 'auto1' || ![project, goal, id].every(shortRef) || !nonempty(input.authorization) || Object.keys(input).some(k => !['action', 'project', 'goal', 'version', 'id', 'role', 'stage', 'next', 'authorization'].includes(k)))) return fail('strict automatic enrollment requires independent authorized fields');
        if (!nonempty(input.role) || !nonempty(input.stage) || !nonempty(input.next) || !nonempty(input.version)) return fail('role, stage, next and version required');
        if (strict && !roles.has(input.role)) return fail('invalid role');
        if (input.depends !== undefined && (!Array.isArray(input.depends) || input.depends.some(x => !nonempty(x)))) return fail('depends must be an array of task IDs');
        if (input.resource !== undefined && !nonempty(input.resource)) return fail('resource must be a nonempty string');
        if (input.binding !== undefined && (!input.binding || typeof input.binding !== 'object' || Array.isArray(input.binding) || Object.entries(input.binding).some(([k, v]) => !['workspace', 'host', 'root', 'baseline', 'candidate'].includes(k) || !shortRef(v)))) return fail('binding requires short declarations');
        if (!group && state.groups.some(g => g.project === project && g.goal === goal)) return fail('inactive group exists');
        if (enrolling && group && (!group.plan || group.plan.automatic !== true || group.plan.closed !== false || group.plan.version !== input.version || group.plan.project !== project || group.plan.goal !== goal || !Array.isArray(group.plan.ids) || !Array.isArray(group.plan.terminalIds) || group.plan.terminalIds.length || group.items.some(x => x.status === 'PAUSED' || x.version !== input.version) || group.items.length !== group.plan.ids.length || group.items.some(x => !group.plan.ids.includes(x.id)))) return fail('automatic group is not extendable');
        if (action === 'add' && group?.plan?.automatic === true && (group.plan.closed !== false || group.plan.version !== input.version || group.plan.project !== project || group.plan.goal !== goal || !Array.isArray(group.plan.ids) || !Array.isArray(group.plan.terminalIds) || group.plan.terminalIds.length || group.items.some(x => x.status === 'PAUSED' || x.version !== input.version) || group.items.length !== group.plan.ids.length || new Set(group.plan.ids).size !== group.plan.ids.length || group.items.some(x => !group.plan.ids.includes(x.id)))) return fail('automatic plan is not extendable');
        if (!group) group = { project, goal, items: [] };
        if (group.items.some(x => x.id === id)) return fail('task already exists');
        const depends = [...new Set(input.depends || [])];
        if (depends.includes(id) || depends.some(d => !group.items.some(x => x.id === d))) return fail('dependencies must be existing tasks');
        const now = new Date().toISOString();
        const item = { id, role: input.role, stage: input.stage, next: input.next, version: input.version, authorization: input.authorization ?? null, origin: action === 'enroll' && input.authorization === '仅跟踪当前会话已有操作，不新增授权' && ['任务执行','后台执行','接续核查'].includes(input.stage) ? 'auto' : 'formal', binding: input.binding ?? null, depends, resource: input.resource || null, status: 'PENDING', attempt: null, instance: null, evidence: null, reason: null, checkAt: null, holdsResource: false, needsCheck: false, createdAt: now, readyAt: null, updatedAt: now, attempts: [] };
        if (action === 'seed') item.intakeSeed = true;
        group.threadId = threadId;
        if (enrolling) {
          group.plan ??= { automatic: true, project, goal, version: input.version, ids: [], terminalIds: [], closed: false, updatedAt: now, ...(action === 'enroll' && verifyBusiness === undefined ? { standaloneEnrollment: [] } : {}) };
          if (action === 'enroll' && verifyBusiness === undefined && Array.isArray(group.plan.standaloneEnrollment) && !group.items.some(x => x.businessId)) group.plan.standaloneEnrollment.push(id);
          group.plan.ids.push(id); group.plan.updatedAt = now;
        } else if (group.plan?.automatic === true) { item.explicitAdd = true; group.plan.ids.push(id); group.plan.updatedAt = now; }
        else if (group.plan) { group.plan.closed = false; }
        group.items.push(item);
        syncDependencies(group, now);
        // An explicit goal can supersede only a pristine, never claimed, auto-created intake.
        if(strict&&action==='add'&&input.replaceIntake){
          const draft=visibleGroups.find(g=>g.goal===input.replaceIntake&&g!==group&&g.plan?.automatic&&!g.plan.closed);
          const first=draft?.items[0];
          if(draft?.items.length===1&&first.id==='intake'&&first.status==='READY'&&!first.attempts.length&&!first.resource&&!draft.requirements?.length){
            first.status='CANCELLED';first.reason='已由明确的工作清单接管';first.updatedAt=now;
            draft.supersededPlan={...draft.plan,at:now};delete draft.plan;
          }
        }
        if (action==='enroll') {
          item.status = 'CLAIMED'; item.attempt = randomUUID(); item.attemptInvalidated = false;
          item.attempts.push({ attempt: item.attempt, version: item.version, authorization: item.authorization, binding: item.binding ?? null, readyAt: item.readyAt, claimedAt: now, dispatchedAt: null, startedAt: null, completedAt: null, receiptAt: null, nextAt: null, actualStart: null, actualEnd: null, actualSource: null, instance: null, evidence: null, next: item.next, checkAt: null });
        }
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
        if(group.plan)group.plan.closed=false;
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
      if (strict && group.plan?.automatic === true && !item.businessId && item.origin === 'formal' && ['claim','dispatch'].includes(action)) {
        const intake = item.id === 'intake' && item.role === 'project-manager' && item.intakeSeed === true;
        const standalone = verifyBusiness === undefined && Array.isArray(group.plan.standaloneEnrollment) && group.plan.standaloneEnrollment.includes(item.id) && !group.items.some(x => x.businessId);
        if (!intake && !standalone && !item.explicitAdd) return fail('business card requires a distinct mapped work id');
      }
      if (item.businessId && ['reassign','revise'].includes(action)) return fail('mapped task role cannot change');
      if (item.businessId && ['claim','dispatch'].includes(action)) {
        if (typeof verifyBusiness !== 'function') return fail('business authorization unavailable');
        const verified=await verifyBusiness(threadId,{project,goal,version:item.version}); const grant=verified?.grant; const recorded=item.businessGrant;
        if (!grant || !recorded || grant.owner!==threadId || grant.project!==project || grant.goal!==goal || grant.version!==item.version || grant.origin!==recorded.origin || grant.authorizedAt!==recorded.authorizedAt || grant.workspace!==recorded.workspace || grant.model!==recorded.model || !Array.isArray(verified.sourceIds) || !verified.sourceIds.includes(item.businessId) || (item.cardRevision ? verified.cardRevisions?.[item.businessId]!==item.cardRevision : verified.revision!==item.revision || (recorded.sourceDigest ? createHash('sha256').update(JSON.stringify(verified.sourceIds)).digest('hex')!==recorded.sourceDigest : JSON.stringify(verified.sourceIds)!==JSON.stringify(recorded.sourceIds))) || (item.step==='triage' ? item.role!=='researcher' : !Array.isArray(grant.allowedSteps) || !grant.allowedSteps.includes(item.step))) return fail('business authorization changed');
        if(!permittedStep(grant,item,group.items))return fail('step outside authorized scope');
        const normalize=p=>path.posix.normalize(p.replaceAll('\\','/')).replace(/\/$/,'').toLowerCase();
        const paths=i=>[i.writeScope??i.binding?.root].flat().filter(nonempty).map(normalize);
        const conflict=visibleGroups.filter(g=>g.project===project).some(g=>g.items.some(other=>other!==item && (other.holdsResource||other.needsCheck||['CLAIMED','DISPATCHED','RUNNING','UNKNOWN'].includes(other.status)) && ((item.resource && item.resource===other.resource) || paths(item).some(a=>paths(other).some(b=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/')))))) || (item.resource && locks[lockKey(project,item.resource)] && (action==='claim' || locks[lockKey(project,item.resource)].attempt!==item.attempt));
        if (conflict) return fail('business mapping conflicts with active work');
      }
      const exact = () => nonempty(input.attempt) && input.attempt === item.attempt && input.version === item.version;
      const needs = fields => fields.every(f => nonempty(input[f]));
      const patch = () => { for (const f of ['next', 'reason', 'checkAt', 'evidence', ...(['start','reconcile'].includes(action)?['instance']:[])]) if (input[f] !== undefined) item[f] = input[f]; };
      if (action==='route'||action==='routeDesign') {
        if(input.decision==='blocked'&&group.items.some(x=>x.depends.includes(id)&&active.has(x.status)))return fail('先核查已启动的后继再登记阻塞');
        if(!strict||!exact()||!assignRoute(group,item,input,{roles,validTime,safe:safeRequirementText}))return fail('去向不匹配。核对原版本和认领、有授权的后继，或提供阻塞负责人、时间和依据。');
        await store.set(threadKey(threadId),state);
        return {ok:true,item,...receiptAdvice()};
      }
      if (action === 'done' && item.status === 'DONE' && exact() && nonempty(input.evidence) && input.evidence === item.evidence) return { ok: true, duplicate: true, item, ...receiptAdvice() };
      if(action==='observe'&&isAuto(item)&&item.status==='DONE'&&exact()&&item.observed?.reason===input.reason&&item.observed.instance===input.instance&&item.observed.attempt===input.attempt)return {ok:true,duplicate:true,item,...receiptAdvice()};
      const wasHolding = item.holdsResource;
      const heldAttempt = item.attempt;
      const stages=item.attempts.find(r=>r.attempt===item.attempt)?.phases;
      if(stages?.some(p=>p.state!=='verified')&&(action==='done'||action==='reconcile'&&input.reason==='done'))return fail('仍有未核实的执行阶段');
      const currentRecord = () => item.attempts.find(x => x.attempt === item.attempt);
      const bound = () => {
        const r = currentRecord();
        return r && r.version === item.version && !item.attemptInvalidated && r.trustedBinding === true && nonempty(item.instance) && r.instance === item.instance && (item.role === 'main' ? item.instance === threadId : !!r.dispatchedAt);
      };
      const completed = () => bound() && (item.role === 'main' || (item.observed?.reason === 'succeeded' && item.observed.attempt === item.attempt && item.observed.instance === item.instance));
      const now = new Date().toISOString();
      if (input.timing !== undefined && ['start', 'observe'].includes(action)) {
        const t = input.timing;
        if (!t || typeof t !== 'object' || Array.isArray(t) || !shortRef(t.source) || !Object.keys(t).every(k => ['start', 'end', 'source'].includes(k)) || (!t.start && !t.end) || (t.start !== undefined && !validTime(t.start)) || (t.end !== undefined && !validTime(t.end)) || (t.start && t.end && Date.parse(t.start) > Date.parse(t.end))) return fail('valid trusted timing and source required');
        const r = item.attempts.find(x => x.attempt === item.attempt);
        if (r && ((r.actualSource && r.actualSource !== t.source) || (r.actualStart && t.start && r.actualStart !== t.start) || (r.actualEnd && t.end && r.actualEnd !== t.end) || ((t.start || r.actualStart) && (t.end || r.actualEnd) && Date.parse(t.start || r.actualStart) > Date.parse(t.end || r.actualEnd)))) return fail('conflicting timing');
      }
      if(strict&&(action==='done'||action==='reconcile'&&input.reason==='done')&&exact()&&completed()){
        const next=transition({...item,project,goal},group.items,group.plan);
        if(['required','due'].includes(next.kind)){
          if(item.role==='main'&&nonempty(input.evidence)&&['RUNNING','WAITING','UNKNOWN'].includes(item.status)&&!currentRecord().awaitingRoute){
            currentRecord().awaitingRoute=true;await store.set(threadKey(threadId),state);
          }
          return {ok:false,code:'route_required',error:'完成前必须登记有授权的后继，或用 route 登记限时阻塞或明确终点。普通 next 文本无效。',handoff:next};
        }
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
        if (strict && !roles.has(item.role)) return fail('invalid role');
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
        if(strict&&item.depends.some(id=>!group.items.some(x=>x.id===id&&released(x))))return fail('前项尚未放行');
        if (strict && item.role === 'main') return fail('main cannot dispatch');
        if (!exact() || item.status !== 'CLAIMED' || input.role !== item.role || !record || record.version !== item.version || item.attemptInvalidated || !nonempty(item.authorization) || (item.resource && (!item.holdsResource || !lock || lock.threadId !== threadId || lock.goal !== goal || lock.id !== id || lock.attempt !== item.attempt))) return fail('current claimed attempt and matching role required');
        item.status = 'DISPATCHED'; record.dispatchedAt = now;
      } else if(action==='stages'||action==='phase'){
        const record=currentRecord();
        if(!strict||!exact()||!bound()||item.role!=='main'||!['RUNNING','WAITING'].includes(item.status)||item.needsCheck)return fail('仅当前主控执行项可记录阶段');
        const runs=[...jobState.pending,...jobState.acknowledged].filter(j=>attached(group,j)&&j.id===id&&j.attempt===item.attempt&&j.version===item.version);
        if(action==='stages'){
          const ids=input.ids;
          if(runs.length||stages||!needs(['authorization'])||!Array.isArray(ids)||!ids.length||ids.length>50||new Set(ids).size!==ids.length||!ids.every(shortRef))return fail('启动前声明唯一阶段清单');
          record.phases=ids.map(id=>({id,state:'pending'}));
        }else{
          if(!stages||runs.length!==1||!nonempty(input.bashId)||runs[0].bashId!==input.bashId||!safeRequirementText(input.evidence)||stages.some(p=>p.evidence===input.evidence))return fail('核对原执行编号和独立阶段证据');
          const phase=stages.find(p=>p.state==='pending');
          if(!phase||phase.id!==input.stage)return fail('按登记顺序核实阶段');
          Object.assign(phase,{state:'verified',evidence:input.evidence,verifiedAt:now,bashId:input.bashId});
        }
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
        if (strict && input.role !== undefined && input.role !== item.role) return fail('use reassign to change role');
        if (terminal.has(item.status) && item.status !== 'DONE') return fail('cancelled task cannot be revised');
        if (!needs(['version', 'reason', 'next']) || input.version === item.version) return fail('new version, reason and next required');
        if(group.plan)group.plan.closed=false;
        item.version = input.version; item.evidence = null; item.authorization = null;
        invalidateDependants(group, id);
        if (active.has(item.status) || item.holdsResource || item.needsCheck) { item.needsCheck = true; if (item.status !== 'PAUSED') item.status = 'UNKNOWN'; }
        else if (item.status !== 'PAUSED') item.status = 'READY';
        patch();
      } else if (action === 'reassign') {
        const record = currentRecord();
        const lock = item.resource && locks[lockKey(project, item.resource)];
        const claimed = item.status === 'CLAIMED';
        if (input.version !== item.version || !needs(['role', 'reason', 'authorization']) || !roles.has(input.role) || item.needsCheck ||
            (!claimed && (!['READY', 'PENDING'].includes(item.status) || item.holdsResource || lock || record?.dispatchedAt || record?.startedAt || item.instance)) ||
            (claimed && (!exact() || !record || record.version !== item.version || record.dispatchedAt || record.startedAt || item.instance ||
              (item.resource && (!item.holdsResource || !lock || lock.threadId !== threadId || lock.goal !== goal || lock.id !== id || lock.attempt !== item.attempt))))) return fail('safe undispatched task and current authorization required');
        if (record) { record.role ??= item.role; record.reassignedAt = now; record.reassignReason = input.reason; }
        item.reassignments ??= [];
        item.reassignments.push({ from: item.role, role: input.role, version: item.version, attempt: item.attempt, reason: input.reason, authorization: input.authorization, at: now });
        item.role = input.role; item.authorization = input.authorization; item.reason = input.reason;
        item.attempt = null; item.instance = null; item.evidence = null; item.holdsResource = false; item.checkAt = null;
        delete item.observed;
        item.status = 'PENDING';

      } else if (action === 'reconcile') {
        if (!(['UNKNOWN', 'WAITING', 'BLOCKED'].includes(item.status) || (item.status === 'CANCELLED' && item.needsCheck)) || !exact() || !needs(['evidence', 'reason']) || !['not_started', 'running', 'done', 'failed'].includes(input.reason)) return fail('reconciliation requires matching attempt, version, evidence and disposition');
        const attemptRecord = item.attempts.find(x => x.attempt === item.attempt);
        const stale = !attemptRecord || attemptRecord.version !== item.version || item.attemptInvalidated;
        if (stale && input.reason === 'running') return fail('stale attempt cannot continue under current acceptance');
        if (input.reason === 'running' && !needs(['instance'])) return fail('instance required');
        if (strict && input.reason === 'running' && (!bound() || input.instance !== item.instance)) return fail('running requires the existing trusted binding');
        if (strict && input.instance !== undefined && input.instance !== item.instance) return fail('cannot rebind an instance');
        if (strict && input.reason === 'done' && !completed()) return fail('trusted successful attempt required');
        if (input.reason !== 'running' && !needs(['next'])) return fail('next required');
        const cancelled = item.status === 'CANCELLED';
        patch(); item.needsCheck = input.reason === 'running' && cancelled;
        if (!cancelled) item.status = stale && input.reason === 'done' ? 'READY' : { not_started: 'READY', running: 'RUNNING', done: 'DONE', failed: 'BLOCKED' }[input.reason];
        if (stale && input.reason === 'done') item.evidence = null;
        if (input.reason !== 'running') item.holdsResource = false;
      } else if (action === 'correctAutoTerminal') {
        const state=await store.get('jobs:'+threadId,{pending:[],acknowledged:[]});
        const rows=[...state.pending,...state.acknowledged].filter(j=>j.project===project&&j.goal===goal&&j.id===id&&j.version===item.version&&j.attempt===item.attempt&&j.bashId===input.bashId);
        if(!strict||!isAuto(item)||item.role!=='main'||item.status!=='DONE'||!exact()||!bound()||input.instance!==item.instance||!nonempty(input.bashId)||rows.length!==1||rows[0].status!=='failed'||!Number.isInteger(rows[0].exitCode)||rows[0].exitCode===0||!rows[0].finishedAt)return fail('matching failed terminal evidence required');
        item.observationConflicts??=[];
        item.observationConflicts.push({observed:item.observed,evidence:item.evidence,at:now,bashId:input.bashId,exitCode:rows[0].exitCode});
        item.observed={at:now,reason:'failed',attempt:item.attempt,instance:item.instance};
        item.status='UNKNOWN';item.needsCheck=true;item.evidence=null;
      } else if (action === 'observe') {
        const record = item.attempts.find(x => x.attempt === item.attempt);
        if (!(item.status === 'RUNNING' || (strict && item.status === 'WAITING') || (strict && item.status === 'UNKNOWN' && item.reason === 'task_output_error' && input.trustedTaskOutput === true)) || !exact() || !needs(['instance']) || input.instance !== item.instance || !record || record.version !== item.version || item.attemptInvalidated || !['succeeded', 'failed'].includes(input.reason) || (strict && !bound())) return fail('observation requires current running attempt, version, instance and reason');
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
        if(strict&&isAuto(item)&&input.reason==='succeeded')completeAuto(item,now);
      } else if (['start', 'wait', 'done', 'block', 'unknown'].includes(action)) {
        if (!exact()) return fail('attempt or version mismatch');
        if (!['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING'].includes(item.status)) return fail('event not allowed in current state');
        if (strict && action === 'start') {
          const r = currentRecord();
          if (!r || r.version !== item.version || item.attemptInvalidated || (item.role === 'main' ? input.instance !== threadId : input.trustedTask !== true || (item.status !== 'RUNNING' && (item.status !== 'DISPATCHED' || !r.dispatchedAt)))) return fail('trusted dispatched start required');
        }
        if (strict && action === 'wait' && !bound()) return fail('wait requires trusted binding');
        if (strict && action === 'done' && !completed()) return fail('trusted successful attempt required');
        if (action === 'start' && item.status === 'RUNNING' && needs(['instance']) && input.instance === item.instance) return { ok: true, duplicate: true, item, ...receiptAdvice() };
        if (action === 'start' && (!needs(['instance']) || !['CLAIMED', 'DISPATCHED'].includes(item.status))) return fail('start requires claimed attempt and instance');
        if (action === 'done' && !needs(['evidence'])) return fail('evidence required');
        if (['wait', 'block', 'unknown'].includes(action) && !needs(['reason', 'next'])) return fail('reason and next required');
        if (action === 'wait' && (!needs(['checkAt']) || !Number.isFinite(Date.parse(input.checkAt)))) return fail('valid checkAt required');
        item.status = { start: 'RUNNING', wait: 'WAITING', done: 'DONE', block: 'BLOCKED', unknown: 'UNKNOWN' }[action];
        patch();
        if (strict && action === 'start') currentRecord().trustedBinding = true;
        if (action === 'done') item.holdsResource = false;
        if (action === 'unknown') item.needsCheck = true;
        if (action === 'block') item.needsCheck = true;
      } else return fail('unknown action');
      const clearObservation = strict ? ['done', 'revise'].includes(action) || (action === 'reconcile' && input.reason !== 'running')
        : ['wait', 'done', 'block', 'unknown', 'reconcile', 'pause', 'cancel', 'revise'].includes(action);
      if (clearObservation) delete item.observed;
      item.updatedAt = now;
      if (item.status === 'READY') item.readyAt = now;
      const record = item.attempts.find(x => x.attempt === item.attempt);
      if (record) {
        if(action==='wait'&&!record.waitingSince)record.waitingSince=now;
        if(record.waitingSince&&item.status!=='WAITING'){record.waitedMs=(record.waitedMs??0)+Date.parse(now)-Date.parse(record.waitingSince);delete record.waitingSince;}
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
        if (locks[lk]?.attempt === heldAttempt && locks[lk]?.threadId === threadId) { delete locks[lk]; await store.set(locksKey, locks); }
      }
      return { ok: true, item, ...receiptAdvice() };
    };
    const result = queue.then(() => store.exclusive ? store.exclusive(run) : run());
    queue = result.then(() => undefined, () => undefined);
    return result.then(clone).catch(() => fail('storage or processing failure'));
  };
}
