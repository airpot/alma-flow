import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,readdir,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mountSetup, modelMap} from '../setup/wizard.mjs';
import {activate} from '../main.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
async function mock(t){
  const dir=await mkdtemp(join(root,'.test-install-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const skills=join(dir,'技能 目录');await mkdir(skills);
  const agents={profiles:[],enabled:false,subagents:false,allowSubagentDelegation:false};
  const state={agents,untouched:1};const calls=[],answers=[],events={},commands={},tools={},notes=[];
  const api=async(path,method='GET',data)=>{
    calls.push([path,method]);
    if(path==='settings'){
      if(method==='PUT'){assert.deepEqual(Object.keys(data),['agents']);state.agents=structuredClone(data.agents);}
      return structuredClone(state);
    }
    if(path==='models')return {data:[{providerId:'local',id:'test-model',capabilities:{functionCalling:true}}]};
    if(path==='skills-path')return {personalPath:skills};
    if(path==='skills/refresh')return {};
    throw Error('unexpected request');
  };
  const reg=target=>(k,fn)=>{target[k]=fn;return {dispose(){delete target[k]}}};
  const ctx={id:'alma-flow-v2',storagePath:dir,extensionPath:root,commands:{register:reg(commands)},events:{on:reg(events)},tools:{register:reg(tools)},ui:{showQuickPick:async items=>{const v=answers.shift();if(v!==undefined)assert(items.some(x=>x.value===v),String(v));return v},showConfirmDialog:async()=>answers.shift(),showNotification:m=>notes.push(m)}};
  return {ctx,dir,skills,answers,calls,state,events,commands,tools,api};
}
test('activation is passive, no settings requests, dispose unregisters setup',async t=>{
  const x=await mock(t);const plugin=await activate(x.ctx);
  assert.equal(typeof x.commands.setup,'function');assert.equal(x.commands.health().version,'3.0.0');
  const out={};await x.events['chat.system.transform']({systemPrompt:'base'},out);assert.match(out.systemPrompt,/project-manager/);
  plugin.dispose();assert.equal(x.commands.setup,undefined);assert.equal(x.calls.length,0);
});
test('cancel, clean install, repair, edited skill protection and team restore',async t=>{
  const x=await mock(t);const sub=mountSetup(x.ctx,x.api);t.after(()=>sub.dispose());
  const run=async(...answers)=>{x.answers.push(...answers);return x.commands.setup()};
  await run('replace','inherit',false);assert(!x.calls.some(([,m])=>m==='PUT'));
  assert((await run('replace','inherit',true)).ok);assert.equal(x.state.agents.profiles.length,11);
  assert.equal(x.state.agents.profiles.flatMap(i=>i.delegatesTo).length,9);assert(x.state.agents.subagents);
  assert.equal(x.state.untouched,1);
  await run('merge','inherit',true);assert.equal(x.calls.filter(([,m])=>m==='PUT').length,1);
  assert((await run('skills',true)).ok);assert.equal((await readdir(x.skills)).length,8);
  const local=join(x.skills,'flow-design','SKILL.md');await writeFile(local,'local edit');
  assert.equal((await run('skills')).changed,0);assert.equal(await readFile(local,'utf8'),'local edit');
  await run('remove-skills',true);assert.deepEqual(await readdir(x.skills),['flow-design']);
  await run('restore',true);assert.deepEqual(x.state.agents.profiles,[]);assert(!x.state.agents.enabled);
});
test('author model mapping is all or nothing, missing provider never installed',()=>{
  const roles=[{id:'dev'},{id:'qa'}];const saved={dev:'a:x',qa:'a:y'};
  assert.throws(()=>modelMap(roles,'author',['a:x'],saved));
  assert.deepEqual(modelMap(roles,'inherit',[],saved),{});
  assert.deepEqual(modelMap(roles,'author',['a:x','a:y'],saved),saved);
});
