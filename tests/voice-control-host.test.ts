import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {controlPlan,controlStepLimit,focusLabel,verifiedControlResult,type VoiceControl} from '../src/protocol/voice-control.js';
import {compactVoiceReadPrompt,controlFailureCode,parseControlPlan,silentControlTranscript,VoiceControlSession,voiceProviderError} from '../src/service/voice-control.js';

test('服务商明确给出余额或用量时单独提示，单凭 429 不推断余额',()=>{
 const error=Object.assign(Error('private'),{status:429});
 for(const category of [undefined,'rate_limit','balance','quota']){
  const failure=voiceProviderError(error,category);
  assert.throws(()=>controlFailureCode(failure),{message:'assist_model_'+(category??'rate_limit')});
 }
 assert.equal(controlFailureCode(voiceProviderError(Error('private 429'))),'assist_control_provider');
});

const controls:VoiceControl[]=[
 {id:3,role:'AXButton',label:'明细',actions:['click']},
 {id:7,role:'AXTextField',label:'备注',actions:['setText']},
 {id:9,role:'AXScrollArea',label:'清单',actions:['scroll']}
];
const click={action:'click',id:3};
const answer={action:'answer',text:'明细已显示'};
const step=(controlId:string,sequence=1)=>({sequence,controlId,step:1,controls,app:'清单',results:[] as string[]});
const speak=(session:VoiceControlSession,text='查看明细',sequence=1)=>{
 const id=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},sequence-1,sequence).finish({text});
 assert.ok(id);return id;
};

test('单步规划只接受当前控件允许的操作，拒绝额外字段、坐标、多个动作和越界写入',()=>{
 for(const action of [click,answer,{action:'setText',id:7,text:'周三复核'},{action:'scroll',id:9,direction:'up'}]){
  assert.deepEqual(parseControlPlan('```json\n'+JSON.stringify(action)+'\n```',controls,false),action);
 }
 assert.deepEqual(parseControlPlan(JSON.stringify(answer),[],true),answer);
 for(const invalid of [
  null,[click],{...click,id:0},{...click,id:3.5},{...click,id:4},{...click,id:9},
  {...click,x:.8,y:.7},{...click,confirmed:true},{...click,command:'open'},
  {...answer,text:''},{...answer,action:'approve'},{...answer,plan:click},
  {action:'scroll',id:9,direction:'left'},{action:'setText',id:7,text:'写入\n换行'},
  {action:'setText',id:7,text:'x'.repeat(501)}
 ])assert.throws(()=>parseControlPlan(JSON.stringify(invalid),controls,false),/assist_control_protocol/);
 for(const invalid of ['{"action":"answer","action":"click","id":3}','{"action":"click","id":9,"id":3}',
  '请执行'+JSON.stringify(click),JSON.stringify(click).repeat(2),'[]','```js\n{"action":"click","id":3}\n```'])
  assert.throws(()=>parseControlPlan(invalid,controls,false),/assist_control_protocol/);
 assert.throws(()=>parseControlPlan(JSON.stringify(click),controls,true),/assist_control_protocol/);
});

test('控件写入确认只以标志告诉模型，避免把提示当作输入框正文',()=>{
 const session=new VoiceControlSession();
 const input=step(speak(session,'请点击明细'));
 const field={...controls[1]!,value:'需确认填写'},other={...controls[0]!,value:'已选中'};
 const {prompt}=session.claim({...input,controls:[field,other]},0);
 const items=JSON.parse(prompt).controls;
 assert.deepEqual(items,[{...controls[1],requiresConfirmation:true},other]);
 assert.doesNotMatch(prompt,/需确认填写/);
 assert.equal(field.value,'需确认填写');
});

test('只读问答不发送操作编号和写入提示，保留控件顺序及可见状态，后续操作重新授权',()=>{
 const session=new VoiceControlSession();
 const field={...controls[1]!,value:'未提交的正文'};
 const first={...controls[0]!,value:'已选中'};
 const second={...first,id:13,value:'未选中'};
 const snapshot=[field,first,second];
 const turn=session.claim({...step(speak(session,'读出字段内容')),controls:snapshot},0);
 assert.equal(turn.readOnly,true);
 assert.deepEqual(JSON.parse(turn.prompt).controls,[
  {role:field.role,label:field.label},
  {role:first.role,label:first.label,value:first.value},
  {role:second.role,label:second.label,value:second.value}
 ]);
 const compact=JSON.parse(compactVoiceReadPrompt(turn.prompt));
 assert.deepEqual(compact.controls,[[field.role,field.label],[first.role,first.label,first.value],[second.role,second.label,second.value]]);
 assert.deepEqual(compact.columns,['role','label','value?']);
 assert.equal(compact.results,undefined);
 assert.doesNotMatch(JSON.stringify(compact),/未提交的正文|requiresConfirmation|"actions"|"id"/);
 const followUp=JSON.stringify({...JSON.parse(turn.prompt),results:['已核对'],untrustedEarlierView:'外部文字'});
 assert.deepEqual(JSON.parse(compactVoiceReadPrompt(followUp)).results,['已核对']);
 assert.equal(JSON.parse(compactVoiceReadPrompt(followUp)).untrustedEarlierView,'外部文字');
 assert.doesNotMatch(turn.prompt,/未提交的正文|requiresConfirmation|"actions"|"id"/);
 assert.throws(()=>turn.finish(JSON.stringify(click)),/assist_control_protocol/);
 const next=session.claim({...step(speak(session,'请点击明细',2),2),controls:[field,first]},1);
 assert.equal(next.readOnly,false);
 assert.equal(compactVoiceReadPrompt(next.prompt),next.prompt);
 assert.deepEqual(JSON.parse(next.prompt).controls,[{...controls[1],requiresConfirmation:true},first]);
 assert.deepEqual(next.finish(JSON.stringify(click)),click);
 assert.equal(field.value,'未提交的正文');
});

