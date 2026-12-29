import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createBridge} from '../bridge.mjs';
import {makeDesktop} from '../desktop.mjs';
const peer=code=>({type:'join',code,key:randomBytes(32).toString('base64'),proof:randomBytes(32).toString('base64')});
const click=(p,seq=1)=>({type:'pair',proof:p.proof,code:p.code,visible:true,focused:true,seq});
function fixture(){
  let active='local123',time=1000;
  const reads=[],frames=[];
  const b=createBridge({now:()=>time,activeThread:async()=>active,post:f=>frames.push(f),read:async owner=>{reads.push(owner);return {rows:[{id:'private-data'}]}}});
  return {b,reads,frames,activate:id=>active=id,tick:ms=>time+=ms};
}
test('点击入口不会自动开通，只有本视图可信确认后才下发，重放无效',async()=>{
  const {b,reads,frames}=fixture(),p=peer('12341234');
  b.beginClick('local123');await b.receive(p);assert.deepEqual(reads,[]);
  await b.receive(click(p));await b.receive(click(p));assert.deepEqual(reads,['local123']);
  assert(!JSON.stringify(frames).includes('private-data'));b.dispose();
});
test('多视图、超时、失焦、伪造证明、会话变化都不得读台账',async()=>{
  for(const reason of ['multiple','expired','hidden','blur','proof','switched','different','no-click','cli','disconnect']){
    const {b,reads,activate,tick}=fixture();const p=peer('23456789');await b.receive(p);
    if(reason!=='no-click')b.beginClick(reason==='cli'?'cli':'local123');
    const event=click(p);
    if(reason==='multiple')await b.receive(peer('87654321'));
    if(reason==='expired')tick(61000);
    if(reason==='hidden')event.visible=false;
    if(reason==='blur')event.focused=false;
    if(reason==='proof')event.proof=peer('45674567').proof;
    if(reason==='switched')b.switchThread('another');
    if(reason==='different')activate('another');
    if(reason==='disconnect'){await b.receive({...event,seq:1,type:'disconnect'});event.seq=2;}
    await b.receive(event);assert.equal(reads.length,0,reason);b.dispose();
  }
});
test('读取途中切换线程，旧窗口无法显示快照',async()=>{
  let finish,started;const waiting=new Promise(r=>started=r);const frames=[];
  const b=createBridge({activeThread:async()=>'local123',post:m=>frames.push(m),read:async()=>{started();return new Promise(r=>finish=r)}});
  const p=peer('12345678');await b.receive(p);b.beginClick('local123');
  const pending=b.receive(click(p));await waiting;b.switchThread('different');finish({rows:[{id:'old'}]});await pending;
  assert.equal(frames.length,1);b.dispose();
});
test('真实工具栏回调与当前线程配合，普通面板命令不签发免码授权',async()=>{
  const hooks={},commands={},reads=[],subscriptions=[];let bar,toolbar,recv;
  const ctx={id:'alma-flow-v2',events:{on(k,f){hooks[k]=f}},commands:{register(k,f){commands[k]=f}},chat:{getActiveThread:async()=>({id:'local123'})},ui:{createPanel(){return {show(){},onMessage(f){recv=f},postMessage(){}}},createToolbarButton(x){toolbar=x;return {hide(){}}},createStatusBarItem(){return bar={show(){}}}}};
  const d=makeDesktop({context:ctx,store:{get(){},set(){}},ledger:async owner=>{reads.push(owner);return {ok:true,items:[],next:[]}},subscriptions,count:{errors:0}});
  d.mount();const p=peer('12345678');await recv(p);commands.panel();await recv(click(p));assert.equal(reads.length,0);
  assert.equal(bar.command,'alma-flow-v2:button:open-flow#click');await toolbar.onClick({threadId:'local123'});await recv(click(p,2));assert.deepEqual(reads,['local123']);d.dispose();
});


test('完整页面与原生桥联动：点击免码、显示所选项目、切换即清空',async t=>{
  const vm=await import('node:vm');
  class Node {
    constructor(tag){this.tag=tag;this.children=[];this.handlers={};this.text='';this.style={}}
    set textContent(str){this.text=String(str);this.children=[]}
    get textContent(){return this.text+this.children.map(c=>c.textContent).join('')}
    append(...nodes){this.children.push(...nodes)}
    replaceChildren(...nodes){this.text='';this.children=nodes}
    addEventListener(k,h){this.handlers[k]=h}
    setAttribute(){}
    all(){return [this,...this.children.flatMap(c=>c.all())]}
  }
  const root=new Node('main'),hooks={},queue=[],events=[],reads=[];
  let html,open,receive,fromHost,thread='owner123';
  const ctx={id:'alma-flow-v2',events:{on(k,fn){hooks[k]=fn}},commands:{register(){}},chat:{getActiveThread:async()=>({id:thread})},ui:{
    createPanel(opts){html=opts.html;return {show(){},onMessage(f){receive=f},postMessage(frame){queue.push(fromHost(frame))}}},
    createToolbarButton(opts){open=opts.onClick;return {hide(){}}},createStatusBarItem(){return {show(){}}}
  }};
  const ledger=async owner=>{reads.push(owner);return {ok:true,items:[{project:'demo',goal:'demo-goal',id:'QA1',role:'developer',stage:'实施',status:'DONE',updatedAt:new Date().toISOString(),attempts:[]}],next:[]}};
  const d=makeDesktop({context:ctx,store:{get(){},set(){}},ledger,subscriptions:[],count:{errors:0}});t.after(()=>d.dispose());d.mount();
  const web={crypto:{getRandomValues:v=>crypto.getRandomValues(v)},TextDecoder,btoa,atob,Uint8Array,Uint32Array,
    document:{getElementById:()=>root,createElement:tag=>new Node(tag),visibilityState:'visible',hidden:false,hasFocus:()=>true,addEventListener(){}},
    alma:{postMessage:m=>{events.push(m.type);queue.push(receive(m))},onMessage:f=>fromHost=f},
    setTimeout:()=>1,clearTimeout(){},setInterval:()=>2,clearInterval(){},addEventListener(){}};
  web.self=web.window=web;const view=vm.createContext(web);
  const settle=async()=>{while(queue.length)await Promise.all(queue.splice(0))};
  const press=()=>root.all().find(n=>n.tag==='button'&&n.textContent==='连接当前对话').handlers.click({isTrusted:true});
  for(const [,source] of html.matchAll(/<script>([\s\S]*?)<\/script>/g))vm.runInContext(source,view);
  await settle();press();await settle();assert.deepEqual(reads,[]);assert.match(root.textContent,/请先点击/);
  open({threadId:thread});press();await settle();assert.deepEqual(reads,['owner123']);assert.match(root.textContent,/已完成 1\/1/);assert.match(root.textContent,/QA1/);
  assert.deepEqual(events,['capability','join','pair','pair']);
  thread='another123';hooks['thread.activated']({threadId:thread});await settle();assert.doesNotMatch(root.textContent,/QA1|demo-goal/);assert.match(root.textContent,/连接当前对话/);
});