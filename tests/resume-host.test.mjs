import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {diskStore} from '../main.mjs';
import {createLedger} from '../ledger.mjs';
import {createReview} from '../review.mjs';
import {createHandoff} from '../handoff.mjs';
import {supervisor} from '../supervisor.mjs';
import {schedule} from '../schedule.mjs';

test('old authorized target without intake recovers native shell notices across restart and fills slots without duplicate turns',async t=>{
 const dir=mkdtempSync(join(import.meta.dirname,'.resume-host-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const owner='current-thread',workspace='local',model='fixture',origin='app-user',b={project:'old',goal:'ongoing',version:'auto1'},shell=randomUUID();
 const store=diskStore(dir),ledger=createLedger(store,{strict:true});
 const call=async(action,rest={})=>{const r=await ledger(owner,{...b,action,...rest});assert(r.ok,r.error);return r};
 const grant={...b,owner,workspace,model,origin,authorizedAt:Date.now()};
 const k={id:'batch',role:'main',stage:'build',authorization:'existing',next:'verify'};
 const attempt=(await call('enroll',k)).item.attempt;await call('start',{id:k.id,attempt,instance:owner});
 const s=supervisor({context:{},ledger,store,notify(){},stopped:()=>false});
 const e={tool:'Bash',context:{threadId:owner},args:{description:'flow-attempt='+attempt}};
 await s.jobs.before(e,{});await s.jobs.after({...e,result:{bash_id:shell,background:true}});
 const sent=[],anchor=Date.now(),msg=(id,role,text,metadata,time)=>({id,createdAt:new Date(time).toISOString(),metadata,message:{role,parts:[{type:'text',text}]}});
 const prompt=`<system-reminder>A background task you started has finished while you were idle:\n  • [shell] "simulated" (id: ${shell}) ✅ succeeded; read full output with BashOutput — last output: one\ntwo\nRetrieve output</system-reminder>`;
 const rows=[msg(origin,'user','original',{source:'app'},grant.authorizedAt-50000),msg('native','user',prompt,{source:'background-resume',automated:true},anchor+10),msg('reply','assistant','result',{turnEndReason:'stop'},anchor+50)];
 const thread={id:owner,workspaceId:workspace,model,messages:rows,metadata:{activePath:rows.map(m=>m.id)}};
 const run={id:owner,state:'running',busy:true,activity:{generating:false,goalRunning:false,queuedSteers:0,pendingResumes:0,sending:0,backgroundTasks:1,backgroundShells:0}};
 const settings={existing:[grant]};
 async function boot(){
  const db=diskStore(dir),l=createLedger(db,{strict:true}),control=supervisor({context:{},ledger:l,store:db,stopped:()=>false,notify(){}});control.listRuns=async()=>[];
  const review=createReview({store:db,ledger:l,control,stopped:()=>false});
  return createHandoff({store:db,control,interval:0,schedule,onReview:review.sync,now:()=>anchor+15000,policy:async()=>settings,api:async(path,body)=>{
   if(path==='subagents')return {subagents:[]};if(path.endsWith('/run-status'))return run;
   if(path.endsWith('/send')){sent.push(body);return {ok:true,started:true,threadId:owner,model}}return thread;
  }});
 }
  const first=await boot();await first.tick();first.dispose();const second=await boot();await second.tick();
 const status=await second.status(owner);assert.equal(status.used,1);assert.equal(status.expiresAt,undefined);assert.equal(sent.length,1);
 assert.equal((await s.jobs.list(owner))[0].status,'notice');assert.equal((await call('status')).items[0].status,'RUNNING');
 assert.equal((await s.jobs.ack(owner,{...b,id:k.id,attempt,bashId:shell,evidence:'notification'})).ok,false);
 second.dispose();s.dispose();
});
