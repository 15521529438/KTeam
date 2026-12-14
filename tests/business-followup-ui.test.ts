import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {projectFollowup} from '../src/protocol/business-followup-policy.js';
import type {FollowupChange,FollowupPlan,WorkSignal} from '../src/protocol/business-followup.js';
import {privateTempDir} from './helpers/private-temp.js';

const now=Date.UTC(2026,11,10,3,30);
const anchor={roomId:'r1',messageId:'m1'};
const source={...anchor,sender:{kind:'user',userId:'user.local'},text:'核实财务交付'};
const plan:FollowupPlan={
 title:'财务确认接收本月报表',dueAt:now+2*86400000,leadMinutes:45,obstacle:'permission',
 alternative:'联系主管预留试跑时间',cost:'错过今天的试跑',windowAt:now+3600000
};
const transfer:FollowupPlan={...plan,title:'经办人独立操作',obstacle:'manual'};
function snapshot(signal:WorkSignal='none',updates:FollowupChange[]=[],stop=false){
 return projectFollowup({...anchor,id:'f1',revision:updates.length+1,events:[
  {at:now,action:{kind:'create',plans:[plan,transfer]}},
  ...updates.map(change=>({at:now,action:{kind:'update' as const,index:0,change}})),
  ...(stop?[{at:now,action:{kind:'stop' as const}}]:[])
 ]},signal,now);
}
function form(values:Record<string,string>){
 const data=new FormData();
 for(const [key,value] of Object.entries(values))data.set(key,value);
 return data;
}

