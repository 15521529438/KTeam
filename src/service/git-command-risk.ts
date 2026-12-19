import {localGitWorkflow} from './git-local-workflow.js';

// A list is a metadata query only with literal display options. In particular,
// stash list forwards its trailing arguments to log, including file output.
function stashList(args:string[]){
 if(args[0]!=='list')return false;
 for(let i=1;i<args.length;i++){
  const arg=args[i]!;
  if(arg==='-n'){if(!/^\d{1,5}$/.test(args[++i]??''))return false;continue;}
  if(/^(?:--oneline|--no-color|--no-decorate|--no-abbrev-commit|--abbrev-commit|--date=(?:iso|iso-strict|short|relative|local|raw|unix|default)|(?:-n?|--max-count=)\d{1,5})$/.test(arg))continue;
  // Do not load arbitrary pretty aliases or ask an external signature verifier.
  if(/^--(?:format=|pretty=t?format:)(?:[^%\x00-\x1f]|%(?:%|[hHsfbBdtT]|g[dsD]|[ac][dDiIsrt])){1,256}$/.test(arg))continue;
  return false;
 }
 return true;
}

/** Git accepts abbreviated long options. Unknown output paths and external
 * commands cannot fall back to the directory grant after read-only review. */
export function gitReadOptionRisk(arg:string){
 const name=arg.split('=',1)[0]!;
 return /^-o/.test(name)||name.length>2&&name.startsWith('--')&&
  ['--output','--ext-diff','--textconv','--filters','--open-files-in-pager','--exec','--upload-pack','--receive-pack','--show-signature'].some(option=>option.startsWith(name));
}

/** Git metadata queries used by both shell policy paths. */
export function gitMetadataQuery(verb:string,args:string[]):boolean{
 if(verb==='stash')return stashList(args);
 if(verb==='worktree')return args[0]==='list'&&args.slice(1).every(arg=>['-v','--verbose','--porcelain','-z'].includes(arg))&&
  (!args.includes('-z')||args.includes('--porcelain'));
 if(verb==='config')return args.length===2&&['--get','--get-all'].includes(args[0]!)&&/^remote\.[A-Za-z0-9][A-Za-z0-9._/-]*\.fetch$/.test(args[1]!);
 if(verb==='remote')return args.length===0||args.length===1&&['-v','--verbose'].includes(args[0]!);
 if(verb==='branch'){
  if(args.length===1&&args[0]==='--show-current')return true;
  const selectors=new Set(['-a','-r','--all','--remotes','--list','-v','-vv','--verbose','--no-color']);
  const filterStart=args.findIndex(arg=>!selectors.has(arg));
  return filterStart===-1||args.length===filterStart+2&&args[filterStart]==='--contains'&&/^[A-Za-z0-9][A-Za-z0-9._/@~^-]*$/.test(args[filterStart+1]!);
 }
 return verb==='for-each-ref'&&args.every(arg=>{
  if(arg.startsWith('--format='))return !arg.slice('--format='.length).replace(/%%|%[0-9a-fA-F]{2}|%\(subject\)|%\((?:refname|objectname|objecttype|(?:author|committer|creator)date)(?::[\w-]+)?\)/g,'').includes('%');
  return /^--sort=-?(?:refname|objectname|objecttype|(?:author|committer|creator)date)$/.test(arg)||/^--count=\d+$/.test(arg)||/^refs\/[A-Za-z0-9._/-]+$/.test(arg);
 });
}

