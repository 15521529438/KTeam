import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {performWithRecheck,VoiceSelectionChanged} from '../desktop/assist-capture.js';
import {voiceSurface,verifyLocalChange,type VoiceAction,type VoiceSurface} from '../desktop/voice-controls.js';
import {choiceForConfirmation,disclosureSample,recordControlRegions} from '../desktop/voice-region.js';

const bounds={x:-600,y:40,width:320,height:200};
const button={role:'AXButton',label:'展开报表',enabled:true,actions:['AXPress'],element_token:'old',
 frame:{x:-350,y:120,w:40,h:28}};
const click={action:'click',id:1} as const;
const signal=new AbortController().signal;
async function scene(x:number,y:number,nodes:unknown[]=[button],width=480,title='视图'){
 const height=300;
 const raw=Buffer.alloc(width*height*3,200);
 raw[(y*width+x)*3]=10;
 const png=await sharp(raw,{raw:{width,height,channels:3}}).png().toBuffer();
 const {surface}=voiceSurface('应用',title,bounds,nodes,png);
 await recordControlRegions(surface,{width,height,png},bounds,signal);
 png.fill(0);
 return surface;
}
async function read(before:VoiceSurface,after:VoiceSurface,action:VoiceAction=click,superseded?:string){
 let reads=0,sends=0;
 const result=performWithRecheck(before,action,signal,async inspect=>{
  reads++;
  await inspect(after,async a=>{assert.deepEqual(a,action);sends++;});
  return {width:1,height:1,png:Buffer.alloc(3)};
 },superseded);
 try{await result;return {reads,sends};}
 catch(error){assert.equal(sends,0);throw error;}
}

test('窗口内无关区域的刷新不打断已确认的导航，局部摘要不出主进程',async()=>{
 const before=await scene(1,1),after=await scene(20,120,[{...button,element_token:'new'}]);
 assert.notEqual(before.image,after.image);
 assert.deepEqual(await read(before,after),{reads:1,sends:1});
 assert.deepEqual(Object.keys(after).sort(),['axRevision','controls','fields','identity','image','revision']);
 assert.doesNotMatch(JSON.stringify(after),/element_token|new|frame|pixels/);
 const radio={...button,role:'AXRadioButton',label:'趋势',value:'0'};
 assert.equal((await read(await scene(1,1,[radio]),await scene(2,1,[radio]))).sends,1);
});

test('远处链接和内部静态文字同步刷新计数，仅首批且目标局部不变时允许导航',async()=>{
 const root={role:'AXWindow',element_index:0,frame:{x:-600,y:40,w:320,h:200}};
 const target={...button,element_index:1,parent_index:0};
 function counter(count:string,width:number,x=-570){
  const text=count+' 次浏览',label='项目动态 · '+text;
  const link={role:'AXLink',element_index:2,parent_index:0,enabled:true,label,title:label,description:label,
   value:'https://example.test/item/42',actions:['AXPress','AXShowMenu','AXScrollToVisible'],frame:{x,y:100,w:150,h:72}};
  const caption={role:'AXStaticText',element_index:3,parent_index:2,enabled:true,label:text,value:text,
   actions:['AXShowMenu','AXScrollToVisible'],frame:{x:x+20,y:112,w:width,h:16}};
  return {link,caption};
 }
 const first=counter('123',83),next=counter('124',82);
 const picture=(pixel:number,link:unknown,caption:unknown)=>scene(pixel,120,[root,target,link,caption].filter(Boolean));
 const before=await picture(100,first.link,first.caption),after=await picture(101,next.link,next.caption);
 assert.notEqual(before.axRevision,after.axRevision);
 assert.notEqual(before.image,after.image);
 assert.deepEqual(await read(before,after),{reads:1,sends:1});
 await assert.rejects(read(before,await picture(100,next.link,next.caption)),/assist_changed/);
 await assert.rejects(read(before,await scene(399,138,[root,target,next.link,next.caption])),/assist_changed/);
 await assert.rejects(read(before,after,click,'previous'),/assist_changed/);
 const {link,caption}=next,punctuated=counter('1.24',82);
 for(const [a,b] of [
  [{...link,enabled:false},caption],
  [{...link,description:link.description.replace('·',',')},caption],
  [punctuated.link,punctuated.caption],
  [{...link,value:'https://example.test/item/43'},caption],
  [first.link,{...first.caption,frame:caption.frame}],
  [link,{...caption,frame:{...caption.frame,w:88}}],
  [first.link,caption],[link,first.caption],[link,undefined],[undefined,caption]
 ]){
  await assert.rejects(read(before,await picture(101,a,b)),/assist_changed/);
 }
 for(const mode of ['near','outside','unrelated']){
  const sample=({link,caption}:ReturnType<typeof counter>,pixel:number)=>picture(pixel,link,{
   ...caption,parent_index:mode==='unrelated'?0:2,
   frame:{...caption.frame,y:mode==='outside'?180:caption.frame.y}
  });
  // Keep the same invalid relationship in both trees so that the changing
  // count alone exercises the distance and containment checks.
  const x=mode==='near'?-525:-570;
  await assert.rejects(read(await sample(counter('123',83,x),100),await sample(counter('124',82,x),101)),/assist_changed/);
 }
});

