import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test,type TestContext} from 'node:test';
import {existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {VoiceWindowPreferences} from '../desktop/voice-window-preferences.js';
import {VoiceMedia} from '../src/service/voice-media.js';
import {VoiceBar} from '../desktop/voice-bar.js';

const target={roomId:'direct',botId:'assistant'};
const other={...target,roomId:'different'};
const answer={suggestion:'建议',tradeoff:'取舍',draft:'第一版'};
function gate(){
 let resume!:()=>void;
 const promise=new Promise<void>(resolve=>{resume=resolve;});
 return {promise,resume};
}
function fixture(before?:(body:any)=>Promise<void>,streaming=true){
 const requests:any[]=[];
 let now=0;
 const bar=new VoiceBar(async(route,input)=>{
  assert.equal(route,'/v1/screen-assist');
  const body=input as any;
  requests.push(body);
  await before?.(body);
  if(body.action==='inspectVoice')return {ok:true,stamp:'frozen',provider:'https://model.example',model:'voice',
   asr:'https://audio.example',streaming,secret:'hidden'};
  if(body.action==='voiceDraft')return {ok:true,answer:{...answer,draft:body.question,extra:'hidden'}};
  if(body.action==='voiceAudio')return body.packet.action==='start'?{ok:true,id:randomUUID()}:{ok:true,text:'草稿',extra:'hidden'};
  return {ok:true,key:'hidden'};
 },()=>now);
 const send=(input:unknown)=>bar.invoke(target,input);
 const inspect=async()=>{
  const info=await send({action:'inspect'});
  assert.ok(info&&'stamp' in info&&typeof info.stamp==='string'&&!('secret' in info));
  return {action:'begin',confirmed:true,stamp:info.stamp};
 };
 const begin=async()=>{
  const session=await send(await inspect());
  assert.ok(session&&'id' in session&&typeof session.id==='string'&&session.id&&!('key' in session));
  return session.id;
 };
 return {requests,send,bar,inspect,begin,advance:(ms:number)=>{now+=ms;}};
}

test('语音条只接受本人选定成员本次确认的目的地，屏蔽凭据、图片和聊天操作',async t=>{
 const {bar,requests,send,inspect,advance}=fixture();
 t.after(()=>bar.close());
 const old=await inspect();
 advance(60000);
 await assert.rejects(send(old),/assist_changed/);
 const offer=await inspect();
 await assert.rejects(send(old),/assist_changed/);
 await assert.rejects(bar.invoke(other,offer),/assist_changed/);
 await assert.rejects(bar.invoke({...target,botId:'another'},offer),/assist_changed/);
 for(const input of [{...offer,confirmed:false},{...offer,...target},{...offer,key:'x'},{action:'inspect',botId:'x'}]){
  await assert.rejects(send(input),/assist_invalid/);
 }
 const session=await send(offer);
 assert.ok(session&&'id' in session&&session.id);
 const {id}=session,start=requests.at(-1);
 assert.deepEqual(start,{...target,action:'beginVoice',confirmed:true,stamp:'frozen',assistId:id,key:start.key});
 assert.ok(start.key&&start.key!==id);
 assert.equal(requests.length,3);
 await assert.rejects(send(offer),/assist_busy/);
 await assert.rejects(bar.invoke(other,{action:'heartbeat',id}),/assist_expired/);
 for(const input of [{action:'ask'},{action:'send'},{action:'voiceDraft'},{action:'start'},
  {action:'draft',question:'你好',sequence:1,previous:answer},{action:'draft',sequence:1,question:'你好',png:'x'},
  {action:'draft',question:' '.repeat(20),sequence:1},{action:'draft',sequence:1,question:'字'.repeat(2001)},
  {action:'audio',packet:{action:'start',expectedRevision:'fake'}},{action:'audio',packet:{action:'start',key:start.key}}]){
  await assert.rejects(send({...input,id}),/assist_invalid/);
 }
 await send({action:'stop',id:randomUUID()});
 assert.ok(bar.occupied);
 assert.equal(requests.length,3);
 await send({action:'stop',id});await send({action:'stop',id});
 assert.deepEqual(requests.slice(3),[{action:'stop',key:start.key,assistId:id}]);
 await assert.rejects(send(offer),/assist_changed/);
});

test('抢先打断、途中改口和丢弃在途回复均阻止旧内容进入下一轮',async t=>{
 const hold=gate(),fence=gate();
 const {bar,requests,send,begin}=fixture(async body=>{
  if(body.action==='voiceDraft'&&body.sequence===3)await hold.promise;
  if(body.action==='interrupt'&&body.sequence===3)await fence.promise;
 });
 t.after(()=>bar.close());
 const id=await begin();
 const draft=(sequence:number,question='第一版')=>send({action:'draft',id,sequence,question});
 const accept=(sequence:number)=>send({action:'accept',id,sequence});
 const interrupt=(sequence:number)=>send({action:'interrupt',id,sequence});
 await interrupt(1);
 await assert.rejects(draft(1),/assist_stale/);
 assert.deepEqual(await draft(2),{ok:true,answer});
 await assert.rejects(draft(2),/assist_stale/);
 await assert.rejects(draft(3),/assist_stale/);
 await accept(2);
 await assert.rejects(accept(2),/assist_stale/);
 await assert.rejects(interrupt(2),/assist_stale/);
 const pending=draft(3,'没说完');
 await assert.rejects(accept(3),/assist_stale/);
 const waiting=interrupt(3);
 assert.equal(requests.at(-1).kind,'voiceDraft');
 await assert.rejects(interrupt(3),/assist_stale/);
 await assert.rejects(draft(4),/assist_stale/);
 fence.resume();await waiting;
 await draft(4,'临时文本');await interrupt(4);
 await assert.rejects(accept(4),/assist_stale/);
 await draft(5,'最终版');
 hold.resume();await assert.rejects(pending,/assist_cancelled/);
 await accept(5);
 await draft(6);
 const drafts=requests.filter(r=>r.action==='voiceDraft');
 assert.deepEqual(drafts.map(d=>d.sequence),[2,3,4,5,6]);
 assert.equal(drafts[0].previous,undefined);
 for(const draft of drafts.slice(1,4))assert.deepEqual(draft.previous,{...answer,question:'第一版'});
 assert.deepEqual(drafts[4].previous,{...answer,question:'最终版',draft:'最终版'});
});

test('模型计算不阻塞识别，尾包等待时可取消并开启新流，旧包不影响下一段',async t=>{
 const finish=gate(),draft=gate();
 const {bar,requests,send,begin}=fixture(async body=>{
  if(body.action==='voiceDraft')await draft.promise;
  if(body.packet?.action==='finish')await finish.promise;
 });
 t.after(()=>bar.close());
 const id=await begin(),audio=(packet:unknown)=>send({action:'audio',id,packet});
 const pending=send({action:'draft',id,sequence:1,question:'提纲'});
 const stream=await audio({action:'start'});
 assert.ok(stream&&'id' in stream&&stream.id);
 const packet={action:'audio',id:stream.id,sequence:0,pcm:Buffer.alloc(640).toString('base64')};
 await assert.rejects(audio({action:'start'}),/voice_stream_busy/);
 await assert.rejects(audio({...packet,id:randomUUID()}),/voice_stream_closed/);
 assert.deepEqual(await audio(packet),{ok:true,text:'草稿'});
 await assert.rejects(audio(packet),/voice_stream_closed/);
 const old=audio({...packet,action:'finish',sequence:1});
 await audio({action:'cancel',id:stream.id});
 const next=await audio({action:'start'});
 assert.ok(next&&'id' in next&&next.id!==stream.id);
 finish.resume();await assert.rejects(old,/assist_cancelled/);
 await audio({action:'cancel',id:stream.id});
 assert.deepEqual(await audio({...packet,id:next.id}),{ok:true,text:'草稿'});
 draft.resume();await pending;
 assert.deepEqual(requests.filter(r=>r.packet).map(r=>r.packet.action),['start','audio','finish','cancel','start','audio']);
});

test('非流式录音串行转写，语音条关闭后丢弃迟到的结果',async()=>{
 const hold=gate();
 const {bar,send,begin}=fixture(async body=>{if(body.action==='voiceAudio')await hold.promise;},false);
 const id=await begin(),packet={action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(96).toString('base64')};
 await assert.rejects(send({action:'audio',id,packet:{action:'start'}}),/assist_invalid/);
 const pending=send({action:'audio',id,packet});
 await assert.rejects(send({action:'audio',id,packet}),/voice_stream_busy/);
 bar.close();hold.resume();
 await assert.rejects(pending,/assist_cancelled/);
});

test('取消转写可抢先到达，旧录音的回包不会清除随后开始的转写',async t=>{
 const first=gate(),second=gate();
 const segment=()=>({action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(96).toString('base64')});
 const a=segment(),b=segment(),c=segment();
 const {bar,send,begin,requests}=fixture(async body=>{
  if(body.packet?.action==='transcribe')await (body.packet.id===a.id?first:second).promise;
 },false);
 t.after(()=>bar.close());
 const id=await begin(),audio=(packet:unknown)=>send({action:'audio',id,packet});
 const cancel=(id:string)=>audio({action:'cancel',id});
 await cancel(c.id);
 await assert.rejects(audio(c),/assist_cancelled/);
 const old=audio(a);
 await cancel(a.id);
 const pending=audio(b);
 first.resume();
 await assert.rejects(old,/assist_cancelled/);
 await cancel(a.id);
 await assert.rejects(audio(segment()),/voice_stream_busy/);
 second.resume();
 assert.deepEqual(await pending,{ok:true,text:'草稿'});
 await assert.rejects(audio(b),/assist_cancelled/);
 assert.deepEqual(requests.filter(r=>r.packet).map(r=>r.packet.action),['transcribe','cancel','transcribe']);
});

test('取消开启绑定一次性确认，确认前后均可停止，旧请求不会误停新会话',async t=>{
 const hold=gate();
 const {bar,send,inspect,requests}=fixture(async body=>{if(body.action==='beginVoice')await hold.promise;});
 t.after(()=>bar.close());
 const a=await inspect();
 const cancel=(stamp:string)=>send({action:'cancelBegin',stamp});
 await cancel(a.stamp);
 await assert.rejects(send(a),/assist_changed/);
 const b=await inspect(),pending=send(b);
 await cancel(b.stamp);
 assert.equal(bar.occupied,false);
 hold.resume();
 await assert.rejects(pending,/assist_cancelled/);
 assert.equal(requests.at(-1).action,'stop');
 const c=await inspect();
 await send(c);await cancel(b.stamp);
 assert.ok(bar.occupied);
 await cancel(c.stamp);
 assert.equal(bar.occupied,false);
 assert.equal(requests.filter(r=>r.action==='stop').length,2);
});

test('语音条持续心跳时安静超过十分钟仍可起草，失联后不自动重连或重放',async t=>{
 const {bar,requests,begin,send,advance}=fixture();
 t.after(()=>bar.close());
 const id=await begin();
 for(let i=0;i<241;i++){
  advance(2500);
  await send({action:'heartbeat',id});
 }
 assert.deepEqual(requests.filter(r=>r.action!=='heartbeat').map(r=>r.action),['inspectVoice','beginVoice']);
 assert.deepEqual(await send({action:'draft',id,sequence:1,question:'第一版'}),{ok:true,answer});
 await send({action:'accept',id,sequence:1});
 advance(3000);
 await assert.rejects(send({action:'heartbeat',id}),/assist_expired/);
 assert.equal(bar.occupied,false);
 await assert.rejects(send({action:'draft',id,sequence:2,question:'第二版'}),/assist_expired/);
 assert.deepEqual(requests.filter(r=>r.action!=='heartbeat').map(r=>r.action),['inspectVoice','beginVoice','voiceDraft','stop']);
});

test('关闭途中创建的租约、心跳过期、打断失败均可重新开启，不重放旧请求',async t=>{
 const hold=gate();
 const {bar,requests,send,begin,inspect,advance}=fixture(async body=>{
  if(body.action==='beginVoice')await hold.promise;
  if(body.action==='interrupt')throw Error('no_ack');
  if(body.action==='voiceDraft')throw Error('assist_model');
 });
 t.after(()=>bar.close());
 const opening=send(await inspect());
 assert.ok(bar.occupied);
 bar.close();hold.resume();
 await assert.rejects(opening,/assist_cancelled/);
 assert.equal(requests.at(-1).action,'stop');
 const id=await begin();
 advance(3000);
 await assert.rejects(send({action:'heartbeat',id}),/assist_expired/);
 assert.equal(bar.occupied,false);
 const next=await begin();
 await assert.rejects(send({action:'draft',id,question:'旧会话',sequence:1}),/assist_expired/);
 await assert.rejects(send({action:'draft',id:next,question:'草稿',sequence:1}),/assist_model/);
 await assert.rejects(send({action:'accept',id:next,sequence:1}),/assist_stale/);
 await assert.rejects(send({action:'interrupt',id:next,sequence:1}),/no_ack/);
 assert.equal(bar.occupied,false);
 await begin();
 assert.equal(requests.filter(r=>r.action==='voiceDraft').length,1);
 assert.equal(requests.filter(r=>r.action==='stop').length,3);
});

test('普通语音会话不允许暂停电脑操作或冒充候选语音流',async t=>{
 const f=fixture();t.after(()=>f.bar.close());
 const id=await f.begin();
 await assert.rejects(f.send({action:'hold',id,sequence:1}),/assist_stale/);
 await assert.rejects(f.send({action:'audio',id,tentative:true,packet:{action:'start'}}),/assist_invalid/);
 assert.equal(f.requests.length,2);
});

function preferenceFixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-window-options-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const file=join(root,'voice-window-options.json');
 const route={provider:'https://model.example',model:'vision',asr:'https://audio.example',realtime:'live',sampled:true};
 let next:()=>Promise<object>=async()=>({ok:true,media:'rtc-v1',realtime:true});
 const starts:any[]=[];
 const open=()=>{
  const host=new VoiceMedia();
  const bar=new VoiceBar(async(_path,raw)=>{
   const body=raw as any;
   if(body.action==='inspectVoice')return {...route,ok:true,streaming:true,stamp:'service-stamp'};
   if(body.action==='beginVoice'){starts.push(body);return next();}
   if(body.action==='voiceMedia')return {ok:true,answer:await host.answer(body.offer)};
   return {ok:true};
  },undefined,undefined,{preferences:new VoiceWindowPreferences(root),notify(){}});
  t.after(()=>{bar.close();host.close();});
  const send=(input:unknown,who=target):Promise<any>=>bar.invoke(who,input);
  const inspect=(who=target)=>send({action:'inspect',control:true,followFront:true},who);
  const begin=(stamp:string)=>send({action:'begin',stamp,control:true,confirmed:true,brief:true,realtime:true});
  return {send,inspect,begin,bar};
 };
 return {open,route,starts,file,respond(fn:typeof next){next=fn;}};
}

