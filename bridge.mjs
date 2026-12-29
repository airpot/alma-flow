// Only the native upstream carries ephemeral session material. All return frames are sealed.
import {createCipheriv,randomBytes,timingSafeEqual} from 'node:crypto';
import nacl from './tweetnacl.cjs';
const ttl=900000;
const bytes=x=>typeof x==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(x)?Buffer.from(x,'base64'):null;
const validView=x=>typeof x==='string'&&/^\d{8}$/.test(x);
const validOwner=x=>typeof x==='string'&&x.trim()&&x!=='cli'&&!x.startsWith('subagent:');
export function createBridge({read,post,activeThread=async()=>null,now=Date.now,telemetry={}}){
  let disposed=false, intent=null, epoch=0;
  async function matches(owner){
    try{return validOwner(owner)&&await activeThread()===owner;}catch{return false;}
  }
  const peers=new Map();
  function remove(p){if(peers.get(p.code)!==p)return;p.key.fill(0);p.proof.fill(0);p.pending.clear();peers.delete(p.code);}
  function prune(){for(const p of peers.values())if(now()>=p.expires)remove(p)}
  const current=p=>!disposed&&peers.get(p.code)===p&&now()<p.expires;
  function reply(p,payload){
    if(!current(p))return;
    const iv=randomBytes(p.portable?nacl.secretbox.nonceLength:12);
    const msg=Buffer.from(JSON.stringify({code:p.code,seq:++p.sent,expires:p.expires,...payload}));
    let body;
    if(p.portable)body=Buffer.from(nacl.secretbox(msg,iv,p.key));
    else {const box=createCipheriv('aes-256-gcm',p.key,iv);body=Buffer.concat([box.update(msg),box.final(),box.getAuthTag()]);}
    post({channel:'flow24',code:p.code,iv:iv.toString('base64'),body:body.toString('base64')});
  }
  const reset=p=>{if(current(p)){try{reply(p,{clear:true})}finally{remove(p)}}};
  async function validPair(p,generation){
    if(peers.size!==1||!(await matches(p.owner))||peers.size!==1){reset(p);return false}
    return current(p)&&generation===p.epoch;
  }
  async function render(p){
    const generation=++p.epoch;
    try{
      if(p.clicked?!await validPair(p,generation):!current(p)||generation!==p.epoch)return;
      const data=await read(p.owner);
      if(p.clicked?!await validPair(p,generation):!current(p)||generation!==p.epoch)return;
      if(!data||!Array.isArray(data.rows))throw Error('invalid');
      reply(p,{data});p.delivered=true;telemetry.frames++;
    }catch{if(current(p)&&generation===p.epoch)reply(p,{error:'台账读取失败，请刷新或回到主对话核查。'})}
  }
  async function receive(m){
    if(disposed||!m)return;
    if(m.type==='capability'){telemetry.webview=m.subtle===true?'webcrypto':m.portable===true?'secretbox':'unavailable';return;}
    if(!validView(m.code))return;
    prune();const p=peers.get(m.code);
    if(m.type==='join'){
      const key=bytes(m.key),proof=bytes(m.proof);
      if(!key||!proof||p||peers.size>=24)return;
      peers.set(m.code,{code:m.code,key,proof,portable:m.portable===true,expires:now()+ttl,owner:null,epoch:0,sent:0,received:0,pending:new Map()});
      telemetry.views++;return;
    }
    const proof=bytes(m.proof);
    if(!p||!proof||!timingSafeEqual(p.proof,proof)||!Number.isSafeInteger(m.seq)||m.seq<=p.received)return;
    p.received=m.seq;
    if(m.type==='disconnect'){remove(p);intent=null;epoch++;return;}
    if(m.type==='pair'&&!p.owner){
      const token=intent;const seq=m.seq;
      const deny=message=>{if(current(p)&&!p.owner&&p.received===seq)reply(p,{unpaired:true,notice:message})};
      if(!token||token.expires<=now())return deny('请先点击目标对话下方的「开发进度」，再点连接。');
      if(peers.size!==1)return deny('检测到多个视图，请关闭其他进度面板或使用手动连接。');
      if(m.visible!==true||m.focused!==true)return deny('请在当前窗口点击连接。');
      if(!await matches(token.owner)||disposed||intent!==token||epoch!==token.epoch||now()>=token.expires||!current(p)||p.received!==seq||peers.size!==1||p.owner)return deny('对话已变化，请重新点击「开发进度」。');
      intent=null;p.owner=token.owner;p.clicked=true;p.expires=now()+ttl;
      await render(p);
      if(current(p)&&p.delivered)telemetry.clickConnections++;
      return;
    }
    if(!p.owner)return;
    if(m.type==='refresh')return render(p);
    if(m.type==='request'&&['pause','resume','cancel'].includes(m.op)&&[m.id,m.project,m.goal,m.version].every(v=>typeof v==='string'&&v.trim()&&v.length<=256)){
      const {op,id,project,goal,version}=m;
      if(p.clicked&&!await validPair(p,p.epoch))return;
      const snapshot=await read(p.owner);
      if(p.clicked&&!await validPair(p,p.epoch))return;
      if(!current(p)||p.received!==m.seq)return;
      const row=snapshot.rows.find(x=>x.id===id&&x.project===project&&x.goal===goal&&x.version===version);
      if(!row||['DONE','CANCELLED'].includes(row.status)||(op==='resume'&&!['PAUSED','BLOCKED'].includes(row.status)))return;
      p.pending.set(JSON.stringify([project,goal,id]),{op,id,project,goal,version,at:now()});
      reply(p,{notice:'申请已登记，请在原主对话确认。尚未执行。'});
    }
  }
  Object.assign(telemetry,{views:0,frames:0,webview:'unknown',clickIntents:0,clickConnections:0});
  return {receive,
    beginClick(owner){
      epoch++;intent=null;prune();
      if(disposed||!validOwner(owner))return false;
      intent={owner,epoch,expires:now()+60000};telemetry.clickIntents++;return true;
    },
    async connect(owner,code){
      prune();const p=peers.get(code);
      if(disposed||!validOwner(owner)||!p||p.owner)return {ok:false,error:'需要当前面板显示的有效编号，请重新连接。'};
      intent=null;epoch++;p.owner=owner;p.expires=now()+ttl;await render(p);
      return current(p)?{ok:true,expiresAt:new Date(p.expires).toISOString()}:{ok:false,error:'视图已关闭'};
    },
    pending(owner){prune();return [...peers.values()].filter(p=>p.owner===owner).flatMap(p=>[...p.pending.values()]);},
    acknowledge(owner,input){for(const p of peers.values())if(p.owner===owner){const k=JSON.stringify([input.project,input.goal,input.id]);const a=p.pending.get(k);if(a?.op===input.action&&a.version===input.version)p.pending.delete(k)}},
    switchThread(id){if(intent?.owner!==id){intent=null;epoch++}for(const p of peers.values())if(p.owner&&p.owner!==id)reset(p)},
    dispose(){intent=null;epoch++;for(const p of peers.values()){try{if(p.owner)reply(p,{clear:true})}catch{}remove(p)}disposed=true;}
  };
}

