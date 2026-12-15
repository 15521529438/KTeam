import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {voiceBarTurns,type VoiceBarState} from '../desktop/renderer/src/voice-bar-turns.js';

type Request=Parameters<typeof voiceBarTurns>[0]['request'];
type Input=Parameters<Request>[0];
const answer=(draft:string)=>({answer:{draft,suggestion:'建议',tradeoff:''}});
const text='起草一份会议议程';
function deferred(){
 let resolve!:(value:Awaited<ReturnType<Request>>)=>void;
 const promise=new Promise<Awaited<ReturnType<Request>>>(res=>{resolve=res;});
 return {resolve,promise};
}
function fixture(streaming=true,handle?:(request:Input)=>ReturnType<Request>|undefined){
 const control=new AbortController(),calls:Input[]=[],states:VoiceBarState[]=[],errors:unknown[]=[];
 let stream=0;
 const turns=voiceBarTurns({streaming,signal:control.signal,update:state=>states.push(state),fail:e=>errors.push(e),
  async request(input){
   calls.push(input);
   const pending=handle?.(input);
   if(pending)return pending;
   if(input.action==='draft')return answer(input.question);
   if(input.action!=='audio'||input.packet.action==='cancel')return {ok:true};
   if(input.packet.action==='start')return {id:'stream-'+ ++stream};
   return {text};
  }});
 function frames(count:number,sample=1500){
  for(let i=0;i<count;i++)turns.receive(new Int16Array(320).fill(sample));
 }
 return {...turns,control,calls,states,errors,frames,pause:()=>frames(33,0),
  last:()=>states.at(-1),model:()=>calls.filter(row=>row.action!=='audio'),
  audio:()=>calls.flatMap(row=>row.action==='audio'?[row.packet]:[])};
}

test('while speaking, stable text produces one preview and the exact final reuses its draft',async()=>{
 const f=fixture();
 f.frames(200,0);f.frames(2);f.frames(30,0);
 await flush();
 assert.deepEqual(f.calls,[]);
 f.frames(20);await flush();
 assert.equal(f.last()?.phase,'preview');
 assert.deepEqual(f.model(),[{action:'draft',question:text,sequence:1}]);
 assert.equal(f.audio().some(row=>row.action==='finish'),false);
 f.frames(20);f.pause();await flush();
 assert.deepEqual(f.last(),{phase:'ready',text,...answer(text)});
 assert.deepEqual(f.model().map(call=>call.action),['draft','accept']);
 const packets=f.audio().filter(packet=>'pcm' in packet);
 assert.deepEqual(packets.map(p=>p.sequence),packets.map((_,i)=>i));
 assert.equal(packets.at(-1)?.action,'finish');
 assert.ok(packets.slice(0,-1).every(p=>Buffer.byteLength(p.pcm,'base64')===3200));
 const bytes=Buffer.concat(packets.map(p=>Buffer.from(p.pcm,'base64')));
 // 12 lead frames include the first 4 voice frames. No skipped or duplicated samples.
 assert.equal(bytes.length,(8+40+33)*640);
 assert.equal(bytes.readInt16LE(8*640),1500);
 assert.equal(bytes.readInt16LE(48*640),0);
 assert.deepEqual(f.errors,[]);
});

test('a changed transcript retracts its preview and waits for cancellation before the final request',async()=>{
 const fence=deferred();
 let corrected=false;
 const f=fixture(true,input=>{
  if(input.action==='interrupt')return fence.promise;
  if(input.action==='audio'&&corrected)return Promise.resolve({text:input.packet.action==='finish'?'改成周报':'改成总结'});
 });
 f.frames(20);await flush();assert.equal(f.last()?.phase,'preview');
 corrected=true;f.frames(25);await flush();
 assert.deepEqual(f.last(),{phase:'speaking',text:'改成总结'});
 assert.deepEqual(f.model().map(row=>row.action),['draft','interrupt']);
 f.pause();await flush();
 assert.equal(f.model().length,2);
 fence.resolve({ok:true});await flush();
 assert.deepEqual(f.model().slice(2),[{action:'draft',sequence:2,question:'改成周报'},{action:'accept',sequence:2}]);
 assert.equal(f.last()?.answer?.draft,'改成周报');
 assert.deepEqual(f.errors,[]);
});

