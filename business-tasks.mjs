import { createHash } from 'node:crypto';
import path from 'node:path';

const verified = new WeakSet();
const snapshots = new WeakMap();
const qualifiedSnapshots = new WeakMap();
export function isQualifiedSnapshot(snapshot) {
  try { return qualifiedSnapshots.has(snapshot) && qualifiedSnapshots.get(snapshot) === JSON.stringify(snapshot); } catch { return false; }
}
const terminal = new Set(['done', 'archived', 'merged', 'cancelled']);
const states = new Set(['proposed', 'planned', 'active', 'review', 'done', 'blocked', 'archived', 'merged', 'cancelled']);
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 256;
const hash = value => createHash('sha256').update(value).digest('hex');

export function normalizeBusinessSnapshot(raw, { scope, now } = {}) {
  const base = {
    project: scope?.project ?? null, goal: scope?.goal ?? null, version: scope?.version ?? null,
    source: null, revision: null, digest: null, readAt: now ?? new Date().toISOString(),
    snapshotId: null, complete: false, total: 0, ready: [], tasks: [], blocked: [], unknownIds: [], reviewIds: [],
    reason: 'source_unavailable',
  };
  if (!raw || !verified.has(raw)) return base;
  const tasks = raw.items.map(item => ({ id: item.id, state: item.state, cardRevision: hash(JSON.stringify(item)), project: scope.project, goal: scope.goal, version: scope.version, status: item.state }));
  const open = tasks.filter(task => !terminal.has(task.state));
  const reviewIds = open.filter(task => task.state !== 'blocked').map(task => task.id);
  const snapshot = {
    ...base, source: raw.source, revision: raw.digest, digest: raw.digest, snapshotId: raw.digest,
    complete: true, reason: undefined, tasks, unknownIds: open.map(task => task.id), reviewIds,
    blocked: open.filter(task => task.state === 'blocked').map(task => task.id),
  };
  snapshots.set(snapshot, JSON.stringify(snapshot));
  return snapshot;
}

