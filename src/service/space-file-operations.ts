import {spawnSync} from 'node:child_process';
import {lstatSync,readdirSync,realpathSync} from 'node:fs';
import {basename,isAbsolute,join,parse} from 'node:path';
import {homedir} from 'node:os';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {KTeamError} from '../errors.js';
import {removeOneWorkspaceFile} from '../runtime/single-file-removal.js';
import type {FileMutation} from './file-mutation-approval.js';
import {scanShell,type Word} from './shell-words.js';

type Entry={path:string;name:string;version:string;bytes:string};
const reject=():never=>{throw Error('unsupported_space_operation');};
const key=(name:string)=>name.normalize('NFD').toLowerCase();
function filename(value:string){
 const name=value.replace(/^\.\//,'');
 if(!/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_. -]{0,200}$/u.test(name)||name.endsWith(' ')||
    Buffer.byteLength(name)>255||isSensitivePath(name.toLowerCase()))reject();
 return name;
}

/** A flat set of distinct operands. A listing may observe the result but never select mutation targets. */
export function spaceFileOperations(command:string,cwd:string){
 if(!['darwin','linux'].includes(process.platform)||!isAbsolute(cwd)||cwd===parse(cwd).root||cwd===homedir()||
    !/(?:^|[;\s&])(?:\/bin\/)?(?:mv|rm)\s/.test(command)||/[\0\r]/.test(command))return;
 try{
  if(realpathSync(cwd)!==cwd)return;
  const folder=lstatSync(cwd,{bigint:true});
  if(!folder.isDirectory())return;
  const parent={path:cwd,dev:String(folder.dev),ino:String(folder.ino)};
  const groups:Word[][]=[[]];
  for(const token of scanShell(command.trim())){
   if(token.kind==='op'){
    if(![';','&&'].includes(token.value)||!groups.at(-1)!.length||groups.length>=32)return;
    groups.push([]);
   }else{
    if(token.refs.length||token.subs.length||token.statusRef)return;
    groups.at(-1)!.push(token);
   }
  }
  const reads:Entry[]=[],writes:Entry[]=[],segments:string[]=[];
  const moves:{source:Entry;target:Entry}[]=[],removals:FileMutation[]=[];
  const reserved=new Set<string>(),outputs=new Map<string,Entry>();
  let listing:{flags:string[];entries:Entry[]}|undefined;
  const bind=(raw:string,kind:'source'|'target'|'remove'|'list'):Entry=>{
   const name=filename(raw),path=join(cwd,name);
   if(kind!=='list'){
    if(reserved.has(key(name))||reserved.size>=64)reject();
    reserved.add(key(name));
   }
   try{
    const stat=lstatSync(path,{bigint:true});
    if(kind==='target'||!stat.isFile()||stat.nlink!==1n||stat.dev!==folder.dev)reject();
    return {path,name,version:[stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs,stat.size].join(':'),bytes:String(stat.size)};
   }catch(error){
    if((error as NodeJS.ErrnoException).code!=='ENOENT'||kind!=='target'&&kind!=='remove')throw error;
    return {path,name,version:'missing',bytes:'0'};
   }
  };
  for(const group of groups){
   const [head,...args]=group;
   if(!head||head.value!==head.raw||listing)return;
   const name=basename(head.value);
   if(head.value!==name&&head.value!=='/bin/'+name)return;
   segments.push(group.map(w=>w.raw).join(' '));
   if(name==='ls'){
    const flags:string[]=[];
    while(/^-[laAh1]+$/.test(args[0]?.value??''))flags.push(args.shift()!.value);
    if(args[0]?.value==='--')args.shift();
    if(!args.length||args.length>32)return;
    const selected=new Set<string>();
    for(const word of args){
     if(!word.unquotedGlob)selected.add(filename(word.value));
     else{
      if(word.value!==word.raw||!word.value.endsWith('*'))return;
      const prefix=filename(word.value.slice(0,-1));
      const matches=[...readdirSync(cwd).filter(n=>!reserved.has(key(n))),...outputs.keys()].filter(n=>n.startsWith(prefix));
      if(!matches.length||matches.length>128)return;
      for(const match of matches)selected.add(filename(match));
     }
    }
    if(selected.size>128)return;
    const entries=[...selected].sort().map(n=>{
     const moved=outputs.get(n);
     if(!moved&&reserved.has(key(n)))return reject();
     return moved??bind(n,'list');
    });
    reads.push(...entries);
    listing={flags,entries};
    continue;
   }
   if(args.some(w=>w.unquotedGlob))return;
   if(name==='rm'&&args.shift()?.value!=='-f')return;
   if(args[0]?.value==='--')args.shift();
   if(name==='mv'&&args.length===2&&!removals.length){
    const source=bind(args[0]!.value,'source'),target=bind(args[1]!.value,'target');
    moves.push({source,target});
    outputs.set(target.name,target);
    reads.push(source);
    writes.push(source,target);
   }else if(name==='rm'&&args.length){
    for(const word of args){
     const file=bind(word.value,'remove');
     writes.push(file);
     removals.push({...file,operation:'delete',parent,force:true});
    }
   }else return;
  }
  if(!moves.length&&removals.length<2||removals.length>32||
     removals.reduce((sum,f)=>sum+Number(f.bytes),0)>64*1024*1024)return;
  return {command,cwd,parent,reads,writes,segments,moves,removals,listing};
 }catch{return;}
}
export type SpaceFilePlan=NonNullable<ReturnType<typeof spaceFileOperations>>;

