import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {controlStepLimit,type VoiceControl} from '../src/protocol/voice-control.js';
import {parseControlPlan,VoiceControlSession} from '../src/service/voice-control.js';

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
 const input=step(speak(session,'读出字段内容'));
 const field={...controls[1]!,value:'需确认填写'},other={...controls[0]!,value:'已选中'};
 const {prompt}=session.claim({...input,controls:[field,other]},0);
 const items=JSON.parse(prompt).controls;
 assert.deepEqual(items,[{...controls[1],requiresConfirmation:true},other]);
 assert.doesNotMatch(prompt,/需确认填写/);
 assert.equal(field.value,'需确认填写');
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
