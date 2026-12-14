import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {mobileClient} from './helpers/mobile-client.js';
import {mobilePairFingerprint} from '../src/mobile/devices.js';
import {mobileB64} from '../src/protocol/mobile-wire.js';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {AssistantDaily} from '../src/service/assistant-daily.js';
import {defaultDaily} from '../src/protocol/assistant-daily.js';
import {dailyBriefCard,dailyBriefMessage,dailyBriefPublisher,dailyMessageNotice} from '../src/service/assistant-daily-delivery.js';
import {projectMessage} from '../src/service/conversation-pages.js';
import {validateA2uiMessages} from '../runtime-core/src/a2ui/decoder.js';
import {compileRenderUiToA2ui} from '../runtime-core/src/a2ui/compiler.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamStore} from '../src/service/team-store.js';
import {startHost} from '../src/service/server.js';
import {quickReplyProbe} from './helpers/daily-quick-reply-probe.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('conversation drafts reach the authenticated desktop bridge and persist only after user confirmation',async()=>{
 const upstream=await realUpstreams();
 const root=join(upstream.root,'host');
 const modelRoot=join(upstream.root,'model');
 mkdirSync(root,{mode:0o700});
 mkdirSync(modelRoot,{mode:0o700});
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=modelRoot;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let pair:Awaited<ReturnType<typeof mobileClient>>|undefined;
 let phone:Awaited<ReturnType<typeof mobileClient>>|undefined;
 const analysis={title:'交付概览',sections:[
  {kind:'metric',label:'已完成',value:3},{kind:'metric',label:'待验收',value:1},
 ]};
 let analysisToolCalls=0;
 const calls:{propose:boolean;hasResult:boolean;changingEvening:boolean}[]=[];
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const request=JSON.parse(raw);
  const propose=request.tools?.some((tool:any)=>tool.function?.name==='propose_daily_work_plan');
  const userIndex=request.messages.findLastIndex((message:any)=>message.role==='user');
  if(String(request.messages[userIndex]?.content).includes('A2UI 服务验收')){
   const receipt=request.messages.slice(userIndex+1).some((message:any)=>message.role==='tool'&&String(message.content).includes('交付概览'));
   const hasCardTool=request.tools?.some((tool:any)=>tool.function?.name==='show_card');
   if(!receipt&&hasCardTool)analysisToolCalls++;
   const cardDelta=!receipt&&hasCardTool?{role:'assistant',tool_calls:[{index:0,id:'assistant-card',type:'function',function:{name:'show_card',arguments:JSON.stringify(analysis)}}]}:{role:'assistant',content:'还有一项等待验收。'};
   res.writeHead(200,{'content-type':'text/event-stream'});
   for(const [data,finish] of [[cardDelta,null],[{},!receipt&&hasCardTool?'tool_calls':'stop']]){
    res.write('data: '+JSON.stringify({id:'assistant-card',object:'chat.completion.chunk',model:'daily-fixture',choices:[{index:0,delta:data,finish_reason:finish}]})+'\n\n');
   }
   res.end('data: [DONE]\n\n');
   return;
  }
  const hasResult=request.messages.slice(userIndex+1).some((message:any)=>message.role==='tool'&&String(message.content).includes('awaitingConfirmation'));
  const call=propose&&!hasResult;
  const changingEvening=String(request.messages[userIndex]?.content).includes('长期把晚报');
  calls.push({propose:Boolean(propose),hasResult,changingEvening});
  const args=changingEvening?{schedule:{evening:'17:30'}}:{schedule:{morning:'09:15'}};
  const delta=call?{role:'assistant',tool_calls:[{index:0,id:changingEvening?'daily-evening':'daily-morning',type:'function',function:{name:'propose_daily_work_plan',arguments:JSON.stringify(args)}}]}:{role:'assistant',content:'请确认每日工作方案。'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const [data,finish] of [[delta,null],[{},call?'tool_calls':'stop']]) {
   res.write('data: '+JSON.stringify({id:'daily-fixture',object:'chat.completion.chunk',model:'daily-fixture',choices:[{index:0,delta:data,finish_reason:finish}]})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 try{
  const core=await sharedRuntime(),config=await core.loadConfig(),port=(provider.address() as {port:number}).port;
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+port+'/v1'};
  config.models.fixture={provider:'openai',model:'daily-fixture'};
  config.defaultModelId='fixture';
  writeFileSync(join(modelRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const options=upstream.upstream.options;
  initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),options.brokerToken,{mode:0o600});
  writeFileSync(join(root,'kswarm-token'),options.kswarmToken,{mode:0o600});
  host=await startHost({root,upstream:options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const assistant=await api.ensureAssistant();
  assert.ok(assistant.roomId,JSON.stringify(assistant));
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/proactivity',{enabled:false}),/assistant_scope_required/);
  assert.equal((await api.assistantState()).enabled,true);
  const settings=await api.changeMobileSettings({action:'enable'}),invite=await api.changeMobileSettings({action:'invite'});
  const url='ws://127.0.0.1:'+settings.port+'/mobile/connect';
  const {inviteId,secret,publicKey}=invite.payload;
  pair=await mobileClient(url,{credentialId:inviteId,secret,publicKey});
  await pair.call('pair',{name:'每日工作验收手机'});
  await api.changeMobileSettings({action:'approve',id:inviteId,fingerprint:mobilePairFingerprint(mobileB64(pair.key.publicKey)),allowApprovals:false});
  const device=await pair.call('pair',{name:'每日工作验收手机'});
  await pair.call('pair',{action:'finish'});
  pair.close();
  phone=await mobileClient(url,{credentialId:device.deviceId,secret:device.secret,publicKey:device.publicKey},pair.key);
  assert.ok((await phone.call('hello')).capabilities.includes('assistant_daily_work'));
  await assert.rejects(phone.call('dailyWork.today',{roomId:'foreign-room'}),/assistant_scope_required/);
  await assert.rejects(phone.call('dailyWork.confirm',{roomId:'foreign-room',operationId:'foreign-daily-plan'}),/assistant_scope_required/);
  assert.ok((await phone.call('hello')).capabilities.includes('assistant_watch'));
  const watchId=randomUUID(),watchClock=Date.now();
  const watch={action:'create',id:watchId,draft:{title:'确认验收回信',condition:'核对原文的日期和责任人',kind:'waiting',checkAt:watchClock+60000,stopAt:watchClock+120000}};
  const watchResult=await dispatchDesktop(api,'changeDailyWatch',[watch]) as {items:{id:string}[]};
  assert.equal(watchResult.items[0]?.id,watchId);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/watches'),/assistant_scope_required/);
  await assert.rejects(phone.call('dailyWork.watches',{roomId:'foreign-room'}),/assistant_scope_required/);
  assert.equal((await phone.call('dailyWork.watches',{roomId:assistant.roomId})).items[0].id,watchId);
  const pause={roomId:assistant.roomId,action:'pause',id:watchId,expectedRevision:1,operationId:'mobile-watch-pause'};
  assert.equal((await phone.call('dailyWork.watch',pause)).items[0].state,'paused');
  assert.equal((await phone.call('dailyWork.watch',pause)).items[0].revision,2);
  const saved=await phone.call('operations.get',{operationId:pause.operationId});
  assert.equal(saved.result.items[0].state,'paused');
  assert.equal((await api.dailyWatches()).items[0].state,'paused');
  const presetInput={preset:'morning',expectedRevision:0,expectedDraftId:null};
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/preset',presetInput),/assistant_scope_required/);
  const firstChoice=await dispatchDesktop(api,'chooseDailyWorkPreset',[presetInput]) as Awaited<ReturnType<import('../src/service/assistant-daily.js').AssistantDaily['choosePreset']>>;
  assert.ok(firstChoice.draft);
  assert.equal(firstChoice.config,null);
  assert.equal(firstChoice.draft.preset,'morning');
  assert.deepEqual(firstChoice.draft.config.schedule,{morning:'08:30',midday:null,evening:null});
  assert.equal((await api.chooseDailyWorkPreset(presetInput)).draft.id,firstChoice.draft.id);
  const phoneChoice={roomId:assistant.roomId,preset:'twice',expectedRevision:0,expectedDraftId:firstChoice.draft.id,operationId:'mobile-daily-preset'};
  await assert.rejects(phone.call('dailyWork.preset',{...phoneChoice,roomId:'foreign-room',operationId:'foreign-daily-preset'}),/assistant_scope_required/);
  const secondChoice=await phone.call('dailyWork.preset',phoneChoice);
  assert.equal(secondChoice.config,null);
  assert.equal(secondChoice.draft.preset,'twice');
  assert.notEqual(secondChoice.draft.id,firstChoice.draft.id);
  assert.equal((await phone.call('dailyWork.preset',phoneChoice)).draft.id,secondChoice.draft.id);
  assert.equal((await phone.call('operations.get',{operationId:phoneChoice.operationId})).result.draft.id,secondChoice.draft.id);
  await assert.rejects(api.chooseDailyWorkPreset({...presetInput,preset:'three',expectedDraftId:firstChoice.draft.id}),/daily_plan_changed/);
  await assert.rejects(api.confirmDailyWork({id:firstChoice.draft.id,expectedRevision:0,sources:[]}),/daily_plan_changed/);
  assert.equal(calls.length,0);
  async function draft(text:string,previousRevision:number) {
   const id='msg_'+String(previousRevision+1).repeat(32);
   if(previousRevision===0)await api.send({roomId:assistant.roomId,text,id});
   else await phone!.call('messages.send',{roomId:assistant.roomId,text,id,createdAt:new Date().toISOString(),operationId:'mobile-daily-chat'});
   const end=Date.now()+30000;
   while(Date.now()<end){
    const plan:any=await dispatchDesktop(api,'dailyWorkPlan',[]);
    const {messages}=await api.messages({roomId:assistant.roomId});
    if(plan.draft?.previousRevision===previousRevision&&messages.filter((message:any)=>message.workRef).length>previousRevision)return plan;
    await new Promise(done=>setTimeout(done,100));
   }
   assert.fail('No draft received through the actual desktop semantic API: '+JSON.stringify(calls));
  }
  const first=await draft('请帮我将早报改成九点十五。',0);
  const phoneScope={roomId:assistant.roomId};
  assert.equal(first.config,null);
  assert.equal((await phone.call('dailyWork.plan',phoneScope)).draft.id,first.draft.id);
  assert.equal(first.draft.config.schedule.morning,'09:15');
  const approve={id:first.draft.id,expectedRevision:0,sources:[]};
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/confirm',approve),/assistant_scope_required/);
  assert.equal((await api.confirmDailyWork(approve)).appliedRevision,1);
  assert.equal((await api.confirmDailyWork(approve)).appliedRevision,1);
  const later=await draft('长期把晚报改到十七点半。',1);
  assert.equal(later.config.schedule.evening,'18:00');
  assert.equal(later.draft.config.schedule.evening,'17:30');
  const mobileConfirm={...phoneScope,id:later.draft.id,expectedRevision:1,sources:[],operationId:'mobile-daily-confirm'};
  assert.equal((await phone.call('dailyWork.confirm',mobileConfirm)).appliedRevision,2);
  assert.equal((await phone.call('dailyWork.confirm',mobileConfirm)).revision,2);
  assert.equal((await phone.call('operations.get',{operationId:mobileConfirm.operationId})).result.appliedRevision,2);
  assert.equal((await phone.call('dailyWork.today',phoneScope)).config.schedule.evening,'17:30');
  assert.equal((await phone.call('dailyWork.refresh',{...phoneScope,operationId:'mobile-daily-refresh'})).revision,2);
  await api.changeMobileSettings({action:'revoke',id:device.deviceId});
  await assert.rejects(phone.call('dailyWork.watches',phoneScope));
  await host.close();
  host=await startHost({root,upstream:options});
  assert.equal((await api.dailyWatches()).items[0].state,'paused');
  const today=await api.dailyWorkToday();
  assert.equal(today.revision,2);
  assert.equal(today.config.schedule.morning,'09:15');
  assert.equal(today.config.schedule.evening,'17:30');
  assert.equal(today.draft,undefined);
  const sourceEdit=await api.chooseDailyWorkPreset({preset:'sources',expectedRevision:today.revision,expectedDraftId:null});
  assert.deepEqual(sourceEdit.draft.config.schedule,today.config.schedule);
  assert.deepEqual(sourceEdit.draft.config.weekdays,today.config.weekdays);
  assert.deepEqual(sourceEdit.draft.config.sources,today.config.sources);
  assert.equal(sourceEdit.revision,today.revision);

  const store=new TeamStore(root);
  let cardMessageId:string|undefined;
  let legacyInvitationId:string|undefined;
  let reviewAction:import('../src/protocol/assistant-daily-card.js').DailyAttentionAction|undefined;
  try{
   const publish=dailyBriefPublisher(upstream.upstream,store,new TeamCoordinator(upstream.upstream,store,host.epoch),()=>({roomId:assistant.roomId,botId:assistant.botId}),host.epoch);
   const body=dailyBriefMessage('2026-11-23','morning',[{
    id:'fixture-brief',title:'样例交付时间确认',detail:'私有正文样例',observedAt:Date.now(),urgent:true,
    source:{kind:'mail',id:'fixture-mail',account:'fixture',revision:'1',label:'fixture'},
   }],'Asia/Shanghai',text=>text)!;
   const source={kind:'yzj-calendar' as const,id:'calendar',account:'fixture',revision:'1',label:'云之家日历'};
   const meeting={id:'calendar-entry',title:'样例交付会议',detail:'冲突 设计会议',observedAt:Date.now(),deadline:Date.now()+60000,urgent:true,source};
   const readyBody=dailyBriefMessage('2026-11-23','morning',[meeting],'Asia/Shanghai',text=>text)!;
   const card=dailyBriefCard({id:'assistant-daily-card-fixture',title:'早报',items:[meeting],timeZone:'Asia/Shanghai',
    redact:text=>text,evidence:new Map(),coverage:[{source,state:'ok',checkedAt:Date.now(),from:Date.now()-60000}]});
   assert.ok(card);
   assert.equal(validateA2uiMessages(JSON.parse(card.content)).ok,true);
   for(const label of ['日程安排','样例交付会议','云之家日历未查全','工作助手或其他日历的安排可能遗漏'])assert.ok(card.content.includes(label));
   const input={roomId:assistant.roomId,id:'assistant-daily-brief-fixture',body,deadline:Date.now()+60000,guard:async()=>{}};
   await assert.rejects(publish({...input,roomId:'foreign-room'}),/assistant_scope_required/);
   const id=await publish(input);
   const message=(await upstream.upstream.conversationMessage(assistant.roomId,id)).message;
   assert.equal(message.sender.logicalAgentId,assistant.botId);
   assert.equal(message.text,body);
   assert.match(message.text,/待阅邮件.*样例交付时间确认/);
   assert.doesNotMatch(message.text,/私有正文样例/);
   assert.equal(message.responsePolicy,'none');
   cardMessageId=await publish({...input,id:'assistant-daily-card-fixture',body:readyBody,card});
   const withCard=(await upstream.upstream.conversationMessage(assistant.roomId,cardMessageId)).message;
   assert.deepEqual(projectMessage(withCard,store).assistantDailyCard,card);
   assert.equal(projectMessage({...withCard,roomId:'foreign-room'},store).assistantDailyCard,undefined);
   assert.equal(projectMessage({...withCard,text:'changed'},store).assistantDailyCard,undefined);
   assert.equal(projectMessage({...withCard,sender:{kind:'user'}},store).assistantDailyCard,undefined);
   const history=await api.conversationHistory({roomId:assistant.roomId,tail:true});
   assert.deepEqual(history.messages.find((row:any)=>row.messageId===cardMessageId)?.assistantDailyCard,card);
   const clock=Date.parse('2026-11-23T13:23:00Z');
   const attention={kind:'schedule' as const,group:'验收群',text:'今天的例会，已取消会议',at:clock};
   const noticeItem={id:'chat-notice',title:'private title',detail:'private content',observedAt:clock,urgent:true,
    messageAttention:attention,source:{kind:'yzj-message' as const,id:'recent-groups-30',account:'fixture',revision:'1',label:'fixture'}};
   const observations=new Map([['chat-notice','已核对日历，原安排仍在。']]);
   const noticeBody=dailyMessageNotice([noticeItem],'Asia/Shanghai',observations)!;
   const noticeInput={id:'assistant-daily-message-fixture',title:'消息提醒',items:[noticeItem],timeZone:'Asia/Shanghai',redact:(text:string)=>text,evidence:observations,coverage:[]};
   const noticeCard=dailyBriefCard(noticeInput);
   assert.ok(noticeCard);
   const surface=JSON.parse(noticeCard.content);
   assert.equal(validateA2uiMessages(surface).ok,true);
   const components=surface.find((row:any)=>row.updateComponents).updateComponents.components;
   const summary=components.find((row:any)=>row.component==='Row');
   assert.deepEqual(summary.children.map((id:string)=>components.find((row:any)=>row.id===id).label),['通知时间','群消息状态']);
   for(const label of ['11月23日','21:23','已通知取消','原安排仍在'])assert.ok(noticeCard.content.includes(label));
   assert.match(noticeCard.calendarCheckDraft??'',/核对日历.*验收群/);
   assert.doesNotMatch(noticeCard.content,/private (title|content)/);
   const uncertain=dailyBriefCard({...noticeInput,items:[{...noticeItem,messageAttention:{...attention,text:'如果已取消会议，请说一声'}}],evidence:new Map()});
   assert.notEqual(uncertain?.brief?.attention[0]?.id,noticeCard.brief?.attention[0]?.id);
   assert.ok(uncertain?.content.includes('有变更通知'));
   assert.ok(uncertain?.content.includes('日历尚未核对'));
   const noticeId=await publish({...input,kind:'message-notice',id:noticeInput.id,body:noticeBody,card:noticeCard});
   const notice=(await upstream.upstream.conversationMessage(assistant.roomId,noticeId)).message;
   assert.equal(notice.sender.logicalAgentId,assistant.botId);
   assert.equal(notice.responsePolicy,'none');
   assert.match(notice.text,/日程变更 · 验收群/);
   assert.match(notice.text,/今天的例会，已取消会议/);
   assert.match(notice.text,/已核对日历，原安排仍在/);
   assert.doesNotMatch(notice.text,/我可以/);
   assert.doesNotMatch(notice.text,/private (title|content)/);
   assert.deepEqual(projectMessage(notice,store).assistantDailyCard,noticeCard);
   reviewAction={messageId:noticeId,itemId:noticeCard.brief!.attention[0]!.id,handled:true,expectedRevision:0};
   await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/restore-replies',{}),/assistant_scope_required/);
   await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/reply-address',{}),/assistant_scope_required/);
   await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/send-reply',{messageId:noticeId,itemId:noticeItem.id,choice:0}),/assistant_scope_required/);
   await assert.rejects(hostRequest(root,'kteam-companion','/v1/assistant/daily/attention',reviewAction),/assistant_scope_required/);
   await assert.rejects(api.setDailyAttention({...reviewAction,messageId:cardMessageId}),/daily_attention_not_found/);
   await assert.rejects(api.setDailyAttention({...reviewAction,itemId:'a'.repeat(64)}),/daily_attention_not_found/);
   const both=await Promise.all([
    dispatchDesktop(api,'setDailyAttention',[reviewAction]),dispatchDesktop(api,'setDailyAttention',[reviewAction]),
   ]);
   assert.deepEqual(both.map((result:any)=>result.state),[{handled:true,revision:1},{handled:true,revision:1}]);
   assert.deepEqual((await api.setDailyAttention({...reviewAction,handled:false})).state,{handled:true,revision:1});
   assert.equal((await api.setDailyAttention({...reviewAction,handled:false})).conflict,true);
   assert.deepEqual(projectMessage(notice,store).assistantDailyCard.brief.attention[0].state,{handled:true,revision:1});
   const invitationText='2026年12月评审会议计划于12月2日（下周三）下午2:30 - 4:00召开。 一、会议时间 2026年12月2日14:30-16:00 二、会议地点 A栋802会议室 三、会议议题';
   const invitation={...noticeItem,messageAttention:{...attention,kind:'invitation' as const,text:invitationText}};
   const invitationId='assistant-daily-message-'+'b'.repeat(64);
   const oldLayout=compileRenderUiToA2ui({title:'消息里需要关注的事项',sections:[
    {kind:'heading',level:2,text:'消息里需要关注的事项'},
    {kind:'heading',level:3,text:'参会待确认 · 验收群'},
    {kind:'text',content:'云之家 · 11/23 21:23 · '+invitationText},
    {kind:'list',items:['日历暂未核实，参会待确认。','可选回复  收到议程 / 我核对安排后再确认']},
    {kind:'divider'},{kind:'text',content:'云之家群消息未查全'},
   ]},{taskId:invitationId,toolUseId:'proactive-brief'});
   const invitationBody=dailyMessageNotice([invitation],'Asia/Shanghai')!;
   legacyInvitationId=await publish({...input,kind:'message-notice',id:invitationId,body:invitationBody,
    card:{artifactId:oldLayout.surfaceId,content:JSON.stringify(oldLayout.messages)}});
   const legacyInvitation=(await upstream.upstream.conversationMessage(assistant.roomId,legacyInvitationId)).message;
   const upgraded=projectMessage(legacyInvitation,store).assistantDailyCard;
   assert.equal(upgraded.kind,'meeting-invitation');
   assert.equal(upgraded.artifactId,oldLayout.surfaceId);
   assert.match(upgraded.calendarCheckDraft,/2026-12-02 14:30–16:00.*评审会议.*冲突/);
   assert.equal(projectMessage(legacyInvitation,store).text,invitationBody);
   assert.equal(projectMessage({...legacyInvitation,sourceRef:{...legacyInvitation.sourceRef,taskRef:'other-task'}},store).assistantDailyCard,undefined);
   for(const label of ['12月2日','星期三','14:30–16:00','A栋802会议室','云之家群消息未查全'])assert.ok(upgraded.content.includes(label));
   const freshInvitation=dailyBriefCard({...noticeInput,items:[invitation],evidence:new Map()});
   assert.equal(freshInvitation?.kind,'meeting-invitation');
   assert.equal(freshInvitation?.calendarCheckDraft,upgraded.calendarCheckDraft);
   const reconnectId=await publish({...input,kind:'connector-notice',id:'assistant-yzj-login-fixture',body:'云之家需要重新登录。'});
   const reconnect=(await upstream.upstream.conversationMessage(assistant.roomId,reconnectId)).message;
   assert.equal(reconnect.sender.logicalAgentId,assistant.botId);
   assert.equal(reconnect.responsePolicy,'none');
   assert.equal(reconnect.text,'云之家需要重新登录。');
   const watchId=await publish({...input,kind:'watch-notice',id:'assistant-watch-fixture',body:'约好的会议复核时间到了。'});
   const watch=(await upstream.upstream.conversationMessage(assistant.roomId,watchId)).message;
   assert.equal(watch.sender.logicalAgentId,assistant.botId);
   assert.equal(watch.responsePolicy,'none');
   assert.equal(watch.text,'约好的会议复核时间到了。');
   assert.equal(calls.some(call=>!call.propose),false);
  }finally{store.close();}
  await host.close();
  host=await startHost({root,upstream:options});
  const history=await api.conversationHistory({roomId:assistant.roomId,tail:true});
  assert.match(history.messages.find((row:any)=>row.messageId===cardMessageId)?.assistantDailyCard.content,/样例交付会议/);
  assert.equal(history.messages.find((row:any)=>row.messageId===legacyInvitationId)?.assistantDailyCard.kind,'meeting-invitation');
  assert.ok(reviewAction);
  assert.deepEqual(history.messages.find((row:any)=>row.messageId===reviewAction.messageId)?.assistantDailyCard.brief.attention[0].state,{handled:true,revision:1});
  const resume={roomId:assistant.roomId,resumeAfter:history.toSequence,messageIds:[reviewAction.messageId],dailyCardIds:[reviewAction.messageId]};
  const beforeUndo=await api.conversationUpdates(resume);
  assert.deepEqual(beforeUndo.attentionStates[reviewAction.itemId],{handled:true,revision:1});
  const undone=await api.setDailyAttention({...reviewAction,handled:false,expectedRevision:1});
  assert.deepEqual(undone.state,{handled:false,revision:2});
  const afterUndo=await api.conversationUpdates({...resume,cursor:beforeUndo.cursor});
  assert.deepEqual(afterUndo.attentionStates[reviewAction.itemId],undone.state);
  assert.deepEqual((await api.conversationHistory({roomId:assistant.roomId,tail:true})).messages.find((row:any)=>row.messageId===reviewAction.messageId)?.assistantDailyCard.brief.attention[0].state,{handled:false,revision:2});

  const analysisMessage=await api.send({roomId:assistant.roomId,text:'A2UI 服务验收，用指标卡显示已完成 3 项，待验收 1 项。',id:'msg_'+'9'.repeat(32)});
  assert.ok(analysisMessage);
  const finishBy=Date.now()+30000;
  let analysisJob:any;
  while(Date.now()<finishBy){
   const pulse=new TeamStore(root);
   try{analysisJob=pulse.jobs(assistant.roomId).find(row=>row.originId===analysisMessage.messageId&&row.state==='delivered');}
   finally{pulse.close();}
   if(analysisJob)break;
   await new Promise(done=>setTimeout(done,100));
  }
  assert.ok(analysisJob,'the card turn must be delivered');
  assert.equal(analysisToolCalls,1);
  assert.equal(analysisJob.cards?.length,1);
  assert.equal(analysisJob.cards[0].title,analysis.title);
  assert.equal(validateA2uiMessages(JSON.parse(analysisJob.cards[0].content)).ok,true);
  const responseId=analysisJob.results[0].messageId;
  const response=(await api.conversationHistory({roomId:assistant.roomId,tail:true})).messages.find((row:any)=>row.messageId===responseId);
  assert.equal(response?.text,'还有一项等待验收。');
  assert.equal(response?.inlineCard?.content,analysisJob.cards[0].content);
  const raw=(await upstream.upstream.conversationMessage(assistant.roomId,responseId)).message;
  const cardStore=new TeamStore(root);
  try{
   assert.equal(projectMessage({...raw,text:'Edited response'},cardStore).inlineCard,undefined);
   assert.equal(projectMessage({...raw,roomId:'foreign-room'},cardStore).inlineCard,undefined);
  }finally{cardStore.close();}

 }finally{
  pair?.close();
  phone?.close();
  await host?.close();
  provider.closeAllConnections();
  await new Promise<void>(done=>provider.close(()=>done()));
  await upstream.close();
 }
});

test('private meeting reminders reach the transcript and confirmed replies survive host restart',async()=>{
 const upstream=await realUpstreams();
 const root=join(upstream.root,'host'),modelRoot=join(upstream.root,'model');
 mkdirSync(root,{mode:0o700});
 mkdirSync(modelRoot,{mode:0o700});
 const previousRuntime=process.env.KTEAM_RUNTIME_ENTRY,previousModelRoot=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=modelRoot;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let store:TeamStore|undefined;
 let daily:AssistantDaily|undefined;
 try{
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:1/v1'};
  config.models.fixture={provider:'openai',model:'calendar-fixture'};
  config.defaultModelId='fixture';
  writeFileSync(join(modelRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const options=upstream.upstream.options;
  initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),options.brokerToken,{mode:0o600});
  writeFileSync(join(root,'kswarm-token'),options.kswarmToken,{mode:0o600});
  host=await startHost({root,upstream:options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const {roomId,botId}=await api.ensureAssistant();
  store=new TeamStore(root);
  const source={kind:'yzj-calendar' as const,id:'calendar',account:'fixture',revision:'1',label:'样例日历'};
  const now=Date.now(),start=now+9*60000,end=start+30*60000;
  const meeting={source,id:'calendar-entry',title:'样例产品周会',detail:'私有备注',observedAt:now,urgent:false,deadline:start,calendarEnd:end,calendarBusy:true};
  store.setState('assistant-daily-plan',{revision:1,changedAt:now,skips:[],config:{...defaultDaily('Asia/Shanghai'),sources:[source]}});
  const publish=dailyBriefPublisher(upstream.upstream,store,new TeamCoordinator(upstream.upstream,store,host.epoch),()=>({roomId,botId}),host.epoch);
  daily=new AssistantDaily(store,{catalog:async()=>({sources:[source],yzjAvailable:true}),current:async()=>true,
   scan:async()=>({items:[meeting],partial:false}),original:async()=>({url:undefined}),newsSource:async()=>assert.fail('not a news plan'),
  },()=>roomId,()=>now,async()=>{},publish);
  daily.start();
  await daily.refresh();
  await daily.refresh();
  const history=await api.conversationHistory({roomId,tail:true});
  const reminders=history.messages.filter((message:{text?:string})=>message.text?.includes('会议即将开始'));
  assert.equal(reminders.length,1);
  assert.match(reminders[0]!.text,/样例产品周会/);
  assert.doesNotMatch(reminders[0]!.text,/私有备注/);
  if(process.platform!=='win32'){
   await daily.close();
   const probe=await quickReplyProbe({api,store,modelRoot,roomId,publish});
   await host.close();
   host=await startHost({root,upstream:options});
   assert.equal((await api.sendDailyReply(probe.event)).status,'unconfirmed');
   assert.equal((await api.sendDailyReply(probe.chat)).status,'sent');
   const change={messageId:probe.original.messageId,itemId:probe.original.itemId};
   const renamed=await api.setDailyReplyAddress({...change,nickname:'阿林',expectedRevision:2});
   assert.equal(renamed.reply.address.nickname,'阿林');
   const forgotten=await api.setDailyReplyAddress({...change,nickname:'',expectedRevision:3});
   assert.equal(forgotten.reply.address.nickname,undefined);
   assert.equal(forgotten.reply.address.suggestion,undefined);
   assert.ok((await api.sendDailyReply(probe.chat)).text.startsWith('林姐，'));
   assert.equal((await api.sendDailyReply(probe.legacy)).status,'sent');
   assert.equal((await api.sendDailyReply(probe.edit)).text,probe.edit.editedText);
   assert.equal(probe.count(),5);
  }
 }finally{
  await daily?.close();
  store?.close();
  await host?.close();
  await upstream.close();
  if(previousRuntime===undefined)delete process.env.KTEAM_RUNTIME_ENTRY;
  else process.env.KTEAM_RUNTIME_ENTRY=previousRuntime;
  if(previousModelRoot===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=previousModelRoot;
 }
});
