import {useEffect,useMemo,useRef,useState} from 'react';
import {commandRoutes,type CommandRoute} from '../../../src/protocol/command-map';
import type {StatusBoardSnapshot} from '../../../src/protocol/status-board';
import type {Sector} from './command-chart';
import {api} from './api';

type RouteView = {
 routes:CommandRoute[];
 newRoutes?:CommandRoute[];
 jobBots?:ReadonlyMap<string,string>;
 loading?:boolean;
 failed?:boolean;
};
const empty:RouteView={routes:[]};
type RecordRow = {roomId:string;id:string;originId:string;activeBotId?:string};

// The live window may extend the saved origins. Never infer an actor from a display name.
export function routeLookup(roomId:string,members:string[],jobs:RecordRow[],snapshot?:StatusBoardSnapshot) {
 const legacy=new Set(snapshot && [...snapshot.blocks.inProgress,...snapshot.blocks.blocked,...(snapshot.blocks.completed??[]),...(snapshot.blocks.inactive??[])]
  .filter(item=>!item.botId&&item.roomId===roomId&&(!item.sourceRoomId||item.sourceRoomId===roomId))
  .map(item=>item.jobId));
 const jobBots=new Map<string,string>();
 const origins=new Set<string>();
 for(const job of jobs){
  if(job.roomId!==roomId)continue;
  if(legacy.has(job.id)&&job.activeBotId&&members.includes(job.activeBotId))jobBots.set(job.id,job.activeBotId);
  origins.add(job.originId);
 }
 for(const id of snapshot?.origins?.find(group=>group.roomId===roomId)?.originIds??[])origins.add(id);
 const originIds=[...origins].filter(id=>typeof id==='string'&&!!id.trim()&&id.length<=160).slice(0,100);
 return {originIds,jobBots};
}

/** Only dated receipts observed during continuous foreground use may start an animation. */
export function freshRoutes(previous:CommandRoute[],routes:CommandRoute[],baseline:number,now:number) {
 if(!baseline||previous===routes)return [];
 const known=new Set(previous.map(row=>row.messageId));
 return routes.filter(row=>{
  const at=Date.parse(row.at??'');
  return !known.has(row.messageId)&&at>=baseline&&at<=now&&now-at<12000;
 });
}

export function useRoutes(sector:Sector|undefined,snapshot?:StatusBoardSnapshot,revision?:number):RouteView {
 const room=sector?.room;
 const roomId=room?.kind==='group'&&room.roomId===sector?.roomId?room.roomId:undefined;
 const membership=JSON.stringify([room?.revision,room?.memberAgentIds]);
 const scope=useMemo(()=>({roomId,members:room?.memberAgentIds??[]}),[roomId,membership]);
 const [view,setView]=useState<RouteView & {scope:typeof scope}>();
 const request=useRef<(saved?:StatusBoardSnapshot)=>void>(undefined);
 useEffect(()=>{
  const {roomId:target,members}=scope;
  if(!target||!members.length)return;
  let saved:StatusBoardSnapshot|undefined;
  let generation=0,busy=false,queued=false,failed=false,closed=false;
  let nextRead=0,baseline=0,timer:number|undefined,flash:number|undefined;
  let previous:RouteView=empty;
  const foreground=()=>document.visibilityState==='visible'&&document.hasFocus();
  const publish=(value:RouteView)=>{previous=value;setView({...value,scope});};
  const schedule=()=>{
   if(closed||!foreground())return;
   if(busy){queued=true;return;}
   if(timer===undefined)timer=window.setTimeout(read,Math.max(0,nextRead-Date.now()));
  };
  // No polling loop. Coalesce accepted changes, allowing one follow-up while a read is in flight.
  const read=async()=>{
   timer=undefined;
   if(closed||!foreground())return;
   const token=generation,started=Date.now();
   const current=()=>!closed&&generation===token&&foreground();
   busy=true;
   nextRead=started+4000;
   try{
    const {jobs}=await api.workRecords({roomId:target});
    if(!current())return;
    const {originIds,jobBots}=routeLookup(target,members,jobs,saved);
    const exchanges=originIds.length?(await api.peerExchanges({roomId:target,originIds})).exchanges:[];
    if(!current())return;
    const rows=commandRoutes(exchanges,originIds,members);
    const routes=JSON.stringify(previous.routes)===JSON.stringify(rows)?previous.routes:rows;
    const fresh=freshRoutes(previous.routes,routes,baseline,Date.now());
    baseline=started;
    failed=false;
    const old=previous.jobBots;
    const identities=old&&old.size===jobBots.size&&[...jobBots].every(([id,bot])=>old.get(id)===bot)?old:jobBots;
    if(routes!==previous.routes||identities!==old||previous.failed){
     window.clearTimeout(flash);
     publish({routes,jobBots:identities,newRoutes:fresh.length?fresh:undefined});
     if(fresh.length)flash=window.setTimeout(()=>publish({routes,jobBots:identities}),3000);
    }
   }catch{
    if(!current())return;
    window.clearTimeout(flash);
    baseline=0;
    publish({...empty,failed:true});
    if(!failed)queued=true;
    failed=true;
   }finally{
    busy=false;
    if(queued){queued=false;schedule();}
   }
  };
  const reset=()=>{
   generation++;
   baseline=0;
   window.clearTimeout(timer);
   window.clearTimeout(flash);
   timer=undefined;
   if(previous.newRoutes)publish({...previous,newRoutes:undefined});
   schedule();
  };
  request.current=value=>{
   if(saved!==value){
    // A new manual snapshot supersedes a scheduled background read.
    saved=value;generation++;baseline=0;nextRead=0;
    window.clearTimeout(timer);timer=undefined;
   }
   schedule();
  };
  window.addEventListener('focus',reset);
  window.addEventListener('blur',reset);
  document.addEventListener('visibilitychange',reset);
  return ()=>{
   closed=true;
   request.current=undefined;
   window.clearTimeout(timer);
   window.clearTimeout(flash);
   window.removeEventListener('focus',reset);
   window.removeEventListener('blur',reset);
   document.removeEventListener('visibilitychange',reset);
  };
 },[scope]);
 useEffect(()=>{request.current?.(snapshot);},[scope,snapshot,revision]);
 if(!roomId||scope.members.length===0)return empty;
 return view?.scope===scope?view:{...empty,loading:true};
}
