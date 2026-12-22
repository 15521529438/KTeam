import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import {voiceBarTurns,type VoiceBarState} from '../desktop/renderer/src/voice-bar-turns.js';

type Request=Parameters<typeof voiceBarTurns>[0]['request'];
type Input=Parameters<Request>[0];
function session(handle:(input:Input)=>ReturnType<Request>|undefined,streaming=true){
 const controller=new AbortController(),actions:Input[]=[],errors:unknown[]=[],edges:string[]=[],states:VoiceBarState[]=[];
 let stream=0;
 const quiet:number[]=[],ends:number[]=[],kinds:(string|undefined)[]=[];
 const turns=voiceBarTurns({signal:controller.signal,control:true,streaming,
  update:state=>states.push(state),fail:e=>errors.push(e),
  onSpeechStart:()=>edges.push('start'),onSpeechQuiet:()=>quiet.push(edges.length),
  onSpeechEnd:(ms,kind)=>{ends.push(ms);kinds.push(kind);edges.push('end');},
  async request(input){
   actions.push(input);
   const response=handle(input);
   if(response)return response;
   if(input.action==='audio'&&input.packet.action==='start')return {id:'stream-'+ ++stream};
   if(input.action==='draft')return {answer:{draft:input.question,suggestion:'',tradeoff:''}};
   return {ok:true};
  }
 });
 async function feed(n:number,level:number){
  for(let i=0;i<n;i++){
   turns.receive(new Int16Array(320).fill(level));
   if(i%5===4)await flush();
  }
  await flush();
 }
 return {...turns,feed,edges,quiet,ends,kinds,actions,states,controller,errors,
  model:()=>actions.filter(a=>a.action!=='audio').map(x=>x.action),
  packets:()=>actions.flatMap(a=>a.action==='audio'&&'pcm' in a.packet?[a.packet]:[])};
}

test('控制流在回包拥堵时合并最多十帧，逐字节保持顺序并只结束一次',async()=>{
 let ack!:(result:{ok:boolean})=>void;
 const stalled=new Promise<{ok:boolean}>(resolve=>{ack=resolve;});
 const s=session(a=>a.action==='audio'&&a.packet.action==='audio'&&a.packet.sequence===0?stalled:undefined);
 const original:Buffer[]=[];
 for(let i=0;i<250;i++){
  const frame=new Int16Array(320).fill(i<185?1200+i:0);
  original.push(Buffer.from(new Uint8Array(frame.buffer)));
  s.receive(frame);
  if(i===4)await flush();
 }
 await flush();
 assert.deepEqual(s.edges,['start','end']);
 assert.equal(s.packets().length,1); // No overlapping requests on one stream.
 ack({ok:true});await flush();
 const packets=s.packets(),bytes=packets.map(p=>Buffer.from(p.pcm,'base64'));
 assert.equal(bytes[0]?.length,3200);
 assert.ok(bytes.some(b=>b.length===6400));
 assert.ok(bytes.every(b=>b.length>0&&b.length<=6400));
 assert.deepEqual(Buffer.concat(bytes),Buffer.concat(original));
 assert.deepEqual(packets.map(p=>p.sequence),packets.map((_,i)=>i));
 assert.ok(packets.slice(0,-1).every(p=>p.action==='audio'));
 assert.equal(packets.at(-1)?.action,'finish');
 assert.deepEqual(s.model(),[]);assert.deepEqual(s.errors,[]);s.controller.abort();
});

test('仅在转写稳定且连续静音时提前收尾，操作一定等待最终口令',async()=>{
 let finish!:(result:{text:string})=>void;
 const pending=new Promise<{text:string}>(resolve=>{finish=resolve;});
 const s=session(a=>a.action==='audio'&&a.packet.action==='audio'?Promise.resolve({text:'翻到下一页。'}):
  a.action==='audio'&&a.packet.action==='finish'?pending:undefined);
 await s.feed(50,950);await s.feed(39,0);
 assert.deepEqual(s.edges,['start']);
 await s.feed(1,0);
 assert.deepEqual(s.edges,['start','end']);
 assert.equal(s.packets().at(-1)?.action,'finish');assert.deepEqual(s.ends,[800]);
 assert.deepEqual(s.kinds,['sentence']);
 assert.deepEqual(s.model(),[]);
 finish({text:'改为翻到上一页。'});await flush();
 assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'改为翻到上一页。'}]);
 assert.deepEqual(s.model(),['draft','accept']);assert.deepEqual(s.errors,[]);s.controller.abort();
});

