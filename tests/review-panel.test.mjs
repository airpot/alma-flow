import test from 'node:test';
import assert from 'node:assert/strict';
import {makeDesktop} from '../desktop.mjs';
globalThis.fetch=async()=>({ok:true,json:async()=>({subagents:[]})});

const item=(id,extra={})=>({project:'A',goal:'G',id,version:'v1',attempt:id,role:'main',status:'RUNNING',instance:'owner123',attempts:[],...extra});
const job=(id,status,extra={})=>({project:'A',goal:'G',id,version:'v1',attempt:id,status,...extra});
function desktop(items,pending,grant=null){
  const store={get:async(key,fallback)=>key==='jobs:owner123'?{pending}:fallback,set(){}};
  const ledger=async()=>({ok:true,items,next:[],requirements:[{project:'A',goal:'G',id:'R',status:'review',title:'需求'}]});
  return makeDesktop({context:{events:{on(){return {dispose(){}}}}},store,ledger,subscriptions:[],count:{},getAutonomy:async()=>grant});
}

test('后台状态与验收分离，严格关联当前尝试并隐藏正文',async()=>{
  const items=['run','notice','check','failed','unknown','done'].map(id=>item(id,id==='done'?{status:'DONE'}:{}));
  const pending=[job('run','running',{command:'secret command'}),job('notice','notice'),job('check','check'),job('failed','failed'),job('unknown','unknown'),job('done','check'),job('run','failed',{project:'B'}),job('run','failed',{attempt:'old'})];
  const d=desktop(items,pending);const out=await d.action('owner123',{action:'overview',project:'A'});d.dispose();
  assert.equal(out.ok,true);const rows=Object.fromEntries(out.snapshot.rows.map(r=>[r.id,r]));
  assert.equal(rows.run.phase,'running');assert.equal(rows.notice.phase,'notice');
  for(const id of ['check','failed','unknown'])assert.equal(rows[id].phase,'check');
  assert.equal(rows.done.phase,'done');assert.equal(out.snapshot.requirements[0].status,'review');
  assert.doesNotMatch(JSON.stringify(out),/secret command|"project":"B"/);
});

test('授权摘要只属于相同项目目标，并区分授权终态',async()=>{
  const cases=[[null,'none'],[{project:'A',goal:'G',used:1,limit:3,expiresAt:Date.now()+60000,reason:null,pending:null},'active'],[{project:'A',goal:'G',reason:'revoked'},'stopped'],[{project:'A',goal:'G',reason:'expired'},'expired'],[{project:'A',goal:'G',reason:'limit'},'exhausted'],[{project:'B',goal:'G',reason:'limit'},'none']];
  for(const [grant,expected] of cases){const d=desktop([item('one')],[],grant);const result=await d.action('owner123',{action:'overview',project:'A'});d.dispose();assert.equal(result.snapshot.projects[0].autonomy.status,expected)}
});


test('第二层显示流程阶段、后台待核与授权摘要，刷新时更新',async()=>{
  const {panelHTML}=await import('../view.mjs');const vm=await import('node:vm');
  class Node {constructor(tag){this.tagName=tag;this.children=[];this.listeners={};this._text=''} set textContent(v){this._text=String(v);this.children=[]} get textContent(){return this._text+this.children.map(x=>x.textContent).join('')} append(...x){this.children.push(...x)} replaceChildren(...x){this.children=x;this._text=''} addEventListener(k,v){this.listeners[k]=v} setAttribute(){}}
  const root=new Node('main'),document={getElementById:()=>root,createElement:t=>new Node(t)},window={};
  const script=panelHTML('').match(/<script>([\s\S]*?)<\/script>/)[1];vm.runInNewContext(script,{window,document,Intl,Date,Number,String,Array,Object,Math});
  const rows=[{project:'A',goal:'G',id:'one',status:'RUNNING',phase:'notice',diagnosis:'stalled'}];
  const data={rows,requirements:[{project:'A',goal:'G',id:'R',title:'需求',status:'review'}],projects:[{project:'A',stats:{},autonomy:{status:'expired'}}]};
  window.flowUI.render(data);assert.match(root.textContent,/已验收需求 0\/1/);assert.match(root.textContent,/待取原件/);assert.match(root.textContent,/停滞/);assert.match(root.textContent,/已过期/);
  window.flowUI.render({...data,projects:[{...data.projects[0],autonomy:{status:'exhausted'}}]});assert.match(root.textContent,/已耗尽/);
});
test('已执行但缺去向的步骤仍突出显示，其他项目同名步骤不得串入',async()=>{
 const one=item('one',{status:'DONE'});const ledger=async()=>({ok:true,items:[one],next:[],transitions:[{project:'B',goal:'G',id:'one',kind:'terminal'},{project:'A',goal:'G',id:'one',kind:'required',reviewer:'main'}]});
 const d=makeDesktop({context:{events:{on(){}}},store:{get:async(k,v)=>v,set(){}},count:{},subscriptions:[],ledger});
 const r=await d.action('owner',{action:'overview',project:'A'});d.dispose();assert.equal(r.snapshot.rows[0].phase,'required');assert.equal(r.snapshot.rows[0].handoffReviewer,'main');
});