import assert from 'node:assert/strict';
import {once} from 'node:events';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocketServer} from 'ws';
import {TeamStore} from '../src/service/team-store.js';
import {liveRoute,LiveVoiceSession} from '../src/service/voice-live.js';
import {rememberWindow,recallWindow,voiceAppHint} from '../src/service/voice-preferences.js';
import {privateTempDir} from './helpers/private-temp.js';

const local=(baseUrl:string)=>({
 models:{agent:{model:'vision',provider:'local'},live:{model:'gpt-realtime',provider:'local'}},
 providers:{local:{baseUrl,protocol:'openai_legacy'}}
});

test('实时通道只服从当前成员的同源配置，拒绝明文外网、额外路径及跨提供方借用',()=>{
 const origin='https://example.test';
 for(const base of ['http://example.test','https://name@example.test/v1',origin+'/v1?foo',origin+'/proxy',origin+'#x']){
  const cfg=local(base);
  Object.assign(cfg.providers.local,{apiKey:'test'});
  assert.equal(liveRoute(cfg,'agent',new URL(base).origin),undefined);
 }
 const cfg=local(origin);
 assert.equal(liveRoute(cfg,'agent',origin),undefined);
 Object.assign(cfg.providers.local,{apiKey:'test'});
 assert.equal(liveRoute(cfg,'agent',origin)?.url,'wss://example.test/v1/realtime?model=gpt-realtime');
 assert.equal(liveRoute(cfg,'agent','https://elsewhere.test'),undefined);
 cfg.models.live.provider='different';
 assert.equal(liveRoute(cfg,'agent',origin),undefined);
});

async function until(predicate:()=>boolean){
 for(let i=0;i<300&&!predicate();i++)await delay(10);
 assert.ok(predicate());
}
async function fixture(){
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 await once(server,'listening');
 const address=server.address();
 assert.ok(address&&typeof address==='object');
 const origin='http://127.0.0.1:'+address.port;
 const events:any[]=[];
 let fault='',url='';
 server.on('connection',(s,req)=>{
  url=req.url??'';
  s.on('message',data=>{
   const e=JSON.parse(data.toString());
   events.push(e);
   const send=(type:string,body:object)=>s.send(JSON.stringify({type,...body}));
   if(e.type==='session.update')send('session.updated',{session:e.session});
   if(e.type==='conversation.item.create'&&e.item?.id){
    send('conversation.item.added',{item:{id:fault==='foreign'?'other':e.item.id,role:'user'}});
   }
   if(e.type!=='response.create'||fault==='hang')return;
   const r={id:'reply-'+events.length,metadata:fault==='replay'?{turn:'previous'}:e.response.metadata};
   send('response.created',{response:r});
   send('response.done',{response:{...r,status:'completed',output:[{type:fault==='tool'?'function_call':'message',role:'assistant',
    content:[{type:'output_text',text:'{"action":"answer","text":"ok"}'}]}],usage:{input_tokens:123,output_tokens:7}}});
  });
 });
 const ctrl=new AbortController();
 const client=new LiveVoiceSession(liveRoute(local(origin),'agent',origin)!,ctrl.signal,'observe');
 return {client,events,ctrl,route:()=>url,fault:(v:string)=>{fault=v;},close:()=>{
  ctrl.abort();
  for(const s of server.clients)s.terminate();
  server.close();
 }};
}

test('本地 WebSocket 实际传输重采样音频、画面和带基准的控件变化，取消清空缓存',async t=>{
 const f=await fixture();t.after(f.close);
 const {client,events,ctrl}=f;
 await until(()=>client.ready);
 assert.equal(f.route(),'/v1/realtime?model=gpt-realtime');
 assert.deepEqual(events[0].session.tools,[]);
 assert.equal(events[0].session.audio.input.format.rate,24000);
 client.audio(Buffer.alloc(3200));client.endSpeech(true);
 client.audio(Buffer.alloc(3200));client.endSpeech(false);
 assert.equal(await client.observe({bytes:Buffer.from('ffd8ffd9','hex'),media:'image/jpeg',position:'完整画面'}),true);
 const controls=Array.from({length:20},(_,id)=>({id,label:'按钮'+id}));
 const ask=()=>{
  const pending=client.generate(JSON.stringify({app:'demo',controls}),'eA==',ctrl.signal);
  assert.ok(pending);return pending;
 };
 assert.equal((await ask()).usage?.input_tokens,123);
 controls[2]!.label='下一页';controls.pop();
 assert.equal(JSON.parse((await ask()).text).text,'ok');
 assert.equal(Buffer.from(events[1].audio,'base64').length,4800);
 assert.equal(events[2].type,'input_audio_buffer.commit');
 assert.equal(events[4].type,'input_audio_buffer.clear');
 assert.match(events[5].item.content[0].image_url,/^data:image\/jpeg/);
 const texts=events.filter(e=>!e.item?.id&&e.item?.content?.[1]).map(e=>JSON.parse(e.item.content[1].text));
 assert.equal(texts[0].anchor,texts[1].base);
 assert.deepEqual(texts[1].removed,[19]);
 assert.deepEqual(texts[1].updates,[controls[2]]);
 ctrl.abort();
 assert.equal(client.failed,true);
});

