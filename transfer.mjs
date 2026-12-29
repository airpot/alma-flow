import { createHash, randomUUID } from 'node:crypto';

// Mutations require a shared exclusive lock and explicit host verification.
const fail = error => ({ ok: false, error });
const ref = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256 &&
  /^[\p{L}\p{N} ._\-]+$/u.test(value) && !/\b(?:token|pass\x77ord|secret|api[ _-]?key|bearer)\b/i.test(value);
const fields = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).every(k => keys.includes(k));

function validate(manifest) {
  if (!fields(manifest, ['project', 'goal', 'version', 'items']) ||
      ![manifest.project, manifest.goal, manifest.version].every(ref) ||
      !Array.isArray(manifest.items) || !manifest.items.length || manifest.items.length > 100) return false;
  const ids = new Set();
  for (const item of manifest.items) {
    if (!fields(item, ['id', 'role', 'stage', 'next', 'depends', 'resource']) ||
        ![item.id, item.role, item.stage, item.next].every(ref) ||
        !(item.resource == null || ref(item.resource)) || !Array.isArray(item.depends) ||
        item.depends.length > 100 || !item.depends.every(ref) ||
        new Set(item.depends).size !== item.depends.length || ids.has(item.id)) return false;
    ids.add(item.id);
  }
  const items = new Map(manifest.items.map(item => [item.id, item]));
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (!items.has(id) || visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    for (const dep of items.get(id).depends) if (!visit(dep)) return false;
    visiting.delete(id); visited.add(id); return true;
  }
  return [...ids].every(visit);
}

const threadKey = id => `alma-flow-v2:thread:${encodeURIComponent(id)}`;
const ownerKey = (project, goal) => JSON.stringify([project, goal]);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const copy = value => JSON.parse(JSON.stringify(value));
const active = new Set(['CLAIMED', 'DISPATCHED', 'RUNNING', 'WAITING', 'UNKNOWN']);
const revision=group=>{
  const versions=group.items.map(i=>[i.id,i.version]);
  const first=versions[0]?.[1];
  return ref(first)&&versions.every(v=>v[1]===first)?first:'scope-'+digest(versions);
};
const safeGroup = (group, locks, source) => group.items.every(item => !active.has(item.status) && !item.needsCheck && !item.holdsResource) &&
  !Object.values(locks).some(lock => lock.threadId === source && lock.goal === group.goal);

