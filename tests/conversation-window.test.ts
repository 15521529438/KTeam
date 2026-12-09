import {test} from 'node:test';
import assert from 'node:assert/strict';
import {conversationWindow,mergeConversationWindow,acceptsConversationUpdate,WINDOW_MESSAGES,WINDOW_BYTES} from '../src/protocol/conversation-window.js';
const messages=(start:number,count:number,text='synthetic')=>Array.from({length:count},(_,index)=>({messageId:'message-'+(start+index),roomId:'room',roomSequence:start+index,text}));
test('five thousand canonical messages remain in a bounded UI window without duplicate or backwards cursor application',()=>{
 let window=conversationWindow<ReturnType<typeof messages>[number]>('room');for(let start=1;start<=5000;start+=50){window=mergeConversationWindow(window,{messages:messages(start,50),hasMoreBefore:start>1},'updates',true);assert.ok(window.messages.length<=WINDOW_MESSAGES);assert.ok(new TextEncoder().encode(JSON.stringify(window.messages)).length<=WINDOW_BYTES);}
 assert.equal(window.cursor,5000);assert.equal(window.messages.at(-1)?.roomSequence,5000);assert.equal(window.hasOlder,true);const duplicate=mergeConversationWindow(window,{messages:messages(4951,50)},'updates',true);assert.deepEqual(duplicate.messages,window.messages);window.feedCursor='current';assert.equal(acceptsConversationUpdate(window,{roomId:'room',previousCursor:'old'}),false);assert.equal(acceptsConversationUpdate(window,{roomId:'other',previousCursor:'current'}),false);assert.equal(acceptsConversationUpdate(window,{roomId:'room',previousCursor:'current'}),true);
});
test('reading old history keeps its anchor while new pages accumulate and only an explicit latest read clears the gap',()=>{
 let window=mergeConversationWindow(conversationWindow('room'),{messages:messages(101,50),hasMoreBefore:true},'latest');window=mergeConversationWindow(window,{messages:messages(51,50),hasMoreBefore:true},'older',false);assert.equal(window.messages[0]?.roomSequence,51);assert.equal(window.hasNewer,true);const anchor=window.messages;
 window=mergeConversationWindow(window,{messages:messages(151,50)},'updates',false);assert.deepEqual(window.messages,anchor);assert.equal(window.newerCount,50);window=mergeConversationWindow(window,{messages:messages(151,50)},'updates',false);assert.equal(window.newerCount,50);window=mergeConversationWindow(window,{messages:messages(201,50)},'updates',true);assert.deepEqual(window.messages,anchor);assert.equal(window.hasNewer,true);
 window=mergeConversationWindow(window,{messages:messages(201,50),hasMoreBefore:true},'latest');assert.equal(window.messages[0]?.roomSequence,201);assert.equal(window.messages.at(-1)?.roomSequence,250);assert.equal(window.hasNewer,false);assert.equal(window.newerCount,0);
});
test('large Unicode pages obey byte bounds and source gaps are preserved without invented sequence rows',()=>{
 const text='\u5408\u6210'.repeat(14000);let window=mergeConversationWindow(conversationWindow('room'),{messages:messages(1,50,text)},'latest');assert.ok(new TextEncoder().encode(JSON.stringify(window.messages)).length<=WINDOW_BYTES);assert.ok(window.messages.length<50);assert.equal(window.hasOlder,true);window=mergeConversationWindow(window,{messages:[{messageId:'gap',roomId:'room',roomSequence:1000,text:'source gap'}]},'updates',true);assert.equal(window.cursor,1000);assert.ok(window.messages.every(message=>message.roomSequence<=50||message.roomSequence===1000));assert.throws(()=>mergeConversationWindow(window,{messages:[{messageId:'foreign',roomId:'another',roomSequence:1001}]},'updates'),/conversation_window_scope/);
});

test('older history can advance across pages containing only internal records',()=>{
 let window=mergeConversationWindow(conversationWindow('room'),{messages:[],fromSequence:401,toSequence:600,hasMoreBefore:true},'updates');
 assert.equal(window.olderBefore,401);
 assert.equal(window.cursor,600);
 window=mergeConversationWindow(window,{messages:[]},'updates');
 assert.equal(window.hasOlder,true);
 window=mergeConversationWindow(window,{messages:[],fromSequence:201,toSequence:400,hasMoreBefore:true},'older');
 assert.equal(window.olderBefore,201);
 window=mergeConversationWindow(window,{messages:messages(1,1),fromSequence:1,toSequence:200},'older');
 assert.equal(window.messages[0]?.roomSequence,1);
 assert.equal(window.hasOlder,false);
 assert.equal(window.cursor,600);
});

test('older pages retain the viewport at the byte limit and keep trimmed history reachable',()=>{
 const text='界'.repeat(15000);
 const latest=mergeConversationWindow(conversationWindow('room'),{messages:messages(101,7,text),hasMoreBefore:true},'latest');
 const older=mergeConversationWindow(latest,{messages:messages(94,7,text),fromSequence:94,hasMoreBefore:true},'older',false,{first:'message-106',last:'message-107'});
 assert.ok(older.messages.some(message=>message.messageId==='message-106'));
 assert.equal(older.messages.at(-1)?.messageId,'message-107');
 assert.equal(older.hasNewer,false);
 assert.equal(older.hasOlder,true);
 assert.equal(older.olderBefore,older.messages[0]?.roomSequence);
 assert.ok(older.olderBefore!>94);
 assert.ok(new TextEncoder().encode(JSON.stringify(older.messages)).length<=WINDOW_BYTES);
});
