import {projectGroupPlan,projectWork} from '../src/service/work-projection.js';
import {PeerExchanges} from '../src/service/peer-exchanges.js';
import {WorkHandoffs} from '../src/service/work-handoffs.js';
import {activityRecords} from '../src/protocol/activity-records.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamAutomation} from '../src/service/automation.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {KTeamError} from '../src/errors.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
async function setup(){process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),config=join(f.root,'config'),data=join(f.root,'host');mkdirSync(config);mkdirSync(data);const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=config;const store=new TeamStore(data),coordinator=new TeamCoordinator(f.upstream,store,1,models),bots=[];for(const name of ['负责人','资料员','审阅员'])bots.push((await coordinator.createMember({name,modelId:'fixture',requestId:'handoff-'+name},{requestSource:'user'})).bot);const roomId=(await coordinator.createGroup({title:'合成交接团队',memberAgentIds:bots.map(bot=>bot.id),requestId:'handoff-team'},{requestSource:'user'})).room.roomId;const message=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',room_id:roomId,thread_id:'handoff-source',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'@负责人 请与资料员、审阅员分别核对后汇总结果。'});store.enqueue('handoff-root',roomId,String(message.messageId));return {...f,store,coordinator,bots,roomId,async end(){store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};}
function gate(){let release!:()=>void;const promise=new Promise<void>(resolve=>release=resolve);return {release,async wait(signal:AbortSignal){signal.throwIfAborted();await new Promise<void>((resolve,reject)=>{const stop=()=>reject(signal.reason);signal.addEventListener('abort',stop,{once:true});void promise.then(()=>{signal.removeEventListener('abort',stop);resolve();});});}};}
const pause=()=>new Promise(resolve=>setTimeout(resolve,10));
async function until(check:()=>boolean){const deadline=Date.now()+10000;while(!check()&&Date.now()<deadline)await pause();assert.ok(check(),'bounded state wait');}
test('parallel member work releases the parent lane and resumes the same authoritative task exactly once',async()=>{
 const f=await setup(),hold=gate(),reviewHold=gate();let automation:TeamAutomation|undefined,calls=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();calls++;const prompt=JSON.parse(input.prompt);
   if(prompt.sourceConversation){const sourceCheck=input.system.includes('你是 KTeam 的长期成员 '+f.bots[1]!.name+'。');await (sourceCheck?hold:reviewHold).wait(input.signal);return {text:'真实成员结果：'+(sourceCheck?'来源已核对':'验收范围已核对'),model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}
   if(prompt.handoff){assert.equal(prompt.handoff.results.length,2);assert.equal(prompt.handoff.readonly,false);assert.ok(prompt.handoff.results.every((result:any)=>result.state==='delivered'&&result.messageId));return {text:'已按两位成员的真实结果汇总：来源及验收范围均已核对。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}
   const tool=input.tools!.find(tool=>tool.definition.name==='delegate_work');assert.ok(tool);const receipt=JSON.parse(await tool.execute({requests:f.bots.slice(1).map(bot=>({botId:bot.id,message:'请独立核对你的范围。'})),doneWhen:'两位成员分别返回有依据的结果。'},{}));assert.equal(receipt.waiting,true);await input.onRequest?.();throw Error('must yield before another model');
  },f.coordinator);
  await automation.tick();assert.equal(f.store.job('handoff-root').state,'waiting',JSON.stringify(f.store.jobs()));await until(()=>f.store.jobs().filter(job=>job.trigger==='peer'&&job.state==='running').length===2);await until(()=>calls===3);const before=calls,parentTask=f.store.job('handoff-root').task;
  assert.equal(parentTask.state,'blocked');for(let i=0;i<3;i++)await automation.tick();assert.equal(calls,before);assert.equal(f.store.job('handoff-root').calls,1);
  hold.release();
  await until(()=>f.store.jobs().some(job=>job.peer?.toBotId===f.bots[1]!.id&&job.state==='delivered'));
  await automation.handoffs!.wake();
  const root=f.store.job('handoff-root');
  const progress=root.handoffWait.children.find((child:any)=>child.botId===f.bots[1]!.id);
  assert.equal(progress.state,'delivered');
  const exchanges=new PeerExchanges(f.upstream,f.store);
  const listed=await exchanges.list(f.roomId,{originIds:[root.originId]});
  assert(listed.exchanges.find(exchange=>exchange.id===progress.exchangeId)?.handoffs?.some(line=>line.kind==='request'&&line.to===f.bots[1]!.id&&line.messageId===progress.requestMessageId));
  const receipt=await exchanges.messages(f.roomId,progress.exchangeId);
  assert(receipt.messages.some(message=>message.messageId===progress.resultMessageId&&String(message.text).includes('来源已核对')));
  assert(receipt.messages.some(message=>message.messageId===progress.requestMessageId));
  reviewHold.release();await until(()=>f.store.jobs().filter(job=>job.trigger==='peer'&&job.state==='delivered').length===2);await automation.tick();const parent=f.store.job('handoff-root');assert.equal(parent.state,'delivered',JSON.stringify(parent));assert.equal(parent.results.length,1);assert.equal(parent.results[0].taskRef,parentTask.taskRef);assert.equal(parent.calls,2);
  const delivered=await exchanges.list(f.roomId,{originIds:[root.originId]});
  assert(delivered.exchanges.find(exchange=>exchange.id===progress.exchangeId)?.handoffs?.some(line=>line.kind==='result'&&line.from===f.bots[1]!.id&&line.messageId===progress.resultMessageId&&line.text.includes('来源已核对')));
  const tasks=(await f.upstream.aimp(f.roomId,'tasks')).tasks;assert.equal(tasks.length,1);assert.equal(tasks[0].state,'delivered');assert.ok(tasks[0].epoch>parentTask.epoch);
  const replies=(await f.upstream.messages(f.roomId,0,100)).messages.filter((message:any)=>message.sender?.logicalAgentId===f.bots[0]!.id&&message.sourceRef?.kind==='aimp_reply');assert.equal(replies.length,1);assert.match(replies[0].text,/两位成员/);await automation.tick();assert.equal(calls,before+1);
 }finally{hold.release();reviewHold.release();await automation?.close();await f.end();}
});
test('pausing a waiting parent stops its real child executions and never resumes after the Room is reopened',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined,calls=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();calls++;if(JSON.parse(input.prompt).sourceConversation){await hold.wait(input.signal);return {text:'must not publish',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'等待后核对。'}],doneWhen:'成员返回结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='running'));assert.equal(f.store.job('handoff-root').state,'waiting');await automation.pause(f.roomId);assert.equal(f.store.job('handoff-root').state,'stopped');assert.ok(f.store.jobs().filter(job=>job.trigger==='peer').every(job=>job.state==='stopped'));const before=calls;f.store.resume(f.roomId);hold.release();await automation.tick();assert.equal(calls,before);assert.equal(f.store.job('handoff-root').results,undefined);assert.equal((await f.upstream.aimp(f.roomId,'tasks')).tasks[0].state,'halted');
 }finally{hold.release();await automation?.close();await f.end();}
});
test('a failed child returns a read-only outcome to the parent instead of being treated as success or retried',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,childCalls=0,resumes=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){childCalls++;throw new KTeamError('model_quota_exhausted',429);}if(prompt.handoff){resumes++;assert.equal(prompt.handoff.readonly,true);assert.equal(prompt.handoff.results[0].state,'blocked');assert.equal(input.tools?.length,0);return {text:'资料员未完成：额度不足，需要你处理后再安排。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对资料。'}],doneWhen:'返回结果。'},{});return {text:'must not publish before results',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='blocked'));await automation.tick();assert.equal(activityRecords([f.store.job('handoff-root')],f.roomId)[0]!.state,'needs_review');assert.equal(childCalls,1);assert.equal(resumes,1);const parent=f.store.job('handoff-root');assert.equal(parent.state,'delivered',JSON.stringify(parent));const task=(await f.upstream.aimp(f.roomId,'tasks')).tasks[0];assert.match(task.caveats[0],/未全部完成/);assert.match((await f.upstream.conversationMessage(f.roomId,parent.results[0].messageId)).message.text,/未完成/);await automation.tick();assert.equal(childCalls,1);
 }finally{await automation?.close();await f.end();}
});

