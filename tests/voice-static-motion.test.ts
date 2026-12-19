import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {performWithRecheck} from '../desktop/assist-capture.js';
import {actionStep,verifyLocalChange,voiceSurface} from '../desktop/voice-controls.js';
import {recordControlRegions} from '../desktop/voice-region.js';

const bounds={x:-64,y:40,width:640,height:400};
const click={action:'click',id:1} as const;
const signal=new AbortController().signal;
function tree(snapshot:string){
 const root={role:'AXWindow',subrole:'AXStandardWindow',element_index:0,depth:0,
  frame:{x:bounds.x,y:bounds.y,w:bounds.width,h:bounds.height}};
 const web={role:'AXWebArea',element_index:1,parent_index:0,depth:1,frame:{...root.frame}};
 const target={role:'AXButton',element_index:2,parent_index:1,depth:2,element_token:snapshot+':2',
  enabled:true,visible:true,label:'隐藏侧边栏',actions:['AXPress'],frame:{x:201,y:136,w:32,h:32}};
 const text=(index:number,label:string,y:number,actions:string[])=>({
  role:'AXStaticText',element_index:index,parent_index:1,depth:2,element_token:snapshot+':'+index,
  visible:true,hidden:false,enabled:true,is_password:false,label,value:label,actions,frame:{x:375,y,w:82,h:16}
 });
 const a=text(3,'远处第一行',245,[]),b=text(4,'远处第二行',280,['AXShowMenu','AXScrollToVisible']);
 const c=text(5,'远处第三行',315,[]);
 const other={...target,element_index:6,element_token:snapshot+':6',label:'刷新视图',frame:{...target.frame,x:110}};
 return {web,target,a,b,c,other,rows:[root,web,target,a,b,c,other]};
}
type Edit=(t:ReturnType<typeof tree>)=>void;
const move:Edit=({a})=>{a.frame.x+=3;};
type Image='normal'|'unchanged'|'target'|'border';

async function scene(snapshot:string,edit:Edit,image:Image='normal',original?:Edit){
 const nodes=tree(snapshot);
 edit(nodes);
 const {width,height}=bounds;
 const pixels=Buffer.alloc(width*height*3,225);
 const paint=(x:number,y:number)=>{
  if(x>=bounds.x&&x<bounds.x+width&&y>=bounds.y&&y<bounds.y+height)
   pixels[((y-bounds.y)*width+x-bounds.x)*3]=20;
 };
 const painted=image==='unchanged'?tree(snapshot):nodes;
 if(image==='unchanged')original?.(painted);
 const {a,b,c}=painted;
 for(const {frame} of [a,b,c])if(frame)for(let x=0;x<frame.w;x++)paint(frame.x+x,frame.y);
 if(image==='target')paint(215,147);
 if(image==='border')paint(193,136);
 const png=await sharp(pixels,{raw:{width,height,channels:3}}).png().toBuffer();
 const result=voiceSurface('应用','窗口',bounds,nodes.rows,png);
 await recordControlRegions(result.surface,{width,height,png},bounds,signal);
 return {...result,frame:{width,height,png}};
}

async function check(expected:boolean,change:Edit,both:Edit=()=>{},image:Image='normal',renewed=false){
 const before=await scene('prior',both),after=await scene('fresh',t=>{both(t);change(t);},image,both);
 const sent:string[]=[];
 let reads=0;
 try{
  assert.notEqual(before.surface.axRevision,after.surface.axRevision);
  assert.equal(before.surface.image===after.surface.image,image==='unchanged');
  const result=performWithRecheck(before.surface,click,signal,async inspect=>{
   reads++;
   await inspect(after.surface,async action=>{
    sent.push(actionStep(after.surface,after.tokens,action).args.element_token);
   });
   return after.frame;
  },renewed?'superseded':undefined);
  if(expected){
   await result;
   assert.equal(reads,1);
   assert.deepEqual(sent,['fresh:2']);
   assert.equal(verifyLocalChange(before.surface,click,after.surface),false);
   assert.doesNotMatch(JSON.stringify(after.surface),/远处|fresh:|prior:|frame/);
  }else{
   await assert.rejects(result,/assist_changed|assist_control_blocked/);
   assert.deepEqual(sent,[]);
  }
 }finally{before.frame.png.fill(0);after.frame.png.fill(0);}
}

test('远处一至两行被动文字平移，仅允许用新令牌点击一次可逆按钮，不能视为动作成功',async()=>{
 await check(true,move);
 await check(true,({b})=>{b.frame.y-=2;});
 await check(true,({a,b})=>{a.frame.x+=2;a.frame.y++;b.frame.y+=3;});
});

