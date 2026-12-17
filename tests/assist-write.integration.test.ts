import assert from 'node:assert/strict';
import {test} from 'node:test';
import {join} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {initConfig} from '../src/service/config.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {BusinessFollowups} from '../src/service/business-followup.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {ConversationService} from '../src/service/conversation.js';
import {AssistWrites} from '../src/service/assist-write.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';

test('assist notes use the original private follow-up transaction, revocable one-shot approval and independent read-back',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host');
 initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});
 let store=new TeamStore(root);
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  const coordinator=new TeamCoordinator(f.upstream,store,1,{
   catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})
  });
  const bot=await coordinator.createMember({name:'报价核实',modelId:'fixture',requestId:'assist-note-bot'},{requestSource:'user'});
  const roomId=bot.roomId;
  const message=await new CollaborationService(f.upstream).send({
   aimp:'1.0',id:'msg_a'.padEnd(36,'0'),room_id:roomId,thread_id:'fixture',from:LOCAL_HUMAN,to:[],mentions:[],
   ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'原始交付约定'
  });
  const messageId=String(message.messageId);
  const original=await f.upstream.messages(roomId,0,30);
  const service=()=>new BusinessFollowups(new ConversationService(root,f.upstream,store),f.upstream,store);
  const records=service();
  const title='按客户回执核验范围',assistId='synthetic-session',text='客户尚未确认，需核实模块范围';
  await records.change({roomId,messageId,expectedRevision:0,action:{kind:'create',plans:[
   {title,obstacle:'facts',dueAt:Date.now()+3_600_000,leadMinutes:15}
  ]}});
  const target={roomId,messageId,index:0};
  const prepare={...target,action:'prepare',assistId,expectedRevision:1,text};
  let mono=1234,now=Date.now(),remaining=Infinity;
  const active=(id:string,room:string)=>id===assistId&&room===roomId&&--remaining>=0;
  const open=()=>new AssistWrites(service(),store,active,()=>mono,()=>now);
  let writes=open();
  const review=async(input=prepare)=>{
   const response=await writes.invoke(input);
   assert.equal(response.status,'review');
   assert.equal(response.title,title);
   assert.equal(response.text,input.text);
   assert.equal(response.expiresAt,now+30_000);
   return {action:'confirm',ticket:response.ticket,assistId};
  };
  const read=async()=>(await service().list(roomId)).items[0]!;
  for(const invalid of [{source:'group'},{requestSource:'user'},{text:' '},{text:'x'.repeat(1001)},{index:6}]){
   await assert.rejects(writes.invoke({...prepare,...invalid}),/assist_write_invalid/);
  }
  for(const invalid of [{assistId:'revoked'},{roomId:'other'},{messageId:'other'},{expectedRevision:2},{index:1}]){
   await assert.rejects(writes.invoke({...prepare,...invalid}),/assist_write_changed/);
  }
  const cancelled=await review();
  assert.equal((await writes.invoke({...cancelled,action:'cancel'})).status,'cancelled');
  await assert.rejects(writes.invoke(cancelled),/assist_write_changed/);
  const stopped=await review();
  writes.cancelAssist(assistId);
  await assert.rejects(writes.invoke(stopped),/assist_write_changed/);
  const expired=await review();
  mono+=30_000;
  await assert.rejects(writes.invoke(expired),/assist_write_changed/);
  // Lease revoked after ownership reads and before the SQLite commit: both rows roll back.
  const revoked=await review();
  remaining=1;
  await assert.rejects(writes.invoke(revoked),/assist_write_changed/);
  remaining=Infinity;
  assert.equal((await read()).revision,1);
  assert.deepEqual(store.operationsWithPrefix('assist-note:'),[]);

  const confirmed=await review();
  await assert.rejects(writes.invoke({...confirmed,text:'变更后的内容'}),/assist_write_invalid/);
  await assert.rejects(writes.invoke({...confirmed,assistId:'other'}),/assist_write_changed/);
  mono+=29_999;
  const concurrent=await Promise.allSettled([writes.invoke(confirmed),writes.invoke(confirmed)]);
  const winner=concurrent.filter(row=>row.status==='fulfilled');
  assert.equal(winner.length,1);
  assert.equal(winner[0]!.value.status,'saved');
  const revision2=await read();
  assert.equal(revision2.revision,2);
  assert.deepEqual(revision2.events[1]!.action,{kind:'update',index:0,change:{kind:'note',text}});
  const receipts=store.operationsWithPrefix('assist-note:');
  assert.equal(receipts.length,1);
  for(const plain of [text,title,roomId,messageId,confirmed.ticket])assert(!JSON.stringify(receipts).includes(plain));
  await assert.rejects(writes.invoke({...prepare,expectedRevision:2}),/assist_note_duplicate/);

  const check={action:'check',...target,expectedRevision:1,ticket:confirmed.ticket};
  assert.equal((await writes.invoke({...check,ticket:expired.ticket})).status,'unknown');
  const stale=await review({...prepare,text:'第二条',expectedRevision:2});
  await records.change({roomId,messageId,expectedRevision:2,action:{kind:'update',index:0,change:{kind:'note',text:'人工补充'}}});
  await assert.rejects(writes.invoke(stale),/followup_conflict/);
  assert.equal((await writes.invoke(check)).status,'saved');
  assert.equal(store.operationsWithPrefix('assist-note:').length,1);

  // Reopen the real SQLite database. A read can reconcile an unobserved response but cannot reissue it.
  store.close();store=new TeamStore(root);writes=open();
  await assert.rejects(writes.invoke(confirmed),/assist_write_changed/);
  assert.equal((await writes.invoke(check)).status,'saved');
  assert.deepEqual(await writes.invoke({...target,action:'recent'}),{ok:true,status:'recent',text,savedAt:now});
  assert.equal((await read()).revision,3);
  store.close();
  host=await startHost({root,upstream:f.upstream.options});
  const endpoint='/v1/business-followups/assist-write';
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  await assert.rejects(hostRequest(root,'kteam-companion',endpoint,check),/user_action_required/);
  await assert.rejects(api.assistWrite(prepare),/assist_write_changed/);
  assert.equal((await api.assistWrite(check)).status,'saved');
  await host.close();host=undefined;
  store=new TeamStore(root);writes=open();
  now+=604_799_999;
  assert.equal((await writes.invoke(check)).status,'saved');
  now++;
  assert.equal((await writes.invoke(check)).status,'unknown');
  await assert.rejects(writes.invoke(confirmed),/assist_write_changed/);
  assert.deepEqual(store.operationsWithPrefix('assist-note:'),[]);
  assert.equal((await read()).events.length,3);
  assert.deepEqual((await f.upstream.messages(roomId,0,30)).messages,original.messages);
  store.setState('deleted-conversation:'+roomId,true);
  await assert.rejects(writes.invoke(check),/followup_source_unavailable/);
 }finally{
  await host?.close();
  store.close();
  await f.close();
 }
});
