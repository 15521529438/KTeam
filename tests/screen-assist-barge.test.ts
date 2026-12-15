import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {build} from 'esbuild';
import type {AssistRequest,AssistView} from '../src/protocol/screen-assist.js';

const bundle=await build({entryPoints:['desktop/renderer/src/screen-assist-barge.ts'],
 bundle:true,platform:'browser',format:'esm',write:false,jsx:'automatic',define:{window:'{"kteam":{}}'}});
const {liveTurns}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0]!.contents).toString('base64'));
const reply=(revision:number,suggestion?:string):AssistView=>({ok:true,assistId:'test',revision,
 ...(suggestion?{answer:{suggestion,draft:'',tradeoff:''}}:{})});

function setup(){
 const controller=new AbortController();
 const sent:AssistRequest[]=[],seen:AssistView[]=[],errors:unknown[]=[];
 const requests:{resolve:(result:AssistView)=>void;reject:(error:unknown)=>void}[]=[];
 const turns:{receive:(frame:Int16Array)=>void;interrupt:()=>void}=liveTurns({
  signal:controller.signal,assistId:'test',revision:2,
  request(input:AssistRequest){
   sent.push(input);return new Promise<AssistView>((resolve,reject)=>requests.push({resolve,reject}));
  },
  status:()=>{},apply:(view:AssistView)=>seen.push(view),
  fail(error:unknown){errors.push(error);controller.abort();}
 });
 function feed(value:number,count:number){
  const frames=Array.from({length:count},()=>new Int16Array(320).fill(value));
  frames.forEach(turns.receive);return frames;
 }
 const say=(value:number)=>{const speech=feed(value,10);feed(0,38);return speech;};
 const actions=()=>sent.map(input=>input.action);
 const answers=()=>seen.flatMap(item=>item.answer?[item.answer.suggestion]:[]);
 const audio=(index:number)=>{
  const input=sent[index]!;
  assert.equal(input.action,'liveAsk');
  return Buffer.from(input.audioBase64,'base64').subarray(44);
 };
 async function waiting(){
  say(1600);assert.deepEqual(actions(),['liveFrame']);
  requests[0]!.resolve(reply(3));await setImmediate();
  assert.deepEqual(actions(),['liveFrame','liveAsk']);
 }
 return {feed,say,actions,answers,errors,sent,requests,waiting,audio,interrupt:turns.interrupt,stop:()=>controller.abort()};
}

test('等待答复时单次噪声不打断，改口保留句首并等取消确认，迟到旧结果无效',async()=>{
 const f=setup();await f.waiting();
 f.feed(8000,1);f.feed(0,25);
 assert.deepEqual(f.actions(),['liveFrame','liveAsk']);
 const corrected=f.say(3200);
 f.interrupt(); // The new sentence is still local. Discard it and keep the same cancellation in flight.
 assert.ok(corrected.every(frame=>frame.every(x=>x===0)));
 f.say(-4800);
 await setImmediate();
 assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt']);
 assert.deepEqual(f.sent[2],{action:'interrupt',assistId:'test',expectedRevision:3});
 f.requests[2]!.resolve(reply(4));await setImmediate();
 assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt','liveAsk']);
 const sent=f.sent[3]!;
 assert.equal(sent.action,'liveAsk');assert.equal(sent.expectedRevision,4);
 const audio=f.audio(3);
 assert.equal(audio.length,48*320*2);
 assert.equal(audio.readInt16LE(0),-4800);
 assert.equal(audio.readInt16LE(320*9*2),-4800);
 f.requests[3]!.resolve(reply(5,'新建议'));await setImmediate();
 f.requests[1]!.resolve(reply(4,'旧建议'));await setImmediate();
 assert.deepEqual(f.answers(),['新建议']);assert.deepEqual(f.errors,[]);
 f.stop();
});

