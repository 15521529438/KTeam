import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {dailyQuickReply,dispatchDailyReply} from '../src/service/assistant-daily-replies.js';
import {applyDailyCardUpdates,completedAttentionLabel,completedReminderPreview,type DailyCardAttentionItem} from '../src/protocol/assistant-daily-card.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {invitationContext} from '../src/service/assistant-calendar-context.js';
import {yzjRecentGroupsId} from '../src/protocol/assistant-daily-types.js';
import {dailyTimes,defaultDaily,type DailyItem,type DailySource} from '../src/protocol/assistant-daily.js';
import {TeamStore} from '../src/service/team-store.js';
import type {BriefDelivery} from '../src/service/assistant-daily-delivery.js';

const mail:DailySource={kind:'mail',id:'synthetic-mail',label:'fixture@example.test',account:'synthetic-mail',revision:'1'};
const at='2026-11-23T07:10:00Z';
test('confirmed replies and manual reviews resolve only their own attention rows',()=>{
 const row=(id:string):DailyCardAttentionItem=>({id,label:'待回复',title:'测试联系人',detail:'',next:[],urgent:false,
  state:{handled:false,revision:0},reply:{key:id,itemId:id,version:'1',recipient:'测试联系人',choices:['收到。']}});
 const brief={title:'晚报',agenda:[],notes:[],coverage:[],attention:['one','two','three'].map(row)};
 const messages=[{assistantDailyCard:{artifactId:'first',content:'',brief}},{assistantDailyCard:{artifactId:'second',content:'',brief}}];
 const first=applyDailyCardUpdates(messages,{replyReceipts:{one:{status:'sent',text:'周五见。'},two:{status:'unconfirmed',text:'收到。'}},
  attentionStates:{three:{handled:true,revision:1}}});
 for(const message of first)assert.deepEqual(message.assistantDailyCard.brief.attention.map(completedAttentionLabel),['已回复',undefined,'已处理']);
 const undone=applyDailyCardUpdates(first,{attentionStates:{three:{handled:false,revision:2}}});
 assert.deepEqual(undone[0]!.assistantDailyCard.brief.attention.map(completedAttentionLabel),['已回复',undefined,undefined]);
 assert.equal(applyDailyCardUpdates(undone,{attentionStates:{three:{handled:true,revision:1}},replyReceipts:{one:{status:'unconfirmed',text:'周五见。'}}}),undone);
});

test('collapsed reminders pair a published message excerpt only with its own confirmed wording',()=>{
 const first:DailyCardAttentionItem={id:'one',title:'测试甲',detail:'材料 · 附件 · 版本三',label:'待回复',next:[],urgent:false,state:{handled:true,revision:1}};
 const second:DailyCardAttentionItem={...first,id:'two',title:'测试乙',expandable:true,detail:'云之家单聊 · 12/8 20:24 · 周五可以评审吗？',
  reply:{itemId:'two',key:'two',version:'1',recipient:'测试乙',choices:['草拟中的建议'],receipt:{status:'sent',text:'可以。\\n下午见。'}}};
 assert.deepEqual(completedReminderPreview([first]),{contact:first.title,message:first.detail,reply:undefined});
 assert.deepEqual(completedReminderPreview([first,second]),{contact:second.title,message:'周五可以评审吗？…',reply:'可以。\\n下午见。'});
 const uncertain={...second,reply:{...second.reply!,receipt:{status:'unconfirmed' as const,text:'未核实'}}};
 assert.equal(completedReminderPreview([uncertain])?.reply,undefined);
 assert.equal(completedReminderPreview([]),undefined);
});

test('an abbreviated invitation excludes only an unambiguous calendar match',()=>{
 const source:DailySource={kind:'yzj-calendar',id:'calendar',label:'样例日历',account:'fixture',revision:'1'};
 const start=Date.parse('2026-12-01T06:30:00Z'),end=Date.parse('2026-12-01T08:00:00Z');
 const title='技术与产品评审委员会例会';
 const attention={kind:'invitation' as const,group:title,text:'12月1日 14:30–16:00，邀请你参加。',at:start-86400000};
 const item={source,id:'meeting',title:'华星'+title,detail:'',observedAt:start-1000,urgent:false,deadline:start,calendarEnd:end,calendarBusy:true};
 const check=(items:DailyItem[])=>invitationContext(attention,'2026-12-01',items,false,'Asia/Shanghai').observation;
 assert.match(check([item]),/这场会议已在日程中/);
 const other={...item,id:'other',title:'项目审计会议'};
 const conflict=check([item,other]);
 assert.match(conflict,/与「项目审计会议」时间冲突/);
 assert.doesNotMatch(conflict,/华星/);
 assert.match(check([item,{...other,title:'云峰'+title}]),/华星.*云峰.*时间冲突/);
 assert.match(check([{...item,calendarEnd:end+60000}]),/时间冲突/);
});

