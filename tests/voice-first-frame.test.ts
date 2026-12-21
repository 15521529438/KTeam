import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {ControlStream} from '../desktop/assist-capture.js';
import {WindowStream} from '../desktop/assist-stream.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {voiceSurface} from '../desktop/voice-controls.js';

const signal=new AbortController().signal;
const ref={pid:12,window:3,bundle:'example.test',stamp:'fixture',app:'应用',x:0,y:0,width:600,height:400};
const title='窗口';

test('仅首个耗尽预算的分节定位可在同窗同帧补读一次，取消和权限变化不得重试',async t=>{
 let now=0;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['ready','fast','miss','paint','blur','denied','title','cancel','lost']){
  const cancel=new AbortController();
  const target={label:'概览',x:10,y:50,w:60,h:20,expanded:false};
  let reads=0,checks=0;
  class Pipe extends WindowStream{
   override async check(){
    const again=checks++>0;
    if(again&&mode==='cancel')cancel.abort();
    return {title:again&&mode==='title'?'其他':title,document:undefined,revision:again&&mode==='paint'?'2':'1',
     frontmost:!again||mode!=='blur',...(!again||mode!=='denied'?{webReader:true as const}:{})};
   }
   override async pinSection(row:typeof target){
    assert.deepEqual(row,target);
    reads++;
    now+=mode==='fast'?20:125;
    if(mode==='lost')throw Error('assist_stream_unavailable');
    return reads===2&&mode==='ready';
   }
   override async prove():Promise<boolean>{return assert.fail('定位不能认领操作结果');}
  }
  const stream=new ControlStream(ref,()=>new Pipe('/unused',ref));
  try{
   await stream.check(cancel.signal,title);
   const read=()=>stream.pinSection(target,cancel.signal,'1');
   if(mode==='cancel'||mode==='title')await assert.rejects(read(),mode==='cancel'?/assist_cancelled/:/assist_changed/);
   else assert.equal(await read(),mode==='ready');
   const repeated=mode==='ready'||mode==='miss';
   assert.equal(reads,repeated?2:1,mode);
   assert.equal(checks,['fast','lost'].includes(mode)?1:2,mode);
   if(repeated){
    assert.equal(await read(),false);
    assert.equal(reads,3);
   }
  }finally{stream.close();}
 }
});

function fixture(startupLost=false,fallbackDocument?:string){
 const events:string[]=[];
 let opened=0,broken=true,changed=false,nextTitle=title,document:string|undefined;
 class Pipe extends WindowStream{
  override async check(){
   events.push('check');
   if(startupLost&&opened===1)throw Error('assist_stream_unavailable');
   if(changed)throw Error('assist_changed');
   return {title:nextTitle,document,revision:'1'};
  }
  override async prewarmVideo(){events.push('prepare');return true;}
  override async frame(){
   events.push('frame');
   if(broken)throw Error('assist_stream_unavailable');
   return {png:Buffer.from('fresh'),width:1,height:1,revision:'1'};
  }
  override close(){events.push('close');}
 }
 const stream=new ControlStream({...ref},()=>{
  events.push('open');opened++;
  return new Pipe('/unused',ref);
 },async()=>{events.push('verify');return {...ref,document:fallbackDocument};});
 return {stream,events,get opened(){return opened;},recover(){broken=false;},
  change(){changed=true;},rename(){nextTitle+='2';},document(){document='different';}};
}

test('实时帧在审查期间版本已变化时不能用作规划预读，转写直接触发一次受保护的新观察',async()=>{
 for(const mode of ['fresh','moving','denied','changed']){
  const f=fixture(),frames:Buffer[]=[],checks:string[]=[];
  const version=f.stream.evidence('1',mode==='fresh'?'1':'2');
  assert.equal(version,mode==='fresh'?f.stream.evidence('1'):undefined);
  const computer=new VoiceComputer({
   async controlList(){return [{id:randomUUID(),app:ref.app,label:title,frontmost:true}];},
   async checkControl(_id,_signal,revision){checks.push(revision!);return true;},
   async observe(){
    const i=frames.length;
    if(i===2&&mode==='denied')throw Error('assist_permission');
    const png=Buffer.from('view'+i);
    frames.push(png);
    const {surface}=voiceSurface(ref.app,i===2&&mode==='changed'?'新窗口':title,ref,[],png);
    return {app:ref.app,frame:{png,width:1,height:1},surface,native:true,capturedAt:performance.now(),revision:version};
   },
   async perform(){assert.fail('不能派发');},close(){}
  });
  try{
   await computer.preview();
   computer.prefetch();
   await tick();
   computer.prepareTurn(()=>true,true);
   await tick();
   const plans:string[]=[];
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){assert.fail();},
    async request(payload){
     plans.push(Buffer.from(String(payload.png),'base64').toString());
     return {action:'answer',text:'已查看'};
    }
   });
   if(mode==='denied'||mode==='changed')await assert.rejects(run,mode==='denied'?/assist_permission/:/assist_changed/);
   else await run;
   assert.deepEqual(plans,mode==='fresh'?['view1']:mode==='moving'?['view2']:[]);
   assert.deepEqual(checks,mode==='fresh'?[version,version]:[]);
   assert.ok(frames.every(buf=>buf.every(v=>!v)));
  }finally{computer.close();f.stream.close();}
 }
});

