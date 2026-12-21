import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AssistImageGuard,overlapDisclosureRead,canReadWebInverse,readAssistTree,toolbarReceipt,webButtonReceipt,webExpansionAfterAck,webExpansionDelay,verifiedNavigationObservation} from '../desktop/assist-capture.js';
import {voiceSurface} from '../desktop/voice-controls.js';

const ref={pid:5,window:7,app:'测试',x:0,y:0,width:640,height:480};
const root={role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0};
const bar={role:'AXToolbar',parent_index:0,depth:1,element_index:1,frame:{x:0,y:0,w:640,h:48}};
const button={role:'AXButton',label:'显示边栏',enabled:true,actions:['AXPress'],frame:{x:10,y:10,w:28,h:28},
 depth:2,parent_index:1,element_index:2,element_token:'old:2'};
const menu={role:'AXMenuButton',depth:2,parent_index:1,element_index:3,frame:{x:48,y:10,w:28,h:28}};
const hide={...button,label:'隐藏边栏',element_index:3,element_token:'fresh:3',frame:{...button.frame,x:197.5}};
const previous=[root,bar,button,menu],current=[root,bar,{...menu,element_index:2},hide];
const click={action:'click',id:1} as const;
const before=voiceSurface(ref.app,'单窗',ref,previous,Buffer.from('sample')).surface;
function state(elements:unknown[],snapshot_id:string){
 return {pid:5,window_id:7,window_title:'单窗',snapshot_id,elements,total_element_count:elements.length,
  tree_format:'elements',elements_complete:false,element_count:elements.length,returned_element_count:elements.length,truncated:false};
}

test('只有支持同批观察且原观察识别到直接工具栏导航时才省略原生预绑定',async()=>{
 const images=new AssistImageGuard();
 const tree=await readAssistTree(ref,async()=>state(previous,'old'));
 const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,Buffer.from('sample'));
 assert.equal(images.preferToolbar(true,surface,click),false);
 images.noteToolbar(ref,tree,surface,tokens);
 assert.equal(images.preferToolbar(true,surface,click),true);
 assert.equal(images.preferToolbar(false,surface,click),false);
 assert.equal(images.preferToolbar(true,surface,{...click,id:2}),false);
 assert.equal(images.preferToolbar(true,{...surface},click),false);
 assert.equal(new AssistImageGuard().preferToolbar(true,surface,click),false);
 for(const change of [{role:'AXGroup'},{visible:false}]){
  const nodes=[root,{...bar,...change},button,menu];
  images.noteToolbar(ref,{...tree,nodes},surface,tokens);
  assert.equal(images.preferToolbar(true,surface,click),false);
 }
 images.noteToolbar(ref,tree,surface,tokens);
 assert.equal(images.preferToolbar(true,surface,click),true);
 assert.equal(toolbarReceipt(ref,{...tree,entrySnapshot:'fresh'},button.element_token),undefined);
});

