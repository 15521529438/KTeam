import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {dailyAttentionHandled,dailyAttentionId,rememberAssistantDailyCard,setAssistantDailyAttention} from '../src/service/assistant-daily-card-receipts.js';
import {dailyBriefCard} from '../src/service/assistant-daily-delivery.js';
import {dailyQuickReply,dispatchDailyReply} from '../src/service/assistant-daily-replies.js';
import {prepareChat,publishOnce,ReminderRejected} from '../src/service/assistant-reminder-receipts.js';
import {TeamStore} from '../src/service/team-store.js';
import {defaultDaily,type DailyItem,type DailySource} from '../src/protocol/assistant-daily.js';
import type {DailySourceScan} from '../src/service/assistant-daily-sources.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import type {BriefDelivery} from '../src/service/assistant-daily-delivery.js';

const minute=60000,day=24*60*minute;
const start=Date.parse('2026-12-14T09:30:00+08:00'),room='private';
const calendar:DailySource={kind:'yzj-calendar',id:'calendar',label:'日历',account:'test',revision:'1'};
const messages:DailySource={...calendar,kind:'yzj-message',id:'recent-groups-30',label:'近期群'};
const meeting=(originalId:string,at=start):DailyItem=>({id:originalId+at,originalId,source:calendar,
 title:'青禾设计例会',detail:'仅限来源页面查看',observedAt:at-20*minute,urgent:false,deadline:at,calendarEnd:at+60*minute,calendarBusy:true});
const notice=(text:string,at=start-180*minute,id='change'):DailyItem=>({
 id,source:messages,title:'群聊',detail:'',observedAt:at,urgent:false,originalMessage:{groupId:'group',messageId:id,truncated:false},
 messageAttention:{at,text,kind:'schedule',group:'青禾设计例会'},
});

function fixture(t:TestContext,sources=[calendar],morning:string|null=null){
 const home=privateTempDir(join(tmpdir(),'kteam-review-')),store=new TeamStore(home);
 const out:BriefDelivery[]=[],reads:string[]=[];
 const state={
  now:start-15*minute,agenda:{items:[meeting('old')],partial:true} as DailySourceScan,
  chat:{items:[],partial:true} as DailySourceScan,revoked:'',before:undefined as undefined|(()=>void),
 };
 store.configure({roomId:room,kind:'assistant',goal:'',mode:'auto',paused:false,quiet:false,maxRuns:5,dailyCalls:5,revision:0},0);
 store.setState('assistant-daily-plan',{revision:1,changedAt:state.now-day,skips:[],config:{
  ...defaultDaily('Asia/Shanghai'),schedule:{morning,midday:null,evening:null},sources,
 }});
 const create=()=>new AssistantDaily(store,{
  catalog:async()=>({sources,yzjAvailable:true}),current:async source=>state.revoked!==source.id,
  original:async()=>({url:undefined}),newsSource:async()=>assert.fail('unexpected read'),
  scan:async source=>{reads.push(source.id);return source.kind==='yzj-calendar'?state.agenda:state.chat;},
 },()=>room,()=>state.now,async()=>{},async input=>{
  state.before?.();
  await input.guard();
  out.push(input);
  return 'delivered-'+out.length;
 });
 let service=create();
 t.after(async()=>{await service.close();store.close();rmSync(home,{recursive:true,force:true});});
 return {state,store,out,reads,run:()=>service['run'](false),refresh:()=>service.refresh(),restart:async()=>{await service.close();service=create();}};
}

