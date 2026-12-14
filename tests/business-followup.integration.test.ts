import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {applyLocalHandoffRestart} from '../src/service/work-handoffs.js';
import {WorkInputs} from '../src/service/work-inputs.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ConversationService} from '../src/service/conversation.js';
import {BusinessFollowups} from '../src/service/business-followup.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';

const user={requestSource:'user'};
const owner={...user,sessionId:'followup-owner',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()};
const base='/v1/business-followups';
async function setup(){
 const f=await realUpstreams(),root=join(f.root,'host');
 initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
 const store=new TeamStore(root);
 try{
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})
  });
  const bot=await coordinator.createMember({name:'交付经理',modelId:'fixture',requestId:'delivery-manager'},user);
  const group=await coordinator.createGroup({title:'客户验收',memberAgentIds:[bot.bot.id],requestId:'delivery-room'},user);
  const roomId=group.room.roomId as string;
  const send=async(target:string,letter:string)=>{
   const result=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+letter.padStart(32,'0'),
    room_id:target,thread_id:'fixture',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),
    act:'chat',source_level:'principal',body:'群内原文，仅保留在原消息 '+letter});
   return String(result.messageId);
  };
  const messageId=await send(roomId,'a'),directId=await send(bot.roomId,'b');
  const input={roomId,messageId,expectedRevision:0,action:{kind:'create',plans:[
   {title:'客户确认新交期',obstacle:'facts',dueAt:Date.now()-60000,leadMinutes:30}
  ]}};
  return {...f,root,store,coordinator,roomId,messageId,bot,directId,input,send};
 }catch(error){store.close();await f.close();throw error;}
}

test('personal follow-up requires the owner client, survives host restart, and never publishes a note or executes a job',async()=>{
 const f=await setup(),{roomId,messageId,root,input}=f;
 f.store.close();
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 const main=(route:string,value?:unknown)=>hostRequest(root,'kteam-main',route,value);
 const api=createDesktopAPI(main);
 const read=()=>api.businessFollowups({roomId});
 const before=await f.upstream.messages(roomId,0,30);
 try{
  host=await startHost({root,upstream:f.upstream.options});
  for(const path of [base+'?roomId='+roomId,base+'/due',base+'/change',base+'/advice']){
   const body=path.endsWith('/change')||path.endsWith('/advice')?{...input,requestSource:'user'}:undefined;
   await assert.rejects(hostRequest(root,'kteam-companion',path,body),/user_action_required/);
  }
  for(const forged of [{signal:'delivered'},{requestSource:'user'},{jobId:'job-'+messageId},{revision:27}]){
   await assert.rejects(api.changeBusinessFollowup({...input,...forged}),/followup_invalid/);
  }
  await assert.rejects(api.changeBusinessFollowup({...input,messageId:f.directId}),/followup_source_unavailable/);
  const first=await api.changeBusinessFollowup(input);
  assert.equal(first.item.signal,'none');
  assert.equal(first.item.revision,1);
  await assert.rejects(api.changeBusinessFollowup(input),/followup_conflict/);
  const note={roomId,messageId,expectedRevision:1,action:{kind:'update',index:0,change:{kind:'note',text:'私人会议速记：客户尚未签字'}}};
  const both=await Promise.allSettled([api.changeBusinessFollowup(note),api.changeBusinessFollowup(note)]);
  assert.equal(both.filter(result=>result.status==='fulfilled').length,1);
  assert.ok(both.some(result=>result.status==='rejected'&&result.reason.code==='followup_conflict'));
  assert.doesNotMatch(JSON.stringify(await read()),/群内原文|sourceHash/);
  await host.close();host=undefined;
  host=await startHost({root,upstream:f.upstream.options});
  const saved=await read();
  assert.equal(saved.items.length,1);
  assert.equal(saved.items[0].events.length,2);
  assert.deepEqual(saved.items[0].events[1].action,note.action);
  assert.deepEqual((await main(base+'/due')).items,[{roomId,messageId,decideAt:input.action.plans[0]!.dueAt-1800000,revision:2}]);
  await api.changeBusinessFollowup({roomId,messageId,expectedRevision:2,action:{kind:'stop'}});
  assert.deepEqual((await main(base+'/due')).items,[]);
  assert.equal((await read()).items[0].stopped,true);
  const after=await f.upstream.messages(roomId,0,30);
  assert.deepEqual(after.messages,before.messages);
  assert.doesNotMatch(JSON.stringify(await f.upstream.conversationData(roomId)),/私人会议速记/);
  const current=(await f.upstream.membership(roomId)).room;
  assert.equal(f.broker.room.archiveRoom({roomId,expectedRoomRevision:current.revision},owner).ok,true);
  await assert.rejects(read(),/team_scope_changed|room_not_found|followup_source_unavailable/);
  await assert.rejects(api.changeBusinessFollowup({roomId,messageId,expectedRevision:3,action:{kind:'resume'}}),
   /team_scope_changed|room_not_found|followup_source_unavailable/);
  await host.close();host=undefined;
  const store=new TeamStore(root);
  try{
   assert.equal(store.jobs(roomId).length,0);
   const rows=store.operationsWithPrefix('business-followup:');
   assert.equal(rows.length,1);assert.equal(rows[0].revision,3);
   assert.doesNotMatch(JSON.stringify(rows),/群内原文/);
  }finally{store.close();}
 }finally{await host?.close();await f.close();}
});

