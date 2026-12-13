import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {createVoiceAvailability} from '../desktop/renderer/src/voice-availability.js';

test('voice hint survives room changes and refreshes on save or window focus only when needed',async()=>{
 const events=new EventTarget();
 let reads=0,allowed=true;
 const hint=createVoiceAvailability(events,async()=>{reads++;return allowed;});
 const seen:boolean[]=[];
 const observe=()=>hint.subscribe(()=>seen.push(hint.getSnapshot()));
 const leaveA=observe();
 leaveA();
 const leaveB=observe();
 await setImmediate();
 leaveB();
 const returnA=observe();
 await setImmediate();
 assert.equal(reads,1);
 assert.deepEqual(seen,[true]);
 allowed=false;
 events.dispatchEvent(new Event('kteam:integration-settings-saved'));
 await setImmediate();
 assert.deepEqual(seen,[true,false]);
 returnA();
 allowed=true;
 events.dispatchEvent(new Event('focus'));
 await setImmediate();
 assert.equal(reads,2);
 const close=observe();
 await setImmediate();
 assert.equal(reads,3);
 assert.deepEqual(seen,[true,false,true]);
 close();
});

test('voice hint discards superseded reads and recovers from errors without retrying in a loop',async()=>{
 const events=new EventTarget();
 let reads=0;
 const hint=createVoiceAvailability(events,async()=>{
  reads++;
  if(reads===2)throw Error('unavailable');
  return true;
 });
 const seen:boolean[]=[];
 const unsubscribe=hint.subscribe(()=>seen.push(hint.getSnapshot()));
 events.dispatchEvent(new Event('focus'));
 events.dispatchEvent(new Event('kteam:integration-settings-saved'));
 await setImmediate();
 assert.equal(reads,2);
 assert.deepEqual(seen,[]);
 assert.equal(hint.getSnapshot(),false);
 events.dispatchEvent(new Event('focus'));
 await setImmediate();
 assert.equal(reads,3);
 assert.deepEqual(seen,[true]);
 unsubscribe();
});
