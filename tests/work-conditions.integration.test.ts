import {fixtureLink as symlinkSync} from './helpers/fixture-link.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamAutomation} from '../src/service/automation.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {KTeamError} from '../src/errors.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
async function fixture(condition:any){process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),root=join(f.root,'host'),config=join(f.root,'config'),workspace=join(f.root,'workspace');mkdirSync(root);mkdirSync(config);mkdirSync(workspace);const previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,models),bots=[];for(const name of ['负责人','资料员'])bots.push((await coordinator.createMember({name,modelId:'fixture',requestId:'wait-'+name},{requestSource:'user'})).bot);await saveBotProfile(f.upstream,store,{botId:bots[0]!.id,expectedRevision:0,description:'核对合成文件',instructions:'不修改其他资料',participation:'auto',workspace,followup:false});const roomId=(await coordinator.createGroup({title:'合成条件团队',memberAgentIds:bots.map(bot=>bot.id),requestId:'wait-team'},{requestSource:'user'})).room.roomId;
 const source=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_11111111111111111111111111111111',room_id:roomId,thread_id:'wait-source',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'@负责人 等待合成资料到位后再核对。'});store.enqueue('wait-root',roomId,String(source.messageId));let calls=0,clock=Date.now();
 const automation=new TeamAutomation(f.upstream,store,1,async input=>{await input.onRequest?.();calls++;const prompt=JSON.parse(input.prompt);if(prompt.handoff){if(prompt.handoff.readonly)assert.equal(input.tools?.length,0);assert.equal(prompt.handoff.condition.kind,condition.kind);return {text:prompt.handoff.readonly?'已有工作未完成，请本人核对。':'已依据真实条件回执接回原工作。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};}if(condition.kind==='work_result'){assert.ok(prompt.waitableWork.some((item:any)=>item.jobId===condition.jobId)||!store.job(condition.jobId)||store.job(condition.jobId).roomId!==roomId);assert.ok(prompt.waitableWork.every((item:any)=>store.job(item.jobId)?.roomId===roomId));}const tool=input.tools!.find(tool=>tool.definition.name==='wait_for_condition');assert.ok(tool);await tool.execute({condition,reason:'合成资料就绪后核对',timeoutMinutes:2},{});await input.onRequest?.();throw Error('must yield');},coordinator,undefined,undefined,undefined,undefined,undefined,()=>clock);
 return {...f,store,coordinator,automation,bots,roomId,workspace,condition,calls:()=>calls,advance:(ms=5001)=>clock+=ms,async end(){await automation.close();store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};
}
test('file arrival waits without model calls then resumes the same original task exactly once',async()=>{
 const f=await fixture({kind:'file_exists',path:'report.html'});try{await f.automation.tick();const job=f.store.job('wait-root'),taskRef=job.task.taskRef;assert.equal(job.state,'waiting',JSON.stringify(job));for(let i=0;i<3;i++){f.advance();await f.automation.tick();}assert.equal(f.calls(),1);assert.equal(f.store.job('wait-root').calls,1);writeFileSync(join(f.workspace,'report.html'),'<h1>合成报告</h1>');f.advance();await f.automation.tick();const done=f.store.job('wait-root');assert.equal(done.state,'delivered',JSON.stringify(done));assert.equal(done.results[0].taskRef,taskRef);assert.equal(done.handoffResume.results[0].condition,'file_exists');assert.equal(f.calls(),2);await f.automation.tick();assert.equal(f.calls(),2);}finally{await f.end();}
});
test('content waits ignore unchanged bytes and preserve the original successful baseline across read failure',async()=>{
 const f=await fixture({kind:'file_changed',path:'source.txt'});try{writeFileSync(join(f.workspace,'source.txt'),'revision one');await f.automation.tick();f.advance();await f.automation.tick();assert.equal(f.calls(),1);const id=f.store.job('wait-root').currentHandoffId,baseline=f.store.operation(id).condition.baseline.sha256,list=f.upstream.listBots.bind(f.upstream);f.upstream.listBots=async()=>{throw new KTeamError('kswarm_unavailable',503);};f.advance();await f.automation.tick();assert.equal(f.store.job('wait-root').state,'waiting');assert.equal(f.store.operation(id).condition.baseline.sha256,baseline);assert.ok(f.store.operation(id).retryAt);assert.equal(f.calls(),1);f.upstream.listBots=list;writeFileSync(join(f.workspace,'source.txt'),'revision two');f.advance(10001);await f.automation.tick();assert.equal(f.store.job('wait-root').state,'delivered',JSON.stringify(f.store.job('wait-root')));assert.notEqual(f.store.job('wait-root').handoffResume.results[0].sha256,baseline);}finally{await f.end();}
});
test('private, outside, sensitive and symlink paths cannot be registered as conditions',async()=>{
 for(const path of ['../outside.txt','.env','link/secret.txt']){const f=await fixture({kind:'file_exists',path});try{mkdirSync(join(f.root,'outside'));writeFileSync(join(f.root,'outside/secret.txt'),'fictional');symlinkSync(join(f.root,'outside'),join(f.workspace,'link'));await f.automation.tick();const job=f.store.job('wait-root');assert.equal(job.state,'blocked',path+':'+JSON.stringify(job));assert.equal(job.currentHandoffId,undefined);assert.equal(f.calls(),1);}finally{await f.end();}}
 const f=await fixture({kind:'file_exists',path:'private/state'});try{symlinkSync(f.store.root,join(f.workspace,'private'));await f.automation.tick();assert.equal(f.store.job('wait-root').state,'blocked');assert.equal(f.store.job('wait-root').currentHandoffId,undefined);}finally{await f.end();}
});
test('replacing an ancestor with a symlink while waiting stops the original work without reading outside',async()=>{
 const f=await fixture({kind:'file_exists',path:'incoming/report.html'});try{mkdirSync(join(f.workspace,'incoming'));await f.automation.tick();const {rmdirSync}=await import('node:fs');rmdirSync(join(f.workspace,'incoming'));mkdirSync(join(f.root,'outside'));writeFileSync(join(f.root,'outside/report.html'),'fictional outside');symlinkSync(join(f.root,'outside'),join(f.workspace,'incoming'));f.advance();await f.automation.tick();assert.equal(f.calls(),1);assert.equal(f.store.job('wait-root').state,'blocked');assert.equal((await f.upstream.aimp(f.roomId,'tasks')).tasks[0].state,'halted');}finally{await f.end();}
});
test('permission revocation and deadline expiry do not wake a model or replay work',async()=>{
 for(const mode of ['permission','expiry','pause']){const f=await fixture({kind:'file_exists',path:'report.txt'});try{await f.automation.tick();if(mode==='permission'){const permissions=new ToolPermissions(f.store),grant=permissions.remember({botId:f.bots[0]!.id,bindingRevision:f.store.binding(f.bots[0]!.id)!.revision,cwd:f.workspace},'read');permissions.revoke({id:grant.id});}else if(mode==='expiry')f.advance(121000);else await f.automation.pause(f.roomId);writeFileSync(join(f.workspace,'report.txt'),'ready');f.advance();await f.automation.tick();assert.ok(['blocked','stopped'].includes(f.store.job('wait-root').state),JSON.stringify(f.store.job('wait-root')));assert.equal(f.calls(),1);f.store.resume(f.roomId);await f.automation.tick();assert.equal(f.calls(),1);}finally{await f.end();}}
});
for(const sameOrigin of [false,true])test(sameOrigin
 ?'a same-origin dependency resumes the waiting task without publishing a second primary answer'
 :'an actual same-Room work result is verified before the waiting original task resumes',async()=>{
 const condition={kind:'work_result',jobId:'earlier-work'},f=await fixture(condition);
 try{
  const original=f.automation as any,turn=original.turn;
  original.turn=async(input:any)=>{
   await input.onRequest?.();
   return {text:'已核对合成材料。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
  };
  const pending=f.store.job('wait-root');
  pending.state='held';f.store.save(pending);
  // Independent requests in the same room have distinct source messages.
  const originId=sameOrigin?pending.originId:String((await new CollaborationService(f.upstream).send({
   aimp:'1.0',id:'msg_22222222222222222222222222222222',room_id:f.roomId,thread_id:'wait-source',
   from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',
   source_level:'principal',body:'@负责人 核对这份合成资料。',
  })).messageId);
  assert.equal(originId===pending.originId,sameOrigin);
  f.store.enqueue('earlier-work',f.roomId,originId);
  await f.automation.tick();
  const earlier=f.store.job('earlier-work');
  assert.equal(earlier.state,'delivered');
  original.turn=turn;
  pending.state='queued';f.store.save(pending);
  await f.automation.tick();
  assert.equal(f.store.job('wait-root').state,'waiting');
  await f.automation.tick();
  const root=f.store.job('wait-root');
  assert.equal(root.handoffResume.results[0].messageId,earlier.results[0].messageId);
  assert.equal(f.calls(),2);
  if(sameOrigin){
   assert.equal(root.state,'noop');
   assert.equal(root.reason,'duplicate_answer');
  }else{
   assert.equal(root.state,'delivered');
   assert.notEqual(root.results[0].messageId,earlier.results[0].messageId);
  }
  await f.automation.tick();
  assert.equal(f.calls(),2);
  const page=await f.upstream.messages(f.roomId,0,100);
  assert.equal((page.messages as any[]).filter(m=>m.sourceRef?.kind==='aimp_reply').length,sameOrigin?1:2);
 }finally{await f.end();}
});

test('a waiting file checkpoint survives an owner restart without a second original request',async()=>{
 const f=await fixture({kind:'file_exists',path:'report.txt'});let second:TeamAutomation|undefined;try{await f.automation.tick();const taskRef=f.store.job('wait-root').task.taskRef;await f.automation.close();writeFileSync(join(f.workspace,'report.txt'),'ready');let calls=0;second=new TeamAutomation(f.upstream,f.store,2,async input=>{await input.onRequest?.();calls++;assert.ok(JSON.parse(input.prompt).handoff.condition);return {text:'重启后接续原文件等待。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);await second.tick();assert.equal(calls,1);assert.equal(f.store.job('wait-root').results[0].taskRef,taskRef);assert.equal((await f.upstream.aimp(f.roomId,'tasks')).tasks[0].hostFence,2);}finally{await second?.close();await f.end();}
});
test('a failed dependency produces a tool-free explanation and a cross-Room dependency is denied',async()=>{
 for(const mode of ['failed','foreign']){const f=await fixture({kind:'work_result',jobId:'earlier-work'});try{const original=f.automation as any,turn=original.turn,pending=f.store.job('wait-root');pending.state='held';f.store.save(pending);const roomId=mode==='foreign'?(await f.coordinator.createGroup({title:'另一合成团队',memberAgentIds:f.bots.map(bot=>bot.id),requestId:'foreign-team'},{requestSource:'user'})).room.roomId:f.roomId;f.store.enqueue('earlier-work',roomId,pending.originId);if(mode==='failed'){original.turn=async()=>{throw new KTeamError('model_quota_exhausted',429);};await f.automation.tick();assert.equal(f.store.job('earlier-work').state,'blocked');original.turn=turn;}else{const job=f.store.job('earlier-work');job.state='held';f.store.save(job);}pending.state='queued';f.store.save(pending);await f.automation.tick();if(mode==='foreign'){assert.equal(f.store.job('wait-root').state,'blocked');assert.equal(f.store.job('wait-root').reason,'condition_job_denied');}else{await f.automation.tick();assert.equal(f.store.job('wait-root').state,'delivered');assert.equal(f.store.job('wait-root').needsReview,true);assert.equal(f.store.job('wait-root').handoffResume.results[0].state,'blocked');}}finally{await f.end();}}
});
