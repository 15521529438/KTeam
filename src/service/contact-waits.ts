import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import type {BotContactScope} from './private-conversations.js';

const ended=new Set(['blocked','unknown','delivered','noop','stopped','cancelled','stopping']);
function rootOf(store:TeamStore,id:string){
 const seen=new Set<string>();
 let root=id;
 for(;;){
  if(seen.has(root))throw new KTeamError('bot_contact_cycle_denied',409);
  seen.add(root);
  const job=store.job(root);
  if(!job?.recoveryOf)return root;
  const prior=store.job(job.recoveryOf);
  if(!prior||prior.roomId!==job.roomId||prior.originId!==job.originId)throw new KTeamError('bot_private_scope_denied',403);
  root=prior.id;
 }
}

/** Use the host's existing contact receipts as the wait graph. No second roster or task state. */
function assertNoCycle(store:TeamStore,rows:any[],from:string,targets:string[],now:number){
 const outgoing=new Map<string,string[]>();
 for(const row of rows){
  if(!row.wait||row.wait.closedAt||row.wait.deadline<=now||!['preparing','sending','sent'].includes(row.status))continue;
  const parent=store.job(row.sourceJobId);
  if(!parent||ended.has(parent.state)||row.jobId&&ended.has(store.job(row.jobId)?.state))continue;
  const edges=outgoing.get(row.fromBotId)??[];
  edges.push(...row.wait.targets);
  outgoing.set(row.fromBotId,edges);
 }
 const paths=targets.map(bot=>[from,bot]);
 const seen=new Set<string>();
 for(const path of paths){
  const bot=path.at(-1)!;
  if(bot===from)throw new KTeamError('bot_contact_cycle_denied',409,{cycle:path});
  if(seen.has(bot))continue;
  seen.add(bot);
  for(const target of outgoing.get(bot)??[])paths.push([...path,target]);
 }
}

export function reserveContact(store:TeamStore,scope:BotContactScope,row:any,targets:string[]){
 return store.transaction(()=>{
  scope.signal.throwIfAborted();
  const parent=store.job(scope.jobId);
  if(!parent||parent.roomId!==scope.roomId||ended.has(parent.state)||store.workPaused()||store.settings(scope.roomId)?.paused)throw new KTeamError('bot_private_scope_denied',403);
  if(store.operation(row.id))throw new KTeamError('bot_contact_already_requested');
  const now=Date.now(),root=rootOf(store,row.rootJobId);
  const rows=[...store.operationsWithPrefix('bot-contact:'),...store.operationsWithPrefix('master-relay:')];
  const siblings=rows.filter(item=>(item.budgetRootId??item.rootJobId??item.sourceJobId)===root);
  if(siblings.some(item=>item.status==='unknown'||item.sourceJobId!==scope.jobId&&['preparing','sending'].includes(item.status)&&ended.has(store.job(item.sourceJobId)?.state)))throw new KTeamError('bot_contact_result_unknown',409);
  // Preserve the ordinary eight-question ceiling. A durable plan can require eight stages of three assignments.
  if(siblings.filter(item=>!!item.handoffId===!!row.handoffId).length>=(row.handoffId?24:8))throw new KTeamError('bot_contact_budget_exhausted');
  let wait;
  if(targets.length){
   assertNoCycle(store,rows,row.fromBotId,targets,now);
   const deadline=Date.parse(parent.task?.terms?.deadline);
   if(Number.isFinite(deadline)&&deadline<=now)throw new KTeamError('handoff_wait_expired',409);
   wait={targets,openedAt:now,deadline:Number.isFinite(deadline)?deadline:now+3600000};
  }
  return store.saveOperation({...row,budgetRootId:root,wait},0);
 });
}

export function finishContactWait(store:TeamStore,id:string){
 const op=store.operation(id);
 if(!op?.wait||op.wait.closedAt)return;
 const state=op.jobId?store.job(op.jobId)?.state:undefined;
 store.saveOperation({...op,wait:{...op.wait,closedAt:Date.now(),outcome:state&&ended.has(state)?state:'interrupted'}},op.revision);
}

export function finishHandoffWaits(store:TeamStore,op:any){
 for(const child of op?.children??[]){
  if(!child.jobId?.startsWith('job-bot-contact:'))continue;
  const contact=store.operation(child.jobId.slice(4));
  if(contact?.jobId===child.jobId&&contact.handoffId===op.id)finishContactWait(store,contact.id);
 }
}
