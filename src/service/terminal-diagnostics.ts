import {datedFindExecution} from './read-only-shell.js';
import {execFileSync,spawnSync} from 'node:child_process';
import {accessSync,constants,lstatSync,readdirSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,matchesGlob,relative,resolve} from 'node:path';
import {getConfigDir} from '../runtime/connector-paths.js';
import {verifiedBundledYzjCliOnPath} from '../runtime/bundled-yzj-cli.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell,type Token,type Word} from './shell-words.js';
import {configuredModelProbeWorker,modelProbePreviewWorker,publicDownloadWorker,publicApiReadWorker,signedCliDiagnosticWorker,spacePublicUrl,yzjDiagnosticRequirement} from './terminal-diagnostic-workers.js';
import {publicJsonBatch,publicJsonUrl} from './public-json-batch.js';
import {configuredModelProbe} from './configured-model-probe.js';
import {deviceDiagnosticArguments,deviceDiagnosticPath,deviceDiagnosticWorker,deviceWifiChange} from './device-diagnostic.js';
import {yzjAccountRead,yzjAccountReadIntent} from './yzj-cli-reads.js';

const commands:Record<string,string>={
 ls:'/bin/ls', file:'/usr/bin/file', stat:'/usr/bin/stat', cat:'/bin/cat', grep:'/usr/bin/grep',
 head:'/usr/bin/head', tail:'/usr/bin/tail', awk:'/usr/bin/awk', sed:'/usr/bin/sed', tr:'/usr/bin/tr', sort:'/usr/bin/sort', uniq:'/usr/bin/uniq', shasum:'/usr/bin/shasum',
};
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const literal=(token:Token):token is Word&{refs:[];subs:[]}=>token.kind==='word'&&!token.refs.length&&!token.subs.length&&!token.statusRef&&!/[\x00-\x1f\x7f]/.test(token.value);
const pathReferencePattern=/^(?:\$[A-Za-z_][A-Za-z0-9_]*|"\$[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z0-9_./-]*)?")$/;
const pathReference=(token:Token):token is Word&{refs:[string]}=>token.kind==='word'&&token.refs.length===1&&
 !token.subs.length&&!token.unquotedGlob&&pathReferencePattern.test(token.raw);
const connectorHelpGroups=new Set(['auth','doc','sheet','calendar','contact','im','chat','file','approval','attendance','lightcloud','workreport']);
function recentGroupsQuery(values:readonly string[]){
 const [area,resource,action,...options]=values;
 if((area!=='im'&&area!=='chat')||resource!=='group'||action!=='recent'||options.length%2!==0||options.length>4)return false;
 const seen=new Set<string>();
 for(let i=0;i<options.length;i+=2){
  const flag=options[i]!,value=options[i+1]!;
  const max=flag==='--limit'?100:flag==='--page'?10000:0;
  if(!max||seen.has(flag)||!/^[1-9]\d{0,4}$/.test(value)||Number(value)>max)return false;
  seen.add(flag);
 }
 return true;
}
function connectorQuery(name:string,args:Word[]){
 if(name!=='yzj-cli'&&(!isAbsolute(name)||basename(name)!=='yzj-cli'))return;
 const values=args.map(word=>word.value);
 if(values.length===1&&['--version','--help','whoami'].includes(values[0]!))return values;
 if(values.length===2&&values[0]==='contact'&&values[1]==='me')return ['whoami'];
 if(values[0]==='skills'){
  if(values.length===2&&['list','read'].includes(values[1]!))return values;
  if(values.length===3&&values[1]==='read'&&/^[a-z][a-z0-9-]{0,47}(?:\/[a-z][a-z0-9-]{0,47}){0,3}$/.test(values[2]!))return values;
 }
 if(values.length>=2&&values.length<=4&&values.at(-1)==='--help'&&connectorHelpGroups.has(values[0]!)&&
    values.slice(1,-1).every(value=>/^[a-z][a-z0-9.-]{0,31}$/.test(value)))return values;
 if(recentGroupsQuery(values)||yzjAccountRead(values,jqProjection))return values;
}
function approvalCommand(name:string,args:readonly string[]){
 return (name==='yzj-cli'||isAbsolute(name)&&basename(name)==='yzj-cli')&&
  args[0]==='approval'&&args[1]==='flow'&&args[2]==='approve'&&!args.includes('--help');
}
const enterpriseReadRequest=(name:string,args:readonly string[])=>
 (name==='yzj-cli'||isAbsolute(name)&&basename(name)==='yzj-cli')&&yzjAccountReadIntent(args);
const echoPath=(name:string,args:Word[])=>name==='echo'&&args.length===1&&args[0]?.raw==='"$PATH"';
function pathLookupArguments(name:string,args:Word[]){
 const option=name==='command'?'-v':'-a';
 const hasOption=args[0]?.value===option;
 if(!hasOption&&name!=='which')return;
 const targets=hasOption?args.slice(1):args;
 if(targets.length<1||targets.length>8||targets.some(word=>word.unquotedGlob||!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(word.value)))return;
 return {option:hasOption?option:undefined,targets:targets.map(word=>word.value)};
}
/** Fixed selectors only. In particular, comm is the executable, never the argument vector or environment. */
function processLookup(name:string,args:Word[]):[string,...string[]]|undefined{
 if(process.platform!=='darwin'&&process.platform!=='linux'||args.some(arg=>!literal(arg)||arg.unquotedGlob))return;
 const values=args.map(arg=>arg.value);
 if((name==='pgrep'||name==='/usr/bin/pgrep')&&values.length===2&&values[0]==='-x'&&/^[\p{L}\p{N}_][\p{L}\p{N}_ -]{0,62}$/u.test(values[1]!))
  return ['/usr/bin/pgrep',...values];
 if(process.platform==='darwin'&&(name==='lsappinfo'||name==='/usr/bin/lsappinfo')){
  const [action,only,keys,selector,app]=values;
  if(values.length===5&&action==='info'&&only==='-only'&&keys&&/^(?:pid|name|isHidden|bundleID)(?:,(?:pid|name|isHidden|bundleID)){0,3}$/.test(keys)&&
     selector==='-app'&&app&&/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,127}$/u.test(app))return ['/usr/bin/lsappinfo',...values];
  return;
 }
 if(name!=='ps'&&name!=='/bin/ps')return;
 if(values.length!==4)return;
 const [flag,pid,format,fields]=values[0]==='-o'?[...values.slice(2),...values.slice(0,2)]:values;
 if(flag!=='-p'||!pid||!/^[1-9]\d{0,9}$/.test(pid)||Number(pid)>2147483647||format!=='-o'||!fields)return;
 const columns=fields.split(',');
 if(columns.length>7||columns.some(column=>!/^(?:pid|ppid|comm|stat|state|etime|%cpu|%mem)=?$/.test(column)))return;
 return ['/bin/ps',...values];
}
function versionQuery(name:string,args:Word[]){
 if(name==='uname')return args.length===1&&args[0]?.value==='-m';
 if(name==='sw_vers')return process.platform==='darwin'&&(!args.length||args.length===1&&['-productVersion','-buildVersion'].includes(args[0]!.value));
 return (name==='ffmpeg'||name==='ffprobe')&&args.length===1&&args[0]?.value==='-version';
}
function mediaVersionExecutable(name:string){
 for(const prefix of ['/opt/homebrew','/usr/local','/usr']){
  const path=join(prefix,'bin',name);
  try{
   const real=realpathSync(path),packageRoot=join(prefix,'Cellar','ffmpeg');
   if(real!==path&&(!insideDirectory(packageRoot,real)||!/^[^/]+\/bin\/(?:ffmpeg|ffprobe)$/.test(relative(packageRoot,real))||basename(real)!==name))continue;
   if(!lstatSync(real).isFile())continue;
   accessSync(real,constants.X_OK);
   return real;
  }catch{/* An unavailable executable does not require approval. */}
 }
}
function dateArguments(args:Token[]){
 if(!args.every(literal))return;
 const values=args.map(word=>word.value),format=values[0]==='-u'?values.slice(1):values;
 if(format.length<=1&&(!format.length||format[0]!.startsWith('+')))return values;
}
function echoArgument(word:Token){
 // The lexer records $? separately. Emit only that expansion, never other shell syntax.
 if(word.kind==='word'&&word.statusRef){
  const status=/^"([A-Za-z0-9 _:=.-]{0,48})\$\?"$/.exec(word.raw);
  if(status)return quote(status[1]!)+'"$?"';
  if(word.raw==='$?')return '"$?"';
  return;
 }
 if(literal(word)&&!word.unquotedGlob)return quote(word.value);
 if(word.kind!=='word'||word.refs.length||word.statusRef||word.unquotedGlob||!word.subs.length||
    !word.raw.startsWith('"')||!word.raw.endsWith('"'))return;
 const fragments=word.value.split('@sub');
 if(fragments.length!==word.subs.length+1)return;
 const substitutions:string[]=[];
 for(const [tool,...args] of word.subs){
  if(tool?.kind!=='word'||!literal(tool)||tool.value!=='date')return;
  const format=dateArguments(args);
  if(!format)return;
  substitutions.push('"$(/bin/date'+format.map(arg=>' '+quote(arg)).join('')+')"');
 }
 return fragments.map((fragment,index)=>quote(fragment)+(substitutions[index]??'')).join('');
}
const bundleMetadataKeys=new Set(['CFBundleShortVersionString','CFBundleVersion','CFBundleIdentifier']);
function bundleMetadataArguments(args:Word[]){
 const [action,file,key]=args;
 return args.length===3&&action?.value==='read'&&file&&isAbsolute(file.value)&&basename(file.value)==='Info.plist'&&
  key&&bundleMetadataKeys.has(key.value)?{file:file.value,key:key.value}:undefined;
}
function activeKTeamBundle(){
 const executable=process.execPath,contents=dirname(dirname(executable)),app=dirname(contents);
 if(basename(executable)==='KTeam'&&basename(contents)==='Contents'&&app.endsWith('.app'))return {executable,contents,resources:join(contents,'Resources')};
}
function installedConnectorRequirement(executable:string){
 try{
  execFileSync('/usr/bin/codesign',['--verify','--strict','--ignore-resources','-R=anchor apple generic and identifier "com.kteam.desktop"',executable],{stdio:'ignore',timeout:3500});
  const details=spawnSync('/usr/bin/codesign',['--display','--verbose=2',executable],{encoding:'utf8',timeout:3500});
  const team=details.status===0&&/^TeamIdentifier=([A-Z0-9]{10})$/m.exec(details.stderr??'')?.[1];
  if(team)return 'anchor apple generic and identifier "yzj-cli" and certificate leaf[subject.OU] = "'+team+'"';
 }catch{/* An unverified host cannot vouch for its bundled executable. */}
}
type Stage={words:Word[];redirect:string;next:string};
const separator=new Set([';','|','&&','||']);
const versionPattern=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const safeOutputFormat=/^(?:[a-zA-Z0-9 _=.,:/+-]|\\n|%%|%\{(?:http_code|response_code|time_total|size_download|content_type)\}){0,160}$/;