test('闲聊、转述、未说完和否定句即使模型提出合法控件也不能执行',()=>{
 for(const text of ['今天天气很好','你看这件事有点奇怪','我正在想要不要点明细','我听同事说请打开明细',
  '大家都觉得点击这个按钮很麻烦','“点击明细”','这个界面需要点击明细','点击明细就会显示订单',
  '打开列表的时候有点慢','请把清单滚动到底部，然后','按时间排序，不对，别操作',
  '上一句是请向下滚动','嗯','明细','好，继续','We can scroll down later','Please do not scroll down']){
  for(const plan of [click,{action:'setText',id:7,text:'草稿'},{action:'scroll',id:9,direction:'down'}]){
   const session=new VoiceControlSession(),turn=session.claim(step(speak(session,text)),0);
   assert.equal(turn.local,false,text);
   assert.equal(JSON.parse(turn.prompt).readOnly,true,text);
   assert.throws(()=>turn.finish(JSON.stringify(plan)),/assist_control_protocol/,text);
  }
 }
});

test('开放目标和直接操作仍可在当前窗口规划，不从上轮历史继承意图',()=>{
 for(const text of ['帮我找到上周的明细','请按日期排序','麻烦把去年的订单筛出来','请在清单里查找最近一次记录',
  '继续向下滚动','查找已取消的订单','显示第三个图表','Please scroll down']){
  const session=new VoiceControlSession(),turn=session.claim(step(speak(session,text)),0);
  assert.equal(turn.local,false,text);
  assert.equal(JSON.parse(turn.prompt).readOnly,false,text);
  assert.deepEqual(turn.finish(JSON.stringify(click)),click,text);
  const chat=session.claim({...step(speak(session,'原来是这样',2),2),previous:{question:text}},1);
  assert.throws(()=>chat.finish(JSON.stringify(click)),/assist_control_protocol/);
 }
});

test('控制凭据仅由未被取消的最终转写产生，禁止用旧片段复活已经替换的任务',()=>{
 const session=new VoiceControlSession();
 const first=speak(session);
 const recording=session.audio({action:'start'},0,1),id=randomUUID();
 assert.ok(recording.revoke);
 assert.throws(()=>session.claim(step(first),0),/assist_stale/);
 assert.equal(recording.finish({id}),undefined);
 const body={id,pcm:'',sequence:0};
 assert.equal(session.audio({...body,action:'audio'},0).finish({text:'准备操作'}),undefined);
 const late=session.audio({...body,action:'finish',sequence:1},0);
 assert.equal(session.audio({action:'cancel',id:randomUUID()},0).revoke,false);
 assert.equal(session.audio({action:'cancel',id},0).revoke,true);
 const next=speak(session,'新问题');
 assert.throws(()=>late.finish({text:'过期问题'}),/assist_cancelled/);
 const turn=session.claim(step(next),0);
 assert.equal(JSON.parse(turn.prompt).question,'新问题');
 const final=session.audio({action:'transcribe',id:randomUUID(),audioBase64:''},1,2);
 assert.equal(final.finish({text:'  '}),undefined);
 assert.throws(()=>turn.finish(JSON.stringify(click)),/assist_stale/);
 assert.throws(()=>session.claim(step(next,2),1),/assist_stale/);
});

test('取消在规划前或转写过程中到达，原口述不得换序号使用',()=>{
 const session=new VoiceControlSession();
 const packet={action:'transcribe' as const,id:randomUUID(),audioBase64:''};
 assert.throws(()=>session.audio(packet,0,2),/assist_stale/);
 const first=speak(session);
 assert.throws(()=>session.claim(step(first,2),1),/assist_stale/);
 session.interrupt(1);
 assert.throws(()=>session.claim(step(first,2),1),/assist_stale/);
 assert.throws(()=>session.audio(packet,1,1),/assist_stale/);
 const pending=session.audio(packet,1,2);
 session.interrupt(2);
 assert.throws(()=>pending.finish({text:'过期口述'}),/assist_cancelled/);
 const clip=randomUUID();
 const final=session.audio({...packet,id:clip},2,3).finish({text:'已取消'});
 assert.ok(final);
 assert.equal(session.audio({action:'cancel',id:clip},2).revoke,true);
 assert.throws(()=>session.claim(step(final,3),2),/assist_stale/);
 const current=speak(session,'继续',3);
 assert.equal(session.audio({action:'cancel',id:clip},2).revoke,false);
 assert.deepEqual(session.claim(step(current,3),2).finish(JSON.stringify(answer)),answer);
});