test('原窗直接工具栏的同批反向状态允许水平移动和按钮重排，禁止旧快照、越权和歧义',async()=>{
 const tree=await readAssistTree(ref,async()=>state(previous,'old'));
 const prior=toolbarReceipt(ref,tree,button.element_token)!;
 assert.ok(prior);
 assert.equal(toolbarReceipt(ref,tree,'another:2'),undefined);
 assert.equal(toolbarReceipt(ref,{...tree,bounds:{...ref,x:100}},button.element_token),undefined);
 assert.equal(toolbarReceipt(ref,{...tree,nodes:[...previous,bar]},button.element_token),undefined);
 const verify=(nodes:unknown[]=current,change:Record<string,unknown>={},outer:Record<string,unknown>={})=>
  verifiedNavigationObservation({ok:true,executed:1,total:1,failed_step:null,
   observation:{ok:true,tool:'get_window_state',state:{...state(nodes,'fresh'),...change}},...outer},ref,before,click,prior);
 assert.equal(await verify(),true);
 assert.equal(await verify(current,{max_depth:2}),true);
 for(const outer of [{ok:false},{executed:0},{executed:2},{failed_step:0},{total:2},{observation:{}},{observe:{}}]){
  assert.equal(await verify(current,{},outer),false);
 }
 for(const change of [{window_title:'新窗'},{window_bounds:{...ref,x:20}},{query:'隐藏'},{since:'old'},{snapshot_id:'old'},
  {diff:true},{returned_element_count:3},{max_depth:4},{tree_format:'text'},{error:'failed'},{ax_host_window_id:7}]){
  assert.equal(await verify(current,change),false);
 }
 for(const change of [{label:'显示边栏'},{label:'隐藏标签栏'},{enabled:false},{hidden:true},{visible:false},{identifier:'x'},
  {frame:{...hide.frame,y:11}},{frame:{...hide.frame,x:631}},{frame:{...hide.frame,h:26}},{parent_index:0},
  {role:'AXMenuButton'},{actions:[]},{element_token:'old:3'}]){
  assert.equal(await verify([...current.slice(0,3),{...hide,...change}]),false);
 }
 for(const change of [{role:'AXGroup'},{frame:{...bar.frame,w:600}},{identifier:'other'},{hidden:true}]){
  assert.equal(await verify([root,{...bar,...change},...current.slice(2)]),false);
 }
 assert.equal(await verify([...current,{...hide,element_index:4,element_token:'fresh:4'}]),false);
 assert.equal(await verify([...current.slice(0,2),{...menu,element_index:2,role:'AXTextField'},hide]),false);
 for(const bad of [{truncated:true},{pid:9},{window_id:8},{degraded:true},{observations_truncated:true}]){
  await assert.rejects(verify(current,bad),/assist_capture/);
 }
 await assert.rejects(verify([...current,{role:'AXSecureTextField',depth:1,element_index:4,parent_index:0}]),/assist_capture/);
 assert.equal(await verify(),true);
});

test('整窗网页直属开关必须在同一位置出现唯一反向控件，不接受局部观察或嵌套网页',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const target={...button,depth:3};
 const inverse={...target,label:'隐藏边栏',element_token:'fresh:2'};
 const rows=[root,area,target];
 const surface=voiceSurface(ref.app,'单窗',ref,rows,Buffer.from('first')).surface;
 const tree=await readAssistTree(ref,async()=>state(rows,'old'));
 const prior=webButtonReceipt(ref,tree,target.element_token)!;
 assert.ok(prior);
 assert.equal(toolbarReceipt(ref,tree,target.element_token),undefined);
 assert.equal(webButtonReceipt(ref,{...tree,nodes:[...rows,area]},target.element_token),undefined);
 const verify=(nodes:unknown[],change:Record<string,unknown>={})=>verifiedNavigationObservation(
  {ok:true,executed:1,total:1,observation:{ok:true,tool:'get_window_state',state:{...state(nodes,'fresh'),...change}}},
  ref,surface,click,prior);
 const now=[root,area,inverse];
 assert.ok(await verify(now));
 for(const change of [{query:'隐藏'},{max_depth:3},{snapshot_id:'old'},{window_title:'换窗'},
    {returned_element_count:2},{window_bounds:{...ref,y:1}}])assert.equal(await verify(now,change),false);
 for(const bad of [{role:'AXGroup'},{frame:{...area.frame,h:400}},{hidden:true},{identifier:'changed'}])
  assert.equal(await verify([root,{...area,...bad},inverse]),false);
 for(const bad of [{element_token:'old:2'},{parent_index:0},{enabled:false},{label:'显示边栏'},
   {identifier:'new'},{frame:{...target.frame,x:17}}])assert.equal(await verify([root,area,{...inverse,...bad}]),false);
 assert.equal(await verify([...now,{...inverse,element_index:3,element_token:'fresh:3'}]),false);
 await assert.rejects(verify(now,{truncated:true}),/assist_capture/);
 await assert.rejects(verify(now,{pid:61}),/assist_capture/);
 assert.ok(await verify(now));
});

