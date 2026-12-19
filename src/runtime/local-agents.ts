import{accessSync,constants,existsSync,lstatSync,readFileSync,realpathSync,statSync,createReadStream,readdirSync}from'node:fs';import{join,delimiter,dirname}from'node:path';import{homedir,hostname}from'node:os';import{createHash}from'node:crypto';import{KTeamError}from'../errors.js';import{runLocal,type ProcessResult,nativeFailure}from'./local-process.js';import{findWindowsCommand}from'./platform-process.js';
import {signedCodex,assertSignedCodexCurrent,type SignedCodex} from './codex-signed-installation.js';
import{codeBuddyArgs,parseCodeBuddyOutput}from'./codebuddy-cli.js';
// Verbatim KSwarm discovery/probe contracts. KTeam supplies local process/session ownership.
// @ts-ignore Existing upstream JavaScript is source-pinned in sources.lock.json.
import{buildHarnessChildEnv,generationProbeArgv}from'../vendor/kswarm/runtime-capabilities.js';
// @ts-ignore Verbatim KSwarm Kimi argv builder.
import{buildKimiCliArgs}from'../vendor/kswarm/kimi-cli-harness.js';
export const LOCAL_AGENTS=[{id:'xiaok-cli',label:'xiaok CLI',bins:['xiaok','xiaok-cli']},{id:'codex',label:'Codex',bins:['codex']},{id:'kimi',label:'Kimi',bins:['kimi']},{id:'zcode',label:'ZCode',bins:['zcode']},{id:'antigravity',label:'Antigravity',bins:['agy']},{id:'grok',label:'Grok Build',bins:['grok']},{id:'codebuddy',label:'CodeBuddy',bins:['codebuddy','cbc']},{id:'muse',label:'Muse CLI',bins:['muse']}] as const;
export type LocalAgentId=typeof LOCAL_AGENTS[number]['id'];
export const isLocalAgent=(value:unknown):value is LocalAgentId=>LOCAL_AGENTS.some(a=>a.id===value);
export const isNativeModel=(id:string)=>id.startsWith('local-agent:');
export interface LocalInstallation{id:LocalAgentId;label:string;path:string;target?:string;version:string;fingerprint:string;machine:string; signed?:SignedCodex; installationScope?:string; legacyFingerprint?:string; entryHash?:string; entryStamp?:string; configStamp?:string}
const binaryHashes=new Map<string,{stamp:string;hash:string}>();
function fileIdentity(path:string){
 const info=statSync(path,{bigint:true});
 return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
}
async function binaryHash(path:string){const stamp=fileIdentity(path);const cached=binaryHashes.get(path);if(cached?.stamp===stamp)return cached.hash;const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);const value=hash.digest('hex');if(stamp!==fileIdentity(path))throw new KTeamError('native_installation_changed',409);binaryHashes.set(path,{stamp,hash:value});return value;}
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function directories(){const home=homedir();let nvm:string[]=[];try{const root=join(process.env.NVM_DIR??join(home,'.nvm'),'versions/node');nvm=readdirSync(root).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).map(v=>join(root,v,'bin'));}catch{}return [...new Set([...(process.env.PATH??'').split(delimiter),join(home,'.local/bin'),join(home,'.npm-global/bin'),join(home,'.kimi-code/bin'),join(home,'.local/node/bin'),'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin',...nvm,...(process.platform==='win32'&&process.env.APPDATA?[join(process.env.APPDATA,'npm')]:[])].filter(Boolean))];}
export function findLocalAgent(id:LocalAgentId){const spec=LOCAL_AGENTS.find(a=>a.id===id)!;if(process.platform==='win32'){/* where.exe order (PATHEXT); npm .cmd shims resolve to their JS entry. */for(const directory of directories())for(const name of spec.bins){const path=findWindowsCommand(directory,name);if(path)try{const target=realpathSync(path);if(statSync(target).isFile())return {path,target};}catch{/* Next known installation. */}}throw new KTeamError('native_not_installed',404);}for(const directory of directories())for(const name of spec.bins){const path=join(directory,name);try{accessSync(path,constants.X_OK);const target=realpathSync(path);if(statSync(target).isFile())return {path,target};}catch{/* Next known installation. */}}throw new KTeamError('native_not_installed',404);}
/**
 * Windows system variables (paths and machine facts, no credentials). Without them PowerShell/CIM and many CLIs
 * start in a degraded mode: Windows CI measured 18-43s per run for a one-line command under the reduced environment
 * versus ~2s with these present, which is what timed out the local-agent probes and harness shell tests.
 */
