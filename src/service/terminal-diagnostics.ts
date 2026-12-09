import {execFileSync,spawnSync} from 'node:child_process';
import {accessSync,constants,lstatSync,readdirSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,matchesGlob,relative,resolve} from 'node:path';
import {getConfigDir} from '../runtime/connector-paths.js';
import {verifiedBundledYzjCliOnPath} from '../runtime/bundled-yzj-cli.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell,type Token,type Word} from './shell-words.js';
import {configuredModelProbeWorker,modelProbePreviewWorker,publicDownloadWorker,publicGitHubReadWorker,signedCliDiagnosticWorker,yzjDiagnosticRequirement} from './terminal-diagnostic-workers.js';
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
 if(targets.length<1||targets.length>(name==='which'?8:1)||targets.some(word=>word.unquotedGlob||!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(word.value)))return;
 return {option:hasOption?option:undefined,targets:targets.map(word=>word.value)};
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

function stagesOf(command:string):Stage[]|undefined{
 let tokens:Token[];
 try{tokens=scanShell(command.trim());}catch{return;}
 const stages:Stage[]=[];
 let words:Word[]=[],redirect='';
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i]!;
  if(literal(token)||pathReference(token)||token.kind==='word'&&words[0]?.value==='echo'&&echoArgument(token)!==undefined){if(redirect)return;words.push(token);continue;}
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

function downloadOptions(words:Word[]){
 const args=words.map(word=>word.value);
 if(words.some(word=>word.unquotedGlob))return;
 const options={url:'',destination:'',redirect:false,fail:false,timeout:30,format:''};
 for(let i=0;i<args.length;i++){
  const value=args[i]!;
  if(/^-[fsSL]+$/.test(value)){options.fail ||= value.includes('f');options.redirect ||= value.includes('L');continue;}
  if(['--fail','--silent','--show-error','--location'].includes(value)){options.fail ||= value==='--fail';options.redirect ||= value==='--location';continue;}
  if(['-o','--output'].includes(value)&&!options.destination){options.destination=args[++i]??'';continue;}
  if(['-w','--write-out'].includes(value)&&!options.format){options.format=args[++i]??'';if(!safeOutputFormat.test(options.format))return;continue;}
  if(['-m','--max-time'].includes(value)){
   const time=args[++i]??'';
   if(!/^(?:[1-9]|[1-5][0-9]|60)$/.test(time))return;
   options.timeout=Number(time);continue;
  }
  if(options.url||!/^https?:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/i.test(value))return;
  try{
   const url=new URL(value);
   if(!url.hostname.includes('.')||url.port||url.username||url.password)return;
   options.url=url.href;
  }catch{return;}
 }
 if(options.url&&options.destination&&options.destination!=='/dev/null'&&options.destination!=='-')return options;
}

