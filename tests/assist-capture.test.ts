import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {actionStep,voiceSurface} from '../desktop/voice-controls.js';
import {AssistImageGuard,VoiceSelectionChanged,createAssistCapture,readAssistTree,dispatchVoiceStep,performWithRecheck,redactAssistFrame} from '../desktop/assist-capture.js';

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

test('派发前最后一次检查能同步拦住动作，重新核对放行与派发之间没有异步间隙',async()=>{
 const signal=new AbortController(),held=Error('assist_held');
 const events:string[]=[];
 const send=async()=>{
  events.push('发送');
  return {structuredContent:{ok:true,executed:1}};
 };
 await assert.rejects(dispatchVoiceStep(signal.signal,()=>{throw held;},send),error=>error===held);
 assert.equal(events.length,0);
 await dispatchVoiceStep(signal.signal,()=>{
  events.push('放行');
  queueMicrotask(()=>{events.push('下一拍');});
 },send);
 assert.deepEqual(events,['放行','发送','下一拍']);
 await assert.rejects(dispatchVoiceStep(signal.signal,()=>signal.abort(),send),/assist_cancelled/);
 await assert.rejects(dispatchVoiceStep(signal.signal,undefined,send),/assist_cancelled/);
 assert.equal(events.length,3);
});

test('驱动异常即使与派发前的暂停错误同名也只能报告结果未知',async()=>{
 for(const kind of ['同步抛错','异步抛错','次数不符','驱动失败']){
  const held=Error('assist_held');
  let calls=0;
  const result=dispatchVoiceStep(new AbortController().signal,()=>{},()=>{
   calls++;
   if(kind==='同步抛错')throw held;
   if(kind==='异步抛错')return Promise.reject(held);
   return Promise.resolve({isError:kind==='驱动失败',structuredContent:{ok:true,executed:kind==='次数不符'?2:1}});
  });
  await assert.rejects(result,/assist_effect_unknown/);
  assert.equal(calls,1);
 }
});

test('大型窗口显式留出完整读取时间，计数一致但截断、降级、换窗或末尾敏感均不放行',async()=>{
 const ref={pid:12,window:37};
 const elements=[{role:'AXWindow',subrole:'AXStandardWindow'},...Array.from({length:490},()=>({role:'AXRow'}))];
 const full={pid:12,window_id:37,truncated:false,elements,total_element_count:elements.length};
 let reads=0;
 const read=(patch:Record<string,unknown>)=>readAssistTree(ref,async args=>{
  reads++;
  assert.equal(args.pid,12);assert.equal(args.window_id,37);
  assert.equal(args.include_screenshot,false);assert.equal(args.max_elements,2000);
  assert.ok(Number(args.timeout_ms)>=6000&&Number(args.timeout_ms)<8500);
  return {...full,...patch};
 });
 const partial=elements.slice(0,335);
 for(const patch of [{truncated:true,elements:partial,total_element_count:partial.length},{elements:partial},
  {degraded_reason:'timeout'},{degraded:true},{observations_truncated:true},{window_id:41},
  {observations:[{role:'AXSecureTextField'}]},{observations:[{role:'AXTextField',is_password:true}]}]){
  await assert.rejects(read(patch),/assist_capture/);
 }
 assert.equal((await read({})).nodes.length,491);
 assert.equal(reads,9);
 assert.equal((await read({snapshot_id:'stable',elements_complete:false})).snapshot,undefined);
 assert.equal((await read({snapshot_id:'stable',elements_complete:true})).snapshot,'stable');
});

test('被动悬停提示只平移索引，保留新令牌，遮挡、越权和其他窗口仍不能操作',async()=>{
 const root={role:'AXWindow',subrole:'AXStandardWindow',element_index:0,depth:0,frame:{x:0,y:0,w:400,h:240}};
 const tip={role:'AXHelpTag',depth:0,actions:['AXRaise'],element_index:0,frame:{x:15,y:140,w:180,h:20}};
 const button={role:'AXButton',depth:1,label:'详情',element_index:1,parent_index:0,actions:['AXPress'],enabled:true,
  element_token:'old',frame:{x:15,y:40,w:90,h:24}};
 const normal=[root,button];
 const window={...root,element_index:1},next={...button,element_index:2,parent_index:1,element_token:'new'};
 const read=async(elements:unknown[],observations:unknown[]=[])=>{
  const tree=await readAssistTree({pid:5,window:8},async()=>({pid:5,window_id:8,truncated:false,
   elements,observations,total_element_count:elements.length}));
  return voiceSurface('应用','文稿',{x:0,y:0,width:400,height:240},tree.nodes,Buffer.from('same'),tree.observations);
 };
 const before=await read(normal),after=await read([tip,window,next]);
 assert.deepEqual(after.surface,before.surface);
 const action={action:'click',id:1} as const;
 assert.equal(actionStep(after.surface,after.tokens,action).args.element_token,'new');
 const caption={role:'AXStaticText',element_index:1,parent_index:0,depth:1,actions:['AXShowMenu'],
  frame:{x:17,y:141,w:170,h:18},label:'链接预览'};
 const labeled=[{...window,element_index:2},{...next,parent_index:2,element_index:3,element_token:'latest'}];
 const preview=await read([tip,caption,...labeled]);
 assert.deepEqual(preview.surface,before.surface);
 assert.equal(actionStep(preview.surface,preview.tokens,action).args.element_token,'latest');
 const overlap=await read([{...tip,frame:button.frame},{...caption,frame:button.frame},...labeled]);
 assert.throws(()=>actionStep(overlap.surface,overlap.tokens,action),/assist_control_blocked/);
 for(const patch of [{role:'AXButton'},{depth:0},{parent_index:2},{element_index:4},{actions:['AXPress']},
  {value:'验证码'},{is_password:true},{frame:button.frame},{frame:{...caption.frame,w:0}}]){
  await assert.rejects(read([tip,{...caption,...patch},...labeled]),/assist_capture/);
 }
 for(const parent_index of [0,1]){
  await assert.rejects(read([tip,caption,...labeled],[{role:'AXStaticText',parent_index}]),/assist_capture/);
 }
 const blocked=await read([{...tip,frame:button.frame},window,next]);
 assert.deepEqual(blocked.surface.controls,after.surface.controls);
 assert.throws(()=>actionStep(blocked.surface,blocked.tokens,action),/assist_control_blocked/);
 for(const bad of [{...tip,help:'验证码'},{...tip,role:'AXGroup'},{...tip,actions:['AXPress']},{...tip,frame:{}},
  {...tip,role:'AXWindow',subrole:'AXStandardWindow'}]){
  await assert.rejects(read([bad,window,next]),/assist_capture/);
 }
 await assert.rejects(read([tip,window,{...next,parent_index:0}]),/assist_capture/);
 await assert.rejects(read([tip,window,next],[{role:'AXStaticText',description:'验证码'}]),/assist_capture/);
 assert.notEqual((await read([tip,window,{...next,label:'别的页面'}])).surface.revision,before.surface.revision);
 assert.deepEqual((await read(normal)).surface,before.surface);
});


