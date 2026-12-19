import {spawnSync,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,realpathSync,rmSync,mkdtempSync,writeFileSync,mkdirSync} from 'node:fs';
import {StringDecoder} from 'node:string_decoder';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {isSensitiveFilePath,redactSecrets} from '../../runtime-core/src/shared/stream-safety/redact.js';
import {KTeamError} from '../errors.js';

const fail=(code:string):never=>{throw new KTeamError('review_'+code,409);};
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const oid=(s:string)=>/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s)?s:fail('invalid_object');
const safePath=(s:string)=>s.length>0&&s.length<400&&!/[\\:\x00-\x1f\x7f\ufffd]/.test(s)&&
 s.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/^\.git$/i.test(part));
// The only writable repository layout supported by this operation is a
// self-contained Git directory. Worktrees and redirected storage need a
// separate authorization for their common directory.
function metadata(dir:string,ref?:string){
 const check=(part:string,directory:boolean)=>{
  const file=join(dir,part),st=lstatSync(file,{throwIfNoEntry:false});
  if(st&&(st.isSymbolicLink()||realpathSync(file)!==file||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1)))fail('workspace_changed');
 };
 for(const part of ['objects','objects/pack','objects/info','refs','refs/heads','refs/heads/codex','logs','logs/refs','logs/refs/heads','logs/refs/heads/codex','info'])check(part,true);
 for(const part of ['config','HEAD','index','packed-refs','logs/HEAD','info/attributes'])check(part,false);
 for(const part of ['commondir','objects/info/alternates','objects/info/http-alternates','info/grafts','shallow','reftable'])
  if(lstatSync(join(dir,part),{throwIfNoEntry:false}))fail('workspace_changed');
 for(const entry of readdirSync(join(dir,'objects'),{withFileTypes:true}))if(entry.isSymbolicLink())fail('workspace_changed');
 if(ref){check(ref,false);check('logs/'+ref,false);}
}
const validRef=(ref:string)=>/^refs\/heads\/codex\/[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/.test(ref)?ref:fail('target_invalid');
function repo(path:string){
 if(process.platform!=='darwin')fail('isolation_unavailable');
 const dir=join(path,'.git');
 if(!path||/[\x00-\x1f]/.test(path)||realpathSync(path)!==path||!lstatSync(dir,{throwIfNoEntry:false})?.isDirectory())fail('workspace_changed');
 metadata(dir);
 const env={PATH:'/usr/bin:/bin',HOME:'/var/empty',LANG:'C',GIT_CONFIG_NOSYSTEM:'1',
  GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',
  GIT_OPTIONAL_LOCKS:'0',GIT_ALLOW_PROTOCOL:'',GIT_ATTR_NOSYSTEM:'1',GIT_CEILING_DIRECTORIES:dirname(path)};
 const policy='(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (literal "/dev/null") (subpath '+JSON.stringify(dir)+'))';
 const run=(args:string[],input?:Buffer|string,maxBuffer=4*1024*1024)=>{
  const write=args[0]==='write-tree'||args[0]==='update-ref'||args.includes('-w');
  if(write)metadata(dir,args[0]==='update-ref'?validRef(args[2]!):undefined);
  const gitArgs=['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false','-c','core.untrackedCache=false',
    '-c','core.useReplaceRefs=false','-c','commit.gpgSign=false','-c','gc.auto=0','-c','core.attributesFile=/dev/null',...args];
  try{return execFileSync(write?'/usr/bin/sandbox-exec':'/usr/bin/git',write?['-p',policy,'/usr/bin/git',...gitArgs]:gitArgs,
   {cwd:path,env,input,stdio:['pipe','pipe','pipe'],timeout:6000,maxBuffer});}
  catch{return fail('git_unavailable');}
 };
 const read=(...args:string[])=>run(args).toString().trim();
 const fields=['objects','refs','logs','index'];
 const locations=read('rev-parse','--path-format=absolute','--show-toplevel','--absolute-git-dir','--git-common-dir',...fields.flatMap(v=>['--git-path',v]));
 if(locations!==[path,dir,dir,...fields.map(v=>join(dir,v))].join('\n'))fail('workspace_changed');
 return {read,run};
}
export interface ReviewTree {base:string;tree:string;paths:string[];patchDigest:string;tests:string[];ref:string;workspaceId:string}
export function freezeTree(path:string,tests:string[],target:string){
 if(!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/.test(target))fail('target_invalid');
 const {read,run}=repo(path),base=oid(read('rev-parse','--verify','HEAD^{commit}')),tree=oid(read('write-tree'));
 const paths=run(['diff-tree','-r','--no-renames','--name-only','-z',base,tree]).toString().split('\0').filter(Boolean);
 if(!paths.length||paths.length>100||!paths.every(safePath))fail('paths_invalid');
 if(!Array.isArray(tests)||!tests.length||tests.length>12||new Set(tests).size!==tests.length||
  tests.some(t=>typeof t!=='string'||!safePath(t)||!/^[\w./-]+\.test\.[cm]?js$/.test(t)||t.startsWith('-')))fail('tests_required');
 const patch=run(['diff','--no-ext-diff','--no-textconv','--no-renames','--binary',base,tree]);
 return {base,tree,paths,patchDigest:hash(patch),tests,ref:'refs/heads/codex/'+target,workspaceId:workspaceId(path)};
}
export function recheckTree(path:string,c:ReviewTree){
 const current=freezeTree(path,c.tests,c.ref.slice('refs/heads/codex/'.length));
 if(JSON.stringify(current)!==JSON.stringify(c))fail('candidate_changed');
 return current;
}
const workspaceId=(path:string)=>{
 const stat=lstatSync(join(path,'.git'));
 return hash(JSON.stringify([path,stat.dev,stat.ino]));
};
const gitDigest=(type:string,id:string,bytes:Buffer)=>createHash(id.length===64?'sha256':'sha1').update(type+' '+bytes.length+'\0').update(bytes).digest('hex');
function originalTree(path:string,c:ReviewTree){
 const git=repo(path);
 if(workspaceId(path)!==c.workspaceId||git.read('cat-file','-t',oid(c.base))!=='commit'||git.read('cat-file','-t',oid(c.tree))!=='tree')fail('workspace_changed');
 return git;
}
export function stagedTreeMatches(path:string,c:ReviewTree){
 const {read,run}=originalTree(path,c);
 return read('rev-parse','--verify','HEAD^{commit}')===c.base&&
  run(['diff-index','--no-ext-diff','--cached','--name-only','-z',oid(c.tree),'--']).length===0;
}
export function frozenPatch(path:string,c:ReviewTree):string{
 recheckTree(path,c);
 const {run}=originalTree(path,c);
 const patch=run(['diff','--no-ext-diff','--no-textconv','--no-renames','--binary',oid(c.base),oid(c.tree)]);
 if(hash(patch)!==c.patchDigest)fail('candidate_changed');
 if(!patch.length||patch.length>32*1024)fail('patch_size');
 const text=patch.toString('utf8');
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/.test(text)||/^(?:GIT binary patch|Binary files |(?:new|deleted) file mode (?:120000|160000))/m.test(text))fail('patch_binary');
 const secrets=redactSecrets(text);
 const sensitive=/(?:\b(?:bearer|basic)\s+[\w./+~-]{8,}|-----BEGIN [^\n]*PRIVATE KEY|[a-z]+:\/\/[^\s/]+@|(?:password|passwd|secret|token|api[_-]?key|auth(?:orization)?|credential|private[_-]?key|cookie)["']?\s*[:=]|github_pat_[\w-]+)/i;
 if(c.paths.some(file=>isSensitivePath(file.toLowerCase())||isSensitiveFilePath(file))||secrets.redacted||secrets.warnings.length||sensitive.test(text))fail('patch_sensitive');
 return text;
}
// Node can refuse an operation before the OS sandbox ever sees it. Load this
// guard in the test child before any candidate module. A policy violation
// terminates the child without running its catch/finally/exit handlers.
const childGuard=String.raw`
'use strict';
const fs=require('node:fs'),mod=require('node:module'),net=require('node:net'),child=require('node:child_process');
const {fileURLToPath}=require('node:url'),{resolve,sep}=require('node:path');
const root=process.cwd(),exit=process.reallyExit.bind(process),write=fs.writeSync;
const apply=Reflect.apply,starts=Function.call.bind(String.prototype.startsWith);
const isBuffer=Buffer.isBuffer,decode=Function.call.bind(Buffer.prototype.toString);
function violation(scope){
 try{write(2,'KTEAM_TEST_PERMISSION_DENIED '+scope+'\n');}finally{exit(77);}
}
function wrap(obj,name,check){
 const original=obj[name];
 if(typeof original!=='function')return;
 const guarded=function(...args){check(...args);return apply(original,this,args);};
 if(typeof original.native==='function'){
  const native=original.native;
  guarded.native=function(...args){check(...args);return apply(native,this,args);};
 }
 Object.defineProperty(obj,name,{value:guarded});
}
const deny=scope=>function(){violation(scope);};
const block=(obj,names,scope)=>{for(const name of names)if(typeof obj[name]==='function')Object.defineProperty(obj,name,{value:deny(scope)});};
function read(file){
 if(typeof file==='number')return;
 try{
  if(isBuffer(file))file=decode(file);
  if(typeof file!=='string')file=fileURLToPath(file);
  const path=resolve(root,file);
  if(path!==root&&!starts(path,root+sep))violation('read');
 }catch{violation('read');}
}
function open(file,flags){
 read(file);
 if(flags===undefined||flags==='r'||flags==='rs'||flags==='sr')return;
 const c=fs.constants;
 if(typeof flags!=='number'||flags&(c.O_WRONLY|c.O_RDWR|c.O_CREAT|c.O_TRUNC|c.O_APPEND))violation('write');
}
const readOps=['access','createReadStream','exists','lstat','opendir','openAsBlob','readdir','readFile','readlink','realpath','stat','statfs','watch','watchFile','ReadStream','FileReadStream'];
const writeOps=['appendFile','chown','chmod','copyFile','cp','createWriteStream','fchown','fchmod','ftruncate','futimes','lchown','lchmod','link','lutimes','mkdir','mkdtemp','mkdtempDisposable','mkstemp','rename','rm','rmdir','symlink','truncate','unlink','utimes','writeFile','WriteStream','FileWriteStream'];
for(const api of [fs,fs.promises]){
 for(const suffix of ['', 'Sync']){
  for(const op of readOps)wrap(api,op+suffix,read);
  wrap(api,'open'+suffix,open);
  wrap(api,'glob'+suffix,(pattern,options)=>{
   if(options?.cwd!==undefined)read(options.cwd);
   for(const name of Array.isArray(pattern)?pattern:[pattern])read(name);
  });
  block(api,writeOps.map(name=>name+suffix),'write');
 }
}
block(child,['exec','execSync','execFile','execFileSync','spawn','spawnSync','fork'],'child_process');
block(child.ChildProcess.prototype,['spawn'],'child_process');
block(require('node:worker_threads'),['Worker'],'worker');
block(require('node:cluster'),['fork'],'child_process');
block(net,['connect','createConnection'],'network');
block(require('node:tls'),['connect'],'network');
for(const http of [require('node:http'),require('node:https')])block(http,['get','request'],'network');
block(net.Socket.prototype,['connect'],'network');
block(net.Server.prototype,['listen'],'network');
block(require('node:dgram').Socket.prototype,['bind','send','connect'],'network');
for(const dns of [require('node:dns'),require('node:dns/promises')]){
 for(const api of [dns,dns.Resolver.prototype])block(api,Object.getOwnPropertyNames(api).filter(k=>/^(lookup|resolve|reverse)/.test(k)),'network');
}
block(globalThis,['fetch','WebSocket'],'network');
mod.syncBuiltinESMExports();
mod.registerHooks({load(url,context,next){
 if(starts(url,'file:'))read(fileURLToPath(url));
 return next(url,context);
}});
`;
// The trusted process only loads builtins. Untrusted tests run in children
// with Node permissions. Their output is diagnostic TAP, never a verdict.
const runner=String.raw`
const {run}=require('node:test');
const {tap}=require('node:test/reporters');
const {resolve}=require('node:path');
const guard=resolve(__dirname,'guard.cjs');
const files=process.argv.slice(2).map(f=>resolve(f));
const remaining=new Set(files);
const controller=new AbortController();
const timer=setTimeout(()=>controller.abort(),12000);
const stream=run({files,isolation:'process',concurrency:1,timeout:8000,signal:controller.signal,
 execArgv:['--permission','--allow-fs-read='+process.cwd(),'--allow-fs-read='+guard,'--require',guard,'--max-old-space-size=128']});
let valid=true,total=0,summary=false,bytes=0;
stream.on('data',({type,data})=>{
 if(type==='test:fail')valid=false;
 if(type!=='test:summary')return;
 const c=data.counts;
 if(!data.success||!c.tests||c.passed!==c.tests||c.failed||c.cancelled||c.todo||c.skipped)valid=false;
 if(data.file){
  if(!remaining.delete(resolve(data.file)))valid=false;
  total+=c.tests;
 }else{
  if(summary||remaining.size||total!==c.tests)valid=false;
  summary=true;
 }
});
stream.compose(tap).on('data',chunk=>{
 bytes+=Buffer.byteLength(chunk);
 if(bytes>65536){controller.abort();valid=false;}else process.stdout.write(chunk);
}).on('end',()=>{
 clearTimeout(timer);
 if(!summary||!valid||controller.signal.aborted)process.exitCode=1;
 else require('node:fs').writeSync(3,'verified');
});
`;
// Materialize ordinary blobs only. No checkout filters, submodules, hooks or writable target repository.
export function testFrozenTree(path:string,c:ReviewTree,afterCommit=false){
 if(!afterCommit)recheckTree(path,c);
 const {run}=originalTree(path,c);
 const rows=run(['ls-tree','-rlz',oid(c.tree)]).toString().split('\0').filter(Boolean);
 if(rows.length>2500)fail('tree_too_large');
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-quality-'))),home=join(root,'tree'),entry=join(root,'harness.cjs');
 try{
  mkdirSync(home,{mode:0o700});
  writeFileSync(entry,runner,{flag:'wx',mode:0o400});
  writeFileSync(join(root,'guard.cjs'),childGuard,{flag:'wx',mode:0o400});
  const names=new Set<string>(),files:{id:string;file:string;bytes:number}[]=[];let size=0;
  for(const row of rows){
   const match=/^100(?:644|755) blob ([0-9a-f]+)\s+(\d+)\t(.+)$/.exec(row);
   if(!match||!safePath(match[3]!))return fail('unsafe_tree');
   const file=match[3]!,bytes=Number(match[2]);size+=bytes;
   if(size>24*1024*1024||bytes>4*1024*1024||names.has(file))fail('tree_too_large');
   files.push({id:oid(match[1]!),file,bytes});names.add(file);
  }
  if(!c.tests.every(t=>names.has(t)))fail('tests_missing');
  const batch=run(['cat-file','--batch'],files.map(f=>f.id+'\n').join(''),size+files.length*96);
  let offset=0;
  for(const {id,file,bytes} of files){
   const header=Buffer.from(id+' blob '+bytes+'\n');
   if(!batch.subarray(offset,offset+header.length).equals(header))fail('invalid_object');
   offset+=header.length;
   const blob=batch.subarray(offset,offset+bytes);offset+=bytes;
   if(batch[offset++]!==10||gitDigest('blob',id,blob)!==id)fail('invalid_object');
   const target=join(home,file);
   mkdirSync(dirname(target),{recursive:true,mode:0o700});
   writeFileSync(target,blob,{flag:'wx',mode:0o400});
  }
  if(offset!==batch.length)fail('invalid_object');
  const binary=realpathSync(process.execPath),literal=JSON.stringify;
  const policy=['(version 1)','(deny default)','(import "system.sb")','(allow process-exec (literal '+literal(binary)+'))',
   '(allow process-fork sysctl-read)','(allow signal (target self) (target children))',
   '(allow file-read* (subpath '+literal(root)+') (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (subpath '+literal(dirname(dirname(binary)))+'))',
   ...(process.versions.electron?[]:['(allow file-read* (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt") (subpath "/usr/local/lib"))']),
   '(allow file-map-executable)','(allow file-read-metadata)','(deny network* (with send-signal SIGKILL))','(deny file-write* (with send-signal SIGKILL))'].join('\n');
  const result=spawnSync('/usr/bin/sandbox-exec',['-p',policy,binary,entry,...c.tests],
   {cwd:home,env:{ELECTRON_RUN_AS_NODE:'1',OPENSSL_CONF:'/dev/null',HOME:home,PATH:'/usr/bin:/bin',LANG:'C'},
    stdio:['ignore','pipe','pipe','pipe'],encoding:'utf8',maxBuffer:96*1024,killSignal:'SIGKILL',timeout:16000});
  const transcript=[result.stdout,result.stderr,result.signal,result.error?.message].filter(Boolean).join('\n');
  const raw=new StringDecoder('utf8').write(Buffer.from(transcript||String(result.status)).subarray(0,64*1024));
  const pass=!result.error&&result.status===0&&result.output?.[3]==='verified'&&Buffer.byteLength(transcript)<=65536;
  return {tree:c.tree,tests:c.tests,exit:result.status,pass,raw:raw.trim()?raw:String(result.signal||result.error||result.status),outputDigest:hash(raw)};
 }finally{rmSync(root,{recursive:true,force:true});}
}
function commitContent(c:ReviewTree,seconds:number){
 if(!Number.isSafeInteger(seconds)||seconds<0)fail('commit_mismatch');
 const identity='KTeam <local@kteam.invalid> '+seconds+' +0000';
 return 'tree '+oid(c.tree)+'\nparent '+oid(c.base)+'\nauthor '+identity+'\ncommitter '+identity+'\n\n提交已复验的本地候选 '+c.patchDigest.slice(0,12)+'\n';
}
export function prepareCommit(path:string,c:ReviewTree,at:number){
 recheckTree(path,c);
 const content=commitContent(c,Math.floor(at/1000));
 return {id:gitDigest('commit',c.tree,Buffer.from(content)),content};
}
export function inspectCommit(path:string,c:ReviewTree,id:string){
 const {read,run}=originalTree(path,c);
 metadata(join(path,'.git'),validRef(c.ref));
 const found=read('for-each-ref','--format=%(objectname) %(refname) %(symref)',c.ref);
 if(!found)return lstatSync(join(path,'.git',c.ref),{throwIfNoEntry:false})?'conflict':'missing';
 if(found!==oid(id)+' '+c.ref||read('cat-file','-t',id)!=='commit')return 'conflict';
 const bytes=run(['cat-file','commit',id]);
 if(gitDigest('commit',id,bytes)!==id||!bytes.toString().startsWith('tree '+c.tree+'\nparent '+c.base+'\nauthor '))return 'conflict';
 return 'verified';
}
export function applyCommit(path:string,c:ReviewTree,plan:{id:string;content:string},beforeRef?:()=>void){
 recheckTree(path,c);
 const seconds=Number(/^author KTeam <local@kteam\.invalid> (\d+) \+0000$/m.exec(plan.content)?.[1]);
 if(plan.content!==commitContent(c,seconds)||gitDigest('commit',c.tree,Buffer.from(plan.content))!==oid(plan.id))fail('commit_mismatch');
 const before=inspectCommit(path,c,plan.id);
 if(before==='verified')return before;
 if(before!=='missing')fail('target_changed');
 const {read,run}=repo(path);
 // A crash can leave a valid loose or packed object with no new ref.
 // Inspect without freshening it. Only an explicit absence authorizes writing.
 const bytes=Buffer.from(plan.content);
 const checked=run(['cat-file','--batch-check'],plan.id+'\n').toString();
 const loose=join(path,'.git','objects',plan.id.slice(0,2),plan.id.slice(2));
 const entry=lstatSync(loose,{throwIfNoEntry:false});
 if(entry&&(!entry.isFile()||entry.isSymbolicLink()))fail('commit_mismatch');
 if(checked===plan.id+' missing\n'){
  if(entry||run(['hash-object','-t','commit','-w','--stdin'],bytes).toString().trim()!==plan.id)fail('commit_mismatch');
 }else if(checked!==plan.id+' commit '+bytes.length+'\n')fail('commit_mismatch');
 if(!run(['cat-file','commit',plan.id]).equals(bytes))fail('commit_mismatch');
 recheckTree(path,c);
 beforeRef?.();
 read('update-ref','--no-deref',c.ref,plan.id,'0'.repeat(plan.id.length));
 if(inspectCommit(path,c,plan.id)!=='verified')return fail('commit_unconfirmed');
 return 'verified';
}
