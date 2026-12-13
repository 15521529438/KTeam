import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync,mkdirSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fields,KTeamError,record} from '../errors.js';
import type {TeamStore} from './team-store.js';

const settingsKey='kteam-space-settings';
type SavedSpace={path:string;revision:number};
export type SpaceSettings=SavedSpace&{defaultPath:string;available:boolean};

function within(parent:string,path:string){
 const child=relative(parent,path);
 return child===''||!isAbsolute(child)&&child!=='..'&&!child.startsWith('..'+sep);
}

function defaultPath(store:TeamStore){
 const home=realpathSync(homedir());
 const data=realpathSync(store.root);
 return data===join(home,'.kteam')?join(home,'KTeamSpace'):join(dirname(data),basename(data)+'-space');
}

function checkLocation(store:TeamStore,path:string){
 const home=realpathSync(homedir()),data=realpathSync(store.root);
 if(dirname(path)===path||within(path,home)||within(path,data)||within(data,path)||
  ['.kteam','.ssh','.gnupg','.aws','.codex','.config'].some(folder=>within(join(home,folder),path)))
  throw new KTeamError('space_path_invalid',409);
}

function spaceDirectory(store:TeamStore,path:string,create:boolean){
 if(!isAbsolute(path))throw new KTeamError('space_path_invalid',409);
 const target=resolve(path);
 try{
  checkLocation(store,target);
  let ancestor=target;
  while(true){
   try{lstatSync(ancestor);break;}
   catch(error){
    if(!create||(error as NodeJS.ErrnoException).code!=='ENOENT'||dirname(ancestor)===ancestor)throw error;
    ancestor=dirname(ancestor);
   }
  }
  const canonical=resolve(realpathSync(ancestor),relative(ancestor,target));
  checkLocation(store,canonical);
  if(create)mkdirSync(canonical,{recursive:true,mode:0o700});
  if(realpathSync(canonical)!==canonical||!statSync(canonical).isDirectory())throw new KTeamError('space_path_invalid',409);
  accessSync(canonical,constants.W_OK|constants.X_OK);
  return canonical;
 }catch(error){
  if(error instanceof KTeamError)throw error;
  throw new KTeamError('space_unavailable',409);
 }
}

function settings(store:TeamStore):SavedSpace{
 return store.state<SavedSpace>(settingsKey)??{path:defaultPath(store),revision:0};
}

export function initializeSpace(store:TeamStore):void{
 const current=settings(store);
 if(current.revision!==0)return;
 try{spaceDirectory(store,current.path,true);}catch{/* The app can start with an unavailable work volume. */}
}

export function spaceSettings(store:TeamStore):SpaceSettings{
 const current=settings(store);
 let available=false;
 try{available=spaceDirectory(store,current.path,false)===current.path;}catch{/* A missing volume can be replaced in settings. */}
 return {...current,defaultPath:defaultPath(store),available};
}

/** Only the currently selected Space covers shared files. Older assignments keep their own member directory. */
export function defaultWorkspaceRoot(store:TeamStore,workspace:string|undefined):string|undefined {
 if(!workspace)return;
 const root=settings(store).path;
 if(!within(root,workspace))return;
 try{if(spaceDirectory(store,root,false)===root&&realpathSync(workspace)===workspace)return root;}catch{/* A changed or unavailable directory is not trusted. */}
}

export function saveSpaceSettings(store:TeamStore,value:unknown):SpaceSettings{
 const input=record(value);fields(input,['path','expectedRevision']);
 const current=settings(store);
 if(input.expectedRevision!==current.revision)throw new KTeamError('space_settings_changed',409);
 if(typeof input.path!=='string'||input.path.length>4096||/[\u0000-\u001f\u007f]/.test(input.path))throw new KTeamError('space_path_invalid',409);
 const path=spaceDirectory(store,input.path.trim()||defaultPath(store),true);
 if(path!==current.path)store.setState(settingsKey,{path,revision:current.revision+1});
 return spaceSettings(store);
}

const component=(id:string)=>/^[a-z0-9][a-z0-9_-]{0,100}$/.test(id)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id)?id:'id-'+createHash('sha256').update(id).digest('hex').slice(0,32);

