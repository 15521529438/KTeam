import {scanShell,type Token,type Word} from './shell-words.js';
import {readOnlyGh} from './gh-query.js';
import {localGitWorkflow} from './git-local-workflow.js';
import {gitMetadataQuery,gitReadOptionRisk} from './git-command-risk.js';
import {bindProbeAddress,networkProbe,probeWithinRequest,type NetworkProbe} from './network-probe-shell.js';
import {existsSync,readdirSync,realpathSync,statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,matchesGlob,resolve} from 'node:path';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {SENSITIVE_BASENAMES,SENSITIVE_GLOB_EXTENSIONS} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
/** A bounded recognizer for local read-only shell checks, not a general shell parser.
 * Unknown grammar stays on the ordinary approval path. No shell is run to classify it. */
const reserved=/^(?:PATH|IFS|ENV|BASH_ENV|SHELL|SHELLOPTS|BASHOPTS|CDPATH|HOME|PWD|OLDPWD|GLOBIGNORE|GREP_OPTIONS|ZDOTDIR|LD_.*|DYLD_.*|BASH_.*|ZSH_.*|PS[0-9]|PROMPT_COMMAND|HIST.*)$/;
const digestExecutors:Record<string,string>=process.platform==='win32'?{}:{
 shasum:'/usr/bin/shasum',sha256sum:'/usr/bin/sha256sum',
};
function checksumOperands(name:string,words:Word[]){
 const executable=digestExecutors[name];
 if(!executable||!existsSync(executable))return;
 const args=words.slice(1);
 if(args.some(word=>word.refs.length||word.subs.length||word.unquotedGlob))return;
 if(name==='shasum'&&(args.shift()?.value!=='-a'||args.shift()?.value!=='256'))return;
 if(args[0]?.value==='--')args.shift();
 if(args.length&&args.every(word=>word.value&&!word.value.startsWith('-')&&!word.value.startsWith('~')))return args;
}
function inspectShell(command:string,literalAllowed:(word:string)=>boolean,onCommand:(command:string)=>void,allowLocalChanges:boolean,onProbe?:(word:Word,probe:NetworkProbe)=>void,onLocal?:(name:string,words:Word[])=>void):boolean{
 function inspect(tokens:Token[],variables=new Set<string>(),depth=0,safeGitVariables=new Set<string>()):boolean{
  if(depth>4||!tokens.length)return false;
  const blocks:('test'|'body'|'else'|'loop-await'|'loop')[]=[];let segment:Token[]=[];let good=true,seen=false;
  const wordOK=(word:Word)=>word.refs.every(name=>variables.has(name))&&word.subs.every(sub=>inspect(sub,new Set(variables),depth+1,new Set(safeGitVariables)));
  function check(piped=false){
   if(!segment.length)return;seen=true;let words:Word[]=[];let redirected=false;
   for(let i=0;i<segment.length;i++){
    const token=segment[i]!;
    if(token.kind==='op'){
     if(['>&1','>&2'].includes(token.value)){redirected=true;if(words.at(-1)?.value==='2'||words.at(-1)?.value==='1')words.pop();continue;}
     const target=segment[++i];
     // The first output redirect of a pipeline stage may reuse its own stdout pipe.
     const descriptor=words.at(-1)?.value??'';
     const pipeOutput=target?.value==='/dev/stdout'&&process.platform!=='win32'&&piped&&!redirected&&(descriptor==='1'||!/^\d+$/.test(descriptor));
     if(token.value!=='>'||target?.kind!=='word'||(target.value!=='/dev/null'&&!pipeOutput)||target.refs.length||target.subs.length){good=false;return;}
     redirected=true;
     if(words.at(-1)?.value==='2'||words.at(-1)?.value==='1')words.pop();continue;
    }
    if(!wordOK(token)){good=false;return;}words.push(token);
   }
   segment=[];if(!words.length){good=false;return;}
   const fixed=(word:Word|undefined)=>word&&!word.refs.length&&!word.subs.length?word.value:undefined;
   let head=fixed(words[0]);
   if(head==='then'||head==='else'){
    const expected=head==='then'?'test':'body';if(blocks.at(-1)!==expected){good=false;return;}blocks[blocks.length-1]=head==='then'?'body':'else';words=words.slice(1);if(!words.length)return;head=fixed(words[0]);
   }
   if(head==='do'){if(blocks.at(-1)!=='loop-await'){good=false;return;}blocks[blocks.length-1]='loop';words=words.slice(1);if(!words.length)return;head=fixed(words[0]);}
   if(head==='done'){if(words.length!==1||blocks.pop()!=='loop')good=false;return;}
   if(head==='for'){const variable=fixed(words[1]);if(!variable||!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)||(reserved.test(variable)||Object.hasOwn(process.env,variable))||fixed(words[2])!=='in'||words.length<4||words.length>35||words.slice(3).some(word=>fixed(word)===undefined||/[?*\[]/.test(word.value))){good=false;return;}variables.add(variable);if(words.slice(3).every(word=>/^[A-Za-z0-9_./:@~+-]+$/.test(word.value)&&!word.value.startsWith('-')))safeGitVariables.add(variable);else safeGitVariables.delete(variable);blocks.push('loop-await');return;}
   if(head==='fi'){if(words.length!==1||!['body','else'].includes(blocks.pop()??''))good=false;return;}
   if(head==='if'){blocks.push('test');words=words.slice(1);head=fixed(words[0]);}
   if(head==='['){onCommand(words.map(word=>word.raw).join(' '));if(words.length!==4||!['-n','-z','-d','-f','-e','-r','-s','-L','-h'].includes(fixed(words[1])??'')||fixed(words[3])!==']')good=false;return;}
   const assignment=words[0]?.value.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);
   if(assignment){if(words.length!==1||(reserved.test(assignment[1]!)||Object.hasOwn(process.env,assignment[1]!))){good=false;return;}variables.add(assignment[1]!);const value=words[0]!.value.slice(assignment[0].length);if(!words[0]!.refs.length&&!words[0]!.subs.length&&/^[A-Za-z0-9_./:@~+-]+$/.test(value)&&!value.startsWith('-'))safeGitVariables.add(assignment[1]!);else safeGitVariables.delete(assignment[1]!);return;}
   if(head&&['curl','dscacheutil','nslookup'].includes(head)){
    const args=words.slice(1).map(word=>word.unquotedGlob?undefined:fixed(word));
    const probe=!allowLocalChanges&&args.every((arg):arg is string=>arg!==undefined)?networkProbe(head,args):undefined;
    if(!probe){good=false;return;}
    onCommand(words.map(word=>word.raw).join(' '));
    onProbe?.(words[0]!,probe);
    return;
   }
   if(head&&Object.hasOwn(digestExecutors,head)){
    if(!checksumOperands(head,words)){good=false;return;}
    onLocal?.(head,words);
    onCommand(words.map(word=>word.raw).join(' '));
    return;
   }
   if(!head||!['find','ls','pwd','echo','head','grep','cd','cat','printf','tail','stat','du','date','true','false','which','gh','git','cut','wc','sed','tr',...(allowLocalChanges?['mkdir','cp','mv','ln','touch','tee','npm','pnpm','yarn','make','cmake','swift','xcodebuild','cargo','go']:[])].includes(head)){good=false;return;}
   if(head==='tr'&&(words.length!==3||fixed(words[1])!=='-d'||!/^([ \t]+|\[:(space|blank):\])$/.test(fixed(words[2])??''))){good=false;return;}
   if(head==='date'){
    // A numeric operand can set the clock on BSD. Only accept the clock display and its literal format.
    const args=words.slice(fixed(words[1])==='-u'?2:1);
    if(args.length>1||args.length===1&&!fixed(args[0])?.startsWith('+')){good=false;return;}
   }
   if(head==='gh'&&!readOnlyGh(words.slice(1).map(word=>({value:word.value,dynamic:!!word.refs.length||!!word.subs.length,quoted:word.raw.startsWith('\"')&&word.raw.endsWith('\"')})))){good=false;return;}
   if(head==='which'&&words.slice(1).some(word=>word.refs.length||word.subs.length)){good=false;return;}
   if(head==='find'){
    const args=words.slice(1);let position=0;
    while(position<args.length&&!args[position]!.value.startsWith('-')){const path=fixed(args[position]);if(!path||/[?*\[]/.test(path)){good=false;return;}position++;}
    if(!position){good=false;return;}
    while(position<args.length){const option=fixed(args[position++]);if(option==='-print'||option==='-print0'||option==='-empty')continue;
     const value=fixed(args[position++]);if(value===undefined){good=false;return;}
     if(['-name','-iname','-path','-ipath'].includes(option??'')){const raw=args[position-1]!.raw;if(/[*?\[]/.test(value)&&!['"',"'"].includes(raw[0]??'')&&!['"',"'"].includes(value[0]??'')){good=false;return;}continue;}
     if(option==='-type'&&/^[fdlbcps]$/.test(value))continue;
     if(['-maxdepth','-mindepth'].includes(option??'')&&/^\d{1,4}$/.test(value)&&Number(value)<=1024)continue;
     good=false;return;
    }
   }
   if(head==='sed'){
    const stripMarkup=words.length===2&&fixed(words[1])==='s/<[^>]*>//g';
    const script=fixed(words[2]);
    const printRange=fixed(words[1])==='-n'&&!!script&&/^([0-9]+|\$)?(,([0-9]+|\$))?p$/.test(script)&&
     words.slice(3).every(word=>!word.value.startsWith('-')&&!word.subs.length&&word.refs.every(name=>safeGitVariables.has(name)));
    if(!stripMarkup&&!printRange){good=false;return;}
   }
   if(head==='git'){
    let args=words.slice(1);while(fixed(args[0])==='--no-pager'||fixed(args[0])==='-C'){if(fixed(args[0])==='-C'){if(!args[1]?.value||args[1].unquotedGlob||args[1].statusRef||args[1].subs.length||args[1].refs.some(name=>!safeGitVariables.has(name))||args[1].value.startsWith('-')){good=false;return;}args=args.slice(2);}else args=args.slice(1);}
    const verb=fixed(args.shift());if(!verb){good=false;return;}
    const values=args.map(word=>word.value);
    const query=['show','log','status','diff','rev-parse','ls-files','ls-tree','cat-file','--version','version'].includes(verb)||
     args.every(literalWord)&&gitMetadataQuery(verb,values);
    const local=allowLocalChanges&&(['add','commit'].includes(verb)||
     verb==='worktree'&&fixed(args[0])==='add'&&args.some(word=>fixed(word)==='--detach')||
     args.every(literalWord)&&localGitWorkflow(verb,values));
    if(!query&&!local||args.some(word=>word.subs.length||word.refs.some(name=>!safeGitVariables.has(name))||/[*?\[]/.test(word.value)||gitReadOptionRisk(word.value))){good=false;return;}
   }
   onLocal?.(head,words);
   onCommand(words.map(word=>word.raw).join(' '));
   if(head==='printf'){const format=fixed(words[1]);if(!format||format.startsWith('-')||/%(?:[-+ #0]*[0-9]*(?:\.[0-9]+)?)n/.test(format.replaceAll('%%','')))good=false;}
   if(head==='cd'&&(words.length!==2||!words[1]!.value||words[1]!.value.startsWith('-')))good=false;
  }
  for(const token of tokens){if(token.kind==='op'&&[';','&&','||','|'].includes(token.value)){check(token.value==='|');if(!good)return false;}else segment.push(token);}
  check();return good&&seen&&!blocks.length;
 }
 try{return inspect(scanShell(command,literalAllowed));}catch{return false;}
}

const literalWord=(token:Token|undefined):token is Word=>token?.kind==='word'&&!token.refs.length&&!token.subs.length&&!token.statusRef&&!token.unquotedGlob&&!/[\x00-\x1f\x7f]/.test(token.value);
const quoteShell=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const directoryPattern=(path:string)=>path.replace(/[\\*?\[]/g,'\\$&');

/** Dated file searches have a bounded traversal and may only filter their own stdout. */
export function datedFindQuery(command:string,literalAllowed:(word:string)=>boolean=()=>true){
 if(process.platform==='win32'||!/^\s*find[ \t]/.test(command)||!command.includes('-newermt'))return;
 let tokens:Token[];
 try{tokens=scanShell(command.trim(),literalAllowed);}catch{return;}
 const stages:Token[][]=[[]];
 for(const token of tokens){
  if(token.kind==='op'&&token.value==='|')stages.push([]);
  else stages.at(-1)!.push(token);
 }
 if(stages.length>3)return;
 const [find,...filters]=stages,raw=find!.slice(),redirect=raw.slice(-3);
 const [fd,op,device]=redirect;
 const quiet=literalWord(fd)&&fd.raw==='2'&&op?.kind==='op'&&op.value==='>'&&literalWord(device)&&device.value==='/dev/null'&&command.trim()[fd.start+1]==='>';
 if(quiet)raw.splice(-3);
 if(!raw.every(literalWord))return;
 const [program,root,...args]=raw;
 if(program?.value!=='find'||!root?.value||root.value.startsWith('-')||
    root.value.startsWith('~')&&(root.raw[0]!=='~'||!/^~(?:\/|$)/.test(root.value)))return;
 const predicates:string[]=[];
 const options=new Set<string>();
 let maxDepth:number|undefined;
 for(let i=0;i<args.length;i++){
  const flag=args[i]!.value;
  if(options.has(flag))return;
  options.add(flag);
  if(flag==='-print'&&i===args.length-1)break;
  const value=args[++i]?.value;
  if(!value)return;
  if(flag==='-maxdepth'){
   if(!/^\d{1,2}$/.test(value)||Number(value)>8)return;
   maxDepth=Number(value);
   continue;
  }
  if(flag==='-newermt'){
   const date=new Date(value);
   if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)return;
  }else if(flag==='-type'?value!=='f':!['-name','-iname'].includes(flag))return;
  predicates.push(flag,value);
 }
 if(maxDepth===undefined||!options.has('-type')||!options.has('-newermt'))return;
 let grep:{flag:string;pattern:string}|undefined,head:number|undefined;
 for(const stage of filters){
  if(!stage.every(literalWord))return;
  const [name,...words]=stage.map(word=>word.value);
  if(name==='grep'&&!grep&&head===undefined&&words.length===2&&['-v','-Fv','-vF'].includes(words[0]!)){
   grep={flag:words[0]!,pattern:words[1]!};
  }else if(name==='head'&&head===undefined){
   const count=words.length===1&&words[0]?.startsWith('-')?words[0].slice(1):words.length===2&&words[0]==='-n'?words[1]:undefined;
   if(!count||!/^\d{1,4}$/.test(count)||Number(count)>1000)return;
   head=Number(count);
  }else return;
 }
 const commands=stages.map(stage=>stage.map(token=>token.kind==='word'?token.raw:token.value).join(' '));
 return {root:root.value,quiet,maxDepth,predicates,grep,head,commands};
}

export function datedFindExecution(query:NonNullable<ReturnType<typeof datedFindQuery>>,cwd:string,workspace:string,permits:(path:string)=>boolean,privateRoot?:string){
 const home=realpathSync(homedir());
 const requested=query.root==='~'?home:query.root.startsWith('~/')?join(home,query.root.slice(2)):resolve(cwd,query.root);
 const root=canonicalFile(requested);
 if(!root||root!==requested||!permits(root)||!insideDirectory(home,root)&&!insideDirectory(workspace,root))return;
 try{if(!statSync(root).isDirectory())return;}catch{return;}
 const excluded=['-name',quoteShell('.*')];
 for(const name of SENSITIVE_BASENAMES)if(!name.startsWith('.'))excluded.push('-o','-name',quoteShell(name));
 for(const extension of SENSITIVE_GLOB_EXTENSIONS)excluded.push('-o','-iname',quoteShell('*'+extension));
 const hiddenPaths=[join(home,'Library'),...(privateRoot?[privateRoot,canonicalFile(privateRoot)]:[])];
 for(const path of new Set(hiddenPaths)){
  if(path&&insideDirectory(path,root))return;
  if(path&&insideDirectory(root,path))excluded.push('-o','-path',quoteShell(directoryPattern(path)));
 }
 const command=['/usr/bin/find','-P',quoteShell(root),'-xdev','-maxdepth',String(query.maxDepth),'\\(',...excluded,'\\)','-prune','-o',...query.predicates.map(quoteShell),'-print'].join(' ')+
  (query.quiet?' 2>/dev/null':'')+(query.grep?' | /usr/bin/grep '+query.grep.flag+' -e '+quoteShell(query.grep.pattern):'')+
  (query.head===undefined?'':' | /usr/bin/head -n '+query.head);
 return {root,command};
}

export function readOnlyShell(command:string,literalAllowed:(word:string)=>boolean=()=>true,onCommand:(command:string)=>void=()=>{}){
 const query=datedFindQuery(command,literalAllowed);
 if(!query)return inspectShell(command,literalAllowed,onCommand,false);
 query.commands.forEach(onCommand);
 return true;
}
const metadataCommands:Record<string,string>={
 git:'/usr/bin/env -i PATH=/usr/bin:/bin GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_LAZY_FETCH=1 GIT_TERMINAL_PROMPT=0 GIT_OPTIONAL_LOCKS=0 /usr/bin/git --no-pager -c protocol.allow=never -c core.fsmonitor=false -c log.showSignature=false',
 date:'/bin/date',ls:'/bin/ls',head:'/usr/bin/head',sed:'/usr/bin/sed',tr:'/usr/bin/tr',...digestExecutors,
 // The system shasum entry point is a Perl script. Do not load modules or
 // startup options from the agent environment for a read-only command.
 ...(digestExecutors.shasum?{shasum:'/usr/bin/env -i /usr/bin/shasum'}:{}),
};
function readOnlyExecutors(command:string){
 const probes:{word:Word;probe:NetworkProbe}[]=[];
 const metadata:{word:Word;executable:string}[]=[];
 if(process.platform==='win32'||!/['"]|curl|dscacheutil|nslookup|\b(?:git|date|ls|head|sed|tr|shasum|sha256sum)\b/.test(command))return;
 if(inspectShell(command,()=>true,()=>{},false,(word,probe)=>probes.push({word,probe}),(name,words)=>{
  if(Object.hasOwn(metadataCommands,name))metadata.push({word:words[0]!,executable:metadataCommands[name]!});
 }))return {probes,metadata};
}
function rewriteExecutors(command:string,executors:{word:Word;executable:string}[]){
 for(const {word,executable} of executors.sort((a,b)=>b.word.start-a.word.start)){
  command=command.slice(0,word.start)+executable+command.slice(word.start+word.raw.length);
 }
 return command;
}
export function fixedReadOnlyShellExecutors(command:string){
 const plan=readOnlyExecutors(command);
 return plan?rewriteExecutors(command,[...plan.metadata,...plan.probes.map(({word,probe})=>({word,executable:probe.executable}))]):command;
}
export function readOnlyNetworkAllowed(command:string,urls:readonly string[]){
 if(!/curl|dscacheutil|nslookup/.test(command))return true;
 return readOnlyExecutors(command)?.probes.every(({probe})=>probeWithinRequest(probe,urls))??true;
}
export function readOnlyDirectoryListingsAllowed(command:string,cwd:string,permits:(target:string)=>boolean=()=>true,workspace?:string,
 routineDirectory?:(target:string)=>boolean){
 const listings:Word[][]=[],directories:Word[][]=[],checksums:Word[][]=[];
 if(process.platform==='win32'||!/\b(?:ls|shasum|sha256sum)\b/.test(command)||!inspectShell(command,()=>true,()=>{},false,undefined,(name,words)=>{
  if(name==='ls')listings.push(words.slice(1));
  if(name==='cd')directories.push(words.slice(1));
  if(Object.hasOwn(digestExecutors,name))checksums.push(checksumOperands(name,words)!);
 })||!listings.length&&!checksums.length)return true;
 const root=workspace&&insideDirectory(workspace,cwd)?workspace:cwd;
 const scoped=(path:string)=>{
  const target=canonicalFile(path);
  return target&&permits(target)&&(insideDirectory(root,target)||target===path&&routineDirectory?.(target))?target:undefined;
 };
 const bases=new Set([cwd]);
 for(const [word] of directories){
  if(!word||word.refs.length||word.subs.length||word.unquotedGlob||!isAbsolute(word.value))return false;
  const target=scoped(word.value);if(!target)return false;
  bases.add(target);
 }
 if(!checksums.every(words=>words.every(word=>[...bases].every(base=>{
  const path=scoped(resolve(base,word.value));if(!path)return false;
  try{return statSync(path).isFile();}
  catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT';}
 }))))return false;
 return listings.every(words=>{
  let flags=true;
  for(const word of words){
   if(word.value==='--')break;
   if(word.value.startsWith('--')&&/^--(?:recursive|dereference)/.test(word.value)||/^-[^-]*[RLH]/.test(word.value))return false;
  }
  const targets=words.filter(word=>{
   if(flags&&word.value==='--'){flags=false;return false;}
   return !flags||!word.value.startsWith('-');
  });
  return targets.every(word=>{
   if(word.refs.length||word.subs.length||word.value.startsWith('~'))return false;
   return [...bases].every(base=>{
    const path=resolve(base,word.value);
    if(!word.unquotedGlob)return !!scoped(path);
    const parent=dirname(path);
    if(/[?*\[]/.test(parent)||!scoped(parent))return false;
    try{return readdirSync(parent).filter(name=>matchesGlob(name,basename(path))).every(name=>!!scoped(resolve(parent,name)));}
    catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT';}
   });
  });
 });
}
export async function prepareReadOnlyShellExecution(command:string,urls:readonly string[]){
 const plan=readOnlyExecutors(command);
 if(!plan)return command;
 const reviewed=plan.probes.every(({probe})=>probeWithinRequest(probe,urls));
 const probes=await Promise.all(plan.probes.map(async({word,probe})=>({word,executable:reviewed?await bindProbeAddress(probe):probe.executable})));
 return rewriteExecutors(command,[...plan.metadata,...probes]);
}
/** Eligibility for a scoped human grant, never automatic permission for local writes. */
export const routineShell=(command:string,literalAllowed:(word:string)=>boolean=()=>true,onCommand:(command:string)=>void=()=>{})=>inspectShell(command,literalAllowed,onCommand,true);
