import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ConversationService} from '../src/service/conversation.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {TeamAutomation} from '../src/service/automation.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {AgentLinks} from '../src/service/agent-links.js';
import {WorkRecovery} from '../src/service/work-recovery.js';
import {TeamRoles} from '../src/service/team-roles.js';
import {ConversationUpdates} from '../src/service/conversation-updates.js';
import {conversationPage,MESSAGE_PAGE_BYTES,projectMessage} from '../src/service/conversation-pages.js';
import {dailyBriefPublisher} from '../src/service/assistant-daily-delivery.js';
import {intentHash} from '../src/protocol/aimp.js';
import {KTeamError} from '../src/errors.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};
async function fixture(){
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),conversations=new ConversationService(f.root,f.upstream,store),approvals=new ToolApprovals(store),roles=new TeamRoles(f.upstream,store);let calls=0;
 const automation=new TeamAutomation(f.upstream,store,1,async()=>{calls++;throw Error('read_must_not_execute');},coordinator,undefined,conversations,approvals,undefined,roles),links=new AgentLinks(f.upstream,store,coordinator),recovery=new WorkRecovery(f.upstream,store,coordinator);
 const create=(epoch='fixture-epoch')=>new ConversationUpdates(f.upstream,store,conversations,automation,coordinator,approvals,links,recovery,roles,epoch);
 const user={requestSource:'user'};
 const created=await coordinator.createMember({name:'Synthetic member',modelId:'fixture',requestId:'cursor-member'},user);
 // Cursor fixtures start from an empty conversation so the synthetic sequence numbers are explicit.
 const fresh=await coordinator.newConversation({botId:created.bot.id,requestId:'cursor-conversation'},user);
 const member={...created,roomId:fresh.roomId};store.pause(member.roomId);store.setState('assistant-proactivity',{enabled:false});
 return {...f,store,coordinator,conversations,approvals,automation,member,roomId:member.roomId,updates:create(),create,get calls(){return calls;},async send(body:string){const roomId=member.roomId,envelope={aimp:'1.0',id:'msg_'+crypto.randomUUID().replaceAll('-',''),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body};const membership=await f.upstream.membership(roomId);return f.upstream.sendMessage(roomId,{expectedRoomRevision:membership.room.revision,kind:'text',text:body,threadId:envelope.thread_id,contextScope:{kind:'room_only'},responsePolicy:'none',mentions:[],idempotencyKey:'aimp:'+envelope.id,sourceRef:{kind:'aimp_l0',envelope,intentHash:intentHash(envelope as any)}});},async close(){await automation.close();approvals.close();store.close();await f.close();}};
}

test('owner cursors reconnect, recover dropped and reordered pages, reset after restart and reject another Room',async()=>{
 const f=await fixture();try{
  for(let index=0;index<53;index++)await f.send('synthetic message '+index);
  const first=await f.updates.read({roomId:f.roomId});assert.equal(first.reset,true);assert.equal(first.messages.messages.length,50);assert.equal(first.messages.hasMoreBefore,true);assert.ok(first.work);assert.ok(first.settings);assert.ok(first.shared);
  let compactReads=0;const compact=f.store.workPage.bind(f.store);f.store.workPage=(...args)=>{compactReads++;return compact(...args);};const idle=await f.updates.read({roomId:f.roomId,cursor:first.cursor});assert.equal(compactReads,0);assert.equal(idle.reset,false);assert.equal(idle.previousCursor,first.cursor);assert.equal(idle.messages.messages.length,0);assert.equal(idle.work,undefined);assert.equal(idle.shared,undefined);assert.equal(idle.settings,undefined);assert.ok(Buffer.byteLength(JSON.stringify(idle))<3000);
  await f.send('after reconnect');const dropped=await f.updates.read({roomId:f.roomId,cursor:first.cursor}),replayed=await f.updates.read({roomId:f.roomId,cursor:first.cursor});assert.equal(dropped.messages.messages.length,1);assert.deepEqual(replayed.messages.messages,dropped.messages.messages);assert.notEqual(replayed.previousCursor,dropped.cursor);const latest=await f.updates.read({roomId:f.roomId,cursor:replayed.cursor,resumeAfter:99999,tail:true});assert.equal(latest.messages.messages.length,50);assert.equal(latest.messages.toSequence,54);
  const resumed=await f.create('next-host').read({roomId:f.roomId,cursor:replayed.cursor,resumeAfter:53});assert.equal(resumed.reset,true);assert.equal(resumed.messages.messages.length,1);assert.ok(resumed.work);const ahead=await f.create().read({roomId:f.roomId,resumeAfter:99999});assert.equal(ahead.messages.messages.length,50);
  const other=await f.coordinator.createMember({name:'Other synthetic member',modelId:'fixture',requestId:'cursor-other'},{requestSource:'user'});await assert.rejects(f.updates.read({roomId:other.roomId,cursor:first.cursor}),/conversation_cursor_scope/);await assert.rejects(f.updates.read({roomId:f.roomId,toolPermission:'allow'}),/unknown_field/);await assert.rejects(f.updates.read({roomId:f.roomId,resumeAfter:-1}),/conversation_cursor_invalid/);assert.equal(f.calls,0);assert.equal(f.store.jobs().length,0);
 }finally{await f.close();}
});

