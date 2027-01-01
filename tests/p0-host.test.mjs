import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createReview} from '../review.mjs';

test('periodic review invokes the jobs watchdog with trusted host observations',async()=>{
 const calls=[],run={id:'owner',activity:{backgroundShells:0}},runs=[];
 const state={ok:true,items:[],jobs:[],next:[],plans:[],requirements:[],transitions:[]};
 const data=new Map(),store={get:async(k,d)=>data.get(k)??d,set:async(k,v)=>data.set(k,v),exclusive:async f=>f()};
 const probeShell=async()=>null,readRemote=async()=>null;
 const control={listRuns:async()=>runs,inspect:async()=>state,probeShell,readRemote,jobs:{list:async()=>[],watchdog:async(...args)=>calls.push(args)}};
 const review=createReview({store,ledger:async()=>state,control,stopped:()=>false});
 await review.sync('owner',{id:'owner',metadata:{activePath:[]},messages:[]},run,{project:'p',goal:'g'});
 assert.equal(calls.length,1);assert.equal(calls[0][0],'owner');
 assert.equal(calls[0][1].run,run);assert.equal(calls[0][1].runs,runs);assert.equal(calls[0][1].probeShell,probeShell);assert.equal(calls[0][1].readRemote,readRemote);assert.equal(typeof calls[0][1].now,'number');
});

test('overlapping reviews check each goal and version independently',async()=>{
 let release;const gate=new Promise(r=>{release=r}),checked=[];let reads=0;
 const state={ok:true,items:[],jobs:[],next:[],plans:[],requirements:[],transitions:[]};
 const data=new Map(),store={get:async(k,d)=>data.get(k)??d,set:async(k,v)=>data.set(k,v),exclusive:async f=>f()};
 const control={listRuns:async()=>{if(++reads===1)await gate;return []},inspect:async(_owner,scope)=>{checked.push(scope.goal);return state},jobs:{list:async()=>[]}};
 const review=createReview({store,ledger:async()=>state,control,stopped:()=>false,planTriage:()=>[]});
 const thread={id:'owner',metadata:{activePath:[]},messages:[]},run={id:'owner',activity:{backgroundShells:0}};
 const a=review.sync('owner',thread,run,{project:'p',goal:'a',version:'v1'});
 const b=review.sync('owner',thread,run,{project:'p',goal:'b',version:'v1'});
 const c=review.sync('owner',thread,run,{project:'p',goal:'a',version:'v2'});
 release();await Promise.all([a,b,c]);
 assert.deepEqual(checked.sort(),['a','a','b']);
 const records=data.get('review:owner');
 assert.ok(records[JSON.stringify(['p','a','v1'])]);
 assert.ok(records[JSON.stringify(['p','a','v2'])]);
});


test('fallback board read uses the one open plan and its authorized owner',async t=>{
 const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {diskStore}=await import('../main.mjs');const {supervisor}=await import('../supervisor.mjs');
 const root=mkdtempSync(join(tmpdir(),'flow-board-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const grant={owner:'owner',project:'p',goal:'g',version:'v',origin:'u',workspace:'w',model:'m',authorizedAt:100};
 writeFileSync(join(root,'relay-policy.json'),JSON.stringify({existing:[grant]}));const store=diskStore(root);
 await store.set('alma-flow:autonomy',{owners:[{owner:'owner',current:0,grants:[grant]}]});
 let calls=0;const context={storagePath:root,chat:{getThread:async()=>{calls++;return null}}};
 const state={ok:true,items:[],jobs:[],next:[],plans:[{project:'p',goal:'g',version:'v',closed:false}]};
 const control=supervisor({context,store,ledger:async()=>state,notify(){},stopped:()=>false});
 await control.inspect('owner',{project:'p',goal:'g'});assert.equal(calls,1);
 state.plans.push({project:'p',goal:'other',version:'v',closed:false});
 await control.inspect('owner',{project:'p',goal:'g'});assert.equal(calls,1);control.dispose();
});

test('ackJob describes missing identity fields without inferring them',async t=>{
 const {mkdtempSync,rmSync}=await import('node:fs');const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {activate}=await import('../main.mjs');const root=mkdtempSync(join(tmpdir(),'flow-ack-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const hooks=new Map(),tools=new Map(),reg=m=>(id,fn)=>{m.set(id,fn);return {dispose(){}}};
 const run=await activate({id:'alma-flow',storagePath:root,events:{on:reg(hooks)},tools:{register:reg(tools)},commands:{register:reg(new Map())}});
 const args={action:'ackJob',bashId:'shell',attempt:'a',evidence:'checked'},out={};
 await hooks.get('tool.willExecute')({tool:'plugin--alma-flow--work',context:{threadId:'owner'},args},out);
 const work=tools.get('work');const result=await work.execute(out.args??args);
 assert.equal(result.ok,false);assert.match(result.error,/project.*goal.*version.*id.*attempt.*evidence.*bashId/);
 assert.match(work.description,/ackJob[^。]*project.*goal.*version.*id.*attempt.*evidence.*bashId/);
 await run.dispose();
});