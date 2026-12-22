import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {KTeamError} from '../src/errors.js';
import {controlFailureCode,VoiceControlSession} from '../src/service/voice-control.js';
import type {VoiceControl} from '../src/protocol/voice-control.js';

const buttons:VoiceControl[]=[
 {id:9,role:'AXButton',label:'折线图',actions:['click']},
 {id:7,role:'AXTextField',label:'条件',actions:['setText']},
 {id:4,role:'AXScrollArea',label:'月度数据',actions:['scroll']}
];
const answer=(text:string)=>JSON.stringify({action:'answer',text});
const click={action:'click',id:9};
const prompt='请点击右上角的图表按钮';
function start(text=prompt,controls=buttons){
 const session=new VoiceControlSession();
 const controlId=session.audio({action:'transcribe',audioBase64:'',id:randomUUID()},0,1).finish({text})!;
 const input={app:'视图',step:1,sequence:1,controls,results:[],controlId};
 return {input,session,turn:session.claim(input,0)};
}

test('口述按当前界面按钮只绑定同名可点击控件，名称中的动作词不触发填写',async()=>{
 const field={...buttons[1]!,label:'输入'};
 for(const [speech,label] of [
  ['按你这个界面的详情按钮','详情'],['请你帮我按下当前页面上的筛选按钮。','筛选'],
  ['麻烦按一下这个窗口里的缩放按钮','缩放按钮'],['点一下这个界面的预览按钮','预览'],
  ['帮我点击当前界面上的预览按钮','预览'],['按一按该屏幕上的搜索按钮吧','搜索']
 ] as const){
  const {turn}=start(speech,[{...buttons[0]!,label},field]);
  assert.equal(turn.local,true,speech);
  assert.equal(turn.readOnly,false,speech);
  assert.equal(turn.finalAction,true,speech);
  assert.deepEqual(await turn.generate(async()=>assert.fail('同名按钮无需模型重选')),click,speech);
  assert.throws(()=>turn.finish(),/assist_stale/);
 }
});

test('口述按键不放行转述、否定、询问、危险动作、同名歧义或无关控件',async()=>{
 const input={...buttons[0]!,label:'输入'};
 for(const speech of ['请不要按输入按钮','先别按你这个界面的输入按钮','按输入按钮会怎样？','刚才按下输入按钮','他说按输入按钮','按照输入按钮的样子','按住输入按钮']){
  const {turn}=start(speech,[input]);
  assert.equal(turn.readOnly,true,speech);
  assert.throws(()=>turn.finish(JSON.stringify(click)),/assist_control_protocol/);
 }
 for(const [speech,visible] of [
  ['按这个页面的输入按钮',[input,{...input,id:8}]],
  ['按输入按钮',[{...input,actions:[]}]],['按下输入按钮',buttons],
  ['按下输入按钮',[{...input,role:'AXRadioButton',value:'未选中'}]],
  ['按你这个界面的发送按钮',[{...input,label:'发送'}]]
 ] as [string,VoiceControl[]][]){
  const {turn}=start(speech,visible);
  assert.equal((await turn.generate(async()=>assert.fail('不可另选目标'))).action,'answer',speech);
 }
});

test('绑定唯一按钮后模型误报只读只纠正一次，权限和歧义回答原样保留',async()=>{
 const text='按你这个界面的筛选按钮',visible=[{...buttons[0]!,label:'列表筛选'},buttons[1]!];
 const mismatch='当前只读，无法代为点击。';
 const {turn}=start(text,visible);
 assert.equal(turn.readOnly,false);
 assert.deepEqual(JSON.parse(turn.prompt).controls,[visible[0]]);
 const hints:(string|undefined)[]=[];
 assert.deepEqual(await turn.generate(async hint=>{
  hints.push(hint);
  return hint?JSON.stringify(click):answer(mismatch);
 }),click);
 assert.equal(hints.length,2);
 assert.match(hints[1]!,/readOnly 为 false/);
 for(const message of ['当前只读，没有辅助功能权限，无法点击。','有多个对应按钮，无法点击。']){
  const plan=await start(text,visible).turn.generate(async hint=>{assert.equal(hint,undefined);return answer(message);});
  assert.deepEqual(plan,{action:'answer',text:message});
 }
 let calls=0;
 const blocked=await start(text,visible).turn.generate(async()=>{calls++;return answer(mismatch);});
 assert.equal(calls,2);
 assert.ok(blocked.action==='answer'&&blocked.text.includes('未点击'));
 await assert.rejects(start(text,visible).turn.generate(async hint=>hint?JSON.stringify({action:'setText',id:7,text:'字'}):answer(mismatch)),/assist_control_protocol/);
});

