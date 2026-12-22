import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {AssistTreeText,keepPrefetchStream,opensNamedPanel,panelReadStart,verifyOpeningPanel,checkedMotionFrame,dispatchVoiceStep,readAssistTree,receiptPath,receiptReadStart,verifiedClickObservation} from '../desktop/assist-capture.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import type {PanelStage} from '../desktop/voice-panel.js';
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

test('补读只等具名面板展开，普通导航、收起和非按钮不额外等待',()=>{
 for(const [label,expected] of [['展开详情',true],['显示更多',true],['显示边栏',false],['收起详情',false],['隐藏工具栏',false],['更多',false]] as const){
  const surface=voiceSurface(ref.app,'单窗',ref,[root,{...show,label}],Buffer.from('sample')).surface;
  assert.equal(opensNamedPanel(surface,click),expected,label);
 }
 const radio={...show,role:'AXRadioButton',value:'0',label:'展开详情'};
 const surface=voiceSurface(ref.app,'单窗',ref,[root,radio],Buffer.from('sample')).surface;
 assert.equal(opensNamedPanel(surface,click),false);
});

test('具名面板首读可与重绘并行，提前重绘不能绕过回执，拒绝取消和失败回执',async()=>{
 const signal=new AbortController().signal;
 const blocked=new Promise<void>(()=>{});
 assert.equal(await panelReadStart(Promise.resolve(),blocked,signal),'primary');
 let accept!:()=>void;
 const pending=new Promise<void>(resolve=>{accept=resolve;});
 let count=0;
 const ready=panelReadStart(pending,Promise.resolve(),signal).then(()=>++count);
 await new Promise(resolve=>setTimeout(resolve,45));
 assert.equal(count,0);
 accept();
 assert.equal(await ready,1);
 await assert.rejects(panelReadStart(Promise.reject(Error('no ack')),Promise.resolve(),signal),/no ack/);
 await assert.rejects(panelReadStart(Promise.resolve(),Promise.reject(Error('stale window')),signal),/stale window/);
 const cancelled=new AbortController();
 const late=panelReadStart(Promise.resolve(),blocked,cancelled.signal);
 cancelled.abort();
 await assert.rejects(late,/abort/i);
});

test('具名面板按原窗重读，重绘和旧快照不算成功，取消或权限变化立即停止',async()=>{
 const open={...show,label:'展开详情'};
 const surface=voiceSurface(ref.app,'单窗',ref,[root,open],Buffer.from('sample')).surface;
 const run=async(mode:string)=>{
  const abort=new AbortController();
  let reads=0,waits=0;
  const verified=await verifyOpeningPanel(ref,surface,click,abort.signal,async()=>{
   reads++;
   if(mode==='mounting'&&reads===1)await new Promise(resolve=>setTimeout(resolve,65));
   const id=mode==='stale'?'same':String(reads);
   const label=reads===1||mode==='noChange'||reads===2&&mode==='cancelQuiet'?open.label:'收起详情';
   return {revision:'paint',tree:await readAssistTree(ref,async()=>({
    ...full,tree_format:'elements',element_count:2,returned_element_count:2,snapshot_id:id,
    elements:[root,{...open,label,...(mode==='mounting'?{expanded:true}:{}),element_token:mode==='wrongToken'?'other:1':id+':1'}],
    window_title:mode==='changed'?'其他':full.window_title,
    window_bounds:mode==='moved'?{...full.window_bounds,x:17}:full.window_bounds
   }))};
  },async()=>{
   waits++;
   if(mode==='interrupt')abort.abort();
   if(mode==='denied')throw Error('permission');
   if(mode==='cancelQuiet'&&waits===2)abort.abort();
   return mode!=='quiet'&&mode!=='cancelQuiet';
  });
  return {verified,reads,waits};
 };
 assert.deepEqual(await run('late'),{verified:true,reads:2,waits:1});
 assert.deepEqual(await run('quiet'),{verified:true,reads:2,waits:1});
 assert.deepEqual(await run('mounting'),{verified:true,reads:2,waits:0});
 await assert.rejects(run('cancelQuiet'),/assist_cancelled/);
 for(const mode of ['stale','wrongToken'])assert.deepEqual(await run(mode),{verified:false,reads:2,waits:1});
 assert.deepEqual(await run('noChange'),{verified:false,reads:6,waits:5});
 await assert.rejects(run('denied'),/permission/);
 await assert.rejects(run('interrupt'),/assist_cancelled/);
 for(const mode of ['changed','moved'])await assert.rejects(run(mode),/assist_changed/);
 assert.equal((await run('recovered')).verified,true);
});

