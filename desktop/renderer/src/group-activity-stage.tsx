import {memo,useEffect,useReducer,useRef,type CSSProperties} from 'react';
import {activityCues,activityForBot,type ActivityCue} from '../../../src/protocol/group-activity';
import type {Bot} from './api';
import {Avatar} from './avatar';
import type {ActivityFrame} from './use-group-activity';
import './group-activity.css';

function connectionFor(bot:Bot|undefined,models:readonly {id:string}[],connected:boolean){
 if(!connected)return 'unknown';
 const external=bot?.connection;
 if(external){
  if(external.status==='connected'&&external.receiving===true)return 'online';
  if(['connected','revoked','expired','disconnected'].includes(external.status))return 'offline';
  return 'unknown';
 }
 const binding=bot?.binding;
 if(binding?.kind==='local-native'||binding?.kind==='xiaok-hosted'&&models.some(model=>model.id===binding.modelId))
  return 'online';
 return 'unknown';
}

const gestures:Partial<Record<ActivityCue,{atPeak:string;duration:number}>>={
 'file-read':{atPeak:'translateY(3px) rotate(10deg)',duration:560},
 'file-write':{atPeak:'translate(3px, 2px) rotate(12deg)',duration:570},
 command:{atPeak:'translateY(3px) scale(.96)',duration:480},
 'web-search':{atPeak:'translateY(-6px) rotate(-10deg)',duration:680},
 'web-fetch':{atPeak:'translateY(4px) rotate(8deg)',duration:610},
 model:{atPeak:'translateY(-5px) scale(1.035)',duration:840},
 busy:{atPeak:'translateY(2px) rotate(6deg)',duration:550},
 idle:{atPeak:'scale(1.045, 1.085)',duration:1650},
 done:{atPeak:'translateY(-7px) scale(1.07)',duration:450},
};

function playGestures(rail:HTMLElement){
 const reduced=window.matchMedia('(prefers-reduced-motion: reduce)');
 const stop=()=>animations.forEach(animation=>animation.cancel());
 const animations:Animation[]=[];
 if(reduced.matches||document.visibilityState!=='visible'||!document.hasFocus()||
    getComputedStyle(rail).getPropertyValue('--activity-motion').trim()==='0')return;
 for(const face of rail.querySelectorAll<HTMLElement>('.group-activity-face[data-gesture]')){
  if(!face.getClientRects().length)continue;
  const kind=face.dataset.gesture as ActivityCue;
  const direction=Number(face.dataset.direction??0);
  const gesture=kind==='group'||kind==='peer'?{
   atPeak:`translate(${direction*7}px, ${kind==='group'?-6:-4}px) rotate(${direction*8}deg)`,
   duration:kind==='group'?620:660,
  }:gestures[kind];
  if(!gesture)continue;
  animations.push(face.animate([
   {transform:'none'},
   {transform:gesture.atPeak,offset:kind==='idle'?.55:.38},
   {transform:'none'},
  ],{duration:gesture.duration,delay:Number(face.dataset.delay??0),easing:'ease-in-out'}));
 }
 reduced.addEventListener('change',stop);
 return ()=>{
  reduced.removeEventListener('change',stop);
  stop();
 };
}