test('calendar reminders recover before a meeting, honor source consent and suppress ambiguous replays',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-meeting-reminder-'));
 const store=new TeamStore(root),roomId='assistant-room';
 const source:DailySource={kind:'yzj-calendar',id:'calendar',label:'样例日历',account:'fixture',revision:'1'};
 const start=Date.parse('2026-11-30T14:00:00Z'),minute=60000;
 let now=start-16*minute,available=true,allowed=true;
 const notices:{body:string;deadline:number}[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('UTC'),sources:[source],middayUrgentOnly:true}});
 const create=()=>new AssistantDaily(store,{
  catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>allowed,
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
  scan:async()=>{
   if(!available)throw Error('calendar unavailable');
   const meeting={source,id:'meeting',title:'样例产品周会',detail:'私有备注',observedAt:now,urgent:false,
    deadline:start,calendarEnd:start+30*minute,calendarBusy:true};
   return {partial:false,items:[meeting,{...meeting,id:'duplicate'},
    {...meeting,id:'free',title:'空闲日程',calendarBusy:false},
    {...meeting,id:'past',title:'已开始会议',deadline:start-20*minute}]};
  },
 },()=>roomId,()=>now,async()=>{},async notice=>{
  await notice.guard();
  assert.equal(notice.kind,'meeting-reminder');
  notices.push({body:notice.body,deadline:notice.deadline});
  throw Error('delivery receipt lost');
 });
 let daily=create();
 try{
  await daily.refresh();
  now=start-14*minute;
  allowed=false;
  await daily.refresh();
  allowed=true;
  available=false;
  await daily.refresh();
  assert.equal(notices.length,0);
  available=true;
  now=start-9*minute;
  await daily.refresh();
  assert.equal(notices.length,1);
  assert.equal(notices[0]!.deadline,start);
  assert.match(notices[0]!.body,/会议即将开始.*14:00.*14:30.*样例产品周会/s);
  assert.doesNotMatch(notices[0]!.body,/私有备注|空闲日程|已开始会议/);
  await daily.close();
  daily=create();
  await daily.refresh();
  assert.equal(notices.length,1);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('a confirmed watch reviews the requested day, excludes a conflicting cancellation, and records a current choice once',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-due-watch-'));
 let store=new TeamStore(root),now=Date.parse('2026-11-26T13:45:00Z'),available=true,shift=0,loseReceipt=false;
 const room='assistant-room',day='2026-11-27';
 const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'验收日历',account:'fixture',revision:'1'};
 const messages:DailySource={...calendar,kind:'yzj-message',id:yzjRecentGroupsId,label:'验收群'};
 const first='演示周例会',second='演示路线图评审';
 const noticeAt=Date.parse('2026-11-26T10:21:00Z');
 const cancellation:DailyItem={id:'cancellation',source:messages,title:'日程变更',detail:'原通知',urgent:false,observedAt:noticeAt,
  messageAttention:{kind:'schedule',group:'演示群',at:noticeAt,text:'原定明天上午11点的演示周例会因时间冲突取消一期，下周五继续。'}};
 const sends:{kind?:string;body:string}[]=[];
 const scanDays:string[]=[];
 store.configure({roomId:room,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('Asia/Shanghai'),schedule:{morning:null,midday:null,evening:null},sources:[calendar,messages]}});
 const event=(title:string,id:string,at:number):DailyItem=>({id,source:calendar,title,detail:'时段',observedAt:now,urgent:false,deadline:at,calendarEnd:at+3600000});
 const create=()=>new AssistantDaily(store,{
  catalog:async()=>({sources:[calendar,messages],yzjAvailable:true}),current:async source=>source.kind!=='yzj-calendar'||available,
  scan:async(source,_from,_now,_zone,_signal,_previous,calendarDay)=>{
   if(source.kind==='yzj-message')return {items:[cancellation],partial:false};
   if(!calendarDay)return {items:[],partial:false};
   scanDays.push(calendarDay);
   return {items:[event(first,'first',Date.parse(day+'T03:00:00Z')),event(second,'second',Date.parse(day+'T06:00:00Z')+shift)],partial:false};
  },original:async()=>({url:undefined}),newsSource:async()=>assert.fail('no news'),
 },()=>room,()=>now,async()=>{},async value=>{
  await value.guard();sends.push({kind:value.kind,body:value.body});
  if(loseReceipt)throw Error('transport reply lost');
  return 'watch-message';
 });
 let daily=create();
 try{
  const tool=daily.tools(room,'request',async()=>{}).find(tool=>tool.definition.name==='propose_assistant_watch')!;
  const proposed=JSON.parse(await tool.execute({title:'明天的会议',condition:'核对是否仍在日历',delayMinutes:15,calendar:{day,titles:[first,second]}}));
  assert.equal(proposed.awaitingConfirmation,true);
  await daily.refresh();
  assert.equal((await daily.watches.view()).items.length,0);
  assert.equal(sends.length,0);
  await daily.watches.change({action:'confirm-draft',id:proposed.id});
  await daily.watches.change({action:'confirm-draft',id:proposed.id});
  const saved=(await daily.watches.view()).items;
  assert.equal(saved.length,1);
  const olderClientEdit=await daily.watches.change({action:'edit',id:proposed.id,expectedRevision:saved[0]!.revision,draft:{
   title:'明天的会议',condition:'核对是否仍在日历',kind:'waiting',checkAt:saved[0]!.checkAt,stopAt:saved[0]!.stopAt,
  }});
  assert.deepEqual(olderClientEdit.items[0]?.details?.calendar,{day,titles:[first,second]});
  now+=15*60000;
  await daily.refresh();
  assert.deepEqual(scanDays,[day]);
  assert.equal(sends[0]?.kind,'watch-notice');
  assert.match(sends[0]!.body,/演示周例会.*群通知提到取消/);
  assert.match(sends[0]!.body,/路线图评审.*14:00/);
  await daily.close();store.close();store=new TeamStore(root);daily=create();
  await daily.refresh();
  assert.equal(sends.length,1);
  const prompt=daily.planView().watchPrompts[0]!;
  assert.deepEqual(prompt.verifiedTitles,[second]);
  const choice={action:'decide',id:prompt.id,expectedRevision:prompt.revision,choice:'online'};
  shift=60000;
  await assert.rejects(daily.watches.change(choice),/watch_changed/);
  shift=0;available=false;
  await assert.rejects(daily.watches.change(choice),/watch_changed/);
  available=true;
  const done=await daily.watches.change(choice);
  assert.deepEqual(done.items[0]?.decision,{choice:'online',at:now,titles:[second]});
  assert.deepEqual(await daily.watches.change(choice),done);
  assert.equal(daily.planView().watchPrompts.length,0);
  await assert.rejects(daily.watches.change({...choice,choice:'decline'}),/watch_changed/);
  const nextId='0815bf46-846c-48a4-abb4-67cea1eb0837';
  await daily.watches.change({action:'create',id:nextId,draft:{title:'再核对下午会议',condition:'核对是否仍在日历',kind:'waiting',checkAt:now,stopAt:now+3600000,calendar:{day,titles:[second]}}});
  loseReceipt=true;
  await daily.refresh();
  assert.equal(sends.length,2);
  await daily.close();store.close();store=new TeamStore(root);daily=create();
  await daily.refresh();
  assert.equal(sends.length,2);
  assert.equal(daily.planView().watchPrompts.find(prompt=>prompt.id===nextId)?.verifiedTitles,undefined);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});test('confirmed Yunzhijia sign-out sends one private reconnect reminder until login recovers',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-daily-login-notice-'));
 const store=new TeamStore(root),roomId='assistant-room';
 const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'云之家日程',account:'fixture',revision:'1'};
 const messages:DailySource={...calendar,kind:'yzj-message',id:yzjRecentGroupsId,label:'云之家消息'};
 let login:'required'|'unknown'|'valid'='unknown',loseReceipt=false;
 const notices:{id:string;roomId:string;body:string}[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,config:{...defaultDaily('UTC'),sources:[calendar,messages]},changedAt:Date.parse(at),skips:[]});
 const create=()=>new AssistantDaily(store,{
  catalog:async()=>({sources:[calendar,messages],yzjAvailable:true}),current:async()=>login==='valid',
  checkYzjSources:async sources=>({sources,login}),scan:async()=>({items:[],partial:false}),
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
 },()=>roomId,()=>Date.parse(at),async()=>{},async notice=>{
  await notice.guard();
  assert.equal(notice.kind,'connector-notice');
  notices.push({id:notice.id,roomId:notice.roomId,body:notice.body});
  if(loseReceipt)throw Error('delivery receipt lost');
  return 'fixture-message';
 });
 let daily=create();
 try{
  await daily.refresh();
  assert.equal(daily.planView().yzjNeedsLogin,false);
  assert.equal(notices.length,0);
  login='required';
  await daily.refresh();
  assert.equal(notices.length,1);
  assert.equal(notices[0]?.roomId,roomId);
  assert.match(notices[0]!.body,/云之家需要重新登录.*设置 → 连接器 → 企业连接器 → 云之家/s);
  assert.equal(daily.planView().yzjNeedsLogin,true);
  await daily.close();
  daily=create();
  await daily.refresh();
  login='unknown';
  await daily.refresh();
  assert.equal(notices.length,1);
  assert.equal(daily.planView().yzjNeedsLogin,true);
  login='valid';
  await daily.refresh();
  assert.equal(daily.planView().yzjNeedsLogin,false);
  login='required';
  loseReceipt=true;
  await daily.refresh();
  assert.equal(notices.length,2);
  assert.notEqual(notices[0]?.id,notices[1]?.id);
  await daily.close();
  daily=create();
  await daily.refresh();
  assert.equal(notices.length,2);
  assert.equal(daily.planView().yzjNeedsLogin,true);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});