test('入口消失后对重复的中间状态等待重绘，读取期间已重绘时直接复查，仍需新面板证据',async()=>{
 const open={...show,label:'展开详情'};
 const surface=voiceSurface(ref.app,'单窗',ref,[root,open],Buffer.from('sample')).surface;
 const run=async(progress:boolean,stop=false)=>{
  const abort=new AbortController();
  const waits:string[]=[];
  let reads=0;
  const verified=await verifyOpeningPanel(ref,surface,click,abort.signal,async()=>{
   const id=String(++reads);
   if(reads===2)await new Promise(resolve=>setTimeout(resolve,65));
   const label=reads<3?'正在准备':'收起详情';
   return {revision:progress&&reads>1?'next':'initial',tree:await readAssistTree(ref,async()=>({
    ...full,tree_format:'elements',element_count:2,returned_element_count:2,snapshot_id:id,
    elements:[root,{...open,label,element_token:id+':1'}]
   }))};
  },async revision=>{
   waits.push(revision);
   if(stop&&reads===2)abort.abort();
   return true;
  });
  return {verified,reads,waits};
 };
 assert.deepEqual(await run(false),{verified:true,reads:3,waits:['initial','initial']});
 assert.deepEqual(await run(true),{verified:true,reads:3,waits:['initial']});
 await assert.rejects(run(false,true),/assist_cancelled/);
});

test('动态画面只用包围本帧的同窗双读，拒绝过期、复用或变化的控件',async()=>{
 const read=(id:string,extra:Record<string,unknown>={})=>readAssistTree(ref,async()=>({
  ...full,tree_format:'elements',element_count:2,returned_element_count:2,snapshot_id:id,
  elements:[root,{...show,element_token:id+':1'}],...extra
 }));
 const first=await read('first'),last=await read('last');
 const surface=voiceSurface(ref.app,last.title,ref,last.nodes,Buffer.from('moving')).surface;
 assert.notEqual(surface.image,before.image);
 assert.equal(checkedMotionFrame(ref,first,last,surface,300),true);
 for(const age of [1350,Infinity,-1,NaN])assert.equal(checkedMotionFrame(ref,first,last,surface,age),false);
 for(const invalid of [last,await read('a',{window_title:'其他窗口'}),await read('b',{max_depth:3}),
  await read('c',{window_bounds:{...full.window_bounds,x:1}}),await read('d',{elements:[root,hide]})]){
  assert.equal(checkedMotionFrame(ref,invalid,last,surface,300),false);
 }
 assert.equal(checkedMotionFrame(ref,first,await read('e',{query:'过滤'}),surface,300),false);
 await assert.rejects(read('f',{truncated:true}));
 await assert.rejects(read('g',{window_id:9}));
 await assert.rejects(read('missing',{observations:{}}));
 await assert.rejects(read('h',{elements:[root,{...show,is_password:true}]}));
 assert.equal(checkedMotionFrame(ref,first,await read('recovered'),surface,300),true);
});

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