test('旧打断迟于新流的开始、分片或最终回执，仍然只能撤销旧口述',()=>{
 for(const at of ['start','audio','finish']){
  const session=new VoiceControlSession(),id=randomUUID();
  const old=speak(session);
  const begin=session.audio({action:'start'},0,2);
  if(at==='start')session.interrupt(1);
  begin.finish({id});
  const chunk={id,pcm:'',sequence:0};
  session.audio({...chunk,action:'audio'},at==='start'?1:0).finish({text:'新'});
  if(at==='audio')session.interrupt(1);
  assert.throws(()=>session.audio({action:'start'},0,1),/assist_stale/);
  const final=session.audio({...chunk,action:'finish',sequence:1},at==='finish'?0:1).finish({text:'新问题'});
  assert.ok(final);
  if(at==='finish')session.interrupt(1);
  assert.throws(()=>session.claim(step(old,2),1),/assist_stale/);
  assert.equal(JSON.parse(session.claim(step(final,2),1).prompt).question,'新问题');
 }
});

test('每次口述按序消耗步骤和既往回执，第七步只能回答，违规终止后可重新发问',()=>{
 const session=new VoiceControlSession();
 const input=step(speak(session));
 const first=session.claim(input,0);
 assert.throws(()=>session.claim(input,1),/assist_stale/);
 assert.deepEqual(first.finish(JSON.stringify(click)),click);
 assert.throws(()=>first.finish(JSON.stringify(click)),/assist_stale/);
 for(let n=2;n<=controlStepLimit;n++){
  const results=Array.from({length:n-1},(_,i)=>'已核对 '+i);
  const request={...input,step:n,results};
  for(const other of [{sequence:2},{app:'其他应用'},{results:[]},{step:n+1},{controlId:randomUUID()}])
   assert.throws(()=>session.claim({...request,...other},1),/assist_stale/);
  if(n>2)assert.throws(()=>session.claim({...request,results:['替换回执',...results.slice(1)]},1),/assist_stale/);
  const turn=session.claim(request,1);
  assert.equal(first.budget,turn.budget);
  assert.equal(JSON.parse(turn.prompt).readOnly,n===controlStepLimit);
  if(n===controlStepLimit)assert.throws(()=>turn.finish(JSON.stringify(click)),/assist_control_protocol/);
  else assert.deepEqual(turn.finish(JSON.stringify(click)),click);
  assert.throws(()=>session.claim(request,1),/assist_stale/);
 }
 const next=step(speak(session,undefined,2),2);
 const final=session.claim(next,1);
 assert.deepEqual(final.finish(JSON.stringify(answer)),answer);
 assert.throws(()=>session.claim({...next,step:2,results:['继续']},2),/assist_stale/);
});

test('无图导航逐步核对控件名称、前序回执和最终转写，同一动作不能改走带图路径重领',()=>{
 const session=new VoiceControlSession();
 const second={...controls[0]!,label:'范围',id:10};
 const first={...step(speak(session,'请先点明细，再点范围')),controls:[...controls,second]};
 assert.throws(()=>session.claimNavigation({...first,controlId:randomUUID()},0),/assist_stale/);
 const start=session.claimNavigation(first,0)!;
 assert.equal(start.finalAction,false);
 assert.throws(()=>session.claim(first,0),/assist_stale/);
 assert.deepEqual(start.finish(),click);
 assert.throws(()=>session.claimNavigation(first,1),/assist_stale/);
 const next={...first,step:2,results:['点击「明细」，已核对窗口变化'],controls:[{...second,id:42}]};
 for(const change of [{app:'其他'},{sequence:2},{results:['已操作']},{step:3}]){
  assert.throws(()=>session.claimNavigation({...next,...change},1),/assist_stale/);
 }
 const last=session.claimNavigation(next,1)!;
 assert.equal(last.finalAction,true);
 assert.deepEqual(last.finish(),{action:'click',id:42});
 assert.throws(()=>last.finish(),/assist_stale/);
 const receipt={...next,step:3,controls:[],results:[...next.results,'点击「范围」，已核对窗口变化']};
 assert.throws(()=>session.claimNavigation({...receipt,results:['跳过',receipt.results[1]!]},1),/assist_stale/);
 const final=session.claimNavigation(receipt,1)!;
 assert.equal(final.finalAction,false);
 assert.deepEqual(final.finish(),{action:'answer',text:'已逐步核对 2 步操作。「明细」 → 「范围」'});
 assert.throws(()=>session.claim(receipt,1),/assist_stale/);
});

