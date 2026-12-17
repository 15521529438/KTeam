import {createHmac,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../errors.js';
import type {AssistWriteResult} from '../protocol/assist-write.js';
import type {FollowupView} from '../protocol/business-followup.js';
import type {BusinessFollowups} from './business-followup.js';
import type {TeamStore} from './team-store.js';

const lifetime=30_000,retention=7*24*60*60*1000;
const id=z.string().min(1).max(256),ticket=z.string().regex(/^[0-9a-f]{64}$/);
const target={roomId:id,messageId:z.string().min(1).max(512),index:z.number().int().min(0).max(5)};
const bound={...target,expectedRevision:z.number().int().positive().max(256)};
const prepare=z.strictObject({action:z.literal('prepare'),...bound,assistId:id,text:z.string().trim().min(1).max(1000)});
const request=z.discriminatedUnion('action',[
 prepare,
 z.strictObject({action:z.literal('confirm'),ticket,assistId:id}),
 z.strictObject({action:z.literal('cancel'),ticket,assistId:id}),
 z.strictObject({action:z.literal('check'),...bound,ticket}),
 z.strictObject({action:z.literal('recent'),...target})
]);
type Proposal=z.infer<typeof prepare>;
type Approval={
 input:Proposal;ticket:string;deadline:number;expiresAt:number;claimed:boolean;
 timer:NodeJS.Timeout;
};
type Receipt={id:string;proof:string;ticketHash:string;savedAt:number};
const random=()=>randomBytes(32).toString('hex');
const unavailable=()=>new KTeamError('assist_write_changed',409);
const unknown={ok:true,status:'unknown'} as const;

function note(item:FollowupView,index:number,offset:number){
 const action=item.events[offset]?.action;
 return action?.kind==='update'&&action.index===index&&action.change.kind==='note'?action.change.text:undefined;
}
function eligible(item:FollowupView,index:number){
 const row=item.outcomes[index];
 if(!row||item.stopped||row.closed||row.accepted||!row.allowed.includes('note'))throw unavailable();
 return row;
}

// Only a private note can be saved. An approval contains no routing data from the model.
// The note and its receipt share one SQLite transaction: no external task can be replayed.
export class AssistWrites{
 private review?:Approval;
 constructor(
  private records:BusinessFollowups,private store:TeamStore,
  private active:(assistId:string,roomId:string)=>boolean,
  private monotonic=()=>performance.now(),private now=()=>Date.now()
 ){}

 cancelAssist(assistId:string){
  if(this.review?.input.assistId===assistId){
   clearTimeout(this.review.timer);
   this.review=undefined;
  }
 }

 private requireLive(input:Proposal){
  if(!this.active(input.assistId,input.roomId))throw unavailable();
 }
 private requireApproval(review:Approval){
  this.requireLive(review.input);
  if(this.review!==review||this.monotonic()>=review.deadline||this.now()>=review.expiresAt)throw unavailable();
 }
 private async load({roomId,messageId}:{roomId:string;messageId:string}){
  const {items}=await this.records.list(roomId,new Set([messageId]));
  const item=items[0];
  if(!item||item.roomId!==roomId||item.messageId!==messageId)throw unavailable();
  return item;
 }
 private async prepare(input:Proposal):Promise<AssistWriteResult>{
  this.requireLive(input);
  const item=await this.load(input);
  this.requireLive(input);
  if(item.revision!==input.expectedRevision||!this.records.isCurrent(item))throw unavailable();
  const {plan}=eligible(item,input.index);
  for(let i=item.events.length-1;i>=0;i--){
   const last=note(item,input.index,i);
   if(last===input.text)throw new KTeamError('assist_note_duplicate',409);
   if(last!==undefined)break;
  }
  if(this.review?.claimed)throw unavailable();
  if(this.review)this.cancelAssist(this.review.input.assistId);
  const token=random(),expiresAt=this.now()+lifetime;
  const timer=setTimeout(()=>{if(this.review?.ticket===token)this.cancelAssist(input.assistId);},lifetime);
  timer.unref();
  this.review={ticket:token,input,expiresAt,deadline:this.monotonic()+lifetime,claimed:false,timer};
  return {ok:true,status:'review',ticket:token,expiresAt,title:plan.title,text:input.text};
 }

 private mac(...values:unknown[]){
  const key=this.store.state<string>('assist-note-key')??this.store.stateOnce('assist-note-key',random());
  return createHmac('sha256',key).update(JSON.stringify(values)).digest('hex');
 }
 private receiptId(item:FollowupView,index:number,offset:number){
  return 'assist-note:'+this.mac('target',item.id,index,offset);
 }
 private record(item:FollowupView,approval:Approval){
  const {index,expectedRevision:offset,text}=approval.input;
  this.requireApproval(approval);
  eligible(item,index);
  if(item.revision!==offset+1||note(item,index,offset)!==text)throw unavailable();
  const id=this.receiptId(item,index,offset),ticketHash=this.mac('ticket',approval.ticket),savedAt=this.now();
  const proof=this.mac('proof',id,ticketHash,savedAt,item.events[offset]);
  this.store.saveOperation({id,proof,ticketHash,savedAt},0);
 }
 private receipt(item:FollowupView,index:number,offset:number){
  const text=note(item,index,offset);
  if(!text)return;
  const id=this.receiptId(item,index,offset);
  const row:Receipt|null=this.store.operation(id),now=this.now();
  if(!row||row.id!==id||!Number.isSafeInteger(row.savedAt)||now<row.savedAt||now-row.savedAt>=retention)return;
  if(this.mac('proof',id,row.ticketHash,row.savedAt,item.events[offset])!==row.proof)return;
  return {text,savedAt:row.savedAt,ticketHash:row.ticketHash};
 }
 private async check(input:{roomId:string;messageId:string;index:number;expectedRevision:number;ticket:string}):Promise<AssistWriteResult>{
  const item=await this.load(input);
  const observed=this.receipt(item,input.index,input.expectedRevision);
  if(!observed||observed.ticketHash!==this.mac('ticket',input.ticket))return unknown;
  return {ok:true,status:'saved'};
 }

 async invoke(value:unknown):Promise<AssistWriteResult>{
  const parsed=request.safeParse(value);
  if(!parsed.success)throw new KTeamError('assist_write_invalid');
  const input=parsed.data;
  this.store.expireAssistNoteReceipts(this.now()-retention);
  if(input.action==='prepare')return this.prepare(input);
  if(input.action==='check')return this.check(input);
  if(input.action==='recent'){
   const item=await this.load(input);
   for(let i=item.events.length-1;i>=0;i--){
    const row=this.receipt(item,input.index,i);
    if(row)return {ok:true,status:'recent',text:row.text,savedAt:row.savedAt};
   }
   return unknown;
  }

  const approval=this.review;
  if(!approval||approval.ticket!==input.ticket||approval.input.assistId!==input.assistId)throw unavailable();
  if(input.action==='cancel'){
   this.cancelAssist(input.assistId);
   return {ok:true,status:approval.claimed?'unknown':'cancelled'};
  }
  if(approval.claimed)throw unavailable();
  approval.claimed=true;
  const {roomId,messageId,index,text,expectedRevision}=approval.input;
  try{
   this.requireApproval(approval);
   await this.records.change({roomId,messageId,expectedRevision,action:{kind:'update',index,change:{kind:'note',text}}},
    item=>this.record(item,approval));
  }finally{
   if(this.review===approval)this.cancelAssist(input.assistId);
  }
  return this.check({roomId,messageId,index,expectedRevision,ticket:input.ticket}).catch(()=>unknown);
 }
}