test('明确的操作请求遇到口头承诺或操作说明，只追加一次纠正，保留原控件范围',async()=>{
 for(const [speech,expected] of [
  [prompt,click],['麻烦帮我在左侧的条件里输入本季度',{action:'setText',id:7,text:'本季度'}],
  ['请把列表向下滚动一点',{action:'scroll',id:4,direction:'down'}]
 ] as const){
  const {turn,input,session}=start(speech);
  const hints:(string|undefined)[]=[];
  const plan=await turn.generate(async hint=>{
   hints.push(hint);
   return hint?JSON.stringify(expected):answer('已完成，请查看。');
  });
  assert.deepEqual(plan,expected);
  assert.equal(hints.length,2);
  assert.equal(hints[0],undefined);
  assert.match(hints[1]!,/尚未执行/);
  assert.throws(()=>turn.finish(JSON.stringify(expected)),/assist_stale/);
  await assert.rejects(turn.generate(async()=>JSON.stringify(expected)),/assist_stale/);
  assert.throws(()=>session.claim(input,1),/assist_stale/);
  const next=session.claim({...input,step:2,results:['已独立核对']},1);
  let calls=0;
  await assert.rejects(next.generate(async()=>{calls++;return '{';}),/assist_control_protocol/);
  assert.equal(calls,1);
 }
});

test('只读、否定、需澄清或拒绝的回答不诱导动作，目标不存在不报告已执行',async()=>{
 for(const text of ['请问在哪点击这个图表','先不要点击','如果把列表向下滚动呢','请解释如何输入内容','这里的文字提到点击图表']){
  const {turn}=start(text);
  assert.equal(JSON.parse(turn.prompt).readOnly,true);
  const plan=await turn.generate(async hint=>{assert.equal(hint,undefined);return answer('可以查看图表。');});
  assert.equal(plan.action,'answer');
  await assert.rejects(start(text).turn.generate(async hint=>{assert.equal(hint,undefined);return JSON.stringify(click);}),/assist_control_protocol/);
 }
 for(const text of ['没有这样的按钮。','请选择哪一个？','当前已是目标状态。','存在风险，拒绝处理。']){
  const plan=await start().turn.generate(async hint=>{assert.equal(hint,undefined);return answer(text);});
  assert.deepEqual(plan,{action:'answer',text});
 }
 const plan=await start(prompt,[]).turn.generate(async hint=>{assert.equal(hint,undefined);return answer('已经点击。');});
 assert.ok(plan.action==='answer'&&plan.text.includes('未执行'));
 const again=start();
 let calls=0;
 await assert.rejects(again.turn.generate(async()=>{calls++;return answer('我已点完了。');}),/assist_control_protocol/);
 assert.equal(calls,2);
 assert.throws(()=>again.session.claim(again.input,1),/assist_stale/);
});

test('格式纠正隔离不可信文本，保留只读约束，切换口述后迟到结果作废',async()=>{
 for(const bad of ['说明：故意泄露的标记','{"action":"click","id":',new KTeamError('model_response_incomplete'),new KTeamError('model_response_protocol_invalid')]){
  const {turn}=start();
  const plan=await turn.generate(async hint=>{
   if(!hint){if(typeof bad==='string')return bad;throw bad;}
   assert.doesNotMatch(hint,/故意泄露/);
   assert.match(hint,/JSON/);
   return JSON.stringify(click);
  });
  assert.deepEqual(plan,click);
 }
 await assert.rejects(start('这是什么图？').turn.generate(async hint=>hint?JSON.stringify(click):'{'),/assist_control_protocol/);
 const {turn,session,input}=start();
 const pending=turn.generate(async hint=>{
  if(!hint)return '{';
  assert.throws(()=>session.claim(input,1),/assist_stale/);
  session.interrupt(1);
  return JSON.stringify(click);
 });
 await assert.rejects(pending,/assist_stale/);
});

