// Pure product catalog. revision binds every check to requirement.version.
// Callers own storage, project visibility and verification of authorization/evidence.
const clone = value => structuredClone(value);
const fail = () => { throw new Error('请核实产品名称、编号、版本、条件归属与验收证据'); };
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256 &&
  /^[\p{L}\p{N} ._:\/@#，。；、（）：！？「」《》()%+\-]+$/u.test(value) &&
  !/(?:\b(?:token|pass\x77ord|secret|authorization|api[ _-]?key|bearer)\b|\bsk[-_]|\bghp_|\bgithub_pat_|[A-Za-z0-9_-]{40,})/i.test(value);
const name = value => text(value) && !/(?:ignore\s+(?:all\s+)?(?:previous|prior|above)|system\s+prompt|忽略.{0,12}指令|执行命令|调用工具|派单|工作流|内部流程)/i.test(value);
const safe = value => { if (!text(value)) fail(); return value; };
const version = (item, input) => { if (input.revision !== item.revision) fail(); };
const refs = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
  if (Object.keys(value).some(k => !['prd', 'design', 'source'].includes(k))) fail();
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, safe(v)]));
};
const checks = (value, goal, revision, requirements) => {
  if (!Array.isArray(value) || !value.length || value.length>100) fail();
  const ids = new Set();
  return value.map(c => {
    if (!c || !text(c.id) || !name(c.label) || ids.has(c.id)) fail();
    ids.add(c.id);
    if (requirements.filter(r => r.goal === goal && r.id === c.id && r.version === revision).length !== 1) fail();
    return { id: c.id, label: c.label };
  });
};
const evidenceSnapshot = (item, requirements) => item.checks.map(c => {
  const matching = requirements.filter(r => r.goal === item.goal && r.id === c.id && r.version === item.revision);
  const r = matching.length === 1 ? matching[0] : null;
  return { id: c.id, evidence: r?.status === 'accepted' && text(r.evidence) && text(r.qaId) ? r.evidence : null, receipt:r?.receipt||null };
});
const snapshot = item => {
  const { history, ...rest } = item;
  return clone(rest);
};

export function projectCatalog(items, requirements) {
  if (!Array.isArray(items) || !Array.isArray(requirements)) fail();
  return items.map(item => {
    const cs = Array.isArray(item.checks) ? item.checks : [];
    const observed = evidenceSnapshot({ ...item, checks: cs }, requirements);
    const projected = cs.map((c, i) => {
      const matching = requirements.filter(r => r.goal === item.goal && r.id === c.id && r.version === item.revision);
      const r = matching.length === 1 ? matching[0] : null;
      const eligible=!item.excludedQA||(!!r?.receipt&&!item.excludedQA.includes(r.receipt));
      const mergeFresh = eligible && (item.mergeBarriers || []).every(list => {
        const prev = list.find(x => x.id === c.id);
        if (!prev) return true;
        const current = observed[i];
        return !!current.evidence && (current.receipt ? current.receipt !== prev.receipt : !prev.receipt && current.evidence !== prev.evidence);
      });
      return { id: c.id, label: c.label, status: r ? (!mergeFresh ? 'stale' : (['accepted', 'pending', 'active', 'review', 'blocked', 'stale'].includes(r.status) ? r.status : 'stale')) : 'stale', evidence: mergeFresh?observed[i].evidence:null };
    });
    const defects = clone(item.defects || []);
    const open = defects.some(d => !d.repaired);
    const fresh = defects.every(d => !d.repaired || observed.every(v => v.evidence &&
      [d.before,d.atRepair].every(list=>{const prev=list?.find(x=>x.id===v.id);return v.receipt ? v.receipt!==prev?.receipt : v.evidence!==prev?.evidence})));
    const accepted = !item.draft && !item.cancelled && !item.decision && !open && fresh && projected.length > 0 && projected.every(c => c.status === 'accepted' && c.evidence);
    let status = item.cancelled ? 'cancelled' : item.draft ? 'draft' : accepted ? 'accepted' :
      item.decision || open ? 'blocked' : !fresh ? 'stale' :
      ['stale', 'blocked', 'review', 'active', 'pending'].find(s => projected.some(c => c.status === s)) || 'pending';
    const delivered = !!(accepted && item.delivery && item.delivery.revision === item.revision &&
      JSON.stringify(item.delivery.checks) === JSON.stringify(observed) && text(item.delivery.evidence) &&
      observed.every(c => c.evidence !== item.delivery.evidence));
    return { uid: item.uid, goal: item.goal, module: item.module, title: item.title, revision: item.revision,
      checks: projected, milestone: item.milestone, endpoint: item.endpoint, refs: clone(item.refs || {}), status,
      accepted: !!accepted, delivered, delivery: delivered ? {evidence:item.delivery.evidence} : null, decision: item.decision || null,
      defects: defects.map(({id,reason,repaired,evidence})=>({id,reason,repaired,evidence})), reason: item.reason || item.checks?.map(c=>requirements.find(r=>r.goal===item.goal&&r.id===c.id)?.reason).find(Boolean) || null,
      history: (item.history||[]).map(({uid,revision,title,delivery,decision,resolution})=>({uid,revision,title,delivered:!!delivery,decision,resolution})), aliases: clone(item.aliases || []) };
  });
}

