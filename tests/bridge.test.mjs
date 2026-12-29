import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createDecipheriv} from 'node:crypto';
import {createBridge} from '../bridge.mjs';
const mk=code=>({code,type:'join',key:randomBytes(32).toString('base64'),proof:randomBytes(32).toString('base64')});
function fixture(read){
  const frames=[];let time=Date.now();
  const bridge=createBridge({read:read??(async thread=>({rows:[{id:thread}]})),post:m=>frames.push(m),now:()=>time});
  return {bridge,frames,advance:t=>time+=t};
}
function open(frame,peer){
  const d=createDecipheriv('aes-256-gcm',Buffer.from(peer.key,'base64'),Buffer.from(frame.iv,'base64'));
  const b=Buffer.from(frame.body,'base64');d.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(b.subarray(0,-16)),d.final()]).toString());
}
test('F06 仅绑定端能读、拒绝串窗、未绑定、重复绑定和重放',async()=>{
  const {bridge:b,frames}=fixture();const a=mk('76543210'),z=mk('12345678');
  await b.receive(a);await b.receive(z);assert.equal(frames.length,0);
  assert.equal((await b.connect('cli',a.code)).ok,false);
  assert((await b.connect('private-thread',a.code)).ok);assert.equal((await b.connect('other',a.code)).ok,false);
  const m=frames.at(-1);assert.doesNotMatch(JSON.stringify(m),/private-thread/);assert.ok(!JSON.stringify(m).includes(a.key));
  assert.throws(()=>open(m,z));assert.equal(open(m,a).data.rows[0].id,'private-thread');
  const event={type:'refresh',code:a.code,seq:1,proof:z.proof};await b.receive(event);assert.equal(frames.length,1);
  event.proof=a.proof;await b.receive(event);await b.receive(event);assert.equal(frames.length,2);
  b.switchThread('other');assert.equal(open(frames.at(-1),a).clear,true);
  await b.receive({...event,seq:2});assert.equal(frames.length,3);b.dispose();
});
test('F05/F06 错误脱敏，换线程或停用后丢弃迟到的读数',async()=>{
  let resolve;const {bridge:b,frames}=fixture(()=>new Promise(r=>{resolve=r}));const a=mk('12341234');await b.receive(a);
  const wait=b.connect('old',a.code);b.switchThread('new');resolve({rows:[{id:'old'}]});await wait;
  assert.equal(frames.length,1);assert.equal(open(frames[0],a).clear,true);assert.equal(open(frames[0],a).data,undefined);
  b.dispose();assert(!(await b.connect('new',a.code)).ok);
  const f=fixture(async()=>{throw Error('private')});await f.bridge.receive(a);await f.bridge.connect('t',a.code);
  assert(!JSON.stringify(open(f.frames.at(-1),a)).includes('private'));f.bridge.dispose();
});
test('F10 操作待主对话确认，过期和不同线程不可取，断开后不可恢复',async()=>{
  const {bridge:b,advance}=fixture(async()=>({rows:[{id:'one',project:'proj',goal:'goal',version:'v1',status:'READY'}]}));const a=mk('13579024');await b.receive(a);await b.connect('thread',a.code);
  const e={type:'request',code:a.code,proof:a.proof,seq:1,op:'pause',id:'one',project:'proj',goal:'goal',version:'v1'};
  await b.receive(e);assert.equal(b.pending('other').length,0);assert.equal(b.pending('thread')[0].op,'pause');
  advance(901000);assert.equal(b.pending('thread').length,0);assert(!(await b.connect('thread',a.code)).ok);b.dispose();
});


test('Windows 无 subtle 的视图也能解密本视图；第二窗口及重放无数据',async()=>{
  const {browserBridge}=await import('../bridge.mjs');
  const vm=await import('node:vm');const {readFileSync}=await import('node:fs');
  const {bridge:b,frames}=fixture();
  async function spawn(){
    const messages=[],draws=[];let code,handler;const callbacks={};
    const ctx={crypto:{getRandomValues:v=>crypto.getRandomValues(v)},TextDecoder,btoa,atob,Uint8Array,Uint32Array,
      setTimeout:()=>1,setInterval:()=>2,clearInterval(){},clearTimeout(){},addEventListener(){},document:{hidden:false,addEventListener:(k,h)=>callbacks[k]=h},
      flowUI:{clear:()=>draws.length=0,locked:s=>code=s,error(){},render:s=>draws.push(s)},alma:{postMessage:m=>messages.push(m),onMessage:f=>handler=f}};
    ctx.self=ctx.window=ctx;vm.runInNewContext(readFileSync(new URL('../tweetnacl.cjs',import.meta.url),'utf8')+';('+browserBridge.toString()+')();',ctx);
    for(const msg of messages)await b.receive(msg);
    return {draws,code,handler,ctx,callbacks};
  }
  const a=await spawn(),z=await spawn();assert(a.code);assert((await b.connect('owner1',a.code)).ok);
  const frame=frames.at(-1);await a.handler(frame);await z.handler(frame);await a.handler(frame);
  assert.equal(a.draws.length,1);assert.equal(z.draws.length,0);
  a.ctx.document.hidden=true;a.callbacks.visibilitychange();await a.handler(frame);assert.equal(a.draws.length,0);b.dispose();
});