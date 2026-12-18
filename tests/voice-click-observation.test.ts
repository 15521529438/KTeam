import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {AssistTreeText,dispatchVoiceStep,receiptPath,receiptReadStart,verifiedClickObservation} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {matchesReceiptTarget,navigationReceiptTarget,voiceSurface} from '../desktop/voice-controls.js';

const ref={pid:5,window:7,app:'测试',x:0,y:0,width:640,height:480};
const root={role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0};
const show={role:'AXButton',label:'显示边栏',enabled:true,actions:['AXPress'],frame:{x:10,y:10,w:80,h:28},
 depth:1,parent_index:0,element_index:1,element_token:'old:1'};
const hide={...show,label:'隐藏边栏',element_token:'fresh:1'};
const before=voiceSurface(ref.app,'单窗',ref,[root,show],Buffer.from('sample')).surface;
const click={action:'click',id:1} as const;
const full={pid:5,window_id:7,window_title:'单窗',snapshot_id:'fresh',elements:[root,hide],total_element_count:2,
 elements_complete:true,window_bounds:{x:0,y:0,width:640,height:480},truncated:false};

test('快速回读沿用同窗按钮的祖先路径，不信任旧索引、循环或重复令牌',()=>{
 const page={role:'AXWebArea',depth:2,element_index:1,parent_index:0};
 const old={...show,element_index:2,parent_index:1,depth:3};
 const first=receiptPath([root,page,old],old.element_token)!;
 assert.equal(first.depth,2);
 const fresh={...hide,element_index:3,parent_index:2,depth:3};
 const shifted=[root,{}, {...page,element_index:2},fresh];
 assert.deepEqual(receiptPath(shifted,fresh.element_token),first);
 assert.notEqual(receiptPath([root,{...page,role:'AXToolbar'},old],old.element_token)?.key,first.key);
 for(const diff of [{depth:10},{parent_index:2},{parent_index:-1},{enabled:false},{element_index:1},{role:'AXStaticText'}]){
  assert.equal(receiptPath([root,page,{...old,...diff}],old.element_token),undefined);
 }
 assert.equal(receiptPath([root,page,old,old],old.element_token),undefined);
 assert.equal(receiptPath([{...root,subrole:'AXDialog'},page,old],old.element_token),undefined);
 assert.equal(receiptPath(shifted,old.element_token),undefined);
});

test('浏览器工具栏回读至少包含第二层的按钮，区分网页和嵌套容器',()=>{
 const toolbar={role:'AXToolbar',depth:1,element_index:1,parent_index:0};
 const field={...show,depth:2,element_index:2,parent_index:1};
 const first=receiptPath([root,toolbar,field],field.element_token)!;
 assert.equal(first.depth,2);
 const reversed={...field,label:hide.label,element_token:hide.element_token};
 assert.deepEqual(receiptPath([root,toolbar,reversed],reversed.element_token),first);
 for(const replacement of [{...toolbar,role:'AXWebArea'},{...toolbar,role:'AXGroup'}]){
  const other=receiptPath([root,replacement,field],field.element_token)!;
  assert.equal(other.depth,2);
  assert.notEqual(other.key,first.key);
 }
 assert.equal(receiptPath([root,{...toolbar,role:'AXGroup'},
  {...toolbar,element_index:2,parent_index:1,depth:2},{...field,element_index:3,parent_index:2,depth:3}],
  field.element_token)?.depth,2);
});

