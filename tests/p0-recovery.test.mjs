import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {randomUUID, createHash} from 'node:crypto';
const base = existsSync(new URL('./jobs.mjs', import.meta.url)) ? './' : '../';
const {createJobs} = await import(base + 'jobs.mjs');
const {createReview} = await import(base + 'review.mjs');
const {reconcileReceipts} = await import(base + 'receipts.mjs');
const {createLedger} = await import(base + 'ledger.mjs');
const {recoverOutput} = await import(base + 'relay.mjs');

function setup() {
  const data = new Map(); let lock = Promise.resolve();
  const store = {get: async (k,d) => structuredClone(data.get(k) ?? d), set: async (k,v) => data.set(k,structuredClone(v)), exclusive(fn) { const p=lock.then(fn); lock=p.catch(()=>{}); return p; }};
  return {data,store};
}
const stamp = n => new Date(n).toISOString();
const emptyThread = {id:'owner',metadata:{activePath:[]},messages:[]};

test('review sync rejects receipts for a different version of the same goal', async () => {
  const {store}=setup(), calls=[]; const now=Date.now();
  const item={project:'p',goal:'g',id:'i',version:'old',attempt:'a',instance:'child',status:'RUNNING',attempts:[{version:'old',attempt:'a',instance:'child',trustedBinding:true,dispatchedAt:stamp(now-3000),startedAt:stamp(now-1000)}]};
  const ledger=async (_owner,input)=>{ if(input.action==='status') return {ok:true,items:[item]}; calls.push(input); return {ok:true}; };
  const control={listRuns:async()=>[{id:'child',parentThreadId:'owner',state:'completed',startedAt:stamp(now-2000),updatedAt:stamp(now)}],jobs:{list:async()=>[]},inspect:async()=>({ok:true,items:[],next:[],jobs:[],plans:[]})};
  await createReview({store,ledger,control,stopped:()=>false}).sync('owner',emptyThread,{id:'owner',activity:{backgroundShells:0}},{project:'p',goal:'g',version:'new'});
  assert.equal(calls.length,0);
});

test('query error UNKNOWN recovers trusted child terminal, other UNKNOWN remains held', async()=>{
  const now=Date.now();
  for(const reason of ['task_output_error','other']){
    const item={project:'p',goal:'g',id:'i',version:'v',attempt:'a',instance:'child',role:'developer',status:'UNKNOWN',reason,attempts:[{version:'v',attempt:'a',instance:'child',trustedBinding:true,dispatchedAt:stamp(now-3000),startedAt:stamp(now-1000)}]};
    const calls=[]; const ledger=async(_o,x)=>x.action==='status'?{ok:true,items:[item]}:(calls.push(x),{ok:true});
    await reconcileReceipts({owner:'owner',thread:emptyThread,runs:[{id:'child',parentThreadId:'owner',state:'completed',startedAt:stamp(now-2000),updatedAt:stamp(now)}],ledger,jobs:{list:async()=>[]},now});
    assert.equal(calls.length,reason==='task_output_error'?1:0);
  }
});

test('late TaskOutput requires a unique original bound run and preserves formal acceptance', async()=>{
  for(const mode of ['valid','other','old','thread','forged','duplicate','binding']) {
    const {store}=setup(), now=Date.now(), attempt=randomUUID();
    const item={id:'i',version:'v',attempt,instance:'child',role:'developer',origin:'formal',status:'UNKNOWN',reason:mode==='other'?'other':'task_output_error',needsCheck:true,depends:[],attempts:[{attempt,version:'v',instance:'child',trustedBinding:true,dispatchedAt:stamp(now-3000),startedAt:stamp(now-1000)}]};
    if(mode==='binding') item.attempts.push({...item.attempts[0],attempt:randomUUID()});
    await store.set('alma-flow:owners',{[JSON.stringify(['p','g'])]:'owner'});
    await store.set('alma-flow:thread:owner',{groups:[{project:'p',goal:'g',items:[item]}]});
    const ledger=createLedger(store,{strict:true});
    const run={id:'child',parentThreadId:mode==='thread'?'elsewhere':'owner',state:'completed',startedAt:stamp(now-2000),updatedAt:stamp(now-500)};
    const result={task_id:'child',status:'completed',updatedAt:mode==='forged'?stamp(now-400):run.updatedAt,...(mode==='old'?{attempt:randomUUID()}:{})};
    const event={tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'child'},result};
    const out=await recoverOutput(event,ledger,async()=>mode==='duplicate'?[run,run]:[run]);
    const [saved]=(await ledger('owner',{action:'status'})).items;
    assert.equal(out.marked,mode==='valid',mode);
    assert.equal(saved.observed?.reason,mode==='valid'?'succeeded':undefined,mode);
    assert.equal(saved.status,'UNKNOWN'); assert.equal(saved.needsCheck,true);
  }
});

