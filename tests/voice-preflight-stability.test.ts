import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {performWithRecheck} from '../desktop/assist-capture.js';
import {actionStep,quickNavigationTarget,voiceSurface} from '../desktop/voice-controls.js';
import {recordControlRegions} from '../desktop/voice-region.js';

const bounds={x:0,y:0,width:640,height:400};
const click={action:'click',id:1} as const;
type Layout={drift?:number;paint?:number;title?:string;label?:string;x?:number};
type Sample=Layout&{preceding?:Layout};
async function scene(token:string,{drift=0,paint=drift,title='窗口',label='隐藏侧边栏',x=100}:Layout){
 const {width,height}=bounds;
 const root={role:'AXWindow',subrole:'AXStandardWindow',element_index:0,depth:0,frame:{x:0,y:0,w:width,h:height}};
 const page={role:'AXWebArea',element_index:1,parent_index:0,depth:1,frame:root.frame};
 const button={role:'AXButton',element_index:2,parent_index:1,depth:2,element_token:token+':2',
  enabled:true,visible:true,label,actions:['AXPress'],frame:{x,y:100,w:32,h:32}};
 const text={role:'AXStaticText',element_index:3,parent_index:1,depth:2,element_token:token+':3',
  visible:true,enabled:true,label:'远处文字',value:'远处文字',actions:[],frame:{x:400+drift,y:250,w:80,h:16}};
 const pixels=Buffer.alloc(width*height*3,225);
 const start=(250*width+400+paint)*3;
 pixels.fill(20,start,start+80*3);
 const png=await sharp(pixels,{raw:{width,height,channels:3}}).png().toBuffer();
 const result=voiceSurface('应用',title,bounds,[root,page,button,text],png);
 const frame={width,height,png};
 await recordControlRegions(result.surface,frame,bounds,new AbortController().signal);
 return {...result,frame};
}

async function check(samples:Sample[],expected:'sent'|'changed'|'cancelled'|'unknown',renewed=false){
 const approved=await scene('approval',{});
 assert.ok(quickNavigationTarget(approved.surface,click));
 const controller=new AbortController(),sent:string[]=[];
 let reads=0;
 const task=performWithRecheck(approved.surface,click,controller.signal,async inspect=>{
  const sample=samples[reads++];
  assert.ok(sample,'不可重复重采');
  const current=await scene('read'+reads,sample);
  const prior=sample.preceding&&await scene('prior',{...sample.preceding,paint:sample.paint??sample.drift??0});
  if(prior){
   assert.equal(prior.surface.image,current.surface.image);
   assert.notEqual(prior.surface.axRevision,current.surface.axRevision);
  }
  await inspect(current.surface,async action=>{
   sent.push(actionStep(current.surface,current.tokens,action).args.element_token);
   if(expected==='unknown')throw Error('assist_effect_unknown');
  },prior?.surface);
  if(expected==='cancelled')controller.abort();
  return current.frame;
 },renewed?'superseded':undefined);
 if(expected==='sent')await task;
 else await assert.rejects(task,expected==='unknown'?/assist_effect_unknown/:expected==='cancelled'?/assist_cancelled|AbortError/:/assist_changed/);
 assert.equal(reads,samples.length);
 assert.deepEqual(sent,expected==='sent'||expected==='unknown'?['read2:2']:[]);
}

const split={preceding:{drift:3}};
const lag={drift:3,paint:0};

test('截图前后远处文字漂移，即使后树与批准版本一致也只能在下一次完整读取后派发',async()=>{
 await check([split,{}],'sent');
});

test('远处文字的树先于画面变化，只读重采一次，持续不同步或连续分歧都停止',async()=>{
 await check([lag,{}],'sent');
 await check([lag,lag],'changed');
 await check([split,split],'changed');
});

test('任何一棵树换窗、换目标或移动目标均不得重采，续批不能继承重采资格',async()=>{
 for(const change of [{title:'另一窗口'},{label:'显示侧边栏'},{x:101}]){
  await check([{preceding:change}],'changed');
  await check([{...change,preceding:{}}],'changed');
 }
 await check([split],'changed',true);
 await check([lag],'changed',true);
});

test('只读重采前取消不派发，派发后结果未知不重试',async()=>{
 await check([split],'cancelled');
 await check([split,{}],'unknown');
});
