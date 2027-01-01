import {randomUUID} from 'node:crypto';
/* The host owns authorization, scheduling, and delivery. The store must provide
 * durable writes and cross-process exclusive transactions for this single key.
 * A reserved turn is never retried, including after a crash or uncertain send.
 * There is no turn, time, or budget cap here: stop is controlled by explicit
 * revocation, a closed plan, an explicit blocker, or lack of progress. */
const KEY = 'alma-flow:autonomy';
const fields = ['project','goal','version','workspace','model','origin'];
const target = ['project','goal','version','workspace'];
const short = x => typeof x === 'string' && x.trim().length > 0 && x.length <= 512;
const validSnapshot = s => s && ['wait','stop','send'].includes(s.action) &&
  (s.action !== 'send' || (short(s.turn) && short(s.progress)));

export function createAutonomy({store, inspect, send, recover, now = Date.now} = {}) {
  let disposed = false;
  const equipped = () => store && typeof store.exclusive === 'function' && typeof store.get === 'function' &&
    typeof store.set === 'function' && typeof inspect === 'function' && typeof send === 'function' && typeof now === 'function';
  const tx = fn => store.exclusive(async()=>{
    const state = structuredClone(await store.get(KEY, null) ?? {owners:[]});
    if (!Array.isArray(state.owners)) throw new Error('invalid autonomy state');
    return fn(state, async()=>store.set(KEY,state));
  });
  const account = (state, owner) => state.owners.find(x=>x.owner === owner);
  const current = a => a?.grants[a.current];
  const view = g => { if(!g) return null; const {limit,expiresAt,...rest}=g; return g.reason==='stopped'?{...rest,stoppedReview:{status:'pending',releaseCondition:'verify original stop intent and current authorization before recovery'}}:rest; };
  const stop = async (owner, index, reason) => tx(async(state,save)=>{
    const a=account(state,owner), g=a?.grants[index];
    if (g && !g.reason) { g.reason=reason; await save(); }
  });
  const release = (a,g) => {
    const at=a.turns.lastIndexOf(g.pending); if(at>=0)a.turns.splice(at,1);
    g.used=Math.max(0,g.used-1); g.progress=g.pendingPreviousProgress??null;
    g.pending=null; delete g.pendingPhase; delete g.pendingToken; delete g.pendingPreviousProgress; delete g.pendingRequestId; delete g.pendingFault; delete g.pendingObligations; delete g.pendingRecovery;
  };
  const accept = (g, requestId) => {
    g.acceptedAt=now();
    if(g.pendingRecovery && g.delivery){
      g.delivery.recovered=true;
      g.delivery.retry={turn:g.pending,requestId:short(requestId)?requestId:null};
    }
    else g.delivery={turn:g.pending,requestId:short(requestId)?requestId:null,obligations:g.pendingObligations??[],recovered:false};
    g.pending=null;delete g.pendingPhase;delete g.pendingToken;delete g.pendingPreviousProgress;delete g.pendingRequestId;delete g.pendingFault;delete g.pendingObligations;delete g.pendingRecovery;
  };
  async function process(owner) {
    let ref;
    try {
      ref = await tx(async(state,save)=>{
        const a=account(state,owner), g=current(a);
        if (!g || disposed) return null;
        if (g.pending && g.pendingPhase==='reserved') { release(a,g); await save(); }
        if (g.reason && !g.pending) return null;
        return {index:a.current, grant:view(g)};
      });
      if (!ref) return;
      if (ref.grant.pending) {
        const result=typeof recover==='function' ? await recover(owner,ref.grant) : {status:'UNKNOWN'};
        await tx(async(state,save)=>{
          const a=account(state,owner),g=a?.grants[ref.index];
          if(!g || g.pending!==ref.grant.pending || g.pendingToken!==ref.grant.pendingToken) return;
          if(result?.status==='NOT_SENT') release(a,g);
          else if(result?.status==='ACCEPTED') accept(g,result.requestId??g.pendingRequestId);
          else {
            if(g.pendingPhase==='unknown'&&(!g.pendingFault||now()>=g.pendingFault.nextCheckAt)){
              g.pendingFault={reason:'delivery_unconfirmed',firstFoundAt:g.pendingFault?.firstFoundAt??now(),nextCheckAt:now()+60000};await save();
            }
            return;
          }
          await save();
        });
        if(result?.status!=='NOT_SENT'&&result?.status!=='ACCEPTED')await inspect(owner,ref.grant);
        return;
      }
      const snapshot=await inspect(owner,ref.grant);
      if(!validSnapshot(snapshot)) { await stop(owner,ref.index,'inspect_failed'); return; }
      if(snapshot.action==='wait') return;
      if(snapshot.action==='stop') { await stop(owner,ref.index,'stopped'); return; }
      const token=randomUUID();
      const reserved=await tx(async(state,save)=>{
        const a=account(state,owner),g=current(a);
        if(!g || a.current!==ref.index || g.reason || g.pending || disposed || a.turns.includes(snapshot.turn))return false;
        a.turns.push(snapshot.turn); g.used++; g.pendingPreviousProgress=g.progress; g.progress=snapshot.progress;
        g.pending=snapshot.turn; g.pendingPhase='reserved'; g.pendingToken=token;
        g.pendingObligations=Array.isArray(snapshot.obligations)?snapshot.obligations:[];g.pendingRecovery=snapshot.recovery===true;
        await save(); return true;
      });
      if(!reserved)return;
      const check=await inspect(owner,ref.grant);
      if(!validSnapshot(check)||check.action!=='send'||check.turn!==snapshot.turn||check.progress!==snapshot.progress||JSON.stringify(check.obligations??[])!==JSON.stringify(snapshot.obligations??[])||check.recovery!==snapshot.recovery){
        await tx(async(state,save)=>{const a=account(state,owner),g=a?.grants[ref.index];if(g?.pendingToken===token&&g.pendingPhase==='reserved'){release(a,g);await save();}});
        return;
      }
      const allowed=await tx(async(state,save)=>{
        const a=account(state,owner),g=current(a);
        if(!g||a.current!==ref.index||g.reason||g.pendingToken!==token||g.pendingPhase!=='reserved'||disposed)return false;
        g.pendingPhase='sending';await save();return true;
      });
      if(!allowed)return;
      let result;
      try { result=await send(owner,ref.grant,{...snapshot}); } catch { result={status:'UNKNOWN',reason:'send_error'}; }
      await tx(async(state,save)=>{
        const a=account(state,owner),g=a?.grants[ref.index];
        if(!g||g.pendingToken!==token)return;
        if(result?.status==='NOT_SENT') release(a,g);
        else if(result===true||result?.status==='ACCEPTED') accept(g,result?.requestId);
        else if(result?.status==='FAILED'&&result.sent===true){g.pending=null;delete g.pendingPhase;delete g.pendingToken;delete g.pendingPreviousProgress;delete g.pendingRequestId;if(!g.reason)g.reason='send_failed';}
        else {g.pendingPhase='unknown';if(result?.requestId)g.pendingRequestId=result.requestId;}
        await save();
      });
    } catch {
      // A failed read or write cannot establish whether an external action happened.
    }
  }
  const revokedAt = a => typeof a?.revokedAt === 'number' && Number.isFinite(a.revokedAt) ? a.revokedAt : null;
  return {
    async grant(owner,input) {
      if (disposed || !equipped() || !short(owner) || !input || !fields.every(f=>short(input[f])) || typeof input.trial!=='boolean') return {ok:false,error:'invalid or unavailable'};
      try {
        return await tx(async(state,save)=>{
          let a=account(state,owner);
          if (!a) { a={owner,grants:[],current:-1,turns:[]}; state.owners.push(a); }
          if (input.existing && (!Number.isFinite(input.authorizedAt) || (revokedAt(a)!==null && revokedAt(a) >= input.authorizedAt))) return {ok:false,error:'revoked'};
          const i=a.grants.findIndex(g=>target.every(f=>g[f]===input[f]));
          if (i!==-1) {
            const g=a.grants[i];
            if (i!==a.current || g.reason) return {ok:false,error:g.reason || 'inactive'};
            return {ok:true,...view(g)};
          }
          const t=input.originAt??now(); if (!Number.isFinite(t)||t>now()) return {ok:false,error:'invalid clock'};
          const g={...Object.fromEntries(fields.map(f=>[f,input[f]])),trial:input.trial,...(input.existing?{existing:true,authorizedAt:input.authorizedAt}:{}),used:0,reason:null,progress:null,pending:null};
          if(input.existing&&input.scope==='project'){
            g.pool={origin:input.pool?.origin??input.origin,goal:input.pool?.goal??input.goal,version:input.pool?.version??input.version};
            if(input.pool){
              const old=current(a);
              if(!old?.pool||old.pending||old.reason||old.trial||old.authorizedAt!==input.authorizedAt||
                 old.model!==input.model||old.project!==input.project||old.workspace!==input.workspace||old.origin!==input.previousOrigin||
                 ['origin','goal','version'].some(k=>old.pool[k]!==g.pool[k]))return {ok:false,error:'inactive project scope'};
              g.used=old.used;
            }
          }
          if (current(a) && !current(a).reason) current(a).reason='replaced';
          a.grants.push(g); a.current=a.grants.length-1; await save();
          return {ok:true,...view(g)};
        });
      } catch { return {ok:false,error:'store failure'}; }
    },
    async revoke(owner) {
      if (!short(owner) || !equipped()) return {ok:false,error:'invalid or unavailable'};
      try { return await tx(async(state,save)=>{let a=account(state,owner);if(!a){a={owner,grants:[],current:-1,turns:[]};state.owners.push(a)} a.revokedAt=now();const g=current(a);if(g)g.reason='revoked';await save();return {ok:true};}); }
      catch {return {ok:false,error:'store failure'};}
    },
    async status(owner) {
      if (!short(owner) || !equipped()) return null;
      try { return await tx(async state=>view(current(account(state,owner)))); }
      catch {return null;}
    },
    async tick(owner) {
      if (disposed || !equipped() || (owner!==undefined && !short(owner))) return {ok:false,error:'invalid or unavailable'};
      try {
        const owners = owner===undefined ? await tx(async state=>state.owners.map(a=>a.owner)) : [owner];
        for (const id of owners) { if (disposed) break; await process(id); }
        return {ok:true};
      } catch {return {ok:false,error:'store failure'};}
    },
    dispose() { disposed=true; }
  };
}