test('仅已确认的网页面板入口可容忍远处同组倒计时递减，动作仍需另行核验',async()=>{
 const root={role:'AXWindow',element_index:0,depth:0,frame:{x:bounds.x,y:bounds.y,w:bounds.width,h:bounds.height}};
 const picture=(time:string,pixel:number,mode='normal')=>{
  const row=(role:string,index:number,parent:number,depth:number)=>({
   role,element_index:index,parent_index:parent,depth,enabled:true,in_web_content:true,
   element_token:pixel+':'+index,actions:['AXPress']
  });
  const page={...row('AXWebArea',1,0,1),label:'视图',title:'视图',frame:root.frame,...(mode==='page'?{url:'https://example.test/other'}:{})};
  const link={...row('AXLink',2,1,2),label:'Atlas',title:'Atlas',frame:{x:-593,y:50,w:38,h:19},...(mode==='destination'?{url:'https://example.test/other'}:{})};
  const name=mode==='ordinary'?button.label:'Atlas';
  const target={...row('AXButton',3,1,2),label:name,title:name,frame:button.frame};
  const x=mode==='near'?-468:-560;
  const label=(mode==='rename'?'另一场':'本场')+' '+time+' 剩余';
  const group={...row('AXGroup',4,1,2),label,title:label,actions:['AXPress','AXShowMenu','AXScrollToVisible'],
   frame:{x,y:100,w:mode==='groupResize'?104:103,h:62}};
  const caption={...row('AXStaticText',5,mode==='detached'?1:4,3),label:time,value:mode==='stale'?'0:19':time,
   actions:mode==='press'?['AXPress','AXShowMenu','AXScrollToVisible']:['AXShowMenu','AXScrollToVisible'],
   frame:{x:x+22,y:112,w:mode==='textResize'?35:34,h:16}};
  return scene(pixel,120,[root,page,link,target,group,caption]);
 };
 const before=await picture('0:19',100),after=await picture('0:18',101);
 assert.equal(before.controls[0]?.panelLauncher,true);
 assert.equal(after.controls[0]?.panelLauncher,true);
 const settle=async(...samples:VoiceSurface[])=>choiceForConfirmation(before,click,async()=>{
  assert.ok(samples.length);
  return samples.shift()!;
 },signal);
 const repaint=await picture('0:19',399);
 assert.equal(await settle(repaint,repaint),repaint);
 assert.equal(await settle(after),after);
 const fresh=await picture('0:05',106);
 assert.equal(await settle(fresh,await picture('0:05',106)).then(x=>x.revision),fresh.revision);
 await assert.rejects(settle(fresh,await picture('0:01',108),fresh),/assist_changed/);
 for(const mode of ['page','destination']){
  const changed=await picture('0:05',106,mode);
  await assert.rejects(settle(changed,changed),/assist_changed/);
 }
 // Rebinding is for the initial prompt only. It cannot transfer approval.
 await assert.rejects(read(before,fresh),/assist_changed/);
 await assert.rejects(settle(repaint,await picture('0:19',398),repaint),/assist_changed/);
 await assert.rejects(settle(await picture('0:18',399)),/assist_changed/);
 await assert.rejects(settle(await picture('0:19',100,'ordinary')),/assist_changed/);
 assert.notEqual(before.axRevision,after.axRevision);
 assert.deepEqual(await read(before,after),{reads:1,sends:1});
 assert.equal(verifyLocalChange(before,click,after),false);
 assert.doesNotMatch(JSON.stringify(after),/0:18|本场|element_token/);
 await assert.rejects(read(before,after,click,'previous'),/assist_changed/);
 await assert.rejects(read(before,await picture('0:18',399)),/assist_changed/);
 await assert.rejects(read(before,await picture('0:18',100)),/assist_changed/);
 for(const time of ['0:20','0:15','0:60','0:1','文字']){
  await assert.rejects(read(before,await picture(time,101)),/assist_changed/,time);
 }
 for(const mode of ['rename','groupResize','textResize','stale']){
  await assert.rejects(read(before,await picture('0:18',101,mode)),/assist_changed/,mode);
 }
 // Hold the disqualifying feature fixed so failure cannot come from an
 // unrelated difference between the two observations.
 for(const mode of ['ordinary','press','near','detached']){
  const old=await picture('0:19',100,mode),fresh=await picture('0:18',101,mode);
  assert.equal(!!old.controls[0]?.panelLauncher,mode!=='ordinary');
  await assert.rejects(read(old,fresh),/assist_changed/,mode);
 }
});