export const WINDOWS_SYSTEM_ENV=['windir','SystemDrive','ComSpec','PATHEXT','PSModulePath','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ALLUSERSPROFILE','PUBLIC','HOMEDRIVE','HOMEPATH','USERNAME','USERDOMAIN','COMPUTERNAME','OS','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS'] as const;
export function nativeEnvironment(driver?:LocalAgentId){const env:NodeJS.ProcessEnv=buildHarnessChildEnv({parentEnv:process.env});env.PATH=directories().join(delimiter);for(const name of ['USER','LOGNAME','SHELL','TZ','LANGUAGE','TEMP','TMP','SystemRoot','APPDATA','LOCALAPPDATA','USERPROFILE','CODEX_HOME','KIMI_HOME','KIMI_CODE_HOME','ZCODE_HOME','XIAOK_HOME',...(process.platform==='win32'?WINDOWS_SYSTEM_ENV:[])])if(process.env[name])env[name]=process.env[name];if(driver==='grok'){env.GROK_DISABLE_AUTOUPDATER='1';if(process.env.GROK_HOME)env.GROK_HOME=process.env.GROK_HOME;}return env;}
export function localAgentConfigPaths(id:LocalAgentId,home=homedir()){
 if(id==='codex')return [join(process.env.CODEX_HOME??join(home,'.codex'),'config.toml')];
 if(id==='kimi')return [join(home,'.kimi-code','config.toml'),join(home,'.kimi','config.toml')];
 if(id==='zcode')return [join(home,'.zcode','settings.json'),join(home,'.zcode','config.json')];
 if(id==='antigravity')return [join(home,'.gemini','antigravity-cli','settings.json')];
 if(id==='codebuddy')return [join(home,'.codebuddy','settings.json'),join(home,'.codebuddy','models.json'),join(home,'.codebuddy','mcp.json')];
 if(id==='grok'){const root=process.env.GROK_HOME??join(home,'.grok');return [join(root,'config.toml'),join(root,'sandbox.toml')];}
 return [];
}

function configHashes(id:LocalAgentId){
 return localAgentConfigPaths(id).map(path=>{
  try{return {path,hash:createHash('sha256').update(readFileSync(path)).digest('hex')};}
  catch{return {path,hash:null};}
 });
}

type Executable=Pick<LocalInstallation,'id'|'path'|'target'|'entryStamp'|'configStamp'|'signed'>;

/** The launcher identifies the installation, not the program allowed to read the task. */
export function localAgentExecutable(installation:Executable){
 const {id,path,target,signed,entryStamp,configStamp}=installation;
 if(process.platform!=='darwin'||!['codex','antigravity','codebuddy'].includes(id)||!target)return path;
 try{
  if(realpathSync(path)!==target||realpathSync(target)!==target||
    (entryStamp&&fileIdentity(target)!==entryStamp)||
    (configStamp&&digest(configHashes(id))!==configStamp))throw Error();
  if(signed)assertSignedCodexCurrent(target,signed);
  return signed?.binary??target;
 }catch{throw new KTeamError('native_installation_changed',409);}
}