test('a read-only handoff identifies only a confirmed tool request in the final summary',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,childCalls=0,resumes=0;
 try{
  const [,source,review]=f.bots;
  const reason='model_response_protocol_invalid';
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();
   const prompt=JSON.parse(input.prompt);
   if(prompt.sourceConversation){
    childCalls++;
    const summary=input.system.includes('你是 KTeam 的长期成员 '+source!.name+'。');
    throw new KTeamError(reason,502,summary?{causeCode:'final_answer_tool_markup',command:'PRIVATE_ARGUMENT'}:undefined);
   }
   if(prompt.handoff){
    resumes++;
    assert.equal(prompt.handoff.readonly,true);
    assert.equal(input.tools?.length,0);
    const results=prompt.handoff.results;
    assert.equal(results.length,2);
    const summary=results.find((result:any)=>result.botId===source!.id);
    assert.match(summary.explanation,/总结.*工具请求文本.*未执行/);
    assert.deepEqual(summary,{botId:source!.id,state:'blocked',reason,explanation:summary.explanation,
     progress:{completedCommands:1,failedCommands:0,savedFiles:1,limited:false}});
    assert.deepEqual(results.find((result:any)=>result.botId===review!.id),{botId:review!.id,state:'blocked',reason});
    assert.doesNotMatch(input.prompt,/PRIVATE_ARGUMENT/);
    return {text:'成员均未交付，先核对原工作记录。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
   }
   await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({
    requests:f.bots.slice(1).map(bot=>({botId:bot.id,message:'核对各自的资料。'})),doneWhen:'返回核对结果。',
   },{});
   await input.onRequest?.();throw Error('yield');
  },f.coordinator);
  await automation.tick();
  await until(()=>f.store.jobs().filter(job=>job.trigger==='peer'&&job.state==='blocked').length===2);
  const child=f.store.jobs().find(j=>j.peer?.toBotId===source!.id);
  f.store.save({...child,workEvidence:[
   {kind:'command',botId:source!.id,exitCode:0,command:'PRIVATE_ARGUMENT'},
   {kind:'command',botId:source!.id,exitCode:null},
   {kind:'command',botId:review!.id,exitCode:1},
  ]});
  f.store.saveOperation({id:'generated-file:receipt',roomId:child.roomId,botId:source!.id,toolCallId:'saved',
   facts:{jobId:child.id,file:{path:'PRIVATE_ARGUMENT',name:'PRIVATE_ARGUMENT',hostId:'host',bytes:7}}},0);
  await automation.tick();
  const parent=f.store.job('handoff-root');
  assert.equal(parent.state,'delivered',JSON.stringify(parent));
  assert.equal(parent.needsReview,true);
  await automation.tick();
  assert.equal(childCalls,2);
  assert.equal(resumes,1);
 }finally{await automation?.close();await f.end();}
});

