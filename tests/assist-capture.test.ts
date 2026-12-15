import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {createAssistCapture,redactAssistFrame} from '../desktop/assist-capture.js';

const full={x:0,y:0,w:1,h:1};
async function picture(){
 const size={width:10,height:10};
 const png=await sharp({create:{...size,channels:4,background:{r:220,g:30,b:15,alpha:1}}})
  .withMetadata({density:144}).png().toBuffer();
 return {...size,png};
}

test('窗口协作只保留选区完整像素，遮挡覆盖边缘且去除透明通道、元数据',async()=>{
 const source=await picture(),prior=Buffer.from(source.png);
 const crop={x:.11,y:.11,w:.78,h:.78};
 const result=await redactAssistFrame(source,{crop,masks:[{x:.31,y:.31,w:.1,h:.1},{x:0,y:0,w:.1,h:1}]});
 assert.deepEqual(source.png,prior);
 assert.equal(result.width,6);assert.equal(result.height,6);
 const image=sharp(result.png),meta=await image.metadata(),pixels=await image.raw().toBuffer();
 assert.equal(meta.hasAlpha,false);assert.equal(meta.exif,undefined);assert.equal(meta.icc,undefined);
 assert.equal(meta.width,6);assert.equal(meta.height,6);
 for(let y=0;y<6;y++)for(let x=0;x<6;x++){
  const black=x>=1&&x<=2&&y>=1&&y<=2;
  const start=(y*6+x)*3;
  assert.equal(pixels.subarray(start,start+3).every(b=>b===0),black);
 }
 const repeated=await redactAssistFrame(result,{masks:[full]});
 assert.ok((await sharp(repeated.png).raw().toBuffer()).every(value=>value===0));
});

test('无效裁剪、虚假尺寸、过大或损坏的图像一律拒绝，不以原图替代',async()=>{
 const input=await picture();
 for(const box of [{...full,w:0},{...full,w:.01},{...full,x:-.01},{...full,y:.1},{...full,h:NaN},{...full,x:Infinity}]){
  await assert.rejects(redactAssistFrame(input,{crop:box}),/assist_invalid/);
 }
 await assert.rejects(redactAssistFrame(input,{masks:Array(33).fill(full)}),/assist_invalid/);
 await assert.rejects(redactAssistFrame(input,{masks:[{...full,w:NaN}]}),/assist_invalid/);
 for(const bad of [{...input,png:Buffer.from('invalid')},{...input,width:9},{...input,height:5000},{...input,png:input.png.subarray(0,14)}]){
  await assert.rejects(redactAssistFrame(bad,{}),/^Error: assist_(invalid|capture)$/);
 }
 await assert.rejects(redactAssistFrame(input,{},AbortSignal.abort()),/assist_cancelled/);
});

test('未选择的窗口引用、过期引用和外部指定窗口都不能交给驱动',async()=>{
 const session=createAssistCapture();
 for(const token of ['','100','pid=4','{"window":1}','__proto__']){
  assert.equal(await session.check(token),false);
  await assert.rejects(session.stable(token),/assist_changed/);
  await assert.rejects(session.capture(token),/assist_changed/);
 }
 session.close();session.close();
 await assert.rejects(session.capture('old'),/assist_changed/);
});