/** Only used to route an unverified terminal request to the typed public reader. */
export function terminalGitHubApiRequest(command:string){
 return /\b(?:curl|wget)\b/i.test(command)&&/\bhttps:\/\/api\.github\.com\//i.test(command);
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

function publicGitHubOptions(args:string[]){
 let url:string|undefined,timeout=15;
 for(let i=0;i<args.length;i++){
  const arg=args[i]!;
  if(/^-[fsS]+$/.test(arg)||['--fail','--silent','--show-error'].includes(arg))continue;
  if((arg==='-X'||arg==='--request')&&args[i+1]==='GET'){i++;continue;}
  if(arg==='-m'||arg==='--max-time'){
   const time=args[++i]??'';
   if(!/^(?:[1-9]|[1-5]\d|60)$/.test(time))return;
   timeout=Number(time);continue;
  }
  if(url||!(url=publicGitHubUrl(arg)))return;
 }
 if(url)return {url,timeout};
}

// Permit projections and string interpolation over stdin, with no jq names,
// variables, modules or flags that could read files or the process environment.
const jqProjectionToken=/\s|\.(?:[a-zA-Z_]\w*)?|\d+|[()[\]{},:|?]|\blength\b|"(?:[^"\\]|\\["\\/bfnrt]|\\\(\.[a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*(?:\[\d{0,5}(?::\d{0,5})?\])?\))*"/y;
function jqProjection(filter:string){
 const tokens=new RegExp(jqProjectionToken);
 while(tokens.lastIndex<filter.length)if(!tokens.test(filter))return false;
 return true;
}

function publicGitHubPipeline(stages:Stage[]){
 if(stages.some(stage=>stage.redirect||stage.words.some(word=>!literal(word)||word.unquotedGlob)))return;
 const start=stages.findIndex(stage=>stage.words[0]?.value==='curl');
 if(start<0||stages.slice(0,start).some(stage=>{
  const [name,...args]=stage.words;
  return stage.next!=='&&'||!(name?.value==='echo'||name?.value==='cd'&&args.length===1&&args[0]?.value);
 }))return;
 const [request,...filters]=stages.slice(start);
 const options=publicGitHubOptions(request!.words.slice(1).map(word=>word.value));
 if(!options||filters.length>3||[request!,...filters].some((stage,index)=>stage.next!==(index<filters.length?'|':'')))return;
 let jq:{filter:string;raw:boolean}|undefined,head:{unit:string;limit:number}|undefined;
 const textFilters:{tool:'/usr/bin/cut'|'/usr/bin/grep';args:string[];allowNoMatches?:boolean}[]=[];
 for(const stage of filters){
  const [name,...args]=stage.words.map(word=>word.value);
  if(name==='jq'&&!jq&&!head&&!textFilters.length){
   const raw=args[0]==='-r'||args[0]==='--raw-output';
   const [filter,...extra]=raw?args.slice(1):args;
   if(!filter||filter.length>512||extra.length||!jqProjection(filter))return;
   jq={filter,raw};
  }else if(name==='head'&&!head){
   const [unit,limit,...extra]=args;
   if(!args.length)head={unit:'-n',limit:10};
   else if(args.length===1&&/^-\d{1,5}$/.test(unit!))head={unit:'-n',limit:Number(unit!.slice(1))};
   else{
    if((unit!=='-c'&&unit!=='-n')||!limit||!/^(?:0|[1-9]\d{0,4})$/.test(limit)||extra.length)return;
    head={unit,limit:Number(limit)};
   }
  }else if(name==='cut'&&!head&&args.length===2&&['-b','-c'].includes(args[0]!)&&/^[1-9]\d{0,3}(?:-[1-9]\d{0,3})?$/.test(args[1]!)){
   textFilters.push({tool:'/usr/bin/cut',args});
  }else if(name==='grep'&&!head){
   const filter=metadataArguments('grep',stage.words.slice(1),true);
   if(!filter||filter.paths.length)return;
   textFilters.push({tool:'/usr/bin/grep',args:filter.flags,allowNoMatches:true});
  }else return;
 }
 return {start,options:{...options,jq,textFilters,head}};
}

function metadataArguments(name:string,args:Word[],piped:boolean):{flags:string[];paths:Word[]}|undefined{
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
  if(process.platform!=='darwin'||!pattern||!/^(?:%[ildNpsz]|\s){1,64}$/.test(pattern.value))return;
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
  if(!pattern||!['','-ho','-oh','-v','-Fv','-vF','-c','-Fc','-n','-E'].includes(mode)||(!args.length&&!piped))return;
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
  if(!piped||args.length&&!(name==='uniq'&&args.length===1&&args[0]?.value==='-c'))return;
  return {flags:args.map(word=>word.value),paths:[]};
 }else if(name==='shasum'){
  if(args.shift()?.value!=='-a'||args.shift()?.value!=='256')return;
  flags.push('-a','256');
 }
 if(args[0]?.value==='--')args.shift();
 if(args.some(word=>!word.value||word.value.startsWith('-'))||!args.length&&['file','stat','cat','shasum'].includes(name))return;
 return {flags,paths:args};
}

export function diagnosticShell(command:string){
 if(process.platform==='win32'||!/\b(?:ls|file|stat|shasum|yzj-cli|iphone-control|curl|defaults|which|type|command|uname|sw_vers|ffmpeg|ffprobe)\b/.test(command))return;
 const stages=stagesOf(command);
 if(!stages)return;
 const publicGitHub=publicGitHubPipeline(stages);
 if(publicGitHub)return {stages,download:false,modelProbeBase:undefined,publicGitHub,device:false,enterprise:false};
 let download=false,diagnostic=false,device=false,enterprise=false,modelRequested=false,modelProbeBase:string|undefined;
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
   }else{if(!downloadOptions(args))return;download=true;}
  }
  else if(name==='cd'){if(piped||stages[i]!.next!=='&&'||args.length!==1||args[0]?.unquotedGlob||!args[0]?.value)return;}
  else if(name==='echo'){if(!echoPath(name,args)&&args.some(word=>echoArgument(word)===undefined))return;}
  else if(name==='date'){if(!dateArguments(args))return;}
  else if(name==='which'||name==='type'||name==='command'){if(piped||!pathLookupArguments(name,args))return;diagnostic=true;}
  else if(!piped&&versionQuery(name,args)){diagnostic=true;}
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
 if(download||diagnostic||device||modelProbeBase)return {stages,download,device,enterprise,modelProbeBase};
}

