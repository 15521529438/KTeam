import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import sharp from 'sharp';
import {z} from 'zod';
import {VoiceFrames,voiceFrameFields,type CheckedPicture} from '../src/service/voice-frames.js';

const signal=new AbortController().signal;
const size={width:95,height:97};
const makeKey=()=>sharp({create:{width:96,height:98,channels:3,background:'black'}}).jpeg().toBuffer();
const png=()=>sharp({create:{width:32,height:32,channels:3,background:'red'}}).png().toBuffer();
const part=(base:string)=>({base,left:32,top:32,width:32,height:32,fullWidth:95,fullHeight:97});
const key=(frames:VoiceFrames,send:(f:CheckedPicture)=>Promise<boolean>)=>
 frames.deliver({size},Buffer.alloc(0),signal,send,makeKey);
const allow=async()=>true;

test('背压只证明仍持有同尺寸同链的基准，不推进局部深度，也不证明失败或已关闭的链',async()=>{
 const frames=new VoiceFrames(),pixels=await png();
 assert.equal(frames.retained({size}),undefined);
 const first=await key(frames,allow);
 assert.ok(first);
 const delta={tile:part(first)};
 assert.equal(frames.retained({size}),first);
 assert.equal(frames.retained({size:{...size,width:94}}),undefined);
 assert.equal(frames.retained({tile:part(randomUUID())}),undefined);
 assert.equal(frames.retained({tile:{...delta.tile,fullWidth:94}}),undefined);
 for(let i=0;i<6;i++)assert.equal(frames.retained(delta),first);
 const second=await frames.deliver(delta,pixels,signal,async()=>{
  assert.equal(frames.retained(delta),undefined);
  return true;
 });
 assert.ok(second&&second!==first);
 assert.equal(frames.retained(delta),undefined);
 assert.equal(await frames.deliver({tile:part(second)},pixels,signal,async()=>false),undefined);
 assert.equal(frames.retained({size}),undefined);
 assert.ok(await key(frames,allow));
 frames.close();
 assert.equal(frames.retained({size}),undefined);
});

test('局部画面要求同话段已接收的关键帧，限制尺寸、序列、重复、未知结果与恢复',async()=>{
 const frames=new VoiceFrames(),other=new VoiceFrames(),pixels=await png();
 const schema=z.strictObject(voiceFrameFields);
 const clip=randomUUID();
 for(const invalid of [{left:80},{top:-1},{width:5000},{base:'fake'},{left:1.5}]){
  assert.equal(schema.safeParse({clip,tile:{...part(randomUUID()),...invalid}}).success,false);
 }
 let used:Buffer|undefined;
 const first=await key(frames,async frame=>{used=frame.bytes;assert.equal(frame.media,'image/jpeg');assert.equal(frame.position,'全图');return true;});
 assert.ok(first&&used&&used.every(x=>x===0));
 const delta={tile:part(first)};
 assert.equal(await other.deliver(delta,pixels,signal,allow),undefined);
 assert.equal(await frames.deliver({...delta,size},pixels,signal,allow),undefined);
 const second=await frames.deliver(delta,pixels,signal,async f=>{
  assert.equal(f.media,'image/png');assert.match(f.position,/32,32/);return true;
 });
 assert.ok(second&&second!==first);
 assert.equal(await frames.deliver(delta,pixels,signal,allow),undefined);
 assert.equal(await frames.deliver({tile:part(second)},pixels,signal,async()=>false),undefined);
 assert.equal(await frames.deliver({tile:part(second)},pixels,signal,allow),undefined);
 const third=await key(frames,allow);
 assert.ok(third);
 assert.equal(await frames.deliver({tile:{...part(third),width:33}},pixels,signal,allow),undefined);
 let id=await key(frames,allow);
 assert.ok(id);
 for(let i=0;i<4;i++){
  id=await frames.deliver({tile:part(id)},pixels,signal,allow);assert.ok(id);
 }
 assert.equal(await frames.deliver({tile:part(id)},pixels,signal,allow),undefined);
 assert.ok(await key(frames,allow));
});

test('在途帧禁止并发，窗口关闭、旧回执或取消后不能建立新基准',async()=>{
 const frames=new VoiceFrames();
 let finish!:(ok:boolean)=>void,notify!:()=>void;
 const pending=new Promise<boolean>(r=>finish=r),sent=new Promise<void>(r=>notify=r);
 const result=key(frames,()=>{notify();return pending;});
 await sent;
 assert.equal(await key(frames,allow),undefined);
 frames.close();finish(true);
 assert.equal(await result,undefined);
 assert.equal(await key(frames,allow),undefined);
 assert.equal(await new VoiceFrames().deliver({size},Buffer.alloc(0),AbortSignal.abort(),allow,makeKey),undefined);
});

test('多区域图严格校验原图坐标、顺序及拼图尺寸，不接受跨话段、重叠或重复基准',async()=>{
 const frames=new VoiceFrames(),other=new VoiceFrames(),schema=z.strictObject(voiceFrameFields);
 const clip=randomUUID(),first=await key(frames,allow);
 assert.ok(first);
 const a={left:0,top:0,width:32,height:21},b={left:72,top:75,width:23,height:22};
 const delta={...part(first),left:0,top:0,width:32,height:47,regions:[a,b]};
 assert.equal(schema.safeParse({clip,tile:delta}).success,true);
 for(const invalid of [{left:1},{top:1},{width:31},{height:48},{regions:[a]},{regions:[a,b,b,b,b]},
  {regions:[a,{...b,left:73}]},{regions:[a,{...b,top:76}]},{regions:[a,{...b,left:28,top:20}]},
  {regions:[b,a]},{regions:[a,{...b,tag:'unknown'}]},{regions:[a,b],fullWidth:50,fullHeight:50}]){
  const tile={...delta,...invalid};
  assert.equal(schema.safeParse({clip,tile}).success,false);
  assert.equal(frames.retained({tile}),undefined);
 }
 const packet=await sharp({create:{width:32,height:47,channels:3,background:'gray'}}).png().toBuffer();
 assert.equal(await other.deliver({tile:delta},packet,signal,allow),undefined);
 const second=await frames.deliver({tile:delta},packet,signal,async f=>{
  assert.equal(f.media,'image/png');
  assert.match(f.position,/拼图.*非实际布局.*\(0,0\) 32×21.*\(72,75\) 23×22/);
  return true;
 });
 assert.ok(second&&second!==first);
 assert.equal(await frames.deliver({tile:delta},packet,signal,allow),undefined);
 assert.equal(await frames.deliver({tile:{...delta,base:second}},await png(),signal,allow),undefined);
 assert.equal(frames.retained({size}),undefined);
 const third=await key(frames,allow);
 assert.ok(third);
 assert.equal(await frames.deliver({tile:{...delta,base:third}},packet,signal,async()=>false),undefined);
 assert.equal(frames.retained({size}),undefined);
 assert.ok(await key(frames,allow));
});
