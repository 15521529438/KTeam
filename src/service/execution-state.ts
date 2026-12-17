import {join} from 'node:path';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError,fields,record} from '../errors.js';
import {sharedRuntime} from '../runtime/native.js';
import type {TeamStore} from './team-store.js';
import {BotCapabilities} from './bot-capabilities.js';
import {ToolPermissions} from './tool-permissions.js';
import {profile} from './bot-profile.js';

/** Keep settings out of the automatic execution snapshot and never resolve protected credentials. */
async function assistantModelSettings(modelId:string){
 try{
  const core=await sharedRuntime();
  const {value}=new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).readPublic();
  const config=value?core.normalizeConfig(value):{defaultModelId:'',models:{},providers:{}};
  const display=(name:unknown)=>{
   if(typeof name!=='string'||name.length>256||/[\x00-\x1f\x7f]|:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(name))return null;
   const safe=core.redactSecrets(name);
   return safe.redacted||safe.warnings.length?null:name;
  };
  const models=Object.entries(config.models).map(([id,entry]:[string,any])=>{
   const protocol=config.providers[entry.provider]?.protocol;
   return {id:display(id),label:display(entry.label??entry.model),model:display(entry.model),
    protocol:['openai_legacy','openai_responses','anthropic'].includes(protocol)?protocol:null};
  });
  return {readOnly:true,settingsPath:'设置 → 模型设置 → 添加服务商 / 模型',
   defaultModelId:display(config.defaultModelId),assistantModelId:display(modelId),models};
 }catch{throw new KTeamError('model_settings_unavailable',503);}
}

export function executionStateTool(read:()=>ReturnType<typeof executionState>,guard:()=>Promise<void>,
 assistant?:{modelId:string;assertCurrent:()=>Promise<void>}){
 const description='读取本会话当前成员目录、本成员的例行任务状态、有效授权、待批操作及审批位置、失败原因和最新任务证据；无法读取时状态未知，不使用历史结论猜测。';
 return {permission:'safe',definition:{name:'get_execution_state',
  description:description+(assistant?' 查询 KTeam 模型设置、默认模型和小K绑定时用 includeModels=true，无需探测端口或读取配置文件。':''),
  inputSchema:{type:'object',additionalProperties:false,properties:assistant?{includeModels:{type:'boolean'}}:{}},
 },execute:async(value:unknown={})=>{
  const input=record(value);
  fields(input,assistant?['includeModels']:[]);
  if(input.includeModels!==undefined&&typeof input.includeModels!=='boolean')throw new KTeamError('invalid_include_models');
  const request=input.includeModels===true?assistant:undefined;
  await guard();
  await request?.assertCurrent();
  const state=await read();
  const modelSettings=request?await assistantModelSettings(request.modelId):undefined;
  await guard();
  await request?.assertCurrent();
  return JSON.stringify({...state,modelSettings});
 }};
}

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