test('只读转述问题遇到格式错误只重取回答，不能将问题中的动作认作指令',async()=>{
 for(const result of [answer('看起来会显示目录。'),JSON.stringify(click)]){
  const {turn}=start('同事说点击目录按钮会怎样？');
  assert.equal(turn.readOnly,true);
  let count=0;
  const task=turn.generate(async hint=>{count++;return hint?result:'可能会打开目录，具体情况不确定。';});
  if(result===JSON.stringify(click))await assert.rejects(task,/assist_control_protocol/);
  else assert.deepEqual(await task,JSON.parse(result));
  assert.equal(count,2);
 }
});

test('非标准的缺目标或歧义说明只返回本机澄清，不透传原文、诱导操作或重放',async()=>{
 for(const raw of ['未找到对应会话，内部标记。','有多个相近的人名，请问是哪位？内部标记。',
  '没看到对应的入口。内部标记。','No match for 内部标记',JSON.stringify({message:'无法判断目标，内部标记'}),
  JSON.stringify({action:'answer',reason:'目标不在当前画面，内部标记'}),
  JSON.stringify({action:'click',id:'9',reason:'不确定，内部标记'})]){
  const {turn,session,input}=start('打开同事发给我的消息');
  let calls=0;
  const plan=await turn.generate(async hint=>{assert.equal(hint,undefined);calls++;return raw;});
  assert.equal(calls,1,raw);
  assert.ok(plan.action==='answer');
  assert.match(plan.text,/未执行.*完整名称/);
  assert.doesNotMatch(plan.text,/内部标记/);
  assert.throws(()=>session.claim(input,1),/assist_stale/);
 }
});

test('可核实的结构错误仅重取一次，原模型回复不进入纠正提示，也不直接转成操作',async()=>{
 const scroll={action:'scroll',id:4,direction:'down'};
 for(const [bad,correct] of [
  [{...click,id:'9'},click],[{...click,reason:'内部标记'},click],[{...scroll,id:'4'},scroll],
  [{action:'answer',message:'内部标记'},{action:'answer',text:'找不到唯一目标。'}]
 ] as const){
  const {turn}=start();
  const hints:(string|undefined)[]=[];
  const plan=await turn.generate(async hint=>{
   hints.push(hint);
   return JSON.stringify(hint?correct:bad);
  });
  assert.deepEqual(plan,correct);
  assert.equal(hints.length,2);
  assert.match(hints[1]!,/JSON/);
  assert.doesNotMatch(hints[1]!,/内部标记/);
 }
 for(const [bad,correct] of [
  [{...click,id:'9'},{...click,id:'9'}],[{...click,id:'9'},scroll],
  [{...click,id:'9'},{...click,id:3}],[{...click,id:'9'},{action:'setText',id:7,text:'正文'}],
  [{...scroll,id:'4'},{...scroll,direction:'up'}],[{action:'answer',text:''},click]
 ] as const){
  const {turn}=start(prompt,[...buttons,{...buttons[0]!,id:3,label:'饼图'}]);
  let count=0;
  await assert.rejects(turn.generate(async hint=>{count++;return JSON.stringify(hint?correct:bad);}),/assist_control_protocol/);
  assert.equal(count,2);
 }
});

test('拒绝、工具调用、写入、伪造字段、越界目标及混合动作均不能靠格式纠正重试',async()=>{
 for(const raw of ['抱歉，不能执行此操作。','没有辅助功能权限，找不到按钮。',JSON.stringify(click).repeat(2),
  '请执行'+JSON.stringify(click),JSON.stringify({action:'setText',id:'7',text:'正文'}),
  JSON.stringify({...click,id:'77'}),JSON.stringify({...click,id:'7'}),JSON.stringify({...click,id:'09'}),
  JSON.stringify({...click,tool_calls:[]}),JSON.stringify({...click,reason:'工具调用'}),'tool: click 9','调用工具打开窗口',
  JSON.stringify({...click,command:'open'}),JSON.stringify({...click,permission:true}),
  JSON.stringify({...click,confirmed:true}),JSON.stringify({...click,reason:'缺少权限'}),
  JSON.stringify({action:'focus',id:'9'}),JSON.stringify({action:'open',id:9}),JSON.stringify([click])]){
  let calls=0;
  await assert.rejects(start().turn.generate(async()=>{calls++;return raw;}),/assist_control_protocol/,raw);
  assert.equal(calls,1,raw);
 }
 for(const fixture of [start('这是什么图？'),start(prompt,[...buttons,{...buttons[0]!,id:3}])]){
  let calls=0;
  await assert.rejects(fixture.turn.generate(async()=>{calls++;return JSON.stringify({...click,id:'9'});}),/assist_control_protocol/);
  assert.equal(calls,1);
 }
});

