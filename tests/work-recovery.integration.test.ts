import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {readRecoveryContext,WorkRecovery} from '../src/service/work-recovery.js';
import {TeamAutomation} from '../src/service/automation.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {startHost} from '../src/service/server.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {sharedRuntime} from '../src/runtime/native.js';

const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async(modelId:string)=>({modelId,model:'fixture-model',fingerprint:'frozen'})};
const user={requestSource:'user' as const};
test('startup recovery skips interrupted routing without an assigned Bot',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root);
 try{
  const roomId='routing-interrupted-fixture';
  store.enqueue('routing-fixture',roomId,'origin');
  const job=store.job('routing-fixture');
  job.state='unknown';
  job.reason='host_restarted_result_unknown';
  job.failure={code:job.reason,phase:'routing',at:new Date().toISOString(),evidence:'captured'};
  store.save(job);
  await new WorkRecovery(f.upstream,store,new TeamCoordinator(f.upstream,store,1,models)).wakeSafe();
  assert.equal(store.jobs(roomId).length,1);
  assert.equal(store.job(job.id).state,'unknown');
 }finally{store.close();await f.close();}
});
test('background maintenance reuses history, wakes on a database change and retries when idle',async t=>{
 const f=await realUpstreams(),store=new TeamStore(f.root);
 const coordinator=new TeamCoordinator(f.upstream,store,1,models);
 const recovery=new WorkRecovery(f.upstream,store,coordinator);
 const roomId='maintenance-fixture';
 const automation=new TeamAutomation(f.upstream,store,1,undefined,coordinator);
 const flush=()=>new Promise<void>(done=>setImmediate(done));
 let other:TeamStore|undefined;
 try{
  store.enqueue('completed-fixture',roomId,'fixture-origin');
  const job=store.job('completed-fixture');job.state='delivered';store.save(job);
  const reads=t.mock.method(store,'jobs');
  await recovery.wakeSafe();
  assert.deepEqual(reads.mock.calls.map(call=>call.arguments),[[undefined],[roomId]]);
  other=new TeamStore(f.root);
  let now=0;
  t.mock.method(performance,'now',()=>now);
  t.mock.timers.enable({apis:['setInterval']});
  const sweeps=t.mock.method(WorkRecovery.prototype,'wakeSafe');
  const dueChecks=t.mock.method(automation.routines,'wake');
  let notifyStarted!:()=>void;
  const started=new Promise<void>(done=>{notifyStarted=done;});
  const startAssistant=automation.assistant.start.bind(automation.assistant);
  t.mock.method(automation.assistant,'start',()=>{startAssistant();notifyStarted();});
  automation.start();await started;await flush();
  assert.equal(sweeps.mock.callCount(),1);
  const pulse=async(ms:number)=>{now+=ms;t.mock.timers.tick(ms);await flush();};
  await pulse(750);
  assert.equal(sweeps.mock.callCount(),1);
  assert.equal(dueChecks.mock.callCount(),2,'routine deadlines still get checked during an idle poll');
  other.setState('maintenance-fixture-change',true);
  await pulse(750);
  assert.equal(sweeps.mock.callCount(),2);
  await automation.tick();
  assert.equal(sweeps.mock.callCount(),3,'an explicit wake runs maintenance immediately');
  await pulse(4500);
  assert.equal(sweeps.mock.callCount(),3);
  await pulse(750);
  assert.equal(sweeps.mock.callCount(),4,'unchanged local data still gets a bounded external recheck');
 }finally{await automation.close();other?.close();store.close();await f.close();}
});

