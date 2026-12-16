import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {actionStep,voiceSurface} from '../desktop/voice-controls.js';
import {createAssistCapture,performWithRecheck,redactAssistFrame} from '../desktop/assist-capture.js';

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

function readback(){
 const bounds={x:0,y:0,width:200,height:120};
 const frame={x:10,y:20,w:60,h:28};
 const tab={role:'AXRadioButton',label:'详情',enabled:true,actions:['AXPress'],value:'0',frame};
 const next={...tab,role:'AXButton',label:'下一页',frame:{...frame,x:90},element_token:'forward'};
 const snapshot=(image:string,token:string,note='原文',title='工作窗口')=>voiceSurface('示例',title,bounds,[
  {...tab,element_token:token},next,{role:'AXStaticText',value:note,frame:{...frame,y:60}},
 ],Buffer.from(image)).surface;
 const before=snapshot('A','old'),blink=snapshot('B','transient'),same=snapshot('A','fresh');
 const controller=new AbortController(),sent:string[]=[],frames:Buffer[]=[];
 const run=(samples:(typeof before|Error)[],opts:{id?:number;abortAfterRead?:number;unknown?:boolean}={})=>
  performWithRecheck(before,{action:'click',id:opts.id??1},controller.signal,async inspect=>{
   const sample=samples[frames.length];
   if(sample instanceof Error)throw sample;
   assert.ok(sample);
   const png=Buffer.from(sample.image);
   frames.push(png);
   await inspect(sample,async action=>{
    const step=actionStep(sample,new Map([[1,'read-'+frames.length],[2,'forward']]),action);
    sent.push(step.args.element_token);
    if(opts.unknown)throw Error('assist_effect_unknown');
   });
   if(opts.abortAfterRead===frames.length)controller.abort();
   return {png,width:200,height:120};
  });
 return {run,sent,frames,controller,same,blink,snapshot};
}

test('已确认的操作只在图像单独变化时多读一帧，完全一致后只使用新令牌执行一次',async()=>{
 for(const transient of [false,true]){
  const f=readback();
  await f.run(transient?[f.blink,f.same]:[f.same]);
  assert.equal(f.frames.length,transient?2:1);
  assert.ok(f.frames.every(frame=>frame.every(b=>!b)));
  assert.deepEqual(f.sent,[transient?'read-2':'read-1']);
 }
});

test('窗口身份、非操作元素变化或无需确认的动作不追加采样，持续画面差异不能执行',async()=>{
 const {snapshot,blink,same}=readback();
 const changed=snapshot('B','fresh','新内容');
 assert.deepEqual(changed.controls,blink.controls);
 assert.deepEqual(changed.fields,blink.fields);
 for(const [samples,reads,id] of [
  [[changed,same],1,1],[[snapshot('B','fresh','原文','其它窗口'),same],1,1],
  [[blink,same],1,2],[[blink,blink,same],2,1],[[blink,snapshot('A','fresh','新内容')],2,1],
 ] as const){
  const f=readback();
  await assert.rejects(f.run([...samples],{id}),/assist_changed/);
  assert.equal(f.frames.length,reads);
  assert.deepEqual(f.sent,[]);
 }
});

test('复核取消或读取异常立即停止，发送结果不明时绝不重试',async()=>{
 const aborted=readback();
 await assert.rejects(aborted.run([aborted.blink,aborted.same],{abortAfterRead:1}),/assist_cancelled/);
 assert.equal(aborted.frames.length,1);
 assert.deepEqual(aborted.sent,[]);
 assert.ok(aborted.frames[0]!.every(b=>!b));
 const failed=readback();
 await assert.rejects(failed.run([failed.blink,Error('assist_capture'),failed.same]),/assist_capture/);
 assert.deepEqual(failed.sent,[]);
 for(const transient of [false,true]){
  const f=readback();
  await assert.rejects(f.run(transient?[f.blink,f.same,f.same]:[f.same,f.same],{unknown:true}),/assist_effect_unknown/);
  assert.equal(f.frames.length,transient?2:1);
  assert.deepEqual(f.sent,[transient?'read-2':'read-1']);
 }
});