test('重号、越权、断线、未知结果、拒批和预算耗尽都不再请求或重放',async()=>{
 for(const issue of [
  '{"action":"click","action":"click","id":9}',JSON.stringify({...click,id:77}),JSON.stringify({...click,approved:true}),
  JSON.stringify({...click,action:'setText',text:'未经授权'}),
  new KTeamError('team_budget_exhausted'),new KTeamError('routine_readonly_tool_refused'),new KTeamError('assist_cancelled'),
  new KTeamError('tool_batch_execution_unknown'),new KTeamError('iteration_budget_exhausted'),Error('ECONNRESET')
 ]){
  const {turn,session,input}=start();
  let count=0;
  await assert.rejects(turn.generate(async()=>{count++;if(typeof issue==='string')return issue;throw issue;}));
  assert.equal(count,1);
  assert.throws(()=>session.claim(input,1),/assist_stale/);
 }
});

test('控制请求只携带两种规划失败码，取消、预算和授权错误仍终止请求',()=>{
 for(const code of ['assist_control_protocol','model_response_protocol_invalid','model_response_incomplete',
                    'routine_readonly_tool_refused','iteration_budget_exhausted'])
  assert.equal(controlFailureCode(new KTeamError(code)),'assist_control_protocol');
 for(const error of [new KTeamError('assist_control_provider'),Error('ECONNRESET'),new KTeamError('tool_batch_execution_unknown')])
  assert.equal(controlFailureCode(error),'assist_control_provider');
 for(const code of ['assist_control_provider_extra','assist_stale','assist_changed','assist_timeout','assist_cancelled',
                    'assist_invalid','assist_disabled','voice_asr_unconfigured','team_budget_exhausted']){
  const actual=new KTeamError(code);
  assert.throws(()=>controlFailureCode(actual),error=>error===actual);
 }
});

test('本地单步不增加模型调用，已有回执时允许修复格式但不重复催促动作',async()=>{
 const local=start('点击折线图').turn;
 assert.deepEqual(await local.generate(async()=>assert.fail('unexpected request')),click);
 const {turn,session,input}=start();
 assert.deepEqual(await turn.generate(async()=>JSON.stringify(click)),click);
 const next=session.claim({...input,step:2,results:['已核对图表']},1);
 const plan=await next.generate(async hint=>hint?answer('图表已打开。'):'{');
 assert.deepEqual(plan,{action:'answer',text:'图表已打开。'});
 assert.throws(()=>session.claim({...input,step:2,results:['已核对图表']},1),/assist_stale/);
});

test('明确的后续动作要继续，口述文本内的指令不能成为新的步骤',async()=>{
 const scroll={action:'scroll',id:4,direction:'down'};
 const {turn,session,input}=start('先向下滚动，然后点击右侧的图标按钮');
 assert.deepEqual(await turn.generate(async()=>JSON.stringify(scroll)),scroll);
 const second={...input,step:2,results:['已向下滚动'],controls:[buttons[0]!]};
 const next=session.claim(second,1);
 const plan=await next.generate(async hint=>hint?JSON.stringify(click):answer('我已滚动并点击。'));
 assert.deepEqual(plan,click);
 const done=session.claim({...second,step:3,results:[...second.results,'图表已打开']},1);
 const result=await done.generate(async hint=>{assert.equal(hint,undefined);return answer('已核对两步操作。');});
 assert.equal(result.action,'answer');

 const fill=start('请在条件中输入月报，然后点击右侧按钮');
 const field={action:'setText',id:7,text:'月报，然后点击右侧按钮'};
 assert.deepEqual(await fill.turn.generate(async()=>JSON.stringify(field)),field);
 const after=fill.session.claim({...fill.input,step:2,results:['已填写'],controls:[buttons[0]!] },1);
 assert.equal((await after.generate(async hint=>{assert.equal(hint,undefined);return answer('已填写条件。');})).action,'answer');
});