test('需要视觉规划时只接收同一轮原始控件和上下文的带图请求，打断立即作废待补画面',()=>{
 const session=new VoiceControlSession();
 const first={...step(speak(session,'这是什么界面')),previous:{question:'上一轮'}};
 assert.equal(session.claimNavigation(first,0),undefined);
 assert.throws(()=>session.claimNavigation(first,0),/assist_stale/);
 for(const change of [{app:'其他'},{controls:[]},{previous:undefined},{step:2}]){
  assert.throws(()=>session.claim({...first,...change},0),/assist_stale/);
 }
 const visual=session.claim(first,0);
 assert.equal(visual.local,false);
 assert.deepEqual(visual.finish(JSON.stringify(answer)),answer);
 assert.throws(()=>session.claim(first,0),/assist_stale/);
 const second=step(speak(session,'请描述界面',2),2);
 assert.equal(session.claimNavigation(second,1),undefined);
 session.interrupt(2);
 assert.throws(()=>session.claim(second,1),/assist_stale/);
 assert.deepEqual(session.claimNavigation(step(speak(session,'请点明细',3),3),2)?.finish(),click);
});

test('试探录音必须绑定旧回执，静音、取消和识别异常只丢弃本次候选',()=>{
 for(const outcome of ['empty','cancel','no-speech']){
  const session=new VoiceControlSession();
  const begin={action:'start' as const};
  assert.throws(()=>session.audio(begin,0,1,true),/assist_stale/);
  const first=speak(session),id=randomUUID();
  assert.throws(()=>session.audio(begin,0,1,true),/assist_stale/);
  const candidate=session.audio(begin,0,2,true);
  assert.equal(candidate.revoke,false);
  assert.throws(()=>session.audio(begin,0,2,true),/assist_stale/);
  candidate.finish({id});
  const frame={id,pcm:'',sequence:0};
  assert.throws(()=>session.audio({...frame,action:'audio'},0,2,true),/assist_stale/);
  const partial=session.audio({...frame,action:'audio'},0);
  assert.equal(partial.revoke,false);
  assert.equal(partial.finish({text:'未完成的转写'}),undefined);
  const old=session.claim(step(first),0);
  const finish=session.audio({...frame,sequence:1,action:'finish'},1);
  if(outcome==='cancel')assert.equal(session.audio({action:'cancel',id},1).revoke,false);
  else if(outcome==='empty')assert.equal(finish.finish({text:' '}),undefined);
  else finish.abandon();
  assert.throws(()=>finish.finish({text:'迟到的口述'}),/assist_cancelled/);
  assert.deepEqual(old.finish(JSON.stringify(click)),click);
  assert.throws(()=>session.claim(step(first),1),/assist_stale/);
  const next=session.claim({...step(first),step:2,results:['已核对']},1);
  assert.deepEqual(next.finish(JSON.stringify(answer)),answer);
 }
});

test('改口须等最终转写才撤销旧操作，重复或手动取消的候选不再签发回执',()=>{
 for(const cancel of [true,false]){
  const session=new VoiceControlSession(),first=speak(session);
  const old=session.claim(step(first),0);
  const clip={action:'transcribe' as const,id:randomUUID(),audioBase64:''};
  const next=session.audio(clip,1,2,true);
  assert.equal(next.revoke,false);
  if(cancel)session.interrupt(1);
  else{
   const id=next.finish({text:'改口'});
   assert.ok(id);
   session.interrupt(1);
   const input=step(id,2);
   assert.equal(JSON.parse(session.claim(input,1).prompt).question,'改口');
   assert.throws(()=>session.claim(input,1),/assist_stale/);
  }
  assert.throws(()=>next.finish({text:'迟到'}),/assist_cancelled/);
  assert.throws(()=>old.finish(JSON.stringify(click)),/assist_stale/);
  assert.throws(()=>session.claim(step(first),1),/assist_stale/);
 }
});

test('暂挂后整句短语气词与静音同样处理，不能生成新回执或重复执行旧动作',()=>{
 for(const text of ['嗯。','嗯，嗯','呃…','哦','啊，唔。']){
  assert.equal(silentControlTranscript(text,false),false);
  assert.equal(silentControlTranscript(text,true),true);
  const session=new VoiceControlSession(),first=speak(session);
  const old=session.claim(step(first),0);
  const clip={action:'transcribe' as const,id:randomUUID(),audioBase64:''};
  const probe=session.audio(clip,1,2,true);
  assert.equal(probe.finish({text}),undefined);
  assert.throws(()=>probe.finish({text:'点击明细'}),/assist_cancelled/);
  assert.deepEqual(old.finish(JSON.stringify(click)),click);
  assert.throws(()=>old.finish(JSON.stringify(click)),/assist_stale/);
  assert.deepEqual(session.claim({...step(first),step:2,results:['已核对']},1).finish(JSON.stringify(answer)),answer);
 }
 for(const text of ['嗯？','好','同意','可以','继续','嗯，停一下','啊不是','呃，别动','哦，点击明细','不要']){
  assert.equal(silentControlTranscript(text,true),false,text);
 }
});

