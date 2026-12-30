import {readFileSync} from 'node:fs';
import {mkdir,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createTeamManager} from './team.mjs';
import {manageSkills} from './skills.mjs';

const load=path=>JSON.parse(readFileSync(new URL('../'+path,import.meta.url),'utf8'));
const profiles=load('agents/profiles.json');
const authors=load('presets/author.json');
const cross=load('presets/cross.json');
const crossAvailable=rows=>profiles.every(({id})=>{
  const target=cross[id];
  return target&&rows.some(m=>{
    const c=m.capabilities;
    return m.providerId+':'+m.id===target.model&&c?.functionCalling===true&&c.imageOutput!==true&&
      c.reasoning===true&&Array.isArray(c.reasoningLevels)&&c.reasoningLevels.includes(target.reasoningEffort);
  });
});
const name='Alma Flow';
const option=(value,label,description)=>({value,label,description});
const channel=Number(process.env.API_SERVER_PORT||process.env.ALMA_PORT||23001);
async function local(route,method='GET',body){
  if(!Number.isInteger(channel)||channel<1||channel>65535)throw Error('Invalid Alma port');
  const res=await fetch(`http://127.0.0.1:${channel}/api/${route}`,{
    method,redirect:'error',signal:AbortSignal.timeout(10000),
    ...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})
  });
  if(!res.ok)throw Error('Local API unavailable');
  if(method==='GET')return res.json();
  await res.body?.cancel();
}
export function modelMap(roles,selection,available,author=authors){
  if(selection==='inherit')return {};
  return Object.fromEntries(roles.map(r=>{
    const model=selection==='author'?author[r.id]:typeof selection==='string'?selection:selection[r.id];
    if(!model||!available.includes(model))throw Error('Model unavailable');
    return [r.id,model];
  }));
}
const modelIDs=rows=>[...new Set(rows.filter(m=>m.providerId&&m.id&&m.capabilities?.functionCalling!==false&&m.capabilities?.imageOutput!==true).map(m=>m.providerId+':'+m.id))];
const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h4m4 0h8M4 17h9m4 0h3"/><circle cx="10" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></svg>';
export function mountSetup(context,api=local){
  let busy=false,stopped=false;
  const {storagePath,ui}=context;
  const read=async()=>{
    const agents=(await api('settings'))?.agents;
    if(!Array.isArray(agents?.profiles))throw Error('Unsupported settings shape');
    return agents;
  };
  const write=async agents=>{if(stopped)throw Error('Inactive');await api('settings','PUT',{agents})};
  const manager=createTeamManager({storagePath,read,write});
  const pick=(title,items)=>ui.showQuickPick(items,{title});
  const confirm=async(message,label='继续')=>await ui.showConfirmDialog(message,{title:name,confirmLabel:label,cancelLabel:'取消'})===true&&!stopped;
  const note=(message,type='info')=>{if(!stopped)ui?.showNotification?.(message,{type,duration:8000})};
  const cancelled={ok:false,cancelled:true};
  async function diagnose(){
    const [agents,res,status]=await Promise.all([read(),api('models'),manager.status()]);
    const available=modelIDs(res?.data??[]);
    const team=profiles.map(p=>agents.profiles.find(x=>x.id===p.id));
    return {ok:true,enabled:!!(agents.enabled&&agents.subagents&&agents.allowSubagentDelegation),roles:team.filter(p=>p?.enabled).length,
      available:available.length,unavailable:team.filter(p=>p?.model&&!available.includes(p.model)).length,
      crossAvailable:crossAvailable(res?.data??[]),authorAvailable:profiles.every(r=>available.includes(authors[r.id])),...status};
  }
  async function exclusive(run){
    const dir=join(storagePath,'setup.lock');
    await mkdir(storagePath,{recursive:true,mode:0o700});
    try{await mkdir(dir,{mode:0o700})}catch{throw Error('Setup locked')}
    try{if(stopped)return cancelled;return await run()}finally{await rmdir(dir)}
  }
  async function chooseModels(){
    const rows=(await api('models'))?.data??[],available=modelIDs(rows);
    const choices=[option('inherit','沿用本机模型','保留已有绑定，新角色继承宿主默认设置')];
    if(crossAvailable(rows))choices.push(option('cross','跨模型交叉验收','Terra 开发，Flash 验收，关键项另派 Sol 复核'));
    if(profiles.every(r=>available.includes(authors[r.id])))choices.push(option('author','沿用作者方案','所有模型均已在本机启用'));
    if(available.length)choices.push(option('one','统一模型'),option('balanced','均衡分组','分别指定通用、开发、决策和验收模型'),option('quality','质量优先','逐个角色指定'),option('economy','经济分组','分别指定轻量和关键任务模型'));
    const selection=await pick(available.length?'选择模型分配方案':'未发现可用模型，请稍后在 Alma 配置',choices);
    if(!selection||stopped)return;
    if(!choices.some(c=>c.value===selection))return;
    if(selection==='cross')return {cross:true,models:Object.fromEntries(profiles.map(({id})=>[id,cross[id].model]))};
    if(['author','inherit'].includes(selection))return modelMap(profiles,selection,available);
    const assignments={},byGroup=new Map();
    for(const role of profiles){
      const key=selection==='quality'?role.name:selection==='one'?'所有角色':selection==='economy'?(['developer','product-leader','qa-delivery'].includes(role.id)?'关键任务':'轻量任务'):({'developer':'开发','product-leader':'决策','qa-delivery':'验收'}[role.id]||'通用');
      if(!byGroup.has(key)){
        const chosen=await pick('选择模型 · '+key,available.map(id=>option(id,id)));
        if(!chosen||stopped)return;
        byGroup.set(key,chosen);
      }
      assignments[role.id]=byGroup.get(key);
    }
    return modelMap(profiles,assignments,available);
  }
  async function configure(){
    const action=await pick('Alma Flow · 设置与维护',[
      option('merge','智能合并','仅补齐缺失角色、更新未被修改的受管角色'),
      option('replace','应用标准团队','按同名 ID 更新 11 个角色，保留其他角色'),
      option('skills','安装或更新 8 个专项技能','保留同名个人技能和已编辑文件'),
      option('check','检查环境','只读核对角色、模型与备份'),
      option('restore','恢复安装前的角色配置','配置发生冲突时停止恢复'),
      option('remove-skills','移除本插件安装的技能','只移除未修改的自有文件'),
      option('skip','仅使用插件','不修改角色和技能')
    ]);
    if(!action||stopped)return cancelled;
    if(action==='skip')return {ok:true,written:false};
    if(action==='check'){
      const r=await diagnose();
      note(`团队${r.enabled?'已启用':'未启用'}，可用角色 ${r.roles}/11，可选模型 ${r.available}，未匹配 ${r.unavailable}。${r.recoveryRequired?'上次操作待核查。':r.installed?'本机存在备份。':'未发现受管配置。'}`);
      return r;
    }
    if(action==='skills'||action==='remove-skills'){
      const remove=action==='remove-skills';
      return exclusive(async()=>{
        const root=(await api('skills-path')).personalPath;
        const r=await manageSkills({root,storagePath,remove,confirm:(names,skip)=>confirm(`${remove?'移除':'安装或更新'} ${names.length} 个技能，保留 ${skip.length} 个本地文件。\n${names.join('、')}`,remove?'移除':'安装')});
        if(r.ok){
          try{await api('skills/refresh','POST')}catch{note('文件已核对，请重启 Alma 刷新技能。','warning');return {...r,restart:true}}
          note(`技能变更 ${r.changed} 项，保留 ${r.skipped.length} 项。`);
        }
        return r;
      });
    }
    if(action==='restore'){
      if(!await confirm('恢复插件管理的角色和协作开关。请先停止其他配置写入。技能可另行移除。','恢复'))return cancelled;
      const result=await exclusive(()=>manager.rollback());
      note(result.written?'角色已恢复，请新建对话。':'无需要恢复的变更。');return {ok:true,...result};
    }
    if(!['merge','replace'].includes(action))return cancelled;
    const chosen=await chooseModels();if(!chosen||stopped)return cancelled;
    const useCross=chosen.cross===true;
    const team=useCross?profiles.map(p=>({...p,reasoningEffort:cross[p.id].reasoningEffort})):profiles;
    const models=useCross?chosen.models:chosen;
    const options={mode:action,models};
    const preview=await exclusive(()=>manager.preview(team,options));
    if(useCross&&preview.conflicts.length){
      note('有同名本地角色，未应用跨模型方案。请先核对，再选择「应用标准团队」。','warning');
      return {ok:false,conflicts:preview.conflicts};
    }
    const list=ids=>ids.join('、')||'无';
    const message=[`将启用智能体、子任务和角色委派。${action==='replace'?'同名角色将采用标准职责和提示词。':''}`,
      `新增或更新 ${list(preview.changes)}`,`保留本地角色 ${list(preview.conflicts)}`,
      ...(useCross?['跨模型交叉验收 · 交互设计 Medium，其余 High。',...team.map(p=>p.id+' → '+models[p.id].split('/').at(-1)+' · '+p.reasoningEffort)]:[]),
      Object.keys(models).length?'指定模型 '+[...new Set(Object.values(models))].join('、'):'保留本机模型设置。',
      '仅修改 agents，先在本机备份并回读。请勿同时编辑设置。'].join('\n');
    if(!await confirm(message,'备份并应用'))return cancelled;
    const result=await exclusive(async()=>{
      if(useCross&&!crossAvailable((await api('models'))?.data??[]))throw Error('Model unavailable');
      return manager.apply(team,options,preview.expected);
    });
    note(`已核对 ${result.changes.length} 个变更，保留 ${result.conflicts.length} 个同名角色。需要技能时请再次打开设置，完成后新建对话。`,'success');
    return {ok:true,...result};
  }
  const run=async()=>{
    if(stopped||busy)return {ok:false,busy:true};busy=true;
    try{return await configure()}catch(e){
      const hint=e?.message==='Setup locked'?'其他窗口正在配置，或上次操作中断。请核实后再操作。':'操作未确认完成。请检查模型、配置差异和本机备份，勿盲目重试。';
      note(hint,'error');return {ok:false,error:hint};
    }finally{busy=false}
  };
  const subs=[context.commands.register('setup',run),context.commands.register('diagnose',async()=>{
    try{return await diagnose()}catch{return {ok:false,error:'无法读取本机环境'}}
  })];
  if(ui?.createToolbarButton&&ui.showQuickPick&&ui.showConfirmDialog){
    subs.push(ui.createToolbarButton({id:'flow-setup',icon,tooltip:'Alma Flow · 设置与维护',onClick:run}));
  }
  return {dispose(){stopped=true;for(const sub of subs.reverse())sub?.dispose?.()}};
}
