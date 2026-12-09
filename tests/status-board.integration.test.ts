import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import type {StatusBoardSnapshot} from '../src/protocol/status-board.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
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
  let roomId:string;
  try {
   const coordinator=new TeamCoordinator(fixture.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
   ({roomId}=await coordinator.bootstrap({requestSource:'user'}));
   store.enqueue('board-job',roomId,'fictional-origin');
   const job=store.jobs(roomId)[0];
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
  assert.equal(first.blocks.blocked[0]?.roomId,roomId);
  const share=await call('/v1/status-board/share');
  assert.match(String(share.html),/关键数字/);

  await host.close();
  host=await startHost({root,upstream:{...upstream,brokerToken:'invalid-fixture-token'}});
  assert.deepEqual(await read(),first);
  assert.deepEqual(await call('/v1/status-board/share'),share);
  const failed=await refresh();
  assert.equal(failed.run.ok,false);
  assert.deepEqual(failed.run.failures.map(failure=>failure.source),['teams']);
  assert.equal(failed.numbers.teams,null);
  assert.equal(failed.numbers.blocked,1);

  await host.close();
  host=await startHost({root,upstream});
  assert.deepEqual(await read(),failed);
  assert.deepEqual(await read(),failed);
  const recovered=await refresh();
  assert.equal(recovered.run.ok,true);
  assert.equal(recovered.numbers.teams,first.numbers.teams);
  assert.deepEqual(await read(),recovered);
 } finally {
  try { await host?.close(); } finally { await fixture.close(); }
 }
});
