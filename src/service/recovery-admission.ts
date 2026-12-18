import {KTeamError} from '../errors.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';

/** Count against the original work, including automatic attempts before an explicit continuation.
 * Must run inside the same immediate transaction that enqueues the new attempt. */
export function reserveAutomaticRecovery(store:TeamStore,job:any){
 const current=store.job(job.id);
 if(!current||['manual','fleet'].includes(current.stopCause))throw new KTeamError('recovery_unavailable',409);
 let origin=current,existing=0;
 const seen=new Set<string>();
 for(;;){
  if(!origin||seen.has(origin.id)||origin.roomId!==job.roomId||origin.originId!==job.originId)
   throw new KTeamError('recovery_unavailable',409);
  seen.add(origin.id);
  if(origin.recoveryAutomatic)existing++;
  if(!origin.recoveryOf)break;
  origin=store.job(origin.recoveryOf);
 }
 const id='automatic-recovery-count:'+origin.id;
 const saved=store.operation(id);
 const count=Math.max(existing,saved?.count??0);
 if(count>=2)throw new KTeamError('handoff_budget_exhausted',409);
 store.saveOperation({id,count:count+1,sourceJobId:origin.id},saved?.revision??0);
}

function processUnconfirmed(store:TeamStore,job:any){
 if(!job||job.stopResultUnknown||job.failure?.code==='native_stop_unconfirmed')return true;
 return store.operationsWithPrefix('harness-process:'+job.id+':').some(row=>
  row.state!=='stopped'||row.stopConfirmed===false||row.pid!=null&&row.stopConfirmed!==true);
}
export function unresolvedLocalExecution(store:TeamStore,job:any){
 if(processUnconfirmed(store,job))return true;
 const op=job.currentHandoffId?store.operation(job.currentHandoffId):undefined;
 if(!op)return false;
 if(op.jobId!==job.id||op.roomId!==job.roomId||['creating','parking','resuming','interrupted','unknown'].includes(op.status))return true;
 return (op.children??[]).some((child:any)=>{
  const peer=store.job(child.jobId);
  return !peer||peer.peer?.sourceJobId!==job.id||peer.roomId!==child.roomId||processUnconfirmed(store,peer)||
   !['delivered','blocked','noop','stopped','cancelled'].includes(peer.state);
 });
}

/** Consultation credentials and a stopped task are not proof that an external write did not happen. */
export async function verifyRecoveryEffects(upstream:Upstreams,store:TeamStore,job:any,tasks:any[]){
 if(unresolvedLocalExecution(store,job))throw new KTeamError('recovery_waiting_stop',409);
 const records=[job];
 if(job.currentHandoffId){
  const op=store.operation(job.currentHandoffId);
  for(const child of op?.children??[])records.push(store.job(child.jobId));
 }
 for(const record of records){
  const ref=record.task?.taskRef;
  if(!ref)continue;
  const list=record===job?tasks:(await upstream.aimp(record.roomId,'tasks')).tasks as any[];
  const current=list.find(task=>task.taskRef===ref);
  if(!current||current.roomId!==record.roomId||!['halted','expired','cancelled','delivered','accepted','declined'].includes(current.state))throw new KTeamError('recovery_waiting_stop',409);
  const effects=(await upstream.aimpEffects(record.roomId,ref)).effects;
  if(!Array.isArray(effects)||effects.some(effect=>effect.taskRef!==ref||!['completed','failed'].includes(effect.state)))
   throw new KTeamError('recovery_waiting_stop',409);
 }
}
