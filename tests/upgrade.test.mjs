import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {activate} from '../main.mjs';
const base={project:'project',goal:'release',version:'v1'},owner='demo-owner';
async function setup(t){
 const storagePath=mkdtempSync(join(import.meta.dirname,'.upgrade-'));let plugin,hooks,tools;
 const boot=async()=>{
  hooks={};tools={};const register=o=>(k,f)=>{o[k]=f;return {dispose(){}}};
  plugin=await activate({id:'alma-flow',storagePath,flowProfiles:async()=>['qa-delivery','developer'].map(id=>({id,enabled:true})),events:{on:register(hooks)},commands:{register(){}},tools:{register:register(tools)}});
 };
 await boot();t.after(()=>{plugin.dispose();rmSync(storagePath,{recursive:true,force:true})});
 const before=async(tool,args,threadId=owner)=>{const out={};await hooks['tool.willExecute']({tool,args,context:{threadId}},out);return out};
 const after=(tool,args,result)=>hooks['tool.didExecute']({tool,args,result,context:{threadId:owner}},{result});
 const call=async(action,extra={},threadId=owner)=>tools.work.execute((await before('plugin--alma-flow--work',{...base,action,...extra},threadId)).args);
 const ok=async(...args)=>{const r=await call(...args);assert(r.ok,r.error);return r};
 const add=(id,role,extra={})=>ok('add',{id,role,stage:'implementation',next:'review',authorization:'fixture',...extra});
 const claim=async id=>(await ok('claim',{id})).item.attempt;
 const reload=async()=>{plugin.dispose();await boot()};
 return {before,after,call,ok,add,claim,reload,stop:content=>hooks['chat.message.didReceive']({threadId:owner,response:{finishReason:'stop',content}}),disk:()=>readdirSync(storagePath).filter(f=>f.endsWith('.json')).map(f=>readFileSync(join(storagePath,f),'utf8')).join('')};
}
test('review queue survives restart, does not turn successful runs into accepted work',async t=>{
 const f=await setup(t);await f.add('dev','developer');await f.add('other','developer');const attempt=await f.claim('dev');
 const args={agent_id:'developer',prompt:`flow-attempt=${attempt}\nPRIVATE`};assert(!(await f.before('Task',args)).cancel);
 await f.after('Task',args,{taskId:'real-dev',status:'completed',result:'PRIVATE'});
 await f.stop('等这个通过后我继续推进。PRIVATE');await f.reload();const s=await f.ok('board');
 assert(s.reviewQueue.some(x=>x.id==='dev'));assert.equal(s.rows.find(x=>x.id==='dev').status,'RUNNING');assert.equal(s.relay.waitMs,0);
 assert.equal(s.reviewer,'main');assert(s.followUp?.at);assert.equal(s.followUp.promised,true);assert(!f.disk().includes('PRIVATE'));
 await f.stop('我继续跟进');assert((await f.ok('board')).diagnostics.some(x=>(x.code||x.reason||x)==='promise_without_progress'));
 await f.ok('plan',{ids:['dev','other'],terminalIds:['dev','other'],authorization:'fixture'});const result=await f.ok('done',{id:'dev',attempt,evidence:'reviewed'});assert(!result.reviewQueue.some(i=>i.id==='dev'));assert(result.next.some(i=>i.id==='other'&&i.kind==='ready'));
});
test('multi-stage operations require the matching native receipt and every declared phase',async t=>{
 const f=await setup(t);await f.add('ship','main');const attempt=await f.claim('ship'),k={id:'ship',attempt};await f.ok('start',{...k,instance:owner});
 await f.ok('stages',{...k,ids:['push','pr','merge'],authorization:'test'});
 const args={command:'PRIVATE',description:`flow-attempt=${attempt}\nfixture`,run_in_background:true};assert(!(await f.before('Bash',args)).cancel);
 await f.after('Bash',args,{bash_id:'job',background:true});const ev={...k,bashId:'job',stage:'push',evidence:'branch/123'};
 for(const bad of [{stage:'pr'},{attempt:'old'},{version:'old'},{bashId:'other'},{evidence:'https://invalid/private?access=secret'}])assert(!(await f.call('phase',{...ev,...bad})).ok);
 assert(!(await f.call('phase',ev,'another')).ok);await f.ok('phase',ev);await f.reload();
 assert.equal((await f.ok('board',{detail:'full'})).rows[0].phases[0].state,'verified');
 await f.after('BashOutput',{bash_id:'job'},{bash_id:'job',running:false,exitCode:0});await f.ok('ackJob',{...k,bashId:'job',evidence:'rc0'});
 assert(!(await f.call('done',{...k,evidence:'not yet'})).ok);await f.ok('phase',{...ev,stage:'pr',evidence:'pr/001'});
 assert(!(await f.call('phase',{...ev,stage:'merge',evidence:'pr/001'})).ok);await f.ok('phase',{...ev,stage:'merge',evidence:'head/def'});
 await f.ok('plan',{ids:['ship'],terminalIds:['ship'],authorization:'test'});await f.ok('done',{...k,evidence:'verified'});assert(!f.disk().includes('PRIVATE'));
});
test('phase requirements survive unknown and cannot be skipped by reconciliation',async t=>{
 const f=await setup(t);await f.add('a','main');const attempt=await f.claim('a'),k={id:'a',attempt};await f.ok('start',{...k,instance:owner});
 assert(!(await f.call('stages',{...k,ids:['a','a'],authorization:'local'})).ok);await f.ok('stages',{...k,ids:['build','deploy'],authorization:'test'});
 await f.ok('unknown',{...k,reason:'lost',next:'verify'});assert(!(await f.call('reconcile',{...k,reason:'done',evidence:'skip',next:'finish'})).ok);
});

test('真实工具入口：缺后继禁止完成、明确阻塞进入复查、后继一旦取消必须再次安排',async t=>{
 const f=await setup(t);await f.add('worker','developer');await f.ok('plan',{ids:['worker'],authorization:'local'});
 const attempt=await f.claim('worker'),k={id:'worker',attempt,evidence:'verified'},args={agent_id:'developer',prompt:'flow-attempt='+attempt+'\ntask'};
 await f.before('Task',args);await f.after('Task',args,{taskId:'instance',status:'completed'});
 assert.equal((await f.call('done',k)).code,'route_required');
 const checkAt=new Date(Date.now()+7200000).toISOString();await f.ok('route',{...k,role:'main',decision:'blocked',reason:'approval',next:'check',checkAt,authorization:'local'});
 await f.ok('done',k);const r=await f.ok('board');assert.equal(r.transitions[0].kind,'blocked');assert.equal(r.nextCheckAt,checkAt);
 assert(!(await f.call('close',{evidence:'final'})).ok);
 await f.add('qa','qa-delivery',{depends:['worker']});await f.ok('plan',{ids:['worker','qa'],terminalIds:['qa'],authorization:'local'});
 assert(!(await f.call('claim',{id:'qa'})).ok);const link=await f.ok('route',{...k,decision:'link',sourceId:'qa',authorization:'local'});assert(link.ready.some(x=>x.id==='qa'));
 await f.ok('cancel',{id:'qa',reason:'withdrawn'});assert((await f.ok('board')).reviewQueue.some(x=>x.reason==='route_required'));
});