test('remote failed terminal mirrors ledger and corrects earlier auto completion',async()=>{
  for(const status of ['RUNNING','DONE']){
    const {store}=setup(), now=Date.now()+1000, attempt=randomUUID(), bashId=randomUUID(), binding={host:'host',root:'/work'};
    const item={project:'p',goal:'g',id:'i',version:'v',attempt,instance:'owner',role:'main',origin:'auto',status,binding,attempts:[{attempt,version:'v',instance:'owner',trustedBinding:true,binding,startedAt:stamp(now-5000)}]};
    const calls=[]; const ledger=async(_o,x)=>x.action==='status'?{ok:true,items:[item]}:(calls.push(x),{ok:true});
    const jobs=createJobs(store,ledger), command='ssh host work', fingerprint=createHash('sha256').update(command).digest('hex');
    await store.set('jobs:owner',{pending:[{project:'p',goal:'g',id:'i',version:'v',attempt,bashId,commandFingerprint:fingerprint,status:'running',startedAt:stamp(now-4000),updatedAt:stamp(now-3000),finishedAt:null}],acknowledged:[]});
    await jobs.watchdog('owner',{scope:{project:'p',goal:'g',version:'v'},now,readRemote:async()=>({owner:'owner',...binding,attempt,bashId,commandFingerprint:fingerprint,at:now-1,exitCode:1})});
    assert.equal((await jobs.list('owner'))[0].status,'failed');
    assert.equal(calls[0]?.action,status==='DONE'?'correctAutoTerminal':'observe');
    assert.equal(calls[0]?.reason,'failed');
  }
});


test('real ledger retains formal acceptance and corrects conflicting auto receipt', async()=>{
  const now=Date.now(), binding={host:'h',root:'/w'};
  for(const mode of ['formal','auto','done']) {
    const {store}=setup(), attempt=randomUUID(), bashId=randomUUID();
    const item={id:'i',version:'v',attempt,instance:mode==='formal'?'child':'owner',role:mode==='formal'?'developer':'main',origin:mode==='formal'?'formal':'auto',status:mode==='formal'?'UNKNOWN':mode==='done'?'DONE':'RUNNING',reason:'task_output_error',needsCheck:mode==='formal',binding,depends:[],attempts:[{attempt,version:'v',instance:mode==='formal'?'child':'owner',trustedBinding:true,binding,dispatchedAt:stamp(now-3000),startedAt:stamp(now-2000)}]};
    if(mode==='done') item.observed={reason:'succeeded',attempt,instance:'owner'};
    await store.set('alma-flow:owners',{[JSON.stringify(['p','g'])]:'owner'});
    await store.set('alma-flow:thread:owner',{groups:[{project:'p',goal:'g',items:[item]}]});
    const ledger=createLedger(store,{strict:true}), jobs=createJobs(store,ledger);
    if(mode==='formal') {
      await reconcileReceipts({owner:'owner',thread:emptyThread,runs:[{id:'child',parentThreadId:'owner',state:'completed',startedAt:stamp(now-2500),updatedAt:stamp(now-1000)}],ledger,jobs,now});
      const [out]=(await ledger('owner',{action:'status'})).items;
      assert.equal(out.observed?.reason,'succeeded'); assert.equal(out.status,'UNKNOWN'); assert.equal(out.needsCheck,true);
    } else {
      const commandFingerprint=createHash('sha256').update('ssh').digest('hex');
      await store.set('jobs:owner',{pending:[{project:'p',goal:'g',id:'i',version:'v',attempt,bashId,commandFingerprint,status:'running',startedAt:stamp(now-1500),updatedAt:stamp(now-1500),finishedAt:null}],acknowledged:[]});
      await jobs.watchdog('owner',{scope:{project:'p',goal:'g',version:'v'},now,readRemote:async()=>({owner:'owner',...binding,attempt,bashId,commandFingerprint,at:now-500,exitCode:1})});
      const [out]=(await ledger('owner',{action:'status'})).items;
      assert.equal(out.observed?.reason,'failed');
      if(mode==='done') { assert.equal(out.status,'UNKNOWN'); assert.equal(out.needsCheck,true); assert.equal(out.observationConflicts.length,1); }
    }
  }
});