test('large Chinese owner messages reduce GET page sizes and remain byte bounded in both directions without loss',async()=>{
 const f=await fixture();try{
  const body='\u5408\u6210\u8d44\u6599'.repeat(7000);for(let index=0;index<35;index++)await f.send(index+':'+body);
  const limits:number[]=[],read=f.upstream.messages.bind(f.upstream);f.upstream.messages=async(...args:any[])=>{limits.push(args[2]);return read(...args);};
  const tail=await conversationPage(f.upstream,f.roomId,{tail:true,limit:50});assert.ok(limits.some(limit=>limit<50));assert.ok(tail.hasMoreBefore);assert.ok(tail.bytes<=MESSAGE_PAGE_BYTES);assert.ok(tail.messages.every((message:any)=>!message.envelope&&!message.sourceRef?.envelope));
  const forward:string[]=[];let after=0;for(let page=0;page<40;page++){const next=await conversationPage(f.upstream,f.roomId,{after,limit:50});assert.ok(next.bytes<=MESSAGE_PAGE_BYTES);for(const message of next.messages){assert.ok(message.roomSequence>after);forward.push(message.messageId);}if(!next.hasMoreAfter)break;assert.ok(next.toSequence!==null&&next.toSequence>after);after=next.toSequence;}
  const backward:string[]=[];let before:undefined|number;for(let page=0;page<40;page++){const next=await conversationPage(f.upstream,f.roomId,{before,tail:true,limit:50});backward.push(...next.messages.map((message:any)=>message.messageId));if(!next.hasMoreBefore)break;assert.ok(next.fromSequence!==null);before=next.fromSequence;}
  assert.equal(forward.length,35);assert.equal(new Set(forward).size,35);assert.deepEqual(new Set(forward),new Set(backward));assert.equal((await read(f.roomId,0,1)).totalMessages,35);assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('SQL display pages omit tool bodies, keep original receipts and cover older jobs without parsing the full job forest',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await fixture();try{
  const revision=f.store.viewRevision(f.roomId);assert.throws(()=>f.store.transaction(()=>{f.store.enqueue('rolled-back',f.roomId,'origin');throw Error('rollback');}),/rollback/);assert.equal(f.store.viewRevision(f.roomId),revision);assert.equal(f.store.job('rolled-back'),null);
  for(let index=0;index<125;index++){f.store.enqueue('record-'+index,f.roomId,'origin-'+index);const job=f.store.job('record-'+index);job.state='delivered';if(index===0){job.answerDraft='DRAFT_PART_SENTINEL';job.cards=[{botId:f.member.bot.id,content:'CARD_PART_SENTINEL'}];}job.harness={privateStorage:'PRIVATE_HOST_PATH'};job.toolTrace=Array.from({length:30},(_,event)=>({id:'event-'+event,name:'read',state:'completed',input:'TOOL_PARAMETER_SENTINEL'+'.'.repeat(1024),result:'TOOL_RESULT_SENTINEL'+'.'.repeat(2048)}));job.results=[{botId:f.member.bot.id,messageId:'result-'+index}];f.store.save(job);}
  const first=await f.updates.read({roomId:f.roomId}),json=JSON.stringify(first);assert.equal(first.work.jobs.length,20);assert.equal(first.work.jobs[0].toolTrace.length,20);assert.equal(first.work.jobs[0].toolTraceTotal,30);assert.equal(first.work.jobs[0].toolTraceLimited,true);assert.doesNotMatch(json,/TOOL_PARAMETER_SENTINEL|TOOL_RESULT_SENTINEL|PRIVATE_HOST_PATH/);assert.ok(Buffer.byteLength(json)<128*1024);
  const ids:string[]=[];let before:undefined|number;do{const page=await f.updates.records({roomId:f.roomId,before});ids.push(...page.jobs.map((job:any)=>job.id));before=page.nextBefore;}while(before!==undefined);assert.equal(new Set(ids).size,125);
  const detail:any=await f.updates.detail({roomId:f.roomId,messageId:'result-0',eventId:'event-2'});assert.match(detail.event.input,/TOOL_PARAMETER_SENTINEL/);assert.match(detail.event.result,/TOOL_RESULT_SENTINEL/);const raw=await f.updates.detail({roomId:f.roomId,jobId:'record-0'});assert.doesNotMatch(JSON.stringify(raw),/PRIVATE_HOST_PATH/);const summary:any=await f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'summary'});assert.equal(summary.job.toolTrace.length,30);assert.equal(summary.job.cardsAvailable,true);assert.doesNotMatch(JSON.stringify(summary),/TOOL_PARAMETER_SENTINEL|TOOL_RESULT_SENTINEL|DRAFT_PART_SENTINEL|CARD_PART_SENTINEL/);const draft:any=await f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'draft'});assert.equal(draft.job.answerDraft,'DRAFT_PART_SENTINEL');const cards:any=await f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'cards'});assert.equal(cards.job.cards[0].content,'CARD_PART_SENTINEL');const largeCard=f.store.job('record-0');largeCard.cards=[{content:Object.fromEntries(Array.from({length:120},(_,index)=>['field'+index,'synthetic']))}];f.store.save(largeCard);const boundedCard:any=await f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'cards'});assert.equal(boundedCard.previewTruncated,true);largeCard.cards=[{content:'\u5408\u6210'.repeat(100000)}];f.store.save(largeCard);const unicodeCard:any=await f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'cards'});assert.equal(unicodeCard.previewTruncated,true);assert.ok(Buffer.byteLength(JSON.stringify(unicodeCard))<600*1024);await assert.rejects(f.updates.detail({roomId:f.roomId,jobId:'record-0',part:'all-private-state'}),/conversation_cursor_invalid/);await assert.rejects(f.updates.detail({roomId:f.roomId,jobId:'record-0',eventId:'missing'}),/work_event_not_recorded/);
  const beforeUpdate=first.work.jobs[0].viewRevision,job=f.store.job('record-124');job.reason='changed owner';f.store.save(job);const next=await f.updates.read({roomId:f.roomId,cursor:first.cursor});assert.ok(next.work.jobs[0].viewRevision>beforeUpdate);assert.equal(next.work.jobs[0].reason,'changed owner');job.state='blocked';f.store.save(job);assert.equal(f.store.inboxJobs()[0]!.id,job.id);assert.doesNotMatch(JSON.stringify(f.store.inboxJobs()),/TOOL_PARAMETER_SENTINEL|TOOL_RESULT_SENTINEL/);assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('failed sections do not advance their watermarks and source revocation during a read returns no projection',async()=>{
 const f=await fixture();try{
  const first=await f.updates.read({roomId:f.roomId}),aimp=f.upstream.aimp.bind(f.upstream),conversation=f.upstream.conversationData.bind(f.upstream);
  f.upstream.aimp=async()=>{throw new KTeamError('broker_unavailable',503);};f.upstream.conversationData=async()=>{throw new KTeamError('broker_unavailable',503);};f.store.enqueue('changed-during-outage',f.roomId,'origin');const failed=await f.updates.read({roomId:f.roomId,cursor:first.cursor,force:true});assert.equal(failed.work,undefined);assert.equal(failed.shared,undefined);assert.deepEqual(failed.errors.map((error:any)=>error.section),['work','shared']);f.upstream.aimp=aimp;f.upstream.conversationData=conversation;const recovered=await f.updates.read({roomId:f.roomId,cursor:failed.cursor});assert.equal(recovered.work.jobs[0].id,'changed-during-outage');assert.equal(f.calls,0);
  const membership=f.upstream.membership.bind(f.upstream);let reads=0;f.upstream.membership=async(roomId:string)=>{const value=await membership(roomId);if(++reads>=2)return {...value,members:value.members.filter((member:any)=>member.subject?.kind!=='user')};return value;};await assert.rejects(f.updates.read({roomId:f.roomId,cursor:recovered.cursor}),/team_scope_changed/);f.upstream.membership=membership;
 }finally{await f.close();}
});