test('barge-in cancels a closing stream and pending model without waiting for late replies',async()=>{
 const model=deferred(),finish=deferred(),cancel=deferred();
 const f=fixture(true,input=>{
  if(input.action==='draft'&&input.sequence===1)return model.promise;
  if(input.action!=='audio')return;
  const p=input.packet;
  if(p.action==='finish'&&p.id==='stream-1')return finish.promise;
  if(p.action==='cancel')return cancel.promise;
  if(p.action==='finish')return Promise.resolve({text:'新问题'});
 });
 f.frames(25);await flush();f.pause();await flush();
 assert.equal(f.audio().at(-1)?.action,'finish');
 f.frames(10,1600);await flush();
 assert.deepEqual(f.audio().at(-1),{action:'cancel',id:'stream-1'});
 assert.deepEqual(f.model().at(-1),{action:'interrupt',sequence:1});
 cancel.resolve({ok:true});await flush();
 const first=f.audio().find(p=>p.action==='audio'&&p.id==='stream-2');
 assert.ok(first&&first.action==='audio');
 assert.equal(Buffer.from(first.pcm,'base64').readInt16LE(0),1600);
 f.pause();await flush();assert.equal(f.last()?.answer?.draft,'新问题');
 const before=f.states.length;
 finish.resolve({text:'旧问题'});model.resolve(answer('旧答复'));await flush();
 assert.equal(f.states.length,before);
 assert.deepEqual(f.model().at(-1),{action:'accept',sequence:2});
 assert.deepEqual(f.errors,[]);
});

test('repeated interruption during opening retires the late socket, abort erases retained frames',async()=>{
 const open=deferred();let delay=true;
 const f=fixture(true,input=>{
  if(input.action==='audio'&&input.packet.action==='start'&&delay)return open.promise;
 });
 f.frames(10);await flush();f.interrupt();f.interrupt();delay=false;
 f.frames(5);await flush();assert.deepEqual(f.audio(),[{action:'start'}]);
 open.resolve({id:'old'});await flush();
 assert.deepEqual(f.audio().slice(0,3),[{action:'start'},{action:'cancel',id:'old'},{action:'start'}]);
 const retained=new Int16Array(320).fill(1600);
 f.receive(retained);f.control.abort();
 assert.ok(retained.every(x=>x===0));
 const before=[f.calls.length,f.states.length];
 f.frames(20);f.pause();f.interrupt();await flush();
 assert.deepEqual([f.calls.length,f.states.length],before);
 assert.deepEqual(f.errors,[]);
});

test('nonstreaming WAV can be cancelled, and a fresh recording waits only for cancellation acknowledgement',async()=>{
 const first=deferred(),cancel=deferred();let n=0;
 const f=fixture(false,input=>{
  if(input.action!=='audio')return;
  if(input.packet.action==='cancel')return cancel.promise;
  if(++n===1)return first.promise;
 });
 f.frames(10);f.frames(32,0);await flush();
 assert.equal(f.calls.length,0);
 f.frames(1,0);await flush();
 const p=f.audio()[0];
 assert.ok(p?.action==='transcribe');
 const wav=Buffer.from(p.audioBase64,'base64');
 assert.equal(wav.toString('ascii',0,4),'RIFF');
 assert.equal(wav.readUInt32LE(24),16000);
 assert.equal(wav.length,44+43*640);
 f.interrupt();f.frames(10);f.pause();await flush();
 assert.deepEqual(f.audio().slice(1),[{action:'cancel',id:p.id}]);
 cancel.resolve({ok:true});await flush();
 const replacement=f.audio()[2];
 assert.ok(replacement?.action==='transcribe');
 assert.notEqual(replacement.id,p.id);
 assert.equal(f.last()?.phase,'ready');
 first.resolve({text:'过时的问题'});await flush();
 assert.deepEqual(f.model(),[{action:'draft',question:text,sequence:1},{action:'accept',sequence:1}]);
 assert.equal(f.last()?.phase,'ready');
 assert.deepEqual(f.errors,[]);
});

