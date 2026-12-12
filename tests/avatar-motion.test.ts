import {test} from 'node:test';
import assert from 'node:assert/strict';
import {aimAvatars,observeWorkingAvatar,registerGaze,resetAvatars} from '../desktop/renderer/src/avatar-motion.js';

test('only the current sidebar portraits track gaze, with one activation and reset per visit',()=>{
 function portrait(left:number,sidebar=true){
  const styles=new Map<string,string>(),events:boolean[]=[];
  const element={
   closest:()=>sidebar?{}:null,
   getBoundingClientRect:()=>({left,top:30,width:28,height:28}),
   style:{setProperty:(key:string,value:string)=>styles.set(key,value),removeProperty:(key:string)=>styles.delete(key)}
  } as unknown as HTMLElement;
  const off=registerGaze(element,active=>events.push(active));
  return {element,styles,events,off};
 }
 const first=portrait(0),second=portrait(40),other=portrait(80),history=portrait(120,false);
 const row={querySelectorAll:()=>[first.element,second.element,history.element]} as unknown as HTMLElement;
 aimAvatars(row,34,15);
 assert.ok(Number(first.styles.get('--avatar-x'))>0);
 assert.ok(Number(second.styles.get('--avatar-x'))<0);
 assert.ok(Number(first.styles.get('--avatar-y'))<0);
 aimAvatars(row,34,15);
 aimAvatars(row,200,200);
 assert.deepEqual(first.events,[true]);
 assert.deepEqual(second.events,[true]);
 assert.ok(Number(first.styles.get('--avatar-y'))>0);
 resetAvatars(row);
 resetAvatars(row);
 assert.deepEqual(first.events,[true,false]);
 assert.equal(first.styles.size,0);
 first.off?.();
 aimAvatars(row,10,11);
 assert.deepEqual(first.events,[true,false]);
 assert.deepEqual(second.events,[true,false,true]);
 assert.deepEqual(other.events,[]);
 assert.deepEqual(history.events,[]);
});

test('one shared clock staggers visible work, stops on interruption and resumes without waking hidden rows',t=>{
 const media=Object.assign(new EventTarget(),{matches:false});
 const doc=Object.assign(new EventTarget(),{visibilityState:'visible',hasFocus:()=>true});
 const timers=new Set<()=>void>();
 const win=Object.assign(new EventTarget(),{
  matchMedia:()=>media,
  setInterval:(tick:()=>void)=>{timers.add(tick);return tick;},
  clearInterval:(tick:()=>void)=>timers.delete(tick)
 });
 let deliver:IntersectionObserverCallback;
 let observers=0;
 class Observer {
  constructor(callback:IntersectionObserverCallback){deliver=callback;observers++;}
  observe(){}
  unobserve(){}
  disconnect(){observers--;}
 }
 for(const [key,value] of Object.entries({document:doc,window:win,IntersectionObserver:Observer})){
  const old=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key);});
 }
 function show(target:Element,ratio:number){
  deliver([{target,isIntersecting:ratio>0,intersectionRatio:ratio} as IntersectionObserverEntry],{} as IntersectionObserver);
 }
 const a={} as Element,b={} as Element,hidden={} as Element;
 const visits=(element:Element,phase:number)=>{
  const steps:number[]=[];
  const stop=observeWorkingAvatar(element,next=>steps.push(next.animated?next.step:-1),phase);
  t.after(stop);
  return {steps,stop};
 };
 const first=visits(a,0);
 show(a,1);
 const second=visits(b,1),away=visits(hidden,2);
 show(b,1);
 show(b,1);
 show(hidden,0);
 assert.equal(observers,1);
 assert.equal(timers.size,1);
 assert.deepEqual(first.steps,[0]);
 for(const tick of timers)tick();
 assert.deepEqual(first.steps,[0]);
 assert.deepEqual(second.steps,[0,1]);
 show(a,0);
 show(b,0);
 assert.equal(timers.size,0);
 show(a,1);
 win.dispatchEvent(new Event('blur'));
 assert.equal(timers.size,0);
 win.dispatchEvent(new Event('focus'));
 assert.equal(timers.size,1);
 doc.visibilityState='hidden';
 doc.dispatchEvent(new Event('visibilitychange'));
 assert.equal(timers.size,0);
 media.matches=true;
 doc.visibilityState='visible';
 doc.dispatchEvent(new Event('visibilitychange'));
 assert.equal(timers.size,0);
 media.matches=false;
 media.dispatchEvent(new Event('change'));
 assert.equal(timers.size,1);
 assert.deepEqual(first.steps,[0,-1,0,-1,0,-1,0]);
 const replacement=visits(a,1);
 first.stop();
 assert.equal(timers.size,1);
 replacement.stop();
 assert.equal(timers.size,0);
 assert.deepEqual(away.steps,[]);
 second.stop();
 away.stop();
 assert.equal(observers,0);
});