test('01 – cancellation with a separate replacement and a new recurrence needs no message or model',async t=>{
 const {state,store,out,refresh,restart}=fixture(t);
 state.agenda={partial:true,items:[],cancelled:[{id:'old',start}]};
 await refresh();
 assert.equal(out.length,0);
 assert.equal(store.state<any[]>('assistant-reminder-decisions')?.[0].reason,'withdrawn');
 assert.equal(store.state('assistant-daily-meeting-reminders'),null);
 for(const [id,at] of [['new',start+3*day-30*minute],['old',start+7*day]] as const){
  state.now=at-15*minute;
  state.agenda={partial:true,items:[meeting(id,at)]};
  await refresh();
  await restart();
  await refresh();
 }
 assert.deepEqual(out.map(row=>row.deadline),[start+3*day-30*minute,start+7*day]);
 assert.match(out[0]!.body,/会议即将开始.*09:00/s);
 assert.match(out[1]!.body,/会议即将开始.*09:30/s);
});

test('02 – a suggestion and a hidden or ambiguous change cannot cancel an active occurrence',async t=>{
 for(const caseName of ['suggestion','revoked','ambiguous']){
  const {state,out,refresh}=fixture(t,[calendar,messages]);
  state.chat.context=[notice(caseName==='suggestion'?'建议改到周四17号上午9点到10点？':'改到周四17号上午9点到10点。')];
  if(caseName==='revoked')state.revoked=messages.id;
  if(caseName==='ambiguous')state.agenda.items.push(meeting('other'));
  await refresh();
  assert.equal(out.length,caseName==='ambiguous'?2:1);
  for(const entry of out)assert.match(entry.body,/会议即将开始/);
 }
});

test('the same reminder window has one verification, even when the brief and the alarm are due together',async t=>{
 const {state,out,store,refresh,restart}=fixture(t,[calendar,messages],'09:15');
 state.chat.context=[notice('大家好，例会改到周四17号上午9点到10点。')];
 await refresh();
 await restart();
 await refresh();
 assert.equal(out.length,1);
 assert.match(out[0]!.body,/会议安排待核实.*09:30.*改期通知/s);
 assert.doesNotMatch(out[0]!.body,/即将开始|请参会|仅限来源/);
 assert.equal(out[0]!.card,undefined);
 const decisions=store.state<any[]>('assistant-reminder-decisions')!;
 assert.equal(decisions[0].reason,'conflict');
 assert.equal(decisions[0].evidence.length,2);
 assert.doesNotMatch(JSON.stringify(decisions),/青禾|例会|改到/);
});

test('08 – a queued reminder that loses a dependency before chat is unsent and re-evaluates from remaining consent',async t=>{
 const {state,out,store,refresh,restart}=fixture(t,[calendar,messages]);
 state.chat.context=[notice('例会改到周四17号上午9点到10点。')];
 state.before=()=>{state.revoked=messages.id;};
 await refresh();
 assert.equal(out.length,0);
 assert.equal(store.state<any[]>('assistant-reminder-results')![0].status,'unsent');
 await restart();
 await refresh();
 assert.equal(out.length,1);
 assert.match(out[0]!.body,/即将开始/);
 assert.doesNotMatch(out[0]!.body,/改期|核实/);
});

test('08 – a replaced source revision invalidates a queued body even if the plan number is unchanged',async t=>{
 const {state,store,refresh,out}=fixture(t);
 state.before=()=>{
  const plan=store.state<any>('assistant-daily-plan');
  store.setState('assistant-daily-plan',{...plan,config:{...plan.config,sources:[{...calendar,revision:'2'}]}});
 };
 await refresh();
 assert.deepEqual(out,[]);
 assert.equal(store.state<any[]>('assistant-reminder-results')![0].status,'unsent');
});

test('10 – a cancellation cached a minute ago is rechecked on entering the original window',async t=>{
 const {state,reads,run,out,restart}=fixture(t);
 state.now=start-16*minute;
 state.agenda={partial:true,items:[],cancelled:[{id:'old',start}]};
 await run();
 await restart();
 state.now+=minute;
 state.agenda={partial:true,items:[meeting('old')]};
 await run();
 await run();
 assert.equal(reads.length,2);
 assert.equal(out.length,1);
 assert.match(out[0]!.body,/会议即将开始/);
});