function managedDirectory(store:TeamStore,root:string,parts:string[],createRoot:boolean,createParts=true){
 try{
  if(spaceDirectory(store,root,createRoot)!==root)throw new KTeamError('space_unavailable',409);
  let path=root;
  for(const part of parts){
   path=join(path,part);
   if(createParts)try{mkdirSync(path,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
   const entry=lstatSync(path);
   if(!entry.isDirectory()||entry.isSymbolicLink()||realpathSync(path)!==path)throw new KTeamError('space_directory_changed',409);
  }
  return path;
 }catch(error){
  if(error instanceof KTeamError)throw error;
  throw new KTeamError('space_unavailable',409);
 }
}

function recoverRenamedWorkspace(store:TeamStore,key:string,parts:string[],assigned:SavedSpace){
 const home=realpathSync(homedir()),replacement=join(home,'KTeamSpace');
 if(assigned.revision!==0||assigned.path!==join(home,'KTeam Space')||defaultPath(store)!==replacement)return undefined;
 return store.transaction(()=>{
  const latest=store.state<SavedSpace>(key),current=settings(store);
  if(latest?.path!==assigned.path||latest.revision!==assigned.revision||current.path!==replacement)return undefined;
  try{lstatSync(assigned.path);return undefined;}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return undefined;}
  let path:string;
  try{path=managedDirectory(store,replacement,parts,false,false);}
  catch{return undefined;}
  store.setState(key,current);
  return path;
 });}

export function configuredWorkspace(store:TeamStore,roomId:string|undefined,explicit?:string):string|undefined{
 return explicit||(roomId&&store.settings(roomId)?.kind==='group'?store.state<{path:string}>('team-workspace:'+roomId)?.path:undefined);
}

/** Resolve the already assigned member directory without creating or rebinding it. */
export function assignedManagedWorkspace(store:TeamStore,botId:string,roomId:string,explicit?:string){
 if(configuredWorkspace(store,roomId,explicit))return;
 const group=store.settings(roomId)?.kind==='group'?roomId:undefined;
 const assigned=store.state<SavedSpace>('kteam-space-workspace:'+JSON.stringify([group??null,botId]));
 if(!assigned)return;
 const path=group?join(assigned.path,'groups',component(group),component(botId)):join(assigned.path,'bots',component(botId));
 try{if(realpathSync(path)===path&&lstatSync(path).isDirectory())return path;}catch{/* The workspace is unavailable. */}
}

/** Keep existing assignments and recover an intact workspace after the default directory rename. */
export function effectiveWorkspace(store:TeamStore,botId:string,roomId?:string,explicit?:string){
 const configured=configuredWorkspace(store,roomId,explicit);
 if(configured){
  try{const path=realpathSync(configured);if(!statSync(path).isDirectory())throw Error();return path;}
  catch{throw new KTeamError('bot_workspace_invalid');}
 }
 const group=roomId&&store.settings(roomId)?.kind==='group'?roomId:undefined;
 const parts=group?['groups',component(group),component(botId)]:['bots',component(botId)];
 const key='kteam-space-workspace:'+JSON.stringify([group??null,botId]);
 const assigned=store.state<SavedSpace>(key);
 const current=assigned??settings(store);
 let path:string;
 try{path=managedDirectory(store,current.path,parts,!assigned&&current.revision===0);}
 catch(error){
  if(assigned&&error instanceof KTeamError&&error.code==='space_unavailable'){
   const recovered=recoverRenamedWorkspace(store,key,parts,assigned);
   if(recovered)return recovered;
  }
  throw error;
 } if(!assigned)store.stateOnce(key,current);
 return path;
}

/** A host-recorded continuation may finish in the old default directory. */
export function resumeWorkspace(store:TeamStore,botId:string,roomId:string,explicit:string|undefined,priorCwd:unknown){
 if(typeof priorCwd==='string'&&!configuredWorkspace(store,roomId,explicit)&&priorCwd===realpathSync(homedir()))return priorCwd;
 return effectiveWorkspace(store,botId,roomId,explicit);
}

export function visibleWorkspace(store:TeamStore,botId:string,roomId?:string,explicit?:string){
 try{return effectiveWorkspace(store,botId,roomId,explicit);}catch{return undefined;}
}

export type WorkspaceReport={
 available:boolean;
 configured:boolean;
 managed:boolean;
 label:string;
 path?:string;
 reason:'ready'|'external'|'missing'|'space_unavailable'|'changed'|'invalid';
 recoverable:'none'|'recreate'|'space_settings'|'choose_directory';
};

function look(path:string):'ready'|'missing'|'changed'|'invalid'{
 try{
  const entry=lstatSync(path);
  if(entry.isSymbolicLink()||!entry.isDirectory())return 'changed';
  if(realpathSync(path)!==resolve(path))return 'changed';
  accessSync(path,constants.X_OK);
  return 'ready';
 }catch(error){
  return (error as NodeJS.ErrnoException).code==='ENOENT'?'missing':'invalid';
 }
}

/** Read-only check. It does not create directories, follow links, or rebind an assignment. */
export function describeAssignedWorkspace(store:TeamStore,botId:string,roomId?:string,explicit?:string):WorkspaceReport{
 const configuredPath=configuredWorkspace(store,roomId,explicit);
 if(configuredPath){
  const looked=look(configuredPath),label=explicit?'成员指定目录':'群组指定目录';
  if(looked==='ready')return {available:true,configured:true,managed:false,label,path:realpathSync(configuredPath),reason:'ready',recoverable:'none'};
  if(looked==='missing')return {available:false,configured:true,managed:false,label,reason:'missing',recoverable:'choose_directory'};
  if(looked==='changed')return {available:false,configured:true,managed:false,label,reason:'changed',recoverable:'none'};
  return {available:false,configured:true,managed:false,label,reason:'invalid',recoverable:'none'};
 }
 const group=roomId&&store.settings(roomId)?.kind==='group'?roomId:undefined;
 const parts=group?['groups',component(group),component(botId)]:['bots',component(botId)];
 const assigned=store.state<SavedSpace>('kteam-space-workspace:'+JSON.stringify([group??null,botId]));
 const root=(assigned??settings(store)).path,rootLook=look(root),label='KTeam Space';
 if(rootLook==='missing')return {available:false,configured:false,managed:true,label,reason:'space_unavailable',recoverable:'space_settings'};
 if(rootLook!=='ready')return {available:false,configured:false,managed:true,label,reason:rootLook==='changed'?'changed':'space_unavailable',recoverable:'none'};
 const path=join(root,...parts),member=look(path);
 if(member==='ready')return {available:true,configured:false,managed:true,label,path:realpathSync(path),reason:'ready',recoverable:'none'};
 if(member==='missing')return {available:false,configured:false,managed:true,label,path,reason:'missing',recoverable:'recreate'};
 if(member==='changed')return {available:false,configured:false,managed:true,label,reason:'changed',recoverable:'none'};
 return {available:false,configured:false,managed:true,label,reason:'invalid',recoverable:'none'};
}
