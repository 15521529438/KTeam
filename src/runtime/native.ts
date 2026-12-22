import {unexecutedModelToolOutput} from '../protocol/model-tool-output.js';
import {HARNESS_PERMISSION_POLICY_VERSION} from '../service/terminal-permissions.js';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {calendarWindow} from './calendar.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {HarnessRuntimeOwner} from './harness-session.js';

const requestBudget=new AsyncLocalStorage<{origin:string;mode?:'shadow'|'enforce';before:(witness?:any)=>void|Promise<void>}>();
let accountingCore:any;
const nativeFetch=globalThis.fetch;
globalThis.fetch=async(input,init)=>{
 const url=typeof input==='string'||input instanceof URL?new URL(input):new URL(input.url);
 const budget=requestBudget.getStore();if(budget&&url.origin===budget.origin&&(budget.mode==='shadow'||!accountingCore?.withKTeamRequestScope))await budget.before();
 return nativeFetch(input,init);
};

const entry=process.env.KTEAM_RUNTIME_ENTRY??resolve('build/shared/kteam-runtime.mjs');
let artifactRevision:Promise<string>|undefined;
// Durable approvals must also notice changes to the owned wrapper permission policy.
export const runtimeArtifactRevision=()=>artifactRevision??=readFile(entry).then(bytes=>createHash('sha256').update(bytes).update('\0'+HARNESS_PERMISSION_POLICY_VERSION).digest('hex'));
let loaded:Promise<any>|undefined;
export const sharedRuntime=()=>loaded??=import(pathToFileURL(entry).href);
const finalAnswerInstruction='本轮工具执行已到轮次上限。现在直接向用户交付一份独立完整的答复，只依据已完成的工具结果和已核对的事实。列出已有报告或文件的实际位置，明确哪些部分已完成、哪些尚待核实。不要声称未执行的工作已完成，不要再请求或模拟工具调用。';
const finalAnswerRecovery={
 progressReminder:(remaining:number)=>`本轮最多还可用 ${remaining} 轮工具。核对原始交付条件和剩余工作。已有足够证据就停止探索，优先完成授权范围内的交付和验证。不要重做已完成或结果不明的操作。`,
 instruction:'上一份总结含有未执行的工具请求。请只用普通文字报告已有回执、未完成事项和验证缺口，省略工具标记和参数。',
 errorForText:(text:string)=>unexecutedModelToolOutput(text)
  ?new KTeamError('model_response_protocol_invalid',502,{causeCode:'final_answer_tool_markup'}):undefined,
};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export async function modelCatalog(){
 const core=await sharedRuntime(),config=await core.loadConfig();accountingCore=core;
 return {defaultModelId:config.defaultModelId,models:Object.entries(config.models).map(([id,model]:[string,any])=>({id,label:model.label??model.model??id,model:model.model,provider:model.provider,configured:true}))};
}
export async function modelIdentity(modelId:string){
 return (await loadModelContext(modelId)).identity;
}
// Use one configuration generation for the member and its optional routes.
// This snapshot stays in the host and must never be cached across admission checks.
export async function loadModelContext(modelId:string){
 const core=await sharedRuntime(),config=await core.loadConfig();accountingCore=core;
 const model=config.models[modelId];if(!model)throw new KTeamError('model_binding_not_found');
 const frozen={...config,providers:{...config.providers},defaultModelId:modelId};
 // SDK clients require a constructor key even for unauthenticated loopback services.
 // Keep this non-secret marker in the adapter snapshot, never in config or the vault.
 const provider=config.providers[model.provider];
 if(provider&&!provider.apiKey&&provider.baseUrl){const url=new URL(provider.baseUrl);if(['http:','https:'].includes(url.protocol)&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))frozen.providers[model.provider]={...provider,apiKey:'kteam-local-unauthenticated'};}
 const adapter=core.createAdapter(frozen);
 const binding=core.resolveRuntimeModelBinding(frozen);
 const identity={core,adapter,origin:new URL(binding.baseUrl).origin,model:adapter.getModelName(),fingerprint:hash({modelId,providerId:binding.providerId,protocol:binding.protocol,baseUrl:binding.baseUrl,wireModel:binding.wireModel,runtimeOptions:binding.runtimeOptions})};
 return {identity,config};
}
async function nativeTurnOwned(input:{onToolAdmission?:()=>void;modelId:string;fingerprint?:string;system:string;prompt:string;images?:any[];voiceVision?:'summary'|'answer'|'selection'|'plan';signal:AbortSignal;onText?:(text:string)=>void;onRequest?:(witness?:any)=>void|Promise<void>;requestAccountingMode?:'shadow'|'enforce';onRequestWitness?:(witness:any)=>void|Promise<void>;requestKind?:'chat'|'routing'|'distill';tools?:any[];maxIterations?:number;finalAnswerOnLimit?:boolean;disallowToolCalls?:boolean;takePendingInput?:()=>string|undefined;onInputReady?:()=>void|Promise<void>;onInputCheckpoint?:(messages:any[])=>boolean;onInputClosed?:(ok:boolean)=>void;contextRecovery?:()=>Promise<string>;prepareRuntime?:(adapter:any,model:string,system:string,tools:any[])=>Promise<HarnessRuntimeOwner>;registryOptions?:{permissionManager:any;onPrompt?:(name:string,input:Record<string,unknown>,meta?:any)=>Promise<boolean|{approved:true;assertCurrent:()=>void;prepareInput:(input:Record<string,unknown>)=>Record<string,unknown>}>}}):Promise<{text:string;usage:{inputTokens:number;outputTokens:number};usageReported?:boolean;model:any;fingerprint:string}>{
 // Isolated summaries and first-step candidate selection need no calendar.
 // A read-only answer still needs time context.
 const observing=input.voiceVision==='summary',answering=input.voiceVision==='answer',selecting=input.voiceVision==='selection',planning=input.voiceVision==='plan';
 if((observing||answering||selecting||planning)&&(input.requestKind!=='routing'||input.tools?.length!==0||input.disallowToolCalls!==true||
  input.maxIterations!==1||input.images?.length!==1||input.images[0]?.type!=='image'||
  !input.fingerprint||!input.onRequest||input.requestAccountingMode==='shadow'||input.prepareRuntime||
  input.registryOptions||input.takePendingInput||input.contextRecovery||input.finalAnswerOnLimit))
  throw new KTeamError('assist_invalid',400);
 if((selecting||planning)&&(input.onInputReady||input.onInputCheckpoint||input.onInputClosed||input.onText||input.onToolAdmission))
  throw new KTeamError('assist_invalid',400);
 const {core,adapter,model,fingerprint,origin}=await modelIdentity(input.modelId);
 if(input.fingerprint&&input.fingerprint!==fingerprint)throw new KTeamError('model_binding_changed',409);
 const tools=input.tools??[];
 const owner=await input.prepareRuntime?.(adapter,model,input.system,tools);
 // Empty registries must also omit the platform's automatically added tool_search.
 // Advertising it made tool-free routing consume its sole iteration on a rejected call.
 const registry=owner?.registry??new core.ToolRegistry({autoMode:true,...input.registryOptions,...(!tools.length?{nativeReadonlyOnly:true}:{})},tools);if(!owner)registry.setAllowedTools(tools.flatMap((tool:any)=>[tool.definition.name,...(tool.companionTools??[]).map((child:any)=>child.definition.name)]).concat(tools.length?['tool_search']:[]));
 let text='',usage={inputTokens:0,outputTokens:0},failure:Error|undefined,completed=false,usageReported:boolean|undefined,suspended:string|undefined;
 const invocationUsage=new Map<string,{inputTokens:number;outputTokens:number}>();
 const observeUsage=(event:any)=>{
  // Keep estimates available to older callers, but never mark a mixed turn as fully reported.
  // Context compaction updates session occupancy without a provider event.
  if(event.providerUsage)usageReported=usageReported!==false&&event.providerUsage.estimated!==true;
  if(event.providerUsage&&event.providerInvocationId){const prior=invocationUsage.get(event.providerInvocationId)??{inputTokens:0,outputTokens:0};invocationUsage.set(event.providerInvocationId,{inputTokens:Math.max(prior.inputTokens,event.providerUsage.inputTokens??0),outputTokens:Math.max(prior.outputTokens,event.providerUsage.outputTokens??0)});usage=[...invocationUsage.values()].reduce((sum,next)=>({inputTokens:sum.inputTokens+next.inputTokens,outputTokens:sum.outputTokens+next.outputTokens}),{inputTokens:0,outputTokens:0});}else if(!invocationUsage.size)usage={inputTokens:Math.max(0,event.usage.inputTokens??0),outputTokens:Math.max(0,event.usage.outputTokens??0)};};
 const budgetAbort=new AbortController();let budgetFailure:unknown;
 const admit=async(witness?:any)=>{
  budgetAbort.signal.throwIfAborted();
  try{await input.onRequest?.(witness);}
  catch(error){budgetFailure=error;budgetAbort.abort(error);throw error;}
 };
 const signal=AbortSignal.any([input.signal,budgetAbort.signal]);
 const calendar=observing||selecting?undefined:calendarWindow();
 // A single-frame answer has no scheduling or task-management tools.
 // Keep its stable policy prefix and put the compact local clock last.
 const time=answering&&calendar?
  `当前主机时间 ${new Date().toISOString().slice(0,19)}Z，${calendar.timeZone} ${calendar.today} ${calendar.weekday}，本周 ${calendar.weekStart} 至 ${calendar.weekEnd}。`:
  calendar?`当前主机时间：${new Date().toISOString()}。用户时区：${calendar.timeZone}。今天是${calendar.today}（${calendar.weekday}）。本周明确为${calendar.weekStart}至${calendar.weekEnd}，上周为${calendar.lastWeekStart}至${calendar.lastWeekEnd}。自然周为周一至周日，周日仍属于本周。用户说本周即使用上述本周日期，不自行改成上周，也不要求用户二选一。`:'';
 const systemPrompt = observing||selecting ? input.system : answering ? input.system+'\n'+time : owner ? owner.system + '\n' + time : time + '\n' + input.system;
 const snapshot = owner?.promptSnapshot;
 const promptSnapshot = snapshot && {...snapshot,rendered:systemPrompt,segments:[
  ...snapshot.segments,{key:'dynamic_context',title:'Host clock',kind:'background_context',text:time,cacheable:false},
 ]};
 const runtime=new core.AgentRuntime({...(observing||answering||selecting||planning?{reasoningMode:'disabled'}:{}),...(answering||selecting||planning?{responseFormat:'json_object'}:{}),toolApprovalPort:owner?.toolApprovalPort,adapter,registry,session:owner?.session??new core.AgentSessionState(),controller:new core.AgentRunController(),systemPrompt,promptSnapshot,memoryStore:owner?.memoryStore,takePendingInput:input.takePendingInput,contextRecovery:input.contextRecovery,checkpoint:owner?async()=>{await owner.persist();if(input.onInputCheckpoint?.(owner.session.getMessages())){text='';input.onText?.('');}}:undefined,spillDir:owner?.spillDir,maxIterations:input.maxIterations??3,...(input.finalAnswerOnLimit?{finalAnswerInstruction,finalAnswerRecovery}:{})});
 try{
  await input.onInputReady?.();
  await requestBudget.run({origin,mode:input.requestAccountingMode??'enforce',before:admit},()=>owner?owner.runOwned(()=>run()):run());
  async function run(){return runtime.run(input.images?.length?[{type:'text',text:input.prompt},...input.images]:input.prompt,(event:any)=>{
   if(input.disallowToolCalls&&event.type==='tool_started')throw new KTeamError('routine_readonly_tool_refused',403);
   if(event.type==='tool_started')input.onToolAdmission?.();
   if(owner&&!['assistant_text','execution_progress'].includes(event.type))owner.onEvent({...event,...(event.error?{error:{name:event.error.name,message:core.redactSecrets(String(event.error.message??event.error)).text.slice(0,1000)}}:{})});
   if(event.type==='final_answer_started'){text='';input.onText?.('');}
   if(event.type==='assistant_text'){text+=event.delta;input.onText?.(unexecutedModelToolOutput(text)?'':text);}
   if(event.type==='usage_updated')observeUsage(event);
   if(event.type==='run_failed')failure=event.error;
   if(event.type==='run_suspended')suspended=event.approvalId;
   if(event.type==='run_completed')completed=true;
   if(event.type==='max_iterations_reached')failure=new KTeamError('iteration_budget_exhausted');
  },signal);}
  if(owner&&!suspended&&!failure&&!signal.aborted){for(let join=0;;join++){const children=await owner.settleChildren();if(!children.length)break;if(join>=3)throw new KTeamError('subagent_join_budget_exhausted');completed=false;await requestBudget.run({origin,mode:input.requestAccountingMode??'enforce',before:admit},()=>owner.runOwned(()=>runtime.run(JSON.stringify({kind:'settled_child_work',instruction:'子任务已返回。核对实际结果并完成原任务；失败不是完成，不要只汇报委派。',children}),(event:any)=>{owner.onEvent({...event,...(event.error?{error:{name:event.error.name,message:core.redactSecrets(String(event.error.message??event.error)).text.slice(0,1000)}}:{})});if(event.type==='final_answer_started'){text='';input.onText?.('');}if(event.type==='assistant_text'){text+=event.delta;input.onText?.(unexecutedModelToolOutput(text)?'':text);}if(event.type==='usage_updated')observeUsage(event);if(event.type==='run_failed')failure=event.error;if(event.type==='run_suspended')suspended=event.approvalId;if(event.type==='max_iterations_reached')failure=new KTeamError('iteration_budget_exhausted');if(event.type==='run_completed')completed=true;},signal)));if(failure||signal.aborted||suspended)break;}}
  if(budgetFailure)throw budgetFailure;
  signal.throwIfAborted();
  if(suspended)throw new KTeamError('work_waiting_for_approval',409);
  if(failure)throw failure;
  if(!text.trim()||!completed)throw new KTeamError('model_response_incomplete');
  if(unexecutedModelToolOutput(text)){failure=new KTeamError('model_response_protocol_invalid',502);throw failure;}
  if(owner)await requestBudget.run({origin,mode:input.requestAccountingMode??'enforce',before:async witness=>{await input.onRequest?.(witness);}},()=>owner.distill(text));
  signal.throwIfAborted();
  return {text,usage,usageReported:usageReported===true,model,fingerprint};
 }catch(error){if(budgetFailure)throw budgetFailure;if(owner?.session.getToolBatch()&&!suspended)throw new KTeamError('tool_batch_execution_unknown',503);throw error;}
 finally{try{input.onInputClosed?.((!!suspended||completed)&&!failure&&!signal.aborted&&!budgetFailure);}finally{if(owner)await owner.close();else registry.dispose();}}
}

export async function nativeTurn(input:Parameters<typeof nativeTurnOwned>[0]):ReturnType<typeof nativeTurnOwned>{
 const core=await sharedRuntime();accountingCore=core;
 return core.withKTeamRequestScope({kind:input.requestKind??'chat',observe:async(witness:any)=>{
  await input.onRequestWitness?.(witness);
  if(input.requestAccountingMode==='shadow'||witness.phase!=='reserved'||['embedding','tool-web','observation'].includes(witness.kind))return;
  // A local refusal must stop the active stream before the SDK treats it as a transport failure.
  const admit=requestBudget.getStore()?.before??input.onRequest;
  await admit?.(witness);
 }},()=>nativeTurnOwned(input));
}
