// Project only the ledger status response passed by the caller. No storage or API access.
const text = value => {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) return null;
  if (!/^[\p{L}\p{N} ._:\/@#，。；、（）：()\\-]+$/u.test(value) || /(?:token|password|secret|authorization|api[_-]?key|bearer|\bsk[-_]|\bghp_|\bgithub_pat_)/i.test(value) || /[A-Za-z0-9_-]{40,}/.test(value)) return null;
  return value;
};
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value)).toISOString() : null;
const key = item => JSON.stringify([item.project, item.goal, item.id]);
const stamp = value => date(value) ? Date.parse(value) : null;

export function projectSnapshot(state, options = {}) {
  if (!state || state.ok !== true || !Array.isArray(state.items) || !Array.isArray(state.next)) return { ok: false, items: [], next: [] };
  const now = Number.isFinite(options.now) && Number.isFinite(new Date(options.now).getTime()) ? options.now : Date.now();
  const itemsByKey = new Map();
  for (const item of state.items) {
    if (!item || typeof item !== 'object') continue;
    const k = key(item), old = itemsByKey.get(k);
    if (!old || (stamp(item.updatedAt) ?? -Infinity) > (stamp(old.updatedAt) ?? -Infinity)) itemsByKey.set(k, item);
  }
  const adviceByKey = new Map();
  const priority = { check: 5, blocked: 4, waiting: 3, inflight: 2, ready: 1 };
  for (const entry of state.next) {
    if (!entry || typeof entry !== 'object') continue;
    const k = key(entry), old = adviceByKey.get(k);
    if (!old || (priority[entry.kind] || 0) > (priority[old.kind] || 0)) adviceByKey.set(k, entry);
  }
  const instances = Array.isArray(options.instances) ? options.instances : [];
  const jobs = Array.isArray(options.jobs) ? options.jobs : [];
  const stats = { total: 0, done: 0, cancelled: 0, running: 0, waiting: 0, blocked: 0, check: 0, ready: 0, peak: 0, medianWaitMs: null, retries: 0, cost: null, currency: null };
  const intervals = [], waits = [];
  const rows = [...itemsByKey.values()].map(item => {
    const advice = adviceByKey.get(key(item));
    const status = text(item.status);
    let kind = ['ready', 'waiting', 'blocked', 'check', 'inflight'].includes(advice?.kind) ? advice.kind : null;
    if (status === 'DONE') kind = 'done';
    else if (status === 'CANCELLED') kind = 'cancelled';
    else if ((!['PAUSED','BLOCKED'].includes(status)&&item.needsCheck) || status === 'UNKNOWN' || item.observed) kind = 'check';
    else if (!kind) kind = ({ RUNNING: 'inflight', CLAIMED: 'inflight', DISPATCHED: 'inflight', WAITING: 'waiting', BLOCKED: 'blocked', PAUSED: 'blocked', READY: 'ready', PENDING: 'waiting' })[status] || 'check';
    const records = Array.isArray(item.attempts) ? item.attempts : [];
    const unique = new Map();
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      const id = typeof record.attempt === 'string' ? record.attempt : JSON.stringify([record.version, record.claimedAt, record.instance]);
      if (!unique.has(id)) unique.set(id, record);
    }
    const attempts = [...unique.values()].sort((a, b) => (stamp(a.claimedAt) ?? Infinity) - (stamp(b.claimedAt) ?? Infinity)).map(a => {
      const start = stamp(a.actualStart), end = stamp(a.actualEnd), ready = stamp(a.readyAt), claimed = stamp(a.claimedAt);
      if (start !== null && end !== null && end >= start) intervals.push([start, end]);
      if (ready !== null && claimed !== null && claimed >= ready) waits.push(claimed - ready);
      return { version: text(a.version), instance: text(a.instance), claimedAt: date(a.claimedAt), actualStart: date(a.actualStart), actualEnd: date(a.actualEnd), evidence: text(a.evidence) };
    });
    stats.retries += Math.max(0, attempts.length - 1);
    const matches = instances.filter(x => x && x.id === item.instance);
    let diagnosis = null;
    const host=matches.length===1?matches[0]:null;
    const known=host&&records.filter(r=>r.instance===item.instance).length<=1&&(!records.length||stamp(host.startedAt)>=stamp(records.at(-1)?.claimedAt));
    if(status==='RUNNING'&&known&&['terminated','completed','failed','not_found'].includes(host.state)){
      diagnosis=host.state==='terminated'?'实例已中止，请核实结果':host.state==='not_found'?'not_found':'执行已结束，请回收原件';kind='check';
    }
    else if (['RUNNING', 'CLAIMED', 'DISPATCHED', 'WAITING'].includes(status)) {
      const checkAt=stamp(item.checkAt), updatedAt=Math.max(stamp(item.updatedAt)??0,known&&host.state==='running'?stamp(host.lastActivityAt)??0:0)||null;
      const fullTest = /(?:full\s*test|全量测试)/i.test(`${item.stage || ''} ${item.next || ''}`);
      if (checkAt !== null ? now >= checkAt : updatedAt !== null && now - updatedAt >= (fullTest ? 90 : 30) * 60000) diagnosis = 'stalled';
    }
    const matchedJobs = item.role === 'main' && item.instance === options.owner && !item.attemptInvalidated ? jobs.filter(j => j && ['project','goal','id','attempt','version'].every(k => typeof item[k] === 'string' && item[k] && j[k] === item[k])) : [];
    const job = matchedJobs.length === 1 ? matchedJobs[0] : null;
    const phase = status === 'DONE' ? 'done' : status === 'CANCELLED' ? 'cancelled' :
      job?.status === 'notice' ? 'notice' : ['check','failed','unknown'].includes(job?.status) || matchedJobs.length > 1 ? 'check' :
      kind === 'check' ? 'check' : job?.status === 'running' && status === 'RUNNING' ? 'running' :
      status === 'RUNNING' && host?.state === 'running' ? 'running' : 'waiting';
    stats.total++;
    const bucket = kind === 'inflight' ? 'running' : kind;
    if (Object.hasOwn(stats, bucket)) stats[bucket]++;
    return { id: text(item.id), project: text(item.project), goal: text(item.goal), role: text(item.role), stage: text(item.stage), status, kind, phase, reason: text(advice?.reason || item.reason), next: text(item.next), version: text(item.version), updatedAt: date(item.updatedAt), checkAt: date(item.checkAt), instance: text(item.instance), evidence: text(item.evidence), diagnosis, resource:text(item.resource),depends:(item.depends??[]).map(text).filter(Boolean),host:text(item.binding?.host),root:text(item.binding?.root),baseline:text(item.binding?.baseline),attempts };
  });
  const events = intervals.flatMap(([start, end]) => start === end ? [] : [[start, 1], [end, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let concurrent = 0;
  for (const [, delta] of events) { concurrent += delta; stats.peak = Math.max(stats.peak, concurrent); }
  waits.sort((a, b) => a - b);
  if (waits.length) stats.medianWaitMs = waits.length % 2 ? waits[(waits.length - 1) / 2] : (waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2;
  const snapshot = { updatedAt: new Date(now).toISOString(), stats, rows };
  const next = rows.filter(row => !['done', 'cancelled'].includes(row.kind)).map(row => ({ project: row.project, goal: row.goal, id: row.id, kind: row.kind, action: row.next, reason: row.reason }));
  return { ok: true, items: rows, next, snapshot };
}