test('失效首帧不能抢占在途刷新，刷新完成后须独立核对最新授权',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const denied of [false,true]){
  const frames:Buffer[]=[],checks:(string|undefined)[]=[];
  let release!:()=>void;
  const computer=new VoiceComputer({
   async controlList(){return [{id:randomUUID(),app:ref.app,label:title,frontmost:true}];},
   async observe(_id,signal){
    const i=frames.length;
    const png=Buffer.from('view'+i);
    frames.push(png);
    if(i===2)await new Promise<void>(resolve=>{release=resolve;});
    signal.throwIfAborted();
    const {surface}=voiceSurface(ref.app,title,ref,[],png);
    return {app:ref.app,frame:{png,width:1,height:1},surface,native:true,capturedAt:now,revision:i===1?undefined:String(i)};
   },
   async checkControl(_id,_signal,revision){
    checks.push(revision);
    if(checks.length===1){release();await tick();}
    if(denied&&revision==='2')throw Error('assist_permission');
    return true;
   },
   async perform(){assert.fail();},close(){}
  });
  try{
   await computer.preview();
   computer.setVideoSink(()=>{});
   computer.prefetch(undefined,false,true);
   await tick();
   now+=200;
   computer.prefetch(undefined,false,true);
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){assert.fail();},
    async request(payload){
     assert.ok(!denied);
     assert.equal(Buffer.from(String(payload.png),'base64').toString(),'view2');
     return {action:'answer',text:'已查看'};
    }
   });
   if(denied)await assert.rejects(run,/assist_permission/);
   else await run;
   assert.deepEqual(checks,[undefined,'2']);
   assert.equal(frames.length,3);
   assert.ok(frames.every(buf=>buf.every(v=>!v)));
  }finally{computer.close();}
 }
});

test('首帧丢失后仅同段新读可重开一次，重新检查窗口与编码器，代际相同也不能认领旧图',async()=>{
 for(const mode of ['recover','repeat']){
  const f=fixture(),clip=Symbol();
  const before=f.stream.evidence((await f.stream.check(signal)).revision);
  assert.ok(before);
  assert.equal(await f.stream.frame(title,signal,true),undefined);
  assert.equal(f.stream.evidence('1'),undefined);
  assert.equal(f.stream.deferFirstVideo(clip,title),true);
  assert.equal(f.stream.deferFirstVideo(clip,title),false);
  assert.equal(f.opened,1);
  if(mode==='recover')f.recover();
  await f.stream.renewFirstVideo(clip,title,signal);
  assert.notEqual(f.stream.evidence('1'),before);
  const next=await f.stream.frame(title,signal,true);
  assert.equal(next?.png.toString(),mode==='recover'?'fresh':undefined);
  assert.deepEqual(f.events.slice(0,10),['open','check','prepare','frame','close','verify','open','check','prepare','frame']);
  assert.equal(f.stream.deferFirstVideo(clip,title),false);
  await f.stream.renewFirstVideo(clip,title,signal);
  assert.equal(f.opened,2);
  f.stream.close();
 }
});