test('跟随前台的偏好仅在成功开启后持久化，重建可恢复，起草、成员及模型路由相互隔离',async t=>{
 const {open,route,file,starts}=preferenceFixture(t);
 const first=open();
 const original=await first.inspect();
 assert.equal(original.windowOptions,undefined);
 const {id}=await first.begin(original.stamp);
 assert.equal(starts[0].followFront,true);
 assert.equal(starts[0].realtime,true);
 assert.equal(starts[0].brief,true);
 await first.send({action:'stop',id});
 first.bar.close();
 const saved={quickNavigation:false,brief:true,realtime:true};
 const contents=readFileSync(file,'utf8');
 const [row]=JSON.parse(contents);
 assert.match(row.scope,/^[a-f0-9]{64}$/);
 assert.deepEqual(JSON.parse(contents),[{scope:row.scope,...saved}]);
 const {send,inspect}=open();
 assert.deepEqual((await inspect()).windowOptions,saved);
 assert.equal((await inspect(other)).windowOptions,undefined);
 assert.equal((await inspect({...target,botId:'another'})).windowOptions,undefined);
 for(const key of ['provider','asr','model','realtime','sampled'] as const){
  const previous={...route};
  Object.assign(route,{[key]:key==='sampled'?undefined:'https://other.example'});
  assert.equal((await inspect()).windowOptions,undefined,key);
  Object.assign(route,previous);
 }
 const draft=await send({action:'inspect'});
 assert.equal(draft.windowOptions,undefined);
 const opened=await send({action:'begin',confirmed:true,stamp:draft.stamp});
 assert.equal(starts.at(-1).followFront,undefined);
 await send({action:'stop',id:opened.id});
 const again=await inspect();
 assert.deepEqual(again.windowOptions,saved);
 assert.equal(readFileSync(file,'utf8'),contents);
 const reset=await send({action:'begin',confirmed:true,control:true,stamp:again.stamp,quickNavigation:true});
 await send({action:'stop',id:reset.id});
 assert.deepEqual((await inspect()).windowOptions,{quickNavigation:true,brief:false,realtime:false});
 writeFileSync(file,JSON.stringify([{...row,hearComputer:true}]));
 assert.equal((await inspect()).windowOptions,undefined);
 writeFileSync(file,'{');
 assert.equal((await inspect()).windowOptions,undefined);
});

