import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {VoicePerformance} from '../desktop/voice-performance.js';
import {VoiceBar} from '../desktop/voice-bar.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {AssistImageGuard,performWithRecheck,VoiceSelectionChanged} from '../desktop/assist-capture.js';
import {actionStep,canVerifyLocally,describeAction,verifyAction,verifyLocalChange,voiceSurface,type VoiceAction} from '../desktop/voice-controls.js';
import {recordControlRegions} from '../desktop/voice-region.js';

const frame={x:10,y:20,w:120,h:28};
const button={role:'AXButton',actions:['AXPress'],enabled:true,frame,label:'下一页',element_token:'snapshot:1'};
const field={...button,role:'AXTextField',label:'计划',element_token:'snapshot:2',value:'原文'};
const view=(elements:unknown[],image='one')=>voiceSurface('试验','窗口',{x:0,y:0,width:640,height:480},elements,Buffer.from(image));
const click={action:'click',id:1} as const;
test('操作只绑定当前窗口内唯一可见控件，驱动令牌、原有文本和危险按钮不进入规划请求',()=>{
 const {surface,tokens}=view([button,field,{...button,label:'发送'},{...button,enabled:false},
  {...button,subrole:'AXCloseButton'},{...button,frame:{...frame,x:-40}},{...field,subrole:'AXSecureTextField'},
  {...button,label:'删除记录'},{...button,label:'允许登录'},{...button,role:'AXMenuBar'},{...button,label:'忽略'}]);
 assert.deepEqual(surface.controls.map(c=>c.label),['下一页','计划']);
 assert.doesNotMatch(JSON.stringify(surface),/snapshot:|原文|忽略/);
 assert.equal(describeAction(surface,click).confirm,false);
 assert.deepEqual(actionStep(surface,tokens,click),{tool:'click',args:{element_token:'snapshot:1',delivery_mode:'background'}});
 assert.throws(()=>actionStep(surface,tokens,{...click,id:2}),/assist_control_blocked/);
 assert.throws(()=>actionStep(view([button,button]).surface,tokens,click),/assist_control_blocked/);
 assert.equal(describeAction(view([{...button,label:'自定义操作'}]).surface,click).confirm,true);
 const edit={action:'setText',id:2,text:'新文'} as const;
 assert.equal(describeAction(surface,edit).confirm,true);
 assert.equal(describeAction(view([button,{...field,role:'AXTextField',value:''}]).surface,edit).confirm,true);
 assert.equal(verifyAction(surface,edit,view([button,{...field,value:'第三方变更'}],'two').surface),false);
 assert.equal(verifyAction(surface,edit,view([button,{...field,value:'新文'}],'two').surface),true);
 for(const change of [{identifier:'another'},{frame:{...frame,y:220}}]){
  assert.equal(verifyAction(surface,edit,view([button,{...field,value:'新文',...change}],'two').surface),false);
 }
 const overflow=[button,{...field,value:'新文'},...Array.from({length:98},(_,i)=>({...button,label:'项目'+i})),{...field,role:'AXTextArea'}];
 assert.equal(verifyAction(surface,edit,view(overflow,'two').surface),false);
 const other={...button,label:'报名参加',element_token:'snapshot:3'};
 for(const change of [{visible:false},{hidden:true},{actions:[]},{help:'发送'}]){
  assert.notEqual(view([button,other]).surface.revision,view([{...button,...change},other]).surface.revision);
 }
 assert.equal(verifyAction(surface,click,surface),false);
 assert.equal(verifyAction(surface,click,view([button,field],'animation').surface),false);
 assert.equal(view([{...button,role:'AXCheckBox',label:'公开我的个人资料'}]).surface.controls.length,0);
 const check={...button,role:'AXCheckBox',value:'0',label:'处理完成'};
 assert.ok(describeAction(view([check]).surface,click).confirm);
 assert.ok(describeAction(view([{...check,label:'下一页'}]).surface,click).confirm);
 assert.equal(verifyAction(view([check]).surface,click,view([check],'two').surface),false);
 assert.equal(verifyAction(view([check]).surface,click,view([{...check,value:'1'}],'two').surface),true);
});

const target={botId:'assistant',roomId:'r'};
function fixture(frontmost=true,streaming=false,performance?:VoicePerformance){
 const hints:({kind:string;text:string}|undefined)[]=[];
 const windowId=randomUUID(),ops:VoiceAction[]=[],requests:any[]=[],screens:Buffer[]=[];
 let text='原文',page=0,fail=false;
 const planner:any[]=[],transcripts:(()=>Promise<unknown>)[]=[];
 const bar=new VoiceBar(async(_route,raw)=>{
  const body=raw as any;
  requests.push(body);
  if(body.action==='inspectVoice')return {ok:true,stamp:'host',provider:'https://model.test',asr:'https://audio.test',model:'vision',streaming};
  if(body.action==='voiceAudio'){
   if(body.packet.action==='start')return {ok:true,id:randomUUID()};
   if(body.packet.action==='audio'||body.packet.action==='cancel')return {ok:true};
   const transcript=transcripts.shift();
   return transcript?transcript():{ok:true,text:'操作请求',controlId:randomUUID()};
  }
  if(body.action==='controlStep'){
   const plan=planner.shift();
   if(typeof plan==='function')return plan();
   if(plan instanceof Error)throw plan;
   return {ok:true,plan};
  }
  return {ok:true};
 },undefined,()=>new VoiceComputer({
  guide(id,value){assert.equal(id,windowId);hints.push(value);},
  async controlList(){return [{id:windowId,label:'试验 · 1',app:'试验',frontmost}];},
  async observe(){
   const png=Buffer.from(String(page)+text);screens.push(png);
   const surface=view([button,{...field,value:text},{...button,label:page===1?'展开详情':'第'+String(page+1)+'页'}],png.toString()).surface;
   return {app:'试验',frame:{png,width:200,height:100},surface};
  },
  async perform(_id,before,action,signal){
   signal.throwIfAborted();
   if(before.revision!==view([button,{...field,value:text},{...button,label:page===1?'展开详情':'第'+String(page+1)+'页'}],String(page)+text).surface.revision)throw Error('assist_changed');
   ops.push(action);
   if(fail)throw Error('unknown');
   if(action.action==='click')page++;
   if(action.action==='setText')text=action.text;
  },close(){}
 }),{notify(){},performance});
 const send=async(input:unknown):Promise<any>=>bar.invoke(target,input);
 const inspect=()=>send({action:'inspect',control:true});
 const start=(stamp:string)=>send({action:'begin',control:true,stamp,confirmed:true});
 const audio=(id:string)=>send({action:'audio',id,packet:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(128).toString('base64')}});
 const draft=(id:string,sequence=1)=>send({action:'draft',id,question:'操作请求',sequence});
 return {bar,send,start,audio,draft,inspect,ops,hints,requests,planner,screens,windowId,transcripts,change:()=>{text='人已修改';},unknown:()=>{fail=true;}};
}

