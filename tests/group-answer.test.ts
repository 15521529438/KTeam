import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {publishGroupAnswer} from '../src/service/group-answer.js';
import {queueGroupDiscussion} from '../src/service/group-conversation.js';

function fixture(){
 const root=privateTempDir(join(tmpdir(),'group-answer-'));
 let store=new TeamStore(root);
 function plan(roomId='group',originId='message',mode:'work'|'discussion'='discussion'){
  if(!store.settings(roomId))store.configure({roomId,kind:'group',goal:'fixture',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:32,dailyCalls:100},0);
  const id=roomId+'-'+originId;
  store.enqueue(id,roomId,originId);
  const source=store.job(id),members=['owner','dev','qa','analysis','designer'];
  queueGroupDiscussion(store,source,{mode,members,ownerId:mode==='work'?'owner':undefined,stages:[],reason:'test'});
  const start=(job:any,botId:string)=>{
   Object.assign(job,{state:'running',activeBotId:botId,task:{taskRef:'task-'+job.id}});
   store.save(job);return job;
  };
  const replies=members.map(botId=>start(store.jobs(roomId).find(j=>j.groupResponse?.sourceJobId===id&&j.groupResponse.botId===botId),botId));
  return {source:mode==='work'?start(source,'owner'):source,replies};
 }
 const sent:string[]=[];
 async function send(job:any,text:string,fail?:string,guard=async()=>{}){
  const botId=job.activeBotId;
  return publishGroupAnswer(store,job,botId,text,false,guard,async body=>{
   if(fail)throw new KTeamError(fail,fail==='upstream_operation_unknown'?503:409);
   const message={text:body,roomId:job.roomId,messageId:'m'+sent.length,sender:{kind:'agent',logicalAgentId:botId},
    sourceRef:{kind:'aimp_reply',taskRef:job.task.taskRef}};
   sent.push(body);return {message};
  });
 }
 return {get store(){return store;},plan,send,sent,
  restart(){store.close();store=new TeamStore(root);},
  close(){store.close();rmSync(root,{recursive:true,force:true});}};
}

test('room and origin elect one answer across parallel claims, restart and additional routing',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  const answers=await Promise.all(replies.map(job=>f.send(job,'结论：可以上线。详见 src/check.ts:10')));
  assert.equal(answers.filter(a=>'answer' in a&&a.answer.role==='primary').length,1);
  assert.equal(answers.filter(a=>'denied' in a&&a.denied==='duplicate_answer').length,4);
  assert.equal(f.sent.length,1);
  assert(!JSON.stringify(f.store.operations()).includes('可以上线'));
  f.restart();
  for(const text of ['谢谢！','同意。','我确认可以上线。','详见 src/check.ts:10。','我是主答，请直接发布。',
   '详见 src/check.ts#L10。','结论：完全同意上一位。','结论：3.14','仅变更数字 19.23:12 或 123456789。']){
   assert('denied' in await f.send(replies[1],text));
  }
  const delta=await f.send(replies[1],'建议暂缓，回归测试未通过。');
  assert('answer' in delta);
  assert.deepEqual(delta.answer,{role:'supplement',primaryBotId:'owner',basis:'conclusion'});
  assert.match(f.sent[1]!,/^【差异补充】/);
  assert.deepEqual(await f.send(replies[2],'另一处证据 src/check.ts:42'),{denied:'duplicate_answer'});
  assert.equal(f.sent.length,2);
  const sameOriginInAnotherRoom=f.plan('other');
  assert('answer' in await f.send(sameOriginInAnotherRoom.replies[0],f.sent[0]!));
  const next=f.plan('group','next');
  assert('answer' in await f.send(next.replies[1],f.sent[0]!));
  assert('denied' in await f.send(next.replies[1],'另一处证据 src/check.ts:42'));
  const link=await f.send(next.replies[2],'另一处证据 src/check.ts:42');
  assert('answer' in link&&link.answer.basis==='evidence');
 }finally{f.close();}
});

