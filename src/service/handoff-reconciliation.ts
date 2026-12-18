import {deliveryTiming} from './work-deadlines.js';
import {createHash} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {executionFailure} from '../protocol/execution-failure.js';
import {unexecutedModelToolOutput} from '../protocol/model-tool-output.js';
import type {TeamStore} from './team-store.js';

type MemberCheck = {
 botId:string;
 state:'verified'|'late'|'unknown'|'failed'|'pending';
 receivedAt?:number;
 messageId?:string;
};
export type HandoffCheck = {
 state:'checking'|'verified'|'late'|'unknown'|'expired';
 ownerId:string;
 deadline:number;
 contractDeadline:number;
 checkedAt:number;
 nextCheckAt?:number;
 attempts:number;
 maxChecks:number;
 receipts:MemberCheck[];
};

const MAX_CHECKS=6;
export function memberCheck(job:any,op:any,deadline:number,now:number):HandoffCheck {
 return {
  state:'checking', ownerId:op.botId, deadline,
  contractDeadline:Date.parse(job.task?.terms?.deadline), checkedAt:now,
  attempts:1+(op.readFailures??0), maxChecks:MAX_CHECKS,
  receipts:[
   ...(op.dispatchFailures??[]).map(({botId}:{botId:string})=>({botId,state:'failed'})),
   ...op.children.map(({botId}:{botId:string})=>({botId,state:'pending'})),
  ],
 };
}

export function retryCheck(check:HandoffCheck,now:number){
 const retryAt=now+Math.min(300000,5000*2**Math.min(check.attempts-1,6));
 check.state='unknown';
 for(const receipt of check.receipts)if(receipt.state==='pending')receipt.state='unknown';
 // An expired wait may still have a timely receipt. No retry can extend the contract.
 if(check.attempts>=check.maxChecks||!(retryAt<check.contractDeadline))return;
 check.nextCheckAt=retryAt;
 return retryAt;
}

function summaryEvidence(store:TeamStore,job:any,botId:string){
 if(job?.reason!=='model_response_protocol_invalid')return;
 const recorded=(Array.isArray(job.workEvidence)?job.workEvidence:[]).filter((row:any)=>row.botId===botId);
 const commands=recorded.filter((row:any)=>row.kind==='command'&&Number.isSafeInteger(row.exitCode));
 const artifacts=store.generatedFilesForJob(job.roomId,job.id).filter((row:any)=>row.botId===botId&&row.state==='completed');
 if(!commands.length&&!artifacts.length)return;
 // Only expose bounded facts. A tool output, path or generated body may be private.
 return {completedCommands:commands.length,failedCommands:commands.filter((row:any)=>row.exitCode!==0).length,
  savedFiles:artifacts.length,limited:!!job.workEvidenceLimited};
}

function failedResult(store:TeamStore,child:any){
 const job=child.job,failure=executionFailure(job);
 const invalidSummary=job?.state==='blocked'&&job.reason==='model_response_protocol_invalid'
  &&failure?.code===job.reason&&failure?.phase==='model'&&failure.evidence==='captured'&&failure.causeCode==='final_answer_tool_markup';
 const progress=summaryEvidence(store,job,child.botId);
 return {botId:child.botId,state:job?.state??'unknown',reason:job?.reason??'child_result_missing',
  ...(progress?{progress}:{}),
  ...(invalidSummary?{explanation:'工具轮次已用完，模型在总结时仍返回了工具请求文本。该请求未执行，之前的工作进度需核对原记录。'}:{})};
}

function invalid():never{throw new KTeamError('handoff_result_invalid',409);}
const digest=(v:string)=>createHash('sha256').update(v).digest('hex');

