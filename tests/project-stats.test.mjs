import test from 'node:test';
import assert from 'node:assert/strict';
import {makeDesktop} from '../desktop.mjs';

const time=minutes=>new Date(Date.parse('2026-01-01T00:00:00Z')+minutes*60000).toISOString();

test('项目统计按相同任务 ID 隔离，并保留全线程快照和作用域',async t=>{
  const attempt=(id,instance,ready,claimed,start,end)=>({attempt:id,version:'v1',instance,readyAt:time(ready),claimedAt:time(claimed),actualStart:time(start),actualEnd:time(end)});
  const items=[
    {project:'alpha',goal:'g',id:'same',status:'RUNNING',version:'v1',instance:'agent-a',attempt:'a',observed:{attempt:'a'},updatedAt:time(20),attempts:[attempt('a','agent-a',0,5,6,12)]},
    {project:'beta',goal:'g',id:'same',status:'WAITING',version:'v1',instance:'agent-b',attempt:'b',observed:{attempt:'b'},updatedAt:time(20),attempts:[attempt('old','old-agent',0,20,6,12),attempt('b','agent-b',0,30,7,11)]}
  ];
  const next=[{project:'alpha',goal:'g',id:'same',kind:'inflight'},{project:'beta',goal:'g',id:'same',kind:'waiting'}];
  const ledger=async(owner,scope)=>({ok:true,items:items.filter(i=>(!scope.project||i.project===scope.project)&&(!scope.goal||i.goal===scope.goal)),next:next.filter(i=>(!scope.project||i.project===scope.project)&&(!scope.goal||i.goal===scope.goal))});
  const store={get:(k,d)=>d,set(){},exclusive:f=>f()};
  const d=makeDesktop({context:{events:{on(){return {dispose(){}}}}},store,ledger,subscriptions:[],count:{}});t.after(()=>d.dispose());
  await d.onReply({threadId:'owner123',taskId:'agent-a',response:{usage:{totalTokens:10,cost:2,currency:'USD'}}});
  const {snapshot}=await d.action('owner123',{action:'overview'});
  assert.equal(snapshot.rows.length,2);
  assert.equal(snapshot.stats.total,2);
  assert.equal(snapshot.stats.retries,1);
  const alpha=snapshot.projects.find(p=>p.project==='alpha').stats;
  const beta=snapshot.projects.find(p=>p.project==='beta').stats;
  assert.deepEqual([alpha.total,alpha.check,alpha.retries,alpha.peak,alpha.medianWaitMs,alpha.tokens,alpha.cost,alpha.currency],[1,1,0,1,300000,10,2,'USD']);
  assert.deepEqual([beta.total,beta.check,beta.retries,beta.peak,beta.medianWaitMs,beta.tokens,beta.cost,beta.currency],[1,1,1,2,1500000,null,null,null]);
  const scoped=(await d.action('owner123',{action:'overview',project:'alpha'})).snapshot;
  assert.deepEqual(scoped.projects.map(p=>p.project),['alpha']);
  assert.equal(scoped.rows.length,1);
  assert.deepEqual(scoped.projects[0].stats,scoped.stats);
});

test('不同项目复用 attempt 标识时用量仍按记录归属',async t=>{
  const items=['alpha','beta'].map((project,i)=>({project,goal:'g',id:'same',status:'RUNNING',version:'v1',instance:`agent-${i}`,attempt:'shared',observed:{attempt:'shared'},attempts:[{attempt:'shared',instance:`agent-${i}`,version:'v1'}]}));
  const ledger=async()=>({ok:true,items,next:[]});
  const d=makeDesktop({context:{events:{on(){return {dispose(){}}}}},store:{get:(k,v)=>v,set(){},exclusive:f=>f()},ledger,subscriptions:[],count:{}});t.after(()=>d.dispose());
  for(const [i,cost] of [2,7].entries())await d.onReply({threadId:'owner123',taskId:`agent-${i}`,response:{usage:{totalTokens:cost*10,cost,currency:'USD'}}});
  const {snapshot}=await d.action('owner123',{action:'overview'});
  assert.deepEqual(snapshot.projects.map(({project,stats})=>[project,stats.tokens,stats.cost]),[['alpha',20,2],['beta',70,7]]);
  assert.equal(snapshot.stats.cost,9);
});