test('只对控件完全一致且新画面稳定的单选项提出新确认，原批准绝不派发',async()=>{
 const f=readback();
 await assert.rejects(f.run([f.blink,f.blink]),e=>e instanceof VoiceSelectionChanged&&e.surface===f.blink);
 assert.deepEqual(f.sent,[]);
 for(const alternative of [f.snapshot('C','new'),f.snapshot('B','new','其它内容')]){
  const g=readback();
  await assert.rejects(g.run([g.blink,alternative,g.snapshot('D','newer')]),e=>e instanceof Error&&e.message==='assist_changed'&&!(e instanceof VoiceSelectionChanged));
  assert.deepEqual(g.sent,[]);
 }
});


test('仅观察时允许本机识别与复核并行，派发时必须在识别通过后申请新令牌',async()=>{
 const frame=await picture(),signal=new AbortController().signal;
 for(const dispatch of [false,true]){
  const log:string[]=[];
  let finish!:()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  const guard=new AssistImageGuard(async()=>{log.push('start');await gate;log.push('pass');});
  const read=guard.review(frame,signal,dispatch,async()=>{log.push('read');return 'fresh';});
  assert.deepEqual(log,dispatch?['start']:['start','read']);
  finish();
  assert.equal(await read,'fresh');
  assert.deepEqual(log,dispatch?['start','pass','read']:['start','read','pass']);
 }
});

test('同一连接只复用上一张完整通过的相同图像检测结果，每次核对新窗口状态',async()=>{
 const frame=await picture(),signal=new AbortController().signal;
 const updated=await redactAssistFrame(frame,{masks:[full]});
 let checks=0,reads=0;
 const inspect=async()=>{checks++;};
 const tree=async()=>++reads;
 const guard=new AssistImageGuard(inspect);
 assert.equal(await guard.review(frame,signal,false,tree),1);
 assert.equal(await guard.review({...frame,png:Buffer.from(frame.png)},signal,true,tree),2);
 assert.equal(checks,1);
 assert.equal(await guard.review(updated,signal,true,tree),3);
 assert.equal(await guard.review(frame,signal,true,tree),4);
 assert.equal(checks,3);
 await assert.rejects(guard.review(frame,signal,true,async()=>{throw Error('assist_changed');}),/assist_changed/);
 assert.equal(await guard.review(frame,signal,true,tree),5);
 assert.equal(checks,4);
 assert.equal(await new AssistImageGuard(inspect).review(frame,signal,true,tree),6);
 assert.equal(checks,5);
});

test('敏感、截断和中断均拒绝沿用图像结论，失败也要等待本机识别结束',async()=>{
 const frame=await picture();
 for(const why of ['sensitive','partial','cancel']){
  let finish!:()=>void,done=false,checks=0,reads=0;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  const controller=new AbortController();
  const guard=new AssistImageGuard(async()=>{
   if(++checks===1){
    await gate;
    if(why==='sensitive')throw Error('assist_capture');
   }
  });
  const result=guard.review(frame,controller.signal,false,async()=>{
   if(why==='partial')throw Error('assist_capture');
   if(why==='cancel')controller.abort();
  }).finally(()=>{done=true;});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.equal(done,false);
  finish();
  await assert.rejects(result,why==='cancel'?/assist_cancelled/:/assist_capture/);
  const fresh=new AbortController().signal;
  await guard.review(frame,fresh,true,async()=>++reads);
  assert.equal(checks,2);assert.equal(reads,1);
 }
 let issued=0;
 const blocked=new AssistImageGuard(async()=>{throw Error('assist_capture');});
 await assert.rejects(blocked.review(frame,new AbortController().signal,true,async()=>++issued),/assist_capture/);
 assert.equal(issued,0);
});
