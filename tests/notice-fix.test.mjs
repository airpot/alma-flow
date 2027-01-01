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

test('单换行和 CRLF 后的尾部通知不参与诊断',async()=>{
  for(const newline of ['\n','\r\n']){
    assert.equal(await promised('已经完成。'+newline+'<alma_notification>我稍后继续跟进</alma_notification>'),false);
    assert.equal(await promised('我稍后继续跟进。'+newline+'<alma_notification>已完成</alma_notification>'),true);
  }
});

test('同名示例之间的业务承诺不被尾部通知吞掉',async()=>{
  assert.equal(await promised('示例：\n\n<acp_notification>示例</acp_notification>\n\n我稍后继续跟进\n\n<acp_notification>通知</acp_notification>'),true);
});

test('通知仅影响诊断的尾部，保护围栏和缩进引用',async()=>{
  for(const prefix of ['    ','\t','> '])
    assert.equal(await promised('正文\n'+prefix+'<alma_notification>我稍后继续跟进</alma_notification>'),true);
  for(const fence of ['```','~~~'])
    assert.equal(await promised(fence+'text\n<alma_notification>我稍后继续跟进</alma_notification>'),true);
  assert.equal(await promised('正文\n<acp_notification>无承诺</acp_notification>\n<alma_notification>我稍后继续跟进</alma_notification>'),false);
});

test('多行通知与长文本连续通知保持业务指纹',async()=>{
  const f=fixture(async()=>state()),body='已检查。\n'+('业务内容\n'.repeat(10000))+'我稍后继续跟进。';
  await f.review.record('owner',body+'\r\n<alma_notification>\r\n摘要一\r\n</alma_notification>');
  const before=f.writes;
  await f.review.record('owner',body+'\r\n'+('<acp_notification>摘要二</acp_notification>\r\n'.repeat(2000)));
  assert.equal(f.writes,before);
  assert.equal(Object.values(f.data['review:owner'])[0].repeat,false);
});

test('残缺通知及尾部引用保留原文参与诊断',async()=>{
  assert.equal(await promised('正文\n<acp_notification>我稍后继续跟进'),true);
  assert.equal(await promised('正文\n<acp_notification>已完成</acp_notification>\n> 我稍后继续跟进'),true);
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


test('a fence marker with trailing text is not a closing fence',async()=>{
 for(const marker of ['```','~~~']){
  const tag='<alma_notification>我会继续推进</alma_notification>';
  assert.equal(await promised(`${marker}text\n${marker}not-a-close\n${tag}`),true);
  assert.equal(await promised(`${marker}text\n${marker}not-a-close\n${marker}  \n${tag}`),false);
 }
});
