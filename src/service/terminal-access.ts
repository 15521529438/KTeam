import {isAwkLineProjection,isLiteralAwkFilter} from '../protocol/awk-filter.js';
import {isLiteralEcho,maskSedPrintScripts,sedPrintOperands} from '../protocol/terminal-literals.js';
import {localGitWorkflow} from './git-local-workflow.js';
import {gitMetadataQuery} from './git-command-risk.js';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {basename,resolve,dirname,join} from 'node:path';
import {terminalCommands,rawTerminalRequiresConfirmation} from './terminal-permissions.js';
import {windowsShellSegments,windowsWorkingPaths} from './windows-shell.js';
import {scanShell} from './shell-words.js';
import {readOnlyShell} from './read-only-shell.js';
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const reservedVariable=/^(?:PATH|HOME|SHELL|ENV|BASH_ENV|BASHOPTS|SHELLOPTS|CDPATH|IFS|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|LD_.*|DYLD_.*|GIT_.*|BASH_FUNC_.*|NPM_CONFIG_.*)$/i;
const environment=/^(?:CI|NODE_ENV|NO_COLOR|FORCE_COLOR|KTEAM_UPSTREAM_ROOT)=/;
const commands=new Set(['git','ls','pwd','echo','printf','cat','head','tail','wc','rg','grep','sort','uniq','cut','mkdir','touch','cp','tee','node','python','python3','npm','pnpm','yarn','cd']);
/** Literal shell words only. Dynamic programs and shell expansion never become directory-wide grants. */
function words(segment:string){
 const result:string[]=[];let word='',quote='',started=false;
 for(let i=0;i<segment.length;i++){const c=segment[i]!;if(!quote&&!started){const fd=/^[12]>&[12](?=\s|$)/.exec(segment.slice(i));if(fd){i+=fd[0].length-1;continue;}}if(quote){if(c===quote)quote='';else if(c==='\\')return;else word+=c;started=true;}else if(c==='"'||c==="'"){quote=c;started=true;}else if(/\s/.test(c)){if(started){result.push(word);word='';started=false;}}else if(c==='>'||c==='<'){if(started){result.push(word);word='';started=false;}const op=segment[i+1]===c?c+c:c;if(op.length===2)i++;result.push(op);}else if(/[\\`$*?{}\[\]()]/.test(c))return;else{word+=c;started=true;}}
 if(quote)return;if(started)result.push(word);return result;
}
/** Only a standalone, literal unlink operation can become a file grant. */
export function literalSingleFileRemoval(command:string){
 if(!command||command.length>4096||/[\x00\r\n;&|<>`$\\*?\[\]{}()#]/.test(command))return;
 const args=words(command);
 if(!args)return;
 const program=args.shift();
 if(!program||!['rm','/bin/rm','unlink','/usr/bin/unlink'].includes(program))return;
 const isRm=program==='rm'||program==='/bin/rm';
 const force=isRm&&args[0]==='-f';
 if(force)args.shift();
 const endOptions=isRm&&args[0]==='--';
 if(endOptions)args.shift();
 const file=args[0];
 if(args.length===1&&file&&(!file.startsWith('-')||endOptions))return {file,force};
}

/** A cleanup card names an exact set, with no shell-expanded operands. */
export function literalRemovalBatch(command:string,cwd:string,minimumTargets=2){
 if(process.platform==='win32')return;
 try{
  const tokens=scanShell(command);
  if(!tokens.every(token=>token.kind==='word'&&!token.unquotedGlob&&!token.refs.length&&!token.subs.length&&!token.statusRef))return;
  const [program,...args]=tokens.map(token=>token.value);
  if(program!=='rm'&&program!=='/bin/rm')return;
  let recursive=false,force=false;
  while(/^-[fRr]+$/.test(args[0]??'')){
   const option=args.shift()!;
   if(/[Rr]/.test(option))recursive=true;
   if(option.includes('f'))force=true;
  }
  const endOptions=args[0]==='--';
  if(endOptions)args.shift();
  if(args.length<minimumTargets||args.length>120||args.some(arg=>!arg||!endOptions&&arg.startsWith('-')||arg.startsWith('~')||
    /[\x00-\x1f\x7f*?[\]{}]/.test(arg)||arg.split('/').includes('..')))return;
  const paths=args.map(arg=>resolve(cwd,arg));
  if(new Set(paths).size!==paths.length||paths.some(path=>path==='/'||path===homedir()||cwd===path||cwd.startsWith(path+'/')||
   paths.some(other=>other.startsWith(path+'/'))))return;
  return {paths,recursive,force};
 }catch{return;}
}

export function removalBatchVersions(paths:string[],sameDevice=false){
 try{
  return paths.map(path=>{
   const folder=dirname(path),parent=statSync(folder,{bigint:true});
   if(realpathSync(folder)!==folder||!parent.isDirectory())throw Error('removal_batch_parent_changed');
   let version='missing';
   try{
    const entry=lstatSync(path,{bigint:true});
    if(!entry.isDirectory()&&!entry.isFile()||sameDevice&&entry.dev!==parent.dev)throw Error('removal_batch_unsupported_path');
    version=[entry.dev,entry.ino,entry.ctimeNs,entry.mtimeNs].join(':');
   }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
   return [path,parent.dev.toString(),parent.ino.toString(),version];
  });
 }catch{return;}
}
const readGit=new Set(['status','diff','log','show','rev-parse','ls-files','ls-tree','describe','check-ignore','check-attr','version','--version','add','commit','branch']);
/** Directory references that must ALL be covered, including git -C and explicit path arguments. */
export function terminalPaths(core:any,command:string,cwd:string):string[]|undefined{
 if(command.length>16384||rawTerminalRequiresConfirmation(core,command))return;
 const segments=terminalCommands(core,command);if(!segments||segments.length>100)return;
 let directory=realpathSync(cwd);const paths=new Set<string>();
 for(const segment of segments){
  const args=words(segment);if(!args?.length)return;
  while(args.length&&environment.test(args[0]!)){const value=args.shift()!;if(value.startsWith('KTEAM_UPSTREAM_ROOT='))paths.add(resolve(directory,value.slice(value.indexOf('=')+1)));}
  const program=args.shift();if(!program||!commands.has(program))return;
  // Redirection affects a separate path; it cannot be hidden behind a granted workdir.
  for(let i=0;i<args.length;i++)if(['>','>>','<'].includes(args[i]!)){const target=args[i+1];if(!target||['>','>>','<'].includes(target))return;if(target!=='/dev/null')paths.add(resolve(directory,target));args.splice(i,2);i--;}
  if(args.some(arg=>arg==='<<'||/^\d*[<>]&/.test(arg)))return;
  if(program==='cd'){if(args.length!==1||args[0]==='-')return;directory=resolve(directory,args[0]!);continue;}
  if(program==='git'){
   let repo=directory;
   while(args[0]?.startsWith('-')&&args[0]!=='--version'){
    const option=args.shift();if(option==='-C'){const target=args.shift();if(!target)return;repo=resolve(repo,target);}else if(option!=='--no-pager'&&option!=='--literal-pathspecs')return;
   }
   const subcommand=args.shift();if(!subcommand)return;
   if(gitMetadataQuery(subcommand,args)){paths.add(repo);continue;}
   if(['checkout','switch','merge','stash'].includes(subcommand)){if(!localGitWorkflow(subcommand,args))return;paths.add(repo);continue;}
   if(!readGit.has(subcommand))return;
   if(args.some(arg=>/^(?:--delete|-D|-d|--exec|--ext-diff|--textconv|--output|--config-env)(?:=|$)/.test(arg)))return;
   paths.add(repo);
   // Explicit absolute/path arguments require their own directory authority.
   for(const arg of args){const value=arg.includes('=')?arg.slice(arg.indexOf('=')+1):arg.startsWith('-')&&/^-[A-Za-z][\/]/.test(arg)?arg.slice(2):arg;if((!arg.startsWith('-')||value!==arg)&&(/[/\\]/.test(value)||value==='..'))paths.add(resolve(repo,value));}
   continue;
  }
  if(['node','python','python3'].includes(program)){
   paths.add(directory);
   // Local script execution is trusted only within the explicitly approved directory.
   if(args.length===1&&['--version','-v'].includes(args[0]!))continue;
   if(!args.length||args[0]!.startsWith('-'))return;
   paths.add(resolve(directory,args[0]!));
   for(const arg of args.slice(1)){const value=arg.includes('=')?arg.slice(arg.indexOf('=')+1):arg;if(/[/\\]/.test(value)&&(!arg.startsWith('-')||value!==arg))paths.add(resolve(directory,value));}
   continue;
  }
  if(['npm','pnpm','yarn'].includes(program)){
   paths.add(directory);
   if(args.length===1&&['--version','-v'].includes(args[0]!))continue;
   if(!['run','test','build','typecheck','check'].includes(args[0]??'')||args.some(arg=>/^(?:--prefix|--dir|--cwd|-C|--config|--userconfig)(?:=|$)/.test(arg)))return;
   continue;
  }
  if(program==='echo'||program==='printf'||program==='pwd')continue;
  // Options that execute code or bypass normal paths are not routine file commands.
  if(args.some(arg=>/^(?:--pre|--pre-glob|--exec|--exec-batch|-e|-f|--files-from)(?:=|$)/.test(arg)))return;
  if(program==='ls'&&!args.some(arg=>!arg.startsWith('-')))paths.add(directory);
  for(const arg of args)if(!arg.startsWith('-'))paths.add(resolve(directory,arg));
 }
 return paths.size?[...paths]:[directory];
}
function plainFile(path:string,optional=false){
 try{return lstatSync(path).isFile();}
 catch(error){return optional&&(error as NodeJS.ErrnoException).code==='ENOENT';}
}

/** Exact paths for simple local workspace commands. Scripts and dynamic operands need separate authority. */
export function managedWorkspaceTerminalPaths(core:any,command:string,cwd:string,options={allowRemoval:true}):string[]|undefined{
 if(command.length>16384||/[$`~]/.test(command)||core.classifyBashCommand(command).level!=='safe')return;
 const windows=process.platform==='win32';
 const segments=windows?windowsShellSegments(command):terminalCommands(core,command)?.map(words);
 if(!segments?.length||segments.length>32)return;
 const paths=[cwd];
 const resolveOperand=(arg:string)=>{
  if(!arg||/[?*<>|\u0000-\u001f]/.test(arg)||/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(arg))return;
  if(windows){
   const local=arg.replace(/^[a-z]:(?=[\\/])/i,'');
   if(local.includes(':')||/(?:^|[\\/])(?:nul|con|prn|aux|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|[\\/]|$)/i.test(local)||
    local.split(/[\\/]/).some(part=>part!=='.'&&/[. ]$/.test(part)))return;
  }
  return resolve(cwd,arg);
 };
 for(const words of segments){
  if(!words?.length)return;
  const [head,...args]=words;
  const program=windows?head!.toLowerCase():head;
  if(program==='mkdir'||(windows?program==='md':program==='touch')){
   if(!windows&&program==='mkdir'&&args[0]==='-p')args.shift();
   if(!windows&&args[0]==='--')args.shift();
   if(!args.length||args.some(arg=>arg.startsWith('-')||windows&&arg.startsWith('/')))return;
   const targets=args.map(resolveOperand);
   if(targets.some(path=>!path))return;
   paths.push(...targets as string[]);continue;
  }
  if(windows?program==='del'||program==='erase':program==='rm'){
   if(!options.allowRemoval)return;
   if(windows&&segments.length!==1)return;
   if(!windows&&args[0]==='-f')args.shift();
   if(!windows&&args[0]==='--')args.shift();
   if(!args.length||args.some(arg=>arg.startsWith('-')||windows&&arg.startsWith('/')))return;
   const targets=args.map(resolveOperand);
   if(targets.some(path=>!path||!plainFile(path,!windows)))return;
   paths.push(...targets as string[]);continue;
  }
  if(windows?program==='copy'||program==='move':program==='cp'||program==='mv'){
   if(!windows&&args[0]==='--')args.shift();
   if(args.length!==2||args.some(arg=>arg.startsWith('-')||windows&&arg.startsWith('/'))||
    program==='copy'&&args.some(arg=>arg.includes('+')))return;
   const [from,to]=args.map(resolveOperand);
   if(!from||!to||from===cwd)return;
   let target=to;
   try{
    if(lstatSync(to).isDirectory()){
     if(segments.length!==1)return;
     target=join(to,basename(from));
    }
   }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return;}
   if(!plainFile(target,true))return;
   const moving=program==='mv'||program==='move';
   if(!plainFile(from)){
    if(!moving||segments.length!==1||plainFile(target))return;
    try{if(!lstatSync(from).isDirectory())return;}catch{return;}
   }
   paths.push(from,to,target);continue;
  }
  if(program!=='echo'&&(windows||program!=='printf'&&program!=='cat'))return;
  const redirect=args.findIndex(arg=>arg==='>'||arg==='>>');
  if(redirect<1||redirect!==args.length-2||args.some((arg,index)=>index!==redirect&&['<','>','>>','<<'].includes(arg)))return;
  const target=resolveOperand(args.at(-1)!);
  if(!target)return;
  if(program==='cat'){
   const source=resolveOperand(args[0]!);
   if(redirect!==1||args[0]!.startsWith('-')||!source||!plainFile(source))return;
   paths.push(source);
  }
  paths.push(target);
 }
 return paths;
}

type SourceFile={path:string;requestedPath:string;sha256:string};
export interface CommandAccess {commandHash:string;directory:string;anchor:{dev:number;ino:number};scripts:SourceFile[];directories:{path:string;requestedPath:string;dev:number;ino:number}[];gitFiles:SourceFile[]}
/** Full-command approval, never a wildcard grant for an unparseable shell program. */
export function commandAccess(core:any,command:string,cwd:string):CommandAccess|undefined{try{if(rawTerminalRequiresConfirmation(core,command))return;const strict=inspectCommand(core,command,cwd);if(strict)return strict;if(!command.trim()||command.length>65536||core.classifyBashCommand(command).level==='block')return;const root=realpathSync(cwd),stat=statSync(root);if(!stat.isDirectory())return;return {commandHash:digest([command,root]),directory:root,anchor:{dev:stat.dev,ino:stat.ino},scripts:[],directories:[{path:root,requestedPath:root,dev:stat.dev,ino:stat.ino}],gitFiles:[]};}catch{return undefined;}}
function inspectCommand(core:any,command:string,cwd:string):CommandAccess|undefined{
 if(!command||command.length>16384||/[`\\]/.test(command)||core.classifyBashCommand(command).level!=='safe'||core.requiresAlwaysCommandConfirmation(command)||core.isSensitiveToolInvocation('bash',{command,workdir:cwd}))return;
 const segments=core.parseCommandSegments(command).segments as string[];if(!segments.length||segments.length>100)return;
 let directory=realpathSync(cwd);const scripts:SourceFile[]=[],gitFiles:SourceFile[]=[],directories=new Map<string,CommandAccess['directories'][number]>(),variables=new Map<string,string[]>();
 const addDirectory=(requestedPath:string)=>{if(directories.size>=128&&!directories.has(requestedPath))throw Error('command_directory_limit');const path=realpathSync(requestedPath),stat=statSync(path);if(!stat.isDirectory())throw Error('command_directory_changed');directories.set(requestedPath,{path,requestedPath,dev:stat.dev,ino:stat.ino});};
 const source=(requestedPath:string):SourceFile=>{const path=realpathSync(requestedPath),stat=statSync(path);if(!stat.isFile()||stat.size>1024*1024)throw Error('command_source_changed');return {path,requestedPath,sha256:createHash('sha256').update(readFileSync(path)).digest('hex')};};
 const expand=(value:string):string[]=>{const match=/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/.exec(value);if(!match)return [value];const values=variables.get(match[1]!);if(!values||values.length>16)throw Error('dynamic_command_directory');const result=values.flatMap(replacement=>expand(value.slice(0,match.index)+replacement+value.slice(match.index+match[0].length)));if(result.length>32)throw Error('command_directory_limit');return result;};
 const repository=(requestedPath:string)=>{addDirectory(requestedPath);const dot=join(requestedPath,'.git'),stat=statSync(dot);if(stat.isDirectory()){addDirectory(dot);return;}const fact=source(dot),match=/^gitdir: (.+)\r?\n?$/.exec(readFileSync(fact.path,'utf8'));if(!match)throw Error('invalid_git_directory');gitFiles.push(fact);addDirectory(resolve(requestedPath,match[1]!.trim()));};
 addDirectory(directory);
 for(let raw of segments){
  raw=raw.trim().replace(/^do\s+/, '');
  if(raw==='done')continue;
  const loop=/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s+([A-Za-z0-9_. /-]+)$/.exec(raw);if(loop){if(reservedVariable.test(loop[1]!))return;const values=loop[2]!.trim().split(/\s+/);if(values.length>16)return;variables.set(loop[1]!,values);continue;}
  // Substitution commands are also emitted as separate segments by the core parser.
  const assignment=/^([A-Za-z_][A-Za-z0-9_]*)=([^\s;]+)$/.exec(raw);if(assignment){if(reservedVariable.test(assignment[1]!))return;variables.set(assignment[1]!,expand(assignment[2]!));continue;}const substitution=/^([A-Za-z_][A-Za-z0-9_]*)=\$\([\s\S]*\)$/.exec(raw);if(substitution){if(reservedVariable.test(substitution[1]!))return;continue;}
  while(environment.test(raw)){const match=/^[A-Z_]+=(?:[^\s]+)\s+/.exec(raw);if(!match)return;if(match[0].startsWith('KTEAM_UPSTREAM_ROOT=')){const value=match[0].trim().slice('KTEAM_UPSTREAM_ROOT='.length);for(const path of expand(value))addDirectory(resolve(directory,path));}raw=raw.slice(match[0].length);}
  const program=/^([A-Za-z][A-Za-z0-9_-]*)(?:\s|$)/.exec(raw)?.[1];if(!program||!commands.has(program))return;
  // Reuse mandatory terminal exclusions on every inner command, including substitutions.
  const literal=raw.replace(/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/g,'VALUE');
  if(rawTerminalRequiresConfirmation(core,literal))return;
  if(['git','npm','pnpm','yarn'].includes(program)&&!terminalPaths(core,literal,cwd))return;
  if(program==='git'){const args=words(raw.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g,(_match,name)=>'KTEAMVAR'+name+'END'));if(!args)return;let repos=[directory];for(let index=1;index<args.length;index++){if(args[index]==='-C'){const value=args[++index];if(!value)return;const paths=expand(value.replace(/KTEAMVAR([A-Za-z_][A-Za-z0-9_]*)END/g,(_match,name)=>'$'+name));if(repos.length*paths.length>64)return;repos=repos.flatMap(base=>paths.map(path=>resolve(base,path)));}else if(!args[index]!.startsWith('-'))break;}for(const repo of repos)repository(repo);}
  if(program==='cd'){const args=words(raw);if(args?.length!==2||args[1]==='-')return;directory=resolve(directory,args[1]!);addDirectory(directory);}
  if(['node','python','python3'].includes(program)){
   const args=words(raw);if(args?.length===2&&['--version','-v'].includes(args[1]!))continue;
   if(!args||args.length<2||args[1]!.startsWith('-'))return;
   const requestedPath=resolve(directory,args[1]!);scripts.push(source(requestedPath));addDirectory(dirname(requestedPath));
  }
 }
 const root=realpathSync(cwd),stat=statSync(root);if(!stat.isDirectory())return;
 return {commandHash:digest([command,root]),directory:root,anchor:{dev:stat.dev,ino:stat.ino},scripts,directories:[...directories.values()],gitFiles};
}
export function commandAccessCurrent(access:CommandAccess){try{const stat=statSync(access.directory);return realpathSync(access.directory)===access.directory&&stat.dev===access.anchor.dev&&stat.ino===access.anchor.ino&&access.directories.every(directory=>{const current=statSync(directory.path);return realpathSync(directory.requestedPath)===directory.path&&current.dev===directory.dev&&current.ino===directory.ino;})&&[...access.scripts,...access.gitFiles].every(script=>statSync(script.path).isFile()&&statSync(script.path).size<=1024*1024&&realpathSync(script.requestedPath)===script.path&&createHash('sha256').update(readFileSync(script.path)).digest('hex')===script.sha256);}catch{return false;}}

/** Working-directory authority for general tools and scripts; no program-name allowlist. */
export function terminalWorkingPaths(core:any,command:string,cwd:string):string[]|undefined{
 if(rawTerminalRequiresConfirmation(core,command))return;
 if(process.platform==='win32')return windowsWorkingPaths(command,realpathSync.native(cwd));
 const paths=new Set<string>(),start=realpathSync(cwd);let directory=start;
 const expand=(path:string)=>resolve(directory,path==='~'?homedir():path.startsWith('~/')?join(homedir(),path.slice(2)):path);
 // A failed cd must terminate before any of the following inspection runs.
 // Keep both the shell's real starting directory and the project in scope.
 const guarded=/^[ \t]*(cd[ \t]+(?:"(\/[^"$`\\\r\n]+)"|'(\/[^'\r\n]+)'|(\/[\p{L}\p{N}._+/-]+))[ \t]+2>\/dev\/null)[ \t]*\|\|[ \t]*\{[ \t]*(?:echo[ \t]+"[^"$`\\\r\n]*";[ \t]*)?exit[ \t]+[01];[ \t]*\}[ \t]*(?:\n|;)/u.exec(command);
 if(guarded){
  const target=guarded[2]??guarded[3]??guarded[4]!;
  if(target.split('/').includes('..'))return;
  const tail=command.slice(guarded[0].length);
  if(!readOnlyShell(tail,path=>!core.isSensitiveToolInvocation('read',{file_path:path})))return;
  paths.add(start);directory=target;paths.add(target);
 }
 for(const segment of core.parseCommandSegments(command).segments as string[]){
  const raw=segment.trim(),cd=/^(?:do\s+)?cd\s+(?:"([^"$`]+)"|'([^']+)'|([^\s;$`]+))\s*$/.exec(raw);
  if(guarded&&raw===guarded[1])continue;
  if(guarded&&cd)return;
  if(cd){directory=expand(cd[1]??cd[2]??cd[3]!);continue;}
  // A dynamic directory change cannot inherit an unrelated directory's grant.
  if(/(?:^|[;&|]\s*)(?:cd|pushd|popd)\b/.test(raw))return;
  paths.add(directory);
  if(isLiteralEcho(raw))continue;
  const sedOperands=sedPrintOperands(raw);
  if(sedOperands!==undefined){
   const args=words(sedOperands);
   if(!args||args.some(arg=>arg!=='-'&&arg.startsWith('-')||arg==='<<'))return;
   for(const arg of args)if(!['-','>','>>','<','/dev/null'].includes(arg))paths.add(expand(arg));
   continue;
  }
  // Remote command paths belong to the remote host, not this machine. Local
  // redirects still go through normal path coverage; quoted remote redirects do not.
  if(/^(?:\/[^\s]+\/)?(?:ssh|sftp)(?:\s|$)/.test(raw)){
   let quote='',escaped=false,redirect=false;
   for(const char of raw){if(escaped){escaped=false;continue;}if(char==='\\'&&quote!=="'"){escaped=true;continue;}if(quote){if(char===quote)quote='';continue;}if(char==='"'||char==="'"){quote=char;continue;}if(char==='>'||char==='<')redirect=true;}
   if(!redirect)continue;
  }
  // Explicit absolute path arguments and redirection targets retain their own directory authority.
  // Drive-rooted and UNC paths are absolute on Windows, including local
  // output redirections; they cannot inherit an unrelated working directory.
  const awk=/^awk[ \t]+(?:(-F'[|,:]')[ \t]+)?('[^'\r\n]*')(?=\s|$)/.exec(raw);
  if(awk&&(awk[1]||/^'\{\s*gsub\(/.test(awk[2]!)||isAwkLineProjection(awk[2]!))){
   if(!isLiteralAwkFilter(awk[2]!))return;
   paths.add(start);
   const tail=raw.slice(awk[0].length).trim();
   if(tail)try{
    for(const token of scanShell(tail)){
     if(token.kind!=='word'||token.refs.length||token.subs.length||token.statusRef||token.unquotedGlob||
        !token.value||token.value.startsWith('-')||token.value.includes('='))return;
     paths.add(expand(token.value));
    }
   }catch{return;}
   continue;
  }
  const operands=awk&&isLiteralAwkFilter(awk[2]!)?raw.slice(awk[0].length):maskSedPrintScripts(raw);
  for(const match of operands.matchAll(/(?:^|[\s=<>])(?:"((?:\/|~\/|\.\.?\/)[^"$`]+)"|'((?:\/|~\/|\.\.?\/)[^']+)'|((?:\/|~\/|\.\.?\/)[^\s;|&<>"'$`]+))/g)){
   const path=match[1]??match[2]??match[3]!;if(path!=='/dev/null')paths.add(expand(path));
  }
 }
 return paths.size?[...paths]:[directory];
}