test('real host shutdown and restart expose recovery and complete one linked run through the original streaming model adapter',{timeout:process.platform==='win32'?120000:30000},async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),config=join(f.root,'model-config'),previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(config);process.env.KTEAM_MODEL_CONFIG_DIR=config;process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 let first=true,requested!:()=>void;const waiting=new Promise<void>(done=>{requested=done;});
 const model=createServer((req,res)=>{req.resume();req.on('end',()=>{
  if(first){first=false;requested();return;}
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{role:'assistant',content:'已核对测试记录，保留已有结果，完成未交付答复。'},finish_reason:null}]})+'\n\n');
  res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture-model',choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:5}})+'\n\n');res.end('data: [DONE]\n\n');
 });});
 await new Promise<void>(done=>model.listen(0,'127.0.0.1',done));let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try {
  const core=await sharedRuntime(),settings=await core.loadConfig();settings.providers={fixture:{protocol:'openai_legacy',baseUrl:'http://127.0.0.1:'+(model.address() as any).port+'/v1',apiKey:'FICTIONAL_RECOVERY_FIXTURE'}};settings.models={fixture:{provider:'fixture',model:'fixture-model'}};settings.defaultModelId='fixture';settings.defaultProvider='fixture';await core.saveConfig(settings);
  initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});host=await startHost({root,upstream:f.upstream.options});const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const bot=await api.createBot({name:'真实恢复验证员',modelId:'fixture',requestId:'real-recovery'});await api.send({roomId:bot.roomId,text:'完成测试答复'});await waiting;await host.close();host=undefined;
  // Simulate the original budget expiring while the host is offline.
  const offline=new TeamStore(root);
  try{
   const original=offline.jobs(bot.roomId)[0],key='root-work-budget:'+original.id;
   const budget=offline.state(key);assert.ok(budget?.calls);
   offline.setState(key,{...budget,deadline:Date.now()-1000});
  }finally{offline.close();}
  host=await startHost({root,upstream:f.upstream.options});await api.reconcile(bot.roomId);const before=await api.work(bot.roomId),source=before.jobs[0];assert.equal(source.state,'stopped');assert.equal(source.failure.message,'host_shutdown');assert.equal(before.recovery.canContinue,true);assert.equal(before.recovery.hostInterrupted,true);assert.equal(source.interruption.reason,'host_shutdown');
  const visibleBefore=(await api.messages({roomId:bot.roomId,after:1})).messages;assert.deepEqual(visibleBefore.map((m:any)=>m.text),['完成测试答复']);
  assert.equal((await api.teams()).rooms.find((room:any)=>room.roomId===bot.roomId).lastMessage.text,'完成测试答复');
  const raw=await f.upstream.request('broker','/rooms/'+bot.roomId+'/messages?afterSequence=0&limit=100');const stop=raw.messages.find((m:any)=>m.sourceRef?.kind==='aimp_event');assert.ok(stop);
  const internalPage=await f.upstream.messages(bot.roomId,stop.roomSequence-1,1);assert.equal(internalPage.messages.length,1);assert.equal(internalPage.messages[0].sourceRef.kind,'aimp_event');const visibleInternal=await api.messages({roomId:bot.roomId,after:stop.roomSequence-1,limit:1});assert.equal(visibleInternal.messages.length,0);assert.equal(visibleInternal.nextSequence,stop.roomSequence);assert.equal(visibleInternal.previousSequence,stop.roomSequence);
  assert.equal((await f.upstream.getTeam(bot.roomId)).messages.some((m:any)=>m.sourceRef?.kind==='aimp_event'),true);
  const continued=await api.recoverWork({roomId:bot.roomId,jobId:source.id,requestId:'resume-click'});assert.equal((await api.recoverWork({roomId:bot.roomId,jobId:source.id,requestId:'double-click'})).jobId,continued.jobId);
  let work:any;for(let n=0;n<300;n++){work=await api.work(bot.roomId);if(work.jobs[0]?.state==='delivered')break;await new Promise(done=>setTimeout(done,20));}
  assert.equal(work.jobs[0].state,'delivered',JSON.stringify(work.jobs[0]));assert.equal(work.jobs[0].recoveryOf,source.id);assert.equal(work.jobs[1].state,'stopped');
  const messages=(await api.messages({roomId:bot.roomId})).messages;assert.equal(messages.filter((m:any)=>m.workRef).length,1);
  await assert.rejects(hostRequest(root,'kteam-companion','/v1/teams/'+bot.roomId+'/recover',{jobId:source.id,requestId:'forbidden-client'}),/recovery_forbidden/);
 } finally {await host?.close();model.closeAllConnections();await new Promise<void>(done=>model.close(()=>done()));if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}
});
test('real team reconnect preserves a stopped write; explicit continuation is linked, idempotent, scoped and survives restart',async()=>{
 const f=await realUpstreams();let store=new TeamStore(f.root);
 let coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 try {
  const bot=await coordinator.createMember({name:'恢复验证员',modelId:'fixture',requestId:'recovery-member'},user),roomId=bot.roomId;
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对测试目录并完成文档'});
  store.enqueue('interrupted',roomId,String(sent.messageId));const old=store.job('interrupted');
  Object.assign(old,{state:'stopped',reason:'team_stopped',activeBotId:bot.bot.id,members:[bot.bot.id],partialText:'已完成部分测试草稿',failure:{code:'team_stopped',phase:'tool',message:'host_shutdown',evidence:'captured',at:new Date().toISOString()},toolTrace:[{type:'tool_started',name:'write',input:'fixture.txt'}]});store.save(old);
  const original=JSON.stringify(store.job(old.id));
  for(let n=0;n<3;n++){assert.equal(recovery.view(roomId,[])?.canContinue,true);assert.equal(store.jobs(roomId).length,1);}
  await assert.rejects(recovery.continue('wrong-room',{jobId:old.id,requestId:'wrong'}));
  store.pause(roomId);assert.equal(recovery.view(roomId,[])?.reason,'team_paused');await assert.rejects(recovery.continue(roomId,{jobId:old.id,requestId:'paused'}),/team_paused/);store.resume(roomId);
  const results=await Promise.all(Array.from({length:8},(_,n)=>recovery.continue(roomId,{jobId:old.id,requestId:'click-'+n})));
  assert.equal(new Set(results.map(r=>r.jobId)).size,1);assert.equal(store.jobs(roomId).length,2);
  assert.equal(JSON.stringify(store.job(old.id)),original);
  const next=store.job(results[0]!.jobId);assert.equal(next.trigger,'recovery');assert.equal(next.recoveryOf,old.id);assert.equal(next.originId,old.originId);assert.equal(next.recoveryContext.draft,undefined);assert.equal(next.recoveryContext.recentTools,undefined);assert.equal(next.calls,0);assert.equal(next.toolTrace,undefined);assert.equal(next.task,undefined);assert.deepEqual(next.recoveryBotIds,[bot.bot.id]);
  assert.equal((await f.upstream.messages(roomId,0,100)).messages.length,2);
  store.close();store=new TeamStore(f.root);coordinator=new TeamCoordinator(f.upstream,store,2,models);recovery=new WorkRecovery(f.upstream,store,coordinator);
  assert.equal((await recovery.continue(roomId,{jobId:old.id,requestId:'after-restart'})).jobId,next.id);assert.equal(store.jobs(roomId).length,2);
 } finally {store.close();await f.close();}
});

