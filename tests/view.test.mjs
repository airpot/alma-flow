import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { panelHTML } from '../view.mjs';

class Element {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.listeners = {}; this.value = ''; this.hidden = false; this._text = ''; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => x.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._text = ''; this.children = nodes; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(name, value) { this[name] = value; }
  click(event = {}) { this.listeners.click?.({target:this, ...event}); }
}
function setup() {
  const html = panelHTML('window.bridgeReady = true;');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(x => x[1]);
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
  const calls = [];
  const document = {getElementById:id => elements[id], createElement:tag => new Element(tag), visibilityState:'visible', hasFocus:() => true};
  const window = {flowSend:(...args) => calls.push(args)};
  for (const script of scripts) vm.runInNewContext(script, {window, document, Intl, Date, Number, String, Array, Object, Math});
  return {html, elements, window, document, calls};
}

test('锁定、渲染、操作和清空遵守边界', () => {
  const {window, elements, calls, html} = setup();
  assert.equal(window.bridgeReady, true);
  assert.ok(html.indexOf('window.bridgeReady') > html.indexOf('window.flowUI'));
  const ui = window.flowUI;
  ui.locked('12345678', '请配对');
  assert.match(elements.app.textContent, /连接开发进度 12345678/);
  const row = {id:'<img src=x>', project:'项目', goal:'目标', role:'开发', stage:'实施', status:'RUNNING', version:'v1', attempts:[]};
  ui.render({updatedAt:'2026-01-01T00:00:00Z', stats:{total:1,done:0}, rows:[row]});
  assert.match(elements.app.textContent, /<img src=x>/);
  const walk = e => [e, ...e.children.flatMap(walk)];
  const buttons = walk(elements.app).filter(e => e.tagName === 'button');
  buttons.find(e => e.textContent === '申请暂停').click();
  assert.deepEqual(JSON.parse(JSON.stringify(calls.at(-1))), ['request',{op:'pause',project:'项目',goal:'目标',id:'<img src=x>',version:'v1'}]);
  ui.clear();
  assert.doesNotMatch(elements.app.textContent, /项目|img src|12345678/);
  ui.locked('bad<script>', '等待');
  assert.doesNotMatch(elements.app.textContent, /bad<script>/);
});

test('空态、错误重试与未知统计', () => {
  const {window, elements, calls} = setup();
  window.flowUI.render({stats:{},rows:[]});
  assert.match(elements.app.textContent, /暂无/);
  assert.doesNotMatch(elements.app.textContent,/NaN|undefined|0\s*\/\s*0/);
  window.flowUI.error('暂时失败');
  assert.match(elements.app.textContent, /暂时失败/);
  const find = e => [e,...e.children.flatMap(find)];
  find(elements.app).find(e => e.tagName === 'button' && e.textContent === '重试').click();
  assert.deepEqual(calls.at(-1), ['refresh']);
});


test('筛选、完成总数和断开请求', () => {
  const {window, elements, calls} = setup();
  const row = (project, id) => ({project, id, goal:'目标', role:'开发', status:'DONE', stage:'验收', version:'1'});
  window.flowUI.render({stats:{total:2,done:2},rows:[row('甲','任务甲'),row('乙','任务乙')]});
  const walk = e => [e,...e.children.flatMap(walk)];
  const project = walk(elements.app).find(e => e.tagName === 'select');
  assert.equal(project.children.length,2);
  assert(!project.children.some(x=>!x.value));
  assert.match(elements.app.textContent,/已完成 1\/1/);
  assert.notEqual(elements.app.textContent.includes('任务甲'),elements.app.textContent.includes('任务乙'));
  project.value = '甲';
  project.listeners.change();
  assert.match(elements.app.textContent, /任务甲/);
  assert.doesNotMatch(elements.app.textContent, /任务乙/);
  walk(elements.app).find(e => e.tagName === 'button' && e.textContent === '断开连接').click();
  assert.deepEqual(calls.at(-1), ['disconnect']);
  window.flowUI.locked('12345678');
  assert.doesNotMatch(elements.app.textContent, /任务甲|任务乙/);
});

