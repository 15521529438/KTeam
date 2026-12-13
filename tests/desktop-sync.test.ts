import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {startDesktopSync} from '../desktop/renderer/src/desktop-sync.js';

function fixture(t:TestContext,actions:Partial<Parameters<typeof startDesktopSync>[0]>={}){
 t.mock.timers.enable({apis:['setTimeout']});
 let now=0,visible=true;
 t.mock.method(performance,'now',()=>now);
 const tick=async(ms:number)=>{now+=ms;t.mock.timers.tick(ms);await settle();};
 const calls={room:[] as boolean[],inbox:0,connection:0,directory:0,watch:0};
 const sync=startDesktopSync({
  visible:()=>visible,ready:()=>true,active:()=>false,
  connection:async()=>{calls.connection++;return true;},
  inbox:async()=>{calls.inbox++;},
  directory:async()=>{calls.directory++;},
  room:async force=>{calls.room.push(force);return 'read';},
  watch:async()=>{calls.watch++;return {cursor:'a:1:0',changed:false,upstreamChanged:false};},
  ...actions,
 });
 t.after(()=>sync.stop());
 return {calls,tick,sync,hide(){visible=false;sync.pause();},show(){visible=true;sync.resume();}};
}

test('hidden window does not rearm an outstanding subscription and focus events share one refresh',async t=>{
 let reply!:(value:{cursor:string;changed:boolean;upstreamChanged:boolean})=>void;
 let watches=0;
 const f=fixture(t,{watch:()=>{watches++;return new Promise(resolve=>{reply=resolve;});}});
 f.hide();
 reply({cursor:'a:2:0',changed:true,upstreamChanged:true});
 await f.tick(60000);
 assert.deepEqual(f.calls.room,[]);
 f.show();f.show();
 await f.tick(0);
 assert.equal(watches,2);
 assert.deepEqual(f.calls.room,[true]);
 assert.equal(f.calls.inbox,1);
 assert.equal(f.calls.connection,1);
 f.sync.stop();
 reply({cursor:'a:3:1',changed:true,upstreamChanged:true});
 await f.tick(60000);
 assert.equal(watches,2);
 assert.deepEqual(f.calls.room,[true]);
});

test('busy room retains a forced trailing refresh without blocking inbox or directory',async t=>{
 const forces:boolean[]=[];
 let release!:()=>void;
 const f=fixture(t,{room:async force=>{
  forces.push(force);
  if(forces.length===1){await new Promise<void>(resolve=>{release=resolve;});return 'busy';}
  return 'read';
 }});
 await f.tick(2000);
 f.sync.resume();f.sync.resume();
 await f.tick(1500);
 assert.deepEqual(forces,[false]);
 assert.equal(f.calls.inbox,2);
 assert.equal(f.calls.directory,1);
 release();await settle();await f.tick(0);
 assert.deepEqual(forces,[false,true]);
 await f.tick(2000);
 assert.equal(forces.length,2);
});

test('old hosts retain short polling, a new host refreshes the connection and projections',async t=>{
 let attempt=0;
 const f=fixture(t,{watch:async()=>{
  if(++attempt===1)throw Error('route_not_found');
  if(attempt===2)return {cursor:'a:1:0',changed:false,upstreamChanged:false};
  return {cursor:'b:1:0',changed:true,upstreamChanged:true};
 }});
 await settle();
 await f.tick(2000);await f.tick(2000);
 assert.deepEqual(f.calls.room,[false,false]);
 await f.tick(1000);await f.tick(50);await f.tick(0);
 assert.deepEqual(f.calls.room,[false,false,true]);
 await f.tick(1500);
 assert.equal(f.calls.connection,2);
});

test('active rooms keep short refreshes, failed reads retry independently',async t=>{
 let attempts=0;
 const f=fixture(t,{active:()=>true,inbox:async()=>++attempts!==1});
 await settle();
 await f.tick(2000);await f.tick(2000);await f.tick(500);
 assert.deepEqual(f.calls.room,[false,false]);
 assert.equal(attempts,2);
 assert.equal(f.calls.directory,0);
});
