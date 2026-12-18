import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {TeamStore} from '../src/service/team-store.js';
import {rootBudgetView,chargeWork,noteUsage} from '../src/service/root-budget.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {WorkFacts} from '../src/service/work-facts.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('A01 A03 A04 A05 无模型读取、跨分支预留、隔离旧工作和撤权，原版本过时拒绝',{timeout:60000},async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root);
 try{
  const owner={requestSource:'user'},coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
  const member=await coordinator.createMember({name:'质量',modelId:'fixture',requestId:'a'},owner);
  const room=(await coordinator.createGroup({title:'预算试验',memberAgentIds:[member.bot.id],requestId:'group'},owner)).room.roomId;
  const settings=store.settings(room)!;
  const team=store.configure({...settings,maxRuns:20,dailyCalls:100},settings.revision);
  store.enqueue('root',room,'fake');const root=store.job('root');
  root.groupPlan={mode:'work',stages:[{}],stageOperations:['stage']};root.state='waiting';store.save(root);
  const child=(id:string)=>{store.enqueueFollowup({id,roomId:room,originId:'fake',peer:{rootJobId:'root'},trigger:'peer'});return store.job(id);};
  const a=child('a'),b=child('b'),facts=new WorkFacts(f.upstream,store);
  const w={phase:'reserved',version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),adapter:'test',kind:'chat'};
  store.reserveCall(a,team,true,w);store.observeRequest(a,{...w,phase:'unknown'});
  for(let i=0;i<1000;i++)store.reserveCall(a,team,true,w);
  assert.equal(a.calls,1);
  const stale=(await facts.list()).items[0];assert.equal(stale.unknown,1);assert.equal(stale.held,4);
  assert.equal((await facts.list()).items.length,1);
  assert.throws(()=>store.reserveCall(b,team,true,w),/request_witness_changed/);
  store.observeRequest(a,{...w,phase:'responded',status:200});
  assert.equal(rootBudgetView(store,b)?.unknown,0);
  for(let i=0;i<15;i++)store.reserveCall(i%2?b:a,team);
  assert.throws(()=>store.reserveCall(b,team),/team_budget_exhausted/);
  assert.throws(()=>store.reserveCall(root,team),/team_budget_exhausted/);
  await assert.rejects(facts.locate(stale),/unknown_field/);
  await assert.rejects(facts.locate({id:stale.id,roomId:room,version:stale.version}),/work_fact_changed/);
  store.saveOperation({id:'stage',jobId:'root',status:'returned',results:[{state:'delivered'}]},0);
  for(let i=0;i<4;i++)store.reserveCall(root,team);
  assert.throws(()=>store.reserveCall(root,team),/team_budget_exhausted/);
  noteUsage(store,a,{inputTokens:60,outputTokens:12});
  const v=rootBudgetView(store,b)!;assert.equal(v.held,0);assert.equal(v.calls,20);assert.equal(v.inputTokens,60);
  const again=new TeamStore(f.root);
  try{assert.deepEqual(rootBudgetView(again,again.job('root')),v);}finally{again.close();}
  root.state='stopped';store.save(root);
  assert.throws(()=>chargeWork(store,b,team,'tool'),/team_paused/);
  assert.equal((await facts.list()).items.length,0);
  store.enqueue('halted',room,'stop');const old=store.job('halted');
  store.save({...old,state:'stopped',stopCause:'manual'});
  assert.throws(()=>store.reserveCall(old,team),/team_paused/);assert.equal(store.job(old.id).state,'stopped');
  store.enqueue('expired',room,'first');const prior=store.job('expired');
  prior.task={terms:{deadline:new Date(Date.now()-5000).toISOString()}};store.save(prior);
  store.enqueueFollowup({id:'late',roomId:room,originId:'first',trigger:'recovery',recoveryContext:{sourceJobId:'expired'}});
  const late=store.job('late');late.task={terms:{deadline:new Date(Date.now()+50000).toISOString()}};store.save(late);
  assert.throws(()=>store.reserveCall(late,team),/execution_deadline_expired/);
  store.setState('deleted-conversation:'+room,true);root.state='blocked';store.save(root);
  assert.equal((await facts.list()).items.length,0);
 }finally{store.close();await f.close();}
});