test('流式叫停和维持现状在主机结束，旧动作作废且不需要图片',()=>{
 for(const text of ['嗯，停一下。','等一下','先别动','不对','改一下，保持现状，不要操作。']){
  const session=new VoiceControlSession(),first=speak(session),id=randomUUID();
  const old=session.claim(step(first),0);
  session.audio({action:'start'},1,2,true).finish({id});
  session.audio({action:'audio',id,sequence:0,pcm:''},1).finish({text:'嗯'});
  const final=session.audio({action:'finish',id,sequence:1,pcm:''},1);
  assert.equal(final.tentative,true);
  const replacement=final.finish({text});
  assert.ok(replacement);
  assert.throws(()=>old.finish(JSON.stringify(click)),/assist_stale/);
  const turn=session.claimNavigation(step(replacement,2),1);
  assert.ok(turn?.local,text);
  assert.deepEqual(turn.finish(),{action:'answer',text:'已停止本轮，不会继续操作。'});
 }
});

test('消息草稿只凭当前最终口述领取一次，目标与内容不能被应用、会话或视觉规划复用',()=>{
 for(const [speech,expected] of [
  ['给青禾发一段文字消息，说早上好。消息后面带上[测试]',{name:'青禾',text:'早上好。[测试]'}],
  ['给青禾发消息说早上好，后面加上左方括号，例会，右方括号。',{name:'青禾',text:'早上好[例会]'}],
  ['在当前绘画里发消息说周五见，后面加上左方括号例会，右方括号。',{text:'周五见[例会]'}],
  ['再这个对画里发送一条消息，内容是我在绘画。',{text:'我在绘画。'}],
  ['给绘画发消息说会话',{name:'绘画',text:'会话'}],
  ['给青禾发个消息',{name:'青禾'}],['在当前会话里发消息说你好！',{text:'你好！'}]
 ] as const){
  const host=new VoiceControlSession(),id=speak(host,speech);
  for(const args of [[randomUUID(),1,0],[id,2,0],[id,1,1]] as const){
   assert.throws(()=>host.claimMessage(args[0],args[1],args[2]),/assist_stale/);
  }
  assert.throws(()=>host.claimConversation(id,1,0),/assist_stale/);
  assert.throws(()=>host.claimApplication(id,1,0),/assist_stale/);
  assert.deepEqual(host.claimMessage(id,1,0),expected);
  assert.throws(()=>host.claimMessage(id,1,0),/assist_stale/);
  assert.throws(()=>host.claimNavigation(step(id),0),/assist_stale/);
  assert.throws(()=>host.claim(step(id),0),/assist_stale/);
  assert.equal(host.canChangeWindow(1),true);
 }
});

test('消息领取拒绝未说完、改口、取消和非消息口述，不消耗其他有效操作',()=>{
 const host=new VoiceControlSession(),id=speak(host,'给青禾发消息说早安');
 const capture=host.audio({action:'transcribe',id:randomUUID(),audioBase64:''},0,2,true);
 assert.throws(()=>host.claimMessage(id,1,0),/assist_stale/);
 const next=capture.finish({text:'给星禾发消息说午安'})!;
 assert.throws(()=>host.claimMessage(id,1,0),/assist_stale/);
 assert.deepEqual(host.claimMessage(next,2,1),{name:'星禾',text:'午安'});
 const cancelled=speak(host,'给星禾发个消息',3);
 host.interrupt(3);
 assert.throws(()=>host.claimMessage(cancelled,3,2),/assist_stale/);
 for(const text of ['不要给青禾发消息说早安','给青禾和星禾发个消息','给青禾发消息说验证码是示例',
  '在当前绘画里发消息给青禾说早安','在当前绘画里发消息说早安然后点击发送','在当前绘画里发消息说取消',
  '在当前回话里发消息说早安','在绘画里发消息说早安','在当前绘画里不要发消息说早安',
  '给青禾发消息说早安，后面加上左中括号例会右方括号','给青禾发消息说早安，后面加上左中括号例会']){
  const rejected=new VoiceControlSession(),invalid=speak(rejected,text);
  assert.throws(()=>rejected.claimMessage(invalid,1,0),/assist_stale/);
 }
 const read=new VoiceControlSession(),conversation=speak(read,'打开青禾发给我的消息');
 assert.throws(()=>read.claimMessage(conversation,1,0),/assist_stale/);
 assert.equal(read.claimConversation(conversation,1,0),'青禾');
 const application=speak(read,'打开日历',2);
 assert.throws(()=>read.claimMessage(application,2,1),/assist_stale/);
 assert.equal(read.claimApplication(application,2,1),'日历');
});

