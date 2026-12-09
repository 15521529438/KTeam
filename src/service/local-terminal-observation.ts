import {existsSync,realpathSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {isAbsolute,join,relative,resolve} from 'node:path';
import {getConfigDir} from '../runtime/connector-paths.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell,type Token,type Word} from './shell-words.js';
import {readOnlyShell} from './read-only-shell.js';
import {SENSITIVE_BASENAMES,SENSITIVE_GLOB_EXTENSIONS} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';

const sandboxExec='/usr/bin/sandbox-exec';
const systemTools={
 find:'/usr/bin/find',file:'/usr/bin/file',du:'/usr/bin/du',ls:'/bin/ls',stat:'/usr/bin/stat',
 cat:'/bin/cat',head:'/usr/bin/head',tail:'/usr/bin/tail',cut:'/usr/bin/cut',grep:'/usr/bin/grep',
 wc:'/usr/bin/wc',sort:'/usr/bin/sort',uniq:'/usr/bin/uniq',
};
const builtins=new Set(['echo','printf','pwd','true','false',':','read','[','test']);
const variable=/^[A-Za-z_][A-Za-z0-9_]*$/;
const environment=/^(?:PATH|IFS|HOME|PWD|OLDPWD|ENV|BASH_ENV|SHELL|LC_.*|LANG|TMPDIR|CDPATH|GLOBIGNORE|(?:DY)?LD_.*)$/i;
const assignment=/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const shellSeparators=[';','&&','||','|'];
const fixed=(word:Word|undefined)=>!!word&&!word.refs.length&&!word.subs.length&&!word.statusRef&&!word.unquotedGlob;
const readVariable=(word:Word|undefined)=>fixed(word)&&variable.test(word!.value)&&!environment.test(word!.value);
function connectorFind(words:Word[]){
 const [root,option,name,...filter]=words;
 return !!root&&(fixed(root)&&isAbsolute(root.value)||/^"\$[A-Za-z_]\w*"$/.test(root.raw))&&
  [option,name,...filter].every(fixed)&&option?.value==='-name'&&name?.value==='yzj-cli'&&
  (filter.length===0||filter.length===3&&filter.map(word=>word.value).join(' ')==='-not -path */backups/*');
}

/** Inspect command positions and collect explicit filesystem scopes. The shell
 * still runs with an OS-enforced read-only policy, including during substitutions. */
export function localTerminalObservation(command:string){
 if(process.platform!=='darwin'||!existsSync(sandboxExec)||readOnlyShell(command))return;
 let tokens:Token[];
 try{tokens=scanShell(command);}catch{return;}
 const paths=new Set<string>(),segments:string[]=[];
 let usesFilesystem=false,inventoryOnly=true,findsConnector=false;
 function inspect(parts:Token[]):boolean{
  let words:Word[]=[];
  function segment(){
   const clause=words;words=[];
   if(!clause.length)return true;
   segments.push(clause.map(word=>word.raw).join(' '));
   for(const word of clause){
    if(word.subs.some(sub=>!inspect(sub)))return false;
    const text=word.value.replace(assignment,'$2');
    if(fixed(word)&&isAbsolute(text))paths.add(text);
   }
   let first=clause.shift();
   while(fixed(first)&&['do','if','then','else','elif','while'].includes(first!.value)){
    if(first!.value==='while'&&clause[0]?.value!=='read')return false;
    first=clause.shift();
   }
   if(!first)return true;
   if(!fixed(first)&&first.raw!=='[')return false;
   const name=first.value;
   if(['done','fi'].includes(name))return !clause.length;
   if(name==='for')return readVariable(clause[0])&&clause[1]?.value==='in'&&clause.length>2&&clause.slice(2).every(fixed);
   if(name==='continue')return !clause.length;
   const binding=assignment.exec(name);
   if(binding)return !clause.length&&!environment.test(binding[1]!);
   if(name==='printf'&&(!fixed(clause[0])||clause[0]!.value.startsWith('-')))return false;
   if(name==='read')return clause.length===1&&readVariable(clause[0])||clause.length===2&&clause[0]?.value==='-r'&&readVariable(clause[1]);
   if(Object.hasOwn(systemTools,name)){
    usesFilesystem=true;
    if(name==='find'){
     const inventory=connectorFind(clause);
     findsConnector ||= inventory;
     inventoryOnly &&= inventory;
    }else if(name==='head'||name==='cut'){
     const filter=name==='head'?/^-[1-9]\d{0,2}$/:/^-f[1-9]\d?$/;
     inventoryOnly &&= clause.length===1&&fixed(clause[0])&&filter.test(clause[0]!.value);
    }else inventoryOnly &&= name==='stat'||name==='du';
    if(name==='find'&&clause.some(word=>/^(?:-exec|-execdir|-ok|-okdir|-delete|-fprint|-fprint0|-fprintf|-L|-H|-follow)$/.test(word.value)))return false;
    if(name==='ls'&&clause.some(word=>/^-[^-]*[RLH]/.test(word.value)||/^--(?:recursive|dereference)/.test(word.value)))return false;
    if(name==='file'&&clause.some(word=>/^-[^-]*C/.test(word.value)||/^--compile/.test(word.value)))return false;
    if(name==='sort'&&clause.some(word=>/^-[^-]*o/.test(word.value)||/^--output/.test(word.value)))return false;
    if(name==='uniq'&&clause.filter(word=>!word.value.startsWith('-')).length>1)return false;
    return true;
   }
   return builtins.has(name);
  }
  for(let i=0;i<parts.length;i++){
   const token=parts[i]!;
   if(token.kind==='word'){words.push(token);continue;}
   if(shellSeparators.includes(token.value)){if(!segment())return false;continue;}
   const already=words.at(-1);
   if(already?.raw==='2'&&command[already.start+1]==='>')words.pop();
   if(token.value==='>&1'||token.value==='>&2')continue;
   const target=parts[++i];
   if(token.value!=='>'||target?.kind!=='word'||!fixed(target)||target.value!=='/dev/null')return false;
  }
  return segment();
 }
 if(inspect(tokens)&&usesFilesystem&&paths.size<=32)return {paths:[...paths],segments,connectorInventory:inventoryOnly&&findsConnector};
}
type Observation=NonNullable<ReturnType<typeof localTerminalObservation>>;
const subpath=(path:string)=>'(subpath '+JSON.stringify(path)+')';
const literal=(path:string)=>'(literal '+JSON.stringify(path)+')';
const re=(pattern:string)=>'(regex #"'+pattern.replaceAll('"','\\"')+'")';
const escapeRegex=(value:string)=>value.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&');
const foldedName=(name:string)=>Array.from(name,letter=>/[a-z]/i.test(letter)?'['+letter.toLowerCase()+letter.toUpperCase()+']':escapeRegex(letter)).join('');
const scopedHomeData=['/Users','/Volumes','/private/tmp','/private/var/folders','/private/etc','/private/var/root','/Library','/opt','/usr/local',
 '/System/Volumes/Data/Users','/System/Volumes/Data/Volumes','/System/Volumes/Data/private/tmp','/System/Volumes/Data/private/var/folders'];

export function prepareLocalTerminalObservation(query:Observation,command:string,cwd:string,workspace:string,
 permitted:(path:string)=>boolean,privateRoot?:string){
 try{
  const home=realpathSync(homedir()),temp=realpathSync(tmpdir()),publicTemp=canonicalFile('/tmp')??'/tmp';
  const softwareRoots=[getConfigDir('tools/yzj-cli'),join(home,'.local/node/lib/node_modules/@yunzhijia'),
   join(home,'.npm-global')];
  const inventoryRoots=query.connectorInventory?[
   getConfigDir('tools'),join(home,'.local','bin'),join(home,'.local','node'),
   '/opt/homebrew/bin','/usr/local/bin',
  ]:[];
  const roots=new Set<string>();
  const requested=new Set<string>();
  for(const raw of new Set([cwd,...query.paths])){
   if(raw==='/dev/null')continue;
   if(/[\x00-\x1f\x7f]/.test(raw)||raw.split('/').includes('..'))return;
   const path=raw==='/tmp'||raw.startsWith('/tmp/')?join(publicTemp,relative('/tmp',raw)):resolve(raw);
   const actual=canonicalFile(path);
   if(!actual||actual!==path)return;
   const software=softwareRoots.some(root=>insideDirectory(root,path));
   if(!software&&!inventoryRoots.some(root=>insideDirectory(root,path))&&(!permitted(path)||![home,temp,publicTemp,workspace].some(root=>insideDirectory(root,path))))return;
   roots.add(path);
   if(raw!==cwd)requested.add(path);
  }
  const paths=[...roots],binaries=['/bin/sh','/bin/bash',...(query.connectorInventory?
   [systemTools.find,systemTools.stat,systemTools.du,systemTools.head,systemTools.cut]:Object.values(systemTools))];
  const protectedRoots=[join(home,'Library'),join(home,'.kteam'),...(privateRoot?[privateRoot]:[])];
  const rules=[
   '(version 1)','(allow default)',
   '(deny file-write*)','(allow file-write-data (literal "/dev/null"))',
   '(deny network*)','(deny signal)','(deny mach-lookup)',
   '(deny process-exec)','(allow process-exec '+binaries.map(literal).join(' ')+')',
   '(deny file-read* '+scopedHomeData.map(subpath).join(' ')+')',
   '(deny file-read* '+protectedRoots.map(subpath).join(' ')+')',
   '(allow file-read* '+paths.map(subpath).join(' ')+')',
  ];
  // Reapply protections below traversal roots, including when a traversal starts
  // at the home or workspace root. Recognized software roots can be explicit.
  const hidden=[...paths.map(path=>re('^'+escapeRegex(path)+'/([^/]+/)*[.][^/]+(/|$)')),
   re('(^|/)('+[...SENSITIVE_BASENAMES].map(foldedName).join('|')+')$'),
   re('('+SENSITIVE_GLOB_EXTENSIONS.map(foldedName).join('|')+')$')];
  for(const path of protectedRoots)if(!paths.some(root=>insideDirectory(path,root)))hidden.push(subpath(path));
  rules.push('(deny file-read* '+hidden.join(' ')+')');
  const profile=rules.join('\n');
  return {command:sandboxExec,args:['-p',profile,'/bin/sh','-c',command],profile,requested:[...requested],env:{PATH:'/usr/bin:/bin',HOME:home}};
 }catch{return;}
}