test('a known native installation change before dispatch keeps the healthy private peer and returns a partial result',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined;
 try{
  const [owner,quality,native]=f.bots;
  const privatePair=f.coordinator.privatePair.bind(f.coordinator);
  f.coordinator.privatePair=(from,to,room,guard)=>to===native!.id?Promise.reject(new KTeamError('native_installation_changed',409)):privatePair(from,to,room,guard);
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();
   const prompt=JSON.parse(input.prompt);
   const answer=(text:string)=>({text,model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}});
   if(prompt.sourceConversation){await hold.wait(input.signal);return answer('质量已返回独立核对。');}
   if(prompt.handoff){
    assert.equal(prompt.handoff.readonly,true);
    assert.equal(input.tools?.length,0);
    assert(prompt.handoff.results.some((result:any)=>result.botId===quality!.id&&result.state==='delivered'));
    assert(prompt.handoff.results.some((result:any)=>result.botId===native!.id&&result.reason==='native_installation_changed'&&result.state==='blocked'));
    return answer('质量已核对，原生成员待重新检测。');
   }
   await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[quality,native].map(bot=>({botId:bot!.id,message:'独立核对。'})),doneWhen:'核对回执。'},{});
   await input.onRequest?.();throw Error('yield');
  },f.coordinator);
  await automation.tick();
  await automation.handoffs!.wake();
  const waiting=f.store.job('handoff-root').handoffWait;
  assert(waiting.children.some((child:any)=>child.botId===native!.id&&child.state==='blocked'&&child.reason==='native_installation_changed'));
  assert(waiting.children.some((child:any)=>child.botId===quality!.id&&['queued','running'].includes(child.state)&&child.jobId));
  hold.release();
  await until(()=>f.store.jobs().some(job=>job.peer?.toBotId===quality!.id&&job.state==='delivered'));
  await automation.tick();
  const root=f.store.job('handoff-root'),op=f.store.operation(root.currentHandoffId);
  assert.equal(root.state,'delivered');assert.equal(root.needsReview,true);assert.equal(root.results[0].botId,owner!.id);
  assert.equal(op.status,'returned');assert.equal(op.children.length,1);
  assert.equal(f.store.jobs().filter(job=>job.peer?.toBotId===native!.id).length,0);
  assert.equal(f.store.operationsWithPrefix('bot-contact:').find(row=>row.toBotId===native!.id)?.status,'failed');
 }finally{hold.release();await automation?.close();await f.end();}
});
test('changed member profiles fence an old waiting scope without another parent inference',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined,parentCalls=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){await hold.wait(input.signal);await input.onRequest?.();return {text:'stale',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}parentCalls++;await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对资料。'}],doneWhen:'返回结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='running'));await saveBotProfile(f.upstream,f.store,{botId:f.bots[1]!.id,expectedRevision:0,description:'已更换职责',instructions:'新范围',participation:'auto',workspace:'',followup:false});hold.release();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&['blocked','stopped'].includes(job.state)));await automation.tick();assert.equal(parentCalls,1);assert.equal(f.store.job('handoff-root').reason,'handoff_scope_changed');assert.equal(f.store.job('handoff-root').results,undefined);
 }finally{hold.release();await automation?.close();await f.end();}
});
test('a known waiting task survives owner restart and a lost resume response is reconciled without reposting',async()=>{
 const f=await setup();let first:TeamAutomation|undefined,second:TeamAutomation|undefined,parentTaskRef='',resumePosts=0;
 try{first=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();if(JSON.parse(input.prompt).sourceConversation)return {text:'已核对真实资料。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对资料。'}],doneWhen:'返回结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await first.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='delivered'));assert.equal(f.store.job('handoff-root').state,'waiting');parentTaskRef=f.store.job('handoff-root').task.taskRef;await first.close();first=undefined;
  const aimp=f.upstream.aimp.bind(f.upstream);f.upstream.aimp=async(roomId:string,command:string,input?:any)=>{const value=await aimp(roomId,command,input);if(command==='event'&&input?.act==='resume'){resumePosts++;throw new KTeamError('upstream_operation_unknown',503);}return value;};
  second=new TeamAutomation(f.upstream,f.store,2,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);assert.ok(prompt.handoff);assert.equal(prompt.handoff.results.length,1);return {text:'重启后已核对回收结果并汇总。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);await second.tick();assert.equal(resumePosts,1);const parent=f.store.job('handoff-root');assert.equal(parent.state,'delivered',JSON.stringify(parent));assert.equal(parent.results[0].taskRef,parentTaskRef);const task=(await aimp(f.roomId,'tasks')).tasks[0];assert.equal(task.hostFence,2);await second.tick();assert.equal(resumePosts,1);
 }finally{await first?.close();await second?.close();await f.end();}
});
test('a crash after canonical resume and before queue persistence only completes the saved receipt',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,failOnce=true,resumePosts=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation)return {text:'已核对。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};if(prompt.handoff)return {text:'已从保存的恢复回执接回原工作。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对。'}],doneWhen:'返回结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='delivered'));
  const save=f.store.saveOperation.bind(f.store),saveJob=f.store.save.bind(f.store),aimp=f.upstream.aimp.bind(f.upstream);
  f.store.saveOperation=(value:any,revision:number)=>{if(value.status==='returned'&&failOnce){failOnce=false;throw Error('simulated_local_checkpoint_crash');}return save(value,revision);};
  f.store.save=(value:any)=>{if(value.state==='unknown')throw Error('simulated_process_exit_before_error_checkpoint');return saveJob(value);};
  f.upstream.aimp=async(roomId:string,command:string,input?:any)=>{if(command==='event'&&input?.act==='resume')resumePosts++;return aimp(roomId,command,input);};
  await assert.rejects(automation.handoffs!.wake(),/simulated_process_exit_before_error_checkpoint/);
  f.store.saveOperation=save;f.store.save=saveJob;
  const parent=f.store.job('handoff-root'),operation=f.store.operation(parent.currentHandoffId),task=(await aimp(f.roomId,'tasks')).tasks[0];assert.equal(task.state,'committed');assert.equal(operation.status,'resuming');assert.equal(parent.state,'waiting');
  await automation.tick();assert.equal(resumePosts,1);assert.equal(f.store.job('handoff-root').state,'delivered',JSON.stringify(f.store.job('handoff-root')));
 }finally{await automation?.close();await f.end();}
});
test('failed source reads keep the task waiting without consuming a model call or treating the missing read as success',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,parentCalls=0,reads=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation)return {text:'已核对。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};parentCalls++;if(prompt.handoff)return {text:'已核对真实返回结果。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对。'}],doneWhen:'返回结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='delivered'));const message=f.upstream.conversationMessage.bind(f.upstream);f.upstream.conversationMessage=async()=>{reads++;throw new KTeamError('broker_unavailable',503);};await automation.handoffs!.wake();assert.equal(parentCalls,1);assert.equal(f.store.job('handoff-root').state,'waiting');const operation=f.store.operation(f.store.job('handoff-root').currentHandoffId);assert.equal(operation.status,'parked');assert.equal(f.store.job('handoff-root').handoffWait.lastError,'handoff_source_unavailable');await automation.handoffs!.wake();assert.equal(reads,1);
  f.upstream.conversationMessage=message;f.store.saveOperation({...operation,retryAt:Date.now()-1},operation.revision);await automation.tick();assert.equal(parentCalls,2);assert.equal(f.store.job('handoff-root').state,'delivered');
 }finally{await automation?.close();await f.end();}
});
test('a child can request a real private human answer while its original parent remains waiting',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){const answer=JSON.parse(await input.tools!.find(tool=>tool.definition.name==='ask_user')!.execute({question:'本轮是否只看合成资料？'},{}));assert.equal(answer.answered,true);assert.equal(answer.answer,'PRIVATE_SCOPE_CHOICE_97');return {text:'已按你确认的范围核对合成资料。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}if(prompt.handoff){assert.doesNotMatch(JSON.stringify(prompt.handoff),/PRIVATE_SCOPE_CHOICE_97/);return {text:'成员已返回范围核对结果。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对资料；必要时私聊本人确认范围。'}],doneWhen:'返回核对结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>automation!.privateChats!.questions().length===1);const question=automation.privateChats!.questions()[0]!;await automation.handoffs!.wake();const waiting=f.store.job('handoff-root');assert.equal(waiting.state,'waiting');assert.equal(waiting.handoffWait.children[0].state,'waiting_user');assert.equal(waiting.handoffWait.children[0].questionRoomId,question.roomId);assert.notEqual(question.roomId,f.roomId);
  await automation.privateChats!.answer({id:question.id,answer:'PRIVATE_SCOPE_CHOICE_97'});await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='delivered'));await automation.tick();assert.equal(f.store.job('handoff-root').state,'delivered');
 }finally{await automation?.close();await f.end();}
});
test('an unanswered mandatory private question blocks the child instead of letting it continue with assumptions',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,childContinued=false;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){await input.tools!.find(tool=>tool.definition.name==='ask_user')!.execute({question:'本轮需要本人确认哪个合成范围？'},{});childContinued=true;return {text:'must not invent an answer',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}if(prompt.handoff){assert.equal(prompt.handoff.readonly,true);assert.equal(input.tools?.length,0);return {text:'成员仍需本人确认，本轮未继续执行。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'先请本人确认必需的范围。'}],doneWhen:'确认后返回核对结果。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>automation!.privateChats!.questions().length===1);automation.privateChats!.close();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='blocked'));assert.equal(childContinued,false);assert.equal(f.store.jobs().find(job=>job.trigger==='peer').reason,'handoff_human_needed');await automation.tick();assert.equal(f.store.job('handoff-root').needsReview,true);
 }finally{await automation?.close();await f.end();}
});