test('复合、未完、变动及滞后转写均保留长停顿',async()=>{
 for(const text of ['先打开目录。','打开第一个，然后。','Open the report and.', '输入“会议记录。','下一项','变化','阻塞']){
  let hold=false,release!:(result:{text:string})=>void;
  const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   const p=a.packet;
   if(p.action==='finish')return Promise.resolve({text:'最终口令'});
   if(p.action!=='audio')return;
   if(text==='阻塞')return hold?pending:Promise.resolve({text:'下一项。'});
   return Promise.resolve({text:text==='变化'?'这是第'+p.sequence+'项。':text});
  });
  await s.feed(45,980);hold=true;await s.feed(50,0);
  assert.deepEqual(s.edges,['start']);assert.deepEqual(s.model(),[]);
  await s.feed(10,920);await s.feed(65,0);release({text});await flush();
  if(text==='打开第一个，然后。'||text==='Open the report and.'){
   assert.deepEqual(s.edges,['start']);assert.deepEqual(s.model(),[]);
   await s.feed(45,0);assert.deepEqual(s.ends,[2200]);
  }
  assert.deepEqual(s.edges,['start','end']);
  assert.deepEqual(s.model(),['draft','accept']);assert.deepEqual(s.errors,[]);
  s.controller.abort();
 }
});

