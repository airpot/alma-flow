// Only this view's authenticated bridge supplies records. No selection is persisted outside the view.
export function panelHTML(bridgeScript) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>开发进度</title>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#262626;--muted:#696969;--line:#e6e6e6;--hover:#eee;--soft:#f3f3f3;--accent:#396bc0;--good:#277956;--warn:#a25c10;--bad:#b23e39}
@media(prefers-color-scheme:dark){:root{--bg:#1d1d1d;--fg:#eee;--muted:#aaa;--line:#353535;--hover:#333;--soft:#272727;--accent:#88aff3;--good:#71c49b;--warn:#e4ad64;--bad:#ff9187}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.45 system-ui,'Microsoft YaHei UI',sans-serif;font-variant-numeric:tabular-nums}button,select,input{font:inherit;color:inherit;min-width:0}button,summary,select{cursor:pointer}button,select{border:0;background:transparent;border-radius:5px;padding:4px 7px}button{color:var(--muted);white-space:nowrap}button:hover,summary:hover,select:hover{background:var(--hover);color:var(--fg)}button:focus-visible,select:focus-visible,summary:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}option{background:var(--bg);color:var(--fg)}
main{padding:0 12px 16px}.head{position:sticky;top:0;background:var(--bg);z-index:1;padding:7px 0 9px;border-bottom:1px solid var(--line)}.bar,.line,.filters,.controls,.summary{display:flex;align-items:center;gap:6px}.bar{min-height:30px}.bar select,.project{max-width:64%;font-weight:600;font-size:14px;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}.bar select{padding-left:2px}.bar button,.filters,.controls,.summary,.secondary{font-size:12px}.bar .right{margin-left:auto}.line{justify-content:space-between;font-size:12px;margin:5px 1px 7px;flex-wrap:wrap}.line strong{font-weight:550}.secondary,.filters,.role,.info,.group-count,footer{color:var(--muted)}.track{height:3px;background:var(--line);border-radius:2px;overflow:hidden}.fill{height:100%;background:var(--accent)}.fill.complete{background:var(--good)}
summary{list-style:none;border-radius:5px;min-width:0}summary::-webkit-details-marker{display:none}summary::before{content:'›';font-size:16px;line-height:1;color:var(--muted);width:10px;flex:none;text-align:center}details[open]>summary::before{transform:rotate(90deg)}.group{border-bottom:1px solid var(--line);padding:3px 0}.group>summary,.more>summary{display:flex;align-items:center;gap:7px;padding:7px 3px;min-height:34px;font-weight:550}.group-count{margin-left:auto;font-size:12px;font-weight:400;white-space:nowrap}.task>summary{display:flex;align-items:center;gap:7px;min-height:32px;padding:5px 5px 5px 16px}.title,.role{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}.title{flex:1}.role{max-width:29%;font-size:12px}.status{display:inline-flex;align-items:center;gap:5px;font-size:12px;min-width:59px;justify-content:flex-end;white-space:nowrap;color:var(--muted)}.status:before{content:'';width:6px;height:6px;border-radius:50%;background:currentColor}.done{color:var(--good)}.inflight,.ready{color:var(--accent)}.waiting,.check{color:var(--warn)}.blocked{color:var(--bad)}.info{padding:0 7px 5px 34px;font-size:12px;overflow-wrap:anywhere}.detail{margin:1px 0 5px 25px;background:var(--soft);border-radius:6px;padding:8px 10px;font-size:12px}.field{display:grid;grid-template-columns:65px 1fr;gap:6px;margin:4px 0;overflow-wrap:anywhere}.field span:first-child{color:var(--muted)}.controls{margin:5px 0;flex-wrap:wrap}.controls button{color:var(--accent);padding-left:0}.controls button:last-child{color:var(--bad)}.more>summary,.attempt>summary{display:flex;align-items:center;gap:7px;font-size:12px;color:var(--muted);font-weight:400}.attempt>summary{padding:5px 0}.filters{flex-wrap:wrap;margin:6px 0}.filters select{max-width:100%;background:var(--soft)}.filters label{display:flex;align-items:center;gap:3px;min-width:0}.summary{flex-wrap:wrap;color:var(--muted);padding:3px 4px 7px}.summary span{margin-right:8px}.center{max-width:360px;margin:32px auto;text-align:center;padding:16px 4px}.center h1{font-size:16px;margin:0 0 10px}.center p{font-size:13px;overflow-wrap:anywhere}.code{font:600 24px/1.6 ui-monospace,monospace;letter-spacing:.12em;user-select:all}.hint{color:var(--muted);font-size:12px}.notice{color:var(--accent);font-size:12px}.empty{text-align:center;padding:24px 4px;color:var(--muted)}footer{font-size:11px;padding:10px 2px}
.pair{background:var(--accent);color:var(--bg);padding:7px 12px}.pair:hover{background:var(--accent);color:var(--bg);opacity:.85}.manual{margin-top:14px}.manual>summary{display:inline-flex;align-items:center;gap:4px;color:var(--muted);font-size:12px}
@media(max-width:380px){main{padding-inline:8px}.task>summary{padding-left:7px;gap:4px}.role{max-width:22%}.bar{gap:2px}.detail{margin-left:10px}.bar select,.project{max-width:53%}}
details:not([open])>:not(summary){display:none}
.requirement-options>summary,.legacy>summary,.requirement>summary{display:flex;align-items:center;gap:7px;min-width:0;min-height:34px;padding:6px 3px}
.requirement-options>summary,.legacy>summary{font-size:12px;color:var(--muted)}.legacy{margin-top:12px;border-top:1px solid var(--line)}
.requirement+.requirement{border-top:1px solid var(--line)}.requirement .title{white-space:normal;overflow-wrap:anywhere}.requirement .detail,.field span{min-width:0;overflow-wrap:anywhere}.requirement .status{flex:none}
.requirement-filters,.filters,.requirement-stats,.summary,.flow-role-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 20px;padding:0 4px;font-size:12px;color:var(--muted)}
.requirement-filters label,.filters label{display:grid;grid-template-columns:4em minmax(0,1fr);align-items:center;gap:8px;min-width:0}
.requirement-filters select,.filters select{background:var(--soft);color:var(--fg);width:100%;min-height:28px;text-overflow:ellipsis}
.requirement-stats,.summary,.flow-role-stats{margin:7px 0 10px;padding-block:6px;border-block:1px solid var(--line);row-gap:0}
.metric{display:grid;grid-template-columns:minmax(0,1fr) minmax(28px,auto);align-items:baseline;gap:6px;min-width:0;padding:4px 0;overflow-wrap:anywhere}.metric span{min-width:0;margin:0}.metric span:last-child{text-align:right;font-variant-numeric:tabular-nums;color:var(--fg);font-weight:550}
.requirement-stats .metric:first-child{grid-column:1/-1;border-bottom:1px solid var(--line);margin-bottom:3px;padding-bottom:6px}.requirement-options>summary .secondary{margin-left:auto}
@media(max-width:450px){.requirement-filters label,.filters label{grid-template-columns:1fr;gap:3px}.field{grid-template-columns:55px minmax(0,1fr)}.requirement-filters,.filters,.requirement-stats,.summary,.flow-role-stats{column-gap:12px}}
@media(max-width:270px){.requirement-filters,.filters,.summary,.flow-role-stats{grid-template-columns:1fr}}
.catalog-module>summary,.catalog-item>summary,.catalog-options>summary,.catalog-outside>summary,.catalog-quality>summary{display:flex;align-items:center;gap:7px;padding:6px 3px}.catalog-module{border-bottom:1px solid var(--line)}.catalog-item>summary{padding-left:16px}.catalog-item .title{white-space:normal}.catalog-filters,.catalog-stats{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 20px;padding:4px;color:var(--muted)}.catalog-filters label{display:grid;grid-template-columns:4em minmax(0,1fr);align-items:center;gap:8px}.catalog-filters select{width:100%;background:var(--soft)}.catalog-decision{color:var(--warn)}@media(max-width:450px){.catalog-filters label{grid-template-columns:1fr;gap:3px}.catalog-filters,.catalog-stats{column-gap:12px}}
.catalog-item .title,.catalog-decision,.catalog-quality{overflow-wrap:anywhere}.catalog-module>summary{font-weight:550}.catalog-quality>summary,.catalog-options>summary,.catalog-outside>summary{color:var(--muted);font-size:12px}.catalog-stats .metric:first-child{grid-column:1/-1;border-bottom:1px solid var(--line)}.catalog-filters label{min-width:0}.catalog-filters,.catalog-stats,.catalog-quality{font-size:12px}.catalog-decision{padding:8px 4px;border-bottom:1px solid var(--line)}.catalog-item .status{flex:none}.catalog-filters label:last-child{grid-column:1/-1}
</style></head><body><main id="app"></main><script>
(function(){
'use strict';
const root=document.getElementById('app');
const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=String(text);if(cls)node.className=cls;return node};
const add=(parent,...children)=>{parent.append(...children);return parent};
const value=x=>x==null||x===''?'未知':String(x);
const date=x=>x&&Number.isFinite(Date.parse(x))?new Date(x).toLocaleString('zh-CN'):null;
const button=(title,fn,cls)=>{const b=el('button',title,cls);b.type='button';b.addEventListener('click',fn);return b};
const send=(...args)=>window.flowSend?.(...args);
const labels={DONE:'已完成',RUNNING:'执行中',PAUSED:'已暂停',CANCELLED:'已取消',WAITING:'等待中',PENDING:'等依赖',DISPATCHED:'已派发',CLAIMED:'已认领',READY:'就绪',BLOCKED:'受阻',UNKNOWN:'结果未知',stalled:'疑似停滞，请核查实例',not_found:'实例未找到，请核对产物',review:'评审',verify:'验收',implementation:'开发',implement:'开发',scope:'盘点',integration:'集成',build:'构建',fix:'修复',design:'设计',check:'待核查',blocked:'受阻',waiting:'等待',inflight:'在途',ready:'可派',done:'已完成',cancelled:'已取消',developer:'开发','qa-delivery':'验收交付','project-manager':'项目统筹','product-manager':'需求分析','product-designer':'产品设计','product-leader':'产品决策',designer:'交互设计',operator:'运维',researcher:'调研',main:'主对话'};
const label=x=>Object.hasOwn(labels,x)?labels[x]:value(x);
const isClosed=r=>r.catalog?r.catalog.items.every(i=>i.accepted||i.status==='cancelled'||i.status==='draft'):r.status==='DONE'||r.status==='CANCELLED'||r.status==='accepted';
const recent=r=>Date.parse(r.updatedAt)||0;
const updated=rows=>Math.max(0,...rows.map(recent));
const groupBy=(rows,key)=>{const m=new Map();for(const row of rows){const k=row[key];if(!m.has(k))m.set(k,[]);m.get(k).push(row)}return m};
const rank=r=>r.kind==='check'||r.diagnosis?0:r.status==='BLOCKED'?1:isClosed(r)?3:2;
const order=(a,b)=>rank(a)-rank(b)||recent(b)-recent(a);
const orderGroups=([,a],[,b])=>Number(a.every(isClosed))-Number(b.every(isClosed))||updated(b)-updated(a);
let snapshot=null,project=null,last='',flash=null,role='',status='',requirementStatus='',goalFilter='',catalogStatus='',moduleFilter='',milestoneFilter='',manual=false;
const expanded=new Map();
function reset(){expanded.clear();role=status=requirementStatus=goalFilter=catalogStatus=moduleFilter=milestoneFilter='';last='';flash=null;}
function clear(){reset();snapshot=null;project=null;manual=false;root.replaceChildren()}
function screen(title,message){clear();const c=el('section',null,'center');add(c,el('h1','开发进度'),el('strong',title),el('p',message,'hint'));add(root,c);return c}
function locked(code,message){
  const c=screen('等待连接',message);
  flash=el('div',null,'notice');flash.setAttribute('role','status');
  add(c,button('连接当前对话',e=>{
    if(e.isTrusted!==true)return;
    if(document.visibilityState!=='visible'||!document.hasFocus()){notice('请先激活当前窗口，再重试。');return}
    notice('');send('pair');
  },'pair'),flash);
  if(typeof code==='string'&&/^[0-9]{8}$/.test(code)){
    const manual=el('details',null,'manual');
    add(manual,el('summary','手动连接'),el('div',code,'code'),el('p','连接开发进度 '+code),el('div','将上面这句话发到目标对话。','hint'),button('刷新',()=>send('refresh')));
    add(c,manual);
  }
}
function error(message){add(screen('加载遇到问题',message),button('重试',()=>send('refresh')))}
function field(box,k,v){if(v!=null&&v!=='')add(box,add(el('div',null,'field'),el('span',k),el('span',v)))}
function fold(cls,key,initial=false){const d=el('details',null,cls);d.open=expanded.get(key)??initial;d.addEventListener('toggle',()=>{if(d.isConnected!==false)expanded.set(key,d.open)});return d}
function selector(name,options,selected,update){
  const s=el('select');s.title=name;s.setAttribute?.('aria-label',name);
  for(const [k,v] of options){const o=el('option',v);o.value=k;add(s,o)}
  s.value=selected;s.addEventListener('change',()=>update(s.value));return s;
}
function task(row){
  const key=JSON.stringify([row.project,row.goal,row.id]);
  const card=fold('task',key),head=el('summary');
  const title=el('span',label(row.stage)+' · '+value(row.id),'title');title.title=title.textContent;
  const phases={due:'复查已到期',required:'待安排后继',blocked:'待复查',failed_review:'待返工核查',running:'运行中',notice:'待取原件',check:'待核查',done:'已完成',cancelled:'已取消',waiting:'等待中'};
  const state=phases[row.phase]||(row.kind==='check'?'待核查':label(row.status));
  const kind=['check','done','ready','inflight','blocked','waiting'].includes(row.kind)?row.kind:'';
  add(head,title,el('span',label(row.role),'role'),el('span',state,'status '+kind));add(card,head);
  const grid=el('div',null,'detail');
  if(row.handoffReviewer)field(grid,'接手角色',label(row.handoffReviewer));
  if(row.successor)field(grid,'后继任务',row.successor);
  if(row.status==='DONE'&&['required','blocked','due'].includes(row.phase))field(grid,'交接安排',row.next);
  for(const [k,v] of [['阶段',label(row.stage)],['角色',label(row.role)],['状态',label(row.status)],['原因',row.reason],['下一步',isClosed(row)?null:row.next],['诊断',row.diagnosis?label(row.diagnosis):null],['下次检查',date(row.checkAt)],['最近进展',date(row.updatedAt)],['版本',row.version],['资源',row.resource],['依赖',row.depends?.join('、')],['工作树',row.root],['主机',row.host],['基线',row.baseline],['执行实例',row.instance],['证据',row.evidence]])field(grid,k,v);
  if(!isClosed(row)){
    const buttons=el('div',null,'controls');
    for(const [title,op] of [['PAUSED','BLOCKED'].includes(row.status)?['申请恢复','resume']:['申请暂停','pause'],['申请取消','cancel']])add(buttons,button(title,()=>send('request',{op,project:row.project,goal:row.goal,id:row.id,version:row.version})));
    add(grid,buttons);
  }
  for(const [i,a] of (row.attempts||[]).entries()){
    const entry=fold('attempt',key+'-'+i);add(entry,el('summary','第 '+(i+1)+' 次尝试'));
    for(const [k,v] of [['版本',a.version],['实例',a.instance],['认领',date(a.claimedAt)],['实际开始',date(a.actualStart)],['实际结束',date(a.actualEnd)],['用量',a.tokens],['费用',a.cost==null?null:a.cost+' '+value(a.currency)],['证据',a.evidence]])field(entry,k,v);
    add(grid,entry);
  }
  add(card,grid);return card;
}
const requirementLabels={accepted:'已验收',pending:'待处理',active:'进行中',blocked:'阻塞',review:'待验收',stale:'待更新'};
function requirement(row){
  const item=fold('requirement','requirement:'+JSON.stringify([row.project,row.goal,row.id]));
  const title=el('span',value(row.title),'title');title.title=title.textContent;
  const tone={accepted:'done',blocked:'blocked',active:'inflight',review:'check',stale:'waiting'}[row.status]||'';
  add(item,add(el('summary'),title,el('span',requirementLabels[row.status]||value(row.status),'status '+tone)));
  const detail=el('div',null,'detail');
  for(const [k,v] of [['目标',row.goal],['编号',row.id],['验收条件',row.criteria],['原因',row.reason],['证据',row.evidence],['验收任务',row.qaId],['关联任务',row.depends],['版本',row.version],['更新于',date(row.updatedAt)]])field(detail,k,Array.isArray(v)?v.join('、'):v);
  add(item,detail);return item;
}
function metric(box,name,number){add(box,add(el('div',null,'metric'),el('span',name),el('span',value(number))))}
const catalogLabels={accepted:'已验收',pending:'待处理',active:'进行中',review:'待验收',blocked:'受阻',stale:'待更新',draft:'草稿',cancelled:'已取消'};
const catalogDone=r=>r.accepted===true;
const catalogDecision=r=>typeof r.decision==='string'?r.decision.trim():typeof r.decision?.question==='string'?r.decision.question.trim():'';
function catalogItem(row){
  const item=fold('catalog-item','catalog-item:'+JSON.stringify([project,row.uid]));
  add(item,add(el('summary'),el('span',value(row.title),'title'),el('span',row.delivered?'已交付':catalogLabels[row.status]||value(row.status),'status '+({accepted:'done',active:'inflight',review:'check',blocked:'blocked',stale:'waiting'}[row.status]||''))));
  const detail=el('div',null,'detail');
  const checks=Array.isArray(row.checks)?row.checks:[];
  if(checks.length){
    field(detail,'验收条件',checks.filter(x=>x.status==='accepted').length+'/'+checks.length);
    for(const check of checks)field(detail,check.label||check.id,[catalogLabels[check.status]||'待核实',check.evidence].filter(Boolean).join(' · '));
  }
  const decision=catalogDecision(row);if(decision)field(detail,'需要你确认',decision);
  for(const [k,v] of [['版本',row.revision],['里程碑',row.milestone],['交付终点',row.endpoint],['交付证据',row.delivered?row.delivery?.evidence:null],['原因',row.reason],['需求文档',row.refs?.prd],['设计',row.refs?.design],['来源',row.refs?.source],['需求编号',row.uid]])field(detail,k,v);
  if(!row.delivered&&row.delivery?.evidence)field(detail,'历史凭据',row.delivery.evidence);
  for(const defect of row.defects||[])field(detail,defect.repaired?'已修复':'待修复',typeof defect==='string'?defect:defect.reason);
  if(row.history?.length){const h=fold('attempt','history:'+JSON.stringify([project,row.uid]));add(h,el('summary','变更记录 · '+row.history.length));for(const old of row.history)field(h,old.revision,old.resolution||old.decision||old.title);add(detail,h)}
  add(item,detail);return item;
}
function drawCatalog(catalog,header){
  const all=(Array.isArray(catalog.items)?catalog.items:[]).filter(x=>!['draft','cancelled'].includes(x.status));
  const scope=catalog.scope||{},ids=new Set(Array.isArray(scope.ids)?scope.ids:[]);
  const inside=scope.confirmed?all.filter(x=>ids.has(x.uid)):all;
  const outside=scope.confirmed?all.filter(x=>!ids.has(x.uid)):[];
  const denominator=scope.confirmed?[...ids].filter(id=>!(catalog.items||[]).some(x=>x.uid===id&&['draft','cancelled'].includes(x.status))).length:0;
  const line=el('div',null,'line catalog-overview');
  if(scope.confirmed&&denominator){
    const accepted=inside.filter(catalogDone).length;
    add(line,el('strong',(scope.label||'确认范围')+' 已验收 '+accepted+'/'+denominator+' · '+Math.floor(accepted/denominator*100)+'%'),el('span','已交付 '+inside.filter(i=>i.delivered).length,'secondary'));
  }
  else add(line,el('strong','已登记 '+inside.length+' · 已验收 '+inside.filter(catalogDone).length+' · 已交付 '+inside.filter(x=>x.delivered===true).length+' · 范围未核齐'));
  add(header,line);
  const options=fold('catalog-options','catalog-options'),hint=el('summary','筛选与统计');add(options,hint);const filters=el('div',null,'catalog-filters');
  for(const [name,key,current,set] of [['状态','status',catalogStatus,v=>catalogStatus=v],['模块','module',moduleFilter,v=>moduleFilter=v],['里程碑','milestone',milestoneFilter,v=>milestoneFilter=v]]){
    const values=[...new Set(all.map(x=>x[key]).filter(Boolean))];
    if(current&&!values.includes(current))set('');
    const select=selector(name,[['','所有'+name],...values.map(v=>[v,key==='status'?(catalogLabels[v]||v):v])],values.includes(current)?current:'',v=>{set(v);draw()});
    add(filters,add(el('label'),el('span',name),select));
  }
  add(options,filters);const matches=x=>(!catalogStatus||x.status===catalogStatus)&&(!moduleFilter||x.module===moduleFilter)&&(!milestoneFilter||x.milestone===milestoneFilter);
  const filtered=inside.filter(matches),stats=el('div',null,'catalog-stats');metric(stats,'命中需求',filtered.length);for(const [key,name] of Object.entries(catalogLabels).filter(([k])=>!['draft','cancelled'].includes(k)))metric(stats,name,filtered.filter(x=>x.status===key).length);add(options,stats);add(root,options);
  if(catalogStatus||moduleFilter||milestoneFilter){
    add(hint,el('span','范围内匹配 '+filtered.length+' 项','group-count'));
    add(options,button('清除筛选',()=>{catalogStatus=moduleFilter=milestoneFilter='';draw()}));
  }
  const decisions=all.filter(x=>catalogDecision(x));if(decisions.length){const section=el('section',null,'catalog-decision');add(section,el('strong','需要你确认'));for(const row of decisions)add(section,el('div',value(row.title)+' · '+catalogDecision(row)));add(root,section)}
  function modules(items,container,prefix){
    const groups=[...groupBy(items,'module')].sort((a,b)=>Number(a[1].every(catalogDone))-Number(b[1].every(catalogDone)));
    const rank={blocked:0,stale:1,review:2,active:3,pending:4,accepted:5};
    for(const [name,rows] of groups){
      const complete=rows.every(catalogDone),group=fold('catalog-module',prefix+JSON.stringify([project,name]),!complete);
      const count=rows.filter(catalogDone).length;
      add(group,add(el('summary'),el('span',name||'未分类','title'),el('span',scope.confirmed?count+'/'+rows.length:'已验收 '+count+' 项','group-count')));
      for(const row of rows.sort((a,b)=>rank[a.status]-rank[b.status]))add(group,catalogItem(row));
      add(container,group);
    }
  }
  if(!filtered.length)add(root,el('div',all.length?'没有符合筛选条件的需求':'暂无已登记产品需求','empty'));
  modules(filtered,root,'catalog-module:');
  const extra=outside.filter(matches);if(extra.length){const section=fold('catalog-outside','catalog-outside');add(section,el('summary','范围外 '+extra.length));modules(extra,section,'catalog-outside-module:');add(root,section)}
  if((catalog.issues||[]).length||catalog.unmapped){const quality=fold('catalog-quality','catalog-quality');add(quality,el('summary','质量提醒'));for(const issue of catalog.issues||[])add(quality,el('div',issue));if(catalog.unmapped)add(quality,el('div','未映射 '+catalog.unmapped));add(root,quality)}
}
function draw(){
  if(!snapshot)return;
  const groups=[...groupBy([...(snapshot.rows||[]),...(Array.isArray(snapshot.requirements)?snapshot.requirements:[]),...(Array.isArray(snapshot.projects)?snapshot.projects:[]).filter(x=>x.catalog)],'project')].filter(([k])=>typeof k==='string'&&k.trim()).sort(orderGroups);
  if(!manual||!groups.some(([k])=>k===project)){
    const picked=groups[0]?.[0]??null;if(project!==picked)reset();project=picked;manual=false;
  }
  const rows=(snapshot.rows||[]).filter(x=>x.project===project);
  const unique=new Map();for(const r of (Array.isArray(snapshot.requirements)?snapshot.requirements:[])){if(r.project!==project)continue;const key=JSON.stringify([r.project,r.goal,r.id]);const prev=unique.get(key);if(!prev||recent(r)>recent(prev))unique.set(key,r)}
  const requirements=[...unique.values()];
  const details=snapshot.projects?.find(x=>x.project===project)?.stats??(groups.length===1?snapshot.stats:null)??{};
  const catalog=snapshot.projects?.find(x=>x.project===project)?.catalog;
  const header=el('header',null,'head'),bar=el('div',null,'bar');
  if(groups.length>1){
    const choices=groups.map(([k])=>[k,k]).sort((a,b)=>a[0].localeCompare(b[0],'zh-CN'));
    add(bar,selector('项目',choices,project,k=>{if(k!==project){reset();project=k;manual=true;draw();window.scrollTo?.(0,0)}}));
  }else add(bar,el('span',project||'开发进度','project'));
  add(bar,button('刷新',()=>send('refresh'),'right'),button('断开连接',()=>send('disconnect')));add(header,bar);
  const total=requirements.length,done=requirements.filter(x=>x.status==='accepted').length;
  if(catalog){
    // Catalog content is rendered after the header is attached.
  }else if(total){
    const line=add(el('div',null,'line'),el('strong','已验收需求 '+done+'/'+total));
    const highlights=['active','review','blocked','stale'].map(k=>[k,requirements.filter(x=>x.status===k).length]).filter(([,n])=>n);
    add(line,el('span',highlights.map(([k,n])=>requirementLabels[k]+' '+n).join(' · ')||(done===total?'全部已验收':'待处理 '+(total-done)),'secondary'));
    const fill=el('div',null,done===total?'fill complete':'fill');if(fill.style)fill.style.width=(100*done/total)+'%';
    add(header,line,add(el('div',null,'track'),fill));
  }else add(header,el('div','暂无已登记需求','secondary'));
  flash=el('div',null,'notice');add(header,flash);root.replaceChildren(header);
  if(catalog)drawCatalog(catalog,header);
  else if(total){
    if(goalFilter&&!requirements.some(r=>r.goal===goalFilter))goalFilter='';
    const options=fold('requirement-options','requirement-options'),filterLabel=el('summary','筛选与统计');add(options,filterLabel);
    const filters=el('div',null,'requirement-filters');
    for(const [name,values,current,change] of [
      ['需求状态',Object.keys(requirementLabels),requirementStatus,v=>{requirementStatus=v}],
      ['目标',[...new Set(requirements.map(x=>x.goal).filter(Boolean))],goalFilter,v=>{goalFilter=v}]
    ]){
      const sel=selector(name,[['','所有'+name],...values.map(k=>[k,name==='需求状态'?requirementLabels[k]:k])],current,v=>{change(v);draw()});
      add(filters,add(el('label'),el('span',name),sel));
    }
    add(options,filters);
    const filtered=requirements.filter(r=>(!requirementStatus||r.status===requirementStatus)&&(!goalFilter||r.goal===goalFilter));
    if(requirementStatus||goalFilter){
      add(filterLabel,el('span','已筛选 '+filtered.length+' 项','secondary'));
      add(options,button('清除筛选',()=>{requirementStatus=goalFilter='';draw()}));
    }
    const stats=el('div',null,'requirement-stats');metric(stats,'命中需求',filtered.length);
    for(const [key,name] of Object.entries(requirementLabels))metric(stats,name,filtered.filter(r=>r.status===key).length);
    add(options,stats);add(root,options);
    if(!filtered.length)add(root,el('div','没有符合筛选条件的需求','empty'));
    const priority={blocked:0,stale:1,review:2,active:3,pending:4,accepted:5};
    for(const row of filtered.sort((a,b)=>priority[a.status]-priority[b.status]||recent(b)-recent(a)))add(root,requirement(row));
  }
  const legacy=fold('legacy','legacy');add(legacy,el('summary','流程详情'));
  const phases=[['running','运行中'],['required','待安排后继'],['due','复查已到期'],['blocked','待复查'],['failed_review','待返工核查'],['notice','待取原件'],['check','待核查'],['done','已完成']];
  const phaseSummary=el('div',null,'summary');for(const [key,name] of phases)metric(phaseSummary,name,rows.filter(r=>r.phase===key).length);
  metric(phaseSummary,'待验收',requirements.filter(r=>r.status==='review').length);
  metric(phaseSummary,'疑似停滞',rows.filter(r=>r.diagnosis==='stalled').length);
  const autonomy=snapshot.projects?.find(x=>x.project===project)?.autonomy;
  const authLabels={none:'无授权',active:'已授权',stopped:'已停',expired:'已过期',exhausted:'已耗尽'};
  if(autonomy)metric(phaseSummary,'授权状态',authLabels[autonomy.status]||'未知');
  if(autonomy?.used!=null&&autonomy?.limit!=null)metric(phaseSummary,'授权用量',autonomy.used+'/'+autonomy.limit);
  if(autonomy?.pending)metric(phaseSummary,'授权待处理','是');
  add(legacy,phaseSummary);
  const flowDone=rows.filter(x=>x.status==='DONE').length;
  if(rows.length)add(legacy,el('div','已完成 '+flowDone+'/'+rows.length+' 流程','secondary'));
  const more=fold('more','more');add(more,el('summary','流程筛选'));
  const options=el('div',null,'filters');
  for(const [key,name] of [['role','角色'],['status','状态']]){
    const values=[...new Set(rows.map(x=>x[key]).filter(Boolean))];let val=key==='role'?role:status;
    if(!values.includes(val)){val='';if(key==='role')role='';else status=''}
    const sel=selector(name,[['','所有'+name],...values.map(k=>[k,label(k)])],val,v=>{if(key==='role')role=v;else status=v;draw()});
    add(options,add(el('label'),el('span',name),sel));
  }
  add(more,options);
  const summary=el('div',null,'summary');
  for(const [k,v] of [['已知峰值',details.peak],['等待中位数',details.medianWaitMs==null?null:Math.round(details.medianWaitMs)+' ms'],['重试',details.retries],['总用量',details.tokens],['费用',details.cost==null?null:details.cost+' '+value(details.currency)]])metric(summary,k,v);
  add(more,el('div','项目流程统计','secondary'),summary);add(legacy,more);
  const visible=rows.filter(r=>(!role||r.role===role)&&(!status||r.status===status));
  const roleStats=el('div',null,'flow-role-stats');for(const [k,v] of groupBy(visible,'role'))metric(roleStats,label(k),v.length);add(more,roleStats);
  const goals=[...groupBy(visible,'goal')].sort(orderGroups);
  if(!visible.length)add(legacy,el('div','没有符合筛选条件的流程任务','empty'));
  for(const [i,[goal,items]] of goals.entries()){
    const group=fold('group','goal:'+goal,i===0),n=items.filter(x=>x.status==='DONE').length;
    add(group,add(el('summary'),el('span',value(goal),'title'),el('span',n+'/'+items.length,'group-count')));
    for(const row of items.sort(order)){
      add(group,task(row));
      const hint=row.diagnosis?label(row.diagnosis):row.reason||row.next;
      if(hint&&!isClosed(row)&&(row.kind==='check'||row.kind==='blocked'||row.diagnosis))add(group,el('div',hint,'info'));
    }
    add(legacy,group);
  }
  add(root,legacy,el('footer','更新于 '+value(date(snapshot.updatedAt))));
}
function render(data){
  const sig=JSON.stringify([data?.rows,data?.requirements,data?.projects,data?.stats]);
  if(snapshot&&sig===last)return;
  last=sig;snapshot=data??{rows:[]};draw();
}
function notice(text){if(flash)flash.textContent=text}
window.flowUI={locked,render,error,clear,notice};screen('正在加载进度','请稍候…');
})();
</script><script>${bridgeScript || ''}</script></body></html>`;
}