function staticProgram(word:Token):word is Word{
 return word.kind==='word'&&!word.refs.length&&!word.subs.length&&!word.statusRef&&!word.unquotedGlob&&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(word.value);
}

function stagesOf(command:string,allowProgramLines=false):Stage[]|undefined{
 let tokens:Token[];
 try{tokens=scanShell(command.trim());}catch{return;}
 const stages:Stage[]=[];
 let words:Word[]=[],redirect='';
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i]!;
  const program=allowProgramLines&&['python3','/usr/bin/python3','jq','/usr/bin/jq'].includes(words[0]?.value??'')&&staticProgram(token);
  if(literal(token)||pathReference(token)||program||token.kind==='word'&&words[0]?.value==='echo'&&echoArgument(token)!==undefined){if(redirect)return;words.push(token);continue;}
  if(token.kind!=='op')return;
  if(separator.has(token.value)){
   if(!words.length)return;
   stages.push({words,redirect,next:token.value});
   words=[];redirect='';continue;
  }
  const descriptor=words.at(-1);
  if(redirect||descriptor?.raw!=='2'||command.trim()[descriptor.start+1]!=='>')return;
  if(token.value==='>&1')redirect=' 2>&1';
  else if(token.value==='>'){
   const target=tokens[++i];
   if(!target||!literal(target)||target.value!=='/dev/null')return;
   redirect=' 2>/dev/null';
  }else return;
  words.pop();
 }
 if(words.length)stages.push({words,redirect,next:''});
 else if(stages.at(-1)?.next!==';')return;
 if(!stages.length||stages.length>32)return;
 const bindings=new Map<string,string>();
 for(const stage of stages){
  const first=stage.words[0];
  const binding=stage.words.length===1&&stage.next===';'&&!stage.redirect&&first&&literal(first)&&
   /^([A-Za-z_][A-Za-z0-9_]*)=(\/.+)$/.exec(first.value);
  if(!binding)break;
  const [,name,path]=binding;
  if(!name||!path||first.unquotedGlob||bindings.has(name)||/^(?:PATH|IFS|ENV|SHELL|HOME|BASH_ENV|(?:DY)?LD_.*)$/i.test(name))return;
  bindings.set(name,path);
 }
 if(!bindings.size)return stages;
 stages.splice(0,bindings.size);
 // Resolve literal bindings without running shell assignments or substitutions.
 const used=new Set<string>();
 for(let i=0;i<stages.length;i++){
  const stage=stages[i]!,[head,...args]=stage.words;
  if(!head)return;
  const referenced=stage.words.filter(pathReference);
  if(!referenced.length||echoPath(head.value,args))continue;
  const resolved=new Map<Word,Word>();
  for(const word of referenced){
   const name=word.refs[0],path=bindings.get(name);
   if(!path||!word.raw.startsWith('"')&&/\s/.test(path))return;
   const value=path+(pathReferencePattern.exec(word.raw)?.[1]??'');
   resolved.set(word,{...word,value,raw:quote(value),refs:[]});
   used.add(name);
  }
  const executable=resolved.get(head);
  if(executable){
   const values=args.map(word=>word.value);
   if(referenced.length!==1||!(connectorQuery(executable.value,args)||deviceDiagnosticArguments(executable.value,values)||
      deviceWifiChange(executable.value,values)||approvalCommand(executable.value,values)||enterpriseReadRequest(executable.value,values)))return;
  }else{
   const metadata=Object.hasOwn(commands,head.value)&&metadataArguments(head.value,args,stages[i-1]?.next==='|');
   if(!metadata||referenced.some(word=>!metadata.paths.includes(word)))return;
  }
  stage.words=stage.words.map(word=>resolved.get(word)??word);
 }
 return used.size===bindings.size?stages:undefined;
}

function shellSegments(command:string){
 let tokens:Token[];
 try{tokens=scanShell(command);}catch{return;}
 const parts:string[]=[];
 let from=0;
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i]!;
  if(token.kind!=='op'||(token.value!==';'&&token.value!=='&&'))continue;
  const prev=tokens[i-1];
  if(prev?.kind!=='word')return;
  parts.push(command.slice(from,prev.start+prev.raw.length).trim());
  const next=tokens[i+1];
  from=next?.kind==='word'?next.start:command.length;
 }
 const tail=command.slice(from).trim();
 if(tail)parts.push(tail);
 return parts;
}

const systemAppPattern=/^(?:\/System)?\/Applications\/[\p{L}\p{N}_. ()+-]+\.app/u;
function systemAppBundle(path:string){
 return systemAppPattern.exec(path)?.[0];
}
/** Final path only: not a symlink and not world-writable. Owner is root, or the
 * current user when the tool is inside the Xcode they installed. Group write stays
 * allowed because the hosted image gives /Applications to the admin group. */
function trustedPath(path:string,kind:'file'|'directory',allowCurrentUser:boolean){
 const stat=lstatSync(path,{bigint:true});
 if(stat.isSymbolicLink()||realpathSync(path)!==path)return;
 const uid=stat.uid,me=BigInt(process.getuid?.()??-1);
 if(uid!==0n&&!(allowCurrentUser&&uid===me))return;
 if((stat.mode&0o002n)!==0n)return;
 if(kind==='file'?!stat.isFile():!stat.isDirectory())return;
 return stat;
}
/** Xcode's scripting tool may live in the developer bin or the default toolchain.
 * /Applications/Xcode.app may point at Xcode_<version>.app on the data volume.
 * /usr/bin/sdef is only the developer-directory shim and is never executed. */
function systemDeclarationBinary(plist:boolean){
 try{
  if(plist){
   const real=realpathSync('/usr/bin/plutil');
   // Reached only from the fixed /usr/bin/plutil path. A root-owned, non-world-writable
   // file is the system tool even when a cryptex or firmlink rewrites the prefix.
   if(basename(real)!=='plutil'||!trustedPath(real,'file',false))return;
   return real;
  }
  const root=realpathSync('/Applications/Xcode.app');
  if(!/^Xcode(?:_\d+(?:\.\d+){0,3})?\.app$/.test(basename(root))||!trustedPath(root,'directory',true))return;
  for(const suffix of ['Contents/Developer/usr/bin/sdef','Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/sdef']){
   let real:string;
   try{real=realpathSync(join(root,suffix));}catch{continue;}
   if(!real.startsWith(root+'/')||basename(real)!=='sdef'||!real.endsWith('/usr/bin/sdef')||!trustedPath(real,'file',true))continue;
   return real;
  }
 }catch{return;}
}

// Read only the public application declaration with a system utility. Filters receive
// the returned bytes over stdin. No command text, filename or redirection reaches a shell.
function parseApplicationDeclaration(command:string,cwd:string){
 if(process.platform!=='darwin'||!/^\s*(?:\/usr\/bin\/)?(?:sdef|plutil)\s/.test(command))return;
 try{
  const tokens=scanShell(command.trim());
  const out=tokens.findIndex(t=>t.kind==='op');
  let scratch:string|undefined,source=command.trim();
  if(out===2&&tokens[out]?.value==='>'){
   const file=tokens[out+1],last=tokens[out-1];
   if(!file||!literal(file)||file.raw!==file.value||!last||!literal(last)||
      !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,120}\.(?:sdef|xml|txt)$/u.test(file.value))return;
   scratch=file.value;
   if(lstatSync(join(cwd,scratch),{throwIfNoEntry:false}))return;
   source=source.slice(0,last.start+last.raw.length)+' '+source.slice(file.start+file.raw.length);
  }
  const stages=stagesOf(source);
  if(!stages?.length||stages.length>16||stages.some(step=>step.words.some(w=>!literal(w)||w.unquotedGlob)))return;
  const first=stages[0]!,name=basename(first.words[0]!.value),requested=first.words.at(-1)!.value;
  const plist=name==='plutil';
  if(plist?(scratch||first.words.length!==3||first.words[1]?.value!=='-p'||!requested.endsWith('/Contents/Info.plist')):
     name!=='sdef'||first.words.length!==2)return;
  const requestedBundle=systemAppBundle(requested);
  if(!requestedBundle||first.redirect===' 2>&1')return;
  // The visible app may be a symlink into a sealed cryptex. The bytes we read must
  // still be inside that same bundle, not a different path that merely shares a name.
  const bundleReal=realpathSync(requestedBundle),path=realpathSync(requested);
  if(path!==bundleReal&&!path.startsWith(bundleReal+'/'))return;
  const stat=trustedPath(path,plist?'file':'directory',false),parent=statSync(cwd,{bigint:true});
  if(!stat||plist&&stat.size>1048576n)return;
  const binary=systemDeclarationBinary(plist);
  if(!binary)return;
  const filters:{program:string;args:string[];reset:boolean}[]=[];
  if(first.next&&!(scratch?[';','&&'].includes(first.next):first.next==='|'))return;
  for(let i=1;i<stages.length;i++){
   const stage=stages[i]!,[head,...rest]=stage.words;
   if(!head||stage.redirect||stage.next&&stage.next!=='|'&&(!scratch||![';','&&'].includes(stage.next)))return;
   const reset=stages[i-1]!.next!=='|',program=head.value,args=rest.map(arg=>arg.value);
   if(program==='grep'){
    if(reset&&args.pop()!==scratch)return;
    const pattern=args.pop();
    if(!pattern||pattern.length>200||!args.every(a=>/^-(?:[EinvF]+|[ABC][1-9]\d?)$/.test(a)))return;
    args.push('-e',pattern);
   }else if(program==='echo'){
    if(!reset||args.length!==1||!/^[-=]{1,40}$/.test(args[0]!))return;
   }else if(reset)return;
   else if(program==='head'){
    if(args.length>1||args.length&&!/^-[1-9]\d{0,3}$/.test(args[0]!))return;
   }else if(program==='sort'){
    if(args.length>1||args.length&&args[0]!=='-u')return;
   }else if(program==='sed'){
    if(args.length!==2||args[0]!=='-E'||!/^s\/[^/\r\n]{1,200}\/[^/\r\n]{0,100}\/[gp]*$/.test(args[1]!))return;
   }else return;
   filters.push({program,args,reset});
  }
  const profile='(version 1)(deny default)(allow sysctl-read)(allow process-exec (literal '+JSON.stringify(binary)+'))'+
   '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") '+
   '(literal '+JSON.stringify(binary)+') ('+(plist?'literal':'subpath')+' '+JSON.stringify(path)+'))';
  const writes=scratch?[{path:join(cwd,scratch),root:cwd,dev:String(parent.dev),ino:String(parent.ino)}]:[];
  return {command:'/usr/bin/sandbox-exec',profile,args:['-p',profile,binary,...(plist?['-p']:[]),path],
   env:{PATH:'/usr/bin:/bin',LC_CTYPE:'UTF-8'},stdin:undefined,declaration:path,filters,
   version:[stat.dev,stat.ino,stat.ctimeNs].join(':'),segments:stages.map(step=>step.words.map(w=>w.raw).join(' ')),
   reads:[{path},...(filters.length?writes:[])],writes};
 }catch{return;}
}

