import {readWorkspaceBoard} from './workspace-reader.mjs?v=3.4.0';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,posix} from 'node:path';

const fields=['project','goal','version','workspace','model','origin','authorizedAt'];
const same=(a,b)=>fields.every(k=>a[k]===b[k]);
const roles=new Map(Object.entries({design:'product-designer',develop:'developer',implement:'developer',test:'qa-delivery',qa:'qa-delivery',review:'qa-delivery',repair:'developer',evidence:'researcher',docs:'developer',freeze:'qa-delivery'}));
const key=(id,step)=>JSON.stringify([id,step]);
const ref=s=>typeof s==='string'&&s.length>0&&s.length<=256&&/^[\p{L}\p{N} ._:/@#-]+$/u.test(s);

// Read only the active authority. Never infer permission from the text of a card.
async function authority(context,store,owner,scope) {
  const {owners}=await store.get('alma-flow:autonomy',{owners:[]});
  const accounts=owners.filter(v=>v.owner===owner);
  if(accounts.length!==1)return null;
  const account=accounts[0],g=account.grants[account.current];
  if(!g?.existing||g.trial||g.reason||!Number.isFinite(g.authorizedAt)||account.revokedAt>=g.authorizedAt||
     ['project','goal','version','workspace','model','origin'].some(k=>typeof g[k]!=='string'||!g[k].trim())||
     ['project','goal','version'].some(k=>g[k]!==scope[k]))return null;
  const policy=JSON.parse(await readFile(join(context.storagePath,'relay-policy.json'),'utf8'));
  const selected=policy.existing.filter(row=>row.owner===owner&&same(row,g));
  if(selected.length!==1||selected[0].reason)return null;
  const {allowedSteps=[],businessSteps=[]}=selected[0];
  if(!Array.isArray(allowedSteps)||!Array.isArray(businessSteps))return null;
  return {owner,...Object.fromEntries(fields.map(k=>[k,g[k]])),allowedSteps:allowedSteps.filter(x=>roles.has(x)),businessSteps};
}

function scopedSteps(grant,raw){
  const allowed=new Set(grant.allowedSteps),counts=new Map();
  const revisions=new Map(raw.tasks.map(t=>[t.id,t.cardRevision]));
  const rows=grant.businessSteps.filter(x=>x&&raw.reviewIds.includes(x.businessId)&&
    (Object.hasOwn(x,'cardRevision') ? typeof x.cardRevision==='string' && x.cardRevision===revisions.get(x.businessId) : x.revision===raw.revision));
  for(const row of rows){const k=key(row.businessId,row.step);counts.set(k,(counts.get(k)??0)+1);}
  return rows.filter(x=>counts.get(key(x.businessId,x.step))===1&&allowed.has(x.step)&&
    ref(x.writeScope)&&posix.isAbsolute(x.writeScope)&&x.writeScope!=='/'&&posix.normalize(x.writeScope)===x.writeScope&&
    (x.resource===undefined||ref(x.resource))&&Array.isArray(x.depends)&&new Set(x.depends).size===x.depends.length&&
    x.depends.every(dep=>allowed.has(dep)&&dep!==x.step)).map(x=>({
      businessId:x.businessId,step:x.step,role:roles.get(x.step),writeScope:x.writeScope,depends:x.depends,
      ...(x.resource?{resource:x.resource}:{}),revision:raw.revision
    }));
}

export function createBusinessVerifier(context,store){
  return async (owner,scope)=>{
    try {
      const grant=await authority(context,store,owner,scope);
      if(!grant)return null;
      const raw=await readWorkspaceBoard(owner,scope,context);
      if(!raw?.complete||!raw.revision||!Array.isArray(raw.reviewIds))return null;
      const current=await authority(context,store,owner,scope);
      if(!current||JSON.stringify(grant)!==JSON.stringify(current))return null;
      const steps=scopedSteps(current,raw);
      return {grant:{...current,businessSteps:steps},revision:raw.revision,sourceIds:[...raw.reviewIds],cardRevisions:Object.fromEntries((raw.tasks??[]).map(t=>[t.id,t.cardRevision]))};
    } catch {return null;}
  };
}

// Only the original, observed inspection may receive a successor. The dependency
// keeps new steps pending until the main thread verifies and accepts the result.
export function successors(state,proof){
  const out=[],ids=new Map(),parents=new Map();
  if(!proof||proof.revision!==state.businessSnapshot?.revision)return out;
  const {grant}=proof;
  for(const i of state.items){
    if(i.origin!=='formal'||!i.businessId||(i.cardRevision ? proof.cardRevisions?.[i.businessId]!==i.cardRevision || !proof.sourceIds?.includes(i.businessId) : i.revision!==proof.revision)||i.attemptInvalidated||i.needsCheck||
       !['project','goal','version'].every(k=>i[k]===grant[k])||!['origin','authorizedAt','model','workspace'].every(k=>i.businessGrant?.[k]===grant[k]))continue;
    ids.set(key(i.businessId,i.step),i.id);
    if(i.step!=='triage'||i.role!=='researcher')continue;
    const a=i.attempts.find(v=>v.attempt===i.attempt&&v.instance===i.instance&&v.trustedBinding&&v.version===i.version);
    if(!a||!i.instance)continue;
    const confirmed=i.status==='DONE'&&i.evidence&&a.evidence===i.evidence&&a.completedAt;
    const observed=i.status==='RUNNING'&&i.observed?.reason==='succeeded'&&i.observed.attempt===i.attempt&&i.observed.instance===i.instance;
    if(confirmed||observed)parents.set(i.businessId,i.id);
  }
  const rows=grant.businessSteps;
  let changed;
  do {
    changed=false;
    for(const {businessId,step,role,writeScope,depends,resource} of rows){
      const k=key(businessId,step),parent=parents.get(businessId);
      if(!parent||ids.has(k))continue;
      const deps=depends.map(name=>ids.get(key(businessId,name)));
      if(deps.some(id=>!id))continue;
      const id='step-'+createHash('sha256').update(JSON.stringify([grant.project,grant.goal,grant.version,k])).digest('hex').slice(0,24);
      out.push({businessId,id,step,role,writeScope,depends:[parent,...deps],next:'按已核定范围执行 '+step,...(resource?{resource}:{})});
      ids.set(k,id);changed=true;
    }
  }while(changed);
  return out;
}