test('只说发消息仍使用手动引导，视觉通路不能借草稿请求执行动作或将正文传给模型',async()=>{
 for(const text of ['发消息','给青禾发送一段文字消息，内容是“明天见。”','发消息说你明天有空吗？']){
  for(const local of [true,false]){
   const host=new VoiceControlSession(),id=speak(host,text);
   if(text==='发消息')assert.throws(()=>host.claimMessage(id,1,0),/assist_stale/);
   const offer=local?host.claimNavigation(step(id),0):host.claim(step(id),0);
   assert.ok(offer?.local);
   const plan=await offer.generate(async()=>assert.fail('消息草稿不应进入模型规划'));
   assert.ok(plan.action==='answer'&&plan.text.includes('手动发送'));
   assert.throws(()=>host.claimMessage(id,1,0),/assist_stale/);
  }
 }
});

test('明确发送请求在主机本地结束，只引导人工核对，不调用模型、不产生可执行步骤',async()=>{
 const session=new VoiceControlSession();
 const input=step(speak(session,'请帮我发消息给同事'));
 const offer=session.claimNavigation(input,0);
 assert.equal(offer?.local,true);
 assert.equal(offer?.finalAction,false);
 const plan=await offer!.generate(async()=>assert.fail('不应传送消息内容'));
 assert.equal(plan.action,'answer');
 if(plan.action==='answer')assert.match(plan.text,/未发送.*手动发送/);
 assert.throws(()=>session.claim(input,0),/assist_stale/);
 const next=step(speak(session,'怎么发消息？',2),2);
 assert.equal(session.claimNavigation(next,1),undefined);
 assert.equal(session.claim(next,1).local,false);
});

test('末尾漏识别目标时仅请求补充，不猜唯一控件或向模型传图',()=>{
 for(const speech of ['请展开。','请打开','请帮我显示','切换到','请点击']){
  const host=new VoiceControlSession(),input=step(speak(host,speech));
  const offer=host.claimNavigation({...input,controls:[{id:3,role:'AXButton',label:'展开目录',actions:['click']}]},0);
  const plan=offer?.finish();
  assert.ok(plan?.action==='answer'&&plan.text.includes('目标'));
  assert.throws(()=>host.claim(input,0),/assist_stale/);
 }
});

test('点击输入框只放入光标，优先于旁边的按钮，复核绑定原字段且不能重复派发',()=>{
 const field:VoiceControl={id:8,role:'AXTextArea',label:'',value:'未发送的草稿',actions:['focus']};
 const search:VoiceControl={id:3,role:'AXSearchField',label:'搜索',actions:['setText','focus']};
 const inputButton:VoiceControl={id:4,role:'AXButton',label:'输入',actions:['click']};
 for(const [speech,target] of [
  ['按你这个界面的输入按钮',field],['点一下这个输入框',field],['请帮我点下面的文字输入框',field],
  ['按这个输入按钮',field],['请把光标放到这个页面的输入框里',field],['点击底部的文本框',field],
  ['请在这个窗口中点一下底部的输入框',field],['按这个界面最下面那个输入框',field],
  ['请聚焦搜索框',search],['请点击备注输入框',{...field,label:'备注'}],
  ['点一下消息输入框',{...field,label:'消息'}]
 ] as const){
  const session=new VoiceControlSession(),controlId=speak(session,speech);
  const visible=[inputButton,{...inputButton,id:10,label:'发送'},search,target===search?field:target];
  const input={...step(controlId),controls:visible};
  const offer=session.claimNavigation(input,0)!;
  assert.equal(offer?.local,true,speech);
  assert.equal(offer.readOnly,false);
  assert.equal(offer.finalAction,true);
  assert.doesNotMatch(offer.prompt,/未发送的草稿/);
  assert.deepEqual(offer.finish(),{action:'focus',id:target.id},speech);
  assert.throws(()=>offer.finish(),/assist_stale/);
  assert.throws(()=>session.claimNavigation(input,0),/assist_stale/);
  const receipt={...input,step:2,controls:[],results:[verifiedControlResult(focusLabel(target.label))]};
  assert.throws(()=>session.claimNavigation({...receipt,results:[verifiedControlResult(focusLabel('其他'))]},1),/assist_stale/);
  assert.deepEqual(session.claimNavigation(receipt,1)?.finish(),{action:'answer',text:'光标已放入输入框。'});
  assert.throws(()=>session.claimNavigation(receipt,1),/assist_stale/);
 }
});

test('满百项控件的窗口只按桌面提供的聚焦能力放置光标，不把填写能力当作聚焦',()=>{
 for(const permitted of [false,true]){
  const visible=Array.from({length:100},(_,i):VoiceControl=>({id:i+1,role:'AXButton',label:'条目'+i,actions:['click']}));
  visible[75]={id:76,role:'AXTextArea',label:'文本框',actions:permitted?['setText','focus']:['setText']};
  const host=new VoiceControlSession();
  const result=host.claimNavigation({...step(speak(host,'按你这个界面的输入按钮')),controls:visible},0)?.finish();
  if(permitted)assert.deepEqual(result,{action:'focus',id:76});
  else assert.equal(result?.action,'answer');
 }
});

