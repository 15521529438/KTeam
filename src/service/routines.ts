import {createHash} from 'node:crypto';
import {KTeamError,fields,record,text} from '../errors.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import {profile} from './bot-profile.js';
import {routineSchedule,routineTimeZone,nextRoutineAt,validTime,type RoutineSchedule} from '../protocol/routine-schedule.js';
import {routineExecutionMode,routineTaskKind,routineContinuation,routineThreadId,type RoutineTaskKind,type RoutineContinuation} from '../protocol/routine-execution.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const activeStates=['queued','held','routing','running','waiting','stopping','paused'];
const reviewStates=['unknown','blocked','stopped'];
const requiresReview=(row:any,job:any)=>(reviewStates.includes(job.state)||job.needsReview)&&!(row.reviewedJobIds??[]).includes(job.id);
const hasRunScope=(value:any)=>value.taskKind!==undefined||value.continuation!==undefined||value.threadId!==undefined;
export const routineWork=(job:any)=>job?.trigger==='routine'||job?.trigger==='recovery'&&!!job.routine;
interface TrialResult {ok:true;jobId:string;reused:boolean;waiting?:true}
export class Routines {
 private readonly cancelling=new Map<string,{runId:string;result:Promise<TrialResult>}>();
 constructor(private upstream:Upstreams,private store:TeamStore,private now=Date.now,private changed:(id:string)=>void=()=>{},private stopRun?:(roomId:string,jobId:string)=>Promise<{ok:boolean}>){}
 private async scope(roomId:string,botId?:string){
  const settings=this.store.settings(roomId);if(!settings||settings.kind==='peer'||settings.delivery==='external-agent')throw new KTeamError('routine_scope_denied',403);
  const membership=await this.upstream.membership(roomId),members=membership.members as any[];
  if((membership.room as any)?.status!=='active'||!members.some(member=>member.status==='active'&&member.subject?.kind==='user'&&member.subject.userId==='user.local'))throw new KTeamError('routine_scope_denied',403);
  if(!botId)return {settings,membership};
  const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId&&!bot.archivedAt),binding=this.store.binding(botId);
  if(this.store.state('source-changing:'+botId))throw new KTeamError('source_change_pending',409);
  if(!bot||!members.some(member=>member.status==='active'&&member.subject?.logicalAgentId===botId)||!binding||!routineExecutionMode(binding))throw new KTeamError('routine_bot_unavailable',403);
  return {settings,membership,bot,binding,captured:{settingsRevision:settings.revision,roomRevision:(membership.room as any).revision,profileRevision:profile(bot).revision,bindingRevision:binding.revision,bindingModelId:binding.modelId,bindingFingerprint:binding.fingerprint}};
 }
 private taskKind(row:any):RoutineTaskKind|undefined{return row.taskKind??routineTaskKind(this.store.binding(row.botId));}
 private continuation(row:any):RoutineContinuation{return row.continuation??routineContinuation(this.taskKind(row),row.schedule);}
 private runScope(row:any,jobId?:string){
  const taskKind=this.taskKind(row),continuation=this.continuation(row);
  return {taskKind,continuation,threadId:routineThreadId(row.id,continuation,jobId)};
 }
 private assertDefinition(row:any,binding:ReturnType<TeamStore['binding']>){
  if(!hasRunScope(row))return;
  const kind=routineTaskKind(binding),continuation=routineContinuation(kind,row.schedule);
  if(!kind||kind!==row.taskKind||continuation!==row.continuation||row.threadId!==routineThreadId(row.id,continuation))
   throw new KTeamError('routine_scope_changed',409);
 }
 private projection(row:any){return {id:row.id,roomId:row.roomId,botId:row.botId,name:row.name,prompt:row.prompt,schedule:row.schedule,timeZone:row.timeZone,maxRuns:row.maxRuns,endAt:row.endAt??null,conversationReview:row.conversationReview===true,...this.runScope(row),overlap:'skip',enabled:row.enabled,revision:row.revision,nextAt:row.nextAt??null,runCount:row.runCount,reason:row.reason??null,lastError:row.lastError??null,retryAt:row.retryAt??null,deleted:!!row.deletedAt};}
 private runs(id:string){return this.store.operationsWithPrefix('routine-run:'+id+':');}
 private runJob(run:any){
  let job=run.jobId?this.store.job(run.jobId):null;const seen=new Set<string>();
  while(job&&!seen.has(job.id)&&seen.size<32){seen.add(job.id);const op=this.store.operation('work-recovery:'+job.id),next=op?.jobId?this.store.job(op.jobId):null;if(!next||next.recoveryOf!==job.id||next.roomId!==job.roomId||next.originId!==job.originId||!routineWork(next))break;job=next;}
  return job;
 }
 /** Validate a scheduler receipt, never interpret its run ID as a chat message. */
 private recordedRun(job:any){
  let source=job;const seen=new Set<string>();
  while(source?.trigger==='recovery'){
   if(seen.has(source.id)||seen.size>=32)throw new KTeamError('routine_scope_changed',409);seen.add(source.id);
   const parent=this.store.job(source.recoveryOf);
   if(!parent||!parent.routine||!source.routine||parent.roomId!==job.roomId||parent.originId!==job.originId||hash(parent.routine)!==hash(source.routine))throw new KTeamError('routine_scope_changed',409);
   source=parent;
  }
  const run=source?.trigger==='routine'?this.store.operation(source.originId):null;
  const expectedOrigin=source?.routine?.trial?run?.id:'routine-run:'+source?.routine?.id+':'+source?.routine?.scheduledAt;
  if(!run||!!run.trial!==!!source.routine?.trial||run.outcome!=='enqueued'||run.roomId!==job.roomId||run.jobId!==source.id||run.routineId!==source.routine?.id||run.scheduledAt!==source.routine.scheduledAt||run.mode!==source.routine?.mode||source.originId!==expectedOrigin)throw new KTeamError('routine_scope_changed',409);
  const {taskKind,continuation,threadId}=source.routine;
  if(run.taskKind!==taskKind||run.continuation!==continuation||run.threadId!==threadId)throw new KTeamError('routine_scope_changed',409);
  return source;
 }
 async recoverySource(job:any){
  const source=this.recordedRun(job);
  await this.guard(source);return structuredClone(source.routine);
 }
 assertDeliveredSource(job:any){
  const source=this.recordedRun(job);
  if(source.id!==job.id||job.state!=='delivered'||!job.routine?.admittedAt)
   throw new KTeamError('routine_scope_changed',409);
 }
 async list(roomId:string){
  await this.scope(roomId);
  return {ok:true,items:this.store.operationsWithPrefix('routine:').filter(row=>row.roomId===roomId&&!row.deletedAt).slice(0,100).map(row=>{
   const records=this.runs(row.id).map(run=>({run,job:this.runJob(run)}));
   const active=records.find(({job})=>job&&activeStates.includes(job.state))?.job;
   return {...this.projection(row),activeJobId:active?.id??null,canReplace:!!active&&active.trigger==='routine'&&active.state!=='stopping'&&!active.stopResultUnknown,
    needsReview:records.some(({job})=>job&&requiresReview(row,job)),
    runs:records.slice(0,20).map(({run,job})=>({id:run.id,scheduledAt:run.scheduledAt,trial:run.trial===true,observedAt:run.observedAt??null,jobId:job?.id??null,threadId:run.threadId??null,state:job?.needsReview?'needs_review':job?.state??run.outcome,reason:job?.reason??run.reason??null,resultMessageIds:(job?.results??[]).map((result:any)=>result.messageId)}))};
  })};
 }
 async save(value:unknown,assertCurrent=()=>{}){
  const input=record(value);fields(input,['id','roomId','botId','expectedRevision','requestId','name','prompt','schedule','timeZone','maxRuns','endAt','enabled','overlap','conversationReview']);
  const roomId=text(input.roomId,'room_id'),botId=text(input.botId,'bot_id'),requestId=text(input.requestId,'request_id',128),name=text(input.name,'routine_name',80).trim(),prompt=text(input.prompt,'routine_prompt',8192).trim(),schedule=routineSchedule(input.schedule),timeZone=routineTimeZone(input.timeZone),now=this.now();
  if(typeof input.enabled!=='boolean'||input.overlap!=='skip'||!Number.isSafeInteger(input.maxRuns)||Number(input.maxRuns)<1||Number(input.maxRuns)>365||!Number.isSafeInteger(input.expectedRevision)||Number(input.expectedRevision)<0)throw new KTeamError('routine_input_invalid');
  const endAt=input.endAt===null||input.endAt===undefined?undefined:input.endAt;if(endAt!==undefined&&!validTime(endAt))throw new KTeamError('routine_time_invalid');
  const nextAt=nextRoutineAt(schedule,timeZone,now,Number(endAt)||undefined);
  const id=input.id===undefined?'routine:'+hash([roomId,requestId]).slice(0,32):text(input.id,'routine_id');if(!/^routine:[a-f0-9]{32}$/.test(id))throw new KTeamError('routine_not_found',404);
  if(input.conversationReview!==undefined&&typeof input.conversationReview!=='boolean')throw new KTeamError('routine_input_invalid');
  // Older editors omit this field. A schedule-only edit must not switch a
  // private review into a general tool-enabled run.
  const prior=input.id===undefined?undefined:this.store.operation(id);
  const keepReview=prior?.roomId===roomId&&prior.conversationReview===true;
  const review=(input.conversationReview??keepReview)?{conversationReview:true}:{};
  const captured=await this.scope(roomId,botId);
  // Task kind and continuation are recorded with the routine itself, so a later
  // run cannot be reinterpreted as the other kind or silently change thread scope.
  const taskKind=routineTaskKind(captured.binding),continuation=routineContinuation(taskKind,schedule);
  if(!taskKind)throw new KTeamError('routine_bot_unavailable',403);
  if(review.conversationReview&&(captured.settings.kind!=='direct'||captured.binding?.kind!=='xiaok-hosted'))throw new KTeamError('routine_review_private_required',403);
  if(input.enabled&&(captured.settings.paused||captured.settings.quiet))throw new KTeamError('routine_room_paused',409);
  const intent=hash({roomId,botId,name,prompt,...review,schedule,timeZone,maxRuns:input.maxRuns,endAt: endAt??null,enabled:input.enabled,overlap:'skip'});
  let reused=false;
  assertCurrent();
  const saved=this.store.transaction(()=>{
   const current=this.store.operation(id);
   if(current?.roomId&&current.roomId!==roomId)throw new KTeamError('routine_scope_denied',403);
   if(current?.lastRequestId===requestId){if(current.intent!==intent)throw new KTeamError('routine_request_conflict',409);reused=true;return current;}
   if(input.enabled&&(!nextAt||endAt!==undefined&&Number(endAt)<=now))throw new KTeamError('routine_time_invalid');
   if(input.enabled&&(current?.runCount??0)>=Number(input.maxRuns))throw new KTeamError('routine_limit_reached',409);
   if((current?.revision??0)!==input.expectedRevision||current?.deletedAt)throw new KTeamError('routine_changed',409);
   if(!current&&this.store.operationsWithPrefix('routine:').filter(row=>row.roomId===roomId&&!row.deletedAt).length>=100)throw new KTeamError('routine_limit_reached',409);
   if(this.store.settings(roomId)?.revision!==captured.settings.revision||this.store.binding(botId)?.revision!==captured.binding?.revision||this.store.state('source-changing:'+botId))throw new KTeamError('routine_scope_changed',409);
   return this.store.saveOperation({id,roomId,botId,name,prompt,...review,schedule,timeZone,maxRuns:input.maxRuns,endAt,taskKind,continuation,threadId:routineThreadId(id,continuation),enabled:input.enabled,nextAt:input.enabled?nextAt:null,runCount:current?.runCount??0,configVersion:(current?.configVersion??0)+1,captured:captured.captured,reviewedJobIds:[...new Set([...(current?.reviewedJobIds??[]),...this.runs(id).flatMap(run=>{const job=this.runJob(run);return job&&(reviewStates.includes(job.state)||job.needsReview)?[job.id]:[];})])],lastRequestId:requestId,intent,createdAt:current?.createdAt??now,updatedAt:now,reason:input.enabled?null:'user_paused'},Number(input.expectedRevision));
  });
  if(!reused)this.changed(saved.id);return {ok:true,reused,routine:this.projection(saved)};
 }
 async remove(value:unknown,assertCurrent=()=>{}){
  const input=record(value);fields(input,['roomId','id','expectedRevision']);const roomId=text(input.roomId,'room_id'),id=text(input.id,'routine_id');await this.scope(roomId);assertCurrent();
  const saved=this.store.transaction(()=>{const current=this.store.operation(id);if(!id.startsWith('routine:')||!current||current.roomId!==roomId)throw new KTeamError('routine_not_found',404);if(current.deletedAt)return current;if(current.revision!==input.expectedRevision)throw new KTeamError('routine_changed',409);return this.store.saveOperation({...current,enabled:false,nextAt:null,deletedAt:this.now(),reason:'user_removed',configVersion:current.configVersion+1},current.revision);});this.changed(id);return {ok:true,routine:this.projection(saved)};
 }
 private cancelledWait(job:any){
  const op=job.currentHandoffId&&this.store.operation(job.currentHandoffId);
  if(!op||op.status!=='cancelled'||op.jobId!==job.id||op.taskRef!==job.task?.taskRef)return false;
  if(!op.approvalId)return !!(op.questionId||op.condition);
  const approval=this.store.operation(op.approvalId);
  return approval?.jobId===job.id&&approval.handoffId===op.id&&approval.status==='cancelled';
 }
 private assertStopped(job:any){
  if(job?.state!=='stopped'||job.stopCause!=='manual'||job.stopResultUnknown||job.needsReview||
     job.results?.length||job.answerDraft||job.execution?.phase==='delivery'||
     job.execution?.phase==='tool'&&!this.cancelledWait(job)||
     job.harnessProcess&&job.harnessProcess.stopConfirmed!==true||this.store.state('harness-fence:'+job.routine.botId)||
     ['native_stop_unconfirmed','harness_runtime_close_failed','tool_batch_execution_unknown'].includes(job.failure?.code))
   throw new KTeamError('routine_result_needs_review',409);
 }
 private async confirmStop(roomId:string,jobId:string){
  const result=await this.stopRun!(roomId,jobId);
  if(result?.ok!==true)throw new KTeamError('stop_protocol_result_unknown',503);
  const job=this.store.job(jobId);
  this.assertStopped(job);
  if(!job.task?.taskRef)return;
  const taskRef=job.task.taskRef;
  const task=((await this.upstream.aimp(roomId,'tasks')).tasks as any[]).find(item=>item.taskRef===taskRef);
  if(!task||!['halted','cancelled'].includes(task.state))throw new KTeamError('stop_protocol_result_unknown',503);
  const {effects}=await this.upstream.aimpEffects(roomId,taskRef);
  if(!Array.isArray(effects)||effects.some(effect=>effect.state!=='failed'))throw new KTeamError('routine_result_needs_review',409);
 }
 async trial(value:unknown,assertCurrent=()=>{}):Promise<TrialResult>{
  const input=record(value);
  fields(input,['roomId','id','expectedRevision','requestId','mode','onActive','cancelJobId','waitJobId']);
  const mode=input.mode,onActive=input.onActive===undefined?'reject':input.onActive;
  if(mode!==undefined&&mode!=='read-only'||onActive!=='reject'&&onActive!=='wait'&&onActive!=='cancel'||
     (onActive==='cancel')!==(input.cancelJobId!==undefined)||mode&&onActive==='cancel'||onActive!=='wait'&&input.waitJobId!==undefined)throw new KTeamError('routine_invalid');
  const waitJobId=input.waitJobId===undefined?undefined:text(input.waitJobId,'routine_job_id');
  const cancelJobId=onActive==='cancel'?text(input.cancelJobId,'routine_job_id'):undefined;
  const roomId=text(input.roomId,'room_id'),id=text(input.id,'routine_id'),requestId=text(input.requestId,'request_id',128);
  if(!/^routine:[a-f0-9]{32}$/.test(id))throw new KTeamError('routine_not_found',404);
  const snapshot=this.store.operation(id);
  if(!snapshot||snapshot.roomId!==roomId||snapshot.deletedAt)throw new KTeamError('routine_not_found',404);
  const runId='routine-run:'+id+':trial:'+hash(requestId).slice(0,32),actionId='routine-action:'+runId;
  const request={roomId,routineId:id,routineRevision:input.expectedRevision,mode,onActive,cancelJobId,waitJobId};
  let current=await this.scope(roomId,snapshot.botId);
  const scope=()=>{
   const row=this.store.operation(id);
   if(!row||row.deletedAt||row.roomId!==roomId||row.revision!==input.expectedRevision||row.revision!==snapshot.revision)throw new KTeamError('routine_changed',409);
   if(this.store.workPaused()||current.settings.paused||current.settings.quiet)throw new KTeamError('routine_room_paused',409);
   if(hash(row.captured)!==hash(current.captured)||this.store.settings(roomId)?.revision!==current.settings.revision||this.store.binding(row.botId)?.revision!==current.binding?.revision||this.store.state('source-changing:'+row.botId))throw new KTeamError('routine_scope_changed',409);
   this.assertDefinition(row,current.binding!);
   return row;
  };
  const jobs=()=>this.runs(id).map(run=>this.runJob(run)).filter(Boolean);
  const enqueue=(row:any,previous?:any):TrialResult=>{
   if(previous){
    this.assertStopped(previous);
    this.store.saveOperation({...row,reviewedJobIds:[...new Set([...(row.reviewedJobIds??[]),previous.id])]},row.revision);
   }
   const scheduledAt=this.now(),jobId='job-'+hash(runId).slice(0,32),execution=this.runScope(row,jobId);
   const runMode=previous?.routine.mode??mode;
   this.store.enqueueFollowup({id:jobId,roomId,originId:runId,trigger:'routine',routine:{id,botId:row.botId,name:row.name,prompt:row.prompt,scheduledAt,configVersion:row.configVersion,...execution,...(row.conversationReview?{conversationReview:true}:{}),trial:true,mode:runMode}});
   this.store.saveOperation({id:runId,...request,mode:runMode,scheduledAt,jobId,...execution,outcome:'enqueued',trial:true},0);
   return {ok:true,jobId,reused:false};
  };
  const initial=this.store.transaction<TrialResult|{join:Promise<TrialResult>}|undefined>(()=>{
   assertCurrent();
   const prior=this.store.operation(runId)??this.store.operation(actionId);
   if(prior){
    if(prior.routineRevision!==input.expectedRevision||(onActive!=='cancel'&&prior.mode!==mode)||(prior.onActive??'reject')!==onActive||prior.cancelJobId!==cancelJobId||prior.waitJobId!==waitJobId)
     throw new KTeamError('routine_request_conflict',409);
    if(prior.outcome==='stopping'){
     const active=this.cancelling.get(id);
     if(active?.runId!==runId)throw new KTeamError('stop_protocol_result_unknown',503);
     return {join:active.result};
    }
    return {ok:true as const,jobId:prior.jobId,reused:true,...(prior.outcome==='waiting'?{waiting:true as const}:{})};
   }
   const row=scope(),all=jobs(),active=all.filter(job=>activeStates.includes(job.state));
   if(waitJobId&&(active.length!==1||active[0].id!==waitJobId))throw new KTeamError('routine_run_not_active',409);
   if(active.length===1&&onActive==='wait'){
    const jobId=active[0].id;
    this.store.saveOperation({id:actionId,...request,outcome:'waiting',jobId},0);
    return {ok:true as const,waiting:true as const,reused:true,jobId};
   }
   if(this.cancelling.has(id)||active.length>1||active.length&&!cancelJobId)throw new KTeamError('routine_run_active',409);
   if(all.some(job=>requiresReview(row,job)))throw new KTeamError('routine_result_needs_review',409);
   if(!cancelJobId)return enqueue(row);
   const target=active[0];
   if(!target||target.id!==cancelJobId||target.roomId!==roomId||target.routine?.id!==id||target.routine.botId!==row.botId)throw new KTeamError('routine_run_not_active',409);
   // Recovery must reconcile its original effects before a fresh run can start.
   if(target.trigger==='recovery')throw new KTeamError('routine_result_needs_review',409);
   if(target.routine.configVersion!==row.configVersion)throw new KTeamError('routine_scope_changed',409);
   this.recordedRun(target);
   if(target.state==='stopping'||target.stopResultUnknown)throw new KTeamError('routine_run_active',409);
   if(['queued','held','paused'].includes(target.state)){
    if(target.task||target.calls||target.handoffResume)throw new KTeamError('routine_result_needs_review',409);
    Object.assign(target,{state:'stopped',stopCause:'manual',reason:'routine_cancelled',finishedAt:new Date(this.now()).toISOString()});
    this.store.save(target);
    return enqueue(row,target);
   }
   if(!this.stopRun)throw new KTeamError('routine_cancel_unavailable',503);
   // Reserve the request before stopping. A restart cannot repeat an unconfirmed stop.
   this.store.saveOperation({id:actionId,...request,outcome:'stopping'},0);
  });
  if(initial){
   if(!('join' in initial))return initial;
   const result=await initial.join;
   assertCurrent();
   return {...result,reused:true};
  }
  const replace=async()=>{
   await this.confirmStop(roomId,cancelJobId!);
   current=await this.scope(roomId,snapshot.botId);
   return this.store.transaction(()=>{
    assertCurrent();
    const row=scope(),all=jobs(),previous=all.find(job=>job.id===cancelJobId);
    if(!previous||all.some(job=>activeStates.includes(job.state)))throw new KTeamError('routine_run_active',409);
    if(all.some(job=>job!==previous&&requiresReview(row,job)))throw new KTeamError('routine_result_needs_review',409);
    this.recordedRun(previous);
    const result=enqueue(row,previous);
    this.store.saveOperation({id:actionId,...request,outcome:'replaced',jobId:result.jobId},1);
    return result;
   });
  };
  const result=replace();this.cancelling.set(id,{runId,result});
  try{return await result;}finally{this.cancelling.delete(id);}
 }
 async pause(value:unknown,assertCurrent=()=>{}){
  const input=record(value);fields(input,['roomId','id','expectedRevision']);const roomId=text(input.roomId,'room_id'),id=text(input.id,'routine_id');await this.scope(roomId);assertCurrent();
  let reused=false;const saved=this.store.transaction(()=>{const current=this.store.operation(id);if(!id.startsWith('routine:')||!current||current.roomId!==roomId||current.deletedAt)throw new KTeamError('routine_not_found',404);if(!current.enabled){reused=true;return current;}if(current.revision!==input.expectedRevision)throw new KTeamError('routine_changed',409);return this.store.saveOperation({...current,enabled:false,nextAt:null,reason:'user_paused',configVersion:current.configVersion+1},current.revision);});if(!reused)this.changed(id);return {ok:true,reused,routine:this.projection(saved)};
 }
 assertJob(job:any,bot?:any){
  if(!routineWork(job))return;
  const row=this.store.operation(job.routine?.id),binding=this.store.binding(row?.botId),settings=this.store.settings(job.roomId);
  if(!row||!row.enabled&&!job.routine?.trial||row.deletedAt||row.roomId!==job.roomId||row.botId!==job.routine.botId||row.configVersion!==job.routine.configVersion||!!row.conversationReview!==!!job.routine.conversationReview||!settings||settings.paused||settings.quiet||settings.revision!==row.captured.settingsRevision||!binding||!routineExecutionMode(binding)||binding.revision!==row.captured.bindingRevision||binding.modelId!==row.captured.bindingModelId||binding.fingerprint!==row.captured.bindingFingerprint)throw new KTeamError('routine_scope_changed',409);
  this.assertDefinition(row,binding);
  if(job.trigger==='routine'){
   this.recordedRun(job);
   const expected=this.runScope(row,job.id);
   if((hasRunScope(row)||hasRunScope(job.routine))&&
      (job.routine.taskKind!==expected.taskKind||job.routine.continuation!==expected.continuation||job.routine.threadId!==expected.threadId))
    throw new KTeamError('routine_scope_changed',409);
  }
  const execution=job.executionScope?.binding;
  if(execution&&(execution.revision!==binding.revision||execution.modelId!==binding.modelId||execution.fingerprint!==binding.fingerprint))throw new KTeamError('routine_scope_changed',409);
  if(this.store.state('source-changing:'+row.botId))throw new KTeamError('source_change_pending',409);
  if(bot&&profile(bot).revision!==row.captured.profileRevision)throw new KTeamError('routine_scope_changed',409);
  if(!job.routine.admittedAt&&(this.now()-job.routine.scheduledAt>300000||!job.routine.trial&&row.endAt&&this.now()>row.endAt))throw new KTeamError('routine_missed',409);
 }
 async guard(job:any){
  if(job.trigger==='recovery'&&job.routine){await this.recoverySource(job);return;}
  if(job.trigger!=='routine')return;
  this.assertJob(job);const current=await this.scope(job.roomId,job.routine.botId);
  this.assertJob(job);
  const row=this.store.operation(job.routine.id);
  if(this.store.binding(row.botId)?.revision!==current.binding?.revision)throw new KTeamError('source_change_pending',409);
  if(hash(current.captured)!==hash(row.captured))throw new KTeamError('routine_scope_changed',409);
 }
 async admit(job:any){
  if(job.trigger==='recovery'&&job.routine){await this.guard(job);return;}
  if(job.trigger!=='routine')return;
  await this.guard(job);job.routine.admittedAt=this.now();this.store.save(job);
 }

 async wake(){
  const now=this.now();
  const rows=this.store.operationsWithPrefix('routine:').filter(row=>row.enabled&&!row.deletedAt&&row.nextAt!==null&&row.nextAt<=now&&(!row.retryAt||row.retryAt<=now)).sort((a,b)=>a.nextAt-b.nextAt||a.id.localeCompare(b.id)).slice(0,20);
  const probes=await Promise.allSettled(rows.map(row=>this.scope(row.roomId,row.botId)));
  for(const [index,snapshot] of rows.entries()){
   if(this.cancelling.has(snapshot.id))continue;
   const probe=probes[index]!;let current:any;
   if(probe.status==='rejected'){const error=probe.reason;
    if(error instanceof KTeamError&&error.code==='source_change_pending')continue;
    this.store.transaction(()=>{const row=this.store.operation(snapshot.id);if(row?.revision!==snapshot.revision)return;const denied=error instanceof KTeamError&&[403,404].includes(error.status),failures=(row.readFailures??0)+1;this.store.saveOperation({...row,...(denied?{enabled:false,nextAt:null,reason:'routine_scope_changed'}:{}),lastError:denied?'routine_scope_changed':'routine_source_unavailable',readFailures:failures,retryAt:now+Math.min(300000,5000*2**Math.min(failures-1,6))},row.revision);});continue;
   }
   current=probe.value;
   this.store.transaction(()=>{
    const row=this.store.operation(snapshot.id);if(row?.revision!==snapshot.revision||!row.enabled||row.nextAt!==snapshot.nextAt)return;
    if(this.store.state('source-changing:'+row.botId)||this.store.settings(row.roomId)?.revision!==current.settings.revision||this.store.binding(row.botId)?.revision!==current.binding?.revision)return;
    const matches=hash(current.captured)===hash(row.captured)&&!current.settings.paused&&!current.settings.quiet;
    if(!matches){this.store.saveOperation({...row,enabled:false,nextAt:null,reason:'routine_scope_changed'},row.revision);return;}
    const runs=this.runs(row.id);
    const jobs=runs.map(run=>this.runJob(run)).filter(Boolean);
    if(jobs.some(job=>requiresReview(row,job))){this.store.saveOperation({...row,enabled:false,nextAt:null,reason:'routine_result_needs_review'},row.revision);return;}
    const scheduledAt=row.nextAt,runId='routine-run:'+row.id+':'+scheduledAt,next=nextRoutineAt(row.schedule as RoutineSchedule,row.timeZone,now,row.endAt);
    const outcome=now-scheduledAt>300000||row.endAt&&now>row.endAt?'missed':jobs.some(job=>activeStates.includes(job.state))?'overlap':'enqueued';
    const runCount=row.runCount+(outcome==='enqueued'?1:0),enabled=row.schedule.kind!=='once'&&next!==null&&runCount<row.maxRuns;
    if(!this.store.operation(runId)){
     const jobId=outcome==='enqueued'?'job-'+hash(runId).slice(0,32):undefined;
     const execution=jobId?this.runScope(row,jobId):undefined;
     if(jobId)this.store.enqueueFollowup({id:jobId,roomId:row.roomId,originId:runId,trigger:'routine',routine:{id:row.id,botId:row.botId,name:row.name,prompt:row.prompt,scheduledAt,configVersion:row.configVersion,...execution,...(row.conversationReview?{conversationReview:true}:{})}});
     this.store.saveOperation({id:runId,roomId:row.roomId,routineId:row.id,scheduledAt,observedAt:now,jobId,...execution,outcome},0);
    }
    // A final queued occurrence remains enabled until it is admitted/settled; nextAt ends recurrence.
    this.store.saveOperation({...row,nextAt:enabled?next:null,enabled:true,runCount,reason:enabled?null:'routine_schedule_ended',lastError:null,retryAt:null,readFailures:0},row.revision);
   });
  }
 }
}
