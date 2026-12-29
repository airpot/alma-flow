import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';

export const skills=['intake','requirements','design','review','development','acceptance','delivery','recovery'].map(x=>'flow-'+x);
const hash=data=>createHash('sha256').update(data).digest('hex');
const maybe=async fn=>{try{return await fn()}catch(e){if(e.code==='ENOENT')return null;throw e}};
async function checksum(folder){
  const dir=await maybe(()=>fs.lstat(folder));
  if(!dir)return null;
  if(!dir.isDirectory()||dir.isSymbolicLink())return 'foreign';
  const path=join(folder,'SKILL.md');
  const s=await maybe(()=>fs.lstat(path));
  if(!s)return 'empty';
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)return 'foreign';
  return hash(await fs.readFile(path));
}

export async function manageSkills({root,storagePath,remove=false,confirm}){
  if(!isAbsolute(root))throw Error('Invalid skills directory');
  const home=await maybe(()=>fs.realpath(root))??resolve(root);
  const file=join(storagePath,'flow-skills.json');
  const state=JSON.parse(await maybe(()=>fs.readFile(file,'utf8'))||'{}');
  if(state.home&&state.home!==home)throw Error('Skills location changed');
  const owned=state.owned??{};
  const save=async pending=>{
    const temp=file+'.'+randomUUID();
    try{
      await fs.writeFile(temp,JSON.stringify({home,owned,pending}),{flag:'wx',mode:0o600,flush:true});
      await fs.rename(temp,file);
    }finally{await maybe(()=>fs.unlink(temp))}
  };
  // Reconcile only the last operation already approved by the user.
  if(state.pending){
    const {id,before,after,stage}=state.pending;
    if(!skills.includes(id)||!/^\.flow-[a-f0-9-]{36}$/.test(stage))throw Error('Invalid pending skill');
    const folder=join(home,id),actual=await checksum(folder);
    if(actual==='foreign')throw Error('Skill location changed');
    const tmp=join(folder,stage);
    const staged=await maybe(()=>fs.lstat(tmp));
    if(after===null&&(actual===null||actual==='empty')){
      if(actual==='empty'&&!(await fs.readdir(folder)).length)await fs.rmdir(folder);
      delete owned[id];
    }else if(actual===after&&!staged){owned[id]=after}
    else if(actual===before||(!before&&actual==='empty')){
      if(staged&&staged.isFile()&&!staged.isSymbolicLink())await fs.unlink(tmp);
      if(!before&&actual==='empty'&&!(await fs.readdir(folder)).length)await fs.rmdir(folder);
    }else throw Error('Skill changed during recovery');
    await save(null);
  }
  const plans=[],skipped=[];
  for(const id of skills){
    const folder=join(home,id),before=await checksum(folder);
    if(before!==null&&(!owned[id]||owned[id]!==before)){skipped.push(id);continue}
    if(remove&&!before)continue;
    const content=await fs.readFile(new URL('../skills/'+id+'/SKILL.md',import.meta.url));
    const after=remove?null:hash(content);
    if(before!==after)plans.push({id,folder,content,before,after});
  }
  if(!plans.length)return {ok:true,changed:0,skipped};
  if(await confirm(plans.map(p=>p.id),skipped)!==true)return {ok:false,cancelled:true};
  await fs.mkdir(storagePath,{recursive:true,mode:0o700});
  await fs.mkdir(home,{recursive:true});
  if(await fs.realpath(root)!==home)throw Error('Skills location changed');
  let changed=0;
  for(const {id,folder,content,before,after} of plans){
    if(await checksum(folder)!==before)throw Error('Skill changed');
    const stage='.flow-'+randomUUID();
    const dest=join(folder,'SKILL.md'),temp=join(folder,stage);
    if(!before)await fs.mkdir(folder);
    try{await save({id,before,after,stage})}catch(e){if(!before)await fs.rmdir(folder);throw e}
    if(remove){
      if(await checksum(folder)!==before)throw Error('Skill changed');
      await fs.unlink(dest);delete owned[id];
      if(!(await fs.readdir(folder)).length)await fs.rmdir(folder);
    }else{
      await fs.writeFile(temp,content,{flag:'wx',flush:true});
      if(await checksum(folder)!==(before??'empty'))throw Error('Skill changed');
      await fs.rename(temp,dest);
      if(await checksum(folder)!==after)throw Error('Skill readback mismatch');
      owned[id]=after;
    }
    await save(null);changed++;
  }
  return {ok:true,changed,skipped};
}