test('empty final speech drops the preview and a subsequent sentence can start cleanly',async()=>{
 let empty=true;
 const f=fixture(true,input=>{
  if(input.action==='audio'&&input.packet.action==='finish'&&empty)return Promise.reject(Error('voice_no_speech'));
 });
 f.frames(20);await flush();f.pause();await flush();
 assert.equal(f.last()?.phase,'listening');
 assert.deepEqual(f.model().map(i=>i.action),['draft','interrupt']);
 empty=false;f.frames(10);f.pause();await flush();
 assert.equal(f.last()?.phase,'ready');
 assert.deepEqual(f.errors,[]);
});

test('failed interruption never dispatches a second draft, excessive audio never submits a truncated sentence',async()=>{
 const f=fixture(true,input=>{
  if(input.action==='interrupt')return Promise.reject(Error('assist_stale'));
 });
 f.frames(20);await flush();f.interrupt();f.frames(15);f.pause();await flush();
 assert.equal(f.errors.length,1);
 assert.deepEqual(f.model().map(i=>i.action),['draft','interrupt']);
 const long=fixture(false);
 long.frames(1501);long.pause();await flush();
 assert.deepEqual(long.calls,[]);
 assert.match(String(long.errors[0]),/voice_audio_too_long/);
 const verbose=fixture(false,()=>Promise.resolve({text:'天'.repeat(2001)}));
 verbose.frames(5);verbose.pause();await flush();
 assert.deepEqual(verbose.model(),[]);
 assert.match(String(verbose.errors[0]),/voice_transcript_too_long/);
});

test('sentence stops reuse a preview, while questions and missing final text never do',async()=>{
 for(const final of [text+'。',text+'？','']){
  const f=fixture(true,input=>{
   if(input.action==='audio'&&input.packet.action==='finish')return Promise.resolve({text:final});
  });
  f.frames(22);await flush();f.pause();await flush();
  const actions=f.model().map(row=>row.action);
  if(final.endsWith('。'))assert.deepEqual(actions,['draft','accept']);
  else if(final)assert.deepEqual(actions,['draft','interrupt','draft','accept']);
  else assert.deepEqual(actions,['draft','interrupt']);
  assert.equal(f.last()?.text,final);
  assert.equal(f.last()?.phase,final?'ready':'listening');
  assert.deepEqual(f.errors,[]);
 }
});

test('a new sentence can be recorded during acceptance, and stopping suppresses late model replies',async()=>{
 const accepted=deferred(),model=deferred();
 const f=fixture(false,input=>{
  if(input.action==='accept')return accepted.promise;
  if(input.action==='draft'&&input.sequence===2)return model.promise;
 });
 f.frames(5);f.pause();await flush();
 assert.deepEqual(f.model().map(i=>i.action),['draft','accept']);
 f.frames(8);f.pause();await flush();
 assert.equal(f.audio().length,2);
 assert.equal(f.model().length,2);
 accepted.resolve({ok:true});await flush();
 assert.deepEqual(f.model().at(-1),{action:'draft',sequence:2,question:text});
 f.control.abort();
 const before=[f.calls.length,f.states.length];
 model.resolve(answer('过期'));await flush();
 assert.deepEqual([f.calls.length,f.states.length],before);
 assert.equal(f.states.some(s=>s.answer),false);
 assert.deepEqual(f.errors,[]);
});