test('a new ordinary message cannot cancel a parked member handoff or its returned continuation',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){await hold.wait(input.signal);return {text:'成员已实际核对。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}if(prompt.handoff)return {text:'原工作已按实际结果完成。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对合成资料。'}],doneWhen:'结果返回。'},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();assert.equal(f.store.job('handoff-root').state,'waiting');
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',room_id:f.roomId,thread_id:'handoff-source',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'做完后再整理一份清单。'});
  await automation.handoffs!.guard(f.store.job('handoff-root'));assert.equal(f.store.job('handoff-root').state,'waiting');
  // Old installed handoffs are reconciled using their stable scope, never the moving transcript tail.
  const job=f.store.job('handoff-root'),op=f.store.operation(job.currentHandoffId),captured={...op.captured,sourceTailId:job.originId};delete captured.sourceOrigin;f.store.saveOperation({...op,captured},op.revision);await automation.handoffs!.guard(job);
  hold.release();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='delivered'));await automation.tick();assert.equal(f.store.job('handoff-root').state,'delivered');assert.equal((await f.upstream.conversationMessage(f.roomId,String(sent.messageId))).message.text,'做完后再整理一份清单。');
 }finally{hold.release();await automation?.close();await f.end();}
});

for(const explicit of [false,true])test(explicit?'an explicit member wait still expires and freezes its original children':'a member working beyond thirty minutes keeps the same handoff until its original contract ends',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined,clock=Date.now(),invalidations=0;
 try{automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();const prompt=JSON.parse(input.prompt);if(prompt.sourceConversation){await hold.wait(input.signal);return {text:'成员实际结果。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}
  await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'核对并返回真实证据。'}],doneWhen:'真实结果回来。',...(explicit?{timeoutMinutes:1}:{})},{});await input.onRequest?.();throw Error('yield');},f.coordinator);
  await automation.tick();await until(()=>f.store.jobs().some(job=>job.trigger==='peer'&&job.state==='running'));
  const parent=f.store.job('handoff-root'),op=f.store.operation(parent.currentHandoffId),childIds=op.children.map((child:any)=>child.jobId),captured=JSON.stringify(op.captured),taskDeadline=parent.task.terms.deadline;
  assert.equal(parent.state,'waiting');if(!explicit)assert.equal(op.deadline,Date.parse(taskDeadline));
  const handoffs=new WorkHandoffs(f.upstream,f.store,f.coordinator,automation.privateChats!,async()=>{},()=>{invalidations++;},()=>clock);
  clock=explicit?op.deadline+1:Date.now()+31*60000;await handoffs.wake();
  if(!explicit){assert.equal(f.store.job(parent.id).state,'waiting');assert.equal(invalidations,0);await handoffs.wake();assert.deepEqual(f.store.operation(op.id).children.map((child:any)=>child.jobId),childIds);assert.equal(JSON.stringify(f.store.operation(op.id).captured),captured);assert.equal(f.store.job(parent.id).task.terms.deadline,taskDeadline);clock=op.deadline+1;await handoffs.wake();}
  assert.equal(f.store.job(parent.id).state,'blocked');assert.equal(f.store.job(parent.id).reason,'handoff_wait_expired');assert.equal(invalidations,1);assert.equal(f.store.operation(op.id).status,'failed');
 }finally{hold.release();await automation?.close();await f.end();}
});

