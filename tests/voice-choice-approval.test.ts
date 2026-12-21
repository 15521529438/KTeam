import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {voiceSurface} from '../desktop/voice-controls.js';
import {choiceForConfirmation,recordControlRegions} from '../desktop/voice-region.js';

test('视觉选项只在首次确认之前绑定稳定画面，拒绝跨窗、改名、状态改变、反复抖动与中止',async()=>{
 const bounds={x:0,y:0,width:160,height:120};
 const target={role:'AXRadioButton',label:'冬季',value:'0',enabled:true,actions:['AXPress'],element_token:'t:0',
  frame:{x:10,y:10,w:120,h:40}};
 const action={action:'click',id:1} as const;
 const stop=new AbortController();
 async function scene(r:number,label=target.label,title='日历',value='0'){
  const {width,height}=bounds;
  const png=await sharp({create:{width,height,channels:3,background:{r,g:32,b:80}}}).png().toBuffer();
  const {surface}=voiceSurface('应用',title,bounds,[{...target,label,value}],png);
  await recordControlRegions(surface,{width,height,png},bounds,stop.signal);
  return surface;
 }
 const plan=await scene(20),a=await scene(21),b=await scene(22);
 const settle=(...rows:typeof plan[])=>choiceForConfirmation(plan,action,async()=>{
  assert.ok(rows.length);return rows.shift()!;
 },stop.signal);
 assert.equal(await settle(plan),plan);
 assert.equal(await settle(a,a),a);
 assert.equal(await settle(a,b,b),b);
 await assert.rejects(settle(a,b,a),/assist_changed/);
 for(const changed of [await scene(21,'夏季'),await scene(21,'冬季','另一个窗口'),await scene(21,'冬季','日历','1')]){
  await assert.rejects(settle(a,changed,changed),/assist_changed/);
 }
 await assert.rejects(choiceForConfirmation(plan,action,async()=>{stop.abort();return plan;},stop.signal),/abort/i);
});

test('视觉单选的首次确认绑定稳定图，只有真正的重批才传递被替代的图像摘要',async()=>{
 const {VoiceComputer}=await import('../desktop/voice-computer.js');
 const {VoiceSelectionChanged}=await import('../desktop/assist-capture.js');
 const {randomUUID}=await import('node:crypto');
 const bounds={x:0,y:0,width:160,height:120},id=randomUUID();
 const choice={role:'AXRadioButton',label:'分组',value:'0',enabled:true,actions:['AXPress'],element_token:'t:0',
  frame:{x:10,y:10,w:120,h:40}};
 async function snapshot(r:number){
  const png=await sharp({create:{width:160,height:120,channels:3,background:{r,g:32,b:80}}}).png().toBuffer();
  const {surface}=voiceSurface('应用','项目',bounds,[choice],png);
  await recordControlRegions(surface,{width:160,height:120,png},bounds,new AbortController().signal);
  return {app:'应用',surface,frame:{width:160,height:120,png}};
 }
 const plan=await snapshot(18),stable=await snapshot(20),next=await snapshot(24);
 const rows=[plan,plan,stable,stable],seen:string[]=[],calls:(string|undefined)[]=[];
 const c=new VoiceComputer({
  async controlList(){return [{id,label:'应用',app:'应用',frontmost:true}];},
  async observe(){const v=rows.shift()!;return {...v,frame:{...v.frame,png:Buffer.from(v.frame.png)}};},
  async perform(_id,before,_action,_signal,_pre,prior){
   calls.push(prior);seen.push(before.image);
   if(calls.length===1)throw new VoiceSelectionChanged(next.surface);
   throw Error('assist_changed');
  },close(){}
 });
 try{
  await c.preview();
  let count=0;
  await assert.rejects(c.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
   notify({approval}){if(approval){count++;c.decide(1,approval.id,true);}},
   async request(_payload,local){local!(true,true);return {action:'click',id:1};}}),/assist_changed/);
  assert.equal(count,2);
  assert.deepEqual(calls,[undefined,stable.surface.image]);
  assert.deepEqual(seen,[stable.surface.image,next.surface.image]);
 }finally{c.close();}
});

test('本地分节操作在确认前复查旧画面，不派发漂移、换窗或已改变状态的目标',async()=>{
 const {VoiceComputer}=await import('../desktop/voice-computer.js');
 const {randomUUID}=await import('node:crypto');
 const bounds={x:0,y:0,width:160,height:120},id=randomUUID();
 const choice={role:'AXButton',label:'分组详情',expanded:false,enabled:true,actions:['AXPress'],element_token:'t:0',
  frame:{x:10,y:10,w:120,h:40}};
 async function snapshot(r:number,expanded=false,title='项目'){
  const png=await sharp({create:{width:160,height:120,channels:3,background:{r,g:32,b:80}}}).png().toBuffer();
  const {surface}=voiceSurface('应用',title,bounds,[{...choice,expanded}],png);
  await recordControlRegions(surface,{width:160,height:120,png},bounds,new AbortController().signal);
  return {app:'应用',surface,frame:{width:160,height:120,png},capturedAt:performance.now()-600};
 }
 const a=await snapshot(16),b=await snapshot(32),d=await snapshot(48);
 for(const [samples,allowed] of [
  [[b,b],true],[[b,d,b],false],[[await snapshot(32,true)],false],[[await snapshot(32,false,'另一个项目')],false]
 ] as const){
  const rows=[a,a,...samples],images:string[]=[];
  let confirmations=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'应用',frontmost:true}];},
   async observe(){const v=rows.shift()!;return {...v,frame:{...v.frame,png:Buffer.from(v.frame.png)}};},
   async perform(_id,before,_action,_signal,_pre,prior){
    assert.equal(prior,undefined);
    images.push(before.image);
    throw Error('assist_changed');
   },close(){}
  });
  try{
   await computer.preview();
   await assert.rejects(computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
    notify({approval}){if(approval){confirmations++;computer.decide(1,approval.id,true);}},
    async request(_payload,local){local!(true,false);return {action:'click',id:1};}}),/assist_changed/);
   assert.equal(confirmations,Number(allowed));
   assert.deepEqual(images,allowed?[b.surface.image]:[]);
   assert.equal(rows.length,0);
  }finally{computer.close();}
 }
});
