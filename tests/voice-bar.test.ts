import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {asksForCurrentApp} from '../desktop/voice-foreground.js';
import {VoiceBar} from '../desktop/voice-bar.js';

const target={roomId:'direct',botId:'assistant'};
const other={...target,roomId:'different'};
const answer={suggestion:'建议',tradeoff:'取舍',draft:'第一版'};
function gate(){
 let resume!:()=>void;
 const promise=new Promise<void>(resolve=>{resume=resolve;});
 return {promise,resume};
}
function fixture(before?:(body:any)=>Promise<void>,streaming=true,
 readApp?:ConstructorParameters<typeof VoiceBar>[2],transcript=()=> '草稿'){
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
  if(body.action==='voiceAudio')return body.packet.action==='start'?{ok:true,id:randomUUID()}:{ok:true,text:transcript(),extra:'hidden'};
  return {ok:true,key:'hidden'};
 },()=>now,readApp);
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

test('只识别询问当前应用的完整语句，指令、历史、窗口内容和代写都不能触发',()=>{
 for(const text of ['打开的是哪个应用','我现在打开的是哪个应用？','我现在打开的是哪一个应用程序。',
  '请问，我现在用的是什么软件呀？','能告诉我这是哪个 APP 吗？','你能看到我打开了什么应用吗',
  '当前前台应用叫什么名字','现在打开着哪个程序','Which app am I using right now?']){
  assert.equal(asksForCurrentApp(text),true,text);
 }
 for(const text of ['请打开计算器','我昨天打开的是哪个应用','我应该打开哪个应用','什么软件','哪个应用可以看文档',
  '帮我写一条消息，我现在打开的是哪个应用？','打开的是哪个应用，帮我发一下','我现在打开的文件叫什么名字','现在屏幕上有什么']){
  assert.equal(asksForCurrentApp(text),false,text);
 }
});

test('仅凭确认会话的最终转写识别本机应用。结果不进入模型或后续上下文',async t=>{
 for(const live of [true,false]){
  let reads=0;
  const text='我现在打开的是哪个应用？';
  const {bar,begin,send,requests}=fixture(undefined,live,async()=>{reads++;return {kind:'app',name:'测试应用'};},()=>text);
  t.after(()=>bar.close());
  const id=await begin(),audio=(packet:unknown)=>send({action:'audio',id,packet});
  const pcm=Buffer.alloc(640).toString('base64');
  const start=live?await audio({action:'start'}):{id:randomUUID()};
  assert.ok(start&&'id' in start&&start.id);
  if(live)assert.deepEqual(await audio({action:'audio',sequence:0,pcm,id:start.id}),{ok:true,text,localPending:true});
  assert.equal(reads,0);
  const packet=live?{action:'finish',sequence:1,pcm,id:start.id}:{action:'transcribe',id:start.id,audioBase64:pcm};
  assert.deepEqual(await audio(packet),{ok:true,text,localAnswer:{suggestion:'当前前台应用是「测试应用」。',tradeoff:'',draft:''}});
  await assert.rejects(audio(packet),/voice_stream_closed|assist_cancelled/);
  assert.equal(reads,1);
  assert.equal(requests.some(r=>r.action==='voiceDraft'),false);
  await send({action:'draft',id,sequence:1,question:'帮我写个通知'});
  assert.equal(requests.at(-1).previous,undefined);
  assert.doesNotMatch(JSON.stringify(requests),/测试应用/);
 }
});

test('停止时取消本地读取，迟到的应用名不出现在重开的语音条里，读取失败可以重新提问',async t=>{
 const hold=gate();
 let pending:AbortSignal|undefined;
 let count=0;
 const {bar,begin,send}=fixture(undefined,false,async signal=>{
  if(++count===1){pending=signal;await hold.promise;return {kind:'app',name:'旧应用'};}
  if(count===2)throw Error('unavailable');
  return {kind:'self'};
 },()=> '当前应用是什么');
 t.after(()=>bar.close());
 const ask=(id:string)=>send({action:'audio',id,packet:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(96).toString('base64')}});
 const id=await begin(),late=ask(id);
 await new Promise<void>(resolve=>setImmediate(resolve));
 await send({action:'stop',id});assert.ok(pending?.aborted);
 hold.resume();await assert.rejects(late,/assist_cancelled/);
 const fresh=await begin();
 assert.match(JSON.stringify(await ask(fresh)),/没能确认/);
 assert.match(JSON.stringify(await ask(fresh)),/「KTeam」/);
});
