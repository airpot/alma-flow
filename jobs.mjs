import {isAuto} from './transitions.mjs?v=3.2.0&r=state1';
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const main = ctx => nonempty(ctx?.threadId) && ctx.threadId !== 'cli' &&
  (ctx.sessionId === undefined || (typeof ctx.sessionId === 'string' && !ctx.sessionId.startsWith('subagent:')));
const attemptOf = args => {
  const line = typeof args?.description === 'string' ? args.description.split(/\r?\n/, 1)[0] : '';
  const match = /^flow-attempt=([^\s]+)$/.exec(line);
  return match && uuid.test(match[1]) ? match[1] : null;
};
const identity = (a, b) => ['project', 'goal', 'id', 'attempt', 'version'].every(k => a[k] === b[k]);
const bashId = value => value?.bash_id ?? value?.bashId;
const key = owner => `jobs:${owner}`;

// All ledger reads happen before the store lock: the ledger uses the same lock.
export function createJobs(store, ledger, {verifyLocked=false}={}) {
  let disposed = false;
  const transaction = fn => store.exclusive(fn);
  const stateFor = owner => store.get(key(owner), { pending: [], acknowledged: [] });
  async function active(owner, attempt, launching=false, recovering=false) {
    const state = await ledger(owner, { action: 'status' });
    if (!state?.ok || !Array.isArray(state.items)) throw new Error('ledger unavailable');
    const matches = state.items.filter(i => i.attempt === attempt && (launching ? i.status === 'RUNNING' : ['RUNNING','WAITING','PAUSED','BLOCKED','CANCELLED','UNKNOWN'].includes(i.status) || recovering && i.status==='DONE' && isAuto(i)) &&
      i.role === 'main' && i.instance === owner && !i.attemptInvalidated &&
      ['project', 'goal', 'id', 'version'].every(k => nonempty(i[k])) &&
      (!Array.isArray(i.attempts) || i.attempts.some(a => a.attempt === attempt && a.version === i.version)));
    return matches.length === 1 ? matches[0] : null;
  }
  async function stillOwned(owner,item,launching=false){
    if(!verifyLocked)return true;
    const owners=await store.get('alma-flow:owners',{});
    if(owners[JSON.stringify([item.project,item.goal])]!==owner)return false;
    const raw=await store.get('alma-flow:thread:'+encodeURIComponent(owner),{groups:[]});
    const group=raw.groups.find(g=>g.project===item.project&&g.goal===item.goal);
    const task=group?.items.find(t=>t.id===item.id);
    return task?.role==='main'&&task.instance===owner&&task.attempt===item.attempt&&task.version===item.version&&!task.attemptInvalidated&&
      (!launching||task.status==='RUNNING')&&task.attempts.some(a=>a.attempt===item.attempt&&a.trustedBinding&&a.instance===owner);
  }
  async function before(input, out) {
    if (input?.tool !== 'Bash') return;
    const args = out?.args ?? input.args;
    if (typeof args?.description !== 'string' || !args.description.startsWith('flow-attempt=')) return;
    const attempt = attemptOf(args);
    if (disposed || !main(input.context) || !attempt || typeof ledger !== 'function') { out.cancel = true; return; }
    try {
      const owner = input.context.threadId;
      const item = await active(owner, attempt,true);
      if (!item || disposed) { out.cancel = true; return; }
      await transaction(async () => {
        if (disposed||!await stillOwned(owner,item,true)) { out.cancel = true; return; }
        const state = await stateFor(owner);
        if ([...state.pending, ...state.acknowledged].some(row => row.attempt === attempt)) { out.cancel = true; return; }
        const now = new Date().toISOString();
        state.pending.push({ project: item.project, goal: item.goal, id: item.id, attempt, version: item.version,
          bashId: null, status: 'unknown', startedAt: now, updatedAt: now, finishedAt: null, exitCode: null, timedOut: false });
        await store.set(key(owner), state);
      });
    } catch { out.cancel = true; }
  }
  async function after(event) {
    if (disposed || !main(event?.context) || !['Bash', 'BashOutput'].includes(event.tool)) return;
    const owner = event.context.threadId, args = event.args, result = event.result;
    try {
      let attempt, id;
      if (event.tool === 'Bash') {
        attempt = attemptOf(args); id = bashId(result);
        if (!attempt) return;
      } else {
        id = bashId(args);
        if (!nonempty(id) || bashId(result) !== id) return;
      }
      if ([result?.threadId, result?.parentThreadId, result?.parent?.threadId].some(v => v !== undefined && v !== owner)) return;
      const snapshot = await transaction(() => stateFor(owner));
      const candidates = snapshot.pending.filter(row => event.tool === 'Bash' ? row.attempt === attempt : row.bashId === id);
      if (candidates.length !== 1) return;
      const original = candidates[0];
      const item = await active(owner, original.attempt);
      if (!item || !identity(item, original) || disposed) return;
      if (['project', 'goal', 'id', 'attempt', 'version'].some(k => result?.[k] !== undefined && result[k] !== original[k])) return;
      await transaction(async () => {
        if (disposed||!await stillOwned(owner,item)) return;
        const state = await stateFor(owner);
        const row = state.pending.find(r => identity(r, original));
        if (!row || (event.tool === 'BashOutput' && row.bashId !== id)) return;
        if (event.tool === 'Bash' && row.bashId !== null) return;
        if (event.tool === 'Bash' && nonempty(id) && [...state.pending, ...state.acknowledged].some(r => r !== row && r.bashId === id)) return;
        if (row.finishedAt) return;
        const timedOut = result?.timedOut === true || result?.timed_out === true;
        const running = result?.running === true || result?.status === 'running' || result?.status === 'background' || result?.background === true;
        const exitCode = Number.isInteger(result?.exitCode) ? result.exitCode : Number.isInteger(result?.exit_code) ? result.exit_code : null;
        const completed = ['completed', 'success', 'failed', 'error'].includes(result?.status) || exitCode !== null || (result?.running===false&&(!!result.finishedAt||!!result.signal));
        if(event.tool==='Bash')row.bashId=nonempty(id)?id:'local-'+row.attempt;
        if (timedOut) row.status = 'unknown';
        else if (running) row.status = 'running';
        else if (result?.signal || result?.status === 'failed' || result?.status === 'error' || (exitCode !== null && exitCode !== 0)) row.status = 'failed';
        else if (completed && exitCode === 0) row.status = 'check';
        else row.status = 'unknown';
        row.exitCode = exitCode; row.timedOut = timedOut;
        row.updatedAt = new Date().toISOString();
        if(!running&&(completed||timedOut))row.finishedAt=row.updatedAt;
        await store.set(key(owner), state);
      });
    } catch { /* The next explicit check can inspect the original job. */ }
  }
  async function list(owner) {
    if (disposed || !nonempty(owner)) return [];
    return transaction(async () => structuredClone((await stateFor(owner)).pending));
  }
  async function notice(owner, input) {
    if (disposed || !nonempty(owner) || !nonempty(input?.bashId)) return false;
    const item = await active(owner, input.attempt);
    if (!item || !identity(item, input)) return false;
    return transaction(async () => {
      if (disposed || !await stillOwned(owner, item)) return false;
      const state = await stateFor(owner);
      const matches = state.pending.filter(row => identity(row, input) && row.bashId === input.bashId);
      if (matches.length !== 1 || matches[0].finishedAt || !['running', 'unknown'].includes(matches[0].status)) return false;
      matches[0].status = 'notice';
      matches[0].updatedAt = new Date().toISOString();
      await store.set(key(owner), state);
      return true;
    });
  }
  async function recoverTerminal(owner, input) {
    if (disposed || !nonempty(owner) || !nonempty(input?.bashId) || !Number.isFinite(input.at) || !Number.isInteger(input.exitCode)) return false;
    const item = await active(owner, input.attempt, false, true);
    if (!item || !identity(item, input)) return false;
    return transaction(async () => {
      if (disposed || !await stillOwned(owner, item)) return false;
      const state = await stateFor(owner);
      const all = [...state.pending, ...state.acknowledged].filter(row => row.bashId === input.bashId);
      if (all.length !== 1 || !state.pending.includes(all[0])) return false;
      const row = all[0];
      if (!identity(row, input) || row.finishedAt || !['running', 'unknown', 'notice'].includes(row.status) || !Number.isFinite(Date.parse(row.startedAt)) || input.at < Date.parse(row.startedAt)) return false;
      row.status = input.exitCode === 0 ? 'check' : 'failed';
      row.exitCode = input.exitCode; row.timedOut = false;
      row.updatedAt = new Date().toISOString(); row.finishedAt = new Date(input.at).toISOString();
      await store.set(key(owner), state);
      return true;
    });
  }
  async function ack(owner, input) {
    if (disposed || !nonempty(owner) || !nonempty(input?.evidence) ||
        (Object.hasOwn(input, 'bashId') && !nonempty(input.bashId)) ||
        !['project', 'goal', 'id', 'attempt', 'version'].every(k => nonempty(input[k]))) return { ok: false };
    try {
      const item = await active(owner, input.attempt);
      if (!item || !identity(item, input) || disposed) return { ok: false };
      return await transaction(async () => {
        if (disposed||!await stillOwned(owner,item)) return { ok: false };
        const state = await stateFor(owner);
        const index = state.pending.findIndex(row => identity(row, input) &&
          (row.bashId === null ? !Object.hasOwn(input, 'bashId') : row.bashId === input.bashId));
        if(index<0||state.pending[index].status==='running')return {ok:false,error:'尚未收到匹配的结束回执'};
        const candidate=state.pending[index];
        if(['unknown','notice'].includes(candidate.status)&&input.reason!=='failed')return {ok:false,error:'结果未知，请核实已停止后按 failed 回收'};
        const [row] = state.pending.splice(index, 1);
        row.disposition=['notice','unknown','failed'].includes(row.status)?'failed':'checked';
        row.acknowledgedAt=new Date().toISOString();
        state.acknowledged.push(row);
        await store.set(key(owner), state);
        return { ok: true };
      });
    } catch { return { ok: false }; }
  }
  return { before, after, list, ack, notice, recoverTerminal, dispose() { disposed = true; } };
}