test('目标或边界的单像素变化、缩放改变和重批都不能沿用原确认',async()=>{
 const before=await scene(1,1);
 for(const scenePromise of [scene(399,138),scene(363,113),scene(446,170),scene(13,100,[button],512)]){
  await assert.rejects(read(before,await scenePromise),VoiceSelectionChanged);
 }
 await assert.rejects(read(before,await scene(50,20),click,'previous'),VoiceSelectionChanged);
});

test('目标移动、遮挡、名称重复、其他控件变化、非导航操作和未确认的导航均拒绝复用',async()=>{
 const before=await scene(1,1);
 const tip={role:'AXHelpTag',frame:button.frame};
 for(const group of [[tip,button],[{...button,frame:{...button.frame,x:-349}}],[{...button,expanded:true}],
  [{...button,enabled:false}],[button,{...button,element_token:'other'}],[button,{...button,role:'AXStaticText',value:'已修改'}]]){
  await assert.rejects(read(before,await scene(2,1,group)),/assist_changed/);
 }
 await assert.rejects(read(before,await scene(2,1,[button],480,'新窗口')),/assist_changed/);
 for(const label of ['选择报表','下一页','展开详情']){
  const node={...button,label};
  await assert.rejects(read(await scene(1,1,[node]),await scene(2,1,[node])),/assist_changed/);
 }
 const field={...button,role:'AXTextField',label:'摘要',value:'原文'};
 await assert.rejects(read(await scene(1,1,[field]),await scene(2,1,[field]),{action:'setText',id:1,text:'修改'}),/assist_changed/);
});

