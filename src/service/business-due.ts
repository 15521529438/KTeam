import {projectFollowup} from '../protocol/business-followup-policy.js';
import type {FollowupDue,FollowupView} from '../protocol/business-followup.js';
import type {BusinessFollowups} from './business-followup.js';

// A single private inbox item per original message. Never forward the user's notes to a notification.
export async function businessDue(records:BusinessFollowups):Promise<FollowupDue>{
 const now=Date.now(),rooms=new Map<string,Set<string>>(),candidates:FollowupView[]=[];
 let nextAt:number|undefined,limited=false;
 for(const record of records.records()){
  const item=projectFollowup(record,'none',now);
  if(item.stopped)continue;
  const times=item.outcomes.filter(row=>!row.accepted&&!row.closed).map(row=>row.decideAt);
  // The desktop also wakes every ten minutes. Do not reveal future times from unchecked sources.
  if(Math.min(...times)>now+600_000)continue;
  const group=rooms.get(record.roomId)??new Set<string>();
  group.add(record.messageId);
  rooms.set(record.roomId,group);
 }
 const ids=[...rooms.keys()];
 for(let i=0;i<ids.length;i+=3){
  await Promise.all(ids.slice(i,i+3).map(async roomId=>{
   try{
    const list=await records.list(roomId,rooms.get(roomId));
    if(list.limited)limited=true;
    candidates.push(...list.items);
   }catch{limited=true;}
  }));
 }
 const items:FollowupDue['items']=[];
 for(const item of candidates){
  if(item.stopped)continue;
  if(!records.isCurrent(item)){limited=true;continue;}
  const times:number[]=[];
  for(const row of item.outcomes){
   if(row.accepted||row.closed)continue;
   if(row.due)times.push(row.decideAt);
   else nextAt=Math.min(nextAt??Infinity,row.decideAt);
  }
  if(!times.length)continue;
  items.push({roomId:item.roomId,messageId:item.messageId,revision:item.revision,decideAt:Math.min(...times)});
 }
 items.sort((a,b)=>a.decideAt-b.decideAt||a.messageId.localeCompare(b.messageId));
 return {ok:true,items,...(nextAt?{nextAt}:{}),...(limited?{limited:true}:{})};
}
