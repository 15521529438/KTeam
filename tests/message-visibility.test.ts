import {test} from 'node:test';
import assert from 'node:assert/strict';
import {observeReading} from '../desktop/renderer/src/message-visibility.js';

test('a shared message observer requires one uninterrupted foreground second and forgets removed rows',t=>{
 const timers=new Map<number,()=>void>(),seen:string[]=[];
 let index=0,count=0,disconnected=0,focused=true;
 const win=Object.assign(new EventTarget(),{
  setTimeout(run:()=>void,ms:number){assert.equal(ms,1000);timers.set(++index,run);return index;},
  clearTimeout(id:number){timers.delete(id);},
 });
 const doc=Object.assign(new EventTarget(),{hasFocus:()=>focused,visibilityState:'visible'});
 let notify:(...rows:[Element,number,number?][])=>void;
 class Observer{
  constructor(send:(entries:Partial<IntersectionObserverEntry>[])=>void,{threshold}:{threshold:number}){
   count++;
   assert.equal(threshold,1);
   notify=(...rows)=>send(rows.map(([target,intersectionRatio,time=performance.now()])=>({target,intersectionRatio,time})));
  }
  observe(){}
  unobserve(){}
  disconnect(){disconnected++;}
 }
 const env={window:win,document:doc,IntersectionObserver:Observer};
 for(const [key,value] of Object.entries(env)){
  const original=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>{if(original)Object.defineProperty(globalThis,key,original);else Reflect.deleteProperty(globalThis,key);});
 }
 const a={isConnected:true} as Element,b={isConnected:true} as Element;
 const removeA=observeReading(a,()=>seen.push('a')),removeB=observeReading(b,()=>seen.push('b'));
 assert.equal(count,1);
 notify!([a,1],[b,.98]);
 assert.equal(timers.size,1);
 focused=false;
 win.dispatchEvent(new Event('blur'));
 assert.equal(timers.size,0);
 focused=true;
 win.dispatchEvent(new Event('focus'));
 assert.equal(timers.size,1);
 notify!([a,0],[b,1]);
 assert.equal(timers.size,1);
 doc.visibilityState='hidden';
 doc.dispatchEvent(new Event('visibilitychange'));
 assert.equal(timers.size,0);
 doc.visibilityState='visible';
 doc.dispatchEvent(new Event('visibilitychange'));
 const stale=[...timers.values()][0]!;
 removeB();
 assert.equal(timers.size,0);
 const removeReplacement=observeReading(b,()=>seen.push('replacement'));
 notify!([b,1,-1]);
 stale();
 assert.equal(timers.size,0);
 notify!([b,1],[b,1]);
 assert.equal(timers.size,1);
 for(const run of timers.values())run();
 assert.deepEqual(seen,['replacement']);
 removeA();
 assert.equal(disconnected,0);
 removeReplacement();
 assert.equal(disconnected,1);
 assert.equal(timers.size,0);
 win.dispatchEvent(new Event('focus'));
 assert.equal(timers.size,0);
});