test('短候选静音后保留有限的噪声估计，相同弱声不再暂停，真实改口依然可以打断',async()=>{
 for(const streaming of [true,false]){
  let segments=0;
  const s=session(a=>{
   if(a.action==='draft'&&a.sequence===1)return new Promise(()=>{});
   if(a.action==='audio'&&['finish','transcribe'].includes(a.packet.action))
    return Promise.resolve({text:['原口令','','改口'][segments++]!});
  },streaming);
  function speak(count:number,amplitude:number){
   for(let j=0;j<count;j++)s.receive(Int16Array.from({length:320},(_,i)=>{
    const t=(320*j+i)/16000,phase=2*Math.PI*(165*t+280*t*t);
    return amplitude*(Math.sin(phase)+.3*Math.sin(2*phase));
   }));
  }
  speak(22,2600);await s.feed(65,0);
  speak(4,600);await s.feed(65,0);
  assert.deepEqual(s.model(),['draft','hold']);assert.equal(s.states.at(-1)?.phase,'acting');
  speak(4,600);await s.feed(65,0);
  assert.deepEqual(s.edges,['start','end','start','end']);
  speak(9,1200);await s.feed(65,0);
  assert.deepEqual(s.model(),['draft','hold','hold','interrupt','draft','accept']);
  assert.equal(s.states.at(-1)?.text,'改口');assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('手动中断和关闭不伪造自然断句，迟到的回包不会刷新预取或发出终包',async()=>{
 for(const mode of ['manual','abort']){
  let resolve!:(result:{text:string})=>void;
  const pending=new Promise<{text:string}>(r=>{resolve=r;});
  const s=session(a=>a.action==='audio'&&a.packet.action==='audio'?pending:undefined);
  await s.feed(2,1500);await s.feed(20,0);assert.deepEqual(s.edges,[]);
  await s.feed(60,1600);
  if(mode==='manual')s.interrupt();else s.controller.abort();
  resolve({text:'过时。'});await s.feed(70,0);
  assert.deepEqual(s.edges,['start']);assert.equal(s.packets().length,1);
  assert.deepEqual(s.errors,[]);assert.deepEqual(s.model(),[]);s.controller.abort();
 }
});

test('真实静音达到 80 毫秒只预取一次，续说再静音可重新预取，空闲和普通语音不触发',async()=>{
 for(const streaming of [true,false]){
  const s=session(()=>undefined,streaming);
  await s.feed(85,0);assert.deepEqual(s.quiet,[]);
  await s.feed(40,1050);await s.feed(3,0);assert.deepEqual(s.quiet,[]);
  await s.feed(1,0);assert.deepEqual(s.quiet,[1]);
  await s.feed(38,0);assert.deepEqual(s.quiet,[1]);assert.deepEqual(s.ends,[]);
  await s.feed(30,1050);await s.feed(13,0);assert.deepEqual(s.quiet,[1,1]);
  await s.feed(120,0);assert.deepEqual(s.quiet,[1,1]);assert.deepEqual(s.ends,[1300]);
  await s.feed(10,900);await s.feed(40,0);assert.deepEqual(s.ends,[1300,660]);
  assert.deepEqual(s.kinds,['default','default']);
  assert.deepEqual(s.quiet,[1,1,3]);assert.deepEqual(s.errors,[]);s.controller.abort();
 }
 const controller=new AbortController(),ends:number[]=[];
 let quiet=0;
 const plain=voiceBarTurns({streaming:false,signal:controller.signal,request:async()=>({text:''}),
  update:()=>{},fail:e=>assert.fail(String(e)),onSpeechQuiet:()=>{quiet++;},onSpeechEnd:n=>ends.push(n)});
 for(let i=0;i<100;i++)plain.receive(new Int16Array(320).fill(i<10?1700:0));
 await flush();controller.abort();
 assert.equal(quiet,0);assert.deepEqual(ends,[660]);
});

test('流式识别只在终稿补标点时，完整单句的静音等待比不确定句短半秒',async()=>{
 for(const [partial,ms] of [
  ['请展开图层面板',800],['选中颜色选项',800],['打开偏好设置窗口',800],
  ['请展开图层',1300],['请展开图层面板然后选中颜色选项',1300],
  ['请选中预览和打印选项',1300],['请点击删除按钮',1300],['键入打开偏好设置窗口',1300],['',1300]
 ] as const){
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text:partial});
   if(a.packet.action==='finish')return Promise.resolve({text:'改成查看当前页面。'});
  });
  await s.feed(75,1000);await s.feed(ms/20-1,0);
  assert.deepEqual(s.edges,['start']);assert.deepEqual(s.model(),[]);
  await s.feed(1,0);
  assert.deepEqual(s.ends,[ms],partial);assert.deepEqual(s.model(),['draft','accept']);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'改成查看当前页面。'}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('句中停顿后续说即作废前半句提示，滞后的短句不能抢先截断后半句',async()=>{
 for(const partial of ['选中字号选项','选中字号选项。']){
  const end='选中字号选项，然后再打开对齐菜单。';
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text:partial});
   if(a.packet.action==='finish')return Promise.resolve({text:end});
  });
  await s.feed(50,950);await s.feed(38,0);await s.feed(20,550);await s.feed(64,0);
  assert.deepEqual(s.edges,['start']);assert.deepEqual(s.model(),[]);
  await s.feed(1,0);
  assert.deepEqual(s.ends,[1300]);assert.deepEqual(s.quiet,[1,1]);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:end}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('未说完时允许换气两秒，续说只交付本段终稿，未续说也有明确的等待上限',async()=>{
 for(const [start,finished,frames] of [['先帮我看一下','先帮我看一下左下角',40],['请帮我打开。','请帮我打开日历',19]] as const)for(const resume of [true,false]){
  let partial:string=start;
  const s=session(action=>{
   if(action.action==='audio'&&['audio','finish'].includes(action.packet.action))return Promise.resolve({text:partial});
  });
  await s.feed(frames,1100);await s.feed(100,0);
  assert.deepEqual(s.edges,['start']);assert.deepEqual(s.model(),[]);
  if(resume){partial=finished;await s.feed(30,1200);}
  await s.feed(110,0);
  assert.deepEqual(s.ends,[resume?1300:2200]);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:partial}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('迟到和变动的部分转写须在静音中重新稳定，关闭或打断不补发结果',async()=>{
 for(const reset of ['change','empty','late']){
  let sent=0,changed=false,release!:(result:{text:string})=>void;
  const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
  const partial={text:'切换到时间线视图'};
  const s=session(a=>{
   if(a.action!=='audio'||a.packet.action!=='audio')return;
   // Change the snapshot 500 ms after speech, independent of packet size.
   sent+=Buffer.byteLength(a.packet.pcm,'base64')/640;
   if(!changed&&sent>=75){
    changed=true;
    if(reset==='late')return pending;
    return Promise.resolve({text:reset==='change'?'切换到时间线':' '});
   }
   return Promise.resolve(partial);
  });
  await s.feed(50,950);await s.feed(38,0);
  if(reset==='late'){release(partial);await flush();}
  await s.feed(2,0);
  assert.deepEqual(s.edges,['start'],reset);assert.deepEqual(s.model(),[]);
  if(reset==='change')s.interrupt();else s.controller.abort();
  await s.feed(35,0);
  assert.deepEqual(s.model(),[]);assert.deepEqual(s.ends,[]);assert.deepEqual(s.errors,[]);
  s.controller.abort();
 }
});

test('流式转写逐步补全并在尾部稳定才缩短导航和完整多步口令，派发仍需终稿',async()=>{
 for(const [text,ms] of [
  ['请展开 Map',380],['请点击展开 Map 按钮',240],['请隐藏边栏',380],
  ['请收起工具面板。',380],['把导航栏折叠',380],['把预览面板展开',380],
  ['请先隐藏侧边栏。',1300],['请不要显示边栏',1300],['展开目录吗？',800],
  ['点击显示边栏按钮',240],['切换到列表视图',240],['打开偏好设置窗口',240],
  ['请先隐藏边栏，然后显示边栏。',260],['展开导航栏，再把导航栏收起',260],
  ['请先展开工具栏然后再收起工具栏',260],['先显示面板再隐藏面板',260],
  ['请先展开工具栏然后收起菜单',1300],['请先展开工具栏然后收起工具栏再',1300],
  ['先隐藏边栏，然后显示工具栏',1300],['先打开窗口，然后隐藏窗口',1300],
  ['请展开 M ap',1300],['请展开 Map 之后。',1300],['请点击图例按钮再。',1300],
  ['请点击图例按钮不对。',1300],
  ['请把导航栏重新显示',380],['把它打开',1300],['把设置窗口打开之后',1300],
  ['先隐藏工具栏，然后显示它',260],['先展开目录，再把它收起',260],
  ['先折叠选项面板，然后把它展开，两个动作按顺序执行',260],
  ['点击视图，再点击平铺这两个操作按顺序执行',260],
  ['先收起目录，然后展开预览',1300],['先显示菜单，然后显示它',1300],
  ['先打开菜单，再把它收起三个动作按顺序执行',1300],
  ['点击视图，再点击平铺十二个操作按顺序执行',1300],
  ['点击视图，再点击执行按钮，两个动作按顺序执行',1300],
  ['把支付窗口打开',1300],['先显示菜单，再把它隐藏，两个操作按顺序执行吗',1300],
  ['请选中皮肤选项',240],['打开工具面板。',380],
  ['请先点击视图，然后点平铺，最后点击预览',260],
  ['依次点击文案、字号、边框这三个选项',260],
  ['点击视图，最后切换到',1300],['先展开目录，再点击文件',1300],
  ['依次点击文案、边框这三个选项',1300],['点击提交按钮',1300],
  ['点击蓝色按钮，然后不要打开预览，最后点击概述',1300]
 ] as const){
  let partial=text.slice(0,3),complete!:(result:{text:string})=>void;
  const final=new Promise<{text:string}>(resolve=>{complete=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text:partial});
   if(a.packet.action==='finish')return final;
  });
  await s.feed(40,980);partial=text;await s.feed(15,910);
  await s.feed(ms/20-1,0);
  assert.deepEqual(s.ends,[],text);assert.deepEqual(s.model(),[]);
  await s.feed(1,0);
  assert.deepEqual(s.ends,[ms],text);assert.deepEqual(s.model(),[]);
  if(ms<500)assert.deepEqual(s.kinds,[ms===260?'sequence':'navigation']);
  complete({text:'等一下，不要操作。'});await flush();
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'等一下，不要操作。'}]);
  assert.equal(s.packets().filter(p=>p.action==='finish').length,1);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('可逆导航的第一句停顿后续说，普通回包和延迟回包均保留整句且仅按终稿派发',async()=>{
 for(const [first,continuation,pause,delayed] of [
  ['请隐藏侧边栏','，然后显示侧边栏',320,false],
  ['显示工具栏。','，然后隐藏工具栏',340,true],
  ['请展开预览面板。','再把它收起',340,false],
  ['收起目录','，接着展开目录',360,true]
 ] as const){
  const final=first.replace(/。$/u,'')+continuation+'。';
  let text=first.slice(0,2),wait=false,release!:(r:{text:string})=>void;
  const ack=new Promise<{text:string}>(resolve=>{release=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return wait?ack:Promise.resolve({text});
   if(a.packet.action==='finish')return Promise.resolve({text:final});
  });
  await s.feed(35,980);text=first;await s.feed(10,940);
  for(let ms=20;ms<=pause;ms+=20){
   if(delayed&&ms===300)wait=true;
   await s.feed(1,0);
  }
  wait=false;release({text});await flush();
  assert.deepEqual(s.ends,[],first);assert.deepEqual(s.model(),[],first);
  assert.ok(!s.packets().some(p=>p.action==='finish'),first);
  // The first unchanged snapshot after resuming cannot close the turn.
  await s.feed(5,950);text=final;await s.feed(15,960);
  await s.feed(12,0);assert.deepEqual(s.ends,[],first);await s.feed(1,0);
  assert.deepEqual(s.edges,['start','end'],first);
  assert.deepEqual(s.ends,[260],first);assert.deepEqual(s.kinds,['sequence'],first);
  assert.equal(s.packets().filter(p=>p.action==='finish').length,1);
  assert.equal(s.packets().reduce((sum,p)=>sum+Buffer.byteLength(p.pcm,'base64'),0),
   (45+pause/20+20+13)*640);
  assert.deepEqual(s.model(),['draft','accept']);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:final}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('回包跨过静音阈值，积压的原始尾帧直接作为唯一终包，不等下一帧也不预先派发',async()=>{
 for(const [phrase,queued,kind] of [
  ['请点击工具栏',1,'navigation'],['请先隐藏工具栏，然后显示工具栏',2,'sequence']
 ] as const){
  let text=phrase.slice(0,3),wait=false,release!:(x:{text:string})=>void,finish!:(x:{text:string})=>void;
  const ack=new Promise<{text:string}>(resolve=>{release=resolve;});
  const final=new Promise<{text:string}>(resolve=>{finish=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return wait?ack:Promise.resolve({text});
   if(a.packet.action==='finish')return final;
  });
  await s.feed(35,970);text=phrase;await s.feed(10,920);
  for(let i=0;i<10;i++)await s.feed(1,0);
  wait=true;await s.feed(1,0);
  const sent=s.packets().length;
  await s.feed(queued,30);
  assert.deepEqual(s.ends,[]);assert.equal(s.packets().length,sent);
  release({text});await flush();
  assert.deepEqual(s.ends,[220+queued*20]);assert.deepEqual(s.kinds,[kind]);
  const packets=s.packets();
  assert.equal(packets.length,sent+1);
  assert.deepEqual(packets.map(p=>p.sequence),packets.map((_,i)=>i));
  assert.equal(packets.at(-1)?.action,'finish');
  assert.ok(packets.slice(0,-1).every(p=>p.action==='audio'));
  const frames=(count:number,level:number)=>Buffer.from(new Int16Array(320*count).fill(level).buffer);
  assert.deepEqual(Buffer.concat(packets.map(p=>Buffer.from(p.pcm,'base64'))),
   Buffer.concat([frames(35,970),frames(10,920),frames(11,0),frames(queued,30)]));
  assert.deepEqual(s.model(),[]);
  finish({text:'先别动'});await flush();
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'先别动'}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('末包候选收到空转写、改口、续音、迟到结果或取消时不抢先断句',async()=>{
 for(const mode of ['empty','withdraw','question','negate','resume','late','cancel']){
  let text='请点击',wait=false,release!:(x:{text:string})=>void;
  const ack=new Promise<{text:string}>(resolve=>{release=resolve;});
  const s=session(a=>a.action==='audio'&&a.packet.action==='audio'?
   wait?ack:Promise.resolve({text}):undefined);
  await s.feed(35,970);text='请点击工具栏';await s.feed(10,920);
  for(let i=0;i<10;i++)await s.feed(1,0);
  wait=true;await s.feed(1,0);
  await s.feed(mode==='late'?5:1,mode==='resume'?900:0);
  if(mode==='cancel')s.controller.abort();
  wait=false;
  release({text:mode==='empty'?'':mode==='withdraw'?'请点击':mode==='question'?text+'？':mode==='negate'?text+'，不要':text});
  await flush();await s.feed(3,0);
  assert.deepEqual(s.ends,[],mode);
  assert.ok(!s.packets().some(p=>p.action==='finish'),mode);
  assert.deepEqual(s.model(),[],mode);assert.deepEqual(s.errors,[],mode);s.controller.abort();
 }
});

test('导航补词后句号不重置稳定时长，末帧尾音、迟到和问号均撤销快速断句',async()=>{
 for(const mode of ['complete','tail','late','question']){
  let partial='请显示',wait=false,release!:(value:{text:string})=>void;
  const pending=new Promise<{text:string}>(resolve=>{release=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return wait?pending:Promise.resolve({text:partial});
   if(a.packet.action==='finish')return Promise.resolve({text:'请显示工具栏。'});
  });
  await s.feed(40,940);
  for(let i=1;i<=12;i++){
   if(i===8)partial='请显示工具栏';
   if(i===10)partial+=mode==='question'?'？':'。';
   if(i===11&&mode==='late')wait=true;
   await s.feed(1,i===12&&mode==='tail'?900:0);
  }
  assert.deepEqual(s.ends,[],mode);
  if(mode!=='tail'){await s.feed(6,0);assert.deepEqual(s.ends,[],mode);await s.feed(1,0);}
  if(mode==='complete'){
   assert.deepEqual(s.ends,[380]);
   assert.deepEqual(s.kinds,['navigation']);
   assert.equal(s.packets().filter(p=>p.action==='finish').length,1);
  }else{
   assert.deepEqual(s.ends,[],mode);
   assert.deepEqual(s.model(),[],mode);
   if(mode==='tail'){
    partial='请显示工具栏，然后';
    await s.feed(5,940);await s.feed(35,0);
    assert.deepEqual(s.ends,[]);
    partial='请显示工具栏，然后隐藏工具栏';
    await s.feed(15,900);await s.feed(12,0);await s.feed(1,0);
    assert.deepEqual(s.ends,[260]);assert.deepEqual(s.kinds,['sequence']);
    const audio=Buffer.concat(s.packets().map(p=>Buffer.from(p.pcm,'base64')));
    assert.equal(audio.length,(40+12+5+35+15+13)*640);
    assert.equal(audio.readInt16LE((40+11)*640),900);
   }
  }
  s.controller.abort();release({text:partial});await flush();assert.deepEqual(s.errors,[]);
 }
});

test('停声后收到新的完整词才缩短复核，空包、撤回换词和未说完保留等待',async()=>{
 for(const mode of ['growth','revised','empty','unfinished','resume']){
  const head='先展开工具栏，然后收起',closed=head+'工具栏';
  let text=head,final!:(reply:{text:string})=>void;
  const result=new Promise<{text:string}>(resolve=>{final=resolve;});
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text});
   if(a.packet.action==='finish')return result;
  });
  await s.feed(45,970);
  for(let i=1;i<=14;i++){
   if(i===6&&mode==='revised')text=closed+'再';
   if(i===6&&mode==='empty')text='';
   if(i===11)text=mode==='unfinished'?closed+'然后':closed;
   await s.feed(1,i===13&&mode==='resume'?980:0);
   if(i<14)assert.deepEqual(s.ends,[],mode);
  }
  assert.deepEqual(s.model(),[]);
  if(mode==='growth'){
   assert.deepEqual(s.ends,[280]);assert.deepEqual(s.kinds,['sequence']);
   const packets=s.packets();
   assert.equal(packets.at(-1)?.action,'finish');
   assert.ok(packets.some(p=>Buffer.byteLength(p.pcm,'base64')===1280));
   assert.equal(packets.reduce((n,p)=>n+Buffer.byteLength(p.pcm,'base64'),0),(45+14)*640);
   final({text:'先别动'});await flush();
   assert.deepEqual(s.actions.filter(x=>x.action==='draft'),[{action:'draft',sequence:1,question:'先别动'}]);
  }else{
   assert.deepEqual(s.ends,[],mode);
   if(mode==='unfinished'){
    await s.feed(95,0);assert.deepEqual(s.ends,[]);
    await s.feed(1,0);assert.deepEqual(s.ends,[2200]);assert.deepEqual(s.kinds,['open']);
   }
  }
  assert.deepEqual(s.errors,[]);s.controller.abort();final({text:''});await flush();
 }
});