export async function inspectLocalAgent(id:LocalAgentId,signal=AbortSignal.timeout(15000),
 trustedCodex?:readonly LocalInstallation[]):Promise<LocalInstallation>{
 if(!isLocalAgent(id))throw new KTeamError('native_unknown_agent');
 const spec=LOCAL_AGENTS.find(a=>a.id===id)!,found=findLocalAgent(id);
 const macCodex=id==='codex'&&process.platform==='darwin';
 const entryStamp=macCodex?fileIdentity(found.target):undefined;
 const signed=macCodex?await signedCodex(found.target,signal):undefined;
 const configs=configHashes(id),configStamp=macCodex?digest(configs):undefined;
 const candidate={id,...found,entryStamp,signed,configStamp};
 const executable=localAgentExecutable(candidate);
 const size=statSync(found.target).size,entryHash=await binaryHash(found.target);
 const binary=signed?{path:signed.binary,sha256:await binaryHash(signed.binary)}:undefined;
 const legacy=(version:string)=>({id,path:found.path,target:found.target,size,entryHash,version,configs});
 const fingerprint=(version:string)=>digest({...legacy(version),binary});
 // A new PATH entry is executable code even for --version. Existing custom
 // launchers may keep running their verified bytes, never a replacement.
 if(macCodex&&!signed){
  const approved=trustedCodex?.some(old=>!old.signed&&old.id===id&&old.path===found.path&&old.target===found.target&&
   (old.entryHash?old.entryHash===entryHash:old.fingerprint===fingerprint(old.version)));
  if(found.target.endsWith('/@openai/codex/bin/codex.js')||approved===false)
   throw new KTeamError('native_installation_changed',409);
 }
 const result=await runLocal(executable,['--version'],{cwd:homedir(),env:nativeEnvironment(id),signal,timeoutMs:10000,
  onSpawn:()=>{localAgentExecutable(candidate);}});
 localAgentExecutable(candidate);
 if(result.code!==0)throw new KTeamError('native_version_failed',503);
 const version=(result.stdout||result.stderr).trim().split('\n')[0]!.replace(/\x1b\[[0-9;]*m/g,'').slice(0,160);
 if(!version)throw new KTeamError('native_version_failed',503);
 return {id,label:spec.label,...found,version,fingerprint:fingerprint(version),machine:hostname(),
  ...(macCodex?{signed,entryHash,entryStamp,configStamp,legacyFingerprint:signed?digest(legacy(version)):undefined}:{})};
}
// Grok's native X search is supplied with the default toolset. Using --tools
// drops X search on the local CLI route, so remove the local tools and verify the resulting inventory.
const grokRoutineDeniedTools=[
 'run_terminal_cmd','read_file','search_replace','list_dir','grep','kill_task','todo_write','get_task_output',
 'scheduler_create','scheduler_delete','scheduler_list','monitor','search_tool','use_tool','workflow',
 'enter_plan_mode','exit_plan_mode','ask_user_question','send_feedback','web_fetch',
 'image_gen','image_edit','image_to_video','reference_to_video','write','task','update_goal',
];
export function grokRoutineToolset() {
 let observed=false;
 return {
  onLine(line:string) {
   let frame:any;
   try{frame=JSON.parse(line);}catch{return;}
   if(frame?.type==='available_commands'){
    if(!Array.isArray(frame.tools)||frame.tools.some((name:unknown)=>name!=='web_search'))
     throw new KTeamError('routine_native_tools_unverified',409);
    observed=true;
   }
   if(frame?.type==='tool_call'&&(!observed||!['X search:','Web search:'].includes(frame.toolName)))
    throw new KTeamError('routine_native_tools_unverified',409);
  },
  assertObserved(){if(!observed)throw new KTeamError('routine_native_tools_unverified',409);},
 };
}
export function localArgs(id:LocalAgentId,prompt:string,options:{sessionId?:string;readonly?:boolean;probe?:boolean;promptFile?:string;publicSearch?:boolean}={}){
 const {sessionId,readonly,probe}=options;
 if(id==='muse'){
  if(!options.promptFile)throw new KTeamError('native_prompt_missing',500);
  return ['exec','--json','--prompt-file',options.promptFile,...(sessionId?['--session-id',sessionId]:[]),
   ...(readonly||probe?['--preset','empty','--disable-shell','--disable-write','--disable-web-tools','--disable-reminders','--disable-request-user-input']:[])];
 }
 if(id==='codebuddy')return codeBuddyArgs(options);
 if(id==='codex'){
  if(!sessionId&&probe)return generationProbeArgv('codex')!.map((a:string,i:number,all:string[])=>i===all.length-1?prompt:a);
  const config=readonly?['-c','sandbox_mode="read-only"']:[];
  return [...config,'exec',...(sessionId?['resume','--json','--skip-git-repo-check',sessionId,prompt]:['--json','--skip-git-repo-check',...(readonly?['--sandbox','read-only']:[]),prompt])];
 }
 if(id==='kimi'){if(readonly&&!probe)throw new KTeamError('native_readonly_unavailable',409);const args=buildKimiCliArgs(prompt);args[3]='stream-json';return [...args,...(sessionId?['--session',sessionId]:[])];}
 if(id==='zcode')return ['--prompt',prompt,'--json','--mode',readonly||probe?'plan':'build',...(sessionId?['--resume',sessionId]:[])];
 if(id==='antigravity')return ['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands','--sandbox',
  ...(readonly||probe?['--mode','plan']:['--settings','{"agentMode":""}']),
  ...(sessionId?['--conversation',sessionId]:[])];
 if(id==='grok'){
  if(!options.promptFile)throw new KTeamError('native_prompt_missing',500);
  if(options.publicSearch)return ['--output-format','streaming-json','--prompt-file',options.promptFile,
   '--no-memory','--no-subagents','--permission-mode','plan','--sandbox','read-only',
   '--disallowed-tools',grokRoutineDeniedTools.join(','),'--deny','Bash,Edit,Write,Read,Grep,WebFetch,MCPTool'];
  const restricted=readonly||probe;
  return ['--output-format','streaming-json','--prompt-file',options.promptFile,'--no-memory',
   '--permission-mode',restricted?'plan':'dontAsk','--sandbox',restricted?'read-only':'workspace',
   ...(restricted?['--no-subagents','--disable-web-search']:[]),...(sessionId?['--resume',sessionId]:[])];
 }
 return ['chat','--json',...(probe||readonly?['--dry-run']:[]),...(sessionId?['--resume',sessionId]:[]),prompt];
}
export function localStdin(id:LocalAgentId,prompt:string):string|undefined{
 if(id==='antigravity')return JSON.stringify({event:'user',message:{content:prompt}})+'\n';
 if(id==='codebuddy')return prompt;
}
const sessionUuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const tokenCount=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:0;
export interface NativeOutput{text:string;sessionId?:string;model?:string;usage:{inputTokens:number;outputTokens:number};toolCalls?:unknown[];usageReported?:boolean}
export function parseNativeOutput(id:LocalAgentId,result:ProcessResult):NativeOutput{
 if(id==='muse'&&result.code!==0&&/missing meta credentials/i.test(result.stderr))throw new KTeamError('native_login_required',503);
 if(id!=='codebuddy'&&id!=='codex'&&result.code!==0)throw new KTeamError(nativeFailure(result),503);
 const values:any[]=[];try{values.push(JSON.parse(result.stdout.trim()));}catch{for(const line of result.stdout.split('\n')){try{values.push(JSON.parse(line));}catch{/* Native diagnostics are not assistant messages. */}}}
 if(id==='codex'&&(result.code!==0||values.some(v=>v?.type==='error'||v?.type==='turn.failed'||v?.is_error===true))){
  // Thread IDs can contain 429, and assistant/tool output can quote arbitrary diagnostics.
  const messages=values.map(v=>v?.type==='error'?v.message:v?.type==='turn.failed'?v.error?.message:undefined)
   .filter((value):value is string=>typeof value==='string');
  if(messages.some(message=>/^The '[a-z0-9_.:/-]+' model is not supported when using Codex with a ChatGPT account\.?$/i.test(message.trim())))
   throw new KTeamError('native_model_unsupported',503);
  throw new KTeamError(nativeFailure({...result,stdout:messages.join('\n')}),503);
 }
 if(id==='muse'){
  const terminal=values.filter(event=>event?.stream?.kind==='session'&&event.payload?.kind==='run_terminal');
  const done=terminal[0];
  if(terminal.length!==1||done.payload_type!=='run.terminal.completed'||done.payload.terminal!=='completed'||
   !sessionUuid.test(done.stream.id)||typeof done.payload.text!=='string'||!done.payload.text.trim())throw new KTeamError('native_response_invalid',502);
  const models=values.find(event=>event?.payload_type==='run.usage'&&event.stream?.id===done.stream.id&&event.payload?.command_id===done.payload.command_id)?.payload.models;
  const usage={inputTokens:0,outputTokens:0};
  if(Array.isArray(models))for(const model of models){usage.inputTokens+=tokenCount(model?.input_tokens);usage.outputTokens+=tokenCount(model?.output_tokens);}
  return {text:done.payload.text,sessionId:done.stream.id,usage,usageReported:Array.isArray(models)};
 }
 if(id==='codebuddy')return parseCodeBuddyOutput(values,result);
 if(id==='antigravity'){
  const frames=values.filter(v=>v?.event==='result'),done=frames[0]?.result;
  if(frames.length!==1||!done)throw new KTeamError('native_response_invalid',502);
  if(done.status!=='SUCCESS')throw new KTeamError(nativeFailure(result),503);
  if(typeof done.response!=='string'||!done.response.trim())throw new KTeamError('native_response_invalid',502);
  const sessionId=done.conversation_id;
  if(typeof sessionId!=='string'||!sessionUuid.test(sessionId)||
   (frames[0].conversation_id!==undefined&&frames[0].conversation_id!==sessionId)||
   values.some(frame=>frame?.event==='init'&&frame.conversation_id!==sessionId))throw new KTeamError('native_session_invalid',502);
  const steps=values.filter(v=>v?.event==='step_update'&&v.step_update?.step_type==='tool');
  if(/would require approval|permission denied|requires (?:user |interactive )?approval/i.test(result.stderr)||
   steps.some(v=>/permission.?denied|approval.?required/i.test(String(v.step_update.tool_info?.error?.type??''))))
   throw new KTeamError('native_approval_required',409);
  return {text:done.response.trim(),sessionId,
   model:values.find(v=>v?.event==='init'&&typeof v.init?.model==='string')?.init.model,
   usage:{inputTokens:tokenCount(done.usage?.input_tokens),outputTokens:tokenCount(done.usage?.output_tokens)},
   usageReported:!!done.usage,toolCalls:steps};
 }
 if(id==='grok'){
  if(values.some(v=>v?.type==='error'))throw new KTeamError(nativeFailure(result),503);
  const ends=values.filter(v=>v?.type==='end'),done=ends[0];
  if(ends.length!==1||values.at(-1)!==done)throw new KTeamError('native_response_invalid',502);
  const sessionId=done.sessionId;
  if(typeof sessionId!=='string'||!sessionUuid.test(sessionId))throw new KTeamError('native_session_invalid',502);
  if(done.stopReason==='cancelled'&&values.some(v=>v?.type==='tool_call_update'&&v.status==='failed')&&
   /^permission required: [^\r\n]*was not run, as a headless run cannot ask for approval\s*$/im.test(result.stderr))
   throw new KTeamError('native_headless_approval_required',409,{sessionId});
  if(!['end_turn','stop_sequence'].includes(done.stopReason))throw new KTeamError('native_response_invalid',502);
  const text=values.filter(v=>v?.type==='text'&&typeof v.data==='string').map(v=>v.data).join('').trim();
  if(!text)throw new KTeamError('native_response_invalid',502);
  const toolCalls=values.filter(v=>v?.type==='tool_call'||v?.type==='tool_call_update');
  if(toolCalls.some(v=>/permission denied|requires approval|approval required/i.test(String(v.rawOutput?.message??''))))
   throw new KTeamError('native_approval_required',409);
  return {text,sessionId,
   usage:{inputTokens:tokenCount(done.usage?.input_tokens),outputTokens:tokenCount(done.usage?.output_tokens)},
   usageReported:!!done.usage,toolCalls};
 }
 let text='',sessionId:string|undefined,model:string|undefined,usage={inputTokens:0,outputTokens:0},toolCalls:unknown[]=[],usageReported=false;
 for(const v of values){sessionId??=v.thread_id??v.session_id??v.sessionId;model??=v.model??v.message?.model;
  if(v.type==='item.completed'&&v.item?.type==='agent_message')text=String(v.item.text??'');
  if(v.role==='assistant'&&typeof v.content==='string')text=v.content;
  if(v.type==='assistant'&&v.message?.content)text=v.message.content.filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('\n');
  if(v.type==='result'&&typeof v.result==='string')text=v.result;
  if(typeof v.text==='string'&&(!v.type||v.type==='result'))text=v.text;
  const u=v.usage??v.message?.usage;if(u){usageReported=true;usage={inputTokens:Number(u.inputTokens??u.input_tokens??u.input_tokens_total??0),outputTokens:Number(u.outputTokens??u.output_tokens??0)};}
  if(Array.isArray(v.tool_calls))toolCalls.push(...v.tool_calls);if(v.type==='item.completed'&&['command_execution','file_change','mcp_tool_call','web_search'].includes(v.item?.type))toolCalls.push(v.item);if(v.type==='assistant'&&Array.isArray(v.message?.content))toolCalls.push(...v.message.content.filter((b:any)=>b.type==='tool_use'));if(v.role==='tool'||v.type==='tool_use')toolCalls.push(v);
  if(v.type==='turn.failed'||v.type==='error'||v.is_error===true)throw new KTeamError(nativeFailure(result),503);
 }
 if(!text.trim())throw new KTeamError('native_response_invalid',502);
 if(sessionId&&(typeof sessionId!=='string'||!/^[A-Za-z0-9_-]{8,160}$/.test(sessionId)))throw new KTeamError('native_session_invalid',502);
 return {text:text.trim(),sessionId,model,usage,toolCalls,usageReported};
}
