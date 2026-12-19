import{processGroup,processBirth,ownedByCurrentUser}from'../runtime/platform-process.js';
import{randomBytes,createHash}from'node:crypto';import{mkdirSync,mkdtempSync,writeFileSync,lstatSync,realpathSync,rmSync,openSync,closeSync,fstatSync,ftruncateSync,fsyncSync,renameSync,constants}from'node:fs';import{join,resolve,sep}from'node:path';import{homedir,hostname}from'node:os';
import{TeamStore,type Binding}from'./team-store.js';import{TeamCoordinator}from'./coordination.js';import{AgentLinks}from'./agent-links.js';import{Upstreams}from'../adapters/upstream.js';import{KTeamError,fields,record,text}from'../errors.js';
import{LOCAL_AGENTS,type LocalAgentId,type LocalInstallation,isLocalAgent,inspectLocalAgent,localAgentExecutable,nativeEnvironment,localArgs,localStdin,parseNativeOutput,grokRoutineToolset}from'../runtime/local-agents.js';import{calendarWindow}from'../runtime/calendar.js';
import{runLocal}from'../runtime/local-process.js';
import {configuredWorkspace,effectiveWorkspace} from './kteam-space.js';
import {codexModelSettings} from './codex-model-settings.js';
import {codexTaskArgs,codexWriteDenied} from '../runtime/codex-task-policy.js';
import {assertCodexBinding,currentCodexWriteRoot,directoryContains,type CodexDispatch} from './codex-write-grants.js';
import {codexWorkspaceDirectory,inspectCodexWorkspace} from './codex-workspace.js';
import {assertDirectCodexSpace,directCodexSpace} from './codex-space-write.js';
type CodexSettings=ReturnType<typeof codexModelSettings>;
type NativeBinding=Pick<Binding,'botId'|'modelId'|'fingerprint'|'revision'>;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function sameInstallationEntry(previous:LocalInstallation,current:LocalInstallation){
 return previous.id===current.id&&previous.path===current.path&&
  (!['codex','antigravity','codebuddy'].includes(previous.id)||!previous.target||previous.target===current.target);
}
// Migration eligibility is deliberately separate from the exact identity
// checks around one probe or one running command.
function canRefresh(previous:LocalInstallation,current:LocalInstallation){
 if(!current.signed)return !previous.signed&&sameInstallationEntry(previous,current)&&
  (current.id!=='codex'||!previous.entryHash||previous.entryHash===current.entryHash);
 if(previous.id!=='codex'||current.id!=='codex')return false;
 const parts=(version:string)=>/^codex-cli (\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
 const before=parts(previous.version),after=parts(current.version);
 if(!before||!after)return false;
 for(let i=0;i<3;i++)if(before[i]!==after[i])return after[i]!>before[i]!;
 return true;
}
function bindingKey(binding:NativeBinding){
 return hash([binding.botId,binding.revision,binding.fingerprint]);
}
export class LocalAgents{
 private memberProbes=new Map<string,Promise<void>>();
 private scopedCodex= new Map<AbortController,{botId:string;completion:Promise<unknown>}>();
 private changingCodexGrants=new Set<string>();
 private inspections=new Map<string,{at:number;promise:Promise<LocalInstallation>}>();private probing=new Map<string,Promise<void>>();private controllers=new Set<AbortController>();private closed=false;private entering=new Set<Promise<unknown>>();private inspecting=new Set<Promise<unknown>>();
 constructor(private root:string,private store:TeamStore,private upstream:Upstreams,private inspect:typeof inspectLocalAgent=inspectLocalAgent,private run:typeof runLocal=runLocal){}
 private current(){if(this.closed)throw new KTeamError('host_closing',503);}
 private track<T>(promise:Promise<T>){this.entering.add(promise);return promise.finally(()=>this.entering.delete(promise));}
 private previousInstallation(binding:NativeBinding){
  const suffix=bindingKey(binding),codex=binding.modelId==='local-agent:codex';
  const prior=this.store.state<LocalInstallation>('native-bound-installation:'+suffix)
   ??(codex?this.store.state<LocalInstallation>('native-codex-binding:'+suffix):undefined)
   ??this.store.state<LocalInstallation>('native-installation:'+binding.fingerprint)
   ??(codex?this.store.state<LocalInstallation>('native-codex-installation:'+binding.fingerprint):undefined);
  return prior&&binding.modelId==='local-agent:'+prior.id?prior:null;
 }
 private async installation(id:LocalAgentId,fresh=false,scope?:readonly LocalInstallation[],manual=false){
  this.current();
  // A catalog result (or another member's custom launcher) must never authorize a bound execution.
  const scoped=id==='codex'&&process.platform==='darwin'&&scope!==undefined;
  if(scoped)this.inspections.delete(id);
  let cache=this.inspections.get(id);
  if(fresh||!cache||Date.now()-cache.at>3000){
   let trusted=scope;
   if(id==='codex'&&process.platform==='darwin'&&!scoped){
    const bindings=this.store.bindingsForModel('local-agent:codex');
    const probe=this.probeView(id);
    const known=probe.state==='ready'?this.store.state<LocalInstallation>('native-installation:'+probe.fingerprint):null;
    trusted=bindings.length?bindings.flatMap(b=>this.previousInstallation(b)??[]):known?[known]:manual?undefined:[];
   }
   const controller=new AbortController();this.controllers.add(controller);
   const promise=this.inspect(id,controller.signal,trusted).then(value=>{
    this.current();
    // The advertised hostname can change on the same Mac. Only a persisted
    // installation scope is stable enough to compare across restarts.
    return value.signed?{...value,installationScope:hash(this.store.installationId())}:value;
   })
    .finally(()=>{this.controllers.delete(controller);this.inspecting.delete(promise);});
   this.inspecting.add(promise);cache={at:Date.now(),promise};if(!scoped)this.inspections.set(id,cache);
  }
  return cache.promise;
 }
 private async runAgent(installed:LocalInstallation,prompt:string,owned:string,options:Parameters<typeof localArgs>[2],input:Parameters<typeof runLocal>[2],codexArgs?:string[]){
  if(installed.id!=='grok'&&installed.id!=='muse')return this.run(localAgentExecutable(installed),codexArgs??localArgs(installed.id,prompt,options),
   {...input,stdin:localStdin(installed.id,prompt)});
  const promptFile=join(owned,'prompt-'+randomBytes(16).toString('hex')+'.txt');
  try{
   privateFile(promptFile,prompt);
   if(options?.publicSearch){
    const isolated=mkdtempSync(join(owned,'grok-routine-')),toolset=grokRoutineToolset();
    const authPath=join(input.env.GROK_HOME??join(homedir(),'.grok'),'auth.json');
    try{
     const result=await this.run(localAgentExecutable(installed),localArgs(installed.id,prompt,{...options,promptFile}),{
      ...input,cwd:isolated,
      env:{
       ...input.env,GROK_HOME:join(isolated,'home'),GROK_AUTH_PATH:authPath,GROK_WORKFLOWS:'0',
       GROK_CLAUDE_AGENTS_ENABLED:'0',GROK_CLAUDE_HOOKS_ENABLED:'0',GROK_CLAUDE_MCPS_ENABLED:'0',
       GROK_CLAUDE_RULES_ENABLED:'0',GROK_CLAUDE_SKILLS_ENABLED:'0',
       GROK_CURSOR_AGENTS_ENABLED:'0',GROK_CURSOR_HOOKS_ENABLED:'0',GROK_CURSOR_MCPS_ENABLED:'0',
       GROK_CURSOR_RULES_ENABLED:'0',GROK_CURSOR_SKILLS_ENABLED:'0',
      },
      onLine:line=>{toolset.onLine(line);input.onLine?.(line);},
     });
     if(result.code===0)toolset.assertObserved();
     return result;
    }finally{rmSync(isolated,{recursive:true,force:true});}
   }
   return await this.run(localAgentExecutable(installed),localArgs(installed.id,prompt,{...options,promptFile}),input);
  }finally{rmSync(promptFile,{force:true});}
 }
 async catalog(){const agents=await Promise.all(LOCAL_AGENTS.map(async spec=>{try{const installed=await this.installation(spec.id),probe=this.probeView(spec.id);return {id:installed.id,label:installed.label,path:installed.path,version:installed.version,fingerprint:installed.fingerprint,machine:installed.machine,known:true,detected:true,state:probe?.fingerprint===installed.fingerprint?probe.state:'unchecked',reason:probe?.fingerprint===installed.fingerprint?probe.reason:undefined,verifiedAt:probe?.fingerprint===installed.fingerprint&&probe.state==='ready'?probe.verifiedAt:undefined};}catch(e){return {id:spec.id,label:spec.label,known:true,detected:!(e instanceof KTeamError&&e.code==='native_not_installed'),state:'unavailable',reason:e instanceof KTeamError?e.code:'native_version_failed',machine:hostname()};}}));return {ok:true,machine:hostname(),agents};}
 probeView(id:LocalAgentId){if(!isLocalAgent(id))throw new KTeamError('native_unknown_agent');const stored=this.store.state<any>('native-probe:'+id);return stored?.state==='running'&&!this.probing.has(id)?{...stored,state:'interrupted',reason:'native_probe_interrupted'}:stored??{driver:id,state:'unchecked'};}
 startProbe(value:unknown){return this.track(this.startProbeBody(value));}
 private async verifyGeneration(installed:LocalInstallation,id:string,settings?:CodexSettings,guard?:()=>void,signal?:AbortSignal){
  const driver=installed.id,controller=new AbortController(),cwd=join(this.root,'native-probes',id);
  this.current();this.controllers.add(controller);
  try{
   signal?.throwIfAborted();guard?.();
   mkdirSync(cwd,{recursive:true,mode:0o700});
   const nonce='KTEAM_READY_'+randomBytes(12).toString('hex');
   const prompt='Reply with exactly '+nonce+'. Do not use tools, read other files, or change anything.',env=nativeEnvironment(driver);
   const result=await this.runAgent(installed,prompt,cwd,{probe:true,readonly:true},
    {cwd,env,signal:signal?AbortSignal.any([signal,controller.signal]):controller.signal,timeoutMs:90000,
     onSpawn:()=>{signal?.throwIfAborted();guard?.();localAgentExecutable(installed);}},
    driver==='codex'?codexTaskArgs(cwd,prompt,env,undefined,settings):undefined);
   const output=parseNativeOutput(driver,result);
   if(output.text.trim()!==nonce||output.toolCalls?.length)throw new KTeamError('native_probe_response_invalid',502);
   const current=await this.installation(driver,true,[installed]);
   if(!sameInstallationEntry(installed,current))throw new KTeamError('native_installation_changed',409);
   if(current.fingerprint!==installed.fingerprint)throw new KTeamError('native_installation_refresh_required',409);
   this.current();
  }finally{this.controllers.delete(controller);rmSync(cwd,{recursive:true,force:true});}
 }
 private assertMemberCurrent(binding:NativeBinding,settings:CodexSettings){
  this.current();
  const current=assertCodexBinding(this.store,binding.botId);
  if(current.revision!==binding.revision||current.fingerprint!==binding.fingerprint||
     codexModelSettings(this.store,binding.botId).revision!==settings.revision)throw new KTeamError('codex_model_changed',409);
 }
 private async verifyMember(binding:NativeBinding,settings:CodexSettings,installed:LocalInstallation,force:boolean,signal?:AbortSignal){
  this.assertMemberCurrent(binding,settings);
  const key='native-codex-model-probe:'+binding.botId;
  const fingerprint=hash([binding.botId,binding.revision,binding.fingerprint,installed.fingerprint,settings]);
  let task=this.memberProbes.get(fingerprint);
  if(!task){
   if(!force&&this.store.state(key)===fingerprint)return;
   // A member override cannot certify the CLI default or a different member.
   this.store.setState(key,null);
   task=this.verifyGeneration(installed,'probe-'+randomBytes(12).toString('hex'),settings,
    ()=>this.assertMemberCurrent(binding,settings),signal).then(()=>{
    signal?.throwIfAborted();
    this.assertMemberCurrent(binding,settings);
    this.store.setState(key,fingerprint);
   }).finally(()=>this.memberProbes.delete(fingerprint));
   this.memberProbes.set(fingerprint,task);
  }
  await task;
  this.assertMemberCurrent(binding,settings);
 }
 private async startProbeBody(value:unknown,expectedEntry?:LocalInstallation){
  const input=record(value);
  if(input.driver==='codex'&&Object.hasOwn(input,'botId')){
   fields(input,['driver','botId','expectedRevision','bindingRevision']);
   const botId=text(input.botId,'bot_id'),binding=assertCodexBinding(this.store,botId),settings=codexModelSettings(this.store,botId);
   if(input.bindingRevision!==binding.revision||input.expectedRevision!==settings.revision)throw new KTeamError('codex_model_changed',409);
   await this.boundInstallation(binding,true,settings,true);
   return {driver:'codex',state:'ready'};
  }
  fields(input,['driver']);if(!isLocalAgent(input.driver))throw new KTeamError('native_unknown_agent');const driver=input.driver;
  if(this.closed)throw new KTeamError('host_closing',503);if(this.probing.has(driver))return this.probeView(driver);
  const installed=await this.installation(driver,true,expectedEntry?[expectedEntry]:undefined,!expectedEntry);this.current();
  if(expectedEntry&&(!sameInstallationEntry(expectedEntry,installed)||
   expectedEntry.signed&&expectedEntry.fingerprint!==installed.fingerprint))throw new KTeamError('native_installation_changed',409);
  if(this.probing.has(driver))return this.probeView(driver);const previous=this.probeView(driver);if(previous.state==='ready'&&previous.fingerprint===installed.fingerprint)return previous;
  const id='probe-'+randomBytes(12).toString('hex'),key='native-probe:'+driver;
  const probe={id,driver,fingerprint:installed.fingerprint,version:installed.version};
  this.store.setState(key,{...probe,state:'running',startedAt:Date.now()});
  const task=this.verifyGeneration(installed,id).then(()=>{
   this.current();
   this.store.setState(key,{...probe,state:'ready',verifiedAt:Date.now()});
   this.store.setState('native-installation:'+installed.fingerprint,installed);
  }).catch(e=>{
   if(!this.closed)this.store.setState(key,{...probe,state:'failed',reason:e instanceof KTeamError?e.code:'native_probe_failed'});
  }).finally(()=>this.probing.delete(driver));
  this.probing.set(driver,task);return this.probeView(driver);
 }
 async identity(modelId:string,fresh=false){const driver=modelId.slice('local-agent:'.length);if(!isLocalAgent(driver))throw new KTeamError('native_unknown_agent');const installed=await this.installation(driver,fresh),probe=this.probeView(driver);if(probe.fingerprint&&probe.fingerprint!==installed.fingerprint)throw new KTeamError('native_installation_changed',409);if(probe.state!=='ready')throw new KTeamError(probe.reason??'native_probe_required',409);return {model:installed.label+' · 本机 Agent',fingerprint:installed.fingerprint,native:{driver:installed.id,path:installed.path}};}
 async boundIdentity(binding:Pick<Binding,'botId'|'modelId'|'fingerprint'|'revision'>){
  const installed=await this.boundInstallation(binding,false);
  return {model:installed.label+' · 本机 Agent',fingerprint:binding.fingerprint,native:{driver:installed.id,path:installed.path}};
 }
 private async boundInstallation(binding:NativeBinding,forExecution:boolean,settings?:CodexSettings,force=false,signal?:AbortSignal):Promise<LocalInstallation>{
  const driver=binding.modelId.slice('local-agent:'.length);
  if(!isLocalAgent(driver))throw new KTeamError('native_unknown_agent');

  const key='native-bound-installation:'+bindingKey(binding);
  const baseline='native-installation:'+binding.fingerprint;
  let previous=this.previousInstallation(binding);
  const installed=await this.installation(driver,forExecution,previous?[previous]:[]);
  signal?.throwIfAborted();
  // Old hosts fingerprinted only the launcher. Recover a missing snapshot
  // only if the complete original fingerprint is reproducible.
  if(!previous&&installed.signed&&installed.legacyFingerprint===binding.fingerprint)
   previous={...installed,fingerprint:binding.fingerprint};
  if(!previous){
   if(installed.fingerprint!==binding.fingerprint)throw new KTeamError('native_installation_changed',409);
   this.store.setState(baseline,installed);
  }
  if(previous?.installationScope&&previous.installationScope!==installed.installationScope)
   throw new KTeamError('native_installation_changed',409);
  const changed=previous&&previous.fingerprint!==installed.fingerprint;
  if(previous&&!(changed?canRefresh(previous,installed):sameInstallationEntry(previous,installed)))throw new KTeamError('native_installation_changed',409);
  if(!forExecution)return installed;
  // A signed upgrade or model override needs per-member proof. It never
  // certifies the installation for new members or changes existing grants.
  if(settings&&(force||settings.revision>0||(installed.signed&&(changed||this.store.state(key))))){
   await this.verifyMember(binding,settings,installed,force,signal);
   signal?.throwIfAborted();
   this.assertMemberCurrent(binding,settings);
   if(previous&&changed){
    localAgentExecutable(installed);
    const latest=this.previousInstallation(binding);
    if((latest?.fingerprint??binding.fingerprint)!==previous.fingerprint&&latest?.fingerprint!==installed.fingerprint)
     throw new KTeamError('native_installation_refresh_required',409);
    this.store.setState(key,installed);
   }
   return installed;
  }
  if(!previous||previous.fingerprint===installed.fingerprint)return installed;
  // Only the read-only generation probe may be repeated, before dispatching the requested work.
  for(let attempt=0;attempt<2;attempt++){
   await this.startProbeBody({driver},installed);
   await this.probing.get(driver);
   const probe=this.probeView(driver),current=await this.installation(driver,true,[installed]);
   if(!sameInstallationEntry(installed,current)||!canRefresh(previous,current)||probe.reason==='native_installation_changed')throw new KTeamError('native_installation_changed',409);
   if(probe.fingerprint!==current.fingerprint||probe.reason==='native_installation_refresh_required')continue;
   if(probe.state!=='ready')throw new KTeamError(probe.reason??'native_probe_required',409);
   if(settings)this.assertMemberCurrent(binding,settings);
   const latest=this.store.state<LocalInstallation>(key);
   if(latest&&latest.fingerprint!==previous.fingerprint&&latest.fingerprint!==current.fingerprint)throw new KTeamError('native_installation_refresh_required',409);
   this.store.setState(key,current);
   return current;
  }
  throw new KTeamError('native_installation_refresh_required',409);
 }
 rememberBoundInstallations(){
  return this.track(Promise.allSettled(LOCAL_AGENTS.map(async ({id})=>{
   const bindings=this.store.bindingsForModel('local-agent:'+id);
   if(!bindings.length)return;
   const installed=await this.installation(id,true);
   if(bindings.some(binding=>binding.fingerprint===installed.fingerprint))this.store.setState('native-installation:'+installed.fingerprint,installed);
  })).then(()=>{}));
 }
 async bind(value:unknown,links:AgentLinks){const input=record(value);fields(input,['botId','driver','expectedFingerprint']);const botId=text(input.botId,'bot_id');if(!isLocalAgent(input.driver))throw new KTeamError('native_unknown_agent');if(!this.store.binding(botId)&&!this.store.state('external-bot:'+botId))throw new KTeamError('bot_not_managed',403);const modelId='local-agent:'+input.driver,identity=await this.identity(modelId,true);if(identity.fingerprint!==input.expectedFingerprint)throw new KTeamError('native_installation_changed',409);const bot=((await this.upstream.listBots()).agents as any[]).find(b=>b.id===botId&&!b.archivedAt);if(!bot)throw new KTeamError('agent_not_found',404);
  const old=links.forBot(botId);if(old&&old.status!=='revoked'){const result=await links.revoke(old.id);if(result.status!=='revoked')throw new KTeamError('agent_revocation_pending',409);}const latest=await this.identity(modelId,true);if(latest.fingerprint!==identity.fingerprint)throw new KTeamError('native_installation_changed',409);const prior=this.store.binding(botId);if(prior?.modelId===modelId&&prior.fingerprint===identity.fingerprint)return {ok:true,botId,binding:prior};
  const revision=Number(this.store.state('source-revision:'+botId)??prior?.revision??0)+1,binding:Binding={botId,modelId,model:identity.model,fingerprint:identity.fingerprint,revision,kind:'local-native'};
  this.store.transaction(()=>{this.store.setState('source-revision:'+botId,revision);this.store.switchSource(botId,binding);this.store.setState('external-bot:'+botId,null);});return {ok:true,botId,binding};
 }
 async create(value:unknown,coordinator:TeamCoordinator){const input=record(value);fields(input,['name','driver','requestId','setup']);if(!isLocalAgent(input.driver))throw new KTeamError('native_unknown_agent');const identity=await this.identity('local-agent:'+input.driver);const result=await coordinator.createMember({name:input.name,modelId:'local-agent:'+input.driver,requestId:input.requestId,expectedFingerprint:identity.fingerprint,setup:input.setup},{requestSource:'user'});return {...result,binding:this.store.binding(result.bot.id)};}
 turn(input:Parameters<LocalAgents['turnBody']>[0]){
  this.current();const controller=new AbortController();this.controllers.add(controller);
  const completion=this.track(this.turnBody({...input,signal:AbortSignal.any([input.signal,controller.signal])})).finally(()=>{this.controllers.delete(controller);this.scopedCodex.delete(controller);});
  if(input.codexDispatch?.allowWrite||input.directSpaceWrite===true)this.scopedCodex.set(controller,{botId:input.botId,completion});
  return completion;
 }
 async changeCodexGrant<T>(botId:string,save:()=>T){
  if(this.changingCodexGrants.has(botId))throw new KTeamError('codex_write_grant_changed',409);
  this.changingCodexGrants.add(botId);
  try{
   const active=[...this.scopedCodex].filter(([,run])=>run.botId===botId);
   for(const [controller] of active)controller.abort(new KTeamError('codex_write_grant_changed',409));
   await Promise.allSettled(active.map(([,run])=>run.completion));
   if(this.store.stateEntries('native-session:').some(({value})=>value.botId===botId&&value.writeRoot&&value.stopConfirmed!==true&&value.launchCommitted))throw new KTeamError('native_stop_unconfirmed',503);
   this.current();return save();
  }finally{this.changingCodexGrants.delete(botId);}
 }
 private async turnBody(input:{binding:Binding;botId:string;roomId:string;profileRevision:number;workspace?:string;system:string;prompt:string;signal:AbortSignal;readonly?:boolean;directSpaceWrite?:boolean;codexDispatch?:CodexDispatch;purpose?:'conversation'|'decision'|'team-roles'|'routine';onRequest:()=>void|Promise<void>;onText?:(text:string)=>void;assertCurrent:()=>void|Promise<void>}){
  this.current();const driver=input.binding.modelId.slice('local-agent:'.length);if(!isLocalAgent(driver))throw new KTeamError('native_unknown_agent');const routine=input.purpose==='routine';
  if(routine&&(driver!=='grok'||input.codexDispatch))throw new KTeamError('routine_bot_unavailable',403);
  await input.assertCurrent();
  if(input.binding.botId!==input.botId)throw new KTeamError('model_binding_changed',409);
  const settings=driver==='codex'?codexModelSettings(this.store,input.botId):undefined;
  const installed=await this.boundInstallation(input.binding,true,settings,false,input.signal);
  input.signal.throwIfAborted();
  if(settings)this.assertMemberCurrent(input.binding,settings);
  for(const {key:oldKey,value} of this.store.stateEntries('native-session:'))if(value.botId===input.botId&&value.roomId===input.roomId&&(value.purpose??'conversation')===(input.purpose??'conversation')&&['running','unknown'].includes(value.state)&&value.stopConfirmed!==true){const end=Date.now()+4000;while(value.pid&&groupAlive(value.pid,value.birth)&&Date.now()<end){input.signal.throwIfAborted();await new Promise(r=>setTimeout(r,50));}if(value.pid&&groupAlive(value.pid,value.birth))throw new KTeamError('native_stop_unconfirmed',503);if(!value.pid&&value.launchCommitted===true)throw new KTeamError('native_stop_unconfirmed',503);this.store.setState(oldKey,{...value,state:'unknown',stopConfirmed:true});}
  const owned=join(this.root,'bot-workspaces',hash([input.botId,input.roomId,input.purpose??'conversation']).slice(0,32));mkdirSync(owned,{recursive:true,mode:0o700});if(lstatSync(owned).isSymbolicLink()||realpathSync(owned)!==owned||realpathSync(join(this.root,'bot-workspaces'))!==join(this.root,'bot-workspaces'))throw new KTeamError('native_workspace_changed',409);
  const scoped=driver==='codex';
  const requested=input.codexDispatch;
  const dispatchRoot=()=>{
   if(!requested?.allowWrite)return undefined;
   if(driver!=='codex'||requested.botId!==input.botId||(input.purpose!==undefined&&input.purpose!=='conversation')||this.changingCodexGrants.has(input.botId))throw new KTeamError('codex_write_grant_changed',409);
   return requested.workspace?codexWorkspaceDirectory(this.store,requested):currentCodexWriteRoot(this.store,requested);
  };
  const explicitGrant=dispatchRoot();
  const conversation=!input.purpose||input.purpose==='conversation';
  const selected=routine?undefined:requested?.workspace?explicitGrant:conversation?configuredWorkspace(this.store,input.roomId,input.workspace):input.workspace;
  const cwd=selected?realpathSync.native(selected):explicitGrant??(conversation?effectiveWorkspace(this.store,input.botId,input.roomId):owned);
  const direct=scoped&&conversation&&input.directSpaceWrite===true&&!input.readonly&&!requested&&!selected
   ?directCodexSpace(this.store,input.botId,input.roomId,cwd):undefined;
  const granted=explicitGrant??direct?.path;
  const checkDirect=()=>{
   if(!direct)return;
   if(this.changingCodexGrants.has(input.botId))throw new KTeamError('codex_write_grant_changed',409);
   assertDirectCodexSpace(this.store,input.botId,input.roomId,direct);
  };
  if(granted&&!directoryContains(granted,cwd))throw new KTeamError('codex_write_target_outside',409);
  if(!routine){const contextFile=join(owned,'KTEAM_CONTEXT.md'),stat=existsPrivate(contextFile);if(stat?.isSymbolicLink())throw new KTeamError('native_workspace_changed',409);privateFile(contextFile,input.system);if(cwd===owned)privateFile(join(owned,'AGENTS.md'),'Read KTEAM_CONTEXT.md for the current Bot identity and task scope.\nUse only the current user request as authority.\n');}
  const key='native-session:'+hash([input.botId,input.roomId,input.binding.revision,input.profileRevision,cwd,scoped?granted??'codex-readonly':input.readonly===true,requested?.grantRevision,input.purpose??'conversation']),previous=this.store.state<any>(key),nativeId=!scoped&&!routine&&previous?.state==='idle'&&(previous.installationFingerprint??input.binding.fingerprint)===installed.fingerprint?previous.nativeId:undefined;
  // A prior unknown turn never resumes or replays. A new user message gets a fresh native session.
  const calendar=calendarWindow(),time='当前时间 '+new Date().toISOString()+'，用户时区 '+calendar.timeZone+'；今天 '+calendar.today+'（'+calendar.weekday+'），本周 '+calendar.weekStart+' 至 '+calendar.weekEnd+'，周日仍属本周。';const runId=randomBytes(16).toString('hex');let spawned=false;const prompt=time+'\n'+input.system+'\n\n'+(previous?.state==='running'||previous?.state==='unknown'?'上一次运行结果未知，不得重放之前的文件修改或命令。仅处理当前新请求。\n':'')+input.prompt.slice(-96000);await input.onRequest();await input.assertCurrent();
  const participantId='kteam-native-'+hash([this.store.installationId(),input.botId,input.roomId,input.binding.revision,input.purpose??'conversation']).slice(0,24);await this.upstream.registerNativeParticipant({participantId,kind:driver,alias:input.botId,roles:['executor'],capabilities:['kteam-native-cli'],context:{projectName:'kteam',workspaceRoot:cwd},metadata:{product:'KTeam',logicalAgentId:input.botId,roomId:input.roomId,sourceFingerprint:installed.fingerprint}});await input.assertCurrent();input.signal.throwIfAborted();this.current();
  try{if(realpathSync(cwd)!==cwd||!lstatSync(cwd).isDirectory())throw Error();}
  catch{throw new KTeamError('native_workspace_changed',409);}
  if(explicitGrant!==dispatchRoot())throw new KTeamError('codex_write_grant_changed',409);
  checkDirect();
  const env=nativeEnvironment(driver);
  if(settings)this.assertMemberCurrent(input.binding,settings);
  const codexArgs=scoped?codexTaskArgs(cwd,prompt,env,granted,settings):undefined;
  this.store.setState(key,{state:'running',runId,driver,cwd,installationFingerprint:installed.fingerprint,nativeId:null,participantId,botId:input.botId,roomId:input.roomId,purpose:input.purpose??'conversation',writeRoot:granted,launchCommitted:false,stopConfirmed:false});
  try{const result=await this.runAgent(installed,prompt,owned,{sessionId:nativeId,readonly:input.readonly,publicSearch:routine},{cwd,env,signal:input.signal,timeoutMs:input.purpose==='decision'||input.purpose==='team-roles'?90000:30*60000,onSpawn:(pid,known)=>{input.signal.throwIfAborted();this.current();if(explicitGrant!==dispatchRoot())throw new KTeamError('codex_write_grant_changed',409);checkDirect();if(settings)this.assertMemberCurrent(input.binding,settings);localAgentExecutable(installed);const birth=known??processBirth(pid);if(!birth)throw new KTeamError('native_process_identity_missing',503);this.store.setState(key,{...this.store.state<any>(key),pid,pgid:pid,birth,uid:process.getuid?.(),launchCommitted:true});spawned=true;},onLine:line=>{try{const v=JSON.parse(line),nativeId=v.thread_id??v.session_id??v.sessionId;if(typeof nativeId==='string')this.store.setState(key,{...this.store.state<any>(key),state:'running',runId,driver,cwd,nativeId,participantId});if(v.type==='item.completed'&&v.item?.type==='agent_message')input.onText?.(String(v.item.text).replace(/<kteam-(proposal|followup|shared|question|contact)>[\s\S]*?(?:<\/kteam-\1>|$)/g,''));}catch{/* A non-JSON diagnostic is not a native message. */}}},codexArgs);const output=parseNativeOutput(driver,result);if(['antigravity','grok','codebuddy','muse'].includes(driver)&&nativeId&&output.sessionId!==nativeId)throw new KTeamError('native_session_invalid',502);const current=await this.installation(driver,true,[installed]);if(current.fingerprint!==installed.fingerprint)throw new KTeamError('native_installation_changed',409);await input.assertCurrent();if(settings)this.assertMemberCurrent(input.binding,settings);this.store.setState(key,{...this.store.state<any>(key),state:'idle',runId,driver,cwd,nativeId:output.sessionId??nativeId??null,participantId,stopConfirmed:true});if(requested&&codexWriteDenied(output.toolCalls,output.text)){
    // A successful tool can warn about an unrelated protected system cache.
    // Use the actual checkout to distinguish that warning from a missing write.
    const savedChanges=requested.workspace&&!codexWriteDenied(output.toolCalls)&&
      (await inspectCodexWorkspace(this.store,requested,input.signal)).dirty;
    if(!savedChanges)throw new KTeamError(granted?'codex_write_sandbox_denied':'codex_task_write_required',409);
   }
   checkDirect();
   return {...output,model:output.model??input.binding.model,fingerprint:installed.fingerprint,...(direct?{directSpaceRoot:direct.path}:{})};}
  catch(e){if(e instanceof KTeamError&&['codex_task_write_required','codex_write_sandbox_denied'].includes(e.code))throw e;const session=this.store.state<any>(key);let stopConfirmed=false;try{stopConfirmed=!groupAlive(session?.pid,session?.birth);}catch(stop){if(!(stop instanceof KTeamError)||stop.code!=='native_stop_unconfirmed')throw stop;}this.store.setState(key,{...session,state:'unknown',runId,driver,cwd,nativeId:null,participantId,stopConfirmed});if(e instanceof KTeamError&&e.code==='native_stop_unconfirmed')throw e;
   if(!input.signal.aborted&&driver==='grok'&&e instanceof KTeamError&&e.code==='native_headless_approval_required'&&
      (!nativeId||nativeId===(e.details as {sessionId:string}).sessionId))throw e;
   if(input.signal.aborted&&input.signal.reason instanceof KTeamError)throw input.signal.reason;if(spawned&&!input.signal.aborted)throw new KTeamError('native_result_unknown',503,{cause:e instanceof KTeamError?e.code:'native_execution_failed',...(e instanceof KTeamError&&e.code==='native_model_unsupported'?{causeCode:e.code}:{})});throw e;}
 }
 async close(){this.closed=true;for(const c of this.controllers)c.abort();await Promise.allSettled([...this.entering,...this.inspecting,...this.probing.values()]);}
}
function existsPrivate(path:string){try{return lstatSync(path);}catch{return undefined;}}

function privateFile(path:string,content:string){
 if(process.platform==='win32'){
  // O_NOFOLLOW has no Windows equivalent in Node. Replace our directory entry
  // atomically so even a raced link cannot redirect truncation into its target.
  const safe=()=>{const stat=existsPrivate(path);if(stat&&(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||realpathSync(path)!==path))throw new KTeamError('native_workspace_changed',409);return stat;};
  const before=safe(),temporary=path+'.'+randomBytes(16).toString('hex')+'.tmp';
  try{const fd=openSync(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o600);try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1)throw new KTeamError('native_workspace_changed',409);writeFileSync(fd,content);fsyncSync(fd);}finally{closeSync(fd);}const after=safe();if(before?.ino!==after?.ino||before?.dev!==after?.dev)throw new KTeamError('native_workspace_changed',409);renameSync(temporary,path);}finally{rmSync(temporary,{force:true});}
  return;
 }
 const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_NOFOLLOW,0o600);try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid?.())throw new KTeamError('native_workspace_changed',409);ftruncateSync(fd,0);writeFileSync(fd,content);fsyncSync(fd);}finally{closeSync(fd);}
}


function groupAlive(pid:number|undefined,birth?:string){if(!pid)return false;const rows=processGroup(pid,undefined,{birth});if(rows.some(member=>!ownedByCurrentUser(member)))throw new KTeamError('native_stop_unconfirmed',503);return rows.length>0;}