/** Read broker evidence only. Never set a child to delivered to make a missing receipt pass. */
export async function readMemberResult(upstream:Upstreams,store:TeamStore,job:any,op:any,child:any,check:HandoffCheck){
 const record=child.job;
 const member=check.receipts.find(receipt=>receipt.botId===child.botId);
 if(!member||!record||record.peer?.fromBotId!==op.botId||record.id!==child.jobId)return invalid();
 const receipt=record.results?.find((result:any)=>result.botId===child.botId&&result.messageId&&result.taskRef);
 const pending=['running','routing','waiting','queued','held'].includes(record.state);
 const interrupted=record.state==='unknown'&&record.reason==='host_restarted_result_unknown'&&!record.stopCause&&!record.stopResultUnknown;
 if(record.state!=='delivered'&&!interrupted&&!pending){
  member.state=record.state==='unknown'?'unknown':'failed';
  return failedResult(store,child);
 }
 const taskRef=receipt?.taskRef??(interrupted||pending?record.task?.taskRef:undefined);
 if(!taskRef){
  if(pending)return;
  if(!interrupted)return invalid();
  member.state='unknown';
  return failedResult(store,child);
 }
 const task=((await upstream.aimp(child.roomId,'tasks')).tasks as any[]).find(task=>task.taskRef===taskRef);
 if(!task||!['delivered','accepted'].includes(task.state)||task.artifactVerification?.verified!==true){
  if(pending)return;
  if(interrupted){
   member.state='unknown';
   return failedResult(store,child);
  }
  return invalid();
 }
 const run=record.id+':'+child.botId;
 const expectedRun=record.handoffResume?run+':handoff:'+record.handoffResume.version:run;
 if(task.roomId!==child.roomId||task.runId!==expectedRun||task.assignee!=='agent://kteam.local/'+encodeURIComponent(child.botId)||
    task.executionFrozen||!Array.isArray(task.artifacts))return invalid();
 const prefix='message://'+child.roomId+'/';
 const reply=task.artifacts[0];
 if(!reply?.ref?.startsWith(prefix)||reply.version!==1)return invalid();
 const messageId=reply.ref.slice(prefix.length);
 if(!messageId||receipt&&messageId!==receipt.messageId)return invalid();
 const request=(await upstream.conversationMessage(child.roomId,child.requestMessageId)).message as any;
 const ref=request?.sourceRef,planned=op.requests.find((r:any)=>r.botId===child.botId);
 if(!planned||request?.messageId!==child.requestMessageId||request.roomId!==child.roomId||request.text!==planned.message||
    request.sender?.logicalAgentId!==op.botId||!['bot_private_message','assistant_relay'].includes(ref?.kind)||
    ref.originRoomId!==job.roomId||ref.originMessageId!==job.originId||ref.originTaskRef!==job.task?.taskRef||
    ref.recipientLogicalAgentId!==child.botId||'job-'+(ref.exchangeId??ref.relayId)!==child.jobId)return invalid();
 const actual=(await upstream.conversationMessage(child.roomId,messageId)).message as any;
 if(!actual||actual.roomId!==child.roomId||actual.messageId!==messageId||actual.sender?.kind!=='agent'||
    actual.sender.logicalAgentId!==child.botId||actual.sourceRef?.kind!=='aimp_reply'||actual.sourceRef?.taskRef!==taskRef||
    actual.threadId!==task.threadId||typeof actual.text!=='string'||reply.sha256!==digest(actual.text)||
    unexecutedModelToolOutput(actual.text))return invalid();
 const effects=(await upstream.aimpEffects(child.roomId,taskRef)).effects;
 if(!Array.isArray(effects)||effects.some(effect=>effect.taskRef!==taskRef||!['completed','failed'].includes(effect.state))){
  member.state='unknown';
  throw new KTeamError('handoff_source_unavailable',503);
 }
 const receivedAt=Date.parse(task.deliveryRecordedAt);
 const childDeadline=Date.parse(task.terms?.deadline);
 member.state=deliveryTiming(receivedAt,childDeadline,check.contractDeadline,check.deadline);
 if(member.state==='unknown'){
  throw new KTeamError('handoff_source_unavailable',503);
 }
 member.receivedAt=receivedAt;
 member.messageId=messageId;
 const proof={botId:child.botId,roomId:child.roomId,messageId,taskRef,receivedAt,sha256:reply.sha256};
 if(task.caveats?.length||record.needsReview){
  member.state='failed';
  return {...proof,state:'blocked',reason:'handoff_result_needs_review'};
 }
 return {...proof,state:'delivered',text:actual.text.slice(0,12000)};
}
