import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sharp from 'sharp';
import {performWithRecheck} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {actionStep,describeAction,focusSite,sameFocusSite,verifyAction,voiceSurface} from '../desktop/voice-controls.js';
import {recordControlRegions,sameControlRegion} from '../desktop/voice-region.js';
import {spokenFieldFocus} from '../src/service/spoken-entry.js';

const bounds={x:0,y:0,width:640,height:480};
const field={role:'AXTextArea',element_token:'snapshot:1',element_index:1,actions:['AXPress','AXShowMenu'],
 enabled:true,frame:{x:15,y:410,w:510,h:33},value:'保留草稿'};
const plan={action:'focus',id:1} as const;
const scene=(items:unknown[],image='frame')=>voiceSurface('试验','会话',bounds,items,Buffer.from(image));
const before=scene([field]);
const fresh={...field,element_token:'next:1'};

test('聚焦只按一次原输入框，不能写入、发送、复用其他控件或凭画面判断成功',()=>{
 assert.equal(describeAction(before.surface,plan).confirm,false);
 assert.deepEqual(actionStep(before.surface,before.tokens,plan),{tool:'click',args:{element_token:'snapshot:1',delivery_mode:'background'}});
 assert.doesNotMatch(JSON.stringify(before.surface),/保留草稿|snapshot|frame/);
 const after=scene([fresh],'caret').surface;
 assert.equal(sameFocusSite(before.surface,plan,after),true);
 assert.equal(verifyAction(before.surface,plan,after),false);
 for(const patch of [{role:'AXButton',label:'发送'},{is_password:true},{subrole:'AXSecureTextField'},{read_only:true},
   {hidden:true},{enabled:false},{editable:false},{focusable:false},{help:'密码'},{element_token:'bad:2'},{actions:[]}]){
  const {surface,tokens}=scene([{...field,...patch}]);
  assert.throws(()=>actionStep(surface,tokens,plan),/assist_control_blocked/);
 }
 for(const patch of [{identifier:'other'},{value:'改写'},{frame:{...field.frame,w:511}},{role:'AXTextField'},{label:'其他'}]){
  assert.equal(sameFocusSite(before.surface,plan,scene([{...fresh,...patch}]).surface),false);
 }
 for(const other of [{...field,element_token:'snapshot:2',element_index:2},{...field,role:'AXStaticText'}]){
  assert.equal(focusSite(scene([field,other]).surface,plan),undefined);
 }
});

test('窗口控件超过上限仍保留输入框，遗漏的同类和歧义目标不得聚焦',()=>{
 const buttons=Array.from({length:130},(_,i)=>({role:'AXButton',element_token:'snapshot:'+String(i+2),element_index:i+2,
  label:'项目'+i,enabled:true,actions:['AXPress'],frame:{x:20,y:30,w:80,h:20}}));
 const request=(items:unknown[])=>{
  const {surface}=scene(items);
  assert.equal(surface.controls.length,100);
  const step=spokenFieldFocus('点击输入框',surface.controls);
  return typeof step==='object'?step.plan:step;
 };
 assert.deepEqual(request([...buttons,field]),{action:'focus',id:100});
 assert.deepEqual(request([...buttons.slice(0,75),field,...buttons.slice(75)]),{action:'focus',id:76});
 const extra={...field,role:'AXTextField',element_index:150,element_token:'snapshot:150',frame:{...field.frame,y:60}};
 assert.deepEqual(request([...buttons,field,{...extra,subrole:'AXSearchField'}]),{action:'focus',id:99});
 assert.equal(request([...buttons,field,extra]),'ambiguous');
 assert.equal(request([...buttons,field,{...extra,element_token:undefined}]),'unavailable');
 const many=Array.from({length:101},(_,i)=>({...field,label:'输入项'+i,element_index:i,element_token:'snapshot:'+i}));
 assert.equal(scene(many).surface.controls.some(c=>c.actions.includes('focus')),false);
});

test('已聚焦时保留选区，需按下时只用新令牌，缺少复核或目标已变不得派发',async()=>{
 const sent:unknown[]=[];
 const run=(item:unknown,focused?:boolean,image='frame')=>{
  const current=scene([item],image);
  return performWithRecheck(before.surface,plan,new AbortController().signal,async inspect=>{
   await inspect(current.surface,async action=>{sent.push(actionStep(current.surface,current.tokens,action));});
   return {width:64,height:48,png:Buffer.from(image)};
  },undefined,focused===undefined?undefined:async()=>focused);
 };
 await run(fresh,true,'caret');
 await assert.rejects(run(fresh),/assist_changed/);
 await assert.rejects(run({...fresh,value:'新草稿'},true),/assist_changed/);
 await assert.rejects(run(fresh,false,'changed'),/assist_changed/);
 assert.deepEqual(sent,[]);
 await run(fresh,false);
 assert.deepEqual(sent,[{tool:'click',args:{element_token:'next:1',delivery_mode:'background'}}]);
});

