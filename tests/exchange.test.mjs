import test from 'node:test';
import assert from 'node:assert/strict';
import { exportPlan, previewPlan, qualityIssues } from '../exchange.mjs';

const item = () => ({ uid:'FR-001', module:'成绩分析', title:'班级成绩查询', revision:'v1', checks:[{id:'R1',label:'按班级筛选',status:'accepted',evidence:'private'}], milestone:'一期', endpoint:'本机验收', goal:'g', accepted:true, history:['private'], refs:{prd:'private'} });

test('导出只保留定义并可预览为全新草稿', () => {
  const source = item(); const before = structuredClone(source);
  const plan = exportPlan('demo', [source]);
  assert.deepEqual(plan, {project:'demo',items:[{uid:'FR-001',module:'成绩分析',title:'班级成绩查询',revision:'v1',checks:[{id:'R1',label:'按班级筛选'}],milestone:'一期',endpoint:'本机验收'}]});
  assert.deepEqual(previewPlan('demo','g',plan,[]), [{...plan.items[0],goal:'g',draft:true,refs:{}}]);
  assert.deepEqual(source,before);
});

test('预览拒绝跨项目、重复、冲突及伪造字段且异常不回显', () => {
  const plan = exportPlan('demo',[item()]);
  const bad = [
    [{...plan,project:'other'}, []],
    [{...plan,items:[]}, []],
    [{...plan,items:Array(101).fill(plan.items[0])}, []],
    [{...plan,items:[plan.items[0],plan.items[0]]}, []],
    [plan, [item()]],
    [{...plan,items:[{...plan.items[0],accepted:true}]}, []],
    [{...plan,items:[{...plan.items[0],title:'token=secret'}]}, []],
    [{...plan,items:[{...plan.items[0],endpoint:'C:\\private\\data'}]}, []],
    [{...plan,items:[{...plan.items[0],checks:[{id:'R1',label:'条件',status:'accepted'}]}]}, []],
  ];
  for (const [manifest, existing] of bad) assert.throws(() => previewPlan('demo','g',manifest,existing), e => e instanceof Error && e.message.length <= 80 && !e.message.includes('secret'));
});

test('质量检查仅使用投影，发现孤立条件、过期和缺文档', () => {
  const issues = qualityIssues([{...item(),refs:{},checks:[{id:'R1',label:'按班级筛选'}]}], [{goal:'g',id:'R1',version:'v2',status:'stale'},{goal:'g',id:'R2',version:'v1'}]);
  assert(issues.some(x => x.includes('过期')));
  assert(issues.some(x => x.includes('文档')));
  assert(issues.some(x => x.includes('孤立')));
  assert(issues.every(x => typeof x === 'string' && x.length <= 120 && !x.includes('private')));
});


test('拒绝敏感字段和路径，允许现有版本标识',()=>{
  const plan=exportPlan('demo',[item()]);
  for(const title of ['pass'+'word sample','集成密钥','C:'+'/users/'+'local','../unsafe','凭据 token']){
    const p=structuredClone(plan);p.items[0].title=title;assert.throws(()=>previewPlan('demo','goal',p,[]));
  }
  assert.equal(exportPlan('demo',[{...item(),revision:'click1/241'}]).items[0].revision,'click1/241');
});