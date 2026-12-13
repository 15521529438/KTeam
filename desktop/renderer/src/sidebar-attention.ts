import {aimAvatars, resetAvatars} from './avatar-motion';

// One listener for both lists. Pointer coordinates never enter React state.
export function watchSidebar(sidebar:HTMLElement|null){
 if(!sidebar)return;
 const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
 let active:HTMLElement|undefined, pending:HTMLElement|undefined, frame:number|undefined;
 let x=0,y=0;

 function draw(){
  frame=undefined;
  if(active&&active!==pending)resetAvatars(active);
  active=pending?.isConnected?pending:undefined;
  if(active)aimAvatars(active,x,y);
 }
 function clear(){
  if(frame!==undefined)cancelAnimationFrame(frame);
  frame=undefined;
  pending=undefined;
  if(active)resetAvatars(active);
  active=undefined;
 }
 function move(event:PointerEvent){
  if(event.pointerType==='touch'||event.buttons||reduced.matches||document.hidden||!document.hasFocus()){
   clear();
   return;
  }
  const entry=event.target instanceof Element?event.target.closest('.room-entry,.pinned-entry'):null;
  pending=entry?.querySelector<HTMLElement>('button[data-room-id]')??undefined;
  if(!active&&!pending)return;
  x=event.clientX;
  y=event.clientY;
  if(frame===undefined)frame=requestAnimationFrame(draw);
 }
 const controller=new AbortController(),{signal}=controller;
 sidebar.addEventListener('pointermove',move,{passive:true,signal});
 for(const type of ['pointerleave','pointercancel','contextmenu'])sidebar.addEventListener(type,clear,{signal});
 sidebar.addEventListener('scroll',clear,{capture:true,passive:true,signal});
 window.addEventListener('blur',clear,{signal});
 document.addEventListener('visibilitychange',clear,{signal});
 reduced.addEventListener('change',clear,{signal});
 return ()=>{controller.abort();clear();};
}
