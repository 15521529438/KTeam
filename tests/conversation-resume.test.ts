import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
 applySidebarRead,canResumeRoom,enterConversation,mergeRoomProjection,needsSidebarRead,sameRoomView,
 type RefreshOutcome,type RoomProjection,
} from '../desktop/renderer/src/conversation-resume.js';

const room={roomId:'a',revision:3,kind:'direct'};
const first=mergeRoomProjection(undefined,{
 roomId:'a',work:{jobs:[{state:'delivered'}],tasks:['task']},shared:{library:['file']},proposals:[{id:'proposal'}],
},room,'host');

test('unchanged signed-cursor deltas retain the same room work and shared view, including on a repeated return',()=>{
 const idle=mergeRoomProjection(first,{roomId:'a'},room,'host');
 assert.equal(sameRoomView(idle,room,'host'),true);
 assert.equal(canResumeRoom(idle,false),true);
 assert.equal(idle.work,first.work);
 assert.equal(idle.shared,first.shared);
 assert.deepEqual(mergeRoomProjection(idle,{roomId:'a'},room,'host'),idle);
 const next=mergeRoomProjection(idle,{roomId:'a',work:{jobs:[]},proposals:[]},room,'host');
 assert.deepEqual(next.work,{jobs:[]});
 assert.deepEqual(next.proposals,[]);
 assert.equal(next.shared,idle.shared);
});

test('room, host, membership revision and owner cursor resets cannot inherit stale controls',()=>{
 for(const [target,instance,reset] of [
  [{...room,roomId:'b'},'host',false],[room,'new-host',false],[room,undefined,false],
  [{...room,revision:4},'host',false],[{...room,kind:'group'},'host',false],[room,'host',true],
 ] as const){
  const changed=mergeRoomProjection(first,{roomId:target.roomId,reset},target,instance);
  assert.equal(changed.work,undefined);
  assert.equal(changed.shared,undefined);
  assert.equal(changed.proposals,undefined);
  assert.equal(canResumeRoom(changed,false),false);
 }
 assert.equal(mergeRoomProjection(first,{roomId:'b'},room,'host').work,undefined);
});

test('incomplete views, unresolved submissions, interrupted work and stale assignments keep opening checks',()=>{
 for(const work of [undefined,{pendingSubmissions:[{id:'pending'}]},{jobs:[{state:'stopped'}]},{recovery:{canContinue:true}}])
  assert.equal(canResumeRoom({...first,work},false),false);
 assert.equal(canResumeRoom({...first,shared:undefined},false),false);
 assert.equal(canResumeRoom(first,true),false);
 const roles:RoomProjection['roles']={
  revision:4,signature:'v',status:'ready',judged:true,coordinatorBotId:'bot',coordinatorSource:'inferred',spokespersonBotId:'bot',duties:{},reason:'',
 };
 assert.equal(canResumeRoom({...first,roles},true),true);
 const older={roomId:'a',roles:{...roles,revision:3}};
 assert.equal(mergeRoomProjection({...first,roles},older,room,'host').roles,roles);
 assert.equal(mergeRoomProjection({...first,roles},{...older,reset:true},room,'host').roles,older.roles);
 assert.equal(canResumeRoom({...first,roles:{...roles,stale:true}},true),false);
});

async function open(outcome:RefreshOutcome,warm=false,stopAt?:string,ready=true){
 const calls:string[]=[];
 await enterConversation({
  current:()=>!stopAt||!calls.includes(stopAt),ready,group:true,
  refresh:async request=>{
   calls.push(request.enter?'enter':request.force?'force':'refresh');
   request.onResult?.(outcome,warm);
  },
  connect:async()=>{calls.push('connect');return true;},
  reconcile:async()=>{calls.push('reconcile');},
  ensureRoles:async()=>{calls.push('roles');},
 });
 return calls;
}

test('a warm switch still verifies the owner, while restart and incomplete reads retain recovery',async()=>{
 assert.deepEqual(await open('read',true),['enter']);
 assert.deepEqual(await open('read'),['enter','reconcile','roles','refresh']);
 assert.deepEqual(await open('offline'),['enter','connect','reconcile','roles','force']);
 assert.deepEqual(await open('error'),['enter','reconcile','roles','force']);
 assert.deepEqual(await open('read',false,undefined,false),['enter','connect','reconcile','roles','refresh']);
});

test('scope rejection, duplicate refresh and navigation away cancel remaining opening work',async()=>{
 assert.deepEqual(await open('revoked'),['enter']);
 assert.deepEqual(await open('busy'),['enter']);
 assert.deepEqual(await open('offline',false,'connect'),['enter','connect']);
 assert.deepEqual(await open('read',false,'reconcile'),['enter','reconcile']);
 assert.deepEqual(await open('read',false,'roles'),['enter','reconcile','roles']);
});

test('a read sidebar needs no duplicate update, while manual unread and new replies are acknowledged',()=>{
 const read={unread:false,lastMessage:{roomSequence:7}};
 assert.equal(needsSidebarRead(read,7),false);
 assert.equal(needsSidebarRead(read,8),true);
 assert.equal(needsSidebarRead({...read,manualUnread:true},7),true);
 assert.equal(needsSidebarRead({...read,unread:true},7),true);
 assert.equal(needsSidebarRead({unread:false,lastMessage:null},0),false);
});

test('read receipts update only the confirmed row and preserve newer messages and mutations',()=>{
 const initial=[{roomId:'a',sidebarRevision:3,manualUnread:true,unread:true,lastMessage:{roomSequence:8}},
  {roomId:'b',sidebarRevision:1,manualUnread:true,unread:true,lastMessage:{roomSequence:6}}];
 const receipt={sidebarRevision:4,manualUnread:false,readThrough:7};
 const partial=applySidebarRead(initial,'a',receipt);
 assert.equal(partial[0]?.unread,true);
 assert.equal(partial[0]?.manualUnread,false);
 assert.equal(partial[1],initial[1]);
 assert.equal(applySidebarRead(partial,'a',receipt),partial);
 assert.equal(applySidebarRead(initial,'absent',receipt),initial);
 assert.equal(applySidebarRead(initial,'a',{...receipt,sidebarRevision:2,readThrough:8}),initial);
 assert.equal(applySidebarRead(initial,'a',{...receipt,readThrough:8})[0]?.unread,false);
});
