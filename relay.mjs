const nonempty = value => typeof value === 'string' && value.trim().length > 0;

export async function recoverOutput(event, ledger) {
  const skipped = { ok: true, marked: false };
  try {
    const ctx = event?.context, args = event?.args, result = event?.result;
    if (event?.tool !== 'TaskOutput' || !nonempty(ctx?.threadId) || ctx.threadId === 'cli' ||
        (ctx.sessionId !== undefined && (typeof ctx.sessionId !== 'string' || ctx.sessionId.startsWith('subagent:'))) ||
        !nonempty(args?.task_id) || result?.task_id !== args.task_id ||
        !['completed', 'failed'].includes(result.status)) return skipped;

    const state = await ledger(ctx.threadId, { action: 'status' });
    if (!state?.ok || !Array.isArray(state.items)) return { ok: false, marked: false };
    const matches = state.items.filter(item => item.status === 'RUNNING' && item.instance === args.task_id);
    if (matches.length !== 1) return skipped;
    const item = matches[0];
    if (item.observed || !nonempty(item.attempt) || !nonempty(item.version) || !nonempty(item.role)) return skipped;
    const equalIfPresent = (value, expected) => value === undefined || value === expected;
    if (![result.threadId, result.parentThreadId, result.parent?.threadId].every(v => equalIfPresent(v, ctx.threadId)) ||
        ![result.agent_id, result.agentId, result.role, result.parent?.agent_id, result.parent?.agentId, result.parent?.role].every(v => equalIfPresent(v, item.role)) ||
        !equalIfPresent(result.attempt, item.attempt) || !equalIfPresent(result.version, item.version) ||
        !equalIfPresent(result.taskId, item.instance) || !equalIfPresent(result.instance, item.instance) ||
        !equalIfPresent(result.project, item.project) || !equalIfPresent(result.goal, item.goal) ||
        !equalIfPresent(result.id, item.id)) return skipped;

    const observed = await ledger(ctx.threadId, {
      action: 'observe', project: item.project, goal: item.goal, id: item.id,
      version: item.version, attempt: item.attempt, instance: item.instance,
      reason: result.status === 'completed' ? 'succeeded' : 'failed'
    });
    return { ok: !!observed?.ok, marked: !!observed?.ok && !observed.duplicate };
  } catch {
    return { ok: false, marked: false };
  }
}