test('工具栏按下态重绘不能消耗单次投影，派发失败时不能读，网页保留提前只读复核',async()=>{
 for(const mode of ['toolbar','page','timeout','failed']){
  const parent={role:mode==='toolbar'||mode==='failed'?'AXToolbar':'AXWebArea',depth:1,element_index:1,parent_index:0};
  const button={...show,depth:2,element_index:2,parent_index:1};
  const path=receiptPath([root,parent,button],button.element_token)!;
  let finish!:()=>void,reads=0;
  const ack=new Promise<void>((resolve,reject)=>{
   finish=()=>mode==='failed'?reject(Error('assist_effect_unknown')):resolve();
  });
  const read=receiptReadStart(ack,Promise.resolve(mode!=='timeout'),path).then(()=>{reads++;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,mode==='page'?1:0,mode);
  finish();
  if(mode==='failed')await assert.rejects(read,/assist_effect_unknown/);
  else await read;
  assert.equal(reads,mode==='failed'?0:1,mode);
 }
});

test('原生复核只绑定唯一可见的可逆按钮，保留屏幕原点和逆操作间距',()=>{
 const bounds={...ref,x:-1280,y:36};
 const node={...show,label:'显示 边栏',frame:{x:-1200,y:80,w:80,h:28}};
 const select=(...nodes:unknown[])=>navigationReceiptTarget(
  voiceSurface(ref.app,'单窗',bounds,[root,...nodes],Buffer.alloc(0)).surface,click,bounds);
 assert.deepEqual(select(node),{...node.frame,label:node.label,inverse:'隐藏 边栏'});
 assert.equal(select(node,{...node,element_token:'other'}),undefined);
 assert.equal(select(node,{...node,label:'隐藏边栏',element_token:'inverse'}),undefined);
 for(const bad of [{role:'AXCheckBox'},{label:'展开订单'},{label:'确认发送'},{visible:false},
  {enabled:false},{actions:[]},{element_token:undefined},{frame:{...node.frame,x:-1281}}]){
  assert.equal(select({...node,...bad}),undefined);
 }
});

test('窗口重绘只允许复用同一位置同一状态的原生回执绑定，仍以最新控件树为准',()=>{
 const bound=navigationReceiptTarget(before,click,ref)!;
 const matched=(node:unknown)=>matchesReceiptTarget(bound,
  voiceSurface(ref.app,'单窗',ref,[root,node],Buffer.from('redraw')).surface,click,ref);
 assert.equal(matched({...show,element_token:'new:1'}),true);
 for(const other of [hide,{...show,label:'显示工具栏'},{...show,frame:{...show.frame,x:11}},
  {...show,frame:{...show.frame,w:79}},{...show,enabled:false},{...show,element_token:undefined}]){
  assert.equal(matched(other),false);
 }
});

test('点击回包显示部分失败或额外步骤时禁止进入独立取树',async()=>{
 for(const change of [{failed_step:0},{total:2}]){
  let sent=0;
  await assert.rejects(dispatchVoiceStep(new AbortController().signal,undefined,async()=>{
   sent++;
   return {structuredContent:{ok:true,executed:1,...change}};
  }),/assist_effect_unknown/);
  assert.equal(sent,1);
 }
});

test('随点击回传的 AX 必须是同窗新快照、未经筛选的完整树和唯一可见反向目标',async()=>{
 const text=new AssistTreeText();
 const verify=(observation:unknown,patch={})=>verifiedClickObservation(
  {ok:true,executed:1,observation,...patch},ref,before,click,'old',text);
 assert.ok(await verify(full));
 const wrapper={ok:true,tool:'get_window_state',state:full};
 assert.ok(await verify(wrapper,{total:1,failed_step:null}));
 for(const change of [{ok:false},{tool:'click'},{state:null},{elements:[]},{error:'partial'}]){
  assert.equal(await verify({...wrapper,...change}),false);
 }
 for(const change of [{total:2},{failed_step:0}])assert.equal(await verify(wrapper,change),false);
 for(const patch of [{ok:false},{executed:0},{executed:2}])assert.equal(await verify(full,patch),false);
 for(const change of [
  {pid:4},{window_id:8},{window_title:'另一窗'},{window_bounds:{...ref,width:650}},
  {window_bounds:undefined},{elements_complete:undefined},{elements_complete:false},{tree_format:'summary'},{returned_element_count:1},{truncated:true},{snapshot_id:'old'},{snapshot_id:undefined},{total_element_count:3},
  {since:'latest'},{query:'隐藏'},{diff:[]},{truncation_reason:'over_budget'},{degraded:true},
  {observations_truncated:true},{observations:[{role:'AXTextField',is_password:true}]},
  {observations:[{role:'AXSheet'}]},{observations:[{value:'验证码'}]},
  {elements:[root,show]},{elements:[root,{...hide,element_index:2}]},
  {elements:[root,{...hide,element_token:undefined}]},{elements:[root,{...hide,visible:false}]},
  {elements:[root,hide,{...hide,element_index:2}],total_element_count:3},
 ]){
  const state={...full,...change};
  assert.equal(await verify(state),false,JSON.stringify(change));
  assert.equal(await verify({...wrapper,state}),false,JSON.stringify(change));
 }
 assert.equal(await verify(undefined),false);
});

test('末步消费即时回执，缺证、打断后恢复或审批切换都只重读，不重发点击',async()=>{
 for(const mode of ['immediate','missing','held','duringRead','interrupt','noLocal'] as const){
  const id=randomUUID();
  let clicks=0,reads=0,receipts=0,confirmations=0;
  const measured:number[]=[];
  const computer=new VoiceComputer({
   async controlList(){return [{id,app:ref.app,label:ref.app,frontmost:true}];},
   async observe(){
    reads++;
    const png=Buffer.from('frame'+reads);
    const surface=voiceSurface(ref.app,'单窗',ref,[root,clicks?hide:show],png).surface;
    return {app:ref.app,frame:{width:64,height:48,png},surface};
   },
   async perform(_id,_before,_action,_signal,dispatch,_old,_watch,receipt){
    dispatch!();
    clicks++;
    if(mode==='noLocal'){assert.equal(receipt,undefined);return;}
    assert.ok(receipt);
    if(mode!=='missing'&&mode!=='duringRead')receipt(86);
    if(mode==='held')computer.hold(1)();
    if(mode==='interrupt')computer.interrupt();
   },
   async localReceipt(){
    receipts++;
    if(mode==='duringRead')computer.hold(1)();
    return true;
   },
   close(){}
  });
  try{
   await computer.preview();
   const result=computer.run({sequence:1,controlId:randomUUID(),localNavigation:true,
    guard(){},async revalidate(){},
    notify({approval}){if(approval){confirmations++;computer.decide(1,approval.id,true);}},
    metric(name,elapsed){if(name==='localReceipt')measured.push(elapsed!);},
    async request(payload,local,claim){
     if(payload.step===1){
      if(mode==='noLocal')await claim!();else local!(true);
      return click;
     }
     if(mode!=='noLocal')assert.deepEqual(payload.controls,[]);
     return {action:'answer',text:'已核对'};
    }});
   if(mode==='interrupt')await assert.rejects(result,/assist_cancelled/);
   else await result;
   if(mode==='immediate')assert.deepEqual(measured,[86]);
   if(mode==='duringRead')assert.deepEqual(measured,[]);
   assert.equal(receipts,mode==='missing'||mode==='held'||mode==='duringRead'?1:0);
   assert.equal(confirmations,1);
   assert.equal(clicks,1);
   assert.equal(reads,mode==='noLocal'||mode==='duringRead'?3:2);
  }finally{computer.close();}
 }
});

test('中间步骤以正向变化核验一次，继续前仍要两次稳定复核，证据缺失、接管或画面不稳不重放',async()=>{
 for(const mode of ['immediate','read','missing','unstable','cancel','failed'] as const){
  const id=randomUUID(),probes:boolean[]=[];
  let clicks=0,plans=0,receipts=0,verified=0;
  const unstable=mode==='unstable';
  const computer=new VoiceComputer({
   async controlList(){return [{id,app:ref.app,label:ref.app,frontmost:true}];},
   async checkControl(){return true;},startControl(){},
   async observe(_id,_signal,settle=false){
    if(clicks===1){
     probes.push(settle);
     assert.equal(verified,mode==='missing'?0:1);
    }
    const png=Buffer.from('frame'+clicks);
    const reverse=unstable?{...hide,frame:{...hide.frame,x:20+probes.length}}:hide;
    const surface=voiceSurface(ref.app,'单窗',ref,[root,clicks===1?reverse:show],png).surface;
    return {app:ref.app,frame:{width:64,height:48,png},surface,native:true,revision:String(clicks),capturedAt:performance.now()};
   },
   async perform(_id,_b,_a,_s,dispatch,_prior,_watch,receipt){
    assert.ok(receipt);
    dispatch!();
    clicks++;
    if(clicks===2||unstable||mode==='immediate')receipt(70);
   },
   async localReceipt(){
    receipts++;
    assert.equal(clicks,1);
    if(mode==='cancel')computer.interrupt();
    if(mode==='failed')throw Error('assist_capture');
    return mode!=='missing';
   },close(){}
  });
  try{
   await computer.preview();
   computer.startControl();
   const run=computer.run({sequence:1,controlId:randomUUID(),localNavigation:true,quickNavigation:true,
    guard(){},async revalidate(){},
    metric(name){if(name==='verified')verified++;},
    async request(payload,local){
     plans++;
     assert.equal(verified,plans-1);
     if(payload.step===2)assert.equal(probes.length,2);
     if(payload.step===3)return {action:'answer',text:'完成'};
     local!(payload.step===2);
     return click;
    }});
   const failed=mode==='cancel'||mode==='failed';
   if(mode==='cancel')await assert.rejects(run,/assist_cancelled/);
   else if(unstable||failed)await assert.rejects(run,/assist_effect_unknown/);
   else await run;
   assert.deepEqual(probes,failed?[]:unstable?[true,false,false]:[true,false]);
   assert.equal(receipts,unstable||mode==='immediate'?0:1);
   assert.equal(verified,failed?0:unstable?1:2);
   assert.equal(plans,unstable||failed?1:3);
   assert.equal(clicks,unstable||failed?1:2);
  }finally{computer.close();}
 }
});