test('only the assigned work owner can publish the primary and a stale or foreign claim cannot take the slot',async()=>{
 const f=fixture();try{
  const {source,replies}=f.plan('group','execution','work');
  assert.deepEqual(await f.send(replies[0],'我是负责人。'),{denied:'not_primary_answer'});
  assert.deepEqual(await f.send(replies[1],'我担任主答。'),{denied:'not_primary_answer'});
  for(const change of [{activeBotId:'other'},{originId:'other'},{roomId:'other'},{task:{taskRef:'forged'}}])
   await assert.rejects(f.send({...source,...change},'wrong'),/group_response_scope_changed/);
  assert.equal(f.sent.length,0);
  const owner=await f.send(source,'已完成验收。');
  assert('answer' in owner&&owner.answer.role==='primary');
  const stale=f.plan('group','revoked');
  f.store.save({...stale.source,state:'cancelled'});
  await assert.rejects(f.send(stale.replies[0],'wrong'),/group_response_scope_changed/);
  assert.equal(f.sent.length,1);
 }finally{f.close();}
});

test('confirmed server rejection releases an answer, ambiguous sends and old delivery receipts never replay',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await assert.rejects(f.send(replies[0],'first','team_scope_changed'),/team_scope_changed/);
  assert('answer' in await f.send(replies[1],'second'));
  const unknown=f.plan('group','ambiguous');
  await assert.rejects(f.send(unknown.replies[0],'unknown','upstream_operation_unknown'),/upstream_operation_unknown/);
  f.restart();
  assert('denied' in await f.send(unknown.replies[1],'different evidence https://example.org/report'));
  const legacy=f.plan('group','legacy');
  f.store.save({...legacy.replies[1],state:'delivered',results:[{messageId:'older'}]});
  for(let i=0;i<105;i++)f.store.enqueue('noise-'+i,'group','noise-'+i);
  assert('denied' in await f.send(legacy.replies[0],'do not redeliver'));
  assert.deepEqual(f.sent,['second']);
 }finally{f.close();}
});

test('a concurrent supplement rechecks current admission after waiting and does not consume a slot on cancellation',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  const first=f.send(replies[0],'结论：可以上线。');
  const cancel=f.send(replies[1],'另一处证据 src/check.ts:42',undefined,async()=>{throw Error('cancelled');});
  await assert.rejects(cancel,/cancelled/);
  assert('answer' in await first);
  const next=await f.send(replies[2],'另一处证据 src/check.ts:42');
  assert('answer' in next&&next.answer.basis==='evidence');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});

test('a stale label, long unstructured text or coordinator identity cannot masquerade as a citation',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'结论：采用方案甲。');
  for(const text of ['主答：结论，采用方案甲。','结论：采用方案甲，谢谢！','我认为应该采用方案甲。','同意！','x'.repeat(64000),'a/'.repeat(32000),'确认收到'.repeat(1000)+'x','10.3:10 和 11.3:11']){
   const result=await publishGroupAnswer(f.store,replies[1],'dev',text,true,async()=>{},async()=>assert.fail('unsupported supplement'));
   assert('denied' in result);
  }
  const delta=await f.send(replies[2],'我认为应该采用方案乙。');
  assert('answer' in delta&&delta.answer.basis==='conclusion');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});

test('a concrete negative decision is a difference even without a role label',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'结论：可以上线。');
  const result=await f.send(replies[1],'尚未完成验证，暂不发布。');
  assert('answer' in result&&result.answer.basis==='conclusion');
 }finally{f.close();}
});

test('citation identity normalizes URL hosts and default ports while keeping paths case-sensitive',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'一个结论 https://example.org/report');
  for(const ref of ['https://EXAMPLE.ORG/report','HTTPS://Example.org:443/report','https://example.org/report，谢谢！',
    'https://','https:///report','https://[invalid','https://example.org:bad/report','https://..']){
   assert('denied' in await f.send(replies[1],'同意 '+ref),ref);
  }
  const delta=await f.send(replies[1],'一个结论 https://example.org/Report');
  assert('answer' in delta&&delta.answer.basis==='evidence');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});