test('取消、迟到、服务失败或画面能力未生效都不记住选项，下一次可以恢复',async t=>{
 const {file,open,respond,starts}=preferenceFixture(t);
 const {send,inspect,begin,bar}=open();
 const cancelled=await inspect();
 await send({action:'cancelBegin',stamp:cancelled.stamp});
 await assert.rejects(begin(cancelled.stamp),/assist_changed/);
 const candidate=await inspect();
 await assert.rejects(send({action:'begin',stamp:candidate.stamp,confirmed:true,control:true,hearComputer:true}),/assist_invalid/);
 assert.equal(starts.length,0);
 const wait=gate();
 respond(async()=>{await wait.promise;return {ok:true,media:'rtc-v1',realtime:true};});
 const pending=begin(candidate.stamp);
 await send({action:'cancelBegin',stamp:candidate.stamp});
 wait.resume();
 await assert.rejects(pending,/assist_cancelled/);
 for(const result of [{ok:false},{ok:true},{ok:true,realtime:true}]){
  respond(async()=>result);
  await assert.rejects(begin((await inspect()).stamp),/assist_unavailable|assist_changed/);
  assert.equal(bar.occupied,false);
  assert.equal(existsSync(file),false);
 }
 respond(async()=>({ok:true,media:'rtc-v1',realtime:true}));
 const {id}=await begin((await inspect()).stamp);
 await send({action:'stop',id});
 const prior=readFileSync(file,'utf8');
 respond(async()=>({ok:false}));
 await assert.rejects(send({action:'begin',confirmed:true,control:true,stamp:(await inspect()).stamp,quickNavigation:true}),/assist_unavailable/);
 assert.equal(readFileSync(file,'utf8'),prior);
});

