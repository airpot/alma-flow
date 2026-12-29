/*
 * createWake({ledger, store, send, quote, now}) returns arm, revoke, check,
 * dispose. All operations except dispose return promises with {ok, error?}.
 * arm(thread, input) accepts project, goal, id, version, attempt, authorization,
 * evidence, expiresAt (ISO timestamp), budget, maxCost and currency. The host
 * must obtain and verify per-item user authorization and evidence out of band;
 * strings supplied by a model are not proof. The host must also provide an
 * independent trusted quote(thread, input), and enforce its bound at send.
 * The fixed send(thread, message) adapter must not exceed that bound. A quote
 * alone cannot enforce provider costs. No adapters are installed here.
 * store.get/set must be durable and store.exclusive must serialize transactions
 * across every process sharing the store. A failed write is an unknown outcome
 * and fails closed. Permissions live only in memory; consumption is durable.
 * The host calls check on a reminder and must serialize ledger state changes,
 * revocation and delivery at its boundary if it needs atomic stop vs send.
 * No timer, model call, external messaging, or recovery of grants is provided.
 */
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const fields = ['project','goal','id','version','attempt','authorization','evidence','currency'];
const fail = error => ({ok:false,error});
const key = (thread, i) => `alma-flow-v2:wake:${JSON.stringify([thread,i.project,i.goal,i.id,i.version,i.attempt])}`;
const fixedMessage = 'A task event needs review.';

export function createWake({ledger, store, send, quote, bounded=false, now = Date.now} = {}) {
  let disposed = false;
  const grants = new Map();
  const validTime = i => {
    const t = now(), end = typeof i.expiresAt === 'string' ? Date.parse(i.expiresAt) : NaN;
    return Number.isFinite(t) && Number.isFinite(end) && end > t && end - t <= 900000;
  };
  const validInput = (thread, i) => nonempty(thread) && i && typeof i === 'object' && fields.every(f => nonempty(i[f])) &&
    Number.isFinite(i.budget) && i.budget >= 0 && Number.isFinite(i.maxCost) && i.maxCost >= 0 && validTime(i);
  const equipped = () => typeof ledger === 'function' && typeof send === 'function' && typeof quote === 'function' &&
    typeof now === 'function' && store && typeof store.get === 'function' && typeof store.set === 'function' && typeof store.exclusive === 'function';
  const quoted = async (thread, i) => {
    const q = await quote(thread, {...i});
    return q && Number.isFinite(q.maxCost) && q.maxCost >= 0 && q.currency === i.currency && q.maxCost <= i.budget && q.maxCost <= i.maxCost;
  };
  const locate = (state, i, ready) => {
    if (!state?.ok || !Array.isArray(state.items) || !Array.isArray(state.next)) return false;
    const items = state.items.filter(x => x.project === i.project && x.goal === i.goal && x.id === i.id);
    const rows = state.next.filter(x => x.project === i.project && x.goal === i.goal && x.id === i.id);
    if (items.length !== 1 || rows.length !== 1) return false;
    const x = items[0], row = rows[0];
    if (x.version !== i.version || x.attempt !== i.attempt || x.attemptInvalidated || !nonempty(x.instance) ||
        !Array.isArray(x.attempts) || !x.attempts.some(a => a.attempt === i.attempt && a.version === i.version && nonempty(a.startedAt) && a.instance === x.instance) ||
        !['RUNNING','WAITING'].includes(x.status) || row.diagnostic === 'orphan_lock') return false;
    if (!ready) return true;
    if (row.kind !== 'check') return false;
    if (x.status === 'WAITING') return Number.isFinite(Date.parse(x.checkAt)) && Date.parse(x.checkAt) <= now();
    return x.observed?.attempt === i.attempt && x.observed?.instance === x.instance && ['succeeded','failed'].includes(x.observed?.reason);
  };
  return {
    async arm(thread, input) {
      if (disposed || !equipped() || !validInput(thread, input)) return fail('invalid or unavailable permission');
      const i = Object.fromEntries([...fields,'expiresAt','budget','maxCost'].map(f => [f,input[f]]));
      const k = key(thread, i), grant = {thread, input:i};
      // Replacing a grant immediately invalidates an earlier pending operation.
      grants.delete(k);
      grants.set(k, grant);
      try {
        if (!await quoted(thread,i) || !validTime(i) || !locate(await ledger(thread,{action:'status'}),i,false) ||
            await store.exclusive(async()=>!!await store.get(k,false)) || disposed || grants.get(k) !== grant || !validTime(i)) {
          if (grants.get(k) === grant) grants.delete(k);
          return fail('authorization, attempt or cost rejected');
        }
        grant.active = true;
        return {ok:true};
      } catch {
        if (grants.get(k) === grant) grants.delete(k);
        return fail('authorization check failed');
      }
    },
    async revoke(thread, input) {
      if (!nonempty(thread) || !input || !['project','goal','id','version','attempt'].every(f=>nonempty(input[f]))) return fail('invalid identity');
      grants.delete(key(thread,input));
      return {ok:true};
    },
    async check(thread) {
      if (disposed || !nonempty(thread) || !equipped()) return fail('unavailable');
      for (const [k, grant] of grants) {
        if (grant.thread !== thread || !grant.active) continue;
        const i = grant.input;
        try {
          if (!validTime(i) || !await quoted(thread,i)) {
            if (grants.get(k) === grant) grants.delete(k);
            continue;
          }
          const state = await ledger(thread,{action:'status'});
          if (disposed || grants.get(k) !== grant || !validTime(i) || !locate(state,i,false)) {
            if (grants.get(k) === grant) grants.delete(k);
            continue;
          }
          if (!locate(state,i,true)) continue;
          const consumed = await store.exclusive(async()=>{
            if (disposed || grants.get(k) !== grant || !validTime(i) || await store.get(k,false)) return false;
            await store.set(k,true);
            return true;
          });
          if (!consumed) { if (grants.get(k) === grant) grants.delete(k); continue; }
          const latest = await ledger(thread,{action:'status'});
          const permitted = !disposed && grants.get(k) === grant && validTime(i) && locate(latest,i,true);
          if (grants.get(k) === grant) grants.delete(k);
          if (permitted) {
            if (bounded) await send(thread,fixedMessage,{...i});
            else await send(thread,fixedMessage);
          }
        } catch {
          if (grants.get(k) === grant) grants.delete(k);
        }
      }
      return {ok:true};
    },
    dispose() { disposed = true; grants.clear(); }
  };
}