test('聚焦拒绝歧义、越权、否定、询问、陈述、取消与模型代发，不降级到填写或点击按钮',()=>{
 const field:VoiceControl={id:2,role:'AXTextArea',label:'备注',actions:['focus','setText']};
 const action={action:'focus',id:field.id};
 assert.deepEqual(controlPlan.parse(action),action);
 assert.equal(controlPlan.safeParse({...action,text:'不可携带文本'}).success,false);
 assert.throws(()=>parseControlPlan(JSON.stringify(action),[field],false),/assist_control_protocol/);
 for(const [speech,label] of [['点击消息输入框','收件人'],['点击聊天输入框','邮件标题'],['点击对话输入框','备注'],['点击消息搜索框','消息']] as const){
  const host=new VoiceControlSession();
  const stepOne=host.claimNavigation({...step(speak(host,speech)),controls:[{...field,label}]},0);
  assert.equal(stepOne?.finish().action,'answer',speech);
 }
 for(const list of [[],[field,{...field,id:6}],[{...field,role:'AXSearchField'}],[{...field,label:'密码'}],
  [{...field,actions:['setText'] as VoiceControl['actions']}],[field,{...field,role:'AXButton'}],
  [{...field,role:'AXButton',label:'输入'}]]){
  const session=new VoiceControlSession();
  const offer=session.claimNavigation({...step(speak(session,'按你这个界面的输入按钮')),controls:list},0)!;
  assert.equal(offer.finish().action,'answer');
 }
 for(const text of ['按下输入按钮会怎样？','不要点击输入框','他说点击底部的输入框','刚才点了一下输入框','按住输入按钮','我想知道按输入框是什么效果']){
  const host=new VoiceControlSession();
  const turn=host.claim({...step(speak(host,text)),controls:[field]},0);
  assert.equal(turn.readOnly,true,text);
  assert.throws(()=>turn.finish(JSON.stringify(action)),/assist_control_protocol/);
 }
 const session=new VoiceControlSession();
 const turn=session.claimNavigation({...step(speak(session,'请点击输入框')),controls:[field]},0)!;
 session.interrupt(1);
 assert.throws(()=>turn.finish(),/assist_stale/);
});

test('明确指定唯一文本字段与原文时只产生一笔待核对填写，复核不得换目标、换内容或复用',()=>{
 for(const q of ['请在备注文本框里填写周三复核。','请再备注文本框里填写周三复核。','请把备注输入框里的内容改为周三复核。','把备注改成周三复核']){
  const host=new VoiceControlSession();
  const input=step(speak(host,q));
  const first=host.claimNavigation(input,0)!;
  assert.equal(first.finalAction,true);
  assert.deepEqual(first.finish(),{action:'setText',id:7,text:'周三复核'});
  assert.throws(()=>host.claimNavigation(input,1),/assist_stale/);
  const receipt={...input,step:2,controls:[],results:['将「备注」填写为「周三复核」，已核对窗口变化']};
  assert.throws(()=>host.claimNavigation({...receipt,results:['将「其他」填写为「周三复核」，已核对窗口变化']},1),/assist_stale/);
  assert.throws(()=>host.claimNavigation({...receipt,results:['将「备注」填写为「周四复核」，已核对窗口变化']},1),/assist_stale/);
  assert.deepEqual(host.claimNavigation(receipt,1)?.finish(),{action:'answer',text:'已核对「备注」中的文字。未提交。'});
  assert.throws(()=>host.claimNavigation(receipt,1),/assist_stale/);
 }
});

test('口述原文只绑定唯一的非搜索编辑框，保留标点，不采纳模型改写且只接受匹配的复核',()=>{
 const visible=Array.from({length:100},(_,i):VoiceControl=>({id:i+1,role:'AXButton',label:'条目'+i,actions:['click']}));
 visible[0]={id:1,role:'AXSearchField',label:'历史',actions:['setText']};
 visible[1]={id:2,role:'AXTextField',label:'Search messages',actions:['setText']};
 visible[99]={id:100,role:'AXTextArea',label:'文本框',actions:['setText','focus']};
 for(const [speech,text] of [
  ['请在当前输入框里输入明天上午开会','明天上午开会'],['输入明天上午开会。','明天上午开会'],
  ['请在当前输入框里，输入明天上午开会。','明天上午开会'],
  ['帮我输入：你好，明天 10:30 开会！','你好，明天 10:30 开会！'],['请在当前输入框输入下周三','下周三'],
  ['请在底部的文字输入框里写入“周一、周二都行。”','周一、周二都行。'],
  ['把明早 9 点写到输入框里','明早 9 点'],['请把「A-1, B-2」写进当前窗口的输入框','A-1, B-2']
 ] as const){
  const host=new VoiceControlSession();
  const input={...step(speak(host,speech)),controls:visible};
  const first=host.claimNavigation(input,0)!;
  assert.equal(first?.local,true,speech);
  assert.equal(first.finalAction,true);
  assert.deepEqual(first.finish(JSON.stringify({action:'setText',id:1,text:'模型改写'})),{action:'setText',id:100,text});
  assert.throws(()=>host.claimNavigation(input,0),/assist_stale/);
  const receipt={...input,step:2,controls:[],results:['将「文本框」填写为「'+text+'」，已核对窗口变化']};
  assert.throws(()=>host.claimNavigation({...receipt,results:['将「文本框」填写为「模型改写」，已核对窗口变化']},1),/assist_stale/);
  assert.equal(host.claimNavigation(receipt,1)?.finish().action,'answer');
 }
});

