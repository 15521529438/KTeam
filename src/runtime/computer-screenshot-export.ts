import {spawnSync} from 'node:child_process';
import {closeSync,constants,fstatSync,lstatSync,mkdtempSync,openSync,readFileSync,realpathSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {KTeamError} from '../errors.js';

const pngHeader=Buffer.from([137,80,78,71,13,10,26,10]);
const maxPngBytes=20*1024*1024;

// The worker enters the directory before checking its inode. Relative file
// operations stay anchored to that directory if the pathname is replaced.
const publishPng=`
const fs=require('node:fs');
const [dev,ino,name]=process.argv.slice(1);
const dir=fs.statSync('.',{bigint:true});
if(String(dir.dev)!==dev||String(dir.ino)!==ino)process.exit(2);
const staging=fs.mkdtempSync('.kteam-screenshot-');
try{
 const file=staging+'/screenshot.png';
 fs.writeFileSync(file,fs.readFileSync(0),{flag:'wx',mode:0o600,flush:true});
 fs.linkSync(file,'./'+name);
}catch(error){process.exitCode=error.code==='EEXIST'?3:1;}
finally{fs.rmSync(staging,{recursive:true,force:true});}
`;

function screenshotBytes(path:string){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.nlink!==1||stat.size>maxPngBytes)throw new KTeamError('computer_screenshot_invalid',409);
  const bytes=readFileSync(fd);
  if(bytes.length!==stat.size||!bytes.subarray(0,pngHeader.length).equals(pngHeader))throw new KTeamError('computer_screenshot_invalid',409);
  return bytes;
 }finally{closeSync(fd);}
}

export async function saveComputerScreenshot(destination:string,execute:(staged:string)=>Promise<string>,verify:()=>Promise<void>){
 const parent=dirname(destination);
 if(realpathSync(parent)!==parent)throw new KTeamError('computer_screenshot_directory_changed',409);
 const identity=statSync(parent,{bigint:true});
 if(!identity.isDirectory())throw new KTeamError('computer_screenshot_directory_changed',409);
 try{lstatSync(destination);return 'Error: 截图文件已存在，请选择一个新的 PNG 文件名。';}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 const temporary=mkdtempSync(join(realpathSync(tmpdir()),'kteam-cua-export-'));
 const staged=join(temporary,'screenshot.png');
 try{
  const result=await execute(staged),reply=JSON.stringify(staged).slice(1,-1);
  if(result.startsWith('Error:'))return result.replaceAll(reply,'[截图暂存路径]');
  const data=JSON.parse(result);
  if(data.ok!==true)return result.replaceAll(reply,'[截图暂存路径]');
  const bytes=screenshotBytes(staged);
  await verify();
  if(realpathSync(parent)!==parent)throw new KTeamError('computer_screenshot_directory_changed',409);
  const published=spawnSync(process.execPath,['-e',publishPng,String(identity.dev),String(identity.ino),basename(destination)],{
   cwd:parent,input:bytes,env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},stdio:['pipe','ignore','pipe'],timeout:10000,
  });
  if(published.status===3)return 'Error: 截图文件已存在，请选择一个新的 PNG 文件名。';
  if(published.status===2)throw new KTeamError('computer_screenshot_directory_changed',409);
  if(published.status!==0)throw new KTeamError('computer_screenshot_save_failed',409);
  data.screenshotPath=destination;
  return JSON.stringify(data).replaceAll(reply,()=>JSON.stringify(destination).slice(1,-1));
 }finally{rmSync(temporary,{recursive:true,force:true});}
}