const walkAll=e=>[e,...e.children.flatMap(walkAll)];
test('锁定页默认收起手动连接，可信的活动窗口点击只发送 pair',()=>{
  const {window,document,elements,calls}=setup();
  window.flowUI.locked('12345678','请配对');
  const nodes=walkAll(elements.app);
  const manual=nodes.find(x=>x.tagName==='details' && x.children[0]?.textContent==='手动连接');
  assert.ok(manual);assert.equal(Boolean(manual.open),false);
  assert.match(manual.textContent,/12345678/);assert.match(manual.textContent,/连接开发进度 12345678/);
  const pair=nodes.find(x=>x.tagName==='button' && x.textContent==='连接当前对话');
  assert.ok(pair);
  pair.click();assert.equal(calls.length,0);
  pair.click({isTrusted:true});assert.deepEqual(calls.at(-1),['pair']);
  document.visibilityState='hidden';pair.click({isTrusted:true});assert.equal(calls.length,1);
  assert.match(elements.app.textContent,/激活|可见/);
  document.visibilityState='visible';document.hasFocus=()=>false;pair.click({isTrusted:true});assert.equal(calls.length,1);
  document.hasFocus=()=>true;pair.click({isTrusted:true});assert.equal(calls.length,2);
  assert.deepEqual(calls[1],['pair']);
});
test('锁定页展示宿主提示，非法编号不进入手动连接',()=>{
  const {window,elements}=setup();
  window.flowUI.locked('<script>alert(1)</script>','等待');
  window.flowUI.notice('连接失败，请重试');
  assert.match(elements.app.textContent,/连接失败，请重试/);
  assert.doesNotMatch(elements.app.textContent,/<script>|alert/);
});
test('项目选择只有顶栏一个，列表、角色、效率和刷新均按手动选择隔离',()=>{
  const {window,elements}=setup();const ui=window.flowUI;
  const a={id:'same',project:'A',goal:'历史甲',role:'甲角色',status:'DONE',stage:'交付甲',updatedAt:'2026-12-29T10:00:00Z'};
  const b={...a,project:'B',goal:'当前乙',role:'乙角色',stage:'实施乙',status:'RUNNING',kind:'inflight',updatedAt:'2026-12-28T10:00:00Z'};
  const data={rows:[a,b],stats:{total:2,done:1,peak:999},projects:[{project:'A',stats:{peak:13,cost:123,currency:'USD'}},{project:'B',stats:{peak:27,cost:567,currency:'USD'}}]};
  ui.render(data);const choose=()=>walkAll(elements.app).filter(x=>x.tagName==='select');
  assert.equal(choose()[0].value,'B');assert.match(elements.app.textContent,/实施乙/);
  assert.doesNotMatch(elements.app.textContent,/历史甲|甲角色|交付甲|123 USD|999/);
  const s=choose()[0];s.value='A';s.listeners.change();
  ui.render({...data,rows:[{...b,updatedAt:'2026-12-30T10:00:00Z'},a]});
  assert.equal(choose()[0].value,'A');assert.match(elements.app.textContent,/123 USD/);
  assert.doesNotMatch(elements.app.textContent,/当前乙|乙角色|实施乙|567 USD|999/);
  ui.render({rows:[b]});assert.match(elements.app.textContent,/实施乙/);assert.doesNotMatch(elements.app.textContent,/交付甲/);
  ui.clear();assert.equal(elements.app.textContent,'');
});
test('新旧目标分组，最近目标展开、历史收起，控制与尝试记录按需展开',()=>{
  const {window,elements,html}=setup();const item={project:'only',role:'qa-delivery',status:'DONE',stage:'验收'};
  window.flowUI.render({rows:[{...item,id:'A',goal:'older',updatedAt:'2026-01-01'},{...item,id:'B',goal:'newer',updatedAt:'2026-06-12'}]});
  const groups=walkAll(elements.app).filter(x=>x.className==='group');assert.equal(groups.length,2);
  assert(groups[0].open);assert.match(groups[0].textContent,/newer/);assert(!groups[1].open);
  assert(!walkAll(elements.app).some(x=>x.className==='task'&&x.open));
  assert.doesNotMatch(html,/box-shadow|ALMA FLOW \/ 工作台/);
});