test('recovery brief verifies completed replies against their canonical source run',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models);
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const automation=new TeamAutomation(f.upstream,store,1,async input=>{
  await input.onRequest?.();
  return {text:'合成交付已核对。',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};
 },coordinator);
 try{
  const {bot,roomId}=await coordinator.createMember({name:'交付验证',modelId:'fixture',requestId:'recovery-evidence'},user);
  const complete=async(jobId:string)=>{
   const origin=await new CollaborationService(f.upstream).send({
    aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'evidence',from:LOCAL_HUMAN,
    to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对合成证据 '+jobId,
   });
   store.enqueue(jobId,roomId,String(origin.messageId));
   await automation.tick();
   const job=store.job(jobId);
   assert.equal(job.state,'delivered',JSON.stringify(job.failure));
   return job;
  };
  const unrelated=await complete('other-work'),prior=await complete('work-with-receipt');
  const receipt=prior.results[0],{messageId,taskRef}=receipt;
  prior.state='stopped';
  prior.partialText='RAW_LEGACY_DRAFT';
  prior.failure={code:'team_stopped',phase:'tool',message:'RAW_FAILURE_DETAIL'};
  prior.toolTrace=[{type:'tool_started',name:'write',input:'RAW_TOOL_PARAMETER'}];
  prior.results=[receipt,unrelated.results[0],{...receipt,messageId:'invalid-source-id'}];
  store.save(prior);

  const recovery=new WorkRecovery(f.upstream,store,coordinator);
  const next=store.job((await recovery.continue(roomId,{jobId:prior.id,requestId:'read-evidence'})).jobId);
  assert.deepEqual(Object.keys(next.recoveryContext).sort(),['reviewGroupStages','sourceJobId']);
  // Jobs already queued on older builds can carry arbitrary snapshot fields.
  next.recoveryContext.draft=prior.partialText;
  next.recoveryContext.recentTools=prior.toolTrace;
  next.recoveryContext.completedReplies=[unrelated.results[0]];
  const context=await readRecoveryContext(f.upstream,store,next);
  assert.deepEqual(context,{
   sourceJobId:prior.id,sourceState:'stopped',draftAvailable:true,reviewGroupStages:false,
   failure:{code:'team_stopped',phase:'tool'},completedReplies:[{botId:bot.id,messageId,taskRef}],
   unexecutedReply:undefined,limited:true,
  });
  assert.doesNotMatch(JSON.stringify(context),/RAW_|invalid-source-id/);
  assert.deepEqual(await readRecoveryContext(f.upstream,store,{...next,originId:unrelated.originId}),{sourceState:'unavailable',limited:true});
  assert.deepEqual(await readRecoveryContext(f.upstream,store,{...next,roomId:'another-room'}),{sourceState:'unavailable',limited:true});
  assert.equal(store.job(prior.id).partialText,'RAW_LEGACY_DRAFT');
 }finally{await automation.close();store.close();await f.close();}
});