test('a linked child approval keeps private review alive beyond the shorter handoff timeout',async()=>{
 const f=await setup(),hold=gate();let automation:TeamAutomation|undefined,clock=Date.now(),childReady=false;
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();const prompt=JSON.parse(input.prompt);
   const answer=(text:string)=>({text,model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}});
   if(prompt.sourceConversation){childReady=true;await hold.wait(input.signal);return answer('装后冒烟已核对。');}
   if(prompt.handoff){assert.equal(prompt.handoff.results[0].state,'delivered');return answer('已收到质量的私聊回执。');}
   await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({requests:[{botId:f.bots[1]!.id,message:'独立复验。'}],doneWhen:'返回实测结果。',timeoutMinutes:1},{});
   await input.onRequest?.();throw Error('yield');
  },f.coordinator,undefined,undefined,undefined,undefined,undefined,()=>clock);
  await automation.tick();await until(()=>childReady);
  const parent=f.store.job('handoff-root'),op=f.store.operation(parent.currentHandoffId),child=f.store.job(op.children[0].jobId);
  const approvalId='fixture-approval',waitId='fixture-child-wait',taskDeadline=Date.parse(parent.task.terms.deadline);
  const approval={id:approvalId,jobId:child.id,roomId:child.roomId,botId:child.peer.toBotId,durable:true,handoffId:waitId,status:'pending',createdAt:op.deadline-1,expiresAt:taskDeadline+60000};
  child.currentHandoffId=waitId;f.store.save(child);
  f.store.saveOperation({id:waitId,jobId:child.id,roomId:child.roomId,approvalId,status:'parked'},0);
  f.store.saveOperation({...approval,jobId:'foreign-job'},0);
  clock=op.deadline+1;
  await assert.rejects(automation.handoffs!.guard(parent),/handoff_wait_expired/);
  f.store.saveOperation(approval,f.store.operation(approvalId).revision);
  await automation.handoffs!.guard(parent);
  await automation.handoffs!.wake();
  assert.equal(f.store.job(parent.id).state,'waiting');
  assert.equal(f.store.operation(op.id).deadline,taskDeadline);
  assert.equal(f.store.job(parent.id).handoffWait.deadline,taskDeadline);
  // Remove the synthetic child wait before letting the real peer deliver its reply.
  // The verified extension of the original handoff is already durable.
  const running=f.store.job(child.id);delete running.currentHandoffId;f.store.save(running);
  hold.release();await until(()=>['delivered','blocked','stopped','unknown'].includes(f.store.job(child.id).state));
  assert.equal(f.store.job(child.id).state,'delivered',f.store.job(child.id).reason);
  await automation.tick();
  assert.equal(f.store.job(parent.id).state,'delivered');
 }finally{hold.release();await automation?.close();await f.end();}
});