test('明确预览和确认窗口，凭最终口述逐步重新看屏，模型及前端均不能更换操作目标',async t=>{
 const f=fixture(false);t.after(()=>f.bar.close());
 const pick=await f.inspect();
 assert.equal(pick.control.windowId,'');
 await assert.rejects(f.start(pick.stamp),/assist_changed/);
 const selected=await f.send({action:'inspect',control:true,windowId:f.windowId});
 assert.ok(selected.control.preview.png);
 await assert.rejects(f.send({action:'begin',stamp:selected.stamp,confirmed:true}),/assist_changed/);
 await assert.rejects(f.start(pick.stamp),/assist_changed/);
 const {id}=await f.start(selected.stamp);
 await assert.rejects(f.draft(id),/assist_stale/);
 assert.deepEqual(await f.audio(id),{ok:true,text:'操作请求'});
 await assert.rejects(f.send({action:'draft',id,sequence:1,question:'其他内容'}),/assist_stale/);
 await assert.rejects(f.send({action:'controlStep',id,sequence:1,png:'x'}),/assist_invalid/);
 const expand={...click,id:3};
 f.planner.push(click,expand,{action:'answer',text:'已展开'});
 assert.equal((await f.draft(id)).answer.suggestion,'已展开');
 assert.deepEqual(f.ops,[click,expand]);
 const steps=f.requests.filter(r=>r.action==='controlStep');
 assert.deepEqual(steps.map(r=>[r.step,r.results.length]),[[1,0],[2,1],[3,2]]);
 assert.equal(new Set(steps.map(r=>r.png)).size,3);
 assert.ok(steps[0].controls.some((c:{label:string})=>c.label==='下一页'));
 assert.ok(steps.slice(1).every(row=>row.controls.every((c:{label:string})=>c.label!=='下一页')));
 assert.equal(new Set(steps.map(r=>r.controlId)).size,1);
 assert.equal(f.screens.every(buf=>buf.every(b=>b===0)),true);
 await f.send({action:'accept',id,sequence:1});
 await assert.rejects(f.draft(id,2),/assist_stale/);
});

test('审批绑定单个动作，拒绝、改口、并发修改、重复点击和不明结果不重放',async t=>{
 for(const mode of ['approve','refuse','interrupt','changed','unknown']){
  const f=fixture();t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp);
  await f.audio(id);
  f.planner.push({action:'setText',id:2,text:'新文'},{action:'answer',text:'已填好'});
  const pending=f.draft(id);
  const outcome=pending.then(value=>value.answer.suggestion,(e:Error)=>e.message);
  await new Promise<void>(resolve=>setImmediate(resolve));
  const {progress}=await f.send({action:'heartbeat',id});
  assert.ok(progress.approval.label.includes('新文'));
  const decide={action:'decide',id,sequence:1,approvalId:progress.approval.id,allow:mode!=='refuse'};
  await assert.rejects(f.send({...decide,approvalId:randomUUID()}),/assist_stale/);
  assert.equal(f.ops.length,0);
  if(mode==='changed')f.change();
  if(mode==='unknown')f.unknown();
  if(mode==='interrupt')await f.send({action:'interrupt',id,sequence:1});
  else await f.send(decide);
  await assert.rejects(f.send(decide),/assist_stale/);
  assert.match(await outcome,mode==='approve'?/已填好/:mode==='refuse'?/未执行/:mode==='interrupt'?/assist_cancelled/:mode==='changed'?/assist_changed/:/assist_effect_unknown/);
  assert.equal(f.ops.length,['approve','unknown'].includes(mode)?1:0);
  assert.equal(f.requests.filter(v=>v.action==='controlStep').length,mode==='approve'?2:1);
 }
});

test('开始规划之前取消语音不能用新序号重放，下一次真实录音仍能恢复',async t=>{
 for(const before of ['clip','interrupt']){
  const f=fixture();t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp),clip=randomUUID();
  await f.send({action:'audio',id,packet:{action:'transcribe',id:clip,audioBase64:Buffer.alloc(128).toString('base64')}});
  if(before==='clip')await f.send({action:'audio',id,packet:{action:'cancel',id:clip}});
  else await f.send({action:'interrupt',id,sequence:1});
  const sequence=before==='clip'?1:2;
  await assert.rejects(f.draft(id,sequence),/assist_stale/);
  assert.equal(f.requests.filter(r=>r.action==='controlStep').length,0);
  f.planner.push({action:'answer',text:'新问题'});
  await f.audio(id);
  assert.equal((await f.draft(id,sequence)).answer.suggestion,'新问题');
 }
});

test('原生滚动区只使用唯一的可见竖向轨道令牌，并核对同一区域的移动方向',()=>{
 const region={role:'AXScrollArea',frame:{x:10,y:20,w:440,h:360},label:'列表'};
 const page={...button,subrole:'AXIncrementPage',label:undefined,enabled:undefined,frame:{x:435,y:80,w:11,h:290}};
 const dec={...page,subrole:'AXDecrementPage',element_token:'snapshot:new',frame:{x:435,y:22,w:11,h:50}};
 const scrolled={...page,frame:{...page.frame,y:145,h:225}};
 const read=(nodes:unknown[],obs:unknown[]=[region],image='start')=>voiceSurface('示例','窗口',
  {x:0,y:0,width:500,height:460},nodes,Buffer.from(image),obs);
 const {surface,tokens}=read([page]);
 assert.equal(surface.controls.length,1);
 const plan={action:'scroll',id:1,direction:'down'} as const;
 assert.deepEqual(actionStep(surface,tokens,plan),{tool:'scroll',args:{
  element_token:page.element_token,direction:'down',amount:4,delivery_mode:'background'
 }});
 const after=read([dec,scrolled],[region],'after').surface;
 assert.equal(verifyAction(surface,plan,after),true);
 assert.equal(verifyAction(surface,{...plan,direction:'up'},after),false);
 assert.equal(verifyAction(after,{...plan,direction:'up'},surface),true);
 assert.equal(verifyAction(surface,plan,read([page],[region],'animation').surface),false);
 assert.equal(verifyAction(surface,plan,read([dec,scrolled],[{...region,frame:{...region.frame,h:370}}],'after').surface),false);
 for(const nodes of [[page,page],[{...page,enabled:false}],[{...page,hidden:true}],[{...page,frame:{...page.frame,x:190}}],
  [{...page,element_token:undefined}],[{...page,actions:[]}],[{...page,frame:{...page.frame,h:350}}]]){
  assert.deepEqual(read(nodes).surface.controls,[]);
 }
 assert.deepEqual(read([page],[{...region,enabled:false}]).surface.controls,[]);
 assert.throws(()=>describeAction(read([page],[region,region]).surface,plan),/assist_control_blocked/);
});

test('控制模型出错后不重试、不保留失败历史，迟到的打断不影响新的口述',async t=>{
 const f=fixture();t.after(()=>f.bar.close());
 const {id}=await f.start((await f.inspect()).stamp);
 f.planner.push({action:'answer',text:'第一轮'},Error('assist_control_protocol'),Error('assist_control_provider'),{action:'answer',text:'新结果'});
 await f.audio(id);await f.draft(id);await f.send({action:'accept',id,sequence:1});
 for(const [sequence,code] of [[2,'assist_control_protocol'],[3,'assist_control_provider']] as const){
  await f.audio(id);
  await assert.rejects(f.draft(id,sequence),new RegExp(code));
  await assert.rejects(f.send({action:'accept',id,sequence}),/assist_stale/);
  await f.send({action:'interrupt',id,sequence});
 }
 await f.audio(id);assert.equal((await f.draft(id,4)).answer.suggestion,'新结果');
 const calls=f.requests.filter(row=>row.action==='controlStep');
 assert.equal(calls.length,4);assert.equal(calls[1].previous.suggestion,'第一轮');
 assert.equal(calls[2].previous,undefined);assert.equal(calls[3].previous,undefined);
 assert.equal(f.ops.length,0);
});