test('实时画面和生成共用容量，第 121 项在计费及派发前退出以便普通视觉接手',async t=>{
 const f=await fixture();t.after(f.close);
 const {client,events,ctrl}=f;
 await until(()=>client.ready);
 const frame={bytes:Buffer.from('image'),media:'image/png' as const,position:'完整画面'};
 for(let i=0;i<119;i++)assert.equal(await client.observe(frame),true);
 let admitted=0;
 const ask=()=>client.generate('{}','eA==',ctrl.signal,undefined,()=>{admitted++;});
 // A denied admission must leave the final slot untouched.
 assert.throws(()=>client.generate('{}','eA==',ctrl.signal,undefined,()=>{throw Error('denied');}),/denied/);
 const last=ask();
 assert.ok(last);
 assert.equal((await last).usage?.input_tokens,123);
 assert.equal(ask(),undefined);
 assert.ok(client.failed);
 assert.equal(admitted,1);
 assert.equal(events.filter(e=>e.type==='conversation.item.create').length,120);
 assert.equal(events.filter(e=>e.type==='response.create').length,1);
 assert.equal(await client.observe(frame),false);
});

test('实时画面仅接受对应服务端回执，拒绝重叠和取消后到达的帧',async t=>{
 const f=await fixture();t.after(f.close);
 await until(()=>f.client.ready);
 const frame={bytes:Buffer.from('local'),media:'image/png' as const,position:'局部画面'};
 f.fault('foreign');
 const first=f.client.observe(frame);
 assert.equal(await f.client.observe(frame),false);
 await until(()=>f.events.some(e=>e.item?.id));
 await delay(30);
 f.ctrl.abort();
 assert.equal(await first,false);
 assert.equal(await f.client.observe(frame),false);
 assert.equal(f.events.filter(e=>e.item?.id).length,1);
});

for(const fault of ['tool','replay','hang'])test('实时通道异常只关闭本次连接，拒绝旧结果与重复生成 '+fault,async t=>{
 const f=await fixture();t.after(f.close);
 await until(()=>f.client.ready);
 f.fault(fault);
 const controller=new AbortController();
 let admitted=0;
 const ask=()=>f.client.generate('{}','eA==',controller.signal,undefined,()=>{admitted++;});
 const pending=ask();
 assert.ok(pending);
 const rejected=assert.rejects(pending);
 assert.throws(ask);
 if(fault==='hang')controller.abort();
 await rejected;
 assert.ok(f.client.failed);
 assert.throws(ask);
 assert.equal(admitted,1);
 assert.ok(f.events.filter(e=>e.type==='response.create').length<=1);
});

test('本地偏好跨会话按成员和会话隔离，最近四个应用不携带权限、窗口编号或标题',()=>{
 const root=privateTempDir(join(tmpdir(),'voice-pref-'));
 const a={roomId:'one',botId:'bot'};
 let store=new TeamStore(root);
 try{
  const hint=voiceAppHint(a,'浏览器 · 1');
  for(const app of ['a','b','c','d','浏览器 · 2'])rememberWindow(store,a,{hint:voiceAppHint(a,app),brief:true});
  store.close();store=new TeamStore(root);
  const result=recallWindow(store,a)!;
  assert.deepEqual(result,{recent:[hint,...['d','c','b'].map(s=>voiceAppHint(a,s))],brief:true});
  assert.ok(!JSON.stringify(result).includes('浏览器'));
  assert.equal(recallWindow(store,{...a,botId:'other'}),undefined);
  assert.equal(recallWindow(store,{...a,roomId:'other'}),undefined);
  assert.throws(()=>rememberWindow(store,a,{hint:'title',brief:false}));
  rememberWindow(store,a,null);
  assert.equal(recallWindow(store,a),undefined);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