test('网页按钮只有在中心不变、等比小幅缩放且出现新反向状态时才采纳同批回执',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const full={x:80,y:24,w:32,h:32},pressed={x:82,y:26,w:28,h:28};
 async function observe(a:typeof full,b:typeof full,patch:Record<string,unknown>={}){
  const target={...button,depth:3,frame:a};
  const rows=[root,area,target];
  const surface=voiceSurface(ref.app,'单窗',ref,rows,Buffer.from('first')).surface;
  const tree=await readAssistTree(ref,async()=>state(rows,'old'));
  const prior=webButtonReceipt(ref,tree,target.element_token)!;
  const inverse={...target,frame:b,label:'隐藏边栏',element_token:'fresh:2',...patch};
  return verifiedNavigationObservation({ok:true,executed:1,total:1,
   observation:{ok:true,tool:'get_window_state',state:state([root,area,inverse],'fresh')}},ref,surface,click,prior);
 }
 assert.ok(await observe(full,pressed));
 assert.ok(await observe(pressed,full));
 for(const box of [{...pressed,x:83},{...pressed,y:26.5},{...pressed,x:80,w:32},
   {x:83,y:27,w:26,h:26}])assert.equal(await observe(full,box),false);
 assert.equal(await observe({x:0,y:0,w:12,h:12},{x:1,y:1,w:10,h:10}),false);
 for(const change of [{identifier:'other'},{label:'显示边栏'},{element_token:'old:2'},{enabled:false}])
  assert.equal(await observe(full,pressed,change),false);
});

test('网页按下动画只允许同位置补读一次，缺少新快照、原窗或唯一反向按钮均不成功',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const target={...button,depth:3};
 const rows=[root,area,target];
 const surface=voiceSurface(ref.app,'单窗',ref,rows,Buffer.from('first')).surface;
 const tree=await readAssistTree(ref,async()=>state(rows,'old'));
 const prior=webButtonReceipt(ref,tree,target.element_token)!;
 const frame=(id:string,label:string,patch:Record<string,unknown>={})=>
  state([root,area,{...target,label,element_token:id+':2',...patch}],id);
 const press=frame('press',target.label);
 const after=frame('final','隐藏边栏');
 let reads=0;
 const verify=(first=press,next:Record<string,unknown>=after)=>verifiedNavigationObservation(
  {ok:true,executed:1,total:1,observation:{ok:true,tool:'get_window_state',state:first}},
  ref,surface,click,prior,async args=>{
   assert.equal(args.pid,ref.pid);
   assert.equal(args.window_id,ref.window);
   assert.equal(args.include_screenshot,false);
   assert.equal(args.query,undefined);
   reads++;
   return next;
  });
 assert.equal(await verify(after),true);
 assert.equal(await verify(frame('press',target.label,{frame:{...target.frame,x:20}})),false);
 assert.equal(await verify(frame('old',target.label)),false);
 assert.equal(reads,0);
 assert.equal(await verify(),true);
 assert.equal(reads,1);
 assert.equal(await verify(press,frame('final',target.label)),false);
 assert.equal(reads,2);
 for(const id of ['old','press'])assert.equal(await verify(press,frame(id,'隐藏边栏')),false);
 assert.equal(await verify(press,{...after,window_title:'新窗口'}),false);
 await assert.rejects(verify(press,{...after,pid:2048}),/assist_capture/);
 await assert.rejects(verify(press,{...after,truncated:true}),/assist_capture/);
});

test('整窗网页反向读取只依赖已授权读取器和匿名控件，不依赖前后台提示',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const target={...button,depth:3};
 const tree=await readAssistTree(ref,async()=>state([root,area,target],'old'));
 const site=webButtonReceipt(ref,tree,target.element_token);
 assert.ok(site);
 const toolbar=toolbarReceipt(ref,await readAssistTree(ref,async()=>state(previous,'old')),button.element_token);
 assert.ok(toolbar);
 for(const hint of [{frontmost:true},{frontmost:false},{}]){
  const reader={...hint,webReader:true};
  assert.equal(canReadWebInverse(site,reader),true);
  assert.equal(canReadWebInverse(site,{...hint,webReader:false}),false);
  assert.equal(canReadWebInverse(toolbar,reader),false);
  assert.equal(canReadWebInverse(undefined,reader),false);
 }
 assert.equal(canReadWebInverse(site,undefined),false);
 for(const change of [{identifier:'id'},{subrole:'AXSpecial'}]){
  for(const nodes of [[root,{...area,...change},target],[root,area,{...target,...change}]]){
   const named=webButtonReceipt(ref,{...tree,nodes},target.element_token);
   assert.ok(named);
   assert.equal(canReadWebInverse(named,{webReader:true,frontmost:false}),false);
  }
 }
 assert.equal(canReadWebInverse(site,{webReader:true}),true);
});