export function qualifyBusinessSnapshot(snapshot, state) {
  const base = { ...snapshot, ready: [], total: 0 };
  let unchanged = false;
  try { unchanged = snapshots.has(snapshot) && snapshots.get(snapshot) === JSON.stringify(snapshot); } catch {}
  if (!unchanged || snapshot.complete !== true || !Array.isArray(snapshot.tasks) ||
      !state || state.ok !== true || !['plans', 'items', 'next', 'jobs'].every(k => Array.isArray(state[k]))) {
    return { ...base, complete: false, reason: 'qualification_unavailable' };
  }
  const plans = state.plans.filter(p => p && p.closed === false);
  const plan = plans.length === 1 ? plans[0] : null;
  const same = item => item && ['project', 'goal', 'version'].every(k => item[k] === snapshot[k]);
  const planValid = plan && same(plan) && Array.isArray(plan.ids) && new Set(plan.ids).size === plan.ids.length;
  const find = id => {
    const matches = state.items.filter(i => i?.project === snapshot.project && i.goal === snapshot.goal && i.id === id);
    return matches.length === 1 && same(matches[0]) ? matches[0] : null;
  };
  const bound = id => { const item = find(id); return planValid && plan.ids.includes(id) && item?.origin === 'formal' ? item : null; };
  const safeText = value => text(value) && value.trim().length > 0;
  const hasScope = item => safeText(item.binding?.root) || safeText(item.writeScope) ||
    (Array.isArray(item.writeScope) && item.writeScope.length > 0 && item.writeScope.every(safeText));
  const dependenciesDone = item => {
    const visiting = new Set();
    const visited = new Set();
    const visit = node => {
      if (!node || !Array.isArray(node.depends) || visiting.has(node.id)) return false;
      if (visited.has(node.id)) return true;
      visiting.add(node.id);
      for (const id of node.depends) {
        const dep = find(id);
        if (!dep || dep.origin!=='formal'||dep.needsCheck||dep.attemptInvalidated||!plan.ids.includes(id) || dep.status !== 'DONE' || (item.businessId && !safeText(dep.evidence)) || !visit(dep)) return false;
      }
      visiting.delete(node.id); visited.add(node.id); return true;
    };
    return visit(item);
  };
  const held=state.items.filter(i=>i.project===snapshot.project && (i.holdsResource||i.needsCheck||['RUNNING','CLAIMED','DISPATCHED','UNKNOWN'].includes(i.status)));
  const paths=i=>[i.writeScope??i.binding?.root].flat().filter(safeText).map(s=>{
    const normalized=path.posix.normalize(s.replaceAll('\\','/')).replace(/\/$/,'');
    return /^[a-z]:/i.test(normalized)?normalized.toLowerCase():normalized;
  });
  const conflicts=(a,b)=> a!==b && ((a.resource && a.resource===b.resource) ||
    paths(a).some(x=>paths(b).some(y=>x===y||x.startsWith(y+'/')||y.startsWith(x+'/'))));
  const candidates = [];
  const reviewIds = [];
  const unknownIds = [];
  const excluded = [];
  for (const card of snapshot.tasks) {
    if (terminal.has(card.state)) {
      if (state.items.some(i=>i?.businessId===card.id && same(i) && i.origin==='formal' && (Object.hasOwn(i, 'cardRevision') && i.cardRevision !== card.cardRevision || i.status!=='DONE' || !safeText(i.evidence) || i.needsCheck || i.attemptInvalidated))) { reviewIds.push(card.id); unknownIds.push(card.id); }
      continue;
    }
    if (card.state==='blocked') {
      if (state.items.some(i => i?.businessId === card.id && same(i) && i.origin === 'formal' && (Object.hasOwn(i, 'cardRevision') ? i.cardRevision !== card.cardRevision : i.revision !== snapshot.revision))) { reviewIds.push(card.id); unknownIds.push(card.id); }
      continue;
    }
    const mapped = state.items.filter(i => (i?.businessId === card.id && (!plan?.automatic || i.id !== card.id) && (Object.hasOwn(i, 'cardRevision') ? i.cardRevision === card.cardRevision : i.revision === snapshot.revision) || !plan?.automatic && !i?.businessId && i?.id === card.id) && bound(i.id) === i);
    if (!mapped.length) { reviewIds.push(card.id); unknownIds.push(card.id); continue; }
    for (const item of mapped) {
      if (item.status === 'DONE') {
        if (!safeText(item.evidence) || item.needsCheck || item.attemptInvalidated) { reviewIds.push(card.id); unknownIds.push(card.id); }
        continue;
      }
      const next = state.next.filter(n => n?.project === snapshot.project && n.goal === snapshot.goal && n.id === item.id);
      const job = state.jobs.some(j => j?.project === snapshot.project && j.goal === snapshot.goal && j.id === item.id);
      const conflict = item.resource && state.items.some(other => other !== item && other.project === item.project && other.resource === item.resource && other.holdsResource);
      if (item.status === 'READY' && safeText(item.authorization) && (item.step==='triage' && item.role==='researcher' || hasScope(item)) && !item.needsCheck && !item.holdsResource &&
          !item.attemptInvalidated && !job && !conflict && !held.some(other=>conflicts(item,other)) && next.length === 1 && next[0].kind === 'ready' && dependenciesDone(item)) {
        candidates.push(item);
      } else {
        const reason = item.status !== 'READY' ? 'status_not_ready' : !safeText(item.authorization) ? 'authorization_missing' :
          !(item.step==='triage' && item.role==='researcher' || hasScope(item)) ? 'scope_missing' :
          item.needsCheck || item.attemptInvalidated ? 'needs_check' : item.holdsResource || conflict || held.some(other=>conflicts(item,other)) ? 'resource_held' :
          job ? 'job_in_flight' : next.length !== 1 || next[0].kind !== 'ready' ? 'not_ready_or_paused' : 'dependency_unresolved';
        excluded.push({id:item.id, reason, recheck:'qualification_inputs_change'});
      }
    }
  }
  if (!planValid) return { ...base, complete: false, reason: 'qualification_unavailable', reviewIds, unknownIds };
  // Resolve each connected conflict group independently; small groups can be
  // searched exactly, while large groups use a deterministic maximal choice.
  const compare = (a,b) => String(a.readyAt ?? '').localeCompare(String(b.readyAt ?? '')) || a.id.localeCompare(b.id);
  candidates.sort(compare);
  const remaining = new Set(candidates), selected = [];
  while (remaining.size) {
    const group = [remaining.values().next().value]; remaining.delete(group[0]);
    for (let i=0; i<group.length; i++) for (const item of remaining) if (conflicts(group[i],item)) { group.push(item); remaining.delete(item); }
    group.sort(compare);
    let chosen = [];
    if (group.length <= 18) {
      const search = (index, current) => {
        if (current.length + group.length - index < chosen.length) return;
        if (index === group.length) { if (current.length > chosen.length) chosen = [...current]; return; }
        if (current.every(item => !conflicts(item,group[index]))) { current.push(group[index]); search(index+1,current); current.pop(); }
        search(index+1,current);
      };
      search(0, []);
    } else {
      for (const item of [...group].sort((a,b) => group.filter(x=>conflicts(a,x)).length - group.filter(x=>conflicts(b,x)).length || compare(a,b)))
        if (chosen.every(x=>!conflicts(item,x))) chosen.push(item);
    }
    selected.push(...chosen);
  }
  selected.sort(compare);
  const ready = selected.map(item => ({ id: item.id, ...(item.businessId ? {businessId:item.businessId, step:item.step, revision:item.revision} : {}), project: snapshot.project, goal: snapshot.goal, version: snapshot.version }));
  const blocked = [...snapshot.blocked, ...excluded, ...candidates.filter(item=>!selected.includes(item)).map(item=>({id:item.id, reason:'same_round_conflict', conflicts:selected.filter(other=>conflicts(item,other)).map(other=>other.id), recheck:'selection_or_resource_changes'}))];
  const result = { ...base, qualified:true, ready, total: ready.length, reviewIds, unknownIds, blocked };
  qualifiedSnapshots.set(result, JSON.stringify(result));
  return result;
}

