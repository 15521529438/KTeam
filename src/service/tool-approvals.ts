import {handoffRecoveryMarker} from '../protocol/handoff-receipt.js';
import {indexLegacyPermissions,linkApproval,windowGrantEnded,type Grant} from './tool-lifecycle.js';
import {spacePythonCandidate} from './space-python-files.js';
import {pythonJsonQuery} from '../protocol/python-json-query.js';
import {readOnlyNetworkAllowed} from './read-only-shell.js';
import {computerApplicationSigning,computerUseTool,computerWindowApplication,computerWindowTarget,invalidIndexedComputerTarget,verifiableApprovalQuery,type ApplicationSigningIdentity} from './tool-approval-policy.js';
import {postWriteVerification} from './post-write-verification.js';
import {analyzeTerminalCommand,applicationDiscovery,enterpriseApprovalTargets,terminalDevicePairing,terminalEnterpriseApproval,terminalEnterpriseReadRequest} from './terminal-diagnostics.js';
import {mailApprovalDisplayInput} from '../protocol/mail-approval-front.js';
import {inspectOperation,pythonDocumentDisplayFacts,type OperationFact} from '../protocol/operation-inspection.js';
import {fileMutationTarget,sameFileMutation,type FileMutation} from './file-mutation-approval.js';
import {managedFileCreation} from './managed-file-creation.js';
import {createHarness} from '../runtime/harness.js';
import {terminalConfirmation} from './terminal-permissions.js';
import {toolDirectoryAccesses} from './tool-access.js';
import {commandAccess,commandAccessCurrent,literalRemovalBatch,removalBatchVersions} from './terminal-access.js';
import {directoryAccessCurrent,type DirectoryAccess} from './directory-access.js';
import {randomUUID,createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {TeamStore} from './team-store.js';
import {KTeamError,record,fields,text} from '../errors.js';
import {ToolPermissions,persistentToolEligible} from './tool-permissions.js';
import {runtimeIntegrationRevision} from './integration-settings.js';
import {sharedRuntime,modelIdentity,runtimeArtifactRevision} from '../runtime/native.js';
import {processBirth} from '../runtime/platform-process.js';
import {routineWork} from './routines.js';
import {imessageSendApproval, imessageSendTool} from '../protocol/imessage-approval.js';
export type DirectoryGroup={roomId:string;revision:number;settingsRevision:number;members:{botId:string;name:string;bindingRevision?:number;profileRevision:number;sourceFingerprint?:string}[]};
type Pending={record:any;resolve:(value:boolean)=>void;assertCurrent:()=>Promise<void>;directoryAccess?:DirectoryAccess};
type ApprovalDevice={id:string;epoch:number};
type WindowApproval={id:string;pid:number;birth:string;appBundleId?:string;appName?:string;egoLite?:true};
// Older records stored the application scope as a boolean for one supported bundle.
const approvedApplication=(window?:WindowApproval)=>window?.appBundleId??(window?.egoLite?'com.citrolabs.ego.lite':undefined);
type FileVersion={target:string;version:string;bytes?:string};
function visibleOperationFacts(toolName:unknown,display:unknown,cwd:unknown,mixed:unknown,stored:OperationFact[]|undefined){
 if(toolName!=='bash'||typeof display!=='string')return stored??[];
 // The original tool parameters and approval hash remain bound to the saved request.
 try{
  const input=record(JSON.parse(display)),directory=typeof cwd==='string'?cwd:'';
  return pythonDocumentDisplayFacts(input,directory)??(mixed===true?inspectOperation('bash',input,directory).facts:stored??[]);
 }catch{return mixed===true?[]:stored??[];}
}
function fileVersion(target:string):FileVersion|undefined{
 try{
  const value=lstatSync(target,{bigint:true});
  if(!value.isFile())return undefined;
  return {target,version:[value.dev,value.ino,value.mtimeNs,value.ctimeNs,value.size].join(':'),bytes:String(value.size)};
 }catch(error){
  if((error as NodeJS.ErrnoException).code==='ENOENT')return {target,version:'missing'};
 }
}
export class ToolApprovals{
 readonly permissions:ToolPermissions;
 private pending=new Map<string,Pending>();private decisionTail=new Map<string,Promise<unknown>>();private closed=false;
 private duplicateDecisions=0;
 private directoryGroupProvider?:(scope:any)=>Promise<DirectoryGroup|undefined>;
 setDirectoryGroupProvider(provider:(scope:any)=>Promise<DirectoryGroup|undefined>){this.directoryGroupProvider=provider;}
 async approvalDisplay(scope:any,_name:string,_input:Record<string,unknown>,fallback:()=>Promise<string|undefined>){const group=await this.directoryGroupProvider?.(scope);return group?.roomId??await fallback();}
 private async groupScope(scope:any,access:any){if(!access.directory||access.highRisk||access.riskTags.includes('sensitive-access'))return undefined;return this.directoryGroupProvider?.(scope);}
 private async assertGroup(prior:any){const actual=await this.directoryGroupProvider?.(prior);if(!actual||JSON.stringify(actual)!==JSON.stringify(prior.directoryGroupScope))throw new KTeamError('tool_approval_group_changed',409);return actual.members;}
 private durableGuard?: (approval:any)=>Promise<void>;
 private policyScope?:(approval:any)=>Promise<{toolScope?:unknown;discussionOnly?:boolean;unattended?:boolean;deviceDiagnostics?:boolean;enterpriseAccountReads?:boolean;approvedProbeUrls?:readonly string[];managedCreateWorkspace?:string;defaultWorkspaceRoot?:string}>;
 setPolicyScope(scope:NonNullable<ToolApprovals['policyScope']>){this.policyScope=scope;}
 private assertApprovalDevice?:(device:ApprovalDevice)=>void;
 private mailAuthority?:(id:string)=>Promise<{revision:number;verifiedAt?:number;email:string}|undefined>;
 setMailAuthority(authority:NonNullable<ToolApprovals['mailAuthority']>){this.mailAuthority=authority;}
 private mailReplyNote?:(input:Record<string,unknown>)=>Promise<unknown>|unknown;
 setMailReplyNote(note:NonNullable<ToolApprovals['mailReplyNote']>){this.mailReplyNote=note;}
 private async mailDisplay(core:{redactSecrets:(text:string)=>{text:string}},toolName:string,input:Record<string,unknown>,serialized:string){
  let note:unknown;if(toolName==='send_connected_mail'||toolName==='send_mail'){try{note=await this.mailReplyNote?.(input);}catch{note=undefined;}}
  const cleaned=JSON.stringify(mailApprovalDisplayInput(input,undefined),null,2),enriched=JSON.stringify(mailApprovalDisplayInput(input,note),null,2);
  const text=Buffer.byteLength(enriched)<=64*1024?enriched:Buffer.byteLength(cleaned)<=64*1024?cleaned:serialized;
  return core.redactSecrets(text).text;
 }
 setApprovalDeviceGuard(guard:(device:ApprovalDevice)=>void){this.assertApprovalDevice=guard;}
 setDurableGuard(guard:(approval:any)=>Promise<void>){this.durableGuard=guard;}
 constructor(private store:TeamStore,private readonly windowApplication=computerWindowApplication,private readonly applicationSigning=computerApplicationSigning){
  this.permissions=new ToolPermissions(store);
  const receipts=store.operationsWithPrefix('tool-approval:');
  indexLegacyPermissions(store,receipts);
  for(const old of receipts){
   if(old.status!=='pending')continue;
   // Durable approvals belong to the parked handoff, not the old process.
   if(old.durable&&old.expiresAt<=Date.now())continue;
   if(old.durable&&typeof old.handoffId==='string'&&old.handoffId.startsWith('work-handoff:')){
    const op=store.operation(old.handoffId),job=store.job(old.jobId);
    const eligible=job&&(['waiting','running'].includes(job.state)||
     job.state==='unknown'&&job.reason==='host_restarted_result_unknown');
    if(eligible&&op&&job.currentHandoffId===op.id&&job.handoffVersion===op.version&&op.approvalId===old.id&&
     job.roomId===old.roomId&&op.roomId===old.roomId&&op.jobId===job.id&&op.botId===old.botId&&
     ['waiting','parking','parked','resuming'].includes(op.status)&&op.recoveryMarker===handoffRecoveryMarker(op))continue;
   }
   store.saveOperation({...old,status:'cancelled',reason:'host_restarted',cancelledAt:Date.now()},old.revision);
  }
 }
 private access(core:any,scope:any,name:string,input:Record<string,unknown>,fresh=false,terminal=name==='bash'?analyzeTerminalCommand(String(input.command??'')):undefined){
  if(name===imessageSendTool)return imessageSendApproval();
  if(name==='bash'&&typeof input.command==='string'&&terminalEnterpriseApproval(input.command)&&
     !core.isSensitiveToolInvocation(name,input)){
   const targets=enterpriseApprovalTargets(input.command);
   const operationFacts:OperationFact[]=(targets??[]).map(target=>({kind:'unknown',target:core.redactSecrets(target).text,reason:'同意此单据并推进审批流程'}));
   return {reason:targets?'请确认推进清单中 '+targets.length+' 条云之家审批。':'请核对本次云之家审批的目标和影响。',
    riskTags:['enterprise-approval'],operationFacts,inspectionRequired:false,highRisk:true,canAlways:false,
    directoryAccess:undefined,directoryAccesses:undefined,commandAccess:undefined,fileMutation:undefined};
  }
  const batch=name==='bash'&&typeof scope.cwd==='string'&&typeof input.command==='string'&&
   !core.isSensitiveToolInvocation(name,input)?literalRemovalBatch(input.command,scope.cwd,1):undefined;
  const removalBatch=batch&&(batch.paths.length>1||batch.recursive)?removalBatchVersions(batch.paths):undefined;
  if(removalBatch){
   const operationFacts:OperationFact[]=removalBatch.map(([path])=>({kind:'delete',target:core.redactSecrets(path).text,reason:'删除所列目标'}));
   return {reason:'请一次确认删除全部所列目标。',riskTags:['terminal-confirmation'],operationFacts,inspectionRequired:false,
    highRisk:true,canAlways:false,removalBatch,directoryAccess:undefined,directoryAccesses:undefined,
    commandAccess:undefined,fileMutation:undefined};
  }
  const fileMutation=typeof scope.cwd==='string'&&!core.isSensitiveToolInvocation(name,input)?fileMutationTarget(core,name,input,scope.cwd):undefined;
  const verified=name==='bash'&&process.platform!=='win32'&&typeof input.command==='string'
   ?postWriteVerification(input.command,core.parseCommandSegments):undefined;
  const inspected=verified?{...input,command:verified.join('; ')}:input;
  const jsonRead=name==='bash'&&typeof scope.cwd==='string'?pythonJsonQuery(String(input.command??''),scope.cwd):undefined;
  const sessionRead=jsonRead&&/[/]harness[/][a-f0-9]{64}[/]sessions[/]kteam_[a-f0-9]{64}\.json$/.test(jsonRead.path);
  const scopedPublicRead=terminal?.kind==='execute'||terminal?.kind==='retry';
  const accesses=typeof scope.cwd==='string'?toolDirectoryAccesses(core,name,input,scope.cwd):[],command=typeof scope.cwd==='string'&&name==='bash'&&!accesses.length?commandAccess(core,String(input.command??''),scope.cwd):undefined;const inspection=inspectOperation(name,inspected,String(scope.cwd??''));if(jsonRead)inspection.facts=pythonDocumentDisplayFacts(input,scope.cwd)!;inspection.facts=inspection.facts.map(f=>({...f,target:core.redactSecrets(f.target).text}));const trigger=name==='bash'?terminalConfirmation(core,String(input.command??''),terminal):undefined,computer=name===computerUseTool,unscopedProbe=name==='bash'&&!readOnlyNetworkAllowed(String(input.command??''),[]),highRisk=computer||unscopedProbe||scopedPublicRead||!!trigger||!!verified||inspection.mixedInspection,terminalTrigger=trigger?.segment?core.redactSecrets(trigger.segment).text.slice(0,600):undefined,sensitive=core.isSensitiveToolInvocation(name,input),riskTags=sensitive?['sensitive-access']:computer?['computer-operation']:unscopedProbe?['network-target']:highRisk?['terminal-confirmation']:accesses.length?['directory-access']:command?['command-access']:['tool-access'];const reason=sensitive?'此操作涉及敏感位置或信息，需要单独确认。':trigger?trigger.reason+'，需要单独确认。':scopedPublicRead?'请核对本次公开读取的工具权限和执行条件。':verified?'命令包含文件清理，只能单次确认。':computer?'此动作可能读取窗口内容或改变界面，需要本次确认。':unscopedProbe?'请核对本次网络探测的目标。':fresh?'这次操作需要核对当前目标和权限。':accesses.length?'此成员的长期目录授权尚未覆盖这次操作。':sessionRead?'脚本要读取 KTeam 内部会话记录，工作目录的授权不包含这份记录。':command?'此成员尚未长期获准执行这条完整命令。':'此工具操作尚未获得授权。';return {reason,riskTags,terminalTrigger,operationFacts:inspection.facts,inspectionRequired:!verified&&inspection.mixedInspection,directory:accesses[0]?.directory,directories:accesses.map(access=>access.directory),directoryAccess:accesses[0],directoryAccesses:accesses,directoryOperations:'routine',highRisk,commandAccess:command,canAlways:!highRisk&&!sensitive&&typeof scope.cwd==='string'&&(name==='bash'?!!accesses.length||!!command||(!fresh&&persistentToolEligible(core,name,input)):persistentToolEligible(core,name,input)),
   ...(fileMutation?{fileMutation,directory:undefined,directories:undefined,canAlways:false,reason:fileMutation.operation==='delete'?'请确认删除此文件。':'请确认覆盖此文件的内容。'}:{})};}
 private applyCustomAsk(access:ReturnType<ToolApprovals['access']>,customAsk:unknown){
  if(customAsk!==true)return access;
  return {...access,reason:'此操作符合你设置的「始终询问」规则。',canAlways:false,
   directory:undefined,directories:undefined,directoryAccesses:undefined,commandAccess:undefined};
 }
 private windowApproval(scope:any,input:Record<string,unknown>,facts:any,state='running',legacyWindow=false):WindowApproval|undefined{
  const target=computerWindowTarget(input,scope.cwd);
  if(!target)return;
  const job=this.store.job(scope.jobId),taskRef=job?.task?.taskRef;
  if(job?.state!==state||job.roomId!==scope.roomId||job.activeBotId!==scope.botId||!taskRef||
     !Number.isFinite(scope.deadline)||scope.deadline<=Date.now())return;
  const {pid,windowId}=target;
  const application=this.windowApplication(pid);
  if(!application)return;
  const appBundleId=legacyWindow?undefined:application.bundleId;
  if(target.appOnly&&!appBundleId)return;
  let birth:string;
  try{birth=processBirth(pid);}catch{return;}
  if(!birth)return;
  const id='computer-window-approval:'+createHash('sha256').update(JSON.stringify([
   scope.jobId,scope.roomId,scope.botId,scope.bindingRevision,scope.profileRevision,scope.cwd,scope.permissionEpoch,
   scope.modelFingerprint,taskRef,job.executionScope?.decisionVersion,facts.permissionFingerprint,facts.settingsRevision,
   facts.runtimeRevision,pid,appBundleId??windowId,birth,
  ])).digest('hex');
  return {id,pid,birth,appName:application.name,appBundleId};
 }
 private signingIdentity(window:WindowApproval,expectedSigner?:string){
  const bundleId=approvedApplication(window);
  if(!bundleId)return;
  const signing=this.applicationSigning(window.pid,bundleId,expectedSigner);
  if(signing){try{this.assertWindowCurrent(window);return signing;}catch{/* The process changed during validation. */}}
 }
 private applicationGrant(botId:string,window:WindowApproval|undefined,expectedGrant?:string){
  const bundleId=approvedApplication(window);
  if(!window||!bundleId||this.store.workPaused())return;
  const grant=this.permissions.findApplication(botId,bundleId);
  if(grant&&(!expectedGrant||grant.id===expectedGrant)&&this.signingIdentity(window,grant.signer))return grant;
 }
 private windowApprovalDetails(core:any,window:WindowApproval|undefined,applicationSigning?:ApplicationSigningIdentity){
  if(!window)return;
  const appScope=!!approvedApplication(window);
  const windowAppName=window.appName?core.redactSecrets(window.appName).text.slice(0,200):undefined;
  return {
   windowApproval:window,
   windowAppName,
   windowAppScope:appScope||undefined,
   applicationSigning:applicationSigning??this.signingIdentity(window),
   highRisk:false,
   reason:appScope?`确认一次后，成员可在本次工作中查看和操作${windowAppName?' '+windowAppName:'此应用'}，并将截图保存到工作目录。`:'允许后，成员可在这项工作中查看、点击和滚动此窗口。点击可能触发页面操作，输入文字及按键会单独确认。',
  };
 }
 private assertWindowCurrent(window:WindowApproval|undefined){
  const appBundleId=approvedApplication(window);
  try{if(window&&processBirth(window.pid)===window.birth&&(!appBundleId||this.windowApplication(window.pid)?.bundleId===appBundleId))return;}catch{/* The target exited. */}
  throw new KTeamError('tool_approval_changed',409);
 }
 private windowApprovalGranted(window:WindowApproval){
  const pointer=this.store.operation(window.id);
  if(!pointer)return false;
  const approval=this.store.operation(pointer.approvalId);
  const usable=approvedApplication(window)?['allowed','executing','completed'].includes(approval?.status):approval?.status==='completed'&&approval.executionResult==='completed';
  if(approval?.decision!=='allow_window'||!usable||
     approval.windowApproval?.id!==window.id||windowGrantEnded(this.store,approval,Date.now())||this.store.workPaused())return false;
  if(approval.approvalDevice){
   try{if(!this.assertApprovalDevice)return false;this.assertApprovalDevice(approval.approvalDevice);}
   catch{return false;}
  }
  return true;
 }
 private windowGrant(approval:any,at:number){
  return linkApproval(this.store,approval,[{id:randomUUID(),botId:approval.botId,createdAt:new Date(at).toISOString()}],approval.expiresAt);
 }
 private rememberWindowApproval(window:WindowApproval,approvalId:string){
  const previous=this.store.operation(window.id);
  this.store.saveOperation({id:window.id,approvalId},previous?.revision??0);
 }
 private directoryGroup(row:any){return JSON.stringify([row.botId,row.bindingRevision??null,row.directories??row.directory,row.displayRoomId??row.roomId,row.directoryGroupScope??null]);}
 private fileChange(name:string,input:Record<string,unknown>,access:DirectoryAccess|undefined){
  if((name!=='write'&&name!=='edit')||!access)return {};
  const resource=fileVersion(access.target);
  if(!resource)return {};
  const change=name==='write'&&typeof input.content==='string'
   ? {kind:resource.version==='missing'?'create':'replace',beforeBytes:resource.bytes,afterBytes:String(Buffer.byteLength(input.content))}
   : name==='edit'&&typeof input.old_string==='string'&&typeof input.new_string==='string'
    ? {kind:'edit',beforeBytes:String(Buffer.byteLength(input.old_string)),afterBytes:String(Buffer.byteLength(input.new_string))}
    : undefined;
  return {resource,change};
 }
 private assertFileVersion(prior:any){
  if(!prior.resource)return;
  if(!prior.directoryAccess||!directoryAccessCurrent(prior.directoryAccess))throw new KTeamError('tool_directory_changed',409);
  if(prior.resource.version!==fileVersion(prior.resource.target)?.version)throw new KTeamError('tool_approval_changed',409);
 }
 private assertFileMutation(core:any,prior:any){
  if(!prior.fileMutation)return;
  const current=fileMutationTarget(core,prior.toolName,prior.input,prior.cwd);
  if(!sameFileMutation(prior.fileMutation,current))throw new KTeamError('tool_file_changed',409);
  return current;
 }
 private assertRemovalBatch(prior:any){
  if(!prior.removalBatch)return;
  const batch=literalRemovalBatch(prior.input.command,prior.cwd,1);
  if(!batch||JSON.stringify(removalBatchVersions(batch.paths))!==JSON.stringify(prior.removalBatch))
   throw new KTeamError('tool_file_changed',409);
 }
 private approvalRun(scope:any){
  let job=this.store.job(scope.jobId);
  const visited=new Set<string>();
  while(job?.recoveryOf&&visited.size<32&&!visited.has(job.id)){
   visited.add(job.id);
   const parent=this.store.job(job.recoveryOf);
   if(!parent||parent.roomId!==job.roomId||parent.originId!==job.originId)break;
   job=parent;
  }
  return {id:job?.id??scope.jobId,unattended:routineWork(job)};
 }
 private async mailChange(name:string,input:Record<string,unknown>){
  if(name!=='send_connected_mail'||!this.mailAuthority)return {};
  const id=input.accountId;
  if(typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id))throw new KTeamError('mail_invalid_input');
  const account=await this.mailAuthority(id);
  if(!account)throw new KTeamError('mail_send_denied',403);
  const recipients=Array.isArray(input.to)?input.to.length:0;
  return {mailAccount:{id,revision:account.revision,verifiedAt:account.verifiedAt},change:{kind:'mail',account:account.email,recipients}};
 }
 private async assertMailAuthority(prior:any){
  if(prior.toolName!=='send_connected_mail'||!this.mailAuthority)return;
  const current=prior.mailAccount&&await this.mailAuthority(prior.mailAccount.id);
  if(!current||current.revision!==prior.mailAccount.revision||current.verifiedAt!==prior.mailAccount.verifiedAt)
   throw new KTeamError('tool_approval_changed',409);
 }
 async assertMailExecution(jobId:string,input:Record<string,unknown>){
  if(!this.mailAuthority)return;
  const payload=(value:any)=>JSON.stringify([value.accountId,value.to,value.subject,value.text]);
  const expected=payload(input);
  const approval=this.store.operationsWithPrefix('tool-approval:').find(row=>row.toolName==='send_connected_mail'&&
   row.jobId===jobId&&row.decision==='allow_once'&&['allowed','executing'].includes(row.status)&&
   row.expiresAt>Date.now()&&payload(row.input)===expected);
  if(!approval)throw new KTeamError('tool_approval_changed',409);
  await this.assertMailAuthority(approval);
  if(this.store.operation(approval.id)?.revision!==approval.revision||approval.expiresAt<=Date.now())
   throw new KTeamError('tool_approval_changed',409);
  if(approval.approvalDevice)this.assertApprovalDevice?.(approval.approvalDevice);
 }
 list(roomId?:string){const rows=[...this.pending.values()].filter(p=>this.store.operation(p.record.id)?.status==='pending').map(p=>p.record).concat(this.store.operationsWithPrefix('tool-approval:').filter(p=>p.durable&&typeof p.handoffId==='string'&&p.status==='pending'&&p.expiresAt>Date.now()&&['waiting','running'].includes(this.store.job(p.jobId)?.state)&&!['cancelled','failed','unknown'].includes(this.store.operation(p.handoffId)?.status))).filter(p=>!roomId||(p.displayRoomId??p.roomId)===roomId).map(({id,roomId,displayRoomId,botId,jobId,toolName,display,hash,expiresAt,status,cwd,canAlways,directory,directories,directoryOperations,highRisk,reason,riskTags,terminalTrigger,commandAccess,bindingRevision,operationFacts,inspectionRequired,directoryGroupScope,change,windowApproval,windowAppName,windowAppScope,applicationSigning,fileMutation,removalBatch,customAsk})=>({id,roomId:displayRoomId??roomId,sourceRoomId:roomId,botId,jobId,toolName,display,hash,expiresAt,status,cwd,canAlways,directory,directories,directoryOperations,highRisk,reason,riskTags,terminalTrigger,commandScoped:!!commandAccess,bindingRevision,operationFacts:visibleOperationFacts(toolName,display,cwd,inspectionRequired,operationFacts),removalBatchCount:removalBatch?.length,inspectionRequired,directoryGroupScope,change,canAllowWindow:!!windowApproval,windowAppName,windowAppScope,canAlwaysApplication:!!applicationSigning,fileMutation:fileMutation&&!customAsk?{operation:fileMutation.operation,path:fileMutation.path}:undefined,pendingOperationCount:1,relatedApprovalIds:[] as string[],relatedJobIds:[] as string[]}));const groups=new Map<string,typeof rows[number]>();return rows.filter(row=>{if(!row.directory)return true;const key=this.directoryGroup(row),prior=groups.get(key);if(prior){prior.pendingOperationCount++;prior.relatedApprovalIds.push(row.id);if(row.jobId!==prior.jobId&&!prior.relatedJobIds.includes(row.jobId))prior.relatedJobIds.push(row.jobId);return false;}groups.set(key,row);return true;});}
 /** Recent cancelled/expired approvals for visibility only; never feeds decisions or reminders. */
 recent(roomId?:string,limit=20,includeDecisions=false){
  const now=Date.now();
  return this.store.operationsWithPrefix('tool-approval:').flatMap(p=>{
   if(roomId&&(p.displayRoomId??p.roomId)!==roomId)return [];
   const humanDecision=Number.isFinite(p.decidedAt)&&['allow_once','allow_window','allow_application','allow_file','allow_always','allow_directory','allow_directory_routine','deny'].includes(p.decision);
   const policyDecision=['policy_allow','policy_replan'].includes(p.decision)&&typeof p.policyReconciledAt==='string';
   const decided=includeDecisions&&(humanDecision||policyDecision);
   const expired=p.approvalHistory?.at(-1)?.to==='expired'||p.status==='pending'&&p.durable&&p.expiresAt<=now;
   const time=decided?(humanDecision?p.decidedAt:Date.parse(p.policyReconciledAt)):p.status==='cancelled'?p.cancelledAt:expired?p.expiresAt:undefined;
   if(typeof time!=='number'||now-time>86400000)return [];
   const job=includeDecisions?this.store.job(p.jobId):undefined;
   const root=job?.roomId===p.roomId&&job?.peer?.rootJobId?this.store.job(job.peer.rootJobId):undefined;
   const workJobId=job?.roomId===roomId?job?.id:root?.roomId===roomId?root?.id:undefined;
   return [{id:p.id,roomId:p.displayRoomId??p.roomId,sourceRoomId:p.roomId,botId:p.botId,jobId:p.jobId,workJobId,toolName:p.toolName,
    display:p.display,status:decided?(['deny','policy_replan'].includes(p.decision)?'denied':'allowed'):expired?'expired':p.status,
    cancelledBeforeExecution:decided&&p.status==='cancelled',policyDeferred:p.decision==='policy_replan'||undefined,
    ...(decided&&!['deny','policy_replan'].includes(p.decision)?{execution:p.status==='executing'&&job&&!['running','waiting'].includes(job.state)?'unknown':p.status==='completed'?(p.executionResult??'recorded'):p.status,
     policyAllowed:p.decision==='policy_allow'||undefined,windowScope:p.decision==='allow_window'||undefined,
     windowAppScope:p.decision==='allow_window'&&!!approvedApplication(p.windowApproval)||undefined,applicationGrant:p.decision==='allow_application'||undefined,fileGrant:p.decision==='allow_file'?p.fileMutation?.operation:undefined,windowAppName:p.windowAppName}:{}),reason:p.reason??(expired?'expired':undefined),cwd:p.cwd,
    directory:p.directory,createdAt:p.createdAt,cancelledAt:decided?undefined:time,decidedAt:decided?time:undefined,expiresAt:p.expiresAt}];
  }).sort((a,b)=>(b.decidedAt??b.cancelledAt??0)-(a.decidedAt??a.cancelledAt??0)).slice(0,limit);
 }

 async ask(scope:{roomId:string;botId:string;jobId:string;[key:string]:unknown},toolName:string,input:Record<string,unknown>,signal:AbortSignal,assertCurrent:()=>Promise<void>){if(this.closed)return false;await assertCurrent();signal.throwIfAborted();const core=await sharedRuntime();const serialized=JSON.stringify(input,null,2);if(Buffer.byteLength(serialized)>64*1024)throw new KTeamError('tool_approval_input_too_large',413);const access=this.applyCustomAsk(this.access(core,scope,toolName,input,scope.requireFreshApproval===true),scope.customAsk),directory=access.directoryAccess;
  if(!scope.customAsk&&toolName===computerUseTool&&!access.riskTags.includes('sensitive-access')){
   const deadline=Date.parse(this.store.job(scope.jobId)?.task?.terms?.deadline);
   if(this.applicationGrant(scope.botId,this.windowApproval({...scope,deadline},input,scope)))return true;
  }
  if(!scope.customAsk&&!access.highRisk&&!scope.requireFreshApproval&&typeof scope.cwd==='string'&&(this.permissions.findDirectory(scope as any,toolName,input,core)||toolName==='bash'&&this.permissions.findCommand(scope as any,input,core)))return true;const directoryGroupScope=await this.groupScope(scope,access);await assertCurrent();signal.throwIfAborted();const displayScope={...scope,...(directoryGroupScope?{displayRoomId:directoryGroupScope.roomId,directoryGroupScope}:{})};const change={...this.fileChange(toolName,input,directory),...await this.mailChange(toolName,input)};signal.throwIfAborted();const display=await this.mailDisplay(core,toolName,input,serialized);const id='tool-approval:'+randomUUID(),hash=createHash('sha256').update(JSON.stringify([displayScope,toolName,input,id,...(access.removalBatch?[access.removalBatch]:[]),...(Object.keys(change).length?[change]:[])])).digest('hex'),record={id,...displayScope,...access,...change,toolName,input:structuredClone(input),display,hash,status:'pending',createdAt:Date.now(),expiresAt:Date.now()+120000};this.store.saveOperation(record,0);return new Promise<boolean>(resolve=>{let done=false;const finish=(allowed:boolean,reason='cancelled')=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);this.pending.delete(id);const actual=this.store.operation(id);if(actual?.status==='pending')this.store.saveOperation({...actual,status:'cancelled',reason,cancelledAt:Date.now()},actual.revision);resolve(allowed);},cancel=()=>finish(false,'aborted'),timer=setTimeout(()=>finish(false,'expired'),120000);this.pending.set(id,{record,resolve:finish,assertCurrent,directoryAccess:directory});signal.addEventListener('abort',cancel,{once:true});if(signal.aborted||this.closed)cancel();});}
 /** A diagnostic summary. No target, raw tool input or device identity leaves the aggregation. */
 statistics(){
  const since=Date.now()-86400000;
  const categories:Record<string,{requests:number;manualDecisions:number;automaticReviews:number;decisionMilliseconds:number}>={};
  for(const row of this.store.operationsWithPrefix('tool-approval:')){
   if(!Number.isFinite(row.createdAt)||row.createdAt<since)continue;
   const allowedTags=['sensitive-access','computer-operation','network-target','terminal-confirmation','directory-access','command-access'];
   const reason=allowedTags.find(tag=>Array.isArray(row.riskTags)&&row.riskTags.includes(tag))??'tool-access';
   const category=row.toolName===computerUseTool?'computer':row.toolName==='bash'?'terminal':'other';
   const metric=categories[category+'/'+reason]??={requests:0,manualDecisions:0,automaticReviews:0,decisionMilliseconds:0};
   metric.requests++;
   if(row.decision==='policy_allow')metric.automaticReviews++;
   else if(Number.isFinite(row.decidedAt)&&row.decidedAt>=row.createdAt){
    metric.manualDecisions++;
    metric.decisionMilliseconds+=row.decidedAt-row.createdAt;
   }
  }
  return {windowHours:24,categories,duplicateDecisionsSinceStart:this.duplicateDecisions};
 }
 private reusedDecision(row:any,decision:unknown,applyToGroup:boolean){
  if(row?.status!=='pending'&&row?.decision===decision&&(row.applyToGroup===true)===applyToGroup){
   this.duplicateDecisions++;
   return {ok:true as const,status:row.status,reused:true};
  }
 }
 private grantsFor(row:any,core:any):Grant[]{
  if(typeof row.cwd!=='string')return [];
  const scope={botId:row.botId,cwd:row.cwd,bindingRevision:row.bindingRevision};
  const directories=this.permissions.directoryGrants(scope,row.toolName,row.input,core);
  if(directories.length||row.toolName!=='bash')return directories;
  const command=this.permissions.findCommand(scope,row.input,core);
  return command?[command]:[];
 }
 async decide(value:unknown,assertReviewer:()=>void=()=>{},approvalDevice?:ApprovalDevice){
  return this.applyDecision(value,assertReviewer,approvalDevice);
 }
 private async applyDecision(value:unknown,assertReviewer:()=>void,approvalDevice?:ApprovalDevice,automatic?:()=>Grant[]):Promise<{ok:true;status:string;reused?:boolean}>{
  const early=record(value);const approvalId=typeof early.id==='string'?early.id:'';
  const previous=approvalId?this.decisionTail.get(approvalId):undefined;
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});
  const mine=Promise.resolve(previous).catch(()=>{}).then(()=>gate);
  if(approvalId)this.decisionTail.set(approvalId,mine);
  try{
   if(previous)await previous.catch(()=>{});

  assertReviewer();
  if(this.store.workPaused())throw new KTeamError('team_paused',409);
  const input=record(value);fields(input,['id','expectedHash','decision','applyToGroup']);if(input.applyToGroup!==undefined&&typeof input.applyToGroup!=='boolean')throw new KTeamError('invalid_input');const applyToGroup=input.applyToGroup===true;const id=text(input.id,'approval_id'),hash=text(input.expectedHash,'expected_hash');if(!['allow_once','allow_window','allow_application','allow_file','allow_always','allow_directory','allow_directory_routine','deny'].includes(String(input.decision)))throw new KTeamError('invalid_input');const prior=this.store.operation(id);if(!id.startsWith('tool-approval:')||!prior||prior.hash!==hash)throw new KTeamError('tool_approval_changed',409);if(applyToGroup&&(!prior.directoryGroupScope||!['allow_directory','allow_directory_routine'].includes(String(input.decision))))throw new KTeamError('invalid_input');if(prior.status!=='pending'){const reused=this.reusedDecision(prior,input.decision,applyToGroup);if(reused)return reused;throw new KTeamError('tool_approval_expired',409);}if(prior.customAsk&&input.decision!=='allow_once'&&input.decision!=='deny')throw new KTeamError('tool_permission_once_required',409);const current=this.pending.get(id)??(prior.durable&&this.durableGuard?{record:prior,assertCurrent:async()=>{await this.validateDurablePolicy(prior);await this.durableGuard!(prior);},resolve:(_allowed:boolean)=>{}}:undefined);if(!current||prior.expiresAt<=Date.now()||this.closed)throw new KTeamError('tool_approval_expired',409);try{await current.assertCurrent();if(input.decision!=='deny')await this.assertMailAuthority(prior);}catch(error){if(error instanceof KTeamError&&[403,409].includes(error.status)){const actual=this.store.operation(id);if(actual?.status==='pending')this.store.saveOperation({...actual,status:'cancelled',reason:'scope_changed',cancelledAt:Date.now()},actual.revision);current.resolve(false);}throw error;}if((!prior.durable&&this.pending.get(id)!==current)||this.store.operation(id)?.revision!==prior.revision||this.closed||Date.now()>=prior.expiresAt){const reused=this.reusedDecision(this.store.operation(id),input.decision,applyToGroup);if(reused)return reused;throw new KTeamError('tool_approval_expired',409);}const access=prior.durable?prior.directoryAccess:('directoryAccess' in current?current.directoryAccess:undefined);const accesses=prior.directoryAccesses??(access?[access]:[]);if(input.decision!=='deny'&&prior.commandAccess&&!commandAccessCurrent(prior.commandAccess)){this.store.saveOperation({...prior,status:'cancelled',reason:'tool_command_changed',cancelledAt:Date.now()},prior.revision);current.resolve(false);throw new KTeamError('tool_command_changed',409);}if(input.decision!=='deny'&&input.decision!=='allow_once'&&input.decision!=='allow_window'&&input.decision!=='allow_application'&&input.decision!=='allow_file'&&(prior.highRisk||prior.inspectionRequired||prior.toolName===computerUseTool||prior.toolName==='bash'&&!readOnlyNetworkAllowed(String(prior.input?.command??''),[])))throw new KTeamError('tool_permission_once_required',409);if(['allow_directory','allow_directory_routine'].includes(String(input.decision))&&(prior.fileMutation||!accesses.length||accesses.some((access:DirectoryAccess)=>!directoryAccessCurrent(access))))throw new KTeamError('tool_directory_changed',409);const targets=applyToGroup?await this.assertGroup(prior):[{botId:prior.botId,bindingRevision:prior.bindingRevision}];if(this.store.operation(id)?.revision!==prior.revision||this.closed||Date.now()>=prior.expiresAt){const reused=this.reusedDecision(this.store.operation(id),input.decision,applyToGroup);if(reused)return reused;throw new KTeamError('tool_approval_expired',409);}
  assertReviewer();
  if(this.store.workPaused())throw new KTeamError('team_paused',409);
  if(input.decision!=='deny')this.assertFileVersion(prior);
  if(input.decision!=='deny'){
   this.assertRemovalBatch(prior);
   if(prior.fileMutation)this.assertFileMutation(await sharedRuntime(),prior);
  }
  if(input.decision==='allow_file'){
   if(approvalDevice)throw new KTeamError('mobile_approval_scope_forbidden',403);
   if(!prior.fileMutation)throw new KTeamError('tool_permission_once_required',409);
  }
  if(input.decision==='allow_window'||input.decision==='allow_application'){
   if(!prior.durable||prior.toolName!==computerUseTool||!prior.windowApproval)throw new KTeamError('tool_permission_once_required',409);
   this.assertWindowCurrent(prior.windowApproval);
  }
  let applicationSigning:ApplicationSigningIdentity|undefined;
  if(input.decision==='allow_application'){
   if(approvalDevice)throw new KTeamError('mobile_approval_scope_forbidden',403);
   const displayed=prior.applicationSigning as ApplicationSigningIdentity|undefined;
   if(!displayed)throw new KTeamError('tool_permission_once_required',409);
   applicationSigning=this.signingIdentity(prior.windowApproval,displayed.signer);
   if(applicationSigning?.bundleId!==displayed.bundleId)throw new KTeamError('tool_approval_changed',409);
  }
  const allowed=input.decision!=='deny';
  const grantDirectory=['allow_directory','allow_directory_routine'].includes(String(input.decision));
  assertReviewer();
  if(this.store.operation(id)?.revision!==prior.revision||this.closed||this.store.workPaused()||Date.now()>=prior.expiresAt){
   const reused=this.reusedDecision(this.store.operation(id),input.decision,applyToGroup);
   if(reused)return reused;
   throw new KTeamError('tool_approval_changed',409);
  }
  this.store.transaction(()=>{
   const applicationGrant=applicationSigning?this.permissions.rememberApplication(prior.botId,applicationSigning,prior.windowAppName):undefined;
   const fileGrant=input.decision==='allow_file'?this.permissions.rememberFile(prior.botId,prior.fileMutation):undefined;
   const grants:Grant[]=automatic?.()??[];
   if(automatic&&!grants.length)throw new KTeamError('tool_approval_changed',409);
   if(applicationGrant)grants.push(applicationGrant);
   if(fileGrant)grants.push(fileGrant);
   if(grantDirectory)for(const target of targets)for(const directory of accesses)
    grants.push(this.permissions.rememberDirectory({botId:target.botId,cwd:prior.cwd,bindingRevision:target.bindingRevision},directory,input.decision==='allow_directory_routine'?'routine':'files'));
   if(input.decision==='allow_always'){
    if(!prior.canAlways)throw new KTeamError('tool_permission_once_required',409);
    const scope={botId:prior.botId,cwd:prior.cwd,bindingRevision:prior.bindingRevision};
    grants.push(prior.commandAccess?this.permissions.rememberCommand(scope,prior.commandAccess,prior.display):this.permissions.remember(scope,prior.toolName));
   }
   const decidedAt=Date.now();
   const windowGrant=input.decision==='allow_window'&&prior.windowApproval&&approvedApplication(prior.windowApproval);
   const relatedAuthorizationIds=windowGrant?this.windowGrant(prior,decidedAt):linkApproval(this.store,prior,grants);
   this.store.saveOperation({...prior,status:allowed?'allowed':'denied',decision:input.decision,decidedAt,approvalDevice,
    relatedAuthorizationIds,automaticGrant:automatic?true:undefined,
    applicationGrantId:applicationGrant?.id,fileGrantId:fileGrant?.id,applyToGroup,grantedBotIds:allowed&&grantDirectory?targets.map(target=>target.botId):undefined},prior.revision);
   if(windowGrant)this.rememberWindowApproval(prior.windowApproval,id);
  });
  current.resolve(allowed);
  if(input.decision==='deny'&&access&&!prior.fileMutation){
   for(const other of [...this.pending.values()]){
    if(this.directoryGroup(other.record)!==this.directoryGroup(prior))continue;
    const actual=this.store.operation(other.record.id);
    if(actual?.status==='pending'){
     this.store.saveOperation({...actual,status:'denied',decision:'deny',decidedAt:Date.now(),directoryDecisionFrom:id},actual.revision);
     other.resolve(false);
    }
   }
  }
  if(grantDirectory||input.decision==='allow_always'){
   const core=await sharedRuntime(),rows=[...this.pending.values()].map(value=>value.record).concat(this.store.operationsWithPrefix('tool-approval:').filter(value=>value.durable&&value.status==='pending'));
   for(const other of rows){
    if(other.id===id||!targets.some(target=>target.botId===other.botId&&target.bindingRevision===other.bindingRevision)||other.requireFreshApproval||other.customAsk||typeof other.cwd!=='string')continue;
    const resolve=()=>this.grantsFor(other,core);
    if(!resolve().length)continue;
    try{await this.applyDecision({id:other.id,expectedHash:other.hash,decision:'allow_once'},()=>{},undefined,resolve);}catch{/* Changed scope, policy or expired calls stay unapproved. */}
   }
  }
  if(applicationSigning||input.decision==='allow_file')await this.reconcilePendingPolicy().catch(()=>{/* The grant is already saved. */});
  return {ok:true,status:allowed?'allowed':'denied'};
 
  }catch(error){
   if(error instanceof KTeamError&&error.code==='operation_conflict'&&approvalId){
    const reused=this.reusedDecision(this.store.operation(approvalId),early.decision,early.applyToGroup===true);
    if(reused)return reused;
    throw new KTeamError('tool_approval_changed',409);
   }
   throw error;
  }finally{
   release();
   if(approvalId&&this.decisionTail.get(approvalId)===mine)this.decisionTail.delete(approvalId);
  }
}
 private async validateDurablePolicy(approval:any,reviewableRuntimeUpgrade=false){
  if((approval.directoryAccesses??(approval.directoryAccess?[approval.directoryAccess]:[])).some((access:DirectoryAccess)=>!directoryAccessCurrent(access)))throw new KTeamError('tool_directory_changed',409);
  if(approval.commandAccess&&!commandAccessCurrent(approval.commandAccess))throw new KTeamError('tool_command_changed',409);
  const core=await sharedRuntime(),rules=core.mergeRules(await core.loadSettings(approval.sessionCwd??approval.cwd));
  if((!reviewableRuntimeUpgrade&&await runtimeArtifactRevision()!==approval.runtimeRevision)||createHash('sha256').update(JSON.stringify(rules)).digest('hex')!==approval.permissionFingerprint||await runtimeIntegrationRevision()!==approval.settingsRevision||this.permissions.revision(approval)!==approval.permissionEpoch)throw new KTeamError('tool_approval_changed',409);
  if((await modelIdentity(approval.modelId)).fingerprint!==approval.modelFingerprint)throw new KTeamError('model_binding_changed',409);
 }
 async prepareDurable(scope:any,toolName:string,input:Record<string,unknown>,facts:any,decision:string,permission:unknown,onWait:(approval:any)=>Promise<void>,assertCurrent:()=>Promise<void>){
  if(this.closed)throw new KTeamError('tool_approval_expired',409);
  await assertCurrent();const core=await sharedRuntime(),serialized=JSON.stringify(input,null,2);
  if(Buffer.byteLength(serialized)>64*1024)throw new KTeamError('tool_approval_input_too_large',413);
  // The receipt binds the reviewed execution plan without changing the original tool intent.
  const receipt=facts.spaceReceipt;
  if(receipt!==undefined){facts={...facts};delete facts.spaceReceipt;}
  const id='tool-approval:'+createHash('sha256').update(JSON.stringify([scope.jobId,facts.batchId,facts.index])).digest('hex');
  const intent=createHash('sha256').update(JSON.stringify([scope.roomId,scope.botId,scope.jobId,scope.bindingRevision,scope.profileRevision,toolName,input,facts])).digest('hex');
  const prior=this.store.operation(id);
  if(prior){
   if(decision==='deny')return false;
   if((prior.directoryAccesses??(prior.directoryAccess?[prior.directoryAccess]:[])).some((access:DirectoryAccess)=>!directoryAccessCurrent(access)))throw new KTeamError('tool_directory_changed',409);
   if(prior.commandAccess&&!commandAccessCurrent(prior.commandAccess))throw new KTeamError('tool_command_changed',409);
   const reviewed=prior.decision==='policy_allow'&&typeof facts.runtimeRevision==='string'&&prior.policyReviewRevision===facts.runtimeRevision;
   const reviewIntent=reviewed?createHash('sha256').update(JSON.stringify([scope.roomId,scope.botId,scope.jobId,scope.bindingRevision,scope.profileRevision,toolName,input,{...facts,runtimeRevision:prior.runtimeRevision}])).digest('hex'):undefined;
   if(!prior.durable||prior.intent!==intent&&prior.intent!==reviewIntent||prior.expiresAt<=Date.now())throw new KTeamError('tool_approval_changed',409);
   if(prior.status==='pending')throw core.toolApprovalPause(id);
   if(!['allowed','denied'].includes(prior.status))throw new KTeamError('tool_approval_result_unknown',409);
   if(!this.durableGuard)throw new KTeamError('tool_approval_expired',409);
   if(prior.decision==='policy_allow'){
    if(!reviewed||decision!=='allow')throw new KTeamError('tool_approval_changed',409);
    await this.validateDurablePolicy({...prior,runtimeRevision:prior.policyReviewRevision});
   }
   if(prior.decision==='policy_managed_create'&&
      (decision!=='prompt'||!managedFileCreation(core,toolName,input,scope.cwd,scope.managedCreateWorkspace)))
    throw new KTeamError('tool_file_changed',409);
   await this.durableGuard(prior);await assertCurrent();
   if(prior.status==='allowed')await this.assertMailAuthority(prior);
   const current=this.store.operation(id);if(current.revision!==prior.revision||Date.now()>=prior.expiresAt)throw new KTeamError('tool_approval_changed',409);
   if(prior.status==='allowed'){
    if(prior.spaceReceipt!==receipt)throw new KTeamError('tool_file_changed',409);
    this.assertRemovalBatch(prior);
    this.assertFileVersion(prior);
    const file=this.assertFileMutation(core,prior);
    if(prior.decision==='allow_file'&&(!file||this.permissions.findFile(scope.botId,file)?.id!==prior.fileGrantId))
     throw new KTeamError('tool_approval_changed',409);
    if(prior.decision==='allow_window'&&(!prior.windowApproval||
       this.windowApproval(scope,input,facts,'running',!approvedApplication(prior.windowApproval))?.id!==prior.windowApproval.id))throw new KTeamError('tool_approval_changed',409);
    if(prior.decision==='policy_cua_grant'){
     const window=toolName===computerUseTool&&this.windowApproval(scope,input,facts);
     if(!window||!approvedApplication(window)||window.id!==prior.reusedWindowGrant||
        !(prior.applicationGrantId?this.applicationGrant(scope.botId,window,prior.applicationGrantId):this.windowApprovalGranted(window)))
      throw new KTeamError('tool_approval_changed',409);
    }
    if(prior.decision==='allow_application'){
     const window=toolName===computerUseTool&&this.windowApproval(scope,input,facts);
     if(!window||window.id!==prior.windowApproval?.id||!prior.applicationGrantId||
        !this.applicationGrant(scope.botId,window,prior.applicationGrantId))throw new KTeamError('tool_approval_changed',409);
    }
    if(prior.approvalDevice){
     if(!this.assertApprovalDevice)throw new KTeamError('tool_approval_changed',409);
     this.assertApprovalDevice(prior.approvalDevice);
    }
   }
   this.store.saveOperation({...prior,status:'executing'},prior.revision);
   return prior.decision==='policy_managed_create'?undefined:prior.status==='allowed';
  }
  if(decision!=='prompt'||permission==='safe')return undefined;
  if(!facts.customAsk&&managedFileCreation(core,toolName,input,scope.cwd,scope.managedCreateWorkspace))return undefined;
  const expiresAt=Math.min(Date.now()+3600000,scope.deadline??Infinity);
  const access=this.applyCustomAsk(this.access(core,scope,toolName,input,facts.requireFreshApproval===true),facts.customAsk);
  const directoryGroupScope=await this.groupScope(scope,access),mail=await this.mailChange(toolName,input);await assertCurrent();
  const target=!facts.customAsk&&toolName===computerUseTool&&!access.riskTags.includes('sensitive-access')
   ?this.windowApproval(scope,input,facts):undefined;
  if(target&&(this.windowApprovalGranted(target)||this.applicationGrant(scope.botId,target)))return true;
  const windowDetails=this.windowApprovalDetails(core,target);
  const display=await this.mailDisplay(core,toolName,input,serialized);
  const record={id,...scope,...facts,spaceReceipt:receipt,...access,...windowDetails,...this.fileChange(toolName,input,access.directoryAccess),...mail,...(directoryGroupScope?{displayRoomId:directoryGroupScope.roomId,directoryGroupScope}:{}),durable:true,intent,toolName,input:structuredClone(input),display,status:'pending',createdAt:Date.now(),expiresAt};
  record.hash=createHash('sha256').update(JSON.stringify(record)).digest('hex');
  const run=this.approvalRun(scope);
  const budgetId='tool-approval-budget:'+run.id;
  const cleanupVersions=access.removalBatch;
  const effectId=cleanupVersions&&'tool-approval-effect:'+createHash('sha256').update(JSON.stringify([
   run.id,scope.roomId,scope.botId,scope.bindingRevision,scope.profileRevision,scope.cwd,
   [...cleanupVersions].sort(([first],[second])=>first!.localeCompare(second!)),
  ])).digest('hex');
  const saved=this.store.transaction(()=>{
   if(effectId&&this.store.operation(effectId))return undefined;
   const budget=run.unattended?this.store.operation(budgetId):undefined;
   if(run.unattended&&(budget?.count??0)>=3)return undefined;
   const created=this.store.saveOperation(record,0);
   if(effectId)this.store.saveOperation({id:effectId,approvalId:id,createdAt:record.createdAt},0);
   if(run.unattended)this.store.saveOperation({id:budgetId,count:(budget?.count??0)+1,createdAt:record.createdAt},budget?.revision??0);
   return created;
  });
  if(!saved)return false;
  try{await onWait(saved);}catch(error){const current=this.store.operation(id);this.store.saveOperation({...current,status:'cancelled',reason:'handoff_unavailable',cancelledAt:Date.now()},current.revision);throw error;}
  throw core.toolApprovalPause(id);
 }
 async reconcilePendingPolicy(reviewableRuntimeUpgrade=false){
  if(!this.durableGuard||this.closed)return;
  const core=await sharedRuntime(),activeRevision=await runtimeArtifactRevision();
  for(const row of this.store.operationsWithPrefix('tool-approval:').filter(row=>row.durable&&!row.customAsk&&row.status==='pending'&&
   (['bash','write','edit'].includes(row.toolName)||row.toolName===computerUseTool)&&row.expiresAt>Date.now()&&this.store.job(row.jobId)?.state==='waiting')){
   try{
    await this.durableGuard(row);
    const context=await this.policyScope?.(row);
    const terminal=row.toolName==='bash'&&typeof row.input?.command==='string'?analyzeTerminalCommand(row.input.command):undefined;
    const spaceScript=row.toolName==='bash'&&!row.requireFreshApproval&&typeof row.input?.command==='string'&&spacePythonCandidate(row.input.command);
    const ordinaryQuery=verifiableApprovalQuery(core,row.toolName,row.input??{},context?.approvedProbeUrls,terminal);
    const reviewable=ordinaryQuery||spaceScript;
    const diagnostic=terminal?.diagnostic;
    const potentiallyDeferred=row.toolName==='bash'&&typeof row.input?.command==='string'&&
     (context?.unattended||terminal?.kind==='retry'||applicationDiscovery(row.input.command,row.cwd)||diagnostic?.device||diagnostic?.enterprise||!!terminalDevicePairing(row.input.command)||terminalEnterpriseApproval(row.input.command)||terminalEnterpriseReadRequest(row.input.command));
    const access=this.access(core,row,row.toolName,row.input??{},row.requireFreshApproval===true,terminal);
    const creation=row.resource?.version==='missing'&&managedFileCreation(core,row.toolName,row.input,row.cwd,context?.managedCreateWorkspace);
    const refreshFile=!!access.fileMutation&&!row.fileMutation;
    const fileGrant=access.fileMutation&&this.permissions.findFile(row.botId,access.fileMutation);
    const window=row.toolName===computerUseTool&&!row.requireFreshApproval&&
     !access.riskTags.includes('sensitive-access')?this.windowApproval(row,row.input??{},row,'waiting'):undefined;
    const refreshWindow=window&&(!row.windowApproval||approvedApplication(window)&&!approvedApplication(row.windowApproval));
    const reusedApplication=this.applicationGrant(row.botId,window);
    const reuseWindow=window&&approvedApplication(window)&&this.windowApprovalGranted(window);
    const addApplicationOption=window&&!row.applicationSigning&&row.windowApproval?.id===window.id?this.signingIdentity(window):undefined;
    const invalidTarget=row.toolName===computerUseTool&&invalidIndexedComputerTarget(row.input??{});
    if(!reviewable&&!potentiallyDeferred&&!creation&&!refreshFile&&!fileGrant&&!refreshWindow&&!reusedApplication&&!reuseWindow&&!addApplicationOption&&!invalidTarget&&(!access.canAlways||row.requireFreshApproval))continue;
    const guard=async()=>{await this.validateDurablePolicy(row,reviewableRuntimeUpgrade&&(reviewable||potentiallyDeferred));await this.durableGuard!(row);};
    await guard();
    if(invalidTarget){
     const current=this.store.operation(row.id);
     if(!this.closed&&!this.store.workPaused()&&current?.status==='pending'&&current.revision===row.revision&&
        current.expiresAt>Date.now()&&this.store.job(row.jobId)?.state==='waiting'){
      this.store.saveOperation({...current,status:'denied',decision:'policy_invalid_input'},current.revision);
     }
     continue;
    }
    const harness=await createHarness({...context,recoveryReview:row.requireFreshApproval===true,workspace:row.sessionCwd??row.cwd,
     permissions:{store:this.permissions,botId:row.botId,bindingRevision:row.bindingRevision},signal:AbortSignal.timeout(10000),assertCurrent:guard});
    const decision=await harness.registryOptions.permissionManager.check(row.toolName,row.input);
    const receipt=spaceScript?harness.spaceReceipt(row.input.command,row.cwd):undefined;
    if(spaceScript&&!ordinaryQuery&&!receipt)continue;
    const deferred=potentiallyDeferred&&decision==='deny'&&!!harness.registryOptions.permissionManager.denialMessage(row.toolName,row.input);
    if(!deferred&&(decision==='deny'||reviewable&&decision!=='allow'))continue;
    // A different runtime can retire an unsafe request here, but may never use
    // that eligibility to grant permission or broaden an existing approval.
    if(!deferred&&reviewableRuntimeUpgrade&&!reviewable&&row.runtimeRevision!==activeRevision)continue;
    await guard();
    const current=this.store.operation(row.id);
    if(this.closed||this.store.workPaused()||current?.status!=='pending'||current.revision!==row.revision||
     current.expiresAt<=Date.now()||this.store.job(row.jobId)?.state!=='waiting')continue;
    if(deferred){
     this.store.saveOperation({...current,status:'denied',decision:'policy_replan',reason:'automation_action_unverified',policyReviewRevision:activeRevision,
      policyReconciledAt:new Date().toISOString()},current.revision);
     continue;
    }
    if(creation&&decision==='prompt'&&harness.canCreateManagedFile(row.toolName,row.input)){
     this.store.saveOperation({...current,status:'allowed',decision:'policy_managed_create'},current.revision);
     continue;
    }
    const activeApplication=reusedApplication&&this.applicationGrant(row.botId,window,reusedApplication.id);
    if(decision==='prompt'&&window&&approvedApplication(window)&&(activeApplication||this.windowApprovalGranted(window))){
     this.store.transaction(()=>{
      const priorId=this.store.operation(window.id)?.approvalId;
      const prior=priorId&&this.store.operation(priorId);
      const relatedAuthorizationIds=activeApplication?linkApproval(this.store,current,[activeApplication]):
       prior?.relatedAuthorizationIds?.length?linkApproval(this.store,current,[{id:prior.relatedAuthorizationIds[0],botId:prior.botId,createdAt:new Date(prior.decidedAt).toISOString()}],prior.expiresAt):[];
      this.store.saveOperation({...current,status:'allowed',decision:'policy_cua_grant',reusedWindowGrant:window.id,relatedAuthorizationIds,applicationGrantId:activeApplication?activeApplication.id:undefined},current.revision);
     });
     continue;
    }
    if((refreshWindow||addApplicationOption)&&decision==='prompt'){
     const details=this.windowApprovalDetails(core,window,addApplicationOption);
     if(details){
      const hash=createHash('sha256').update(JSON.stringify([current.hash,details])).digest('hex');
      this.store.saveOperation({...current,...details,hash},current.revision);
     }
     continue;
    }
    if(refreshFile&&decision==='prompt'){
     const details={...access,...this.fileChange(row.toolName,row.input,access.directoryAccess),directoryGroupScope:undefined};
     const hash=createHash('sha256').update(JSON.stringify([current.hash,details])).digest('hex');
     this.store.saveOperation({...current,...details,hash},current.revision);
     continue;
    }
    if(decision==='allow'){
     const details=fileGrant?{...access,...this.fileChange(row.toolName,row.input,access.directoryAccess),directoryGroupScope:undefined}:{};
     this.store.transaction(()=>{
      const relatedAuthorizationIds=linkApproval(this.store,current,fileGrant?[fileGrant]:this.grantsFor(current,core));
      this.store.saveOperation({...current,...details,status:'allowed',decision:'policy_allow',relatedAuthorizationIds,spaceReceipt:receipt,policyReviewRevision:activeRevision,policyReconciledAt:new Date().toISOString()},current.revision);
     });
    }
    else if(JSON.stringify([current.canAlways,current.highRisk,current.directoryAccesses,current.commandAccess,current.reason,current.riskTags])!==
     JSON.stringify([access.canAlways,access.highRisk,access.directoryAccesses,access.commandAccess,access.reason,access.riskTags]))
     this.store.saveOperation({...current,...access},current.revision);
   }catch{/* Changed or unavailable scope keeps its existing approval. */}
  }
 }
 async invalidateApprovalSettings(){
  const revision=await runtimeIntegrationRevision();
  for(const row of this.store.operationsWithPrefix('tool-approval:')){
   if(!['pending','allowed'].includes(row.status)||row.settingsRevision===revision)continue;
   this.store.saveOperation({...row,status:'cancelled',reason:'approval_settings_changed',cancelledAt:Date.now()},row.revision);
   this.pending.get(row.id)?.resolve(false);
  }
 }
 async reconcileRuntimeVersion(){
  // Re-evaluate eligible requests that have never started under the current rules.
  // This writes no reusable grant and does not replay completed work.
  await this.reconcilePendingPolicy(true);
  const rows=this.store.operationsWithPrefix('tool-approval:').filter(row=>row.durable&&row.status==='pending'&&typeof row.runtimeRevision==='string'&&this.store.job(row.jobId)?.state==='waiting'&&this.store.operation(this.store.job(row.jobId)?.currentHandoffId)?.approvalId===row.id);
  if(!rows.length)return;const currentVersion=await runtimeArtifactRevision();
  for(const row of rows){if(row.runtimeRevision===currentVersion)continue;const current=this.store.operation(row.id);if(current?.status==='pending'&&current.revision===row.revision)this.store.saveOperation({...current,status:'cancelled',reason:'runtime_changed_before_execution',cancelledAt:Date.now()},current.revision);}
 }
 finishDurable(jobId:string,batchId:string,index:number,ok?:boolean){
  const id='tool-approval:'+createHash('sha256').update(JSON.stringify([jobId,batchId,index])).digest('hex'),prior=this.store.operation(id);
  if(!prior?.durable||prior.status!=='executing')return;
  this.store.transaction(()=>{
   const finishedAt=Date.now();
   const windowGrant=ok===true&&prior.decision==='allow_window'&&prior.windowApproval&&!approvedApplication(prior.windowApproval);
   const relatedAuthorizationIds=windowGrant?this.windowGrant(prior,finishedAt):prior.relatedAuthorizationIds;
   this.store.saveOperation({...prior,status:'completed',executionResult:typeof ok==='boolean'?(ok?'completed':'failed'):undefined,finishedAt,relatedAuthorizationIds},prior.revision);
   if(windowGrant)this.rememberWindowApproval(prior.windowApproval,id);
  });
 }
 close(){this.closed=true;for(const p of [...this.pending.values()])p.resolve(false);}
}