test('recovery does not continue a revoked member, unknown live execution, newer work or unconfirmed process',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 try {
  const bot=await coordinator.createMember({name:'范围验证员',modelId:'fixture',requestId:'scope-member'},user),roomId=bot.roomId;
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'范围测试'});
  store.enqueue('old',roomId,String(sent.messageId));const job=store.job('old');Object.assign(job,{state:'unknown',reason:'host_restarted_result_unknown',activeBotId:bot.bot.id,members:[bot.bot.id],task:{taskRef:'unknown-live'}});store.save(job);
  assert.equal(recovery.view(roomId,[{taskRef:'unknown-live',state:'working'}])?.canContinue,false);
  store.setState('harness-fence:'+bot.bot.id,{reason:'native_stop_unconfirmed'});await assert.rejects(recovery.continue(roomId,{jobId:'old',requestId:'fenced'}),/native_stop_unconfirmed/);store.setState('harness-fence:'+bot.bot.id,null);
  const binding=store.binding(bot.bot.id)!;store.switchSource(bot.bot.id,null);await assert.rejects(recovery.continue(roomId,{jobId:'old',requestId:'unbound'}),/recovery_member_changed/);store.switchSource(bot.bot.id,binding);
  store.enqueue('newer',roomId,String(sent.messageId));await assert.rejects(recovery.continue(roomId,{jobId:'old',requestId:'superseded'}),/recovery_superseded/);
 } finally {store.close();await f.close();}
});

