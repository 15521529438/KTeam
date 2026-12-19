import {createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {calendarWindow} from '../runtime/calendar.js';
import {decideReminder,reminderKey,reminderMode} from './assistant-reminder-policy.js';
import {matchesReminderMessage} from './assistant-reminder-receipts.js';
import {InboxState} from './inbox.js';
import {ownerMessages} from './room-reads.js';
import type {TeamStore} from './team-store.js';

const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const hash=(value:unknown)=>digest(JSON.stringify(value));
export interface NoticeSource {
 roomId:string;
 roomRevision:number;
 latestMessages:{messageId:string;sender:{kind:string};threadId?:string;replyToMessageId?:string;taskRef?:string;text:string;broadcast?:boolean}[];
 latestRun:{id:string;state:string;reason?:string}|null;
 waitingForUser:{id:string}[];
 tasks:{id:string;state:string;revision?:number}[];
 shared:unknown;
}

export function noticeSource(group:NoticeSource){
 const message=group.latestMessages.filter(m=>m.sender?.kind==='agent'&&!m.broadcast).at(-1);
 const run=group.latestRun;
 if(!message&&!run)return;
 if(!message&&!group.waitingForUser.length&&group.latestMessages.length&&group.latestMessages.every(m=>m.broadcast)&&
    !['blocked','unknown','waiting_user'].includes(run?.state??''))return;
 // Keep the original inbox identity. New evidence invalidates a decision, not a delivery receipt.
 const messageId=message?.messageId;
 const sourceId=hash([group.roomId,messageId,run?.id,run?.state,run?.reason,group.waitingForUser]);
 const reply=message&&group.latestMessages.slice(group.latestMessages.indexOf(message)+1).filter(m=>
  m.sender?.kind==='user'&&(m.replyToMessageId?m.replyToMessageId===messageId:!!message.threadId&&m.threadId===message.threadId)).at(-1);
 const task=message?.taskRef?group.tasks.find(t=>t.id===message.taskRef):undefined;
 // A lease renewal advances the protocol revision without changing the obligation.
 const evidence=task?{...task,revision:undefined}:undefined;
 const evidenceRevision=hash([sourceId,group.roomRevision,message,reply,evidence,group.shared]);
 return {sourceId,evidenceRevision,messageId,message,reply,task};
}

export function attentionProjection(item:any,room:{title:string;revision:number}){
 return {id:item.id,revision:item.revision,priority:item.priority,status:item.status,title:item.title,reason:item.reason,
  nextStep:item.nextStep,observedAt:item.observedAt,updatedAt:item.updatedAt,sourceRoomId:item.locator.roomId,
  sourceTitle:room.title,sourceChanged:String(room.revision)!==item.locator.roomRevision,hasMessage:!!item.locator.messageId};
}

export function noticeKey(store:TeamStore,identity:{roomId:string;botId:string},group:NoticeSource){
 return reminderKey({
  audience:hash([store.installationId(),identity.roomId,identity.botId]),instance:group.roomId,
  action:'team_attention',round:hash([group.latestRun?.id,noticeSource(group)?.messageId,group.waitingForUser.map(w=>w.id)]),
  window:'current',
 });
}

export function reviewAttention(store:TeamStore,item:any,group:NoticeSource,receipt?:any){
 const projection=attentionProjection(item,{title:item.title,revision:group.roomRevision});
 const deleted=new InboxState(store).project('attention',projection).inbox.deleted;
 const source=noticeSource(group);
 const mode=reminderMode();
 const input={
  origin:'automatic' as const,allowed:item.source==='internal'&&item.accountKey===store.installationId()&&
   item.locator.roomId===group.roomId&&!projection.sourceChanged&&source?.sourceId===item.sourceId&&
   !!source&&source.evidenceRevision===item.locator.evidenceRevision,
  due:item.priority==='now'&&(item.deadline===undefined||item.deadline>=Date.now()),
  handled:item.status!=='suggested',snoozed:item.snoozedUntil>Date.now(),
  delivery:receipt?.status==='queued'?'attempted':receipt?.status,
 };
 // A read receipt is not an acknowledgement. Only dismissal of this exact projection is new policy.
 const selected=decideReminder({...input,handled:input.handled||mode==='enabled'&&deleted});
 if(source?.sourceId===item.sourceId&&source?.evidenceRevision===item.locator.evidenceRevision){
  const decision=store.operation('assistant-decision:'+item.sourceId);
  const candidate=mode==='shadow'?decideReminder({...input,handled:input.handled||deleted}):undefined;
  const shadow=candidate?{legacy:selected.action,candidate:candidate.action,reason:candidate.reason}:undefined;
  const review={mode,...selected,day:calendarWindow().today};
  if(decision?.evidenceRevision===item.locator.evidenceRevision&&
     JSON.stringify([decision.review,decision.shadow])!==JSON.stringify([review,shadow])){
   store.saveOperation({...decision,review,shadow,reviewedAt:Date.now()},decision.revision);
  }
 }
 return selected;
}

function receiptFor(store:TeamStore,job:any){
 const receipt=store.operation(job.originId);
 if(!receipt||receipt.jobId!==job.id||receipt.roomId!==job.roomId||receipt.sourceRoomId!==job.notice?.sourceRoomId||
  job.originId!=='assistant-notice:'+job.notice?.sourceId)return;
 return receipt;
}

export function queuedNotice(store:TeamStore,job:any,botId:string,roomRevision:number,group:NoticeSource,item:any){
 const op=receiptFor(store,job);
 if(!op||op.status!=='queued'||!item||op.attentionId!==item.id||op.attentionRevision!==item.revision||
  op.botId!==botId||op.roomRevision!==roomRevision||op.day!==calendarWindow().today||
  op.key!==noticeKey(store,{roomId:job.roomId,botId},group)||op.evidenceRevision!==item.locator?.evidenceRevision)return false;
 return reviewAttention(store,item,group).action==='send';
}

// Capture the only point where a POST can become ambiguous. No notification text in the receipt.
export function attemptNotice(store:TeamStore,job:any,botId:string,taskRef:string,text:string){
 const op=receiptFor(store,job);
 if(op?.status!=='queued'||op.botId!==botId)throw new KTeamError('assistant_notice_changed',409);
 store.saveOperation({...op,status:'attempted',taskRef,digest:digest(text.trim()),attemptedAt:Date.now()},op.revision);
}

export function confirmNotice(store:TeamStore,job:any,message:any){
 const op=receiptFor(store,job);
 if(op?.status!=='attempted'||!matchesReminderMessage(op,message))throw new KTeamError('upstream_operation_unknown',503);
 store.saveOperation({...op,status:'sent',messageId:message.messageId,confirmedAt:Date.now()},op.revision);
}

export function finishNotice(store:TeamStore,job:any,rejected=false){
 if(job.trigger!=='assistant-notice'||['queued','held','paused','waiting'].includes(job.state))return;
 const op=receiptFor(store,job);
 if(!op||!['queued','attempted'].includes(op.status))return;
 const status=op.status==='attempted'&&!rejected?'unconfirmed':'unsent';
 const recheck=op.status==='queued'&&!job.task&&!job.calls&&!op.rechecked&&['broker_unavailable','kswarm_unavailable'].includes(job.reason);
 store.saveOperation({...op,status,reason:job.reason??job.state,checkedAt:Date.now(),recheck},op.revision);
}

/** A crash can interrupt either side of chat. Match the original transcript without restarting the task. */
export async function reconcileNotices(store:TeamStore,upstream:Upstreams,identity:{roomId:string;botId:string},authorize:()=>Promise<unknown>){
 const pending=new Map<string,any>();
 for(const row of store.operationsWithPrefix('assistant-notice:')){
  if(row.roomId!==identity.roomId||!['attempted','unconfirmed','queued'].includes(row.status))continue;
  const job=store.job(row.jobId);
  if(!job||job.trigger!=='assistant-notice'||job.originId!==row.id||!receiptFor(store,job))continue;
  if(['routing','running','stopping','queued','held','paused','waiting'].includes(job.state))continue;
  if(row.status==='queued'){
   // Before durable attempts existed, a crash with a draft could be on either side of chat.
   const result=job.results?.find((r:any)=>r.botId===identity.botId&&r.messageId);
   if(!row.key&&result){
    store.saveOperation({...row,status:'sent',botId:identity.botId,taskRef:result.taskRef,messageId:result.messageId,confirmedAt:Date.now()},row.revision);
   }else if(!row.key&&(job.answerDraft||job.delivery==='room'||job.state==='unknown')){
    const op=store.saveOperation({...row,status:'unconfirmed',botId:job.activeBotId,taskRef:job.task?.taskRef,
     digest:job.answerDraft?digest(job.answerDraft.trim()):undefined},row.revision);
    if(op.botId===identity.botId&&op.taskRef&&op.digest)pending.set(op.taskRef,op);
   }else finishNotice(store,job);
  }else if(row.botId===identity.botId&&row.taskRef&&row.digest){
   const op=row.status==='attempted'?store.saveOperation({...row,status:'unconfirmed',checkedAt:Date.now()},row.revision):row;
   if(store.binding(identity.botId)?.revision===job.noticeBinding?.revision)pending.set(op.taskRef,op);
  }
 }
 if(!pending.size)return;
 const binding=store.binding(identity.botId)?.revision;
 await authorize();
 for await(const message of ownerMessages(upstream,identity.roomId)){
  const op=pending.get(message.sourceRef?.taskRef);
  if(!op||!matchesReminderMessage(op,message))continue;
  await authorize();
  if(store.binding(identity.botId)?.revision!==binding)return;
  store.saveOperation({...op,status:'sent',messageId:message.messageId,confirmedAt:Date.now()},op.revision);
  pending.delete(op.taskRef);
  if(!pending.size)return;
 }
}