test('直属工具栏成功派发后直接完整回读，按下态重绘不能提前读，网页保留独立投影',async()=>{
 for(const mode of ['toolbar','toolbar-timeout','page','timeout','failed']){
  const toolbar=mode.startsWith('toolbar')||mode==='failed';
  const parent={role:toolbar?'AXToolbar':'AXWebArea',depth:1,element_index:1,parent_index:0};
  const button={...show,depth:2,element_index:2,parent_index:1};
  const path=receiptPath([root,parent,button],button.element_token)!;
  let finish!:()=>void;
  const reads:string[]=[];
  const ack=new Promise<void>((resolve,reject)=>{
   finish=()=>mode==='failed'?reject(Error('assist_effect_unknown')):resolve();
  });
  const read=receiptReadStart(ack,Promise.resolve(!mode.endsWith('timeout')),path).then(reader=>reads.push(reader));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reads,mode==='page'?['isolated']:[],mode);
  finish();
  if(mode==='failed')await assert.rejects(read,/assist_effect_unknown/);
  else await read;
  assert.deepEqual(reads,mode==='failed'?[]:[toolbar?'primary':'isolated'],mode);
 }
});

test('后台窗口忽略提前重绘，派发成功后使用完整主连接，失败不做推断',async()=>{
 for(const path of [undefined,{depth:3,key:'nested'}]){
  let done!:()=>void;
  const ack=new Promise<void>(resolve=>{done=resolve;});
  const readers:string[]=[];
  const read=receiptReadStart(ack,Promise.resolve(true),path,false).then(v=>readers.push(v));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(readers,[]);
  done();
  await read;
  assert.deepEqual(readers,['primary']);
  await assert.rejects(receiptReadStart(Promise.reject(Error('unknown')),Promise.resolve(true),path,false),/unknown/);
 }
});

test('只有预取普通读取失败时保留原绑定，身份、权限、敏感信息和中断错误仍停用',()=>{
 assert.equal(keepPrefetchStream(true,Error('assist_capture')),true);
 assert.equal(keepPrefetchStream(false,Error('assist_capture')),false);
 for(const reason of ['assist_changed','assist_capture_sensitive','assist_taken_over','assist_permission','assist_effect_unknown','assist_cancelled'])
  assert.equal(keepPrefetchStream(true,Error(reason)),false);
 assert.equal(keepPrefetchStream(true,'assist_capture'),false);
});