test('后台整窗按钮仅在一次有效投递后采信原生反向状态，否则只读复核，取消不得接纳晚到结果',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const target={...button,depth:3,label:'隐藏边栏'};
 const entries=[root,area,target];
 const surface=voiceSurface(ref.app,'单窗',ref,entries,Buffer.from('first')).surface;
 const tree=await readAssistTree(ref,async()=>state(entries,'old'));
 const site=webButtonReceipt(ref,tree,target.element_token)!;
 const ack={ok:true,executed:1,total:1};
 const stop=new AbortController();
 let calls=0,reads=0;
 const verify=(reply:Record<string,unknown>,proven:boolean,abort=false)=>verifiedNavigationObservation(
  reply,ref,surface,click,site,async()=>{
   reads++;
   return state([root,area,{...target,label:'显示边栏',element_token:'new:2'}],'new');
  },{sent:1,at:2,signal:stop.signal,webInverse:async()=>{
   calls++;
   if(abort)stop.abort();
   return proven;
  }});
 for(const bad of [{executed:2},{failed_step:0},{error:true},{observation:{}},{window_state:{}}])
  assert.equal(await verify({...ack,...bad},true),false);
 assert.equal(calls,0);
 assert.equal(await verify(ack,true),true);
 assert.equal(reads,0);
 assert.equal(await verify(ack,false),true);
 assert.equal(reads,1);
 await assert.rejects(verify(ack,true,true),/assist_cancelled/);
 assert.equal(calls,3);
 assert.equal(reads,1);
});

test('网页展开仅在投递预算内等待绘制，已耗时和慢回执不重复等待',()=>{
 assert.equal(webExpansionDelay(100,320,320),24);
 assert.equal(webExpansionDelay(100,320,333),11);
 assert.equal(webExpansionDelay(100,363,365),10);
 assert.equal(webExpansionDelay(100,409,409),0);
 assert.equal(webExpansionDelay(100,320,380),0);
});

test('整窗网页直属展开在单次点击确认后读取，旧状态、歧义回包和权限丢失都不能证明成功',async()=>{
 const area={...bar,role:'AXWebArea',depth:2,frame:{x:0,y:0,w:640,h:480}};
 const target={...button,depth:3},entries=[root,area,target];
 const surface=voiceSurface(ref.app,'单窗',ref,entries,Buffer.from('first')).surface;
 const tree=await readAssistTree(ref,async()=>state(entries,'old'));
 const site=webButtonReceipt(ref,tree,target.element_token)!;
 const toolbar=toolbarReceipt(ref,await readAssistTree(ref,async()=>state(previous,'old')),button.element_token)!;
 assert.ok(webExpansionAfterAck(site,target.label));
 assert.ok(webExpansionAfterAck(site,'展开工具栏'));
 for(const label of ['隐藏边栏','收起工具栏','显示密码','展开详情',undefined])
  assert.equal(webExpansionAfterAck(site,label),false);
 assert.equal(webExpansionAfterAck(toolbar,target.label),false);
 assert.equal(webExpansionAfterAck(undefined,target.label),false);

 const ack={ok:true,executed:1,total:1};
 const timing={sent:performance.now()-120,at:performance.now()-100,signal:new AbortController().signal};
 const stop=new AbortController();
 const pending=verifiedNavigationObservation(ack,ref,surface,click,site,async()=>assert.fail('中断后不得读取'),
  {sent:performance.now(),at:performance.now(),signal:stop.signal});
 stop.abort();
 await assert.rejects(pending,/assist_cancelled/);
 const inverse={...target,label:'隐藏边栏',element_token:'fresh:2'};
 const changed=state([root,area,inverse],'fresh');
 let reads=0;
 const verify=(response:Record<string,unknown>,next:Record<string,unknown>=changed)=>
  verifiedNavigationObservation(response,ref,surface,click,site,async args=>{
   reads++;
   assert.equal(args.pid,ref.pid);
   assert.equal(args.window_id,ref.window);
   assert.equal(args.include_screenshot,false);
   for(const key of ['max_depth','query','since','steps'])assert.ok(!(key in args));
   return next;
  },timing);
 for(const patch of [{ok:false},{executed:0},{executed:2},{failed_step:0},{total:2},{error:'failed'},
  {observation:{ok:true,tool:'get_window_state',state:changed}},{observe:{}},{window_state:changed}])
  assert.equal(await verify({...ack,...patch}),false);
 assert.equal(reads,0);
 assert.equal(await verify(ack,state([root,area,{...target,element_token:'fresh:2'}],'fresh')),false);
 assert.equal(reads,2);
 assert.ok(await verify(ack));
 assert.equal(reads,3);
 const press=state([root,area,{...target,element_token:'pressed:2'}],'pressed');
 const queue=[press,changed];
 assert.ok(await verifiedNavigationObservation(ack,ref,surface,click,site,async()=>queue.shift()!,timing));
 assert.equal(queue.length,0);
 let retry=false;
 await assert.rejects(verifiedNavigationObservation(ack,ref,surface,click,site,async()=>{
  if(retry)throw Error('assist_permission');
  retry=true;
  return press;
 },timing),/assist_permission/);
 for(const patch of [{max_depth:3},{snapshot_id:'old'},{query:'边栏'},{window_title:'另一窗口'}])
  assert.equal(await verify(ack,{...changed,...patch}),false);
 assert.equal(await verify(ack,state([root,area,inverse,{...inverse,element_index:3,element_token:'fresh:3'}],'fresh')),false);
 await assert.rejects(verify(ack,{...changed,pid:6}),/assist_capture/);
 await assert.rejects(verify(ack,{...changed,truncated:true}),/assist_capture/);
 await assert.rejects(verifiedNavigationObservation(ack,ref,surface,click,site,
  async()=>{throw Error('assist_permission');},timing),/assist_permission/);
 assert.ok(await verify(ack));
});

