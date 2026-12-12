import {useCallback,useEffect,useRef,useState} from 'react';
import {
 activityAge,emptyGroupActivity,groupMessageImpulses,groupWorkActivity,peerActivity,recentActivity,
 type ActivityImpulse,type GroupActivity,type GroupWork,
} from '../../../src/protocol/group-activity';
import type {Message} from './api';
import type {PeerExchange} from '../../../src/service/peer-exchanges';

type GestureImpulse=ActivityImpulse&{handoff?:'request'|'result'};
type ScheduledImpulse=GestureImpulse&{start:number;end:number};
export type ActivityFrame=Omit<GroupActivity,'impulses'>&{roomId?:string;generation?:number;foreground?:boolean;impulses:ScheduledImpulse[]};
type AcceptedUpdate={
 roomId:string;generation:number;members:string[];after:number;work?:GroupWork;messages:Message[];
 reset:boolean;history:boolean;workFailed:boolean;startedAt:number;focusEpoch:number;
};
const emptyFrame:ActivityFrame={...emptyGroupActivity,impulses:[]};
const sameMembers=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((id,i)=>id===b[i]);
const canPlay=()=>document.visibilityState==='visible'&&document.hasFocus();
const impulseDuration={done:640,group:980,peer:1120};

// Counts establish a new exchange but not who sent it. Use direction only for one new dated receipt.
export function peerGesture(previous:PeerExchange|undefined,next:PeerExchange,members:Set<string>,now:number):GestureImpulse|undefined{
 const event=peerActivity(previous,next,members,now);
 if(!event||!previous||next.rootJobId!==previous.rootJobId||next.messageCount!==previous.messageCount+1||!next.handoffs?.length)return event;
 const seen=new Set(previous.handoffs?.map(line=>line.messageId));
 const fresh=next.handoffs.filter(line=>!seen.has(line.messageId));
 const line=fresh[0];
 if(fresh.length!==1||!line?.messageId||line.from===line.to||!event.bots.includes(line.from)||!event.bots.includes(line.to)||
    !recentActivity(Date.parse(line.at??''),now))return event;
 return {...event,bots:[line.from,line.to],handoff:line.kind};
}

function schedule(queued:ScheduledImpulse[],events:GestureImpulse[],now:number){
 const next=queued.filter(event=>event.end>now&&recentActivity(event.at,now));
 if(!events.length)return next.length===queued.length?queued:next;
 for(const event of events){
  if(next.length===2||next.some(previous=>previous.id===event.id))continue;
  const start=next.at(-1)?.end??now,duration=impulseDuration[event.kind];
  if(start<event.at+activityAge)next.push({...event,start,end:Math.min(start+duration,event.at+activityAge)});
 }
 return next;
}

// Keep the room identity in the app shell. Only the header subscribes to its changing cues.
export function activityFeed(initial:ActivityFrame){
 let frame=initial;
 const listeners=new Set<()=>void>();
 return {
  roomId:initial.roomId,generation:initial.generation,
  getSnapshot:()=>frame,
  subscribe(listener:()=>void){
   listeners.add(listener);
   return ()=>listeners.delete(listener);
  },
  publish(next:ActivityFrame){
   if(frame.roomId!==next.roomId||frame.generation!==next.generation)return;
   if(frame.ready===next.ready&&frame.complete===next.complete&&frame.foreground===next.foreground&&
      sameMembers(frame.members,next.members)&&frame.impulses===next.impulses&&frame.work.size===next.work.size&&
      [...next.work].every(([id,activity])=>{
       const prior=frame.work.get(id);
       return prior?.kind===activity.kind&&prior.until===activity.until;
      }))return;
   frame=next;
   for(const listener of listeners)listener();
  },
 };
}