test('按下展开仅在同名面板新出现且唯一的收起按钮和原位置均在面板内时认定生效',()=>{
 const panel={role:'AXGroup',label:'报表',frame:{x:-420,y:65,w:130,h:90}};
 const back={...button,label:'收起',frame:{x:-355,y:72,w:24,h:24}};
 const make=(nodes:unknown[],groups:unknown[]=[])=>voiceSurface('应用','视图',bounds,nodes,Buffer.alloc(0),groups).surface;
 const before=make([button]),after=make([back],[panel]);
 assert.equal(verifyLocalChange(before,click,after),true);
 assert.equal(verifyLocalChange(make([button],[panel]),click,after),false);
 assert.equal(verifyLocalChange(make([button,back]),click,after),false);
 for(const other of [make([back]),make([back],[panel,panel]),make([back],[{...panel,label:'预算'}]),
  make([back],[{...panel,hidden:true}]),make([back,back],[panel]),make([button,back],[panel]),
  make([back],[{...panel,frame:{...panel.frame,h:34}}]),
  make([{...back,frame:{...back.frame,x:-500}}],[panel])]){
  assert.equal(verifyLocalChange(before,click,other),false);
 }
});

test('超过规划条数上限的同名按钮也阻止复用，所在分组改变须重新选定窗口',async()=>{
 const extras=Array.from({length:99},(_,i)=>({...button,label:'项目'+i}));
 const controls=[button,...extras,{...button,element_token:'late'}];
 const s=await scene(1,1,controls);
 assert.equal(s.controls.length,100);
 await assert.rejects(read(s,await scene(2,1,controls)),VoiceSelectionChanged);
 const panel={role:'AXGroup',label:'图表',frame:{x:-420,y:65,w:130,h:90}};
 const create=(name:string)=>voiceSurface('应用','视图',bounds,[button],Buffer.alloc(0),[{...panel,label:name}]).surface;
 assert.notEqual(create('图表').axRevision,create('订单').axRevision);
});

test('文本框跨类型重名且超过规划条数上限时不能取得写入凭据',()=>{
 const field={...button,role:'AXTextField',label:'摘要',value:'原文'};
 const extras=Array.from({length:99},(_,i)=>({...button,label:'项目'+i}));
 const build=(last:typeof field)=>voiceSurface('应用','视图',bounds,[field,...extras,last],Buffer.alloc(0));
 assert.equal(build({...field,role:'AXTextArea',element_token:'late'}).tokens.has(1),false);
 assert.equal(build({...field,role:'AXButton',element_token:'late'}).tokens.get(1),'old');
});

test('低幅色差只能用于等动画结束，不能沿用旧批准，跨窗、取消或释放后不能再比较',async()=>{
 const controller=new AbortController();
 async function snapshot(n:number,title='视图'){
  const width=320,height=200;
  const png=await sharp({create:{width,height,channels:3,background:{r:n,g:120,b:120}}}).png().toBuffer();
  const {surface}=voiceSurface('应用',title,bounds,[button],png);
  const frame={png,width,height};
  await recordControlRegions(surface,frame,bounds,controller.signal);
  return {surface,frame};
 }
 const a=await snapshot(120),b=await snapshot(121),other=await snapshot(121,'另一窗口');
 const sample=await disclosureSample(a.surface,1,a.frame,controller.signal);
 assert.ok(sample);
 try{
  assert.equal(await sample.stable(b.surface,1,b.frame),true);
  assert.equal(await sample.stable(b.surface,2,b.frame),false);
  assert.equal(await sample.stable(b.surface,1,a.frame),false);
  assert.equal(await sample.stable(other.surface,1,other.frame),false);
  await assert.rejects(read(a.surface,b.surface),VoiceSelectionChanged);
  await assert.rejects(read(a.surface,b.surface,click,'superseded'),VoiceSelectionChanged);
  sample.clear();
  assert.equal(await sample.stable(b.surface,1,b.frame),false);
  const next=await disclosureSample(a.surface,1,a.frame,controller.signal);
  assert.ok(next);
  controller.abort();
  assert.equal(await next.stable(b.surface,1,b.frame),false);
  assert.equal(await disclosureSample(a.surface,1,a.frame,controller.signal),undefined);
 }finally{
  controller.abort();
  sample.clear();
  for(const s of [a,b,other])s.frame.png.fill(0);
 }
});

