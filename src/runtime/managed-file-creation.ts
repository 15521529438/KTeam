import {spawnSync} from 'node:child_process';
import {relative,sep} from 'node:path';
import type {ManagedFileCreation} from '../service/managed-file-creation.js';
import {KTeamError} from '../errors.js';

const createFile=`
const fs=require('node:fs');
const [dev,ino,...parts]=process.argv.slice(1);
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const stat=fs.statSync('.',{bigint:true});
if(String(stat.dev)!==dev||String(stat.ino)!==ino)process.exit(2);
const filename=parts.pop();
if(!filename||[filename,...parts].some(part=>!part||part==='.'||part==='..'))process.exit(2);
try{
 for(const part of parts){
  try{fs.mkdirSync('./'+part,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const entry=fs.lstatSync('./'+part,{bigint:true});
  if(!entry.isDirectory()||entry.isSymbolicLink())process.exit(2);
  process.chdir('./'+part);
  if(!same(entry,fs.statSync('.',{bigint:true})))process.exit(2);
 }
 const stage=fs.mkdtempSync('.kteam-create-');
 try{
  const temporary=stage+'/content';
  fs.writeFileSync(temporary,fs.readFileSync(0),{flag:'wx',mode:0o600,flush:true});
  fs.linkSync(temporary,'./'+filename);
 }finally{fs.rmSync(stage,{recursive:true,force:true});}
}catch(error){process.exitCode=error.code==='EEXIST'?3:1;}
`;

export function createManagedFile(target:ManagedFileCreation,content:string){
 const parts=relative(target.root,target.path).split(sep);
 const result=spawnSync(process.execPath,['-e',createFile,target.dev,target.ino,...parts],{
  cwd:target.root,input:content,env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},stdio:['pipe','ignore','pipe'],timeout:10000,
 });
 if(result.status===2||result.status===3)throw new KTeamError('tool_file_changed',409);
 if(result.status!==0)throw new KTeamError('tool_file_create_failed',409);
}
