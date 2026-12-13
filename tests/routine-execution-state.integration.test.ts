import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamAutomation} from '../src/service/automation.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {Routines} from '../src/service/routines.js';
import {WorkRecovery} from '../src/service/work-recovery.js';
import {executionState} from '../src/service/execution-state.js';

test('routine execution state follows the current occurrence through recovery and keeps Room history separate',async()=>{
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 const coordinator=new TeamCoordinator(fixture.upstream,store,1,{
  catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
 });
 try{
  const member=await coordinator.createMember({name:'周报',modelId:'fixture',requestId:'reporter'},{requestSource:'user'});
  const {roomId}=member,botId=member.bot.id;
  let now=Date.now();
  const routines=new Routines(fixture.upstream,store,()=>now);
  const input={roomId,botId,name:'周报',prompt:'生成周报',schedule:{kind:'interval',startAt:now+60000,minutes:15},
   timeZone:'Asia/Shanghai',maxRuns:3,enabled:true,expectedRevision:0,requestId:'weekly',overlap:'skip'};
  const {routine}=await routines.save(input);
  await routines.save({...input,name:'OTHER_ROUTINE',requestId:'other',enabled:false});
  now+=61000;
  await routines.wake();
  const previous=store.jobs(roomId)[0];
  previous.state='delivered';
  previous.toolTrace=[{name:'OLD_RECEIPT',state:'completed'}];
  store.save(previous);
  now+=15*60000;
  await routines.wake();
  const job=store.jobs(roomId)[0];
  await routines.admit(job);
  job.state='blocked';
  job.activeBotId=botId;
  job.toolTrace=[{name:'CURRENT_RECEIPT',state:'completed'}];
  store.save(job);
  const recovery=new WorkRecovery(fixture.upstream,store,coordinator);
  const resume=()=>recovery.continue(roomId,{jobId:job.id,requestId:'resume'});
  const resumed=await resume();
  assert.equal((await resume()).jobId,resumed.jobId);
  const pending=Date.now()+60000,expired=Date.now()-60000;
  const approval=(key:string,jobId:string,expiresAt:number,extra={})=>store.saveOperation({
   id:'tool-approval:'+key,jobId,roomId,botId,status:'pending',expiresAt,...extra,
  },0);
  approval('old-pending',previous.id,pending);
  approval('old-expired',previous.id,expired);
  approval('old-denied',previous.id,expired,{status:'denied'});
  approval('foreign',resumed.jobId,pending,{roomId:'elsewhere',displayRoomId:roomId});
  approval('unrelated','orphan',pending);
  approval('current-expired',job.id,expired);
  approval('current',resumed.jobId,pending);
  const state=(originId?:string)=>executionState(fixture.upstream,store,botId,roomId,originId);
  const ordinary=await state();
  assert.equal(ordinary.routines.length,2);
  assert.equal(ordinary.approvals.length,4);
  assert.equal(ordinary.recent.length,3);
  assert.match(JSON.stringify(ordinary.evidence),/OLD_RECEIPT/);
  // A busy Room can push this occurrence out of the latest 100 rows.
  for(let i=0;i<101;i++)store.enqueue('other-job-'+i,roomId,'other-origin-'+i);
  const current=await state(job.originId);
  assert.deepEqual(current.routines.map(row=>row.id),[routine.id]);
  assert.deepEqual(current.approvals.map(row=>row.id),['tool-approval:current']);
  assert.deepEqual(current.recent.map(row=>row.id),['tool-approval:current-expired']);
  assert.deepEqual(current.evidence.map(row=>row.jobId),[resumed.jobId,job.id]);
  assert.match(JSON.stringify(current.evidence),/CURRENT_RECEIPT/);
  assert.doesNotMatch(JSON.stringify(current),/OLD_RECEIPT|OTHER_ROUTINE|old-pending|old-expired|old-denied/);
  await assert.rejects(state('missing-occurrence'),/routine_scope_changed/);
  await assert.rejects(executionState(fixture.upstream,store,'outsider',roomId,job.originId),/skill_room_denied/);
  const link=store.operation('work-recovery:'+job.id);
  store.saveOperation({...link,jobId:previous.id},link.revision);
  await assert.rejects(state(job.originId),/routine_scope_changed/);
 }finally{store.close();await fixture.close();}
});

test('the next scheduled prompt and get_execution_state both exclude the previous run',async()=>{
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 const env={KTEAM_RUNTIME_ENTRY:process.env.KTEAM_RUNTIME_ENTRY,KTEAM_MODEL_CONFIG_DIR:process.env.KTEAM_MODEL_CONFIG_DIR};
 let automation:TeamAutomation|undefined,now=Date.now();
 try{
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  process.env.KTEAM_MODEL_CONFIG_DIR=join(fixture.root,'config');
  mkdirSync(process.env.KTEAM_MODEL_CONFIG_DIR);
  const coordinator=new TeamCoordinator(fixture.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
  });
  const {roomId,bot}=await coordinator.createMember({name:'周报',modelId:'fixture',requestId:'reporter'},{requestSource:'user'});
  const snapshots:{prompt:any,tool:any}[]=[];
  automation=new TeamAutomation(fixture.upstream,store,1,async turn=>{
   await turn.onRequest?.();
   const state=turn.tools?.find(tool=>tool.definition.name==='get_execution_state');
   assert.ok(state);
   snapshots.push({prompt:JSON.parse(turn.prompt).executionStatus,tool:JSON.parse(await state.execute({},{}))});
   return {text:'已核对本期执行记录。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:1,outputTokens:1}};
  },coordinator,undefined,undefined,undefined,undefined,undefined,()=>now);
  await automation.routines.save({roomId,botId:bot.id,name:'周报',prompt:'核对本期执行记录',schedule:{kind:'interval',startAt:now+60000,minutes:15},
   timeZone:'Asia/Shanghai',maxRuns:3,enabled:true,expectedRevision:0,requestId:'weekly',overlap:'skip'});
  now+=61000;
  await automation.tick();
  const first=store.jobs(roomId)[0];
  assert.equal(first.state,'delivered',first.reason);
  store.saveOperation({id:'tool-approval:prior',roomId,botId:bot.id,jobId:first.id,status:'pending',expiresAt:Date.now()-1000},0);
  now+=15*60000;
  await automation.tick();
  const next=store.jobs(roomId)[0];
  assert.equal(next.state,'delivered',next.reason);
  assert.notEqual(next.id,first.id);
  assert.equal(snapshots.length,2);
  assert.ok(snapshots[1]);
  for(const state of [snapshots[1].prompt,snapshots[1].tool]){
   assert.deepEqual(state.evidence.map((item:any)=>item.jobId),[next.id]);
   assert.deepEqual(state.recent,[]);
   assert.deepEqual(state.approvals,[]);
  }
 }finally{
  await automation?.close();
  for(const [name,value] of Object.entries(env))if(value===undefined)delete process.env[name];else process.env[name]=value;
  store.close();await fixture.close();
 }
});