type Diagnostics=NonNullable<ReturnType<typeof diagnosticShell>>;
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

export function prepareDiagnosticShell(plan:Diagnostics,cwd:string,workspace:string,permitted:(path:string)=>boolean,privateRoot?:string,effectivePath='',modelProbeBases?:ReadonlySet<string>,permittedInventoryPath=permitted){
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
  const outputs=new Set<string>(),modelOutputs=new Set<string>();
  const temp=(path:string)=>tmpRoots.some(root=>insideDirectory(root,path));
  const claimTemporaryOutput=(path:string)=>{
   const parent=dirname(path);
   if(!temp(parent)||canonicalFile(parent)!==parent||!permitted(path)||!statSync(parent).isDirectory())return false;
   try{lstatSync(path);return false;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return false;}
   if(outputs.has(path))return false;
   outputs.add(path);touched.set(path,'write');return true;
  };
  const normalize=(raw:string,base:string)=>{
   if(raw.split('/').includes('..'))throw Error('diagnostic_path_traversal');
   const path=raw==='~'?home:raw.startsWith('~/')?join(home,raw.slice(2)):resolve(base,raw);
   return path==='/tmp'||path.startsWith('/tmp/')?join(tmpRoots[0]??'/tmp',relative('/tmp',path)):path;
  };
  const safePath=(path:string,name:string,kind:'file'|'directory'|'any')=>{
   const actual=canonicalFile(path);
   if(!actual)return false;
   const runtimePath=insideDirectory(runtime,path)&&visibleRuntimePath.test(relative(runtime,path));
   const localLink=name==='ls'&&path===localBin&&actual===join(localPackage,'scripts','run.js');
   if(!localLink&&actual!==path)return false;
   const applicationList=process.platform==='darwin'&&name==='ls'&&['/Applications','/System/Applications'].includes(path);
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
    return (error as NodeJS.ErrnoException).code==='ENOENT'&&kind!=='directory'&&(name==='ls'||outputs.has(path));
   }
  };
  let base=cwd;
  const node='/usr/bin/env -i ELECTRON_RUN_AS_NODE=1 '+quote(process.execPath)+' -e ';
  const output:string[]=[];
  for(let i=0;i<plan.stages.length;i++){
   const {words,redirect,next}=plan.stages[i]!,{value:name}=words[0]!;
   const args=words.slice(1),piped=plan.stages[i-1]?.next==='|';
   let invocation:string;
   if(name==='cd'){
    const path=normalize(args[0]!.value,base);
    if(!safePath(path,'cd','directory'))return;
    if(plan.publicGitHub)touched.set(path,'read');
    base=path;invocation='cd '+quote(path);
   }else if(name==='curl'){
    if(plan.publicGitHub?.start===i){
     output.push(node+quote(publicGitHubReadWorker)+' '+quote(JSON.stringify(plan.publicGitHub.options)));
     for(const stage of plan.stages.slice(i)){
      effective.push(stage.words.map(word=>word.raw).join(' '));
      const [tool,...arguments_]=stage.words;
      effective.push('/usr/bin/'+tool!.value+arguments_.map(word=>' '+quote(word.value)).join(''));
     }
     break;
    }
    const probe=configuredModelProbe(args.map(word=>word.value));
    const options=probe??downloadOptions(args)!;
    if(options.destination&&options.destination!=='/dev/null'){
     const path=normalize(options.destination,base);
     if(!claimTemporaryOutput(path))return;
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
    const lookup=name==='command'?'builtin command -v "$1"':'builtin type -a "$1"';
    invocation=name==='which'?['/usr/bin/which',option,...targets.map(quote)].filter(Boolean).join(' '):
     '/usr/bin/env -u BASH_ENV -u ENV /bin/bash --noprofile --norc -c '+quote(lookup)+' -- '+quote(targets[0]!);
    effective.push(invocation);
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
    const {flags,paths}=metadataArguments(name,args,piped)!;
    const references=paths.length?paths:[...(name==='ls'?[{value:'.',unquotedGlob:false}]:[])];
    const files=references.flatMap(word=>{
     const path=normalize(word.value,base);
     return word.unquotedGlob?resolveGlobs(path,parent=>safePath(parent,name,'directory')):[path];
    });
    const kind=name==='ls'||name==='stat'?'any':'file';
    if(files.some(path=>!safePath(path,name,kind)))return;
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