test('聚焦容忍其他区域重绘，输入框边缘、控件树或原内容变化均阻止派发',async()=>{
 const signal=new AbortController().signal;
 const picture=async(y:number,patch:Record<string,unknown>={},status?:string)=>{
  const {width,height}=bounds;
  const raw={width,height,channels:3 as const};
  const bytes=Buffer.alloc(width*height*3);
  bytes[(y*width+90)*3]=255;
  const png=await sharp(bytes,{raw}).png().toBuffer();
  const extra=status?[{role:'AXStaticText',label:status,frame:{x:15,y:25,w:40,h:24}}]:[];
  const {surface}=voiceSurface('试验','会话',bounds,[{...fresh,...patch},...extra],png);
  await recordControlRegions(surface,{width,height,png},bounds,signal);
  return surface;
 };
 const initial=await picture(5);
 let sent=0;
 const run=async(next:typeof initial)=>performWithRecheck(initial,plan,signal,async inspect=>{
  await inspect(next,async()=>{sent++;});
  return {width:640,height:480,png:Buffer.from('frame')};
 },undefined,async()=>false);
 const remote=await picture(9);
 assert.equal(sameControlRegion(initial,plan,remote),true);
 await run(remote);
 // A status label updated while reading. Only the second matching,
 // complete tree may issue input, and it must keep the same field.
 const stable=await picture(9,{},'就绪');
 const repeat=async(next:typeof remote)=>{
  let reads=0;
  await performWithRecheck(initial,plan,signal,async inspect=>{
   const changed=reads++===0;
   await inspect(changed?stable:next,async()=>{assert.equal(reads,2);sent++;},changed?initial:undefined);
   return {width:640,height:480,png:Buffer.from('frame')};
  },undefined,async()=>false);
  assert.equal(reads,2);
 };
 await repeat(await picture(10,{},'就绪'));
 await assert.rejects(repeat(await picture(10,{},'移动中')),/assist_changed/);
 await assert.rejects(repeat(await picture(413,{},'就绪')),/assist_changed/);
 for(const change of [await picture(405),await picture(414),await picture(9,{value:'变动'}),await picture(9,{help:'新描述'})]){
  assert.equal(sameControlRegion(initial,plan,change),false);
  await assert.rejects(run(change),/assist_changed/);
 }
 assert.equal(sent,2);
});

test('语音聚焦仅接受本地单步方案，须通过原生焦点复核，延迟或失败均不再点击',async()=>{
 for(const mode of ['ok','late','missing','changed','error','remote','more','replay']){
  let clicks=0,checks=0;
  const id=randomUUID();
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'试验',app:'试验',frontmost:true}];},
   async observe(){
    const after=mode==='changed'?{...fresh,value:'已改变'}:fresh;
    return {app:'试验',surface:clicks?scene([after]).surface:before.surface,frame:{png:Buffer.from('frame'),width:64,height:48}};
   },
   async perform(_id,_before,action,_signal,dispatch){
    assert.deepEqual(action,plan);
    dispatch!();
    clicks++;
   },
   async fieldFocused(){
    checks++;
    if(mode==='error')throw Error('assist_capture');
    return mode!=='missing'&&(mode!=='late'||checks>1);
   },
   close(){}
  });
  try{
   await computer.preview();
   const result=computer.run({sequence:1,controlId:randomUUID(),localNavigation:true,guard(){},async revalidate(){},
    async request(payload,local){
     if(payload.step===1){if(mode!=='remote')local!(mode!=='more');return plan;}
     assert.deepEqual(payload.controls,[]);
     assert.deepEqual(payload.results,['聚焦「文本框」，已核对窗口变化']);
     return mode==='replay'?plan:{action:'answer',text:'光标已放入输入框。'};
    }});
   if(['remote','more','replay'].includes(mode))await assert.rejects(result,/assist_invalid/);
   else if(['missing','changed','error'].includes(mode))await assert.rejects(result,/assist_effect_unknown/);
   else await result;
   assert.equal(clicks,['remote','more'].includes(mode)?0:1,mode);
   if(mode==='late')assert.equal(checks,2);
   if(mode==='changed')assert.equal(checks,0);
  }finally{computer.close();}
 }
});