test('only anchored, same-room work affects advice and unresolved execution is never retried',async()=>{
 const f=await setup(),{store,roomId,messageId,input,bot}=f;
 const service=new BusinessFollowups(new ConversationService(f.root,f.upstream,store),f.upstream,store);
 const view=async()=>(await service.list(roomId)).items[0]!;
 try{
  const direct=await service.change({...input,roomId:bot.roomId,messageId:f.directId});
  assert.equal(direct.item.signal,'none');
  store.enqueue('foreign',bot.roomId,messageId);
  store.save({...store.job('foreign'),state:'unknown'});
  store.enqueue('unrelated',roomId,'unrelated');
  store.save({...store.job('unrelated'),state:'unknown'});
  assert.equal((await service.change(input)).item.signal,'none');
  store.enqueue('original',roomId,messageId);
  const job=store.job('original');
  assert.equal((await view()).signal,'active');
  for(const [change,signal] of [
   [{state:'blocked',reason:'model_response_protocol_invalid'},'blocked'],
   [{state:'delivered',needsReview:true},'review'],
   [{state:'delivered'},'delivered'],
   [{state:'unknown'},'unknown'],
   [{state:'stopped',stopResultUnknown:true},'unknown']
  ] as const){
   store.save({...job,...change});
   const item=await view();
   assert.equal(item.signal,signal);
   assert.equal(item.outcomes[0]!.accepted,undefined);
   assert.doesNotMatch(JSON.stringify(item),/model_response_protocol_invalid|foreign/);
  }
  const update=(change:object)=>service.change({roomId,messageId,expectedRevision:1,action:{kind:'update',index:0,change}});
  await assert.rejects(update({kind:'take',person:'同事',text:'代办'}),/followup_reconcile_required/);
  await assert.rejects(update({kind:'reconcile',result:'done',text:'多方说法不一'}),/followup_reconcile_required/);
  assert.equal((await update({kind:'note',text:'有待核对'})).item.signal,'unknown');
  assert.equal(store.job(job.id).state,'stopped');
  const id='work-handoff:delivery';
  store.saveOperation({id,jobId:job.id,roomId,status:'returned',results:[
   {botId:bot.bot.id,state:'blocked',reason:'model_response_protocol_invalid',text:'私聊交接原文'}
  ]},0);
  store.save({...job,state:'delivered',currentHandoffId:id});
  const result=await view();
  assert.equal(result.signal,'blocked');
  assert.doesNotMatch(JSON.stringify(result),/私聊交接原文|model_response_protocol_invalid/);
  for(const reason of ['mail_delivery_not_verified','delivery_effect_unresolved']){
   const op=store.operation(id);
   store.saveOperation({...op,results:[{...op.results[0],reason}]},op.revision);
   assert.equal((await view()).signal,'unknown');
  }
  assert.equal(store.jobs(roomId).length,2);
  const row=store.operation(result.id);
  store.saveOperation({...row,sourceHash:'changed'},row.revision);
  assert.deepEqual(await service.list(roomId),{ok:true,items:[],limited:true});
  await assert.rejects(service.change({roomId,messageId,expectedRevision:3,action:{kind:'stop'}}),/followup_source_unavailable/);
 }finally{store.close();await f.close();}
});