test('pausing a conversation wins while a running handoff is about to park',async()=>{
 const f=await setup(),readHold=gate(),stopHold=gate(),timeout=AbortSignal.timeout(15000);
 let automation:TeamAutomation|undefined,running:Promise<void>|undefined,stopping:Promise<unknown>|undefined;
 let parkRead=false,stopRead=false,escalations=0;
 try{
  const aimp=f.upstream.aimp.bind(f.upstream);
  f.upstream.aimp=async(roomId:string,command:string,input?:any)=>{
   if(roomId===f.roomId&&command==='agent-event'&&input?.act==='escalate')escalations++;
   if(roomId!==f.roomId||command!=='tasks')return aimp(roomId,command,input);
   const job=f.store.job('handoff-root');
   if(!parkRead&&job?.currentHandoffId&&job.state==='running'){
    const result=await aimp(roomId,command,input);
    parkRead=true;
    await readHold.wait(timeout);
    return result;
   }
   if(!stopRead&&job?.state==='stopping'){
    stopRead=true;
    await stopHold.wait(timeout);
   }
   return aimp(roomId,command,input);
  };
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();
   await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({
    requests:[{botId:f.bots[1]!.id,message:'核对资料。'}],doneWhen:'返回结果。'
   },{});
   await input.onRequest?.();
   throw Error('must yield the original work');
  },f.coordinator);
  running=automation.tick();
  await until(()=>parkRead);
  stopping=automation.pause(f.roomId);
  await until(()=>stopRead);
  readHold.release();
  await running;
  stopHold.release();
  await stopping;
  assert.equal(escalations,0);
  assert.equal(f.store.operation(f.store.job('handoff-root').currentHandoffId).status,'cancelled');
 }finally{
  readHold.release();
  stopHold.release();
  await Promise.allSettled([running,stopping]);
  await automation?.close();
  await f.end();
 }
});

