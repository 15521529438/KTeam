import {test} from 'node:test';
import assert from 'node:assert/strict';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {listGroupTopics} from '../src/service/group-topics.js';
import {GroupMembers} from '../src/service/group-members.js';
import {ConversationSidebar} from '../src/service/sidebar.js';
import {intentHash} from '../src/protocol/aimp.js';
const user={requestSource:'user'};
async function fixture(){
 const upstreams=await realUpstreams(),store=new TeamStore(upstreams.root);
 const coordinator=new TeamCoordinator(upstreams.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});
 const a=await coordinator.createMember({name:'策略师',modelId:'fixture',requestId:'topic-a'},user),b=await coordinator.createMember({name:'研究员',modelId:'fixture',requestId:'topic-b'},user);
 const group=await coordinator.createGroup({title:'多话题测试群',memberAgentIds:[a.bot.id,b.bot.id],requestId:'topic-group'},user);
 const send=async(roomId:string,body:string)=>{const id='msg_'+crypto.randomUUID().replaceAll('-',''),envelope={aimp:'1.0',id,room_id:roomId,thread_id:'thread-'+roomId,from:'human://kteam.local/user.local',to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body},membership=await upstreams.upstream.membership(roomId);return upstreams.upstream.sendMessage(roomId,{expectedRoomRevision:membership.room.revision,kind:'text',text:body,threadId:envelope.thread_id,contextScope:{kind:'room_only'},responsePolicy:'none',mentions:[],idempotencyKey:'aimp:'+id,sourceRef:{kind:'aimp_l0',envelope,intentHash:intentHash(envelope as any)}});};
 return {...upstreams,store,coordinator,a:a.bot.id,b:b.bot.id,roomId:group.room.roomId,send,close:async()=>{store.close();await upstreams.close();}};
}
test('group topics create a fresh broker Room with the same members and an isolated transcript',async()=>{
 const f=await fixture();try{
  const root=await f.upstream.membership(f.roomId),rootIds=(root.members as any[]).filter((m:any)=>m.status==='active'&&m.subject?.kind==='agent').map((m:any)=>String(m.subject.logicalAgentId)).sort();assert.deepEqual(rootIds,[f.a,f.b].sort());
  const made=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-1'},user);
  assert.equal(made.rootId,f.roomId);assert.equal(made.topic.title,'新话题');assert.notEqual(made.topic.roomId,f.roomId);assert.deepEqual(listGroupTopics(f.store,f.roomId).map(topic=>topic.roomId),[made.topic.roomId]);
  const topic=await f.upstream.membership(made.topic.roomId),topicIds=(topic.members as any[]).filter((m:any)=>m.status==='active'&&m.subject?.kind==='agent').map((m:any)=>String(m.subject.logicalAgentId)).sort();assert.deepEqual(topicIds,rootIds);assert((topic.members as any[]).some((m:any)=>m.status==='active'&&m.role==='owner'&&m.subject?.userId==='user.local'));assert.equal(f.store.settings(made.topic.roomId)?.kind,'group');
  await f.send(f.roomId,'root only');await f.send(made.topic.roomId,'topic only');
  const rootMessages=((await f.upstream.messages(f.roomId,0,50)).messages as any[]).map(message=>message.text),topicMessages=((await f.upstream.messages(made.topic.roomId,0,50)).messages as any[]).map(message=>message.text);
  assert(rootMessages.includes('root only'));assert(!rootMessages.includes('topic only'));assert(topicMessages.includes('topic only'));assert(!topicMessages.includes('root only'));
  const retried=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-1'},user);assert.deepEqual(retried,made);assert.equal(listGroupTopics(f.store,f.roomId).length,1);
  assert.equal((await f.upstream.membership(made.topic.roomId)).room.roomId,made.topic.roomId);
 }finally{await f.close();}
});
test('creating from a topic resolves the group root, rejects non-users and direct chats, and conflicts on a reused request for another group',async()=>{
 const f=await fixture();try{
  const first=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-first'},user);
  const second=await f.coordinator.createGroupTopic({roomId:first.topic.roomId,requestId:'topic-second'},user);
  assert.equal(second.rootId,f.roomId);assert.equal(second.topic.title,'新话题 2');assert.equal(listGroupTopics(f.store,f.roomId).length,2);
  await assert.rejects(f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-agent'},{requestSource:'agent'}),/user_action_required/);
  const direct=f.store.state<any>('direct-room:'+f.a).roomId;await assert.rejects(f.coordinator.createGroupTopic({roomId:direct,requestId:'topic-direct'},user),/group_required/);
  const other=await f.coordinator.createGroup({title:'另一个群',memberAgentIds:[f.a],requestId:'topic-other-group'},user);
  await assert.rejects(f.coordinator.createGroupTopic({roomId:other.room.roomId,requestId:'topic-first'},user),/room_create_request_conflict/);
  assert.equal(listGroupTopics(f.store,f.roomId).length,2);
 }finally{await f.close();}
});
test('member changes in one topic apply to every sibling topic room of the group',async()=>{
 const f=await fixture();try{
  const topic=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-sync'},user),members=new GroupMembers(f.upstream,f.store);
  const c=await f.coordinator.createMember({name:'开发',modelId:'fixture',requestId:'topic-c'},user);
  let view=await members.view(f.roomId);await members.control(f.roomId,{action:'add',botIds:[c.bot.id],expectedRoomRevision:view.roomRevision,requestId:'topic-add'},user);
  for(const roomId of [f.roomId,topic.topic.roomId]){const ids=(await members.view(roomId)).memberIds;assert.deepEqual(ids,[f.a,f.b,c.bot.id].sort());}
  view=await members.view(topic.topic.roomId);await members.control(topic.topic.roomId,{action:'remove',botIds:[f.b],expectedRoomRevision:view.roomRevision,requestId:'topic-remove'},user);
  for(const roomId of [f.roomId,topic.topic.roomId]){const ids=(await members.view(roomId)).memberIds;assert.deepEqual(ids,[f.a,c.bot.id].sort());}
 }finally{await f.close();}
});
test('deleting a group removes its topic rooms with it and clears the topic list',async()=>{
 const f=await fixture();try{
  const topic=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-delete'},user),sidebar=new ConversationSidebar(f.upstream,f.store,async roomId=>{f.store.pause(roomId);});
  const snapshot=await f.upstream.membership(f.roomId);
  const receipt=await sidebar.control(f.roomId,{action:'delete',expectedRevision:0,expectedRoomRevision:Number((snapshot.room as any).revision),requestId:'delete-group'});
  assert.equal(receipt.ok,true);assert.equal(f.store.state('deleted-conversation:'+f.roomId),true);assert.equal(listGroupTopics(f.store,f.roomId).length,0);
  await assert.rejects(f.upstream.membership(topic.topic.roomId),/room_not_found/);
  await assert.rejects(f.upstream.membership(f.roomId),/room_not_found/);
 }finally{await f.close();}
});
test('deleting one topic removes only that topic and keeps the group and sibling topics',async()=>{
 const f=await fixture();try{
  const first=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-del-1'},user),second=await f.coordinator.createGroupTopic({roomId:f.roomId,requestId:'topic-del-2'},user),sidebar=new ConversationSidebar(f.upstream,f.store,async roomId=>{f.store.pause(roomId);});
  const snapshot=await f.upstream.membership(first.topic.roomId),input={action:'delete',expectedRevision:0,expectedRoomRevision:Number((snapshot.room as any).revision),requestId:'delete-topic-1'};
  const receipt=await sidebar.control(first.topic.roomId,input);
  assert.equal(receipt.ok,true);assert.deepEqual(await sidebar.control(first.topic.roomId,input),receipt);
  assert.deepEqual(listGroupTopics(f.store,f.roomId).map(topic=>topic.roomId),[second.topic.roomId]);
  await assert.rejects(f.upstream.membership(first.topic.roomId),/room_not_found/);
  assert.equal((await f.upstream.membership(f.roomId)).room.roomId,f.roomId);assert.equal((await f.upstream.membership(second.topic.roomId)).room.roomId,second.topic.roomId);
  const secondSnapshot=await f.upstream.membership(second.topic.roomId);await sidebar.control(second.topic.roomId,{action:'delete',expectedRevision:0,expectedRoomRevision:Number((secondSnapshot.room as any).revision),requestId:'delete-topic-2'});
  assert.equal(listGroupTopics(f.store,f.roomId).length,0);assert.equal((await f.upstream.membership(f.roomId)).room.roomId,f.roomId);
 }finally{await f.close();}
});