test('个人跟进按单项目标和当前权限渲染及交互',async t=>{
 const result=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export * from './business-followup';",
   "export * from './business-followup-forms';",
   "export {resolveFollowupCommand} from './business-followup-command';",
   "export {canFollowMessage,MessageRow,Composer} from './components';",
   "export {api} from './api';"
  ].join('\n')},platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'},define:{window:'{"kteam":{}}'}
 });
 const temporary=privateTempDir(join(process.cwd(),'node_modules/.kteam-business-render-'));
 t.after(()=>rmSync(temporary,{recursive:true,force:true}));
 const file=join(temporary,'ui.mjs');
 writeFileSync(file,result.outputFiles[0]!.text);
 const ui=await import(pathToFileURL(file).href);
 const render=(component:string,props:Record<string,unknown>)=>renderToStaticMarkup(createElement(ui[component],props));

 const room={roomId:anchor.roomId,kind:'group',lastMessage:{roomSequence:3}};
 const original={...source,roomSequence:1};
 const response={...source,messageId:'m2',roomSequence:2,sender:{kind:'agent',logicalAgentId:'bot'},text:'请客户确认报表版本'};
 const system={...source,messageId:'m3',roomSequence:3,sender:{kind:'system'},text:'已加入会话'};
 const input={room,messages:[original,response,system],text:'跟进这件事 '};
 await t.test('会话里的明确请求关联最近一条合规消息，提到目标时预填首项目标',()=>{
  for(const text of [input.text,'请帮我跟进一下这件事。','这件事，麻烦你跟进一下','能帮我跟进这件事吗？',' 这件事情请持续跟进！','我想跟进这件事']){
   const result=ui.resolveFollowupCommand({...input,text});
   assert.equal(result?.messageId,response.messageId,text);
   assert.equal(result.goal,undefined,text);
  }
  for(const [text,goal] of [['客户还没验收，帮我跟进这件事','客户还没验收'],['跟进这件事，周五前确认验收','周五前确认验收'],
   ['跟进这件事，别发群消息','别发群消息'],
   ['请跟进这件事，联系 finance@example.com 确认验收','联系 finance@example.com 确认验收'],
   ['跟进这件事，确认“本月报表”是否已经送到','确认“本月报表”是否已经送到'],
   ['客户还没验收，帮我跟进这件事，周五 17:30 前核对 1,000 件','客户还没验收，周五 17:30 前核对 1,000 件']] as const){
   const result=ui.resolveFollowupCommand({...input,text,room:{...room,kind:'direct'}});
   assert.deepEqual(result,{messageId:response.messageId,goal},text);
   const html=render('PlanForm',{busy:false,initialTitle:result.goal});
   assert.equal(html.match(/<textarea[^>]*name="0-title"[^>]*>([^<]*)<\/textarea>/)?.[1],goal);
  }
 });

 await t.test('明确引用优先，来源无效或历史窗口未到最新时不擅自改绑',()=>{
  assert.ok(ui.resolveFollowupCommand({...input,text:'跟进这件事，'+'字'.repeat(241)}).error);
  const staleRoom={...room,lastMessage:{roomSequence:4}};
  for(const overrides of [{},{hasNewer:true},{room:staleRoom}]){
   assert.equal(ui.resolveFollowupCommand({...input,...overrides,reply:original})?.messageId,original.messageId);
  }
  for(const overrides of [
   {messages:[]},{messages:[system]},{reply:system},{reply:{...original,roomId:'other'}},
   {hasNewer:true},{room:staleRoom}
  ]){
   const result=ui.resolveFollowupCommand({...input,...overrides});
   assert.ok(typeof result?.error==='string'&&result.error.trim(),JSON.stringify(overrides));
   assert.equal(result.messageId,undefined);
  }
 });

 await t.test('否定、转述、询问、指定收件成员、附件与不支持的会话仍走普通发送',()=>{
  for(const text of ['暂时不要跟进这件事','客户说“跟进这件事”','谁在跟进这件事？','怎么跟进这件事？','@小王 帮我跟进这件事','我来跟进这件事','客户说：跟进这件事','跟进这件事？','跟进这件事吗？','/skill 跟进这件事','不要，跟进这件事','跟进这件事，是什么意思',
   '跟进这件事，不用再跟进了','跟进这件事，@小王 请确认','客户说“注意，跟进这件事，务必检查”']){
   assert.equal(ui.resolveFollowupCommand({...input,text}),undefined,text);
  }
  for(const overrides of [{attachmentCount:1},{external:true},{room:{...room,kind:'assistant'}},{room:{...room,kind:'peer'}}]){
   assert.equal(ui.resolveFollowupCommand({...input,...overrides}),undefined,JSON.stringify(overrides));
  }
 });

 await t.test('输入框提示本机跟进并保留普通发送，历史请求仅展示按钮',()=>{
  const props={value:input.text,busy:false,contextKey:room.roomId};
  const composer=render('Composer',{...props,followup:{hint:'仅自己可见 · 最近消息',open:assert.fail}});
  assert.match(composer,/仅自己可见 · 最近消息/);
  assert.match(composer,/作为消息发送/);
  assert.match(composer,/aria-label="跟进这件事"/);
  assert.match(render('Composer',props),/aria-label="发送消息"/);
  const card={roomKind:'group',bots:[],message:{...response,text:input.text},onAction:assert.fail};
  assert.match(render('MessageRow',card),/bf-shortcut/);
  assert.doesNotMatch(render('MessageRow',{...card,externalRoom:true}),/bf-shortcut/);
  assert.doesNotMatch(render('MessageRow',{...card,message:{...response,text:'不要跟进这件事'}}),/bf-shortcut/);
 });

 await t.test('只允许本人普通消息和内部成员回复，来源失效后不重建旧跟进',async()=>{
  assert.ok(ui.canFollowMessage('group',source));
  assert.ok(ui.canFollowMessage('direct',{...source,sender:{kind:'agent',logicalAgentId:'bot'}}));
  assert.ok(!ui.canFollowMessage('assistant',source));
  assert.ok(!ui.canFollowMessage('group',source,true));
  for(const fields of [{sender:{kind:'user',userId:'other'}},{sourceRef:{kind:'bot_private_message'}},{sender:{kind:'system'}},{messageId:''}]){
   assert.ok(!ui.canFollowMessage('group',{...source,...fields}));
  }
  ui.api.businessFollowups=async()=>({ok:true,items:[]});
  ui.api.conversationMessage=async(input:unknown)=>{assert.deepEqual(input,anchor);return {message:source};};
  assert.equal((await ui.readSnapshot(anchor,true)).source,source.text);
  await assert.rejects(ui.readSnapshot(anchor,false),/followup_source_unavailable/);
  ui.api.businessFollowups=async()=>({ok:true,items:[],limited:true});
  assert.equal((await ui.readSnapshot(anchor,true)).source,source.text);
  await assert.rejects(ui.readSnapshot(anchor,false),/followup_source_unavailable/);
  ui.api.businessFollowups=async()=>({ok:true,items:[snapshot()]});
  ui.api.conversationMessage=async()=>({message:{...source,roomId:'other'}});
  await assert.rejects(ui.readSnapshot(anchor,false),/followup_source_unavailable/);
  ui.api.businessFollowups=async()=>({ok:true,items:[{...snapshot(),roomId:'other'}]});
  await assert.rejects(ui.readSnapshot(anchor,false),/followup_scope_denied/);
 });

 await t.test('多项目标分别提供备选、代价、核实问题与交接材料',()=>{
  const item=snapshot(),first=render('Guidance',{item,index:0}),second=render('Guidance',{item,index:1});
  for(const text of [plan.title,plan.alternative!,plan.cost!,'最迟决定','预留 45 分钟','复制核实问题','请 AI 拟建议','最近 4 条备注','不含原消息和其他目标'])assert.ok(first.includes(text),text);
  assert.ok(!first.includes(transfer.title));
  assert.ok(second.includes(transfer.title)&&second.includes('复制交接草稿'));
  assert.ok(!second.includes(plan.title));
  const create=render('PlanForm',{busy:false});
  assert.match(create,/再加一个目标/);
  assert.match(create,/确认并开始跟进/);
  const edit=render('PlanForm',{existing:item.outcomes,index:0,busy:false});
  assert.match(edit,/保留原目标/);
  assert.doesNotMatch(edit,/name="0-title"/);
  assert.match(render('BusinessFollowupDialog',{...anchor}),/仅自己可见，不会自动发消息或改变原工作/);
 });

 await t.test('跨过最迟决定、备选截止与业务截止时重新核对并撤下过期建议',()=>{
  const item=snapshot(),decision=plan.windowAt!-plan.leadMinutes*60_000;
  assert.equal(ui.nextReview([item],now),decision);
  assert.equal(ui.nextReview([item],decision+1),plan.windowAt);
  assert.equal(ui.nextReview([item],plan.windowAt!+1),plan.dueAt);
  assert.equal(ui.nextReview([snapshot('none',[],true)],now),Infinity);
  const late=projectFollowup(item,'none',decision+1);
  const html=render('Guidance',{item:late,index:0});
  assert.match(html,/已到核对时间/);
  assert.ok(!html.includes(plan.alternative!));
  const overdue=projectFollowup(item,'none',plan.dueAt+1);
  assert.match(render('OutcomeActions',{row:overdue.outcomes[0]}),/记录未达或未核实/);
  assert.match(render('ChangeForm',{kind:'close',index:0}),/有依据确认未达成/);
  assert.match(render('ChangeForm',{kind:'correct',index:0}),/保留接手记录/);
 });

 await t.test('原工作结果不明仅可补充事实，接手后不能重复指派',()=>{
  for(const signal of ['unknown','unavailable'] as const){
   const item=snapshot(signal),row=item.outcomes[0];
   const guide=render('Guidance',{item,index:0});
   assert.match(guide,/复制核实问题/);
   assert.doesNotMatch(guide,/请 AI 拟建议|复制交接草稿/);
   const received:string[]=[];
   const props={row,busy:false,choose:(kind:string)=>received.push(kind)};
   assert.match(render('OutcomeActions',props),/补充事实/);
   for(const button of ui.OutcomeActions(props).props.children)button.props.onClick();
   assert.deepEqual(received,['note']);
  }
  const stopped=snapshot('none',[],true);
  assert.doesNotMatch(render('Guidance',{item:stopped,index:0}),/请 AI 拟建议|复制核实问题|复制交接草稿/);
  const held=snapshot('none',[{kind:'take',person:'陈主管',text:'电话确认试跑'}]);
  assert.doesNotMatch(render('Guidance',{item:held,index:0}),/请 AI 拟建议/);
  assert.match(render('OutcomeActions',{row:held.outcomes[0]}),/核对原操作/);
  assert.doesNotMatch(render('OutcomeActions',{row:held.outcomes[0]}),/记录接手|记录验收/);
 });

 await t.test('跨渠道事实只影响所选目标，已接手或已验收时不能用备注绕过核对',()=>{
  const attrs={kind:'note',index:0,busy:false};
  const fresh=render('ChangeForm',{...attrs,allowImpact:true});
  for(const label of ['群组讨论','会议','速记','客户沟通','口头转述','对当前目标的影响'])assert.ok(fresh.includes(label),label);
  assert.doesNotMatch(render('ChangeForm',attrs),/name="impact"/);
  const fields={text:'客户电话中的交付时间与会后速记不一致',source:'customer',impact:'conflict'} as const;
  assert.throws(()=>ui.readChange('note',form(fields)),/普通备注/);
  const note=ui.readChange('note',form(fields),true);
  assert.deepEqual(note,{kind:'note',...fields} as const);
  const item=snapshot('none',[note]);
  assert.match(render('Guidance',{item,index:0}),/客户沟通 · 说法有冲突 · 客户电话/);
  assert.doesNotMatch(render('Guidance',{item,index:1}),/客户电话/);
  assert.deepEqual(ui.readChange('note',form({text:'尚待核实'})),{kind:'note',text:'尚待核实'});
 });

 await t.test('保存原目标与本地时间，拒绝含糊的取舍、回填和未来验收',()=>{
  const data=form({'0-title':'替换后的标题','0-obstacle':'permission','0-leadMinutes':'45','0-dueAt':ui.localTime(plan.dueAt),'0-windowAt':ui.localTime(plan.windowAt)});
  const edited=ui.readPlan(data,'0-',plan.title);
  assert.equal(edited.title,plan.title);assert.equal(edited.dueAt,plan.dueAt);assert.equal(edited.windowAt,plan.windowAt);
  data.set('0-windowAt',ui.localTime(plan.dueAt+60000));
  assert.throws(()=>ui.readPlan(data,'0-'),/不能晚于/);
  assert.throws(()=>ui.readChange('decide',form({})),/选择/);
  assert.throws(()=>ui.readChange('reconcile',form({text:'没有消息'})),/核实/);
  assert.throws(()=>ui.readChange('take',form({text:'还不确定'})),/接手/);
  assert.throws(()=>ui.readChange('accept',form({text:'签收',by:'财务',occurredAt:ui.localTime(Date.now()+86400000)})),/不能晚于/);
 });

 await t.test('回报后才能记录验收，已验收、未达和未核实允许纠正并优先打开未结目标',()=>{
  const report=ui.readChange('report',form({text:'主管已交报表'}));
  const waiting=snapshot('none',[report]);
  assert.match(render('OutcomeActions',{row:waiting.outcomes[0]}),/记录验收/);
  assert.match(render('ChangeForm',{kind:'accept',index:0}),/不代替正式验收/);
  const accepted=ui.readChange('accept',form({text:'本月正式版签收凭据',by:'财务',occurredAt:ui.localTime(Date.now()-86400000)}));
  const closed=['missed','unverified'].map(result=>ui.readChange('close',form({text:'客户回电记录',result})));
  for(const updates of [[report,accepted],[closed[0]],[closed[1]]]){
   const item=snapshot('none',updates);
   assert.doesNotMatch(render('Guidance',{item,index:0}),/请 AI 拟建议/);
   assert.match(render('OutcomeActions',{row:item.outcomes[0]}),/更正结果/);
   const selected:unknown[]=[];
   const list=ui.FollowupListView({list:{ok:true,items:[item]},select:(s:unknown)=>selected.push(s)});
   list.props.children[1][0].props.onClick();
   assert.deepEqual(selected,[{messageId:anchor.messageId,index:1}]);
  }
 });
});
