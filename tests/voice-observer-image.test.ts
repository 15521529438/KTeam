import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import type {CheckedPicture} from '../src/service/voice-frames.js';
import {VoiceObserver} from '../src/service/voice-observer.js';

async function picture(width:number,height:number,media:CheckedPicture['media']='image/jpeg'):Promise<CheckedPicture>{
 const source=sharp({create:{width,height,channels:3,background:'orange'}});
 const bytes=await (media==='image/jpeg'?source.jpeg():source.png()).toBuffer();
 return {bytes,media,position:'原图坐标'};
}
function observer(prepare:ConstructorParameters<typeof VoiceObserver>[0]['prepare'],signal=new AbortController().signal){
 return new VoiceObserver({root:'',start:0,modelId:'fixture',fingerprint:'fixture',signal,prepare,
  admit:async()=>assert.fail('未通过预处理的图像不得发起请求')});
}

test('只读布局摘要等比缩小横竖整帧，保留原图和原始坐标，准备完成即擦除临时图',async()=>{
 for(const [w,h,width,height] of [[1152,720,320,200],[720,1152,200,320],[768,480,320,200],[768,768,320,320],[640,512,320,256],[384,640,192,320]] as const){
  const frame=await picture(w,h);
  const original=Buffer.from(frame.bytes);
  let overview:Buffer|undefined;
  const live=observer(async(bytes,mime)=>{
   overview=bytes;
   assert.notEqual(bytes,frame.bytes);
   const meta=await sharp(bytes).metadata();
   assert.deepEqual([meta.format,meta.width,meta.height,mime],['jpeg',width,height,frame.media]);
   live.finish();
   return {image:{},resized:false};
  });
  assert.equal(await live.enqueue(frame),false);
  assert.ok(overview&&overview.every(x=>x===0));
  assert.deepEqual(frame.bytes,original);
  assert.equal(frame.position,'原图坐标');
  assert.equal(live.ready,false);
 }
});

test('边界整帧、小图和大尺寸 PNG 局部不放大、不重编码，不改变调用方的字节',async()=>{
 for(const frame of [await picture(320,256),await picture(192,320),await picture(86,124),await picture(896,240,'image/png')]){
  const original=Buffer.from(frame.bytes);
  let calls=0;
  const live=observer(async(bytes,mime)=>{
   calls++;
   assert.equal(bytes,frame.bytes);
   assert.equal(mime,frame.media);
   return {image:{},resized:true};
  });
  assert.equal(await live.enqueue(frame),false);
  assert.equal(calls,1);
  assert.deepEqual(frame.bytes,original);
  assert.equal(live.ready,true);
 }
});

test('中止、关闭和异常均擦除临时整帧，异常后可重新准备，新请求仍受尺寸和格式限制',async()=>{
 const frame=await picture(1152,720);
 const original=Buffer.from(frame.bytes);
 for(const mode of ['abort','close','throw']){
  const controller=new AbortController();
  let overview:Buffer|undefined;
  const live=observer(async bytes=>{
   overview=bytes;
   if(mode==='throw')throw Error('prepare_failed');
   if(mode==='close')live.close();else controller.abort();
   return {image:{},resized:false};
  },controller.signal);
  if(mode==='throw')await assert.rejects(live.enqueue(frame),/prepare_failed/);
  else assert.equal(await live.enqueue(frame),false);
  assert.ok(overview&&overview.every(x=>x===0));
  assert.deepEqual(frame.bytes,original);
  assert.equal(live.ready,mode==='throw');
  if(mode==='throw'){
   assert.equal(await live.enqueue(await picture(1154,240)),false);
   assert.equal(await live.enqueue({...await picture(64,64,'image/png'),media:'image/jpeg'}),false);
   await assert.rejects(live.enqueue({...frame,bytes:Buffer.from('invalid')}));
   assert.equal(live.ready,true);
  }else assert.equal(await live.enqueue(frame),false);
 }
});
