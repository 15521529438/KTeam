import type {RoutineSessionScope} from '../protocol/routine-execution.js';
import {discussionToolAllowed} from './discussion-tools.js';
import {MailConnectors} from '../service/mail-connectors.js';
import {runtimeOutputPage} from './runtime-output.js';
import {harnessLocation,harnessMemoryDirectory,acquireHarnessStorage} from './harness-storage.js';
import {createHash} from 'node:crypto';
import {join,sep} from 'node:path';
import {mailTools} from './mail-connector.js';
import {KTeamError} from '../errors.js';
import {canonicalFile,directoryAccessCurrent,insideDirectory,sensitiveFileInvocation,type DirectoryAccess} from '../service/directory-access.js';
import {isSensitiveFilePath} from '../../runtime-core/src/shared/stream-safety/redact.js';

export interface HarnessSessionScope {root:string;botId:string;roomId:string;bindingRevision:number;fingerprint:string;profileRevision:number;managedWorkspace?:boolean;routine?:RoutineSessionScope}
export interface HarnessRuntimeOwner {toolApprovalPort?:any;registry:any;session:any;memoryStore:any;promptSnapshot:any;system:string;persist:()=>Promise<void>;close:()=>Promise<void>;onEvent:(event:any)=>void;runOwned:<T>(work:()=>T)=>T;settleChildren:()=>Promise<any[]>;distill:(text:string)=>Promise<void>;spillDir:string}
const key=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
// One host owner opens each scope once. Runtime history is private model state,
// never a writable Room transcript or an authoritative project/task store.
export async function openHarnessSession(input:{core:any;attachmentFirst?:boolean;concisePrompt?:boolean;discussionOnly?:boolean;toolApprovalPort?:any;toolPolicy?:any;integrations?:any;scope:HarnessSessionScope;cwd:string;defaultWorkspaceRoot?:string;readDirectories?:DirectoryAccess[];adapter:any;model:string;system:string;query?:string;tools:any[];catalog:any;permissions:any;permissionManagerForCwd:any;onPrompt:any;onPromptForCwd:any;bindTool:(tool:any,cwd?:string)=>any;assertCurrent:()=>Promise<void>;onCloseFailure?:()=>void;processOwner?:any;onEvent?:(event:any)=>void}):Promise<HarnessRuntimeOwner>{
 const {core,scope,cwd}=input;
 const {identity,directory}=harnessLocation(scope,cwd);
 const memoryDirectory=harnessMemoryDirectory(scope,cwd,scope.managedWorkspace);
 const releaseSession=acquireHarnessStorage(directory);
 let releaseMemory:(()=>void)|undefined;
 const releaseStorage=()=>{try{releaseMemory?.();}finally{releaseSession();}};
 let platform:any,factory:any,memory:any,session:any,store:any;const connectedMail=new MailConnectors();
 try{
  await input.assertCurrent();
  if(memoryDirectory!==directory)releaseMemory=acquireHarnessStorage(memoryDirectory);
  const privateMemory=join(memoryDirectory,'memory');
  const config=await core.loadConfig(),integration=input.integrations??{memory:{enabled:true,autoCompact:true,retrievalLimit:10},mcp:{},cua:{enabled:false},mail:{}};
  const disabledMcp=new Set((Object.values(integration.mcp) as any[]).filter(server=>server.enabled===false).map(server=>server.name));
  const memoryEnabled=integration.memory.enabled!==false;
  if(!memoryEnabled)memory={search:async()=>[],listRelevant:async()=>[]};
  else try{memory=new core.LayeredMemoryStore(core.resolveLayeredConfig({...config.memory,embedding:integration.memory.embedding??config.memory?.embedding,dbPath:join(memoryDirectory,'memory.sqlite'),compaction:{autoCompact:false}}));}
  catch{memory=new core.FileMemoryStore(privateMemory);}
  // The complete original platform owns MCP/plugin/LSP connections and Worktrees.
  // Team operations stay with the existing authenticated KTeam semantic tools.
  const unavailable=()=>{throw new KTeamError('use_kteam_team_tools');};
  const teamService=new Proxy({},{get:()=>unavailable});
  // A durable approval closes the stdio connection. Preserve only this job's
  // driver snapshots when the same bound member resumes on a new connection.
  const ownerId=input.toolApprovalPort?.ownerId;
  const kteamCuaSession=process.platform==='darwin'&&integration.cua.enabled&&!input.discussionOnly&&typeof ownerId==='string'&&ownerId
   ?'kt-'+key([directory,scope.profileRevision,ownerId]).slice(0,28):undefined;
  platform=await core.withHarnessProcessOwner(input.processOwner,()=>core.createPlatformRuntimeContext({cwd,kteamCuaSession,builtinCommands:[],assertCurrent:input.assertCurrent,privateStateRoots:[scope.root],stateRootDir:join(directory,'platform'),teamService,reminderMode:'local',kteamMcpAllowed:(name:string)=>!input.discussionOnly&&!disabledMcp.has(name)&&(input.toolPolicy?.mcpAllowed(name)??true),kteamDisableLsp:input.discussionOnly||input.toolPolicy&&!input.toolPolicy.opaqueAllowed,kteamMcpServers:(()=>{const servers=core.loadSettingsMcpServers();for(const r of Object.values(integration.mcp) as any[]){const {name,enabled,...config}=r;if(enabled)servers[name]=config;else delete servers[name];}return servers;})(),kteamCuaServer:!input.discussionOnly&&integration.cua.enabled?{type:'stdio',command:integration.cua.command,args:integration.cua.args}:undefined}));
  if(input.toolPolicy?.restricted&&input.toolPolicy.scope.files.mode!=='inherit'){platform.sandboxPolicy=input.toolPolicy.sandbox;platform.sandboxEnforcer=core.createSandboxEnforcer(platform.sandboxPolicy);}
  else if(input.defaultWorkspaceRoot)platform.sandboxPolicy.expandAllowedPaths([input.defaultWorkspaceRoot]);
  await platform.mcpReady;
  await input.assertCurrent();
  await input.catalog.reload();
  store=new core.FileSessionStore(join(directory,'sessions'));
  const sessionId='kteam_'+identity;
  const previous=await store.load(sessionId);
  session=new core.AgentSessionState();
  const restored=previous??{...session.exportSnapshot(),sessionId,cwd,lineage:[sessionId]};
  // Recoveries retain the original occurrence. Never strip access restrictions
  // or pending tool receipts when starting the next one.
  const originId=scope.routine?.originId;
  const nextOccurrence=originId!==undefined&&previous?.routineOriginId!==originId;
  session.restoreSnapshot(nextOccurrence?{...restored,approvalRefs:[],backgroundJobRefs:[],routineOriginId:originId}:restored);
  const pendingBatch=session.getToolBatch();
  if(pendingBatch&&(!input.toolApprovalPort||pendingBatch.ownerId!==input.toolApprovalPort.ownerId)){
   if(pendingBatch.state!=='waiting_approval'){
    if(!input.toolApprovalPort?.retireUnknownBatch||!await input.toolApprovalPort.retireUnknownBatch(pendingBatch))throw new KTeamError('tool_batch_execution_unknown',409);
   }else if(!input.toolApprovalPort?.retireStaleBatch||!await input.toolApprovalPort.retireStaleBatch(pendingBatch))throw new KTeamError('harness_session_busy',409);
   // Checkpointed results have not necessarily reached message history yet.
   const seen=new Set(session.getMessages().flatMap((message:any)=>message.content.filter((block:any)=>block.type==='tool_result').map((block:any)=>block.tool_use_id)));
   const missing:any[]=[];let include=false;
   for(const block of pendingBatch.results){if(block.type==='tool_result')include=!seen.has(block.tool_use_id);if(include)missing.push(block);}
   if(missing.length)session.appendUserToolResults(missing);
   session.repairIncompleteToolCalls();
  }
  if(session.getToolBatch()&&pendingBatch.state!=='waiting_approval')throw new KTeamError('tool_batch_execution_unknown',409);
  session.repairIncompleteToolCalls({preserveToolBatch:!!session.getToolBatch()});
  const promptMemory={search:async()=>{const relevant=input.query?await memory.listRelevant({cwd,query:input.query}):[];const recent=memory.search?await memory.search('',6):await memory.listRelevant({cwd,query:''});return [...new Map([...relevant,...recent].map((r:any)=>[r.id,r])).values()].slice(0,integration.memory.retrievalLimit);},listRelevant:memory.listRelevant.bind(memory)};
  const builder=new core.PromptBuilder({memoryStore:promptMemory,harnessMemoryStore:{listActive:()=>[]}});
  const buildPrompt=async(promptCwd:string,attachmentFirst=false,concisePrompt=false)=>builder.build({attachmentFirst,concisePrompt,channel:'chat',enterpriseId:null,devApp:null,cwd:promptCwd,budget:24000,skills:input.catalog.list(),pluginCommands:platform.pluginRuntime.commandDeclarations,autoContext:await core.loadAutoContext({cwd:promptCwd}),permissionMode:'default'});
  const hasPendingBatch = !!session.getToolBatch();
  const attachmentFirst = input.attachmentFirst === true && !hasPendingBatch;
  const snapshot=await buildPrompt(cwd,attachmentFirst,input.concisePrompt === true && !hasPendingBatch);
  const sideCall=async(prompt:string)=>{await input.assertCurrent();let output='',done=false;for await(const event of core.streamStatelessSideCallProviderConversation({adapter:input.adapter,messages:[{role:'user',content:[{type:'text',text:prompt}]}],tools:[],systemPrompt:'只按本次要求输出数据，不执行工具。',invocationId:'inv_'+key([Date.now(),Math.random()]),options:{signal:input.processOwner?.signal,maxOutputTokens:8192,reasoningMode:'disabled'}})){if(event.type==='text')output+=event.delta;if(event.type==='done')done=true;}await input.assertCurrent();if(!done)throw new KTeamError('model_response_incomplete');return output;};
  if(integration.memory.autoCompact)memory.setLLMFn?.(sideCall);
  const backgroundBefore=new Set(platform.listBackgroundJobs(sessionId).map((j:any)=>j.jobId));
  const hostInstructions="大工具输出保存在本会话私有存储。若结果提示 file://.kteam/spill/...，用 read_runtime_output 按工具调用ID读取，不能读取其他会话。\n"+'\n'+input.system+'\n子 Agent 是本成员在当前会话中的内部工作线程，不能创建群成员、改变项目权限或代表其他 Bot 发言。记忆只属于当前 Bot 与当前群，不跨群读取。';
  const system = snapshot.rendered + '\n' + hostInstructions;
  const promptSnapshot = {...snapshot, rendered:system, segments:[
    ...snapshot.segments,
    {key:'tool_policy',title:'Member instructions',kind:'system_rule',text:hostInstructions,cacheable:false},
  ]};
  let readSandbox;
  const directories=input.readDirectories?.filter(directoryAccessCurrent);
  if(directories?.length&&!input.toolPolicy?.restricted){
   const {allowedPaths,deniedPaths}=platform.sandboxPolicy.getSearchScope();
   readSandbox=core.createSandboxEnforcer(core.createSandboxPolicy({
    pathAllowlist:[...allowedPaths,...directories.map(access=>access.directory)],pathDenylist:[...deniedPaths],network:'deny',
   }),(path:string)=>{
    if(platform.sandboxPolicy.checkPath(path).allowed)return true;
    // The worker asks about each file, including results of recursive searches.
    // Check the original physical root even if a symlink was swapped during startup.
    // Glob traversal and absolute results use '/' even on Windows. Match
    // only the separator spelling, keeping the physical path check exact.
    const nativePath=sep==='\\'?path.replaceAll('/',sep):path;
    const target=canonicalFile(nativePath);
    return !!target&&target===nativePath&&!isSensitiveFilePath(target)&&
     !sensitiveFileInvocation(core,'read',{file_path:target},cwd)&&
     directories.some(access=>insideDirectory(access.directory,target)&&directoryAccessCurrent(access));
   });
  }
  factory=core.createPlatformRegistryFactory({platform,readSandbox,initialModelTools:attachmentFirst?['read_material','tool_search']:undefined,discloseMcpToolsOnDemand:true,disableHooks:input.discussionOnly||input.toolPolicy?.restricted,source:'chat',sessionId,adapter:()=>input.adapter,promptExecutor:sideCall,skillTool:core.createSkillTool(input.catalog,platform.capabilityRegistry),workflowTools:[...input.tools,...mailTools(integration.mail),...await connectedMail.tools(),{permission:'safe',definition:{name:'read_runtime_output',description:'分段读取当前Bot当前会话的大工具输出。toolCallId来自截断提示中的.txt文件名，不含扩展名。不能读取其他会话或任意文件。',inputSchema:{type:'object',additionalProperties:false,required:['toolCallId'],properties:{toolCallId:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,256}$'},offset:{type:'integer',minimum:0},bytes:{type:'integer',minimum:1,maximum:32000}}}},execute:async(args:any)=>{await input.assertCurrent();const page=runtimeOutputPage(join(directory,'spill',sessionId),args.toolCallId,args.offset??0,args.bytes??16000);await input.assertCurrent();return JSON.stringify(page);}}],memoryStore:memoryEnabled?memory:undefined,permissionManager:input.permissions,permissionManagerForCwd:input.permissionManagerForCwd,onPrompt:input.onPrompt,onPromptForCwd:input.onPromptForCwd,assertCurrent:input.assertCurrent,teamTools:[],disableReminders:true,bindTool:input.bindTool,isToolEnabled:(name:string)=>!integration.tools?.disabled?.includes(name)&&(!input.discussionOnly||discussionToolAllowed(name))&&(name!=='search_agent_templates'||(!input.discussionOnly&&(input.toolPolicy?.opaqueAllowed??true))),buildSystemPrompt:async(childCwd:string)=>(await buildPrompt(childCwd)).rendered+'\n'+input.system,onSubAgentEvent:input.onEvent,onMultiAgentEvent:input.onEvent});
  const registry=factory.createRegistry(cwd);
  let persistence=Promise.resolve();
  const persist=()=>{const write=persistence.catch(()=>{}).then(async()=>{
   // Retry only pre-write lock contention. A failed save never authorizes replaying a tool.
   for(const delay of [0,25,75,150,300]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    try{await store.save({...session.exportSnapshot(),model:input.model});const actual=await store.load(sessionId);if(!actual)throw Error('session_snapshot_missing');session.updatePersistenceFacts(actual);return;}
    catch(error){const code=(error as Error)?.message;if(code==='session_save_locked'&&delay!==300)continue;throw new KTeamError('harness_session_persist_failed',503,{causeCode:/^[a-z][a-z0-9_]{0,79}$/.test(code??'')?code:'session_save_failed'});}
   }
  });persistence=write;return write;};
  await persist();
  const joined=new Set<string>();
  const collect=()=>[...factory.listChildren().filter((a:any)=>a.id!=='main').map((a:any)=>({id:a.id,turn:a.turn,state:a.status,active:a.executionActive||a.status==='pending',result:a.lastResult,error:a.error})),...platform.listBackgroundJobs(sessionId).filter((j:any)=>!backgroundBefore.has(j.jobId)).map((j:any)=>({id:j.jobId,state:j.status,active:['queued','running'].includes(j.status),result:j.summary,error:j.errorMessage}))];
  const settleChildren=async()=>{if(!collect().some((r:any)=>!joined.has(key(r))))return [];for(;;){await input.assertCurrent();const rows=collect();if(!rows.some((r:any)=>r.active)){const pending=rows.filter((r:any)=>!joined.has(key(r)));for(const row of pending)joined.add(key(row));return pending;}await new Promise(r=>setTimeout(r,1000));}};
  const distill=async(text:string)=>{await input.assertCurrent();input.processOwner?.signal.throwIfAborted();try{await memory.writeRawMessage?.(sessionId,'assistant',text);}catch{input.onEvent?.({type:'memory_write_deferred'});}if(memoryEnabled&&integration.memory.autoCompact&&memory.compact&&(memory.getStats?.().l0??0)>=5){try{await core.withKTeamRequestKind('distill',()=>memory.compact({requestSource:'scheduler'}));}catch{input.processOwner?.signal.throwIfAborted();await input.assertCurrent();input.onEvent?.({type:'memory_distillation_deferred'});}}input.processOwner?.signal.throwIfAborted();await input.assertCurrent();};
  let closing:Promise<void>|undefined;
  return {toolApprovalPort:input.toolApprovalPort,registry,session,settleChildren,distill,spillDir:join(directory,'spill'),runOwned:<T>(work:()=>T):T=>core.withHarnessProcessOwner(input.processOwner,work),memoryStore:memory,promptSnapshot,system,persist,onEvent:event=>input.onEvent?.(event),close(){return closing??=Promise.resolve().then(async()=>{
   const resourceErrors:unknown[]=[];
   for(const run of [()=>factory.dispose(),()=>factory.waitForDisposedResources(),()=>platform.dispose(),()=>memory.close?.(),()=>connectedMail.close()]){try{await run();}catch(error){resourceErrors.push(error);}}
   let checkpointError:unknown;try{session.repairIncompleteToolCalls({preserveToolBatch:!!session.getToolBatch()});await persist();}catch(error){checkpointError=error;}
   // A checkpoint failure does not mean a process is still running. Always release a fully drained scope.
   if(resourceErrors.length){input.onCloseFailure?.();throw new KTeamError('harness_runtime_close_failed',503);}
   releaseStorage();if(checkpointError)throw checkpointError;
  });}};
 }catch(error){const failures:unknown[]=[];for(const cleanup of [()=>factory?.dispose(),()=>factory?.waitForDisposedResources(),()=>platform?.dispose(),()=>memory?.close?.(),()=>connectedMail.close()]){try{await cleanup();}catch(e){failures.push(e);}}if(failures.length){input.onCloseFailure?.();throw new KTeamError('harness_runtime_close_failed',503);}releaseStorage();throw error;}
}