export function applicationDeclaration(command:string,cwd:string){
 if(process.platform!=='darwin')return;
 const direct=parseApplicationDeclaration(command,cwd);
 if(direct)return direct;
 // Inventory probes may mix process listings with a public declaration read.
 // Execute only the verified declaration. Process listings and stderr merges stay out.
 if(!applicationDiscovery(command,cwd))return;
 const parts=shellSegments(command);
 if(!parts||parts.length<2)return;
 for(const part of parts){
  if(part===command.trim())continue;
  const plan=parseApplicationDeclaration(part,cwd);
  if(plan)return plan;
 }
}

export function previewDeclaration(plan:NonNullable<ReturnType<typeof applicationDeclaration>>,content:string){
 if(!plan.filters.length)return plan.writes.length?'':content;
 const output:string[]=[];
 let current=content;
 for(const {program,args,reset} of plan.filters){
  if(reset&&current!==content)output.push(current);
  if(program==='echo'){current=args[0]+'\n';continue;}
  const result=spawnSync('/usr/bin/'+program,args,{cwd:'/',env:plan.env,input:reset?content:current,encoding:'utf8',timeout:1500,maxBuffer:1048576});
  if(result.status!==0&&!(program==='grep'&&result.status===1))throw Error('application_preview_failed');
  current=result.stdout;
 }
 return [...output,current].join('');
}

/**
 * Redirect app searches that probe processes or filter bundle metadata.
 * This recognizer never grants execution or translates the shell into another operation.
 */
export function applicationDiscovery(command:string,cwd?:string):boolean{
 if(process.platform!=='darwin'||!/\b(?:ps|pgrep|lsof|strings|sdef|plutil)\b/.test(command))return false;
 // A bundle query may save its output for later filters instead of piping it.
 // This parse is used only for declining and replanning. Never compile the rewritten text.
 let stages=stagesOf(command),scratch:string|undefined;
 if(!stages&&cwd&&isAbsolute(cwd)){
  let tokens:Token[];
  try{tokens=scanShell(command);}catch{return false;}
  const output=tokens.findIndex(t=>t.kind==='op');
  const target=tokens[output+1];
  if(output<2||tokens[output]?.value!=='>'||!target||!literal(target)||target.raw!==target.value||
     !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,127}$/u.test(target.value))return false;
  scratch=target.value;
  try{lstatSync(join(cwd,scratch));return false;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return false;}
  const last=tokens[output-1];
  if(last?.kind!=='word')return false;
  stages=stagesOf(command.slice(0,last.start+last.raw.length)+' '+command.slice(target.start+target.raw.length));
  if(!stages||!['sdef','strings','plutil'].includes(basename(stages[0]!.words[0]!.value))||
     ![';','&&'].includes(stages[0]!.next))return false;
 }
 if(!stages||stages.length<2)return false;
 let processes=false,application=false,filteredSearch=false;
 let source:'process'|'bundle'|undefined;
 for(const [index,{words}] of stages.entries()){
  const [head,...args]=words;
  if(!head||!literal(head)||head.unquotedGlob)return false;
  const name=head.value.replace(/^\/(?:usr\/)?s?bin\//,'');
  const piped=stages[index-1]?.next==='|';
  if(!piped)source=undefined;
  if(name==='echo'&&echoPath(name,args))continue;
  if(!args.every(literal))return false;
  const bundle=args.some(arg=>/^(?:~|\/System)?\/Applications\/[^/]+\.app(?:\/|$)/i.test(arg.value));
  if(scratch&&index===0&&!bundle)return false;
  if(['ps','pgrep','lsof'].includes(name)){
   processes=true;
   if(name==='ps'&&args.every(arg=>/^-?[axuefA]+$/.test(arg.value)))source='process';
  }else if(['which','type','command'].includes(name)){
   if(!pathLookupArguments(name,args))return false;
  }else if(name==='grep'||name==='rg'){
   const operands=args.filter(arg=>!arg.value.startsWith('-'));
   if(piped?operands.length!==1:!scratch||operands.length!==2||operands[1]?.value!==scratch)return false;
   if((source||!piped)&&!args.some(arg=>/^-[^-]*v/.test(arg.value)))filteredSearch=true;
  }else if(name==='sed'){
   if(!piped||args.length!==2||args[0]?.value!=='-E'||!/^s\/[^/]+\/[^/]*\/[gp]*$/.test(args[1]!.value))return false;
  }else if(name==='strings'||name==='sdef'){
   if(bundle)source='bundle';
  }else if(name==='plutil'){
   if(args.length!==2||args[0]?.value!=='-p')return false;
  }else if(name==='sort'){
   if(!piped||args.some(arg=>arg.value!=='-u'))return false;
  }else if(!['echo','ls','cat','head','tail','cut','file','stat','wc'].includes(name))return false;
  if(bundle&&['ls','cat','strings','sdef','plutil','file','stat'].includes(name))application=true;
 }
 return scratch?filteredSearch:processes&&application||filteredSearch;
}

/** Only one unambiguous named device can be considered for a pairing change. */
export function terminalDevicePairing(command:string){
 if(!/\biphone-control\b/.test(command))return;
 const stages=stagesOf(command);
 if(!stages)return;
 for(const {words,redirect} of stages){
  const [name,...args]=words;
  const change=deviceWifiChange(name!.value,args.map(word=>word.value));
  if(change)return {...change,target:stages.length===1&&!redirect&&words.every(word=>literal(word)&&!word.unquotedGlob)?change.target:undefined};
 }
}

/** Describes literal targets on an approval card. The command still requires approval. */
export function enterpriseApprovalTargets(command:string):string[]|undefined{
 if(!/\byzj-cli\b/.test(command))return;
 const stages=stagesOf(command);
 if(!stages?.length)return;
 const managedPath=resolve(getConfigDir(),'tools','yzj-cli',process.platform+'-'+process.arch,'yzj-cli');
 const targets=new Set<string>();
 for(const {words,redirect,next} of stages){
  const [name,...args]=words.map(word=>word.value);
  if(!name||(name!=='yzj-cli'&&name!==managedPath)||!approvalCommand(name,args)||redirect||next&&next!=='&&'||
     words.some(word=>!literal(word)||word.unquotedGlob))return;
  const flags=new Map<string,string>();
  let confirmed=false;
  for(let i=3;i<args.length;i++){
   const flag=args[i]!;
   if(flag==='--yes'&&!confirmed){confirmed=true;continue;}
   const value=args[++i];
   if(!value||flags.has(flag)||!['--form-def-id','--form-inst-id','--flow-inst-id','--remark'].includes(flag)||
      (flag==='--remark'?value.length>256||value.startsWith('-'):!/^[\w.][\w.:-]{0,127}$/.test(value)))return;
   flags.set(flag,value);
  }
  const target=flags.get('--form-inst-id');
  if(!confirmed||!target||!flags.has('--form-def-id')||!flags.has('--flow-inst-id')||targets.has(target))return;
  targets.add(target);
 }
 return [...targets];
}

export function terminalEnterpriseApproval(command:string){
 return /\byzj-cli\b/.test(command)&&/\bapproval[ \t]+flow[ \t]+approve\b/.test(command);
}

/** Recognizes a query inside an unverified shell sequence only to redirect it. */
export function terminalEnterpriseReadRequest(command:string){
 if(!/\byzj-cli\b/.test(command))return false;
 if(stagesOf(command)?.some(({words:[name,...args]})=>name&&enterpriseReadRequest(name.value,args.map(word=>word.value))))return true;

 // Control flow and substitutions never become an executable diagnostic plan.
 // Recognize their literal command positions only so the agent can retry the reads directly.
 function containsRead(tokens:Token[]):boolean{
  let commandPosition=true;
  return tokens.some((token,index)=>{
   if(token.kind==='op'){
    if(separator.has(token.value))commandPosition=true;
    return false;
   }
   if(token.subs.some(containsRead))return true;
   if(!commandPosition)return false;
   if(literal(token)&&['do','then','else','elif'].includes(token.raw))return false;
   commandPosition=false;
   if(!literal(token)||token.unquotedGlob)return false;
   const args=tokens.slice(index+1,index+4).filter(literal).map(word=>word.value);
   return enterpriseReadRequest(token.value,args);
  });
 }
 try{return containsRead(scanShell(command));}catch{return false;}
}

