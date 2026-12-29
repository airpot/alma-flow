import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {createTransfer} from '../transfer.mjs';
const base={project:'demo',goal:'g',version:'v1',authorization:'local'};
const definition={action:'portfolio',op:'define',uid:'FR-001',title:'班级成绩查询',module:'成绩分析',revision:'v1',milestone:'一期',endpoint:'本机验收',checks:[{id:'R1',label:'按班级筛选'}]};
async function fixture(){
 const data=new Map();const store={get:(k,v)=>structuredClone(data.get(k)??v),set:(k,v)=>data.set(k,structuredClone(v)),exclusive:f=>f()};
 const ledger=createLedger(store);const call=(x,owner='source')=>ledger(owner,{...base,...x});
 const seed=async(goal='g',owner='source')=>{
  assert((await call({goal,action:'add',role:'developer',id:'DEV',stage:'开发',next:'检查'},owner)).ok);
  assert((await call({goal,action:'requirement',id:'R1',title:'班级查询',criteria:'按班级筛选',depends:['DEV']},owner)).ok);
 };
 await seed();return {call,seed,store,data};
}
const read={action:'portfolio',op:'list'};
test('项目编号跨目标唯一，所有者移交后旧端失权，签收记录不改写',async()=>{
 const {call,seed,store}=await fixture();await seed('g2','other');
 const out=await call(definition);assert(out.ok,out.error);
 assert(!(await call({...definition,goal:'g2'},'other')).ok);
 assert(!(await call(read,'other')).ok);
 assert.equal((await call({...read,goal:'g2'},'other')).catalog.items.length,0);
 const tx=createTransfer(store,{verify:async()=>true});const proof={...base,evidence:'checked',targetThread:'target'};
 const offer=await tx('source',{...proof,action:'offer'});assert(offer.ok,offer.error);
 const accepted=await tx('target',{...proof,action:'accept',offerId:offer.offerId});assert(accepted.ok,accepted.error);
 assert(!(await call(read)).ok);assert(!(await call({...definition,op:'cancel',reason:'移除'})).ok);
 const c=(await call(read,'target')).catalog;assert.equal(c.items[0].uid,'FR-001');assert.equal(c.items[0].accepted,false);
 assert.equal((await call({action:'status'},'target')).requirements.length,1);
});
test('确认范围锁定实际清单，缺项、增项或版本变化不能沿用比例',async()=>{
 const {call,seed}=await fixture();assert((await call(definition)).ok);
 const scope={...read,op:'scope',ids:['FR-001'],label:'一期',evidence:'approved'};
 assert.equal((await call(read)).catalog.scope.confirmed,false);
 assert(!(await call({...scope,ids:['FR-009']})).ok);
 assert((await call(scope)).ok);assert((await call(read)).catalog.scope.confirmed);
 await seed('new');assert((await call({...definition,uid:'FR-002',goal:'new',title:'学科成绩查询'})).ok);
 assert(!(await call(read)).catalog.scope.confirmed);
 assert(!(await call(scope)).ok);
});
test('清单预览不写入，导出无执行与授权字段，导入只能生成未验收草稿',async()=>{
 const {call,data}=await fixture();assert((await call(definition)).ok);
 const r=await call({...read,op:'export'});assert(r.ok,r.error);assert(!/authorization|instance|evidence|accepted/.test(JSON.stringify(r.plan)));
 const plan=structuredClone(r.plan);Object.assign(plan.items[0],{uid:'FR-002',title:'年级成绩查询'});
 const before=structuredClone(data);const preview=await call({...read,op:'preview',plan});assert(preview.ok,preview.error);assert.deepEqual(data,before);
 assert(!(await call({...read,op:'import',plan})).ok);
 const inserted=await call({...read,op:'import',plan,confirmedImport:true,evidence:'source'});assert(inserted.ok,inserted.error);
 const draft=(await call(read)).catalog.items.find(x=>x.uid==='FR-002');assert.equal(draft.status,'draft');assert(!draft.accepted);
});

test('要约发出后清单发生变化时拒绝接管',async()=>{
 const {call,store}=await fixture();assert((await call(definition)).ok);
 const tx=createTransfer(store,{verify:async()=>true});const proof={...base,evidence:'checked',targetThread:'target'};
 const offer=await tx('source',{...proof,action:'offer'});assert(offer.ok);
 assert((await call({...read,op:'decide',uid:'FR-001',revision:'v1',decision:'授权范围待确认'})).ok);
 assert(!(await tx('target',{...proof,action:'accept',offerId:offer.offerId})).ok);
 assert.equal((await call(read)).catalog.items[0].decision,'授权范围待确认');
});
test('归并后须逐项重新签收，后续改版不可重用旧 QA 尝试',async()=>{
 const {call}=await fixture();
 const ok=async args=>{const r=await call(args);assert(r.ok,r.error);return r};
 const finish=async(id,role,version='v1')=>{
  if(id!=='DEV')await ok({action:'add',id,role,version,stage:role==='developer'?'实施':'验收',next:'验收'});
  const {attempt}=(await ok({id,version,action:'claim'})).item;
  await ok({id,version,attempt,action:'start',instance:'run-'+id});await ok({id,version,attempt,action:'done',evidence:'checked-'+id});return attempt;
 };
 await finish('DEV','developer');await ok({action:'requirement',id:'R2',title:'班级选择',criteria:'选择',depends:['DEV']});
 const evenOlder=await finish('QA0','qa-delivery');
 for(const id of ['R1','R2'])await ok({id,action:'signoff',qaId:'QA0',attempt:evenOlder,evidence:'first'});
 const initial=await finish('QA1','qa-delivery');
 for(const id of ['R1','R2'])await ok({id,action:'signoff',qaId:'QA1',attempt:initial,evidence:'QA1-confirmed'});
 await ok(definition);await ok({...definition,uid:'FR-002',title:'班级选择',checks:[{id:'R2',label:'选择'}]});
 await ok({...read,op:'merge',uid:'FR-001',sourceId:'FR-002',revision:'v1'});
 const product=async()=> (await ok(read)).catalog.items.find(i=>i.uid==='FR-001');
 assert(!(await product()).accepted);
 for(const id of ['R1','R2'])await ok({id,action:'signoff',qaId:'QA1',attempt:initial,evidence:'QA1-changed'});
 for(const id of ['R1','R2'])await call({id,action:'signoff',qaId:'QA0',attempt:evenOlder,evidence:'旧签收重提'});
 assert(!(await product()).accepted);
 assert(!(await product()).accepted);const qa2=await finish('QA2','qa-delivery');
 for(const id of ['R1','R2'])await ok({id,action:'signoff',qaId:'QA2',attempt:qa2,evidence:'QA2-confirmed'});
 assert((await product()).accepted);
 await finish('DEV2','developer','v2');
 for(const id of ['R1','R2']){
  await ok({id,action:'requirement',title:'班级查询',criteria:'验证新版',version:'v2',previousVersion:'v1',depends:['DEV2']});
  assert(!(await call({id,action:'signoff',version:'v2',qaId:'QA2',attempt:qa2,evidence:'复用旧签收'})).ok);
 }
 await ok({...definition,checks:[...definition.checks,{id:'R2',label:'选择'}],revision:'v2',previousVersion:'v1'});
 assert(!(await product()).accepted);
});