for(const mode of ['timely','late','contract-ended','missing-time','changed-bytes','stopped-while-checking','lost-resume','missing-local-write','lost-park'])test('member reconciliation keeps authority after a delayed wake · '+mode,async()=>{
 const f=await setup();
 let automation:TeamAutomation|undefined;
 // Only the parent's clock moves. Real broker sequencing and the child host use real time.
 let clock=Date.now()-(mode==='late'?60000:0),childCalls=0,continuations=0,resumes=0;
 const answer=(text:string)=>({text,model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}});
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();
   const prompt=JSON.parse(input.prompt);
   if(prompt.sourceConversation){childCalls++;return answer('原始交付资料');}
   if(prompt.handoff){
    continuations++;
    assert.equal(prompt.handoff.results[0].text,'原始交付资料');
    return answer('本次交付经过核对');
   }
   await input.tools!.find(tool=>tool.definition.name==='delegate_work')!.execute({
    requests:[{botId:f.bots[1]!.id,message:'核对单据。'}],doneWhen:'核对完成。',timeoutMinutes:1,
   },{});
   await input.onRequest?.();throw Error('expected to park');
  },f.coordinator,undefined,undefined,undefined,undefined,undefined,()=>clock);
  if(mode==='lost-park'){
   let lost=false;
   const aimp=f.upstream.aimp.bind(f.upstream);
   f.upstream.aimp=async(roomId:string,command:string,input?:any)=>{
    if(roomId===f.store.job('handoff-root').roomId&&lost&&command==='tasks'){
     lost=false;throw new KTeamError('broker_unavailable',503);
    }
    const result=await aimp(roomId,command,input);
    if(command==='agent-event'&&input?.act==='escalate'){lost=true;throw new KTeamError('upstream_operation_unknown',503);}
    return result;
   };
  }
  await automation.tick();
  const root=f.store.job('handoff-root'),op=f.store.operation(root.currentHandoffId),child=op.children[0];
  if(mode==='lost-park')assert.equal(op.status,'parking');
  await until(()=>f.store.job(child.jobId)?.state==='delivered');
  const actual=f.store.job(child.jobId).results[0];
  const aimp=f.upstream.aimp.bind(f.upstream);
  const read=f.upstream.conversationMessage.bind(f.upstream);
  const task=(await aimp(child.roomId,'tasks')).tasks.find((t:any)=>t.taskRef===actual.taskRef);
  if(mode==='missing-local-write')f.store.save({...f.store.job(child.jobId),task,state:'unknown',reason:'host_restarted_result_unknown',results:[]});
  const received=Date.parse(task.deliveryRecordedAt);
  assert.equal(received<=op.deadline,mode!=='late');
  clock=mode==='contract-ended'?Date.parse(root.task.terms.deadline)+1:op.deadline+120000;
  let lost=false;
  f.upstream.aimp=async(roomId:string,command:string,input?:any)=>{
   if(lost&&roomId===root.roomId&&command==='tasks'){lost=false;throw new KTeamError('broker_unavailable',503);}
   const result=await aimp(roomId,command,input);
   if(mode==='missing-time'&&roomId===child.roomId&&command==='tasks'){
    for(const task of result.tasks)delete task.deliveryRecordedAt;
   }
   if(roomId===root.roomId&&command==='event'&&input?.act==='resume'){
    resumes++;
    if(mode==='lost-resume'){lost=true;throw new KTeamError('upstream_operation_unknown',503);}
   }
   return result;
  };
  f.upstream.conversationMessage=async(roomId:string,messageId:string)=>{
   const response=await read(roomId,messageId);
   if(roomId===child.roomId&&messageId===actual.messageId){
    if(mode==='changed-bytes')return {...response,message:{...response.message,text:'伪造内容'}};
    if(mode==='stopped-while-checking')await automation!.pause(root.roomId);
   }
   return response;
  };
  const wake=()=>automation!.handoffs!.wake();
  await Promise.all([wake(),wake(),wake()]);
  if(mode==='missing-time'||mode==='lost-resume'){
   const first=f.store.operation(op.id);
   assert.equal(first.reconciliation.attempts,1);
   assert.equal(first.reconciliation.nextCheckAt,clock+5000);
   await wake();assert.equal(f.store.operation(op.id).revision,first.revision);
   for(let i=1;i<(mode==='lost-resume'?2:first.reconciliation.maxChecks);i++){
    clock=f.store.operation(op.id).retryAt;
    await wake();
   }
  }
  const latest=f.store.operation(op.id),parent=f.store.job(root.id);
  assert.ok(f.store.operation(child.jobId.slice(4)).wait.closedAt);
  assert.equal(childCalls,1);
  if(['timely','lost-resume','missing-local-write','lost-park'].includes(mode)){
   assert.equal(latest.status,'returned',JSON.stringify(latest.reconciliation));
   assert.equal(resumes,1);
   assert.equal(parent.state,'queued');
   assert.equal(parent.handoffResume.results[0].receivedAt,received);
   if(mode==='missing-local-write'){
    assert.equal(f.store.job(child.jobId).state,'unknown');
    const report=projectGroupPlan(f.store,{...parent,groupPlan:{mode:'work',ownerId:op.botId,
     stageOperations:[op.id],stages:[{requests:op.requests,doneWhen:op.doneWhen}]}})!;
    assert.equal(report.stages[0]!.requests[0]!.state,'unknown');
    assert.equal(report.stages[0]!.requests[0]!.evidence?.messageId,actual.messageId);
    assert.ok(report.stages[0]!.witness);
   }
   await automation.tick();
   assert.equal(f.store.job(root.id).state,'delivered');
   assert.equal(continuations,1);
  }else if(mode==='stopped-while-checking'){
   assert.equal(parent.state,'stopped');assert.equal(latest.status,'cancelled');assert.equal(resumes,0);
  }else{
   assert.equal(resumes,0);assert.equal(continuations,0);
   assert.equal(latest.status,'failed',JSON.stringify(latest.reconciliation));
   assert.equal(parent.state,'blocked');
   assert.equal(parent.needsReview,true);
   assert.doesNotMatch(JSON.stringify(parent.handoffWait),/原始交付资料|伪造内容/);
   const check=parent.handoffWait.reconciliation;
   assert.deepEqual(projectWork(parent).handoffWait.reconciliation,check);
   if(mode==='missing-time'){
    assert.equal(check.state,'unknown');assert.equal(check.attempts,check.maxChecks);
    assert.equal(check.nextCheckAt,undefined);assert.equal(parent.reason,'handoff_result_unknown');
   }
   if(mode==='late'){assert.equal(check.state,'late');assert.equal(check.receipts[0].receivedAt,received);}
   if(mode==='contract-ended'){assert.equal(check.state,'expired');assert.equal(check.receipts[0].state,'verified');}
   if(mode==='changed-bytes')assert.equal(parent.reason,'handoff_result_invalid');
  }
  await wake();assert.equal(f.store.operation(op.id).revision,latest.revision);
  assert.equal(f.store.jobs().filter(job=>job.trigger==='peer').length,1);
 }finally{await automation?.close();await f.end();}
});
