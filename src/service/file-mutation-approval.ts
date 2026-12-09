import {lstatSync,realpathSync,statSync,type BigIntStats} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,parse,resolve} from 'node:path';
import {fileTarget,insideDirectory,sensitiveFileInvocation} from './directory-access.js';
import {literalSingleFileRemoval} from './terminal-access.js';

export type FileOperation='overwrite'|'delete';
export type FileMutation={
 operation:FileOperation;
 path:string;
 parent:{path:string;dev:string;ino:string};
 version:string;
 bytes?:string;
 force?:boolean;
};

const workspaceFile=(cwd:string,path:string)=>cwd!==parse(cwd).root&&cwd!==homedir()&&path!==cwd&&insideDirectory(cwd,path);
const infoVersion=(file:BigIntStats)=>[file.dev,file.ino,file.mtimeNs,file.ctimeNs,file.size].join(':');

export function singleRemovalInWorkspace(input:Record<string,unknown>,cwd:string){
 const removal=process.platform!=='win32'&&typeof input.command==='string'?literalSingleFileRemoval(input.command):undefined;
 if(!removal||removal.file.startsWith('~'))return;
 const path=resolve(cwd,removal.file);
 if(workspaceFile(cwd,path))return {path,force:removal.force};
}

/** Resolve one ordinary file in the current workspace. Never accept a link or special file. */
export function fileMutationTarget(core:any,toolName:string,input:Record<string,unknown>,cwd:string):FileMutation|undefined{
 const removal=toolName==='bash'?singleRemovalInWorkspace(input,cwd):undefined;
 const operation:FileOperation=removal?'delete':'overwrite';
 const path=removal?.path??(['write','edit'].includes(toolName)?fileTarget('write',input,cwd):undefined);
 if(!path||!workspaceFile(cwd,path)||sensitiveFileInvocation(core,'write',{file_path:path},cwd))return;
 try{
  const folder=dirname(path);
  if(realpathSync(folder)!==folder)return;
  const parent=statSync(folder,{bigint:true});
  if(!parent.isDirectory())return;
  const anchor={path:folder,dev:String(parent.dev),ino:String(parent.ino)};
  let file:BigIntStats;
  try{file=lstatSync(path,{bigint:true});}
  catch(error){
   if(operation==='delete'&&removal?.force&&(error as NodeJS.ErrnoException).code==='ENOENT')
    return {operation,path,parent:anchor,version:'missing',force:true};
   return;
  }
  if(!file.isFile()||file.nlink!==1n)return;
  return {operation,path,parent:anchor,version:infoVersion(file),bytes:String(file.size),force:removal?.force};
 }catch{return;}
}

export function sameFileMutation(first:FileMutation|undefined,second:FileMutation|undefined){
 return !!first&&!!second&&first.operation===second.operation&&first.path===second.path&&first.version===second.version&&
  first.parent.path===second.parent.path&&first.parent.dev===second.parent.dev&&first.parent.ino===second.parent.ino;
}