test('planning does not read content before confirmation and duplicate receipts do not apply twice',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-daily-plan-'));
 let store=new TeamStore(root),now=Date.parse(at),active=true,reads=0;
 const source={
  catalog:async()=>({sources:[mail],yzjAvailable:false}),
  current:async()=>active,
  newsSource:async()=>{throw Error('unexpected');},
  scan:async():Promise<{items:DailyItem[];partial:boolean}>=>{reads++;return {items:[{id:'m1',source:mail,title:'练习邮件',detail:'fixture',urgent:false,observedAt:now,originalId:'m1'}],partial:false};},
  original:async()=>({url:'https://example.test/fixture'}),
 };
 process.env.TZ='UTC';
 store.configure({roomId:'assistant-room',kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:50,dailyCalls:50,revision:0},0);
 let service=new AssistantDaily(store,source,()=> 'assistant-room',()=>now);
 try {
  await service.refresh();assert.equal(reads,0);
  const options=service.tools('assistant-room','origin',async()=>{});
  assert.equal(service.tools('other','origin',async()=>{}).length,0);
  const created=JSON.parse(await options[1]!.execute({schedule:{morning:'08:30'},sourceKinds:['mail']}));
  assert.equal(created.awaitingConfirmation,true);
  const draft=service.planView().draft!;
  assert.equal(JSON.parse(await options[2]!.execute({})).checked,false);
  await service.refresh();assert.equal(reads,0);
  await assert.rejects(service.confirm({id:draft.id,expectedRevision:0,sources:[{...mail,id:'forged'}]}),/daily_source_changed/);
  const input={id:draft.id,expectedRevision:0,sources:[mail]};
  assert.equal((await service.confirm(input)).appliedRevision,1);
  assert.equal((await service.confirm(input)).appliedRevision,1);
  assert.doesNotMatch(await options[0]!.execute({}),/fixture@example.test/);
  const check=service.tools('assistant-room','one-time',async()=>{})[2]!;
  const checks=await Promise.all([check.execute({}),check.execute({})]);
  assert.deepEqual(checks[0],checks[1]);
  assert.equal(JSON.parse(checks[0]).checked,true);
  assert.equal(service.planView().revision,1);
  now=Date.parse('2026-11-23T09:00:00Z');
  const today=await service.refresh();
  assert.equal(today.items[0]?.title,'练习邮件');assert.equal(today.briefs[0]?.slot,'morning');
  assert.equal((await service.snooze({id:'m1'})).items.length,0);
  assert.equal((await service.original({id:'m1'})).url,'https://example.test/fixture');
  await service.close();store.close();store=new TeamStore(root);
  service=new AssistantDaily(store,source,()=> 'assistant-room',()=>now);
  assert.equal((await service.refresh()).briefs.length,1);
  active=false;
  assert.equal((await service.view()).items.length,0);
  assert.equal((await service.view()).briefs[0]?.items.length,0);
  await assert.rejects(service.original({id:'m1'}),/daily_source_unavailable/);
  const beforePreset=reads;
  const preset=await service.choosePreset({preset:'three',expectedRevision:1,expectedDraftId:null});
  assert.equal(preset.revision,1);
  assert.equal(preset.config?.middayUrgentOnly,false);
  assert.equal(preset.draft?.config.middayUrgentOnly,true);
  assert.deepEqual(preset.draft?.config.sources,[mail]);
  assert.equal(reads,beforePreset);
  const stale=service.propose({skipToday:'evening'},'older');
  const paused=service.propose({paused:true,removeSourceKinds:['mail']},'pause');
  assert.deepEqual(paused.config.sources,[]);
  await assert.rejects(service.confirm({id:stale.id,expectedRevision:1,sources:[]}),/daily_plan_changed/);
  await service.confirm({id:paused.id,expectedRevision:1,sources:[]});
  const before=reads;
  await service.refresh();assert.equal(reads,before);
 }finally{await service.close();store.close();delete process.env.TZ;rmSync(root,{recursive:true,force:true});}
});

