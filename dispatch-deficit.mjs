import * as tasks from './business-tasks.mjs?v=3.5.0';

const ids=['project','goal','version','id'];
const key=x=>JSON.stringify(ids.map(k=>x?.[k]??''));
const ref=x=>Object.fromEntries([...ids,'businessId','step','revision','attempt','taskId','flowAttempt'].filter(k=>typeof x?.[k]==='string'&&x[k].length<=256).map(k=>[k,x[k]]));
const validRef=x=>x&&ids.every(k=>typeof x[k]==='string'&&x[k].length>0&&x[k].length<=256);

export function dispatchDeficit(snapshot,realBindings=[],currentScope){
 if(Array.isArray(snapshot?.ready)&&snapshot.ready.some(x=>x&&['businessId','step','revision'].some(k=>k in x))&&tasks.isQualifiedSnapshot?.(snapshot)!==true)return calculateDispatchDeficit(null,[],currentScope);
 return calculateDispatchDeficit(snapshot,realBindings,currentScope);
}

export function calculateDispatchDeficit(snapshot,realBindings=[],currentScope){
 const unknown={status:'unknown',source:snapshot?.source??null,revision:snapshot?.revision??null,digest:snapshot?.digest??null,readAt:snapshot?.readAt??null,snapshotId:snapshot?.snapshotId??null,reason:snapshot?.reason??'source_unavailable',lastTrusted:snapshot?.lastTrusted??null,shards:snapshot?.shards??[],eligibleIds:[],boundIds:[],deficitIds:[],blocked:snapshot?.blocked??[],unknownIds:snapshot?.unknownIds??[],eligible:[],ready:[],bound:[],unfulfilled:[],unbound:[],total:snapshot?.total??null};
 if(!snapshot||snapshot.complete!==true||!Array.isArray(snapshot.ready)||!Number.isSafeInteger(snapshot.total)||snapshot.total<0||snapshot.ready.length!==snapshot.total||typeof snapshot.source!=='string'||!snapshot.source||typeof snapshot.revision!=='string'||!snapshot.revision||typeof snapshot.digest!=='string'||!snapshot.digest||!Number.isFinite(Date.parse(snapshot.readAt))||!snapshot.ready.every(validRef))return unknown;
 if(!currentScope||['project','goal','version'].some(k=>typeof currentScope[k]!=='string'||!currentScope[k]||currentScope[k].length>256)||!['project','goal','version'].every(k=>currentScope[k]===snapshot[k]))return unknown;
 if(!snapshot.ready.every(x=>['project','goal','version'].every(k=>x[k]===currentScope[k])&&(!['businessId','step','revision'].some(k=>k in x)||['businessId','step','revision'].every(k=>typeof x[k]==='string'&&x[k].length>0&&x[k].length<=256))))return unknown;
 if(snapshot.tasks!==undefined&&(!Array.isArray(snapshot.tasks)||!snapshot.tasks.every(x=>validRef(x)&&['project','goal','version'].every(k=>x[k]===currentScope[k]))))return unknown;
 const sourceReady=snapshot.ready.filter(x=>x.origin!=='auto'&&x.isAuto!==true);
 const ready=new Map(sourceReady.map(x=>[key(x),x]));
 if(ready.size!==sourceReady.length)return unknown;
 const mapped=sourceReady.filter(x=>x.businessId);
 if(new Set(mapped.map(x=>JSON.stringify([x.businessId,x.step,x.revision]))).size!==mapped.length)return unknown;
 const identity=x=>JSON.stringify([...ids,'businessId','step','revision'].map(k=>x?.[k]??''));
 const trusted=new Set((Array.isArray(realBindings)?realBindings:[]).filter(x=>validRef(x)&&typeof x.taskId==='string'&&x.taskId&&typeof x.attempt==='string'&&x.attempt&&x.flowAttempt===x.attempt&&x.origin!=='auto'&&x.isAuto!==true&&x.role!=='main'&&!x.attemptInvalidated).map(identity));
 const eligible=[...ready.values()].map(ref);
 const bound=eligible.filter(x=>trusted.has(identity(x)));
 const boundIds=new Set(bound.map(key));
 const unfulfilled=eligible.filter(x=>!boundIds.has(key(x)));
 return {status:'known',source:snapshot.source,revision:snapshot.revision,digest:snapshot.digest,readAt:snapshot.readAt,total:snapshot.total,snapshotId:snapshot.snapshotId??null,eligibleIds:eligible.map(x=>x.id),boundIds:bound.map(x=>x.id),deficitIds:unfulfilled.map(x=>x.id),blocked:snapshot.blocked??[],unknownIds:snapshot.unknownIds??[],eligible,ready:eligible,bound,unfulfilled,unbound:unfulfilled};
}