// Pin the cwd in a child. A private staging name keeps the source recoverable
// while link(2) publishes it without ever replacing an existing destination.
const moveFiles=`
const fs=require('node:fs');
const {parent,moves}=JSON.parse(fs.readFileSync(0,'utf8'));
const dir=fs.statSync('.',{bigint:true});
if(String(dir.dev)!==parent.dev||String(dir.ino)!==parent.ino)process.exit(2);
for(const {source,target} of moves){
 const stat=fs.lstatSync(source.name,{bigint:true});
 if(!stat.isFile()||stat.nlink!==1n||[stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs,stat.size].join(':')!==source.version)process.exit(2);
 const stage=fs.mkdtempSync('.kteam-move-'),file=stage+'/content';
 try{
  fs.renameSync(source.name,file);
  const moved=fs.lstatSync(file,{bigint:true});
  if(moved.dev!==stat.dev||moved.ino!==stat.ino||moved.nlink!==1n||moved.mtimeNs!==stat.mtimeNs||moved.size!==stat.size)throw Error();
  fs.linkSync(file,target.name);
  fs.unlinkSync(file);
 }catch{
  try{fs.linkSync(file,source.name);fs.unlinkSync(file);}catch{}
  process.exitCode=2;
  break;
 }finally{try{fs.rmdirSync(stage);}catch{}}
}
`;

export function executeSpaceFileOperations(plan:SpaceFilePlan,recovery?:{root:string;run:string}){
 const current=spaceFileOperations(plan.command,plan.cwd);
 if(!current||JSON.stringify(current)!==JSON.stringify(plan))throw new KTeamError('tool_file_changed',409);
 const {parent,cwd,moves,removals,listing}=current;
 if(removals.length&&(!recovery||!/^([a-f\d]{64})$/.test(recovery.run)||realpathSync(recovery.root)!==recovery.root))
  throw new KTeamError('workspace_recovery_unavailable',409);
 if(moves.length){
  const result=spawnSync(process.execPath,['-e',moveFiles],{cwd,input:JSON.stringify({parent,moves}),
   env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},stdio:['pipe','ignore','ignore'],timeout:10000});
  if(result.status!==0)throw new KTeamError('tool_file_changed',409);
 }
 const lines:string[]=[];
 for(const target of removals){
  if(target.version==='missing')continue;
  const result=removeOneWorkspaceFile(target,recovery);
  if(result.code!==0||!result.text)throw new KTeamError('tool_file_changed',409,{reason:result.text});
  lines.push(result.text);
 }
 if(listing){
  const folder=lstatSync(cwd,{bigint:true});
  if(String(folder.dev)!==parent.dev||String(folder.ino)!==parent.ino)throw new KTeamError('tool_directory_changed',409);
  const result=spawnSync('/bin/ls',['-d',...listing.flags,'--',...listing.entries.map(e=>e.name)],{
   cwd,env:{PATH:'/bin:/usr/bin'},encoding:'utf8',timeout:5000,maxBuffer:65536,
  });
  if(result.status!==0)throw new KTeamError('tool_file_changed',409);
  lines.push(result.stdout.trimEnd());
 }
 return lines.join('\n');
}