test('说话触发打断时保留语音开头和结尾，旧请求先返回也不再展示',async()=>{
 const f=setup();await f.waiting();
 f.feed(-2200,4);assert.deepEqual(f.actions(),['liveFrame','liveAsk']);
 f.feed(-3200,1);assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt']);
 f.requests[1]!.resolve(reply(4,'旧建议'));await setImmediate();
 assert.deepEqual(f.answers(),[]);
 f.feed(-4200,5);f.feed(0,38);
 f.requests[2]!.resolve(reply(4));await setImmediate();
 const audio=f.audio(3);
 assert.equal(audio.readInt16LE(0),-2200);
 assert.equal(audio.readInt16LE(320*4*2),-3200);
 assert.equal(audio.readInt16LE(320*9*2),-4200);
 f.requests[3]!.resolve(reply(5,'只核对一期'));await setImmediate();
 assert.deepEqual(f.answers(),['只核对一期']);assert.deepEqual(f.errors,[]);f.stop();
});

test('手动连续点击只打断一次，旧请求迟到的错误不影响新提问',async()=>{
 const f=setup();await f.waiting();
 f.interrupt();f.interrupt();
 f.say(-2200);
 assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt']);
 f.requests[1]!.reject(Error('assist_cancelled'));
 f.requests[2]!.resolve(reply(5));await setImmediate();
 const sent=f.sent[3]!;
 assert.equal(sent.action,'liveAsk');
 assert.equal(sent.expectedRevision,5);
 assert.equal(f.audio(3).readInt16LE(0),-2200);
 f.requests[3]!.resolve(reply(6,'核实后处理'));await setImmediate();
 assert.deepEqual(f.answers(),['核实后处理']);assert.deepEqual(f.errors,[]);f.stop();
});

test('取景尚未完成时只撤回本机录音，既不重复取景也不打断未派发的请求',async()=>{
 const f=setup(),original=f.say(2100);
 f.say(-3700);
 assert.deepEqual(f.actions(),['liveFrame']);
 assert.ok(original.every(frame=>frame.every(x=>x===0)));
 f.requests[0]!.resolve(reply(2));await setImmediate();
 assert.deepEqual(f.actions(),['liveFrame','liveAsk']);assert.equal(f.audio(1).readInt16LE(0),-3700);
 f.stop();f.requests[1]!.resolve(reply(3,'不应显示'));await setImmediate();
 assert.deepEqual(f.answers(),[]);assert.deepEqual(f.errors,[]);
});

test('停止、未授权或版本不匹配时清空缓存的改口，不能继续派发',async()=>{
 for(const outcome of ['stop','rejected','other','stale']){
  const f=setup();await f.waiting();
  const corrected=f.say(3200);
  if(outcome==='stop'){f.stop();f.requests[2]!.resolve(reply(4));}
  if(outcome==='rejected')f.requests[2]!.reject(Error('assist_changed'));
  if(outcome==='other')f.requests[2]!.resolve({...reply(4),assistId:'other'});
  if(outcome==='stale')f.requests[2]!.resolve(reply(3));
  await setImmediate();
  f.requests[1]!.resolve(reply(4,'不应显示'));f.say(6400);await setImmediate();
  assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt']);
  assert.ok(corrected.every(frame=>frame.every(x=>x===0)));
  assert.deepEqual(f.answers(),[]);assert.equal(f.errors.length,outcome==='stop'?0:1);
 }
});

test('连续长句每段最多五秒，不把持续语音误当成改口',async()=>{
 const f=setup();f.feed(2200,250);
 f.requests[0]!.resolve(reply(2));await setImmediate();
 f.feed(2200,25);
 assert.deepEqual(f.actions(),['liveFrame','liveAsk']);
 assert.equal(f.audio(1).length,16000*2*5);
 f.feed(0,38);f.say(3200);
 assert.deepEqual(f.actions(),['liveFrame','liveAsk','interrupt']);
 f.stop();
});