test('a member receipt remains addressable beyond recent work and desktop paging preserves the oldest notes',async()=>{
 const f=await setup(),{root,store,roomId,bot,messageId,input}=f;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let closed=false;
 try{
  const service=new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
  const room=(await f.upstream.membership(roomId)).room;
  const {message}=await f.upstream.externalReply(roomId,{
   logicalAgentId:bot.bot.id,text:'客户邮件已到，尚待确认',threadId:'fixture',replyToMessageId:messageId,
   idempotencyKey:'delivery-receipt',expectedRoomRevision:room.revision,sourceRef:{kind:'external_agent_reply'}
  });
  const receipt=message.messageId;
  store.enqueue('original',roomId,messageId);
  store.save({...store.job('original'),state:'delivered',needsReview:true,results:[{messageId:receipt,botId:bot.bot.id}]});
  for(let i=0;i<101;i++){
   const id='unrelated-'+i;
   store.enqueue(id,roomId,id);store.save({...store.job(id),state:'noop'});
  }
  const saved=await service.change({...input,messageId:receipt});
  assert.equal(saved.item.signal,'review');
  assert.ok(service.isCurrent(saved.item));
  const original=store.operation(saved.item.id);
  const long='\u0001'.repeat(1000);
  // A legal, heavily escaped history can exceed the normal 2 MiB transport budget.
  const events=Array.from({length:180},()=>({at:Date.now(),action:{kind:'update',index:0,
   change:{kind:'plan',plan:{...input.action.plans[0],alternative:long,cost:long}}}}));
  store.saveOperation({...original,events:[...original.events,...events]},original.revision);
  assert.equal(service.isCurrent(saved.item),false);
  for(let i=0;i<25;i++)await service.change({...input,messageId:await f.send(roomId,(100+i).toString(16))});
  store.close();closed=true;
  host=await startHost({root,upstream:f.upstream.options});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const all=await api.businessFollowups({roomId});
  assert.equal(all.items.length,26);
  assert.equal(all.items.at(-1).messageId,receipt);
  assert.ok(Buffer.byteLength(JSON.stringify(all.items.at(-1)))>2*1024*1024);
  const stopped=await api.changeBusinessFollowup({roomId,messageId:receipt,expectedRevision:2,action:{kind:'stop'}});
  assert.equal(stopped.item.stopped,true);
  assert.equal(f.broker.room.updateRoomMembers({roomId,addUserIds:['observer']},owner).ok,true);
  await assert.rejects(api.businessFollowups({roomId}),/followup_source_unavailable/);
  assert.deepEqual((await hostRequest(root,'kteam-main',base+'/due')).items,[]);
 }finally{if(!closed)store.close();await host?.close();await f.close();}
});