const local={text:'现在打开的是哪个应用？',localAnswer:{suggestion:'当前应用是计算器。',draft:'',tradeoff:''}};

test('流式与普通语音的本机答复只在最终转写后显示，下一轮模型从原序号开始',async()=>{
 for(const streaming of [true,false]){
  let ask=true;
  const f=fixture(streaming,input=>{
   if(!ask||input.action!=='audio')return;
   const p=input.packet;
   if(p.action==='audio')return Promise.resolve({text:local.text,localPending:true});
   if(p.action==='finish'||p.action==='transcribe')return Promise.resolve(local);
  });
  f.frames(30);await flush();
  assert.equal(f.last()?.phase,'speaking');
  if(streaming)assert.equal(f.last()?.text,local.text);
  f.pause();await flush();
  assert.deepEqual(f.last(),{phase:'ready',text:local.text,answer:local.localAnswer});
  assert.deepEqual(f.model(),[]);
  ask=false;f.frames(10);f.pause();await flush();
  assert.deepEqual(f.model(),[{action:'draft',sequence:1,question:text},{action:'accept',sequence:1}]);
  assert.equal(f.last()?.answer?.draft,text);
  assert.deepEqual(f.errors,[]);
 }
});

test('识别出本机问题后立即撤销同文预起草，迟到结果不覆盖答复，下一轮等待打断回执',async()=>{
 for(const pending of [true,false]){
  const model=deferred(),fence=deferred();
  let recognized=false;
  const f=fixture(true,input=>{
   if(input.action==='draft'&&input.sequence===1)return model.promise;
   if(input.action==='interrupt')return fence.promise;
   if(input.action!=='audio')return;
   const p=input.packet;
   if(p.action==='audio'&&p.id==='stream-1')return Promise.resolve({text:local.text,localPending:recognized&&pending});
   if(p.action==='finish'&&p.id==='stream-1')return Promise.resolve(local);
  });
  f.frames(20);await flush();assert.equal(f.last()?.phase,'drafting');
  recognized=true;f.frames(10);await flush();
  assert.deepEqual(f.model().map(i=>i.action),pending?['draft','interrupt']:['draft']);
  f.pause();await flush();
  assert.deepEqual(f.model(),[{action:'draft',sequence:1,question:local.text},{action:'interrupt',sequence:1}]);
  model.resolve(answer('过时的回复'));await flush();
  assert.deepEqual(f.last(),{phase:'ready',text:local.text,answer:local.localAnswer});
  f.frames(10);f.pause();await flush();
  assert.equal(f.model().length,2);
  fence.resolve({ok:true});await flush();
  assert.deepEqual(f.model().slice(2),[{action:'draft',sequence:2,question:text},{action:'accept',sequence:2}]);
  assert.deepEqual(f.errors,[]);
 }
});

test('忽略非最终、已打断和停止后迟到的本机答复，改口后仍能正常起草',async()=>{
 for(const streaming of [true,false]){
  const finish=deferred();
  let first=true;
  const f=fixture(streaming,input=>{
   if(input.action!=='audio')return;
   const p=input.packet;
   if(p.action==='audio')return Promise.resolve(local);
   if(first&&(p.action==='finish'||p.action==='transcribe'))return finish.promise;
  });
  f.frames(25);await flush();f.pause();await flush();
  assert.deepEqual(f.model(),[]);
  if(streaming)f.interrupt();else f.control.abort();
  const before=f.states.length;
  finish.resolve(local);await flush();
  assert.equal(f.states.length,before);
  assert.equal(f.states.some(s=>s.answer),false);
  if(streaming){
   first=false;f.frames(25);await flush();f.pause();await flush();
   assert.deepEqual(f.model(),[{action:'draft',sequence:1,question:text},{action:'accept',sequence:1}]);
   assert.equal(f.last()?.answer?.draft,text);
  }
  assert.deepEqual(f.errors,[]);
 }
});