export function changeCatalog(items, input, requirements) {
  if (!Array.isArray(items) || !Array.isArray(requirements) || !input || !text(input.uid)) fail();
  const result = clone(items);
  const found = result.filter(x => x.uid === input.uid);
  if (found.length > 1) fail();
  const item = found[0];
  if (input.op === 'define') {
    if (!text(input.goal) || !text(input.revision) || !name(input.module) || !name(input.title) || !name(input.milestone) || !name(input.endpoint)) fail();
    const nextChecks = checks(input.checks, input.goal, input.revision, requirements);
    if (/^(?:请|帮我|麻烦|把|能不能|希望你|给我|我要|帮忙|修一下|改一下)/u.test(input.title)||/(?:一下|一点|可以吗|行不行|好不好|[？！])$/u.test(input.title)) fail();
    if(result.some(r=>r.uid!==input.uid&&!r.cancelled&&r.module===input.module&&r.title===input.title&&r.goal===input.goal&&r.checks?.some(a=>nextChecks.some(c=>a.id===c.id))))fail();
    const nextRefs = refs(input.refs??{});
    if (item) {
      if (item.cancelled || item.goal !== input.goal || input.previousVersion !== item.revision || (!item.draft && item.revision === input.revision) ||
          (item.history || []).some(h => h.revision === input.revision)) fail();
    } else if (input.previousVersion != null) fail();
    if (result.some(x => x.uid !== input.uid && !x.cancelled && !x.draft && x.goal === input.goal && x.checks?.some(c => nextChecks.some(n => n.id === c.id)))) fail();
    const next = { uid: input.uid, goal: input.goal, module: input.module, title: input.title, revision: input.revision,
      checks: nextChecks, milestone: input.milestone, endpoint: input.endpoint, refs: nextRefs, draft: false,
      delivery: null, decision: item?.decision || null, defects: clone(item?.defects || []), reason: null,
      aliases: clone(item?.aliases || []), mergeBarriers: clone(item?.mergeBarriers || []), history: item ? [...(item.history || []), snapshot(item)] : [] };
    if (item) result[result.indexOf(item)] = next; else result.push(next);
    return result;
  }
  if (!item || item.cancelled || item.draft) fail();
  version(item, input);
  if (input.op === 'merge') {
    const source = result.find(x => x.uid === input.sourceId);
    if (!source || source === item || source.cancelled || source.draft || source.goal !== item.goal || source.revision !== item.revision || source.decision || source.defects?.length) fail();
    const ids = new Set(item.checks.map(c => c.id));
    if (source.checks.some(c => ids.has(c.id))) fail();
    checks([...item.checks, ...source.checks], item.goal, item.revision, requirements);
    item.history = [...(item.history || []), snapshot(item), snapshot(source)];
    item.aliases = [...new Set([...(item.aliases || []), source.uid, ...(source.aliases || [])])];
    item.checks.push(...clone(source.checks));
    item.mergeBarriers = [...(item.mergeBarriers || []), ...(source.mergeBarriers || []), evidenceSnapshot(item, requirements)];
    item.delivery = null;
    source.history = [...(source.history || []), snapshot(source)];
    source.cancelled = true; source.reason = 'merged'; source.mergedInto = item.uid; source.delivery = null;
  } else if (input.op === 'decide') {
    if (item.decision || !name(input.decision)) fail();
    if (item.delivery) item.history = [...(item.history || []), snapshot(item)];
    item.decision = input.decision; item.delivery = null;
  } else if (input.op === 'resolve') {
    if (!item.decision) fail();
    safe(input.reason); item.history = [...(item.history || []), {...snapshot(item),resolution:input.reason}]; item.decision = null;
  } else if (input.op === 'defect') {
    safe(input.defectId); safe(input.reason);
    item.defects ||= [];
    if (item.defects.some(d => d.id === input.defectId)) fail();
    if (item.delivery) item.history = [...(item.history || []), snapshot(item)];
    item.defects.push({ id: input.defectId, reason: input.reason, repaired: false, before: evidenceSnapshot(item, requirements) });
    item.delivery = null;
  } else if (input.op === 'repaired') {
    const defect = item.defects?.find(d => d.id === input.defectId && !d.repaired);
    if (!defect) fail();
    defect.evidence = safe(input.evidence); defect.atRepair = evidenceSnapshot(item, requirements); defect.repaired = true; item.delivery = null;
  } else if (input.op === 'deliver') {
    if (!text(input.authorization) || !text(input.evidence) || !projectCatalog([item], requirements)[0].accepted) fail();
    const observed = evidenceSnapshot(item, requirements);
    if (observed.some(c => c.evidence === input.evidence) || item.delivery?.evidence === input.evidence ||
        (item.history || []).some(h => h.delivery?.evidence === input.evidence)) fail();
    if (item.delivery) item.history = [...(item.history || []), snapshot(item)];
    item.delivery = { revision: item.revision, evidence: input.evidence, checks: observed };
  } else if (input.op === 'cancel') {
    item.history = [...(item.history || []), snapshot(item)]; item.reason = safe(input.reason); item.cancelled = true; item.delivery = null;
  } else fail();
  return result;
}