function followFixture(streaming:boolean,plan?:(step:number,navigationOnly:boolean)=>object){
 const requests:any[]=[],actions:any[]=[];
 let now=0,identity='window-A',block=false,waiting:Promise<void>|undefined;
 const computer={
  ready:false,
  async followFront(){
   await waiting;
   computer.ready=true;
   return {identity,label:'Example'};
  },
  releaseFront(){computer.ready=false;},
  close(){computer.ready=false;},clearGuide(){},discardWarm(){},prefetch(){},prepareTurn(){},acceptGuide(){},
  async run(input:unknown){actions.push(input);computer.ready=false;return answer;}
 };
 const bar=new VoiceBar(async(_route,input)=>{
  const body=input as any;
  requests.push(body);
  if(body.action==='inspectVoice')return {ok:true,stamp:'frozen',provider:'https://model.example',model:'voice',
   asr:'https://audio.example',streaming};
  if(body.action==='voiceAudio')return body.packet.action==='start'?{ok:true,id:randomUUID()}:
   {ok:true,text:'本轮',controlId:randomUUID()};
  if(body.action==='beginVoice'&&plan)return {ok:true,localNavigation:true};
  if(body.action==='controlStep'&&plan)return {ok:true,...plan(body.step,!!body.navigationOnly)};
  if(body.action==='changeVoiceWindow'&&block)throw Error('assist_busy');
  return {ok:true};
 },()=>now,()=>computer as unknown as import('../desktop/voice-computer.js').VoiceComputer);
 const send=(raw:unknown):Promise<any>=>bar.invoke(target,raw);
 async function begin(){
  const {stamp,followFront,control}=await send({action:'inspect',control:true,followFront:true});
  assert.equal(followFront,true);
  assert.equal(control,undefined);
  const begin={action:'begin',confirmed:true,control:true,stamp,quickNavigation:true};
  await assert.rejects(send({...begin,control:undefined}),/assist_changed/);
  const {id}=await send(begin);
  return id;
 }
 return {bar,send,begin,requests,actions,computer,advance:(ms:number)=>{now+=ms;},change:(name:string,deny=false)=>{identity=name;block=deny;},
  pause:(p:Promise<void>)=>{waiting=p;}};
}

