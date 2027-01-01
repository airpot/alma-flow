import test from 'node:test';
import assert from 'node:assert/strict';
import {createReview} from '../review.mjs';

function fixture(inspect){
  let data={},writes=0;
  const store={get:async(k,f)=>data[k]??f,set:async(k,v)=>{data[k]=structuredClone(v);writes++},exclusive:async f=>f()};
  const review=createReview({store,ledger:async()=>({ok:true}),control:{inspect},stopped:()=>false});
  return {review,get writes(){return writes},get data(){return structuredClone(data)}};
}
const state=()=>({ok:true,items:[{project:'p',goal:'g',id:'a',status:'READY'}],next:[{project:'p',goal:'g',id:'a',kind:'ready'}],jobs:[],plans:[{project:'p',goal:'g',closed:false}],requirements:[]});
const promised=async(content)=>{const f=fixture(async()=>state());await f.review.record('owner',content);return Object.values(f.data['review:owner'])[0].promised};

test('尾部通知不改变业务正文的承诺判断',async()=>{
  assert.equal(await promised('已经完成。\n\n<acp_notification>我稍后继续跟进</acp_notification>'),false);
  assert.equal(await promised('我稍后继续跟进。\n\n<acp_notification>已经完成</acp_notification>'),true);
  assert.equal(await promised('我稍后继续跟进。\n\n<acp_notification>'+ '摘要'.repeat(700) +'</acp_notification>'),true);
});

test('代码围栏中的协议示例不是尾部通知',async()=>{
  assert.equal(await promised('```text\n<acp_notification>示例</acp_notification>\n我稍后继续跟进\n```'),true);
  assert.equal(await promised('~~~text\n<acp_notification>示例</acp_notification>\n我稍后继续跟进\n~~~'),true);
});

test('缩进和引用中的示例不当作通知',async()=>{
  assert.equal(await promised('示例：\n\n    <acp_notification>我稍后继续跟进</acp_notification>'),true);
  assert.equal(await promised('示例：\n\n> <acp_notification>我稍后继续跟进</acp_notification>'),true);
});

test('相同正文及进度的重复记录不复写，也不凭重复通知产生未履行承诺',async()=>{
  const f=fixture(async()=>state());
  await f.review.record('owner','我稍后继续跟进。\n\n<acp_notification>一</acp_notification>');
  const before=f.writes;
  await f.review.record('owner','我稍后继续跟进。\n\n<acp_notification>二</acp_notification>');
  assert.equal(f.writes,before);
  assert.equal(Object.values(f.data['review:owner'])[0].repeat,false);
});

test('并发读取倒序完成时不允许旧快照覆盖新快照',async()=>{
  let release,entered;const started=new Promise(r=>entered=r);let calls=0;
  const f=fixture(async()=>{if(++calls===1){entered();await new Promise(r=>release=r);const s=state();s.next[0].kind='check';return s}return state()});
  const older=f.review.record('owner','旧内容');await started;
  await f.review.record('owner','我稍后继续跟进');release();await older;
  const saved=Object.values(f.data['review:owner'])[0];
  assert.equal(saved.promised,true);
});

test('倒序完成的同进度承诺仍被记录',async()=>{
  let release,entered;const started=new Promise(r=>entered=r);let calls=0;
  const f=fixture(async()=>{if(++calls===1){entered();await new Promise(r=>release=r)}return state()});
  const older=f.review.record('owner','我稍后继续跟进');await started;
  await f.review.record('owner','当前状态已检查');release();await older;
  assert.equal(Object.values(f.data['review:owner'])[0].promised,true);
});