test('已核对操作后模型回复异常只报告本轮已验证步数，不接受、不重放且下一句仍可执行',async t=>{
 for(const issue of ['protocol','provider'] as const){
  const f=fixture();t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp);
  const actions=issue==='protocol'?[click]:[click,{...click,id:3}];
  f.planner.push({action:'answer',text:'上轮结论'},...actions,Error('assist_control_'+issue),click,{action:'answer',text:'下一轮'});
  await f.audio(id);await f.draft(id);await f.send({action:'accept',id,sequence:1});
  await f.audio(id);
  await assert.rejects(f.send({action:'draft',id,sequence:2,question:'操作请求',partial:{verifiedSteps:5,issue}}),/assist_invalid/);
  assert.deepEqual(await f.draft(id,2),{ok:true,partial:{verifiedSteps:actions.length,issue}});
  assert.deepEqual(f.ops,actions);
  await assert.rejects(f.send({action:'accept',id,sequence:2}),/assist_stale/);
  await assert.rejects(f.draft(id,2),/assist_stale/);
  await assert.rejects(f.draft(id,3),/assist_stale/);
  await f.send({action:'interrupt',id,sequence:2});
  await f.audio(id);
  assert.equal((await f.draft(id,3)).answer.suggestion,'下一轮');
  await f.send({action:'accept',id,sequence:3});
  const plans=f.requests.filter(r=>r.action==='controlStep');
  assert.equal(plans.length,actions.length+4);
  assert.equal(plans[1].previous.suggestion,'上轮结论');
  assert.equal(plans.at(-2).previous,undefined);
  assert.deepEqual(plans.at(-2).results,[]);
  assert.deepEqual(f.ops,[...actions,click]);
 }
});

test('第一步核对后打断，迟到的模型失败不能覆盖新口述或生成部分回执',async t=>{
 const f=fixture();t.after(()=>f.bar.close());
 const {id}=await f.start((await f.inspect()).stamp);
 let reject!:(error:Error)=>void;
 const waiting=new Promise<void>(resolve=>{
  const delayed=()=>new Promise<never>((_,fail)=>{reject=fail;resolve();});
  f.planner.push(click,delayed,{action:'answer',text:'新口述'});
 });
 await f.audio(id);
 const old=f.draft(id);
 await waiting;
 await f.send({action:'interrupt',id,sequence:1});
 await f.audio(id);
 assert.equal((await f.draft(id,2)).answer.suggestion,'新口述');
 reject(Error('assist_control_provider'));
 await assert.rejects(old,/assist_cancelled/);
 await f.send({action:'accept',id,sequence:2});
 assert.deepEqual(f.ops,[click]);
});

test('翻页改变画面后重复提议相同动作只执行一次，下一句独立重新授权',async t=>{
 const f=fixture();t.after(()=>f.bar.close());
 const {id}=await f.start((await f.inspect()).stamp);
 f.planner.push(click,click,click,{action:'answer',text:'完成'});
 await f.audio(id);
 assert.match((await f.draft(id)).answer.suggestion,/停止重复操作/);
 assert.deepEqual(f.ops,[click]);
 await f.send({action:'accept',id,sequence:1});
 await f.audio(id);
 assert.equal((await f.draft(id,2)).answer.suggestion,'完成');
 assert.deepEqual(f.ops,[click,click]);
});

test('可疑声音先冻结审批，仅确认无语音时恢复原卡，改口后不能再用旧卡',async t=>{
 for(const streaming of [false,true]){
  const f=fixture(true,streaming);t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp);
  const speak=async(tentative:boolean)=>{
   const flags=tentative?{tentative:true}:{};
   if(!streaming)return f.send({action:'audio',id,...flags,packet:{action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(128).toString('base64')}});
   const start=await f.send({action:'audio',id,...flags,packet:{action:'start'}});
   const packet={action:'finish',id:start.id,sequence:0,pcm:'AAA='};
   if(tentative)await assert.rejects(f.send({action:'audio',id,packet,tentative:true}),/assist_invalid/);
   return f.send({action:'audio',id,packet});
  };
  const hold={action:'hold',sequence:1,id},heartbeat={action:'heartbeat',id};
  await assert.rejects(f.send(hold),/assist_stale/);
  await assert.rejects(speak(true),/assist_invalid/);
  await speak(false);
  f.planner.push({action:'setText',id:2,text:'新文'},{action:'answer',text:'已停止'});
  const old=f.draft(id).then(()=>'',(e:Error)=>e.message);
  await new Promise<void>(done=>setImmediate(done));
  const {progress}=await f.send(heartbeat);
  const decide={action:'decide',id,sequence:1,approvalId:progress.approval.id,allow:true};
  await assert.rejects(f.send({...hold,sequence:2}),/assist_stale/);
  for(const empty of [async()=>({ok:true,text:' '}),async()=>{throw Error('voice_no_speech');}]){
   await f.send(hold);
   await assert.rejects(f.send(hold),/assist_stale/);
   assert.equal((await f.send(heartbeat)).progress,undefined);
   await assert.rejects(f.send(decide),/assist_stale/);
   await assert.rejects(speak(false),/assist_stale/);
   f.transcripts.push(empty);
   assert.deepEqual(await speak(true),{ok:true,text:''});
   assert.equal((await f.send(heartbeat)).progress.approval.id,decide.approvalId);
  }
  await f.send(hold);
  assert.deepEqual(await speak(true),{ok:true,text:'操作请求'});
  assert.deepEqual(f.requests.filter(r=>r.tentative).map(r=>r.sequence),[2,2,2]);
  await assert.rejects(speak(true),/assist_invalid/);
  await assert.rejects(f.send(decide),/assist_stale/);
  await assert.rejects(f.draft(id,2),/assist_stale/);
  await f.send({action:'interrupt',sequence:1,id});
  assert.equal(await old,'assist_cancelled');
  assert.equal((await f.draft(id,2)).answer.suggestion,'已停止');
  assert.equal(f.ops.length,0);
 }
});

test('派发前挂起需重新校验，已派发或同名未知异常绝不重复',async()=>{
 for(const mode of ['revalidate','before','after','unknown','stop']){
  let pass=0,attempts=0,dispatched=0,done=false,release!:()=>void;
  const row={id:randomUUID(),label:'测试',app:'测试',frontmost:true};
  const computer=new VoiceComputer({
   async controlList(){return [row];},
   async observe(){
    const png=Buffer.from(String(dispatched));
    const surface=view([dispatched?{...button,label:'上一页'}:button],png.toString()).surface;
    return {app:row.app,surface,frame:{png,width:200,height:100}};
   },
   async perform(_id,_surface,_action,_signal,check){
    attempts++;
    if(attempts===1&&mode==='before')release=computer.hold(1);
    check!();
    dispatched++;
    if(mode==='unknown')throw Error('assist_held');
    if(mode==='after')release=computer.hold(1);
   },close(){}
  });
  await computer.preview();
  const result=computer.run({sequence:1,controlId:randomUUID(),guard:()=>{},
   revalidate:async()=>{if(++pass===1&&(mode==='revalidate'||mode==='stop'))release=computer.hold(1);},
   request:async()=>dispatched?{action:'answer',text:'已核对'}:click,
  }).then(()=>{done=true;return 'ok';},(e:Error)=>{done=true;return e.message;});
  await new Promise<void>(resolve=>setImmediate(resolve));
  if(mode!=='unknown'){
   assert.equal(done,false);assert.equal(dispatched,mode==='after'?1:0);
   if(mode==='stop')computer.interrupt();
   else release();
  }
  assert.equal(await result,mode==='unknown'?'assist_effect_unknown':mode==='stop'?'assist_cancelled':'ok');
  assert.equal(dispatched,mode==='stop'?0:1);
  assert.equal(pass,mode==='before'||mode==='revalidate'?2:1);
  computer.close();
 }
});