test('静默后仍跟随前台，聚焦输入框只接受本地首步的最终动作',async t=>{
 for(const mode of ['local','unfinished','late','visual']){
  const focus={action:'focus',id:7};
  const {bar,send,begin,requests,computer,advance}=followFixture(false,(step,local)=>{
   if(mode==='visual')return local?{needsFrame:true}:{plan:focus};
   if(mode==='late'&&step===1)return {localNavigation:true,finalAction:false,plan:{action:'click',id:2}};
   return {localNavigation:true,finalAction:mode!=='unfinished',plan:focus};
  });
  t.after(()=>bar.close());
  const id=await begin();
  for(let i=0;i<241;i++){advance(2500);await send({action:'heartbeat',id});}
  assert.equal(computer.ready,false);
  assert.equal(requests.some(r=>r.action==='voiceAudio'||r.action==='controlStep'),false);
  const signals:boolean[]=[];
  computer.run=async input=>{
   const {request,directEntry}=input as Parameters<import('../desktop/voice-computer.js').VoiceComputer['run']>[0];
   assert.equal(directEntry,true);
   const ask=(step:number)=>request({step},final=>signals.push(final),async()=>'AAAA');
   if(mode==='late')await ask(1);
   assert.deepEqual(await ask(mode==='late'?2:1),focus);
   return answer;
  };
  await send({action:'speechStart',id});
  await send({action:'audio',id,packet:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(96).toString('base64')}});
  const draft=send({action:'draft',id,sequence:1,question:'本轮'});
  if(mode==='local')await draft;
  else await assert.rejects(draft,/assist_invalid/);
  assert.deepEqual(signals,mode==='local'?[true]:mode==='late'?[false]:[]);
  await send({action:'stop',id});
 }
});

