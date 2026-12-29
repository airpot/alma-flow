import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {join} from 'node:path';
import {manageSkills,skills} from '../setup/skills.mjs';

async function setup(t){
  const dir=await fs.mkdtemp(join(import.meta.dirname,'.skills-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=join(dir,'个人 技能'),storagePath=join(dir,'storage');
  const run=(remove=false,consent=true)=>manageSkills({root,storagePath,remove,confirm:async()=>consent});
  return {root,storagePath,run};
}

test('missing personal directory is created only after confirmation',async t=>{
  const {root,run}=await setup(t);
  assert((await run(false,false)).cancelled);
  await assert.rejects(fs.stat(root),{code:'ENOENT'});
  assert.equal((await run()).changed,8);
  assert.equal((await run(true)).changed,8);
});

test('resume after ownership write failure and remove only owned files',async t=>{
  const {root,storagePath,run}=await setup(t);await fs.mkdir(root);
  const original=fs.rename;
  const fault=t.mock.method(fs,'rename',async(from,to)=>{
    if(to===join(storagePath,'flow-skills.json')&&await fs.stat(join(root,skills[0],'SKILL.md')).catch(()=>null))throw Error('injected failure');
    return original(from,to);
  });
  await assert.rejects(run(),/injected failure/);fault.mock.restore();
  await run();assert.equal((await fs.readdir(root)).length,8);
  await run(true);assert.deepEqual(await fs.readdir(root),[]);
});

test('pre-existing skill with identical body is never claimed',async t=>{
  const {root,run}=await setup(t);const dir=join(root,skills[0]);await fs.mkdir(dir,{recursive:true});
  const original=await fs.readFile(new URL('../skills/'+skills[0]+'/SKILL.md',import.meta.url));
  await fs.writeFile(join(dir,'SKILL.md'),original);
  assert.equal((await run()).changed,7);assert.equal((await run(true)).changed,7);
  assert.deepEqual(await fs.readFile(join(dir,'SKILL.md')),original);
});
