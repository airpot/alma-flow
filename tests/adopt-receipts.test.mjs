import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileReceipts } from '../receipts.mjs';
import { recoverOutput } from '../relay.mjs';

const now = Date.now(), stamp = n => new Date(now + n).toISOString();
const item = { project:'p', goal:'g', id:'work', role:'developer', instance:'child', attempt:'a', version:'v', status:'RUNNING', attempts:[{instance:'child', attempt:'a', version:'v', trustedBinding:true, dispatchedAt:stamp(-4000), startedAt:stamp(-2000)}] };
const run = {id:'child', parentThreadId:'owner', state:'completed', startedAt:stamp(-3000), updatedAt:stamp(-1000)};
const thread = {id:'owner', metadata:{activePath:[]}, messages:[]};
const conflicts = [{agentId:'operator'}, {agent_id:'operator'}, {role:'operator'}, {version:'old'}, {attempt:'old'}, {flowAttempt:'old'}, {taskId:'other'}, {task_id:'other'}, {instance:'other'}, {threadId:'other'}, {parentThreadId:'other'}, {parent:{threadId:'other'}}, {project:'other'}, {goal:'other'}];

test('inspection rejects explicit conflicting run identity and accepts sparse or consistent originals', async () => {
  for (const patch of [...conflicts, {id:'other'}, {parent:{agentId:'operator'}}]) {
    let writes=0; const ledger=async (_owner, op)=>op.action==='status'?{ok:true,items:[item]}:(writes++,{ok:true});
    await reconcileReceipts({owner:'owner',thread,runs:[{...run,...patch}],ledger,jobs:{list:async()=>[]},now});
    assert.equal(writes,0,JSON.stringify(patch));
  }
  for (const extra of [{},{agent_id:'developer',version:'v',attempt:'a',flowAttempt:'a',taskId:'child'}]) {
    let writes=0; const ledger=async (_owner, op)=>op.action==='status'?{ok:true,items:[item]}:(writes++,{ok:true});
    await reconcileReceipts({owner:'owner',thread,runs:[{...run,...extra}],ledger,jobs:{list:async()=>[]},now});
    assert.equal(writes,1);
  }
});

test('direct callback rejects identity conflicts in output and consulted host snapshot', async () => {
  const event={tool:'TaskOutput',context:{threadId:'owner'},args:{task_id:'child'},result:{task_id:'child',status:'completed',updatedAt:run.updatedAt}};
  for (const patch of conflicts) {
    let writes=0; const ledger=async (_owner,op)=>op.action==='status'?{ok:true,items:[item]}:(writes++,{ok:true});
    await recoverOutput({...event,result:{...event.result,...patch}},ledger);
    assert.equal(writes,0,JSON.stringify(patch));
    const late={...item,status:'UNKNOWN',reason:'task_output_error'};
    const lateLedger=async (_owner,op)=>op.action==='status'?{ok:true,items:[late]}:(writes++,{ok:true});
    await recoverOutput(event,lateLedger,async()=>[{...run,...patch}]);
    assert.equal(writes,0,JSON.stringify(patch));
  }
});
