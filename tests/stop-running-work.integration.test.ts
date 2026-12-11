import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamAutomation} from '../src/service/automation.js';
const user={requestSource:'user'},models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};
const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
test('interrupting a running session aborts its live turn without pausing the conversation',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models);
 let automation:TeamAutomation|undefined,started=false,aborted=false;
 try{
  const member=await coordinator.createMember({name:'Synthetic member',modelId:'fixture',requestId:'stop-active'},user),roomId=member.roomId;
  const sent=await f.upstream.sendMessage(roomId,{text:'请执行一项合成任务',kind:'text',threadId:'stop-active',responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:'stop-active'});
  store.enqueue('stop-active-job',roomId,sent.message.messageId);
  automation=new TeamAutomation(f.upstream,store,1,async input=>{
   await input.onRequest?.();started=true;
   await new Promise((_resolve,reject)=>{input.signal.addEventListener('abort',()=>{aborted=true;reject(input.signal.reason);},{once:true});});
   throw Error('turn_should_have_been_aborted');
  },coordinator);
  const work=automation.tick();
  const deadline=Date.now()+15000;while(!started&&Date.now()<deadline)await pause(10);
  assert.equal(started,true);
  assert.deepEqual(await automation.stopWork(roomId,'stop-active-job'),{ok:true});
  await work;
  assert.equal(aborted,true);
  const job=store.job('stop-active-job');
  assert.equal(job.state,'stopped');
  assert.equal(job.stopCause,'manual');
  assert.equal(store.settings(roomId)?.paused,false);
 }finally{await automation?.close();store.close();await f.close();}
});