test('a receipt can only inherit holds from its same-room, same-origin recovery chain',async()=>{
 const f=await setup(),{root,store,roomId,bot,messageId,input}=f;
 const service=new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
 try{
  const room=(await f.upstream.membership(roomId)).room;
  const reply=async(key:string)=>(await f.upstream.externalReply(roomId,{
   logicalAgentId:bot.bot.id,text:'交付回报 '+key,threadId:'fixture',replyToMessageId:messageId,
   idempotencyKey:key,expectedRoomRevision:room.revision,sourceRef:{kind:'external_agent_reply'}
  })).message.messageId as string;
  const a=await reply('receipt-a'),b=await reply('receipt-b');
  store.enqueue('original',roomId,messageId);
  const original={...store.job('original'),state:'blocked',results:[a,b].map(id=>({messageId:id,botId:bot.bot.id}))};
  store.save(original);
  for(const id of [a,b,messageId])await service.change({...input,messageId:id});
  const update=(change:object,expectedRevision=2)=>service.change({roomId,messageId:a,expectedRevision,
   action:{kind:'update',index:0,change}});
  const reported=(await update({kind:'report',text:'对方回复已收到'},1)).item;
  const only=async(id:string)=>(await service.list(roomId,new Set([id]))).items[0]!;
  const check=async(signal:string)=>{
   const item=await only(a);
   assert.equal(item.signal,signal);
   assert.deepEqual(item.outcomes[0]!.allowed,['note']);
   assert.equal((await only(messageId)).signal,signal);
   assert.equal(service.isCurrent(reported),false);
   await assert.rejects(update({kind:'accept',by:'客户',text:'确认',occurredAt:Date.now()}),/followup_reconcile_required/);
  };
  store.enqueueFollowup({id:'retry',roomId,originId:messageId,recoveryOf:original.id});
  const retry=store.job('retry');
  store.save({...retry,state:'running'});await check('active');
  store.save({...retry,state:'unknown'});await check('unknown');
  store.save({...retry,state:'delivered',currentHandoffId:'work-handoff:missing'});await check('unavailable');

  // The immutable prior delivery is preserved when one unexecuted reply is recovered.
  store.save({...original,state:'delivered'});
  store.save({...retry,state:'blocked',recoveryContext:{unexecutedReply:{messageId:a}}});
  store.enqueueFollowup({id:'second',roomId,originId:messageId,recoveryOf:retry.id});
  const second=store.job('second');
  await check('active');
  assert.equal((await only(b)).signal,'delivered');
  store.save({...second,state:'stopped',stopResultUnknown:true});await check('unknown');
  store.save({...second,state:'delivered'});
  for(const [id,scope,originId,recoveryOf] of [
   ['wrong-room',bot.roomId,messageId,original.id],['wrong-origin',roomId,f.directId,original.id],
   ['independent',roomId,messageId,undefined]
  ] as const){
   store.enqueueFollowup({id,roomId:scope,originId,recoveryOf});store.save({...store.job(id),state:'unknown'});
  }
  const items=(await service.list(roomId)).items;
  assert.equal(items.find(item=>item.messageId===messageId)!.signal,'unknown');
  assert.equal(items.find(item=>item.messageId===a)!.signal,'delivered');
  assert.equal((await only(a)).signal,'delivered');
  assert.ok((await update({kind:'accept',by:'客户',text:'确认',occurredAt:Date.now()})).item.outcomes[0]!.accepted);
 }finally{store.close();await f.close();}
});

test('an appended message follows its verified submission, including the in-flight and ambiguous phases',async()=>{
 const f=await setup(),{root,store,roomId,bot,messageId,input}=f;
 const service=new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
 try{
  store.enqueue('in-flight',roomId,messageId);
  const job={...store.job('in-flight'),state:'running',activeBotId:bot.bot.id};store.save(job);
  const inputs=new WorkInputs(f.upstream,store,f.coordinator);
  const context=inputs.context(job,bot.bot.id,new AbortController().signal,async()=>{});
  await context.ready();
  const appended=await inputs.submit({roomId,jobId:job.id,id:'msg_'+'c'.repeat(32),
   mode:'append',text:'请核对最终签字版本',token:inputs.capability(job).token});
  const result=await service.change({...input,messageId:appended.messageId});
  assert.equal(result.item.signal,'active');
  const body=context.take();
  assert.ok(context.checkpoint([{role:'user',content:body}]));
  store.save({...job,state:'unknown'});context.close(false);
  assert.equal((await service.list(roomId)).items[0]!.signal,'unknown');
  assert.equal(service.isCurrent(result.item),false);
 }finally{store.close();await f.close();}
});