test('正在暂挂时短叫停可以快速断句，仍须以终稿决定撤销或恢复',async()=>{
 for(const text of ['停一下。','']){
  let complete!:(result:{text:string})=>void;
  const final=new Promise<{text:string}>(resolve=>{complete=resolve;});
  const s=session(a=>{
   if(a.action==='draft'&&a.sequence===1)return new Promise(()=>{});
   if(a.action!=='audio')return;
   const p=a.packet;
   if(p.action==='audio'&&p.id==='stream-2')return Promise.resolve({text:'停。'});
   if(p.action==='finish')return p.id==='stream-1'?Promise.resolve({text:'点击明细'}):final;
  });
  await s.feed(35,950);await s.feed(65,0);
  for(let j=0;j<10;j++)s.receive(Int16Array.from({length:320},(_,i)=>{
   const t=(320*j+i)/16000,phase=2*Math.PI*(165*t+280*t*t);
   return 1200*(Math.sin(phase)+.3*Math.sin(2*phase));
  }));
  await flush();await s.feed(15,0);
  assert.deepEqual(s.ends,[1300]);assert.deepEqual(s.model(),['draft','hold']);
  await s.feed(1,0);
  assert.deepEqual(s.ends,[1300,320]);assert.deepEqual(s.model(),['draft','hold']);
  complete({text});await flush();
  assert.deepEqual(s.model(),text?['draft','hold','interrupt','draft','accept']:['draft','hold']);
  assert.equal(s.states.at(-1)?.text,text||'点击明细');
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('增长后出现续音、快照迟到或换词时撤销短停顿，旧指令不派发',async()=>{
 for(const mode of ['resume','late','replaced','old','punctuation']){
  let partial=mode==='punctuation'?'请打开颜色面板':'请打开',delay=false,release!:(result:{text:string})=>void;
  const late=new Promise<{text:string}>(resolve=>{release=resolve;});
  const s=session(a=>{
   if(a.action!=='audio'||a.packet.action!=='audio')return;
   return delay?late:Promise.resolve({text:partial});
  });
  await s.feed(40,940);partial=mode==='punctuation'?'请打开颜色面板。':'请打开颜色面板';
  await s.feed(mode==='old'?40:10,980);
  if(mode==='replaced'){partial='请打开样式面板';await s.feed(5,920);}
  await s.feed(10,0);
  if(mode==='late')delay=true;
  else if(mode==='resume')await s.feed(12,830);
  await s.feed(12,0);
  assert.deepEqual(s.ends,[],mode);assert.deepEqual(s.model(),[]);
  s.controller.abort();release({text:partial});await flush();
  assert.deepEqual(s.model(),[]);assert.deepEqual(s.errors,[]);
 }
});

test('换气后只有新包实际补全口令才可提前收尾，计数短语断句不影响新动词',async()=>{
 for(const [before,after,ms] of [
  ['请把工具栏','请把工具栏隐藏',380],
  ['请把工具栏隐藏','请把工具栏隐藏',1300],
  ['请把工具栏隐藏','请把工具栏隐藏。',1300],
  ['先显示面板，再隐藏它，两个操作，按顺序','先显示面板，再隐藏它，两个操作按顺序执行',260],
  ['先显示面板，再隐藏它，两个操作，按顺序','先显示面板，再隐藏它，三个操作按顺序执行',1300],
 ] as const){
  let partial:string=before;
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text:partial});
   if(a.packet.action==='finish')return Promise.resolve({text:'停止。'});
  });
  await s.feed(45,1000);await s.feed(15,0);
  await s.feed(10,960);partial=after;await s.feed(10,960);
  await s.feed(ms/20-1,0);
  assert.deepEqual(s.ends,[],after);assert.deepEqual(s.model(),[]);
  await s.feed(1,0);assert.deepEqual(s.ends,[ms],after);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'停止。'}]);
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('完整导航才提示识别器准备终稿，句中续音立即撤销提示并保留原始单句时序',async()=>{
 for(const mode of ['complete','resume','change','question','field','unsafe']){
  let text='请隐';
  const s=session(input=>{
   if(input.action!=='audio')return;
   if(input.packet.action==='audio')return Promise.resolve({text});
   if(input.packet.action==='finish')return Promise.resolve({text:'停下。'});
  });
  await s.feed(30,920);
  text=mode==='question'?'请隐藏边栏吗？':mode==='field'?'请填写电话号码':mode==='unsafe'?'请打开支付窗口':'请隐藏边栏';
  await s.feed(15,920);
  for(let i=0;i<15;i++)await s.feed(1,0);
  const suggested=s.packets().some(p=>p.quietTail);
  assert.equal(suggested,['complete','resume','change'].includes(mode));
  assert.deepEqual(s.model(),[]);
  assert.deepEqual(s.ends,[]);
  if(mode==='resume'){
   const count=s.packets().length;
   await s.feed(10,900);text='请隐藏边栏然后显示边栏。';await s.feed(15,920);
   for(let i=0;i<13;i++)await s.feed(1,0);
   assert.ok(s.packets().slice(count).every(p=>!p.quietTail));
   assert.deepEqual(s.ends,[260]);
  }else if(mode==='complete'){
   await s.feed(4,0);
   assert.deepEqual(s.ends,[380]);
   assert.equal(s.packets().at(-1)?.quietTail,true);
  }else if(mode==='change'){
   text='不要点击。';await s.feed(8,0);
   assert.deepEqual(s.ends,[]);assert.deepEqual(s.model(),[]);
  }
  for(const action of s.actions)if(action.action==='draft')assert.equal(action.question,'停下。');
  assert.deepEqual(s.errors,[]);s.controller.abort();
 }
});

