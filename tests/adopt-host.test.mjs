import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activate,diskStore} from '../main.mjs';

test('board completion has no autonomy write side effects',async t=>{
 const root=await mkdtemp(join(tmpdir(),'flow-board-read-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const hooks=new Map(),reg=m=>(id,fn)=>{m.set(id,fn);return {dispose(){}}};
 const plugin=await activate({id:'alma-flow',storagePath:root,events:{on:reg(hooks)},tools:{register:reg(new Map())},commands:{register:reg(new Map())}});
 t.after(()=>plugin.dispose());
 const store=diskStore(root),key='alma-flow:autonomy';
 const initial={owners:[{owner:'owner',current:0,turns:['turn'],grants:[{project:'p',goal:'g',version:'v',workspace:'w',model:'m',origin:'u',used:1,pending:'turn',pendingPhase:'reserved',progress:'x'}]}]};
 await store.set(key,initial);
 await hooks.get('tool.didExecute')({tool:'plugin--alma-flow--work',args:{action:'board'},context:{threadId:'owner'},result:{ok:true}},{});
 assert.deepEqual(await store.get(key,null),initial);
});


test('authorized review adopts planned steps and reinspects without cloning snapshot',async()=>{
 const {createReview}=await import('../review.mjs');
 const snapshot={revision:'rev'}, state={ok:true,businessSnapshot:snapshot,jobs:[],items:[],next:[],plans:[]};
 let inspections=0;const calls=[];
 const control={listRuns:async()=>[],jobs:{list:async()=>[]},inspect:async()=>{inspections++;return state}};
 const store={exclusive:async fn=>fn(),get:async()=>({}),set:async()=>{}};
 const planTriage=(value,actual)=>{assert.equal(value,snapshot);assert.equal(actual,state);return [{id:'triage-a',businessId:'a',step:'triage'}]};
 const ledger=async(owner,args)=>{calls.push({owner,args});return {ok:true}};
 const review=createReview({store,ledger,control,stopped:()=>false,planTriage});
 await review.sync('owner',{id:'owner',messages:[]},{id:'owner',activity:{backgroundShells:0}},{project:'p',goal:'g',version:'v'});
 assert.deepEqual(calls.find(x=>x.args.action==='adopt'),{owner:'owner',args:{project:'p',goal:'g',version:'v',action:'adopt',revision:'rev',steps:[{id:'triage-a',businessId:'a',step:'triage'}]}});
 assert.equal(inspections,2);
});

test('supervisor retains the exact qualified snapshot object',async()=>{
 const {supervisor}=await import('../supervisor.mjs');
 const snapshot={qualified:true,revision:'r',ready:[]};
 const state={ok:true,items:[],next:[],plans:[],jobs:[]};
 const control=supervisor({context:{flowBusinessSnapshot:async()=>snapshot},store:{},ledger:async()=>({...state}),notify(){},stopped:()=>false});
 try{assert.equal((await control.inspect('owner')).businessSnapshot,snapshot)}finally{control.dispose()}
});

test('revoked grant never adopts',async()=>{
 const {createReview}=await import('../review.mjs');let called=false;
 const review=createReview({store:{},ledger:async()=>{called=true},control:{},stopped:()=>false,planTriage:()=>{called=true}});
 await review.sync('owner',{id:'owner'},{id:'owner'},{project:'p',goal:'g',version:'v',reason:'revoked'});
 assert.equal(called,false);
});