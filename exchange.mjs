// Definition exchange is independent of storage and never carries execution state.
const invalid = () => { throw new Error('清单不合法'); };
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const keys = (x, allowed) => object(x) && Object.keys(x).every(k => allowed.includes(k));
const safe = x => typeof x === 'string' && x.length > 0 && x.length <= 256 && x.trim() === x &&
  /^[\p{L}\p{N} ._:@#，。；、（）：！？「」《》()%+-]+$/u.test(x) &&
  !/(?:密码|密钥|令牌|\b(?:token|pass\x77ord|secret|authorization|api[ _-]?key|bearer)\b|\bsk[-_]|\bghp_|\bgithub_pat_|[A-Za-z0-9_-]{40,})/i.test(x);
const ident = x => safe(x) && /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(x);
const fields = ['uid','module','title','revision','checks','milestone','endpoint'];
const norm = x => x.normalize('NFKC').trim().toLocaleLowerCase();

function validateDefinition(item) {
  if (!keys(item, fields) || !ident(item.uid) || typeof item.revision!=='string' || item.revision.length>128 || !item.revision.split('/').every(ident) ||
      ![item.module,item.title,item.milestone,item.endpoint].every(safe) ||
      !Array.isArray(item.checks) || item.checks.length > 100) invalid();
  const ids = new Set();
  for (const check of item.checks) {
    if (!keys(check,['id','label']) || !ident(check.id) || !safe(check.label) || ids.has(norm(check.id))) invalid();
    ids.add(norm(check.id));
  }
}

export function exportPlan(project, items) {
  if (!ident(project) || !Array.isArray(items) || items.length < 1 || items.length > 100) invalid();
  const definitions = items.map(item => {
    if (!object(item) || !Array.isArray(item.checks)) invalid();
    const definition = {uid:item.uid,module:item.module,title:item.title,revision:item.revision,
      checks:item.checks.map(check => ({id:check?.id,label:check?.label})),milestone:item.milestone,endpoint:item.endpoint};
    validateDefinition(definition);
    return definition;
  });
  const manifest = {project,items:definitions};
  previewPlan(project, 'export', manifest, []);
  return manifest;
}

export function previewPlan(project, goal, manifest, items) {
  if (!ident(project) || !ident(goal) || !keys(manifest,['project','items']) || manifest.project !== project ||
      !Array.isArray(manifest.items) || manifest.items.length < 1 || manifest.items.length > 100 || !Array.isArray(items)) invalid();
  const ids = new Set(), names = new Set();
  for (const item of items) {
    if (!object(item)) invalid();
    if (typeof item.uid === 'string') ids.add(norm(item.uid));
    if (typeof item.module === 'string' && typeof item.title === 'string') names.add(JSON.stringify([norm(item.module),norm(item.title)]));
  }
  return manifest.items.map(item => {
    validateDefinition(item);
    const id = norm(item.uid), name = JSON.stringify([norm(item.module),norm(item.title)]);
    if (ids.has(id) || names.has(name)) invalid();
    ids.add(id); names.add(name);
    return {uid:item.uid,module:item.module,title:item.title,revision:item.revision,
      checks:item.checks.map(({id,label}) => ({id,label})),milestone:item.milestone,endpoint:item.endpoint,goal,draft:true,refs:{}};
  });
}

export function qualityIssues(items, requirements) {
  if (!Array.isArray(items) || !Array.isArray(requirements)) return ['输入不合法'];
  const issues = new Set(), ids = new Set(), names = new Set(), mapped = new Set();
  for (const item of items) {
    if (!object(item)) { issues.add('条目不合法'); continue; }
    if (!ident(item.uid) || !safe(item.title) || !safe(item.module)) issues.add('命名不规范');
    if (typeof item.uid === 'string') { const id = norm(item.uid); if (ids.has(id)) issues.add('编号重复'); ids.add(id); }
    if (typeof item.module === 'string' && typeof item.title === 'string') {
      const name = JSON.stringify([norm(item.module),norm(item.title)]); if (names.has(name)) issues.add('名称重复'); names.add(name);
    }
    if (!Array.isArray(item.checks) || !item.checks.length) issues.add('条目无条件');
    for (const check of Array.isArray(item.checks) ? item.checks : []) {
      const req = requirements.find(r => r && r.goal === item.goal && r.id === check?.id);
      if (!req) issues.add('条件缺映射');
      else { mapped.add(req); if (req.status === 'stale' || (req.version && item.revision && req.version !== item.revision)) issues.add('条件已过期'); }
    }
    if (!item.refs?.prd || !item.refs?.design) issues.add('缺少文档');
    if (item.accepted && !item.delivered) issues.add('已验收，待核对交付凭据');
  }
  if (requirements.some(r => object(r) && !mapped.has(r))) issues.add('存在孤立条件');
  return [...issues];
}