test('静态文字越界、靠近或跨越目标、变宽变高以及多行重排均不沿用确认',async()=>{
 for(const change of [
  ({a})=>{a.frame.x=bounds.x+bounds.width-a.frame.w+2;},
  ({a})=>{a.frame.x=245;a.frame.y=140;},
  ({a})=>{a.frame.x++;a.frame.w++;},
  ({a})=>{a.frame.y++;a.frame.h--;},
  ({a,b,c})=>{a.frame.x++;b.frame.y++;c.frame.y++;}
 ] satisfies Edit[])await check(false,change);
 await check(false,({a})=>{a.frame.x=375;},({a})=>{a.frame.x=245;a.frame.y=140;});
 await check(false,({a})=>{a.frame.x=360;},({a})=>{a.frame.x=0;a.frame.y=140;});
});

test('相同的不安全属性不能借平移放行，可点击、密码、空文字和交互式父节点均拒绝',async()=>{
 for(const both of [
  ({a})=>{a.actions=['AXPress'];},
  ({a})=>{a.visible=false;},
  ({a})=>{Object.assign(a,{focusable:true});},
  ({a})=>{Object.assign(a,{custom_actions:['展开']});},
  ({a})=>{a.is_password=true;},
  ({a})=>{a.label=a.value='';},
  ({web})=>{web.role='AXLink';},
  ({target})=>{target.label='展开报表';},
  ({other})=>{other.label='显示侧边栏';}
 ] satisfies Edit[])await check(false,move,both);
});

test('文字或其他控件变化、目标出现歧义、局部单像素变化和重新批准均拒绝',async()=>{
 for(const change of [
  ({a})=>{a.value=a.label='变化后的文字';},
  ({b})=>{b.value='另一行变了';},
  ({other})=>{other.enabled=false;},
  ({other})=>{Object.assign(other,{help:'发生变化'});},
  ({other})=>{other.label='隐藏侧边栏';},
  ({target})=>{target.frame.x++;},
  ({a})=>{a.parent_index=0;}
 ] satisfies Edit[])await check(false,t=>{move(t);change(t);});
 for(const image of ['unchanged','target','border'] as const)await check(false,move,undefined,image);
 await check(false,move,undefined,'normal',true);
});

test('远处同一链接内的两份相同滚动字幕只能在固定边界内水平裁切',async()=>{
 const wrap:Edit=t=>{
  const link={role:'AXLink',element_index:3,parent_index:1,depth:2,enabled:true,
   frame:{x:312,y:240,w:180,h:34},actions:['AXPress'],value:'https://example.test/'};
  Object.assign(t.a,link);
  for(const child of [t.b,t.c]){
   Object.assign(child,{label:'滚动字幕',value:'滚动字幕',in_web_content:true,parent_index:3,depth:3});
   child.frame={x:child===t.b?322:472,y:248,w:child===t.b?140:8,h:16};
  }
 };
 const scroll:Edit=({b,c})=>{b.frame.w-=15;c.frame.w+=15;c.frame.x-=15;};
 await check(true,scroll,wrap);
 for(const unsafe of [
  ({a})=>{a.value='https://example.test/change';},
  ({a})=>{a.frame.x--;},
  ({b})=>{b.frame.y++;},
  ({c})=>{c.frame.w+=30;},
  ({b,c})=>{b.label=c.label='变动';},
  ({c})=>{c.actions=['AXPress'];}
 ] satisfies Edit[])await check(false,t=>{scroll(t);unsafe(t);},wrap);
 await check(false,scroll,t=>{wrap(t);t.c.label='不同';});
});

function marquee(copies:1|2):Edit{
 return ({rows,a,b,c,other,web,target})=>{
  Object.assign(a,{role:'AXLink',frame:{x:312,y:240,w:180,h:34},actions:['AXPress'],
   label:'滚动字幕',value:'https://example.test/news'});
  for(const child of [b,c]){
   Object.assign(child,{label:'滚动字幕',value:'滚动字幕',parent_index:3,depth:3,in_web_content:true,
    actions:['AXShowMenu','AXScrollToVisible']});
   child.frame={x:child===b?312:472,y:248,w:child===b?(copies===1?165:145):(copies===1?0:20),h:16};
  }
  const index=4+copies;
  const group={...web,role:'AXGroup',element_index:index,parent_index:1,depth:2};
  Object.assign(other,{element_index:index+1,parent_index:index,depth:3,
   element_token:target.element_token.replace(/:2$/,':'+(index+1))});
  rows.splice(3,rows.length-3,a,b,...(copies===2?[c]:[]),group,other);
 };
}

