import {createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import type {BriefDelivery} from './assistant-daily-delivery.js';
import {ownerMessages} from './room-reads.js';
import type {TeamStore} from './team-store.js';

type Pending={id:string;roomId:string;botId:string;taskRef:string;digest:string;binding:number;at:number;next:number};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const journal='assistant-reminder-pending';
const history='assistant-reminder-results';
export class ReminderRejected extends Error{}
type Outcome='unsent'|'unconfirmed'|'sent';
type Row={id:string;at:number;status:Outcome;messageId?:string};
type Confirm=(id:string,messageId:string)=>void;
export type PublishBrief=((input:BriefDelivery)=>Promise<string>)&{reconcile?:(room:string,confirm:Confirm)=>Promise<void>};

function pending(store:TeamStore){return store.state<Pending[]>(journal)??[];}
export function hasPending(store:TeamStore,roomId:string){
 return pending(store).some(row=>row.roomId===roomId&&row.next<=Date.now());
}
export function prepareChat(store:TeamStore,entry:Omit<Pending,'digest'|'at'|'next'>,body:string,reserve?:()=>void){
 if(!reserve)return;
 store.transaction(()=>{
  const records=pending(store);
  if(records.some(row=>row.id===entry.id&&row.roomId===entry.roomId))throw new Error('reminder_pending');
  reserve();
  store.setState(journal,[{...entry,digest:hash(body),at:Date.now(),next:0},...records]);
 });
}

function result(store:TeamStore,id:string,status:Outcome,messageId?:string,reference?:Pending){
 if(reference&&status!=='unconfirmed')store.setState(journal,pending(store).filter(row=>
  row.id!==id||row.taskRef!==reference.taskRef||row.roomId!==reference.roomId||row.botId!==reference.botId));
 const rows=store.state<Row[]>(history)??[];
 store.setState(history,[{id:hash(id),at:Date.now(),status,messageId},...rows].slice(0,256));
}

// The host reserves in the same transaction as the durable chat reference, after the last guard.
// A plain transport without a prepare hook must be treated as uncertain once it is called.
export async function publishOnce(store:TeamStore,publish:PublishBrief,input:BriefDelivery,reserve:()=>void,finish:(status:Outcome,messageId?:string)=>void){
 const existing=()=>pending(store).find(row=>row.roomId===input.roomId&&row.id===input.id);
 if(existing())return 'unconfirmed';
 // Bound retries of definitive rejections without converting them to ambiguous sends.
 const recent=store.state<Row[]>(history)??[];
 const digest=hash(input.id);
 if(recent.filter(row=>row.id===digest&&row.status==='unsent'&&row.at>Date.now()-120000).length>=2)return 'unsent';
 let attempted=false,blocked=false,messageId:string|undefined;
 const prepare=()=>{reserve();attempted=true;};
 try{
  if(!publish.reconcile)prepare();
  messageId=await publish({...input,prepare,guard:async()=>{
   try{await input.guard();blocked=false;}catch(error){blocked=true;throw error;}
  }});
 }catch(error){if(error instanceof ReminderRejected)blocked=true;}
 if(!attempted&&existing())return 'unconfirmed';
 const status=messageId?'sent':!attempted||blocked?'unsent':'unconfirmed';
 store.transaction(()=>{
  finish(status,messageId);
  result(store,input.id,status,messageId,attempted?existing():undefined);
 });
 return status;
}

export function matchesReminderMessage(row:Pick<Pending,'roomId'|'botId'|'taskRef'|'digest'>,message:any):boolean{
 return !!message?.messageId&&message.roomId===row.roomId&&message.sourceRef?.kind==='aimp_reply'&&
  message.sourceRef.taskRef===row.taskRef&&message.sender?.logicalAgentId===row.botId&&
  typeof message.text==='string'&&hash(message.text)===row.digest;
}

export async function reconcileChats(store:TeamStore,upstream:Upstreams,identity:()=>{roomId:string;botId:string}|undefined,roomId:string,confirm:Confirm){
 const now=Date.now();
 const allowed=(row:Pending)=>row.roomId===roomId&&identity()?.roomId===roomId&&identity()?.botId===row.botId&&store.binding(row.botId)?.revision===row.binding;
 const due=pending(store).filter(row=>allowed(row)&&row.next<=now).slice(0,16);
 if(!due.length)return;
 store.setState(journal,pending(store).map(row=>due.some(d=>d.roomId===row.roomId&&d.taskRef===row.taskRef)?{...row,next:now+(now-row.at>3600000?3600000:120000)}:row));
 const tasks=new Map(due.map(row=>[row.taskRef,row]));
 for await(const message of ownerMessages(upstream,roomId)){
  const row=tasks.get(message.sourceRef?.taskRef);
  if(!row||!matchesReminderMessage(row,message)||!allowed(row))continue;
  store.transaction(()=>{
   confirm(row.id,message.messageId);
   result(store,row.id,'sent',message.messageId,row);
  });
  tasks.delete(row.taskRef);
  if(!tasks.size)return;
 }
}