test('brief timing uses the selected timezone, skips non-working days and preserves independent slots',()=>{
 const plan=defaultDaily('Asia/Shanghai');
 const rows=dailyTimes(plan,Date.parse('2026-11-23T04:01:00Z'));
 assert.deepEqual(rows.map(row=>row.due==null?null:new Date(row.due).toISOString()),['2026-11-23T00:30:00.000Z','2026-11-23T04:00:00.000Z',null]);
 assert.ok(dailyTimes(plan,Date.parse('2026-11-22T08:00:00Z')).every(row=>row.due===undefined));
});

test('scheduled briefs are queued once for fresh nonempty runs and never replay an uncertain delivery',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-daily-delivery-'));
 const store=new TeamStore(root);
 const roomId='assistant-room';
 let now=Date.parse('2026-11-23T08:29:30Z');
 const makeItem=():DailyItem=>({id:'fixture-mail',title:'Private fixture subject',detail:'Private fixture body',observedAt:now,source:mail,urgent:true});
 let collected:DailyItem[]=[];
 let deliveryUnknown=false;
 const sent:string[]=[];
 const sources={
  catalog:async()=>({sources:[mail],yzjAvailable:false}),current:async()=>true,
  scan:async()=>({items:collected,partial:false}),newsSource:async()=>assert.fail('not a news plan'),original:async()=>({url:undefined}),
 };
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 const create=()=>new AssistantDaily(store,sources,()=>roomId,()=>now,async()=>{},async input=>{
  await input.guard();
  assert.equal(input.roomId,roomId);
  assert.match(input.card?.content??'',/Private fixture subject/);
  assert.doesNotMatch(input.card?.content??'',/Private fixture body|fixture@example/);
  sent.push(input.body);
  if(deliveryUnknown)throw Error('simulated lost receipt');
  return 'fixture-message';
 });
 let daily=create();
 try{
  const config={...defaultDaily('UTC'),schedule:{morning:'08:30',midday:'12:00',evening:'18:00'},sources:[mail]};
  store.setState('assistant-daily-plan',{revision:1,config,changedAt:now,skips:[]});
  now=Date.parse('2026-11-23T08:30:20Z');
  const empty=await daily.refresh();
  assert.equal(empty.briefs.length,1);
  assert.deepEqual(sent,[]);
  collected=[makeItem()];
  now=Date.parse('2026-11-23T12:00:15Z');
  const pushed=await daily.refresh();
  assert.equal(pushed.briefs[0]?.delivery,'sent');
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/午报.*待阅邮件.*Private fixture subject/s);
  assert.doesNotMatch(sent[0]!,/Private fixture body|fixture@example/);
  await daily.refresh();
  assert.equal(sent.length,1);
  deliveryUnknown=true;
  collected=[{...makeItem(),id:'another-mail'}];
  now=Date.parse('2026-11-23T18:03:00Z');
  assert.equal((await daily.refresh()).briefs[0]?.delivery,'unconfirmed');
  assert.equal(sent.length,2);
  await daily.close();
  daily=create();
  await daily.refresh();
  assert.equal(sent.length,2);
  now=Date.parse('2026-11-24T09:10:00Z');
  const late=await daily.refresh();
  assert.equal(late.briefs[0]?.slot,'morning');
  assert.equal(sent.length,2);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

for(const recoveredAt of ['09:00:00','09:30:01'])test('a failed scheduled brief rechecks its source after restart at '+recoveredAt,async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-daily-recovery-'));
 const store=new TeamStore(root),roomId='assistant-room';
 const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'云之家日程和会议',account:'fixture',revision:'1'};
 let now=Date.parse('2026-11-25T08:29:00Z'),available=false,scans=0;
 const sent:string[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,config:{...defaultDaily('UTC'),sources:[calendar]},changedAt:now,skips:[]});
 const create=()=>new AssistantDaily(store,{
  catalog:async()=>({sources:[calendar],yzjAvailable:true}),current:async()=>true,
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
  scan:async()=>{
   scans++;
   if(!available)throw Error('fixture connection unavailable');
   return {partial:false,items:[{id:'calendar-fixture',source:calendar,title:'日历核验会议',detail:'10:00—10:30',observedAt:now,urgent:false,deadline:Date.parse('2026-11-25T10:00:00Z')}]};
  },
 },()=>roomId,()=>now,async()=>{},async input=>{await input.guard();sent.push(input.body);return 'fixture-message';});
 let daily=create();
 try{
  now=Date.parse('2026-11-25T08:30:30Z');
  await daily['run'](false);
  assert.equal((await daily.view()).briefs[0]?.coverage[0]?.state,'unavailable');
  assert.equal(scans,1);
  assert.deepEqual(sent,[]);
  await daily.close();
  daily=create();
  now+=60*1000;
  await daily['run'](false);
  assert.equal(scans,1);
  available=true;
  now=Date.parse('2026-11-25T'+recoveredAt+'Z');
  await daily['run'](false);
  const recovered=recoveredAt==='09:00:00';
  assert.equal((await daily.view()).briefs[0]?.delivery,recovered?'sent':undefined);
  assert.equal(sent.length,recovered?1:0);
  if(recovered)assert.match(sent[0]!,/早报.*日历核验会议/s);
  await daily.refresh();
  assert.equal(sent.length,recovered?1:0);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('recent groups refresh every fifteen minutes and count-only snapshots stay silent',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-group-cadence-'));
 const store=new TeamStore(root);
 const roomId='assistant-room';
 let now=Date.parse('2026-11-23T08:19:00Z'),scans=0,sends=0;
 const source:DailySource={kind:'yzj-message',id:yzjRecentGroupsId,label:'最近 30 个群',account:'fixture',revision:'1'};
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('UTC'),sources:[source]}});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>true,newsSource:async()=>assert.fail('not a news plan'),
  original:async()=>({url:undefined}),scan:async(_source,_from,_now,_zone,_signal,previous)=>{
   scans++;
   if(scans===2)assert.equal(previous?.cursors['fixture']?.lastId,'msg-fixture');
   return {items:[{id:'fixture-group',source,title:'待查看',detail:'两项',observedAt:Date.parse('2026-11-23T08:00:00Z'),urgent:true}],partial:true,recentCursors:{fixture:{lastId:'msg-fixture',itemId:'fixture-group'}}};
  },
 },()=>roomId,()=>now,async()=>{},async()=>{sends++;return 'brief-message';});
 try{
  await daily['run'](false);
  now=Date.parse('2026-11-23T08:30:00Z');
  await daily['run'](false);
  assert.equal(scans,1);
  assert.equal(sends,0);
  now=Date.parse('2026-11-23T08:33:59Z');
  await daily['run'](false);
  assert.equal(scans,1);
  now=Date.parse('2026-11-23T08:34:00Z');
  await daily['run'](false);
  assert.equal(scans,2);
  assert.equal(sends,0);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('mail checks hourly, while a brief can use the latest check without reading the inbox again',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-mail-cadence-'));
 const store=new TeamStore(root);
 const roomId='assistant-room';
 const start=Date.parse('2026-11-23T08:10:00Z');
 let now=start,reads=0,connected=true;
 const sent:string[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:start,skips:[],config:{...defaultDaily('UTC'),sources:[mail]}});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[mail],yzjAvailable:false}),current:async()=>connected,newsSource:async()=>assert.fail('not a news plan'),
  original:async()=>({url:undefined}),scan:async()=>{
   reads++;
   return {items:[{id:'mail-'+reads,source:mail,title:'待阅邮件',detail:'测试邮箱',observedAt:now,urgent:false}],partial:false};
  },
 },()=>roomId,()=>now,async()=>{},async input=>{sent.push(input.body);return 'brief-message';});
 try{
  await daily['run'](false);
  now=start+20*60000;
  await daily['run'](false);
  assert.equal(reads,1);
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/邮件/);
  now=start+60*60000-1;
  await daily['run'](false);
  assert.equal(reads,1);
  now+=1;
  await daily['run'](false);
  assert.equal(reads,2);
  await daily.refresh();
  assert.equal(reads,3);
  connected=false;
  now+=60*60000;
  await daily['run'](false);
  assert.equal(reads,3);
  assert.equal((await daily.view()).items.length,0);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('fresh group messages are posted between briefs and an unknown delivery stays deduplicated across restarts',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-live-message-notice-'));
 const store=new TeamStore(root);
 const roomId='assistant-room',start=Date.parse('2026-11-23T16:00:00Z');
 const source:DailySource={kind:'yzj-message',id:yzjRecentGroupsId,label:'最近的群',account:'fixture',revision:'1'};
 let now=start,current=true,attempts=0,unknown=false;
 let item:DailyItem={id:'fresh-first',source,title:'private title',detail:'private content',observedAt:start-60000,urgent:false,messageAttention:{kind:'decision',group:'验收群',text:'请确认验收事项',at:start-60000}};
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:start,skips:[],config:{...defaultDaily('UTC'),sources:[source]}});
 const service=()=>new AssistantDaily(store,{
  catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>current,newsSource:async()=>assert.fail('not a news plan'),
  original:async()=>({url:undefined}),scan:async()=>({items:[item],partial:true}),
 },()=>roomId,()=>now,async()=>{},async input=>{
  attempts++;
  await input.guard();
  assert.equal(input.kind,'message-notice');
  assert.equal(input.roomId,roomId);
  assert.match(input.body,/消息里需要关注的事项/);
  assert.match(input.body,/验收群/);
  assert.match(input.body,/请确认验收事项/);
  assert.doesNotMatch(input.body,/private (title|content)/);
  assert.match(input.card?.content??'',/验收群.*请确认验收事项.*可选回复/s);
  assert.doesNotMatch(input.card?.content??'',/private (title|content)/);
  if(unknown)throw new Error('unknown delivery');
  return 'message-1';
 });
 let daily=service();
 try{
  await daily['run'](false);
  assert.equal(attempts,1);
  await daily.refresh();
  assert.equal(attempts,1);
  now+=15*60000;
  item={...item,id:'fresh-second',observedAt:now,messageAttention:{...item.messageAttention!,at:now}};
  unknown=true;
  await daily['run'](false);
  assert.equal(attempts,2);
  await daily.close();
  daily=service();
  await daily.refresh();
  assert.equal(attempts,2);
  item={...item,id:'noise',messageAttention:undefined};
  await daily.refresh();
  assert.equal(attempts,2);
  current=false;
  item={...item,id:'revoked-item',messageAttention:{kind:'decision',group:'验收群',text:'请确认测试结果',at:now}};
  await daily.refresh();
  assert.equal(attempts,2);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('an actionable schedule notice checks the consented calendar before posting its finding',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-calendar-notice-'));
 const store=new TeamStore(root);
 const roomId='assistant-room',now=Date.parse('2026-11-23T08:00:00Z');
 const message:DailySource={kind:'yzj-message',id:yzjRecentGroupsId,label:'最近的群',account:'fixture',revision:'1'};
 const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'日历',account:'fixture',revision:'1'};
 let deliveries=0;
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('UTC'),sources:[message,calendar]}});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[message,calendar],yzjAvailable:true}),current:async()=>true,
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
  scan:async(source,_from,_now,_timeZone,_signal,_recent,date)=>{
   const base={id:'sample',title:'样例例会',detail:'',observedAt:now-1000,urgent:false,source};
   if(source.kind==='yzj-message')return {partial:true,items:[{...base,messageAttention:{kind:'schedule',group:'样例组',text:'明天的样例例会取消',at:now-1000}}]};
   if(date===undefined)return {partial:false,items:[]};
   assert.equal(date,'2026-11-24');
   return {partial:true,items:[{...base,detail:'11/24 09:00–10:00'}]};
  },
 },()=>roomId,()=>now,async()=>{},async input=>{
  await input.guard();
  deliveries++;
  assert.match(input.body,/已核对 2026-11-24 的日历，当前仍列有「样例例会 · 11\/24 09:00–10:00」/);
  assert.match(input.body,/工作助手或其他日历的安排可能遗漏/);
  assert.match(input.card?.content??'',/工作助手或其他日历的安排可能遗漏/);
  assert.doesNotMatch(input.body,/我可以/);
  return 'calendar-notice';
 });
 try{await daily.refresh();assert.equal(deliveries,1);}
 finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('the scheduled brief sends actionable message details once without a second live notification',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-content-brief-'));
 const store=new TeamStore(root);
 const roomId='assistant-room';
 const start=Date.parse('2026-11-23T17:59:00Z');
 let now=start,current=true;
 const source:DailySource={kind:'yzj-message',id:yzjRecentGroupsId,label:'最近 30 个群',account:'fixture',revision:'1'};
 const notice={kind:'decision' as const,group:'样例验收群',text:'请确认收到，下周一前提交验收材料。',at:start};
 const base={source,title:'仅在详情页保留',detail:'正文不可出现在简报',observedAt:start,urgent:false};
 const noise=Array.from({length:36},(_,i)=>({...base,id:'noise-'+i,observedAt:start+1000}));
 const sent:string[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:start,skips:[],config:{...defaultDaily('UTC'),sources:[source]}});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>current,newsSource:async()=>assert.fail('not a news plan'),
  original:async()=>({url:undefined}),scan:async()=>({items:[...noise,{...base,id:'useful',messageAttention:notice}],partial:true}),
 },()=>roomId,()=>now,async()=>{},async input=>{
  await input.guard();
  assert.equal(input.kind,undefined);
  current=false;
  await assert.rejects(input.guard(),/daily_source_changed/);
  current=true;
  await input.guard();
  sent.push(input.body);
  return 'brief-message';
 });
 try{
  now+=60000;
  const view=await daily.refresh();
  assert.equal(view.briefs[0]?.delivery,'sent');
  assert.equal(sent.length,1);
  assert.match(sent[0]!,/晚报.*需要确认 · 样例验收群.*下周一前提交验收材料.*回复草稿/s);
  assert.doesNotMatch(sent[0]!,/36 项|查看详情|正文不可出现在简报/);
  await daily.refresh();
  assert.equal(sent.length,1);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

const invitationDates=[
 {name:'deduplicates the same date and time',now:'2026-11-24T04:00:00Z',date:'2026-12-01',dateLabel:'12月1日',yearAndWeekday:'2026年 · 星期二',
  text:'12 月 1 日（周二）下午2:30 - 4:00 例会预通知，邀请你参加。会议时间 2026年12月1日14:30–16:00。'},
 {name:'infers the nearby future year',now:'2026-12-29T04:00:00Z',date:'2027-01-05',dateLabel:'1月5日',yearAndWeekday:'2027年 · 星期二',
  text:'1 月 5 日（周二）14:30–16:00 例会预通知，邀请你参加。'},
 {name:'honors an explicit year',now:'2026-12-29T04:00:00Z',date:'2027-01-05',dateLabel:'1月5日',yearAndWeekday:'2027年 · 星期二',
  text:'2027 年 1 月 5 日（周二）14:30–16:00 例会预通知，邀请你参加。'},
 {name:'asks when the weekday does not match',now:'2026-12-29T04:00:00Z',
  text:'1 月 5 日（周一）14:30–16:00 例会预通知，邀请你参加。'},
 {name:'asks when the closest year has passed',now:'2027-01-02T04:00:00Z',
  text:'12 月 29 日（周二）14:30–16:00 例会预通知，邀请你参加。'},
 {name:'asks when explicit years conflict',now:'2026-12-29T04:00:00Z',
  text:'2027 年 1 月 5 日或 2028 年 1 月 5 日 14:30–16:00 例会预通知，邀请你参加。'},
];
for(const scenario of invitationDates)test('meeting invitation '+scenario.name,async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-meeting-invitation-'));
 const store=new TeamStore(root);
 const roomId='assistant-room',now=Date.parse(scenario.now);
 const message:DailySource={kind:'yzj-message',id:yzjRecentGroupsId,label:'最近的群',account:'fixture',revision:'1'};
 const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'日历',account:'fixture',revision:'1'};
 const datesChecked:string[]=[];
 const sent:BriefDelivery[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now-60000,skips:[],config:{...defaultDaily('Asia/Shanghai'),sources:[message,calendar]}});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[message,calendar],yzjAvailable:true}),current:async()=>true,
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
  scan:async(source,_from,_now,_zone,_signal,_recent,date)=>{
   const base={source,id:'fixture',title:'已有架构评审',detail:'',observedAt:now-1000,urgent:false};
   if(source.kind==='yzj-message')return {partial:true,items:[{...base,urgent:true,messageAttention:{
    kind:'invitation',group:'样例例会',text:scenario.text,at:now-1000,
   }}]};
   if(!date)return {partial:false,items:[]};
   datesChecked.push(date);
   if(date!==scenario.date)return {partial:false,items:[]};
   return {partial:false,items:[{...base,deadline:Date.parse(date+'T06:00:00Z'),calendarEnd:Date.parse(date+'T08:00:00Z'),calendarBusy:true}]};
  },
 },()=>roomId,()=>now,async()=>{},async input=>{
  await input.guard();
  sent.push(input);
  return 'fixture-brief';
 });
 try{
  await daily.refresh();
  assert.deepEqual(datesChecked,scenario.date?[scenario.date]:[]);
  assert.equal(sent.length,1);
  const {body,card}=sent[0]!;
  assert.equal(card?.kind,'meeting-invitation');
  if(scenario.date){
   assert.ok(body.includes('已核对 '+scenario.date+' 日历，与「已有架构评审」时间冲突'));
   assert.match(body,/时间有冲突，协调后再确认/);
   assert.ok(scenario.dateLabel&&card.content.includes(scenario.dateLabel));
   assert.ok(scenario.yearAndWeekday&&card.content.includes(scenario.yearAndWeekday));
   assert.ok(card.calendarCheckDraft?.includes(scenario.date+' 14:30–16:00'));
   assert.equal(card.confirmMeetingDate,undefined);
  }else{
   assert.match(body,/请确认会议日期（含年份）/);
   assert.equal(card.confirmMeetingDate,true);
   assert.match(card.content,/日期待确认/);
   assert.match(card.calendarCheckDraft??'',/先向我确认.*含年份/);
   assert.doesNotMatch(card.calendarCheckDraft??'',/\d{4}-\d{2}-\d{2}/);
  }
  assert.doesNotMatch(body,/确认参加/);
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});