test('工具栏完整回读可与尚未完成的重绘并行，嵌套工具栏不借用直属路径',async()=>{
 const button={...show,depth:2,element_index:2,parent_index:1};
 const bar={role:'AXToolbar',depth:1,element_index:1,parent_index:0};
 const path=receiptPath([root,bar,button],button.element_token)!;
 let wake!:()=>void;
 const redraw=new Promise<boolean>(resolve=>{wake=()=>resolve(true);});
 const chosen:string[]=[];
 const read=receiptReadStart(Promise.resolve(),redraw,path).then(reader=>chosen.push(reader));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(chosen,['primary']);
 wake();
 await read;
 assert.deepEqual(chosen,['primary']);
 const nested=receiptPath([root,{...bar,role:'AXGroup'},{...bar,depth:2,element_index:2,parent_index:1},
  {...button,depth:3,element_index:3,parent_index:2}],button.element_token)!;
 assert.equal(await receiptReadStart(Promise.resolve(),redraw,nested),'isolated');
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
 for(const change of [{failed_step:0},{total:2},{error:'denied'},{isError:true},
  {steps:[{ok:false}]},{steps:[{ok:true,error:'failed'}]},{steps:[{ok:true},{ok:true}]}]){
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
 for(const mode of ['immediate','read','missing','lateLayout','unstable','settled','revoked','held','lost','cancel','failed'] as const){
  const id=randomUUID(),probes:boolean[]=[];
  let clicks=0,plans=0,receipts=0,verified=0;
  const unstable=mode==='unstable'||mode==='settled'||mode==='revoked'||mode==='held'||mode==='lost';
  const computer=new VoiceComputer({
   async controlList(){return [{id,app:ref.app,label:ref.app,frontmost:true}];},
   async checkControl(){return true;},startControl(){},
   async observe(_id,_signal,settle=false){
    if(clicks===1){
     probes.push(settle);
     assert.equal(verified,mode==='missing'?0:1);
    }
    const png=Buffer.from('frame'+clicks);
    if(clicks===1&&probes.length===4){
     if(mode==='revoked')throw Error('assist_permission');
     if(mode==='held')computer.hold(1)();
    }
    const x=20+Math.min(probes.length,mode==='settled'?4:5);
    const reverse=mode==='lateLayout'&&probes.length>=3?{...hide,frame:{...hide.frame,x:30}}:
     mode==='lost'&&probes.length===4?show:unstable?{...hide,frame:{...hide.frame,x}}:hide;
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
     if(payload.step===2)assert.equal(probes.length,mode==='settled'?5:mode==='lateLayout'?4:mode==='missing'?2:3);
     if(payload.step===3)return {action:'answer',text:'完成'};
     local!(payload.step===2);
     return click;
    }});
   const failed=mode==='cancel'||mode==='failed';
   if(mode==='cancel')await assert.rejects(run,/assist_cancelled/);
   else if(mode==='revoked')await assert.rejects(run,/assist_permission/);
   else if(mode==='held'||failed)await assert.rejects(run,/assist_effect_unknown/);
   else if(mode==='unstable'||mode==='lost')assert.deepEqual(await run,{partial:{verifiedSteps:1,issue:'capture'}});
   else await run;
   const stopped=unstable&&mode!=='settled';
   const count=mode==='unstable'||mode==='settled'?5:unstable||mode==='lateLayout'?4:mode==='missing'?2:3;
   assert.deepEqual(probes,failed?[]:Array.from({length:count},(_,i)=>i===0),mode);
   assert.equal(receipts,unstable||mode==='immediate'?0:1);
   assert.equal(verified,failed?0:stopped?1:2);
   assert.equal(plans,stopped||failed?1:3);
   assert.equal(clicks,stopped||failed?1:2);
  }finally{computer.close();}
 }
});

test('面板复核延续首读进度，只跳过已到达的重绘等待，拒绝点击前或首读的旧快照',async t=>{
 const open={...show,label:'展开详情'};
 const source=voiceSurface(ref.app,'单窗',ref,[root,open],Buffer.from('sample')).surface;
 const miss={source:'old',observed:'first',paint:'p1'};
 let now=0;
 t.mock.method(performance,'now',()=>now);
 async function run(mode:string){
  const waits:string[]=[];
  let calls=0;
  const stop=new AbortController();
  const valid=await verifyOpeningPanel(ref,source,click,stop.signal,async()=>{
   now+=80;
   const n=++calls;
   const id=mode==='first'||mode==='old'?mode:String(n);
   const node=n===1&&mode!=='first'&&mode!=='old'?open:{...open,label:'收起详情'};
   const tree=await readAssistTree(ref,async()=>({...full,tree_format:'elements',element_count:2,returned_element_count:2,
    snapshot_id:id,window_title:'单窗',elements:[root,{...node,element_token:id+':1'}]}));
   if(mode==='cancel')stop.abort();
   return {tree,revision:mode==='quiet'?'p1':'p2'};
  },async revision=>{waits.push(revision);return true;},miss);
  return {valid,calls,waits};
 }
 assert.deepEqual(await run('advance'),{valid:true,calls:2,waits:[]});
 assert.deepEqual(await run('quiet'),{valid:true,calls:2,waits:['p1']});
 for(const old of ['first','old'])assert.deepEqual(await run(old),{valid:false,calls:1,waits:[]});
 await assert.rejects(run('cancel'),/assist_cancelled/);
});

