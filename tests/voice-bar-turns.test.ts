import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as flush} from 'node:timers/promises';
import {controlStepLimit,type PartialControlResult} from '../src/protocol/voice-control.js';
import {voiceBarTurns,type VoiceBarState} from '../desktop/renderer/src/voice-bar-turns.js';

type Request=Parameters<typeof voiceBarTurns>[0]['request'];
type Input=Parameters<Request>[0];
const answer=(draft:string)=>({answer:{draft,suggestion:'建议',tradeoff:''}});
const text='起草一份会议议程';
function deferred(){
 let resolve!:(value:Awaited<ReturnType<Request>>)=>void;
 let reject!:(error:Error)=>void;
 const promise=new Promise<Awaited<ReturnType<Request>>>((res,fail)=>{resolve=res;reject=fail;});
 return {resolve,reject,promise};
}
// Constant PCM is a DC offset. Use voiced audio with changing pitch for a
// spoken correction, so these tests exercise the same gate as real speech.
function syllable(frame:number,level=1500){
 return Int16Array.from({length:320},(_,index)=>{
  const t=(320*frame+index)/16000,phase=2*Math.PI*(165*t+280*t*t);
  return level*(Math.sin(phase)+.3*Math.sin(2*phase));
 });
}
function fixture(streaming=true,handle?:(request:Input)=>ReturnType<Request>|undefined,screen=false){
 const control=new AbortController(),calls:Input[]=[],states:VoiceBarState[]=[],errors:unknown[]=[];
 let stream=0;
 const turns=voiceBarTurns({streaming,control:screen,signal:control.signal,update:state=>states.push(state),fail:e=>errors.push(e),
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
 function speak(count:number,level?:number){
  for(let i=0;i<count;i++)turns.receive(syllable(i,level));
 }
 return {...turns,control,calls,states,errors,frames,speak,pause:()=>frames(screen?65:33,0),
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

test('看屏操作须等最终转写，不会执行中间指令或用空音频重复上一轮',async()=>{
 for(const streaming of [true,false]){
  const final='改成勾选第四项';
  let empty=false;
  const f=fixture(streaming,input=>{
   if(input.action!=='audio')return;
   const p=input.packet;
   if(p.action==='audio')return Promise.resolve({text:'勾选第一项'});
   if(p.action==='finish'||p.action==='transcribe')return Promise.resolve({text:empty?'':final});
  },true);
  f.frames(60);await flush();
  assert.equal(f.last()?.phase,'speaking');
  if(streaming)assert.equal(f.last()?.text,'勾选第一项');
  assert.deepEqual(f.model(),[]);
  f.pause();await flush();
  assert.deepEqual(f.model(),[{action:'draft',sequence:1,question:final},{action:'accept',sequence:1}]);
  assert.deepEqual(f.states.filter(s=>s.phase==='acting'),[{phase:'acting',sequence:1,text:final}]);
  assert.deepEqual(f.last(),{phase:'ready',text:final,...answer(final),control:true});
  empty=true;f.frames(30);f.pause();await flush();
  assert.equal(f.last()?.phase,'listening');
  assert.equal(f.model().length,2);
  assert.deepEqual(f.errors,[]);
 }
});

test('看屏执行中改口先打断，旧结果不能覆盖新口述，停止后迟到回复不会生效',async()=>{
 for(const streaming of [true,false]){
  const old=deferred(),cancel=deferred(),next=deferred();
  const f=fixture(streaming,input=>{
   if(input.action==='draft')return input.sequence===1?old.promise:next.promise;
   if(input.action==='interrupt')return cancel.promise;
  },true);
  f.frames(20);f.pause();await flush();
  assert.equal(f.last()?.phase,'acting');
  f.speak(15);await flush();
  assert.deepEqual(f.model().at(-1),{action:'hold',sequence:1});
  old.resolve(answer('过期结果'));f.pause();await flush();
  assert.deepEqual(f.model().map(r=>r.action),['draft','hold','interrupt']);
  cancel.resolve({ok:true});await flush();
  assert.deepEqual(f.model().at(-1),{action:'draft',sequence:2,question:text});
  f.control.abort();
  next.resolve(answer('尚未确认'));await flush();
  assert.equal(f.states.some(s=>s.answer),false);
  assert.deepEqual(f.model().map(r=>r.action),['draft','hold','interrupt','draft']);
  assert.deepEqual(f.errors,[]);
 }
});

test('看屏模型异常仅结束本轮，不重发、不接受失败上下文，下一句使用新序号',async()=>{
 for(const streaming of [true,false])for(const issue of ['protocol','provider']){
  let question='点击蓝色按钮';
  const f=fixture(streaming,input=>{
   if(input.action==='draft'&&input.sequence===1)return Promise.reject(Error('assist_control_'+issue));
   if(input.action==='audio'&&['finish','transcribe'].includes(input.packet.action))return Promise.resolve({text:question});
  },true);
  f.frames(12);f.pause();await flush();
  assert.deepEqual(f.last(),{phase:'unanswered',text:question,issue});
  f.pause();await flush();
  assert.deepEqual(f.model(),[{action:'draft',sequence:1,question}]);
  question='窗口里有哪些图形';
  f.frames(12);f.pause();await flush();
  assert.deepEqual(f.model().slice(1),[{action:'draft',sequence:2,question},{action:'accept',sequence:2}]);
  assert.equal(f.last()?.phase,'ready');assert.equal(f.last()?.answer?.draft,question);
  assert.deepEqual(f.errors,[]);
 }
});

test('已核对的步骤只用作本轮提示，打断后过期，不送入下一轮回答',async()=>{
 for(const streaming of [true,false]){
  const pending=deferred();
  const result={ok:true,partial:{verifiedSteps:2,issue:'protocol'} as const};
  const f=fixture(streaming,input=>input.action==='draft'?
   input.sequence===1?Promise.resolve(result):input.sequence===2?pending.promise:undefined:undefined,true);
  f.frames(12);f.pause();await flush();
  assert.deepEqual(f.last(),{phase:'unanswered',text,...result.partial});
  f.frames(12);f.pause();await flush();
  f.interrupt();f.frames(12);f.pause();await flush();
  pending.resolve(result);await flush();
  assert.deepEqual(f.model().map(c=>c.action),['draft','draft','interrupt','draft','accept']);
  assert.equal(f.last()?.phase,'ready');assert.equal(f.last()?.verifiedSteps,undefined);
  assert.equal(f.states.filter(s=>s.verifiedSteps).length,1);
  assert.deepEqual(f.errors,[]);
 }
});

test('无效的已核对步数、矛盾结果和普通语音不能产生执行回执',async()=>{
 const partial:PartialControlResult={verifiedSteps:1,issue:'provider'};
 const valid={ok:true,partial};
 for(const [screen,result] of [[false,valid],[true,{...valid,...answer(text)}],[true,{ok:false,partial}],
  ...[0,1.5,controlStepLimit].map(verifiedSteps=>[true,{ok:true,partial:{...partial,verifiedSteps}}] as const)] as const){
  const f=fixture(false,input=>input.action==='draft'?Promise.resolve(result):undefined,screen);
  f.frames(12);f.pause();await flush();
  assert.equal(f.errors.length,1);
  assert.deepEqual(f.model().map(c=>c.action),['draft']);
  assert.ok(!f.states.some(s=>s.verifiedSteps));
 }
});

test('未确认动作、其他错误及普通语音失败仍立即停止，已打断轮次的迟到错误无效',async()=>{
 for(const [screen,code] of [[true,'assist_effect_unknown'],[true,'assist_control_provider_extra'],
  [true,'assist_model'],[false,'assist_control_protocol'],[false,'assist_control_provider']] as const){
  const f=fixture(false,input=>input.action==='draft'?Promise.reject(Error(code)):undefined,screen);
  f.frames(12);f.pause();await flush();f.frames(12);f.pause();await flush();
  assert.equal(f.errors.length,1);
  assert.equal(f.audio().length,1);assert.equal(f.model().length,1);
  assert.ok(!f.states.some(state=>state.phase==='unanswered'));
 }
 let reject!:(error:Error)=>void;
 const f=fixture(false,input=>input.action==='draft'&&input.sequence===1?new Promise((_,fail)=>{reject=fail;}):undefined,true);
 f.frames(12);f.pause();await flush();
 f.interrupt();f.frames(12);f.pause();await flush();
 reject(Error('assist_control_protocol'));await flush();
 assert.equal(f.last()?.phase,'ready');assert.deepEqual(f.errors,[]);
});

test('看屏执行时短促声音不撤销动作，持续改口和手动打断仍会立即中止旧轮次',async()=>{
 for(const streaming of [true,false]){
  for(const manual of [false,true]){
   const old=deferred();
   const f=fixture(streaming,input=>input.action==='draft'&&input.sequence===1?old.promise:undefined,true);
   f.frames(22);f.pause();await flush();
   assert.equal(f.last()?.phase,'acting');
   f.frames(7);f.frames(15,0);await flush();
   assert.deepEqual(f.model().map(i=>i.action),['draft']);
   assert.equal(f.last()?.phase,'acting');
   if(manual)f.interrupt();
   else f.speak(9);
   await flush();
   assert.deepEqual(f.model().map(i=>i.action),['draft',manual?'interrupt':'hold']);
   old.resolve(answer('迟到的结果'));await flush();
   assert.equal(f.last()?.phase,manual?'interrupted':'checking');
   f.control.abort();assert.deepEqual(f.errors,[]);
  }
 }
});

test('执行中持续噪声、恒定提示音和敲击不触发音频请求，短改口保留前导并仅撤销一次',async()=>{
 for(const streaming of [true,false]){
  const pending=deferred();
  const f=fixture(streaming,input=>input.action==='draft'&&input.sequence===1?pending.promise:undefined,true);
  f.speak(14);f.pause();await flush();
  assert.equal(f.last()?.phase,'acting');
  const requests=f.calls.length,held:Int16Array[]=[];
  let seed=1;
  const noise=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32-.5)*2400;
  for(let frame=0;frame<220;frame++){
   const pcm=Int16Array.from({length:320},(_,i)=>{
    const n=frame*320+i;
    if(frame<60)return noise();
    if(frame<120)return n%2700<320?noise():0;
    if(frame<170)return 2100*Math.sin(2*Math.PI*440*n/16000);
    return 900*Math.sin(2*Math.PI*60*n/16000);
   });
   held.push(pcm);f.receive(pcm);
  }
  f.frames(55,0);await flush();
  assert.equal(f.calls.length,requests);assert.equal(f.last()?.phase,'acting');
  assert.ok(held.every(frame=>frame.every(v=>v===0)));
  const initial=new Int16Array(320).fill(55);
  f.receive(initial);
  f.speak(6,450);await flush();
  assert.deepEqual(f.model().map(c=>c.action),['draft','hold']);
  f.pause();await flush();pending.resolve(answer('迟到结果'));await flush();
  assert.deepEqual(f.model().map(c=>c.action),['draft','hold','interrupt','draft','accept']);
  const packets=f.calls.slice(requests).flatMap(c=>c.action==='audio'?[c.packet]:[]);
  const audio=Buffer.concat(packets.flatMap(p=>'pcm' in p?[Buffer.from(p.pcm,'base64')]:
   p.action==='transcribe'?[Buffer.from(p.audioBase64,'base64').subarray(44)]:[]));
  // The WAV encoder maps positive floats to 32767; PCM packets keep the full value.
  assert.ok(audio.includes(Buffer.alloc(640,Buffer.from([streaming?55:54,0]))));
  assert.ok(initial.every(v=>v===0));assert.equal(f.last()?.phase,'ready');
  assert.deepEqual(f.errors,[]);
 }
});

test('上一句后的远处小声、衰减提示音和持续低频不能撤销操作，较轻的短改口仍能打断',async()=>{
 for(const streaming of [true,false]){
  const pending=deferred();
  const f=fixture(streaming,input=>input.action==='draft'&&input.sequence===1?pending.promise:undefined,true);
  f.speak(24,2800);f.pause();await flush();
  const requests=f.calls.length;
  f.speak(12,360);f.pause();
  for(const freq of [230,280,346,100]){
   for(let j=0;j<(freq===100?350:24);j++){
    f.receive(Int16Array.from({length:320},(_,i)=>{
     const n=320*j+i,phase=n*2*Math.PI/16000;
     if(freq===100)return 2200*(1+.3*Math.sin(phase*5))*Math.sin(phase*100);
     const mixed=freq===230?0:.9*Math.sin(phase*freq*1.5);
     return 5600*(Math.sin(phase*freq)+mixed)*Math.exp(-n/2200);
    }));
   }
   f.pause();
  }
  await flush();assert.equal(f.calls.length,requests);assert.equal(f.last()?.phase,'acting');
  f.speak(6,760);await flush();
  assert.deepEqual(f.model().map(c=>c.action),['draft','hold']);
  f.pause();pending.resolve(answer('过期结果'));await flush();
  assert.deepEqual(f.model().map(c=>c.action),['draft','hold','interrupt','draft','accept']);
  assert.deepEqual(f.errors,[]);
 }
});

test('最终转写仍在等待时抗噪，手动打断立即生效并擦除前导音频',async()=>{
 for(const streaming of [true,false]){
  const pending=deferred();
  const f=fixture(streaming,input=>input.action==='audio'&&
    ['finish','transcribe'].includes(input.packet.action)?pending.promise:undefined,true);
  f.speak(15);f.pause();await flush();
  const count=f.calls.length;
  f.frames(25,1400);
  const tentative=syllable(0);
  f.receive(tentative);await flush();
  assert.equal(f.calls.length,count);
  f.interrupt();await flush();
  assert.ok(tentative.every(v=>v===0));
  assert.equal(f.audio().at(-1)?.action,'cancel');
  pending.resolve({text:'已经被打断的口令'});await flush();
  assert.deepEqual(f.model(),[]);assert.deepEqual(f.errors,[]);
  assert.equal(f.last()?.phase,'interrupted');
 }
});

test('疑似插话先暂停，空转写只继续同一执行，不重发、重批或丢弃暂停期间抵达的回执',async()=>{
 for(const streaming of [true,false])for(const early of [true,false]){
  const old=deferred(),asr=deferred();
  let attempt=0;
  const f=fixture(streaming,input=>{
   if(input.action==='draft')return old.promise;
   if(input.action==='audio'&&['finish','transcribe'].includes(input.packet.action)&&++attempt===2)return asr.promise;
  },true);
  f.speak(14);f.pause();await flush();
  const original=f.last();
  f.speak(12);await flush();
  assert.equal(f.last()?.phase,'checking');
  assert.deepEqual(f.model().map(i=>i.action),['draft','hold']);
  f.pause();await flush();
  assert.deepEqual(f.calls.flatMap(i=>i.action==='audio'&&i.tentative?[i.packet.action]:[]),[streaming?'start':'transcribe']);
  if(early)old.resolve(answer('原来的回执'));
  await flush();assert.equal(f.last()?.phase,'checking');
  asr.resolve({ok:true,text:''});await flush();
  if(!early){
   assert.deepEqual(f.last(),original);
   old.resolve(answer('原来的回执'));await flush();
  }
  assert.deepEqual(f.model().map(i=>i.action),['draft','hold','accept']);
  assert.deepEqual(f.model().at(-1),{action:'accept',sequence:1});
  assert.equal(f.last()?.answer?.draft,'原来的回执');assert.deepEqual(f.errors,[]);
  f.control.abort();
 }
});

test('手动打断、关闭、转写错误均不得恢复已暂停动作，迟到结果不能进入下一轮',async()=>{
 for(const mode of ['manual','stop','failure'])for(const streaming of [true,false]){
  const old=deferred(),asr=deferred();
  let second=false;
  const f=fixture(streaming,input=>{
   if(input.action==='draft'&&input.sequence===1)return old.promise;
   if(input.action==='audio'&&second&&['finish','transcribe'].includes(input.packet.action))return asr.promise;
  },true);
  f.speak(12);f.pause();await flush();second=true;
  f.speak(12);f.pause();await flush();
  old.resolve(answer('过期'));await flush();
  if(mode==='manual')f.interrupt();
  if(mode==='stop')f.control.abort();
  if(mode==='failure')asr.reject(Error('voice_stream_closed'));
  else asr.resolve({ok:true,text:''});
  await flush();
  assert.equal(f.errors.length,mode==='failure'?1:0);
  assert.equal(f.states.some(s=>s.answer),false);
  assert.deepEqual(f.model().map(i=>i.action),mode==='manual'?['draft','hold','interrupt']:['draft','hold']);
  f.control.abort();
 }
});

test('连续空转写不能把背景音学成新的说话音量，真正的改口仍能立即暂停',async()=>{
 for(const streaming of [false,true]){
  const old=deferred();
  let segments=0;
  const f=fixture(streaming,input=>{
   if(input.action==='draft'&&input.sequence===1)return old.promise;
   if(input.action==='audio'&&['finish','transcribe'].includes(input.packet.action)){
    segments++;
    return Promise.resolve({text:segments===1?'原指令':segments===4?'停':''});
   }
  },true);
  f.speak(22,3200);f.pause();await flush();
  for(const level of [1600,2800]){
   f.speak(16,level);f.frames(33,310);await flush();
   assert.equal(f.last()?.phase,'acting');
   const count=f.calls.length;
   for(let i=0;i<10;i++){f.speak(14,370);f.pause();}
   await flush();assert.equal(f.calls.length,count);
  }
  f.speak(10,2100);await flush();assert.equal(f.last()?.phase,'checking');
  f.pause();await flush();
  old.resolve(answer('旧结果'));await flush();
  assert.equal(segments,4);assert.equal(f.last()?.answer?.draft,'停');
  assert.deepEqual(f.model().map(a=>a.action),['draft','hold','hold','hold','interrupt','draft','accept']);
  assert.deepEqual(f.errors,[]);f.control.abort();
 }
});

test('连续口令的句中弱音不能提前结束首段，短打断和普通会话仍及时收尾',async()=>{
 for(const streaming of [false,true]){
  const f=fixture(streaming,undefined,true);
  f.speak(55);f.frames(46,25);await flush();
  assert.deepEqual(f.model(),[]);
  assert.ok(!f.audio().some(p=>p.action==='finish'||p.action==='transcribe'));
  f.speak(28);f.frames(64,0);await flush();
  assert.deepEqual(f.model(),[]);
  f.frames(1,0);await flush();
  assert.deepEqual(f.model().map(o=>o.action),['draft','accept']);
  assert.equal(f.audio().filter(p=>p.action==='finish'||p.action==='transcribe').length,1);
  f.speak(10);f.frames(33,0);await flush();
  assert.equal(f.model().filter(o=>o.action==='draft').length,2);
  f.control.abort();
  const plain=fixture(streaming);
  plain.speak(55);plain.frames(33,0);await flush();
  assert.equal(plain.last()?.phase,'ready');plain.control.abort();
 }
});

test('长句里弱音不提高下一段的门限，持续弱背景也不能阻止收尾',async()=>{
 for(const streaming of [false,true]){
  const f=fixture(streaming,undefined,true);
  f.frames(26,350);f.frames(40,225);f.frames(10,310);f.frames(40,210);
  await flush();assert.deepEqual(f.model(),[]);
  f.frames(41,210);await flush();
  assert.deepEqual(f.model().map(o=>o.action),['draft','accept']);
  f.frames(120,210);await flush();
  assert.equal(f.audio().filter(p=>p.action==='finish'||p.action==='transcribe').length,1);
  assert.equal(f.last()?.phase,'ready');f.control.abort();
 }
});

test('上一轮等待时的持续噪声不压住答复后的第二句，恒定声音和敲击不会开始下一次录音',async()=>{
 for(const streaming of [false,true]){
  const first=deferred();
  const f=fixture(streaming,input=>input.action==='draft'&&input.sequence===1?first.promise:undefined,true);
  f.speak(28,2000);f.pause();await flush();
  const hum=(count:number)=>{
   for(let i=0;i<count;i++)f.receive(Int16Array.from({length:320},(_,j)=>490*Math.sin(2*Math.PI*200*j/16000)));
  };
  hum(95);await flush();
  assert.equal(f.last()?.phase,'acting');
  first.resolve(answer('第一次'));await flush();
  assert.equal(f.last()?.phase,'ready');
  const calls=f.calls.length;
  hum(40);f.frames(1,1800);hum(20);await flush();
  assert.equal(f.calls.length,calls);
  f.speak(17,1190);f.pause();await flush();
  assert.deepEqual(f.model().map(call=>call.action),['draft','accept','draft','accept']);
  assert.equal(f.audio().filter(p=>p.action==='finish'||p.action==='transcribe').length,2);
  assert.deepEqual(f.errors,[]);f.control.abort();
 }
});