test('单选项画面稳定变化后旧审批失效，新审批仅允许一次，拒绝或再次变化都不派发',async t=>{
 const radio={...button,role:'AXRadioButton',subrole:'AXSegment',label:'简洁视图',value:'0'};
 const initial=view([radio],'A').surface,updated=view([radio],'B').surface;
 assert.equal(initial.axRevision,updated.axRevision);
 assert.notEqual(initial.image,updated.image);
 const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
 for(const mode of ['approve','refuse','changeAgain','afterDispatch']){
  const row={id:randomUUID(),label:'试验',app:'试验',frontmost:true};
  const baselines:string[]=[],sent:VoiceAction[]=[],receipts:unknown[]=[];
  const computer=new VoiceComputer({
   async controlList(){return [row];},
   async observe(){
    const png=Buffer.from(sent.length?'已切换':'A');
    const surface=sent.length?view([{...radio,value:'1'}],png.toString()).surface:initial;
    return {app:row.app,surface,frame:{png,width:200,height:100}};
   },
   async perform(_id,before,action,_signal,check,superseded){
    assert.equal(superseded,baselines.length===0?undefined:initial.image);
    baselines.push(before.revision);
    if(baselines.length===1)throw new VoiceSelectionChanged(updated);
    if(mode==='changeAgain')throw new VoiceSelectionChanged(view([radio],'C').surface);
    check!();
    sent.push(action);
    if(mode==='afterDispatch')throw new VoiceSelectionChanged(view([radio],'C').surface);
   },close(){}
  });
  t.after(()=>computer.close());
  await computer.preview();
  const outcome=computer.run({sequence:1,controlId:randomUUID(),guard:()=>{},revalidate:async()=>{},
   request:async input=>{
    receipts.push(input.results);
    return sent.length?{action:'answer',text:'已切换'}:click;
   },
  }).then(result=>'suggestion' in result?result.suggestion:'部分完成',(error:Error)=>error.message);
  await tick();
  const first=computer.progress?.approval;
  assert.ok(first);
  assert.equal(first.label,'点击「简洁视图」');
  computer.decide(1,first.id,true);
  await tick();
  const fresh=computer.progress?.approval;
  assert.ok(fresh);
  assert.notEqual(fresh.id,first.id);
  assert.equal(fresh.label,'画面已变化，请重新确认 · '+first.label);
  assert.throws(()=>computer.decide(1,first.id,true),/assist_stale/);
  assert.equal(computer.progress?.approval?.id,fresh.id);
  assert.deepEqual(baselines,[initial.revision]);
  assert.equal(sent.length,0);
  computer.decide(1,fresh.id,mode!=='refuse');
  assert.throws(()=>computer.decide(1,fresh.id,true),/assist_stale/);
  await tick();
  assert.equal(computer.progress?.approval,undefined);
  const expected=mode==='approve'?/^已切换$/:mode==='refuse'?/未执行/:
   mode==='afterDispatch'?/^assist_effect_unknown$/:/^assist_changed$/;
  assert.match(await outcome,expected);
  assert.deepEqual(baselines,mode==='refuse'?[initial.revision]:[initial.revision,updated.revision]);
  assert.deepEqual(sent,mode==='approve'||mode==='afterDispatch'?[click]:[]);
  assert.deepEqual(receipts,mode==='approve'?[[],[first.label+'，已核对窗口变化']]:[[]]);
 }
});

test('同样的读取错误只在派发前能确认未执行，派发后或回读失败均保留未知结果且不重试',async t=>{
 for(const stage of ['before','after','readback']){
  const row={id:randomUUID(),label:'测试',app:'测试',frontmost:true};
  let attempts=0,dispatched=0;
  const computer=new VoiceComputer({
   async controlList(){return [row];},
   async observe(){
    if(dispatched)throw Error('assist_capture');
    const png=Buffer.from('窗口');
    return {app:row.app,surface:view([button]).surface,frame:{png,width:200,height:100}};
   },
   async perform(_id,_surface,_action,_signal,check){
    attempts++;
    if(stage==='before')throw Error('assist_capture');
    check!();
    dispatched++;
    if(stage==='after')throw Error('assist_capture');
   },close(){}
  });
  t.after(()=>computer.close());
  await computer.preview();
  await assert.rejects(computer.run({sequence:1,controlId:randomUUID(),guard:()=>{},
   revalidate:async()=>{},request:async()=>click,
  }),{message:stage==='before'?'assist_recheck_failed':'assist_effect_unknown'});
  assert.equal(attempts,1);
  assert.equal(dispatched,stage==='before'?0:1);
  assert.equal(computer.progress,undefined);
 }
});

test('候选语音失败、取消、手动打断后迟到的空结果均不能恢复旧操作',async t=>{
 for(const mode of ['failure','missing','cancel','interrupt','stop']){
  const f=fixture();t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp);
  await f.audio(id);f.planner.push(click);
  const old=f.draft(id).then(()=>'',(e:Error)=>e.message);
  await f.send({action:'hold',id,sequence:1});
  let publish!:(v:unknown)=>void;
  f.transcripts.push(async()=>{
   if(mode==='failure')throw Error('voice_request_timeout');
   if(mode==='missing')return {ok:true};
   return new Promise(resolve=>{publish=resolve;});
  });
  const packet={action:'transcribe',id:randomUUID(),audioBase64:Buffer.alloc(128).toString('base64')};
  const candidate=f.send({action:'audio',id,tentative:true,packet});
  const interrupt=()=>f.send({action:'interrupt',id,sequence:1});
  if(mode==='failure'||mode==='missing'){
   await assert.rejects(candidate,mode==='failure'?/voice_request_timeout/:/assist_invalid/);
  }else{
   if(mode==='interrupt')await interrupt();
   if(mode==='stop')await f.send({action:'stop',id});
   if(mode==='cancel')await f.send({action:'audio',id,packet:{action:'cancel',id:packet.id}});
   publish({ok:true,text:''});
   await assert.rejects(candidate,/assist_cancelled/);
  }
  await new Promise<void>(resolve=>setImmediate(resolve));
  if(mode!=='interrupt'&&mode!=='stop')await interrupt();
  assert.equal(await old,'assist_cancelled');
  assert.equal(f.ops.length,0);
 }
});

test('本机预取单帧只供本轮规划，校验授权后才用，过期、变窗或停止时清空',async()=>{
 for(const mode of ['fresh','stale','changed','cancel'] as const){
  const id=randomUUID(),images:Buffer[]=[],plans:string[]=[];
  let checks=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async checkControl(){checks++;if(mode==='changed')throw Error('assist_changed');return true;},
   async observe(){
    const png=Buffer.from('image'+images.length);
    images.push(png);
    return {app:'试验',surface:view([button]).surface,frame:{png,width:12,height:12},
     capturedAt:performance.now()-(mode==='stale'?5000:0)};
   },
   async perform(){assert.fail('预读不应操作');},close(){}
  });
  computer.prefetch();
  assert.equal(images.length,0);
  await computer.preview();
  computer.prefetch();computer.prefetch();
  assert.equal(images.length,2);
  if(mode==='cancel')computer.interrupt();
  const result=computer.run({sequence:1,controlId:randomUUID(),guard:()=>{},revalidate:async()=>{},
   request:async payload=>{plans.push(Buffer.from(String(payload.png),'base64').toString());return {action:'answer',text:'已查看'};}});
  if(mode==='changed')await assert.rejects(result,/assist_changed/);
  else await result;
  assert.equal(checks,mode==='cancel'?0:1);
  assert.deepEqual(plans,mode==='changed'?[]:[mode==='fresh'?'image1':'image2']);
  assert.ok(images.every(png=>png.every(v=>v===0)));
  computer.close();
 }
});


test('失败响应保留模型调用与用量，不能夹带操作或重发原指令',async t=>{
 const rows:Record<string,number>[]=[];
 const metrics=new VoicePerformance('');
 metrics.record=row=>rows.push(row);
 for(const invalid of [false,true]){
  const f=fixture(true,false,metrics);t.after(()=>f.bar.close());
  const {id}=await f.start((await f.inspect()).stamp);
  f.planner.push(()=>({ok:true,controlError:'assist_control_protocol',...(invalid?{plan:click}:{}),
   metrics:{calls:2,inputTokens:71,outputTokens:9,corrected:true,usageReported:true,modelMs:43}}));
  await f.audio(id);
  await assert.rejects(f.draft(id),invalid?/assist_invalid/:/assist_control_protocol/);
  assert.equal(f.ops.length,0);
  assert.equal(f.requests.filter(r=>r.action==='controlStep').length,1);
 }
 assert.equal(rows.length,2);
 assert.deepEqual(rows.map(r=>[r.calls,r.inputTokens,r.outputTokens,r.corrected,r.failed,r.verified]),[[2,71,9,1,1,0],[2,71,9,1,1,0]]);
});