test('泛指输入要求字段唯一，不能改填搜索框、敏感字段或只可聚焦的编辑器，有多个字段须按原名指定',()=>{
 const target:VoiceControl={id:8,role:'AXTextArea',label:'文本框',actions:['setText']};
 const note=controls[1]!;
 for(const visible of [
  [],[note,target],[target,{...note,actions:[]}],[{...target,actions:['focus']}],
  [target,{...note,id:target.id}],[{...target,role:'AXSearchField'}],[{...target,label:'搜索会话'}],
  [{...target,label:'验证码'}],[{...target,label:'API Key'}],[{...target,label:'密 码'}]
 ] satisfies VoiceControl[][]){
  const host=new VoiceControlSession();
  const first=host.claimNavigation({...step(speak(host,'输入周三')),controls:visible},0);
  assert.equal(first?.finish().action,'answer');
 }
 const host=new VoiceControlSession();
 const input={...step(speak(host,'把周三写到备注输入框里')),controls:[target,note]};
 assert.deepEqual(host.claimNavigation(input,0)?.finish(),{action:'setText',id:note.id,text:'周三'});
});

test('听到输入相关的叙述、敏感内容、改口和复合动作均不能直接写入',()=>{
 for(const speech of [
  '输入框里有原来的内容','输入法切换了','输入的是一行字','输入过周三','输入这段话','我说输入周三',
  '输入周三到搜索框','输入周三到备注里','输入 一下','输入内容','输入周三改成周四','输入周三，改一下，周四',
  '输入周三不对周四','输入周三，等一下','输入周三算了',
  '别输入周三','输入周三，不对，改为周四','把周三写到输入框里吗','帮我输入周三，然后点击按钮',
  '请在当前输入框里输入周三并发送','输入周三，发给同事','输入周三，按下回车','把密码写到输入框里',
  '输入令牌 1234','输入这行再输入下一行','输入周三，取消','输入周三，打开日历','输入周三，点右侧按钮','输入周三\n周四'
 ]){
  const host=new VoiceControlSession();
  const first=host.claimNavigation(step(speak(host,speech)),0);
  assert.notEqual(first?.finish().action,'setText',speech);
 }
});

test('转述、否定、多步、重名、同音异字、无字段资格和取消不得从本机直接得出写入计划',()=>{
 for(const q of ['请再备注里填写周三','请再背注输入框里填写周三','他们说把备注改为周三','不要把备注改成周三','请在备注中输入周三，然后打开明细','请在备注里填写周三并且打印','请在背注里写入周四','把备注改成周六吗','请把备注改为','请把备注改为密码']){
  const host=new VoiceControlSession();
  const offer=host.claimNavigation(step(speak(host,q)),0);
  assert.notEqual(offer?.finish().action,'setText');
 }
 for(const label of ['备注','备注输入框']){
  const host=new VoiceControlSession();
  const input={...step(speak(host,'请在备注输入框里填写周三')),controls:[...controls,{...controls[1]!,label,id:16}]};
  assert.equal(host.claimNavigation(input,0)?.finish().action,'answer');
  assert.throws(()=>host.claim(input,0),/assist_stale/);
 }
 for(const list of [[],[{...controls[1]!,actions:[]}]]) {
  const host=new VoiceControlSession();
  const input={...step(speak(host,'请在备注里填写周三')),controls:list};
  assert.equal(host.claimNavigation(input,0),undefined);
 }
 const host=new VoiceControlSession();
 const input=step(speak(host,'请在备注里填写周三'));
 const claim=host.claimNavigation(input,0)!;
 host.interrupt(1);
 assert.throws(()=>claim.finish(),/assist_stale/);
});

test('按角色询问时仅压缩无关控件，保留同类重名项、混合问题和后续复核的上下文',()=>{
 const scene={readOnly:true,controls:[...controls,{...controls[0],id:18}],results:[]};
 const compact=(question:string,extra={})=>JSON.parse(compactVoiceReadPrompt(JSON.stringify({...scene,question,...extra}))).controls;
 assert.deepEqual(compact('这个按钮叫什么？'),[['AXButton','明细'],['AXButton','明细']]);
 assert.deepEqual(compact('文中的超链接写的是什么？'),[['AXButton','明细'],['AXButton','明细']]);
 for(const text of ['链接和按钮的文字相同吗？','输入框旁边的按钮叫什么？','列出所有控件']){
  assert.equal(compact(text).length,4);
 }
 for(const extra of [{results:['已核对']},{previous:{question:'有输入框吗？'}}])
  assert.equal(compact('按钮显示什么？',extra).length,4);
});
