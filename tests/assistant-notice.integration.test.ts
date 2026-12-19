import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {realUpstreams} from './helpers/real-upstreams.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {agentAddress,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {InboxState} from '../src/service/inbox.js';
import {TeamAssistant} from '../src/service/assistant.js';
import {TeamAutomation} from '../src/service/automation.js';

const id=()=>'msg_'+randomBytes(16).toString('hex');
const user={requestSource:'user'};
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};
const answer=(text:string)=>({text,model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}});
const reminder='合成通知，值班交接需要核实。';

async function setup(){
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models);
 const master=await coordinator.bootstrap(user);
 const a=await coordinator.createMember({name:'甲',modelId:'fixture',requestId:id()},user);
 const b=await coordinator.createMember({name:'乙',modelId:'fixture',requestId:id()},user);
 const group=await coordinator.createGroup({title:'轮班小组',memberAgentIds:[a.bot.id,b.bot.id],requestId:id()},user);
 const roomId=group.room.roomId,logicalAgentId=a.bot.id;
 let task=(await f.upstream.aimp(roomId,'event',{id:id(),threadId:'shift',act:'request',body:'值班交接',
  payload:{kind:'task.request@1',must_understand:true,description:'值班交接',deadline:new Date(Date.now()+3600000).toISOString(),
   expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},
   assignee:agentAddress(logicalAgentId),reviewer:LOCAL_HUMAN}})).task;
 task=(await f.upstream.aimp(roomId,'agent-event',{logicalAgentId,id:id(),threadId:task.threadId,taskRef:task.taskRef,
  act:'accept',body:'接收',targetEvent:{id:task.headId,hash:task.headHash},
  payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]}})).task;
 task=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId,taskRef:task.taskRef,requestId:id(),
  expectedRevision:task.revision,bindingRevision:1,hostFence:1})).task;
 const {message}=await f.upstream.aimp(roomId,'chat',{logicalAgentId,taskRef:task.taskRef,epoch:task.epoch,
  bindingRevision:1,hostFence:1,text:'轮班交接需要本人核实。'});
 const triage:string[]=[];
 const counts={sourceReads:0};
 const realAimp=f.upstream.aimp.bind(f.upstream);
 f.upstream.aimp=async(room:string,command:string,input:unknown)=>{
  if(room===roomId&&command==='tasks')counts.sourceReads++;
  return realAimp(room,command,input);
 };
 const assistant=new TeamAssistant(f.upstream,store,async input=>{
  await input.onRequest?.();
  triage.push(input.prompt);
  return answer(JSON.stringify(JSON.parse(input.prompt).map((r:{key:string})=>({
   sourceKey:r.key,priority:'now',reason:'有待核实事项',nextStep:'核实本班负责人',
  }))));
 });
 await assistant.scan();
 const [op]=store.operationsWithPrefix('assistant-notice:');
 assert.equal(op?.status,'queued',JSON.stringify(store.state('assistant-scan-health')));
 const calls:string[]=[];
 const automation=new TeamAutomation(f.upstream,store,1,async input=>{
  await input.onRequest?.();
  calls.push(input.prompt);
  await duringTurn?.();
  return answer(reminder);
 },coordinator);
 let duringTurn:(()=>Promise<void>)|undefined;
 const posted=async()=>((await f.upstream.messages(master.roomId,0,100)).messages as any[]).filter(m=>m.text===reminder);
 const change=async(action:'delete'|'read')=>{
  const {items}=await assistant.workbench();
  new InboxState(store).change({action,collection:'attention',items:[items[0].inbox]},items);
 };
 let closed=false;
 const closeHost=async()=>{if(!closed){closed=true;await automation.close();await assistant.close();store.close();}};
 return {...f,master,roomId,task,logicalAgentId,privateRoomId:a.roomId,closeHost,message,store,assistant,automation,op,calls,triage,counts,posted,change,
  during(fn:()=>Promise<void>){duringTurn=fn;},
  async close(){await closeHost();await f.close();}};
}