test('the authenticated host semantic reads reject companion and unknown fields and cannot submit another execution',async()=>{
 const f=await fixture();let host:Awaited<ReturnType<typeof startHost>>|undefined;try{
  initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});host=await startHost({root:f.root,upstream:f.upstream.options});const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value));
  const first=await dispatchDesktop(api,'conversationUpdates',[{roomId:f.roomId}]) as any;assert.equal(first.roomId,f.roomId);assert.equal((await api.conversationHistory({roomId:f.roomId})).messages.length,0);assert.equal((await api.workRecords({roomId:f.roomId})).jobs.length,0);await f.send('seen fixture one');await f.send('seen fixture two');assert.deepEqual((await api.seen({roomId:f.roomId,sequences:[1]})).seen,[1]);assert.deepEqual((await api.seen({roomId:f.roomId,sequences:[2]})).seen,[1,2]);assert.deepEqual((await api.seen({roomId:f.roomId,sequences:[1],responseScope:'requested'})).seen,[1]);
  for(const name of ['updates','history','records','detail'])await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/conversation-view/'+name,{roomId:f.roomId}),/conversation_view_forbidden/);
  await assert.rejects(api.conversationUpdates({roomId:f.roomId,requestSource:'user'}),/unknown_field/);await assert.rejects(api.workRecord({roomId:f.roomId,jobId:'absent'}),/work_record_not_found/);assert.equal(f.calls,0);assert.equal(f.store.jobs().length,0);
 }finally{await host?.close();await f.close();}
});