test('可逆栏重绘后只在连续两次完整回到批准图时派发，读到新图不得沿用，迟到和取消不重试',async t=>{
 const sidebar={...button,label:'隐藏侧边栏'};
 const before=await scene(1,1,[sidebar]),other=await scene(399,137,[sidebar]),third=await scene(381,124,[sidebar]);
 const moved=await scene(399,137,[{...sidebar,frame:{...sidebar.frame,x:-345}}]);
 const resized=await scene(399,137,[sidebar],510);
 const renamed=await scene(399,137,[sidebar],480,'新标题');
 let clock=0;
 t.mock.method(performance,'now',()=>clock);
 for(const mode of ['recover','new','denied','oscillate','resize','move','rename','timeout','cancel','duringPause','unknown'] as const){
  const controller=new AbortController(),buffers:Buffer[]=[],sent:number[]=[];
  const rows=[other,third,before,before];clock=0;
  const task=performWithRecheck(before,click,controller.signal,async inspect=>{
   const i=buffers.length;
   const surface=i===0?other:mode==='resize'?resized:mode==='move'?moved:mode==='rename'?renamed:
    mode==='oscillate'?(i%2?before:other):mode==='new'||mode==='denied'?other:rows[i]!;
   if(i>0)clock+=mode==='timeout'?2500:mode==='oscillate'?850:mode==='new'||mode==='denied'?1450:300;
   const png=Buffer.from('frame');buffers.push(png);
   try{
    await inspect(surface,async action=>{
     assert.deepEqual(action,click);
     sent.push(i);
     if(mode==='unknown')throw Error('assist_effect_unknown');
    });
    if(mode==='cancel')controller.abort();
    if(mode==='duringPause'&&i===1)setTimeout(()=>controller.abort(),10);
    return {png,width:320,height:200};
   }catch(error){png.fill(0);throw error;}
  },mode==='denied'||mode==='recover'?other.image:undefined);
  if(mode==='recover')await task;
  else if(mode==='new')await assert.rejects(task,e=>e instanceof VoiceSelectionChanged&&e.surface===other);
  else await assert.rejects(task,e=>e instanceof Error&&!(e instanceof VoiceSelectionChanged)&&
   e.message===(mode==='unknown'?'assist_effect_unknown':mode==='cancel'||mode==='duringPause'?'assist_cancelled':'assist_changed'));
  assert.deepEqual(sent,mode==='recover'||mode==='unknown'?[3]:[]);
  if(mode==='duringPause')assert.equal(buffers.length,2);
  assert.ok(buffers.length<=4&&buffers.every(x=>x.every(b=>b===0)));
 }
});

test('未选中单选项发生短暂重绘，仅完整回到原图两次才派发，改选和取消立即停止，稳定新图重新确认',async t=>{
 const radio={...button,role:'AXRadioButton',label:'年度',value:'0',selected:false};
 const before=await scene(1,1,[radio]),flash=await scene(399,137,[radio]);
 const restored=await scene(1,1,[{...radio,element_token:'fresh'}]);
 const changed=await scene(1,1,[{...radio,value:'1',selected:true}]);
 let clock=0;
 t.mock.method(performance,'now',()=>clock);
 for(const mode of ['recover','selection','cancel','new'] as const){
  const controller=new AbortController(),sent:number[]=[];
  let reads=0;
  clock=0;
  const task=performWithRecheck(before,click,controller.signal,async inspect=>{
   const i=reads++;
   const surface=i===0||mode==='new'?flash:mode==='selection'&&i===2?changed:restored;
   if(i)clock+=mode==='new'?1450:300;
   await inspect(surface,async action=>{assert.deepEqual(action,click);sent.push(i);});
   if(mode==='cancel'&&i===1)controller.abort();
   return {png:Buffer.alloc(3),width:1,height:1};
  });
  if(mode==='recover')await task;
  else if(mode==='new')await assert.rejects(task,e=>e instanceof VoiceSelectionChanged&&e.surface===flash);
  else await assert.rejects(task,mode==='cancel'?/assist_cancelled/:/assist_changed/);
  assert.deepEqual(sent,mode==='recover'?[2]:[],mode);
  assert.equal(reads,mode==='recover'||mode==='selection'?3:2,mode);
 }
});