test('team notices compare enabled, shadow and legacy dismissal with source reads and model calls at both guards',async()=>{
 const old=process.env.KTEAM_REMINDER_MODE;
 try{
  for(const mode of ['read','delete','during','shadow','legacy']){
   process.env.KTEAM_REMINDER_MODE=['shadow','legacy'].includes(mode)?mode:'enabled';
   const f=await setup();
   try{
    if(mode==='during')f.during(()=>f.change('delete'));
    else await f.change(mode==='read'?'read':'delete');
    await f.automation.tick();
    const sent=!['delete','during'].includes(mode);
    const receipt=f.store.operation(f.op.id);
    assert.equal(receipt.status,sent?'sent':'unsent',mode);
    assert.deepEqual({checks:f.counts.sourceReads,triage:f.triage.length,generation:f.calls.length},
     {checks:mode==='delete'?2:3,triage:1,generation:mode==='delete'?0:1},mode);
    assert.equal((await f.posted()).length,sent?1:0);
    if(!sent)assert.equal(receipt.attemptedAt,undefined);
    if(mode==='shadow')assert.deepEqual(f.store.operationsWithPrefix('assistant-decision:')[0].shadow,
     {legacy:'send',candidate:'skip',reason:'handled'});
    await f.assistant.scan();
    await f.automation.tick();
    assert.equal(f.triage.length,1);
    assert.equal(f.calls.length,mode==='delete'?0:1);
    assert.equal((await f.posted()).length,sent?1:0);
   }finally{await f.close();}
  }
 }finally{if(old===undefined)delete process.env.KTEAM_REMINDER_MODE;else process.env.KTEAM_REMINDER_MODE=old;}
});

test('lease renewals and ordinary broadcasts do not wake the assistant, a new reply does',async()=>{
 const f=await setup();
 try{
  const {task,roomId,logicalAgentId}=f;
  const admission={logicalAgentId,taskRef:task.taskRef,epoch:task.epoch,bindingRevision:1,hostFence:1};
  const renewed=await f.upstream.aimp(roomId,'heartbeat',admission);
  assert(renewed.task.revision>task.revision);
  await f.assistant.scan();assert.equal(f.triage.length,1);
  const ctx={sessionId:id(),requestSource:'agent',actor:{kind:'agent',logicalAgentId},allowedLogicalAgentIds:[logicalAgentId],issuedAt:new Date().toISOString()};
  for(let i=0;i<10;i++){
   const r=f.broker.room.sendRoomMessage({roomId,kind:'text',text:'普通广播 '+i,responsePolicy:'none',mentions:[],contextScope:{kind:'room_only'},idempotencyKey:id()},ctx);
   assert(r.ok);if(i===0||i===9)await f.assistant.scan();
  }
  assert.equal(f.triage.length,1);
  const reply=f.broker.room.sendRoomMessage({roomId,kind:'text',text:'请确认新的验收条件。',responsePolicy:'none',
   replyToMessageId:f.message.messageId,threadId:f.message.threadId,mentions:[],contextScope:{kind:'room_only'},idempotencyKey:id()},ctx);
  assert(reply.ok,reply.code);await f.assistant.scan();assert.equal(f.triage.length,2);
 }finally{await f.close();}
});

test('a same-thread reply invalidates a queued decision without closing the task or using another conversation',async()=>{
 const f=await setup();
 try{
  const send=async(room:string,threadId:string,text:string)=>f.upstream.sendMessage(room,{
   text,kind:'text',threadId,responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:id(),
  });
  await send(f.privateRoomId,'shift','PRIVATE_OTHER_ROOM');
  await send(f.roomId,'other','UNRELATED_THREAD');
  await f.assistant.scan();
  assert.equal(f.triage.length,1);
  await send(f.roomId,f.message.threadId,'收到草稿，定稿仍待验收。');
  await f.automation.tick();
  const stale=f.store.operation(f.op.id);
  assert.equal(stale.status,'unsent');
  assert.equal(stale.attemptedAt,undefined);
  assert.equal(f.calls.length,0);
  await f.assistant.scan();
  assert.equal(f.triage.length,2);
  assert.match(f.triage[1]!,/定稿仍待验收/);
  assert.doesNotMatch(f.triage[1]!,/PRIVATE_OTHER_ROOM|UNRELATED_THREAD/);
  assert.notEqual(f.store.operation(f.op.id).evidenceRevision,f.op.evidenceRevision);
  await f.automation.tick();
  assert.equal(f.store.operation(f.op.id).status,'sent');
  assert.equal((await f.posted()).length,1);
  assert.doesNotMatch(f.calls[0]!,/PRIVATE_OTHER_ROOM/);
  await send(f.roomId,f.message.threadId,'再补充说明。');
  await f.assistant.scan();
  await f.automation.tick();
  assert.equal((await f.posted()).length,1);
 }finally{await f.close();}
});

test('a revoked team source never publishes the stale draft or consumes an attempted delivery',async()=>{
 const f=await setup();
 try{
  f.during(async()=>{
   const archived=f.broker.room.archiveRoom({roomId:f.roomId,expectedRoomRevision:f.op.sourceRoomRevision},
    {sessionId:'notice-revoke',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()});
   assert.equal(archived.ok,true);
  });
  await f.automation.tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.store.operation(f.op.id).status,'unsent');
  assert.equal(f.store.operation(f.op.id).attemptedAt,undefined);
  assert.equal(f.store.job(f.op.jobId).answerDraft,undefined);
  assert.equal((await f.posted()).length,0);
  assert.equal((await f.assistant.workbench()).items.length,0);
 }finally{await f.close();}
});

