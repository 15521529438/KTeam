import {lstatSync} from 'node:fs';
import {isAbsolute,resolve} from 'node:path';
import {canonicalFile} from './directory-access.js';
import {isAwkLineProjection} from '../protocol/awk-filter.js';
import {scanShell,type Token,type Word} from './shell-words.js';

const reject=():never=>{throw Error('unsupported_space_read');};
const quote=(s:string)=>"'"+s.replaceAll("'","'\\''")+"'";
const literal=(w:Word)=>w.refs.length||w.subs.length||w.unquotedGlob||w.statusRef?reject():w.value;
function split(tokens:Token[],on:string){
 const groups:Token[][]=[[]];
 for(const t of tokens){
  if(t.kind==='op'&&t.value===on)groups.push([]);
  else groups.at(-1)!.push(t);
 }
 if(groups.length>16||groups.some(g=>!g.length))reject();
 return groups;
}
const words=(tokens:Token[])=>tokens.map(t=>t.kind==='word'?t:reject());

// Bind files only at the start of a pipeline. Filters get stdin and literal
// arguments only, never a filename, user executable, or an output option.
function filter(name:string,args:string[]){
 const [first='',second='']=args;
 switch(name){
  case 'tr': return args.length===2&&args.every(s=>s.length&&s.length<=64&&!s.startsWith('-'));
  case 'wc': return args.length===1&&/^-[lcwm]+$/.test(first);
  case 'cut': return args.length===1&&/^-[cf][1-9]\d{0,4}(-\d{0,5})?$/.test(first);
  case 'head': return args.length===1&&/^-[1-9]\d{0,3}$/.test(first)||
   args.length===2&&/^-[cn]$/.test(first)&&/^[1-9]\d{0,4}$/.test(second);
  case 'sort': return !args.length||args.length===1&&/^-[urn]+$/.test(first);
  case 'sed': return args.length===1&&first.length<=256&&first.split(';').every(s=>
   /^ *s\/(?:[^/\\]|\\[.\\"])+\/(?:[^/\\&]|\\[.\\"])*\/g?$/.test(s));
  default:return false;
 }
}

export function spaceReadPipeline(command:string,cwd:string){
 if(!['darwin','linux'].includes(process.platform)||!isAbsolute(cwd)||/[\x00-\x08\x0a-\x1f\x7f`]/.test(command))return;
 const pipelineSyntax=/[|;]/.test(command);
 if(!pipelineSyntax&&!/\bawk[ \t]/.test(command))return;
 try{
  const reads=new Set([cwd]);
  let base=cwd;
  const pathFor=(name:string,dir=false)=>{
   if(!name||/^[-~]/.test(name)||name.endsWith('/')&&!dir||name.split('/').some(p=>p.startsWith('.')&&p!=='.'))reject();
   const path=resolve(base,name);
   if(canonicalFile(path)!==path)reject();
   const stat=lstatSync(path);
   if(dir?!stat.isDirectory():!stat.isFile()||stat.nlink!==1||stat.size>1024*1024)reject();
   reads.add(path);
   return path;
  };
  const tokens=scanShell(command);
  if(tokens[0]?.kind==='word'&&tokens[0].raw==='cd'){
   const dir=tokens[1],and=tokens[2];
   if(dir?.kind!=='word'||and?.kind!=='op'||and.value!=='&&')return;
   base=pathFor(literal(dir),true);tokens.splice(0,3);
  }
  let sources=0;
  const pipeline=(parts:Token[])=>split(parts,'|').map((stage,i)=>{
   const [head,...rest]=words(stage);
   const name=literal(head!),args=rest.map(literal);
   if(i===0){
    if(++sources>32)reject();
    if(name==='awk'){
     if(args.length!==2||!isAwkLineProjection(rest[0]!.raw)||args[1]!.includes('='))reject();
     pathFor(args[1]!);
     // Preserve FILENAME as supplied. The working directory and file are
     // both bound above, including for a query starting with cd.
     const change=base===cwd?'':'cd '+quote(base)+' && ';
     return change+'/usr/bin/awk '+args.map(quote).join(' ');
    }
    if(name!=='grep'||!pipelineSyntax)reject();
    const options:string[]=[];
    while(/^-[ciEFnovx]+$/.test(args[0]??''))options.push(args.shift()!);
    if(args.length!==2||args[0]!.startsWith('-'))reject();
    return '/usr/bin/grep '+[...options,'-e',args[0]!,pathFor(args[1]!)].map(quote).join(' ');
   }
   if(!filter(name,args))reject();
   return '/usr/bin/'+name+args.map(s=>' '+quote(s)).join('');
  }).join(' | ');
  const rebuilt=split(tokens,';').map(segment=>{
   const head=segment[0]!;
   if(head.kind!=='word'||head.raw!=='echo')return pipeline(segment);
   const args=words(segment.slice(1));
   if(!args.length)return "/usr/bin/printf '\\n'";
   if(args.length!==1)return reject();
   const arg=args[0]!;
   if(arg.refs.length||arg.statusRef||arg.unquotedGlob||arg.value.startsWith('-')||arg.value.includes('\\'))reject();
   const chunks=arg.value.split('@sub');
   if(chunks.length!==arg.subs.length+1||arg.subs.length&&(!arg.raw.startsWith('"')||!arg.raw.endsWith('"')))reject();
   let rendered=quote(chunks[0]!);
   for(const [index,sub] of arg.subs.entries())rendered+='"$('+pipeline(sub)+')"'+quote(chunks[index+1]!);
   return "/usr/bin/printf '%s\\n' "+rendered;
  }).join(' ; ');
  if(!sources||rebuilt.length>32768)return;
  return {command:rebuilt,reads:[...reads],writes:[] as string[]};
 }catch{return;}
}
