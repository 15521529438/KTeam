import {savePermission} from './tool-lifecycle.js';
import {computerUseTool,type ApplicationSigningIdentity} from './tool-approval-policy.js';
import type {FileMutation,FileOperation} from './file-mutation-approval.js';
import {toolDirectoryAccesses} from './tool-access.js';
import {commandAccess,commandAccessCurrent,type CommandAccess} from './terminal-access.js';
import {rawTerminalRequiresConfirmation} from './terminal-permissions.js';
import {directoryAccess,directoryAccessCurrent,sensitiveFileInvocation,fileTarget,canonicalFile,insideDirectory,type DirectoryAccess} from './directory-access.js';
import {createHash,randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {TeamStore} from './team-store.js';
import {KTeamError,record,fields,text} from '../errors.js';
export type PermissionScope={botId:string;cwd:string;bindingRevision?:number};
type ApplicationGrant=ApplicationSigningIdentity&{id:string;kind:'application';botId:string;appName?:string;toolName:string;createdAt:string;revokedAt?:string};
type FileGrant={id:string;kind:'file';botId:string;path:string;operation:FileOperation;parent:FileMutation['parent'];toolName:string;createdAt:string;revokedAt?:string};
export function persistentToolEligible(core:any,name:string,input:Record<string,unknown>){if(name==='send_imessage')return false;return name!==computerUseTool&&!sensitiveFileInvocation(core,name,input,String(input.workdir??process.cwd()))&&!['export_redacted_evidence','backup_database','send_mail','send_connected_mail','install_skill','uninstall_skill'].includes(name)&&!core.isSensitiveToolInvocation(name,input)&&!(name==='bash'&&rawTerminalRequiresConfirmation(core,String(input.command??'')));}
/** Human grants only: creation is private to the live approval decision path. */
export class ToolPermissions{
 constructor(private store:TeamStore){this.restoreTerminalDirectories();}
 currentDirectories(botId:string):{access:DirectoryAccess;routine:boolean}[]{
  return this.store.stateEntries('tool-directory-permission:').flatMap(({value:g})=>
   g?.kind==='directory'&&g.botId===botId&&!g.revokedAt&&typeof g.directory==='string'&&
   g.access?.directory===g.directory&&g.access.anchor?.path===g.directory&&directoryAccessCurrent(g.access)
    ?[{access:g.access,routine:g.operations==='routine'}]:[]);
 }
 private restoreTerminalDirectories(){
  // Old durable approvals wrote the harness cwd, even when bash ran elsewhere.
  for(const receipt of this.store.operationsWithPrefix('tool-approval:')){
   if(receipt.toolName!=='bash'||receipt.decision!=='allow_always'||!['allowed','executing','completed'].includes(receipt.status)||typeof receipt.input?.workdir!=='string'||typeof receipt.cwd!=='string')continue;
   try{
    const cwd=realpathSync(receipt.input.workdir),scope={botId:receipt.botId,cwd:realpathSync(receipt.cwd),bindingRevision:receipt.bindingRevision??undefined};
    if(cwd===scope.cwd)continue;
    const old=this.store.state<any>(this.key(scope,'bash')),target={...scope,cwd},key=this.key(target,'bash');
    if(!old||old.revokedAt||this.store.state(key))continue;
    savePermission(this.store,key,{id:randomUUID(),...this.scope(target),toolName:'bash',createdAt:new Date().toISOString(),restoredFrom:receipt.id});
   }catch{/* Missing or changed directories never receive a guessed grant. */}
  }
 }
 private scope(value:PermissionScope){return {botId:value.botId,cwd:value.cwd,bindingRevision:value.bindingRevision??null};}
 private key(scope:PermissionScope,name:string){return 'tool-permission:'+createHash('sha256').update(JSON.stringify([this.scope(scope),name])).digest('hex');}
 private epochKey(scope:PermissionScope){return 'tool-permission-epoch:'+createHash('sha256').update(JSON.stringify(this.scope(scope))).digest('hex');}
 private directoryEpoch(scope:PermissionScope){return 'directory-permission-epoch:'+JSON.stringify([scope.botId,scope.bindingRevision??null]);}
 private actorEpoch(scope:PermissionScope){return 'tool-permission-actor-epoch:'+createHash('sha256').update(scope.botId).digest('hex');}
 revision(scope:PermissionScope){return (this.store.state<number>(this.actorEpoch(scope))??0)+ (this.store.state<number>(this.epochKey(scope))??0)+(this.store.state<number>(this.directoryEpoch(scope))??0);}
 find(scope:PermissionScope,name:string,input?:Record<string,unknown>,core?:any){if(input&&core&&name==='bash'){const accesses=toolDirectoryAccesses(core,name,input,scope.cwd);if(accesses.length?accesses.some(access=>!insideDirectory(scope.cwd,access.target)):!persistentToolEligible(core,name,input))return null;}if(input&&core){const target=fileTarget(name,input,scope.cwd);if(target){const actual=canonicalFile(target),root=canonicalFile(scope.cwd);if(!actual||!root||!insideDirectory(root,actual)||sensitiveFileInvocation(core,name,input,scope.cwd))return null;}}const grant=this.store.state<any>(this.key(scope,name));if(grant&&!grant.revokedAt)return grant;
 // Human routine grants belong to the member and directory, not its selected model.
 // Exact command grants retain their binding fence; current tool policy and deny rules run first.
 return input&&core&&['bash','read','write','edit'].includes(name)&&persistentToolEligible(core,name,input)?this.list().find(value=>!value.kind&&value.botId===scope.botId&&value.toolName===name&&value.cwd===scope.cwd)??null:null;}
 remember(scope:PermissionScope,name:string){scope={...scope,cwd:realpathSync(scope.cwd)};const key=this.key(scope,name),old=this.find(scope,name);if(old)return old;const grant={id:randomUUID(),...this.scope(scope),toolName:name,createdAt:new Date().toISOString()};savePermission(this.store,key,grant);return grant;}
 private directoryKey(scope:PermissionScope,directory:string){return 'tool-directory-permission:'+createHash('sha256').update(JSON.stringify([scope.botId,scope.bindingRevision??null,directory])).digest('hex');}
 rememberDirectory(scope:PermissionScope,access:DirectoryAccess,operations:'files'|'routine'='files'){if(!directoryAccessCurrent(access))throw new KTeamError('tool_directory_changed',409);const key=this.directoryKey(scope,access.directory),old=this.store.state<any>(key);if(old&&!old.revokedAt&&(operations==='files'||old.operations==='routine')&&directoryAccessCurrent(old.access))return old;const grant={id:randomUUID(),...this.scope(scope),kind:'directory',toolName:'files',operations,directory:access.directory,access,createdAt:new Date().toISOString()};savePermission(this.store,key,grant);return grant;}
 directoryGrants(scope:PermissionScope,name:string,input:Record<string,unknown>,core:any){
  const candidates=toolDirectoryAccesses(core,name,input,scope.cwd);
  if(!candidates.length)return [];
  const grants=this.list().filter(grant=>grant.kind==='directory'&&(['read','write','edit'].includes(name)||grant.operations==='routine')&&grant.botId===scope.botId&&directoryAccessCurrent(grant.access));
  const matches=candidates.map(candidate=>directoryAccessCurrent(candidate)&&grants.find(grant=>insideDirectory(grant.directory,name==='bash'?candidate.directory:candidate.target)));
  return matches.every(Boolean)?[...new Set(matches)]:[];
 }
 findDirectory(scope:PermissionScope,name:string,input:Record<string,unknown>,core:any){return this.directoryGrants(scope,name,input,core)[0]??null;}
 private commandKey(scope:PermissionScope,access:CommandAccess){return 'tool-command-permission:'+createHash('sha256').update(JSON.stringify([this.scope({...scope,cwd:realpathSync(scope.cwd)}),access.commandHash])).digest('hex');}
 rememberCommand(scope:PermissionScope,access:CommandAccess,display=''){if(!commandAccessCurrent(access))throw new KTeamError('tool_command_changed',409);const grant={id:randomUUID(),...this.scope(scope),kind:'command',toolName:'bash',access,display,createdAt:new Date().toISOString()};savePermission(this.store,this.commandKey(scope,access),grant);return grant;}
 findCommand(scope:PermissionScope,input:Record<string,unknown>,core:any){const access=commandAccess(core,String(input.command??''),scope.cwd);if(!access)return null;const grant=this.store.state<any>(this.commandKey(scope,access));return grant&&!grant.revokedAt&&JSON.stringify(grant.access)===JSON.stringify(access)&&commandAccessCurrent(grant.access)?grant:null;}
 private applicationKey(botId:string,bundleId:string){return 'tool-application-permission:'+createHash('sha256').update(JSON.stringify([botId,bundleId])).digest('hex');}
 findApplication(botId:string,bundleId:string){
  const grant=this.store.state<ApplicationGrant>(this.applicationKey(botId,bundleId));
  return grant&&!grant.revokedAt?grant:undefined;
 }
 rememberApplication(botId:string,identity:ApplicationSigningIdentity,appName?:string){
  const old=this.findApplication(botId,identity.bundleId);
  if(old?.signer===identity.signer)return old;
  const grant:ApplicationGrant={id:randomUUID(),kind:'application',botId,appName,...identity,toolName:computerUseTool,createdAt:new Date().toISOString()};
  savePermission(this.store,this.applicationKey(botId,identity.bundleId),grant);
  return grant;
 }
 private fileKey(botId:string,operation:FileOperation,path:string){return 'tool-file-permission:'+createHash('sha256').update(JSON.stringify([botId,operation,path])).digest('hex');}
 findFile(botId:string,file:FileMutation){
  const grant=this.store.state<FileGrant>(this.fileKey(botId,file.operation,file.path));
  return grant&&!grant.revokedAt&&grant.parent.path===file.parent.path&&
   grant.parent.dev===file.parent.dev&&grant.parent.ino===file.parent.ino?grant:undefined;
 }
 rememberFile(botId:string,file:FileMutation){
  const old=this.findFile(botId,file);
  if(old)return old;
  const {operation,path,parent}=file;
  const grant:FileGrant={id:randomUUID(),botId,kind:'file',toolName:'files',operation,path,parent,createdAt:new Date().toISOString()};
  savePermission(this.store,this.fileKey(botId,operation,path),grant);
  return grant;
 }

 list(){return [...this.store.stateEntries('tool-permission:'),...this.store.stateEntries('tool-directory-permission:'),...this.store.stateEntries('tool-command-permission:'),...this.store.stateEntries('tool-application-permission:'),...this.store.stateEntries('tool-file-permission:')].map(row=>row.value).filter(v=>v&&!v.revokedAt);}
 revoke(value:unknown){
  const input=record(value);fields(input,['id']);const id=text(input.id,'permission_id');
  const grant=this.list().find(v=>v.id===id);
  if(!grant)throw new KTeamError('tool_permission_changed',409);
  const scope={...grant,bindingRevision:grant.bindingRevision??undefined};
  let key:string;
  switch(grant.kind){
   case 'application':key=this.applicationKey(scope.botId,grant.bundleId);break;
   case 'file':key=this.fileKey(scope.botId,grant.operation,grant.path);break;
   case 'directory':key=this.directoryKey(scope,grant.directory);break;
   case 'command':key=this.commandKey(scope,grant.access);break;
   default:key=this.key(scope,grant.toolName);
  }
  this.store.transaction(()=>{
   savePermission(this.store,key,{...grant,revokedAt:new Date().toISOString()});
   if(grant.kind!=='application'&&grant.kind!=='file'){
    const epoch=grant.kind==='directory'?this.directoryEpoch(scope):this.epochKey(scope);
    this.store.setState(epoch,(this.store.state<number>(epoch)??0)+1);
   }
   const actor=this.actorEpoch(scope);
   this.store.setState(actor,(this.store.state<number>(actor)??0)+1);
  });
  return {ok:true,permissions:this.list()};
 }
}