test('lost team chat receipt recovers by the original message after restart and never replays an unknown POST',async()=>{
 for(const delivered of [true,false]){
  const f=await setup();
  let restarted:TeamAutomation|undefined,reopened:TeamStore|undefined;
  try{
   const aimp=f.upstream.aimp.bind(f.upstream),messages=f.upstream.messages.bind(f.upstream);
   let disconnected=false,attempts=0,recoveryReads=0;
   f.upstream.aimp=async(room:string,command:string,input:unknown)=>{
    if(command!=='chat'||room!==f.master.roomId)return aimp(room,command,input);
    attempts++;
    assert.equal(f.store.operation(f.op.id).status,'attempted');
    if(delivered)await aimp(room,command,input);
    disconnected=true;
    throw new KTeamError('upstream_operation_unknown',503);
   };
   f.upstream.messages=async(...args:unknown[])=>{
    if(disconnected)throw new KTeamError('broker_unavailable',503);
    if(restarted&&args[0]===f.master.roomId)recoveryReads++;
    return messages(...args);
   };
   await f.automation.tick();
   const unknown=f.store.operation(f.op.id);
   assert.equal(unknown.status,'unconfirmed');
   assert.ok(unknown.taskRef&&unknown.digest);
   assert.doesNotMatch(JSON.stringify(unknown),/值班交接需要核实/);
   await f.closeHost();
   disconnected=false;
   const posted=await f.posted();
   assert.equal(posted.length,delivered?1:0);
   reopened=new TeamStore(f.root);
   const coordinator=new TeamCoordinator(f.upstream,reopened,1,models);
   let modelCalls=0;
   restarted=new TeamAutomation(f.upstream,reopened,1,async()=>{modelCalls++;return answer(reminder);},coordinator);
   restarted.start();
   for(let i=0;i<300&&(!recoveryReads||delivered&&reopened.operation(f.op.id).status!=='sent');i++)await delay(10);
   assert.ok(recoveryReads>0);
   assert.equal(reopened.operation(f.op.id).status,delivered?'sent':'unconfirmed');
   await restarted.assistant.recoverNotices();
   await restarted.assistant.scan();
   await restarted.tick();
   const receipt=reopened.operation(f.op.id);
   assert.equal(receipt.status,delivered?'sent':'unconfirmed');
   assert.equal(receipt.messageId,posted[0]?.messageId);
   assert.equal(attempts,1);
   assert.equal(modelCalls,0);
   assert.equal((await f.posted()).length,delivered?1:0);
  }finally{await restarted?.close();reopened?.close();await f.close();}
 }
});

test('a transient pre-generation source outage has only one recheck, while a refused chat is definitively unsent',async()=>{
 for(const mode of ['restored','offline','rejected']){
  const f=await setup();
  try{
   const aimp=f.upstream.aimp.bind(f.upstream);
   let checks=0,posts=0;
   f.upstream.aimp=async(room:string,command:string,input:unknown)=>{
    if(room===f.roomId&&command==='tasks'&&mode!=='rejected'){
     checks++;
     if(checks===1||mode==='offline'&&checks===3)throw new KTeamError('broker_unavailable',503);
    }
    if(room===f.master.roomId&&command==='chat'){
     posts++;
     if(mode==='rejected')throw new KTeamError('room_revision_conflict',409);
    }
    return aimp(room,command,input);
   };
   await f.automation.tick();
   const failure=f.store.operation(f.op.id);
   assert.equal(failure.status,'unsent',mode);
   assert.equal(!!failure.attemptedAt,mode==='rejected');
   assert.equal(!!failure.recheck,mode!=='rejected');
   for(let i=0;i<2;i++){
    await f.assistant.scan();
    await f.automation.tick();
   }
   assert.equal(f.store.operation(f.op.id).status,mode==='restored'?'sent':'unsent',mode);
   assert.equal(f.store.jobs(f.master.roomId).length,mode==='rejected'?1:2);
   assert.equal((await f.posted()).length,mode==='restored'?1:0);
   assert.equal(posts,mode==='offline'?0:1);
   assert.equal(f.triage.length,1);
  }finally{await f.close();}
 }
});

test('turning assistance off and back on invalidates an older queued notice without executing a stale draft',async()=>{
 const f=await setup();
 try{
  f.assistant.setEnabled(false);
  f.assistant.setEnabled(true);
  await f.assistant.scan();
  await f.automation.tick();
  assert.equal(f.calls.length,0);
  assert.equal(f.store.operation(f.op.id).status,'unsent');
  assert.equal(f.store.operation(f.op.id).attemptedAt,undefined);
  assert.equal((await f.posted()).length,0);
 }finally{await f.close();}
});
