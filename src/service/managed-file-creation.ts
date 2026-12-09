import {lstatSync,realpathSync,statSync} from 'node:fs';
import {relative,resolve} from 'node:path';
import {fileTarget,insideDirectory,sensitiveFileInvocation} from './directory-access.js';

export type ManagedFileCreation={root:string;path:string;dev:string;ino:string};

export function managedFileCreation(core:any,name:string,input:Record<string,unknown>,cwd:string,workspace?:string):ManagedFileCreation|undefined{
 if(name!=='write'||!workspace||resolve(cwd)!==workspace||typeof input.content!=='string')return;
 const path=fileTarget(name,input,cwd);
 if(!path||path===workspace||!insideDirectory(workspace,path)||
    sensitiveFileInvocation(core,name,{file_path:path},cwd)||core.isSensitiveToolInvocation(name,input))return;
 try{lstatSync(path);return;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return;}
 try{
  if(realpathSync(workspace)!==workspace)return;
  const stat=statSync(workspace,{bigint:true});
  if(stat.isDirectory())return {root:workspace,path,dev:String(stat.dev),ino:String(stat.ino)};
 }catch{/* The directory changed. */}
}

export function managedCreationCurrent(target:ManagedFileCreation){
 try{
  const stat=statSync(target.root,{bigint:true});
  return relative(target.root,target.path)!==''&&stat.isDirectory()&&String(stat.dev)===target.dev&&
   String(stat.ino)===target.ino&&realpathSync(target.root)===target.root;
 }catch{return false;}
}
