import {createHash} from 'node:crypto';
import {lstatSync,opendirSync,realpathSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';
import {inspectOperation} from '../protocol/operation-inspection.js';
import {recordGeneratedFile} from '../runtime/generated-file-receipts.js';
import {captureGeneratedFile} from '../runtime/generated-files.js';
import {assertDirectCodexSpace,directCodexSpace} from './codex-space-write.js';
import {directoryContains} from './codex-write-grants.js';
import {effectiveWorkspace} from './kteam-space.js';
import type {TeamStore} from './team-store.js';

const excluded=(name:string)=>name.startsWith('.')||name==='node_modules';

// A success event suggests a path, never permission to share it. Keep a bounded
// baseline of HTML in this member's private directory before starting the CLI.
function baseline(root:string,store:TeamStore,roomId:string){
 const before=new Map<string,string|null>();
 let entries=1024,bytes=24*1024*1024;
 function scan(dir:string,depth:number){
  if(realpathSync(dir)!==dir)throw Error();
  const handle=opendirSync(dir);
  try{
   for(let entry;(entry=handle.readSync());){
    if(--entries<0)throw Error();
    if(excluded(entry.name))continue;
    const path=join(dir,entry.name);
    if(entry.isDirectory()&&depth<3)scan(path,depth+1);
    if(!/\.html$/i.test(entry.name))continue;
    before.set(path,null);
    if(!entry.isFile())continue;
    try{
     bytes-=lstatSync(path).size;
     if(bytes>=0)before.set(path,captureGeneratedFile(path,store.root,roomId).sha256);
    }catch{/* An unreadable prior output cannot become a verified update. */}
   }
  }finally{handle.closeSync();}
 }
 try{scan(root,0);return before;}catch{return;}
}

export function directHtmlOutputs(store:TeamStore,botId:string,roomId:string){
 const root=effectiveWorkspace(store,botId,roomId);
 const space=directCodexSpace(store,botId,roomId,root);
 if(!space)return;
 const before=baseline(root,store,roomId);
 const paths=new Map<string,'write'|'edit'|'bash'>();
 function observe(path:unknown,tool:'write'|'edit'|'bash'){
  if(typeof path!=='string'||path.length>4096||!/\.html$/i.test(path)||/[\x00-\x1f]/.test(path)||paths.size>=16)return;
  const actual=resolve(root,path),parts=relative(root,actual).split(sep);
  if(!directoryContains(root,actual)||parts.length>4||parts.some(excluded))return;
  paths.set(actual,tool);
 }
 return {
  observe(response:{directSpaceRoot?:string;toolCalls?:unknown[]}){
   if(!before||response.directSpaceRoot!==root)return;
   for(const event of response.toolCalls??[]){
    const item=event as {status?:string;type?:string;changes?:{path:string;kind:string}[];command?:string;exit_code?:number};
    if(item?.status!=='completed')continue;
    if(item.type==='file_change'&&Array.isArray(item.changes)){
     for(const change of item.changes){
      if(change?.kind==='add'||change?.kind==='update')observe(change.path,change.kind==='add'?'write':'edit');
     }
    }else if(item.type==='command_execution'&&item.exit_code===0&&typeof item.command==='string'&&item.command.length<=65536&&/\.html/i.test(item.command)){
     // Codex reports both plain commands and quoted shell invocations.
     const wrapper=/^(?:\/bin\/)?(?:zsh|bash|sh) -l?c '([\s\S]*)'$/.exec(item.command);
     const command=wrapper?.[1]?.replaceAll("'\\''","'")??item.command;
     for(const fact of inspectOperation('bash',{command},root).facts){
      if(fact.kind==='overwrite')observe(fact.target,'bash');
     }
    }
   }
  },
  save(job:any){
   if(!before||!paths.size||job.roomId!==roomId)return;
   assertDirectCodexSpace(store,botId,roomId,space);
   const events:{id:string;botId:string;name:string;type:string;state:string;file:ReturnType<typeof captureGeneratedFile>;finishedAt:string}[]=[];
   for(const [path,name] of paths){
    if(before.get(path)===null)continue;
    let file;
    try{file=captureGeneratedFile(path,store.root,roomId);}catch{continue;}
    if(file.sha256===before.get(path))continue;
    const id='codex-html-'+createHash('sha256').update(JSON.stringify([roomId,job.id,botId,path])).digest('hex');
    events.push({id,botId,name,type:'tool_finished',state:'completed',file,finishedAt:new Date().toISOString()});
    if(events.length===6)break;
   }
   if(!events.length)return;
   assertDirectCodexSpace(store,botId,roomId,space);
   store.transaction(()=>{
    for(const event of events)recordGeneratedFile(store,job,event);
    const trace=(job.toolTrace??[]).filter((prior:{id:string})=>!events.some(event=>event.id===prior.id));
    job.toolTrace=[...trace,...events].slice(-100);
    store.save(job);
   });
  },
 };
}