test('仅已开始加载的新面板可在耗时首读后再核一次，首现计时不放行半成品、旧快照或取消',async t=>{
 let now=0;
 t.mock.method(performance,'now',()=>now);
 const item=(role:string,label:string,index:number,x:number,y:number,w:number,h:number)=>({
  role,label,enabled:true,element_index:index,element_token:'old:'+index,actions:['AXPress'],frame:{x,y,w,h},
  in_web_content:true,parent_index:1
 });
 const page={...item('AXWebArea','单窗',1,0,40,640,440),parent_index:0};
 const link=item('AXLink','图集',2,15,60,80,40);
 const button=item('AXButton','图集',3,597,435,34,32);
 const back=item('AXButton','收起',3,597,120,34,34);
 const menu=item('AXButton','分组',4,563,120,34,34);
 const body=item('AXTextArea','描述',5,400,230,230,32);
 const source=voiceSurface(ref.app,'单窗',ref,[root,page,link,button],Buffer.from('before')).surface;
 const run=async(mode:string)=>{
  now=0;
  const cancel=new AbortController(),marks:string[]=[];
  let reads=0;
  const miss={source:'old',observed:'first',paint:'p0',timing:{start:0,seen:new Set<PanelStage>()}};
  const verified=await verifyOpeningPanel(ref,source,click,cancel.signal,async()=>{
   const start=now,tail=mode.startsWith('tail');
   reads++;
   now+=mode==='tailBudget'&&reads<6?112:tail?70:reads===1?560:90;
   const snapshot=reads===2&&mode==='stale'||reads===7&&mode==='tailOld'?'first':'snap'+reads;
   const controls=tail?(reads<6||mode==='tailEmpty'?[]:reads===6?[back,menu]:
    mode==='tailSplit'?[{...body,element_index:3}]:[back,menu,body]):mode==='stalled'?[button]:
    reads===2&&mode!=='partial'?[back,menu,body]:[back,menu];
   const elements=[root,...[page,link,...controls].map(n=>({...n,element_token:snapshot+':'+n.element_index}))];
   const tree=await readAssistTree(ref,async()=>({...full,elements,tree_format:'elements',element_count:elements.length,
    returned_element_count:elements.length,total_element_count:elements.length,snapshot_id:snapshot}));
   if(reads===2&&mode==='abort'||reads===7&&mode==='tailAbort')cancel.abort();
   return {tree,revision:'p'+reads,walk:tail?{start,end:now-10}:undefined};
  },async revision=>{
   if(mode==='tailReady')assert.fail('an advancing paint during a slow walk must not block on another frame');
   return true;
  },miss,(event,elapsed)=>marks.push(event+'-'+elapsed));
  return {verified,reads,marks};
 };
 const initial=['panelLauncherGone-560','panelInverse-560'];
 assert.deepEqual(await run('ready'),{verified:true,reads:2,marks:[...initial,'panelBody-650']});
 assert.deepEqual(await run('stalled'),{verified:false,reads:1,marks:[]});
 for(const mode of ['partial','stale'])assert.deepEqual(await run(mode),{verified:false,reads:2,marks:initial});
 await assert.rejects(run('abort'),/assist_cancelled/);
 const published=['panelLauncherGone-70','panelInverse-420','panelPriorRead-350','panelBodyReadStart-420','panelBodyReadEnd-480','panelBody-490'];
 assert.deepEqual(await run('tailReady'),{verified:true,reads:7,marks:published});
 assert.deepEqual(await run('tailSplit'),{verified:false,reads:7,marks:published});
 assert.deepEqual(await run('tailEmpty'),{verified:false,reads:6,marks:published.slice(0,1)});
 assert.deepEqual(await run('tailBudget'),{verified:false,reads:6,marks:['panelLauncherGone-112','panelInverse-630']});
 assert.deepEqual(await run('tailOld'),{verified:false,reads:7,marks:published.slice(0,2)});
 await assert.rejects(run('tailAbort'),/assist_cancelled/);
});
