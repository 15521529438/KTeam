import {memo,useEffect,useMemo,useReducer,useSyncExternalStore,type CSSProperties} from 'react';
import {activityCues,activityForBot,type ActivityCue} from '../../../src/protocol/group-activity';
import type {Bot} from './api';
import {Avatar} from './avatar';
import type {activityFeed} from './use-group-activity';
import './group-activity.css';

function connectionFor(bot:Bot|undefined,models:readonly {id:string}[],connected:boolean):'online'|'offline'|'unknown'{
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

type Gesture=ActivityCue|'listen';
const Actor=memo(function Actor({id,bot,index,kind,gesture,direction,eventId,handoff}:{
 id:string;bot?:Bot;index:number;kind:ActivityCue;gesture?:Gesture;direction:number;eventId?:string;handoff?:string;
}){
 const override=gesture==='group'||gesture==='peer'||gesture==='done'?gesture:undefined;
 const cue=activityCues[override??kind],listening=gesture==='listen';
 const turning=listening||override==='peer'||(override==='group'&&direction!==0);
 const pose=turning?(direction>0?'right34':'left34'):cue.pose;
 const asleep=kind==='idle'&&!override&&!listening;
 const expression=override==='group'&&eventId&&eventId.charCodeAt(eventId.length-1)%3===0?'^_^':cue.symbol;
 const name=bot?.name??'群成员',label=name.replace(/ · KTeam .+$/,'')+'，'+(handoff??cue.label);
 return <div className="group-activity-actor" role="img" aria-label={label} title={label}
  data-kind={kind} data-override={override} data-gesture={gesture} data-task={!!gesture&&!override&&!listening||undefined}
  style={{gridColumn:index+1,'--index':index,'--direction':direction} as CSSProperties}>
  {!listening&&<span key={eventId??kind} className={override?'group-activity-pop':'group-activity-sign'} aria-hidden="true">{expression}</span>}
  <span className="group-activity-face" aria-hidden="true">
   <Avatar name={name} id={id} description={bot?.description} isAssistant={bot?.isAssistant} pose={pose}/>
   {asleep&&<span className="group-activity-lids"/>}
  </span>
 </div>;
});

export const GroupActivityStage=memo(function GroupActivityStage({frame:source,bots,configuredModels,connected}:{
 frame:ReturnType<typeof activityFeed>;bots:Bot[];configuredModels:readonly {id:string}[];connected:boolean;
}){
 const frame=useSyncExternalStore(source.subscribe,source.getSnapshot,source.getSnapshot);
 const [,draw]=useReducer((value:number)=>value+1,0);
 const actors=useMemo(()=>frame.members.slice(0,5).map(id=>{
  const bot=bots.find(candidate=>candidate.id===id);
  return {id,bot,connection:connectionFor(bot,configuredModels,connected)};
 }),[frame.members,bots,configuredModels,connected]);
 const now=Date.now(),playing=connected&&frame.foreground;
 const kinds=actors.map(({id,connection})=>connected?activityForBot(frame,id,connection,now):'unknown');
 const impulse=playing?frame.impulses.find(event=>event.start<=now&&now<event.end&&
  event.bots.every(id=>actors.some((actor,i)=>actor.id===id&&kinds[i]!=='attention'&&kinds[i]!=='offline'))):undefined;
 const first=impulse?actors.findIndex(actor=>actor.id===impulse.bots[0]):-1;
 // A group message can wake an idle neighbour. Only an observed peer exchange connects two members.
 const second=impulse?.kind==='peer'?actors.findIndex(actor=>actor.id===impulse.bots[1]):
  impulse?.kind==='group'?[first-1,first+1].find(i=>kinds[i]==='idle')??-1:-1;
 const gestures:Gesture[]=[];
 if(impulse){
  gestures[first]=impulse.kind;
  if(second>=0)gestures[second]=impulse.kind==='peer'?'peer':'listen';
 }else if(playing){
  const working=kinds.flatMap((kind,i)=>['idle','attention','offline','unknown'].includes(kind)?[]:[i]);
  for(const index of working.slice(0,2))gestures[index]=kinds[index]!;
 }

 // A single alarm expires visible activity or advances the short event queue.
 const deadlines=playing?[...actors.map(actor=>frame.work.get(actor.id)?.until),
  ...frame.impulses.flatMap(event=>[event.start,event.end])]:[];
 const next=deadlines.reduce<number>((at,candidate)=>candidate!==undefined&&candidate>now?Math.min(at,candidate):at,Infinity);
 useEffect(()=>{
  if(!Number.isFinite(next)||document.visibilityState!=='visible')return;
  const timer=window.setTimeout(draw,Math.max(0,next-Date.now())+1);
  return()=>window.clearTimeout(timer);
 },[next]);

 if(!actors.length)return null;
 const railStyle={'--actors-wide':actors.length,'--actors-narrow':Math.min(3,actors.length),
  '--duration':impulse&&`${impulse.end-impulse.start}ms`} as CSSProperties;
 const facing=second<0?0:Math.sign(second-first);
 const handoff=impulse?.handoff==='request'?['发出交接请求','收到交接请求']:impulse?.handoff==='result'?['发回交接结果','收到交接结果']:undefined;
 return <div className="group-activity" role="group" aria-label="群成员动态">
  <div className="group-activity-rail" style={railStyle} data-playing={playing||undefined} data-late-impulse={first>=3||second>=3||undefined}>
   {actors.map(({id,bot},index)=><Actor key={id} id={id} bot={bot} index={index}
    kind={kinds[index]!} gesture={gestures[index]} eventId={gestures[index]?impulse?.id:undefined}
    handoff={index===first?handoff?.[0]:index===second?handoff?.[1]:undefined}
    direction={index===first?facing:index===second?-facing:0}/>)}
   {impulse?.kind==='peer'&&<span key={impulse.id} className="group-activity-peer" aria-hidden="true"
    data-flow={handoff&&(facing>0?'right':'left')}
    style={{gridColumn:(Math.min(first,second)+1)+' / '+(Math.max(first,second)+2),
     '--span':Math.abs(first-second)+1} as CSSProperties}/>}
   {frame.members.length>5&&<span className="group-activity-more group-activity-wide" title={`另有 ${frame.members.length-5} 位群成员`}>+{frame.members.length-5}</span>}
   {frame.members.length>3&&<span className="group-activity-more group-activity-narrow" title={`另有 ${frame.members.length-3} 位群成员`}>+{frame.members.length-3}</span>}
  </div>
 </div>;
});