test('链接内只显示一份滚动字幕时可水平裁切，不可越界或改变高度和内容',async()=>{
 const single=marquee(1);
 const crop:Edit=({b})=>{b.frame.x+=8;b.frame.w-=8;};
 await check(true,crop,single);
 for(const unsafe of [
  ({b})=>{b.frame.x=311;},
  ({b})=>{b.frame.h--;},
  ({b})=>{b.label=b.value='其他内容';},
  ({b})=>{b.actions=['AXPress'];}
 ] satisfies Edit[])await check(false,t=>{crop(t);unsafe(t);},single);
});

test('连续字幕副本进出裁剪区时跟随后续节点及父索引，仅首次确认可使用新令牌',async()=>{
 const single=marquee(1),pair=marquee(2);
 await check(true,pair,single);
 await check(true,single,pair);
 for(const unsafe of [
  ({c})=>{c.label=c.value='其他内容';},
  ({c})=>{c.actions=['AXPress'];},
  ({c})=>{c.element_index--;},
  ({c})=>{c.parent_index=1;},
  ({a})=>{a.value='https://example.test/other';},
  ({other})=>{other.parent_index--;},
  ({other})=>{other.element_index--;},
  ({other})=>{other.label='确认提交';}
 ] satisfies Edit[])await check(false,t=>{pair(t);unsafe(t);},single);
 for(const image of ['unchanged','target','border'] as const)await check(false,pair,single,image);
 await check(false,pair,single,'normal',true);
});

const splitCaption:Edit=({b,c})=>{
 b.frame={x:304,y:248,w:124,h:18};
 c.frame={x:444,y:248,w:56,h:18};
};
const multiRoot:Edit=t=>{
 marquee(2)(t);
 splitCaption(t);
 for(const node of t.rows){
  node.element_index+=2;
  if('parent_index' in node)node.parent_index+=2;
 }
 const rows:unknown[]=t.rows;
 const tip={x:0,y:64,w:72,h:20};
 rows.unshift({role:'AXHelpTag',element_index:0,depth:0,frame:tip},
  {role:'AXStaticText',element_index:1,parent_index:0,depth:1,frame:tip,label:'查看提示',value:'查看提示'});
 rows.push({role:'AXMenuBar',element_index:rows.length,depth:0,frame:{x:-64,y:16,w:640,h:24}});
};
function clippedCaption(hidden:'b'|'c'):Edit{
 return t=>{
  Reflect.deleteProperty(t[hidden],'frame');
  t[hidden==='b'?'c':'b'].frame={x:304,y:248,w:t.a.frame.w+16,h:18};
 };
}

test('提示、窗口、菜单栏分属独立根时允许远处同文字幕两侧对称裁切和单份框消失',async()=>{
 for(const side of ['b','c'] as const){
  const clip=clippedCaption(side);
  await check(true,clip,multiRoot);
  await check(true,splitCaption,t=>{multiRoot(t);clip(t);});
  await check(false,t=>{clip(t);t[side].actions=['AXPress'];},multiRoot);
  await check(false,t=>{clip(t);Object.assign(t[side],{focusable:true});},multiRoot);
 }
});

test('整行字幕在单份完全裁掉时仍可沿两端移动，两份可见时保持对称',async()=>{
 const clipped:Edit=t=>{multiRoot(t);clippedCaption('c')(t);};
 await check(true,({b})=>{b.frame.w-=8;},clipped);
 await check(true,({b})=>{b.frame.x+=6;b.frame.w-=6;},clipped);
 await check(true,t=>{clippedCaption('c')(t);t.b.frame.w-=14;},multiRoot);
 await check(false,({c})=>{c.frame.w-=6;},multiRoot);
});

test('单份过短、越过半字高、两边同时缺框、父链接或根变化均阻止导航',async()=>{
 const clip=clippedCaption('c');
 for(const change of [
  ({b})=>{b.frame.w-=30;},
  ({b})=>{b.frame.x-=2;b.frame.w+=4;},
  ({b})=>{Reflect.deleteProperty(b,'frame');},
  ({a})=>{a.value='https://example.test/other';},
  ({rows})=>{rows[0]!.role='AXDialog';},
  ({rows})=>{rows[rows.length-1]!.role='AXWindow';}
 ] satisfies Edit[])await check(false,t=>{clip(t);change(t);},multiRoot);
});
