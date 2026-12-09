import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {researchHasEvidence} from './group-conversation.js';
import {originalMessage} from './room-reads.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import type {TeamRolesState} from './team-roles.js';
const observations=new Set(['read','glob','grep','web_fetch','web_search']);
const safeActivities=new Set([...observations,'tool_search']);
function eligible(store:any,prior:any){
 if(typeof prior?.groupResponse?.botId!=='string')return false;
 const binding=store.binding(prior?.groupResponse?.botId),frozen=prior?.executionScope?.binding;
 return prior?.state==='blocked'&&prior.reason==='iteration_budget_exhausted'&&prior.failure?.evidence==='captured'&&!prior.stopResultUnknown&&prior.groupResponse?.mode==='research'&&prior.activeBotId===prior.groupResponse.botId&&!prior.groupResponse.researchSummaryOf&&binding?.kind==='xiaok-hosted'&&frozen?.revision===binding.revision&&frozen?.fingerprint===binding.fingerprint&&frozen?.modelId===binding.modelId&&researchHasEvidence(prior)&&!(prior.toolTrace??[]).some((event:any)=>(!event.type||event.type.startsWith('tool_'))&&!safeActivities.has(event.name));
}
/** A new tool-free answer refers to preserved observation receipts; it never replays tools. */
export function researchSummarySource(store:any,job:any,profileRevision?:number){
 const id=job.groupResponse?.researchSummaryOf;if(!id)return;
 const prior=store.job(id);
 if(job.groupResponse.mode!=='discussion'||!eligible(store,prior)||prior.roomId!==job.roomId||prior.originId!==job.originId||prior.groupResponse.botId!==job.groupResponse.botId||prior.groupResponse.sourceJobId!==job.groupResponse.sourceJobId||profileRevision!==undefined&&prior.executionScope.profileRevision!==profileRevision)throw new KTeamError('research_summary_scope_changed',409);
 return {sourceJobId:id,evidence:(prior.toolTrace??[]).filter((event:any)=>observations.has(event.name)&&event.state==='completed'&&!event.code&&typeof event.result==='string'&&event.result.length>0&&!/^\s*(?:Error(?:\s*\(|:)|Exit code:\s*[1-9])/i.test(event.result)).slice(-16).map((event:any)=>({tool:event.name,input:String(event.input??'').slice(0,2048),resultPreview:event.result.slice(0,2000),previewOnly:true,at:event.finishedAt??event.startedAt}))};
}
export function reviewExhaustedResearch(store:any,now=Date.now()){
 const jobs=store.jobs(),latest=new Map<string,any>();for(const job of jobs)if(!job.trigger&&!latest.has(job.roomId))latest.set(job.roomId,job);
 for(const prior of jobs){
  const team=store.settings(prior.roomId);if(team?.kind!=='group'||team.mode!=='auto'||team.paused||team.quiet||latest.get(prior.roomId)?.originId!==prior.originId||!eligible(store,prior))continue;
  const botId=prior.groupResponse.botId,latestMember=jobs.find((job:any)=>job.roomId===prior.roomId&&job.originId===prior.originId&&job.groupResponse?.botId===botId);if(latestMember?.id!==prior.id)continue;
  const source=store.job(prior.groupResponse.sourceJobId),at=Date.parse(prior.createdAt);if(source?.groupPlan?.mode!=='research'||!source.groupPlan.members?.includes(botId)||source.roomId!==prior.roomId||source.originId!==prior.originId||['blocked','unknown','stopping','stopped'].includes(source.state)||!Number.isFinite(at)||now-at<0||now-at>86400000)continue;
  const id='job-research-summary:'+createHash('sha256').update(prior.id).digest('hex');if(store.job(id))continue;
  store.enqueueFollowup({id,roomId:prior.roomId,originId:prior.originId,trigger:'group-response',groupResponse:{sourceJobId:source.id,botId,mode:'discussion',plannedStages:[],researchSummaryOf:prior.id}});
 }
}

const closurePrefix='job-research-closure:';
const closureId=(id:string)=>closurePrefix+createHash('sha256').update(id).digest('hex');

function partialResearch(source:any,jobs:any[]){
 if(source?.state!=='noop'||source.reason!=='group_discussion_dispatched'||source.dispatchEvidence?.reason!=='passive'||
    source.groupPlan?.mode!=='research'||!Array.isArray(source.groupPlan.members)||source.groupPlan.members.length<2)return;
 const replies=jobs.filter(job=>job.roomId===source.roomId&&job.originId===source.originId&&
  job.groupResponse?.sourceJobId===source.id&&!job.groupResponse.researchClosure);
 const outcomes=source.groupPlan.members.map((id:string)=>replies.find(job=>job.groupResponse.botId===id));
 if(outcomes.some((job:any)=>!job||job.stopResultUnknown||!['delivered','noop','blocked'].includes(job.state)))return;
 const missing=outcomes.filter((job:any)=>job.state==='blocked');
 if(!missing.some((job:any)=>job.reason==='group_research_evidence_missing'&&job.failure?.evidence==='captured'))return;
 const receipts=outcomes.filter((job:any)=>job.state==='delivered').map((job:any)=>
  job.results?.find((result:any)=>result.botId===job.groupResponse.botId&&typeof result.messageId==='string'&&
   typeof result.taskRef==='string'&&result.taskRef.length>0));
 if(!receipts.length||receipts.some((receipt:any)=>!receipt))return;
 return {receipts:receipts as {botId:string;messageId:string;taskRef:string}[],
  missing:missing.map((job:any)=>({botId:String(job.groupResponse.botId),code:String(job.reason??'research_unavailable')})) as {botId:string;code:string}[]};
}

/** Reuse completed replies and close a partially delivered research turn once. */
export function reviewPartialResearch(store:TeamStore,now=Date.now()){
 const jobs=store.jobs(),seen=new Set<string>();
 for(const source of jobs){
  if(source.trigger||seen.has(source.roomId))continue;
  seen.add(source.roomId);
  const at=Date.parse(source.createdAt),team=store.settings(source.roomId);
  if(!Number.isFinite(at)||now<at||now-at>86400000||team?.kind!=='group'||team.mode!=='auto'||team.paused||team.quiet||
     !partialResearch(source,jobs))continue;
  const id=closureId(source.id),roles=store.state<TeamRolesState>('team-role-policy:'+source.roomId);
  if(store.job(id)||roles?.status!=='ready'||!roles.coordinatorBotId||store.binding(roles.coordinatorBotId)?.kind!=='xiaok-hosted')continue;
  store.enqueueFollowup({id,roomId:source.roomId,originId:source.originId,trigger:'group-response',
   groupResponse:{sourceJobId:source.id,botId:roles.coordinatorBotId,mode:'discussion',plannedStages:[],
    researchClosure:{roleRevision:roles.revision}}});
 }
}

export function researchClosureSource(store:TeamStore,job:any,roles:TeamRolesState&{stale?:boolean}|null|undefined){
 const reply=job.groupResponse,jobs=store.jobs(job.roomId),team=store.settings(job.roomId);
 const source=typeof reply?.sourceJobId==='string'?store.job(reply.sourceJobId):undefined;
 const results=partialResearch(source,jobs);
 if(!results||source.roomId!==job.roomId||source.originId!==job.originId||
    job.id!==closureId(source.id)||job.trigger!=='group-response'||reply.mode!=='discussion'||
    jobs.find(item=>!item.trigger)?.id!==source.id||team?.mode!=='auto'||team.paused||team.quiet||
    roles?.status!=='ready'||roles.stale||roles.revision!==reply.researchClosure?.roleRevision||
    roles.coordinatorBotId!==reply.botId||store.binding(reply.botId)?.kind!=='xiaok-hosted')
  throw new KTeamError('group_research_closure_scope_changed',409);
 return results;
}

export async function researchClosureReplies(upstream:Upstreams,roomId:string,
 receipts:ReturnType<typeof researchClosureSource>['receipts']){
 return Promise.all(receipts.map(async receipt=>{
  const message=await originalMessage(upstream,roomId,receipt.messageId);
  if(!message||message.roomId!==roomId||message.messageId!==receipt.messageId||message.sender?.kind!=='agent'||
     message.sender.logicalAgentId!==receipt.botId||message.sourceRef?.kind!=='aimp_reply'||
     message.sourceRef.taskRef!==receipt.taskRef||typeof message.text!=='string')
   throw new KTeamError('group_research_closure_scope_changed',409);
  return {botId:receipt.botId,messageId:receipt.messageId,text:message.text.slice(0,6000)};
 }));
}