export function browserBridge(){
  const ui=window.flowUI,bridge=window.alma;
  let peer=null;
  const b64=b=>btoa(String.fromCharCode(...b));
  const buf=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  const random=()=>crypto.getRandomValues(new Uint8Array(32));
  function close(){
    const p=peer;peer=null;ui.clear();
    if(!p)return;
    if(p.portable)p.key?.fill(0);
    clearInterval(p.interval);clearTimeout(p.expiry);
    clearTimeout(p.pending);
    try{bridge.postMessage({code:p.code,proof:p.proof,seq:++p.up,type:'disconnect'})}catch{}
  }
  async function join(){
    close();if(document.hidden)return;
    if(!bridge?.postMessage||!bridge?.onMessage){ui.error('原生消息桥未就绪，请重新打开。');return;}
    const portable=!window.crypto?.subtle&&!!window.nacl?.secretbox&&!!window.crypto?.getRandomValues;
    bridge.postMessage({type:'capability',subtle:!!window.crypto?.subtle,portable});
    if(!window.crypto?.subtle&&!portable){ui.error('当前视图不支持安全连接，已隐藏任务。请在原对话查询开发看板。');return;}
    const code=String(10000000+crypto.getRandomValues(new Uint32Array(1))[0]%90000000);
    const p=peer={code,proof:b64(random()),up:0,down:0,until:Date.now()+900000,connected:false};
    const k=random();p.portable=portable;p.key=portable?k.slice():await crypto.subtle.importKey('raw',k,'AES-GCM',false,['decrypt']);
    if(p!==peer)return;
    bridge.postMessage({type:'join',code,portable,key:b64(k),proof:p.proof});k.fill(0);
    ui.locked(code,'只读查看本对话的进度与历史，有效期 15 分钟。');
    p.expiry=setTimeout(()=>{if(peer===p)join()},900000);
  }
  window.flowSend=(type,payload={})=>{
    const p=peer;
    if(type==='pair'){
      if(!p||p.connected||document.visibilityState!=='visible'||!document.hasFocus()||p.pending)return;
      ui.notice?.('正在连接…');
      p.pending=setTimeout(()=>{if(p===peer&&!p.connected){p.pending=null;ui.notice?.('连接超时，请点刷新后重试。')}},6000);
      bridge.postMessage({type,visible:true,focused:true,code:p.code,proof:p.proof,seq:++p.up});return;
    }
    if(!p||type==='disconnect'||!p.connected||Date.now()>=p.until){void join();return;}
    bridge.postMessage({...payload,type,code:p.code,proof:p.proof,seq:++p.up});
  };
  bridge?.onMessage?.(async frame=>{
    const p=peer;if(!p||frame?.channel!=='flow24'||frame.code!==p.code||!p.key)return;
    let msg;
    try{
      const data=p.portable?window.nacl.secretbox.open(buf(frame.body),buf(frame.iv),p.key):await crypto.subtle.decrypt({name:'AES-GCM',iv:buf(frame.iv)},p.key,buf(frame.body));
      if(!data)return;msg=JSON.parse(new TextDecoder().decode(data));
    }catch{return;}
    if(peer!==p||document.hidden||msg.code!==p.code||!Number.isSafeInteger(msg.seq)||msg.seq<=p.down)return;
    if(msg.clear||Date.now()>=msg.expires){void join();return;}
    p.down=msg.seq;p.last=Date.now();p.until=msg.expires;
    clearTimeout(p.pending);p.pending=null;
    if(msg.unpaired){ui.notice?.(msg.notice);return;}
    if(!p.connected){p.connected=true;clearTimeout(p.expiry);p.expiry=setTimeout(()=>{if(peer===p)join()},Math.max(0,p.until-Date.now()));
      p.interval=setInterval(()=>{if(p!==peer)return;if(Date.now()-p.last>18000){close();ui.error('连接已中断，请刷新并重新配对。');return;}window.flowSend('refresh')},5000);
    }
    if(msg.data)ui.render(msg.data);else if(msg.error){ui.clear();ui.error(msg.error)}else if(msg.notice)ui.notice?.(msg.notice);
  });
  addEventListener('blur',()=>{if(peer?.pending&&!peer.connected)void join()});
  addEventListener('pagehide',close);
  addEventListener('pageshow',()=>{if(!peer)void join()});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)close();else void join()});
  void join().catch(()=>{close();ui.error('安全连接初始化失败。')});
}