/** Literal argv inspection: Git global options end at the subcommand. */
function words(segment:string):string[]|undefined{
 const result:string[]=[];let word='',quote='',started=false;
 for(let index=0;index<segment.length;index++){
  const char=segment[index]!;
  if(quote){if(char===quote){quote='';continue;}if(quote==='"'&&/[`$]/.test(char))return;if(char==='\\'&&quote==='"'&&/["\\$`]/.test(segment[index+1]??'')){word+=segment[++index];continue;}word+=char;continue;}
  if(char==='"'||char==="'"){quote=char;started=true;continue;}
  if(/\s/.test(char)){if(started){result.push(word);word='';started=false;}continue;}
  if(/[`$]/.test(char))return;
  if(char==='\\'&&process.platform!=='win32'){if(index+1>=segment.length)return;word+=segment[++index];started=true;continue;}
  word+=char;started=true;
 }
 if(quote)return;if(started)result.push(word);return result;
}

/** Undefined keeps the existing conservative path for opaque shell wrappers. */
export function gitCommandRisk(segment:string):boolean|undefined{
 const args=words(segment);if(!args?.length)return;
 const assignments:string[]=[];
 while(args.length&&(/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0]!)||['do','then','if','!'].includes(args[0]!))){
  const prefix=args.shift()!;
  if(prefix.includes('='))assignments.push(prefix);
 }
 // A literal deadline does not change the Git operation. Only recognize this
 // bounded wrapper for ls-remote, with Git's noninteractive prompt setting.
 if(args[0]==='timeout'&&/^[1-9]\d{0,3}s?$/.test(args[1]??'')&&args[2]==='git'&&args[3]==='ls-remote'){
  if(assignments.some(value=>value!=='GIT_TERMINAL_PROMPT=0'))return true;
  args.splice(0,2);
 }
 if(args[0]==='command'){args.shift();while(['-p','--'].includes(args[0]??''))args.shift();}
 const program=args.shift()?.replaceAll('\\','/').split('/').at(-1)?.replace(/\.exe$/i,'').toLowerCase();if(program!=='git')return;
 let standardOptions=true;
 while(args[0]?.startsWith('-')){
  const option=args.shift()!;if(option==='--')break;
  if(option.startsWith('-c')||/^--(?:config-env|exec-path)(?:=|$)/.test(option))return true;
  if(option!=='-C'&&option!=='--no-pager')standardOptions=false;
  if(['-C','--git-dir','--work-tree','--namespace','--super-prefix'].includes(option)&&args.shift()===undefined)return true;
 }
 const verb=args.shift();if(!verb)return false;
 if(verb==='stash'||verb==='worktree'&&args[0]==='list')
  return !standardOptions||assignments.length>0||!gitMetadataQuery(verb,args)&&!localGitWorkflow(verb,args);
 if(['show','log','status','diff','rev-parse','ls-files','ls-tree','cat-file','for-each-ref'].includes(verb)&&args.some(gitReadOptionRisk))return true;
 if(verb==='config'||verb==='remote')return !standardOptions||assignments.length>0||!gitMetadataQuery(verb,args);
 if(['push','reset','clean','restore','rebase','filter-branch','gc'].includes(verb))return true;
 if(['checkout','switch'].includes(verb))return args.some(arg=>arg==='--'||/^(?:-[fBC]|--(?:force|discard-changes|force-create))(?:=|$)/.test(arg));
 if(verb==='merge')return args.some(arg=>/^--(?:abort|strategy)(?:-|=|$)/.test(arg)||/^-s/.test(arg));
 if(['branch','tag'].includes(verb))return args.some(arg=>/^-[^-]*[dDf]/.test(arg)||/^--(?:delete|force)(?:=|$)/.test(arg));
 if(verb==='worktree')return ['remove','prune','move','repair'].includes(args[0]??'');
 if(verb==='commit')return args.includes('--amend');
 if(verb==='ls-remote')return args.some(arg=>{
  const name=arg.split('=')[0]!;
  return /^-u/.test(name)||(name.startsWith('--u')&&'--upload-pack'.startsWith(name))||/^[a-z][a-z0-9+.-]*::/i.test(arg);
 });
 if(verb==='grep')return args.some(arg=>arg.startsWith('-O')||/^--open-files-in-pager(?:=|$)/.test(arg));
 return false;
}
