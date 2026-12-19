import {execFile} from 'node:child_process';
import {accessSync,closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {KTeamError} from '../errors.js';

export interface SignedCodex {binary:string;stamp:string}

const verify=promisify(execFile);
const requirement='identifier "codex" and anchor apple generic and '+
 'certificate 1[field.1.2.840.113635.100.6.2.6] exists and '+
 'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';

// Only consider known package locations. Never evaluate a launcher, package
// manifest, or a module resolver that can search user-supplied import paths.
function nativePath(target:string){
 if(!target.endsWith('/@openai/codex/bin/codex.js'))return /\.[cm]?js$/i.test(target)?undefined:target;
 const triple=process.arch==='arm64'?'aarch64-apple-darwin':process.arch==='x64'?'x86_64-apple-darwin':undefined;
 if(!triple)return;
 const root=dirname(dirname(target)),modules=dirname(dirname(root));
 const platform=join('@openai','codex-darwin-'+process.arch);
 const packages=[join(root,'node_modules',platform)];
 if(basename(modules)==='node_modules')packages.push(join(modules,platform));
 packages.push(root);
 for(const location of packages){
  const info=lstatSync(location,{throwIfNoEntry:false});
  if(!info)continue;
  if(!info.isDirectory()||realpathSync(location)!==location)return;
  const vendor=join(location,'vendor',triple);
  const current=join(vendor,'bin','codex');
  // A present but invalid higher-priority entry must not select another installation.
  return lstatSync(current,{throwIfNoEntry:false})?current:join(vendor,'codex','codex');
 }
}

function fileStamp(path:string,native:boolean){
 if(!isAbsolute(path)||realpathSync(path)!==path||!lstatSync(path).isFile())return;
 const fd=openSync(path,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
 try{
  const info=fstatSync(fd,{bigint:true});
  if(!info.isFile()||info.nlink!==1n)return;
  if(native){
   accessSync(path,constants.X_OK);
   // Exclude signed scripts as well as unsigned ones. Accept 64-bit Mach-O or universal binaries.
   const header=Buffer.alloc(4);
   if(readSync(fd,header,0,4,0)!==4||![0xcffaedfe,0xcafebabe,0xcafebabf].includes(header.readUInt32BE()))return;
  }
  return [info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':');
 }finally{closeSync(fd);}
}

function locate(target:string):SignedCodex|undefined{
 if(process.platform!=='darwin'||!isAbsolute(target))return;
 try{
  const binary=nativePath(target);
  if(!binary)return;
  const launcher=binary===target?'':fileStamp(target,false);
  if(launcher===undefined)return;
  const file=fileStamp(binary,true);
  if(file)return {binary,stamp:launcher+'|'+file};
 }catch{/* Missing, inaccessible or changing files carry no identity. */}
}

export async function signedCodex(target:string,signal:AbortSignal):Promise<SignedCodex|undefined>{
 signal.throwIfAborted();
 const before=locate(target);
 if(!before)return;
 try{
  await verify('/usr/bin/codesign',['--verify','--strict','--all-architectures','-R='+requirement,before.binary],
   {cwd:'/',env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},signal,timeout:5000,maxBuffer:65536});
  signal.throwIfAborted();
  assertSignedCodexCurrent(target,before);
  return before;
 }catch{
  signal.throwIfAborted();
  return undefined;
 }
}

// Recheck an already verified identity immediately before dispatch, including
// whether a different package now shadows the binary selected at inspection.
export function assertSignedCodexCurrent(target:string,identity:SignedCodex):void{
 const now=locate(target);
 if(!now||now.binary!==identity.binary||now.stamp!==identity.stamp)throw new KTeamError('native_installation_changed',409);
}
