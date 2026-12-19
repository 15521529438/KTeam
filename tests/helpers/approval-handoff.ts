import {handoffRecoveryMarker} from '../../src/protocol/handoff-receipt.js';
import type {TeamStore} from '../../src/service/team-store.js';

/** Seed both sides of a parked approval, as WorkHandoffs.waitForApproval does. */
export function parkApproval(store:TeamStore,approvalId:string){
 const row=store.operation(approvalId),job=store.job(row.jobId);
 const id='work-handoff:'+approvalId,version=(job.handoffVersion??0)+1;
 const op={id,jobId:job.id,roomId:job.roomId,botId:row.botId,approvalId,children:[],version,status:'parked'};
 store.transaction(()=>{
  store.saveOperation({...op,recoveryMarker:handoffRecoveryMarker(op)},0);
  store.saveOperation({...row,handoffId:id},row.revision);
  store.save({...job,state:'waiting',currentHandoffId:id,handoffVersion:version});
 });
}