test('bounded message projections retain original reply and source semantics without carrying the envelope twice',()=>{
 const reply=projectMessage({messageId:'reply',roomId:'room',sender:{kind:'agent'},text:'answer',roomSequence:3,sourceRef:{kind:'aimp_reply',taskRef:'original-task'}});assert.equal(reply.workRef,'original-task');assert.equal(reply.protocol,'legacy_display_only');assert.equal('envelope' in reply,false);
 const external=projectMessage({messageId:'external',roomId:'room',sender:{kind:'agent'},roomSequence:4,text:'answer',sourceRef:{kind:'external_agent_reply',driver:'fixture-cli'}});assert.equal(external.externalSource?.driver,'fixture-cli');assert.equal(external.externalSource?.verifiedExecution,false);
 const privateMessage=projectMessage({messageId:'private',roomId:'room',sender:{kind:'agent'},text:'answer',roomSequence:5,sourceRef:{kind:'bot_private_message',originRoomId:'source',originMessageId:'original',purpose:'question'}});assert.equal(privateMessage.sourceRef?.originMessageId,'original');assert.equal(privateMessage.sourceRef?.verifiedExecution,false);
});

test('the actual desktop update projection includes verified shared-note provenance after a forced refresh',async()=>{const f=await fixture();try{
 await f.conversations.shared(f.roomId,{text:'Synthetic manual note',expectedRevision:0,requestId:'manual-projection'});const manual=await f.updates.read({roomId:f.roomId,force:true});assert.equal(manual.shared.shared.sourceKind,'manual');
 const message=await f.send('Synthetic chosen source');await f.conversations.shared(f.roomId,{text:'Synthetic sourced note',expectedRevision:1,requestId:'sourced-projection',sourceMessageIds:[message.message.messageId]});const sourced=await f.updates.read({roomId:f.roomId,force:true});assert.equal(sourced.shared.shared.sourceKind,'messages');assert.deepEqual(sourced.shared.shared.sourceMessageIds,[message.message.messageId]);assert.equal(f.calls,0);
 }finally{await f.close();}});