test('two published suggestions for the same incoming message share one durable send across cards',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-reply-claim-')),first=new TeamStore(root),second=new TeamStore(root);
 try{
  const at=Date.now(),source:DailySource={kind:'yzj-message',id:'recent-groups-30',account:'one',revision:'1',label:'近期群聊'};
  const item:DailyItem={source,id:'first-item',title:'项目组',detail:'请确认收到',urgent:true,observedAt:at,originalId:'incoming',
   messageAttention:{kind:'decision',group:'项目组',at,text:'请确认收到这份通知。'},replyTarget:{kind:'group',id:'source-group',name:'项目组'}};
  const suggest=(row:DailyItem)=>dailyQuickReply(row,text=>text,'UTC');
  assert.equal(suggest({...item,replyTarget:undefined}),undefined);
  assert.equal(suggest({...item,source:mail}),undefined);
  assert.equal(suggest({...item,replyTarget:{kind:'group',id:'--other',name:'项目组'}}),undefined);
  const reply=suggest(item)!,later=suggest({...item,id:'other-item',source:{...source,id:'source-group'}})!;
  assert.equal(reply.choices[0],'收到，谢谢通知。');
  assert.equal(reply.key,later.key);
  assert.notEqual(reply.key,suggest({...item,source:{...source,account:'two'}})?.key);
  let release!:()=>void,count=0;
  const started=dispatchDailyReply(first,'private-room',reply,{choice:0},async()=>{count++;await new Promise<void>(done=>{release=done});});
  const concurrent=await dispatchDailyReply(second,'private-room',later,{choice:1,editedText:'同一张原消息的另一条改写'},async()=>{count++;});
  assert.deepEqual(concurrent,{status:'unconfirmed',text:reply.choices[0]});
  release();
  assert.deepEqual(await started,{status:'sent',text:reply.choices[0]});
  assert.equal(count,1);
 }finally{first.close();second.close();rmSync(root,{recursive:true,force:true});}
});