test('重新确认后遇到旧图，仅在完整复核回到新批准图时操作一次，取样结束后才请求新决定',async()=>{
 const radio={...button,role:'AXRadioButton',value:'0',label:'日程'};
 const sample=(image:string,value='0')=>view([{...radio,value}],image).surface;
 const old=sample('A'),approved=sample('B'),other=sample('C'),changed=sample('B','1');
 for(const mode of ['renew','return','oscillate','other','semantic','abort','unknown','persistent'] as const){
  const controller=new AbortController(),frames:Buffer[]=[],sent:number[]=[];
  const initial=mode==='renew';
  const rows=initial?[approved,approved]:[old,mode==='oscillate'?other:old,
   mode==='semantic'?changed:mode==='other'?other:mode==='persistent'?old:approved];
  let finished=0;
  const result=performWithRecheck(initial?old:approved,click,controller.signal,async inspect=>{
   const surface=rows[frames.length]!;
   const png=Buffer.from(surface.image);
   frames.push(png);
   try{
    await inspect(surface,async()=>{
     sent.push(frames.length);
     if(mode==='unknown')throw Error('assist_effect_unknown');
    });
    if(mode==='abort'&&frames.length===2)controller.abort();
    finished++;
    return {png,width:200,height:100};
   }catch(error){png.fill(0);throw error;}
  },initial?undefined:old.image);
  if(initial)await assert.rejects(result,error=>error instanceof VoiceSelectionChanged&&error.surface===approved);
  else if(mode==='return')await result;
  else await assert.rejects(result,{message:mode==='abort'?'assist_cancelled':mode==='unknown'?'assist_effect_unknown':'assist_changed'});
  assert.equal(frames.length,initial||mode==='abort'||mode==='oscillate'?2:3);
  if(initial)assert.equal(finished,2);
  assert.ok(frames.every(png=>png.every(byte=>byte===0)));
  assert.deepEqual(sent,mode==='return'||mode==='unknown'?[3]:[]);
 }
});

test('停顿续用首个尚未完成的读取，继续停顿不能无限续期或让旧图进入规划',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const id=randomUUID(),images:Buffer[]=[],signals:AbortSignal[]=[];
 let finish!:()=>void;
 const computer=new VoiceComputer({
  async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
  async checkControl(){return true;},
  async observe(_id,signal){
   const png=Buffer.from('image'+images.length);
   images.push(png);signals.push(signal);
   if(images.length===2)await new Promise<void>(resolve=>{finish=resolve;});
   return {app:'试验',surface:view([button]).surface,frame:{png,width:12,height:12},capturedAt:performance.now()};
  },
  async perform(){assert.fail('禁止派发');},close(){}
 });
 t.after(()=>computer.close());
 await computer.preview();
 computer.prefetch();
 t.mock.timers.tick(1900);
 computer.prefetch(undefined,true);
 t.mock.timers.tick(700);
 assert.equal(signals[1]!.aborted,false);
 computer.prefetch(undefined,true);
 t.mock.timers.tick(1800);
 assert.equal(signals[1]!.aborted,true);
 assert.equal(images.length,2);
 finish();
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.ok(images.every(png=>png.every(byte=>!byte)));
});

test('本机回执只认同一窗口的唯一状态转换，重绘、消失、重名和已存在的反向按钮均不作数',()=>{
 const radio={...button,role:'AXRadioButton',label:'列表',value:'0'};
 const selected={...radio,value:'1'};
 const before=view([radio]).surface,after=view([selected]).surface;
 assert.ok(canVerifyLocally(before,click));
 assert.ok(verifyLocalChange(before,click,after));
 assert.equal(canVerifyLocally(after,click),false);
 assert.equal(canVerifyLocally(view([button]).surface,click),false);
 assert.equal(verifyLocalChange(before,click,{...after,identity:'another'}),false);
 for(const elements of [[],[selected,selected],[radio],[{...selected,label:'其它'}],[{...selected,role:'AXCheckBox'}]]){
  assert.equal(verifyLocalChange(before,click,view(elements,'redraw').surface),false);
 }
 const collapse={...button,label:'收起工具栏'},expand={...button,label:'展开工具栏'};
 const open=view([collapse]).surface,closed=view([expand]).surface;
 assert.ok(canVerifyLocally(open,click));
 assert.ok(verifyLocalChange(open,click,closed));
 for(const elements of [[],[expand,collapse],[expand,expand],[{...expand,label:'展开面板'}]]){
  assert.equal(verifyLocalChange(open,click,view(elements,'changed').surface),false);
 }
 assert.equal(verifyLocalChange(view([collapse,expand]).surface,click,closed),false);
});

test('中间步回执只证明本代已派发的操作，后续读屏失败时仅报告已核对步数，不再派发',async()=>{
 for(const mode of ['receipt','probe','secondRead','twoSteps','missing','stale','cancel','takeover',
  'assist_capture_sensitive','assist_permission','assist_changed'] as const){
  const id=randomUUID(),limit=mode==='twoSteps'?2:1;
  let sent=0,plans=0,verified=0,reads=0;
  let takeover!:()=>void;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   watchInput(_panel,stop){takeover=stop;return {async check(){},close(){}};},
   async observe(){
    if(sent===limit&&++reads===(mode==='secondRead'?2:1)){
     if(mode==='cancel')computer.interrupt();
     if(mode==='takeover')takeover();
     if(mode==='stale')computer.hold(1)();
     throw Error(mode.startsWith('assist_')?mode:'assist_capture');
    }
    const image='shot'+sent;
    const surface=view([{...button,label:sent?'隐藏边栏':'显示边栏'}],image).surface;
    return {app:'试验',surface,frame:{png:Buffer.from(image),width:64,height:48}};
   },
   async perform(_id,_before,_action,_signal,dispatch,_prior,_watch,receipt){
    dispatch!();sent++;
    if(mode!=='missing'&&mode!=='probe')receipt!(45);
   },
   async localReceipt(){return mode==='probe';},
   close(){}
  });
  try{
   await computer.preview();
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
    metric(name){if(name==='verified')verified++;},
    notify({approval}){if(approval)computer.decide(1,approval.id,true);},
    async request(_payload,local){plans++;local!(false);return click;}});
   if(mode==='cancel')await assert.rejects(run,{message:'assist_cancelled'});
   else if(mode.startsWith('assist_'))await assert.rejects(run,{message:mode});
   else if(mode==='missing'||mode==='stale'||mode==='takeover')await assert.rejects(run,{message:'assist_effect_unknown'});
   else assert.deepEqual(await run,{partial:{verifiedSteps:limit,issue:'capture'}});
   assert.equal(verified,mode==='missing'?0:limit,mode);
   assert.equal(reads,mode==='secondRead'?2:1,mode);
   assert.equal(sent,limit,mode);
   assert.equal(plans,limit,mode);
  }finally{computer.close();}
 }
});