for(const streaming of [true,false]){
 test('跟随前台只在开口后绑定，跨窗先隔离上下文，重置失败不发语音 '+(streaming?'流式':'整段'),async t=>{
  const {bar,requests,actions,computer,send,begin,change}=followFixture(streaming);
  t.after(()=>bar.close());
  await assert.rejects(send({action:'inspect',followFront:true}),/assist_invalid/);
  await assert.rejects(send({action:'inspect',control:true,directEntry:true}),/assist_invalid/);
  await assert.rejects(send({action:'inspect',control:true,windowId:randomUUID(),followFront:true}),/assist_invalid/);
  const id=await begin();
  assert.equal(computer.ready,false);
  const audio=(packet:unknown)=>send({action:'audio',id,packet});
  const beginClip=()=>audio(streaming?{action:'start'}:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(96).toString('base64')});
  await assert.rejects(beginClip(),/assist_stale/);
  for(const sequence of [1,2,3]){
   if(sequence===3)change('window-B');
   await send({action:'speechStart',id});
   const clip=streaming?await beginClip():undefined;
   await send({action:'speechEnd',id,quiet:480,kind:'default'});
   if(streaming)await audio({action:'finish',id:clip.id,sequence:0,pcm:'AAAA'});
   else await beginClip();
   await send({action:'draft',id,sequence,question:'本轮'});
   await send({action:'accept',id,sequence});
   assert.equal(computer.ready,false);
   assert.equal(actions.at(-1).quickNavigation,true);
   assert.deepEqual(actions.at(-1).previous,sequence===2?{...answer,question:'本轮'}:undefined);
  }
  const changes=requests.filter(r=>r.action==='changeVoiceWindow');
  assert.equal(changes.length,1);
  assert.deepEqual(changes[0],{action:'changeVoiceWindow',sequence:2,assistId:id,key:requests[1].key});
  change('window-C',true);
  await send({action:'speechStart',id});
  await assert.rejects(beginClip(),/assist_busy/);
  assert.equal(requests.at(-1).action,'changeVoiceWindow');
  assert.equal(actions.length,3);
 });
}

test('正在绑定前台时关闭语音，迟到的窗口不能发起识别或操作',async t=>{
 const {bar,requests,send,begin,pause}=followFixture(true);
 t.after(()=>bar.close());
 const id=await begin(),hold=gate();
 pause(hold.promise);
 await send({action:'speechStart',id});
 const pending=send({action:'audio',id,packet:{action:'start'}});
 await send({action:'stop',id});
 hold.resume();
 await assert.rejects(pending,/assist_cancelled/);
 assert.deepEqual(requests.map(r=>r.action),['inspectVoice','beginVoice','stop']);
});
