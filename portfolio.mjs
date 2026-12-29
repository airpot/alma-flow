// Called inside the existing ledger transaction, after the owner index has been checked.
import {createHash} from 'node:crypto';
import {changeCatalog,projectCatalog} from './catalog.mjs?v=2.6.0';
import {exportPlan,previewPlan,qualityIssues} from './exchange.mjs?v=2.6.0';
const fail=error=>({ok:false,error});
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const short=s=>typeof s==='string'&&s.trim()&&s.length<=200&&!/[\r\n<>]|(?:密码|密钥|secret|bearer|api[_-]?key|pass\x77ord|token|\bsk[-_])/i.test(s);
const norm=id=>String(id).normalize('NFKC').toLowerCase();
const eligible=x=>!['cancelled','draft','merged'].includes(x.status);
const order=(a,b)=>a.uid.localeCompare(b.uid);
const key=(goal,id)=>JSON.stringify([goal,id]);
const reserved=items=>new Set(items.flatMap(x=>[x.uid,...(x.aliases??[])]).map(norm));
const fields=['op','uid','goal','revision','previousVersion','module','title','checks','milestone','endpoint','refs','reason','evidence','decision','defectId','sourceId','authorization'];
const str={type:'string',maxLength:256};
const checks={type:'array',maxItems:100,items:{type:'object',additionalProperties:false,required:['id','label'],properties:{id:str,label:str}}};
const definition={uid:str,module:str,title:str,revision:str,checks,milestone:str,endpoint:str};
export const portfolioFields={...definition,sourceId:str,defectId:str,decision:str,label:str,ids:{type:'array',items:str,maxItems:500},
  refs:{type:'object',additionalProperties:false,properties:{prd:str,design:str,source:str}},
  op:{type:'string',enum:['define','merge','decide','resolve','defect','repaired','deliver','cancel','scope','list','quality','export','preview','import']},
  plan:{type:'object',additionalProperties:false,required:['project','items'],properties:{project:str,items:{type:'array',maxItems:100,items:{type:'object',additionalProperties:false,properties:definition}}}}
};
function projection(db,goals,requirements){
  const visible=db.items.filter(i=>goals.has(i.goal));
  const items=projectCatalog(visible,requirements);
  const linked=new Set(items.filter(i=>i.status!=='draft').flatMap(i=>(i.checks??[]).map(c=>key(i.goal,c.id))));
  const unmapped=requirements.filter(r=>!linked.has(key(r.goal,r.id))).length;
  const signature=milestone=>{
    const selected=items.filter(i=>eligible(i)&&(!milestone||i.milestone===milestone)).sort(order);
    const ids=selected.map(i=>i.uid);
    const fingerprint=digest(selected.map(i=>[i.uid,i.goal,i.revision,i.milestone,i.checks.map(c=>[c.id,requirements.find(r=>r.goal===i.goal&&r.id===c.id)?.version])]));
    return {ids,fingerprint};
  };
  const scope={confirmed:false,label:'当前对话已登记范围',ids:[]};
  for(const entry of [...(db.scopes??[])].reverse()){
    if(!entry.goals.every(g=>goals.has(g)))continue;
    const current=signature(entry.milestone);
    if(current.fingerprint===entry.fingerprint&&!unmapped&&current.ids.length&&entry.ids.every(id=>current.ids.includes(id))){
      Object.assign(scope,{confirmed:true,label:entry.label,ids:current.ids,milestone:entry.milestone});
    }
    break;
  }
  return {catalog:{items,scope,unmapped,issues:qualityIssues(items,requirements)},signature,visible};
}
export async function portfolio(store,project,groups,requirements,input){
  const goals=new Set(groups.filter(g=>g.project===project).map(g=>g.goal));
  if(!goals.size||input&&!goals.has(input.goal))return fail('未核实当前目标归属');
  const reqs=requirements.filter(r=>r.project===project&&goals.has(r.goal));
  const storageKey='alma-flow-v2:catalog:'+encodeURIComponent(project);
  const db=structuredClone(await store.get(storageKey,{items:[],scopes:[]}));
  const {catalog,signature,visible}=projection(db,goals,reqs);
  if(!input||input.op==='list')return {ok:true,catalog};
  const {op,goal,authorization,evidence}=input;
  if(op==='quality')return {ok:true,issues:catalog.issues,unmapped:catalog.unmapped};
  if(op!=='preview'&&!short(authorization))return fail('缺少本次操作的明确授权');
  const other=db.items.filter(i=>!goals.has(i.goal));
  const hidden=reserved(other);
  let result;
  try{
    if(op==='export')return {ok:true,plan:exportPlan(project,catalog.items.filter(i=>i.goal===goal&&eligible(i)))};
    if(op==='preview'||op==='import'){
      const drafts=previewPlan(project,goal,input.plan,visible);
      if(drafts.some(d=>hidden.has(norm(d.uid))))return fail('清单编号冲突，未写入');
      if(op==='preview')return {ok:true,preview:drafts.map(({uid,module,title,revision})=>({uid,module,title,revision})),write:false};
      if(input.confirmedImport!==true||!short(evidence))return fail('请本人核对清单后再导入');
      db.items.push(...drafts);result={drafts:drafts.length};
    }else if(op==='scope'){
      if(!short(input.label)||!short(evidence)||(input.milestone!==undefined&&!short(input.milestone)))return fail('范围需名称、确认依据和明确授权');
      const {ids,fingerprint}=signature(input.milestone);
      if(!ids.length||catalog.unmapped||!Array.isArray(input.ids)||input.ids.length!==ids.length||!ids.every(id=>input.ids.includes(id)))return fail('范围不完整，请核对清单及未关联条件');
      const selected=catalog.items.filter(i=>ids.includes(i.uid));
      if(selected.some(i=>!i.checks.length||i.status==='stale'))return fail('需先核对条件与版本');
      const targetGoals=[...new Set(selected.map(i=>i.goal))];
      const entry={ids,fingerprint,goals:targetGoals,label:input.label,milestone:input.milestone,evidence,at:new Date().toISOString()};
      db.scopes.push(entry);result={confirmed:true,label:entry.label,ids};
    }else{
      if(!short(input.uid)||!/^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u.test(input.uid)||hidden.has(norm(input.uid))||hidden.has(norm(input.sourceId))||visible.some(i=>i.uid!==input.uid&&norm(i.uid)===norm(input.uid)))return fail('需求编号无效或不可用');
      if(visible.some(i=>i.goal!==goal&&(i.uid===input.uid||i.uid===input.sourceId)))return fail('目标不一致');
      const clean=Object.fromEntries(fields.filter(k=>input[k]!==undefined).map(k=>[k,input[k]]));
      const updated=changeCatalog(visible,clean,reqs);
      // Include superseded and in-flight QA attempts, even if they were never signed off.
      if(op==='merge'||op==='repaired'){
        const product=updated.find(i=>i.uid===input.uid);
        const tasks=groups.find(g=>g.project===project&&g.goal===goal).items;
        product.excludedQA=tasks.filter(t=>t.role==='qa-delivery').flatMap(t=>t.attempts.map(a=>a.attempt));
      }
      if(updated.some(i=>!goals.has(i.goal)||hidden.has(norm(i.uid))))return fail('修改超出范围');
      db.items=[...other,...updated];result={uid:input.uid,op};
    }
  }catch(e){return fail(e?.message?.length<=120?e.message:'需求定义或操作无效')}
  await store.set(storageKey,db);
  return {ok:true,...result};
}
