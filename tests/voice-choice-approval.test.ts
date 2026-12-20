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