test('慢投递的原窗读取与回执并行，未收到成功回执或画面版本已变时丢弃预读',async()=>{
 for(const mode of ['ready','press','late','lost','abort','changed','during','expired','permission','recovered']){
  const stop=new AbortController();
  let resolve!:()=>void,reject!:(error:Error)=>void,notify!:()=>void,release!:()=>void;
  const waiting=new Promise<void>(done=>{notify=done;});
  const done=new Promise<void>(finish=>{release=finish;});
  const reply=new Promise<void>((ok,no)=>{resolve=ok;reject=no;});
  let reads=0,checks=0,complete=false;
  const result=overlapDisclosureRead(reply,stop.signal,async()=>{
   checks++;
   if(checks===1)return 'old';
   if(checks===3)notify();
   if(mode==='during'&&checks>=3)return 'third';
   return mode==='changed'&&checks===4?'third':mode==='expired'&&checks===3?undefined:'new';
  },async()=>{
   reads++;
   if(['press','late','abort','lost','permission'].includes(mode))notify();
   if(mode==='permission')throw Error('assist_permission');
   if(mode==='late'||mode==='lost')await done;
   return mode!=='press';
  },0).finally(()=>{complete=true;});
  await waiting;
  assert.equal(complete,false);
  if(mode==='abort')stop.abort();
  if(mode==='lost')reject(Error('assist_effect_unknown'));else resolve();
  if(mode==='late'||mode==='lost'){
   await new Promise<void>(finish=>setImmediate(finish));
   assert.equal(complete,false);
  }
  release();
  if(mode==='lost'||mode==='abort'||mode==='permission'){
   await assert.rejects(result,mode==='lost'?/assist_effect_unknown/:mode==='abort'?/assist_cancelled/:/assist_permission/);
  }else{
   assert.equal((await result).candidate,['press','changed','during','expired'].includes(mode)?undefined:true);
  }
  assert.equal(reads,1);
 }
 const fast=await overlapDisclosureRead(Promise.resolve(1),new AbortController().signal,
  async()=>'old',async()=>assert.fail('不能补发'));
 assert.deepEqual(fast,{value:1,candidate:undefined});
 const unchanged=await overlapDisclosureRead(new Promise<number>(resolve=>setTimeout(()=>resolve(2),15)),
  new AbortController().signal,async()=>'old',async()=>assert.fail('未重绘时不能抢读'),0);
 assert.deepEqual(unchanged,{value:2,candidate:undefined});
});