test('只听到动词不能提前结束转写，目标开始出现后才可预取，问句和否定均不能成为导航计划',async()=>{
 for(const mode of ['complete','verb','double','question','reject','stale','stop']){
  let text='请显';
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text});
   if(a.packet.action==='finish')return Promise.resolve({text:'这只是一个问题。'});
  });
  await s.feed(30,980);
  text=mode==='question'?'请显示吗？':mode==='reject'?'不要点击':mode==='stop'?'停下':
   mode==='verb'?'请显示':mode==='double'?'请点击展开':'请显示菜';
  await s.feed(mode==='stale'?40:10,980);
  for(let i=0;i<9;i++)await s.feed(1,0);
  assert.equal(s.packets().some(p=>p.quietTail),mode==='complete',mode);
  assert.deepEqual(s.model(),[]);assert.deepEqual(s.ends,[]);
  if(mode==='complete'){
   text='请显示菜单。';
   for(let i=0;i<9;i++)await s.feed(1,0);
   assert.deepEqual(s.ends,[]);assert.deepEqual(s.model(),[]);
   await s.feed(1,0);
   assert.deepEqual(s.ends,[380]);
   assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:'这只是一个问题。'}]);
  }
  s.controller.abort();assert.deepEqual(s.errors,[]);
 }
});

