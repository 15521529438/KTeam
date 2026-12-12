type Motion = {animated:boolean;step:number};
type Entry = {notify:(next:Motion)=>void;active:boolean;phase:number;step:number};
const entries = new Map<Element,Entry>();
const visible = new Set<Entry>();
let observer:IntersectionObserver|undefined, motion:MediaQueryList|undefined;
let timer:number|undefined, beat=0;

// Share one clock, but stagger turns. Adding a hidden row never wakes the other portraits.
function tick(){
 beat=(beat+1)%3;
 for(const entry of visible){
  if(entry.active&&entry.phase===beat)entry.notify({animated:true,step:++entry.step});
 }
}

function playback(event?:Event){
 const play=event?.type!=='blur'&&document.visibilityState==='visible'&&document.hasFocus()&&!motion?.matches;
 for(const entry of visible){
  if(entry.active===play)continue;
  entry.active=play;
  entry.notify({animated:play,step:play?entry.step:0});
 }
 if(play&&visible.size){
  if(timer===undefined)timer=window.setInterval(tick,1150);
 }else if(timer!==undefined){
  window.clearInterval(timer);
  timer=undefined;
 }
}

export function observeWorkingAvatar(element:Element,notify:Entry['notify'],phase=0){
 if(!observer){
  motion=window.matchMedia('(prefers-reduced-motion: reduce)');
  motion.addEventListener('change',playback);
  document.addEventListener('visibilitychange',playback);
  window.addEventListener('focus',playback);
  window.addEventListener('blur',playback);
  observer=new IntersectionObserver(changes=>{
   for(const change of changes){
    const entry=entries.get(change.target);
    if(!entry)continue;
    if(change.isIntersecting&&change.intersectionRatio>=.01){
     visible.add(entry);
    }else{
     visible.delete(entry);
     if(entry.active)entry.notify({animated:false,step:0});
     entry.active=false;
    }
   }
   playback();
  },{threshold:.01});
 }
 const previous=entries.get(element);
 const entry={notify,phase:phase%3,active:false,step:0};
 entries.set(element,entry);
 if(previous&&visible.delete(previous)){
  visible.add(entry);
  playback();
 }
 observer.observe(element);
 return ()=>{
  if(entries.get(element)!==entry)return;
  observer?.unobserve(element);
  entries.delete(element);
  if(visible.delete(entry)&&!visible.size)playback();
  if(entries.size)return;
  observer?.disconnect();
  observer=undefined;
  motion?.removeEventListener('change',playback);
  motion=undefined;
  document.removeEventListener('visibilitychange',playback);
  window.removeEventListener('focus',playback);
  window.removeEventListener('blur',playback);
 };
}

type Gaze={show:(on:boolean)=>void;x?:number;y?:number};
const gazes=new WeakMap<HTMLElement,Gaze>();

// Only sidebar Bots participate. Photos, history and the group stage keep their own artwork.
export function registerGaze(element:HTMLElement,show:Gaze['show']){
 if(!element.closest('button[data-room-id]'))return;
 gazes.set(element,{show});
 return ()=>{gazes.delete(element);};
}

function direction(offset:number,size:number){
 return Math.round(20*offset/Math.hypot(size,offset))/20;
}

export function aimAvatars(row:HTMLElement,clientX:number,clientY:number){
 // Read all group members before writing any styles. Bounds stay fixed as the artwork leans.
 const targets=Array.from(row.querySelectorAll<HTMLElement>('.bot-avatar'),element=>({
  element,gaze:gazes.get(element),box:element.getBoundingClientRect()
 }));
 for(const {element,gaze,box} of targets){
  if(!gaze||!box.width||!box.height)continue;
  const x=direction(clientX-box.left-box.width/2,box.width*.85);
  const y=direction(clientY-box.top-box.height/2,box.height*.65);
  if(gaze.x===undefined)gaze.show(true);
  if(gaze.x!==x)element.style.setProperty('--avatar-x',String(x));
  if(gaze.y!==y)element.style.setProperty('--avatar-y',String(y));
  gaze.x=x;
  gaze.y=y;
 }
}

export function resetAvatars(row:HTMLElement){
 for(const element of row.querySelectorAll<HTMLElement>('.bot-avatar')){
  const gaze=gazes.get(element);
  if(gaze?.x===undefined)continue;
  gaze.x=gaze.y=undefined;
  gaze.show(false);
  element.style.removeProperty('--avatar-x');
  element.style.removeProperty('--avatar-y');
 }
}