test('预读只在确认投递和权限后核对末次版本，拒绝失焦、迟到和失效证据',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['current','changed','focus','late','denied','takeover','recovered']){
  let reply!:()=>void,release!:()=>void,waiting!:()=>void;
  const ack=new Promise<void>(resolve=>{reply=resolve;});
  const permission=new Promise<void>(resolve=>{release=resolve;});
  const guarded=new Promise<void>(resolve=>{waiting=resolve;});
  const controller=new AbortController();
  let reads=0,probes=0,claims=0,settled=false;
  const result=overlapDisclosureRead(ack,controller.signal,async claim=>{
   if(!claim){
    probes++;
    if(probes===3)reply();
    return probes===1?'prior':'visible';
   }
   claims++;
   waiting();
   await permission;
   if(mode==='denied')throw Error('assist_permission');
   if(mode==='takeover')controller.abort();
   return mode==='focus'?undefined:mode==='changed'?'third':'visible';
  },async()=>{reads++;return true;},0).finally(()=>{settled=true;});
  await guarded;
  assert.equal(settled,false);
  assert.equal(probes,3);
  now+=mode==='late'?500:20;
  release();
  if(mode==='denied'||mode==='takeover')await assert.rejects(result,mode==='denied'?/assist_permission/:/assist_cancelled/);
  else assert.equal((await result).candidate,['current','recovered'].includes(mode)?true:undefined);
  assert.equal(reads,1);
  assert.equal(claims,1);
 }
});

test('晚一帧的重绘可唤醒一次原窗核验，仅容许按钮区域与辅助功能状态全程不变的远处动画',async()=>{
 for(const mode of ['animation','late','changed','reverted','unbound','focus','unchanged','recovered']){
  let resolve!:()=>void;
  const ack=new Promise<void>(done=>{resolve=done;});
  let probes=0,reads=0;
  const result=overlapDisclosureRead(ack,new AbortController().signal,async(claim,baseline)=>{
   if(baseline)return '1';
   probes++;
   if(probes===(mode==='late'?3:2))resolve();
   if(mode==='unchanged')return {full:'1',region:'x'};
   if(mode==='late'&&probes===1)return {full:'1',region:'old'};
   if(claim&&mode==='focus')return;
   if(claim&&mode==='unbound')return '2';
   const changed=mode==='changed'&&claim||mode==='reverted'&&probes===2;
   return {full:mode==='reverted'?'2':String(probes+1),region:changed?'changed':'same'};
  },async()=>{reads++;return true;},0);
  const {candidate}=await result;
  assert.equal(candidate,['animation','late','recovered'].includes(mode)?true:undefined);
  assert.equal(reads,mode==='unchanged'?0:1);
  assert.equal(probes,mode==='unchanged'||mode==='reverted'?2:mode==='late'?4:3);
 }
});

test('后台工具栏仅在成功投递后读取一次原窗完整两层，按下态、过期快照、中断均不证明成功',async()=>{
 const site=toolbarReceipt(ref,await readAssistTree(ref,async()=>state(previous,'old')),button.element_token)!;
 const good={...state(current,'fresh'),max_depth:2};
 const press=state([root,bar,{...button,element_token:'press:2'},menu],'press');
 let reads=0;
 const verify=(snapshot:Record<string,unknown>=good,extra:Record<string,unknown>={},abort=false)=>{
  const controller=new AbortController();
  return verifiedNavigationObservation({ok:true,executed:1,total:1,...extra},ref,before,click,site,async args=>{
   reads++;
   assert.equal(args.max_depth,2);
   assert.equal(args.include_screenshot,false);
   assert.equal(args.steps,undefined);
   if(abort)controller.abort();
   return snapshot;
  },{sent:1,at:2,signal:controller.signal,toolbar:true});
 };
 for(const extra of [{executed:0},{failed_step:0},{total:2},{observation:{}},{window_state:{}}])
  assert.equal(await verify(good,extra),false);
 assert.equal(reads,0);
 assert.equal(await verify(),true);
 assert.equal(reads,1);
 for(const bad of [press,{...good,snapshot_id:'old'},{...good,window_title:'其他'}])
  assert.equal(await verify(bad),false);
 assert.equal(reads,4);
 await assert.rejects(verify({...good,pid:7}),/assist_capture/);
 await assert.rejects(verify({...good,truncated:true}),/assist_capture/);
 await assert.rejects(verify(good,{},true),/assist_cancelled/);
 assert.equal(await verify(),true);
 assert.equal(reads,8);
});