export async function readBusinessSnapshot({ scope, root, host, readFile, readConsistentBatch, lastTrustedSnapshot, now, projectName = scope?.project } = {}) {
  const unavailable = () => {
    let trusted = false;
    try { trusted = snapshots.has(lastTrustedSnapshot) && snapshots.get(lastTrustedSnapshot) === JSON.stringify(lastTrustedSnapshot) &&
      ['project','goal','version'].every(k => lastTrustedSnapshot[k] === scope?.[k]); } catch {}
    const base = normalizeBusinessSnapshot(null, { scope, now });
    const expectedSource = `${host || 'local'}:${(/^[A-Za-z]:[\\/]/.test(root || '') || root?.startsWith('\\\\') ? path.win32 : path.posix).join(root || '', '.agent', 'task-board', 'index.json')}`;
    if (trusted && lastTrustedSnapshot.source === expectedSource) base.lastTrusted = Object.fromEntries(['source','revision','digest','snapshotId','readAt'].map(k => [k,lastTrustedSnapshot[k]]));
    return base;
  };
  if (!scope || !['project', 'goal', 'version'].every(key => text(scope[key])) || !text(projectName) || !text(root) || typeof readFile !== 'function') return unavailable();
  const paths = /^[A-Za-z]:[\\/]/.test(root) || root.startsWith('\\\\') ? path.win32 : path.posix;
  if (!paths.isAbsolute(root)) return unavailable();
  const indexPath = paths.join(root, '.agent', 'task-board', 'index.json');
  try {
    // A batch provider is a trusted adapter: it must return one atomic source snapshot,
    // not independently read files or merely label mutable reads as consistent.
    const batch = typeof readConsistentBatch === 'function' ? await readConsistentBatch({root, host, scope}) : null;
    const get = batch ? async file => batch[paths.relative(root, file).replaceAll('\\','/')] : readFile;
    const first = await get(indexPath);
    if (typeof first !== 'string') return unavailable();
    const index = JSON.parse(first);
    if (index.schema !== 'agent-task-board-shards-v1' || index.board_schema !== 'agent-task-board-v1' || index.meta?.project_name !== projectName || !Array.isArray(index.shards)) return unavailable();
    if (index.shards.some(shard => !shard || !['active', 'retired'].includes(shard.status))) return unavailable();
    const active = index.shards.filter(shard => shard?.status === 'active');
    const partial = active.length > 1 && !batch;
    const shards = [];
    const owners = new Set();
    const items = [];
    const ids = new Set();
    const contents = [];
    for (const entry of active) {
      if (!text(entry.owner) || !/^[A-Za-z0-9_-]+$/.test(entry.owner) || owners.has(entry.owner) || entry.path !== `.agent/task-board/shards/${entry.owner}.json`) return unavailable();
      owners.add(entry.owner);
      const shardPath = paths.join(root, ...entry.path.split('/'));
      try {
        const content = await get(shardPath);
        if (typeof content !== 'string') throw Error('missing shard');
        const shard = JSON.parse(content);
        if (shard.schema !== 'agent-task-board-shard-v1' || shard.owner !== entry.owner || !Array.isArray(shard.items)) throw Error('invalid shard');
        const shardIds = new Set();
        for (const item of shard.items) {
          if (!item || !text(item.id) || /[\u0000-\u001f\u007f-\u009f]/.test(item.id) || ids.has(item.id) || shardIds.has(item.id) || !states.has(item.state)) throw Error('invalid item');
          shardIds.add(item.id);
        }
        for (const item of shard.items) { ids.add(item.id); items.push(item); }
        shards.push({owner:entry.owner, path:entry.path, status:'observed', digest:hash(content), ids:[...shardIds]});
        contents.push([shardPath, content]);
      } catch {
        if (!partial) return unavailable();
        shards.push({owner:entry.owner, path:entry.path, status:'unknown', reason:'shard_unavailable_or_invalid'});
      }
    }
    if (partial) return {...unavailable(), source:`${host || 'local'}:${indexPath}`, reason:'board_consistency_unknown', shards};
    if (!batch) {
      for (const [shardPath, content] of contents) if (await readFile(shardPath) !== content) return unavailable();
      if (await readFile(indexPath) !== first) return unavailable();
    }
    const digest = hash(JSON.stringify([first, contents.map(([, content]) => content)]));
    const raw = { items, digest, source: `${host || 'local'}:${indexPath}` };
    verified.add(raw);
    return normalizeBusinessSnapshot(raw, { scope, now });
  } catch {
    return unavailable();
  }
}
