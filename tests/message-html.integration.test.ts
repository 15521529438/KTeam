import {htmlPreviews} from '../desktop/html-preview.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {saveArtifact} from '../desktop/artifact-download.js';
import {artifactDownloadRoute,artifactLocationRoute} from '../src/protocol/artifact-download.js';
import {messageHtmlArtifacts} from '../src/protocol/message-html.js';
import {TeamAutomation} from '../src/service/automation.js';
import {hostRequest,hostArtifactDownload} from '../src/service/client.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

test('delivered HTML survives restart, rechecks Room access after choosing a path and never publishes a file',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host');
 const user={requestSource:'user' as const};
 const owner={...user,actor:{kind:'user',userId:'user.local'},sessionId:'html-test',issuedAt:new Date().toISOString()};
 const html='<!DOCTYPE html><meta charset=utf-8><title>虚构月报</title><svg></svg><script>const render=()=>1</script>';
 const link='[查看报告](<data:text/html;charset=utf-8,'+encodeURIComponent(html).replace('%3D%3E','=>')+'>)';
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
  const store=new TeamStore(root);
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})
  });
  const automation=new TeamAutomation(f.upstream,store,1,async input=>{
   await input.onRequest?.();
   return {text:'请保存为 `flow.html`。\n'+link,model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};
  },coordinator);
  const collaboration=new CollaborationService(f.upstream);
  const delivered=async()=>{
   const member=await coordinator.createMember({name:'制表员',modelId:'fixture',requestId:'html-test'},user);
   const {roomId}=member;
   const other=await coordinator.createGroup({title:'另一个会话',memberAgentIds:[member.bot.id],requestId:'html-other'},user);
   const origin=await collaboration.send({
    aimp:'1.0',id:'msg_'+'1'.repeat(32),room_id:roomId,thread_id:'report',from:LOCAL_HUMAN,
    to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'输出报告 '+link
   });
   store.enqueue('html-job',roomId,String(origin.messageId));
   await automation.tick();
   const job=store.job('html-job');
   assert.equal(job.state,'delivered',job.reason);
   return {roomId,messageId:job.results[0].messageId as string,otherRoom:other.room.roomId,originId:origin.messageId};
  };
  const {roomId,messageId,otherRoom,originId}=await delivered().finally(async()=>{await automation.close();store.close();});
  const before=await f.upstream.messages(roomId,0,30);
  const reply=(await collaboration.messages(roomId,0,30)).messages.find(item=>item.messageId===messageId);
  assert.equal(messageHtmlArtifacts(reply as any)[0]?.content,html);
  const source={roomId,messageId,htmlIndex:0},metadata=artifactDownloadRoute+'?metadata=1';
  host=await startHost({root,upstream:f.upstream.options});
  assert.deepEqual(await hostRequest(root,'kteam-main',metadata,source),{ok:true,name:'flow.html'});
  let now=0;
  const frames=htmlPreviews(root,()=>now);
  await assert.rejects(frames.prepare({...source,url:'file:///tmp/fake'}),/unknown_field/);
  await assert.rejects(frames.prepare({...source,roomId:otherRoom}));
  const prepared=await frames.prepare(source);
  assert.match(prepared.url,/^kteam-preview:\/\/page\/[0-9a-f]{64}$/);
  assert.equal(prepared.name,'flow.html');
  assert.equal(prepared.bytes,Buffer.byteLength(html));
  assert.equal(frames.permits(prepared.url),true);
  assert.equal((await frames.respond(new Request(prepared.url,{method:'POST'}))).status,404);
  const [first,duplicate]=await Promise.all([frames.respond(new Request(prepared.url)),frames.respond(new Request(prepared.url))]);
  assert.equal(duplicate.status,404);
  assert.equal(frames.permits(prepared.url),false);
  assert.equal(await first.text(),html);
  assert.equal(first.headers.get('cache-control'),'no-store');
  const csp=first.headers.get('content-security-policy')!;
  for(const rule of ['sandbox allow-scripts',"script-src 'unsafe-inline'","connect-src 'none'","form-action 'none'","frame-src 'none'","worker-src 'none'"])assert.ok(csp.includes(rule));
  assert.doesNotMatch(csp,/allow-same-origin|allow-forms|allow-popups|allow-top-navigation|unsafe-eval/);
  const stale=await frames.prepare(source);
  now+=30001;
  assert.equal(frames.permits(stale.url),false);
  assert.equal((await frames.respond(new Request(stale.url))).status,404);
  const closed=await frames.prepare(source);
  frames.clear();
  assert.equal((await frames.respond(new Request(closed.url))).status,404);
  for(const route of [metadata,metadata+'&preview=html',artifactDownloadRoute]){
   await assert.rejects(hostRequest(root,'kteam-companion',route,source),/artifact_download_forbidden/);
   for(const forged of [{roomId:otherRoom},{messageId:originId},{htmlIndex:1}]){
    await assert.rejects(hostRequest(root,'kteam-main',route,{...source,...forged}),/message_html_unavailable/);
   }
   await assert.rejects(hostRequest(root,'kteam-main',route,{...source,content:html}),/unknown_field/);
  }
  await assert.rejects(hostRequest(root,'kteam-main',artifactLocationRoute,source),/artifact_location_forbidden/);
  assert.deepEqual(await saveArtifact(root,source,async()=>undefined),{ok:true,cancelled:true});
  assert.deepEqual(await hostArtifactDownload(root,source),Buffer.from(html));
  await host.close();host=await startHost({root,upstream:f.upstream.options});
  const target=join(f.root,'report.html');
  await saveArtifact(root,source,async name=>{assert.equal(name,'flow.html');return target;});
  assert.deepEqual(readFileSync(target),Buffer.from(html));
  assert.deepEqual((await f.upstream.messages(roomId,0,30)).messages,before.messages);
  const blocked=join(f.root,'revoked.html'),revoked=await frames.prepare(source);
  await assert.rejects(saveArtifact(root,source,async()=>{
   const current=(await f.upstream.membership(roomId)).room;
   assert.equal(f.broker.room.archiveRoom({roomId,expectedRoomRevision:current.revision},owner).ok,true);
   return blocked;
  }),/team_scope_changed|room_not_found/);
  assert.equal(existsSync(blocked),false);
  const unavailable=await frames.respond(new Request(revoked.url));
  assert.equal(unavailable.status,404);
  assert.doesNotMatch(await unavailable.text(),/render|script|flow.html/);
 }finally{await host?.close();await f.close();}
});
