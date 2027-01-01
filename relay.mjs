import { receiptIdentityMatches } from './receipts.mjs?v=3.5.0';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export async function recoverOutput(event, ledger, listRuns) {
  const skipped = { ok: true, marked: false };
  try {
    const ctx = event?.context, args = event?.args, result = event?.result;
    if (event?.tool !== 'TaskOutput' || !nonempty(ctx?.threadId) || ctx.threadId === 'cli' ||
        (ctx.sessionId !== undefined && (typeof ctx.sessionId !== 'string' || ctx.sessionId.startsWith('subagent:'))) ||
        !nonempty(args?.task_id) || result?.task_id !== args.task_id ||
        !['completed', 'failed'].includes(result.status)) return skipped;

    const state = await ledger(ctx.threadId, { action: 'status' });
    if (!state?.ok || !Array.isArray(state.items)) return { ok: false, marked: false };
    const matches = state.items.filter(item => (['RUNNING','WAITING'].includes(item.status) || item.status === 'UNKNOWN' && item.reason === 'task_output_error') && item.instance === args.task_id);
    if (matches.length !== 1) return skipped;
    const item = matches[0];
    if (item.observed || !nonempty(item.attempt) || !nonempty(item.version) || !nonempty(item.role)) return skipped;
    if (!receiptIdentityMatches(result, item, ctx.threadId)) return skipped;

    const late = item.status === 'UNKNOWN';
    if (late) {
      const bindings = state.items.flatMap(i => (i.attempts || []).filter(a => a.instance === item.instance));
      const a = bindings[0];
      if (!listRuns || bindings.length !== 1 || !a || a.attempt !== item.attempt || a.version !== item.version || a.trustedBinding !== true || item.attemptInvalidated) return skipped;
      const runs = await listRuns();
      if (!Array.isArray(runs)) return skipped;
      const originals = runs.filter(run => run?.id === item.instance);
      const run = originals[0];
      if (originals.length !== 1 || run.parentThreadId !== ctx.threadId || run.state !== result.status || run.updatedAt !== result.updatedAt || !receiptIdentityMatches(run, item, ctx.threadId, true)) return skipped;
      const [sent,start,seen,end] = [a.dispatchedAt,run.startedAt,a.startedAt,run.updatedAt].map(x => Date.parse(x));
      if (!(sent <= start && start <= seen && seen <= end && end <= Date.now())) return skipped;
    }

    // A resumed task retains its id, but Alma records a fresh launch time.
    // Require the original attempt-bound launch and an independent matching host snapshot.
    const reused=item.attempts?.some(a=>a.attempt!==item.attempt&&a.instance===item.instance);
    if(reused){
      const a=item.attempts.find(x=>x.attempt===item.attempt);
      if(!listRuns||!a?.trustedBinding||a.version!==item.version||a.instance!==item.instance||item.attemptInvalidated||
        state.items.some(i=>i!==item&&(i.instance===item.instance||i.attempts?.some(x=>x.instance===item.instance))))return skipped;
      const matches=(await listRuns()).filter(x=>x.id===item.instance);
      const run=matches[0];
      if(matches.length!==1||run.parentThreadId!==ctx.threadId||run.state!==result.status||run.updatedAt!==result.updatedAt||!receiptIdentityMatches(run,item,ctx.threadId,true))return skipped;
      const [sent,start,seen,end]=[a.dispatchedAt,run.startedAt,a.startedAt,run.updatedAt].map(x=>Date.parse(x));
      if(!(sent<=start&&start<=seen&&start<=end&&end<=Date.now()))return skipped;
    }
    const observed = await ledger(ctx.threadId, {
      action: 'observe', project: item.project, goal: item.goal, id: item.id,
      version: item.version, attempt: item.attempt, instance: item.instance,
      ...(reused?{boundReceipt:true}:{}),
      ...(late?{trustedTaskOutput:true}:{}),
      reason: result.status === 'completed' ? 'succeeded' : 'failed'
    });
    return { ok: !!observed?.ok, marked: !!observed?.ok && !observed.duplicate };
  } catch {
    return { ok: false, marked: false };
  }
}
