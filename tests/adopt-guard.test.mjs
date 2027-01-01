import test from 'node:test';
import assert from 'node:assert/strict';
import {createLedger} from '../ledger.mjs';
import {successors} from '../business-auth.mjs';

const scope={project:'p',goal:'g',version:'auto1'};
const grant={...scope,owner:'owner',origin:'u',workspace:'ws',model:'m',authorizedAt:1,allowedSteps:['test'],businessSteps:[]};
const step=(id,businessId)=>({id,businessId,step:'triage',role:'researcher',depends:[],next:'inspect'});
async function fixture(){
 const data=new Map(); const store={get:async(k,d)=>structuredClone(data.has(k)?data.get(k):d),set:async(k,v)=>data.set(k,structuredClone(v))};
 let proof={grant,revision:'board1',sourceIds:['a','b'],cardRevisions:{a:'a1',b:'b1'}};
 const ledger=createLedger(store,{strict:true,verifyBusiness:async()=>proof});
 const run=input=>ledger('owner',{...scope,...input});
 assert.equal((await run({action:'enroll',id:'legacy',role:'developer',stage:'任务执行',next:'inspect',authorization:'仅跟踪当前会话已有操作，不新增授权'})).ok,true);
 return {run,set:p=>proof=p,get:()=>proof};
}
test('mapping id cannot equal any business card id',async()=>{
 const f=await fixture();
 const result=await f.run({action:'adopt',revision:'board1',steps:[step('b','a')]});
 assert.equal(result.ok,false);
});
test('unrelated board change preserves a mapping; changed card blocks dispatch',async()=>{
 const f=await fixture();
 assert.equal((await f.run({action:'adopt',revision:'board1',steps:[step('work-b','b')]})).ok,true);
 let status=await f.run({action:'status'}); const item=status.items.find(i=>i.id==='work-b');
 assert.equal(item.revision,'board1'); assert.equal(item.cardRevision,'b1'); assert.equal(item.businessGrant.sourceIds,undefined);
 f.set({...f.get(),revision:'board2',sourceIds:['a','b','c'],cardRevisions:{a:'a1',b:'b1',c:'c1'}});
 const claim=await f.run({action:'claim',id:'work-b'}); assert.equal(claim.ok,true,claim.error);
 f.set({...f.get(),cardRevisions:{a:'a1',b:'b2',c:'c1'}});
 assert.equal((await f.run({action:'dispatch',id:'work-b',role:'researcher',attempt:claim.item.attempt})).ok,false);
});
test('successor retains observed triage when only another card changes',()=>{
 const triage={...scope,id:'triage-b',businessId:'b',step:'triage',role:'researcher',origin:'formal',revision:'board1',cardRevision:'b1',businessGrant:grant,status:'DONE',attempt:'attempt',instance:'instance',evidence:'done',attempts:[{attempt:'attempt',instance:'instance',trustedBinding:true,version:'auto1',evidence:'done',completedAt:'now'}]};
 const row={businessId:'b',step:'test',role:'qa-delivery',writeScope:'/tmp/work',depends:[],revision:'board2'};
 const proof={revision:'board2',sourceIds:['a','b','c'],cardRevisions:{a:'a1',b:'b1',c:'c1'},grant:{...grant,businessSteps:[row]}};
 assert.equal(successors({businessSnapshot:{revision:'board2'},items:[triage]},proof).length,1);
 assert.equal(successors({businessSnapshot:{revision:'board2'},items:[triage]},{...proof,cardRevisions:{...proof.cardRevisions,b:'b2'}}).length,0);
});