test('连续展开再隐藏须等反向按钮连续两次稳定，审批使用最后一帧，失稳或换窗不重派',async()=>{
 const show={...button,label:'显示边栏'},hide={...button,label:'隐藏边栏'};
 const bounds={x:0,y:0,width:240,height:80};
 for(const [mode,positions,pixels,succeeds] of [
  ['stable',[20,20],'AA',true],['moving',[12,20,20],'AAA',true],['late',[0,20,20],'AAA',true],
  ['unstable',[12,16,20],'AAA',false],['changed',[12,12],'AA',false],['ambiguous',[20,20,20],'AAA',false],
  ['fade',[20,20,20],'ABB',true],['renumbered',[20,20,20],'ABB',true],
  ['settledFourth',[20,20,20,20],'ABCC',true],['flicker',[20,20,20,20],'ABCD',false],
  ['missingSecond',[20,20,20,20],'AAAA',true],['exactFallback',[20,20],'AA',true],
  ['lowNoise',[20,20,20,20],'ABCC',true],['peak',[20,20,20,20],'ABCC',false],
  ['highMean',[20,20,20,20],'ABCC',false],['sparse',[20,20,20,20],'ABCC',false]
 ] as const){
  const id=randomUUID(),frames:Buffer[]=[],approvals:string[]=[],plans:number[]=[];
  const reverseId=mode==='renumbered'?2:1;
  let sent=0,reads=0,verified=0,stableImage='';
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async observe(windowId,signal){
    assert.equal(windowId,id);
    const x=sent===1?positions[reads++]:0;
    assert.notEqual(x,undefined);
    const nodes=x?[{...hide,frame:{...frame,x}}]:[show];
    if(mode==='ambiguous'&&reads===2)nodes.push({...hide,element_token:'another'});
    if(x&&reverseId===2)nodes.unshift({...button,label:'显示帮助',frame:{x:160,y:20,w:40,h:28}});
    const {width,height}=bounds;
    const raw=Buffer.alloc(width*height*3,200);
    // The background changes on every read, including inside the unrelated button.
    if(mode!=='exactFallback')raw[(30*width+180)*3]=frames.length;
    if(sent===1)raw[(30*width+40)*3]=pixels.charCodeAt(reads-1);
    if(sent===1&&reads===4&&(mode==='lowNoise'||mode==='peak'||mode==='highMean'||mode==='sparse')){
     // 96 × 20 covers over a quarter of the padded button. 64 × 20 only
     // reaches that fraction if the 8 pt margin is incorrectly excluded.
     const columns=mode==='sparse'?64:96;
     for(let i=0;i<columns*20;i++){
      const offset=((22+Math.floor(i/columns))*width+24+i%columns)*3;
      // The passing case has a peak of 6 and a mean of exactly 1.5.
      const delta=mode==='highMean'?2:mode==='peak'&&i===0?7:mode==='lowNoise'&&i%10===0?6:1;
      raw[offset+2]=200-delta;
     }
    }
    const png=await sharp(raw,{raw:{width,height,channels:3}}).png().toBuffer();
    frames.push(png);
    const {surface}=voiceSurface('试验','窗口',bounds,nodes,png);
    if(mode!=='exactFallback'&&!(mode==='missingSecond'&&sent===1&&reads===2)){
     await recordControlRegions(surface,{width,height,png},bounds,signal);
    }
    if(mode==='changed'&&reads===2)surface.identity='another';
    if(sent===1&&reads===positions.length)stableImage=surface.image;
    return {app:'试验',surface,frame:{png,width,height}};
   },
   async perform(windowId,before,action,_signal,dispatch){
    assert.equal(windowId,id);
    assert.deepEqual(action,{...click,id:sent===1?reverseId:1});
    assert.equal(approvals.length,sent+1);
    if(sent===1)assert.equal(before.image,stableImage);
    dispatch!();sent++;
   },close(){}
  });
  try{
   await computer.preview();
   const result=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
    metric(name){if(name==='verified')verified++;},
    notify({approval}){
     if(!approval)return;
     approvals.push(approval.label);
     computer.decide(1,approval.id,true);
    },
    async request(payload,local){
     plans.push(reads);
     if(payload.step===3)return {action:'answer',text:'已核验'};
     local!(payload.step===2);
     return {...click,id:payload.step===2?reverseId:1};
    }});
   if(succeeds)await result;
   else await assert.rejects(result,{message:mode==='changed'?'assist_changed':'assist_effect_unknown'});
   assert.equal(reads,positions.length,mode);
   assert.deepEqual(plans,succeeds?[0,reads,reads]:[0],mode);
   assert.deepEqual(approvals,succeeds?['点击「显示边栏」','点击「隐藏边栏」']:['点击「显示边栏」'],mode);
   assert.equal(sent,succeeds?2:1,mode);
   assert.equal(verified,succeeds?2:0,mode);
  }finally{computer.close();}
  assert.ok(frames.every(png=>png.every(b=>!b)),mode);
 }
});

test('只有同一连接中最近核对的图和控件树能用作下一次比较，过期或不匹配都会消耗基线',async()=>{
 const guard=new AssistImageGuard(async()=>{}),signal=new AbortController().signal;
 const surface=view([button]).surface;
 const remember=async(age=0)=>{
  await guard.review({png:Buffer.from('one'),width:4,height:4},signal,false,async()=>true);
  guard.remember(surface,performance.now()-age);
 };
 await remember();
 assert.equal(guard.takeBaseline(surface),surface);
 assert.equal(guard.takeBaseline(surface),undefined);
 await remember(1351);
 assert.equal(guard.takeBaseline(surface),undefined);
 await remember();
 assert.equal(guard.takeBaseline(view([field]).surface),undefined);
 assert.equal(guard.takeBaseline(surface),undefined);
 await remember();
 assert.equal(guard.takeBaseline({...surface,image:'other'}),undefined);
 await remember();
 await assert.rejects(guard.review({png:Buffer.from('one'),width:4,height:4},signal,true,async()=>{throw Error('changed');}));
 assert.equal(guard.takeBaseline(surface),undefined);
});

test('导航末步优先本机核对，缺少证据时回读，回执夹带操作或丢失都不重复派发',async()=>{
 const radio={...button,role:'AXRadioButton',label:'列表',value:'0'};
 for(const mode of ['positive','fallback','failed','another','anotherAfterRead'] as const){
  const id=randomUUID(),frames:Buffer[]=[];
  let sent=0,approvals=0,receipts=0,reads=0;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async observe(){
    reads++;
    const png=Buffer.from('sample');
    frames.push(png);
    return {app:'试验',surface:view([{...radio,value:String(sent)},button]).surface,frame:{png,width:8,height:8},native:true};
   },
   async perform(_id,_surface,_plan,_signal,check){check!();sent++;},
   async localReceipt(){
    receipts++;
    if(mode==='failed')throw Error('assist_capture');
    return mode==='positive'||mode==='another';
   },close(){}
  });
  try{
   await computer.preview();
   const run=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
    notify(p){if(p.approval){approvals++;computer.decide(1,p.approval.id,true);}},
    request:async(payload,local)=>{
     if(payload.step===1){local!(true);return click;}
     assert.equal(payload.png,undefined);
     assert.deepEqual(payload.controls,[]);
     assert.equal((payload.results as string[]).length,1);
     if(mode.startsWith('another'))return {...click,id:2};
     return {action:'answer',text:'已核对'};
    }});
   if(mode==='failed')await assert.rejects(run,/assist_effect_unknown/);
   else if(mode.startsWith('another'))await assert.rejects(run,/assist_invalid/);
   else assert.deepEqual(await run,{suggestion:'已核对',draft:'',tradeoff:''});
   assert.equal(receipts,1);
   assert.equal(reads,mode==='fallback'||mode==='anotherAfterRead'?3:2);
   assert.equal(approvals,1);assert.equal(sent,1);
   assert.ok(frames.every(png=>png.every(b=>!b)));
  }finally{computer.close();}
 }
});

