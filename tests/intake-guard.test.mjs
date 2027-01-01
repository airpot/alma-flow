import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {activate} from '../main.mjs';

async function boot(t){
 const dir=mkdtempSync(join(tmpdir(),'intake-guard-')),hooks={},tools={};let instance;
 const run=async()=>{for(const k of Object.keys(hooks))delete hooks[k];instance=await activate({id:'alma-flow',storagePath:dir,events:{on(k,fn){(hooks[k]??=[]).push(fn);return {dispose(){}}}},commands:{register(){}},tools:{register(k,v){tools[k]=v}},ui:{showNotification(){}},flowProfiles:async()=>['project-manager','developer','qa-delivery'].map(id=>({id,enabled:true}))})};
 await run();t.after(()=>{instance.dispose();rmSync(dir,{recursive:true,force:true})});
 const context={threadId:'guard-thread'};
 const emit=async(k,e,out={})=>{for(const fn of hooks[k]??[])await fn(e,out);return out};
 return {begin:content=>emit('chat.message.willSend',{...context,content}),before:(tool,args={},ctx=context)=>emit('tool.willExecute',{tool,args,context:ctx}),after:(tool,args,result)=>emit('tool.didExecute',{tool,args,result,context},{result}),work:async(action,extra={})=>tools.work.execute((await emit('tool.willExecute',{tool:'plugin--alma-flow--work',args:{action,...extra},context})).args),reload:async()=>{instance.dispose();await run()}};
}

test('多项接手须真实派发并成功返回统筹，首次反馈明确指引',async t=>{
 const f=await boot(t);await f.begin('接手当前空白项目，完成三个小型开发任务并逐项测试交付。');
 const info=await f.after('Bash',{command:'pwd'},{exitCode:0});
 assert.match(info.result.flow.next,/查 board.*按.*处理.*无未完成.*收尾/);assert.equal(info.result.flow.next.split('\n').length,1);
 assert((await f.before('Write')).cancel);assert((await f.before('Edit')).cancel);
 const b=await f.work('board');assert.equal(b.dispatchIssue.code,'intake_required');
 await f.reload();assert((await f.before('Write')).cancel);
 const pm=await f.before('Task',{agent_id:'project-manager',prompt:'盘点'});assert(pm.args);
 assert((await f.before('Write')).cancel);
 await f.after('Task',pm.args,{taskId:'pm',status:'completed',result:'完成'});
 assert(!((await f.before('Write')).cancel));
});

test('单项修复、咨询、子会话和读取不受门禁影响',async t=>{
 const f=await boot(t);await f.begin('修复这个文件里的一个错误');assert(!(await f.before('Write')).cancel);
 await f.begin('请解释如何并行开发多个任务？');assert(!(await f.before('Edit')).cancel);
 await f.begin('并行开发三个功能');assert(!(await f.before('Read')).cancel);
 assert(!(await f.before('Write',{}, {threadId:'guard-thread',sessionId:'subagent:1'})).cancel);
});

test('失败回执和暂停不能放行，注册后台操作后仍保留门禁',async t=>{
 const f=await boot(t);await f.begin('并行开发三个功能');
 await f.before('Bash',{command:'noop',description:'检查',run_in_background:true});
 assert((await f.before('Write')).cancel);
 const pm=await f.before('Task',{agent_id:'project-manager',prompt:'盘点'});assert(pm.args);
 await f.after('Task',pm.args,{taskId:'pm-fail',status:'failed'});assert((await f.before('Write')).cancel);
 await f.begin('暂停开发');assert((await f.before('Write')).cancel);
});
