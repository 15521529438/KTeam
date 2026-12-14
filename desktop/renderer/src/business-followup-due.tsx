import {useEffect,useState} from 'react';
import {ArrowRight,Clock3} from 'lucide-react';
import {api,type Room} from './api';
import type {FollowupDue} from '../../../src/protocol/business-followup';

export function useFollowupDue(rooms:Room[],inboxOpen:boolean){
 const [snapshot,setSnapshot]=useState<FollowupDue>({ok:true,items:[]});
 useEffect(()=>{
  let timer:number|undefined,generation=0;
  const refresh=async()=>{
   window.clearTimeout(timer);
   const current=++generation;
   const result:FollowupDue=await api.businessFollowupDue().catch(()=>({ok:true as const,items:[],limited:true}));
   if(current!==generation)return;
   setSnapshot(result);
   // A host change, foregrounding, or a clock change can invalidate a previous calculation.
   const interval=result.limited?60_000:result.items.length?120_000:600_000;
   const delay=Math.max(1000,Math.min(interval,(result.nextAt??Infinity)-Date.now()));
   timer=window.setTimeout(refresh,delay);
  };
  void refresh();
  window.addEventListener('business-followups-changed',refresh);
  window.addEventListener('focus',refresh);
  return ()=>{
   generation++;
   window.clearTimeout(timer);
   window.removeEventListener('business-followups-changed',refresh);
   window.removeEventListener('focus',refresh);
  };
 },[inboxOpen]);
 const names=new Map(rooms.map(room=>[room.roomId,room.title]));
 return {...snapshot,items:snapshot.items.flatMap(item=>{
  const title=names.get(item.roomId);
  return title===undefined?[]:[{...item,title}];
 })};
}

export function DueFollowups({due,open}:{due:ReturnType<typeof useFollowupDue>;open:(roomId:string,messageId:string)=>void}){
 if(!due.limited&&!due.items.length)return null;
 return <section aria-label="到点的个人跟进">
  {due.limited&&<p role="status">部分跟进暂时无法核实。<button className="text-button" onClick={()=>window.dispatchEvent(new Event('business-followups-changed'))}>重新检查</button></p>}
  {due.items.map(item=><button type="button" className="inbox-row" key={JSON.stringify([item.roomId,item.messageId])} onClick={()=>open(item.roomId,item.messageId)}>
   <Clock3 size={19}/><span><strong>{item.title} · 跟进到点</strong>
    <small>{new Date(item.decideAt).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})} 前需要决定，查看当前进展</small></span><ArrowRight size={16}/>
  </button>)}
 </section>;
}