test('需要逐步确认的可逆操作先核对连续画面，控件在等待中改名或移动则终止',async()=>{
 const show={...button,label:'显示工具栏'};
 const first=await scene(400,143,[show]),changed=await scene(401,143,[show]);
 const read=async (...frames:VoiceSurface[])=>choiceForConfirmation(first,click,async()=>{
  assert.ok(frames.length);return frames.shift()!;
 },signal);
 assert.equal(await read(changed,changed),changed);
 assert.equal(await read(changed,first,first),first);
 await assert.rejects(read(changed,await scene(401,143,[{...show,label:'隐藏工具栏'}])),/assist_changed/);
 await assert.rejects(read(await scene(401,143,[{...show,frame:{...button.frame,x:-351}}])),/assist_changed/);
 const generic=await scene(400,143);
 assert.equal(await choiceForConfirmation(generic,click,async()=>assert.fail('普通点击无权重绑'),signal),generic);
});

test('视觉规划完成后折叠控件和选项均需两次新读取，点击前的复查权限不变',async()=>{
 for(const item of [{...button,label:'更多详情',expanded:false},
  {...button,role:'AXRadioButton',label:'按月份',value:'0'}]){
  const plan=await scene(400,143,[item]),redraw=await scene(401,143,[item]);
  const stable=await scene(402,143,[item]);
  const next=async(...frames:VoiceSurface[])=>{
   const current=await choiceForConfirmation(plan,click,async()=>{
    assert.ok(frames.length);return frames.shift()!;
   },signal,true);
   assert.equal(frames.length,0);
   return current;
  };
  assert.equal(await next(plan,plan),plan);
  assert.equal(await next(plan,redraw,redraw),redraw);
  assert.equal(await next(redraw,stable,stable),stable);
  await assert.rejects(next(plan,redraw,stable),/assist_changed/);
  await assert.rejects(next(plan,await scene(400,143,[{...item,label:'其他项目'}])),/assist_changed/);
  if(item.role==='AXButton')await assert.rejects(next(plan,await scene(400,143,[{...item,expanded:true}])),/assist_changed/);
 }
 const ordinary=await scene(400,143);
 assert.equal(await choiceForConfirmation(ordinary,click,async()=>assert.fail(),signal,true),ordinary);
});

test('分节按钮确认后局部重绘，只能在连续两帧恢复原批准版本后派发一次',async()=>{
 const item={...button,label:'更多详情',expanded:false};
 const original=await scene(400,143,[item]),flash=await scene(401,143,[item]);
 const changed=await scene(400,143,[{...item,expanded:true}]);
 const run=async(samples:VoiceSurface[],prior?:string)=>{
  let sends=0;
  await performWithRecheck(original,click,signal,async inspect=>{
   const current=samples.shift();
   assert.ok(current);
   await inspect(current,async()=>{
    assert.equal(current,original);
    assert.equal(samples.length,0);
    sends++;
   });
   return {width:1,height:1,png:Buffer.from([1])};
  },prior);
  assert.equal(sends,1);
 };
 await run([flash,original,original]);
 await assert.rejects(run([flash,original,changed]),/assist_changed/);
 await assert.rejects(run([flash,flash],'superseded'),VoiceSelectionChanged);
 const controller=new AbortController();
 await assert.rejects(performWithRecheck(original,click,controller.signal,async inspect=>{
  await inspect(flash,async()=>assert.fail('重绘中不得操作'));
  controller.abort();
  return {width:1,height:1,png:Buffer.from([1])};
 }),/assist_cancelled/);
});