// A literal HTTP User-Agent is a sequence of product tokens and optional comments.
const publicUserAgent=/^[A-Za-z][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+(?: (?:[A-Za-z][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+|\([A-Za-z0-9 ._;:+,/-]+\)))*$/;
const browserAgent=/^Mozilla\/5\.0 \((?:Macintosh; Intel Mac OS X \d{1,2}(?:_\d{1,2}){1,2}|Windows NT \d{1,2}\.\d; Win64; x64|X11; Linux x86_64)\) AppleWebKit\/\d{3}\.\d{1,3} \(KHTML, like Gecko\) (?:Chrome|Version)\/\d{1,3}(?:\.\d{1,4}){1,3} Safari\/\d{3}\.\d{1,3}$/;

function publicCurlOptions(words:Word[],jsonUrl?:(raw:string)=>string|undefined,output:'file'|'stdout'='file',space=false){
 const args=words.map(word=>word.value);
 if(words.some(word=>word.unquotedGlob))return;
 const options={url:'',destination:'',redirect:false,fail:false,timeout:output==='stdout'?15:30,format:'',userAgent:'',accept:''};
 for(let i=0;i<args.length;i++){
  const argument=args[i]!;
  const attached=/^-(m|A|H|X|o|w)(.+)$/.exec(argument);
  const value=attached?'-'+attached[1]:argument;
  const operand=()=>attached?attached[2]:args[++i];
  if(space&&['-H','--header'].includes(value))return;
  if(/^-[fsSL]+$/.test(value)){options.fail ||= value.includes('f');options.redirect ||= value.includes('L');continue;}
  if(['--fail','--silent','--show-error','--location'].includes(value)){options.fail ||= value==='--fail';options.redirect ||= value==='--location';continue;}
  if(['-A','--user-agent'].includes(value)){
   const agent=operand()??'';
   if(options.userAgent||agent.length>256||!publicUserAgent.test(agent))return;
   if(space&&!browserAgent.test(agent))return;
   options.userAgent=agent;continue;
  }
  if(['-X','--request'].includes(value)){if(operand()!=='GET')return;continue;}
  if(['-H','--header'].includes(value)){
   if(options.accept||operand()?.toLowerCase()!=='accept: application/json')return;
   options.accept='application/json';continue;
  }
  if(['-o','--output'].includes(value)&&!options.destination){options.destination=operand()??'';if(!options.destination)return;continue;}
  if(['-w','--write-out'].includes(value)&&!options.format){options.format=operand()??'';if(!safeOutputFormat.test(options.format))return;continue;}
  if(['-m','--max-time'].includes(value)){
   const time=operand()??'';
   if(!/^(?:[1-9]|[1-5][0-9]|60)$/.test(time))return;
   options.timeout=Number(time);continue;
  }
  const address=value==='--url'?operand():value;
  if(!address)return;
  const verified=(jsonUrl??publicApiReadUrl)(address);
  if(verified){if(options.url)return;options.url=verified;continue;}
  if(jsonUrl)return;
  if(options.url||!/^https?:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/i.test(address))return;
  try{
   const url=new URL(address);
   if(!url.hostname.includes('.')||url.port||url.username||url.password)return;
   options.url=url.href;
  }catch{return;}
 }
 if(!options.url||jsonUrl&&options.redirect&&!space)return;
 if(space&&(options.destination||options.format)){
  if(options.destination!=='/dev/null'||!/%\{(?:http_code|response_code|time_total|size_download|content_type)\}/.test(options.format))return;
  return options;
 }
 if(output==='stdout')return !options.destination||options.destination==='-'?options:undefined;
 if(options.destination&&options.destination!=='/dev/null'&&options.destination!=='-')return options;
}

export function publicGitHubUrl(value:string){
 if(!/^https:\/\/api\.github\.com\/[a-z\d_.\/-]+(?:\?[\w.=&:-]{1,200})?$/i.test(value))return;
 const [path]=value.slice('https://api.github.com'.length).split('?');
 if(path==='/rate_limit')return value.includes('?')?undefined:new URL(value).href;
 const repo=/^\/repos\/[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}(?:\/(?:releases(?:\/latest)?|commits|issues|pulls|tags))?$/i.test(path!);
 const profile=/^\/(?:users|orgs)\/[a-z\d][a-z\d-]{0,38}(?:\/repos)?$/i.test(path!);
 if(!repo&&!profile||path!.split('/').some(part=>part==='.'||part==='..'))return;
 const url=new URL(value);
 const queryPatterns=new Map([
  ['page',/^[1-9]\d{0,4}$/],['per_page',/^(?:[1-9]\d?|100)$/],['sha',/^[a-f\d]{7,40}$/i],
  ['state',/^(?:open|closed|all)$/],['since',/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/],['until',/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/],
  ['sort',/^(?:created|updated|pushed|full_name|comments)$/],['direction',/^(?:asc|desc)$/],
 ]);
 const keys=new Set<string>();
 for(const [key,parameter] of url.searchParams){
  if(keys.has(key)||!queryPatterns.get(key)?.test(parameter))return;
  keys.add(key);
 }
 return url.href;
}

export function publicApiReadUrl(raw:string){
 if(/^https:\/\/(?:api\.fxtwitter\.com|publish\.x\.com)\//.test(raw))return publicJsonUrl(raw);
 return publicGitHubUrl(raw);
}

// Only the loop grammar expands variables. Each expanded request still goes through the pipeline parser.
function publicReadLoop(command:string){
 if(!/\bfor\b/.test(command))return;
 let tokens:Token[];
 try{tokens=scanShell(command.trim());}catch{return;}
 const word=(i:number,s:string)=>tokens[i]?.kind==='word'&&tokens[i]?.value===s;
 const op=(i:number,s:string)=>tokens[i]?.kind==='op'&&tokens[i]?.value===s;
 const start=word(0,'cd')&&tokens[1]&&literal(tokens[1])&&op(2,'&&')?3:0;
 if(!word(start,'for')||!word(start+2,'in'))return;
 const variable=tokens[start+1]?.value;
 if(!variable||!/^\w+$/.test(variable))return;
 let i=start+3;
 const items:string[]=[];
 for(;i<tokens.length&&!op(i,';');i++){
  const item=tokens[i]!;
  if(!literal(item)||!/^[A-Za-z0-9_-]{1,64}$/.test(item.value)||items.length===16)return;
  items.push(item.value);
 }
 if(!items.length||!op(i++,';')||!word(i++,'do'))return;
 if(word(i,'echo')){
  for(i++;i<tokens.length&&!op(i,';');i++){
   const label=tokens[i]!;
   if(label.kind!=='word'||label.subs.length||label.statusRef||label.refs.some(ref=>ref!==variable))return;
  }
  if(!op(i++,';'))return;
 }
 if(!word(i,'curl')&&!word(i,'/usr/bin/curl'))return;
 const first=tokens[i]!;
 if(first.kind!=='word'||!op(tokens.length-2,';')||!word(tokens.length-1,'done'))return;
 const body=tokens.slice(i,-2);
 const references=body.filter((token):token is Word=>token.kind==='word'&&token.refs.length>0);
 if(references.length!==1)return;
 const target=references[0]!;
 if(target.refs.length!==1||target.refs[0]!==variable||!target.raw.startsWith('"https://')||!target.raw.endsWith('"')||
    target.subs.length||target.statusRef||target.unquotedGlob)return;
 const last=body.at(-1);
 if(last?.kind!=='word')return;
 const source=command.trim(),urls:string[]=[];
 for(const item of items){
  // Expand only the verified URL word, then classify the entire loop body just like a standalone read.
  const url=publicApiReadUrl(target.value.replace('@var',item));
  if(!url)return;
  const expanded=source.slice(first.start,target.start)+quote(url)+source.slice(target.start+target.raw.length,last.start+last.raw.length);
  const stages=stagesOf(expanded,true),read=stages&&publicApiPipeline(stages);
  if(!read||read.kind==='unverified'||(read.kind==='retry'?read.url:read.options.url)!==url)return;
  urls.push(url);
 }
 return urls;
}

// Permit projections and string interpolation over stdin, with no jq names,
// variables, modules or flags that could read files or the process environment.
const jqProjectionToken=/\s|\.(?:[a-zA-Z_]\w*)?|\d+|[()[\]{},:|?]|\blength\b|"(?:[^"\\]|\\["\\/bfnrt]|\\\(\.[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*(?:\[\d{0,5}(?::\d{0,5})?\])?\))*"/y;
function jqProjection(filter:string,pattern=jqProjectionToken){
 const tokens=new RegExp(pattern);
 while(tokens.lastIndex<filter.length)if(!tokens.test(filter))return false;
 return true;
}

// Public JSON formatting allows field pipelines inside interpolation and fixed-text
// substitutions. Regex operators, dynamic substitutions and arbitrary jq builtins are excluded.
const publicJqField=String.raw`\.(?:[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)?(?:\[\d{0,5}(?::\d{0,5})?\])?`;
const literalGsub=String.raw`gsub\(\s*"(?:[ A-Za-z0-9_-]|\\[nrt]){1,16}"\s*;\s*"(?:[ A-Za-z0-9_-]|\\[nrt]){0,16}"\s*\)`;
const publicJqStep=String.raw`(?:${publicJqField}|${literalGsub}|length\b)`;
const publicJqInterpolation=String.raw`\\\(\s*${publicJqStep}(?:\s*\|\s*${publicJqStep}){0,8}\s*\)`;
const publicJqString=String.raw`"(?:[^"\\]|\\["\\/bfnrt]|${publicJqInterpolation})*"`;
const publicJqToken=new RegExp([publicJqString,literalGsub,publicJqField,String.raw`\s+|\d+|[()[\]{},:|?]|\blength\b`].join('|'),'y');
type PublicFilter={tool:string;args:string[];mergeError:boolean};
const publicFilterNames=new Set(['jq','python3','head','tail','wc','cut','sort','uniq','grep','sed','tr','awk']);
const publicJqFlags=new Set(['-r','-c','-rc','-cr','--raw-output','--compact-output']);

function publicFilter(stage:Stage):PublicFilter|'retry'|undefined{
 const [head,...args]=stage.words,name=head!.value;
 if(!publicFilterNames.has(name)||stage.redirect&&stage.redirect!==' 2>&1')return;
 const values=args.map(word=>word.value);
 const mergeError=!!stage.redirect;
 if(name==='jq'){
  const script=args.at(-1);
  if(!script||!staticProgram(script)||!script.value||script.value.startsWith('-')||
    !args.slice(0,-1).every(word=>literal(word)&&publicJqFlags.has(word.value)))return;
  if(!literal(script)||script.value.length>512||!jqProjection(script.value,publicJqToken))return 'retry';
  return {tool:'/usr/bin/jq',args:['-L','/dev/null',...values],mergeError};
 }
 if(name==='python3')return args.length===2&&literal(args[0]!)&&values[0]==='-c'&&staticProgram(args[1]!)?'retry':undefined;
 if(!args.every(word=>literal(word)&&!word.unquotedGlob))return;
 if(name==='wc'){
  if(values.length>1||values.length&&!/^-[clmw]+$/.test(values[0]!))return;
  return {tool:'/usr/bin/wc',args:values,mergeError};
 }
 if(name==='cut'){
  if(values.length!==2||!['-b','-c'].includes(values[0]!)||!/^[1-9]\d{0,3}(?:-[1-9]\d{0,3})?$/.test(values[1]!))return;
  return {tool:'/usr/bin/cut',args:values,mergeError};
 }
 const filter=metadataArguments(name,args,true,true);
 if(filter&&!filter.paths.length)return {tool:commands[name]!,args:filter.flags,mergeError};
}

function spaceReadFilter(stage:Stage):PublicFilter|undefined{
 const [head,...args]=stage.words,name=head!.value;
 if(stage.redirect||!args.every(word=>literal(word)&&!word.unquotedGlob))return;
 const values=args.map(word=>word.value);
 if(name==='sed'&&values.length===2&&values[0]==='-e'&&values[1]==='s/<[^>]*>//g'||
    name==='tr'&&values.length===3&&values[0]==='-s'&&values[1]==='\\n '&&values[2]===' \\n')
  return {tool:commands[name]!,args:values,mergeError:false};
 if(!['head','tail','wc','cut'].includes(name))return;
 const filter=publicFilter(stage);
 if(filter!=='retry')return filter;
}

function publicApiPipeline(original:Stage[],space=false){
 const stages=original.map(stage=>{
  const [head,...args]=stage.words,name=head?.value;
  if(!name?.startsWith('/usr/bin/'))return stage;
  const short=name.slice('/usr/bin/'.length);
  return short==='curl'||publicFilterNames.has(short)?{...stage,words:[{...head!,value:short},...args]}:stage;
 });
 const start=stages.findIndex(stage=>stage.words[0]?.value==='curl');
 if(start<0||stages.slice(0,start).some(stage=>{
  const [name,...args]=stage.words;
  if(space&&['command','type','which'].includes(name?.value??''))
   return ![';','&&'].includes(stage.next)||!!stage.redirect||!stage.words.every(literal)||!pathLookupArguments(name!.value,args);
  return stage.next!=='&&'||stage.redirect||stage.words.some(word=>!literal(word)||word.unquotedGlob)||
   !(name?.value==='echo'||name?.value==='cd'&&args.length===1&&args[0]?.value);
 }))return;
 const [request,...rest]=stages.slice(start);
 if(!request!.words.every(literal)||
    [request!,...rest].some((stage,index)=>stage.next!==(index<rest.length?'|':'')))return;
 const options=publicCurlOptions(request!.words.slice(1),space?spacePublicUrl:publicApiReadUrl,'stdout',space);
 if(!options||request!.redirect&&!(space&&options.destination==='/dev/null'&&request!.redirect===' 2>&1'))return;
 const filters:PublicFilter[]=[];
 let retry=rest.length>8;
 for(const stage of rest){
  if(!literal(stage.words[0]!)||stage.words[0]!.unquotedGlob)return;
  const filter=space?spaceReadFilter(stage):publicFilter(stage);
  if(!filter)return {kind:'unverified' as const,stage};
  if(filter==='retry')retry=true;
  else filters.push(filter);
 }
 if(retry)return {kind:'retry' as const,url:options.url};
 return {kind:'execute' as const,start,stages,options:{...options,filters,...(space?{spaceRead:true}:{})}};
}

// Opt-in only. Callers must bind this plan to a live Space and web_fetch permission.
export function spacePublicRead(command:string):TerminalAnalysis['diagnostic']{
 if(process.platform==='win32'||command.length>8192||!/^\s*(?:(?:\/usr\/bin\/)?curl|command|which|type)[ \t]/.test(command))return;
 // The shell lexer rejects backslashes in double quotes. Only normalize a verified
 // curl format string, whose substitutions are expanded by the worker.
 const source=command.replace(/((?:-w|--write-out)[ \t]+)"([^"\r\n]{1,160})"/g,(raw,prefix,format)=>
  safeOutputFormat.test(format)?prefix+"'"+format+"'":raw);
 const stages=stagesOf(source);
 if(!stages||stages.length>5)return;
 const read=publicApiPipeline(stages,true);
 if(read?.kind!=='execute'||read.start!==0&&(read.start!==1||read.options.destination!=='/dev/null'||
    !['command','type','which'].includes(stages[0]!.words[0]!.value)))return;
 return {stages:read.stages,device:false,enterprise:false,download:false,publicApi:read};
}

// The first filter reads precisely the newly downloaded file. Later filters
// consume only stdin. Pass their fixed executables and literal argv to the
// download worker so none of them needs to reopen the published pathname.
function filteredDownload(stages:Stage[]){
 if(stages.some(stage=>stage.redirect||stage.words.some(word=>!literal(word)||word.unquotedGlob)))return;
 const start=stages[0]?.words[0]?.value==='cd'?1:0;
 if(start&&(stages[0]!.words.length!==2||stages[0]!.next!=='&&'))return;
 const request=stages[start];
 if(request?.words[0]?.value!=='curl'||request.next!=='&&')return;
 const options=publicCurlOptions(request.words.slice(1));
 const filters=stages.slice(start+1);
 if(!options||!filters.length||filters.length>5)return;
 const commands=[];
 for(const [index,stage] of filters.entries()){
  const [tool,...args]=stage.words,name=tool!.value;
  if(!['grep','sort','uniq','head','tail'].includes(name)||stage.next!==(index+1<filters.length?'|':''))return;
  const filter=metadataArguments(name,args,index>0,true);
  if(!filter||(index===0?filter.paths.length!==1||filter.paths[0]!.value!==options.destination:filter.paths.length!==0))return;
  commands.push({tool:'/usr/bin/'+name,args:filter.flags});
 }
 return {start,options,commands};
}

function metadataArguments(name:string,args:Word[],piped:boolean,downloadFilter=false):{flags:string[];paths:Word[]}|undefined{
 const flags:string[]=[];
 if(name==='ls'){
  while(args[0]?.value.startsWith('-')&&args[0].value!=='--'){
   const option=args.shift()!.value;
   if(!/^-[1aAbcCdfFgGhiklmnopqrsStTuUvwx]+$/.test(option))return;
   flags.push(option);
  }
 }else if(name==='file'){
  while(args[0]?.value.startsWith('-')&&args[0].value!=='--'){
   const option=args.shift()!.value;
   if(!/^-[bhi]+$/.test(option)&&!['--brief','--mime-type','--mime','--no-dereference'].includes(option))return;
   flags.push(option);
  }
 }else if(name==='stat'&&args[0]?.value==='-f'){
  const [option,pattern]=args.splice(0,2);
  if(process.platform!=='darwin'||!pattern||!/^(?:%[ildNpsz]|%S?[amcB]|[ |,:.-]){1,64}$/.test(pattern.value))return;
  flags.push(option!.value,pattern.value);
 }else if(name==='head'||name==='tail'){
  const first=args[0]?.value;
  if(first&&/^-[0-9]{1,5}$/.test(first))flags.push(args.shift()!.value);
  else if(first==='-n'||first==='-c'){
   const [option,n]=args.splice(0,2);
   if(!n||!/^\d{1,5}$/.test(n.value))return;
   flags.push(option!.value,n.value);
  }
  if(!args.length&&!piped)return;
 }else if(name==='grep'){
  const first=args[0]?.value;
  const mode=first?.startsWith('-')?args.shift()!.value:'';
  const pattern=args.shift();
  if(!pattern||!(downloadFilter&&mode==='-o')&&!['','-ho','-oh','-v','-Fv','-vF','-c','-Fc','-n','-E'].includes(mode)||(!args.length&&!piped))return;
  if(['-c','-Fc','-n','-E'].includes(mode)&&(!piped||args.length))return;
  if(mode)flags.push(mode);
  flags.push('-e',pattern.value);
 }else if(name==='awk'){
  if(!piped)return;
  const values=args.map(word=>word.value);
  const separator=values[0]==='-F'?values.splice(0,2)[1]:values[0]?.startsWith('-F')?values.shift()!.slice(2):undefined;
  if(separator!==undefined&&!['|',',',':'].includes(separator))return;
  const [script]=values;
  if(values.length!==1||!script)return;
  // Accept only projections from the input stream. General awk programs can
  // run commands or read and write additional files.
  const print=/^\{\s*print\s+\$\d{1,3}(?:\s*,\s*\$\d{1,3}){0,8}\s*\}$/;
  const printf=/^\{\s*printf\s+"(?:%s|[ |,:-]|\\n){1,80}"(?:\s*,\s*\$\d{1,3}){1,9}\s*\}$/;
  if(!print.test(script)&&!printf.test(script))return;
  return {flags:separator===undefined?[script]:['-F',separator,script],paths:[]};
 }else if(name==='tr'){
  if(!piped||args.length!==2||args.some(word=>!word.value||word.value.startsWith('-')))return;
  return {flags:args.map(word=>word.value),paths:[]};
 }else if(name==='sed'){
  const [quiet,script]=args;
  if(!piped)return;
  if(args.length===1&&quiet&&/^s#\/[A-Za-z0-9_. /-]+\/#~\/#$/.test(quiet.value))return {flags:[quiet.value],paths:[]};
  if(args.length!==2||quiet?.value!=='-n'||!script||!/^\d{1,4}(?:,\d{1,4})?p$/.test(script.value))return;
  return {flags:[quiet.value,script.value],paths:[]};
 }else if(name==='sort'||name==='uniq'){
  if(!piped||args.length&&!(args.length===1&&(name==='uniq'&&args[0]?.value==='-c'||downloadFilter&&name==='sort'&&args[0]?.value==='-u')))return;
  return {flags:args.map(word=>word.value),paths:[]};
 }else if(name==='shasum'){
  if(args.shift()?.value!=='-a'||args.shift()?.value!=='256')return;
  flags.push('-a','256');
 }
 if(args[0]?.value==='--')args.shift();
 if(args.some(word=>!word.value||word.value.startsWith('-'))||!args.length&&['file','stat','cat','shasum'].includes(name))return;
 return {flags,paths:args};
}

// A directory search selects names only. It cannot expand the content-read scope
// of cat, grep, checksum or the reference file, even in a compound command.
function recentNames(words:Word[]){
 if(words.some(w=>!literal(w)||w.unquotedGlob))return;
 const args=words.map(w=>w.value),roots:string[]=[];
 while(args.length&&args[0]&&!args[0].startsWith('-'))roots.push(args.shift()!);
 if(!roots.length||roots.length>8||args.shift()!=='-maxdepth')return;
 const maxDepth=args.shift();
 if(!maxDepth||!/^[1-4]$/.test(maxDepth)||args.shift()!=='-newer')return;
 const reference=args.shift();
 if(!reference||reference.startsWith('-'))return;
 const grouped=args[0]==='(';
 if(grouped){args.shift();if(args.pop()!==')')return;}
 const names:string[]=[];
 while(args.length){
  const flag=args.shift(),pattern=args.shift();
  if(!flag||!['-name','-iname'].includes(flag)||!pattern||pattern.startsWith('.')||
     !/^[\p{L}\p{N}_.?* -]{1,100}$/u.test(pattern)||names.length>=47)return;
  names.push(flag,pattern);
  if(!args.length)break;
  if(!grouped||args.shift()!=='-o'||!args.length)return;
  names.push('-o');
 }
 if(!names.length)return;
 return {roots,reference,maxDepth:Number(maxDepth),names};
}
function inspectionOptions(name:string,args:Word[],piped:boolean){
 if(name!=='grep')return metadataArguments(name,args,piped);
 const flags:string[]=[];
 while(/^-[niEFvc]+$/.test(args[0]?.value??''))flags.push(args.shift()!.value);
 const pattern=args.shift();
 if(!pattern?.value||!args.length&&!piped||args.some(a=>a.value.startsWith('-')))return;
 return {flags:[...flags,'-e',pattern.value],paths:args};
}
export function spaceFileInspection(command:string):Diagnostics|undefined{
 if(process.platform==='win32'||!/(?:^|[;&\s])find\s/.test(command)||command.length>8192)return;
 const stages=stagesOf(command.replace(/(^|\s)\\([()])(?=\s|$)/g,"$1'$2'"));
 if(!stages?.length||stages.length>16)return;
 let found=false;
 for(const [index,stage] of stages.entries()){
  const [head,...args]=stage.words,name=head?.value,piped=stages[index-1]?.next==='|';
  if(!name||stage.words.some(w=>!literal(w)||w.unquotedGlob)||stage.next==='||')return;
  if(name==='find'){
   if(piped||found||!recentNames(args))return;
   found=true;
  }else if(name==='cd'){
   if(piped||index!==0||args.length!==1||stage.next!=='&&')return;
  }else if(name==='echo'){
   if(!args.every(w=>echoArgument(w)!==undefined))return;
  }else if(!['cat','grep','shasum','stat','head','tail'].includes(name)||!inspectionOptions(name,args,piped))return;
 }
 if(found)return {stages,download:false,device:false,enterprise:false,spaceInspection:true};
}

/** Recognition for a non-executing retry only. A desktop settings request cannot go through the mobile listener. */
export function assistantServiceDiscovery(command:string,mobilePort?:number){
 if(!/\b(?:curl|lsof)\b/.test(command))return false;
 const stages=stagesOf(command);
 if(!stages?.length||stages.length>6||stages.some(s=>s.words.some(w=>!literal(w)||w.unquotedGlob)))return false;
 const [first,...rest]=stages,[name,...args]=first!.words.map(w=>w.value);
 if(name==='lsof'){
  // Do not disclose a machine-wide inventory of listening services. A specific port or PID is a different request.
  const tail=rest[0]?.words.map(w=>w.value).join(' ');
  return first!.next==='|'&&rest.length===1&&!!tail&&/^head (?:-n |-)\d{1,3}$/.test(tail)&&
   args.includes('-iTCP')&&args.includes('-sTCP:LISTEN')&&args.every(a=>['-iTCP','-sTCP:LISTEN','-P','-n','-nP','-Pn'].includes(a));
 }
 if(name!=='curl'||!mobilePort)return false;
 let output='',found=false;
 for(let i=0;i<args.length;i++){
  const arg=args[i]!;
  if(['-q','-s','-sS','--silent'].includes(arg))continue;
  if(arg==='-m'||arg==='--max-time'){if(!/^[1-9]\d?$/.test(args[++i]??''))return false;continue;}
  if(arg==='-w'||arg==='--write-out'){const format=args[++i];if(!format||!safeOutputFormat.test(format))return false;continue;}
  if(arg==='-o'||arg==='--output'){
   if(output)return false;
   output=args[++i]??'';
   if(!/^\/tmp\/[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(output)&&output!=='/dev/null')return false;
   continue;
  }
  const target=/^http:\/\/(?:127\.0\.0\.1|localhost):(\d{1,5})(?:\/|\/v1\/model-settings)?$/.exec(arg);
  if(found||!target||Number(target[1])!==mobilePort)return false;
  found=true;
 }
 return found&&rest.every((stage,index)=>{
  const [tool,...values]=stage.words.map(w=>w.value);
  const piped=stages[index]?.next==='|';
  if(tool==='echo')return !piped&&!values.length;
  if(tool==='wc')return !piped&&!!output&&values.length===2&&values[0]==='-c'&&values[1]===output;
  return tool==='head'&&values[0]==='-c'&&/^\d{1,5}$/.test(values[1]??'')&&
   (piped?values.length===2:!!output&&values.length===3&&values[2]===output);
 });
}

function otherDiagnostic(stages:Stage[]):Diagnostics|undefined{
 let download=false,diagnostic=false,device=false,enterprise=false,processInfo=false,modelRequested=false,modelProbeBase:string|undefined;
 for(let i=0;i<stages.length;i++){
  const [head,...args]=stages[i]!.words,piped=stages[i-1]?.next==='|';
  if(!head||!literal(head)||head.unquotedGlob)return;
  const name=head.value;
  if(name!=='echo'&&args.some(word=>!literal(word)))return;
  if(name==='curl'){
   if(piped||args.some(word=>word.unquotedGlob))return;
   const probe=configuredModelProbe(args.map(word=>word.value));
   if(probe){
    if(modelProbeBase&&probe.baseUrl!==modelProbeBase||modelRequested&&probe.body)return;
    modelProbeBase=probe.baseUrl;modelRequested ||= !!probe.body;
   }else{if(!publicCurlOptions(args))return;download=true;}
  }
  else if(name==='cd'){if(piped||stages[i]!.next!=='&&'||args.length!==1||args[0]?.unquotedGlob||!args[0]?.value)return;}
  else if(name==='echo'){if(!echoPath(name,args)&&args.some(word=>echoArgument(word)===undefined))return;}
  else if(name==='date'){if(!dateArguments(args))return;}
  else if(name==='which'||name==='type'||name==='command'){if(piped||!pathLookupArguments(name,args))return;diagnostic=true;}
  else if(!piped&&versionQuery(name,args)){diagnostic=true;}
  else if(!piped&&processLookup(name,args)){processInfo=true;diagnostic=true;}
  else if(name==='defaults'){if(!bundleMetadataArguments(args))return;diagnostic=true;}
  else if(name==='true'){if(args.length)return;}
  else if(!piped&&args.every(word=>!word.unquotedGlob)&&deviceDiagnosticArguments(name,args.map(word=>word.value))){device=true;}
  else if(!piped&&args.every(word=>!word.unquotedGlob)&&connectorQuery(name,args)){
   diagnostic=true;
   enterprise ||= yzjAccountRead(args.map(word=>word.value),jqProjection);
  }
  else if(Object.hasOwn(commands,name)&&metadataArguments(name,args,piped)){
   diagnostic ||= ['ls','file','stat','shasum'].includes(name)||['cat','grep'].includes(name)&&args.some(word=>word.value.includes('/tools/yzj-cli/'));
  }
  else return;
 }
 if(enterprise&&(download||modelProbeBase))return;
 if(download||diagnostic||device||modelProbeBase)return {stages,download,device,enterprise,processInfo,modelProbeBase};
}

type DownloadOptions=NonNullable<ReturnType<typeof publicCurlOptions>>;
const chromeContents='/Applications/Google Chrome.app/Contents';
function chromeMetadataQuery(command:string):'version'|'inventory'|undefined{
 if(process.platform!=='darwin'||!command.includes('--version')||!command.includes('Chrome'))return;
 const stages=stagesOf(command);
 if(!stages?.length||stages.some(stage=>stage.words.some(word=>!literal(word)||word.unquotedGlob)))return;
 const [first,...rest]=stages;
 const words=first!.words.map(word=>word.value);
 if(words.length!==2||words[0]!==chromeContents+'/MacOS/Google Chrome'||words[1]!=='--version')return;
 let next=first!.next;
 if(next==='|'){
  const head=rest.shift();
  if(!head||head.redirect||!/^head -(?:n )?[1-9]$/.test(head.words.map(w=>w.value).join(' ')))return;
  next=head.next;
 }
 if(!next&&!rest.length)return 'version';
 if(next!==';'||rest.length!==2)return;
 const [divider,list]=rest;
 if(divider!.next!==';'||divider!.redirect||divider!.words.length!==2||
    divider!.words[0]!.value!=='echo'||divider!.words[1]!.value!=='---')return;
 if(list!.next||list!.redirect||list!.words.length!==2||list!.words[0]!.value!=='ls')return;
 if(list!.words[1]!.value.replace(/\/$/,'')===chromeContents+'/MacOS')return 'inventory';
}
type Diagnostics={
 chromeMetadata?:'version'|'inventory';
 stages:Stage[];download:boolean;device:boolean;enterprise:boolean;processInfo?:boolean;spaceInspection?:boolean;
 jsonBatch?:NonNullable<ReturnType<typeof publicJsonBatch<DownloadOptions>>>;
 downloadFilters?:NonNullable<ReturnType<typeof filteredDownload>>;
 publicApi?:Extract<NonNullable<ReturnType<typeof publicApiPipeline>>,{kind:'execute'}>;
 publicDownload?:DownloadOptions;openApiUrl?:string;modelProbeBase?:string;
};

export type TerminalAnalysis=
 | {kind:'execute';diagnostic:Diagnostics}
 | {kind:'retry';urls:string[];diagnostic?:undefined}
 | {kind:'confirm';reason:string;segment:string;diagnostic?:undefined}
 | {kind:'other';diagnostic?:Diagnostics};

function publicFileRequest(stages:Stage[]){
 const request=stages.at(-1);
 if(!request||request.redirect||request.next||request.words[0]?.value!=='curl'||!request.words.every(literal))return;
 if(stages.length!==1){
  const prefix=stages[0]!;
  if(stages.length!==2||prefix.words[0]?.value!=='cd'||prefix.words.length!==2||prefix.next!=='&&'||prefix.redirect||
     !prefix.words.every(word=>literal(word)&&!word.unquotedGlob)||!prefix.words[1]!.value)return;
 }
 return publicCurlOptions(request.words.slice(1),publicApiReadUrl);
}

/** The single static disposition for an entire terminal request. It contains no grant:
 * execution still binds the selected plan to live paths, tool scope and explicit user rules. */
export function analyzeTerminalCommand(command:string):TerminalAnalysis{
 if(!command||command.length>8192)return {kind:'other'};
 const chromeMetadata=chromeMetadataQuery(command);
 if(chromeMetadata){
  return {kind:'other',diagnostic:{chromeMetadata,
   stages:[],download:false,device:false,enterprise:false,spaceInspection:true}};
 }
 if(/\b(?:curl|wget)\b/i.test(command)){
  const nativeShell=process.platform!=='win32';
  const jsonBatch=nativeShell&&publicJsonBatch(command,publicCurlOptions);
  if(jsonBatch)return {kind:'execute',diagnostic:{jsonBatch,stages:[],download:true,device:false,enterprise:false}};
  const stages=stagesOf(command,true);
  if(stages&&nativeShell){
   const base={stages,device:false,enterprise:false};
   const downloadFilters=filteredDownload(stages);
   if(downloadFilters)return {kind:'execute',diagnostic:{...base,download:true,downloadFilters}};
   const publicDownload=publicFileRequest(stages);
   if(publicDownload)return {kind:'execute',diagnostic:{...base,download:true,publicDownload}};
   const openApi=command.match(/^curl -s --max-time 20 (https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9_./-]*openapi\.json) \| python3 -c 'import json,sys; d=json\.load\(sys\.stdin\); \[print\(p\) for p in d\["paths"\]\]'$/);
   if(openApi&&openApi[0]===command)return {kind:'execute',diagnostic:{...base,download:false,openApiUrl:openApi[1]!}};
  }
  const read=stages&&publicApiPipeline(stages);
  if(read?.kind==='retry')return {kind:'retry',urls:[read.url]};
  if(nativeShell&&read?.kind==='execute')return {kind:'execute',diagnostic:{stages:read.stages,device:false,enterprise:false,download:false,publicApi:read}};
  if(nativeShell&&read?.kind==='unverified')return {kind:'confirm',reason:'公开读取后的命令参数或文件访问需要核对',
   segment:read.stage.words.map(word=>word.raw).join(' ')+read.stage.redirect};
  const urls=publicReadLoop(command);
  if(urls)return {kind:'retry',urls};
 }
 if(process.platform!=='win32'&&/\b(?:ls|file|stat|shasum|yzj-cli|iphone-control|curl|defaults|which|type|command|ps|pgrep|lsappinfo|uname|sw_vers|ffmpeg|ffprobe)\b/.test(command)){
  const stages=stagesOf(command),diagnostic=stages&&otherDiagnostic(stages);
  if(diagnostic)return {kind:'other',diagnostic};
 }
 // Legacy opaque provider requests may only be returned to the model. They carry no executable plan.
 if(/\b(?:curl|wget)\b/i.test(command)&&/\bhttps:\/\/api\.github\.com\//i.test(command))return {kind:'retry',urls:[]};
 return {kind:'other'};
}

export function diagnosticShell(command:string){return analyzeTerminalCommand(command).diagnostic;}

const runtimeLauncher=/^launchers\/[a-f\d]{16}\/yzj-cli$/;
const visibleRuntimePath=/^(?:yzj-cli(?:\.old)?|backups(?:\/[\w.-]+)?|launchers(?:\/[a-f\d]{16}(?:\/yzj-cli)?)?)?$/;
function resolveGlobs(raw:string,allowed:(path:string)=>boolean):string[]{
 const characters=/[*?\[]/;
 if(!characters.test(raw))return [raw];
 const parent=dirname(raw),pattern=basename(raw);
 const bases=characters.test(parent)?resolveGlobs(parent,allowed):[parent];
 const output:string[]=[];
 for(const base of bases){
  if(!allowed(base))throw Error('diagnostic_path_denied');
  const matches=readdirSync(base).filter(name=>!name.startsWith('.')&&matchesGlob(name,pattern)).sort();
  for(const name of matches)output.push(join(base,name));
  if(output.length>128)throw Error('diagnostic_glob_limit');
 }
 return output.length?output:[raw];
}

export function prepareDiagnosticShell(plan:Diagnostics,cwd:string,workspace:string,permitted:(path:string)=>boolean,privateRoot?:string,effectivePath='',modelProbeBases?:ReadonlySet<string>,permittedInventoryPath=permitted,memberWorkspace?:string){
 try{
  if(plan.modelProbeBase&&!modelProbeBases?.has(plan.modelProbeBase))return;
  const home=realpathSync(homedir()),tmpRoots=[canonicalFile('/tmp'),canonicalFile(tmpdir())].filter((p):p is string=>!!p);
  const runtime=resolve(getConfigDir(),'tools','yzj-cli',process.platform+'-'+process.arch);
  const localPackage=join(home,'.local','node','lib','node_modules','@yunzhijia','cli');
  const localBin=join(home,'.local','node','bin','yzj-cli'),npmNative=join(localPackage,'bin','yzj-cli');
  const bundle=activeKTeamBundle();
  const bundledBinaries=bundle?[join(bundle.resources,'yzj-cli/package/bin/yzj-cli'),
   join(bundle.resources,'app.asar.unpacked/node_modules/@yunzhijia/cli/bin/yzj-cli')]:[];
  const privatePath=privateRoot&&canonicalFile(privateRoot);
  const touched=new Map<string,'read'|'write'>();
  const effective:string[]=[];
  // Read the installed bundle metadata instead of executing the application or the submitted pipeline.
  if(plan.chromeMetadata){
   if(process.platform!=='darwin')return;
   const plist=join(chromeContents,'Info.plist'),bin=join(chromeContents,'MacOS');
   const listing=plan.chromeMetadata==='inventory';
   for(const path of listing?[plist,bin]:[plist]){
    const stat=trustedPath(path,path===plist?'file':'directory',true);
    if(!stat||path===plist&&(stat.nlink!==1n||stat.size>1048576n)||
       !permittedInventoryPath(path)||privatePath&&insideDirectory(privatePath,path))return;
    touched.set(path,'read');
   }
   const metadata='/usr/bin/plutil -extract CFBundleShortVersionString raw -o - '+quote(plist);
   effective.push(metadata);
   if(listing)effective.push('/bin/ls '+quote(bin));
   return {command:"/usr/bin/printf 'Google Chrome ' && "+effective.join(" && /usr/bin/printf '%s\\n' '---' && "),effective,touched};
  }
  const outputs=new Set<string>(),modelOutputs=new Set<string>();
  const temp=(path:string)=>tmpRoots.some(root=>insideDirectory(root,path));
  const claimTemporaryOutput=(path:string,workspaceDownload=false)=>{
   const parent=dirname(path);
   const memberScratch=workspaceDownload&&cwd===memberWorkspace&&parent===cwd&&/^\.tmp[-_][a-z0-9_-]+\.json$/i.test(basename(path));
   if(!(temp(parent)||memberScratch)||canonicalFile(parent)!==parent||!statSync(parent).isDirectory())return false;
   if(memberScratch?!(permitted(parent)&&permittedInventoryPath(path)):!permitted(path))return false;
   try{lstatSync(path);return false;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return false;}
   if(outputs.has(path))return false;
   outputs.add(path);touched.set(path,'write');return true;
  };
  const normalize=(raw:string,base:string)=>{
   if(raw.split('/').includes('..'))throw Error('diagnostic_path_traversal');
   const path=raw==='~'?home:raw.startsWith('~/')?join(home,raw.slice(2)):resolve(base,raw);
   return path==='/tmp'||path.startsWith('/tmp/')?join(tmpRoots[0]??'/tmp',relative('/tmp',path)):path;
  };
  const safePath=(path:string,name:string,kind:'file'|'directory'|'any',literalListing=false)=>{
   const actual=canonicalFile(path);
   if(!actual)return false;
   const runtimePath=insideDirectory(runtime,path)&&visibleRuntimePath.test(relative(runtime,path));
   const localLink=name==='ls'&&path===localBin&&actual===join(localPackage,'scripts','run.js');
   if(!localLink&&actual!==path)return false;
   // Only a literal, non-recursive ls can inspect a bundle. Never use this exception to expand a glob.
   const applicationList=process.platform==='darwin'&&name==='ls'&&(
    ['/Applications','/System/Applications'].includes(path)||
    literalListing&&/^(?:\/System)?\/Applications\/[\p{L}\p{N}_][\p{L}\p{N}_. ()+-]*\.app(?:\/Contents)?$/u.test(path));
   if(!runtimePath&&!localLink&&!(path===npmNative&&['version','ls','file','stat','shasum'].includes(name))){
    if(!(applicationList?permittedInventoryPath(path):permitted(path))||privatePath&&insideDirectory(privatePath,path))return false;
    const content=['cat','grep','head','tail'].includes(name);
    if(!applicationList&&!temp(path)&&!insideDirectory(workspace,path)&&(content||!insideDirectory(home,path)))return false;
   }
   if(runtimePath&&['cat','grep','head','tail'].includes(name)&&kind!=='directory'&&!runtimeLauncher.test(relative(runtime,path)))return false;
   try{
    if(localLink)return kind==='any';
    const info=lstatSync(path);
    if(temp(path)&&info.uid!==process.getuid?.()&&kind!=='directory'&&!(info.isDirectory()&&tmpRoots.includes(path)))return false;
    if(info.isFile()&&['cat','grep','head','tail'].includes(name)&&info.nlink!==1)return false;
    return applicationList||kind==='directory'?info.isDirectory():kind==='file'?info.isFile():info.isFile()||info.isDirectory();
   }catch(error){
    return !applicationList&&(error as NodeJS.ErrnoException).code==='ENOENT'&&kind!=='directory'&&(name==='ls'||outputs.has(path));
   }
  };
  let base=cwd;
  const node='/usr/bin/env -i ELECTRON_RUN_AS_NODE=1 '+quote(process.execPath)+' -e ';
  const output:string[]=[];
  if(plan.jsonBatch){
   if(cwd!==memberWorkspace||!permitted(cwd))return;
   const {dev,ino}=statSync(cwd,{bigint:true});
   const directoryId={dev:String(dev),ino:String(ino)};
   const batch=[];
   for(const {options,report,curlArgs} of plan.jsonBatch){
    const path=join(cwd,options.destination);
    if(!claimTemporaryOutput(path,true))return;
    for(const prefix of ['','/usr/bin/']){
     effective.push(prefix+'curl '+curlArgs.map(quote).join(' '),prefix+'jq -c '+quote(report.filter)+' '+quote(path),prefix+'head -n '+report.lines);
    }
    batch.push({...options,destination:path,report,directoryId});
   }
   return {command:node+quote(publicDownloadWorker)+' '+quote(JSON.stringify(batch)),effective,touched};
  }
  for(let i=0;i<plan.stages.length;i++){
   const {words,redirect,next}=plan.stages[i]!,{value:name}=words[0]!;
   const args=words.slice(1),piped=plan.stages[i-1]?.next==='|';
   let invocation:string;
   if(plan.spaceInspection&&name==='find'){
    const search=recentNames(args);
    if(!search)return;
    const reference=normalize(search.reference,base);
    if(!insideDirectory(workspace,reference)||!safePath(reference,'cat','file'))return;
    touched.set(reference,'read');
    const lists:string[]=[];
    for(const raw of search.roots){
     const root=normalize(raw,base);
     if(root===home||!safePath(root,'find','directory'))return;
     const query={root,maxDepth:search.maxDepth,quiet:false,commands:[],grep:undefined,head:undefined,
      predicates:['-newer',reference,'(',...search.names,')']};
     const listing=datedFindExecution(query,base,workspace,permitted,privateRoot);
     if(!listing)return;
     touched.set(root,'read');
     lists.push(listing.command);
    }
    invocation='( '+lists.join(' ; ')+' )';
    effective.push(...lists);
   }else if(name==='cd'){
    const path=normalize(args[0]!.value,base);
    if(plan.spaceInspection&&!insideDirectory(workspace,path))return;
    if(!safePath(path,'cd','directory'))return;
    if(plan.publicApi||plan.downloadFilters||plan.publicDownload||plan.spaceInspection)touched.set(path,'read');
    base=path;invocation='cd '+quote(path);
   }else if(name==='curl'){
    if(plan.openApiUrl){
     if(cwd!==workspace)return;
     output.push(node+quote(publicApiReadWorker)+' '+quote(JSON.stringify({url:plan.openApiUrl,timeout:20,filters:[],openApiPaths:true})));
     effective.push(...plan.stages.map(stage=>stage.words.map(word=>word.raw).join(' ')));
     break;
    }
    if(plan.publicApi?.start===i){
     output.push(node+quote(publicApiReadWorker)+' '+quote(JSON.stringify(plan.publicApi.options)));
     for(const stage of plan.stages.slice(i)){
      effective.push(stage.words.map(word=>word.raw).join(' '));
      const [tool,...arguments_]=stage.words;
      const argv=arguments_.map(word=>' '+quote(word.value)).join('');
      effective.push(tool!.value+argv,'/usr/bin/'+tool!.value+argv);
     }
     break;
    }
    if(plan.downloadFilters?.start===i){
     const {options,commands}=plan.downloadFilters;
     const path=normalize(options.destination,base);
     if(!claimTemporaryOutput(path,true))return;
     const {dev,ino}=statSync(dirname(path),{bigint:true});
     output.push(node+quote(publicDownloadWorker)+' '+quote(JSON.stringify({...options,destination:path,
      directoryId:{dev:String(dev),ino:String(ino)},filters:commands})));
     for(const stage of plan.stages.slice(i)){
      effective.push(stage.words.map(word=>word.raw).join(' '),'/usr/bin/'+stage.words.map(word=>word.raw).join(' '));
     }
     return {command:output.join(' '),effective,touched,downloadRead:path};
    }
    const probe=plan.publicDownload?undefined:configuredModelProbe(args.map(word=>word.value));
    const options=probe??{...(plan.publicDownload??publicCurlOptions(args)!)};
    if(options.destination&&options.destination!=='/dev/null'){
     const path=normalize(options.destination,base);
     if(!claimTemporaryOutput(path,!probe))return;
     if(probe)modelOutputs.add(path);
     options.destination=path;
    }
    invocation=node+quote(probe?configuredModelProbeWorker:publicDownloadWorker)+' '+quote(JSON.stringify(options));
    effective.push('/usr/bin/curl '+args.map(word=>quote(word.value)).join(' '));
   }else if(name==='echo'){
    invocation=echoPath(name,args)?'/usr/bin/printf '+quote('%s\n')+' "$PATH"':'/bin/echo'+args.map(word=>' '+echoArgument(word)).join('');
   }else if(name==='date'){
    invocation='/bin/date'+dateArguments(args)!.map(arg=>' '+quote(arg)).join('');
   }else if(name==='which'||name==='type'||name==='command'){
    const {option,targets}=pathLookupArguments(name,args)!;
    for(const target of targets)effective.push([name,option,target].filter(Boolean).join(' '));
    const lookup=name==='command'?'builtin command -v "$@"':'builtin type -a "$@"';
    invocation=name==='which'?['/usr/bin/which',option,...targets.map(quote)].filter(Boolean).join(' '):
     '/usr/bin/env -u BASH_ENV -u ENV /bin/bash --noprofile --norc -c '+quote(lookup)+' -- '+targets.map(quote).join(' ');
    effective.push(invocation);
   }else if(['ps','pgrep','lsappinfo'].includes(basename(name))){
    const argv=processLookup(name,args);
    if(!argv)return;
    const [binary,...parameters]=argv;
    invocation=binary+' '+parameters.map(quote).join(' ');
    effective.push(binary+' '+parameters.join(' '),basename(binary)+' '+parameters.join(' '));
   }else if(versionQuery(name,args)){
    const executable=name==='uname'?'/usr/bin/uname':name==='sw_vers'?'/usr/bin/sw_vers':mediaVersionExecutable(name);
    invocation=executable?[quote(executable),...args.map(word=>quote(word.value))].join(' '):
     '/usr/bin/printf '+quote('%s\n')+' '+quote(name+' unavailable in the standard installation paths');
    effective.push(invocation);
   }else if(name==='defaults'){
    const metadata=bundleMetadataArguments(args)!;
    const path=normalize(metadata.file,base);
    if(process.platform!=='darwin'||!bundle||path!==join(bundle.contents,'Info.plist')||!safePath(path,'stat','file'))return;
    touched.set(path,'read');
    invocation='/usr/bin/plutil -extract '+quote(metadata.key)+' raw -o - '+quote(path);
   }else if(name==='true'){
    invocation='/usr/bin/true';
   }else if(deviceDiagnosticArguments(name,args.map(word=>word.value))){
    const path=deviceDiagnosticPath(name,home),query=deviceDiagnosticArguments(name,args.map(word=>word.value))!;
    if(!path||!permittedInventoryPath(path)||privatePath&&insideDirectory(privatePath,path)||
       canonicalFile(path)!==path||!lstatSync(path).isFile())return;
    touched.set(path,'read');
    effective.push(path+' '+query.join(' '),basename(path)+' '+query.join(' '));
    invocation=node+quote(deviceDiagnosticWorker)+' '+quote(JSON.stringify({source:path,home,query}));
   }else if(connectorQuery(name,args)){
    const path=name==='yzj-cli'?verifiedBundledYzjCliOnPath(effectivePath,base):normalize(name,base),query=connectorQuery(name,args)!;
    if(!path)return;
    const version=query.length===1&&query[0]==='--version';
    if(version&&path===localBin&&realpathSync(path)===join(localPackage,'scripts','run.js')){
     const manifest=join(localPackage,'package.json'),info=lstatSync(manifest);
     if(!info.isFile()||info.size>65536||realpathSync(manifest)!==manifest)return;
     const pkg=JSON.parse(readFileSync(manifest,'utf8'));
     if(pkg.name!=='@yunzhijia/cli'||typeof pkg.version!=='string'||!versionPattern.test(pkg.version))return;
     touched.set(manifest,'read');
     invocation='/usr/bin/printf '+quote('yzj-cli %s\n')+' '+quote(pkg.version);
    }else{
     const managed=path===join(runtime,'yzj-cli'),shipped=version&&bundledBinaries.includes(path);
     if(process.platform!=='darwin'||!managed&&!(version&&(temp(path)||path===npmNative||shipped))||!safePath(path,'version','file'))return;
     const appRequirement=bundle&&(managed||shipped)&&installedConnectorRequirement(bundle.executable);
     // First-run copies retain the app's signature; self-updates carry the publisher's signature.
     const requirement=shipped?appRequirement:appRequirement?
      `(${yzjDiagnosticRequirement}) or (${appRequirement})`:yzjDiagnosticRequirement;
     if(!requirement)return;
     execFileSync('/usr/bin/codesign',['--verify','--strict','-R='+requirement,path],{stdio:'ignore',timeout:3500});
     touched.set(path,'read');
     const normalizedArgs=query.map(quote).join(' ');
     effective.push(quote(path)+' '+normalizedArgs,'yzj-cli '+normalizedArgs);
     const usesAccount=query[0]==='whoami'||recentGroupsQuery(query)||yzjAccountRead(query,jqProjection);
     invocation=node+quote(signedCliDiagnosticWorker)+' '+quote(JSON.stringify({source:path,requirement,query,home:usesAccount?home:undefined}));
    }
   }else{
    const {flags,paths}=(plan.spaceInspection?inspectionOptions:metadataArguments)(name,args,piped)!;
    const references=paths.length?paths:[...(name==='ls'?[{value:'.',unquotedGlob:false}]:[])];
    const files=references.flatMap(word=>{
     const path=normalize(word.value,base);
     return word.unquotedGlob?resolveGlobs(path,parent=>safePath(parent,name,'directory')):[path];
    });
    const kind=name==='ls'||name==='stat'?'any':'file';
    if(plan.spaceInspection&&files.some(path=>!insideDirectory(workspace,path)||!safePath(path,'cat','file')))return;
    const literalListing=name==='ls'&&references.every(word=>!word.unquotedGlob);
    if(files.some(path=>!safePath(path,name,kind,literalListing)))return;
    for(const path of files)if(!touched.has(path))touched.set(path,'read');
    const executable=commands[name]!;
    effective.push(executable+words.slice(1).map(word=>' '+word.raw).join(''));
    if(files.some(path=>modelOutputs.has(path))){
     if(name!=='head'||files.length!==1||flags[0]!=='-c')return;
     invocation=node+quote(modelProbePreviewWorker)+' '+quote(JSON.stringify({file:files[0],bytes:Number(flags[1])}));
    }else invocation=(name==='file'||name==='shasum'?'/usr/bin/env -i ':'')+executable+[...flags,...files].map(word=>' '+quote(word)).join('');
   }
   output.push(invocation+redirect+(next?' '+next:''));
   effective.push(words.map(word=>word.raw).join(' '));
  }
  return {command:output.join(' '),touched,effective};
 }catch{return;}
}
