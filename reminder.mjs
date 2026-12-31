// This component only reads the active thread. The host must call refresh after
// each ledger change and on re-entry; it owns the fixed, data-free notification.
export function createReminder({ledger, notify, now = Date.now, mergeMs = 50} = {}) {
  if (typeof ledger !== 'function' || typeof notify !== 'function') throw new TypeError('ledger and notify are required');
  if (!Number.isFinite(mergeMs) || mergeMs < 0) throw new TypeError('mergeMs must be nonnegative');
  let disposed = false, generation = 0, timer = null, thread = null;
  // Once full, suppress new events to preserve idempotence until disposal.
  const seen = new Map(), limit = 4096;
  const cancelTimer = () => { if (timer !== null) clearTimeout(timer); timer = null; };
  const key = (id, i, type, value) => JSON.stringify([id, i.project, i.goal, i.id, i.version, i.attempt, type, value]);
  const valid = i => typeof i.attempt === 'string' && !!i.attempt && typeof i.version === 'string' && !!i.version && !i.attemptInvalidated && Array.isArray(i.attempts) && i.attempts.some(a => a.attempt === i.attempt && a.version === i.version);
  function examine(state, id) {
    const ready = []; let future = Infinity;
    if (!state?.ok || !Array.isArray(state.items) || !Array.isArray(state.next)) return {ready, future};
    const time = now();
    for (const i of state.items) {
      if (!valid(i)) continue;
      const row = state.next.find(n => n.project === i.project && n.goal === i.goal && n.id === i.id);
      if (!row || row.diagnostic === 'orphan_lock') continue;
      if (['RUNNING','WAITING'].includes(i.status) && row.kind === 'check' && i.observed && i.instance && i.observed.attempt === i.attempt && i.observed.instance === i.instance && ['succeeded','failed'].includes(i.observed.reason)) {
        const k = key(id, i, 'observed', [i.observed.at, i.observed.reason, i.instance]);
        if (!seen.has(k) && ready.length < limit - seen.size) ready.push(k);
      } else if (i.status === 'WAITING') {
        const due = Date.parse(i.checkAt);
        if (!Number.isFinite(due)) continue;
        const k = key(id, i, 'wait', i.checkAt);
        if (seen.has(k) || seen.size + ready.length >= limit) continue;
        if (due <= time && row.kind === 'check') ready.push(k);
        else if (due > time && row.kind === 'waiting') future = Math.min(future, due);
      }
    }
    return {ready, future};
  }
  function schedule(ms, gen, id) {
    cancelTimer();
    timer = setTimeout(() => { timer = null; void read(gen, id, true); }, Math.min(2147483647, Math.max(1, ms)));
    timer.unref?.();
  }
  async function read(gen, id, wake) {
    let state;
    try { state = await ledger(id, {action:'status'}); } catch { return; }
    if (disposed || gen !== generation || thread !== id) return;
    const {ready, future} = examine(state, id);
    if (wake && ready.length) {
      for (const k of ready) {
        seen.set(k, true);
      }
      try { await notify(); } catch { /* An unavailable UI must not retry in a loop. */ }
      if (disposed || gen !== generation || thread !== id) return;
    }
    if (!wake && ready.length) schedule(mergeMs, gen, id);
    else if (Number.isFinite(future)) schedule(Math.max(1, future - now()), gen, id);
  }
  return {
    refresh(id) {
      if (disposed || typeof id !== 'string' || !id.trim()) return Promise.resolve();
      thread = id; const gen = ++generation; cancelTimer();
      return read(gen, id, false);
    },
    dispose() { if (!disposed) { disposed = true; generation++; cancelTimer(); seen.clear(); thread = null; } }
  };
}
