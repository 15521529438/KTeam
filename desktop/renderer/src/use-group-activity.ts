import {useCallback,useEffect,useRef,useState} from 'react';
import {
 activityAge,emptyGroupActivity,groupMessageImpulses,groupWorkActivity,peerActivity,recentActivity,
 type ActivityImpulse,type GroupActivity,type GroupWork,
} from '../../../src/protocol/group-activity';
import type {Message} from './api';
import type {PeerExchange} from '../../../src/service/peer-exchanges';

type ScheduledImpulse=ActivityImpulse&{start:number;end:number};
export type ActivityFrame=Omit<GroupActivity,'impulses'>&{roomId?:string;generation?:number;foreground?:boolean;impulses:ScheduledImpulse[]};
type AcceptedUpdate={
 roomId:string;generation:number;members:string[];after:number;work?:GroupWork;messages:Message[];
 reset:boolean;history:boolean;workFailed:boolean;startedAt:number;focusEpoch:number;
};
const emptyFrame:ActivityFrame={...emptyGroupActivity,impulses:[]};
const sameMembers=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((id,i)=>id===b[i]);
const canPlay=()=>document.visibilityState==='visible'&&document.hasFocus();

function schedule(queued:ScheduledImpulse[],events:ActivityImpulse[],now:number){
 const next=queued.filter(event=>event.end>now&&recentActivity(event.at,now));
 if(!events.length)return next.length===queued.length?queued:next;
 for(const event of events){
  if(next.length===2||next.some(previous=>previous.id===event.id))continue;
  const start=next.at(-1)?.end??now,duration=event.kind==='done'?450:700;
  if(start<event.at+activityAge)next.push({...event,start,end:Math.min(start+duration,event.at+activityAge)});
 }
 return next;
}

export function useGroupActivity(){
 const [frame,setFrame]=useState(emptyFrame);
 const current=useRef(emptyFrame),epoch=useRef(0),synced=useRef(false);
 const peerBaseline=useRef(new Map<string,PeerExchange>());
 const seen=useRef(new Set<string>()),seenReceipts=useRef(new Set<string>());
 const publish=useCallback((next:ActivityFrame)=>{
  current.current=next;
  setFrame(previous=>{
   if(previous.roomId!==next.roomId||previous.generation!==next.generation||previous.ready!==next.ready||
      previous.complete!==next.complete||previous.foreground!==next.foreground||!sameMembers(previous.members,next.members)||previous.impulses!==next.impulses||
      previous.work.size!==next.work.size)return next;
   for(const [id,activity] of next.work){
    const prior=previous.work.get(id);
    if(!prior||prior.kind!==activity.kind||prior.until!==activity.until)return next;
   }
   return previous;
  });
 },[]);
 const suspend=useCallback(()=>{
  epoch.current++;
  synced.current=false;
  peerBaseline.current.clear();
  const foreground=canPlay();
  if(current.current.foreground!==foreground||current.current.impulses.length)publish({...current.current,foreground,impulses:[]});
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
  synced.current=false;
  peerBaseline.current.clear();
  if(current.current.roomId!==roomId||current.current.generation!==generation)return;
  publish({...emptyFrame,roomId,generation,members:revoked?[]:current.current.members});
 },[publish]);
 const update=useCallback((input:AcceptedUpdate)=>{
  const {roomId,generation,work,workFailed}=input;
  let prior=current.current;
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
  publish({roomId,generation,members,work:activity,complete,ready,foreground:canPlay(),impulses:schedule(queue,replacements,now)});
  return live;
 },[publish]);
 const peers=useCallback((roomId:string,generation:number,readEpoch:number,observedSince:number,live:boolean,
  origins:ReadonlySet<string>,next:ReadonlyMap<string,PeerExchange>)=>{
  const prior=current.current;
  if(prior.roomId!==roomId||prior.generation!==generation)return;
  const retained=prior.impulses.filter(event=>!event.exchangeId||next.has(event.exchangeId));
  const queue=retained.length===prior.impulses.length?prior.impulses:retained;
  const now=Date.now(),events:ActivityImpulse[]=[];
  if(readEpoch===epoch.current){
   const play=live&&prior.ready&&synced.current&&recentActivity(observedSince,now)&&canPlay();
   const members=new Set(prior.members),baseline=peerBaseline.current;
   for(const id of baseline.keys())if(!next.has(id))baseline.delete(id);
   for(const exchange of next.values()){
    if(!origins.has(exchange.originId))continue;
    if(play&&events.length<2){
     const event=peerActivity(baseline.get(exchange.id),exchange,members,now);
     if(event)events.push(event);
    }
    baseline.set(exchange.id,exchange);
   }
  }
  if(queue!==prior.impulses||events.length)publish({...prior,impulses:schedule(queue,events,now)});
 },[publish]);
 return {frame,epoch,update,fail,peers,suspend};
}
