import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {join} from 'node:path';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import type {StatusBoardSnapshot} from '../src/protocol/status-board.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {ConversationService} from '../src/service/conversation.js';
import {PeerExchanges} from '../src/service/peer-exchanges.js';
import {StatusBoard} from '../src/service/status-board.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('desktop board reads a persisted snapshot, reports upstream failure and recovers only by manual refresh',async()=>{
 const fixture=await realUpstreams();
 const root=join(fixture.root,'host');
 const upstream=fixture.upstream.options;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try {
  mkdirSync(root,{mode:0o700});
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  const store=new TeamStore(root);
  let roomId:string,botId:string,groupId:string,originId:string;
  try {
   const coordinator=new TeamCoordinator(fixture.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
   ({roomId,botId}=await coordinator.bootstrap({requestSource:'user'}));
   groupId=(await coordinator.createGroup({title:'快照小组',memberAgentIds:[botId],requestId:'board-group'},{requestSource:'user'})).room.roomId;
   const original=await new CollaborationService(fixture.upstream).send({aimp:'1.0',id:'msg_aabbccdd001122334455667788990011',room_id:groupId,thread_id:'board-source',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对快照'});
   originId=String(original.messageId);
   for(const [id,origin] of [['initial',originId],['followup',originId],['invalid','x'.repeat(161)]] as const){
    store.enqueue(id,groupId,origin);
    store.save({...store.job(id),state:'delivered'});
   }
   store.enqueue('board-job',roomId,'fictional-origin');
   const job=store.jobs(roomId)[0];
   job.activeBotId=botId;
   job.state='blocked';
   job.reason='needs_input';
   store.save(job);
  } finally {
   store.close();
  }
  const call=(route:string,value?:unknown)=>hostRequest(root,'kteam-main',route,value);
  const desktop=createDesktopAPI(call);
  const read=()=>dispatchDesktop(desktop,'statusBoard',[]);
  const refresh=async()=>await dispatchDesktop(desktop,'refreshStatusBoard',[]) as StatusBoardSnapshot;
  host=await startHost({root,upstream});
  for(const [route,value] of [['/v1/status-board',undefined],['/v1/status-board',{}],['/v1/status-board/share',undefined]] as const){
   await assert.rejects(hostRequest(root,'kteam-companion',route,value),/status_board_forbidden/);
  }
  await assert.rejects(call('/v1/status-board',{command:'fixture command'}),/unknown_field/);
  await assert.rejects(call('/v1/status-board/share'),/status_board_not_refreshed/);
  assert.deepEqual(await read(),{ok:true,neverRan:true});
  assert.deepEqual(await read(),{ok:true,neverRan:true});
  const first=await refresh();
  assert.equal(first.run.ok,true);
  assert.equal(first.numbers.blocked,1);
  assert.equal(first.numbers.completed,3);
  assert.equal(first.blocks.completed?.length,3);
  assert.equal(first.blocks.blocked[0]?.roomId,roomId);
  assert.equal(first.blocks.blocked[0]?.botId,botId);
  assert.deepEqual(first.origins,[{roomId:groupId,originIds:[originId]}]);
  const share=await call('/v1/status-board/share');
  assert.match(String(share.html),/团队指挥室/);
  assert.match(String(share.html),/关键数字/);
  for(const id of [originId,groupId,botId])assert.ok(!String(share.html).includes(id));

  await host.close();
  host=await startHost({root,upstream:{...upstream,brokerToken:'invalid-fixture-token'}});
  assert.deepEqual(await read(),first);
  assert.deepEqual(await call('/v1/status-board/share'),share);
  const failed=await refresh();
  assert.equal(failed.run.ok,false);
  assert.deepEqual(failed.run.failures.map(failure=>failure.source),['teams']);
  assert.equal(failed.numbers.teams,null);
  assert.equal(failed.numbers.blocked,1);
  assert.deepEqual(failed.blocks.completed,[]);
  assert.deepEqual(failed.blocks.blocked,[]);
  for(const id of [roomId,groupId,botId])assert.ok(!JSON.stringify(failed).includes(id));
  assert.deepEqual(failed.origins,[]);

  await host.close();
  host=await startHost({root,upstream});
  assert.deepEqual(await read(),failed);
  assert.deepEqual(await read(),failed);
  const recovered=await refresh();
  assert.equal(recovered.run.ok,true);
  assert.equal(recovered.numbers.teams,first.numbers.teams);
  assert.deepEqual(recovered.origins,first.origins);
  assert.deepEqual(recovered.blocks.completed,first.blocks.completed);
  assert.deepEqual(await read(),recovered);
  const brokerDb=new DatabaseSync(join(fixture.root,'broker.sqlite'));
  try {
   brokerDb.function('solpi_disclosure_write_guard_v1',()=>0);
   brokerDb.prepare("DELETE FROM room_members WHERE room_id=? AND subject_kind='user'").run(groupId);
   const revoked=await refresh();
   assert.deepEqual(revoked.origins,[]);
   assert.deepEqual(revoked.blocks.completed,[]);
   assert.ok(!JSON.stringify(revoked).includes(groupId));
  } finally {
   brokerDb.close();
  }
 } finally {
  try { await host?.close(); } finally { await fixture.close(); }
 }
});


test('refresh keeps recent results, work in progress and incidents when another category fills the window',async()=>{
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 try{
  const coordinator=new TeamCoordinator(fixture.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
  const {botId}=await coordinator.bootstrap({requestSource:'user'});
  const {roomId}=(await coordinator.createGroup({title:'混合工作',memberAgentIds:[botId],requestId:'coverage-group'},{requestSource:'user'})).room;
  const conversations=new ConversationService(fixture.root,fixture.upstream,store);
  const board=new StatusBoard({
   store,scope:id=>conversations.scope(id),peerExchanges:new PeerExchanges(fixture.upstream,store),
   approvals:()=>[],questions:()=>[],proposals:()=>[],creations:()=>[],workingBotIds:()=>store.workingBotIds(),
   rooms:async()=>(await fixture.upstream.listTeams()).rooms,bots:async()=>(await fixture.upstream.listBots()).agents,now:Date.now,
  });
  const save=(id:string,state:string,extra:Record<string,unknown>={})=>{
   store.enqueue(id,roomId,'origin-'+id);
   store.save({...store.job(id),state,activeBotId:botId,createdAt:'2026-01-01T00:00:00Z',...extra});
  };
  store.transaction(()=>{
   save('active','running');
   save('review','delivered',{needsReview:true});
   save('uncertain','stopped',{stopResultUnknown:true});
   save('cancelled','cancelled');
   save('finished-last','delivered',{trigger:'routine',finishedAt:'2026-01-03T00:00:00Z',contextCapture:'sensitive task text'});
   for(let i=0;i<120;i++)save('finished-'+i,'delivered',{finishedAt:'2026-01-02T00:00:00Z'});
  });
  assert.ok(!JSON.stringify(store.statusBoardJobs([roomId])).includes('sensitive task text'));
  const view=await board.refresh();
  assert.equal(view.run.ok,true);
  assert.equal(view.limited,true);
  assert.deepEqual(view.blocks.inProgress.map(job=>job.jobId),['active']);
  assert.deepEqual(view.blocks.blocked.map(job=>job.jobId).sort(),['review','uncertain']);
  assert.deepEqual(view.blocks.inactive?.map(job=>job.jobId),['cancelled']);
  assert.equal(view.blocks.completed?.length,50);
  assert.equal(view.blocks.completed?.[0]?.jobId,'finished-last');
  assert.equal(view.blocks.completed?.[0]?.finishedAt,'2026-01-03T00:00:00Z');
  assert.equal(view.blocks.completed?.[0]?.activity,'例行任务');
  assert.equal(view.origins?.[0]?.originIds.length,100);
  assert.equal(view.origins?.[0]?.originIds[0],'origin-finished-last');
  store.transaction(()=>{for(let i=0;i<120;i++)save('failure-'+i,'blocked');});
  const next=await board.refresh();
  assert.deepEqual(next.blocks.completed,view.blocks.completed);
  assert.deepEqual(next.blocks.inProgress,view.blocks.inProgress);
  assert.equal(next.blocks.blocked.length,50);
  store.setState('deleted-conversation:'+roomId,true);
  const deleted=await board.refresh();
  assert.deepEqual(deleted.origins,[]);
  assert.ok(!JSON.stringify(deleted).includes(roomId));
 }finally{store.close();await fixture.close();}
});

test('queued successors reflect failed predecessors transitively without disclosing them or changing stored work',async()=>{
 const fixture=await realUpstreams(),store=new TeamStore(fixture.root);
 try{
  const coordinator=new TeamCoordinator(fixture.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
  const {roomId}=await coordinator.bootstrap({requestSource:'user'});
  const conversations=new ConversationService(fixture.root,fixture.upstream,store);
  const board=new StatusBoard({
   store,scope:id=>conversations.scope(id),peerExchanges:new PeerExchanges(fixture.upstream,store),
   approvals:()=>[],questions:()=>[],proposals:()=>[],creations:()=>[],workingBotIds:()=>store.workingBotIds(),
   rooms:async()=>(await fixture.upstream.listTeams()).rooms,bots:async()=>(await fixture.upstream.listBots()).agents,now:Date.now,
  });
  const save=(id:string,state:string,afterJobId?:string)=>{
   store.enqueue(id,roomId,'origin-'+id);
   store.save({...store.job(id),state,afterJobId,...(afterJobId?{}:{reason:'private-parent-reason',contextCapture:'private-parent-body'})});
  };
  const failed=['blocked','stopped','unknown','missing'];
  for(const state of [...failed,'running']){
   if(state!=='missing')save('parent-'+state,state);
   save('child-'+state,'queued','parent-'+state);
   save('tail-'+state,'queued','child-'+state);
  }
  const before=await board.refresh();
  assert.equal(before.run.ok,true);
  const queued=before.blocks.blocked.filter(job=>job.state==='queued');
  const expected=failed.flatMap(state=>['child-'+state,'tail-'+state]).sort();
  assert.deepEqual(queued.map(job=>job.jobId).sort(),expected);
  assert.equal(before.numbers.blocked,expected.length+2);
  assert.deepEqual(before.blocks.inProgress.map(job=>job.jobId).sort(),['child-running','parent-running','tail-running']);
  for(const item of queued){
   assert.match(item.label,/前序工作未完成/);
   assert.doesNotMatch(JSON.stringify(item),/parent-|private-parent|afterJobId/);
   assert.equal(store.job(item.jobId).state,'queued');
  }
  assert.ok(!JSON.stringify(before).includes('parent-missing'));
  for(const state of failed)save('parent-'+state,state==='stopped'?'noop':'delivered');
  const after=await board.refresh();
  assert.equal(after.numbers.blocked,0);
  assert.deepEqual(after.blocks.inProgress.filter(job=>job.state==='queued').map(job=>job.jobId).sort(),
   [...expected,'child-running','tail-running'].sort());
  assert.equal(after.numbers.inProgress,expected.length+3);
  assert.equal(store.job('tail-blocked').afterJobId,'child-blocked');
 }finally{store.close();await fixture.close();}
});