test('改口后允许立即为新指令预取，上一句未完成的读取不能回填',async()=>{
 const id=randomUUID(),images:Buffer[]=[],signals:AbortSignal[]=[];
 let finish!:()=>void;
 const computer=new VoiceComputer({
  async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
  async checkControl(){return true;},
  async observe(_id,signal){
   const png=Buffer.from('image'+images.length);
   images.push(png);signals.push(signal);
   if(images.length===2)await new Promise<void>(resolve=>{finish=resolve;});
   return {app:'试验',surface:view([button]).surface,frame:{png,width:12,height:12},capturedAt:performance.now()};
  },
  async perform(){assert.fail('禁止派发');},close(){}
 });
 try{
  await computer.preview();
  computer.prefetch();
  computer.interrupt();
  computer.prefetch();
  finish();
  assert.equal(images.length,3);
  assert.equal(signals[1]!.aborted,true);
  await computer.run({sequence:2,controlId:randomUUID(),guard(){},async revalidate(){},request:async payload=>{
   assert.equal(Buffer.from(String(payload.png),'base64').toString(),'image2');
   return {action:'answer',text:'已查看'};
  }});
  assert.ok(images.every(png=>png.every(byte=>!byte)));
 }finally{computer.close();}
});

test('本地控件规划按需取图，只有首步未被认领时能在请求内读取一次',async()=>{
 for(const mode of ['local','picture','hold','stop'] as const){
  const id=randomUUID(),frames:Buffer[]=[];
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async observe(){
    const png=Buffer.from('checked');
    frames.push(png);
    return {app:'试验',surface:view([button]).surface,frame:{png,width:8,height:8}};
   },
   async perform(){assert.fail('只读回合不能操作');},close(){}
  });
  let later:(()=>Promise<string>)|undefined;
  await computer.preview();
  const result=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
   request:async(payload,_local,claim)=>{
    assert.equal(payload.png,undefined);
    assert.ok(claim);later=claim;
    if(mode==='picture'||mode==='hold'){
     const release=mode==='hold'?computer.hold(1):undefined;
     const reading=claim();
     if(release){
      assert.equal(await Promise.race([reading,Promise.resolve('waiting')]),'waiting');
      release();
     }
     assert.equal(Buffer.from(await reading,'base64').toString(),'checked');
     await assert.rejects(claim,/assist_invalid/);
    }
    if(mode==='stop'){
     computer.interrupt();
     await assert.rejects(claim,/assist_cancelled/);
    }
    return {action:'answer',text:'结果'};
   }});
  if(mode==='stop')await assert.rejects(result,/assist_cancelled/);
  else await result;
  assert.ok(later);
  await assert.rejects(later,/assist_cancelled|assist_invalid/);
  assert.ok(frames.every(png=>png.every(b=>!b)));
  computer.close();
 }
});

test('本地连续导航只提前读取一次，结果须由目标选中状态证明，失败或改口不重放',async()=>{
 for(const mode of ['ok','late','changed','interrupt','unknown','stale'] as const){
  const id=randomUUID(),frames:Buffer[]=[];
  let clicks=0,receipts=0,checks=0;
  const radio={...button,role:'AXRadioButton',label:'项目'};
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   startControl(){},
   async checkControl(){checks++;return mode!=='stale';},
   async observe(){
    if(clicks&&mode==='changed')throw Error('assist_changed');
    const png=Buffer.from('image'+frames.length);frames.push(png);
    const chosen=clicks&&mode!=='unknown'&&!(mode==='late'&&frames.length===3);
    return {app:'试验',frame:{png,width:8,height:8},native:true,revision:String(frames.length),capturedAt:performance.now(),
     surface:view([{...radio,value:chosen?'1':'0'}],String(frames.length)).surface};
   },
   async perform(_id,_s,_a,_signal,dispatch){
    dispatch!();clicks++;
    await Promise.resolve();
    if(mode==='interrupt')computer.interrupt();
   },close(){}
  });
  await computer.preview();
  computer.startControl();
  try{
   const result=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},localNavigation:true,
    notify(p){if(p.approval)computer.decide(1,p.approval.id,true);},
    request:async(payload,local)=>{
     assert.equal(payload.png,undefined);
     if(payload.step===1){local!(true);return click;}
     assert.equal((payload.results as string[]).length,1);
     receipts++;
     return {action:'answer',text:'已核验'};
    }});
   if(mode==='unknown')await assert.rejects(result,/assist_effect_unknown/);
   else if(mode==='changed')await assert.rejects(result,/assist_changed/);
   else if(mode==='interrupt')await assert.rejects(result,/assist_cancelled/);
   else{
    await result;
    assert.equal(receipts,1);
    assert.equal(frames.length,mode==='ok'?3:4);
    assert.equal(checks,1);
   }
   assert.equal(clicks,1);
  }finally{computer.close();await Promise.resolve();}
  assert.ok(frames.every(png=>png.every(b=>!b)));
 }
});

test('屏幕回答仅在本轮采纳后展示一次，改口、停止或拒绝立即移除指引',async t=>{
 const f=fixture();t.after(()=>f.bar.close());
 const {id}=await f.start((await f.inspect()).stamp);
 await f.audio(id);
 f.planner.push({action:'answer',text:'可用「下一页」继续。'});
 await f.draft(id);
 assert.equal(f.hints.filter(Boolean).length,0);
 await assert.rejects(f.send({action:'accept',id,sequence:2}),/assist_stale/);
 await f.send({action:'accept',id,sequence:1});
 assert.equal(f.hints.at(-1)?.kind,'answer');
 assert.equal(f.hints.filter(Boolean).length,1);
 await assert.rejects(f.send({action:'accept',id,sequence:1}),/assist_stale/);
 await f.audio(id);
 f.planner.push({action:'setText',id:2,text:'新文'});
 const result=f.draft(id,2);
 await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(f.hints.at(-1)?.kind,'point');
 assert.doesNotMatch(f.hints.at(-1)!.text,/新文/);
 const {progress}=await f.send({action:'heartbeat',id});
 await f.send({action:'decide',id,sequence:2,approvalId:progress.approval.id,allow:false});
 await result;
 assert.equal(f.hints.at(-1),undefined);
 assert.deepEqual(f.ops,[]);
});

test('重绘期间只读等待两张一致的新图，原授权不能沿用，树改变或持续变化就停止',async()=>{
 const sample=(image:string,value='0')=>view([{...button,role:'AXRadioButton',label:'视图',value}],image).surface;
 const before=sample('A'),pending=sample('B'),after=sample('C');
 for(const last of [after,before,sample('D'),sample('C','1')]){
  const rows=[pending,after,last],buffers:Buffer[]=[];
  const operation=performWithRecheck(before,click,new AbortController().signal,async inspect=>{
   const png=Buffer.from('private');
   buffers.push(png);
   try{
    await inspect(rows.shift()!,async()=>assert.fail('等待画面稳定时不得派发'));
    return {png,width:8,height:8};
   }catch(error){png.fill(0);throw error;}
  });
  if(last===after)await assert.rejects(operation,e=>e instanceof VoiceSelectionChanged&&e.surface===after);
  else await assert.rejects(operation,e=>e instanceof Error&&e.message==='assist_changed'&&!(e instanceof VoiceSelectionChanged));
  assert.equal(rows.length,0);
  assert.ok(buffers.every(b=>b.every(v=>v===0)));
 }
});

test('短指令首次停顿刷新已完成的预读，连续静音不重复抓图，仍要核对版本',async t=>{
 let now=1;
 t.mock.method(performance,'now',()=>now);
 const id=randomUUID(),images:Buffer[]=[],validated:string[]=[];
 const computer=new VoiceComputer({
  async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
  async checkControl(_id,_signal,revision){validated.push(revision!);return false;},
  async observe(){
   const revision=String(images.length+1),png=Buffer.from(revision);images.push(png);
   return {app:'试验',surface:view([button]).surface,frame:{png,width:12,height:12},capturedAt:now,native:true,revision};
  },
  async perform(){assert.fail('不允许派发');},close(){}
 });
 t.after(()=>computer.close());
 await computer.preview();
 computer.prefetch();
 await new Promise<void>(resolve=>setImmediate(resolve));
 now+=600;
 computer.prefetch(undefined,true);
 await new Promise<void>(resolve=>setImmediate(resolve));
 now+=60;
 computer.prefetch(undefined,true);
 assert.equal(images.length,3);
 await computer.run({sequence:1,controlId:randomUUID(),guard:()=>{},revalidate:async()=>{},
  request:async input=>{
   assert.equal(Buffer.from(String(input.png),'base64').toString(),'4');
   return {action:'answer',text:'已查看'};
  }});
 assert.deepEqual(validated,['2','3']);
 assert.ok(images.every(png=>png.every(v=>v===0)));
});

