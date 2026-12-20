import {KTeamError} from '../errors.js';
import type {TeamSettings,TeamStore} from './team-store.js';

type Ledger={rootId:string;limit:number;calls:number;tools:number;final:number;inReview:number;
 inputTokens:number;outputTokens:number;unknown:number;pending:number;deadline?:number;revision:number};
const key=(id:string)=>'root-work-budget:'+id;
const parent=(j:any)=>j.peer?.rootJobId??j.masterRelay?.rootJobId??j.groupResponse?.sourceJobId??
 j.recoveryContext?.sourceJobId??j.groupInput?.sourceJobId;
function rootFor(store:TeamStore,job:any,execution=false){
 const seen=new Set<string>();let root=job;
 while(parent(root)&&!(execution&&root.recoveryContext?.sourceJobId)){
  if(seen.has(root.id)||seen.size>=32)throw new KTeamError('root_work_invalid',409);
  seen.add(root.id);const source=store.job(parent(root));
  if(!source)throw new KTeamError('root_work_missing',409);
  root=source;
 }
 return root;
}
// Only a user continuation with a distinct contract may outlive the original
// deadline. Its siblings still use the original deadline and share all charges.
function continuationDeadline(store:TeamStore,owner:any){
 if(owner.trigger!=='recovery'||owner.recoveryAutomatic!==false||!owner.recoveryOf||
    owner.recoveryOf!==owner.recoveryContext?.sourceJobId||!owner.task?.taskRef)return;
 const deadline=Date.parse(owner.task.terms?.deadline);
 if(!Number.isFinite(deadline))return;
 const receipt=store.operation('work-recovery:'+owner.recoveryOf);
 if(receipt?.jobId!==owner.id||receipt.sourceJobId!==owner.recoveryOf)return;
 const prior=store.job(owner.recoveryOf);
 if(!prior||prior.roomId!==owner.roomId||prior.originId!==owner.originId||prior.task?.taskRef===owner.task.taskRef)return;
 const key='recovery-deadline:'+owner.id,previous=store.state<number>(key);
 return {key,previous,at:Math.min(previous??Infinity,deadline)};
}
const remaining=(v:Ledger)=>Math.max(0,v.final-v.inReview);
export function rootBudgetView(store:TeamStore,job:any){
 const root=rootFor(store,job),entry=store.state<Ledger>(key(root.id));
 if(!entry)return;
 const {rootId:_,...view}=entry;
 const renewed=continuationDeadline(store,rootFor(store,job,true));
 return {...view,...(renewed?{deadline:renewed.at}:{}),held:remaining(entry),available:Math.max(0,entry.limit-entry.calls-remaining(entry))};
}
// Caller holds the same immediate transaction as the durable request witness.
export function chargeWork(store:TeamStore,job:any,team:TeamSettings,kind:'call'|'tool',pending=false){
 const persisted=store.job(job.id)??job;
 if(persisted.roomId!==job.roomId||parent(persisted)!==parent(job))throw new KTeamError('root_work_invalid',409);
 const root=rootFor(store,persisted),settings=store.settings(root.roomId)??team;
 const limit=settings.maxRuns;
 const entry:Ledger=store.state<Ledger>(key(root.id))??{rootId:root.id,limit,calls:root.calls??0,tools:0,final:0,
  inReview:0,inputTokens:0,outputTokens:0,unknown:0,pending:0,revision:0};
 const owner=rootFor(store,persisted,true);
 const deadline=(work:any)=>Date.parse(work.task?.terms?.deadline);
 const earliest=(values:number[])=>Math.min(...values.filter(Number.isFinite));
 let limitAt=earliest([entry.deadline??Infinity,deadline(root)]);
 if(Number.isFinite(limitAt))entry.deadline=limitAt;
 const renewed=continuationDeadline(store,owner);
 if(renewed)limitAt=renewed.at;
 if(Date.now()>=earliest([limitAt,deadline(owner),deadline(persisted),deadline(job)]))throw new KTeamError('execution_deadline_expired',409);
 if(store.workPaused()||settings.paused||[job,persisted,owner].some(w=>w.stopCause||['stopped','cancelled','stopping'].includes(w.state)))
  throw new KTeamError('team_paused',409);
 entry.limit=Math.min(entry.limit,limit);
 const plan=root.groupPlan;
 if(plan?.mode==='work'&&plan.stages?.length)entry.final=Math.min(4,Math.floor(entry.limit/5));
 const reviewing=(root.id===job.id&&plan?.mode==='work'&&plan.stages?.length&&
   plan.stages.every((_:unknown,i:number)=>{
    const ref=plan.stageOperations?.[i],op=ref&&store.operation(ref);
    return op?.jobId===root.id&&op.status==='returned'&&op.results?.length>0&&op.results.every((r:any)=>r.state==='delivered');
   }))||job.groupResponse?.researchClosure===true;
 if(kind==='call'){
  if(entry.calls+(reviewing?0:remaining(entry))>=entry.limit)throw new KTeamError('team_budget_exhausted',409);
  entry.calls++;if(reviewing)entry.inReview++;if(pending)entry.pending++;
 }else{
  if(entry.tools>=entry.limit*8)throw new KTeamError('team_budget_exhausted',409);
  entry.tools++;
 }
 if(renewed&&renewed.at!==renewed.previous)store.setState(renewed.key,renewed.at);
 entry.revision++;store.setState(key(root.id),entry);return root.id;
}
export function settleWork(store:TeamStore,id:string,prior:string,phase:string){
 const entry=store.state<Ledger>(key(id));if(!entry||prior===phase||prior==='responded'||phase==='reserved')return;
 if(prior==='reserved')entry.pending=Math.max(0,entry.pending-1);
 if(phase==='unknown')entry.unknown++;
 if(prior==='unknown'&&phase==='responded')entry.unknown=Math.max(0,entry.unknown-1);
 entry.revision++;store.setState(key(id),entry);
}
export function noteUsage(store:TeamStore,job:any,usage:any){
 if(!usage)return;
 store.transaction(()=>{
  const root=rootFor(store,job),entry=store.state<Ledger>(key(root.id));if(!entry)return;
  for(const dim of ['inputTokens','outputTokens'] as const)
   if(Number.isSafeInteger(usage[dim])&&usage[dim]>=0)entry[dim]+=usage[dim];
  entry.revision++;store.setState(key(root.id),entry);
 });
}