for(const distinctOrigin of [false,true])test(`safe automatic recovery ${distinctOrigin?'across requests':'within one request'} checks profile, storage exclusion and unknown approvals; persists one attempt per stale batch`,{timeout:30000},async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 try{
  const {harnessWorkspace}=await import('../src/runtime/harness.js'),{harnessLocation,acquireHarnessStorage,beginMemoryReview}=await import('../src/runtime/harness-storage.js');
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const core=await sharedRuntime();
  const member=await coordinator.createMember({name:'自动恢复验证员',modelId:'fixture',requestId:'auto-recovery'},user),roomId=member.roomId,botId=member.bot.id;
  const bot=((await f.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId),revision=bot.kteamProfile?.revision??0,cwd=harnessWorkspace(bot.kteamProfile?.workspace);
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'继续完成虚构测试事项'});
  store.enqueue('original',roomId,String(sent.messageId));const original=store.job('original');Object.assign(original,{state:'blocked',reason:'handoff_wait_expired',activeBotId:botId,members:[botId]});store.save(original);
  const current=distinctOrigin?await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'新的合成工作，不执行上一轮取消的工具。'}):sent;
  store.enqueueFollowup({id:'sixth-recovery',roomId,originId:String(current.messageId),trigger:'recovery'});const latest=store.job('sixth-recovery');Object.assign(latest,{state:'blocked',reason:'harness_session_busy',activeBotId:botId,members:[botId]});store.save(latest);
  const binding=store.binding(botId)!,scope={root:store.root,roomId,botId,bindingRevision:binding.revision,fingerprint:binding.fingerprint,profileRevision:revision};
  const {identity,directory}=harnessLocation(scope,cwd),session=new core.AgentSessionState(),calls=[{type:'tool_use',id:'pending',name:'write',input:{file_path:join(f.root,'never-written')}}];
  session.restoreSnapshot({...session.exportSnapshot(),sessionId:'kteam_'+identity,cwd,lineage:['kteam_'+identity]});session.appendAssistantBlocks(calls);
  const batch={version:1,id:'batch_'+'b'.repeat(32),ownerId:'original',state:'waiting_approval',approvalId:'tool-approval:auto-fixture',calls,results:[]};session.setToolBatch(batch);
  await new core.FileSessionStore(join(directory,'sessions')).save(session.exportSnapshot());
  const approval={id:batch.approvalId,roomId,botId,jobId:'original',bindingRevision:binding.revision,profileRevision:revision,modelFingerprint:binding.fingerprint,cwd,durable:true,batchId:batch.id,index:0,toolName:'write',input:calls[0]!.input,status:'cancelled'};
  const save=(changes:any)=>{const prior=store.operation(approval.id);store.saveOperation({...approval,...changes},prior?.revision??0);};save({profileRevision:revision+1});await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,2);
  save({status:'executing'});await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,2);
  save({});const release=acquireHarnessStorage(directory);try{await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,2);}finally{release();}
  const endReview=beginMemoryReview(store.root,roomId);try{await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,2);}finally{endReview();}
  store.pause(roomId);await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,2);store.resume(roomId);
  store.enqueueFollowup({id:'legitimate-wait',roomId,originId:'different',trigger:'peer'});const wait=store.job('legitimate-wait');wait.state='waiting';store.save(wait);
  await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,3);wait.state='delivered';store.save(wait);
  save({reason:'handoff_wait_expired'});
  if(!distinctOrigin){
   await recovery.wakeSafe();await recovery.wakeSafe();
   assert.equal(store.jobs(roomId).length,3,'the same timed-out approval must not open a new automatic run');
   assert.equal(store.operation(approval.id).reason,'handoff_wait_expired');
   assert.equal(recovery.view(roomId,[])?.canContinue,true,'a person may still continue explicitly');
   save({reason:'runtime_changed_before_execution'});
  }
  await recovery.wakeSafe();const next=store.jobs(roomId)[0];assert.equal(next.recoveryOf,latest.id);assert.equal(next.recoveryAutomatic,true);assert.equal(next.originId,String(current.messageId));if(distinctOrigin)assert.notEqual(next.originId,original.originId);assert.equal(store.jobs(roomId).length,4);
  Object.assign(next,{state:'blocked',reason:'harness_session_busy',activeBotId:botId});store.save(next);
  await recovery.wakeSafe();await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,4);
  store.close();const reopened=new TeamStore(f.root);try{await new WorkRecovery(f.upstream,reopened,coordinator).wakeSafe();assert.equal(reopened.jobs(roomId).length,4);}finally{reopened.close();}
 }finally{try{store.close();}catch{}await f.close();}
});

test('dependent queued messages do not deadlock original-work recovery and follow its new owner exactly once',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 try{const bot=await coordinator.createMember({name:'接续队列验证员',modelId:'fixture',requestId:'recover-dependency'},user),roomId=bot.roomId;const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'dependency',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'继续完成合成原工作。'});store.enqueue('parent',roomId,String(sent.messageId));const old=store.job('parent');Object.assign(old,{state:'blocked',reason:'handoff_scope_changed',activeBotId:bot.bot.id,members:[bot.bot.id]});store.save(old);
  store.enqueue('followup',roomId,'later-message');const child=store.job('followup');child.afterJobId=old.id;store.save(child);assert.equal(recovery.view(roomId,[])?.jobId,old.id);assert.equal(recovery.view(roomId,[])?.canContinue,true);
  store.enqueue('discussion',roomId,'new-discussion');const discussion=store.job('discussion');Object.assign(discussion,{state:'noop',reason:'group_discussion_dispatched'});store.save(discussion);
  assert.equal(recovery.view(roomId,[])?.jobId,old.id);
  const next=await recovery.continue(roomId,{jobId:old.id,requestId:'continue'});assert.equal(store.job('followup').afterJobId,next.jobId);assert.equal(store.claim().id,next.jobId);assert.equal(store.claim(),null);assert.equal((await recovery.continue(roomId,{jobId:old.id,requestId:'again'})).jobId,next.jobId);
  const resumed=store.job(next.jobId);resumed.state='delivered';store.save(resumed);assert.equal(store.claim().id,'followup');assert.equal(store.job(old.id).state,'blocked');
 }finally{store.close();await f.close();}
});