test('an assistant evening reminder shows in routines and reads only the next morning from approved calendars',async()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-early-meetings-'));
 const store=new TeamStore(root),roomId='assistant-room';
 const source:DailySource={kind:'yzj-calendar',id:'calendar',label:'合成日历',account:'fixture',revision:'1'};
 const due=Date.parse('2026-12-13T12:00:00Z'); // Sunday 20:00 in Shanghai.
 let now=due-60000;
 const requestedDates:string[]=[],notices:BriefDelivery[]=[];
 store.configure({roomId,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:now-86400000,skips:[],config:{
  ...defaultDaily('Asia/Shanghai'),schedule:{morning:null,midday:null,evening:'20:00'},sources:[source],
 }});
 const daily=new AssistantDaily(store,{
  catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>true,original:async()=>({url:undefined}),
  newsSource:async()=>assert.fail('not a news plan'),
  scan:async(_source,_from,_at,_zone,_signal,_cursor,date)=>{
   if(!date)return {partial:false,items:[]};
   requestedDates.push(date);
   const meeting=(id:string,title:string,iso:string,calendarBusy=true)=>{
    const deadline=Date.parse(iso);
    return {source,id,title,detail:'私有备注',observedAt:now,urgent:false,deadline,calendarEnd:deadline+1800000,calendarBusy};
   };
   const morning=meeting('early','合成早会','2026-12-14T01:30:00Z');
   return {partial:false,items:[morning,{...morning,id:'duplicate'},
    meeting('late','正好十点','2026-12-14T02:00:00Z'),
    meeting('free','透明日程','2026-12-14T01:10:00Z',false),
    meeting('other-day','隔日早会','2026-12-15T01:00:00Z')]};
  },
 },()=>roomId,()=>now,async()=>{},async notice=>{
  await notice.guard();notices.push(notice);
  throw Error('ambiguous receipt');
 });
 try{
  const {draft}=await daily.choosePreset({preset:'early-meetings',expectedRevision:1,expectedDraftId:null});
  assert.equal(daily.routineSummary('other-room'),undefined);
  assert.equal(daily.routineSummary(roomId)?.pendingConfirmation,true);
  assert.equal(daily.routineSummary(roomId)?.slots.some(slot=>slot.id==='early-meetings'),false);
  await daily.confirm({id:draft!.id,expectedRevision:1,sources:[source]});
  assert.equal(daily.routineSummary(roomId)?.pendingConfirmation,false);
  assert.deepEqual(daily.routineSummary(roomId)?.slots.find(slot=>slot.id==='early-meetings'),{
   id:'early-meetings',label:'次日早会提醒（10:00 前）',time:'20:00',weekdays:[1,2,3,4,5,6,7],timeZone:'Asia/Shanghai',paused:false,
  });
  await daily.refresh();
  assert.equal(requestedDates.length,0);
  now=due+60000;
  await daily.refresh();
  await daily.refresh();
  assert.deepEqual(requestedDates,['2026-12-14']);
  assert.equal(notices.length,1);
  assert.match(notices[0]!.body,/明天 10:00 前的会议.*09:30 · 合成早会/s);
  assert.equal(notices[0]!.body.match(/合成早会/g)?.length,1);
  assert.doesNotMatch(notices[0]!.body,/正好十点|透明日程|隔日早会|私有备注/);
  assert.equal(store.operation('assistant-daily-early-meetings:'+roomId+':2026-12-14').status,'unconfirmed');
 }finally{await daily.close();store.close();rmSync(root,{recursive:true,force:true});}
});

test('reply suggestions do not infer a position from topic keywords',()=>{
 const at=Date.now(),source:DailySource={kind:'yzj-message',id:'direct',account:'one',revision:'1',label:'单聊'};
 const choices=(text:string)=>dailyQuickReply({source,id:'item',title:'联系人',detail:text,urgent:true,observedAt:at,originalId:'message',
  messageAttention:{kind:'reply',group:'联系人',at,text},replyTarget:{kind:'direct',id:'contact',name:'联系人'}},value=>value,'UTC')!.choices;
 const baseline=choices('这件事你怎么看？');
 for(const text of ['管培生试用期表现如何？预测下可以过试用期的不？','这个新人能留下来吗？','请问产品有试用版本了吗？我想申请试用。']){
  assert.deepEqual(choices(text),baseline);
 }
});
