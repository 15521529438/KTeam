import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve,join} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ConversationService} from '../src/service/conversation.js';
import {TeamAutomation} from '../src/service/automation.js';
import {Routines} from '../src/service/routines.js';
import {AgentLinks} from '../src/service/agent-links.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {KTeamError} from '../src/errors.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {sharedRuntime,modelIdentity,nativeTurn} from '../src/runtime/native.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
async function setup(){const f=await realUpstreams(),config=join(f.root,'config');mkdirSync(config);const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=config;const dataRoot=join(f.root,'host-data');mkdirSync(dataRoot);const store=new TeamStore(dataRoot),coordinator=new TeamCoordinator(f.upstream,store,1,models),member=await coordinator.createMember({name:'周报负责人',modelId:'fixture',requestId:'routine-bot'},{requestSource:'user'});return {...f,store,coordinator,member,async end(){store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};}
const input=(f:any,now:number,requestId='routine-one')=>({roomId:f.member.roomId,botId:f.member.bot.id,name:'核对材料形成周报',prompt:'阅读本会话资料并生成周报，结果回到本群。',schedule:{kind:'interval',startAt:now+60000,minutes:15},timeZone:'Asia/Shanghai',maxRuns:3,endAt:null,enabled:true,expectedRevision:0,requestId,overlap:'skip'});
test('read-only trial summarizes aggregate state without exposing the routine prompt or executing a model-requested write',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await setup(),file=join(f.root,'should-not-exist.txt'),approvals=new ToolApprovals(f.store);
 const requests:any[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  requests.push(JSON.parse(body));
  const tool=requests.length===2;
  const delta=tool?{tool_calls:[{index:0,id:'ignored-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:file,content:'should not write'})}}]}:
   {role:'assistant',content:'本会话的工作状态已汇总。'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  res.end('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'fixture',choices:[{index:0,delta,finish_reason:tool?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
 });
 let automation:TeamAutomation|undefined;
 try{
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const runtime=await sharedRuntime(),config=await runtime.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture-not-a-secret',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';
  writeFileSync(join(process.env.KTEAM_MODEL_CONFIG_DIR!,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,f.store,1,{catalog:models.catalog,identity:modelIdentity});
  const member=await coordinator.createMember({name:'只读试运行成员',modelId:'fixture',requestId:'readonly-routine-member'},{requestSource:'user'});
  automation=new TeamAutomation(f.upstream,f.store,1,nativeTurn,coordinator,undefined,undefined,approvals);
  const {routine}=await automation.routines.save({...input({member},Date.now()),enabled:false,prompt:'ROUTINE_PRIVATE_PROMPT'});
  const request={roomId:member.roomId,id:routine.id,expectedRevision:routine.revision,mode:'read-only'};
  const first=await automation.routines.trial({...request,requestId:'read-only-first'});
  await assert.rejects(automation.routines.trial({...request,mode:undefined,requestId:'read-only-first'}),/routine_request_conflict/);
  await automation.tick();
  assert.equal(f.store.job(first.jobId).state,'delivered');
  const second=await automation.routines.trial({...request,requestId:'read-only-second'});
  await automation.tick();
  assert.equal(f.store.job(second.jobId).reason,'routine_readonly_tool_refused');
  assert.equal(requests.length,2);
  for(const request of requests){
   assert.ok(!request.tools?.length);
   assert.doesNotMatch(JSON.stringify(request),/ROUTINE_PRIVATE_PROMPT/);
  }
  assert.equal(existsSync(file),false);
  assert.equal(approvals.list().length,0);
  assert.equal((await automation.routines.list(member.roomId)).items[0]!.runCount,0);
 }finally{
  approvals.close();
  await automation?.close();
  server.closeAllConnections();
  await new Promise<void>(done=>server.close(()=>done()));
  await f.end();
 }
});
test('named routines persist definitions, deduplicate saves and due keys, and never catch up missed runs',async()=>{
 const f=await setup();let now=Date.now(),changed=0;const routines=new Routines(f.upstream,f.store,()=>now,()=>changed++);
 try{const request=input(f,now),saved=await routines.save(request),row=saved.routine;
  assert.equal((await routines.save(request)).reused,true);assert.equal(changed,1);
  await assert.rejects(routines.save({...request,name:'different'}),/routine_request_conflict/);
  await assert.rejects(routines.save({...request,id:row.id,requestId:'stale',expectedRevision:0}),/routine_changed/);
  await routines.wake();assert.equal(f.store.jobs().length,0);
  now+=61000;await Promise.all([routines.wake(),routines.wake()]);assert.equal(f.store.jobs().length,1);assert.equal(f.store.operationsWithPrefix('routine-run:').length,1);
  const afterDue=f.store.operation(row.id);await routines.save(request);assert.equal(f.store.operation(row.id).nextAt,afterDue.nextAt);assert.equal(changed,1);
  const first=f.store.jobs()[0];first.state='delivered';f.store.save(first);
  now+=3600000;await routines.wake();assert.equal(f.store.jobs().length,1);assert.equal(f.store.operationsWithPrefix('routine-run:')[0].outcome,'missed');
  const listed=(await routines.list(f.member.roomId)).items[0]!;assert.ok(listed.nextAt>now);assert.equal(listed.runCount,1);
  const reopened=new TeamStore(f.store.root);try{assert.equal(new Routines(f.upstream,reopened,()=>now).assertJob({...first,trigger:undefined}),undefined);assert.equal((await new Routines(f.upstream,reopened).list(f.member.roomId)).items[0]!.runs.length,2);}finally{reopened.close();}
 }finally{await f.end();}
});
test('a built-in model switch preserves routine schedules and runs queued work once with the new model',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await setup();let now=Date.now(),automation:TeamAutomation|undefined;
 const identity=async(modelId:string)=>({model:modelId,fingerprint:modelId});
 const coordinator=new TeamCoordinator(f.upstream,f.store,1,{catalog:models.catalog,identity});
 const links=new AgentLinks(f.upstream,f.store,coordinator,()=>now,identity);
 try{
  const called:string[]=[];
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{
   await turn.onRequest?.();called.push(turn.modelId);
   return {text:'新模型已完成例行检查。',model:turn.modelId,fingerprint:turn.modelId,usage:{inputTokens:1,outputTokens:1}};
  },coordinator,undefined,undefined,undefined,undefined,undefined,()=>now);
  const request=input(f,now),routines=automation.routines;
  const {routine}=await routines.save(request);
  const paused=(await routines.save({...request,enabled:false,requestId:'manually-paused'})).routine;
  now=routine.nextAt!+1;
  await routines.wake();
  const queued=f.store.jobs()[0],schedule=f.store.operation(routine.id);
  await assert.rejects(links.useSystem({botId:request.botId,modelId:'next-model',expectedFingerprint:'wrong'}),/model_binding_changed/);
  assert.equal(f.store.operation(routine.id).revision,schedule.revision);
  await links.useSystem({botId:request.botId,modelId:'next-model',expectedFingerprint:'next-model'});
  const switched=f.store.operation(routine.id);
  assert.equal(switched.enabled,true);
  assert.equal(switched.nextAt,schedule.nextAt);
  assert.equal(switched.runCount,schedule.runCount);
  assert.equal(f.store.operation(paused.id).reason,'user_paused');
  await automation.tick();
  assert.deepEqual(called,['next-model']);
  const delivered=f.store.job(queued.id);
  assert.equal(delivered.state,'delivered');
  assert.match((await f.upstream.conversationMessage(request.roomId,delivered.results[0].messageId)).message.text,/新模型已完成/);

  now=switched.nextAt+1;
  const sourceGate='source-changing:'+request.botId;
  f.store.setState(sourceGate,{instanceId:'model-switch-in-progress'});
  await routines.wake();
  assert.equal(f.store.operation(routine.id).nextAt,switched.nextAt);
  assert.equal(f.store.operation(routine.id).enabled,true);
  assert.equal(f.store.jobs().length,1);
  await links.useSystem({botId:request.botId,modelId:'third-model',expectedFingerprint:'third-model'});
  f.store.setState(sourceGate,null);
  assert.throws(()=>routines.assertJob(delivered),/routine_scope_changed/);
  await automation.tick();await automation.tick();
  assert.deepEqual(called,['next-model','third-model']);
  assert.equal(f.store.operation(routine.id).runCount,2);

  now=f.store.operation(routine.id).nextAt+1;
  f.store.switchSource(request.botId,null,'external');
  await automation.tick();
  assert.equal(f.store.operation(routine.id).reason,'routine_scope_changed');
  assert.equal(f.store.operation(routine.id).enabled,false);
  assert.deepEqual(called,['next-model','third-model']);
 }finally{links.close();await automation?.close();await f.end();}
});
test('pause wins over an awaited due snapshot, and source read failures back off without advancing a successful cursor',async()=>{
 const f=await setup();let now=Date.now();const routines=new Routines(f.upstream,f.store,()=>now);
 try{const created=await routines.save(input(f,now)),before=f.store.operation(created.routine.id);now+=61000;
  const membership=f.upstream.membership.bind(f.upstream);let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(resolve=>release=resolve),seen=new Promise<void>(resolve=>entered=resolve);let held=false;
  f.upstream.membership=async(roomId:string)=>{if(!held){held=true;entered();await gate;}return membership(roomId);};
  const waking=routines.wake();await seen;await routines.save({...input(f,now),id:before.id,expectedRevision:before.revision,enabled:false,requestId:'pause-before-enqueue'});release();await waking;
  assert.equal(f.store.jobs().length,0);assert.equal(f.store.operation(before.id).enabled,false);
  f.upstream.membership=membership;const paused=f.store.operation(before.id);await routines.save({...input(f,now),id:paused.id,expectedRevision:paused.revision,requestId:'resume-new-future'});const resumed=f.store.operation(paused.id);now=resumed.nextAt+1;
  f.upstream.membership=async()=>{throw new KTeamError('upstream_unavailable',503);};await routines.wake();const failed=f.store.operation(paused.id);assert.equal(failed.nextAt,resumed.nextAt);assert.equal(failed.runCount,0);assert.ok(failed.retryAt>now);assert.equal(f.store.jobs().length,0);
  f.upstream.membership=membership;await routines.wake();assert.equal(f.store.jobs().length,0);now=failed.retryAt;await routines.wake();assert.equal(f.store.jobs().length,1);
 }finally{await f.end();}
});
test('routines skip overlapping work, freeze uncertain results, require explicit future resumption, and obey run limits',async()=>{
 const f=await setup();let now=Date.now();const routines=new Routines(f.upstream,f.store,()=>now);
 try{const saved=await routines.save({...input(f,now),maxRuns:2});now+=61000;await routines.wake();const first=f.store.jobs()[0];first.state='running';f.store.save(first);
  now+=15*60000;await routines.wake();assert.equal(f.store.jobs().length,1);assert.equal(f.store.operationsWithPrefix('routine-run:')[0].outcome,'overlap');
  first.state='unknown';f.store.save(first);now+=15*60000;await routines.wake();const frozen=f.store.operation(saved.routine.id);assert.equal(frozen.enabled,false);assert.equal(frozen.reason,'routine_result_needs_review');
  await routines.save({...input(f,now),id:frozen.id,expectedRevision:frozen.revision,maxRuns:2,requestId:'reviewed-future-only'});now+=61000;await routines.wake();assert.equal(f.store.jobs().length,2);assert.equal(f.store.operation(frozen.id).nextAt,null);assert.equal(f.store.operation(frozen.id).runCount,2);assert.equal(f.store.job(first.id).state,'unknown');
  const last=f.store.operation(frozen.id);await assert.rejects(routines.save({...input(f,now),id:last.id,expectedRevision:last.revision,maxRuns:2,requestId:'over-limit'}),/routine_limit_reached/);
 }finally{await f.end();}
});
test('routine notes cite only the delivered reply, coalesce drafts and keep concurrent edits',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await setup(),notes=new ConversationService(f.root,f.upstream,f.store),roomId=f.member.roomId;
 let now=Date.now(),turns=0;
 const automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{
  await turn.onRequest?.();turns++;
  const tool=turn.tools!.find(t=>t.definition.name==='update_shared_context');
  assert.ok(tool);
  const expectedRevision=turns-1;
  const submit=(text:string,revision=expectedRevision)=>tool.execute({text,expectedRevision:revision},{});
  assert.equal(JSON.parse(await submit('stale',99)).code,'conversation_revision_conflict');
  await assert.rejects(tool.execute({text:'forged',expectedRevision,sourceMessageIds:['another-room']},{}));
  for(const text of ['draft','final']){
   const result=JSON.parse(await submit(text));
   assert.equal(result.status,'pending_reply');assert.equal(result.verified,false);
  }
  assert.equal((await notes.data(roomId)).shared.revision,expectedRevision);
  if(turns===2)await notes.shared(roomId,{text:'concurrent edit',requestId:'edit-before-delivery',expectedRevision});
  return {text:'本轮周报 '+turns,model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
 },f.coordinator,undefined,notes,undefined,undefined,undefined,()=>now);
 try{
  await automation.routines.save(input(f,now));now+=61000;
  await automation.tick();await automation.tick();
  const first=f.store.jobs()[0],shared=(await notes.data(roomId)).shared;
  assert.equal(first.state,'delivered',JSON.stringify(first.failure));
  assert.equal(shared.revision,1,JSON.stringify(first.toolTrace?.at(-1)));
  assert.equal(shared.text,'final');assert.deepEqual(shared.sourceMessageIds,[first.results[0].messageId]);
  now+=900000;await automation.tick();await automation.tick();
  const second=f.store.jobs()[0],latest=(await notes.data(roomId)).shared;
  assert.equal(second.state,'delivered',JSON.stringify(second.failure));assert.equal(turns,2);
  assert.equal(latest.text,'concurrent edit');assert.equal(latest.revision,2);
  assert.equal(second.toolTrace.at(-1).code,'conversation_revision_conflict');
  const replies=(await f.upstream.messages(roomId,0,100)).messages.filter((m:any)=>m.sourceRef?.kind==='aimp_reply');
  assert.deepEqual(replies.map((m:any)=>m.messageId),[first.results[0].messageId,second.results[0].messageId]);
 }finally{await automation.close();await f.end();}
});
test('a due routine uses the original AIMP queue and real file tool, delivers one answer, and rejects stale profiles',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await setup();let now=Date.now(),turns=0;let automation:TeamAutomation|undefined;
 try{const workspace=join(f.root,'materials');mkdirSync(workspace);writeFileSync(join(workspace,'weekly.md'),'合成周报材料：本周完成两项核对，剩余一项待确认。');await saveBotProfile(f.upstream,f.store,{botId:f.member.bot.id,expectedRevision:0,description:'核对周报',instructions:'使用真实材料',participation:'mentions',workspace,followup:false});
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{turns++;await turn.onRequest?.();const prompt=JSON.parse(turn.prompt);assert.equal(prompt.routine.source,'用户在KTeam设置的例行任务');assert.match(turn.system,/本轮由 KTeam 例行任务触发/);assert.equal(prompt.executionStatus.routines[0].name,'核对材料形成周报');assert.equal(prompt.executionStatus.routines[0].prompt,undefined);const tool=turn.tools!.find(tool=>tool.definition.name==='read');assert.ok(tool);const result=await tool.execute({file_path:join(workspace,'weekly.md')},{});assert.match(result,/合成周报材料/);return {text:'已核对周报材料：完成两项，剩余一项待确认。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator,undefined,undefined,undefined,undefined,undefined,()=>now);
  await automation.routines.save({...input(f,now),schedule:{kind:'once',at:now+60000},maxRuns:1});now+=61000;await automation.tick();assert.equal(turns,1,JSON.stringify(f.store.jobs()));const job=f.store.jobs()[0];assert.equal(job.trigger,'routine');assert.equal(job.state,'delivered',JSON.stringify(job));assert.equal(job.toolTrace[0].name,'read');assert.ok(job.results[0].messageId);assert.match((await f.upstream.conversationMessage(f.member.roomId,job.results[0].messageId)).message.text,/完成两项/);await automation.tick();assert.equal(turns,1);
  await automation.routines.save(input(f,now,'profile-fence'));now+=61000;await automation.routines.wake();await saveBotProfile(f.upstream,f.store,{botId:f.member.bot.id,expectedRevision:1,description:'新职责',instructions:'不同范围',participation:'auto',workspace,followup:false});await automation.tick();assert.equal(turns,1);assert.equal(f.store.jobs()[0].reason,'routine_scope_changed');
 }finally{await automation?.close();await f.end();}
});
test('a group routine can consult a real member, requires an explicit write approval, and leaves an actual report',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await setup(),approvals=new ToolApprovals(f.store);let now=Date.now(),automation:TeamAutomation|undefined,turns=0;
 try{const reviewer=await f.coordinator.createMember({name:'报告审阅员',modelId:'fixture',requestId:'routine-reviewer'},{requestSource:'user'}),group=await f.coordinator.createGroup({title:'合成周报团队',memberAgentIds:[f.member.bot.id,reviewer.bot.id],requestId:'routine-team'},{requestSource:'user'}),workspace=join(f.root,'reports');mkdirSync(workspace);
  await saveBotProfile(f.upstream,f.store,{botId:f.member.bot.id,expectedRevision:0,description:'周报',instructions:'按来源写报告',participation:'mentions',workspace,followup:false});
  const report=join(workspace,'weekly-report.html');
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{await turn.onRequest?.();turns++;
   const prompt=JSON.parse(turn.prompt);if(prompt.sourceConversation?.routine){
    assert.equal(prompt.sourceConversation.routine,true);
    assert.equal(prompt.sourceConversation.userMessage,undefined);
    assert.deepEqual(prompt.sourceConversation.history,[]);
    assert.equal(turn.tools?.length,0);
    return {text:'审阅意见：请标明合成资料及待确认项。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}
   const contact=turn.tools!.find(tool=>tool.definition.name==='contact_bot')!;assert.ok(contact);const reply=JSON.parse(await contact.execute({botId:reviewer.bot.id,message:'请审阅周报范围。',wait:true},{}));assert.equal(reply.completed,true);
   const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85}),async*stream(){yield {type:'done'};}};const owner=await turn.prepareRuntime!(adapter,'fixture',turn.system,turn.tools!);try{const written=await owner.runOwned(()=>owner.registry.executeTool('write',{file_path:report,content:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>合成项目周报</title><h1>合成项目周报</h1><p>本周已核对两项，剩余一项待确认。此为合成验收资料。</p></html>'}));assert.match(String(written),/已写入/,String(written));}finally{await owner.close();}
   return {text:'已结合审阅意见生成合成项目周报 weekly-report.html，待你验收。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
  },f.coordinator,undefined,undefined,approvals,undefined,undefined,()=>now);
  await automation.routines.save({...input(f,now),roomId:group.room.roomId,maxRuns:1,schedule:{kind:'once',at:now+60000}});now+=61000;const work=automation.tick();
  const deadline=Date.now()+(process.platform==='win32'?60000:10000);while(!approvals.list().length&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));const pending=approvals.list()[0];assert.ok(pending,JSON.stringify(f.store.jobs()));assert.equal(pending.toolName,'write');assert.equal(pending.sourceRoomId,group.room.roomId);assert.equal(pending.roomId,group.room.roomId);assert.equal(approvals.permissions.list().length,0);
  await approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_once'});await work;assert.equal(turns,2);const job=f.store.jobs(group.room.roomId)[0];assert.equal(job.state,'delivered',JSON.stringify(job));assert.match(readFileSync(report,'utf8'),/合成项目周报/);assert.ok(job.results[0].messageId);assert.equal(approvals.permissions.list().length,0);
 }finally{approvals.close();await automation?.close();await f.end();}
});
test('routine semantic routes require the KTeam user client and real Room membership',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host');initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});const host=await startHost({root,upstream:f.upstream.options});
 try{await assert.rejects(hostRequest(root,'kteam-companion','/v1/routines?roomId=missing'),/user_action_required/);for(const route of ['/v1/routines','/v1/routines/remove','/v1/routines/pause','/v1/routines/trial'])await assert.rejects(hostRequest(root,'kteam-companion',route,{requestSource:'user'}),/user_action_required/);await assert.rejects(hostRequest(root,'kteam-main','/v1/routines?roomId=missing'),/routine_scope_denied/);await assert.rejects(hostRequest(root,'kteam-main','/v1/routines',{requestSource:'user'}),/unknown_field/);}
 finally{await host.close();await f.close();}
});
test('pausing a routine during its real approval stops the old write and rejects the late approval',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await setup(),approvals=new ToolApprovals(f.store);let now=Date.now(),automation:TeamAutomation|undefined;
 try{const workspace=join(f.root,'pause-work');mkdirSync(workspace);await saveBotProfile(f.upstream,f.store,{botId:f.member.bot.id,expectedRevision:0,description:'暂停检查',instructions:'真实执行',participation:'auto',workspace,followup:false});
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{await turn.onRequest?.();const adapter={getModelName:()=> 'fixture',getModelPolicy:()=>({contextLimit:200000,compactThreshold:0.85}),async*stream(){yield {type:'done'};}},owner=await turn.prepareRuntime!(adapter,'fixture',turn.system,turn.tools!);try{await owner.runOwned(()=>owner.registry.executeTool('write',{file_path:join(workspace,'must-not-exist.html'),content:'must not write'}));}finally{await owner.close();}return {text:'must not publish',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator,undefined,undefined,approvals,undefined,undefined,()=>now);
  const request=input(f,now),saved=await automation.routines.save(request);now+=61000;const work=automation.tick();const deadline=Date.now()+(process.platform==='win32'?60000:10000);while(!approvals.list().length&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));const pending=approvals.list()[0];assert.ok(pending);const row=f.store.operation(saved.routine.id);
  await automation.routines.pause({roomId:request.roomId,id:row.id,expectedRevision:row.revision});await work;
  assert.equal(f.store.jobs()[0].state,'stopped');assert.equal(approvals.list().length,0);await assert.rejects(approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_once'}),/tool_approval_expired/);assert.throws(()=>readFileSync(join(workspace,'must-not-exist.html')),/ENOENT/);assert.equal((await f.upstream.messages(f.member.roomId,0,100)).messages.some((message:any)=>message.text==='must not publish'),false);
 }finally{approvals.close();await automation?.close();await f.end();}
});
test('an occurrence that expires in the original queue stays quiet and does not freeze the next valid cycle',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await setup();let now=Date.now(),turns=0,automation:TeamAutomation|undefined;
 try{const routines=new Routines(f.upstream,f.store,()=>now);await routines.save(input(f,now));now+=61000;await routines.wake();const first=f.store.jobs()[0];now+=600000;
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{await turn.onRequest?.();turns++;return {text:'当前周期已核对。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator,undefined,undefined,undefined,undefined,undefined,()=>now);
  await automation.tick();assert.equal(turns,0);assert.equal(f.store.job(first.id).state,'noop');assert.equal(f.store.job(first.id).reason,'routine_missed');
  now=f.store.operationsWithPrefix('routine:')[0].nextAt+1;await automation.tick();assert.equal(turns,1);assert.equal(f.store.jobs()[0].state,'delivered');
 }finally{await automation?.close();await f.end();}
});

test('interrupted routine recovers from its scheduler receipt, delivers once and remains linked for the next cycle',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await setup();let now=Date.now(),turns=0,automation:TeamAutomation|undefined;
 try{
  const {WorkRecovery}=await import('../src/service/work-recovery.js');
  const notes=new ConversationService(f.root,f.upstream,f.store);
  automation=new TeamAutomation(f.upstream,f.store,1,async turn=>{
   turns++;await turn.onRequest?.();
   if(turns<=2){
    const tool=turn.tools!.find(t=>t.definition.name==='update_shared_context');
    assert.ok(tool);
    const result=await tool.execute({text:turns===1?'undelivered':'recovered',expectedRevision:0},{});
    assert.equal(JSON.parse(result).status,'pending_reply');
   }
   if(turns===1)throw new KTeamError('model_response_incomplete');
   const prompt=JSON.parse(turn.prompt);assert.equal(prompt.currentMessage,'阅读本会话资料并生成周报，结果回到本群。');assert.equal(prompt.routine.source,'用户在KTeam设置的例行任务');return {text:'已核对原例行任务并完成报告。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator,undefined,notes,undefined,undefined,undefined,()=>now);
  const saved=await automation.routines.save(input(f,now));now+=61000;await automation.tick();const original=f.store.jobs()[0];assert.equal(original.state,'blocked');assert.ok(original.originId.startsWith('routine-run:'));
  await assert.rejects(f.upstream.conversationMessage(f.member.roomId,original.originId),/room_scope_mismatch/);
  assert.equal((await notes.data(original.roomId)).shared.revision,0);
  const recovery=new WorkRecovery(f.upstream,f.store,f.coordinator);
  await assert.rejects(recovery.continue('foreign',{jobId:original.id,requestId:'wrong-room'}),/recovery_unavailable|conversation_not_managed/);
  const run=f.store.operation(original.originId);f.store.saveOperation({...run,jobId:'forged-owner'},run.revision);
  await assert.rejects(recovery.continue(original.roomId,{jobId:original.id,requestId:'forged'}),/routine_scope_changed/);
  const changed=f.store.operation(run.id);f.store.saveOperation({...run},changed.revision);
  const resumed=await recovery.continue(original.roomId,{jobId:original.id,requestId:'continue'});assert.equal((await recovery.continue(original.roomId,{jobId:original.id,requestId:'double-click'})).jobId,resumed.jobId);
  const next=f.store.job(resumed.jobId);assert.deepEqual(next.routine,original.routine);assert.equal(next.originId,original.originId);
  const active=(await automation.routines.list(original.roomId)).items[0]!;
  assert.equal(active.activeJobId,next.id);
  assert.equal(active.canReplace,false);
  const trial={id:active.id,roomId:original.roomId,expectedRevision:active.revision};
  await assert.rejects(automation.routines.trial({...trial,requestId:'cannot-reset',onActive:'cancel',cancelJobId:next.id}),/routine_result_needs_review/);
  assert.equal((await automation.routines.trial({...trial,requestId:'observe',onActive:'wait',waitJobId:next.id})).jobId,next.id);
  await automation.tick();assert.equal(f.store.job(next.id).state,'delivered',JSON.stringify(f.store.job(next.id)));assert.equal(turns,2);await automation.tick();assert.equal(turns,2);
  const shared=(await notes.data(original.roomId)).shared;
  assert.equal(shared.revision,1);assert.equal(shared.text,'recovered');
  assert.deepEqual(shared.sourceMessageIds,[f.store.job(next.id).results[0].messageId]);
  const listing=(await automation.routines.list(original.roomId)).items.find(item=>item.id===saved.routine.id)!;assert.equal(listing.needsReview,false);assert.equal(listing.runs[0]!.jobId,next.id);assert.equal(listing.runCount,1);
  now=f.store.operation(saved.routine.id).nextAt+1;await automation.tick();assert.equal(turns,3);assert.equal(f.store.operation(saved.routine.id).runCount,2);
  const latest=f.store.jobs()[0];latest.state='blocked';f.store.save(latest);await automation.routines.pause({roomId:latest.roomId,id:saved.routine.id,expectedRevision:f.store.operation(saved.routine.id).revision});
  await assert.rejects(recovery.continue(latest.roomId,{jobId:latest.id,requestId:'paused'}),/routine_scope_changed/);
 }finally{await automation?.close();await f.end();}
});

test('a paused routine trial uses one work receipt without advancing the recurring schedule',async()=>{
 const f=await setup();let now=Date.now();
 const routines=new Routines(f.upstream,f.store,()=>now);
 try{
  const {routine}=await routines.save({...input(f,now),enabled:false});
  const request={roomId:f.member.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'trial-once'};
  const [first,second]=await Promise.all([routines.trial(request),routines.trial(request)]);
  assert.equal(first.jobId,second.jobId);
  assert.equal(Number(first.reused)+Number(second.reused),1);
  assert.equal(f.store.jobs().length,1);
  await assert.rejects(routines.trial({...request,requestId:'second-trial'}),/routine_run_active/);
  await assert.rejects(routines.trial({...request,roomId:'other-room'}),/routine_not_found/);
  await assert.rejects(routines.trial({...request,expectedRevision:0}),/routine_request_conflict/);
  const job=f.store.job(first.jobId);
  await routines.admit(job);
  const listed=(await routines.list(f.member.roomId)).items[0]!;
  assert.equal(listed.runs[0]?.trial,true);
  assert.equal(listed.nextAt,null);
  assert.equal(listed.runCount,0);
  assert.equal(listed.enabled,false);
  job.state='unknown';f.store.save(job);
  now+=60000;
  await assert.rejects(routines.trial({...request,requestId:'uncertain-trial'}),/routine_result_needs_review/);
 }finally{await f.end();}
});
test('run now never opens a second parallel run: it either waits for or explicitly cancels the active one',async()=>{
 const f=await setup();let now=Date.now();const stoppedJobs:string[]=[];
 const stopRun=async(roomId:string,jobId:string)=>{const job=f.store.job(jobId);assert.equal(job.roomId,roomId);stoppedJobs.push(jobId);job.state='stopped';job.stopCause='manual';job.finishedAt=new Date().toISOString();f.store.save(job);return {ok:true};};
 const routines=new Routines(f.upstream,f.store,()=>now,()=>{},stopRun);
 const request=(requestId:string,extra:Record<string,unknown>={})=>({roomId:f.member.roomId,id:'',expectedRevision:0,requestId,...extra});
 try{
  const created=await routines.save(input(f,now)),routine=created.routine;
  assert.equal(routine.taskKind,'ai');
  assert.equal(routine.continuation,'thread');
  assert.equal(routine.threadId,'routine-'+routine.id);
  assert.equal(f.store.operation(routine.id).threadId,routine.threadId);
  const base={...request('run-now-a'),id:routine.id,expectedRevision:routine.revision};
  const first=await routines.trial(base);
  assert.equal(f.store.job(first.jobId).state,'queued');
  assert.equal(f.store.job(first.jobId).routine.taskKind,'ai');
  assert.equal(f.store.job(first.jobId).routine.continuation,'thread');
  const waiting=await routines.trial({...base,requestId:'run-now-b',onActive:'wait'});
  assert.deepEqual(waiting,{ok:true,waiting:true,reused:true,jobId:first.jobId});
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,1);
  await assert.rejects(routines.trial({...base,requestId:'run-now-c'}),/routine_run_active/);
  await assert.rejects(routines.trial({...base,requestId:'run-now-d',onActive:'cancel'}),/routine_invalid/);
  const running=f.store.job(first.jobId);running.state='running';f.store.save(running);
  const started=await routines.trial({...base,requestId:'run-now-e',onActive:'cancel',cancelJobId:first.jobId});
  assert.deepEqual(stoppedJobs,[first.jobId]);
  assert.equal(f.store.job(first.jobId).state,'stopped');
  assert.equal(f.store.job(started.jobId).state,'queued');
  const runs=f.store.operationsWithPrefix('routine-run:');
  assert.equal(runs.length,2);
  assert.equal(runs.filter(run=>{const job=f.store.job(run.jobId);return job&&['queued','running','routing','waiting','stopping','paused'].includes(job.state);}).length,1);
  const listed=(await routines.list(f.member.roomId)).items[0]!;
  assert.equal(listed.taskKind,'ai');
  assert.equal(listed.continuation,'thread');
  assert.equal(listed.runs.filter(run=>run.state==='queued').length,1);
 }finally{await f.end();}
});

test('a stale, conflicting or read-only trial never cancels queued work and each action has a stable receipt',async()=>{
 const f=await setup(),routines=new Routines(f.upstream,f.store);
 try{
  const {routine}=await routines.save(input(f,Date.now()));
  const initial={roomId:routine.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'first'};
  const first=await routines.trial(initial);
  const cancel={...initial,requestId:'replace',onActive:'cancel',cancelJobId:first.jobId};
  await assert.rejects(routines.trial({...cancel,expectedRevision:0}),/routine_changed/);
  await assert.rejects(routines.trial({...cancel,requestId:initial.requestId}),/routine_request_conflict/);
  await assert.rejects(routines.trial({...cancel,mode:'read-only'}),/routine_invalid/);
  await assert.rejects(routines.trial({...cancel,cancelJobId:'other'}),/routine_run_not_active/);
  await assert.rejects(routines.trial({...cancel,roomId:'other-room'}),/routine_not_found/);
  await assert.rejects(routines.trial({...cancel,onActive:'wait'}),/routine_invalid/);
  await assert.rejects(routines.trial(cancel,()=>{throw new KTeamError('access_revoked',403);}),/access_revoked/);
  f.store.setState('all-work-paused',true);
  await assert.rejects(routines.trial(cancel),/routine_room_paused/);
  f.store.setState('all-work-paused',false);
  assert.equal(f.store.job(first.jobId).state,'queued');
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,1);
  const replacement=await routines.trial(cancel);
  const restarted=new Routines(f.upstream,f.store);
  assert.deepEqual(await restarted.trial(cancel),{...replacement,reused:true});
  await assert.rejects(restarted.trial({...cancel,cancelJobId:replacement.jobId}),/routine_request_conflict/);
  assert.equal(f.store.job(first.jobId).state,'stopped');
  assert.equal(f.store.job(replacement.jobId).state,'queued');
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,2);
 }finally{await f.end();}
});

test('waiting binds the request to the observed execution across completion and restart, without a new run',async()=>{
 const f=await setup(),routines=new Routines(f.upstream,f.store);
 try{
  const {routine}=await routines.save(input(f,Date.now()));
  const initial={roomId:routine.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'first'};
  const first=await routines.trial(initial);
  const wait={...initial,requestId:'wait',onActive:'wait'};
  const seen=await routines.trial(wait);
  const exact={...wait,requestId:'exact',waitJobId:first.jobId};
  await assert.rejects(routines.trial({...exact,waitJobId:'other'}),/routine_run_not_active/);
  assert.deepEqual(await routines.trial(exact),seen);
  assert.equal((await routines.list(routine.roomId)).items[0]!.activeJobId,first.jobId);
  assert.deepEqual(seen,{ok:true,jobId:first.jobId,reused:true,waiting:true});
  const job=f.store.job(first.jobId);
  job.state='delivered';f.store.save(job);
  const restarted=new Routines(f.upstream,f.store);
  assert.deepEqual(await restarted.trial(wait),seen);
  assert.deepEqual(await restarted.trial(exact),seen);
  await assert.rejects(restarted.trial({...exact,requestId:'already-done'}),/routine_run_not_active/);
  assert.equal((await restarted.list(routine.roomId)).items[0]!.activeJobId,null);
  await assert.rejects(restarted.trial({...wait,onActive:'reject'}),/routine_request_conflict/);
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,1);
  assert.equal(f.store.jobs().length,1);
 }finally{await f.end();}
});

test('a cancellation is fenced before and after stop, even when the host returns success',async()=>{
 const f=await setup();
 try{
  for(const outcome of ['stopping','unknown','unconfirmed','delivered','revoked','reconfigured','lost-response']){
   let stops=0,authorized=true;
   const routines=new Routines(f.upstream,f.store,Date.now,()=>{},async(_roomId,jobId)=>{
    stops++;
    const job=f.store.job(jobId);
    if(outcome==='lost-response')throw new KTeamError('stop_protocol_result_unknown',503);
    job.state=['unknown','delivered'].includes(outcome)?outcome:'stopped';
    job.stopCause='manual';job.stopResultUnknown=outcome==='unconfirmed';f.store.save(job);
    if(outcome==='revoked')authorized=false;
    if(outcome==='reconfigured'){
     const row=f.store.operation(job.routine.id);
     await routines.pause({roomId:row.roomId,id:row.id,expectedRevision:row.revision});
    }
    return {ok:true};
   });
   const {routine}=await routines.save(input(f,Date.now(),outcome));
   const base={roomId:routine.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'first'};
   const {jobId}=await routines.trial(base);
   const job=f.store.job(jobId);
   job.state=outcome==='stopping'?'stopping':'running';f.store.save(job);
   const request={...base,requestId:'replace',onActive:'cancel',cancelJobId:jobId};
   const check=()=>{if(!authorized)throw new KTeamError('access_revoked',403);};
   await assert.rejects(routines.trial(request,check),/routine_run_active|stop_protocol_result_unknown|routine_result_needs_review|routine_changed|access_revoked/);
   assert.equal(stops,outcome==='stopping'?0:1,outcome);
   assert.equal(f.store.operationsWithPrefix('routine-run:'+routine.id+':').length,1,outcome);
   if(outcome==='lost-response'){
    await assert.rejects(routines.trial(request),/stop_protocol_result_unknown/);
    assert.equal(stops,1);
   }
  }
 }finally{await f.end();}
});

for(const phase of ['model','approval'])test('concurrent run-now requests stop one real hosted turn before a single replacement starts: '+phase,async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await setup(),approvals=new ToolApprovals(f.store);
 const workspace=join(f.root,'stop-routine'),file=join(workspace,'must-not-write.txt');
 mkdirSync(workspace);
 let automation:TeamAutomation|undefined,requests=0,closed=false;
 const server=createServer(async(req,res)=>{
  for await(const _ of req){/* consume the request */}
  requests++;
  res.writeHead(200,{'content-type':'text/event-stream'});
  if(requests===1){
   if(phase==='model'){res.on('close',()=>{closed=true;});res.flushHeaders();return;}
   const delta={role:'assistant',tool_calls:[{index:0,id:'pending-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:file,content:'old'})}}]};
   res.end('data: '+JSON.stringify({id:'fixture',choices:[{index:0,delta,finish_reason:'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
   return;
  }
  res.end('data: '+JSON.stringify({id:'fixture',choices:[{index:0,delta:{role:'assistant',content:'新一轮已结束。'},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
 });
 try{
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const runtime=await sharedRuntime(),config=await runtime.loadConfig();
  config.providers.openai={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+(server.address() as any).port+'/v1'};
  config.models.fixture={provider:'openai',model:'fixture'};config.defaultModelId='fixture';
  writeFileSync(join(process.env.KTEAM_MODEL_CONFIG_DIR!,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,f.store,1,{catalog:models.catalog,identity:modelIdentity});
  const member=await coordinator.createMember({name:'停止验证',modelId:'fixture',requestId:'stop-routine-member'},{requestSource:'user'});
  automation=new TeamAutomation(f.upstream,f.store,1,nativeTurn,coordinator,undefined,undefined,approvals);
  await saveBotProfile(f.upstream,f.store,{botId:member.bot.id,expectedRevision:0,description:'验证立即运行',instructions:'仅处理合成任务',participation:'auto',workspace,followup:false});
  const routines=automation.routines;
  const {routine}=await routines.save({...input({member},Date.now()),enabled:false});
  const base={roomId:member.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'first'};
  const first=await routines.trial(base);
  const tick=automation.tick(),deadline=Date.now()+30000;
  while(!requests&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(requests,1,JSON.stringify(f.store.job(first.jobId)));
  if(phase==='approval'){
   await tick;
   assert.equal(f.store.job(first.jobId).state,'waiting',JSON.stringify(f.store.job(first.jobId)));
   assert.equal(approvals.list().length,1);
  }
  const pending=approvals.list()[0];
  const cancel={...base,requestId:'replace',onActive:'cancel',cancelJobId:first.jobId};
  const [a,b]=await Promise.all([routines.trial(cancel),routines.trial(cancel)]);
  await tick;
  assert.equal(a.jobId,b.jobId);
  assert.equal(Number(a.reused)+Number(b.reused),1);
  assert.equal(requests,1);
  if(phase==='model')assert.equal(closed,true);
  if(pending){
   assert.equal(approvals.list().length,0);
   await assert.rejects(approvals.decide({id:pending.id,expectedHash:pending.hash,decision:'allow_once'}),/tool_approval_expired/);
  }
  const old=f.store.job(first.jobId);
  assert.equal(old.state,'stopped');
  assert.equal((await f.upstream.aimp(member.roomId,'tasks')).tasks.find((task:any)=>task.taskRef===old.task.taskRef).state,'halted');
  assert.equal(f.store.job(a.jobId).state,'queued');
  await automation.tick();
  assert.equal(f.store.job(a.jobId).state,'delivered',JSON.stringify(f.store.job(a.jobId)));
  assert.equal(existsSync(file),false);
  assert.equal((await routines.trial(cancel)).jobId,a.jobId);
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,2);
  assert.equal(requests,2);
 }finally{
  approvals.close();await automation?.close();
  server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));await f.end();
 }
});

test('new runs bind the scheduler receipt to one thread and refuse missing or forged execution fields',async()=>{
 const f=await setup();let now=Date.now();
 const routines=new Routines(f.upstream,f.store,()=>now);
 try{
  const {routine}=await routines.save(input(f,now));
  now+=61000;
  await routines.wake();
  const job=f.store.jobs()[0],receipt=f.store.operation(job.originId);
  for(const key of ['threadId','taskKind','continuation'] as const){
   assert.equal(receipt[key],routine[key]);
   assert.equal(job.routine[key],routine[key]);
   for(const replacement of [undefined,'unrelated']){
    const changed={...job,routine:{...job.routine,[key]:replacement}};
    await assert.rejects(routines.guard(changed),/routine_scope_changed/);
   }
  }
  const {routine:once}=await routines.save({...input(f,now,'once'),schedule:{kind:'once',at:now+60000}});
  assert.equal(once.threadId,null);
  const base={roomId:once.roomId,id:once.id,expectedRevision:once.revision};
  for(const requestId of ['a','b']){
   const trial=await routines.trial({...base,requestId}),item=f.store.job(trial.jobId);
   assert.equal(item.routine.threadId,'routine-run-'+trial.jobId);
   assert.equal(f.store.operation(item.originId).threadId,item.routine.threadId);
   await routines.guard(item);
   item.state='delivered';f.store.save(item);
  }
 }finally{await f.end();}
});

test('legacy routine saves and trials retry against their original receipts without changing old thread ownership',async()=>{
 const f=await setup(),now=Date.now(),routines=new Routines(f.upstream,f.store,()=>now);
 try{
  const request=input(f,now);
  const {routine}=await routines.save(request);
  const base={roomId:routine.roomId,id:routine.id,expectedRevision:routine.revision,requestId:'before-upgrade'};
  const first=await routines.trial(base),job=f.store.job(first.jobId);
  const row=f.store.operation(routine.id),receipt=f.store.operation(job.originId);
  for(const item of [row,receipt,job.routine]){
   delete item.taskKind;delete item.continuation;delete item.threadId;
  }
  delete receipt.onActive;
  f.store.saveOperation(row,row.revision);
  f.store.saveOperation(receipt,receipt.revision);
  f.store.save(job);
  const restarted=new Routines(f.upstream,f.store,()=>now);
  assert.equal((await restarted.save(request)).reused,true);
  assert.deepEqual(await restarted.trial(base),{...first,reused:true});
  await restarted.guard(job);
  assert.equal(f.store.job(first.jobId).routine.threadId,undefined);
  assert.equal(f.store.jobs().length,1);
 }finally{await f.end();}
});

test('replacing a read-only trial preserves its tool restrictions and an older editor cannot silently drop review mode',async()=>{
 const f=await setup(),now=Date.now(),routines=new Routines(f.upstream,f.store,()=>now);
 try{
  const definition=input(f,now),{routine}=await routines.save({...definition,conversationReview:true});
  const edit={...definition,id:routine.id,requestId:'legacy-edit',expectedRevision:routine.revision};
  const edited=(await routines.save(edit)).routine;
  assert.equal(edited.conversationReview,true);
  assert.equal((await routines.save(edit)).reused,true);
  const request={roomId:routine.roomId,id:routine.id,expectedRevision:edited.revision,requestId:'check-only'};
  const {jobId}=await routines.trial({...request,mode:'read-only'});
  const cancel={...request,requestId:'replace-check',onActive:'cancel',cancelJobId:jobId};
  const second=await routines.trial(cancel),next=f.store.job(second.jobId);
  assert.equal(next.routine.mode,'read-only');
  assert.equal(f.store.operation(next.originId).mode,'read-only');
  await routines.guard(next);
  const restarted=new Routines(f.upstream,f.store,()=>now);
  assert.deepEqual(await restarted.trial(cancel),{...second,reused:true});
  assert.equal(f.store.operationsWithPrefix('routine-run:').length,2);
  const saved=f.store.operation(routine.id);
  const optOut=await restarted.save({...edit,requestId:'explicit-disable',expectedRevision:saved.revision,conversationReview:false});
  assert.equal(optOut.routine.conversationReview,false);
 }finally{await f.end();}
});