test('首次检查还没取得标题就断开，须同时核对原选窗预览与原文档，再用新通道重验标题',async()=>{
 for(const mode of ['same','noPreview','wrongPreview','document','renamed']){
  const f=fixture(true,mode==='document'?'new':undefined),clip=Symbol();
  assert.equal((await f.stream.check(signal)).title,undefined);
  const preview=mode==='noPreview'?undefined:{expected:'preview',observed:mode==='wrongPreview'?'another':'preview'};
  assert.equal(f.stream.deferFirstVideo(clip,title,preview),mode==='same'||mode==='renamed',mode);
  if(mode==='renamed')f.rename();
  const next=f.stream.renewFirstVideo(clip,title,signal);
  if(mode==='renamed')await assert.rejects(next,/assist_changed/);
  else await next;
  assert.equal(f.opened,mode==='same'||mode==='renamed'?2:1);
  assert.equal(f.stream.boundTitle,mode==='same'?title:undefined);
  assert.equal(f.events.includes('frame'),false);
  f.stream.close();
 }
});

test('未绑定、已派发、已供帧、取消、过期、换段和关闭均禁止恢复，重开时标题或文档变化拒绝采样',async t=>{
 let now=20;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['unbound','delivered','sent','cancel','late','new','closed','renamed','document','changed']){
  const f=fixture(),clip=Symbol();
  if(mode!=='unbound')await f.stream.check(signal);
  if(mode==='delivered')f.stream.endStartup();
  if(mode==='sent')f.stream.dispatched('1',true);
  if(mode==='changed'){
   f.change();
   await assert.rejects(f.stream.check(signal),/assist_changed/);
  }else await f.stream.frame(title,signal,true);
  if(['unbound','delivered','sent','changed'].includes(mode)){
   assert.equal(f.stream.deferFirstVideo(clip,title),false);
   continue;
  }
  assert.equal(f.stream.deferFirstVideo(clip,title),true);
  if(mode==='late')now+=1350;
  if(mode==='closed')f.stream.close();
  if(mode==='renamed')f.rename();
  if(mode==='document')f.document();
  const result=f.stream.renewFirstVideo(mode==='new'?Symbol():clip,title,mode==='cancel'?AbortSignal.abort():signal);
  if(mode==='cancel')await assert.rejects(result,/assist_cancelled/);
  else if(mode==='renamed'||mode==='document')await assert.rejects(result,/assist_changed/);
  else await result;
  await f.stream.renewFirstVideo(clip,title,signal);
  assert.equal(f.opened,mode==='renamed'||mode==='document'?2:1,mode);
  assert.equal(f.events.filter(event=>event==='frame').length,1);
 }
});

test('首个实时片段到达时合并在途热读，只追加一次新观察，遵守采样间隔和取消',async t=>{
 let now=10;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['live','early','busy','stopped','interrupted','superseded','changed','unsafe']){
  let ready=false,finish!:()=>void,expired:(()=>void)|undefined;
  const frames:Buffer[]=[];
  const sink=Object.assign(()=>{}, {ready:()=>ready});
  const computer=new VoiceComputer({
   async controlList(){return [{id:randomUUID(),app:ref.app,label:title,frontmost:true}];},
   startControl(){},async checkControl(){return true;},setVideoSink(_sink,stop){expired=stop;},
   async observe(_window,_signal,_settle,_prefetch,_prior,expected){
    const index=frames.length;
    const png=Buffer.from('sample'+index);
    frames.push(png);
    if(index===1){
     await new Promise<void>(resolve=>{finish=resolve;});
     if(mode==='unsafe')throw Error('assist_capture_sensitive');
    }
    const {surface}=voiceSurface(ref.app,index===1&&mode==='changed'?'其他':title,ref,[],png);
    if(index===2)assert.equal(expected,surface.identity);
    return {app:ref.app,surface,native:true,capturedAt:now,revision:String(index),frame:{png,width:1,height:1}};
   },
   async perform(){assert.fail('禁止操作');},close(){}
  });
  await computer.preview();
  computer.setVideoSink(sink);
  computer.startControl();
  computer.prefetch(undefined,false,true);
  ready=true;
  computer.prefetch(undefined,false,true);
  computer.prefetch(undefined,false,true);
  assert.equal(frames.length,2);
  if(mode==='stopped')computer.setVideoSink();
  if(mode==='interrupted')computer.interrupt();
  if(mode==='busy')ready=false;
  if(mode==='superseded'){
   const old=expired;
   computer.setVideoSink(sink);
   old?.();
   assert.ok(expired);
  }
  now+=mode==='early'?149:150;
  finish();
  await tick();
  assert.equal(frames.length,mode==='live'?3:2,mode);
  computer.close();
  await tick();
  assert.ok(frames.filter((_,i)=>mode!=='unsafe'||i!==1).every(png=>png.every(value=>value===0)));
 }
});