export function useGroupActivity(){
 const [frame,setFrame]=useState(()=>activityFeed(emptyFrame));
 const source=useRef(frame),epoch=useRef(0),synced=useRef(false);
 const peerBaseline=useRef(new Map<string,PeerExchange>());
 const seen=useRef(new Set<string>()),seenReceipts=useRef(new Set<string>());
 const publish=useCallback((next:ActivityFrame)=>{
  if(source.current.roomId!==next.roomId||source.current.generation!==next.generation){
   source.current=activityFeed(next);
   setFrame(source.current);
  }else source.current.publish(next);
 },[]);
 const suspend=useCallback(()=>{
  epoch.current++;
  synced.current=false;
  peerBaseline.current.clear();
  const foreground=canPlay(),prior=source.current.getSnapshot();
  if(prior.foreground!==foreground||prior.impulses.length)publish({...prior,foreground,impulses:[]});
 },[publish]);
 useEffect(()=>{
  window.addEventListener('blur',suspend);
  window.addEventListener('focus',suspend);
  document.addEventListener('visibilitychange',suspend);
  return()=>{
   window.removeEventListener('blur',suspend);
   window.removeEventListener('focus',suspend);
   document.removeEventListener('visibilitychange',suspend);
  };
 },[suspend]);
 const fail=useCallback((roomId:string,generation:number,revoked=false)=>{
  const prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation)return;
  synced.current=false;
  peerBaseline.current.clear();
  publish({...emptyFrame,roomId,generation,members:revoked?[]:prior.members});
 },[publish]);
 const update=useCallback((input:AcceptedUpdate)=>{
  const {roomId,generation,work,workFailed}=input;
  let prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation){
   peerBaseline.current.clear();
   prior=emptyFrame;
   synced.current=false;
   seen.current.clear();
   seenReceipts.current.clear();
  }
  const now=Date.now(),members=[...new Set(input.members)],memberIds=new Set(members);
  const stable=sameMembers(members,prior.members);
  if(!stable||input.reset||input.history||workFailed)peerBaseline.current.clear();
  const ready=!workFailed&&(work?true:prior.ready);
  const complete=ready&&(work?!work.activeLimited:prior.complete);
  const live=ready&&synced.current&&stable&&!input.reset&&!input.history&&input.focusEpoch===epoch.current&&canPlay();
  const activity=workFailed?emptyFrame.work:work?groupWorkActivity(roomId,memberIds,work,now):prior.work;
  const replacements=groupMessageImpulses(roomId,memberIds,input.messages,input.after,now,seen.current,live);
  const eligible=live?prior.impulses.filter(event=>event.bots.every(id=>memberIds.has(id)&&activity.get(id)?.kind!=='attention')):emptyFrame.impulses;
  const queue=eligible.length===prior.impulses.length?prior.impulses:eligible;
  if(work&&!input.reset){
   for(const [id,value] of activity){
    const receipt=value.receipt;
    if(!receipt||seenReceipts.current.has(receipt.id))continue;
    if(seenReceipts.current.size>=256)seenReceipts.current.delete(seenReceipts.current.values().next().value!);
    seenReceipts.current.add(receipt.id);
    if(live&&!replacements.length&&recentActivity(receipt.at,now)&&
       (prior.work.get(id)?.until!==undefined||receipt.at>=input.startedAt))
     replacements.push({...receipt,kind:'done',bots:[id]});
   }
  }
  synced.current=ready&&!input.history&&input.focusEpoch===epoch.current&&canPlay();
  publish({roomId,generation,members:stable?prior.members:members,work:activity,complete,ready,foreground:canPlay(),impulses:schedule(queue,replacements,now)});
  return live;
 },[publish]);
 const peers=useCallback((roomId:string,generation:number,readEpoch:number,observedSince:number,live:boolean,
  origins:ReadonlySet<string>,next:ReadonlyMap<string,PeerExchange>)=>{
  const prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation)return;
  const retained=prior.impulses.filter(event=>!event.exchangeId||next.has(event.exchangeId));
  const queue=retained.length===prior.impulses.length?prior.impulses:retained;
  const now=Date.now(),events:GestureImpulse[]=[];
  if(readEpoch===epoch.current){
   const play=live&&prior.ready&&synced.current&&recentActivity(observedSince,now)&&canPlay();
   const members=new Set(prior.members),baseline=peerBaseline.current;
   for(const id of baseline.keys())if(!next.has(id))baseline.delete(id);
   for(const exchange of next.values()){
    if(!origins.has(exchange.originId))continue;
    if(play&&events.length<2){
     const event=peerGesture(baseline.get(exchange.id),exchange,members,now);
     if(event)events.push(event);
    }
    baseline.set(exchange.id,exchange);
   }
  }
  if(queue!==prior.impulses||events.length)publish({...prior,impulses:schedule(queue,events,now)});
 },[publish]);
 return {frame,epoch,update,fail,peers,suspend};
}