test('需求进度按项目去重，筛选不改变项目总进度且刷新保留项目',()=>{
  const {window,elements}=setup();const ui=window.flowUI;
  const rows=[{project:'A',goal:'目标甲',id:'任务',status:'DONE',role:'开发'},{project:'B',goal:'目标乙',id:'任务',status:'DONE',role:'开发'}];
  const a={project:'A',goal:'目标甲',id:'1',title:'需求甲',status:'accepted',criteria:'条件甲',evidence:'证据甲',qaId:'任务甲'};
  const b={project:'A',goal:'目标乙',id:'2',title:'需求乙',status:'blocked',reason:'原因乙'};
  const c={project:'B',goal:'目标丙',id:'1',title:'需求丙',status:'pending'};
  const data={rows,requirements:[a,a,b,c]};ui.render(data);
  const select=name=>walkAll(elements.app).find(x=>x.tagName==='select'&&x.title===name);
  const p=select('项目');p.value='A';p.listeners.change();
  assert.match(elements.app.textContent,/已验收需求 1\/2/);assert.match(elements.app.textContent,/需求甲/);assert.match(elements.app.textContent,/需求乙/);assert.doesNotMatch(elements.app.textContent,/需求丙/);
  const state=select('需求状态');state.value='blocked';state.listeners.change();
  assert.match(elements.app.textContent,/已验收需求 1\/2/);assert.match(elements.app.textContent,/需求乙/);assert.doesNotMatch(elements.app.textContent,/需求甲/);
  ui.render({...data,requirements:[a,a,b,{...c,title:'更新丙'}]});assert.equal(select('项目').value,'A');
  const p2=select('项目');p2.value='B';p2.listeners.change();assert.match(elements.app.textContent,/需求丙|更新丙/);assert.doesNotMatch(elements.app.textContent,/需求乙/);assert.equal(select('需求状态').value,'');
});

test('没有需求映射时不把已结束流程当作需求验收',()=>{
  const {window,elements}=setup();window.flowUI.render({rows:[{project:'A',goal:'G',id:'T',status:'DONE'}]});
  assert.match(elements.app.textContent,/暂无已登记需求/);assert.doesNotMatch(elements.app.textContent,/已验收需求\s*\d/);
  const legacy=walkAll(elements.app).find(x=>x.className==='legacy');assert.ok(legacy);assert.equal(Boolean(legacy.open),false);assert.match(legacy.textContent,/流程/);
});

test('仅有需求的项目可用目标筛选，详情安全显示且命中统计同步',()=>{
  const {window,elements}=setup();
  window.flowUI.render({rows:[],requirements:[
    {project:'A',goal:'甲',id:'1',title:'<img src=x>',status:'review',criteria:'条件',reason:'原因',evidence:'证据',qaId:'任务'},
    {project:'A',goal:'乙',id:'2',title:'另一需求',status:'active'}
  ]});
  const find=()=>walkAll(elements.app);const details=find().find(x=>x.className==='requirement');
  assert.equal(Boolean(details.open),false);assert.match(details.textContent,/<img src=x>/);assert.match(details.textContent,/条件.*原因.*证据.*任务/);
  const filter=find().find(x=>x.title==='目标');filter.value='甲';filter.listeners.change();
  const stats=find().find(x=>x.className==='requirement-stats');
  const metric=name=>stats.children.find(x=>x.children[0].textContent===name).children[1].textContent;
  assert.equal(metric('命中需求'),'1');assert.equal(metric('待验收'),'1');assert.equal(metric('进行中'),'0');
  assert.match(elements.app.textContent,/已验收需求 0\/2/);assert.doesNotMatch(elements.app.textContent,/另一需求/);
});