export function createTransfer(store, { verify } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') throw new TypeError('store.get and store.set are required');
  return async (threadId, input) => {
    if (typeof threadId !== 'string' || !threadId.trim() || !input || typeof input !== 'object' || Array.isArray(input)) return fail('threadId and input required');
    if (input.action === 'preview') {
      if (!validate(input.manifest)) return fail('invalid or unsafe manifest');
      return {ok:true,project:input.manifest.project,goal:input.manifest.goal,version:input.manifest.version,items:input.manifest.items.length,candidates:input.manifest.items.map(({id,stage,role,depends})=>({id,stage,role,depends})),conflict:'ownership-unverified',required:['source-check','user-confirmation','workspace-check','new-authorization'],write:false};
    }
    if (input.action === 'project') {
      if (!ref(input.project)) return fail('project required');
      try {
        const read = async () => {
          const owners = await store.get('alma-flow-v2:owners', {});
          const state = await store.get(`alma-flow-v2:thread:${encodeURIComponent(threadId)}`, { groups: [] });
          const groups = state.groups.filter(g => g.project === input.project && owners[JSON.stringify([g.project, g.goal])] === threadId);
          return { ok: true, project: input.project, goals: groups.map(g => ({ goal: g.goal, transferVersion: revision(g), items: g.items.length, statuses: g.items.reduce((counts, item) => { const status = item.status; if (typeof status === 'string') counts[status] = (counts[status] || 0) + 1; return counts; }, Object.create(null)) })) };
        };
        return store.exclusive ? await store.exclusive(read) : await read();
      } catch { return fail('storage failure'); }
    }
    if (['import', 'offer', 'accept'].includes(input.action)) {
      if (typeof verify !== 'function' || typeof store.exclusive !== 'function') return fail('trusted verification and safe transfer are unavailable');
      if (![input.project, input.goal, input.version, input.authorization, input.evidence].every(ref)) return fail('project, goal, version, authorization and evidence required');
      try {
        return await store.exclusive(async () => {
          const owners = copy(await store.get('alma-flow-v2:owners', {}));
          const scope = ownerKey(input.project, input.goal);
          if (input.action === 'import') {
            if (!validate(input.manifest) || input.manifest.project !== input.project || input.manifest.goal !== input.goal || input.manifest.version !== input.version || Object.hasOwn(owners, scope)) return fail('invalid manifest or existing owner');
            const state = copy(await store.get(threadKey(threadId), { groups: [] }));
            let group = state.groups.find(g => g.project === input.project && g.goal === input.goal);
            if (group) {
              const { importFingerprint, ...staged } = group;
              if (!importFingerprint || staged.importManifest !== digest(input.manifest) || digest(staged) !== importFingerprint) return fail('existing group');
            }
            if (await verify(threadId, input, { sourceThread: null, targetThread: threadId, group: copy(input.manifest) }) !== true) return fail('verification rejected');
            if (!group) {
              const now = new Date().toISOString();
              group = { project: input.project, goal: input.goal, threadId, importManifest: digest(input.manifest), items: input.manifest.items.map(item => ({ ...copy(item), version: input.version, authorization: null, binding: null, resource: item.resource ?? null, status: 'PENDING', attempt: null, instance: null, evidence: null, reason: null, checkAt: null, holdsResource: false, needsCheck: false, createdAt: now, readyAt: null, updatedAt: now, attempts: [] })) };
              group.importFingerprint = digest(group);
              state.groups.push(group);
              await store.set(threadKey(threadId), state);
            }
            owners[scope] = threadId;
            await store.set('alma-flow-v2:owners', owners);
            return { ok: true, project: input.project, goal: input.goal, items: group.items.length };
          }
          let sourceThread, targetThread, offer;
          if (input.action === 'offer') {
            sourceThread = threadId; targetThread = input.targetThread;
            if (!ref(targetThread) || targetThread === sourceThread || owners[scope] !== sourceThread) return fail('owner and target required');
          } else {
            if (!ref(input.offerId)) return fail('offer required');
            offer = await store.get(`alma-flow-v2:offer:${input.offerId}`, null);
            if (!offer || offer.targetThread !== threadId || offer.project !== input.project || offer.goal !== input.goal || offer.version !== input.version || offer.expiresAt <= Date.now()) return fail('invalid or expired offer');
            sourceThread = offer.sourceThread; targetThread = threadId;
            if (owners[scope] !== sourceThread) return fail('source no longer owns group');
          }
          const sourceState = await store.get(threadKey(sourceThread), { groups: [] });
          const group = sourceState.groups.find(g => g.project === input.project && g.goal === input.goal);
          const locks = await store.get('alma-flow-v2:locks', {});
          if (!group || !safeGroup(group, locks, sourceThread)) return fail('group has active or unresolved work');
          if (!group.items.length || revision(group)!==input.version) return fail('actual version mismatch; split or reconcile the scope first');
          const catalog=await store.get('alma-flow-v2:catalog:'+encodeURIComponent(input.project),{items:[],scopes:[]});
          const fingerprint = digest([group,catalog.items.filter(i=>i.goal===input.goal),catalog.scopes.filter(s=>s.goals.includes(input.goal))]);
          if (offer && offer.fingerprint !== fingerprint) return fail('source changed');
          if (await verify(threadId, input, { sourceThread, targetThread, group: copy(group) }) !== true) return fail('verification rejected');
          if (input.action === 'offer') {
            const offerId = randomUUID();
            const expiresAt = Date.now() + 5 * 60 * 1000;
            await store.set(`alma-flow-v2:offer:${offerId}`, { sourceThread, targetThread, project: input.project, goal: input.goal, version: input.version, fingerprint, expiresAt });
            return { ok: true, offerId, expiresAt };
          }
          const targetState = copy(await store.get(threadKey(targetThread), { groups: [] }));
          const existing = targetState.groups.find(g => g.project === input.project && g.goal === input.goal);
          const staged = copy(group); staged.threadId = targetThread; staged.transferOffer = input.offerId;
          for (const item of staged.items) if (item.status !== 'DONE') item.authorization = null;
          if (existing && digest(existing) !== digest(staged)) return fail('target group already exists or staging changed');
          if (!existing) {
            targetState.groups.push(staged);
            await store.set(threadKey(targetThread), targetState);
          }
          owners[scope] = targetThread;
          await store.set('alma-flow-v2:owners', owners);
          return { ok: true, project: input.project, goal: input.goal, sourceThread, targetThread };
        });
      } catch { return fail('storage or verification failure'); }
    }
    return fail('unknown action');
  };
}