test('a group review interrupted by the model connection resumes once with returned stages and releases its followups after delivery',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 try{
  const owner=await coordinator.createMember({name:'收尾负责人',modelId:'fixture',requestId:'review-owner'},user);
  const worker=await coordinator.createMember({name:'验证成员',modelId:'fixture',requestId:'review-worker'},user);
  const botId=owner.bot.id;
  const {room:{roomId}}=await coordinator.createGroup({title:'收尾恢复测试',memberAgentIds:[botId,worker.bot.id],requestId:'review-group'},user);
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'group-review',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'验证完并提交改动。'});
  const actor={sessionId:'test',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()};
  const agent={...actor,requestSource:'agent',actor:{kind:'agent',logicalAgentId:botId},allowedLogicalAgentIds:[botId]};
  const originId=String(sent.messageId),stageId='work-handoff:returned-review-stage';
  const plan={mode:'work',ownerId:botId,stages:[{requests:[{botId:worker.bot.id,message:'复核测试'}],doneWhen:'给出实际运行结果'}],stageOperations:[stageId]};
  const binding=store.binding(botId)!;
  let task=f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:'group-review',act:'request',body:'fixture',payload:{kind:'task.request@1',must_understand:true,description:'fixture',deadline:new Date(Date.now()+3600000).toISOString(),expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},assignee:'agent://kteam.local/'+botId,reviewer:LOCAL_HUMAN}},actor).task;
  task=f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:task.threadId,taskRef:task.taskRef,act:'accept',body:'accept',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]}},agent).task;
  task=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId:botId,taskRef:task.taskRef,requestId:'review-interrupted',expectedRevision:task.revision,bindingRevision:binding.revision,hostFence:1})).task;
  store.enqueueFollowup({id:'review-interrupted',roomId,originId,trigger:'recovery'});
  const job=store.job('review-interrupted');
  Object.assign(job,{state:'blocked',activeBotId:botId,members:[botId],task,groupPlan:plan,finishedAt:new Date(Date.now()-10000).toISOString(),failure:{code:'model_execution_failed',phase:'model',message:'模型网络连接中断；自动恢复窗口不足或已耗尽，已停止自动续接；已完成的工作保留，可稍后继续。',evidence:'captured'}});
  store.save(job);
  const stage={id:stageId,jobId:job.id,roomId,botId,status:'returned',results:[{botId:worker.bot.id,state:'blocked',reason:'handoff_wait_expired'}]};
  store.saveOperation(stage,0);
  store.enqueue('waiting-followup',roomId,'next-message');const queued=store.job('waiting-followup');queued.afterJobId=job.id;store.save(queued);
  await recovery.wakeSafe();assert.equal(store.claim(),null,'the live broker execution still owns the task');
  assert.equal(f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:task.threadId,taskRef:task.taskRef,act:'stop',body:'fixture stop',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.stop@1',must_understand:true,reason:'fixture stop'}},actor).ok,true);
  const savedStage=store.operation(stageId);
  store.saveOperation({...savedStage,results:[{botId:worker.bot.id,state:'unknown'}]},savedStage.revision);
  await recovery.wakeSafe();assert.equal(store.claim(),null,'an unknown member result cannot be automatically continued');
  store.saveOperation(stage,store.operation(stageId).revision);
  job.toolTrace=[{type:'tool_started',name:'write'}];store.save(job);
  await recovery.wakeSafe();assert.equal(store.claim(),null,'an unresolved local tool cannot be automatically repeated');
  job.toolTrace=[];store.save(job);
  queued.state='held';store.save(queued);
  await recovery.wakeSafe();assert.equal(store.operation('work-recovery:'+job.id),null,'held input does not trigger an automatic recovery');
  queued.state='queued';store.save(queued);
  await recovery.wakeSafe();await recovery.wakeSafe();
  const next=store.claim();assert.equal(next.recoveryOf,job.id);assert.equal(next.recoveryAutomatic,true);assert.equal(next.recoveryContext.reviewGroupStages,true);
  assert.deepEqual(next.groupPlan.stageOperations,[stageId]);assert.equal(store.operation(stageId).jobId,job.id);assert.equal(store.job(queued.id).afterJobId,next.id);assert.equal(store.claim(),null);
  next.state='delivered';store.save(next);assert.equal(store.claim().id,queued.id);assert.equal(store.job(job.id).state,'blocked');
 }finally{store.close();await f.close();}
});