test('a body edit cannot notify twice and a batch only reserves messages it actually renders',async t=>{
 const {state,refresh,out}=fixture(t,[messages]);
 const rows=Array.from({length:4},(_,i)=>{
  const item=notice('请确认交付 '+i,start-(16+i)*minute,'ref'+i);
  item.messageAttention!.kind='decision';
  return item;
 });
 state.chat.items=rows;
 await refresh();
 assert.equal(out.length,1);
 assert.doesNotMatch(out[0]!.body,/交付 3/);
 rows[0]!.messageAttention!.text='请确认交付 0 的措辞修订';
 rows[0]!.id='new-local-index';
 await refresh();
 await refresh();
 assert.equal(out.length,2);
 assert.match(out[1]!.body,/交付 3/);
 assert.doesNotMatch(out[1]!.body,/措辞修订/);
});

test('a calendar item with unknown status never offers attendance or organizer replies',async t=>{
 const {state,refresh,out}=fixture(t,[calendar],'09:15');
 state.agenda.items=[{...meeting('a'),calendarUncertain:true,replyTarget:{kind:'organizer',id:'user',name:'组织者'}}];
 await refresh();
 assert.equal(out.length,1);
 assert.match(out[0]!.body,/待核实/);
 assert.equal(out[0]!.card,undefined);
});

test('a brief that replaces a definitively unsent alarm owns the same calendar window after restart',async t=>{
 const {state,refresh,out,restart}=fixture(t,[calendar],'09:15');
 state.before=()=>{state.before=undefined;throw new ReminderRejected();};
 await refresh();
 assert.equal(out.length,1);
 assert.match(out[0]!.body,/早报.*青禾设计例会/s);
 await restart();
 await refresh();
 assert.equal(out.length,1);
});

test('an unresolved original delivery survives a second reservation with the same id',async t=>{
 const {store}=fixture(t);
 const input={roomId:room,id:'existing',deadline:start,body:'测试通知',guard:async()=>{}};
 prepareChat(store,{id:input.id,roomId:room,botId:'owner',taskRef:'original',binding:1},input.body,()=>{});
 const retry=await publishOnce(store,async()=>assert.fail('no replay'),input,()=>assert.fail('reserved twice'),()=>assert.fail('must not settle another task'));
 assert.equal(retry,'unconfirmed');
 assert.equal(store.state<any[]>('assistant-reminder-pending')?.[0].taskRef,'original');
});

test('an acknowledgement is not a completed decision; an explicit dismissal survives edits and stays in its audience and round',async t=>{
 const {store}=fixture(t,[messages]);
 const item=notice('请确认交接时间。');
 item.originalId='source-request';
 item.replyTarget={kind:'group',id:'group',name:'测试小组'};
 item.messageAttention!.kind='decision';
 const reply=dailyQuickReply(item,x=>x,'UTC')!;
 const sent=await dispatchDailyReply(store,room,reply,{choice:0},async()=>{});
 assert.equal(sent.status,'sent');
 assert.equal(dailyAttentionHandled(store,item,room),false);
 const card=dailyBriefCard({id:'attention',roomId:room,title:'测试',items:[item],redact:x=>x,timeZone:'UTC',evidence:new Map(),coverage:[]})!;
 rememberAssistantDailyCard(store,'card-id',room,'bot','task','正文',card);
 setAssistantDailyAttention(store,{roomId:room,botId:'bot'},{messageId:'card-id',itemId:dailyAttentionId(item,room),expectedRevision:0,handled:true});
 const edited={...item,id:'updated-index',messageAttention:{...item.messageAttention!,text:'请确认交接时间，谢谢。'}};
 assert.equal(dailyAttentionHandled(store,edited,room),true);
 assert.equal(dailyAttentionHandled(store,edited,'other'),false);
 assert.equal(dailyAttentionHandled(store,{...edited,deadline:start+minute},room),false);
});
