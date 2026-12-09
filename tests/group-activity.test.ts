import {test} from 'node:test';
import assert from 'node:assert/strict';
import {activityForBot,emptyGroupActivity,groupMessageImpulses,groupWorkActivity,peerActivity} from '../src/protocol/group-activity.js';

const now=Date.parse('2026-12-06T10:00:00Z'),startedAt=new Date(now-300).toISOString();
const members=new Set(['alpha','beta']);
const roomId='group';
const tool=(name:string)=>({id:'job',roomId,state:'running',activeBotId:'alpha',
 execution:{phase:'tool',botId:'alpha',toolName:name},toolTrace:[{id:'start',type:'tool_started',name,botId:'alpha',startedAt,state:'running'}]});
const activity=(jobs:Parameters<typeof groupWorkActivity>[2]['jobs'])=>groupWorkActivity(roomId,members,{jobs},now);

test('only a current, exact local job and active trace establish a tool or model',()=>{
 for(const [name,kind] of [
  ['read','file-read'],['glob','file-read'],['grep','file-read'],['write','file-write'],['edit','file-write'],
  ['bash','command'],['web_search','web-search'],['web_fetch','web-fetch'],['web-search','busy'],['Read','busy'],
 ]){
  assert.equal(activity([tool(name!)]).get('alpha')?.kind,kind,name);
 }
 const job=tool('read');
 assert.equal(activity([{...job,roomId:'other'}]).size,0);
 assert.equal(activity([{...job,state:'delivered'}]).size,0);
 assert.equal(activity([{...job,state:'stopping'}]).get('alpha')?.kind,'busy');
 assert.equal(activity([{...job,toolTraceLimited:true}]).get('alpha')?.kind,'busy');
 assert.equal(groupWorkActivity(roomId,members,{jobs:[job],activeLimited:true},now).get('alpha')?.kind,'busy');
 assert.equal(activity([job,{...job,id:'parallel'}]).get('alpha')?.kind,'busy');
 const model={...job,execution:{phase:'model',botId:'alpha'},toolTrace:[{id:'model',type:'model_request_started',botId:'alpha',startedAt,state:'running'}]};
 assert.equal(activity([model]).get('alpha')?.kind,'model');
 assert.equal(activity([{...model,toolTrace:[...model.toolTrace,{...model.toolTrace[0]!,type:'usage_updated'}]}]).get('alpha')?.kind,'busy');
 assert.equal(groupWorkActivity(roomId,members,{jobs:[job]},now+6001).get('alpha')?.kind,'busy');
});

test('explicit close, approval, offline and unknown take precedence over previous work',()=>{
 const job=tool('edit'),finish={...job.toolTrace[0]!,id:'result',type:'tool_finished',state:'completed',finishedAt:startedAt};
 const completed={...job,toolTrace:[...job.toolTrace,finish]};
 assert.deepEqual(activity([completed]).get('alpha'),{kind:'busy',receipt:{id:'job/result',at:now-300}});
 const legacy={...completed,toolTrace:[...job.toolTrace,{...finish,finishedAt:undefined}]};
 assert.deepEqual(activity([legacy]).get('alpha'),{kind:'busy'});
 const failed={...completed,toolTrace:[...job.toolTrace,{...finish,state:'failed'}]};
 assert.deepEqual(activity([failed]).get('alpha'),{kind:'busy'});
 const work=groupWorkActivity(roomId,members,{jobs:[job],approvals:[{roomId,botId:'alpha',expiresAt:now+500}]},now);
 const frame={...emptyGroupActivity,work,ready:true,complete:true};
 assert.equal(activityForBot(frame,'alpha','offline',now),'attention');
 assert.equal(activityForBot(frame,'alpha','offline',now+501),'offline');
 assert.equal(activityForBot(frame,'beta','online',now),'idle');
 assert.equal(activityForBot({...frame,complete:false},'beta','online',now),'unknown');
 assert.equal(activityForBot({...frame,ready:false},'beta','online',now),'unknown');
 assert.equal(activityForBot({...frame,work:activity([job])},'alpha','online',now+6001),'busy');
});

test('accepted live group deltas emit only fresh, visible messages from authorized agents',()=>{
 const message=(id:string,roomSequence:number,logicalAgentId='alpha')=>({roomId,messageId:id,roomSequence,createdAt:startedAt,sender:{kind:'agent',logicalAgentId}});
 const seen=new Set<string>(),baseline=message('history',9);
 assert.deepEqual(groupMessageImpulses(roomId,members,[baseline],8,now,seen,false),[]);
 const batch=[
  baseline,message('watermark',8),message('alpha-live',10),
  {...message('private',11),sourceRef:{kind:'bot_private_message'}},
  {...message('internal',12),envelope:{}},
  {...message('other-room',13),roomId:'other'},
  {...message('stale',14),createdAt:new Date(now-6001).toISOString()},
  message('unknown-member',15,'stranger'),
  message('beta-live',16,'beta'),
 ];
 const cues=groupMessageImpulses(roomId,members,batch,9,now,seen,true);
 assert.deepEqual(cues.map(cue=>[cue.id,...cue.bots]),[['message/alpha-live','alpha'],['message/beta-live','beta']]);
 assert.deepEqual(groupMessageImpulses(roomId,members,batch,9,now,seen,true),[]);
 groupMessageImpulses(roomId,members,Array.from({length:300},(_,i)=>message('bounded-'+i,i+30)),16,now,seen,false);
 assert.equal(seen.size,256);
});

test('private exchange cues require authorized participants and a strictly newer count',()=>{
 const old={id:'exchange',originId:'origin',participantIds:['alpha','beta'],messageCount:2};
 const next={...old,messageCount:3};
 assert.deepEqual(peerActivity(old,next,members,now),{
  id:'exchange/exchange/3',exchangeId:'exchange',at:now,kind:'peer',bots:['alpha','beta'],
 });
 assert.equal(peerActivity(undefined,next,members,now),undefined);
 assert.equal(peerActivity(next,next,members,now),undefined);
 assert.equal(peerActivity(next,old,members,now),undefined);
 assert.equal(peerActivity(old,next,new Set(['alpha']),now),undefined);
 assert.equal(peerActivity(old,{...next,participantIds:['alpha','alpha']},members,now),undefined);
 assert.equal(peerActivity(old,{...next,originId:'other'},members,now),undefined);
});