test('stage acceptance is bound to returned member receipts and never rewrites execution state',async()=>{
 const f=await fixture();try{
  const member=await f.coordinator.createMember({name:'Independent reviewer',modelId:'fixture',requestId:'stage-reviewer'},{requestSource:'user'});
  const jobId='stage-parent',childId='stage-child',botId=member.bot.id,operationId='fixture-stage';
  f.store.enqueue(jobId,f.roomId,'origin');
  const job=f.store.job(jobId);
  job.groupPlan={mode:'work',ownerId:f.member.bot.id,stages:[{doneWhen:'Result and check available',requests:[{botId,message:'Inspect synthetic evidence'}]}],stageOperations:[operationId]};
  job.state='delivered';f.store.save(job);
  f.store.enqueue(childId,member.roomId,'member-request');
  const child=f.store.job(childId);
  child.peer={sourceJobId:jobId,rootJobId:jobId,toBotId:botId,sourceRoomId:f.roomId};
  child.state='delivered';child.results=[{botId,messageId:'member-result',taskRef:'task-1'}];f.store.save(child);
  const op=f.store.saveOperation({id:operationId,roomId:f.roomId,jobId,botId:f.member.bot.id,status:'resuming',
   children:[{botId,jobId:childId,roomId:member.roomId,requestMessageId:'member-request'}],
   results:[{botId,state:'delivered',roomId:member.roomId,messageId:'member-result'}]},0);
  const input={roomId:f.roomId,jobId,index:0,expectedRevision:0,decision:'pass',witness:'stale'};
  await assert.rejects(f.updates.reviewStage(input),/stage_evidence_changed/);
  f.store.saveOperation({...op,status:'returned'},op.revision);
  const read=async()=>(await f.updates.detail({roomId:f.roomId,jobId,part:'summary'}) as any).job.groupPlan.stages[0];
  const stage=await read();assert.equal(stage.requests[0].evidence.messageId,'member-result');
  await assert.rejects(f.updates.reviewStage({...input,roomId:member.roomId,witness:stage.witness}),/stage_evidence_changed/);
  const valid={...input,witness:stage.witness};
  await f.updates.reviewStage(valid);
  assert.equal((await f.updates.reviewStage(valid)).reused,true);
  await assert.rejects(f.updates.reviewStage({...valid,decision:'rework',note:'Check again'}),/stage_review_changed/);
  await f.updates.reviewStage({...valid,expectedRevision:1,decision:'rework',note:'Check again'});
  assert.deepEqual((await read()).review,{decision:'rework',note:'Check again',revision:2});
  assert.equal(f.store.job(jobId).state,'delivered');assert.deepEqual(f.store.job(childId).results,child.results);
  const childRoom=(await f.upstream.membership(member.roomId)).room;
  assert.equal(f.broker.room.archiveRoom({roomId:member.roomId,expectedRoomRevision:childRoom.revision},
   {sessionId:'stage-source-revoked',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);
  const withheld=await read();
  assert.equal(withheld.requests[0].evidence,undefined);
  assert.equal(withheld.requests[0].state,'unknown');
  assert.equal(withheld.witness,undefined);
  await assert.rejects(f.updates.reviewStage(valid),/stage_evidence_changed/);
 }finally{await f.close();}
});

test('stopping an individual waiting job leaves its conversation and other jobs available',async()=>{
 const f=await fixture();try{
  f.store.resume(f.roomId);
  f.store.enqueue('selected',f.roomId,'selected-source');
  f.store.enqueue('unrelated',f.roomId,'unrelated-source');
  const job=f.store.job('selected');job.state='waiting';f.store.save(job);
  await assert.rejects(f.automation.stopWork('other-room',job.id),/work_record_not_found/);
  await f.automation.stopWork(f.roomId,job.id);
  await f.automation.stopWork(f.roomId,job.id);
  assert.equal(f.store.job(job.id).state,'stopped');
  assert.equal(f.store.job('unrelated').state,'queued');assert.equal(f.store.settings(f.roomId)?.paused,false);
 }finally{await f.close();}
});

test('the conversation tail finds chat behind a full page of real internal task receipts',async()=>{
 const f=await fixture();try{
  const original=(await f.send('Synthetic history remains visible')).message;
  const eventId=()=> 'msg_'+crypto.randomUUID().replaceAll('-','');
  for(let index=0;index<51;index++){
   const {task}:any=await f.upstream.aimp(f.roomId,'event',{
    id:eventId(),roomId:f.roomId,threadId:'thread-'+f.roomId,act:'request',body:'Synthetic task',
    payload:{kind:'task.request@1',must_understand:true,description:'Fixture',deadline:new Date(Date.now()+3600000).toISOString(),expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},assignee:'agent://kteam.local/'+f.member.bot.id,reviewer:LOCAL_HUMAN},
   });
   await f.upstream.aimp(f.roomId,'event',{id:eventId(),roomId:f.roomId,threadId:task.threadId,taskRef:task.taskRef,act:'stop',body:'Synthetic stop',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.stop@1',must_understand:true,reason:'Fixture stop'}});
  }
  const raw=await f.upstream.messages(f.roomId,0,50,undefined,true);
  assert.equal(raw.messages.length,50);
  assert.ok(raw.messages.every((message:any)=>message.sourceRef?.kind==='aimp_event'));
  const first=await f.updates.read({roomId:f.roomId});
  assert.deepEqual(first.messages.messages.map(message=>message.messageId),[original.messageId]);
  assert.equal(first.messages.fromSequence,original.roomSequence);
  assert.equal(first.messages.toSequence,raw.messages.at(-1).roomSequence);
  assert.equal(first.messages.hasMoreAfter,false);
  const next=await f.send('Synthetic live update');
  const updates=await f.updates.read({roomId:f.roomId,cursor:first.cursor});
  assert.deepEqual(updates.messages.messages.map(message=>message.messageId),[next.message.messageId]);
  const reopened=await f.updates.read({roomId:f.roomId,tail:true});
  assert.deepEqual(reopened.messages.messages.map(message=>message.messageId),[original.messageId,next.message.messageId]);
  assert.equal(reopened.messages.hasMoreAfter,false);
 }finally{await f.close();}
});


test('agent replies advertise local work records only for their own stored results',async()=>{
 const f=await fixture();try{
  const botId=f.member.bot.id,roomId=f.roomId;
  const publish=dailyBriefPublisher(f.upstream,f.store,f.coordinator,()=>({roomId,botId}),1);
  const input={roomId,kind:'meeting-reminder' as const,deadline:Date.now()+120000,guard:async()=>{}};
  const reminder=await publish({...input,id:'fixture-reminder-without-local-job',body:'Synthetic meeting reminder'});
  const result=await publish({...input,id:'fixture-with-local-job',body:'Synthetic worked reply'});
  const other=await f.coordinator.createMember({name:'Other fixture',modelId:'fixture',requestId:'record-projection-other'},{requestSource:'user'});
  for(const [id,source,messageId] of [['wrong-room',other.roomId,reminder],['matching-job',roomId,result]] as const){
   f.store.enqueue(id,source,id+'-origin');
   const job=f.store.job(id);job.state='delivered';job.results=[{botId,messageId}];
   job.toolTrace=[{id:'read',name:'read',state:'completed',result:'Synthetic tool result'}];f.store.save(job);
  }
  for(const page of [(await f.updates.read({roomId,tail:true})).messages,await f.updates.history({roomId,tail:true})]){
   const reminderRow=page.messages.find(message=>message.messageId===reminder);
   assert.ok(reminderRow?.workRef);
   assert.equal(reminderRow.workRecordAvailable,undefined);
   assert.equal(page.messages.find(message=>message.messageId===result)?.workRecordAvailable,true);
  }
  await assert.rejects(f.updates.detail({roomId,messageId:reminder,part:'summary'}),/work_record_not_found/);
  const record=await f.updates.detail({roomId,messageId:result,part:'summary'});
  assert.equal(record.jobId,'matching-job');
 }finally{await f.close();}
});

function countReads({upstream,store,roomId}:Awaited<ReturnType<typeof fixture>>){
 const counts={membership:0,messages:0,tasks:0,shared:0,jobPages:0};
 const aimp=upstream.aimp.bind(upstream),data=upstream.conversationData.bind(upstream),page=upstream.messages.bind(upstream);
 const membership=upstream.membership.bind(upstream),workPage=store.workPage.bind(store);
 upstream.membership=(id:string)=>{if(id===roomId)counts.membership++;return membership(id);};
 upstream.messages=(id:string,...args:any[])=>{if(id===roomId)counts.messages++;return page(id,...args);};
 upstream.aimp=(id:string,method:string,...args:any[])=>{if(id===roomId&&method==='tasks')counts.tasks++;return aimp(id,method,...args);};
 upstream.conversationData=(id:string)=>{if(id===roomId)counts.shared++;return data(id);};
 store.workPage=(...args)=>{if(args[0]===roomId)counts.jobPages++;return workPage(...args);};
 return counts;
}

test('concurrent readers share owner reads and job pages but keep independent message windows',async t=>{
 const f=await fixture();try{
  const {roomId}=f,viewers=5;
  const messages=[(await f.send('first')).message,(await f.send('second')).message];
  for(const [index,message] of messages.entries())await f.conversations.updateMessage(roomId,{
   messageId:message.messageId,action:'react',value:true,emoji:'👍',requestId:'window-'+index,
  });
  f.store.markSeen(roomId,[1,2]);
  for(let i=0;i<20;i++)f.store.enqueue('viewer-job-'+i,roomId,'viewer-origin-'+i);
  const seed=await f.updates.read({roomId});
  const counts=countReads(f);
  // All clients reach the same owner boundary after their individual transcript reads.
  const page=f.upstream.messages.bind(f.upstream);
  let complete=0,release!:()=>void;
  const barrier=new Promise<void>(resolve=>{release=resolve;});
  f.upstream.messages=async(...args:any[])=>{
   if(args[1]!==2)return page(...args);
   try{return await page(...args);}finally{if(++complete===viewers)release();await barrier;}
  };
  const results=await Promise.all(Array.from({length:viewers},(_,index)=>{
   const message=messages[index%2];
   return f.updates.read({roomId,resumeAfter:2,messageIds:[message.messageId],sequences:[message.roomSequence]});
  }));
  t.diagnostic(JSON.stringify({viewers,...counts}));
  assert.deepEqual(counts,{membership:11,messages:10,tasks:1,shared:1,jobPages:2});
  for(const [index,result] of results.entries()){
   const message=messages[index%2];
   assert.deepEqual(result.errors,[]);
   assert.equal(result.work.jobs.length,20);
   assert.deepEqual(result.shared.messageState.map((row:any)=>row.messageId),[message.messageId]);
   assert.deepEqual(result.settings.seen,[message.roomSequence]);
  }
  const behind=await f.updates.read({roomId,cursor:seed.cursor});
  assert.equal(behind.work.jobs.length,20);
  const caughtUp=await f.updates.read({roomId,cursor:behind.cursor});
  assert.equal(caughtUp.work,undefined);
  assert.deepEqual(counts,{membership:15,messages:12,tasks:1,shared:1,jobPages:2});
  assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('switching back to a warm room keeps the signed position and delivers later local work once',async t=>{
 const f=await fixture();try{
  const {roomId}=f;
  const other=await f.coordinator.newConversation({botId:f.member.bot.id,requestId:'other-view'},{requestSource:'user'});
  const message=(await f.send('warm switch')).message;
  const first=await f.updates.read({roomId});
  const counts=countReads(f);
  const window={roomId,resumeAfter:message.roomSequence,messageIds:[message.messageId],sequences:[message.roomSequence],force:false,tail:false};
  await f.updates.read({roomId:other.roomId});
  const resumed=await f.updates.read({...window,cursor:first.cursor});
  assert.equal(resumed.reset,false);
  assert.equal(resumed.messages.messages.length,0);
  assert.equal(resumed.work,undefined);
  assert.equal(resumed.shared,undefined);
  const warm={...counts};
  assert.deepEqual(warm,{membership:2,messages:1,tasks:0,shared:0,jobPages:0});
  await f.updates.read({roomId:other.roomId});
  const reset=await f.updates.read(window);
  assert.equal(reset.reset,true);
  const withoutCursor=Object.fromEntries(Object.entries(counts).map(([key,value])=>[key,value-warm[key as keyof typeof warm]]));
  t.diagnostic(JSON.stringify({warm,withoutCursor}));
  assert.deepEqual(withoutCursor,{membership:3,messages:2,tasks:1,shared:1,jobPages:2});
  f.store.enqueue('returned-job',roomId,message.messageId);
  const resumedWithWork=await f.updates.read({...window,cursor:resumed.cursor});
  assert.equal(resumedWithWork.work.jobs[0].id,'returned-job');
  assert.equal((await f.updates.read({...window,cursor:resumedWithWork.cursor})).work,undefined);
  assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('a forced refresh supersedes a delayed shared note and a failed refresh retries on the next read',async()=>{
 const f=await fixture();try{
  const {roomId}=f;
  const first=await f.updates.read({roomId});
  const data=f.upstream.conversationData.bind(f.upstream);
  let release!:()=>void,ready!:()=>void,reads=0;
  const held=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>ready=resolve);
  f.upstream.conversationData=async(id:string)=>{
   const value=await data(id);
   if(++reads===1){ready();await held;}
   return value;
  };
  const late=f.updates.read({roomId,cursor:first.cursor,force:true});
  await started;
  let current;
  try{
   await f.conversations.shared(roomId,{text:'new note',expectedRevision:0,requestId:'replace'});
   current=await f.updates.read({roomId,cursor:first.cursor,force:true});
   assert.equal(current.shared.shared.text,'new note');
  }finally{release();await late;}
  const next=await f.updates.read({roomId,cursor:current.cursor});
  assert.equal(next.shared,undefined);
  assert.equal(reads,2);
  f.upstream.conversationData=async()=>{throw new KTeamError('broker_unavailable',503);};
  const failed=await f.updates.read({roomId,cursor:next.cursor,force:true});
  assert.equal(failed.errors[0]?.section,'shared');
  f.upstream.conversationData=data;
  await f.conversations.shared(roomId,{text:'recovered note',expectedRevision:1,requestId:'replace-again'});
  const recovered=await f.updates.read({roomId,cursor:failed.cursor});
  assert.equal(recovered.shared.shared.text,'recovered note');
  assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('a warm shared note cannot expose a source after that source loses membership',async()=>{
 const f=await fixture();try{
  const {roomId}=f;
  const source=await f.coordinator.newConversation({botId:f.member.bot.id,requestId:'shared-source'},{requestSource:'user'});
  const sourceRef={roomId:source.roomId,messageId:'source-message'};
  const revision=(await f.conversations.data(roomId)).shared.revision;
  f.store.setState('shared-provenance:'+roomId+':'+revision,{sourceKind:'proposal',sourceRef});
  const first=await f.updates.read({roomId});
  assert.deepEqual(first.shared.shared.sourceRef,sourceRef);
  const room=(await f.upstream.membership(source.roomId)).room;
  assert.equal(f.broker.room.archiveRoom({roomId:source.roomId,expectedRoomRevision:room.revision},
   {sessionId:'revoke-source',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);
  const hidden=await f.updates.read({roomId,cursor:first.cursor});
  assert.equal(hidden.shared.shared.sourceRef,undefined);
  assert.doesNotMatch(JSON.stringify(hidden),/source-message/);
  assert.equal(f.calls,0);
 }finally{await f.close();}
});

test('a changed room scope rejects the old read and invalidates both cached sections',async()=>{
 const f=await fixture();try{
  const {roomId}=f;
  const first=await f.updates.read({roomId});
  const {room}=await f.upstream.membership(roomId);
  const data=f.upstream.conversationData.bind(f.upstream);
  f.upstream.conversationData=async(id:string)=>{
   const value=await data(id);
   await f.upstream.updateTeam(id,{title:'Changed scope',description:'',expectedRoomRevision:room.revision});
   return value;
  };
  await assert.rejects(f.updates.read({roomId,cursor:first.cursor,force:true}),/team_scope_changed/);
  f.upstream.conversationData=data;
  const counts=countReads(f);
  const fresh=await f.updates.read({roomId,cursor:first.cursor});
  assert.deepEqual(fresh.errors,[]);
  assert.ok(fresh.work);
  assert.equal(counts.tasks,1);
  assert.equal(counts.shared,1);
  assert.equal(f.calls,0);
 }finally{await f.close();}
});
