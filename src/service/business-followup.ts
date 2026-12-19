import {createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {applyFollowup,parseFollowupWrite,projectFollowup} from '../protocol/business-followup-policy.js';
import type {FollowupList,FollowupRecord,FollowupResponse,FollowupView,WorkSignal} from '../protocol/business-followup.js';
import type {ConversationService} from './conversation.js';
import {originalMessage} from './room-reads.js';
import type {TeamStore} from './team-store.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const prefix=(roomId?:string)=>'business-followup:'+(roomId?hash(roomId)+':':'');
const key=(roomId:string,messageId:string)=>prefix(roomId)+hash(messageId);
type Stored=FollowupRecord&{sourceHash:string};
type OutcomePin={
 id:string;roomId:string;messageId:string;outcomeRevision:number;
 projectId:string;inputDigest:string;evidenceDigest:string;authorityRevision:number;
 revision:number;status:'attached'|'withdrawing'|'withdrawn';
};
const pins=(roomId?:string,messageId?:string)=>'review-outcome:'+(roomId?hash(roomId)+':'+(messageId?hash(messageId)+':':''):'');
const changed=()=>new KTeamError('project_review_evidence_changed',409);
function visible({id,roomId,messageId,revision,events}:Stored):FollowupRecord{
 return {id,roomId,messageId,revision,events};
}
const unavailable=()=>new KTeamError('followup_source_unavailable',403);
type Job=ReturnType<TeamStore['workForAnchors']>[number];
const priority:WorkSignal[]=['none','delivered','review','blocked','active','unavailable','unknown'];
function stronger(a:WorkSignal,b:WorkSignal){return priority.indexOf(a)>=priority.indexOf(b)?a:b;}
const unresolvedEffect=new Set(['native_stop_unconfirmed','harness_runtime_close_failed','delivery_effect_unresolved']);
const unresolvedMail=new Set(['mail_delivery_not_verified','mail_effect_receipt_unknown']);
function stateSignal(state:string):WorkSignal{
 switch(state){
  case 'unknown':return 'unknown';
  case 'running':case 'waiting':case 'routing':case 'queued':case 'held':case 'stopping':return 'active';
  case 'failed':case 'blocked':case 'stopped':case 'cancelled':case 'interrupted':return 'blocked';
  case 'needs_review':return 'review';
  case 'delivered':return 'delivered';
  case 'noop':return 'none';
  default:return 'unavailable';
 }
}

/** Local observations only. The original Room, work and delivery receipts remain authoritative. */
export class BusinessFollowups{
 constructor(private conversations:ConversationService,private upstream:Upstreams,private store:TeamStore){}
 private stored(roomId?:string):Stored[]{return this.store.operationsWithPrefix(prefix(roomId));}
 records(roomId?:string){return this.stored(roomId).map(visible);}

 private async owner(roomId:string){
  const snapshot=await this.conversations.scope(roomId),settings=this.store.settings(roomId);
  const room=snapshot.room as any,active=(snapshot.members as any[]).filter(member=>member.status==='active');
  const people=active.filter(member=>member.subject?.kind==='user');
  if(!settings||!['direct','group'].includes(settings.kind??'')||settings.delivery==='external-agent'||
     this.store.state('deleted-conversation:'+roomId)||room.roomId!==roomId||room.sharedWorkspaceId||
     people.length!==1||people[0].role!=='owner'||people[0].subject.userId!=='user.local')throw unavailable();
  if(settings.kind==='direct'){
   const bot=this.store.state<{members:{botId:string}[]}>('conversation:'+roomId)?.members[0];
   if(!bot||active.length!==2||!active.some(member=>member.subject?.logicalAgentId===bot.botId))throw unavailable();
  }
 }
 private async anchor(roomId:string,messageId:string){
  const source=await originalMessage(this.upstream,roomId,messageId);
  if(!source||source.roomId!==roomId||source.messageId!==messageId||
    !(source.sender?.kind==='user'&&source.sender.userId==='user.local'||source.sender?.kind==='agent'&&source.sender.logicalAgentId)||
    ['aimp_event','bot_private_message','bot_question_answer','bot_introduction'].includes(source.sourceRef?.kind)||
    typeof source.text!=='string'||!source.text.trim())throw unavailable();
  return hash([roomId,messageId,source.roomSequence,source.sender.kind,source.sender.userId,
   source.sender.logicalAgentId,source.sourceRef?.kind,source.text]);
 }

 // Only the parent's recorded disposition is needed. Never read a linked peer's conversation.
 private signal(roomId:string,job:Job):WorkSignal{
  if(job.stopResultUnknown||job.state==='unknown'||job.mailUnsettled||
    unresolvedEffect.has(job.failureCode)||job.mailUnsettled===undefined&&unresolvedMail.has(job.failureCode))return 'unknown';
  let result=stateSignal(job.state);
  if(job.needsReview)result=stronger(result,'review');
  if(!job.handoffId)return result;
  const op=this.store.operation(job.handoffId);
  if(!job.handoffId.startsWith('work-handoff:')||op?.roomId!==roomId||op.jobId!==job.id)return 'unavailable';
  if(op.status==='unknown')return 'unknown';
  if(op.status==='interrupted'){
   // Restart can interrupt the parent before a result array exists. Use the matching parent snapshot only.
   if(job.memberStates.includes('unknown'))return 'unknown';
   const expected=(op.children?.length??0)+(op.dispatchFailures?.length??0);
   if(!job.memberStates.length||job.memberStates.length!==expected)result='unavailable';
   for(const state of job.memberStates)result=stronger(result,stateSignal(state));
  }
  if(['failed','interrupted','cancelled'].includes(op.status)||op.dispatchFailures?.length)result=stronger(result,'blocked');
  for(const child of op.results??[]){
   if(unresolvedEffect.has(child.reason)||unresolvedMail.has(child.reason))return 'unknown';
   if((child.botId||child.jobId)&&child.state!=='delivered'){
    result=stronger(result,child.state==='noop'?'blocked':stateSignal(child.state));
   }
  }
  return result;
 }
 private signals(roomId:string,messageIds:string[]){
  const jobs=this.store.workForAnchors(roomId,messageIds),signals=new Map<string,WorkSignal>();
  const byId=new Map(jobs.map(job=>[job.id,job])),parents=new Map<string,Job>();
  for(const job of jobs){
   const prior=job.recoveryOf&&byId.get(job.recoveryOf);
   if(prior&&prior.originId===job.originId)parents.set(job.id,prior);
  }
  const replaced=new Set([...parents.values()].map(parent=>parent.id));
  const direct=new Map(jobs.map(job=>[job.id,this.signal(roomId,job)]));
  const held=(s:WorkSignal)=>s==='active'||s==='unknown'||s==='unavailable';
  const mark=(id:string,s:WorkSignal)=>signals.set(id,stronger(signals.get(id)??'none',s));
  for(const job of jobs){
   const signal=direct.get(job.id)!;
   // A retry supersedes a known failure, never a still-running or unresolved effect.
   if(!replaced.has(job.id)||held(signal))mark(job.originId,signal);
   let receiptSignal=signal;
   // Keep the original and retry receipts on hold in both directions without including sibling work.
   const seen=new Set<string>();
   let child=job;
   while(!seen.has(child.id)){
    seen.add(child.id);
    const parent=parents.get(child.id);
    if(!parent)break;
    const prior=direct.get(parent.id)!;
    if(held(prior))receiptSignal=stronger(receiptSignal,prior);
    if(held(signal)){
     for(const id of parent.receipts)if(!child.recoveredReceipt||child.recoveredReceipt===id)mark(id,signal);
     for(const id of parent.inputs)mark(id,signal);
    }
    child=parent;
   }
   for(const id of [...job.receipts,...job.inputs])mark(id,receiptSignal);
  }
  return signals;
 }

 isCurrent(item:FollowupView):boolean{
  const {roomId,messageId,id}=item;
  if(id!==key(roomId,messageId)||this.store.operation(id)?.revision!==item.revision)return false;
  return (this.signals(roomId,[messageId]).get(messageId)??'none')===item.signal;
 }

 // The synchronous fence must run after every asynchronous scope check, immediately
 // before the outbound write. Only the host's stored source can authorize this version.
 assertOutcomeVersion(roomId:string,messageId:string,revision:number){
  const source:Stored|undefined=this.store.operation(key(roomId,messageId));
  if(source?.roomId!==roomId||source.messageId!==messageId||source.revision!==revision)throw changed();
  const signal=this.signals(roomId,[messageId]).get(messageId)??'none';
  if(['active','unknown','unavailable'].includes(signal))throw changed();
 }
 pinOutcome(input:Omit<OutcomePin,'id'|'revision'|'status'>){
  this.store.transaction(()=>{
   this.assertOutcomeVersion(input.roomId,input.messageId,input.outcomeRevision);
   const id=pins(input.roomId,input.messageId)+hash([input.projectId,input.inputDigest,input.evidenceDigest]);
   const prior:OutcomePin|undefined=this.store.operation(id);
   if(prior){
    if(prior.status!=='attached'||prior.outcomeRevision!==input.outcomeRevision||input.authorityRevision<prior.authorityRevision)throw changed();
    if(input.authorityRevision>prior.authorityRevision)this.store.saveOperation({...prior,authorityRevision:input.authorityRevision},prior.revision);
    return;
   }
   this.store.saveOperation({...input,id,status:'attached'},0);
  });
 }
 private async withdraw(pin:OutcomePin){
  // Never withdraw from a replacement round, even after losing a response or restarting.
  for(let attempt=0;attempt<3;attempt++){
   if(this.store.operation(pin.id)?.status!=='withdrawing')return;
   await this.owner(pin.roomId);
   const state=(await this.upstream.projectCollaboration(pin.projectId)).collaboration as any;
   if(state?.schemaVersion!==1||!Number.isSafeInteger(state.revision)||state.revision<pin.authorityRevision)return;
   const proof=state.evidence?.find((e:any)=>e.kind==='outcomes');
   if(state.inputDigest===pin.inputDigest&&proof?.evidenceDigest===pin.evidenceDigest){
    await this.owner(pin.roomId);
    try{
     const reply=await this.upstream.changeCollaboration(pin.projectId,state.revision,hash(['withdraw',pin.id]),
      'withdrawEvidence',{kind:'outcomes',evidenceDigest:pin.evidenceDigest});
     const latest=reply.collaboration as any;
     if(!latest||latest.accepted||latest.evidence?.some((e:any)=>e.kind==='outcomes'&&e.evidenceDigest===pin.evidenceDigest))return;
    }catch{
     // The competing acceptance may have won the CAS. Re-read before using the same key.
     continue;
    }
   }else if(state.revision===pin.authorityRevision&&!proof){
    // Evidence may still be in flight with this exact expected revision.
    return;
   }
   const current=this.store.operation(pin.id);
   if(current?.status==='withdrawing')this.store.saveOperation({...current,status:'withdrawn'},current.revision);
   return;
  }
 }
 async reconcileOutcomes(roomId?:string,messageId?:string){
  const pending=this.store.operationsWithPrefix(pins(roomId,messageId)).filter((row:OutcomePin)=>row.status==='withdrawing');
  for(const row of pending){
   // A network failure must never undo a locally committed correction.
   try{await this.withdraw(row);}catch{/* Keep the original key pending for recovery. */}
  }
 }

 async list(roomId:string,only?:Set<string>):Promise<FollowupList>{
  await this.owner(roomId);
  const records=only?[...only].flatMap(messageId=>{
   const record:Stored|undefined=this.store.operation(key(roomId,messageId));
   return record?[record]:[];
  }):this.stored(roomId);
  return this.read(roomId,records);
 }

 // The host transport is bounded. A long history must remain readable after adding a note or stopping.
 async page(roomId:string,after?:string):Promise<FollowupList&{next?:string}>{
  await this.owner(roomId);
  const records=this.stored(roomId);
  const start=after===undefined?0:records.findIndex(row=>row.id===after)+1;
  if(after!==undefined&&!start)throw new KTeamError('followup_invalid');
  // Fetch a bounded window of original anchors, even if older items have become unavailable.
  let end=Math.min(start+25,records.length),page=await this.read(roomId,records.slice(start,end));
  while(!page.items.length&&end<records.length){
   const older=await this.read(roomId,records.slice(end,end+25));
   end=Math.min(end+25,records.length);
   page={...older,limited:true};
  }
  let bytes=0;
  for(const [i,item] of page.items.entries()){
   bytes+=Buffer.byteLength(JSON.stringify(item))+1;
   if(i>0&&bytes>5*1024*1024){
    return {...page,items:page.items.slice(0,i),next:page.items[i-1]!.id};
   }
  }
  return end<records.length?{...page,next:page.items.at(-1)!.id}:page;
 }

 private async read(roomId:string,records:Stored[]):Promise<FollowupList>{
  const valid:Stored[]=[];
  for(let start=0;start<records.length;start+=6){
   const batch=await Promise.all(records.slice(start,start+6).map(async record=>{
    if(record.roomId!==roomId||record.id!==key(roomId,record.messageId))return;
    const digest=await this.anchor(roomId,record.messageId).catch(()=>undefined);
    if(digest&&record.sourceHash===digest)return record;
   }));
   for(const row of batch)if(row)valid.push(row);
  }
  await this.owner(roomId);
  const signals=this.signals(roomId,valid.map(row=>row.messageId)),now=Date.now();
  const items=valid.flatMap(row=>{
   const latest:Stored=this.store.operation(row.id);
   if(latest?.sourceHash!==row.sourceHash||latest.roomId!==roomId||latest.messageId!==row.messageId)return [];
   return [projectFollowup(visible(latest),signals.get(row.messageId)??'none',now)];
  });
  return {ok:true,items,...(items.length<records.length?{limited:true}:{})};
 }

 async change(value:unknown,beforeCommit?:(saved:FollowupView)=>void):Promise<FollowupResponse>{
  const input=parseFollowupWrite(value),{roomId,messageId,expectedRevision}=input;
  await this.owner(roomId);
  const sourceHash=await this.anchor(roomId,messageId);
  await this.owner(roomId);
  const saved=this.store.transaction(()=>{
   const id=key(roomId,messageId),current:Stored|undefined=this.store.operation(id)??undefined;
   if(current&&current.sourceHash!==sourceHash)throw unavailable();
   const signal=this.signals(roomId,[messageId]).get(messageId)??'none',now=Date.now();
   const events=applyFollowup(current&&visible(current),input,signal,now);
   const row:Stored={id,roomId,messageId,sourceHash,events,revision:expectedRevision+1};
   const item=projectFollowup(visible(row),signal,now);
   try{this.store.saveOperation(row,expectedRevision);}
   catch(error){if(error instanceof KTeamError&&error.code==='operation_conflict')throw new KTeamError('followup_conflict',409);throw error;}
   // Invalidate every linked snapshot in the same transaction as the correction.
   // A new review link does not erase an earlier accepted project's dependency.
   for(const pin of this.store.operationsWithPrefix(pins(roomId,messageId))){
    if(pin.status==='attached'&&pin.outcomeRevision<item.revision)
     this.store.saveOperation({...pin,status:'withdrawing',supersededBy:item.revision},pin.revision);
   }
   beforeCommit?.(item);
   return {ok:true as const,item};
  });
  await this.reconcileOutcomes(roomId,messageId);
  return saved;
 }
}