test('需求筛选默认折叠，未结需求优先并区分验收任务和依赖',()=>{
  const {window,elements}=setup();window.flowUI.render({rows:[{project:'A',goal:'甲',id:'流程',role:'开发',status:'DONE'}],requirements:[
    {project:'A',goal:'甲',id:'1',title:'已验收需求项',status:'accepted'},
    {project:'A',goal:'甲',id:'2',title:'未完成需求项',status:'active',qaId:'验收一',depends:['关联一']}
  ]});
  const nodes=walkAll(elements.app);const filters=nodes.find(x=>x.className==='requirement-options');
  assert.ok(filters);assert.equal(Boolean(filters.open),false);assert.equal(filters.children[0].textContent,'筛选与统计');
  const list=nodes.filter(x=>x.className==='requirement');assert.match(list[0].textContent,/未完成需求项/);
  assert.match(list[0].textContent,/验收任务验收一/);assert.match(list[0].textContent,/关联任务关联一/);
  const old=nodes.find(x=>x.className==='more');assert.equal(old.children[0].textContent,'流程筛选');
  assert.ok(nodes.some(x=>x.className==='flow-role-stats'));
});

test('catalog 未确认范围按模块展示，不把阻塞当决策，也不重复旧需求',()=>{
  const {window,elements}=setup();
  window.flowUI.render({rows:[],requirements:[{project:'A',goal:'G',id:'old',title:'旧需求原名',status:'accepted'}],projects:[{project:'A',catalog:{scope:{confirmed:false,ids:[]},issues:['核对映射'],unmapped:2,items:[
    {uid:'1',module:'进行模块',title:'正在做',status:'blocked',accepted:false,delivered:false,checks:[{id:'c',label:'业务条件',status:'passed',evidence:'检查证据'}],delivery:{evidence:'交付位置'},defects:['缺陷一']},
    {uid:'2',module:'完成模块',title:'已完成项',status:'accepted',accepted:true,delivered:true},
    {uid:'3',module:'进行模块',title:'草稿项',status:'draft'}
  ]}}]});
  const nodes=walkAll(elements.app),text=elements.app.textContent;
  assert.match(text,/已登记\s*2/);assert.match(text,/已验收\s*1/);assert.match(text,/已交付\s*1/);assert.match(text,/范围未核齐/);
  assert.doesNotMatch(text,/旧需求原名|草稿项|需要你确认|%/);
  const groups=nodes.filter(x=>x.className==='catalog-module');assert.equal(groups.length,2);assert.match(groups[0].textContent,/进行模块/);assert.equal(groups[0].open,true);assert.equal(groups[1].open,false);
  const item=nodes.find(x=>x.className==='catalog-item'&&x.textContent.includes('正在做'));assert.match(item.textContent,/业务条件.*检查证据/);assert.match(item.textContent,/交付位置/);assert.match(item.textContent,/缺陷一/);
});
test('catalog 确认范围、筛选和项目切换均隔离同 ID',()=>{
  const {window,elements}=setup();const item=(title,module,status,extra={})=>({uid:'same',title,module,status,accepted:status==='accepted',delivered:false,...extra});
  const data={rows:[],projects:[
    {project:'A',catalog:{scope:{confirmed:true,label:'本期',ids:['same','missing']},items:[item('甲需求','模块甲','active',{milestone:'M1',decision:{question:'请确认甲'}}),{uid:'outside',title:'范围外项',module:'模块外',status:'accepted',accepted:true}],issues:[]}},
    {project:'B',catalog:{scope:{confirmed:true,ids:['same']},items:[item('乙需求','模块乙','blocked')],issues:[]}}
  ]};
  window.flowUI.render(data);const nodes=()=>walkAll(elements.app);const select=n=>nodes().find(x=>x.tagName==='select'&&x.title===n);
  const p=select('项目');p.value='A';p.listeners.change();
  assert.match(elements.app.textContent,/0\s*\/\s*2/);assert.match(elements.app.textContent,/需要你确认.*请确认甲/);assert.match(elements.app.textContent,/范围外项/);
  const filter=select('模块');filter.value='模块甲';filter.listeners.change();assert.doesNotMatch(elements.app.textContent,/范围外项/);
  window.flowUI.render({...data,updatedAt:'2026-01-01'});assert.equal(select('项目').value,'A');
  const next=select('项目');next.value='B';next.listeners.change();assert.match(elements.app.textContent,/乙需求/);assert.doesNotMatch(elements.app.textContent,/甲需求|需要你确认/);assert.equal(select('模块').value,'');
});