export const GroupActivityStage=memo(function GroupActivityStage({frame,bots,configuredModels,connected}:{
 frame:ActivityFrame;bots:Bot[];configuredModels:readonly {id:string}[];connected:boolean;
}){
 const [,draw]=useReducer((value:number)=>value+1,0),rail=useRef<HTMLDivElement>(null);
 const now=Date.now();
 const members=frame.members.slice(0,5).map(id=>{
  const bot=bots.find(candidate=>candidate.id===id),connection=connectionFor(bot,configuredModels,connected);
  const kind=connected?activityForBot(frame,id,connection,now):'unknown';
  return {id,bot,kind};
 });
 const impulse=connected&&frame.foreground?frame.impulses.find(event=>event.start<=now&&now<event.end&&
  event.bots.every(id=>members.some(member=>member.id===id&&member.kind!=='attention'&&member.kind!=='offline'))):undefined;
 const first=impulse?members.findIndex(member=>member.id===impulse.bots[0]):-1;
 const second=impulse?.kind==='peer'?members.findIndex(member=>member.id===impulse.bots[1]):-1;
 const near=impulse?.kind==='group'?(first>0?first-1:first+1):-1;
 const peerTrack=first>=0&&second>=0?{
  gridColumn:(Math.min(first,second)+1)+' / '+(Math.max(first,second)+2),
  gridRow:1,
 } satisfies CSSProperties:undefined;
 const late=first>=3||second>=3;
 const motion=new Map<number,ActivityCue>();
 if(frame.foreground&&connected){
  if(impulse){
   motion.set(first,impulse.kind);
   const partner=second>=0?second:near;
   if(partner>=0&&partner<members.length)motion.set(partner,impulse.kind);
  }else{
   for(const [index,member] of members.entries()){
    if(gestures[member.kind]&&member.kind!=='idle'&&motion.size<2)
     motion.set(index,member.kind);
   }
   for(const [index,member] of members.entries()){
    if(member.kind==='idle'&&motion.size<2)motion.set(index,'idle');
   }
  }
 }
 const motionKey=(impulse?.id??'')+JSON.stringify([...motion]);
 useEffect(()=>{if(rail.current)return playGestures(rail.current);},[motionKey]);

 // A single alarm expires visible activity or advances the short event queue.
 const deadlines=connected&&frame.foreground?[...members.map(member=>frame.work.get(member.id)?.until),
  ...frame.impulses.flatMap(event=>[event.start,event.end])]:[];
 const next=deadlines.reduce<number>((at,candidate)=>candidate!==undefined&&candidate>now?Math.min(at,candidate):at,Infinity);
 useEffect(()=>{
  if(!Number.isFinite(next)||document.visibilityState!=='visible')return;
  const timer=window.setTimeout(draw,Math.max(0,next-Date.now()));
  return()=>window.clearTimeout(timer);
 },[next]);

 if(!members.length)return null;
 const railStyle={'--actors-wide':members.length,'--actors-narrow':Math.min(3,members.length)} as CSSProperties;
 return <div className="group-activity" role="group" aria-label="群成员动态">
  <div className="group-activity-rail" ref={rail} style={railStyle} data-late-impulse={late||undefined}>
   {members.map(({id,bot,kind},index)=>{
    const cue=activityCues[kind],inPeer=!!peerTrack&&(index===first||index===second);
    const override:ActivityCue|undefined=impulse&&index===first&&impulse.kind!=='peer'?impulse.kind:inPeer?'peer':undefined;
    const status=override?activityCues[override]:cue;
    const ahead=(index===first?second>=0?second:near:first)>index;
    const lookingAtMember=inPeer||index===near;
    const pose=lookingAtMember?(ahead?'right34':'left34'):status.pose;
    const expression=override==='group'&&impulse&&impulse.id.charCodeAt(impulse.id.length-1)%3===0?'^_^':status.symbol;
    const label=(bot?.name.replace(/ · KTeam .+$/,'')??'群成员')+'，'+status.label;
    const asleep=status===activityCues.idle&&!lookingAtMember;
    const gesture=kind==='attention'||kind==='offline'?undefined:motion.get(index);
    return <div className="group-activity-actor" key={id} role="img" aria-label={label} title={label}
     data-kind={kind} data-override={override} style={{gridColumn:index+1}}>
     <span className="group-activity-sign" aria-hidden="true">{cue.symbol}</span>
     <span className="group-activity-face" aria-hidden="true" data-gesture={gesture}
      data-direction={impulse&&ahead?1:-1} data-delay={gesture==='idle'?index*180:undefined}>
      <Avatar {...bot} name={bot?.name??'群成员'} id={id} pose={pose}/>
      {asleep&&<span className="group-activity-lids"/>}
     </span>
     {override&&override!=='peer'&&<span key={impulse?.id} className="group-activity-pop" data-effect={override} aria-hidden="true">{expression}</span>}
     {inPeer&&<span className="group-activity-peer-compact" aria-hidden="true">{activityCues.peer.symbol}</span>}
    </div>;
   })}
   {peerTrack&&<span className="group-activity-peer" style={peerTrack} aria-hidden="true">
    <span>{activityCues.peer.symbol}</span>
   </span>}
   {frame.members.length>5&&<span className="group-activity-more group-activity-wide" title={`另有 ${frame.members.length-5} 位群成员`}>+{frame.members.length-5}</span>}
   {frame.members.length>3&&<span className="group-activity-more group-activity-narrow" title={`另有 ${frame.members.length-3} 位群成员`}>+{frame.members.length-3}</span>}
  </div>
 </div>;
});