test('动词之后的弱尾音仍留给识别器，跨语言目标补齐前不取终稿',async()=>{
 for(const [start,complete] of [['请展开','请展开 Tools'],['请点击展开','请点击展开菜单按钮']] as const){
  let text:string='请';
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio')return Promise.resolve({text});
   if(a.packet.action==='finish')return Promise.resolve({text:complete});
  });
  await s.feed(32,950);text=start;await s.feed(14,900);
  for(let i=0;i<15;i++)await s.feed(1,120);
  assert.ok(s.packets().every(p=>!p.quietTail));
  assert.deepEqual(s.model(),[]);assert.deepEqual(s.ends,[]);
  text=complete;
  for(let i=0;i<12&&!s.ends.length;i++)await s.feed(1,0);
  assert.equal(s.ends.length,1);
  assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:complete}]);
  s.controller.abort();assert.deepEqual(s.errors,[]);
 }
});

test('目标后的感叹号不重置稳定窗口，疑问与修订仍取消提前断句',async()=>{
 for(const suffix of ['！','!','？','吗','先别动']){
  let text='请隐藏';
  const s=session(a=>{
   if(a.action!=='audio')return;
   if(a.packet.action==='audio'||a.packet.action==='finish')return Promise.resolve({text});
  });
  await s.feed(42,900);
  text='请隐藏菜单';await s.feed(10,900);
  for(let i=0;i<14;i++)await s.feed(1,0);
  text+=suffix;
  for(let i=0;i<5;i++)await s.feed(1,0);
  if(['！','!'].includes(suffix)){
   assert.deepEqual(s.ends,[380]);
   assert.deepEqual(s.actions.filter(a=>a.action==='draft'),[{action:'draft',sequence:1,question:text}]);
  }else{assert.deepEqual(s.ends,[]);assert.deepEqual(s.model(),[]);}
  s.controller.abort();assert.deepEqual(s.errors,[]);
 }
});