test('an unresolved delivery or original stop also holds the later recovery receipt, without loading mail content',async()=>{
 const f=await setup(),{root,store,roomId,bot,messageId,input}=f;
 const service=new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
 try{
  const room=(await f.upstream.membership(roomId)).room;
  const {message}=await f.upstream.externalReply(roomId,{
   logicalAgentId:bot.bot.id,text:'最新跟进回报',threadId:'fixture',replyToMessageId:messageId,
   idempotencyKey:'recovery-receipt',expectedRoomRevision:room.revision,sourceRef:{kind:'external_agent_reply'}
  });
  const b=message.messageId as string;
  store.enqueue('original',roomId,messageId);
  const original={...store.job('original'),activeBotId:bot.bot.id,state:'blocked'};
  store.save({...original,reason:'model_response_protocol_invalid'});
  assert.equal((await service.change(input)).item.signal,'blocked');
  store.enqueueFollowup({id:'recovery',roomId,originId:messageId,recoveryOf:original.id});
  store.save({...store.job('recovery'),state:'delivered',results:[{botId:bot.bot.id,messageId:b}]});
  assert.equal((await service.change({...input,messageId:b})).item.signal,'delivered');
  const check=async(signal:string)=>{
   for(const id of [messageId,b]){
    const item=(await service.list(roomId,new Set([id]))).items[0]!;
    assert.equal(item.signal,signal);
    if(signal==='unknown')assert.deepEqual(item.outcomes[0]!.allowed,['note']);
    assert.doesNotMatch(JSON.stringify(item),/机密收件人|机密回执|mail_delivery_not_verified/);
   }
  };
  for(const failure of [
   {state:'stopped',stopResultUnknown:true},
   {state:'stopped',failure:{code:'native_stop_unconfirmed'}},
   {state:'stopped',failure:{code:'harness_runtime_close_failed'}},
   {reason:'delivery_effect_unresolved'},
   {reason:'mail_delivery_not_verified'}
  ]){
   store.save({...original,...failure});await check('unknown');
  }
  const intent={id:'mail-intent:delivery',jobId:original.id,roomId,originId:messageId,botId:bot.bot.id,
   taskRef:'delivery',accountId:'机密收件人',result:'机密回执'};
  let row=store.saveOperation({...intent,status:'pending'},0);
  await check('unknown');
  row=store.saveOperation({...row,status:'unknown'},row.revision);await check('unknown');
  row=store.saveOperation({...row,status:'accepted'},row.revision);await check('unknown');
  store.saveOperation({...row,effectSynced:true},row.revision);
  store.saveOperation({...intent,id:'mail-intent:other-room',roomId:bot.roomId,status:'pending'},0);
  store.saveOperation({...intent,id:'mail-intent:other-source',originId:f.directId,status:'pending'},0);
  await check('delivered');
 }finally{store.close();await f.close();}
});

test('an interrupted handoff retains unknown member results from its own restart snapshot only',async()=>{
 const f=await setup(),{root,store,roomId,bot,messageId,input}=f;
 const service=new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
 try{
  const id='work-handoff:interrupted';
  store.enqueue('parent',roomId,messageId);
  store.enqueue('child',bot.roomId,f.directId);
  store.save({...store.job('parent'),state:'running',currentHandoffId:id});
  store.save({...store.job('child'),state:'running'});
  store.saveOperation({id,roomId,jobId:'parent',status:'creating',children:[
   {botId:bot.bot.id,jobId:'child',requestMessageId:f.directId}
  ]},0);
  await service.change(input);
  store.recover();assert.deepEqual(applyLocalHandoffRestart(store),[]);
  const parent=store.job('parent');
  assert.equal(parent.state,'blocked');
  assert.equal(parent.handoffReceipt.members[0].state,'unknown');
  assert.equal(store.operation(id).results,undefined);
  const snapshot=(await service.list(roomId)).items[0]!;
  assert.equal(snapshot.signal,'unknown');
  assert.deepEqual(snapshot.outcomes[0]!.allowed,['note']);
  assert.equal(JSON.stringify(snapshot).includes(f.directId),false);
  store.save({...parent,handoffReceipt:{...parent.handoffReceipt,operationId:'work-handoff:old'}});
  assert.equal((await service.list(roomId)).items[0]!.signal,'unavailable');
  assert.equal(store.job('child').state,'unknown');
 }finally{store.close();await f.close();}
});