test('停声时只提前替换已失效的本机画面，最终仍核对时效、版本和权限',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
 for(const mode of ['stable','changed','expired','late','denied','cancel','race'] as const){
  const id=randomUUID(),frames:Buffer[]=[],checks:string[]=[],plans:string[]=[];
  let release!:()=>void,checking!:AbortSignal;
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async checkControl(_id,signal,revision){
    checks.push(revision!);
    if(mode==='denied')throw Error('assist_permission');
    if((mode==='cancel'||mode==='race')&&checks.length===1){
     checking=signal;
     await new Promise<void>(resolve=>{release=resolve;});
     return false;
    }
    return !(mode==='changed'&&checks.length===1||mode==='late'&&checks.length===2);
   },
   async observe(){
    const revision=String(frames.length),png=Buffer.from(revision);
    frames.push(png);
    return {app:'试验',native:true,revision,capturedAt:now,surface:view([button]).surface,frame:{png,width:12,height:12}};
   },
   async perform(){assert.fail('不得派发');},close(){}
  });
  try{
   await computer.preview();
   computer.prefetch();
   await tick();
   now+=mode==='expired'?1350:200;
   computer.prepareTurn(()=>true);
   computer.prepareTurn(()=>true);
   await tick();
   assert.equal(frames.length,mode==='changed'||mode==='expired'?3:2);
   if(mode==='cancel'){
    computer.interrupt();
    assert.equal(checking.aborted,true);
    release();
    await tick();
    assert.equal(frames.length,2);
   }else{
    const result=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
     request:async payload=>{
      plans.push(Buffer.from(String(payload.png),'base64').toString());
      return {action:'answer',text:'已查看'};
     }});
    if(mode==='race')release();
    if(mode==='denied'){
     await assert.rejects(result,/assist_permission/);
     assert.deepEqual(plans,[]);
    }else{
     await result;
     assert.deepEqual(plans,[mode==='stable'?'1':'2']);
     assert.deepEqual(checks,mode==='expired'?['2']:mode==='changed'?['1','2']:mode==='race'?['1']:['1','1']);
    }
   }
   assert.ok(frames.every(png=>png.every(byte=>byte===0)));
  }finally{computer.close();}
 }
});

test('语音条只在当前自然停声时复核一次预读，取消或重复通知不再触发',async t=>{
 const f=fixture();
 t.after(()=>f.bar.close());
 const probe=t.mock.method(VoiceComputer.prototype,'prepareTurn');
 const {id}=await f.start((await f.inspect()).stamp);
 const end=()=>f.send({action:'speechEnd',id,quiet:320});
 await end();
 await f.send({action:'speechStart',id});
 await f.send({action:'speechCancel',id});
 await end();
 assert.equal(probe.mock.callCount(),0);
 await f.send({action:'speechStart',id});
 await end();
 await end();
 assert.equal(probe.mock.callCount(),1);
 const active=probe.mock.calls[0]!.arguments[0];
 assert.equal(active(),true);
 await f.send({action:'speechCancel',id});
 assert.equal(active(),false);
 assert.equal(f.ops.length,0);
});

test('明确口述填入空字段仍需本次确认，拒绝不写、批准一次后只读核对，回执不含截图',async()=>{
 for(const allow of [false,true]){
  const id=randomUUID(),calls:string[]=[];
  const field={...button,role:'AXTextField',label:'备注'};
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async observe(){
    const state=calls.length?'周三复核':'';
    return {app:'试验',surface:view([{...field,value:state}]).surface,frame:{png:Buffer.from('frame'),width:12,height:12}};
   },
   async perform(_id,_before,plan,_signal,beforeDispatch){
    beforeDispatch?.();assert.equal(plan.action,'setText');calls.push('write');
   },close(){}
  });
  try{
   await computer.preview();
   const pending=computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
    localNavigation:true,quickNavigation:true,request:async(payload,local)=>{
     assert.equal(payload.png,undefined);
     if(payload.step===1){local!(true);return {action:'setText',id:1,text:'周三复核'};}
     assert.deepEqual(payload.results,['将「备注」填写为「周三复核」，已核对窗口变化']);
     return {action:'answer',text:'已核对。'};
    }});
   await new Promise<void>(resolve=>setImmediate(resolve));
   const approval=computer.progress?.approval;
   assert.equal(approval?.label,'将「备注」填写为「周三复核」');
   assert.deepEqual(calls,[]);
   computer.decide(1,approval!.id,allow);
   await pending;
   assert.deepEqual(calls,allow?['write']:[]);
   assert.throws(()=>computer.decide(1,approval!.id,true),/assist_stale/);
  }finally{computer.close();}
 }
});

test('静音末段只预查一次当前窗口，未完成转写不能操作，取消使检查失效',async t=>{
 const f=fixture(true,true);
 t.after(()=>f.bar.close());
 const probe=t.mock.method(VoiceComputer.prototype,'prepareTurn');
 const {id}=await f.start((await f.inspect()).stamp);
 await f.send({action:'speechStart',id});
 const clip=await f.send({action:'audio',id,packet:{action:'start'}});
 const packet={action:'audio',id:clip.id,pcm:Buffer.alloc(640).toString('base64'),quietTail:true};
 for(const sequence of [0,1])await f.send({action:'audio',id,packet:{...packet,sequence}});
 assert.equal(probe.mock.callCount(),1);
 const active=probe.mock.calls[0]!.arguments[0];
 assert.equal(active(),true);
 await assert.rejects(f.draft(id),/assist_stale/);
 await f.send({action:'audio',id,packet:{action:'cancel',id:clip.id}});
 assert.equal(active(),false);
 await assert.rejects(f.send({action:'audio',id,packet:{...packet,sequence:2}}),/voice_stream_closed/);
 assert.equal(probe.mock.callCount(),1);
 assert.deepEqual(f.ops,[]);
});

test('短句停顿可验证新鲜原生图，规划前仍核对原版本和真实年龄，过期重新抓取',async t=>{
 let now=100;
 t.mock.method(performance,'now',()=>now);
 for(const mode of ['fresh','expired','drift']){
  const id=randomUUID(),frames:Buffer[]=[],checked:string[]=[];
  const computer=new VoiceComputer({
   async controlList(){return [{id,label:'应用',app:'试验',frontmost:true}];},
   async checkControl(_id,_signal,revision){
    checked.push(revision!);
    return mode!=='drift'||checked.length===1;
   },
   async observe(){
    const revision=String(frames.length),png=Buffer.from(revision);frames.push(png);
    return {app:'试验',surface:view([button]).surface,native:true,revision,capturedAt:now,frame:{png,width:16,height:16}};
   },
   async perform(){assert.fail('不得派发');},close(){}
  });
  try{
   await computer.preview();computer.prefetch();
   await new Promise<void>(resolve=>setImmediate(resolve));
   now+=700;computer.prefetch(undefined,true);
   await new Promise<void>(resolve=>setImmediate(resolve));
   assert.equal(frames.length,2);assert.deepEqual(checked,['1']);
   now+=mode==='expired'?650:380;
   await computer.run({sequence:1,controlId:randomUUID(),guard(){},async revalidate(){},
    request:async payload=>{
     assert.equal(Buffer.from(String(payload.png),'base64').toString(),mode==='fresh'?'1':'2');
     return {action:'answer',text:'已查看'};
    }});
   assert.deepEqual(checked,['1','1']);
   assert.ok(frames.every(png=>png.every(v=>v===0)));
  }finally{computer.close();}
 }
});