test('expired model admission recovers once after terminal old execution; unknown tools and explicit revocation stay blocked',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 try{
  const config=join(f.root,'model-config');mkdirSync(config);process.env.KTEAM_MODEL_CONFIG_DIR=config;
  const member=await coordinator.createMember({name:'续租恢复验证员',modelId:'fixture',requestId:'lease-recovery'},user),roomId=member.roomId,botId=member.bot.id;
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对已有结果后继续'});
  store.enqueue('lease-old',roomId,String(sent.messageId));const job=store.job('lease-old');
  const actor={sessionId:'test',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()};
  const created=f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:'thread-'+roomId,act:'request',body:'fixture',payload:{kind:'task.request@1',must_understand:true,description:'fixture',deadline:new Date(Date.now()+3600000).toISOString(),expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},assignee:'agent://kteam.local/'+botId,reviewer:LOCAL_HUMAN}},actor);
  assert.equal(created.ok,true);let task=created.task;const agent={...actor,requestSource:'agent',actor:{kind:'agent',logicalAgentId:botId},allowedLogicalAgentIds:[botId]};
  task=f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:task.threadId,taskRef:task.taskRef,act:'accept',body:'accept',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]}},agent).task;
  task=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId:botId,taskRef:task.taskRef,requestId:'real-lease-recovery',expectedRevision:task.revision,bindingRevision:store.binding(botId)!.revision,hostFence:1})).task;
  Object.assign(job,{state:'blocked',activeBotId:botId,members:[botId],task,reason:'execution_admission_unverified',finishedAt:new Date(Date.now()-10000).toISOString(),partialText:'保留的草稿',failure:{code:'execution_admission_unverified',phase:'model',evidence:'captured'},toolTrace:[]});store.save(job);
  await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1,'live task cannot restart');
  assert.equal(f.broker.aimp.submit({id:'msg_'+randomBytes(16).toString('hex'),roomId,threadId:task.threadId,taskRef:task.taskRef,act:'stop',body:'fixture stop',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.stop@1',must_understand:true,reason:'fixture stop'}},actor).ok,true);
  job.toolTrace=[{type:'tool_started',runId:'1',name:'write'}];store.save(job);await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1,'unfinished effect cannot restart');
  job.toolTrace.push({type:'tool_finished',runId:'1',name:'write',state:'completed'});job.failure.code='execution_lease_lost';store.save(job);await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1,'explicit revocation cannot auto restart');
  job.failure.code='execution_admission_unverified';store.save(job);store.pause(roomId);await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1);store.resume(roomId);
  const bot=((await f.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId),binding=store.binding(botId)!,cwd=(await import('../src/runtime/harness.js')).harnessWorkspace(bot.kteamProfile?.workspace);
  job.harness={cwd};job.toolTrace=[{type:'tool_started',runId:'before-approval',name:'write'},{type:'run_suspended',runId:'before-approval'}];store.save(job);
  const {harnessLocation,acquireHarnessStorage}=await import('../src/runtime/harness-storage.js'),core=await sharedRuntime(),{identity,directory}=harnessLocation({root:store.root,roomId,botId,bindingRevision:binding.revision,fingerprint:binding.fingerprint},cwd),session=new core.AgentSessionState();
  session.restoreSnapshot({...session.exportSnapshot(),sessionId:'kteam_'+identity,cwd,lineage:['kteam_'+identity]});session.appendUserText(job.originId);session.appendAssistantBlocks([{type:'tool_use',id:'approved-call',name:'write',input:{file_path:join(f.root,'fixture.txt')}}]);
  const sessions=new core.FileSessionStore(join(directory,'sessions'));await sessions.save(session.exportSnapshot());
  store.saveOperation({id:'tool-approval:completed-admission',jobId:job.id,roomId,botId,durable:true,status:'completed',toolName:'write',bindingRevision:binding.revision,profileRevision:bot.kteamProfile?.revision??0,modelFingerprint:binding.fingerprint},0);
  await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1,'approval alone is not an execution result');
  session.appendUserToolResults([{type:'tool_result',tool_use_id:'approved-call',content:'actual checkpoint result'}]);await sessions.save(session.exportSnapshot());
  const release=acquireHarnessStorage(directory);try{await recovery.wakeSafe();assert.equal(store.jobs(roomId).length,1,'live runtime storage owner prevents recovery');}finally{release();}
  await recovery.wakeSafe();await recovery.wakeSafe();const next=store.jobs(roomId)[0];assert.equal(store.jobs(roomId).length,2);assert.equal(next.recoveryOf,job.id);assert.equal(next.recoveryAutomatic,true);assert.equal(next.recoveryContext.draft,undefined);assert.equal((await readRecoveryContext(f.upstream,store,next)).draftAvailable,true);assert.equal(next.task,undefined);assert.equal(next.toolTrace,undefined);
 }finally{
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  store.close();await f.close();
 }
});

