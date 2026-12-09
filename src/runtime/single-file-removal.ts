import {spawnSync} from 'node:child_process';
import {basename,join} from 'node:path';
import {lstatSync,mkdirSync,mkdtempSync,realpathSync,readdirSync,rmdirSync} from 'node:fs';
import type {FileMutation} from '../service/file-mutation-approval.js';

// Resolve the relative filename in the verified directory, with no shell.
const unlinkFile=`
const fs=require('node:fs');
const [dev,ino,name,version,force,archive]=process.argv.slice(1);
const parent=fs.statSync('.',{bigint:true});
if(String(parent.dev)!==dev||String(parent.ino)!==ino)process.exit(2);
const file='./'+name;
try{
 const before=fs.lstatSync(file,{bigint:true});
 const current=[before.dev,before.ino,before.mtimeNs,before.ctimeNs,before.size].join(':');
 if(!before.isFile()||before.nlink!==1n||current!==version)process.exit(2);
 if(archive){
  fs.renameSync(file,archive);
  const moved=fs.lstatSync(archive,{bigint:true});
  if(moved.dev!==before.dev||moved.ino!==before.ino||moved.mtimeNs!==before.mtimeNs||moved.size!==before.size){
   try{fs.linkSync(archive,file);fs.unlinkSync(archive);}catch{}
   process.exit(2);
  }
 }else fs.unlinkSync(file);
}catch(error){
 if(error.code!=='ENOENT'||force!=='true')process.exit(1);
}
`;

export function removeOneWorkspaceFile(target:FileMutation,recovery?:{root:string;run:string}){
 let staging:string|undefined,archive:string|undefined;
 if(recovery&&target.version!=='missing'){
  try{
   if(realpathSync(recovery.root)!==recovery.root||!/^[a-f\d]{64}$/.test(recovery.run))throw Error();
   const parent=join(recovery.root,'recovered-workspace-files'),directory=join(parent,recovery.run);
   for(const path of [parent,directory]){
    try{mkdirSync(path,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    const info=lstatSync(path);
    if(!info.isDirectory()||realpathSync(path)!==path||info.uid!==process.getuid?.()||(info.mode&0o077))throw Error();
   }
   const previous=readdirSync(directory);
   if(previous.length>=32)return {code:1,text:'Error: 本次自动化的可恢复清理范围已用完。原文件保留，请在结果中列出剩余清单。'};
   let bytes=Number(target.bytes);
   for(const entry of previous){
    const folder=join(directory,entry);
    if(realpathSync(folder)!==folder||!lstatSync(folder).isDirectory())throw Error();
    const files=readdirSync(folder);
    if(files.length!==1)throw Error();
    const item=lstatSync(join(folder,files[0]!));
    if(!item.isFile()||item.nlink!==1)throw Error();
    bytes+=item.size;
   }
   if(!Number.isSafeInteger(bytes)||bytes>64*1024*1024)
    return {code:1,text:'Error: 本次自动化的可恢复清理范围已用完。原文件保留，请在结果中列出剩余清单。'};
   staging=mkdtempSync(join(directory,'file-'));
   archive=join(staging,basename(target.path));
  }catch{return {code:1,text:'Error: 文件暂时无法移入恢复目录，原文件保留。'};}
 }
 const result=spawnSync(process.execPath,['-e',unlinkFile,target.parent.dev,target.parent.ino,basename(target.path),target.version,String(!!target.force),archive??''],{
  cwd:target.parent.path,env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},stdio:'ignore',timeout:10000,
 });
 if(staging)try{rmdirSync(staging);}catch{/* Nonempty directories keep the recoverable file. */}
 if(result.status===0){
  if(archive)try{if(lstatSync(archive).isFile())return {code:0,text:'已移入 KTeam 文件恢复目录 '+archive};}catch{/* The target was already absent. */}
  return {code:0,text:''};
 }
 if(staging)try{lstatSync(staging);return {code:1,text:'Error: 文件移动结果需要核对。恢复目录 '+staging};}catch{/* Empty staging was removed. */}
 if(result.status===2)return {code:1,text:'Error: 文件或其所在目录已变化，请重新确认目标。'};
 return {code:1,text:'Error: 无法删除指定文件。请检查文件权限和状态。'};
}
