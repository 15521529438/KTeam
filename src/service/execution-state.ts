import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import {BotCapabilities} from './bot-capabilities.js';
import {ToolPermissions} from './tool-permissions.js';
import {profile} from './bot-profile.js';

/** One scheduler receipt and its linked recoveries, even outside the recent Room page. */
function occurrenceJobs(store:TeamStore,botId:string,roomId:string,originId:string){
 const run=store.operation(originId);
 if(!run?.jobId||run.roomId!==roomId||run.outcome!=='enqueued'||!run.routineId)throw new KTeamError('routine_scope_changed',409);
 const jobs:any[]=[];
 let jobId=run.jobId;
 while(jobId){
  const job=store.job(jobId),parent=jobs.at(-1);
  if(!job||jobs.length>32||job.roomId!==roomId||job.originId!==originId||job.routine?.botId!==botId||
   job.routine.id!==run.routineId||job.routine.scheduledAt!==run.scheduledAt||
   (parent?job.trigger!=='recovery'||job.recoveryOf!==parent.id:job.trigger!=='routine'))throw new KTeamError('routine_scope_changed',409);
  jobs.push(job);
  jobId=store.operation('work-recovery:'+job.id)?.jobId;
 }
 return jobs.reverse();
}

/** Scoped current facts, not model recollections and not execution authority. */
export async function executionState(upstream:Upstreams,store:TeamStore,botId:string,roomId:string,routineOriginId?:string){
 await new BotCapabilities(upstream,store).scope(botId,roomId);
 const membership=await upstream.membership(roomId),ids=new Set((membership.members as any[]).filter(m=>m.status==='active').map(m=>m.subject?.logicalAgentId)),bots=((await upstream.listBots()).agents as any[]).filter(b=>ids.has(b.id)&&!b.archivedAt),permissions=new ToolPermissions(store).list(),now=Date.now();
 const jobs=routineOriginId===undefined?store.jobs(roomId):occurrenceJobs(store,botId,roomId,routineOriginId);
 const jobIds=routineOriginId===undefined?undefined:new Set(jobs.map(job=>job.id));
 const operations=store.operationsWithPrefix('tool-approval:').filter(op=>jobIds
  ?op.roomId===roomId&&op.botId===botId&&jobIds.has(op.jobId)
  :op.roomId===roomId||op.displayRoomId===roomId||op.sourceRoomId===roomId);
 const routines=store.operationsWithPrefix('routine:').filter(row=>row.roomId===roomId&&row.botId===botId&&!row.deletedAt&&(!jobIds||row.id===jobs[0].routine.id))
  .map(row=>({id:row.id,name:row.name,enabled:row.enabled,schedule:row.schedule,timeZone:row.timeZone,nextAt:row.nextAt??null,reason:row.reason??null}));
 return {observedAt:new Date(now).toISOString(),roomId,routines,settingsRevision:store.settings(roomId)?.revision,workspace:store.state('team-workspace:'+roomId),members:bots.map(bot=>({botId:bot.id,name:bot.name,workspace:profile(bot).workspace,profileRevision:profile(bot).revision,toolScope:profile(bot).toolScope,grants:permissions.filter(p=>p.botId===bot.id).map(p=>({id:p.id,kind:p.kind??'tool',directory:p.directory??p.cwd,operations:p.operations??p.toolName,createdAt:p.createdAt,notice:'授权仍受当前工具限制、路径指向及风险检查约束'}))})),approvals:operations.filter(op=>op.status==='pending'&&op.expiresAt>now).map(op=>({id:op.id,jobId:op.jobId,botId:op.botId,sourceRoomId:op.roomId,approvalRoomId:op.displayRoomId??op.roomId,reason:op.reason,cwd:op.cwd,display:op.display,expiresAt:op.expiresAt})),recent:operations.filter(op=>op.status==='cancelled'||op.status==='denied'||op.status==='pending'&&op.expiresAt<=now).slice(0,10).map(op=>({id:op.id,jobId:op.jobId,status:op.status,reason:op.reason,approvalRoomId:op.displayRoomId??op.roomId})),evidence:jobs.slice(0,20).map(job=>({jobId:job.id,state:job.state,reason:job.reason,scope:job.executionScope,createdAt:job.createdAt,tools:(job.toolTrace??[]).filter((e:any)=>e.state==='completed'||e.code).slice(-12).map((e:any)=>({id:e.id,name:e.name,state:e.state,code:e.code,file:e.file,at:e.completedAt??e.startedAt,evidenceKind:'tool_receipt',notice:'工具返回不等于独立验收通过'}))})),instruction:'只能引用此刻读取到的状态。读取失败表示未知，不能宣称全部无权限。授权卡是平台系统事件；回执送达、写入或文件存在都不等于运行已验证。用户贴出的输出须标注用户提供，需补核来源。'};
}