test('automatic recovery limit survives a manual continuation and a host restart, with no orphan operation',async()=>{
 const f=await realUpstreams();let store=new TeamStore(f.root);
 try{
  let coordinator=new TeamCoordinator(f.upstream,store,1,models),recovery=new WorkRecovery(f.upstream,store,coordinator);
  const member=await coordinator.createMember({name:'恢复次数验证员',modelId:'fixture',requestId:'count-member'},user);
  const roomId=member.roomId,botId=member.bot.id;
  const sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,
   thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对合成记录'});
  store.enqueue('original',roomId,String(sent.messageId));
  const stop=(id:string)=>store.save({...store.job(id),state:'blocked',reason:'harness_session_busy',activeBotId:botId,members:[botId]});
  stop('original');
  const original=store.job('original');
  store.save({...original,stopCause:'manual'});
  await assert.rejects(recovery.continue(roomId,{jobId:'original',requestId:'while-stopped'},'retry-test:stopped'),/recovery_unavailable/);
  assert.ok(!store.operation('automatic-recovery-count:original'));
  store.save(original);
  const process=store.saveOperation({id:'harness-process:original:probe',state:'stopped',pid:123456},0);
  await assert.rejects(recovery.continue(roomId,{jobId:'original',requestId:'stale-pid'}),/recovery_waiting_stop/);
  store.saveOperation({...process,stopConfirmed:true},process.revision);
  const first=await recovery.continue(roomId,{jobId:'original',requestId:'auto-one'},'retry-test:first');
  stop(first.jobId);
  const explicit=await recovery.continue(roomId,{jobId:first.jobId,requestId:'manual'});
  stop(explicit.jobId);
  store.close();store=new TeamStore(f.root);
  coordinator=new TeamCoordinator(f.upstream,store,1,models);recovery=new WorkRecovery(f.upstream,store,coordinator);
  const second=await recovery.continue(roomId,{jobId:explicit.jobId,requestId:'auto-two'},'retry-test:second');
  stop(second.jobId);
  await assert.rejects(recovery.continue(roomId,{jobId:second.jobId,requestId:'auto-three'},'retry-test:third'),/handoff_budget_exhausted/);
  assert.ok(!store.operation('retry-test:third'));
  assert.equal(store.operation('automatic-recovery-count:original').count,2);
  assert.equal(store.jobs(roomId).length,4);
 } finally {store.close();await f.close();}
});
